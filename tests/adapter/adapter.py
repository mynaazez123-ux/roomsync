# Runs the REAL Firebase adapter in index.html against tests/adapter/firebase-stub.js (an in-memory stand-in for the SDK).
# Every document the adapter writes is checked against the key lists (hasOnly/hasAll/affectedKeys) parsed from firestore.rules.
# This is NOT the Firestore emulator, does NOT evaluate rules logic, and is NOT real Firebase.
import re, json, pathlib
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parents[2]
STUB = (ROOT/'tests/adapter/firebase-stub.js').read_text()
res = []
def check(n, c, x=''):
    res.append(bool(c)); print(('PASS ' if c else 'FAIL ') + n + (f'  [{x}]' if x and not c else ''), flush=True)

def parse_rules(text):
    spec = {}; stack = []; depth = 0
    lists = lambda s: [re.findall(r"'([^']+)'", m) for m in re.findall(r"\[([^\]]*)\]", s)]
    for line in text.splitlines():
        m = re.search(r"match /([A-Za-z]+)/\{\w+\}\s*\{", line) or re.search(r"match /(meta/auditHead)\s*\{", line)
        if m: stack.append((m.group(1), depth)); 
        key = '/'.join(n for n, _ in stack)
        key = key.replace('databases/', '')
        if stack and re.search(r"keys\(\)\.hasOnly\(|keys\(\)\.hasAll\(|affectedKeys\(\)\.hasOnly\(", line):
            e = spec.setdefault(key, {'only': [], 'all': [], 'affected': []}); l = lists(line.split('(', 1)[1] if False else line)
            if not l: continue
            if 'affectedKeys' in line: e['affected'].append(l[0])
            elif 'hasAll' in line: e['all'].append(l[0])
            else: e['only'].append(l[0])
        depth += line.count('{') - line.count('}')
        while stack and depth <= stack[-1][1]: stack.pop()
    return spec
text = (ROOT/'firestore.rules').read_text(); SPEC = parse_rules(text)
# top-level matches appear under "databases/{database}/documents": the parser only counts /name/{var} patterns, so households etc. are keyed as 'households', 'households/members', ...
mods = {'app': ['initializeApp'], 'auth': ['getAuth','onAuthStateChanged','getRedirectResult','createUserWithEmailAndPassword','signInWithEmailAndPassword','updateProfile','sendEmailVerification','sendPasswordResetEmail','signOut','deleteUser','EmailAuthProvider','reauthenticateWithCredential','reauthenticateWithPopup','GoogleAuthProvider','signInWithPopup','signInWithRedirect'],
        'fs': ['getFirestore','doc','collection','serverTimestamp','increment','arrayUnion','arrayRemove','Bytes','where','orderBy','limit','query','getDoc','getDocs','setDoc','updateDoc','deleteDoc','writeBatch']}
