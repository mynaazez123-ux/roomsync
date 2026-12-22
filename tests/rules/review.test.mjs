// Review-phase emulator tests (security + logic review). Each test states the case it proves.
// Written BEFORE the logic changes they motivated; the commit history shows which ones failed first.
import test, { before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import * as F from 'firebase/firestore';
import { newEnv, as, seed, addAudit, bytes, HID, CODE, EID } from './helpers.mjs';
import { auditHash } from '../../src/lib/audit.js';

const { doc, getDoc, setDoc, writeBatch, serverTimestamp, Timestamp, collection, getDocs, query, where, arrayUnion } = F;
let env; before(async () => { env = await newEnv(); }); after(async () => { await env.cleanup(); }); beforeEach(async () => { await env.clearFirestore(); });
const H = p => `households/${HID}/${p}`, VID = 'vote_000000000000001', OID = 'obj_000000000000001';
const OLD = () => Timestamp.fromMillis(Date.now() - 49 * 3600e3), three = ['alice', 'bob', 'carol'];
const put = (path, data) => env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), path), data); });
const expense = over => ({ payerUid: 'alice', amount: 3000, uids: three, parts: [1000, 1000, 1000], splitType: 'equal', currency: 'USD', description: 'x', createdBy: 'alice', createdAt: Timestamp.now(), auditSeq: 1, proofId: 'p_' + EID, ...over });
const seedExpense = over => put(H(`expenses/${EID}`), expense(over));
const seedObj = () => put(H(`objections/${OID}`), { expenseId: EID, objector: 'bob', expenseOwner: 'alice', reason: 'The receipt total is wrong', at: Timestamp.now(), auditSeq: 1 });
const seedVote = (over = {}, result = null) => put(H(`votes/${VID}`), { type: 'house_rule', subject: '', recused: [], payload: { text: 'No noise' }, eligible: three, yes: 0, no: 0, abstain: 0, proposedBy: 'alice', openedAt: Timestamp.now(), auditSeq: 1, ...over }).then(() => result && put(H(`votes/${VID}/result/final`), result));
const openVote = (db, uid, data, seq = 2) => { const b = writeBatch(db); b.set(doc(db, H(`votes/${VID}`)), { subject: '', recused: [], payload: {}, yes: 0, no: 0, abstain: 0, proposedBy: uid, openedAt: serverTimestamp(), auditSeq: seq, ...data }); addAudit(b, db, HID, seq, 'h1', uid, 'vote_opened', VID); return b; };
const resultBatch = (db, uid, data, seq = 2) => { const b = writeBatch(db); b.set(doc(db, H(`votes/${VID}/result/final`)), { closedBy: uid, at: serverTimestamp(), auditSeq: seq, ...data }); addAudit(b, db, HID, seq, 'h1', uid, 'vote_closed', VID); return b; };
const ballot = (db, uid, choice) => { const b = writeBatch(db); b.set(doc(db, H(`votes/${VID}/ballots/${uid}_1`)), { voter: uid, choice, n: 1, at: serverTimestamp() }); b.update(doc(db, H(`votes/${VID}`)), { [choice]: F.increment(1) }); return b; };

