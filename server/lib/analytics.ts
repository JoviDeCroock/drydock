// Product analytics: the event vocabulary, the positional Analytics Engine
// encoding, and the sink. This is product code, not a platform primitive, so
// it lives beside the other lib modules and keeps platform/ domain-free.
// Never add PII or package evidence.
import { emitOperationalEvent } from "./platform/observability";

export const PUBLIC_DIFF_CLIENTS = ["dependency-pr", "cli", "mcp"] as const;
export type PublicDiffClient = (typeof PUBLIC_DIFF_CLIENTS)[number] | "other";

export type AnalyticsEvent =
  | {
      name: "publication.discrepancy";
      organizationId: string;
      ecosystem: string;
      status: string;
      /** The observation's reason code, or "" when it has none. */
      reason: string;
    }
  | {
      name: "scan.queued";
      organizationId: string;
      ecosystem: string;
      source: string;
    }
  | {
      name: "scan.completed";
      organizationId: string;
      ecosystem: string;
      source: string;
      releaseRisk: string;
      artifactRisk: string;
      contextRisk: string;
      durationMs: number;
      ruleFindingCount: number;
      aiFindingCount: number;
      releaseCheckCount: number;
    }
  | {
      name: "scan.failed";
      organizationId: string;
      ecosystem: string;
      source: string;
      code: string;
      durationMs: number;
    }
  | {
      name: "scan.discarded";
      organizationId: string;
      ecosystem: string;
      source: string;
      reason: string;
      durationMs: number;
    }
  | {
      name: "scan.decided";
      organizationId: string;
      ecosystem: string;
      decision: string;
      releaseRisk: string;
      artifactRisk: string;
      /** `batch` when one action approved several staged reviews. */
      via: "single" | "batch";
      timeToDecisionMs: number;
    }
  | {
      /**
       * The first recorded load of a completed review's report by an
       * organization member, once per scan. Opened, not reviewed.
       */
      name: "scan.viewed";
      organizationId: string;
      ecosystem: string;
      source: string;
      /** `web`, or `notification` for a landing from an email or Slack link. */
      surface: string;
      /** npm's last known version status at that moment, `superseded`, or `none`. */
      registryStatus: string;
      decided: "decided" | "undecided";
      /** From review completion to the first view: a human wait, like `scan.decided`. */
      sinceCompletionMs: number;
    }
  | {
      name: "ai_review.finished";
      organizationId: string;
      ecosystem: string;
      status: string;
      model: string;
      reviewerVersion: string;
      durationMs: number;
      findingCount: number;
      steps: number;
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
      totalTokens: number;
    }
  | {
      name: "ai_review.attempted";
      ecosystem: string;
      model: string;
      reviewerVersion: string;
      outcome: string;
      action: string;
      durationMs: number;
      attempt: number;
      steps: number;
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
      totalTokens: number;
      changedFiles: number;
      changedFilesFullyShown: number;
      requiredPaths: number;
      requiredPathsUnread: number;
      coverageRejections: number;
      evidenceChars: number;
      coverageReadChars: number;
    }
  | {
      name: "ai_review.decided";
      organizationId: string;
      ecosystem: string;
      decision: string;
      status: string;
      releaseAssessment: string;
      model: string;
      reviewerVersion: string;
    }
  | {
      name: "injection_screen.finished";
      organizationId: string;
      ecosystem: string;
      status: string;
      reason: string;
      model: string;
      screenVersion: string;
      durationMs: number;
      spansScreened: number;
      findingCount: number;
      inputTokens: number;
    }
  | {
      name: "npm_connection.validated";
      organizationId: string;
      outcome: string;
    }
  | {
      name: "user.signed_up";
      method: string;
      outcome: string;
    }
  | {
      name: "organization.created";
      organizationId: string;
    }
  | {
      name: "integration.connected";
      organizationId: string;
      kind: string;
      outcome: string;
    }
  | {
      name: "workflow_gate.opened";
      organizationId: string;
    }
  | {
      name: "workflow_gate.reviewed";
      organizationId: string;
      recommendation: string;
      timeoutState: string;
      durationMs: number;
      packageCount: number;
    }
  | {
      name: "workflow_gate.decided";
      organizationId: string;
      surface: string;
      decision: string;
      packageCount: number;
    }
  | {
      name: "dependency_review.completed";
      organizationId: string;
      conclusion: string;
      bumpCount: number;
      heldCount: number;
      durationMs: number;
    }
  | {
      name: "dependency_review.approved";
      organizationId: string;
      approvedCount: number;
    }
  | {
      /**
       * One badge *serve*, never an impression. A README badge is fetched by
       * shields.io and, on GitHub, by Camo before it — and this Worker caches
       * for 300s per colo on top of that — so a recorded event means a proxy
       * refreshed its copy, not that a person looked. It is a lower bound on
       * distribution breadth and a fine relative signal; it is not a view
       * count and must never be reported as one.
       */
      name: "badge.served";
      ecosystem: string;
      /**
       * Only when a review actually answered. The endpoint replies
       * `not reviewed` for any name at all, so recording the requested string
       * would put unbounded attacker-chosen values into the dataset.
       */
      packageName: string;
      /** The dist-tag, under the same rule as `packageName`: empty unless a review answered. */
      tag: string;
      /**
       * What the badge said: approved / blocked / reviewed / superseded /
       * superseded_blocked / superseded_unapproved / not_reviewed.
       */
      outcome: string;
      /**
       * Which route answered: `default` (no opt-in), `listed`, or
       * `post_release` (a publisher's guarded decision after release); empty
       * when none did.
       */
      route: string;
    }
  | {
      name: "public_diff.setup_requested";
      setup: "npm" | "pypi" | "renovate" | "dependabot";
      action: "register" | "guide";
    }
  | {
      name: "public_diff.viewed";
      ecosystem: string;
      packageName: string;
      cache: string;
      risk: string;
      /**
       * `dependency-pr` when the dependency-PR comment workflow fetched the
       * pair from CI, `cli`/`mcp` for the Drydock CLI and the hosted MCP
       * tools, `other` otherwise (the browser /diff page). Self-reported by
       * the caller, so it separates traffic shapes; it is not an authority.
       */
      client: PublicDiffClient;
      durationMs: number;
    };

