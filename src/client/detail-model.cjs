"use strict";

// Pure helpers and browser-local preferences for the character panel: the
// task results the Bot received, which of them the user has seen, the desktop
// notification switch, and the small formatting the panel needs.

const SEEN_RESULTS_KEY = "dsh-xixi-bot:seen-results:v1";
const NOTIFICATIONS_KEY = "dsh-xixi-bot:desktop-notifications:v1";
const SEEN_RESULTS_LIMIT = 200;

function localStore() {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function readJson(store, key, fallback) {
  if (!store || typeof store.getItem !== "function") return fallback;
  try {
    const raw = store.getItem(key);
    if (typeof raw !== "string" || raw.length === 0) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJson(store, key, value) {
  if (!store || typeof store.setItem !== "function") return false;
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function readSeenResults(store = localStore()) {
  const value = readJson(store, SEEN_RESULTS_KEY, []);
  if (!Array.isArray(value)) return [];
  return value.filter((id) => typeof id === "string" && id.length > 0).slice(-SEEN_RESULTS_LIMIT);
}

/** Record every listed result as seen and return the new seen set. */
function markResultsSeen(results, store = localStore()) {
  const seen = new Set(readSeenResults(store));
  for (const result of Array.isArray(results) ? results : []) {
    if (result && typeof result.taskId === "string" && result.taskId.length > 0) seen.add(result.taskId);
  }
  const next = [...seen].slice(-SEEN_RESULTS_LIMIT);
  writeJson(store, SEEN_RESULTS_KEY, next);
  return next;
}

function unseenResults(results, seenIds) {
  const seen = new Set(Array.isArray(seenIds) ? seenIds : []);
  return (Array.isArray(results) ? results : []).filter((result) => (
    result && typeof result.taskId === "string" && result.taskId.length > 0 && !seen.has(result.taskId)
  ));
}

function readNotificationsEnabled(store = localStore(), key = NOTIFICATIONS_KEY) {
  return readJson(store, key, false) === true;
}

function writeNotificationsEnabled(value, store = localStore(), key = NOTIFICATIONS_KEY) {
  return writeJson(store, key, value === true);
}

function countOf(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0;
}

function timestampOf(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;
}

/** Text as sent, with an ellipsis when the Host had to cut it. */
function textOf(value) {
  const text = typeof value === "string" ? value : (value && typeof value.text === "string" ? value.text : "");
  return value && typeof value === "object" && value.truncated === true ? text + "…" : text;
}

function normalizeTask(row, terminal) {
  const task = {
    taskId: row.taskId,
    targetSessionId: typeof row.targetSessionId === "string" ? row.targetSessionId : "",
    targetTitle: typeof row.targetTitle === "string" && row.targetTitle.length > 0 ? row.targetTitle : null,
    state: typeof row.state === "string" ? row.state : "unknown",
    instruction: textOf(row.instruction),
    createdAt: timestampOf(row.createdAt),
    updatedAt: timestampOf(row.updatedAt),
  };
  if (!terminal) return Object.freeze(task);
  return Object.freeze({
    ...task,
    ...(row.noticeId ? { noticeId: row.noticeId } : {}),
    ...(row.notificationStatus === "failed" ? { deliveryFailed: true } : {}),
    ...(["sending", "pending"].includes(row.notificationStatus) ? { deliveryPending: true } : {}),
    resultText: textOf(row.resultText),
    resultEmpty: row.resultEmpty === true,
    failureReason: typeof row.failureReason === "string" ? row.failureReason : null,
    deliveredAt: timestampOf(row.deliveredAt),
    runningAt: timestampOf(row.runningAt),
    terminalAt: timestampOf(row.terminalAt),
  });
}

function normalizeCharacterStatus(body) {
  if (!body || typeof body !== "object" || body.ok !== true) {
    throw new Error("dsh-xixi-bot: invalid character status");
  }
  const host = body.host && typeof body.host === "object" ? body.host : {};
  const counts = body.counts && typeof body.counts === "object" ? body.counts : {};
  const rows = (value) => (Array.isArray(value) ? value : [])
    .filter((row) => row && typeof row === "object" && typeof row.taskId === "string" && row.taskId.length > 0);
  return Object.freeze({
    host: Object.freeze({
      hostname: typeof host.hostname === "string" ? host.hostname : "",
      platform: typeof host.platform === "string" ? host.platform : "",
    }),
    counts: Object.freeze({
      total: countOf(counts.total),
      active: countOf(counts.active),
      completed: countOf(counts.completed),
      failed: countOf(counts.failed),
      unknown: countOf(counts.unknown),
    }),
    active: Object.freeze(rows(body.active).map((row) => normalizeTask(row, false))),
    results: Object.freeze(rows(body.results).map((row) => normalizeTask(row, true))),
  });
}

/** "1 分 12 秒" style label for a duration; anything invalid reads as empty. */
function formatDuration(t, ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return t("detail.duration.seconds").replace("{n}", String(seconds));
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return t("detail.duration.minutes").replace("{m}", String(minutes)).replace("{s}", String(seconds % 60));
  }
  return t("detail.duration.hours")
    .replace("{h}", String(Math.floor(minutes / 60)))
    .replace("{m}", String(minutes % 60));
}

/**
 * The stages one task moved through, oldest first. A finished task lists only
 * the stages it reached; an unfinished one also lists the stages still ahead.
 * @returns {{key: string, label: string, at: number|null, done: boolean}[]}
 */
function taskSteps(t, task, options = {}) {
  const terminal = options.terminal === true;
  const stages = [
    { key: "queued", label: t("detail.step.queued"), at: task.createdAt },
    { key: "delivered", label: t("detail.step.delivered"), at: task.deliveredAt },
    { key: "running", label: t("detail.step.running"), at: task.runningAt },
    { key: "finished", label: t("detail.step.finished"), at: task.terminalAt },
  ];
  return stages
    .map((stage) => {
      const parsed = stage.at === null || stage.at === undefined ? NaN : Date.parse(stage.at);
      return { key: stage.key, label: stage.label, at: Number.isNaN(parsed) ? null : parsed };
    })
    .filter((step) => !terminal || step.at !== null)
    .map((step) => ({ ...step, done: step.at !== null }));
}

/** "3 分钟前" style label for one timestamp; unknown timestamps read as no record. */
function relativeTimeLabel(t, timestamp, now) {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return t("detail.active.unknown");
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60000));
  if (minutes < 1) return t("detail.active.justNow");
  if (minutes < 60) return t("detail.active.minutes").replace("{n}", String(minutes));
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("detail.active.hours").replace("{n}", String(hours));
  return t("detail.active.days").replace("{n}", String(Math.floor(hours / 24)));
}

function platformLabel(platform) {
  switch (platform) {
    case "darwin": return "macOS";
    case "win32": return "Windows";
    case "linux": return "Linux";
    default: return typeof platform === "string" ? platform : "";
  }
}

module.exports = {
  NOTIFICATIONS_KEY,
  SEEN_RESULTS_KEY,
  formatDuration,
  markResultsSeen,
  normalizeCharacterStatus,
  platformLabel,
  readNotificationsEnabled,
  readSeenResults,
  relativeTimeLabel,
  taskSteps,
  unseenResults,
  writeNotificationsEnabled,
};
