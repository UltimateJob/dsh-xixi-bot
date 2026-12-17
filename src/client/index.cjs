"use strict";

const { createBotStore } = require("./store.cjs");
const { LEGACY_PET_POSITION_KEY } = require("./pet-model.cjs");
const { createConnectorsController } = require("./connectors.cjs");
const { createComponents, watchResults } = require("./ui.cjs");
const { BotChatSlot } = require("./chat-surface.cjs");
const { zh, en } = require("./locales.cjs");
const {
  BOT_CHAT_SLOT,
  HEADER_AVATAR_ID,
  LOCALE_NS,
  PANEL_ID,
} = require("./constants.cjs");

const name = "dsh-xixi-bot";

// Cordis Client service dependencies. `layout` supplies the global
// usePanelInfo seat used to notice each activation of the main panel.
// `uiConversation` owns the Chat event definitions; `sessions` supplies the
// public retain/refresh/catalog API used by the Bot panel.
const inject = ["slots", "locale", "uiWorkspace", "layout", "uiConversation", "sessions"];

const ONBOARDING_SOURCE_KIND = "personal-bot/onboarding";

function onboardingMessageId(event) {
  if (!event || event.type !== "user/message") return null;
  // Inline equivalent of @deepseek-ai/dsh-session/types' isAppendSurfaceEvent:
  // only append-origin messages are transcript input; replacement copies are
  // model-only and must not claim/hide an ordinary appended message.
  if (event.surfaceOp !== "append") return null;
  const data = event.data;
  if (!data || !data.source || data.source.kind !== ONBOARDING_SOURCE_KIND) return null;
  if (data.id !== undefined && data.id !== null) return String(data.id);
  if (event.seq !== undefined) return "seq-" + String(event.seq);
  return null;
}

/**
 * Host-created onboarding trigger. It is a real `user/message` in the Session
 * log, but only the Bot's greeting reply belongs in Chat. Claim the event
 * exclusively on the Chat target and build no view node, so the generic input
 * Definition never presents the internal trigger. Other views (Trajectory)
 * still retain the authoritative log event.
 */
const ONBOARDING_DEFINITION = {
  kind: "personal-bot-onboarding",
  target: "chat",
  match(event) {
    const id = onboardingMessageId(event);
    return id === null ? null : { id, role: "start", exclusive: true };
  },
  start(_context, match) {
    return { id: onboardingMessageId(match.event) || "" };
  },
  update(context) {
    return context.state;
  },
  buildViewNode() {
    return null;
  },
};

function apply(ctx) {
  const store = createBotStore();

  // The avatar is fixed now; remove the position it used to store.
  try {
    window.localStorage?.removeItem?.(LEGACY_PET_POSITION_KEY);
  } catch {
    // Storage may be unavailable; there is nothing to clean then.
  }

  ctx.effect(() => () => store.dispose(), "dsh-xixi-bot: bot state");
  ctx.effect(
    () => ctx.locale.register(LOCALE_NS, { zh, en }),
    "dsh-xixi-bot: locale",
  );
  ctx.effect(
    () => ctx.uiConversation.events.register(ONBOARDING_DEFINITION),
    "dsh-xixi-bot: onboarding conversation definition",
  );
  const t = ctx.locale.bind(LOCALE_NS);
  ctx.effect(() => watchResults(store, t), "dsh-xixi-bot: task notifications");
  const { BotSidebarIcon, BotHeaderAvatar, BotPanel } = createComponents(store);

  // The character pane's connector section reads the platform's own routes.
  let connectorsController = null;
  const connectors = {
    open() {
      if (!connectorsController) {
        connectorsController = createConnectorsController({
          fetchImpl: (input, init) => window.fetch(input, init),
          language: () => String((typeof document === "undefined" ? "" : document.documentElement.lang) || "en").split("-")[0].toLowerCase(),
        });
      }
      connectorsController.start();
      return connectorsController;
    },
    close() {},
  };

  // Root navigation entry, above the shipped global panels (Plugins is order 0,
  // Automation tasks is order 10). The sidebar renders the row button, label,
  // tooltip, selected state, and keyboard behavior; this component draws only
  // the character icon at the requested size.
  ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
    name: "sidebar.panellist",
    id: PANEL_ID,
    order: -1,
    label: () => t("nav.label"),
    locale: LOCALE_NS,
  }, BotSidebarIcon));

  // The panel holds the Bot Session itself and embeds DSH's native
  // Conversation Content through a private session-scoped child.
  ctx.slots.inject("main", () => ctx.slots.register({
    name: "main",
    key: PANEL_ID,
    locale: LOCALE_NS,
    children: {
      [BOT_CHAT_SLOT]: { kind: "single", scope: "session" },
    },
    inject: () => ({
      hooks: { bot: store },
      sessions: ctx.sessions,
      connectors,
      // The native DeepSeek sidebar is bound to the Session on screen, and a
      // main panel has none. Opening the Bot's own conversation in the native
      // view puts that Session on screen, so the sidebar's tools work on it.
      openNative: (sessionId) => {
        try {
          ctx.uiWorkspace.openSession(sessionId)
        } catch {
          // A build without the workspace view simply does nothing.
        }
      },
      promptBot: (sessionId, text, draftKeptNotice) => {
        // Prefill the Bot's own composer through the public Conversation
        // input. An existing draft is never overwritten.
        try {
          const scope = ctx.sessions.scope ? ctx.sessions.scope(sessionId) : undefined;
          const input = scope ? ctx.get("conversation")?.input?.for?.(scope) : null;
          if (!input || typeof input.setDraft !== "function") return false;
          const draft = input.state?.getSnapshot?.()?.draft;
          if (typeof draft === "string" && draft.trim().length > 0) {
            if (typeof input.focus === "function") input.focus();
            if (draftKeptNotice && typeof input.notify === "function") input.notify("info", draftKeptNotice);
            return false;
          }
          input.setDraft(text);
          if (typeof input.focus === "function") input.focus();
          return true;
        } catch {
          return false;
        }
      },
    }),
  }, BotPanel));

  // Session-scoped child rendered only inside the Bot panel's SessionProvider.
  // It delegates history, composer, tool cards, and interaction takeovers to
  // the public conversation.content Factory.
  ctx.slots.inject(BOT_CHAT_SLOT, () => ctx.slots.register({
    name: BOT_CHAT_SLOT,
    locale: LOCALE_NS,
    inject: () => ({
      openWorkspace: (workspaceId, adopt) => ctx.uiWorkspace.openWorkspace(workspaceId, adopt),
    }),
  }, BotChatSlot));

  // Session-scoped header identity. The component compares the slot's
  // sessionId with the registered Bot Session id and renders nothing otherwise;
  // it never identifies a Bot by preset alone.
  ctx.slots.inject("conversation.session.header.actions", () => ctx.slots.register({
    name: "conversation.session.header.actions",
    id: HEADER_AVATAR_ID,
    order: -20,
    label: () => t("avatar.label"),
    locale: LOCALE_NS,
    inject: () => ({ hooks: { bot: store } }),
  }, BotHeaderAvatar));
}

module.exports = { name, inject, apply };
