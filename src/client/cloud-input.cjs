"use strict";

// Only events from the focused remote input are translated. Plain text and
// composed characters go through the browser's input event, never key codes.
const names = {
  Enter: "Return", Escape: "Escape", Backspace: "BackSpace", Delete: "Delete", Tab: "Tab",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Home: "Home", End: "End", PageUp: "Prior", PageDown: "Next",
};
function shortcut(event) {
  if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return;
  const key = event.key;
  if (!key || event.getModifierState?.("AltGraph")) return;
  const ctrl = event.ctrlKey || event.metaKey;
  if (ctrl && key.toLowerCase() === "v") return; // explicit local paste
  const name = names[key] || ((ctrl || event.altKey) && /^[a-z0-9]$/i.test(key) && key.toLowerCase());
  if (!name) return;
  return [ctrl && "ctrl", event.altKey && "alt", event.shiftKey && "shift", name].filter(Boolean).join("+");
}

function pointer(event, rect) {
  if (!rect.width || !rect.height || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
  const scale = (offset, extent, pixels) => Math.max(0, Math.min(pixels - 1, Math.floor(offset * pixels / extent)));
  return { type: "click", x: scale(event.clientX - rect.left, rect.width, 1280), y: scale(event.clientY - rect.top, rect.height, 800) };
}

// One owner request at a time. Text can follow a click while the SSH round
// trip is still pending. A refusal or uncertain result discards the tail.
function inputQueue({ claim, dispatch, frame, busy, fail }) {
  let current, timer, click;
  const queue = [];
  function flushClick() {
    if (!click) return;
    clearTimeout(click.timer);
    click.resolve();
    click = null;
  }
  function clear() {
    clearTimeout(timer);
    flushClick();
    queue.length = 0;
    current?.abort();
    current = null;
  }
  async function drain(controller, acquire) {
    const { signal } = controller;
    try {
      if (acquire && !await claim()) throw new Error("TAKEOVER");
      while (!signal.aborted && queue.length) {
        if (click && queue[0] === click.item) {
          await click.ready;
          if (signal.aborted) return;
        }
        const input = queue.shift();
        if (input.type === "focus") continue;
        const result = await dispatch(input, signal);
        if (!signal.aborted && result.image) frame(result);
      }
    } catch (err) {
      if (!signal.aborted) { flushClick(); queue.length = 0; fail(err); }
    } finally {
      if (current === controller) { current = null; busy(false); }
    }
  }
  function push(input, hasControl, count) {
    if (!input || (!hasControl && !current && !["click", "double_click", "right_click", "launch", "focus"].includes(input.type))) return false;
    const tail = queue.at(-1);
    // A double-click must be a single remote gesture. Two SSH round trips
    // can outlast the remote double-click interval. Typing flushes immediately.
    if (click) {
      const paired = count === 2 && input.type === "click" && tail === click.item &&
        Math.abs(input.x - tail.x) <= 8 && Math.abs(input.y - tail.y) <= 8;
      if (paired) tail.type = "double_click";
      flushClick();
      if (paired) return true;
    }
    if (input.type === "type" && tail?.type === "type" && tail.text.length + input.text.length <= 2000) {
      tail.text += input.text;
    } else if (input.type === "scroll" && tail?.type === "scroll" && input.x === tail.x && input.y === tail.y) {
      tail.delta = Math.max(-10, Math.min(10, tail.delta + input.delta));
      if (!tail.delta) queue.pop();
    } else {
      if (queue.length >= 64 || (input.type === "type" && input.text.length > 2000)) {
        clear(); busy(false); fail(new Error("LIMIT")); return false;
      }
      queue.push({ ...input });
      if (input.type === "click" && count === 1) {
        let resolve;
        const ready = new Promise(done => { resolve = done; });
        click = { item: queue.at(-1), ready, resolve, timer: setTimeout(flushClick, 260) };
      }
    }
    if (!current) {
      const controller = current = new AbortController();
      busy(true);
      if (input.type === "type") timer = setTimeout(() => drain(controller, false), 45);
      else void drain(controller, !hasControl);
    }
    return true;
  }
  return { push, clear, active: () => Boolean(current) };
}

module.exports = { inputQueue, shortcut, pointer };
