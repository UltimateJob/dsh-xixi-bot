"use strict";

const { API_ROOT, BOT_PATH, ENSURE_PATH, STATUS_PATH } = require("./constants.cjs");
const { createNotices } = require("./notices.cjs");
const { normalizeCharacterStatus } = require("./detail-model.cjs");

const DEFAULT_TIMEOUT_MS = 15000;
const ENSURE_TIMEOUT_MS = 60000;
const VALID_STATES = new Set(["none", "ready", "archived", "invalid"]);

/**
 * Error shape carried by the Client state store. `detail` is an optional
 * server-provided message kept for internal diagnostics only: it may be in a
 * different language from the UI and must never be rendered. All visible
 * error copy comes from the Client locale.
 */
class PersonalBotApiError extends Error {
  constructor(code, info = {}) {
    super(typeof info.message === "string" && info.message ? info.message : (code || "personal-bot-request-failed"));
    this.name = "PersonalBotApiError";
    this.code = typeof code === "string" && code ? code : "request-failed";
    this.status = typeof info.status === "number" ? info.status : undefined;
    this.detail = typeof info.message === "string" ? info.message : "";
    if (info.cause !== undefined) this.cause = info.cause;
  }
}

function apiErrorFromBody(body) {
  const code = typeof body.code === "string" && body.code ? body.code : "request-failed";
  const message = typeof body.message === "string" ? body.message : "";
  return new PersonalBotApiError(code, { message });
}

/** Convert any thrown value into the plain, frozen record stored in snapshots. */
function toUiError(error, fallbackCode = "operation-failed") {
  if (error instanceof PersonalBotApiError) {
    return Object.freeze({
      code: error.code,
      status: error.status,
      detail: error.detail || "",
    });
  }
  let code = fallbackCode;
  if (error && typeof error === "object" && typeof error.code === "string" && error.code) code = error.code;
  const detail = error && typeof error === "object" && typeof error.message === "string"
    ? error.message
    : "";
  return Object.freeze({ code, status: undefined, detail });
}

function normalizeBot(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return Object.freeze({
    id: typeof raw.id === "string" && raw.id ? raw.id : "default",
    name: typeof raw.name === "string" ? raw.name : "",
    avatarKey: typeof raw.avatarKey === "string" ? raw.avatarKey : "",
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId : "",
    workspaceId: typeof raw.workspaceId === "string" ? raw.workspaceId : "",
  });
}

function normalizeBotState(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new PersonalBotApiError("invalid-response");
  }
  if (body.ok === false) throw apiErrorFromBody(body);
  const state = body.state;
  if (typeof state !== "string" || !VALID_STATES.has(state)) {
    throw new PersonalBotApiError("invalid-response");
  }
  const bot = normalizeBot(body.bot);
  if (state === "ready" && (!bot || !bot.sessionId)) {
    // A registered Bot without an openable session is a registration problem,
    // not a transport error, and must not silently create a second Bot.
    return Object.freeze({ state: "invalid", bot });
  }
  return Object.freeze({ state, bot: state === "none" ? null : bot });
}

function normalizeEnsureResult(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new PersonalBotApiError("invalid-response");
  }
  if (body.ok === false) throw apiErrorFromBody(body);
  const state = body.state;
  if (state === "ready") {
    const bot = normalizeBot(body.bot);
    if (!bot || !bot.sessionId) throw new PersonalBotApiError("invalid-response");
    return Object.freeze({ state: "ready", created: body.created === true, bot });
  }
  if (state === "archived" || state === "invalid") {
    throw new PersonalBotApiError("bot-" + state, {
      message: typeof body.message === "string" ? body.message : "",
    });
  }
  throw new PersonalBotApiError("invalid-response");
}

