# Measured Codex 0.173 → 0.174 comparison

Verdict: **INSUFFICIENT / REVIEW REQUIRED**. The image client is unchanged.

Two complete captures and comparison took **57.556 seconds**, excluding container
startup and source/client downloads. There are 425 changes and 2333 stale mapping
rows. Direction fingerprints include the recipient's definitions and Bridge
conversion sources, so Codex changes also invalidate incoming directions.
The first page separates sample absence from code changes and lists nine changes
across five manually linked transfer rows; the other 2328 rows are not analyzed.
That annotation is partial, not a completed transfer audit.

| Change                 | Count |
| ---------------------- | ----: |
| analysis:changed       |     2 |
| client:changed         |     2 |
| coverage:changed       |     1 |
| definition:changed     |    12 |
| evidence:changed       |    28 |
| field:added            |    16 |
| field:changed          |    25 |
| field:removed          |     8 |
| observed-field:removed |   233 |
| observed-type:removed  |     6 |
| source:added           |     2 |
| source:changed         |    80 |
| type:added             |     5 |
| type:removed           |     5 |

The 233 observed-field and six observed-type removals reflect unmatched corpus,
not proven format deletions. Source changes conservatively invalidate dependent
directions; the report does not claim 2333 independent semantic changes.

The baseline inventory (roots / fields, including enum values) is Claude
116 / 368, Codex 1059 / 2405, Antigravity 1158 / 6790. Antigravity has 119 step
enum values; compared with the repository 1.5.20 map, CONFIG (141) and
UNSPECIFIED (0) are additional, with no removed values. Five legacy payload
branches are retained separately.

All translation decisions are unreviewed. The seven required scenarios are
not matched across versions: Claude/Codex baseline have only message, tool-result
and image; Antigravity evidence has an unknown client version, and Codex 0.174
has no matching-version corpus. Empty structural changes would still fail.

[Full generated source / field / dependent-row report](codex-0.173-to-0.174.md).
The report includes before/after definitions, source hashes, all dependent rows,
coverage failures, six unverified directions, and separate replay/rollback status.
