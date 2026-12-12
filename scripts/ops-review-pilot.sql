-- Operator-only, one counts-only row for the preceding 28 complete UTC days.
-- Group and partition inside D1. Never select identifiers or JSON in the result.
WITH bounds AS (
  SELECT unixepoch('now', 'start of day', '-28 days') * 1000 AS since,
         unixepoch('now', 'start of day') * 1000 AS until
),
stagers AS (
  -- Keep older scans for the first-ever test. A report fetch can be automated.
  SELECT MIN(completed_at) >= since AS first_stage,
         COUNT(DISTINCT CASE
           WHEN completed_at >= since AND decided_at < until
             AND decision IS NOT NULL AND report_first_viewed_at <= decided_at
           THEN date(decided_at / 1000, 'unixepoch') END) AS decision_days
  FROM scans CROSS JOIN bounds
  WHERE source IN ('manual', 'auto_discovery') AND status = 'complete'
    AND organization_id IS NOT NULL AND completed_at < until
  GROUP BY organization_id
  HAVING MAX(completed_at) >= since
),
heads AS (
  -- Rank before filtering. A newer empty or failed review retires an old hold.
  SELECT repository_id, status, conclusion, bump_count, held_count, bumps_json,
         listing_complete, unread_lockfiles_json,
         ROW_NUMBER() OVER (
           PARTITION BY repository_id, pull_number ORDER BY created_at DESC, rowid DESC
         ) AS recency
  FROM dependency_reviews CROSS JOIN bounds
  WHERE created_at >= since AND created_at < until
),
completed AS (
  SELECT repository_id, conclusion, bump_count, held_count, bumps_json,
         NOT listing_complete OR json_array_length(unread_lockfiles_json) > 0 AS partial
  FROM heads WHERE recency = 1 AND status = 'completed'
),
prs AS (
  SELECT * FROM completed WHERE bump_count > 0
),
details AS (
  SELECT json_extract(b.value, '$.verdict.unreviewed') AS unread,
         json_extract(b.value, '$.verdict.status') = 'hold'
           AND json_extract(b.value, '$.verdict.pastReviewLimit') AS past_limit,
         json_extract(b.value, '$.verdict.status') = 'hold'
           AND NOT coalesce(json_extract(b.value, '$.approved'), 0) AS held,
         json_type(b.value, '$.bump.fromVersion') = 'null'
           AND NOT coalesce(json_extract(b.value, '$.bump.repinned'), 0) AS added,
         EXISTS (
           SELECT 1 FROM json_each(b.value, '$.verdict.reasons')
           WHERE value IN ('install-script-added', 'install-script-changed', 'native-binary-added',
                           'dependency-added', 'bin-command-added', 'release-risk')
         ) AS capability_or_risk
  FROM prs, json_each(prs.bumps_json) AS b
)
SELECT
  (SELECT COUNT(*) FROM stagers) AS staging_orgs,
  (SELECT COUNT(*) FROM stagers WHERE first_stage) AS first_staging_orgs,
  (SELECT COUNT(*) FROM stagers WHERE decision_days >= 2) AS repeat_deciding_orgs,
  (SELECT COUNT(*) FROM stagers WHERE first_stage AND decision_days >= 2) AS first_then_repeat_orgs,
  (SELECT COUNT(DISTINCT repository_id) FROM prs) AS dependency_repos,
  (SELECT COUNT(*) FROM prs) AS dependency_prs,
  (SELECT COUNT(*) FROM prs WHERE conclusion = 'held') AS held_prs,
  (SELECT COUNT(*) FROM prs WHERE conclusion = 'approved') AS approved_prs,
  (SELECT COUNT(*) FROM prs WHERE partial) AS partial_prs,
  (SELECT COUNT(*) FROM completed WHERE bump_count = 0 AND partial) AS unread_only_prs,
  (SELECT COUNT(*) FROM completed WHERE bump_count = 0 AND partial AND conclusion = 'held') AS held_unread_only_prs,
  (SELECT coalesce(SUM(bump_count), 0) FROM prs) AS updates,
  (SELECT coalesce(SUM(held_count), 0) FROM prs) AS held_updates,
  COUNT(*) AS stored_updates,
  COUNT(unread) AS unreviewed_updates,
  COUNT(*) FILTER (WHERE unread = 'over-cap' OR past_limit) AS over_cap_updates,
  COUNT(*) FILTER (WHERE unread IN ('failed', 'timed-out')) AS failed_comparisons,
  COUNT(*) FILTER (WHERE added) AS new_packages,
  COUNT(*) FILTER (WHERE held AND unread IS NOT NULL) AS held_unreviewed,
  COUNT(*) FILTER (WHERE held AND added) AS held_new_packages,
  COUNT(*) FILTER (WHERE held AND capability_or_risk) AS held_capability_or_risk
FROM details;
