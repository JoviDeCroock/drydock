import type {
  AccessibleAnchorHTMLAttributes,
  ButtonHTMLAttributes,
  ComponentChildren,
} from "preact";
import { cn } from "./cn";
import type { DistributiveOmit } from "./element-props";
import { readSignalProp, type SignalOrValue } from "./signal-props";

export type ButtonVariant = "primary" | "neutral" | "secondary" | "ghost" | "danger";
export type ButtonSize = "sm" | "md";

type ButtonBaseProps = {
  variant?: ButtonVariant;
  size?: ButtonSize;
  class?: string;
  children?: ComponentChildren;
};

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "class"> & ButtonBaseProps;
type AnchorProps = DistributiveOmit<AccessibleAnchorHTMLAttributes<HTMLAnchorElement>, "class"> &
  ButtonBaseProps;

const base =
  "inline-flex items-center justify-center gap-1.5 font-medium leading-none rounded-md border border-transparent transition-colors duration-150 ease-out cursor-pointer disabled:cursor-not-allowed disabled:opacity-50";

const variantStyles: Record<ButtonVariant, string> = {
  neutral: "bg-ink text-bg hover:opacity-85",
  primary: "bg-accent text-accent-on hover:bg-accent-hover",
  secondary: "bg-surface-2 text-ink border-border hover:border-border-strong",
  // A ghost link marked aria-current="page" is the header nav's current
  // section: the accent text the settings sidebar uses for its active tab.
  ghost:
    "bg-transparent text-ink-muted hover:bg-surface-2 hover:text-ink aria-[current=page]:text-accent aria-[current=page]:hover:text-accent",
  danger: "bg-danger text-danger-on hover:brightness-95",
};

const sizeStyles: Record<ButtonSize, string> = {
  sm: "px-2.5 py-1.5 min-h-8 max-sm:min-h-10",
  md: "px-4 py-2 min-h-[36px] max-sm:min-h-[42px]",
};

// White-on-accent (and white-on-danger) requires 13px/500 minimum per
// docs/design.md's contrast rules, so small primary/danger buttons keep the md
// text size; the quieter variants may drop to 12px at size sm. Pixel, not
// `text-xs`: the root is 14px, so 0.75rem would land at 10.5px, under the
// 11px floor for a label the reader reads.
function textSize(variant: ButtonVariant, size: ButtonSize): string {
  if (size === "md") return "text-[13px]";
  return variant === "primary" || variant === "danger" ? "text-[13px]" : "text-[12px]";
}

export function Button({
  variant = "primary",
  size = "md",
  class: className,
  children,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      class={cn(base, variantStyles[variant], sizeStyles[size], textSize(variant, size), className)}
      {...props}
    >
      {children}
    </button>
  );
}

export function LinkButton({
  variant = "primary",
  size = "md",
  class: className,
  children,
  ...props
}: AnchorProps) {
  return (
    <a
      class={cn(
        base,
        "no-underline",
        variantStyles[variant],
        sizeStyles[size],
        textSize(variant, size),
        className,
      )}
      {...props}
    >
      {children}
    </a>
  );
}

/**
 * The paginated list footer: one secondary button whose label and disabled
 * state follow the model's in-flight flag. `loading`/`disabled` may be signals
 * so the list body does not re-render on the fetch round-trip.
 */
export function LoadMoreButton({
  loading,
  disabled,
  onClick,
  label = "Load more",
  size = "sm",
}: {
  loading: SignalOrValue<boolean>;
  disabled?: SignalOrValue<boolean>;
  onClick: () => void;
  label?: string;
  size?: ButtonSize;
}) {
  const busy = readSignalProp(loading);
  const blocked = disabled === undefined ? false : readSignalProp(disabled);
  return (
    <Button variant="secondary" size={size} onClick={onClick} disabled={busy || blocked}>
      {busy ? "Loading…" : label}
    </Button>
  );
}
