import { useComputed, useSignal } from "@preact/signals";
import { defineComponent } from "preact-bombadil";
import { Dialog } from "../../../src/components/Dialog";
import "./jsdom-shims";

// Mirrors TwoFactorSection's backup-codes step: the page refuses to close the
// dialog until the user confirms they saved the codes.
function Page() {
  const open = useSignal(false);
  const saved = useSignal(false);
  const state = useComputed(() => (open.value ? "open" : "closed"));
  return (
    <>
      <button type="button" onClick={() => (open.value = true)}>
        Enroll
      </button>
      <output aria-label="Page state">{state}</output>
      <Dialog
        open={open}
        dismissible={false}
        title="Save your backup codes"
        onClose={() => {
          if (!saved.value) return;
          open.value = false;
        }}
      >
        <button type="button" onClick={() => (saved.value = true)}>
          I saved them
        </button>
      </Dialog>
    </>
  );
}

export default defineComponent({
  render: () => <Page />,
  // A dialog's close event arrives in a later task than the close itself.
  settle: () => new Promise((resolve) => setTimeout(resolve)),
  actions: ({ screen, click, press }) => {
    const dialog = document.querySelector("dialog");
    return {
      enroll: click(screen.queryByRole("button", { name: "Enroll" })),
      saved: click(screen.queryByRole("button", { name: "I saved them" })),
      // A trusted key press in Chrome. A second Escape with no user activation
      // in between closes the dialog even though the page cancels it.
      escape: press("Escape"),
      // The same browser-made close, for jsdom, which has no close watcher.
      browserCloses: dialog?.open === true && (() => dialog.close()),
    };
  },
  properties: {
    dialogFollowsPageState({ screen }) {
      const pageOpen = screen.getByRole("status", { name: "Page state" }).textContent === "open";
      const shown = document.querySelector("dialog")?.open ?? false;
      return (
        pageOpen === shown || `page says ${pageOpen ? "open" : "closed"}, dialog.open=${shown}`
      );
    },
  },
});
