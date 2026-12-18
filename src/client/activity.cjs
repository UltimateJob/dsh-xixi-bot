"use strict";

const paths = {
  add: "M5 12h14M12 5v14",
  progress: "m3 6 2 2 4-4m3 2h9M3 12l2 2 4-4m3 2h9M3 19h5m4 0h9",
  pending: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0",
  arrow: "m6 9 6 6 6-6",
  jobs: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM7 9l3 3-3 3m6 0h4",
  results: "M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8.5 14l2.5 2.5 5-5",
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

  function mark(kind) {
    return h("span", { className: "xx-feed-mark" }, glyph(kind, 19));
  }

  function activityAction(kind, title, description, onClick, attributes) {
    return h("section", { className: "wl-group", "data-activity": kind },
      h("button", { type: "button", className: "xx-feed-action", onClick, ...attributes },
        mark(kind),
        h("span", null, h("strong", null, title), h("small", null, description)),
        glyph("add", 18)));
  }

  function group(t, kind, count, open, toggle, body) {
    return h("section", { className: "wl-group", "data-activity": kind },
      h("div", { className: "wl-head" },
        h("h4", null, h("button", { type: "button", "aria-expanded": open, onClick: toggle },
          mark(kind), t("feed." + kind), h("small", null, count), glyph("arrow", 16)))),
      open ? body : null);
  }

  const Memory = require("./memory.cjs").createMemory(React, stamp);

  function Progress({ progress, t, onQuickAction }) {
    const { total, completed, items, offset, collaborating, at } = progress;
    const running = progress.running || collaborating;
    const done = completed === total;
    const [expanded, setExpanded] = useState(null);
    const [all, setAll] = useState(false);
    const open = expanded ?? !done;
    const active = items.findIndex(item => item.status === "in_progress");
    const focus = active >= 0 ? active : items.findIndex(item => item.status === "pending");
    const start = all ? 0 : Math.max(0, Math.min(focus - 1, items.length - 4));
    const visible = all ? items : items.slice(start, start + 4);
    const step = item => item.status === "completed" ? "completed"
      : item.status === "in_progress" ? running ? "running" : "paused" : "pending";
    const body = h("div", { className: "xx-steps" },
      h("div", { className: "xx-track", role: "progressbar", "aria-label": t("feed.progress"),
        "aria-valuenow": completed, "aria-valuemin": 0, "aria-valuemax": total },
        h("span", { style: { width: (100 * completed / total) + "%" } })),
      h("ol", { start: offset + start + 1 }, visible.map((item, index) => {
        const status = step(item);
        return h("li", { key: index, "data-step": status },
          h("span", { role: "img", "aria-label": t("step." + status), title: t("step." + status) },
            glyph(status === "paused" ? "idle" : status, 15)),
          item.text || t("step.hidden"));
      })),
      items.length > 4 ? h("button", { type: "button", className: "wl-link", "aria-expanded": all, onClick: () => setAll(!all) },
        all ? t("feed.less") : t("feed.more").replace("{n}", String(items.length - 4))) : null,
      items.length < total ? h("small", null, t("step.range").replace("{from}", String(offset + start + 1)).replace("{to}", String(offset + start + visible.length))) : null,
      h("div", { className: "xx-step-foot" },
        h("small", { title: stamp(at) }, collaborating ? t("step.collaborating") : running ? t("step.running") : stamp(at)),
        !done && !running && onQuickAction ? h("button", { type: "button", className: "wl-link",
          onClick: () => onQuickAction(t("step.prompt")) }, t("step.resume")) : null));
    return group(t, "progress", completed + " / " + total, open, () => setExpanded(!open), body);
  }

  function Row({ item, kind, t, onCopy, canCopy, onOpen }) {
    const [copied, setCopied] = useState(false);
    const agent = kind === "agents";
    const file = kind === "outputs" || kind === "sources";
    const picture = file && /\.(png|jpe?g|webp|gif|svg|avif)$/i.test(item.label);
    const name = agent ? item.name || t("feed.child") : null;
    const label = file ? item.label.split(/[\\/]/).pop() : kind === "web" ? item.label.replace(/^https?:\/\//, "") : item.label;
    const color = agent ? [...name].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 5 : null;
    const status = item.status && t("feed." + item.status);
    const text = kind === "jobs" ? item.id : item.label || name;
    const delivered = kind === "outputs" && item.tool === "present";
    const detail = [!delivered && item.tool, file || kind === "web" ? item.label : null, kind === "jobs" && item.id].filter(Boolean).join(" · ");
    return h("details", { className: "wl-row", onToggle: () => setCopied(false) },
      h("summary", { title: [name, item.label, status].filter(Boolean).join(" · ") },
        h("span", { className: "wl-icon", "data-tone": color, "data-picture": picture || undefined },
          agent ? null : glyph(picture ? "picture" : kind, 15)),
        h("span", { className: "wl-label" }, name ? h("strong", null, name) : null,
          name && label ? " · " : null, label),
        delivered ? h("small", { className: "xx-delivered" }, t("feed.delivered")) : null,
        status ? h("span", { className: "wl-status", "data-status": item.status, role: "img", "aria-label": status, title: status },
          glyph(item.status === "stopping" ? "killed" : item.status, 14)) : null,
        glyph("arrow", 13)),
      h("div", { className: "wl-info" },
        detail ? h("span", null, detail) : null,
        h("small", null, [status, stamp(item.at)].filter(Boolean).join(" · ")),
        h("div", { className: "wl-head" },
          agent && !item.external && onOpen ? h("button", { type: "button", className: "wl-link", onClick: () => onOpen(item.id) }, t("panel.open")) : null,
          canCopy && text ? h("button", { type: "button", className: "wl-link", "aria-live": "polite",
            onClick: async () => setCopied(await onCopy(text)) },
            t(copied ? "detail.results.copied" : kind === "jobs" ? "feed.copyJob" : "detail.results.copy")) : null)));
  }

  function Group({ kind, items, onQuickAction, ...props }) {
    const { t } = props;
    const [open, setOpen] = useState(["agents", "jobs", "outputs"].includes(kind));
    const [all, setAll] = useState(false);
    if (!items?.length) {
      if (!["agents", "jobs"].includes(kind)) return null;
      return activityAction(kind, t("feed." + kind), t("feed.start." + kind),
        () => onQuickAction(t("feed.prompt." + kind)));
    }
    const body = h(React.Fragment, null,
      (all ? items : items.slice(0, 4)).map(item => h(Row, { ...props, key: item.id || item.label, kind, item })),
      items.length > 4 ? h("button", { type: "button", className: "wl-link", onClick: () => setAll(!all) },
        all ? t("feed.less") : t("feed.more").replace("{n}", String(items.length - 4))) : null);
    return group(t, kind, items.length, open, () => setOpen(!open), body);
  }

  function Activity({ state, t, ...props }) {
    if (!state.data) return null;
    const data = state.data.activity;
    if (!data) return h("p", { className: "dpb-char__note" }, t("feed.unavailable"));
    const primary = ["agents", "jobs"];
    const kinds = [...primary.filter(kind => data[kind]?.length), "outputs", "skills", "web", "sources",
      ...primary.filter(kind => !data[kind]?.length)];
    const groups = kinds.map(kind =>
      h(Group, { key: kind, kind, t, items: data[kind], ...props }));
    if (data.progress?.items?.length) groups.unshift(h(Progress, { key: "progress", t, progress: data.progress, onQuickAction: props.onQuickAction }));
    return groups;
  }

  return { Memory, Activity, activityAction };
}

module.exports = { createActivity };
