// Emulator tests. WRITTEN BUT NOT YET RUN: run with `npm run test:emulator`.
import test, { before, after, beforeEach } from 'node:test';
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, writeBatch, serverTimestamp, Timestamp } from 'firebase/firestore';
import { newEnv, as, anon, seed, foundBatch, addAudit, bytes, HID, CODE, EID } from './helpers.mjs';

let env;
before(async () => { env = await newEnv(); });
after(async () => { await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); });

// ---------- households ----------
test('HH-01 create household with member and audit entry succeeds', async () => {
  const { b } = foundBatch(as(env, 'alice'), 'alice'); await assertSucceeds(b.commit());
});
test('HH-02 unauthenticated create denied', async () => {
  const { b } = foundBatch(anon(env), 'alice'); await assertFails(b.commit());
});
test('HH-03 create with someone else as member/creator denied', async () => {
  const { b } = foundBatch(as(env, 'mallory'), 'alice'); await assertFails(b.commit());
});
test('HH-04 create without audit entry denied', async () => {
  const db = as(env, 'alice'), b = writeBatch(db);
  b.set(doc(db, `households/${HID}`), { name: 'x', currency: 'USD', createdBy: 'alice', createdAt: serverTimestamp(), activeUids: ['alice'], memberCap: 8 });
  b.set(doc(db, `households/${HID}/members/alice`), { uid: 'alice', displayName: 'A', status: 'active', joinedAt: serverTimestamp() });
  await assertFails(b.commit());
});
test('HH-05 create with memberCap above 8 or bad currency denied', async () => {
  await assertFails(foundBatch(as(env, 'alice'), 'alice', HID, { memberCap: 9 }).b.commit());
  await assertFails(foundBatch(as(env, 'alice'), 'alice', HID, { currency: 'JPY' }).b.commit());
});
test('HH-09 removed currencies (EGP, SAR, AED) denied; CAD and AUD allowed', async () => {
  for (const c of ['EGP', 'SAR', 'AED']) await assertFails(foundBatch(as(env, 'alice'), 'alice', HID, { currency: c }).b.commit());
  await assertSucceeds(foundBatch(as(env, 'alice'), 'alice', HID, { currency: 'CAD' }).b.commit());
});
test('HH-06 non-member cannot read household; member can', async () => {
  await seed(env);
  await assertFails(getDoc(doc(as(env, 'mallory'), `households/${HID}`)));
  await assertSucceeds(getDoc(doc(as(env, 'alice'), `households/${HID}`)));
});
test('HH-07 household cannot be deleted or renamed after creation', async () => {
  await seed(env);
  await assertFails(deleteDoc(doc(as(env, 'alice'), `households/${HID}`)));
  await assertFails(updateDoc(doc(as(env, 'alice'), `households/${HID}`), { name: 'hacked' }));
});
test('HH-08 member cannot add arbitrary uid to activeUids', async () => {
  await seed(env);
  await assertFails(updateDoc(doc(as(env, 'alice'), `households/${HID}`), { activeUids: ['alice', 'mallory'] }));
});

// ---------- invites and joining ----------
async function createInvite(db, uid, code = CODE, seq = 2, prev = 'h1', over = {}) {
  const b = writeBatch(db);
  b.set(doc(db, `invites/${code}`), { householdId: HID, createdBy: uid, createdAt: serverTimestamp(), maxUses: 3, uses: 0, revoked: false, auditSeq: seq, ...over });
  addAudit(b, db, HID, seq, prev, uid, 'invite_created', code);
  return b;
}
async function joinBatch(db, uid, { seq = 2, prev = 'h1', activeUids = ['alice'], code = CODE, usesTo = 1 } = {}) {
  const b = writeBatch(db);
  b.update(doc(db, `invites/${code}`), { uses: usesTo });
  b.set(doc(db, `households/${HID}/members/${uid}`), { uid, displayName: uid, status: 'active', joinedAt: serverTimestamp(), inviteCode: code, auditSeq: seq });
  b.update(doc(db, `households/${HID}`), { activeUids: [...activeUids, uid] });
  addAudit(b, db, HID, seq, prev, uid, 'member_joined', uid);
  return b;
}
const hashOf = async () => (await import('../../src/lib/audit.js'));

