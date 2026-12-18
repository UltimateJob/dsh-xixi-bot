"use strict";

const { submissionId } = require("./constants.cjs");

const dayMs = 86400000;
const minuteMs = 60000;
const isoMinute = ms => new Date(ms).toISOString().slice(0, 16);

// The scheduler advances dates on the DSH host. Keep every date in the
// editor, shortcuts and agenda in that same zone, even from a remote tab.
function createClock(zone) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
  function wall(ms) {
    const parts = Object.fromEntries(format.formatToParts(ms).map(part => [part.type, part.value]));
    return parts.year + "-" + parts.month + "-" + parts.day + "T" + parts.hour + ":" + parts.minute;
  }
  function at(day, time, now) {
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || !/^\d\d:\d\d$/.test(time)) return { error: "invalid" };
    const value = day + "T" + time;
    const stamp = Date.parse(value + "Z");
    if (!Number.isFinite(stamp) || isoMinute(stamp) !== value) return { error: "invalid" };
    // Around an offset change a local minute can map to zero or two instants.
    // Reject both cases instead of silently moving or duplicating a reminder.
    const offsets = new Set([stamp - dayMs, stamp + dayMs].map(ms => Date.parse(wall(ms) + "Z") - ms));
    const options = [...offsets].map(offset => stamp - offset).filter(ms => wall(ms) === value);
    if (options.length !== 1) return { error: "dst" };
    const due = options[0];
    if (due <= now) return { error: "future" };
    if (due > now + 366 * dayMs) return { error: "limit" };
    return { due };
  }
  function dates(now) {
    const today = wall(now).slice(0, 10);
    const midnight = Date.parse(today + "T00:00Z");
    const day = offset => isoMinute(midnight + offset * dayMs).slice(0, 10);
    const nextQuarter = wall(Math.ceil((now + 5 * minuteMs) / (15 * minuteMs)) * 15 * minuteMs);
    const [startDay, startTime] = nextQuarter.split("T");
    return {
      today, tomorrow: day(1), week: day(7),
      max: wall(now + 366 * dayMs).slice(0, 10),
      startDay, startTime: startDay === today ? startTime : "09:00",
    };
  }
  return { wall, at, dates };
}