export const ANALYTICS_EVENT_NAMES = [
  "publication.discrepancy",
  "scan.queued",
  "scan.completed",
  "scan.failed",
  "scan.discarded",
  "scan.decided",
  "scan.viewed",
  "ai_review.finished",
  "ai_review.attempted",
  "ai_review.decided",
  "injection_screen.finished",
  "npm_connection.validated",
  "public_diff.viewed",
  "public_diff.setup_requested",
  "badge.served",
  "user.signed_up",
  "organization.created",
  "integration.connected",
  "workflow_gate.opened",
  "workflow_gate.reviewed",
  "workflow_gate.decided",
  "dependency_review.completed",
  "dependency_review.approved",
] as const;

type AssertExtends<A extends B, B> = A;
type _EveryEventIsListed = AssertExtends<
  AnalyticsEvent["name"],
  (typeof ANALYTICS_EVENT_NAMES)[number]
>;
type _EveryListedNameExists = AssertExtends<
  (typeof ANALYTICS_EVENT_NAMES)[number],
  AnalyticsEvent["name"]
>;

// Bump when positional mappings change. Never add PII or package evidence.
export const ANALYTICS_SCHEMA_VERSION = "1";

export function recordProductEvent(
  env: Pick<Cloudflare.Env, "PRODUCT_ANALYTICS"> | undefined,
  event: AnalyticsEvent,
): void {
  const dataset = env?.PRODUCT_ANALYTICS;
  if (!dataset) return;
  try {
    dataset.writeDataPoint(toDataPoint(event));
  } catch (err) {
    emitOperationalEvent("warn", "analytics.write_failed", {
      event: event.name,
      error: err instanceof Error ? err.name : typeof err,
    });
  }
}

