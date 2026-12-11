"""The published snapshot must pass the full audit, and the audit must catch stale inputs."""
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'pipeline'))
from audit_published import audit  # noqa: E402


class AuditPublishedTests(unittest.TestCase):
    def copy_data(self):
        folder = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, folder, True)
        target = Path(folder) / 'data'
        shutil.copytree(ROOT / 'data', target)
        return target

    def test_current_snapshot_passes(self):
        self.assertEqual(audit(str(ROOT / 'data')), [])

    def test_changed_ecl_draw_marks_futures_stale(self):
        data = self.copy_data()
        draw = json.loads((data / 'official_ecl_draw.json').read_text())
        draw['groups']['A'] = list(reversed(draw['groups']['A']))
        (data / 'official_ecl_draw.json').write_text(json.dumps(draw))
        self.assertTrue(any('ecl_draw changed' in p for p in audit(str(data))))

    def test_changed_coefficient_marks_everything_stale(self):
        data = self.copy_data()
        coeffs = json.loads((data / 'team_market_coeffs.json').read_text())
        team = next(iter(coeffs['team_coeffs']))
        coeffs['team_coeffs'][team]['fa_cup'] += 0.5
        (data / 'team_market_coeffs.json').write_text(json.dumps(coeffs))
        problems = audit(str(data))
        self.assertTrue(any('Futures are stale: coefficients' in p for p in problems))
        self.assertTrue(any('Special markets are stale: coefficients' in p for p in problems))
        self.assertTrue(any('h2h_cup_shift.json is stale' in p for p in problems))

    def test_changed_scores_mark_specials_stale(self):
        data = self.copy_data()
        results = json.loads((data / 'real_results.json').read_text())
        team = next(iter(results))
        results[team][0] = (results[team][0] or 0) + 1
        (data / 'real_results.json').write_text(json.dumps(results))
        self.assertTrue(any('Special markets are stale: built from different scores' in p for p in audit(str(data))))


if __name__ == '__main__':
    unittest.main()
