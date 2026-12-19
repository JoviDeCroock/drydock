import { useSignal } from "@preact/signals";
import { callback, defineComponent } from "preact-bombadil";
import { Dialog } from "../../../src/components/Dialog";
import "./jsdom-shims";

// Mirrors how pages mount Dialog: a page-owned signal opened by a trigger,
// and an onClose that records the dismissal and closes the signal.
function Page({ onClose, onOpen }: { onClose: (wasOpen: boolean) => void; onOpen: () => void }) {
  const open = useSignal(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          onOpen();
          open.value = true;
        }}
      >
        Open
      </button>
      <Dialog
        open={open}
        title="Delete key"
        onClose={() => {
          onClose(open.peek());
          open.value = false;
        }}
      >
        <input aria-label="Name" />
      </Dialog>
    </>
  );
}

export default defineComponent({
  props: () => ({ onClose: callback<[boolean]>(), onOpen: callback() }),
  render: (props) => <Page {...props} />,
  // A dialog's close event arrives in a later task than the click that closed it.
  settle: () => new Promise((resolve) => setTimeout(resolve)),
  actions: ({ screen, click, user }) => {
    const dialog = document.querySelector("dialog");
    const isOpen = dialog?.open ?? false;
    return {
      open: click(screen.queryByRole("button", { name: "Open" })),
      dismiss: isOpen && click(screen.queryByRole("button", { name: "Close" })),
      escape: isOpen && (() => user.keyboard("{Escape}")),
    };
  },
  properties: {
    // One dismissal is one onClose call: callers clear forms, reset
    // in-flight state or log analytics there.
    oneCloseCallPerOpen({ props }) {
      const redundant = props.onClose.calls.filter(([wasOpen]) => !wasOpen).length;
      return (
        redundant === 0 ||
        `onClose ran ${redundant} extra time(s) after the page had already closed the dialog`
      );
    },
  },
});
