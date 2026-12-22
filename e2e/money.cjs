// The Money tab: hidden until turned on; counts your share of split expenses
// and not settling up; backs up once a day, locked; comes back on a wiped
// phone with the recovery code; and the server never sees anything readable.
const { chromium } = require('playwright');
const fs = require('fs');
const B = process.env.WAROO_URL || 'http://127.0.0.1:8787/';
const SHOTS = process.env.SHOTS || '/tmp';
let failed = 0;
const check = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) failed++; };

(async () => {
  const browser = await chromium.launch();
  const mk = async (opts = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'en-US', ...opts });
    await ctx.addInitScript(() => { try { localStorage.setItem('waroo-onboarded', '1'); } catch {} });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: B.slice(0, -1) });
    const page = await ctx.newPage();
    page.errors = []; page.sent = [];
    page.on('pageerror', (e) => page.errors.push(String(e)));
    page.on('request', (r) => { if (r.url().includes('/relay/backups/')) page.sent.push({ method: r.method(), url: r.url(), body: r.postData() || '', auth: r.headers().authorization }); });
    return page;
  };
  const has = async (p, sel, text, ms = 6000) => { try { await p.waitForFunction(([s, t]) => [...document.querySelectorAll(s)].some((e) => !e.closest('[inert]') && e.textContent.includes(t)), [sel, text], { timeout: ms }); return true; } catch { return false; } };
  const posts = (p) => p.sent.filter((r) => r.method === 'POST');
  const spend = async (p, amount, title, category) => {
    await p.goto(B + '#/money'); await p.click('a.fab:has-text("Add spending")');
    await p.fill('input.amount-input', amount);
    await p.click(`.category-picker label:has-text("${category}")`);
    await p.fill('label:has-text("What for") input', title);
    await p.click('button:has-text("Save")');
    await p.waitForFunction(() => location.hash === '#/money');
  };
  const turnOn = async (p) => {
    await p.goto(B + '#/settings?open=money'); await p.click('button:has-text("Show the Money tab")');
    await p.waitForFunction(() => location.hash === '#/money');
  };

  const a = await mk();
  await a.goto(B);
  check(!(await a.textContent('nav.tabbar')).includes('Money'), 'no Money tab until it’s turned on');

  // A dinner for four, all paid by me: ¥12,000, ¥3,000 of it mine
  await a.goto(B + '#/new');
  await a.fill('input[placeholder="Okinawa trip"]', 'Dinner club');
  await a.fill('input[placeholder="Ana"]', 'Me');
  for (const [n, who] of [[2, 'Bob'], [3, 'Cho'], [4, 'Dai']]) await a.fill(`input[aria-label="Person ${n}"]`, who);
  await a.click('button:has-text("Create group")'); await a.waitForTimeout(400);
  await a.click('a.fab');
  await a.fill('input[placeholder="Izakaya dinner"]', 'Izakaya');
  await a.fill('input.amount-input', '12000');
  await a.click('button:has-text("Add expense")'); await a.waitForTimeout(500);

  await turnOn(a);
  check(await has(a, 'nav.tabbar', 'Money'), 'turning it on adds the tab');
  check(await has(a, '.hero-amount', '¥3,000'), 'a ¥12,000 dinner for four counts as ¥3,000');
  check(await has(a, '.card-row', 'your share of ¥12,000'), 'and says it’s a share of ¥12,000');
  check(await has(a, '.money-nudge', 'Used Money on another phone'), 'a fresh book offers to restore');

  await a.click('a:has-text("Set a monthly budget")');
  await a.fill('input.amount-input', '50000'); await a.click('button:has-text("Save")');
  check(await has(a, '.hero-amount', '¥47,000'), 'left to spend is budget minus my share');
  await spend(a, '2400', 'Secret ramen', 'Eating out');
  check(await has(a, '.hero-amount', '¥44,600'), 'private spending comes off too');
  check(await has(a, '.money-nudge', 'Not backed up yet'), 'it says there’s no backup');
  await a.screenshot({ path: SHOTS + '/money-1.png' });

  // Settling up isn't spending
  const gid = await a.evaluate(() => new Promise((r) => { const o = indexedDB.open('waroo'); o.onsuccess = () => { const q = o.result.transaction('groups').objectStore('groups').getAll(); q.onsuccess = () => { r(q.result[0].id); o.result.close(); }; }; }));
  await a.goto(B + `#/g/${gid}/pay`); await a.waitForTimeout(400);
  await a.selectOption('select >> nth=0', { index: 1 }); // Bob pays me
  await a.waitForTimeout(100);
  await a.selectOption('select >> nth=1', { index: 0 }).catch(() => {});
  await a.fill('input.amount-input', '3000'); await a.click('label:has-text("Cash")'); await a.click('button:has-text("Mark as paid")');
  await a.waitForTimeout(400);
  await a.goto(B + `#/g/${gid}/payments`);
  check(await has(a, '.card-row, .cards li', 'Cash'), 'a cash repayment is recorded');
  await a.goto(B + '#/money');
  check(await has(a, '.hero-amount', '¥44,600'), 'being paid back changes nothing in the budget');

  // Backup: the code, the check, then a first backup at once
  check(a.sent.length === 0, 'nothing is sent before backup is turned on');
  await a.goto(B + '#/money/backup'); await a.screenshot({ path: SHOTS + '/money-2-backup.png' });
  await a.click('button:has-text("Turn on daily backup")');
  const code = (await a.$$eval('.recovery-code span', (s) => s.map((x) => x.textContent))).join('-');
  check(/^([0-9A-Z]{4}-){6}[0-9A-Z]{4}$/.test(code), 'a 28-character recovery code is shown');
  await a.screenshot({ path: SHOTS + '/money-3-code.png' });
  await a.click('button:has-text("I’ve saved it")');
  await a.fill('label:has-text("Last 4") input', code.slice(-4) === 'AAAA' ? 'BBBB' : 'AAAA'); await a.click('button[type=submit], form button.primary');
  check(await has(a, '[role=alert]', 'doesn’t match') && a.sent.length === 0, 'a wrong ending doesn’t turn it on');
  await a.fill('label:has-text("Last 4") input', code.slice(-4).toLowerCase()); await a.click('form button.primary');
  check(await has(a, '[data-testid=waiting]', 'Everything is backed up'), 'the first backup goes at once');
  await a.screenshot({ path: SHOTS + '/money-4-status.png' });

  const all = JSON.stringify(a.sent);
  const plain = code.replaceAll('-', '');
  check(!/ramen|2400|eating|budget|50000/i.test(all) && !all.includes(code) && !all.includes(plain), 'nothing readable, and not the code, in what was sent');
  const data = JSON.parse(posts(a)[0].body).items[0].data;
  check(Buffer.from(data, 'base64url').length === 4096 + 28, 'the batch is padded to 4 KB');
  check(!Buffer.from(data, 'base64url').toString('latin1').includes('ramen'), 'and decoding it shows nothing');

  // Someone who learned the box's name can't open it
  const box = a.sent[0].url.split('?')[0], auth = a.sent[0].auth;
  const http = (method, headers = {}, body) => fetch(box, { method, headers, body }).then((r) => r.status);
  check(await http('GET') === 401 && await http('GET', { authorization: 'Bearer ' + 'A'.repeat(43) }) === 403, 'the box needs its token to read');
  check(await http('DELETE', { authorization: 'Bearer ' + 'A'.repeat(43) }) === 403 && await http('POST', { authorization: 'Bearer ' + 'A'.repeat(43) }, JSON.stringify({ items: [{ id: 'abcdefgh', data: 'AAAA' }] })) === 403, 'and to delete or add');

  // Once a day
  let n = posts(a).length;
  await spend(a, '700', 'Coffee', 'Eating out');
  await a.reload(); await a.waitForTimeout(800);
  check(posts(a).length === n, 'a change the same day waits');
  await a.goto(B + '#/money/backup');
  check(await has(a, '[data-testid=waiting]', '1 change is only on this phone'), 'and the screen says so');
  const setLast = (hours) => a.evaluate((h) => new Promise((r) => { const o = indexedDB.open('waroo-book'); o.onsuccess = () => { const s = o.result.transaction('meta', 'readwrite').objectStore('meta'); const g = s.get('backup'); g.onsuccess = () => { s.put({ ...g.result, last: new Date(Date.now() - h * 3600e3).toISOString() }, 'backup').onsuccess = () => { o.result.close(); r(); }; }; }; }), hours);
  await setLast(25);
  await a.goto(B + '#/money'); await a.reload();
  await a.waitForTimeout(1500);
  check(posts(a).length === n + 1, 'a day later, opening the app sends it');
  await setLast(25); await a.reload(); await a.waitForTimeout(1000);
  check(posts(a).length === n + 1, 'nothing new, nothing sent');

  // A server that's down, then back
  await a.context().route('**/relay/backups/**', (r) => r.abort());
  await spend(a, '300', 'Bus', 'Transport');
  await a.goto(B + '#/money/backup'); await a.click('button:has-text("Back up now")');
  check(await has(a, '[role=status]', 'Couldn’t reach Waroo'), 'a failed backup says so');
  check(await has(a, '[data-testid=waiting]', '1 change'), 'and keeps the change waiting');
  await setLast(100); await a.goto(B + '#/money'); await a.reload();
  check(await has(a, '.money-nudge', 'Your backup is behind'), 'after days without one, Money says it’s behind');
  await a.context().unroute('**/relay/backups/**');
  await a.goto(B + '#/money/backup'); await a.click('button:has-text("Back up now")');
  check(await has(a, '[data-testid=waiting]', 'Everything is backed up'), 'it catches up by hand');

  // The phone is lost: a wiped one, with only the code
  const b = await mk();
  await b.goto(B); await turnOn(b);
  await b.click('.money-nudge a:has-text("Restore")'); await b.click('button:has-text("Restore from a backup")');
  await b.screenshot({ path: SHOTS + '/money-5-restore.png' });
  await b.fill('textarea', code.slice(0, -1)); await b.click('form button.primary');
  check(await has(b, '[role=alert]', '28 letters and numbers'), 'an incomplete code is caught before asking the server');
  await b.fill('textarea', '0000-0000-0000-0000-0000-0000-0000'); await b.click('form button.primary');
  check(await has(b, '[role=alert]', 'typo'), 'so is a made-up one');
  await b.fill('textarea', ' ' + code.toLowerCase().replaceAll('-', ' ')); await b.click('form button.primary');
  check(await has(b, '.card-row', 'Secret ramen'), 'the code brings the spending back');
  const bookOf = (p) => p.evaluate(() => new Promise((r) => { const o = indexedDB.open('waroo-book'); o.onsuccess = () => { const q = o.result.transaction('ops').objectStore('ops').getAll(); q.onsuccess = () => { o.result.close(); r(q.result.map(({ pending, ...x }) => JSON.stringify(x)).sort()); }; }; }));
  const [ba, bb] = [await bookOf(a), await bookOf(b)];
  check(ba.length === 4 && JSON.stringify(ba) === JSON.stringify(bb), `all of it, exactly (${bb.length} changes)`);
  check(await has(b, '.hero-amount', '¥46,600'), 'the budget is back; group shares wait until the groups are');

  // The restored phone carries on, and the first can see it
  await spend(b, '1000', 'From phone B', 'Fun');
  await b.goto(B + '#/money/backup'); await b.click('button:has-text("Back up now")'); await has(b, '[data-testid=waiting]', 'Everything');
  await a.goto(B + '#/money/backup'); await a.click('button:has-text("Back up now")'); await has(a, '[role=status]', 'Backed up.');
  await a.goto(B + '#/money');
  check(await has(a, '.card-row', 'From phone B'), 'two phones with one code merge');

  // As a file
  await a.goto(B + '#/money/backup');
  const [dl] = await Promise.all([a.waitForEvent('download'), a.click('button:has-text("Save a file")')]);
  const path = await dl.path(); const text = fs.readFileSync(path, 'utf8');
  check(/^waroo-money-\d{4}-\d\d-\d\d\.json$/.test(dl.suggestedFilename()) && !/ramen/i.test(text), 'a file copy is locked too');

  // Delete the server's copy
  await a.click('button:has-text("Turn off and delete the backup")'); await a.click('button.danger-fill');
  check(await has(a, 'h2', 'Daily backup is off'), 'backup can be turned off');
  check(await http('GET', { authorization: auth }) === 404, 'and the server’s copy is gone');
  await a.goto(B + '#/money'); check(await has(a, '.card-row', 'Secret ramen'), 'what’s on the phone stays');

  const c = await mk();
  await c.goto(B); await turnOn(c); await c.goto(B + '#/money/backup');
  await c.click('button:has-text("Restore from a backup")'); await c.fill('textarea', code);
  await c.click('form button.primary');
  check(await has(c, '[role=alert]', 'no backup for this code'), 'a deleted backup can’t be restored');
  await c.setInputFiles('input[type=file]', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"a":1}') });
  await c.click('form button.primary');
  check(await has(c, '[role=alert]', 'isn’t a Waroo backup file'), 'some other file is refused');
  await c.setInputFiles('input[type=file]', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await c.click('form button.primary');
  check(await has(c, '.card-row', 'Secret ramen'), 'the file restores it');

  // Turned back on, everything goes to a new box
  await a.goto(B + '#/money/backup'); await a.click('button:has-text("Turn on daily backup")');
  await has(a, '[data-testid=waiting]', 'Everything');
  const d = await mk(); await d.goto(B); await turnOn(d); await d.goto(B + '#/money/backup');
  await d.click('button:has-text("Restore from a backup")'); await d.fill('textarea', code); await d.click('form button.primary');
  check(await has(d, '.card-row', 'Secret ramen') && await has(d, '.card-row', 'From phone B'), 'turning it on again backs up everything');

  // Editing and deleting
  await d.click('.card-row:has-text("Secret ramen")'); await d.fill('input.amount-input', '2000'); await d.click('button:has-text("Save")');
  check(await has(d, '.card-row', '¥2,000'), 'an entry can be changed');
  await d.click('.card-row:has-text("Secret ramen")'); await d.click('button:has-text("Delete this spending")'); await d.click('button.danger-fill');
  await d.waitForTimeout(400);
  check(!(await d.textContent('.pager-page:not([inert])')).includes('Secret ramen'), 'and deleted');

  // Japanese, a narrow phone, dark
  const j = await mk({ locale: 'ja-JP', viewport: { width: 320, height: 700 }, colorScheme: 'dark' });
  await j.goto(B); await j.evaluate(() => localStorage.setItem('waroo-money', '1'));
  const allowed = new Set(['Waroo', 'waroo', 'beta', 'JPY', 'BTC', 'USD', 'EUR', 'GBP', 'KRW', 'TWD', 'CNY', 'HKD', 'SGD', 'THB', 'AUD', 'CAD', 'CHF', 'NZD']);
  for (const path of ['money', 'money/add', 'money/budget', 'money/backup', 'settings?open=money']) {
    await j.goto(B + '#/' + path); await j.reload(); await j.waitForTimeout(500);
    const left = await j.evaluate(() => { const w = document.createTreeWalker(document.body, 4); let s = ''; while (w.nextNode()) if (!w.currentNode.parentElement.closest('[inert], script, style, svg')) s += ' ' + w.currentNode.textContent; return s; });
    const en = (left.match(/[A-Za-z]{3,}/g) || []).filter((x) => !allowed.has(x));
    check(en.length === 0, `Japanese ${path}: no English left ${en.join(',')}`);
    check(await j.evaluate(() => document.documentElement.scrollWidth <= innerWidth && ![...document.querySelectorAll('.tabbar a')].some((x) => x.scrollWidth > x.clientWidth)), `${path}: fits 320px`);
    await j.screenshot({ path: `${SHOTS}/money-ja-${path.replace(/\W/g, '-')}.png` });
  }
  const errors = [a, b, c, d, j].flatMap((p) => p.errors);
  check(errors.length === 0, `no page errors ${errors.join(' | ')}`);
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  await browser.close();
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
