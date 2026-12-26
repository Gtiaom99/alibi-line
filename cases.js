// Alibi Line — daily case generator + consistency layer.
// One case per day, the same for everyone. A suspect tells the story of their evening (a timeline of places,
// trams, purchases, people, a film). The detective's dossier lists 6 public facts about the city that evening.
// Exactly ONE fact contradicts exactly ONE part of the suspect's story: that is the lie the player must find.
// "Solvable by construction": the lie is planted on purpose, every other fact is generated to agree with the story
// (often as a near miss: same place or tram line, different time), and every case is re-checked by evaluating every
// fact against every part of the story (verify()).
'use strict';

const EPOCH = Date.UTC(2027, 0, 1); // case #1 = 1 Jan 2027

// ---------- seeded random ----------
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function makeRng(seed) {
  const r = mulberry32(seed);
  const rng = () => r();
  rng.int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1)); // inclusive
  rng.pick = (arr) => arr[Math.floor(r() * arr.length)];
  rng.shuffle = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  return rng;
}

// ---------- the fictional city ----------
const DISTRICTS = ['Old Harbour', 'Hillside', 'Market Quarter', 'Riverside'];
const PLACES = [
  { name: 'the Lantern Cinema', type: 'cinema', district: 'Market Quarter' },
  { name: 'the Odeon Rex', type: 'cinema', district: 'Riverside' },
  { name: 'Café Morello', type: 'cafe', district: 'Old Harbour' },
  { name: 'the Blue Anchor pub', type: 'cafe', district: 'Old Harbour' },
  { name: 'Bar Selene', type: 'cafe', district: 'Hillside' },
  { name: 'Fratelli Bakery', type: 'shop', district: 'Market Quarter', items: ['almond croissants', 'a sourdough loaf', 'cannoli'] },
  { name: 'Page & Pine bookshop', type: 'shop', district: 'Hillside', items: ['a crime novel', 'a city map', 'a birthday card'] },
  { name: 'Corner Pharmacy', type: 'shop', district: 'Riverside', items: ['cough syrup', 'plasters', 'sun cream'] },
  { name: 'the night market stalls', type: 'shop', district: 'Riverside', items: ['grilled corn', 'a scarf', 'fresh figs'] },
  { name: 'the public library', type: 'other', district: 'Hillside', activity: 'reading in the study room' },
  { name: 'Iron Works gym', type: 'other', district: 'Market Quarter', activity: 'doing a spin class' },
  { name: 'the Suds laundromat', type: 'other', district: 'Riverside', activity: 'waiting for a wash to finish' },
  { name: 'the harbour chess club', type: 'other', district: 'Old Harbour', activity: 'playing two games of chess' },
];
const TRAM_LINES = [2, 4, 7, 9];
const PEOPLE = ['Marta Ruiz', 'Dev Okafor', 'Lena Hart', 'Tomás Vidal', 'Ines Park', 'Hugo Brandt', 'Sana Mirza', 'Oskar Lind'];
const FILMS = ['The Glass Orchard', 'Midnight Ferry', 'A Quiet Engine', 'Nine Lanterns', 'The Salt Road'];
const SUSPECTS = [
  { name: 'Vincent Moro', role: 'the museum night guard', manner: 'calm, overly precise, a little smug' },
  { name: 'Clara Bellweather', role: 'the gallery owner', manner: 'charming, talks too much, changes subject' },
  { name: 'Rafael Quint', role: 'the art restorer', manner: 'nervous, polite, sometimes asks why the detective wants to know' },
  { name: 'Nadia Ferro', role: 'the auction clerk', manner: 'curt, impatient, defensive' },
  { name: 'Felix Achterberg', role: 'the security consultant', manner: 'friendly, jokey, evasive about times' },
  { name: 'Greta Solari', role: 'the curator', manner: 'cold, formal, corrects your grammar' },
];
const OBJECTS = ['the Saffron Diadem', 'a Vermeer sketch', 'the harbour master\'s logbook', 'the jade chess set', 'a signed first edition'];
const CRIME_SCENES = ['the City Museum', 'the Harbour Gallery', 'the Old Customs House', 'the auction house'];

