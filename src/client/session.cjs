"use strict";

const {
  BOT_SESSION_SOURCE,
  BOT_SESSION_WAIT_MS,
} = require("./constants.cjs");

function attachError(code, detail = "") {
  return Object.freeze({
    code,
    status: undefined,
    detail: typeof detail === "string" ? detail : "",
  });
}

function hasSession(sessions, sessionId) {
  const snapshot = sessions?.list?.getSnapshot?.();
  return Boolean(snapshot && snapshot.byId && Object.prototype.hasOwnProperty.call(snapshot.byId, sessionId));
}

/**
 * Wait until the public Client Session catalog contains sessionId. The caller
 * may already have listed it; otherwise one public refresh is requested and
 * the catalog subscription drives the rest of the bounded wait.
 * @param {object} sessions public ctx.sessions
 * @param {string} sessionId Bot Session id
 * @param {{waitMs?: number, signal?: AbortSignal}} [options]
 * @returns {Promise<{ok: true} | {ok: false, reason: string}>}
 */
function waitForSessionInList(sessions, sessionId, options = {}) {
  const waitMs = typeof options.waitMs === "number" ? options.waitMs : BOT_SESSION_WAIT_MS;
  const signal = options.signal;
  const list = sessions && sessions.list;
  if (!list || typeof list.getSnapshot !== "function" || typeof list.subscribe !== "function") {
    return Promise.resolve({ ok: false, reason: "unavailable" });
  }
  if (hasSession(sessions, sessionId)) return Promise.resolve({ ok: true });
  if (signal && signal.aborted) return Promise.resolve({ ok: false, reason: "aborted" });

  return new Promise((resolve) => {
    let settled = false;
    let timer;
    let unsubscribe = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (unsubscribe) {
        try { unsubscribe(); } catch {}
        unsubscribe = null;
      }
      if (timer !== undefined) clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const check = () => {
      if (hasSession(sessions, sessionId)) finish({ ok: true });
    };
    const onAbort = () => finish({ ok: false, reason: "aborted" });

    try {
      unsubscribe = list.subscribe(check);
    } catch {
      finish({ ok: false, reason: "unavailable" });
      return;
    }
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), waitMs);
    check();
    if (settled) return;
    try {
      const refreshed = typeof sessions.refresh === "function" ? sessions.refresh() : undefined;
      if (refreshed && typeof refreshed.then === "function") refreshed.catch(() => {});
    } catch {
      // The catalog may still deliver the session through its live stream.
    }
  });
}

/**
 * Retain one Bot Session for a chat panel. The controller exposes only public
 * states (loading/chat/error), keeps the reference until it is recreated or
 * disposed, and releases it exactly once.
 * @param {object} options
 * @param {object} options.sessions public ctx.sessions
 * @param {string} options.sessionId Bot Session identity
 * @param {(state: object) => void} options.onState state callback
 * @param {number} [options.waitMs] catalog wait limit
 */
function createSessionAttachment(options) {
  const {
    sessions,
    sessionId,
    onState,
    waitMs = BOT_SESSION_WAIT_MS,
  } = options;
  const abort = new AbortController();
  let disposed = false;
  let released = false;
  let reference = null;
  let unsubscribeFace = null;

  const emit = (state) => {
    if (disposed || typeof onState !== "function") return;
    onState(Object.freeze({ sessionId, ...state }));
  };

  const releaseOnce = () => {
    if (released) return;
    released = true;
    const held = reference;
    reference = null;
    if (held && typeof held.release === "function") {
      try { held.release(); } catch {}
    }
  };

  const stopFace = () => {
    if (!unsubscribeFace) return;
    try { unsubscribeFace(); } catch {}
    unsubscribeFace = null;
  };

  const fail = (code, detail = "", snapshot) => {
    stopFace();
    emit({
      phase: "error",
      error: attachError(code, detail),
      ...(snapshot === undefined ? {} : { snapshot }),
    });
  };

  async function run() {
    emit({ phase: "loading" });
    let found;
    try {
      found = await waitForSessionInList(sessions, sessionId, {
        waitMs,
        signal: abort.signal,
      });
    } catch {
      if (!disposed) fail("session-list-timeout");
      return;
    }
    if (disposed) return;
    if (!found.ok) {
      if (found.reason !== "aborted") fail("session-list-timeout");
      return;
    }

    let held;
    try {
      held = sessions.retain(sessionId, {
        source: BOT_SESSION_SOURCE,
        facets: { conversation: true },
      });
    } catch (error) {
      fail("session-retain-failed", error instanceof Error ? error.message : String(error));
      return;
    }
    if (!held || typeof held.release !== "function") {
      fail("session-retain-failed");
      return;
    }
    reference = held;
    if (disposed) {
      releaseOnce();
      return;
    }

    try {
      await held.ready;
    } catch (error) {
      if (!disposed) fail("session-open-failed", error instanceof Error ? error.message : String(error));
      return;
    }
    if (disposed) return;

    let face;
    try {
      face = held.binding.session;
    } catch (error) {
      fail("session-open-failed", error instanceof Error ? error.message : String(error));
      return;
    }
    if (!face) {
      fail("session-open-failed");
      return;
    }
    let lastSignature = "";
    const applyFace = () => {
      if (disposed) return;
      let snapshot;
      try {
        snapshot = face.getSnapshot();
      } catch (error) {
        fail("session-open-failed", error instanceof Error ? error.message : String(error));
        return;
      }
      const signature = `${snapshot.openState}|${snapshot.removed ? "1" : "0"}|${snapshot.running ? "1" : "0"}`;
      if (signature === lastSignature) return;
      lastSignature = signature;
      if (snapshot.removed) {
        fail("session-removed", "", snapshot);
        return;
      }
      if (snapshot.openState === "error") {
        const detail = snapshot.openError && typeof snapshot.openError.message === "string"
          ? snapshot.openError.message
          : "";
        fail("session-open-failed", detail, snapshot);
        return;
      }
      if (snapshot.openState === "open") {
        emit({ phase: "chat", reference: held, snapshot });
        return;
      }
      emit({ phase: "loading", snapshot });
    };
    try {
      unsubscribeFace = face.subscribe(applyFace);
    } catch (error) {
      fail("session-open-failed", error instanceof Error ? error.message : String(error));
      return;
    }
    applyFace();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    try { abort.abort(); } catch {}
    stopFace();
    releaseOnce();
  }

  void run();
  return { dispose };
}

module.exports = {
  waitForSessionInList,
  createSessionAttachment,
};
