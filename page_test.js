// Browser test of the case page (local only: needs Playwright + Chromium). node alibi/page_test.js [outdir]
'use strict';
const { chromium } = require('playwright');
const A = require('./cases.js');
const { createServer, todayCaseNo } = require('./server.js');
const OUT = process.argv[2] || require('os').tmpdir();
const NOW = new Date('2027-01-25T20:00:00Z');
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' :: ' + x)); };
(async () => {
  const s = createServer({ backend: 'mock', now: () => NOW, log: () => {}, phone: '+1 555 010 0199' });
  await new Promise((r) => s.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.server.address().port}/`;
  const c = A.generateCase(todayCaseNo(NOW));
  const sol = c.solution.factId, wrongId = sol === 1 ? 2 : 1;
  const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  const errors = [];
  for (const [name, vp] of [['phone', { width: 375, height: 812 }], ['desktop', { width: 1280, height: 900 }]]) {
    const ctx = await browser.newContext({ viewport: vp });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto(base);
    await p.waitForSelector('#facts li');
    ok(`${name}: 6 facts shown`, (await p.$$('#facts li')).length === 6);
    ok(`${name}: call link uses the number`, (await p.getAttribute('#call', 'href')) === 'tel:+15550100199');
    ok(`${name}: no horizontal scroll`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.screenshot({ path: `${OUT}/alibi-${name}-start.png`, fullPage: true });
    if (name === 'phone') {
      await p.click(`#facts li:nth-child(${wrongId}) label`); await p.click('#go');
      await p.waitForSelector(`#facts li:nth-child(${wrongId}).wrong`);
      ok('wrong guess crossed out, 2 left', (await p.textContent('#tries')).startsWith('2 of 3'));
      await p.click(`#facts li:nth-child(${sol}) label`); await p.click('#go');
      await p.waitForSelector('#result.show');
      const share = await p.textContent('#share');
      ok('share text: case no, try 2, no spoiler', share.includes(`#${c.caseNo}`) && share.includes('accusation 2 of 3') && !c.dossier.some((f) => share.includes(f.text.slice(0, 20))), share);
      ok('solution quote shown', (await p.textContent('#claim')).includes('From '));
      await p.screenshot({ path: `${OUT}/alibi-phone-solved.png`, fullPage: true });
      await p.reload(); await p.waitForSelector('#result.show');
      ok('state survives reload', (await p.textContent('#verdict')) === 'Got them.');
      // lose path in a fresh context
      const ctx2 = await browser.newContext({ viewport: vp }); const q = await ctx2.newPage();
      await q.goto(base); await q.waitForSelector('#facts li');
      for (const id of [1, 2, 3, 4, 5, 6].filter((i) => i !== sol).slice(0, 3)) { await q.click(`#facts li:nth-child(${id}) label`); await q.click('#go'); await q.waitForSelector(`#facts li:nth-child(${id}).wrong`); }
      await q.waitForSelector('#result.show');
      ok('3 wrong -> they got away + answer revealed', (await q.textContent('#verdict')) === 'They got away.' && (await q.$(`#facts li:nth-child(${sol}).right`)) !== null);
      await q.screenshot({ path: `${OUT}/alibi-phone-lost.png`, fullPage: true });
      await ctx2.close();
    }
    await ctx.close();
  }
  ok('browser-call button hidden when not configured', await (async () => { const x = await browser.newPage(); await x.goto(base); await x.waitForSelector('#facts li'); const h = await x.isHidden('#webcall'); await x.close(); return h; })());
  // ---- text mode, phone + desktop ----
  for (const [name, vp] of [['phone', { width: 375, height: 812 }], ['desktop', { width: 1280, height: 900 }]]) {
    const cx = await browser.newContext({ viewport: vp, colorScheme: name === 'phone' ? 'light' : 'dark' }); const t = await cx.newPage();
    t.on('pageerror', (e) => errors.push(e.message));
    await t.goto(base); await t.click('#textcall');
    await t.waitForSelector('#log p.s');
    ok(`${name}: chat opens with the greeting`, (await t.textContent('#log p.s')).includes(c.suspect.name));
    const qs = ['Tell me about your evening, from when you left home.', 'Which film did you see, and what time did it start?', '<b>Did you take it?</b>'];
    for (let i = 0; i < qs.length; i++) { await t.fill('#q', qs[i]); await t.press('#q', 'Enter'); await t.waitForFunction((n) => document.querySelectorAll('#log p.s').length === n, i + 2); }
    ok(`${name}: 3 questions, 3 answers, typed HTML shown as text`, (await t.$$('#log p.d')).length === 3 && (await t.$('#log b')) === null);
    ok(`${name}: chat has no horizontal scroll`, await t.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot({ path: `${OUT}/alibi-chat-${name}.png`, fullPage: true });
    await t.fill('#q', 'Goodbye'); await t.press('#q', 'Enter');
    await t.waitForFunction(() => /Interview over/.test(document.getElementById('chatstate').textContent));
    ok(`${name}: goodbye closes the chat, can start again`, (await t.isHidden('#ask')) && (await t.innerText('#textcall')).includes('new interview'));
    await cx.close();
  }
  {
    const s0 = createServer({ backend: 'mock', now: () => NOW, log: () => {}, textChatsPerDay: 1 });
    await new Promise((r) => s0.server.listen(0, '127.0.0.1', r));
    const x = await browser.newPage(); await x.goto(`http://127.0.0.1:${s0.server.address().port}/`);
    for (let i = 0; i < 2; i++) { await x.click('#textcall'); await x.waitForSelector('#log p.s'); await x.fill('#q', 'Which film did you see?'); await x.press('#q', 'Enter');
      if (!i) { await x.waitForFunction(() => document.querySelectorAll('#log p.s').length === 2); await x.fill('#q', 'bye'); await x.press('#q', 'Enter'); await x.waitForSelector('#textcall:not([hidden])'); } }
    await x.waitForFunction(() => /tomorrow/.test(document.getElementById('chatstate').textContent));
    ok('daily cap message shown on the page', true);
    await x.close(); s0.server.close(); s0.wss.close();
  }
  // ---- browser calling (fake Twilio Device: checks the page's call flow without a real call) ----
  const WEB = { accountSid: 'AC' + '0'.repeat(32), keySid: 'SK' + '1'.repeat(32), keySecret: 's', appSid: 'AP' + '2'.repeat(32) };
  const s2 = createServer({ backend: 'mock', now: () => NOW, log: () => {}, phone: '+1 555 010 0199', webCall: WEB, recordCode: 'correct-horse-9' });
  await new Promise((r) => s2.server.listen(0, '127.0.0.1', r));
  const base2 = `http://127.0.0.1:${s2.server.address().port}/`;
  const ctx3 = await browser.newContext({ viewport: { width: 375, height: 812 } });
  await ctx3.addInitScript(() => {
    window.__calls = [];
    class FakeCall { constructor() { this.h = {}; } on(e, f) { this.h[e] = f; } disconnect() { window.__calls.push('hangup'); this.h.disconnect && this.h.disconnect(); } }
    window.Twilio = { Device: class { constructor(token) { window.__calls.push('device:' + token.split('.').length); } on() {} async connect(o) { window.__calls.push('connect:' + o.params.caseNo + (o.params.rec ? '+rec=' + o.params.rec : '')); const c = new FakeCall(); window.__call = c; setTimeout(() => c.h.accept && c.h.accept(), 50); return c; } destroy() { window.__calls.push('destroy'); } } };
  });
  const w = await ctx3.newPage();
  w.on('pageerror', (e) => errors.push(e.message));
  await w.goto(base2); await w.waitForSelector('#facts li');
  ok('browser-call button shown when configured', await w.isVisible('#webcall'));
  await w.screenshot({ path: `${OUT}/alibi-webcall-idle.png`, fullPage: true });
  await w.click('#webcall');
  await w.waitForFunction(() => /On the line/.test(document.getElementById('callstate').textContent));
  ok('call connects with a 3-part token and today\'s case', (await w.evaluate(() => window.__calls.join())) === `device:3,connect:${c.caseNo}`, await w.evaluate(() => window.__calls.join()));
  ok('button turns into Hang up', (await w.innerText('#webcall')).trim() === 'Hang up', await w.innerText('#webcall'));
  await w.waitForTimeout(1100);
  await w.screenshot({ path: `${OUT}/alibi-webcall-live.png`, fullPage: true });
  await w.click('#webcall');
  await w.waitForFunction(() => /Call ended/.test(document.getElementById('callstate').textContent));
  ok('hang up -> idle again, device destroyed', (await w.evaluate(() => window.__calls.join())).endsWith('hangup,destroy') && (await w.textContent('#webcall')).includes('from your browser'));
  ok('normal page: promises no recordings, no recording notice', await (async () => { const b = await w.innerText('body'); return /keeps no recordings/.test(b) && !/RECORDING|private recording|are recorded/.test(b); })());
  await w.goto(base2 + '?rec=correct-horse-9'); await w.waitForSelector('#facts li');
  ok('recording link says so before the call', /is recorded, both voices/.test(await w.innerText('#callstate')) && !/keeps no recordings/.test(await w.innerText('body')));
  await w.screenshot({ path: `${OUT}/alibi-rec-idle.png`, fullPage: true });
  await w.click('#webcall'); await w.waitForFunction(() => /^RECORDING\. On the line 0:0[1-9]/.test(document.getElementById('callstate').textContent));
  ok('recording link passes the code to the call', (await w.evaluate(() => window.__calls.join())) === `device:3,connect:${c.caseNo}+rec=correct-horse-9`);
  await w.screenshot({ path: `${OUT}/alibi-rec-live.png`, fullPage: true });
  await w.goto(base2 + '?rec=wrong'); await w.waitForSelector('#facts li'); await w.click('#webcall');
  await w.waitForFunction(() => /not switched on/.test(document.getElementById('callstate').textContent));
  ok('wrong code: no call made', (await w.evaluate(() => window.__calls.length)) === 0);
  // the same page with the REAL Twilio SDK: it must load from /sdk and fail gracefully on our fake token
  const ctx4 = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const r = await ctx4.newPage();
  const consoleErr = [];
  r.on('pageerror', (e) => consoleErr.push(e.message));
  await r.goto(base2); await r.waitForSelector('#facts li');
  await r.click('#webcall');
  await r.waitForFunction(() => window.Twilio && window.Twilio.Device, null, { timeout: 15000 });
  ok('real Voice SDK loads from /sdk/twilio.min.js', true);
  await r.waitForFunction(() => /dropped|Could not|Allow|busy|did not/.test(document.getElementById('callstate').textContent), null, { timeout: 30000 }).catch(() => {});
  const msg = await r.textContent('#callstate');
  console.log('INFO real-SDK state: ' + msg);
  ok('fake token -> readable error, button usable again', /dropped|Could not|Allow|busy|did not/.test(msg) && !(await r.isDisabled('#webcall')), msg);
  console.log('INFO real-SDK page errors: ' + (consoleErr.join(' | ') || 'none'));
  await ctx3.close(); await ctx4.close(); s2.server.close(); s2.wss.close();
  ok('no page errors', errors.length === 0, errors.join('; '));
  await browser.close(); s.server.close(); s.wss.close();
  console.log(`${pass} PASS, ${fail} FAIL`); process.exit(fail ? 1 : 0);
})();
