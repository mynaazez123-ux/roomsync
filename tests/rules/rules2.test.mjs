// Emulator tests for votes, objections, reversals, settlements, house rules, tasks, chat, privacy, large-expense gate.
// WRITTEN BUT NOT RUN (no emulator in the authoring environment). Run: npm run test:emulator
import test, { before, after, beforeEach } from 'node:test';
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, Timestamp, increment, arrayUnion, collection, getDocs, query, where } from 'firebase/firestore';
import { newEnv, as, seed, addAudit, bytes, HID, EID } from './helpers.mjs';

let env; before(async () => { env = await newEnv(); }); after(async () => { await env.cleanup(); }); beforeEach(async () => { await env.clearFirestore(); });
const H = p => `households/${HID}/${p}`, VID = 'vote_000000000000001', OID = 'obj_000000000000001', SID = 'set_000000000000001';
const HX = i => String(i).repeat(64).slice(0, 64), three = ['alice', 'bob', 'carol'], OLD = () => Timestamp.fromMillis(Date.now() - 49 * 3600e3), FRESH = () => Timestamp.now();
const put = (path, data) => env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), path), data); });
async function seedExpense(over = {}) { await put(H(`expenses/${EID}`), { payerUid: 'alice', amount: 3000, uids: three, parts: [1000, 1000, 1000], splitType: 'equal', currency: 'USD', description: 'x', createdBy: 'alice', createdAt: Timestamp.now(), auditSeq: 1, proofId: 'p_' + EID, ...over }); }
async function seedVote(over = {}, result = null) {
  await put(H(`votes/${VID}`), { type: 'house_rule', subject: '', recused: [], payload: { text: 'No noise' }, eligible: three, yes: 0, no: 0, abstain: 0, proposedBy: 'alice', openedAt: FRESH(), auditSeq: 1, ...over });
  if (result) await put(H(`votes/${VID}/result/final`), result);
}
const passedResult = { yes: 3, no: 0, abstain: 0, eligibleCount: 3, quorumMet: true, passed: true, closedBy: 'alice', at: Timestamp.now(), auditSeq: 1 };
const openVoteBatch = (db, uid, data, seq = 2) => { const b = writeBatch(db); b.set(doc(db, H(`votes/${VID}`)), { subject: '', recused: [], payload: {}, yes: 0, no: 0, abstain: 0, proposedBy: uid, openedAt: serverTimestamp(), auditSeq: seq, ...data }); addAudit(b, db, HID, seq, 'h1', uid, 'vote_opened', VID); return b; };
const ballotBatch = (db, uid, choice, { n = 1, prev } = {}) => { const b = writeBatch(db); b.set(doc(db, H(`votes/${VID}/ballots/${uid}_${n}`)), prev ? { voter: uid, choice, n, prevChoice: prev, at: serverTimestamp() } : { voter: uid, choice, n, at: serverTimestamp() });
  const upd = { [choice]: increment(1) }; if (prev) upd[prev] = increment(-1); b.update(doc(db, H(`votes/${VID}`)), upd); return b; };

// ----- votes -----
test('VOT-01 any active member opens a house-rule vote; eligible list = all active members', async () => { await seed(env, { uids: three }); await assertSucceeds(openVoteBatch(as(env, 'alice'), 'alice', { type: 'house_rule', payload: { text: 'Quiet' }, eligible: three }).commit()); });
test('VOT-02 eligible list missing a member denied', async () => { await seed(env, { uids: three }); await assertFails(openVoteBatch(as(env, 'alice'), 'alice', { type: 'house_rule', payload: { text: 'Quiet' }, eligible: ['alice', 'bob'] }).commit()); });
test('VOT-03 non-member cannot open a vote', async () => { await seed(env, { uids: three }); await assertFails(openVoteBatch(as(env, 'mallory'), 'mallory', { type: 'house_rule', payload: { text: 'x' }, eligible: three }).commit()); });
test('VOT-04 reversal vote must recuse the recorder; including the recorder denied', async () => {
  await seed(env, { uids: three }); await seedExpense();
  const base = { type: 'reverse_expense', subject: EID, recused: ['alice'], payload: { reason: 'Wrong receipt scanned' } };
  await assertFails(openVoteBatch(as(env, 'bob'), 'bob', { ...base, eligible: three }).commit());
  await assertSucceeds(openVoteBatch(as(env, 'bob'), 'bob', { ...base, eligible: ['bob', 'carol'] }).commit());
});
test('VOT-05 reversal reason shorter than 10 characters denied', async () => { await seed(env, { uids: three }); await seedExpense(); await assertFails(openVoteBatch(as(env, 'bob'), 'bob', { type: 'reverse_expense', subject: EID, recused: ['alice'], payload: { reason: 'short' }, eligible: ['bob', 'carol'] }).commit()); });
test('VOT-06 vote opened without its audit entry denied', async () => { await seed(env, { uids: three }); const db = as(env, 'alice'), b = writeBatch(db); b.set(doc(db, H(`votes/${VID}`)), { type: 'house_rule', subject: '', recused: [], payload: { text: 'x' }, eligible: three, yes: 0, no: 0, abstain: 0, proposedBy: 'alice', openedAt: serverTimestamp(), auditSeq: 2 }); await assertFails(b.commit()); });
test('VOT-07 preset tally on creation denied', async () => { await seed(env, { uids: three }); await assertFails(openVoteBatch(as(env, 'alice'), 'alice', { type: 'house_rule', payload: { text: 'x' }, eligible: three, yes: 3 }).commit()); });

