"use strict";

const { shortcut, pointer, inputQueue } = require("./cloud-input.cjs");
const reconnectAfter = [1500, 3000, 6000];

async function request(input, signal, fetchImpl = window.fetch.bind(window)) {
  // The SSH bridge has a 16s limit. Also bound the HTTP round trip, including
  // the streamed image body. Never retry an input whose result is unknown.
  if (signal?.aborted) throw signal.reason;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 22000);
  try {
    const response = await fetchImpl("/api/personal-bot/cloud", {
      method: "POST", headers: { "content-type": "application/json", ...(["pair", "trust", "cancel"].includes(input.type) ? { "x-xixi-pair": "owner" } : {}) },
      credentials: "same-origin", cache: "no-store", body: JSON.stringify(input), signal: controller.signal,
    });
    if (response.status === 403) throw new Error("SECURE");
    if (!response.ok) throw new Error("OFFLINE");
    const result = await response.json();
    if (controller.signal.aborted) throw controller.signal.reason;
    if (!result.ok) throw new Error(result.code);
    return result;
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted) throw new Error("TIMEOUT");
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

function createCloud(React) {
  const { useState, useRef, useEffect, createElement: h } = React;
  const button = (label, onClick, disabled, primary = false) => h("button", {
    type: "button", className: primary ? "dpb-personal__primary" : "wl-link", onClick, disabled,
  }, label);
  const icon = () => h("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.65, strokeLinecap: "round", "aria-hidden": true },
    h("path", { d: "M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Zm7 14v3m-4 0h8M7 9l2 2-2 2m5 0h4" }));

  function Viewer({ t, state, close, approvals }) {
    const viewing = useRef(null);
    const [frame, setFrame] = useState(null);
    const [error, setError] = useState("");
    const [text, setText] = useState("");
    const [busy, setBusy] = useState(false);
    const [live, setLive] = useState(true);
    const [wide, setWide] = useState(false);
    const [keyboard, setKeyboard] = useState(false);
    const [retry, setRetry] = useState(0);
    const { takeover, cloudSession, cloudControl } = state.data;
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
    const current = useRef(state);
    current.current = state;
    const [focused, setFocused] = useState(false);
    const sink = useRef(null);
    const canvas = useRef(null);
    const composing = useRef(false);
    const writes = useRef(null);
    const releasing = useRef(false);
    const inputWindow = useRef(null);
    const display = image => {
      setFrame(image); setError(""); setRetry(0);
      // Polls may see an unrelated window. Only a deliberate interaction
      // can move a focused keyboard to a different application.
      if (inputWindow.current == null) inputWindow.current = image.windowId;
    };
    const failure = (e, attempt = 0) => {
      // An old frame cannot be used after a disconnect. Explicit refresh
      // will start the display if needed, without replaying any input.
      // The error already suspends polling; preserve the owner's live choice.
      setFrame(null);
      setRetry(attempt);
      setError(["AUTH", "DESKTOP", "HOST_KEY", "TAKEOVER", "INVALID", "LIMIT", "CHANGED", "TIMEOUT", "BUSY", "FOCUS"].includes(e.message) ? e.message : "OFFLINE");
      inputWindow.current = null;
      sink.current?.blur();
      composing.current = false;
      setKeyboard(false);
      setText("");
    };
    async function capture(type, signal) {
      const frame = await request({ type, cloudSession }, signal);
      if (!frame.image) throw new Error("DESKTOP");
      return frame;
    }
    if (!writes.current) writes.current = inputQueue({
      claim: () => current.current.request({ action: "takeover", value: true, cloudSession }),
      dispatch: async (input, signal) => {
        const typing = input.type === "key" || input.type === "type";
        const result = await request({ ...input, cloudSession, ownerWindow: typing ? inputWindow.current : undefined }, signal);
        if (result.dispatched === false) throw new Error("DESKTOP");
        // Older hosts acknowledge input without returning a screenshot.
        const next = result.image ? result : await capture("observe", signal);
        if (!signal.aborted && ["click", "double_click", "right_click", "launch"].includes(input.type)) {
          inputWindow.current = next.windowId;
        }
        return next;
      },
      frame: display, busy: setBusy, fail: failure,
    });
    async function read(type = "observe", attempt = 0) {
      if (viewing.current || writes.current.active()) return;
      const controller = new AbortController();
      viewing.current = controller;
      try {
        const image = await capture(type, controller.signal);
        if (!controller.signal.aborted) display(image);
      } catch (e) {
        if (!controller.signal.aborted) {
          // Only retry read-only polling after transport failures. Never
          // repeat start, app launch, a gesture or a failed write's capture.
          const transient = e.message === "OFFLINE" || e.message === "TIMEOUT" || e.name === "TypeError";
          failure(e, live && type === "observe" && transient && attempt < reconnectAfter.length ? attempt + 1 : 0);
        }
      } finally { if (viewing.current === controller) viewing.current = null; }
    }
    useEffect(() => {
      void read("start");
      return () => {
        writes.current.clear();
        viewing.current?.abort();
        viewing.current = null;
      };
    }, []);
    useEffect(() => {
      if (!live || error || !frame) return;
      const timer = setInterval(() => {
        if (!document.hidden) void read();
      }, takeover ? 850 : 1900);
      return () => clearInterval(timer);
    }, [live, error, Boolean(frame), takeover]);
    useEffect(() => {
      if (!retry || !live) return;
      let timer;
      const schedule = () => {
        clearTimeout(timer);
        if (!document.hidden) timer = setTimeout(() => void read("observe", retry), reconnectAfter[retry - 1]);
      };
      schedule();
      document.addEventListener?.("visibilitychange", schedule);
      return () => {
        clearTimeout(timer);
        document.removeEventListener?.("visibilitychange", schedule);
      };
    }, [retry, live]);
    const blocked = !frame || Boolean(error);
    const active = /Chrome|Chromium/i.test(frame?.window) ? "browser" : /@.*:|XTerm/i.test(frame?.window) ? "terminal" : null;
    function send(input, count) {
      if (blocked || !input || releasing.current) return false;
      viewing.current?.abort();
      return writes.current.push({ ...input, cloudControl }, Boolean(current.current.data?.takeover), count);
    }
    function resetInput() {
      writes.current.clear();
      setBusy(false); setKeyboard(false); setText("");
      sink.current?.blur();
      composing.current = false;
      if (sink.current) sink.current.value = "";
    }
    useEffect(() => { if (!takeover) resetInput(); }, [takeover]);
    useEffect(() => { resetInput(); }, [cloudControl]);
    useEffect(() => {
      const target = canvas.current;
      if (!target || blocked || !takeover) return;
      const wheel = event => {
        if (!event.deltaY || event.ctrlKey) return;
        event.preventDefault();
        const point = pointer(event, target.getBoundingClientRect());
        if (point) send({ ...point, type: "scroll", delta: event.deltaY > 0 ? 3 : -3 });
      };
      target.addEventListener("wheel", wheel, { passive: false });
      return () => target.removeEventListener("wheel", wheel);
    }, [takeover, blocked, cloudControl]);
    async function control() {
      if (takeover) {
        if (releasing.current) return;
        releasing.current = true;
        resetInput();
        try {
          const released = await state.request({ action: "takeover", value: false, cloudSession, cloudControl });
          if (!released) failure(new Error("TAKEOVER"));
        } finally {
          releasing.current = false;
        }
      } else if (frame) {
        inputWindow.current = frame.windowId;
        sink.current?.focus({ preventScroll: true });
        send({ type: "focus" });
      }
    }
    function click(e, right = false) {
      if (blocked || releasing.current) return;
      const action = e.detail || right ? pointer(e, e.currentTarget.getBoundingClientRect()) : { type: "focus" };
      if (!action) return;
      if (right) action.type = "right_click";
      if (action.type === "focus" && !writes.current.active()) inputWindow.current = frame.windowId;
      // Focus synchronously while the click is still a user gesture, so
      // IME input can follow immediately, even on a high-latency SSH link.
      sink.current?.focus({ preventScroll: true });
      send(action, e.detail);
    }
    function commitText(value) {
      if (value) send({ type: "type", text: value });
    }
    function handleKey(e) {
      e.stopPropagation();
      if (e.key === "Tab" && e.shiftKey && !e.ctrlKey) return; // leave the remote surface
      const key = shortcut(e);
      if (!key) return;
      e.preventDefault();
      send({ type: "key", key });
    }
    const submit = () => { if (text && send({ type: "type", text })) setText(""); };
    return h("aside", { className: "xx-screen dpb-personal" + (wide ? " xx-wide" : ""), "aria-label": t("cloud.title"),
      onKeyDown: e => { if (wide && e.key === "Escape") setWide(false); } },
      h("div", { className: "xx-bar" }, icon(), h("strong", null, t("cloud.title")),
        h("span", { className: "xx-window" }, frame?.window),
        action("refresh", () => read(frame ? "observe" : "start"), busy),
        action(wide ? "narrow" : "wide", () => setWide(!wide)), action("close", close)),
      h("div", { className: "xx-stage" },
        error ? h("div", { className: "xx-reconnect", role: retry ? "status" : "alert" },
          h("p", null, retry ? t("cloud.reconnecting").replace("{n}", String(retry)).replace("{max}", String(reconnectAfter.length)) : t("cloud." + error)),
          button(t("plan.refresh"), () => read("start"), busy)) : null,
        frame ? h("div", { className: "xx-monitor", "data-focused": focused && takeover, "aria-busy": busy },
          h("button", { type: "button", className: "xx-canvas", ref: canvas, disabled: blocked, onClick: click,
            onContextMenu: e => { e.preventDefault(); click(e, true); },
            "aria-label": t(takeover ? "cloud.interact" : "cloud.switch") },
            h("img", { src: "data:image/jpeg;base64," + frame.image, alt: t("cloud.title"), draggable: false })),
          h("textarea", { ref: sink, className: "xx-remote-input", tabIndex: -1, "aria-label": t("cloud.type"),
            autoComplete: "off", spellCheck: false, autoCorrect: "off", autoCapitalize: "off",
            onFocus: () => setFocused(true), onBlur: e => {
              composing.current = false; e.currentTarget.value = ""; setFocused(false);
            },
            onKeyDown: handleKey,
            onPaste: e => {
              e.stopPropagation(); e.preventDefault(); commitText(e.clipboardData.getData("text/plain"));
            },
            onCompositionStart: () => { composing.current = true; },
            onCompositionEnd: e => {
              composing.current = false;
              const field = e.currentTarget;
              // Some browsers deliver one last input event after compositionend.
              // Let that event consume the field first, otherwise flush it here.
              queueMicrotask(() => {
                if (field === sink.current && !composing.current && field.value) {
                  commitText(field.value); field.value = "";
                }
              });
            },
            onInput: e => {
              if (composing.current || e.nativeEvent?.isComposing) return;
              commitText(e.currentTarget.value);
              e.currentTarget.value = "";
            } }),
          h("nav", { className: "xx-dock", "aria-label": t("cloud.device") },
            ...["browser", "files", "terminal"].map(app => action(app, () => send({ type: "launch", app }), blocked || busy || state.busy, app === active, true)),
            action("keyboard", () => {
              if (!keyboard) inputWindow.current = frame.windowId;
              if (!takeover) send({ type: "focus" });
              setKeyboard(!keyboard);
            }, blocked || busy || state.busy, keyboard))) :
          !error ? h("p", { role: "status" }, t("cloud.wait")) : null,
        takeover && keyboard ? h("div", { className: "xx-keys" },
          h("input", { value: text, placeholder: t("cloud.type"), "aria-label": t("cloud.type"), maxLength: 2000,
            autoFocus: true, disabled: blocked, onChange: e => setText(e.target.value),
            onKeyDown: e => { if (e.key === "Enter" && !e.nativeEvent?.isComposing) submit(); } }),
          button(t("cloud.send"), submit, blocked || !text),
          ...["ctrl+l", "Return", "Tab", "Escape", "BackSpace"].map(key => button(key, () => send({ type: "key", key }), blocked))) : null,
        frame || takeover ? h("div", { className: "xx-control" },
          h("span", { className: "xx-indicator", "data-busy": busy, "data-live": Boolean(frame && !error && live) }),
          h("span", null, t(takeover ? "cloud.owner" : "cloud.watching")),
          button(t(takeover ? "plan.release" : "plan.take"), control, state.busy || (!takeover && (busy || blocked)), true)) : null,
        error ? null : h("div", { className: "xx-foot" },
          h("span", null, t(takeover ? focused ? "cloud.focus" : "cloud.interact" : "cloud.switch")),
          button(t(live ? "cloud.pause" : "cloud.live"), () => setLive(!live), Boolean(error)))),
      state.data.requests?.length ? h("button", { type: "button", className: "dpb-personal__primary", onClick: approvals }, t("plan.confirm")) : null);
  }

  function Computer({ state, t }) {
    const target = state.data?.cloud;
    const [auto, setAuto] = useState(false);
    const [form, setForm] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [info, setInfo] = useState("");
    const [remove, setRemove] = useState(false);
    const [manage, setManage] = useState(false);
    const password = useRef(null);
    const [filled, setFilled] = useState(false);
    const { draft, job } = state.data?.cloudSetup || {};
    const active = job && !["done", "error"].includes(job.stage);
    const secure = typeof window !== "undefined" && window.isSecureContext;
    const blank = (host, user, key) => ({ host, user, key: key || "dsh-xixi-bot_ed25519" });
    const edit = (source) => {
      setManage(false);
      setAuto(!source && !!state.data.cloudSetup);
      setForm(blank(source ? source.host + ":" + source.port : "", source?.user || "", source?.key));
      setError(""); setInfo(""); setFilled(false); setRemove(false);
    };
    useEffect(() => {
      if (active) return;
      const source = draft || (job?.stage === "error" && job);
      if (!source) return;
      setForm(blank(source.address, source.user));
      setAuto(true); setFilled(false); setInfo(""); setError("");
      if (password.current) password.current.value = "";
    }, [draft?.id, job?.id, job?.stage]);
    if (!state.data) return null;
    const field = (key, label, placeholder) => h("label", null, t(label),
      h("input", { type: "text", value: form[key], autoComplete: "off", spellCheck: false,
        onChange: e => setForm({ ...form, [key]: e.target.value }), placeholder, disabled: busy }));
    const explain = (code, setup = true) => t((!setup || ["OFFLINE", "DESKTOP", "CHANGED"].includes(code) ? "cloud." : "setup.") + code);
    const act = async (fn) => {
      setBusy(true); setError(""); setInfo("");
      try { await fn(); }
      catch (e) {
        setError(explain(/^[A-Z_]+$/.test(e.message) ? e.message : "OFFLINE", auto || !!active));
      } finally { setBusy(false); }
    };
    const update = async input => {
      await request({ ...input, cloudSession: state.data.cloudSession });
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
        !form && !active && !target ? button(t("cloud.add"), () => edit(null), busy) : null,
        target && !form && !active ? button(t("cloud.open"), state.openCloud, busy) : null),
      target && !form && !active && (!state.data.runtime || state.data.runtime.cloud === false || state.data.runtime.capabilities === false)
        ? h("p", { role: "status" }, t("cloud.reloadTools")) : null,
      active ? h("div", { className: "xx-form" },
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
            h("button", { className: "wl-link xx-more", type: "button", "aria-expanded": manage,
              title: t("cloud.manage"), "aria-label": t("cloud.manage"), disabled: busy,
              onClick: () => { setManage(!manage); setRemove(false); } }, "•••")),
          manage ? h("div", { className: "xx-manage" },
            button(t("cloud.test"), probe, busy), button(t("cloud.edit"), () => edit(target), busy),
            button(t(remove ? "plan.confirmRemove" : "plan.remove"), async () => {
              if (!remove) return setRemove(true);
              if (!await state.request({ action: "cloud", target: null })) return;
              setManage(false); setRemove(false); setInfo(""); setError("");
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
module.exports = { createCloud, request };
