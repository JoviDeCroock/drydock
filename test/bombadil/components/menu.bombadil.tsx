import { callback, choose, defineComponent } from "preact-bombadil";
import { Menu, MenuItem } from "../../../src/components/Menu";
import "./jsdom-shims";

const ITEMS = ["Acme", "Globex", "Initech"] as const;

export default defineComponent({
  props: () => ({
    disabled: false,
    onSelect: callback<[string]>(),
    current: "Acme" as string,
  }),
  render: ({ disabled, onSelect, current }) => (
    <div>
      <button type="button">Outside</button>
      <Menu
        disabled={disabled}
        triggerAriaLabel="Switch organization"
        trigger={(open) => `${current} ${open ? "▴" : "▾"}`}
      >
        {ITEMS.map((name) => (
          <MenuItem key={name} checked={name === current} onSelect={() => onSelect(name)}>
            {name}
          </MenuItem>
        ))}
      </Menu>
    </div>
  ),
  // @preact/signals runs useSignalEffect re-runs, which show and hide the
  // popover, in the next animation frame in browsers. jsdom's act() flushes them.
  settle: () =>
    typeof requestAnimationFrame === "function"
      ? new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      : undefined,
  actions: ({ screen, click, clickEach, user, setProps, props }) => ({
    toggle: click(screen.getByRole("button", { name: "Switch organization" })),
    outside: click(screen.getByRole("button", { name: "Outside" })),
    pick: clickEach(ITEMS, (name) => screen.queryByRole("menuitemradio", { name })),
    escape: () => user.keyboard("{Escape}"),
    arrowDown: () => user.keyboard("{ArrowDown}"),
    enter: () => user.keyboard("{Enter}"),
    setDisabled: choose([!props.disabled], (disabled) => setProps({ disabled })),
    rename: choose(
      ITEMS.filter((name) => name !== props.current),
      (current) => setProps({ current }),
    ),
  }),
  properties: {
    expandedMatchesPanel({ root }) {
      const trigger = root.querySelector("[aria-haspopup=menu]")!;
      const panel = root.querySelector("[role=menu]") as HTMLElement;
      const expanded = trigger.getAttribute("aria-expanded") === "true";
      const shown = panel.matches(":popover-open");
      return expanded === shown || `aria-expanded=${expanded} but popover-open=${shown}`;
    },
    triggerNamesCurrent({ root, props }) {
      const text = root.querySelector("[aria-haspopup=menu]")!.textContent ?? "";
      return text.startsWith(props.current) || `trigger shows "${text}" for ${props.current}`;
    },
    disabledMenuIsClosed({ root, props }) {
      const expanded = root.querySelector("[aria-haspopup=menu]")!.getAttribute("aria-expanded");
      return !props.disabled || expanded !== "true" || "menu stays open after it was disabled";
    },
  },
});
