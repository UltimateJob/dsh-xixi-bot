"use strict";

const { requestJson } = require("./store.cjs");

// Render requests as plain text. Show every submitted value, including
// unknown fields, without letting message content create HTML controls.
const labels = new Set(["window", "type", "key", "target", "text", "title", "to", "subject", "receive_id", "touser", "project", "description", "body", "repo", "owner", "send_mail", "send_message", "create_issue", "save", "remove"]);

function confirmationFields(item) {
  try {
    return Object.entries(JSON.parse(item.body)).map(([key, value]) => [
      key, typeof value === "string" ? value : JSON.stringify(value),
    ]);
  } catch {
    return [["text", item.body]];
  }
}

function createPersonalControls(React) {
  const { createElement: h, useState, useEffect, useRef } = React;

  function usePersonal(enabled) {
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const epoch = useRef(0);
    const installing = useRef(false);

    async function request(change) {
      if (pending.current || typeof window === "undefined" || !window.fetch) return false;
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
        setError(false);
        return true;
      } catch {
        if (id === epoch.current) setError(true);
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
        await request();
        if (!closed) timer = window.setTimeout(refresh, installing.current ? 1200 : 5000);
      }
      void refresh();
      return () => {
        closed = true;
        epoch.current++;
        window.clearTimeout(timer);
      };
    }, [enabled]);
    return { data, busy, error, request };
  }

  function Controls({ t, state, page }) {
    const { data, busy, error, request } = state;
    const [draft, setDraft] = useState(null);
    const [text, setText] = useState("");
    const [time, setTime] = useState("");
    const [repeat, setRepeat] = useState("once");
    const [removing, setRemoving] = useState(null);
    const [badTime, setBadTime] = useState(false);
    const [saved, setSaved] = useState(false);
    const action = (key, run, primary = false) => h("button", {
      type: "button", className: primary ? "dpb-personal__primary" : "dpb-char__row-button",
      disabled: busy, onClick: run,
    }, t("plan." + key));
    const note = value => h("p", { className: "dpb-char__note" }, value);
    const heading = key => h("h3", { className: "dpb-char__section-title" }, t("plan." + key));
    const section = (...children) => h("section", { className: "dpb-char__section dpb-personal" }, ...children);
    const alert = error ? h("p", { role: "alert", className: "dpb-char__note dpb-char__note--error" },
      t("plan.error"), " ", action("refresh", () => request())) : null;
    if (!data) return alert || note(t("detail.results.loading"));
    if (page === "settings") {
      const changed = draft !== null && draft !== data.preferences;
      return h(React.Fragment, null, alert, section(
        h("div", { className: "dpb-char__section-head" },
          heading("preferences"),
          saved ? h("span", { role: "status", className: "dpb-char__note" }, t("plan.saved")) : null),
        h("textarea", { rows: 3, maxLength: 2000, "aria-label": t("plan.preferences"),
          disabled: busy && changed, value: draft ?? data.preferences, placeholder: t("plan.example"),
          onChange: e => { setDraft(e.target.value); setSaved(false); } }),
        changed ? h("div", { className: "dpb-char__section-head" },
          note(t("plan.hint")),
          action("save", async () => {
            if (await request({ action: "preferences", text: draft })) {
              setDraft(null);
              setSaved(true);
            }
          }, true)) : null,
      ));
    }
    if (page === "plans") {
      const add = async () => {
        const date = new Date(time);
        if (!text.trim() || !(date.getTime() > Date.now()) || date.getTime() > Date.now() + 366 * 86400000) {
          setBadTime(true);
          return;
        }
        setBadTime(false);
        if (await request({ action: "create", text, at: date.toISOString(), repeat })) {
          setText(""); setTime(""); setRepeat("once");
        }
      };
      return h(React.Fragment, null, alert, section(
        heading("new"),
        h("textarea", { rows: 3, maxLength: 1000, value: text, "aria-label": t("plan.new"),
          placeholder: t("plan.placeholder"), onChange: e => setText(e.target.value) }),
        h("input", { type: "datetime-local", value: time, "aria-label": t("plan.date"), onChange: e => setTime(e.target.value) }),
        h("div", { className: "dpb-char__section-head" },
          h("select", { value: repeat, "aria-label": t("plan.frequency"), onChange: e => setRepeat(e.target.value) },
            ["once", "daily", "weekly"].map(key => h("option", { key, value: key }, t("plan." + key)))),
          action("add", add, true)),
        badTime ? h("p", { role: "alert" }, t("plan.invalid")) : null,
        note(t("plan.local").replace("{zone}", data.zone)),
      ), section(heading("list"),
        data.plans.length === 0 ? note(t("plan.empty")) : null,
        data.plans.slice().sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.due - b.due).map(plan => h("div", { key: plan.id, className: "dpb-personal__item" },
          h("strong", null, plan.text),
          !plan.enabled && plan.last !== "draft" && !(plan.lastAt && plan.repeat === "once") ? note(t("plan.paused")) : null,
          note(new Date(plan.due).toLocaleString() + " · " + t("plan." + plan.repeat)),
          plan.last === "waiting" ? null : note(t("plan." + plan.last) + (plan.lastAt ? " · " + new Date(plan.lastAt).toLocaleString() : "")),
          h("div", { className: "dpb-char__section-head" },
            plan.lastAt && plan.repeat === "once" ? null :
              action(plan.enabled ? "pause" : "enable", () => request({ action: "enable", id: plan.id, value: !plan.enabled })),
            action(removing === plan.id ? "confirmRemove" : "remove", () => {
              if (removing !== plan.id) return setRemoving(plan.id);
              setRemoving(null);
              return request({ action: "remove", id: plan.id });
            })),
        )),
      ));
    }
    // A mounted desktop tool alone does not mean Xixi is using it.
    const events = data.desktop?.timeline || [];
    const latest = events.slice().reverse().find(row => row.kind === "observe");
    const last = events[events.length - 1];
    const recent = !data.desktop?.paused && last && (last.kind === "observe" || last.kind === "commit")
      && Date.now() - last.at < 120000;
    return h(React.Fragment, null, alert,
      data.requests.length ? section(heading("confirm"), note(t("plan.timeout")),
        data.requests.map(item => h("div", { key: item.id, className: "dpb-personal__item" },
          h("strong", null, item.title.split(" · ").map(part => labels.has(part) ? t("field." + part) : part).join(" · ")),
          note(item.sessionId === "personal-bot-default" ? t("character.name") : item.sessionId),
          h("dl", { className: "dpb-personal__fields" },
            confirmationFields(item).map(([key, value]) => h("div", { key },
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
