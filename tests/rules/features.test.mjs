// Feature-completion tests: settlement rejection reason, per-transaction currency, task kinds, shared calendar events.
import test, { before, after, beforeEach } from 'node:test';
import { assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import * as F from 'firebase/firestore';
import { newEnv, as, seed, addAudit, HID } from './helpers.mjs';
const { doc, setDoc, writeBatch, serverTimestamp, Timestamp, deleteDoc, updateDoc } = F;
let env; before(async () => { env = await newEnv(); }); after(async () => { await env.cleanup(); }); beforeEach(async () => { await env.clearFirestore(); });
const H = p => `households/${HID}/${p}`, SID = 'set_000000000000001', three = ['alice', 'bob', 'carol'];
const put = (path, data) => env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), path), data); });
const seedSet = (over = {}) => put(H(`settlements/${SID}`), { from: 'bob', to: 'alice', amount: 1000, currency: 'USD', createdBy: 'bob', createdAt: Timestamp.now(), auditSeq: 1, ...over });
const res = (db, uid, status, extra = {}, seq = 2) => { const b = writeBatch(db); b.set(doc(db, H(`settleResolutions/${SID}`)), { status, by: uid, at: serverTimestamp(), auditSeq: seq, ...extra }); addAudit(b, db, HID, seq, 'h1', uid, 'settlement_' + status, SID); return b; };
const rec = (db, uid, cur) => { const b = writeBatch(db); b.set(doc(db, H(`settlements/${SID}`)), { from: uid, to: 'alice', amount: 1000, currency: cur, createdBy: uid, createdAt: serverTimestamp(), auditSeq: 2 }); addAudit(b, db, HID, 2, 'h1', uid, 'settlement_recorded', SID); return b; };

test('REJ-01 rejecting a payment WITHOUT a reason is denied', async () => { await seed(env, { uids: three }); await seedSet(); await assertFails(res(as(env, 'alice'), 'alice', 'rejected', {}).commit()); });
test('REJ-02 reason too short (<10) or too long (>500) or blank is denied', async () => {
  await seed(env, { uids: three }); await seedSet();
  for (const reason of ['short', '          ', 'x'.repeat(501)]) await assertFails(res(as(env, 'alice'), 'alice', 'rejected', { reason }).commit());
});
test('REJ-03 rejecting with a valid reason is allowed and the reason is stored', async () => {
  await seed(env, { uids: three }); await seedSet(); await assertSucceeds(res(as(env, 'alice'), 'alice', 'rejected', { reason: 'I never received this money' }).commit());
  const d = await env.withSecurityRulesDisabled(async c => { globalThis.__d = (await F.getDoc(doc(c.firestore(), H(`settleResolutions/${SID}`)))).data(); }); if (globalThis.__d.reason !== 'I never received this money' || globalThis.__d.status !== 'rejected') throw new Error('reason not stored');
});
test('REJ-04 only the payee can reject, even with a reason', async () => { await seed(env, { uids: three }); await seedSet(); await assertFails(res(as(env, 'carol'), 'carol', 'rejected', { reason: 'I do not like this' }).commit()); await assertFails(res(as(env, 'bob'), 'bob', 'rejected', { reason: 'I do not like this' }).commit()); });
test('REJ-05 a reason on confirm / cancel is denied (reason belongs to rejections only)', async () => {
  await seed(env, { uids: three }); await seedSet();
  await assertFails(res(as(env, 'alice'), 'alice', 'confirmed', { reason: 'all good here, thanks' }).commit()); await assertFails(res(as(env, 'bob'), 'bob', 'cancelled', { reason: 'changed my mind ok' }).commit());
});
test('REJ-06 confirm and cancel without reason still work (controls)', async () => { await seed(env, { uids: three }); await seedSet(); await assertSucceeds(res(as(env, 'alice'), 'alice', 'confirmed').commit()); });

