
(async function(){
  // Captured here (top-level, outside the render cycle) because the
  // beforeinstallprompt event can fire at any time before the user ever
  // opens the install modal, and the browser only lets you call .prompt()
  // once per captured event -- so it just sits ready until the user asks.
  let deferredInstallPrompt = null;
  let roundCountdownIntervalId = null; // see renderRoundCountdown() / its wiring in attachHandlers()
  let pwaAlreadyInstalled = false;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    pwaAlreadyInstalled = true;
  });
  const DATA = {};
  // Catches a real, repeated failure mode: a data file getting the WRONG
  // file's content deployed under its name (this has happened twice --
  // h2h_shift.json once held h2h_history's score arrays instead of plain
  // shift numbers, and team_market_coeffs.json once held a plain team-name
  // list instead of coefficients). Each check is deliberately loose --
  // just enough to catch "this is obviously the wrong shape of data", not
  // a full schema validator that becomes a maintenance burden.
  function validateDataShape(name, data){
    if(data === null || data === undefined) return 'came back empty';
    const isPlainNumber = v => typeof v === 'number' && !Array.isArray(v);
    const isArray = v => Array.isArray(v);
    if(name === 'h2h_shift' || name === 'h2h_variance_widen' || name === 'h2h_cup_shift'){
      const vals = Object.values(data);
      if(!vals.length) return 'has no teams at all';
      if(!vals.every(isPlainNumber)) return 'should be plain {team: number} values, but found something else (an array or object) -- likely the wrong file\u2019s content got deployed under this name';
    }
    if(name === 'h2h_history'){
      const vals = Object.values(data);
      if(!vals.length) return 'has no teams at all';
      if(!vals.every(isArray)) return 'should be {team: [scores]} arrays, but found something else -- likely the wrong file\u2019s content got deployed under this name';
    }
    if(name === 'h2h_divisions'){
      const vals = Object.values(data);
      if(!vals.length) return 'has no divisions at all';
      if(!vals.every(v => isArray(v) && v.every(t => typeof t === 'string'))) return 'should be {division: [team names]}, but found something else';
    }
    if(name === 'futures'){
      if(!data.divisions || !data.roddy) return 'is missing expected top-level sections (divisions/roddy) -- likely an incomplete or wrong file';
    }
    if(name === 'special_markets'){
      if(!Array.isArray(data.charity) || !Array.isArray(data.philanthropy)) return 'is missing the expected charity/philanthropy market lists';
    }
    if(name === 'h2h_record'){
      if(!Array.isArray(data) || (data.length && typeof data[0].played !== 'number')) return 'should be a list of pairwise records with a played count, but found something else';
    }
    if(name === 'h2h_schedule'){
      const vals = Object.values(data);
      if(!vals.length) return 'has no divisions at all';
      const first = vals[0];
      if(!isArray(first) || !isArray(first[0]) || !isArray(first[0][0])) return 'should be {division: [rounds of team-pairs]}, but found something else';
    }
    if(name === 'cup_calendar'){
      if(!data.fa_cup || !data.ecl || typeof data.fa_cup !== 'object' || Array.isArray(data.fa_cup)) return 'should have fa_cup/ecl round-to-stage mappings, but found something else';
    }
    if(name === 'carry_balances'){
      const vals = Object.values(data);
      if(!vals.length) return 'has no teams at all';
      if(!vals.every(v => v && typeof v === 'object' && !Array.isArray(v) && typeof v.carry === 'number')) return 'should be {team: {carry: number, ...}}, but found something else';
    }
    if(name === 'round_dates'){
      const vals = Object.values(data);
      if(!vals.length) return 'has no rounds at all';
      if(!vals.every(v => typeof v === 'string')) return 'should be {round: date string}, but found something else';
    }
    if(name === 'div23_schedule_exceptions'){
      const vals = Object.values(data);
      if(!vals.length) return 'has no divisions at all';
      if(!vals.every(v => v && isArray(v.no_fixture_rounds))) return 'should be {division: {no_fixture_rounds: [...], ...}}, but found something else';
    }
    if(name === 'real_results'){
      const vals = Object.values(data);
      // an empty object is the legitimate pre-season state -- nothing to validate yet
      if(vals.length && !vals.every(isArray)) return 'should be {team: [scores]}, but found something else';
    }
    if(name === 'roster_rules'){
      if(!/^\d{4}-\d{2}-\d{2}$/.test(data.freeze_date || '')) return 'needs a freeze_date (YYYY-MM-DD)';
      const r = data.fa_cup_preliminary_calendar_round;
      if(r !== null && (!Number.isInteger(r) || r < 1 || r > 26)) return 'preliminary round must be null or a league round 1-26';
    }
    if(name === 'aleague_round_projection'){
      const vals = Object.values(data);
      if(vals.length !== 26) return 'should have exactly 26 rounds, found ' + vals.length;
      if(!vals.every(v => v && typeof v.baseline === 'number' && isArray(v.byes) && isArray(v.doubles)))
        return 'should be {round: {baseline, byes:[...], doubles:[...]}}, but found something else';
    }
    return null;
  }
  async function fetchDataResponse(path){
    const delays = [750, 1500];
    for(let attempt = 0; ; attempt++){
      let response;
      try {
        response = await fetch(path, {cache:attempt ? 'reload' : 'no-cache'});
      } catch(error) {
        if(attempt >= delays.length) throw error;
      }
      const temporary = response && (response.status === 408 || response.status === 429 || response.status >= 500);
      if(response && (!temporary || attempt >= delays.length)) return response;
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
  async function loadAllData(){
    const files = ['futures','h2h_history','h2h_divisions','h2h_shift','h2h_cup_shift','h2h_variance_widen','h2h_schedule','leading_at','special_markets','h2h_record','cup_calendar','carry_balances','round_dates','div23_schedule_exceptions','real_results','aleague_round_projection','roster_rules','team_strength_tiers','official_fa_cup_draw','roddy_results'];
    const failures = [];
    const results = await Promise.all(files.map(async name => {
      const path = './data/' + name + '.json';
      let res;
      try {
        res = await fetchDataResponse(path);
      } catch(e) {
        failures.push(name + ' (network error: ' + e.message + ')');
        return null;
      }
      if(!res.ok){
        if(name === 'real_results' && res.status === 404){
          // Won't exist until the first real round of live season data has
          // actually gone through the pipeline -- that's the normal
          // pre-season state, not a missing-file error like every other
          // file here.
          return {};
        }
        const reason = res.status === 404 ? 'file missing at data/' + name + '.json'
          : (res.status === 408 || res.status === 429 || res.status >= 500)
            ? 'temporary hosting failure after automatic retries; please try again'
            : 'request failed';
        failures.push(name + ' (HTTP ' + res.status + ' -- ' + reason + ')');
        return null;
      }
      let parsed;
      try {
        parsed = await res.json();
      } catch(e) {
        failures.push(name + ' (response wasn\u2019t valid JSON -- likely a 404 page was returned instead of the real file)');
        return null;
      }
      const shapeIssue = validateDataShape(name, parsed);
      if(shapeIssue){
        failures.push(name + ' (' + shapeIssue + ')');
        return null;
      }
      return parsed;
    }));
    if(failures.length){
      throw new Error('Failed to load: ' + failures.join('; '));
    }
    files.forEach((name, i) => { DATA[name] = results[i]; });
    if(DATA.roster_rules.final_roster_market_hold){
      for(const key of (DATA.roster_rules.competition_futures_ready ? [] : (DATA.roster_rules.roddy_markets_ready ? ['fa_cup_markets'] : ['roddy','fa_cup_markets'])))
        for(const rows of Object.values(DATA.futures[key] || {})) for(const row of rows) row.suspended = true;
      for(const [div, markets] of Object.entries(DATA.futures.divisions || {}))
        if(div.startsWith('DIVISION 3') && !DATA.roster_rules.competition_futures_ready) for(const rows of Object.values(markets)) for(const row of rows) row.suspended = true;
      for(const rows of Object.values(DATA.leading_at.roddy_leading_at || {})) for(const row of rows) row.suspended = true;
      for(const [div, rounds] of Object.entries(DATA.leading_at.leading_at || {}))
        if(div.startsWith('DIVISION 3')) for(const rows of Object.values(rounds)) for(const row of rows) row.suspended = true;
      for(const key of ['charity','philanthropy']) for(const row of DATA.special_markets[key] || []) row.suspended = true;
    }

    // Optional admin preview data must never prevent the public app loading.
    DATA.admin_teams = await fetch('./data/admin_teams.json', {cache:'no-store'})
      .then(r => { if(!r.ok) throw new Error('Registry unavailable'); return r.json(); })
      .then(rows => Array.isArray(rows) && rows.every(t => t && typeof t.name === 'string') ? rows : null)
      .catch(() => null);
    for(const [div, teams] of Object.entries(DATA.h2h_divisions)){
      const priced = DATA.futures.divisions?.[div]?.win_div_pct || [];
      if(teams.some(t => !priced.some(row => row.team === t)))
        throw new Error('futures.json is missing current '+div+' teams; regenerate odds before publishing this roster');
    }
  }

  try {
    await loadAllData();
  } catch(e) {
    document.getElementById('app').innerHTML = `
      <div style="padding:2rem 1rem;max-width:420px;margin:0 auto;color:#f5f5f5;font-family:system-ui,sans-serif;">
        <h2 style="margin:0 0 8px;">Couldn't load bilbbet</h2>
        <p style="color:#9a9a9a;font-size:clamp(19px, calc(19px + 0.4vw), 22px);">One of the files in <code>/data</code> failed to load (${esc(e.message)}). Temporary server or network failures can interrupt loading. Please try again. If the error persists, share this message with the administrator.</p>
        <button id="retry-data-load" type="button" style="padding:10px 18px;cursor:pointer;">Try again</button>
      </div>`;
    document.getElementById('retry-data-load').addEventListener('click', () => window.location.reload());
    return;
  }

  const FUTURES = DATA.futures;
  // The saved pick ID identifies the market even when an older bet's label is only a team.
  function betSelectionLabel(s){
    const p = String(s.id || '').split('|');
    if(p[0] === 'H2H' && p.length === 5){
      const round = Number(p[2].replace(/^R/,''));
      if(['res-a','res-b'].includes(p[1])){
        const a=p[1]==='res-a';
        return 'Round '+round+' · '+p[a?3:4]+' to win vs '+p[a?4:3];
      }
      if(p[1]==='res-draw')return 'Round '+round+' · Draw: '+p[3]+' vs '+p[4];
      if(/^hcap-[ab]-(fav|dog)$/.test(p[1])){
        const a=p[1].startsWith('hcap-a-'),name=p[a?3:4],opponent=p[a?4:3];
        const prefix='R'+round+': '+name+' ';
        const raw=typeof s.label==='string' && s.label.startsWith(prefix)?s.label.slice(prefix.length).trim():'';
        const valid=/^[+-]\d+(?:\.\d+)?$/.test(raw) &&
          (p[1].endsWith('-fav')?Number(raw)<0:Number(raw)>0);
        return 'Round '+round+' · '+name+' '+(valid?raw+' handicap':'handicap (accepted line unavailable)')+' vs '+opponent;
      }
    }
    if(['H2H_MEDIAN','H2H_WIN'].includes(p[0]) && p.length===3)
      return 'Round '+p[2].replace(/^R/,'')+' · '+p[1]+(p[0]==='H2H_MEDIAN'?' to beat the division median':' to win against its scheduled opponent');
    if(p[0]==='LEADAT' && p.length===4)
      return p[3]+' · Lead '+p[1].replace(' (D1)','')+' at the end of Round '+p[2];
    let labels, context, key, team;
    if(p[0] === 'FUT' && p.length === 4){
      labels = p[1] === 'RODDY' ? FUTURES.roddy_labels : FUTURES.market_labels;
      context = p[1] === 'RODDY' ? 'Roddy' : p[1].replace(' (D1)', '');
      key = p[2]; team = p[3];
    } else if((p[0] === 'FACUP' || p[0] === 'ECL') && p.length === 3){
      labels = p[0] === 'FACUP' ? FUTURES.fa_cup_labels : FUTURES.ecl_labels;
      context = p[0] === 'FACUP' ? 'FA Cup' : 'ECL';
      key = p[1]; team = p[2];
    } else return s.label || s.id || 'Unknown selection';
    return team && labels?.[key] ? `${team} — ${labels[key]} (${context})` : (s.label || s.id || 'Unknown selection');
  }
  const LEADING_AT = DATA.leading_at.leading_at;
  const RODDY_LEADING_AT = DATA.leading_at.roddy_leading_at;
  const H2H_HISTORY = DATA.h2h_history;
  const H2H_DIVISIONS = DATA.h2h_divisions;
  const ROSTER_RULES = DATA.roster_rules;
  const DIV3_CONFERENCES = ['DIVISION 3A','DIVISION 3B','DIVISION 3C'].filter(d => (H2H_DIVISIONS[d]||[]).length);
  // Existing promotion prices use the superseded cross-conference bracket.
  for(const [div, markets] of Object.entries(FUTURES.divisions || {})){
    if(div.startsWith('DIVISION 2') || div.startsWith('DIVISION 3')){
      for(const row of markets.promotion_pct || []) row.suspended = true;
    }
  }
  const TOTAL_TEAMS = Object.values(H2H_DIVISIONS).reduce((n, teams) => n + teams.length, 0);
  // Eliza committee election hub -- see renderElectionHub below. Candidates
  // are real Eliza teams, so their logos/names double as the ballot names
  // once nominations close. 7 confirmed, 3 more expected (not yet locked
  // in) -- update this list as nominations change.
  const ELECTION_CANDIDATES = [
    'Alaskan Bull Worms', 'Give Us Wang', 'Top Kuolity', 'Kallo FC', 'Sauce FC',
    'Stairway to Evans', 'Dinkin CRFC', 'DW About It FC', 'Jarvis Zebras',
    'Justiceformoon FC',
  ];
  const ELECTION_SEATS = 7;
  // Election scoring model -- see conversation for full background. Ranks
  // are 1 = most active on that platform, in the order given; Messenger
  // gets 1.5x weight vs Discord's 1x, reflecting Messenger's greater
  // cultural influence in Eliza (per how these two communities were
  // described) even though Discord carries more of the newer competitive
  // player base. Incumbents get a flat bonus for established credibility.
  // Spooners FC was an incumbent but didn't nominate -- removed from every
  // list below rather than just ELECTION_CANDIDATES, since they'd
  // otherwise still be factored into everyone else's relative rank.
  const ELECTION_MESSENGER_RANK = ['Jarvis Zebras','Dinkin CRFC','Stairway to Evans','Alaskan Bull Worms','Sauce FC','DW About It FC','Justiceformoon FC','Give Us Wang','Kallo FC','Top Kuolity'];
  const ELECTION_DISCORD_RANK = ['Kallo FC','Give Us Wang','Alaskan Bull Worms','Stairway to Evans','Sauce FC','Top Kuolity','Justiceformoon FC','Jarvis Zebras','Dinkin CRFC','DW About It FC'];
  const ELECTION_INCUMBENTS = new Set(['Jarvis Zebras','Dinkin CRFC','Alaskan Bull Worms','Kallo FC','DW About It FC','Give Us Wang','Stairway to Evans']);
  // Deliberately hand-picked, not derived from anything -- a pure
  // activity+incumbency formula reads too smooth/predictable for a real
  // election, and the admin explicitly wants a mix of expected outcomes
  // and the odd blowout/upset rather than fully rational odds. >1 = extra
  // buzz beyond their activity alone suggests; <1 = a favourite who
  // undersells their online activity. Adjust freely -- this is flavour,
  // not a formula, and has no real-world basis.
  const ELECTION_FLAVOR = {
    'Sauce FC': 1.4, 'Top Kuolity': 2.0, 'DW About It FC': 0.65, 'Give Us Wang': 0.8,
    // Kallo: the actual favourite despite middling activity+incumbency
    // alone -- boosted to reflect that read directly. Jarvis & Bull Worms:
    // widely assumed to be safe/automatic, but that assumption may not
    // convert to actual votes -- deflated below what their activity and
    // incumbency alone would suggest. Top Kuolity's 2.0 above reflects the
    // same idea as Kallo's boost from a different angle: broadly liked but
    // nobody's first choice, which this ballot's approval-style format
    // (tick up to 7, no ranking) rewards rather than penalises.
    'Jarvis Zebras': 0.75, 'Alaskan Bull Worms': 0.8, 'Kallo FC': 1.5,
  };
  // Expected turnout ~20 (breakdown discussed: ~3-5 Messenger-only, ~8-12
  // active on both platforms, ~6-10 Discord-only), capped around 25 at
  // most -- used as the Over/Under line for the turnout market below.
  const ELECTION_TURNOUT_LINE = 20;
  // Commissioner desire weight: independent of a candidate's chance of
  // actually being elected to the board -- this is about who ends up
  // picked as commissioner once seated. Bull Worms: don't personally want
  // it again, but there's a strong expectation they'll end up with it
  // anyway. Jarvis: actively wants it, but the board/community pushing
  // back means that ambition doesn't fully convert to the job. Everyone
  // else: no known interest, left at a small residual dark-horse weight
  // rather than zero. Purely a judgment call, not derived from anything.
  const ELECTION_COMMISSIONER_DESIRE = { 'Alaskan Bull Worms': 10, 'Jarvis Zebras': 6 };
  const ELECTION_COMMISSIONER_YES_TOTAL = 65; // matches the Yes side of the plain Yes/No market below
  function computeCommissionerChances(electedChanceFn){
    const weights = {};
    for(const name of ELECTION_CANDIDATES){
      weights[name] = (electedChanceFn(name)/100) * (ELECTION_COMMISSIONER_DESIRE[name] || 0.5);
    }
    const sum = Object.values(weights).reduce((a,b)=>a+b, 0);
    const chances = {};
    for(const name of ELECTION_CANDIDATES) chances[name] = weights[name]/sum * ELECTION_COMMISSIONER_YES_TOTAL;
    return chances;
  }
  function computeElectionScores(){
    const n = ELECTION_CANDIDATES.length;
    const rankScore = (list, name) => { const idx = list.indexOf(name); return idx === -1 ? 1 : (n - idx); };
    const scores = {};
    for(const name of ELECTION_CANDIDATES){
      const msg = rankScore(ELECTION_MESSENGER_RANK, name);
      const disc = rankScore(ELECTION_DISCORD_RANK, name);
      const incumbentBonus = ELECTION_INCUMBENTS.has(name) ? 3 : 0;
      const flavor = ELECTION_FLAVOR[name] || 1;
      scores[name] = (msg*1.5 + disc*1 + incumbentBonus) * flavor;
    }
    return scores;
  }
  const H2H_SHIFT = DATA.h2h_shift;
  const H2H_CUP_SHIFT = DATA.h2h_cup_shift || {};
  const REAL_RESULTS = DATA.real_results || {};
  const AVERAGE_TEAM = 'AVERAGE TEAM';
  // Resolve old selection names without modifying stored bets or reward keys.
  function resolveTeamName(name){
    const norm = value => String(value || '').trim().toUpperCase();
    const rows = DATA.admin_teams || [];
    const current = rows.filter(t => norm(t.name) === norm(name));
    if(current.length === 1) return current[0].name;
    const aliases = rows.filter(t => String(t.prev_names || '').split(',').some(old => norm(old) === norm(name)));
    return aliases.length === 1 ? aliases[0].name : name;
  }
  function sameTeam(a,b){ return resolveTeamName(a) === resolveTeamName(b); }
  function isOwnTeam(name){
    const team = (DATA.admin_teams || []).find(t => sameTeam(t.name, name));
    const id = state.user?.teamId;
    return sameTeam(name, state.user?.username) || (id != null && team && String(team.id).padStart(3,'0') === String(id).padStart(3,'0'));
  }
  function fixtureScore(team, opponent, round){
    team = resolveTeamName(team);
    opponent = resolveTeamName(opponent);
    if(team !== AVERAGE_TEAM) return REAL_RESULTS[team]?.[round-1] ?? null;
    const div = findTeamDivision(opponent);
    const scores = (H2H_DIVISIONS[div] || []).map(t => REAL_RESULTS[t]?.[round-1]);
    if(!scores.length || scores.some(s => s == null)) return null;
    return scores.reduce((sum, score) => sum + score, 0) / scores.length;
  }
  const H2H_VARIANCE_WIDEN = DATA.h2h_variance_widen || {};
  const H2H_SCHEDULE = DATA.h2h_schedule;
  const SPECIAL_MARKETS = DATA.special_markets;
  const H2H_RECORD = {};
  DATA.h2h_record.forEach(r => { H2H_RECORD[r.teamA+'|'+r.teamB] = r; });
  // Records are stored once per pair (alphabetical order) -- this looks up
  // either direction and flags whether the stored record needs its
  // win/loss flipped to describe teamA/teamB in the order asked for.
  function getH2HRecord(teamA, teamB){
    if(H2H_RECORD[teamA+'|'+teamB]) return { rec: H2H_RECORD[teamA+'|'+teamB], flipped: false };
    if(H2H_RECORD[teamB+'|'+teamA]) return { rec: H2H_RECORD[teamB+'|'+teamA], flipped: true };
    return null;
  }
  const CUP_CALENDAR = DATA.cup_calendar; // {fa_cup: {round: stageName}, ecl: {round: stageName}}
  const CUP_CALENDAR_KEY = { 'FA CUP': 'fa_cup', 'ECL': 'ecl' };
  // Whether a given round is a scheduled cup weekend for a competition --
  // an admin override (if set) always wins over the calendar, since the
  // calendar note itself says rounds can move to dodge unplanned byes/doubles.
  function getCupRoundInfo(comp, round){
    const overrides = state.cupCalendarOverrides[comp] || {};
    if(Object.prototype.hasOwnProperty.call(overrides, round)){
      const ov = overrides[round];
      return ov ? { stage: ov, overridden: true } : null;
    }
    const extra = comp === 'FA CUP' && (FUTURES.fa_cup_markets?.win_pct?.length || TOTAL_TEAMS) > 64 &&
      ROSTER_RULES.fa_cup_preliminary_calendar_round === Number(round);
    const stage = extra ? 'Preliminary Round' : (CUP_CALENDAR[CUP_CALENDAR_KEY[comp]] || {})[round];
    return stage ? { stage, overridden: false } : null;
  }
  function getCalendarDefault(comp, round){
    if(comp === 'FA CUP' && (FUTURES.fa_cup_markets?.win_pct?.length || TOTAL_TEAMS) > 64 &&
       ROSTER_RULES.fa_cup_preliminary_calendar_round === Number(round)) return 'Preliminary Round';
    return (CUP_CALENDAR[CUP_CALENDAR_KEY[comp]] || {})[round] || null;
  }
  const CARRY_BALANCES = DATA.carry_balances; // {teamName: {carry, historicalRecord}}
  const ROUND_DATES = DATA.round_dates; // {round: 'YYYY-MM-DD' kickoff date}
  const ALEAGUE_PROJECTION = DATA.aleague_round_projection; // {round: {baseline, byes:[...], doubles:[...]}}
  const DIV23_EXCEPTIONS = DATA.div23_schedule_exceptions; // {div: {no_fixture_rounds, playoff_rounds}}
  function hasNoFixtures(div, round){
    const ex = DIV23_EXCEPTIONS[div];
    return !!(ex && ex.no_fixture_rounds.includes(round));
  }
  function isPlayoffRound(div, round){
    const ex = DIV23_EXCEPTIONS[div];
    return !!(ex && ex.playoff_rounds.includes(round));
  }
  // Whether the current round's scheduled date has arrived -- checked on
  // render, not on a timer, so it only ever moves state the moment someone
  // has the page open on or after that date, never silently in the background.
  function scheduledCloseDue(){
    const dateStr = ROUND_DATES[state.currentRound];
    if(!dateStr) return false;
    return new Date() >= sydneyKickoffUTC(dateStr);
  }
  // Which round (if any) a pick is locked to. Season-long markets (division
  // futures, Roddy, cup stages, charity/philanthropy, novelty) return null --
  // closing betting for a round never touches those, only picks tied to that
  // exact round (H2H matches, leading-at-this-round, win/lose-this-round).
  function getPickRound(id){
    const parts = id.split('|');
    if(parts[0]==='STREAK')return /^R\d+$/.test(parts[3]||'')?Number(parts[3].slice(1)):null;
    if(['H2H','H2H_MEDIAN','H2H_WIN'].includes(parts[0])) return /^R\d+$/.test(parts[2]||'') ? Number(parts[2].slice(1)) : null;
    if(parts[0]==='LEADAT') return parseInt(parts[2],10);
    if(parts[0]==='ECLGROUP') return 13;
    if(parts[0]==='SPECIALFIX' && (parts[1]==='win_round'||parts[1]==='lose_round')) return parseInt(parts[2].replace('R',''),10);
    return null;
  }
  // Suggests WON/LOST once real results exist for the round a pick refers
  // to -- never auto-applies anything, just surfaces a computed suggestion
  // for an admin to confirm or override. Deliberately scoped to H2H-style
  // picks only for now (regular division matches, FA Cup, ECL, and
  // Playoffs all share this exact pick format, so one function covers all
  // four). End-of-round leader bets also use their actual historical table.
  // Season futures use conservative proofs from a verified published score snapshot.
  // Unsupported or inconclusive outcomes remain pending; suggestions never pay bets.
  // Actual final board election results (17 voters; top 7 by votes seated
  // on the board) -- once known, this lets the existing "ready to review"
  // grading assistance (see computeSuggestedResult below) auto-suggest
  // WON/LOST for every election bet instead of the admin having to check
  // each one by hand. Commissioner picks are deliberately left out of
  // ELECTION_RESULTS below (not out of this comment) since that vote
  // hasn't happened yet -- computeSuggestedResult falls through to null
  // (no suggestion) for those pick types until it's added here.
  const ELECTION_VOTE_COUNTS = {
    'Kallo FC': 17, 'Give Us Wang': 15, 'Sauce FC': 15, 'Alaskan Bull Worms': 14,
    'Top Kuolity': 11, 'Stairway to Evans': 11, 'DW About It FC': 10,
    'Jarvis Zebras': 9, 'Justiceformoon FC': 9, 'Dinkin CRFC': 8,
  };
  const ELECTION_TURNOUT_ACTUAL = 17;
  let futuresSettlementCache=null;
  function futuresSettlementProof(id){
    if(typeof BilbbetFuturesSettlement==='undefined')return null;
    const parts=id.split('|');
    if(!['FUT','FACUP','ECL','ECLGROUP'].includes(parts[0]))return null;
    const index=parts[0]==='FUT'?3:2;
    if(parts[index])parts[index]=resolveTeamName(parts[index]);
    if(!futuresSettlementCache){
      const teams=Object.values(H2H_DIVISIONS).flat();
      const source=teams.slice().sort().map(t=>[t,REAL_RESULTS[t],DATA.roddy_results?.[t]]);
      const publicationVerified=teams.length>0&&new Set(teams).size===teams.length&&
        JSON.stringify(source)===JSON.stringify(FUTURES.futures_refresh?.source_scores);
      const normalise=value=>Array.isArray(value)?value.map(normalise):value&&typeof value==='object'?
        Object.fromEntries(Object.entries(value).map(([k,v])=>[k,normalise(v)])):typeof value==='string'?resolveTeamName(value):value;
      futuresSettlementCache={publicationVerified,scores:REAL_RESULTS,roddy:DATA.roddy_results||{},
        divisions:H2H_DIVISIONS,schedule:H2H_SCHEDULE,rules:ROSTER_RULES,
        confirmed:divisionFixtureConfirmed,faCup:normalise(DATA.official_fa_cup_draw||{}),
        groups:state.eclGroups,eclFixtures:state.cupFixtures.ECL||[],
        isFinal:round=>Number.isInteger(round)&&round>=1&&round<=26&&round<state.currentRound&&
          !!ROUND_DATES[round]&&Date.now()>=sydneyKickoffUTC(ROUND_DATES[round])&&
          teams.every(t=>Number.isFinite(DATA.roddy_results?.[t]?.[round-1]))};
    }
    return BilbbetFuturesSettlement.suggest(parts.join('|'),futuresSettlementCache);
  }
  function suggestedBetResult(bet){
    if(typeof BilbbetFuturesSettlement==='undefined')return null;
    return BilbbetFuturesSettlement.aggregate(bet.selections||[],id=>{
      const result=computeSuggestedResult(id,(bet.selections||[]).find(s=>s.id===id));
      return result?{result}:null;
    });
  }
  function computeSuggestedResult(pickId, selection = null){
    const parts = pickId.split('|');
    if(['FUT','FACUP','ECL','ECLGROUP'].includes(parts[0])&&typeof futuresSettlementProof==='function')return futuresSettlementProof(pickId)?.result||null;
    if(parts[0] === 'STREAK')return streakResult(pickId);
    if(parts[0] === 'LEADAT')return computeLeaderAfterResult(parts);
    if(parts[0] === 'SPECIALFIX' && ['win_round','lose_round'].includes(parts[1]))return computeRoundExtremeResult(parts);
    if(parts[0] === 'ELECTION_SEAT'){
      const name = parts[1];
      if(!(name in ELECTION_VOTE_COUNTS)) return null;
      const seated = Object.entries(ELECTION_VOTE_COUNTS).sort((a,b) => b[1]-a[1]).slice(0, ELECTION_SEATS).map(([n]) => n);
      return seated.includes(name) ? 'WON' : 'LOST';
    }
    if(parts[0] === 'ELECTION_TOP_VOTES'){
      const name = parts[1];
      if(!(name in ELECTION_VOTE_COUNTS)) return null;
      const maxVotes = Math.max(...Object.values(ELECTION_VOTE_COUNTS));
      const topScorers = Object.entries(ELECTION_VOTE_COUNTS).filter(([,v]) => v === maxVotes).map(([n]) => n);
      // A genuine tie at the top has no single "most votes overall" winner
      // -- same reasoning as computeSuggestedResult returning null for a
      // real drawn H2H score below, needs a human call on how ties pay out
      // rather than guessing.
      if(topScorers.length > 1) return null;
      return name === topScorers[0] ? 'WON' : 'LOST';
    }
    if(parts[0] === 'ELECTION_TURNOUT'){
      const side = parts[1]; // 'over' or 'under'
      if(ELECTION_TURNOUT_ACTUAL === ELECTION_TURNOUT_LINE) return null; // push -- needs a human call, not guessed
      const overWon = ELECTION_TURNOUT_ACTUAL > ELECTION_TURNOUT_LINE;
      if(side === 'over') return overWon ? 'WON' : 'LOST';
      if(side === 'under') return overWon ? 'LOST' : 'WON';
      return null;
    }
    // The board decided not to appoint a commissioner at all -- "No" wins
    // outright, "Yes" loses, and every individual "who" pick loses since
    // nobody got the job.
    if(parts[0] === 'ELECTION_COMMISSIONER'){
      const side = parts[1]; // 'yes' or 'no'
      if(side === 'yes') return 'LOST';
      if(side === 'no') return 'WON';
      return null;
    }
    if(parts[0] === 'ELECTION_COMMISSIONER_WHO') return 'LOST';
    if(parts[0] === 'H2H_MEDIAN'){
      const team = resolveTeamName(parts[1]);
      if(parts.length !== 3 || !/^R\d+$/.test(parts[2])) return null;
      const round = Number(parts[2].slice(1));
      const date = ROUND_DATES[round];
      if(!team || !Number.isInteger(round) || round<1 || round>26 ||
         !date || Date.now()<sydneyKickoffUTC(date)) return null;
      const div = FUTURE_DIVS.find(d => (H2H_DIVISIONS[d] || []).includes(team));
      const teams = H2H_DIVISIONS[div];
      if(!teams?.length) return null;
      // This market is priced for the team's own conference, unlike the
      // combined-tier MR MEDIAN fixture used in the opening round.
      const scores = teams.map(t => REAL_RESULTS[t]?.[round-1]);
      if(!scores.every(Number.isFinite)) return null;
      const sorted = scores.slice().sort((a,b) => a-b);
      const mid = Math.floor(sorted.length/2);
      const median = sorted.length%2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2;
      // "Beat" is strictly above: equality is not a win or a void.
      return REAL_RESULTS[team][round-1]>median ? 'WON' : 'LOST';
    }
    if(parts[0] !== 'H2H') return null;
    const side = parts[1];
    if(parts.length!==5||!/^R\d+$/.test(parts[2])||!(/^(res-(a|b|draw)|hcap-[ab]-(fav|dog))$/.test(side)))return null;
    const round = Number(parts[2].slice(1));
    const teamA = resolveTeamName(parts[3]), teamB = resolveTeamName(parts[4]);
    if(!teamA || !teamB || !Number.isInteger(round) || round<1 || round>26) return null;
    // A scheduled round is not a result. Ignore accidentally populated future scores.
    const kickoffDate=ROUND_DATES[round];
    if(!kickoffDate || Date.now()<sydneyKickoffUTC(kickoffDate)) return null;
    const cupOutcome = DATA.official_fa_cup_draw;
    if(cupOutcome?.preliminary_results_final &&
       Number(cupOutcome.preliminary_round) === round &&
       ['res-a','res-b'].includes(side)){
      const matchIndex = (cupOutcome.preliminary || []).findIndex(([a,b]) =>
        (sameTeam(a,teamA)&&sameTeam(b,teamB)) ||
        (sameTeam(a,teamB)&&sameTeam(b,teamA)));
      if(matchIndex >= 0){
        const winner = cupOutcome.preliminary_winners[matchIndex];
        return sameTeam(side==='res-a'?teamA:teamB,winner) ? 'WON' : 'LOST';
      }
    }
    // Defensive: a no-fixture round (e.g. Division 2/3's Round 1) should
    // never have a real result to suggest -- the bet-placement path
    // already prevents such a bet from existing in the first place, but
    // this guards against a stray sheet value or an old bet from before
    // that protection existed.
    const div = FUTURE_DIVS.find(d =>
      (H2H_DIVISIONS[d] || []).includes(teamA) && (H2H_DIVISIONS[d] || []).includes(teamB));
    if(div && hasNoFixtures(div, round)){
      // Finals use separately entered Playoffs fixtures. These teams may
      // have met during the regular season, but that older pairing must not
      // hide their actual finals result or validate an unentered match.
      const scheduledFinal = (state.playoffFixtures[div] || []).some(f =>
        f.round === round &&
        ((f.teamA === teamA && f.teamB === teamB) ||
         (f.teamA === teamB && f.teamB === teamA)));
      const scheduledCup = (state.cupFixtures['FA CUP'] || []).some(f =>
        Number(f.round) === round &&
        ((resolveTeamName(f.teamA) === teamA && resolveTeamName(f.teamB) === teamB) ||
         (resolveTeamName(f.teamA) === teamB && resolveTeamName(f.teamB) === teamA)));
      if(!scheduledFinal && !scheduledCup) return null;
    }
    const scoreA = fixtureScore(teamA, teamB, round);
    const scoreB = fixtureScore(teamB, teamA, round);
    if(!Number.isFinite(scoreA) || !Number.isFinite(scoreB)) return null; // no usable result for this round
    if(/^hcap-[ab]-(fav|dog)$/.test(side)){
      const team = side.startsWith('hcap-a-') ? teamA : teamB;
      const prefix = 'R'+round+': '+team+' ';
      const label = selection?.label;
      if(typeof label !== 'string' || !label.startsWith(prefix))return null;
      const raw = label.slice(prefix.length).trim();
      if(!/^[+-]\d+(?:\.\d+)?$/.test(raw))return null;
      const line = Number(raw);
      if(!Number.isFinite(line) || (side.endsWith('-fav') ? line>=0 : line<=0))return null;
      const margin = (side.startsWith('hcap-a-') ? scoreA-scoreB : scoreB-scoreA)+line;
      return margin>0 ? 'WON' : margin<0 ? 'LOST' : 'VOID';
    }
    if(side==='res-draw')return scoreA===scoreB?'WON':'LOST';
    if(scoreA === scoreB){
      const advancement=/\b(to advance|to qualify|advancement)\b/i.test(selection?.label||'');
      if(advancement)return 'VOID';
      const cupMatch=(state.cupFixtures['FA CUP']||[]).some(f=>Number(f.round)===round&&
        ((resolveTeamName(f.teamA)===teamA&&resolveTeamName(f.teamB)===teamB)||(resolveTeamName(f.teamA)===teamB&&resolveTeamName(f.teamB)===teamA)));
      // Old cup picks without their accepted wording are ambiguous: leave them for review.
      if(cupMatch&&!/\bto win\b/i.test(selection?.label||''))return null;
      return 'LOST'; // In the displayed three-way match-result book, the draw is the winner.
    }
    const aWon = scoreA > scoreB;
    if(side === 'res-a') return aWon ? 'WON' : 'LOST';
    if(side === 'res-b') return aWon ? 'LOST' : 'WON';
    return null;
  }
  function computeRoundExtremeResult(parts){
    if(parts.length!==4 || !/^R\d+$/.test(parts[2]))return null;
    const round=Number(parts[2].slice(1)),team=resolveTeamName(parts[3]);
    const date=ROUND_DATES[round];
    // Scores can be present while a split/current round is still running.
    // Only offer grading after that round has completed and rolled forward.
    if(!Number.isInteger(round)||round<1||round>26||round>=state.currentRound||
       !date||Date.now()<sydneyKickoffUTC(date))return null;
    const teams=roundExtremeTeams(round);
    if(!teams.length||!teams.includes(team))return null;
    const scores=teams.map(t=>REAL_RESULTS[t]?.[round-1]);
    if(!scores.every(Number.isFinite))return null;
    const extreme=parts[1]==='win_round'?Math.max(...scores):Math.min(...scores);
    if(REAL_RESULTS[team][round-1]!==extreme)return 'LOST';
    // Accepted odds cannot be reduced for a dead heat without an agreed rule.
    // Leave tied highest/lowest selections for the existing admin override.
    return scores.filter(score=>score===extreme).length===1?'WON':null;
  }
  function computeLeaderAfterResult(parts){
    if(parts.length!==4 || !/^\d+$/.test(parts[2]))return null;
    const round=Number(parts[2]),scope=parts[1],team=resolveTeamName(parts[3]);
    const date=ROUND_DATES[round];
    if(!Number.isInteger(round)||round<1||round>26||!date||Date.now()<sydneyKickoffUTC(date))return null;
    let ranked;
    if(scope==='RODDY'){
      const teams=[...new Set(Object.values(H2H_DIVISIONS).flat())],scores=DATA.roddy_results||{};
      if(!teams.includes(team)||!teams.every(t=>Array.from({length:round},(_,i)=>scores[t]?.[i]).every(Number.isFinite)))return null;
      ranked=teams.map(t=>({team:t,points:0,scoreFor:scores[t].slice(0,round).reduce((a,b)=>a+b,0)}));
    }else{
      const teams=H2H_DIVISIONS[scope],schedule=H2H_SCHEDULE[scope];
      if(!teams?.includes(team)||!schedule||round>(scope==='ELIZA CUP (D1)'?26:23))return null;
      let played=false;
      for(let r=1;r<=round;r++){
        if(hasNoFixtures(scope,r))continue;
        const pairs=schedule[r-1]||[];
        if(!pairs.length||!divisionFixtureConfirmed(scope,r))return null;
        const seen=pairs.flat().filter(t=>teams.includes(t));
        if(seen.length!==teams.length||new Set(seen).size!==teams.length)return null;
        if(!pairs.every(([a,b])=>Number.isFinite(fixtureScore(a,b,r))&&Number.isFinite(fixtureScore(b,a,r))))return null;
        played=true;
      }
      if(!played)return null;
      ranked=computeDivisionStandings(scope,round);
    }
    ranked.sort((a,b)=>b.points-a.points||b.scoreFor-a.scoreFor);
    const top=ranked[0];
    const leaders=ranked.filter(row=>row.points===top.points&&row.scoreFor===top.scoreFor);
    if(!leaders.some(row=>row.team===team))return 'LOST';
    return leaders.length===1?'WON':null; // Unresolved top tie requires an organiser/admin decision.
  }
  function selectionNeedsResultReview(selection){
    if(selection.result && selection.result!=='PENDING')return false;
    if(computeSuggestedResult(selection.id,selection)!==null)return true;
    const parts=selection.id.split('|');
    if(parts[0]==='STREAK'){
      const div=findTeamDivision(streakTeam(parts[2])?.name);
      const target=parts[4]==='NEVER'?(div==='ELIZA CUP (D1)'?26:23):Number(parts[4]?.slice(1));
      return Number.isInteger(target)&&target<state.currentRound;
    }
    const round=getPickRound(selection.id);
    return Number.isInteger(round)&&round>=1&&round<state.currentRound;
  }
  function betHasReviewableResult(bet){
    if((bet.status||'PENDING')!=='PENDING' || !Array.isArray(bet.selections)) return false;
    return bet.selections.some(selectionNeedsResultReview);
  }
  // Derives the pausable "category" (a whole market, not one team's row in
  // it) from a pick ID. FUT|division|marketKey|team -> division|marketKey.
  // cupTag|marketKey|team -> cupTag|marketKey. ECLGROUP|group|team ->
  // ECLGROUP|group. Anything else (H2H, LEADAT, SPECIALFIX, etc.) has no
  // category-pause concept -- those are governed by round open/close instead.
  function pickCategory(id){
    const parts = id.split('|');
    if(parts[0] === 'STREAK') return 'STREAK|'+parts[1];
    if(parts[0] === 'FUT') return parts[1] + '|' + parts[2];
    if(parts[0] === 'FACUP' || parts[0] === 'ECL') return parts[0] + '|' + parts[1];
    if(parts[0] === 'ECLGROUP') return parts[0] + '|' + parts[1];
    return null;
  }
  // Whether a pick is currently unbettable, given the admin's close scope.
  // 'h2h' scope (the default) only ever blocks picks tied to the exact
  // current round; 'all' scope blocks everything, including season-long
  // futures, while betting's closed.
  // Same blocking rule as isPickBlocked's round logic, but for checking a
  // round directly (e.g. to decide whether to show a market's full list at
  // all) rather than one specific pick.
  function submissionClockClosed(){
    if(Number(state.currentRound) === 1 &&
       Date.now() >= Date.parse('2026-10-16T19:55:00+11:00')) return true;
    // Other rounds retain their existing deliberate-reopen behaviour.
    return scheduledCloseDue() && state.lastAutoClosedRound !== state.currentRound;
  }
  async function refreshSubmissionControls(){
    const fields={bilbbet2_round_betting_open:'roundBettingOpen',bilbbet2_close_scope:'closeScope',
      bilbbet2_paused_categories:'pausedCategories',bilbbet2_last_autoclosed_round:'lastAutoClosedRound',
      bilbbet2_h2h_schedule_confirmed:'h2hRealScheduleConfirmed',bilbbet2_divisions_announced:'divisionsAnnounced',
      bilbbet2_current_round_override:'currentRoundOverride'};
    try{
      await loadTrustedPrices();
      const data=await secureRead(Object.keys(fields));
      for(const [key,value]of Object.entries(data))if(value!==null)state[fields[key]]=value;
      state.currentRound=Number(await secureRpc('bilbbet_current_round'));
      return true;
    }catch(e){alert('Could not verify lockout. Nothing was submitted. '+e.message);return false;}
  }
  async function saveConfirmedEntry(key,value){
    try{return await sset(key,value);}catch(e){alert('Your entry was not saved. '+e.message);return false;}
  }

  function isRoundBlocked(round){
    if(round < state.currentRound) return true;
    if(state.roundBettingOpen && !submissionClockClosed()) return false;
    if(round === state.currentRound) return true;
    return state.closeScope === 'all';
  }

  function confirmedCupFixturePick(id){
    const parts = id.split('|');
    if(parts.length !== 5 || parts[0] !== 'H2H') return false;
    const [,kind,roundTag,a,b] = parts;
    if(!['res-a','res-b','hcap-a-fav','hcap-a-dog','hcap-b-fav','hcap-b-dog'].includes(kind)) return false;
    if(!/^R\d+$/.test(roundTag) || a === b) return false;
    const round = Number(roundTag.slice(1));
    const active = new Set((DATA.admin_teams || [])
      .filter(t => ![null,undefined,'','INACTIVE'].includes(t.status))
      .map(t => t.name));
    if(!active.has(a) || !active.has(b)) return false;
    const faRound = !!getCupRoundInfo('FA CUP',round), eclRound = !!getCupRoundInfo('ECL',round);
    if(!faRound && !eclRound) return false;
    const samePair = pair => Array.isArray(pair) && pair.length === 2 &&
      ((pair[0] === a && pair[1] === b) || (pair[0] === b && pair[1] === a));
    const official = DATA.official_fa_cup_draw;
    if(round === 1 && faRound){
      if(!official || official.season !== '2026-27' ||
         Number(official.preliminary_round) !== 1 ||
         !(official.preliminary || []).some(samePair)) return false;
    }
    if(faRound && (state.cupFixtures['FA CUP'] || []).some(f =>
      Number(f.round) === round && samePair([f.teamA,f.teamB]))) return true;
    return eclRound && eclFixtureConfirmed(a, b, round, samePair);
  }
  // An ECL tie is bettable once the admin has entered it for that round and both
  // teams are ECL entrants; in the group stage they must also share a group.
  function eclFixtureConfirmed(a, b, round, samePair){
    if(!(state.cupFixtures.ECL || []).some(f => Number(f.round) === round && samePair([f.teamA,f.teamB]))) return false;
    try{
      const rules = ROSTER_RULES.ecl_rules || {};
      const field = (rules.field_team_ids || []).map(id => (DATA.admin_teams || []).find(t => String(t.id).padStart(3,'0') === String(id).padStart(3,'0'))?.name).filter(Boolean);
      if(!field.includes(a) || !field.includes(b)) return false;
      if(!(rules.group_matchdays || []).includes(round)) return true;
      return Object.values(state.eclGroups || {}).some(teams => (teams || []).includes(a) && (teams || []).includes(b));
    }catch(error){ return false; }
  }

  function divisionFixtureConfirmed(div, round){
    return (ROSTER_RULES.confirmed_division_fixture_rounds?.[div] || [])
      .includes(Number(round));
  }
  function confirmedLeagueFixturePick(id){
    const parts = id.split('|');
    if(parts.length !== 5 || parts[0] !== 'H2H') return false;
    const round = Number(String(parts[2]).replace(/^R/,''));
    return Object.keys(H2H_DIVISIONS).some(div =>
      divisionFixtureConfirmed(div,round) &&
      (H2H_SCHEDULE[div]?.[round-1] || []).some(([a,b]) =>
        (a===parts[3] && b===parts[4]) ||
        (a===parts[4] && b===parts[3])));
  }
  function finalRosterMarketHeld(id){
    if(confirmedCupFixturePick(id)) return false;
    if(!ROSTER_RULES.final_roster_market_hold) return false;
    const parts = id.split('|');
    if(ROSTER_RULES.competition_futures_ready && ['FUT','FACUP','ECL'].includes(parts[0])) return false;
    if(parts[0] === 'FUT' && parts[1] === 'RODDY' && ROSTER_RULES.roddy_markets_ready) return false;
    if(parts[0] === 'FACUP' || parts[0] === 'FUT' && parts[1] === 'RODDY' || parts[0] === 'LEADAT' && parts[1] === 'RODDY') return true;
    if(parts[0] === 'SPECIALFIX' && ['charity','philanthropy'].includes(parts[1])) return true;
    const pool = (DATA.admin_teams || []).filter(t => String(t.status).startsWith('DIVISION 3')).map(t => t.name);
    return parts.some(part => part.startsWith('DIVISION 3') || pool.includes(resolveTeamName(part)));
  }
  function adminParticipationBlocked(){return !!state.user?.isAdmin;}
  function rejectAdminParticipation(){
    if(!adminParticipationBlocked())return false;
    alert('Admin accounts cannot bet or submit tips. Use a separate player account to participate.');
    return true;
  }
  function adminParticipationNotice(){
    return '<div class="bb-card" role="status" style="padding:12px;color:#ddd;">Admin account: betting and tipping are disabled. Management tools and public results remain available.</div>';
  }
  function isPickBlocked(id){
    if(id.startsWith('FACUP|') &&
       (DATA.official_fa_cup_draw?.eliminated_teams || [])
         .some(team=>sameTeam(team,id.split('|')[2]))) return true;
    if(id.startsWith('JOIN|')){
      const [,code,teamId]=id.split('|');
      const m=joinMarkets.find(m=>m.code===code);
      return !m||joinMarketBlocked(m)||!m.contenders.some(c=>c.id===teamId&&!c.joined);
    }
    if(finalRosterMarketHeld(id)) return true;
    if(id.startsWith('H2H|') && !confirmedCupFixturePick(id) && !confirmedLeagueFixturePick(id) && (FIXTURES_ARE_PLACEHOLDER || !state.h2hRealScheduleConfirmed)) return true;
    if(partialRelease() && !(ROSTER_RULES.competition_futures_ready && ['FUT','FACUP','ECL'].includes(id.split('|')[0])) && !(id.startsWith('FUT|RODDY|') && ROSTER_RULES.roddy_markets_ready)){
      const parts = id.split('|');
      if(parts.some(part => part.startsWith('DIVISION 3') ||
        DIV3_CONFERENCES.some(div => (H2H_DIVISIONS[div] || []).includes(part)))) return true;
    }
    const category = pickCategory(id);
    if(category && state.pausedCategories[category]) return true;
    const r = getPickRound(id);
    // A round that's already been played has a fully public, known outcome --
    // always blocked regardless of open/close state. Leaving this to the
    // round-close toggle alone was a real gap: only the CURRENT round was
    // ever protected, so anyone could select an already-finished round
    // (the dropdown disabling past rounds is cosmetic only, not a real
    // barrier) and bet on an outcome that's already certain.
    if(r !== null && r < state.currentRound) return true;
    if(state.roundBettingOpen && !submissionClockClosed()) return false;
    if(r !== null && r === state.currentRound) return true;
    return state.closeScope === 'all';
  }
  async function toggleCategoryPause(category){
    if(state.pausedCategories[category]) delete state.pausedCategories[category];
    else state.pausedCategories[category] = true;
    await sset('bilbbet2_paused_categories', state.pausedCategories);
    render();
  }
  const K = 8;

  const FUTURE_DIVS = Object.keys(FUTURES.divisions);
  const BASE_TABS = ['HOME', 'FUTURES', 'H2H', 'TIPPING', 'SPECIALS', 'STATS', 'BETTING LEDGER', 'MY BETS'];
  // The roster and every division are public. Keep the legacy query
  // functions for existing render callers, without obsolete launch switches.
  const CURTAINED_TABS = ['FUTURES', 'H2H', 'TIPPING'];
  // Legacy pricing/publication paths still use these constants. Removing the
  // obsolete UI switch must not change their quoted prices or fixture guards.
  const EARLY_DIV12_RELEASE = true;
  const EARLY_DIVISIONS = ['ELIZA CUP (D1)', 'DIVISION 2A', 'DIVISION 2B'];
  function partialRelease(){ return false; }
  function availableDivision(div){ return true; }
  function curtainDown(){ return false; }
  function currentTabs(){
    const base = curtainDown() ? BASE_TABS.filter(t => !CURTAINED_TABS.includes(t)) : BASE_TABS;
    return state.user && state.user.isAdmin ? [...base, 'ADMIN'] : base;
  }

  // Embed mode: a stripped-down, read-only view of just the Home tab, for
  // embedding on other sites (e.g. the Eliza Cup site's own page) via
  // iframe. Detected once from the URL and never changes for the life of
  // this page load. Deliberately checked via a real query param rather
  // than assumed from context, so the normal in-app experience is 100%
  // unaffected unless this exact param is present.
  const EMBED_MODE = new URLSearchParams(window.location.search).get('embed') === 'home';
  const FIXTURE_SHARE_MODE = window.location.pathname.endsWith('/fixtures.html');

  let state = {
    screen:'main', user:null, error:'', info:'', loginModalOpen:false,
    username:'', pin:'', adminLoginMode:false, storageDegraded:false,
    activeTab:'HOME',
    futuresPriceView: initialFuturesPriceView(),
    futuresSort:'price',
    futureMarketTab: FUTURE_DIVS.length ? Object.keys(FUTURES.market_labels)[0] : null,
    teamA:'', teamB:'', h2hRound:1, h2hMarket:null,
    h2hSubTab: FUTURE_DIVS[0], h2hFixtureMarket: null,
    h2hCsvJob:null, h2hCsvMessage:'',
    futuresSubTab: FUTURE_DIVS[0],
    slip:[], stake:50, betMode:'multi', useBoost:false, showImpliedChance:false,
    myBets:null,
    adminPunters:null, adminBets:null, novelty:null, statsData:null, suggestions:null, suggestionText:'', feedback:null,
    currentRound: 1,       // the next round yet to be played; anything before this is "past" --
                            // auto-derived from round_dates.json + today's date at boot (see
                            // deriveCurrentRoundFromDate), UNLESS currentRoundOverride below is set
    currentRoundOverride: null, // admin-forced round, for a genuine edge case round_dates.json
                                 // doesn't reflect (a real-world bye week or schedule slip) -- null
                                 // means "trust the automatic derivation", which is the normal state
    leadingAtRound: 1,
    specialsRound: 1,
    specialsExtremeExpanded: null, // 'win_round' | 'lose_round' | 'charity' | 'philanthropy' | null -- which list is open
    refreshingFeatured: false, refreshedFeaturedInfo: '',
    editingNoveltyId: null,
    cupFixtureMarketStage: null,
    playoffFixtureMarketStage: null,
    specialsSelection: { win_round: '', lose_round: '', charity: '', philanthropy: '' },
    specialsSubTab: 'round',
    teamSearchOpen: false, teamSearchQuery: '',
    teamDirectoryOpen: false, teamDirectoryQuery: '', viewingTeamProfile: null, teamProfileSubTab: 'OVERVIEW', teamProfileBilbbetData: null,
    registeringMode: false, customNameMode: false, tipReminderOptIn: true,
    tosModalOpen: false, tosMode: 'view', tosAgreed: false, readMeModalOpen: false,
    tutorialModalOpen: false, tutorialStep: 0, welcomeModalOpen: false, installAppModalOpen: false,
    mobileNavOpen: false,
    contactUsModalOpen: false, feedbackCategory: '', feedbackOtherText: '', feedbackSubmitted: false,
    formModalOpen: false, formModalTeam: null,
    tippingSubTab: 'PICKS', tippingSection: 'ELIZA', tippingRound: null, tippingViewRound: null, tippingData: null, tippingPending: {}, tippingAllPicks: null, round1LegacyTips: false,
    tippingRewardChecked: null, tippingRewardBanner: null, tipReminderStatus: null,
    perfectRoundStatus: {}, // cache keyed by `${username}|${round}|${sectionKey}` -- true only, never explicitly false/missed (see loadPerfectRoundStatus)
    publicBets:null,publicBetsError:'',publicBetsUpdated:null,publicBetsSkipped:0,publicBetsPage:1,
    publicBetsFilters:{punter:'',status:'ALL',type:'ALL',round:'ALL',sort:'newest'},
    preseasonData: null, preseasonPending: {}, preseasonLeaderboard: null, preseasonResults: null, preseasonAllPicks: null, openHelpTip: null, homeTippingNudge: null, txHistory: null, txHistoryExpanded: false, recentWinners: null, trashTalkBanner: null,
    tippingLeaderboardMode: 'OVERALL', tippingLeaderboardRound: null, tippingLeaderboard: null, leaderboardKind: 'WEEKLY',
    tippingLeaderboardSection: 'OVERALL', tippingLeaderboardSortBy: 'oddsPoints', tippingLeaderboardSortDir: 'desc',
    preseasonLeaderboardSortBy: 'oddsPoints', preseasonLeaderboardSortDir: 'desc',
    cupFixtures: { 'FA CUP': [], 'ECL': [] },
    seasonClosed: { ELIZA: false, DIV2: false, DIV3: false, ALL: false },
    currentSeasonLabel: null, // set on boot from persistence (see loadAllData), or auto-derived on first-ever run
    cupFixtureMarket: null,
    cupAdminEntry: { 'FA CUP': {teamA:'', teamB:''}, 'ECL': {teamA:'', teamB:''} },
    cupCalendarOverrides: { 'FA CUP': {}, 'ECL': {} },  // round -> stage name string, or false to force "not a cup round"
    playoffFixtures: {},
    playoffFixtureMarket: null,
    playoffSubTab: 'DIVISION 2A',
    playoffAdminEntry: {},
    adminSubTab: 'season',
    adminBetsFilterUser: '', adminBetsFilterStatus: 'ALL', adminBetsFilterType: 'ALL',
    adminBetsSortBy: null, adminBetsSortDir: 'desc',
    betSubmissionInProgress: false,
    homeBestValueWinner: null, homeBestBet: null, featuredFixturesData: null, homeMedianSpecialsData: null, homeMedianSpecialsRound: null,
    eclGroups: { A: [], B: [], C: [] },
    eclGroupAdminPick: '',
    roundBettingOpen: true,
    electionBettingOpen: true,
    divisionsAnnounced: false,
    r1FixtureImportText: '', r1FixtureOverride: null,
    manualBettingControl: false,
    h2hRealScheduleConfirmed: false,
    closeScope: 'h2h', // 'h2h' or 'all' -- which markets the current closure covers
    pausedCategories: {},
    oddsRefreshRequested: false,
  };

  // For building an HTML element id out of a value that might contain
  // spaces or other characters -- e.g. division names like "DIVISION 2".
  // A raw space in an id, while sometimes rendered by browsers, is invalid
  // per the HTML spec and breaks the moment it is queried via
  // document.querySelector('#'+id), since a CSS id selector treats a space
  // as a descendant combinator, not part of the id -- this was the actual
  // cause of a real, long-standing bug (attachHandlers throwing partway
  // through on every single render, silently breaking every button wired
  // up after it in the same function, found via a browser console error).
  function idSafe(s){ return String(s).replace(/[^a-zA-Z0-9_-]/g, '-'); }
  function esc(s){ return String(s).replace(/[&<>"'\x27]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  // correct-tips counts can now include .5 values from drawn fixtures --
  // show whole numbers cleanly (3, not 3.0) and only add a decimal place
  // when there's genuine half-credit to show (3.5).
  function fmtCorrect(n){ return Number.isInteger(n) ? String(n) : n.toFixed(1); }
  function fmt(n){ return Number(n||0).toLocaleString(undefined,{maximumFractionDigits:2}); }
  // Payouts round to the nearest hundredth of a clam now that stakes can be
  // fractional (down to 0.01) -- rounding to a whole clam made sense back
  // when stakes were whole numbers, but now silently discards real fractions
  // of a clam a punter is actually owed (or short-changes a settled bet).
  function round2(n){ return Math.round((n||0) * 100) / 100; }

  // ---------- Logo provision: teams, divisions, competitions ----------
  // Drop image files into these paths (relative to index.html) and they'll be
  // picked up automatically, no code changes needed:
  //   assets/logos/teams/<slug>.png         e.g. assets/logos/teams/big-mac-fc.png
  //   assets/logos/divisions/<slug>.png     e.g. assets/logos/divisions/division-2a.png
  //   assets/logos/competitions/<slug>.png  e.g. assets/logos/competitions/fa-cup.png
  // Until a given file exists, that badge silently falls back to a coloured
  // circle with the name's initials -- nothing breaks, nothing shows a broken
  // image icon. Uses the browser's own image-load failure (onerror) to detect
  // a missing file, since a static site has no way to check in advance.
  function logoSlug(name){
    return String(name).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
  }
  function logoInitials(name){
    const words = String(name).replace(/[^A-Za-z0-9 ]/g,' ').trim().split(/\s+/).filter(Boolean);
    if(!words.length) return '?';
    if(words.length === 1) return words[0].slice(0,2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
  }
  // Divisions/competitions reuse the same colours as their tab ribbons, for
  // visual consistency; anything not in this list (i.e. every team) gets a
  // deterministic colour derived from its own name instead, so the same team
  // always gets the same colour without needing a lookup table for the whole roster.
  const KNOWN_ENTITY_COLORS = {
    'ELIZA CUP (D1)': '#28427c', 'DIVISION 2A': '#bc3532', 'DIVISION 2B': '#990000',
    'DIVISION 3A': '#6aa84f', 'DIVISION 3B': '#274e13', 'DIVISION 3C': '#3c8565', 'FA CUP': '#0a2f85', 'ECL': '#111111', 'RODDY': '#ffdd00',
  };
  function logoColor(name){
    if(KNOWN_ENTITY_COLORS[name]) return KNOWN_ENTITY_COLORS[name];
    let hash = 0;
    for(let i=0;i<name.length;i++) hash = (hash*31 + name.charCodeAt(i)) >>> 0;
    return `hsl(${hash % 360}, 45%, 32%)`;
  }
  function logoBadge(kind, name, size, imagePath){
    size = size || 26;
    const slug = logoSlug(name);
    const path = imagePath || 'assets/logos/' + kind + 's/' + slug + '.png';
    const color = logoColor(name);
    const fg = (kind === 'competition' && name === 'RODDY') ? '#1b1b1b' : '#fff'; // gold badge needs dark text to stay legible
    const initial = esc(logoInitials(name));
    return `<span style="position:relative;display:inline-block;width:${size}px;height:${size}px;min-width:${size}px;vertical-align:middle;">
      <span style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;border-radius:50%;background:${color};color:${fg};font-size:${Math.round(size*0.38)}px;font-weight:700;">${initial}</span>
      <img src="${esc(path)}" alt="" style="position:absolute;top:0;left:0;width:100%;height:100%;border-radius:50%;object-fit:contain;" onerror="this.style.display='none';" onload="this.previousElementSibling.style.background='#1b1b1b';this.previousElementSibling.textContent='';"/>
    </span>`;
  }
  const TEAM_LOGO_FILES_BY_ID = {
  "001": "dinkin-crfc.png",
  "002": "jarvis-zebras.png",
  "003": "nukeforrest-nukes.png",
  "004": "lindon-chevella-fc.png",
  "005": "tbcfc.png",
  "006": "spooners-fc.png",
  "007": "stairway-to-evans.png",
  "009": "zen-garden-c-f.png",
  "011": "for-vuck-s-sake-fc.png",
  "012": "garry-wallah-united.png",
  "018": "casual-approach.png",
  "019": "kallo-fc.png",
  "020": "sauce-fc.png",
  "021": "alaskan-bull-worms.png",
  "022": "bc-united-zebras.png",
  "024": "dw-about-it-fc.png",
  "025": "fc-tikitoka.png",
  "026": "give-us-wang.png",
  "028": "justiceformoon-fc.png",
  "029": "mongrel-garden.png",
  "030": "nanistate.png",
  "034": "zen-pij-fc.png",
  "037": "best-of-a-bad-bench.png",
  "040": "frogbert-football.png",
  "041": "harvey-frekes.png",
  "042": "sons-of-valhalla.png",
  "043": "inter-milanovic.png",
  "049": "victory.png",
  "050": "victoryrules.png",
  "052": "3dogs.png",
  "053": "aarongurdwoodreich.png",
  "055": "albanian-boars.png",
  "056": "big-mac-fc.png",
  "057": "brexit-lads.png",
  "063": "jerry-the-painter.png",
  "064": "lalas-leven.png",
  "065": "loaves-fishes.png",
  "066": "sydney-oleee.png",
  "067": "manchesthair-utd.png",
  "068": "royal-kc-united-fc.png",
  "069": "silverman-s-xi.png",
  "072": "the-waine-train.png",
  "073": "top-kuolity.png",
  "074": "x2-strange.png",
  "075": "afc-big-red-port.png",
  "077": "carnegie-dachshunds-fc.png",
  "080": "the garucci-show.png",
  "081": "payne-in-the-neck-fc.png",
  "082": "reapers-fc.png",
  "083": "rotorua-united.png",
  "085": "fully-scicluna.png",
  "087": "tsatas-dip.png",
  "088": "the-drone-police.png",
  "089": "ballers.png",
  "091": "GALUCTASARY.png",
  "092": "sk-sturm-melbourne.png",
  "096": "garncelona.png",
  "102": "succulent-chinese-meal.png",
  "103": "ruby-fc.png"
};
  const TEAM_LOGO_ASSET_VERSION = '407905333255';
  function teamLogo(name, size){
    const key = String(name).toLowerCase().replace(/[^a-z0-9]/g, '');
    const teams = DATA.admin_teams || [];
    let matches = teams.filter(t =>
      String(t.name).toLowerCase().replace(/[^a-z0-9]/g, '') === key
    );
    if(!matches.length){
      matches = teams.filter(t =>
        String(t.prev_names || '').split(',').some(n =>
          n.toLowerCase().replace(/[^a-z0-9]/g, '') === key
        )
      );
    }
    const file = matches.length === 1
      ? TEAM_LOGO_FILES_BY_ID[String(matches[0].id).padStart(3,'0')] : null;
    return logoBadge('team', name, size, file
      ? 'assets/logos/teams/' + encodeURIComponent(file) + '?v=' + TEAM_LOGO_ASSET_VERSION
      : 'assets/logos/teams/' + logoSlug(resolveLogoName(name)) + '.png');
  }
  // Visual-only logo alias, kept as a general-purpose escape hatch -- e.g.
  // if a genuinely new name shows up with no matching real team at all.
  // Turned out unnecessary for the election candidates: "DW Bout It FC"
  // and "Justiceformoon" were just spelling/formatting slips on the real
  // team names (DW ABOUT IT FC, JUSTICEFORMOON FC), fixed directly in
  // ELECTION_CANDIDATES et al. rather than aliased. Does NOT affect
  // strength/coefficient lookups, odds, or anything else that uses the
  // name as an identity -- teamLogo() is the only thing that consults this.
  const TEAM_LOGO_ALIAS = {
    'JUAN EL MAGICO FC': 'TSATAS DIP',
    'SONS OF VALHALLA': 'HEILAN COOS',
  };
  function resolveLogoName(name){ return TEAM_LOGO_ALIAS[name] || name; }

  // Shortens a team name to a consistent length for the Tipping picker
  // specifically, where two full name+odds combos have to fit side by side
  // (or stacked full-width on mobile) -- team names here range from short
  // ("Deer Park") to quite long ("Best of a Bad Bench"), and even with
  // wrapping enabled, letting them vary freely made the picker feel
  // inconsistent and occasionally still crowded the odds on narrow screens.
  // Truncating to a fixed max length keeps every row a predictable width;
  // the full name is always still available via the title tooltip.
  function abbrevTeam(name, maxLen=12){
    if(name.length <= maxLen) return name;
    return name.slice(0, maxLen-1).trimEnd() + '\u2026';
  }
  function siteLogoBadge(size){
    size = size || 32;
    return `<span style="position:relative;display:inline-block;width:${size}px;height:${size}px;min-width:${size}px;vertical-align:middle;">
      <span style="display:flex;align-items:center;justify-content:center;width:100%;height:100%;border-radius:50%;background:#ffdd00;color:#1b1b1b;font-size:${Math.round(size*0.42)}px;font-weight:700;">B</span>
      <img src="assets/logos/site.png" alt="" style="position:absolute;top:0;left:0;width:100%;height:100%;border-radius:50%;object-fit:contain;" onerror="this.style.display='none';" onload="this.previousElementSibling.style.background='#1b1b1b';this.previousElementSibling.textContent='';"/>
    </span>`;
  }
  // Platform-wide rule: every date/time shown anywhere is Sydney time, correct
  // for whichever of AEST/AEDT actually applies on that date -- never the
  // viewer's own browser timezone. Intl's IANA timezone database handles the
  // daylight-saving transition dates automatically; nothing here is hardcoded.
  const SYDNEY_TZ = 'Australia/Sydney';
  function fmtDate(ts){
    const d = new Date(ts);
    return new Intl.DateTimeFormat('en-AU', {
      timeZone: SYDNEY_TZ, day:'2-digit', month:'2-digit', year:'numeric',
      hour:'2-digit', minute:'2-digit', hour12:true, timeZoneName:'short',
    }).format(d);
  }
  // Sydney's UTC offset is +10 (AEST) or +11 (AEDT) depending on the date --
  // this reads the real offset for a specific date from the timezone
  // database rather than assuming either one.
  function sydneyOffsetHours(dateStr){
    const probe = new Date(dateStr + 'T12:00:00Z'); // midday UTC, safe from any day-boundary edge case
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: SYDNEY_TZ, timeZoneName: 'longOffset' }).formatToParts(probe);
    const tzPart = parts.find(p => p.type === 'timeZoneName');
    const match = tzPart && tzPart.value.match(/GMT([+-]\d+)/);
    return match ? parseInt(match[1], 10) : 11; // AEDT as the safer fallback if parsing ever fails
  }
  // No kickoff times are given for A-League-style rounds, only dates -- per
  // house rule, the round's first match is assumed to kick off at 7:00pm
  // Sydney time, DST-adjusted for that specific date.
  function sydneyKickoffUTC(dateStr){
    if(dateStr === '2026-10-16')
      return new Date('2026-10-16T19:55:00+11:00');
    const offset = sydneyOffsetHours(dateStr);
    const utcHour = 19 - offset; // 7pm Sydney is always still the same UTC calendar date, since the offset (10-11h) never pushes it past midnight backward
    return new Date(dateStr + 'T' + String(utcHour).padStart(2,'0') + ':00:00Z');
  }
  function uid(){ return Date.now().toString(36)+Math.random().toString(36).slice(2,7); }

  // ---------- storage: Supabase (if configured) -> window.storage (Claude's
  // artifact panel) -> in-memory (last resort, this browser tab only) ----------
  // Fill these in from your own Supabase project (Project Settings -> API)
  // after running supabase/schema.sql once in the SQL editor. Leave them as
  // the placeholder strings to skip Supabase and fall back automatically.
  const SUPABASE_URL = 'https://dhgkrlimitbordddcaqo.supabase.co';
  const SUPABASE_ANON_KEY = 'sb_publishable_fWZvXvtCp1YhfuU47H3fjQ_zDIFGHCB';
  function readSecureSession(){
    try { return JSON.parse(localStorage.getItem('bilbbet_secure_session') || 'null'); }
    catch(e){ return null; }
  }
  let secureSession = readSecureSession();
  async function secureRpc(name, args = {}){
    if(!supabaseClient) throw new Error('The live connection is required. Please reload.');
    const {data,error}=await supabaseClient.rpc(name,args);
    if(error) throw new Error(error.message);
    if(data?.error) throw new Error(data.error);
    return data;
  }
  async function refreshPublishedResultContext(){
    try{
      const response=await fetch(SUPABASE_URL+'/functions/v1/sync-published-results',{
        method:'POST',headers:{apikey:SUPABASE_ANON_KEY,'Content-Type':'application/json'},body:'{}',signal:AbortSignal.timeout(12000)
      });
      if(!response.ok)throw new Error('Published results sync unavailable');
      return await response.json();
    }catch(error){console.warn('Keeping the existing server round:',error.message);return null;}
  }
  async function secureRead(keys){ return await secureRpc('bilbbet_read',{p_keys:keys}); }
  async function secureSignIn(username,pin){
    const data=await secureRpc('bilbbet_login',{p_username:username,p_pin:pin});
    secureSession={token:data.token,username:data.user.username};
    localStorage.setItem('bilbbet_secure_session',JSON.stringify(secureSession));
    return data.user;
  }
  async function secureSignOut(){
    try { if(secureSession) await secureRpc('bilbbet_logout'); }
    finally { secureSession=null; localStorage.removeItem('bilbbet_secure_session'); forgetRememberedUsername(); }
  }

  let supabaseClient = null;
  if(SUPABASE_URL.startsWith('http') && SUPABASE_ANON_KEY && typeof window !== 'undefined' && window.supabase){
    try { supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth:{persistSession:false}, global:{fetch:async(input,init={})=>{
        const headers=new Headers(init.headers || input.headers || {});
        if(secureSession?.token)headers.set('x-bilbbet-session',secureSession.token);
        return await fetch(input,{...init,headers});
      }}
    }); }
    catch(e) { console.error('Supabase client failed to initialise:', e); }
  }

  const memoryStore = {};
  const hasRealStorage = typeof window !== 'undefined' && window.storage && typeof window.storage.get === 'function';
  // Tracked live, not just inferred from config at startup -- Supabase can be
  // configured correctly and still fail at runtime (paused project, network
  // issue, quota), and that's exactly the case punters most need a warning
  // about, since everything LOOKS like it's working right up until a refresh
  // wipes it. usingMemoryFallback flips true the moment a write actually
  // lands in the memory-only store; state.storageDegraded mirrors it so the
  // UI can show a persistent banner.
  let usingMemoryFallback = false;

  async function sget(key){
    const data=await secureRead([key]);
    return data[key] ?? null;
  }
  async function sgetMany(keys){
    const values={};
    const unique=[...new Set(keys)];
    for(let i=0;i<unique.length;i+=100)Object.assign(values,await secureRead(unique.slice(i,i+100)));
    return keys.map(key=>values[key]??null);
  }
  async function sset(key,val){
    // Only admins persist shared price caches.
    if(!state.user?.isAdmin && (key.startsWith('bilbbet2_featured_') || key.startsWith('bilbbet2_best_value_winner_'))) return false;
    const saved=await secureRpc('bilbbet_write',{p_key:key,p_value:val,p_delete:false});
    if(['bilbbet2_cup_fixtures','bilbbet2_playoff_fixtures','bilbbet2_season_closed',
      'bilbbet2_divisions_announced','bilbbet2_h2h_schedule_confirmed','bilbbet2_current_season_label',
      'bilbbet2_preseason_results','bilbbet2_current_round_override','bilbbet2_novelty_index','bilbbet2_ecl_groups','bilbbet2_r1_fixture_override','bilbbet2_round_betting_open','bilbbet2_close_scope','bilbbet2_paused_categories'].includes(key) || key.startsWith('bilbbet2_novelty:') || key.startsWith('bilbbet2_featured_') || key.startsWith('bilbbet2_home_median_'))scheduleRewardSync();
    return saved;
  }
  // A genuine delete, not sset(key, null) -- the kv_store table's value
  // column is NOT NULL, so upserting a JS null there fails the Supabase
  // write outright and silently falls back to in-memory storage (which
  // is exactly what triggered the "running without a persistent
  // connection" banner after this was first written the wrong way).
  async function sdelete(key){
    return await secureRpc('bilbbet_write',{p_key:key,p_value:null,p_delete:true});
  }
  async function getIndex(name){ return (await sget(name)) || []; }
  async function addToIndex(name, id){ const list = await getIndex(name); if(!list.includes(id)){ list.push(id); await sset(name, list); } }
  async function removeFromIndex(name, id){
    const list = await getIndex(name);
    const filtered = list.filter(x => x !== id);
    if(filtered.length !== list.length) await sset(name, filtered);
  }

  // Permanently deletes a punter account and everything tied to it -- the
  // user record, every bet, every week's tips, and any pre-season picks.
  // Distinct from "kick" (blocks future participation, keeps history) and
  // "reset registration" (clears balance, keeps the account) -- neither of
  // those actually removes a test account's data from view, which is the
  // whole point of this one. Irreversible, so gated behind typing the
  // exact username rather than a plain confirm() dialog.
  async function deletePunterAccount(username){
    await withUserLock(username, async () => {
      const u = await getUser(username);
      if(!u) return;
      const betIds = await getIndex('bilbbet2_bets_index_' + username.toLowerCase());
      for(const id of betIds){
        await sdelete('bilbbet2_bet:'+id);
        await removeFromIndex('bilbbet2_all_bets_index', id);
      }
      await sdelete('bilbbet2_bets_index_' + username.toLowerCase());
      for(let r = 1; r <= SEASON_MAX_ROUND; r++){
        await sdelete(tipStorageKey(username, r));
      }
      await sdelete(preseasonStorageKey(username));
      await sdelete('bilbbet2_user:' + username.toLowerCase());
      await removeFromIndex('bilbbet2_users_index', username);
    });
    await loadAdminData();
  }

  // Every balance change, across every source (bets, admin adjustments,
  // registration bonus, tip rewards) -- so a punter has one place to see
  // the full, honest history of why their balance is what it is, not just
  // the bet-shaped subset "My Bets" shows. Mirrors the exact index+record
  // pattern already used for bets, for the same reason: an append-only
  // list of individually-keyed records avoids ever re-writing a growing
  // shared blob, so two balance changes landing close together can't
  // race and silently overwrite each other's log entry.
  async function logTransaction(username, type, amount, balanceAfter, reason){
    const tx = { id: uid(), username, type, amount, balanceAfter, reason, timestamp: Date.now() };
    await sset('bilbbet2_tx:' + tx.id, tx);
    await addToIndex('bilbbet2_tx_index_' + username.toLowerCase(), tx.id);
  }
  // A global, cross-user feed of tipping reward wins specifically -- not a
  // duplicate of the per-user transaction log (which already records
  // every balance change for that one user), but the only way to answer
  // "who's won what recently" across everyone without fetching every
  // single user's own transaction history one by one.
  async function logGlobalWinner(username, category, amount, reason, round){
    const entry = { id: uid(), username, category, amount, reason, round: round || null, timestamp: Date.now() };
    await sset('bilbbet2_winner:' + entry.id, entry);
    await addToIndex('bilbbet2_winners_index', entry.id);
  }
  async function submitFeedback(username, category, comment){
    const entry = { id: uid(), username: username || 'Guest', category, comment: comment || null, timestamp: Date.now() };
    await sset('bilbbet2_feedback:' + entry.id, entry);
    await addToIndex('bilbbet2_feedback_index', entry.id);
  }
  async function getUser(u){ return await sget('bilbbet2_user:' + u.toLowerCase()); }
  // "Remember me" login persistence: sget/sset are backed by a single
  // *shared* Supabase table (or its shared-storage fallback), the same
  // store every visitor reads from -- using that for "who's logged in on
  // this device" would leak one browser's session into everyone else's.
  // Genuine browser-local localStorage is the right tool here, and isn't
  // used anywhere else in this app. Wrapped defensively since localStorage
  // can throw (private browsing, disabled storage, non-browser preview).
  const REMEMBERED_USERNAME_KEY = 'bilbbet2_remembered_username';
  function rememberUsername(username){ try{ localStorage.setItem(REMEMBERED_USERNAME_KEY, username); }catch(e){} }
  function forgetRememberedUsername(){ try{ localStorage.removeItem(REMEMBERED_USERNAME_KEY); }catch(e){} }
  function getRememberedUsername(){ try{ return localStorage.getItem(REMEMBERED_USERNAME_KEY); }catch(e){ return null; } }
  // Serializes any read-modify-write sequence on the SAME user's record,
  // regardless of which function initiates it. Found via testing: a punter
  // placing a bet (reads balance, deducts stake, writes) racing against an
  // admin adjusting that same punter's balance (reads, adds, writes) can
  // silently lose one of the two changes entirely if both writes land
  // close together -- confirmed this drops the stake deduction outright,
  // effectively giving a free bet. This is a general pattern across every
  // function that mutates a user record (placing bets, resolving bets,
  // balance adjustments, registration changes), not specific to any one of
  // them, so the fix is general too: any such function should wrap its
  // getUser-modify-saveUser sequence in withUserLock rather than getting a
  // one-off fix each. Different users' operations still run independently
  // -- this only serializes operations on the SAME username.
  const userLocks = {};
  function withUserLock(username, fn){
    const key = username.toLowerCase();
    const prev = userLocks[key] || Promise.resolve();
    const settled = prev.then(fn, fn);
    userLocks[key] = settled.catch(() => {});
    return settled;
  }
  async function saveUser(u){
    if(state.user&&!state.user.isAdmin){
      const fresh=await getUser(u.username);
      if(!fresh)throw new Error('Sign in again to save your preferences.');
      u={...fresh,tipReminderEnabled:u.tipReminderEnabled,welcomeSeen:u.welcomeSeen};
    }
    return await sset('bilbbet2_user:'+u.username.toLowerCase(),u);
  }

  // ---------- H2H sampling model (bootstrap + shrinkage) ----------
  // widen (0-1): blends in a wider reference pool for teams with very
  // little tracked history -- a team with almost no track record isn't
  // necessarily "probably average" (a plain shift already handles that
  // uncertainty); new/promoted managers plausibly split into genuinely
  // competitive-from-day-one vs. largely disengaged, a real wider spread
  // of outcomes than an established team's uncertainty produces. This is
  // the same mechanism the Python simulation pipeline already uses for
  // division futures/Roddy/FA Cup -- brought here so H2H and ECL group
  // markets get the same treatment rather than only a corrected mean.
  function seededH2HRng(key){
    let seed = 2166136261;
    for(const c of String(key)){ seed ^= c.charCodeAt(0); seed = Math.imul(seed,16777619); }
    return () => {
      seed += 0x6D2B79F5;
      let value = seed;
      value = Math.imul(value ^ value >>> 15, value | 1);
      value ^= value + Math.imul(value ^ value >>> 7, value | 61);
      return ((value ^ value >>> 14) >>> 0) / 4294967296;
    };
  }
  function h2hTeamIdentity(team){
    const entry = (DATA.admin_teams || []).find(t => t.name === team);
    return entry ? String(entry.id).padStart(3,'0') : team;
  }

  function makeShiftedSampler(values, shift, widen, widePool){
    const shifted = values.map(v => Math.round(v + shift));
    const poolRng = seededH2HRng(['h2h-wide-v2',values.length,shift,widen,widePool?.length || 0].join('|'));
    let pool = shifted;
    if(widen && widen > 0 && widePool && widePool.length){
      const nFromWide = Math.max(1, Math.min(Math.round(shifted.length * widen / Math.max(1-widen, 0.05)), widePool.length));
      const extra = [];
      for(let i=0;i<nFromWide;i++){ extra.push(widePool[Math.floor(poolRng()*widePool.length)]); }
      pool = shifted.concat(extra);
    }
    const n = pool.length;
    const sampler = function(count, random){
      random = random || Math.random;
      const out=new Array(count);
      for(let i=0;i<count;i++){ out[i]=pool[Math.floor(random()*n)]; }
      return out;
    };
    sampler.mean = pool.reduce((sum,value)=>sum+value,0)/n;
    return sampler;
  }
  const divSampler = {};
  for(const div in H2H_DIVISIONS){
    let pool = [];
    for(const t of H2H_DIVISIONS[div]){ if(H2H_HISTORY[t]) pool = pool.concat(H2H_HISTORY[t]); }
    divSampler[div] = makeShiftedSampler(pool.length ? pool : [60], 0);
  }
  let allPool = [];
  for(const t in H2H_HISTORY){ allPool = allPool.concat(H2H_HISTORY[t]); }
  const leagueSampler = makeShiftedSampler(allPool, 0);
  // Shared subjective strength centres; original histories stay intact.
  const tierH2HSamplers = {};
  const tierSettings = DATA.team_strength_tiers;
  if(tierSettings && tierSettings.enabled){
    if(tierSettings.season !== '2026-27') throw new Error('Review strength tiers for this season');
    if(!Array.isArray(DATA.admin_teams)) throw new Error('Team registry is required for strength tiers');
    const registryById = new Map(DATA.admin_teams.map(t => [String(t.id).padStart(3,'0'), t]));
    for(const [id, entry] of Object.entries(tierSettings.teams || {})){
      const team = registryById.get(String(id).padStart(3,'0'));
      if(!team) throw new Error('Unknown strength tier team ID '+id);
      const values = H2H_HISTORY[team.name];
      const target = Number(tierSettings.weekly_score_anchors[entry.tier]);
      if(!Array.isArray(values) || !values.length || !values.every(Number.isFinite) || !Number.isFinite(target))
        throw new Error('Invalid strength inputs for '+team.name);
      const mean = values.reduce((sum,v)=>sum+v,0)/values.length;
      // Replaces previous shifts and fallback blending for tier-rated teams.
      tierH2HSamplers[team.name] = makeShiftedSampler(values, target-mean);
    }
  }
  const teamInfo = {};
  for(const div in H2H_DIVISIONS){
    const widePool = divSampler[div] ? (H2H_DIVISIONS[div].reduce((acc,t)=>H2H_HISTORY[t]?acc.concat(H2H_HISTORY[t]):acc, [])) : allPool;
    for(const t of H2H_DIVISIONS[div]){
      const shift = H2H_SHIFT[t] || 0;
      const widen = H2H_VARIANCE_WIDEN[t] || 0;
      if(H2H_HISTORY[t]){
        const n = H2H_HISTORY[t].length;
        teamInfo[t] = { own: makeShiftedSampler(H2H_HISTORY[t], shift, widen, widePool.length ? widePool : allPool), w: n/(n+K), baseline: divSampler[div] };
      } else {
        teamInfo[t] = { own: null, w: 0, baseline: makeShiftedSampler(allPool, shift) };
      }
    }
  }
  const h2hFormCache = {};
  // Form for every H2H market ignores chips: league score where one exists, Roddy score only
  // where there is no league score (e.g. GW1 for Division 2/3, which has no league fixtures).
  function formScoreTable(league, roddy){
    const out = {};
    for(const t of new Set([...Object.keys(league || {}), ...Object.keys(roddy || {})])){
      const l = league?.[t] || [], r = roddy?.[t] || [];
      out[t] = Array.from({length:Math.max(l.length, r.length)}, (_, i) => Number.isFinite(l[i]) ? l[i] : r[i]);
    }
    return out;
  }
  function h2hFormAdjustment(team, round){
    round = Number(round || state.currentRound);
    const key = h2hTeamIdentity(team)+'|'+round;
    if(h2hFormCache[key]) return h2hFormCache[key];
    const source = formScoreTable(REAL_RESULTS, DATA.roddy_results); // H2H form ignores chips
    const active = Object.values(H2H_DIVISIONS).flat();
    const played = [];
    for(let i=0;i<Math.min(round-1,26);i++){
      if(!ROUND_DATES[i+1] || Date.now()<sydneyKickoffUTC(ROUND_DATES[i+1])) continue;
      if(active.every(t => Number.isFinite(source[t]?.[i]))) played.push(source[team]?.[i]);
    }
    const info = teamInfo[team];
    const prior = tierH2HSamplers[team]?.mean ??
      (info?.own ? info.w*info.own.mean+(1-info.w)*info.baseline.mean : info?.baseline.mean);
    const mean = played.length ? played.reduce((sum,v)=>sum+v,0)/played.length : prior;
    // Eight equivalent prior rounds: two results receive 20% weight.
    const weight = played.length/(played.length+8);
    const shift = Number.isFinite(prior) ? Math.max(-12,Math.min(12,weight*(mean-prior))) : 0;
    return h2hFormCache[key] = {played:played.length,mean,prior,weight,shift};
  }
  function sampleTeam(team, n, random, round){
    random = random || Math.random;
    const info = teamInfo[team];
    let out;
    if(tierH2HSamplers[team]) out = tierH2HSamplers[team](n,random);
    else {
      out = new Array(n);
      for(let i=0;i<n;i++) out[i] = (info.own && random()<info.w) ? info.own(1,random)[0] : info.baseline(1,random)[0];
    }
    const shift = h2hFormAdjustment(team,round).shift;
    return shift ? out.map(value => Math.max(0,Math.round(value+shift))) : out;
  }
  // Parallel to teamInfo/sampleTeam above, but using the cup-specific shift
  // (built from the fa_cup/ecl coefficient -- roddy's base strength plus a
  // ceiling/volatility boost for teams that run hotter than their average,
  // since a single-elimination format rewards a high-ceiling day more than
  // a season-long average does) rather than the division-context eliza
  // shift. Used for cross-divisional knockout contexts like ECL groups,
  // where a team's standing relative to its own division isn't really the
  // right comparison.
  const teamInfoCup = {};
  for(const div in H2H_DIVISIONS){
    const widePool = divSampler[div] ? (H2H_DIVISIONS[div].reduce((acc,t)=>H2H_HISTORY[t]?acc.concat(H2H_HISTORY[t]):acc, [])) : allPool;
    for(const t of H2H_DIVISIONS[div]){
      const shift = H2H_CUP_SHIFT[t] || 0;
      const widen = H2H_VARIANCE_WIDEN[t] || 0;
      if(H2H_HISTORY[t]){
        const n = H2H_HISTORY[t].length;
        teamInfoCup[t] = { own: makeShiftedSampler(H2H_HISTORY[t], shift, widen, widePool.length ? widePool : allPool), w: n/(n+K), baseline: makeShiftedSampler(allPool, shift) };
      } else {
        teamInfoCup[t] = { own: null, w: 0, baseline: makeShiftedSampler(allPool, shift) };
      }
    }
  }
  function sampleTeamForCup(team, n){
    if(tierH2HSamplers[team]) return tierH2HSamplers[team](n);
    const info = teamInfoCup[team];
    if(!info) return sampleTeam(team, n); // fall back gracefully for a team with no cup shift entry
    const out = new Array(n);
    for(let i=0;i<n;i++){ out[i] = (info.own && Math.random()<info.w) ? info.own(1)[0] : info.baseline(1)[0]; }
    return out;
  }
  function percentile(sortedArr, p){
    const idx = (sortedArr.length - 1) * p;
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    if(lo === hi) return sortedArr[lo];
    return sortedArr[lo] + (sortedArr[hi]-sortedArr[lo])*(idx-lo);
  }
  // A modest score bonus for a team with a considerably lopsided all-time
  // record against this specific opponent -- on top of the general
  // simulation, not instead of it. Deliberately conservative: ignores
  // anything under 2 meetings (a single match tells you nothing about a
  // real edge), and requires the win margin itself to be considerable
  // (at least 3 more wins than losses), not just a narrow lead.
  const H2H_EDGE_MIN_PLAYED = 2;
  const H2H_EDGE_MIN_WIN_MARGIN = 3;
  const H2H_EDGE_POINTS_PER_WIN = 0.5;
  const H2H_EDGE_MAX_BONUS = 6;
  const CURRENT_SEASON_START_YEAR = 26; // "26/27" -- update each season rollover
  // The H2H data only ever gives an aggregate record plus the single most
  // recent meeting's summary (no per-meeting log), so true per-match
  // recency weighting isn't possible -- this is the honest approximation:
  // decay the whole edge by how long ago that LAST meeting was. A rivalry
  // that's been dormant for years shouldn't carry the same weight as one
  // that's still active, even if the all-time record looks identical.
  function h2hRecencyDecay(lastMatchStr){
    if(!lastMatchStr) return 1.0;
    const m = lastMatchStr.match(/^(\d{2})\/\d{2}/);
    if(!m) return 1.0;
    const seasonsAgo = CURRENT_SEASON_START_YEAR - parseInt(m[1], 10);
    if(seasonsAgo <= 1) return 1.0;
    if(seasonsAgo === 2) return 0.7;
    if(seasonsAgo === 3) return 0.45;
    return 0.25;
  }
  function h2hEdgeBonus(teamA, teamB){
    const found = getH2HRecord(teamA, teamB);
    if(!found) return { aBonus: 0, bBonus: 0, applied: false };
    const r = found.rec;
    if(r.played < H2H_EDGE_MIN_PLAYED) return { aBonus: 0, bBonus: 0, applied: false };
    const aWins = found.flipped ? r.aLosses : r.aWins;
    const aLosses = found.flipped ? r.aWins : r.aLosses;
    const winMargin = aWins - aLosses;
    if(Math.abs(winMargin) < H2H_EDGE_MIN_WIN_MARGIN) return { aBonus: 0, bBonus: 0, applied: false };
    const decay = h2hRecencyDecay(r.lastMatch);
    const magnitude = Math.min(Math.abs(winMargin) * H2H_EDGE_POINTS_PER_WIN, H2H_EDGE_MAX_BONUS) * decay;
    return winMargin > 0
      ? { aBonus: magnitude, bBonus: 0, applied: true, favored: teamA, winMargin, played: r.played, decay }
      : { aBonus: 0, bBonus: magnitude, applied: true, favored: teamB, winMargin, played: r.played, decay };
  }

  // The simulation is seeded, so the same inputs always give the same price.
  // Memoised because render() runs on every tab click / state change and was
  // re-running 20,000-draw simulations for every visible match each time.
  // One simulation size for every match price, so the same fixture shows the same odds everywhere.
  const H2H_MATCH_SIMS = 20000;
  const h2hMarketCache = {};
  function computeH2HMarket(teamA, teamB, round, nSims){
    nSims = nSims || H2H_MATCH_SIMS;
    const ecl = isEclGroupTie(teamA, teamB, round);
    const cacheKey = teamA+'|'+teamB+'|'+round+'|'+nSims+(ecl?'|ecl':'');
    return h2hMarketCache[cacheKey] || (h2hMarketCache[cacheKey] = computeH2HMarketUncached(teamA, teamB, round, nSims, ecl));
  }
  // An ECL fixture entered in Admin for this round between two ECL entrants.
  function isEclGroupTie(teamA, teamB, round){
    try{
      if(!getCupRoundInfo('ECL', round)) return false;
      return (state.cupFixtures.ECL || []).some(f => Number(f.round) === Number(round) &&
        ((f.teamA===teamA && f.teamB===teamB) || (f.teamA===teamB && f.teamB===teamA)));
    }catch(error){ return false; }
  }
  // ECL ties use the same cup-strength model as the ECL group projection and ECL futures,
  // instead of the division model, with the shared form rule.
  function sampleTeamEcl(team, n, random, round){
    const info = teamInfoCup[team];
    if(!info && !tierH2HSamplers[team]) return sampleTeam(team, n, random, round);
    const values = tierH2HSamplers[team]
      ? tierH2HSamplers[team](n, random)
      : Array.from({length:n}, () => info.own && random()<info.w ? info.own(1,random)[0] : info.baseline(1,random)[0]);
    const form = h2hFormAdjustment(team, round);
    const prior = tierH2HSamplers[team]?.mean ?? (info?.own ? info.w*info.own.mean+(1-info.w)*info.baseline.mean : info?.baseline.mean);
    const shift = form.played && Number.isFinite(prior) ? Math.max(-12, Math.min(12, form.played/(form.played+8)*(form.mean-prior))) : 0;
    return values.map(v => Math.max(0, Math.round(v+shift)));
  }
  function computeH2HMarketUncached(teamA, teamB, round, nSims, ecl){
    const averageSamples = realTeam => {
      const teams = H2H_DIVISIONS[findTeamDivision(realTeam)] || [];
      const draws = teams.map(t => sampleTeam(t, nSims, seededH2HRng('h2h-v2|'+h2hTeamIdentity(t)), round));
      return Array.from({length:nSims}, (_,i) => draws.reduce((sum,row) => sum+row[i],0)/draws.length);
    };
    const drawSamples = ecl ? sampleTeamEcl : sampleTeam;
    let a = teamA === AVERAGE_TEAM ? averageSamples(teamB) : drawSamples(teamA,nSims,seededH2HRng('h2h-v2|'+h2hTeamIdentity(teamA)),round);
    let b = teamB === AVERAGE_TEAM ? averageSamples(teamA) : drawSamples(teamB,nSims,seededH2HRng('h2h-v2|'+h2hTeamIdentity(teamB)),round);
    const edge = teamA === AVERAGE_TEAM || teamB === AVERAGE_TEAM
      ? {applied:false} : h2hEdgeBonus(teamA, teamB);
    if(edge.applied){
      if(edge.aBonus) a = a.map(x => Math.round(x + edge.aBonus));
      if(edge.bBonus) b = b.map(x => Math.round(x + edge.bBonus));
    }
    let aWin=0,bWin=0,draw=0; const margins=new Array(nSims);
    for(let i=0;i<nSims;i++){ if(a[i]>b[i]) aWin++; else if(b[i]>a[i]) bWin++; else draw++; margins[i]=a[i]-b[i]; }
    const expMargin = margins.reduce((s,x)=>s+x,0)/nSims;
    const line = Math.floor(expMargin)+0.5;
    let aCovers=0,bCovers=0;
    for(const m of margins){ if(m>line) aCovers++; else bCovers++; }
    // "viable range" -- the middle 50% of simulated outcomes (25th-75th percentile).
    // A consistent team's range is narrow; a volatile team's is wide. Deliberately
    // shown instead of one precise number so a punter has to weigh the shape of the
    // range, not just compare two decimals.
    const aSorted = [...a].sort((x,y)=>x-y), bSorted = [...b].sort((x,y)=>x-y);
    const aRange = [Math.round(percentile(aSorted,0.25)), Math.round(percentile(aSorted,0.75))];
    const bRange = [Math.round(percentile(bSorted,0.25)), Math.round(percentile(bSorted,0.75))];
    let aWinPct=aWin/nSims*100, bWinPct=bWin/nSims*100;
    const drawPct=draw/nSims*100;
    // FA Cup ties: the futures ("reach next round") come from the pipeline's cup model, so the
    // match price must agree with them. Keep the draw chance, but split the rest in the same
    // ratio the futures imply, so A's win : B's win equals A's reach : B's reach.
    const cupShare=faCupTieShare(teamA, teamB, round);
    if(cupShare!==null){ aWinPct=(100-drawPct)*cupShare; bWinPct=(100-drawPct)*(1-cupShare); }
    return { teamA, teamB, round, aWinPct, bWinPct, drawPct,
      aRange, bRange, line, aCoversPct:aCovers/nSims*100, bCoversPct:bCovers/nSims*100, edge };
  }
  // Share of a drawn FA Cup tie that teamA wins, per the published futures; null if not applicable.
  function faCupTieShare(teamA, teamB, round){
    try{
      const o = DATA.official_fa_cup_draw || {};
      const stages = [[o.round_of_64_round,'r64_matches','reach_r32_pct'],[o.round_of_32_round,'r32_matches','reach_r16_pct'],[o.round_of_16_round,'r16_matches','reach_qf_pct']];
      for(const [r, key, market] of stages){
        if(!r || Number(r) !== Number(round)) continue;
        if(!(o[key]||[]).some(([x,y]) => (x===teamA && y===teamB) || (x===teamB && y===teamA))) return null;
        const rows = (DATA.futures.fa_cup_markets || {})[market] || [];
        const pa = (rows.find(row => row.team === teamA) || {}).probability_pct;
        const pb = (rows.find(row => row.team === teamB) || {}).probability_pct;
        if(!(pa > 0) || !(pb > 0)) return null;
        return pa / (pa + pb);
      }
    }catch(error){}
    return null;
  }
  const ODDS_FLOOR = 1.005, ODDS_CAP = 1001, SUSPEND_BELOW = 1.0025;
  // "Beat the league median" -- a standing, permanent weekly market (not
  // just an interim stand-in): prices a team against a synthetic "average
  // team" for their own division. divSampler[div] already exists as
  // exactly that: the pooled, unweighted distribution of every team's
  // historical scores in the division, used elsewhere as the fallback
  // baseline for teams with little of their own history. Settles on
  // whether the team's actual score that round beat the round's actual
  // calculated median (see ensureMrMedianScore) -- a genuinely different
  // proposition from computeWinAnyOpponentMarket below, which settles on
  // whether the team won their real match outright.
  const medianPriceCache={};
  function computeVsLeagueMedianMarket(team, round, nSims){
    const cacheKey = team+'|'+round+'|'+(nSims || 20000);
    if(medianPriceCache[cacheKey])return medianPriceCache[cacheKey];
    nSims = nSims || 20000;
    const div = findTeamDivision(team);
    const a = sampleTeam(team, nSims,seededH2HRng('median-v2|'+h2hTeamIdentity(team)),round);
    const b = divSampler[div] ? divSampler[div](nSims,seededH2HRng('median-v2|'+div)) : sampleTeam(team,nSims,seededH2HRng('median-v2|fallback'),round);
    let aWin=0,bWin=0,draw=0;
    for(let i=0;i<nSims;i++){ if(a[i]>b[i]) aWin++; else if(b[i]>a[i]) bWin++; else draw++; }
    return medianPriceCache[cacheKey]={ team, round, div, aWinPct:aWin/nSims*100, bWinPct:bWin/nSims*100, drawPct:draw/nSims*100 };
  }
  const winAnyOpponentCache = {};
  // Interim market while the real H2H schedule isn't locked in yet (see
  // state.h2hRealScheduleConfirmed): the platform doesn't generate real
  // fixtures until its own lockout, so rather than guess a single specific
  // opponent, this averages the team's win probability across every other
  // team in their division -- a genuine "chance of a win against whoever
  // they end up facing", not a coin-flip and not tied to one synthetic
  // blended opponent. Unlike computeVsLeagueMedianMarket above, this
  // settles on the team's actual real result for the round: pays out only
  // if they end the round with a genuine win, nothing for a draw or loss.
  // Reduced per-pairing sims (vs the usual 20000) since this runs one
  // pairwise simulation per OTHER team in the division and then averages
  // them -- accuracy per pairing matters less once it's being blended
  // across many opponents anyway, and this keeps the whole list responsive
  // to compute for every team in a round.
  function computeWinAnyOpponentMarket(team, round, nSimsPerOpponent){
    const cacheKey = team + '|' + round;
    if(winAnyOpponentCache[cacheKey]) return winAnyOpponentCache[cacheKey];
    nSimsPerOpponent = nSimsPerOpponent || H2H_MATCH_SIMS;
    const div = findTeamDivision(team);
    const opponents = (H2H_DIVISIONS[div] || []).filter(t => t !== team);
    let winPctSum = 0;
    for(const opp of opponents){
      const m = opp === 'MR MEDIAN' ? { aWinPct: 50 } : computeH2HMarket(team, opp, round, nSimsPerOpponent);
      winPctSum += m.aWinPct;
    }
    const avgWinPct = opponents.length ? winPctSum / opponents.length : 50;
    const result = { team, round, div, winPct: avgWinPct };
    winAnyOpponentCache[cacheKey] = result;
    return result;
  }
  function toOdds(pct){
    const p = pct/100;
    if(p<=0) return { odds: ODDS_CAP, suspended:false };
    let raw = 1/(p*1.05);
    if(raw < SUSPEND_BELOW) return { odds:null, suspended:true };
    if(raw < ODDS_FLOOR) raw = ODDS_FLOOR;
    if(raw > ODDS_CAP) raw = ODDS_CAP;
    let odds = Math.round(raw*100)/100;
    if(odds < ODDS_FLOOR) odds = ODDS_FLOOR;   // guards against float rounding (e.g. 1.005*100 !== 100.5 exactly)
    if(odds > ODDS_CAP) odds = ODDS_CAP;
    return { odds, suspended:false };
  }
  // 1.005 (the odds floor) can't be represented exactly in binary floating
  // point -- 1.005*100 comes out to 100.4999... rather than 100.5, so a
  // plain .toFixed(2) silently rounds it down to "1.00", a genuinely
  // misleading price (implies zero return on a winning bet). Every other
  // odds value in this app lands cleanly at 2-decimal precision, so this
  // is narrowly targeted at the one value that doesn't, rather than
  // changing display precision everywhere.
  function formatOdds(odds){
    if(Math.abs(odds - ODDS_FLOOR) < 0.0001) return odds.toFixed(3);
    return odds.toFixed(2);
  }
  // Decimal odds -> implied probability, the standard conversion (1/odds).
  // Purely informational -- this is what the odds themselves imply before
  // the platform's margin, not a claim about the true chance of the
  // outcome. Under 1% is shown to one decimal so a very short-priced
  // near-certainty (e.g. 1.02) doesn't just round to a flat "100%".
  function impliedChance(odds){
    const pct = 100 / odds;
    return (pct < 1 ? pct.toFixed(2) : pct.toFixed(1)) + '%';
  }

  // Selects this round's featured H2H-style picks for the Home tab: cup/
  // playoff/ECL fixtures (if scheduled this round) get priority, then each
  // division contributes roughly 15-25% of its own match count for the
  // round (rounded, capped at 2), always backing whichever side is the
  // eligible underdog chosen uniformly at random -- a genuine chance, not a
  // near-hopeless punt. Save the draw once; price refreshes never redraw it.
  // Every pick is framed as a positive "to win"
  // outcome, never "to lose". Capped at 10 total across everything.
  const FEATURED_BOOST_MULTIPLIER = 1.25; // the promotional boost on every Home-tab featured pick
  // Mr Median Special: one random team per round from each of the given
  // divisions gets a featured shot at "beat the league median" (see
  // computeVsLeagueMedianMarket), boosted the same way as every other
  // Home-tab featured pick. Division 3A/3B excluded for now -- too many new
  // entrants this round distorts the odds too much to feature fairly.
  // "Random" here means deterministic per round/division (a stable hash of
  // the two, not Math.random()), so the same team stays featured all round
  // rather than changing on every page load, and naturally reshuffles once
  // the round advances.
  // Division 1 and settled Division 2A/2B feature here. Division 3
  // remains excluded until its roster and markets are ready.
  const MR_MEDIAN_SPECIAL_DIVISIONS = ['ELIZA CUP (D1)', 'DIVISION 2A', 'DIVISION 2B'];
  function hashStr(s){ let h=0; for(let i=0;i<s.length;i++){h=(h*31+s.charCodeAt(i))|0;} return Math.abs(h); }
  function mrMedianSpecialTeam(div, round){
    const teams = H2H_DIVISIONS[div] || [];
    if(!teams.length) return null;
    return teams[hashStr(div + '|R' + round) % teams.length];
  }
  function computeMrMedianSpecials(round){
    return MR_MEDIAN_SPECIAL_DIVISIONS.map(div => {
      const team = mrMedianSpecialTeam(div, round);
      if(!team) return null;
      const m = computeVsLeagueMedianMarket(team, round);
      const base = toOdds(m.aWinPct);
      if(base.suspended) return null;
      const boostedOdds = Math.round(base.odds * FEATURED_BOOST_MULTIPLIER * 100) / 100;
      return { div, team, baseOdds: base.odds, odds: boostedOdds };
    }).filter(Boolean);
  }
  function featuredMedianFor(div, team, round){
    if(round !== state.currentRound || state.homeMedianSpecialsRound !== round) return null;
    return (state.homeMedianSpecialsData || []).find(s => s.div === div && s.team === team) || null;
  }
  async function loadFeaturedMedianSpecials(round, force=false){
    // Save one price per season, round and roster.
    const signature = MR_MEDIAN_SPECIAL_DIVISIONS.map(div =>
      div + ':' + (H2H_DIVISIONS[div] || []).join(',')).join('|');
    const key = 'bilbbet2_featured_median_' + seasonKeyPart() + '_R' + round + '_' + hashStr(signature);
    const expected = MR_MEDIAN_SPECIAL_DIVISIONS.map(div => [div, mrMedianSpecialTeam(div, round)]);
    let specials = await sget(key);
    const valid = Array.isArray(specials) && new Set(specials.map(s => s.div)).size === specials.length &&
      specials.every(s => expected.some(([div, team]) => div === s.div && team === s.team) &&
        Number.isFinite(s.baseOdds) && s.baseOdds > 1 && Number.isFinite(s.odds) && s.odds > 1);
    if(force || !valid){
      specials = computeMrMedianSpecials(round);
      const wrote = await sset(key, specials);
      if(force && (!wrote || state.storageDegraded))
        throw new Error('Could not save refreshed median offers.');
      if(!wrote || state.storageDegraded) specials = [];
      else specials = await sget(key) || [];
    }
    if(state.currentRound !== round) return;
    state.homeMedianSpecialsData = specials;
    state.homeMedianSpecialsRound = round;
    render();
  }
  function pickValueSide(m, roundTag, division, extra){
    const aIsDog = m.aWinPct === m.bWinPct ? randomHomeIndex(2)===0 : m.aWinPct < m.bWinPct;
    const dogPct = aIsDog ? m.aWinPct : m.bWinPct;
    if(dogPct < 20) return null; // too much of a long-shot to read as genuine value
    const team = aIsDog ? m.teamA : m.teamB;
    const opp = aIsDog ? m.teamB : m.teamA;
    const side = aIsDog ? 'res-a' : 'res-b';
    const oddsInfo = toOdds(dogPct);
    if(oddsInfo.suspended) return null;
    const id = 'H2H|' + side + '|' + roundTag + '|' + m.teamA + '|' + m.teamB;
    const boosted = Math.round(oddsInfo.odds * FEATURED_BOOST_MULTIPLIER * 100) / 100;
    return { id, team, opp, pct: dogPct, baseOdds: oddsInfo.odds, odds: boosted, division, ...extra };
  }

  // A-League fantasy point projection: pro-rates a baseline team score
  // against how many real A-League matches each club actually has that
  // round -- a bye pulls the baseline down, a double gameweek pushes it
  // up. Purely a projection display; doesn't feed into odds or any other
  // part of the platform.
  //
  // Baseline is now LIVE, not a fixed historical number -- per direct
  // instruction, this now waits for real, this-season data rather than
  // continuing to lean on assumptions carried over from before the new
  // platform/scoring system was in play. Hidden entirely until at least 3
  // rounds have genuinely been played (not just scheduled), then computed
  // as the actual average of every completed round's real team scores so
  // far -- naturally updating and becoming more accurate as the season
  // progresses, rather than staying fixed at a single point-in-time
  // estimate for the whole season.
  //
  // The bye/double RATIOS (not the absolute numbers) are preserved from
  // the earlier, carefully-derived methodology: bye-affected slots regress
  // toward bench-quality performance rather than dropping to zero (squad
  // rules allow max 3 players per A-League club out of 15, with a minimum
  // of 2 transfers/round, so even a worst-case double-bye is largely
  // recoverable for an active manager); doubles get a proportional boost
  // since an extra fixture is a bonus, not a bench-reliance situation.
  // Applying those same ratios to the live baseline means the shape of the
  // adjustment stays grounded in that reasoning while the scale itself
  // updates with real data.
  const ALEAGUE_MIN_ROUNDS = 3;
  const ALEAGUE_BYE_RATIO = 0.9455;
  const ALEAGUE_DOUBLE_RATIO = 1.1664;
  function computeLiveALeagueBaseline(div, round=state.currentRound){
    const teams=H2H_DIVISIONS[div] || [];
    if(!teams.length)return null;
    const allScores=[];let completeRounds=0;
    for(let r=0;r<Math.min(Number(round),Number(state.currentRound))-1;r++){
      const scores=teams.map(team=>REAL_RESULTS[team]?.[r]);
      if(!scores.every(Number.isFinite))continue;
      completeRounds++;allScores.push(...scores);
    }
    if(completeRounds<ALEAGUE_MIN_ROUNDS)return null;
    return allScores.reduce((a,b)=>a+b,0)/allScores.length;
  }
  function renderPointProjection(round){
    const proj=ALEAGUE_PROJECTION[round];
    if(!proj)return '';
    const factor=proj.byes.length?ALEAGUE_BYE_RATIO:proj.doubles.length?ALEAGUE_DOUBLE_RATIO:1;
    const rows=Object.keys(H2H_DIVISIONS).filter(availableDivision).map(div=>{
      const standard=computeLiveALeagueBaseline(div,round);
      if(standard===null)return '';
      return `<div style="display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;padding:10px 0;border-bottom:1px solid #3d3d3d;">
        <span style="font-weight:600;">${esc(div.replace('ELIZA CUP (D1)','Division 1'))}</span>
        <span><strong style="color:#ffdd00;font-size:23px;">${(standard*factor).toFixed(1)} pts</strong>${factor!==1?` <span style="color:#9a9a9a;">(usual ${standard.toFixed(1)})</span>`:''}</span>
      </div>`;
    }).filter(Boolean);
    if(!rows.length)return '';
    const note=proj.byes.length?proj.byes.join(' and ')+' on a bye.':proj.doubles.length?proj.doubles.join(' and ')+' have a double gameweek.':'Standard round: every A-League club plays once.';
    return `<div class="bb-card" style="margin-bottom:1rem;">
      <h3 style="margin:0 0 8px;">Round ${Number(round)} projected scores by division</h3>
      ${rows.join('')}
      <p style="color:#9a9a9a;margin:12px 0 0;">${esc(note)} Each projection uses that division’s own average from complete prior rounds (minimum three), not an overall competition median. These are score guides, not betting lines.</p>
    </div>`;
  }

  function homeFixtureReleased(p){
    // The cache is shared by Admin and public visitors.
    return !!p && (p.isCup || availableDivision(p.division));
  }
  function homeFixturesReady(round){
    return FUTURE_DIVS.some(div=>divisionFixtureConfirmed(div,round)) ||
      Object.values(state.cupFixtures || {}).some(list=>(list || []).some(f=>Number(f.round)===Number(round))) ||
      (!FIXTURES_ARE_PLACEHOLDER && state.h2hRealScheduleConfirmed);
  }
  function randomHomeIndex(bound){
    if(!Number.isInteger(bound)||bound<1||bound>0x100000000)throw new Error('Invalid Home draw size.');
    const limit=Math.floor(0x100000000/bound)*bound,word=new Uint32Array(1);
    do{crypto.getRandomValues(word);}while(word[0]>=limit);
    return word[0]%bound;
  }
  function randomHomeSample(candidates,count,randomIndex=randomHomeIndex){
    const pool=candidates.slice(),size=Math.min(Math.max(0,count),pool.length);
    for(let i=0;i<size;i++){
      const j=i+randomIndex(pool.length-i);
      [pool[i],pool[j]]=[pool[j],pool[i]];
    }
    return pool.slice(0,size);
  }
  function refreshFeaturedFixturePrices(picks,round){
    return picks.flatMap(p=>{
      const parts=p.id?.split('|');
      if(parts?.length!==5||parts[0]!=='H2H'||!['res-a','res-b'].includes(parts[1])||parts[2]!=='R'+round)return [];
      const [a,b]=parts.slice(3);
      const m=p.isCup?computeH2HMarket(a,b,round):
        getFixtureMarkets(p.division,round).find(m=>m.teamA===a&&m.teamB===b);
      if(!m)return [];
      const pct=parts[1]==='res-a'?m.aWinPct:m.bWinPct,base=toOdds(pct);
      if(base.suspended)return [];
      return [{...p,pct,baseOdds:base.odds,odds:Math.round(base.odds*FEATURED_BOOST_MULTIPLIER*100)/100}];
    });
  }
  function computeFeaturedFixtures(){
    if(!homeFixturesReady(state.currentRound)) return [];
    const round = state.currentRound;
    const roundTag = 'R' + round;
    const MAX_TOTAL = 10, MAX_PER_DIV = 2;
    const selected = [];

    // Cup/playoff/ECL fixtures scheduled this round, prioritized
    for(const comp of ['FA CUP', 'ECL']){
      if(EARLY_DIV12_RELEASE || !getCupRoundInfo(comp, round)) continue;
      for(const f of (state.cupFixtures[comp] || [])){
        if(selected.length >= MAX_TOTAL) break;
        const m = computeH2HMarket(f.teamA, f.teamB, round);
        const pick = pickValueSide(m, roundTag, comp, { stage: f.stage, isCup: true });
        if(pick) selected.push(pick);
      }
    }
    for(const div of PLAYOFF_DIVS){
      if(EARLY_DIV12_RELEASE && !EARLY_DIVISIONS.includes(div)) continue;
      if(!isPlayoffRound(div, round)) continue;
      for(const f of (state.playoffFixtures[div] || [])){
        if(f.round !== round) continue;
        if(selected.length >= MAX_TOTAL) break;
        const m = computeH2HMarket(f.teamA, f.teamB, round);
        const pick = pickValueSide(m, roundTag, div, { stage: f.stage, isCup: true });
        if(pick) selected.push(pick);
      }
    }

    // Regular divisional fixtures, ~15-25% of that division's matches this
    // round. Deliberately reuses getFixtureMarkets (the same function the
    // H2H tab itself calls) rather than computing independently -- found
    // via testing that computeH2HMarket draws a fresh random sample every
    // single call, so two separate computations for the identical fixture
    // could show two different numbers even moments apart. Going through
    // the same cached function guarantees the featured card's crossed-out
    // price and the H2H page's price are reading the exact same value,
    // not just the same underlying data.
    for(const div of FUTURE_DIVS){
      if(selected.length >= MAX_TOTAL) break;
      if(!availableDivision(div) || hasNoFixtures(div,round) || (!divisionFixtureConfirmed(div,round) && (FIXTURES_ARE_PLACEHOLDER || !state.h2hRealScheduleConfirmed))) continue;
      const alreadyInDiv = selected.filter(s => s.division === div).length;
      let remaining = MAX_PER_DIV - alreadyInDiv;
      if(remaining <= 0) continue;
      const pairs = (H2H_SCHEDULE[div] && H2H_SCHEDULE[div][round - 1]) || [];
      if(!pairs.length) continue;
      const markets = getFixtureMarkets(div, round);
      const picks = [];
      for(const m of markets){
        const pick = pickValueSide(m, roundTag, div, { isCup: false });
        if(pick) picks.push(pick);
      }
      const targetCount = Math.max(1, Math.round(pairs.length * 0.20)); // midpoint of the 15-25% range
      for(const p of randomHomeSample(picks, Math.min(targetCount, remaining))){
        if(selected.length >= MAX_TOTAL) break;
        selected.push({...p,selectionMethod:'uniform-eligible-v1'});
      }
    }
    return selected;
  }

  // 2-4 season-long futures picks for the Home tab -- deliberately not
  // shown in the final 3 rounds of the season, since backing a future
  // outcome stops making sense when there's barely any season left for it
  // to play out. Same "genuine, non-trivial chance" value definition used
  // for the external cross-promotion widget: a real shot, not a
  // near-certainty and not a hopeless longshot.
  const POSITIVE_FUTURE_MARKETS = { win_div_pct: 'Win Division', top3_pct: 'Top 3 Finish',
                                     promotion_pct: 'Promotion', roddy_win_pct: 'Roddy Winner' };
  function computeFeaturedFutures(){
    if(state.currentRound >= 24) return []; // final 3 rounds of the 26-round season
    const candidates = [];
    for(const div of FUTURE_DIVS){
      if(!availableDivision(div)) continue;
      for(const key in POSITIVE_FUTURE_MARKETS){
        for(const r of (FUTURES.divisions[div][key] || [])){
          if(r.suspended) continue;
          const pct = 100 / (r.odds * 1.05);
          if(pct >= 8 && pct <= 25){
            candidates.push({ team: r.team, market: POSITIVE_FUTURE_MARKETS[key], division: div, odds: r.odds,
                               id: 'FUT|' + div + '|' + key + '|' + r.team });
          }
        }
      }
    }
    for(const r of (partialRelease() ? [] : (FUTURES.roddy.roddy_win_pct || []))){
      if(r.suspended) continue;
      const pct = 100 / (r.odds * 1.05);
      if(pct >= 8 && pct <= 25){
        candidates.push({ team: r.team, market: 'Roddy Winner', division: 'RODDY', odds: r.odds,
                           id: 'FUT|RODDY|roddy_win_pct|' + r.team });
      }
    }
    candidates.sort((a, b) => b.odds - a.odds);
    return candidates.slice(0, 4).map(c => ({ ...c, baseOdds: c.odds, odds: Math.round(c.odds * FEATURED_BOOST_MULTIPLIER * 100) / 100 }));
  }

  // The highest-odds market that actually won last round, regardless of
  // whether anyone backed it -- a genuine "you'd have loved this" stat,
  // not tied to what the community actually staked.
  function computeBestValueWinner(){
    if(FIXTURES_ARE_PLACEHOLDER) return null;
    const round = state.currentRound - 1;
    if(round < 1) return null;
    let best = null;
    for(const div of FUTURE_DIVS){
      if(!availableDivision(div) || hasNoFixtures(div, round)) continue;
      const pairs = (H2H_SCHEDULE[div] && H2H_SCHEDULE[div][round - 1]) || [];
      for(const [teamA, teamB] of pairs){
        const scoreA = fixtureScore(teamA, teamB, round);
        const scoreB = fixtureScore(teamB, teamA, round);
        if(scoreA == null || scoreB == null || scoreA === scoreB) continue;
        const teamAWon = scoreA > scoreB;
        const winner = teamAWon ? teamA : teamB, loser = teamAWon ? teamB : teamA;
        if(winner === AVERAGE_TEAM) continue;
        const m = computeH2HMarket(teamA, teamB, round);
        const winnerPct = teamAWon ? m.aWinPct : m.bWinPct;
        const oddsInfo = toOdds(winnerPct);
        if(oddsInfo.suspended) continue;
        if(!best || oddsInfo.odds > best.odds){
          best = { team: winner, opp: loser, division: div, odds: oddsInfo.odds, round };
        }
      }
    }
    return best;
  }

  // Refresh prices for the saved weekly Home selections. Teams are drawn uniformly
  // by the admin when no weekly selection exists; this action never redraws them.
  async function refreshFeaturedFixtures(){
    if(!state.user?.isAdmin || state.refreshingFeatured) return;
    const round=state.currentRound;
    state.refreshingFeatured=true;
    state.refreshedFeaturedInfo='';
    render();
    try{
      for(const cache of [
        fixtureMarketCache,medianPriceCache,
        winAnyOpponentCache,openingHubCupMarkets
      ]){
        for(const key of Object.keys(cache)) delete cache[key];
      }
      state.cupFixtureMarket=null;
      state.h2hFixtureMarket=null;
      await loadFeaturedMedianSpecials(round,true);
      if(state.currentRound!==round)
        throw new Error('Round changed. Refresh the selected round again.');
      const saved=await sget('bilbbet2_featured_fixtures_R'+round);
      const fresh=Array.isArray(saved)?refreshFeaturedFixturePrices(saved,round):computeFeaturedFixtures();
      if(!await sset('bilbbet2_featured_fixtures_R'+round,fresh))
        throw new Error('Could not save refreshed featured fixtures.');
      state.featuredFixturesData=fresh;
      const previous=round-1;
      if(previous>=1){
        const winner=computeBestValueWinner() || {none:true};
        if(!await sset('bilbbet2_best_value_winner_R'+previous,winner))
          throw new Error('Could not save the previous-round highlight.');
        state.homeBestValueWinner=winner.none?null:winner;
      }
      if(priceSyncRunning) await priceSyncRunning;
      await syncTrustedPrices(true);
      state.refreshedFeaturedInfo='Home match and median offers refreshed and server prices synced. Season futures, leading-at and fixed specials still use the published simulation files.';
    }catch(error){
      state.refreshedFeaturedInfo='Refresh not completed: '+error.message;
    }finally{
      state.refreshingFeatured=false;
      render();
    }
  }
  // Public highlights include only released markets.
  function homeBetIsReleased(bet){
    if(!partialRelease()) return true;
    return (bet.selections || []).every(s => {
      const id = s.id || '';
      if(id.startsWith('H2H_MEDIAN|')) return availableDivision(findTeamDivision(id.split('|')[1]));
      const p = parsePick(id);
      if(p.type === 'fut') return availableDivision(p.div);
      if(p.type === 'h2h') return !FIXTURES_ARE_PLACEHOLDER &&
        availableDivision(findTeamDivision(p.teamA)) && availableDivision(findTeamDivision(p.teamB));
      return false;
    });
  }

  async function loadHomeStats(){
    const round = state.currentRound;
    const prevRound = round - 1;

    const featuredKey = 'bilbbet2_featured_fixtures_R' + round;
    let featured = homeFixturesReady(round) ? await sget(featuredKey) : [];
    // Diagnostic logging -- temporary, kept until the "featured match
    // changes on every app.js update" report is pinned down. Check the
    // browser console (F12) next time this reproduces: if "FOUND stored
    // value" shows every time, the storage layer is fine and the change
    // must be happening somewhere else (e.g. in rendering); if it shows
    // "NO stored value, computing fresh" right after an app.js upload,
    // that's the actual smoking gun and narrows this down precisely.
    console.log('[featured-fixtures debug] round=' + round, featured ? 'FOUND stored value' : 'NO stored value, computing fresh');
    if(!featured && homeFixturesReady(round) && state.user?.isAdmin){
      featured = computeFeaturedFixtures();
      const wrote = await sset(featuredKey, featured);
      console.log('[featured-fixtures debug] wrote fresh value, sset returned:', wrote);
      featured=wrote?(await sget(featuredKey)||[]):[];
    }
    if(state.currentRound !== round) return;
    state.featuredFixturesData = Array.isArray(featured)?featured:[];
    render();
    await loadFeaturedMedianSpecials(round);
    if(state.currentRound !== round) return;

    if(prevRound < 1){
      state.homeBestValueWinner = null;
      state.homeBestBet = { none: true, noPriorRound: true };
      render();
      return;
    }
    let bvw = null;
    if(!FIXTURES_ARE_PLACEHOLDER){
      if(partialRelease()){
        // Keep the Division 1/2 result separate from the full-field cache.
        bvw = computeBestValueWinner() || { none: true };
      } else {
        const bvwKey = 'bilbbet2_best_value_winner_R' + prevRound;
        bvw = await sget(bvwKey);
        if(bvw === null){
          bvw = computeBestValueWinner() || { none: true };
          await sset(bvwKey, bvw);
        }
      }
    }
    state.homeBestValueWinner = bvw && !bvw.none ? bvw : null;
    render();

    const betIds = await getIndex('bilbbet2_all_bets_index');
    const bets = (await Promise.all(betIds.map(id => sget('bilbbet2_bet:' + id)))).filter(Boolean);
    const wonThisRound = bets.filter(b => b.status === 'WON' && homeBetIsReleased(b) &&
      b.selections.some(s => s.id && s.id.startsWith('H2H_MEDIAN|')
        ? Number(s.id.split('|')[2]?.slice(1)) === prevRound
        : s.id?.startsWith('STREAK|') ? (s.id.split('|')[4]==='NEVER'?(findTeamDivision(streakTeam(s.id.split('|')[2])?.name)==='ELIZA CUP (D1)'?26:23):Number(s.id.split('|')[4].slice(1)))===prevRound
        : getPickRound(s.id) === prevRound));
    wonThisRound.sort((a, b) => b.combinedOdds - a.combinedOdds);
    state.homeBestBet = wonThisRound[0] || { none: true };
    render();
  }

  // Election hub: candidate names are real (see ELECTION_CANDIDATES above).
  // Odds come from computeElectionScores() -- a hand-tuned model (activity
  // + incumbency + deliberate flavour, see that function) rather than real
  // polling, since none exists. Run through the same toOdds() used
  // everywhere else, so the odds shape (margin, floor/cap, suspension)
  // matches every other market in the app. Voting is now live, so these
  // are real, bettable prices -- update the rank/incumbent/flavour data
  // above as the picture becomes clearer, rather than hand-editing odds.
  function renderElectionHub(){
    const n = ELECTION_CANDIDATES.length;
    const scores = computeElectionScores();
    const totalScore = Object.values(scores).reduce((a,b)=>a+b, 0);
    const avgScore = totalScore / n;
    const winnerChance = name => scores[name] / totalScore * 100;
    const electedChance = name => Math.max(8, Math.min(94, (ELECTION_SEATS/n*100) * (scores[name]/avgScore)));
    // "Election betting" closes only the now-resolved board-election
    // markets (elected/most-votes/turnout) -- Commissioner picks
    // deliberately keep using plain toOdds() directly further down,
    // unaffected by this flag, since that vote hasn't happened yet and
    // stays open regardless of the board result being in.
    const liveOdds = pct => state.electionBettingOpen ? toOdds(pct) : { odds: toOdds(pct).odds, suspended: true };

    const electedRows = ELECTION_CANDIDATES.map((name, i) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 16px;${i<n-1?'border-bottom:1px solid #3d3d3d;':''}">
        <div style="display:flex;align-items:center;gap:6px;font-weight:600;">${teamLogo(name,18)}${esc(name)}</div>
        <div style="width:90px;flex-shrink:0;">${priceOnlyButton('ELECTION_SEAT|'+name, name+' to be elected to the committee', liveOdds(electedChance(name)))}</div>
      </div>`).join('');

    const winnerRows = ELECTION_CANDIDATES.map((name, i) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 16px;${i<n-1?'border-bottom:1px solid #3d3d3d;':''}">
        <div style="display:flex;align-items:center;gap:6px;font-weight:600;">${teamLogo(name,18)}${esc(name)}</div>
        <div style="width:90px;flex-shrink:0;">${priceOnlyButton('ELECTION_TOP_VOTES|'+name, name+' to receive the most votes overall', liveOdds(winnerChance(name)))}</div>
      </div>`).join('');

    const commissionerChances = computeCommissionerChances(electedChance);
    const commissionerRows = ELECTION_CANDIDATES.map((name, i) => `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 16px;${i<n-1?'border-bottom:1px solid #3d3d3d;':''}">
        <div style="display:flex;align-items:center;gap:6px;font-weight:600;">${teamLogo(name,18)}${esc(name)}</div>
        <div style="width:90px;flex-shrink:0;">${priceOnlyButton('ELECTION_COMMISSIONER_WHO|'+name, name+' to be the commissioner', liveOdds(commissionerChances[name]))}</div>
      </div>`).join('');

    return `
      <div class="bb-card" style="background:linear-gradient(135deg,#1a2438,#1a1a1a);border-color:#2a3a5a;margin-bottom:16px;text-align:center;padding:1.25rem;">
        <div style="font-size:clamp(19px, calc(19px + 0.4vw), 22px);letter-spacing:0.05em;color:#7fa8e0;text-transform:uppercase;font-weight:700;">Eliza Committee Election</div>
        <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:4px;">${ELECTION_SEATS} seats &middot; ${n} candidates &middot; every Eliza participant can tick up to ${ELECTION_SEATS} choices on their ballot</div>
        <div style="font-size:clamp(15px, calc(15px + 0.4vw), 18px);color:${state.electionBettingOpen?'var(--bb-ok)':'#c0604f'};margin-top:8px;">${state.electionBettingOpen?'Voting is live \u2014 odds may move as the picture becomes clearer, and settle once results are announced.':'The election is finished \u2014 board seated, no commissioner appointed. Betting is closed on every election market.'}</div>
      </div>
      <h3>To be elected (any of the ${ELECTION_SEATS} seats)</h3>
      <div class="bb-card" style="padding:0;overflow:hidden;margin-bottom:16px;">${electedRows}</div>
      <h3>Most votes overall</h3>
      <div class="bb-card" style="padding:0;overflow:hidden;margin-bottom:16px;">${winnerRows}</div>
      <h3>Turnout</h3>
      <div class="bb-card" style="padding:0;overflow:hidden;margin-bottom:16px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid #3d3d3d;">
          <div style="font-weight:600;">Over ${ELECTION_TURNOUT_LINE} voters</div>
          <div style="width:110px;flex-shrink:0;">${priceOnlyButton('ELECTION_TURNOUT|over', 'Turnout over '+ELECTION_TURNOUT_LINE+' voters', liveOdds(50))}</div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;">
          <div style="font-weight:600;">Under ${ELECTION_TURNOUT_LINE} voters</div>
          <div style="width:110px;flex-shrink:0;">${priceOnlyButton('ELECTION_TURNOUT|under', 'Turnout under '+ELECTION_TURNOUT_LINE+' voters', liveOdds(50))}</div>
        </div>
      </div>
      <h3>Commissioner</h3>
      <div class="bb-card" style="padding:0;overflow:hidden;margin-bottom:16px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid #3d3d3d;">
          <div style="font-weight:600;">Board appoints a commissioner</div>
          <div style="width:110px;flex-shrink:0;">${priceOnlyButton('ELECTION_COMMISSIONER|yes', 'Board appoints a commissioner: Yes', liveOdds(65))}</div>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;">
          <div style="font-weight:600;">Board doesn't appoint one</div>
          <div style="width:110px;flex-shrink:0;">${priceOnlyButton('ELECTION_COMMISSIONER|no', 'Board appoints a commissioner: No', liveOdds(35))}</div>
        </div>
      </div>
      <h3>Commissioner &mdash; who?</h3>
      <div class="bb-card" style="padding:0;overflow:hidden;margin-bottom:16px;">${commissionerRows}</div>`;
  }


  const openingHubCupMarkets = {};


  function selectCupPortalFeatures(fixtures,ranks,played,keyFor){
    const candidates=fixtures.map(f=>({
      f,key:keyFor(f),meetings:played(f),
      gap:ranks.has(f.teamA)&&ranks.has(f.teamB)
        ?Math.abs(ranks.get(f.teamA)-ranks.get(f.teamB)):null
    }));
    const chosen=new Map();
    const add=(candidate,reason)=>{
      if(!candidate)return;
      if(!chosen.has(candidate.key))
        chosen.set(candidate.key,{...candidate,reasons:[]});
      chosen.get(candidate.key).reasons.push(reason);
    };
    const closest=candidates.filter(c=>c.gap!==null)
      .sort((a,b)=>a.gap-b.gap||b.meetings-a.meetings||a.key.localeCompare(b.key))[0];
    add(closest,'Closest in the published Roddy standings');
    const history=candidates.filter(c=>c.meetings>0)
      .sort((a,b)=>b.meetings-a.meetings||(a.gap??Infinity)-(b.gap??Infinity)||a.key.localeCompare(b.key))[0];
    add(history,'Most recorded historical meetings');
    if(!chosen.size){
      for(const candidate of [...candidates]
        .sort((a,b)=>a.key.localeCompare(b.key)).slice(0,2))
        add(candidate,'Confirmed cup fixture');
    }
    return [...chosen.values()];
  }
  function publishedRoddyTotals(names, beforeRound){
    const scores=DATA.roddy_results||{};
    const totals=new Map(names.map(team=>[team,0])),complete=[];
    for(let round=1;round<beforeRound;round++){
      if(!names.every(team=>Number.isFinite(scores[resolveTeamName(team)]?.[round-1])))continue;
      complete.push(round);
      for(const team of names)totals.set(team,totals.get(team)+scores[resolveTeamName(team)][round-1]);
    }
    return {totals,complete};
  }
  function renderOpeningRoundHub(){
    const entered=(state.cupFixtures['FA CUP'] || []).filter(f=>
      Number.isInteger(Number(f.round))&&Number(f.round)>=state.currentRound);
    const rounds=[...new Set(entered.map(f=>Number(f.round)))].sort((a,b)=>a-b);
    const round=rounds.find(r=>!isRoundBlocked(r)) ?? rounds[0] ?? null;
    const portalButton=`<button class="bb-btn ghost" data-cup-portal-all>Open FA Cup hub</button>`;
    if(round===null)return `<section style="margin:20px 0;">
      <h3>FA Cup · Featured matches</h3>
      <div class="bb-card"><p>The next official draw is on its way. Featured matches will appear when the fixtures are entered.</p>${portalButton}</div>
    </section>`;

    const fixtures=entered.filter(f=>Number(f.round)===round);
    const names=[...new Set(Object.values(H2H_DIVISIONS).flat())];
    const {totals,complete}=publishedRoddyTotals(names,Math.min(round,state.currentRound));
    const ranks=new Map();
    if(complete.length){
      const ordered=[...names].sort((a,b)=>
        totals.get(b)-totals.get(a)||a.localeCompare(b));
      let rank=1;
      ordered.forEach((team,i)=>{
        if(i&&totals.get(team)!==totals.get(ordered[i-1]))rank=i+1;
        ranks.set(team,rank);
      });
    }

    const ids=new Map((DATA.admin_teams || []).map(t=>
      [t.name,String(t.id).padStart(3,'0')]));
    const keyFor=f=>[
      ids.get(f.teamA)||f.teamA,
      ids.get(f.teamB)||f.teamB
    ].sort().join('|');
    const played=f=>Number(
      getH2HRecord(resolveTeamName(f.teamA),resolveTeamName(f.teamB))?.rec?.played
    )||0;
    const featured=selectCupPortalFeatures(fixtures,ranks,played,keyFor);
    const stage=getCupRoundInfo('FA CUP',round)?.stage || 'Official draw';

    const cards=featured.map(({f,reasons,meetings})=>{
      const key=f.teamA+'|'+f.teamB+'|R'+round;
      if(!openingHubCupMarkets[key])
        openingHubCupMarkets[key]=computeH2HMarket(f.teamA,f.teamB,round);
      const market=openingHubCupMarkets[key];
      const prices=[
        ['a',f.teamA,market.aWinPct],
        ['b',f.teamB,market.bWinPct]
      ].map(([side,team,pct])=>{
        const model=toOdds(pct);
        const id='H2H|res-'+side+'|R'+round+'|'+f.teamA+'|'+f.teamB;
        return `<span class="bb-pill">${esc(team)}: ${model.suspended?'Unavailable':formatOdds(trustedOdds(id,model.odds))}</span>`;
      }).join(' ');
      const standings=ranks.has(f.teamA)&&ranks.has(f.teamB)
        ?`Roddy positions: ${ranks.get(f.teamA)} and ${ranks.get(f.teamB)}.`:'';
      return `<div class="bb-card" style="margin-bottom:10px;">
        <div style="color:#8fd6af;font-size:14px;margin-bottom:8px;">${reasons.map(esc).join(' · ')}</div>
        <div style="font-weight:600;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          ${teamLogo(f.teamA,24)}${esc(f.teamA)}
          <span style="color:#9a9a9a;">vs</span>
          ${teamLogo(f.teamB,24)}${esc(f.teamB)}
        </div>
        <p style="color:#9a9a9a;font-size:14px;">${esc(standings)} ${meetings?meetings+' recorded meeting'+(meetings===1?'':'s')+'.':''}</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin:10px 0;">${prices}</div>
        <button class="bb-btn ghost" data-cup-portal-fixture="${esc(round+'|'+f.teamA+'|'+f.teamB)}">View match market</button>
      </div>`;
    }).join('');

    return `<section style="margin:20px 0;">
      <h3>FA Cup · Featured matches</h3>
      <p style="color:#9a9a9a;">Round ${round} · ${esc(stage)}${isRoundBlocked(round)?' · Betting closed':''}</p>
      ${cards}${portalButton}
      <p style="font-size:13px;color:#9a9a9a;">${complete.length?'Roddy comparison uses published scores from rounds '+complete.join(', ')+'.':'Roddy comparison starts once a prior round has scores for every team.'} Historical meetings use Bilbbet’s recorded H2H history. Features are not boosted unless separately labelled.</p>
    </section>`;
  }

  function publishedFeaturedPick(p){
    if(collectingTrustedPrices)return p;
    const q=trustedPrices.get(p.id);
    return q ? {...p,odds:Number(q.odds),baseOdds:Number(q.baseOdds || p.baseOdds)} : p;
  }
  function renderStreakHomeCard(){
    return '<div class="bb-card" style="background:#152132;border:1px solid #40566c;margin-bottom:16px;padding:16px;"><h3 style="margin:0 0 6px;">Unbeaten &amp; Winless</h3><p style="color:#bac7d4;margin:0 0 12px;">Who breaks their streak next? Pick the round of a first league win or loss.</p><div style="display:flex;gap:8px;flex-wrap:wrap;"><button class="bb-btn" data-open-streak="WIN">First Win · winless teams</button><button class="bb-btn ghost" data-open-streak="LOSS">First Loss · unbeaten teams</button></div></div>';
  }
  async function openStreakSpecials(kind){
    if(!['WIN','LOSS'].includes(kind))return;
    state.activeTab='SPECIALS';state.specialsSubTab='streaks';state.streakKind=kind;state.mobileNavOpen=false;
    render();
    if(state.novelty===null)await loadNovelty();
  }
  function renderHomeTab(){
    const fixtures = homeFixturesReady(state.currentRound) ? (state.featuredFixturesData || []).filter(homeFixtureReleased).map(publishedFeaturedPick) : [];
    const fixturesLoading = homeFixturesReady(state.currentRound) && state.featuredFixturesData === null;
    const futures = computeFeaturedFutures().map(publishedFeaturedPick);

    const fixtureCards = fixtures.length ? fixtures.map(p => `
      <div class="bb-card bb-featured-card" style="display:flex;align-items:stretch;gap:12px;margin-bottom:8px;">
        <div class="bb-featured-label" style="flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:3px;">
          <div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;">${p.isCup ? esc(p.stage) + ' \u2014 ' + esc(p.division) : esc(p.division.replace(' (D1)',''))}</div>
          <div style="font-weight:600;display:flex;align-items:center;gap:6px;">${teamLogo(p.team,18)}${esc(p.team)}</div>
          <div style="font-weight:600;display:flex;align-items:center;gap:6px;color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">vs ${esc(p.opp)}</div>
        </div>
        <div style="width:88px;flex-shrink:0;display:flex;flex-direction:column;justify-content:center;gap:2px;">
          <div style="font-size:clamp(15px, calc(15px + 0.4vw), 18px);color:#6a6a6a;text-decoration:line-through;text-align:center;">${p.baseOdds.toFixed(2)}</div>
          ${priceOnlyButton(p.id, p.team + ' to win (boosted)', {odds:p.odds, suspended:false})}
        </div>
      </div>`).join('') : `<div class="bb-card" style="text-align:center;padding:1.5rem;color:#9a9a9a;">${fixturesLoading ? 'Loading&hellip;' : 'No boosted fixtures published for this round yet.'}</div>`;

    const futureCards = futures.length ? futures.map(p => `
      <div class="bb-card bb-featured-card" style="display:flex;align-items:stretch;gap:12px;margin-bottom:8px;">
        <div class="bb-featured-label" style="flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:3px;">
          <div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;">${esc(p.market)} \u2014 ${esc(String(p.division).replace(' (D1)',''))}</div>
          <div style="font-weight:600;display:flex;align-items:center;gap:6px;">${teamLogo(p.team,18)}${esc(p.team)}</div>
        </div>
        <div style="width:88px;flex-shrink:0;display:flex;flex-direction:column;justify-content:center;gap:2px;">
          <div style="font-size:clamp(15px, calc(15px + 0.4vw), 18px);color:#6a6a6a;text-decoration:line-through;text-align:center;">${p.baseOdds.toFixed(2)}</div>
          ${priceOnlyButton(p.id, esc(p.team) + ' ' + esc(p.market) + ' (boosted)', {odds:p.odds, suspended:false})}
        </div>
      </div>`).join('') : `<div class="bb-card" style="text-align:center;padding:1.5rem;color:#9a9a9a;">${state.currentRound >= 24 ? "No futures featured this late in the season \u2014 not much left for a season-long bet to play out." : "No standout futures right now \u2014 check back soon."}</div>`;

    const bvw = state.homeBestValueWinner;
    const bestValueCard = bvw ? `
      <div class="bb-card" style="display:flex;align-items:center;gap:10px;">
        <span style="font-size:clamp(25px, calc(25px + 0.4vw), 28px);">\u{1F48E}</span>
        <div>
          <div style="font-weight:600;display:flex;align-items:center;gap:6px;">${teamLogo(bvw.team,18)}${esc(bvw.team)} beat ${esc(bvw.opp)}</div>
          <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Round ${bvw.round} &middot; ${esc(bvw.division.replace(' (D1)',''))} &middot; would have paid <span style="color:#ffdd00;font-weight:600;">${formatOdds(bvw.odds)}</span> \u2014 whether anyone backed it or not</div>
        </div>
      </div>` : `<div class="bb-card" style="text-align:center;padding:1.5rem;color:#9a9a9a;">No results in yet for last round.</div>`;

    const bb = state.homeBestBet;
    let bestBetCard;
    if(bb === null){
      bestBetCard = `<div class="bb-card" style="text-align:center;padding:1.5rem;color:#9a9a9a;">Loading&hellip;</div>`;
    } else if(bb.noPriorRound){
      bestBetCard = `<div class="bb-card" style="text-align:center;padding:1.5rem;color:#9a9a9a;">No round completed yet this season \u2014 check back after Round 1.</div>`;
    } else if(bb.none){
      bestBetCard = `<div class="bb-card" style="text-align:center;padding:1.5rem;color:#9a9a9a;">Nobody landed a winning bet last round \u2014 the community isn't betting enough! Get involved for next round.</div>`;
    } else {
      bestBetCard = `
      <div class="bb-card" style="display:flex;align-items:center;gap:10px;">
        <span style="font-size:clamp(25px, calc(25px + 0.4vw), 28px);">\u{1F3C6}</span>
        <div>
          <div style="font-weight:600;">${esc(bb.username)}'s bet won at ${bb.combinedOdds.toFixed(2)}</div>
          <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">${bb.selections.length} selection${bb.selections.length>1?'s':''} &middot; ${fmt(bb.stake)} staked &middot; returned <span style="color:#ffdd00;font-weight:600;">${fmt(displayedBetReturn(bb))}</span> clams</div>
        </div>
      </div>`;
    }

    return `
      ${curtainDown() ? '' : `
      ${renderRoundCountdown()}
      <a href="fixtures.html" class="bb-card" style="display:flex;align-items:center;justify-content:space-between;gap:16px;text-decoration:none;border-color:#675b19;background:linear-gradient(135deg,#292713,#172329);padding:18px;margin-bottom:16px;color:#f5f5f5;">
        <span><strong style="display:block;color:#ffdd00;font-size:21px;">Round ${Number(state.currentRound)} fixtures &amp; odds</strong><span style="display:block;color:#b9c4ca;margin-top:5px;">All divisions · H2H odds · Handicaps · Shareable match cards</span></span><span aria-hidden="true" style="font-size:26px;color:#ffdd00;">→</span>
      </a>
      ${renderStreakHomeCard()}
      ${renderHomeDigest()}
      ${renderOpeningRoundHub()}
      <div class="bb-card" style="background:linear-gradient(135deg,#2a2410,#1a1a1a);border-color:#4a3a10;margin-bottom:16px;text-align:center;padding:1.25rem;">
        <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);letter-spacing:0.08em;color:#ffdd00;text-transform:uppercase;font-weight:700;">This week's boosted odds</div>
        <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:4px;">Featured picks receive up to ${Math.round((FEATURED_BOOST_MULTIPLIER-1)*100)}% extra on the normal price. Boosts are capped to keep the full market consistent.</div>
      </div>
      ${renderTippingNudgeCard()}
      ${renderPointProjection(state.currentRound)}
      <h3 style="margin-top:0;">Boosty Boys · Featured fixtures</h3>
      ${fixtureCards}
      <h3>Featured futures</h3>
      ${futureCards}
      <h3>Mr Median Special</h3>
      ${(() => {
        const specials = state.homeMedianSpecialsRound === state.currentRound ? state.homeMedianSpecialsData : null;
        if(specials === null) return `<div class="bb-card" style="text-align:center;padding:1.5rem;color:#9a9a9a;">Loading Mr Median specials&hellip;</div>`;
        if(!specials.length) return `<div class="bb-card" style="text-align:center;padding:1.5rem;color:#9a9a9a;">Mr Median specials are unavailable.</div>`;
        return specials.map(s => `
          <div class="bb-card bb-featured-card" style="display:flex;align-items:stretch;gap:12px;margin-bottom:8px;">
            <div class="bb-featured-label" style="flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:3px;">
              <div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;">${esc(s.div.replace(' (D1)',''))} \u2014 beat the league median</div>
              <div style="font-weight:600;display:flex;align-items:center;gap:6px;">${teamLogo(s.team,18)}${esc(s.team)}</div>
            </div>
            <div style="width:88px;flex-shrink:0;display:flex;flex-direction:column;justify-content:center;gap:2px;">
              <div style="font-size:15px;color:#6a6a6a;text-decoration:line-through;text-align:center;">${s.baseOdds.toFixed(2)}</div>
              ${priceOnlyButton('H2H_MEDIAN|'+s.team+'|R'+state.currentRound, 'R'+state.currentRound+': '+s.team+' to beat the league median (Special, boosted)', {odds:s.odds, suspended:false})}
            </div>
          </div>`).join('');
      })()}
      ${state.currentRound > 1 && !FIXTURES_ARE_PLACEHOLDER ? '<h3>Best value that actually won last round</h3>' + bestValueCard : ''}
      ${state.currentRound > 1 ? '<h3>Best winning bet last round</h3>' + bestBetCard : ''}
      `}
    `;
  }

  // Open-field "who tops/bottoms the current round" market -- genuinely
  // round-dependent (moves as the admin advances the season), so this is
  // computed live in the browser from the same samplers as everything else,
  // rather than precomputed, and cached per round so repeat renders don't
  // re-run the simulation.
  const ALL_TEAMS = Object.keys(H2H_SHIFT);
  const roundExtremeCache = {};
  function roundExtremeTeams(round){
    const scheduled = new Set();
    for(const rounds of Object.values(H2H_SCHEDULE)){
      for(const [a,b] of (rounds[round-1] || [])){
        if(a !== AVERAGE_TEAM) scheduled.add(a);
        if(b !== AVERAGE_TEAM) scheduled.add(b);
      }
    }
    return ALL_TEAMS.filter(t => scheduled.has(t));
  }
  function computeRoundExtremes(round, nSims){
    if(roundExtremeCache[round]) return roundExtremeCache[round];
    nSims = nSims || 8000;
    const teams = roundExtremeTeams(round);
    const winCounts = {}, loseCounts = {};
    teams.forEach(t => { winCounts[t] = 0; loseCounts[t] = 0; });
    const samples = {};
    teams.forEach(t => { samples[t] = sampleTeam(t,nSims,seededH2HRng('round-special-v2|'+h2hTeamIdentity(t)),round); });
    for(let i=0;i<nSims;i++){
      let best=-Infinity, bestTeam=null, worst=Infinity, worstTeam=null;
      for(const t of teams){
        const s = samples[t][i];
        if(s>best){ best=s; bestTeam=t; }
        if(s<worst){ worst=s; worstTeam=t; }
      }
      if(bestTeam){ winCounts[bestTeam]++; loseCounts[worstTeam]++; }
    }
    const toRows = counts => teams.map(t => {
      const info = toOdds(100*counts[t]/nSims);
      return { team: t, odds: info.odds, suspended: info.suspended };
    }).sort((a,b) => (a.odds===null)-(b.odds===null) || (a.odds||0)-(b.odds||0));
    const result = { win: toRows(winCounts), lose: toRows(loseCounts) };
    roundExtremeCache[round] = result;
    return result;
  }

  // ---------- rendering ----------
  function render(){
    futuresSettlementCache=null; // Recheck each results refresh; never persist or apply a suggestion.
    if(FIXTURE_SHARE_MODE)return; // Dedicated read-only page mounts once after its public snapshot loads.
    if(EMBED_MODE){
      document.getElementById('app').innerHTML = renderEmbedHome();
      // Embeds skip attachHandlers, so start their own countdown.
      if(roundCountdownIntervalId){
        clearInterval(roundCountdownIntervalId);
        roundCountdownIntervalId = null;
      }
      if(document.getElementById('round-countdown-value')){
        roundCountdownIntervalId = setInterval(() => {
          const el = document.getElementById('round-countdown-value');
          const target = nextLockTimestamp();
          if(!el || target === null){
            clearInterval(roundCountdownIntervalId);
            roundCountdownIntervalId = null;
            return;
          }
          el.textContent = formatCountdown(target - Date.now());
        }, 1000);
      }
      return; // read-only embed: no login, slip or navigation handlers
    }
    document.getElementById('app').innerHTML = renderMain();
    applyTrustedPrices();
    attachHandlers();
  }

  // The embed view: the real, live Home tab content (never a separate copy
  // of its logic, so it can't silently drift out of sync with the actual
  // site), wrapped in a compact, read-only container suitable for an
  // iframe on another site. Read-only via pointer-events:none rather than
  // by skipping click handlers -- picking one of these picks would either
  // silently do nothing or pop a login modal inside a small foreign iframe,
  // both worse than just not being clickable. The CTA link sits outside
  // that wrapper so it's the one thing that stays clickable.
  function renderEmbedHome(){
    return `<div style="max-width:480px;margin:0 auto;padding:14px;">
      <div style="background:linear-gradient(145deg,#213825,#171e19);border:1px solid #4b7654;border-radius:12px;padding:18px 16px;margin-bottom:14px;color:#f4f6ed;">
        <div style="color:#bfe7ad;font-size:13px;font-weight:800;letter-spacing:0.12em;text-transform:uppercase;">Bilbbet · Round ${state.currentRound}</div>
        <div style="font-size:clamp(22px,5vw,27px);font-weight:800;line-height:1.18;margin:8px 0;">Welcome to this week's picks</div>
        <p style="color:#d8e4d5;font-size:16px;line-height:1.45;margin:0 0 14px;">Explore this week's Boosty Boys, featured futures and Mr Median offers below. Open Bilbbet to check the current price and make your pick.</p>
        <a href="https://bilbo443.github.io/BILBBET/" target="_blank" rel="noopener noreferrer"
           style="display:inline-block;background:#ffdd00;color:#1a1a1a;font-weight:800;font-size:16px;padding:10px 15px;border-radius:6px;text-decoration:none;">Open Bilbbet to make a pick &rarr;</a>
        <div style="color:#b9cbb6;font-size:13px;margin-top:10px;">Prices here are a preview. Check the current offer in Bilbbet before placing a bet.</div>
      </div>
      <div style="pointer-events:none;">
        ${renderHomeTab()}
      </div>
      <div style="text-align:center;margin-top:4px;">
        <a href="https://bilbo443.github.io/BILBBET/" target="_blank" rel="noopener noreferrer"
           style="display:inline-block;background:#ffdd00;color:#1a1a1a;font-weight:700;font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:9px 18px;border-radius:4px;text-decoration:none;letter-spacing:0.02em;">
          See full odds on Bilbbet &rarr;
        </a>
      </div>
    </div>`;
  }

  // Tap-to-reveal explanation for a term that might trip up a newer
  // punter -- deliberately not a native title-attribute tooltip, since
  // those don't show reliably on tap for a primarily mobile audience.
  function helpTip(id, text){
    const open = state.openHelpTip === id;
    return `<span style="position:relative;display:inline-block;">
        <span data-helptip="${esc(id)}" style="cursor:pointer;color:#9a9a9a;font-size:clamp(15px, calc(15px + 0.4vw), 18px);border:1px solid #5a5a5a;border-radius:50%;width:14px;height:14px;display:inline-flex;align-items:center;justify-content:center;margin-left:4px;vertical-align:middle;">?</span>
        ${open ? `<span data-helptip-panel style="position:absolute;top:18px;left:0;z-index:70;background:#2a2a2a;border:1px solid #3d3d3d;border-radius:6px;padding:8px 10px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);font-weight:400;color:#cfcfcf;width:200px;box-shadow:0 4px 10px rgba(0,0,0,0.4);">${esc(text)}</span>` : ''}
      </span>`;
  }

  function teamsDatalist(){
    return ''; // kept as a no-op call site rather than removing every caller -- the native datalist dropdown is replaced by teamSearchInput's own custom one below
  }
  // A custom, scrollable suggestion list rather than the native HTML
  // datalist -- datalist's browser-rendered dropdown is unstyleable and,
  // with 60+ teams, often clunky and slow to scroll on mobile. This
  // filters via direct DOM manipulation as you type (not a re-render),
  // so typing never loses cursor position or gets interrupted. Clicking a
  // suggestion dispatches a real 'change' event on the input, so every
  // existing onchange handler across the app's 11 call sites keeps
  // working completely unmodified.
  function teamSearchInput(id, currentValue, placeholder){
    const listId = id + '-dropdown';
    return `<div style="position:relative;">
      <input class="bb-input" type="text" id="${id}" value="${esc(currentValue||'')}" placeholder="${esc(placeholder||'Search for a team\u2026')}" autocomplete="off" data-team-dropdown="${listId}" style="width:100%;box-sizing:border-box;"/>
      <div id="${listId}" class="bb-team-dropdown" style="display:none;position:absolute;top:100%;left:0;right:0;max-height:200px;overflow-y:auto;background:#2a2a2a;border:1px solid #3d3d3d;border-radius:6px;z-index:60;margin-top:2px;box-shadow:0 4px 10px rgba(0,0,0,0.4);">
        ${ALL_TEAMS.map(t => `<div class="bb-team-option" data-team-option="${esc(t)}" data-option-for="${id}" style="padding:8px 12px;cursor:pointer;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${esc(t)}</div>`).join('')}
      </div>
    </div>`;
  }
  // Normalises free-typed text against the real team list (case-insensitive),
  // since a datalist lets someone type past what they picked from suggestions.
  function matchTeamName(typed){
    if(!typed) return '';
    const hit = ALL_TEAMS.find(t => t.toLowerCase() === typed.trim().toLowerCase());
    return hit || typed;
  }

  const TOS_CONDITIONS = [
    'If you\'re registering as an Eliza Cup team, it must be a team you actually control.',
    'You will only bet on your team if it is a positive outcome, and never on a negative outcome in the context of what your team controls.',
    'Any attempt to "hack", "cheat", or "game" the system will come under review of Bilbbet management.',
    'All Bilbbet decisions are final.',
  ];

  function renderStorageWarning(){
    if(!state.storageDegraded) return '';
    return `<div style="background:#3a2a26;color:#f0b8a8;padding:10px 14px;text-align:center;font-size:clamp(18px, calc(18px + 0.4vw), 21px);border-bottom:2px solid #a3402f;">
      \u26A0\uFE0F Running without a persistent connection right now &mdash; anything you do (bets, balance changes, registrations) will be lost if you close or refresh this page. Try reloading in a bit; if it keeps happening, tell the admin.
    </div>`;
  }

  // Shown for as long as the season genuinely hasn't started -- the exact
  // same signal that already gates pre-season predictions and Round 1
  // itself, so this disappears automatically the moment the season
  // actually launches rather than needing a separate manual toggle.
  // Parses pasted/CSV fixture text into {teamA, teamB} pairs. Accepts a
  // comma, tab, or the word "vs"/"v" as the separator so a CSV export and a
  // hand-typed list both work. Skips blank lines and an optional header row.
  // Unparseable lines are reported rather than silently dropped, so a
  // malformed paste can't quietly import a half-complete round.
  function parseFixtureImport(text){
    const fixtures = [], errors = [];
    const lines = String(text).split(/\r?\n/);
    lines.forEach((raw, idx) => {
      const line = raw.trim();
      if(!line) return;
      const parts = line.split(/\s*,\s*|\t+|\s+vs?\.?\s+/i).map(s => s.trim()).filter(Boolean);
      if(parts.length < 2){ errors.push('line ' + (idx+1) + ': "' + line + '" \u2014 couldn\'t find two teams'); return; }
      const teamA = parts[0], teamB = parts[1];
      if(/^(home|team\s*a|hometeam)$/i.test(teamA) && /^(away|team\s*b|awayteam)$/i.test(teamB)) return; // header row
      if(teamA.toLowerCase() === teamB.toLowerCase()){ errors.push('line ' + (idx+1) + ': "' + line + '" \u2014 same team on both sides'); return; }
      fixtures.push({ teamA: teamA, teamB: teamB });
    });
    return { fixtures: fixtures, errors: errors };
  }

  function renderLaunchStatusBanner(){
    return `<div style="background:#173326;color:#c8ebd0;padding:10px 14px;text-align:center;font-size:clamp(18px, calc(18px + 0.4vw), 21px);border-bottom:2px solid #348255;">
      Official league fixtures are confirmed. View your division for matchups, odds and tipping. Cup fixtures are added after each draw; betting remains subject to round deadlines and market availability.
      <div style="font-size:0.85em;margin-top:5px;">Team name changes on the fantasy platform may take time to appear here. Check the listed team before placing a bet.</div>
    </div>`;
  }

  function renderTrashTalkBanner(){
    if(!state.trashTalkBanner) return '';
    return `<div style="background:#2a1010;color:#e0a0a0;padding:10px 14px;text-align:center;font-size:clamp(18px, calc(18px + 0.4vw), 21px);border-bottom:2px solid #4a1a1a;display:flex;justify-content:center;align-items:center;gap:10px;">
      <span>${esc(state.trashTalkBanner)}</span>
      <span id="dismiss-trash-talk" style="cursor:pointer;opacity:0.7;font-size:clamp(20px, calc(20px + 0.4vw), 23px);line-height:1;padding:10px;margin:-10px;display:inline-block;">&times;</span>
    </div>`;
  }

  // A thick divider ribbon for separating two adjacent sections (e.g. a
  // control row from the content below it) -- distinct from bb-div-stripe,
  // which specifically marks a competition/division by its own colour.
  function sectionRibbon(){
    return `<div style="height:5px;border-radius:2px;background:var(--bb-border-light);margin:12px 0 14px;"></div>`;
  }

  function renderFooter(){
    const flashClass = state.user ? '' : ' bb-readme-flash';
    return `<div style="text-align:center;padding:24px 0 12px;">
      <span id="open-tos-footer" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;text-decoration:underline;cursor:pointer;">Terms &amp; Conditions</span>
      <span style="color:#5a5a5a;margin:0 8px;">&middot;</span>
      <span id="open-readme-footer" class="${flashClass}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;text-decoration:underline;cursor:pointer;">Read me</span>
      <span style="color:#5a5a5a;margin:0 8px;">&middot;</span>
      <span id="open-tutorial-btn" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;text-decoration:underline;cursor:pointer;" title="New here? Take the tour">Tutorial</span>
      <span style="color:#5a5a5a;margin:0 8px;">&middot;</span>
      <span id="open-contact-us-btn" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;text-decoration:underline;cursor:pointer;">Contact us</span>
      <span style="color:#5a5a5a;margin:0 8px;">&middot;</span>
      <span id="open-install-app-footer" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;text-decoration:underline;cursor:pointer;">Install app</span>
    </div>`;
  }

  function renderTosModal(){
    const registerMode = state.tosMode === 'register';
    return `
      <div id="tos-modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:110;display:flex;align-items:center;justify-content:center;padding:1rem;">
        <div class="bb-card" style="max-width:420px;width:100%;max-height:80vh;display:flex;flex-direction:column;">
          <h3 style="margin:0 0 10px;">Terms &amp; Conditions</h3>
          <div id="tos-scroll-content" style="overflow-y:auto;flex:1;border:1px solid #3d3d3d;border-radius:8px;padding:14px;margin-bottom:12px;font-size:clamp(19px, calc(19px + 0.4vw), 22px);line-height:1.6;">
            <p style="color:#9a9a9a;margin-top:0;">By registering an account on bilbbet, you agree to the following:</p>
            <ol style="padding-left:20px;margin-bottom:0;">
              ${TOS_CONDITIONS.map(c => `<li style="margin-bottom:14px;">${esc(c)}</li>`).join('')}
            </ol>
            <p style="color:#8a8a8a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:0;">(End of terms.)</p>
          </div>
          ${registerMode ? `
            <label style="display:flex;align-items:flex-start;gap:8px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);margin-bottom:12px;">
              <input type="checkbox" id="tos-agree-checkbox" ${state.tosAgreed?'checked':''} style="margin-top:2px;"/>
              <span>I have read and agree to the Terms &amp; Conditions.</span>
            </label>` : ''}
          <button class="bb-btn ghost" id="close-tos-modal" style="width:100%;">${registerMode ? 'Done' : 'Close'}</button>
        </div>
      </div>`;
  }

  // One entry per top-level tab, in the same left-to-right order they
  // appear in the nav -- kept as plain data so adding/editing a tab's
  // description doesn't touch the modal's rendering logic at all.
  const FEEDBACK_OPTIONS = [
    'I keep losing bets',
    "I don't like that my Eliza team is gonna get relegated",
    'The odds are never in my favour',
    'Mr Median personally has it out for me',
    'My multi bet was one leg away from paying out, again',
    'The favourite lost and ruined everything',
    'I demand a recount on the leaderboard',
    "My team's form modal is too depressing to look at",
    'The implied probability toggle exposed how bad my bet really was',
    'I want VAR for the tipping leaderboard',
    "Someone tipped a draw and I refuse to accept that's allowed",
    'The admin clearly has favourites',
    'My clams disappeared faster than my dignity',
    'I was one correct pick away from the perfect round bonus',
    'Why does the underdog always win when I bet against them',
    'I demand an apology from the odds algorithm',
    "My team hasn't won since the coefficient system was invented",
    'The self-interest guard stopped me from betting against my own team, how rude',
    'I refuse to believe Mr Median beat my pick fair and square',
    'The FA Cup draw is clearly rigged',
    'My featured pick jinxed the result',
    'I want a written explanation for every loss',
    'My name is too far down the leaderboard for my liking',
    "The near-miss bonus wasn't generous enough",
    'Someone in my tipping section is suspiciously good at this',
    'I demand the season be replayed from round one',
    'The suspended market ruined my dream parlay',
    'My balance is lower than my expectations, which were also low',
    'I want compensation for emotional distress caused by relegation odds',
    'The tutorial did not warn me tipping could be this addictive',
    'My multi bet got blocked for "correlation" and I still have not forgiven the system',
    'Why do the play-off rounds even exist',
    'I refuse to accept that a coin flip beat my analysis',
    'The odds floor is a personal attack on my favourite team',
    "My team's form graph looks like a flatlining heart monitor",
    'I want the ability to bet against Mr Median directly',
    "Somebody's perfect round streak is deeply suspicious",
    'The implied probability made me feel things I did not consent to feel',
    'My team conceded in stoppage time and ruined a beautiful bet slip',
    'I demand to know who keeps tipping against the exact fixtures I need',
    'The clams-to-real-feelings exchange rate is not favourable',
    'My balance history is a horror story I did not ask to read',
    'The wooden spoon market exists and I find that deeply personal',
    'I want a formal inquiry into how many times I have been "so close"',
    "My team's away form makes me question my life choices",
    "The leading-at markets are too honest about how badly my team started",
    'I keep confirming tips and then immediately regretting every single one',
    'The registration bonus was not enough to cover my losses, nothing would be',
    'My rival tipster keeps beating me by exactly one point, every single week',
    'I have complaints about the complaints dropdown, it is too honest',
  ];

  const TUTORIAL_STEPS = [
    { tab: 'HOME', title: 'Home', body: 'Your starting point each visit. A handful of featured picks are boosted for the round (extra odds, one per punter per round), alongside the A-League fantasy point projection and the best-value bet that actually won last round.' },
    { tab: 'FUTURES', title: 'Futures', body: 'Season-long bets that only settle at the end of the season -- who wins each division, gets promoted or relegated, tops the Roddy, or lifts the FA Cup or ECL. Use the sub-tabs to switch between divisions and competitions.' },
    { tab: 'H2H', title: 'H2H', body: 'Head-to-head bets for a specific round\'s fixtures -- who wins, the draw, and handicap lines. Switch between divisions, FA Cup, ECL, Playoffs, or set up a custom matchup between any two teams yourself.' },
    { tab: 'TIPPING', title: 'Tipping', body: 'A separate prediction game alongside the main betting \u2014 free to play, but topping it pays real clams (see the Prizes tab for the full breakdown). Tip a winner for this week\'s fixtures across whichever competitions you like, hit Confirm to lock them in, and see how you stack up on the leaderboard by correct picks, by the odds those picks were worth, or by accuracy. Get every fixture in a section right and you can turn those same tips into a real multi bet, or just enjoy the bragging rights.' },
    { tab: 'SPECIALS', title: 'Specials', body: 'Round-by-round and season-long novelty bets -- who\'ll be leading or trailing after a given round, most charity, most philanthropy, plus a spot to suggest your own bet for others to weigh in on.' },
    { tab: 'STATS', title: 'Stats', body: 'Leaderboards across the platform -- biggest stakes, best multis, most wins, and (once a handful of rounds are played) which teams are consistently beating or missing their own odds.' },
    { tab: 'BETTING LEDGER', title: 'Betting Ledger', body: 'Browse everyone’s bets, accepted odds and outcomes. Filter by punter, round, status or single/multi. This is a read-only ledger; your personal bet actions stay in My Bets.' },
    { tab: 'MY BETS', title: 'My Bets', body: 'Every bet you\'ve placed, with its current status -- pending, won, lost, or void -- and your running record across the season.' },
  ];
  const TUTORIAL_STEPS_ADMIN = [
    { tab: 'ADMIN', title: 'Admin', body: 'Runs the season -- advance rounds, enter results, resolve bets, review punter registrations, and manage specials and novelty suggestions. Sub-tabs flag with a yellow dot when something there needs attention.' },
  ];
  function tutorialStepsFor(){
    return state.user && state.user.isAdmin ? TUTORIAL_STEPS.concat(TUTORIAL_STEPS_ADMIN) : TUTORIAL_STEPS;
  }
  // Recent results/"form" for one team, on demand -- distinct from the
  // existing team-search panel, which shows current ODDS across every
  // market that team is in, not what they've actually scored. This shows
  // this season's real, round-by-round results where they exist; before
  // the season has real data, shows last season's history instead of an
  // empty modal, clearly labelled as historical so it's never confused
  // with genuine current-season form.
  let abbreviationRegistry, abbreviationLookup;
  function clubAbbreviations(){
    if(typeof BilbbetTeamAbbreviations==='undefined'||!Array.isArray(DATA.admin_teams))return null;
    if(abbreviationRegistry!==DATA.admin_teams){
      abbreviationRegistry=DATA.admin_teams;
      abbreviationLookup=BilbbetTeamAbbreviations.create(abbreviationRegistry);
    }
    return abbreviationLookup;
  }
  function shortTeamName(team){return clubAbbreviations()?.label(team)||team;}
  function compactTeamLabel(team){
    const full=clubAbbreviations()?.fullName(team)||team;
    return `<button type="button" class="bb-btn ghost" data-show-form="${esc(full)}" title="${esc(full)}" aria-label="${esc(full)} — view results" style="padding:3px 6px;font-size:14px;">${esc(shortTeamName(team))}</button>`;
  }
  function renderAbbreviationKey(){
    const rows=clubAbbreviations()?.key()||[];
    return `<details style="margin-top:10px;"><summary style="cursor:pointer;">Club abbreviation key</summary><div style="max-height:280px;overflow:auto;"><table class="bb-table"><thead><tr><th>Code</th><th>Club</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(r.abbreviation)}</td><td>${esc(r.team)}</td></tr>`).join('')}</tbody></table></div></details>`;
  }
  function renderCompactFixtureCalendar(div){
    const schedule=H2H_SCHEDULE[div]||[];
    if(!schedule.length)return '';
    const rows=schedule.map((pairs,i)=>{
      const round=i+1,confirmed=divisionFixtureConfirmed(div,round);
      const matches=confirmed&&pairs?.length?pairs.map(([a,b])=>`<span style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;">${compactTeamLabel(a)}<span style="color:#999;">v</span>${compactTeamLabel(b)}</span>`).join(' '):'<span style="color:#aaa;">'+(confirmed?'No league fixtures':'Awaiting confirmed fixtures')+'</span>';
      return `<tr><th scope="row" style="padding:8px;text-align:left;">GW${round}</th><td style="padding:8px;display:flex;flex-wrap:wrap;gap:8px;">${matches}</td></tr>`;
    }).join('');
    return `<details class="bb-card" style="margin-top:14px;"><summary style="cursor:pointer;font-weight:700;">Season fixture calendar · club abbreviations</summary><p style="color:#aaa;font-size:14px;">Tap a club code for its full name and results. Only confirmed league fixtures are shown.</p><table style="width:100%;border-collapse:collapse;">${rows}</table>${renderAbbreviationKey()}</details>`;
  }
  function renderFormModal(){
    const team = state.formModalTeam;
    if(!team) return '';
    const real = REAL_RESULTS[team];
    const roundsPlayed = state.currentRound - 1;
    const thisSeasonRows = [];
    if(real){
      for(let r = 0; r < roundsPlayed; r++){
        if(real[r] != null) thisSeasonRows.push({ round: r+1, score: real[r] });
      }
    }
    let body;
    if(thisSeasonRows.length){
      const scores = thisSeasonRows.map(r=>r.score);
      const avg = scores.reduce((a,b)=>a+b,0) / scores.length;
      body = `<div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-bottom:8px;">This season, ${thisSeasonRows.length} round${thisSeasonRows.length!==1?'s':''} played \u2014 average ${avg.toFixed(1)}.</div>
        <div style="max-height:320px;overflow-y:auto;">
          ${thisSeasonRows.slice().reverse().map(r => `<div style="display:flex;justify-content:space-between;padding:7px 4px;border-bottom:1px solid #3d3d3d;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">
            <span style="color:#9a9a9a;">Round ${r.round}</span><span style="font-weight:600;">${r.score}</span>
          </div>`).join('')}
        </div>`;
    } else {
      const hist = H2H_HISTORY[team];
      if(hist && hist.length){
        const avg = hist.reduce((a,b)=>a+b,0) / hist.length;
        body = `<div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-bottom:8px;">No results yet this season. Showing a sample of historical scores instead (${hist.length} total on record, average ${avg.toFixed(1)}) \u2014 not necessarily in chronological order, just the most recent real data available until this season's results come in.</div>
          <div style="max-height:320px;overflow-y:auto;display:flex;flex-wrap:wrap;gap:6px;">
            ${hist.slice(0, 20).map(s => `<span style="background:#2a2a2a;border-radius:4px;padding:4px 8px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">${Math.round(s)}</span>`).join('')}
          </div>`;
      } else {
        body = `<p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">No results on record for this team yet.</p>`;
      }
    }
    return `
      <div id="form-modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:110;display:flex;align-items:center;justify-content:center;padding:1rem;">
        <div class="bb-card" style="max-width:380px;width:100%;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <h3 style="margin:0;display:flex;align-items:center;gap:8px;">${teamLogo(team,22)}${esc(team)}</h3>
            <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;cursor:pointer;padding:10px;margin:-10px;display:inline-block;" id="close-form-modal-x">&times;</span>
          </div>
          ${body}
        </div>
      </div>`;
  }
  function renderWelcomeModal(){
    const carry = (state.user && state.user.dormantCarry) || 0;
    return `
      <div id="welcome-modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:110;display:flex;align-items:center;justify-content:center;padding:1rem;">
        <div class="bb-card" style="max-width:380px;width:100%;text-align:center;">
          <h3 style="margin:4px 0 10px;">Welcome, ${esc(state.user.username)}!</h3>
          <p style="font-size:clamp(19px, calc(19px + 0.4vw), 22px);line-height:1.6;">You're approved and ready to go \u2014 ${fmt(state.user.balance)} clams${carry > 0 ? ` are already in your account, including ${fmt(carry)} carried over from last season` : ' are already in your account'}.</p>
          <p style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);color:#9a9a9a;line-height:1.6;">New to Bilbbet? The <span id="welcome-open-tutorial" style="text-decoration:underline;cursor:pointer;color:#ffdd00;">tutorial</span> walks through what each tab does.</p>
          <button class="bb-btn" id="close-welcome-modal" style="width:100%;margin-top:8px;">Let's go</button>
        </div>
      </div>`;
  }
  function renderTutorialModal(){
    const steps = tutorialStepsFor();
    const i = Math.max(0, Math.min(state.tutorialStep, steps.length - 1));
    const step = steps[i];
    return `
      <div id="tutorial-modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:110;display:flex;align-items:center;justify-content:center;padding:1rem;">
        <div class="bb-card" style="max-width:420px;width:100%;">
          ${state.info ? `<div style="color:#7fbf8f;font-size:clamp(18px, calc(18px + 0.4vw), 21px);margin-bottom:12px;padding-bottom:12px;border-bottom:1px solid #3d3d3d;">${esc(state.info)}</div>` : ''}
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
            <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Step ${i+1} of ${steps.length}</span>
            <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;cursor:pointer;padding:10px;margin:-10px;display:inline-block;" id="close-tutorial-modal-x">&times;</span>
          </div>
          <h3 style="margin:4px 0 10px;">${esc(step.title)}</h3>
          <p style="font-size:clamp(19px, calc(19px + 0.4vw), 22px);line-height:1.6;margin:0 0 16px;">${esc(step.body)}</p>
          <div style="display:flex;gap:8px;margin-bottom:10px;">
            ${steps.map((s,idx) => `<span style="flex:1;height:4px;border-radius:2px;background:${idx<=i?'var(--bb-accent)':'#3d3d3d'};"></span>`).join('')}
          </div>
          <div style="display:flex;gap:8px;">
            ${i>0 ? `<button class="bb-btn ghost" id="tutorial-back" style="flex:1;">Back</button>` : ''}
            ${i<steps.length-1
              ? `<button class="bb-btn" id="tutorial-next" style="flex:1;">Next</button>`
              : `<button class="bb-btn" id="tutorial-done" style="flex:1;">Done</button>`}
          </div>
        </div>
      </div>`;
  }
  function renderContactUsModal(){
    if(state.feedbackSubmitted){
      return `
        <div id="contact-us-modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:110;display:flex;align-items:center;justify-content:center;padding:1rem;">
          <div class="bb-card" style="max-width:420px;width:100%;text-align:center;padding:2.5rem 1.5rem;">
            <div style="font-size:72px;line-height:1;margin-bottom:16px;">\u{1F6AE}</div>
            <p style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;margin:0 0 20px;">Your feedback is important to us.</p>
            <button class="bb-btn" id="close-contact-us-modal">Close</button>
          </div>
        </div>`;
    }
    const isOther = state.feedbackCategory === 'OTHER';
    return `
      <div id="contact-us-modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:110;display:flex;align-items:center;justify-content:center;padding:1rem;">
        <div class="bb-card" style="max-width:420px;width:100%;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <h3 style="margin:0;">Contact us</h3>
            <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;cursor:pointer;padding:10px;margin:-10px;display:inline-block;" id="close-contact-us-modal-x">&times;</span>
          </div>
          <p style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);line-height:1.6;color:#cfcfcf;margin:0 0 14px;">We understand not everything will go to expectations. To help us improve the site, we welcome your feedback \u2014 pick whatever's closest to how you're feeling below.</p>
          <select class="bb-select" id="feedback-category-select" style="width:100%;margin-bottom:10px;">
            <option value="" disabled ${state.feedbackCategory===''?'selected':''}>Choose a complaint&hellip;</option>
            ${FEEDBACK_OPTIONS.map(opt => `<option value="${esc(opt)}" ${state.feedbackCategory===opt?'selected':''}>${esc(opt)}</option>`).join('')}
            <option value="OTHER" ${isOther?'selected':''}>Other (tell us yourself)</option>
          </select>
          ${isOther ? `<textarea id="feedback-other-text" placeholder="Go on, let it out." style="width:100%;min-height:90px;background:#2a2a2a;border:1px solid #3d3d3d;border-radius:6px;color:#eee;padding:8px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);box-sizing:border-box;margin-bottom:10px;">${esc(state.feedbackOtherText)}</textarea>` : ''}
          <button class="bb-btn" id="submit-feedback-btn" style="width:100%;">File complaint</button>
        </div>
      </div>`;
  }
  function renderReadMeModal(){
    return `
      <div id="readme-modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:110;display:flex;align-items:center;justify-content:center;padding:1rem;">
        <div class="bb-card" style="max-width:420px;width:100%;max-height:80vh;display:flex;flex-direction:column;">
          <h3 style="margin:0 0 10px;">Read me</h3>
          <div style="overflow-y:auto;flex:1;border:1px solid #3d3d3d;border-radius:8px;padding:14px;margin-bottom:12px;font-size:clamp(19px, calc(19px + 0.4vw), 22px);line-height:1.6;">
            <p style="margin-top:0;">Bilbbet is a passion project run by Bilbo since the 23/24 season of the Eliza Cup. This platform was the vague vision at that time to provide a fun way for teams to bet on themselves or against their rivals within our Eliza Cup platform.</p>
            <p>If you see any issues on the site can you let Bilbo know in one of the chats, it isn't meant to be a serious thing (as professional as it looks) so any crowd sourced fixes or updates required are appreciated for the better of the experience of everyone involved.</p>
            <p>Once logging in, don't use a PIN tied to any personal identity or financial connections. Whilst Bilbbet will guarantee that it doesn't look at anyone's PINs or share them willingly to other parties, because the information is stored on a free-to-use server, there is no guarantee that this information is immune from 3rd party breaches.</p>
            <p style="margin-bottom:0;">If you do forget your PIN, Bilbo can reset your team upon request, so you can create a new registration that will keep the stored betting information at all times.</p>
          </div>
          <button class="bb-btn ghost" id="close-readme-modal" style="width:100%;">Close</button>
        </div>
      </div>`;
  }

  function renderInstallAppModal(){
    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
    const androidPromptReady = !!deferredInstallPrompt;
    return `
      <div id="install-app-modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:110;display:flex;align-items:center;justify-content:center;padding:1rem;">
        <div class="bb-card" style="max-width:420px;width:100%;max-height:80vh;display:flex;flex-direction:column;">
          <h3 style="margin:0 0 10px;">Install app</h3>
          <div style="overflow-y:auto;flex:1;font-size:clamp(19px, calc(19px + 0.4vw), 22px);line-height:1.6;">

            <div style="border:1px solid #3d3d3d;border-radius:8px;padding:14px;margin-bottom:12px;">
              <p style="margin:0 0 8px;font-weight:600;">Android</p>
              ${androidPromptReady
                ? `<p style="color:#9a9a9a;margin:0 0 12px;">Add Bilbbet to your home screen as a full app.</p>
                   <button class="bb-btn" id="install-app-android-btn" style="width:100%;">Install now</button>`
                : `<p style="color:#9a9a9a;margin:0;">${pwaAlreadyInstalled
                    ? 'Already installed on this device.'
                    : 'Open Chrome\u2019s \u22ee menu and tap \u201cInstall app\u201d (or \u201cAdd to Home screen\u201d).'}</p>`}
            </div>

            <div style="border:1px solid #3d3d3d;border-radius:8px;padding:14px;">
              <p style="margin:0 0 8px;font-weight:600;">iPhone</p>
              <ol style="padding-left:18px;margin:0;color:#9a9a9a;">
                <li>Open this page in Safari</li>
                <li>Tap the Share icon</li>
                <li>Tap "Add to Home Screen"</li>
              </ol>
            </div>

          </div>
          <button class="bb-btn ghost" id="close-install-app-modal" style="width:100%;margin-top:12px;">Close</button>
        </div>
      </div>`;
  }

  function renderLoginModal(){
    return `
      <div id="login-modal-backdrop" style="position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:100;display:flex;align-items:center;justify-content:center;padding:1rem;">
        <div style="max-width:340px;width:100%;">
          <div style="text-align:center;margin-bottom:1rem;">
            <h2 style="margin:0;letter-spacing:0.5px;">bilbbet</h2>
            <p style="color:#9a9a9a;font-size:clamp(19px, calc(19px + 0.4vw), 22px);margin:4px 0 0;">Log in to place a bet</p>
          </div>
          <form id="login-form" class="bb-card" style="display:flex;flex-direction:column;gap:10px;">
            <div><span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;display:block;margin-bottom:4px;">${state.customNameMode ? 'Your display name' : 'Your Eliza team'}</span>
              ${state.customNameMode
                ? `<input class="bb-input" id="f-user-custom" value="${esc(state.username)}" placeholder="Pick a name&hellip;"/>`
                : teamSearchInput('f-user', state.adminLoginMode?'':state.username, 'Search for your team\u2026')}
              ${state.registeringMode ? `<span id="toggle-custom-name" style="display:block;font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;text-decoration:underline;cursor:pointer;margin-top:4px;">${state.customNameMode ? 'Actually, I have a team in the Eliza Cup' : "Not part of the Eliza Cup? Make up your own name"}</span>` : ''}
              <button type="button" class="bb-btn ghost" id="use-admin-login" style="margin-top:6px;width:100%;font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px;">${state.adminLoginMode ? '\u2713 Logging in as admin' : 'Log in as admin instead'}</button>
            </div>
            <div><span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;display:block;margin-bottom:4px;">${state.pinRecovery && !state.adminLoginMode ? 'Replacement PIN from admin' : 'PIN'}</span>
              <input class="bb-input" id="f-pin" type="password" inputmode="${state.adminLoginMode ? 'text' : 'numeric'}" value="${esc(state.pin)}"/></div>
            ${state.pinRecovery && !state.adminLoginMode ? `
              <p style="margin:0;color:#9a9a9a;">Choose your own PIN for your existing account. Your balance, bets and tips stay unchanged.</p>
              <label>New PIN<input class="bb-input" id="recovery-new-pin" type="password" inputmode="numeric" autocomplete="new-password"/></label>
              <label>Confirm new PIN<input class="bb-input" id="recovery-confirm-pin" type="password" inputmode="numeric" autocomplete="new-password"/></label>
            ` : ''}
            ${state.registeringMode ? `
              <label style="display:flex;align-items:flex-start;gap:8px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">
                <input type="checkbox" id="tos-agree-checkbox-inline" ${state.tosAgreed?'checked':''} style="margin-top:2px;"/>
                <span>I agree to the <span id="open-tos-register" style="text-decoration:underline;cursor:pointer;color:#ffdd00;">Terms &amp; Conditions</span>.</span>
              </label>
              <label style="display:flex;align-items:flex-start;gap:8px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">
                <input type="checkbox" id="tip-reminder-optin-checkbox" ${state.tipReminderOptIn?'checked':''} style="margin-top:2px;"/>
                <span>Flag it for me on the Tipping tab if I haven't submitted my tips for the week. <span style="color:#9a9a9a;">(On by default \u2014 turn off anytime from My Bets.)</span></span>
              </label>` : ''}
            ${state.error ? `<div style="color:#c0604f;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${esc(state.error)}</div>` : ''}
            ${state.info ? `<div style="color:#7fbf8f;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${esc(state.info)}</div>` : ''}
            ${state.registeringMode ? `
              <button type="button" class="bb-btn" id="confirm-register-submit" ${state.tosAgreed?'':'disabled'}>Confirm &amp; register</button>
              <button type="button" class="bb-btn ghost" id="back-from-register">Back</button>
            ` : `
              <button type="submit" class="bb-btn" id="login-submit" style="margin-top:4px;">${state.pinRecovery && !state.adminLoginMode ? 'Save my PIN and sign in' : 'Log in'}</button>
              ${!state.adminLoginMode ? `<button type="button" class="bb-btn ghost" id="pin-recovery-toggle">${state.pinRecovery ? 'Back to normal login' : 'Have a replacement PIN? Choose your own'}</button>` : ''}
              ${!state.pinRecovery ? `<button type="button" class="bb-btn ghost" id="register-submit">First time? Create account</button>` : ''}
            `}
            <button type="button" class="bb-btn ghost" id="close-login-modal">Cancel</button>
          </form>
          <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;text-align:center;margin-top:1rem;">Everyone starts with 1,000 clams once an admin approves your registration.</p>
          ${(!supabaseClient && !hasRealStorage) ? `<p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#c0604f;text-align:center;margin-top:0.5rem;">Running without persistent storage &mdash; set up Supabase (see supabase/schema.sql) or open inside Claude's artifact panel for accounts to be saved between visits.</p>` : ''}
        </div>
      </div>`;
  }

  function header(){
    const brand = `<span style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">${siteLogoBadge(32)}<strong style="letter-spacing:1px;font-size:clamp(25px, calc(25px + 0.4vw), 28px);text-transform:uppercase;">BILBBET</strong><a href="https://elizacup.com/" target="_blank" rel="noopener noreferrer" style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);text-decoration:none;border-left:1px solid #3d3d3d;padding-left:10px;margin-left:2px;">Official Fantasy Partner of the Eliza Cup</a></span>`;
    if(!state.user){
      return `
        <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 4px;border-bottom:5px solid var(--bb-accent);margin-bottom:1rem;">
          ${brand}
          <div style="display:flex;align-items:center;gap:10px;">
            ${curtainDown() || partialRelease() ? '' : '<button class="bb-btn ghost" id="open-team-search-btn" style="padding:6px 12px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Find a team</button>'}
            <button class="bb-btn" id="open-login-btn" style="padding:7px 14px;">Log in</button>
          </div>
        </div>`;
    }
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;padding:14px 4px;border-bottom:5px solid var(--bb-accent);margin-bottom:1rem;flex-wrap:wrap;gap:8px;">
        ${brand}
        <div style="display:flex;align-items:center;gap:14px;font-size:clamp(19px, calc(19px + 0.4vw), 22px);">
          ${curtainDown() || partialRelease() ? '' : '<button class="bb-btn ghost" id="open-team-search-btn" style="padding:6px 12px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Find a team</button>'}
          <span>${fmt(state.user.balance)} clams</span>
          <span style="color:#9a9a9a;">${esc(state.user.username)}${(state.user.isAdmin && adminNeedsAttention()) ? ' <span title="Needs attention" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);">\u{1F6A9}</span>' : ''}</span>
          <button class="bb-btn ghost" id="logout-btn" style="padding:6px 12px;">Log out</button>
        </div>
      </div>`;
  }

  function divColorClass(tabName){
    if(tabName === 'ELIZA CUP (D1)') return 'div-eliza';
    if(tabName === 'DIVISION 2A') return 'div-2a';
    if(tabName === 'DIVISION 2B') return 'div-2b';
    if(tabName === 'DIVISION 3A') return 'div-3a';
    if(tabName === 'DIVISION 3B') return 'div-3b';
    if(tabName === 'DIVISION 3C') return 'div-3c';
    if(tabName === 'FA CUP') return 'div-facup';
    if(tabName === 'ECL') return 'div-ecl';
    if(tabName === 'RODDY') return 'div-roddy';
    if(tabName === 'DIVISION 2') return 'div-2a';
    if(tabName === 'DIVISION 3') return 'div-3a';
    return '';
  }
  // A prominent, on-brand header banner for whichever division/competition
  // is currently selected -- built to replace the old top-level tabs' logos
  // with something more visible than a thin color stripe, while the stripe
  // itself stays available too for anywhere a lighter touch fits better.
  function divisionHeaderBanner(name){
    const cls = divColorClass(name);
    if(!cls) return '';
    const kind = FUTURE_DIVS.includes(name) ? 'division' : 'competition';
    const displayName = name === 'RODDY' ? 'The Roddy' : name.replace(' (D1)', '');
    return `<div class="bb-div-banner ${cls}">
      ${logoBadge(kind, name, 40)}
      <span class="bb-div-banner-name">${esc(displayName)}</span>
    </div>`;
  }

  // Two parallel nav renderings sharing the same tab data and the same
  // [data-tab] click handler (wired once, generically, for whichever one is
  // actually visible) -- .bb-tabs-row/.bb-tabs-mobile toggle via CSS media
  // query, so this never depends on JS to detect screen size.
  function mainTabs(){
    const items = currentTabs().map(t => {
      const label = t==='BETTING LEDGER'?'Betting Ledger':t==='MY BETS'?'My Bets':(t==='ADMIN'?'Admin':(t==='H2H'?'H2H':(t==='HOME'?'Home':(t==='FUTURES'?'Futures':(t==='TIPPING'?'Tipping':t)))));
      const adminFlag = (t==='ADMIN' && state.user && state.user.isAdmin && adminNeedsAttention())
        ? ' <span title="Needs attention" style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);">\u{1F6A9}</span>' : '';
      const tipFlag = (t==='TIPPING' && state.tipReminderStatus === true)
        ? ' <span title="You haven\'t submitted your tips for this week yet" style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);">\u{1F6A9}</span>' : '';
      return { t, label, adminFlag, tipFlag };
    });

    const desktopRow = '<div class="bb-tabs-row" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">' +
      items.map(i => `<div class="bb-tab ${state.activeTab===i.t?'active':''}" data-tab="${esc(i.t)}" style="display:flex;align-items:center;gap:5px;">${i.label}${i.adminFlag}${i.tipFlag}</div>`).join('') +
      '</div>';

    const active = items.find(i => i.t === state.activeTab);
    const mobileNav = `<div class="bb-tabs-mobile" style="margin-bottom:10px;">
        <button id="mobile-nav-toggle" class="bb-btn ghost" style="width:100%;display:flex;justify-content:space-between;align-items:center;">
          <span>&#9776;&nbsp; ${active?active.label:''}${active?active.adminFlag:''}${active?active.tipFlag:''}</span>
          <span>${state.mobileNavOpen ? '\u25B2' : '\u25BC'}</span>
        </button>
        ${state.mobileNavOpen ? `<div style="display:flex;flex-direction:column;gap:4px;margin-top:6px;border:1px solid var(--bb-border);border-radius:8px;overflow:hidden;">
          ${items.map(i => `<div class="bb-tab ${state.activeTab===i.t?'active':''}" data-tab="${esc(i.t)}" style="border-radius:0;padding:14px 16px;display:flex;align-items:center;gap:5px;">${i.label}${i.adminFlag}${i.tipFlag}</div>`).join('')}
        </div>` : ''}
      </div>`;

    return desktopRow + mobileNav;
  }

  const DIV3_TABS = DIV3_CONFERENCES;
  function initialFuturesPriceView(){
    try { return localStorage.getItem('bilbbet_futures_price_view') === 'implied' ? 'implied' : 'odds'; }
    catch(e){ return 'odds'; }
  }
  function futuresPriceText(odds){
    const value = Number(odds);
    if(!Number.isFinite(value) || value < 1) return '—';
    return state.futuresPriceView === 'implied' ? impliedChance(value) : formatOdds(value);
  }
  function futuresPriceSpan(odds){
    return `<span class="bb-odds" data-futures-price title="Decimal odds: ${formatOdds(Number(odds))}">${futuresPriceText(odds)}</span>`;
  }
  function futuresPriceToggle(){
    if(['fixtures','groups'].includes(state.futureMarketTab)) return '';
    const implied = state.futuresPriceView === 'implied';
    return `<div style="margin:10px 0 14px;">
      <div role="group" aria-label="Futures price display" style="display:flex;gap:6px;">
        <button type="button" class="bb-btn ${implied?'ghost':''}" data-futures-price-view="odds" aria-pressed="${!implied}">Odds</button>
        <button type="button" class="bb-btn ${implied?'':'ghost'}" data-futures-price-view="implied" aria-pressed="${implied}">Implied %</button>
      </div>
      ${implied?'<p style="color:#9a9a9a;font-size:0.85em;margin:6px 0 0;">100 ÷ decimal odds, including the price margin. This is not the model’s raw probability. Bet slips use decimal odds.</p>':''}
    </div>`;
  }

  function futuresStandingRanks(scope){
    if(typeof H2H_DIVISIONS==='undefined')return new Map();
    if(H2H_DIVISIONS[scope])return new Map(computeDivisionStandings(scope).map((r,i)=>[r.team,i+1]));
    const source=DATA.roddy_results||{},teams=Object.values(H2H_DIVISIONS).flat();
    const rounds=Array.from({length:Math.max(0,Number(state.currentRound)-1)},(_,i)=>i)
      .filter(i=>teams.every(t=>Number.isFinite(source[t]?.[i])));
    if(!rounds.length)return new Map();
    const rows=teams.map(team=>({team,total:rounds.reduce((sum,i)=>sum+source[team][i],0)})).sort((a,b)=>b.total-a.total||a.team.localeCompare(b.team));
    return new Map(rows.map((r,i)=>[r.team,rows.findIndex(other=>other.total===r.total)+1]));
  }
  function sortFuturesRows(rows,scope,pickId){
    const ranks=futuresStandingRanks(scope),mode=state.futuresSort||'price';
    const quote=row=>typeof trustedPrices==='undefined'?null:trustedPrices.get(pickId(row.team));
    const price=row=>Number(quote(row)?.odds??row.odds);
    return rows.slice().sort((a,b)=>{
      const blocked=row=>!!row.suspended||quote(row)?.bettable===false;
      if(blocked(a)!==blocked(b))return blocked(a)?1:-1;
      if(mode==='name')return a.team.localeCompare(b.team);
      if(mode==='position')return (ranks.get(a.team)??Infinity)-(ranks.get(b.team)??Infinity)||a.team.localeCompare(b.team);
      return (mode==='price_desc'?-1:1)*(price(a)-price(b))||a.team.localeCompare(b.team);
    });
  }
  function futuresSortControl(scope){
    const positionLabel=['RODDY','FACUP','ECL'].includes(scope)?'Roddy position':'Current table position';
    return `<label style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:8px 0 14px;color:#bdbdbd;">Sort by <select class="bb-select" data-futures-sort style="max-width:100%;"><option value="price" ${(state.futuresSort||'price')==='price'?'selected':''}>Price: shortest first</option><option value="price_desc" ${state.futuresSort==='price_desc'?'selected':''}>Price: longest first</option><option value="name" ${state.futuresSort==='name'?'selected':''}>Team name A–Z</option><option value="position" ${state.futuresSort==='position'?'selected':''}>${positionLabel}</option></select></label>`;
  }
  function divisionPointsBounds(div){
    if(typeof H2H_DIVISIONS==='undefined'||!H2H_DIVISIONS[div])return null;
    const end=div==='ELIZA CUP (D1)'?26:23,schedule=H2H_SCHEDULE[div]||[];
    const rows=computeDivisionStandings(div).map(r=>({...r,remaining:0}));
    const byTeam=new Map(rows.map(r=>[r.team,r]));
    for(let round=1;round<=end;round++)for(const [a,b] of schedule[round-1]||[]){
      if(!byTeam.has(a)||!byTeam.has(b))continue;
      if(!divisionFixtureConfirmed(div,round))return null;
      const complete=round<state.currentRound&&Number.isFinite(fixtureScore(a,b,round))&&Number.isFinite(fixtureScore(b,a,round));
      if(!complete){byTeam.get(a).remaining++;byTeam.get(b).remaining++;}
    }
    return rows.map(r=>({...r,maxPoints:r.points+3*r.remaining}));
  }
  function pointsContention(rows,team,target,negative=false){
    const row=rows.find(r=>r.team===team);if(!row)return null;
    const others=rows.filter(r=>r.team!==team);
    const eliminated=ceiling=>others.filter(r=>r.points>ceiling).length>=target;
    const assured=points=>others.filter(r=>r.maxPoints>=points).length<target;
    const finish=target===1?'first':'in the top '+target;
    const prefix='Based on current league points and the remaining confirmed regular-season fixtures. Score-for tiebreaks are treated conservatively. This is not a simulation probability. ';
    if(eliminated(row.maxPoints))return {label:negative?'Mathematically assured':'Mathematically out',detail:prefix+team+' cannot finish '+finish+', even with every remaining win.'};
    if(assured(row.points))return {label:negative?'Mathematically out':'Mathematically assured',detail:prefix+team+' is guaranteed to finish '+finish+', even if all remaining matches are lost.'};
    if(row.remaining>0&&eliminated(row.maxPoints-2))return {label:'No room to drop points',detail:prefix+team+' must win every remaining match to keep finishing '+finish+' possible. Winning them all does not guarantee that finish.'};
    if(row.remaining>0&&assured(row.points+3))return {label:'Within one win of assurance',detail:prefix+'One further win guarantees '+team+' a finish '+finish+', regardless of other results.'};
    return null;
  }
  function futuresContentionBadge(div,key,team){
    let target,negative=false;
    const n=typeof H2H_DIVISIONS==='undefined'?0:H2H_DIVISIONS[div]?.length;
    if(!n)return '';
    if(key==='win_div_pct')target=1;
    else if(key==='top3_pct'||key==='miss_top3_pct'){target=3;negative=key.startsWith('miss_');}
    else if(['top_half_pct','miss_top_half_pct','bottom_half_pct'].includes(key)){target=Math.floor(n/2);negative=key!=='top_half_pct';}
    else if(key==='bottom3_pct'){target=n-3;negative=true;}
    else if(key==='relegation_pct'){target=n-(div==='ELIZA CUP (D1)'?4:3);negative=true;}
    else if(key==='wooden_spoon_pct'){target=n-1;negative=true;}
    else return '';
    const rows=divisionPointsBounds(div);if(!rows)return '';
    const note=pointsContention(rows,team,target,negative);if(!note)return '';
    return `<button type="button" data-futures-note="${esc(note.detail)}" style="display:block;max-width:100%;margin-top:5px;padding:4px 7px;border:1px solid #786a2b;border-radius:6px;background:#332f1b;color:#ffdd76;font-size:12px;text-align:left;">ⓘ ${esc(note.label)}</button>`;
  }

  function futuresMarketTabs(){
    return '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;">' +
      Object.entries(FUTURES.market_labels).filter(([key]) =>
        (key !== 'promotion_pct' || state.futuresSubTab !== 'ELIZA CUP (D1)') &&
        (key !== 'relegation_pct' || !DIV3_TABS.includes(state.futuresSubTab)) &&
        (key !== 'bottom3_pct' || DIV3_TABS.includes(state.futuresSubTab))
      ).map(([key,label]) =>
        `<div class="bb-tab ${state.futureMarketTab===key?'active':''}" data-marketkey="${key}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">${esc(label)}</div>`
      ).join('') +
      `<div class="bb-tab ${state.futureMarketTab==='leading_at'?'active':''}" data-marketkey="leading_at" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">Leader After Round&hellip;</div>` +
      '</div>';
  }
  function roddyMarketTabs(){
    return '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;">' +
      Object.entries(FUTURES.roddy_labels).map(([key,label]) =>
        `<div class="bb-tab ${state.futureMarketTab===key?'active':''}" data-marketkey="${key}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">${esc(label)}</div>`
      ).join('') +
      `<div class="bb-tab ${state.futureMarketTab==='leading_at'?'active':''}" data-marketkey="leading_at" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">Leader After Round&hellip;</div>` +
      '</div>';
  }

  function leaderRoundComplete(scopeKey, round){
    const source = scopeKey === 'RODDY' ? (DATA.roddy_results || {}) : REAL_RESULTS;
    const teams = scopeKey === 'RODDY' ? Object.keys(DATA.roddy_results || {}) : (H2H_DIVISIONS[scopeKey] || []);
    return teams.length > 0 && teams.every(team => Number.isFinite(source[team]?.[round-1]));
  }

  function renderLeadingAtMarket(scopeKey){
    // scopeKey is a division name, or 'RODDY' for the open-field standings
    const round = state.leadingAtRound;
    const picker = `<div class="bb-card" style="margin-bottom:1rem;display:flex;align-items:center;gap:10px;">
        <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Round</span>
        <select class="bb-select" id="leadingat-round" style="width:170px;">${roundOptions(state.leadingAtRound)}</select>
      </div>
      <p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">Settles on the standings at the END of the selected round, including all matches and scores belonging to that round. It does not mean the start of the round. Split rounds must finish before settlement.</p>`;
    if(leaderRoundComplete(scopeKey,round)){
      return picker + '<div class="bb-card">This round is complete. Leader-after-round betting is closed.</div>';
    }
    if(isRoundBlocked(round)){
      const msg = round < state.currentRound
        ? '\u{1F512} This round has already been played &mdash; betting closed.'
        : '\u{1F512} Betting is closed for this round right now &mdash; hidden until it reopens.';
      return picker + `<div class="bb-card" style="text-align:center;padding:2rem 1rem;color:#9a9a9a;">${msg}</div>`;
    }
    const source = scopeKey === 'RODDY' ? RODDY_LEADING_AT : LEADING_AT[scopeKey];
    const outcomes = source[round] || source[String(round)] || [];
    const tagPrefix = 'LEADAT|' + scopeKey + '|' + round;
    const sorted = sortFuturesRows(outcomes,scopeKey,team=>tagPrefix+'|'+team);
    const list = !outcomes.length ? '<p style="color:#9a9a9a;">No outcomes in this market.</p>' : sorted.map(o => {
      if(o.suspended){
        return `<div class="bb-outcome" style="opacity:0.5;cursor:default;">
          <span>${esc(o.team)}</span><span class="bb-odds" style="color:#9a9a9a;">suspended</span></div>`;
      }
      const selId = tagPrefix + '|' + o.team;
      const selected = state.slip.some(s=>s.id===selId);
      return `<div class="bb-outcome ${selected?'selected':''}" data-pick="${esc(selId)}" data-team="${esc(o.team)}" data-odds="${o.odds}" data-label="${esc(o.team)} leading after Round ${round} (${scopeKey==='RODDY'?'Roddy':scopeKey.replace(' (D1)','')})">
        <span>${esc(o.team)}</span>${futuresPriceSpan(o.odds)}</div>`;
    }).join('');
    return picker + futuresSortControl(scopeKey) + list;
  }

  function defaultCupFuturesMarket(){
    const markets=FUTURES.fa_cup_markets||{};
    if(markets.win_pct?.some(row=>!row.suspended))return 'win_pct';
    return Object.keys(FUTURES.fa_cup_labels||{}).find(key=>markets[key]?.some(row=>!row.suspended))||'fixtures';
  }
  function faCupProgressNote(){
    const count=FUTURES.fa_cup_markets?.win_pct?.length||0;
    const pending=(state.cupFixtures['FA CUP']||[]).filter(f=>Number(f.round)>=state.currentRound)
      .sort((a,b)=>Number(a.round)-Number(b.round))[0];
    const next=pending ? 'Next confirmed fixture: '+(pending.stage||getCupRoundInfo('FA CUP',Number(pending.round))?.stage||'FA Cup')+' in Round '+Number(pending.round)+'.' : 'Next draw or fixture confirmation pending.';
    return count+' remaining entrant'+(count===1?'':'s')+'. '+next+' Completed stage markets are closed.';
  }
  function cupMarketTabs(labelsKey){
    const labels = FUTURES[labelsKey];
    const isEcl = labelsKey === 'ecl_labels';
    return '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">' +
      `<div class="bb-tab ${state.futureMarketTab==='fixtures'?'active':''}" data-marketkey="fixtures" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">Fixtures</div>` +
      (isEcl ? `<div class="bb-tab ${state.futureMarketTab==='groups'?'active':''}" data-marketkey="groups" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">Groups</div>` : '') +
      Object.entries(labels).map(([key,label]) =>
        `<div class="bb-tab ${state.futureMarketTab===key?'active':''}" data-marketkey="${key}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">${esc(label)}</div>`
      ).join('') + '</div>';
  }

  function renderAlignedH2HRow(m,options={}){
    const prices=options.prices||{a:toOdds(m.aWinPct),draw:toOdds(m.drawPct),b:toOdds(m.bWinPct)};
    const suffix='|R'+Number(m.round)+'|'+m.teamA+'|'+m.teamB;
    const team=(name,side)=>`<button type="button" class="bb-h2h-team bb-h2h-team-${side}" data-show-form="${esc(name)}" title="${esc(name)} — view results" aria-label="${esc(name)} — view results">${teamLogo(name,24)}<span class="bb-h2h-name">${esc(name)}</span><span class="bb-h2h-code" aria-hidden="true">${esc(shortTeamName(name))}</span></button>`;
    const outcome=(side,name)=>{
      const id='H2H|res-'+(side==='draw'?'draw':side)+suffix,info=prices[side];
      if(options.closed)return '<span class="bb-h2h-unavailable" aria-disabled="true">Closed</span>';
      if(!info)return '<span class="bb-h2h-unavailable" aria-disabled="true">—<span class="bb-sr-only"> Odds unavailable</span></span>';
      const label='R'+Number(m.round)+': '+(side==='draw'?'Draw':name+' to win');
      if(!collectingTrustedPrices&&isPickBlocked(id))return `<span class="bb-h2h-unavailable" aria-disabled="true">${info.suspended?'Susp.':formatOdds(trustedOdds(id,info.odds))}</span>`;
      const wide=formatOdds(trustedOdds(id,info.odds)).length>5;
      return `<div class="bb-h2h-price-cell${wide?' bb-h2h-price-wide':''}">${priceOnlyButton(id,label,info)}</div>`;
    };
    return `<div class="bb-h2h-header"><div class="bb-h2h-headings" aria-hidden="true"><span>Home</span><span>Home win</span><span>Draw</span><span>Away win</span><span>Away</span></div><div class="bb-h2h-row" role="group" aria-label="Round ${Number(m.round)}: ${esc(m.teamA)} versus ${esc(m.teamB)} — match result">${team(m.teamA,'home')}${outcome('a',m.teamA)}${outcome('draw')}${outcome('b',m.teamB)}${team(m.teamB,'away')}</div></div>`;
  }

  function cupFixtureRoundView(fixtures, currentRound, selectedRound){
    const valid=fixtures.map((fixture,index)=>({fixture,index}))
      .filter(({fixture:f})=>Number.isInteger(Number(f.round))&&Number(f.round)>=1&&Number(f.round)<=26);
    const rounds=[...new Set(valid.map(({fixture:f})=>Number(f.round)))].sort((a,b)=>a-b);
    const selected=Number(selectedRound);
    const round=rounds.includes(selected)?selected:
      rounds.find(r=>r>=Number(currentRound))??rounds.at(-1)??null;
    return {rounds,round,fixtures:valid.filter(({fixture:f})=>Number(f.round)===round)};
  }
  function getCupFixtureMarket(f){
    const round=Number(f.round);
    const key=f.teamA+'|'+f.teamB+'|R'+round;
    if(!openingHubCupMarkets[key])
      openingHubCupMarkets[key]=computeH2HMarket(f.teamA,f.teamB,round);
    return openingHubCupMarkets[key];
  }
  function cupFixtureWinPrices(f){
    const prefix='H2H|',suffix='|R'+Number(f.round)+'|'+f.teamA+'|'+f.teamB;
    const a=trustedPrices.get(prefix+'res-a'+suffix),b=trustedPrices.get(prefix+'res-b'+suffix),draw=trustedPrices.get(prefix+'res-draw'+suffix);
    // Normal browsing needs no new simulation when the price board already has both sides.
    if(Number.isFinite(Number(a?.odds))&&Number(a.odds)>0&&Number.isFinite(Number(b?.odds))&&Number(b.odds)>0)
      return {a:{odds:Number(a.odds),suspended:false},b:{odds:Number(b.odds),suspended:false},draw:Number.isFinite(Number(draw?.odds))&&Number(draw.odds)>0?{odds:Number(draw.odds),suspended:false}:null};
    const market=getCupFixtureMarket(f);
    return {a:toOdds(market.aWinPct),b:toOdds(market.bWinPct),draw:Number.isFinite(market.drawPct)?toOdds(market.drawPct):null};
  }
  function openCupFixture(compKey,index){
    const f=(state.cupFixtures[compKey]||[])[Number(index)];
    if(!f || !Number.isInteger(Number(f.round))) return;
    state.cupFixtureRounds ||= {};
    state.cupFixtureRounds[compKey]=Number(f.round);
    state.cupFixtureMarket=getCupFixtureMarket(f);
    state.cupFixtureMarketStage='GW'+Number(f.round)+' · '+
      (f.stage||getCupRoundInfo(compKey,Number(f.round))?.stage||compKey);
    render();
  }
  function renderCupFixtures(compKey){
    const fixtures=state.cupFixtures[compKey]||[];
    if(state.cupFixtureMarket){
      return `<button class="bb-btn ghost" id="back-to-cup-fixtures" style="margin-bottom:10px;">&larr; Back to fixtures</button>`+
        (state.cupFixtureMarketStage?`<p style="color:#ffdd00;font-weight:600;margin-bottom:6px;">${esc(state.cupFixtureMarketStage)}</p>`:'')+
        renderH2HMarket(state.cupFixtureMarket);
    }
    const view=cupFixtureRoundView(fixtures,state.currentRound,state.cupFixtureRounds?.[compKey]);
    if(view.round===null)return `<div class="bb-card" style="text-align:center;padding:2rem 1rem;color:#9a9a9a;">No fixtures scheduled yet.</div>`;
    const stageFor=round=>fixtures.find(f=>Number(f.round)===round&&f.stage)?.stage||getCupRoundInfo(compKey,round)?.stage||'Cup fixtures';
    const roundTabs=`<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px;" role="group" aria-label="Cup rounds">`+
      view.rounds.map(round=>`<button type="button" class="bb-tab ${round===view.round?'active':''}" data-cup-round="${esc(compKey)}|${round}" aria-pressed="${round===view.round}" style="padding:9px 12px;text-align:left;color:inherit;font:inherit;border:1px solid ${round===view.round?'#4a9166':'#3d3d3d'};border-radius:8px;background:${round===view.round?'#263d32':'transparent'};">
        ${esc(stageFor(round))}<span style="display:block;font-size:13px;opacity:0.75;margin-top:3px;">GW${round}${round<state.currentRound?' · Past round':''}</span>
      </button>`).join('')+'</div>';
    const closed=isRoundBlocked(view.round);
    const heading=`<div style="display:flex;align-items:baseline;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
      <h3 style="margin:0;">${esc(stageFor(view.round))}</h3>
      <span style="color:#9a9a9a;">GW${view.round} · ${view.fixtures.length} match${view.fixtures.length===1?'':'es'}${closed?' · Betting closed':''}</span></div>`;
    const cards=view.fixtures.map(({fixture:f,index},position)=>{
      const prices=closed?null:cupFixtureWinPrices(f);
      return `<div class="bb-card" style="padding:14px;margin-bottom:12px;">
        <div style="color:#9a9a9a;font-size:13px;margin-bottom:9px;">Match ${position+1}</div>
        ${renderAlignedH2HRow({...f,round:view.round},{prices:prices||{},closed})}
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:10px;">
          <span style="color:#9a9a9a;font-size:13px;">${closed?'Past or locked fixture':'Match win odds'}</span>
          <button type="button" class="bb-btn ghost" data-cupfixture="${esc(compKey)}|${index}" style="padding:6px 10px;">Match details</button>
        </div></div>`;
    }).join('');
    return roundTabs+heading+cards;
  }

  const PLAYOFF_DIVS = ['DIVISION 2A','DIVISION 2B',...DIV3_CONFERENCES]
    .filter(d => (H2H_DIVISIONS[d]||[]).length);
  const PLAYOFF_STAGES = ['Finals fixture', 'Qualifying Final', 'Elimination Final', 'Preliminary Final', 'Promotion Final'];

  function playoffSubTabBar(){
    return '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;">' +
      PLAYOFF_DIVS.map(d => `<div class="bb-tab ${state.playoffSubTab===d?'active '+divColorClass(d):''}" data-playoffsubtab="${esc(d)}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">${d.replace('DIVISION ','Div ')}</div>`).join('') +
      '</div>';
  }

  function renderPlayoffsTab(){
    const div = state.playoffSubTab;
    if(state.playoffFixtureMarket){
      return playoffSubTabBar() + `<button class="bb-btn ghost" id="back-to-playoff-fixtures" style="margin-bottom:10px;">&larr; Back to fixtures</button>` +
        (state.playoffFixtureMarketStage ? `<p style="color:#ffdd00;font-weight:600;margin-bottom:6px;">${esc(state.playoffFixtureMarketStage)}</p>` : '') +
        renderH2HMarket(state.playoffFixtureMarket);
    }
    const fixtures = (state.playoffFixtures[div] || []).map((f,i) => ({...f,index:i}))
      .filter(f => f.round === state.currentRound);
    const inPlayoffWindow = isPlayoffRound(div, state.currentRound);
    const windowNote = inPlayoffWindow
      ? `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">Round ${state.currentRound} is a scheduled playoff week for ${esc(div)}.</p>`
      : `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">Round ${state.currentRound} isn't one of ${esc(div)}'s playoff weeks (those are Rounds 24-26).</p>`;
    if(!fixtures.length){
      return playoffSubTabBar() + windowNote + `<div class="bb-card" style="text-align:center;padding:2rem 1rem;color:#9a9a9a;">No fixtures scheduled yet.</div>`;
    }
    return playoffSubTabBar() + windowNote + '<div class="bb-card" style="padding:0;overflow:hidden;">' +
      fixtures.map((f,i) => `<div data-playofffixture="${esc(div)}|${f.index}" style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px;cursor:pointer;${i<fixtures.length-1?'border-bottom:1px solid #3d3d3d;':''}">
        <span>${f.stage ? `<span style="color:#ffdd00;font-weight:600;">${esc(f.stage)}:</span> ` : ''}${esc(f.teamA)} <span style="color:#9a9a9a;">vs</span> ${esc(f.teamB)}</span>
        <span class="bb-btn ghost" style="padding:5px 12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">View market</span>
      </div>`).join('') + '</div>';
  }

  // competition that still has no fixtures entered.
  function adminNeedsAttention(){
    const pendingCount = (state.adminPunters||[]).filter(u => (u.status||'APPROVED')==='PENDING').length;
    if(pendingCount > 0) return true;
    for(const comp of ['FA CUP','ECL']){
      const info = getCupRoundInfo(comp, state.currentRound);
      if(info && !(state.cupFixtures[comp]||[]).length) return true;
    }
    if(!state.roundBettingOpen) return true;
    const hasResolvable = (state.adminBets||[]).some(betHasReviewableResult);
    if(hasResolvable) return true;
    const hasPendingSuggestions = (state.suggestions||[]).some(s => s.status === 'PENDING_REVIEW');
    if(hasPendingSuggestions) return true;
    return false;
  }

  function categoryPauseControl(category, label){
    if(!state.user || !state.user.isAdmin) return '';
    const paused = !!state.pausedCategories[category];
    return `<label style="display:flex;align-items:center;gap:6px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-bottom:8px;" title="Pause this whole market for everyone (admin only)">
      <input type="checkbox" data-pause-category="${esc(category)}" ${paused?'checked':''}/> Pause ${esc(label||'this market')}
    </label>`;
  }

  function cupOutcomesList(marketsKey, marketKey){
    if(!state.roundBettingOpen && state.closeScope === 'all'){
      return `<div class="bb-card" style="text-align:center;padding:2rem 1rem;color:#9a9a9a;">
        \u{1F512} Betting is closed across all markets right now &mdash; hidden until it reopens.
      </div>`;
    }
    const cupTag = marketsKey === 'fa_cup_markets' ? 'FACUP' : 'ECL';
    const category = cupTag+'|'+marketKey;
    const categoryPaused = !!state.pausedCategories[category];
    const outcomes = FUTURES[marketsKey][marketKey];
    if(!outcomes || !outcomes.length) return '<p style="color:#9a9a9a;">No outcomes in this market.</p>';
    const control = categoryPauseControl(category, marketKey);
    // Active odds ascending (favourites first); suspended entries grouped
    // at the end regardless of their underlying odds value, rather than
    // interleaved based on a number that isn't actually shown or usable.
    const sorted = sortFuturesRows(outcomes,cupTag,team=>cupTag+'|'+marketKey+'|'+team);
    const list = sorted.map(o => {
      const selId = cupTag+'|'+marketKey+'|'+o.team;
      if(o.suspended || categoryPaused){
        return `<div class="bb-outcome" style="opacity:0.5;cursor:default;">
          <span>${esc(o.team)}</span><span class="bb-odds" style="color:#9a9a9a;">${categoryPaused && !o.suspended ? 'paused' : 'suspended'}</span></div>`;
      }
      const selected = state.slip.some(s=>s.id===selId);
      return `<div class="bb-outcome ${selected?'selected':''}" data-pick="${esc(selId)}" data-team="${esc(o.team)}" data-odds="${o.odds}" data-label="${esc(o.team)}">
        <span>${esc(o.team)}</span>${futuresPriceSpan(o.odds)}</div>`;
    }).join('');
    return futuresSortControl(cupTag) + control + list;
  }

  function futuresOutcomesList(div, marketKey){
    if(!state.roundBettingOpen && state.closeScope === 'all'){
      return `<div class="bb-card" style="text-align:center;padding:2rem 1rem;color:#9a9a9a;">
        \u{1F512} Betting is closed across all markets right now &mdash; hidden until it reopens.
      </div>`;
    }
    const category = div+'|'+marketKey;
    const categoryPaused = !!state.pausedCategories[category];
    const outcomes = div==='RODDY' ? FUTURES.roddy[marketKey] : FUTURES.divisions[div][marketKey];
    if(!outcomes || !outcomes.length) return '<p style="color:#9a9a9a;">No outcomes in this market.</p>';
    const control = categoryPauseControl(category, marketKey);
    const sorted = sortFuturesRows(outcomes,div,team=>'FUT|'+div+'|'+marketKey+'|'+team);
    const list = sorted.map(o => {
      const selId = 'FUT|'+div+'|'+marketKey+'|'+o.team;
      if(o.suspended || categoryPaused){
        return `<div class="bb-outcome" style="opacity:0.5;cursor:default;">
          <span style="display:flex;align-items:center;gap:8px;">${teamLogo(o.team,20)}<span>${esc(o.team)}${futuresContentionBadge(div,marketKey,o.team)}</span></span>
          <span class="bb-odds" style="color:#9a9a9a;">${categoryPaused && !o.suspended ? 'paused' : 'suspended'}</span></div>`;
      }
      const selected = state.slip.some(s=>s.id===selId);
      return `<div class="bb-outcome ${selected?'selected':''}" data-pick="${esc(selId)}" data-team="${esc(o.team)}" data-odds="${o.odds}" data-label="${esc(o.team)}">
        <span style="display:flex;align-items:center;gap:8px;">${teamLogo(o.team,20)}<span>${esc(o.team)}${futuresContentionBadge(div,marketKey,o.team)}</span></span>
        ${futuresPriceSpan(o.odds)}</div>`;
    }).join('');
    const explanation = marketKey.includes('miss_top')
      ? '<p style="color:#9a9a9a;">Miss top X means finishing X+1 or lower in the official final ranking. Miss top half means finishing outside the top half.</p>'
      : '';
    return futuresSortControl(div) + explanation + control + list;
  }

  const matchupContextCache = new Map();
  function matchupCompetitionInputs(){
    const registry=DATA.admin_teams||[],byId=new Map(registry.map(t=>[String(t.id).padStart(3,'0'),t.name]));
    const canonical=name=>name==null?'':byId.get(String(name).padStart(3,'0'))||resolveTeamName(name);
    const validNames=new Set(Object.values(H2H_DIVISIONS).flat());
    const normalise=(comp,list)=>list.filter(f=>f&&typeof f==='object').map(f=>{
      const stage=f.stage||getCupRoundInfo(comp,Number(f.round))?.stage||'';
      return {round:Number(f.round),teams:[canonical(f.teamA_id??f.teamA),canonical(f.teamB_id??f.teamB)],stage,winner:f.winner?canonical(f.winner):null,
        group:comp==='ECL'&&/matchday|group/i.test(stage),knockout:comp==='FA CUP'||/quarter|semi|^final$/i.test(stage.trim()),final:/^final$/i.test(stage.trim())};
    }).filter(f=>Number.isInteger(f.round)&&f.round>=1&&f.round<=26&&f.teams.every(t=>validNames.has(t))&&f.teams[0]!==f.teams[1]);
    const official=DATA.official_fa_cup_draw?.season===ROSTER_RULES.season?DATA.official_fa_cup_draw:{};
    const fa=[];
    const addStage=(pairs,round,stage,winners,confirmed)=>{
      for(const [i,pair]of (pairs||[]).entries())if(Array.isArray(pair)&&pair.length===2)fa.push({round,teamA:pair[0],teamB:pair[1],stage,winner:confirmed?winners?.[i]:null});
    };
    addStage(official.preliminary,official.preliminary_round,'Preliminary Round',official.preliminary_winners,official.preliminary_results_final);
    if(official.r64_draw_confirmed)addStage(official.r64_matches,official.round_of_64_round,'Round Of 64',official.r64_winners,official.r64_results_final);
    if(official.r32_draw_confirmed)addStage(official.r32_matches,official.round_of_32_round,'Round Of 32',official.r32_winners,Array.isArray(official.r32_winners));
    for(const replay of official.r32_replays||[])fa.push({...replay,stage:'Round Of 32 replay'});
    if(official.r16_draw_confirmed&&official.round_of_16_round)addStage(official.r16_matches,official.round_of_16_round,'Round Of 16',official.r16_winners,Array.isArray(official.r16_winners));
    const initialNames=[...(official.preliminary||[]).flat(),...(official.r64_draw_confirmed?official.r64_matches||[]:[]).flat()].map(canonical);
    const deduplicate=list=>{
      const result=new Map();for(const f of list){const key=f.round+'|'+[...f.teams].sort().join('|'),old=result.get(key);result.set(key,{...f,winner:old?.winner||f.winner});}return [...result.values()];
    };
    const ecl=ROSTER_RULES.ecl_rules||{},groups=Object.fromEntries(Object.entries(state.eclGroups||{}).filter(([,teams])=>Array.isArray(teams)).map(([g,teams])=>[g,teams.filter(Boolean).map(canonical)]));
    const faEntrants=[...new Set(initialNames)],eclEntrants=(ecl.field_team_ids||[]).map(canonical);
    const eclFieldComplete=eclEntrants.length===12&&new Set(eclEntrants).size===12&&eclEntrants.every(t=>validNames.has(t));
    return {
      'FA Cup':{kind:'FA CUP',entrants:faEntrants,entrantsComplete:official.r64_draw_confirmed===true&&official.r64_matches?.length===32&&faEntrants.length===64+(official.preliminary||[]).length&&faEntrants.every(t=>validNames.has(t)),
        fixtures:deduplicate([...normalise('FA CUP',fa),...normalise('FA CUP',state.cupFixtures?.['FA CUP']||[])])},
      ECL:{kind:'ECL',entrants:eclFieldComplete?eclEntrants:[],entrantsComplete:eclFieldComplete,
        fixtures:deduplicate(normalise('ECL',state.cupFixtures?.ECL||[])),groups,groupEndRound:Math.max(...(ecl.group_matchdays||[13]))}
    };
  }
  function matchupContext(m){
    if(typeof BilbbetMatchupNotes==='undefined'||collectingTrustedPrices)return null;
    const a=resolveTeamName(m.teamA),b=resolveTeamName(m.teamB);
    const throughRound=Math.max(0,Math.min(Number(m.round)-1,state.currentRound-1));
    const key=JSON.stringify([a,b,m.round,throughRound,Math.floor(Date.now()/60000),DATA.roddy_results,REAL_RESULTS,DATA.h2h_record,H2H_SCHEDULE,ROSTER_RULES,DATA.official_fa_cup_draw,state.cupFixtures,state.cupCalendarOverrides,state.eclGroups]);
    if(matchupContextCache.has(key))return matchupContextCache.get(key);
    const source=formScoreTable(REAL_RESULTS,DATA.roddy_results); // H2H context ignores chips
    const completedRounds={},rules={};
    for(const [div,teams]of Object.entries(H2H_DIVISIONS)){
      completedRounds[div]=Array.from({length:throughRound},(_,i)=>i+1).filter(r=>ROUND_DATES[r]&&Date.now()>=sydneyKickoffUTC(ROUND_DATES[r])&&teams.every(t=>Number.isFinite(source[t]?.[r-1])));
      const promotion=ROSTER_RULES.promotion_rules_confirmed?ROSTER_RULES.promotion_rules?.[div]:null;
      // Regular-season endpoints match the confirmed official rotation, not
      // the last date for which somebody happened to upload scores.
      const isD1=div==='ELIZA CUP (D1)',isLower=div.startsWith('DIVISION 2')||div.startsWith('DIVISION 3');
      const ecl=ROSTER_RULES.matchup_ecl_qualification?.[div];
      rules[div]={confirmed:isD1||isLower,firstRound:isD1?1:2,lastRound:isD1?26:23,
        automaticPlaces:promotion?.automatic_places,finalsPlaces:promotion?.finals_qualifiers,
        relegationPlaces:isD1?4:div.startsWith('DIVISION 2')?3:0,
        eclConfirmed:ecl?.confirmed===true&&ecl.season===ROSTER_RULES.season,eclPlaces:ecl?.places};
    }
    const result=BilbbetMatchupNotes.analyse({a,b,round:Number(m.round),throughRound,
      resultRounds:Array.from({length:throughRound},(_,i)=>i+1).filter(r=>ROUND_DATES[r]&&Date.now()>=sydneyKickoffUTC(ROUND_DATES[r])),
      record:getH2HRecord(a,b)?.rec,seasonStart:Number(String(ROSTER_RULES.season||'').slice(0,4)),
      reportingRules:ROSTER_RULES.matchup_reporting,competitions:matchupCompetitionInputs(),
      divisions:H2H_DIVISIONS,schedules:H2H_SCHEDULE,scores:source,leagueScores:REAL_RESULTS,
      confirmedRounds:ROSTER_RULES.confirmed_division_fixture_rounds,completedRounds,rules});
    if(matchupContextCache.size>=40)matchupContextCache.clear();matchupContextCache.set(key,result);return result;
  }
  function renderMatchupNotes(m,details=false){
    const context=matchupContext(m);if(!context)return '';
    const notes=context.notes.map(note=>`<div style="margin:6px 0;padding:8px 10px;background:${note.priority===0?'#30301b':'#20262d'};border-left:3px solid ${note.priority===0?'#ffdd00':'#6f879c'};font-size:16px;line-height:1.45;">${note.priority===0?'<strong>Guaranteed outcome</strong><br>':''}${esc(note.text)}</div>`).join('');
    if(!details){
      const [a,b]=context.profiles,positions=a?.played&&b?.played?`<div style="color:#aaa;font-size:14px;">Table: ${a.rank} vs ${b.rank}${a.roddyRank&&b.roddyRank?` · Roddy: ${a.roddyRank} vs ${b.roddyRank}`:''}</div>`:'';
      return positions||notes?`<div aria-label="Matchup context">${positions}${notes}</div>`:'';
    }
    const profiles=context.profiles.filter(p=>p.recent.length||p.results.length).map(p=>{
      const n=p.recent.length,margin=p.medianMargin==null?'':`${p.medianMargin>=0?'+':''}${p.medianMargin.toFixed(1)}`;
      return `<div style="flex:1 1 220px;min-width:0;padding:10px;background:#20262d;border-radius:6px;overflow-wrap:anywhere;">
        <strong>${esc(p.team)}</strong>
        ${p.results.length?`<div style="margin-top:5px;">Last ${p.results.length} league results: <strong>${p.results.map(r=>`${esc(r.result)} vs ${compactTeamLabel(r.opponent)}`).join(' · ')}</strong> <span style="color:#aaa;">(oldest first)</span></div>`:''}
        ${n?`<div style="margin-top:5px;">Last ${n} completed scores: ${p.recent.map(r=>r.score).join(' · ')}</div><div>Recent average ${p.average.toFixed(1)} · season average ${p.seasonAverage.toFixed(1)}</div><div>Division median beaten: ${p.aboveMedian}/${n}${p.equalMedian?` · level: ${p.equalMedian}`:''} · average margin ${margin}</div>`:''}
        ${p.played?`<div>League position ${p.rank} · ${p.points} points</div>`:''}
        ${p.roddyRank?`<div>Roddy ${p.roddyRank}/${p.roddySize} · ${p.roddyPoints} points · ${p.roddyGap} behind first</div>`:''}
        ${p.roddyHunt?`<div style="color:#ffdd00;margin-top:5px;">${esc(p.roddyHunt.text)}</div>`:''}
        ${(p.races||[]).map(r=>`<div style="margin-top:5px;">${esc(r.text)}</div>`).join('')}
        ${Object.entries(p.competitions||{}).map(([name,info])=>`<div style="margin-top:5px;">${esc(name)}: ${esc(info.status)}${info.fixtures.map(f=>` · this GW vs ${esc(f.opponent)}${f.stage?' ('+esc(f.stage)+')':''}`).join('')}</div>`).join('')}
      </div>`;
    }).join('');
    if(!profiles&&!notes)return '';
    const raceRules=context.profiles.some(p=>p.roddyHunt||p.races?.length)?`<details style="font-size:14px;color:#aaa;margin-top:8px;"><summary>How the GW16+ race indicators work</summary><p>Indicative race context is separate from guaranteed outcomes. Roddy title hunt: within ${context.policy.roddyGap} points per remaining round of first, with a recent average within ${context.policy.roddyForm} points of the leader. League title gap: up to ${context.policy.titleGap} points; other table cutoffs: up to ${context.policy.cutoffGap} points, subject to remaining fixtures. Cup fixtures are factual context; no distraction penalty is assumed.</p></details>`:'';
    return `<section aria-label="Matchup context" style="margin:12px 0;"><h4 style="margin:0 0 8px;">Matchup context</h4>${notes}<div style="display:flex;flex-wrap:wrap;gap:8px;">${profiles}</div>${raceRules}</section>`;
  }
  function renderH2HMarket(m){
    const winOdds = { a: toOdds(m.aWinPct), b: toOdds(m.bWinPct), draw: toOdds(m.drawPct) };
    const hcapOdds = { a: toOdds(m.aCoversPct), b: toOdds(m.bCoversPct) };
    const roundTag = 'R' + m.round;
    function row(id, label, pct, oddsInfo){
      if(oddsInfo.suspended){
        return `<div class="bb-outcome" style="opacity:0.5;cursor:default;">
          <span>${esc(label)} <span style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">(${pct.toFixed(1)}%)</span></span>
          <span class="bb-odds" style="color:#9a9a9a;">suspended</span></div>`;
      }
      const odds = oddsInfo.odds;
      const selected = state.slip.some(s=>s.id===id);
      return `<div class="bb-outcome ${selected?'selected':''}" data-pick="${id}" data-label="${esc(label)}" data-odds="${odds}">
        <span>${esc(label)} <span style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">(${pct.toFixed(1)}%)</span></span>
        <span class="bb-odds">${formatOdds(odds)}</span></div>`;
    }
    return `<div class="bb-card" style="margin-bottom:1rem;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <span class="bb-pill" style="background:#4a3a10;color:#ffdd00;">Round ${m.round}</span>
      </div>
      ${renderAlignedH2HRow(m,{prices:winOdds})}
      <div class="bb-h2h-support"><p style="color:#9a9a9a;font-size:14px;">Model chances: ${esc(m.teamA)} ${m.aWinPct.toFixed(1)}% · Draw ${m.drawPct.toFixed(1)}% · ${esc(m.teamB)} ${m.bWinPct.toFixed(1)}%.</p>${renderMatchupNotes(m,true)}</div>
      <div style="display:flex;justify-content:space-between;margin-bottom:12px;">
        <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">${esc(m.teamA)} viable range</div><div style="font-size:clamp(23px, calc(23px + 0.4vw), 26px);font-weight:600;">${m.aRange[0]}&ndash;${m.aRange[1]}</div></div>
        <div style="text-align:right;"><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">${esc(m.teamB)} viable range</div><div style="font-size:clamp(23px, calc(23px + 0.4vw), 26px);font-weight:600;">${m.bRange[0]}&ndash;${m.bRange[1]}</div></div>
      </div>
      ${(() => {
        const found = getH2HRecord(m.teamA, m.teamB);
        if(!found) return `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:12px;">No previous meeting recorded for these teams.</p>`;
        const r = found.rec;
        const aWins = found.flipped ? r.aLosses : r.aWins;
        const aLosses = found.flipped ? r.aWins : r.aLosses;
        return `<div style="background:#1b1b1b;border:1px solid #3d3d3d;border-radius:8px;padding:10px 12px;margin-bottom:12px;">
          <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-bottom:2px;">All-time head-to-head &mdash; played ${r.played}</div>
          <div style="font-size:clamp(19px, calc(19px + 0.4vw), 22px);">${esc(m.teamA)} <strong>${aWins}</strong> &ndash; <strong>${r.draws}D</strong> &ndash; <strong>${aLosses}</strong> ${esc(m.teamB)}</div>
          <div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#8a8a8a;margin-top:4px;">Most recent meeting: ${esc(r.lastMatch)}</div>
          ${m.edge && m.edge.applied ? `<div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#ffdd00;margin-top:6px;">\u26A1 ${esc(m.edge.favored)} carries a${m.edge.decay<1?' reduced':' slight'} edge here from a considerably lopsided head-to-head record (${m.edge.winMargin>0?aWins:aLosses}W-${m.edge.winMargin>0?aLosses:aWins}L across ${r.played} meetings)${m.edge.decay<1?`, weighted down since the last meeting was a while ago`:''}.</div>` : ''}
        </div>`;
      })()}
      <h4 style="margin:14px 0 8px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);color:#9a9a9a;">Handicap${helpTip('handicap', 'A virtual head start or deficit applied to level the odds \u2014 pick a team to "cover the line," meaning win by more than (or lose by less than) the handicap.')}</h4>
      ${row('H2H|hcap-a-'+(m.line>=0?'fav':'dog')+'|'+roundTag+'|'+m.teamA+'|'+m.teamB, 'R'+m.round+': '+m.teamA+' '+(m.line>=0?'-':'+')+Math.abs(m.line).toFixed(1), m.aCoversPct, hcapOdds.a)}
      ${row('H2H|hcap-b-'+(m.line>=0?'dog':'fav')+'|'+roundTag+'|'+m.teamA+'|'+m.teamB, 'R'+m.round+': '+m.teamB+' '+(m.line>=0?'+':'-')+Math.abs(m.line).toFixed(1), m.bCoversPct, hcapOdds.b)}
    </div>`;
  }

  function roundOptions(selected){
    let html = '';
    for(let r=1;r<=26;r++){
      const isPast = r < state.currentRound;
      html += `<option value="${r}" ${r===selected?'selected':''} ${isPast?'disabled':''}>Round ${r}${isPast?' (played)':''}</option>`;
    }
    return html;
  }

  const H2H_SUBTABS = [...FUTURE_DIVS, 'FA CUP', 'ECL', 'PLAYOFFS', 'CUSTOM MATCHUP'];

  function subTabLogo(t){
    const cls = divColorClass(t);
    if(!cls) return '';
    const kind = FUTURE_DIVS.includes(t) ? 'division' : 'competition';
    return logoBadge(kind, t, 16) + ' ';
  }
  // Deliberately two separate rows -- not just flex-wrap letting items
  // spill onto a second line however screen width happens to allow, but a
  // fixed, consistent split: division competitions always together on
  // their own row, side competitions (Roddy, FA Cup, ECL, Playoffs,
  // Custom matchup) always together on theirs, regardless of viewport.
  function twoRowTabBar(row1Items, row2Items, renderItem){
    const row = (items, isLast) => items.length
      ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:${isLast?'14px':'8px'};">${items.map(renderItem).join('')}</div>`
      : '';
    return row(row1Items, !row2Items.length) + row(row2Items, true);
  }

  function h2hCsvCell(value, label=false){
    let text=String(value ?? '');
    if(label && /^[=+@\-\t\r]/.test(text))text="'"+text;
    return '"'+text.replace(/"/g,'""')+'"';
  }
  function h2hCsvTimestamp(date=new Date()){
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-AU',{
      timeZone:'Australia/Sydney',year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'short'
    }).formatToParts(date).filter(p=>p.type!=='literal').map(p=>[p.type,p.value]));
    const zone=parts.timeZoneName;
    return {
      label:parts.year+'-'+parts.month+'-'+parts.day+' '+parts.hour+':'+parts.minute+':'+parts.second+' '+zone+' (Australia/Sydney)',
      filename:parts.year+parts.month+parts.day+'-'+parts.hour+parts.minute+parts.second+'-'+zone.replace(/[^A-Za-z0-9+-]/g,'')
    };
  }
  function h2hCsvOdds(value){
    const price=Number(value);
    return Math.abs(price-Math.round(price*100)/100)>1e-10 ? String(price) : price.toFixed(2);
  }
  function publishedH2HCsvPair(a,b,round,quotes){
    const get=(side,reverseSide)=>quotes.get('H2H|'+side+'|R'+round+'|'+a+'|'+b) ||
      quotes.get('H2H|'+reverseSide+'|R'+round+'|'+b+'|'+a);
    const qa=get('res-a','res-b'),qb=get('res-b','res-a'),qd=get('res-draw','res-draw');
    if([qa,qb,qd].some(q=>q?.bettable===false))return {a:'UNAVAILABLE',b:'UNAVAILABLE',source:'unavailable'};
    if(!qa || !qb || !qd)return null;
    const ordinary=q=>Number(q.baseOdds || Math.min(...(q.prices || [q.odds]).map(Number)));
    const prices=[qa,qb,qd].map(ordinary);
    if(prices.some(v=>!Number.isFinite(v)||v<1) || prices.reduce((sum,v)=>sum+1/v,0)<1)
      return {a:'UNAVAILABLE',b:'UNAVAILABLE',source:'unavailable'};
    return {a:h2hCsvOdds(prices[0]),b:h2hCsvOdds(prices[1]),source:'published'};
  }
  async function buildH2HMatrixCsv(teams,round,quotes,onProgress=()=>{},cancelled=()=>false,snapshot=h2hCsvTimestamp(),labels=teams){
    if(labels.length!==teams.length||new Set(labels).size!==labels.length)throw new Error('Matrix labels must be unique and match the teams.');
    const cells=teams.map(()=>teams.map(()=>''));
    const total=teams.length*(teams.length-1)/2;
    const counts={published:0,model:0,unavailable:0};let done=0;
    for(let i=0;i<teams.length;i++)for(let j=i+1;j<teams.length;j++){
      if(cancelled())throw new Error('Export cancelled');
      let pair=publishedH2HCsvPair(teams[i],teams[j],round,quotes);
      if(!pair){
        const market=computeH2HMarket(teams[i],teams[j],round);
        const a=toOdds(market.aWinPct),b=toOdds(market.bWinPct);
        pair={a:a.suspended?'SUSPENDED':h2hCsvOdds(a.odds),b:b.suspended?'SUSPENDED':h2hCsvOdds(b.odds),source:'model'};
      }
      cells[i][j]=pair.a;cells[j][i]=pair.b;counts[pair.source]++;done++;
      if(done%8===0 || done===total){onProgress(done,total);await new Promise(resolve=>setTimeout(resolve,0));}
    }
    if(cancelled())throw new Error('Export cancelled');
    const header=[h2hCsvCell('Home / Away — Round '+round+' ordinary win odds — Snapshot: '+snapshot.label,true),...labels.map(t=>h2hCsvCell(t,true))];
    const lines=[header.join(','),...teams.map((team,i)=>[h2hCsvCell(labels[i],true),...cells[i].map(v=>h2hCsvCell(v))].join(','))];
    return {csv:'\uFEFF'+lines.join('\r\n')+'\r\n',counts,teams:teams.length,snapshot};
  }
  function exportH2HAbbreviationKey(){
    const rows=clubAbbreviations()?.key()||[];
    const csv='\uFEFF'+[['Abbreviation','Team'],...rows.map(r=>[r.abbreviation,r.team])].map(row=>row.map(v=>h2hCsvCell(v,true)).join(',')).join('\r\n')+'\r\n';
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8;'})),link=document.createElement('a');
    link.href=url;link.download='bilbbet-club-abbreviations.csv';document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
  async function exportCustomH2HCsv(){
    if(state.h2hCsvJob)return;
    const round=Number(state.h2hRound);
    const teams=[...new Set(Object.entries(H2H_DIVISIONS).filter(([div])=>availableDivision(div)).flatMap(([,list])=>list))].filter(t=>t!==AVERAGE_TEAM).sort((a,b)=>a.localeCompare(b));
    const quotes=new Map(trustedPrices);
    const snapshot=h2hCsvTimestamp();
    const job={round,done:0,total:teams.length*(teams.length-1)/2,cancelled:false};
    state.h2hCsvJob=job;state.h2hCsvMessage='';render();
    try{
      const result=await buildH2HMatrixCsv(teams,round,quotes,(done,total)=>{
        job.done=done;job.total=total;
        const progress=document.getElementById('h2h-csv-progress');
        if(progress)progress.textContent='Preparing Round '+round+': '+done+' / '+total+' matchups';
      },()=>job.cancelled,snapshot,teams.map(shortTeamName));
      const blob=new Blob([result.csv],{type:'text/csv;charset=utf-8;'});
      const url=URL.createObjectURL(blob),link=document.createElement('a');
      link.href=url;link.download='bilbbet-h2h-win-odds-R'+round+'-'+result.snapshot.filename+'.csv';document.body.appendChild(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
      state.h2hCsvMessage='Snapshot: '+result.snapshot.label+'. Download prepared: '+result.teams+' teams; '+result.counts.published+' published pairs, '+result.counts.model+' model-preview pairs, '+result.counts.unavailable+' unavailable pairs.';
    }catch(e){state.h2hCsvMessage=e.message==='Export cancelled'?'Export cancelled.':'CSV export failed: '+e.message;}
    finally{state.h2hCsvJob=null;render();}
  }

  function h2hSubTabBar(){
    const renderItem = t => `<div class="bb-tab ${state.h2hSubTab===t?'active':''}" data-h2hsubtab="${esc(t)}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;display:flex;align-items:center;gap:4px;">${subTabLogo(t)}${t==='CUSTOM MATCHUP'?'Custom matchup':(t==='PLAYOFFS'?'Playoffs':t.replace(' (D1)',''))}</div>`;
    return `<a class="bb-btn ghost" href="fixtures.html?round=${Number(state.h2hRound)}" target="_blank" rel="noopener" style="display:inline-block;margin-bottom:12px;">Share round fixtures &amp; odds ↗</a>` +
      twoRowTabBar(FUTURE_DIVS.filter(availableDivision), partialRelease() ? [] : ['FA CUP', 'ECL', 'PLAYOFFS', 'CUSTOM MATCHUP'], renderItem);
  }
  const FUTURES_SUBTABS = [...FUTURE_DIVS, 'RODDY', 'FA CUP', 'ECL'];
  function futuresSubTabBar(){
    const renderItem = t => `<div class="bb-tab ${state.futuresSubTab===t?'active '+divColorClass(t):''}" data-futuressubtab="${esc(t)}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;display:flex;align-items:center;gap:4px;">${subTabLogo(t)}${t==='RODDY'?'The Roddy':t.replace(' (D1)','')}</div>`;
    return twoRowTabBar(ROSTER_RULES.competition_futures_ready ? FUTURE_DIVS : FUTURE_DIVS.filter(availableDivision), partialRelease() && !ROSTER_RULES.competition_futures_ready ? [] : ['RODDY', 'FA CUP', 'ECL'], renderItem);
  }

  const fixtureMarketCache = {};
  function getFixtureMarkets(div, round, forTipping){
    const key = div + '|' + round + (forTipping ? '|tipping' : '');
    if(!fixtureMarketCache[key]){
      // An imported Round 1 Eliza Cup fixture list (admin panel) takes
      // precedence over the projected schedule for that specific slot.
      const useOverride = !forTipping && round === 1 && div.indexOf('ELIZA') !== -1 &&
        state.r1FixtureOverride && state.r1FixtureOverride.length;
      const pairs = divisionFixtureConfirmed(div,round)
        ? (H2H_SCHEDULE[div]?.[Number(round)-1] || [])
        : useOverride
        ? state.r1FixtureOverride.map(f => [f.teamA, f.teamB])
        : (!forTipping && round === 1 && div === 'ELIZA CUP (D1)' ? [] : getTippableFixtures(div, round));
      fixtureMarketCache[key] = pairs.map(([a,b]) => {
        // 'MR MEDIAN' isn't a real team -- has no coefficient/strength data
        // for the real simulation to run against, so this is a plain,
        // symmetric 50/50 market instead (still passes through the same
        // toOdds conversion and margin as every other market, so the
        // displayed price looks and behaves consistently with everything
        // else, just reflecting a genuinely even proposition).
        if(b.startsWith('MR MEDIAN ')) return { teamA: a, teamB: b, aWinPct: 50, bWinPct: 50 };
        return computeH2HMarket(a, b, round);
      });
    }
    return fixtureMarketCache[key];
  }

  function quickOddsButton(pickId, label, teamLabel, oddsInfo){
    if(oddsInfo.suspended){
      return `<span class="bb-btn ghost" style="padding:6px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);opacity:0.5;cursor:default;display:inline-flex;align-items:center;gap:6px;">${teamLogo(teamLabel,16)}${esc(teamLabel)} susp.</span>`;
    }
    const selected = state.slip.some(s=>s.id===pickId);
    return `<button class="bb-btn ${selected?'':'ghost'}" data-pick="${esc(pickId)}" data-label="${esc(label)}" data-odds="${oddsInfo.odds}" style="padding:6px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);display:inline-flex;align-items:center;gap:6px;">${teamLogo(teamLabel,16)}${esc(teamLabel)} ${formatOdds(oddsInfo.odds)}</button>`;
  }
  // Same pick/click mechanics as quickOddsButton, just without the repeated
  // team logo+name -- for layouts where the team is already shown once,
  // separately, and only the price itself needs to sit in its own box.
  function priceOnlyButton(pickId, label, oddsInfo){
    if(!collectingTrustedPrices){
      const published=trustedPrices.get(pickId);
      if(published?.bettable===false) return '<span class="bb-btn ghost" aria-disabled="true">Pricing review</span>';
      if(published) oddsInfo={...oddsInfo,odds:Number(published.odds)};
    }
    if(oddsInfo.suspended){
      return `<span class="bb-btn ghost" style="padding:8px 14px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);opacity:0.5;cursor:default;width:100%;text-align:center;">susp.</span>`;
    }
    if(EMBED_MODE||(!collectingTrustedPrices&&adminParticipationBlocked())) return `<span class="bb-btn ghost" style="display:block;padding:8px 14px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);font-weight:700;width:100%;box-sizing:border-box;text-align:center;cursor:default;">${formatOdds(oddsInfo.odds)}</span>`;
    const selected = state.slip.some(s=>s.id===pickId);
    return `<button class="bb-btn ${selected?'':'ghost'}" data-pick="${esc(pickId)}" data-label="${esc(label)}" data-odds="${oddsInfo.odds}" style="padding:8px 14px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);font-weight:700;width:100%;text-align:center;">${formatOdds(oddsInfo.odds)}</button>`;
  }

  // Unifies league-division fixtures (a fixed, pre-computed schedule) and
  // cup fixtures (admin-set per round, stored with their own round number
  // rather than schedule-indexed) into the same [teamA, teamB] shape, so
  // every other tipping function can treat both sources identically.
  // Mr Median: a for-fun, week-1-only tipping alternative while Eliza's
  // draw is provisional and Div 2/3 have no regular division fixtures. Instead
  // of picking a head-to-head winner, a punter picks whether each team's
  // own score beats the combined tier's (both conferences together)
  // median score that week. Each tier gets its own synthetic opponent
  // and score, so completing one tier cannot settle another tier's tips.
  // Once that score is available, every existing scoring function
  // (checkPerfectSection, computeTippingTotals, resolution, etc.) treats
  // it exactly like a real opponent, with zero changes needed anywhere
  // else in the scoring pipeline.
  const MR_MEDIAN_TIERS = { ELIZA: ['ELIZA CUP (D1)'], DIV2: ['DIVISION 2A','DIVISION 2B'], DIV3: DIV3_CONFERENCES };
  function mrMedianTier(div){
    if(div === 'ELIZA CUP (D1)') return 'ELIZA';
    return div === 'DIVISION 2A' || div === 'DIVISION 2B' ? 'DIV2' : 'DIV3';
  }
  function mrMedianTeamCount(tier){
    return MR_MEDIAN_TIERS[tier].reduce((count, div) => count + (H2H_DIVISIONS[div] || []).length, 0);
  }
  function mrMedianPickCap(tier){ return Math.floor(mrMedianTeamCount(tier) / 2); }
  function mrMedianOpponent(div){ return 'MR MEDIAN ' + mrMedianTier(div); }
  function mrMedianRewardTarget(div, round){
    const tier = mrMedianTier(div);
    const opponent = mrMedianOpponent(div);
    const median = REAL_RESULTS[opponent]?.[round-1];
    if(median == null) return null;
    const teams = MR_MEDIAN_TIERS[tier].flatMap(d => H2H_DIVISIONS[d] || []);
    const scores = teams.map(team => REAL_RESULTS[team]?.[round-1]);
    if(scores.some(score => score == null)) return null;
    // Equal-to-median results cannot be tipped as wins; ties can leave
    // fewer winners than half the field, so keep the reward achievable.
    return scores.filter(score => score > median).length || null;
  }
  function isMrMedianWeek(div, round){
    return round === 1 && Object.values(MR_MEDIAN_TIERS).some(divs => divs.includes(div));
  }
  // Only computes (and only overwrites REAL_RESULTS) once every team in
  // the combined tier actually has a score in for that round -- an
  // incomplete median would be actively misleading, not just premature.
  function ensureMrMedianScore(div, round){
    const tierKey = mrMedianTier(div);
    const divs = MR_MEDIAN_TIERS[tierKey];
    const teams = divs.flatMap(d => H2H_DIVISIONS[d] || []);
    const scores = teams.map(t => REAL_RESULTS[t] && REAL_RESULTS[t][round-1]).filter(s => s != null);
    const opponent = mrMedianOpponent(div);
    if(scores.length < teams.length){
      if(REAL_RESULTS[opponent]) REAL_RESULTS[opponent][round-1] = null;
      return; // not everyone's score is in yet
    }
    scores.sort((a,b) => a-b);
    const mid = Math.floor(scores.length / 2);
    const median = scores.length % 2 === 0 ? (scores[mid-1] + scores[mid]) / 2 : scores[mid];
    if(!REAL_RESULTS[opponent]) REAL_RESULTS[opponent] = new Array(26).fill(null);
    REAL_RESULTS[opponent][round-1] = median;
  }

  function getTippableFixtures(key, round){
    if(partialRelease() && !availableDivision(key)) return [];
    if(key === 'FA CUP' || key === 'ECL'){
      return (state.cupFixtures[key] || []).filter(f => f.round === round).map(f => [f.teamA, f.teamB]);
    }
    if(isMrMedianWeek(key, round)){
      ensureMrMedianScore(key, round); // computes and injects the tier's median score into REAL_RESULTS, if not already done and all scores are in
      return (H2H_DIVISIONS[key] || []).map(team => [team, mrMedianOpponent(key)]);
    }
    if(hasNoFixtures(key, round)) return [];
    // Do not attach index-based tips to an unconfirmed matchup.
    if(FIXTURES_ARE_PLACEHOLDER && round > 1 && !divisionFixtureConfirmed(key,round)) return [];
    return (H2H_SCHEDULE[key] && H2H_SCHEDULE[key][round-1]) || [];
  }

  // Sub-tab groupings for the Tipping page -- lets a punter focus on one
  // competition at a time instead of scrolling one long page of everything.
  // Pre-season predictions: a one-time, season-long prediction set that
  // locks before Round 1 kicks off (tied to isRoundBlocked(1) -- the same
  // moment Round 1's own betting locks), scored separately from the
  // weekly tipping leaderboard entirely. Promotion picks resume once the
  // conference finals and automatic promotion allocation are confirmed.
  const PRESEASON_SLOTS = [
    { key: 'winner|ELIZA CUP (D1)', label: 'Eliza Cup winner', divs: ['ELIZA CUP (D1)'], marketKey: 'win_div_pct', count: 1 },
    { key: 'winner|DIVISION 2A', label: 'Division 2A winner', divs: ['DIVISION 2A'], marketKey: 'win_div_pct', count: 1 },
    { key: 'winner|DIVISION 2B', label: 'Division 2B winner', divs: ['DIVISION 2B'], marketKey: 'win_div_pct', count: 1 },
    ...DIV3_CONFERENCES.map(d => ({ key: 'winner|'+d, label: d.replace('DIVISION','Division')+' winner', divs: [d], marketKey: 'win_div_pct', count: 1 })),
    { key: 'relegated|ELIZA CUP (D1)', label: 'Eliza Cup relegation', divs: ['ELIZA CUP (D1)'], marketKey: 'relegation_pct', count: 4 },
    { key: 'relegated|DIVISION 2A', label: 'Division 2A relegation', divs: ['DIVISION 2A'], marketKey: 'relegation_pct', count: 3 },
    { key: 'relegated|DIVISION 2B', label: 'Division 2B relegation', divs: ['DIVISION 2B'], marketKey: 'relegation_pct', count: 3 },
    ...['DIVISION 2A','DIVISION 2B'].map(d => ({
      key: 'promoted|'+d,
      label: d.replace('DIVISION','Division')+' promotion',
      divs: [d], marketKey: 'promotion_pct', count: 2,
      promotionTippingOnly: true
    })),
    ...['DIVISION 3A','DIVISION 3B'].map(d => ({
      key: 'promoted|'+d,
      label: d.replace('DIVISION','Division')+' promotion',
      divs: [d], marketKey: 'promotion_pct', count: 3,
      promotionTippingOnly: true
    })),
    { key: 'winner|RODDY', label: 'Roddy winner', source: 'roddy', marketKey: 'roddy_win_pct', count: 1 },
    { key: 'winner|FA CUP', label: 'FA Cup winner', source: 'fa_cup_markets', marketKey: 'win_pct', count: 1 },
    { key: 'winner|ECL', label: 'ECL winner', source: 'ecl_markets', marketKey: 'win_pct', count: 1 },
  ];
  function preseasonSlotOptions(slot){
    if(slot.promotionTippingOnly){
      return slot.divs.flatMap(div => (H2H_DIVISIONS[div] || []).map(team => ({
        team, div, odds:1.00, suspended:false
      })));
    }
    if(slot.source) return FUTURES[slot.source][slot.marketKey] || [];
    return slot.divs.flatMap(d => (FUTURES.divisions[d][slot.marketKey] || []).map(e => ({...e, div: d})));
  }

  // Single toggle for the "fixtures aren't final yet" disclaimer -- the
  // weekly schedule is currently a programmatically-generated placeholder,
  // not the real, official season draw. Flip to false (or delete the
  // disclaimer block below) once the real draw is confirmed.
  const FIXTURES_ARE_PLACEHOLDER = true;

  const TIPPING_SECTIONS = [
    { key: 'ELIZA', label: 'Eliza', divs: ['ELIZA CUP (D1)'] },
    { key: 'DIV2', label: 'Div 2 (A+B)', divs: ['DIVISION 2A', 'DIVISION 2B'] },
    { key: 'DIV3', label: 'Div 3 ('+DIV3_CONFERENCES.map(d => d.slice(-1)).join('+')+')', divs: DIV3_CONFERENCES },
    { key: 'ECL', label: 'ECL', divs: ['ECL'] },
    { key: 'FACUP', label: 'FA Cup', divs: ['FA CUP'] },
  ];
  const TIPPING_DIVS = TIPPING_SECTIONS.flatMap(s => s.divs);
  // Perfect-round reward: 50 clams, real balance, EACH -- not a leaderboard
  // placement, so multiple people can independently earn this in the same
  // week. League sections (Eliza, Div2 A+B combined, all current Div3 conferences combined)
  // qualify every week. FA Cup and ECL qualify only for their early-stage
  // rounds specifically (FA Cup: Round of 64/32/16; ECL: match days 1-3),
  // not once the knockout stages (quarter-final onward) begin.
  const TIP_REWARD_AMOUNT = 50;
  const FA_CUP_PERFECT_ROUND_STAGES = ['Round Of 64', 'Round Of 32', 'Round Of 16'];
  const ECL_PERFECT_ROUND_STAGES = ['Matchday 1', 'Matchday 2', 'Matchday 3'];

  // Weekly, per-section leaderboard prize -- league sections only, 10
  // clams for topping EACH of the odds and points tables separately
  // (stacked if you top both), needing at least 50% correct to qualify as
  // a genuine winner rather than just the least-wrong tipper in a slow
  // week. Dead heat: everyone tied for top splits the amount, rounded UP
  // (a 3-way tie for 10 clams pays 4 each, not 3.33).
  const WEEKLY_SECTION_REWARD_SECTIONS = ['ELIZA', 'DIV2', 'DIV3'];
  const WEEKLY_SECTION_REWARD_AMOUNT = 10;
  const WEEKLY_MIN_CORRECT_PCT = 0.5;

  // Weekly, ALL-competitions-combined leaderboard prize -- 50 clams per
  // table (stacked if both), same 50% qualifying bar and dead-heat rule.
  const WEEKLY_OVERALL_REWARD_AMOUNT = 50;

  // Seasonal, per-section prize -- 250 clams each for odds, points, and
  // best correct-tip RATIO (minimum 25% of the season's fixtures actually
  // tipped, so one lucky early tip can't "win" the ratio category over
  // someone who tipped consistently all season). League sections only.
  const SEASONAL_SECTION_REWARD_SECTIONS = ['ELIZA', 'DIV2', 'DIV3'];
  const SEASONAL_SECTION_REWARD_AMOUNT = 250;
  const SEASONAL_MIN_TIPPED_PCT = 0.25;

  // Seasonal, ALL-competitions-combined prize -- 1,000 clams each for
  // odds, points, and ratio, same conditions.
  const SEASONAL_OVERALL_REWARD_AMOUNT = 1000;

  function deadHeatSplit(totalAmount, winnerCount){
    return Math.ceil(totalAmount / winnerCount);
  }

  function renderTippingTab(){
    const round = state.tippingViewRound || state.currentRound;
    const locked = isRoundBlocked(round)||adminParticipationBlocked();
    const viewingPast = round !== state.currentRound;
    const subTabs = `<div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap;">
        <div class="bb-tab ${state.tippingSubTab==='PICKS'?'active':''}" data-tippingtab="PICKS" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;display:flex;align-items:center;gap:5px;">This week's tips${state.tipReminderStatus===true ? ' <span title="You haven\'t submitted your tips for this week yet" style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);">\u{1F6A9}</span>' : ''}</div>
        <div class="bb-tab ${state.tippingSubTab==='PRESEASON'?'active':''}" data-tippingtab="PRESEASON" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">Pre-season</div>
        <div class="bb-tab ${state.tippingSubTab==='LEADERBOARD'?'active':''}" data-tippingtab="LEADERBOARD" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">Leaderboard</div>
        <div class="bb-tab ${state.tippingSubTab==='PRIZES'?'active':''}" data-tippingtab="PRIZES" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">Prizes</div>
      </div>`;
    const intro = (adminParticipationBlocked()?adminParticipationNotice():'') + `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">Free to play, but topping it pays real clams \u2014 see the Prizes tab for the full breakdown. Correct tips score two ways: a straight tally, and what a 1-clam bet on that tip would have paid (upsets are worth more). A drawn fixture pays half credit either way \u2014 half the tally, half the odds \u2014 and never counts against a perfect round. Nothing saves until you hit Confirm, and you can come back and change your tips right up until this round locks.</p>` +
      (FIXTURES_ARE_PLACEHOLDER && round !== 1 && !divisionFixtureConfirmed('ELIZA CUP (D1)',round) ? `<div class="bb-card" style="background:#173326;border:1px solid #348255;margin-bottom:10px;padding:10px 12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#c8ebd0;">Regular division tipping opens when the official fixture draw is published after lockout. Pre-season predictions and available cup tips remain open.</div>` : '') +
      (round === 1 && state.round1LegacyTips ? `<div class="bb-card" style="background:#3a3320;margin-bottom:10px;padding:10px 12px;color:#e0d090;">Your earlier Round 1 fixture tips are saved separately. They do not count for Mr Median. Please select and confirm your Round 1 tips again.</div>` : '');

    if(state.tippingSubTab === 'PRESEASON'){
      return subTabs + renderPreseasonTab();
    }
    if(state.tippingSubTab === 'PRIZES'){
      return subTabs + renderPrizesTab();
    }

    if(state.tippingSubTab === 'LEADERBOARD'){
      return subTabs + intro + renderTippingLeaderboard();
    }

    // Round browser -- lets a punter look back at any already-played
    // round's confirmed tips and the all-tipsters table, without opening
    // up tipping itself for anything but the current week (a past round
    // here is always the read-only, locked view -- isRoundBlocked already
    // guarantees that).
    const lastPlayedForBrowse = state.currentRound - 1;
    const roundBrowser = lastPlayedForBrowse >= 1 ? `<div class="bb-card" style="margin-bottom:1rem;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Viewing</span>
        <select class="bb-select" id="tipping-view-round" style="width:170px;">
          <option value="" ${!viewingPast?'selected':''}>This week (Round ${state.currentRound})</option>
          ${Array.from({length:lastPlayedForBrowse}, (_,i) => lastPlayedForBrowse-i).map(r => `<option value="${r}" ${round===r?'selected':''}>Round ${r}</option>`).join('')}
        </select>
      </div>` : '';

    if(!state.tippingData || state.tippingData.round !== round){
      if(!state.user){
        // Nothing personal to fetch for a guest -- set this up synchronously
        // rather than calling loadTipsForRound, which requires state.user
        // and would otherwise leave this check permanently true (an
        // infinite "Loading tips..." state) since it would return before
        // ever populating tippingData.
        state.tippingData = { round, picks: {} };
        state.tippingPending = {};
      } else {
        loadTipsForRound(round); // async -- fires off the fetch, current render shows a brief loading state
        return subTabs + intro + roundBrowser + '<p style="color:#9a9a9a;">Loading tips&hellip;</p>';
      }
    }

    checkAndCelebrateReward(); // async, fire-and-forget -- sweeps all past rounds' qualifying sections; the current round's own open/locked state doesn't matter here

    // Section sub-tabs -- shown in both the open and locked states, so
    // navigation stays consistent either way.
    const renderSectionItem = s => `<div class="bb-tab ${state.tippingSection===s.key?'active':''}" data-tipping-section="${s.key}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">${esc(s.label)}</div>`;
    const sectionBar = twoRowTabBar(
      TIPPING_SECTIONS.filter(s => ['ELIZA','DIV2','DIV3'].includes(s.key) && (!partialRelease() || s.key !== 'DIV3')),
      TIPPING_SECTIONS.filter(s => !partialRelease() && ['ECL','FACUP'].includes(s.key)),
      renderSectionItem
    );
    const activeSection = TIPPING_SECTIONS.find(s => s.key === state.tippingSection) || TIPPING_SECTIONS[0];
    const medianTier = activeSection.divs.find(d => isMrMedianWeek(d, round));
    const medianCap = medianTier ? mrMedianPickCap(mrMedianTier(medianTier)) : 0;
    const medianCount = medianTier ? mrMedianTeamCount(mrMedianTier(medianTier)) : 0;
    const mrMedianNote = medianTier
      ? `<div class="bb-card" style="margin-bottom:1rem;padding:12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);line-height:1.6;color:#cfcfcf;">
          <strong style="color:#eee;">What's "Mr Median"?</strong> Round 1 tips use this tier's median while Eliza's draw is provisional and Div 2/3 have no regular fixtures. The median is the middle score across all ${medianCount} teams${activeSection.divs.length > 1 ? ' in the combined tier' : ''} once everyone's score is in. Tick teams you expect to score <em>above</em> it, up to ${medianCap} picks. Correctly picking every team above the median earns the perfect-round reward; a tie at the median can reduce that number.
        </div>`
      : '';

    if(locked){
      const rewardBanner = state.tippingRewardBanner ? `<div class="bb-card" style="margin-bottom:1rem;background:#3a3320;display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${esc(state.tippingRewardBanner)}</span>
          <span id="dismiss-reward-banner" style="cursor:pointer;color:#9a9a9a;padding:10px;margin:-10px;display:inline-block;">&times;</span>
        </div>` : '';
      const confirmedKeys = Object.keys(state.tippingData.picks).filter(k => activeSection.divs.includes(k.split('|')[0]));
      if(!confirmedKeys.length){
        return subTabs + intro + roundBrowser + sectionBar + mrMedianNote + rewardBanner + `<div class="bb-card" style="text-align:center;padding:2rem 1rem;color:#9a9a9a;">\u{1F512} ${adminParticipationBlocked()?'Admin account — read-only':viewingPast?`Round ${round} is over`:`Tipping is closed for Round ${round}`} \u2014 no confirmed tips in ${esc(activeSection.label)} that round.</div>` + renderAllTipstersTable(round, activeSection);
      }
      const byDiv = {};
      for(const key of confirmedKeys){
        const [div, idxStr] = key.split('|');
        (byDiv[div] = byDiv[div] || []).push({ idx: parseInt(idxStr,10), ...state.tippingData.picks[key] });
      }
      const readOnly = Object.entries(byDiv).map(([div, picks]) => `<div class="bb-card" style="margin-bottom:1rem;">
          <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${esc(div.replace(' (D1)',''))}</strong>
          <div style="margin-top:6px;">${picks.map(p => `<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid #333333;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">
              <span>${teamLogo(p.team,18)}${esc(p.team)}</span><span style="color:#ffdd00;font-weight:600;">${formatOdds(p.odds)}</span>
            </div>`).join('')}</div>
        </div>`).join('');
      loadPerfectRoundStatus(round, activeSection); // async -- fires off the check, re-renders itself if it turns out to be a hit
      const perfectBadge = (state.user && !state.user.isAdmin && state.perfectRoundStatus[state.user.username.toLowerCase() + '|' + round + '|' + activeSection.key])
        ? `<div class="bb-card" style="margin-bottom:1rem;background:#2a3a20;text-align:center;padding:10px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);color:#8fc98f;">\u2705 Perfect round in ${esc(activeSection.label)} for Round ${round}!</div>`
        : '';
      return subTabs + intro + roundBrowser + sectionBar + mrMedianNote + rewardBanner + perfectBadge + `<div class="bb-card" style="text-align:center;padding:1rem;color:#9a9a9a;margin-bottom:1rem;">\u{1F512} ${adminParticipationBlocked()?'Admin account — read-only':viewingPast?`Round ${round} is over`:`Tipping is closed for Round ${round}`} \u2014 here's what you confirmed:</div>` + readOnly + renderAllTipstersTable(round, activeSection);
    }

    const divsWithFixtures = activeSection.divs.filter(d => divisionFixtureCount(d, round) > 0);
    const dirty = JSON.stringify(state.tippingPending) !== JSON.stringify(state.tippingData.picks);
    const pendingCount = Object.keys(state.tippingPending).length;

    if(!divsWithFixtures.length){
      const waitingForDraw = FIXTURES_ARE_PLACEHOLDER && round > 1 && activeSection.divs.some(d => FUTURE_DIVS.includes(d) && !divisionFixtureConfirmed(d,round));
      const noFixtureNotice = waitingForDraw
        ? 'Division tips will open when the official fixture draw is published. Any earlier provisional tips must be checked and confirmed again.'
        : 'No ' + activeSection.label + ' fixtures scheduled this round.';
      const confirmBar = `<div class="bb-card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:1rem;">
          <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">${pendingCount} tip${pendingCount!==1?'s':''} selected across all sections${dirty?' \u2014 not yet saved':''}</span>
          <button class="bb-btn" id="confirm-tips-btn" ${dirty?'':'disabled'}>Confirm tips</button>
        </div>`;
      return subTabs + intro + roundBrowser + sectionBar + mrMedianNote + confirmBar + `<div class="bb-card" style="text-align:center;padding:2rem 1rem;color:#9a9a9a;">${esc(noFixtureNotice)}</div>` + renderEntireFieldOption(round);
    }

    const sections = divsWithFixtures.map(div => {
      const fixtures = getTippableFixtures(div, round);
      const markets = getFixtureMarkets(div, round, true);
      const rows = fixtures.map(([teamA, teamB], i) => {
        const m = markets[i];
        const aOdds = toOdds(m.aWinPct), bOdds = toOdds(m.bWinPct);
        if(!aOdds.suspended)aOdds.odds=trustedOdds('TIP|'+round+'|'+div+'|'+i+'|'+teamA,aOdds.odds);
        if(!bOdds.suspended)bOdds.odds=trustedOdds('TIP|'+round+'|'+div+'|'+i+'|'+teamB,bOdds.odds);
        const key = div+'|'+i;
        const current = state.tippingPending[key];
        if(teamB.startsWith('MR MEDIAN ')){
          // Mr Median: a single "will this team beat the median" checkbox,
          // not a two-sided pick -- there's deliberately no way to predict
          // a team LOSES to the median, only whether you believe it wins.
          const checked = !!current;
          return `<div style="padding:4px 0;">
              <label style="display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:6px;background:${checked?'#3a3320':'#2a2a2a'};cursor:pointer;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">
                <input type="checkbox" data-mrmedian-check="${esc(div)}|${i}|${esc(teamA)}|${aOdds.odds}" ${checked?'checked':''}/>
                ${teamLogo(teamA,16)}${esc(teamA)} <span style="color:#9a9a9a;">beats the median</span>
                <span style="margin-left:auto;color:#ffdd00;font-weight:600;">${formatOdds(aOdds.odds)}</span>
              </label>
            </div>`;
        }
        const radio = (team, oddsInfo, side) => {
          if(oddsInfo.suspended) return `<span class="bb-tip-pick" style="flex:1;text-align:center;font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;opacity:0.6;">susp.</span>`;
          const checked = current && current.team === team;
          return `<label class="bb-tip-pick" style="flex:1;min-width:0;display:flex;align-items:center;gap:6px;padding:6px 10px;border-radius:6px;background:${checked?'#3a3320':'#2a2a2a'};cursor:pointer;font-size:clamp(17px, calc(17px + 0.4vw), 20px);" title="${esc(team)}">
              <input type="radio" name="tip-${esc(div)}-${i}" data-tip-radio="${esc(div)}|${i}|${side}|${esc(team)}|${oddsInfo.odds}" ${checked?'checked':''}/>
              ${teamLogo(team,16)}<span style="min-width:0;overflow-wrap:break-word;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(abbrevTeam(team))}</span> <span style="margin-left:auto;flex-shrink:0;color:#ffdd00;font-weight:600;">${formatOdds(oddsInfo.odds)}</span>
            </label>`;
        };
        return `<div class="bb-tip-pick-row" style="display:flex;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid #333333;">
          ${radio(teamA, aOdds, 'home')}<span class="bb-tip-vs" style="color:#9a9a9a;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">v</span>${radio(teamB, bOdds, 'away')}
        </div>`;
      }).join('');
      const doneStored = divisionTipsCompleted(div, round);
      return `<div class="bb-card" style="margin-bottom:1rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${esc(div.replace(' (D1)',''))}</strong>
          <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">${doneStored}/${fixtures.length} confirmed</span>
        </div>
        ${rows}
      </div>`;
    }).join('');

    // The "perfect round" multi for this whole section (all its divisions
    // combined -- e.g. both 2A and 2B together for the Div 2 sub-tab), only
    // offered once every fixture in the section has a confirmed tip.
    const sectionStatus = sectionTipsStatus(activeSection.divs, round);
    const sectionMultiCard = sectionStatus.allConfirmed ? `<div class="bb-card" style="margin-bottom:1rem;background:#3a3320;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">\u{1F3AF} Perfect round for ${esc(activeSection.label)} \u2014 ${sectionStatus.confirmedCount} legs</span>
          <span style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:800;color:#ffdd00;">${sectionStatus.combinedOdds.toFixed(2)}</span>
        </div>
        <button class="bb-btn" data-make-multi="${esc(activeSection.key)}" data-multi-stake="10" style="width:100%;margin-top:10px;">Bet this multi \u2014 10 clams</button>
      </div>` : '';

    const confirmBar = `<div class="bb-card" style="position:sticky;bottom:0;display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:1rem;">
        <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">${pendingCount} tip${pendingCount!==1?'s':''} selected across all sections${dirty?' \u2014 not yet saved':''}</span>
        <button class="bb-btn" id="confirm-tips-btn" ${dirty?'':'disabled'}>Confirm tips</button>
      </div>`;

    return subTabs + intro + roundBrowser + sectionBar + mrMedianNote + confirmBar + sections + sectionMultiCard + renderEntireFieldOption(round);
  }

  // The "bet the entire field" option -- every confirmed tip across every
  // section combined into one multi, separate from (and typically much
  // longer than) any single section's own perfect-round multi.
  function renderEntireFieldOption(round){
    const allDivs = TIPPING_SECTIONS.flatMap(s => s.divs);
    const fieldStatus = sectionTipsStatus(allDivs, round);
    if(fieldStatus.confirmedCount < 2) return ''; // not meaningfully a "multi" with fewer than 2 legs
    return `<div class="bb-card" style="margin-top:1rem;background:#22301f;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">\u{1F30D} Entire field \u2014 ${fieldStatus.confirmedCount} confirmed tip${fieldStatus.confirmedCount!==1?'s':''} across everything</span>
          <span style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:800;color:#ffdd00;">${fieldStatus.combinedOdds.toFixed(2)}</span>
        </div>
        <button class="bb-btn ghost" data-make-multi="ALL" data-multi-stake="10" style="width:100%;margin-top:10px;">Bet the entire field \u2014 10 clams</button>
      </div>`;
  }

  // Pre-season locks the moment Round 1 itself locks -- reusing that exact
  // check rather than a separate date/flag means there's only ever one
  // source of truth for "has the season actually started yet".
  const PRESEASON_RESULTS_KEY = 'bilbbet2_preseason_results';
  async function loadPreseasonResults(){
    state.preseasonResults = (await sget(PRESEASON_RESULTS_KEY)) || {};
    render();
  }
  // Admin-only: records the actual, final outcome for a slot -- separate
  // from a punter's own prediction. Persists immediately on each toggle
  // (this is data entry, not a pending selection someone might want to
  // reconsider before committing) since there's no real risk in an admin
  // correcting a result if it's later found to be wrong.
  async function toggleFinalResult(slotKey, team, count){
    if(!state.preseasonResults) return; // defensive -- the UI shouldn't offer this before results have loaded, but don't crash if it somehow is
    const current = state.preseasonResults[slotKey] || [];
    const wasFullyResolved = current.length >= count; // if true, punters may already have been paid real clams based on the result as it stands right now
    const already = current.includes(team);
    let next;
    if(already) next = current.filter(t => t !== team);
    else if(count === 1) next = [team];
    else if(current.length < count) next = [...current, team];
    else return; // slot already has its full number of actual results recorded
    if(wasFullyResolved && !confirm('This slot was already fully resolved, so punters may have already been paid real clams based on the current result. Changing it now will NOT automatically claw back anything already paid -- you may need to manually adjust affected balances yourself. Continue?')) return;
    state.preseasonResults = { ...state.preseasonResults, [slotKey]: next };
    render();
    await sset(PRESEASON_RESULTS_KEY, state.preseasonResults);
  }

  function renderPreseasonTab(){
    const locked = isRoundBlocked(1)||adminParticipationBlocked();
    if(!state.preseasonData){
      if(!state.user){
        // Nothing personal to fetch for a guest -- same reasoning as the
        // weekly tipping tab: calling loadPreseasonData would require
        // state.user and leave this permanently stuck loading otherwise.
        state.preseasonData = { picks: {} };
        state.preseasonPending = {};
      } else {
        loadPreseasonData(); // async -- fires off the fetch, current render shows a brief loading state
        return '<p style="color:#9a9a9a;">Loading your pre-season picks&hellip;</p>';
      }
    }
    const intro = (adminParticipationBlocked()?adminParticipationNotice():'') + `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">One-time, season-long predictions \u2014 free to enter, but genuinely pays real clams (see the Prizes tab for the full breakdown). ${adminParticipationBlocked()?'Admin accounts can view predictions and manage results, but cannot enter picks.':locked ? 'Locked now that the season has started.' : 'Locks the moment Round 1 kicks off, so get your picks in before then.'}</p>`;

    const adminResultsSection = (state.user && state.user.isAdmin && state.preseasonResults !== null) ? renderPreseasonAdminResults() : '';
    if(state.user && state.user.isAdmin && state.preseasonResults === null){
      loadPreseasonResults(); // async -- fires off the fetch, current render just skips this section until it's ready
    }

    if(locked){
      const rows = PRESEASON_SLOTS.filter(slot => !partialRelease() || slot.divs?.every(availableDivision)).map(slot => {
        const picks = state.preseasonData.picks[slot.key] || [];
        if(!picks.length) return null;
        return `<div style="padding:8px 0;border-bottom:1px solid #333333;">
            <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-bottom:4px;">${esc(slot.label)}</div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
              ${picks.map(p => `<span style="display:flex;align-items:center;gap:5px;background:#2a2a2a;border-radius:6px;padding:4px 10px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${teamLogo(p.team,16)}${esc(p.team)} <span style="color:#ffdd00;font-weight:600;">${formatOdds(p.odds)}</span></span>`).join('')}
            </div>
          </div>`;
      }).filter(Boolean);
      const ownPicks = rows.length
        ? `<div class="bb-card" style="margin-bottom:1rem;"><strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Your picks</strong>${rows.join('')}</div>`
        : `<div class="bb-card" style="text-align:center;padding:2rem 1rem;color:#9a9a9a;margin-bottom:1rem;">You didn't confirm any pre-season picks.</div>`;
      return intro + adminResultsSection + ownPicks + renderAllPreseasonPicks();
    }

    const dirty = JSON.stringify(state.preseasonPending) !== JSON.stringify(state.preseasonData.picks);
    const group = (title, slots) => `<div class="bb-card" style="margin-bottom:1rem;">
        <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);display:block;margin-bottom:8px;">${esc(title)}</strong>
        ${slots.map(slot => {
          const options = preseasonSlotOptions(slot);
          const current = state.preseasonPending[slot.key] || [];
          return `<div style="margin-bottom:12px;">
              <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-bottom:6px;">${esc(slot.label)} ${slot.promotionTippingOnly ? '<span style="display:block;color:#9a9a9a;font-size:14px;">Select the teams who will be promoted. Includes automatic places and the finals place. If the finals winner is already promoted, the place passes to the highest remaining team in this conference’s regular-season H2H table. Neutral tipping value: 1.00; promotion betting remains unavailable.</span>' : ''} ${slot.count>1?`<span style="color:#7fbf8f;">(${current.length}/${slot.count})</span>`:''}</div>
              <div style="display:flex;flex-wrap:wrap;gap:6px;">
                ${current.filter(p => !options.some(o => sameTeam(p.team,o.team))).map((p,i) =>
                  `<div style="padding:8px;border:1px solid #777;border-radius:6px;width:100%;">
                    Saved pick: <strong>${esc(resolveTeamName(p.team))}</strong>
                    <span style="color:#9a9a9a;"> — no longer an option in this category</span>
                    <button class="bb-btn ghost" data-preseason-remove-saved="${esc(slot.key)}|${i}" style="margin-left:8px;">Remove</button>
                  </div>`
                ).join('')}
                ${options.map(o => {
                  const picked = current.some(p => sameTeam(p.team, o.team));
                  // A suspended market (near-certain outcome, no real price) still
                  // needs to be pickable here -- this is a prediction game, not a
                  // real-money book, so "no edge" shouldn't mean "can't predict it".
                  // Substituted odds is a clean 1.00 (stake back, no profit) rather
                  // than the real null -- passing null through to formatOdds() or
                  // parseFloat() would throw/produce NaN downstream.
                  const displayOdds = o.suspended ? 1.00 : o.odds;
                  return `<button class="bb-btn ${picked?'':'ghost'}" data-preseason-pick="${esc(slot.key)}|${esc(o.team)}|${displayOdds}|${slot.count}" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);display:flex;align-items:center;gap:5px;${o.suspended?'opacity:0.85;':''}">${teamLogo(o.team,14)}${esc(o.team)} ${formatOdds(displayOdds)}${o.suspended?' <span style="color:#9a9a9a;font-size:clamp(15px, calc(15px + 0.4vw), 18px);" title="Heavy favorite -- no real betting price, so this pick pays a flat 1.00 (stake back) rather than real odds.">(favorite)</span>':''}</button>`;
                }).join('')}
              </div>
            </div>`;
        }).join('')}
      </div>`;

    const winners = PRESEASON_SLOTS.filter(s => (!partialRelease() || s.divs?.every(availableDivision)) && s.key.startsWith('winner|'));
    const relegations = PRESEASON_SLOTS.filter(s => (!partialRelease() || s.divs?.every(availableDivision)) && s.key.startsWith('relegated|'));
    const promotions = PRESEASON_SLOTS.filter(s => (!partialRelease() || s.divs?.every(availableDivision)) && s.key.startsWith('promoted|'));

    const confirmBar = `<div class="bb-card" style="position:sticky;bottom:0;display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:1rem;">
        <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">${Object.values(state.preseasonPending).flat().length} pick${Object.values(state.preseasonPending).flat().length!==1?'s':''} selected${dirty?' \u2014 not yet saved':''}</span>
        <button class="bb-btn" id="confirm-preseason-btn" ${dirty?'':'disabled'}>Confirm picks</button>
      </div>`;

    return intro + adminResultsSection + confirmBar + group('Division winners', winners) + group('Relegation', relegations) + group('Promotion', promotions);
  }

  // Everyone's confirmed pre-season picks, once the season's started --
  // same reasoning as the weekly all-tipsters table: no visibility into
  // others' picks until predictions can no longer be changed, so nobody
  // can just copy.
  // Admin-only recording of the actual, final outcome for each slot --
  // separate UI from a punter's own predictions, but built on the exact
  // same options list (preseasonSlotOptions) so the two stay in sync
  // automatically as teams/odds data changes.
  function renderPreseasonAdminResults(){
    return `<div class="bb-card" style="margin-bottom:1rem;border:1px solid #ffdd00;">
        <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);display:block;margin-bottom:8px;color:#ffdd00;">Admin: record final results</strong>
        <p style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;margin-bottom:10px;">What actually happened, not a prediction -- this is what every punter's pre-season picks get scored against.</p>
        ${PRESEASON_SLOTS.filter(slot => !partialRelease() || slot.divs?.every(availableDivision)).map(slot => {
          const options = preseasonSlotOptions(slot);
          const current = state.preseasonResults[slot.key] || [];
          return `<div style="margin-bottom:10px;">
              <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-bottom:4px;">${esc(slot.label)} ${slot.count>1?`<span style="color:#7fbf8f;">(${current.length}/${slot.count})</span>`:''}</div>
              <div style="display:flex;flex-wrap:wrap;gap:5px;">
                ${options.map(o => {
                  const picked = current.includes(o.team);
                  return `<button class="bb-btn ${picked?'':'ghost'}" data-final-result="${esc(slot.key)}|${esc(o.team)}|${slot.count}" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">${esc(o.team)}</button>`;
                }).join('')}
              </div>
            </div>`;
        }).join('')}
      </div>`;
  }

  async function loadAllPreseasonPicks(){
    const usernames = await getIndex('bilbbet2_users_index');
    const allUsers = (await Promise.all(usernames.map(getUser))).filter(Boolean);
    const users = allUsers.filter(u => !u.isAdmin);
    const rows = [];
    for(const u of users){
      const data = await sget(preseasonStorageKey(u.username));
      if(!data || !data.picks) continue;
      const allPicks = Object.values(data.picks).flat();
      if(allPicks.length) rows.push({ username: u.username, picks: allPicks });
    }
    state.preseasonAllPicks = rows;
    render();
  }
  function renderAllPreseasonPicks(){
    if(state.preseasonAllPicks === undefined || state.preseasonAllPicks === null){
      loadAllPreseasonPicks();
      return `<div class="bb-card" style="margin-top:1rem;"><p style="color:#9a9a9a;">Loading everyone's picks&hellip;</p></div>`;
    }
    if(!state.preseasonAllPicks.length){
      return `<div class="bb-card" style="margin-top:1rem;"><p style="color:#9a9a9a;">Nobody confirmed pre-season picks.</p></div>`;
    }
    return `<div class="bb-card" style="margin-top:1rem;">
        <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Everyone's picks</strong>
        <div style="margin-top:8px;">
          ${state.preseasonAllPicks.map(r => `<div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid #333333;flex-wrap:wrap;">
              <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);width:110px;flex-shrink:0;">${esc(r.username)}</span>
              <span style="display:flex;gap:6px;flex-wrap:wrap;">${r.picks.map(p => `<span title="${esc(p.team)}">${teamLogo(p.team,22)}</span>`).join('')}</span>
            </div>`).join('')}
        </div>
      </div>`;
  }

  function prizeCard(title, amount, body, example){
    return `<div class="bb-card" style="margin-bottom:1rem;">
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px;">
          <strong style="font-size:clamp(19px, calc(19px + 0.4vw), 22px);">${esc(title)}</strong>
          <span style="color:#ffdd00;font-weight:700;font-size:clamp(19px, calc(19px + 0.4vw), 22px);">${esc(amount)}</span>
        </div>
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#cfcfcf;margin:0 0 8px;line-height:1.5;">${body}</p>
        <p style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;margin:0;font-style:italic;">${esc(example)}</p>
      </div>`;
  }
  function renderPrizesTab(){
    const description = `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:14px;">Every reward below pays real clams, straight into your balance the moment it's earned \u2014 check My Bets \u2192 Balance history for the full record. A dead heat splits the amount between everyone tied, rounded UP, so a 3-way tie for 10 clams pays 4 each, not 3.33.</p>` +
      prizeCard('Perfect round', `${TIP_REWARD_AMOUNT} clams each`,
        `Confirm every fixture in a section and get all of them right that week. Not a leaderboard placement \u2014 anyone who does it earns it independently, even several people in the same week. Applies to Eliza Cup, Div 2 (2A+2B combined), and Div 3 (all current conferences combined) every week except their playoff rounds. For FA Cup, only Round of 64/32/16 qualify; for ECL, only Matchdays 1-3 \u2014 the knockout stages onward don't count.`,
        `Example: you tip all 7 Eliza Cup fixtures one week and every one comes in \u2014 ${TIP_REWARD_AMOUNT} clams, regardless of anyone else's results.`) +
      prizeCard('Weekly leaderboard \u2014 per section', `${WEEKLY_SECTION_REWARD_AMOUNT} clams each side`,
        `Top the odds table OR the correct-picks table for one section (Eliza, Div 2, or Div 3) that week. Both are separately, stackably rewarded \u2014 topping both pays both. Needs at least ${WEEKLY_MIN_CORRECT_PCT*100}% of your tips correct that week to qualify, so one lucky high-odds tip on an otherwise poor week can't win it.`,
        `Example: three punters tie for the top odds score in Eliza this week \u2014 each gets ${deadHeatSplit(WEEKLY_SECTION_REWARD_AMOUNT,3)} clams (${WEEKLY_SECTION_REWARD_AMOUNT}\u00f73, rounded up). If one of them also tops the correct-picks table alone, they get a further ${WEEKLY_SECTION_REWARD_AMOUNT} clams on top of that.`) +
      prizeCard('Weekly leaderboard \u2014 overall', `${WEEKLY_OVERALL_REWARD_AMOUNT} clams each side`,
        `Same idea, across everything you tipped that week combined \u2014 every division plus FA Cup and ECL together. Same ${WEEKLY_MIN_CORRECT_PCT*100}% qualifying bar, same stacking.`,
        `Example: you top both the odds and correct-picks tables across the whole week \u2014 ${WEEKLY_OVERALL_REWARD_AMOUNT*2} clams (${WEEKLY_OVERALL_REWARD_AMOUNT}+${WEEKLY_OVERALL_REWARD_AMOUNT}).`) +
      prizeCard('Seasonal leaderboard \u2014 per section', `${SEASONAL_SECTION_REWARD_AMOUNT} clams each category`,
        `Three separate season-long prizes per section (Eliza, Div 2, Div 3): best total odds points, most correct picks, and best accuracy ratio. The ratio category needs at least ${SEASONAL_MIN_TIPPED_PCT*100}% of the season's fixtures actually tipped to qualify, so one early lucky tip can't outrank someone who tipped all season. Only pays out once the admin has manually flagged that section's season as closed.`,
        `Example: Eliza's season is flagged closed \u2014 the season odds leader gets ${SEASONAL_SECTION_REWARD_AMOUNT}, separately the most-correct leader gets ${SEASONAL_SECTION_REWARD_AMOUNT}, separately again the best-accuracy leader (who tipped enough of the season to qualify) gets ${SEASONAL_SECTION_REWARD_AMOUNT}. One punter topping all three earns ${SEASONAL_SECTION_REWARD_AMOUNT*3}.`) +
      prizeCard('Seasonal leaderboard \u2014 overall', `${SEASONAL_OVERALL_REWARD_AMOUNT} clams each category`,
        `Same three categories, across the whole combined competition (every division plus FA Cup and ECL). Gated by its own separate admin flag, so it can stay open even after individual sections have closed.`,
        `Example: the combined season is flagged closed and you lead all three categories \u2014 ${SEASONAL_OVERALL_REWARD_AMOUNT*3} clams.`) +
      prizeCard('Mr Median', 'Same as a normal week',
        `Round 1 uses a separate median for Eliza, Div 2 and Div 3 instead of provisional Eliza pairings or nonexistent Div 2/3 fixtures. Tick teams you believe will beat their tier's median: up to ${mrMedianPickCap('ELIZA')} in Eliza, ${mrMedianPickCap('DIV2')} in Div 2 and ${mrMedianPickCap('DIV3')} in Div 3. Correctly picking every team above the median earns the perfect-round reward (${TIP_REWARD_AMOUNT} clams); ties at the median can reduce that number. These tips count toward the weekly leaderboard too.`,
        `Example: you tick ${mrMedianPickCap('DIV3')} Div 3 teams, all beat that tier's median \u2014 ${TIP_REWARD_AMOUNT} clams.`) +
      prizeCard('Pre-season pick', `${PRESEASON_PICK_REWARD_AMOUNT} clams each`,
        `${PRESEASON_PICK_REWARD_AMOUNT} clams for every single pre-season prediction that comes in correct \u2014 not a leaderboard placement, so a correct division-winner pick, a correct relegation pick, and a correct promotion pick all pay independently and separately. Multi-team slots (relegation, promotion) only pay once that slot is fully, officially resolved.`,
        `Example: you correctly predict the Eliza Cup winner AND one of the four relegated teams \u2014 ${PRESEASON_PICK_REWARD_AMOUNT*2} clams (${PRESEASON_PICK_REWARD_AMOUNT} each), even though the other three relegation spots are still unknown.`) +
      prizeCard('Pre-season leaderboard', `${PRESEASON_LEADERBOARD_REWARD_AMOUNT} clams each side`,
        `Best total odds points across your whole pre-season prediction set gets ${PRESEASON_LEADERBOARD_REWARD_AMOUNT}; separately, most correct picks overall gets another ${PRESEASON_LEADERBOARD_REWARD_AMOUNT}. Only pays out once every single pre-season slot \u2014 right down to the FA Cup and ECL winners \u2014 is finally known.`,
        `Example: you finish with both the best odds total and the most correct picks once everything's resolved \u2014 ${PRESEASON_LEADERBOARD_REWARD_AMOUNT*2} clams.`);
    const winnersSection = `<h4 style="color:#9a9a9a;margin:1.5rem 0 8px;">Recent winners</h4>` + renderRecentWinners();
    return description + winnersSection;
  }
  function renderRecentWinners(){
    if(state.recentWinners === null){
      loadRecentWinners(); // async -- fires off the fetch, current render shows a brief loading state
      return `<p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Loading&hellip;</p>`;
    }
    if(!state.recentWinners.length){
      return `<p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">No prizes claimed yet \u2014 check back once a round wraps up.</p>`;
    }
    const recent = state.recentWinners.slice(0, 30);
    return `<div class="bb-card">
        ${recent.map(w => `<div style="display:flex;justify-content:space-between;align-items:center;padding:7px 0;border-bottom:1px solid #333333;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">
            <span><strong>${esc(w.username)}</strong> <span style="color:#9a9a9a;">\u2014 ${esc(w.category)}${w.round?` (Round ${w.round})`:''}: ${esc(w.reason)}</span></span>
            <span style="color:#ffdd00;font-weight:600;white-space:nowrap;margin-left:8px;">+${w.amount}</span>
          </div>`).join('')}
      </div>`;
  }

  const LEADERBOARD_SECTIONS = [...TIPPING_SECTIONS, { key: 'OVERALL', label: 'Overall', divs: null }];

  // Before Round 1 exists, the weekly leaderboard has no graded results to
  // show -- but people can still see WHO's already submitted Round 1
  // picks, the same participation-first philosophy as the pre-season tab.
  // Reuses computeUpcomingSubmissionStatus directly, since Round 1 IS the
  // "upcoming round" the whole time state.currentRound is still 1.
  async function computeWeeklyParticipationOnly(div){
    const upcoming = await computeUpcomingSubmissionStatus(div);
    state.tippingLeaderboard = Object.entries(upcoming)
      .filter(([, submitted]) => submitted)
      .map(([username]) => ({ username, correct: 0, total: 0, oddsPoints: 0, submittedUpcoming: true }));
    render();
  }

  function renderTippingLeaderboard(){
    const kindBar = `<div style="display:flex;gap:4px;margin-bottom:1rem;">
        <div class="bb-tab ${state.leaderboardKind==='WEEKLY'?'active':''}" data-leaderboard-kind="WEEKLY" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">Weekly tipping</div>
        <div class="bb-tab ${state.leaderboardKind==='PRESEASON'?'active':''}" data-leaderboard-kind="PRESEASON" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">Pre-season</div>
      </div>`;
    if(state.leaderboardKind === 'PRESEASON'){
      return kindBar + renderPreseasonLeaderboard();
    }
    const rewardNote = `<p style="color:var(--bb-text-muted);font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">Topping a leaderboard here pays real clams \u2014 see the Prizes tab for exactly how much and what qualifies.</p>`;
    const lastPlayed = state.currentRound - 1;
    const sectionTabs = `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:10px;">
        ${LEADERBOARD_SECTIONS.map(s => `<div class="bb-tab ${state.tippingLeaderboardSection===s.key?'active':''}" data-leaderboard-section="${s.key}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">${esc(s.label)}</div>`).join('')}
      </div>`;
    if(lastPlayed < 1){
      if(state.tippingLeaderboard === null){
        const section = LEADERBOARD_SECTIONS.find(s => s.key === state.tippingLeaderboardSection) || LEADERBOARD_SECTIONS[LEADERBOARD_SECTIONS.length-1];
        computeWeeklyParticipationOnly(section.divs || 'ALL'); // async -- fires off the check, this render shows a loading state
        return kindBar + rewardNote + sectionTabs + '<p style="color:var(--bb-text-muted);">Crunching&hellip;</p>';
      }
      if(!state.tippingLeaderboard.length){
        return kindBar + rewardNote + sectionTabs + '<p style="color:var(--bb-text-muted);">Nobody\u2019s submitted Round 1 picks for this section yet \u2014 be the first to join.</p>';
      }
      const table = renderSortableLeaderboardTable(
        state.tippingLeaderboard, state.tippingLeaderboardSortBy, state.tippingLeaderboardSortDir,
        state.user && !state.user.isAdmin ? state.user.username : null,
        'Round 1', 'Already in for Round 1 \u2014 scores appear once results start coming in.',
        true // showUpcomingCheck -- always true here since inclusion in this list already requires
             // having submitted Round 1, but shown anyway for visual consistency with the normal view
      );
      return kindBar + rewardNote + sectionTabs + table;
    }
    const viewRound = state.tippingLeaderboardRound || lastPlayed;
    const controls = `<div class="bb-card" style="margin-bottom:1rem;display:flex;flex-wrap:wrap;gap:10px;align-items:center;">
        <div style="display:flex;gap:4px;">
          <div class="bb-tab ${state.tippingLeaderboardMode==='WEEKLY'?'active':''}" data-tipping-lb-mode="WEEKLY" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:5px 10px;">Weekly</div>
          <div class="bb-tab ${state.tippingLeaderboardMode==='OVERALL'?'active':''}" data-tipping-lb-mode="OVERALL" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:5px 10px;">Overall</div>
        </div>
        <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:var(--bb-text-muted);">${state.tippingLeaderboardMode==='WEEKLY'?'Round':'Through round'}</span>
        <select class="bb-select" id="tipping-lb-round" style="width:130px;">
          ${Array.from({length:lastPlayed}, (_,i) => lastPlayed-i).map(r => `<option value="${r}" ${r===viewRound?'selected':''}>Round ${r}</option>`).join('')}
        </select>
      </div>`;

    if(state.tippingLeaderboard === null){
      const section = LEADERBOARD_SECTIONS.find(s => s.key === state.tippingLeaderboardSection) || LEADERBOARD_SECTIONS[LEADERBOARD_SECTIONS.length-1];
      computeTippingLeaderboard(section.divs || 'ALL', state.tippingLeaderboardMode, viewRound); // async -- fires off the computation, current render shows a loading state
      return kindBar + rewardNote + sectionTabs + controls + '<p style="color:var(--bb-text-muted);">Crunching the leaderboard&hellip;</p>';
    }
    if(!state.tippingLeaderboard.length){
      return kindBar + rewardNote + sectionTabs + controls + '<p style="color:var(--bb-text-muted);">No tips resolved yet for this view.</p>';
    }

    // "Your standing" -- the table below can be sorted by any one column at
    // a time, so this stays useful for seeing where you rank on the OTHER
    // two metrics without having to click through each sort.
    let yourStanding = '';
    if(state.user && !state.user.isAdmin){
      const findYou = (metricKey) => {
        const col = LEADERBOARD_SORT_COLS.find(c => c.key === metricKey);
        const sorted = state.tippingLeaderboard.slice().sort((a,b) => col.valueFn(b) - col.valueFn(a));
        const idx = sorted.findIndex(t => t.username === state.user.username);
        if(idx === -1) return null;
        return { rank: idx + 1, of: sorted.length, yourValue: col.valueFn(sorted[idx]), leaderValue: col.valueFn(sorted[0]),
                 yourRow: sorted[idx], leaderRow: sorted[0], isLeader: idx === 0, fmt: col.fmt, diffFmt: col.diffFmt };
      };
      const rows = LEADERBOARD_SORT_COLS.map(c => [c.label, findYou(c.key)]).filter(r => r[1] !== null);
      if(rows.length){
        yourStanding = `<div class="bb-card" style="margin-bottom:1rem;border-color:#4a4a2a;">
            <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);color:#eee;">Your standing in this view</strong>
            <div style="margin-top:6px;">
              ${rows.map(([label, r]) => `<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#cfcfcf;">
                  <span>${esc(label)}: #${r.rank} of ${r.of}</span>
                  <span>${r.isLeader ? '<span style="color:var(--bb-ok);">Leading</span>' : (r.fmt(r.yourValue, r.yourRow) + ' -- ' + r.diffFmt(r.leaderValue - r.yourValue) + ' behind 1st')}</span>
                </div>`).join('')}
            </div>
          </div>`;
      }
    }

    const tableTitle = LEADERBOARD_SECTIONS.find(s => s.key === state.tippingLeaderboardSection)?.label || 'Overall';
    const table = renderSortableLeaderboardTable(
      state.tippingLeaderboard, state.tippingLeaderboardSortBy, state.tippingLeaderboardSortDir,
      state.user && !state.user.isAdmin ? state.user.username : null,
      tableTitle, `${helpTip('oddspoints', 'Each correct tip scores what a 1-clam bet on that pick would have paid, based on its odds at the time \u2014 so an upset tip is worth more than a favourite. Click a column to sort by it.')}`,
      true // showUpcomingCheck -- weekly only, see renderPreseasonLeaderboard for the pre-season equivalent (never shown there)
    );
    return kindBar + rewardNote + sectionTabs + controls + yourStanding + table;
  }

  // Standing, permanent section appended below the round's main H2H
  // content (interim market, real fixtures, or the no-fixtures message) --
  // see computeVsLeagueMedianMarket for why this stays available every
  // round regardless of whether the real schedule is confirmed yet.
  function renderBeatMedianSection(div, round){
    const teams = H2H_DIVISIONS[div] || [];
    return `<h4 style="color:#9a9a9a;margin:16px 0 6px;">Beat the league median</h4>
      <div class="bb-card" style="padding:0;overflow:hidden;">` +
      teams.map((team, i) => {
        const m = computeVsLeagueMedianMarket(team, round);
        const pickId = `H2H_MEDIAN|${team}|R${round}`;
        const featuredTeam = round === state.currentRound && mrMedianSpecialTeam(div, round) === team && MR_MEDIAN_SPECIAL_DIVISIONS.includes(div);
        const special = featuredMedianFor(div, team, round);
        const odds = featuredTeam ? (special ? {odds:special.odds,suspended:false} : {suspended:true}) : toOdds(m.aWinPct);
        const label = 'R'+round+': '+team+' to beat the league median' + (special ? ' (Special, boosted)' : '');
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;${i<teams.length-1?'border-bottom:1px solid #3d3d3d;':''}">
          <div style="display:flex;align-items:center;gap:6px;font-weight:600;">${teamLogo(team,18)}${esc(team)}</div>
          <div style="width:110px;flex-shrink:0;">${priceOnlyButton(pickId, label, odds)}</div>
        </div>`;
      }).join('') +
      `</div>`;
  }

  function renderFixtureList(div){
    if(state.h2hFixtureMarket){
      return `<button class="bb-btn ghost" id="back-to-fixtures" style="margin-bottom:10px;">&larr; Back to Round ${state.h2hRound} fixtures</button>` + renderD1DroughtTracker(state.h2hFixtureMarket.teamA,state.h2hFixtureMarket.teamB,state.h2hFixtureMarket.round) + renderH2HMarket(state.h2hFixtureMarket);
    }
    if(!state.roundBettingOpen && state.h2hRound === state.currentRound){
      return `<div class="bb-card" style="text-align:center;padding:2rem 1rem;color:#9a9a9a;">
        \u{1F512} Betting for Round ${state.currentRound} is closed &mdash; scores and odds are hidden until it reopens.
      </div>`;
    }
    // Interim mode: the fantasy platform doesn't generate the real H2H
    // schedule until its own lockout is in place, which lands after this
    // needs to be bettable. Rather than take real bets against a schedule
    // that might not match what actually gets locked in, real fixture
    // betting stays switched off (admin flips h2hRealScheduleConfirmed
    // once the official schedule is confirmed) and this shows a "to win"
    // market per team instead -- an average of their win chance against
    // every possible opponent in the division (see
    // computeWinAnyOpponentMarket), not tied to any specific, possibly-
    // wrong, opponent pairing. Settles on the team's real result once the
    // round is actually played: pays out only on a genuine win, nothing
    // for a draw or loss. Custom Matchup is unaffected by this and stays
    // open the whole time, since the punter picks the opponent themselves.
    if(!divisionFixtureConfirmed(div,state.h2hRound) && (!state.h2hRealScheduleConfirmed || FIXTURES_ARE_PLACEHOLDER)){
      const teams = H2H_DIVISIONS[div] || [];
      return `<div class="bb-card" style="background:#173326;border:1px solid #348255;margin-bottom:12px;">
          <p style="margin:0;color:#c8ebd0;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">The fantasy platform publishes Round ${state.h2hRound} matchups after lockout. For now, these offers back a team to win its round against whoever it faces; they settle on the team's actual result. You can also pick a team to beat its division's median.</p>
        </div>` +
        `<div class="bb-card" style="padding:0;overflow:hidden;">` +
        teams.map((team, i) => {
          const m = computeWinAnyOpponentMarket(team, state.h2hRound);
          const pickId = `H2H_WIN|${team}|R${state.h2hRound}`;
          return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;${i<teams.length-1?'border-bottom:1px solid #3d3d3d;':''}">
            <div style="display:flex;align-items:center;gap:6px;font-weight:600;">${teamLogo(team,18)}${esc(team)}</div>
            <div style="width:110px;flex-shrink:0;">${priceOnlyButton(pickId, 'R'+state.h2hRound+': '+team+' to win (any opponent, pays on an actual win only)', toOdds(m.winPct))}</div>
          </div>`;
        }).join('') +
        `</div>` +
        renderBeatMedianSection(div, state.h2hRound);
    }
    if(hasNoFixtures(div, state.h2hRound)){
      const reason = isPlayoffRound(div, state.h2hRound) ? ' \u2014 this is a playoff week, see the Playoffs tab.' : '.';
      return `<div class="bb-card" style="text-align:center;padding:2rem 1rem;color:#9a9a9a;">No scheduled H2H fixtures${reason}</div>` + renderBeatMedianSection(div, state.h2hRound);
    }
    const markets = getFixtureMarkets(div, state.h2hRound);
    return '<div class="bb-card" style="padding:0;overflow:hidden;">' +
      markets.map((m, i) => {
        return `<article class="bb-h2h-fixture" style="padding:14px 16px;${i<markets.length-1?'border-bottom:1px solid #3d3d3d;':''}">
          ${renderAlignedH2HRow(m)}
          <div class="bb-h2h-support">
            ${div==='ELIZA CUP (D1)'?renderD1DroughtTracker(m.teamA,m.teamB,m.round):''}
            ${renderMatchupNotes(m)}
            <button type="button" class="bb-btn ghost" data-fixture-expand="${esc(div)}|${i}" style="padding:6px 10px;font-size:15px;margin-top:6px;">Full market &amp; handicap</button>
          </div>
        </article>`;
      }).join('') +
      '</div>' +
      '<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-top:10px;">Odds are projected from real strength data, not a guarantee \u2014 tap Home win, Draw or Away win to add that result, or open the full market for handicaps.</p>' +
      renderBeatMedianSection(div, state.h2hRound);
  }

  function div3PoolPreviewTeams(){
    return (DATA.admin_teams || []).filter(t => t.status === 'DIVISION 3')
      .slice().sort((a,b) => a.name.localeCompare(b.name));
  }
  function renderDiv3PoolPreview(open=false){
    if(!state.user || !state.user.isAdmin) return '';
    if(!DATA.admin_teams) return '<div class="bb-card">Division 3 preview unavailable. Check the team registry.</div>';
    const teams = div3PoolPreviewTeams();
    if(!teams.length) return '';
    return `<details class="bb-card" ${open?'open':''} style="margin-bottom:14px;">
      <summary style="cursor:pointer;font-weight:600;">Division 3A — provisional pool (${teams.length} teams)</summary>
      <p style="color:#9a9a9a;">Admin preview. All unassigned Division 3 teams are listed together while conferences are pending.</p>
      <div style="overflow-x:auto;"><table class="bb-table" style="width:100%;">
        <thead><tr><th>Team</th><th>Player</th><th>Conference</th></tr></thead>
        <tbody>${teams.map(t => `<tr><td><span style="display:flex;align-items:center;gap:10px;">${teamLogo(t.name,40)}${esc(t.name)}</span></td><td>${esc(t.player || '')}</td><td>Pending</td></tr>`).join('')}</tbody>
      </table></div></details>`;
  }
  function renderH2HTab(){
    if(state.user && state.user.isAdmin && state.h2hSubTab === 'DIVISION 3A' && div3PoolPreviewTeams().length)
      return h2hSubTabBar() + renderDiv3PoolPreview(true);
    const stripe = divisionHeaderBanner(state.h2hSubTab);
    const roundBar = `<div class="bb-card" style="margin-bottom:1rem;display:flex;align-items:center;gap:10px;">
      <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Round</span>
      <select class="bb-select" id="h2h-round" style="width:140px;">${roundOptions(state.h2hRound)}</select>
    </div>` + renderPointProjection(state.h2hRound);
    if(state.h2hSubTab === 'CUSTOM MATCHUP'){
      return stripe + roundBar + h2hSubTabBar() + `<div class="bb-card" style="margin-bottom:1rem;">
        <div style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;">
          <div style="flex:1;min-width:180px;"><span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;display:block;margin-bottom:4px;">Team A</span>
            ${teamSearchInput('team-a', state.teamA)}</div>
          <div style="flex:1;min-width:180px;"><span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;display:block;margin-bottom:4px;">Team B</span>
            ${teamSearchInput('team-b', state.teamB)}</div>
          <button class="bb-btn" id="get-market" ${(!ALL_TEAMS.includes(state.teamA)||!ALL_TEAMS.includes(state.teamB)||state.teamA===state.teamB)?'disabled':''}>Get market</button>
        </div>
        ${state.teamA && state.teamB && state.teamA===state.teamB ? '<p style="color:#c0604f;font-size:clamp(18px, calc(18px + 0.4vw), 21px);margin:8px 0 0;">Pick two different teams.</p>' : ''}
        ${(state.teamA && !ALL_TEAMS.includes(state.teamA)) || (state.teamB && !ALL_TEAMS.includes(state.teamB)) ? '<p style="color:#c0604f;font-size:clamp(18px, calc(18px + 0.4vw), 21px);margin:8px 0 0;">No match for that team name \u2014 pick one from the suggestions as you type.</p>' : ''}
      </div><div class="bb-card" style="margin-bottom:1rem;">
        <button class="bb-btn ghost" id="export-custom-h2h-csv" ${state.h2hCsvJob?'disabled':''}>${state.h2hCsvJob?'Preparing CSV…':'Download all matchup odds (CSV)'}</button>
        ${state.h2hCsvJob?'<button class="bb-btn ghost" id="cancel-h2h-csv" style="margin-left:8px;">Cancel</button>':''}
        <p style="color:#9a9a9a;font-size:14px;">Row club to win against the column club, for the selected round. CSV headings use club abbreviations; download the key below to match full names. Ordinary decimal win odds, without boosts; a draw is a separate outcome. Published prices are used where available, otherwise current model previews. Self-matchups are blank; unavailable markets are labelled. This is not a record of historical accepted odds.</p>
        <button type="button" class="bb-btn ghost" id="export-h2h-abbreviation-key" style="margin-bottom:8px;">Download club abbreviation key (CSV)</button>${renderAbbreviationKey()}
        <div id="h2h-csv-progress" role="status" style="color:#9a9a9a;font-size:14px;">${state.h2hCsvJob?'Preparing Round '+state.h2hCsvJob.round+': '+state.h2hCsvJob.done+' / '+state.h2hCsvJob.total+' matchups':esc(state.h2hCsvMessage)}</div>
      </div>${state.h2hMarket ? renderH2HMarket(state.h2hMarket) : ''}`;
    }
    if(state.h2hSubTab === 'FA CUP' || state.h2hSubTab === 'ECL'){
      return stripe + h2hSubTabBar() + renderCupFixtures(state.h2hSubTab);
    }
    if(state.h2hSubTab === 'PLAYOFFS'){
      return h2hSubTabBar() + renderPlayoffsTab();
    }
    return stripe + roundBar + h2hSubTabBar() + sectionRibbon() + renderFixtureList(state.h2hSubTab) + renderCompactFixtureCalendar(state.h2hSubTab);
  }

  function statusPill(status){
    const colors = { PENDING: ['#efece3','#9a9a9a'], WON: ['#e1efe9','#2d6a44'], LOST: ['#f3ded9','#a3402f'],
      VOID: ['#e8e4d8','#8a8a8a'], CASHED_OUT: ['#d5eee8','#206b56'], OPEN: ['#4a3a10','#ffdd00'] };
    const [bg,fg] = colors[status] || colors.PENDING;
    return `<span class="bb-pill" style="background:${bg};color:${fg};">${status.toLowerCase().replaceAll('_',' ')}</span>`;
  }

  const TX_TYPE_LABELS = {
    CASH_OUT: '\u{1F4B0}', BET_PLACED: '\u{1F3B2}', BET_STATUS_CHANGE: '\u2696\uFE0F', TIP_REWARD: '\u{1F3AF}',
    REGISTRATION_BONUS: '\u{1F381}', ADMIN_ADJUSTMENT: '\u{1F6E0}\uFE0F',
    TIER_REWARD: '\u{1F3C6}', PRESEASON_PICK_REWARD: '\u{1F52E}',
  };
  function renderTxHistoryList(){
    if(state.txHistory === null){
      loadTxHistory(); // async -- fires off the fetch, current render shows a brief loading state
      return `<p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);margin-top:8px;">Loading&hellip;</p>`;
    }
    if(!state.txHistory.length){
      return `<p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);margin-top:8px;">Nothing here yet.</p>`;
    }
    const recent = state.txHistory.slice(0, 30);
    return `<div style="margin-top:8px;">
        ${recent.map(tx => `<div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid #333333;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">
            <span style="display:flex;align-items:center;gap:6px;color:#cfcfcf;">${TX_TYPE_LABELS[tx.type]||'\u2022'} ${esc(tx.reason)}</span>
            <span style="font-weight:600;color:${tx.amount>=0?'#7fbf8f':'#e08a8a'};white-space:nowrap;margin-left:8px;">${tx.amount>=0?'+':''}${fmt(tx.amount)}</span>
          </div>`).join('')}
      </div>`;
  }


  let cashoutBusy = false;
  function renderCashoutControl(b){
    if(b.status==='CASHED_OUT') return `<div style="margin-top:8px;">Paid ${fmt(displayedBetReturn(b))} clams</div>`;
    if((b.status||'PENDING')!=='PENDING' || b.selections?.length!==1 || b.boosted || b.boostRound!=null ||
       b.featuredPickRound!=null || b.freeBet || b.bonusBet || b.isFreeBet || b.nearMissBonusAwarded || b.selections[0].result) return '';
    return `<div style="margin-top:8px;"><button class="bb-btn ghost" data-cashout="${esc(b.id)}" style="padding:6px 10px;">Check cash out</button></div>`;
  }
  async function openCashout(betId){
    if(cashoutBusy || document.getElementById('cashout-dialog') || !state.user) return;
    const username = state.user.username;
    cashoutBusy = true;
    try{
      const offer = await secureRpc('bilbbet_cashout_offer',{p_bet_id:betId});
      if(!state.user || state.user.username!==username) return;
      if(!offer.available){ alert(offer.message || 'Cash out is unavailable right now.'); return; }
      const bet = (state.myBets||[]).find(b=>b.id===betId);
      const dialog = document.createElement('dialog');
      dialog.id='cashout-dialog';
      dialog.style.cssText='max-width:420px;width:calc(100% - 40px);background:#17251f;color:#fff;border:1px solid #4a9166;border-radius:12px;padding:24px;';
      dialog.innerHTML=`<h3 style="margin-top:0;">Cash out this bet?</h3>
        <p>${esc(bet?.selections?.[0]?.label || 'Selected single bet')}</p>
        <p style="font-size:28px;font-weight:700;">${fmt(Number(offer.amount))} clams</p>
        <p>This closes your whole bet permanently. You receive this amount instead of any future winnings.</p>
        <p id="cashout-countdown" aria-live="polite"></p>
        <p id="cashout-error" role="alert"></p>
        <div style="display:flex;gap:12px;flex-wrap:wrap;"><button class="bb-btn" id="cashout-accept">Accept cash out</button>
        <button class="bb-btn ghost" id="cashout-cancel">Keep bet</button></div>`;
      document.body.appendChild(dialog);
      const accept=dialog.querySelector('#cashout-accept'),cancel=dialog.querySelector('#cashout-cancel');
      let accepting=false;
      const tick=()=>{
        const left=Math.max(0,Math.ceil((Date.parse(offer.expiresAt)-Date.now())/1000));
        dialog.querySelector('#cashout-countdown').textContent=left?`Offer expires in ${left} seconds.`:'Offer expired. Close and request a new offer.';
        accept.disabled=accepting || left===0;
      };
      const timer=setInterval(tick,1000); tick();
      dialog.addEventListener('close',()=>{clearInterval(timer);dialog.remove();},{once:true});
      dialog.addEventListener('cancel',event=>{if(accepting)event.preventDefault();});
      cancel.onclick=()=>dialog.close();
      accept.onclick=async()=>{
        if(accepting) return;
        accepting=true;accept.disabled=true;cancel.disabled=true;accept.textContent='Processing…';
        try{
          const result=await secureRpc('bilbbet_cashout_accept',{p_bet_id:betId,p_offer_id:offer.offerId});
          if(!result?.bet || !result?.user || result.bet.status!=='CASHED_OUT') throw new Error('Unexpected response. Check My Bets before retrying.');
          if(state.user?.username===username){
            state.user=result.user;state.myBets=null;state.txHistory=null;
            dialog.close();render();
            alert(`Cash out confirmed: ${fmt(Number(result.bet.cashOut.amount))} clams credited. This bet is now closed.`);
            await loadMyBets().catch(()=>alert('Cash out was confirmed, but the bet list could not refresh. Reload My Bets.'));
          }else dialog.close();
        }catch(error){
          clearInterval(timer);
          dialog.querySelector('#cashout-error').textContent=error.message+' Check My Bets before requesting another offer.';
          cancel.disabled=false;cancel.textContent='Close and check My Bets';
          cancel.onclick=async()=>{dialog.close();if(state.user?.username===username){state.myBets=null;render();await loadMyBets();}};
          accept.textContent='Check My Bets';accept.disabled=true;
        }
      };
      if(typeof dialog.showModal==='function') dialog.showModal();
      else{dialog.remove();clearInterval(timer);alert('Please use a browser that supports cash-out confirmations.');}
    }catch(error){alert(error.message);}
    finally{cashoutBusy=false;}
  }

  // A separate read-only projection: never reuse the admin betting table.
  function publicBetRecord(bet){
    if(!bet||typeof bet.username!=='string'||!Array.isArray(bet.selections)||!bet.selections.length||bet.selections.some(s=>!s||typeof s!=='object'))return null;
    const stake=Number(bet.stake),combinedOdds=Number(bet.combinedOdds);
    if(!Number.isFinite(stake)||stake<0||!Number.isFinite(combinedOdds)||combinedOdds<1)return null;
    const selections=bet.selections.map(s=>({id:String(s.id||''),label:typeof s.label==='string'?s.label:'',team:typeof s.team==='string'?s.team:'',odds:Number(s.odds),result:['WON','LOST','VOID'].includes(s.result)?s.result:'PENDING'}));
    if(selections.some(s=>!s.id||!Number.isFinite(s.odds)||s.odds<1))return null;
    const timestamp=Number(bet.timestamp)||Date.parse(bet.timestamp)||0;
    return {id:String(bet.id||''),username:bet.username,timestamp,stake,combinedOdds,selections,
      status:['WON','LOST','VOID','CASHED_OUT'].includes(bet.status)?bet.status:'PENDING',potentialReturn:bet.potentialReturn!=null&&Number.isFinite(Number(bet.potentialReturn))?Number(bet.potentialReturn):stake*combinedOdds,
      ...(typeof bet.actualReturn==='number'&&Number.isFinite(bet.actualReturn)?{actualReturn:bet.actualReturn}:{}),
      cashOut:{amount:Number.isFinite(Number(bet.cashOut?.amount))?Number(bet.cashOut.amount):0}};
  }
  let publicBetsLoading=false;
  async function loadPublicBetLedger(){
    if(publicBetsLoading)return;
    publicBetsLoading=true;state.publicBetsError='';
    try{
      // These indexes/bets already have public read permission; no account,
      // results, price publication or settlement writes belong in this loader.
      const indexes=await secureRead(['bilbbet2_all_bets_index','bilbbet2_users_index']);
      const ids=indexes.bilbbet2_all_bets_index??[],users=indexes.bilbbet2_users_index??[];
      if(!Array.isArray(ids)||!Array.isArray(users))throw new Error('Betting indexes could not be read.');
      const profiles=await sgetMany(users.map(u=>'bilbbet2_user:'+String(u).toLowerCase()));
      const admins=new Set(['admin',...profiles.filter(u=>u?.isAdmin).map(u=>String(u.username).toLowerCase())]);
      const bets=await sgetMany([...new Set(ids)].map(id=>'bilbbet2_bet:'+id));
      const visible=bets.filter(b=>b&&!admins.has(String(b.username).toLowerCase()));
      const projected=visible.map(publicBetRecord);
      state.publicBetsSkipped=projected.filter(b=>!b).length+bets.filter(b=>!b).length;
      state.publicBets=projected.filter(Boolean);state.publicBetsUpdated=Date.now();
    }catch(error){state.publicBetsError=error.message||'Betting records could not be loaded.';}
    finally{publicBetsLoading=false;render();}
  }
  function filteredPublicBets(){
    const f=state.publicBetsFilters;
    const rows=(state.publicBets||[]).filter(b=>
      (!f.punter||b.username.toLowerCase().includes(f.punter.toLowerCase()))&&
      (f.status==='ALL'||b.status===f.status)&&
      (f.type==='ALL'||(f.type==='SINGLE'?b.selections.length===1:b.selections.length>1))&&
      (f.round==='ALL'||b.selections.some(s=>{
        let r;try{r=getPickRound(s.id);}catch(error){return false;}return f.round==='SEASON'?r===null:r===Number(f.round);
      })));
    const sort=f.sort==='stake'?(a,b)=>b.stake-a.stake:f.sort==='return'?(a,b)=>b.potentialReturn-a.potentialReturn:(a,b)=>b.timestamp-a.timestamp;
    return rows.sort((a,b)=>sort(a,b)||b.timestamp-a.timestamp||a.id.localeCompare(b.id));
  }
  function renderPublicBetLedger(){
    const f=state.publicBetsFilters,select=(name,items)=>`<label>${esc(name)}<select class="bb-select" name="${name.toLowerCase()}" style="display:block;min-width:125px;">${items.map(([value,label])=>`<option value="${esc(value)}" ${String(f[name.toLowerCase()])===String(value)?'selected':''}>${esc(label)}</option>`).join('')}</select></label>`;
    let html=`<h3>Betting Ledger</h3><p style="color:var(--bb-text-muted);">Everyone’s bets, with the odds accepted when placed. Public viewing only. Manage your own bets in My Bets.</p>
      <form id="public-bets-filters" class="bb-card" style="display:flex;gap:10px;align-items:end;flex-wrap:wrap;">
      <label>Punter<input class="bb-input" name="punter" value="${esc(f.punter)}" placeholder="Search punter" style="display:block;max-width:200px;"></label>
      ${select('Status',[['ALL','All statuses'],['PENDING','Pending'],['WON','Won'],['LOST','Lost'],['VOID','Void'],['CASHED_OUT','Cashed out']])}
      ${select('Type',[['ALL','Singles and multis'],['SINGLE','Singles'],['MULTI','Multis']])}
      ${select('Round',[['ALL','All rounds'],['SEASON','Season / untimed'],...Array.from({length:26},(_,i)=>[String(i+1),'Round '+(i+1)])])}
      ${select('Sort',[['newest','Newest first'],['stake','Largest stake'],['return','Largest potential return']])}
      <button class="bb-btn" type="submit">Apply filters</button><button class="bb-btn ghost" type="button" id="refresh-public-bets">Refresh</button></form>`;
    if(state.publicBetsError)html+=`<p role="alert" style="color:#e5a18b;">Couldn’t refresh the ledger: ${esc(state.publicBetsError)}. Use Refresh to retry.${state.publicBets!==null?' The previous snapshot is shown below.':''}</p>`;
    if(state.publicBets===null)return html+`<p>${state.publicBetsError?'No betting records loaded.':'Loading betting records…'}</p>`;
    const rows=filteredPublicBets(),size=25,pages=Math.max(1,Math.ceil(rows.length/size)),page=Math.min(Math.max(1,state.publicBetsPage),pages);
    html+=`<p style="color:var(--bb-text-muted);">${rows.length} matching bet${rows.length===1?'':'s'} · Updated ${esc(fmtDate(state.publicBetsUpdated))}</p>`;
    if(state.publicBetsSkipped)html+=`<p role="status">${state.publicBetsSkipped} unavailable or incomplete record(s) could not be displayed.</p>`;
    if(!rows.length)return html+'<p>No bets match these filters.</p>';
    html+=rows.slice((page-1)*size,page*size).map(b=>{
      const settled=['WON','LOST','VOID','CASHED_OUT'].includes(b.status);
      return `<article class="bb-card" style="margin-bottom:12px;overflow-wrap:anywhere;">
        <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;"><strong>${esc(b.username)}</strong>${statusPill(b.status)}</div>
        <p style="color:var(--bb-text-muted);margin:6px 0;">${esc(fmtDate(b.timestamp))} · ${b.selections.length===1?'Single':b.selections.length+'-leg multi'}</p>
        ${b.selections.map(s=>`<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:7px 0;border-bottom:1px solid var(--bb-border);"><span>${esc(betSelectionLabel(s))}</span><span>${formatOdds(s.odds)}${b.selections.length>1?' · '+statusPill(s.result):''}</span></div>`).join('')}
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:12px;"><span>Stake <strong>${fmt(b.stake)}</strong></span><span>Accepted odds <strong>${formatOdds(b.combinedOdds)}</strong></span><span>Potential return <strong>${fmt(b.potentialReturn)}</strong></span>${settled?`<span>${b.status==='VOID'?'Refunded':'Paid return'} <strong>${fmt(displayedBetReturn(b))}</strong></span>`:''}</div>
      </article>`;
    }).join('');
    return html+`<div style="display:flex;gap:12px;align-items:center;justify-content:center;"><button class="bb-btn ghost" data-public-bets-page="${page-1}" ${page===1?'disabled':''}>Previous</button><span>Page ${page} of ${pages}</span><button class="bb-btn ghost" data-public-bets-page="${page+1}" ${page===pages?'disabled':''}>Next</button></div>`;
  }
  function renderMyBetsTab(){
    if(!state.user) return '<p style="color:#9a9a9a;">Log in to see your bets.</p>';
    const prefsCard = `<div class="bb-card" style="margin-bottom:1rem;">
        <h4 style="margin:0 0 8px;color:#9a9a9a;">Your preferences</h4>
        <label style="display:flex;align-items:flex-start;gap:8px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);cursor:pointer;">
          <input type="checkbox" id="tip-reminder-toggle" ${state.user.tipReminderEnabled?'checked':''} style="margin-top:2px;"/>
          <span>Flag it for me on the Tipping tab if I haven't submitted my tips for the week.</span>
        </label>
      </div>`;
    const txCard = `<div class="bb-card" style="margin-bottom:1rem;">
        <div data-toggle-tx-history style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;">
          <h4 style="margin:0;color:#9a9a9a;">Balance history</h4>
          <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">${state.txHistoryExpanded?'Hide \u25B4':'Show \u25BE'}</span>
        </div>
        ${state.txHistoryExpanded ? renderTxHistoryList() : ''}
      </div>`;
    const h = state.user.historicalRecord;
    const careerBox = (h && h.totalBets > 0) ? `
      <div class="bb-card" style="margin-bottom:1rem;">
        <div style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);font-weight:600;margin-bottom:8px;">Career record (carried over from previous seasons)</div>
        <div style="display:flex;gap:20px;flex-wrap:wrap;">
          <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Bets</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;">${h.totalBets}</div></div>
          <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Won</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;color:#4a9166;">${h.winningBets}</div></div>
          <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Lost</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;color:#a3402f;">${h.losingBets}</div></div>
          <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Void</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;">${h.voidBets}</div></div>
          <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Net</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;">${(h.winnings-h.losses+(h.cashOutReturn||0)-(h.cashOutStake||0))>=0?'+':''}${fmt(h.winnings-h.losses+(h.cashOutReturn||0)-(h.cashOutStake||0))}</div></div>
        </div>
      </div>` : '';
    const legacyBox = (state.user.legacyBestBets && state.user.legacyBestBets.length) ? `
      <div class="bb-card" style="margin-bottom:1rem;">
        <div style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);font-weight:600;margin-bottom:8px;">All-time best bets</div>
        ${state.user.legacyBestBets.map((b,i) => `
          <div style="padding:6px 0;${i<state.user.legacyBestBets.length-1?'border-bottom:1px solid #2a2a2a;':''}">
            <div style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${b.selections.map(s=>esc(betSelectionLabel(s))).join(', ')}</div>
            <div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#8a8a8a;">Stake ${fmt(b.stake)} @ ${b.combinedOdds.toFixed(2)} &rarr; won ${fmt(displayedBetReturn(b))}${b.season?' &mdash; '+esc(b.season):''}</div>
          </div>`).join('')}
      </div>` : '';
    if(state.myBets === null) return prefsCard + txCard + careerBox + legacyBox + '<p style="color:#9a9a9a;">Loading&hellip;</p>';
    const bets = state.myBets;
    if(!bets.length) return prefsCard + txCard + careerBox + legacyBox + '<p style="color:#9a9a9a;">No bets placed yet &mdash; head to any market tab and tap an outcome to get started.</p>';
    const pending = bets.filter(b=>(b.status||'PENDING')==='PENDING').length;
    const won = bets.filter(b=>b.status==='WON').length;
    const lost = bets.filter(b=>b.status==='LOST').length;
    const voided = bets.filter(b=>b.status==='VOID').length;
    const cashedOut = bets.filter(b=>b.status==='CASHED_OUT').length;
    const netFromSettled = bets.reduce((s,b)=>{
      if(b.status==='WON') return s + (displayedBetReturn(b) - b.stake);
      if(b.status==='LOST') return s - b.stake;
      if(b.status==='CASHED_OUT') return s + displayedBetReturn(b) - b.stake;
      return s;   // PENDING and VOID both net to 0 -- VOID refunds the stake, nothing gained or lost
    }, 0);
    return prefsCard + txCard + careerBox + legacyBox + `
      <div class="bb-card" style="margin-bottom:1rem;display:flex;gap:20px;flex-wrap:wrap;">
        <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Pending</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;">${pending}</div></div>
        <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Won</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;color:#4a9166;">${won}</div></div>
        <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Lost</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;color:#a3402f;">${lost}</div></div>
        <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Voided</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;">${voided}</div></div>
        <div><div style="color:#9a9a9a;">Cashed out</div><div style="font-size:24px;font-weight:600;">${cashedOut}</div></div>
        <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Net (settled bets)</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;">${netFromSettled>=0?'+':''}${fmt(netFromSettled)}</div></div>
      </div>
      <div class="bb-card" style="padding:0;overflow-x:auto;">
        <table class="bb-table">
          <thead><tr><th>Placed</th><th>Selections</th><th>Stake</th><th>Odds</th><th>Return / potential</th><th>Status</th></tr></thead>
          <tbody>
            ${bets.slice().sort((a,b)=>b.timestamp-a.timestamp).map(b => `
              <tr>
                <td>${fmtDate(b.timestamp)}</td>
                <td>${b.selections.map(s=>esc(betSelectionLabel(s))+' <span style="color:#8a8a8a;">('+formatOdds(s.odds)+')</span>').join('<br/>')}</td>
                <td>${fmt(b.stake)}</td>
                <td>${b.combinedOdds.toFixed(2)}</td>
                <td>${fmt(displayedBetReturn(b))}</td>
                <td>${statusPill(b.status || 'PENDING')}${renderCashoutControl(b)}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
      <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:10px;">
        Cash out is available for eligible ordinary singles before lockout when a current price is available.
        An accepted cash out closes the bet permanently. Offers expire after 30 seconds.
      </p>`;
  }

  // Pulls together every market a given team currently appears in, across
  // every tab, into one place. Reuses the exact same pick-id formats each
  // market already uses elsewhere, so a tap here behaves identically to
  // tapping the same outcome in its home tab -- same conflict checks, same
  // slip, no separate code path to keep in sync.
  function renderTeamSearchResults(team){
    if(!team || !ALL_TEAMS.includes(team)){
      return '<p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Type a team name and pick a suggestion.</p>';
    }
    function row(id, label, o){
      if(!o) return '';
      if(o.suspended){
        return `<div class="bb-outcome" style="opacity:0.5;cursor:default;"><span>${esc(label)}</span><span class="bb-odds" style="color:#9a9a9a;">suspended</span></div>`;
      }
      const selected = state.slip.some(s=>s.id===id);
      return `<div class="bb-outcome ${selected?'selected':''}" data-pick="${esc(id)}" data-team="${esc(team)}" data-odds="${o.odds}" data-label="${esc(team)} \u2014 ${esc(label)}">
        <span>${esc(label)}</span><span class="bb-odds">${formatOdds(o.odds)}</span></div>`;
    }
    let teamDiv = null;
    for(const div in H2H_DIVISIONS){ if(H2H_DIVISIONS[div].includes(team)) teamDiv = div; }
    let html = '';
    if(teamDiv){
      html += `<h4 style="color:#9a9a9a;margin:14px 0 6px;">${esc(teamDiv.replace(' (D1)',''))}</h4>`;
      for(const [key,label] of Object.entries(FUTURES.market_labels)){
        const o = (FUTURES.divisions[teamDiv][key]||[]).find(x=>x.team===team);
        html += row('FUT|'+teamDiv+'|'+key+'|'+team, label, o);
      }
    }
    html += `<h4 style="color:#9a9a9a;margin:14px 0 6px;">The Roddy</h4>`;
    for(const [key,label] of Object.entries(FUTURES.roddy_labels)){
      const o = (FUTURES.roddy[key]||[]).find(x=>x.team===team);
      html += row('FUT|RODDY|'+key+'|'+team, label, o);
    }
    html += `<h4 style="color:#9a9a9a;margin:14px 0 6px;">FA Cup</h4>`;
    for(const [key,label] of Object.entries(FUTURES.fa_cup_labels)){
      const o = (FUTURES.fa_cup_markets[key]||[]).find(x=>x.team===team);
      html += row('FACUP|'+key+'|'+team, label, o);
    }
    const inEcl = Object.values(FUTURES.ecl_markets||{}).some(list => list.some(x=>x.team===team));
    if(inEcl){
      html += `<h4 style="color:#9a9a9a;margin:14px 0 6px;">ECL</h4>`;
      for(const [key,label] of Object.entries(FUTURES.ecl_labels)){
        const o = (FUTURES.ecl_markets[key]||[]).find(x=>x.team===team);
        html += row('ECL|'+key+'|'+team, label, o);
      }
    }
    html += `<h4 style="color:#9a9a9a;margin:14px 0 6px;">Season specials</h4>`;
    html += row('SPECIALFIX|charity_relative|'+team, 'Most Charity (relative to conference)', SPECIAL_MARKETS.charity.find(x=>x.team===team));
    html += row('SPECIALFIX|philanthropy_relative|'+team, 'Most Philanthropy (relative to conference)', SPECIAL_MARKETS.philanthropy.find(x=>x.team===team));
    html += `<h4 style="color:#9a9a9a;margin:14px 0 6px;">Round ${state.currentRound}</h4>`;
    const extremes = computeRoundExtremes(state.currentRound);
    html += row('SPECIALFIX|win_round|R'+state.currentRound+'|'+team, 'To win Round '+state.currentRound, extremes.win.find(x=>x.team===team));
    html += row('SPECIALFIX|lose_round|R'+state.currentRound+'|'+team, 'To lose Round '+state.currentRound, extremes.lose.find(x=>x.team===team));
    return html;
  }

  function renderTeamSearchPanel(){
    if(!state.teamSearchOpen) return '';
    const matched = matchTeamName(state.teamSearchQuery);
    return `<div class="bb-card" style="margin-bottom:1rem;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Find a team's markets</strong>
        <span id="close-team-search" style="cursor:pointer;color:#9a9a9a;font-size:clamp(21px, calc(21px + 0.4vw), 24px);line-height:1;padding:10px;margin:-10px;display:inline-block;">&times;</span>
      </div>
      ${teamSearchInput('header-team-search', state.teamSearchQuery, 'Search for a team\u2026')}
      <div style="margin-top:4px;max-height:360px;overflow-y:auto;">${renderTeamSearchResults(matched)}</div>
    </div>`;
  }

  // Real standings computed from the actual schedule and REAL_RESULTS --
  // no precomputed table exists anywhere, so this derives it directly.
  // Points/tiebreak convention matches the simulation exactly (3/1/0,
  // ties broken by score-for not differential) for consistency with
  // every other ranking shown across the site.
  function computeDivisionStandings(div, throughRound = state.currentRound - 1){
    const teams = H2H_DIVISIONS[div] || [];
    const schedule = H2H_SCHEDULE[div] || [];
    const lastPlayed = throughRound;
    const table = {};
    teams.forEach(t => { table[t] = { team: t, played: 0, won: 0, drawn: 0, lost: 0, scoreFor: 0, scoreAgainst: 0, points: 0 }; });
    for(let r = 1; r <= Math.min(lastPlayed, schedule.length); r++){
      const pairs = schedule[r-1] || [];
      for(const [a, b] of pairs){
        if(a !== AVERAGE_TEAM && !table[a] || b !== AVERAGE_TEAM && !table[b]) continue;
        const sa = fixtureScore(a, b, r);
        const sb = fixtureScore(b, a, r);
        if(sa == null || sb == null) continue; // result not in yet
        if(table[a]){ table[a].played++; table[a].scoreFor += sa; table[a].scoreAgainst += sb; }
        if(table[b]){ table[b].played++; table[b].scoreFor += sb; table[b].scoreAgainst += sa; }
        if(sa > sb){ if(table[a]){ table[a].won++; table[a].points += 3; } if(table[b]) table[b].lost++; }
        else if(sb > sa){ if(table[b]){ table[b].won++; table[b].points += 3; } if(table[a]) table[a].lost++; }
        else {
          if(table[a]){ table[a].drawn++; table[a].points++; }
          if(table[b]){ table[b].drawn++; table[b].points++; }
        }
      }
    }
    return Object.values(table).sort((x,y) => y.points - x.points || y.scoreFor - x.scoreFor);
  }

  function findTeamDivision(teamName){
    for(const div in H2H_DIVISIONS){
      if(H2H_DIVISIONS[div].includes(teamName)) return div;
    }
    return null;
  }

  function allTeamsAlphabetical(){
    const seen = new Set();
    const all = [];
    Object.values(H2H_DIVISIONS).forEach(teams => teams.forEach(t => { if(!seen.has(t)){ seen.add(t); all.push(t); } }));
    return all.sort((a,b) => a.localeCompare(b));
  }

  function renderTeamDirectory(){
    const query = (state.teamDirectoryQuery || '').trim().toLowerCase();
    const all = allTeamsAlphabetical();
    const filtered = query ? all.filter(t => t.toLowerCase().includes(query)) : all;
    // Grouped by first letter, since the team list grows with the roster
    // otherwise -- letter headers give a quick visual anchor.
    const groups = {};
    filtered.forEach(t => {
      const letter = /[A-Z]/i.test(t[0]) ? t[0].toUpperCase() : '#';
      (groups[letter] = groups[letter] || []).push(t);
    });
    const letters = Object.keys(groups).sort();
    return `<div class="bb-card" style="margin-bottom:1rem;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <strong style="font-size:clamp(19px, calc(19px + 0.4vw), 22px);">All teams</strong>
          <span id="close-team-directory" style="cursor:pointer;color:var(--bb-text-muted);font-size:clamp(21px, calc(21px + 0.4vw), 24px);line-height:1;padding:10px;margin:-10px;display:inline-block;">&times;</span>
        </div>
        <input class="bb-input" id="team-directory-search" placeholder="Search for a team\u2026" value="${esc(state.teamDirectoryQuery||'')}" style="margin-bottom:10px;">
        ${!filtered.length ? '<p style="color:var(--bb-text-muted);font-size:clamp(18px, calc(18px + 0.4vw), 21px);">No teams match that search.</p>' : ''}
        <div style="max-height:520px;overflow-y:auto;">
        ${letters.map(letter => `
          <div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);font-weight:700;color:var(--bb-text-muted);text-transform:uppercase;letter-spacing:0.04em;padding:8px 4px 4px;">${esc(letter)}</div>
          ${groups[letter].map(t => `<div class="bb-tab" data-view-team-profile="${esc(t)}" style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;cursor:pointer;">
            ${teamLogo(t, 22)}<span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${esc(t)}</span>
            <span style="margin-left:auto;font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);">${esc((findTeamDivision(t)||'').replace(' (D1)',''))}</span>
          </div>`).join('')}
        `).join('')}
        </div>
      </div>`;
  }

  const TEAM_PROFILE_SUBTABS = [
    { key: 'OVERVIEW', label: 'Overview' },
    { key: 'RESULTS', label: 'Results' },
    { key: 'COMPETITIONS', label: 'Competitions' },
    { key: 'BILBBET', label: 'Bilbbet history' },
  ];

  function renderTeamProfile(teamName){
    const div = findTeamDivision(teamName);
    if(!div){
      return `<div class="bb-card"><p style="color:var(--bb-text-muted);">Couldn't find that team.</p></div>`;
    }
    const tabs = `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:1rem;">
        ${TEAM_PROFILE_SUBTABS.map(s => `<div class="bb-tab ${state.teamProfileSubTab===s.key?'active':''}" data-team-profile-subtab="${s.key}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">${esc(s.label)}</div>`).join('')}
      </div>`;
    const header = `<div class="bb-card" style="margin-bottom:1rem;display:flex;align-items:center;gap:12px;">
        <button class="bb-btn ghost" id="team-profile-back" style="padding:6px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">&larr;</button>
        ${teamLogo(teamName, 44)}
        <div>
          <div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:700;">${esc(teamName)}</div>
          <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:var(--bb-text-muted);">${esc(div.replace(' (D1)',''))}</div>
        </div>
      </div>`;
    let body;
    if(state.teamProfileSubTab === 'RESULTS') body = renderTeamProfileResults(teamName, div);
    else if(state.teamProfileSubTab === 'COMPETITIONS') body = renderTeamProfileCompetitions(teamName, div);
    else if(state.teamProfileSubTab === 'BILBBET') body = renderTeamProfileBilbbetHistory(teamName);
    else body = renderTeamProfileOverview(teamName, div);
    return header + tabs + body;
  }

  function renderTeamProfileOverview(teamName, div){
    const lastPlayed = state.currentRound - 1;
    const marketRows = FUTURES.divisions[div] || {};
    const oddsFor = (marketKey) => {
      const e = (marketRows[marketKey] || []).find(x => x.team === teamName);
      return e ? (e.suspended ? 'suspended' : formatOdds(e.odds)) : null;
    };
    const isEliza = div.startsWith('ELIZA');
    const isDiv3 = div.startsWith('DIVISION 3');
    const oddsBlock = [
      ['Win division', oddsFor('win_div_pct')],
      ['Top 3 finish', oddsFor('top3_pct')],
      !isEliza ? ['Promotion', oddsFor('promotion_pct')] : null,
      (isEliza || !isDiv3) ? ['Relegation', oddsFor('relegation_pct')] : null,
      isDiv3 ? ['Bottom 3 finish', oddsFor('bottom3_pct')] : null,
      ['Wooden spoon', oddsFor('wooden_spoon_pct')],
    ].filter(Boolean).filter(([,v]) => v !== null);
    const oddsHtml = `<div class="bb-card" style="margin-bottom:10px;">
        <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${esc(div.replace(' (D1)',''))} betting markets</strong>
        <div style="margin-top:8px;">
          ${oddsBlock.map(([label, val]) => `<div style="display:flex;justify-content:space-between;padding:4px 0;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">
              <span style="color:var(--bb-text-muted);">${esc(label)}</span><span style="font-weight:600;${val==='suspended'?'color:var(--bb-text-muted);':''}">${esc(val)}</span>
            </div>`).join('')}
        </div>
      </div>`;
    const standingsHtml = lastPlayed < 1
      ? `<div class="bb-card"><p style="color:var(--bb-text-muted);margin:0;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Season hasn't started yet \u2014 standings will appear once Round 1 is played.</p></div>`
      : (() => {
          const standings = computeDivisionStandings(div);
          const rank = standings.findIndex(r => r.team === teamName) + 1;
          const row = standings[rank - 1];
          return `<div class="bb-card">
              <div style="display:flex;gap:20px;flex-wrap:wrap;margin-bottom:14px;">
                <div><div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);text-transform:uppercase;">Position</div><div style="font-size:clamp(23px, calc(23px + 0.4vw), 26px);font-weight:700;">${rank} <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:var(--bb-text-muted);font-weight:400;">of ${standings.length}</span></div></div>
                <div><div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);text-transform:uppercase;">Points</div><div style="font-size:clamp(23px, calc(23px + 0.4vw), 26px);font-weight:700;">${row.points}</div></div>
                <div><div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);text-transform:uppercase;">Record</div><div style="font-size:clamp(23px, calc(23px + 0.4vw), 26px);font-weight:700;">${row.won}-${row.drawn}-${row.lost}</div></div>
              </div>
              <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:var(--bb-text-muted);">Played ${row.played} &middot; Score for ${row.scoreFor} &middot; Score against ${row.scoreAgainst}</div>
            </div>`;
        })();
    return oddsHtml + standingsHtml +
      `<div style="margin-top:10px;"><span id="team-profile-view-markets" data-team="${esc(teamName)}" style="cursor:pointer;color:var(--bb-accent);font-size:clamp(17px, calc(17px + 0.4vw), 20px);">View this team's betting markets &rarr;</span></div>`;
  }

  function renderTeamProfileResults(teamName, div){
    const lastPlayed = state.currentRound - 1;
    if(lastPlayed < 1){
      return `<div class="bb-card"><p style="color:var(--bb-text-muted);margin:0;">No results yet this season.</p></div>`;
    }
    const schedule = H2H_SCHEDULE[div] || [];
    const rows = [];
    for(let r = 1; r <= Math.min(lastPlayed, schedule.length); r++){
      const pairs = schedule[r-1] || [];
      const match = pairs.find(([a,b]) => a === teamName || b === teamName);
      if(!match) continue;
      const opponent = match[0] === teamName ? match[1] : match[0];
      const yourScore = REAL_RESULTS[teamName] && REAL_RESULTS[teamName][r-1];
      const oppScore = fixtureScore(opponent, teamName, r);
      if(yourScore == null || oppScore == null) continue;
      const outcome = yourScore > oppScore ? 'W' : (yourScore < oppScore ? 'L' : 'D');
      rows.push({ round: r, opponent, yourScore, oppScore, outcome });
    }
    if(!rows.length){
      return `<div class="bb-card"><p style="color:var(--bb-text-muted);margin:0;">No results in yet.</p></div>`;
    }
    const outcomeColor = o => o === 'W' ? 'var(--bb-ok)' : (o === 'L' ? 'var(--bb-danger)' : 'var(--bb-text-muted)');
    return `<div class="bb-card" style="padding:0;overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:clamp(19px, calc(19px + 0.4vw), 22px);">
          <thead><tr style="border-bottom:2px solid var(--bb-border-light);">
            <th style="text-align:left;padding:8px 14px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);text-transform:uppercase;">Rd</th>
            <th style="text-align:left;padding:8px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);text-transform:uppercase;">Opponent</th>
            <th style="text-align:right;padding:8px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);text-transform:uppercase;">Score</th>
            <th style="text-align:center;padding:8px 14px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);text-transform:uppercase;">Result</th>
          </tr></thead>
          <tbody>${rows.slice().reverse().map((r,i) => `<tr style="border-bottom:1px solid var(--bb-border);${i%2===1?'background:var(--bb-card-bg-alt);':''}">
              <td style="padding:8px 14px;color:var(--bb-text-muted);">${r.round}</td>
              <td style="padding:8px 8px;">${compactTeamLabel(r.opponent)}</td>
              <td style="padding:8px 8px;text-align:right;font-variant-numeric:tabular-nums;">${r.yourScore} &ndash; ${r.oppScore}</td>
              <td style="padding:8px 14px;text-align:center;font-weight:700;color:${outcomeColor(r.outcome)};">${r.outcome}</td>
            </tr>`).join('')}</tbody>
        </table>
      </div>`;
  }

  function renderTeamProfileCompetitions(teamName, div){
    const sections = [];
    // League table position/points is on the Overview tab already -- this
    // tab is specifically about the CUP competitions (FA Cup / ECL),
    // since that's what "status in each competition" mainly means beyond
    // the league table itself.
    const inEcl = (FUTURES.ecl_field || []).includes(teamName);
    const faCupOdds = {};
    Object.entries(FUTURES.fa_cup_markets || {}).forEach(([market, rows]) => {
      const e = rows.find(x => x.team === teamName);
      if(e) faCupOdds[market] = e;
    });
    sections.push(`<div class="bb-card" style="margin-bottom:10px;">
        <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">FA Cup</strong>
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:var(--bb-text-muted);margin:4px 0 8px;">Every team enters the FA Cup. Round-by-round elimination tracking isn't available until real results start coming in \u2014 these are their current chances at each stage.</p>
        ${Object.entries(FA_CUP_LABELS_FOR_PROFILE).map(([key, label]) => faCupOdds[key] ? `<div style="display:flex;justify-content:space-between;padding:3px 0;font-size:clamp(18px, calc(18px + 0.4vw), 21px);"><span style="color:var(--bb-text-muted);">${esc(label)}</span><span>${faCupOdds[key].suspended?'suspended':formatOdds(faCupOdds[key].odds)}</span></div>` : '').join('')}
      </div>`);
    if(inEcl){
      const eclOdds = {};
      Object.entries(FUTURES.ecl_markets || {}).forEach(([market, rows]) => {
        const e = rows.find(x => x.team === teamName);
        if(e) eclOdds[market] = e;
      });
      sections.push(`<div class="bb-card">
          <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">ECL</strong>
          <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:var(--bb-text-muted);margin:4px 0 8px;">One of 12 teams in this season's ECL field.</p>
          ${Object.entries(ECL_LABELS_FOR_PROFILE).map(([key, label]) => eclOdds[key] ? `<div style="display:flex;justify-content:space-between;padding:3px 0;font-size:clamp(18px, calc(18px + 0.4vw), 21px);"><span style="color:var(--bb-text-muted);">${esc(label)}</span><span>${eclOdds[key].suspended?'suspended':formatOdds(eclOdds[key].odds)}</span></div>` : '').join('')}
        </div>`);
    } else {
      sections.push(`<div class="bb-card"><p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:var(--bb-text-muted);margin:0;">Not in this season's ECL field.</p></div>`);
    }
    return sections.join('');
  }
  const FA_CUP_LABELS_FOR_PROFILE = { reach_r32_pct: 'Reach Round of 32', reach_r16_pct: 'Reach Round of 16', reach_qf_pct: 'Reach Quarter-Final', reach_sf_pct: 'Reach Semi-Final', reach_final_pct: 'Reach Final', win_pct: 'Win the FA Cup' };
  const ECL_LABELS_FOR_PROFILE = { reach_knockout_pct: 'Reach Knockout Stage', reach_sf_pct: 'Reach Semi-Final', reach_final_pct: 'Reach Final', win_pct: 'Win the ECL' };

  function renderTeamProfileBilbbetHistory(teamName){
    if(state.teamProfileBilbbetData === undefined || state.teamProfileBilbbetData === null || state.teamProfileBilbbetData.forTeam !== teamName){
      loadTeamProfileBilbbetHistory(teamName); // async -- fires off the fetch, this render shows a loading state
      return `<div class="bb-card"><p style="color:var(--bb-text-muted);margin:0;">Loading&hellip;</p></div>`;
    }
    const d = state.teamProfileBilbbetData;
    if(d.error)return `<div class="bb-card" role="alert"><p>Betting history could not be loaded: ${esc(d.error)}</p><button class="bb-btn ghost" id="retry-profile-bets">Retry betting history</button></div>`;
    if(!d.user){
      return `<div class="bb-card"><p style="color:var(--bb-text-muted);margin:0;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">No bilbbet account registered under "${esc(teamName)}" yet.</p></div>`;
    }
    return `<div class="bb-card" style="margin-bottom:10px;display:flex;gap:20px;flex-wrap:wrap;">
        <div><div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);text-transform:uppercase;">Clam balance</div><div style="font-size:clamp(23px, calc(23px + 0.4vw), 26px);font-weight:700;">${fmt(d.user.balance)}</div></div>
        ${d.tipping?`<div><div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);text-transform:uppercase;">Tips this season</div><div style="font-size:clamp(23px, calc(23px + 0.4vw), 26px);font-weight:700;">${fmtCorrect(d.tipping.correct)}/${d.tipping.total}</div></div>
        <div><div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);text-transform:uppercase;">Odds points</div><div style="font-size:clamp(23px, calc(23px + 0.4vw), 26px);font-weight:700;">${d.tipping.oddsPoints.toFixed(2)}</div></div>`:'<p style="color:var(--bb-text-muted);">Tipping totals are unavailable for this view.</p>'}
      </div>
      <div class="bb-card" style="padding:0;overflow:hidden;">
        ${d.warning?`<p role="status" style="padding:8px 14px;">${esc(d.warning)}</p>`:''}
        <div style="padding:12px 14px 6px;"><strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Recent bets</strong></div>
        ${!d.bets.length ? `<p style="color:var(--bb-text-muted);font-size:clamp(18px, calc(18px + 0.4vw), 21px);padding:0 14px 14px;">${d.warning?'No matching bets in the available records.':'No bets placed yet.'}</p>` :
          d.bets.slice(0,10).map((b,i) => `<div style="padding:8px 14px;${i<Math.min(d.bets.length,10)-1?'border-bottom:1px solid var(--bb-border);':''}font-size:clamp(18px, calc(18px + 0.4vw), 21px);display:flex;justify-content:space-between;">
            <span style="color:var(--bb-text-muted);">${b.selections.map(s=>esc(betSelectionLabel(s))).join('<br>')}</span>
            <span>${fmt(b.stake)} @ ${formatOdds(b.combinedOdds)} <span style="color:var(--bb-text-muted);">(${esc(b.status)})</span></span>
          </div>`).join('')}
      </div>`;
  }
  function profileAccountTeamId(account){
    const rows=DATA.admin_teams||[],id=value=>String(value).padStart(3,'0');
    const explicit=account.teamId??account.team_id;
    if(explicit!=null)return rows.some(t=>id(t.id)===id(explicit))?id(explicit):null;
    const names=t=>[t.name,t.prev_names,...String(t.prev_names||'').split(',')].filter(Boolean);
    const exact=s=>String(s||'').trim().toUpperCase();
    let matches=rows.filter(t=>exact(t.name)===exact(account.username));
    if(!matches.length)matches=rows.filter(t=>names(t).some(n=>exact(n)===exact(account.username)));
    if(!matches.length){
      // Legacy punctuation/case and an optional standalone FC suffix only.
      // Check the entire registry; never guess between two teams.
      const loose=s=>exact(s).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^A-Z0-9]+/g,' ').trim().replace(/\s+FC$/,'');
      const key=loose(account.username);
      if(key)matches=rows.filter(t=>names(t).some(n=>loose(n)===key));
    }
    const ids=[...new Set(matches.map(t=>id(t.id)))];return ids.length===1?ids[0]:null;
  }
  const profileHistoryLoads=new Set();
  async function loadTeamProfileBilbbetHistory(teamName){
    if(profileHistoryLoads.has(teamName))return;
    profileHistoryLoads.add(teamName);
    try{
      const teamId=profileAccountTeamId({username:teamName});
      if(!teamId)throw new Error('Team identity is ambiguous or unavailable.');
      const indexes=await secureRead(['bilbbet2_users_index','bilbbet2_all_bets_index']);
      const users=indexes.bilbbet2_users_index??[],ids=indexes.bilbbet2_all_bets_index??[];
      if(!Array.isArray(users)||!Array.isArray(ids))throw new Error('Betting indexes could not be read.');
      const profiles=(await sgetMany([...new Set(users.map(u=>String(u).toLowerCase()))].map(u=>'bilbbet2_user:'+u))).filter(Boolean);
      const accounts=profiles.filter(u=>profileAccountTeamId(u)===teamId);
      if(accounts.length>1)throw new Error('Multiple accounts match this team; an admin needs to check their team links.');
      const user=accounts[0]||null,username=user?.username;
      const raw=user?await sgetMany([...new Set(ids)].map(id=>'bilbbet2_bet:'+id)):[];
      const matches=raw.filter(b=>b&&(profileAccountTeamId(b)===teamId||
        (b.teamId==null&&b.team_id==null&&String(b.username).toLowerCase()===String(username).toLowerCase())));
      const projected=matches.map(publicBetRecord),bets=projected.filter(Boolean);
      const warning=raw.some(b=>!b)||projected.some(b=>!b)?'Some betting records are unavailable; this history may be incomplete.':'';
      bets.sort((a,b)=>b.timestamp-a.timestamp||a.id.localeCompare(b.id));
      let tipping=null;
      if(user&&state.user&&state.currentRound>1){
        try{
          const totals=await computeTippingTotals('ALL',1,state.currentRound-1);
          const record=Object.entries(totals).find(([name])=>String(name).toLowerCase()===String(username).toLowerCase());
          tipping=record?.[1]||{correct:0,total:0,oddsPoints:0};
        }catch(error){/* Tipping reads must not hide otherwise public bets. */}
      }
      if(state.viewingTeamProfile!==teamName)return;
      state.teamProfileBilbbetData={forTeam:teamName,user,bets,tipping,warning};
    }catch(error){
      if(state.viewingTeamProfile!==teamName)return;
      state.teamProfileBilbbetData={forTeam:teamName,error:error.message||'Could not read betting history.'};
    }finally{profileHistoryLoads.delete(teamName);if(state.viewingTeamProfile===teamName)render();}
  }

  function renderRoundExtremeMarket(kind){
    // kind: 'win_round' (highest scorer) or 'lose_round' (lowest scorer)
    const label = kind === 'win_round' ? 'To win Round' : 'To lose Round';
    const sublabel = kind === 'win_round' ? 'highest scorer' : 'lowest scorer';
    const round = state.specialsRound;
    const searchId = kind === 'win_round' ? 'special-win-round' : 'special-lose-round';
    const selectedTeam = state.specialsSelection[kind];

    let html = `<div class="bb-card" style="margin-bottom:10px;">
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
        <div style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);font-weight:600;">${label} ${round} (${sublabel})</div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Round</span>
          <select class="bb-select" data-specials-round-picker style="width:150px;">${roundOptions(round)}</select>
        </div>
      </div>`;

    if(isRoundBlocked(round)){
      const msg = round < state.currentRound
        ? '\u{1F512} This round has already been played &mdash; betting closed.'
        : '\u{1F512} Betting is closed for this round right now &mdash; hidden until it reopens.';
      html += `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">${msg}</p></div>`;
      return html;
    }

    const outcomes = computeRoundExtremes(round)[kind === 'win_round' ? 'win' : 'lose'];
    const pickPrefix = 'SPECIALFIX|'+kind+'|R'+round;

    html += teamSearchInput(searchId, selectedTeam, 'Search for a team\u2026');
    if(selectedTeam){
      const o = outcomes.find(x => x.team === selectedTeam);
      if(!o){
        html += `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-top:8px;">No match for that team name.</p>`;
      } else if(o.suspended){
        html += `<div class="bb-outcome" style="opacity:0.5;cursor:default;margin-top:8px;"><span>${esc(selectedTeam)}</span><span class="bb-odds" style="color:#9a9a9a;">suspended</span></div>`;
      } else {
        const id = pickPrefix+'|'+selectedTeam;
        const isSelected = state.slip.some(s=>s.id===id);
        html += `<div class="bb-outcome ${isSelected?'selected':''}" data-pick="${esc(id)}" data-team="${esc(selectedTeam)}" data-odds="${o.odds}" data-label="${esc(selectedTeam)} \u2014 ${label} ${round}" style="margin-top:8px;">
          <span>${esc(selectedTeam)}</span><span class="bb-odds">${formatOdds(o.odds)}</span></div>`;
      }
    }

    const expanded = state.specialsExtremeExpanded === kind;
    html += `<button class="bb-btn ghost" data-toggle-extreme-list="${kind}" style="margin-top:10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 12px;">${expanded ? 'Hide full list \u25b4' : 'Show every team in odds order \u25be'}</button>`;

    if(expanded){
      html += `<div style="margin-top:10px;max-height:400px;overflow-y:auto;">` + outcomes.map(o => {
        if(o.suspended){
          return `<div class="bb-outcome" style="opacity:0.5;cursor:default;"><span>${esc(o.team)}</span><span class="bb-odds" style="color:#9a9a9a;">suspended</span></div>`;
        }
        const id = pickPrefix+'|'+o.team;
        const isSelected = state.slip.some(s=>s.id===id);
        return `<div class="bb-outcome ${isSelected?'selected':''}" data-pick="${esc(id)}" data-team="${esc(o.team)}" data-odds="${o.odds}" data-label="${esc(o.team)} \u2014 ${label} ${round}">
          <span>${esc(o.team)}</span><span class="bb-odds">${formatOdds(o.odds)}</span></div>`;
      }).join('') + `</div>`;
    }

    html += `</div>`;
    return html;
  }

  function fixedSpecialDropdown(pickPrefix, marketLabel, outcomes, selectedTeam, selectId){
    const kind = pickPrefix.split('|')[1]; // 'charity' or 'philanthropy' -- reuses the same toggle-list click handler as win_round/lose_round, which reads this generically off the button's data attribute
    let odds_row = '';
    if(selectedTeam){
      const o = outcomes.find(x => x.team === selectedTeam);
      if(!o){
        odds_row = `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-top:8px;">No match for that team name.</p>`;
      } else if(o.suspended){
        odds_row = `<div class="bb-outcome" style="opacity:0.5;cursor:default;margin-top:8px;">
          <span>${esc(selectedTeam)}</span><span class="bb-odds" style="color:#9a9a9a;">suspended</span></div>`;
      } else {
        const id = pickPrefix + '|' + selectedTeam;
        const selected = state.slip.some(s=>s.id===id);
        odds_row = `<div class="bb-outcome ${selected?'selected':''}" data-pick="${esc(id)}" data-team="${esc(selectedTeam)}" data-odds="${o.odds}" data-label="${esc(selectedTeam)} \u2014 ${esc(marketLabel)}" style="margin-top:8px;">
          <span>${esc(selectedTeam)}</span><span class="bb-odds">${formatOdds(o.odds)}</span></div>`;
      }
    }
    const expanded = state.specialsExtremeExpanded === kind;
    let listHtml = `<button class="bb-btn ghost" data-toggle-extreme-list="${kind}" style="margin-top:10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 12px;">${expanded ? 'Hide full list \u25b4' : 'Show every team in odds order \u25be'}</button>`;
    if(expanded){
      listHtml += `<div style="margin-top:10px;max-height:400px;overflow-y:auto;">` + outcomes.map(o => {
        if(o.suspended){
          return `<div class="bb-outcome" style="opacity:0.5;cursor:default;"><span>${esc(o.team)}</span><span class="bb-odds" style="color:#9a9a9a;">suspended</span></div>`;
        }
        const id = pickPrefix + '|' + o.team;
        const isSelected = state.slip.some(s=>s.id===id);
        return `<div class="bb-outcome ${isSelected?'selected':''}" data-pick="${esc(id)}" data-team="${esc(o.team)}" data-odds="${o.odds}" data-label="${esc(o.team)} \u2014 ${esc(marketLabel)}">
          <span>${esc(o.team)}</span><span class="bb-odds">${formatOdds(o.odds)}</span></div>`;
      }).join('') + `</div>`;
    }
    return `<div class="bb-card" style="margin-bottom:10px;">
      <div style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);font-weight:600;margin-bottom:8px;">${esc(marketLabel)}</div>
      ${teamSearchInput(selectId, selectedTeam)}
      ${odds_row}
      ${listHtml}
    </div>`;
  }

  function d1DroughtDays(history,referenceDate){
    const valid=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'));
    if(!history||![history.last_win_window_start,history.last_win_window_end,referenceDate].every(valid))return null;
    const start=Date.parse(history.last_win_window_start+'T00:00:00Z'),end=Date.parse(history.last_win_window_end+'T00:00:00Z'),ref=Date.parse(referenceDate+'T00:00:00Z');
    if(end<start||ref<end)return null;
    return {min:Math.floor((ref-end)/86400000),max:Math.floor((ref-start)/86400000)};
  }
  function renderD1DroughtTracker(teamA,teamB,round){
    const team=streakTeam('002')?.name,div='ELIZA CUP (D1)';
    if(!team||![teamA,teamB].includes(team))return '';
    const through=Math.min(Number(round)-1,Number(state.currentRound)-1,26);
    if(through<1)return '';
    const records=streakHistory(div,through),rec=records?.[team];
    if(!rec)return ''; // Never extend a drought across missing/unconfirmed results.
    let winless=0;
    for(let r=through;r>=1;r--){
      const pair=(H2H_SCHEDULE[div]?.[r-1]||[]).find(p=>p.includes(team));
      if(!pair)return '';
      const opponent=pair.find(t=>t!==team),own=REAL_RESULTS[team]?.[r-1],other=REAL_RESULTS[opponent]?.[r-1];
      if(!Number.isFinite(own)||!Number.isFinite(other))return '';
      if(own>other)break;
      winless++;
    }
    const history=DATA.roster_rules?.d1_drought_history?.['002'];
    const carry=history?.carry_into_season===DATA.roster_rules?.season&&rec.won===0&&rec.played===through&&
      Number.isInteger(history.carry_in_winless_games)&&history.carry_in_winless_games>=0?history.carry_in_winless_games:0;
    const message=winless ? (winless+carry)+' D1 '+(winless+carry===1?'game':'games')+' without a win' : 'D1 drought broken';
    const seasonRecord=rec.lost+' '+(rec.lost===1?'loss':'losses')+', '+rec.drawn+' '+(rec.drawn===1?'draw':'draws')+
      (rec.won?', '+rec.won+' '+(rec.won===1?'win':'wins'):'');
    let historical='';
    if(history&&rec.won===0){
      const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Australia/Sydney',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      const days=d1DroughtDays(history,today);
      if(days)historical='<div style="font-size:1.1em;font-weight:700;margin:4px 0;">'+days.min+'+ days since last D1 win</div>';
    }
    return '<div style="background:#172536;border:1px solid #40566c;border-radius:8px;padding:10px;margin:8px 0;color:#e1eaf3;"><strong>'+esc(team)+' · D1 win drought</strong>'+historical+'<div>'+esc(message)+'</div><div>This season: '+esc(seasonRecord)+'</div><small>Through Round '+through+'</small></div>';
  }

  function streakTeam(teamId){
    return (DATA.admin_teams||[]).find(t=>String(t.id).padStart(3,'0')===String(teamId).padStart(3,'0'));
  }
  function streakHistory(div,through){
    const teams=H2H_DIVISIONS[div]||[],first=div==='ELIZA CUP (D1)'?1:2,last=div==='ELIZA CUP (D1)'?26:23;
    for(let r=first;r<=Math.min(through,last);r++)if(!divisionFixtureConfirmed(div,r))return null;
    return window.BilbbetStreaks.history(teams,H2H_SCHEDULE[div]||[],REAL_RESULTS,through,first,last);
  }
  function streakMarkets(){
    const output=[],basis=Number(state.currentRound);
    for(const [div,teams] of Object.entries(H2H_DIVISIONS)){
      const last=div==='ELIZA CUP (D1)'?26:23;
      if(basis>last||!availableDivision(div))continue;
      const records=streakHistory(div,basis-1);
      if(!records)continue;
      for(const team of teams){
        const rec=records[team];if(!rec.played)continue;
        const row=(DATA.admin_teams||[]).find(t=>t.name===team);if(!row)continue;
        for(const kind of ['LOSS','WIN']){
          if(kind==='LOSS'?rec.lost>0:rec.won>0)continue;
          output.push({team,teamId:String(row.id).padStart(3,'0'),division:div,kind,basis,last,record:rec});
        }
      }
    }
    return output;
  }
  function streakOutcomes(market){
    const {kind,team,teamId,division,basis,last}=market;
    const rows=window.BilbbetStreaks.forecast(kind,team,H2H_SCHEDULE[division],basis,last,(pair,round)=>{
      if(!divisionFixtureConfirmed(division,round))return NaN;
      const m=getFixtureMarkets(division,round).find(m=>m.teamA===pair[0]&&m.teamB===pair[1]);
      if(!m)return NaN;
      const own=team===m.teamA;
      return (kind==='WIN'?(own?m.aWinPct:m.bWinPct):(own?m.bWinPct:m.aWinPct))/100;
    });
    return rows.map(row=>{
      const target=row.round===null?'NEVER':'R'+row.round;
      const label=team+' · '+(kind==='LOSS'?'First league loss':'First league win')+' · '+(row.round===null?'None through Round '+last:'Round '+row.round)+' ('+division+')';
      return {...row,id:'STREAK|'+kind+'|'+teamId+'|R'+basis+'|'+target,label,
        price:row.probability>0?toOdds(row.probability*100):{suspended:true}};
    });
  }
  function streakResult(id){
    const p=id.split('|');
    if(p.length!==5||!['WIN','LOSS'].includes(p[1])||!/^R\d+$/.test(p[3])||!(p[4]==='NEVER'||/^R\d+$/.test(p[4])))return null;
    const team=streakTeam(p[2])?.name;if(!team)return null;
    const div=findTeamDivision(team);if(!div)return null;
    const last=div==='ELIZA CUP (D1)'?26:23,first=div==='ELIZA CUP (D1)'?1:2;
    const basis=Number(p[3].slice(1)),target=p[4]==='NEVER'?null:Number(p[4].slice(1));
    if(basis<first||basis>last||target!==null&&(target<basis||target>last))return null;
    let through=first-1,records=null;
    for(let r=first;r<=last;r++){
      if(!ROUND_DATES[r]||Date.now()<sydneyKickoffUTC(ROUND_DATES[r]))break;
      const next=streakHistory(div,r);if(!next)break;
      through=r;records=next;
    }
    const rec=records?.[team];if(!rec)return null;
    const event=p[1]==='WIN'?rec.firstWin:rec.firstLoss;
    if(event!==null&&event<basis)return null; // Retrospective score corrections require manual review.
    return window.BilbbetStreaks.result(p[1],target,rec,through,last);
  }
  function streakTeamTag(teamId){
    return String(DATA.roster_rules?.streak_team_tags?.[String(teamId).padStart(3,'0')]||'');
  }
  function renderStreakSpecials(){
    const markets=streakMarkets();
    let html='<p>League games only. Draws preserve either streak. Singles only; every option closes at the next league lockout.</p>';
    if(state.user?.isAdmin)html+='<button class="bb-btn ghost" id="publish-streak-prices" style="margin-bottom:12px;">Publish / refresh special prices</button>';
    const selectedKind=state.streakKind==='LOSS'?'LOSS':'WIN';
    html+='<div role="tablist" aria-label="First win or loss" style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0;">'+['WIN','LOSS'].map(kind=>'<button role="tab" aria-selected="'+(selectedKind===kind)+'" class="bb-btn '+(selectedKind===kind?'':'ghost')+'" data-streak-kind="'+kind+'">'+(kind==='WIN'?'First Win':'First Loss')+' ('+markets.filter(m=>m.kind===kind).length+')</button>').join('')+'</div>';
    if(!markets.length)return html+'<p>No eligible completed-round streaks are available. Missing or unconfirmed results must be resolved before a market opens.</p>';
    if(!markets.some(m=>m.kind===selectedKind))html+='<p>No eligible '+(selectedKind==='WIN'?'winless':'unbeaten')+' teams remain.</p>';
    for(const kind of (collectingTrustedPrices?['LOSS','WIN']:[selectedKind])){
      const group=markets.filter(m=>m.kind===kind);if(!group.length)continue;
      html+='<h4 style="margin:18px 0 10px;">'+(kind==='LOSS'?'Unbeaten · first league loss':'Winless · first league win')+'</h4>';
      html+=categoryPauseControl('STREAK|'+kind,kind==='LOSS'?'all first-loss specials':'all first-win specials');
      html+='<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:12px;align-items:start;">';
      html+=group.map(market=>{
        const rec=market.record,tag=streakTeamTag(market.teamId);
        const rows=collectingTrustedPrices?streakOutcomes(market):[...Array.from({length:market.last-market.basis+1},(_,i)=>market.basis+i),null].map(round=>{
          const target=round===null?'NEVER':'R'+round,id='STREAK|'+market.kind+'|'+market.teamId+'|R'+market.basis+'|'+target,q=trustedPrices.get(id);
          const label=market.team+' · First league '+kind.toLowerCase()+' · '+(round===null?'None through Round '+market.last:'Round '+round)+' ('+market.division+')';
          return {id,round,label:q?.label||label,price:{odds:Number(q?.odds),suspended:q?.bettable===false}};
        });
        const rowHtml=row=>{
          const price=!collectingTrustedPrices&&!trustedPrices.has(row.id)?'<span style="color:#aebdca;font-size:14px;">Awaiting publication</span>':priceOnlyButton(row.id,row.label,row.price);
          const days=market.teamId==='002'&&row.round!==null?d1DroughtDays(DATA.roster_rules?.d1_drought_history?.['002'],ROUND_DATES[row.round]):null;
          const roundLabel=row.round===null?'No '+kind.toLowerCase()+' this season':'Round '+row.round+(days?' ('+days.min+')':'');
          const dayHint=days?' title="Projected days without a D1 win at this round’s scheduled start, counted from the end of the recorded last-win window ('+esc(DATA.roster_rules.d1_drought_history['002'].last_win_window_end)+')."':'';
          return '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 0;border-top:1px solid #344253;"><span'+dayHint+'>'+esc(roundLabel)+'</span><span style="min-width:90px;text-align:right;">'+price+'</span></div>';
        };
        const near=rows.filter(r=>r.round!==null).slice(0,3),later=rows.filter(r=>r.round!==null).slice(3),never=rows.find(r=>r.round===null);
        let card='<div class="bb-card" style="margin:0;padding:14px;background:#152132;border:1px solid #344253;min-width:0;"><strong>'+esc(market.team)+'</strong><div style="color:#aebdca;font-size:14px;margin:4px 0;">'+esc(market.division)+' · '+rec.won+'W / '+rec.drawn+'D / '+rec.lost+'L</div>';
        if(tag)card+='<p style="color:#c4d1df;font-style:italic;margin:6px 0 12px;">'+esc(tag)+'</p>';
        card+=near.map(rowHtml).join('');
        if(never)card+=rowHtml(never);
        if(later.length)card+='<details style="margin-top:10px;"><summary style="cursor:pointer;color:#c4d1df;">Later rounds ('+later.length+')</summary>'+later.map(rowHtml).join('')+'</details>';
        if(market.teamId==='002')card+='<details style="margin-top:10px;"><summary style="cursor:pointer;color:#c4d1df;">Jarvis drought watch</summary>'+renderD1DroughtTracker(market.team,'',market.basis)+'</details>';
        return card+'</div>';
      }).join('')+'</div>';
    }
    return html+'<p style="color:#aebdca;font-size:14px;margin-top:12px;">“No win/loss this season” means through the last regular-season round; cups and finals do not count. Prices update after confirmed results.</p>';
  }

  function specialsSubTabBar(){
    const TABS = [
      {key:'round', label:'Round Specials'},
      {key:'season', label:'Season Specials'},
      {key:'streaks', label:'Unbeaten &amp; Winless'},
      {key:'novelty', label:'Novelty &amp; Suggestions'},
    ];
    // Round/Season specials both expose team and division info (leading/
    // trailing a round, charity/philanthropy dropdowns) -- hidden behind
    // the same curtain as Futures/H2H/Tipping until divisions are public.
    // Novelty stays available since it's admin one-offs and community
    // suggestions, not tied to any division makeup.
    const visible = (curtainDown() || partialRelease()) ? TABS.filter(t => t.key === 'novelty') : TABS;
    return '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;">' +
      visible.map(t => `<div class="bb-tab ${state.specialsSubTab===t.key?'active':''}" data-specialssubtab="${t.key}" style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);padding:6px 10px;">${t.label}</div>`).join('') +
      '</div>';
  }

  function renderSpecialsTab(){
    if((curtainDown() || partialRelease()) && state.specialsSubTab !== 'novelty') state.specialsSubTab = 'novelty';
    if(state.novelty === null) return '<p style="color:#9a9a9a;">Loading&hellip;</p>';
    let html = '<h3 style="margin-top:0;">Specials</h3>' + specialsSubTabBar();

    if(state.specialsSubTab === 'streaks')return html+renderStreakSpecials();
    if(state.specialsSubTab === 'round'){
      html += `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">Pick any upcoming round to back who'll be leading or trailing after it.</p>`;
      html += renderRoundExtremeMarket('win_round');
      html += renderRoundExtremeMarket('lose_round');
      return html;
    }

    if(state.specialsSubTab === 'season'){
      html += `<p style="color:#9a9a9a;margin-bottom:10px;">Charity rewards the team furthest below its conference's usual conceded points per regular match; Philanthropy rewards the team furthest above. Each conference's scoring spread is taken into account.</p>`;
      html += `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">These cover the whole season -- set once, resolved at the end of Round 26.</p>`;
      html += fixedSpecialDropdown('SPECIALFIX|charity_relative', 'Most Charity (lowest conceded rate relative to conference)', SPECIAL_MARKETS.charity, state.specialsSelection.charity, 'special-charity');
      html += fixedSpecialDropdown('SPECIALFIX|philanthropy_relative', 'Most Philanthropy (highest conceded rate relative to conference)', SPECIAL_MARKETS.philanthropy, state.specialsSelection.philanthropy, 'special-philanthropy');
      return html;
    }

    // state.specialsSubTab === 'novelty'
    if(curtainDown() || partialRelease()){
      html += `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">Round and Season Specials are hidden until the Eliza division makeups are announced &mdash; both rely on knowing who's in which division.</p>`;
    }
    const open = state.novelty.filter(n => n.status === 'OPEN');
    const settled = state.novelty.filter(n => n.status !== 'OPEN').sort((a,b)=>b.createdAt-a.createdAt);
    if(!open.length && !settled.length){
      html += '<p style="color:#9a9a9a;">Nothing added yet &mdash; the admin can add one-off bets here, or suggest your own below.</p>';
    }
    if(open.length){
      html += '<div class="bb-card" style="padding:0;overflow:hidden;margin-bottom:1.5rem;">' +
        open.map((n,i) => {
          const id = 'NOVELTY|'+n.id;
          const selected = state.slip.some(s=>s.id===id);
          return `<div class="bb-outcome ${selected?'selected':''}" data-pick="${esc(id)}" data-label="${esc(n.name)}" data-odds="${n.odds}" style="${i<open.length-1?'border-bottom:1px solid #3d3d3d;':''}">
            <span>${esc(n.name)}${renderNoveltyCounter(n)}</span><span class="bb-odds">${formatOdds(n.odds)}</span></div>`;
        }).join('') + '</div>';
    }
    if(settled.length){
      html += '<h4 style="color:#9a9a9a;">Settled</h4><div class="bb-card" style="padding:0;overflow:hidden;margin-bottom:1.5rem;">' +
        settled.map((n,i) => `<div style="display:flex;justify-content:space-between;padding:10px 14px;${i<settled.length-1?'border-bottom:1px solid #3d3d3d;':''}">
          <span style="color:#9a9a9a;">${esc(n.name)} <span style="color:#8a8a8a;">(${formatOdds(n.odds)})</span>${renderNoveltyCounter(n)}</span>${statusPill(n.status)}
        </div>`).join('') + '</div>';
    }

    html += '<h3>Suggest your own</h3><div class="bb-card">' +
      `<textarea class="bb-input" id="suggestion-text" placeholder="Describe your special bet idea\u2026" rows="3" style="resize:vertical;">${esc(state.suggestionText||'')}</textarea>` +
      `<button class="bb-btn" id="submit-suggestion-btn" style="margin-top:8px;">Submit idea</button>` +
      `<p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin:8px 0 0;">The admin reviews every idea and either sets a price and adds it above, or turns it down.</p>` +
      '</div>';
    return html;
  }

  // Shared, sortable merged leaderboard table -- one ranked list with all
  // three metrics as columns, rather than three separately-sorted lists.
  // Click a column header to sort by it; the currently-active column shows
  // a small direction arrow. Odds points is the default sort since that's
  // the metric tied to the actual reward (see the helpTip below).
  //
  // Handles two distinct row states:
  //  - graded: total > 0, real correct/oddsPoints/percentage shown.
  //  - participation-only (pre-season, nothing has resolved yet): total
  //    is 0 but the punter has genuinely submitted picks -- shown with
  //    "--" for the not-yet-knowable stats rather than a misleading 0,
  //    which would look identical to "predicted and got every single one
  //    wrong" rather than "hasn't been graded yet".
  const LEADERBOARD_SORT_COLS = [
    { key: 'oddsPoints', label: 'Odds pts', valueFn: t => t.oddsPoints, fmt: v => v.toFixed(2), diffFmt: v => v.toFixed(2) },
    { key: 'correct', label: 'Correct', valueFn: t => t.correct, fmt: (v,t) => `${fmtCorrect(v)}/${t.total}`, diffFmt: v => fmtCorrect(v) },
    { key: 'pct', label: '%', valueFn: t => t.total > 0 ? t.correct/t.total : -1, fmt: v => (v*100).toFixed(1)+'%', diffFmt: v => (v*100).toFixed(1)+'%' },
  ];

  function renderSortableLeaderboardTable(rows, sortByKey, sortDir, currentUsername, title, subtitle, showUpcomingCheck){
    if(!rows.length){
      return `<div class="bb-card"><p style="color:var(--bb-text-muted);margin:0;">Nothing to show yet.</p></div>`;
    }
    const col = LEADERBOARD_SORT_COLS.find(c => c.key === sortByKey) || LEADERBOARD_SORT_COLS[0];
    const sorted = rows.slice().sort((a,b) => {
      const av = col.valueFn(a), bv = col.valueFn(b);
      return sortDir === 'asc' ? av - bv : bv - av;
    });
    // A ranked list rather than a table: no column grid to fight over
    // horizontal space, so it's equally comfortable at any screen width
    // without needing a separate mobile-vs-desktop layout for this
    // component at all. Rank + name lead each row; the currently-sorted
    // metric is shown large on the right (whichever one that is, so it's
    // always clear what's driving the order); the other two metrics sit
    // together as a small secondary line underneath the name.
    return `<div class="bb-card" style="padding:0;overflow:hidden;">
      <div style="padding:14px 18px 8px;display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:4px;">
        <strong style="font-size:clamp(19px, calc(19px + 0.4vw), 22px);">${esc(title)}</strong>
        ${subtitle ? `<span style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:var(--bb-text-muted);">${subtitle}</span>` : ''}
      </div>
      <div style="padding:0 18px 10px;">
        <select class="bb-select" data-lb-mobile-sort-select style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);padding:6px 10px;">
          ${LEADERBOARD_SORT_COLS.map(c => `
            <option value="${c.key}|desc" ${sortByKey===c.key && sortDir==='desc' ? 'selected' : ''}>Sort: ${esc(c.label)} (high to low)</option>
            <option value="${c.key}|asc" ${sortByKey===c.key && sortDir==='asc' ? 'selected' : ''}>Sort: ${esc(c.label)} (low to high)</option>
          `).join('')}
        </select>
      </div>
      ${sorted.map((t,i) => {
        const isYou = currentUsername && t.username === currentUsername;
        const zebra = i % 2 === 1 ? 'background:var(--bb-card-bg-alt);' : '';
        const rowBg = isYou ? 'background:#2a2a1a;' : zebra;
        const graded = t.total > 0;
        const upcomingTick = (showUpcomingCheck && t.submittedUpcoming)
          ? ` <span style="color:var(--bb-ok);font-weight:700;" title="Already submitted picks for the upcoming round">&#10003;</span>` : '';
        const otherCols = LEADERBOARD_SORT_COLS.filter(c => c.key !== col.key);
        const secondaryLine = graded
          ? otherCols.map(c => `${esc(c.label)} ${c.fmt(c.valueFn(t), t)}`).join(' \u00b7 ')
          : (showUpcomingCheck ? 'Joined, no results yet' : '\u2014');
        return `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 18px;border-bottom:1px solid var(--bb-border);${rowBg}">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;">
            <span style="color:var(--bb-text-muted);font-variant-numeric:tabular-nums;min-width:1.4em;">${i+1}</span>
            <div style="min-width:0;">
              <div style="font-weight:${isYou?'700':'400'};${isYou?'color:var(--bb-accent);':''}overflow-wrap:break-word;">${esc(t.username)}${upcomingTick}${isYou?' <span style="font-size:clamp(15px, calc(15px + 0.4vw), 18px);color:var(--bb-text-muted);font-weight:400;">(you)</span>':''}</div>
              <div style="font-size:clamp(15px, calc(15px + 0.4vw), 18px);color:var(--bb-text-muted);">${secondaryLine}</div>
            </div>
          </div>
          <div style="text-align:right;flex-shrink:0;font-weight:700;color:${graded?'var(--bb-accent)':'var(--bb-text-muted)'};font-variant-numeric:tabular-nums;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${graded?col.fmt(col.valueFn(t), t):'&mdash;'}</div>
        </div>`;
      }).join('')}
    </div>`;
  }

  function renderStatsTab(){
    if(state.statsError)return '<div class="bb-card" role="alert"><p>Statistics could not be loaded: '+esc(state.statsError)+'</p><button class="bb-btn ghost" id="retry-stats">Retry statistics</button></div>';
    if(state.statsData === null) return '<p style="color:#9a9a9a;">Loading&hellip;</p>';
    const s = state.statsData;
    function leaderboard(title, rows, valueFmt){
      if(!rows.length) return `<h4 style="color:#9a9a9a;">${title}</h4><p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Nothing to show yet.</p>`;
      return `<h4 style="color:#9a9a9a;margin-bottom:6px;">${title}</h4>
        <div class="bb-card" style="padding:0;overflow:hidden;margin-bottom:1.25rem;">
          ${rows.map((r,i) => `<div style="display:flex;justify-content:space-between;padding:8px 14px;${i<rows.length-1?'border-bottom:1px solid #3d3d3d;':''}">
            <span>${i+1}. ${esc(r.label)}</span><span style="font-weight:600;color:#ffdd00;">${valueFmt(r.value)}</span>
          </div>`).join('')}
        </div>`;
    }
    return '<h3 style="margin-top:0;">Site stats</h3>' +
      `<div class="bb-card" style="margin-bottom:1.25rem;display:flex;gap:20px;flex-wrap:wrap;">
        <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Total clams wagered</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;">${fmt(s.totalWagered)}</div></div>
        <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Bets placed</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;">${s.totalBets}</div></div>
        <div><div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">Punters</div><div style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);font-weight:600;">${s.totalPunters}</div></div>
      </div>` +
      leaderboard('Top 5 stakes', s.topStakes, v=>fmt(v)) +
      leaderboard('Top 5 multis (by legs)', s.topMultis, v=>v+' legs') +
      leaderboard('Top 5 wins (biggest payouts)', s.topWins, v=>fmt(v)) +
      leaderboard('Top 5 losses (biggest stakes lost)', s.topLosses, v=>fmt(v)) +
      leaderboard('Longest odds actually backed', s.topOdds, v=>v.toFixed(2)) +
      leaderboard('Most popular selection', s.mostPopular, v=>v+' bet'+(v>1?'s':'')) +
      leaderboard('Kitty leaderboard (richest punters)', s.topKitty, v=>fmt(v)) +
      (s.myKittyRank ? `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-top:-10px;margin-bottom:1.25rem;">You're ranked #${s.myKittyRank.rank} of ${s.myKittyRank.of} punters by balance.</p>` : '') +
      leaderboard('Most career wins (carried over from previous seasons)', s.topCareerWins, v=>v+' win'+(v!==1?'s':'')) +
      '<h4 style="color:#9a9a9a;margin-bottom:6px;">Beating the line</h4>' +
      '<p style="color:#9a9a9a;font-size:14px;">Reconstructed with the current model; these are not archived pre-match handicap lines.</p>' +
      (s.lineBeat.ready
        ? leaderboard('Cover their line most often', s.lineBeat.best.map(r => ({ label: r.team+' \u2014 '+r.covered+'/'+r.total, value: r.pct })), v=>v.toFixed(0)+'%') +
          leaderboard('Miss their line most often', s.lineBeat.worst.map(r => ({ label: r.team+' \u2014 '+r.covered+'/'+r.total, value: r.pct })), v=>v.toFixed(0)+'%')
        : '<p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Not enough completed rounds yet to make this meaningful \u2014 check back around Round 5.</p>');
  }

  function currentCupFixtureGaps(){
    return ['FA CUP','ECL'].filter(comp=>getCupRoundInfo(comp,state.currentRound)&&
      !(state.cupFixtures[comp]||[]).some(f=>Number(f.round)===Number(state.currentRound)));
  }
  function renderAdminTab(){
    if(state.adminPunters === null || state.adminBets === null) return '<p style="color:#9a9a9a;">Loading&hellip;</p>';
    const punters = state.adminPunters, bets = state.adminBets;
    const pending = punters.filter(u => (u.status||'APPROVED') === 'PENDING');

    // Attention flags -- each reuses logic already computed elsewhere in
    // this file rather than inventing a parallel definition of "needs
    // attention" that could drift out of sync with what the section itself
    // actually shows.
    const flagSeason = !!state.oddsRefreshRequested;
    // Finals brackets are entered when known. A conference may have no
    // fixture in a particular playoff week, so its absence is not an alert.
    const flagFixtures = currentCupFixtureGaps().length>0;
    const readyCount = bets.filter(b => betHasReviewableResult(b)).length;
    const flagBets = readyCount > 0;
    const flagSpecials = (state.suggestions||[]).filter(s => s.status === 'PENDING_REVIEW').length > 0;
    const flagPunters = pending.length > 0;

    const TABS = [
      {key:'season', label:'Season &amp; Rounds', flag:flagSeason},
      {key:'fixtures', label:'Fixtures &amp; Draws', flag:flagFixtures},
      {key:'bets', label:'Bets', flag:flagBets},
      {key:'specials', label:'Specials', flag:flagSpecials},
      {key:'punters', label:'Punters', flag:flagPunters},
      {key:'feedback', label:'Feedback'},
    ];
    const tabBar = '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:16px;">' +
      TABS.map(t => `<div class="bb-tab ${state.adminSubTab===t.key?'active':''}" data-adminsubtab="${t.key}" style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);padding:7px 12px;position:relative;">${t.label}${t.flag?' <span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#ffdd00;margin-left:4px;"></span>':''}</div>`).join('') +
      '</div>';

    const SEASON_HTML = `\n      <h3 style="margin-top:0;">Season progress</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);color:#9a9a9a;">Next round to be played:</span>
          <strong style="font-size:clamp(20px, calc(20px + 0.4vw), 23px);">Round ${state.currentRound}</strong>
          ${state.currentRoundOverride
            ? `<span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#e0c060;">(manual override — automatic progression paused)</span>`
            : `<span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#8fc98f;">(automatic: finalised results and calendar)</span>`}
        </div>
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin:0 0 10px;">
          The next round opens after completed league results are synced, once the scheduled results-check time has passed. The calendar remains a fallback.
          Only override it for a genuine edge case that date isn't correct for (a real-world bye week or
          schedule slip round_dates.json doesn't reflect yet).
        </p>
        <details id="admin-round-override" ${state.currentRoundOverride?'open':''}>
          <summary style="cursor:pointer;padding:8px 0;">Manual round override</summary>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <select class="bb-select" id="admin-current-round" style="width:140px;">
            ${Array.from({length:26},(_, i) => i+1).map(r => `<option value="${r}" ${r===state.currentRound?'selected':''}>Round ${r}</option>`).join('')}
          </select>
          <button class="bb-btn ghost" id="save-current-round">Set override</button>
          ${state.currentRoundOverride ? `<button class="bb-btn ghost" id="clear-current-round-override" style="border-color:#8fc98f;color:#8fc98f;">Clear override, go back to automatic</button>` : ''}
        </div>
        <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;display:block;margin-top:8px;">Rounds before this are treated as already played. Overrides pause automatic progression; check the betting status after changing one.</span>
        </details>
      </div>
      <div class="bb-card" style="margin-bottom:1.5rem;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);color:#9a9a9a;">Refreshes Home match and median offers and their server quotes. Precomputed futures, leading-at and fixed specials require a separate simulation refresh.</span>
        <button class="bb-btn ghost" id="refresh-featured-fixtures" ${state.refreshingFeatured?'disabled':''}>${state.refreshingFeatured?'Refreshing\u2026':'Refresh Home offers for Round '+state.currentRound}</button>
        ${state.refreshedFeaturedInfo ? `<span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#8fc98f;width:100%;">${esc(state.refreshedFeaturedInfo)}</span>` : ''}
      </div>
      <details id="admin-season-archive" style="margin-bottom:16px;">
        <summary style="cursor:pointer;padding:10px 0;font-weight:600;">Season label &amp; end-of-season archive</summary>
      <h3>End of season</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;border-color:#a3402f;">
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:0;">
          Current season: <strong style="color:#eee;">${esc(state.currentSeasonLabel || 'not yet set')}</strong>
          &mdash; auto-derived from today's date (Jul&ndash;Dec counts as the season starting that year, Jan&ndash;Jun as
          the one that started the previous year, matching this league's actual Oct&ndash;May calendar).
          Ending the season right now would set it to <strong style="color:#eee;">${esc(deriveSeasonLabel())}</strong>.
        </p>
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;">
          <input type="text" id="season-label-override" placeholder="e.g. 26/27" value="${esc(state.currentSeasonLabel || '')}" style="width:100px;padding:6px 8px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);"/>
          <button class="bb-btn ghost" id="save-season-label-btn" style="padding:6px 12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Correct current season</button>
          <span style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;">Only for fixing a wrong auto-derived value -- doesn't archive or reset anything, just relabels going forward.</span>
        </div>
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">
          Folds everyone's settled bets this season into their running career record (kept, not deleted -- just
          compacted from individual bet lines into a summary), keeps each punter's all-time best 3 wins in full detail
          for bragging rights, resets Round back to 1 with betting reopened, and clears out everyone's pre-season
          picks/results so the new season starts clean. Pending bets are left untouched.
          <strong style="color:#c0604f;">This can't be undone.</strong>
        </p>
        <button class="bb-btn ghost" id="end-season-btn" style="border-color:#a3402f;color:#c0604f;">End season &amp; archive</button>
      </div>
      </details>
      <details id="admin-season-prizes" style="margin-bottom:16px;" ${Object.values(state.seasonClosed).some(Boolean)?'open':''}>
        <summary style="cursor:pointer;padding:10px 0;font-weight:600;">Seasonal tipping prize release</summary>
      <h3>Tipping season prizes</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:0;">
          Flag a section closed once its position is genuinely settled -- mathematically confirmed (title, promotion, relegation) or the season's literally finished -- to release its seasonal tipping prizes. Purely manual; nothing here is inferred automatically.
        </p>
        ${['ELIZA','DIV2','DIV3'].map(key => {
          const label = TIPPING_SECTIONS.find(s => s.key === key).label;
          return `<label style="display:flex;align-items:center;gap:8px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);margin-bottom:8px;cursor:pointer;">
              <input type="checkbox" data-toggle-season-closed="${key}" ${state.seasonClosed[key]?'checked':''}/>
              <span>${esc(label)} season closed</span>
            </label>`;
        }).join('')}
        <label style="display:flex;align-items:center;gap:8px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);padding-top:6px;border-top:1px solid #333333;margin-top:4px;cursor:pointer;">
          <input type="checkbox" data-toggle-season-closed="ALL" ${state.seasonClosed.ALL?'checked':''}/>
          <span>Combined competition (all tipping) season closed</span>
        </label>
      </div>
      </details>
      <h3>Round betting</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <span class="bb-pill" style="background:${state.roundBettingOpen?'#1e3a2a':'#3a2a26'};color:${state.roundBettingOpen?'#7fbf8f':'#c0604f'};">${state.roundBettingOpen?'OPEN':'CLOSED'}</span>
          <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Round ${state.currentRound} betting is currently ${state.roundBettingOpen?'open':`closed (${state.closeScope==='all'?'entire betting markets':'H2H only'})`}.</span>
        </div>
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin:0 0 10px;">
          ${ROUND_DATES[state.currentRound] ? `Scheduled betting deadline per the 26/27 calendar: ${esc(ROUND_DATES[state.currentRound])}, ${Number(state.currentRound) === 1 ? '7:55pm AEDT' : '7:00pm Sydney time'} (no exact kickoff times are given, so the round's first match is assumed to start then). Betting auto-closes the first time the site's loaded on or after that moment, if nobody's closed it already.` : `No scheduled date on file for this round -- auto-close won't trigger, close it manually when needed.`}
          Auto-close only ever fires this way for this round once; reopening it manually will stick.
        </p>
        <div style="margin-bottom:8px;">
          <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;display:block;margin-bottom:4px;">When closing, what should it cover?</span>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);margin-right:16px;">
            <input type="radio" name="close-scope" id="close-scope-h2h" value="h2h" ${state.closeScope==='h2h'?'checked':''}/> H2H only (this round's matches)
          </label>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">
            <input type="radio" name="close-scope" id="close-scope-all" value="all" ${state.closeScope==='all'?'checked':''}/> Entire betting markets
          </label>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="bb-btn ghost" id="close-betting-btn" ${!state.roundBettingOpen?'disabled':''} style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Close betting now</button>
          <button class="bb-btn" id="reopen-betting-btn" ${state.roundBettingOpen?'disabled':''} style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Reopen betting</button>
        </div>
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin:10px 0 6px;">"H2H only" affects this round's H2H, leading-at, and win/lose-the-round markets, leaving season-long futures bettable. "Entire betting markets" also locks division/Roddy/cup futures until reopened. Either way, the affected round's H2H fixture list is hidden (not just unclickable) while closed.</p>
        <div style="border-top:1px solid var(--bb-border);margin-top:12px;padding-top:12px;">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
            <input type="checkbox" id="manual-betting-control-checkbox" ${state.manualBettingControl?'checked':''}/>
            <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Manual betting control</span>
          </label>
          <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin:6px 0 0;">Off (default): advancing to a new round always force-reopens betting, regardless of how last round was left. On: that automatic reopen is skipped -- betting only opens when you click "Reopen betting" yourself, even after the round ticks over.</p>
        </div>
      </div>
      <details id="admin-launch-setup" style="margin-bottom:16px;">
        <summary style="cursor:pointer;padding:10px 0;font-weight:600;">Archived launch setup — Round 1, schedule fallback &amp; election</summary>
      <h3>Import Round 1 fixtures (Eliza Cup)</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin:0 0 8px;">One fixture per line, home team and away team separated by a comma (or "vs"). Saved as a runtime override \u2014 no redeploy needed \u2014 and used for Round 1 Eliza Cup in place of the projected schedule. Paste the CSV export straight in once the sheet's filled out; a header line naming the columns is ignored.</p>
        <textarea class="bb-input" id="r1-fixture-import" rows="8" placeholder="Harvey Frekes, Jarvis Zebras&#10;Give Us Wang vs Kallo FC&#10;..." style="width:100%;font-family:monospace;margin-bottom:8px;">${esc(state.r1FixtureImportText||'')}</textarea>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <button class="bb-btn" id="import-r1-fixtures-btn" style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Import fixtures</button>
          <button class="bb-btn ghost" id="clear-r1-fixtures-btn" style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Clear override</button>
          <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;">${(state.r1FixtureOverride && state.r1FixtureOverride.length) ? state.r1FixtureOverride.length + ' fixture(s) currently imported' : 'No override \u2014 using projected schedule'}</span>
        </div>
      </div>
      <h3>H2H official schedule</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <span class="bb-pill" style="background:${state.h2hRealScheduleConfirmed?'#1e3a2a':'#3a2a26'};color:${state.h2hRealScheduleConfirmed?'#7fbf8f':'#c0604f'};">${state.h2hRealScheduleConfirmed && !FIXTURES_ARE_PLACEHOLDER?'CONFIRMED':'NOT YET CONFIRMED'}</span>
          <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Real H2H fixtures are ${state.h2hRealScheduleConfirmed && !FIXTURES_ARE_PLACEHOLDER?'confirmed and open for betting.':'not confirmed yet \u2014 the fixture-list tab shows the interim "to win" market instead. "Beat the league median" stays available either way.'}</span>
        </div>
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin:0 0 10px;">
          Published per-division fixture confirmations govern the official schedule. This legacy fallback is only for fixtures without a published confirmation; it does not need switching on every round. Custom Matchup is unaffected.
        </p>
        <button class="bb-btn ${state.h2hRealScheduleConfirmed?'ghost':''}" id="toggle-h2h-schedule-confirmed-btn" style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">${state.h2hRealScheduleConfirmed?'Revert to interim market':'Mark real schedule as confirmed'}</button>
      </div>
      <h3>Election betting</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <span class="bb-pill" style="background:${state.electionBettingOpen?'#1e3a2a':'#3a2a26'};color:${state.electionBettingOpen?'#7fbf8f':'#c0604f'};">${state.electionBettingOpen?'OPEN':'CLOSED'}</span>
          <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">All election markets (to be elected, most votes overall, turnout, and both Commissioner markets) are ${state.electionBettingOpen?'open for new bets.':'closed \u2014 odds still show, but every pick is suspended.'}</span>
        </div>
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin:0 0 10px;">
          Separate from the round-betting open/close toggle above \u2014 these are unrelated markets, so closing one never affects the other.
        </p>
        <button class="bb-btn ${state.electionBettingOpen?'':'ghost'}" id="toggle-election-betting-btn" style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">${state.electionBettingOpen?'Close election betting':'Reopen election betting'}</button>
      </div>
      </details>
      <details id="admin-simulation-reminder" style="margin-bottom:16px;" ${state.oddsRefreshRequested?'open':''}>
        <summary style="cursor:pointer;padding:10px 0;font-weight:600;">Simulation refresh reminder</summary>
      <h3>Odds refresh</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:0;">
          The futures odds (division standings, Roddy, cup stages, leading-at, charity/philanthropy) are precomputed and can't recalculate themselves from live results -- that needs the underlying simulation rerun and the data files redeployed. This button doesn't do that on its own; it just raises the attention flag as a reminder to come back and ask for a refresh once a round's fully resolved. H2H match odds already recompute live on every visit and don't need this.
        </p>
        ${state.oddsRefreshRequested
          ? `<div style="display:flex;align-items:center;gap:10px;"><span class="bb-pill" style="background:#4a3a10;color:#ffdd00;">Requested</span><button class="bb-btn ghost" id="clear-odds-refresh-btn" style="padding:6px 12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Clear</button></div>`
          : `<button class="bb-btn ghost" id="request-odds-refresh-btn" style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Flag odds as needing a refresh</button>`}
      </div>
      </details>
`;
    const FIXTURES_HTML = `\n      <h3>Cup fixtures (FA Cup &amp; ECL)</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:0;">Based on the 26/27 calendar. Rounds may shift to dodge unplanned byes/doubles -- override the current round below if the calendar's out of date.</p>
        ${['FA CUP','ECL'].map(comp => {
          const calDefault = getCalendarDefault(comp, state.currentRound);
          const override = (state.cupCalendarOverrides[comp]||{})[state.currentRound];
          const hasOverride = Object.prototype.hasOwnProperty.call(state.cupCalendarOverrides[comp]||{}, state.currentRound);
          return `
          <div style="margin-bottom:14px;">
            <div style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);font-weight:600;margin-bottom:6px;">${esc(comp)}</div>
            <div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-bottom:6px;">
              Round ${state.currentRound} calendar default: <strong>${calDefault ? esc(calDefault) : 'not a cup round'}</strong>
              ${hasOverride ? ` &mdash; currently overridden to: <strong style="color:#ffdd00;">${override ? esc(override) : 'not a cup round'}</strong>` : ''}
            </div>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:10px;">
              <input class="bb-input" type="text" id="cup-override-stage-${esc(comp)}" placeholder="Stage name to force (e.g. Round Of 32)\u2026" style="max-width:220px;"/>
              <button class="bb-btn ghost" data-set-cupoverride="${esc(comp)}" style="padding:6px 12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Force this round as cup round</button>
              <button class="bb-btn ghost" data-set-cupoverride-off="${esc(comp)}" style="padding:6px 12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Force NOT a cup round</button>
              ${hasOverride ? `<button class="bb-btn ghost" data-clear-cupoverride="${esc(comp)}" style="padding:6px 12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Clear override (use calendar)</button>` : ''}
            </div>
            ${(state.cupFixtures[comp]||[]).length ? (state.cupFixtures[comp]||[]).map((f,i) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid #2a2a2a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">
                <span>${f.round?'<span style="color:#9a9a9a;">R'+esc(f.round)+'</span> ':''}${esc(f.teamA)} vs ${esc(f.teamB)}</span>
                <span data-remove-cupfixture="${esc(comp)}|${i}" style="cursor:pointer;color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">remove</span>
              </div>`).join('') : `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">No fixtures set for this competition.</p>`}
            <div style="display:flex;gap:6px;align-items:flex-end;margin-top:8px;flex-wrap:wrap;">
              <div style="flex:1;min-width:140px;">${teamSearchInput('cup-team-a-'+idSafe(comp), '', 'Team A\u2026')}</div>
              <div style="flex:1;min-width:140px;">${teamSearchInput('cup-team-b-'+idSafe(comp), '', 'Team B\u2026')}</div>
              <button class="bb-btn" data-add-cupfixture="${esc(comp)}" style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Add</button>
              <div style="min-width:90px;"><label style="display:block;font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;">Round</label><input class="bb-input" type="number" min="1" max="26" step="1" id="cup-round-${idSafe(comp)}" value="${esc(state.currentRound)}" style="width:90px;"/></div>
              ${(state.cupFixtures[comp]||[]).length ? `<button class="bb-btn ghost" data-clear-cupround="${esc(comp)}" style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Remove all for this round</button>` : ''}
              ${(state.cupFixtures[comp]||[]).length ? `<button class="bb-btn ghost" data-clear-cupfixtures="${esc(comp)}" style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Clear all</button>` : ''}
            </div>
            <details style="margin-top:10px;"><summary style="cursor:pointer;color:#9a9a9a;">Bulk add fixtures for one round</summary>
              <p style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;margin:6px 0;">Uses the Round box above. One fixture per line, written <em>Team A v Team B</em>. Every team name must match a real team, or nothing is added.</p>
              <textarea class="bb-input" id="cup-bulk-${idSafe(comp)}" rows="6" placeholder="VICTORYRULES v FULLY SCICLUNA&#10;ALASKAN BULL WORMS v BIG MAC FC" style="resize:vertical;"></textarea>
              <button class="bb-btn" data-bulk-cupfixtures="${esc(comp)}" style="margin-top:6px;padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Add these fixtures</button>
            </details>
          </div>`;
        }).join('')}
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:4px;">Set fixtures when there's an actual cup weekend; clear them once it's passed so the tab correctly shows "No fixtures scheduled yet" the rest of the time.</p>
      </div>
      <details id="admin-finals-fixtures" style="margin-bottom:16px;" ${state.currentRound>=24?'open':''}>
        <summary style="cursor:pointer;padding:10px 0;font-weight:600;">Finals fixture setup — Rounds 24–26</summary>
      <h3>Playoff fixtures (Division 2 &amp; 3, Rounds 24-26)</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        ${PLAYOFF_DIVS.map(div => `
          <div style="margin-bottom:14px;">
            <div style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);font-weight:600;margin-bottom:6px;">${esc(div)}</div>
            ${(state.playoffFixtures[div]||[]).length ? (state.playoffFixtures[div]||[]).map((f,i) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid #2a2a2a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">
                <span>R${esc(f.round || '?')} ${f.stage ? `<span style="color:#ffdd00;font-weight:600;">${esc(f.stage)}:</span> ` : ''}${esc(f.teamA)} vs ${esc(f.teamB)}</span>
                <span data-remove-playofffixture="${esc(div)}|${i}" style="cursor:pointer;color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">remove</span>
              </div>`).join('') : `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">No fixtures set for this division.</p>`}
            <div style="display:flex;gap:6px;align-items:flex-end;margin-top:8px;flex-wrap:wrap;">
              <div style="min-width:160px;"><span style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;display:block;">Stage</span>
                <select class="bb-select" data-playoff-stage="${esc(div)}" style="width:100%;">
                  ${PLAYOFF_STAGES.map(s => `<option value="${esc(s)}" ${(state.playoffAdminEntry[div]||{}).stage===s?'selected':''}>${esc(s)}</option>`).join('')}
                </select>
              </div>
              <div style="flex:1;min-width:140px;">${teamSearchInput('playoff-team-a-'+idSafe(div), '', 'Team A\u2026')}</div>
              <div style="flex:1;min-width:140px;">${teamSearchInput('playoff-team-b-'+idSafe(div), '', 'Team B\u2026')}</div>
              <button class="bb-btn" data-add-playofffixture="${esc(div)}" style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Add</button>
              ${(state.playoffFixtures[div]||[]).length ? `<button class="bb-btn ghost" data-clear-playofffixtures="${esc(div)}" style="padding:8px 14px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Clear all</button>` : ''}
            </div>
          </div>`).join('')}
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:4px;">Rounds 24-26 are the playoff weeks for Division 2/3 (no regular H2H fixtures those weeks) -- set matchups here once the bracket's known.</p>
      </div>
      </details>
      ${renderEclDrawAdmin()}
`;
    const BETS_HTML = renderAdminBetReviewQueue(bets) + `\n      <h3>Bet moderation</h3>
      <p style="color:var(--bb-text-muted);">For public browsing and filters, use <button class="bb-btn ghost" data-tab="BETTING LEDGER">Betting Ledger</button>. The controls below are admin-only.</p>
      ${!bets.length ? '<p style="color:#9a9a9a;">No bets placed by anyone yet.</p>' : (() => {
        // Filters combine with AND -- a username search plus a status
        // filter narrows to bets matching both, not either.
        const filterUser = (state.adminBetsFilterUser || '').trim().toLowerCase();
        const filterStatus = state.adminBetsFilterStatus || 'ALL';
        const filterType = state.adminBetsFilterType || 'ALL';
        const filteredBets = bets.filter(b => {
          if(filterUser && !b.username.toLowerCase().includes(filterUser)) return false;
          if(filterStatus !== 'ALL' && (b.status||'PENDING') !== filterStatus) return false;
          if(filterType === 'SINGLE' && b.selections.length !== 1) return false;
          if(filterType === 'MULTI' && b.selections.length <= 1) return false;
          return true;
        });
        const filterBar = `
          <div class=\"bb-card\" style=\"margin-bottom:10px;display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;\">
            <div style=\"flex:2;min-width:160px;\"><span style=\"font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;display:block;margin-bottom:4px;\">Search player</span>
              <input class=\"bb-input\" id=\"admin-bets-filter-user\" placeholder=\"Username contains...\" value=\"${esc(state.adminBetsFilterUser||'')}\"/></div>
            <div style=\"flex:1;min-width:130px;\"><span style=\"font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;display:block;margin-bottom:4px;\">Status</span>
              <select class=\"bb-select\" id=\"admin-bets-filter-status\">
                ${['ALL','PENDING','WON','LOST','VOID'].map(s => `<option value=\"${s}\" ${filterStatus===s?'selected':''}>${s==='ALL'?'All statuses':s}</option>`).join('')}
              </select></div>
            <div style=\"flex:1;min-width:130px;\"><span style=\"font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;display:block;margin-bottom:4px;\">Bet type</span>
              <select class=\"bb-select\" id=\"admin-bets-filter-type\">
                ${[['ALL','All bets'],['SINGLE','Singles only'],['MULTI','Multis only']].map(([v,l]) => `<option value=\"${v}\" ${filterType===v?'selected':''}>${l}</option>`).join('')}
              </select></div>
            ${(filterUser || filterStatus!=='ALL' || filterType!=='ALL') ? `<button class=\"bb-btn ghost\" id=\"admin-bets-filter-clear\" style=\"padding:9px 14px;\">Clear filters</button>` : ''}
            <span style=\"font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;align-self:center;\">${filteredBets.length} of ${bets.length} bet${bets.length!==1?'s':''}</span>
          </div>`;
        if(!filteredBets.length){
          return filterBar + '<p style=\"color:#9a9a9a;\">No bets match the current filters.</p>';
        }
        return filterBar + `
      <button class="bb-btn ghost" id="export-bets-csv" style="margin-bottom:10px;padding:6px 12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Export to CSV</button>
      ${(() => {
        const readyCount = filteredBets.filter(b => betHasReviewableResult(b)).length;
        return readyCount ? `<p style="color:#ffdd00;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:8px;">\u26a1 ${readyCount} bet(s) below need result review -- highlighted first, including completed rounds requiring manual grading.</p>` : '';
      })()}
      <div class="bb-card" style="padding:0;overflow-x:auto;">
        <table class="bb-table">
          <thead><tr>${[
            ['placed','Placed'], ['user','User'], ['selections','Selections'], ['stake','Stake'],
            ['odds','Odds'], ['potential','Return / potential'], ['status','Status'],
          ].map(([key,label]) => {
            const active = state.adminBetsSortBy === key;
            const arrow = active ? (state.adminBetsSortDir==='asc' ? ' \u2191' : ' \u2193') : '';
            return `<th data-admin-bets-sort="${key}" style="cursor:pointer;user-select:none;white-space:nowrap;${active?'color:var(--bb-accent);':''}">${label}${arrow}</th>`;
          }).join('')}<th>Override</th></tr></thead>
          <tbody>
            ${filteredBets.slice().sort((a,b) => {
              if(state.adminBetsSortBy){
                const dir = state.adminBetsSortDir === 'asc' ? 1 : -1;
                const key = state.adminBetsSortBy;
                let av, bv;
                if(key === 'placed'){ av = a.timestamp; bv = b.timestamp; }
                else if(key === 'user'){ av = a.username.toLowerCase(); bv = b.username.toLowerCase(); }
                else if(key === 'selections'){ av = a.selections.length; bv = b.selections.length; }
                else if(key === 'stake'){ av = a.stake; bv = b.stake; }
                else if(key === 'odds'){ av = a.combinedOdds; bv = b.combinedOdds; }
                else if(key === 'potential'){ av = displayedBetReturn(a); bv = displayedBetReturn(b); }
                else if(key === 'status'){ av = (a.status||'PENDING'); bv = (b.status||'PENDING'); }
                if(av < bv) return -1*dir; if(av > bv) return 1*dir; return 0;
              }
              // Default order (no column explicitly chosen): bets with a
              // real result ready to review bubble to the top, otherwise
              // newest first -- same behaviour this table always had.
              const aReady = betHasReviewableResult(a);
              const bReady = betHasReviewableResult(b);
              if(aReady !== bReady) return aReady ? -1 : 1;
              return b.timestamp - a.timestamp;
            }).map(b => {
              const betReady = betHasReviewableResult(b);
              return `
              <tr${betReady ? ' style="background:#3a3210;"' : ''}>
                <td>${fmtDate(b.timestamp)}</td>
                <td>${esc(b.username)}</td>
                <td>${b.selections.map((s,i)=>{
                  const label = esc(betSelectionLabel(s))+' <span style="color:#8a8a8a;">('+formatOdds(s.odds)+')</span>';
                  const suggestion = !s.result || s.result==='PENDING' ? computeSuggestedResult(s.id,s) : null;
                  const evidence=futuresSettlementProof(s.id);
                  const suggestionTag = suggestion ? ` <span style="color:#ffdd00;font-size:clamp(15px, calc(15px + 0.4vw), 18px);font-weight:600;" title="${esc(evidence?.reason||'Confirmed result available for admin review')}">&#9889; suggested: ${suggestion}</span>` : '';
                  if(b.selections.length===1) return label + suggestionTag;
                  const legStatus = s.result || 'PENDING';
                  return `<div style="margin-bottom:4px;">${label} ${statusPill(legStatus)}${suggestionTag}<br/>
                    <span style="display:inline-flex;gap:3px;margin-top:2px;">
                      <span data-resolveleg="${b.id}|${i}|WON" style="cursor:pointer;color:#4a9166;font-size:clamp(15px, calc(15px + 0.4vw), 18px);text-decoration:underline;${suggestion==='WON'?'font-weight:700;':''}">won</span>
                      <span data-resolveleg="${b.id}|${i}|LOST" style="cursor:pointer;color:#a3402f;font-size:clamp(15px, calc(15px + 0.4vw), 18px);text-decoration:underline;${suggestion==='LOST'?'font-weight:700;':''}">lost</span>
                      <span data-resolveleg="${b.id}|${i}|VOID" style="cursor:pointer;color:#9a9a9a;font-size:clamp(15px, calc(15px + 0.4vw), 18px);text-decoration:underline;">void</span>
                    </span></div>`;
                }).join(b.selections.length===1?'<br/>':'')}</td>
                <td>${fmt(b.stake)}</td>
                <td>${b.combinedOdds.toFixed(2)}${b.boosted?' \u26A1':''}</td>
                <td>${fmt(displayedBetReturn(b))}</td>
                <td>${statusPill(b.status || 'PENDING')}${b.nearMissBonusAwarded?' <span class="bb-pill" style="background:#4a3a10;color:#ffdd00;display:inline-flex;align-items:center;white-space:nowrap;line-height:1.4;padding:4px 10px;margin:4px 0;vertical-align:middle;">bonus paid</span>':''}</td>
                <td style="display:flex;gap:4px;flex-wrap:wrap;">
                  <button class="bb-btn ghost" ${b.status==='CASHED_OUT'?'disabled':''} data-setstatus="${b.id}|WON" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);${b.selections.length===1&&computeSuggestedResult(b.selections[0].id,b.selections[0])==='WON'?'border-color:#ffdd00;':''}">Won</button>
                  <button class="bb-btn ghost" ${b.status==='CASHED_OUT'?'disabled':''} data-setstatus="${b.id}|LOST" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);${b.selections.length===1&&computeSuggestedResult(b.selections[0].id,b.selections[0])==='LOST'?'border-color:#ffdd00;':''}">Lost</button>
                  <button class="bb-btn ghost" ${b.status==='CASHED_OUT'?'disabled':''} data-setstatus="${b.id}|VOID" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">Kick (void)</button>
                  <button class="bb-btn ghost" ${b.status==='CASHED_OUT'?'disabled':''} data-setstatus="${b.id}|PENDING" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">Reset</button>
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;
      })()}
      <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:10px;">
        Marking a bet Won credits its full potential return to that punter's balance; marking it Lost (or resetting to Pending
        after a mistaken override) reverses that credit automatically, so balances always stay consistent with the bet's current status.
        Kick (void) cancels the bet and refunds the stake, as if it had never been placed.
      </p>`;
    const SPECIALS_HTML = `\n      ${renderAdminJoinMarkets()}
      <h3>Specials &amp; Novelty</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-bottom:14px;">
          <div style="flex:2;min-width:200px;"><span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;display:block;margin-bottom:4px;">Bet name</span>
            <input class="bb-input" id="novelty-name" placeholder="e.g. Someone forgets to make a trade all season"/></div>
          <div style="width:110px;"><span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;display:block;margin-bottom:4px;">Odds</span>
            <input class="bb-input" id="novelty-odds" type="number" step="0.01" min="1.01" placeholder="4.50"/></div>
          <button class="bb-btn" id="add-novelty">Add</button>
        </div>
        ${!(state.novelty||[]).length ? '<p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Nothing added yet.</p>' : (state.novelty||[]).slice().sort((a,b)=>b.createdAt-a.createdAt).map(n => `
          <div style="padding:8px 0;border-bottom:1px solid #333333;">
            ${renderNoveltyCounter(n)}${renderNoveltyCounterControls(n)}
            ${state.editingNoveltyId === n.id ? `
              <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;">
                <div style="flex:2;min-width:180px;"><span style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;display:block;">Bet name</span>
                  <input class="bb-input" id="edit-novelty-name-${n.id}" value="${esc(n.name)}"/></div>
                <div style="width:100px;"><span style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;display:block;">Odds</span>
                  <input class="bb-input" id="edit-novelty-odds-${n.id}" type="number" step="0.01" min="1.01" value="${n.odds}"/></div>
                <button class="bb-btn" data-save-novelty="${n.id}" style="padding:6px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Save</button>
                <button class="bb-btn ghost" data-cancel-novelty-edit style="padding:6px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Cancel</button>
              </div>
            ` : `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <span>${esc(n.name)} <span class="bb-odds">${formatOdds(n.odds)}</span> ${statusPill(n.status)}</span>
                <span style="display:flex;gap:4px;flex-wrap:wrap;">
                  ${n.status==='OPEN' ? `
                    <button class="bb-btn ghost" data-noveltystatus="${n.id}|WON" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">Won</button>
                    <button class="bb-btn ghost" data-noveltystatus="${n.id}|LOST" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">Lost</button>
                    <button class="bb-btn ghost" data-noveltystatus="${n.id}|VOID" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">Close (void)</button>
                  ` : `<button class="bb-btn ghost" data-noveltystatus="${n.id}|OPEN" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">Reopen</button>`}
                  <button class="bb-btn ghost" data-edit-novelty="${n.id}" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">Edit</button>
                  <button class="bb-btn ghost" data-delete-novelty="${n.id}" style="padding:4px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);border-color:#a3402f;color:#c0604f;">Remove</button>
                </span>
              </div>
            `}
          </div>`).join('')}
        <p style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:10px;">
          Won credits the full payout; Lost keeps the stake forfeited; Close (void) refunds the stake as if the bet never happened.
          Only single-selection bets on this exact item are auto-settled &mdash; if it's one leg of a bigger multi, resolve that bet manually below instead.
        </p>
      </div>
      <h3>Punter suggestions</h3>
      <div class="bb-card" style="margin-bottom:1.5rem;">
        ${(() => {
          const pendingSuggestions = (state.suggestions||[]).filter(s => s.status === 'PENDING_REVIEW');
          if(!pendingSuggestions.length) return `<p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);margin:0;">No ideas waiting on review.</p>`;
          return pendingSuggestions.map(s => `
            <div style="padding:8px 0;border-bottom:1px solid #333333;">
              <div style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);margin-bottom:6px;">${esc(s.text)} <span style="color:#8a8a8a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">(from ${esc(s.submittedBy)})</span></div>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                <input class="bb-input" id="suggestion-price-${s.id}" type="number" step="0.01" min="1.01" placeholder="Odds to set" style="width:110px;padding:5px 8px;"/>
                <button class="bb-btn" data-approve-suggestion="${s.id}" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Approve &amp; add</button>
                <button class="bb-btn ghost" data-reject-suggestion="${s.id}" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Reject</button>
              </div>
            </div>`).join('');
        })()}
      </div>
`;
    const PUNTERS_HTML = `\n      <h3>Pending registrations</h3>
      ${!pending.length ? '<p style="color:#9a9a9a;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Nothing waiting on approval.</p>' : `
      <div class="bb-card" style="padding:0;overflow:hidden;margin-bottom:1.5rem;">
        ${pending.length > 1 ? `<div style="padding:10px 14px;border-bottom:1px solid #3d3d3d;">
          <button class="bb-btn ghost" id="approve-all-btn" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Approve all ${pending.length}</button>
        </div>` : ''}
        ${pending.map((u,i) => {
          const carry = u.dormantCarry || 0;
          const totalOnApproval = 1000 + carry;
          return `
          <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;${i<pending.length-1?'border-bottom:1px solid #3d3d3d;':''}">
            <span>${esc(u.username)} ${carry ? `<span style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">(carry: ${fmt(carry)})</span>` : ''}</span>
            <span style="display:flex;gap:6px;">
              <button class="bb-btn" data-regstatus="${esc(u.username)}|APPROVED" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Approve (fund ${fmt(totalOnApproval)})</button>
              <button class="bb-btn ghost" data-regstatus="${esc(u.username)}|REJECTED" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Reject</button>
            </span>
          </div>`;
        }).join('')}
      </div>`}
      <h3>Punters</h3>
      <div class="bb-card" style="padding:0;overflow-x:auto;margin-bottom:1.5rem;">
        <table class="bb-table">
          <thead><tr><th>Username</th><th>Balance</th><th>Adjust</th><th></th></tr></thead>
          <tbody>
            ${punters.slice().sort((a,b)=>a.username.localeCompare(b.username)).map(u => `
              <tr>
                <td>${esc(u.username)}
                  ${u.isAdmin ? ' <span class="bb-pill" style="background:#ffdd00;color:#4a3a10;">admin</span>' : ''}
                  ${u.status==='PENDING' ? ' <span class="bb-pill" style="background:#efece3;color:#9a9a9a;">pending</span>' : ''}
                  ${u.status==='REJECTED' ? ` <span class="bb-pill" style="background:#f3ded9;color:#a3402f;">rejected</span> <span data-regstatus="${esc(u.username)}|APPROVED" style="cursor:pointer;color:#9a9a9a;font-size:clamp(16px, calc(16px + 0.4vw), 19px);text-decoration:underline;">re-approve</span>` : ''}
                  ${u.status==='KICKED' ? ` <span class="bb-pill" style="background:#3a2a26;color:#c0604f;">kicked</span>` : ''}
                  ${u.status==='RESET' ? ` <span class="bb-pill" style="background:#efece3;color:#9a9a9a;">reset \u2014 awaiting re-registration</span>` : ''}
                </td>
                <td>${fmt(u.balance)}</td>
                <td style="display:flex;gap:6px;align-items:center;">
                  <input class="bb-input" type="number" placeholder="+/- clams" id="adj-${esc(u.username)}" style="width:110px;padding:5px 8px;"/>
                  <button class="bb-btn ghost" data-adjust-user="${esc(u.username)}" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Apply</button>
                </td>
                <td style="display:flex;gap:4px;flex-wrap:wrap;">
                  ${u.isAdmin || u.status==='RESET' ? '' : (u.status==='KICKED'
                    ? `<button class="bb-btn ghost" data-regstatus="${esc(u.username)}|APPROVED" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Unkick</button>`
                    : `<button class="bb-btn ghost" data-kick-user="${esc(u.username)}" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Kick</button>`)}
                  ${u.isAdmin || u.status==='RESET' ? '' : `<button class="bb-btn ghost" data-reset-registration="${esc(u.username)}" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">Reset PIN</button>`}
                  ${u.isAdmin ? '' : `<button class="bb-btn ghost" data-delete-account="${esc(u.username)}" style="padding:5px 10px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:var(--bb-danger);border-color:var(--bb-danger);">Delete</button>`}
                </td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>
`;

    const FEEDBACK_HTML = (() => {
      if(state.feedback === null){
        loadFeedback(); // async -- fires off the fetch, current render shows a brief loading state
        return `<h3 style="margin-top:0;">Feedback</h3><p style="color:#9a9a9a;">Loading&hellip;</p>`;
      }
      if(!state.feedback.length){
        return `<h3 style="margin-top:0;">Feedback</h3><p style="color:#9a9a9a;">No complaints filed yet. Give it time.</p>`;
      }
      return `<h3 style="margin-top:0;">Feedback</h3>
        <div class="bb-card">
          ${state.feedback.map(f => `<div style="padding:8px 0;border-bottom:1px solid #333333;">
              <div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;">
                <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${esc(f.username)}</strong>
                <div style="display:flex;align-items:center;gap:8px;">
                  <span style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;white-space:nowrap;">${new Date(f.timestamp).toLocaleString()}</span>
                  <button class="bb-btn ghost" data-delete-feedback="${esc(f.id)}" style="padding:2px 8px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);">Remove</button>
                </div>
              </div>
              <div style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);color:#cfcfcf;margin-top:2px;">${esc(f.category)}</div>
              ${f.comment ? `<div style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);color:#9a9a9a;margin-top:4px;font-style:italic;">"${esc(f.comment)}"</div>` : ''}
            </div>`).join('')}
        </div>`;
    })();

    const bodyByTab = { season: SEASON_HTML, fixtures: FIXTURES_HTML, bets: BETS_HTML, specials: SPECIALS_HTML, punters: PUNTERS_HTML, feedback: FEEDBACK_HTML };
    return renderDiv3PoolPreview() + tabBar + (bodyByTab[state.adminSubTab] || SEASON_HTML);
  }

  function renderAdminBetReviewQueue(bets){
    const all=state.adminBetReviewScope==='all';
    const pending=bets.filter(b=>(b.status||'PENDING')==='PENDING');
    const due=pending.filter(betHasReviewableResult);
    const visible=all?pending:due;
    const actions=(bet,selection,index)=>['WON','LOST','VOID'].map(result=>{
      const attr=bet.selections.length===1?'data-setstatus="'+esc(bet.id+'|'+result)+'"':'data-resolveleg="'+esc(bet.id+'|'+index+'|'+result)+'"';
      const suggestion=computeSuggestedResult(selection.id,selection);
      return '<button class="bb-btn ghost" '+attr+' data-review-confirm="true" style="padding:8px 12px;'+(suggestion===result?'border-color:#ffdd00;':'')+'">'+(result==='VOID'?'Void / refund':result==='WON'?'Won':'Lost')+'</button>';
    }).join('');
    return `<section style="margin-bottom:20px;">
      <h3>Resolve outstanding bets (${due.length})</h3>
      <label>Show <select class="bb-select" id="admin-bet-review-scope"><option value="due" ${!all?'selected':''}>Needs result review</option><option value="all" ${all?'selected':''}>All pending bets — manual override</option></select></label>
      <p style="color:#9a9a9a;">Completed-round bets stay here even when a score is missing or automatic grading is unavailable. Confirm final results before resolving. Won credits the return; Void refunds the stake. Conclusive futures also appear here after confirmed published results, with the mathematical or elimination reason. No settlement or payout occurs until you approve it. Upcoming unresolved bets appear only under All pending bets.</p>
      ${visible.length?visible.map(b=>`<article class="bb-card" style="margin-bottom:10px;min-width:0;overflow-wrap:anywhere;">
        <strong>${esc(b.username)}</strong> · stake ${fmt(b.stake)} · ${esc(b.id)}
        ${suggestedBetResult(b)?'<p style="color:#ffdd00;">Suggested overall bet: '+esc(suggestedBetResult(b))+' — admin approval required. A losing leg loses the multi; pending legs prevent a winning payout.</p>':''}
        ${b.selections.map((selection,index)=>{
          const unresolved=!selection.result||selection.result==='PENDING';
          const suggestion=unresolved?computeSuggestedResult(selection.id,selection):null;
          const parts=selection.id.split('|');
          const round=parts[0]==='STREAK'?(parts[4]==='NEVER'?(findTeamDivision(streakTeam(parts[2])?.name)==='ELIZA CUP (D1)'?26:23):Number(parts[4]?.slice(1))):getPickRound(selection.id);
          const evidence=unresolved?futuresSettlementProof(selection.id):null;
          const note=suggestion?'Suggested: '+suggestion+(evidence?' — '+evidence.reason:''):unresolved?(Number.isInteger(round)&&round<state.currentRound?'Manual review required — missing data, tied outcome or unsupported grading.':'Manual override — outcome not yet determined.'):'Already graded: '+selection.result;
          return `<div style="margin-top:12px;">
            <div>${esc(betSelectionLabel(selection))} · accepted odds ${formatOdds(selection.odds)}</div>
            <div style="margin:6px 0;color:${suggestion?'#ffdd00':'#b0b0b0'};">${esc(note)}</div>
            ${unresolved?'<div style="display:flex;gap:8px;flex-wrap:wrap;">'+actions(b,selection,index)+'</div>':''}
          </div>`;
        }).join('')}
      </article>`).join(''):'<p>No pending bets have a conclusive result or completed-round review flag. All pending bets remain accessible using the selector above.</p>'}
    </section>`;
  }
  async function loadAdminData(){
    const usernames = await getIndex('bilbbet2_users_index');
    const users = (await Promise.all(usernames.map(getUser))).filter(Boolean);
    const betIds = await getIndex('bilbbet2_all_bets_index');
    const bets = (await Promise.all(betIds.map(id => sget('bilbbet2_bet:'+id)))).filter(Boolean);
    const noveltyIds = await getIndex('bilbbet2_novelty_index');
    const novelty = (await Promise.all(noveltyIds.map(id => sget('bilbbet2_novelty:'+id)))).filter(Boolean);
    const suggestionIds = await getIndex('bilbbet2_suggestions_index');
    const suggestions = (await Promise.all(suggestionIds.map(id => sget('bilbbet2_suggestion:'+id)))).filter(Boolean);
    state.adminPunters = users;
    state.adminBets = bets;
    state.novelty = novelty;
    state.suggestions = suggestions;
    await syncRewardContext();
    render();
  }

  // Archives one punter's SETTLED bets (won/lost/void) into their running
  // historical record and legacy "best bets" list, then shrinks their live
  // bet index down to just whatever's still pending. Pending bets are never
  // touched -- they're real, unresolved stakes, not history yet.
  async function archiveBetsForUser(username, seasonLabel){
    const u = await getUser(username);
    if(!u) return null;
    const idxKey = 'bilbbet2_bets_index_' + username.toLowerCase();
    const ids = await getIndex(idxKey);
    const bets = (await Promise.all(ids.map(id => sget('bilbbet2_bet:'+id)))).filter(Boolean);
    const settled = bets.filter(b => (b.status||'PENDING') !== 'PENDING');
    const stillPending = bets.filter(b => (b.status||'PENDING') === 'PENDING');

    if(!settled.length) return { username, archived: 0, pendingLeft: stillPending.length };

    const won = settled.filter(b => b.status === 'WON');
    const lost = settled.filter(b => b.status === 'LOST');
    const voided = settled.filter(b => b.status === 'VOID');
    const seasonSummary = {
      totalBets: settled.length,
      winningBets: won.length,
      winnings: won.reduce((s,b)=>s+displayedBetReturn(b), 0),
      losingBets: lost.length,
      losses: lost.reduce((s,b)=>s+b.stake, 0),
      cashOutBets: settled.filter(b=>b.status==='CASHED_OUT').length,
      cashOutReturn: settled.filter(b=>b.status==='CASHED_OUT').reduce((sum,b)=>sum+displayedBetReturn(b),0),
      cashOutStake: settled.filter(b=>b.status==='CASHED_OUT').reduce((sum,b)=>sum+b.stake,0),
      voidBets: voided.length,
      voidReturn: voided.reduce((s,b)=>s+b.stake, 0),
    };

    // Add this season's numbers on top of whatever's already there, rather
    // than replacing it -- historicalRecord accumulates across every season
    // this way, same shape it's always had.
    const prior = u.historicalRecord || { totalBets:0, winningBets:0, winnings:0, losingBets:0, losses:0, voidBets:0, voidReturn:0 };
    u.historicalRecord = {
      totalBets: prior.totalBets + seasonSummary.totalBets,
      cashOutBets: (prior.cashOutBets||0)+seasonSummary.cashOutBets,
      cashOutReturn: (prior.cashOutReturn||0)+seasonSummary.cashOutReturn,
      cashOutStake: (prior.cashOutStake||0)+seasonSummary.cashOutStake,
      winningBets: prior.winningBets + seasonSummary.winningBets,
      winnings: prior.winnings + seasonSummary.winnings,
      losingBets: prior.losingBets + seasonSummary.losingBets,
      losses: prior.losses + seasonSummary.losses,
      voidBets: prior.voidBets + seasonSummary.voidBets,
      voidReturn: prior.voidReturn + seasonSummary.voidReturn,
    };

    // Legacy "best 3" -- kept as full bet detail (not just a number) for
    // bragging rights, re-ranked across all-time every rollover so it's
    // always the genuine best 3 ever, not 3-per-season piling up forever.
    const candidates = (u.legacyBestBets || []).concat(
      won.map(b => ({
        selections: b.selections, stake: b.stake, combinedOdds: b.combinedOdds,
        potentialReturn: b.potentialReturn, actualReturn: displayedBetReturn(b), status: b.status, timestamp: b.timestamp, season: seasonLabel || null,
      }))
    );
    candidates.sort((a,b) => displayedBetReturn(b) - displayedBetReturn(a));
    u.legacyBestBets = candidates.slice(0, 3);

    // Once-per-season mechanics reset with the season itself.
    u.nearMissBonusUsed = false;
    u.boostUsedRound = null;

    await saveUser(u);
    await sset(idxKey, stillPending.map(b => b.id));
    return { username, archived: settled.length, pendingLeft: stillPending.length };
  }

  // Auto-derives a "YY/YY" season label from a real calendar date, rather
  // than a manually-maintained constant someone has to remember to bump.
  // This league's actual season runs October-May (confirmed directly from
  // round_dates.json: round 1 on 2026-10-16, round 26 on 2027-05-07), so
  // July is used as the cutover -- roughly the middle of the June-September
  // off-season gap, comfortably clear of both the real season's start and
  // end, so a rollover done any time in that realistic window still lands
  // on the correct label.
  function deriveSeasonLabel(date){
    const d = date || new Date();
    const year = d.getFullYear();
    const month = d.getMonth() + 1; // 1-12
    const startYear = month >= 7 ? year : year - 1;
    const yy = n => String(n % 100).padStart(2, '0');
    return `${yy(startYear)}/${yy(startYear + 1)}`;
  }
  // Automates the currentRound risk flagged and accepted earlier this
  // project: a manual admin dropdown, easy to forget to advance, entirely
  // separate from the Python pipeline's own round-counting (which
  // self-derives correctly from real results). Derives the same answer
  // the admin would have picked by hand -- the most recent round whose
  // real kickoff date has arrived -- straight from round_dates.json,
  // so there's nothing to remember. Pure calendar-date string comparison
  // (YYYY-MM-DD), not Date object comparison: JS parses a date-only
  // string as UTC midnight, which could disagree with the site's local
  // "today" by several hours right at a round boundary -- avoided
  // entirely by never constructing a Date from round_dates.json's values
  // at all.
  function deriveCurrentRoundFromDate(date){
    const d = date || new Date();
    const parts = new Intl.DateTimeFormat('en-CA', {timeZone: SYDNEY_TZ, year:'numeric', month:'2-digit', day:'2-digit'}).formatToParts(d);
    const part = type => parts.find(p => p.type === type).value;
    const todayStr = `${part('year')}-${part('month')}-${part('day')}`;
    const roundDates = DATA.round_dates || {};
    const rounds = Object.keys(roundDates).map(Number).sort((a,b) => a-b);
    if(!rounds.length) return 1; // no calendar data -- safe fallback, matches the pre-automation default
    let current = rounds[0];
    for(const r of rounds){
      if(todayStr >= roundDates[String(r)]) current = r;
      else break; // round_dates.json is chronological -- no need to keep checking once we've passed today
    }
    return current;
  }
  // Storage keys use this slash-free form of the season label -- the
  // primary Supabase backend confirmed safe with a literal "/" (plain
  // string column, no path interpretation), but the window.storage
  // fallback's own key constraints weren't worth leaving to chance for
  // zero cost. Display-facing text keeps the familiar "26/27" form.
  function seasonKeyPart(){
    return (state.currentSeasonLabel || 'unversioned').replace('/', '-');
  }

  async function endSeasonRollover(){
    const outgoingSeasonLabel = state.currentSeasonLabel;
    const newSeasonLabel = deriveSeasonLabel();

    const usernames = await getIndex('bilbbet2_users_index');
    const users = (await Promise.all(usernames.map(getUser))).filter(Boolean);
    const nonAdmin = users.filter(u => !u.isAdmin);

    let totalPending = 0;
    for(const u of nonAdmin){
      const ids = await getIndex('bilbbet2_bets_index_' + u.username.toLowerCase());
      const bets = (await Promise.all(ids.map(id => sget('bilbbet2_bet:'+id)))).filter(Boolean);
      totalPending += bets.filter(b => (b.status||'PENDING') === 'PENDING').length;
    }
    const pendingWarning = totalPending > 0
      ? `\n\nHeads up: ${totalPending} bet(s) across all punters are still PENDING -- those will be left untouched and stay live (not archived), so resolve them first if you'd rather they be included in this season's record.`
      : '';
    if(!confirm(`End the ${outgoingSeasonLabel || 'current'} season and start ${newSeasonLabel}? `
      + `This archives everyone's settled bets into their career record (compacted to a summary, plus their best 3 all-time bets kept in full), `
      + `resets Round to 1 with betting open, and clears out this season's cup/playoff fixtures, ECL group draw, `
      + `paused markets, novelty bets, and everyone's pre-season picks/results so the new season starts clean. `
      + `Punter balances are NOT touched -- everyone keeps exactly what they ended the season with. This can't be undone.${pendingWarning}`)) return;

    const results = [];
    for(const u of nonAdmin){
      const r = await archiveBetsForUser(u.username, outgoingSeasonLabel);
      if(r) results.push(r);
    }
    // the global bets index only needs to keep whatever's still pending --
    // everything settled has already been folded into each punter's record
    const stillLiveIds = [];
    for(const u of nonAdmin){
      const ids = await getIndex('bilbbet2_bets_index_' + u.username.toLowerCase());
      stillLiveIds.push(...ids);
    }
    await sset('bilbbet2_all_bets_index', stillLiveIds);

    // Clear every piece of season-specific state that was previously left
    // to silently carry over -- found by checking, for each one, whether it
    // gets persisted and reloaded on boot (all five do). Left stale, the
    // new season would start with last season's cup/playoff matchups still
    // showing, an ECL draw full of teams that may have been relegated, and
    // any markets an admin paused for a since-resolved reason staying
    // suspended for no reason anyone would remember. Deliberately writing
    // these directly rather than calling saveCupFixtures()/etc, since those
    // trigger an auto-pause side effect meant for a single fixture changing
    // mid-season -- not relevant here, since every market gets rebuilt from
    // scratch for the new season anyway.
    state.cupFixtures = { 'FA CUP': [], 'ECL': [] };
    state.playoffFixtures = {};
    state.eclGroups = { A: [], B: [], C: [] };
    state.pausedCategories = {};
    state.seasonClosed = { ELIZA: false, DIV2: false, DIV3: false, ALL: false };
    state.currentSeasonLabel = newSeasonLabel;
    await sset('bilbbet2_cup_fixtures', state.cupFixtures);
    await sset('bilbbet2_playoff_fixtures', state.playoffFixtures);
    await sset('bilbbet2_ecl_groups', state.eclGroups);
    await sset('bilbbet2_paused_categories', state.pausedCategories);
    await sset('bilbbet2_season_closed', state.seasonClosed);
    await sset('bilbbet2_current_season_label', state.currentSeasonLabel);

    // Pre-season picks/results are per-user, unversioned data with nothing
    // anywhere that displays a history of past seasons' picks -- wiped
    // clean rather than archived, since archiving would just be unused
    // plumbing. Reward idempotency keys are versioned by season label
    // (see tipRewardKey and friends) so this wipe is about the picks UI
    // starting fresh, not reward eligibility, which is already safe.
    for(const u of nonAdmin){
      await sdelete(preseasonStorageKey(u.username));
    }
    await sdelete(PRESEASON_RESULTS_KEY);
    state.preseasonResults = null;
    state.preseasonData = null;
    state.preseasonAllPicks = null;
    state.preseasonLeaderboard = null;

    const noveltyIds = await getIndex('bilbbet2_novelty_index');
    await sset('bilbbet2_novelty_index', []);
    state.novelty = [];

    // Clears any override rather than forcing round 1 permanently -- the
    // new season's own round_dates.json will correctly derive round 1
    // right now (pre-season) and advance automatically from there on its
    // own, same as a normal season needs no admin action at all.
    await clearCurrentRoundOverride();
    await reopenBetting();

    const archivedCount = results.reduce((s,r)=>s+r.archived, 0);
    alert(`${outgoingSeasonLabel || 'Season'} archived: ${archivedCount} settled bet(s) folded into career records across ${results.length} punter(s). `
      + `New season set to ${newSeasonLabel}. Round reset to 1, betting reopened. Cup/playoff fixtures, ECL draw, paused markets, season-closed flags, `
      + `pre-season picks/results, and ${noveltyIds.length} novelty bet(s) cleared. `
      + `Balances left untouched.`);
    await loadAdminData();
  }

  async function saveCurrentRound(round){
    const advanced = round !== state.currentRound;
    // Sets an explicit OVERRIDE now, not the plain persisted value directly
    // -- this is meant for a genuine edge case round_dates.json doesn't
    // reflect, not the normal weekly flow, which no longer needs any
    // admin action at all.
    await sset('bilbbet2_current_round_override', round);
    state.currentRoundOverride = round;
    state.currentRound = round;
    if(advanced && !state.manualBettingControl){
      // Moving to a new round starts that round's betting fresh, regardless
      // of how the previous round was left -- unless manualBettingControl
      // is on, in which case the admin has explicitly asked to make this
      // decision themselves every time, rather than have it made for them
      // just because the round ticked over.
      state.roundBettingOpen = true;
      await sset('bilbbet2_round_betting_open', true);
    }
    render();
    if(advanced) loadHomeStats();
  }

  // Returns to automatic date-derivation, clearing whatever override is
  // currently set -- the normal path once a new season starts (the new
  // season's round_dates.json will correctly derive round 1 and advance
  // on its own from there), or any time an admin decides an override is
  // no longer needed.
  async function clearCurrentRoundOverride(){
    let derived;
    try {
      await sdelete('bilbbet2_current_round_override');
      if(await sget('bilbbet2_current_round_override') !== null)
        throw new Error('The round override is still present. Reload and retry.');
      derived=Number(await secureRpc('bilbbet_current_round'));
    } catch(error){
      state.error='Could not return to automatic rounds: '+error.message;
      render();
      return;
    }
    state.currentRoundOverride = null;
    state.currentRound = derived; state.h2hRound = derived; state.leadingAtRound = derived; state.specialsRound = derived;
    state.error='';
    state.info='Automatic rounds enabled. The calendar currently selects Round '+derived+'. Betting controls are unchanged.';
    render();
    loadHomeStats();
  }

  async function closeBettingNow(scope){
    state.roundBettingOpen = false;
    state.closeScope = scope || 'h2h';
    await sset('bilbbet2_round_betting_open', false);
    await sset('bilbbet2_close_scope', state.closeScope);
    render();
  }

  async function reopenBetting(){
    state.roundBettingOpen = true;
    await sset('bilbbet2_round_betting_open', true);
    render();
  }

  async function requestOddsRefresh(){
    state.oddsRefreshRequested = true;
    await sset('bilbbet2_odds_refresh_requested', true);
    render();
  }

  async function clearOddsRefreshRequest(){
    state.oddsRefreshRequested = false;
    await sset('bilbbet2_odds_refresh_requested', false);
    render();
  }

  async function saveCupFixtures(comp){
    await sset('bilbbet2_cup_fixtures', state.cupFixtures);
    // Same safeguard as the ECL group draw -- a cup fixture change (a real
    // draw becoming known) makes that competition's stage-progression
    // markets stale, so they are paused until reviewed. Only the competition
    // that changed is paused; with no competition given, both are (the
    // conservative original behaviour).
    if(!comp || comp === 'FA CUP') await autoPauseCupStageMarkets('FACUP', 'fa_cup_markets');
    if(!comp || comp === 'ECL') await autoPauseCupStageMarkets('ECL', 'ecl_markets');
    render();
    // ECL group prices depend on the matchday fixtures, so republish them from
    // the new fixtures straight away instead of waiting for a manual retry.
    if(comp === 'ECL' && state.user?.isAdmin){
      try{
        const {field,pot1}=eclDrawField();
        if(!BilbbetEcl.nextSlot(state.eclGroups,pot1)) await saveEclDraw(state.eclGroups);
      }catch(error){ state.error='Fixtures saved, but group prices were not republished: '+error.message+' Use "Retry / refresh group prices".'; render(); }
    }
  }

  async function savePlayoffFixtures(){
    await sset('bilbbet2_playoff_fixtures', state.playoffFixtures);
    render();
  }

  // Safeguard against exactly the risk flagged: once a real group draw (or
  // cup fixture) becomes known, the stage-progression markets (reach
  // knockout/SF/final, win) computed BEFORE that draw are instantly stale --
  // and if the market stays open in the gap between the draw becoming known
  // and someone recomputing real odds for it, that gap is gameable by anyone
  // who knows the draw before the system reflects it. So any admin change to
  // a group draw or cup fixtures immediately pauses every stage-outcome
  // MARKET for that whole competition (one flag per market, covering every
  // team in it at once) -- forcing a fresh, explicit unpause (ideally after
  // recomputing real odds) before anyone can bet on it again.
  async function autoPauseCupStageMarkets(cupTag, marketsKey){
    const stageMarketKeys = Object.keys(FUTURES[marketsKey] || {});
    if(!stageMarketKeys.length) return;
    for(const marketKey of stageMarketKeys){
      state.pausedCategories[cupTag+'|'+marketKey] = true;
    }
    await sset('bilbbet2_paused_categories', state.pausedCategories);
  }

  const eclProjectionCache=new Map();
  let eclDrawSaving=false,eclDrawPolling=false;
  function canonicalEclGroups(groups){
    return Object.fromEntries(Object.entries(groups).map(([g,teams])=>[g,teams.map(t=>t?resolveTeamName(t):null)]));
  }
  function eclDrawField(){
    const rules=ROSTER_RULES.ecl_rules;
    if(!rules||rules.season!=='2026-27')throw new Error('Confirmed ECL draw rules are missing.');
    const field=rules.field_team_ids.map(id=>{
      const row=DATA.admin_teams.find(t=>String(t.id).padStart(3,'0')===id);
      if(!row)throw new Error('Unknown ECL team ID '+id);return {id,name:row.name};
    });
    if(field.length!==12||new Set(FUTURES.ecl_field).size!==12||FUTURES.ecl_field.some(name=>!field.some(t=>sameTeam(t.name,name))))throw new Error('ECL field differs from the confirmed 12 entrants.');
    return {rules,field,pot1:field.filter(t=>rules.pot1_team_ids.includes(t.id)).map(t=>t.name)};
  }
  function eclGroupFingerprint(group,groups=state.eclGroups){
    const {field,rules}=eclDrawField(),ids=(groups[group]||[]).filter(Boolean).map(t=>field.find(f=>f.name===t)?.id);
    const inputs=ids.map(id=>{const name=field.find(t=>t.id===id).name,entry=DATA.team_strength_tiers?.teams?.[id];return [id,H2H_HISTORY[name],H2H_CUP_SHIFT[name],H2H_VARIANCE_WIDEN[name],DATA.real_results?.[name],DATA.roddy_results?.[name],entry,DATA.team_strength_tiers?.weekly_score_anchors?.[entry?.tier]];});
    const fixtures=(state.cupFixtures.ECL||[]).filter(f=>rules.group_matchdays.includes(Number(f.round))).map(f=>[Number(f.round),field.find(t=>sameTeam(t.name,f.teamA))?.id,field.find(t=>sameTeam(t.name,f.teamB))?.id]).filter(f=>ids.includes(f[1])&&ids.includes(f[2])).map(([r,a,b])=>[r,...[a,b].sort()]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const known=rules.group_matchdays.filter(r=>r<state.currentRound).map(r=>[r,ids.map(id=>REAL_RESULTS[field.find(t=>t.id===id).name]?.[r-1])]);
    const text=JSON.stringify([BilbbetEcl.VERSION,ids,inputs,allPool,DATA.team_strength_tiers?.enabled,rules.group_matchdays,known,fixtures]);
    let hash=2166136261;for(const c of text){hash^=c.charCodeAt(0);hash=Math.imul(hash,16777619);}return (hash>>>0).toString(16);
  }
  function eclGroupProjection(group,groups=state.eclGroups){
    const {field,pot1,rules}=eclDrawField();BilbbetEcl.validate(field.map(t=>t.name),pot1,groups);
    const teams=BilbbetEcl.slots(groups[group]||[],pot1);
    if(teams.some(t=>!t))return [];
    const key=eclGroupFingerprint(group,groups);if(eclProjectionCache.has(key))return eclProjectionCache.get(key);
    const byId=new Map(field.map(t=>[t.id,t.name])),ids=teams.map(t=>field.find(f=>f.name===t).id),fixtures={},scores={};
    for(const round of rules.group_matchdays){
      fixtures[round]=(state.cupFixtures.ECL||[]).filter(f=>Number(f.round)===round&&teams.includes(resolveTeamName(f.teamA))&&teams.includes(resolveTeamName(f.teamB)))
        .map(f=>[field.find(t=>t.name===resolveTeamName(f.teamA)).id,field.find(t=>t.name===resolveTeamName(f.teamB)).id]);
      if(round<state.currentRound)scores[round]=Object.fromEntries(ids.map(id=>[id,REAL_RESULTS[byId.get(id)]?.[round-1]]));
    }
    const sample=(id,n,random,round)=>{
      const team=byId.get(id),info=teamInfoCup[team];let values;
      if(tierH2HSamplers[team])values=tierH2HSamplers[team](n,random);
      else if(info){values=Array.from({length:n},()=>info.own&&random()<info.w?info.own(1,random)[0]:info.baseline(1,random)[0]);}
      else values=sampleTeam(team,n,random,Math.min(round,state.currentRound));
      const form=h2hFormAdjustment(team,Math.min(round,state.currentRound));
      const prior=tierH2HSamplers[team]?.mean??(info?.own?info.w*info.own.mean+(1-info.w)*info.baseline.mean:info?.baseline.mean);
      const shift=form.played&&Number.isFinite(prior)?Math.max(-12,Math.min(12,form.played/(form.played+8)*(form.mean-prior))):0;
      return values.map(v=>Math.max(0,Math.round(v+shift)));
    };
    const rows=BilbbetEcl.winnerProbabilities(ids,sample,{key,rounds:rules.group_matchdays,fixtures,scores}).map(row=>({team:byId.get(row.team),teamId:row.team,pct:row.pct,qualifyPct:row.qualifyPct,placePct:row.placePct,...toOdds(row.pct),fingerprint:key}));
    if(eclProjectionCache.size>8)eclProjectionCache.clear();eclProjectionCache.set(key,rows);return rows;
  }
  function eclGroupQuotes(groups){
    const {rules}=eclDrawField(),quotes=[];
    for(const group of ['A','B','C'])for(const row of eclGroupProjection(group,groups)){
      const odds=row.odds??1.01,id='ECLGROUP|'+group+'|'+row.team;
      quotes.push({id,team:row.team,team_id:row.teamId,odds,baseOdds:odds,prices:[odds],label:row.team+' to win ECL Group '+group,
        type:'ECLGROUP',category:'ECLGROUP|'+group,exclusive:'ECLGROUP|'+group,featured:false,round:rules.group_matchdays[2],bettable:!row.suspended,
        safetyGroup:'ECLGROUP|'+group,safetyOutcome:row.team,safetySize:4,eclModelVersion:BilbbetEcl.VERSION,eclFingerprint:row.fingerprint});
    }
    return quotes;
  }
  async function saveEclDraw(groups){
    if(!state.user?.isAdmin||eclDrawSaving)return;
    let saved=false;
    eclDrawSaving=true;state.error='';state.info='Saving ECL draw and publishing completed groups…';render();
    try{
      const {field,pot1}=eclDrawField();BilbbetEcl.validate(field.map(t=>t.name),pot1,groups);
      const response=await secureRpc('bilbbet_commit_ecl_draw',{p_groups:groups,p_quotes:eclGroupQuotes(groups),p_field:field,p_expected_groups:state.eclDrawStoredGroups||state.eclGroups});
      saved=true;state.eclDrawStoredGroups=response.groups;state.eclGroups=canonicalEclGroups(response.groups);state.eclGroupAdminPick='';
      if(!await refreshSubmissionControls())throw new Error('Could not reload betting controls.');await loadTrustedPrices();
      state.info='Draw saved. Live group prices: '+(response.published_groups.join(', ')||'none yet — awaiting four teams')+'. Overall ECL futures stay paused until regenerated from the confirmed draw.';
    }catch(error){state.info='';state.error=(saved?'Draw saved and prices published, but this screen could not refresh. Retry the refresh: ':'Could not confirm the ECL draw save; refresh before retrying: ')+error.message;}
    finally{eclDrawSaving=false;render();}
  }
  async function assignEclGroup(group,team){
    try{const {field,pot1}=eclDrawField(),next=BilbbetEcl.commit(field.map(t=>t.name),pot1,state.eclGroups,team);
      if(next.slot[0]!==group)throw new Error('The next official draw slot is '+next.slot+'.');
      await saveEclDraw(next.groups);
    }catch(error){state.error=error.message;render();}
  }
  async function removeEclGroupTeam(group,team){
    if(!state.user?.isAdmin||!confirm('Correct this draw position? Group prices will be replaced; accepted bets keep their original odds.'))return;
    const groups=JSON.parse(JSON.stringify(state.eclGroups));groups[group]=groups[group].map(t=>t===team?null:t);await saveEclDraw(groups);
  }
  async function clearEclGroups(){
    if(state.user?.isAdmin&&confirm('Clear the ECL draw? Existing accepted bets are retained and group betting will close.'))await saveEclDraw({A:[],B:[],C:[]});
  }
  function renderEclDrawAdmin(){
    if(typeof BilbbetEcl==='undefined')return '<p>Reload the site to load the ECL draw tools.</p>';
    try{
      const {field,pot1}=eclDrawField();BilbbetEcl.validate(field.map(t=>t.name),pot1,state.eclGroups);
      const next=BilbbetEcl.nextSlot(state.eclGroups,pot1);
      const assigned=Object.values(state.eclGroups).flat().filter(Boolean);
      const eligible=next?field.filter(t=>!assigned.includes(t.name)&&pot1.includes(t.name)===(next[1]==='4')):[];
      return `<h3>Live ECL draw</h3><div class="bb-card"><p>Next draw position: <strong>${next||'Draw complete'}</strong>${next?' · Pot '+(next[1]==='4'?'1 (non-D1)':'2 (D1)'):''}. Each completed group is priced and published when committed.</p>
        ${['A','B','C'].map(g=>`<h4>Group ${g}</h4>`+BilbbetEcl.slots(state.eclGroups[g]||[],pot1).map((t,i)=>`<div style="padding:6px 0;display:flex;gap:8px;align-items:center;"><strong>${g}${i+1}</strong><span style="flex:1;">${t?teamLogo(t,22)+' '+esc(t):'Awaiting draw'}</span>${t?`<button class="bb-btn ghost" data-remove-eclteam="${g}|${esc(t)}" ${eclDrawSaving?'disabled':''}>Correct</button>`:''}</div>`).join('')).join('')}
        ${next?`<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;"><select class="bb-select" id="ecl-group-pick"><option value="">Select drawn team…</option>${eligible.map(t=>`<option value="${esc(t.name)}">${esc(t.name)}</option>`).join('')}</select><button class="bb-btn" data-assign-eclgroup="${next[0]}" ${eclDrawSaving?'disabled':''}>Commit to ${next}</button></div>`:''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;"><button class="bb-btn ghost" id="retry-ecl-publication" ${eclDrawSaving?'disabled':''}>Retry / refresh group prices</button><button class="bb-btn ghost" id="clear-ecl-groups-btn" ${eclDrawSaving?'disabled':''}>Clear draw</button>${!next?'<button class="bb-btn" id="export-ecl-draw">Download confirmed draw for futures refresh</button>':''}</div>
        <p style="color:var(--bb-text-muted);">3 points for a win, 1 for a draw; fantasy points scored break table ties. The top two qualify from each group, with the best two qualifiers earning semifinal byes. Official GW8 match fixtures are entered separately.</p></div>`;
    }catch(error){return '<p role="alert">ECL draw needs review: '+esc(error.message)+'</p>';}
  }
  function computeGroupWinnerMarket(teams,nSim){
    const group=Object.keys(state.eclGroups).find(g=>(state.eclGroups[g]||[]).filter(Boolean).length===4&&teams.every(t=>state.eclGroups[g].includes(t)));
    return group?eclGroupProjection(group):[];
  }
  function eclPlacesLine(row){
    if(!row||!Array.isArray(row.placePct))return '';
    const place=row.placePct.map((v,i)=>['1st','2nd','3rd','4th'][i]+' '+Math.round(v)+'%').join(' · ');
    return '<br><small style="color:var(--bb-text-muted);font-weight:normal;">Finish: '+place+' · Top 2 (qualify): '+Math.round(row.qualifyPct)+'%</small>';
  }
  function renderEclGroupBox(group){
    const teams=(state.eclGroups[group]||[]).filter(Boolean),complete=teams.length===4;
    let html=`<div class="bb-card" style="margin-bottom:14px;"><h3>Group ${esc(group)} · ${teams.length}/4</h3>`;
    if(!complete)return html+teams.map(t=>`<p>${teamLogo(t,24)} ${esc(t)}</p>`).join('')+'<p>Awaiting the remaining teams. Betting opens after the group is committed and prices are published.</p></div>';
    if(state.currentRound>13)return html+teams.map(t=>`<p>${teamLogo(t,24)} ${esc(t)}</p>`).join('')+'<p>Group stage complete · betting closed.</p></div>';
    try{
      const fingerprint=eclGroupFingerprint(group),quotes=teams.map(t=>trustedPrices.get('ECLGROUP|'+group+'|'+t));
      const ready=quotes.every(q=>q&&q.eclModelVersion===BilbbetEcl.VERSION&&q.eclFingerprint===fingerprint);
      if(!collectingTrustedPrices&&!ready)return html+'<p>Group complete · awaiting price publication.</p></div>';
      const rows=collectingTrustedPrices?eclGroupProjection(group):quotes.map(q=>({team:q.team,odds:q.odds,suspended:q.bettable===false}));
      let places=new Map();try{places=new Map(eclGroupProjection(group).map(r=>[r.team,r]));}catch(error){}
      html+='<p style="margin:4px 0;"><strong>Market: Group '+esc(group)+' winner</strong> — each price is the team finishing 1st after all three matchdays (GW8, GW10, GW13).</p><p style="color:var(--bb-text-muted);margin:0 0 8px;font-size:0.9em;">Top two in each group reach the knockout stage. Small print under each team shows the model chance of each finishing place; the Reach Knockout Stage futures are the same top-two chance.</p>';
      for(const row of rows.sort((a,b)=>(a.odds??Infinity)-(b.odds??Infinity))){
        const id='ECLGROUP|'+group+'|'+row.team,blocked=row.suspended||isPickBlocked(id);
        html+=`<div class="bb-outcome ${state.slip.some(s=>s.id===id)?'selected':''}" ${blocked?'aria-disabled="true"':`data-pick="${esc(id)}" data-label="${esc(row.team+' to win ECL Group '+group)}" data-odds="${row.odds}"`} style="${blocked?'opacity:0.6;':''}"><span>${teamLogo(row.team,24)} ${esc(row.team)}${eclPlacesLine(places.get(row.team))}</span><strong>${row.suspended?'Suspended':formatOdds(row.odds)}${blocked&&!row.suspended?' · closed':''}</strong></div>`;
      }
      return html+'</div>';
    }catch(error){return html+'<p role="alert">Prices need review: '+esc(error.message)+'</p></div>';}
  }
  function renderEclGroups(){
    return '<h3>ECL live draw</h3><p>GW8, GW10 and GW13 · top two from each group qualify · two semifinal byes.</p><p><button class="bb-btn ghost" id="download-ecl-model">Download ECL calculator data</button><br><small>Latest published model inputs · timestamped JSON for the standalone draw sheet. <a href="sheets/BilbbetEcl.gs.txt" download="BilbbetEcl.gs">Download sheet installer</a></small></p>'+(state.eclDrawReadError?'<p role="status">Could not refresh the live draw. Showing the last published view; retrying automatically.</p>':'')+['A','B','C'].map(renderEclGroupBox).join('');
  }
  async function buildEclModelDownload(){
    // Fetch published inputs rather than exporting a potentially old browser session.
    // A second pass detects a deployment changing files during this download.
    const names=['admin_teams','h2h_history','h2h_cup_shift','h2h_variance_widen','team_strength_tiers','roddy_results','real_results','roster_rules','futures','h2h_divisions','round_dates'];
    const readInputs=async()=>Object.fromEntries(await Promise.all(names.map(async name=>{
      const response=await fetch('data/'+name+'.json',{cache:'no-store'});
      if(!response.ok)throw new Error('Could not refresh '+name+' (HTTP '+response.status+').');
      return [name,await response.json()];
    })));
    const first=await readInputs(),inputs=await readInputs();
    if(JSON.stringify(first)!==JSON.stringify(inputs))throw new Error('Published data changed during the download. Please retry.');
    const rules=inputs.roster_rules.ecl_rules;
    if(!rules||!Array.isArray(rules.field_team_ids)||rules.field_team_ids.length!==12)throw new Error('The confirmed 12-team ECL field is missing.');
    const ids=rules.field_team_ids.map(id=>String(id).padStart(3,'0'));
    if(new Set(ids).size!==12)throw new Error('The ECL field contains duplicate IDs.');
    const teams=ids.map(id=>{
      const matches=inputs.admin_teams.filter(t=>String(t.id).padStart(3,'0')===id);
      if(matches.length!==1||!matches[0].name)throw new Error('Ambiguous or missing ECL team ID '+id+'.');
      const team=matches[0],name=team.name;
      if(!inputs.futures.ecl_field.includes(name))throw new Error('Published ECL field and registry disagree.');
      const aliases=String(team.prev_names||'').split(',').map(s=>s.trim()).filter(Boolean);
      return {id,name,aliases,pot:rules.pot1_team_ids.includes(id)?1:2};
    });
    const view=await secureRpc('bilbbet_ecl_draw_view');
    if(!Array.isArray(view.fixtures))throw new Error('Could not read the published ECL fixtures. Please retry.');
    // Only public model data goes into this export, never session/user/betting data.
    const data={h2h_history:inputs.h2h_history,h2h_cup_shift:inputs.h2h_cup_shift,
      h2h_variance_widen:inputs.h2h_variance_widen,team_strength_tiers:inputs.team_strength_tiers,
      roddy_results:inputs.roddy_results,real_results:inputs.real_results,h2h_divisions:inputs.h2h_divisions};
    const source=formScoreTable(inputs.real_results,inputs.roddy_results); // H2H form ignores chips
    const active=Object.values(inputs.h2h_divisions).flat();
    const form_rounds=Array.from({length:26},(_,i)=>i+1).filter(r=>inputs.round_dates[r]&&Date.now()>=sydneyKickoffUTC(inputs.round_dates[r])&&active.every(t=>Number.isFinite(source[t]?.[r-1])));
    const model={model_version:BilbbetEcl.VERSION,season:rules.season,current_round:state.currentRound,
      price_margin:0.05,market:'ecl_group_winner',rules,teams,data,form_rounds,fixtures:view.fixtures};
    const encoded=new TextEncoder().encode(JSON.stringify(model));
    const digest=await crypto.subtle.digest('SHA-256',encoded);
    const fingerprint=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
    return {schema_version:2,exported_at_utc:new Date().toISOString(),source:'Bilbbet published ECL model inputs',
      fingerprint,model,note:'Snapshot, not a live connection. Refresh this file before the draw. Group winner prices are not H2H win or advancement prices.'};
  }
  async function downloadEclModel(button){
    if(button.disabled)return;
    button.disabled=true;button.textContent='Refreshing calculator data…';
    try{
      const snapshot=await buildEclModelDownload();
      const url=URL.createObjectURL(new Blob([JSON.stringify(snapshot,null,2)+'\n'],{type:'application/json'}));
      const link=document.createElement('a');link.href=url;
      link.download='bilbbet-ecl-calculator-'+snapshot.exported_at_utc.replace(/[:.]/g,'-')+'.json';
      document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
      button.textContent='Downloaded latest calculator data';
    }catch(error){button.textContent='Download ECL calculator data';alert('Download failed: '+error.message+' No older snapshot was substituted.');}
    finally{button.disabled=false;}
  }
  async function refreshPublicEclDraw(){
    if(eclDrawPolling||eclDrawSaving||document.hidden||state.activeTab!=='FUTURES'||state.futuresSubTab!=='ECL'||state.futureMarketTab!=='groups')return;
    eclDrawPolling=true;
    try{
      const data=await secureRpc('bilbbet_ecl_draw_view');
      const groups=data.groups||{A:[],B:[],C:[]},list=data.quotes;
      const before=JSON.stringify([state.eclGroups,state.pausedCategories,state.cupFixtures.ECL,[...trustedPrices.values()].filter(q=>q.id.startsWith('ECLGROUP|'))]);
      state.eclDrawStoredGroups=groups;state.eclGroups=canonicalEclGroups(groups);if(data.paused_categories)state.pausedCategories=data.paused_categories;
      state.cupFixtures.ECL=data.fixtures;
      trustedPrices=new Map([...trustedPrices].filter(([id])=>!id.startsWith('ECLGROUP|')));for(const q of list)trustedPrices.set(q.id,q);
      const after=JSON.stringify([state.eclGroups,state.pausedCategories,state.cupFixtures.ECL,list.filter(q=>q.id.startsWith('ECLGROUP|'))]);
      const wasError=state.eclDrawReadError;state.eclDrawReadError=false;if(before!==after||wasError)render();
    }catch(error){if(!state.eclDrawReadError){state.eclDrawReadError=true;render();}}
    finally{eclDrawPolling=false;}
  }
  function exportEclDraw(){
    const {rules,field,pot1}=eclDrawField();if(BilbbetEcl.nextSlot(state.eclGroups,pot1))throw new Error('Finish the draw before exporting.');
    const value={...rules,groups:Object.fromEntries(['A','B','C'].map(g=>[g,state.eclGroups[g].map(name=>field.find(t=>t.name===name).id)]))};
    const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)+'\n'],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='official_ecl_draw.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function saveCupOverrides(){
    await sset('bilbbet2_cup_overrides', state.cupCalendarOverrides);
    render();
  }

  async function adjustPunterBalance(username, delta){
    if(!delta){ return; }
    await withUserLock(username, async () => {
      const u = await getUser(username);
      if(!u) return;
      u.balance += delta;
      await saveUser(u);
      await logTransaction(username, 'ADMIN_ADJUSTMENT', delta, u.balance, `Balance ${delta>0?'increased':'decreased'} by an admin`);
      if(state.user.username.toLowerCase() === username.toLowerCase()) state.user = u;
    });
    await loadAdminData();
  }

  async function updateRegistrationStatus(username, newStatus){
    await applyRegistrationStatus(username, newStatus);
    await loadAdminData();
  }

  // Replacement PIN recovery retains the existing account and all records.
  async function resetRegistration(username){
    if(!confirm(`Issue a replacement PIN for ${username}? Their existing balance and bets will be retained, and their signed-in sessions will end.`))return;
    try{
      const pin=await secureRpc('bilbbet_reset_pin',{p_username:username});
      alert(`Replacement PIN for ${username}: ${pin}\nShare this privately. The player can select "Have a replacement PIN? Choose your own" on the login screen. Their balance and bets are retained.`);
      await loadAdminData();
    }catch(e){alert(e.message);}
  }

  async function applyRegistrationStatus(username, newStatus){
    const u = await withUserLock(username, async () => {
      const fresh = await getUser(username);
      if(!fresh) return null;
      fresh.status = newStatus;
      if(newStatus === 'APPROVED' && !fresh.everFunded){
        const carry = fresh.dormantCarry || 0;
        const bonus = 1000 + carry;
        fresh.balance += bonus;
        fresh.everFunded = true;
        await saveUser(fresh);
        await logTransaction(username, 'REGISTRATION_BONUS', bonus, fresh.balance, carry > 0 ? `Registration bonus (1,000 + ${carry} carried over from last season)` : 'Registration bonus');
        return fresh;
      }
      await saveUser(fresh);
      return fresh;
    });
    if(!u) return;
    if(state.user.username.toLowerCase() === username.toLowerCase()) state.user = u;
  }

  async function approveAllPending(){
    const pending = (state.adminPunters||[]).filter(u => (u.status||'APPROVED') === 'PENDING');
    if(!pending.length) return;
    if(!confirm(`Approve all ${pending.length} pending registrations?`)) return;
    for(const u of pending){
      await applyRegistrationStatus(u.username, 'APPROVED');
    }
    await loadAdminData();
  }

  function surpriseMe(){
    if(rejectAdminParticipation())return;
    if(!state.user){
      alert('You must log in first to place a bet.');
      state.loginModalOpen = true;
      render();
      return;
    }
    let list, tagPrefix;
    if(state.activeTab === 'FUTURES' && state.futuresSubTab === 'RODDY'){
      list = FUTURES.roddy[state.futureMarketTab];
      tagPrefix = 'FUT|RODDY|'+state.futureMarketTab+'|';
    } else if(state.activeTab === 'FUTURES' && FUTURE_DIVS.includes(state.futuresSubTab)){
      list = FUTURES.divisions[state.futuresSubTab][state.futureMarketTab];
      tagPrefix = 'FUT|'+state.futuresSubTab+'|'+state.futureMarketTab+'|';
    } else {
      return;
    }
    const NEGATIVE_FUT_MARKETS = ['relegation_pct', 'wooden_spoon_pct', 'bottom3_pct', 'bottom_half_pct', 'miss_top3_pct', 'miss_top_half_pct', 'roddy_miss_top3_pct', 'roddy_miss_top5_pct', 'roddy_miss_top10_pct'];
    const excludeSelf = state.user && NEGATIVE_FUT_MARKETS.includes(state.futureMarketTab);
    const eligible = (list||[]).filter(o => !o.suspended && !(excludeSelf && isOwnTeam(o.team)));
    if(!eligible.length){ alert('Nothing to surprise you with here.'); return; }
    const pick = eligible[Math.floor(Math.random()*eligible.length)];
    const id = tagPrefix + pick.team;
    if(state.slip.some(s=>s.id===id)){ alert(pick.team+' is already in your slip!'); return; }
    if(isFeaturedPick(id) && state.user && state.user.featuredPickUsedRound === state.currentRound){
      alert("You've already used this round's featured pick in another bet \u2014 only one featured (boosted) pick per round.");
      return;
    }
    const conflict = findConflict(id);
    if(conflict){ alert("Can't add that selection \u2014 " + conflict.msg + "."); return; }
    state.slip.push({id, label: pick.team, odds: pick.odds, singleStake: state.stake});
    render();
    alert('Surprise pick added: '+pick.team+' @ '+formatOdds(pick.odds));
  }

  function exportBetsToCSV(){
    // Exports whatever the current filter selection shows (see the filter
    // bar above "All registered bets"), not every bet ever placed -- an
    // admin filtering down to one player or one status is almost always
    // about to want exactly that slice, not the full table.
    const filterUser = (state.adminBetsFilterUser || '').trim().toLowerCase();
    const filterStatus = state.adminBetsFilterStatus || 'ALL';
    const filterType = state.adminBetsFilterType || 'ALL';
    const bets = (state.adminBets || []).filter(b => {
      if(filterUser && !b.username.toLowerCase().includes(filterUser)) return false;
      if(filterStatus !== 'ALL' && (b.status||'PENDING') !== filterStatus) return false;
      if(filterType === 'SINGLE' && b.selections.length !== 1) return false;
      if(filterType === 'MULTI' && b.selections.length <= 1) return false;
      return true;
    });
    const rows = [['Placed','User','Selections','Stake','Combined Odds','Return / Potential','Status']];
    bets.forEach(b => {
      const selText = b.selections.map(s => betSelectionLabel(s)+' ('+formatOdds(s.odds)+')').join(' | ');
      rows.push([fmtDate(b.timestamp), b.username, selText, b.stake, b.combinedOdds.toFixed(2), displayedBetReturn(b), b.status||'PENDING']);
    });
    const csv = rows.map(r => r.map(cell => '"'+String(cell).replace(/"/g,'""')+'"').join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'bilbbet-bets-'+new Date().toISOString().slice(0,10)+'.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // How much of a bet's stake comes back to the punter for a given status.
  // PENDING/LOST: nothing (stake was already taken at placement and stays gone unless
  // voided). WON: the full potential return. VOID: just the original stake refunded,
  // as if the bet never happened.
  function displayedBetReturn(bet){
    if(typeof bet.actualReturn === 'number') return bet.actualReturn;
    const status = bet.status || 'PENDING';
    if(status === 'CASHED_OUT') return Number(bet.cashOut?.amount || 0);
    if(status === 'VOID') return bet.stake;
    if(status === 'LOST') return 0;
    if(!Array.isArray(bet.selections)) return bet.potentialReturn;
    return settlementCredit('WON', bet);
  }
  function settlementCredit(status, bet){
    if(status === 'WON'){
      const voids = bet.selections.filter(s => s.result === 'VOID');
      if(voids.length === bet.selections.length) return bet.stake;
      const divisor = voids.reduce((product, s) => product * s.odds, 1);
      if(!Number.isFinite(divisor) || divisor <= 0) throw new Error('Invalid void-leg odds; review required');
      return voids.length ? round2(bet.stake * bet.combinedOdds / divisor) : bet.potentialReturn;
    }
    if(status === 'VOID') return bet.stake;
    return 0;
  }

  // Applies the balance change for a status transition without reloading admin data
  // or re-rendering -- used directly by batch operations (like resolving a novelty
  // item that settles several bets at once) so they can do a single reload at the end
  // instead of one per bet.
  async function settleBetAtomically(betId, result, leg = null){
    if(!supabaseClient) throw new Error('Settlement needs the live database; no balance was changed.');
    const { data, error } = await supabaseClient.rpc('bilbbet_settle_bet', {
      p_bet_id: betId, p_result: result, p_leg: leg
    });
    if(error) throw new Error('Settlement was not confirmed. Reload and retry; the database prevents duplicate credit. ' + error.message);
    if(!data?.bet || !data?.user) throw new Error('Unexpected settlement response; reload before continuing.');
    if(state.user && state.user.username.toLowerCase() === data.user.username.toLowerCase()) state.user = data.user;
    return data;
  }

  async function applyBetStatus(betId, newStatus){
    try { await settleBetAtomically(betId, newStatus); }
    catch(e){ alert(e.message); throw e; }
  }

  async function setBetStatus(betId, newStatus){
    await applyBetStatus(betId, newStatus);
    await loadAdminData();
  }

  async function resolveSelectionResult(betId, index, result){
    try { await settleBetAtomically(betId, result, index); }
    catch(e){ alert(e.message); throw e; }
    await loadAdminData();
  }

  // ---------- Specials / Novelty ----------
  function noveltyCounterEligible(item){
    return item?.id==='mu0cx3prmxo3h'||!!item?.counter;
  }
  function noveltyCounterText(item){
    const c=item?.counter;
    if(!c||!Number.isSafeInteger(c.value)||c.value<0)return 'Moderator tracker: not set yet';
    const unit=c.unit==='deadlines'?'missed trade deadlines':'days';
    return 'Moderator tracker: '+c.value+' '+unit;
  }
  function renderNoveltyCounter(item){
    return noveltyCounterEligible(item)?'<small style="display:block;color:#bac7d4;margin-top:5px;" data-novelty-counter="'+esc(item.id)+'">'+esc(noveltyCounterText(item))+'</small>':'';
  }
  function renderNoveltyCounterControls(item){
    if(!state.user?.isAdmin||!noveltyCounterEligible(item))return '';
    const c=item.counter||{};
    return '<div style="display:flex;gap:8px;align-items:end;flex-wrap:wrap;margin:10px 0;"><label>Moderator counter<input class="bb-input" type="number" min="0" step="1" id="novelty-count-'+esc(item.id)+'" value="'+(Number.isSafeInteger(c.value)&&c.value>=0?c.value:'')+'" placeholder="Current count"></label><label>Unit<select class="bb-input" id="novelty-unit-'+esc(item.id)+'"><option value="days"'+(c.unit!=='deadlines'?' selected':'')+'>Days</option><option value="deadlines"'+(c.unit==='deadlines'?' selected':'')+'>Missed trade deadlines</option></select></label><button class="bb-btn ghost" data-save-novelty-counter="'+esc(item.id)+'">Save counter</button><small>Manual tracker only; does not change odds or settle bets.</small></div>';
  }
  let noveltyCounterSaving=false,noveltyCounterRefreshing=false;
  async function saveNoveltyCounter(id){
    if(!state.user?.isAdmin||noveltyCounterSaving)return;
    const input=document.getElementById('novelty-count-'+id),unit=document.getElementById('novelty-unit-'+id)?.value;
    const value=Number(input?.value);
    if(!input?.value.trim()||!Number.isSafeInteger(value)||value<0||!['days','deadlines'].includes(unit)){alert('Enter a whole number of zero or more and select the counter unit.');return;}
    noveltyCounterSaving=true;
    try{
      const item=await sget('bilbbet2_novelty:'+id);
      if(!item||!noveltyCounterEligible(item))throw new Error('This special is no longer available.');
      item.counter={value,unit,updatedAt:Date.now()};
      // Existing admin-only shared-item write; counter metadata needs no price/reward sync.
      await secureRpc('bilbbet_write',{p_key:'bilbbet2_novelty:'+id,p_value:item,p_delete:false});
      state.novelty=(state.novelty||[]).map(n=>n.id===id?item:n);
      render();
    }catch(e){alert('Counter was not saved: '+e.message);}
    finally{noveltyCounterSaving=false;}
  }
  async function refreshNoveltyCounters(){
    if(noveltyCounterRefreshing||document.hidden)return;
    const nodes=Array.from(document.querySelectorAll('[data-novelty-counter]'));
    if(!nodes.length)return;
    noveltyCounterRefreshing=true;
    try{
      const ids=[...new Set(nodes.map(n=>n.dataset.noveltyCounter))];
      const data=await secureRead(ids.map(id=>'bilbbet2_novelty:'+id));
      for(const node of nodes){const item=data['bilbbet2_novelty:'+node.dataset.noveltyCounter];if(item)node.textContent=noveltyCounterText(item);}
    }catch(e){/* Keep the last visible value; retry next minute. */}
    finally{noveltyCounterRefreshing=false;}
  }
  async function loadNovelty(){
    const ids = await getIndex('bilbbet2_novelty_index');
    const items = (await Promise.all(ids.map(id => sget('bilbbet2_novelty:'+id)))).filter(Boolean);
    state.novelty = items;
    render();
  }

  async function addNoveltyItem(){
    const nameInput = document.getElementById('novelty-name');
    const oddsInput = document.getElementById('novelty-odds');
    const name = nameInput.value.trim();
    const odds = parseFloat(oddsInput.value);
    if(!name || !odds || odds < 1.01){ alert('Enter a name and odds of at least 1.01.'); return; }
    const item = { id: uid(), name, odds: Math.round(odds*100)/100, status: 'OPEN', createdAt: Date.now() };
    await sset('bilbbet2_novelty:'+item.id, item);
    await addToIndex('bilbbet2_novelty_index', item.id);
    await loadAdminData();
  }

  async function findBetsReferencingNovelty(noveltyId){
    const pickId = 'NOVELTY|' + noveltyId;
    const betIds = await getIndex('bilbbet2_all_bets_index');
    const bets = (await Promise.all(betIds.map(id => sget('bilbbet2_bet:'+id)))).filter(Boolean);
    return bets.filter(b => b.selections.some(s => s.id === pickId));
  }

  function startEditNovelty(id){
    state.editingNoveltyId = id;
    render();
  }
  function cancelEditNovelty(){
    state.editingNoveltyId = null;
    render();
  }

  async function saveNoveltyEdit(id){
    const nameInput = document.getElementById('edit-novelty-name-'+id);
    const oddsInput = document.getElementById('edit-novelty-odds-'+id);
    const name = nameInput.value.trim();
    const odds = parseFloat(oddsInput.value);
    if(!name || !odds || odds < 1.01){ alert('Enter a name and odds of at least 1.01.'); return; }

    const item = await sget('bilbbet2_novelty:'+id);
    if(!item) return;
    const nameChanged = name !== item.name;
    const oddsChanged = odds !== item.odds;
    if(nameChanged || oddsChanged){
      const referencing = await findBetsReferencingNovelty(id);
      const pendingCount = referencing.filter(b => (b.status||'PENDING')==='PENDING').length;
      if(pendingCount > 0){
        const changeDesc = [nameChanged?'the wording':null, oddsChanged?'the odds':null].filter(Boolean).join(' and ');
        if(!confirm(`${pendingCount} pending bet(s) already reference this item at its current ${changeDesc==='the wording'?'wording':'odds/wording'}. `
          + `Changing ${changeDesc} now means those punters' slips will show the NEW ${changeDesc.includes('odds')?'odds':'wording'} retroactively, `
          + `which they didn't actually agree to. Proceed anyway?`)) return;
      }
    }
    item.name = name;
    item.odds = Math.round(odds*100)/100;
    await sset('bilbbet2_novelty:'+id, item);
    state.editingNoveltyId = null;
    await loadAdminData();
  }

  async function deleteNoveltyItem(id){
    const item = await sget('bilbbet2_novelty:'+id);
    if(!item) return;
    const referencing = await findBetsReferencingNovelty(id);
    const pending = referencing.filter(b => (b.status||'PENDING')==='PENDING');
    let msg = `Remove "${item.name}" completely? This can't be undone.`;
    if(pending.length){
      msg = `Remove "${item.name}" completely? ${pending.length} pending bet(s) reference it -- removing it will VOID `
        + `those bets (single-selection ones refunded automatically; any that are one leg of a bigger multi will need manual review). This can't be undone.`;
    }
    if(!confirm(msg)) return;

    for(const bet of pending){
      if(bet.selections.length === 1 && bet.selections[0].id === 'NOVELTY|'+id){
        await applyBetStatus(bet.id, 'VOID');
      }
    }
    const idx = await getIndex('bilbbet2_novelty_index');
    await sset('bilbbet2_novelty_index', idx.filter(x => x !== id));
    state.novelty = (state.novelty||[]).filter(n => n.id !== id);
    await loadAdminData();
  }

  async function loadSuggestions(){
    const ids = await getIndex('bilbbet2_suggestions_index');
    const items = (await Promise.all(ids.map(id => sget('bilbbet2_suggestion:'+id)))).filter(Boolean);
    state.suggestions = items;
    render();
  }

  async function submitSuggestion(){
    if(!state.user){ alert('You must log in first to submit an idea.'); state.loginModalOpen = true; render(); return; }
    const text = (state.suggestionText||'').trim();
    if(!text){ alert('Write your idea first.'); return; }
    const item = { id: uid(), text, submittedBy: state.user.username, status: 'PENDING_REVIEW', createdAt: Date.now() };
    await sset('bilbbet2_suggestion:'+item.id, item);
    await addToIndex('bilbbet2_suggestions_index', item.id);
    state.suggestionText = '';
    await loadSuggestions();
    alert('Idea submitted \u2014 the admin will review it.');
  }

  async function approveSuggestion(suggestionId){
    const input = document.getElementById('suggestion-price-'+suggestionId);
    const odds = parseFloat(input.value);
    if(!odds || odds < 1.01){ alert('Enter odds of at least 1.01 to approve this idea.'); return; }
    const suggestion = await sget('bilbbet2_suggestion:'+suggestionId);
    if(!suggestion) return;
    const item = { id: uid(), name: suggestion.text, odds: Math.round(odds*100)/100, status: 'OPEN', createdAt: Date.now() };
    await sset('bilbbet2_novelty:'+item.id, item);
    await addToIndex('bilbbet2_novelty_index', item.id);
    suggestion.status = 'APPROVED';
    await sset('bilbbet2_suggestion:'+suggestionId, suggestion);
    await loadSuggestions();
    await loadAdminData();
  }

  async function rejectSuggestion(suggestionId){
    const suggestion = await sget('bilbbet2_suggestion:'+suggestionId);
    if(!suggestion) return;
    suggestion.status = 'REJECTED';
    await sset('bilbbet2_suggestion:'+suggestionId, suggestion);
    await loadSuggestions();
  }

  async function resolveNoveltyItem(noveltyId, newStatus){
    const item = await sget('bilbbet2_novelty:'+noveltyId);
    if(!item) return;
    item.status = newStatus;
    await sset('bilbbet2_novelty:'+noveltyId, item);
    // auto-settle any PENDING bet whose ONLY selection is this exact novelty pick --
    // multi-leg bets that happen to include it are left for manual admin override.
    const pickId = 'NOVELTY|' + noveltyId;
    const betIds = await getIndex('bilbbet2_all_bets_index');
    const bets = (await Promise.all(betIds.map(id => sget('bilbbet2_bet:'+id)))).filter(Boolean);
    const settleAs = newStatus === 'OPEN' ? 'PENDING' : newStatus;
    for(const bet of bets){
      if((bet.status||'PENDING') !== 'PENDING') continue;
      if(bet.selections.length !== 1 || bet.selections[0].id !== pickId) continue;
      await applyBetStatus(bet.id, settleAs);
    }
    await loadAdminData();
  }

  // ---------- Stats ----------
  // Which teams most often beat (or miss) their own pre-match projected
  // line -- a genuine cover record, not just win/loss. A team can lose
  // outright and still have covered a big underdog line, or win outright
  // and still have missed a big favourite line. Reuses getFixtureMarkets
  // (the same cached function the H2H tab and featured picks both already
  // go through) so this reads the exact same line every other part of the
  // app would show for that fixture, not a separately-computed one.
  //
  // Gated behind a minimum games-played count -- a team 1-for-1 (100%) is
  // noise, not a real pattern, so it shouldn't outrank a team 8-for-10
  // (80%) with an actual sample behind it. In practice this means the
  // whole stat has nothing meaningful to show before roughly Round 5.
  function computeLineBeatStats(){
    const MIN_GAMES = 4;
    const record = {}; // team -> {covered, total}
    const roundsPlayed = state.currentRound - 1;

    for(let round = 1; round <= roundsPlayed; round++){
      for(const div of FUTURE_DIVS){
        if(hasNoFixtures(div, round)) continue;
        const markets = getFixtureMarkets(div, round);
        for(const m of markets){
          const scoreA = fixtureScore(m.teamA, m.teamB, round);
          const scoreB = fixtureScore(m.teamB, m.teamA, round);
          if(scoreA == null || scoreB == null) continue; // result not in yet
          const actualMargin = scoreA - scoreB;
          const aCovered = actualMargin > m.line; // m.line is always a .5 value, so no pushes
          if(!record[m.teamA]) record[m.teamA] = { covered: 0, total: 0 };
          if(!record[m.teamB]) record[m.teamB] = { covered: 0, total: 0 };
          record[m.teamA].total++;
          record[m.teamB].total++;
          if(aCovered) record[m.teamA].covered++; else record[m.teamB].covered++;
        }
      }
    }

    const eligible = Object.entries(record)
      .filter(([team, r]) => team !== AVERAGE_TEAM && r.total >= MIN_GAMES)
      .map(([team, r]) => ({ team, covered: r.covered, total: r.total, pct: 100 * r.covered / r.total }));

    return {
      ready: eligible.length > 0,
      best: eligible.slice().sort((a, b) => b.pct - a.pct || b.covered - a.covered).slice(0, 5),
      worst: eligible.slice().sort((a, b) => a.pct - b.pct || a.covered - b.covered).slice(0, 5),
    };
  }

  let statsLoading=false;
  async function loadStats(){
    if(statsLoading)return;
    statsLoading=true;state.statsError='';
    try{
    const usernames = await getIndex('bilbbet2_users_index');
    const allUsers = (await sgetMany(usernames.map(u=>'bilbbet2_user:'+u.toLowerCase()))).filter(Boolean);
    const users = allUsers.filter(u => !u.isAdmin);
    const adminUsernames = new Set(allUsers.filter(u => u.isAdmin).map(u => u.username.toLowerCase()));
    const betIds = await getIndex('bilbbet2_all_bets_index');
    const allBets = (await sgetMany(betIds.map(id=>'bilbbet2_bet:'+id))).filter(Boolean);
    // Voided bets never actually happened (stake refunded), so they're
    // excluded here across every stat below -- previously only topWins/
    // topLosses filtered by status (WON/LOST respectively), while
    // topStakes and topMultis drew from every bet regardless of status,
    // so a voided bet (e.g. a test/admin cleanup) could still show up in
    // those two leaderboards indefinitely.
    const bets = allBets.filter(b => !adminUsernames.has(b.username.toLowerCase()) && b.status !== 'VOID');

    const top = (arr, key, n=5) => arr.slice().sort((a,b)=>b[key]-a[key]).slice(0,n);

    const topStakes = top(bets, 'stake').map(b => ({ label: b.username+' \u2014 '+b.selections.map(s=>s.label).join(' + '), value: b.stake }));
    const multis = bets.filter(b => b.selections.length > 1);
    const topMultis = multis.slice()
      .sort((a,b) => b.selections.length - a.selections.length || b.combinedOdds - a.combinedOdds)
      .slice(0,5)
      .map(b => ({ label: b.username+' \u2014 '+b.selections.length+'-leg multi @ '+b.combinedOdds.toFixed(2), value: b.selections.length }));
    const won = bets.filter(b => b.status === 'WON');
    const topWins = won.slice().sort((a,b)=>displayedBetReturn(b)-displayedBetReturn(a)).slice(0,5).map(b => ({ label: b.username+' \u2014 '+b.selections.map(s=>s.label).join(' + '), value: displayedBetReturn(b) }));
    const lost = bets.filter(b => b.status === 'LOST');
    const topLosses = top(lost, 'stake').map(b => ({ label: b.username+' \u2014 '+b.selections.map(s=>s.label).join(' + '), value: b.stake }));
    const oddsBacked = [];
    for(const b of bets) for(const s of b.selections) oddsBacked.push({ label: b.username+' \u2014 '+s.label, value: s.odds });
    const topOdds = top(oddsBacked, 'value');
    const pickCounts = {};
    for(const b of bets) for(const s of b.selections) pickCounts[s.label] = (pickCounts[s.label]||0) + 1;
    const mostPopular = Object.entries(pickCounts).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([label,value]) => ({label, value}));
    const topKitty = top(users, 'balance').map(u => ({ label: u.username, value: u.balance }));
    let myKittyRank = null;
    if(state.user){
      const sortedByBalance = users.slice().sort((a,b)=>b.balance-a.balance);
      const idx = sortedByBalance.findIndex(u => u.username.toLowerCase() === state.user.username.toLowerCase());
      if(idx >= 0) myKittyRank = { rank: idx+1, of: sortedByBalance.length };
    }
    const withHistory = users.filter(u => u.historicalRecord && u.historicalRecord.totalBets > 0);
    const topCareerWins = withHistory.slice()
      .sort((a,b) => b.historicalRecord.winningBets - a.historicalRecord.winningBets)
      .slice(0,5)
      .map(u => ({ label: u.username+' \u2014 '+u.historicalRecord.totalBets+' bets carried over', value: u.historicalRecord.winningBets }));

    const lineBeat = computeLineBeatStats();

    state.statsData = {
      totalWagered: bets.reduce((s,b)=>s+b.stake,0),
      totalBets: bets.length,
      totalPunters: users.length,
      topStakes, topMultis, topWins, topLosses, topOdds, mostPopular, topKitty, topCareerWins, myKittyRank,
      lineBeat,
    };
    render();
    }catch(error){state.statsError=error.message||'Statistics could not be loaded.';state.statsData=null;render();}
    finally{statsLoading=false;}
  }

  function renderMain(){
    if(state.activeTab === 'ADMIN' && !(state.user && state.user.isAdmin)) state.activeTab = 'HOME';
    // Backstop for the curtain (see CURTAINED_TABS): the tabs themselves are
    // already filtered out of the nav, but this catches any other route in
    // -- a stale activeTab, an admin logging out while on a hidden tab, etc.
    if(curtainDown() && CURTAINED_TABS.includes(state.activeTab)) state.activeTab = 'HOME';
    if(partialRelease()){
      if(!availableDivision(state.futuresSubTab)) state.futuresSubTab = 'ELIZA CUP (D1)';
      if(!availableDivision(state.h2hSubTab)) state.h2hSubTab = 'ELIZA CUP (D1)';
      if(!['ELIZA','DIV2'].includes(state.tippingSection)) state.tippingSection = 'ELIZA';
    }
    let body = '';
    if(state.activeTab === 'HOME'){
      body = renderHomeTab();
    } else if(state.activeTab === 'H2H'){
      body = renderH2HTab();
    } else if(state.activeTab === 'MY BETS'){
      body = renderMyBetsTab();
    } else if(state.activeTab === 'BETTING LEDGER'){
      body = renderPublicBetLedger();
    } else if(state.activeTab === 'TIPPING'){
      body = renderTippingTab();
    } else if(state.activeTab === 'SPECIALS'){
      body = renderSpecialsTab();
    } else if(state.activeTab === 'STATS'){
      body = renderStatsTab();
    } else if(state.activeTab === 'ADMIN'){
      body = renderAdminTab();
    } else if(state.activeTab === 'FUTURES'){
      const stripe = divisionHeaderBanner(state.futuresSubTab);
      if(state.futuresSubTab === 'RODDY'){
        body = stripe + futuresSubTabBar() + futuresPriceToggle() + roddyMarketTabs() + (state.futureMarketTab === 'leading_at'
          ? renderLeadingAtMarket('RODDY')
          : `<button class="bb-btn ghost" id="surprise-me-btn" style="margin-bottom:10px;padding:6px 12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">\u{1F3B2} Surprise me</button>` + sectionRibbon() + `<div id="outcomes-list">${futuresOutcomesList('RODDY', state.futureMarketTab)}</div>`);
      } else if(state.futuresSubTab === 'FA CUP'){
        body = stripe + futuresSubTabBar() + futuresPriceToggle() + cupMarketTabs('fa_cup_labels') + sectionRibbon() +
          (state.futureMarketTab === 'fixtures' ? renderCupFixtures('FA CUP') :
            `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">${esc(faCupProgressNote())}</p>` +
            `<div id="outcomes-list">${cupOutcomesList('fa_cup_markets', state.futureMarketTab)}</div>`);
      } else if(state.futuresSubTab === 'ECL'){
        body = stripe + futuresSubTabBar() + futuresPriceToggle() + cupMarketTabs('ecl_labels') + sectionRibbon() +
          (state.futureMarketTab === 'fixtures' ? renderCupFixtures('ECL') :
           state.futureMarketTab === 'groups' ? renderEclGroups() :
            `<p style="color:#9a9a9a;font-size:clamp(17px, calc(17px + 0.4vw), 20px);margin-bottom:10px;">${Object.values(state.eclGroups).flat().some(Boolean)?'Overall ECL futures stay paused until regenerated from the confirmed draw; completed groups publish their own winner prices immediately.':'12 confirmed ECL entrants. Pre-draw forecasts respect one Pot 1 and three Pot 2 teams per group. Matchdays: GW8, GW10 and GW13; six teams qualify, with two semifinal byes.'}</p>` +
            `<div id="outcomes-list">${cupOutcomesList('ecl_markets', state.futureMarketTab)}</div>`);
      } else {
        body = stripe + futuresSubTabBar() + futuresPriceToggle() + futuresMarketTabs() + (state.futureMarketTab === 'leading_at'
          ? renderLeadingAtMarket(state.futuresSubTab)
          : `<button class="bb-btn ghost" id="surprise-me-btn" style="margin-bottom:10px;padding:6px 12px;font-size:clamp(17px, calc(17px + 0.4vw), 20px);">\u{1F3B2} Surprise me</button>` + sectionRibbon() + `<div id="outcomes-list">${futuresOutcomesList(state.futuresSubTab, state.futureMarketTab)}</div>`);
      }
    } else {
      body = `<p style="color:#9a9a9a;">Unknown tab.</p>`;
    }
    // Team Profile and the team directory both expose division names,
    // standings, promotion/relegation and cup odds, and match results --
    // exactly what the curtain (CURTAINED_TABS) is meant to hide, but this
    // is rendered independently of the tab system entirely, so the tab
    // filtering alone doesn't stop it. Gating it here, at render time,
    // means it's structurally impossible to reach while curtained
    // regardless of how many buttons/links can set these flags -- no need
    // to separately hide every entry point for this to actually be closed.
    if((curtainDown() || partialRelease()) && (state.viewingTeamProfile || state.teamDirectoryOpen || state.teamSearchOpen)){
      state.viewingTeamProfile = null;
      state.teamDirectoryOpen = false;
      state.teamSearchOpen = false;
    }
    const mainContent = state.viewingTeamProfile ? renderTeamProfile(state.viewingTeamProfile)
      : state.teamDirectoryOpen ? renderTeamDirectory()
      : mainTabs() + body;
    return `<div id="bb-page-content">${renderStorageWarning()}${renderLaunchStatusBanner()}${renderTrashTalkBanner()}${header()}${renderTeamSearchPanel()}${mainContent}${renderFooter()}</div>${['ADMIN','STATS'].includes(state.activeTab) ? '' : slipBar()}${state.loginModalOpen ? renderLoginModal() : ''}${state.tosModalOpen ? renderTosModal() : ''}${state.readMeModalOpen ? renderReadMeModal() : ''}${state.tutorialModalOpen ? renderTutorialModal() : ''}${state.welcomeModalOpen ? renderWelcomeModal() : ''}${state.formModalOpen ? renderFormModal() : ''}${state.contactUsModalOpen ? renderContactUsModal() : ''}${state.installAppModalOpen ? renderInstallAppModal() : ''}${teamsDatalist()}`;
  }

  function combinedOdds(){ return combinedOddsFor(state.slip); }
  function combinedOddsFor(slip){
    const naive = slip.reduce((acc,s)=>acc*s.odds,1);
    return naive * placesDependencyAdjustment(slip);
  }
  // Approximates the reduced likelihood of multiple different teams ALL
  // occupying the same limited set of "places" (top 3, top half, etc) --
  // e.g. in a 12-team division with 6 top-half spots, a second team's real
  // chance of ALSO finishing top-half, given the first one already has,
  // is closer to 5/11 than its own standalone 6/12, since they're
  // competing for the same shrinking pool of spots, not independent
  // events. Deliberately an approximation (assumes roughly even spacing
  // between teams' individual chances within one pool, rather than a full
  // joint simulation of the season) -- accepted as a fair trade-off for a
  // for-fun platform rather than building out true joint simulation.
  function placesDependencyAdjustment(slip){
    const groups = {}; // poolKey -> {places, totalTeams, teams: Set}
    for(const s of slip){
      const p = parsePick(s.id);
      let places, totalTeams, poolKey;
      if(p.type === 'fut'){
        places = placesCountFor(p.div, p.marketKey);
        if(places === null) continue;
        // Promotion places are shared across every active conference.
        const promoPool = promotionPoolKey(p.div);
        totalTeams = p.div === 'RODDY' ? TOTAL_TEAMS :
          p.marketKey === 'promotion_pct' ? Object.entries(H2H_DIVISIONS)
            .filter(([name]) => promotionPoolKey(name) === promoPool)
            .reduce((count, [,teams]) => count + teams.length, 0) :
          (H2H_DIVISIONS[p.div] || []).length;
        if(!totalTeams) continue;
        poolKey = (p.marketKey === 'promotion_pct' ? promotionPoolKey(p.div) : p.div) + '|' + p.marketKey;
      } else if(p.type === 'facup'){
        places = FA_CUP_PLACES[p.marketKey];
        if(places === undefined) continue;
        totalTeams = TOTAL_TEAMS;
        poolKey = 'FACUP|' + p.marketKey;
      } else if(p.type === 'ecl'){
        places = ECL_PLACES[p.marketKey];
        if(places === undefined) continue;
        totalTeams = ECL_TOTAL_ENTRANTS;
        poolKey = 'ECL|' + p.marketKey;
      } else {
        continue;
      }
      if(!groups[poolKey]) groups[poolKey] = { places, totalTeams, teams: new Set() };
      groups[poolKey].teams.add(p.team);
    }
    let factor = 1;
    for(const key in groups){
      const g = groups[key];
      const n = g.teams.size;
      if(n < 2) continue; // only one team picked from this pool -- no correction needed
      const baseline = g.places / g.totalTeams;
      let conditional = 1; // the actual hypergeometric probability of all n landing in the places together
      for(let i=0;i<n;i++){ conditional *= (g.places - i) / (g.totalTeams - i); }
      // baseline^n is what naive, independent multiplication assumes; the
      // ratio to the true (lower) joint probability is how much the
      // combined ODDS need scaling up to reflect the real, rarer outcome.
      factor *= Math.pow(baseline, n) / conditional;
    }
    return factor;
  }
  const BOOST_MULTIPLIER = 1.10; // one free +10% odds boost per punter per round, on a 3+ leg multi

  // ---------- conflict detection ----------
  // Two kinds of thing get blocked, for different reasons:
  //  1. CONTRARY -- outcomes that literally cannot both happen (only one team wins a
  //     division; a team can't finish both top half and bottom half).
  //  2. NESTED/IMPLIED -- outcomes that CAN both be true, but one guarantees the other
  //     (top 3 guarantees top 10; winning the division guarantees a top-3 finish;
  //     covering a favourite's handicap guarantees the moneyline win too). These aren't
  //     impossible together, but multiplying their odds pretends they're two independent
  //     risks when really you're only ever taking the tighter one -- that's the "double
  //     dip" to close off.
  const UPPER_CHAIN = ['win_div_pct','top3_pct','top_half_pct'];       // each implies the next
  const LOWER_CHAIN = ['wooden_spoon_pct','relegation_pct','bottom_half_pct'];
  const RODDY_CHAIN = ['roddy_win_pct','roddy_top3_pct','roddy_top5_pct','roddy_top10_pct'];
  const UPPER_SET = new Set(UPPER_CHAIN), LOWER_SET = new Set(LOWER_CHAIN);
  const SINGLE_WINNER_FUT_MARKETS = new Set(['win_div_pct','wooden_spoon_pct','roddy_win_pct']);

  // How many teams can genuinely occupy a given "places" market's outcome --
  // e.g. only 3 teams can ever finish top 3, so a slip picking a 4th
  // different team for the same market is picking something that literally
  // cannot happen, not just an unlikely combination. win_div_pct/
  // wooden_spoon_pct/roddy_win_pct aren't listed here since those already
  // have exactly 1 place, handled separately via SINGLE_WINNER_FUT_MARKETS.
  function placesCountFor(div, marketKey){
    const missed = /^((?:roddy_)?miss_top)(3|5|10|_half)_pct$/.exec(marketKey);
    if(missed){
      const size = div === 'RODDY' ? TOTAL_TEAMS : (H2H_DIVISIONS[div] || []).length;
      const top = missed[2] === '_half' ? Math.floor(size/2) : Number(missed[2]);
      return size ? size-top : null;
    }
    switch(marketKey){
      case 'top3_pct': case 'bottom3_pct': case 'roddy_top3_pct': return 3;
      case 'roddy_top5_pct': return 5;
      case 'roddy_top10_pct': return 10;
      case 'top_half_pct': case 'bottom_half_pct': {
        const size = (H2H_DIVISIONS[div] || []).length;
        return size ? Math.floor(size / 2) : null; // unknown division size -- don't block on a guess
      }
      case 'relegation_pct': return div.startsWith('ELIZA') ? 4 : 3;
      case 'promotion_pct': return div.startsWith('DIVISION 3') ? 6 : 4;
      default: return null; // not a fixed-places market, or already handled elsewhere
    }
  }
  // FA Cup's bracket places, verified directly against the pipeline's
  // simulation code (build_fa_cup_bracket / simulate_fa_cup_bracket) --
  // The preliminary round changes the number of entrants, but these
  // later-stage place counts remain 32/16/8/4/2.
  // ECL deliberately excluded from this and from the odds adjustment
  // below: no real simulation exists for it yet (its bracket data is a
  // known placeholder, not something with a confirmed entrant count) --
  // guessing a number here would risk mispricing real multis rather than
  // just leaving ECL uncorrected until that's actually confirmed.
  const FA_CUP_PLACES = { reach_r32_pct: 32, reach_r16_pct: 16, reach_qf_pct: 8, reach_sf_pct: 4, reach_final_pct: 2 };

  // ECL now has real, confirmed simulation logic (simulate_ecl_market) --
  // a fixed 12-team field (9 Eliza Cup + 3 Division 2), 3-matchday league
  // phase, top 8 advance to a seeded knockout bracket. No longer excluded
  // from the places-based blocking/odds-adjustment logic below, now that
  // there's a genuine, verified entrant count and stage sizes to check a
  // multi against.
  const ECL_PLACES = { reach_knockout_pct: 6, reach_sf_pct: 4, reach_final_pct: 2 };
  const ECL_TOTAL_ENTRANTS = 12;
  // promotion_pct's places are shared across BOTH conferences of a division
  // (2A and 2B teams compete for the same 4 promotion spots via the shared
  // playoff bracket), not 4 separate spots within each conference -- so
  // picks from either conference need to be grouped together for this
  // specific market, unlike every other places market which stays within
  // its own single division/conference.
  function promotionPoolKey(div){
    if(div.startsWith('DIVISION 2')) return 'DIVISION 2';
    if(div.startsWith('DIVISION 3')) return 'DIVISION 3';
    return div;
  }

  function parsePick(id){
    if(id.startsWith('JOIN|'))return {type:'join',group:'JOIN|'+id.split('|')[1]};
    const parts = id.split('|');
    if(parts[0]==='STREAK')return {type:'streak',kind:parts[1],teamId:parts[2],team:streakTeam(parts[2])?.name,group:'STREAK|'+parts.slice(1,4).join('|')};
    if(parts[0]==='H2H'){
      const [, kindRaw, roundTag, teamA, teamB] = parts;
      const isRes = kindRaw.startsWith('res');
      // hcap kind carries a fav/dog tag: 'hcap-a-fav' means team A is the side that
      // needs to win outright to cover (so covering implies the moneyline); 'hcap-a-dog'
      // means team A can cover while still losing (genuinely independent of the moneyline).
      const side = kindRaw.startsWith('res-') ? kindRaw.slice(4) : (kindRaw.startsWith('hcap-') ? kindRaw.split('-')[1] : null);
      const favTag = kindRaw.endsWith('-fav') ? 'fav' : (kindRaw.endsWith('-dog') ? 'dog' : null);
      return { type:'h2h', kind: isRes ? 'res' : 'hcap', side, favTag, roundTag, teamA, teamB,
        group: (isRes?'H2H-RES|':'H2H-HCAP|')+roundTag+'|'+teamA+'|'+teamB };
    }
    if(parts[0]==='ECLGROUP') return {type:'eclgroup',team:parts[2],group:'ECLGROUP|'+parts[1]};
    if(parts[0]==='FUT'){
      const [, div, marketKey, team] = parts;
      return { type:'fut', div, marketKey, team,
        group: SINGLE_WINNER_FUT_MARKETS.has(marketKey) ? ('FUT-SINGLE|'+div+'|'+marketKey) : null };
    }
    if(parts[0]==='FACUP'){
      const [, marketKey, team] = parts;
      return { type:'facup', marketKey, team, group: marketKey==='win_pct' ? 'FACUP-SINGLE' : null };
    }
    if(parts[0]==='ECL'){
      const [, marketKey, team] = parts;
      return { type:'ecl', marketKey, team, group: marketKey==='win_pct' ? 'ECL-SINGLE' : null };
    }
    if(parts[0]==='LEADAT'){
      const [, scope, round, team] = parts;
      // only one team can be leading a given scope at a given round checkpoint
      return { type:'leadat', scope, round: parseInt(round,10), team, group: 'LEADAT-SINGLE|'+scope+'|'+round };
    }
    if(parts[0]==='SPECIALFIX'){
      // either SPECIALFIX|marketKey|team (season-long) or SPECIALFIX|marketKey|Rn|team (round-based)
      const marketKey = parts[1];
      const team = parts[parts.length-1];
      const roundTag = parts.length===4 ? parts[2] : null;
      return { type:'specialfix', marketKey, team, group: 'SPECIALFIX-SINGLE|'+marketKey+(roundTag?('|'+roundTag):'') };
    }
    return { type:'unknown' };
  }

  function chainOf(marketKey){
    if(UPPER_SET.has(marketKey)) return 'upper';
    if(LOWER_SET.has(marketKey)) return 'lower';
    if(RODDY_CHAIN.includes(marketKey)) return 'roddy';
    return null;
  }

  // A pick counts as "featured" if it matches one of the current round's
  // Home-tab featured selections (fixtures or futures) -- the boosted
  // price only applies to picks actually offered there, so this is the
  // single source of truth both the slip-limit check and the boost-
  // eligibility check below key off of.
  function isFeaturedPick(pickId){
    const fixtures = homeFixturesReady(state.currentRound) ? (state.featuredFixturesData || []).filter(homeFixtureReleased) : [];
    if(fixtures.some(p => p.id === pickId)) return true;
    const futures = computeFeaturedFutures();
    if(futures.some(p => p.id === pickId)) return true;
    const specials = state.homeMedianSpecialsRound === state.currentRound ? (state.homeMedianSpecialsData || []) : [];
    return specials.some(s => pickId === 'H2H_MEDIAN|' + s.team + '|R' + state.currentRound);
  }
  function findConflict(newId){
    const np = parsePick(newId);
    if(np.type==='streak'&&state.slip.length || state.slip.some(s=>s.id.startsWith('STREAK|')))
      return {reason:'singles-only',msg:'first-win/first-loss specials must be placed as separate singles'};
    if(np.type==='streak'&&isOwnTeam(np.team)&&(np.kind==='LOSS'?!newId.endsWith('|NEVER'):newId.endsWith('|NEVER')))
      return {reason:'self-interest',msg:'you cannot back a negative streak outcome for your own team'};

    // Self-interest guard: a punter here is also a competing fantasy team,
    // so betting against your own team's interests -- your opponent to
    // beat you head-to-head, or your own team to be relegated/finish last
    // -- would create a direct incentive to underperform in the actual
    // competition for a bigger payout here. Betting FOR your own team's
    // success is untouched by this: that aligns incentives rather than
    // conflicting with them, so it's not blocked.
    const NEGATIVE_FUT_MARKETS = ['relegation_pct', 'wooden_spoon_pct', 'bottom3_pct', 'bottom_half_pct', 'miss_top3_pct', 'miss_top_half_pct', 'roddy_miss_top3_pct', 'roddy_miss_top5_pct', 'roddy_miss_top10_pct'];
    if(state.user && state.user.username){
      const myTeam = state.user.username;
      if(np.type === 'h2h' && (np.teamA === myTeam || np.teamB === myTeam)){
        const myWinSide = np.teamA === myTeam ? 'a' : 'b';
        if(np.side !== myWinSide){
          return { reason:'self-interest', msg: "you can't bet against your own team \u2014 that market only allows backing your team to win" };
        }
      }
      if(np.type === 'fut' && isOwnTeam(np.team) && NEGATIVE_FUT_MARKETS.includes(np.marketKey)){
        return { reason:'self-interest', msg: "you can't bet on your own team for a negative outcome like this" };
      }
    }

    // Only one featured (boosted) pick allowed per slip -- and, checked at
    // placement time in placeBet/placeBetsAsSingles, only one per round
    // even across separate bets. The promotional boost is meant as one
    // genuine highlight per punter per round, not something to stack.
    if(isFeaturedPick(newId)){
      const existingFeatured = state.slip.find(s => isFeaturedPick(s.id));
      if(existingFeatured){
        return { reason:'featured-limit', msg: `only one featured (boosted) pick allowed per round \u2014 you already have ${existingFeatured.label} in this slip` };
      }
    }

    // Blocking picks that literally cannot all come true together -- e.g.
    // 4 different teams all "to finish top 3" in the same division is a
    // mathematically impossible outcome, not just a long shot, since only 3
    // teams can ever occupy those 3 spots. Same logic applies to FA Cup and
    // ECL's bracket stages -- only 4 teams can ever reach a Semi-Final, etc.
    if(np.type === 'fut' || np.type === 'facup' || np.type === 'ecl'){
      function placesFor(p){
        if(p.type === 'fut') return placesCountFor(p.div, p.marketKey);
        if(p.type === 'facup') return FA_CUP_PLACES[p.marketKey];
        if(p.type === 'ecl') return ECL_PLACES[p.marketKey];
        return null;
      }
      function poolKeyFor(p){
        if(p.type === 'fut') return p.marketKey === 'promotion_pct' ? promotionPoolKey(p.div) : p.div;
        if(p.type === 'facup') return 'FACUP';
        if(p.type === 'ecl') return 'ECL';
        return null;
      }
      const places = placesFor(np);
      if(places !== null && places !== undefined){
        const poolKey = poolKeyFor(np);
        const existingInPool = state.slip.filter(s => {
          const ep = parsePick(s.id);
          if(ep.type !== np.type || ep.marketKey !== np.marketKey) return false;
          return poolKeyFor(ep) === poolKey && ep.team !== np.team;
        });
        if(existingInPool.length >= places){
          return { reason:'places-exceeded', msg: `only ${places} team${places!==1?'s':''} can actually finish in that market's outcome \u2014 you already have ${places} different team${places!==1?'s':''} picked for it` };
        }
      }
    }

    for(const s of state.slip){
      const ep = parsePick(s.id);

      // same "only one outcome can be true" group, different specific outcome (CONTRARY)
      if(np.group && ep.group && np.group === ep.group){
        const npKey = np.team || np.side, epKey = ep.team || ep.side;
        if(npKey !== epKey){
          // H2H-type picks never have a .team field (only .teamA/.teamB/.side),
          // so resolving the display name needs the side lookup specifically --
          // .team || .side alone silently showed just "a" or "b" instead of the
          // actual team name.
          const epDisplayName = ep.team || (ep.side === 'a' ? ep.teamA : ep.side === 'b' ? ep.teamB : ep.side);
          return { reason:'contrary', msg: `only one outcome in that market can actually happen (you already have ${epDisplayName} in this slip)` };
        }
      }

      // Leading at round 26 (the final round) is the exact same outcome as winning
      // the division/Roddy outright, not just correlated with it -- our tiebreak
      // rule for "leading" is identical to the one used to decide the season winner.
      if(np.type==='leadat' && ep.type==='fut' && np.round===26 && np.scope===ep.div && np.team===ep.team && ep.marketKey==='win_div_pct'){
        return { reason:'nested', msg: `leading ${np.scope.replace(' (D1)','')} after round 26 IS winning the division \u2014 backing both is the same outcome twice` };
      }
      if(np.type==='fut' && ep.type==='leadat' && ep.round===26 && ep.scope===np.div && ep.team===np.team && np.marketKey==='win_div_pct'){
        return { reason:'nested', msg: `leading ${ep.scope.replace(' (D1)','')} after round 26 IS winning the division \u2014 backing both is the same outcome twice` };
      }
      if(np.type==='leadat' && np.round===26 && np.scope==='RODDY' && ep.marketKey==='roddy_win_pct' && np.team===ep.team){
        return { reason:'nested', msg: `leading the Roddy after round 26 IS winning the Roddy \u2014 backing both is the same outcome twice` };
      }
      if(ep.type==='leadat' && ep.round===26 && ep.scope==='RODDY' && np.marketKey==='roddy_win_pct' && ep.team===np.team){
        return { reason:'nested', msg: `leading the Roddy after round 26 IS winning the Roddy \u2014 backing both is the same outcome twice` };
      }

      // Final regular-table leadership is the same finishing-position event.
      const finalRound = scope => scope.startsWith('DIVISION 2') || scope.startsWith('DIVISION 3') ? 23 : 26;
      const lead = np.type === 'leadat' ? np : ep.type === 'leadat' ? ep : null;
      const finish = np.type === 'fut' ? np : ep.type === 'fut' ? ep : null;
      if(lead && finish && lead.round === finalRound(lead.scope) && lead.scope === finish.div && sameTeam(lead.team,finish.team)){
        return {reason:'nested',msg:'the final table leader and this finish bet concern the same team outcome; place them separately'};
      }

      // futures: same team, same division/scope, different market
      if(np.type==='fut' && ep.type==='fut' && np.div===ep.div && sameTeam(np.team,ep.team) && np.marketKey!==ep.marketKey){
        if(np.marketKey.includes('miss_top') || ep.marketKey.includes('miss_top')){
          return {reason:'nested', msg:'finish-position bets on the same team cannot be combined; place them as separate singles'};
        }
        const npChain = chainOf(np.marketKey), epChain = chainOf(ep.marketKey);
        if(npChain && epChain){
          if(npChain === epChain){
            return { reason:'nested', msg: `those two finishes for ${np.team} aren't independent \u2014 one guarantees the other, so combining them just double-dips the same outcome` };
          } else {
            return { reason:'contrary', msg: `${np.team} can't finish both of those positions in the same season` };
          }
        }
      }

      // FA Cup / ECL: reaching a later stage always guarantees every earlier stage
      // too (win it all guarantees reaching the final, which guarantees the semis,
      // etc.) -- same team, two different stages of the same cup, is always a
      // double-dip, never a genuine impossibility (there's no "opposite" side to
      // a cup run the way there is for a division finish).
      if(np.type===ep.type && (np.type==='facup' || np.type==='ecl') && np.team===ep.team && np.marketKey!==ep.marketKey){
        return { reason:'nested', msg: `those two stages for ${np.team} in the same cup aren't independent \u2014 reaching the later one guarantees the earlier one, so combining them just double-dips the same run` };
      }

      // H2H: every result/handicap pick for one fixture (win/draw/lose,
      // either side's handicap) is derived from the same underlying
      // simulated score margin -- none of them are genuinely independent
      // of each other, regardless of which specific two are combined.
      // Previously only the favourite's handicap was special-cased against
      // the moneyline (since covering a negative line strictly implies an
      // outright win) -- but an underdog's handicap cover is just as
      // correlated with the match result, just not as a strict guarantee,
      // so it needs blocking too rather than being treated as independent.
      // Simplest, safest rule: at most one pick per fixture, period.
      if(np.type==='h2h' && ep.type==='h2h' && np.roundTag===ep.roundTag && np.teamA===ep.teamA && np.teamB===ep.teamB){
        const resPick = np.kind==='res' ? np : (ep.kind==='res' ? ep : null);
        const hcapPick = np.kind==='hcap' ? np : (ep.kind==='hcap' ? ep : null);
        if(resPick && hcapPick){
          if(hcapPick.favTag==='fav' && resPick.side === hcapPick.side){
            return { reason:'nested', msg: `covering a favourite's handicap already means they won outright, so pairing that with the moneyline just double-dips the same result` };
          }
          return { reason:'contrary', msg: `a result and a handicap pick on the same match aren't independent outcomes \u2014 pick one or the other, not both` };
        }
        if(np.kind==='hcap' && ep.kind==='hcap'){
          return { reason:'contrary', msg: `both sides of the same match's handicap line aren't independent outcomes \u2014 pick one or the other, not both` };
        }
      }
    }
    return null;
  }

  function buildSlipText(){
    const lines = ['My bilbbet slip:'];
    state.slip.forEach(s => lines.push('- ' + betSelectionLabel(s) + ' (' + formatOdds(s.odds) + ')'));
    if(state.betMode === 'multi' && state.slip.length){
      lines.push('Combined odds: ' + combinedOdds().toFixed(2));
      lines.push('Stake: ' + state.stake + ' clams \u2192 potential ' + round2(state.stake*combinedOdds()) + ' clams');
    }
    return lines.join('\n');
  }

  async function copySlipToClipboard(){
    const text = buildSlipText();
    try {
      if(navigator.clipboard && navigator.clipboard.writeText){
        await navigator.clipboard.writeText(text);
        alert('Slip copied \u2014 paste it wherever you like.');
        return;
      }
    } catch(e) { /* fall through to the manual fallback below */ }
    prompt('Copy this slip manually:', text);
  }

  function slipBar(){
    if(adminParticipationBlocked())return adminParticipationNotice();
    if(!state.slip.length) return `<div class="bb-slip"><div class="bb-slip-inner" style="color:#9a9a9a;font-size:clamp(14px, calc(14px + 0.4vw), 17px);">Tap any outcome to build a bet slip.</div></div>`;
    const modeToggle = `
      <div style="display:flex;gap:6px;margin-bottom:6px;">
        <div class="bb-tab ${state.betMode==='multi'?'active':''}" data-betmode="multi" style="font-size:clamp(13px, calc(13px + 0.4vw), 16px);padding:4px 8px;">Multi (one combined bet)</div>
        <div class="bb-tab ${state.betMode==='singles'?'active':''}" data-betmode="singles" style="font-size:clamp(13px, calc(13px + 0.4vw), 16px);padding:4px 8px;">Singles (bet each separately)</div>
      </div>`;
    const header = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <strong style="font-size:clamp(14px, calc(14px + 0.4vw), 17px);">${state.slip.length} selection${state.slip.length>1?'s':''}</strong>
        <span style="display:flex;gap:6px;align-items:center;">
          <label style="display:flex;align-items:center;gap:4px;font-size:clamp(13px, calc(13px + 0.4vw), 16px);color:#9a9a9a;cursor:pointer;">
            <input type="checkbox" id="toggle-implied-chance" ${state.showImpliedChance?'checked':''}/> Implied %${helpTip('implied', 'The odds converted into a rough win chance \u2014 e.g. odds of 2.00 mean roughly a 50% implied chance.')}
          </label>
          <button class="bb-btn ghost" id="copy-slip" style="padding:3px 8px;font-size:clamp(13px, calc(13px + 0.4vw), 16px);">Copy slip</button>
          <button class="bb-btn ghost" id="clear-slip" style="padding:3px 8px;font-size:clamp(13px, calc(13px + 0.4vw), 16px);">Clear</button>
        </span>
      </div>`;

    if(state.betMode === 'singles'){
      const totalStake = state.slip.reduce((s,x)=>s+(x.singleStake||0),0);
      const totalPotential = state.slip.reduce((s,x)=>s+round2((x.singleStake||0)*x.odds),0);
      return `<div class="bb-slip"><div class="bb-slip-inner">
        ${modeToggle}${header}
        <div style="max-height:140px;overflow-y:auto;margin-bottom:6px;">
          ${state.slip.map(s => `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:clamp(13px, calc(13px + 0.4vw), 16px);padding:3px 0;border-bottom:1px solid #333333;">
            <span style="color:#cfcfcf;flex:1;">${esc(betSelectionLabel(s))} <span class="bb-odds">${formatOdds(s.odds)}</span>${state.showImpliedChance?` <span style="color:#9a9a9a;">(${impliedChance(s.odds)})</span>`:''}</span>
            <input class="bb-input" data-single-stake="${esc(s.id)}" type="number" min="0.01" step="0.01" value="${s.singleStake||50}" style="width:70px;padding:3px 5px;font-size:clamp(16px, calc(16px + 0.4vw), 19px);"/>
            <span data-single-potential="${esc(s.id)}" style="color:#9a9a9a;width:52px;text-align:right;">&rarr;${fmt(round2((s.singleStake||0)*s.odds))}</span>
            <span data-remove="${esc(s.id)}" style="cursor:pointer;color:#9a9a9a;padding:10px;margin:-10px;display:inline-block;">&times;</span>
          </div>`).join('')}
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span id="singles-total-line" style="font-size:clamp(13px, calc(13px + 0.4vw), 16px);color:#9a9a9a;">Total stake ${fmt(totalStake)} &rarr; potential ${fmt(totalPotential)}</span>
          <button class="bb-btn" id="place-singles">Place ${state.slip.length} single${state.slip.length>1?'s':''}</button>
        </div>
      </div></div>`;
    }

    const combined = combinedOdds(), potential = state.stake*combined;
    const hasFeaturedInSlip = state.slip.some(s => isFeaturedPick(s.id));
    const boostEligible = state.user && !hasFeaturedInSlip && state.slip.length >= 3 && (!state.user.boostUsedRound || state.user.boostUsedRound !== state.currentRound);
    const boostApplied = boostEligible && state.useBoost;
    const displayedCombined = boostApplied ? combined * BOOST_MULTIPLIER : combined;
    const displayedPotential = state.stake * displayedCombined;
    const boostToggle = boostEligible ? `
      <label style="display:flex;align-items:center;gap:8px;font-size:clamp(13px, calc(13px + 0.4vw), 16px);margin-bottom:6px;background:#4a3a10;border-radius:8px;padding:6px 8px;">
        <input type="checkbox" id="use-boost-checkbox" ${state.useBoost?'checked':''}/>
        <span style="color:#ffdd00;">Use your Round ${state.currentRound} boosted odd \u2014 free +${Math.round((BOOST_MULTIPLIER-1)*100)}% on this multi (one per round).</span>
      </label>` : (hasFeaturedInSlip ? `
      <div style="font-size:clamp(13px, calc(13px + 0.4vw), 16px);color:#9a9a9a;margin-bottom:6px;">This slip already includes a featured (boosted) pick, so the separate multi-boost can't also be applied.</div>` : '');
    return `<div class="bb-slip"><div class="bb-slip-inner">
      ${modeToggle}${header}
      <div style="max-height:90px;overflow-y:auto;margin-bottom:6px;">
        ${state.slip.map(s => `<div style="display:flex;justify-content:space-between;font-size:clamp(13px, calc(13px + 0.4vw), 16px);padding:3px 0;border-bottom:1px solid #333333;">
          <span style="color:#cfcfcf;">${esc(betSelectionLabel(s))}</span>
          <span style="display:flex;gap:8px;align-items:center;"><span class="bb-odds">${formatOdds(s.odds)}</span>${state.showImpliedChance?`<span style="color:#9a9a9a;font-size:clamp(13px, calc(13px + 0.4vw), 16px);">${impliedChance(s.odds)}</span>`:''}
          <span data-remove="${esc(s.id)}" style="cursor:pointer;color:#9a9a9a;padding:10px;margin:-10px;display:inline-block;">&times;</span></span></div>`).join('')}
      </div>
      ${boostToggle}
      <div style="display:flex;gap:8px;align-items:center;">
        <div style="flex:1;"><span style="font-size:clamp(13px, calc(13px + 0.4vw), 16px);color:#9a9a9a;">Stake (clams)</span>
          <input class="bb-input" id="stake-input" type="number" min="0.01" step="0.01" value="${state.stake}" style="padding:5px 8px;"/></div>
        <div style="flex:1;"><span style="font-size:clamp(13px, calc(13px + 0.4vw), 16px);color:#9a9a9a;">Combined odds</span>
          <div style="font-weight:600;color:#ffdd00;padding:5px 0;">${displayedCombined.toFixed(2)}${boostApplied?' \u26A1':''}${state.showImpliedChance?` <span style="font-size:clamp(13px, calc(13px + 0.4vw), 16px);color:#9a9a9a;font-weight:400;">(${impliedChance(displayedCombined)})</span>`:''}</div></div>
        <div style="flex:1;"><span style="font-size:clamp(13px, calc(13px + 0.4vw), 16px);color:#9a9a9a;">Potential return</span>
          <div id="potential-return-value" style="font-weight:600;padding:5px 0;">${fmt(round2(displayedPotential))}</div></div>
        <button class="bb-btn" id="place-bet" style="align-self:flex-end;">Place bet</button>
      </div>
    </div></div>`;
  }

  async function loadMyBets(){
    const myUsername = state.user.username; // captured once -- state.user could change while the fetch below is in flight
    const ids = await getIndex('bilbbet2_bets_index_' + myUsername.toLowerCase());
    const bets = (await Promise.all(ids.map(id => sget('bilbbet2_bet:'+id)))).filter(Boolean);
    if(!state.user || state.user.username !== myUsername) return; // a different user is logged in now -- this result no longer applies to anyone
    state.myBets = bets;
    render();
  }

  // Global, not per-user -- shown to everyone regardless of who's logged
  // in, so this doesn't need the username-capture-and-guard pattern the
  // per-user loaders use.
  async function loadRecentWinners(){
    const ids = await getIndex('bilbbet2_winners_index');
    const recentIds = ids.slice(-RECENT_HISTORY_FETCH_LIMIT); // see loadTxHistory -- same reasoning, same fix
    const entries = (await Promise.all(recentIds.map(id => sget('bilbbet2_winner:'+id)))).filter(Boolean);
    state.recentWinners = entries
      .map((w, i) => ({ w, i })) // insertion-order tiebreaker, same reasoning as loadTxHistory
      .sort((a,b) => (b.w.timestamp - a.w.timestamp) || (b.i - a.i))
      .map(x => x.w);
    render();
  }
  async function loadFeedback(){
    const ids = await getIndex('bilbbet2_feedback_index');
    const recentIds = ids.slice(-RECENT_HISTORY_FETCH_LIMIT); // same reasoning as loadTxHistory/loadRecentWinners -- avoid fetching the entire history just to show the most recent batch
    const entries = (await Promise.all(recentIds.map(id => sget('bilbbet2_feedback:'+id)))).filter(Boolean);
    state.feedback = entries
      .map((f, i) => ({ f, i }))
      .sort((a,b) => (b.f.timestamp - a.f.timestamp) || (b.i - a.i))
      .map(x => x.f);
    render();
  }
  async function deleteFeedback(id){
    if(!confirm('Remove this feedback? This can\'t be undone.')) return;
    const idx = await getIndex('bilbbet2_feedback_index');
    await sset('bilbbet2_feedback_index', idx.filter(x => x !== id));
    state.feedback = (state.feedback||[]).filter(f => f.id !== id);
    render();
  }

  const RECENT_HISTORY_FETCH_LIMIT = 40; // small buffer above the 30 actually displayed, in case a few ids fail to resolve
  async function loadTxHistory(){
    const myUsername = state.user.username; // captured once -- state.user could change while the fetch below is in flight
    const ids = await getIndex('bilbbet2_tx_index_' + myUsername.toLowerCase());
    const recentIds = ids.slice(-RECENT_HISTORY_FETCH_LIMIT); // index is strictly insertion-ordered (addToIndex always pushes), so the tail is the most recent -- no need to fetch the entire history just to show the last 30
    const txs = (await Promise.all(recentIds.map(id => sget('bilbbet2_tx:'+id)))).filter(Boolean);
    if(!state.user || state.user.username !== myUsername) return; // a different user is logged in now -- this result no longer applies to anyone
    // ids (and therefore txs) are in insertion order -- used as a tiebreaker
    // when two entries share an identical millisecond timestamp, so a later
    // insertion still reliably sorts as more recent even then.
    state.txHistory = txs
      .map((tx, i) => ({ tx, i }))
      .sort((a,b) => (b.tx.timestamp - a.tx.timestamp) || (b.i - a.i))
      .map(x => x.tx);
    render();
  }

  // ---- Tipping competition: a separate, for-fun prediction game layered
  // on top of the same fixtures and results the real betting system
  // already uses. Scoring has two tracks: a straight correct-tip tally,
  // and the sum of each correct tip's odds (locked in at the moment the
  // tip was made, same as a real bet locks in its price at placement) --
  // so correctly calling an upset is worth more than a correct favourite.
  // Purely informational/for-fun on its own; the one bridge back to the
  // real betting system is the "make a multi" action once every fixture
  // in a chosen division is tipped, which pushes those exact picks into
  // the real slip for the punter to optionally place as an actual bet.
  // The old Round 1 record used provisional fixtures. Keep it intact as an
  // archive; a separate record prevents its index-based picks from being
  // silently reinterpreted as Mr Median selections or scored as such.
  function tipStorageKey(username, round){
    const base = 'bilbbet2_tips_' + username.toLowerCase() + '_R' + round;
    return round === 1 ? base + '_median_' + seasonKeyPart() : base + '_official_' + seasonKeyPart();
  }
  function preseasonStorageKey(username){ return 'bilbbet2_preseason_' + username.toLowerCase(); }

  async function loadPreseasonData(){
    if(!state.user) return;
    const myUsername = state.user.username; // captured once -- state.user could change while the fetch below is in flight
    const data = await sget(preseasonStorageKey(myUsername));
    if(!state.user || state.user.username !== myUsername) return; // a different user is logged in now -- this result no longer applies to anyone
    state.preseasonData = data || { picks: {} };
    state.preseasonPending = { ...state.preseasonData.picks }; // working copy, same as weekly tipping -- nothing saves until Confirm
    render();
  }

  // Toggles a team in/out of a slot's current selection. Winner slots
  // (count:1) behave like a radio -- picking a new team replaces the old
  // one. Multi-team slots (relegation/promotion) behave like a capped
  // multi-select -- picking toggles membership, up to the slot's count;
  // once full, picking a new team is a no-op until one is removed.
  function togglePreseasonPick(slotKey, team, odds, count){
    if(rejectAdminParticipation())return;
    odds=trustedOdds('PRES|'+slotKey+'|'+team,odds);
    const current = state.preseasonPending[slotKey] || [];
    const already = current.some(p => sameTeam(p.team, team));
    let next;
    if(already){
      next = current.filter(p => !sameTeam(p.team, team));
    } else if(count === 1){
      next = [{ team, odds }];
    } else if(current.length < count){
      next = [...current, { team, odds }];
    } else {
      return; // slot is full -- remove one first
    }
    state.preseasonPending = { ...state.preseasonPending, [slotKey]: next };
    render();
  }

  async function confirmPreseasonPicks(){
    if(rejectAdminParticipation())return;
    if(!state.user) return;
    // Defense in depth -- the button shouldn't render once Round 1 locks,
    // but a stale page (open in a tab from before the lock moment) could
    // still fire this handler. Re-check here rather than trusting the UI
    // alone, matching the pattern weekly tipping's pick handlers already
    // use for the same reason.
    if(!await refreshSubmissionControls()) return;
    if(isRoundBlocked(1)){
      alert('Pre-season picks have locked -- Round 1 has started.');
      state.preseasonData = null; // force a fresh reload so the view reflects the real, locked state
      render();
      return;
    }
    state.preseasonData = { picks: { ...state.preseasonPending } };
    if(!await saveConfirmedEntry(preseasonStorageKey(state.user.username), state.preseasonData)) return;
    render();
  }


  async function loadTipsForRound(round){
    if(!state.user) return;
    state.tippingRound = round;
    const myUsername = state.user.username; // captured once -- state.user could change while the fetch below is in flight
    const data = await sget(tipStorageKey(myUsername, round));
    const legacy = round === 1 && !data ? await sget('bilbbet2_tips_' + myUsername.toLowerCase() + '_R1') : null;
    if(!state.user || state.user.username !== myUsername) return; // a different user is logged in now -- this result no longer applies to anyone
    state.round1LegacyTips = !!(legacy && legacy.picks && Object.keys(legacy.picks).length);
    state.tippingData = data || { round, picks: {} };
    state.tippingPending = { ...state.tippingData.picks }; // a working copy -- edits here don't touch the stored record until Confirm
    render();
  }

  // Purely local -- no persistence at all. Nothing is saved until the
  // punter explicitly hits Confirm, per direct instruction: a tip isn't
  // "real" just because a radio button was clicked.
  function setPendingTip(div, fixtureIdx, team, odds){
    if(rejectAdminParticipation())return;
    odds=trustedOdds('TIP|'+state.tippingRound+'|'+div+'|'+fixtureIdx+'|'+team,odds);
    if(!state.user || !state.tippingData) return;
    state.tippingPending = { ...state.tippingPending, [div+'|'+fixtureIdx]: { team, odds } };
    render();
  }

  // Check/uncheck, not a two-sided pick. The cap is half the current tier,
  // shared across all its conferences; the old fixed 12 was impossible to
  // achieve in Division 3 after its field shrank to 18 teams.
  function toggleMrMedianPick(div, fixtureIdx, team, odds){
    if(rejectAdminParticipation())return;
    odds=trustedOdds('TIP|'+state.tippingRound+'|'+div+'|'+fixtureIdx+'|'+team,odds);
    if(!state.user || !state.tippingData) return;
    const key = div + '|' + fixtureIdx;
    if(state.tippingPending[key]){
      const next = { ...state.tippingPending };
      delete next[key];
      state.tippingPending = next;
      render();
      return;
    }
    const tierKey = mrMedianTier(div);
    const tierDivs = MR_MEDIAN_TIERS[tierKey];
    const currentCount = Object.keys(state.tippingPending).filter(k => tierDivs.includes(k.split('|')[0])).length;
    const cap = mrMedianPickCap(tierKey);
    if(currentCount >= cap){
      alert(`You can only pick up to ${cap} teams to beat the median in this tier.`);
      render(); // snaps the checkbox back to unchecked -- the browser already visually toggled it before this handler ran
      return;
    }
    state.tippingPending = { ...state.tippingPending, [key]: { team, odds } };
    render();
  }

  async function confirmTips(){
    if(rejectAdminParticipation())return;
    if(!state.user || !state.tippingData) return;
    if(!await refreshSubmissionControls()) return;
    if(isRoundBlocked(state.tippingRound)){ alert('This round has locked. Your changes were not submitted.'); render(); return; }
    if(FIXTURES_ARE_PLACEHOLDER && state.tippingRound > 1 &&
      Object.keys(state.tippingPending).some(k => FUTURE_DIVS.includes(k.split('|')[0]) && !divisionFixtureConfirmed(k.split('|')[0],state.tippingRound))){
      alert('Division fixture tips are waiting for the official draw. Please confirm them once the fixtures are published.');
      return;
    }
    state.tippingData = { round: state.tippingData.round, picks: { ...state.tippingPending } };
    if(!await saveConfirmedEntry(tipStorageKey(state.user.username, state.tippingRound), state.tippingData)) return;
    render();
    if(state.tippingRound === state.currentRound) checkTipReminderStatus(); // async, fire-and-forget -- clears the flag right away rather than waiting for the next login
  }

  function divisionFixtureCount(div, round){
    return getTippableFixtures(div, round).length;
  }
  // Counts CONFIRMED (stored) tips specifically, not pending/unsaved
  // selections -- the "make a multi" option is meant to reflect what's
  // actually locked in, not a still-editable draft.
  function divisionTipsCompleted(div, round){
    if(!state.tippingData) return 0;
    const total = divisionFixtureCount(div, round);
    let done = 0;
    for(let i=0;i<total;i++){ if(state.tippingData.picks[div+'|'+i]) done++; }
    return done;
  }

  // Builds the real H2H|res-X|... pick ids for every CONFIRMED tip in a
  // completed division and adds them straight to the actual bet slip --
  // reusing the exact same pick format and findConflict/combinedOdds
  // machinery the rest of the platform already relies on, rather than a
  // parallel, tipping-specific slip implementation.
  // Status of a section's (possibly multi-division) tips against the
  // current round -- how many fixtures exist, how many are confirmed, and
  // what those confirmed tips' combined odds would be. Powers both the
  // "perfect round" multi display and the completion check for whether a
  // section is eligible to bet as a multi at all.
  function sectionTipsStatus(divs, round){
    let confirmedCount = 0, totalCount = 0, combinedOddsVal = 1;
    for(const div of divs){
      const fixtures = getTippableFixtures(div, round);
      totalCount += fixtures.length;
      for(let i=0;i<fixtures.length;i++){
        const pick = state.tippingData && state.tippingData.picks[div+'|'+i];
        if(pick){ confirmedCount++; combinedOddsVal *= pick.odds; }
      }
    }
    return { confirmedCount, totalCount, combinedOdds: combinedOddsVal, allConfirmed: totalCount > 0 && confirmedCount === totalCount };
  }

  // True only when every fixture in the section was confirmed, every one
  // of those results has actually come in, and every confirmed tip was
  // correct. An unresolved fixture means this can't be judged yet at all
  // (not that it's disqualifying) -- checked again later once more results
  // are in.
  // League sections qualify every week; FA Cup/ECL only during their
  // early-stage rounds specifically -- checked against whichever stage the
  // admin actually assigned to that round's fixtures, not assumed from the
  // round number alone (since cup rounds don't follow the league's fixed
  // weekly cadence).
  function perfectRoundEligible(sectionKey, round){
    if(sectionKey === 'ELIZA') return true;
    if(sectionKey === 'DIV2' || sectionKey === 'DIV3'){
      const section = TIPPING_SECTIONS.find(s => s.key === sectionKey);
      const inPlayoffs = section.divs.some(div => isPlayoffRound(div, round));
      return !inPlayoffs;
    }
    if(sectionKey === 'FACUP') return cupStageInList('FA CUP', round, FA_CUP_PERFECT_ROUND_STAGES);
    if(sectionKey === 'ECL') return cupStageInList('ECL', round, ECL_PERFECT_ROUND_STAGES);
    return false;
  }
  function cupStageInList(comp, round, eligibleStages){
    const fixtures = (state.cupFixtures[comp] || []).filter(f => f.round === round);
    if(!fixtures.length) return false;
    return eligibleStages.includes(fixtures[0].stage);
  }

  async function checkPerfectSection(username, round, section){
    const data = await sget(tipStorageKey(username, round));
    if(!data || !data.picks) return false;
    let total = 0, resolvedAndCorrect = 0;
    for(const div of section.divs){
      const fixtures = getTippableFixtures(div, round);
      for(let i=0;i<fixtures.length;i++){
        const [teamA, teamB] = fixtures[i];
        const scoreA = fixtureScore(teamA, teamB, round);
        const scoreB = fixtureScore(teamB, teamA, round);
        // A draw is excluded entirely from the perfect-round tally --
        // doesn't lower the bar for a genuine "everything right" claim,
        // but doesn't block one either, regardless of what was picked.
        if(scoreA != null && scoreB != null && scoreA === scoreB) continue;
        total++;
        const pick = data.picks[div+'|'+i];
        if(!pick) continue; // not confirmed -- can't be a perfect round
        if(scoreA == null || scoreB == null) continue; // result not in yet
        const winner = scoreA > scoreB ? teamA : teamB;
        if(sameTeam(pick.team, winner)) resolvedAndCorrect++;
      }
    }
    // A strict-above-median result can have at most half the field as
    // winners; use the current tier's size for the achievable reward target.
    const medianDiv = section.divs.find(d => isMrMedianWeek(d, round));
    if(medianDiv){
      const target = mrMedianRewardTarget(medianDiv, round);
      return target !== null && resolvedAndCorrect >= target;
    }
    // Requires every fixture to be BOTH confirmed and correctly resolved --
    // any unconfirmed or unresolved fixture keeps resolvedAndCorrect below
    // total, whether that's because it's missing, still pending, or wrong.
    return total > 0 && resolvedAndCorrect === total;
  }

  // Fires the same perfect-round check used for the actual reward, but
  // purely for display -- caches a hit so the badge can show once and
  // stay put without re-checking every render, but never caches or shows
  // a miss. "Not shown yet" and "missed" are visually identical by
  // design, so there's no separate loading state to wire up either.
  async function loadPerfectRoundStatus(round, section){
    if(!state.user || state.user.isAdmin) return;
    if(!perfectRoundEligible(section.key, round)) return;
    const myUsername = state.user.username;
    const cacheKey = myUsername.toLowerCase() + '|' + round + '|' + section.key;
    if(state.perfectRoundStatus[cacheKey]) return; // already confirmed, nothing to redo
    const hit = await checkPerfectSection(myUsername, round, section);
    if(!state.user || state.user.username !== myUsername) return; // logged out/switched mid-check
    if(hit){
      state.perfectRoundStatus = { ...state.perfectRoundStatus, [cacheKey]: true };
      render();
    }
  }

  function tipRewardKey(username, round, sectionKey){
    return 'bilbbet2_tip_reward_' + username.toLowerCase() + '_' + seasonKeyPart() + '_R' + round + '_' + sectionKey;
  }

  // Every fixture across every tippable competition for a round -- not
  // just one section. A weekly leaderboard ranking is only meaningful once
  // the WHOLE round is in; checking only one section (like the
  // perfect-round reward does) would let this fire while other results
  // are still pending, potentially crowning a "winner" whose lead later
  // evaporates once the rest of the round resolves.
  function isRoundFullyResolvedForTipping(round){
    const allDivs = TIPPING_SECTIONS.flatMap(s => s.divs);
    for(const div of allDivs){
      const fixtures = getTippableFixtures(div, round);
      for(const [teamA, teamB] of fixtures){
        const scoreA = fixtureScore(teamA, teamB, round);
        const scoreB = fixtureScore(teamB, teamA, round);
        if(scoreA == null || scoreB == null) return false;
      }
    }
    return true;
  }

  // Finds winners for one metric ('oddsPoints' or 'correct') among a set
  // of leaderboard entries, subject to a minimum correct-tip percentage so
  // a single lucky high-odds tip can't "win" despite a poor overall
  // record. Ties: everyone sharing the top qualifying score wins, not
  // just whoever sorts first. A top score of exactly 0 never counts as a
  // real win.
  function findMetricWinners(entries, metric, minCorrectPct){
    const qualifying = entries.filter(e => e.total > 0 && (e.correct / e.total) >= minCorrectPct);
    if(!qualifying.length) return [];
    const max = Math.max(...qualifying.map(e => e[metric]));
    if(max <= 0) return [];
    return qualifying.filter(e => e[metric] === max).map(e => e.username);
  }

  const SEASON_MAX_ROUND = 26;

  // Different qualifying basis than findMetricWinners: volume tipped (at
  // least X% of the season's available fixtures), not accuracy -- since
  // accuracy IS the value being ranked here, gating on it too would be
  // circular. Prevents one lucky early tip from "winning" the ratio
  // category over someone who tipped consistently all season.
  function findRatioWinners(entries, minTippedPct, totalPossible){
    if(totalPossible <= 0) return [];
    const qualifying = entries.filter(e => (e.total / totalPossible) >= minTippedPct);
    if(!qualifying.length) return [];
    const withRatio = qualifying.map(e => ({ username: e.username, ratio: e.total > 0 ? e.correct / e.total : 0 }));
    const max = Math.max(...withRatio.map(r => r.ratio));
    if(max <= 0) return [];
    return withRatio.filter(r => r.ratio === max).map(r => r.username);
  }
  function countSeasonFixtures(divs){
    let count = 0;
    for(const div of divs){
      for(let r=1; r<=SEASON_MAX_ROUND; r++){
        count += getTippableFixtures(div, r).length;
      }
    }
    return count;
  }

  // Sweeps every past, completed round's qualifying sections for the
  // logged-in user -- not just the current round. The current round alone
  // is an unreliable trigger: the moment a section's results are actually
  // fully in is typically also when the admin advances to the next round,
  // which immediately switches the tipping tab away from viewing it (there's
  // no way to browse a past round here). Checking the whole history instead
  // means the reward reliably lands eventually, on whichever visit first
  // catches a round with results in. Safe to re-run every visit: the
  // idempotency key makes already-resolved rounds a single cheap read each.
  // Opt-in only, and only meaningful while the current round can still be
  // tipped -- once it's locked there's nothing left to submit, so nagging
  // about it would just be noise. Checks for ANY confirmed tip anywhere
  // this round, not per-section, since the flag itself is a general
  // "you haven't tipped yet" reminder, not scoped to one competition.
  // Unlike checkTipReminderStatus, this is never gated by the opt-in
  // reminder preference -- it's about surfacing that tipping and
  // pre-season predictions EXIST at all to someone who might not have
  // found the tab yet, not a nag for people who already know.
  async function checkHomeTippingNudge(){
    if(!state.user){ state.homeTippingNudge = { showWeekly: false, showPreseason: false }; return; }
    const myUsername = state.user.username; // captured once -- the session could change while the awaits below are in flight
    const round = state.currentRound;
    let showWeekly = false, showPreseason = false;
    if(!isRoundBlocked(round)){
      const anyFixturesThisRound = TIPPING_DIVS.some(d => divisionFixtureCount(d, round) > 0);
      if(anyFixturesThisRound){
        const data = await sget(tipStorageKey(myUsername, round));
        if(!state.user || state.user.username !== myUsername) return; // a different user is logged in by now
        showWeekly = !(data && data.picks && Object.keys(data.picks).length > 0);
      }
    }
    if(!isRoundBlocked(1)){
      const data2 = await sget(preseasonStorageKey(myUsername));
      if(!state.user || state.user.username !== myUsername) return;
      showPreseason = !(data2 && data2.picks && Object.keys(data2.picks).length > 0);
    }
    state.homeTippingNudge = { showWeekly, showPreseason };
    render();
  }
  // Personal, time-sensitive summary for the top of Home -- the countdown
  // piece only shows when the listed kickoff date is genuinely still in
  // the future (real dates from round_dates.json, not fabricated), since
  // a negative/past countdown would look broken rather than informative.
  // Lock time is 7:45pm in the visitor's own local time, on the round's
  // kickoff date -- round_dates.json only stores a date, not a time, so
  // this is an explicit, uniform time-of-day applied on top of it rather
  // than anything derived from real data. Constructed from the date parts
  // directly (not by appending a time string to kickoffStr and letting the
  // Date constructor parse it) so it's unambiguously local time, not UTC.
  function nextLockTimestamp(){
    const kickoffStr = ROUND_DATES[String(state.currentRound)];
    if(!kickoffStr) return null;
    return sydneyKickoffUTC(kickoffStr).getTime();
  }
  function formatCountdown(ms){
    if(ms <= 0) return 'Locked';
    const totalSeconds = Math.floor(ms/1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    if(days > 0) return `${days}d ${hours}h ${minutes}m`;
    if(hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
    return `${minutes}m ${seconds}s`;
  }
  // Visible to everyone, logged in or not -- unlike the personal digest
  // below, this doesn't depend on any per-user data. The actual ticking
  // happens via a small setInterval wired up in attachHandlers(), updating
  // #round-countdown-value's text directly rather than calling the full
  // render() every second, which would be wasteful and would interrupt
  // anything else on the page (e.g. a focused input) once a second.
  function renderRoundCountdown(){
    if(isRoundBlocked(state.currentRound)) return '';
    const target = nextLockTimestamp();
    if(target === null || target <= Date.now()) return '';
    return `<div class="bb-card" style="text-align:center;padding:12px;margin-bottom:16px;">
        <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">\u{1F4C5} Round ${state.currentRound} locks in <strong id="round-countdown-value" style="color:#ffdd00;">${esc(formatCountdown(target - Date.now()))}</strong></span>
      </div>`;
  }

  function renderHomeDigest(){
    if(!state.user) return '';
    if(state.myBets === null){
      loadMyBets(); // reuses the exact same cache My Bets itself populates
      return '';
    }
    const pending = state.myBets.filter(b => b.status === 'PENDING' && homeBetIsReleased(b));
    const resolved = state.myBets.filter(b => (b.status === 'WON' || b.status === 'LOST') && homeBetIsReleased(b)).sort((a,b) => b.timestamp - a.timestamp);
    const mostRecent = resolved[0];

    let roundPiece = ''; // the live countdown card now covers this -- see renderRoundCountdown()

    const pendingTotal = pending.reduce((s,b) => s + displayedBetReturn(b), 0);
    const pendingPiece = pending.length
      ? `<div style="display:flex;align-items:center;gap:8px;padding:8px 0;">
          <span style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);">\u23F3</span>
          <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${pending.length} pending bet${pending.length!==1?'s':''} \u2014 <span style="color:#ffdd00;font-weight:600;">${fmt(pendingTotal)}</span> potential return</span>
        </div>` : '';

    const recentPiece = mostRecent
      ? `<div style="display:flex;align-items:center;gap:8px;padding:8px 0;">
          <span style="font-size:clamp(21px, calc(21px + 0.4vw), 24px);">${mostRecent.status==='WON'?'\u2705':'\u274C'}</span>
          <span style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Your last bet ${mostRecent.status==='WON'?'won':'lost'}${mostRecent.status==='WON'?` \u2014 <span style="color:#ffdd00;font-weight:600;">${fmt(displayedBetReturn(mostRecent))}</span>`:''}</span>
        </div>` : '';

    const pieces = [roundPiece, pendingPiece, recentPiece].filter(Boolean);
    if(!pieces.length) return '';
    // Borders between pieces only, not after the last one
    const withBorders = pieces.map((p,i) => i<pieces.length-1 ? p.replace('padding:8px 0;', 'padding:8px 0;border-bottom:1px solid #333333;') : p);
    return `<div class="bb-card" style="margin-bottom:16px;">${withBorders.join('')}</div>`;
  }

  function renderTippingNudgeCard(){
    if(!state.user) return '';
    if(state.homeTippingNudge === null){
      checkHomeTippingNudge(); // async, fire-and-forget -- card appears on its own re-render once resolved
      return '';
    }
    const n = state.homeTippingNudge;
    if(!n.showWeekly && !n.showPreseason) return '';
    const msg = n.showWeekly && n.showPreseason
      ? "Get your weekly tips and pre-season predictions in \u2014 free to play, just for bragging rights."
      : n.showWeekly
        ? "Haven't tipped this week's fixtures yet? Takes a minute, free to play."
        : "Pre-season predictions are still open \u2014 get your picks in before Round 1 kicks off.";
    return `<div class="bb-card" data-tab="TIPPING" style="margin-bottom:16px;cursor:pointer;display:flex;align-items:center;gap:10px;">
        <span style="font-size:clamp(23px, calc(23px + 0.4vw), 26px);">\u{1F3AF}</span>
        <div><div style="font-weight:600;font-size:clamp(18px, calc(18px + 0.4vw), 21px);">${esc(msg)}</div><div style="font-size:clamp(16px, calc(16px + 0.4vw), 19px);color:#9a9a9a;margin-top:2px;">Tap to open Tipping \u2192</div></div>
      </div>`;
  }

  async function checkTipReminderStatus(){
    if(!state.user){ state.tipReminderStatus = false; return; }
    if(!state.user.tipReminderEnabled){ state.tipReminderStatus = false; return; }
    const myUsername = state.user.username; // captured once -- the session could change while the sget below is in flight
    const round = state.currentRound;
    if(isRoundBlocked(round)){ state.tipReminderStatus = false; return; }
    const anyFixturesThisRound = TIPPING_DIVS.some(d => divisionFixtureCount(d, round) > 0);
    if(!anyFixturesThisRound){ state.tipReminderStatus = false; return; }
    const data = await sget(tipStorageKey(myUsername, round));
    if(!state.user || state.user.username !== myUsername) return; // a different user is logged in by now -- this result no longer applies to anyone
    const hasAnyConfirmedTip = !!(data && data.picks && Object.keys(data.picks).length > 0);
    state.tipReminderStatus = !hasAnyConfirmedTip;
    render();
  }


  let joinMarkets=[];
  function joinMarketBlocked(m){
    return m.status!=='OPEN'||Date.now()>=Date.parse(m.deadline)||
      m.contenders.some(c=>(c.id===state.user?.teamId||c.team.toLowerCase()===String(state.user?.username||'').toLowerCase()));
  }
  function renderAdminJoinMarkets(){
    const markets=joinMarkets.filter(m=>!m.archived);
    const active=markets.filter(m=>!['SETTLED','VOID'].includes(m.status));
    const finished=markets.filter(m=>['SETTLED','VOID'].includes(m.status));
    return renderJoinMarkets(true,active)+(finished.length?
      '<details id="admin-finished-join-markets" style="margin-bottom:16px;"><summary style="cursor:pointer;padding:10px 0;font-weight:600;">Completed Last to Join specials ('+finished.length+')</summary>'+renderJoinMarkets(true,finished)+'</details>':'');
  }
  function renderJoinMarkets(admin=false,markets=joinMarkets){
    if(!markets.length)return '';
    return '<h3>Last Through the Door</h3>'+markets.filter(m=>!m.archived).map(m=>{
      const blocked=joinMarketBlocked(m);
      const contender=m.contenders.some(c=>(c.id===state.user?.teamId||c.team.toLowerCase()===String(state.user?.username||'').toLowerCase()));
      return `<div class="bb-card"><h4>Last to Join — Division ${esc(m.division||m.code)}${m.archived?' (previous market)':''}</h4>
        <p style="color:#9a9a9a;">Who will be last to join their Sokkah league? Betting closes by 11:59pm Sydney time on October 9, or when only one contender remains. An approved extension may delay settlement. Any withdrawal or loss of a place voids this entire conference special. Existing bets keep their accepted odds.</p>
        <p>${esc(m.status)}${contender?' · You are a contender and cannot bet on this conference special.':''}</p>
        ${m.contenders.map(c=>{
          const id='JOIN|'+m.code+'|'+c.id;
          const enabled=!admin&&!blocked&&!c.joined;
          return `<div style="display:flex;align-items:center;gap:8px;padding:8px 0;flex-wrap:wrap;">
            <span style="flex:1;min-width:180px;${c.joined?'text-decoration:line-through;color:#888;':''}">${teamLogo(c.team,20)} ${esc(c.team)}${c.joined?' — joined':''}</span>
            ${enabled?`<button class="bb-btn ghost" data-pick="${id}" data-label="${esc(c.team+' — Last to Join Division '+(m.division||m.code))}" data-odds="${c.odds}">${formatOdds(c.odds)}</button>`:`<span>${c.joined?'Joined':formatOdds(c.odds)}</span>`}
            ${admin&&!['SETTLED','VOID'].includes(m.status)?`
              ${!c.joined?`<button class="bb-btn ghost" data-join-action="${m.code}|${c.id}|JOINED">Mark joined</button>`:''}
              ${!c.joined&&m.status==='OPEN'?`<input class="bb-input" style="width:90px;" type="number" min="1.01" max="1000" step="0.01" value="${c.odds}" id="join-odds-${m.code}-${c.id}"><button class="bb-btn ghost" data-join-action="${m.code}|${c.id}|ODDS">Save odds</button>`:''}
              ${m.status==='CLOSED'?`<button class="bb-btn ghost" data-join-action="${m.code}|${c.id}|WINNER">Confirm winner</button>`:''}`:''}
          </div>`;
        }).join('')}
        ${admin&&!['SETTLED','VOID'].includes(m.status)?`<div style="display:flex;gap:8px;margin-top:12px;">${m.status==='OPEN'?`<button class="bb-btn ghost" data-join-action="${m.code}||CLOSE">Close betting</button>`:''}<button class="bb-btn ghost" data-join-action="${m.code}||VOID">Withdrawal / void conference</button></div><p style="color:#9a9a9a;">Mark joined reprices the remaining contenders automatically. Save odds overrides one current price. Confirm the final result with the organiser before selecting a winner.</p>`:''}
      </div>`;
    }).join('');
  }
  async function updateJoinMarket(code,id,action){
    const m=joinMarkets.find(m=>m.code===code);if(!m)return;
    if(action==='VOID'&&!confirm('Void every bet on the Division '+(m.division||code)+' special? Singles will be refunded and multi legs voided.'))return;
    if(action==='WINNER'&&!confirm('Confirm this contender as the organiser-verified last team to join? This settles all bets on this conference.'))return;
    if(action==='JOINED'&&!confirm('Mark this team joined and recalculate the remaining prices?'))return;
    const odds=action==='ODDS'?Number(document.getElementById('join-odds-'+code+'-'+id).value):null;
    try{
      await secureRpc('bilbbet_update_join_market',{p_code:code,p_version:m.version,p_action:action,p_team_id:id||null,p_odds:odds});
      await loadTrustedPrices();
      state.slip=state.slip.filter(s=>!s.id.startsWith('JOIN|'+code+'|'));
      await loadAdminData();render();
    }catch(e){alert('Special was not updated: '+e.message);await loadTrustedPrices();render();}
  }

  let trustedPrices=new Map();
  let collectingTrustedPrices=false;
  async function loadTrustedPrices(){
    joinMarkets=await secureRpc('bilbbet_join_markets');
    const list=await secureRpc('bilbbet_price_list');
    trustedPrices=new Map(list.map(q=>[q.id,q]));
  }
  function trustedOdds(id,fallback){return Number(trustedPrices.get(id)?.odds??fallback);}
  function applyTrustedPrices(){
    for(const el of document.querySelectorAll('[data-pick][data-odds]')){
      const q=trustedPrices.get(el.dataset.pick);
      if(!q)continue;
      if(q.bettable===false){
        el.removeAttribute('data-pick'); el.removeAttribute('data-odds');
        el.setAttribute('aria-disabled','true'); el.style.opacity='0.5';
        el.title='Temporarily unavailable for pricing review';
        continue;
      }
      const old=Number(el.dataset.odds),price=Number(q.odds);
      el.dataset.odds=String(price);
      const futuresDisplay = el.querySelector('[data-futures-price]');
      if(futuresDisplay){
        futuresDisplay.textContent=futuresPriceText(price);
        futuresDisplay.title='Decimal odds: '+formatOdds(price);
        continue;
      }
      if(old===price)continue;
      const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),nodes=[];
      while(walker.nextNode())nodes.push(walker.currentNode);
      const from=formatOdds(old),to=formatOdds(price);
      for(const node of nodes.reverse()){
        const index=node.textContent.lastIndexOf(from);
        if(index>=0){
          node.textContent=node.textContent.slice(0,index)+to+node.textContent.slice(index+from.length);
          break;
        }
      }
    }
  }
  async function priceSyncFingerprint(){
    const data=Object.fromEntries(Object.entries(DATA).filter(([key])=>!['real_results','carry_balances'].includes(key)));
    const input={
      priceModelVersion:'live-ecl-groups-v3',
      season:seasonKeyPart(),round:state.currentRound,data,
      controls:{
        cupFixtures:state.cupFixtures,
        playoffFixtures:state.playoffFixtures,
        eclGroups:state.eclGroups,
        divisionsAnnounced:state.divisionsAnnounced,
        scheduleConfirmed:state.h2hRealScheduleConfirmed,
        r1FixtureOverride:state.r1FixtureOverride,
        pausedCategories:state.pausedCategories,
        roundBettingOpen:state.roundBettingOpen,
        closeScope:state.closeScope,
        lastAutoClosedRound:state.lastAutoClosedRound
      },
      novelty:(state.novelty||[]).map(({counter,...market})=>market),
      featuredFixtures:state.featuredFixturesData||[],
      medianSpecials:state.homeMedianSpecialsRound===state.currentRound?(state.homeMedianSpecialsData||[]):[]
    };
    const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'
      ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
    const digest=await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify(canonical(input)))
    );
    return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
  }
  function assertFuturesScoreFreshness(){
    const league=DATA.real_results||{},roddy=DATA.roddy_results||{};
    const snapshot=[...new Set([...Object.keys(league),...Object.keys(roddy)])]
      // Runtime MR MEDIAN rows are derived fixture opponents, not source scores.
      .filter(team=>!['MR MEDIAN ELIZA','MR MEDIAN DIV2','MR MEDIAN DIV3'].includes(team)).sort()
      .map(team=>[team,league[team]??null,roddy[team]??null]);
    const meta=FUTURES.futures_refresh;
    const expected=[...Object.keys(H2H_DIVISIONS),'RODDY','FA CUP','ECL'];
    if(!meta || expected.some(section=>!meta.coverage?.includes(section)) ||
       JSON.stringify(meta.source_scores)!==JSON.stringify(snapshot))
      throw new Error('Futures are out of date or incomplete. Regenerate and publish all division, Roddy, FA Cup and ECL futures from the latest scores before refreshing prices. The previous price board has been retained.');
  }
  function streakQuoteCoverageIssues(){
    const issues=[];
    for(const market of streakMarkets()){
      const prefix='STREAK|'+market.kind+'|'+market.teamId+'|R'+market.basis+'|';
      if(isPickBlocked(prefix+'R'+market.basis))continue;
      const rows=[...trustedPrices.values()].filter(q=>q.id?.startsWith(prefix));
      const expected=rows[0]?.streakOutcomeCount??market.last-market.basis+2;
      if(!Number.isInteger(expected)||expected<1||rows.length!==expected||rows.some(q=>
        q.team_id!==market.teamId||Number(q.round)!==market.basis||q.safetyGroup!==prefix.slice(0,-1)||
        !Number.isFinite(Number(q.odds))||Number(q.odds)<=1||
        (q.streakOutcomeCount!==undefined&&q.streakOutcomeCount!==expected)))issues.push(market.team+' · first '+market.kind.toLowerCase());
    }
    return issues;
  }
  async function syncPricesIfNeeded(force=false){
    if(!state.user?.isAdmin)return;
    if(!await refreshSubmissionControls())throw new Error('Could not refresh price controls.');
    await loadFeaturedMedianSpecials(state.currentRound);
    assertFuturesScoreFreshness();
    const fingerprint=await priceSyncFingerprint();
    const cached=await secureRpc('bilbbet_price_sync_status');
    if(!force && cached.fingerprint===fingerprint && Number(cached.round)===state.currentRound){
      await loadTrustedPrices();
      if(!streakQuoteCoverageIssues().length)return {reused:true};
    }
    const count=await collectTrustedPrices();
    const missing=streakQuoteCoverageIssues();
    if(missing.length)throw new Error('Special price publication is incomplete: '+missing.join('; '));
    await secureRpc('bilbbet_mark_price_sync',{p_fingerprint:fingerprint});
    return {reused:false,count};
  }
  let priceSyncRunning=null;
  async function syncTrustedPrices(force=false){
    if(priceSyncRunning)return priceSyncRunning;
    priceSyncRunning=syncPricesIfNeeded(force);
    try{return await priceSyncRunning;}
    finally{priceSyncRunning=null;}
  }
  function enforceQuoteBookSafety(rows){
    const groups=new Map();
    for(const q of rows.values()){
      if(q.bettable===false)continue;
      const p=q.id.split('|');let key,outcome,size;
      if(p[0]==='H2H' && p[1].startsWith('res-')){
        key='MATCH|'+p[2]+'|'+[p[3],p[4]].sort().join('|');outcome=q.team||'DRAW';size=3;
      }else if(p[0]==='H2H' && p[1].startsWith('hcap-')){
        key='HCAP|'+p.slice(2).join('|');outcome=p[1].split('-')[1];size=2;
      }else if(p[0]==='FUT' && /^(roddy_)?(miss_)?top(3|5|10|_half)_pct$/.test(p[2])){
        key='FINISH|'+p[1]+'|'+p[2].replace('miss_top','top')+'|'+p[3];outcome=p[2].includes('miss_top')?'miss':'top';size=2;
      }else if(p[0]==='FUT' && ['win_div_pct','roddy_win_pct','wooden_spoon_pct'].includes(p[2])){
        key='WINNER|'+p[1]+'|'+p[2];outcome=p[3];size=p[1]==='RODDY'?TOTAL_TEAMS:(H2H_DIVISIONS[p[1]]||[]).length;
      }else if(p[0]==='STREAK'){
        key=q.safetyGroup;outcome=q.safetyOutcome;size=q.safetySize;
      }else continue;
      if(!groups.has(key))groups.set(key,{size,outcomes:new Map()});
      const group=groups.get(key);
      if(!group.outcomes.has(outcome))group.outcomes.set(outcome,[]);
      group.outcomes.get(outcome).push(q);
      q.safetyGroup=key;q.safetyOutcome=outcome;q.safetySize=size;
    }
    for(const [key,group] of groups){
      if(group.outcomes.size!==group.size)continue; // Cannot cover a suspended/missing outcome.
      const entries=[...group.outcomes.values()].map(list=>({list,base:Math.min(...list.map(q=>Number(q.baseOdds)))}));
      if(entries.some(e=>!Number.isFinite(e.base)||e.base<=1))throw new Error('Missing ordinary price for '+key);
      const ordinary=entries.reduce((sum,e)=>sum+1/e.base,0);
      if(ordinary<1.001)throw new Error('Ordinary prices fail market coverage check: '+key);
      const wanted=entries.map(e=>e.list.some(q=>q.featured)?1/e.base-1/(e.base*FEATURED_BOOST_MULTIPLIER):0);
      const reduction=wanted.reduce((sum,v)=>sum+v,0);
      const factor=reduction?Math.max(0,Math.min(1,(ordinary-1.01)/reduction)):0;
      entries.forEach((entry,i)=>{
        const price=1/(1/entry.base-wanted[i]*factor);
        const capped=Math.max(1.005,Math.floor(price*100+1e-8)/100);
        for(const q of entry.list){
          q.baseOdds=entry.base;
          q.odds=q.featured?Math.max(entry.base,capped):entry.base;
          q.prices=[...new Set([entry.base,q.odds])];
        }
      });
      const total=entries.reduce((sum,e)=>sum+1/Math.max(...e.list.map(q=>Math.max(...q.prices))),0);
      if(total<1)throw new Error('Market coverage check failed: '+key);
    }
  }

  async function collectTrustedPrices(){
    collectingTrustedPrices=true;
    try { return await collectTrustedPricesUnchecked(); }
    finally { collectingTrustedPrices=false; }
  }
  function h2hPublicationRounds(currentRound){
    return Array.from({length:26-Number(currentRound)+1},(_,i)=>Number(currentRound)+i);
  }
  async function collectTrustedPricesUnchecked(){
    if(!state.user?.isAdmin)throw new Error('Administrator sign-in required.');
    assertFuturesScoreFreshness();
    if(!await refreshSubmissionControls())throw new Error('Could not refresh price controls.');
    await loadFeaturedMedianSpecials(state.currentRound);
    const rows=new Map();
    const record=(id,odds,label,promotional=false)=>{
      odds=Number(odds);
      if(!Number.isFinite(odds)||odds<=0||isPickBlocked(id))return;
      if(id.startsWith('H2H|') && !confirmedLeagueFixturePick(id) && !confirmedCupFixturePick(id) && EARLY_DIV12_RELEASE && (FIXTURES_ARE_PLACEHOLDER||!state.h2hRealScheduleConfirmed))return;
      const old=rows.get(id);
      if(old){
        if(!old.prices.includes(odds))old.prices.push(odds);
        old.odds=odds;
        if(!promotional)old.baseOdds=odds;
        return;
      }
      const p=parsePick(id),parts=id.split('|');
      const q={
        id,odds,baseOdds:promotional?null:odds,prices:[odds],
        team:p.team || (['H2H_WIN','H2H_MEDIAN'].includes(parts[0])?parts[1]:p.type==='h2h'?(p.side==='a'?p.teamA:p.side==='b'?p.teamB:null):null),
        label:label||id,
        featured:isFeaturedPick(id),
        round:getPickRound(id),
        category:pickCategory(id),
        type:parts[0]
      };
      if(['H2H_WIN','H2H_MEDIAN'].includes(parts[0])){
        q.round=Number(parts[2].replace('R',''));
        q.event='TEAMROUND|'+parts[1]+'|'+parts[2];
      }
      if(p.type==='fut'){
        if(p.div==='RODDY')q.type='RODDY';
        if(p.div.startsWith('DIVISION 3'))q.type='DIV3';
        q.event='FUTTEAM|'+p.div+'|'+p.team;
        q.exclusive=p.group;
        const places=placesCountFor(p.div,p.marketKey);
        if(places!==null){
          q.places=places;
          q.teams=p.div==='RODDY'?TOTAL_TEAMS:(H2H_DIVISIONS[p.div]||[]).length;
          q.pool=p.div+'|'+p.marketKey;
          q.team=p.team;
          if(p.marketKey==='promotion_pct'){
            q.pool=promotionPoolKey(p.div)+'|'+p.marketKey;
            q.teams=Object.entries(H2H_DIVISIONS)
              .filter(([div])=>promotionPoolKey(div)===promotionPoolKey(p.div))
              .reduce((n,[,teams])=>n+teams.length,0);
          }
        }
      }else if(p.type==='ecl'||p.type==='facup'){
        q.event=p.type+'TEAM|'+p.team;
        q.exclusive=p.group;
        const places=(p.type==='ecl'?ECL_PLACES:FA_CUP_PLACES)[p.marketKey];
        if(places!==undefined){
          q.places=places;
          q.teams=p.type==='ecl'?ECL_TOTAL_ENTRANTS:(FUTURES.fa_cup_markets?.win_pct?.length || TOTAL_TEAMS);
          q.pool=p.type+'|'+p.marketKey;
          q.team=p.team;
        }
      }else if(p.type==='streak'){
        q.event='STREAK|'+p.teamId;q.exclusive=p.group;q.team_id=p.teamId;
        q.negative=p.kind==='LOSS'?parts[4]!=='NEVER':parts[4]==='NEVER';
      }else if(p.type==='h2h'){
        q.event='MATCH|'+p.roundTag+'|'+p.teamA+'|'+p.teamB;
      }else if(p.type==='eclgroup'){
        q.exclusive=p.group;q.safetyGroup=p.group;q.safetyOutcome=p.team;q.safetySize=4;
        q.eclModelVersion=BilbbetEcl.VERSION;q.eclFingerprint=eclGroupFingerprint(parts[1]);
      }else if(p.type==='leadat'){
        q.exclusive=p.group;
        if(p.scope==='RODDY')q.type='HELD';
      }else if(p.type==='specialfix'){
        q.exclusive=p.group;
        if(['charity','philanthropy'].includes(p.marketKey))q.type='HELD';
      }else if(parts[0]==='JOIN'){
        q.exclusive='JOIN|'+parts[1];
      }else if(parts[0]==='NOVELTY'){
        q.novelty_id=parts[1];
        q.exclusive=id;
      }
      rows.set(id,q);
    };
    const htmlPrices=(html,promotional=false)=>{
      const container=document.createElement('div');
      container.innerHTML=html;
      container.querySelectorAll('[data-pick][data-odds]').forEach(el=>{
        record(el.dataset.pick,el.dataset.odds,el.dataset.label,promotional);
      });
    };
    for(const [div,markets]of Object.entries(FUTURES.divisions)){
      for(const [key,items]of Object.entries(markets)){
        for(const row of items){
          if(!row.suspended)record('FUT|'+div+'|'+key+'|'+row.team,row.odds,row.team+' — '+(FUTURES.market_labels[key]||key));
        }
      }
    }
    for(const [section,prefix]of [['roddy','FUT|RODDY'],['fa_cup_markets','FACUP'],['ecl_markets','ECL']]){
      for(const [key,items]of Object.entries(FUTURES[section]||{})){
        for(const row of items){
          if(!row.suspended)record(prefix+'|'+key+'|'+row.team,row.odds,row.team+' — '+key);
        }
      }
    }
    for(let tipRound=state.currentRound;tipRound<=26;tipRound++){
      for(const div of TIPPING_DIVS){
        const fixtures=getTippableFixtures(div,tipRound);
        const markets=getFixtureMarkets(div,tipRound,true);
        fixtures.forEach(([a,b],i)=>{
          for(const [team,pct]of [[a,markets[i]?.aWinPct],[b,markets[i]?.bWinPct]]){
            if(team.startsWith('MR MEDIAN'))continue;
            const info=toOdds(pct);
            if(info.suspended)continue;
            const id='TIP|'+tipRound+'|'+div+'|'+i+'|'+team;
            const tier=div.startsWith('ELIZA')?'ELIZA':div.startsWith('DIVISION 2')?'DIV2':div.startsWith('DIVISION 3')?'DIV3':div;
            rows.set(id,{
              id,odds:info.odds,prices:[info.odds],bettable:false,tier,
              cap:tipRound===1?mrMedianPickCap(tier):null
            });
          }
        });
      }
    }
    for(const slot of PRESEASON_SLOTS){
      if(partialRelease() && !slot.divs?.every(availableDivision))continue;
      for(const row of preseasonSlotOptions(slot)){
        if(row.suspended)continue;
        const id='PRES|'+slot.key+'|'+row.team;
        rows.set(id,{id,odds:row.odds,prices:[row.odds],bettable:false,cap:slot.count});
      }
    }
    const saved={
      h2hRound:state.h2hRound,
      specialsRound:state.specialsRound,
      leadingAtRound:state.leadingAtRound,
      specialsExtremeExpanded:state.specialsExtremeExpanded,
      h2hFixtureMarket:state.h2hFixtureMarket
    };
    try{
      state.h2hFixtureMarket=null;
      state.h2hRound=state.currentRound;
      state.specialsRound=state.currentRound;
      state.leadingAtRound=state.currentRound;
      for(const div of Object.keys(H2H_DIVISIONS)){
        if(!availableDivision(div))continue;
        htmlPrices(renderFixtureList(div));
        htmlPrices(renderBeatMedianSection(div,state.currentRound));
        // Publish every remaining confirmed fixture through the end of the season.
        for(const round of h2hPublicationRounds(state.currentRound)){
          if(hasNoFixtures(div,round) || isRoundBlocked(round) || !divisionFixtureConfirmed(div,round))continue;
          for(const m of getFixtureMarkets(div,round))htmlPrices(renderH2HMarket(m));
        }
        for(const round of Object.keys(LEADING_AT[div]||{})){
          state.leadingAtRound=Number(round);
          htmlPrices(renderLeadingAtMarket(div));
        }
      }
      for(const round of Object.keys(RODDY_LEADING_AT||{})){
        state.leadingAtRound=Number(round);
        htmlPrices(renderLeadingAtMarket('RODDY'));
      }
      for(const [comp,c] of Object.entries(state.cupFixtures||{})){
        for(const f of c||[]){
          if(h2hPublicationRounds(state.currentRound).includes(Number(f.round)) && getCupRoundInfo(comp,Number(f.round))){
            const key=f.teamA+'|'+f.teamB+'|R'+Number(f.round);
            if(!openingHubCupMarkets[key])
              openingHubCupMarkets[key]=computeH2HMarket(f.teamA,f.teamB,Number(f.round));
            htmlPrices(renderH2HMarket(openingHubCupMarkets[key]));
          }
        }
      }
      for(const list of Object.values(state.playoffFixtures||{})){
        for(const f of list||[]){
          if(f.round===state.currentRound)htmlPrices(renderH2HMarket(computeH2HMarket(f.teamA,f.teamB,state.currentRound)));
        }
      }
      for(const key of ['win_round','lose_round','charity','philanthropy']){
        state.specialsExtremeExpanded=key;
        htmlPrices(renderSpecialsTab());
      }
      htmlPrices(renderHomeTab(),true);
      htmlPrices(renderElectionHub());
      for(const group of Object.keys(state.eclGroups||{}))htmlPrices(renderEclGroupBox(group));
    }finally{
      Object.assign(state,saved);
    }
    for(const item of state.novelty||[]){
      if(item.status==='OPEN')record('NOVELTY|'+item.id,item.odds,item.name);
    }
    if(!partialRelease()){
      const teams=Object.values(H2H_DIVISIONS).flat();
      for(let i=0;i<teams.length;i++){
        for(let j=i+1;j<teams.length;j++){
          htmlPrices(renderH2HMarket(computeH2HMarket(teams[i],teams[j],state.currentRound)));
        }
      }
    }
    for(const pick of computeFeaturedFutures())record(pick.id,pick.odds,pick.team+' — '+pick.market,true);
    for(const pick of state.featuredFixturesData||[]){
      if(homeFixtureReleased(pick))record(pick.id,pick.odds,pick.label||pick.team,true);
    }
    const savedRound=state.h2hRound;
    try{
      for(let round=state.currentRound+1;round<=26;round++){
        for(const div of Object.keys(H2H_DIVISIONS)){
          if(!availableDivision(div))continue;
          state.h2hRound=round;
          htmlPrices(renderBeatMedianSection(div,round));
        }
      }
    }finally{
      state.h2hRound=savedRound;
    }
    for(const market of streakMarkets()){
      const outcomes=streakOutcomes(market),publishedCount=outcomes.filter(o=>!o.price.suspended).length;
      for(const outcome of outcomes){
        if(outcome.price.suspended)continue;
        record(outcome.id,outcome.price.odds,outcome.label);
        const q=rows.get(outcome.id);if(!q)continue;
        q.safetyGroup='STREAK|'+market.kind+'|'+market.teamId+'|R'+market.basis;
        q.safetyOutcome=outcome.round===null?'NEVER':'R'+outcome.round;q.safetySize=outcomes.length;q.streakOutcomeCount=publishedCount;
      }
    }
    enforceQuoteBookSafety(rows);
    const count=await secureRpc('bilbbet_publish_board',{p_quotes:[...rows.values()]});
    await loadTrustedPrices();
    return count;
  }
  let rewardSyncTimer=null;
  async function syncRewardContext(){
    if(!state.user?.isAdmin)return;
    const fixtures=[];
    for(let round=1;round<=26;round++){
      for(const section of TIPPING_SECTIONS){
        for(const div of section.divs){
          const pairs=getTippableFixtures(div,round);
          for(let i=0;i<pairs.length;i++){
            const [a,b]=pairs[i];
            const median=isMrMedianWeek(div,round);
            fixtures.push({
              round,section:section.key,key:div+'|'+i,
              a:resolveTeamName(a),b:resolveTeamName(b),
              sa:fixtureScore(a,b,round),sb:fixtureScore(b,a,round),
              median,target:median?mrMedianRewardTarget(div,round):null,
              eligible:perfectRoundEligible(section.key,round)
            });
          }
        }
      }
    }
    const aliases={};
    for(const row of DATA.admin_teams||[]){
      for(const name of [row.name,...String(row.prev_names||'').split(',')]){
        if(name.trim())aliases[name.trim().toUpperCase()]=resolveTeamName(name.trim());
      }
    }
    await secureRpc('bilbbet_sync_rewards',{
      p_context:{
        season:seasonKeyPart(),fixtures,aliases,
        slots:PRESEASON_SLOTS.map(({key,label,count})=>({key,label,count}))
      }
    });
    const nextRound=Number(await secureRpc('bilbbet_current_round'));
    if(nextRound!==Number(state.currentRound)){
      state.currentRound=nextRound;state.h2hRound=nextRound;
      state.leadingAtRound=nextRound;state.specialsRound=nextRound;
      state.info='Results finalised. Advanced automatically to Round '+nextRound+'.';
      try{await syncTrustedPrices(true);}
      catch(error){state.error='Results synced and Round '+nextRound+' selected, but prices were retained: '+error.message;}
    }
  }
  function scheduleRewardSync(){
    if(!state.user?.isAdmin)return;
    clearTimeout(rewardSyncTimer);
    rewardSyncTimer=setTimeout(async()=>{
      // Real result/reward context must sync even if an unrelated price
      // freshness check fails. Never present a price error as a lost save.
      try{await syncRewardContext();}
      catch(error){
        console.error('Reward results sync failed:',error);
        alert('The change was saved, but tipping rewards are waiting for results to sync. Sign in as admin again to retry. '+error.message);
        return;
      }
      try{await syncTrustedPrices();}
      catch(error){
        console.error('Price sync failed:',error);
        state.error='Results synced. The previous price board was retained: '+error.message;
        alert(state.error);
      }
      render();
    },300);
  }
  async function checkAndCelebrateReward(){
    if(!state.user || state.user.isAdmin || state.rewardClaimInFlight)return;
    const username=state.user.username;
    state.rewardClaimInFlight=true;
    try{
      const result=await secureRpc('bilbbet_claim_rewards');
      if(Number(result.amount)>0 && state.user?.username===username){
        const fresh=await getUser(username);
        if(state.user?.username===username){
          state.user=fresh||state.user;
          state.txHistory=null;
          state.tippingRewardBanner=`\u{1F389} You earned ${result.amount} clams from tipping rewards! Check the Prizes tab for the full breakdown.`;
          render();
        }
      }
    }catch(e){
      console.error('Tipping rewards could not be checked:',e);
    }
    finally{
      state.rewardClaimInFlight=false;
    }
  }

  // Builds the real H2H|res-X|... pick ids for every CONFIRMED tip across
  // the given division(s) and adds them straight to the actual bet slip --
  // reusing the exact same pick format and findConflict/combinedOdds
  // machinery the rest of the platform already relies on, rather than a
  // parallel, tipping-specific slip implementation. divs is always an
  // array so the same function covers a single-division section (Eliza,
  // ECL, FA Cup) and a combined one (Div 2 A+B, Div 3 conferences) identically --
  // and, for the "entire field" option, every section at once.
  function makeMultiFromTips(divs, stake){
    if(rejectAdminParticipation())return;
    if(!state.user || !state.tippingData) return; // defensive -- shouldn't be reachable via the UI (the button only renders once tips are confirmed, which itself requires login), but don't crash or silently proceed if it somehow is
    const round = state.tippingRound;
    stake = stake || 10;
    let added = 0, skipped = 0;
    for(const div of divs){
      const fixtures = getTippableFixtures(div, round);
      for(let i=0;i<fixtures.length;i++){
        const pick = state.tippingData.picks[div+'|'+i];
        if(!pick) continue;
        const [teamA, teamB] = fixtures[i];
        if(teamB.startsWith('MR MEDIAN ')){ skipped++; continue; } // tipping-only mechanic, not a real fixture -- never becomes a real bet
        const side = sameTeam(pick.team, teamA) ? 'a' : 'b';
        const id = 'H2H|res-'+side+'|R'+round+'|'+teamA+'|'+teamB;
        if(state.slip.some(s=>s.id===id)){ skipped++; continue; }
        const conflict = findConflict(id);
        if(conflict){ skipped++; continue; } // e.g. the self-interest guard, if a punter tipped their own team's opponent
        state.slip.push({ id, label: pick.team, odds: pick.odds, singleStake: stake });
        added++;
      }
    }
    render();
    alert(added + ' pick' + (added!==1?'s':'') + ' added to your bet slip at a ' + stake + '-clam stake' + (skipped ? ` (${skipped} skipped -- already in your slip or not currently allowed)` : '') + '. Adjust the stake and place it like any other bet, or clear it if you were just curious.');
  }

  // Computed fresh each time the leaderboard is viewed rather than kept as
  // a running total on the user record -- tip resolution is purely
  // mechanical (compare a tip to the actual result, no judgement calls the
  // way a void or a disputed bet might need), so there's no real benefit
  // to a separate "resolve" step an admin could forget to run.
  //
  // div: a specific division name, or 'ALL' to combine every competition.
  // mode: 'WEEKLY' scores only the exact round given; 'OVERALL' accumulates
  // every round from 1 through the round given.
  // Once a round locks, every tipster's picks for it become visible --
  // fetched fresh each time (same reasoning as the leaderboard: nothing
  // to resolve, just read what's already stored). divs scopes this to the
  // currently-viewed section so the table stays a manageable width.
  async function loadAllTipstersForRound(round, divs, sectionKey){
    const usernames = await getIndex('bilbbet2_users_index');
    const allUsers = (await Promise.all(usernames.map(getUser))).filter(Boolean);
    const users = allUsers.filter(u => !u.isAdmin);
    const rows = [];
    for(const u of users){
      const data = await sget(tipStorageKey(u.username, round));
      if(!data || !data.picks) continue;
      const picks = Object.keys(data.picks)
        .filter(k => divs.includes(k.split('|')[0]))
        .sort((a,b) => {
          const [divA, idxA] = a.split('|'), [divB, idxB] = b.split('|');
          return divA === divB ? (idxA - idxB) : divA.localeCompare(divB);
        })
        .map(k => data.picks[k]);
      if(picks.length) rows.push({ username: u.username, picks });
    }
    state.tippingAllPicks = { round, sectionKey, rows };
    render();
  }

  function renderAllTipstersTable(round, section){
    if(!state.tippingAllPicks || state.tippingAllPicks.round !== round || state.tippingAllPicks.sectionKey !== section.key){
      loadAllTipstersForRound(round, section.divs, section.key); // async -- fires off the fetch, current render shows a brief loading state
      return `<div class="bb-card" style="margin-top:1rem;"><p style="color:#9a9a9a;">Loading everyone's tips&hellip;</p></div>`;
    }
    const rows = state.tippingAllPicks.rows;
    if(!rows.length){
      return `<div class="bb-card" style="margin-top:1rem;"><p style="color:#9a9a9a;">Nobody tipped ${esc(section.label)} this round.</p></div>`;
    }
    return `<div class="bb-card" style="margin-top:1rem;">
        <strong style="font-size:clamp(18px, calc(18px + 0.4vw), 21px);">Everyone's tips \u2014 ${esc(section.label)}</strong>
        <div style="margin-top:8px;">
          ${rows.map(r => `<div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid #333333;flex-wrap:wrap;">
              <span style="font-size:clamp(17px, calc(17px + 0.4vw), 20px);width:110px;flex-shrink:0;">${esc(r.username)}</span>
              <span style="display:flex;gap:6px;flex-wrap:wrap;">${r.picks.map(p => `<span title="${esc(p.team)}">${teamLogo(p.team,22)}</span>`).join('')}</span>
            </div>`).join('')}
        </div>
      </div>`;
  }

  // Only scores a slot once it's FULLY resolved (the admin has recorded
  // every one of that slot's expected results) -- a partially-recorded
  // relegation/promotion slot would otherwise unfairly mark a punter's
  // still-undetermined picks as wrong just because they haven't been
  // confirmed yet, rather than genuinely known to be incorrect.
  // Pure computation, no side effects -- shared by the UI leaderboard and
  // the reward functions below, same reasoning as computeTippingTotals.
  async function computePreseasonTotals(){
    if(state.preseasonResults === null){ state.preseasonResults = (await sget(PRESEASON_RESULTS_KEY)) || {}; }
    const usernames = await getIndex('bilbbet2_users_index');
    const allUsers = (await Promise.all(usernames.map(getUser))).filter(Boolean);
    const users = allUsers.filter(u => !u.isAdmin);
    const totals = {};
    for(const u of users){ totals[u.username] = { correct:0, total:0, oddsPoints:0, submitted:0 }; }
    for(const u of users){
      const data = await sget(preseasonStorageKey(u.username));
      if(!data || !data.picks) continue;
      for(const slot of PRESEASON_SLOTS){
        const userPicks = data.picks[slot.key] || [];
        if(!userPicks.length) continue;
        // Counted the moment a pick is submitted -- shows who's actually
        // joined the competition before anything can possibly resolve
        // (pre-season slots like "wins the division" only resolve once
        // the season's basically over), separate from the graded stats
        // below, which still only count once the real outcome is known.
        totals[u.username].submitted += userPicks.length;
        const actual = state.preseasonResults[slot.key];
        if(!actual || actual.length < slot.count) continue; // not fully resolved yet
        for(const pick of userPicks){
          totals[u.username].total++;
          if(actual.some(team => sameTeam(team, pick.team))){
            totals[u.username].correct++;
            totals[u.username].oddsPoints += pick.odds;
          }
        }
      }
    }
    return totals;
  }

  const PRESEASON_PICK_REWARD_AMOUNT = 50;
  const PRESEASON_LEADERBOARD_REWARD_AMOUNT = 1000;

  // The overall pre-season prizes only mean anything once every single
  // slot is known -- a partial pre-season leaderboard could still swing
  // wildly once, say, the FA Cup or ECL winner is finally decided months
  // later. Same reasoning as gating weekly/seasonal tipping rewards on
  // full resolution.
  function arePreseasonResultsFullyResolved(){
    if(!state.preseasonResults) return false;
    return PRESEASON_SLOTS.every(slot => {
      const actual = state.preseasonResults[slot.key];
      return actual && actual.length >= slot.count;
    });
  }

  async function computePreseasonLeaderboard(){
    const totals = await computePreseasonTotals();
    state.preseasonLeaderboard = Object.entries(totals)
      .map(([username,t]) => ({ username, ...t }))
      .filter(t => t.submitted > 0); // shows participation immediately -- t.total
                                       // only becomes nonzero once a slot actually
                                       // resolves, which pre-season it never does
    render();
  }
  function renderPreseasonLeaderboard(){
    if(state.preseasonLeaderboard === null){
      computePreseasonLeaderboard(); // async -- fires off the computation, current render shows a loading state
      return '<p style="color:var(--bb-text-muted);">Crunching the pre-season leaderboard&hellip;</p>';
    }
    if(!state.preseasonLeaderboard.length){
      return '<p style="color:var(--bb-text-muted);">No pre-season picks submitted yet \u2014 be the first to join.</p>';
    }
    return renderSortableLeaderboardTable(
      state.preseasonLeaderboard, state.preseasonLeaderboardSortBy, state.preseasonLeaderboardSortDir,
      state.user && !state.user.isAdmin ? state.user.username : null,
      'Pre-season',
      helpTip('oddspoints', 'Each correct pick scores what a 1-clam bet on that pick would have paid, based on its odds at the time. Rows show up here as soon as picks are submitted \u2014 odds/correct/% stay blank until a slot actually resolves, which for most pre-season picks is well into the season.')
    );
  }

  // Pure computation, no side effects -- shared by the UI leaderboard and
  // the weekly-reward check below, so both always agree on exactly the
  // same numbers rather than risk two scoring implementations drifting
  // apart over time.
  async function computeTippingTotals(div, fromRound, throughRound){
    const usernames = await getIndex('bilbbet2_users_index');
    const allUsers = (await Promise.all(usernames.map(getUser))).filter(Boolean);
    const users = allUsers.filter(u => !u.isAdmin);
    const totals = {}; // username -> {correct, total, oddsPoints}
    for(const u of users){ totals[u.username] = { correct:0, total:0, oddsPoints:0 }; }
    for(const u of users){
      for(let r=fromRound; r<=throughRound; r++){
        const data = await sget(tipStorageKey(u.username, r));
        if(!data || !data.picks) continue;
        for(const key in data.picks){
          const [pickDiv, idxStr] = key.split('|');
          const divList = div === 'ALL' ? null : (Array.isArray(div) ? div : [div]);
          if(divList && !divList.includes(pickDiv)) continue;
          const idx = parseInt(idxStr, 10);
          // getTippableFixtures, not a direct H2H_SCHEDULE lookup -- the
          // latter only covers league divisions, silently never matching
          // ECL/FA Cup picks at all (they're stored separately in
          // state.cupFixtures), which meant cup tips were never scored
          // here despite being fully valid, confirmed tips.
          const fixtures = getTippableFixtures(pickDiv, r);
          if(!fixtures[idx]) continue;
          const [teamA, teamB] = fixtures[idx];
          const scoreA = fixtureScore(teamA, teamB, r);
          const scoreB = fixtureScore(teamB, teamA, r);
          if(scoreA == null || scoreB == null) continue; // result not in yet
          const pick = data.picks[key];
          totals[u.username].total++;
          if(scoreA === scoreB){
            // Draw -- neither side was wrong, so half credit either way:
            // half the pick's own odds as points, and half a correct tip
            // toward the tally, regardless of which side was picked.
            totals[u.username].correct += 0.5;
            totals[u.username].oddsPoints += pick.odds / 2;
          } else {
            const actualWinner = scoreA > scoreB ? teamA : teamB;
            if(sameTeam(pick.team, actualWinner)){
              totals[u.username].correct++;
              totals[u.username].oddsPoints += pick.odds;
            }
          }
        }
      }
    }
    return totals;
  }
  // Whether each punter has already submitted picks for the NEXT round
  // (state.currentRound -- the round currently open for tipping, one
  // ahead of whatever round the leaderboard itself is showing results
  // for) -- scoped to just this section's divisions, since submitting
  // Div 2 picks doesn't mean anything about whether someone's engaged
  // with Div 3 this week. Weekly-only by design -- pre-season picks are
  // a single, one-time submission with no "upcoming round" concept.
  async function computeUpcomingSubmissionStatus(div){
    const usernames = await getIndex('bilbbet2_users_index');
    const allUsers = (await Promise.all(usernames.map(getUser))).filter(Boolean);
    const users = allUsers.filter(u => !u.isAdmin);
    const upcomingRound = state.currentRound;
    const divList = div === 'ALL' ? null : (Array.isArray(div) ? div : [div]);
    const status = {};
    for(const u of users){
      const data = await sget(tipStorageKey(u.username, upcomingRound));
      const picks = (data && data.picks) || {};
      status[u.username] = Object.keys(picks).some(key => {
        const [pickDiv] = key.split('|');
        return !divList || divList.includes(pickDiv);
      });
    }
    return status;
  }

  async function computeTippingLeaderboard(div, mode, throughRound){
    const fromRound = mode === 'WEEKLY' ? throughRound : 1;
    const [totals, upcoming] = await Promise.all([
      computeTippingTotals(div, fromRound, throughRound),
      computeUpcomingSubmissionStatus(div),
    ]);
    state.tippingLeaderboard = Object.entries(totals)
      .map(([username, t]) => ({ username, ...t, submittedUpcoming: !!upcoming[username] }))
      .filter(t => t.total > 0);
    render();
  }

  async function attachHandlers(){
    const $ = sel => document.querySelector(sel);
    // The slip is position:fixed at the bottom, so its height is entirely
    // outside normal document flow -- without this, a tall slip (many
    // selections, singles mode, the boost-toggle row all showing at once)
    // silently overlaps the end of the page underneath it, both visually
    // and for click purposes, since a fixed element still intercepts
    // clicks to whatever's beneath it regardless of how it looks. The
    // selections list itself already caps its own height with internal
    // scrolling, so this only needs to measure the slip's total rendered
    // height once per render, not guard against unbounded growth.
    const pageContent = document.getElementById('bb-page-content');
    const slipEl = document.querySelector('.bb-slip');
    if(pageContent){
      pageContent.style.paddingBottom = slipEl ? (slipEl.offsetHeight + 16) + 'px' : '';
    }
    // Generic wiring for every teamSearchInput instance on the current
    // page -- filtering happens via direct style.display toggling on the
    // option elements, not a re-render, so typing never loses focus or
    // cursor position mid-keystroke.
    document.querySelectorAll('[data-team-dropdown]').forEach(input => {
      const dropdown = document.getElementById(input.dataset.teamDropdown);
      if(!dropdown) return;
      const options = dropdown.querySelectorAll('[data-team-option]');
      const filterOptions = () => {
        const q = input.value.trim().toLowerCase();
        options.forEach(opt => {
          opt.style.display = (!q || opt.dataset.teamOption.toLowerCase().includes(q)) ? 'block' : 'none';
        });
      };
      input.addEventListener('focus', () => { filterOptions(); dropdown.style.display = 'block'; });
      input.addEventListener('input', () => { filterOptions(); dropdown.style.display = 'block'; });
      options.forEach(opt => {
        // mousedown, not click -- on mobile Safari specifically, tapping a
        // non-input element while a different input still has focus can
        // fire a blur/keyboard-dismiss on that input BEFORE the click ever
        // registers on the actual target, silently eating the first tap
        // entirely (the second tap then works normally, since focus has
        // already moved off). mousedown fires earlier in that sequence,
        // before the blur-driven swallow happens, so it isn't affected.
        opt.onmousedown = e => {
          e.preventDefault(); // also stops the input's blur from stealing this interaction
          input.value = opt.dataset.teamOption;
          dropdown.style.display = 'none';
          input.dispatchEvent(new Event('change', { bubbles: true })); // reuses each call site's own existing onchange handler unmodified
        };
      });
    });
    // Bound once ever, not on every render -- document/window persist
    // across renders (only the inner DOM gets replaced), so a fresh
    // listener each time would silently accumulate duplicates.
    if(!window.__teamDropdownOutsideClickBound){
      window.__teamDropdownOutsideClickBound = true;
      document.addEventListener('click', (e) => {
        document.querySelectorAll('.bb-team-dropdown').forEach(dd => {
          const ownerInput = document.getElementById(dd.id.replace(/-dropdown$/, ''));
          if(e.target !== ownerInput && !dd.contains(e.target)) dd.style.display = 'none';
        });
      });
    }
    document.querySelectorAll('[data-helptip]').forEach(el => el.onclick = e => {
      e.stopPropagation();
      state.openHelpTip = state.openHelpTip === el.dataset.helptip ? null : el.dataset.helptip;
      render();
    });
    if(!window.__helpTipOutsideClickBound){
      window.__helpTipOutsideClickBound = true;
      document.addEventListener('click', (e) => {
        const onToggle = e.target.dataset && e.target.dataset.helptip;
        const onPanel = e.target.closest && e.target.closest('[data-helptip-panel]');
        if(state.openHelpTip && !onToggle && !onPanel){
          state.openHelpTip = null;
          render();
        }
      });
    }
    const fUser = $('#f-user');
    if(fUser){
      fUser.oninput = e => { state.username = e.target.value; state.adminLoginMode = false; };
      fUser.onchange = e => { state.username = matchTeamName(e.target.value); state.adminLoginMode = false; render(); };
    }
    const fUserCustom = $('#f-user-custom');
    if(fUserCustom){
      // Deliberately no team-matching here -- this input exists specifically
      // for someone whose name ISN'T a real Eliza Cup team, so snapping it
      // to one would defeat the point.
      fUserCustom.oninput = e => { state.username = e.target.value; };
    }
    const toggleCustomName = $('#toggle-custom-name');
    if(toggleCustomName) toggleCustomName.onclick = () => { state.customNameMode = !state.customNameMode; state.username = ''; state.error=''; render(); };
    const recoveryToggle = $('#pin-recovery-toggle');
    if(recoveryToggle) recoveryToggle.onclick = () => {
      state.pinRecovery = !state.pinRecovery;
      state.registeringMode = false;
      state.pin = '';
      state.error = '';
      state.info = '';
      render();
    };
    const fPin = $('#f-pin'); if(fPin) fPin.oninput = e => { state.pin = e.target.value; };
    const loginForm = $('#login-form'); if(loginForm) loginForm.onsubmit = e => { e.preventDefault(); doLogin(); };
    const registerBtn = $('#register-submit');
    if(registerBtn) registerBtn.onclick = () => { state.pinRecovery = false; state.registeringMode = true; state.error=''; render(); };
    const backFromRegisterBtn = $('#back-from-register');
    if(backFromRegisterBtn) backFromRegisterBtn.onclick = () => { state.registeringMode = false; state.customNameMode = false; state.tosAgreed = false; state.tipReminderOptIn = true; state.error=''; render(); };
    const confirmRegisterBtn = $('#confirm-register-submit');
    if(confirmRegisterBtn) confirmRegisterBtn.onclick = doRegister;
    const openTosRegisterLink = $('#open-tos-register');
    if(openTosRegisterLink) openTosRegisterLink.onclick = () => { state.tosModalOpen = true; state.tosMode = 'register'; render(); };
    const openTosFooterLink = $('#open-tos-footer');
    if(openTosFooterLink) openTosFooterLink.onclick = () => { state.tosModalOpen = true; state.tosMode = 'view'; render(); };
    const closeTosBtn = $('#close-tos-modal');
    if(closeTosBtn) closeTosBtn.onclick = () => { state.tosModalOpen = false; render(); };
    const openReadMeLink = $('#open-readme-footer');
    if(openReadMeLink) openReadMeLink.onclick = () => { state.readMeModalOpen = true; render(); };
    const closeReadMeBtn = $('#close-readme-modal');
    if(closeReadMeBtn) closeReadMeBtn.onclick = () => { state.readMeModalOpen = false; render(); };

    const openInstallAppLink = $('#open-install-app-footer');
    if(openInstallAppLink) openInstallAppLink.onclick = () => { state.installAppModalOpen = true; render(); };
    const closeInstallAppBtn = $('#close-install-app-modal');
    if(closeInstallAppBtn) closeInstallAppBtn.onclick = () => { state.installAppModalOpen = false; render(); };
    const installAppAndroidBtn = $('#install-app-android-btn');
    if(installAppAndroidBtn) installAppAndroidBtn.onclick = async () => {
      if(!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      state.installAppModalOpen = false;
      render();
    };

    const openTutorialBtn = $('#open-tutorial-btn');
    if(openTutorialBtn) openTutorialBtn.onclick = () => { state.tutorialStep = 0; state.info=''; state.tutorialModalOpen = true; render(); };
    const openContactUsBtn = $('#open-contact-us-btn');
    if(openContactUsBtn) openContactUsBtn.onclick = () => { state.feedbackCategory = ''; state.feedbackOtherText = ''; state.feedbackSubmitted = false; state.contactUsModalOpen = true; render(); };
    const closeContactUsX = $('#close-contact-us-modal-x');
    if(closeContactUsX) closeContactUsX.onclick = () => { state.contactUsModalOpen = false; render(); };
    const closeContactUsModal = $('#close-contact-us-modal');
    if(closeContactUsModal) closeContactUsModal.onclick = () => { state.contactUsModalOpen = false; render(); };
    const feedbackSelect = $('#feedback-category-select');
    if(feedbackSelect) feedbackSelect.onchange = e => { state.feedbackCategory = e.target.value; render(); };
    const feedbackOtherText = $('#feedback-other-text');
    if(feedbackOtherText) feedbackOtherText.oninput = e => { state.feedbackOtherText = e.target.value; };
    const submitFeedbackBtn = $('#submit-feedback-btn');
    if(submitFeedbackBtn) submitFeedbackBtn.onclick = async () => {
      const isOther = state.feedbackCategory === 'OTHER';
      if(!state.feedbackCategory){ alert('Choose a complaint first.'); return; }
      if(isOther && !state.feedbackOtherText.trim()){ alert('Go on, tell us something.'); return; }
      const category = isOther ? 'Other' : state.feedbackCategory;
      const comment = isOther ? state.feedbackOtherText.trim() : null;
      await submitFeedback(state.user ? state.user.username : null, category, comment);
      state.feedbackSubmitted = true;
      render();
    };
    document.querySelectorAll('[data-delete-feedback]').forEach(el => el.onclick = () => deleteFeedback(el.dataset.deleteFeedback));
    const closeTutorialX = $('#close-tutorial-modal-x');
    if(closeTutorialX) closeTutorialX.onclick = () => { state.tutorialModalOpen = false; state.info=''; render(); };
    const tutorialDone = $('#tutorial-done');
    if(tutorialDone) tutorialDone.onclick = () => { state.tutorialModalOpen = false; state.info=''; render(); };
    const tutorialNext = $('#tutorial-next');
    if(tutorialNext) tutorialNext.onclick = () => { state.tutorialStep++; render(); };
    const tutorialBack = $('#tutorial-back');
    if(tutorialBack) tutorialBack.onclick = () => { state.tutorialStep--; render(); };

    const closeWelcomeBtn = $('#close-welcome-modal');
    if(closeWelcomeBtn) closeWelcomeBtn.onclick = () => { state.welcomeModalOpen = false; render(); };

    const closeFormX = $('#close-form-modal-x');
    if(closeFormX) closeFormX.onclick = () => { state.formModalOpen = false; state.formModalTeam = null; render(); };
    document.querySelectorAll('[data-show-form]').forEach(el => el.onclick = (e) => {
      e.stopPropagation(); // team names sit inside clickable rows/buttons elsewhere -- this opens the form popup without also triggering whatever that row's own click does
      state.formModalTeam = el.dataset.showForm;
      state.formModalOpen = true;
      render();
    });
    const welcomeOpenTutorial = $('#welcome-open-tutorial');
    if(welcomeOpenTutorial) welcomeOpenTutorial.onclick = () => { state.welcomeModalOpen = false; state.tutorialStep = 0; state.tutorialModalOpen = true; render(); };
    const tosCheckbox = $('#tos-agree-checkbox');
    if(tosCheckbox) tosCheckbox.onchange = e => { state.tosAgreed = e.target.checked; render(); };
    const tosCheckboxInline = $('#tos-agree-checkbox-inline');
    if(tosCheckboxInline) tosCheckboxInline.onchange = e => { state.tosAgreed = e.target.checked; render(); };
    const tipReminderCheckbox = $('#tip-reminder-optin-checkbox');
    if(tipReminderCheckbox) tipReminderCheckbox.onchange = e => { state.tipReminderOptIn = e.target.checked; render(); };
    const tipReminderToggle = $('#tip-reminder-toggle');
    if(tipReminderToggle) tipReminderToggle.onchange = async e => {
      const enabled = e.target.checked;
      const myUsername = state.user.username; // captured once for consistency, even though this handler never overwrites state.user itself
      state.user.tipReminderEnabled = enabled; // optimistic, so the checkbox itself doesn't visually revert while saving
      state.tipReminderStatus = null; // force a fresh check under the new setting
      render();
      await withUserLock(myUsername, async () => {
        const fresh = await getUser(myUsername);
        if(!fresh) return;
        fresh.tipReminderEnabled = enabled;
        await saveUser(fresh);
      });
    };
    const toggleTxHistory = $('[data-toggle-tx-history]');
    if(toggleTxHistory) toggleTxHistory.onclick = () => { state.txHistoryExpanded = !state.txHistoryExpanded; render(); };
    const logoutBtn = $('#logout-btn');
    if(logoutBtn) logoutBtn.onclick = async () => { await secureSignOut(); state = {...state, screen:'main', user:null, username:'', pin:'', adminLoginMode:false, registeringMode:false, tosAgreed:false, error:'', info:'', loginModalOpen:false, slip:[], betMode:'multi', activeTab:'HOME', h2hMarket:null, h2hFixtureMarket:null, myBets:null, adminPunters:null, adminBets:null, novelty:null, statsData:null, tippingData:null, tippingPending:{}, tippingRound:null, tippingAllPicks:null, round1LegacyTips:false, tippingLeaderboard:null, tipReminderStatus:null, tippingRewardChecked:null, tippingRewardBanner:null, preseasonData:null, preseasonPending:{}, preseasonAllPicks:null, preseasonLeaderboard:null, homeTippingNudge:null, txHistory:null, trashTalkBanner:null}; render(); };
    const openLoginBtn = $('#open-login-btn'); if(openLoginBtn) openLoginBtn.onclick = () => { state.loginModalOpen = true; state.adminLoginMode=false; state.error=''; state.info=''; render(); };
    const openTeamSearchBtn = $('#open-team-search-btn'); if(openTeamSearchBtn) openTeamSearchBtn.onclick = () => { state.teamDirectoryOpen = true; state.viewingTeamProfile = null; render(); };
    const closeTeamSearchBtn = $('#close-team-search'); if(closeTeamSearchBtn) closeTeamSearchBtn.onclick = () => { state.teamSearchOpen = false; state.teamSearchQuery=''; render(); };
    document.querySelectorAll('[data-view-team-profile]').forEach(el => el.onclick = () => {
      state.viewingTeamProfile = el.dataset.viewTeamProfile;
      state.teamDirectoryOpen = false;
      state.teamProfileSubTab = 'OVERVIEW';
      state.teamProfileBilbbetData = null;
      render();
    });
    const closeTeamDirectoryBtn = $('#close-team-directory'); if(closeTeamDirectoryBtn) closeTeamDirectoryBtn.onclick = () => { state.teamDirectoryOpen = false; state.teamDirectoryQuery = ''; render(); };
    const teamDirectorySearch = $('#team-directory-search'); if(teamDirectorySearch) teamDirectorySearch.oninput = e => { state.teamDirectoryQuery = e.target.value; render(); };
    const teamProfileBackBtn = $('#team-profile-back'); if(teamProfileBackBtn) teamProfileBackBtn.onclick = () => { state.viewingTeamProfile = null; state.teamDirectoryOpen = true; render(); };
    document.querySelectorAll('[data-team-profile-subtab]').forEach(el => el.onclick = () => {
      state.teamProfileSubTab = el.dataset.teamProfileSubtab;
      render();
    });
    const teamProfileViewMarkets = $('#team-profile-view-markets');
    if(teamProfileViewMarkets) teamProfileViewMarkets.onclick = () => {
      const teamName = teamProfileViewMarkets.dataset.team;
      state.viewingTeamProfile = null;
      state.teamDirectoryOpen = false;
      state.teamSearchOpen = true;
      state.teamSearchQuery = teamName;
      render();
    };
    const headerTeamSearch = $('#header-team-search');
    if(headerTeamSearch){
      headerTeamSearch.oninput = e => { state.teamSearchQuery = e.target.value; };
      headerTeamSearch.onchange = e => { state.teamSearchQuery = e.target.value; render(); };
    }
    const closeLoginBtn = $('#close-login-modal'); if(closeLoginBtn) closeLoginBtn.onclick = () => { state.pinRecovery = false; state.pin = ''; state.loginModalOpen = false; state.adminLoginMode=false; state.registeringMode=false; state.customNameMode=false; state.tosAgreed=false; state.error=''; state.info=''; render(); };
    const dismissTrashTalk = $('#dismiss-trash-talk'); if(dismissTrashTalk) dismissTrashTalk.onclick = () => { state.trashTalkBanner = null; render(); };
    const useAdminBtn = $('#use-admin-login'); if(useAdminBtn) useAdminBtn.onclick = () => { state.adminLoginMode = true; render(); };
    const retryStats=document.getElementById('retry-stats');if(retryStats)retryStats.onclick=()=>loadStats();
    const retryProfileBets=document.getElementById('retry-profile-bets');if(retryProfileBets)retryProfileBets.onclick=()=>loadTeamProfileBilbbetHistory(state.viewingTeamProfile);
    const ledgerFilters=document.getElementById('public-bets-filters');
    if(ledgerFilters)ledgerFilters.onsubmit=e=>{
      e.preventDefault();const values=new FormData(ledgerFilters);
      state.publicBetsFilters=Object.fromEntries(['punter','status','type','round','sort'].map(key=>[key,String(values.get(key)||'').trim()]));state.publicBetsPage=1;render();
    };
    const refreshLedger=document.getElementById('refresh-public-bets');if(refreshLedger)refreshLedger.onclick=()=>loadPublicBetLedger();
    document.querySelectorAll('[data-public-bets-page]').forEach(el=>el.onclick=()=>{state.publicBetsPage=Number(el.dataset.publicBetsPage);render();});
    document.querySelectorAll('[data-tab]').forEach(el => el.onclick = () => {
      state.activeTab = el.dataset.tab;
      state.mobileNavOpen = false; // picking a tab (desktop or mobile) always closes the mobile dropdown
      state.cupFixtureMarket = null;
      state.playoffFixtureMarket = null;
      if(state.activeTab === 'BETTING LEDGER'){render();loadPublicBetLedger();return;}
      if(state.activeTab === 'FUTURES'){
        if(state.futuresSubTab === 'RODDY') state.futureMarketTab = Object.keys(FUTURES.roddy_labels)[0];
        else if(state.futuresSubTab === 'FA CUP') state.futureMarketTab = defaultCupFuturesMarket();
        else if(state.futuresSubTab === 'ECL') state.futureMarketTab = Object.keys(FUTURES.ecl_labels)[0];
        else state.futureMarketTab = Object.keys(FUTURES.market_labels)[0];
      }
      if(state.activeTab === 'MY BETS'){ if(!state.user){ render(); return; } state.myBets = null; render(); loadMyBets(); return; }
      if(state.activeTab === 'ADMIN'){ state.adminPunters = null; state.adminBets = null; render(); loadAdminData(); return; }
      if(state.activeTab === 'SPECIALS'){ state.novelty = null; state.suggestions = null; render(); loadNovelty(); loadSuggestions(); return; }
      if(state.activeTab === 'STATS'){ state.statsData = null; render(); loadStats(); return; }
      render();
    });
    document.querySelectorAll('[data-futures-sort]').forEach(el=>el.onchange=()=>{state.futuresSort=el.value;render();});
    document.querySelectorAll('[data-futures-note]').forEach(el=>el.onclick=e=>{e.stopPropagation();alert(el.dataset.futuresNote);});
    document.querySelectorAll('[data-futures-price-view]').forEach(el => el.onclick = () => {
      state.futuresPriceView = el.dataset.futuresPriceView === 'implied' ? 'implied' : 'odds';
      try { localStorage.setItem('bilbbet_futures_price_view', state.futuresPriceView); } catch(e){}
      render();
    });
    document.querySelectorAll('[data-marketkey]').forEach(el => el.onclick = () => { state.futureMarketTab = el.dataset.marketkey; state.cupFixtureMarket = null; render(); });
    const mobileNavToggle = $('#mobile-nav-toggle');
    if(mobileNavToggle) mobileNavToggle.onclick = () => { state.mobileNavOpen = !state.mobileNavOpen; render(); };

    // Round-lock countdown: clear any previous tick first regardless of
    // whether the element exists on this render -- every render() call
    // rebuilds the DOM, so without this, navigating away from Home (or
    // just re-rendering while on it) would leak a duplicate interval that
    // keeps trying to update an element that no longer exists.
    if(roundCountdownIntervalId){ clearInterval(roundCountdownIntervalId); roundCountdownIntervalId = null; }
    const countdownEl = $('#round-countdown-value');
    if(countdownEl){
      roundCountdownIntervalId = setInterval(() => {
        const target = nextLockTimestamp();
        const el = $('#round-countdown-value'); // re-fetched each tick in case a render() happened between ticks
        if(!el || target === null){ clearInterval(roundCountdownIntervalId); roundCountdownIntervalId = null; return; }
        el.textContent = formatCountdown(target - Date.now());
      }, 1000);
    }
    const teamAEl = $('#team-a');
    if(teamAEl){
      teamAEl.oninput = e => { state.teamA = e.target.value; };
      teamAEl.onchange = e => { state.teamA = matchTeamName(e.target.value); state.h2hMarket=null; render(); };
    }
    const teamBEl = $('#team-b');
    if(teamBEl){
      teamBEl.oninput = e => { state.teamB = e.target.value; };
      teamBEl.onchange = e => { state.teamB = matchTeamName(e.target.value); state.h2hMarket=null; render(); };
    }
    const roundEl = $('#h2h-round'); if(roundEl) roundEl.onchange = e => { state.h2hRound=parseInt(e.target.value,10); state.h2hMarket=null; state.h2hFixtureMarket=null; render(); };
    const leadingAtRoundEl = $('#leadingat-round'); if(leadingAtRoundEl) leadingAtRoundEl.onchange = e => { state.leadingAtRound=parseInt(e.target.value,10); render(); };
    document.querySelectorAll('[data-specials-round-picker]').forEach(el => el.onchange = e => { state.specialsRound = parseInt(e.target.value,10); render(); });
    document.querySelectorAll('[data-toggle-extreme-list]').forEach(el => el.onclick = () => {
      const kind = el.dataset.toggleExtremeList;
      state.specialsExtremeExpanded = state.specialsExtremeExpanded === kind ? null : kind;
      render();
    });
    const winRoundEl = $('#special-win-round');
    if(winRoundEl){
      winRoundEl.oninput = e => { state.specialsSelection.win_round = e.target.value; };
      winRoundEl.onchange = e => { state.specialsSelection.win_round = matchTeamName(e.target.value); render(); };
    }
    const loseRoundEl = $('#special-lose-round');
    if(loseRoundEl){
      loseRoundEl.oninput = e => { state.specialsSelection.lose_round = e.target.value; };
      loseRoundEl.onchange = e => { state.specialsSelection.lose_round = matchTeamName(e.target.value); render(); };
    }
    const charityEl = $('#special-charity');
    if(charityEl){
      charityEl.oninput = e => { state.specialsSelection.charity = e.target.value; };
      charityEl.onchange = e => { state.specialsSelection.charity = matchTeamName(e.target.value); render(); };
    }
    const philanthropyEl = $('#special-philanthropy');
    if(philanthropyEl){
      philanthropyEl.oninput = e => { state.specialsSelection.philanthropy = e.target.value; };
      philanthropyEl.onchange = e => { state.specialsSelection.philanthropy = matchTeamName(e.target.value); render(); };
    }
    const getBtn = $('#get-market'); if(getBtn) getBtn.onclick = () => { state.h2hMarket = computeH2HMarket(state.teamA, state.teamB, state.h2hRound); render(); };
    document.querySelectorAll('[data-h2hsubtab]').forEach(el => el.onclick = () => { state.h2hSubTab = el.dataset.h2hsubtab; state.h2hFixtureMarket=null; state.cupFixtureMarket=null; render(); });
    document.querySelectorAll('[data-futuressubtab]').forEach(el => el.onclick = () => {
      state.futuresSubTab = el.dataset.futuressubtab;
      // Each sub-tab has its own market set (Roddy/FA Cup/ECL each have
      // their own labels, divisions share market_labels but even among
      // those promotion_pct/relegation_pct/bottom3_pct are division-
      // specific) -- reset to that set's first market rather than risk
      // landing on one that gets filtered out and silently shows nothing.
      if(state.futuresSubTab === 'RODDY') state.futureMarketTab = Object.keys(FUTURES.roddy_labels)[0];
      else if(state.futuresSubTab === 'FA CUP') state.futureMarketTab = defaultCupFuturesMarket();
      else if(state.futuresSubTab === 'ECL') state.futureMarketTab = Object.keys(FUTURES.ecl_labels)[0];
      else state.futureMarketTab = Object.keys(FUTURES.market_labels)[0];
      render();
    });
    const publishStreakPrices=document.getElementById('publish-streak-prices');
    if(publishStreakPrices)publishStreakPrices.onclick=async()=>{
      publishStreakPrices.disabled=true;publishStreakPrices.textContent='Publishing prices…';
      try{await syncTrustedPrices(true);state.info='Special prices published for Round '+state.currentRound+'.';}
      catch(e){state.error='Prices were not published: '+e.message;}
      render();
    };
    document.querySelectorAll('[data-open-streak]').forEach(el=>el.onclick=()=>openStreakSpecials(el.dataset.openStreak));
    document.querySelectorAll('[data-streak-kind]').forEach(el=>el.onclick=()=>{state.streakKind=el.dataset.streakKind==='LOSS'?'LOSS':'WIN';render();});
    document.querySelectorAll('[data-specialssubtab]').forEach(el => el.onclick = () => { state.specialsSubTab = el.dataset.specialssubtab; render(); });
    document.querySelectorAll('[data-fixture-expand]').forEach(el => el.onclick = () => {
      const [div, idx] = el.dataset.fixtureExpand.split('|');
      state.h2hFixtureMarket = getFixtureMarkets(div, state.h2hRound)[parseInt(idx,10)];
      render();
    });
    const backBtn = $('#back-to-fixtures'); if(backBtn) backBtn.onclick = () => { state.h2hFixtureMarket=null; render(); };
    document.querySelectorAll('[data-cup-round]').forEach(el=>el.onclick=()=>{
      const [compKey,tag]=el.dataset.cupRound.split('|');
      state.cupFixtureRounds ||= {};
      state.cupFixtureRounds[compKey]=Number(tag);
      state.cupFixtureMarket=null;
      state.cupFixtureMarketStage=null;
      render();
    });
    document.querySelectorAll('[data-cupfixture]').forEach(el=>el.onclick=()=>{
      const [compKey,index]=el.dataset.cupfixture.split('|');
      openCupFixture(compKey,Number(index));
    });

    document.querySelectorAll('[data-opening-guide]').forEach(el => el.onclick = () => {
      state.cupFixtureMarket = null;
      if(el.dataset.openingGuide === 'futures'){
        state.activeTab = 'FUTURES';
        state.futuresSubTab = 'ELIZA CUP (D1)';
        state.futureMarketTab = 'win_div_pct';
      } else {
        state.activeTab = 'H2H';
        state.h2hSubTab = 'ELIZA CUP (D1)';
        state.h2hRound = state.currentRound;
        state.h2hFixtureMarket = null;
      }
      render();
    });
    document.querySelectorAll('[data-cup-portal-all]').forEach(el=>el.onclick=()=>{
      state.activeTab='FUTURES';
      state.futuresSubTab='FA CUP';
      state.futureMarketTab='fixtures';
      state.cupFixtureRounds ||= {};
      state.cupFixtureRounds['FA CUP']=state.currentRound;
      state.cupFixtureMarket=null;
      state.cupFixtureMarketStage=null;
      render();
    });
    document.querySelectorAll('[data-cup-portal-fixture]').forEach(el=>el.onclick=()=>{
      const [tag,a,b]=el.dataset.cupPortalFixture.split('|');
      const round=Number(tag);
      const f=(state.cupFixtures['FA CUP'] || []).find(f=>
        Number(f.round)===round&&f.teamA===a&&f.teamB===b);
      if(!f)return;
      const key=a+'|'+b+'|R'+round;
      if(!openingHubCupMarkets[key])
        openingHubCupMarkets[key]=computeH2HMarket(a,b,round);
      state.activeTab='FUTURES';
      state.futuresSubTab='FA CUP';
      state.futureMarketTab='fixtures';
      state.cupFixtureRounds ||= {};
      state.cupFixtureRounds['FA CUP']=round;
      state.cupFixtureMarket=openingHubCupMarkets[key];
      state.cupFixtureMarketStage='Round '+round+' · '+
        (f.stage || getCupRoundInfo('FA CUP',round)?.stage || 'FA Cup');
      render();
    });
    document.querySelectorAll('[data-preseason-remove-saved]').forEach(el => el.onclick = () => {
      const parts = el.dataset.preseasonRemoveSaved.split('|');
      const index = Number(parts.pop());
      const slotKey = parts.join('|');
      const slot = PRESEASON_SLOTS.find(s => s.key === slotKey);
      if(!slot) return;
      const current = state.preseasonPending[slotKey] || [];
      const options = preseasonSlotOptions(slot);
      const unavailable = current.filter(p => !options.some(o => sameTeam(p.team,o.team)));
      const pick = unavailable[index];
      if(!pick) return;
      state.preseasonPending = {
        ...state.preseasonPending,
        [slotKey]: current.filter(p => p !== pick)
      };
      render();
    });
    const backCupBtn = $('#back-to-cup-fixtures'); if(backCupBtn) backCupBtn.onclick = () => { state.cupFixtureMarket = null; state.cupFixtureMarketStage = null; render(); };
    document.querySelectorAll('[data-playoffsubtab]').forEach(el => el.onclick = () => { state.playoffSubTab = el.dataset.playoffsubtab; state.playoffFixtureMarket = null; render(); });
    document.querySelectorAll('[data-adminsubtab]').forEach(el => el.onclick = () => { state.adminSubTab = el.dataset.adminsubtab; render(); });
    document.querySelectorAll('[data-playofffixture]').forEach(el => el.onclick = () => {
      const [div, idx] = el.dataset.playofffixture.split('|');
      const f = state.playoffFixtures[div][parseInt(idx,10)];
      state.playoffFixtureMarket = computeH2HMarket(f.teamA, f.teamB, state.currentRound);
      state.playoffFixtureMarketStage = f.stage || null;
      render();
    });
    const backPlayoffBtn = $('#back-to-playoff-fixtures'); if(backPlayoffBtn) backPlayoffBtn.onclick = () => { state.playoffFixtureMarket = null; state.playoffFixtureMarketStage = null; render(); };
    document.querySelectorAll('[data-cashout]').forEach(el => el.onclick = () => openCashout(el.dataset.cashout));
    document.querySelectorAll('[data-pick]').forEach(el => el.onclick = () => {
      if(!state.user){
        alert('You must log in first to place a bet.');
        state.loginModalOpen = true;
        render();
        return;
      }
      if(rejectAdminParticipation())return;
      const id = el.dataset.pick;
      const existing = state.slip.findIndex(s=>s.id===id);
      if(existing>=0){ state.slip.splice(existing,1); render(); return; }
      if(isPickBlocked(id)){
        alert(state.closeScope === 'all'
          ? 'Betting is currently closed while Round '+state.currentRound+' is being resolved.'
          : 'Betting for Round '+state.currentRound+' is currently closed.');
        return;
      }
      if(isFeaturedPick(id) && state.user.featuredPickUsedRound === state.currentRound){
        alert("You've already used this round's featured pick in another bet \u2014 only one featured (boosted) pick per round.");
        return;
      }
      const conflict = findConflict(id);
      if(conflict){ alert("Can't add that selection \u2014 " + conflict.msg + "."); return; }
      state.slip.push({id, label: el.dataset.label || el.dataset.team, odds: parseFloat(el.dataset.odds), singleStake: state.stake});
      render();
    });
    document.querySelectorAll('[data-betmode]').forEach(el => el.onclick = () => { state.betMode = el.dataset.betmode; render(); });
    const useBoostCheckbox = $('#use-boost-checkbox'); if(useBoostCheckbox) useBoostCheckbox.onchange = e => { state.useBoost = e.target.checked; render(); };
    document.querySelectorAll('[data-pause-category]').forEach(el => {
      el.onclick = e => { e.stopPropagation(); };
      el.onchange = e => { e.stopPropagation(); toggleCategoryPause(el.dataset.pauseCategory); };
    });
    document.querySelectorAll('[data-single-stake]').forEach(el => el.oninput = e => {
      const item = state.slip.find(s=>s.id===el.dataset.singleStake);
      if(item) item.singleStake = Math.max(0.01, parseFloat(e.target.value)||0.01);
      // Targeted DOM update instead of a full render(): this is a text
      // input mid-keystroke, and re-rendering the whole page would rebuild
      // the input and drop focus/cursor position. Only the two derived
      // numbers actually need to change here.
      const rowPotential = $(`[data-single-potential="${el.dataset.singleStake}"]`);
      if(item && rowPotential) rowPotential.textContent = '\u2192' + fmt(round2((item.singleStake||0) * item.odds));
      const totalLine = $('#singles-total-line');
      if(totalLine){
        const totalStake = state.slip.reduce((s,x)=>s+(x.singleStake||0),0);
        const totalPotential = state.slip.reduce((s,x)=>s+round2((x.singleStake||0)*x.odds),0);
        totalLine.textContent = `Total stake ${fmt(totalStake)} \u2192 potential ${fmt(totalPotential)}`;
      }
    });
    const clearBtn = $('#clear-slip'); if(clearBtn) clearBtn.onclick = () => { state.slip=[]; render(); };
    const impliedToggle = $('#toggle-implied-chance'); if(impliedToggle) impliedToggle.onchange = e => { state.showImpliedChance = e.target.checked; render(); };

    document.querySelectorAll('[data-tippingtab]').forEach(el => el.onclick = () => {
      state.tippingSubTab = el.dataset.tippingtab;
      if(state.tippingSubTab === 'LEADERBOARD') state.tippingLeaderboard = null; // force a fresh computation each visit
      render();
    });
    document.querySelectorAll('[data-tipping-section]').forEach(el => el.onclick = () => {
      state.tippingSection = el.dataset.tippingSection;
      render();
    });
    const tippingViewRoundEl = $('#tipping-view-round');
    if(tippingViewRoundEl) tippingViewRoundEl.onchange = e => {
      state.tippingViewRound = e.target.value ? parseInt(e.target.value, 10) : null;
      state.tippingData = null; // force a reload for the newly-viewed round
      state.tippingAllPicks = null; // same -- the all-tipsters cache is round-scoped
      render();
    };
    document.querySelectorAll('[data-tip-radio]').forEach(el => el.onchange = () => {
      if(!state.user){
        alert('You must log in first to submit a tip.');
        state.loginModalOpen = true;
        render(); // snaps the radio back to its real (unchecked) state -- the browser already visually toggled it before onchange fired
        return;
      }
      const [div, idxStr, side, team, oddsStr] = el.dataset.tipRadio.split('|');
      setPendingTip(div, parseInt(idxStr, 10), team, parseFloat(oddsStr));
    });
    document.querySelectorAll('[data-mrmedian-check]').forEach(el => el.onchange = () => {
      if(!state.user){
        alert('You must log in first to submit a tip.');
        state.loginModalOpen = true;
        render(); // snaps the checkbox back to its real (unchecked) state -- the browser already visually toggled it before onchange fired
        return;
      }
      const [div, idxStr, team, oddsStr] = el.dataset.mrmedianCheck.split('|');
      toggleMrMedianPick(div, parseInt(idxStr, 10), team, parseFloat(oddsStr));
    });
    const confirmTipsBtn = $('#confirm-tips-btn'); if(confirmTipsBtn) confirmTipsBtn.onclick = confirmTips;
    document.querySelectorAll('[data-preseason-pick]').forEach(el => el.onclick = () => {
      if(!state.user){
        alert('You must log in first to submit a tip.');
        state.loginModalOpen = true;
        render();
        return;
      }
      const parts = el.dataset.preseasonPick.split('|');
      const [team, oddsStr, countStr] = parts.slice(-3);
      const slotKey = parts.slice(0, -3).join('|'); // slot.key itself already contains a "|" (e.g. "winner|ELIZA CUP (D1)"), so it can't be split on the same delimiter naively
      togglePreseasonPick(slotKey, team, parseFloat(oddsStr), parseInt(countStr, 10));
    });
    const confirmPreseasonBtn = $('#confirm-preseason-btn'); if(confirmPreseasonBtn) confirmPreseasonBtn.onclick = confirmPreseasonPicks;
    document.querySelectorAll('[data-final-result]').forEach(el => el.onclick = () => {
      const parts = el.dataset.finalResult.split('|');
      const [team, countStr] = parts.slice(-2);
      const slotKey = parts.slice(0, -2).join('|'); // slot.key itself contains a "|" (e.g. "winner|ELIZA CUP (D1)")
      toggleFinalResult(slotKey, team, parseInt(countStr, 10));
    });
    const dismissRewardBtn = $('#dismiss-reward-banner'); if(dismissRewardBtn) dismissRewardBtn.onclick = () => { state.tippingRewardBanner = null; render(); };
    document.querySelectorAll('[data-make-multi]').forEach(el => el.onclick = () => {
      const key = el.dataset.makeMulti;
      const divs = key === 'ALL' ? TIPPING_SECTIONS.flatMap(s => s.divs) : (TIPPING_SECTIONS.find(s => s.key === key) || {divs:[]}).divs;
      makeMultiFromTips(divs, parseInt(el.dataset.multiStake, 10) || 10);
    });
    document.querySelectorAll('[data-leaderboard-section]').forEach(el => el.onclick = () => {
      state.tippingLeaderboardSection = el.dataset.leaderboardSection;
      state.tippingLeaderboard = null;
      render();
    });
    // The leaderboard's only sort control now -- it used to stand in just
    // for mobile alongside tap-to-sort table headers, but the whole table
    // was replaced with a ranked-list layout at every screen size, so this
    // dropdown is the single, universal way to change sort order now.
    document.querySelectorAll('[data-lb-mobile-sort-select]').forEach(el => el.onchange = () => {
      const [col, dir] = el.value.split('|');
      const isPreseason = state.leaderboardKind === 'PRESEASON';
      const sortByKey = isPreseason ? 'preseasonLeaderboardSortBy' : 'tippingLeaderboardSortBy';
      const sortDirKey = isPreseason ? 'preseasonLeaderboardSortDir' : 'tippingLeaderboardSortDir';
      state[sortByKey] = col;
      state[sortDirKey] = dir;
      render();
    });
    const tippingLbRound = $('#tipping-lb-round');
    if(tippingLbRound) tippingLbRound.onchange = e => { state.tippingLeaderboardRound = parseInt(e.target.value, 10); state.tippingLeaderboard = null; render(); };
    document.querySelectorAll('[data-tipping-lb-mode]').forEach(el => el.onclick = () => {
      state.tippingLeaderboardMode = el.dataset.tippingLbMode;
      state.tippingLeaderboard = null;
      render();
    });
    document.querySelectorAll('[data-leaderboard-kind]').forEach(el => el.onclick = () => {
      state.leaderboardKind = el.dataset.leaderboardKind;
      state.preseasonLeaderboard = null;
      render();
    });
    const copySlipBtn = $('#copy-slip'); if(copySlipBtn) copySlipBtn.onclick = copySlipToClipboard;
    document.querySelectorAll('[data-remove]').forEach(el => el.onclick = e => { e.stopPropagation(); state.slip = state.slip.filter(s=>s.id!==el.dataset.remove); render(); });
    const stakeInput = $('#stake-input'); if(stakeInput) stakeInput.oninput = e => {
      state.stake = Math.max(0.01, parseFloat(e.target.value)||0.01);
      // Same reasoning as the singles stake handler above -- update just
      // the potential-return figure directly rather than calling render(),
      // which would rebuild the input mid-keystroke and drop focus.
      // Combined odds itself doesn't depend on the stake, so it's left
      // alone; only the potential return (stake * combined odds) changes.
      const potentialEl = $('#potential-return-value');
      if(potentialEl){
        const combined = combinedOdds();
        const hasFeaturedInSlip = state.slip.some(s => isFeaturedPick(s.id));
        const boostEligible = state.user && !hasFeaturedInSlip && state.slip.length >= 3 && (!state.user.boostUsedRound || state.user.boostUsedRound !== state.currentRound);
        const displayedCombined = (boostEligible && state.useBoost) ? combined * BOOST_MULTIPLIER : combined;
        potentialEl.textContent = fmt(round2(state.stake * displayedCombined));
      }
    };
    const placeBtn = $('#place-bet'); if(placeBtn) placeBtn.onclick = placeBet;
    const placeSinglesBtn = $('#place-singles'); if(placeSinglesBtn) placeSinglesBtn.onclick = placeBetsAsSingles;
    document.querySelectorAll('[data-adjust-user]').forEach(el => el.onclick = () => {
      const username = el.dataset.adjustUser;
      const input = document.getElementById('adj-'+username);
      const delta = parseInt(input.value, 10);
      if(!delta){ alert('Enter a non-zero amount to add or subtract.'); return; }
      adjustPunterBalance(username, delta);
    });
    document.querySelectorAll('[data-regstatus]').forEach(el => el.onclick = () => {
      const [username, status] = el.dataset.regstatus.split('|');
      updateRegistrationStatus(username, status);
    });
    const approveAllBtn = $('#approve-all-btn'); if(approveAllBtn) approveAllBtn.onclick = approveAllPending;
    const abbreviationKeyBtn=$('#export-h2h-abbreviation-key');if(abbreviationKeyBtn)abbreviationKeyBtn.onclick=exportH2HAbbreviationKey;
    const customCsvBtn=$('#export-custom-h2h-csv');if(customCsvBtn)customCsvBtn.onclick=exportCustomH2HCsv;
    const cancelCsvBtn=$('#cancel-h2h-csv');if(cancelCsvBtn)cancelCsvBtn.onclick=()=>{if(state.h2hCsvJob)state.h2hCsvJob.cancelled=true;};
    const exportCsvBtn = $('#export-bets-csv'); if(exportCsvBtn) exportCsvBtn.onclick = exportBetsToCSV;
    const adminBetsFilterUser = $('#admin-bets-filter-user');
    if(adminBetsFilterUser) adminBetsFilterUser.oninput = e => { state.adminBetsFilterUser = e.target.value; render(); };
    const adminBetsFilterStatus = $('#admin-bets-filter-status');
    if(adminBetsFilterStatus) adminBetsFilterStatus.onchange = e => { state.adminBetsFilterStatus = e.target.value; render(); };
    const adminBetsFilterType = $('#admin-bets-filter-type');
    if(adminBetsFilterType) adminBetsFilterType.onchange = e => { state.adminBetsFilterType = e.target.value; render(); };
    const adminBetsFilterClear = $('#admin-bets-filter-clear');
    if(adminBetsFilterClear) adminBetsFilterClear.onclick = () => {
      state.adminBetsFilterUser = ''; state.adminBetsFilterStatus = 'ALL'; state.adminBetsFilterType = 'ALL';
      render();
    };
    document.querySelectorAll('[data-admin-bets-sort]').forEach(el => el.onclick = () => {
      const key = el.dataset.adminBetsSort;
      if(state.adminBetsSortBy === key){
        state.adminBetsSortDir = state.adminBetsSortDir === 'desc' ? 'asc' : 'desc'; // same column again -- flip direction
      } else {
        state.adminBetsSortBy = key;
        state.adminBetsSortDir = 'desc'; // a newly-selected column always starts high-to-low
      }
      render();
    });
    const surpriseMeBtn = $('#surprise-me-btn'); if(surpriseMeBtn) surpriseMeBtn.onclick = surpriseMe;
    document.querySelectorAll('[data-kick-user]').forEach(el => el.onclick = () => {
      const username = el.dataset.kickUser;
      if(!confirm('Kick '+username+'? They\'ll be blocked from logging in until reinstated.')) return;
      updateRegistrationStatus(username, 'KICKED');
    });
    document.querySelectorAll('[data-reset-registration]').forEach(el => el.onclick = () => resetRegistration(el.dataset.resetRegistration));
    document.querySelectorAll('[data-delete-account]').forEach(el => el.onclick = () => {
      const username = el.dataset.deleteAccount;
      const typed = prompt(`This permanently deletes "${username}" -- their account, every bet, every week's tips, and any pre-season picks. This cannot be undone.\n\nType the username exactly to confirm:`);
      if(typed !== username) return; // includes a plain Cancel, which returns null
      deletePunterAccount(username);
    });
    const reviewScope=$('#admin-bet-review-scope');
    if(reviewScope)reviewScope.onchange=()=>{state.adminBetReviewScope=reviewScope.value;render();};
    document.querySelectorAll('[data-setstatus]').forEach(el => el.onclick = async () => {
      const [betId, status] = el.dataset.setstatus.split('|');
      if(el.dataset.reviewConfirm && !confirm('Resolve bet '+betId+' as '+status+'? '+(status==='VOID'?'This refunds the stake.':status==='WON'?'This credits the accepted return.':'This records a losing bet.')))return;
      el.disabled=true;
      try{await setBetStatus(betId, status);}catch(error){console.error('Admin settlement failed:',error);}finally{el.disabled=false;}
    });
    document.querySelectorAll('[data-resolveleg]').forEach(el => el.onclick = async () => {
      const [betId, idx, result] = el.dataset.resolveleg.split('|');
      if(el.dataset.reviewConfirm && !confirm('Resolve leg '+(Number(idx)+1)+' of bet '+betId+' as '+result+'? The multi status and any return will be recalculated.'))return;
      el.disabled=true;
      try{await resolveSelectionResult(betId, parseInt(idx,10), result);}catch(error){console.error('Admin leg settlement failed:',error);}finally{el.disabled=false;}
    });
    const addNoveltyBtn = $('#add-novelty'); if(addNoveltyBtn) addNoveltyBtn.onclick = addNoveltyItem;
    const suggestionText = $('#suggestion-text'); if(suggestionText) suggestionText.oninput = e => { state.suggestionText = e.target.value; };
    const submitSuggestionBtn = $('#submit-suggestion-btn'); if(submitSuggestionBtn) submitSuggestionBtn.onclick = submitSuggestion;
    document.querySelectorAll('[data-approve-suggestion]').forEach(el => el.onclick = () => approveSuggestion(el.dataset.approveSuggestion));
    document.querySelectorAll('[data-reject-suggestion]').forEach(el => el.onclick = () => rejectSuggestion(el.dataset.rejectSuggestion));
    const saveRoundBtn = $('#save-current-round');
    if(saveRoundBtn) saveRoundBtn.onclick = () => {
      const sel = document.getElementById('admin-current-round');
      const newRound = parseInt(sel.value, 10);
      // Only the backward direction gets a confirmation -- moving forward
      // is the normal weekly action and shouldn't have friction added to
      // it, but moving backward re-opens betting on a round that may
      // already be settled and un-does every "this round is in the past"
      // assumption the rest of the site relies on. No safeguard existed
      // here before -- an accidental wrong-option click had the same
      // consequence as a deliberate one.
      if(newRound < state.currentRound){
        if(!confirm(`Move the current round BACKWARDS from Round ${state.currentRound} to Round ${newRound}?\n\nThis re-opens betting for Round ${newRound} and treats every round from here onward as not-yet-played -- including any that were already settled. Only do this if you're deliberately correcting a mistake.`)) return;
      }
      saveCurrentRound(newRound);
    };
    const clearOverrideBtn = $('#clear-current-round-override');
    if(clearOverrideBtn) clearOverrideBtn.onclick = () => { clearCurrentRoundOverride(); };
    const refreshFeaturedBtn = $('#refresh-featured-fixtures');
    if(refreshFeaturedBtn) refreshFeaturedBtn.onclick = refreshFeaturedFixtures;
    const endSeasonBtn = $('#end-season-btn');
    if(endSeasonBtn) endSeasonBtn.onclick = () => endSeasonRollover();
    const saveSeasonLabelBtn = $('#save-season-label-btn');
    if(saveSeasonLabelBtn) saveSeasonLabelBtn.onclick = async () => {
      const input = $('#season-label-override');
      const val = (input?.value || '').trim();
      if(!/^\d{2}\/\d{2}$/.test(val)){ alert('Season label must be in YY/YY form, e.g. 26/27.'); return; }
      if(!confirm(`Set the current season to ${val}? This only relabels going forward -- it doesn't archive, reset, or touch anything else.`)) return;
      state.currentSeasonLabel = val;
      await sset('bilbbet2_current_season_label', val);
      render();
    };
    document.querySelectorAll('[data-toggle-season-closed]').forEach(el => el.onchange = async e => {
      const key = el.dataset.toggleSeasonClosed;
      state.seasonClosed = { ...state.seasonClosed, [key]: e.target.checked };
      render();
      await sset('bilbbet2_season_closed', state.seasonClosed);
    });
    const closeBettingBtn = $('#close-betting-btn'); if(closeBettingBtn) closeBettingBtn.onclick = () => closeBettingNow(state.closeScope);
    const closeScopeH2h = $('#close-scope-h2h'); if(closeScopeH2h) closeScopeH2h.onchange = () => { state.closeScope = 'h2h'; render(); };
    const closeScopeAll = $('#close-scope-all'); if(closeScopeAll) closeScopeAll.onchange = () => { state.closeScope = 'all'; render(); };
    const reopenBettingBtn = $('#reopen-betting-btn'); if(reopenBettingBtn) reopenBettingBtn.onclick = reopenBetting;
    const manualBettingControlCheckbox = $('#manual-betting-control-checkbox');
    if(manualBettingControlCheckbox) manualBettingControlCheckbox.onchange = async e => {
      state.manualBettingControl = e.target.checked;
      await sset('bilbbet2_manual_betting_control', state.manualBettingControl);
      render();
    };
    const toggleH2hScheduleBtn = $('#toggle-h2h-schedule-confirmed-btn');
    if(toggleH2hScheduleBtn) toggleH2hScheduleBtn.onclick = async () => {
      if(FIXTURES_ARE_PLACEHOLDER && !state.h2hRealScheduleConfirmed){
        alert('The published draw is still marked provisional in js/app.js. Confirm and publish the real fixture data first, then turn off FIXTURES_ARE_PLACEHOLDER.');
        return;
      }
      state.h2hRealScheduleConfirmed = !state.h2hRealScheduleConfirmed;
      await sset('bilbbet2_h2h_schedule_confirmed', state.h2hRealScheduleConfirmed);
      render();
    };
    const toggleElectionBettingBtn = $('#toggle-election-betting-btn');
    if(toggleElectionBettingBtn) toggleElectionBettingBtn.onclick = async () => {
      state.electionBettingOpen = !state.electionBettingOpen;
      await sset('bilbbet2_election_betting_open', state.electionBettingOpen);
      render();
    };
    const r1ImportBox = $('#r1-fixture-import');
    if(r1ImportBox) r1ImportBox.oninput = e => { state.r1FixtureImportText = e.target.value; }; // no render() -- would drop focus mid-typing
    const importR1Btn = $('#import-r1-fixtures-btn');
    if(importR1Btn) importR1Btn.onclick = async () => {
      const parsed = parseFixtureImport(state.r1FixtureImportText || '');
      if(!parsed.fixtures.length){
        alert(parsed.errors.length ? 'Nothing imported:\n\n' + parsed.errors.join('\n') : 'Nothing to import \u2014 paste some fixtures first.');
        return;
      }
      const summary = parsed.fixtures.map(f => f.teamA + ' vs ' + f.teamB).join('\n');
      const warn = parsed.errors.length ? '\n\nSkipped lines:\n' + parsed.errors.join('\n') : '';
      if(!confirm('Import these ' + parsed.fixtures.length + ' Round 1 fixture(s)?\n\n' + summary + warn)) return;
      state.r1FixtureOverride = parsed.fixtures;
      await sset('bilbbet2_r1_fixture_override', parsed.fixtures);
      for(const k of Object.keys(fixtureMarketCache)) delete fixtureMarketCache[k]; for(const k of Object.keys(h2hMarketCache)) delete h2hMarketCache[k]; // recompute with the new pairs
      state.r1FixtureImportText = '';
      render();
    };
    const clearR1Btn = $('#clear-r1-fixtures-btn');
    if(clearR1Btn) clearR1Btn.onclick = async () => {
      if(!confirm('Clear the imported Round 1 fixtures and fall back to the projected schedule?')) return;
      state.r1FixtureOverride = null;
      await sset('bilbbet2_r1_fixture_override', null);
      for(const k of Object.keys(fixtureMarketCache)) delete fixtureMarketCache[k]; for(const k of Object.keys(h2hMarketCache)) delete h2hMarketCache[k]; // fall back to the projected schedule
      render();
    };
    const requestRefreshBtn = $('#request-odds-refresh-btn'); if(requestRefreshBtn) requestRefreshBtn.onclick = requestOddsRefresh;
    const clearRefreshBtn = $('#clear-odds-refresh-btn'); if(clearRefreshBtn) clearRefreshBtn.onclick = clearOddsRefreshRequest;
    for(const comp of ['FA CUP','ECL']){
      const aEl = $('#cup-team-a-'+idSafe(comp));
      if(aEl){
        aEl.oninput = e => { state.cupAdminEntry[comp].teamA = e.target.value; };
        aEl.onchange = e => { state.cupAdminEntry[comp].teamA = matchTeamName(e.target.value); };
      }
      const bEl = $('#cup-team-b-'+idSafe(comp));
      if(bEl){
        bEl.oninput = e => { state.cupAdminEntry[comp].teamB = e.target.value; };
        bEl.onchange = e => { state.cupAdminEntry[comp].teamB = matchTeamName(e.target.value); };
      }
    }
    // ECL fixtures must be between two of the 12 ECL entrants (stops FA Cup ties
    // being entered under ECL by mistake).
    const eclEntrantProblem = (comp, a, b) => {
      if(comp !== 'ECL') return '';
      try{
        const names = eclDrawField().field.map(t => t.name);
        const out = [a, b].filter(t => !names.some(n => sameTeam(n, t)));
        return out.length ? out.join(' and ') + (out.length > 1 ? ' are' : ' is') + ' not in the ECL field.' : '';
      }catch(error){ return ''; }
    };
    document.querySelectorAll('[data-clear-cupround]').forEach(el => el.onclick = () => {
      const comp = el.dataset.clearCupround;
      const round = Number(($('#cup-round-'+idSafe(comp))||{}).value || state.currentRound);
      if(!Number.isInteger(round) || round < 1 || round > 26){ alert('Enter a round between 1 and 26.'); return; }
      const n = (state.cupFixtures[comp] || []).filter(f => Number(f.round) === round).length;
      if(!n){ alert('There are no ' + comp + ' fixtures for round ' + round + '.'); return; }
      if(!confirm('Remove all ' + n + ' ' + comp + ' fixture(s) for round ' + round + '?')) return;
      state.cupFixtures[comp] = (state.cupFixtures[comp] || []).filter(f => Number(f.round) !== round);
      saveCupFixtures(comp);
    });
    document.querySelectorAll('[data-add-cupfixture]').forEach(el => el.onclick = () => {
      const comp = el.dataset.addCupfixture;
      const entry = state.cupAdminEntry[comp];
      if(!ALL_TEAMS.includes(entry.teamA) || !ALL_TEAMS.includes(entry.teamB)){ alert('Pick two real teams from the suggestions first.'); return; }
      if(entry.teamA === entry.teamB){ alert('Pick two different teams.'); return; }
      { const problem = eclEntrantProblem(comp, entry.teamA, entry.teamB); if(problem){ alert(problem); return; } }
      const round = Number(($('#cup-round-'+idSafe(comp))||{}).value || state.currentRound);
      if(!Number.isInteger(round) || round < 1 || round > 26){ alert('Enter a round between 1 and 26.'); return; }
      const roundInfo = getCupRoundInfo(comp, round);
      const stage = roundInfo ? roundInfo.stage : ('Round ' + round);
      state.cupFixtures[comp].push({ teamA: entry.teamA, teamB: entry.teamB, stage, round });
      state.cupAdminEntry[comp] = { teamA:'', teamB:'' };
      saveCupFixtures(comp);
    });
    document.querySelectorAll('[data-bulk-cupfixtures]').forEach(el => el.onclick = () => {
      const comp = el.dataset.bulkCupfixtures;
      const round = Number(($('#cup-round-'+idSafe(comp))||{}).value || state.currentRound);
      if(!Number.isInteger(round) || round < 1 || round > 26){ alert('Enter a round between 1 and 26.'); return; }
      const lines = String((($('#cup-bulk-'+idSafe(comp))||{}).value) || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if(!lines.length){ alert('Paste at least one fixture.'); return; }
      const roundInfo = getCupRoundInfo(comp, round);
      const stage = roundInfo ? roundInfo.stage : ('Round ' + round);
      const parsed = [], bad = [];
      for(const line of lines){
        const parts = line.split(/\s+(?:v|vs\.?|versus)\s+/i);
        const a = parts.length === 2 ? matchTeamName(parts[0]) : '', b = parts.length === 2 ? matchTeamName(parts[1]) : '';
        if(!ALL_TEAMS.includes(a) || !ALL_TEAMS.includes(b) || a === b || eclEntrantProblem(comp, a, b)) bad.push(line); else parsed.push([a, b]);
      }
      if(bad.length){ alert('Nothing was added. These lines are not two different real teams' + (comp === 'ECL' ? ' from the 12 ECL entrants' : '') + ':\n\n' + bad.join('\n')); return; }
      const have = (state.cupFixtures[comp] || []).filter(f => Number(f.round) === round);
      let added = 0;
      for(const [a, b] of parsed){
        if(have.some(f => (f.teamA === a && f.teamB === b) || (f.teamA === b && f.teamB === a))) continue;
        state.cupFixtures[comp].push({ teamA: a, teamB: b, stage, round }); added++;
      }
      alert(added + ' fixture(s) added for round ' + round + (added < parsed.length ? ' (' + (parsed.length - added) + ' already existed).' : '.'));
      saveCupFixtures(comp);
    });
    document.querySelectorAll('[data-remove-cupfixture]').forEach(el => el.onclick = () => {
      const [comp, idx] = el.dataset.removeCupfixture.split('|');
      state.cupFixtures[comp].splice(parseInt(idx,10), 1);
      saveCupFixtures(comp);
    });
    document.querySelectorAll('[data-clear-cupfixtures]').forEach(el => el.onclick = () => {
      const comp = el.dataset.clearCupfixtures;
      if(!confirm('Clear all current '+comp+' fixtures?')) return;
      state.cupFixtures[comp] = [];
      saveCupFixtures(comp);
    });
    for(const div of PLAYOFF_DIVS){
      const aEl = $('#playoff-team-a-'+idSafe(div));
      if(aEl){
        aEl.oninput = e => { state.playoffAdminEntry[div].teamA = e.target.value; };
        aEl.onchange = e => { state.playoffAdminEntry[div].teamA = matchTeamName(e.target.value); };
      }
      const bEl = $('#playoff-team-b-'+idSafe(div));
      if(bEl){
        bEl.oninput = e => { state.playoffAdminEntry[div].teamB = e.target.value; };
        bEl.onchange = e => { state.playoffAdminEntry[div].teamB = matchTeamName(e.target.value); };
      }
    }
    document.querySelectorAll('[data-playoff-stage]').forEach(el => el.onchange = e => {
      const div = el.dataset.playoffStage;
      state.playoffAdminEntry[div].stage = e.target.value;
    });
    document.querySelectorAll('[data-add-playofffixture]').forEach(el => el.onclick = () => {
      const div = el.dataset.addPlayofffixture;
      const entry = state.playoffAdminEntry[div];
      if(!isPlayoffRound(div, state.currentRound)){ alert('Finals fixtures can only be entered in rounds 24–26.'); return; }
      if(!ALL_TEAMS.includes(entry.teamA) || !ALL_TEAMS.includes(entry.teamB)){ alert('Pick two real teams from the suggestions first.'); return; }
      if(entry.teamA === entry.teamB){ alert('Pick two different teams.'); return; }
      if(!H2H_DIVISIONS[div].includes(entry.teamA) || !H2H_DIVISIONS[div].includes(entry.teamB)){
        alert('Both teams must belong to '+div+'.'); return;
      }
      const alreadyScheduled = (state.playoffFixtures[div] || []).some(f =>
        f.round === state.currentRound &&
        [f.teamA, f.teamB].some(team => team === entry.teamA || team === entry.teamB));
      if(alreadyScheduled){ alert('One of those teams already has a finals fixture this round.'); return; }
      state.playoffFixtures[div].push({ teamA: entry.teamA, teamB: entry.teamB, stage: entry.stage, round: state.currentRound });
      state.playoffAdminEntry[div] = { teamA:'', teamB:'', stage:'Finals fixture' };
      savePlayoffFixtures();
    });
    document.querySelectorAll('[data-remove-playofffixture]').forEach(el => el.onclick = () => {
      const [div, idx] = el.dataset.removePlayofffixture.split('|');
      state.playoffFixtures[div].splice(parseInt(idx,10), 1);
      savePlayoffFixtures();
    });
    document.querySelectorAll('[data-clear-playofffixtures]').forEach(el => el.onclick = () => {
      const div = el.dataset.clearPlayofffixtures;
      if(!confirm('Clear all current '+div+' playoff fixtures?')) return;
      state.playoffFixtures[div] = [];
      savePlayoffFixtures();
    });
    const eclGroupPickEl = $('#ecl-group-pick');
    if(eclGroupPickEl){
      eclGroupPickEl.oninput = e => { state.eclGroupAdminPick = e.target.value; };
      eclGroupPickEl.onchange = e => { state.eclGroupAdminPick = matchTeamName(e.target.value); };
    }
    document.querySelectorAll('[data-assign-eclgroup]').forEach(el => el.onclick = () => {
      assignEclGroup(el.dataset.assignEclgroup, state.eclGroupAdminPick);
    });
    document.querySelectorAll('[data-remove-eclteam]').forEach(el => el.onclick = () => {
      const [group, team] = el.dataset.removeEclteam.split('|');
      removeEclGroupTeam(group, team);
    });
    const clearEclGroupsBtn = $('#clear-ecl-groups-btn'); if(clearEclGroupsBtn) clearEclGroupsBtn.onclick = clearEclGroups;
    const retryEcl=document.getElementById('retry-ecl-publication');if(retryEcl)retryEcl.onclick=()=>saveEclDraw(JSON.parse(JSON.stringify(state.eclGroups)));
    const exportEcl=document.getElementById('export-ecl-draw');if(exportEcl)exportEcl.onclick=exportEclDraw;
    const downloadEcl=document.getElementById('download-ecl-model');if(downloadEcl)downloadEcl.onclick=()=>downloadEclModel(downloadEcl);
    document.querySelectorAll('[data-set-cupoverride]').forEach(el => el.onclick = () => {
      const comp = el.dataset.setCupoverride;
      const input = document.getElementById('cup-override-stage-'+comp);
      const stage = (input.value||'').trim();
      if(!stage){ alert('Enter a stage name to force, e.g. "Round Of 32".'); return; }
      state.cupCalendarOverrides[comp][state.currentRound] = stage;
      saveCupOverrides();
    });
    document.querySelectorAll('[data-set-cupoverride-off]').forEach(el => el.onclick = () => {
      const comp = el.dataset.setCupoverrideOff;
      state.cupCalendarOverrides[comp][state.currentRound] = false;
      saveCupOverrides();
    });
    document.querySelectorAll('[data-clear-cupoverride]').forEach(el => el.onclick = () => {
      const comp = el.dataset.clearCupoverride;
      delete state.cupCalendarOverrides[comp][state.currentRound];
      saveCupOverrides();
    });
    document.querySelectorAll('[data-join-action]').forEach(el=>el.onclick=()=>{
      const [code,id,action]=el.dataset.joinAction.split('|');
      updateJoinMarket(code,id,action);
    });
    document.querySelectorAll('[data-noveltystatus]').forEach(el => el.onclick = () => {
      const [noveltyId, status] = el.dataset.noveltystatus.split('|');
      resolveNoveltyItem(noveltyId, status);
    });
    document.querySelectorAll('[data-edit-novelty]').forEach(el => el.onclick = () => startEditNovelty(el.dataset.editNovelty));
    document.querySelectorAll('[data-save-novelty-counter]').forEach(el=>el.onclick=()=>saveNoveltyCounter(el.dataset.saveNoveltyCounter));
    document.querySelectorAll('[data-save-novelty]').forEach(el => el.onclick = () => saveNoveltyEdit(el.dataset.saveNovelty));
    document.querySelectorAll('[data-cancel-novelty-edit]').forEach(el => el.onclick = cancelEditNovelty);
    document.querySelectorAll('[data-delete-novelty]').forEach(el => el.onclick = () => deleteNoveltyItem(el.dataset.deleteNovelty));
  }


  function placementReceiptSummary(request, data){
    const bets = request.bets || [];
    return {
      count: bets.length,
      stake: Math.round(bets.reduce((sum,b)=>sum+Number(b.stake),0)*100)/100,
      balance: Number.isFinite(Number(data.user.balance)) ? Number(data.user.balance) : null,
      reference: String(request.id)
    };
  }
  function placementButtonsBusy(busy){
    for(const id of ['place-bet','place-singles']){
      const button = document.getElementById(id);
      if(!button) continue;
      if(busy){
        if(!button.dataset.receiptIdleLabel)
          button.dataset.receiptIdleLabel=button.textContent;
        button.disabled=true;
        button.textContent='Processing…';
        button.setAttribute('aria-busy','true');
      }else{
        if(button.dataset.receiptIdleLabel)
          button.textContent=button.dataset.receiptIdleLabel;
        button.disabled=false;
        button.removeAttribute('aria-busy');
      }
    }
  }
  function showPlacementReceipt(request,data,recovered){
    const summary=placementReceiptSummary(request,data);
    const existing=document.getElementById('bilbbet-placement-receipt');
    if(existing) existing.remove();
    const dialog=document.createElement('dialog');
    dialog.id='bilbbet-placement-receipt';
    dialog.setAttribute('aria-labelledby','placement-receipt-title');
    dialog.style.cssText='box-sizing:border-box;width:calc(100% - 32px);max-width:420px;max-height:90vh;overflow:auto;border:2px solid #4ecb91;border-radius:16px;padding:24px;background:#14281f;color:#fff;box-shadow:0 20px 80px #0009;font-family:system-ui,sans-serif;';
    dialog.innerHTML=`
      <style>#bilbbet-placement-receipt::backdrop{background:rgba(0,0,0,.78)}</style>
      <div aria-hidden="true" style="font-size:44px;color:#72e9a7;text-align:center;">✓</div>
      <h2 id="placement-receipt-title" style="font-size:26px;line-height:1.2;text-align:center;margin:8px 0 12px;">${recovered?'Your bet is confirmed':'Bet placed successfully'}</h2>
      <p style="text-align:center;line-height:1.5;">${summary.count===1?'Your bet has been accepted.':summary.count+' bets have been accepted.'} ${recovered?'This is your earlier submission. No second stake was deducted.':'Your stake has been deducted. You do not need to submit again.'}</p>
      <div style="background:#0c1913;border-radius:10px;padding:14px;line-height:1.8;">
        <div>Accepted stake: <strong>${esc(fmt(summary.stake))} clams</strong></div>
        ${summary.balance!==null?`<div>Balance: <strong>${esc(fmt(summary.balance))} clams</strong></div>`:''}
        <div style="font-size:12px;color:#bad0c2;overflow-wrap:anywhere;">Reference: ${esc(summary.reference)}</div>
      </div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:20px;">
        <button class="bb-btn" data-receipt-bets style="flex:1;min-width:120px;">View My Bets</button>
        <button class="bb-btn ghost" data-receipt-close style="flex:1;min-width:120px;">Got it</button>
      </div>`;
    document.body.appendChild(dialog);
    const dismiss=()=>{dialog.close();dialog.remove();};
    dialog.querySelector('[data-receipt-close]').onclick=dismiss;
    dialog.querySelector('[data-receipt-bets]').onclick=()=>{
      dismiss();
      state.activeTab='MY BETS';
      state.myBets=null;
      render();
      loadMyBets();
    };
    dialog.addEventListener('cancel',event=>{
      event.preventDefault();
      dismiss();
    });
    if(typeof dialog.showModal==='function'){
      dialog.showModal();
      dialog.querySelector('[data-receipt-bets]').focus();
    }else{
      dialog.remove();
      alert('BET PLACED SUCCESSFULLY. '+summary.count+' bet(s) accepted. Stake: '+fmt(summary.stake)+' clams. Check My Bets. Do not submit again.');
    }
  }

  function pendingPlacementKey(){ return 'bilbbet_pending_placement_' + state.user.username.toLowerCase(); }
  async function sendPlacementRequest(request, recoverOnly = false){
    if(adminParticipationBlocked()&&!recoverOnly)throw new Error('Admin accounts cannot place bets.');
    if(!supabaseClient) throw new Error('The live connection is required to place a bet.');
    const {data,error} = await supabaseClient.rpc('bilbbet_place_bets', {
      p_request_id: request.id, p_username: request.username, p_bets: request.bets,
      p_round: request.round, p_deadline: request.deadline, p_recover_only: recoverOnly
    });
    if(error){
      // Database rejection is definitive; a missing response may have committed.
      if(error.code === 'P0001' || String(error.code || '').startsWith('22')) sessionStorage.removeItem(request.storageKey);
      throw new Error(error.message + ' Check My Bets before making another submission.');
    }
    if(!data?.user || !Array.isArray(data.bets)) throw new Error('Submission response was incomplete. Retry to check the same submission.');
    sessionStorage.removeItem(request.storageKey);
    if(state.user && state.user.username.toLowerCase() === request.username.toLowerCase()){
      state.user = data.user;
      state.myBets = null;
      showPlacementReceipt(request,data,recoverOnly);
    }
    return data;
  }
  async function recoverPendingPlacement(){
    const key = pendingPlacementKey();
    const saved = sessionStorage.getItem(key);
    if(!saved) return false;
    const request = JSON.parse(saved);
    state.betSubmissionInProgress = true;
    try {
      await sendPlacementRequest(request, true);
      const submitted = new Set(request.bets.flatMap(b => b.selections.map(s => s.id)));
      state.slip = state.slip.filter(s => !submitted.has(s.id));
      await loadMyBets();
      // Confirmed server receipt is already displayed.
    } finally { state.betSubmissionInProgress = false; }
    return true;
  }
  async function submitBetsAtomically(bets){
    if(adminParticipationBlocked())throw new Error('Admin accounts cannot place bets.');
    if(!await refreshSubmissionControls() || bets.some(b => b.selections.some(s => isPickBlocked(s.id)))) throw new Error('Betting has closed. No stake was deducted.');
    const rounds = bets.flatMap(b => b.selections.map(s => getPickRound(s.id))).filter(r => r !== null);
    if(state.closeScope === 'all') rounds.push(state.currentRound);
    const deadlines = rounds.map(r => ROUND_DATES[r] ? sydneyKickoffUTC(ROUND_DATES[r]).toISOString() : null).filter(Boolean).sort();
    const storageKey = pendingPlacementKey();
    const request = {id:uid(), username:state.user.username, bets, round:state.currentRound, deadline:deadlines[0] || null, storageKey};
    // Persist before sending so a reload or lost response can retry this ID.
    sessionStorage.setItem(storageKey, JSON.stringify(request));
    return await sendPlacementRequest(request);
  }

  async function placeBet(){
    if(rejectAdminParticipation())return;
    if(!state.user){ alert('You must log in first to place a bet.'); state.loginModalOpen=true; render(); return; }
    if(state.betSubmissionInProgress || document.getElementById('bilbbet-placement-receipt')) return;
    state.betSubmissionInProgress=true;
    placementButtonsBusy(true);
    try {
      if(await recoverPendingPlacement()) return;
      if(!await refreshSubmissionControls()) return;
      if(!state.slip.length){ alert('Add at least one selection first.'); return; }
      if(state.slip.some(s => isPickBlocked(s.id))){ alert('Betting has closed for a selection in this slip.'); return; }
      const stake = round2(Math.max(0.01, parseFloat(document.getElementById('stake-input').value) || 0.01));
      if(!Number.isFinite(stake) || stake > state.user.balance){ alert('Enter a stake within your balance.'); return; }
      if(stake >= state.user.balance * 0.5 && !confirm(`Stake ${fmt(stake)} of your ${fmt(state.user.balance)} clams?`)) return;
      state.betSubmissionInProgress = true;
      const selections = JSON.parse(JSON.stringify(state.slip));
      const selectedItems = state.slip.slice();
      const hasFeatured = selections.some(s => isFeaturedPick(s.id));
      const boosted = !hasFeatured && selections.length >= 3 && state.useBoost && state.user.boostUsedRound !== state.currentRound;
      const combined = combinedOddsFor(selections) * (boosted ? BOOST_MULTIPLIER : 1);
      const bet = {id:uid(), username:state.user.username, selections, stake, combinedOdds:combined, boosted,
        featuredPickRound:hasFeatured ? state.currentRound : null, boostRound:boosted ? state.currentRound : null,
        potentialReturn:round2(stake*combined), timestamp:Date.now(), status:'PENDING'};
      await submitBetsAtomically([bet]);
      state.slip = state.slip.filter(s => !selectedItems.includes(s));
      state.stake=50; state.useBoost=false; render();
      // Success receipt appears after server confirmation.
    } catch(e){ alert(e.message || 'Submission not confirmed. Check My Bets, then retry the same submission.'); }
    finally { state.betSubmissionInProgress=false; placementButtonsBusy(false); }
  }

  async function placeBetsAsSingles(){
    if(rejectAdminParticipation())return;
    if(!state.user){ alert('You must log in first to place a bet.'); state.loginModalOpen=true; render(); return; }
    if(state.betSubmissionInProgress || document.getElementById('bilbbet-placement-receipt')) return;
    state.betSubmissionInProgress=true;
    placementButtonsBusy(true);
    try {
      if(await recoverPendingPlacement()) return;
      if(!await refreshSubmissionControls()) return;
      if(!state.slip.length){ alert('Add at least one selection first.'); return; }
      if(state.slip.some(s => isPickBlocked(s.id))){ alert('Betting has closed for a selection in this slip.'); return; }
      if(state.slip.some(s => !Number.isFinite(s.singleStake) || s.singleStake < 0.01)){ alert('Every selection needs a valid stake.'); return; }
      const selectedItems = state.slip.slice();
      const selections = JSON.parse(JSON.stringify(selectedItems));
      const bets = selections.map(item => {
        const stake=round2(item.singleStake);
        return {id:uid(), username:state.user.username, selections:[item], stake, combinedOdds:item.odds,
          featuredPickRound:isFeaturedPick(item.id) ? state.currentRound : null,
          potentialReturn:round2(stake*item.odds), timestamp:Date.now(), status:'PENDING'};
      });
      const total=round2(bets.reduce((sum,b) => sum+b.stake,0));
      if(total > state.user.balance){ alert('Your balance does not cover these singles.'); return; }
      if(total >= state.user.balance * 0.5 && !confirm(`Stake ${fmt(total)} of your ${fmt(state.user.balance)} clams?`)) return;
      state.betSubmissionInProgress=true;
      await submitBetsAtomically(bets);
      state.slip=state.slip.filter(s => !selectedItems.includes(s)); state.stake=50; render();
      // Receipt covers the accepted singles batch.
    } catch(e){ alert(e.message || 'Submission not confirmed. Check My Bets, then retry the same submission.'); }
    finally { state.betSubmissionInProgress=false; placementButtonsBusy(false); }
  }

  async function doLogin(){
    state.error='';state.info='';
    try{
      let u;
      if(state.pinRecovery && !state.adminLoginMode){
        const newPin = document.getElementById('recovery-new-pin').value;
        const confirmation = document.getElementById('recovery-confirm-pin').value;
        if(newPin.length < 4 || new TextEncoder().encode(newPin).length > 72 || newPin !== newPin.trim())
          throw new Error('Choose a PIN of at least four characters without leading or trailing spaces.');
        if(newPin !== confirmation)
          throw new Error('Your new PIN entries do not match.');
        const data = await secureRpc('bilbbet_choose_pin', {
          p_username:state.username.trim(),
          p_replacement_pin:state.pin.trim(),
          p_new_pin:newPin
        });
        if(!data?.token || !data?.user)
          throw new Error('Recovery response was incomplete. Try normal login with your chosen PIN.');
        secureSession = {token:data.token,username:data.user.username};
        localStorage.setItem('bilbbet_secure_session',JSON.stringify(secureSession));
        u = data.user;
        state.pinRecovery = false;
      } else {
        u=await secureSignIn(state.adminLoginMode?'admin':state.username.trim(),state.pin.trim());
      }
      if(u.status==='PENDING'){await secureSignOut();state.error='Your registration is awaiting admin approval.';render();return;}
      state.user=u;state.username='';state.pin='';state.adminLoginMode=false;state.loginModalOpen=false;state.screen='main';state.activeTab='HOME';
      rememberUsername(u.username);
      state.adminPunters=null;state.adminBets=null;state.novelty=null;state.myBets=null;state.tippingData=null;state.tippingPending={};state.preseasonData=null;state.txHistory=null;
      if(u.isAdmin){
        await secureRpc('bilbbet_sync_settings',{p_dates:ROUND_DATES,p_rules:ROSTER_RULES,p_pool:(DATA.admin_teams||[]).filter(t=>String(t.status).startsWith('DIVISION 3')).map(t=>t.name),p_carry:CARRY_BALANCES});
        const identity=await secureRpc('bilbbet_sync_team_identity',{p_teams:DATA.admin_teams,p_carry:CARRY_BALANCES});
        if(identity.review.length)console.info('Team identity review:',identity.review);
      }
      render();
      if(u.isAdmin)await loadAdminData();
      else{if(!u.welcomeSeen){state.welcomeModalOpen=true;u.welcomeSeen=true;await saveUser(u);}checkTipReminderStatus();}
      await loadHomeStats();render();
      if(u.isAdmin)await syncTrustedPrices();
      if(!u.isAdmin)checkAndCelebrateReward();
    }catch(e){state.error=e.message;render();}
  }

  async function doRegister(){
    if(!state.tosAgreed){state.error='Read and agree to the Terms & Conditions first.';render();return;}
    try{
      const key=name=>String(name||'').toLowerCase().replace(/[^a-z0-9]/g,'');
      const input=state.username.trim();
      const matches=(DATA.admin_teams||[]).filter(t=>{
        const aliases=[t.name,t.prev_names,...String(t.prev_names||'').split(',')];
        if(t.name==='SUCCULENT CHINESE MEAL')aliases.push('SUCCULENT CHINESE MEAL FC');
        return aliases.some(name=>key(name)===key(input));
      });
      if(!state.customNameMode&&matches.length!==1)throw new Error('Please select your team by name from the list.');
      if(state.customNameMode&&matches.length)throw new Error('This is a registered team name. Select your team from the list.');
      const data=await secureRpc('bilbbet_register_team',{p_username:state.customNameMode?input:matches[0].name,p_pin:state.pin.trim(),p_reminder:state.tipReminderOptIn,p_team_id:state.customNameMode?null:String(matches[0].id)});
      if(data.error)throw new Error(data.error);
      secureSession={token:data.token,username:data.user.username};localStorage.setItem('bilbbet_secure_session',JSON.stringify(secureSession));
      state.user=data.user;rememberUsername(data.user.username);state.username='';state.pin='';state.registeringMode=false;state.loginModalOpen=false;
      state.info='Registration saved. Betting becomes available after admin approval.';state.tutorialStep=0;state.tutorialModalOpen=true;render();
    }catch(e){state.error=e.message;render();}
  }

  // Real behavior change from earlier this project: currentRound used to
  // load purely from whatever an admin last manually saved, with nothing
  // to fall back on if they forgot. Now checks for an explicit override
  // first (a genuine edge case round_dates.json doesn't reflect), and
  // falls back to deriving the correct round from today's real date
  // otherwise -- the normal case, needing no admin action at all.
  if(FIXTURE_SHARE_MODE){
    // Public snapshot only: stop before remembered login, Home caching, reward sync or admin actions.
    const share=window.BilbbetFixtureShare;
    const fields={bilbbet2_current_round_override:'currentRoundOverride',bilbbet2_cup_fixtures:'cupFixtures',
      bilbbet2_round_betting_open:'roundBettingOpen',bilbbet2_close_scope:'closeScope',
      bilbbet2_last_autoclosed_round:'lastAutoClosedRound'};
    let quotes=new Map(),error='';
    const [controlsResult,pricesResult]=await Promise.allSettled([
      secureRead(Object.keys(fields)),secureRpc('bilbbet_price_list')
    ]);
    if(controlsResult.status==='fulfilled'){
      for(const [key,field] of Object.entries(fields))
        if(controlsResult.value[key]!==undefined && controlsResult.value[key]!==null)state[field]=controlsResult.value[key];
    }else error='Live round controls could not be verified. Prices are unavailable; please reload.';
    state.currentRound=Number(await secureRpc('bilbbet_current_round'));
    const requested=new URLSearchParams(window.location.search).get('round');
    const round=/^(?:[1-9]|1[0-9]|2[0-6])$/.test(requested||'')?Number(requested):state.currentRound;
    if(controlsResult.status==='fulfilled'&&pricesResult.status==='fulfilled'&&Array.isArray(pricesResult.value))
      quotes=new Map(pricesResult.value.map(q=>[q.id,q]));
    else if(!error)error='The live price board could not be loaded. Prices are unavailable; please reload.';
    const groups=share.fixtureGroups({divisions:FUTURE_DIVS,schedule:H2H_SCHEDULE,round,
      confirmed:divisionFixtureConfirmed,noFixtures:hasNoFixtures,cupFixtures:state.cupFixtures});
    for(const group of groups)for(const fixture of group.fixtures){
      fixture.prices=share.fixturePrices(fixture.teamA,fixture.teamB,round,quotes);
      fixture.logoA=teamLogo(fixture.teamA,24);fixture.logoB=teamLogo(fixture.teamB,24);
    }
    share.mount(document.getElementById('app'),{round,groups,timestamp:h2hCsvTimestamp(),
      closed:controlsResult.status!=='fulfilled'||isRoundBlocked(round),error});
    return;
  }

  await refreshPublishedResultContext();
  const savedOverride = await sget('bilbbet2_current_round_override');
  const resolvedRound = Number(await secureRpc('bilbbet_current_round'));
  state.currentRoundOverride = savedOverride || null;
  state.currentRound = resolvedRound; state.h2hRound = resolvedRound; state.leadingAtRound = resolvedRound; state.specialsRound = resolvedRound;
  const savedCupFixtures = await sget('bilbbet2_cup_fixtures');
  if(savedCupFixtures){ state.cupFixtures = savedCupFixtures; }
  const savedSeasonClosed = await sget('bilbbet2_season_closed');
  if(savedSeasonClosed){ state.seasonClosed = savedSeasonClosed; }
  const savedSeasonLabel = await sget('bilbbet2_current_season_label');
  if(savedSeasonLabel){
    state.currentSeasonLabel = savedSeasonLabel;
  } else {
    // First-ever run of this feature on an existing deployment -- give it
    // a real starting value immediately rather than leaving reward keys
    // unversioned until the next rollover happens to set one.
    state.currentSeasonLabel = deriveSeasonLabel();
    // Keep the derived label in the view during the pause.
  }
  const savedPlayoffFixtures = await sget('bilbbet2_playoff_fixtures');
  if(savedPlayoffFixtures){ state.playoffFixtures = savedPlayoffFixtures; }
  for(const div of PLAYOFF_DIVS){
    state.playoffFixtures[div] ||= [];
    state.playoffAdminEntry[div] ||= {teamA:'',teamB:'',stage:'Finals fixture'};
  }
  const savedEclGroups = await sget('bilbbet2_ecl_groups');
  if(savedEclGroups){ state.eclDrawStoredGroups=savedEclGroups;state.eclGroups = canonicalEclGroups(savedEclGroups); }
  const savedCupOverrides = await sget('bilbbet2_cup_overrides');
  if(savedCupOverrides){ state.cupCalendarOverrides = savedCupOverrides; }

  const savedBettingOpen = await sget('bilbbet2_round_betting_open');
  if(savedBettingOpen !== null){ state.roundBettingOpen = savedBettingOpen; }
  const savedElectionBettingOpen = await sget('bilbbet2_election_betting_open');
  if(savedElectionBettingOpen !== null){ state.electionBettingOpen = savedElectionBettingOpen; }
  const savedDivisionsAnnounced = await sget('bilbbet2_divisions_announced');
  if(savedDivisionsAnnounced !== null){ state.divisionsAnnounced = savedDivisionsAnnounced; }
  const savedR1Fixtures = await sget('bilbbet2_r1_fixture_override');
  if(savedR1Fixtures !== null){ state.r1FixtureOverride = savedR1Fixtures; }
  // Guard: if the curtain is down, make sure we never land on a hidden tab
  // (e.g. a persisted activeTab from before the curtain went up).
  if(curtainDown() && CURTAINED_TABS.includes(state.activeTab)){ state.activeTab = 'HOME'; }
  const savedManualBettingControl = await sget('bilbbet2_manual_betting_control');
  if(savedManualBettingControl !== null){ state.manualBettingControl = savedManualBettingControl; }
  const savedH2hScheduleConfirmed = await sget('bilbbet2_h2h_schedule_confirmed');
  if(savedH2hScheduleConfirmed !== null){ state.h2hRealScheduleConfirmed = savedH2hScheduleConfirmed; }
  const savedCloseScope = await sget('bilbbet2_close_scope');
  if(savedCloseScope !== null){ state.closeScope = savedCloseScope; }
  const savedPausedPicks = await sget('bilbbet2_paused_categories');
  if(savedPausedPicks !== null){ state.pausedCategories = savedPausedPicks; }
  const savedAutoClosedRound = await sget('bilbbet2_last_autoclosed_round');
  state.lastAutoClosedRound = savedAutoClosedRound;
  // Submission lockouts are checked against the server and the current clock;
  // page loading does not mutate the shared round-open setting.
  const savedOddsRefreshRequested = await sget('bilbbet2_odds_refresh_requested');
  if(savedOddsRefreshRequested !== null){ state.oddsRefreshRequested = savedOddsRefreshRequested; }

  // Auto-login from a remembered username (see rememberUsername/
  // getRememberedUsername above) -- re-validates against the account's
  // *current* status rather than trusting the browser blindly, since it
  // could have been kicked/reset/rejected since the last visit. No PIN
  // re-entry needed, same tradeoff as any standard "remember me": whoever
  // has this browser is treated as this punter until they log out.
  const rememberedUsername = secureSession?.username || null;
  if(rememberedUsername && !state.user){
    const u = await getUser(rememberedUsername);
    const status = u && (u.status || 'APPROVED');
    if(u && u.__kv_version && !['RESET','PENDING','REJECTED','KICKED'].includes(status)){
      state.user = u;
      state.activeTab = (state.activeTab === 'ADMIN' && !u.isAdmin) ? 'HOME' : state.activeTab;
    } else {
      forgetRememberedUsername(); // stale/no-longer-valid -- don't keep trying every load
    }
  }

  await loadTrustedPrices();
  render();
  setInterval(refreshNoveltyCounters,60000); // Refresh only tracker text; preserve slips and typed inputs.
  setInterval(refreshPublicEclDraw,8000); // Read-only polling only while the public ECL groups tab is visible.
  loadHomeStats(); // not awaited -- the initial render shows a loading state, this fills it in once ready
  if(EMBED_MODE){
    // loadAllData only runs once at boot -- a periodic full reload is the
    // simplest reliable way for an embedded, long-lived iframe to keep
    // showing genuinely current odds rather than a stale first snapshot.
    setInterval(() => window.location.reload(), 3 * 60 * 1000);
  }
})();

