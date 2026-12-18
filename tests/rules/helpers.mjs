import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, writeBatch, serverTimestamp, Timestamp, Bytes } from 'firebase/firestore';
import { auditHash, ZERO_HASH } from '../../src/lib/audit.js';

export const HID = 'hh_test_household_01', CODE = 'invite_code_abcdef01', EID = 'expense_000000000001';
export async function newEnv() {
  return initializeTestEnvironment({ projectId: 'demo-roomsync', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8080 } });
}
export const as = (env, uid) => env.authenticatedContext(uid).firestore();
export const anon = env => env.unauthenticatedContext().firestore();

/** Writes audit entry + head in a batch. head: 'create' for seq 1 else 'update'. */
export function addAudit(b, db, hid, seq, prev, actor, type, ref) {
  const hash = auditHash(prev, seq, actor, type, ref);
  b.set(doc(db, `households/${hid}/audit/${seq}`), { seq, prevHash: prev, hash, actor, type, ref, at: serverTimestamp() });
  b.set(doc(db, `households/${hid}/meta/auditHead`), { seq, hash });
  return hash;
}
export function foundBatch(db, uid, hid = HID, over = {}) {
  const b = writeBatch(db);
  b.set(doc(db, `households/${hid}`), { name: 'Flat 4', currency: 'EGP', createdBy: uid, createdAt: serverTimestamp(), activeUids: [uid], memberCap: 8, ...over });
  b.set(doc(db, `households/${hid}/members/${uid}`), { uid, displayName: 'Mena', status: 'active', joinedAt: serverTimestamp() });
  const hash = addAudit(b, db, hid, 1, ZERO_HASH, uid, 'household_created', hid);
  return { b, hash };
}
/** Seed (rules disabled) a household with given members, head at seq, and optional invite. */
export async function seed(env, { uids = ['alice'], seq = 1, hash = 'h1', invite = null } = {}) {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore(), { setDoc } = await import('firebase/firestore');
    await setDoc(doc(db, `households/${HID}`), { name: 'Flat 4', currency: 'EGP', createdBy: uids[0], createdAt: Timestamp.now(), activeUids: uids, memberCap: 8 });
    for (const u of uids) await setDoc(doc(db, `households/${HID}/members/${u}`), { uid: u, displayName: u, status: 'active', joinedAt: Timestamp.now() });
    await setDoc(doc(db, `households/${HID}/meta/auditHead`), { seq, hash });
    if (invite) await setDoc(doc(db, `invites/${CODE}`), { householdId: HID, createdBy: uids[0], createdAt: Timestamp.now(), maxUses: 3, uses: 0, revoked: false, auditSeq: 0, ...invite });
  });
}
export const bytes = n => Bytes.fromUint8Array(new Uint8Array(n).fill(1));
