import { choose, defineComponent } from "preact-bombadil";
import {
  clearToastsForTest,
  pushToast,
  Toaster,
  toastItemsForTest,
} from "../../../src/components/Toast";

let pushed = 0;

export default defineComponent({
  props: (scope) => {
    // The store is module-level: reset it so attempts stay independent.
    clearToastsForTest();
    scope.onCleanup(clearToastsForTest);
    return {
      log: {
        criticalPushed: [] as string[],
        dismissedByUser: [] as string[],
        hovered: [] as string[],
      },
    };
  },
  render: () => <Toaster />,
  actions: ({ user, props: { log } }) => {
    const toasts = [...document.querySelectorAll<HTMLElement>("[role=status],[role=alert]")];
    const messages = toasts.map((t) => t.textContent!.replace("✕", "").trim());
    const find = (m: string) => toasts.find((t) => t.textContent!.includes(m)) ?? null;
    return {
      info: toasts.length < 3 && (() => pushToast(`saved ${++pushed}`, "ok")),
      critical:
        toasts.length < 3 &&
        (() => {
          const message = `failed ${++pushed}`;
          log.criticalPushed.push(message);
          pushToast(message, "critical");
        }),
      dismiss: choose(messages, (m) => {
        log.dismissedByUser.push(m);
        return user.click(find(m)!.querySelector("button")!);
      }),
      hover: choose(
        messages.filter((m) => !log.hovered.includes(m)),
        (m) => {
          log.hovered.push(m);
          return user.hover(find(m)!);
        },
      ),
      unhover: choose(
        log.hovered.filter((m) => messages.includes(m)),
        (m) => {
          log.hovered.splice(log.hovered.indexOf(m), 1);
          return user.unhover(find(m)!);
        },
      ),
      // The TTL is a module constant, so the only clock is the real one.
      wait: () => new Promise((resolve) => setTimeout(resolve, 4_100)),
    };
  },
  properties: {
    criticalToastsStayUntilDismissed({ props: { log } }) {
      const shown = toastItemsForTest().map((t) => t.message);
      const lost = log.criticalPushed.filter(
        (m) => !shown.includes(m) && !log.dismissedByUser.includes(m),
      );
      return lost.length === 0 || `critical toast vanished: ${lost.join(", ")}`;
    },
    hoveredToastsStay({ props: { log } }) {
      const shown = toastItemsForTest().map((t) => t.message);
      const lost = log.hovered.filter(
        (m) => !shown.includes(m) && !log.dismissedByUser.includes(m),
      );
      return lost.length === 0 || `hovered toast auto-dismissed: ${lost.join(", ")}`;
    },
  },
});
