"""Guard: browser-side team-strength files must match the coefficients the pipeline uses.

h2h_shift.json, h2h_cup_shift.json and h2h_variance_widen.json are derived from
team_market_coeffs.json (see pipeline/derive_h2h_signals.py). If they drift, the
browser prices matches off different team strengths than the futures are built on.
"""
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RELEGATION_WEIGHT = 0.5  # keep in step with pipeline/derive_h2h_signals.py


def load(name):
    return json.loads((ROOT / 'data' / name).read_text())


class DerivedSignalTests(unittest.TestCase):
    def test_shift_files_match_coefficients(self):
        coeffs = load('team_market_coeffs.json')
        scale, tc = coeffs['scale'], coeffs['team_coeffs']
        shift, cup, widen = load('h2h_shift.json'), load('h2h_cup_shift.json'), load('h2h_variance_widen.json')
        self.assertEqual(set(tc), set(shift) | set(cup) | set(widen))
        for team, c in tc.items():
            self.assertAlmostEqual(shift[team], scale * (c['eliza'] - RELEGATION_WEIGHT * c['relegation_risk']), delta=0.01, msg=team + ' h2h_shift is stale')
            self.assertAlmostEqual(cup[team], scale * c['fa_cup'], delta=0.01, msg=team + ' h2h_cup_shift is stale')
            self.assertEqual(widen[team], c['variance_widen'], team + ' h2h_variance_widen is stale')

    def test_ecl_and_fa_cup_coefficients_match_for_ecl_field(self):
        # The browser prices ECL ties from the fa_cup-derived shift; the ECL futures use the ecl coefficient.
        tc = load('team_market_coeffs.json')['team_coeffs']
        reg = {str(t['id']).zfill(3): t['name'] for t in load('admin_teams.json')}
        for tid in load('official_ecl_draw.json')['field_team_ids']:
            c = tc[reg[tid]]
            self.assertAlmostEqual(c['ecl'], c['fa_cup'], delta=1e-9, msg=reg[tid] + ': ecl and fa_cup coefficients differ')


if __name__ == '__main__':
    unittest.main()