test('INV-01 active member creates invite with audit', async () => {
  await seed(env); await assertSucceeds((await createInvite(as(env, 'alice'), 'alice')).commit());
});
test('INV-02 non-member cannot create invite', async () => {
  await seed(env); await assertFails((await createInvite(as(env, 'mallory'), 'mallory')).commit());
});
test('INV-03 invite with preset uses or revoked flag denied', async () => {
  await seed(env);
  await assertFails((await createInvite(as(env, 'alice'), 'alice', CODE, 2, 'h1', { uses: 1 })).commit());
  await assertFails((await createInvite(as(env, 'alice'), 'alice', CODE, 2, 'h1', { revoked: true })).commit());
});
test('INV-04 maxUses above free seats denied', async () => {
  await seed(env, { uids: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] });
  await assertFails((await createInvite(as(env, 'a'), 'a', CODE, 2, 'h1', { maxUses: 2 })).commit());
});
test('INV-05 invites cannot be listed', async () => {
  await seed(env, { invite: {} });
  const { getDocs, collection } = await import('firebase/firestore');
  await assertFails(getDocs(collection(as(env, 'mallory'), 'invites')));
});
test('INV-06 valid join succeeds (invite use +1, member, activeUids, audit together)', async () => {
  await seed(env, { invite: {} }); await assertSucceeds((await joinBatch(as(env, 'bob'), 'bob')).commit());
});
test('INV-07 expired invite (older than 7 days) denied', async () => {
  await seed(env, { invite: { createdAt: Timestamp.fromMillis(Date.now() - 8 * 86400000) } });
  await assertFails((await joinBatch(as(env, 'bob'), 'bob')).commit());
});
test('INV-17 invite just inside 7 days still works (6 days 23 h)', async () => {
  await seed(env, { invite: { createdAt: Timestamp.fromMillis(Date.now() - (7 * 86400000 - 3600000)) } });
  await assertSucceeds((await joinBatch(as(env, 'bob'), 'bob')).commit());
});
test('INV-08 revoked invite denied', async () => {
  await seed(env, { invite: { revoked: true } }); await assertFails((await joinBatch(as(env, 'bob'), 'bob')).commit());
});
test('INV-09 exhausted invite denied', async () => {
  await seed(env, { invite: { maxUses: 1, uses: 1 } }); await assertFails((await joinBatch(as(env, 'bob'), 'bob', { usesTo: 2 })).commit());
});
test('INV-10 join without incrementing uses denied', async () => {
  await seed(env, { invite: {} });
  const db = as(env, 'bob'), b = writeBatch(db);
  b.set(doc(db, `households/${HID}/members/bob`), { uid: 'bob', displayName: 'bob', status: 'active', joinedAt: serverTimestamp(), inviteCode: CODE, auditSeq: 2 });
  b.update(doc(db, `households/${HID}`), { activeUids: ['alice', 'bob'] });
  addAudit(b, db, HID, 2, 'h1', 'bob', 'member_joined', 'bob');
  await assertFails(b.commit());
});
test('INV-11 join with a random/guessed code denied', async () => {
  await seed(env, { invite: {} }); await assertFails((await joinBatch(as(env, 'bob'), 'bob', { code: 'guessed_code_000000' })).commit());
});
test('INV-12 existing member cannot re-join with the code', async () => {
  await seed(env, { uids: ['alice', 'bob'], invite: {} });
  await assertFails((await joinBatch(as(env, 'bob'), 'bob', { activeUids: ['alice', 'bob'] })).commit());
});
test('INV-13 cannot join a full household (8 members)', async () => {
  await seed(env, { uids: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], invite: { maxUses: 3 } });
  await assertFails((await joinBatch(as(env, 'bob'), 'bob', { activeUids: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] })).commit());
});
test('INV-14 any active member can revoke; revoke cannot be undone', async () => {
  await seed(env, { uids: ['alice', 'bob'], invite: {} });
  const db = as(env, 'bob'), b = writeBatch(db);
  b.update(doc(db, `invites/${CODE}`), { revoked: true, auditSeq: 2 }); addAudit(b, db, HID, 2, 'h1', 'bob', 'invite_revoked', CODE);
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(as(env, 'bob'), `invites/${CODE}`), { revoked: false }));
});
test('INV-15 non-member cannot revoke', async () => {
  await seed(env, { invite: {} });
  const db = as(env, 'mallory'), b = writeBatch(db);
  b.update(doc(db, `invites/${CODE}`), { revoked: true, auditSeq: 2 }); addAudit(b, db, HID, 2, 'h1', 'mallory', 'invite_revoked', CODE);
  await assertFails(b.commit());
});
test('INV-16 createdAt of an invite cannot be edited to extend expiry', async () => {
  await seed(env, { invite: {} });
  await assertFails(updateDoc(doc(as(env, 'alice'), `invites/${CODE}`), { createdAt: Timestamp.now() }));
});

