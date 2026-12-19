// Alibi Line step 3 — phone server for Twilio ConversationRelay.
//
//   POST /voice      Twilio "A call comes in" webhook -> TwiML that connects the call to our websocket
//   WS   /relay      ConversationRelay session: Twilio does speech-to-text and text-to-speech, we send the suspect's lines
//   GET  /           the case page (public/index.html): dossier, number to call, 'name the lie' form, share text
//   GET  /case       today's public dossier (JSON, no answer; ?n= for a past case) + ALIBI_PHONE
//   POST /guess      {caseNo, factId, reveal} -> {correct} (+ the solution when correct or reveal)
//   GET  /health     "ok"
//   GET  /token      browser calling: a short-lived Twilio Voice access token (only when the 4 TWILIO_* vars below are set)
//   GET  /sdk/twilio.min.js   Twilio Voice JS SDK, served from node_modules (no third-party CDN)
//
// Environment: PORT (default 8080), ALIBI_BACKEND (groq | github | mock, default groq), GROQ_API_KEY,
// PUBLIC_HOST (e.g. alibi-line.example.com; else taken from the request Host header),
// TWILIO_AUTH_TOKEN (optional: when set, /voice rejects requests without a valid X-Twilio-Signature),
// ALIBI_MAX_QUESTIONS (default 20), ALIBI_MAX_CALL_S (default 360).
// Browser calling (so players and judges outside the US can call without a phone bill): TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID,
// TWILIO_API_KEY_SECRET, TWILIO_TWIML_APP_SID (TwiML App whose Voice URL is https://HOST/voice). Every browser call costs
// Twilio credit, so tokens are capped: ALIBI_WEB_CALLS_PER_DAY (default 10, all players) and 3 per IP per 10 minutes.
// Privacy: caller phone numbers are never stored or logged.
//
// ConversationRelay message names used here (from Twilio's docs as Claude knows them; twilio.com was not reachable from
// the build machine on 2026-12-18, so check them against the live docs during the first real call):
//   in:  setup {callSid, customParameters}, prompt {voicePrompt, last}, interrupt {utteranceUntilInterrupt}, dtmf {digit}, error {description}
//   out: text {token, last}, end {handoffData}
'use strict';
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const A = require('./cases.js');
const S = require('./suspect.js');

const MAX_QUESTIONS = +(process.env.ALIBI_MAX_QUESTIONS || 20);
const MAX_CALL_S = +(process.env.ALIBI_MAX_CALL_S || 360);
const GOODBYE = /\b(good ?bye|bye|hang(ing)? up|that'?s all|no more questions|we'?re done)\b/i;
const fs = require('fs');
const path = require('path');
const PAGE = fs.readFileSync(path.join(__dirname, 'public', 'index.html'));
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

// Twilio Access Token (JWT HS256, 'twilio-fpa;v=1') with a Voice grant for outgoing calls through a TwiML App.
function voiceToken({ accountSid, keySid, keySecret, appSid, identity, ttl = 600, now = Date.now() }) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const iat = Math.floor(now / 1000);
  const head = b64({ alg: 'HS256', typ: 'JWT', cty: 'twilio-fpa;v=1' });
  const body = b64({ jti: `${keySid}-${iat}`, grants: { identity, voice: { outgoing: { application_sid: appSid } } },
    iat, exp: iat + ttl, iss: keySid, sub: accountSid }); // same claims and order as twilio-node's AccessToken
  const sig = crypto.createHmac('sha256', keySecret).update(head + '.' + body).digest('base64url');
  return head + '.' + body + '.' + sig;
}

function webCallConfig(env) {
  const c = { accountSid: env.TWILIO_ACCOUNT_SID, keySid: env.TWILIO_API_KEY_SID, keySecret: env.TWILIO_API_KEY_SECRET, appSid: env.TWILIO_TWIML_APP_SID };
  return Object.values(c).every(Boolean) ? c : null;
}

