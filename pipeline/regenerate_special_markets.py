"""Price Charity and Philanthropy relative to each conference.

Use conceded points per regular match, then compare each team to the
mean and standard deviation of its own conference. The regular schedule
includes AVERAGE TEAM fixtures but excludes Div 2/3 finals.
"""
import json
import numpy as np
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from simulation_adapter import (
    compute_adjusted_shifts, early_season_shrinkage, shrink_values_toward_pool,
    make_sampler, season_schedule, TOTAL_ROUNDS, rounds_completed_from,
    form_adjustment,
)

MARGIN = 1.05
ODDS_FLOOR = 1.005
ODDS_CAP = 1001
SUSPEND_BELOW_ODDS = 1.0025


def pct_to_odds(pct):
    p = pct / 100
    if p <= 0:
        return {'odds': ODDS_CAP, 'suspended': False}
    raw = 1 / (p * MARGIN)
    if raw < SUSPEND_BELOW_ODDS:
        return {'odds': None, 'suspended': True}
    raw = max(ODDS_FLOOR, min(raw, ODDS_CAP))
    odds = round(raw, 2)
    if odds < ODDS_FLOOR:
        odds = ODDS_FLOOR
    return {'odds': min(odds, ODDS_CAP), 'suspended': False}


def simulate_charity_philanthropy(divs, team_coeffs, scale, history, rounds_completed=0, n_sim=15000, seed=7,
                                  extracted_results=None, official_schedules=None, tier_centres=None):
    """Price Charity/Philanthropy. With extracted_results (real league scores) the
    completed rounds are treated as facts, exactly as in the division futures
    simulation, and only the remaining rounds are sampled. Without it this is the
    original pre-season simulation."""
    extracted_results = extracted_results or []
    tier_centres = tier_centres or {}
    np.random.seed(seed)
    all_teams = [t for teams in divs.values() for t in teams]
    if extracted_results:
        rounds_completed = rounds_completed_from(extracted_results)
    shrink = early_season_shrinkage(rounds_completed)
    shifts, _ = compute_adjusted_shifts(team_coeffs, scale, history, extracted_results,
                                        roster_teams=all_teams, market='eliza')
    division_schedules = {d: season_schedule(d, teams) for d, teams in divs.items()}
    division_schedules.update(official_schedules or {})

    div_pool = {}
    for d, teams in divs.items():
        pool = []
        for t in teams:
            if t in history: pool.extend(history[t])
        div_pool[d] = pool if pool else [60]

    samplers = {}
    for d, teams in divs.items():
        for t in teams:
            own_values = history.get(t, div_pool[d])
            shift = shifts.get(t, 0.0)
            if t in history:
                own_values = shrink_values_toward_pool(own_values, div_pool[d], shrink)
            if t in tier_centres:
                original = np.asarray(history.get(t, div_pool[d]), dtype=float)
                target = float(tier_centres[t])
                played = [x for r in extracted_results if r['team'] == t
                          for x in r['scores_by_round'] if x is not None]
                if played:
                    target += form_adjustment(len(played), float(np.mean(played)), target)
                own_values = original - np.mean(original) + target
                shift = 0.0
            samplers[t] = make_sampler(own_values, shift)

    fewest_conceded_wins = {t: 0 for t in all_teams}
    most_conceded_wins = {t: 0 for t in all_teams}

    for _ in range(n_sim):
        conceded = {t: 0 for t in all_teams}
        played = {t: 0 for t in all_teams}
        for d, teams in divs.items():
            team_round_scores = {t: samplers[t](TOTAL_ROUNDS) for t in teams}
            # Completed scores are facts, not another Monte Carlo draw.
            for record in extracted_results:
                if record['team'] in team_round_scores:
                    for index, score in enumerate(record['scores_by_round']):
                        if score is not None:
                            team_round_scores[record['team']][index] = float(score)
            team_round_scores['AVERAGE TEAM'] = np.mean(
                [team_round_scores[t] for t in teams], axis=0)
            # Bug caught before running this: round_robin_schedule returns
            # one list of pairs PER ROUND (26 rounds total), not a flat
            # pair list -- enumerate is required to correctly align each
            # round's pairs with that same round's sampled scores, exactly
            # matching simulate_division_futures()'s own established
            # pattern. The first version of this loop iterated every pair
            # against every round index independently, overcounting
            # conceded totals by roughly 26x.
            for rnd_idx, pairs in enumerate(division_schedules[d]):
                for a, b in pairs:
                    sa, sb = team_round_scores[a][rnd_idx], team_round_scores[b][rnd_idx]
                    if a in conceded:
                        conceded[a] += sb
                        played[a] += 1
                    if b in conceded:
                        conceded[b] += sa
                        played[b] += 1
        if any(not played[t] for t in all_teams):
            raise ValueError('A team has no regular fixtures')
        rate = {t: conceded[t] / played[t] for t in all_teams}
        relative = {}
        for division, teams in divs.items():
            mean = sum(rate[t] for t in teams) / len(teams)
            spread = (sum((rate[t] - mean) ** 2 for t in teams) / len(teams)) ** 0.5
            for t in teams:
                relative[t] = (rate[t] - mean) / spread if spread else 0.0
        fewest = min(relative.values())
        most = max(relative.values())
        low = [t for t in all_teams if abs(relative[t] - fewest) < 1e-9]
        high = [t for t in all_teams if abs(relative[t] - most) < 1e-9]
        for t in low: fewest_conceded_wins[t] += 1 / len(low)
        for t in high: most_conceded_wins[t] += 1 / len(high)


    def to_market(wins_dict):
        entries = []
        for t in all_teams:
            pct = 100 * wins_dict[t] / n_sim
            conv = pct_to_odds(pct)
            entries.append({'team': t, 'odds': conv['odds'], 'suspended': conv['suspended']})
        entries.sort(key=lambda e: (e['odds'] is None, e['odds'] if e['odds'] is not None else 0))
        return entries

    return to_market(fewest_conceded_wins), to_market(most_conceded_wins)


def main():
    from team_strength_tiers import load_tier_centres
    data = Path('data')
    divs = json.load(open(data / 'h2h_divisions.json'))
    tmc = json.load(open(data / 'team_market_coeffs.json'))
    history = json.load(open(data / 'roddy_history.json'))
    registry = json.load(open(data / 'admin_teams.json'))
    real = json.load(open(data / 'real_results.json'))
    extracted = [{'team': t, 'scores_by_round': v} for t, v in real.items()]
    official = json.load(open(data / 'h2h_schedule.json'))
    official = {d: s for d, s in official.items() if d in divs and len(s) == TOTAL_ROUNDS}
    centres = load_tier_centres(data, registry)

    print("Simulating charity (fewest conceded) and philanthropy (most conceded) with real results...")
    charity, philanthropy = simulate_charity_philanthropy(
        divs, tmc['team_coeffs'], tmc['scale'], history, n_sim=15000,
        extracted_results=extracted, official_schedules=official, tier_centres=centres)

    from input_hashes import input_hashes, scores_hash, SPECIAL_INPUTS
    out = {'charity': charity, 'philanthropy': philanthropy,
           'refresh': {'scores_hash': scores_hash(real), 'input_hashes': input_hashes(str(data), SPECIAL_INPUTS)}}
    json.dump(out, open(data / 'special_markets.json', 'w'), indent=2)
    print("Wrote special_markets.json")


if __name__ == '__main__':
    main()
