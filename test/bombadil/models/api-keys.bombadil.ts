import { choose, defineModel, fakeFetch, when, whenSettled } from "@preact-bombadil/signals";
import {
  activeOrganizationId,
  setActiveOrganizationId,
} from "../../../src/models/active-organization";
import { ApiKeysModel, type OrganizationApiKey } from "../../../src/models/api-keys";
import { lastSegment, type Org, orgOf, unavailable } from "./org";

const DAY = 86_400_000;

function key(id: string, name: string): OrganizationApiKey {
  return {
    id,
    name,
    prefix: `dd_${id}`,
    access: "read",
    createdAt: new Date(0).toISOString(),
    expiresAt: new Date(Date.now() + 30 * DAY).toISOString(),
    lastUsedAt: null,
    createdBy: { userId: "u1", email: "u1@example.com", name: null },
  };
}

export default defineModel({
  create(scope) {
    const server: Record<Org, Map<string, OrganizationApiKey>> = {
      "org-a": new Map([["a-k1", key("a-k1", "one")]]),
      "org-b": new Map([["b-k1", key("b-k1", "other")]]),
    };
    const tokens = new Map<string, Org>();
    let created = 0;
    const net = fakeFetch(scope, {
      lane: (call) =>
        `${call.method} ${/\/api-keys\/./.test(call.url.pathname) ? "/api-keys/:id" : "/api-keys"}`,
      // A list answers with the keys the server held when the read was sent.
      capture: (call) => (call.method === "GET" ? [...server[orgOf(call)].values()] : []),
    });
    setActiveOrganizationId("org-a");
    const model = new ApiKeysModel();
    // The settings page loads on mount and whenever the organization changes.
    void model.load();
    return { model, net, server, tokens, nextKey: () => ++created };
  },
  actions: ({ model, net, server, tokens, nextKey }) => ({
    switchOrg: choose(
      (["org-a", "org-b"] as const).filter((org) => org !== activeOrganizationId.value),
      (org) => {
        setActiveOrganizationId(org);
        void model.load();
      },
    ),
    name: choose(["ci", ""], (name) => {
      model.draftName.value = name;
    }),
    // The form is disabled while busy, at the limit or without a list.
    create:
      !model.busy.value &&
      !model.atLimit.value &&
      !model.loadFailed.value &&
      (() => void model.create()),
    revoke: choose(
      model.busy.value ? [] : model.keys.value.map((k) => k.id),
      (id) => void model.revoke(id),
    ),
    dismiss: model.revealed.value !== null && (() => model.dismissRevealed()),
    respond: net.respond(async (call) => {
      const org = orgOf(call);
      if (call.method === "GET") {
        return Response.json({ keys: call.snapshot, limit: 3, expiryDays: [30, 90] });
      }
      if (call.method === "POST") {
        const { name } = (await call.request.clone().json()) as { name: string };
        const k = key(`${org.slice(-1)}-n${nextKey()}`, name);
        server[org].set(k.id, k);
        const token = `secret-${k.id}`;
        tokens.set(token, org);
        return Response.json({ key: k, token });
      }
      server[org].delete(lastSegment(call));
      return Response.json({ ok: true });
    }),
    fail: net.respond(unavailable),
  }),
  properties: {
    secretShownOnlyInItsOrg({ model, tokens }) {
      const revealed = model.revealed.peek();
      if (!revealed) return true;
      const owner = tokens.get(revealed.token);
      return (
        owner === activeOrganizationId.peek() ||
        `Secret from ${owner} shown in ${activeOrganizationId.peek()}`
      );
    },
    keysBelongToActiveOrg({ model }) {
      const prefix = activeOrganizationId.peek()!.slice(-1);
      const foreign = model.keys.peek().filter((k) => !k.id.startsWith(prefix));
      return (
        foreign.length === 0 ||
        `Shows ${foreign.map((k) => k.id)} in ${activeOrganizationId.peek()}`
      );
    },
    idleOnceSettled: whenSettled(
      ({ net }) => net,
      ({ model }) =>
        (model.status.peek() === "idle" && model.revokingKeyId.peek() === null) ||
        `status=${model.status.peek()} revoking=${model.revokingKeyId.peek()} with nothing pending`,
    ),
    noRevokedKeysOnceSettled: whenSettled(
      ({ net }) => net,
      ({ model, server }) => {
        const org = activeOrganizationId.peek() as Org;
        const ghosts = model.keys.peek().filter((k) => !server[org].has(k.id));
        return ghosts.length === 0 || `Shows deleted ${ghosts.map((k) => k.id)} in ${org}`;
      },
    ),
    // A failed list says so; the check is for a list that claims to be complete.
    noMissingKeysOnceSettled: whenSettled(
      ({ net }) => net,
      when(
        ({ model }) => !model.error.peek(),
        ({ model, server }) => {
          const org = activeOrganizationId.peek() as Org;
          const shown = new Set(model.keys.peek().map((k) => k.id));
          const missing = [...server[org].keys()].filter((id) => !shown.has(id));
          return missing.length === 0 || `Hides existing ${missing} in ${org}`;
        },
      ),
    ),
  },
});
