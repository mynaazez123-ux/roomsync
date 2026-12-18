import test from 'node:test'; import assert from 'node:assert/strict'; import { createHash } from 'node:crypto';
import { auditHash, verifyChain, ZERO_HASH } from '../src/lib/audit.js';
import { checkImages, estimateDocBytes, MAX_DOC_BYTES } from '../src/lib/docsize.js';
const mk = (n) => { const out = []; let prev = ZERO_HASH; for (let s = 1; s <= n; s++) { const e = { seq: s, prevHash: prev, actor: 'u1', type: 'expense_created', ref: 'e' + s }; e.hash = auditHash(prev, s, e.actor, e.type, e.ref); out.push(e); prev = e.hash; } return out; };
test('audit hash equals sha256 of the documented string', () =>
  assert.equal(auditHash('a', 2, 'u', 't', 'r'), createHash('sha256').update('a|2|u|t|r').digest('hex')));
test('valid chain verifies; tampering is detected', () => {
  const c = mk(5); assert.deepEqual(verifyChain(c), { ok: true });
  const t = structuredClone(c); t[2].ref = 'forged'; assert.deepEqual(verifyChain(t), { ok: false, at: 3 });
  const d = c.filter(e => e.seq !== 3); assert.equal(verifyChain(d).ok, false);
});
test('image limits: 1-2 images, <= 900 KB each, doc under 1 MiB', () => {
  assert.equal(checkImages([new Uint8Array(900 * 1024)]).ok, true);
  assert.equal(checkImages([new Uint8Array(900 * 1024 + 1)]).reason, 'image_too_large');
  assert.equal(checkImages([]).reason, 'image_count');
  assert.equal(checkImages([new Uint8Array(1), new Uint8Array(1), new Uint8Array(1)]).reason, 'image_count');
  assert.ok(estimateDocBytes('households/x/proofs/p_x/images/0', { data: new Uint8Array(900 * 1024), mime: 'image/jpeg' }) < MAX_DOC_BYTES);
});