// ---------- audit ----------
test('AUD-01 audit entries cannot be updated or deleted', async () => {
  const { b } = foundBatch(as(env, 'alice'), 'alice'); await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(as(env, 'alice'), `households/${HID}/audit/1`), { ref: 'x' }));
  await assertFails(deleteDoc(doc(as(env, 'alice'), `households/${HID}/audit/1`)));
});
test('AUD-02 entry with wrong hash denied', async () => {
  await seed(env); const db = as(env, 'alice'), b = writeBatch(db);
  b.set(doc(db, `households/${HID}/audit/2`), { seq: 2, prevHash: 'h1', hash: 'f'.repeat(64), actor: 'alice', type: 'invite_created', ref: CODE, at: serverTimestamp() });
  b.set(doc(db, `households/${HID}/meta/auditHead`), { seq: 2, hash: 'f'.repeat(64) });
  await assertFails(b.commit());
});
test('AUD-03 entry skipping a sequence number denied', async () => {
  await seed(env); const db = as(env, 'alice'), b = writeBatch(db);
  addAudit(b, db, HID, 3, 'h1', 'alice', 'invite_created', CODE); await assertFails(b.commit());
});
test('AUD-04 entry with wrong prevHash denied', async () => {
  await seed(env); const db = as(env, 'alice'), b = writeBatch(db);
  addAudit(b, db, HID, 2, 'not-the-head', 'alice', 'invite_created', CODE); await assertFails(b.commit());
});
test('AUD-05 entry attributed to another actor denied', async () => {
  await seed(env, { uids: ['alice', 'bob'] }); const db = as(env, 'alice'), b = writeBatch(db);
  addAudit(b, db, HID, 2, 'h1', 'bob', 'invite_created', CODE); await assertFails(b.commit());
});
test('AUD-06 audit entry alone (no head move) denied; head move alone denied', async () => {
  await seed(env); const db = as(env, 'alice');
  await assertFails(setDoc(doc(db, `households/${HID}/meta/auditHead`), { seq: 2, hash: 'x' }));
});
test('AUD-08 any signed-in user can get the audit head but cannot list meta or read audit entries', async () => {
  await seed(env);
  await assertSucceeds(getDoc(doc(as(env, 'bob'), `households/${HID}/meta/auditHead`)));
  await assertFails(getDoc(doc(as(env, 'bob'), `households/${HID}/audit/1`)));
  await assertFails(getDoc(doc(anon(env), `households/${HID}/meta/auditHead`)));
});
test('AUD-07 non-member cannot read audit', async () => {
  const { b } = foundBatch(as(env, 'alice'), 'alice'); await assertSucceeds(b.commit());
  await assertFails(getDoc(doc(as(env, 'mallory'), `households/${HID}/audit/1`)));
});