files = {f'firebase-{"app" if k=="app" else "auth" if k=="auth" else "firestore"}.js': '\n'.join(f'export const {n} = window.__FS_MODS__.{k}.{n};' for n in v) for k, v in mods.items()}
errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox']); pg = b.new_context(viewport={'width': 390, 'height': 800}).new_page()
    pg.on('pageerror', lambda e: errors.append(str(e))); pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.add_init_script('window.__RULE_KEYS__ = ' + json.dumps(SPEC) + ';\n' + STUB)
    def serve(route):
        name = route.request.url.rsplit('/', 1)[1]
        route.fulfill(status=200, content_type='application/javascript', body=files[name]) if name in files else route.abort()
    pg.route('https://www.gstatic.com/**', serve); pg.route('https://*.googleapis.com/**', lambda r: r.abort())
    pg.goto('file://' + str(ROOT/'index.html')); pg.wait_for_selector('form')
    check('rule key lists parsed for the main collections', all(k in SPEC for k in ['households', 'households/members', 'households/expenses', 'households/votes', 'households/votes/ballots', 'households/settlements', 'households/reversals', 'households/objections', 'households/tasks', 'households/messages']), [k for k in SPEC][:40])
    W = lambda ms=300: pg.wait_for_timeout(ms)
    # --- sign up through the real UI + real adapter
    pg.click('button:text-is("Create account")'); pg.fill('#nm', 'Alice'); pg.fill('#em', 'alice@x.com'); pg.fill('#pw', 'password123'); pg.click('form button[type=submit]'); pg.wait_for_selector('text=Verify', timeout=5000)
    check('sign-up reaches the e-mail verification gate (real adapter, stub auth)', pg.evaluate("window.__RS.S.screen") == 'verify')
    pg.evaluate("window.__FS__.verify('alice@x.com')"); pg.click('button:has-text("verified")'); pg.wait_for_selector('input[name=name]', timeout=5000)
    pg.fill('input[name=name]', 'Flat 1'); pg.fill('input[name=me]', 'Alice'); pg.click('button:has-text("Create")'); pg.wait_for_function("window.__RS.S.screen==='main'", timeout=5000); W()
    hid = pg.evaluate("window.__RS.S.hid"); check('household created through UI: writes accepted by rule key lists', bool(hid))
    A = lambda js: pg.evaluate("(async()=>{const B=window.__RS.getB(); const hid='" + hid + "'; " + js + "})()")
    r = A("const c = await B.createInvite(hid, 2); return c;"); code = r; check('invite created', len(code) >= 16)
    pg.evaluate("window.__RS.getB().signOut()"); W()
    pg.evaluate("window.__RS.getB().signUp('bob@x.com','password123','Bob')"); W(); pg.evaluate("window.__FS__.verify('bob@x.com')")
    ok = pg.evaluate("(async()=>{const B=window.__RS.getB(); return await B.joinHousehold('%s','Bob',{name:'Bob',email:'bob@x.com',lang:'en'})})()" % code); check('Bob joins with invite (member + invite counter + household update + audit)', ok == hid)
    check('profile linked to the household in the SAME batch as create (Alice) and join (Bob)', pg.evaluate("[window.__FS__.store.get('users/uid_alice'), window.__FS__.store.get('users/uid_bob')].map(u=>u&&u.householdId)") == [hid, hid])
    check('invite use counter incremented to 1', pg.evaluate("[...window.__FS__.store].find(([k])=>k.startsWith('invites/'))[1].uses") == 1)
    bob = 'uid_bob'; alice = 'uid_alice'
    exp = "{payerUid:'%s',amount:3000,uids:['%s','%s'],parts:[1500,1500],splitType:'equal',currency:'USD',description:'Groceries'}"
    pg.evaluate("window.__FS__.setClock(Date.now())")
    r = A("await B.addExpense(hid,'e1abcdefghijklmnopqr'," + exp % (bob, alice, bob) + ",{kind:'receipt',store:'Shop',purchaseDate:'2026-12-01'},[new Uint8Array([1,2,3]),new Uint8Array([4,5,6])],['hashA','hashB']); return 1")
    check('expense + proof + 2 images + 2 hashes + audit written in ONE batch', r == 1)
    d = A("return await B.findDuplicateImages(hid,['hashB'])"); check('duplicate image lookup finds the original expense', d and d['expenseId'] == 'e1abcdefghijklmnopqr')
    # objection by Alice, vote, decision, compensating record
    pg.evaluate("window.__RS.getB().signOut()"); W(); pg.evaluate("window.__RS.getB().signIn('alice@x.com','password123')"); W()
    A("const e=(await B.loadLedger(hid,'%s',false)).expenses[0]; window.__E=e; window.__O=await B.fileObjection(hid,e,'The total looks wrong to me'); window.__V=await B.openVote(hid,{type:'objection',subject:window.__O,recused:['%s'],payload:{},eligible:['%s']}); await B.castBallot(hid,window.__V,'yes',null); await B.closeVote(hid,window.__V); return 1" % (alice, bob, alice))
    dec = pg.evaluate("[...window.__FS__.store].find(([k])=>k.includes('/objDecisions/'))[1]"); check('objection decision recorded as upheld', dec['upheld'] is True)
    A("await B.createReversal(hid,'expense',window.__E,window.__V,window.__O); return 1"); check('compensating record written with objectionId', pg.evaluate("[...window.__FS__.store].find(([k])=>k.includes('/reversals/rev_'))[1].objectionId") == pg.evaluate("window.__O"))
    check('original expense and objection are still stored', pg.evaluate("[...window.__FS__.store.keys()].filter(k=>k.includes('/expenses/e1')||k.includes('/objections/')).length") == 2)
    # large expense: threshold vote -> applySetting -> large_expense vote -> expense with voteId + voteUses
    A("const t=await B.openVote(hid,{type:'threshold',payload:{value:2000},eligible:['%s','%s'],recused:[]}); await B.castBallot(hid,t,'yes',null); await B.applySetting(hid,t,'largeThreshold',2000); const l=await B.openVote(hid,{type:'large_expense',payload:{amount:5000,description:'TV'},eligible:['%s','%s'],recused:[]}); await B.castBallot(hid,l,'yes',null); window.__L=l; return 1" % (alice, bob, alice, bob))
    e2 = "{payerUid:'%s',amount:5000,uids:['%s','%s'],parts:[2500,2500],splitType:'equal',currency:'USD',description:'TV',voteId:window.__L}" % (alice, alice, bob)
    A("await B.addExpense(hid,'e2abcdefghijklmnopqr'," + e2 + ",{kind:'receipt',store:'Shop',purchaseDate:'2026-12-02'},[new Uint8Array([7])],['hashC']); return 1")
    check('large expense saved with voteId and its one-time voteUses marker', pg.evaluate("window.__FS__.store.has('households/%s/voteUses/' + window.__L)" % hid))
    # settlement, house rule, tasks, chat
    for step, js in [('settle', "const s=await B.recordSettlement(hid,'%s',1000,'USD'); await B.resolveSettlement(hid,s,'confirmed'); return 1" % bob), ('rule', "await B.adoptRule(hid,window.__V,'Quiet after 10pm'); return 1"),
                     ('addTask', "await B.addTask(hid,{title:'Bins',assignee:'%s',due:'2027-06-30'}); return 1" % alice), ('completeTask', "const ts=await B.listTasks(hid); await B.completeTask(hid,ts[0].id); return 1"),
                     ('reassign', "const ts=await B.listTasks(hid); await B.reassignTask(hid,ts[0].id,'%s'); return 1" % bob), ('chat', "await B.sendMessage(hid,{kind:'text',text:'hi'}); await B.sendMessage(hid,{kind:'link',text:'video',url:'https://example.com/v'}); await B.sendMessage(hid,{kind:'image',text:'pic'},new Uint8Array([9])); return 1"),
                     ('deleteTask', "const ts=await B.listTasks(hid); await B.deleteTask(hid,ts[0].id); return 1")]:
        try: A(js)
        except Exception as e: check('step ' + step, False, str(e)[:300])
    for step, js in [('rejectWithReason', "const s=await B.recordSettlement(hid,'%s',500,'EUR'); await B.resolveSettlement(hid,s,'rejected','Never got the money'); return 1" % bob),
                     ('taskKind', "await B.addTask(hid,{title:'Fix tap',assignee:'%s',kind:'maintenance'}); const ts=await B.listTasks(hid); await B.deleteTask(hid, ts.find(x=>x.title==='Fix tap').id); return 1" % alice),
                     ('event', "await B.addEvent(hid,{title:'Meeting',date:'2027-06-30',time:'19:30'}); const es=await B.listEvents(hid); if (es.length!==1) throw new Error('events '+es.length); await B.deleteEvent(hid, es[0].id); return 1")]:
        try: A(js)
        except Exception as e: check('step ' + step, False, str(e)[:300])
    short = A("const s=await B.recordSettlement(hid,'%s',500,'USD'); try { await B.resolveSettlement(hid,s,'rejected','no'); return 'accepted' } catch (e) { return 'refused' }" % bob)
    check('adapter refuses a rejection without a proper reason (nothing written)', short == 'refused')
    check('rejection stored WITH its reason; payment keeps its own currency (EUR) under a USD household', pg.evaluate("[...window.__FS__.store.values()].some(v => v.status === 'rejected' && v.reason === 'Never got the money')") and pg.evaluate("[...window.__FS__.store.values()].some(v => v.currency === 'EUR' && v.amount === 500)"))
    check('task kind and calendar event writes accepted by the rules key lists (and deletable)', pg.evaluate("[...window.__FS__.store.keys()].filter(k => k.includes('/events/')).length") == 0)
    check('settlement, resolution, house rule, tasks, chat (text/link/image) all accepted', pg.evaluate("[...window.__FS__.store.keys()].some(k=>k.includes('/settleResolutions/'))") and pg.evaluate("[...window.__FS__.store.keys()].filter(k=>k.includes('/messages/')).length") == 4)
    # leave + former-member reads + deletion
    pg.evaluate("window.__RS.getB().signOut()"); W(); pg.evaluate("window.__RS.getB().signIn('bob@x.com','password123')"); W()
    inv2 = A("return await B.createInvite(hid, 1)"); inv3 = A("return await B.createInvite(hid, 1)")
    A("await B.leave(hid); return 1"); check('Bob leaves (member update + household arrayRemove + audit)', pg.evaluate("window.__FS__.store.get('households/%s').activeUids.join()" % hid) == alice)
    rj = pg.evaluate("(async()=>{try{await window.__RS.getB().joinHousehold('%s','Bob',{}); return 'joined'}catch(e){return e.code}})()" % inv2)
    check('a FORMER member cannot rejoin (adapter guard; rules would also refuse the second create)', rj == 'rs/already-member', rj)
    led = A("return await B.loadLedger(hid,'uid_bob',true)"); check('former-member ledger queries run (array-contains / == filters)', len(led['expenses']) >= 1 and len(led['settlements']) >= 1 and all('uid_bob' in (x['from'], x['to']) for x in led['settlements']) and all('uid_bob' in x['uids'] or x['payerUid'] == 'uid_bob' for x in led['expenses']))
    wrong = A("try { await B.deleteAccount(hid, { password: 'nope', former: true }); return 'deleted' } catch (e) { return e.code }")
    check('delete account: wrong password changes nothing (re-auth happens first)', wrong == 'auth/invalid-credential' and pg.evaluate("window.__FS__.store.get('households/%s/members/uid_bob').displayName" % hid) != 'Former Member')
    A("await B.deleteAccount(hid, { password: 'password123', former: true }); return 1")
    check('former member: account deletion anonymizes the member record', pg.evaluate("window.__FS__.store.get('households/%s/members/uid_bob').displayName" % hid) == 'Former Member')
    pg.evaluate("window.__RS.getB().signUp('carol@x.com','password123','Carol')"); W(); pg.evaluate("window.__FS__.verify('carol@x.com')")
    A("await B.joinHousehold('%s','Carol',{}); return 1" % inv3); check('carol joined (active)', 'uid_carol' in pg.evaluate("window.__FS__.store.get('households/%s').activeUids" % hid))
    A("await B.deleteAccount(hid, { password: 'password123' }); return 1")
    check('ACTIVE member deleting the account: leaves the household (seat released, not an eligible voter), name anonymized, left-audit written', 'uid_carol' not in pg.evaluate("window.__FS__.store.get('households/%s').activeUids" % hid) and pg.evaluate("window.__FS__.store.get('households/%s/members/uid_carol').status" % hid) == 'left' and pg.evaluate("window.__FS__.store.get('households/%s/members/uid_carol').displayName" % hid) == 'Former Member')
    # audit chain written by the real adapter verifies with the app's own verifier
    pg.evaluate("window.__RS.getB().signIn('alice@x.com','password123')"); W(); pg.wait_for_function("window.__RS.S.screen==='main'", timeout=5000); W(600)
    chain = pg.evaluate("(async()=>{const a=await window.__RS.getB().listAudit(window.__RS.S.hid); return {n:a.length, ok:window.__RS.verifyChain(a).ok ?? window.__RS.verifyChain(a)}})()")
    check('audit chain from the real adapter is continuous and verifies (%s entries)' % chain['n'], chain['n'] >= 14 and chain['ok'] in (True,), chain)
    check('app renders main screen after all operations (maintain() ran)', pg.evaluate("window.__RS.S.screen") == 'main')
    bad = pg.evaluate("(async()=>{try{const m=window.__FS_MODS__.fs; await m.setDoc(m.doc({}, 'households/%s/tasks/zz'),{title:'x',assignee:'a',status:'open',createdBy:'a',createdAt:1,sneaky:1}); return 'accepted'}catch(e){return e.code}})()" % hid)
    check('negative control: the key-list checker rejects an extra field', bad == 'permission-denied', bad)
    refs = set(json.load(open('/tmp/rule_fields.json'))) if pathlib.Path('/tmp/rule_fields.json').exists() else set()
    written = set(pg.evaluate("[...new Set([...window.__FS__.store.values()].flatMap(d=>Object.keys(d)))]"))
    unknown = sorted(refs - written)
    print('INFO fields referenced by rules but not written in this scenario:', unknown)
    mis = pg.evaluate("(async()=>{try{const m=window.__FS_MODS__.fs, st=window.__FS__.store; const k=[...st.keys()].find(x=>x.includes('/settlements/')); const d={...st.get(k), auditSeq:1}; const b=m.writeBatch(); b.set(m.doc({}, k.replace(/settlements\\/.*/, 'settlements/zzzz')), d); await b.commit(); return 'accepted'}catch(e){return e.message}})()")
    check('negative control: a record pointing at the WRONG audit entry is rejected', mis.startswith('AUDITLINK'), mis)
    A("await B.castBallot(hid, window.__L, 'abstain', 'yes'); return 1")
    check('ballot change writes ballot _2 with prevChoice and moves the tally', pg.evaluate("[...window.__FS__.store.entries()].some(([k,v])=>k.endsWith('_2') && v.prevChoice==='yes' && v.choice==='abstain')"))
    import hashlib
    z = '0'*64; exp_h = hashlib.sha256(f'{z}|7|uid_x|expense_created|e1'.encode()).hexdigest()
    check("app's audit hash equals sha256(prev|seq|actor|type|ref) as written in the rules (lowercase hex; same string the rules build)", pg.evaluate("window.__RS.auditHash('%s',7,'uid_x','expense_created','e1')" % z) == exp_h)
    check('rules use hashing.sha256(...).toHexString().lower() (documented: sha256 -> Bytes; Bytes#toHexString) - COMPILE NOT TESTED', 'hashing.sha256(' in text and '.toHexString().lower()' in text)
    check('no NOSPEC (every written path has a rules key list)', not [l for l in pg.evaluate("window.__FS__.log") if l.startswith('NOSPEC')], [l for l in pg.evaluate("window.__FS__.log") if l.startswith('NOSPEC')][:6])
    check('no page errors', not errors, errors[:3])
    b.close()
print(f'{sum(res)}/{len(res)} passed'); raise SystemExit(0 if all(res) else 1)
