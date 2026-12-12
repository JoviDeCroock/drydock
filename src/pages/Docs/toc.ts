/**
 * The docs table of contents.
 *
 * Section ids double as the scroll-spy targets and the in-page anchors, so
 * the order here is the order on the page.
 */

export const TOC: Array<{
  id: string;
  label: string;
  children: Array<{ id: string; label: string }>;
}> = [
  {
    id: "start-here",
    label: "Start here",
    children: [
      { id: "artifact-gap", label: "The artifact gap" },
      { id: "review-loop", label: "The review loop" },
      { id: "inside-report", label: "Inside a report" },
      { id: "safety-model", label: "Safety model" },
    ],
  },
  {
    id: "choose-path",
    label: "Choose a release path",
    children: [
      { id: "path-comparison", label: "Compare the paths" },
      { id: "release-walkthrough", label: "Start to finish" },
    ],
  },
  {
    id: "staged-publishing",
    label: "Stage Watchtower — advisory",
    children: [
      { id: "staged-setup", label: "Connect npm" },
      { id: "staged-lifecycle", label: "Run a review" },
      { id: "staged-enforcement", label: "Narrow CI to staging" },
      { id: "gated-staging", label: "Gate the staging job" },
    ],
  },
  {
    id: "workflow-gating",
    label: "Workflow Gate — enforced",
    children: [
      { id: "gate-setup", label: "Connect GitHub" },
      { id: "gate-bundle", label: "Prepare the artifacts" },
      { id: "gate-workflow", label: "Workflow examples" },
      { id: "gate-decision", label: "Approve or reject" },
    ],
  },
  {
    id: "dependency-updates",
    label: "Review dependency updates",
    children: [
      { id: "renovate-diff-links", label: "Renovate" },
      { id: "dependabot-diff-links", label: "PR comments" },
      { id: "dependency-review-check", label: "Required check" },
    ],
  },
  {
    id: "agent-package-review",
    label: "Coding agents",
    children: [],
  },
  {
    id: "automation",
    label: "Automate",
    children: [
      { id: "api-keys", label: "API keys" },
      { id: "cli", label: "The drydock CLI" },
    ],
  },
];

export const TOC_IDS = TOC.flatMap((section) => [section.id, ...section.children.map((c) => c.id)]);
