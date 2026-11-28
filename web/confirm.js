// Confirmation dialog.
//
// A promise-based modal that replaces window.confirm. It exists instead of a
// library because the only thing this project needs is a question with two
// answers, and the page that asks it is also the page that deletes files.
//
// Usage:
//   const ok = await vdcConfirm({ title, message, details, confirmLabel, danger });
(function () {
  let overlay = null;
  let resolveCurrent = null;
  let lastFocused = null;

  function build() {
    const root = document.createElement("div");
    root.className = "modal confirm-modal hidden";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");

    const card = document.createElement("div");
    card.className = "modal-card confirm-card";

    const title = document.createElement("h2");
    title.className = "confirm-title";

    const message = document.createElement("p");
    message.className = "confirm-message";

    const details = document.createElement("ul");
    details.className = "confirm-details";

    const foot = document.createElement("div");
    foot.className = "confirm-foot";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "confirm-cancel";

    const accept = document.createElement("button");
    accept.type = "button";
    accept.className = "confirm-accept";

    foot.append(cancel, accept);
    card.append(title, message, details, foot);
    root.append(card);

    // Clicking the backdrop or pressing Escape answers "no", which is the safe
    // answer for a destructive question.
    root.addEventListener("click", (event) => {
      if (event.target === root) settle(false);
    });
    cancel.addEventListener("click", () => settle(false));
    accept.addEventListener("click", () => settle(true));
    root.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        settle(false);
      }
    });

    document.body.append(root);
    return { root, title, message, details, cancel, accept };
  }

  function settle(answer) {
    if (overlay === null) return;
    overlay.root.classList.add("hidden");
    document.removeEventListener("keydown", onKeydown, true);
    const resolve = resolveCurrent;
    resolveCurrent = null;
    if (lastFocused !== null && typeof lastFocused.focus === "function") lastFocused.focus();
    lastFocused = null;
    if (resolve !== null) resolve(answer);
  }

  function onKeydown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      settle(false);
    }
  }

  window.vdcConfirm = function vdcConfirm(options) {
    const config = options ?? {};
    if (overlay === null) overlay = build();

    overlay.title.textContent = config.title ?? "Are you sure?";
    overlay.message.textContent = config.message ?? "";

    overlay.details.innerHTML = "";
    const extra = Array.isArray(config.details) ? config.details : [];
    for (const line of extra) {
      const item = document.createElement("li");
      item.textContent = line;
      overlay.details.append(item);
    }
    overlay.details.hidden = extra.length === 0;

    overlay.accept.textContent = config.confirmLabel ?? "Confirm";
    overlay.cancel.textContent = config.cancelLabel ?? "Cancel";
    overlay.accept.classList.toggle("danger", config.danger === true);

    overlay.root.classList.remove("hidden");
    lastFocused = document.activeElement;
    document.addEventListener("keydown", onKeydown, true);
    // Focus lands on the safe answer first: a stray Enter must not delete.
    overlay.cancel.focus();

    return new Promise((resolve) => {
      resolveCurrent = resolve;
    });
  };
})();
