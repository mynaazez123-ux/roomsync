import { sha256Hex } from './sha256.js';
export const ZERO_HASH = '0'.repeat(64);
// Must match the expression in firestore.rules exactly.
export const auditHash = (prev, seq, actor, type, ref) => sha256Hex(`${prev}|${seq}|${actor}|${type}|${ref}`);
export function verifyChain(entries) { // entries sorted by seq
  let prev = ZERO_HASH;
  for (const [i, e] of entries.entries()) {
    if (e.seq !== i + 1 || e.prevHash !== prev || e.hash !== auditHash(prev, e.seq, e.actor, e.type, e.ref)) return { ok: false, at: e.seq };
    prev = e.hash;
  }
  return { ok: true };
}