// =====================================================================================
// 1. Two-member household, expense recorder != payer: recusal must not leave nobody to vote
// =====================================================================================
const two = ['alice', 'bob'], revBase = { type: 'reverse_expense', subject: EID, payload: { reason: 'Wrong receipt scanned' } };
test('RCS-01 2 members, recorder != payer: no eligible voter is impossible (empty list denied)', async () => {
  await seed(env, { uids: two }); await seedExpense({ payerUid: 'bob', uids: two, parts: [1500, 1500] });
  await assertFails(openVote(as(env, 'bob'), 'bob', { ...revBase, recused: ['alice', 'bob'], eligible: [] }).commit());
});
test('RCS-02 2 members, recorder != payer: fallback - nobody recused, both members vote (unanimity)', async () => {
  await seed(env, { uids: two }); await seedExpense({ payerUid: 'bob', uids: two, parts: [1500, 1500] });
  await assertSucceeds(openVote(as(env, 'bob'), 'bob', { ...revBase, recused: [], eligible: two }).commit());
});
test('RCS-03 fallback list must be exactly all active members (one missing denied)', async () => {
  await seed(env, { uids: two }); await seedExpense({ payerUid: 'bob', uids: two, parts: [1500, 1500] });
  await assertFails(openVote(as(env, 'bob'), 'bob', { ...revBase, recused: [], eligible: ['bob'] }).commit());
});
test('RCS-04 fallback is NOT available when someone could be eligible (3 members, recorder != payer)', async () => {
  await seed(env, { uids: three }); await seedExpense({ payerUid: 'bob' });
  await assertFails(openVote(as(env, 'carol'), 'carol', { ...revBase, recused: [], eligible: three }).commit());
  await assertSucceeds(openVote(as(env, 'carol'), 'carol', { ...revBase, recused: ['alice', 'bob'], eligible: ['carol'] }).commit());
});
test('RCS-05 fallback is NOT available when only the recorder is the other member (recorder = payer, 2 members): recorder recused, other votes', async () => {
  await seed(env, { uids: two }); await seedExpense({ payerUid: 'alice', uids: two, parts: [1500, 1500] });
  await assertFails(openVote(as(env, 'bob'), 'bob', { ...revBase, recused: [], eligible: two }).commit());
  await assertSucceeds(openVote(as(env, 'bob'), 'bob', { ...revBase, recused: ['alice'], eligible: ['bob'] }).commit());
});
test('RCS-06 fallback also applies to an objection vote', async () => {
  await seed(env, { uids: two }); await seedExpense({ payerUid: 'bob', uids: two, parts: [1500, 1500] }); await seedObj();
  await assertSucceeds(openVote(as(env, 'bob'), 'bob', { type: 'objection', subject: OID, payload: {}, recused: [], eligible: two }).commit());
});
test('RCS-07 fallback: one member left, a single active member - fallback list = that member', async () => {
  await seed(env, { uids: ['bob'] }); await put(H('members/alice'), { uid: 'alice', displayName: 'A', status: 'left', joinedAt: Timestamp.now() });
  await seedExpense({ payerUid: 'bob', uids: two, parts: [1500, 1500] });
  await assertSucceeds(openVote(as(env, 'bob'), 'bob', { ...revBase, recused: [], eligible: ['bob'] }).commit());
});
test('RCS-08 in the fallback, 2 yes of 2 passes; 1 yes + 1 no cannot be recorded as passed (mutual consent)', async () => {
  await seed(env, { uids: two }); await seedExpense({ payerUid: 'bob', uids: two, parts: [1500, 1500] });
  await seedVote({ ...revBase, eligible: two, recused: [], yes: 1, no: 1, openedAt: OLD() });
  await assertFails(resultBatch(as(env, 'alice'), 'alice', { yes: 1, no: 1, abstain: 0, eligibleCount: 2, quorumMet: true, passed: true }).commit());
  await assertSucceeds(resultBatch(as(env, 'alice'), 'alice', { yes: 1, no: 1, abstain: 0, eligibleCount: 2, quorumMet: true, passed: false }).commit());
});

