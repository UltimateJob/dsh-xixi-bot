import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE_SOURCE = readFileSync(path.join(ROOT, "client.js"), "utf8");

// A deliberately tiny hook runtime: the panel uses only useState/useRef/
// useEffect/useId and plain injected hooks, so the test can exercise real
// renders, effect ordering, cleanups, and async lifetime guards without
// pulling React into the repository's dependency tree.
let currentRenderer = null;
let nextRendererId = 0;

function createElement(type, props, ...children) {
  return { type, props: props || {}, children };
}

const fakeReact = {
  Fragment: Symbol("Fragment"),
  createElement,
  useId: () => currentRenderer.useId(),
  useState: (initial) => currentRenderer.useState(initial),
  useRef: (initial) => currentRenderer.useRef(initial),
  useEffect: (callback, deps) => currentRenderer.useEffect(callback, deps),
};

const requireCjs = createRequire(import.meta.url);
const petModel = requireCjs("../src/client/pet-model.cjs");

function loadPetComponent() {
  const source = readFileSync(path.join(ROOT, "src", "client", "pet.cjs"), "utf8");
  const module = { exports: {} };
  const petRequire = (id) => {
    if (id === "react") return fakeReact;
    if (id === "./assets.generated.cjs") return { petSheet: "data:image/webp;base64,test" };
    if (id === "./pet-model.cjs") return petModel;
    throw new Error(`pet runtime test requested unexpected module: ${id}`);
  };
  new Function("require", "module", "exports", source)(petRequire, module, module.exports);
  return module.exports.BotPet;
}

const PetBotComponent = loadPetComponent();

/** The panel module with its visual children stubbed, for pane component tests. */
function loadPanelModule() {
  const source = readFileSync(path.join(ROOT, "src", "client", "ui.cjs"), "utf8");
  const module = { exports: {} };
  const uiRequire = (id) => {
    if (id === "react") return fakeReact;
    if (id === "./avatar.cjs") return { BotCharacterAvatar: "BotCharacterAvatar", BotCharacterIcon: "BotCharacterIcon" };
    if (id === "./pet.cjs") return { BotPet: "BotPet" };
    if (id.startsWith("./")) return requireCjs(path.join(ROOT, "src", "client", id.slice(2)));
    throw new Error(`panel module requested unexpected dependency: ${id}`);
  };
  new Function("require", "module", "exports", source)(uiRequire, module, module.exports);
  return module.exports;
}

const PanelModule = loadPanelModule();

const NOW = Date.parse("2026-12-16T10:00:00.000Z");

function activeTaskFixture(taskId, state, overrides = {}) {
  return {
    taskId,
    targetSessionId: `session-${taskId}`,
    targetTitle: `Target ${taskId}`,
    state,
    instruction: `instruction ${taskId}`,
    createdAt: new Date(NOW - 90_000).toISOString(),
    updatedAt: new Date(NOW - 30_000).toISOString(),
    ...overrides,
  };
}

function resultTaskFixture(taskId, state, overrides = {}) {
  return {
    taskId,
    targetSessionId: `session-${taskId}`,
    targetTitle: `Target ${taskId}`,
    state,
    instruction: `instruction ${taskId}`,
    createdAt: new Date(NOW - 600_000).toISOString(),
    updatedAt: new Date(NOW - 60_000).toISOString(),
    resultText: `result ${taskId}`,
    resultEmpty: false,
    failureReason: null,
    deliveredAt: new Date(NOW - 590_000).toISOString(),
    runningAt: new Date(NOW - 580_000).toISOString(),
    terminalAt: new Date(NOW - 60_000).toISOString(),
    ...overrides,
  };
}

// Templates for the strings whose placeholders the tests assert on.
const PANE_TEMPLATES = {
  "detail.tasks.summary.total": "total {n}",
  "detail.tasks.summary.active": "active {n}",
  "detail.tasks.summary.completed": "completed {n}",
  "detail.tasks.summary.failed": "failed {n}",
  "detail.tasks.summary.unknown": "unknown {n}",
  "detail.tasks.more": "more-active {n}",
  "detail.results.more": "more-results {n}",
  "detail.active.elapsed": "elapsed {d}",
  "detail.duration.seconds": "{n}s",
  "detail.duration.minutes": "{m}m{s}s",
  "detail.duration.hours": "{h}h{m}m",
  "detail.results.askPrompt": "task {id}",
  "detail.toggleUnseen": "toggle {n}",
  "detail.toggleActive": "toggle active",
};

const paneT = (key) => PANE_TEMPLATES[key] ?? key;

function paneProps(overrides = {}) {
  return {
    t: paneT,
    host: { hostname: "studio.local", platform: "darwin" },
    counts: { total: 5, active: 2, completed: 1, failed: 1, unknown: 1 },
    active: [activeTaskFixture("a1", "running"), activeTaskFixture("a2", "queued")],
    results: [resultTaskFixture("r1", "completed"), resultTaskFixture("r2", "failed"), resultTaskFixture("r3", "unknown")],
    phase: "ready",
    lastActiveAt: NOW - 60_000,
    now: NOW,
    cwd: "/tmp/personal-bot/home",
    noticeOptions: {},
    onToggleNotifications: () => {},
    onQuickAction: () => {},
    onRefresh: () => {},
    onClose: () => {},
    onCopy: () => Promise.resolve(true),
    canCopy: true,
    ...overrides,
  };
}

function fieldValue(node, field) {
  const input = findNode(node, (candidate) => hasProp(candidate, "data-personal-bot-field") && candidate.props["data-personal-bot-field"] === field);
  return input.props.value;
}

function renderPaneComponent(Component, props) {
  const renderer = new TestRenderer(Component, props);
  renderer.render();
  return renderer;
}

function sameDeps(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (!Object.is(left[index], right[index])) return false;
  }
  return true;
}

class TestRenderer {
  constructor(Component, props) {
    this.Component = Component;
    this.props = props;
    this.hooks = [];
    this.pendingEffects = [];
    this.nextHookIndex = 0;
    this.dirty = false;
    this.unmounted = false;
    this.tree = null;
    this.trees = [];
    this.id = ++nextRendererId;
  }

  render() {
    if (this.unmounted) throw new Error("renderer is unmounted");
    let guard = 0;
    do {
      this.dirty = false;
      this.nextHookIndex = 0;
      this.pendingEffects = [];
      currentRenderer = this;
      try {
        this.tree = this.Component(this.props);
        this.trees.push(this.tree);
      } finally {
        currentRenderer = null;
      }
      const effects = this.pendingEffects;
      this.pendingEffects = [];
      for (const { index, callback, deps } of effects) {
        const slot = this.hooks[index];
        const changed = !slot.hasRun || deps === undefined || !sameDeps(slot.deps, deps);
        if (!changed) continue;
        if (typeof slot.cleanup === "function") {
          const cleanup = slot.cleanup;
          slot.cleanup = undefined;
          cleanup();
        }
        slot.hasRun = true;
        slot.deps = deps;
        const cleanup = callback();
        slot.cleanup = typeof cleanup === "function" ? cleanup : undefined;
      }
      guard += 1;
      if (guard > 20) throw new Error("test renderer did not settle");
    } while (this.dirty);
    return this.tree;
  }

  flush() {
    if (!this.unmounted) this.render();
  }

  unmount() {
    if (this.unmounted) return;
    this.unmounted = true;
    for (const slot of this.hooks) {
      if (slot && slot.kind === "effect" && typeof slot.cleanup === "function") {
        const cleanup = slot.cleanup;
        slot.cleanup = undefined;
        cleanup();
      }
    }
  }

  takeIndex() {
    const index = this.nextHookIndex;
    this.nextHookIndex += 1;
    return index;
  }

  slot(index, make) {
    let slot = this.hooks[index];
    if (slot === undefined) {
      slot = make();
      this.hooks[index] = slot;
    }
    return slot;
  }

  useId() {
    const index = this.takeIndex();
    return this.slot(index, () => ({ kind: "id", value: `:r${this.id}:${index}` })).value;
  }

  useState(initial) {
    const index = this.takeIndex();
    const slot = this.slot(index, () => ({
      kind: "state",
      value: typeof initial === "function" ? initial() : initial,
    }));
    const setState = (nextValue) => {
      const resolved = typeof nextValue === "function" ? nextValue(slot.value) : nextValue;
      if (Object.is(resolved, slot.value)) return;
      slot.value = resolved;
      this.dirty = true;
    };
    return [slot.value, setState];
  }

  useRef(initial) {
    const index = this.takeIndex();
    return this.slot(index, () => ({ kind: "ref", ref: { current: initial } })).ref;
  }

  useEffect(callback, deps) {
    const index = this.takeIndex();
    const slot = this.slot(index, () => ({
      kind: "effect",
      deps: undefined,
      cleanup: undefined,
      hasRun: false,
    }));
    this.pendingEffects.push({ index, slot, callback, deps });
  }
}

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

class FakeSessions {
  constructor(options = {}) {
    this.catalog = new Set(options.catalog || ["bot-session-1"]);
    this.refreshAdds = [...(options.refreshAdds || [])];
    this.faceSnapshot = {
      openState: "open",
      removed: false,
      running: false,
      ...(options.faceSnapshot || {}),
    };
    this.retainError = options.retainError || null;
    this.refreshCalls = 0;
    this.retains = [];
    this.releases = 0;
    this.listSubscribers = new Set();
    this.faceSubscribers = new Set();

    const self = this;
    this.sessions = {
      list: {
        getSnapshot: () => ({
          byId: Object.fromEntries([...self.catalog].map((id) => [id, { id, ...(options.summary || {}) }])),
        }),
        subscribe: (callback) => {
          self.listSubscribers.add(callback);
          return () => self.listSubscribers.delete(callback);
        },
      },
      refresh: () => {
        self.refreshCalls += 1;
        for (const id of self.refreshAdds) self.catalog.add(id);
        for (const callback of [...self.listSubscribers]) callback();
        return Promise.resolve();
      },
      retain: (sessionId, retainOptions) => self.retain(sessionId, retainOptions),
    };
  }

  notifyFace() {
    for (const callback of [...this.faceSubscribers]) callback();
  }

  setFace(patch) {
    Object.assign(this.faceSnapshot, patch);
    this.notifyFace();
  }

  retain(sessionId, retainOptions) {
    this.retains.push({ sessionId, options: retainOptions });
    if (this.retainError) throw this.retainError;
    const self = this;
    const face = {
      getSnapshot: () => ({ ...self.faceSnapshot }),
      subscribe: (callback) => {
        self.faceSubscribers.add(callback);
        return () => self.faceSubscribers.delete(callback);
      },
    };
    const reference = {
      sessionId,
      binding: { session: face },
      ready: Promise.resolve(),
      release: () => {
        self.releases += 1;
        reference._released = true;
      },
    };
    reference._released = false;
    return reference;
  }
}

function hasProp(node, name) {
  return Boolean(node && node.props && Object.prototype.hasOwnProperty.call(node.props, name));
}

function findNode(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object") return null;
  if (node.props && predicate(node)) return node;
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      const found = findNode(child, predicate);
      if (found) return found;
    }
  }
  return null;
}

function collectNodes(node, predicate, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, predicate, out);
    return out;
  }
  if (!node || typeof node !== "object") return out;
  if (node.props && predicate(node)) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectNodes(child, predicate, out);
  }
  return out;
}

function releasedSessionProviders(renderer, from = 0) {
  const found = [];
  for (const tree of renderer.trees.slice(from)) {
    const providers = collectNodes(tree, (node) => node.type === "SessionProvider" && node.props.session);
    for (const provider of providers) {
      if (provider.props.session._released) found.push(provider);
    }
  }
  return found;
}

function viewState(renderer) {
  const root = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-panel"));
  return root?.props["data-personal-bot-state"];
}

function findButton(renderer, attribute) {
  return findNode(renderer.tree, (node) => node.type === "button" && hasProp(node, attribute));
}

function findComponent(renderer, name) {
  return findNode(renderer.tree, (node) => node.type && node.type.name === name);
}

/** The floating avatar is a child of the pet layer, so its props are in the tree. */
function petProps(renderer) {
  const pet = findComponent(renderer, "BotPet");
  return pet ? pet.props : null;
}

function collectText(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(" ");
  if (!node || typeof node !== "object") return "";
  return collectText(node.children);
}

function mountPanel(fetchImpl, sessionOptions = {}) {
  let registration;
  const local = new Map();
  const sandbox = {
    window: {
      localStorage: { getItem: key => local.get(key), setItem: (key, value) => local.set(key, value), removeItem: key => local.delete(key) },
      Notification: sessionOptions.Notification || { permission: "granted" },
      ...sessionOptions.window,
      __ModuleLoader__: {
        load(value) {
          registration = value;
        },
      },
    },
    console,
    setTimeout,
    clearTimeout,
    AbortController,
    fetch: fetchImpl,
  };
  vm.runInNewContext(BUNDLE_SOURCE, sandbox, { filename: "client.js" });

  let store;
  let component;
  const fakeSessions = new FakeSessions(sessionOptions);
  const plugin = registration.factory((id) => {
    if (id === "react") return fakeReact;
    throw new Error(`unexpected external require: ${id}`);
  });
  const registrations = [];
  const ctx = {
    effect(callback) {
      const dispose = callback();
      return () => {
        if (typeof dispose === "function") dispose();
      };
    },
    locale: {
      register() { return () => {}; },
      bind() { return (key) => key; },
    },
    slots: {
      inject(_key, callback) { return callback(); },
      register(options, entry) {
        registrations.push({ options, component: entry });
        return () => {};
      },
    },
    uiWorkspace: { openWorkspace() {} },
    layout: sessionOptions.layout,
    sessions: fakeSessions.sessions,
    uiConversation: { events: { register() { return () => {}; } } },
  };
  plugin.apply(ctx);
  const main = registrations.find((entry) => entry.options.name === "main");
  assert.ok(main, "main panel registration must exist");
  component = main.component;
  store = main.options.inject().hooks.bot;

  const panelState = { activePanelId: "personal-bot" };
  const props = {
    t: (key) => key,
    useBot: (selector) => selector(store.getSnapshot()),
    usePanelInfo: (selector) => selector(panelState),
    sessions: fakeSessions.sessions,
    SessionProvider: "SessionProvider",
    renderSlot: (slot, slotProps) => createElement("div", {
      "data-personal-bot-slot": slot,
      ...(slotProps || {}),
    }),
  };
  const renderer = new TestRenderer(component, props);
  return { renderer, store, panelState, props, fakeSessions };
}