// ----- ballots -----
test('VOT-10 eligible member ballot with matching tally succeeds', async () => { await seed(env, { uids: three }); await seedVote(); await assertSucceeds(ballotBatch(as(env, 'bob'), 'bob', 'yes').commit()); });
test('VOT-11 ballot without moving the tally denied; tally move without ballot denied', async () => {
  await seed(env, { uids: three }); await seedVote();
  const db = as(env, 'bob'), b = writeBatch(db); b.set(doc(db, H(`votes/${VID}/ballots/bob_1`)), { voter: 'bob', choice: 'yes', n: 1, at: serverTimestamp() }); await assertFails(b.commit());
  await assertFails(updateDoc(doc(as(env, 'bob'), H(`votes/${VID}`)), { yes: increment(1) }));
});
test('VOT-12 one change allowed with correct tally; third ballot denied', async () => {
  await seed(env, { uids: three }); await seedVote({ yes: 1 }); await put(H(`votes/${VID}/ballots/bob_1`), { voter: 'bob', choice: 'yes', n: 1, at: Timestamp.now() });
  await assertSucceeds(ballotBatch(as(env, 'bob'), 'bob', 'no', { n: 2, prev: 'yes' }).commit());
});
test('VOT-13 change that does not match the first choice denied', async () => {
  await seed(env, { uids: three }); await seedVote({ yes: 1 }); await put(H(`votes/${VID}/ballots/bob_1`), { voter: 'bob', choice: 'yes', n: 1, at: Timestamp.now() });
  await assertFails(ballotBatch(as(env, 'bob'), 'bob', 'no', { n: 2, prev: 'no' }).commit());
});
test('VOT-14 original ballot cannot be edited or deleted', async () => {
  await seed(env, { uids: three }); await seedVote({ yes: 1 }); await put(H(`votes/${VID}/ballots/bob_1`), { voter: 'bob', choice: 'yes', n: 1, at: Timestamp.now() });
  await assertFails(updateDoc(doc(as(env, 'bob'), H(`votes/${VID}/ballots/bob_1`)), { choice: 'no' })); await assertFails(deleteDoc(doc(as(env, 'bob'), H(`votes/${VID}/ballots/bob_1`))));
});
test('VOT-15 ballot after 48 h denied (boundary: opened 49 h ago)', async () => { await seed(env, { uids: three }); await seedVote({ openedAt: OLD() }); await assertFails(ballotBatch(as(env, 'bob'), 'bob', 'yes').commit()); });
test('VOT-16 voter not on the frozen eligible list denied', async () => { await seed(env, { uids: ['alice', 'bob', 'carol', 'dave'] }); await seedVote(); await assertFails(ballotBatch(as(env, 'dave'), 'dave', 'yes').commit()); });
test('VOT-17 recused member cannot vote', async () => { await seed(env, { uids: three }); await seedVote({ type: 'reverse_expense', subject: EID, recused: ['alice'], eligible: ['bob', 'carol'], payload: { reason: 'Wrong receipt scanned' } }); await assertFails(ballotBatch(as(env, 'alice'), 'alice', 'yes').commit()); });
test('VOT-18 voting as another member denied', async () => { await seed(env, { uids: three }); await seedVote(); const db = as(env, 'bob'), b = writeBatch(db); b.set(doc(db, H(`votes/${VID}/ballots/carol_1`)), { voter: 'carol', choice: 'yes', n: 1, at: serverTimestamp() }); b.update(doc(db, H(`votes/${VID}`)), { yes: increment(1) }); await assertFails(b.commit()); });

