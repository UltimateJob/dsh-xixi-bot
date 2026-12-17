import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE_PATH = path.join(ROOT, "client.js");
const bundleSource = readFileSync(BUNDLE_PATH, "utf8");
const packageJson = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));

function makeFakeReact() {
  return {
    Fragment: "Fragment",
    createElement: (type, props, ...children) => ({
      type,
      props: props || {},
      children,
    }),
    useState: (value) => [value, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useId: () => ":r0:",
  };
}

function readRegistration() {
  let registration;
  const sandbox = {
    window: {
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
  };
  vm.runInNewContext(bundleSource, sandbox, { filename: "client.js" });
  return registration;
}

function loadPlugin() {
  const registration = readRegistration();
  assert.ok(registration, "the bundle must call window.__ModuleLoader__.load");
  assert.equal(registration.id, "dsh-xixi-bot");
  const requested = [];
  const fakeReact = makeFakeReact();
  const plugin = registration.factory((id) => {
    requested.push(id);
    if (id === "react") return fakeReact;
    throw new Error(`unexpected external require: ${id}`);
  });
  return { registration, plugin, requested, fakeReact };
}

function createFakeContext() {
  const dictionaries = new Map();
  const registrations = [];
  const injections = [];
  const effects = [];
  const opened = [];
  const openWorkspaceCalls = [];
  const conversationDefinitions = [];
  const sessions = {
    list: {
      getSnapshot: () => ({ byId: {} }),
      subscribe: () => () => {},
    },
    scope: (sessionId) => ({ sessionId }),
  };
  const activeLocale = "en";
  const composer = { draft: "", drafts: [], focused: 0, notices: [] };
  const conversation = {
    input: {
      for: () => ({
        state: { getSnapshot: () => ({ draft: composer.draft, ...composer.snapshot }) },
        get draftSnapshot() { return composer.document; },
        insertReference: (ref, span) => composer.insertReference(ref, span),
        setDraft: (value) => { composer.draft = value; composer.drafts.push(value); },
        focus: () => { composer.focused += 1; },
        notify: (level, value) => { composer.notices.push({ level, value }); },
      }),
    },
  };

  const ctx = {
    get(name) {
      return name === "conversation" ? conversation : undefined;
    },
    effect(callback, label) {
      const dispose = callback();
      effects.push({ label, dispose });
      return () => {
        if (typeof dispose === "function") dispose();
      };
    },
    locale: {
      register(namespace, dicts) {
        dictionaries.set(namespace, dicts);
        return () => {
          dictionaries.delete(namespace);
        };
      },
      bind(namespace) {
        return (key) => {
          const dicts = dictionaries.get(namespace) || {};
          return dicts[activeLocale]?.[key] ?? key;
        };
      },
    },
    slots: {
      inject(key, callback) {
        injections.push(key);
        const dispose = callback();
        return () => {
          if (typeof dispose === "function") dispose();
        };
      },
      register(options, component) {
        const entry = { options, component };
        registrations.push(entry);
        return () => {
          const index = registrations.indexOf(entry);
          if (index >= 0) registrations.splice(index, 1);
        };
      },
    },
    uiWorkspace: {
      openSession(sessionId) {
        opened.push(sessionId);
      },
      openWorkspace(workspaceId, adopt) {
        openWorkspaceCalls.push({ workspaceId, adopt });
      },
    },
    sessions,
    uiConversation: {
      events: {
        register(definition) {
          conversationDefinitions.push(definition);
          return () => {
            const index = conversationDefinitions.indexOf(definition);
            if (index >= 0) conversationDefinitions.splice(index, 1);
          };
        },
      },
    },
  };

  return {
    ctx,
    dictionaries,
    registrations,
    injections,
    effects,
    opened,
    openWorkspaceCalls,
    conversationDefinitions,
    sessions,
    composer,
  };
}

function walkElements(node, visit) {
  if (Array.isArray(node)) {
    for (const child of node) walkElements(child, visit);
    return;
  }
  if (!node || typeof node !== "object") return;
  visit(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkElements(child, visit);
  }
}

function textOf(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!node || typeof node !== "object") return "";
  return textOf(node.children);
}

test("package and client artifact use the bare package name and lazy-CJS format", () => {
  assert.equal(packageJson.name, "dsh-xixi-bot");
  assert.equal(packageJson.exports["./client"], "./client.js");
  assert.equal(packageJson.type, "module");
  assert.match(bundleSource, /^\/\* Generated by scripts\/build-client\.mjs/);
  assert.match(bundleSource, /window\.__ModuleLoader__\.load\(\{/);
  assert.match(bundleSource, /id: "dsh-xixi-bot"/);
  assert.match(bundleSource, /factory: \(require\) => \{/);
  assert.doesNotMatch(bundleSource, /^\s*(?:import|export)\s/m);

  const check = spawnSync(process.execPath, ["--check", BUNDLE_PATH], { encoding: "utf8" });
  assert.equal(check.status, 0, check.stderr);
});

test("the Client factory only requests baseline React at runtime", () => {
  const { plugin, requested } = loadPlugin();
  assert.deepEqual(requested, ["react"]);
  assert.equal(plugin.name, "dsh-xixi-bot");
  assert.deepEqual(
    [...plugin.inject],
    ["slots", "locale", "uiWorkspace", "layout", "uiConversation", "sessions"],
  );
  assert.equal(typeof plugin.apply, "function");
});

test("client.js embeds the current CJS client sources", () => {
  const sourceDir = path.join(ROOT, "src", "client");
  const files = readdirSync(sourceDir).filter((file) => file.endsWith(".cjs")).sort();
  assert.ok(files.length > 0);
  for (const file of files) {
    const source = readFileSync(path.join(sourceDir, file), "utf8")
      .replace(/\r\n/g, "\n")
      .replace(/\n+$/, "");
    assert.ok(
      bundleSource.includes(source),
      `${file} changed after client.js was built; rebuild the client`,
    );
  }
});

test("apply registers the four public slots and the locale namespace", () => {
  const { plugin } = loadPlugin();
  const fake = createFakeContext();
  plugin.apply(fake.ctx);

  assert.deepEqual(fake.injections, [
    "sidebar.panellist",
    "main",
    "personal-bot.chat",
    "conversation.session.header.actions",
  ]);
  assert.equal(fake.registrations.length, 4);

  assert.ok(fake.dictionaries.has("dsh-xixi-bot"));
  assert.deepEqual(Object.keys(fake.dictionaries.get("dsh-xixi-bot")).sort(), ["en", "zh"]);

  const byName = (name) => fake.registrations.find((entry) => entry.options.name === name);

  const sidebar = byName("sidebar.panellist");
  assert.equal(sidebar.options.id, "personal-bot");
  assert.equal(sidebar.options.order, -1);
  assert.equal(sidebar.options.locale, "dsh-xixi-bot");
  assert.equal(sidebar.options.label(), "My Xixi");
  assert.equal(typeof sidebar.component, "function");

  const main = byName("main");
  assert.equal(main.options.key, "personal-bot");
  assert.equal(main.options.locale, "dsh-xixi-bot");
  assert.equal(main.options.children["personal-bot.chat"].kind, "single");
  assert.equal(main.options.children["personal-bot.chat"].scope, "session");
  assert.equal(typeof main.options.inject, "function");
  const face = main.options.inject();
  assert.equal(face.openSession, undefined, "the panel must not offer a native-open action");
  assert.equal(typeof face.promptBot, "function");
  assert.equal(face.sessions, fake.sessions);
  // Follow-up actions can protect a draft. Explicit shortcuts replace only text.
  assert.equal(face.promptBot("session-123", "list my tasks", "draft kept"), true);
  assert.deepEqual(fake.composer.drafts, ["list my tasks"]);
  assert.equal(fake.composer.focused, 1);
  assert.equal(face.promptBot("session-123", "list my workspaces", "draft kept"), false);
  assert.deepEqual(fake.composer.drafts, ["list my tasks"]);
  assert.equal(fake.composer.focused, 2);
  assert.deepEqual(fake.composer.notices, [{ level: "info", value: "draft kept" }]);
  assert.equal(face.promptBot("session-123", "list my workspaces"), true);
  assert.equal(face.promptBot("session-123", "list my sessions"), true);
  assert.deepEqual(fake.composer.drafts, ["list my tasks", "list my workspaces", "list my sessions"]);
  assert.equal(fake.composer.focused, 4);
  assert.equal(fake.composer.notices.length, 1);
  fake.composer.document = {
    text: "old @file \n> quote",
    references: [{ clipboardText: "@file", offset: 4, length: 5 }],
    quotes: [{ text: "quote", offset: 11, length: 7 }],
  };
  fake.composer.snapshot = { attachmentIds: ["attachment"] };
  assert.equal(face.promptBot("session-123", "new task"), true);
  assert.equal(fake.composer.draft.text, "@file\n> quote\nnew task");
  assert.equal(fake.composer.draft.references[0].offset, 0);
  assert.equal(fake.composer.draft.quotes[0].offset, 6);
  assert.deepEqual(fake.composer.snapshot.attachmentIds, ["attachment"]);
  fake.composer.document = undefined;
  fake.composer.snapshot = { occurrences: [{ ref: "a" }, { ref: "b" }], draftRev: 5 };
  const chips = [];
  fake.composer.insertReference = (ref, span) => {
    assert.equal(span.draftRev, fake.composer.snapshot.draftRev++);
    chips.splice(span.start, 0, ref.ref);
  };
  assert.equal(face.promptBot("session-123", "another task"), true);
  assert.deepEqual(chips, ["a", "b"]);
  fake.composer.snapshot.phase = "sending";
  assert.equal(face.promptBot("session-123", "too late"), false);
  assert.equal(fake.composer.draft, "another task");
  assert.equal(typeof face.hooks.bot.getSnapshot, "function");
  assert.equal(typeof face.hooks.bot.subscribe, "function");
  assert.deepEqual(fake.opened, []);
  assert.equal(typeof main.component, "function");

  const chat = byName("personal-bot.chat");
  assert.equal(chat.options.locale, "dsh-xixi-bot");
  assert.equal(typeof chat.options.inject, "function");
  assert.equal(typeof chat.component, "function");
  chat.options.inject().openWorkspace("workspace-2", false);
  assert.deepEqual(fake.openWorkspaceCalls.at(-1), { workspaceId: "workspace-2", adopt: false });

  const header = byName("conversation.session.header.actions");
  assert.equal(header.options.id, "personal-bot-avatar");
  assert.equal(header.options.order, -20);
  assert.equal(header.options.locale, "dsh-xixi-bot");
  const headerFace = header.options.inject();
  assert.equal(headerFace.hooks.bot, face.hooks.bot);
  assert.equal(typeof header.component, "function");

  // The Host's onboarding trigger stays in the log and Trajectory, but never
  // renders as a user message in Chat.
  assert.equal(fake.conversationDefinitions.length, 1);
  const onboarding = fake.conversationDefinitions[0];
  assert.equal(onboarding.kind, "personal-bot-onboarding");
  assert.equal(onboarding.target, "chat");
  const event = {
    type: "user/message",
    surfaceOp: "append",
    seq: 7,
    data: { id: "message-1", source: { kind: "personal-bot/onboarding" } },
  };
  assert.deepEqual({ ...onboarding.match(event) }, {
    id: "message-1",
    role: "start",
    exclusive: true,
  });
  assert.deepEqual(
    onboarding.match({ ...event, data: { id: "message-2", source: { kind: "user" } } }),
    null,
  );
  assert.equal(onboarding.match({ ...event, type: "assistant/message" }), null);
  assert.equal(onboarding.match(null), null);
  assert.equal(onboarding.match({ ...event, surfaceOp: "replace" }), null);
  assert.equal(onboarding.match({ ...event, surfaceOp: undefined }), null);
  assert.deepEqual({ ...onboarding.start(undefined, { event }) }, { id: "message-1" });
  assert.deepEqual(
    { ...onboarding.start(undefined, {
      event: {
        type: "user/message",
        surfaceOp: "append",
        seq: 9,
        data: { source: { kind: "personal-bot/onboarding" } },
      },
    }) },
    { id: "seq-9" },
  );
  const state = { id: "message-1" };
  assert.equal(onboarding.update({ state }, event), state);
  assert.equal(onboarding.buildViewNode(), null);

  // The store is owned by an apply-scoped effect and can be disposed cleanly.
  assert.equal(fake.effects.length, 4);
  assert.ok(fake.effects.some(effect => effect.label.endsWith("task notifications")));
  for (const effect of fake.effects) {
    assert.doesNotThrow(() => effect.dispose());
  }
});

test("the Bot chat host renders the public embedded Conversation Factory", () => {
  const { plugin, fakeReact } = loadPlugin();
  const fake = createFakeContext();
  plugin.apply(fake.ctx);

  const chat = fake.registrations.find((entry) => entry.options.name === "personal-bot.chat");
  assert.ok(chat, "the private chat child slot must be registered");

  const openWorkspace = () => {};
  let factoryCall;
  const node = chat.component({
    sessionId: "bot-session-1",
    openWorkspace,
    t: (key) => key,
    useSession: (selector) => selector({
      blank: false,
      awaitingFirstTurn: false,
      openState: "open",
      running: false,
    }),
    useConversation: (selector) => selector({ activeTargets: new Set(["chat"]) }),
    useSessions: (selector) => selector({ byId: { "bot-session-1": { blank: false } } }),
    renderFactorySlot: (name, input, options) => {
      factoryCall = { name, input, options };
      return fakeReact.createElement("div", { "data-test-factory": name });
    },
  });

  assert.equal(node.props["data-personal-bot-conversation"], "bot-session-1");
  assert.equal(factoryCall.name, "conversation.content");
  assert.equal(factoryCall.input.variant, "embedded");
  assert.equal(factoryCall.input.phase, "active");
  assert.equal(factoryCall.input.hero, false);
  assert.equal(factoryCall.input.onWorkspaceSelected, openWorkspace);
  assert.equal(typeof factoryCall.options.slots.views, "function");

  const view = factoryCall.options.slots.views({
    renderSlot: (name, input) => ({ name, input }),
  });
  assert.equal(view.name, "conversation.session");
  assert.equal(view.input.view, "chat");
});

test("the Bot chat host shows a localized fallback when the Conversation Factory is missing", () => {
  const { plugin } = loadPlugin();
  const fake = createFakeContext();
  plugin.apply(fake.ctx);

  const chat = fake.registrations.find((entry) => entry.options.name === "personal-bot.chat");
  assert.ok(chat);
  let factoryCall;
  const node = chat.component({
    sessionId: "bot-session-1",
    openWorkspace: () => {},
    t: (key) => key,
    useSession: (selector) => selector({
      blank: false,
      awaitingFirstTurn: false,
      openState: "open",
      running: false,
    }),
    useConversation: (selector) => selector({ activeTargets: new Set(["chat"]) }),
    useSessions: (selector) => selector({ byId: { "bot-session-1": { blank: false } } }),
    renderFactorySlot: (name, input, options) => {
      factoryCall = { name, input, options };
      return options.fallback;
    },
  });

  assert.equal(factoryCall.name, "conversation.content");
  assert.equal(factoryCall.input.variant, "embedded");
  assert.ok(factoryCall.options.fallback);

  const elements = [];
  walkElements(node, (element) => elements.push(element));
  const alert = elements.find((element) => element.props
    && element.props["data-personal-bot-error-code"] === "conversation-factory-missing");
  assert.ok(alert);
  assert.equal(alert.props.role, "alert");
  assert.match(textOf(node), /chat\.unavailable\.title/);
  assert.match(textOf(node), /chat\.unavailable\.body/);
  assert.ok(elements.find((element) => element.type === "button"
    && textOf(element) === "chat.unavailable.reload"));
});

test("the licensed character artwork is embedded and the UI uses theme tokens", () => {
  const iconBytes = readFileSync(path.join(ROOT, "icon.png"));
  assert.equal(iconBytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(iconBytes.readUInt32BE(16), 256);
  assert.equal(iconBytes.readUInt32BE(20), 256);
  assert.ok(iconBytes.length <= 256 * 1024, "the plugin icon must stay below the 256 KiB limit");

  for (const file of ["pet.webp"]) {
    const bytes = readFileSync(path.join(ROOT, "assets", "xixi", file));
    assert.equal(bytes.subarray(0, 4).toString(), "RIFF", `${file} must be a WebP`);
    assert.equal(bytes.subarray(8, 12).toString(), "WEBP", `${file} must be a WebP`);
  }

  assert.equal(packageJson.icon, "icon.png");
  assert.equal(packageJson.exports["./icon"], "./icon.png");
  assert.doesNotMatch(packageJson.description, /\boriginal\b/i);
  for (const entry of ["icon.png", "assets", "THIRD_PARTY_NOTICES.md"]) {
    assert.ok(packageJson.files.includes(entry), `package files must include ${entry}`);
  }
  for (const [localeFile, forbidden] of [
    ["locale/en.json", /\boriginal\b/i],
    ["locale/zh.json", /原创/],
  ]) {
    const meta = JSON.parse(readFileSync(path.join(ROOT, localeFile), "utf8")).meta;
    const copy = `${meta.title}\n${meta.description}`;
    assert.doesNotMatch(copy, forbidden, `${localeFile} must not describe the artwork as original`);
  }

  const notices = readFileSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8");
  assert.match(notices, /YunYueSama/);
  assert.match(notices, /codex-deepseek-pet/);
  assert.match(notices, /15aa825e16c832a049800797789506e639ddba09/);
  for (const file of [
    "assets/xixi/README.md",
    "assets/xixi/LICENSE-YunYueSama.txt",
    "assets/xixi/ASSET_LICENSE-YunYueSama.md",
  ]) {
    assert.ok(existsSync(path.join(ROOT, file)), `missing attribution resource ${file}`);
  }
  const license = readFileSync(path.join(ROOT, "assets", "xixi", "LICENSE-YunYueSama.txt"), "utf8");
  assert.match(license, /大肥鱼项目署名许可 1\.0/);

  const avatarSource = readFileSync(path.join(ROOT, "src", "client", "avatar.cjs"), "utf8");
  assert.match(avatarSource, /BotCharacterIcon/);
  assert.match(avatarSource, /BotCharacterAvatar/);
  assert.doesNotMatch(avatarSource, /BotCharacterPortrait/);
  assert.match(avatarSource, /assets\.generated\.cjs/);
  assert.doesNotMatch(avatarSource, /BotWhaleGirl|BotQWhale|<svg\b/);

  const petSource = readFileSync(path.join(ROOT, "src", "client", "pet.cjs"), "utf8");
  assert.match(petSource, /BotPet/);
  assert.match(petSource, /prefersReducedMotion/);
  assert.match(petSource, /data-personal-bot-pet-handle/);
  assert.match(petSource, /aria-expanded/);
  // The avatar is fixed in the header: nothing moves it or remembers a position.
  for (const gone of [/localStorage/, /onPointerDown/, /onLostPointerCapture/, /onKeyDown/, /ResizeObserver/, /setPointerCapture/, /pointercancel/, /data-personal-bot-pet-hint/, /data-personal-bot-pet-reset/, /dragHint/, /data-positioned/, /data-dragging/]) {
    assert.doesNotMatch(petSource, gone);
  }

  assert.match(bundleSource, /data:image\/webp;base64,/);
  assert.match(bundleSource, /data:image\/png;base64,/);
  for (const [file, mime] of [
    ["icon.png", "image/png"],
    ["assets/xixi/pet.webp", "image/webp"],
  ]) {
    const encoded = readFileSync(path.join(ROOT, file)).toString("base64");
    assert.ok(
      bundleSource.includes(`data:${mime};base64,${encoded}`),
      `${file} is not embedded in client.js; rebuild the client`,
    );
  }

  const uiSource = readFileSync(path.join(ROOT, "src", "client", "ui.cjs"), "utf8");
  assert.match(uiSource, /BotCharacterIcon/);
  assert.match(uiSource, /BotCharacterAvatar/);
  assert.match(uiSource, /BotPet/);
  assert.match(uiSource, /dpb-hero__avatar \{[\s\S]*?border-radius: 50%/);
  assert.match(uiSource, /--dpb-pet-avatar/);
  assert.match(uiSource, /dpb-pet__avatar \{[\s\S]*?border-radius: 50%/);
  assert.match(uiSource, /\[data-better-sidechat-actions\]/);
  assert.match(petSource, /data-personal-bot-pet-avatar/);
  assert.match(petSource, /PET_AVATAR_CROP/);
  // The avatar floats over the conversation in a layer; there is no header.
  assert.match(uiSource, /\.dpb-pet-layer \{[\s\S]*?position: absolute/);
  assert.match(uiSource, /padding-top: var\(--dpb-pet-lane\)/);
  assert.match(uiSource, /clip-path: circle\(50%/);
  assert.match(uiSource, /\.dpb-pet \{[^}]*left: 50%;[^}]*translateX\(-50%\)/);
  const theme = readFileSync(path.join(ROOT, "src", "client", "theme.cjs"), "utf8");
  assert.doesNotMatch(theme, /\.dpb-pet \{[^}]*(left:|transform:|flex-direction: row)/);
  assert.match(theme, /@container xixi-pet/);
  for (const gone of [/dpb-chat__header/, /dpb-chat__native/, /dpb-chat__detail-toggle/, /dpb-chat__character/]) {
    assert.doesNotMatch(uiSource, gone);
  }
  assert.match(uiSource, /pet\.activate/);
  for (const gone of [/pet\.dragShort/, /pet\.drag"/, /pet\.controls/, /pet\.reset/, /dpb-pet__reset/, /dpb-pet__hint/, /chat\.openNative/]) {
    assert.doesNotMatch(uiSource, gone);
  }
  assert.doesNotMatch(uiSource, /BotWhaleGirl|BotQWhale/);
  assert.doesNotMatch(uiSource, /data-personal-bot-character-name|data-personal-bot-character-role/);
  assert.doesNotMatch(uiSource, /dpb-chat__avatar/);
  assert.doesNotMatch(uiSource, /#[0-9a-fA-F]{3,8}\b/, "UI CSS must not hard-code hex colors");
  assert.doesNotMatch(uiSource, /\.detail\b/, "UI must never render Host error details");
  assert.doesNotMatch(uiSource, /errorInfo\.detail/, "UI must never render Host error details");
  assert.doesNotMatch(uiSource, /dpb-alert__detail/, "dead Host-detail style returned");
  for (const token of [
    "--dsw-alias-bg-base",
    "--dsw-alias-label-primary",
    "--dsw-alias-label-secondary",
    "--dsw-alias-button-primary-fill",
    "--dsw-alias-state-error-primary",
    "--dsw-alias-border-l2",
    "--dsw-radius-md",
  ]) {
    assert.ok(uiSource.includes(token), `UI should use ${token}`);
  }
  assert.ok(uiSource.includes("prefers-reduced-motion"));
  assert.ok(uiSource.includes("focus-visible"));
  assert.ok(uiSource.includes("pointer: coarse"));
});

test("the whale-girl character is defined in both client locales", () => {
  const { plugin } = loadPlugin();
  const fake = createFakeContext();
  plugin.apply(fake.ctx);
  const dictionaries = fake.dictionaries.get("dsh-xixi-bot");
  assert.ok(dictionaries);
  assert.equal(dictionaries.zh["nav.label"], "我的汐汐");
  assert.equal(dictionaries.zh["character.name"], "汐汐");
  assert.equal(dictionaries.en["character.name"], "Xixi");
  assert.equal(dictionaries.zh["character.role"], "鲸鱼娘");
  assert.equal(dictionaries.en["character.role"], "Whale girl");
  assert.match(dictionaries.zh["hero.tagline"], /汐汐/);
  assert.match(dictionaries.en["hero.tagline"], /Xixi/);
  assert.match(dictionaries.zh["avatar.label"], /汐汐/);
  assert.match(dictionaries.en["avatar.label"], /Xixi/);
  assert.match(dictionaries.zh["pet.activate"], /汐汐/);
  assert.match(dictionaries.en["pet.activate"], /Xixi/);
  for (const locale of ["zh", "en"]) {
    for (const gone of ["pet.drag", "pet.dragShort", "pet.controls", "pet.reset"]) {
      assert.equal(dictionaries[locale][gone], undefined, `${gone} must be gone from ${locale}`);
    }
  }
});
