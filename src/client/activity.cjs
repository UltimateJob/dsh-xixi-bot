"use strict";

const paths = {
  projects: "M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z M8 12h8m-8 4h5",
  add: "M5 12h14M12 5v14",
  progress: "m3 6 2 2 4-4m3 2h9M3 12l2 2 4-4m3 2h9M3 19h5m4 0h9",
  pending: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0",
  arrow: "m6 9 6 6 6-6",
  jobs: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM7 9l3 3-3 3m6 0h4",
  results: "M9 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3M9 3h6v4H9zM8.5 14l2.5 2.5 5-5",
  agents: "M5 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Zm7 0V3H9m0 9v3m6-3v3",
  skills: "M10 3h4v6h6v6h-6v6h-4v-6H4V9h6z",
  outputs: "M5 3h9l5 5v13H5zM14 3v5h5M9 12h6m-6 4h4",
  deliveries: "M3 14v5h18v-5M12 3v11m-4-4 4 4 4-4",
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

  function elapsed(seconds) {
    return [Math.floor(seconds / 3600) || null, Math.floor(seconds / 60) % 60, seconds % 60]
      .filter(n => n !== null).map(n => String(n).padStart(2, "0")).join(":");
  }

  function recentWork(trace, t) {
    const rows = trace?.recent;
    if (!rows?.length) return null;
    const label = row => t("step.log." + row.kind) + (row.failed ? " · " + t("step.log.failed") : "");
    const time = row => h("time", { title: stamp(row.at) }, new Date(row.at).toTimeString().slice(0, 8));
    return h("details", { className: "xx-recent" },
      h("summary", { title: t("step.log") }, glyph("arrow", 12),
        h("span", null, t("step.latest") + " · " + label(rows[0])), time(rows[0])),
      rows.slice(1).map((row, index) => h("div", { key: index }, h("span", null, label(row)), time(row))),
      h("small", null, t("step.log")));
  }

  function Progress({ progress, t, onQuickAction, state }) {
    const [outcome, setOutcome] = useState(null);
    const key = state.data.resumeKey;
    const sent = outcome?.ok && outcome.at === progress.at;
    async function resume() {
      if (!key || sent || state.busy) return;
      const ok = await state.request({ action: "resumeChecklist", key });
      setOutcome({ ok, at: progress.at });
    }
    const { total, completed, items, offset, collaborating, at } = progress;
    const running = Boolean(progress.running || collaborating || progress.trace?.active);
    const done = completed === total;
    const [expanded, setExpanded] = useState(null);
    const [all, setAll] = useState(false);
    const open = expanded ?? (!done || running);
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
      recentWork(progress.trace, t),
      progress.trace?.quietMinutes ? h("small", { className: "xx-quiet" },
        state.data.requests?.length ? t("step.approvals") : t("step.quiet").replace("{n}", String(progress.trace.quietMinutes))) : null,
      h("div", { className: "xx-step-foot" },
        h("small", { title: stamp(at), role: "status" }, progress.trace?.commandPending ? t("step.commandPending")
          : collaborating ? t("step.collaborating") : running ? t("step.running")
          : sent ? t("step.queued") : outcome && outcome.at === at && !outcome.ok ? t("step.check") : stamp(at)),
        Number.isFinite(progress.trace?.elapsed) ? h("small", null, t("step.elapsed") + " " + elapsed(progress.trace.elapsed)) : null,
        !done && !running && !sent && !state.data.sessionBusy ? h("div", { className: "xx-step-actions" },
          onQuickAction ? h("button", { type: "button", className: "wl-link",
            onClick: () => onQuickAction(t("step.prompt")) }, t(key ? "step.edit" : "step.resume")) : null,
          key ? h("button", { type: "button", className: "xx-resume", onClick: resume,
            disabled: state.busy, title: t("step.directHint") }, t("step.direct")) : null) : null));
    return group(t, "progress", completed + " / " + total, open, () => setExpanded(!open), body);
  }

  function Row({ item, kind, t, onCopy, canCopy, onOpen, canReveal }) {
    const [copied, setCopied] = useState(false);
    const [revealing, setRevealing] = useState(null);
    async function reveal() {
      if (revealing === "busy") return;
      setRevealing("busy");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const { sessionId, seq, index } = item.delivery;
        const query = new URLSearchParams({ sessionId, seq, index, action: "reveal" });
        const result = await window.fetch("/api/present.open?" + query, {
          method: "POST", credentials: "same-origin", redirect: "error", signal: controller.signal,
        });
        setRevealing(result.status === 204 ? null : "failed");
      } catch { setRevealing("failed"); }
      finally { clearTimeout(timeout); }
    }
    const agent = kind === "agents";
    const file = kind === "outputs" || kind === "sources" || kind === "deliveries";
    const picture = file && /\.(png|jpe?g|webp|gif|svg|avif)$/i.test(item.label);
    const name = agent ? item.name || t("feed.child") : null;
    const label = file ? item.label.split(/[\\/]/).pop() : kind === "web" ? item.label.replace(/^https?:\/\//, "") : item.label;
    const color = agent ? [...name].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % 5 : null;
    const status = item.status && t("feed." + item.status);
    const text = kind === "jobs" ? item.id : item.label || name;
    const delivered = kind === "deliveries";
    const detail = [!delivered && item.tool, file || kind === "web" ? item.label : null, kind === "jobs" && item.id].filter(Boolean).join(" · ");
    return h("details", { className: "wl-row", onToggle: () => setCopied(false) },
      h("summary", { title: [name, item.label, status].filter(Boolean).join(" · ") },
        h("span", { className: "wl-icon", "data-tone": color, "data-picture": picture || undefined },
          agent ? null : glyph(picture ? "picture" : delivered ? "outputs" : kind, 15)),
        h("span", { className: "wl-label" }, name ? h("strong", null, name) : null,
          name && label ? " · " : null, label),
        status ? h("span", { className: "wl-status", "data-status": item.status, role: "img", "aria-label": status, title: status },
          glyph(item.status === "stopping" ? "killed" : item.status, 14)) : null,
        glyph("arrow", 13)),
      h("div", { className: "wl-info" },
        detail ? h("span", null, detail) : null,
        h("small", null, [status, stamp(item.at)].filter(Boolean).join(" · ")),
        revealing === "failed" ? h("small", { role: "alert" }, t("feed.revealFailed")) : null,
        h("div", { className: "wl-head" },
          delivered && canReveal && item.delivery ? h("button", { type: "button", className: "wl-link",
            disabled: revealing === "busy", onClick: reveal }, t("feed.reveal")) : null,
          agent && !item.external && onOpen ? h("button", { type: "button", className: "wl-link", onClick: () => onOpen(item.id) }, t("panel.open")) : null,
          canCopy && text ? h("button", { type: "button", className: "wl-link", "aria-live": "polite",
            onClick: async () => setCopied(await onCopy(text)) },
            t(copied ? "detail.results.copied" : kind === "jobs" ? "feed.copyJob" : file ? "feed.copyPath" : "detail.results.copy")) : null)));
  }

  function Group({ kind, items, onQuickAction, folded, ...props }) {
    const { t } = props;
    const [expanded, setOpen] = useState(null);
    const open = expanded ?? (!folded && ["agents", "jobs", "outputs", "deliveries"].includes(kind));
    const [all, setAll] = useState(false);
    const [query, setQuery] = useState("");
    if (!items?.length) {
      if (!["agents", "jobs"].includes(kind)) return null;
      return activityAction(kind, t("feed." + kind), t("feed.start." + kind),
        () => onQuickAction(t("feed.prompt." + kind)));
    }
    const deliveries = kind === "deliveries";
    const needle = query.trim().normalize("NFKC").toLowerCase();
    const rows = needle ? items.filter(row => row.label.normalize("NFKC").toLowerCase().includes(needle)) : items;
    const body = h(React.Fragment, null,
      deliveries && (items.length > 4 || query) ? h("input", { type: "search", className: "xx-find-file", value: query,
        placeholder: t("feed.find"), "aria-label": t("feed.find"), autoComplete: "off", spellCheck: false,
        onChange: e => { setQuery(e.target.value); setAll(false); } }) : null,
      rows.length ? null : h("p", { className: "dpb-char__note", role: "status" }, t("feed.noFiles")),
      (all ? rows : rows.slice(0, 4)).map((item, i) => h(React.Fragment, { key: item.id || item.label },
        deliveries && item.at && rows[i-1]?.at !== item.at
          ? h("small", { className: "xx-batch" }, stamp(item.at)) : null,
        h(Row, { ...props, kind, item }))),
      rows.length > 4 ? h("button", { type: "button", className: "wl-link", onClick: () => setAll(!all) },
        all ? t("feed.less") : t("feed.more").replace("{n}", String(rows.length - 4))) : null);
    return group(t, kind, items.length, open, () => setOpen(!open), body);
  }

  function Project({ item, state, t, onQuickAction }) {
    const [confirm, setConfirm] = useState(null);
    const [failed, setFailed] = useState(false);
    const latest = item.history[0];
    const incomplete = latest.progress && latest.progress.completed < latest.progress.total;
    const status = item.active ? "active" : latest.state === "recorded" && incomplete ? "paused" : latest.state;
    const reference = item.ref.slice(0, 8);
    const counts = entry => entry.progress ? entry.progress.completed + "/" + entry.progress.total : "";
    const actions = item.active ? [] : ["review", ...(incomplete || latest.state === "interrupted" ? ["continue"] : [])];
    async function forget() {
      const ok = await state.request({ action: "forgetProject", ref: item.ref, revision: confirm });
      setConfirm(null);
      setFailed(!ok);
    }
    return h("details", { className: "xx-project", onToggle: event => {
      if (!event.currentTarget.open) { setConfirm(null); setFailed(false); }
    } },
      h("summary", null, glyph("arrow", 13), h("strong", { title: item.title }, item.title),
        h("small", null, counts(latest)), h("span", { "data-phase": status }, t("project." + status))),
      h("div", { className: "xx-history" },
        item.history.map((entry, i) => h("div", { key: entry.turn },
          h("time", null, stamp(entry.at)),
          h("span", null, [i ? t("project." + entry.state) : "", i ? counts(entry) : "", ...entry.files].filter(Boolean).join(" · ")))),
        h("small", null, t("project.number") + " " + reference),
        failed ? h("small", { role: "alert" }, t("project.changed")) : null,
        confirm === item.revision ? h(React.Fragment, null,
          h("small", null, t("project.confirm")),
          h("div", { className: "xx-project-actions" },
            h("button", { type: "button", className: "wl-link", onClick: () => setConfirm(null) }, t("project.cancel")),
            h("button", { type: "button", className: "wl-link", onClick: forget, disabled: state.busy }, t("project.remove"))))
          : h("div", { className: "xx-project-actions" },
            onQuickAction && actions.map(action => h("button", { key: action, type: "button", className: "wl-link",
              title: t("project.draft"), "aria-label": t("project." + action) + " · " + item.title,
              onClick: () => onQuickAction(t("project.prompt." + action).replace("{ref}", reference)) },
              t("project." + action))),
            !item.active ? h("button", { type: "button", className: "wl-link xx-remove",
              onClick: () => setConfirm(item.revision) }, t("project.remove")) : null)));
  }

  function Projects({ state, t, onQuickAction }) {
    const [open, setOpen] = useState(true);
    const [query, setQuery] = useState("");
    const [all, setAll] = useState(false);
    const projects = state.data.projects;
    const normalize = text => text.normalize("NFKC").toLowerCase().trim();
    const matches = projects.filter(item => normalize(item.title).includes(normalize(query)));
    return group(t, "projects", projects.length, open, () => setOpen(!open), h(React.Fragment, null,
      projects.length > 4 || query ? h("input", { type: "search", className: "xx-find-file", value: query,
        placeholder: t("project.find"), "aria-label": t("project.find"), autoComplete: "off",
        onChange: event => { setQuery(event.target.value); setAll(false); } }) : null,
      !matches.length ? h("p", { className: "dpb-char__note", role: "status" }, t("project.empty")) : null,
      (all ? matches : matches.slice(0, 3)).map(item => h(Project, { key: item.ref, item, t, state, onQuickAction })),
      matches.length > 3 ? h("button", { type: "button", className: "wl-link", onClick: () => setAll(!all) },
        all ? t("feed.less") : t("feed.more").replace("{n}", String(matches.length - 3))) : null));
  }

  function Activity({ state, t, ...props }) {
    if (!state.data) return null;
    const data = state.data.activity;
    const projects = state.data.projects?.length ? h(Projects, { key: "projects", t, state, onQuickAction: props.onQuickAction }) : null;
    if (!data) return h(React.Fragment, null, projects, h("p", { className: "dpb-char__note" }, t("feed.unavailable")));
    const primary = ["agents", "jobs"];
    const deliveries = data.outputs?.filter(row => row.tool === "present") || [];
    const outputs = data.outputs?.filter(row => row.tool !== "present") || [];
    const kinds = [...(deliveries.length ? ["deliveries"] : []), ...primary.filter(kind => data[kind]?.length), "outputs", "skills", "web", "sources",
      ...primary.filter(kind => !data[kind]?.length)];
    const groups = kinds.map(kind =>
      h(Group, { key: kind, kind, t, items: kind === "outputs" ? outputs : kind === "deliveries" ? deliveries : data[kind],
        folded: kind === "outputs" && deliveries.length > 0, canReveal: state.data.canReveal, ...props }));
    if (projects) groups.unshift(projects);
    if (data.progress?.items?.length) groups.unshift(h(Progress, { key: "progress", t, state, progress: data.progress, onQuickAction: props.onQuickAction }));
    return groups;
  }

  return { Memory, Activity, activityAction };
}

module.exports = { createActivity };
