import { choose, defineModel, fakeFetch, when, whenSettled } from "@preact-bombadil/signals";
import { NotificationRecipientsModel } from "../../../src/models/notification-recipients";
import { lastSegment, type Org, unavailable } from "./org";

export default defineModel({
  create(scope) {
    const server: Record<Org, Map<string, string>> = {
      "org-a": new Map([["a-r1", "ops@a.test"]]),
      "org-b": new Map([["b-r1", "ops@b.test"]]),
    };
    let n = 0;
    // Recipients are scoped by the organization in the path, not a header.
    const orgOf = (path: string) => path.match(/organizations\/([^/]+)/)![1] as Org;
    const net = fakeFetch(scope, {
      lane: (call) =>
        `${call.method} ${/recipients\/./.test(call.url.pathname) ? "/recipients/:id" : "/recipients"}`,
      capture: (call) =>
        call.method === "GET"
          ? [...server[orgOf(call.path)]].map(([id, email]) => ({ id, email, createdAt: 0 }))
          : [],
    });
    const model = new NotificationRecipientsModel();
    const page = { org: "org-a" as Org };
    // The settings page loads for the active organization on mount and on switch.
    void model.load(page.org);
    return { model, net, server, page, orgOf, next: () => ++n };
  },
  actions: ({ model, net, server, page, orgOf, next }) => ({
    switchOrg: choose(
      (["org-a", "org-b"] as const).filter((org) => org !== page.org),
      (org) => {
        page.org = org;
        void model.load(org);
      },
    ),
    type: choose(["x@ex.test", ""], (email) => {
      model.draftEmail.value = email;
    }),
    // Buttons are disabled while busy, as in NotificationRecipientsSection.
    add:
      !model.busy.value && model.draftEmail.value.trim() !== "" && (() => void model.add(page.org)),
    remove: choose(
      model.busy.value ? [] : model.recipients.value.map((r) => r.id),
      (id) => void model.remove(page.org, id),
    ),
    respond: net.respond(async (call) => {
      const org = orgOf(call.path);
      if (call.method === "GET") return Response.json({ recipients: call.snapshot });
      if (call.method === "POST") {
        const { email } = (await call.request.clone().json()) as { email: string };
        const rid = `${org.slice(-1)}-n${next()}`;
        server[org].set(rid, email);
        return Response.json({ recipient: { id: rid } });
      }
      server[org].delete(lastSegment(call));
      return Response.json({ ok: true });
    }),
    fail: net.respond(unavailable),
  }),
  properties: {
    recipientsBelongToShownOrg({ model, page }) {
      const prefix = page.org.slice(-1);
      const foreign = model.recipients.peek().filter((r) => !r.id.startsWith(prefix));
      return foreign.length === 0 || `Shows ${foreign.map((r) => r.id)} on ${page.org}`;
    },
    idleOnceSettled: whenSettled(
      ({ net }) => net,
      ({ model }) =>
        model.status.peek() === "idle" || `status=${model.status.peek()} with nothing pending`,
    ),
    matchesServerOnceSettled: whenSettled(
      ({ net }) => net,
      when(
        ({ model }) => !model.error.peek(),
        ({ model, server, page }) => {
          const shown = model.recipients
            .peek()
            .map((r) => r.id)
            .sort()
            .join(",");
          const truth = [...server[page.org].keys()].sort().join(",");
          return shown === truth || `Shows [${shown}] but ${page.org} has [${truth}]`;
        },
      ),
    ),
  },
});
