"""The one probability -> decimal odds conversion used by every pipeline module.

Mirrors app.js toOdds(): 5% margin, floor 1.005, cap 1001, and near-certain outcomes
(raw odds below 1.0025) are suspended. Rounding is re-clamped to the floor because
1.005 cannot be represented exactly in binary floating point.
"""
MARGIN = 1.05
ODDS_FLOOR = 1.005
ODDS_CAP = 1001
SUSPEND_BELOW = 1.0025


def to_odds(pct):
    """Return {'odds': float|None, 'suspended': bool} for a probability in percent."""
    p = pct / 100
    if p <= 0:
        return {'odds': ODDS_CAP, 'suspended': False}
    raw = 1 / (p * MARGIN)
    if raw < SUSPEND_BELOW:
        return {'odds': None, 'suspended': True}
    raw = max(ODDS_FLOOR, min(raw, ODDS_CAP))
    odds = max(ODDS_FLOOR, min(round(raw, 2), ODDS_CAP))
    return {'odds': odds, 'suspended': False}