async function requestJson(fetchImpl, path, options = {}) {
  const timeoutMs = typeof options.timeoutMs === "number" ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  const method = options.method || "GET";
  if (typeof fetchImpl !== "function") throw new PersonalBotApiError("network");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    try {
      response = await fetchImpl(path, {
        method,
        ...(options.body ? { body: options.body } : {}),
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json", ...(options.headers || {}) },
        signal: controller.signal,
      });
    } catch (error) {
      if (error && error.name === "AbortError") throw new PersonalBotApiError("timeout");
      throw new PersonalBotApiError("network", { cause: error });
    }

    let text = "";
    try {
      text = await response.text();
    } catch (error) {
      if (error && error.name === "AbortError") throw new PersonalBotApiError("timeout");
      throw new PersonalBotApiError("network", { cause: error });
    }

    let parsed;
    let parsedOk = false;
    if (text) {
      try {
        parsed = JSON.parse(text);
        parsedOk = true;
      } catch {
        parsedOk = false;
      }
    }

    if (!response.ok) {
      const code = parsedOk && parsed && typeof parsed.code === "string" && parsed.code
        ? parsed.code
        : "http-" + response.status;
      const detail = parsedOk && parsed && typeof parsed.message === "string" ? parsed.message : "";
      throw new PersonalBotApiError(code, { status: response.status, message: detail });
    }
    if (!parsedOk || !parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new PersonalBotApiError("invalid-response", { status: response.status });
    }
    if (parsed.ok === false) throw apiErrorFromBody(parsed);
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

function initialBotSnapshot() {
  return Object.freeze({
    phase: "idle",
    state: null,
    bot: null,
    error: null,
    ensuring: false,
    ensureError: null,
    character: null,
    characterPhase: "idle",
    characterFailures: 0,
  });
}

/**
 * Shared Bot-state cache for the sidebar panel and the Conversation header.
 * `loadOnce` lets the header ask once per page; `refresh` is the explicit
 * user-level check; `ensure` is idempotent and single-flight.
 */
function createBotStore(options = {}) {
  const fetchImpl = options.fetchImpl
    || (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);

  let snapshot = initialBotSnapshot();
  let disposed = false;
  let loadStarted = false;
  let inflightLoad = null;
  let inflightEnsure = null;
  let inflightCharacter = null;
  let stateEpoch = 0;
  const listeners = new Set();

  function getSnapshot() {
    return snapshot;
  }

  function subscribe(listener) {
    if (disposed || typeof listener !== "function") return () => {};
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  function publish(patch) {
    if (disposed) return;
    snapshot = Object.freeze({ ...snapshot, ...patch });
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        console.error("dsh-xixi-bot: bot state listener failed", error);
      }
    }
  }

  function refresh() {
    if (disposed) return Promise.resolve(snapshot);
    if (inflightLoad) return inflightLoad;
    // A failed ensure stays visible until the user retries ensure. A GET that
    // now sees the created session must not silently clear that failure and
    // let the panel auto-open a session whose onboarding/creation step failed.
    publish({ phase: "loading", error: null });
    const epoch = stateEpoch;
    const request = (async () => {
      try {
        const body = await requestJson(fetchImpl, BOT_PATH, { method: "GET" });
        if (disposed || stateEpoch !== epoch) return snapshot;
        const normalized = normalizeBotState(body);
        publish({
          phase: "ready",
          state: normalized.state,
          bot: normalized.bot,
          error: null,
        });
      } catch (error) {
        if (disposed || stateEpoch !== epoch) return snapshot;
        publish({ phase: "error", error: toUiError(error, "load-failed") });
      } finally {
        inflightLoad = null;
      }
      return snapshot;
    })();
    inflightLoad = request;
    return request;
  }

  /** Implicit load used by the Conversation header; at most one per page. */
  function loadOnce() {
    if (disposed) return Promise.resolve(snapshot);
    if (inflightLoad) return inflightLoad;
    if (loadStarted || snapshot.phase !== "idle") return Promise.resolve(snapshot);
    loadStarted = true;
    return refresh();
  }

  /** POST ensureBot. Repeated/concurrent calls share one request. */
  function ensure() {
    if (disposed) return Promise.resolve(snapshot);
    if (inflightEnsure) return inflightEnsure;
    if (
      snapshot.phase === "ready"
      && snapshot.state === "ready"
      && snapshot.bot
      && snapshot.bot.sessionId
      && !snapshot.ensureError
    ) {
      return Promise.resolve(snapshot);
    }
    publish({ ensuring: true, ensureError: null });
    const request = (async () => {
      try {
        const body = await requestJson(fetchImpl, ENSURE_PATH, {
          method: "POST",
          timeoutMs: ENSURE_TIMEOUT_MS,
        });
        if (disposed) return snapshot;
        const normalized = normalizeEnsureResult(body);
        stateEpoch += 1;
        publish({
          ensuring: false,
          phase: "ready",
          state: "ready",
          bot: normalized.bot,
          error: null,
          ensureError: null,
        });
      } catch (error) {
        if (disposed) return snapshot;
        publish({
          ensuring: false,
          ensureError: toUiError(error, "ensure-failed"),
        });
      } finally {
        inflightEnsure = null;
      }
      return snapshot;
    })();
    inflightEnsure = request;
    return request;
  }

  /**
   * Quiet re-read for a panel that already shows a chat. It never publishes a
   * loading phase and never replaces a visible failure, so an unchanged answer
   * costs one render and a changed Bot Session re-attaches the panel.
   */
  function recheck() {
    if (disposed) return Promise.resolve(snapshot);
    const epoch = stateEpoch;
    return (async () => {
      try {
        const body = await requestJson(fetchImpl, BOT_PATH, { method: "GET" });
        if (disposed || stateEpoch !== epoch) return snapshot;
        const normalized = normalizeBotState(body);
        publish({ state: normalized.state, bot: normalized.bot });
      } catch (error) {
        // The open chat stays as it is; the next trigger retries.
      }
      return snapshot;
    })();
  }

  /**
   * Read the character panel's data (the machine the Bot runs on and the task
   * results it received). It never shows a loading phase and keeps the last
   * good answer when a later read fails.
   */
  function loadCharacterStatus() {
    if (disposed) return Promise.resolve(snapshot);
    if (inflightCharacter) return inflightCharacter;
    const epoch = stateEpoch;
    const request = (async () => {
      try {
        const body = await requestJson(fetchImpl, STATUS_PATH, { method: "GET" });
        if (disposed || stateEpoch !== epoch) return snapshot;
        publish({ character: normalizeCharacterStatus(body), characterPhase: "ready", characterFailures: 0 });
      } catch (error) {
        if (disposed || stateEpoch !== epoch) return snapshot;
        // Count consecutive failures so a caller that polls can stop.
        publish({ characterPhase: "error", characterFailures: (snapshot.characterFailures || 0) + 1 });
      } finally {
        inflightCharacter = null;
      }
      return snapshot;
    })();
    inflightCharacter = request;
    return request;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    listeners.clear();
    inflightLoad = null;
    inflightEnsure = null;
    inflightCharacter = null;
  }

  return {
    getSnapshot,
    notices: createNotices(() => requestJson(fetchImpl, API_ROOT + "/notices", { timeoutMs: 8000 }), publish),
    subscribe,
    refresh,
    recheck,
    loadOnce,
    loadCharacterStatus,
    ensure,
    dispose,
  };
}