const style = `
.xp-plans {
  container: xixi-plans / inline-size; min-width: 0; color: var(--xx-ink);
  font-size: 13px; line-height: 1.5; font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
}
.xp-plans :where(button) {
  border: 0; appearance: none; font: inherit; cursor: pointer; padding: 0 7px;
  color: var(--xx-muted); background: none; border-radius: 7px;
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-height: 28px;
}
.xp-plans :where(button:hover:not(:disabled)) { background: var(--xx-surface); color: var(--xx-ink); }
.xp-plans button:disabled { opacity: .5; cursor: not-allowed; }
.xp-plans :is(button, input, textarea):focus-visible { outline: 2px solid var(--xx-blue); outline-offset: 2px; }
.xp-plans :where(h3, h4, p, ol) { margin: 0; padding: 0; }
.xp-plans h3 { font: inherit; font-weight: 600; }
.xp-plans svg { flex: none; }
.xp-plans .xp-header, .xp-plans .xp-zone, .xp-plans .xp-actions, .xp-plans .xp-meta {
  display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
}
.xp-plans .xp-header { justify-content: space-between; gap: 8px; }
.xp-plans .xp-zone { color: var(--xx-muted); font-size: 12px; gap: 5px; min-width: 0; }
.xp-plans .xp-new { color: var(--xx-blue); font-weight: 550; padding: 4px 9px; background: var(--xx-wash); }
.xp-plans .xp-new:hover { background: color-mix(in srgb, var(--xx-blue) 11%, var(--xx-paper)); }
.xp-plans .xp-empty { text-align: center; padding: 38px 12px 30px; }
.xp-empty > svg { color: var(--xx-blue); display: block; margin: auto auto 14px; }
.xp-plans .xp-empty h3 { font-size: 14px; }
.xp-empty p { margin: 6px auto 0; max-width: 19em; color: var(--xx-muted); font-size: 12.5px; line-height: 1.65; text-wrap: balance; }
.xp-plans .xp-editor {
  border-radius: 13px; border: 1px solid var(--xx-edge); background: var(--xx-paper); padding: 13px;
  display: grid; gap: 13px; grid-template-columns: minmax(0, 1fr);
}
.xp-editor label, .xp-editor .xp-field { display: grid; gap: 6px; min-width: 0; font-weight: 500; }
.xp-editor input, .xp-editor textarea {
  box-sizing: border-box; width: 100%; min-width: 0; max-width: 100%; padding: 7px;
  color: var(--xx-ink); font: inherit; font-weight: 400;
  border: 1px solid var(--dsw-alias-border-l2, var(--xx-line)); border-radius: 8px; background: var(--xx-paper);
}
.xp-editor input { font-size: 12px; min-height: 34px; padding: 5px 4px; }
.xp-editor textarea { line-height: 1.55; resize: vertical; min-height: 64px; padding: 8px 10px; }
.xp-editor textarea::placeholder { color: var(--xx-muted); opacity: .92; }
.xp-editor .xp-datetime { display: grid; align-items: end; gap: 7px; grid-template-columns: minmax(0, 1.28fr) minmax(0, 1fr); }
.xp-editor .xp-choices { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 3px; }
.xp-choices button { padding: 4px 2px; line-height: 1.35; font-size: 12px; }
.xp-shortcuts button { border: 1px solid var(--xx-line); }
.xp-shortcuts button[aria-pressed=true] { background: var(--xx-wash); color: var(--xx-blue); border-color: color-mix(in srgb, var(--xx-blue) 40%, var(--xx-line)); }
.xp-repeat { background: var(--xx-surface); padding: 3px; border-radius: 9px; }
.xp-repeat button[aria-pressed=true] { background: var(--xx-paper); color: var(--xx-ink); box-shadow: 0 1px 3px var(--xx-line); }
.xp-plans .xp-actions { justify-content: end; }
.xp-plans .xp-actions button { min-height: 32px; padding-inline: 13px; }
.xp-plans .xp-submit { color: white; background: var(--xx-blue); font-weight: 550; }
.xp-plans .xp-submit:hover:not(:disabled) { filter: brightness(.96); }
.xp-plans .xp-note { color: var(--xx-muted); font-size: 12px; }
.xp-plans .xp-warning, .xp-plans .xp-delete:hover, .xp-plans .xp-confirm { color: var(--dsw-alias-state-error-primary); }
.xp-plans .xp-warning { font-size: 12px; }
.xp-plans .xp-group { margin-top: 20px; }
.xp-plans .xp-group h3 { color: var(--xx-muted); font-size: 12px; font-weight: 500; }
.xp-group ol { list-style: none; }
.xp-group li { padding-block: 13px 10px; display: grid; grid-template-columns: 62px minmax(0, 1fr); gap: 12px; }
.xp-group li + li { border-top: 1px solid var(--xx-line); }
.xp-group time { display: flex; flex-direction: column; text-align: end; font-size: 11.5px; color: var(--xx-muted); }
.xp-group time b { font-size: 15px; line-height: 20px; font-weight: 550; color: var(--xx-ink); }
.xp-group[data-group=upcoming] time b { color: var(--xx-blue); }
.xp-group .xp-task { padding-inline-start: 12px; border-inline-start: 2px solid var(--xx-line); }
.xp-group[data-group=upcoming] .xp-task { border-color: color-mix(in srgb, var(--xx-blue) 33%, var(--xx-line)); }
.xp-task p { white-space: pre-wrap; font-weight: 500; line-height: 1.58; }
.xp-plans .xp-meta { margin-top: 3px; color: var(--xx-muted); font-size: 12px; gap: 2px; }
.xp-meta > span { margin-inline-end: auto; display: inline-flex; align-items: center; gap: 4px; }
.xp-meta .xp-delete, .xp-meta .xp-edit { width: 28px; padding: 0; }
.xp-plans .xp-receipts { margin-top: 5px; color: var(--xx-muted); font-size: 12px; }
.xp-receipts summary { cursor: pointer; width: fit-content; }
.xp-receipts summary:hover { color: var(--xx-blue); }
.xp-receipts .xp-log { margin: 6px 0; display: grid; gap: 5px; }
.xp-receipts .xp-run { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 3px 8px; }
.xp-receipts small { font-size: 11.5px; font-weight: 400; }
.xp-task .xp-result, .xp-receipts .xp-run { font-variant-numeric: tabular-nums; }
.xp-task .xp-result { font-size: 12px; margin-top: 5px; color: var(--xx-muted); }
@container xixi-plans (max-width: 279px) {
  .xp-plans .xp-editor { padding: 10px; }
  .xp-editor .xp-datetime { grid-template-columns: minmax(0, 1fr); }
  .xp-editor input { padding-inline: 8px; }
  .xp-choices button { font-size: 11.5px; }
  .xp-group li { gap: 8px; }
  .xp-group .xp-task { padding-inline-start: 9px; }
}
@container xixi-plans (max-width: 235px) {
  .xp-group li { grid-template-columns: minmax(0, 1fr); }
  .xp-group time { flex-direction: row; align-items: baseline; gap: 6px; }
  .xp-shortcuts button { overflow-wrap: anywhere; }
}
`;