// Analytics Engine columns are positional; changing this mapping requires a schema bump.
function toDataPoint(event: AnalyticsEvent): AnalyticsEngineDataPoint {
  const base = (
    organizationId: string,
    ecosystem: string,
    blobs: string[],
    doubles: number[],
  ): AnalyticsEngineDataPoint => ({
    indexes: [event.name],
    blobs: [ANALYTICS_SCHEMA_VERSION, event.name, organizationId, ecosystem, ...blobs],
    doubles,
  });

  switch (event.name) {
    case "publication.discrepancy":
      return base(event.organizationId, event.ecosystem, [event.status, event.reason], [0]);
    case "scan.queued":
      return base(event.organizationId, event.ecosystem, [event.source], [0]);
    case "scan.completed":
      return base(
        event.organizationId,
        event.ecosystem,
        [event.source, event.releaseRisk, event.artifactRisk, event.contextRisk],
        [event.durationMs, event.ruleFindingCount, event.aiFindingCount, event.releaseCheckCount],
      );
    case "scan.failed":
      return base(
        event.organizationId,
        event.ecosystem,
        [event.source, event.code],
        [event.durationMs],
      );
    case "scan.discarded":
      return base(
        event.organizationId,
        event.ecosystem,
        [event.source, event.reason],
        [event.durationMs],
      );
    case "scan.decided":
      return base(
        event.organizationId,
        event.ecosystem,
        [event.decision, event.releaseRisk, event.artifactRisk, event.via],
        [event.timeToDecisionMs],
      );
    case "scan.viewed":
      return base(
        event.organizationId,
        event.ecosystem,
        [event.source, event.surface, event.registryStatus, event.decided],
        [event.sinceCompletionMs],
      );
    case "ai_review.finished":
      return base(
        event.organizationId,
        event.ecosystem,
        [event.status, event.model, event.reviewerVersion],
        [
          event.durationMs,
          event.findingCount,
          event.steps,
          event.inputTokens,
          event.cachedInputTokens,
          event.outputTokens,
          event.totalTokens,
        ],
      );
    case "ai_review.attempted":
      return base(
        "",
        event.ecosystem,
        [event.outcome, event.action, event.model, event.reviewerVersion],
        [
          event.durationMs,
          event.attempt,
          event.steps,
          event.inputTokens,
          event.cachedInputTokens,
          event.outputTokens,
          event.totalTokens,
          event.changedFiles,
          event.changedFilesFullyShown,
          event.requiredPaths,
          event.requiredPathsUnread,
          event.coverageRejections,
          event.evidenceChars,
          event.coverageReadChars,
        ],
      );
    case "ai_review.decided":
      return base(
        event.organizationId,
        event.ecosystem,
        [event.decision, event.status, event.releaseAssessment, event.model, event.reviewerVersion],
        [0],
      );
    case "injection_screen.finished":
      return base(
        event.organizationId,
        event.ecosystem,
        [event.status, event.reason, event.model, event.screenVersion],
        [event.durationMs, event.spansScreened, event.findingCount, event.inputTokens],
      );
    case "npm_connection.validated":
      return base(event.organizationId, "npm", [event.outcome], [0]);
    case "user.signed_up":
      return base("", "", [event.method, event.outcome], [0]);
    case "organization.created":
      return base(event.organizationId, "", [], [0]);
    case "integration.connected":
      return base(event.organizationId, event.kind, [event.outcome], [0]);
    case "workflow_gate.opened":
      return base(event.organizationId, "", [], [0]);
    case "workflow_gate.reviewed":
      return base(
        event.organizationId,
        "",
        [event.recommendation, event.timeoutState],
        [event.durationMs, event.packageCount],
      );
    case "workflow_gate.decided":
      return base(
        event.organizationId,
        "",
        [event.surface, event.decision],
        [0, event.packageCount],
      );
    case "dependency_review.completed":
      return base(
        event.organizationId,
        "",
        [event.conclusion],
        [event.durationMs, event.bumpCount, event.heldCount],
      );
    case "dependency_review.approved":
      return base(event.organizationId, "", [], [0, event.approvedCount]);
    case "badge.served":
      return base(
        "",
        event.ecosystem,
        [event.packageName, event.tag, event.outcome, event.route],
        [],
      );
    case "public_diff.setup_requested":
      return base("", "", [event.setup, event.action], [0]);
    case "public_diff.viewed":
      return base(
        "",
        event.ecosystem,
        [event.packageName, event.cache, event.risk, event.client],
        [event.durationMs],
      );
  }
}
