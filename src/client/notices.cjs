"use strict";

const { NOTIFICATIONS_KEY, readNotificationsEnabled, writeNotificationsEnabled } = require("./detail-model.cjs");

const kinds = ["tasks", "plans", "approvals"];
// Keep the original opt-in for tasks only.
const key = kind => kind === "tasks" ? NOTIFICATIONS_KEY : NOTIFICATIONS_KEY + ":" + kind;

function createNotices(load, publish, win = typeof window === "undefined" ? null : window) {
  let active = false;
  let busy = false;
  let generation = 0;
  let lastOptions;
  let timer;
  let t, selectPanel;
  const visible = new Map();

  function enabled(kind) {
    try { return readNotificationsEnabled(win.localStorage, key(kind)); }
    catch { return false; }
  }

  function preferences(error) {
    const options = Object.fromEntries(kinds.map(kind => [kind, enabled(kind)]));
    if (!error && kinds.some(kind => options[kind]) && win.Notification?.permission !== "granted") {
      error = "panel.off";
    }
    const next = { ...options, busy, error };
    if (lastOptions && Object.keys(next).every(k => next[k] === lastOptions[k])) return;
    lastOptions = next;
    publish({ noticeOptions: next });
  }

  function dismiss(kind) {
    const current = visible.get(kind);
    if (!current) return;
    visible.delete(kind);
    win.clearTimeout?.(current.timer);
    current.alert.onclick = null;
    current.alert.close?.();
  }

  function show(kind, rows) {
    dismiss(kind);
    const page = kind === "plans" ? "plans" : "activity";
    const alert = new win.Notification(t("notice." + kind), {
      body: t("notice.open." + page),
      tag: "personal-bot-" + kind,
    });
    const current = { alert, id: rows[0].id };
    visible.set(kind, current);
    if (kind === "approvals") {
      current.timer = win.setTimeout(() => dismiss(kind), rows[0].ttl);
    }
    alert.onclick = () => {
      dismiss(kind);
      win.focus?.();
      // This intent only opens a page, never a decision or a chat message.
      publish({ noticePage: { page, kind, id: current.id } });
      selectPanel();
    };
  }

  function receive(kind, rows) {
    const cursor = key(kind) + ":seen";
    const raw = win.localStorage.getItem(cursor);
    let saved;
    try { saved = JSON.parse(raw); } catch { /* Re-seed corrupt cursors. */ }
    const history = Array.isArray(saved) ? saved : null;
    const seen = new Set(history);
    const fresh = rows.filter(row => !seen.has(row.id));
    const approval = kind === "approvals";
    const target = visible.get(kind);
    if (target && !rows.some(row => row.id === target.id)) dismiss(kind);
    // Refresh recency so a long-lived receipt cannot age out and alert again.
    for (const row of rows) { seen.delete(row.id); seen.add(row.id); }
    const next = JSON.stringify([...seen].slice(-600));
    // Reserve before dispatch. A full storage quota must not cause a notification storm.
    if (raw !== next) win.localStorage.setItem(cursor, next);
    // Existing receipts form the first baseline. Live approvals still need attention.
    if ((history || approval) && fresh.length) {
      try { show(kind, fresh); }
      catch (error) {
        if (raw == null) win.localStorage.removeItem(cursor);
        else win.localStorage.setItem(cursor, raw);
        throw error;
      }
    }
  }

  async function poll() {
    const epoch = ++generation;
    win.clearTimeout?.(timer);
    for (const kind of kinds) if (!enabled(kind) || win.Notification?.permission !== "granted") dismiss(kind);
    if (!active || !kinds.some(enabled)) return;
    if (win.Notification?.permission !== "granted") return preferences();
    const start = Date.now();
    try {
      const data = await load();
      const deliver = () => {
        if (generation !== epoch || win.Notification?.permission !== "granted") return;
        let failed = false;
        for (const kind of ["approvals", "tasks", "plans"]) {
          if (!enabled(kind)) continue;
          let rows = data[kind];
          if (!Array.isArray(rows)) { failed = true; continue; }
          if (kind === "approvals") {
            // Only rely on durations, since client and host clocks may differ.
            rows = rows.map(row => ({ id: row.id, ttl: row.ttl - Math.max(0, Date.now() - start) }))
              .filter(row => row.ttl > 0);
          }
          try { receive(kind, rows); } catch { failed = true; }
        }
        preferences(failed ? "notice.unavailable" : undefined);
      };
      // Serialize read/show/write across tabs when the browser supports it.
      if (win.navigator?.locks?.request) await win.navigator.locks.request(NOTIFICATIONS_KEY, deliver);
      else deliver();
    } catch {
      if (epoch === generation) preferences("notice.unavailable");
    } finally {
      if (epoch === generation && win.setTimeout) timer = win.setTimeout(poll, 12000);
    }
  }

  function refresh(event) {
    if (event?.type === "storage" && event.key && !kinds.some(kind => event.key === key(kind))) return;
    preferences();
    void poll();
  }

  async function toggle(kind = "tasks") {
    if (!active || busy || !kinds.includes(kind)) return;
    const next = !enabled(kind);
    if (next) {
      busy = true;
      preferences();
      let granted = false;
      try {
        const api = win.Notification;
        granted = api?.permission === "granted" || await api?.requestPermission() === "granted";
      } catch { /* Unavailable in some embedded browsers. */ }
      busy = false;
      if (!active) return;
      if (!granted) return preferences("panel.off");
    }
    try {
      if (next) win.localStorage.removeItem(key(kind) + ":seen");
      if (!writeNotificationsEnabled(next, win.localStorage, key(kind))) return preferences("notice.storage");
    } catch { return preferences("notice.storage"); }
    refresh();
  }

  function start(translate, open) {
    if (!win) return () => {};
    active = true;
    t = translate;
    selectPanel = open;
    const events = ["online", "focus", "storage"];
    for (const name of events) win.addEventListener?.(name, refresh);
    refresh();
    return () => {
      active = false;
      generation++;
      for (const name of events) win.removeEventListener?.(name, refresh);
      win.clearTimeout?.(timer);
      for (const kind of kinds) dismiss(kind);
    };
  }

  return { start, toggle, consume: () => publish({ noticePage: null }) };
}

module.exports = { createNotices };
