// Offline test of the phone server: real HTTP + real websocket (Node's built-in WebSocket client), mock suspect.
//   node alibi/server_test.js
'use strict';
const assert = require('assert');
const A = require('./cases.js');
const S = require('./suspect.js');
const { createServer, twilioSignature, todayCaseNo } = require('./server.js');
const { detectiveScript, lieCue } = require('./harness.js');

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('PASS ' + name); } else { fail++; console.log('FAIL ' + name + (extra ? ' :: ' + extra : '')); } };
const NOW = new Date('2027-01-25T20:00:00Z');
const TODAY = todayCaseNo(NOW);

function start(opts = {}) {
  const logs = [];
  const s = createServer({ backend: 'mock', now: () => NOW, log: (o) => logs.push(o), ...opts });
  return new Promise((r) => s.server.listen(0, '127.0.0.1', () => r({ ...s, port: s.server.address().port, logs })));
}

// A fake ConversationRelay: opens the socket, sends setup, then each question as a final prompt; collects text replies.
function relay(port, path = '/relay', headers) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, headers ? { headers } : undefined);
  const inbox = [];
  let waiter = null;
  ws.onmessage = (e) => { inbox.push(JSON.parse(e.data)); if (waiter) { const w = waiter; waiter = null; w(); } };
  const next = async (ms = 5000) => {
    const t0 = Date.now();
    while (!inbox.length) {
      if (Date.now() - t0 > ms) throw new Error('timeout waiting for a message');
      await new Promise((r) => { waiter = r; setTimeout(r, 50); });
    }
    return inbox.shift();
  };
  const opened = new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const closed = new Promise((r) => { ws.onclose = r; });
  return { ws, inbox, next, opened, closed, send: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)) };
}

