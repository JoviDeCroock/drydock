import { type Scope, requests } from "@preact-bombadil/signals";

export interface Call {
  method: string;
  path: string;
  /** Route without ids/query, used to group requests into lanes. */
  route: string;
  org: string | null;
  body: unknown;
  /** Server state captured when the request was sent (for reads). */
  seen: unknown;
}

type Pending = { id: number; input: Call };

/**
 * Replace global fetch with controllable requests. Requests are addressed by
 * lane (method + route), oldest first, so shrinking keeps steps meaningful.
 */
export function fakeFetch(
  scope: Scope,
  route: (path: string) => string = (p) => p.split("?")[0]!,
  capture: (call: Omit<Call, "seen">) => unknown = () => null,
) {
  const api = requests<Call, Response>();
  const previous = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call = {
      method: init?.method ?? "GET",
      path: url,
      route: route(url),
      org: headers["x-organization-id"] ?? null,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    return api.send({ ...call, seen: capture(call) });
  }) as typeof fetch;
  scope.onCleanup(() => {
    globalThis.fetch = previous;
  });
  const lane = (c: Call) => `${c.method} ${c.route}`;
  return {
    api,
    lanes: () => [...new Set(api.pending.map((p) => lane(p.input)))],
    oldest: (name: string): Pending => api.pending.find((p) => lane(p.input) === name)!,
    pendingIn: (name: string) => api.pending.filter((p) => lane(p.input) === name).length,
  };
}