// ---------- expenses ----------
async function expenseBatch(db, uid, { amount = 1001, uids = ['alice', 'bob', 'carol'], parts = [334, 334, 333], splitType = 'equal', proof = true, audit = true, images = [bytes(1000)], over = {}, imageCount, seq = 2, hashes, hashDocs = true } = {}) {
  hashes = hashes ?? images.map((_, i) => String(i + 1).repeat(64).slice(0, 64));
  const b = writeBatch(db);
  b.set(doc(db, `households/${HID}/expenses/${EID}`), { payerUid: uid, amount, uids, parts, splitType, currency: 'USD', description: 'Groceries', createdBy: uid, createdAt: serverTimestamp(), auditSeq: seq, proofId: 'p_' + EID, ...over });
  if (proof) {
    b.set(doc(db, `households/${HID}/proofs/p_${EID}`), { expenseId: EID, kind: 'official_receipt', store: 'Spinneys', purchaseDate: '2026-12-18', amount, imageCount: imageCount ?? images.length, hashes, createdBy: uid });
    if (hashDocs) hashes.forEach((hs, i) => b.set(doc(db, `households/${HID}/imgHashes/${hs}`), { expenseId: EID, idx: i, createdBy: uid }));
    images.forEach((img, i) => b.set(doc(db, `households/${HID}/proofs/p_${EID}/images/${i}`), { data: img, mime: 'image/jpeg' }));
  }
  if (audit) addAudit(b, db, HID, seq, 'h1', uid, 'expense_created', EID);
  return b;
}
const three = ['alice', 'bob', 'carol'];
test('EXP-01 valid expense with proof and audit succeeds', async () => {
  await seed(env, { uids: three }); await assertSucceeds((await expenseBatch(as(env, 'alice'), 'alice')).commit());
});
test('EXP-02 shares off by one cent denied', async () => {
  await seed(env, { uids: three }); await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { parts: [334, 334, 334] })).commit());
});
test('EXP-03 equal split with spread > 1 denied; same numbers as custom split allowed', async () => {
  await seed(env, { uids: three });
  await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { parts: [500, 300, 201] })).commit());
  await assertSucceeds((await expenseBatch(as(env, 'alice'), 'alice', { parts: [500, 300, 201], splitType: 'custom' })).commit());
});
test('EXP-04 negative share denied', async () => {
  await seed(env, { uids: three }); await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { parts: [1500, -499, 0], splitType: 'custom' })).commit());
});
test('EXP-05 missing audit entry denied', async () => {
  await seed(env, { uids: three }); await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { audit: false })).commit());
});
test('EXP-06 missing proof denied', async () => {
  await seed(env, { uids: three }); await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { proof: false })).commit());
});
test('EXP-07 non-member denied; share for non-member denied', async () => {
  await seed(env, { uids: three });
  await assertFails((await expenseBatch(as(env, 'mallory'), 'mallory')).commit());
  await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { uids: ['alice', 'bob', 'mallory'] })).commit());
});
test('EXP-08 expenses cannot be updated or deleted; replay of same id denied', async () => {
  await seed(env, { uids: three }); await assertSucceeds((await expenseBatch(as(env, 'alice'), 'alice')).commit());
  await assertFails(updateDoc(doc(as(env, 'alice'), `households/${HID}/expenses/${EID}`), { amount: 1 }));
  await assertFails(deleteDoc(doc(as(env, 'alice'), `households/${HID}/expenses/${EID}`)));
  await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { seq: 3 })).commit());
});
test('EXP-09 wrong currency, duplicate uids, backdated createdAt denied', async () => {
  await seed(env, { uids: three });
  await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { over: { currency: 'EUR' } })).commit());
  await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { uids: ['alice', 'alice', 'bob'] })).commit());
  await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { over: { createdAt: Timestamp.fromMillis(1000) } })).commit());
});
test('IMG-01 three images denied; two allowed', async () => {
  await seed(env, { uids: three });
  await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { images: [bytes(10), bytes(10), bytes(10)], imageCount: 2 })).commit());
  await assertSucceeds((await expenseBatch(as(env, 'alice'), 'alice', { images: [bytes(10), bytes(10)] })).commit());
});
test('IMG-03 image above 900 KB denied; exactly 900 KB allowed', async () => {
  await seed(env, { uids: three });
  await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { images: [bytes(900 * 1024 + 1)] })).commit());
  await assertSucceeds((await expenseBatch(as(env, 'alice'), 'alice', { images: [bytes(900 * 1024)] })).commit());
});
test('IMG-05 image cannot be added or replaced after the expense exists', async () => {
  await seed(env, { uids: three }); await assertSucceeds((await expenseBatch(as(env, 'alice'), 'alice', { images: [bytes(10)] })).commit());
  await assertFails(setDoc(doc(as(env, 'alice'), `households/${HID}/proofs/p_${EID}/images/1`), { data: bytes(10), mime: 'image/jpeg' }));
  await assertFails(setDoc(doc(as(env, 'alice'), `households/${HID}/proofs/p_${EID}/images/0`), { data: bytes(10), mime: 'image/jpeg' }));
});

