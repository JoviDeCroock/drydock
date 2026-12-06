# Release checks

Packaging-correctness notes about what changed in an npm release: a declared type file the tarball does not contain, a `files` entry that stopped matching, a license that disappeared, test files that started shipping. **Authority:** advisory. **Owner:** `server/lib/release-checks.ts` (contract), `server/lib/ecosystems/npm/release-checks.ts` (npm checks).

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
| `declared-path-missing` | `types`, `typings`, `module`, or an `exports` type condition points to a file the tarball does not contain (TypeScript lookup: `.ts`/`.tsx`/`.d.ts` extensions, directory index, `.js`→`.ts`/`.d.ts` and `.mjs`→`.mts`/`.d.mts` substitution); a reachable `exports` pattern maps into a directory with no files (only standard conditions such as `import`/`require`/`node`/`browser`/`types` count; custom ones like `@nx/nx-source` or `development` are skipped, as are conditions after `default` and fallbacks after the first valid target) | The path is a `main`/`bin`/runtime `exports` target (`package-json.entrypoint-missing` owns it); a `types` directory with its own `package.json`; `typesVersions` is set (type paths only); no `package.json` in the tarball; the previous version already had the same note (long-standing) |
| `files-entry-unmatched` | A literal `files` entry (root-anchored `/dist` reads as `dist`) matched files in the previous version and matches nothing now (or, with no baseline, matches nothing) | Globs and negations; an entry the previous version also left empty |
| `root-file-removed` | The previous version had a root LICENSE/LICENCE/COPYING or README and this release has none | No baseline |
| `bin-missing-shebang` | A sampled text `bin` target that is JavaScript (`.js`/`.mjs`/`.cjs`, or extensionless and not opening with `#`) does not start with `#!` | `binary`-flagged or unsampled targets; `.cmd`/`.bat`/`.exe`/`.ps1`; a missing target; an extensionless shell script opening with a `#` comment; the previous version already had the same note. The parser drops a UTF-8 BOM, so a BOM before `#!` (which npm does not treat as a shebang) is not caught |
| `unexpected-file-added` | A newly added path (every path on a first release) is test files, coverage output, editor/CI config, `.DS_Store`/AppleDouble `._*`, `*.tsbuildinfo`, a nested `.tgz`, `npm-debug.log` or `*.orig`; one note per directory | Already shipped by the previous version, or the previous version already shipped files in the same group (more tests in an existing `test/`); under `node_modules/`; covered by a literal `files` entry; a declared `main`/`bin`/`exports`/`module`/`types` target; test-shaped files in a package whose name says it is test tooling |

| Boundary / shape | Contract |
| --- | --- |
| Input | Paths, sizes, both manifest summaries, the raw staged and baseline `package.json` text (`typings`, `typesVersions` only; without the baseline text nothing declared counts as long-standing), and the first bytes of `bin` targets; never executes or imports package code |
| Output | `detail` is a server-written sentence that never quotes manifest or file text; paths are stripped of control/bidi characters, redacted with `redactJson`, then clipped to 256 characters; at most 20 notes, the rest counted in `omitted` |
| Failure | A runner exception records `null` and emits `scan.release_checks.failed`; the scan completes |
| Storage | `summary.releaseChecks` in `summaryJson` and `releaseChecks` in the R2 report payload |
| Report | Optional `releaseChecks` in `drydock.report.v2`; `null` for older and non-npm scans |
| Analytics | Count on `scan.completed` (fourth double), including omitted notes |
| UI | "Packaging" section above the diff, only when there is a note; paths in the diff open the file |

## Invariants

1. Release checks never change findings, risk, release memory, AI review input, or a gate decision (`server/lib/scan/pipeline-phases.ts`).
2. Every reader re-validates persisted data through `normalizeReleaseChecks`; unknown IDs are dropped (`server/lib/release-checks.ts`).
3. No check notes a path a deterministic finding already cites (`findingPaths`), and the filter runs before the cap.
4. `RELEASE_CHECKS_VERSION` is independent of `DETERMINISTIC_RULES_VERSION`.
5. Output is stripped of control characters, then redacted over each full path, then clipped (`buildReleaseChecks`), so clipping cannot cut a credential's delimiter out from under the redactor.

## Change checklist

| If you change | Also update | Run |
| --- | --- | --- |
| A check or its quiet cases | The table above, a benign case in `test/npm-release-checks.test.ts` | `pnpm run test:node -- npm-release-checks`, then `pnpm run eval:npm-sweep` (its report lists every note on real release pairs) |
| The persisted shape | `RELEASE_CHECKS_VERSION`, `normalizeReleaseChecks`, this doc | `pnpm run test:node -- release-checks`, `pnpm run test:workers -- scan-report-export` |
| A new ecosystem | Its adapter's `releaseChecks`, the table above | That ecosystem's tests |

Not covered in v1: semver and API-surface changes, `engines`, sourcemap `sourcesContent`, `/diff`, published-pair reviews, PyPI and VS Code.
