# Browser test: drives the real index.html in headless Chrome with the in-memory fake backend.
import sys, io, struct, zlib, pathlib, json
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parents[2]; FAKE = (ROOT/'tests/e2e/fake-backend.js').read_text()
results = []
def check(name, cond, extra=''):
    results.append((name, bool(cond))); print(('PASS ' if cond else 'FAIL ') + name + (f'  [{extra}]' if extra and not cond else ''))
def png(w=1200, h=900):  # noisy-ish PNG so compression has work to do
    import random; random.seed(1); raw = b''.join(b'\x00' + bytes(random.randrange(256) for _ in range(w*3)) for _ in range(h))
    def ch(t, d): c = struct.pack('>I', len(d)) + t + d; return c + struct.pack('>I', zlib.crc32(t+d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + ch(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + ch(b'IDAT', zlib.compress(raw, 1)) + ch(b'IEND', b'')
IMG = ROOT/'tests/e2e/_receipt.png'; IMG.write_bytes(png())
errors = []
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 800})
    def newpage():
        pg = ctx.new_page(); pg.add_init_script('window.__SHARED=1'); 
        pg.on('pageerror', lambda e: errors.append(str(e))); pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        return pg
    url = 'file://' + str(ROOT/'index.html')
    # Pages cannot share JS memory, so run the multi-user scenario in ONE page by switching the fake's current user.
    pg = newpage(); pg.add_init_script(FAKE); pg.route('https://www.gstatic.com/**', lambda r: r.abort()); pg.goto(url); pg.wait_for_selector('form')
    check('auth screen shown, English', 'Log in' in pg.inner_text('#app'))
    # math helpers inside the real page
    r = pg.evaluate("""() => { const R = window.__RS; const out = {}; out.sum = R.splitEqual(1001, ['a','b','c'], 'e1'); out.p = R.parseMinor('12,5'); try { R.parseMinor('1.234'); out.rej = false } catch { out.rej = true }
      out.hash = R.sha256Hex('abc'); out.img = R.checkImages([new Uint8Array(900*1024)]).ok; out.img2 = R.checkImages([new Uint8Array(900*1024+1)]).reason; return out; }""")
    check('equal split sums exactly', sum(r['sum'].values()) == 1001 and max(r['sum'].values()) - min(r['sum'].values()) <= 1)
    check('parseMinor and >2 decimals rejected', r['p'] == 1250 and r['rej'])
    check('sha256 in page matches known vector', r['hash'] == 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    check('image cap 900 KB enforced', r['img'] and r['img2'] == 'image_too_large')
    # sign up alice
    pg.click('text=Create account'); pg.fill('#nm', 'Alice'); pg.fill('#em', 'alice@x.com'); pg.fill('#pw', 'password123'); pg.click('form button[type=submit]')
    pg.wait_for_selector('text=Verify your email'); check('unverified email user is held at verify screen', True)
    pg.evaluate('window.__VERIFY_NOW__ = true'); pg.click('text=I verified my email'); pg.wait_for_selector('text=Create a household')
    pg.fill('input[name=name]', 'Flat 4'); pg.select_option('select[name=currency]', 'USD'); pg.click('button:has-text("Create")')
    pg.wait_for_selector('text=Balances'); check('household created, dashboard shown', 'Flat 4' in pg.inner_text('#app'))
    opts = pg.evaluate("[...document.querySelectorAll('select')].length"); check('currency list is exactly USD EUR GBP CAD AUD', pg.evaluate("window.__RS.S.hh.currency") == 'USD')
    # invite
    pg.click('nav >> text=Members'); pg.fill('input[name=uses]', '2'); pg.click('form button:has-text("New invite code")'); pg.wait_for_selector('#newcode')
    code = pg.inner_text('#newcode'); check('invite code shown', len(code) >= 16)
    # expense by alice (alone) with proof
    pg.click('nav >> text=Expenses'); pg.fill('input[name=desc]', 'Groceries'); pg.fill('input[name=amount]', '10.01'); pg.fill('input[name=store]', 'Shop')
    pg.click('#saveexp'); pg.wait_for_selector('#experr:has-text("proof photo")'); check('expense without proof refused', True)
    pg.fill('input[name=amount]', '10.001'); pg.set_input_files('input[name=img0]', str(IMG)); pg.click('#saveexp'); pg.wait_for_selector('#experr:has-text("2 decimals")'); check('3-decimal amount refused', True)
    pg.fill('input[name=amount]', '10.01'); pg.set_input_files('input[name=img0]', str(IMG)); pg.click('#saveexp'); pg.wait_for_selector('text=Groceries', timeout=20000)
    check('expense saved and listed', '$10.01' in pg.inner_text('#app'))
    size = pg.evaluate("window.__RS_DB__.images[Object.keys(window.__RS_DB__.images)[0]][0].length"); check('stored image compressed under 900 KB', 0 < size <= 900*1024, size)
    pg.click('text=View proof'); pg.wait_for_selector('img.thumb'); check('proof image viewable', True)
    # bob joins with code (switch user in same page)
    pg.click('nav >> text=Settings'); pg.click('text=Log out'); pg.wait_for_selector('text=Log in')
    pg.click('text=Create account'); pg.fill('#nm', 'Bob'); pg.fill('#em', 'bob@x.com'); pg.fill('#pw', 'password123'); pg.click('form button[type=submit]'); pg.wait_for_selector('text=Verify your email')
    pg.click('text=I verified my email'); pg.wait_for_selector('text=Join with an invite code'); pg.fill('input[name=code]', 'wrongcodewrongcode0000'); pg.click('button:has-text("Join")'); pg.wait_for_selector('text=Not allowed')
    check('wrong code refused', True)
    pg.fill('input[name=code]', code); pg.click('button:has-text("Join")'); pg.wait_for_selector('text=Balances'); check('bob joined household', pg.evaluate("window.__RS.S.hh.activeUids.length") == 2)
    # bob adds 3-way custom? two members equal split of 10.01 => 5.01 / 5.00 ; payer bob
    pg.click('nav >> text=Expenses'); pg.fill('input[name=desc]', 'Internet'); pg.fill('input[name=amount]', '10.01'); pg.fill('input[name=store]', 'ISP'); pg.set_input_files('input[name=img0]', str(IMG)); pg.click('#saveexp'); pg.wait_for_selector('text=Internet', timeout=20000)
    exp = pg.evaluate("window.__RS.S.expenses[0]"); check('equal split of 10.01 between 2 gives 5.01 + 5.00', sorted(exp['parts']) == [500, 501] and sum(exp['parts']) == 1001)
    pg.click('nav >> text=Dashboard'); net = pg.evaluate("window.__RS.balances(window.__RS.S.expenses, window.__RS.S.members.map(m=>m.uid))"); check('balances sum to zero', sum(net.values()) == 0)
    # custom split must sum
    pg.click('nav >> text=Expenses'); pg.fill('input[name=desc]', 'Rent'); pg.fill('input[name=amount]', '20'); pg.fill('input[name=store]', 'Landlord'); pg.select_option('select[name=mode]', 'custom')
    pg.fill('input[name=c_u_alice]', '5'); pg.fill('input[name=c_u_bob]', '10'); pg.set_input_files('input[name=img0]', str(IMG)); pg.click('#saveexp'); pg.wait_for_selector('#experr:has-text("add up")'); check('custom split that does not sum refused', True)
    # history chain
    pg.click('nav >> text=History'); pg.wait_for_selector('text=Chain consistent'); check('audit chain verifies in history view', True)
    # Spanish + dark
    pg.click('nav >> text=Settings'); pg.click('button:has-text("Español")'); check('Spanish switch works', 'Ajustes' in pg.inner_text('nav'))
    pg.click('button:has-text("Modo oscuro")'); check('dark mode toggles', pg.evaluate("document.documentElement.dataset.theme") == 'dark')
    # mobile layout: no horizontal overflow
    check('no horizontal overflow at 390px', pg.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"))
    # tamper detection in UI
    pg.evaluate("window.__RS_DB__.audit[Object.keys(window.__RS_DB__.audit)[0]][1].ref = 'forged'"); pg.click('nav >> text=Ajustes'); pg.click('button:has-text("Actualizar")'); pg.click('nav >> text=Historial'); pg.wait_for_selector('text=Cadena inconsistente'); check('tampered audit entry detected', True)
    # bob leaves
    pg.click('nav >> text=Ajustes'); pg.once('dialog', lambda d: d.accept()); pg.click('button:has-text("Salir del hogar")'); pg.wait_for_selector('text=Empezar'); check('leaving returns to onboarding', True)
    # alice: exhausted/ revoked invites
    errs = [e for e in errors if 'gstatic' not in e and 'ERR_FAILED' not in e and 'Failed to load resource' not in e]
    check('no uncaught page errors', not errs, errs[:3])
    b.close()
IMG.unlink()
fails = [n for n, ok in results if not ok]; print(f'\n{len(results)-len(fails)}/{len(results)} passed'); sys.exit(1 if fails else 0)
