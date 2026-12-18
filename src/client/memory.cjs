"use strict";

const style = `
.wl-group.xx-memory[data-activity=memory] {
  position: relative; padding: 11px 13px 8px; color: var(--xx-ink);
  border-radius: 13px; border: 1px solid color-mix(in srgb, #389672 10%, var(--xx-line));
  background: linear-gradient(148deg, color-mix(in srgb, #389672 6%, var(--xx-paper)), var(--xx-paper) 72%);
}
.xx-memory .xm-header, .xx-memory .xm-footer, .xx-memory .xm-toggle, .xx-memory .xm-square {
  display: flex; align-items: center; gap: 7px;
}
.xx-memory .xm-header { min-height: 26px; font-weight: 600; font-size: 13.5px; }
.xx-memory .xm-feather { color: color-mix(in srgb, #3d9e78 77%, var(--xx-ink)); }
.xx-memory .xm-btns { position: relative; margin-inline-start: auto; }
.xx-memory .xm-square { justify-content: center; color: var(--xx-muted); width: 26px; height: 26px; border-radius: 7px; }
.xx-memory .xm-square:hover, .xx-memory .xm-square[aria-expanded=true], .xx-memory .xm-menu button:hover { background: var(--xx-surface); color: var(--xx-ink); }
.xx-memory .xm-menu {
  position: absolute; right: 0; top: 100%; z-index: 4; border: 1px solid var(--xx-line);
  padding: 4px; width: max-content; max-width: 220px; border-radius: 10px;
  background: var(--xx-paper); box-shadow: 0 5px 16px color-mix(in srgb, var(--xx-ink) 10%, transparent);
}
.xx-memory .xm-menu button { display: block; width: 100%; padding: 6px 9px; font-size: 12px; border-radius: 6px; }
.xx-memory .xm-date { display: block; margin: 5px 0 6px; color: var(--xx-muted); font-size: 11.5px; }
.xx-memory .xm-text, .xx-memory .xm-empty { margin: 5px 0; font-size: 13px; line-height: 1.63; white-space: pre-wrap; overflow-wrap: anywhere; }
.xx-memory .xm-text { color: color-mix(in srgb, var(--xx-ink) 75%, var(--xx-muted)); }
.xx-memory .xm-empty { color: var(--xx-muted); font-size: 12.5px; margin: 8px 0; }
.xx-memory .xm-footer { border-top: 1px solid var(--xx-line); margin-top: 12px; padding-top: 6px; }
.xx-memory .xm-toggle { flex: 1; min-height: 30px; font-weight: 500; color: var(--xx-muted); }
.xx-memory .xm-toggle:hover, .xx-memory .xm-item:hover { color: var(--xx-blue); }
.xx-memory .xm-toggle[aria-expanded=false] svg:last-child { transform: rotate(-90deg); }
.xx-memory .xm-item { padding: 8px 0; display: block; width: 100%; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.xx-memory .xm-item + .xm-item { border-top: 1px solid var(--xx-line); }
.xx-memory .xm-item small { display: block; font-size: 11px; margin-top: 4px; }
.xx-memory .xm-legacy summary { font-size: 12px; color: var(--xx-muted); cursor: pointer; padding-block: 6px; }
.xx-memory .xm-list { max-height: 300px; overflow: auto; }
.xx-memory button:focus-visible { outline: 2px solid var(--xx-blue); outline-offset: 1px; }
.xx-memory button:disabled { opacity: .55; cursor: default; }
`;

