// In-memory stand-in for the Firebase adapter, shared across browser tabs via localStorage-free window state per page.
// It mirrors the adapter interface and a few rule-like checks. It does NOT prove Firestore rules or the real adapter.
(() => {
  const DB = window.__RS_DB__ = window.__RS_DB__ || { users: {}, profiles: {}, hh: {}, members: {}, invites: {}, expenses: {}, proofs: {}, images: {}, audit: {}, now: Date.now() };
  const cl = x => Array.isArray(x) ? x.map(o => ({ ...o })) : { ...x }; let cur = null, cb = null; const ZERO = '0'.repeat(64);
  const ts = () => ({ seconds: Math.floor(DB.now / 1000), toDate: () => new Date(DB.now) });
  const hash = (...a) => window.__RS.auditHash(...a);
  const audit = (hid, type, ref) => { const A = DB.audit[hid] = DB.audit[hid] || []; const prev = A.length ? A[A.length - 1].hash : ZERO, seq = A.length + 1; A.push({ id: String(seq), seq, prevHash: prev, hash: hash(prev, seq, cur.uid, type, ref), actor: cur.uid, type, ref, at: ts() }); return seq; };
  const fire = () => cb && cb(cur ? { ...cur } : null);
  window.__RS_FAKE__ = {
    onAuth(f) { cb = f; setTimeout(fire, 0); },
    async signUp(email, pw, name) { if (DB.users[email]) throw Object.assign(new Error('x'), { code: 'auth/email-already-in-use' }); const u = { uid: 'u_' + email.split('@')[0], email, displayName: name, emailVerified: false, password: true, pw }; DB.users[email] = u; cur = u; fire(); return u; },
    async signIn(email, pw) { const u = DB.users[email]; if (!u || u.pw !== pw) throw Object.assign(new Error('x'), { code: 'auth/invalid-credential' }); cur = u; fire(); },
    async google() { cur = { uid: 'u_google', email: 'g@x.com', displayName: 'Gina', emailVerified: true, password: false }; fire(); },
    async signOut() { cur = null; fire(); }, async sendVerify() {}, async reloadUser() { cur.emailVerified = window.__VERIFY_NOW__ === true; return { ...cur }; },
    async getProfile(uid) { return DB.profiles[uid] || null; }, async setProfile(uid, d) { DB.profiles[uid] = { ...(DB.profiles[uid] || {}), uid, ...d }; },
    async createHousehold({ hid, name, currency, displayName }) { DB.hh[hid] = { id: hid, name, currency, createdBy: cur.uid, activeUids: [cur.uid], memberCap: 8 }; DB.members[hid] = [{ id: cur.uid, uid: cur.uid, displayName, status: 'active' }]; audit(hid, 'household_created', hid); },
    async getHousehold(hid) { const h = DB.hh[hid]; if (!h) return null; if (!h.activeUids.includes(cur.uid)) throw Object.assign(new Error('x'), { code: 'permission-denied' }); return cl(h); },
    async listMembers(hid) { return cl(DB.members[hid]); },
    async getInvite(code) { return DB.invites[code] ? cl(DB.invites[code]) : null; },
    async createInvite(hid, maxUses) { const code = 'code' + Math.random().toString(36).slice(2, 12) + 'abcdefghij'; DB.invites[code] = { id: code, householdId: hid, createdAt: DB.now, maxUses, uses: 0, revoked: false }; audit(hid, 'invite_created', code); return code; },
    async revokeInvite(hid, code) { DB.invites[code].revoked = true; audit(hid, 'invite_revoked', code); },
    async joinHousehold(code, displayName) { const i = DB.invites[code], err = c => Object.assign(new Error(c), { code: 'permission-denied' }); if (!i || i.revoked || i.uses >= i.maxUses || DB.now - i.createdAt >= 7 * 86400000) throw err('invite'); const hh = DB.hh[i.householdId]; if (hh.activeUids.includes(cur.uid) || hh.activeUids.length >= 8) throw err('seat'); i.uses++; hh.activeUids.push(cur.uid); DB.members[hh.id].push({ id: cur.uid, uid: cur.uid, displayName, status: 'active' }); audit(hh.id, 'member_joined', cur.uid); return hh.id; },
    async leave(hid) { const hh = DB.hh[hid]; hh.activeUids = hh.activeUids.filter(u => u !== cur.uid); DB.members[hid].find(m => m.uid === cur.uid).status = 'left'; audit(hid, 'member_left', cur.uid); },
    async renameMe(hid, name) { DB.members[hid].find(m => m.uid === cur.uid).displayName = name; },
    async addExpense(hid, eid, exp, proof, images) { if (exp.parts.reduce((a, b) => a + b, 0) !== exp.amount) throw Object.assign(new Error('sum'), { code: 'permission-denied' }); DB.expenses[hid] = DB.expenses[hid] || []; DB.expenses[hid].push({ id: eid, ...exp, createdBy: cur.uid, createdAt: ts() }); DB.proofs[eid] = { ...proof, imageCount: images.length }; DB.images[eid] = images; audit(hid, 'expense_created', eid); },
    async listExpenses(hid) { return cl((DB.expenses[hid] || [])).reverse(); },
    async getProof(hid, eid) { return DB.proofs[eid]; }, async getImage(hid, eid, i) { return DB.images[eid][i]; },
    async listAudit(hid) { return cl(DB.audit[hid] || []); }
  };
})();
