"""A confirmed Round of 16 draw must control the FA Cup simulation."""
import copy
import json
from pathlib import Path
import sys
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'pipeline'))
import cup_markets

DATA = Path(__file__).resolve().parents[1] / 'data'


class ConfirmedRoundOf16Tests(unittest.TestCase):
    def setUp(self):
        self.roster = json.loads((DATA / 'h2h_divisions.json').read_text())
        self.official = json.loads((DATA / 'official_fa_cup_draw.json').read_text())
        self.teams = [t for group in self.roster.values() for t in group]
        self.history = {t: [60.0 + (i % 7)] for i, t in enumerate(self.teams)}

    def run_model(self, draw):
        _, cup, _ = cup_markets.regenerate_roddy_and_cup(
            self.roster, {}, 1, self.history, n_sim=300, official_cup_draw=draw)
        return {m: {r['team']: r['probability_pct'] for r in rows} for m, rows in cup.items()}

    def test_draw_data_is_complete(self):
        draw = self.official
        self.assertTrue(draw['r16_draw_confirmed'])
        self.assertEqual(len(draw['r16_matches']), 8)
        slots = [t for pair in draw['r16_matches'] for t in pair]
        self.assertEqual(len(set(slots)), 16)
        self.assertEqual(draw['r16_placeholders'], {'REPLAY WINNER': ['JUSTICEFORMOON FC', 'NANISTATE']})

    def test_confirmed_pairs_are_played_as_drawn(self):
        cup = self.run_model(self.official)
        qf = cup['reach_qf_pct']
        for a, b in self.official['r16_matches']:
            if a in qf and b in qf:
                self.assertAlmostEqual(qf[a] + qf[b], 100.0, places=6)
        # The replay tie feeds exactly one Round of 16 slot.
        self.assertAlmostEqual(qf['VICTORYRULES'] + qf['JUSTICEFORMOON FC'] + qf['NANISTATE'], 100.0, places=6)
        self.assertAlmostEqual(sum(cup['reach_qf_pct'].values()), 800.0, places=6)

    def test_bad_draw_is_rejected(self):
        bad = copy.deepcopy(self.official)
        bad['r16_matches'][0][0] = 'KALLO FC'  # entrant appears twice
        with self.assertRaises(ValueError):
            self.run_model(bad)
        bad = copy.deepcopy(self.official)
        bad['r16_placeholders']['REPLAY WINNER'] = ['SAUCE FC', 'CONCEICAO']
        with self.assertRaises(ValueError):
            self.run_model(bad)


if __name__ == '__main__':
    unittest.main()