async function main() {
  const S1 = await start();
  const base = `http://127.0.0.1:${S1.port}`;

  // ---- HTTP ----
  ok('health', (await (await fetch(base + '/health')).text()) === 'ok');
  const dossier = await (await fetch(base + '/case')).json();
  ok('case = today\'s case number', dossier.caseNo === TODAY, String(dossier.caseNo));
  ok('public dossier has 6 facts and no answer', dossier.facts.length === 6 && !JSON.stringify(dossier).includes('solution') && !JSON.stringify(dossier).includes('timeline'));
  const future = await (await fetch(base + '/case?n=' + (TODAY + 5))).json();
  ok('no future cases', future.caseNo === TODAY, String(future.caseNo));
  const old = await (await fetch(base + '/case?n=3')).json();
  ok('past case by number', old.caseNo === 3);
  const tw = await new Promise((resolve, reject) => { // fetch() cannot set Host; Twilio reaches us through a public host
    const rq = require('http').request({ host: '127.0.0.1', port: S1.port, path: '/voice', method: 'POST', headers: { Host: 'alibi.example.org', 'Content-Type': 'application/x-www-form-urlencoded' } }, (rs) => { let b = ''; rs.on('data', (d) => (b += d)); rs.on('end', () => resolve(b)); });
    rq.on('error', reject); rq.end('CallSid=CA123&From=%2B390000');
  });
  ok('TwiML connects to wss relay on the public host', /<Connect>\s*<ConversationRelay url="wss:\/\/alibi\.example\.org\/relay"/.test(tw), tw);
  ok('TwiML greeting names the suspect and case', tw.includes(A.generateCase(TODAY).suspect.name) && tw.includes(`case ${TODAY}`));
  ok('TwiML passes caseNo parameter', tw.includes(`<Parameter name="caseNo" value="${TODAY}"/>`));
  ok('TwiML is well-formed-ish (no raw apostrophes in attributes)', !/welcomeGreeting="[^"]*'/.test(tw));
  const page = await fetch(base + '/');
  ok('GET / serves the case page', page.status === 200 && /text\/html/.test(page.headers.get('content-type')) && (await page.text()).includes('Alibi Line'));
  const sol = A.generateCase(TODAY).solution.factId;
  const post = (o) => fetch(base + '/guess', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof o === 'string' ? o : JSON.stringify(o) });
  const right = await (await post({ caseNo: TODAY, factId: sol })).json();
  ok('right guess -> correct + solution quote', right.correct === true && right.factId === sol && /^From /.test(right.claim) && right.fact.length > 10, JSON.stringify(right));
  const wrong = await (await post({ caseNo: TODAY, factId: sol === 1 ? 2 : 1 })).json();
  ok('wrong guess -> not correct, no answer leaked', wrong.correct === false && !('factId' in wrong) && !('claim' in wrong), JSON.stringify(wrong));
  const rev = await (await post({ caseNo: TODAY, factId: sol === 1 ? 2 : 1, reveal: true })).json();
  ok('reveal after the last wrong guess -> solution', rev.correct === false && rev.factId === sol);
  ok('guess on a future case -> 400', (await post({ caseNo: TODAY + 1, factId: 1 })).status === 400);
  ok('broken guess body -> 400', (await post('{oops')).status === 400);
  const cj = await (await fetch(base + '/case')).json();
  ok('/case carries today and phone fields', cj.today === TODAY && 'phone' in cj);
  ok('404 on unknown path', (await fetch(base + '/nope')).status === 404);

  // ---- a whole interrogation over the websocket ----
  const c = A.generateCase(TODAY);
  const R = relay(S1.port);
  await R.opened;
  R.send({ type: 'setup', sessionId: 'VX1', callSid: 'CA0001', from: '+390000000', to: '+1555', customParameters: { caseNo: String(TODAY) } });
  const script = detectiveScript(c);
  const cue = lieCue(c);
  let lieHeard = false, replies = [];
  for (const step of script) {
    R.send({ type: 'prompt', voicePrompt: step.ask, lang: 'en-US', last: true });
    const m = await R.next();
    if (m.type !== 'text') { ok('reply is a text message', false, JSON.stringify(m)); break; }
    replies.push(m.token);
    const low = m.token.toLowerCase();
    if (step.seg === c.solution.segment && cue.about.includes(step.about) && (cue.any.some((w) => low.includes(w)) || (cue.time != null && A.timesIn(m.token).some((t) => Math.abs(t - cue.time) <= 5)))) lieHeard = true;
  }
  ok('every question answered with last:true text', replies.length === script.length);
  ok('the planted lie is said on the phone', lieHeard);
  ok('no reply invents anything (guard clean on every spoken line)', replies.every((r) => A.guardReply(c, r).ok), replies.filter((r) => !A.guardReply(c, r).ok).join(' | '));
  const sess = [...S1.sessions][0];
  ok('mock inventions were caught and re-asked', sess.stats.guardFlagged >= 1 && sess.stats.fallbacks === 0, JSON.stringify(sess.stats));
  ok('history = system + greeting + Q/A pairs', sess.messages.length === 2 + 2 * script.length);

  // partial prompt ignored, bad JSON ignored, interrupt trims the history
  R.send({ type: 'prompt', voicePrompt: 'Where did', last: false });
  R.send('{not json');
  R.send({ type: 'prompt', voicePrompt: 'Tell me about your evening, from when you left home.', last: true });
  const m2 = await R.next();
  ok('partial prompt and bad JSON ignored, next question answered', m2.type === 'text' && /I went to/.test(m2.token) && R.inbox.length === 0, JSON.stringify(m2));
  R.send({ type: 'interrupt', utteranceUntilInterrupt: 'I went to', durationUntilInterruptMs: 800 });
  await new Promise((r) => setTimeout(r, 100));
  ok('interrupt keeps only the words actually spoken', sess.messages[sess.messages.length - 1].content === 'I went to —', sess.messages[sess.messages.length - 1].content);
  ok('caller number not in any log line', !JSON.stringify(S1.logs).includes('390000000'));

  // goodbye ends the call
  R.send({ type: 'prompt', voicePrompt: 'Okay, goodbye.', last: true });
  const bye = await R.next(); const endMsg = await R.next();
  ok('goodbye: closing line then end', bye.type === 'text' && endMsg.type === 'end' && JSON.parse(endMsg.handoffData).reason === 'goodbye', JSON.stringify([bye, endMsg]));
  await Promise.race([R.closed, new Promise((r) => setTimeout(r, 4000))]);
  ok('server closes the socket after end', R.ws.readyState === 3);

  // ---- question limit ----
  const S2 = await start({ suspectOpts: { inventEvery: 0 } });
  const R2 = relay(S2.port); await R2.opened;
  R2.send({ type: 'setup', callSid: 'CA2', customParameters: {} });
  for (let i = 0; i < 20; i++) { R2.send({ type: 'prompt', voicePrompt: 'Which film did you see, and what time did it start?', last: true }); await R2.next(); }
  R2.send({ type: 'prompt', voicePrompt: 'Which film did you see?', last: true });
  const lim1 = await R2.next(), lim2 = await R2.next();
  ok('after 20 questions the suspect ends the call', lim1.type === 'text' && /lawyer/.test(lim1.token) && lim2.type === 'end' && JSON.parse(lim2.handoffData).reason === 'limit');
  ok('setup without caseNo -> today\'s case', [...S2.sessions][0] ? [...S2.sessions][0].case.caseNo === TODAY : true);

  // ---- future / stale caseNo in setup falls back to today ----
  for (const bad of [String(TODAY + 1), '1', 'abc']) {
    const R3 = relay(S2.port); await R3.opened;
    R3.send({ type: 'setup', customParameters: { caseNo: bad } });
    R3.send({ type: 'prompt', voicePrompt: 'Tell me about your evening, from when you left home.', last: true });
    const r = await R3.next();
    const want = A.generateCase(TODAY).timeline.map((x) => x.place).join(', then ');
    ok(`setup caseNo=${bad} -> today's case`, r.token.includes(want), r.token);
    R3.ws.close();
  }
  // yesterday's case is kept (call across midnight)
  {
    const R4 = relay(S2.port); await R4.opened;
    R4.send({ type: 'setup', customParameters: { caseNo: String(TODAY - 1) } });
    R4.send({ type: 'prompt', voicePrompt: 'Tell me about your evening, from when you left home.', last: true });
    const r = await R4.next();
    ok('call that crosses midnight keeps yesterday\'s case', r.token.includes(A.generateCase(TODAY - 1).timeline.map((x) => x.place).join(', then ')));
    R4.ws.close();
  }

  // ---- signature check ----
  const S6 = await start({ authToken: 'test-token-123', publicHost: 'alibi.example.org' });
  const params = { CallSid: 'CA9', From: '+10000000000', To: '+15550000000' };
  const body = new URLSearchParams(params).toString();
  const sig = twilioSignature('test-token-123', 'https://alibi.example.org/voice', params);
  const good = await fetch(`http://127.0.0.1:${S6.port}/voice`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sig }, body });
  ok('valid Twilio signature accepted', good.status === 200 && (await good.text()).includes('ConversationRelay'));
  const bad = await fetch(`http://127.0.0.1:${S6.port}/voice`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sig.replace(/.$/, (x) => (x === 'A' ? 'B' : 'A')) }, body });
  ok('wrong signature rejected 403', bad.status === 403);
  const none = await fetch(`http://127.0.0.1:${S6.port}/voice`, { method: 'POST', body });
  ok('missing signature rejected 403', none.status === 403);
  // Render: no PUBLIC_HOST, RENDER_EXTERNAL_HOSTNAME set by the host -> relay URL and signature use it
  process.env.RENDER_EXTERNAL_HOSTNAME = 'alibi-line.onrender.com';
  const S7 = await start({ authToken: 'test-token-123' });
  delete process.env.RENDER_EXTERNAL_HOSTNAME;
  const sig7 = twilioSignature('test-token-123', 'https://alibi-line.onrender.com/voice', params);
  const r7 = await fetch(`http://127.0.0.1:${S7.port}/voice`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sig7 }, body });
  ok('Render hostname used for signature + wss relay URL', r7.status === 200 && (await r7.text()).includes('url="wss://alibi-line.onrender.com/relay"'));
  // Known vector from Twilio's security docs example (url + sorted params), computed independently with the same formula
  const crypto = require('crypto');
  const v = crypto.createHmac('sha1', '12345').update('https://mycompany.com/myapp.php?foo=1&bar=2' + 'CallSid' + 'CA1234567890ABCDE' + 'Caller' + '+12349013030' + 'Digits' + '1234' + 'From' + '+12349013030' + 'To' + '+18005551212').digest('base64');
  ok('signature formula matches Twilio docs example value', twilioSignature('12345', 'https://mycompany.com/myapp.php?foo=1&bar=2', { Digits: '1234', To: '+18005551212', From: '+12349013030', Caller: '+12349013030', CallSid: 'CA1234567890ABCDE' }) === v && v === '0/KCTR6DLpKmkAf8muzZqo1nDgQ=', v);

  // ---- browser calling: /case flag, SDK file, /token (JWT + limits) ----
  const { voiceToken } = require('./server.js');
  const off = await (await fetch(`http://127.0.0.1:${S1.port}/case`)).json();
  ok('browser calling off without TWILIO_* config', off.webCall === false);
  ok('/token 404 when off', (await fetch(`http://127.0.0.1:${S1.port}/token`)).status === 404);
  const WEB = { accountSid: 'AC' + '0'.repeat(32), keySid: 'SK' + '1'.repeat(32), keySecret: 'secret-xyz', appSid: 'AP' + '2'.repeat(32) };
  const S8 = await start({ webCall: WEB, webCallsPerDay: 4 });
  const on = await (await fetch(`http://127.0.0.1:${S8.port}/case`)).json();
  ok('/case says webCall when configured', on.webCall === true);
  const sdk = await fetch(`http://127.0.0.1:${S8.port}/sdk/twilio.min.js`);
  const sdkText = await sdk.text();
  ok('Voice SDK served locally', sdk.status === 200 && /javascript/.test(sdk.headers.get('content-type')) && sdkText.includes('Twilio.Device'), sdk.status);
  const tr = await fetch(`http://127.0.0.1:${S8.port}/token`);
  const tj = await tr.json();
  const [h64, b64, jsig] = tj.token.split('.');
  const head = JSON.parse(Buffer.from(h64, 'base64url')), claims = JSON.parse(Buffer.from(b64, 'base64url'));
  const want = crypto.createHmac('sha256', WEB.keySecret).update(h64 + '.' + b64).digest('base64url');
  ok('token: HS256 signature with the API key secret', tr.status === 200 && jsig === want && head.alg === 'HS256' && head.cty === 'twilio-fpa;v=1');
  ok('token: iss=API key, sub=account, outgoing app, identity, 10 min', claims.iss === WEB.keySid && claims.sub === WEB.accountSid &&
    claims.grants.voice.outgoing.application_sid === WEB.appSid && claims.grants.identity === tj.identity && /^detective-[0-9a-f]{8}$/.test(tj.identity) &&
    claims.exp - claims.iat === 600 && claims.jti.startsWith(WEB.keySid + '-') && tj.caseNo === TODAY, JSON.stringify(claims));
  ok('token: no secret or auth token inside', !Buffer.from(b64, 'base64url').toString().includes('secret-xyz'));
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await fetch(`http://127.0.0.1:${S8.port}/token`)).status);
  ok('same IP: 3 tokens per 10 min, 4th refused 429', codes.join() === '200,200,429', codes.join());
  const other = [];
  for (const ip of ['9.9.9.1', '9.9.9.2', '9.9.9.3']) other.push((await fetch(`http://127.0.0.1:${S8.port}/token`, { headers: { 'X-Forwarded-For': ip + ', 10.0.0.1' } })).status);
  ok('daily cap for everyone (4): 4th token of the day refused', other.join() === '200,429,429', other.join());
  const capMsg = await (await fetch(`http://127.0.0.1:${S8.port}/token`, { headers: { 'X-Forwarded-For': '9.9.9.9' } })).json();
  ok('cap message readable', /enough calls/.test(capMsg.error), JSON.stringify(capMsg));
  ok('token logs carry no IP or identity', !JSON.stringify(S8.logs).includes('9.9.9') && !JSON.stringify(S8.logs).includes('detective-'));
  const S9 = await start({ webCall: WEB, sdkPath: null });
  ok('no SDK installed -> browser calling off', (await (await fetch(`http://127.0.0.1:${S9.port}/case`)).json()).webCall === false);
  const t2 = voiceToken({ ...WEB, identity: 'x', now: Date.UTC(2027, 0, 25) });
  ok('voiceToken deterministic for a fixed time', t2 === voiceToken({ ...WEB, identity: 'x', now: Date.UTC(2027, 0, 25) }));
  // ---- recording: only with the private code ----
  {
    const CODE = 'correct-horse-9';
    const SR = await start({ webCall: WEB, webCallsPerDay: 2, recordCode: CODE });
    const voice = async (port, extra) => (await fetch(`http://127.0.0.1:${port}/voice`, { method: 'POST', body: new URLSearchParams({ CallSid: 'CA1', ...extra }) })).text();
    const tok = async (port, q) => { const r = await fetch(`http://127.0.0.1:${port}/token${q}`); return { status: r.status, ...(await r.json()) }; };
    const yes = await voice(SR.port, { rec: CODE });
    ok('right code -> untrimmed dual recording starts before <Connect>', yes.includes('<Recording channels="dual" trim="do-not-trim"/>') && yes.indexOf('</Start>') < yes.indexOf('<Connect>') && yes.indexOf('<Start>') > 0, yes);
    ok('apart from <Start> the TwiML is the normal one', yes.replace(/  <Start>[\s\S]*<\/Start>\n/, '') === await voice(SR.port, {}));
    ok('no code or wrong code -> never recorded', !/Recording/.test(await voice(SR.port, {}) + await voice(SR.port, { rec: 'correct-horse-8' }) + await voice(SR.port, { rec: '' })));
    const w = await tok(SR.port, '?rec=nope'), e = await tok(SR.port, '?rec=');
    ok('/token: wrong or empty code refused, no call spent', w.status === 403 && e.status === 403 && !w.token && /not switched on/.test(w.error));
    const g = await tok(SR.port, '?rec=' + CODE), n = await tok(SR.port, '');
    ok('/token: record flag only with the code (2 calls allowed, both left)', g.status === 200 && g.record === true && n.status === 200 && n.record === false);
    ok('code never logged', !JSON.stringify(SR.logs).includes(CODE));
    const SO = await start({ webCall: WEB, recordCode: '' }), SH = await start({ webCall: WEB, recordCode: 'short' });
    ok('unset or short code -> recording impossible', !/Recording/.test(await voice(SO.port, { rec: '' }) + await voice(SH.port, { rec: 'short' })) && (await tok(SH.port, '?rec=short')).status === 403);
    for (const s of [SR, SO, SH]) { s.server.close(); s.wss.close(); }
  }
  S8.server.close(); S8.wss.close(); S9.server.close(); S9.wss.close();

  // ---- text mode (/chat) ----
  {
    const S10 = await start({ textChatsPerDay: 5, suspectOpts: { inventEvery: 0, delayMs: 60 } });
    const chat = async (ip) => { const r = relay(S10.port, '/chat', { 'X-Forwarded-For': ip }); await r.opened; r.hello = await r.next(); return r; };
    const ask = (r, text) => r.send({ type: 'ask', text });
    ok('/case says textChat', (await (await fetch(`http://127.0.0.1:${S10.port}/case`)).json()).textChat === true);
    const a = await chat('8.8.8.1');
    ok('chat opens with the greeting', a.hello.type === 'text' && a.hello.caseNo === TODAY && a.hello.token.includes(c.suspect.name));
    a.send('{bad'); a.send({ type: 'ask', text: '   ' }); a.send({ type: 'prompt', voicePrompt: 'x' }); a.send('null');
    let heard = false, clean = true;
    for (const step of script) {
      ask(a, step.ask); const m = await a.next(); const low = m.token.toLowerCase();
      clean = clean && m.type === 'text' && A.guardReply(c, m.token).ok;
      if (step.seg === c.solution.segment && cue.about.includes(step.about) && (cue.any.some((w) => low.includes(w)) || (cue.time != null && A.timesIn(m.token).some((t) => Math.abs(t - cue.time) <= 5)))) heard = true;
    }
    ok('chat: whole interrogation answered, lie said, nothing invented', heard && clean && a.inbox.length === 0);
    ask(a, 'Which film did you see, and what time did it start?'); ask(a, 'Tell me about your evening, from when you left home.');
    const one = await a.next(); await new Promise((r) => setTimeout(r, 200));
    ok('chat: a second question while answering is ignored', one.type === 'text' && a.inbox.length === 0);
    ask(a, 'Goodbye'); const g1 = await a.next(), g2 = await a.next();
    await Promise.race([a.closed, new Promise((r) => setTimeout(r, 2000))]);
    ok('chat: goodbye ends and closes', /Good night/.test(g1.token) && g2.type === 'end' && a.ws.readyState === 3);
    const idle = []; for (let i = 0; i < 4; i++) idle.push(await chat('8.8.8.2'));
    idle.forEach((r) => r.ws.close());
    const first = async (ip) => { const r = await chat(ip); ask(r, 'Which film did you see, and what time did it start?'); const m = await r.next(); r.ws.close(); return m; };
    const t = []; for (let i = 0; i < 4; i++) t.push((await first('8.8.8.2')).type);
    ok('chat: opening without asking is not counted; 4th from one IP refused', t.join() === 'text,text,text,refused', t.join());
    const d1 = await first('8.8.8.3'), d2 = await first('8.8.8.4');
    ok('chat: daily cap for everyone (5)', d1.type === 'text' && d2.type === 'refused' && /tomorrow/.test(d2.error), JSON.stringify([d1, d2]));
    ok('chat: no IP and no question text in the logs', !/8\.8\.8|Which film/.test(JSON.stringify(S10.logs)));
    await new Promise((r) => setTimeout(r, 100));
    ok('chat: closed chats are released', S10.sessions.size === 0, String(S10.sessions.size));
    S10.server.close(); S10.wss.close();
    const S11 = await start({ textChatsPerDay: 0 });
    const r = relay(S11.port, '/chat'); const refusedWs = await r.opened.then(() => false, () => true);
    ok('chat off when the cap is 0', refusedWs && (await (await fetch(`http://127.0.0.1:${S11.port}/case`)).json()).textChat === false);
    S11.server.close(); S11.wss.close();
  }

  // ---- model error path, via createSession directly ----
  const { createSession } = require('./server.js');
  const out = [];
  let calls = 0;
  const orig = S.makeSuspect;
  S.makeSuspect = (b, cc) => async () => { calls++; if (calls === 1) throw new Error('boom'); return orig('mock', cc, { inventEvery: 0 })([{ role: 'user', content: 'Which film did you see, and what time did it start?' }]); };
  const sx = createSession({ backend: 'mock', caseNo: 5, send: (o) => out.push(o) });
  S.makeSuspect = orig;
  await sx.onMessage(JSON.stringify({ type: 'prompt', voicePrompt: 'Which film?', last: true }));
  await sx.onMessage(JSON.stringify({ type: 'prompt', voicePrompt: 'Which film?', last: true }));
  ok('model error -> "line is bad" line, next turn works', out[0] && /line is bad/.test(out[0].token) && out[1] && out[1].type === 'text' && !/line is bad/.test(out[1].token) && sx.stats.errors === 1, JSON.stringify(out));

  // ---- a slow model answer that was overtaken by a newer question is dropped ----
  const out2 = [];
  const sy = createSession({ backend: 'mock', caseNo: 6, send: (o) => out2.push(o), suspectOpts: { inventEvery: 0, delayMs: 150 } });
  const p1 = sy.onMessage(JSON.stringify({ type: 'prompt', voicePrompt: 'Tell me about your evening, from when you left home.', last: true }));
  await new Promise((r) => setTimeout(r, 30));
  const p2 = sy.onMessage(JSON.stringify({ type: 'prompt', voicePrompt: 'Which film did you see, and what time did it start?', last: true }));
  await Promise.all([p1, p2]);
  ok('overtaken answer dropped, only the newest question answered', out2.length === 1 && !/I went to/.test(out2[0].token), JSON.stringify(out2));

  S1.server.close(); S1.wss.close(); S2.server.close(); S2.wss.close(); S6.server.close(); S6.wss.close(); S7.server.close(); S7.wss.close();
  console.log(`\n${pass} PASS, ${fail} FAIL`);
  console.log(fail ? 'SERVER TEST FAIL' : 'SERVER TEST ALL PASS');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.log('CRASH ' + (e.stack || e)); process.exit(1); });
