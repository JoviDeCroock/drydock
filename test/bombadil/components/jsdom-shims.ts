// jsdom implements neither modal dialogs nor popovers. Model only what the
// components rely on, so jsdom checks exercise the component instead of
// failing on the missing API. Real browsers keep their native behavior.
if (typeof HTMLDialogElement !== "undefined" && !HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    // Browsers fire `close` from a later task.
    setTimeout(() => this.dispatchEvent(new Event("close")));
  };
}

if (typeof HTMLElement !== "undefined" && !("showPopover" in HTMLElement.prototype)) {
  const shown = new WeakSet<Element>();
  const matches = Element.prototype.matches;
  Object.assign(HTMLElement.prototype, {
    showPopover(this: HTMLElement) {
      shown.add(this);
    },
    hidePopover(this: HTMLElement) {
      shown.delete(this);
    },
  });
  Element.prototype.matches = function (this: Element, selector: string) {
    return selector === ":popover-open" ? shown.has(this) : matches.call(this, selector);
  } as typeof matches;
}
