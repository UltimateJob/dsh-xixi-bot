"use strict";

const paths = {
  memory: "M3 21 17 7M6 18v-6l8-8a4.25 4.25 0 0 1 6 6l-8 8H6Zm5-5h5",
  add: "M5 12h14M12 5v14",
  arrow: "m6 9 6 6 6-6",
  jobs: "M3 5h18v14H3zM7 9l3 3-3 3m6 0h4",
  agents: "M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm7 0V3H9m0 9v3m6-3v3",
  skills: "M10 3h4v6h6v6h-6v6h-4v-6H4V9h6z",
  outputs: "M5 3h9l5 5v13H5zM14 3v5h5M9 12h6m-6 4h4",
  sources: "M3 5h7l2 3h9v12H3z",
  web: "M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM2 12h20M12 2c-6 6-6 14 0 20 6-6 6-14 0-20Z",
  picture: "M3 4h18v16H3zM3 17l5-5 4 4 3-3 6 6M15 9h1",
  completed: "M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0Zm-14 0 3 3 5-6",
  idle: "M21 14A9.5 9.5 0 0 1 10 3a9.5 9.5 0 1 0 11 11Z",
  running: "M12 2a10 10 0 1 1-10 10",
  failed: "M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM12 7v6m0 3v.5",
  killed: "M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM9 9h6v6H9z",
  unknown: "M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM12 7v5l3 2",
};

function stamp(time) {
  if (!Number.isFinite(time)) return "";
  const date = new Date(time);
  const two = n => String(n).padStart(2, "0");
  return date.getFullYear() + "-" + two(date.getMonth() + 1) + "-" + two(date.getDate()) + " " + two(date.getHours()) + ":" + two(date.getMinutes());
}

