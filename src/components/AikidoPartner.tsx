import aikidoLight from "../assets/aikido-wordmark.svg";
import aikidoDark from "../assets/aikido-wordmark-inverted.svg";
import { cn } from "./cn";
import { SectionLabel } from "./Typography";

// Static attribution only: source and placement, never package, version, scan,
// or share-token context. Sponsor links drop `noreferrer` so the site-wide
// strict-origin-when-cross-origin policy sends Aikido our origin, not the path.
export type AikidoPlacement = "footer" | "landing" | "diff" | "diff-install-protection";

export function aikidoUrl(placement: AikidoPlacement): string {
  const params = new URLSearchParams({
    utm_source: "drydock",
    utm_medium: "referral",
    utm_content: placement,
  });
  return `https://www.aikido.dev/?${params}`;
}

const markSizeClass = {
  xs: "h-[14px]",
  sm: "h-[18px]",
  md: "h-6",
  lg: "h-8",
} as const;

type MarkSize = keyof typeof markSizeClass;

function AikidoMark({ size = "sm", class: className }: { size?: MarkSize; class?: string }) {
  const imageClass = cn("w-auto", markSizeClass[size]);
  const imgProps = {
    alt: "Aikido Security",
    loading: "lazy",
    decoding: "async",
  } as const;
  return (
    // Swapped via the same prefers-color-scheme media query the theme tokens
    // use (Tailwind `dark:`), so the mark can never disagree with the page
    // theme — <picture> source selection is evaluated separately from CSS.
    <span class={cn("inline-flex items-center leading-none", className)}>
      <img src={aikidoLight} {...imgProps} class={cn(imageClass, "dark:hidden")} />
      <img src={aikidoDark} {...imgProps} class={cn(imageClass, "hidden dark:inline-block")} />
    </span>
  );
}

export function AikidoFootnote({
  placement = "footer",
  class: className,
}: {
  placement?: AikidoPlacement;
  class?: string;
}) {
  return (
    <a
      href={aikidoUrl(placement)}
      target="_blank"
      rel="noopener"
      class={cn(
        "text-[13px] text-ink-muted inline-flex items-center opacity-80 hover:opacity-100 transition-opacity duration-150 ease-out",
        className,
      )}
      // No aria-label override: the accessible name composes from the visible
      // "Sponsored by" text plus the wordmark's alt, keeping the sponsorship
      // context (WCAG 2.5.3 label-in-name).
    >
      <span class="mr-2">Sponsored by</span> <AikidoMark size="xs" />
    </a>
  );
}

export function AikidoPartnerStrip({
  placement,
  compact = false,
  class: className,
}: {
  placement: AikidoPlacement;
  compact?: boolean;
  class?: string;
}) {
  return (
    <section
      aria-label="Sponsored by Aikido Security"
      class={cn("flex flex-col", compact ? "gap-2 md:gap-4" : "gap-4", className)}
    >
      <SectionLabel as="p">Sponsored by</SectionLabel>
      <a
        href={aikidoUrl(placement)}
        target="_blank"
        rel="noopener"
        class={cn(
          "group self-center inline-flex items-center gap-2",
          compact ? "md:min-h-12" : "flex-col",
        )}
        aria-label="Visit Aikido Security"
      >
        <AikidoMark
          size={compact ? "md" : "lg"}
          class="opacity-80 transition-opacity duration-150 ease-out group-hover:opacity-100"
        />
        <span class="font-mono text-[11px] tracking-[0.05em] text-ink-subtle transition-colors duration-150 ease-out group-hover:text-ink-muted">
          aikido.dev →
        </span>
      </a>
    </section>
  );
}
