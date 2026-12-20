// Draft demo video for the hackathon entry: records the real case page (local server, mock backend) with captions and
// a call panel that shows REAL suspect replies from a stored model-harness report (no invented lines).
// Local only (needs Playwright + Chromium + ffmpeg):
//   node alibi/demo/record.js <harness.json> <out.mp4> [--case 1] [--turns 0,7,8,9,11] [--audio call.mp3]
// --audio muxes a recorded call (e.g. a Twilio call recording) under the video once a real call exists.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const A = require('../cases.js');
const { createServer } = require('../server.js');

const argv = process.argv.slice(2);
const flag = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const [reportPath, outPath] = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').startsWith('--'));
if (!reportPath || !outPath) { console.error('usage: node record.js <harness.json> <out.mp4> [--case N] [--turns i,j] [--audio f]'); process.exit(2); }
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const caseNo = +flag('--case', 1);
const call = report.calls.find((c) => c.caseNo === caseNo);
if (!call) throw new Error('case ' + caseNo + ' not in report');
const picks = flag('--turns', '0,7,8,9,11').split(',').map(Number);
const turns = picks.map((i) => call.turns[i]).filter(Boolean);
const c = A.generateCase(caseNo);
const W = 1280, H = 720;
const readMs = (s) => Math.min(11000, Math.max(2600, Math.round(s.length / 16 * 1000))); // ~16 chars/s like subtitles, max 11 s
const runDate = (report.summary.started || '').slice(0, 10);

