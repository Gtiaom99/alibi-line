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
  const browser = await chromium.launch();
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
  ok('no page errors', errors.length === 0, errors.join('; '));
  await browser.close(); s.server.close(); s.wss.close();
  console.log(`${pass} PASS, ${fail} FAIL`); process.exit(fail ? 1 : 0);
})();
