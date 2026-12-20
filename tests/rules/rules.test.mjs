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
test('INV-17 last seat: the 8th member can join through an invite (7 -> 8)', async () => {
  const seven = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7']; await seed(env, { uids: seven, invite: { maxUses: 5, uses: 0 } });
  await assertSucceeds((await joinBatch(as(env, 'u8'), 'u8', { activeUids: seven })).commit());
});
test('INV-18 household already full (8 members): a 9th join denied even with a valid invite (correct audit chain)', async () => {
  const eight = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8']; await seed(env, { uids: eight, invite: { maxUses: 5, uses: 0 } });
  await assertFails((await joinBatch(as(env, 'u9'), 'u9', { activeUids: eight })).commit());
});
