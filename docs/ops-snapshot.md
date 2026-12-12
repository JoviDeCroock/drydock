# Ops snapshot

The operator-only snapshot captures aggregate D1 metrics in a timestamped JSON report outside the repository. **Authority:** internal. **Owner:** `scripts/ops-snapshot.mjs`.

## At a glance

| Thing | Owner file | Who may call / trigger | Pinned by (test) |
| --- | --- | --- | --- |
| Aggregate snapshot | `scripts/ops-snapshot.mjs` | Operator with local Wrangler auth; never verify or CI | `test/ops-snapshot.test.mjs`, `test/report-view-verdict.test.ts` |

## Contract

| Command | Result |
| --- | --- |
| `pnpm run ops:snapshot` | Production D1 via `wrangler d1 execute staged-publish-review --remote --json`; requires local Wrangler login |
| `pnpm run ops:snapshot -- --local --database <name> --config <path> --persist-to <path>` | Same queries against local Wrangler D1, such as e2e storage; validates SQL without production access |

| Output / query | Contract |
| --- | --- |
| Destination | Timestamped JSON in `~/.drydock-ops/snapshots/`; `DRYDOCK_OPS_DIR` overrides the base directory |
| Time window | Last 14 days for scan volume by day and event type; `FOURTEEN_DAYS_SQL` in `scripts/ops-snapshot.mjs` |
| Scan aggregates | Source, status, finding-count buckets, release-risk buckets and failed-scan error codes |
| Gate aggregates | Workflow-gate decisions by outcome |
| Report opened before publication | `published_staged_reviews_opened_before_publication`: completed, non-superseded staged reviews with evidence of publication, grouped by `decided` (a Drydock decision was recorded, at any time), `publicationEvidence`, `reviewReady`, and `openedBeforePublication` (`opened` / `not_opened` / `unknown`; rule in [product analytics](./product-analytics.md#report-views)) |
| `publicationEvidence` | `npm_publish_time` (publication monitor's `registry_published_at`) or `version_status` (only bounds publication from above) |
| `reviewReady` | `before` / `after`: whether the review completed before publication, known only with npm's publication time; otherwise `unknown`, since a version status is read only after the review completes |
| Opened share | `opened / (opened + not_opened)` per `decided` group; report `unknown` beside it, never folded into either side. Read `reviewReady = after` as a report that did not exist yet, not one nobody opened. "Opened" means a member loaded the report, not that anyone reviewed the release |
| Per-rule counts | Unavailable in D1: findings live in R2 `report.json`; requires R2-side aggregation |

## Invariants

1. Queries/results contain no organization, user, package, stage, repository or email identifiers; public ops-loop issues require unattributable aggregates (`assertAggregateOnly`, `assertRowShape` in `scripts/ops-snapshot.mjs`).
2. Every SQL statement passes a forbidden-column check and every result row passes its declared-column allowlist (`test/ops-snapshot.test.mjs`).
3. Output must never resolve inside the repository, including with `DRYDOCK_OPS_DIR` (`resolveSnapshotDir` in `scripts/ops-snapshot.mjs`).
4. Queries touch no credential/token columns; normal progress output contains only query names, row counts and output path (`scripts/ops-snapshot.mjs`).
5. `OPENED_BEFORE_PUBLICATION_SQL` is the SQL form of `reportOpenedBeforePublication` in `server/db/scan-views.ts`; `test/report-view-verdict.test.ts` runs both over the same rows.

## Failure modes

| Symptom/condition | Cause | What happens | Fix |
| --- | --- | --- | --- |
| Query/result rejected | Identifier column, nonaggregate SQL or undeclared result column | Snapshot aborts before report write | Keep aggregates only; update query and result allowlist together |
| Output directory rejected | Path resolves inside repository | Script refuses to write | Use default or an external `DRYDOCK_OPS_DIR` |
| Remote D1 fails | Missing Wrangler auth/access | No report written | Authenticate locally or validate with `--local` |

## Change checklist

- If queries/output change → keep aggregate-only guards and external destination; run `pnpm exec vitest run --project node test/ops-snapshot.test.mjs`.
- If the report-opened rule changes → change `server/db/scan-views.ts` and `OPENED_BEFORE_PUBLICATION_SQL` together; run `pnpm exec vitest run --project node test/report-view-verdict.test.ts`.
- If finding-level metrics are needed → use verified R2 reports; see [artifact storage](./artifact-storage.md).

## Release review and dependency pilot

For a separate count of adoption and dependency coverage over the last 28 complete UTC days,
run the fixed [pilot query](../scripts/ops-review-pilot.sql) from the repository root.
It groups organizations and PRs inside D1 and returns a single row of counts.
Keep the results internal. This report is separate because the standard snapshot forbids
even using identifier columns to group rows. Its guards are unchanged.

```sh
cf d1 query "$DATABASE_ID" --sql="$(cat scripts/ops-review-pilot.sql)"
```

With Wrangler, use `pnpm exec wrangler d1 execute staged-publish-review --remote --file scripts/ops-review-pilot.sql`.
The [pilot tests](../test/ops-review-pilot.test.mjs) run the same query on local SQLite fixtures in read-only mode.

- **Staging.** `staging_orgs` counts organizations with a completed manual or discovered
  staged review in the window. `first_staging_orgs` restricts this to the first completion
  on record. `repeat_deciding_orgs` requires reports loaded by decision time on at least
  two UTC decision dates for those reviews within the window. `first_then_repeat_orgs`
  is the intersection of first and repeat. Loads can come from an API client. Recently
  activated organizations have had less time to repeat.
- **PRs.** Count the newest review row created in the window per repository and PR number,
  only if completed with updates. A later empty or failed head displaces the prior result.
  `held_prs` and `approved_prs` use the recorded conclusion at query time, including
  rechecks and approvals. `partial_prs` signals an incomplete file listing or unread input.
  Outside that denominator, `unread_only_prs` counts incomplete inputs with no enumerated
  updates and `held_unread_only_prs` counts how many of those remain held.
  These numbers do not establish whether the check was required, interrupted a merge or
  improved a decision. Ask the reviewer to label interruptions separately.
- **Updates.** `updates` and `held_updates` include all changes counted by the review.
  The remaining breakdown covers only `stored_updates` (up to 500 per review, open holds
  first). An unreviewed verdict reason can remain after approval. `over_cap_updates` includes
  holds marked past the limit even when there was no version pair. `failed_comparisons`
  counts failures and timeouts. New packages have no previous version
  and exclude re-pins. `held_unreviewed`, `held_new_packages` and `held_capability_or_risk`
  count open holds. The last counts install hooks, native binaries, dependencies,
  commands or release risk once per update. Categories can overlap and omit other reasons
  such as age alone.
- **Limits.** Includes internal activity. [Retention](./audit-log.md#retention), deletions
  and reruns change historical counts. The newest retained head can differ from GitHub's
  current head after a force-push. Do not sum overlapping windows.

### Evaluate the check before requiring it

Start with a consenting team and keep its existing checks in place. Confirm the
installation's repository scope before enabling the organization setting.
Leave Drydock out of the required checks while you evaluate it. Results are
still visible on PRs and can affect bots that wait for every check to pass.

Count each eligible bot PR once, including passes. At the first hold, ask the
reviewer what they would have done with their existing checks alone. Record
whether Drydock changed the decision, interrupted a routine update, or lacked
enough evidence to compare the packages. Keep unknown outcomes separate.
Track time spent and sample passes for missed issues. An approval alone cannot
tell you whether the interruption was useful.

Divide routine interruptions by all eligible bot PRs. Report incomplete
coverage and unlabelled outcomes alongside that rate. The
operator counts above
include human PRs and reflect the latest stored state, so they cannot replace
the team's labels. Ask the team whether it wants to keep the check.