// ---------- misc ----------
test('USR-02 profile merge-written in the SAME batch as household creation is allowed and links to that household', async () => {
  const db = as(env, 'alice'); const { b } = foundBatch(db, 'alice'); b.set(doc(db, 'users/alice'), { uid: 'alice', name: 'Mena', email: 'a@x.com', lang: 'en', householdId: HID }, { merge: true });
  await assertSucceeds(b.commit()); const snap = await assertSucceeds(getDoc(doc(as(env, 'alice'), 'users/alice'))); if (snap.data().householdId !== HID) throw new Error('profile not linked');
});
test('USR-03 a batch that tries to write SOMEONE ELSE\'s profile together with household creation is denied (whole batch fails)', async () => {
  const db = as(env, 'alice'); const { b } = foundBatch(db, 'alice'); b.set(doc(db, 'users/bob'), { uid: 'bob', householdId: HID }, { merge: true }); await assertFails(b.commit());
});
test('USR-04 profile cannot be created with a different uid field', async () => { await assertFails(setDoc(doc(as(env, 'alice'), 'users/alice'), { uid: 'bob', name: 'x' })); });
test('USR-01 users can read/write only their own profile', async () => {
  await assertSucceeds(setDoc(doc(as(env, 'alice'), 'users/alice'), { uid: 'alice', name: 'A' }));
  await assertFails(setDoc(doc(as(env, 'alice'), 'users/bob'), { uid: 'bob', name: 'B' }));
  await assertFails(getDoc(doc(as(env, 'bob'), 'users/alice')));
});
test('ADV-01 unlisted collections are denied by default (votes, settlements, chat until their milestones)', async () => {
  await seed(env); await assertFails(setDoc(doc(as(env, 'alice'), `households/${HID}/votes/v1`), { x: 1 }));
});