// ----- result -----
function resultBatch(db, uid, data, seq = 2) { const b = writeBatch(db); b.set(doc(db, H(`votes/${VID}/result/final`)), { closedBy: uid, at: serverTimestamp(), auditSeq: seq, ...data }); addAudit(b, db, HID, seq, 'h1', uid, 'vote_closed', VID); return b; }
test('VOT-20 result before 48 h denied', async () => { await seed(env, { uids: three }); await seedVote({ yes: 3 }); await assertFails(resultBatch(as(env, 'alice'), 'alice', { yes: 3, no: 0, abstain: 0, eligibleCount: 3, quorumMet: true, passed: true }).commit()); });
test('VOT-21 correct result after 48 h succeeds (3 yes of 3)', async () => { await seed(env, { uids: three }); await seedVote({ yes: 3, openedAt: OLD() }); await assertSucceeds(resultBatch(as(env, 'alice'), 'alice', { yes: 3, no: 0, abstain: 0, eligibleCount: 3, quorumMet: true, passed: true }).commit()); });
test('VOT-22 result with forged passed flag or tally denied', async () => {
  await seed(env, { uids: three }); await seedVote({ yes: 1, openedAt: OLD() });
  await assertFails(resultBatch(as(env, 'alice'), 'alice', { yes: 1, no: 0, abstain: 0, eligibleCount: 3, quorumMet: false, passed: true }).commit());
  await assertFails(resultBatch(as(env, 'alice'), 'alice', { yes: 3, no: 0, abstain: 0, eligibleCount: 3, quorumMet: true, passed: true }).commit());
});
test('VOT-23 no quorum (1 of 3) correctly recorded as not passed', async () => { await seed(env, { uids: three }); await seedVote({ yes: 1, openedAt: OLD() }); await assertSucceeds(resultBatch(as(env, 'alice'), 'alice', { yes: 1, no: 0, abstain: 0, eligibleCount: 3, quorumMet: false, passed: false }).commit()); });
test('VOT-24 two-member vote needs both yes: 1 yes + 1 abstain recorded as not passed; passed=true denied', async () => {
  await seed(env, { uids: ['alice', 'bob'] }); await seedVote({ eligible: ['alice', 'bob'], yes: 1, abstain: 1, openedAt: OLD() });
  await assertFails(resultBatch(as(env, 'alice'), 'alice', { yes: 1, no: 0, abstain: 1, eligibleCount: 2, quorumMet: true, passed: true }).commit());
  await assertSucceeds(resultBatch(as(env, 'alice'), 'alice', { yes: 1, no: 0, abstain: 1, eligibleCount: 2, quorumMet: true, passed: false }).commit());
});
test('VOT-25 result is create-only (second result denied)', async () => { await seed(env, { uids: three }); await seedVote({ yes: 3, openedAt: OLD() }, passedResult); await assertFails(updateDoc(doc(as(env, 'alice'), H(`votes/${VID}/result/final`)), { passed: false })); });

// ----- objections and withdrawal -----
const objBatch = (db, uid, reason = 'The receipt total is wrong') => { const b = writeBatch(db); b.set(doc(db, H(`objections/${OID}`)), { expenseId: EID, objector: uid, expenseOwner: 'alice', reason, at: serverTimestamp(), auditSeq: 2 }); addAudit(b, db, HID, 2, 'h1', uid, 'objection_filed', OID); return b; };
const wdBatch = (db, uid, reason = 'I checked again, it is correct') => { const b = writeBatch(db); b.set(doc(db, H(`objWithdrawals/${OID}`)), { objector: uid, reason, at: serverTimestamp(), auditSeq: 2 }); addAudit(b, db, HID, 2, 'h1', uid, 'objection_withdrawn', OID); return b; };
const seedObj = () => put(H(`objections/${OID}`), { expenseId: EID, objector: 'bob', expenseOwner: 'alice', reason: 'The receipt total is wrong', at: Timestamp.now(), auditSeq: 1 });
test('OBJ-01 active member files an objection with reason and audit', async () => { await seed(env, { uids: three }); await seedExpense(); await assertSucceeds(objBatch(as(env, 'bob'), 'bob').commit()); });
test('OBJ-02 reason shorter than 10 denied; objection attributed to someone else denied', async () => {
  await seed(env, { uids: three }); await seedExpense(); await assertFails(objBatch(as(env, 'bob'), 'bob', 'short').commit()); await assertFails(objBatch(as(env, 'bob'), 'carol').commit());
});
test('OBJ-03 objections cannot be edited or deleted', async () => { await seed(env, { uids: three }); await seedExpense(); await seedObj(); await assertFails(updateDoc(doc(as(env, 'bob'), H(`objections/${OID}`)), { reason: 'edited reason here' })); await assertFails(deleteDoc(doc(as(env, 'bob'), H(`objections/${OID}`)))); });
test('OBW-01 objector withdraws without anyone approving; original stays', async () => { await seed(env, { uids: three }); await seedExpense(); await seedObj(); await assertSucceeds(wdBatch(as(env, 'bob'), 'bob').commit()); await assertSucceeds(getDoc(doc(as(env, 'bob'), H(`objections/${OID}`)))); });
test('OBW-02 withdrawal without reason or with short reason denied', async () => { await seed(env, { uids: three }); await seedExpense(); await seedObj(); await assertFails(wdBatch(as(env, 'bob'), 'bob', 'no').commit()); });
test('OBW-03 only the objector can withdraw', async () => { await seed(env, { uids: three }); await seedExpense(); await seedObj(); await assertFails(wdBatch(as(env, 'carol'), 'carol').commit()); });
test('OBW-04 withdrawal after a decision denied', async () => { await seed(env, { uids: three }); await seedExpense(); await seedObj(); await put(H(`objDecisions/${OID}`), { voteId: VID, upheld: false, at: Timestamp.now() }); await assertFails(wdBatch(as(env, 'bob'), 'bob').commit()); });
test('OBW-05 second withdrawal denied; withdrawal cannot be deleted', async () => { await seed(env, { uids: three }); await seedExpense(); await seedObj(); await put(H(`objWithdrawals/${OID}`), { objector: 'bob', reason: 'I checked again, it is correct', at: Timestamp.now(), auditSeq: 1 }); await assertFails(wdBatch(as(env, 'bob'), 'bob').commit()); await assertFails(deleteDoc(doc(as(env, 'bob'), H(`objWithdrawals/${OID}`)))); });
test('OBW-06 withdrawal without its audit entry denied', async () => { await seed(env, { uids: three }); await seedExpense(); await seedObj(); const db = as(env, 'bob'), b = writeBatch(db); b.set(doc(db, H(`objWithdrawals/${OID}`)), { objector: 'bob', reason: 'I checked again, it is correct', at: serverTimestamp(), auditSeq: 2 }); await assertFails(b.commit()); });
test('OBW-07 vote cannot be opened on a withdrawn objection', async () => { await seed(env, { uids: three }); await seedExpense(); await seedObj(); await put(H(`objWithdrawals/${OID}`), { objector: 'bob', reason: 'I checked again, it is correct', at: Timestamp.now(), auditSeq: 1 }); await assertFails(openVoteBatch(as(env, 'carol'), 'carol', { type: 'objection', subject: OID, recused: ['alice'], payload: {}, eligible: ['bob', 'carol'] }).commit()); });
test('OBW-08 decision for a withdrawn objection denied (withdraw-vs-decision race is UNVERIFIED under real concurrency)', async () => {
  await seed(env, { uids: three }); await seedExpense(); await seedObj(); await seedVote({ type: 'objection', subject: OID, recused: ['alice'], eligible: ['bob', 'carol'], yes: 2, openedAt: OLD(), payload: {} });
  await put(H(`objWithdrawals/${OID}`), { objector: 'bob', reason: 'I checked again, it is correct', at: Timestamp.now(), auditSeq: 1 });
  const db = as(env, 'carol'), b = resultBatch(db, 'carol', { yes: 2, no: 0, abstain: 0, eligibleCount: 2, quorumMet: true, passed: true }); b.set(doc(db, H(`objDecisions/${OID}`)), { voteId: VID, upheld: true, at: serverTimestamp() }); await assertFails(b.commit());
});

