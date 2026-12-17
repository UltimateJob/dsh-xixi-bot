import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const requireCjs = createRequire(import.meta.url);
const {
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
} = requireCjs("../src/client/detail-model.cjs");

function memoryStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, value); },
    map,
  };
}

const t = (key) => key;

test("normalizeCharacterStatus keeps the host, counts, unfinished tasks and well-formed results", () => {
  const status = normalizeCharacterStatus({
    ok: true,
    host: { hostname: "studio.local", platform: "darwin", extra: 1 },
    counts: { total: 4, active: 2, completed: 1, failed: 1, unknown: 0, extra: 9 },
    active: [
      { taskId: "a1", targetSessionId: "s1", targetTitle: "Fix", state: "running", instruction: { text: "do it", truncated: false }, createdAt: "2026-12-16T09:00:00.000Z", updatedAt: "2026-12-16T09:01:00.000Z" },
      { taskId: "a2", state: "queued" },
      { taskId: 7 },
    ],
    results: [
      { taskId: "t1", targetSessionId: "s1", targetTitle: "Fix", state: "completed", resultText: { text: "done", truncated: false }, createdAt: "2026-12-16T08:00:00.000Z", deliveredAt: "2026-12-16T08:00:05.000Z", runningAt: "bad date", terminalAt: "2026-12-16T09:00:00.000Z" },
      { taskId: "t2", state: "failed", resultEmpty: true, failureReason: "cancelled" },
      { taskId: "", state: "completed" },
      null,
      "nope",
    ],
  });
  assert.equal(status.host.hostname, "studio.local");
  assert.equal(status.host.platform, "darwin");
  assert.equal("extra" in status.host, false);
  assert.deepEqual({ ...status.counts }, { total: 4, active: 2, completed: 1, failed: 1, unknown: 0 });

  assert.deepEqual(status.active.map((task) => task.taskId), ["a1", "a2"]);
  assert.equal(status.active[0].instruction, "do it");
  assert.equal(status.active[0].createdAt, "2026-12-16T09:00:00.000Z");
  assert.equal(status.active[1].targetTitle, null);
  assert.equal(status.active[1].instruction, "");
  assert.equal(status.active[1].createdAt, null);
  assert.equal("resultText" in status.active[0], false, "unfinished tasks carry no result fields");

  assert.deepEqual(status.results.map((result) => result.taskId), ["t1", "t2"]);
  assert.equal(status.results[0].resultText, "done");
  assert.equal(status.results[0].targetTitle, "Fix");
  assert.equal(status.results[0].deliveredAt, "2026-12-16T08:00:05.000Z");
  assert.equal(status.results[0].runningAt, null);
  assert.equal(status.results[1].targetTitle, null);
  assert.equal(status.results[1].resultText, "");
  assert.equal(status.results[1].resultEmpty, true);
  assert.equal(status.results[1].failureReason, "cancelled");
  assert.equal(status.results[1].terminalAt, null);
  assert.equal(Object.isFrozen(status.results), true);
  assert.equal(Object.isFrozen(status.active), true);

  assert.throws(() => normalizeCharacterStatus({ ok: false }));
  assert.throws(() => normalizeCharacterStatus(null));
  const empty = normalizeCharacterStatus({ ok: true, counts: { total: -1, active: 1.5, completed: "2", failed: null } });
  assert.deepEqual(empty.results, []);
  assert.deepEqual(empty.active, []);
  assert.deepEqual({ ...empty.counts }, { total: 0, active: 0, completed: 0, failed: 0, unknown: 0 });

  // Text the Host had to cut keeps an ellipsis, in both shapes it can arrive.
  const cut = normalizeCharacterStatus({
    ok: true,
    active: [{ taskId: "a9", instruction: { text: "do it", truncated: true } }],
    results: [{ taskId: "t9", resultText: { text: "done", truncated: true } }, { taskId: "t8", resultText: "plain", instruction: { text: "kept", truncated: false } }],
  });
  assert.equal(cut.active[0].instruction, "do it…");
  assert.equal(cut.results[0].resultText, "done…");
  assert.equal(cut.results[1].resultText, "plain");
  assert.equal(cut.results[1].instruction, "kept");
});

test("formatDuration reads seconds, minutes and hours and never throws on bad input", () => {
  assert.equal(formatDuration(t, 0), "detail.duration.seconds");
  assert.equal(formatDuration(t, 59_400), "detail.duration.seconds");
  assert.equal(formatDuration(t, 60_000), "detail.duration.minutes");
  assert.equal(formatDuration(t, 3_599_000), "detail.duration.minutes");
  assert.equal(formatDuration(t, 3_600_000), "detail.duration.hours");
  assert.equal(formatDuration(t, -1), "");
  assert.equal(formatDuration(t, Number.NaN), "");
  assert.equal(formatDuration(t, "1000"), "");
  assert.equal(formatDuration(t, undefined), "");

  // With real templates the numbers are filled in, rounded to seconds.
  const templates = (key) => ({
    "detail.duration.seconds": "{n}",
    "detail.duration.minutes": "{m}:{s}",
    "detail.duration.hours": "{h}:{m}",
  })[key];
  assert.equal(formatDuration(templates, 45_000), "45");
  assert.equal(formatDuration(templates, 45_400), "45");
  assert.equal(formatDuration(templates, 125_000), "2:5");
  assert.equal(formatDuration(templates, 3_599_000), "59:59");
  assert.equal(formatDuration(templates, 7_500_000), "2:5");
});