/** True only for the exact registered Bot Session; never based on preset alone. */
function isRegisteredBotSession(snapshot, sessionId) {
  return Boolean(
    snapshot
    && snapshot.phase === "ready"
    && snapshot.state === "ready"
    && snapshot.bot
    && typeof sessionId === "string"
    && sessionId
    && snapshot.bot.sessionId === sessionId,
  );
}

/**
 * Pure view selection for the main panel. Returned `view` values are also the
 * stable `data-personal-bot-state` attribute values used by UI verification.
 */
function derivePanelView(snapshot, options = {}) {
  const checked = options.checked !== false;
  if (!checked || snapshot.phase === "idle" || snapshot.phase === "loading") {
    return { view: "loading", source: "load", error: null };
  }
  if (snapshot.ensureError) return { view: "error", source: "ensure", error: snapshot.ensureError };
  if (snapshot.phase === "error") return { view: "error", source: "load", error: snapshot.error };
  if (snapshot.state === "archived") return { view: "error", source: "archived", error: null };
  if (snapshot.state === "invalid") return { view: "error", source: "invalid", error: null };
  if (snapshot.ensuring) return { view: "opening", source: "ensure", error: null };
  if (snapshot.state === "ready") return { view: "opening", source: "open", error: null };
  if (snapshot.state === "none") return { view: "welcome", source: "none", error: null };
  return { view: "error", source: "load", error: snapshot.error || null };
}

