import { useEffect } from "preact/hooks";

type ScrollTarget = {
  scrollIntoView(options?: ScrollIntoViewOptions): void;
};

type HashTargetRoot = {
  getElementById(id: string): ScrollTarget | null;
};

export function docsHashTargetId(hash: string): string | null {
  if (!hash.startsWith("#") || hash.length === 1) return null;

  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return null;
  }
}

export function scrollToDocsHash(hash: string, root: HashTargetRoot): boolean {
  const id = docsHashTargetId(hash);
  if (!id) return false;

  const target = root.getElementById(id);
  if (!target) return false;

  if ("tagName" in target && target.tagName === "DETAILS")
    (target as HTMLDetailsElement).open = true;
  target.scrollIntoView({ block: "start" });
  return true;
}

export function useArticleHash() {
  useEffect(() => {
    let frame: number | undefined;
    const scrollToCurrentHash = () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        scrollToDocsHash(window.location.hash, document);
      });
    };

    // Cross-page links are intercepted by preact-iso. Once the lazy route
    // mounts, the router scrolls it to the top, so restore the intended anchor
    // after that route transition has committed.
    scrollToCurrentHash();
    window.addEventListener("hashchange", scrollToCurrentHash);
    return () => {
      window.removeEventListener("hashchange", scrollToCurrentHash);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, []);
}
