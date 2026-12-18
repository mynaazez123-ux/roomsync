import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomInt } from 'node:crypto';
import { parseMinor, splitEqual, splitWeighted, validateShares, negateShares, MoneyError } from '../src/lib/money.js';
import { sha256Hex } from '../src/lib/sha256.js';

const ids = n => Array.from({ length: n }, (_, i) => `u${i + 1}`);
const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

test('sha256 matches node crypto', () => {
  for (const s of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'é漢字', 'e1:u3']) {
    assert.equal(sha256Hex(s), createHash('sha256').update(s).digest('hex'));
  }
});
test('RND-05 more than 2 decimals rejected, junk rejected', () => {
  for (const bad of ['1.234', '1e3', '-5', '0', '0.00', '', 'abc', '1..2', '12345678901234'])
    assert.throws(() => parseMinor(bad), MoneyError, bad);
});
test('parse valid amounts', () => {
  assert.equal(parseMinor('12.34'), 1234); assert.equal(parseMinor('12.3'), 1230);
  assert.equal(parseMinor('12'), 1200); assert.equal(parseMinor('0,05'), 5);
});
test('RND-01/02 equal split sums exactly, spread <= 1 (10,000 cases)', () => {
  for (let i = 0; i < 10000; i++) {
    const n = randomInt(1, 9), total = randomInt(1, 10_000_000), m = ids(n);
    const s = splitEqual(total, m, `e${i}`);
    assert.equal(sum(s), total);
    assert.ok(validateShares(total, s, { equal: true }));
  }
});
test('RND-03 deterministic', () => {
  assert.deepEqual(splitEqual(1001, ids(3), 'e1'), splitEqual(1001, ids(3), 'e1'));
});
test('RND-04 extra cents spread across members over many expenses', () => {
  const m = ids(3), got = Object.fromEntries(m.map(x => [x, 0]));
  for (let i = 0; i < 3000; i++) { const s = splitEqual(100, m, `exp${i}`); for (const k of m) got[k] += s[k]; }
  // each expects 1/3 * 3000 * 100 = 100000; tolerance 3%
  for (const k of m) assert.ok(Math.abs(got[k] - 100000) < 3000, `${k}=${got[k]}`);
});
test('RND-07 weighted split sums exactly and is deterministic', () => {
  for (let i = 0; i < 5000; i++) {
    const n = randomInt(1, 9), w = Object.fromEntries(ids(n).map(x => [x, randomInt(0, 101)]));
    if (sum(w) === 0) continue;
    const total = randomInt(1, 5_000_000), s = splitWeighted(total, w, `e${i}`);
    assert.equal(sum(s), total);
    for (const [k, v] of Object.entries(s)) {
      const exact = (total * w[k]) / sum(w);
      assert.ok(Math.abs(v - exact) < 1, 'within 1 minor unit of exact');
    }
    assert.deepEqual(s, splitWeighted(total, w, `e${i}`));
  }
});
test('RND-08/09 validators reject off-by-one sum and wide spread', () => {
  assert.equal(validateShares(100, { a: 50, b: 49 }), false);
  assert.equal(validateShares(100, { a: 51, b: 49 }, { equal: true }), false);
  assert.equal(validateShares(100, { a: 50, b: 50 }, { equal: true }), true);
});
test('member count 1..8 only, no duplicates', () => {
  assert.throws(() => splitEqual(100, ids(9), 'e'), MoneyError);
  assert.throws(() => splitEqual(100, [], 'e'), MoneyError);
  assert.throws(() => splitEqual(100, ['a', 'a'], 'e'), MoneyError);
});
test('reversal negates shares exactly and nets to zero', () => {
  const s = splitEqual(1001, ids(3), 'e9'), r = negateShares(s);
  for (const k of Object.keys(s)) assert.equal(s[k] + r[k], 0);
});
test('RND-06 no floating-point arithmetic in money code', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/lib/money.js', import.meta.url), 'utf8');
  assert.ok(!/parseFloat|toFixed|Math\.round/.test(src));
});
