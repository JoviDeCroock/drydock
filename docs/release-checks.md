# Release checks

Packaging-correctness notes about an npm release: a declared type file the tarball does not contain, a `files` entry that stopped matching, a license that disappeared, test files that started shipping. **Authority:** advisory. **Owner:** `server/lib/release-checks.ts` (contract), `server/lib/ecosystems/npm/release-checks.ts` (npm checks).

They exist because security findings are rare on an ordinary release and packaging mistakes are not. They are not findings: no severity, no rule ID, and they never reach risk scoring, release memory, AI review, a workflow-gate decision, badges, or detection evals.

## At a glance

| Thing | Owner file | Who may call / trigger | Pinned by (test) |
| --- | --- | --- | --- |
| Contract, bounds, read normalizer | `server/lib/release-checks.ts` | Pipeline, report export, scan detail UI | `test/release-checks.test.ts` |
| npm checks | `server/lib/ecosystems/npm/release-checks.ts` | `PackageAdapter.releaseChecks` on the npm staged and npm gate adapters | `test/npm-release-checks.test.ts` |
| Pipeline run | `runReleaseChecks` in `server/lib/scan/pipeline-phases.ts` | `analyzeRelease`, after deterministic findings, before raw artifacts are released | `test/scan-pipeline.test.mjs` |
| Persistence and export | `persistResults`, `server/lib/scan/report-export.ts` | Completed scans | `test/workers/scan-report-export.test.ts` |
| UI | `src/pages/Dashboard/ScanDetail/PackagingNotes.tsx` | Scan detail, above the diff | — |

## Contract

```ts
interface ReleaseChecks {
  version: 1;
  baselineCompared: boolean; // false: first release, no baseline, or comparison skipped
  checks: Array<{ id: ReleaseCheckId; path: string; detail: string }>;
  omitted: number; // notes past the cap
}
```

| Check | Fires when | Stays quiet when |
| --- | --- | --- |
| `declared-path-missing` | `types`, `typings`, `module`, or an `exports` type condition points to a file the tarball does not contain (TypeScript-style extension and index lookup); an `exports` pattern maps into a directory with no files | The path is a `main`/`bin`/runtime `exports` target (`package-json.entrypoint-missing` owns it); `typesVersions` is set (type paths only); no `package.json` in the tarball |
| `files-entry-unmatched` | A literal `files` entry matched files in the previous version and matches nothing now (or, with no baseline, matches nothing) | Globs and negations; an entry the previous version also left empty |
| `root-file-removed` | The previous version had a root LICENSE/LICENCE/COPYING or README and this release has none | No baseline |
| `bin-missing-shebang` | A sampled text `bin` target does not start with `#!` (a leading BOM is ignored) | Binary or unsampled targets; `.cmd`/`.bat`/`.exe`/`.ps1`; a missing target |
| `unexpected-file-added` | A newly added path (every path on a first release) is test files, coverage output, editor/CI config, `.DS_Store`/AppleDouble `._*`, `*.tsbuildinfo`, a nested `.tgz`, `npm-debug.log` or `*.orig`; one note per directory | Already shipped by the previous version; under `node_modules/`; covered by a literal `files` entry; a deterministic finding cites the path; test-shaped files in a package whose name says it is test tooling |

| Boundary / shape | Contract |
| --- | --- |
| Input | Paths, sizes, both manifest summaries, raw staged manifest text (`typings`, `typesVersions` only), and the first bytes of `bin` targets; never executes or imports package code |
| Output | `detail` is a server-written sentence that never quotes manifest or file text; paths are stripped of control/bidi characters and clipped to 256 characters; at most 20 notes, the rest counted in `omitted`; passed through `redactJson` |
| Failure | A runner exception records `null` and emits `scan.release_checks.failed`; the scan completes |
| Storage | `summary.releaseChecks` in `summaryJson` and `releaseChecks` in the R2 report payload |
| Report | Optional `releaseChecks` in `drydock.report.v2`; `null` for older and non-npm scans |
| Analytics | Count on `scan.completed` (fourth double), including omitted notes |
| UI | "Packaging" section above the diff, only when there is a note; paths in the diff open the file |

## Invariants

1. Release checks never change findings, risk, release memory, AI review input, or a gate decision (`server/lib/scan/pipeline-phases.ts`).
2. Every reader re-validates persisted data through `normalizeReleaseChecks`; unknown IDs are dropped (`server/lib/release-checks.ts`).
3. A note never repeats a path a deterministic finding already cites (`findingPaths`).
4. `RELEASE_CHECKS_VERSION` is independent of `DETERMINISTIC_RULES_VERSION`.

## Change checklist

| If you change | Also update | Run |
| --- | --- | --- |
| A check or its quiet cases | The table above, a benign case in `test/npm-release-checks.test.ts` | `pnpm run test:node -- npm-release-checks` |
| The persisted shape | `RELEASE_CHECKS_VERSION`, `normalizeReleaseChecks`, this doc | `pnpm run test:node -- release-checks`, `pnpm run test:workers -- scan-report-export` |
| A new ecosystem | Its adapter's `releaseChecks`, the table above | That ecosystem's tests |

Not covered in v1: semver and API-surface changes, `engines`, sourcemap `sourcesContent`, `/diff`, published-pair reviews, PyPI and VS Code.
