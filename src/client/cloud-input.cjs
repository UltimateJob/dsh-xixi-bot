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
  if (!rect.width || !rect.height) return;
  const scale = (offset, extent, pixels) => Math.max(0, Math.min(pixels - 1, Math.floor(offset * pixels / extent)));
  return { type: "click", x: scale(event.clientX - rect.left, rect.width, 1280), y: scale(event.clientY - rect.top, rect.height, 800) };
}

// One owner request at a time. Text can follow a click while the SSH round
// trip is still pending. A refusal or uncertain result discards the tail.
function inputQueue({ claim, dispatch, frame, busy, fail }) {
  let current, timer;
  const queue = [];
  function clear() {
    clearTimeout(timer);
    queue.length = 0;
    current?.abort();
    current = null;
  }
  async function drain(controller, acquire) {
    const { signal } = controller;
    try {
      if (acquire && !await claim()) throw new Error("TAKEOVER");
      while (!signal.aborted && queue.length) {
        const input = queue.shift();
        if (input.type === "focus") continue;
        const result = await dispatch(input, signal);
        if (!signal.aborted && result.image) frame(result);
      }
    } catch (err) {
      if (!signal.aborted) { queue.length = 0; fail(err); }
    } finally {
      if (current === controller) { current = null; busy(false); }
    }
  }
  function push(input, hasControl) {
    if (!input || (!hasControl && !current && !["click", "launch", "focus"].includes(input.type))) return false;
    const tail = queue.at(-1);
    if (input.type === "type" && tail?.type === "type" && tail.text.length + input.text.length <= 2000) {
      tail.text += input.text;
    } else if (input.type === "scroll" && tail?.type === "scroll") {
      tail.delta = Math.max(-10, Math.min(10, tail.delta + input.delta));
      if (!tail.delta) queue.pop();
    } else {
      if (queue.length >= 64 || (input.type === "type" && input.text.length > 2000)) {
        clear(); busy(false); fail(new Error("LIMIT")); return false;
      }
      queue.push({ ...input });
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