// Token limiter: a daily cap for everyone (resets at midnight UTC) + a small per-IP window.
function makeLimiter({ perDay, perIp = 3, windowMs = 10 * 60 * 1000 }) {
  let day = null, used = 0;
  const ips = new Map();
  return {
    left(now) { const d = new Date(now).toISOString().slice(0, 10); if (d !== day) { day = d; used = 0; ips.clear(); } return Math.max(0, perDay - used); },
    take(ip, now) {
      if (!this.left(now)) return 'daily';
      const hits = (ips.get(ip) || []).filter((t) => now - t < windowMs);
      if (hits.length >= perIp) { ips.set(ip, hits); return 'ip'; }
      hits.push(now); ips.set(ip, hits); used++;
      return null;
    },
  };
}

function todayCaseNo(now = new Date()) { return Math.max(1, A.caseNumberFor(now)); }

function greeting(c) {
  return `Hello? This is ${c.suspect.name}. You're the detective calling about case ${c.caseNo}? Go on, ask me anything. I have nothing to hide.`;
}

function twiml(host, c) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Connect>\n' +
    `    <ConversationRelay url="wss://${xml(host)}/relay" welcomeGreeting="${xml(greeting(c))}" language="en-US">\n` +
    `      <Parameter name="caseNo" value="${c.caseNo}"/>\n` +
    '    </ConversationRelay>\n  </Connect>\n</Response>\n';
}

