// Money in integer minor units (cents). No floating-point arithmetic on amounts.
// v1.1 rules: max 2 decimals (reject more), shares sum exactly, rounding spread fairly.
import { sha256Hex } from './sha256.js';

export class MoneyError extends Error {}

/** "12.34" -> 1234. Rejects >2 decimals, negatives, exponents, junk. */
export function parseMinor(input) {
  const s = String(input).trim().replace(',', '.');
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(s)) {
    throw new MoneyError('invalid_amount');
  }
  const [whole, frac = ''] = s.split('.');
  const minor = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(minor) || minor <= 0) throw new MoneyError('invalid_amount');
  return minor;
}

export function formatMinor(minor, locale = 'en', currency = 'USD') {
  const sign = minor < 0 ? -1 : 1, abs = Math.abs(minor);
  const text = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(sign * Number(text));
}

const rankKey = (expenseId, memberId) => sha256Hex(`${expenseId}:${memberId}`);

function rankedMembers(expenseId, ids) {
  return [...ids].sort((a, b) => {
    const ka = rankKey(expenseId, a), kb = rankKey(expenseId, b);
    return ka < kb ? -1 : ka > kb ? 1 : a < b ? -1 : 1;
  });
}

/** Equal split. base = floor(total/n); the remainder cents go to members in hash-ranked order. */
export function splitEqual(totalMinor, memberIds, expenseId) {
  assertSplitInput(totalMinor, memberIds);
  const n = memberIds.length, base = Math.floor(totalMinor / n), r = totalMinor - base * n;
  const extra = new Set(rankedMembers(expenseId, memberIds).slice(0, r));
  return Object.fromEntries(memberIds.map(id => [id, base + (extra.has(id) ? 1 : 0)]));
}

/** Weighted split (percent or custom weights, integers >= 0) by largest remainder, same tie-break. */
export function splitWeighted(totalMinor, weights, expenseId) {
  const ids = Object.keys(weights);
  assertSplitInput(totalMinor, ids);
  let sum = 0;
  for (const id of ids) {
    const w = weights[id];
    if (!Number.isSafeInteger(w) || w < 0) throw new MoneyError('invalid_weight');
    sum += w;
  }
  if (sum <= 0) throw new MoneyError('invalid_weight');
  const rows = ids.map(id => {
    const prod = totalMinor * weights[id]; // safe: totalMinor < 1e12, weights small
    return { id, floor: Math.floor(prod / sum), rem: prod % sum };
  });
  let left = totalMinor - rows.reduce((a, r) => a + r.floor, 0);
  const order = new Map(rankedMembers(expenseId, ids).map((id, i) => [id, i]));
  rows.sort((a, b) => b.rem - a.rem || order.get(a.id) - order.get(b.id));
  for (const r of rows) if (left > 0 && r.rem > 0) { r.floor++; left--; }
  for (const r of rows) if (left > 0) { r.floor++; left--; } // only if all remainders were 0 (cannot happen), safety
  return Object.fromEntries(rows.map(r => [r.id, r.floor]));
}

function assertSplitInput(totalMinor, ids) {
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) throw new MoneyError('invalid_amount');
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 8 || new Set(ids).size !== ids.length) {
    throw new MoneyError('invalid_members');
  }
}

/** Mirror of what Firestore rules will check: exact sum, equal-split spread <= 1. */
export function validateShares(totalMinor, shares, { equal = false } = {}) {
  const v = Object.values(shares);
  if (v.some(x => !Number.isSafeInteger(x) || x < 0)) return false;
  if (v.reduce((a, b) => a + b, 0) !== totalMinor) return false;
  return !equal || Math.max(...v) - Math.min(...v) <= 1;
}

/** Reversal entry: exact negation of the original shares. */
export function negateShares(shares) {
  return Object.fromEntries(Object.entries(shares).map(([k, v]) => [k, -v]));
}