// ---------- time helpers ----------
const fmt = (m) => { m = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
const overlap = (a1, a2, b1, b2) => a1 < b2 && b1 < a2;
const r5 = (m) => Math.round(m / 5) * 5;

// ---------- the suspect's evening (timeline) ----------
// segment: { start, end, place, activity, travel: {mode, line?, depart, arrive}, details: [...] }
// details: {kind:'film', title, startsAt} | {kind:'bought', item, at} | {kind:'card', at} | {kind:'met', person}
//          | {kind:'weather', at, said:'dry'|'raining'}   (weather is told about the walk/bike ride to the place)
function makeTimeline(rng, rain) {
  const cinema = rng.pick(PLACES.filter((p) => p.type === 'cinema'));
  const shop = rng.pick(PLACES.filter((p) => p.type === 'shop'));
  const cafe = rng.pick(PLACES.filter((p) => p.type === 'cafe'));
  const other = rng.pick(PLACES.filter((p) => p.type === 'other'));
  const order = rng.shuffle([cinema, shop, cafe, other]);
  const people = rng.shuffle(PEOPLE);
  const segs = [];
  let t = r5(rng.int(1080, 1110)); // leaves home 18:00–18:30
  let modes = rng.shuffle(['tram', 'tram', 'walk', 'bike']);
  if (!modes.slice(0, 4).includes('walk') && !modes.includes('bike')) modes[3] = 'walk';
  order.forEach((place, i) => {
    const mode = modes[i];
    const depart = t;
    const arrive = depart + r5(rng.int(10, 20));
    const travel = { mode, depart, arrive };
    if (mode === 'tram') travel.line = rng.pick(TRAM_LINES);
    let dur;
    const details = [];
    if (place.type === 'cinema') {
      const startsAt = arrive + 10;
      dur = 110;
      details.push({ kind: 'film', title: rng.pick(FILMS), startsAt });
    } else if (place.type === 'shop') {
      dur = r5(rng.int(20, 35));
      const at = arrive + 10;
      details.push({ kind: 'bought', item: rng.pick(place.items), at });
      details.push({ kind: 'card', at });
    } else if (place.type === 'cafe') {
      dur = r5(rng.int(45, 70));
      details.push({ kind: 'met', person: people[0] });
      details.push({ kind: 'card', at: arrive + dur - 5 });
    } else {
      dur = r5(rng.int(40, 60));
    }
    if (mode !== 'tram') details.push({ kind: 'weather', at: depart, until: arrive, said: rainedOn(rain, depart, arrive) ? 'raining' : 'dry' });
    const activity = place.type === 'cinema' ? `watching ${details[0].title}` : place.type === 'shop' ? `buying ${details[0].item}`
      : place.type === 'cafe' ? `having a drink with ${people[0]}` : place.activity;
    segs.push({ start: arrive, end: arrive + dur, place: place.name, district: place.district, activity, travel, details });
    t = arrive + dur;
  });
  return segs;
}
// A walk or ride is wet if any minute of it falls in the downpour (a "dry, not a drop" walk that ends after the rain
// started is a contradiction). Edge: rain from 19:30 and a walk arriving 19:30 is dry.
const rainedOn = (rain, from, to) => overlap(from, to, rain.from, rain.to);
// Trips that start or end within 5 minutes of the rain starting/stopping make the answer arguable: rejected in generateCase.
const nearRainEdge = (rain, from, to) => [rain.from, rain.to].some((e) => e > from - 5 && e < to + 5);

// ---------- fact types ----------
// Each type: violations(fact, timeline) -> [segIndex...]; lie(timeline, rng, world) -> {fact, seg, mutate?} | null;
// truth(timeline, rng, world) -> fact | null (consistent with the timeline; near miss when possible).
const placeByName = (n) => PLACES.find((p) => p.name === n);
const FACTS = {
  closure: {
    violations: (f, tl) => tl.map((s, i) => (s.place === f.place && overlap(s.start, s.end, f.from, f.to) ? i : -1)).filter((i) => i >= 0),
    text: (f) => `${cap(f.place)} ${/stalls$/.test(f.place) ? 'were' : 'was'} closed from ${fmt(f.from)} to ${fmt(f.to)} (${f.why}).`,
    lie(tl, rng) {
      const i = rng.int(0, tl.length - 1); const s = tl[i];
      const from = r5(rng.int(s.start - 30, s.start + 5)); const to = from + r5(rng.int(60, 120));
      return { fact: { type: 'closure', place: s.place, from, to, why: rng.pick(WHY_CLOSED) }, seg: i };
    },
    truth(tl, rng) {
      const s = rng.pick(tl);
      // near miss: closed until shortly before they arrived, or from shortly after they left
      if (rng() < 0.5 && s.start - 1050 >= 40) return { type: 'closure', place: s.place, from: r5(s.start - rng.int(90, 120)), to: r5(s.start - rng.int(5, 25)), why: rng.pick(WHY_CLOSED) };
      return { type: 'closure', place: s.place, from: r5(s.end + rng.int(5, 25)), to: r5(s.end + rng.int(90, 150)), why: rng.pick(WHY_CLOSED) };
    },
  },
  tram: {
    violations: (f, tl) => tl.map((s, i) => (s.travel.mode === 'tram' && s.travel.line === f.line && overlap(s.travel.depart, s.travel.arrive, f.from, f.to) ? i : -1)).filter((i) => i >= 0),
    text: (f) => `No tram ${f.line} ran between ${fmt(f.from)} and ${fmt(f.to)} (${f.why}).`,
    lie(tl, rng) {
      const idx = tl.map((s, i) => i).filter((i) => tl[i].travel.mode === 'tram');
      if (!idx.length) return null;
      const i = rng.pick(idx); const s = tl[i];
      const from = r5(s.travel.depart - rng.int(20, 60)); const to = r5(s.travel.arrive + rng.int(10, 45));
      return { fact: { type: 'tram', line: s.travel.line, from, to, why: rng.pick(WHY_TRAM) }, seg: i };
    },
    truth(tl, rng) {
      const trams = tl.filter((s) => s.travel.mode === 'tram');
      if (trams.length && rng() < 0.75) {
        const s = rng.pick(trams);
        const after = Math.max(...tl.filter((x) => x.travel.mode === 'tram' && x.travel.line === s.travel.line).map((x) => x.travel.arrive));
        const from = r5(after + rng.int(10, 40));
        return { type: 'tram', line: s.travel.line, from, to: from + r5(rng.int(60, 120)), why: rng.pick(WHY_TRAM) };
      }
      const used = new Set(trams.map((s) => s.travel.line));
      const free = TRAM_LINES.filter((l) => !used.has(l));
      const from = r5(rng.int(1110, 1260));
      return { type: 'tram', line: rng.pick(free), from, to: from + r5(rng.int(60, 120)), why: rng.pick(WHY_TRAM) };
    },
  },
  rain: {
    // the rain fact is the world's weather: any weather remark that disagrees with it breaks it
    violations: (f, tl) => tl.map((s, i) => (s.details.some((d) => d.kind === 'weather' && (d.said === 'raining') !== rainedOn(f, d.at, d.until)) ? i : -1)).filter((i) => i >= 0),
    text: (f) => `It was dry all evening except for a heavy downpour across the whole city from ${fmt(f.from)} to ${fmt(f.to)}.`,
    lie(tl, rng, world) {
      const idx = tl.map((s, i) => i).filter((i) => tl[i].details.some((d) => d.kind === 'weather'));
      if (!idx.length) return null;
      const i = rng.pick(idx);
      return { fact: { type: 'rain', from: world.rain.from, to: world.rain.to }, seg: i,
        mutate: (t) => { const d = t[i].details.find((x) => x.kind === 'weather'); d.said = d.said === 'dry' ? 'raining' : 'dry'; } };
    },
    truth: (tl, rng, world) => ({ type: 'rain', from: world.rain.from, to: world.rain.to }),
  },
  power: {
    violations: (f, tl) => tl.map((s, i) => (s.district === f.district && s.details.some((d) => d.kind === 'card' && d.at >= f.from && d.at < f.to) ? i : -1)).filter((i) => i >= 0),
    text: (f) => `A power cut hit the ${f.district} district from ${fmt(f.from)} to ${fmt(f.to)}: no card payments worked there.`,
    lie(tl, rng) {
      const idx = tl.map((s, i) => i).filter((i) => tl[i].details.some((d) => d.kind === 'card'));
      if (!idx.length) return null;
      const i = rng.pick(idx); const at = tl[i].details.find((d) => d.kind === 'card').at;
      const from = r5(at - rng.int(10, 40));
      return { fact: { type: 'power', district: tl[i].district, from, to: from + r5(rng.int(50, 90)) }, seg: i };
    },
    truth(tl, rng) {
      const cards = tl.filter((s) => s.details.some((d) => d.kind === 'card'));
      const s = rng.pick(cards);
      const ats = tl.filter((x) => x.district === s.district).flatMap((x) => x.details.filter((d) => d.kind === 'card').map((d) => d.at));
      const before = Math.min(...ats);
      const to = r5(before - rng.int(5, 20));
      return { type: 'power', district: s.district, from: to - r5(rng.int(40, 70)), to };
    },
  },
  away: {
    violations: (f, tl) => tl.map((s, i) => (s.details.some((d) => d.kind === 'met' && d.person === f.person) ? i : -1)).filter((i) => i >= 0),
    text: (f) => `${f.person} spent the whole evening ${f.where}; the record is confirmed.`,
    lie(tl, rng) {
      const i = tl.findIndex((s) => s.details.some((d) => d.kind === 'met'));
      if (i < 0) return null;
      return { fact: { type: 'away', person: tl[i].details.find((d) => d.kind === 'met').person, where: rng.pick(WHERE_AWAY) }, seg: i };
    },
    truth(tl, rng) {
      const met = new Set(tl.flatMap((s) => s.details.filter((d) => d.kind === 'met').map((d) => d.person)));
      return { type: 'away', person: rng.pick(PEOPLE.filter((p) => !met.has(p))), where: rng.pick(WHERE_AWAY) };
    },
  },
  soldout: {
    violations: (f, tl) => tl.map((s, i) => (s.place === f.place && s.details.some((d) => d.kind === 'bought' && d.item === f.item && d.at >= f.at) ? i : -1)).filter((i) => i >= 0),
    text: (f) => `${cap(f.place)} had sold ${/stalls$/.test(f.place) ? 'their' : 'its'} last ${stripArticle(f.item)} by ${fmt(f.at)}; none were left after that.`,
    lie(tl, rng) {
      const i = tl.findIndex((s) => s.details.some((d) => d.kind === 'bought'));
      if (i < 0) return null;
      const b = tl[i].details.find((d) => d.kind === 'bought');
      return { fact: { type: 'soldout', place: tl[i].place, item: b.item, at: r5(b.at - rng.int(15, 60)) }, seg: i };
    },
    truth(tl, rng) {
      const s = tl.find((x) => x.details.some((d) => d.kind === 'bought'));
      const b = s.details.find((d) => d.kind === 'bought');
      if (rng() < 0.6) return { type: 'soldout', place: s.place, item: b.item, at: r5(b.at + rng.int(10, 40)) };
      const other = placeByName(s.place).items.filter((x) => x !== b.item);
      return { type: 'soldout', place: s.place, item: rng.pick(other), at: r5(b.at - rng.int(15, 60)) };
    },
  },
  film: {
    violations: (f, tl) => tl.map((s, i) => (s.place === f.place && s.details.some((d) => d.kind === 'film' && (d.title !== f.title || d.startsAt !== f.startsAt)) ? i : -1)).filter((i) => i >= 0),
    text: (f) => `${cap(f.place)} showed one film that evening: ${f.title}, a single screening starting at ${fmt(f.startsAt)}.`,
    lie(tl, rng) {
      const i = tl.findIndex((s) => s.details.some((d) => d.kind === 'film'));
      if (i < 0) return null;
      const d = tl[i].details.find((x) => x.kind === 'film');
      if (rng() < 0.5) return { fact: { type: 'film', place: tl[i].place, title: d.title, startsAt: d.startsAt + rng.pick([-90, -75, 60, 75, 90]) }, seg: i };
      return { fact: { type: 'film', place: tl[i].place, title: rng.pick(FILMS.filter((x) => x !== d.title)), startsAt: d.startsAt }, seg: i };
    },
    truth(tl) {
      const s = tl.find((x) => x.details.some((d) => d.kind === 'film'));
      const d = s.details.find((x) => x.kind === 'film');
      return { type: 'film', place: s.place, title: d.title, startsAt: d.startsAt };
    },
  },
};
const WHY_CLOSED = ['a burst water pipe', 'a staff meeting', 'a gas leak inspection', 'a private party'];
const WHY_TRAM = ['a broken overhead wire', 'a signal fault', 'a protest march on the tracks'];
const WHERE_AWAY = ['on the night ferry to Calvi', 'in hospital after a cycling accident', 'at a wedding three hours away', 'working a double shift at the airport'];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const stripArticle = (s) => s.replace(/^(a|an) /, '');

// ---------- case assembly ----------
function caseNumberFor(date) {
  const d = typeof date === 'string' ? new Date(date + 'T00:00:00Z') : date;
  return Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - EPOCH) / 86400000) + 1;
}

