// Alibi Line — model fallback when Groq's free tier caps a model for the day (100 requests/day per model, 2026-12-19).
// A fake OpenAI-compatible API on localhost: model A answers 429 with a 1-day retry-after, B answers normally, then B is
// capped too. Checks the suspect switches to B, remembers A is capped, raises a 'busy' error when all are capped, and
// that the server then ends the call with the busy line, answers /voice with <Say>+<Hangup/> and refuses /token.
'use strict';
const http = require('http');
const S = require('./suspect.js');
const A = require('./cases.js');
const { createServer, createSession, BUSY_LINE } = require('./server.js');
let fails = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!cond) fails++; };

(async () => {
  const hits = []; let capB = false;
  const api = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      const j = JSON.parse(body); hits.push(j.model);
      if (j.model === 'model-a' || (j.model === 'model-b' && capB)) {
        res.writeHead(429, { 'retry-after': '86000', 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Rate limit reached for model on requests per day (RPD): Limit 100' } }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'I was at home, detective.' } }] }));
    });
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const endpoint = `http://127.0.0.1:${api.address().port}/v1/chat/completions`;
  const opts = { token: 'test', endpoint, models: ['model-a', 'model-b'] };

  // chain order
  ok('modelChain: wanted model first, then the other available chain models', JSON.stringify(S.modelChain(['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'whisper-large-v3'], 'openai/gpt-oss-20b')) === JSON.stringify(['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b']));
  ok('modelChain: retired wanted model is replaced, unavailable chain models skipped', JSON.stringify(S.modelChain(['openai/gpt-oss-120b'], 'llama-3.3-70b-versatile')) === JSON.stringify(['openai/gpt-oss-120b']));

  const ask = S.apiSuspect('groq', opts);
  const r1 = await ask([{ role: 'user', content: 'Where were you?' }]);
  ok('model A capped for the day -> B answers the same question', r1 === 'I was at home, detective.' && ask.model === 'model-b' && hits.join() === 'model-a,model-b', hits.join());
  ok('cap recorded once with its wait, no sleeping on a daily cap', ask.capEvents.length === 1 && ask.capEvents[0].model === 'model-a' && ask.waits === 0);
  hits.length = 0;
  const ask2 = S.apiSuspect('groq', opts); // a new call (new suspect) remembers A is capped
  await ask2([{ role: 'user', content: 'And then?' }]);
  ok('a later call skips the capped model (shared in the process)', hits.join() === 'model-b', hits.join());
  ok('not all capped yet', !S.allCapped(opts.models));

  capB = true; hits.length = 0;
  let err = null; try { await ask2([{ role: 'user', content: 'Again?' }]); } catch (e) { err = e; }
  ok('all models capped -> error marked busy', err && err.busy === true && /daily limit/.test(err.message), err && err.message.slice(0, 80));
  ok('allCapped true once every model is capped', S.allCapped(opts.models));
  err = null; hits.length = 0; try { await ask2([{ role: 'user', content: 'Hello?' }]); } catch (e) { err = e; }
  ok('while capped, no request is sent at all', err && err.busy && hits.length === 0, hits.join());

  // phone session: a busy error ends the call with the busy line
  const out = [];
  const sess = createSession({ backend: 'groq', caseNo: 3, send: (o) => out.push(o), suspectOpts: opts });
  await sess.onMessage(JSON.stringify({ type: 'setup', callSid: 'CA1', customParameters: { caseNo: '3' } }));
  await sess.onMessage(JSON.stringify({ type: 'prompt', voicePrompt: 'Where were you at eight?', last: true }));
  const texts = out.filter((o) => o.type === 'text').map((o) => o.token);
  ok('phone call: all models capped -> the suspect says the busy line and the call ends', texts.includes(BUSY_LINE) && out.some((o) => o.type === 'end' && /busy/.test(o.handoffData)), JSON.stringify(out).slice(0, 160));

  // HTTP: /voice says busy and hangs up; /token refuses
  const logs = [];
  const srv = createServer({ backend: 'groq', listModels: false, suspectOpts: opts, log: (o) => logs.push(o), sdkPath: __filename,
    webCall: { accountSid: 'AC' + '0'.repeat(32), keySid: 'SK' + '0'.repeat(32), keySecret: 'x', appSid: 'AP' + '0'.repeat(32) } });
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.server.address().port}`;
  const v = await fetch(base + '/voice', { method: 'POST', body: 'CallSid=CA1', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  const vx = await v.text();
  ok('/voice while busy: <Say> busy line + <Hangup/>, no ConversationRelay', vx.includes('<Say>' + BUSY_LINE + '</Say><Hangup/>') && !vx.includes('ConversationRelay'), vx.slice(0, 120));
  const t = await fetch(base + '/token');
  ok('/token while busy: 503 with a readable message', t.status === 503 && /busy/.test((await t.json()).error));
  ok('logs: no caller data, busy events logged', logs.some((l) => l.event === 'voice-busy') && !JSON.stringify(logs).includes('CA1'));
  // cap expires -> lines open again
  for (const m of opts.models) S.capped.set(m, Date.now() - 1);
  const t2 = await fetch(base + '/token');
  ok('cap over -> /token works again', t2.status === 200, String(t2.status));
  srv.server.close(); srv.wss.close(); api.close();

  // bad generations: qwen3 on Groq sometimes answers 400 tool_use_failed (no tools were sent); 5xx likewise
  const bad = []; let badMode = 'once';
  const api2 = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      const j = JSON.parse(body); bad.push(j.model);
      const fail = j.model === 'model-q' && (badMode === 'always' || bad.filter((m) => m === 'model-q').length === 1);
      if (fail || (badMode === 'all' )) {
        res.writeHead(badMode === 'all' && j.model === 'model-r' ? 503 : 400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Tool choice is none, but model called a tool', type: 'invalid_request_error', code: 'tool_use_failed', failed_generation: '{"name":"final"}' } }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'At the cafe.' } }] }));
    });
  });
  await new Promise((r) => api2.listen(0, '127.0.0.1', r));
  const opts2 = { token: 'test', endpoint: `http://127.0.0.1:${api2.address().port}/v1/chat/completions`, models: ['model-q', 'model-r'] };
  const askQ = S.apiSuspect('groq', opts2);
  const q1 = await askQ([{ role: 'user', content: 'Where?' }]);
  ok('tool_use_failed once -> same model asked again and answers', q1 === 'At the cafe.' && askQ.model === 'model-q' && bad.join() === 'model-q,model-q' && askQ.badGens.length === 1 && askQ.badGens[0].code === 'tool_use_failed', bad.join());
  badMode = 'always'; bad.length = 0;
  const q2 = await askQ([{ role: 'user', content: 'Then?' }]);
  ok('tool_use_failed twice -> next model answers, nothing marked capped', q2 === 'At the cafe.' && askQ.model === 'model-r' && bad.join() === 'model-q,model-q,model-r' && !S.isCapped('model-q'), bad.join());
  badMode = 'all'; bad.length = 0; err = null;
  try { await askQ([{ role: 'user', content: 'Again?' }]); } catch (e) { err = e; }
  ok('every model gives bad generations -> clear error, not busy, 4 requests', err && !err.busy && /no usable answer/.test(err.message) && bad.length === 4, (err && err.message.slice(0, 70)) + ' ' + bad.join());
  api2.close();

  // question checks inside a turn: the re-ask gets the hint; a second wrong alibi is replaced by the account's own place
  const A = require('./cases.js'); const c1 = A.generateCase(1);
  const turn = async (q, answers) => { const seen = []; const r = await S.answerTurn(c1, [{ role: 'system', content: '' }, { role: 'user', content: q }], async (m) => { seen.push(m); return answers[seen.length - 1]; }); return { ...r, seen }; };
  const wrong = 'No. I was at the Lantern Cinema.', take = 'Did you take the logbook?', idk = 'I do not remember.';
  let tr = await turn(take, [wrong, 'No. I was at Café Morello.']);
  ok('wrong alibi: hint names the time and the place, retry is used', tr.reply === 'No. I was at Café Morello.' && !tr.fallback && /19:45.*Café Morello/.test(tr.seen[1].at(-1).content), tr.seen[1].at(-1).content);
  tr = await turn(take, [wrong, wrong]);
  ok('wrong alibi twice: the account answers', tr.fallback && tr.reply === 'No, I did not. Around 19:45 I was at Café Morello.', tr.reply);
  tr = await turn('After home, where did you go?', [idk, 'I walked to the Suds laundromat.']);
  ok('false amnesia: one re-ask brings the account back', tr.reply === 'I walked to the Suds laundromat.' && tr.seen.length === 2);
  tr = await turn('After home, where did you go?', [idk, idk]);
  ok('amnesia twice: stays as said, no third request', tr.reply === idk && !tr.fallback && tr.seen.length === 2);
  tr = await turn('How did you get home?', [idk]);
  ok('honest amnesia: one request only', tr.reply === idk && tr.seen.length === 1);
  tr = await turn(take, ['I was at the Lantern Cinema with Zed at 03:33.', 'I took tram 7.']);
  ok('invention on the re-ask of a wrong alibi: the account answers', /Café Morello/.test(tr.reply) && tr.fallback, tr.reply);
  console.log(fails ? `${fails} FAILED` : 'ALL PASS');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed: ' + e.stack); process.exit(1); });
