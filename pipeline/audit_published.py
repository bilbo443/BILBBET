"""Full consistency audit of the published data/ snapshot. Read-only; exits 1 on any problem.

Adds to check_published_state.py the things that used to be found by hand each week:
  * futures built before a change to coefficients, strength tiers, roster, FA Cup draw
    or ECL draw (recorded input fingerprints no longer match),
  * special markets built from older scores or inputs,
  * browser-side strength files (h2h_shift / h2h_cup_shift / h2h_variance_widen) that
    no longer match team_market_coeffs.json.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_published_state import check
from input_hashes import input_hashes, scores_hash, SPECIAL_INPUTS

RELEGATION_WEIGHT = 0.5  # keep in step with derive_h2h_signals.py


def audit(data_dir='data'):
    data = Path(data_dir)
    read = lambda name: json.loads((data / (name + '.json')).read_text())
    errors = list(check(data_dir))
    futures, special, league = read('futures'), read('special_markets'), read('real_results')

    recorded = futures.get('futures_refresh', {}).get('input_hashes')
    if recorded is None:
        errors.append('Futures carry no input fingerprints: regenerate them with the weekly refresh')
    else:
        for name, current in input_hashes(data_dir).items():
            if recorded.get(name) != current:
                errors.append(f'Futures are stale: {name} changed since they were generated (rerun the refresh)')

    meta = special.get('refresh')
    if meta is None:
        errors.append('Special markets carry no fingerprints: rerun pipeline/regenerate_special_markets.py')
    else:
        if meta.get('scores_hash') != scores_hash(league):
            errors.append('Special markets are stale: built from different scores than data/real_results.json')
        current = input_hashes(data_dir, SPECIAL_INPUTS)
        for name, value in current.items():
            if meta.get('input_hashes', {}).get(name) != value:
                errors.append(f'Special markets are stale: {name} changed since they were generated')

    coeffs = read('team_market_coeffs')
    scale, tc = coeffs['scale'], coeffs['team_coeffs']
    shift, cup, widen = read('h2h_shift'), read('h2h_cup_shift'), read('h2h_variance_widen')
    for team, c in tc.items():
        if abs(shift.get(team, 1e9) - scale * (c['eliza'] - RELEGATION_WEIGHT * c['relegation_risk'])) > 0.01:
            errors.append(f'h2h_shift.json is stale for {team}')
        if abs(cup.get(team, 1e9) - scale * c['fa_cup']) > 0.01:
            errors.append(f'h2h_cup_shift.json is stale for {team}')
        if widen.get(team) != c['variance_widen']:
            errors.append(f'h2h_variance_widen.json is stale for {team}')
    return errors


if __name__ == '__main__':
    problems = audit(sys.argv[1] if len(sys.argv) > 1 else 'data')
    if problems:
        for problem in problems:
            print('FAIL:', problem)
        raise SystemExit(1)
    print('PASS: published snapshot is complete, current and internally consistent.')