function generateCase(caseNo) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const rng = makeRng((caseNo * 7919 + attempt * 104729) >>> 0);
    const rainFrom = r5(rng.int(1110, 1290));
    const world = { rain: { from: rainFrom, to: rainFrom + r5(rng.int(30, 75)) } };
    const timeline = makeTimeline(rng, world.rain);
    if (timeline.some((s) => s.details.some((d) => d.kind === 'weather' && nearRainEdge(world.rain, d.at, d.until)))) continue;
    const lieType = rng.pick(Object.keys(FACTS));
    const planted = FACTS[lieType].lie(timeline, rng, world);
    if (!planted) continue;
    if (planted.mutate) planted.mutate(timeline);
    const others = rng.shuffle(Object.keys(FACTS).filter((k) => k !== lieType)).slice(0, 5);
    const facts = [planted.fact, ...others.map((k) => FACTS[k].truth(timeline, rng, world))];
    if (facts.some((f) => !f)) continue;
    const dossier = rng.shuffle(facts).map((f, i) => ({ id: i + 1, ...f, text: FACTS[f.type].text(f) }));
    const c = {
      caseNo,
      suspect: rng.pick(SUSPECTS),
      object: rng.pick(OBJECTS),
      scene: rng.pick(CRIME_SCENES),
      crimeAt: r5(rng.int(timeline[1].start, timeline[2].end)),
      timeline,
      dossier,
      solution: { factId: dossier.find((f) => f === planted.fact || (f.type === planted.fact.type && sameFact(f, planted.fact))).id, segment: planted.seg },
    };
    if (verify(c).ok) return c;
  }
  throw new Error('could not build case ' + caseNo);
}
const sameFact = (a, b) => Object.keys(b).every((k) => k === 'text' || k === 'id' || a[k] === b[k]);

