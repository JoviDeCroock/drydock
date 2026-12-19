import { choose, defineModel } from "@preact-bombadil/signals";
import {
  activeOrganizationId,
  setActiveOrganizationId,
} from "../../../src/models/active-organization";
import { ApiKeysModel, type OrganizationApiKey } from "../../../src/models/api-keys";
import { fakeFetch } from "./fake-api";

type Org = "org-a" | "org-b";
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
    const net = fakeFetch(
      scope,
      (url) => (/\/api-keys\/./.test(url) ? "/api-keys/:id" : "/api-keys"),
      (call) => (call.method === "GET" ? [...server[call.org as Org].values()] : null),
    );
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
    respond: choose(net.lanes(), (lane) => {
      const { id, input } = net.oldest(lane);
      const org = input.org as Org;
      if (input.method === "GET") {
        net.api.resolve(id, Response.json({ keys: input.seen, limit: 3, expiryDays: [30, 90] }));
      } else if (input.method === "POST") {
        const k = key(`${org.slice(-1)}-n${nextKey()}`, (input.body as { name: string }).name);
        server[org].set(k.id, k);
        const token = `secret-${k.id}`;
        tokens.set(token, org);
        net.api.resolve(id, Response.json({ key: k, token }));
      } else {
        const keyId = decodeURIComponent(input.path.split("/").pop()!);
        server[org].delete(keyId);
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
    idleOnceSettled({ model, net }) {
      if (net.api.pending.length) return true;
      return (
        (model.status.peek() === "idle" && model.revokingKeyId.peek() === null) ||
        `status=${model.status.peek()} revoking=${model.revokingKeyId.peek()} with nothing pending`
      );
    },
    noRevokedKeysOnceSettled({ model, net, server }) {
      if (net.api.pending.length) return true;
      const org = activeOrganizationId.peek() as Org;
      const ghosts = model.keys.peek().filter((k) => !server[org].has(k.id));
      return ghosts.length === 0 || `Shows deleted ${ghosts.map((k) => k.id)} in ${org}`;
    },
    noMissingKeysOnceSettled({ model, net, server }) {
      if (net.api.pending.length || model.error.peek()) return true;
      const org = activeOrganizationId.peek() as Org;
      const shown = new Set(model.keys.peek().map((k) => k.id));
      const missing = [...server[org].keys()].filter((id) => !shown.has(id));
      return missing.length === 0 || `Hides existing ${missing} in ${org}`;
    },
  },
});
