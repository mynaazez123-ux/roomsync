// Diagnostic only (CI): for a rule that raises "evaluation error", find the first top-level && clause whose inclusion causes the error.
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { foundBatch, as } from '../rules/helpers.mjs';
const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const lines = rules.split('\n');
function exprAt(startLine) { // 1-based line of "allow create: if ..."
  let i = startLine - 1, txt = ''; const first = lines[i]; const head = first.slice(0, first.indexOf('if ') + 3);
  for (; ; i++) { txt += (i === startLine - 1 ? first.slice(head.length) : '\n' + lines[i]); if (lines[i].trimEnd().endsWith(';')) break; }
  return { head, body: txt.replace(/;\s*$/, ''), endLine: i + 1 };
}
function splitTop(s) { const out = []; let d = 0, cur = '', q = null; for (let k = 0; k < s.length; k++) { const c = s[k]; if (q) { cur += c; if (c === q) q = null; continue; } if (c === "'") { q = c; cur += c; continue; } if ('([{'.includes(c)) d++; if (')]}'.includes(c)) d--; if (d === 0 && s.startsWith('&&', k)) { out.push(cur.trim()); cur = ''; k++; continue; } cur += c; } out.push(cur.trim()); return out; }
async function runWith(startLine, endLine, head, newExpr, scenario) {
  const pad = '\n'.repeat(endLine - startLine);
  const text = lines.slice(0, startLine - 1).join('\n') + (startLine > 1 ? '\n' : '') + head + newExpr.replace(/\n/g, ' ') + ';' + pad + '\n' + lines.slice(endLine).join('\n');
  const env = await initializeTestEnvironment({ projectId: 'demo-roomsync', firestore: { rules: text, host: '127.0.0.1', port: 8080 } });
  await env.clearFirestore();
  try { await scenario(env); return { ok: true }; } catch (e) { return { ok: false, msg: String(e.message || e).replace(/\s+/g, ' ') }; } finally { await env.cleanup(); }
}
const targets = [['households create', 80, env => foundBatch(as(env, 'alice'), 'alice').b.commit()], ['members create', 127, env => foundBatch(as(env, 'alice'), 'alice').b.commit()], ['audit create', 169, env => foundBatch(as(env, 'alice'), 'alice').b.commit()], ['auditHead create', 193, env => foundBatch(as(env, 'alice'), 'alice').b.commit()]];
for (const [name, line, scenario] of targets) {
  const { head, body, endLine } = exprAt(line); const parts = splitTop(body); console.log(`BISECT ${name} (L${line}): ${parts.length} clauses`);
  let found = false;
  for (let k = 1; k <= parts.length; k++) {
    const r = await runWith(line, endLine, head, parts.slice(0, k).join(' && '), scenario);
    const errHere = r.msg && new RegExp(`evaluation error at L${line}:`).test(r.msg);
    if (errHere) { console.log(`BISECT ${name}: first clause that raises an evaluation error is #${k}: ${parts[k - 1].slice(0, 300)}`); found = true; break; }
    if (r.ok) { console.log(`BISECT ${name}: all ${k} clauses so far OK (write succeeded)`); found = true; break; }
  }
  if (!found) console.log(`BISECT ${name}: no evaluation error found while adding clauses`);
}
