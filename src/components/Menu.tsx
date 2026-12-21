import type { ButtonHTMLAttributes, ComponentChildren } from "preact";
import { useId, useRef } from "preact/hooks";
import { useComputed, useSignal, useSignalEffect } from "@preact/signals";
import { useLiveSignal } from "@preact/signals/utils";
import { cn } from "./cn";
import { menuPanelPosition } from "./menu-position";

interface MenuProps {
  trigger: (open: boolean) => ComponentChildren;
  children: ComponentChildren;
  align?: "start" | "end";
  triggerClass?: string;
  // `icon` is the square 28px overflow trigger that sits at the end of a row.
  // `bare` leaves the button unstyled for a trigger that brings its own shape,
  // such as an avatar or an org switcher.
  triggerVariant?: "bare" | "icon";
  triggerAriaLabel?: string;
  panelClass?: string;
  disabled?: boolean;
}

const MENU_ICON_TRIGGER_CLASS =
  "inline-flex items-center justify-center h-7 w-7 max-sm:h-10 max-sm:w-10 rounded-md border border-transparent text-ink-muted hover:bg-surface-2 hover:text-ink transition-colors duration-150";

export function Menu({
  trigger,
  children,
  align = "start",
  triggerClass,
  triggerVariant = "bare",
  triggerAriaLabel,
  panelClass,
  disabled,
}: MenuProps) {
  const open = useSignal(false);
  const focusFirstOnOpen = useSignal(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();

  // `trigger` is a plain prop whose closure can change (e.g. its label derives
  // from parent state) without `open` changing. Track it via a live signal so
  // the computed recomputes when the prop updates, not only on open toggles.
  const triggerSignal = useLiveSignal(trigger);
  const triggerContent = useComputed(() => triggerSignal.value(open.value));

  // Disabling an open menu (the org switcher while it is busy) closes it:
  // otherwise its items stay clickable behind a disabled trigger.
  const disabledSignal = useLiveSignal(disabled);
  useSignalEffect(() => {
    if (disabledSignal.value) open.value = false;
  });

  const getEnabledMenuItems = () => {
    const node = rootRef.current;
    if (!node) return [];
    return Array.from(
      node.querySelectorAll<HTMLElement>("[data-menu-item]:not([disabled])"),
    ).filter((item) => item.getClientRects().length > 0);
  };

  const focusMenuItem = (index: number) => {
    const items = getEnabledMenuItems();
    if (!items.length) return;
    const nextIndex = ((index % items.length) + items.length) % items.length;
    items[nextIndex]?.focus();
  };

  const positionPanel = () => {
    const triggerNode = triggerRef.current;
    const panelNode = panelRef.current;
    if (!triggerNode || !panelNode) return;
    const position = menuPanelPosition(
      triggerNode.getBoundingClientRect(),
      panelNode.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight },
      align,
    );
    panelNode.style.top = `${position.top}px`;
    panelNode.style.left = `${position.left}px`;
  };

  useSignalEffect(() => {
    const isOpen = open.value;
    const panelNode = panelRef.current;
    if (!panelNode) return;
    if (!isOpen) {
      if (panelNode.matches(":popover-open")) panelNode.hidePopover();
      return;
    }

    panelNode.style.visibility = "hidden";
    if (!panelNode.matches(":popover-open")) panelNode.showPopover();
    positionPanel();
    panelNode.style.visibility = "";

    const onPositionChange = () => positionPanel();
    const onPointer = (event: PointerEvent) => {
      const node = rootRef.current;
      if (!node) return;
      if (event.target instanceof Node && !node.contains(event.target)) {
        open.value = false;
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      open.value = false;
      focusFirstOnOpen.value = false;
      triggerRef.current?.focus();
    };
    window.addEventListener("resize", onPositionChange);
    window.addEventListener("scroll", onPositionChange, true);
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("resize", onPositionChange);
      window.removeEventListener("scroll", onPositionChange, true);
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  });

  useSignalEffect(() => {
    if (!open.value || !focusFirstOnOpen.value) return;
    const frame = requestAnimationFrame(() => {
      focusMenuItem(0);
      focusFirstOnOpen.value = false;
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  });

  const onRootKeyDown = (event: KeyboardEvent) => {
    const key = event.key;
    if (disabled) return;

    if (event.target === triggerRef.current && !open.value) {
      if (key === "Enter" || key === " " || key === "ArrowDown") {
        event.preventDefault();
        open.value = true;
        focusFirstOnOpen.value = true;
      }
      return;
    }

    if (!open.value) return;

    if (key === "Escape") {
      event.preventDefault();
      open.value = false;
      focusFirstOnOpen.value = false;
      triggerRef.current?.focus();
      return;
    }

    if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
      event.preventDefault();
      const items = getEnabledMenuItems();
      if (!items.length) return;
      const active = document.activeElement;
      const currentIndex = items.indexOf(active as HTMLElement);
      let nextIndex = 0;
      if (key === "Home") {
        nextIndex = 0;
      } else if (key === "End") {
        nextIndex = items.length - 1;
      } else if (currentIndex === -1) {
        nextIndex = key === "ArrowUp" ? items.length - 1 : 0;
      } else if (key === "ArrowDown") {
        nextIndex = currentIndex + 1;
      } else {
        nextIndex = currentIndex - 1;
      }
      focusMenuItem(nextIndex);
    }
  };

  const onPanelClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest("[data-menu-item]")) return;
    open.value = false;
    // The activated item unmounts with the panel; without this, keyboard
    // activation (Enter fires a click) strands focus on <body>.
    triggerRef.current?.focus();
  };

  // Tabbing out of the menu should close it — Tab is not menu navigation, and
  // leaving a stale open panel behind confuses both sighted keyboard users and
  // AT (aria-expanded would keep announcing "expanded").
  const onFocusOut = (event: FocusEvent) => {
    if (!open.value) return;
    const node = rootRef.current;
    const next = event.relatedTarget;
    // A null relatedTarget is ambiguous: focus left the document, or (Safari /
    // Firefox-macOS) a mousedown on a button blurred without focusing.
    // Closing on null would unmount the panel before an in-panel click fires,
    // silently swallowing the activation — and click-outside is already
    // handled by the document pointerdown listener. Only close when focus
    // verifiably moved to an element outside the menu.
    if (!(next instanceof Node)) return;
    if (node && node.contains(next)) return;
    open.value = false;
    focusFirstOnOpen.value = false;
  };

  return (
    <div
      ref={rootRef}
      onKeyDown={onRootKeyDown}
      onFocusOut={onFocusOut}
      class="relative inline-block"
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={(event) => {
          if (disabled) return;
          if (event.detail === 0) return;
          open.value = !open.value;
        }}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={triggerAriaLabel}
        class={cn(
          "cursor-pointer disabled:cursor-not-allowed disabled:opacity-60",
          triggerVariant === "icon" && MENU_ICON_TRIGGER_CLASS,
          triggerClass,
        )}
      >
        {triggerContent}
      </button>
      <div
        ref={panelRef}
        id={panelId}
        role="menu"
        popover="manual"
        onClick={onPanelClick}
        class={cn(
          "fixed z-20 m-0 min-w-[200px] max-w-[calc(100vw-1rem)] max-h-[calc(100vh-1rem)] overflow-y-auto",
          "bg-surface border border-border rounded-md shadow-md px-0 py-1",
          panelClass,
        )}
      >
        {children}
      </div>
    </div>
  );
}

type MenuItemProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "class" | "onClick"> & {
  onSelect?: () => void;
  tone?: "default" | "accent" | "danger";
  // Set on every item of a single-choice group (the org switcher): the item
  // becomes a `menuitemradio` and the chosen one keeps an accent cue, so the
  // current choice stays visible without hover or focus.
  checked?: boolean;
  class?: string;
  children: ComponentChildren;
};

const menuItemToneClass: Record<NonNullable<MenuItemProps["tone"]>, string> = {
  default: "text-ink",
  accent: "text-accent",
  danger: "text-danger-text",
};

export function MenuItem({
  onSelect,
  tone = "default",
  checked,
  class: className,
  children,
  type = "button",
  disabled,
  ...props
}: MenuItemProps) {
  return (
    <button
      type={type}
      data-menu-item
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      onClick={onSelect}
      disabled={disabled}
      class={cn(
        "w-full text-left text-[13px] px-3 py-1.5 max-sm:py-3 cursor-pointer",
        "hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent",
        checked ? "text-accent font-medium" : menuItemToneClass[tone],
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

type MenuLinkProps = {
  href: string;
  tone?: "default" | "accent";
  class?: string;
  children: ComponentChildren;
};

// Anchor counterpart to MenuItem for in-app navigation: preact-iso intercepts
// the click for client-side routing, and the `data-menu-item` marker lets the
// panel close on select just like a button item.
export function MenuLink({ href, tone = "default", class: className, children }: MenuLinkProps) {
  return (
    <a
      href={href}
      data-menu-item
      role="menuitem"
      class={cn(
        "block w-full text-left text-[13px] px-3 py-1.5 max-sm:py-3 cursor-pointer no-underline",
        "hover:bg-surface-2",
        tone === "accent" ? "text-accent" : "text-ink",
        className,
      )}
    >
      {children}
    </a>
  );
}

export function MenuSeparator() {
  return <div class="my-1 border-t border-border" />;
}

export function MenuLabel({ children }: { children: ComponentChildren }) {
  return (
    <div class="px-3 py-1.5 text-[11px] font-mono text-ink-subtle uppercase tracking-[0.08em]">
      {children}
    </div>
  );
}
