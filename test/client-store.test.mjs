import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const constants = require("../src/client/constants.cjs");
const {
  BOT_PATH,
  ENSURE_PATH,
  createBotStore,
  describePanelError,
  derivePanelView,
  errorMessageKey,
  isRegisteredBotSession,
  normalizeBotState,
  normalizeEnsureResult,
} = require("../src/client/store.cjs");
const { zh, en } = require("../src/client/locales.cjs");

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      if (body === undefined) return "";
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

function bot(sessionId = "bot-session-1") {
  return {
    id: "default",
    name: "DSH Xixi Bot",
    avatarKey: "personal-bot",
    sessionId,
    workspaceId: "workspace-1",
  };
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

function assertApiError(fn, code) {
  assert.throws(fn, (error) => error instanceof Error && error.code === code);
}

test("client constants match the finalized Host routes", () => {
  assert.equal(constants.PANEL_ID, "personal-bot");
  assert.equal(constants.LOCALE_NS, "dsh-xixi-bot");
  assert.equal(BOT_PATH, "/api/personal-bot/bot");
  assert.equal(ENSURE_PATH, "/api/personal-bot/bot/ensure");
});

test("locale dictionaries are complete, aligned, and cover UI-referenced keys", () => {
  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  assert.deepEqual(zhKeys, enKeys);
  assert.ok(zhKeys.length > 20);

  for (const key of zhKeys) {
    assert.equal(typeof zh[key], "string");
    assert.equal(typeof en[key], "string");
    assert.ok(zh[key].trim().length > 0, `empty zh value for ${key}`);
    assert.ok(en[key].trim().length > 0, `empty en value for ${key}`);
  }

  const sources = [
    readFileSync(new URL("../src/client/ui.cjs", import.meta.url), "utf8"),
    readFileSync(new URL("../src/client/index.cjs", import.meta.url), "utf8"),
    readFileSync(new URL("../src/client/store.cjs", import.meta.url), "utf8"),
  ].join("\n");
  const literals = [...sources.matchAll(/\bt\("([^"]+)"\)/g)].map((match) => match[1]);
  assert.ok(literals.includes("nav.label"));
  assert.ok(literals.includes("hero.cta"));
  assert.ok(literals.includes("loading.check"));
  assert.ok(literals.includes("error.retry"));

  const dynamic = [
    "opening.ensure",
    "opening.open",
    "detail.look.label",
    "detail.look.body",
    "detail.delegate.label",
    "detail.delegate.body",
    "detail.limits.label",
    "detail.limits.body",
    "error.body.noModel",
    "error.body.forbidden",
    "error.body.unauthorized",
    "error.body.onboardingFailed",
    "error.body.archived",
    "error.body.invalid",
    "error.body.preset",
    "error.body.storage",
    "error.body.hostUnavailable",
    "error.body.network",
    "error.body.timeout",
    "error.body.invalidResponse",
    "error.body.server",
    "error.body.generic",
  ];
  for (const key of [...literals, ...dynamic]) {
    assert.ok(Object.hasOwn(zh, key), `missing zh key ${key}`);
    assert.ok(Object.hasOwn(en, key), `missing en key ${key}`);
  }
});

test("normalizes Bot state responses without inventing a Bot", () => {
  assert.deepEqual(normalizeBotState({ ok: true, state: "none" }), { state: "none", bot: null });

  const ready = normalizeBotState({ ok: true, state: "ready", bot: bot() });
  assert.equal(ready.state, "ready");
  assert.equal(ready.bot.sessionId, "bot-session-1");

  // A ready registration without an openable session is a registration fault,
  // never a reason to create another Bot.
  const missing = normalizeBotState({ ok: true, state: "ready", bot: { id: "default" } });
  assert.equal(missing.state, "invalid");
  assert.equal(missing.bot.sessionId, "");

  for (const state of ["archived", "invalid"]) {
    assert.equal(normalizeBotState({ ok: true, state, bot: bot() }).state, state);
  }

  assertApiError(() => normalizeBotState({ ok: true, state: "mystery" }), "invalid-response");
  assertApiError(() => normalizeBotState({ ok: true }), "invalid-response");
  assert.deepEqual(normalizeBotState({ ok: true, state: "none", bot: bot() }), { state: "none", bot: null });
  assertApiError(
    () => normalizeBotState({ ok: false, code: "PERSONAL_BOT_STORAGE_UNAVAILABLE", message: "closed" }),
    "PERSONAL_BOT_STORAGE_UNAVAILABLE",
  );
});

test("normalizes ensureBot outcomes", () => {
  const created = normalizeEnsureResult({
    ok: true,
    created: true,
    state: "ready",
    bot: bot(),
  });
  assert.equal(created.created, true);
  assert.equal(created.state, "ready");
  assert.equal(created.bot.sessionId, "bot-session-1");

  assertApiError(() => normalizeEnsureResult({ ok: true, state: "ready", bot: {} }), "invalid-response");
  assertApiError(() => normalizeEnsureResult({ ok: true, state: "none" }), "invalid-response");
  assertApiError(
    () => normalizeEnsureResult({ ok: false, code: "PERSONAL_BOT_FORBIDDEN", message: "nope" }),
    "PERSONAL_BOT_FORBIDDEN",
  );
  assertApiError(
    () => normalizeEnsureResult({ ok: true, state: "archived" }),
    "bot-archived",
  );
});

test("loadOnce shares one GET across the header and panel", async () => {
  const calls = [];
  const pending = deferred();
  const store = createBotStore({
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      return pending.promise;
    },
  });

  assert.equal(store.getSnapshot().phase, "idle");
  const first = store.loadOnce();
  const second = store.loadOnce();
  assert.equal(first, second);
  assert.equal(calls.length, 1);
  assert.equal(store.getSnapshot().phase, "loading");

  const call = calls[0];
  assert.equal(call.url, BOT_PATH);
  assert.equal(call.init.method, "GET");
  assert.equal(call.init.credentials, "same-origin");
  assert.equal(call.init.cache, "no-store");
  assert.equal(call.init.headers.accept, "application/json");
  assert.equal(Object.hasOwn(call.init, "body"), false);

  pending.resolve(response(200, { ok: true, state: "none" }));
  await Promise.all([first, second]);
  assert.equal(store.getSnapshot().phase, "ready");
  assert.equal(store.getSnapshot().state, "none");
  assert.equal(store.getSnapshot().bot, null);

  await store.loadOnce();
  assert.equal(calls.length, 1, "header must not refetch once the page has tried");
});

test("refresh is single-flight, then can start a fresh check", async () => {
  const calls = [];
  const first = deferred();
  const second = deferred();
  const store = createBotStore({
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      return calls.length === 1 ? first.promise : second.promise;
    },
  });

  const a = store.refresh();
  const b = store.refresh();
  assert.equal(a, b);
  assert.equal(calls.length, 1);
  assert.equal(store.getSnapshot().phase, "loading");

  first.resolve(response(200, { ok: true, state: "ready", bot: bot() }));
  await Promise.all([a, b]);
  assert.equal(store.getSnapshot().phase, "ready");
  assert.equal(store.getSnapshot().state, "ready");
  assert.equal(store.getSnapshot().bot.sessionId, "bot-session-1");

  const c = store.refresh();
  assert.equal(calls.length, 2);
  second.resolve(response(200, { ok: true, state: "none" }));
  await c;
  assert.equal(store.getSnapshot().state, "none");
});