function createPlans(React) {
  const { createElement: h, useState } = React;

  function icon(name, size = 15) {
    const paths = {
      zone: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2a16 16 0 0 0 0 20 16 16 0 0 0 0-20Z",
      add: "M12 4v16M4 12h16",
      remove: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7",
      edit: "m15 5 4 4M4 16 17 3a2.83 2.83 0 0 1 4 4L8 20l-5 1Z",
      repeat: "M3 11V9a3 3 0 0 1 3-3h14m-4-4 4 4-4 4M21 13v2a3 3 0 0 1-3 3H4m4-4-4 4 4 4",
    };
    return h("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", "aria-hidden": true },
      h("path", { d: paths[name], stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", strokeWidth: 1.75 }));
  }

  function empty(t) {
    return h("div", { className: "xp-empty" },
      h("svg", { width: 86, height: 65, viewBox: "0 0 86 65", fill: "none", "aria-hidden": true },
        h("path", { d: "M1 43Q14 36 35 44T85 43Q64 69 22 58Z", fill: "currentColor", opacity: .08 }),
        h("rect", { x: 18, y: 9, width: 48, height: 42, rx: 8, fill: "var(--xx-paper)", stroke: "currentColor", strokeWidth: 1.8 }),
        h("path", { d: "M18 21H66M30 5V13M54 5V13M28 30H34M40 30H46M28 39H34", stroke: "currentColor", strokeWidth: 2.1, strokeLinecap: "round" }),
        h("circle", { cx: 61, cy: 44, r: 13, stroke: "currentColor", strokeWidth: 1.8, fill: "var(--xx-wash)" }),
        h("path", { d: "M61 36V44L66 47", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" })),
      h("h3", null, t("schedule.empty")), h("p", null, t("schedule.hint")));
  }

  return function Plans({ t, state }) {
    const { data, busy, request } = state;
    const [draft, setDraft] = useState(null);
    const [removing, setRemoving] = useState(null);
    const { plans, zone = "UTC" } = data;
    const clock = createClock(zone);
    const now = Date.now();
    const dates = clock.dates(now);
    const full = plans.length >= 50;
    const button = (key, onClick, className, props = {}, ...children) => h("button", {
      type: "button", disabled: busy, className, onClick, ...props,
    }, ...children, key && t(key));
    const zoneLabel = h("span", { className: "xp-zone", title: t("schedule.zone") },
      icon("zone", 14), draft && h("span", null, t("schedule.zone")), zone);
    const edit = patch => setDraft({ ...draft, ...patch });
    const close = () => setDraft(null);
    const fromPlan = plan => {
      const [day, time] = clock.wall(plan.due).split("T");
      setRemoving(null);
      setDraft({ id: plan.id, revision: plan.revision ?? 0, text: plan.text, day, time, repeat: plan.repeat });
    };

    function editor() {
      const { text, day, time, repeat, id, revision } = draft;
      const current = id && plans.find(item => item.id === id);
      const stale = id && (!current || (current.revision ?? 0) !== revision);
      const { due, error } = clock.at(day, time, now);
      const received = draft.requestId && plans.some(plan => plan.id === draft.requestId);
      const removed = draft.planRemovalRevision !== undefined && draft.planRemovalRevision !== data.planRemovalRevision;
      const problem = received ? "received" : removed ? "removed" : stale ? "changed" : full && !id ? "full" : error || (text && !text.trim() ? "required" : null);
      async function submit(event) {
        event.preventDefault();
        if (busy || problem || !text.trim() || due <= Date.now()) return;
        const change = id ? { action: "reschedule", id, revision } : { action: "create" };
        if (draft.requestId) change.requestId = draft.requestId;
        if (!id && data.planRemovalRevision !== undefined) {
          change.planRemovalRevision = data.planRemovalRevision;
          edit({ planRemovalRevision: change.planRemovalRevision });
        }
        if (await request({ ...change, text: text.trim(), at: new Date(due).toISOString(), repeat })) close();
      }
      function shortcut(key) {
        const changes = { day: dates[key] };
        if (!time || (key === "today" && clock.at(dates.today, time, now).error)) {
          changes.time = key !== "today" ? "09:00" : dates.startDay === dates.today ? dates.startTime : "23:59";
        }
        edit(changes);
      }
      return h("form", { className: "xp-editor", onSubmit: submit, noValidate: true,
        onKeyDown: e => { if (e.key === "Escape" && !busy && !e.nativeEvent?.isComposing) { e.stopPropagation(); setDraft(null); } } },
        h("div", { className: "xp-header" }, h("h3", null, t(id ? "schedule.edit" : "schedule.create")), zoneLabel),
        h("label", null, t("schedule.title"),
          h("textarea", { value: text, rows: 2, disabled: busy, maxLength: 1000, autoFocus: true, required: true,
            placeholder: t("schedule.example"), onChange: e => edit({ text: e.target.value }) })),
        h("div", { className: "xp-field" },
          t(id ? "schedule.next" : "plan.date"),
          h("div", { className: "xp-choices xp-shortcuts", role: "group", "aria-label": t("schedule.day") },
            ["today", "tomorrow", "week"].map(key => button("schedule." + key, () => shortcut(key), null, {
              key, "aria-pressed": day === dates[key], disabled: busy || (key === "today" && clock.wall(now).slice(-5) === "23:59"),
            }))),
          h("div", { className: "xp-datetime" },
            ["day", "time"].map(key => h("input", {
              type: key === "day" ? "date" : "time", key, value: draft[key], "aria-label": t("schedule." + key),
              disabled: busy, required: true, "aria-invalid": Boolean(error),
              ...(key === "day" ? { min: dates.today, max: dates.max } : {}),
              onChange: e => edit({ [key]: e.target.value }),
            })))),
        h("div", { className: "xp-field" }, t("plan.frequency"),
          h("div", { className: "xp-choices xp-repeat", role: "group", "aria-label": t("plan.frequency") },
            ["once", "daily", "weekly"].map(key => button("plan." + key, () => edit({ repeat: key }), null,
              { key, "aria-pressed": key === repeat })))),
        problem ? h("p", { role: "alert", className: "xp-warning" }, t("schedule." + problem)) :
          h("p", { className: "xp-note" }, t(current && !current.enabled ? "schedule.inactive" : "schedule.online")),
        h("div", { className: "xp-actions" },
          button("schedule.cancel", close),
          button(id ? "schedule.update" : "schedule.save", undefined, "xp-submit", { type: "submit", disabled: busy || !!problem || !text.trim() })));
    }

    const statusKey = status => ["finished", "interrupted"].includes(status) ? "schedule." + status : "plan." + status;
    const warning = status => ["interrupted", "failed", "unconfirmed", "canceled"].includes(status);
    function receipts(runs) {
      return h("details", { className: "xp-receipts" },
        h("summary", null, t("schedule.runs") + " (" + runs.length + ")"),
        h("div", { className: "xp-log" }, runs.map(run =>
          h("div", { key: run.messageId, className: "xp-run" },
            h("span", { title: clock.wall(run.at).replace("T", " ") },
              clock.wall(run.at).slice(5).replace("T", " "), run.previous ? " " + t("schedule.previous") : null),
            h("span", { className: warning(run.status) ? "xp-warning" : "" }, t(statusKey(run.status)))))),
        h("small", null, t("schedule.verify")));
    }

    function row(plan, history) {
      const { id, text, repeat, enabled, due, last, lastAt, runs = [], revision } = plan;
      const target = revision === undefined ? { id } : { id, revision };
      const stamp = clock.wall(history ? lastAt : due);
      const [day, time] = stamp.split("T");
      const date = day === dates.today ? t("schedule.today") : day === dates.tomorrow ? t("schedule.tomorrow")
        : day.slice(0, 4) === dates.today.slice(0, 4) ? day.slice(5).replace("-", "/") : day;
      const toggle = enabled ? "plan.pause" : last === "draft" ? "plan.enable" : "schedule.resume";
      const result = last === "failed" || last === "unconfirmed" || last === "sent";
      const status = runs[0]?.at === lastAt && runs.length ? runs[0].status : last;
      return h("li", { key: id, "data-notice": runs.map(run => run.noticeId).join(" ") },
        h("time", { dateTime: new Date(history ? lastAt : due).toISOString(), title: stamp.replace("T", " ") + " " + zone },
          h("b", null, time), date),
        h("div", { className: "xp-task" },
          h("p", null, text),
          result && h("div", { className: warning(status) ? "xp-warning" : "xp-result" },
            !history && lastAt ? t("schedule.last") + " " + clock.wall(lastAt).slice(5).replace("T", " ") + " " : null, t(statusKey(status))),
          (runs.length > 1 || (runs.length === 1 && !result)) && receipts(runs),
          !enabled && !history && due <= now && h("div", { className: "xp-note" }, t("schedule.overdue")),
          removing?.id === id && removing.revision === revision
            ? h("div", { className: "xp-meta" },
              button("schedule.cancel", () => setRemoving(null)),
              button("schedule.confirm", async () => {
                if (await request({ action: "remove", ...target })) setRemoving(null);
              }, "xp-confirm"))
            : h("div", { className: "xp-meta" },
              h("span", null, repeat !== "once" && icon("repeat", 13), t("plan." + repeat)),
              !draft && !history && button(toggle, () => request({ action: "enable", ...target, value: !enabled })),
              !draft && !history && data.planEditing && button(null, () => fromPlan(plan), "xp-edit", {
                "aria-label": t("schedule.edit"), title: t("schedule.edit"),
              }, icon("edit")),
              !draft && button(null, () => setRemoving(target), "xp-delete", {
                "aria-label": t("schedule.remove"), title: t("schedule.remove"),
              }, icon("remove")))));
    }

    const groups = { upcoming: [], draft: [], paused: [], history: [] };
    for (const plan of plans) {
      const key = plan.repeat === "once" && plan.lastAt ? "history" : plan.enabled ? "upcoming"
        : plan.last === "draft" ? "draft" : "paused";
      groups[key].push(plan);
    }
    return h("section", { className: "xp-plans", "aria-label": t("plan.list") },
      h("style", null, style),
      draft?.id && plans.some(plan => plan.id === draft.id) ? null : draft ? editor() : h("div", { className: "xp-header" }, zoneLabel,
        button("schedule.create", () => {
          setRemoving(null);
          const requestId = data.planEditing && submissionId();
          setDraft({ text: "", day: dates.startDay, time: dates.startTime, repeat: "once", requestId });
        }, "xp-new", { disabled: busy || full }, icon("add"))),
      !draft && full && h("p", { className: "xp-note" }, t("schedule.full")),
      !draft && !plans.length && empty(t),
      Object.entries(groups).map(([key, items]) => {
        if (!items.length) return null;
        const history = key === "history";
        items.sort((a, b) => history ? b.lastAt - a.lastAt : a.due - b.due);
        return h("section", { key, className: "xp-group", "data-group": key },
          h("h3", null, t((key === "draft" || key === "paused" ? "plan." : "schedule.") + key)),
          h("ol", null, items.map(plan => plan.id === draft?.id
            ? h("li", { key: plan.id, style: { display: "block" } }, editor())
            : row(plan, history))));
      }));
  };
}

module.exports = { createClock, createPlans };
