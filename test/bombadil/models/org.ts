import type { FetchCall } from "@preact-bombadil/signals";

export type Org = "org-a" | "org-b";

/** The organization apiFetch named in the request, as the server would read it. */
export function orgOf(call: FetchCall): Org {
  return call.headers.get("x-organization-id") as Org;
}

/** The trailing path segment, such as the id in `/api/v1/api-keys/:id`. */
export function lastSegment(call: FetchCall): string {
  return decodeURIComponent(call.url.pathname.split("/").pop()!);
}

export const unavailable = () => Response.json({ error: "unavailable" }, { status: 503 });