test("ensure is single-flight, posts no body, and reuses a registered Bot", async () => {
  const calls = [];
  const pendingPost = deferred();
  const store = createBotStore({
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      if (init.method === "GET") return Promise.resolve(response(200, { ok: true, state: "none" }));
      return pendingPost.promise;
    },
  });
  await store.loadOnce();

  const first = store.ensure();
  assert.equal(store.getSnapshot().ensuring, true);
  const second = store.ensure();
  assert.equal(first, second);
  assert.equal(calls.filter((call) => call.init.method === "POST").length, 1);

  const post = calls.find((call) => call.init.method === "POST");
  assert.equal(post.url, ENSURE_PATH);
  assert.equal(post.init.credentials, "same-origin");
  assert.equal(post.init.cache, "no-store");
  assert.equal(Object.hasOwn(post.init, "body"), false);

  pendingPost.resolve(response(200, {
    ok: true,
    created: true,
    state: "ready",
    bot: bot(),
  }));
  await Promise.all([first, second]);

  assert.equal(store.getSnapshot().phase, "ready");
  assert.equal(store.getSnapshot().state, "ready");
  assert.equal(store.getSnapshot().ensuring, false);
  assert.equal(store.getSnapshot().bot.sessionId, "bot-session-1");

  const again = await store.ensure();
  assert.equal(again.state, "ready");
  assert.equal(calls.filter((call) => call.init.method === "POST").length, 1);
  assert.equal(isRegisteredBotSession(store.getSnapshot(), "bot-session-1"), true);
  assert.equal(isRegisteredBotSession(store.getSnapshot(), "another-session"), false);
});

