"""Turn a finished weekly draft into a publish-ready data/ snapshot, then audit it.

Replaces the manual copy list that used to be in the refresh PR body. Run from the repo
root after pipeline/run_refresh.py and convert_draft_to_publishable.py:

    python pipeline/publish_snapshot.py --draft-dir draft

Steps (all or nothing; the audit at the end must pass):
  1. data/real_results.json, data/roddy_results.json, data/futures.json and
     data/leading_at.json from the draft,
  2. browser strength files re-derived from team_market_coeffs.json,
  3. charity/philanthropy special markets regenerated from the new scores,
  4. audit_published.audit() on the result.
"""
import argparse
import glob
import json
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))


def latest(pattern):
    matches = sorted(glob.glob(pattern))
    if not matches:
        raise SystemExit('Missing draft file: ' + pattern)
    return matches[-1]


def write_json(path, value, indent=2):
    Path(path).write_text(json.dumps(value, indent=indent) + '\n')


def derive_signals(data_dir):
    coeffs = json.loads((Path(data_dir) / 'team_market_coeffs.json').read_text())
    scale, tc = coeffs['scale'], coeffs['team_coeffs']
    from audit_published import RELEGATION_WEIGHT
    write_json(Path(data_dir) / 'h2h_shift.json',
               {t: round(scale * (c['eliza'] - RELEGATION_WEIGHT * c['relegation_risk']), 3) for t, c in tc.items()})
    write_json(Path(data_dir) / 'h2h_cup_shift.json', {t: round(scale * c['fa_cup'], 3) for t, c in tc.items()})
    write_json(Path(data_dir) / 'h2h_variance_widen.json', {t: c['variance_widen'] for t, c in tc.items()})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--draft-dir', default='draft')
    ap.add_argument('--data-dir', default='data')
    args = ap.parse_args()
    draft, data = Path(args.draft_dir), Path(args.data_dir)

    shutil.copyfile(draft / 'real_results.json', data / 'real_results.json')
    shutil.copyfile(latest(str(draft / 'roddy-results-*.json')), data / 'roddy_results.json')
    shutil.copyfile(draft / 'futures-publishable.json', data / 'futures.json')
    shutil.copyfile(draft / 'leading-at-publishable.json', data / 'leading_at.json')
    derive_signals(args.data_dir)
    subprocess.run([sys.executable, str(HERE / 'regenerate_special_markets.py')], check=True)

    from audit_published import audit
    problems = audit(args.data_dir)
    if problems:
        for problem in problems:
            print('FAIL:', problem)
        raise SystemExit(1)
    print('Snapshot published to data/ and audited: PASS')


if __name__ == '__main__':
    main()
