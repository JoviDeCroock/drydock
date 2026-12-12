import { createExecutionContext, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, test } from "vitest";
import worker from "../../server";

// The worker only ever calls `fetch` on the asset binding; the double leaves
// `connect` out, so the cast covers that one Fetcher method.
function assetsBinding(fetch: (request: Request) => Promise<Response>): Fetcher {
  return { fetch } as Fetcher;
}

const assetEnv = {
  ...env,
  ASSETS: assetsBinding(async (request) => {
    const url = new URL(request.url);
    return new Response(`asset:${url.pathname}${url.search}`);
  }),
} satisfies Cloudflare.Env;

const diffShellHtml = `<!doctype html>
<html><head>
<title>Diff any npm package | Drydock</title>
<meta name="description" content="landing description">
<meta property="og:title" content="landing title">
<meta property="og:description" content="landing description">
<meta property="og:url" content="https://drydock.org/diff">
<meta property="og:image" content="https://drydock.org/og-image.png">
<meta property="og:image:alt" content="site card">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="800">
<meta name="twitter:title" content="landing title">
<meta name="twitter:description" content="landing description">
<meta name="twitter:image" content="https://drydock.org/og-image.png">
<meta name="twitter:image:alt" content="site card">
<link rel="canonical" href="https://drydock.org/diff">
</head><body><div id="app">diff shell</div></body></html>`;