// Every fact checked against every segment: exactly one broken pair, and it is the planted one.
function verify(c) {
  const broken = [];
  for (const f of c.dossier) for (const i of FACTS[f.type].violations(f, c.timeline)) broken.push({ factId: f.id, segment: i });
  const ok = broken.length === 1 && broken[0].factId === c.solution.factId && broken[0].segment === c.solution.segment;
  return { ok, broken };
}

// ---------- what each side sees ----------
function premise(c) {
  return `Case #${c.caseNo}. Around ${fmt(c.crimeAt)} last night, ${c.object} vanished from ${c.scene}. ` +
    `${c.suspect.name}, ${c.suspect.role}, says they were nowhere near it all evening.`;
}
function publicDossier(c) { // shown to the player: no answers
  return { caseNo: c.caseNo, premise: premise(c), suspect: { name: c.suspect.name, role: c.suspect.role }, facts: c.dossier.map((f) => ({ id: f.id, text: f.text })) };
}
function segmentStory(s) {
  const how = s.travel.mode === 'tram' ? `took tram ${s.travel.line} at ${fmt(s.travel.depart)}`
    : s.travel.mode === 'walk' ? `walked over, leaving at ${fmt(s.travel.depart)}` : `cycled over, leaving at ${fmt(s.travel.depart)}`;
  const parts = [`From ${fmt(s.start)} to ${fmt(s.end)} I was at ${s.place} (${s.district}), ${s.activity}. I ${how}.`];
  for (const d of s.details) {
    if (d.kind === 'film') parts.push(`The film was ${d.title}; it started at ${fmt(d.startsAt)}.`);
    if (d.kind === 'bought') parts.push(`I bought ${d.item} at ${fmt(d.at)}.`);
    if (d.kind === 'card') parts.push(`I paid by card at ${fmt(d.at)}.`);
    if (d.kind === 'met') parts.push(`I was with ${d.person} the whole time.`);
    if (d.kind === 'weather') parts.push(d.said === 'raining' ? 'It was pouring with rain on the way.' : 'It was dry on the way, not a drop.');
  }
  return parts.join(' ');
}
const last = (c) => c.timeline[c.timeline.length - 1];
// Where the account puts the suspect at a given minute: a place, or on the way between two. null = outside the account.
function whereAt(c, t) {
  const tl = c.timeline;
  if (t < tl[0].travel.depart || t > last(c).end) return null;
  for (let i = 0; i < tl.length; i++) {
    const s = tl[i];
    if (t >= s.start && t <= s.end) return { places: tl.filter((x) => t >= x.start - 5 && t <= x.end + 5).map((x) => x.place), text: `at ${s.place}` };
    if (t < s.start) return { places: i ? [tl[i - 1].place, s.place] : [s.place], text: i ? `on your way from ${tl[i - 1].place} to ${s.place}` : `on your way to ${s.place}` };
  }
  return null;
}
function suspectBrief(c) { // hidden system prompt material for the voice model
  return [
    `You are ${c.suspect.name}, ${c.suspect.role}. Manner: ${c.suspect.manner}.`,
    `You are on the phone with a detective about ${premise(c)}`,
    'Your account of the evening (stick to it exactly; it is the only version you know):',
    ...c.timeline.map((s) => '- ' + segmentStory(s)),
    'Rules: never invent places, people, tram lines, films, purchases or times that are not in your account. If asked about',
    'anything else, say you do not remember or it was not important. Never admit lying. Keep answers under 3 sentences.',
    // The first version of this rule ('Your account ends at the last place. If asked how or when you got home, ...') made the
    // model answer 'I do not remember' to 'After home, where did you go?' in 5 of 5 cases (run 51628442572, 2026-12-24).
    `You remember every part of this account clearly. It begins when you left home for ${c.timeline[0].place} at ${fmt(c.timeline[0].travel.depart)}: if asked where you went after home, or after any place in it, tell that part, with how you got there.`,
    `Only what came after ${last(c).place} is a blank: if asked about your way back home at the end of the night, or anything later than ${fmt(last(c).end)}, say you do not remember.`,
    // gpt-oss-120b ended all 12 answers of case 2 with '-does that answer your question?' (Groq run 2026-12-19): forbid it.
    'Do not end your answers by checking on the detective (no "does that answer your question?", "does that help?").',
    // 'I do not remember taking the logbook' (same run) sounds like a half-confession: a guilty-sounding denial.
    `If the detective asks whether you took ${c.object} or had anything to do with it, deny it flatly: say no, you did not, and that around ${fmt(c.crimeAt)} you were ${whereAt(c, c.crimeAt).text}. Name no other place in that answer. Never say you do not remember doing it.`,
  ].join('\n');
}

