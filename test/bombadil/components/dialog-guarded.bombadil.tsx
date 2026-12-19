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
  actions: ({ screen, click, user }) => ({
    enroll: click(screen.queryByRole("button", { name: "Enroll" })),
    escape: () => user.keyboard("{Escape}"),
  }),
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