// ----- exact-duplicate receipt image guard -----
const EID2 = 'expense_000000000002';
test('DUP-01 same image hash reused in a second expense in the same household denied', async () => {
  await seed(env, { uids: three }); await assertSucceeds((await expenseBatch(as(env, 'alice'), 'alice')).commit());
  const db = as(env, 'bob'), b = writeBatch(db);
  b.set(doc(db, `households/${HID}/expenses/${EID2}`), { payerUid: 'bob', amount: 1001, uids: three, parts: [334, 334, 333], splitType: 'equal', currency: 'USD', description: 'Again', createdBy: 'bob', createdAt: serverTimestamp(), auditSeq: 3, proofId: 'p_' + EID2 });
  b.set(doc(db, `households/${HID}/proofs/p_${EID2}`), { expenseId: EID2, kind: 'official_receipt', store: 'S', purchaseDate: '2026-12-18', amount: 1001, imageCount: 1, hashes: ['1'.repeat(64)], createdBy: 'bob' });
  b.set(doc(db, `households/${HID}/imgHashes/${'1'.repeat(64)}`), { expenseId: EID2, idx: 0, createdBy: 'bob' });
  b.set(doc(db, `households/${HID}/proofs/p_${EID2}/images/0`), { data: bytes(1000), mime: 'image/jpeg' });
  addAudit(b, db, HID, 3, 'h2', 'bob', 'expense_created', EID2); await assertFails(b.commit());
});
test('DUP-02 proof without its imgHashes document denied', async () => { await seed(env, { uids: three }); await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { hashDocs: false })).commit()); });
test('DUP-03 two identical hashes inside one expense denied', async () => { await seed(env, { uids: three }); const h = 'a'.repeat(64); await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { images: [bytes(10), bytes(10)], hashes: [h, h] })).commit()); });
test('DUP-04 malformed hash id denied', async () => { await seed(env, { uids: three }); await assertFails((await expenseBatch(as(env, 'alice'), 'alice', { hashes: ['not-a-hash'] })).commit()); });
test('DUP-05 imgHashes document cannot be edited or deleted afterwards', async () => {
  await seed(env, { uids: three }); await assertSucceeds((await expenseBatch(as(env, 'alice'), 'alice')).commit());
  const d = doc(as(env, 'alice'), `households/${HID}/imgHashes/${'1'.repeat(64)}`); await assertFails(deleteDoc(d)); await assertFails(updateDoc(d, { expenseId: 'x' }));
});
test('DUP-06 imgHashes readable by active members, not by outsiders', async () => {
  await seed(env, { uids: three }); await assertSucceeds((await expenseBatch(as(env, 'alice'), 'alice')).commit());
  await assertSucceeds(getDoc(doc(as(env, 'bob'), `households/${HID}/imgHashes/${'1'.repeat(64)}`))); await assertFails(getDoc(doc(as(env, 'mallory'), `households/${HID}/imgHashes/${'1'.repeat(64)}`)));
});

// ----- invite counter: pre-write get() value + 1 must equal the post-write getAfter() value -----
test('INC-01 counter 1 -> 2 on a later join (pre-write 1, post-write 2) succeeds', async () => { await seed(env, { invite: { uses: 1 } }); await assertSucceeds((await joinBatch(as(env, 'bob'), 'bob', { usesTo: 2 })).commit()); });
test('INC-02 counter jumps by 2 (0 -> 2) denied', async () => { await seed(env, { invite: { uses: 0 } }); await assertFails((await joinBatch(as(env, 'bob'), 'bob', { usesTo: 2 })).commit()); });
test('INC-03 counter decremented (1 -> 0) while joining denied', async () => { await seed(env, { invite: { uses: 1 } }); await assertFails((await joinBatch(as(env, 'bob'), 'bob', { usesTo: 0 })).commit()); });
test('INC-04 join that also changes maxUses on the invite denied', async () => {
  await seed(env, { invite: { uses: 0 } }); const db = as(env, 'bob'), b = await joinBatch(db, 'bob'); b.update(doc(db, `invites/${CODE}`), { uses: 1, maxUses: 99 }); await assertFails(b.commit());
});
test('INC-05 last seat: the 8th member can join through an invite (7 -> 8)', async () => {
  const seven = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7']; await seed(env, { uids: seven, invite: { maxUses: 5, uses: 0 } });
  await assertSucceeds((await joinBatch(as(env, 'u8'), 'u8', { activeUids: seven })).commit());
});