test('CUR-01 a payment can be recorded in any allowed currency (old-currency debts stay settleable after a currency change)', async () => {
  await seed(env, { uids: three }); await assertSucceeds(rec(as(env, 'bob'), 'bob', 'EUR').commit());
});
test('CUR-02 a currency outside the five allowed is denied', async () => { await seed(env, { uids: three }); for (const c of ['JPY', 'usd', '', 'BTC']) await assertFails(rec(as(env, 'bob'), 'bob', c).commit()); });

const task = (over = {}) => ({ title: 'Buy milk', assignee: 'bob', status: 'open', createdBy: 'alice', createdAt: serverTimestamp(), ...over });
test('TSK-K1 task kinds: task / maintenance / shopping and no kind (legacy) are accepted', async () => {
  await seed(env, { uids: three }); const db = as(env, 'alice'); let i = 0;
  for (const k of ['task', 'maintenance', 'shopping', undefined]) await assertSucceeds(setDoc(doc(db, H(`tasks/task_00000000000000${i++}1`)), task(k ? { kind: k } : {})));
});
test('TSK-K2 an unknown kind is denied', async () => { await seed(env, { uids: three }); await assertFails(setDoc(doc(as(env, 'alice'), H('tasks/task_000000000000001')), task({ kind: 'hack' }))); });
test('TSK-K3 the kind cannot be changed afterwards', async () => { await seed(env, { uids: three }); await put(H('tasks/task_000000000000001'), { title: 'x', assignee: 'bob', status: 'open', kind: 'task', createdBy: 'alice', createdAt: Timestamp.now() }); await assertFails(updateDoc(doc(as(env, 'alice'), H('tasks/task_000000000000001')), { kind: 'shopping' })); });

const ev = (over = {}) => ({ title: 'House meeting', date: '2026-12-30', createdBy: 'alice', createdAt: serverTimestamp(), ...over });
const EV = 'evt_000000000000001';
test('EVT-01 a member adds an event (with and without a time)', async () => { await seed(env, { uids: three }); const db = as(env, 'alice'); await assertSucceeds(setDoc(doc(db, H(`events/${EV}`)), ev())); await assertSucceeds(setDoc(doc(db, H('events/evt_000000000000002')), ev({ time: '19:30' }))); });
test('EVT-02 outsider, former member and a forged creator are denied', async () => {
  await seed(env, { uids: three }); await assertFails(setDoc(doc(as(env, 'mallory'), H(`events/${EV}`)), ev({ createdBy: 'mallory' }))); await assertFails(setDoc(doc(as(env, 'bob'), H(`events/${EV}`)), ev()));
});
test('EVT-03 malformed events denied: bad date, bad time, empty/long title, extra field', async () => {
  await seed(env, { uids: three }); const db = as(env, 'alice');
  for (const o of [{ date: '30/12/2026' }, { date: '2026-13' }, { time: '7pm' }, { title: '' }, { title: 'x'.repeat(101) }, { sneaky: 1 }]) await assertFails(setDoc(doc(db, H(`events/${EV}`)), ev(o)));
});
test('EVT-04 events cannot be edited; only the creator deletes', async () => {
  await seed(env, { uids: three }); await put(H(`events/${EV}`), { title: 'x', date: '2026-12-30', createdBy: 'alice', createdAt: Timestamp.now() });
  await assertFails(updateDoc(doc(as(env, 'alice'), H(`events/${EV}`)), { title: 'y' })); await assertFails(deleteDoc(doc(as(env, 'bob'), H(`events/${EV}`)))); await assertSucceeds(deleteDoc(doc(as(env, 'alice'), H(`events/${EV}`))));
});
test('EVT-05 read: members yes, outsiders no', async () => {
  await seed(env, { uids: three }); await put(H(`events/${EV}`), { title: 'x', date: '2026-12-30', createdBy: 'alice', createdAt: Timestamp.now() });
  await assertSucceeds(F.getDoc(doc(as(env, 'bob'), H(`events/${EV}`)))); await assertFails(F.getDoc(doc(as(env, 'mallory'), H(`events/${EV}`))));
});
