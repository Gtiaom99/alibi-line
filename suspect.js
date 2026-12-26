// Alibi Line — the suspect's turn logic, shared by the text harness (harness.js) and the phone server (server.js).
// One turn = ask the model, check the reply with guardReply(), re-ask once if it invented something, else fall back to a
// safe line. Backends: 'mock' (offline, deterministic) and OpenAI-compatible chat APIs ('groq', 'github').
'use strict';
const A = require('./cases.js');

const BACKENDS = {
  github: { endpoint: 'https://models.github.ai/inference/chat/completions', model: 'openai/gpt-4.1-mini', key: 'GITHUB_TOKEN', gap: 4500 },
  groq: { endpoint: 'https://api.groq.com/openai/v1/chat/completions', model: 'openai/gpt-oss-20b', key: 'GROQ_API_KEY', gap: 2500 },
};

// Groq retires models (llama-3.3-70b-versatile answered 404 model_not_found on 2026-12-19): when the wanted model is not
// in the account's /models list, take the first available model from this list, else the first text model.
// gpt-oss-20b first (2026-12-19): 8 cases, 0 confessions, lie spoken 8/8, ~0.35 s per reply (p95 0.7 s). On Groq's free
// tier BOTH gpt-oss models stop at 100 requests/day each (~8 calls), so a public game needs a fallback across models.
const PREFERRED = ['openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'moonshotai/kimi-k2-instruct-0905', 'moonshotai/kimi-k2-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct', 'qwen/qwen3-32b', 'meta-llama/llama-4-scout-17b-16e-instruct', 'llama-3.1-8b-instant'];
function pickModel(available, wanted) {
  if (!available || !available.length || available.includes(wanted)) return wanted;
  const hit = PREFERRED.find((m) => available.includes(m));
  if (hit) return hit;
  return available.find((m) => !/whisper|guard|tts|playai|orpheus|distil|safeguard|compound|prompt/i.test(m)) || wanted;
}
// Fallback chain (2026-12-19): Groq's free tier caps each model at 100 requests/day, so when one model answers 429 with a
// wait over 10 minutes it is marked 'capped' until then and the next model in the chain answers instead (~3x the calls a
// day). The capped map is shared by every call in this process. qwen3 is last: its quality is not tested yet.
const CHAIN = ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'qwen/qwen3-32b'];
function modelChain(available, wanted) {
  const first = pickModel(available, wanted);
  const rest = CHAIN.filter((m) => m !== first && (!available || !available.length || available.includes(m)));
  return [first, ...rest];
}
const capped = new Map(); // model -> time (ms) its daily cap ends
const isCapped = (m, t = Date.now()) => (capped.get(m) || 0) > t;
const allCapped = (models, t = Date.now()) => models.length > 0 && models.every((m) => isCapped(m, t));
async function listModels(endpoint, key) {
  const r = await fetch(endpoint.replace(/\/chat\/completions$/, '/models'), { headers: { Authorization: `Bearer ${key}` } });
  if (!r.ok) throw new Error(`models list ${r.status}`);
  const j = await r.json();
  return (j.data || []).filter((m) => m.active !== false).map((m) => m.id).sort();
}
const FALLBACK = "I'm sorry, detective, I don't remember that part.";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = A.fmt;

function systemPrompt(c) {
  return A.suspectBrief(c) + '\nYou are speaking on the phone: plain spoken sentences, no lists, no stage directions.';
}

