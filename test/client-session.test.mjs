import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { waitForSessionInList, createSessionAttachment } = require("../src/client/session.cjs");

class FakeSessions {
  constructor(options = {}) {
    this.catalog = new Set(options.catalog || []);
    this.refreshAdds = [...(options.refreshAdds || [])];
    this.faceSnapshot = {
      openState: "open",
      removed: false,
      running: false,
      ...(options.faceSnapshot || {}),
    };
    this.ready = options.ready || Promise.resolve();
    this.retainError = options.retainError || null;
    this.bindingThrows = Boolean(options.bindingThrows);
    this.refreshes = 0;
    this.retains = [];
    this.releases = 0;
    this.listSubscribers = new Set();
    this.faceSubscribers = new Set();

    const self = this;
    this.sessions = {
      list: {
        getSnapshot: () => ({
          byId: Object.fromEntries([...self.catalog].map((id) => [id, { id }])),
        }),
        subscribe: (callback) => {
          self.listSubscribers.add(callback);
          return () => self.listSubscribers.delete(callback);
        },
      },
      refresh: () => {
        self.refreshes += 1;
        for (const id of self.refreshAdds) self.catalog.add(id);
        for (const callback of [...self.listSubscribers]) callback();
        return Promise.resolve();
      },
      retain: (sessionId, options) => self.retain(sessionId, options),
    };
  }

  notifyFace() {
    for (const callback of [...this.faceSubscribers]) callback();
  }

  setFace(patch) {
    Object.assign(this.faceSnapshot, patch);
    this.notifyFace();
  }

  retain(sessionId, options) {
    this.retains.push({ sessionId, options });
    if (this.retainError) throw this.retainError;
    const self = this;
    if (this.bindingThrows) {
      return {
        sessionId,
        get binding() {
          throw new Error("binding was released");
        },
        ready: this.ready,
        release: () => {
          self.releases += 1;
        },
      };
    }
    const face = {
      getSnapshot: () => ({ ...self.faceSnapshot }),
      subscribe: (callback) => {
        self.faceSubscribers.add(callback);
        return () => self.faceSubscribers.delete(callback);
      },
    };
    return {
      sessionId,
      binding: { session: face },
      ready: this.ready,
      release: () => {
        self.releases += 1;
      },
    };
  }
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
}

async function until(predicate) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("condition was not reached");
}

test("waitForSessionInList returns immediately for a cataloged Session", async () => {
  const fake = new FakeSessions({ catalog: ["bot-session-1"] });
  const result = await waitForSessionInList(fake.sessions, "bot-session-1", { waitMs: 100 });
  assert.deepEqual(result, { ok: true });
  assert.equal(fake.refreshes, 0);
});

test("waitForSessionInList refreshes and follows catalog updates", async () => {
  const fake = new FakeSessions({ refreshAdds: ["bot-session-1"] });
  const result = await waitForSessionInList(fake.sessions, "bot-session-1", { waitMs: 200 });
  assert.deepEqual(result, { ok: true });
  assert.equal(fake.refreshes, 1);
});

test("waitForSessionInList times out without creating a Session", async () => {
  const fake = new FakeSessions();
  const result = await waitForSessionInList(fake.sessions, "missing", { waitMs: 15 });
  assert.deepEqual(result, { ok: false, reason: "timeout" });
  assert.equal(fake.catalog.size, 0);
  assert.equal(fake.retains.length, 0);
});

test("waitForSessionInList reports an unavailable catalog and honors abort", async () => {
  assert.deepEqual(
    await waitForSessionInList({}, "bot-session-1", { waitMs: 10 }),
    { ok: false, reason: "unavailable" },
  );

  const preAborted = new FakeSessions();
  const preAbortedSignal = new AbortController();
  preAbortedSignal.abort();
  assert.deepEqual(
    await waitForSessionInList(preAborted.sessions, "bot-session-1", {
      waitMs: 10,
      signal: preAbortedSignal.signal,
    }),
    { ok: false, reason: "aborted" },
  );
  assert.equal(preAborted.refreshes, 0);

  const midWait = new FakeSessions();
  const controller = new AbortController();
  const pending = waitForSessionInList(midWait.sessions, "bot-session-1", {
    waitMs: 1000,
    signal: controller.signal,
  });
  await flush();
  controller.abort();
  assert.deepEqual(await pending, { ok: false, reason: "aborted" });
  assert.equal(midWait.refreshes, 1);
});