test("ensure errors stay readable and a retry clears them", async () => {
  let posts = 0;
  const calls = [];
  const store = createBotStore({
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      if (init.method === "GET") return Promise.resolve(response(200, { ok: true, state: "none" }));
      posts += 1;
      if (posts === 1) {
        return Promise.resolve(response(200, {
          ok: false,
          code: "PERSONAL_BOT_STORAGE_UNAVAILABLE",
          message: "domain closed",
        }));
      }
      return Promise.resolve(response(200, {
        ok: true,
        created: true,
        state: "ready",
        bot: bot(),
      }));
    },
  });
  await store.loadOnce();

  const failed = await store.ensure();
  assert.equal(failed.ensuring, false);
  assert.equal(failed.state, "none");
  assert.equal(failed.ensureError.code, "PERSONAL_BOT_STORAGE_UNAVAILABLE");
  assert.equal(failed.ensureError.detail, "domain closed");
  assert.equal(errorMessageKey(failed.ensureError), "error.body.storage");
  assert.equal(derivePanelView(failed, { checked: true }).source, "ensure");
  assert.equal(derivePanelView(failed, { checked: true }).view, "error");

  const retried = await store.ensure();
  assert.equal(retried.ensureError, null);
  assert.equal(retried.state, "ready");
  assert.equal(retried.bot.sessionId, "bot-session-1");
  assert.equal(calls.filter((call) => call.init.method === "POST").length, 2);
});

test("a failed ensure survives refresh and retry goes through ensure again", async () => {
  let gets = 0;
  let posts = 0;
  const store = createBotStore({
    fetchImpl: (url, init) => {
      if (init.method === "GET") {
        gets += 1;
        return Promise.resolve(response(200, gets === 1
          ? { ok: true, state: "none" }
          : { ok: true, state: "ready", bot: bot("bot-after-error") }));
      }
      posts += 1;
      if (posts === 1) {
        return Promise.resolve(response(200, {
          ok: false,
          code: "PERSONAL_BOT_ONBOARDING_FAILED",
          message: "greeting failed",
        }));
      }
      return Promise.resolve(response(200, {
        ok: true,
        created: false,
        state: "ready",
        bot: bot("bot-after-error"),
      }));
    },
  });

  await store.refresh();
  assert.equal(store.getSnapshot().state, "none");
  const failed = await store.ensure();
  assert.ok(failed.ensureError);
  assert.equal(failed.ensureError.code, "PERSONAL_BOT_ONBOARDING_FAILED");

  // A later GET may discover the session that was created before onboarding
  // failed. That must not clear the failure or make the panel auto-open.
  const refreshed = await store.refresh();
  assert.equal(refreshed.state, "ready");
  assert.equal(refreshed.bot.sessionId, "bot-after-error");
  assert.equal(refreshed.ensureError, failed.ensureError);
  const view = derivePanelView(refreshed, { checked: true });
  assert.equal(view.view, "error");
  assert.equal(view.source, "ensure");

  // Retrying must POST ensure even though the current snapshot now says ready.
  const before = posts;
  const retried = await store.ensure();
  assert.equal(posts, before + 1);
  assert.equal(retried.ensureError, null);
  assert.equal(retried.state, "ready");
});

