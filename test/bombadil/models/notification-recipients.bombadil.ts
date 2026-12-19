import { choose, defineModel } from "@preact-bombadil/signals";
import { NotificationRecipientsModel } from "../../../src/models/notification-recipients";
import { fakeFetch } from "./fake-api";

type Org = "org-a" | "org-b";

export default defineModel({
  create(scope) {
    const server: Record<Org, Map<string, string>> = {
      "org-a": new Map([["a-r1", "ops@a.test"]]),
      "org-b": new Map([["b-r1", "ops@b.test"]]),
    };
    let n = 0;
    // Recipients are scoped by the organization in the path, not a header.
    const orgOf = (path: string) => path.match(/organizations\/([^/]+)/)![1] as Org;
    const net = fakeFetch(
      scope,
      (url) => (/recipients\/./.test(url) ? "/recipients/:id" : "/recipients"),
      (call) =>
        call.method === "GET"
          ? [...server[orgOf(call.path)]].map(([id, email]) => ({ id, email, createdAt: 0 }))
          : null,
    );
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
    respond: choose(net.lanes(), (lane) => {
      const { id, input } = net.oldest(lane);
      const org = orgOf(input.path);
      if (input.method === "GET") net.api.resolve(id, Response.json({ recipients: input.seen }));
      else if (input.method === "POST") {
        const rid = `${org.slice(-1)}-n${next()}`;
        server[org].set(rid, (input.body as { email: string }).email);
        net.api.resolve(id, Response.json({ recipient: { id: rid } }));
      } else {
        server[org].delete(decodeURIComponent(input.path.split("/").pop()!));
        net.api.resolve(id, Response.json({ ok: true }));
      }
    }),
    fail: choose(net.lanes(), (lane) =>
      net.api.resolve(
        net.oldest(lane).id,
        Response.json({ error: "unavailable" }, { status: 503 }),
      ),
    ),
  }),
  properties: {
    recipientsBelongToShownOrg({ model, page }) {
      const prefix = page.org.slice(-1);
      const foreign = model.recipients.peek().filter((r) => !r.id.startsWith(prefix));
      return foreign.length === 0 || `Shows ${foreign.map((r) => r.id)} on ${page.org}`;
    },
    idleOnceSettled({ model, net }) {
      return (
        net.api.pending.length > 0 ||
        model.status.peek() === "idle" ||
        `status=${model.status.peek()} with nothing pending`
      );
    },
    matchesServerOnceSettled({ model, net, server, page }) {
      if (net.api.pending.length || model.error.peek()) return true;
      const shown = model.recipients
        .peek()
        .map((r) => r.id)
        .sort()
        .join(",");
      const truth = [...server[page.org].keys()].sort().join(",");
      return shown === truth || `Shows [${shown}] but ${page.org} has [${truth}]`;
    },
  },
});
