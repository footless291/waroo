/**
 * Subscriptions between friends and repeating payments, against the same simulated
 * Lightning world as e2e/send.cjs. Nothing touches real money.
 */
const { chromium } = require('playwright');
const bolt11 = require('bolt11');
const crypto = require('crypto');
const B = process.env.WAROO_URL || 'http://127.0.0.1:8787/';
const SHOTS = require('path').join(__dirname, 'shots');
let failed = 0;
const check = (c, m) => { console.log(c ? 'ok  ' : 'FAIL', m); if (!c) failed++; };

// --- The simulated provider: pay.example.com ---
const nodeKey = crypto.randomBytes(32).toString('hex');
const metadata = JSON.stringify([['text/plain', 'Pay bob on example']]);
const invoices = new Map(); // hash -> { preimage, paid }
let lieAboutAmount = false;
let verifySupported = true;
function makeInvoice(msats) {
  const preimage = crypto.randomBytes(32);
  const hash = crypto.createHash('sha256').update(preimage).digest('hex');
  const enc = bolt11.encode({
    network: { bech32: 'bc', pubKeyHash: 0, scriptHash: 5, validWitnessVersions: [0] },
    millisatoshis: String(lieAboutAmount ? msats * 2 : msats),
    timestamp: Math.floor(Date.now() / 1000),
    tags: [
      { tagName: 'payment_hash', data: hash },
      { tagName: 'payment_secret', data: crypto.randomBytes(32).toString('hex') },
      { tagName: 'purpose_commit_hash', data: crypto.createHash('sha256').update(metadata).digest('hex') },
      { tagName: 'expire_time', data: 600 },
    ],
  });
  invoices.set(hash, { preimage: preimage.toString('hex'), paid: false });
  return { pr: bolt11.sign(enc, nodeKey).paymentRequest, hash };
}
const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
async function provider(route) {
  const url = new URL(route.request().url());
  if (url.pathname === '/.well-known/lnurlp/bob') {
    return route.fulfill({ headers: cors, body: JSON.stringify({ tag: 'payRequest', callback: 'https://pay.example.com/cb/bob', minSendable: 1000, maxSendable: 1e11, metadata }) });
  }
  if (url.pathname === '/cb/bob') {
    const { pr, hash } = makeInvoice(Number(url.searchParams.get('amount')));
    return route.fulfill({ headers: cors, body: JSON.stringify({ pr, routes: [], ...(verifySupported ? { verify: `https://pay.example.com/verify/${hash}` } : {}) }) });
  }
  if (url.pathname.startsWith('/verify/')) {
    const inv = invoices.get(url.pathname.split('/').pop());
    return route.fulfill({ headers: cors, body: JSON.stringify({ status: 'OK', settled: !!inv?.paid, preimage: inv?.paid ? inv.preimage : null, pr: '' }) });
  }
  return route.fulfill({ status: 404, headers: cors, body: '{}' });
}
const payHash = (pr) => bolt11.decode(pr).tags.find((t) => t.tagName === 'payment_hash').data;
let walletLies = false;
let failEnable = 0; // the next N times, the browser wallet refuses permission (nothing paid)
let failSend = 0; // the next N payments, the wallet errors without saying whether it paid