test("a denied GET becomes a readable load error, then retry succeeds", async () => {
  let gets = 0;
  const store = createBotStore({
    fetchImpl: (url, init) => {
      if (init.method === "GET") {
        gets += 1;
        if (gets === 1) {
          return Promise.resolve(response(403, { ok: false, code: "forbidden", message: "owner only" }));
        }
        return Promise.resolve(response(200, { ok: true, state: "none" }));
      }
      return Promise.reject(new Error("unexpected POST"));
    },
  });

  await store.refresh();
  let snapshot = store.getSnapshot();
  assert.equal(snapshot.phase, "error");
  assert.equal(snapshot.error.code, "forbidden");
  assert.equal(snapshot.error.status, 403);
  assert.equal(snapshot.error.detail, "owner only");
  assert.equal(errorMessageKey(snapshot.error), "error.body.forbidden");
  assert.deepEqual(
    derivePanelView(snapshot, { checked: true }),
    { view: "error", source: "load", error: snapshot.error },
  );

  await store.refresh();
  snapshot = store.getSnapshot();
  assert.equal(snapshot.phase, "ready");
  assert.equal(snapshot.state, "none");
  assert.equal(snapshot.error, null);
});

test("network and malformed responses surface as errors, not crashes", async () => {
  const offline = createBotStore({
    fetchImpl: () => Promise.reject(new TypeError("Failed to fetch")),
  });
  await offline.refresh();
  assert.equal(offline.getSnapshot().phase, "error");
  assert.equal(offline.getSnapshot().error.code, "network");
  assert.equal(errorMessageKey(offline.getSnapshot().error), "error.body.network");

  const malformed = createBotStore({
    fetchImpl: () => Promise.resolve(response(200, "not-json")),
  });
  await malformed.refresh();
  assert.equal(malformed.getSnapshot().phase, "error");
  assert.equal(malformed.getSnapshot().error.code, "invalid-response");
  assert.equal(errorMessageKey(malformed.getSnapshot().error), "error.body.invalidResponse");

  const missingRoute = createBotStore({
    fetchImpl: () => Promise.resolve(response(404, "missing")),
  });
  await missingRoute.refresh();
  assert.equal(missingRoute.getSnapshot().error.code, "http-404");
  assert.equal(errorMessageKey(missingRoute.getSnapshot().error), "error.body.hostUnavailable");
});

test("dispose stops publication and further implicit loads", async () => {
  const calls = [];
  const pending = deferred();
  const store = createBotStore({
    fetchImpl: (url, init) => {
      calls.push({ url, init });
      return pending.promise;
    },
  });
  let notifications = 0;
  store.subscribe(() => { notifications += 1; });
  const inFlight = store.refresh();
  assert.equal(notifications, 1);

  store.dispose();
  pending.resolve(response(200, { ok: true, state: "none" }));
  await inFlight;
  assert.equal(notifications, 1);
  assert.equal(store.getSnapshot().phase, "loading");

  await store.loadOnce();
  await store.refresh();
  assert.equal(calls.length, 1);
});

