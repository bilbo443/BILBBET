const assert=require('node:assert/strict'),fs=require('node:fs');
const read=n=>JSON.parse(fs.readFileSync('data/'+n+'.json','utf8'));
const E=require('../js/ecl-draw.js');
const ecl=read('official_ecl_draw'),fa=read('official_fa_cup_draw'),jarvis=read('jarvis_first_win_forecast');
assert.deepEqual(Object.keys(ecl.groups).sort(),['A','B','C']);
E.validate(ecl.field_team_ids,ecl.pot1_team_ids,ecl.groups);
assert.equal(new Set(Object.values(ecl.groups).flat()).size,12);
for(const [round,groups] of Object.entries(ecl.group_fixtures)){
 assert(['8','10','13'].includes(round));
 for(const [g,pairs] of ['A','B','C'].map((g,i)=>[g,groups[i]])){
  assert.equal(pairs.length,2);
  const group=ecl.groups[g];
  assert.deepEqual(new Set(pairs.flat()),new Set(group));
  assert.equal(new Set(pairs.flat()).size,4);
 }
}
assert.equal(fa.r32_results.length,16);
const decided=fa.r32_results.filter(x=>x.winner);
assert.equal(decided.length,15);
assert.equal(fa.r32_results.filter(x=>x.status==='AWAITING_REPLAY').length,1);
for(const row of fa.r32_results){
 assert(Number.isFinite(row.scoreA)&&Number.isFinite(row.scoreB));
 if(row.scoreA!==row.scoreB)assert.equal(row.winner,row.scoreA>row.scoreB?row.teamA:row.teamB);
}
assert.equal(jarvis.rounds.length,20);
assert.equal(jarvis.rounds[0].opponent,'BC UNITED ZEBRAS');
assert.equal(jarvis.rounds[0].round,7);
assert(jarvis.rounds.every((r,i)=>r.round===i+7&&r.first_win_probability>=0&&r.fair_decimal_odds>=1));
const firstWinMass=jarvis.rounds.reduce((s,r)=>s+r.first_win_probability,0);\nconst noWinTail=jarvis.rounds.reduce((s,r)=>s*(1-r.win_probability),1);\nassert(Math.abs(firstWinMass+noWinTail-1)<1e-9,'First-win outcomes plus no-win tail must sum to 100%');
console.log('PASS: ECL CSV groups/fixtures, FA Cup R32 score import and Jarvis forecast data shape.');