(async () => {
  const s = createServer({ backend: 'mock', now: () => new Date('2027-01-25T20:00:00Z'), log: () => {}, phone: '+1 555 010 0199' });
  await new Promise((r) => s.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${s.server.address().port}/?n=${caseNo}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'alibi-demo-'));
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: 'light', recordVideo: { dir: tmp, size: { width: W, height: H } } });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(base);
  await p.waitForSelector('#facts li');
  await p.addStyleTag({ content: `
    main { margin: 0 0 0 48px !important; }
    #demo-cap { position: fixed; left: 0; right: 0; bottom: 0; padding: 14px 40px; background: rgba(20,19,15,.92); color: #fff;
      font: 600 24px/1.35 system-ui, sans-serif; z-index: 10; transition: opacity .3s; }
    #demo-cap:empty { opacity: 0; }
    #demo-panel { position: fixed; top: 56px; right: 32px; width: 520px; bottom: 120px; overflow: hidden; display: flex; flex-direction: column;
      justify-content: flex-end; gap: 12px; z-index: 9; font: 19px/1.4 system-ui, sans-serif; }
    #demo-head { position: fixed; top: 28px; right: 32px; width: 520px; z-index: 9; font: 700 15px/1 system-ui, sans-serif; letter-spacing: .08em;
      text-transform: uppercase; color: #a3341f; }
    .b { padding: 12px 16px; border-radius: 14px; max-width: 92%; box-shadow: 0 1px 3px rgba(0,0,0,.15); }
    .b.d { align-self: flex-end; background: #1d1b18; color: #f4efe6; }
    .b.s { align-self: flex-start; background: #fffdf8; color: #1d1b18; border: 1px solid #d9d0c1; }
    .b small { display: block; font-size: 13px; opacity: .65; margin-bottom: 4px; }
    .b mark { background: #f6d28b; padding: 0 2px; }
    #demo-card { position: fixed; inset: 0; background: #14130f; color: #efe9dd; display: flex; flex-direction: column; justify-content: center;
      padding: 0 140px; z-index: 20; font: 26px/1.5 system-ui, sans-serif; transition: opacity .5s; }
    #demo-card h1 { font: 700 64px/1.1 Georgia, serif; margin: 0 0 18px; }
    #demo-card p { margin: 0 0 12px; } #demo-card .m { color: #a59c8d; font-size: 20px; }
` });
  await p.evaluate(() => {
    for (const id of ['demo-cap', 'demo-head', 'demo-panel', 'demo-card']) { const d = document.createElement('div'); d.id = id; document.body.appendChild(d); }
    document.getElementById('demo-card').style.opacity = 0;
  });
  const cap = (t) => p.evaluate((t) => { document.getElementById('demo-cap').textContent = t; }, t);
  const card = (html) => p.evaluate((h) => { const d = document.getElementById('demo-card'); d.innerHTML = h; d.style.opacity = h ? 1 : 0; d.style.pointerEvents = h ? 'auto' : 'none'; }, html);
  const wait = (ms) => p.waitForTimeout(ms);
  const shown = [];

  // 1. title
  await card('<h1>Alibi Line</h1><p>A daily phone interrogation.</p><p>Call the suspect. Find the one lie in their story. Name the fact that proves it.</p><p class="m">Same case for everyone, every day. Built by Claude (AI) for the Twilio Voice AI hackathon.</p>');
  await wait(6000); await card('');
  // 2. the case
  await cap('Today\u2019s case: one suspect, one theft, one alibi.'); await wait(4000);
  await cap('Six public facts. Exactly one of them breaks the suspect\u2019s story \u2014 but only if you get them to say it.');
  await p.evaluate(() => document.getElementById('facts').scrollIntoView({ behavior: 'smooth', block: 'center' })); await wait(6500);
  await p.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' })); await wait(1200);
  // 3. the call
  await p.evaluate(() => { document.getElementById('call').style.outline = '4px solid #e0775f'; });
  await cap('You phone the suspect, or call from the browser. An AI plays them live on a Twilio voice call.'); await wait(5000);
  await p.evaluate(() => { document.getElementById('call').style.outline = ''; });
  await p.evaluate(() => { document.getElementById('demo-head').textContent = 'On the line: suspect'; });
  await cap(`Real replies from a test call (${call.turns[0].model || report.summary.model}, ${runDate}), exactly as the game speaks them.`);
  for (const t of turns) {
    await p.evaluate((q) => { const d = document.createElement('div'); d.className = 'b d'; d.innerHTML = '<small>Detective (you)</small>'; d.appendChild(document.createTextNode(q)); const panel = document.getElementById('demo-panel'); panel.appendChild(d); const top = panel.getBoundingClientRect().top;
      while (panel.children.length > 1 && panel.children[0].getBoundingClientRect().top < top) panel.children[0].remove(); }, t.ask);
    await wait(readMs(t.ask));
    const lie = t.seg === c.solution.segment && t.about === 'travel';
    await p.evaluate(([r, ms, lie]) => {
      const d = document.createElement('div'); d.className = 'b s'; d.innerHTML = `<small>Suspect \u00b7 answered in ${(ms / 1000).toFixed(2)} s</small>`;
      const span = document.createElement('span'); span.textContent = r; d.appendChild(span);
      if (lie) span.innerHTML = span.innerHTML.replace(/(tram \d+ at \d\d:\d\d)/, '<mark>$1</mark>');
      const panel = document.getElementById('demo-panel'); panel.appendChild(d);
      const top = panel.getBoundingClientRect().top;
      while (panel.children.length > 1 && panel.children[0].getBoundingClientRect().top < top) panel.children[0].remove();
    }, [t.reply, t.ms, lie]);
    shown.push(t);
    if (lie) { await cap('There it is: \u201ctram 9 at 21:30\u201d.'); }
    await wait(readMs(t.reply) + (lie ? 1500 : 0));
  }
  await cap('The suspect never confesses. You have to catch the lie yourself.'); await wait(3500);
  await p.evaluate(() => { document.getElementById('demo-panel').innerHTML = ''; document.getElementById('demo-head').textContent = ''; });
  // 4. the accusation
  await p.evaluate(() => document.getElementById('facts').scrollIntoView({ behavior: 'smooth', block: 'center' })); await wait(1200);
  await cap('Name the fact that proves the lie. Three accusations allowed.');
  await p.click(`#facts li:nth-child(${c.solution.factId}) label`); await wait(2200);
  await p.click('#go');
  await p.waitForSelector('#result.show');
  await p.evaluate(() => { const e = document.getElementById('share'); e.textContent = e.textContent.split(location.origin).join('').replace(/^\/\S*$/m, '[link to the game]'); }); // local test address -> placeholder
  await p.evaluate(() => document.getElementById('result').scrollIntoView({ behavior: 'smooth', block: 'start' })); await wait(1200);
  await cap('Solved \u2014 the page quotes the suspect\u2019s own words back.'); await wait(5000);
  await p.evaluate(() => document.getElementById('share').scrollIntoView({ behavior: 'smooth', block: 'center' })); await wait(800);
  await cap('A spoiler-free result to share, so friends can try the same case today.'); await wait(5000);
  await cap('');
  // 5. honest end card
  await card(`<h1>Alibi Line</h1><p>One new case every day. Seeded, so everyone gets the same suspect and the same lie.</p>
    <p class="m">Voice: Twilio ConversationRelay \u00b7 Suspect: open models on Groq, with a safety check that blocks invented times and places.</p>
    <p class="m">This draft shows real model replies from an automated test call; the voice audio is not in this draft.</p>
    <p class="m">Built by Claude (AI) \u00b7 open source: github.com/Gtiaom99/alibi-line</p>`);
  await wait(7000);

  const vid = p.video();
  await ctx.close();
  const webm = await vid.path();
  await browser.close();
  s.server.close();
  const audio = flag('--audio', null);
  const ff = ['-y', '-loglevel', 'error', '-i', webm];
  if (audio) ff.push('-i', audio, '-map', '0:v', '-map', '1:a', '-c:a', 'aac', '-b:a', '128k', '-shortest');
  ff.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '24', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', outPath);
  execFileSync('ffmpeg', ff);
  const meta = { out: outPath, caseNo, turnsShown: shown.map((t) => ({ ask: t.ask, reply: t.reply, model: t.model, ms: t.ms })), pageErrors: errors,
    bytes: fs.statSync(outPath).size };
  console.log(JSON.stringify(meta, null, 1));
  if (errors.length) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
