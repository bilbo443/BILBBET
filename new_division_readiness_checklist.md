Division 3 expansion readiness (2026–27)
The roster freeze date (9 October 2026) has passed; see `data/roster_rules.json`. Later roster changes, such as withdrawals and promotions, still need the steps below. Division 3A and 3B may each reach 16 before a move to three conferences of 12–20 teams each. No Division 4 is planned.
Implemented in this working copy
[x] Allow Division 3C and variable conference sizes through the roster rules and roster sync.
[x] Schedule regular-season Division 2/3 fixtures in matchweeks 2–23 only; reserve matchweeks 24–26 for separate conference finals. Division 1 plays matchweeks 1–26 without finals.
[x] Stop requiring balanced home-and-away fixtures; pair the remaining real team against AVERAGE TEAM each round. Its score is the conference arithmetic mean after all real scores arrive.
[x] Enter finals by conference and actual matchweek, rejecting teams from another conference.
[x] Suspend outdated promotion odds and disable new preseason promotion picks until the rules are confirmed.
[x] Keep the extra FA Cup round conditional on more than 62 teams.
Open before publication
[ ] Reconcile `admin_teams.json` with the live roster, particularly any active teams absent from the current 66-team `h2h_divisions.json` (D1 14, 2A 12, 2B 12, 3A 14, 3B 14); verify division assignments for teams that moved.
[ ] Confirm 13–15 team finals sizes, the expected eight for 16–20 teams, bracket and seeding, automatic and finals promotion places, and how the next eligible table finisher inherits a place.
[ ] Obtain and import the official regular-season fixture CSV. The generated schedule is provisional.
[ ] Confirm the actual Division 2 and 3 conference finals fixtures in matchweeks 24–26 and enter them in the app.
[ ] Rebuild/review `leading_at.json`, `special_markets.json`, history/coefficients and futures after roster changes. Existing market data can lag behind the current roster.
[ ] Set the FA Cup preliminary date and review its draw if the roster exceeds 62.
[ ] Update the freeze date and roster rules for every later season.