// ---------- consistency layer for the voice model's replies ----------
// Flags a reply that mentions a city entity or a clock time that is not in the suspect's account, so the server can
// ask the model again instead of letting it create a second, accidental lie (which would make the case unsolvable).
const ENTITIES = [
  ...PLACES.map((p) => ({ key: p.name.replace(/^the /, ''), kind: 'place' })),
  ...PEOPLE.map((p) => ({ key: p, kind: 'person' })), ...PEOPLE.map((p) => ({ key: p.split(' ')[0], kind: 'person' })),
  ...FILMS.map((f) => ({ key: f, kind: 'film' })),
  ...PLACES.flatMap((p) => (p.items || []).map((it) => ({ key: stripArticle(it), kind: 'item' }))),
];
function storyText(c) { return c.timeline.map(segmentStory).join(' '); }
function storyTimes(c) {
  const ts = new Set();
  for (const s of c.timeline) {
    [s.start, s.end, s.travel.depart, s.travel.arrive].forEach((t) => ts.add(t));
    s.details.forEach((d) => { if (d.at != null) ts.add(d.at); if (d.startsAt != null) ts.add(d.startsAt); });
  }
  ts.add(c.crimeAt);
  return [...ts];
}
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
function timesIn(text) {
  const out = []; const t = speakable(text).toLowerCase();
  const h = (x) => (WORDNUM[x] || parseInt(x, 10));
  const eve = (hh) => (hh < 12 ? hh + 12 : hh) * 60;
  let m;
  const re1 = /\b(\d{1,2})[:.](\d{2})\s*(am|pm)?\b/g;
  while ((m = re1.exec(t))) { const hh = +m[1], am = m[3] === 'am';
    // after midnight = the same evening, counted on from 24:00 like the timeline does ('00:05' was read as 12:05, case 215)
    out.push(((hh === 0 || (am && hh === 12)) ? 24 : am ? hh + 24 : hh < 12 ? hh + 12 : hh) * 60 + +m[2]); }
  const W = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
  for (const [re, f] of [
    [new RegExp(`half past ${W}`, 'g'), (x) => eve(h(x)) + 30],
    [new RegExp(`quarter past ${W}`, 'g'), (x) => eve(h(x)) + 15],
    [new RegExp(`quarter to ${W}`, 'g'), (x) => eve(h(x)) - 15],
    [new RegExp(`\\b${W} o'?clock`, 'g'), (x) => eve(h(x))],
    [new RegExp(`(?<![:.\\d])\\b(\\d{1,2})\\s*pm\\b`, 'g'), (x) => eve(+x)],
  ]) while ((m = re.exec(t))) out.push(f(m[1]));
  return out;
}
// Model text -> plain spoken text. Real models write 'tram\u202f9', '19:40\u201120:45' and *film titles*: unusual
// spaces/hyphens hid a tram line from the guard (2026-12-19 run, case 1), and markdown would be read aloud by the voice.
// 'tram nine' -> 'tram 9': qwen3.8 writes tram numbers as words (Groq run 2026-12-19, case 6), and the guard only knew digits,
// so an invented 'tram five' slipped through while 'tram 5' was caught. The voice reads 'tram 9' the same way.
const NUMWORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const TRAM_WORD = new RegExp(`\\b(trams?|line|number)(\\s+(?:number\\s+|no\\.?\\s*)?)(${NUMWORDS.join('|')})\\b`, 'gi');
// A tail that checks on the detective ('-does that answer your question?', ' - does that help?'): gpt-oss-120b added one to
// every answer in case 2 (Groq run 2026-12-19). Dropped when something is left before it.
const CHECK_TAIL = /[\s,;:-]*\b(?:does|did|is|was|would|will|can|could|has|do)\s+(?:that|this|it|anything)\s+(?:\w+\s+){0,3}?(?:answer|help|cover|clear|fit|give|address|explain|satisfy|work|make sense|clarify|line up|sound|seem|match)\b[^?.!]*\?\s*$/i;
function speakable(text) {
  let s = String(text == null ? '' : text)
    .replace(TRAM_WORD, (m, w, sp, n) => w + sp + NUMWORDS.indexOf(n.toLowerCase()))
    .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, ' ')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    // en/em dashes: '19:40\u201320:45' is a range ('to'); between words they are pauses, and the old '-' glued words
    // together ('Cinema-no rain at all'), which a voice reads as one word.
    .replace(/(\d)\s*[\u2013\u2014\u2015]\s*(\d)/g, '$1 to $2')
    .replace(/\s*[\u2013\u2014\u2015]\s*/g, ', ')
    .replace(/[\u2010-\u2012\u2212]/g, '-')
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .replace(/[*_`#]+/g, '')
    .replace(/([a-z][.!?])(?=[A-Z][a-z' ])/g, '$1 ') // 'on Riverside.I bought' (real reply 2026-12-23)
    .replace(/[ \t]+/g, ' ').trim();
  const cut = s.replace(CHECK_TAIL, '');
  if (cut !== s && /[a-z0-9]/i.test(cut)) s = cut.replace(/[\s,;:-]+$/, '') + (/[.!?]$/.test(cut.trim()) ? '' : '.');
  return s.replace(/,\s*,/g, ',').replace(/,\s*([.!?])/g, '$1').replace(/^,\s*/, '');
}

// A time can exist in the account and still be wrong where it is said: 'the film started at 21:50' (21:50 = arrival) or a
// tram taken at the time of another trip passed the old guard, which only asked 'is this time anywhere in the account?'
// (gap seen 2026-12-19). These checks tie a time to the detail it is said with, per clause, within 5 minutes.
const T_AFTER = '(?:at|around|about|by|just after|just before|shortly after)?\\s*(?:about\\s+|around\\s+)?';
const T_WORD = "(\\d{1,2}[:.]\\d{2}\\s*(?:am|pm)?|\\d{1,2}\\s*pm|(?:half past|quarter past|quarter to) \\w+|\\w+ o'?clock)";
const near = (tm, list, tol = 5) => list.some((k) => Math.abs(k - tm) <= tol);
function contextTimeProblems(c, reply) {
  const out = [];
  const det = (k) => c.timeline.flatMap((s) => s.details.filter((d) => d.kind === k));
  const films = det('film').map((d) => d.startsAt);
  const cards = det('card').map((d) => d.at);
  const low = speakable(reply).toLowerCase();
  for (const sentence of low.split(/[.!?](?:\s|$)/)) {
    // film start: 'it started at 21:50', 'the screening began at 21:15' (only in a sentence about the film)
    const isFilm = /\b(film|movie|screening|showing)\b/.test(sentence) || FILMS.some((f) => sentence.includes(f.toLowerCase()));
    if (isFilm) {
      for (const m of sentence.matchAll(new RegExp(`\\b(?:start(?:ed|s|ing)?|began|begins?|beginning|kicked off)\\s+${T_AFTER}${T_WORD}`, 'g'))) {
        const tm = timesIn(m[1])[0];
        if (tm != null && !(films.length ? near(tm, films) : true)) out.push(`time in wrong place: film start ${fmt(tm)}`);
      }
    }
  }
  for (const clause of low.split(/[.;!?](?:\s|$)|,\s*(?:then|and then|after that)\b/)) {
    // tram: 'took tram 9 at 19:25' must be the departure of a tram 9 trip
    for (const m of clause.matchAll(new RegExp(`\\btram (?:line |number )?(\\d+)\\s+${T_AFTER}${T_WORD}`, 'g'))) {
      const tm = timesIn(m[2])[0];
      const deps = c.timeline.filter((s) => s.travel.line === +m[1]).map((s) => s.travel.depart);
      if (tm != null && deps.length && !near(tm, deps)) out.push(`time in wrong place: tram ${m[1]} at ${fmt(tm)}`);
    }
    // card payment: 'paid by card at 20:40' must be a card payment time
    for (const m of clause.matchAll(new RegExp(`\\bpaid (?:\\w+ ){0,4}?by card\\s+${T_AFTER}${T_WORD}`, 'g'))) {
      const tm = timesIn(m[1])[0];
      if (tm != null && cards.length && !near(tm, cards)) out.push(`time in wrong place: card payment ${fmt(tm)}`);
    }
  }
  return out;
}
// How the suspect travelled: 'How did you get home?' -> 'I cycled home.' passed the guard on the live site (2026-12-23). The
// account ends at the last place, so any way of getting home is invented; so are vehicles that are never in an account, and
// a real trip told with the wrong mode ('I walked to X' when it was a tram). Plain 'then I went home' stays allowed.
const RIDE = "(?:walk(?:ed|ing)?|cycl(?:ed|ing|e)|bik(?:ed|ing|e)|rode|drove|(?:took|caught|got|hopped on|jumped on|grabbed)\\s+(?:the|a|an|my)?\\s*(?:last\\s+|next\\s+|night\\s+)?(?:tram(?:\\s+(?:line\\s+|number\\s+)?\\d+)?|bus|taxi|cab|bike|bicycle|train))";
const TO_HOME = new RegExp(`\\b${RIDE}(?:\\s+(?:my bike|the bike|straight|right|directly|all the way|back|at \\d{1,2}[:.]\\d{2}))*\\s+home\\b`);
const HOME_BY = /\b(?:went|got|came|headed|returned|travell?ed) (?:straight |right |directly |back )*home (?:by|on|in|with) (?:the |a |an |my )?(?:tram|bus|taxi|cab|bike|bicycle|foot|car|train)\b/;
const OTHER_VEHICLE = /\b(?:(?:took|caught|got|grabbed|hailed|called|ordered)\s+(?:a|an|the)\s+(?:taxi|cab|bus|uber|train|metro|ferry)|by (?:taxi|cab|bus|uber|train|metro|car|ferry)|i drove|in my car)\b/;
const NEGATED = /\b(?:not|never|no|nor|neither|without)\b|n't\b/;
const MODE_TO = [['walk', '(?:walked|strolled|went on foot)'], ['bike', '(?:cycled|biked|rode my bike|rode my bicycle)'], ['tram', '(?:took|caught|rode) (?:the |a )?tram(?: (?:line |number )?\\d+)?(?: at \\d{1,2}[:.]\\d{2})?']];
function travelProblems(c, reply) {
  const out = [];
  // 'I caught tram 7, walked to the Odeon Rex' (real reply, 2026-12-19) names the real trip too: fine
  const told = { walk: /\bwalk|on foot/, bike: /\b(?:cycl|bik|bicycle)/, tram: /\btram/ };
  for (const clause of speakable(reply).toLowerCase().split(/[.;!?](?:\s|$)|,\s*(?=(?:and |but |then |so )*(?:i|we)\b)/)) {
    if (NEGATED.test(clause)) continue; // 'I did not take a taxi'
    if (TO_HOME.test(clause) || HOME_BY.test(clause)) { out.push('trip not in account: how you got home'); continue; }
    if (OTHER_VEHICLE.test(clause)) { out.push('trip not in account: ' + clause.match(OTHER_VEHICLE)[0]); continue; }
    for (const s of c.timeline) {
      const place = s.place.replace(/^the /, '').toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      for (const [mode, verb] of MODE_TO) {
        if (mode !== s.travel.mode && !told[s.travel.mode].test(clause) && new RegExp(`\\b${verb} (?:over |straight |back )?to (?:the )?${place}`).test(clause)) out.push(`trip not in account: ${mode} to ${s.place}`);
      }
    }
  }
  return out;
}
function guardReply(c, reply, tolerance = 10) {
  reply = speakable(reply);
  const problems = [];
  const story = storyText(c).toLowerCase() + ' ' + premise(c).toLowerCase();
  const low = reply.toLowerCase();
  for (const e of ENTITIES) if (low.includes(e.key.toLowerCase()) && !story.includes(e.key.toLowerCase())) problems.push(`${e.kind} not in account: ${e.key}`);
  for (const m of low.matchAll(/tram (?:line |number )?(\d+)/g)) if (!c.timeline.some((s) => s.travel.line === +m[1])) problems.push(`tram not in account: ${m[1]}`);
  const known = storyTimes(c);
  for (const tm of timesIn(reply)) if (!known.some((k) => Math.abs(k - tm) <= tolerance)) problems.push(`time not in account: ${fmt(tm)}`);
  problems.push(...contextTimeProblems(c, reply), ...travelProblems(c, reply));
  const said = c.timeline.flatMap((s) => s.details.filter((d) => d.kind === 'weather').map((d) => d.said));
  if (/\b(rain|raining|pouring|wet|umbrella|soaked)\b/.test(low) && !/\b(no|not|dry|didn'?t)\b/.test(low) && !said.includes('raining')) problems.push('weather not in account: rain');
  return { ok: problems.length === 0, problems };
}

// Checks that need the question too. Each problem has a hint for the re-ask; `safe` is a line to say if that fails as well.
//  - alibi: 'Did you take the logbook?' -> 'I was at the Lantern Cinema during that time' (live site 2026-12-24), but the
//    theft was at 19:45 and the account says Café Morello then: a second, accidental lie.
//  - amnesia: 'After home, where did you go?' -> 'I do not remember' although the account says it: the lie may go unheard.
const AMNESIA = /\b(?:do not|don't|can't|cannot|can not) (?:quite |really )?(?:remember|recall)\b|\bno recollection\b/;
const plain = (s) => s.replace(/^the /, '').toLowerCase();
function questionProblem(c, question, reply) {
  const q = speakable(question).toLowerCase(), low = speakable(reply).toLowerCase();
  const object = c.object.toLowerCase().replace(/^(?:the|a|an) /, '');
  const theft = q.includes(object) || /\b(?:diadem|sketch|vermeer|logbook|jade|first edition)\b/.test(q) || /\b(?:steal|stole|stolen|theft|robbery|thief|vanish(?:ed)?|disappeared)\b/.test(q);
  const where = /\b(?:where (?:were|was|exactly were) you|what were you doing)\b/.test(q);
  const accused = theft && /\b(?:did you|have you|you) (?:\w+ )?(?:take|took|taken|steal|stole|stolen|touch|have anything)\b/.test(q);
  if ((accused || where) && !/\b(?:after|before|later|earlier|until|since)\b/.test(q)) {
    const asked = timesIn(q);
    const t = asked.length === 1 ? asked[0] : theft && !asked.length ? c.crimeAt : null;
    const at = t == null ? null : whereAt(c, t);
    const named = c.timeline.map((s) => s.place).filter((p) => low.includes(plain(p)));
    if (at && named.length && !named.some((p) => at.places.includes(p))) {
      const said = at.text.replace('your way', 'my way');
      return { kind: 'alibi', problem: `wrong place for ${fmt(t)}: ${named.join(', ')}`,
        hint: `at ${fmt(t)}, the time the detective means, your account puts you ${at.text}, not at ${named.join(' or ')}`,
        safe: `${accused ? 'No, I did not. ' : ''}Around ${fmt(t)} I was ${said}.` };
    }
  }
  if (AMNESIA.test(low) && !c.timeline.some((s) => low.includes(plain(s.place)))
    && /\b(?:where did you (?:go|head)|how did you (?:get|travel|pay)|what time|when did you|who were you with|what did you (?:buy|do)|which film|what film|weather)\b/.test(q)
    && !/\b(?:get|got|go|went|way|back|return|reach|arrive) (?:back )?home\b/.test(q)) {
    const fromHome = /\b(?:after|left|leaving|from) (?:your )?home\b/.test(q);
    const seg = c.timeline.findIndex((s) => q.includes(plain(s.place)));
    const afterLast = /\b(?:after|leave|left|leaving)\b/.test(q) && seg === c.timeline.length - 1;
    if (fromHome || (seg >= 0 && !afterLast)) return { kind: 'amnesia', problem: 'forgot a part of the account',
      hint: 'your account does cover that part of the evening. Look it up and tell it; only if the exact detail asked for is missing there, say so' };
  }
  return null;
}

// After the guess: which fact, and the part of the story it breaks (spoken by the suspect on the phone).
function solutionText(c) {
  const f = c.dossier.find((x) => x.id === c.solution.factId);
  return { factId: f.id, fact: f.text, claim: segmentStory(c.timeline[c.solution.segment]) }; // the suspect's own words, shown as a quote
}
// Player's guess: which dossier fact proves the lie.
function checkGuess(c, factId) { return factId === c.solution.factId; }

module.exports = { speakable, generateCase, caseNumberFor, verify, publicDossier, segmentStory, suspectBrief, guardReply, questionProblem, whereAt, checkGuess, solutionText, timesIn, fmt, FACTS, premise };

if (require.main === module) {
  const n = process.argv[2] ? (/-/.test(process.argv[2]) ? caseNumberFor(process.argv[2]) : +process.argv[2]) : caseNumberFor(new Date());
  const c = generateCase(n);
  console.log(JSON.stringify(publicDossier(c), null, 1));
  console.log('\n--- suspect brief (hidden) ---\n' + suspectBrief(c));
  console.log('\n--- solution (hidden) --- fact', c.solution.factId, 'breaks segment', c.solution.segment + 1);
}
