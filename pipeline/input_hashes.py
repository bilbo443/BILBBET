"""Fingerprints of the non-score inputs every published market depends on.

Futures and special markets record these when they are generated. The audit
(pipeline/audit_published.py) recomputes them and fails if any input has changed
since, which is how a market built before a draw, a coefficient override, a
strength-tier change or a roster change is caught instead of being found by hand.
"""
import hashlib
import json
from pathlib import Path

# name -> files (relative to the data dir) whose content feeds the markets
FUTURES_INPUTS = {
    'coefficients': ['team_market_coeffs.json', 'team_coefficient_overrides.json'],
    'strength_tiers': ['team_strength_tiers.json'],
    'roster': ['h2h_divisions.json', 'h2h_schedule.json', 'admin_teams.json'],
    'fa_cup_draw': ['official_fa_cup_draw.json'],
    'ecl_draw': ['official_ecl_draw.json'],
    'history': ['roddy_history.json'],
}
SPECIAL_INPUTS = ['coefficients', 'strength_tiers', 'roster', 'history']


def _digest(data_dir, files):
    h = hashlib.sha256()
    for name in files:
        path = Path(data_dir) / name
        h.update(name.encode())
        if path.exists():
            h.update(json.dumps(json.loads(path.read_text()), sort_keys=True, separators=(',', ':')).encode())
        else:
            h.update(b'<missing>')
    return h.hexdigest()[:16]


def input_hashes(data_dir='data', names=None):
    return {name: _digest(data_dir, files) for name, files in FUTURES_INPUTS.items() if names is None or name in names}


def scores_hash(league):
    snapshot = [[t, league.get(t)] for t in sorted(league)]
    return hashlib.sha256(json.dumps(snapshot, separators=(',', ':')).encode()).hexdigest()[:16]