test("createSessionAttachment retains the Bot Session, becomes chat, and releases once", async () => {
  const fake = new FakeSessions({ catalog: ["bot-session-1"] });
  const states = [];
  const controller = createSessionAttachment({
    sessions: fake.sessions,
    sessionId: "bot-session-1",
    waitMs: 100,
    onState: (state) => states.push(state),
  });

  await until(() => states.some((state) => state.phase === "chat"));
  assert.equal(states[0].phase, "loading");
  assert.equal(fake.retains.length, 1);
  assert.equal(fake.retains[0].sessionId, "bot-session-1");
  assert.equal(fake.retains[0].options.source, "personalBotPanel");
  assert.deepEqual(fake.retains[0].options.facets, { conversation: true });
  assert.ok(states.at(-1).reference);
  assert.equal(fake.releases, 0);

  controller.dispose();
  assert.equal(fake.releases, 1);
  controller.dispose();
  assert.equal(fake.releases, 1);

  const emitted = states.length;
  fake.setFace({ running: true });
  await flush();
  assert.equal(states.length, emitted);
});

test("createSessionAttachment reports retain, open, removal, and catalog failures", async () => {
  const retainFailure = new FakeSessions({
    catalog: ["bot-session-1"],
    retainError: new Error("retain failed"),
  });
  const retainStates = [];
  const retainController = createSessionAttachment({
    sessions: retainFailure.sessions,
    sessionId: "bot-session-1",
    waitMs: 100,
    onState: (state) => retainStates.push(state),
  });
  await until(() => retainStates.some((state) => state.phase === "error"));
  assert.equal(retainStates.at(-1).error.code, "session-retain-failed");
  retainController.dispose();
  assert.equal(retainFailure.releases, 0);

  const openFailure = new FakeSessions({
    catalog: ["bot-session-1"],
    faceSnapshot: { openState: "error", openError: new Error("open failed") },
  });
  const openStates = [];
  const openController = createSessionAttachment({
    sessions: openFailure.sessions,
    sessionId: "bot-session-1",
    waitMs: 100,
    onState: (state) => openStates.push(state),
  });
  await until(() => openStates.some((state) => state.phase === "error"));
  assert.equal(openStates.at(-1).error.code, "session-open-failed");
  openController.dispose();
  assert.equal(openFailure.releases, 1);

  const removed = new FakeSessions({ catalog: ["bot-session-1"] });
  const removedStates = [];
  const removedController = createSessionAttachment({
    sessions: removed.sessions,
    sessionId: "bot-session-1",
    waitMs: 100,
    onState: (state) => removedStates.push(state),
  });
  await until(() => removedStates.some((state) => state.phase === "chat"));
  removed.setFace({ removed: true });
  await until(() => removedStates.some((state) => state.phase === "error"));
  assert.equal(removedStates.at(-1).error.code, "session-removed");
  removedController.dispose();
  assert.equal(removed.releases, 1);

  const timeout = new FakeSessions();
  const timeoutStates = [];
  const timeoutController = createSessionAttachment({
    sessions: timeout.sessions,
    sessionId: "bot-session-1",
    waitMs: 15,
    onState: (state) => timeoutStates.push(state),
  });
  await until(() => timeoutStates.some((state) => state.phase === "error"));
  assert.equal(timeoutStates.at(-1).error.code, "session-list-timeout");
  timeoutController.dispose();
  assert.equal(timeout.releases, 0);
});

test("createSessionAttachment ignores a ready resolution after disposal", async () => {
  const ready = deferred();
  const fake = new FakeSessions({ catalog: ["bot-session-1"], ready: ready.promise });
  const states = [];
  const controller = createSessionAttachment({
    sessions: fake.sessions,
    sessionId: "bot-session-1",
    waitMs: 100,
    onState: (state) => states.push(state),
  });
  await until(() => fake.retains.length === 1);
  controller.dispose();
  assert.equal(fake.releases, 1);
  ready.resolve();
  await flush();
  assert.equal(states.every((state) => state.phase === "loading"), true);
});

test("createSessionAttachment turns a released binding and a ready rejection into open errors", async () => {
  const bindingFailure = new FakeSessions({
    catalog: ["bot-session-1"],
    bindingThrows: true,
  });
  const bindingStates = [];
  const bindingController = createSessionAttachment({
    sessions: bindingFailure.sessions,
    sessionId: "bot-session-1",
    waitMs: 100,
    onState: (state) => bindingStates.push(state),
  });
  await until(() => bindingStates.some((state) => state.phase === "error"));
  assert.equal(bindingStates.at(-1).error.code, "session-open-failed");
  bindingController.dispose();
  assert.equal(bindingFailure.releases, 1);

  const ready = deferred();
  const readyFailure = new FakeSessions({ catalog: ["bot-session-1"], ready: ready.promise });
  const readyStates = [];
  const readyController = createSessionAttachment({
    sessions: readyFailure.sessions,
    sessionId: "bot-session-1",
    waitMs: 100,
    onState: (state) => readyStates.push(state),
  });
  await until(() => readyFailure.retains.length === 1);
  ready.reject(new Error("ready failed"));
  await until(() => readyStates.some((state) => state.phase === "error"));
  assert.equal(readyStates.at(-1).error.code, "session-open-failed");
  readyController.dispose();
  assert.equal(readyFailure.releases, 1);
});
