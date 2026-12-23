// In-memory stand-in for the Firebase adapter. It mirrors the adapter interface and re-implements the main rule checks
// (deadlines, eligibility, tallies, one-way records) so the UI can be exercised. It does NOT prove the real Firestore rules.
(() => {
  const DB = window.__RS_DB__ = window.__RS_DB__ || { users: {}, profiles: {}, hh: {}, members: {}, invites: {}, expenses: {}, proofs: {}, images: {}, imgHashes: {}, audit: {}, votes: {}, objections: {}, withdrawals: {}, decisions: {}, reversals: {}, settlements: {}, res: {}, rules: {}, tasks: {}, events: {}, messages: {}, chatimg: {}, voteUses: {}, now: Date.parse('2026-12-20T10:00:00Z') };
  window.__RS_NOW__ = () => DB.now;
  const cl = x => Array.isArray(x) ? x.map(o => ({ ...o })) : { ...x };
  let cur = null, cb = null, idn = 0; const ZERO = '0'.repeat(64), H48 = 48 * 3600 * 1000;
  const ts = (ms = DB.now) => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms, toDate: () => new Date(ms) });
  const deny = c => Object.assign(new Error(c || 'denied'), { code: 'permission-denied' });
  const hash = (...a) => window.__RS.auditHash(...a);
  const col = (o, k) => (o[k] = o[k] || []);
  const audit = (hid, type, ref) => { const A = col(DB.audit, hid), prev = A.length ? A[A.length - 1].hash : ZERO, seq = A.length + 1; A.push({ id: String(seq), seq, prevHash: prev, hash: hash(prev, seq, cur.uid, type, ref), actor: cur.uid, type, ref, at: ts() }); return seq; };
  const active = hid => DB.hh[hid].activeUids.includes(cur.uid);
  const isMember = hid => (DB.members[hid] || []).some(m => m.uid === cur.uid);
  const need = (c, code) => { if (!c) throw deny(code); };
  const fire = () => cb && cb(cur ? { ...cur } : null);
  const nid = () => 'id' + (++idn) + Math.random().toString(36).slice(2, 10);
  const involved = d => (d.uids || []).includes(cur.uid) || d.payerUid === cur.uid || d.from === cur.uid || d.to === cur.uid;
  const tally = v => { const n = v.eligible.length, cast = v.yes + v.no + v.abstain, q = n <= 2 ? cast === n : cast * 2 >= n; return { yes: v.yes, no: v.no, abstain: v.abstain, eligibleCount: n, quorumMet: q, passed: n <= 2 ? v.yes === n : (q && v.yes > v.no) }; };
  window.__RS_FAKE__ = {
    seedUser(email, name) { DB.users[email] = { uid: 'u_' + email.split('@')[0], email, displayName: name, emailVerified: true, password: true, pw: 'password123' }; },
    onAuth(f) { cb = f; setTimeout(fire, 0); },
    async signUp(email, pw, name) { if (DB.users[email]) throw Object.assign(new Error('x'), { code: 'auth/email-already-in-use' }); const u = { uid: 'u_' + email.split('@')[0], email, displayName: name, emailVerified: false, password: true, pw }; DB.users[email] = u; cur = u; fire(); return u; },
    async signIn(email, pw) { const u = DB.users[email]; if (!u || u.pw !== pw) throw Object.assign(new Error('x'), { code: 'auth/invalid-credential' }); cur = u; fire(); },
    async google() { cur = { uid: 'u_google', email: 'g@x.com', displayName: 'Gina', emailVerified: true, password: false }; fire(); },
    async signOut() { cur = null; fire(); }, async sendVerify() {}, async resetPassword(email) { (DB.resets = DB.resets || []).push(email); }, async reloadUser() { cur.emailVerified = window.__VERIFY_NOW__ === true; return { ...cur }; },
    async getProfile(uid) { return DB.profiles[uid] ? { ...DB.profiles[uid] } : null; }, async setProfile(uid, d) { DB.profiles[uid] = { ...(DB.profiles[uid] || {}), uid, ...d }; },
    async createHousehold({ hid, name, currency, displayName, profile }) { if (profile) DB.profiles[cur.uid] = { ...(DB.profiles[cur.uid] || {}), uid: cur.uid, ...profile, householdId: hid }; need(['USD', 'EUR', 'GBP', 'CAD', 'AUD'].includes(currency)); DB.hh[hid] = { id: hid, name, currency, createdBy: cur.uid, activeUids: [cur.uid], memberCap: 8, createdAt: ts() }; DB.members[hid] = [{ id: cur.uid, uid: cur.uid, displayName, status: 'active' }]; audit(hid, 'household_created', hid); },
    async getHousehold(hid) { if (DB.failHH) throw Object.assign(new Error('x'), { code: DB.failHH }); const h = DB.hh[hid]; if (!h) return null; if (!h.activeUids.includes(cur.uid) && !isMember(hid)) throw deny(); return { ...h, activeUids: [...h.activeUids] }; },
    async listMembers(hid) { need(isMember(hid)); return cl(DB.members[hid]); },
    async getInvite(code) { return DB.invites[code] ? { ...DB.invites[code] } : null; },
    async createInvite(hid, maxUses) { need(active(hid)); const code = 'code' + nid() + 'abcdefghij'; DB.invites[code] = { id: code, householdId: hid, createdAt: DB.now, maxUses, uses: 0, revoked: false }; audit(hid, 'invite_created', code); return code; },
    async revokeInvite(hid, code) { need(active(hid)); DB.invites[code].revoked = true; audit(hid, 'invite_revoked', code); },
    async joinHousehold(code, displayName, profile) { const i = DB.invites[code]; if (i && (DB.members[i.householdId] || []).some(m => m.uid === cur.uid)) throw Object.assign(new Error('already member'), { code: 'rs/already-member' }); need(i && !i.revoked && i.uses < i.maxUses && DB.now - i.createdAt < 7 * 86400000); const hh = DB.hh[i.householdId]; need(!hh.activeUids.includes(cur.uid) && hh.activeUids.length < 8); i.uses++; hh.activeUids.push(cur.uid); if (profile) DB.profiles[cur.uid] = { ...(DB.profiles[cur.uid] || {}), uid: cur.uid, ...profile, householdId: hh.id }; const ex = DB.members[hh.id].find(m => m.uid === cur.uid); if (ex) ex.status = 'active'; else DB.members[hh.id].push({ id: cur.uid, uid: cur.uid, displayName, status: 'active' }); audit(hh.id, 'member_joined', cur.uid); return hh.id; },
    async leave(hid) { need(active(hid)); const hh = DB.hh[hid]; hh.activeUids = hh.activeUids.filter(u => u !== cur.uid); DB.members[hid].find(m => m.uid === cur.uid).status = 'left'; audit(hid, 'member_left', cur.uid); },
    async renameMe(hid, name) { DB.members[hid].find(m => m.uid === cur.uid).displayName = name; },
    async findDuplicateImages(hid, hashes) { for (const hs of hashes) { const d = (DB.imgHashes[hid] || {})[hs]; if (d) return { hash: hs, expenseId: d.expenseId }; } return null; },
    async addExpense(hid, eid, exp, proof, images, hashes) {
      need(hashes && hashes.length === images.length && new Set(hashes).size === hashes.length); DB.imgHashes[hid] = DB.imgHashes[hid] || {}; need(hashes.every(x => !DB.imgHashes[hid][x])); // create-only id: duplicate refused
      hashes.forEach((x, i) => { DB.imgHashes[hid][x] = { expenseId: eid, idx: i }; });
      need(active(hid)); need(exp.parts.reduce((a, b) => a + b, 0) === exp.amount); const th = DB.hh[hid].largeThreshold || 0;
      if (th > 0 && exp.amount > th) { const v = DB.votes[hid].find(x => x.id === exp.voteId); need(v && v.type === 'large_expense' && v.result?.passed && v.payload.amount === exp.amount && !DB.voteUses[exp.voteId]); DB.voteUses[exp.voteId] = eid; }
      col(DB.expenses, hid).push({ id: eid, ...exp, createdBy: cur.uid, createdAt: ts() }); DB.proofs[eid] = { ...proof, imageCount: images.length }; DB.images[eid] = images; audit(hid, 'expense_created', eid);
    },
    async loadLedger(hid, uid, former) { const f = a => cl(a || []).filter(d => !former || involved(d)); const E = f(DB.expenses[hid]), S2 = f(DB.settlements[hid]), R = f(DB.reversals[hid]), res = {}; S2.forEach(s => { if (DB.res[s.id]) res[s.id] = { ...DB.res[s.id] }; }); if (!former) Object.entries(DB.res).forEach(([k, v]) => { res[k] = { ...v }; }); return { expenses: E.reverse(), settlements: S2.reverse(), reversals: R, res }; },
    async getProof(hid, eid) { return DB.proofs[eid]; }, async getImage(hid, eid, i) { return DB.images[eid][i]; },
    async listAudit(hid) { return cl(DB.audit[hid] || []); },
    async listVotes(hid) { return (DB.votes[hid] || []).map(v => ({ ...v, eligible: [...v.eligible], ballots: cl(v.ballots), result: v.result ? { ...v.result } : null })).sort((a, b) => b.openedAt.toMillis() - a.openedAt.toMillis()); },
    async openVote(hid, { type, subject = '', recused = [], payload = {}, eligible }) {
      need(active(hid)); const act = DB.hh[hid].activeUids;
      let expected = []; // mirrors rules recusedExpected(): recorder AND payer (when different); beneficiaries are not excluded
      if (type === 'reverse_expense' || type === 'objection') { const exId = type === 'objection' ? DB.objections[hid].find(o => o.id === subject).expenseId : subject, ex = DB.expenses[hid].find(e => e.id === exId); expected = ex.payerUid === ex.createdBy ? [ex.createdBy] : [ex.createdBy, ex.payerUid]; if (act.filter(u => !expected.includes(u)).length === 0) expected = []; /* fallback: recusal would leave nobody */ }
      need(recused.length === expected.length && expected.every(u => recused.includes(u)) && !eligible.some(u => recused.includes(u)) && eligible.length === act.filter(u => !recused.includes(u)).length && eligible.length >= 1 && eligible.every(u => act.includes(u)));
      if (type === 'objection') need(!DB.withdrawals[subject] && !DB.decisions[subject]);
      if (type === 'reverse_expense' || type === 'reverse_settlement') need(!(DB.reversals[hid] || []).some(r => r.targetId === subject) && (payload.reason || '').length >= 10);
      if (type === 'reverse_settlement') need(DB.res[subject]?.status === 'confirmed');
      const v = { id: nid(), type, subject, recused, payload, eligible, yes: 0, no: 0, abstain: 0, proposedBy: cur.uid, openedAt: ts(), ballots: [], result: null }; col(DB.votes, hid).push(v); audit(hid, 'vote_opened', v.id); return v.id;
    },
    async castBallot(hid, vid, choice, prev) {
      const v = DB.votes[hid].find(x => x.id === vid); need(v.eligible.includes(cur.uid) && DB.now < v.openedAt.toMillis() + H48 && !v.result);
      const mine = v.ballots.filter(b => b.voter === cur.uid); need(prev ? mine.length === 1 && mine[0].choice === prev && prev !== choice : mine.length === 0);
      v.ballots.push({ id: cur.uid + '_' + (prev ? 2 : 1), voter: cur.uid, choice, n: prev ? 2 : 1, prevChoice: prev, at: ts() }); v[choice]++; if (prev) v[prev]--;
    },
    async closeVote(hid, vid) { const v = DB.votes[hid].find(x => x.id === vid); need(!v.result && DB.now >= v.openedAt.toMillis() + H48); if (v.type === 'objection') need(!DB.withdrawals[v.subject]); const r = tally(v); v.result = { ...r, closedBy: cur.uid, at: ts() }; if (v.type === 'objection') DB.decisions[v.subject] = { id: v.subject, voteId: vid, upheld: r.passed }; audit(hid, 'vote_closed', vid); },
    async createReversal(hid, kind, target, voteId, objectionId) { const v = DB.votes[hid].find(x => x.id === voteId); const viaVote = v.type === 'reverse_' + kind && v.subject === target.id; const ob = objectionId && (DB.objections[hid] || []).find(x => x.id === objectionId); const viaObj = kind === 'expense' && v.type === 'objection' && v.subject === objectionId && ob && ob.expenseId === target.id && DB.decisions[objectionId]?.upheld === true && !DB.withdrawals[objectionId]; need(v.result?.passed && (viaVote || viaObj) && !(DB.reversals[hid] || []).some(r => r.targetId === target.id)); col(DB.reversals, hid).push({ id: 'rev_' + target.id, kind, targetId: target.id, voteId, ...(objectionId ? { objectionId } : {}), payerUid: target.payerUid, amount: target.amount, uids: target.uids, parts: target.parts, from: target.from, to: target.to, createdBy: cur.uid, createdAt: ts() }); audit(hid, kind === 'expense' ? 'expense_reversed' : 'settlement_reversed', target.id); },
    async adoptRule(hid, vid, text) { const v = DB.votes[hid].find(x => x.id === vid); need(v.result?.passed && v.type === 'house_rule' && v.payload.text === text && !(DB.rules[hid] || []).some(r => r.id === vid)); col(DB.rules, hid).push({ id: vid, text, voteId: vid, at: ts() }); audit(hid, 'rule_adopted', vid); },
    async applySetting(hid, vid, field, value) { const v = DB.votes[hid].find(x => x.id === vid); need(v.result?.passed && v.payload.value === value); DB.hh[hid][field] = value; audit(hid, 'setting_changed', vid); },
    async listRules(hid) { return cl(DB.rules[hid] || []); },
    async listObjections(hid) { return { list: cl(DB.objections[hid] || []), withdrawals: Object.fromEntries(Object.entries(DB.withdrawals).map(([k, v]) => [k, { ...v }])), decisions: Object.fromEntries(Object.entries(DB.decisions).map(([k, v]) => [k, { ...v }])) }; },
    async fileObjection(hid, expense, reason) { need(active(hid) && reason.length >= 10 && reason.length <= 500); const o = { id: nid(), expenseId: expense.id, objector: cur.uid, expenseOwner: expense.createdBy, reason, at: ts() }; col(DB.objections, hid).push(o); audit(hid, 'objection_filed', o.id); return o.id; },
    async withdrawObjection(hid, oid, reason) { const o = (DB.objections[hid] || []).find(x => x.id === oid); need(o && o.objector === cur.uid && reason.length >= 10 && !DB.decisions[oid] && !DB.withdrawals[oid]); DB.withdrawals[oid] = { id: oid, objector: cur.uid, reason, at: ts() }; audit(hid, 'objection_withdrawn', oid); },
    async recordSettlement(hid, to, amount, currency) { need(isMember(hid) && DB.members[hid].some(m => m.uid === to) && to !== cur.uid && amount > 0 && ['USD', 'EUR', 'GBP', 'CAD', 'AUD'].includes(currency)); const s = { id: nid(), from: cur.uid, to, amount, currency, createdBy: cur.uid, createdAt: ts() }; col(DB.settlements, hid).push(s); audit(hid, 'settlement_recorded', s.id); return s.id; },
    async resolveSettlement(hid, sid, status, reason) { const s = DB.settlements[hid].find(x => x.id === sid); need(s && !DB.res[sid] && ((['confirmed', 'rejected'].includes(status) && s.to === cur.uid) || (status === 'cancelled' && s.from === cur.uid)) && (status !== 'rejected' || (typeof reason === 'string' && reason.trim().length >= 10 && reason.length <= 500))); DB.res[sid] = { id: sid, status, by: cur.uid, at: ts(), ...(status === 'rejected' ? { reason: reason.trim() } : {}) }; audit(hid, 'settlement_' + status, sid); },
    async listEvents(hid) { return cl(DB.events[hid] || []).sort((a, b) => (a.date + (a.time || '')) < (b.date + (b.time || '')) ? -1 : 1); },
    async addEvent(hid, ev) { need(active(hid) && ev.title.length >= 1 && /^\d{4}-\d{2}-\d{2}$/.test(ev.date)); col(DB.events, hid).push({ id: nid(), ...ev, createdBy: cur.uid, createdAt: ts() }); },
    async deleteEvent(hid, id) { const k = DB.events[hid].find(x => x.id === id); need(k.createdBy === cur.uid); DB.events[hid] = DB.events[hid].filter(x => x.id !== id); },
    async listTasks(hid) { return cl(DB.tasks[hid] || []).reverse(); },
    async addTask(hid, task) { need(active(hid) && DB.hh[hid].activeUids.includes(task.assignee) && task.title.length >= 1); col(DB.tasks, hid).push({ id: nid(), ...task, status: 'open', createdBy: cur.uid, createdAt: ts() }); },
    async completeTask(hid, id) { const k = DB.tasks[hid].find(x => x.id === id); need(active(hid) && k.status === 'open'); Object.assign(k, { status: 'done', doneBy: cur.uid, doneAt: ts() }); },
    async reassignTask(hid, id, a) { need(active(hid) && DB.hh[hid].activeUids.includes(a)); DB.tasks[hid].find(x => x.id === id).assignee = a; },
    async deleteTask(hid, id) { const k = DB.tasks[hid].find(x => x.id === id); need(k.createdBy === cur.uid); DB.tasks[hid] = DB.tasks[hid].filter(x => x.id !== id); },
    async listMessages(hid) { return cl(DB.messages[hid] || []); },
    async sendMessage(hid, m, image) { need(active(hid) && (m.kind !== 'link' || /^https:\/\/\S{4,500}$/.test(m.url || '')) && (m.kind !== 'image' || image) && m.text.length <= 1000); const id = nid(); col(DB.messages, hid).push({ id, author: cur.uid, kind: m.kind, text: m.text, url: m.url, at: ts() }); if (image) DB.chatimg[id] = image; },
    async getChatImage(hid, mid) { return DB.chatimg[mid]; },
    async deleteAccount(hid, { password = '', former = false } = {}) { if (cur.password && password !== cur.pw) { const e = new Error('wrong password'); e.code = 'auth/invalid-credential'; throw e; } const m = (DB.members[hid] || []).find(x => x.uid === cur.uid); if (m) m.displayName = 'Former Member'; if (hid && !former && active(hid)) await this.leave(hid); DB.profiles[cur.uid] = { uid: cur.uid, name: '', email: null, householdId: null }; delete DB.users[cur.email]; cur = null; fire(); }
  };
})();
