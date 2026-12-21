import { choose, clock, defineComponent } from "preact-bombadil";
import {
  clearToastsForTest,
  pushToast,
  Toaster,
  toastItemsForTest,
} from "../../../src/components/Toast";

const TTL_MS = 4000;

export default defineComponent({
  props: (scope) => {
    // The store keeps its timers in module scope and calls the global
    // setTimeout, so install the clock before anything schedules a dismissal.
    const time = clock(scope, { install: true });
    // The store is module-level: reset it so attempts stay independent.
    clearToastsForTest();
    scope.onCleanup(clearToastsForTest);
    return {
      time,
      // When each toast should disappear on its own. Critical and hovered
      // toasts have no deadline. Toasts the user dismissed are dropped.
      deadlines: new Map<string, number>(),
      critical: new Set<string>(),
      // Mutable per attempt: which toast the pointer is on, and a counter so a
      // replay produces the same messages.
      state: { pointer: null as string | null, pushed: 0 },
    };
  },
  render: () => <Toaster />,
  actions: ({ user, props }) => {
    const { time, deadlines, critical, state } = props;
    const toasts = [...document.querySelectorAll<HTMLElement>("[role=status],[role=alert]")];
    const messages = toasts.map((t) => t.textContent!.replace("✕", "").trim());
    const find = (m: string) => toasts.find((t) => t.textContent!.includes(m)) ?? null;
    // Moving the pointer onto another toast leaves the one it was on, which
    // restarts that toast's full lifetime.
    const leave = () => {
      const left = state.pointer;
      state.pointer = null;
      if (left !== null && deadlines.has(left) && !critical.has(left))
        deadlines.set(left, time.now + TTL_MS);
    };
    return {
      info:
        toasts.length < 3 &&
        (() => {
          const message = `saved ${++state.pushed}`;
          deadlines.set(message, time.now + TTL_MS);
          pushToast(message, "ok");
        }),
      critical:
        toasts.length < 3 &&
        (() => {
          const message = `failed ${++state.pushed}`;
          critical.add(message);
          deadlines.set(message, Infinity);
          pushToast(message, "critical");
        }),
      dismiss: choose(messages, (m) => {
        if (state.pointer !== m) leave();
        state.pointer = null;
        deadlines.delete(m);
        return user.click(find(m)!.querySelector("button")!);
      }),
      hover: choose(
        messages.filter((m) => m !== state.pointer),
        (m) => {
          leave();
          state.pointer = m;
          deadlines.set(m, Infinity);
          return user.hover(find(m)!);
        },
      ),
      unhover:
        state.pointer !== null &&
        messages.includes(state.pointer) &&
        (() => {
          const element = find(state.pointer!)!;
          leave();
          return user.unhover(element);
        }),
      advance: choose([1, TTL_MS - 1, TTL_MS], (ms) => time.advance(ms)),
    };
  },
  properties: {
    toastsLiveUntilTheirDeadline({ props: { time, deadlines } }) {
      const shown = toastItemsForTest().map((t) => t.message);
      for (const [message, deadline] of deadlines) {
        const expected = time.now < deadline;
        if (shown.includes(message) === expected) continue;
        if (!expected)
          return `${message} still shown at ${time.now}ms, after its ${deadline}ms deadline`;
        return deadline === Infinity
          ? `${message} vanished at ${time.now}ms while critical or hovered`
          : `${message} vanished at ${time.now}ms, before its ${deadline}ms deadline`;
      }
      return true;
    },
  },
});
