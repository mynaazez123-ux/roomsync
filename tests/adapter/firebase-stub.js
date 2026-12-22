// In-memory stand-in for the Firebase Web SDK, served in place of the gstatic modules.
// It runs the REAL adapter in index.html (realBackend) and rejects what the real SDK would reject
// (undefined values, missing docs on update) and what the rules' key lists would reject.
// It does NOT evaluate Firestore rules, and it is NOT Firebase.
(() => {
  if (window.__FS__) return;
  const store = new Map(), log = [], authState = { users: {}, current: null, cbs: [] };
  const SPEC = window.__RULE_KEYS__ || {};
  const ST = { __st: 1 }, isSt = v => v && v.__st, isInc = v => v && v.__inc !== undefined, isAU = v => v && v.__au, isAR = v => v && v.__ar;
  let clock = Date.now();
  const mkTs = () => { clock += 1000; const ms = clock; return { seconds: Math.floor(ms / 1000), nanoseconds: 0, toMillis: () => ms }; };
  const specKey = path => { const s = path.split('/'); if (s[2] === 'meta') return 'households/meta/auditHead'; const names = s.filter((_, i) => i % 2 === 0); return names.join('/'); };
  const fail = (code, msg) => Object.assign(new Error(msg), { code });
  function noUndef(v, p) { if (v === undefined) throw fail('invalid-argument', 'Unsupported field value: undefined at ' + p); if (v && typeof v === 'object' && !(v instanceof Uint8Array) && !isSt(v) && !isInc(v) && !isAU(v) && !isAR(v) && !v.__bytes) for (const [k, x] of Object.entries(v)) noUndef(x, p + '.' + k); }
  function resolve(old, data) { const out = { ...(old || {}) }; for (const [k, v] of Object.entries(data)) { if (isSt(v)) out[k] = mkTs(); else if (isInc(v)) out[k] = (typeof out[k] === 'number' ? out[k] : 0) + v.__inc; else if (isAU(v)) out[k] = [...new Set([...(out[k] || []), ...v.__au])]; else if (isAR(v)) out[k] = (out[k] || []).filter(x => !v.__ar.includes(x)); else out[k] = v; } return out; }
  function checkKeys(path, newData, oldData, isCreate) {
    const sp = SPEC[specKey(path)]; if (!sp) { log.push('NOSPEC ' + path); return; }
    const keys = Object.keys(newData);
    if (isCreate) { const ok = sp.only.length === 0 || sp.only.some(a => keys.every(k => a.includes(k))); if (!ok) throw fail('permission-denied', 'KEYS(create) ' + path + ' ' + keys); if (sp.all.length && !sp.all.some(a => a.every(k => keys.includes(k)))) throw fail('permission-denied', 'MISSING(create) ' + path + ' ' + keys); }
    else { const changed = keys.filter(k => JSON.stringify(newData[k]) !== JSON.stringify(oldData[k])); const okU = sp.affected.length ? sp.affected.some(a => changed.every(k => a.includes(k))) : (sp.only.length && sp.only.some(a => keys.every(k => a.includes(k)))); if (!okU) throw fail('permission-denied', 'KEYS(update) ' + path + ' changed=' + changed); }
  }
  const snap = (path, d) => ({ id: path.split('/').pop(), ref: { path }, exists: () => d !== undefined, data: () => (d === undefined ? undefined : d) });
  const colDocs = (col) => [...store.keys()].filter(k => k.startsWith(col + '/') && !k.slice(col.length + 1).includes('/'));
  const write = (op, path, data, opts) => { if (op !== 'delete') noUndef(data, path); const old = store.get(path);
    if (op === 'set' && !(opts && opts.merge)) { const nd = resolve(null, data); checkKeys(path, data, old, old === undefined); store.set(path, nd); }
    else if (op === 'set') { store.set(path, resolve(old, data)); }
    else if (op === 'update') { if (old === undefined) throw fail('not-found', 'update of missing doc ' + path); const nd = resolve(old, data); checkKeys(path, nd, old, false); store.set(path, nd); }
    else if (op === 'delete') store.delete(path); };

  // Mirrors the rules' linked(hid, auditSeq, type, ref): the audit entry named by auditSeq must exist in the SAME batch with the expected type/ref/actor,
  // and the chain head must move to exactly that entry (seq+1, matching hash, prevHash = previous head).
  const LINK = {
    'invites': (id, d, op) => [op === 'set' ? 'invite_created' : 'invite_revoked', id], 'households': (id, d) => ['setting_changed', d.settingVoteId],
    'households/members': (id, d, op) => [op === 'set' ? 'member_joined' : 'member_left', id], 'households/expenses': id => ['expense_created', id],
    'households/votes': id => ['vote_opened', id], 'households/votes/result': (id, d, op, p) => ['vote_closed', p.split('/')[3]], 'households/objections': id => ['objection_filed', id],
    'households/objWithdrawals': id => ['objection_withdrawn', id], 'households/reversals': (id, d) => [d.kind === 'expense' ? 'expense_reversed' : 'settlement_reversed', d.targetId],
    'households/settlements': id => ['settlement_recorded', id], 'households/settleResolutions': (id, d) => ['settlement_' + d.status, id], 'households/houseRules': id => ['rule_adopted', id] };
  function auditLinks(ops) {
    const touched = new Set(); const uid = authState.current && authState.current.uid;
    for (const [op, p, d] of ops) { if (op === 'delete' || !d || d.auditSeq === undefined) continue; const key = specKey(p), f = LINK[key]; if (!f) throw fail('permission-denied', 'AUDITLINK no mapping for ' + key); const hid = key === 'invites' ? store.get(p).householdId : p.split('/')[1]; const [type, ref] = f(p.split('/').pop(), d, op, p); const a = store.get('households/' + hid + '/audit/' + d.auditSeq);
      if (!a) throw fail('permission-denied', 'AUDITLINK missing audit ' + d.auditSeq + ' for ' + p); if (a.type !== type || a.ref !== ref || a.actor !== uid) throw fail('permission-denied', 'AUDITLINK mismatch ' + p + ' want ' + type + '/' + ref + ' got ' + a.type + '/' + a.ref); touched.add(hid); }
    for (const [op, p] of ops) { const m = p.match(/^households\/([^/]+)\/audit\//); if (m) touched.add(m[1]); }
    for (const hid of touched) { const head = store.get('households/' + hid + '/meta/auditHead'); const seqs = colDocs('households/' + hid + '/audit').map(k => store.get(k)).sort((x, y) => x.seq - y.seq);
      if (!head || !seqs.length) throw fail('permission-denied', 'AUDIT head/entries missing ' + hid); const last = seqs[seqs.length - 1];
      if (head.seq !== last.seq || head.hash !== last.hash) throw fail('permission-denied', 'AUDIT head does not match last entry'); seqs.forEach((e, i) => { if (e.seq !== i + 1 || (i > 0 && e.prevHash !== seqs[i - 1].hash)) throw fail('permission-denied', 'AUDIT chain broken at ' + e.seq); }); }
  }
  window.__FS__ = { store, log, authState, setClock: n => { clock = n; }, verify: email => { authState.users[email].emailVerified = true; } };
  window.__FS_MODS__ = {
    app: { initializeApp: c => ({ c }) },
    auth: {
      getAuth: () => { const a = { get currentUser() { return authState.current; } }; return a; },
      onAuthStateChanged: (a, cb) => { authState.cbs.push(cb); setTimeout(() => cb(authState.current), 0); },
      getRedirectResult: async () => null,
      createUserWithEmailAndPassword: async (a, email, pw) => { if (authState.users[email]) throw fail('auth/email-already-in-use', 'x'); const u = { uid: 'uid_' + email.split('@')[0], email, displayName: '', emailVerified: false, providerData: [{ providerId: 'password' }], pw, reload: async () => {} }; authState.users[email] = u; authState.current = u; authState.cbs.forEach(c => c(u)); return { user: u }; },
      signInWithEmailAndPassword: async (a, email, pw) => { const u = authState.users[email]; if (!u || u.pw !== pw) throw fail('auth/invalid-credential', 'x'); authState.current = u; authState.cbs.forEach(c => c(u)); return { user: u }; },
      updateProfile: async (u, p) => { Object.assign(u, p); }, sendEmailVerification: async () => { log.push('verifyMail'); }, sendPasswordResetEmail: async (a, e) => { if (!authState.users[e]) throw fail('auth/user-not-found', 'x'); log.push('resetMail ' + e); },
      signOut: async () => { authState.current = null; authState.cbs.forEach(c => c(null)); }, deleteUser: async u => { delete authState.users[u.email]; authState.current = null; authState.cbs.forEach(c => c(null)); },
      EmailAuthProvider: { credential: (email, pw) => ({ email, pw }) }, reauthenticateWithCredential: async (u, c) => { if (u.pw !== c.pw) throw fail('auth/invalid-credential', 'x'); log.push('reauth'); }, reauthenticateWithPopup: async () => { log.push('reauthPopup'); },
      GoogleAuthProvider: class { setCustomParameters() {} }, signInWithPopup: async () => { throw fail('auth/popup-closed-by-user', 'x'); }, signInWithRedirect: async () => {},
    },
    fs: {
      getFirestore: () => ({}), doc: (db, p) => ({ path: p }), collection: (db, p) => ({ col: p }),
      serverTimestamp: () => ST, increment: n => ({ __inc: n }), arrayUnion: (...a) => ({ __au: a }), arrayRemove: (...a) => ({ __ar: a }),
      Bytes: { fromUint8Array: u => ({ __bytes: 1, u, toUint8Array: () => u }) },
      where: (f, op, v) => ({ t: 'w', f, op, v }), orderBy: (f, d) => ({ t: 'o', f, d }), limit: n => ({ t: 'l', n }), query: (c, ...cs) => ({ col: c.col, cs }),
      getDoc: async r => { log.push('get ' + r.path); return snap(r.path, store.get(r.path)); },
      getDocs: async q => { let docs = colDocs(q.col).map(p => snap(p, store.get(p))); for (const c of (q.cs || [])) { if (c.t === 'w') docs = docs.filter(s => { const x = s.data()[c.f]; return c.op === '==' ? x === c.v : c.op === 'array-contains' ? (x || []).includes(c.v) : false; }); } for (const c of (q.cs || [])) { if (c.t === 'o') docs.sort((a, b) => ((a.data()[c.f]?.toMillis?.() || 0) - (b.data()[c.f]?.toMillis?.() || 0)) * (c.d === 'desc' ? -1 : 1)); if (c.t === 'l') docs = docs.slice(0, c.n); } return { docs }; },
      setDoc: async (r, d, o) => write('set', r.path, d, o), updateDoc: async (r, d) => write('update', r.path, d), deleteDoc: async r => write('delete', r.path),
      writeBatch: () => { const ops = []; return { set: (r, d, o) => { ops.push(['set', r.path, d, o]); }, update: (r, d) => { ops.push(['update', r.path, d]); }, delete: r => { ops.push(['delete', r.path]); }, commit: async () => { const backup = new Map(store); try { ops.forEach(([op, p, d, o]) => write(op, p, d, o)); auditLinks(ops); } catch (e) { store.clear(); backup.forEach((v, k) => store.set(k, v)); throw e; } } }; },
    },
  };
})();