(async () => {
  const browser = await chromium.launch();
  const mk = async (name, { webln } = {}) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    // These tests start past the first-run guide (e2e/onboarding.cjs covers it).
    await ctx.addInitScript(() => { try { localStorage.setItem("waroo-onboarded", "1") } catch {} });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: B.slice(0, -1) });
    await ctx.route('https://pay.example.com/**', provider);
    // An address whose provider is down
    await ctx.route('https://broken.example.com/**', (route) => route.fulfill({ status: 500, headers: cors, body: '{}' }));
    // No ₿names here (an address that fails is also tried as one)
    await ctx.route('https://cloudflare-dns.com/**', (route) => route.fulfill({ headers: cors, body: JSON.stringify({ Status: 3 }) }));
    await ctx.route('**/relay/rate?*', (route) => route.fulfill({ headers: cors, body: JSON.stringify({ currency: 'JPY', price: '15000000.00', source: 'Test', at: new Date().toISOString() }) }));
    if (webln) {
      await ctx.exposeBinding('__testWalletEnable', () => {
        if (failEnable > 0) { failEnable--; throw new Error('denied'); }
      });
      await ctx.exposeBinding('__testWalletPay', (_src, pr) => {
        if (failSend > 0) { failSend--; throw new Error('connection lost'); }
        const inv = invoices.get(payHash(pr));
        if (!inv) throw new Error('unknown invoice');
        inv.paid = true;
        return walletLies ? 'ab'.repeat(32) : inv.preimage;
      });
      await ctx.addInitScript(() => {
        window.webln = {
          enable: async () => window.__testWalletEnable(),
          getInfo: async () => ({ node: { alias: 'Test Wallet' } }),
          sendPayment: async (pr) => ({ preimage: await window.__testWalletPay(pr) }),
        };
      });
    }
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
    page.name = name;
    return page;
  };
  const waitText = async (p, sel, needle, ms = 8000) => { try { await p.waitForFunction(([s, n]) => (document.querySelector(s)?.textContent || '').includes(n), [sel, needle], { timeout: ms }); return true; } catch { return false; } };
  const shot = (p, n) => p.screenshot({ path: `${process.env.SHOTS || '/tmp'}/btc-${n}.png` });

  const friends = async (ana, bob) => {
    await ana.goto(B + '#/friends/add');
    await ana.fill('input[autocomplete="given-name"]', 'Ana');
    await ana.click('button:has-text("Make a friend code")');
    await ana.waitForSelector('.friend-code[data-invite-link]');
    const link = await ana.getAttribute('.friend-code', 'data-invite-link');
    await bob.goto(link);
    await bob.fill('input[autocomplete="given-name"]', 'Bob');
    await bob.click('button:has-text("Add Ana as a friend")');
    await waitText(ana, 'header h1', 'Bob', 10000);
  };
  const ana = await mk('ana', { webln: true });
  const bob = await mk('bob');
  await friends(ana, bob);
  const friendPage = ana.url();

  // Bob's address, Ana's wallet
  await bob.goto(B + '#/settings?open=wallet');
  await bob.click('.pager.inline .pager-page:not([inert]) .setup-card:has-text("Add a different wallet") button:has-text("Add")');
  await bob.fill('input[placeholder="you@walletofsatoshi.com"]', 'bob@pay.example.com');
  await bob.click('.pager.inline .pager-page:not([inert]) .wallet-guide button:has-text("Add")');
  await waitText(bob, '.pager.inline .pager-page:not([inert]) .wallet-list', 'bob@pay.example.com');
  await ana.goto(B + '#/settings?open=wallet');
  await ana.click('.wallet .segmented label:has-text("Send")');
  await ana.click('.pager.inline .pager-page:not([inert]) .setup-card:has-text("Add a different wallet") button:has-text("Add")');
  await ana.click('button:has-text("Use my browser wallet")');
  await waitText(ana, '.pager.inline .pager-page:not([inert]) .wallet-list', 'Test Wallet');

  const payNow = async (p) => {
    await p.click('.bitcoin button:has-text("with bitcoin")');
    await waitText(p, '.quote', 'sats');
    await p.click('.bitcoin button:has-text("Pay with Test Wallet")');
    return waitText(p, '.bitcoin', 'Paid', 10000);
  };

  // Bob sets up a monthly subscription that Ana pays him
  await bob.goto(B + '#/friends'); await bob.click('a.card-row:has-text("Ana")');
  await bob.click('a:has-text("Set up a subscription Ana pays you")');
  await bob.fill('input[maxlength="200"]', 'Rent');
  await bob.fill('input.amount-input', '1000');
  await bob.click('button:has-text("Send to Ana")');
  check(await waitText(bob, '.friend-plans', 'Waiting for Ana to accept'), 'Bob offers Ana a monthly ¥1,000 subscription');
  check(await waitText(ana, '.banners', 'Bob set up a subscription: ¥1,000', 10000), 'Ana is told');

  await ana.goto(friendPage);
  check(await waitText(ana, '.friend-plans', 'You pay Bob ¥1,000'), 'and sees it on Bob’s page');
  await ana.screenshot({ path: SHOTS + '/sub-1-offer.png' });
  await ana.click('.friend-plans button:has-text("Accept")');
  check(await waitText(ana, '.friend-plans', 'Due:'), 'once accepted, the first month is due today');
  check(await waitText(bob, '.banners', 'Ana accepted your subscription', 10000), 'Bob hears it was accepted');

  await ana.goto(B + '#/friends');
  check(await waitText(ana, '.due-cards', '¥1,000 to Bob'), 'the Friends tab shows it’s due');
  await ana.screenshot({ path: SHOTS + '/sub-2-due.png' });
  await ana.click('.due-cards a:has-text("Pay")');
  check((await ana.inputValue('input.amount-input')) === '1,000', 'one tap opens the payment with the amount filled in');
  await ana.click('button:has-text("Next")');
  check(await payNow(ana), 'Ana pays this month');
  check(await waitText(bob, '.banners', 'Ana sent you ¥1,000', 10000), 'Bob is told');
  await ana.goto(friendPage);
  check(await waitText(ana, '.friend-plans', 'Next:'), 'and the plan moves to next month');
  check(await waitText(ana, '.hero', 'Nothing to split') || !(await waitText(ana, '.hero', 'owes', 1000)), 'a subscription payment leaves the balance alone');
  await bob.goto(B + '#/friends'); await bob.click('a.card-row:has-text("Ana")');
  check(await waitText(bob, '.friend-plans', 'Next:'), 'Bob sees it paid');

  // Ana's own repeating payment to someone who isn't a friend: a Lightning address
  await ana.goto(B + '#/repeating/new');
  await ana.selectOption('select:near(:text("To"))', { label: 'Someone else' });
  await ana.fill('input[placeholder="Podcast"]', 'Podcast');
  await ana.fill('input[placeholder="name@wallet.com"]', 'bob@pay.example.com');
  await ana.fill('input.amount-input', '200');
  await ana.click('button:has-text("Save")');
  check(await waitText(ana, '.cards', 'Podcast'), 'Ana adds a monthly ¥200 to a Lightning address');
  check(await waitText(ana, '.due-cards', '¥200 to Podcast'), 'due today');
  await ana.screenshot({ path: SHOTS + '/sub-3-repeating.png' });
  await ana.click('.due-cards .request-card:has-text("Podcast") a:has-text("Pay")');
  check(await payNow(ana), 'one tap, and it’s paid');
  await ana.goto(B + '#/repeating');
  check(await waitText(ana, '.cards', 'Next:') && !(await waitText(ana, '.due-cards', 'Podcast', 1000)), 'and it’s no longer due');

  // The relay accepts a wake-up schedule only for push services (the refusal logs a 400: expected)
  const errorsBefore = ana.errors.length;
  const status = await ana.evaluate(async () => (await fetch('/relay/wakes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'https://evil.example.com/x', times: [Date.now() + 60000] }) })).status);
  check(status === 400, 'the relay refuses wake-ups for a non-push address');
  ana.errors.splice(errorsBefore);
  const ok = await ana.evaluate(async () => (await fetch('/relay/wakes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'http://127.0.0.1:9911/push/abc', times: [Date.now() + 3600000] }) })).status);
  check(ok === 204 || ok === 200, `and accepts one for a push service (${ok})`);

  // Bob ends it
  await bob.click('.friend-plans button:has-text("End")');
  check(await waitText(ana, '.banners', 'Bob ended the subscription', 10000), 'Bob ends the subscription and Ana is told');

  for (const p of [ana, bob]) check(p.errors.length === 0, `${p.name}: no console errors ${p.errors.join(' | ').slice(0, 300)}`);
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  await browser.close();
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exit(1); });