// =====================================================================================
// 2. Concurrency: several people joining for the last seat(s)
// =====================================================================================
const INV = n => `invite_code_race_${String(n).padStart(2, '0')}`, seven = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7'];
const joinReal = (db, uid, code, { seq, prev }) => { // the exact shape the app writes: increment + arrayUnion
  const b = writeBatch(db);
  b.update(doc(db, `invites/${code}`), { uses: F.increment(1) });
  b.set(doc(db, H(`members/${uid}`)), { uid, displayName: uid, status: 'active', joinedAt: serverTimestamp(), inviteCode: code, auditSeq: seq });
  b.update(doc(db, `households/${HID}`), { activeUids: arrayUnion(uid) });
  addAudit(b, db, HID, seq, prev, uid, 'member_joined', uid); return b;
};
const seedInvites = codes => env.withSecurityRulesDisabled(async c => { for (const code of codes) await setDoc(doc(c.firestore(), `invites/${code}`), { householdId: HID, createdBy: 'u1', createdAt: Timestamp.now(), maxUses: 5, uses: 0, revoked: false, auditSeq: 0 }); });
const state = () => env.withSecurityRulesDisabled(async c => { const h = (await getDoc(doc(c.firestore(), `households/${HID}`))).data(); const ms = await getDocs(collection(c.firestore(), H('members'))); return { n: h.activeUids.length, uniq: new Set(h.activeUids).size, members: ms.size }; });
test('RACE-01 last seat, two joiners at once (7 members, cap 8): exactly one gets in; never 9', async () => {
  for (let round = 0; round < 4; round++) {
    await env.clearFirestore(); await seed(env, { uids: seven }); await seedInvites([INV(1), INV(2)]);
    const r = await Promise.allSettled([joinReal(as(env, 'u8'), 'u8', INV(1), { seq: 2, prev: 'h1' }).commit(), joinReal(as(env, 'u9'), 'u9', INV(2), { seq: 2, prev: 'h1' }).commit()]);
    const ok = r.filter(x => x.status === 'fulfilled').length, s = await state();
    assert(ok === 1, `round ${round}: expected exactly 1 success, got ${ok}`); assert(s.n === 8 && s.uniq === 8 && s.members === 8, `round ${round}: ${JSON.stringify(s)}`);
  }
});
test('RACE-02 last seat, the loser re-chains correctly on the new head (what the app retry does): still denied by the cap', async () => {
  await seed(env, { uids: seven }); await seedInvites([INV(1), INV(2)]);
  await assertSucceeds(joinReal(as(env, 'u8'), 'u8', INV(1), { seq: 2, prev: 'h1' }).commit());
  const h2 = auditHash('h1', 2, 'u8', 'member_joined', 'u8');
  await assertFails(joinReal(as(env, 'u9'), 'u9', INV(2), { seq: 3, prev: h2 }).commit());
  assert((await state()).n === 8);
});
test('RACE-03 same invite, last use, two joiners at once (maxUses 1): exactly one gets in', async () => {
  await seed(env, { uids: ['u1', 'u2'] }); await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), `invites/${CODE}`), { householdId: HID, createdBy: 'u1', createdAt: Timestamp.now(), maxUses: 1, uses: 0, revoked: false, auditSeq: 0 }); });
  const r = await Promise.allSettled([joinReal(as(env, 'x1'), 'x1', CODE, { seq: 2, prev: 'h1' }).commit(), joinReal(as(env, 'x2'), 'x2', CODE, { seq: 2, prev: 'h1' }).commit()]);
  assert(r.filter(x => x.status === 'fulfilled').length === 1); assert((await state()).n === 3);
});
test('RACE-04 same person joins twice at once (double tap): one member document, one audit entry', async () => {
  await seed(env, { uids: ['u1', 'u2'] }); await seedInvites([INV(1)]);
  const r = await Promise.allSettled([joinReal(as(env, 'x1'), 'x1', INV(1), { seq: 2, prev: 'h1' }).commit(), joinReal(as(env, 'x1'), 'x1', INV(1), { seq: 2, prev: 'h1' }).commit()]);
  assert(r.filter(x => x.status === 'fulfilled').length === 1); const s = await state(); assert(s.n === 3 && s.uniq === 3);
});
test('RACE-05 sequential: 9th person cannot join a full household even with a valid chain and invite', async () => {
  await seed(env, { uids: [...seven, 'u8'] }); await seedInvites([INV(1)]);
  await assertFails(joinReal(as(env, 'u9'), 'u9', INV(1), { seq: 2, prev: 'h1' }).commit());
});
function assert(c, m) { if (!c) throw new Error(m || 'assertion failed'); }