test("view selection maps every panel state", () => {
  const idle = {
    phase: "idle",
    state: null,
    bot: null,
    error: null,
    ensuring: false,
    ensureError: null,
  };
  assert.equal(derivePanelView(idle, { checked: false }).view, "loading");
  assert.equal(derivePanelView({ ...idle, phase: "loading" }, { checked: true }).view, "loading");
  assert.equal(
    derivePanelView({ ...idle, phase: "ready", state: "none" }, { checked: true }).view,
    "welcome",
  );
  assert.equal(
    derivePanelView({ ...idle, phase: "ready", state: "none", ensuring: true }, { checked: true }).source,
    "ensure",
  );
  assert.equal(
    derivePanelView({ ...idle, phase: "ready", state: "ready", bot: bot() }, { checked: true }).view,
    "opening",
  );
  assert.equal(
    derivePanelView({ ...idle, phase: "ready", state: "archived", bot: bot() }, { checked: true }).source,
    "archived",
  );
  assert.equal(
    derivePanelView({ ...idle, phase: "ready", state: "invalid" }, { checked: true }).source,
    "invalid",
  );
  const loadError = { ...idle, phase: "error", error: { code: "network" } };
  assert.equal(derivePanelView(loadError, { checked: true }).source, "load");
});

test("header identity requires the exact registered Bot Session, not the preset", () => {
  const ready = { phase: "ready", state: "ready", bot: { sessionId: "bot-session-1" } };
  assert.equal(isRegisteredBotSession(ready, "bot-session-1"), true);
  assert.equal(isRegisteredBotSession(ready, "regular-session"), false);
  assert.equal(isRegisteredBotSession(ready, undefined), false);
  assert.equal(isRegisteredBotSession({ ...ready, state: "archived" }, "bot-session-1"), false);
  assert.equal(isRegisteredBotSession({ ...ready, phase: "loading" }, "bot-session-1"), false);
  assert.equal(isRegisteredBotSession({ ...ready, phase: "error" }, "bot-session-1"), false);
  assert.equal(isRegisteredBotSession({ ...ready, state: "none", bot: null }, "bot-session-1"), false);
});

test("error messages cover transport, permission, model, and Bot-state failures", () => {
  const cases = [
    [{ code: "timeout" }, "error.body.timeout"],
    [{ code: "network" }, "error.body.network"],
    [{ code: "invalid-response" }, "error.body.invalidResponse"],
    [{ code: "http-404" }, "error.body.hostUnavailable"],
    [{ code: "unauthorized" }, "error.body.unauthorized"],
    [{ status: 401 }, "error.body.unauthorized"],
    [{ status: 403 }, "error.body.forbidden"],
    [{ code: "PERSONAL_BOT_FORBIDDEN" }, "error.body.forbidden"],
    [{ code: "PERSONAL_BOT_ONBOARDING_FAILED" }, "error.body.onboardingFailed"],
    [{ code: "bot-archived" }, "error.body.archived"],
    [{ code: "agent-preset/not-found" }, "error.body.preset"],
    [{ code: "agent-preset/invalid" }, "error.body.preset"],
    [{ code: "no-model" }, "error.body.noModel"],
    [{ code: "model/not-found" }, "error.body.noModel"],
    [{ code: "PERSONAL_BOT_INVALID_STATE" }, "error.body.invalid"],
    [{ code: "PERSONAL_BOT_STORAGE_UNAVAILABLE" }, "error.body.storage"],
    [{ code: "PERSONAL_BOT_PRESET_UNAVAILABLE" }, "error.body.preset"],
    [{ code: "PERSONAL_BOT_INTERNAL" }, "error.body.server"],
    [{ code: "something-else", status: 500 }, "error.body.server"],
    [{ code: "something-else" }, "error.body.generic"],
    [null, "error.body.generic"],
  ];
  for (const [error, expected] of cases) {
    assert.equal(errorMessageKey(error), expected, JSON.stringify(error));
    assert.ok(Object.hasOwn(zh, expected));
    assert.ok(Object.hasOwn(en, expected));
  }
});