function createMemory(React, stamp) {
  const { createElement: h, useState } = React;

  function icon(name) {
    const feather = name === "feather";
    const size = feather ? 19 : name === "arrow" ? 13 : 16;
    return h("svg", { className: feather ? "xm-feather" : "", width: size, height: size,
      "aria-hidden": true, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.75,
      strokeLinecap: "round", strokeLinejoin: "round" },
      feather ? h("path", { d: "M5 1 6.3 3.7 9 5 6.3 6.3 5 9 3.7 6.3 1 5 3.7 3.7Z", fill: "currentColor", stroke: "none" }) : null,
      h("path", { d: {
        feather: "M5 22c1.5-4 4.6-8.2 8.8-11.7M7.1 17.8C6.8 10.8 13 4.4 22 4c-1.8 1.9-3.2 4.4-4 7l-3 1.5 2 .4c-2 3.4-6.1 5-9.9 4.9Z",
        arrow: "m6 9 6 6 6-6",
        book: "M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm-2 16a2 2 0 0 1 2-2h13M10 3v8l2.5-2 2.5 2V3",
        add: "M12 4v16M4 12h16",
        options: "M4 12h.2M12 12h.2M20 12h.2",
      }[name], strokeWidth: name === "options" ? 3.2 : undefined }));
  }

  return function Memory({ t, state }) {
    const [menu, setMenu] = useState(false);
    const [longOpen, setLongOpen] = useState(null);
    const [expanded, setExpanded] = useState(null);
    const [draft, setDraft] = useState(null);
    const [removing, setRemoving] = useState(false);
    const [clearAt, setClearAt] = useState(null);
    const [failed, setFailed] = useState(false);
    if (!state.data) return null;
    const { memories = [], recentMemory, memoryStatus, autoMemory = true } = state.data;
    // A newly loaded panel may still be talking to an older DSH process.
    const isLegacy = note => note.source === "local" || note.source === "bot";
    const items = memories.filter(note => !isLegacy(note));
    const legacy = state.data.legacyMemories ?? memories.filter(isLegacy);
    const recent = recentMemory?.source === "local" ? null : recentMemory;
    const fullList = items.length + legacy.length >= 50;
    const phase = memoryStatus?.phase;
    const activity = !autoMemory ? null : phase === "pending" ? "memory.pending" :
      ["failed", "unavailable"].includes(phase) ? "memory.unavailable" : null;
    const open = longOpen ?? (!recent && items.length > 0);
    const full = expanded === recent?.updatedAt;
    const text = recent?.text || "";
    const preview = Array.from(text.split("\n", 3).join("\n")).slice(0, 84).join("");
    const truncated = preview.length < text.length;
    function dismiss() {
      setMenu(false);
      setClearAt(null);
    }
    function edit(note) {
      dismiss();
      setDraft(note);
      setLongOpen(true);
      setFailed(false);
      setRemoving(false);
    }
    async function submit(action) {
      if (await state.request({ ...draft, action })) edit(null);
      else setFailed(true);
    }
    async function change(input) {
      dismiss();
      setFailed(!await state.request(input));
    }
    const add = () => edit({ text: "", requestId: globalThis.crypto?.randomUUID?.() });
    const control = (label, onClick, disabled, className = "wl-link") =>
      h("button", { type: "button", className, onClick, disabled: state.busy || disabled }, t(label));
    const entry = note => h("button", { type: "button", key: note.id, className: "xm-item", onClick: () => edit(note), title: t("feed.edit") },
      note.text, h("small", null, (note.source ? t("memory." + note.source) + " · " : "") + stamp(note.updatedAt)));
    const editor = draft ? h("div", { className: "dpb-personal wl-editor" },
      h("textarea", { autoFocus: true, rows: 4, value: draft.text, maxLength: 600, disabled: state.busy,
        "aria-label": t("feed.memory"), placeholder: t("feed.example"),
        onChange: e => { setDraft({ ...draft, text: e.target.value }); setRemoving(false); },
        onKeyDown: e => {
          if (e.nativeEvent?.isComposing) return;
          if (e.key === "Escape") edit(null);
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && draft.text.trim()) { e.preventDefault(); submit("remember"); }
        } }),
      h("small", null, t("feed.privacy")),
      h("div", { className: "wl-head" },
        draft.id ? control(removing ? "plan.confirmRemove" : "plan.remove", () => removing ? submit("forget") : setRemoving(true), false, "wl-link wl-danger") : null,
        h("span", { style: { flex: 1 } }),
        control("connectors.form.cancel", () => edit(null)),
        control("feed.save", () => submit("remember"), !draft.text.trim(), "dpb-personal__primary"))) : null;

    return h("section", { className: "wl-group xx-memory", "data-activity": "memory", "aria-label": t("feed.memory") },
      h("style", null, style),
      h("div", { className: "xm-header" },
        icon("feather"), t("memory.recent"), autoMemory ? null : h("small", null, t("memory.paused")),
        h("div", { className: "xm-btns",
          onKeyDown: e => { if (e.key === "Escape") { dismiss(); e.currentTarget.firstElementChild?.focus(); } },
          onBlur: e => { if (!e.currentTarget.contains(e.relatedTarget)) dismiss(); } },
          h("button", { type: "button", className: "xm-square", "aria-expanded": menu, title: t("memory.options"),
            "aria-label": t("memory.options"), onClick: () => menu ? dismiss() : setMenu(true) }, icon("options")),
          menu ? h("div", { className: "xm-menu" },
            control(autoMemory ? "memory.pause" : "memory.resume", () => change({ action: "autoMemory", value: !autoMemory }), false, ""),
            !draft && !fullList ? control("memory.add", add, false, "") : null,
            recent ? control(clearAt === recent.updatedAt ? "memory.confirm" : "memory.clear",
              () => clearAt === recent.updatedAt ? change({ action: "clearRecent", updatedAt: clearAt }) : setClearAt(recent.updatedAt),
              false, "wl-danger") : null) : null)),
      recent ? h(React.Fragment, null,
        h("small", { className: "xm-date", title: t("memory." + recent.source) }, t("feed.updated") + " " + stamp(recent.updatedAt)),
        h("p", { className: "xm-text" }, truncated && !full ? preview + "…" : text),
        truncated ? control(full ? "memory.collapse" : "memory.expand", () => setExpanded(full ? null : recent.updatedAt)) : null) :
        activity ? null : h("p", { className: "xm-empty" }, t(autoMemory ? "memory.empty" : "memory.off")),
      activity ? h("small", { role: "status", className: "xm-date" }, t(activity)) : null,
      h("div", { className: "xm-footer" },
        h("button", { type: "button", className: "xm-toggle", "aria-expanded": open, onClick: () => setLongOpen(!open) },
          icon("book"), t("memory.long"), items.length ? h("small", null, items.length) : null, icon("arrow")),
        !draft && !fullList ? h("button", { type: "button", className: "xm-square", title: t("memory.add"),
          "aria-label": t("memory.add"), onClick: add }, icon("add")) : null),
      open ? editor || h("div", { className: "xm-list" },
        fullList || (!items.length && !legacy.length) ? h("p", { className: "xm-empty" }, t(fullList ? "memory.full" : "memory.emptyLong")) : null,
        items.map(entry),
        legacy.length ? h("details", { className: "xm-legacy" },
          h("summary", null, t("memory.legacy") + " · " + legacy.length),
          h("p", { className: "xm-empty" }, t("memory.review")), legacy.map(entry)) : null) : null,
      failed ? h("small", { role: "alert", className: "wl-danger" }, t("feed.conflict")) : null);
  };
}

module.exports = { createMemory };
