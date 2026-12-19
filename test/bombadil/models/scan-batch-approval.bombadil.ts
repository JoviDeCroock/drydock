import { choose, defineModel, requests, snapshot } from "@preact-bombadil/signals";
import {
  activeOrganizationId,
  setActiveOrganizationId,
} from "../../../src/models/active-organization";
import { ScanBatchApprovalModel } from "../../../src/models/scan-batch-approval";

type Org = "org-a" | "org-b";
interface Call {
  kind: "list" | "approve";
  org: Org;
  // List: the server rows at the moment the request was sent.
  rows: string[];
  // Approve: the requested ids.
  ids: string[];
}

function candidate(id: string) {
  return {
    id,
    packageName: `pkg-${id}`,
    stagedVersion: "1.0.0",
    baselineVersion: "0.9.0",
    riskScore: 0,
    createdAt: new Date(0).toISOString(),
  };
}

type Lane = `${Call["kind"]}:${Org}`;
type Pending = { id: number; input: Call };
function lanes(pending: readonly Pending[]): Lane[] {
  return [...new Set(pending.map(({ input }) => `${input.kind}:${input.org}` as Lane))];
}
function oldest(pending: readonly Pending[], lane: Lane): Pending {
  return pending.find(({ input }) => `${input.kind}:${input.org}` === lane)!;
}

export default defineModel({
  create(scope) {
    // Undecided low-risk reviews the server holds per organization.
    const server: Record<Org, Set<string>> = {
      "org-a": new Set(["a1", "a2", "a3"]),
      "org-b": new Set(["b1", "b2"]),
    };
    // Ids whose approval response reached the client, per organization.
    const approvedSeen: Record<Org, Set<string>> = { "org-a": new Set(), "org-b": new Set() };
    const api = requests<Call, Response>();
    const previousFetch = globalThis.fetch;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const org = headers["x-organization-id"] as Org;
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { scanIds: string[] };
        return api.send({ kind: "approve", org, rows: [], ids: body.scanIds });
      }
      return api.send({ kind: "list", org, rows: [...server[org]], ids: [] });
    }) as typeof fetch;
    scope.onCleanup(() => {
      globalThis.fetch = previousFetch;
    });

    setActiveOrganizationId("org-a");
    const model = new ScanBatchApprovalModel();
    return { model, api, server, approvedSeen };
  },
  actions: ({ model, api, server, approvedSeen }) => ({
    refresh: () => {
      void model.refresh();
    },
    approve: choose(
      model.candidates.value.length === 0
        ? []
        : model.candidates.value.length === 1
          ? [[model.candidates.value[0]!.id]]
          : [model.candidates.value.map((c) => c.id), [model.candidates.value[0]!.id]],
      (ids) => {
        void model.approve(ids, null);
      },
    ),
    switchOrg: choose(
      (["org-a", "org-b"] as const).filter((org) => org !== activeOrganizationId.value),
      (org) => setActiveOrganizationId(org),
    ),
    // Address requests by kind and organization, oldest first, instead of by
    // sequential id, so deleting an earlier step keeps later steps meaningful.
    respond: choose(lanes(api.pending), (lane) => {
      const { id, input } = oldest(api.pending, lane);
      if (input.kind === "list") {
        api.resolve(id, Response.json({ scans: input.rows.map(candidate), more: false }));
        return;
      }
      const approved = input.ids.filter((scanId) => server[input.org].delete(scanId));
      for (const scanId of approved) approvedSeen[input.org].add(scanId);
      api.resolve(
        id,
        Response.json({
          approved: approved.map((scanId) => ({
            id: scanId,
            packageName: null,
            stagedVersion: null,
          })),
          skipped: input.ids.filter((scanId) => !approved.includes(scanId)),
        }),
      );
    }),
    fail: choose(lanes(api.pending), (lane) =>
      api.resolve(
        oldest(api.pending, lane).id,
        Response.json({ error: "unavailable" }, { status: 503 }),
      ),
    ),
  }),
  properties: {
    neverOffersApprovedReviews({ model, approvedSeen }) {
      const org = activeOrganizationId.peek() as Org;
      const stale = snapshot(model).candidates.filter((c) => approvedSeen[org].has(c.id));
      return (
        stale.length === 0 ||
        `Offered already-approved ${stale.map((c) => c.id).join(", ")} in ${org}`
      );
    },
    candidatesBelongToActiveOrg({ model }) {
      const org = activeOrganizationId.peek() as Org;
      const prefix = org === "org-a" ? "a" : "b";
      const foreign = model.candidates.peek().filter((c) => !c.id.startsWith(prefix));
      return foreign.length === 0 || `Offered ${foreign.map((c) => c.id).join(", ")} in ${org}`;
    },
    savingWhileApprovalPending({ model, api }) {
      const pending = api.pending.some((p) => p.input.kind === "approve");
      return model.saving.peek() === pending || `saving=${model.saving.peek()} pending=${pending}`;
    },
  },
});
