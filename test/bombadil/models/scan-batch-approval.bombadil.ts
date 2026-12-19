import { choose, defineModel, fakeFetch, snapshot, whenSettled } from "@preact-bombadil/signals";
import {
  activeOrganizationId,
  setActiveOrganizationId,
} from "../../../src/models/active-organization";
import { ScanBatchApprovalModel } from "../../../src/models/scan-batch-approval";
import { type Org, orgOf, unavailable } from "./org";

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

export default defineModel({
  create(scope) {
    // Undecided low-risk reviews the server holds per organization.
    const server: Record<Org, Set<string>> = {
      "org-a": new Set(["a1", "a2", "a3"]),
      "org-b": new Set(["b1", "b2"]),
    };
    // Ids whose approval response reached the client, per organization.
    const approvedSeen: Record<Org, Set<string>> = { "org-a": new Set(), "org-b": new Set() };
    // Lanes such as `list:org-b` keep traces meaningful after shrinking.
    const net = fakeFetch(scope, {
      lane: (call) => `${call.method === "POST" ? "approve" : "list"}:${orgOf(call)}`,
      // A list answers with the rows the server held when the read was sent.
      capture: (call) => (call.method === "GET" ? [...server[orgOf(call)]] : []),
    });
    setActiveOrganizationId("org-a");
    const model = new ScanBatchApprovalModel();
    return { model, net, server, approvedSeen };
  },
  actions: ({ model, net, server, approvedSeen }) => ({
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
    respond: net.respond(async (call) => {
      if (call.method === "GET") {
        return Response.json({ scans: call.snapshot.map(candidate), more: false });
      }
      const org = orgOf(call);
      const { scanIds } = (await call.request.clone().json()) as { scanIds: string[] };
      const approved = scanIds.filter((scanId) => server[org].delete(scanId));
      for (const scanId of approved) approvedSeen[org].add(scanId);
      return Response.json({
        approved: approved.map((id) => ({ id, packageName: null, stagedVersion: null })),
        skipped: scanIds.filter((scanId) => !approved.includes(scanId)),
      });
    }),
    fail: net.respond(unavailable),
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
    savingWhileApprovalPending({ model, net }) {
      const pending = net.pending.some((p) => p.input.method === "POST");
      return model.saving.peek() === pending || `saving=${model.saving.peek()} pending=${pending}`;
    },
    idleOnceSettled: whenSettled(
      ({ net }) => net,
      ({ model }) => !model.saving.peek() || "still saving with nothing pending",
    ),
  },
});
