import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";

const sql = readFileSync(new URL("../scripts/ops-review-pilot.sql", import.meta.url), "utf8");
let db;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE scans (
      organization_id TEXT, source TEXT, status TEXT, completed_at INTEGER,
      decision TEXT, decided_at INTEGER, report_first_viewed_at INTEGER
    );
    CREATE TABLE dependency_reviews (
      repository_id INTEGER, pull_number INTEGER, status TEXT, conclusion TEXT,
      created_at INTEGER, bump_count INTEGER, held_count INTEGER, bumps_json TEXT,
      listing_complete INTEGER DEFAULT 1, unread_lockfiles_json TEXT DEFAULT '[]'
    );
  `);
});
afterEach(() => db.close());

function report() {
  db.exec("PRAGMA query_only = ON");
  const rows = db.prepare(sql).all();
  expect(rows).toHaveLength(1);
  expect(Object.values(rows[0]).every((n) => Number.isSafeInteger(n) && n >= 0)).toBe(true);
  return rows[0];
}

it("returns a single row of zero counts even before adoption", () => {
  expect(Object.values(report()).every((n) => n === 0)).toBe(true);
});

it("distinguishes first staged organizations and repeat days with a report load by decision time", () => {
  const { today } = db.prepare("SELECT unixepoch('now','start of day') * 1000 AS today").get();
  const day = 86_400_000;
  const insert = db.prepare("INSERT INTO scans VALUES (?, ?, 'complete', ?, 'publish', ?, ?)");
  const stage = (org, days, source = "manual", viewed = true) => {
    const time = today - days * day;
    insert.run(org, source, time, time + 20, viewed ? time + 10 : null);
  };
  stage("existing", 29);
  stage("existing", 28, "auto_discovery");
  stage("existing", 1);
  stage("new", 29, "published");
  stage("new", 2);
  stage("new", 1);
  stage("one-day", 5);
  stage("one-day", 5);
  stage("one-day", 1, "manual", false);
  stage("one-day", 0);
  stage("old", 29);
  stage("gate", 1, "workflow_gate");
  stage(null, 1);
  expect(report()).toMatchObject({
    staging_orgs: 3,
    first_staging_orgs: 2,
    repeat_deciding_orgs: 2,
    first_then_repeat_orgs: 1,
  });
});

it("counts the newest head per PR, preserving approval, coverage and bounded storage distinctions", () => {
  const insert = db.prepare(`INSERT INTO dependency_reviews
    (repository_id, pull_number, status, conclusion, created_at, bump_count, held_count, bumps_json)
    VALUES (?, ?, ?, ?, unixepoch('now', 'start of day', '-1 day') * 1000, ?, ?, ?)`);
  const item = (verdict, bump = { fromVersion: "1" }, approved = false) => ({
    bump,
    verdict,
    approved,
  });
  const held = { status: "hold", reasons: ["dependency-added", "release-risk"] };
  const old = JSON.stringify([item(held)]);
  for (const pull of [1, 2, 3]) insert.run(901, pull, "completed", "held", 1, 1, old);
  insert.run(
    901,
    1,
    "completed",
    "held",
    501,
    3,
    JSON.stringify([
      item(held),
      item({ status: "hold", reasons: ["young-package"], unreviewed: "over-cap" }),
      item(
        { status: "hold", reasons: ["young-package"], pastReviewLimit: true },
        { fromVersion: null },
      ),
      item({ status: "new-package" }, { fromVersion: null, repinned: true }),
      item({ status: "unreviewed", unreviewed: "failed" }),
    ]),
  );
  insert.run(901, 2, "failed", null, 0, 0, null);
  insert.run(901, 3, "completed", "clear", 0, 0, "[]");
  insert.run(902, 1, "completed", "approved", 1, 0, JSON.stringify([item(held, undefined, true)]));
  db.exec("UPDATE dependency_reviews SET listing_complete = 0 WHERE repository_id = 902");
  insert.run(903, 1, "completed", "held", 0, 0, "[]");
  insert.run(903, 2, "completed", "approved", 0, 0, "[]");
  db.exec("UPDATE dependency_reviews SET unread_lockfiles_json = '[1]' WHERE repository_id = 903");
  expect(report()).toEqual({
    staging_orgs: 0,
    first_staging_orgs: 0,
    repeat_deciding_orgs: 0,
    first_then_repeat_orgs: 0,
    dependency_repos: 2,
    dependency_prs: 2,
    held_prs: 1,
    approved_prs: 1,
    partial_prs: 1,
    unread_only_prs: 2,
    held_unread_only_prs: 1,
    updates: 502,
    held_updates: 3,
    stored_updates: 6,
    unreviewed_updates: 2,
    over_cap_updates: 2,
    failed_comparisons: 1,
    new_packages: 1,
    held_unreviewed: 1,
    held_new_packages: 1,
    held_capability_or_risk: 1,
  });
});