const diffAssetRequests: string[] = [];
const diffAssetEnv = {
  ...env,
  ASSETS: assetsBinding(async (request) => {
    const url = new URL(request.url);
    diffAssetRequests.push(`${url.pathname}${url.search}`);
    return new Response(diffShellHtml, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }),
} satisfies Cloudflare.Env;

async function fetchWorker(url: string, requestEnv: Cloudflare.Env = env): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(url), requestEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe("public comparison setup choices", () => {
  test("counts only activated setup links with fixed destinations and no identifying data", async () => {
    const points: AnalyticsEngineDataPoint[] = [];
    const analyticsEnv = {
      ...assetEnv,
      // Built index assets redirect bare auth paths before a page loads.
      ASSETS: assetsBinding(async (request) => {
        const url = new URL(request.url);
        if (url.pathname === "/register") {
          url.pathname += "/";
          return Response.redirect(url, 307);
        }
        return new Response("page");
      }),
      PRODUCT_ANALYTICS: {
        writeDataPoint: (point: AnalyticsEngineDataPoint) => points.push(point),
      },
    } as unknown as Cloudflare.Env;

    async function navigate(path: string, override: Record<string, string> = {}) {
      const ctx = createExecutionContext();
      const request = new Request("https://drydock.org" + path, {
        headers: {
          "sec-fetch-mode": "navigate",
          "sec-fetch-site": "same-origin",
          "sec-fetch-user": "?1",
          ...override,
        },
      });
      const res = await worker.fetch(request, analyticsEnv, ctx);
      await waitOnExecutionContext(ctx);
      expect(res.status).toBe(200);
    }

    await navigate("/docs");
    await navigate("/docs?setup=unexpected");
    await navigate("/register?setup=renovate");
    await navigate("/dashboard?setup=npm");
    await navigate("/docs?setup=npm", { "sec-fetch-user": "" });
    await navigate("/docs?setup=npm", { "sec-fetch-site": "cross-site" });
    await navigate("/docs?setup=npm", { "sec-fetch-mode": "cors" });
    expect(points).toHaveLength(0);

    await navigate("/register?setup=npm&returnTo=%2Fdiff%2Fexample%2F1%2F2");
    await navigate("/register?setup=pypi");
    await navigate("/pypi-release-security?setup=pypi");
    await navigate("/docs?setup=npm");
    await navigate("/docs?setup=renovate");
    await navigate("/docs?setup=dependabot");
    expect(points.map((point) => point.blobs?.slice(1))).toEqual([
      ["public_diff.setup_requested", "", "", "npm", "register"],
      ["public_diff.setup_requested", "", "", "pypi", "register"],
      ["public_diff.setup_requested", "", "", "pypi", "guide"],
      ["public_diff.setup_requested", "", "", "npm", "guide"],
      ["public_diff.setup_requested", "", "", "renovate", "guide"],
      ["public_diff.setup_requested", "", "", "dependabot", "guide"],
    ]);
  });
});

describe("canonical domain routing", () => {
  test("redirects legacy host requests to drydock.org", async () => {
    const res = await fetchWorker("https://drydock.resynapse.dev/dashboard/scans/123?tab=report");

    expect(res.status).toBe(308);
    expect(res.headers.get("Location")).toBe("https://drydock.org/dashboard/scans/123?tab=report");
    expect(res.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains; preload",
    );
  });

  test("redirects the www host and canonicalizes static paths in one hop", async () => {
    const res = await fetchWorker("https://www.drydock.org/docs/?from=bookmark");

    expect(res.status).toBe(308);
    expect(res.headers.get("Location")).toBe("https://drydock.org/docs?from=bookmark");
  });

  test("serves canonical public routes without the asset binding's slash redirect", async () => {
    const res = await fetchWorker("https://drydock.org/docs?from=search", assetEnv);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("asset:/docs/?from=search");
  });

  test.each(["login", "register"])("serves /%s without dropping its return query", async (page) => {
    const query = "?returnTo=%2Fdiff%2F%40scope%2Fpkg%2F1%2F2";
    const canonical = `https://drydock.org/${page}${query}`;
    const res = await fetchWorker(canonical, assetEnv);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(`asset:/${page}/${query}`);

    const slash = await fetchWorker(`https://drydock.org/${page}/${query}`, assetEnv);
    expect(slash.status).toBe(308);
    expect(slash.headers.get("Location")).toBe(canonical);
  });

  test("serves the agent guide at its self-canonical no-slash URL", async () => {
    const res = await fetchWorker("https://drydock.org/agents?from=docs", assetEnv);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("asset:/agents/?from=docs");
  });

  test("canonicalizes agent guide trailing slashes without rewriting the plain-text document", async () => {
    const guide = await fetchWorker("https://drydock.org/agents/?from=bookmark");
    expect(guide.status).toBe(308);
    expect(guide.headers.get("Location")).toBe("https://drydock.org/agents?from=bookmark");

    const instruction = await fetchWorker("https://drydock.org/agents/package-review.md", assetEnv);
    expect(instruction.status).toBe(200);
    expect(await instruction.text()).toBe("asset:/agents/package-review.md");
  });

  test("permanently redirects non-canonical trailing-slash public routes", async () => {
    const res = await fetchWorker("https://drydock.org/diff/?package=preact");

    expect(res.status).toBe(308);
    expect(res.headers.get("Location")).toBe("https://drydock.org/diff?package=preact");
  });

  test("serves focused guides at self-canonical no-slash URLs", async () => {
    const res = await fetchWorker(
      "https://drydock.org/npm-staged-publishing?from=search",
      assetEnv,
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("asset:/npm-staged-publishing/?from=search");
  });

  test("permanently redirects focused guide trailing-slash URLs", async () => {
    const res = await fetchWorker("https://drydock.org/package-tarball-diff/?from=bookmark");

    expect(res.status).toBe(308);
    expect(res.headers.get("Location")).toBe(
      "https://drydock.org/package-tarball-diff?from=bookmark",
    );
  });

  test("serves incident analyses at self-canonical no-slash URLs", async () => {
    const res = await fetchWorker(
      "https://drydock.org/incidents/node-ipc-peacenotwar?from=search",
      assetEnv,
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("asset:/incidents/node-ipc-peacenotwar/?from=search");
  });

  test("permanently redirects incident-analysis trailing-slash URLs", async () => {
    const res = await fetchWorker("https://drydock.org/incidents/es5-ext-postinstall/");

    expect(res.status).toBe(308);
    expect(res.headers.get("Location")).toBe("https://drydock.org/incidents/es5-ext-postinstall");
  });

  test("serves generated app assets through the Worker-first fallback", async () => {
    const res = await fetchWorker("https://drydock.org/dashboard/settings?tab=general", assetEnv);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("asset:/dashboard/settings?tab=general");
    expect(res.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
  });

  test("serves dashboard deep links from the generated dashboard shell", async () => {
    const res = await fetchWorker("https://drydock.org/dashboard/scans/123?tab=report", assetEnv);

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("asset:/dashboard/");
    expect(res.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
  });

  test("serves package-specific metadata with the generated diff shell", async () => {
    diffAssetRequests.length = 0;
    let cacheReads = 0;
    const requestEnv = {
      ...diffAssetEnv,
      COMPARE_CACHE: {
        get: async () => {
          cacheReads++;
          return null;
        },
      } as unknown as KVNamespace,
    } satisfies Cloudflare.Env;
    const res = await fetchWorker(
      "https://drydock.org/diff/@preact/signals/1.0.0/2.0.0?utm_source=share",
      requestEnv,
    );
    const html = await res.text();

    expect(diffAssetRequests).toEqual(["/diff/"]);
    expect(html).toContain("<title>@preact/signals 1.0.0 → 2.0.0 | Drydock package diff</title>");
    expect(html).toContain('content="https://drydock.org/diff/@preact/signals/1.0.0/2.0.0"');
    expect(html).toContain('href="https://drydock.org/diff/@preact/signals/1.0.0/2.0.0"');
    expect(html).toContain("Compare @preact/signals 1.0.0 and 2.0.0 file by file");
    expect(cacheReads).toBe(0);
  });

  test("uses a verified atpm handle from the cached DID-pinned diff metadata", async () => {
    const didName = "did:plc:twegdcgytckr5cxm57gyruxa/counter";
    const fromVersion = "0.0.14-meta-test";
    const toVersion = "0.0.15-meta-test";
    let metadataKey = "";
    const metadataEnv = {
      ...diffAssetEnv,
      COMPARE_CACHE: {
        get: async (key: string) => {
          metadataKey = key;
          return { displayName: "@ebey.dev/counter" };
        },
      } as unknown as KVNamespace,
    } satisfies Cloudflare.Env;

    const res = await fetchWorker(
      `https://drydock.org/diff/atpm/${didName}/${fromVersion}/${toVersion}`,
      metadataEnv,
    );
    const html = await res.text();

    expect(html).toContain(
      `<title>@ebey.dev/counter ${fromVersion} → ${toVersion} | Drydock package diff</title>`,
    );
    expect(html).toContain(
      `Compare @ebey.dev/counter ${fromVersion} and ${toVersion} file by file`,
    );
    expect(html).toContain(`Drydock package diff card for @ebey.dev/counter ${fromVersion}`);
    expect(html).toContain(`/diff/atpm/${didName}/${fromVersion}/${toVersion}`);
    expect(metadataKey).toMatch(/:display-metadata$/);
  });

  test("swaps in the per-diff share card, replacing the site-wide image", async () => {
    // Every shared diff otherwise unfurls with one identical image, so a reader
    // cannot tell which package a link is about without opening it.
    const res = await fetchWorker(
      "https://drydock.org/diff/@preact/signals/1.0.0/2.0.0",
      diffAssetEnv,
    );
    const html = await res.text();

    expect(html).toContain("https://drydock.org/og/diff/@preact/signals/1.0.0/2.0.0/card.png");
    expect(html).not.toContain('content="https://drydock.org/og-image.png"');
    // Dimensions must move with the image: the shell declares the 1200x800
    // static card, and cards are 1200x630.
    expect(html).toContain('property="og:image:height" content="630"');
    expect(html).toContain("Drydock package diff card for @preact/signals 1.0.0 to 2.0.0");
  });

  test("serves the diff shell for the package-only /diff/<name> form", async () => {
    // Added-dependency "view diff" links open /diff/<name> in a new tab; a hard
    // navigation must get the diff shell, not the homepage prerender.
    diffAssetRequests.length = 0;
    const res = await fetchWorker("https://drydock.org/diff/peace-banner", diffAssetEnv);
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(diffAssetRequests).toEqual(["/diff/"]);
    expect(html).toContain('<div id="app">diff shell</div>');
  });

  test("serves the diff shell for a scoped package-only /diff/@scope/name form", async () => {
    diffAssetRequests.length = 0;
    const res = await fetchWorker("https://drydock.org/diff/@preact/signals", diffAssetEnv);

    expect(res.status).toBe(200);
    expect(diffAssetRequests).toEqual(["/diff/"]);
  });

  test.each([
    ["/diff/react", "react", "npm package"],
    ["/diff/@preact/signals", "@preact/signals", "npm package"],
    ["/diff/pypi/requests", "requests", "PyPI project"],
  ])("serves self-canonical package metadata before JavaScript on %s", async (path, name, kind) => {
    diffAssetRequests.length = 0;
    let cacheReads = 0;
    const requestEnv = {
      ...diffAssetEnv,
      COMPARE_CACHE: {
        get: async () => {
          cacheReads++;
          return null;
        },
      } as unknown as KVNamespace,
    } satisfies Cloudflare.Env;
    const res = await fetchWorker(`https://drydock.org${path}?utm_source=search`, requestEnv);
    const html = await res.text();
    const title = `${name} release diffs | Drydock`;
    const description = `Compare published versions of the ${kind} ${name} file by file and inspect supply-chain findings in the diff. No account required.`;

    expect(res.status).toBe(200);
    expect(diffAssetRequests).toEqual(["/diff/"]);
    expect(html).toContain(`<title>${title}</title>`);
    expect(html).toContain(`name="description" content="${description}"`);
    expect(html).toContain(`property="og:title" content="${title}"`);
    expect(html).toContain(`property="og:description" content="${description}"`);
    expect(html).toContain(`property="og:url" content="https://drydock.org${path}"`);
    expect(html).toContain(`name="twitter:title" content="${title}"`);
    expect(html).toContain(`name="twitter:description" content="${description}"`);
    expect(html).toContain(`rel="canonical" href="https://drydock.org${path}"`);
    expect(html).toContain('property="og:image" content="https://drydock.org/og-image.png"');
    expect(html).toContain('property="og:image:height" content="800"');
    expect(html).toContain('name="twitter:image" content="https://drydock.org/og-image.png"');
    expect(html).toContain('<div id="app">diff shell</div>');
    expect(cacheReads).toBe(0);
  });

  test("keeps server-owned misses as JSON 404s", async () => {
    const res = await fetchWorker("https://drydock.org/webhooks/not-found", assetEnv);

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not found" });
  });
});