// Twilio request signature: base64(HMAC-SHA1(authToken, fullUrl + each POST param name+value, sorted by name)).
function twilioSignature(authToken, url, params) {
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  return crypto.createHmac('sha1', authToken).update(Buffer.from(data, 'utf8')).digest('base64');
}
function signatureOk(authToken, url, params, given) {
  if (!given) return false;
  const want = Buffer.from(twilioSignature(authToken, url, params));
  const got = Buffer.from(String(given));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

// One phone call. `send` gets the outgoing ConversationRelay messages (objects).
const BUSY_LINE = "Sorry, detective, all our lines are busy right now. Call back later today. Goodbye.";
// true when every model the suspect can use is at its daily cap (shared map in suspect.js)
const linesBusy = (suspectOpts) => S.allCapped(suspectOpts.models || (suspectOpts.model ? [suspectOpts.model] : []));
function createSession({ backend, caseNo, send, log = () => {}, suspectOpts = {} }) {
  const c = A.generateCase(caseNo);
  const ask = S.makeSuspect(backend, c, suspectOpts);
  const messages = [{ role: 'system', content: S.systemPrompt(c) }, { role: 'assistant', content: greeting(c) }];
  const started = Date.now();
  let questions = 0, turnId = 0, ended = false, busy = null;
  const stats = { caseNo, questions: 0, guardFlagged: 0, fallbacks: 0, interrupts: 0, errors: 0, turnMs: [] };

  function say(text) { send({ type: 'text', token: text, last: true }); }
  function end(reason, closing) {
    if (ended) return;
    ended = true;
    if (closing) say(closing);
    send({ type: 'end', handoffData: JSON.stringify({ reason, caseNo, questions }) });
    log({ event: 'end', reason, ...stats, turnMs: undefined, p50: stats.turnMs.sort((a, b) => a - b)[Math.floor(stats.turnMs.length / 2)] ?? null });
  }

  async function onPrompt(text) {
    if (ended) return;
    text = String(text || '').trim();
    if (!text) return;
    if (GOODBYE.test(text) && text.split(/\s+/).length <= 8) return end('goodbye', 'Fine. Are we done? Good night, detective.');
    if (questions >= MAX_QUESTIONS || (Date.now() - started) / 1000 > MAX_CALL_S) {
      return end('limit', "That's enough, detective. I've told you everything. Call my lawyer if you want more. Goodbye.");
    }
    questions++; stats.questions = questions;
    const my = ++turnId;
    messages.push({ role: 'user', content: text });
    const run = (async () => {
      try {
        const t = await S.answerTurn(c, messages.slice(), ask);
        if (my !== turnId || ended) return; // a newer question arrived (caller talked over us) or the call ended
        if (t.guardFirst.length) stats.guardFlagged++;
        if (t.fallback) stats.fallbacks++;
        stats.turnMs.push(t.ms);
        messages.push({ role: 'assistant', content: t.reply });
        say(t.reply);
      } catch (e) {
        stats.errors++;
        log({ event: 'model-error', busy: !!e.busy, error: String(e.message || e).slice(0, 200) });
        if (my !== turnId || ended) return;
        if (e.busy) return end('busy', BUSY_LINE); // every model is at its daily cap: say so instead of 'say again' forever
        const line = 'Sorry, the line is bad. Could you say that again?';
        messages.push({ role: 'assistant', content: line });
        say(line);
      }
    })();
    busy = run;
    await run;
  }

  function onMessage(raw) {
    let m;
    try { m = JSON.parse(String(raw)); } catch (e) { log({ event: 'bad-json' }); return Promise.resolve(); }
    switch (m.type) {
      case 'setup': log({ event: 'setup', caseNo, callSid: m.callSid ? String(m.callSid).slice(-6) : null }); return Promise.resolve();
      case 'prompt': if (m.last === false) return Promise.resolve(); return onPrompt(m.voicePrompt);
      case 'interrupt': { // the caller talked over the suspect: keep only what was actually spoken
        stats.interrupts++;
        const last = messages[messages.length - 1];
        if (last.role === 'assistant' && typeof m.utteranceUntilInterrupt === 'string') last.content = m.utteranceUntilInterrupt + ' —';
        return Promise.resolve();
      }
      case 'dtmf': if (m.digit === '#') end('hash', 'Good night, detective.'); return Promise.resolve();
      case 'error': log({ event: 'relay-error', description: String(m.description || '').slice(0, 200) }); return Promise.resolve();
      default: return Promise.resolve();
    }
  }
  return { case: c, messages, stats, onMessage, end, get ended() { return ended; }, get busy() { return busy; } };
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (d) => { size += d.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function createServer(opts = {}) {
  const backend = opts.backend || process.env.ALIBI_BACKEND || 'groq';
  const authToken = opts.authToken !== undefined ? opts.authToken : process.env.TWILIO_AUTH_TOKEN;
  const publicHost = opts.publicHost || process.env.PUBLIC_HOST || process.env.RENDER_EXTERNAL_HOSTNAME; // Render sets the last one itself
  const now = opts.now || (() => new Date());
  const log = opts.log || ((o) => console.log(JSON.stringify({ t: new Date().toISOString(), ...o })));
  const sessions = new Set();
  const suspectOpts = { ...(opts.suspectOpts || {}) };
  const B = S.BACKENDS[backend];
  if (B && !suspectOpts.model && !process.env.ALIBI_MODEL && process.env[B.key] && opts.listModels !== false) { // providers retire models
    S.listModels(process.env.ALIBI_ENDPOINT || B.endpoint, process.env[B.key])
      .then((ids) => { suspectOpts.models = S.modelChain(ids, B.model); suspectOpts.model = suspectOpts.models[0]; log({ event: 'model', models: suspectOpts.models }); })
      .catch((e) => log({ event: 'models-list-failed', error: String(e.message || e).slice(0, 120) }));
  }
  const web = opts.webCall !== undefined ? opts.webCall : webCallConfig(process.env);
  const limiter = makeLimiter({ perDay: +(opts.webCallsPerDay || process.env.ALIBI_WEB_CALLS_PER_DAY || 10) });
  const sdkFile = path.join(__dirname, 'node_modules', '@twilio', 'voice-sdk', 'dist', 'twilio.min.js'); // not in the package's "exports"
  const sdkPath = opts.sdkPath !== undefined ? opts.sdkPath : (fs.existsSync(sdkFile) ? sdkFile : null);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (req.method === 'GET' && url.pathname === '/health') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'max-age=300' }); return res.end(PAGE);
      }
      if (req.method === 'POST' && url.pathname === '/guess') { // {caseNo, factId, reveal}
        const g = JSON.parse((await readBody(req, 2048)) || '{}');
        const n = Math.floor(+g.caseNo);
        if (!(n >= 1 && n <= todayCaseNo(now()))) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end('{"error":"unknown case"}'); }
        const c = A.generateCase(n);
        const correct = A.checkGuess(c, Math.floor(+g.factId));
        const out = { caseNo: n, correct };
        if (correct || g.reveal === true) Object.assign(out, A.solutionText(c));
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(out));
      }
      if (req.method === 'GET' && url.pathname === '/case') {
        const n = url.searchParams.has('n') ? Math.min(+url.searchParams.get('n') || 1, todayCaseNo(now())) : todayCaseNo(now()); // no future cases
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'max-age=300' });
        return res.end(JSON.stringify({ ...A.publicDossier(A.generateCase(Math.max(1, n))), today: todayCaseNo(now()), phone: opts.phone || process.env.ALIBI_PHONE || null,
          webCall: !!(web && sdkPath) }));
      }
      if (req.method === 'GET' && url.pathname === '/sdk/twilio.min.js' && sdkPath) {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'max-age=86400' });
        return fs.createReadStream(sdkPath).pipe(res);
      }
      if (req.method === 'GET' && url.pathname === '/token') {
        const json = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(o)); };
        if (!web || !sdkPath) return json(404, { error: 'browser calling is off' });
        if (backend !== 'mock' && linesBusy(suspectOpts)) { log({ event: 'token-refused', why: 'busy' }); return json(503, { error: 'All lines are busy right now. Try again later today.' }); }
        const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
        const t = now().getTime();
        const why = limiter.take(ip, t);
        if (why) { log({ event: 'token-refused', why }); return json(429, { error: why === 'daily' ? 'The suspect has taken enough calls from the browser today. Try again tomorrow.' : 'Too many calls in a row. Wait a few minutes.' }); }
        const identity = 'detective-' + crypto.randomBytes(4).toString('hex');
        log({ event: 'token', left: limiter.left(t) });
        return json(200, { token: voiceToken({ ...web, identity, now: t }), identity, caseNo: todayCaseNo(now()) });
      }
      if (req.method === 'POST' && url.pathname === '/voice') {
        const body = await readBody(req);
        const params = Object.fromEntries(new URLSearchParams(body));
        const host = publicHost || req.headers.host;
        if (authToken && !signatureOk(authToken, `https://${host}${req.url}`, params, req.headers['x-twilio-signature'])) {
          log({ event: 'bad-signature' });
          res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('forbidden');
        }
        res.writeHead(200, { 'Content-Type': 'text/xml' });
        if (backend !== 'mock' && linesBusy(suspectOpts)) { // say it once and hang up instead of opening a call no model can answer
          log({ event: 'voice-busy' });
          return res.end(`<?xml version="1.0" encoding="UTF-8"?><Response><Say>${BUSY_LINE}</Say><Hangup/></Response>`);
        }
        return res.end(twiml(host, A.generateCase(todayCaseNo(now()))));
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
    } catch (e) {
      log({ event: 'http-error', error: String(e.message || e).slice(0, 200) });
      if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('bad request');
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://x').pathname !== '/relay') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  wss.on('connection', (ws) => {
    let session = null;
    const send = (o) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(o)); };
    ws.on('message', (raw) => {
      let m = null;
      try { m = JSON.parse(String(raw)); } catch (e) { /* handled by the session or ignored */ }
      if (!session) {
        if (!m || m.type !== 'setup') return; // ConversationRelay always opens with setup
        const asked = m.customParameters && +m.customParameters.caseNo;
        const today = todayCaseNo(now());
        const caseNo = asked >= 1 && asked <= today && asked >= today - 1 ? asked : today; // a call that crosses midnight keeps its case
        session = createSession({ backend, caseNo, send, log, suspectOpts });
        sessions.add(session);
      }
      session.onMessage(raw);
      if (session.ended) setTimeout(() => ws.close(), 2000);
    });
    ws.on('close', () => { if (session) { if (!session.ended) session.end('hangup'); sessions.delete(session); } });
  });
  return { server, wss, sessions };
}

if (require.main === module) {
  const port = +(process.env.PORT || 8080);
  const { server } = createServer();
  server.listen(port, () => console.log(`Alibi Line listening on ${port}, backend ${process.env.ALIBI_BACKEND || 'groq'}`));
}

module.exports = { BUSY_LINE, voiceToken, makeLimiter, webCallConfig, createServer, createSession, twiml, greeting, twilioSignature, signatureOk, todayCaseNo };
