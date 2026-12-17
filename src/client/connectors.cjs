"use strict";

// The Bot platform's own connectors, read and written through the plugin's
// own routes. Nothing here reaches another plugin.

/** `string | { en, [locale]: string }` as the current language's text. */
function localized(text, lang) {
  if (typeof text === "string") return text;
  if (!text || typeof text !== "object") return "";
  if (typeof text[lang] === "string") return text[lang];
  return typeof text.en === "string" ? text.en : "";
}

async function request(fetchImpl, path, body) {
  const response = await fetchImpl(path, body === undefined
    ? { method: "GET", credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } }
    : {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || data.ok === false) {
    throw new Error(data && typeof data.message === "string" ? data.message : `request failed (${response.status})`);
  }
  return data;
}

function viewOf(connector, lang) {
  const fields = Array.isArray(connector.fields) ? connector.fields : [];
  return Object.freeze({
    id: connector.id,
    name: localized(connector.name, lang),
    description: localized(connector.description, lang),
    guide: localized(connector.guide, lang),
    fields: Object.freeze(fields.map((field) => Object.freeze({
      key: field.key,
      label: localized(field.label, lang),
      secret: field.secret === true,
      required: field.required === true,
      boolean: field.boolean === true,
      placeholder: typeof field.placeholder === "string" ? field.placeholder : "",
    }))),
    configured: connector.configured === true,
    status: typeof connector.status === "string" ? connector.status : "untested",
    message: typeof connector.message === "string" ? connector.message : null,
    values: connector.values && typeof connector.values === "object" ? connector.values : {},
  });
}

/**
 * @param {object} options
 * @param {(input: string, init?: object) => Promise<{ok: boolean, status: number, json: () => Promise<any>}>} options.fetchImpl
 * @param {() => string} options.language
 */
function createConnectorsController({ fetchImpl, language }) {
  const listeners = new Set();
  let state = Object.freeze({ phase: "idle", connectors: Object.freeze([]), busy: null, error: null });
  let started = false;

  function publish(change) {
    state = Object.freeze({ ...state, ...change });
    for (const listener of [...listeners]) listener();
  }

  async function load() {
    publish({ phase: "loading", error: null });
    try {
      const data = await request(fetchImpl, "/api/personal-bot/connectors");
      const lang = language();
      publish({ phase: "ready", connectors: Object.freeze((Array.isArray(data.connectors) ? data.connectors : []).map((connector) => viewOf(connector, lang))) });
    } catch {
      publish({ phase: "error" });
    }
  }

  async function change(id, path, body) {
    publish({ busy: id, error: null });
    try {
      const data = await request(fetchImpl, path, body);
      const next = viewOf(data.connector, language());
      const known = state.connectors.some((connector) => connector.id === next.id);
      publish({
        phase: "ready",
        busy: null,
        error: null,
        connectors: Object.freeze(known ? state.connectors.map((connector) => (connector.id === next.id ? next : connector)) : [...state.connectors, next]),
      });
      return { ok: true, connector: next };
    } catch (error) {
      const message = error && typeof error.message === "string" ? error.message : "request failed";
      publish({ busy: null, error: Object.freeze({ message }) });
      return { ok: false, message };
    }
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() {
      if (started) return;
      started = true;
      void load();
    },
    reload: load,
    /** When the Host code was loaded, to compare with this bundle's build time. */
    version: async () => {
      const data = await request(fetchImpl, "/api/personal-bot/version");
      return { hostBootedAt: Number(data.hostBootedAt) };
    },
    save: (id, config) => change(id, "/api/personal-bot/connectors/save", { id, config }),
    test: (id) => change(id, "/api/personal-bot/connectors/test", { id }),
    remove: (id) => change(id, "/api/personal-bot/connectors/remove", { id }),
  };
}

module.exports = {
  createConnectorsController,
  localized,
};