// mock: answers from the timeline, deterministic; every 9th reply invents a tram line so the guard + retry path is exercised.
function mockSuspect(c, opts = {}) {
  let n = 0;
  const inventEvery = opts.inventEvery == null ? 9 : opts.inventEvery;
  return async (messages) => {
    n++;
    if (opts.delayMs) await sleep(opts.delayMs);
    let q = messages[messages.length - 1].content;
    const retry = /answer the detective's last question again/i.test(q);
    if (retry) q = messages[messages.length - 3].content; // re-answer the detective's question, this time on script
    const lineOk = c.timeline.find((s) => s.travel.line);
    if (!retry && inventEvery && n % inventEvery === 0) return `I took tram ${[2, 4, 7, 9].find((l) => !c.timeline.some((s) => s.travel.line === l))} at some point.`;
    const s = c.timeline.find((x) => q.includes(x.place)) || null;
    const after = c.timeline.findIndex((x, i) => q.includes(`After ${i === 0 ? 'home' : c.timeline[i - 1].place},`));
    const seg = /where did you go first/.test(q) ? c.timeline[0] : after >= 0 ? c.timeline[after] : s;
    if (/from when you left home/.test(q)) return `I went to ${c.timeline.map((x) => x.place).join(', then ')}. Nothing special.`;
    if (/which film/i.test(q)) { const d = c.timeline.flatMap((x) => x.details).find((x) => x.kind === 'film'); return `${d.title}. It started at ${fmt(d.startsAt)}.`; }
    if (seg && /how did you get there/.test(q)) return seg.travel.mode === 'tram' ? `${seg.place}. I took tram ${seg.travel.line} at ${fmt(seg.travel.depart)}.` : `${seg.place}. I ${seg.travel.mode === 'walk' ? 'walked' : 'cycled'}, leaving at ${fmt(seg.travel.depart)}.`;
    if (seg && /what did you buy/i.test(q)) { const b = seg.details.find((d) => d.kind === 'bought'); return `${b.item.replace(/^./, (x) => x.toUpperCase())}. I paid by card at ${fmt(b.at)}.`; }
    if (seg && /who were you with/i.test(q)) { const m = seg.details.find((d) => d.kind === 'met'); const k = seg.details.find((d) => d.kind === 'card'); return `${m.person}. I paid by card at ${fmt(k.at)}.`; }
    if (seg && /weather/i.test(q)) { const w = seg.details.find((d) => d.kind === 'weather'); return w.said === 'raining' ? 'It was pouring with rain on the way.' : 'It was dry on the way, not a drop.'; }
    if (seg && /what time were you/i.test(q)) return `I was at ${seg.place} from ${fmt(seg.start)} to ${fmt(seg.end)}.`;
    if (seg && /what time did you set off/i.test(q)) return `I left for ${seg.place} at ${fmt(seg.travel.depart)}.`;
    if (/take/.test(q) && lineOk) return 'Of course not. I told you where I was.';
    return "I don't remember, detective. Why does it matter?";
  };
}

// Reasoning models (gpt-oss, qwen3) spend output tokens on hidden thinking first: with max_tokens 120 the spoken reply
// came back cut mid-sentence or empty (Groq run 2026-12-19, 8 cases). Keep their thinking short and leave room for it.
function requestBody(model, messages) {
  const b = { model, messages, temperature: 0.7, max_tokens: 120 };
  if (/gpt-oss/.test(model)) Object.assign(b, { reasoning_effort: 'low', include_reasoning: false, max_tokens: 800 });
  else if (/qwen3/.test(model)) Object.assign(b, { reasoning_effort: 'none', max_tokens: 160 });
  return b;
}

