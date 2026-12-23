// The questions to read aloud on the recorded demo call: the usual opening, the part of the evening that holds the
// planted lie, one honest part for contrast, the direct accusation. SPOILER: prints the day's solution.
//   node demo/questions.js 2027-01-08   (or a case number; the game changes case at 00:00 UTC)
'use strict';
const A = require('../cases.js');
const { detectiveScript } = require('../harness.js');

const DETAIL = { rain: 'weather', power: ['bought', 'met'], away: 'met', soldout: 'bought', film: 'film' };

function demoScript(c) {
  const all = detectiveScript(c);
  const fact = c.dossier.find((f) => f.id === c.solution.factId);
  const lie = c.solution.segment;
  const at = (seg, about) => all.find((q) => q.seg === seg && [].concat(about).includes(q.about));
  const honest = c.timeline.findIndex((s, i) => i !== lie && s.details.some((d) => ['film', 'met', 'bought'].includes(d.kind)));
  const L = c.timeline[lie];
  const travel = lie === 0 ? { ...at(0, 'travel'), ask: 'When you left home, where did you go first, and how did you get there?' } : at(lie, 'travel');
  const picks = [all[0], at(honest, ['film', 'met', 'bought']), travel];
  const detail = DETAIL[fact.type] && at(lie, DETAIL[fact.type]);
  // a clue only bites if the player hears the claim AND its time, so these ask for both
  if (fact.type === 'closure') picks.push({ ask: `What time were you at ${L.place}, from when to when?`, seg: lie, about: 'time' });
  else if (fact.type === 'tram') picks.push({ ask: `What time did you set off for ${L.place}?`, seg: lie, about: 'time' });
  else if (fact.type === 'power') picks.push({ ...detail, ask: detail.about === 'met' ? `Who were you with at ${L.place}? How did you pay, and when?` : `What did you buy at ${L.place}? How did you pay, and when?` });
  else picks.push(detail);
  picks.push(all[all.length - 1]);
  if (picks.some((q) => !q)) throw new Error(`case ${c.caseNo}: no question for a ${fact.type} lie`);
  return picks;
}

module.exports = { demoScript };
if (require.main === module) {
  const arg = process.argv[2] || new Date().toISOString().slice(0, 10);
  const n = /-/.test(arg) ? A.caseNumberFor(arg) : +arg;
  if (!(n >= 1)) { console.error('give a case number, or a date from 2027-01-01 on'); process.exit(1); }
  const c = A.generateCase(n);
  console.log(`Case #${n} (${new Date(Date.UTC(2027, 0, n)).toISOString().slice(0, 10)} UTC)\n`);
  demoScript(c).forEach((q, i) => console.log(`${i + 1}. ${q.ask}`));
  console.log(`${demoScript(c).length + 1}. Goodbye.\n\nThen accuse with fact ${c.solution.factId}: ${c.dossier.find((f) => f.id === c.solution.factId).text}`);
}