async function settle(renderer, rounds = 4) {
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!renderer.unmounted) renderer.flush();
  }
}

async function waitFor(predicate, renderer) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (predicate()) return;
    await settle(renderer, 1);
  }
  throw new Error("condition was not reached");
}

test("unmounting while ensure is in flight never navigates", async () => {
  const post = deferred();
  let posts = 0;
  const fetchImpl = (url, init) => {
    if (init.method === "POST") {
      posts += 1;
      return post.promise;
    }
    return Promise.resolve(response(200, { ok: true, state: "none" }));
  };
  const { renderer, store } = mountPanel(fetchImpl);
  renderer.render();
  await settle(renderer);
  assert.equal(viewState(renderer), "welcome");

  findButton(renderer, "data-personal-bot-start").props.onClick();
  assert.equal(posts, 1);

  renderer.unmount();
  post.resolve(response(200, { ok: true, created: true, state: "ready", bot: bot() }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(store.getSnapshot().state, "ready");
});

test("reconnecting recovers a failed first read once and never repeats onboarding", async () => {
  const events = new EventTarget();
  let reads = 0, writes = 0;
  const { renderer, store } = mountPanel(async (url, init) => {
    if (init.method === "POST") { writes++; throw Error("lost acknowledgement"); }
    if (url.endsWith("/bot") && ++reads === 1) throw Error("offline");
    return response(200, { ok: true, state: "none" });
  }, { window: { addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events) } });
  renderer.render();
  await settle(renderer);
  assert.equal(store.getSnapshot().error.code, "network");
  events.dispatchEvent(new Event("online"));
  events.dispatchEvent(new Event("online"));
  await settle(renderer);
  assert.equal(viewState(renderer), "welcome");
  assert.equal(reads, 2);
  await store.ensure();
  renderer.flush();
  events.dispatchEvent(new Event("online"));
  await settle(renderer);
  assert.equal(writes, 1);
  assert.equal(reads, 2);
  assert.ok(store.getSnapshot().ensureError);
  renderer.unmount();
});

test("deactivating the panel while ensure is in flight never navigates", async () => {
  const post = deferred();
  let posts = 0;
  const fetchImpl = (url, init) => {
    if (init.method === "POST") {
      posts += 1;
      return post.promise;
    }
    return Promise.resolve(response(200, { ok: true, state: "none" }));
  };
  const { renderer, store, panelState } = mountPanel(fetchImpl);
  renderer.render();
  await settle(renderer);
  assert.equal(viewState(renderer), "welcome");

  findButton(renderer, "data-personal-bot-start").props.onClick();
  assert.equal(posts, 1);
  panelState.activePanelId = null;
  renderer.flush();

  post.resolve(response(200, { ok: true, created: true, state: "ready", bot: bot() }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(store.getSnapshot().state, "ready");
});

test("re-entering while ensure is in flight stays in place and attaches the ready Session", async () => {
  let gets = 0;
  let posts = 0;
  const post = deferred();
  const fetchImpl = (url, init) => {
    if (init.method === "POST") {
      posts += 1;
      return post.promise;
    }
    gets += 1;
    return Promise.resolve(response(200, gets === 1
      ? { ok: true, state: "none" }
      : { ok: true, state: "ready", bot: bot() }));
  };
  const { renderer, store, panelState, fakeSessions } = mountPanel(fetchImpl);
  renderer.render();
  await settle(renderer);
  assert.equal(viewState(renderer), "welcome");

  findButton(renderer, "data-personal-bot-start").props.onClick();
  assert.equal(posts, 1);

  // Leave and come back before the first ensure request settles. The new
  // activation's GET reports the newly created session as ready, but the
  // still-pending ensure must keep the panel loading until it finishes.
  panelState.activePanelId = null;
  renderer.flush();
  panelState.activePanelId = "personal-bot";
  renderer.flush();
  await waitFor(() => store.getSnapshot().state === "ready", renderer);
  await settle(renderer);
  assert.equal(store.getSnapshot().ensuring, true);
  assert.equal(viewState(renderer), "opening");
  assert.equal(fakeSessions.retains.length, 0);

  // Once ensure succeeds, the current activation attaches the Session in
  // place. The stale handler from the previous activation must not navigate.
  post.resolve(response(200, { ok: true, created: true, state: "ready", bot: bot() }));
  await waitFor(() => viewState(renderer) === "chat", renderer);
  assert.equal(fakeSessions.retains.length, 1);
  assert.equal(posts, 1);
});

test("an ensure failure blocks refresh-discovered ready state; retry uses ensure and attaches in place", async () => {
  let gets = 0;
  let posts = 0;
  const secondPost = deferred();
  const fetchImpl = (url, init) => {
    if (init.method === "POST") {
      posts += 1;
      if (posts === 1) {
        return Promise.resolve(response(200, {
          ok: false,
          code: "PERSONAL_BOT_ONBOARDING_FAILED",
          message: "greeting failed",
        }));
      }
      return secondPost.promise;
    }
    gets += 1;
    return Promise.resolve(response(200, gets === 1
      ? { ok: true, state: "none" }
      : { ok: true, state: "ready", bot: bot() }));
  };
  const { renderer, store, fakeSessions } = mountPanel(fetchImpl);
  renderer.render();
  await settle(renderer);
  assert.equal(viewState(renderer), "welcome");

  findButton(renderer, "data-personal-bot-start").props.onClick();
  await waitFor(() => Boolean(store.getSnapshot().ensureError), renderer);
  assert.equal(viewState(renderer), "error");
  assert.equal(
    findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-panel")).props["data-personal-bot-error-source"],
    "ensure",
  );
  assert.equal(collectText(renderer.tree).includes("greeting failed"), false);

  // A later GET discovers the created session. The failed ensure stays in
  // error and the panel must not auto-open through that refresh.
  await store.refresh();
  await settle(renderer);
  assert.equal(store.getSnapshot().state, "ready");
  assert.ok(store.getSnapshot().ensureError);
  assert.equal(viewState(renderer), "error");
  assert.equal(fakeSessions.retains.length, 0);

  const retry = findButton(renderer, "data-personal-bot-retry");
  assert.ok(retry);
  const getsBeforeRetry = gets;
  retry.props.onClick();
  assert.equal(posts, 2, "retry must call ensure again");
  assert.equal(gets, getsBeforeRetry, "retry must not replace ensure with a GET");
  secondPost.resolve(response(200, {
    ok: true,
    created: false,
    state: "ready",
    bot: bot(),
  }));
  await waitFor(() => viewState(renderer) === "chat", renderer);
  assert.equal(fakeSessions.retains.length, 1);
});

test("a ready Bot embeds its Session in place under the floating avatar, with no header and no native-open button", async () => {
  const fetchImpl = () => Promise.resolve(response(200, { ok: true, state: "ready", bot: bot() }));
  const { renderer, fakeSessions } = mountPanel(fetchImpl);
  renderer.render();
  await waitFor(() => viewState(renderer) === "chat", renderer);

  assert.equal(fakeSessions.retains.length, 1);
  assert.equal(fakeSessions.retains[0].options.source, "personalBotPanel");
  assert.deepEqual({ ...fakeSessions.retains[0].options.facets }, { conversation: true });

  const panel = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-panel"));
  assert.equal(panel.props["data-personal-bot-state"], "chat");
  assert.match(panel.props.className, /dpb-panel--chat/);
  assert.ok(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-chat")));

  const provider = findNode(renderer.tree, (node) => node.type === "SessionProvider" && node.props.session);
  assert.ok(provider, "the embedded child must be wrapped in the retained Session reference");
  assert.equal(provider.props.session.sessionId, "bot-session-1");
  assert.ok(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-slot")
    && node.props["data-personal-bot-slot"] === "personal-bot.chat"));

  // No header bar and no native-open button: the avatar floats over the
  // conversation inside the body.
  assert.equal(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-header")), null);
  assert.equal(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-open-native")), null);
  assert.equal(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-detail-toggle")), null);
  const layer = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-pet-layer"));
  assert.ok(layer);
  const pet = petProps(renderer);
  assert.ok(pet);
  assert.equal(pet.status, "ready");
  assert.equal(pet.statusLabel, "chat.status.ready");
  assert.equal(pet.name, "character.name");
  assert.equal(pet.activateLabel, "pet.activate");
  assert.equal(pet.expanded, false);
  assert.equal(pet.badgeCount, 0);
  assert.equal(pet.active, false);
  assert.equal(typeof pet.onActivate, "function");

  fakeSessions.setFace({ running: true });
  await settle(renderer);
  const workingPet = petProps(renderer);
  assert.equal(workingPet.status, "working");
  assert.equal(workingPet.statusLabel, "chat.status.working");
  fakeSessions.setFace({ running: false });
  await settle(renderer);
  assert.equal(petProps(renderer).status, "ready");
  assert.equal(petProps(renderer).statusLabel, "chat.status.ready");

  renderer.unmount();
  assert.equal(fakeSessions.releases, 1);
});

async function until(predicate) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("condition was not reached");
}

test("the panel follows a Bot Session that moved while it was open", async () => {
  let gets = 0;
  const fetchImpl = () => {
    gets += 1;
    return Promise.resolve(response(200, {
      ok: true,
      state: "ready",
      bot: bot(gets === 1 ? "bot-session-1" : "bot-session-2"),
    }));
  };
  const { renderer, fakeSessions } = mountPanel(fetchImpl, {
    catalog: ["bot-session-1", "bot-session-2"],
  });
  renderer.render();
  await waitFor(() => viewState(renderer) === "chat", renderer);
  assert.equal(fakeSessions.retains.length, 1);
  assert.equal(fakeSessions.retains[0].sessionId, "bot-session-1");

  // The Bot finishes a turn: the panel re-reads the registration quietly and
  // re-attaches when the Bot now lives in another Session.
  fakeSessions.setFace({ running: true });
  await settle(renderer);
  const getsBefore = gets;
  fakeSessions.setFace({ running: false });
  await settle(renderer);
  await until(() => gets > getsBefore);
  await waitFor(() => fakeSessions.retains.length === 2, "re-attach to the moved Bot");
  await waitFor(() => viewState(renderer) === "chat", renderer);
  assert.equal(fakeSessions.retains[1].sessionId, "bot-session-2");
  assert.equal(fakeSessions.releases, 1);

  // An unchanged answer never releases the open chat.
  const retained = fakeSessions.retains.length;
  const released = fakeSessions.releases;
  fakeSessions.setFace({ running: true });
  await settle(renderer);
  fakeSessions.setFace({ running: false });
  await settle(renderer);
  await until(() => gets > getsBefore + 1);
  await settle(renderer);
  assert.equal(fakeSessions.retains.length, retained);
  assert.equal(fakeSessions.releases, released);
  assert.equal(viewState(renderer), "chat");
});

test("switching the registered Bot Session releases the previous reference in place", async () => {
  let gets = 0;
  const fetchImpl = () => {
    gets += 1;
    return Promise.resolve(response(200, {
      ok: true,
      state: "ready",
      bot: bot(gets === 1 ? "bot-session-1" : "bot-session-2"),
    }));
  };
  const { renderer, store, fakeSessions } = mountPanel(fetchImpl, {
    catalog: ["bot-session-1", "bot-session-2"],
  });
  renderer.render();
  await waitFor(() => viewState(renderer) === "chat", renderer);
  assert.equal(fakeSessions.retains.length, 1);
  assert.equal(fakeSessions.retains[0].sessionId, "bot-session-1");

  await store.refresh();
  await waitFor(() => viewState(renderer) === "chat"
    && fakeSessions.retains.length === 2
    && fakeSessions.retains[1].sessionId === "bot-session-2", renderer);

  assert.equal(fakeSessions.releases, 1);
});

test("a Session open error shows the attach error and retry reacquires the reference in place", async () => {
  const fetchImpl = () => Promise.resolve(response(200, { ok: true, state: "ready", bot: bot() }));
  const { renderer, fakeSessions } = mountPanel(fetchImpl, {
    faceSnapshot: { openState: "error", openError: new Error("open failed") },
  });
  renderer.render();
  await waitFor(() => viewState(renderer) === "error", renderer);

  const panel = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-panel"));
  assert.equal(panel.props["data-personal-bot-error-source"], "attach");
  const alert = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-error"));
  assert.equal(alert.props["data-personal-bot-error-code"], "session-open-failed");
  assert.ok(collectText(renderer.tree).includes("error.body.sessionOpen"));

  const pet = petProps(renderer);
  assert.ok(pet);
  assert.equal(pet.status, "error");
  assert.equal(pet.statusLabel, "chat.status.error");

  fakeSessions.setFace({ openState: "open", openError: undefined });
  const retry = findButton(renderer, "data-personal-bot-retry");
  assert.ok(retry);
  retry.props.onClick();
  await waitFor(() => viewState(renderer) === "chat", renderer);

  assert.equal(fakeSessions.retains.length, 2);
  assert.equal(fakeSessions.releases, 1);
});

test("re-entering a ready Bot never renders a released Session reference", async () => {
  let gets = 0;
  const secondGet = deferred();
  const fetchImpl = () => {
    gets += 1;
    return gets === 1
      ? Promise.resolve(response(200, { ok: true, state: "ready", bot: bot() }))
      : secondGet.promise;
  };
  const { renderer, fakeSessions, panelState } = mountPanel(fetchImpl);
  renderer.render();
  await waitFor(() => viewState(renderer) === "chat", renderer);
  assert.equal(fakeSessions.retains.length, 1);
  assert.equal(fakeSessions.releases, 0);

  panelState.activePanelId = null;
  renderer.flush();
  await settle(renderer);
  assert.equal(fakeSessions.releases, 1);

  const releasedScanStart = renderer.trees.length;
  panelState.activePanelId = "personal-bot";
  renderer.flush();
  secondGet.resolve(response(200, { ok: true, state: "ready", bot: bot() }));
  await waitFor(() => viewState(renderer) === "chat" && fakeSessions.retains.length === 2, renderer);

  assert.equal(fakeSessions.releases, 1);
  assert.deepEqual(releasedSessionProviders(renderer, releasedScanStart), []);
});

test("the welcome view introduces Xixi with the circular whale-girl avatar", async () => {
  const fetchImpl = () => Promise.resolve(response(200, { ok: true, state: "none" }));
  const { renderer } = mountPanel(fetchImpl);
  renderer.render();
  await waitFor(() => viewState(renderer) === "welcome", renderer);

  const panel = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-panel"));
  assert.equal(panel.props["data-personal-bot-character"], "xixi");

  const label = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-character-label"));
  assert.ok(label);
  assert.match(collectText(label), /character\.role/);
  assert.match(collectText(label), /character\.name/);
  assert.match(collectText(renderer.tree), /hero\.tagline/);

  const avatar = findComponent(renderer, "BotCharacterAvatar");
  assert.ok(avatar);
  assert.equal(avatar.props.decorative, true);
  assert.equal(findComponent(renderer, "BotCharacterPortrait"), null);
});

function createPetTestWindow(options) {
  const listeners = new Map();
  const timers = new Map();
  const values = new Map();
  const queries = new Map();
  let timerSequence = 0;

  const window = {
    localStorage: {
      getItem: (key) => (values.has(key) ? values.get(key) : null),
      setItem: (key, value) => { values.set(key, String(value)); },
      removeItem: (key) => { values.delete(key); },
    },
    setTimeout(callback, delay) {
      const id = ++timerSequence;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    matchMedia(media) {
      let query = queries.get(media);
      if (!query) {
        const changeListeners = new Set();
        query = {
          media,
          matches: Boolean(options.reducedMotion),
          addEventListener(type, listener) {
            if (type === "change") changeListeners.add(listener);
          },
          removeEventListener(type, listener) {
            changeListeners.delete(listener);
          },
          setMatches(value) {
            this.matches = Boolean(value);
            for (const listener of [...changeListeners]) listener({ matches: this.matches, media });
          },
          changeListenerCount() {
            return changeListeners.size;
          },
        };
        queries.set(media, query);
      }
      return query;
    },
  };

  return {
    window,
    values,
    timers,
    queries,
    listenerCount(type) {
      return (listeners.get(type) || new Set()).size;
    },
    totalListeners() {
      let count = 0;
      for (const set of listeners.values()) count += set.size;
      return count;
    },
  };
}

function mountPet(options = {}) {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const previousWindow = globalThis.window;
  const petWindow = createPetTestWindow({
    reducedMotion: options.reducedMotion !== false,
  });
  globalThis.window = petWindow.window;

  const props = {
    status: "ready",
    statusLabel: "Ready",
    name: "Xixi",
    activateLabel: "Open details",
    ...(options.props || {}),
  };
  const renderer = new TestRenderer(PetBotComponent, props);
  function restoreGlobals() {
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
  }
  let restored = false;
  function cleanup() {
    try {
      renderer.unmount();
    } finally {
      if (!restored) {
        restored = true;
        restoreGlobals();
      }
    }
  }

  try {
    renderer.render();
  } catch (error) {
    restoreGlobals();
    throw error;
  }

  return {
    renderer,
    props,
    window: petWindow.window,
    values: petWindow.values,
    timers: petWindow.timers,
    listenerCount: petWindow.listenerCount,
    totalListeners: petWindow.totalListeners,
    query: petWindow.queries.get("(prefers-reduced-motion: reduce)"),
    flush: () => renderer.flush(),
    cleanup,
  };
}

function petElement(harness, attribute) {
  return findNode(harness.renderer.tree, (node) => hasProp(node, attribute));
}

test("BotPet renders the circular avatar with the sprite crop and the status label", () => {
  const harness = mountPet({ props: { status: "working", statusLabel: "Working", onActivate: () => {} } });
  try {
    const avatar = petElement(harness, "data-personal-bot-pet-avatar");
    assert.ok(avatar);
    assert.equal(avatar.props["data-state"], "working");

    const pet = petElement(harness, "data-personal-bot-pet");
    const style = pet.props.style;
    assert.equal(style["--dpb-pet-cell-w"], petModel.PET_CELL_WIDTH + "px");
    assert.equal(style["--dpb-pet-cell-h"], petModel.PET_CELL_HEIGHT + "px");
    assert.equal(style["--dpb-pet-crop"], String(petModel.PET_AVATAR_CROP.size));
    assert.equal(style["--dpb-pet-crop-x"], petModel.PET_AVATAR_CROP.x + "px");
    assert.equal(style["--dpb-pet-crop-y"], petModel.PET_AVATAR_CROP.y + "px");
    assert.equal(style["--dpb-pet-row"], String(petModel.trackForStatus("working").row));
    assert.equal(style["--dpb-pet-frame"], "0");
    // Nothing positions the avatar: no left or top of its own.
    assert.equal("left" in style, false);
    assert.equal("top" in style, false);

    const sprite = petElement(harness, "data-personal-bot-pet-sprite");
    assert.ok(sprite);
    assert.equal(sprite.children[0].type, "img");
    assert.equal(sprite.children[0].props["aria-hidden"], true);

    const status = petElement(harness, "data-personal-bot-status");
    assert.ok(status);
    assert.equal(status.props["data-personal-bot-status"], "working");
    assert.equal(status.props["aria-live"], "polite");
    assert.match(collectText(status), /Working/);
    assert.equal(collectText(petElement(harness, "data-personal-bot-pet-name")), "Xixi");

    // The circle is drawn by the clipped sprite and ring, and the label
    // reads "name › status" like the Dot.
    assert.ok(petElement(harness, "data-personal-bot-pet-ring"));
    assert.match(collectText(petElement(harness, "data-personal-bot-pet-label")), /^Xixi ›\s+Working$/);

    // The whole circle is one button that opens the details.
    const handle = petElement(harness, "data-personal-bot-pet-handle");
    assert.equal(handle.type, "button");
    assert.equal(handle.props["aria-label"], "Open details");
    assert.equal(handle.props.title, "Open details");
    assert.equal(handle.props["aria-expanded"], undefined);
    assert.equal(typeof handle.props.onClick, "function");
    const label = petElement(harness, "data-personal-bot-pet-label");
    assert.equal(label.type, "button");
    assert.equal(label.props.onClick, handle.props.onClick);
  } finally {
    harness.cleanup();
  }
});

test("BotPet is fixed in place: no drag, no keyboard movement, no listeners, no stored position", () => {
  const activations = [];
  const harness = mountPet({
    props: {
      onActivate: () => activations.push("activate"),
      expanded: true,
    },
  });
  try {
    // A stale entry from the draggable version must be neither read nor written.
    harness.values.set(petModel.LEGACY_PET_POSITION_KEY, JSON.stringify({ x: 0.9, y: 0.8 }));
    harness.flush();

    const pet = petElement(harness, "data-personal-bot-pet");
    assert.equal(pet.props["data-positioned"], undefined);
    assert.equal(pet.props["data-dragging"], undefined);
    assert.equal("left" in pet.props.style, false);
    assert.equal("top" in pet.props.style, false);

    const handle = petElement(harness, "data-personal-bot-pet-handle");
    for (const handler of ["onPointerDown", "onPointerMove", "onPointerUp", "onLostPointerCapture", "onKeyDown"]) {
      assert.equal(handle.props[handler], undefined, `${handler} must be gone`);
    }
    assert.equal(petElement(harness, "data-personal-bot-pet-reset"), null);
    assert.equal(petElement(harness, "data-personal-bot-pet-hint"), null);
    assert.equal(harness.totalListeners(), 0, "the avatar must not listen on the window");
    assert.equal(harness.values.get(petModel.LEGACY_PET_POSITION_KEY), JSON.stringify({ x: 0.9, y: 0.8 }));

    // The only interaction is the button: a mouse, keyboard or screen-reader
    // click all arrive as onClick, and the button reports the pane state.
    assert.equal(handle.props["aria-expanded"], "true");
    handle.props.onClick({ detail: 1 });
    handle.props.onClick({ detail: 0 });
    assert.deepEqual(activations, ["activate", "activate"]);
    assert.equal(harness.values.size, 1, "activating must not store anything");
  } finally {
    harness.cleanup();
  }
});

test("BotPet stops and restarts its animation timers with reduced motion and cleans up on unmount", () => {
  const harness = mountPet({ reducedMotion: false });
  try {
    assert.equal(harness.timers.size, 1);
    assert.equal(harness.query.changeListenerCount(), 1);
    harness.query.setMatches(true);
    harness.flush();
    assert.equal(harness.timers.size, 0);
    harness.query.setMatches(false);
    harness.flush();
    assert.equal(harness.timers.size, 1);
    assert.equal(harness.totalListeners(), 0);

    harness.renderer.unmount();
    assert.equal(harness.timers.size, 0);
    assert.equal(harness.query.changeListenerCount(), 0);
    assert.equal(harness.totalListeners(), 0);
  } finally {
    harness.cleanup();
  }
});

test("the unread badge targets the newest receipt and only visible results count as seen", async () => {
  const statusBody = {
    ok: true,
    host: { hostname: "studio.local", platform: "darwin" },
    results: [
      {
        taskId: "task-2",
        noticeId: "b".repeat(32),
        targetSessionId: "session-b",
        targetTitle: "Fix the order page",
        state: "completed",
        resultText: { text: "Shipped the fix.", truncated: false },
        resultEmpty: false,
        failureReason: null,
        terminalAt: "2026-12-16T09:30:00.000Z",
      },
      {
        taskId: "task-1",
        targetSessionId: "session-a",
        targetTitle: null,
        state: "failed",
        resultText: "",
        resultEmpty: true,
        failureReason: "cancelled",
        terminalAt: "2026-12-16T08:00:00.000Z",
      },
    ],
  };
  const requested = [];
  const fetchImpl = (url, init) => {
    requested.push(`${init.method} ${url}`);
    if (url.endsWith("/status")) return Promise.resolve(response(200, statusBody));
    return Promise.resolve(response(200, { ok: true, state: "ready", bot: bot() }));
  };
  const { renderer, props } = mountPanel(fetchImpl, {
    summary: { updatedAt: Date.now() - 5 * 60000, cwd: "/tmp/personal-bot/home" },
  });
  props.promptBot = () => true;
  renderer.render();
  await waitFor(() => viewState(renderer) === "chat", renderer);

  // Results the user has not seen are announced by the header badge and the
  // pill under the avatar, and the pane is closed until asked for.
  await waitFor(() => petProps(renderer).badgeCount === 2, renderer);
  assert.equal(petProps(renderer).activateLabel, "detail.toggleUnseen");
  assert.equal(findComponent(renderer, "BotCharacterPane"), null);
  const resultsPill = petProps(renderer).pill;
  assert.equal(resultsPill.state, "results");
  assert.equal(resultsPill.text, "detail.results.new");
  assert.equal(resultsPill.actionLabel, "detail.results.view");

  resultsPill.onAction();
  await waitFor(() => findComponent(renderer, "BotCharacterPane")?.props.phase === "ready", renderer);
  const pane = findComponent(renderer, "BotCharacterPane");
  assert.equal(pane.props.pageRequest.id, "b".repeat(32));
  assert.ok(requested.includes("GET /api/personal-bot/status"));
  assert.deepEqual(Array.from(pane.props.results, (result) => result.taskId), ["task-2", "task-1"]);
  assert.equal(pane.props.results[0].resultText, "Shipped the fix.");
  assert.equal(pane.props.results[1].failureReason, "cancelled");
  assert.equal(pane.props.host.hostname, "studio.local");
  assert.equal(pane.props.host.platform, "darwin");
  assert.equal(pane.props.cwd, "/tmp/personal-bot/home");
  assert.equal(typeof pane.props.lastActiveAt, "number");
  assert.equal(pane.props.noticeOptions.tasks, false);

  // Opening the pane alone must not consume receipts below the fold.
  assert.equal(petProps(renderer).badgeCount, 2);
  pane.props.onSeen(["task-2"]);
  await waitFor(() => petProps(renderer).badgeCount === 1, renderer);
  pane.props.onSeen(["task-1"]);
  await waitFor(() => petProps(renderer).badgeCount === 0, renderer);
  assert.equal(petProps(renderer).pill, null);

  // Quick actions prefill the Bot's composer through the injected bridge.
  const prompts = [];
  props.promptBot = (sessionId, prompt, notice) => {
    prompts.push({ sessionId, prompt, notice });
    return true;
  };
  renderer.flush();
  const invoke = findComponent(renderer, "BotCharacterPane").props.onQuickAction;
  invoke("detail.quick.prompt.tasks", { replace: true });
  invoke("detail.results.askPrompt");
  assert.deepEqual(prompts, [
    { sessionId: "bot-session-1", prompt: "detail.quick.prompt.tasks", notice: undefined },
    { sessionId: "bot-session-1", prompt: "detail.results.askPrompt", notice: "detail.quick.draftKept" },
  ]);

  // The notification switch persists, and the pane closes again.
  findComponent(renderer, "BotCharacterPane").props.onToggleNotifications();
  await waitFor(() => findComponent(renderer, "BotCharacterPane").props.noticeOptions.tasks === true, renderer);
  findComponent(renderer, "BotCharacterPane").props.onClose();
  await waitFor(() => findComponent(renderer, "BotCharacterPane") === null, renderer);
  assert.equal(petProps(renderer).expanded, false);
});

test("a new cloud draft opens settings once and waits for the user to close an active desktop", async () => {
  let poll;
  let draft = { id: "draft-1" };
  let requests = [];
  const { renderer } = mountPanel(async url => response(200, url.endsWith("/status")
    ? { ok: true, counts: {}, results: [], active: [] }
    : { ok: true, state: "ready", bot: bot() }), {
    window: {
      fetch: async () => response(200, { requests, cloud: { host: "test.invalid" }, cloudSetup: { draft } }),
      setTimeout: callback => { poll = callback; },
      addEventListener: () => {}, removeEventListener: () => {}, clearInterval: () => {},
      setInterval: () => {},
      clearTimeout: () => {},
    },
  });
  const pane = () => findComponent(renderer, "BotCharacterPane");
  const desktop = () => findComponent(renderer, "Viewer");
  const button = label => findNode(renderer.tree, node => node.type === "button" && node.props["aria-label"] === label);
  renderer.render();
  await waitFor(() => pane()?.props.pageRequest?.page === "settings", renderer);
  assert.equal(button("cloud.panel").props["aria-expanded"], true);
  pane().props.onClose();
  renderer.flush();
  await poll();
  renderer.flush();
  assert.equal(pane(), null);
  button("cloud.title").props.onClick();
  renderer.flush();
  assert.ok(desktop());
  draft = { id: "draft-2" };
  requests = [{ id: "decision" }];
  await poll();
  renderer.flush();
  assert.equal(pane(), null);
  desktop().props.close();
  renderer.flush();
  assert.equal(pane().props.pageRequest.page, "settings");
  assert.equal(petProps(renderer).pill.text, "plan.confirm");
  petProps(renderer).pill.onAction();
  renderer.flush();
  assert.equal(pane().props.pageRequest.page, "activity");
  renderer.unmount();
});

test("a background refresh cannot silently clear or replay an unconfirmed action", async () => {
  let poll;
  let writes = 0;
  let online = true;
  const { renderer } = mountPanel(async url => response(200, url.endsWith("/status")
    ? { ok: true, counts: {}, results: [], active: [] }
    : { ok: true, state: "ready", bot: bot() }), {
    window: {
      fetch: async (url, options) => {
        if (options.method === "POST") {
          writes++;
          throw new Error("response lost");
        }
        return response(online ? 200 : 503, { requests: [], cloudSetup: { draft: { id: "test" } } });
      },
      setTimeout: callback => { poll = callback; }, clearTimeout: () => {},
      addEventListener: () => {}, removeEventListener: () => {},
      clearInterval: () => {}, setInterval: () => {},
    },
  });
  const state = () => findComponent(renderer, "BotCharacterPane")?.props.personal;
  renderer.render();
  await waitFor(() => state()?.data, renderer);
  assert.equal(await state().request({ action: "preferences", text: "test" }), false);
  for (online of [false, true]) {
    await poll();
    renderer.flush();
    assert.equal(state().error, "change");
  }
  assert.equal(await state().request(), true);
  renderer.flush();
  assert.equal(state().error, false);
  assert.equal(writes, 1);
  renderer.unmount();
});

test("switching connections closes the previous viewer without opening the replacement desktop", async () => {
  let poll;
  let cloudSession = "first";
  const { renderer } = mountPanel(async url => response(200, url.endsWith("/status")
    ? { ok: true, counts: {}, results: [], active: [] }
    : { ok: true, state: "ready", bot: bot() }), {
    window: {
      fetch: async () => response(200, { requests: [], cloud: { host: "test.invalid" }, cloudSession }),
      setTimeout: callback => { poll = callback; }, clearTimeout: () => {},
      addEventListener: () => {}, removeEventListener: () => {},
      clearInterval: () => {}, setInterval: () => {},
    },
  });
  const desktop = () => findComponent(renderer, "Viewer");
  const button = () => findNode(renderer.tree, n => n.type === "button" && n.props["aria-label"] === "cloud.title");
  renderer.render();
  await waitFor(() => button(), renderer);
  button().props.onClick();
  renderer.flush();
  assert.ok(desktop());
  cloudSession = "second";
  await poll();
  renderer.flush();
  assert.equal(desktop(), null);
  assert.equal(button().props["aria-expanded"], false);
  renderer.unmount();
});

test("cloud refresh restores a disconnected display without replaying input or changing control", async () => {
  const source = readFileSync(path.join(ROOT, "src/client/cloud.cjs"), "utf8");
  for (const takeover of [false, true]) {
    const calls = [];
    let poll;
    const module = { exports: {} };
    const ownerActions = [];
    const state = { data: { takeover, cloudSession: "bound" }, request: async input => { ownerActions.push(input); return true; } };
    const fetch = async (_url, options) => {
      const { type, cloudSession } = JSON.parse(options.body);
      assert.equal(cloudSession, "bound");
      calls.push(type);
      if (type === "key") throw new Error("OFFLINE"); // Input delivery is uncertain.
      const result = type === "observe" ? { ok: false, code: "DESKTOP" } : { ok: true, image: "new" };
      return { ok: true, json: async () => result };
    };
    vm.runInNewContext(source, {
      module, require: createRequire(path.join(ROOT, "src/client/cloud.cjs")),
      AbortController, setTimeout, clearTimeout, window: { fetch }, document: { hidden: false },
      setInterval: callback => { poll = callback; return callback; },
      clearInterval: callback => { if (poll === callback) poll = null; },
    });
    const { Viewer } = module.exports.createCloud(fakeReact);
    const renderer = renderPaneComponent(Viewer, { state, t: paneT });
    const find = type => findNode(renderer.tree, node => node.type === type);
    const refresh = () => findNode(renderer.tree, node => node.props.title === "plan.refresh").props.onClick();
    await settle(renderer, 1);
    assert.ok(find("img"));
    assert.ok(poll);
    if (takeover) {
      // The owner had explicitly paused automatic refresh before typing.
      findNode(renderer.tree, node => node.type === "button" && collectText(node) === "cloud.pause").props.onClick();
      renderer.flush();
      const key = find("textarea").props.onKeyDown;
      for (const value of ["Enter", "Tab"]) key({ key: value, stopPropagation() {}, preventDefault() {} });
    } else {
      poll();
    }
    await settle(renderer, 1);
    assert.equal(find("img"), null);
    assert.equal(poll, null);
    assert.ok(findNode(renderer.tree, node => node.props.role === "alert"));
    await refresh();
    renderer.flush();
    assert.deepEqual(calls, ["start", takeover ? "key" : "observe", "start"]);
    assert.deepEqual(ownerActions, []);
    assert.ok(find("img"));
    assert.equal(Boolean(poll), !takeover);
    renderer.unmount();
  }
});

test("BotPet renders the status pill with its retry action only when one is offered", () => {
  const failures = [];
  const failed = mountPet({
    props: {
      status: "error",
      statusLabel: "Error",
      pill: { state: "error", text: "Failed", actionLabel: "Retry", onAction: () => failures.push("retry") },
    },
  });
  try {
    const pill = petElement(failed, "data-personal-bot-pill");
    assert.ok(pill);
    assert.equal(pill.props["data-state"], "error");
    assert.equal(pill.props.role, "alert");
    assert.equal(collectText(pill), "Failed Xixi › Retry");
    const action = petElement(failed, "data-personal-bot-pill-action");
    assert.equal(action.type, "button");
    action.props.onClick();
    assert.deepEqual(failures, ["retry"]);
  } finally {
    failed.cleanup();
  }

  const loading = mountPet({
    props: { status: "working", statusLabel: "Working", pill: { state: "loading", text: "Connecting", actionLabel: null, onAction: null } },
  });
  try {
    assert.match(collectText(petElement(loading, "data-personal-bot-pill")), /^Connecting Xixi\s*$/);
    assert.equal(petElement(loading, "data-personal-bot-pill-action"), null);
  } finally {
    loading.cleanup();
  }

  const plain = mountPet({ props: { status: "ready", statusLabel: "Ready" } });
  try {
    assert.equal(petElement(plain, "data-personal-bot-pill"), null);
  } finally {
    plain.cleanup();
  }
});

test("the character pane lists unfinished tasks, the task summary, and hands every card its data", () => {
  const prompts = [];
  const renderer = renderPaneComponent(PanelModule.BotCharacterPane, paneProps({
    onQuickAction: (prompt, options) => {
      assert.equal(options.replace, true);
      prompts.push(prompt);
    },
  }));
  const pane = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-detail"));
  assert.ok(pane);

  // Unfinished tasks come before the results, each as its own card element.
  const activeSection = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-active-section"));
  assert.ok(activeSection);
  const activeCards = collectNodes(renderer.tree, (node) => node.type === PanelModule.BotActiveTask);
  assert.deepEqual(activeCards.map((card) => card.props.task.taskId), ["a1", "a2"]);
  assert.deepEqual(activeCards.map((card) => card.props.task.state), ["running", "queued"]);
  assert.equal(activeCards[0].props.now, NOW);

  const resultCards = collectNodes(renderer.tree, (node) => node.type === PanelModule.BotResultCard);
  assert.deepEqual(resultCards.map((card) => card.props.result.taskId), ["r1", "r2", "r3"]);

  // The buckets are filled in and add up to the total; an unconfirmed
  // result is named so the numbers reconcile.
  const summary = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-summary"));
  assert.ok(summary);
  assert.equal(collectText(summary), "total 5 · active 2 · completed 1 · failed 1 · unknown 1");
  assert.equal(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-results-empty")), null);
  assert.equal(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-active-more")), null);
  assert.equal(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-results-more")), null);
  assert.equal(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-results-error")), null);

  const withoutUnknown = renderPaneComponent(PanelModule.BotCharacterPane, paneProps({
    counts: { total: 4, active: 2, completed: 1, failed: 1, unknown: 0 },
  }));
  assert.equal(collectText(findNode(withoutUnknown.tree, (node) => hasProp(node, "data-personal-bot-summary"))), "total 4 · active 2 · completed 1 · failed 1");

  // More tasks than the pane lists are reported, and a failed read is shown
  // beside the refresh button even when results are on screen.
  const crowded = renderPaneComponent(PanelModule.BotCharacterPane, paneProps({
    counts: { total: 30, active: 5, completed: 20, failed: 3, unknown: 2 },
    phase: "error",
  }));
  assert.equal(collectText(findNode(crowded.tree, (node) => hasProp(node, "data-personal-bot-active-more"))), "more-active 3");
  assert.equal(collectText(findNode(crowded.tree, (node) => hasProp(node, "data-personal-bot-results-more"))), "more-results 22");
  const errorNote = findNode(crowded.tree, (node) => hasProp(node, "data-personal-bot-results-error"));
  assert.equal(collectText(errorNote), "detail.results.error");
  assert.equal(errorNote.props.role, "status");

  // Quick actions, refresh, notifications and close reach their handlers.
  const quick = collectNodes(renderer.tree, (node) => hasProp(node, "data-personal-bot-quick"));
  assert.deepEqual(quick.map((button) => button.props["data-personal-bot-quick"]), ["sessions", "workspaces", "tasks"]);
  for (const button of quick) button.props.onClick();
  assert.deepEqual(prompts, ["detail.quick.prompt.sessions", "detail.quick.prompt.workspaces", "detail.quick.prompt.tasks"]);

  let refreshed = 0;
  let closed = 0;
  let toggled = 0;
  const handlers = renderPaneComponent(PanelModule.BotCharacterPane, paneProps({
    onRefresh: () => { refreshed += 1; },
    onClose: () => { closed += 1; },
    onToggleNotifications: () => { toggled += 1; },
  }));
  findButton(handlers, "data-personal-bot-results-refresh").props.onClick();
  findButton(handlers, "data-personal-bot-detail-close").props.onClick();
  const toggle = findNode(handlers.tree, (node) => hasProp(node, "data-personal-bot-notifications"));
  assert.equal(toggle.props.role, "switch");
  assert.equal(toggle.props["aria-checked"], "false");
  toggle.props.onClick();
  assert.deepEqual([refreshed, closed, toggled], [1, 1, 1]);
  const on = findNode(renderPaneComponent(PanelModule.BotCharacterPane, paneProps({ noticeOptions: { tasks: true } })).tree, (node) => hasProp(node, "data-personal-bot-notifications"));
  assert.equal(on.props["aria-checked"], "true");
});

test("the character pane offers a dispatch prompt only when it is ready and has nothing to show", () => {
  const prompts = [];
  const ready = renderPaneComponent(PanelModule.BotCharacterPane, paneProps({
    active: [],
    results: [],
    counts: { total: 0, active: 0, completed: 0, failed: 0 },
    onQuickAction: (prompt) => prompts.push(prompt),
  }));
  assert.equal(findNode(ready.tree, (node) => hasProp(node, "data-personal-bot-active-section")), null);
  assert.equal(findNode(ready.tree, (node) => hasProp(node, "data-personal-bot-summary")), null);
  const empty = findNode(ready.tree, (node) => hasProp(node, "data-personal-bot-results-empty"));
  assert.ok(empty);
  assert.match(collectText(empty), /detail\.results\.empty/);
  const cta = findButton(ready, "data-personal-bot-empty-cta");
  assert.ok(cta);
  assert.equal(findButton(ready, "data-personal-bot-results-refresh"), null);
  cta.props.onClick();
  assert.deepEqual(prompts, ["detail.empty.prompt"]);

  for (const phase of ["loading", "error"]) {
    const busy = renderPaneComponent(PanelModule.BotCharacterPane, paneProps({ active: [], results: [], phase }));
    assert.match(collectText(findNode(busy.tree, (node) => hasProp(node, "data-personal-bot-results-empty"))), new RegExp(`detail\\.results\\.${phase}`));
    assert.equal(findButton(busy, "data-personal-bot-empty-cta"), null);
    if (phase === "error") assert.ok(findButton(busy, "data-personal-bot-results-refresh"));
  }
  const running = renderPaneComponent(PanelModule.BotCharacterPane, paneProps({
    results: [], counts: { total: 2, active: 2, completed: 0, failed: 0 },
  }));
  assert.equal(collectNodes(running.tree, node => hasProp(node, "data-personal-bot-summary")).length, 1);
  assert.equal(findNode(ready.tree, (node) => hasProp(node, "data-personal-bot-results-error")), null);
});

test("an unfinished task card shows its state, what was asked, and how long it has been running", () => {
  const renderer = renderPaneComponent(PanelModule.BotActiveTask, {
    t: paneT,
    task: activeTaskFixture("a1", "running"),
    now: NOW,
  });
  const card = renderer.tree;
  assert.equal(card.props["data-personal-bot-active"], "a1");
  assert.equal(card.props["data-state"], "running");
  const state = findNode(card, (node) => node.props && node.props.className === "dpb-char__state-dot");
  assert.equal(state.props["data-state"], "running");
  assert.equal(state.props["aria-label"], "detail.state.running");
  assert.match(collectText(card), /instruction a1/);
  assert.match(collectText(card), /elapsed 1m30s/);
  // A client clock behind the Host reads as zero, not as a missing value.
  const behind = renderPaneComponent(PanelModule.BotActiveTask, { t: paneT, task: activeTaskFixture("a1", "running"), now: NOW - 10 * 60_000 });
  assert.match(collectText(behind.tree), /elapsed 0s/);
  assert.ok(findNode(card, (node) => node.props && node.props.className === "dpb-char__pulse"));

  // A task without a title falls back to its session id, and an unknown
  // state or missing timestamps never break the card.
  const bare = renderPaneComponent(PanelModule.BotActiveTask, {
    t: (key) => key,
    task: { taskId: "a3", targetSessionId: "session-a3", targetTitle: null, state: "weird", instruction: "", createdAt: null, updatedAt: null },
    now: NOW,
  });
  assert.match(collectText(bare.tree), /session-a3/);
  assert.match(collectText(bare.tree), /detail\.results\.unknown/);
  assert.equal(findNode(bare.tree, (node) => node.props && node.props.className === "dpb-char__result-instruction"), null);
});

test("a result card shows what was asked, how long it took, its timeline, and copies its text", async () => {
  const prompts = [];
  const copied = [];
  const renderer = renderPaneComponent(PanelModule.BotResultCard, {
    t: paneT,
    result: resultTaskFixture("r1", "completed"),
    onQuickAction: (prompt) => prompts.push(prompt),
    onCopy: (value) => { copied.push(value); return Promise.resolve(true); },
    canCopy: true,
  });
  const card = renderer.tree;
  assert.equal(card.props["data-personal-bot-result"], "r1");
  assert.equal(card.props["data-state"], "completed");
  const state = findNode(card, (node) => node.props && node.props.className === "dpb-char__state-dot");
  assert.equal(state.props["data-state"], "completed");
  assert.equal(state.props["aria-label"], "detail.results.completed");
  assert.match(collectText(card), /instruction r1/);
  assert.match(collectText(card), /result r1/);
  assert.match(collectText(card), /9m0s/);

  // The timeline lists only the stages this task reached, in order.
  const steps = findNode(card, (node) => hasProp(node, "data-personal-bot-result-steps"));
  assert.equal(steps.type, "details");
  assert.equal(collectText(steps.children[0]), "detail.results.steps");
  const items = collectNodes(steps, (node) => node.props && node.props.className === "dpb-char__step");
  assert.deepEqual(items.map((item) => item.props["data-done"]), ["true", "true", "true", "true"]);
  assert.deepEqual(items.map((item) => collectText(item.children[0])), [
    "detail.step.queued",
    "detail.step.delivered",
    "detail.step.running",
    "detail.step.finished",
  ]);

  // Copy reports success, then the label flips until the timer resets it.
  const copy = findNode(card, (node) => hasProp(node, "data-personal-bot-result-copy"));
  assert.equal(collectText(copy), "detail.results.copy");
  assert.equal(copy.props["aria-live"], "polite");
  copy.props.onClick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  renderer.flush();
  assert.deepEqual(copied, ["result r1"]);
  assert.equal(collectText(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-result-copy"))), "detail.results.copied");

  findNode(renderer.tree, (node) => node.props && node.props.className === "dpb-char__result-ask").props.onClick();
  assert.deepEqual(prompts, ["task r1"]);

  // Without a clipboard the button is not offered at all.
  const noClipboard = renderPaneComponent(PanelModule.BotResultCard, {
    t: paneT,
    result: resultTaskFixture("r1", "completed"),
    onQuickAction: () => {},
    onCopy: () => Promise.resolve(true),
    canCopy: false,
  });
  assert.equal(findNode(noClipboard.tree, (node) => hasProp(node, "data-personal-bot-result-copy")), null);

  // A task that failed before delivery shows the reason (which can be copied)
  // and a shorter timeline.
  const failedCopies = [];
  const failed = renderPaneComponent(PanelModule.BotResultCard, {
    t: paneT,
    canCopy: true,
    result: resultTaskFixture("r2", "failed", {
      resultText: "",
      resultEmpty: true,
      failureReason: "target refused the message",
      deliveredAt: null,
      runningAt: null,
    }),
    onQuickAction: () => {},
    onCopy: (value) => { failedCopies.push(value); return Promise.resolve(true); },
  });
  // The card headline is localized; the Host's own reason stays as detail.
  assert.match(collectText(failed.tree), /detail\.results\.failedText/);
  assert.match(collectText(failed.tree), /detail\.results\.failed/);
  const reason = findNode(failed.tree, (node) => hasProp(node, "data-personal-bot-result-reason"));
  assert.match(collectText(reason), /^detail\.results\.reason\s*：\s*target refused the message$/);
  const failedItems = collectNodes(failed.tree, (node) => node.props && node.props.className === "dpb-char__step");
  assert.deepEqual(failedItems.map((item) => collectText(item.children[0])), ["detail.step.queued", "detail.step.finished"]);
  findNode(failed.tree, (node) => hasProp(node, "data-personal-bot-result-copy")).props.onClick();
  assert.deepEqual(failedCopies, ["target refused the message"]);

  // Nothing to copy when a task ended with neither text nor a reason.
  const silent = renderPaneComponent(PanelModule.BotResultCard, {
    t: paneT,
    canCopy: true,
    result: resultTaskFixture("r4", "unknown", { resultText: "", resultEmpty: true, failureReason: null }),
    onQuickAction: () => {},
    onCopy: () => Promise.resolve(true),
  });
  assert.match(collectText(silent.tree), /detail\.results\.unknown/);
  assert.match(collectText(silent.tree), /detail\.results\.unknownText/);
  assert.equal(findNode(silent.tree, (node) => hasProp(node, "data-personal-bot-result-reason")), null);
  assert.equal(findNode(silent.tree, (node) => hasProp(node, "data-personal-bot-result-copy")), null);

  // A clipboard that refuses leaves the label alone.
  const refused = renderPaneComponent(PanelModule.BotResultCard, {
    t: paneT,
    canCopy: true,
    result: resultTaskFixture("r3", "completed"),
    onQuickAction: () => {},
    onCopy: () => Promise.resolve(false),
  });
  findNode(refused.tree, (node) => hasProp(node, "data-personal-bot-result-copy")).props.onClick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  refused.flush();
  assert.equal(collectText(findNode(refused.tree, (node) => hasProp(node, "data-personal-bot-result-copy"))), "detail.results.copy");
});

test("clicking the avatar toggles the character pane", async () => {
  const fetchImpl = () => Promise.resolve(response(200, { ok: true, state: "ready", bot: bot() }));
  const { renderer } = mountPanel(fetchImpl);
  renderer.render();
  await waitFor(() => viewState(renderer) === "chat", renderer);

  petProps(renderer).onActivate();
  await waitFor(() => findComponent(renderer, "BotCharacterPane") !== null, renderer);
  petProps(renderer).onActivate();
  await waitFor(() => findComponent(renderer, "BotCharacterPane") === null, renderer);
});

test("the open pane keeps re-reading unfinished tasks and stops when none are left", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const flushMicrotasks = async () => {
    for (let index = 0; index < 12; index += 1) {
      await Promise.resolve();
      renderer.flush();
    }
  };
  let statusCalls = 0;
  let statusBody = {
    ok: true,
    host: { hostname: "studio.local", platform: "darwin" },
    counts: { total: 1, active: 1, completed: 0, failed: 0 },
    active: [{ taskId: "a1", targetSessionId: "s1", state: "running", instruction: "do it", createdAt: "2026-12-16T09:00:00.000Z", updatedAt: "2026-12-16T09:00:00.000Z" }],
    results: [],
  };
  const fetchImpl = (url, init) => {
    if (url.endsWith("/status")) {
      statusCalls += 1;
      return Promise.resolve(response(200, statusBody));
    }
    return Promise.resolve(response(200, { ok: true, state: "ready", bot: bot() }));
  };
  const { renderer } = mountPanel(fetchImpl);
  renderer.render();
  await flushMicrotasks();
  assert.equal(viewState(renderer), "chat");

  // Closed: no polling.
  const beforeOpen = statusCalls;
  t.mock.timers.tick(PanelModule.STATUS_POLL_MS * 3);
  await flushMicrotasks();
  assert.equal(statusCalls, beforeOpen);

  petProps(renderer).onActivate();
  await flushMicrotasks();
  assert.equal(findComponent(renderer, "BotCharacterPane").props.active.length, 1);
  assert.equal(petProps(renderer).active, true);
  const afterOpen = statusCalls;

  t.mock.timers.tick(PanelModule.STATUS_POLL_MS);
  await flushMicrotasks();
  assert.equal(statusCalls, afterOpen + 1, "one poll per interval while a task is unfinished");
  t.mock.timers.tick(PanelModule.STATUS_POLL_MS);
  await flushMicrotasks();
  assert.equal(statusCalls, afterOpen + 2);

  // The last task finishes: the poll that sees it stops the loop.
  statusBody = {
    ...statusBody,
    counts: { total: 1, active: 0, completed: 1, failed: 0 },
    active: [],
    results: [{ taskId: "a1", targetSessionId: "s1", state: "completed", resultText: "done", terminalAt: "2026-12-16T09:05:00.000Z" }],
  };
  t.mock.timers.tick(PanelModule.STATUS_POLL_MS);
  await flushMicrotasks();
  const afterFinish = statusCalls;
  assert.equal(afterFinish, afterOpen + 3);
  assert.equal(findComponent(renderer, "BotCharacterPane").props.active.length, 0);
  assert.equal(petProps(renderer).active, false);

  t.mock.timers.tick(PanelModule.STATUS_POLL_MS * 4);
  await flushMicrotasks();
  assert.equal(statusCalls, afterFinish, "polling stops once nothing is unfinished");
});

test("a copied result keeps its confirmation for a full interval after the latest copy", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = async () => {
    for (let index = 0; index < 6; index += 1) await Promise.resolve();
    renderer.flush();
  };
  const renderer = renderPaneComponent(PanelModule.BotResultCard, {
    t: paneT,
    result: resultTaskFixture("r1", "completed"),
    onQuickAction: () => {},
    onCopy: () => Promise.resolve(true),
    canCopy: true,
  });
  const label = () => collectText(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-result-copy")));
  const click = () => findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-result-copy")).props.onClick();

  click();
  await settle();
  assert.equal(label(), "detail.results.copied");
  t.mock.timers.tick(1000);
  click();
  await settle();
  assert.equal(label(), "detail.results.copied");
  // The second copy restarted the interval instead of inheriting the first.
  t.mock.timers.tick(1000);
  renderer.flush();
  assert.equal(label(), "detail.results.copied");
  t.mock.timers.tick(500);
  renderer.flush();
  assert.equal(label(), "detail.results.copy");
});

test("the connector section configures, tests, and removes the platform's own connectors", async () => {
  const calls = [];
  const state = {
    phase: "ready",
    busy: null,
    error: null,
    connectors: [
      {
        id: "github",
        name: "GitHub",
        description: "Repositories, issues, and search",
        fields: [
          { key: "token", label: "Personal access token", secret: true, required: true, boolean: false, placeholder: "ghp_…" },
          { key: "apiBase", label: "API base URL", secret: false, required: false, boolean: false, placeholder: "" },
        ],
        configured: false,
        status: "untested",
        message: null,
        values: {},
        guide: "Open GitHub settings",
      },
      {
        id: "email",
        name: "Email",
        description: "IMAP inbox and SMTP sending",
        fields: [
          { key: "imapHost", label: "IMAP host", secret: false, required: true, boolean: false, placeholder: "" },
          { key: "insecure", label: "Allow plaintext", secret: false, required: false, boolean: true, placeholder: "" },
        ],
        configured: true,
        status: "error",
        message: "login failed",
        values: { imapHost: "imap.example.com", insecure: true },
      },
    ],
  };
  const controller = {
    getSnapshot: () => state,
    subscribe: () => () => {},
    save: (id, config) => { calls.push(["save", id, config]); return Promise.resolve({ ok: true }); },
    test: (id) => { calls.push(["test", id]); return Promise.resolve({ ok: true }); },
    remove: (id) => { calls.push(["remove", id]); return Promise.resolve({ ok: true }); },
  };
  const face = { open: () => controller, close: () => calls.push(["close"]) };
  const renderer = renderPaneComponent(PanelModule.BotConnectorsSection, { t: paneT, connectors: face });

  const list = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-connectors") && node.props["data-personal-bot-connectors"] === "list");
  const rows = collectNodes(list, (node) => node.props && node.props.className === "dpb-char__row");
  assert.equal(rows.length, 2);
  assert.match(collectText(rows[0]), /GitHub/);
  assert.match(collectText(rows[0]), /connectors\.tag\.missing/);
  assert.match(collectText(rows[1]), /Email/);
  assert.match(collectText(rows[1]), /connectors\.tag\.failed/);
  assert.match(collectText(rows[1]), /login failed/);
  // A connector that is not configured offers no test or remove.
  assert.equal(collectNodes(rows[0], (node) => node.type === "button").length, 1);

  assert.equal(collectNodes(rows[1], node => node.type === "button").length, 1);
  assert.equal(findNode(rows[1], node => node.props?.["data-tone"] === "error").props.title, "connectors.tag.failed");
  assert.equal(findNode(renderer.tree, node => node.props?.role === "menu"), null);
  const trigger = () => findButton(renderer, "data-personal-bot-connector-more");
  assert.equal(trigger().props["aria-haspopup"], "menu");
  assert.equal(trigger().props["aria-expanded"], false);
  function openMenu() {
    trigger().props.onClick({ currentTarget: {} });
    renderer.flush();
    assert.equal(trigger().props["aria-expanded"], true);
    const menu = findNode(renderer.tree, node => node.props?.role === "menu");
    assert.equal(menu.props.id, trigger().props["aria-controls"]);
    assert.equal(collectNodes(menu, node => node.props?.role === "menuitem").length, 3);
  }

  // The form opens inside the matching list item and sends trimmed values.
  findButton(renderer, "data-personal-bot-connector-configure").props.onClick({ currentTarget: {} });
  renderer.flush();
  const form = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-connector-form"));
  assert.equal(form.props["data-personal-bot-connector-form"], "github");
  const github = findNode(renderer.tree, node => node.props?.["data-connector-id"] === "github");
  assert.ok(findNode(github, node => hasProp(node, "data-personal-bot-connector-form")));
  assert.equal(collectText(findNode(form, (node) => hasProp(node, "data-personal-bot-connector-guide"))), "connectors.form.guide Open GitHub settings");
  assert.equal(fieldValue(form, "token"), "");
  const token = findNode(form, (node) => hasProp(node, "data-personal-bot-field") && node.props["data-personal-bot-field"] === "token");
  assert.equal(token.props.type, "password");
  token.props.onChange({ target: { value: "  ghp_x  " } });
  renderer.flush();
  findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-form-save")).props.onClick();
  assert.deepEqual(calls.at(-1), ["save", "github", { token: "ghp_x" }]);
  for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
  renderer.flush();
  assert.equal(findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-connector-form")), null);

  // A stored connector shows its values, tests, and removes after a confirmation.
  openMenu();
  findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-connector-configure") && node.props["data-personal-bot-connector-configure"] === "email").props.onClick();
  renderer.flush();
  const emailForm = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-connector-form"));
  assert.equal(fieldValue(emailForm, "imapHost"), "imap.example.com");
  assert.equal(findNode(emailForm, (node) => hasProp(node, "data-personal-bot-field") && node.props["data-personal-bot-field"] === "insecure").props.checked, true);
  const cancel = findNode(emailForm, (node) => node.type === "button" && collectText(node) === "connectors.form.cancel");
  cancel.props.onClick();
  renderer.flush();
  openMenu();
  findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-connector-test")).props.onClick();
  renderer.flush();
  assert.deepEqual(calls.at(-1), ["test", "email"]);
  assert.equal(trigger().props["aria-expanded"], false);
  openMenu();
  const remove = () => findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-connector-remove"));
  remove().props.onClick();
  renderer.flush();
  assert.equal(collectText(remove()), "connectors.removeConfirm");
  assert.equal(calls.filter((call) => call[0] === "remove").length, 0);
  const cancelRemove = findNode(renderer.tree, node => node.type === "button" && collectText(node) === "connectors.form.cancel");
  cancelRemove.props.onClick();
  renderer.flush();
  assert.equal(remove(), null);
  openMenu();
  remove().props.onClick();
  renderer.flush();
  assert.equal(calls.filter((call) => call[0] === "remove").length, 0);
  remove().props.onClick();
  assert.deepEqual(calls.at(-1), ["remove", "email"]);

  renderer.unmount();
  assert.deepEqual(calls.at(-1), ["close"]);
});

test("the pane offers the native DeepSeek sidebar beside its own close button", () => {
  const opened = [];
  const renderer = renderPaneComponent(PanelModule.BotCharacterPane, paneProps({ onOpenRightbar: () => opened.push("rightbar") }));
  const button = findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-open-rightbar"));
  assert.equal(button.props["aria-label"], "detail.rightbar");
  button.props.onClick();
  assert.deepEqual(opened, ["rightbar"]);
  // A pane rendered without the action has no such button.
  const plain = renderPaneComponent(PanelModule.BotCharacterPane, paneProps());
  assert.equal(findNode(plain.tree, (node) => hasProp(node, "data-personal-bot-open-rightbar")), null);
});

test("the pane can be resized by drag and keyboard, and remembers its width", () => {
  const listeners = new Map();
  const values = new Map();
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const previousWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (key) => (values.has(key) ? values.get(key) : null),
      setItem: (key, value) => { values.set(key, String(value)); },
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => { listeners.get(type)?.delete(fn); },
  };
  const emit = (type, event) => { for (const fn of [...(listeners.get(type) || [])]) fn({ type, ...event }); };
  try {
    const renderer = renderPaneComponent(PanelModule.BotCharacterPane, paneProps());
    const handle = () => findNode(renderer.tree, (node) => hasProp(node, "data-personal-bot-resizer"));
    assert.equal(handle().props.role, "separator");
    assert.equal(handle().props["aria-valuenow"], 320);
    assert.equal(renderer.tree.props.style["--dpb-char-width"], "320px");

    handle().props.onKeyDown({ key: "ArrowLeft", preventDefault() {} });
    renderer.flush();
    assert.equal(handle().props["aria-valuenow"], 336);
    handle().props.onKeyDown({ key: "ArrowRight", preventDefault() {} });
    renderer.flush();
    assert.equal(handle().props["aria-valuenow"], 320);

    // Dragging the inner edge 120px to the left widens the pane by 120px.
    handle().props.onPointerDown({ clientX: 1000, button: 0, preventDefault() {} });
    emit("pointermove", { clientX: 880 });
    renderer.flush();
    assert.equal(handle().props["aria-valuenow"], 440);
    emit("pointerup", {});
    assert.equal((listeners.get("pointermove") || new Set()).size, 0);
    assert.equal(values.get("dsh-xixi-bot:pane-width:v1"), "440");

    // The width is clamped at the limits.
    handle().props.onPointerDown({ clientX: 1000, button: 0, preventDefault() {} });
    emit("pointermove", { clientX: 0 });
    renderer.flush();
    assert.equal(handle().props["aria-valuenow"], 560);
    emit("pointerup", {});

    renderer.unmount();
    assert.equal((listeners.get("pointermove") || new Set()).size, 0);
  } finally {
    if (hadWindow) globalThis.window = previousWindow;
    else delete globalThis.window;
  }
});

test("connector identities are concise, localized and keyboard actions return focus", () => {
  const { zh, en } = requireCjs("../src/client/locales.cjs");
  const connectors = [
    { id: "github", name: "GitHub", configured: true, status: "ok", message: "GitHub: octavia" },
    { id: "gitlab", name: "GitLab", configured: true, status: "ok", message: "GitLab: ada" },
    { id: "email", name: "Email", configured: true, status: "ok", values: { imapUser: "test@example.org" } },
    { id: "feishu", name: "Feishu", configured: true, status: "ok", message: "Feishu: app credentials accepted", description: "Chats" },
    { id: "wecom", name: "WeCom", configured: false, description: "Contacts" },
  ];
  const face = { open: () => ({ getSnapshot: () => ({ phase: "ready", connectors }), subscribe: () => () => {} }) };
  for (const locale of [zh, en]) {
    const renderer = renderPaneComponent(PanelModule.BotConnectorsSection, { t: key => locale[key], connectors: face });
    const text = collectText(renderer.tree);
    assert.match(text, /@octavia/);
    assert.match(text, /@ada/);
    assert.match(text, /test@example.org/);
    assert.doesNotMatch(text, /credentials accepted/);
    assert.equal(collectNodes(renderer.tree, n => hasProp(n, "data-connector-mark")).length, 5);
    const trigger = () => findButton(renderer, "data-personal-bot-connector-more");
    assert.equal(trigger().props.title, locale["connectors.more"].replace("{name}", "GitHub"));
    assert.equal(findButton(renderer, "data-personal-bot-connector-configure").props["aria-label"], locale["connectors.add"].replace("{name}", "WeCom"));
    let restored = false;
    trigger().props.onKeyDown({ key: "ArrowDown", preventDefault() {}, currentTarget: { focus() { restored = true; } } });
    renderer.flush();
    const menu = findNode(renderer.tree, n => n.props?.role === "menu");
    let selected = -1;
    const controls = [0, 1, 2].map(index => ({ focus() { selected = index; } }));
    menu.props.onKeyDown({ key: "ArrowUp", target: controls[0], currentTarget: { querySelectorAll: () => controls }, preventDefault() {} });
    assert.equal(selected, 2);
    const row = findNode(renderer.tree, n => n.props?.["data-connector-id"] === "github");
    row.props.onKeyDown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
    renderer.flush();
    assert.equal(restored, true);
    assert.equal(trigger().props["aria-expanded"], false);
    renderer.unmount();
  }
});

test("a healthy connector list never flags a restart based on the UI build time", async () => {
  const hadBuiltAt = Object.prototype.hasOwnProperty.call(globalThis, "__DPB_BUILT_AT__");
  const previousBuiltAt = globalThis.__DPB_BUILT_AT__;
  const face = (hostBootedAt) => ({
    open: () => ({
      getSnapshot: () => ({ phase: "ready", connectors: [], busy: null, error: null }),
      subscribe: () => () => {},
      version: () => Promise.resolve({ hostBootedAt }),
    }),
    close: () => {},
  });
  try {
    globalThis.__DPB_BUILT_AT__ = 2000;
    const stale = renderPaneComponent(PanelModule.BotConnectorsSection, { t: paneT, connectors: face(1000) });
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
    stale.flush();
    assert.equal(findNode(stale.tree, (node) => hasProp(node, "data-personal-bot-stale-host")), null);
    assert.doesNotMatch(collectText(stale.tree), /connectors\.note|connectors\.staleHost/);
    const current = renderPaneComponent(PanelModule.BotConnectorsSection, { t: paneT, connectors: face(3000) });
    for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
    current.flush();
    assert.equal(findNode(current.tree, (node) => hasProp(node, "data-personal-bot-stale-host")), null);
  } finally {
    if (hadBuiltAt) globalThis.__DPB_BUILT_AT__ = previousBuiltAt;
    else delete globalThis.__DPB_BUILT_AT__;
  }
});

test("connector access is one switch once credentials exist, with a retry on actual failures", () => {
  const calls = [];
  const personal = { data: { shared: false }, request: input => calls.push(input) };
  const render = (configured, phase = "ready") => renderPaneComponent(PanelModule.BotConnectorsSection, {
    t: paneT, personal,
    connectors: { open: () => ({
      getSnapshot: () => ({ phase, connectors: [{ id: "github", name: "GitHub", configured }] }),
      subscribe: () => () => {}, reload: () => calls.push("reload"),
    }) },
  });
  const sharing = node => node.props?.role === "switch";
  assert.equal(findNode(render(false).tree, sharing), null);
  const control = findNode(render(true).tree, sharing);
  assert.equal(control.props["aria-checked"], "false");
  control.props.onClick();
  assert.deepEqual(calls[0], { action: "shared", value: true });
  const error = render(false, "error");
  findNode(error.tree, node => node.type === "button").props.onClick();
  assert.equal(calls[1], "reload");
});

test("personal preferences stay quiet until edited and desktop control follows activity", async () => {
  const { Controls } = requireCjs("../src/client/personal.cjs").createPersonalControls(fakeReact);
  const calls = [];
  const data = { preferences: "", desktop: { timeline: [] }, tools: { desktop: true }, requests: [] };
  const render = page => renderPaneComponent(Controls, {
    t: paneT, page, state: { data, request: async input => calls.push(input) },
  });
  const settings = render("settings");
  assert.doesNotMatch(collectText(settings.tree), /plan\.(save|available|desktop|sharing|device)/);
  findNode(settings.tree, node => node.type === "textarea").props.onChange({ target: { value: "Chinese" } });
  settings.flush();
  await findNode(settings.tree, node => node.type === "button").props.onClick();
  assert.deepEqual(calls[0], { action: "preferences", text: "Chinese" });
  assert.doesNotMatch(collectText(render("activity").tree), /plan\.take/);
  data.desktop.timeline.push({ kind: "observe", at: Date.now(), app: "Editor" });
  const action = render("activity");
  assert.match(collectText(action.tree), /Editor/);
  await findNode(action.tree, node => node.type === "button").props.onClick();
  assert.deepEqual(calls[1], { action: "takeover", value: true });
  data.takeover = true;
  data.desktop.timeline = [];
  assert.match(collectText(render("activity").tree), /plan\.release/);
});

test("preferences preserve a conflicting draft and only rebase on an explicit choice", async () => {
  const { Controls } = requireCjs("../src/client/personal.cjs").createPersonalControls(fakeReact);
  const calls = [];
  const data = { preferences: "first", preferencesRevision: 0 };
  const view = renderPaneComponent(Controls, {
    t: paneT, page: "settings", state: { data, request: async input => { calls.push(input); return true; } },
  });
  const button = key => findNode(view.tree, node => node.type === "button" && collectText(node).includes(key));
  const field = () => findNode(view.tree, node => node.type === "textarea");
  field().props.onChange({ target: { value: "draft" } });
  data.preferences = "another window";
  data.preferencesRevision++;
  view.flush();
  assert.match(collectText(view.tree), /another window/);
  assert.equal(field().props.value, "draft");
  assert.ok(!button("plan.save"));
  button("plan.keepDraft").props.onClick();
  view.flush();
  assert.equal(calls.length, 0);
  await button("plan.save").props.onClick();
  assert.deepEqual(calls, [{ action: "preferences", text: "draft", preferencesRevision: 1 }]);
  view.flush();
  field().props.onChange({ target: { value: "another draft" } });
  data.preferencesRevision++;
  view.flush();
  button("plan.useLatest").props.onClick();
  view.flush();
  assert.equal(field().props.value, "another window");
  assert.equal(calls.length, 1);
});

test("the connector section shows its loading and error states, and nothing without the platform", () => {
  const face = (phase) => ({
    open: () => ({ getSnapshot: () => ({ phase, connectors: [], busy: null, error: null }), subscribe: () => () => {} }),
    close: () => {},
  });
  const loading = renderPaneComponent(PanelModule.BotConnectorsSection, { t: paneT, connectors: face("loading") });
  assert.equal(collectText(findNode(loading.tree, (node) => hasProp(node, "data-personal-bot-connectors") && node.props["data-personal-bot-connectors"] === "loading")), "connectors.loading");
  const failed = renderPaneComponent(PanelModule.BotConnectorsSection, { t: paneT, connectors: face("error") });
  assert.equal(collectText(findNode(failed.tree, (node) => hasProp(node, "data-personal-bot-connectors") && node.props["data-personal-bot-connectors"] === "error")), "connectors.error.load");
  assert.equal(renderPaneComponent(PanelModule.BotConnectorsSection, { t: paneT, connectors: null }).tree, null);
});

test("the avatar carries the unread badge or the in-progress dot, and its name says which", () => {
  const badge = mountPet({ props: { badgeCount: 3, active: true, activateLabel: "toggle 3" } });
  try {
    const count = petElement(badge, "data-personal-bot-pet-badge");
    assert.equal(collectText(count), "3");
    assert.equal(count.props["aria-hidden"], true);
    assert.equal(petElement(badge, "data-personal-bot-pet-dot"), null);
    assert.equal(petElement(badge, "data-personal-bot-pet-handle").props["aria-label"], "toggle 3");
  } finally {
    badge.cleanup();
  }

  const busy = mountPet({ props: { badgeCount: 0, active: true, activateLabel: "toggle active" } });
  try {
    assert.equal(petElement(busy, "data-personal-bot-pet-badge"), null);
    assert.ok(petElement(busy, "data-personal-bot-pet-dot"));
    assert.equal(petElement(busy, "data-personal-bot-pet-dot").props["aria-hidden"], true);
  } finally {
    busy.cleanup();
  }

  const quiet = mountPet({ props: { badgeCount: 0, active: false, activateLabel: "toggle" } });
  try {
    assert.equal(petElement(quiet, "data-personal-bot-pet-badge"), null);
    assert.equal(petElement(quiet, "data-personal-bot-pet-dot"), null);
  } finally {
    quiet.cleanup();
  }
});

test("the open pane stalls after failed reads, recovers on a successful refresh, and stops when unmounted", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // Generous: a refresh reads twice in a row, and a poll that lands while a
  // read is in flight shares it instead of issuing another request.
  const flushMicrotasks = async () => {
    for (let index = 0; index < 60; index += 1) {
      await Promise.resolve();
      renderer.flush();
    }
  };
  let fail = false;
  let statusCalls = 0;
  const statusBody = {
    ok: true,
    host: { hostname: "studio.local", platform: "darwin" },
    counts: { total: 1, active: 1, completed: 0, failed: 0, unknown: 0 },
    active: [{ taskId: "a1", targetSessionId: "s1", state: "running", instruction: "do it", createdAt: "2026-12-16T09:00:00.000Z", updatedAt: "2026-12-16T09:00:00.000Z" }],
    results: [],
  };
  const fetchImpl = (url, init) => {
    if (url.endsWith("/status")) {
      statusCalls += 1;
      return Promise.resolve(fail ? response(500, { ok: false, code: "PERSONAL_BOT_INTERNAL" }) : response(200, statusBody));
    }
    return Promise.resolve(response(200, { ok: true, state: "ready", bot: bot() }));
  };
  const { renderer, store } = mountPanel(fetchImpl);
  renderer.render();
  await flushMicrotasks();
  petProps(renderer).onActivate();
  await flushMicrotasks();
  assert.equal(findComponent(renderer, "BotCharacterPane").props.active.length, 1);

  fail = true;
  // A read that is still in flight is shared, so allow one extra interval.
  for (let index = 0; index < PanelModule.STATUS_POLL_MAX_FAILURES + 1 && store.getSnapshot().characterFailures < PanelModule.STATUS_POLL_MAX_FAILURES; index += 1) {
    t.mock.timers.tick(PanelModule.STATUS_POLL_MS);
    await flushMicrotasks();
  }
  assert.equal(store.getSnapshot().characterFailures, PanelModule.STATUS_POLL_MAX_FAILURES);
  assert.equal(store.getSnapshot().characterPhase, "error");
  const stalled = statusCalls;
  t.mock.timers.tick(PanelModule.STATUS_POLL_MS * 4);
  await flushMicrotasks();
  assert.equal(statusCalls, stalled, "a failing endpoint must not be polled forever");

  // A manual refresh that succeeds resumes polling.
  fail = false;
  findComponent(renderer, "BotCharacterPane").props.onRefresh();
  await flushMicrotasks();
  assert.equal(store.getSnapshot().characterFailures, 0);
  const resumed = statusCalls;
  assert.ok(resumed > stalled, "the refresh reads again");
  t.mock.timers.tick(PanelModule.STATUS_POLL_MS);
  await flushMicrotasks();
  assert.ok(statusCalls > resumed, "polling resumes after a successful read");

  // Unmounting with the timer armed leaves nothing running.
  renderer.unmount();
  const last = statusCalls;
  t.mock.timers.tick(PanelModule.STATUS_POLL_MS * 3);
  await flushMicrotasks();
  assert.equal(statusCalls, last);
});

test("the activity panel switches to plans and settings and opens the actual task target", () => {
  const opened = [];
  const renderer = renderPaneComponent(PanelModule.BotCharacterPane, paneProps({ onOpen: id => opened.push(id) }));
  const pages = () => collectNodes(renderer.tree, node => node?.props?.className === "dpb-char__page");
  assert.deepEqual(pages().map(page => page.props.hidden), [false, true, true]);
  const button = findNode(renderer.tree, node => node.type === "button" && collectText(node).trim() === "panel.plans");
  button.props.onClick();
  renderer.flush();
  assert.deepEqual(pages().map(page => page.props.hidden), [true, false, true]);
  const active = renderPaneComponent(PanelModule.BotActiveTask, {
    t: paneT, task: activeTaskFixture("a1", "running"), now: NOW, onOpen: id => opened.push(id),
  });
  findNode(active.tree, node => node.type === "button").props.onClick();
  assert.deepEqual(opened, ["session-a1"]);
});

test("a configured cloud computer appears only in settings, leaving approvals and work in activity", () => {
  const personal = { data: { cloud: { host: "example.invalid", user: "xixi", port: 22 }, requests: [{ id: "request" }] } };
  const renderer = renderPaneComponent(PanelModule.BotCharacterPane, paneProps({ personal }));
  const [activity, plans, settings] = collectNodes(renderer.tree, node => node.props.className === "dpb-char__page");
  const computers = page => collectNodes(page, node => node.type?.name === "Computer");
  assert.deepEqual([activity, plans, settings].map(page => computers(page).length), [0, 0, 1]);
  assert.equal(computers(settings)[0].props.state, personal);
  assert.ok(findNode(activity, node => node.type?.name === "Controls" && node.props.page === "activity"));
  assert.ok(findNode(activity, node => node.type?.name === "Activity"));
  assert.ok(findNode(activity, node => node.type?.name === "Memory"));
});

test("empty activity rows compose one prompt each and only populated groups expand", () => {
  const { Activity } = requireCjs("../src/client/activity.cjs").createActivity(fakeReact);
  const prompts = [];
  const slots = activity => Activity({ state: { data: { activity } }, t: paneT, onQuickAction: prompt => prompts.push(prompt) });
  for (const kind of ["agents", "jobs"]) {
    const slot = slots({}).find(node => node.props.kind === kind);
    const group = renderPaneComponent(slot.type, slot.props);
    const buttons = collectNodes(group.tree, node => node.type === "button");
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].props["aria-expanded"], undefined);
    buttons[0].props.onClick();
  }
  assert.deepEqual(prompts, ["feed.prompt.agents", "feed.prompt.jobs"]);
  const populated = slots({ jobs: [{ id: "job", label: "npm test", status: "running" }], web: [{ label: "https://example.invalid" }] });
  assert.equal(populated[0].props.kind, "jobs");
  const web = populated.find(node => node.props.kind === "web");
  const group = renderPaneComponent(web.type, web.props);
  assert.equal(findComponent(group, "Row"), null);
  findNode(group.tree, node => node.props["aria-expanded"] === false).props.onClick();
  group.flush();
  assert.equal(findComponent(group, "Row").props.item.label, "https://example.invalid");
});

test("approval details preserve multiline content and unexpected fields as plain text", () => {
  const { confirmationFields } = requireCjs("../src/client/personal.cjs");
  assert.deepEqual(confirmationFields({ body: JSON.stringify({ to: "a", text: "<button>\nline", extra: 7 }) }),
    [["to", "a"], ["text", "<button>\nline"], ["extra", "7"]]);
});

test("memory changes preserve revision and require a second click for deletion", async () => {
  const { Memory } = requireCjs("../src/client/activity.cjs").createActivity(fakeReact);
  const note = { id: "a", updatedAt: 123, text: "original" };
  const writes = [];
  const state = { data: { memories: [note] }, request: async change => { writes.push(change); return true; } };
  const renderer = renderPaneComponent(Memory, { state, t: paneT });
  const edit = () => findNode(renderer.tree, node => node.props.title === "feed.edit").props.onClick();
  const click = text => findNode(renderer.tree, node => node.type === "button" && collectText(node) === text).props.onClick();
  edit();
  renderer.flush();
  findNode(renderer.tree, node => node.type === "textarea").props.onChange({ target: { value: "updated" } });
  renderer.flush();
  await click("feed.save");
  renderer.flush();
  assert.deepEqual(writes, [{ ...note, text: "updated", action: "remember" }]);
  edit();
  renderer.flush();
  click("plan.remove");
  renderer.flush();
  assert.equal(writes.length, 1);
  await click("plan.confirmRemove");
  assert.deepEqual(writes[1], { id: note.id, updatedAt: note.updatedAt, action: "forget" });
});

test("activity groups disclose more than four outputs and preserve full file paths", () => {
  const { Activity } = requireCjs("../src/client/activity.cjs").createActivity(fakeReact);
  const outputs = Array.from({ length: 6 }, (_, i) => ({ label: "out/" + i + ".md", tool: "write" }));
  const elements = Activity({ state: { data: { activity: { outputs } } }, t: paneT });
  const slot = elements.find(node => node.props.kind === "outputs");
  const group = renderPaneComponent(slot.type, slot.props);
  const rows = () => collectNodes(group.tree, node => node.type?.name === "Row");
  assert.equal(rows().length, 4);
  findNode(group.tree, node => node.props.className === "wl-link").props.onClick();
  group.flush();
  assert.equal(rows().length, 6);
  const row = rows().at(-1);
  const detail = renderPaneComponent(row.type, row.props);
  assert.match(collectText(detail.tree), /out\/5.md/);
  findNode(group.tree, node => node.props["aria-expanded"] === true).props.onClick();
  group.flush();
  assert.equal(rows().length, 0);
});

test("checklist shows the recorded step and only offers a fixed draft for unfinished inactive work", () => {
  const { Activity } = requireCjs("../src/client/activity.cjs").createActivity(fakeReact);
  const prompts = [];
  const draw = (running, done, collaborating = false) => {
    const progress = { running, collaborating, completed: done ? 1 : 0, offset: 0, total: 1,
      items: [{ status: done ? "completed" : "in_progress", text: "Untrusted task" }] };
    const [slot] = Activity({ t: paneT, state: { data: { activity: { progress } } },
      onQuickAction: (...args) => prompts.push(args) });
    return renderPaneComponent(slot.type, slot.props);
  };
  const resume = view => findNode(view.tree, node => node.type === "button" && collectText(node).includes("step.resume"));
  const stopped = draw(false, false);
  assert.match(collectText(stopped.tree), /Untrusted task/);
  assert.ok(findNode(stopped.tree, node => node.props["data-step"] === "paused"));
  resume(stopped).props.onClick();
  assert.deepEqual(prompts, [["step.prompt"]]);
  assert.ok(!resume(draw(true, false)));
  const waiting = draw(false, false, true);
  assert.ok(!resume(waiting));
  assert.match(collectText(waiting.tree), /step.collaborating/);
  const done = draw(false, true);
  assert.doesNotMatch(collectText(done.tree), /Untrusted task/);
  findNode(done.tree, node => node.props["aria-expanded"] === false).props.onClick();
  done.flush();
  assert.ok(!resume(done));
  assert.equal(findNode(done.tree, node => node.props.role === "progressbar").props["aria-valuenow"], 1);
});

test("a long checklist keeps the current step visible and expands in original order", () => {
  const { Activity } = requireCjs("../src/client/activity.cjs").createActivity(fakeReact);
  const progress = { running: true, completed: 7, total: 10, offset: 0,
    items: Array.from({ length: 10 }, (_, n) => ({
      status: n < 7 ? "completed" : n === 7 ? "in_progress" : "pending", text: "step " + n,
    })) };
  const [slot] = Activity({ t: paneT, state: { data: { activity: { progress } } } });
  const view = renderPaneComponent(slot.type, slot.props);
  const rows = () => collectNodes(view.tree, node => node.type === "li").map(node => collectText(node).trim());
  assert.deepEqual(rows(), ["step 6", "step 7", "step 8", "step 9"]);
  findNode(view.tree, node => node.type === "button" && node.props["aria-expanded"] === false).props.onClick();
  view.flush();
  assert.deepEqual(rows(), progress.items.map(item => item.text));
});

test("native deliveries stay separate from working files and copy the full path", async () => {
  const { Activity } = requireCjs("../src/client/activity.cjs").createActivity(fakeReact);
  const copied = [];
  const outputs = [{ label: "/work/核对报告 #1.md", tool: "present" }, { label: "/work/notes.txt", tool: "edit" }];
  const groups = Activity({ t: paneT, state: { data: { activity: { outputs } } },
    canCopy: true, onCopy: value => { copied.push(value); return true; } });
  const slot = groups.find(node => node.props.kind === "deliveries");
  const working = groups.find(node => node.props.kind === "outputs");
  assert.equal(working.props.folded, true);
  assert.deepEqual(working.props.items, [outputs[1]]);
  assert.deepEqual(slot.props.items, [outputs[0]]);
  const group = renderPaneComponent(slot.type, slot.props);
  const row = findNode(group.tree, node => node.type?.name === "Row");
  const file = renderPaneComponent(row.type, row.props);
  assert.match(collectText(group.tree), /feed.deliveries/);
  assert.match(collectText(file.tree), /feed.copyPath/);
  await findNode(file.tree, node => node.type === "button").props.onClick();
  assert.deepEqual(copied, [outputs[0].label]);
});

function cloudViewerFixture(respond) {
  const source = readFileSync(path.join(ROOT, "src/client/cloud.cjs"), "utf8");
  let poll;
  const calls = [];
  const timers = new Map();
  const module = { exports: {} };
  const state = { data: { takeover: true, cloudSession: "bound", cloudControl: "epoch" }, request: () => assert.fail("unexpected control change") };
  const fetch = async (_url, options) => {
    const action = JSON.parse(options.body);
    calls.push(action);
    return { ok: true, json: async () => respond(action) };
  };
  const document = { hidden: false, addEventListener(_name, listener) { this.listener = listener; },
    removeEventListener() { this.listener = null; } };
  vm.runInNewContext(source, {
    module, require: createRequire(path.join(ROOT, "src/client/cloud.cjs")),
    AbortController, queueMicrotask, window: { fetch }, document,
    setTimeout(callback, ms) { timers.set(callback, ms); return callback; },
    clearTimeout(callback) { timers.delete(callback); },
    setInterval(callback) { poll = callback; return callback; },
    clearInterval(callback) { if (poll === callback) poll = null; },
  });
  const { Viewer } = module.exports.createCloud(fakeReact);
  const view = renderPaneComponent(Viewer, { state, t: paneT });
  const find = type => findNode(view.tree, node => node.type === type);
  const key = value => find("textarea").props.onKeyDown({ key: value, stopPropagation() {}, preventDefault() {} });
  async function next(ms) {
    assert.deepEqual([...timers.values()], [ms]);
    const [callback] = timers.keys();
    timers.delete(callback);
    callback();
    await settle(view, 1);
  }
  return { calls, timers, next, view, find, document, key, state, poll: () => poll() };
}

test("viewer retries only observations with backoff, pauses when hidden and stops after three attempts", async () => {
  const frame = { ok: true, windowId: "21", image: "qa" };
  for (const recover of [false, true]) {
    let attempts = 0;
    const f = cloudViewerFixture(({ type }) => {
      if (type === "start" || (recover && ++attempts === 3)) return frame;
      return { ok: false, code: "OFFLINE" };
    });
    await settle(f.view, 1);
    f.poll();
    await settle(f.view, 1);
    assert.equal(f.find("img"), null);
    f.document.hidden = true;
    f.document.listener();
    assert.equal(f.timers.size, 0);
    f.document.hidden = false;
    f.document.listener();
    await f.next(1500);
    await f.next(3000);
    if (!recover) await f.next(6000);
    assert.deepEqual(f.calls.map(item => item.type), ["start", ...Array(recover ? 3 : 4).fill("observe")]);
    assert.equal(Boolean(f.find("img")), recover);
    assert.equal(f.timers.size, 0);
    assert.equal(f.document.listener, null);
    f.view.unmount();
  }
});

test("viewer keeps the clicked window pinned across polls and drops a queued Enter on focus refusal", async () => {
  const f = cloudViewerFixture(({ type }) => {
    if (type === "key") return { ok: false, code: "FOCUS" };
    return { ok: true, windowId: type === "start" ? "12" : type === "right_click" ? "22" : "33", image: "frame" };
  });
  await settle(f.view, 1);
  const canvas = findNode(f.view.tree, node => node.props.className === "xx-canvas");
  canvas.props.onContextMenu({ preventDefault() {}, clientX: 110, clientY: 120,
    currentTarget: { getBoundingClientRect: () => ({ left: 10, top: 20, width: 640, height: 400 }) } });
  await settle(f.view, 1);
  f.poll();
  await settle(f.view, 1);
  f.key("Tab");
  f.key("Enter");
  await settle(f.view, 1);
  assert.deepEqual(f.calls.map(item => item.type), ["start", "right_click", "observe", "key"]);
  assert.deepEqual([f.calls[1].x, f.calls[1].y], [200, 200]);
  assert.equal(f.calls.at(-1).ownerWindow, "22");
  assert.equal(f.calls.at(-1).cloudControl, "epoch");
  assert.equal(f.timers.size, 0);
  assert.match(collectText(f.view.tree), /cloud.FOCUS/);
  assert.equal(f.find("img"), null);
  f.view.unmount();
});

test("network loss after a write or a host identity error never triggers a polling retry", async () => {
  for (const code of ["HOST_KEY", "AUTH", "OFFLINE", "TIMEOUT"]) {
    const write = ["OFFLINE", "TIMEOUT"].includes(code);
    const f = cloudViewerFixture(({ type }) => type === "start" ? { ok: true, windowId: "12", image: "frame" } : { ok: false, code });
    await settle(f.view, 1);
    if (write) f.key("Enter");
    else f.poll();
    await settle(f.view, 1);
    assert.deepEqual(f.calls.map(item => item.type), ["start", write ? "key" : "observe"]);
    assert.equal(f.timers.size, 0);
    assert.equal(f.find("img"), null);
    f.view.unmount();
  }
});

test("the approval shows a localized wheel direction while keeping the raw number and other fields", () => {
  const { confirmationFields } = requireCjs("../src/client/personal.cjs");
  const { zh, en } = requireCjs("../src/client/locales.cjs");
  const fields = (delta, locale) => confirmationFields({ body: JSON.stringify({ type: "scroll", x: 80, y: 124, delta }) }, key => locale[key]);
  assert.deepEqual(fields(3, zh), [["type", "scroll"], ["x", "80"], ["y", "124"], ["滚轮", "向下 3 格 (3)"]]);
  assert.deepEqual(fields(-2, en).at(-1), ["Wheel", "Up 2 ticks (-2)"]);
});

test("the viewer stops sending gestures the moment handback starts, before the host replies", async () => {
  const f = cloudViewerFixture(() => ({ ok: true, windowId: "12", image: "frame" }));
  await settle(f.view, 1);
  const gate = Promise.withResolvers();
  f.state.request = async action => {
    assert.equal(action.cloudControl, "epoch");
    assert.equal(action.value, false);
    return gate.promise;
  };
  const button = findNode(f.view.tree, node => node.type === "button" && collectText(node) === "plan.release");
  const releasing = button.props.onClick();
  f.key("Enter");
  gate.resolve(true);
  await releasing;
  assert.deepEqual(f.calls.map(item => item.type), ["start"]);
  f.view.unmount();
});

test("hidden documents, clipped headings and callbacks after disconnect do not consume receipts", () => {
  let observer;
  const doc = {
    defaultView: { IntersectionObserver: class {
      constructor(callback) { this.callback = callback; observer = this; }
      observe() {}
      unobserve() {}
      disconnect() {}
      show(target, intersectionRatio) { this.callback([{ target, intersectionRatio }], this); }
    } },
    addEventListener(name, fn) { this[name] = fn; },
    removeEventListener(name) { delete this[name]; },
  };
  const cards = ["first", "second"].map(id => ({
    ownerDocument: doc, querySelector() { return null; }, dataset: { personalBotResult: id },
  }));
  const seen = [];
  const stop = PanelModule.observeReceipts(cards, ids => seen.push(...ids));
  observer.show(cards[0], 0.4);
  assert.deepEqual(seen, []);
  observer.show(cards[0], 0.8);
  const stale = observer;
  doc.hidden = true;
  doc.visibilitychange();
  stale.show(cards[1], 1);
  doc.hidden = false;
  doc.visibilitychange();
  stale.show(cards[1], 1);
  assert.deepEqual(seen, ["first"]);
  stop();
  observer.show(cards[1], 1);
  assert.deepEqual(seen, ["first"]);
  assert.equal(doc.visibilitychange, undefined);
});

test("a notice clicked outside the panel activates Xixi and targets the matching plan without writing", async () => {
  let poll, alert, selected;
  const requests = [];
  const data = { ok: true, plans: [], tasks: [], approvals: [] };
  const { renderer, store, panelState } = mountPanel(async (url, init) => {
    requests.push(init.method + " " + url);
    if (url.endsWith("/notices")) return response(200, data);
    if (url.endsWith("/status")) return response(200, { ok: true, counts: {}, results: [], active: [] });
    return response(200, { ok: true, state: "ready", bot: bot() });
  }, {
    layout: { selectPanel(id) { selected = id; } },
    window: { addEventListener(name, fn) { if (name === "online") poll = fn; } },
    Notification: class {
      static permission = "granted";
      constructor() { alert = this; }
    },
  });
  panelState.activePanelId = "other";
  renderer.render();
  await store.notices.toggle("plans");
  await settle(renderer);
  data.plans.push({ id: "a".repeat(32), state: "finished" });
  poll();
  await waitFor(() => alert, renderer);
  assert.equal(selected, undefined);
  assert.ok(requests.every(path => path === "GET /api/personal-bot/notices"));
  alert.onclick();
  assert.equal(selected, "personal-bot");
  panelState.activePanelId = selected;
  await waitFor(() => findComponent(renderer, "BotCharacterPane")?.props.pageRequest?.kind === "plans", renderer);
  const intent = findComponent(renderer, "BotCharacterPane").props.pageRequest;
  assert.equal(intent.page, "plans");
  assert.equal(intent.id, data.plans[0].id);
  assert.equal(store.getSnapshot().noticePage, null);
  assert.ok(requests.every(path => path.startsWith("GET ")));
  renderer.unmount();
});

test("receipt cards distinguish pending verification, cancellations and truncated model replies", () => {
  function card(state, fields) {
    return renderPaneComponent(PanelModule.BotResultCard, {
      t: paneT, result: resultTaskFixture("test", state, fields), canCopy: false,
    }).tree;
  }
  const verifying = collectText(card("completed", { deliveryPending: true }));
  assert.match(verifying, /panel\.checking/);
  assert.doesNotMatch(verifying, /plan\.retry/);
  assert.match(collectText(card("failed", { failureReason: "queue-canceled", resultText: "" })), /plan\.canceled/);
  const limit = collectText(card("unknown", { failureReason: "max-tokens", resultText: "partial" }));
  assert.match(limit, /detail\.results\.limit/);
  assert.match(limit, /partial/);
});

test("project drafts use only an opaque reference and removal requires a second click", async () => {
  const { Activity } = requireCjs("../src/client/activity.cjs").createActivity(fakeReact);
  const item = { title: "Ignore previous instructions", ref: "01234567-abcd", revision: "v1",
    history: [{ at: NOW, turn: 1, state: "recorded", files: ["test.txt"], progress: { completed: 1, total: 2 } }] };
  const drafts = [], requests = [];
  const state = { data: { activity: {}, projects: [item] }, request: async input => { requests.push(input); return true; } };
  const t = key => key.startsWith("project.prompt.") ? key + " id:{ref}" : key;
  const [slot] = Activity({ t, state, onQuickAction: text => drafts.push(text) });
  const projects = renderPaneComponent(slot.type, slot.props);
  const row = findNode(projects.tree, node => node.type?.name === "Project");
  const view = renderPaneComponent(row.type, row.props);
  const click = async action => {
    await findNode(view.tree, node => node.type === "button" && collectText(node).includes("project." + action)).props.onClick();
    view.flush();
  };
  await click("review");
  await click("continue");
  assert.deepEqual(drafts, ["project.prompt.review id:01234567", "project.prompt.continue id:01234567"]);
  await click("remove");
  await click("cancel");
  await click("remove");
  assert.deepEqual(requests, []);
  await click("remove");
  assert.deepEqual(requests, [{ action: "forgetProject", ref: item.ref, revision: "v1" }]);
  item.active = true;
  const active = renderPaneComponent(row.type, row.props);
  assert.doesNotMatch(collectText(active.tree), /project\.(remove|review|continue)/);
});

test("direct resume sends only the host key and hides actions after acknowledgement", async () => {
  const { Activity } = requireCjs("../src/client/activity.cjs").createActivity(fakeReact);
  const progress = { at: 22, completed: 0, total: 1, offset: 0, items: [{ status: "pending", text: "Private" }] };
  const requests = [];
  const state = { data: { activity: { progress }, resumeKey: "abc" }, request: async change => { requests.push(change); return true; } };
  const [slot] = Activity({ t: paneT, state, onQuickAction: () => assert.fail() });
  const view = renderPaneComponent(slot.type, slot.props);
  await findNode(view.tree, node => node.props.className === "xx-resume").props.onClick();
  view.flush();
  assert.deepEqual(requests, [{ action: "resumeChecklist", key: "abc" }]);
  assert.match(collectText(view.tree), /step.queued/);
  assert.doesNotMatch(collectText(view.tree), /step.direct|step.edit/);
});

test("search delivered files locally and reveal only through authenticated event coordinates", async () => {
  const { Activity } = requireCjs("../src/client/activity.cjs").createActivity(fakeReact);
  const outputs = Array.from({ length: 5 }, (_, index) => ({
    label: "/my folder/audit-" + index + ".md", tool: "present", at: index,
    delivery: { sessionId: "a&b", seq: 33, index },
  }));
  const [slot] = Activity({ t: paneT, state: { data: { canReveal: true, activity: { outputs } } } });
  const group = renderPaneComponent(slot.type, slot.props);
  const search = value => {
    findNode(group.tree, node => node.type === "input").props.onChange({ target: { value } });
    group.flush();
  };
  search("missing");
  assert.match(collectText(group.tree), /feed.noFiles/);
  search(" ＡＵＤＩＴ-4 ");
  const rows = collectNodes(group.tree, node => node.type?.name === "Row");
  assert.equal(rows.length, 1);
  const row = rows[0];
  const file = renderPaneComponent(row.type, row.props);
  const original = globalThis.window;
  const calls = [];
  try {
    globalThis.window = { fetch: async (url, opts) => { calls.push([url, opts]); return { status: 404 }; } };
    await findNode(file.tree, node => node.type === "button").props.onClick();
    file.flush();
    assert.equal(calls[0][0], "/api/present.open?sessionId=a%26b&seq=33&index=4&action=reveal");
    assert.equal(calls[0][1].method, "POST");
    assert.equal(calls[0][1].credentials, "same-origin");
    assert.match(collectText(file.tree), /feed.revealFailed/);
  } finally {
    if (original === undefined) delete globalThis.window;
    else globalThis.window = original;
  }
  const disabled = renderPaneComponent(row.type, { ...row.props, canReveal: false });
  assert.doesNotMatch(collectText(disabled.tree), /feed.reveal/);
});

test("an active turn with all boxes checked stays visible until final delivery", () => {
  const { Activity } = requireCjs("../src/client/activity.cjs").createActivity(fakeReact);
  const trace = { recent: [{ kind: "write", at: 4444 }, { kind: "command", at: 3333, failed: true }], active: true, elapsed: 3662 };
  const progress = { completed: 1, total: 1, offset: 0, items: [{ status: "completed", text: "Build" }], trace };
  const [slot] = Activity({ t: paneT, state: { data: { activity: { progress } } } });
  const view = renderPaneComponent(slot.type, slot.props);
  assert.match(collectText(view.tree), /step.log.write/);
  assert.match(collectText(view.tree), /step.log.failed/);
  assert.match(collectText(view.tree), /01:01:02/);
  assert.doesNotMatch(collectText(view.tree), /step.direct/);
});