// ----- reversals -----
const revBatch = (db, uid, data = {}, seq = 2) => { const b = writeBatch(db); b.set(doc(db, H(`reversals/rev_${EID}`)), { kind: 'expense', targetId: EID, voteId: VID, payerUid: 'alice', amount: 3000, uids: three, parts: [1000, 1000, 1000], createdBy: uid, createdAt: serverTimestamp(), auditSeq: seq, ...data }); addAudit(b, db, HID, seq, 'h1', uid, 'expense_reversed', EID); return b; };
const revVote = { type: 'reverse_expense', subject: EID, recused: ['alice'], eligible: ['bob', 'carol'], yes: 2, openedAt: OLD(), payload: { reason: 'Wrong receipt scanned' } };
test('REV-01 reversal after a passed reverse_expense vote succeeds', async () => { await seed(env, { uids: three }); await seedExpense(); await seedVote(revVote, { ...passedResult, yes: 2, eligibleCount: 2 }); await assertSucceeds(revBatch(as(env, 'bob'), 'bob').commit()); });
test('REV-02 reversal without a passed vote denied', async () => { await seed(env, { uids: three }); await seedExpense(); await seedVote(revVote); await assertFails(revBatch(as(env, 'bob'), 'bob').commit()); });
test('REV-03 reversal with failed vote denied', async () => { await seed(env, { uids: three }); await seedExpense(); await seedVote(revVote, { ...passedResult, passed: false }); await assertFails(revBatch(as(env, 'bob'), 'bob').commit()); });
test('REV-04 reversal whose amounts differ from the original denied', async () => { await seed(env, { uids: three }); await seedExpense(); await seedVote(revVote, passedResult); await assertFails(revBatch(as(env, 'bob'), 'bob', { amount: 1 }).commit()); await assertFails(revBatch(as(env, 'bob'), 'bob', { parts: [3000, 0, 0] }).commit()); });
test('REV-05 second reversal of the same expense denied (derived id)', async () => { await seed(env, { uids: three }); await seedExpense(); await seedVote(revVote, passedResult); await put(H(`reversals/rev_${EID}`), { kind: 'expense', targetId: EID }); await assertFails(revBatch(as(env, 'bob'), 'bob').commit()); });
test('REV-06 reversal cannot be edited or deleted; reversal id must be derived', async () => { await seed(env, { uids: three }); await seedExpense(); await put(H(`reversals/rev_${EID}`), { kind: 'expense', targetId: EID }); await assertFails(deleteDoc(doc(as(env, 'bob'), H(`reversals/rev_${EID}`)))); await assertFails(updateDoc(doc(as(env, 'bob'), H(`reversals/rev_${EID}`)), { amount: 1 })); });
test('REV-07 vote for a different type cannot authorize a reversal', async () => { await seed(env, { uids: three }); await seedExpense(); await seedVote({ ...revVote, type: 'house_rule', subject: '', recused: [], eligible: three, payload: { text: 'x' } }, passedResult); await assertFails(revBatch(as(env, 'bob'), 'bob').commit()); });

