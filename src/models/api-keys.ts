import { computed, createModel, signal } from "@preact/signals";
import { apiFetch, apiJson, errorMessage } from "./api";

/**
 * `read` reaches the read-only routes; `scan` can also start reviews and check
 * npm; `decide_staged` can also record decisions on staged publishes.
 */
export type ApiKeyAccess = "read" | "scan" | "decide_staged";

export interface OrganizationApiKey {
  id: string;
  name: string;
  prefix: string;
  access: ApiKeyAccess;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  createdBy: { userId: string; email: string | null; name: string | null };
}

interface ListResponse {
  keys: OrganizationApiKey[];
  /** False for a member, who sees only the keys they created. */
  manageAll?: boolean;
  /** The limit counts this member's own unexpired keys. */
  viewerUserId?: string;
  limit: number;
  expiryDays: number[];
}

interface CreateResponse {
  key: OrganizationApiKey;
  token: string;
}

export type ApiKeysStatus = "idle" | "loading" | "creating" | "revoking";

const DEFAULT_EXPIRY_DAYS = 90;

export const ApiKeysModel = createModel(() => {
  const keys = signal<OrganizationApiKey[]>([]);
  const limit = signal<number | null>(null);
  const expiryChoices = signal<number[]>([30, DEFAULT_EXPIRY_DAYS, 365]);
  const loaded = signal(false);
  const status = signal<ApiKeysStatus>("idle");
  const error = signal<string | null>(null);
  const draftName = signal("");
  const draftExpiryDays = signal(DEFAULT_EXPIRY_DAYS);
  // Read-only unless the creator asks for more; access is fixed at creation.
  const draftAccess = signal<ApiKeyAccess>("read");
  // The secret of the key created last. It exists only in this response, so it
  // stays on screen until dismissed or the organization changes.
  const revealed = signal<{ name: string; token: string } | null>(null);
  const revokingKeyId = signal<string | null>(null);
  // Owners and admins see every key; a member only their own.
  const manageAll = signal(true);
  const viewerUserId = signal<string | null>(null);
  // The list could not be read, so the keys shown and the limit are unknown.
  // Creating a key then would show it as the organization's only key.
  const loadFailed = signal(false);
  let loadRequestId = 0;
  // Keys this page revoked. A list read that left before a revoke finished can
  // still name the key, including after switching organizations away and back.
  const revokedKeyIds = new Set<string>();

  const busy = computed(() => status.value !== "idle");
  // Matches the server, which counts only the member's own unexpired keys.
  const atLimit = computed(() => {
    if (limit.value === null) return false;
    const now = Date.now();
    const viewer = viewerUserId.value;
    const active = keys.value.filter(
      (key) =>
        new Date(key.expiresAt).getTime() > now && (!viewer || key.createdBy.userId === viewer),
    );
    return active.length >= limit.value;
  });

  return {
    keys,
    limit,
    expiryChoices,
    loaded,
    status,
    error,
    draftName,
    draftExpiryDays,
    draftAccess,
    revealed,
    revokingKeyId,
    manageAll,
    viewerUserId,
    loadFailed,
    busy,
    atLimit,

    async load(): Promise<void> {
      const requestId = ++loadRequestId;
      this.keys.value = [];
      this.revealed.value = null;
      this.revokingKeyId.value = null;
      this.loaded.value = false;
      this.loadFailed.value = false;
      this.error.value = null;
      this.status.value = "loading";
      try {
        const data = await apiFetch<ListResponse>("/api/v1/api-keys");
        if (requestId !== loadRequestId) return;
        this.keys.value = data.keys.filter((key) => !revokedKeyIds.has(key.id));
        this.manageAll.value = data.manageAll !== false;
        this.viewerUserId.value = data.viewerUserId ?? null;
        this.limit.value = data.limit;
        if (data.expiryDays.length) this.expiryChoices.value = data.expiryDays;
      } catch (err) {
        if (requestId === loadRequestId) {
          this.error.value = errorMessage(err);
          this.loadFailed.value = true;
        }
      } finally {
        if (requestId === loadRequestId) {
          this.loaded.value = true;
          this.status.value = "idle";
        }
      }
    },

    async create(): Promise<boolean> {
      // Keep the load error on screen: the list is not the organization's.
      if (this.loadFailed.value) return false;
      const name = this.draftName.value.trim();
      if (!name) {
        this.error.value = "Name the key after what will use it.";
        return false;
      }
      const requestId = loadRequestId;
      this.status.value = "creating";
      this.error.value = null;
      try {
        const data = await apiJson<CreateResponse>("/api/v1/api-keys", {
          name,
          expiresInDays: this.draftExpiryDays.value,
          access: this.draftAccess.value,
        });
        if (requestId !== loadRequestId) {
          // The key exists in the organization that was active when the request
          // left, and its secret was in this response only. Say so rather than
          // showing it under another organization.
          this.error.value = `"${data.key.name}" was created in the organization you switched away from, and its secret can no longer be shown. Revoke it there.`;
          return false;
        }
        this.keys.value = [...this.keys.value, data.key];
        this.revealed.value = { name: data.key.name, token: data.token };
        this.draftName.value = "";
        this.draftAccess.value = "read";
        return true;
      } catch (err) {
        if (requestId === loadRequestId) this.error.value = errorMessage(err);
        return false;
      } finally {
        if (requestId === loadRequestId) this.status.value = "idle";
      }
    },

    async revoke(keyId: string): Promise<void> {
      const requestId = loadRequestId;
      this.status.value = "revoking";
      this.revokingKeyId.value = keyId;
      this.error.value = null;
      try {
        await apiFetch<{ ok: boolean }>(`/api/v1/api-keys/${encodeURIComponent(keyId)}`, {
          method: "DELETE",
        });
        // Key ids are unique across organizations, so this holds even when the
        // organization changed while the revoke was in flight.
        revokedKeyIds.add(keyId);
        this.keys.value = this.keys.value.filter((key) => key.id !== keyId);
      } catch (err) {
        if (requestId === loadRequestId) this.error.value = errorMessage(err);
      } finally {
        if (requestId === loadRequestId) {
          this.status.value = "idle";
          this.revokingKeyId.value = null;
        }
      }
    },

    dismissRevealed(): void {
      this.revealed.value = null;
    },
  };
});