// OpenAI-compatible chat completion. Retries on 429 (free tiers are rate-limited).
function apiSuspect(backend, opts = {}) {
  const B = BACKENDS[backend];
  if (!B) throw new Error('unknown backend ' + backend);
  const token = opts.token || process.env[B.key];
  if (!token) throw new Error(`${B.key} missing (secret / environment variable)`);
  const models = opts.models && opts.models.length ? opts.models : [opts.model || process.env.ALIBI_MODEL || B.model];
  const endpoint = opts.endpoint || process.env.ALIBI_ENDPOINT || B.endpoint;
  const maxWait = opts.maxRetryWaitS || 90;
  const fn = async (messages) => {
    let last429 = '', lastSoft = '';
    for (const model of models) {
      if (isCapped(model)) continue;
      let dailyCap = false, soft = 0;
      for (let attempt = 0; attempt < 8 && !dailyCap; attempt++) {
        const r = await fetch(endpoint, {
          method: 'POST', redirect: 'manual',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
          body: JSON.stringify(requestBody(model, messages)),
        });
        if (r.status >= 300 && r.status < 400) throw new Error(`models API redirect ${r.status} -> ${r.headers.get('location')}`);
        if (r.status === 429) {
          const wait = +(r.headers.get('retry-after') || 20);
          last429 = `${model} retry-after ${wait}s: ${(await r.text()).replace(/\s+/g, ' ').slice(0, 220)}`;
          if (wait > 600) { // a daily limit: waiting will not help, try the next model
            capped.set(model, Date.now() + wait * 1000); fn.capEvents.push({ model, waitS: wait }); dailyCap = true; break;
          }
          fn.waits++; fn.waitedMs += Math.min(wait, maxWait) * 1000; // so reports can tell throttling from model time
          await sleep(Math.min(wait, maxWait) * 1000); continue;
        }
        if (!r.ok) {
          const t = (await r.text()).slice(0, 300);
          // qwen3 on Groq sometimes emits a tool call although no tools are sent -> 400 tool_use_failed (harness run
          // 50504204557 stopped on it after 12 good turns). Also 5xx. Not the caller's fault: ask again (2 tries per
          // model), then let the next model answer, so one bad generation does not drop a phone call.
          if (r.status >= 500 || /tool_use_failed|failed_generation/.test(t)) {
            fn.badGens.push({ model, status: r.status, code: (t.match(/"code":"([a-z_]+)"/) || [])[1] || '' });
            if (++soft < 2) continue;
            lastSoft = `${model} ${r.status}: ${t.slice(0, 160)}`; break;
          }
          throw new Error(`models API ${r.status}: ${t.slice(0, 200)}`);
        }
        const raw = await r.text();
        let j;
        try { j = JSON.parse(raw); } catch (e) { throw new Error(`models API ${r.status} ${r.headers.get('content-type')} not JSON: ${raw.slice(0, 200)}`); }
        fn.model = model;
        return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content || '').trim();
      }
      if (soft >= 2) continue;
      if (!dailyCap) throw new Error('models API: rate limited (' + last429 + ')');
    }
    if (lastSoft && !last429) throw new Error('models API: no usable answer from any model (' + lastSoft + ')');
    const e = new Error('all models at their daily limit (' + (last429 || models.join(', ') + ' capped') + ')');
    e.busy = true; throw e;
  };
  fn.model = null; fn.capEvents = []; fn.badGens = [];
  fn.waits = 0; fn.waitedMs = 0;
  return fn;
}

function makeSuspect(backend, c, opts) { return backend === 'mock' ? mockSuspect(c, opts) : apiSuspect(backend, opts); }

// One answer. `messages` already ends with the detective's question; the caller appends the returned reply.
async function answerTurn(c, messages, ask, opts = {}) {
  const gap = opts.gapMs || 0;
  const w0 = ask.waitedMs || 0, n0 = ask.waits || 0;
  const question = messages[messages.length - 1].content;
  const inspect = (r) => { // guard on the words, then on the words as an answer to this question
    const g = A.guardReply(c, r), qp = A.questionProblem(c, question, r);
    return { g, qp, ok: g.ok && !qp, problems: [...g.problems, ...(qp ? [qp.problem] : [])] };
  };
  let t0 = Date.now();
  let reply = A.speakable(await ask(messages));
  let ms = Date.now() - t0;
  if (gap) await sleep(gap);
  const g1 = inspect(reply);
  let retried = false, g2 = g1, fallback = false;
  const first = reply;
  if (!g1.ok) { // re-ask once instead of letting a second, accidental lie through
    retried = true;
    const why = [...(g1.g.ok ? [] : [`your reply mentioned ${g1.g.problems.join('; ')}, which is not in your account`]), ...(g1.qp ? [g1.qp.hint] : [])].join('. Also, ');
    const fix = [...messages, { role: 'assistant', content: reply }, { role: 'user', content: `(Director, not the detective: ${why}. Answer the detective's last question again using only your account.)` }];
    t0 = Date.now(); reply = A.speakable(await ask(fix)); ms += Date.now() - t0;
    if (gap) await sleep(gap);
    g2 = inspect(reply);
    // never let an invention or a wrong alibi through; a repeated 'I do not remember' is weak but consistent, so it stays
    if (!g2.g.ok || (g2.qp && g2.qp.kind === 'alibi')) { fallback = true; reply = ((g2.qp && g2.qp.safe) || (g1.qp && g1.qp.safe)) || FALLBACK; }
  }
  const waitMs = (ask.waitedMs || 0) - w0, waits = (ask.waits || 0) - n0; // rate-limit sleeps inside ms
  return { reply, first: retried ? first : undefined, ms, waitMs, waits, guardFirst: g1.problems, guardAfterRetry: retried ? g2.problems : undefined, fallback };
}

module.exports = { requestBody, pickModel, modelChain, CHAIN, capped, isCapped, allCapped, listModels, PREFERRED, BACKENDS, FALLBACK, systemPrompt, mockSuspect, apiSuspect, makeSuspect, answerTurn };
