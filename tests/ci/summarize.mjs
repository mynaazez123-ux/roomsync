// Reads a node:test JUnit report, prints passed/failed/skipped, writes a GitHub step summary, fails if too few tests ran.
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
const [file, minStr] = process.argv.slice(2), min = Number(minStr || 0);
if (!existsSync(file)) { console.error('No JUnit report found: the emulator test run did not produce results.'); process.exit(2); }
const xml = readFileSync(file, 'utf8');
const sums = [...xml.matchAll(/<testsuite\b[^>]*>/g)].map(m => m[0]);
const attr = (s, n) => Number((s.match(new RegExp(`\\b${n}="(\\d+)"`)) || [0, 0])[1]);
// the outermost <testsuites> carries totals; fall back to summing testcases
const cases = [...xml.matchAll(/<testcase\b[^>]*?(\/>|>[\s\S]*?<\/testcase>)/g)].map(m => m[0]);
const root = (xml.match(/<testsuites\b[^>]*>/) || [''])[0];
// prefer the totals node:test writes on <testsuites>; they match its own 'ℹ tests/pass/fail' lines
const nCases = (xml.match(/<testcase\b/g) || []).length, nFail = (xml.match(/<failure\b|<error\b/g) || []).length, nSkip = (xml.match(/<skipped\b/g) || []).length;
let total = attr(root, 'tests') || nCases, failed = attr(root, 'failures') + attr(root, 'errors'), skipped = attr(root, 'skipped'), passed = total - failed - skipped;
if (!attr(root, 'tests')) { failed = nFail; skipped = nSkip; passed = total - failed - skipped; }
const line = `Emulator rules tests: ${passed} passed, ${failed} failed, ${skipped} skipped (of ${total})`;
console.log(line);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${line}\n\nProject: demo-roomsync (emulator only). Rules loaded from firestore.rules.\n`);
if (total < min) { console.error(`Expected at least ${min} tests but only ${total} ran.`); process.exit(3); }
process.exit(failed ? 1 : 0);