test("taskSteps lists the stages a task reached, and the ones still ahead while it runs", () => {
  const finished = taskSteps(t, {
    createdAt: "2026-12-16T08:00:00.000Z",
    deliveredAt: "2026-12-16T08:00:05.000Z",
    runningAt: null,
    terminalAt: "2026-12-16T08:10:00.000Z",
  }, { terminal: true });
  assert.deepEqual(finished.map((step) => step.key), ["queued", "delivered", "finished"]);
  assert.deepEqual(finished.map((step) => step.done), [true, true, true]);
  assert.equal(finished[0].at, Date.parse("2026-12-16T08:00:00.000Z"));
  assert.equal(finished[0].label, "detail.step.queued");

  const running = taskSteps(t, {
    createdAt: "2026-12-16T08:00:00.000Z",
    deliveredAt: "2026-12-16T08:00:05.000Z",
    runningAt: "2026-12-16T08:00:07.000Z",
    terminalAt: null,
  });
  assert.deepEqual(running.map((step) => step.key), ["queued", "delivered", "running", "finished"]);
  assert.deepEqual(running.map((step) => step.done), [true, true, true, false]);
  assert.equal(running[3].at, null);

  // Timestamps that do not parse count as not reached.
  const broken = taskSteps(t, { createdAt: "nope", deliveredAt: null, runningAt: null, terminalAt: null }, { terminal: true });
  assert.deepEqual(broken, []);
});

test("relativeTimeLabel reads just now, minutes, hours and days, and never throws on bad input", () => {
  const now = 10_000_000_000;
  assert.equal(relativeTimeLabel(t, now - 30_000, now), "detail.active.justNow");
  assert.equal(relativeTimeLabel(t, now - 5 * 60_000, now), "detail.active.minutes");
  assert.equal(relativeTimeLabel(t, now - 3 * 3_600_000, now), "detail.active.hours");
  assert.equal(relativeTimeLabel(t, now - 2 * 86_400_000, now), "detail.active.days");
  assert.equal(relativeTimeLabel(t, now + 60_000, now), "detail.active.justNow");
  assert.equal(relativeTimeLabel(t, undefined, now), "detail.active.unknown");
  assert.equal(relativeTimeLabel(t, Number.NaN, now), "detail.active.unknown");
});

test("seen results persist, accumulate, ignore malformed storage and stay bounded", () => {
  const store = memoryStore({ [SEEN_RESULTS_KEY]: "{not json" });
  assert.deepEqual(readSeenResults(store), []);
  assert.deepEqual(unseenResults([{ taskId: "a" }, { taskId: "b" }], []).map((r) => r.taskId), ["a", "b"]);

  const first = markResultsSeen([{ taskId: "a" }, { taskId: "a" }, { taskId: 7 }], store);
  assert.deepEqual(first, ["a"]);
  assert.deepEqual(readSeenResults(store), ["a"]);
  assert.deepEqual(unseenResults([{ taskId: "a" }, { taskId: "b" }], first).map((r) => r.taskId), ["b"]);

  const many = markResultsSeen(Array.from({ length: 260 }, (_, index) => ({ taskId: `t${index}` })), store);
  assert.equal(many.length, 200);
  assert.equal(many[0], "t60");
  assert.deepEqual(readSeenResults(memoryStore({ [SEEN_RESULTS_KEY]: '["x", 3, null, "y"]' })), ["x", "y"]);
  // A storage that refuses writes must not break the caller.
  assert.deepEqual(markResultsSeen([{ taskId: "z" }], { getItem: () => null, setItem: () => { throw new Error("quota"); } }), ["z"]);
});

test("the desktop notification switch persists only booleans", () => {
  const store = memoryStore();
  assert.equal(readNotificationsEnabled(store), false);
  assert.equal(writeNotificationsEnabled(true, store), true);
  assert.equal(readNotificationsEnabled(store), true);
  assert.equal(readNotificationsEnabled(memoryStore({ [NOTIFICATIONS_KEY]: '"yes"' })), false);
  assert.equal(writeNotificationsEnabled("yes", store), true);
  assert.equal(readNotificationsEnabled(store), false);
  assert.equal(writeNotificationsEnabled(true, null), false);
});

test("platformLabel names the common platforms", () => {
  assert.equal(platformLabel("darwin"), "macOS");
  assert.equal(platformLabel("win32"), "Windows");
  assert.equal(platformLabel("linux"), "Linux");
  assert.equal(platformLabel("freebsd"), "freebsd");
  assert.equal(platformLabel(undefined), "");
});