// =====================================================================================
// 3. Objection withdrawn while its vote is open
// =====================================================================================
const wd = (db, uid, seq = 2, prev = 'h1') => { const b = writeBatch(db); b.set(doc(db, H(`objWithdrawals/${OID}`)), { objector: uid, reason: 'I checked again, it is correct', at: serverTimestamp(), auditSeq: seq }); addAudit(b, db, HID, seq, prev, uid, 'objection_withdrawn', OID); return b; };
const objVoteData = (over = {}) => ({ type: 'objection', subject: OID, recused: ['alice'], eligible: ['bob', 'carol'], payload: {}, ...over });
test('WDV-01 objector withdraws while the objection vote is open: allowed, vote and objection documents untouched', async () => {
  await seed(env, { uids: three }); await seedExpense(); await seedObj(); await seedVote(objVoteData());
  await assertSucceeds(wd(as(env, 'bob'), 'bob').commit());
  const v = await env.withSecurityRulesDisabled(async c => (await getDoc(doc(c.firestore(), H(`votes/${VID}`)))).data()); assert(v.yes === 0 && v.eligible.length === 2);
  assert(await env.withSecurityRulesDisabled(async c => (await getDoc(doc(c.firestore(), H(`objections/${OID}`)))).exists()));
});
test('WDV-02 after withdrawal, new ballots on that (voided) vote are denied', async () => {
  await seed(env, { uids: three }); await seedExpense(); await seedObj(); await seedVote(objVoteData()); await put(H(`objWithdrawals/${OID}`), { objector: 'bob', reason: 'I checked again, it is correct', at: Timestamp.now(), auditSeq: 1 });
  await assertFails(ballot(as(env, 'carol'), 'carol', 'yes').commit());
});
test('WDV-03 ballots on a NON-withdrawn objection vote still work (control for WDV-02)', async () => {
  await seed(env, { uids: three }); await seedExpense(); await seedObj(); await seedVote(objVoteData());
  await assertSucceeds(ballot(as(env, 'carol'), 'carol', 'yes').commit());
});
test('WDV-04 after withdrawal, a passed vote result cannot become a decision (upheld or not)', async () => {
  await seed(env, { uids: three }); await seedExpense(); await seedObj(); await seedVote(objVoteData({ yes: 2, openedAt: OLD() })); await put(H(`objWithdrawals/${OID}`), { objector: 'bob', reason: 'I checked again, it is correct', at: Timestamp.now(), auditSeq: 1 });
  const db = as(env, 'carol'), b = writeBatch(db);
  b.set(doc(db, H(`votes/${VID}/result/final`)), { yes: 2, no: 0, abstain: 0, eligibleCount: 2, quorumMet: true, passed: true, closedBy: 'carol', at: serverTimestamp(), auditSeq: 2 });
  b.set(doc(db, H(`objDecisions/${OID}`)), { voteId: VID, upheld: true, at: serverTimestamp() }); addAudit(b, db, HID, 2, 'h1', 'carol', 'vote_closed', VID);
  await assertFails(b.commit());
});
test('WDV-05 decision recorded first, then withdrawal attempt: denied (decision is final)', async () => {
  await seed(env, { uids: three }); await seedExpense(); await seedObj(); await seedVote(objVoteData({ yes: 2, openedAt: OLD() }), { yes: 2, no: 0, abstain: 0, eligibleCount: 2, quorumMet: true, passed: true, closedBy: 'carol', at: Timestamp.now(), auditSeq: 1 });
  await put(H(`objDecisions/${OID}`), { voteId: VID, upheld: true, at: Timestamp.now() });
  await assertFails(wd(as(env, 'bob'), 'bob').commit());
});
test('WDV-06 withdrawal and decision racing: never both end up stored', async () => {
  for (let round = 0; round < 4; round++) {
    await env.clearFirestore(); await seed(env, { uids: three }); await seedExpense(); await seedObj(); await seedVote(objVoteData({ yes: 2, openedAt: OLD() }));
    const dbC = as(env, 'carol'), bd = writeBatch(dbC);
    bd.set(doc(dbC, H(`votes/${VID}/result/final`)), { yes: 2, no: 0, abstain: 0, eligibleCount: 2, quorumMet: true, passed: true, closedBy: 'carol', at: serverTimestamp(), auditSeq: 2 });
    bd.set(doc(dbC, H(`objDecisions/${OID}`)), { voteId: VID, upheld: true, at: serverTimestamp() }); addAudit(bd, dbC, HID, 2, 'h1', 'carol', 'vote_closed', VID);
    await Promise.allSettled([bd.commit(), wd(as(env, 'bob'), 'bob', 2, 'h1').commit()]);
    const both = await env.withSecurityRulesDisabled(async c => (await getDoc(doc(c.firestore(), H(`objDecisions/${OID}`)))).exists() && (await getDoc(doc(c.firestore(), H(`objWithdrawals/${OID}`)))).exists());
    assert(!both, `round ${round}: decision AND withdrawal both stored`);
  }
});

