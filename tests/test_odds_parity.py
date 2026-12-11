"""Every pipeline price conversion is the one shared function, and it matches app.js toOdds()."""
import json
import re
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'pipeline'))
import odds  # noqa: E402
import regenerate_cup_futures, regenerate_futures, regenerate_leading_at  # noqa: E402
import regenerate_special_markets, convert_draft_to_publishable, diff_report  # noqa: E402

GRID = [0.0, 0.0001, 0.01, 0.05, 0.5, 1, 2.5, 10, 33.3333, 50, 80, 90, 95, 95.2, 95.23, 95.24, 95.3, 99, 99.9, 100] \
    + [i / 7 for i in range(1, 700)]


class OddsParityTests(unittest.TestCase):
    def test_modules_share_one_implementation(self):
        for fn in (regenerate_cup_futures.to_odds, regenerate_futures.to_odds, regenerate_leading_at.pct_to_odds,
                   regenerate_special_markets.pct_to_odds, convert_draft_to_publishable.pct_to_market_odds):
            self.assertIs(fn, odds.to_odds)
        for pct in GRID:
            self.assertEqual(diff_report.pct_to_odds(pct), odds.to_odds(pct)['odds'])

    def test_matches_browser_to_odds(self):
        app = (ROOT / 'js' / 'app.js').read_text()
        constants = re.search(r'const ODDS_FLOOR = [^\n]*\n', app).group(0)
        function = re.search(r'function toOdds\(pct\)\{[\s\S]*?\n  \}\n', app).group(0)
        script = constants + function + 'const g=' + json.dumps(GRID) + ';console.log(JSON.stringify(g.map(toOdds)));'
        out = subprocess.run(['node', '-e', script], capture_output=True, text=True, check=True).stdout
        for pct, js in zip(GRID, json.loads(out)):
            expected = odds.to_odds(pct)
            self.assertEqual((js['odds'], bool(js['suspended'])), (expected['odds'], expected['suspended']), pct)


if __name__ == '__main__':
    unittest.main()