function createActivity(React) {
  const { createElement: h, useState } = React;

  function glyph(key, size = 16) {
    return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none",
      stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
      h("path", { d: paths[key] || paths.unknown }));
  }

  function group(t, kind, count, open, toggle, body, extra) {
    return h("section", { className: "wl-group", "data-activity": kind },
      h("div", { className: "wl-head" },
        h("h3", null, h("button", { type: "button", "aria-expanded": open, onClick: toggle },
          kind === "memory" ? glyph(kind, 17) : null, t("feed." + kind),
          count ? h("small", null, count) : null, glyph("arrow", 13))),
        extra),
      open ? body : null);
  }

  function Memory({ t, state }) {
    const [open, setOpen] = useState(true);
    const [all, setAll] = useState(false);
    const [draft, setDraft] = useState(null);
    const [removing, setRemoving] = useState(false);
    const [failed, setFailed] = useState(false);
    if (!state.data) return null;
    const items = state.data.memories || [];
    function edit(note) {
      setDraft(note);
      setOpen(true);
      setFailed(false);
      setRemoving(false);
    }
    async function submit(action) {
      if (await state.request({ ...draft, action })) edit(null);
      else setFailed(true);
    }
    const add = () => edit({ text: "" });
    const control = (label, onClick, disabled, className = "wl-link") =>
      h("button", { type: "button", className, onClick, disabled: state.busy || disabled }, t(label));
    const body = draft ? h("div", { className: "dpb-personal wl-editor" },
      h("textarea", { autoFocus: true, rows: 4, value: draft.text, maxLength: 600, disabled: state.busy,
        "aria-label": t("feed.memory"), placeholder: t("feed.example"),
        onChange: e => { setDraft({ ...draft, text: e.target.value }); setRemoving(false); },
        onKeyDown: e => {
          if (e.nativeEvent?.isComposing) return;
          if (e.key === "Escape") edit(null);
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && draft.text.trim()) { e.preventDefault(); submit("remember"); }
        } }),
      h("small", { role: failed ? "alert" : undefined }, t(failed ? "feed.conflict" : "feed.privacy")),
      h("div", { className: "wl-head" },
        draft.id ? control(removing ? "plan.confirmRemove" : "plan.remove", () => removing ? submit("forget") : setRemoving(true), false, "wl-link wl-danger") : null,
        h("span", { style: { flex: 1 } }),
        control("connectors.form.cancel", () => edit(null)),
        control("feed.save", () => submit("remember"), !draft.text.trim(), "dpb-personal__primary"))) :
      h(React.Fragment, null,
        items.length ? (all ? items : items.slice(0, 1)).map(note =>
          h("button", { type: "button", key: note.id, className: "wl-note", onClick: () => edit(note), title: t("feed.edit") },
            h("small", null, t("feed.updated") + " " + stamp(note.updatedAt)),
            h("span", null, note.text))) :
          h("button", { type: "button", className: "wl-hint", onClick: add }, t("feed.hint")),
        items.length > 1 ? control(all ? "feed.less" : "feed.older", () => setAll(!all)) : null);
    return group(t, "memory", items.length, open, () => setOpen(!open), body,
      draft || items.length >= 50 ? null : h("button", { type: "button", className: "wl-add", onClick: add,
        title: t("feed.add"), "aria-label": t("feed.add") }, glyph("add")));
  }

  function Row({ item, kind, t, onCopy, canCopy, onOpen }) {
    const [copied, setCopied] = useState(false);
    const agent = kind === "agents";
    const file = kind === "outputs" || kind === "sources";
    const picture = file && /\.(png|jpe?g|webp|gif|svg|avif)$/i.test(item.label);
    const name = agent ? item.name || t("feed.child") : null;
    const label = file ? item.label.split(/[\\/]/).pop() : kind === "web" ? item.label.split("//")[1] : item.label;
    const color = agent ? [...name].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 5 : null;
    const status = item.status && t("feed." + item.status);
    const text = kind === "jobs" ? item.id : item.label || name;
    return h("details", { className: "wl-row", onToggle: () => setCopied(false) },
      h("summary", { title: [name, item.label, status].filter(Boolean).join(" · ") },
        h("span", { className: "wl-icon", "data-tone": color, "data-picture": picture || undefined },
          agent ? null : glyph(picture ? "picture" : kind, 15)),
        h("span", { className: "wl-label" }, name ? h("strong", null, name) : null,
          name && label ? " · " : null, label),
        status ? h("span", { className: "wl-status", "data-status": item.status, role: "img", "aria-label": status, title: status },
          glyph(item.status === "stopping" ? "killed" : item.status, 14)) : null),
      h("div", { className: "wl-info" },
        h("span", null, [item.tool, item.label, kind === "jobs" && item.id].filter(Boolean).join(" · ")),
        h("small", null, [status, stamp(item.at)].filter(Boolean).join(" · ")),
        h("div", { className: "wl-head" },
          agent && !item.external && onOpen ? h("button", { type: "button", className: "wl-link", onClick: () => onOpen(item.id) }, t("panel.open")) : null,
          canCopy && text ? h("button", { type: "button", className: "wl-link", "aria-live": "polite",
            onClick: async () => setCopied(await onCopy(text)) },
            t(copied ? "detail.results.copied" : kind === "jobs" ? "feed.copyJob" : "detail.results.copy")) : null)));
  }

  function Group({ kind, items, onQuickAction, ...props }) {
    const { t } = props;
    const [open, setOpen] = useState(true);
    const [all, setAll] = useState(false);
    if (!items?.length && !["agents", "jobs"].includes(kind)) return null;
    const body = items?.length ? h(React.Fragment, null,
      (all ? items : items.slice(0, 4)).map(item => h(Row, { ...props, key: item.id || item.label, kind, item })),
      items.length > 4 ? h("button", { type: "button", className: "wl-link", onClick: () => setAll(!all) },
        all ? t("feed.less") : t("feed.more").replace("{n}", String(items.length - 4))) : null) :
      h("button", { type: "button", className: "wl-row wl-blank", onClick: () => onQuickAction(t("feed.prompt." + kind)) },
        h("span", { className: "wl-icon" }, glyph(kind, 15)), t("feed.start." + kind), glyph("add", 14));
    return group(t, kind, items?.length, open, () => setOpen(!open), body);
  }

  function Activity({ state, t, ...props }) {
    if (!state.data) return null;
    const data = state.data.activity;
    if (!data) return h("p", { className: "dpb-char__note" }, t("feed.unavailable"));
    return ["agents", "jobs", "skills", "outputs", "web", "sources"].map(kind =>
      h(Group, { key: kind, kind, t, items: data[kind], ...props }));
  }

  return { Memory, Activity };
}

module.exports = { createActivity };
