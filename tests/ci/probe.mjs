// Diagnostic only (CI): tries tiny rule snippets in the emulator to find which rules-language constructs are rejected or error at evaluation.
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, writeBatch, setDoc, serverTimestamp } from 'firebase/firestore';
const wrap = body => `rules_version = '2';\nservice cloud.firestore { match /databases/{database}/documents {\n${body}\n}}`;
const probes = [
  ['baseline allow', `match /x/{id} { allow write: if true; }`, async db => setDoc(doc(db, 'x/a'), { v: 1 })],
  ['request.auth.uid == [..] list equality (alice)', `match /x/{id} { allow create: if request.resource.data.u == [request.auth.uid]; }`, async db => setDoc(doc(db, 'x/a'), { u: ['alice'] }), 'alice'],
  ['signedIn()', `function s() { return request.auth != null; } match /x/{id} { allow write: if s(); }`, async db => setDoc(doc(db, 'x/a'), { v: 1 }), 'alice'],
  ['request.time == serverTimestamp', `match /x/{id} { allow create: if request.resource.data.at == request.time; }`, async db => setDoc(doc(db, 'x/a'), { at: serverTimestamp() })],
  ['hasOnly/hasAll', `match /x/{id} { allow create: if request.resource.data.keys().hasOnly(['v','w']) && request.resource.data.keys().hasAll(['v']); }`, async db => setDoc(doc(db, 'x/a'), { v: 1 })],
  ['regex matches', `match /x/{id} { allow create: if id.matches('^[A-Za-z0-9_-]{1,40}$'); }`, async db => setDoc(doc(db, 'x/a_b-1'), { v: 1 })],
  ['existsAfter literal path', `match /x/{id} { allow create: if existsAfter(/databases/$(database)/documents/y/b); } match /y/{id} { allow create: if true; }`, async db => { const b = writeBatch(db); b.set(doc(db, 'x/a'), { v: 1 }); b.set(doc(db, 'y/b'), { v: 1 }); return b.commit(); }],
  ['existsAfter via helper fn', `function p(i) { return /databases/$(database)/documents/y/$(i); } match /x/{id} { allow create: if existsAfter(p('b')); } match /y/{id} { allow create: if true; }`, async db => { const b = writeBatch(db); b.set(doc(db, 'x/a'), { v: 1 }); b.set(doc(db, 'y/b'), { v: 1 }); return b.commit(); }],
  ['path with $(string(int))', `function p(n) { return /databases/$(database)/documents/y/$(string(n)); } match /x/{id} { allow create: if existsAfter(p(1)); } match /y/{id} { allow create: if true; }`, async db => { const b = writeBatch(db); b.set(doc(db, 'x/a'), { v: 1 }); b.set(doc(db, 'y/1'), { v: 1 }); return b.commit(); }],
  ['getAfter field', `match /x/{id} { allow create: if getAfter(/databases/$(database)/documents/y/b).data.f == 1; } match /y/{id} { allow create: if true; }`, async db => { const b = writeBatch(db); b.set(doc(db, 'x/a'), { v: 1 }); b.set(doc(db, 'y/b'), { f: 1 }); return b.commit(); }],
  ['let in function', `function f(i) { let a = i + 1; return a == 2; } match /x/{id} { allow create: if f(1); }`, async db => setDoc(doc(db, 'x/a'), { v: 1 })],
  ['hashing.sha256().toHexString().lower()', `match /x/{id} { allow create: if hashing.sha256('a').toHexString().lower() == 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb'; }`, async db => setDoc(doc(db, 'x/a'), { v: 1 })],
  ['hashing.sha256().toHexString() (case as returned)', `match /x/{id} { allow create: if hashing.sha256('a').toHexString() == 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb'; }`, async db => setDoc(doc(db, 'x/a'), { v: 1 })],
  ['list == [request.auth.uid]', `match /x/{id} { allow create: if request.resource.data.u == [request.auth.uid]; }`, async db => setDoc(doc(db, 'x/a'), { u: ['alice'] }), 'alice'],
  ['uid in get().data.arr', `match /x/{id} { allow create: if request.auth.uid in get(/databases/$(database)/documents/y/b).data.arr; }`, null, 'alice'],
];
for (const [name, body, run, uid] of probes) {
  let env; try {
    env = await initializeTestEnvironment({ projectId: 'demo-roomsync', firestore: { rules: wrap(body), host: '127.0.0.1', port: 8080 } });
    await env.clearFirestore();
    if (name.startsWith('uid in get')) await env.withSecurityRulesDisabled(async c => setDoc(doc(c.firestore(), 'y/b'), { arr: ['alice'] }));
    const db = uid ? env.authenticatedContext(uid).firestore() : env.unauthenticatedContext().firestore();
    await (run ? run(db) : setDoc(doc(db, 'x/a'), { v: 1 })); console.log('PROBE OK   ', name);
  } catch (e) { console.log('PROBE ERROR', name, '=>', String(e.message || e).replace(/\s+/g, ' ').slice(0, 260)); }
  finally { try { await env?.cleanup(); } catch {} }
}
