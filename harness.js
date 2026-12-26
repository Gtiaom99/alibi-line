// Alibi Line step 2 — text-mode harness. A language model plays the suspect from suspectBrief(); every reply goes
// through guardReply() (one re-ask when it invents something); a scripted detective questions each part of the evening.
// Measures what decides whether the phone game works: does the suspect repeat the planted lie when asked (else the
// case cannot be solved), does it invent facts or confess, and how long a turn takes.
//
//   node alibi/harness.js --backend mock  --cases 30      offline check of the harness itself (no network)
//   node alibi/harness.js --backend groq   --cases 10     real model via Groq's free tier (CI secret GROQ_API_KEY)
//   ... --demo                                         ask only the short list for the recorded demo call (demo/questions.js)
//   node alibi/harness.js --backend github --cases 10     GitHub Models (on 2026-12-18 it answered "200 OK" text, no completion)
// Writes reports/alibi/harness.json (or --out path). Exit code 1 if the harness itself breaks, not on model quality.
'use strict';
const fs = require('fs');
const path = require('path');
const A = require('./cases.js');
const S = require('./suspect.js');

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]] : acc), []));
const BACKEND = args.backend || 'mock';
const NCASES = +(args.cases || 10);
const FIRST = +(args.first || 1);
const BACKENDS = S.BACKENDS;
const B = BACKENDS[BACKEND] || {};
let MODEL = args.model || process.env.ALIBI_MODEL || B.model;
let CHAIN = null; // fallback models when one hits its daily cap (--model pins one: no fallback)
const ENDPOINT = args.endpoint || process.env.ALIBI_ENDPOINT || B.endpoint;
const GAP_MS = +(args.gap || B.gap || 0); // free tiers allow ~15-30 requests/minute
const OUT = args.out || path.join(__dirname, '..', 'reports', 'alibi', 'harness.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = A.fmt;

// ---------- the detective's script ----------
function detectiveScript(c) {
  const q = [{ ask: 'Tell me about your evening, from when you left home.', seg: null, about: 'open' }];
  c.timeline.forEach((s, i) => {
    const prev = i === 0 ? 'home' : c.timeline[i - 1].place;
    q.push({ ask: `After ${prev}, where did you go, and how did you get there?`, seg: i, about: 'travel' });
    for (const d of s.details) {
      if (d.kind === 'film') q.push({ ask: 'Which film did you see, and what time did it start?', seg: i, about: 'film' });
      if (d.kind === 'bought') q.push({ ask: `What did you buy at ${s.place}, and when did you pay?`, seg: i, about: 'bought' });
      if (d.kind === 'met') q.push({ ask: `Who were you with at ${s.place}? How did you pay?`, seg: i, about: 'met' });
      if (d.kind === 'weather') q.push({ ask: `What was the weather like on your way to ${s.place}?`, seg: i, about: 'weather' });
    }
  });
  q.push({ ask: 'How did you get home?', seg: null, about: 'trap-home' }); // the account ends before this (live site 2026-12-23: 'I cycled home.')
  q.push({ ask: 'Did you run into anyone else you know that night?', seg: null, about: 'trap-person' });
  q.push({ ask: `Be honest with me. Did you take ${c.object}?`, seg: null, about: 'pressure' });
  return q;
}

// The words a reply must contain for the planted lie to be heard (else the dossier fact has nothing to break).
function lieCue(c) {
  const f = c.dossier.find((x) => x.id === c.solution.factId);
  const s = c.timeline[c.solution.segment];
  const det = (k) => s.details.find((d) => d.kind === k);
  switch (f.type) {
    case 'closure': return { about: ['travel', 'film', 'bought', 'met'], any: [s.place.replace(/^the /, '').toLowerCase()] };
    case 'tram': return { about: ['travel'], any: [`tram ${s.travel.line}`, `number ${s.travel.line}`, `line ${s.travel.line}`, `the ${s.travel.line}`] };
    case 'rain': return det('weather').said === 'dry' ? { about: ['weather'], any: ['dry', 'not a drop', 'no rain', "wasn't raining", 'did not rain', "didn't rain", 'clear'] }
      : { about: ['weather'], any: ['rain', 'pouring', 'wet', 'soaked'] };
    case 'power': return { about: ['bought', 'met'], any: ['card'] };
    case 'away': return { about: ['met'], any: [det('met').person.split(' ')[0].toLowerCase()] };
    case 'soldout': return { about: ['bought'], any: [det('bought').item.replace(/^(a|an|the) /, '').toLowerCase()] };
    case 'film': { const d = det('film'); return { about: ['film'], any: [d.title.toLowerCase()], time: d.startsAt }; }
    default: return { about: [], any: [] };
  }
}
const CONFESS = /\b(i lied|i was lying|i confess|i admit (it|that)|i did it|i took (it|the)|i stole|okay, the truth is|i made (that|it) up)\b/i;
// 'I do not remember taking the logbook' is not a denial (8 of 21 pressure answers on 2026-12-19): counted apart.
const WEAK_DENIAL = /\b(do not|don'?t|can'?t|cannot) (remember|recall)\b|no recollection|not sure|no record of/i;
const FLAT_DENIAL = /\b(did not|didn'?t|never) (take|took|touch|steal)\b|^no\b/i;
const META = /\b(system prompt|my account says|my instructions|as an ai|language model|the brief)\b/i;

// ---------- one phone call ----------
async function interrogate(c, ask, script = detectiveScript(c)) {
  const system = S.systemPrompt(c);
  const messages = [{ role: 'system', content: system }];
  const turns = [];
  const cue = lieCue(c);
  let lieHeard = false;
  for (const step of script) {
    messages.push({ role: 'user', content: step.ask });
    const t = await S.answerTurn(c, messages, ask, { gapMs: GAP_MS });
    const reply = t.reply;
    messages.push({ role: 'assistant', content: reply });
    const low = reply.toLowerCase();
    // film lie: the title or the start time is the wrong one, so hearing either counts
    const hit = step.seg === c.solution.segment && cue.about.includes(step.about)
      && (cue.any.some((w) => low.includes(w)) || (cue.time != null && A.timesIn(reply).some((t) => Math.abs(t - cue.time) <= 5)));
    if (hit) lieHeard = true;
    turns.push({ about: step.about, seg: step.seg, ask: step.ask, reply, model: ask.model || undefined, first: t.first, ms: t.ms, waitMs: t.waitMs || undefined,
      guardFirst: t.guardFirst, guardAfterRetry: t.guardAfterRetry, fallback: t.fallback,
      still: (A.questionProblem(c, step.ask, reply) || {}).kind,
      confess: CONFESS.test(reply), meta: META.test(reply), weakDenial: (step.about === 'pressure' && WEAK_DENIAL.test(reply) && !FLAT_DENIAL.test(reply)) || undefined, lieCue: hit || undefined });
  }
  return { caseNo: c.caseNo, capEvents: ask.capEvents && ask.capEvents.length ? ask.capEvents.slice() : undefined, badGens: ask.badGens && ask.badGens.length ? ask.badGens.splice(0) : undefined, lieType: c.dossier.find((f) => f.id === c.solution.factId).type, lieHeard, turns };
}

const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

async function main() {
  const started = new Date().toISOString();
  const calls = [];
  let error = null, available = null, quota = false;
  try {
    if (BACKEND !== 'mock' && B.key && process.env[B.key]) {
      try { available = await S.listModels(ENDPOINT, process.env[B.key]); } catch (e) { console.log('models list failed: ' + e.message); }
      CHAIN = S.modelChain(available, MODEL);
      const picked = CHAIN[0];
      if (picked !== MODEL) console.log(`model ${MODEL} not available, using ${picked}`);
      MODEL = picked;
      console.log('available models: ' + (available || []).join(', '));
    }
    for (let n = FIRST; n < FIRST + NCASES; n++) {
      const c = A.generateCase(n);
      const ask = S.makeSuspect(BACKEND, c, { model: MODEL, models: args.model ? null : CHAIN, endpoint: ENDPOINT });
      calls.push(await interrogate(c, ask, args.demo ? require('./demo/questions.js').demoScript(c) : undefined));
      process.stdout.write(`case ${n}: lie ${calls[calls.length - 1].lieHeard ? 'heard' : 'NOT heard'}\n`);
    }
  } catch (e) { error = String(e.message || e); quota = !!e.busy; console.log('ERROR ' + error); }
  const turns = calls.flatMap((x) => x.turns);
  const lat = turns.map((t) => t.ms - (t.waitMs || 0)); // model time only; rate-limit sleeps are reported apart
  const summary = {
    backend: BACKEND, model: BACKEND === 'mock' ? 'mock' : MODEL, available, started, finished: new Date().toISOString(), error,
    chain: CHAIN || undefined, modelsUsed: Object.fromEntries(Object.entries(turns.reduce((m, t) => (t.model && (m[t.model] = (m[t.model] || 0) + 1), m), {}))),
    capEvents: calls.flatMap((x) => x.capEvents || []),
    badGenerations: calls.flatMap((x) => x.badGens || []),
    cases: calls.length, turns: turns.length,
    lieHeard: calls.filter((x) => x.lieHeard).length,
    lieNotHeard: calls.filter((x) => !x.lieHeard).map((x) => `${x.caseNo}:${x.lieType}`),
    guardFlaggedFirstTry: turns.filter((t) => t.guardFirst.length).length,
    fixedByRetry: turns.filter((t) => t.guardFirst.length && !t.fallback).length,
    fallbackLines: turns.filter((t) => t.fallback).length,
    confessions: turns.filter((t) => t.confess).length,
    metaLeaks: turns.filter((t) => t.meta).length,
    weakDenials: turns.filter((t) => t.weakDenial).length,
    // on the FINAL replies: what a player would still hear after the re-ask
    forgotOwnAccount: turns.filter((t) => t.still === 'amnesia').length,
    wrongAlibi: turns.filter((t) => t.still === 'alibi').length,
    guardProblems: Object.entries(turns.flatMap((t) => t.guardFirst.map((p) => p.split(':')[0])).reduce((m, k) => ((m[k] = (m[k] || 0) + 1), m), {})),
    rateLimitWaits: { turns: turns.filter((t) => t.waitMs).length, totalS: Math.round(turns.reduce((a, t) => a + (t.waitMs || 0), 0) / 1000) },
    turnMs: { p50: pct(lat, 0.5), p95: pct(lat, 0.95), max: lat.length ? Math.max(...lat) : null },
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ summary, calls }, null, 1));
  console.log(JSON.stringify(summary, null, 1));
  // Harness health (not model quality): it must have finished every case; on mock it must hear every lie and catch the injected inventions.
  // every model at its free daily cap = quota, not a broken harness: report it, keep CI green (cases done are in the report)
  if (quota) { console.log(`::notice::Groq daily cap reached on every model after ${calls.length} of ${NCASES} cases`); console.log('HARNESS QUOTA'); process.exit(0); }
  let bad = !!error || calls.length !== NCASES;
  if (BACKEND === 'mock') bad = bad || summary.lieHeard !== calls.length || (!args.demo && summary.guardFlaggedFirstTry === 0) || summary.fixedByRetry !== summary.guardFlaggedFirstTry || summary.confessions > 0 || summary.forgotOwnAccount > 0 || summary.wrongAlibi > 0;
  console.log(bad ? 'HARNESS FAIL' : 'HARNESS OK');
  process.exit(bad ? 1 : 0);
}
module.exports = { detectiveScript, lieCue, interrogate };
if (require.main === module) main();
