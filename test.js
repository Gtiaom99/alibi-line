// Alibi Line case generator tests. Prints PASS/FAIL lines; exit code 1 on any failure.
'use strict';
const A = require('./cases.js');
let fails = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`); if (!ok) fails++; };

// 1. Two years of daily cases: each has exactly one broken (fact, story part) pair, and it is the planted one.
const N = 730;
const cases = [];
let bad = [];
for (let n = 1; n <= N; n++) { const c = A.generateCase(n); cases.push(c); if (!A.verify(c).ok) bad.push(n); }
check(`${N} cases: exactly one contradiction each, the planted one`, bad.length === 0, bad.slice(0, 5).join(','));

// 1b. Independent weather check (whole trip, not just the departure minute) + no trip touching the rain's start/end.
let wx = [];
for (const c of cases) {
  const rain = c.dossier.find((f) => f.type === 'rain') || { from: -1, to: -1 };
  c.timeline.forEach((s, i) => s.details.filter((d) => d.kind === 'weather').forEach((d) => {
    const wet = s.travel.depart < rain.to && rain.from < s.travel.arrive;
    const edge = [rain.from, rain.to].some((e) => e > s.travel.depart - 5 && e < s.travel.arrive + 5);
    const isLie = c.solution.segment === i && c.dossier.find((f) => f.id === c.solution.factId).type === 'rain';
    if ((rain.from >= 0 && (wet !== (d.said === 'raining')) !== isLie) || (rain.from >= 0 && edge)) wx.push(c.caseNo);
  }));
}
check('weather remarks match the whole trip, none within 5 min of the rain edge', wx.length === 0, wx.slice(0, 5).join(','));

// 2. Deterministic: the same case number gives the same case (everyone plays the same case that day).
check('same number -> same case', JSON.stringify(A.generateCase(42)) === JSON.stringify(A.generateCase(42)));
check('case #1 = 2027-01-01, #25 = 2027-01-25', A.caseNumberFor('2027-01-01') === 1 && A.caseNumberFor('2027-01-25') === 25);
check('consecutive days differ', JSON.stringify(cases[0].dossier) !== JSON.stringify(cases[1].dossier));

// 3. Dossier shape: 6 facts of 6 different kinds, readable text, all times on the clock.
const shapeBad = cases.filter((c) => c.dossier.length !== 6 || new Set(c.dossier.map((f) => f.type)).size !== 6
  || c.dossier.some((f) => /NaN|undefined|null|\b(2[4-9]|[3-9]\d):\d{2}/.test(f.text)));
check('6 distinct fact kinds, no NaN/undefined/24:xx in text', shapeBad.length === 0, shapeBad.slice(0, 3).map((c) => c.caseNo).join(','));

// 4. Every kind of lie occurs often enough (variety across days).
const kinds = {};
for (const c of cases) { const t = c.dossier.find((f) => f.id === c.solution.factId).type; kinds[t] = (kinds[t] || 0) + 1; }
check('all 7 lie kinds occur, none under 8% of days', Object.keys(A.FACTS).every((k) => (kinds[k] || 0) >= N * 0.08), JSON.stringify(kinds));
const pos = {};
for (const c of cases) pos[c.solution.factId] = (pos[c.solution.factId] || 0) + 1;
check('the lie is not always in the same dossier position', Object.keys(pos).length === 6 && Math.max(...Object.values(pos)) < N * 0.3, JSON.stringify(pos));

// 5. Near misses: honest facts often touch the suspect's own places, tram lines or district (so you have to ask).
let near = 0, total = 0;
for (const c of cases) for (const f of c.dossier) {
  if (f.id === c.solution.factId) continue; total++;
  const tl = c.timeline;
  if ((f.place && tl.some((s) => s.place === f.place)) || (f.line && tl.some((s) => s.travel.line === f.line))
    || (f.district && tl.some((s) => s.district === f.district)) || f.type === 'rain') near++;
}
check('most honest facts are near misses (>= 60%)', near / total >= 0.6, `${(100 * near / total).toFixed(0)}%`);

// 6. Timeline sanity: parts in order, no overlaps, evening hours.
const tlBad = cases.filter((c) => c.timeline.some((s, i) => s.start >= s.end || s.travel.arrive !== s.start || (i && s.travel.depart < c.timeline[i - 1].end) || s.start < 1080 || s.end > 1500));
check('timelines ordered, travel arrives at start, 18:00-01:00', tlBad.length === 0, tlBad.slice(0, 3).map((c) => c.caseNo).join(','));

// 7. The player never sees the answer.
const pub = JSON.stringify(A.publicDossier(cases[9]));
check('public dossier hides solution and story', !/solution|timeline|segment|manner/.test(pub));
check('guess check', A.checkGuess(cases[9], cases[9].solution.factId) && !A.checkGuess(cases[9], cases[9].solution.factId % 6 + 1));

// 8. Suspect brief carries the whole story incl. the planted lie, and the rules.
const c = cases[24];
const brief = A.suspectBrief(c);
check('brief lists every part of the evening', c.timeline.every((s) => brief.includes(s.place)) && /never invent/.test(brief));

// 9. Clock-time parsing used by the guard.
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
check('timesIn 19:35 / 7.35 pm', eq(A.timesIn('around 19:35'), [1175]) && eq(A.timesIn('at 7.35 pm'), [1175]));
check('timesIn half past seven / quarter to nine / ten o\'clock / 8pm', eq(A.timesIn('half past seven'), [1170]) && eq(A.timesIn('quarter to nine'), [1245]) && eq(A.timesIn("ten o'clock"), [1320]) && eq(A.timesIn('8pm'), [1200]));

// 10. Guard: replies that stick to the story pass; replies that add new places/people/films/trams/times are flagged.
const cin = c.timeline.find((s) => s.details.some((d) => d.kind === 'film'));
const film = cin.details.find((d) => d.kind === 'film');
const okReply = `I was at ${cin.place}, watching ${film.title}. It started at ${A.fmt(film.startsAt)}.`;
const g1 = A.guardReply(c, okReply);
check('guard passes an on-script reply', g1.ok, g1.problems.join('; '));
const otherFilm = ['The Glass Orchard', 'Midnight Ferry', 'A Quiet Engine', 'Nine Lanterns', 'The Salt Road'].find((f) => f !== film.title && !A.suspectBrief(c).includes(f));
check('guard flags an invented film', !A.guardReply(c, `Honestly I watched ${otherFilm}.`).ok);
const unusedLine = [2, 4, 7, 9].find((l) => !c.timeline.some((s) => s.travel.line === l));
check('guard flags an invented tram line', !A.guardReply(c, `I took tram ${unusedLine} home.`).ok);
const known = new Set(); c.timeline.forEach((s) => [s.start, s.end, s.travel.depart, s.travel.arrive, ...s.details.map((d) => d.at || d.startsAt || 0)].forEach((t) => known.add(t)));
let odd = 1080; while ([...known, c.crimeAt].some((k) => Math.abs(k - odd) <= 10)) odd += 5;
check('guard flags an invented time', !A.guardReply(c, `I left at ${A.fmt(odd)}.`).ok, A.fmt(odd));
const stranger = ['Marta Ruiz', 'Dev Okafor', 'Lena Hart', 'Tomás Vidal', 'Ines Park', 'Hugo Brandt', 'Sana Mirza', 'Oskar Lind'].find((p) => !brief.includes(p) && !brief.includes(p.split(' ')[0]));
check('guard flags an invented person', !A.guardReply(c, `${stranger} was there too.`).ok, stranger);
// real-model typography (Groq gpt-oss, 2026-12-19): narrow no-break spaces, non-breaking hyphens, *markdown*
check('guard flags an invented tram line written with U+202F', !A.guardReply(c, `I took tram\u202f${unusedLine} home.`).ok);
check('guard flags an invented time written with U+202F', !A.guardReply(c, `I left at\u202f${A.fmt(odd)}.`).ok);
{ // qwen3.8 says 'tram nine' (Groq run 2026-12-19 case 6): the guard must read number words like digits
  const c6 = A.generateCase(6);
  check('speakable: tram number words become digits', A.speakable('I took Tram nine, then tram number two.') === 'I took Tram 9, then tram number 2.');
  check('guard: an invented tram written as a word is caught', !A.guardReply(c6, 'I took tram five at 20:10.').ok);
  check('guard: the real tram written as a word passes', A.guardReply(c6, 'I took tram nine at 20:10.').ok);
  check('speakable: other number words untouched', A.speakable('I was one of two people.') === 'I was one of two people.');
}
check('speakable: plain spaces, hyphens, no markdown', A.speakable('I took tram\u202f9, 19:40\u201120:45, saw *The Glass Orchard*.') === 'I took tram 9, 19:40-20:45, saw The Glass Orchard.');
{ // 2026-12-19 harness transcripts: check-in tails, glued em dashes, times said with the wrong detail
  check('speakable: drops a check-in tail', A.speakable('I paid by card at 19:20-does that answer your question?') === 'I paid by card at 19:20.'
    && A.speakable('It was dry - does that help clarify?') === 'It was dry.' && A.speakable('I cycled there, does that sound right?') === 'I cycled there.');
  check('speakable: keeps a real question and a lone question', A.speakable('Why does it matter?') === 'Why does it matter?' && A.speakable('Does that help?') === 'Does that help?');
  check('speakable: em dash is a pause, en dash between times is "to"', A.speakable('the Lantern Cinema\u2014no rain at all') === 'the Lantern Cinema, no rain at all' && A.speakable('19:40\u201320:45') === '19:40 to 20:45');
  const c2 = A.generateCase(2); // film 21:00 (arrived 20:50), tram 9 at 19:25 and 22:40, card 19:20 and 23:05
  check('guard: right film start passes', A.guardReply(c2, 'I saw The Glass Orchard, which began at 21:00.').ok);
  check('guard: film start = arrival time is caught', !A.guardReply(c2, 'I saw The Glass Orchard; it started at 20:50.').ok);
  check('guard: tram at the time of another trip is caught', !A.guardReply(c2, 'I took tram 9 at 20:30.').ok && A.guardReply(c2, 'I took tram 9 at 22:40 and paid by card at 23:05.').ok);
  check('guard: card payment at a non-payment time is caught', !A.guardReply(c2, 'I paid for my drink by card at 20:30.').ok);
  check('guard: a start time of something else is not a film start', A.guardReply(c2, 'From 20:50 to 22:40 I was at the Lantern Cinema. The library visit started at 19:40.').ok);
  check('brief: flat denial + no check-in tails', /deny it flatly/.test(A.suspectBrief(c2)) && /does that answer your question/.test(A.suspectBrief(c2)));
}
check('times after midnight belong to the same evening', A.timesIn('until 00:05')[0] === 1445 && A.timesIn('12:05 am')[0] === 1445 && A.timesIn('8:05 pm')[0] === 1205);
// invented trips (live site 2026-12-23: 'How did you get home?' -> 'I cycled home.')
for (const bad of ['I cycled home.', 'I walked straight home.', 'After that I took the last tram home.', 'I went home by bike.', 'I rode my bike back home.', 'I got a taxi.', 'I went there by car.', 'I drove over.'])
  check(`guard: invented trip is caught: ${bad}`, !A.guardReply(c, bad).ok);
for (const good of ['Then I went home.', "I don't remember how I got home.", 'I did not take a taxi, detective.', 'I left home and walked over.', "I didn't cycle home."])
  check(`guard: no false alarm: ${good}`, A.guardReply(c, good).ok, A.guardReply(c, good).problems.join());
{
  let wrong = 0, falseAlarms = 0;
  const say = { walk: (p) => `I walked to ${p}.`, bike: (p) => `I cycled over to ${p}.`, tram: (p) => `I took the tram to ${p}.` };
  for (let n = 1; n <= 365; n++) {
    const k = A.generateCase(n);
    for (const s of k.timeline) for (const m of Object.keys(say)) {
      const ok = A.guardReply(k, say[m](s.place)).ok;
      if (m === s.travel.mode && !ok) falseAlarms++;
      if (m !== s.travel.mode && ok) wrong++;
    }
    if (!A.guardReply(k, k.timeline.map((s) => A.segmentStory(s)).join(' ')).ok) falseAlarms++;
  }
  check('guard: wrong way of travelling caught, right one passes, 365 cases', wrong === 0 && falseAlarms === 0, `${wrong} missed, ${falseAlarms} false alarms`);
}
{
  const c3 = A.generateCase(3);
  check('guard: tram named, last stretch on foot passes', A.guardReply(c3, 'I caught tram 7 at 20:15, walked to the Odeon Rex and watched The Glass Orchard.').ok);
}
check('guard passes "I don\'t remember"', A.guardReply(c, "I don't remember, detective. Why does it matter?").ok);

// 10b. The reply as an answer to its question: wrong alibi for the theft time, and 'I do not remember' about the account itself.
{
  const c1 = A.generateCase(1); // theft ~19:45 = Café Morello; the last place is the Lantern Cinema
  const kind = (k, q, r) => (A.questionProblem(k, q, r) || {}).kind;
  const take = "Did you take the harbour master's logbook?";
  check('alibi: live reply 2026-12-24 is caught', kind(c1, 'Did you take the logbook?', 'I was at the Lantern Cinema during that time.') === 'alibi');
  check('alibi: right place, plain denial and a full list pass', !kind(c1, take, 'No. I was at Café Morello.') && !kind(c1, take, 'No, I did not.') && !kind(c1, take, 'No. I was at Café Morello, then the Lantern Cinema.'));
  check('alibi: where were you at a time', kind(c1, 'Where were you at 22:00?', 'At Café Morello.') === 'alibi' && !kind(c1, 'Where were you at 22:00?', 'At the Lantern Cinema.') && kind(c1, 'Where were you when the logbook vanished?', 'At the Lantern Cinema.') === 'alibi');
  for (const [q, r] of [['Which tram did you take to the Lantern Cinema?', 'Tram 9 to the Lantern Cinema.'], ['Where did you go after the theft?', 'To the Lantern Cinema.'], ['Did you see the logbook at the cinema?', 'No, I was at the Lantern Cinema for the film.']])
    check(`alibi: no false alarm: ${q}`, !kind(c1, q, r));
  const idk = 'I do not remember.';
  check('amnesia: about the account is caught', kind(c1, 'After home, where did you go, and how did you get there?', idk) === 'amnesia' && kind(c1, 'After Café Morello, where did you go?', idk) === 'amnesia' && kind(c1, 'What did you buy at the night market stalls?', idk) === 'amnesia');
  check('amnesia: beyond the account stays allowed', ['How did you get home?', 'After the Lantern Cinema, where did you go?', 'What time did you get home?', 'Did you run into anyone else you know that night?', 'How did you get home from the Lantern Cinema?', 'When did you leave the Lantern Cinema to go home?'].every((q) => !kind(c1, q, idk)));
  let bad = 0;
  for (let n = 1; n <= 365; n++) {
    const k = A.generateCase(n), at = A.whereAt(k, k.crimeAt), q = `Be honest with me. Did you take ${k.object}?`;
    if (!at || !A.suspectBrief(k).includes(`you were ${at.text}`)) { bad++; continue; }
    for (const s of k.timeline) if ((kind(k, q, `No, I did not. I was at ${s.place}.`) !== 'alibi') !== at.places.includes(s.place)) bad++;
    const wrong = k.timeline.find((s) => !at.places.includes(s.place));
    const safe = A.questionProblem(k, q, `No. I was at ${wrong.place}.`).safe;
    if (!A.guardReply(k, safe).ok || kind(k, q, safe)) bad++;
    k.timeline.forEach((s, i) => { if (kind(k, `After ${i ? k.timeline[i - 1].place : 'home'}, where did you go, and how did you get there?`, idk) !== 'amnesia') bad++;
      if (A.questionProblem(k, `Where were you at ${A.fmt(Math.round((s.start + s.end) / 2))}?`, A.segmentStory(s))) bad++; });
  }
  check('alibi + amnesia rules, 365 cases', bad === 0, `${bad} wrong`);
}

// 11. Speed: building a case must be instant for a phone call.
const t0 = Date.now(); for (let n = 1000; n < 1200; n++) A.generateCase(n);
const ms = (Date.now() - t0) / 200;
check('case build < 5 ms', ms < 5, ms.toFixed(2) + ' ms');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
