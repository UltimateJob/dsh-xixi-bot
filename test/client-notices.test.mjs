import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import notices from "../src/client/notices.cjs";
import model from "../src/client/detail-model.cjs";

const key = model.NOTIFICATIONS_KEY;

function harness(storage = new Map()) {
  const alerts = [];
  const timers = new Map();
  const events = {};
  const state = {};
  const rows = { tasks: [], plans: [], approvals: [] };
  let loads = 0;
  const win = {
    Notification: class {
      static permission = "granted";
      constructor(title, options) { Object.assign(this, { title, options }); alerts.push(this); }
      close() { this.closed = true; }
    },
    localStorage: {
      getItem: k => storage.get(k),
      setItem: (k, v) => storage.set(k, v),
      removeItem: k => storage.delete(k),
    },
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    addEventListener(name, fn) { events[name] = fn; },
    removeEventListener(name) { delete events[name]; },
    focus() { state.focused = true; },
  };
  const center = notices.createNotices(() => { loads++; return state.fetch?.() ?? rows; },
    patch => Object.assign(state, patch), win);
  const stop = center.start(k => k, () => { state.selected = true; });
  return { storage, alerts, timers, events, state, rows, win, center, stop, loads: () => loads };
}

test("disabled categories make no requests, and permission or storage failures do not opt in", async () => {
  const h = harness();
  h.events.focus();
  assert.equal(h.loads(), 0);
  assert.equal(h.timers.size, 0);
  h.win.Notification.permission = "default";
  let decide;
  h.win.Notification.requestPermission = () => new Promise(resolve => { decide = resolve; });
  const first = h.center.toggle("plans");
  await h.center.toggle("tasks");
  assert.equal(h.state.noticeOptions.busy, true);
  decide("denied");
  await first;
  assert.equal(h.state.noticeOptions.error, "panel.off");
  assert.equal(h.storage.size, 0);
  h.win.Notification.permission = "granted";
  h.win.localStorage.setItem = () => { throw Error(); };
  await h.center.toggle("tasks");
  assert.equal(h.state.noticeOptions.error, "notice.storage");
  assert.equal(h.loads(), 0);
  h.stop();
});

test("old task opt-in seeds quietly, groups new receipts, recovers offline and deduplicates across tabs and reload", async () => {
  const h = harness(new Map([[key, "true"]]));
  h.rows.tasks.push({ id: "baseline" });
  h.rows.plans.push({ id: "other" });
  h.rows.approvals.push({ id: "approval", ttl: 60000 });
  await setImmediate();
  assert.equal(h.alerts.length, 0);
  h.state.fetch = () => Promise.reject(Error("offline"));
  h.events.focus();
  await setImmediate();
  assert.equal(h.state.noticeOptions.error, "notice.unavailable");
  h.state.fetch = null;
  const other = harness(h.storage);
  h.rows.tasks.unshift({ id: "new", text: "private-title" }, { id: "next" });
  other.rows.tasks = h.rows.tasks;
  h.events.online();
  await setImmediate();
  assert.equal(other.alerts.length + h.alerts.length, 1);
  assert.equal(h.state.noticeOptions.error, undefined);
  assert.doesNotMatch(JSON.stringify([...h.storage]), /private-title/);
  assert.doesNotMatch(JSON.stringify([...h.alerts, ...other.alerts]), /private-title|new|next/);
  other.stop();
  h.stop();
  const again = harness(h.storage);
  again.rows.tasks = h.rows.tasks;
  await setImmediate();
  assert.equal(again.alerts.length, 0);
  await again.center.toggle("tasks");
  again.rows.tasks.push({ id: "while-off" });
  await again.center.toggle("tasks");
  await setImmediate();
  assert.equal(again.alerts.length, 0);
  again.stop();
  assert.equal(again.timers.size, 0);
});

test("approval alerts expire, retract on settlement and navigate only by explicit click", async () => {
  const h = harness();
  h.rows.approvals = [{ id: "a", ttl: 0 }, { id: "b", ttl: 30000, title: "private" }];
  await h.center.toggle("approvals");
  await setImmediate();
  assert.equal(h.alerts.length, 1);
  assert.equal(h.state.selected, undefined);
  assert.doesNotMatch(JSON.stringify(h.alerts), /private/);
  const expiry = [...h.timers].find(([, ms]) => ms > 20000)[0];
  expiry();
  assert.equal(h.alerts[0].closed, true);
  h.rows.approvals = [{ id: "c", ttl: 30000 }];
  h.events.online();
  await setImmediate();
  h.rows.approvals = [];
  h.events.focus();
  await setImmediate();
  assert.equal(h.alerts[1].closed, true);
  h.rows.approvals = [{ id: "d", ttl: 30000 }];
  h.events.online();
  await setImmediate();
  h.alerts[2].onclick();
  assert.equal(h.state.focused, true);
  assert.equal(h.state.selected, true);
  assert.deepEqual(h.state.noticePage, { page: "activity", kind: "approvals", id: "d" });
  h.center.consume();
  assert.equal(h.state.noticePage, null);
  h.stop();
});

test("late reads cannot deliver after disable, disposal or a newer poll", async () => {
  const h = harness();
  await h.center.toggle("plans");
  await setImmediate();
  for (const change of [() => h.events.online(), () => h.center.toggle("plans"), () => h.stop()]) {
    let resolve;
    h.state.fetch = () => new Promise(done => { resolve = done; });
    h.events.focus();
    h.state.fetch = null;
    await change();
    resolve({ plans: [{ id: "old" }] });
    await setImmediate();
    assert.equal(h.alerts.length, 0);
    if (!h.state.noticeOptions.plans) await h.center.toggle("plans");
  }
  assert.equal(h.timers.size, 0);
  assert.deepEqual(h.events, {});
});

test("a full cursor store or failed OS dispatch retries without spamming or consuming the receipt", async () => {
  const h = harness();
  await h.center.toggle("plans");
  await setImmediate();
  const write = h.win.localStorage.setItem;
  h.win.localStorage.setItem = () => { throw Error("quota"); };
  h.rows.plans = [{ id: "new" }];
  h.events.focus();
  await setImmediate();
  assert.equal(h.alerts.length, 0);
  h.win.localStorage.setItem = write;
  const api = h.win.Notification;
  h.win.Notification = class { static permission = "granted"; constructor() { throw Error("unavailable"); } };
  h.events.online();
  await setImmediate();
  assert.equal(h.state.noticeOptions.error, "notice.unavailable");
  h.win.Notification = api;
  h.events.online();
  await setImmediate();
  assert.equal(h.alerts.length, 1);
  h.win.Notification.permission = "denied";
  h.events.focus();
  assert.equal(h.alerts[0].closed, true);
  assert.equal(h.timers.size, 0);
  assert.equal(h.state.noticeOptions.error, "panel.off");
  h.stop();
});