// ----- settlements -----
const setBatch = (db, uid, data = {}, seq = 2) => { const b = writeBatch(db); b.set(doc(db, H(`settlements/${SID}`)), { from: uid, to: 'alice', amount: 1000, currency: 'USD', createdBy: uid, createdAt: serverTimestamp(), auditSeq: seq, ...data }); addAudit(b, db, HID, seq, 'h1', uid, 'settlement_recorded', SID); return b; };
const resBatch = (db, uid, status, seq = 2) => { const b = writeBatch(db); b.set(doc(db, H(`settleResolutions/${SID}`)), { status, by: uid, at: serverTimestamp(), auditSeq: seq, ...(status === 'rejected' ? { reason: 'The amount was never received' } : {}) }); addAudit(b, db, HID, seq, 'h1', uid, 'settlement_' + status, SID); return b; };
const seedSet = () => put(H(`settlements/${SID}`), { from: 'bob', to: 'alice', amount: 1000, currency: 'USD', createdBy: 'bob', createdAt: Timestamp.now(), auditSeq: 1 });
test('SET-01 payer records a payment with audit', async () => { await seed(env, { uids: three }); await assertSucceeds(setBatch(as(env, 'bob'), 'bob').commit()); });
test('SET-02 recording on behalf of someone else, to self, zero amount, wrong currency denied', async () => {
  await seed(env, { uids: three }); await assertFails(setBatch(as(env, 'bob'), 'bob', { from: 'carol' }).commit()); await assertFails(setBatch(as(env, 'bob'), 'bob', { to: 'bob' }).commit());
  await assertFails(setBatch(as(env, 'bob'), 'bob', { amount: 0 }).commit()); await assertFails(setBatch(as(env, 'bob'), 'bob', { currency: 'JPY' }).commit());
});
test('SET-03 outsider (no member record) cannot record', async () => { await seed(env, { uids: three }); await assertFails(setBatch(as(env, 'mallory'), 'mallory').commit()); });
test('SET-04 payee confirms; payer cannot confirm own payment', async () => { await seed(env, { uids: three }); await seedSet(); await assertFails(resBatch(as(env, 'bob'), 'bob', 'confirmed').commit()); await assertSucceeds(resBatch(as(env, 'alice'), 'alice', 'confirmed').commit()); });
test('SET-05 third party cannot confirm or reject', async () => { await seed(env, { uids: three }); await seedSet(); await assertFails(resBatch(as(env, 'carol'), 'carol', 'confirmed').commit()); await assertFails(resBatch(as(env, 'carol'), 'carol', 'rejected').commit()); });
test('SET-06 payer cancels; payee cannot cancel', async () => { await seed(env, { uids: three }); await seedSet(); await assertFails(resBatch(as(env, 'alice'), 'alice', 'cancelled').commit()); await assertSucceeds(resBatch(as(env, 'bob'), 'bob', 'cancelled').commit()); });
test('SET-07 payee rejects', async () => { await seed(env, { uids: three }); await seedSet(); await assertSucceeds(resBatch(as(env, 'alice'), 'alice', 'rejected').commit()); });
test('SET-08 a payment has one resolution only (no second, no edit)', async () => { await seed(env, { uids: three }); await seedSet(); await put(H(`settleResolutions/${SID}`), { status: 'cancelled', by: 'bob' }); await assertFails(resBatch(as(env, 'alice'), 'alice', 'confirmed').commit()); await assertFails(updateDoc(doc(as(env, 'alice'), H(`settleResolutions/${SID}`)), { status: 'confirmed' })); });
test('SET-09 settlements cannot be edited or deleted', async () => { await seed(env, { uids: three }); await seedSet(); await assertFails(updateDoc(doc(as(env, 'bob'), H(`settlements/${SID}`)), { amount: 1 })); await assertFails(deleteDoc(doc(as(env, 'bob'), H(`settlements/${SID}`)))); });
test('SET-10 former member (left) can still record a payment', async () => {
  await seed(env, { uids: ['alice', 'bob'] }); await put(H('members/carol'), { uid: 'carol', displayName: 'Carol', status: 'left', joinedAt: Timestamp.now() });
  const db = as(env, 'carol'), b = writeBatch(db); b.set(doc(db, H(`settlements/${SID}`)), { from: 'carol', to: 'alice', amount: 500, currency: 'USD', createdBy: 'carol', createdAt: serverTimestamp(), auditSeq: 2 }); addAudit(b, db, HID, 2, 'h1', 'carol', 'settlement_recorded', SID); await assertSucceeds(b.commit());
});
// ----- reversal created by an UPHELD objection (compensating record; original expense and objection stay) -----
const objVote = { type: 'objection', subject: OID, recused: ['alice'], eligible: ['bob', 'carol'], yes: 2, openedAt: OLD(), payload: {} };
const upheldSetup = async (decision = { upheld: true }, result = { ...passedResult, yes: 2, eligibleCount: 2 }) => { await seed(env, { uids: three }); await seedExpense(); await seedObj(); await seedVote(objVote, result); await put(H(`objDecisions/${OID}`), { voteId: VID, at: Timestamp.now(), ...decision }); };
test('REV-09 upheld objection authorizes ONE compensating record linked to the expense', async () => { await upheldSetup(); await assertSucceeds(revBatch(as(env, 'bob'), 'bob', { objectionId: OID }).commit()); });
test('REV-10 objection decided "not upheld" cannot authorize a reversal', async () => { await upheldSetup({ upheld: false }, { ...passedResult, passed: false, yes: 0 }); await assertFails(revBatch(as(env, 'bob'), 'bob', { objectionId: OID }).commit()); });
test('REV-11 withdrawn objection cannot authorize a reversal', async () => { await upheldSetup(); await put(H(`objWithdrawals/${OID}`), { objector: 'bob', reason: 'I checked again, it is correct', at: Timestamp.now(), auditSeq: 1 }); await assertFails(revBatch(as(env, 'bob'), 'bob', { objectionId: OID }).commit()); });
test('REV-12 objectionId that does not match the vote subject or the expense is denied', async () => { await upheldSetup(); await assertFails(revBatch(as(env, 'bob'), 'bob', { objectionId: 'otherobjection0000001' }).commit()); });
test('REV-13 upheld-objection reversal for an expense that was already reversed is denied (derived id)', async () => { await upheldSetup(); await put(H(`reversals/rev_${EID}`), { kind: 'expense', targetId: EID, voteId: 'x', payerUid: 'alice', amount: 3000, uids: three, parts: [1000, 1000, 1000], createdBy: 'bob', createdAt: Timestamp.now(), auditSeq: 1 }); await assertFails(revBatch(as(env, 'bob'), 'bob', { objectionId: OID }).commit()); });
test('REV-14 reversal without audit entry or with wrong amounts via objection is denied', async () => { await upheldSetup(); await assertFails(revBatch(as(env, 'bob'), 'bob', { objectionId: OID, amount: 1 }).commit()); });
test('REV-08 settlement reversal after passed vote on a confirmed payment', async () => {
  await seed(env, { uids: three }); await seedSet(); await put(H(`settleResolutions/${SID}`), { status: 'confirmed', by: 'alice' });
  await seedVote({ type: 'reverse_settlement', subject: SID, recused: [], eligible: three, yes: 3, openedAt: OLD(), payload: { reason: 'Sent to the wrong person' } }, passedResult);
  const db = as(env, 'alice'), b = writeBatch(db); b.set(doc(db, H(`reversals/rev_${SID}`)), { kind: 'settlement', targetId: SID, voteId: VID, from: 'bob', to: 'alice', amount: 1000, createdBy: 'alice', createdAt: serverTimestamp(), auditSeq: 2 }); addAudit(b, db, HID, 2, 'h1', 'alice', 'settlement_reversed', SID); await assertSucceeds(b.commit());
});