test("panel error copy is locale-only and never includes Host messages", () => {
  const t = (key) => `T(${key})`;
  const storage = describePanelError({
    view: "error",
    source: "ensure",
    error: {
      code: "PERSONAL_BOT_STORAGE_UNAVAILABLE",
      detail: "Host says: domain closed",
    },
  }, t);
  assert.deepEqual(Object.keys(storage).sort(), ["body", "code", "retryLabel", "title"]);
  assert.equal(storage.title, "T(error.ensure.title)");
  assert.equal(storage.body, "T(error.body.storage)");
  assert.equal(storage.retryLabel, "T(error.retry)");
  assert.equal(storage.code, "PERSONAL_BOT_STORAGE_UNAVAILABLE");
  assert.equal(JSON.stringify(storage).includes("domain closed"), false);
  assert.equal("detail" in storage, false);

  const archived = describePanelError({ view: "error", source: "archived", error: null }, t);
  assert.equal(archived.title, "T(error.archived.title)");
  assert.equal(archived.body, "T(error.archived.body)");
  assert.equal(archived.retryLabel, "T(error.recheck)");
  assert.equal("detail" in archived, false);

  const invalid = describePanelError({ view: "error", source: "invalid", error: null }, t);
  assert.equal(invalid.title, "T(error.invalid.title)");
  assert.equal(invalid.body, "T(error.invalid.body)");
  assert.equal(invalid.retryLabel, "T(error.recheck)");

  const archivedEnsure = describePanelError({
    view: "error",
    source: "ensure",
    error: { code: "PERSONAL_BOT_BOT_ARCHIVED", detail: "host text" },
  }, t);
  assert.equal(archivedEnsure.title, "T(error.archived.title)");
  assert.equal(archivedEnsure.body, "T(error.body.archived)");
  assert.equal(archivedEnsure.retryLabel, "T(error.recheck)");
  assert.equal(JSON.stringify(archivedEnsure).includes("host text"), false);
});

test("loadCharacterStatus publishes the host and results and keeps the last good answer on failure", async () => {
  let fail = false;
  let statusCalls = 0;
  const fetchImpl = (url) => {
    if (url.endsWith("/status")) {
      statusCalls += 1;
      if (fail) return Promise.resolve(response(500, { ok: false, code: "PERSONAL_BOT_INTERNAL" }));
      return Promise.resolve(response(200, {
        ok: true,
        host: { hostname: "studio.local", platform: "darwin" },
        results: [{ taskId: "t1", state: "completed", resultText: { text: "done", truncated: false } }],
      }));
    }
    return Promise.resolve(response(200, { ok: true, state: "none" }));
  };
  const store = createBotStore({ fetchImpl });
  assert.equal(store.getSnapshot().characterPhase, "idle");
  assert.equal(store.getSnapshot().character, null);

  const [first, second] = await Promise.all([store.loadCharacterStatus(), store.loadCharacterStatus()]);
  assert.equal(first, second);
  assert.equal(statusCalls, 1, "concurrent reads share one request");
  assert.equal(store.getSnapshot().characterPhase, "ready");
  assert.equal(store.getSnapshot().character.host.hostname, "studio.local");
  assert.equal(store.getSnapshot().character.results[0].resultText, "done");

  fail = true;
  await store.loadCharacterStatus();
  assert.equal(store.getSnapshot().characterPhase, "error");
  assert.equal(store.getSnapshot().character.results[0].taskId, "t1");
  // Consecutive failures are counted so a poller can stop; a success resets.
  assert.equal(store.getSnapshot().characterFailures, 1);
  await store.loadCharacterStatus();
  assert.equal(store.getSnapshot().characterFailures, 2);
  fail = false;
  await store.loadCharacterStatus();
  assert.equal(store.getSnapshot().characterFailures, 0);
  assert.equal(store.getSnapshot().characterPhase, "ready");

  store.dispose();
  assert.equal(await store.loadCharacterStatus(), store.getSnapshot());
});