// =====================================================================================
// 4. Former member reads their own records using the REAL SDK and the app's REAL loadLedger code
// =====================================================================================
const src = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const loadSrc = src.slice(src.indexOf('async loadLedger('), src.indexOf('async getProof(')).trim().replace(/,$/, '');
assert(loadSrc.startsWith('async loadLedger('), 'loadLedger not found in index.html');
const msOfSrc = src.match(/^const msOf = .*$/m)[0];
const makeLoader = db => new Function('F', 'db', 'D', `const toList = snap => snap.docs.map(d => ({ id: d.id, ...d.data() })); ${msOfSrc}\nreturn { ${loadSrc} };`)(F, db, p => doc(db, p));
test('FMR-01 former member runs the app\'s real loadLedger: sees exactly records that involve them, nothing else', async () => {
  await seed(env, { uids: two }); await put(H('members/carol'), { uid: 'carol', displayName: 'Carol', status: 'left', joinedAt: Timestamp.now() });
  const E = (id, over) => put(H(`expenses/${id}`), expense(over));
  await E('exp_involving_carol_01', { payerUid: 'alice', uids: ['alice', 'carol'], parts: [500, 500] });      // carol is a participant
  await E('exp_paid_by_carol_0001', { payerUid: 'carol', uids: ['alice'], parts: [700] });                   // carol paid
  await E('exp_only_alice_bob_001', { payerUid: 'alice', uids: ['alice', 'bob'], parts: [500, 500] });        // not carol
  const S = (id, from, to) => put(H(`settlements/${id}`), { from, to, amount: 400, currency: 'USD', createdBy: from, createdAt: Timestamp.now(), auditSeq: 1 });
  await S('set_carol_to_alice_0001', 'carol', 'alice'); await S('set_alice_to_carol_0001', 'alice', 'carol'); await S('set_bob_to_alice_000001', 'bob', 'alice');
  await put(H('settleResolutions/set_alice_to_carol_0001'), { status: 'confirmed', by: 'carol', at: Timestamp.now(), auditSeq: 1 });
  await put(H('settleResolutions/set_bob_to_alice_000001'), { status: 'confirmed', by: 'alice', at: Timestamp.now(), auditSeq: 1 });
  const R = (id, d) => put(H(`reversals/${id}`), { createdBy: 'alice', createdAt: Timestamp.now(), voteId: VID, auditSeq: 1, ...d });
  await R('rev_exp_involving_carol_01', { kind: 'expense', targetId: 'exp_involving_carol_01', payerUid: 'alice', amount: 1000, uids: ['alice', 'carol'], parts: [500, 500] });
  await R('rev_set_alice_to_carol_0001', { kind: 'settlement', targetId: 'set_alice_to_carol_0001', from: 'alice', to: 'carol', amount: 400 });
  await R('rev_exp_only_alice_bob_001', { kind: 'expense', targetId: 'exp_only_alice_bob_001', payerUid: 'alice', amount: 1000, uids: ['alice', 'bob'], parts: [500, 500] });
  const L = await makeLoader(as(env, 'carol')).loadLedger(HID, 'carol', true);
  const ids = a => a.map(x => x.id).sort();
  assert(JSON.stringify(ids(L.expenses)) === JSON.stringify(['exp_involving_carol_01', 'exp_paid_by_carol_0001']), 'expenses: ' + ids(L.expenses));
  assert(JSON.stringify(ids(L.settlements)) === JSON.stringify(['set_alice_to_carol_0001', 'set_carol_to_alice_0001']), 'settlements: ' + ids(L.settlements));
  assert(JSON.stringify(ids(L.reversals)) === JSON.stringify(['rev_exp_involving_carol_01', 'rev_set_alice_to_carol_0001']), 'reversals: ' + ids(L.reversals));
  assert(Object.keys(L.res).join() === 'set_alice_to_carol_0001', 'resolutions: ' + Object.keys(L.res));
});
test('FMR-02 former member: a PENDING settlement (no resolution yet) is readable and a settlement can still be confirmed/cancelled by the right party', async () => {
  await seed(env, { uids: two }); await put(H('members/carol'), { uid: 'carol', displayName: 'Carol', status: 'left', joinedAt: Timestamp.now() });
  await put(H('settlements/set_carol_to_alice_0001'), { from: 'carol', to: 'alice', amount: 400, currency: 'USD', createdBy: 'carol', createdAt: Timestamp.now(), auditSeq: 1 });
  await assertSucceeds(getDoc(doc(as(env, 'carol'), H('settleResolutions/set_carol_to_alice_0001'))));
  const db = as(env, 'carol'), b = writeBatch(db); b.set(doc(db, H('settleResolutions/set_carol_to_alice_0001')), { status: 'cancelled', by: 'carol', at: serverTimestamp(), auditSeq: 2 }); addAudit(b, db, HID, 2, 'h1', 'carol', 'settlement_cancelled', 'set_carol_to_alice_0001'); await assertSucceeds(b.commit());
});
test('FMR-03 former member cannot list everything: unfiltered expenses/settlements/reversals queries are denied', async () => {
  await seed(env, { uids: two }); await put(H('members/carol'), { uid: 'carol', displayName: 'Carol', status: 'left', joinedAt: Timestamp.now() }); await seedExpense({ uids: ['alice', 'carol'], parts: [1500, 1500] });
  for (const c of ['expenses', 'settlements', 'reversals', 'settleResolutions', 'votes', 'objections']) await assertFails(getDocs(collection(as(env, 'carol'), H(c))));
});
test('FMR-04 a stranger running the same filtered queries gets nothing / denied', async () => {
  await seed(env, { uids: two }); await seedExpense({ uids: ['alice', 'bob'], parts: [1500, 1500] });
  await assertFails(getDocs(query(collection(as(env, 'mallory'), H('expenses')), where('uids', 'array-contains', 'alice'))));
});