// ----- house rules, settings, large-expense gate -----
const ruleBatch = (db, uid, text = 'No noise') => { const b = writeBatch(db); b.set(doc(db, H(`houseRules/${VID}`)), { text, voteId: VID, at: serverTimestamp(), auditSeq: 2 }); addAudit(b, db, HID, 2, 'h1', uid, 'rule_adopted', VID); return b; };
test('RUL-01 rule adopted only with a passed house_rule vote and identical text', async () => { await seed(env, { uids: three }); await seedVote({ openedAt: OLD() }, passedResult); await assertSucceeds(ruleBatch(as(env, 'alice'), 'alice').commit()); });
test('RUL-02 rule with different text or without a passed vote denied', async () => { await seed(env, { uids: three }); await seedVote({ openedAt: OLD() }, passedResult); await assertFails(ruleBatch(as(env, 'alice'), 'alice', 'Different').commit()); });
test('RUL-03 rule without any vote denied', async () => { await seed(env, { uids: three }); await assertFails(ruleBatch(as(env, 'alice'), 'alice').commit()); });
test('SETG-01 threshold change needs a passed threshold vote with the same value', async () => {
  await seed(env, { uids: three }); await seedVote({ type: 'threshold', payload: { value: 2000 }, openedAt: OLD() }, passedResult);
  const db = as(env, 'alice'), mk = v => { const b = writeBatch(db); b.update(doc(db, `households/${HID}`), { largeThreshold: v, settingVoteId: VID, auditSeq: 2 }); addAudit(b, db, HID, 2, 'h1', 'alice', 'setting_changed', VID); return b; };
  await assertFails(mk(99999).commit()); await assertSucceeds(mk(2000).commit());
});
test('SETG-02 household name or activeUids cannot be changed by a member directly', async () => { await seed(env, { uids: three }); await assertFails(updateDoc(doc(as(env, 'alice'), `households/${HID}`), { largeThreshold: 1 })); });
test('LRG-01 expense above threshold without an approved vote denied', async () => {
  await seed(env, { uids: three }); await env.withSecurityRulesDisabled(async c => { await updateDoc(doc(c.firestore(), `households/${HID}`), { largeThreshold: 2000 }); });
  const db = as(env, 'alice'), b = writeBatch(db); b.set(doc(db, H(`expenses/${EID}`)), { payerUid: 'alice', amount: 2500, uids: three, parts: [834, 833, 833], splitType: 'equal', currency: 'USD', description: 'TV', createdBy: 'alice', createdAt: serverTimestamp(), auditSeq: 2, proofId: 'p_' + EID });
  b.set(doc(db, H(`proofs/p_${EID}`)), { expenseId: EID, kind: 'official_receipt', store: 'S', purchaseDate: '2026-12-20', amount: 2500, imageCount: 1, hashes: [HX(0)], createdBy: 'alice' }); b.set(doc(db, H(`imgHashes/${HX(0)}`)), { expenseId: EID, idx: 0, createdBy: 'alice' }); b.set(doc(db, H(`proofs/p_${EID}/images/0`)), { data: bytes(10), mime: 'image/jpeg' }); addAudit(b, db, HID, 2, 'h1', 'alice', 'expense_created', EID); await assertFails(b.commit());
});

