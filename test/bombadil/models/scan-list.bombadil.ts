import { choose, defineModel, fakeFetch, whenSettled } from "@preact-bombadil/signals";
import {
  activeOrganizationId,
  setActiveOrganizationId,
} from "../../../src/models/active-organization";
import { ScanListModel } from "../../../src/models/scan-list-model";
import { type ScanListItem, scanMatchesDecisionFilter } from "../../../src/models/scan-api";
import { type Org, orgOf, unavailable } from "./org";

type Row = { id: string; decision: string | null };
const PAGE = 2;

function item(row: Row): ScanListItem {
  return {
    id: row.id,
    stageId: `stage-${row.id}`,
    packageName: `pkg-${row.id}`,
    stagedVersion: "1.0.0",
    previousVersion: "0.9.0",
    risk: "low",
    status: "complete",
    decision: row.decision,
    registryReleaseOutcome: null,
    registryStatusSupersededAt: null,
    registryVersionStatus: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

function page(rows: Row[], url: string) {
  const params = new URL(url, "http://x").searchParams;
  const filter = (params.get("filter") ?? "undecided") as "undecided" | "decided" | "all";
  const matching = rows.filter((r) => scanMatchesDecisionFilter(item(r), filter));
  const start = Number(params.get("cursor") ?? 0);
  const limit = Number(params.get("limit") ?? PAGE);
  const end = start + limit;
  return {
    scans: matching.slice(start, end).map(item),
    nextCursor: end < matching.length ? String(end) : null,
    filter,
    limit,
  };
}

export default defineModel({
  create(scope) {
    const server: Record<Org, Row[]> = {
      "org-a": ["a1", "a2", "a3", "a4", "a5"].map((id) => ({ id, decision: null })),
      "org-b": [{ id: "b1", decision: "publish" }],
    };
    const route = (path: string) =>
      path.endsWith("/decision")
        ? "/scans/:id/decision"
        : /\/scans\/./.test(path)
          ? "/scans/:id"
          : "/scans";
    const net = fakeFetch(scope, {
      lane: (call) => `${call.method} ${route(call.url.pathname)}`,
      // A list page is computed from the rows the server held when it was sent.
      capture: (call) => (call.method === "GET" ? page(server[orgOf(call)], call.path) : null),
    });
    setActiveOrganizationId("org-a");
    const model = new ScanListModel();
    // The dashboard drives the first load after auth.
    void model.refresh();
    return { model, net, server };
  },
  actions: ({ model, net, server }) => ({
    switchOrg: choose(
      (["org-a", "org-b"] as const).filter((org) => org !== activeOrganizationId.value),
      (org) => {
        setActiveOrganizationId(org);
        void model.refresh();
      },
    ),
    // The state select is disabled while refreshing; back/forward over
    // ?filter= is not.
    filter: choose(
      model.refreshing.value
        ? []
        : (["undecided", "decided", "all"] as const).filter((f) => f !== model.filter.value),
      (f) => {
        model.filter.value = f;
      },
    ),
    navigateFilter: choose(
      (["undecided", "decided", "all"] as const).filter((f) => f !== model.filter.value),
      (f) => {
        model.filter.value = f;
      },
    ),
    refresh: !model.refreshing.value && (() => void model.refresh()),
    refreshAfterDiscovery: choose([0, 2], (n) => void model.refreshAfterDiscovery(n)),
    loadMore:
      model.nextCursor.value !== null &&
      !model.loadingMore.value &&
      !model.refreshing.value &&
      (() => void model.loadMore()),
    decide: choose(
      model.decisionStatus.value === "saving"
        ? []
        : model.scans.value.filter((s) => !s.decision).map((s) => s.id),
      (id) => void model.setDecision(id, "publish", null),
    ),
    respond: net.respond((call) => {
      if (call.method === "GET") return Response.json(call.snapshot);
      const scanId = call.url.pathname.split("/")[4]!;
      const row = server[orgOf(call)].find((r) => r.id === decodeURIComponent(scanId));
      if (!row) return Response.json({ error: "not found" }, { status: 404 });
      row.decision = "publish";
      return Response.json({ scan: item(row), riskSummary: null });
    }),
    fail: net.respond(unavailable),
  }),
  properties: {
    noDuplicateRows({ model }) {
      const ids = model.scans.peek().map((s) => s.id);
      return new Set(ids).size === ids.length || `Duplicate rows ${ids.join(",")}`;
    },
    rowsBelongToActiveOrgOnceSettled: whenSettled(
      ({ net }) => net,
      ({ model }) => {
        const prefix = activeOrganizationId.peek()!.slice(-1);
        const foreign = model.scans.peek().filter((s) => !s.id.startsWith(prefix));
        return (
          foreign.length === 0 ||
          `Shows ${foreign.map((s) => s.id)} in ${activeOrganizationId.peek()}`
        );
      },
    ),
    rowsMatchFilterOnceSettled: whenSettled(
      ({ net }) => net,
      ({ model }) => {
        const wrong = model.scans
          .peek()
          .filter((s) => !scanMatchesDecisionFilter(s, model.filter.peek()));
        return (
          wrong.length === 0 ||
          `${wrong.map((s) => `${s.id}:${s.decision}`)} under ${model.filter.peek()}`
        );
      },
    ),
    decidedRowsStayDecidedOnceSettled: whenSettled(
      ({ net }) => net,
      ({ model, server }) => {
        const org = activeOrganizationId.peek() as Org;
        const stale = model.scans
          .peek()
          .filter(
            (s) =>
              !s.decision &&
              server[org].find((r) => r.id === s.id)?.decision &&
              model.filter.peek() === "undecided",
          );
        // Only a problem once nothing could still be on its way.
        return stale.length === 0 || `still undecided: ${stale.map((s) => s.id)}`;
      },
    ),
    idleOnceSettled: whenSettled(
      ({ net }) => net,
      ({ model }) => {
        return (
          (!model.refreshing.peek() &&
            !model.loadingMore.peek() &&
            model.decisionStatus.peek() !== "saving") ||
          `refreshing=${model.refreshing.peek()} loadingMore=${model.loadingMore.peek()} decision=${model.decisionStatus.peek()}`
        );
      },
    ),
    hasAnyScanCorrectOnceSettled: whenSettled(
      ({ net }) => net,
      ({ model, server }) => {
        const any = model.hasAnyScan.peek();
        if (any === null) return true;
        const truth = server[activeOrganizationId.peek() as Org].length > 0;
        return (
          any === truth ||
          `hasAnyScan=${any} but server has ${server[activeOrganizationId.peek() as Org].length}`
        );
      },
    ),
  },
});