// =====================================================================================
// 6. Duplicate receipt images: what the rules DO and DO NOT guarantee
// =====================================================================================
const hashA = 'a'.repeat(64), hashB = 'b'.repeat(64), hashC = 'c'.repeat(64);
function expB(db, uid, eid, hashes, seq, prev, hid = HID) { // a complete, correctly chained expense batch
  const b = writeBatch(db);
  b.set(doc(db, `households/${hid}/expenses/${eid}`), { payerUid: uid, amount: 1000, uids: ['alice', 'bob'], parts: [500, 500], splitType: 'equal', currency: 'USD', description: 'Receipt', createdBy: uid, createdAt: serverTimestamp(), auditSeq: seq, proofId: 'p_' + eid });
  b.set(doc(db, `households/${hid}/proofs/p_${eid}`), { expenseId: eid, kind: 'official_receipt', store: 'S', purchaseDate: '2026-12-18', amount: 1000, imageCount: hashes.length, hashes, createdBy: uid });
  hashes.forEach((hs, i) => { b.set(doc(db, `households/${hid}/imgHashes/${hs}`), { expenseId: eid, idx: i, createdBy: uid }); b.set(doc(db, `households/${hid}/proofs/p_${eid}/images/${i}`), { data: bytes(1000), mime: 'image/jpeg' }); });
  addAudit(b, db, hid, seq, prev, uid, 'expense_created', eid); return b;
}
test('IMG-DUP-01 second expense with the SAME hash is denied purely because of the hash (control: a different hash with the same chain succeeds)', async () => {
  await seed(env, { uids: two });
  await assertSucceeds(expB(as(env, 'alice'), 'alice', 'exp_dup_000000000001', [hashA], 2, 'h1').commit());
  const h2 = auditHash('h1', 2, 'alice', 'expense_created', 'exp_dup_000000000001');
  await assertFails(expB(as(env, 'bob'), 'bob', 'exp_dup_000000000002', [hashA], 3, h2).commit());
  await assertSucceeds(expB(as(env, 'bob'), 'bob', 'exp_dup_000000000002', [hashB], 3, h2).commit());
});
test('IMG-DUP-02 the same image used by two members at the same moment: the hash document is create-only, at most one expense is stored', async () => {
  for (let round = 0; round < 4; round++) {
    await env.clearFirestore(); await seed(env, { uids: two });
    await Promise.allSettled([expB(as(env, 'alice'), 'alice', 'exp_dup_000000000001', [hashA], 2, 'h1').commit(), expB(as(env, 'bob'), 'bob', 'exp_dup_000000000002', [hashA], 2, 'h1').commit()]);
    const n = await env.withSecurityRulesDisabled(async c => (await getDocs(collection(c.firestore(), H('expenses')))).size); assert(n === 1, `round ${round}: ${n} expenses`);
  }
});
test('IMG-DUP-03 LIMIT: a modified client can send a wrong hash for the same picture - the rules cannot see image bytes, so this is accepted', async () => {
  await seed(env, { uids: two });
  await assertSucceeds(expB(as(env, 'alice'), 'alice', 'exp_dup_000000000001', [hashA], 2, 'h1').commit());
  const h2 = auditHash('h1', 2, 'alice', 'expense_created', 'exp_dup_000000000001');
  await assertSucceeds(expB(as(env, 'bob'), 'bob', 'exp_dup_000000000002', [hashC], 3, h2).commit()); // same bytes, forged different hash: NOT detectable server-side on Spark
});
test('IMG-DUP-04 the guard is per household: the same hash in another household is allowed', async () => {
  await seed(env, { uids: two });
  await assertSucceeds(expB(as(env, 'alice'), 'alice', 'exp_dup_000000000001', [hashA], 2, 'h1').commit());
  await env.withSecurityRulesDisabled(async c => { const db = c.firestore(); await setDoc(doc(db, 'households/hh_other_household_01'), { name: 'Other', currency: 'USD', createdBy: 'alice', createdAt: Timestamp.now(), activeUids: ['alice', 'bob'], memberCap: 8 }); for (const u of two) await setDoc(doc(db, `households/hh_other_household_01/members/${u}`), { uid: u, displayName: u, status: 'active', joinedAt: Timestamp.now() }); await setDoc(doc(db, 'households/hh_other_household_01/meta/auditHead'), { seq: 1, hash: 'h1' }); });
  await assertSucceeds(expB(as(env, 'alice'), 'alice', 'exp_dup_000000000009', [hashA], 2, 'h1', 'hh_other_household_01').commit());
});
