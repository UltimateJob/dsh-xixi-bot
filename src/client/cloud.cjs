"use strict";

async function request(input, signal) {
  const response = await window.fetch("/api/personal-bot/cloud", {
    method: "POST", headers: { "content-type": "application/json", ...(["pair", "trust", "cancel"].includes(input.type) ? { "x-xixi-pair": "owner" } : {}) },
    credentials: "same-origin", cache: "no-store", body: JSON.stringify(input), signal,
  });
  if (response.status === 403) throw new Error("SECURE");
  if (!response.ok) throw new Error("OFFLINE");
  const result = await response.json();
  if (!result.ok) throw new Error(result.code);
  return result;
}

function createCloud(React) {
  const { useState, useRef, useEffect, createElement: h } = React;
  const button = (label, onClick, disabled, primary = false) => h("button", {
    type: "button", className: primary ? "dpb-personal__primary" : "wl-link", onClick, disabled,
  }, label);
  const icon = () => h("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.65, strokeLinecap: "round", "aria-hidden": true },
    h("path", { d: "M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm7 14v3m-4 0h8M7 9l2 2-2 2m5 0h4" }));

  function Viewer({ t, state, close, approvals }) {
    const lock = useRef(false);
    const viewing = useRef(null);
    const controller = useRef(null);
    const [frame, setFrame] = useState(null);
    const [error, setError] = useState("");
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    const [live, setLive] = useState(true);
    const [wide, setWide] = useState(false);
    const [keyboard, setKeyboard] = useState(false);
    const { takeover } = state.data;
    const controls = {
      browser: "M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM2 12h20M12 2q-9 10 0 20 9-10 0-20Z",
      files: "M3 6q0-1 1-1h6l2 3h8q1 0 1 1v10H3ZM3 10h18",
      terminal: "M4 4h16a1 1 0 0 1 1 1v14H3V5a1 1 0 0 1 1-1ZM7 9l3 3-3 3m6 0h4",
      wide: "M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6",
      narrow: "M10 4v6H4m16 0h-6V4m0 16v-6h6M4 14h6v6",
      refresh: "M20 11a8 8 0 1 0-2 7M20 5v6h-6",
      close: "m6 6 12 12M6 18 18 6",
      keyboard: "M2 5h20v14H2zM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 16h8",
    };
    function action(name, go, disabled, active, label = false) {
      const title = name === "refresh" ? t("plan.refresh") : t("cloud." + name);
      return h("button", { type: "button", className: "xx-tool", key: name, title, "aria-label": title, disabled, "aria-pressed": active, onClick: go },
        h("svg", { width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7,
          strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: controls[name] })), label ? h("span", null, title) : null);
    }
    const failure = e => {
      setError(["AUTH", "DESKTOP", "HOST_KEY", "TAKEOVER", "INVALID"].includes(e.message) ? e.message : "OFFLINE");
      setLive(false);
    };
    async function send(input) {
      if (lock.current) return;
      if (input.type === "observe") {
        if (viewing.current) return;
        const read = new AbortController();
        viewing.current = read;
        try {
          const image = await request(input, read.signal);
          if (!read.signal.aborted) { setFrame(image); setError(""); }
        } catch (e) {
          if (!read.signal.aborted) failure(e);
        } finally { viewing.current = null; }
        return;
      }
      viewing.current?.abort();
      lock.current = true;
      setBusy(true);
      const abort = new AbortController();
      controller.current = abort;
      try {
        const result = await request(input, abort.signal);
        if (input.type === "type") setText("");
        const image = result.image ? result : await request({ type: "observe" }, abort.signal);
        if (!abort.signal.aborted) { setFrame(image); setError(""); }
      } catch (e) {
        if (!abort.signal.aborted) failure(e);
      } finally {
        if (controller.current === abort) { setBusy(false); lock.current = false; }
      }
    }
    useEffect(() => {
      void send({ type: "start" });
      return () => { controller.current?.abort(); viewing.current?.abort(); lock.current = false; };
    }, []);
    useEffect(() => {
      if (!live || error || !frame) return;
      const timer = setInterval(() => {
        if (!document.hidden) void send({ type: "observe" });
      }, takeover ? 950 : 1900);
      return () => clearInterval(timer);
    }, [live, error, Boolean(frame), takeover]);
    const blocked = busy || !takeover || !frame || Boolean(error);
    const active = /Chrome|Chromium/i.test(frame?.window) ? "browser" : /@.*:|XTerm/i.test(frame?.window) ? "terminal" : null;
    const control = () => state.request({ action: "takeover", value: !takeover });
    async function launch(app) {
      if (!takeover && !await control()) return;
      await send({ type: "launch", app });
    }
    function click(e) {
      if (!e.detail || blocked) return;
      const r = e.currentTarget.getBoundingClientRect();
      void send({ type: "click", x: Math.floor((e.clientX - r.left) * 1280 / r.width), y: Math.floor((e.clientY - r.top) * 800 / r.height) });
    }
    const submit = () => { if (text && !blocked) void send({ type: "type", text }); };
    return h("aside", { className: "xx-screen dpb-personal" + (wide ? " xx-wide" : ""), "aria-label": t("cloud.title"),
      onKeyDown: e => { if (wide && e.key === "Escape") setWide(false); } },
      h("div", { className: "xx-bar" }, icon(), h("strong", null, t("cloud.title")),
        h("span", { className: "xx-window" }, frame?.window),
        action("refresh", () => send({ type: frame ? "observe" : "start" }), busy),
        action(wide ? "narrow" : "wide", () => setWide(!wide)), action("close", close)),
      h("div", { className: "xx-stage" },
        error ? h("p", { role: "alert" }, t("cloud." + error)) : null,
        frame ? h("div", { className: "xx-monitor" },
          h("button", { type: "button", className: "xx-canvas", disabled: blocked, onClick: click,
            onWheel: e => { if (!blocked && e.deltaY) void send({ type: "scroll", delta: e.deltaY > 0 ? 3 : -3 }); } },
            h("img", { src: "data:image/jpeg;base64," + frame.image, alt: t("cloud.title"), draggable: false })),
          h("nav", { className: "xx-dock", "aria-label": t("cloud.device") },
            ...["browser", "files", "terminal"].map(app => action(app, () => launch(app), busy || state.busy, app === active, true)),
            action("keyboard", () => setKeyboard(!keyboard), !takeover, keyboard && takeover))) :
          !error ? h("p", { role: "status" }, t("cloud.wait")) : null,
        takeover && keyboard ? h("div", { className: "xx-keys" },
          h("input", { value: text, placeholder: t("cloud.type"), "aria-label": t("cloud.type"), maxLength: 2000,
            disabled: !frame || busy, onChange: e => setText(e.target.value),
            onKeyDown: e => { if (e.key === "Enter" && !e.nativeEvent?.isComposing) submit(); } }),
          button(t("cloud.send"), submit, blocked || !text),
          ...["ctrl+l", "Return", "Tab", "Escape", "BackSpace"].map(key => button(key, () => send({ type: "key", key }), blocked))) : null,
        h("div", { className: "xx-control" },
          h("span", { className: "xx-indicator", "data-live": Boolean(frame && !error && live) }),
          h("span", null, t(takeover ? "cloud.owner" : "cloud.watching")),
          button(t(takeover ? "plan.release" : "plan.take"), control, state.busy || busy, true)),
        h("div", { className: "xx-foot" },
          h("span", null, t(takeover ? "cloud.interact" : "cloud.switch")),
          button(t(live ? "cloud.pause" : "cloud.live"), () => setLive(!live), Boolean(error)))),
      state.data.requests?.length ? h("button", { type: "button", className: "dpb-personal__primary", onClick: approvals }, t("plan.confirm")) : null);
  }

  function Computer({ state, t, compact = false }) {
    const target = state.data?.cloud;
    const [auto, setAuto] = useState(false);
    const [form, setForm] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [info, setInfo] = useState("");
    const [remove, setRemove] = useState(false);
    const password = useRef(null);
    const [filled, setFilled] = useState(false);
    const { draft, job } = state.data?.cloudSetup || {};
    const active = job && !["done", "error"].includes(job.stage);
    const editable = !compact && !active;
    const secure = typeof window !== "undefined" && window.isSecureContext;
    const blank = (host, user, key) => ({ host, user, key: key || "dsh-xixi-bot_ed25519" });
    const edit = (source) => {
      setAuto(!source && !!state.data.cloudSetup);
      setForm(blank(source ? source.host + ":" + source.port : "", source?.user || "", source?.key));
      setError(""); setInfo(""); setFilled(false); setRemove(false);
    };
    useEffect(() => {
      if (!editable) return;
      const source = draft || (job?.stage === "error" && job);
      if (!source) return;
      setForm(blank(source.address, source.user));
      setAuto(true); setFilled(false); setInfo(""); setError("");
      if (password.current) password.current.value = "";
    }, [draft?.id, job?.id, job?.stage, compact]);
    if (!state.data || (compact && !target)) return null;
    const field = (key, label, placeholder) => h("label", null, t(label),
      h("input", { type: "text", value: form[key], autoComplete: "off", spellCheck: false,
        onChange: e => setForm({ ...form, [key]: e.target.value }), placeholder, disabled: busy }));
    const explain = (code, setup = true) => t((!setup || ["OFFLINE", "DESKTOP"].includes(code) ? "cloud." : "setup.") + code);
    const act = async (fn) => {
      setBusy(true); setError(""); setInfo("");
      try { await fn(); }
      catch (e) {
        setError(explain(/^[A-Z_]+$/.test(e.message) ? e.message : "OFFLINE", auto || !!active));
      } finally { setBusy(false); }
    };
    const update = async input => {
      await request(input);
      await state.request();
    };
    const cancel = () => act(async () => {
      if (draft || job) await update({ type: "cancel", id: draft?.id || job.id });
      setForm(null); setFilled(false);
    });
    const probe = () => act(async () => {
      if (form && auto) {
        if (!secure) throw new Error("SECURE");
        const value = password.current.value;
        password.current.value = ""; setFilled(false);
        await update({ type: "pair", address: form.host.trim(), user: form.user.trim(), password: value });
        setForm(null);
        return;
      }
      let config = target;
      if (form) {
        const parts = /^(?:ssh:\/\/)?([a-zA-Z0-9.-]+)(?::(\d{1,5}))?$/.exec(form.host.trim());
        if (!parts) throw new Error("INVALID");
        config = { ...form, host: parts[1], user: form.user.trim(), port: Number(parts[2] || 22) };
      }
      const result = await request({ type: "probe", target: config });
      if (form && !result.missing.length) {
        if (!await state.request({ action: "cloud", target: config })) throw new Error("INVALID");
        setForm(null);
      }
      setInfo(result.missing.length ? t("cloud.missing") + " " + result.missing.join(", ") : t("cloud.connected"));
    });
    const metrics = state.data.cloudActivity;
    return h("section", { className: "xx-cloud dpb-personal", "data-cloud-computer": "" },
      h("div", { className: "wl-head" }, icon(),
        h("strong", null, t("cloud.title")),
        !form && editable ? button(t(target ? "cloud.edit" : "cloud.add"), () => edit(target), busy) : null),
      active && !compact ? h("div", { className: "xx-form" },
        h("span", { dir: "ltr" }, job.user + "@" + job.address),
        h("p", { role: "status" }, t("setup." + job.stage)),
        job.fingerprint ? h("code", { dir: "ltr" }, job.fingerprint) : null,
        h("div", { className: "wl-head" }, button(t("connectors.form.cancel"), cancel, busy),
          job.fingerprint ? button(t("setup.confirm"), () => act(() => update({
            type: "trust", id: job.id, fingerprint: job.fingerprint,
          })), busy, true) : null)) :
      form ? h("div", { className: "xx-form" },
        field("host", "setup.host", "server.example.org:22"),
        field("user", auto ? "setup.user" : "cloud.user", auto ? "root / ubuntu" : "dsh-xixi"),
        auto ? h("label", null, t("setup.password"),
          h("input", { type: "password", ref: password, autoComplete: "new-password", maxLength: 512,
            placeholder: t("setup.once"), disabled: busy || !secure, onChange: e => setFilled(!!e.target.value) })) :
          field("key", "cloud.key", "id_ed25519"),
        h("p", null, !auto ? t("cloud.hint") : !secure ? t("setup.SECURE") :
          t("setup.ubuntu") + (form.user ? " " + t(form.user.trim() === "root" ? "setup.root" : "setup.sudo") : "")),
        state.data.cloudSetup ? button(t(auto ? "setup.manual" : "setup.auto"), () => {
          setAuto(!auto); setFilled(false); setError("");
        }, busy) : null,
        h("div", { className: "wl-head" },
          button(t("connectors.form.cancel"), cancel, busy),
          button(t(busy ? "cloud.wait" : auto ? "setup.submit" : "cloud.save"), probe,
            busy || !form.host.trim() || !form.user.trim() || (auto ? !filled || !secure : !form.key), true))) :
        target ? h(React.Fragment, null,
          h("div", { className: "wl-head xx-host" }, h("span", null, target.user + "@" + target.host + ":" + target.port),
            button(t("cloud.open"), state.openCloud, busy)),
          !compact ? h("div", { className: "wl-head" }, button(t("cloud.test"), probe, busy),
            button(t(remove ? "plan.confirmRemove" : "plan.remove"), async () => {
              if (!remove) return setRemove(true);
              await state.request({ action: "cloud", target: null }); setRemove(false); setInfo(""); setError("");
            }, busy)) : null,
          metrics?.latencyMs?.samples ? h("p", null, "P50 " + metrics.latencyMs.p50 + " ms · P95 " + metrics.latencyMs.p95 + " ms") : null,
          metrics?.counts.observed > 0 && metrics.timeline.length ? h("details", { className: "xx-log" },
            h("summary", null, t("cloud.timeline")),
            metrics.timeline.map((entry, i) => h("p", { key: i }, new Date(entry.at).toLocaleTimeString(), " · ", t("cloud." + entry.kind)))) : null,
          )
          : h("p", null, t("cloud.intro")),
      info ? h("p", { role: "status" }, info) : null,
      error || (form && !draft && auto && job?.stage === "error") ?
        h("p", { role: "alert" }, error || explain(job.code)) : null);
  }
  return { Computer, Viewer };
}
module.exports = { createCloud };
