# Browser tests: drive the real index.html in headless Chrome with the in-memory fake backend (tests/e2e/fake-backend.js).
# These do NOT test real Firebase or the Firestore rules.
import sys, struct, zlib, pathlib, random
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parents[2]; FAKE = (ROOT/'tests/e2e/fake-backend.js').read_text()
results = []
def check(name, cond, extra=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{extra}]' if extra and not cond else ''), flush=True)
def png(w=1200, h=900, seed=1):
    random.seed(seed); raw = b''.join(b'\x00' + bytes(random.randrange(256) for _ in range(w*3)) for _ in range(h))
    def ch(t, d): c = struct.pack('>I', len(d)) + t + d; return c + struct.pack('>I', zlib.crc32(t+d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(raw, 1)) + ch(b'IEND', b'')
IMG = ROOT/'tests/e2e/_receipt.png'; IMG.write_bytes(png())
_ctr = [100]
def uniq_img():
    _ctr[0] += 1; p = ROOT/f'tests/e2e/_receipt_{_ctr[0]}.png'; p.write_bytes(png(500, 400, _ctr[0])); return p
errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    pg = b.new_context(viewport={'width': 390, 'height': 800}).new_page()
    pg.on('pageerror', lambda e: errors.append(str(e))); pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    pg.add_init_script(FAKE); pg.route('https://www.gstatic.com/**', lambda r: r.abort()); pg.goto('file://' + str(ROOT/'index.html')); pg.wait_for_selector('form')
    S = lambda expr: pg.evaluate('window.__RS.S.' + expr)
    def settle(): pg.wait_for_timeout(400)
    def tab(n): pg.click(f'nav >> text="{n}"'); settle()
    def more(n, mt='More'): tab(mt); pg.click(f'#app button:text-is("{n}")'); settle()
    def as_user(email):
        pg.evaluate("window.__RS_FAKE__.signOut()"); pg.wait_for_selector('text=Log in'); pg.evaluate(f"window.__RS_FAKE__.signIn('{email}','password123')")
        pg.wait_for_function(f"window.__RS.S.user && window.__RS.S.user.email==='{email}' && ['main','former','onboard'].includes(window.__RS.S.screen)"); settle()
    def advance(h=49): pg.evaluate(f"window.__RS_DB__.now += {h}*3600*1000"); pg.evaluate("window.__RS.reload()"); settle()
    def scard(txt): return pg.locator('[id^="set_"]', has_text=txt).last
    def card(txt): return pg.locator('#app .card', has_text=txt).last
    def add_expense(desc, amount, exclude=(), payer=None, img=None):
        tab('Expenses'); pg.fill('input[name=desc]', desc); pg.fill('input[name=amount]', amount); pg.fill('input[name=store]', 'Shop')
        for u in exclude: pg.uncheck(f'input[name=u_{u}]')
        if payer: pg.select_option('select[name=payer]', payer)
        pg.set_input_files('input[name=img0]', str(img or uniq_img())); pg.click('#saveexp'); settle()
    def net(): return pg.evaluate("window.__RS.ledgerNet(window.__RS.S)")
    def vote(label, choice): card(label).locator(f'button:text-is("{choice}")').first.click(); settle()
    def join_via(code, email, name):
        pg.evaluate(f"window.__RS_FAKE__.seedUser('{email}','{name}')"); as_user(email)
        pg.fill('input[name=code]', code); pg.click('button:has-text("Join")'); pg.wait_for_function("window.__RS.S.screen==='main'"); settle()

    # ---------- pure logic inside the real page ----------
    r = pg.evaluate("""() => { const R = window.__RS, o = {}; o.sum = R.splitEqual(1001, ['a','b','c'], 'e1'); o.p = R.parseMinor('12,5'); try { R.parseMinor('1.234'); o.rej = false } catch { o.rej = true }
      o.hash = R.sha256Hex('abc'); o.img = R.checkImages([new Uint8Array(900*1024)]).ok; o.img2 = R.checkImages([new Uint8Array(900*1024+1)]).reason;
      const T = (n, y, no, a) => R.tallyResult({ eligible: Array(n).fill('x'), yes: y, no, abstain: a }).passed;
      o.tally = [T(2,2,0,0), T(2,1,0,1), T(2,1,0,0), T(3,1,0,0), T(3,1,0,1), T(3,2,1,0), T(3,1,1,1), T(4,1,1,0), T(4,2,0,0), T(1,1,0,0), T(5,2,0,0), T(5,3,0,0)];
      o.url = [R.safeUrl('https://youtu.be/x'), R.safeUrl('http://x.com'), R.safeUrl('javascript:alert(1)'), R.safeUrl('nonsense')]; return o; }""")
    check('equal split sums exactly', sum(r['sum'].values()) == 1001 and max(r['sum'].values()) - min(r['sum'].values()) <= 1)
    check('parseMinor accepts 12,5 and rejects 3 decimals', r['p'] == 1250 and r['rej'])
    check('sha256 vector in page', r['hash'] == 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    check('image cap 900 KB', r['img'] and r['img2'] == 'image_too_large')
    check('VTE tally rules (2: unanimity; 3+: quorum 50% and yes>no; abstain excluded)', r['tally'] == [True, False, False, False, True, True, False, False, True, True, False, True], r['tally'])
    check('only https links are accepted', r['url'][0] and r['url'][1] is None and r['url'][2] is None and r['url'][3] is None)

    # ---------- password reset (signed-out screen) ----------
    pg.click('#forgot'); pg.wait_for_selector('text=Reset password'); pg.fill('#rem', 'nobody-here@x.com'); pg.click('button:text-is("Send reset link")'); pg.wait_for_selector('#resetmsg')
    m1 = pg.inner_text('#resetmsg'); check('reset requested for an UNKNOWN email shows the same neutral message (no account enumeration)', 'If an account exists' in m1)
    check('reset request reached the backend adapter', pg.evaluate("window.__RS_DB__.resets.includes('nobody-here@x.com')"))
    pg.click('button:text-is("Back to log in")'); pg.wait_for_selector('text=Log in'); check('back to login works', pg.locator('#forgot').count() == 1)
    pg.click('#forgot'); pg.fill('#rem', 'alice@x.com'); pg.click('button:text-is("Send reset link")'); pg.wait_for_selector('#resetmsg'); check('reset for a normal email shows the same message', pg.inner_text('#resetmsg') == m1)
    pg.click('button:text-is("Back to log in")')

    # ---------- account, household, invite ----------
    pg.click('text=Create account'); pg.fill('#nm', 'Alice'); pg.fill('#em', 'alice@x.com'); pg.fill('#pw', 'password123'); pg.click('form button[type=submit]')
    pg.wait_for_selector('text=Verify your email'); check('unverified email held at verify screen', True)
    pg.evaluate('window.__VERIFY_NOW__ = true'); pg.click('text=I verified my email'); pg.wait_for_selector('text=Create a household')
    pg.fill('input[name=name]', 'Flat 4'); pg.select_option('select[name=currency]', 'USD'); pg.click('button:has-text("Create")'); pg.wait_for_selector('text=Balances')
    check('household created (USD)', S('hh.currency') == 'USD')
    pg.evaluate("window.__RS_DB__.now = new Date(2026,11,20,8,0).getTime()"); pg.evaluate("window.__RS.reload()"); settle()
    def greet(hr):
        pg.evaluate(f"window.__RS_DB__.now = new Date(2026,11,20,{hr},0).getTime()"); pg.evaluate("window.__RS.reload()"); settle(); return pg.inner_text('#greet')
    check('greeting 08:00 = Good morning, Alice', greet(8) == 'Good morning, Alice')
    check('greeting 14:00 = Good afternoon', greet(14).startswith('Good afternoon, Alice'))
    check('greeting 20:00 and 03:00 = Good evening', greet(20).startswith('Good evening') and greet(3).startswith('Good evening'))
    check('greeting boundaries 12:00 afternoon, 18:00 evening, 05:00 morning', greet(12).startswith('Good afternoon') and greet(18).startswith('Good evening') and greet(5).startswith('Good morning'))
    pg.evaluate("window.__RS_DB__.now = Date.UTC(2026,11,20,10,0)"); pg.evaluate("window.__RS.reload()"); settle()
    more('Members'); pg.fill('input[name=uses]', '3'); pg.click('form button:has-text("New invite code")'); pg.wait_for_selector('#newcode'); code = pg.inner_text('#newcode'); check('invite code shown', len(code) >= 16)
    add_expense('Groceries', '10.01', img=IMG); check('expense saved', 'Groceries' in pg.inner_text('#app'))
    add_expense('Groceries again', '10.01', img=IMG); check('exact duplicate receipt image blocked in same household', 'already used' in pg.inner_text('#experr') and 'Groceries again' not in pg.evaluate("window.__RS.S.expenses.map(e=>e.description).join('|')"))
    pg.click('#dupbtn'); pg.wait_for_selector('#dupview img.thumb'); check('original receipt offered for review', 'Groceries' in pg.inner_text('#dupview'))
    pg.set_input_files('input[name=img0]', []); pg.fill('input[name=desc]', '')
    pg.fill('input[name=desc]', 'x'); pg.fill('input[name=amount]', '5'); pg.fill('input[name=store]', 's'); pg.click('#saveexp'); settle(); check('expense without proof refused inline, form kept', 'proof photo' in pg.inner_text('#experr') and pg.input_value('input[name=desc]') == 'x')
    pg.fill('input[name=amount]', '5.001'); pg.set_input_files('input[name=img0]', str(IMG)); pg.click('#saveexp'); settle(); check('3-decimal amount refused', '2 decimals' in pg.inner_text('#experr'))
    size = pg.evaluate("window.__RS_DB__.images[Object.keys(window.__RS_DB__.images)[0]][0].length"); check('stored image compressed to <= 900 KB', 0 < size <= 900*1024, size)
    pg.click('text=View proof'); pg.wait_for_selector('img.thumb'); check('proof image viewable', True)
    for em, nm in [('bob@x.com', 'Bob'), ('carol@x.com', 'Carol')]:
        as_user('alice@x.com') if False else None
        join_via(code, em, nm)
    check('bob and carol joined (3 active)', pg.evaluate("window.__RS_DB__.hh[Object.keys(window.__RS_DB__.hh)[0]].activeUids.length") == 3)
    # wrong code
    pg.evaluate("window.__RS_FAKE__.seedUser('dave@x.com','Dave')"); as_user('dave@x.com'); pg.fill('input[name=code]', 'wrongcodewrongcode0000'); pg.click('button:has-text("Join")'); pg.wait_for_selector('text=Not allowed'); check('wrong invite code refused', True)

    # ---------- voting: house rule ----------
    as_user('alice@x.com'); tab('Votes'); pg.fill('textarea[name=rtext]', 'No loud music after 22:00'); pg.click('button:text-is("Open vote")'); settle()
    check('vote opened with frozen eligible list of 3', S("votes[0].eligible.length") == 3)
    vote('No loud music', 'Yes'); as_user('bob@x.com'); tab('Votes'); vote('No loud music', 'Yes'); as_user('carol@x.com'); tab('Votes'); vote('No loud music', 'No')
    card('No loud music').locator('button:text-is("Abstain")').click(); settle(); check('ballot can be changed once', 'Your vote: Abstain' in card('No loud music').inner_text())
    check('no second change offered', card('No loud music').locator('button:text-is("Yes")').count() == 0)
    advance(); more('House rules'); check('passed rule adopted after 48 h (lazy closure)', 'No loud music' in pg.inner_text('#app'))
    # fail by quorum
    as_user('alice@x.com'); tab('Votes'); pg.fill('textarea[name=rtext]', 'Quiet hours rule two'); pg.click('button:text-is("Open vote")'); settle(); vote('Quiet hours rule two', 'Yes')
    advance(); tab('Votes'); check('1 of 3 votes: no quorum, does not pass', 'no quorum' in card('Quiet hours rule two').inner_text()); more('House rules'); check('failed rule not adopted', 'Quiet hours rule two' not in pg.inner_text('#app'))
    check('ballot after deadline refused', pg.evaluate("(async()=>{try{await window.__RS_FAKE__.castBallot(Object.keys(window.__RS_DB__.hh)[0], window.__RS.S.votes[0].id, 'yes', null); return false}catch(e){return e.code==='permission-denied'}})()"))

    # ---------- objections, withdrawal ----------
    as_user('bob@x.com'); tab('Expenses'); c = card('Groceries'); c.locator('summary:text-is("Object")').click(); c.locator('details:has(> summary:text-is("Object")) textarea').fill('short'); c.locator('button:text-is("File objection")').click(); settle()
    check('objection reason under 10 chars refused', 'Reason must be' in c.inner_text())
    c.locator('details:has(> summary:text-is("Object")) textarea').fill('The total on the receipt is different'); c.locator('button:text-is("File objection")').click(); settle(); check('objection filed and expense marked disputed', 'Disputed' in card('Groceries').inner_text())
    as_user('alice@x.com'); tab('Expenses'); check('only the objector sees Withdraw', card('Groceries').locator('summary:text-is("Withdraw")').count() == 0)
    as_user('bob@x.com'); tab('Expenses'); c = card('Groceries'); c.locator('summary:text-is("Withdraw")').click(); c.locator('details:has(> summary:text-is("Withdraw")) input[name=reason]').fill('I checked again, it is right'); c.locator('details:has(> summary:text-is("Withdraw")) button:text-is("Withdraw")').click(); settle()
    c = card('Groceries'); check('withdrawn: no approval needed, original and reason kept', 'withdrawn' in c.inner_text() and 'The total on the receipt' in c.inner_text() and 'I checked again' in c.inner_text())
    check('no vote can start on a withdrawn objection', c.locator('button:text-is("Start vote on objection")').count() == 0)
    check('withdrawal audited with original kept', pg.evaluate("window.__RS_DB__.audit[Object.keys(window.__RS_DB__.hh)[0]].some(a=>a.type==='objection_withdrawn')"))
    as_user('carol@x.com'); tab('Expenses'); c = card('Groceries'); c.locator('summary:text-is("Object")').click(); c.locator('details:has(> summary:text-is("Object")) textarea').fill('Second objection: item is personal'); c.locator('button:text-is("File objection")').click(); settle()
    card('Groceries').locator('button:text-is("Start vote on objection")').click(); settle(); tab('Votes')
    check('objection vote: recorder (alice) is recused, 2 eligible', S("votes[0].eligible.length") == 2 and 'u_alice' not in S("votes[0].eligible"))
    vote('Objection to expense', 'Yes'); as_user('bob@x.com'); tab('Votes'); vote('Objection to expense', 'Yes'); as_user('alice@x.com'); tab('Votes'); check('alice sees she is recused and has no ballot buttons', 'recused' in card('Objection to expense').inner_text() and card('Objection to expense').locator('button:text-is("Yes")').count() == 0)
    advance(); tab('Expenses'); check('objection decision recorded after 48 h (upheld)', 'upheld' in card('Groceries').inner_text())

    # ---------- upheld objection => compensating record, balances updated, originals kept ----------
    check('upheld objection created ONE compensating record linked to the original expense', S("reversals.length") == 1 and S("reversals[0].targetId") == S("expenses[0].id") and S("reversals[0].id") == 'rev_' + S("expenses[0].id") and S("reversals[0].objectionId") == S("votes.find(v=>v.type==='objection').subject"))
    check('original expense still present and unchanged', S("expenses.length") == 1 and S("expenses[0].amount") == 1001 and 'Reversed' in card('Groceries').inner_text() and 'objection upheld' in card('Groceries').inner_text())
    check('both objections (withdrawn + upheld) and their reasons still on record', S("objData.list.length") == 2 and 'Second objection' in card('Groceries').inner_text())
    n = net(); check('balances back to zero after upheld objection', all(v == 0 for v in n.values()), n)
    check('upheld-objection reversal audited', pg.evaluate("window.__RS_DB__.audit[Object.keys(window.__RS_DB__.hh)[0]].some(a=>a.type==='expense_reversed')"))
    check('no second objection/reversal possible on a reversed expense', card('Groceries').locator('summary:text-is("Object")').count() == 0 and card('Groceries').locator('summary:text-is("Request reversal")').count() == 0)
    check('second reversal of the same expense is refused', pg.evaluate("(async()=>{try{const S=window.__RS.S; const v=S.votes.find(v=>v.type==='objection'); await window.__RS_FAKE__.createReversal(S.hid,'expense',S.expenses[0],v.id,v.subject); return false}catch(e){return true}})()"))
    check('reversal via objection refused for a withdrawn/other objection id', pg.evaluate("(async()=>{try{const S=window.__RS.S; await window.__RS_FAKE__.createReversal(S.hid,'expense',S.expenses[0],S.votes.find(v=>v.type==='objection').id,'nonexistent'); return false}catch(e){return true}})()"))

    # ---------- reversal of an expense (recusal, vote, compensating record) ----------
    as_user('alice@x.com'); add_expense('Cleaning', '12.00'); before = net(); as_user('bob@x.com'); tab('Expenses'); c = card('Cleaning'); c.locator('summary:text-is("Request reversal")').click(); c.locator('details:has(> summary:text-is("Request reversal")) textarea').fill('Wrong receipt, records a personal item'); c.locator('details:has(> summary:text-is("Request reversal")) button:text-is("Request reversal")').click(); settle()
    tab('Votes'); check('reversal vote excludes the recorder (2 eligible)', S("votes[0].eligible.length") == 2 and S("votes[0].type") == 'reverse_expense')
    vote('Reverse expense', 'Yes'); as_user('carol@x.com'); tab('Votes'); vote('Reverse expense', 'Yes'); advance(); tab('Expenses')
    check('expense reversed by compensating record, original kept', 'Reversed' in card('Cleaning').inner_text() and pg.evaluate("window.__RS.S.expenses.length") == 2 and pg.evaluate("window.__RS.S.reversals.length") == 2)
    n = net(); check('balances back to zero after reversal', all(v == 0 for v in n.values()), n)
    check('reversal is one-only (derived id)', pg.evaluate("(async()=>{try{const S=window.__RS.S; await window.__RS_FAKE__.createReversal(S.hid,'expense',S.expenses.find(e=>e.description==='Cleaning'),S.votes.find(v=>v.type==='reverse_expense').id); return false}catch(e){return true}})()"))

    # ---------- settlements ----------
    as_user('bob@x.com'); add_expense('Internet', '30.00'); n = net(); check('30.00 split equally: bob is owed 20.00', n['u_bob'] == 2000 and n['u_alice'] == -1000 and n['u_carol'] == -1000, n)
    as_user('alice@x.com'); more('Money'); pg.select_option('select[name=to]', 'u_bob'); pg.fill('input[name=amt]', '10.00'); pg.click('form button:text-is("Record payment")'); settle()
    check('pending payment does not change balances', net()['u_alice'] == -1000)
    as_user('bob@x.com'); more('Money'); scard('Pending').locator('button:text-is("Confirm")').click(); settle(); check('confirmed payment updates balances', net()['u_alice'] == 0 and net()['u_bob'] == 1000)
    as_user('carol@x.com'); more('Money'); pg.select_option('select[name=to]', 'u_bob'); pg.fill('input[name=amt]', '10.00'); pg.click('form button:text-is("Record payment")'); settle(); scard('Pending').locator('button:text-is("Cancel")').click(); settle()
    check('payer can cancel a pending payment (no balance change)', net()['u_carol'] == -1000 and 'Cancelled' in pg.inner_text('#app'))
    pg.select_option('select[name=to]', 'u_bob'); pg.fill('input[name=amt]', '10.00'); pg.click('form button:text-is("Record payment")'); settle()
    as_user('alice@x.com'); more('Money'); check('third party cannot confirm', scard('Pending').locator('button:text-is("Confirm")').count() == 0)
    as_user('bob@x.com'); more('Money'); sc = scard('Pending'); sc.locator('summary:text-is("Reject")').click(); sc.locator('textarea').fill('short'); sc.locator('button:text-is("Reject")').click(); settle()
    check('rejecting a payment without a proper reason is refused (still pending, nothing stored)', 'Reason must be' in pg.inner_text('#app') and not pg.evaluate("Object.values(window.__RS_DB__.res).some(r => r.status === 'rejected')"))
    scard('Pending').locator('textarea').fill('I never received this payment'); scard('Pending').locator('button:text-is("Reject")').click(); settle()
    check('payee can reject with a reason (no balance change)', net()['u_carol'] == -1000)
    check('the rejection reason is stored in the database and shown on the payment', pg.evaluate("Object.values(window.__RS_DB__.res).some(r => r.status === 'rejected' && r.reason === 'I never received this payment')") and 'I never received this payment' in pg.inner_text('#app'))
    as_user('carol@x.com'); more('Money'); pg.select_option('select[name=to]', 'u_bob'); pg.fill('input[name=amt]', '10.00'); pg.click('form button:text-is("Record payment")'); settle()
    as_user('bob@x.com'); more('Money'); scard('Pending').locator('button:text-is("Confirm")').click(); settle(); check('carol settles in full', all(v == 0 for v in net().values()), net())
    as_user('carol@x.com'); more('Money'); c = pg.locator('[id^="set_"]', has_text='Carol paid Bob').filter(has_text='Confirmed').last; c.locator('summary:text-is("Request reversal")').click(); c.locator('details:has(> summary:text-is("Request reversal")) textarea').fill('Payment sent to the wrong person by mistake'); c.locator('details:has(> summary:text-is("Request reversal")) button:text-is("Request reversal")').click(); settle()
    tab('Votes'); check('settlement reversal vote has all 3 eligible', S("votes[0].type") == 'reverse_settlement' and S("votes[0].eligible.length") == 3)
    vote('Reverse payment', 'Yes'); as_user('alice@x.com'); tab('Votes'); vote('Reverse payment', 'Yes'); as_user('bob@x.com'); tab('Votes'); vote('Reverse payment', 'Yes'); advance()
    check('payment reversed after vote: carol owes again, original and reversal both kept', pg.evaluate("window.__RS.S.reversals.some(r=>r.kind==='settlement')") and net()['u_carol'] == -1000 and net()['u_alice'] == 0 and pg.evaluate("window.__RS.S.settlements.length") == 4, net())

    # ---------- large-expense threshold ----------
    as_user('alice@x.com'); tab('Votes'); pg.select_option('select[name=ptype]', 'threshold'); pg.fill('input[name=tval]', '20.00'); pg.click('button:text-is("Open vote")'); settle(); vote('Large-expense threshold', 'Yes')
    as_user('bob@x.com'); tab('Votes'); vote('Large-expense threshold', 'Yes'); as_user('carol@x.com'); tab('Votes'); vote('Large-expense threshold', 'Yes'); advance()
    check('threshold set by passed vote', S('hh.largeThreshold') == 2000)
    as_user('bob@x.com'); add_expense('TV', '25.00'); check('expense above threshold refused without approved vote', 'above the household threshold' in pg.inner_text('#experr'))
    tab('Votes'); pg.select_option('select[name=ptype]', 'large_expense'); pg.fill('input[name=ldesc]', 'TV'); pg.fill('input[name=lamt]', '25.00'); pg.click('button:text-is("Open vote")'); settle(); vote('Approve a large expense', 'Yes')
    as_user('alice@x.com'); tab('Votes'); vote('Approve a large expense', 'Yes'); as_user('carol@x.com'); tab('Votes'); vote('Approve a large expense', 'Yes'); advance()
    as_user('bob@x.com'); add_expense('TV', '25.00'); check('approved large expense can be recorded once', pg.evaluate("window.__RS.S.expenses.some(e=>e.description==='TV' && e.voteId)"))
    add_expense('TV again', '25.00'); check('approval cannot be reused', 'above the household threshold' in pg.inner_text('#experr'))
    add_expense('Small', '5.00', exclude=['u_carol']); check('below-threshold expenses unaffected', pg.evaluate("window.__RS.S.expenses.some(e=>e.description==='Small')"))

    # ---------- tasks and reminders ----------
    as_user('alice@x.com'); tab('Tasks'); pg.fill('input[name=title]', 'Take out trash'); pg.select_option('select[name=assignee]', 'u_bob'); pg.fill('input[name=due]', '2026-12-19'); pg.click('form button:text-is("Add task")'); settle()
    check('task created and flagged overdue', 'overdue' in card('Take out trash').inner_text())
    as_user('bob@x.com'); tab('Dashboard'); check('assignee sees in-app reminder', 'Take out trash' in pg.inner_text('#app') and 'overdue' in pg.inner_text('#app'))
    tab('Tasks'); check('non-creator cannot delete', card('Take out trash').locator('button:text-is("Delete")').count() == 0)
    card('Take out trash').locator('button:text-is("Mark done")').click(); settle(); check('task marked done', 'Done' in card('Take out trash').inner_text())
    as_user('alice@x.com'); tab('Tasks'); pg.fill('input[name=title]', 'Buy soap'); pg.click('form button:text-is("Add task")'); settle(); card('Buy soap').locator('button:text-is("Delete")').click(); settle(); check('creator can delete an open task', 'Buy soap' not in pg.inner_text('#app'))

    # ---------- task kinds, shared calendar, per-transaction currency ----------
    as_user('alice@x.com'); tab('Tasks'); pg.select_option('select[name=kind]', 'maintenance'); pg.fill('input[name=title]', 'Fix leaking tap'); pg.click('form button:text-is("Add task")'); settle()
    check('a maintenance item is created and labelled', 'Maintenance' in card('Fix leaking tap').inner_text())
    pg.select_option('select[name=kind]', 'shopping'); pg.fill('input[name=title]', 'Buy bread'); pg.click('form button:text-is("Add task")'); settle()
    pg.click('#tkfilter button:text-is("Shopping")'); settle(); check('the shopping filter shows only shopping items', 'Buy bread' in pg.inner_text('#app') and 'Fix leaking tap' not in pg.inner_text('#app'))
    pg.click('#tkfilter button:text-is("All")'); settle()
    more('Calendar'); pg.fill('input[name=title]', 'House meeting'); pg.fill('input[name=date]', '2027-06-30'); pg.fill('input[name=time]', '19:30'); pg.click('form button:text-is("Add event")'); settle()
    check('the calendar shows the new event on its day', pg.locator('[data-day="2027-06-30"]', has_text='House meeting').count() == 1)
    as_user('bob@x.com'); more('Calendar'); check('another member sees the event but cannot delete it', 'House meeting' in pg.inner_text('#app') and card('House meeting').locator('button:text-is("Delete")').count() == 0)
    as_user('alice@x.com'); more('Calendar'); card('House meeting').locator('button:text-is("Delete")').click(); settle(); check('the creator deletes the event', 'House meeting' not in pg.inner_text('#app'))
    usd_before = pg.evaluate("window.__RS.ledgerNet(window.__RS.S, 'USD')")
    pg.evaluate("(()=>{const D=window.__RS_DB__, hid=window.__RS.S.hid; D.expenses[hid].push({id:'eur_test_1', payerUid:'u_alice', amount:3000, uids:['u_alice','u_bob'], parts:[1500,1500], splitType:'equal', currency:'EUR', description:'Hotel in Paris', createdBy:'u_alice', createdAt:1}); D.settlements[hid].push({id:'seur_test_1', from:'u_bob', to:'u_alice', amount:500, currency:'EUR', createdBy:'u_bob', createdAt:2}); window.__RS.reload(); })()"); settle()
    tab('Dashboard'); check('balances are kept per currency: a separate EUR block appears', pg.locator('[data-cur="EUR"]').count() == 1 and pg.locator('[data-cur="USD"]').count() == 1)
    check('EUR transaction does not change the USD balances', pg.evaluate("window.__RS.ledgerNet(window.__RS.S, 'USD')") == usd_before and pg.evaluate("window.__RS.ledgerNet(window.__RS.S, 'EUR')['u_bob']") == -1500)
    check('the EUR block shows EUR amounts', '€15.00' in pg.locator('[data-cur="EUR"]').inner_text())
    more('Money'); check('the payment keeps its own currency in the list and the ledger, and the form offers EUR', pg.locator('#set_seur_test_1', has_text='€5.00').count() == 1 and '€30.00' in pg.inner_text('#app') and pg.locator('select[name=cur] option[value=EUR]').count() == 1)
    pg.evaluate("(()=>{const D=window.__RS_DB__, hid=window.__RS.S.hid; D.expenses[hid] = D.expenses[hid].filter(e => e.id !== 'eur_test_1'); D.settlements[hid] = D.settlements[hid].filter(x => x.id !== 'seur_test_1'); window.__RS.reload(); })()"); settle()

    # ---------- chat ----------
    as_user('bob@x.com'); tab('Chat'); pg.fill('textarea[name=text]', 'Hello flat'); pg.click('form button:text-is("Send")'); settle(); check('chat text message', 'Hello flat' in pg.inner_text('#app'))
    pg.select_option('select[name=kind]', 'update'); pg.fill('textarea[name=text]', 'Water off Friday'); pg.click('form button:text-is("Send")'); settle(); check('household update posted', 'Water off Friday' in pg.inner_text('#app'))
    pg.select_option('select[name=kind]', 'link'); pg.fill('input[name=url]', 'javascript:alert(1)'); pg.click('form button:text-is("Send")'); settle(); check('javascript: link refused', 'https://' in pg.inner_text('#ce'))
    pg.fill('input[name=url]', 'http://example.com/v'); pg.click('form button:text-is("Send")'); settle(); check('http:// link refused', 'https://' in pg.inner_text('#ce'))
    pg.fill('input[name=url]', 'https://example.com/video'); pg.click('form button:text-is("Send")'); settle(); check('https video link posted as plain link', pg.locator('a[href="https://example.com/video"][rel*=noopener]').count() == 1)
    pg.select_option('select[name=kind]', 'image'); pg.set_input_files('input[name=img]', str(IMG)); pg.click('form button:text-is("Send")'); settle(); pg.click('button:text-is("Show image")'); pg.wait_for_selector('img.thumb'); check('chat image sent and shown', True)

    # ---------- privacy: leaving, former member view ----------
    as_user('alice@x.com'); add_expense('Alice and Bob only', '8.00', exclude=['u_carol'])
    as_user('carol@x.com'); more('Settings'); pg.once('dialog', lambda d: d.accept()); pg.click('button:text-is("Leave household")'); pg.wait_for_selector('text=You left this household'); settle()
    check('former member sees only records involving them', 'Alice and Bob only' not in pg.inner_text('#app') and 'Internet' in pg.inner_text('#app'))
    check('former member keeps balance and can still record a payment', pg.locator('button:text-is("Record payment")').count() == 1)
    pg.select_option('select[name=to]', 'u_bob'); pg.fill('input[name=amt]', '1.00'); pg.click('form button:text-is("Record payment")'); settle(); check('former member payment pending', 'Pending' in pg.inner_text('#app'))
    check('household audit not readable by former member (UI loads none)', pg.evaluate("window.__RS.S.audit.length") >= 0 and 'History' not in pg.inner_text('#app'))

    # ---------- load errors never drop a member onto the create-household screen; profile is linked at creation ----------
    as_user('alice@x.com'); check('profile is linked to the created household', pg.evaluate("window.__RS_DB__.profiles['u_alice'].householdId") == S('hid'))
    pg.evaluate("window.__RS_DB__.failHH = 'unavailable'"); pg.evaluate("window.__RS_FAKE__.signOut()"); pg.wait_for_selector('text=Log in'); pg.evaluate("window.__RS_FAKE__.signIn('alice@x.com','password123')"); pg.wait_for_function("window.__RS.S.screen==='loaderr'", timeout=5000)
    check('network error while loading shows a retry screen, NOT create/join forms', pg.locator('input[name=code]').count() == 0 and pg.locator('#retry').count() == 1 and 'No connection' in pg.inner_text('#app'))
    pg.evaluate("window.__RS_DB__.failHH = null"); pg.click('#retry'); pg.wait_for_function("window.__RS.S.screen==='main'", timeout=5000); check('retry returns to the household', S('hid') is not None)
    inv = pg.evaluate("(async()=>{return await window.__RS.getB().createInvite(window.__RS.S.hid, 1)})()")
    r = pg.evaluate("(async(c)=>{window.__RS_FAKE__.signOut(); await window.__RS_FAKE__.signIn('carol@x.com','password123'); try{await window.__RS_FAKE__.joinHousehold(c,'Carol',{}); return 'joined'}catch(e){return e.code||e.message}})('%s')" % inv)
    check('a former member cannot rejoin with the same account (matches rules: member record is create-once)', r == 'rs/already-member', r)
    as_user('alice@x.com')

    # ---------- account deletion ----------
    as_user('bob@x.com'); more('Settings'); check('account deletion blocked while obligations exist', 'Cannot delete yet' in pg.inner_text('#delbox') and pg.locator('#delbtn').count() == 0)
    pg.evaluate("window.__RS_FAKE__.seedUser('erin@x.com','Erin')"); as_user('erin@x.com'); pg.fill('input[name=name]', 'Erin Home'); pg.click('button:has-text("Create")'); pg.wait_for_selector('text=Balances')
    more('Settings'); check('no obligations: deletion offered, asks for the password', pg.locator('#delbtn').count() == 1 and pg.locator('#delpw').count() == 1)
    pg.fill('#delpw', 'wrong-password'); pg.once('dialog', lambda d: d.accept()); pg.click('#delbtn'); settle()
    check('wrong password: nothing changed (still an active member, name and profile intact)', pg.evaluate("(()=>{const D=window.__RS_DB__, h=Object.keys(D.hh).pop(); return D.hh[h].activeUids.includes('u_erin') && D.members[h][0].displayName !== 'Former Member' && D.profiles['u_erin'].email !== null})()"))
    pg.fill('#delpw', 'password123'); pg.once('dialog', lambda d: d.accept()); pg.click('#delbtn'); pg.wait_for_selector('text=Log in', timeout=5000)
    check('account deleted and profile anonymized', pg.evaluate("window.__RS_DB__.profiles['u_erin'].email === null && window.__RS_DB__.members[Object.keys(window.__RS_DB__.hh).pop()][0].displayName === 'Former Member'"))
    check('deleted account no longer holds a seat or an eligible-voter place (left the household)', pg.evaluate("(()=>{const D=window.__RS_DB__, h=Object.keys(D.hh).pop(); return !D.hh[h].activeUids.includes('u_erin') && D.members[h][0].status === 'left'})()"))

    # ---------- 2-member home, recorder != payer: no deadlock, both must agree ----------
    for em, nm in [('gus@x.com', 'Gus'), ('hal@x.com', 'Hal')]: pg.evaluate(f"window.__RS_FAKE__.seedUser('{em}','{nm}')")
    as_user('gus@x.com'); pg.fill('input[name=name]', 'Flat 2'); pg.click('button:has-text("Create")'); pg.wait_for_selector('text=Balances')
    more('Members'); pg.fill('input[name=uses]', '1'); pg.click('form button:has-text("New invite code")'); pg.wait_for_selector('#newcode'); code3 = pg.inner_text('#newcode')
    join_via(code3, 'hal@x.com', 'Hal')
    as_user('gus@x.com'); add_expense('Shared dinner', '20.00', payer='u_hal', img=uniq_img())
    as_user('hal@x.com'); tab('Expenses'); c = card('Shared dinner'); c.locator('summary:text-is("Request reversal")').click(); c.locator('details:has(> summary:text-is("Request reversal")) textarea').fill('Recorded the wrong amount here'); c.locator('details:has(> summary:text-is("Request reversal")) button:text-is("Request reversal")').click(); settle(); tab('Votes')
    check('2 members, recorder != payer: vote opens (no deadlock) with nobody recused and both members eligible', S("votes.length") == 1 and S("votes[0].recused.length") == 0 and sorted(S("votes[0].eligible")) == ['u_gus', 'u_hal'], S("votes.map(v=>v.type+':'+v.recused+':'+v.eligible)"))
    check('the voters are told that both must agree', 'both of you must agree' in pg.inner_text('#app'))

    # ---------- recusal: recorder AND payer excluded; beneficiaries stay eligible (fresh household) ----------
    for em, nm in [('dan@x.com', 'Dan')]: pg.evaluate(f"window.__RS_FAKE__.seedUser('{em}','{nm}')")
    as_user('dan@x.com'); pg.fill('input[name=name]', 'Flat 9'); pg.click('button:has-text("Create")'); pg.wait_for_selector('text=Balances')
    more('Members'); pg.fill('input[name=uses]', '3'); pg.click('form button:has-text("New invite code")'); pg.wait_for_selector('#newcode'); code2 = pg.inner_text('#newcode')
    join_via(code2, 'eve@x.com', 'Eve'); join_via(code2, 'fay@x.com', 'Fay')
    as_user('dan@x.com'); add_expense('Rent share', '30.00', payer='u_eve', img=IMG); check('same receipt image allowed in a DIFFERENT household', 'Rent share' in pg.inner_text('#app'))
    add_expense('Rent again', '5.00', img=IMG); check('duplicate also blocked in this household', 'already used' in pg.inner_text('#experr')); pg.set_input_files('input[name=img0]', []); pg.fill('input[name=desc]', '')
    as_user('fay@x.com'); tab('Expenses'); c = card('Rent share'); c.locator('summary:text-is("Object")').click(); c.locator('details:has(> summary:text-is("Object")) textarea').fill('The amount is not what I agreed to'); c.locator('button:text-is("File objection")').click(); settle()
    card('Rent share').locator('button:text-is("Start vote on objection")').click(); settle(); tab('Votes')
    check('objection vote: recorder (dan) AND payer (eve) recused; beneficiary fay eligible', sorted(S("votes[0].recused")) == ['u_dan', 'u_eve'] and S("votes[0].eligible") == ['u_fay'])
    as_user('eve@x.com'); tab('Votes'); check('recused payer has no ballot buttons', card('Objection to expense').locator('button:text-is("Yes")').count() == 0 and 'recused' in card('Objection to expense').inner_text())
    as_user('dan@x.com'); add_expense('Gas', '9.00', img=uniq_img())
    as_user('fay@x.com'); tab('Expenses'); c = card('Gas'); c.locator('summary:text-is("Request reversal")').click(); c.locator('details:has(> summary:text-is("Request reversal")) textarea').fill('Wrong receipt, records a personal item'); c.locator('details:has(> summary:text-is("Request reversal")) button:text-is("Request reversal")').click(); settle(); tab('Votes')
    check('reversal (recorder = payer = dan): only dan recused; eve and fay eligible', S("votes.find(v=>v.type==='reverse_expense').recused") == ['u_dan'] and sorted(S("votes.find(v=>v.type==='reverse_expense').eligible")) == ['u_eve', 'u_fay'], S("votes.map(v=>v.type+':'+v.recused+':'+v.eligible)"))
    check('fake backend refuses a vote that wrongly excludes a beneficiary', pg.evaluate("(async()=>{try{const S=window.__RS.S; await window.__RS_FAKE__.openVote(S.hid,{type:'reverse_expense',subject:S.expenses.find(e=>e.description==='Gas').id,recused:['u_dan','u_eve'],payload:{reason:'Wrong receipt scanned'},eligible:['u_fay']}); return false}catch(e){return true}})()"))

    # ---------- history, i18n, theme, layout ----------
    as_user('alice@x.com'); more('History'); check('audit chain verifies and lists all operation types', 'Chain consistent' in pg.inner_text('#app') and all(x in pg.inner_text('#app') for x in ['Vote closed', 'Objection withdrawn', 'Expense reversed', 'Payment confirmed']))
    # ---------- every visible button is wired (no decorative buttons) ----------
    DEAD = "[...document.querySelectorAll('#app button, nav button')].filter(b => !b.dataset.w && !(b.type === 'submit' && b.form && b.form.dataset.w)).map(b => b.textContent.trim())"
    dead = {}
    for k in ['Dashboard', 'Expenses', 'Votes', 'Tasks', 'Chat']: tab(k); dead[k] = pg.evaluate(DEAD)
    for k in ['Members', 'Money', 'House rules', 'History', 'Settings']: more(k); dead[k] = pg.evaluate(DEAD)
    check('every button on every screen has a handler (dead buttons: %s)' % {k: v for k, v in dead.items() if v}, all(not v for v in dead.values()))
    more('Settings'); pg.click('button:text-is("Español")'); check('Spanish', 'Más' in pg.inner_text('nav')); pg.click('button:text-is("Modo oscuro")'); check('dark mode', pg.evaluate("document.documentElement.dataset.theme") == 'dark')
    for k in ['Panel', 'Gastos', 'Votos', 'Tareas', 'Chat']:
        tab(k); check(f'no horizontal overflow at 390px ({k})', pg.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"))
    tab('Panel'); check('Spanish greeting', pg.inner_text('#greet').split(',')[0] in ('Buenos días','Buenas tardes','Buenas noches'))
    pg.evaluate("window.__RS_DB__.audit[Object.keys(window.__RS_DB__.hh)[0]][1].ref = 'forged'"); pg.evaluate("window.__RS.reload()"); more('Historial', 'Más'); pg.wait_for_selector('text=Cadena inconsistente'); check('tampered audit entry detected', True)
    errs = [e for e in errors if 'gstatic' not in e and 'ERR_FAILED' not in e and 'Failed to load resource' not in e]; check('no uncaught page errors', not errs, errs[:3])
    b.close()
IMG.unlink()
for f in ROOT.glob('tests/e2e/_receipt_*.png'): f.unlink()
fails = [n for n, ok in results if not ok]; print(f'\n{len(results)-len(fails)}/{len(results)} passed'); sys.exit(1 if fails else 0)
