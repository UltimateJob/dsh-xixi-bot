"use strict";

const { requestJson } = require("./store.cjs");

// Render requests as plain text. Show every submitted value, including
// unknown fields, without letting message content create HTML controls.
const labels = new Set(["window", "type", "key", "target", "text", "title", "to", "subject", "receive_id", "touser", "project", "description", "body", "repo", "owner", "send_mail", "send_message", "create_issue", "save", "remove"]);

function confirmationFields(item, t) {
  try {
    const body = JSON.parse(item.body);
    return Object.entries(body).map(([key, value]) => {
      if (t && body.type === "scroll" && key === "delta" && Number.isInteger(value) && value !== 0) {
        const detail = t(value > 0 ? "cloud.down" : "cloud.up").replace("{n}", String(Math.abs(value)));
        return [t("cloud.wheel"), detail + " (" + value + ")"];
      }
      return [key, typeof value === "string" ? value : JSON.stringify(value)];
    });
  } catch {
    return [["text", item.body]];
  }
}

function createPersonalControls(React) {
  const { createElement: h, useState, useEffect, useRef } = React;

  const Plans = require("./plans.cjs").createPlans(React);

  function usePersonal(enabled) {
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const epoch = useRef(0);
    const installing = useRef(false);

    async function request(change, background = false) {
      if (pending.current || typeof window === "undefined" || !window.fetch) return false;
      if (change && ["takeover", "cloud"].includes(change.action)) {
        change = { cloudSession: data?.cloudSession, ...change };
        if (change.action === "takeover") change = { cloudControl: data?.cloudControl, ...change };
      }
      const id = ++epoch.current;
      if (change) {
        pending.current = true;
        setBusy(true);
      }
      try {
        const payload = await requestJson(window.fetch.bind(window), "/api/personal-bot/personal", change ? {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(change),
        } : {});
        if (id !== epoch.current) return false;
        const job = payload.cloudSetup?.job;
        installing.current = job && !["done", "error"].includes(job.stage);
        setData(payload);
        // A healthy background read says nothing about the last write.
        setError(previous => background && previous === "change" ? previous : false);
        return true;
      } catch {
        if (id === epoch.current) setError(previous => change || previous === "change" ? "change" : "read");
        return false;
      } finally {
        if (change) {
          pending.current = false;
          setBusy(false);
        }
      }
    }

    useEffect(() => {
      if (!enabled || typeof window === "undefined" || !window.setInterval) return;
      let closed = false;
      let timer;
      async function refresh() {
        await request(null, true);
        if (!closed) timer = window.setTimeout(refresh, installing.current ? 1200 : 5000);
      }
      void refresh();
      // Recheck immediately on reconnect without starting another timer chain.
      const online = () => { if (!closed) void request(null, true); };
      window.addEventListener?.("online", online);
      return () => {
        closed = true;
        window.removeEventListener?.("online", online);
        epoch.current++;
        window.clearTimeout(timer);
      };
    }, [enabled]);
    return { data, busy, error, request };
  }

  function Controls({ t, state, page }) {
    const { data, busy, error, request } = state;
    const [draft, setDraft] = useState(null);
    const [saved, setSaved] = useState(null);
    const action = (key, run, primary = false) => h("button", {
      type: "button", className: primary ? "dpb-personal__primary" : "dpb-char__row-button",
      disabled: busy, onClick: run,
    }, t("plan." + key));
    const note = value => h("p", { className: "dpb-char__note" }, value);
    const heading = key => h("h3", { className: "dpb-char__section-title" }, t("plan." + key));
    const section = (...children) => h("section", { className: "dpb-char__section dpb-personal" }, ...children);
    const alert = error ? h("p", { role: "alert", className: "dpb-char__note dpb-char__note--error" },
      t(error === "change" ? "plan.changeUnconfirmed" : "plan.error"), " ", action("refresh", () => request())) : null;
    if (!data) return alert || note(t("detail.results.loading"));
    if (page === "settings") {
      const changed = draft !== null && draft.text !== data.preferences;
      const conflict = changed && draft.revision !== data.preferencesRevision;
      return h(React.Fragment, null, alert, section(
        h("div", { className: "dpb-char__section-head" },
          heading("preferences"),
          saved === data.preferences && saved !== null ? h("span", { role: "status", className: "dpb-char__note" }, t("plan.saved")) : null),
        h("textarea", { rows: 3, maxLength: 2000, "aria-label": t("plan.preferences"),
          disabled: busy && changed, value: draft?.text ?? data.preferences, placeholder: t("plan.example"),
          onChange: e => {
            const text = e.target.value;
            setDraft(text === data.preferences ? null : { text, revision: draft ? draft.revision : data.preferencesRevision });
            setSaved(null);
          } }),
        conflict ? h("div", { role: "alert" },
          note(t("plan.preferencesChanged")),
          h("p", { className: "dpb-char__note", style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } },
            data.preferences || t("plan.preferencesEmpty")),
          h("div", { className: "dpb-char__section-head" },
            action("useLatest", () => setDraft(null)),
            action("keepDraft", () => setDraft({ ...draft, revision: data.preferencesRevision })))) :
        changed ? h("div", { className: "dpb-char__section-head" },
          note(t("plan.hint")),
          action("save", async () => {
            const change = { action: "preferences", text: draft.text };
            if (draft.revision !== undefined) change.preferencesRevision = draft.revision;
            if (await request(change)) {
              setDraft(null);
              setSaved(draft.text.trim());
            }
          }, true)) : null,
      ));
    }
    if (page === "plans") return h(React.Fragment, null, alert, h(Plans, { t, state }));
    // A mounted desktop tool alone does not mean Xixi is using it.
    const events = data.desktop?.timeline || [];
    const latest = events.slice().reverse().find(row => row.kind === "observe");
    const last = events[events.length - 1];
    const recent = !data.desktop?.paused && last && (last.kind === "observe" || last.kind === "commit")
      && Date.now() - last.at < 120000;
    return h(React.Fragment, null, alert,
      data.requests.length ? section(heading("confirm"), note(t("plan.timeout")),
        data.requests.map(item => h("div", { key: item.id, "data-notice": item.noticeId, className: "dpb-personal__item" },
          h("strong", null, item.title.split(" · ").map(part => labels.has(part) ? t("field." + part) : part).join(" · ")),
          note(item.sessionId === "personal-bot-default" ? t("character.name") : item.sessionId),
          h("dl", { className: "dpb-personal__fields" },
            confirmationFields(item, t).map(([key, value]) => h("div", { key },
              h("dt", null, labels.has(key) ? t("field." + key) : key),
              h("dd", null, value)))),

          h("div", { className: "dpb-char__section-head" },
            action("deny", () => request({ action: "decide", id: item.id, allow: false })),
            action("allow", () => request({ action: "decide", id: item.id, allow: true }), true)),
        ))) : null,
      data.takeover || recent ? section(
        h("div", { className: "dpb-char__section-head" },
          heading("desktop"), action(data.takeover ? "release" : "take", () => request({ action: "takeover", value: !data.takeover }))),
        data.takeover ? note(t("plan.taken")) : null,
        recent && latest ? note([latest.app, latest.window, new Date(latest.at).toLocaleTimeString()].filter(Boolean).join(" · ")) : null,
      ) : null);
  }
  return { Controls, usePersonal };
}

module.exports = { createPersonalControls, confirmationFields };