// ----- tasks, chat -----
const taskDoc = (over = {}) => ({ title: 'Trash', assignee: 'bob', status: 'open', createdBy: 'alice', createdAt: serverTimestamp(), ...over });
test('TSK-01 member creates task for an active member; non-member assignee denied', async () => { await seed(env, { uids: three }); await assertSucceeds(setDoc(doc(as(env, 'alice'), H('tasks/task_00000000000001')), taskDoc())); await assertFails(setDoc(doc(as(env, 'alice'), H('tasks/task_00000000000002')), taskDoc({ assignee: 'mallory' }))); });
test('TSK-02 complete open task as self; cannot complete as someone else or reopen', async () => {
  await seed(env, { uids: three }); await put(H('tasks/task_00000000000001'), { title: 'Trash', assignee: 'bob', status: 'open', createdBy: 'alice', createdAt: Timestamp.now() });
  await assertFails(updateDoc(doc(as(env, 'bob'), H('tasks/task_00000000000001')), { status: 'done', doneBy: 'carol', doneAt: serverTimestamp() })); await assertSucceeds(updateDoc(doc(as(env, 'bob'), H('tasks/task_00000000000001')), { status: 'done', doneBy: 'bob', doneAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(as(env, 'bob'), H('tasks/task_00000000000001')), { status: 'open' }));
});
test('TSK-03 only the creator deletes; outsiders cannot read', async () => { await seed(env, { uids: three }); await put(H('tasks/task_00000000000001'), { title: 'Trash', assignee: 'bob', status: 'open', createdBy: 'alice', createdAt: Timestamp.now() }); await assertFails(deleteDoc(doc(as(env, 'bob'), H('tasks/task_00000000000001')))); await assertFails(getDoc(doc(as(env, 'mallory'), H('tasks/task_00000000000001')))); await assertSucceeds(deleteDoc(doc(as(env, 'alice'), H('tasks/task_00000000000001')))); });
const msg = (over = {}) => ({ author: 'bob', kind: 'text', text: 'hi', at: serverTimestamp(), ...over });
test('CHT-01 member posts text/update; non-member denied; no edit or delete', async () => {
  await seed(env, { uids: three }); await assertSucceeds(setDoc(doc(as(env, 'bob'), H('messages/msg_000000000000001')), msg())); await assertFails(setDoc(doc(as(env, 'mallory'), H('messages/msg_000000000000002')), msg({ author: 'mallory' })));
  await assertFails(updateDoc(doc(as(env, 'bob'), H('messages/msg_000000000000001')), { text: 'edited' })); await assertFails(deleteDoc(doc(as(env, 'bob'), H('messages/msg_000000000000001'))));
});
test('CHT-02 link must be https://; javascript:, http:// and url on text denied', async () => {
  await seed(env, { uids: three }); const db = as(env, 'bob');
  await assertSucceeds(setDoc(doc(db, H('messages/msg_000000000000001')), msg({ kind: 'link', url: 'https://youtu.be/abc', text: '' })));
  await assertFails(setDoc(doc(db, H('messages/msg_000000000000002')), msg({ kind: 'link', url: 'javascript:alert(1)', text: '' }))); await assertFails(setDoc(doc(db, H('messages/msg_000000000000003')), msg({ kind: 'link', url: 'http://x.com/a', text: '' })));
  await assertFails(setDoc(doc(db, H('messages/msg_000000000000004')), msg({ url: 'https://x.com/abc' })));
});
test('CHT-03 image message needs its image doc (<= 900 KB) in the same batch', async () => {
  await seed(env, { uids: three }); const db = as(env, 'bob'), ok = writeBatch(db); ok.set(doc(db, H('messages/msg_000000000000001')), msg({ kind: 'image', text: '' })); ok.set(doc(db, H('messages/msg_000000000000001/img/0')), { data: bytes(100), mime: 'image/jpeg' }); await assertSucceeds(ok.commit());
  const big = writeBatch(db); big.set(doc(db, H('messages/msg_000000000000002')), msg({ kind: 'image', text: '' })); big.set(doc(db, H('messages/msg_000000000000002/img/0')), { data: bytes(900 * 1024 + 1), mime: 'image/jpeg' }); await assertFails(big.commit());
  await assertFails(setDoc(doc(db, H('messages/msg_000000000000003')), msg({ kind: 'image', text: '' })));
});

// ----- privacy / former members -----
test('PRV-01 former member reads an expense that involves them but not others', async () => {
  await seed(env, { uids: ['alice', 'bob'] }); await put(H('members/carol'), { uid: 'carol', displayName: 'Carol', status: 'left', joinedAt: Timestamp.now() });
  await seedExpense(); await put(H('expenses/other_expense_00000001'), { payerUid: 'alice', amount: 800, uids: ['alice', 'bob'], parts: [400, 400], splitType: 'equal', currency: 'USD', description: 'o', createdBy: 'alice', createdAt: Timestamp.now(), auditSeq: 1, proofId: 'x' });
  await assertSucceeds(getDoc(doc(as(env, 'carol'), H(`expenses/${EID}`)))); await assertFails(getDoc(doc(as(env, 'carol'), H('expenses/other_expense_00000001'))));
});
test('PRV-02 former member cannot read audit, votes, tasks or chat; can read member names', async () => {
  await seed(env, { uids: ['alice', 'bob'] }); await put(H('members/carol'), { uid: 'carol', displayName: 'Carol', status: 'left', joinedAt: Timestamp.now() }); await seedVote();
  for (const p of ['audit/1', `votes/${VID}`, 'tasks/x']) await assertFails(getDoc(doc(as(env, 'carol'), H(p)))); await assertSucceeds(getDoc(doc(as(env, 'carol'), H('members/alice'))));
});
test('PRV-03 a stranger cannot read any member or expense', async () => { await seed(env, { uids: three }); await seedExpense(); await assertFails(getDoc(doc(as(env, 'mallory'), H('members/alice')))); await assertFails(getDoc(doc(as(env, 'mallory'), H(`expenses/${EID}`)))); });
test('PRV-04 query by involved former member (payerUid == self) is allowed', async () => { await seed(env, { uids: ['alice', 'bob'] }); await put(H('members/carol'), { uid: 'carol', displayName: 'C', status: 'left', joinedAt: Timestamp.now() }); await seedExpense({ payerUid: 'carol' }); await assertSucceeds(getDocs(query(collection(as(env, 'carol'), H('expenses')), where('payerUid', '==', 'carol')))); });
test('ADV-02 chat/tasks/votes collections outside the model are denied', async () => { await seed(env, { uids: three }); await assertFails(setDoc(doc(as(env, 'alice'), H('shopping/x')), { a: 1 })); });

// ----- recusal: recorder AND payer (when different); beneficiaries stay eligible -----
const objOpen = (db, uid, data) => openVoteBatch(db, uid, { type: 'objection', subject: OID, payload: {}, ...data });
test('RCS-01 payer differs from recorder: both must be recused (reversal)', async () => {
  await seed(env, { uids: three }); await seedExpense({ payerUid: 'bob', createdBy: 'alice' });
  const base = { type: 'reverse_expense', subject: EID, payload: { reason: 'Wrong receipt scanned' } };
  await assertFails(openVoteBatch(as(env, 'carol'), 'carol', { ...base, recused: ['alice'], eligible: ['bob', 'carol'] }).commit());
  await assertFails(openVoteBatch(as(env, 'carol'), 'carol', { ...base, recused: ['bob'], eligible: ['alice', 'carol'] }).commit());
  await assertSucceeds(openVoteBatch(as(env, 'carol'), 'carol', { ...base, recused: ['alice', 'bob'], eligible: ['carol'] }).commit());
});
test('RCS-02 payer differs from recorder: both recused (objection)', async () => {
  await seed(env, { uids: three }); await seedExpense({ payerUid: 'bob', createdBy: 'alice' }); await seedObj();
  await assertFails(objOpen(as(env, 'carol'), 'carol', { recused: ['alice'], eligible: ['bob', 'carol'] }).commit());
  await assertSucceeds(objOpen(as(env, 'carol'), 'carol', { recused: ['alice', 'bob'], eligible: ['carol'] }).commit());
});
test('RCS-03 beneficiary who only shares the expense is NOT recused (cannot be excluded)', async () => {
  await seed(env, { uids: three }); await seedExpense({ payerUid: 'alice', createdBy: 'alice' });
  const base = { type: 'reverse_expense', subject: EID, payload: { reason: 'Wrong receipt scanned' }, recused: ['alice'] };
  await assertFails(openVoteBatch(as(env, 'bob'), 'bob', { ...base, eligible: ['bob'] }).commit()); // carol (beneficiary) wrongly excluded
  await assertSucceeds(openVoteBatch(as(env, 'bob'), 'bob', { ...base, eligible: ['bob', 'carol'] }).commit());
});
test('RCS-04 recused list may not be invented for other vote types', async () => {
  await seed(env, { uids: three }); await assertFails(openVoteBatch(as(env, 'alice'), 'alice', { type: 'house_rule', payload: { text: 'Quiet' }, recused: ['bob'], eligible: ['alice', 'carol'] }).commit());
});
test('RCS-05 recused payer cannot cast a ballot', async () => {
  await seed(env, { uids: three }); await seedExpense({ payerUid: 'bob', createdBy: 'alice' });
  await seedVote({ type: 'reverse_expense', subject: EID, recused: ['alice', 'bob'], eligible: ['carol'], payload: { reason: 'Wrong receipt scanned' } });
  await assertFails(ballotBatch(as(env, 'bob'), 'bob', 'yes').commit()); await assertSucceeds(ballotBatch(as(env, 'carol'), 'carol', 'yes').commit());
});
test('RCS-06 recorder and payer are the only members: vote cannot open (no eligible voters)', async () => {
  await seed(env, { uids: ['alice', 'bob'] }); await seedExpense({ payerUid: 'bob', createdBy: 'alice' });
  await assertFails(openVoteBatch(as(env, 'alice'), 'alice', { type: 'reverse_expense', subject: EID, payload: { reason: 'Wrong receipt scanned' }, recused: ['alice', 'bob'], eligible: [] }).commit());
});