/** Map an error record to its localized body key. */
function errorMessageKey(error) {
  if (!error || typeof error !== "object") return "error.body.generic";
  const code = typeof error.code === "string" ? error.code.toLowerCase() : "";
  const status = typeof error.status === "number" ? error.status : undefined;

  if (code.includes("session-list")) return "error.body.sessionSync";
  if (code.includes("session-removed")) return "error.body.sessionRemoved";
  if (code.includes("session-open") || code.includes("session-retain")) return "error.body.sessionOpen";
  if (code === "timeout" || code === "aborted") return "error.body.timeout";
  if (code === "network") return "error.body.network";
  if (code === "invalid-response") return "error.body.invalidResponse";
  if (status === 401 || code.includes("unauthorized")) return "error.body.unauthorized";
  if (
    status === 403
    || code.includes("forbidden")
    || code.includes("permission")
  ) return "error.body.forbidden";
  if (code.includes("onboarding")) return "error.body.onboardingFailed";
  if (code.includes("archived")) return "error.body.archived";
  if (code.includes("preset")) return "error.body.preset";
  if (code.includes("model") || code.includes("provider") || code.includes("llm")) {
    return "error.body.noModel";
  }
  if (code.includes("invalid")) return "error.body.invalid";
  if (code.includes("storage")) return "error.body.storage";
  if (code === "http-404") return "error.body.hostUnavailable";
  if (code.includes("internal") || code.includes("server")) return "error.body.server";
  if (status !== undefined && status >= 500) return "error.body.server";
  return "error.body.generic";
}

/**
 * Localized copy for the main panel's error state. Only locale-derived text
 * and a machine code leave this function: the Host's raw `message` stays in
 * the internal error record (it may be English while the UI is Chinese) and
 * is deliberately never rendered.
 */
function describePanelError(view, t) {
  if (view.source === "archived") {
    return {
      title: t("error.archived.title"),
      body: t("error.archived.body"),
      retryLabel: t("error.recheck"),
      code: "archived",
    };
  }
  if (view.source === "invalid") {
    return {
      title: t("error.invalid.title"),
      body: t("error.invalid.body"),
      retryLabel: t("error.recheck"),
      code: "invalid",
    };
  }
  const error = view.error || null;
  const bodyKey = error ? errorMessageKey(error) : "error.body.generic";
  const archivedLike = bodyKey === "error.body.archived";
  const invalidLike = bodyKey === "error.body.invalid";
  let titleKey;
  if (archivedLike) titleKey = "error.archived.title";
  else if (invalidLike) titleKey = "error.invalid.title";
  else if (view.source === "ensure") titleKey = "error.ensure.title";
  else if (view.source === "open" || view.source === "attach") titleKey = "error.open.title";
  else titleKey = "error.load.title";
  return {
    title: t(titleKey),
    body: t(bodyKey),
    retryLabel: archivedLike || invalidLike ? t("error.recheck") : t("error.retry"),
    code: error && error.code ? error.code : view.source,
  };
}

module.exports = {
  PersonalBotApiError,
  initialBotSnapshot,
  normalizeBot,
  normalizeBotState,
  normalizeEnsureResult,
  requestJson,
  createBotStore,
  isRegisteredBotSession,
  derivePanelView,
  errorMessageKey,
  describePanelError,
  toUiError,
  BOT_PATH,
  ENSURE_PATH,
  STATUS_PATH,
};
