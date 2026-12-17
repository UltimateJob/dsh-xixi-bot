"use strict";

const React = require("react");

const h = React.createElement;

/** Fixed Chat selection for the embedded Conversation occurrence. */
function BotChatView(props) {
  return props.renderSlot("conversation.session", { view: "chat" });
}

/**
 * Session-scoped host for the embedded public Conversation content. The
 * Session comes from the SessionProvider established by the root panel; this
 * component never addresses or opens a Session by itself.
 */
function BotChatSlot(props) {
  const {
    sessionId,
    useSession,
    useConversation,
    useSessions,
    renderFactorySlot,
    openWorkspace,
    t,
  } = props;
  const session = useSession((value) => value);
  const conversation = useConversation((value) => value);
  const active = conversation.activeTargets.size > 0
    || (!session.blank && !session.awaitingFirstTurn)
    || session.running;
  const shellPhase = active ? "active" : session.promptAttempted ? "engaging" : "blank";
  const summaryBlank = useSessions((state) => state.byId[sessionId]?.blank);
  const settling = shellPhase === "blank" && session.openState === "loading" && summaryBlank !== true;
  const hero = shellPhase === "blank" && (session.openState === "open" || summaryBlank === true);
  const phase = settling ? "settling" : hero ? "hero" : "active";
  const translate = typeof t === "function" ? t : (key) => key;
  const missingFactory = h(
    "div",
    { className: "dpb-chat__state", "data-personal-bot-factory-fallback": "" },
    h(
      "div",
      {
        className: "dpb-alert",
        role: "alert",
        "data-personal-bot-error": "",
        "data-personal-bot-error-code": "conversation-factory-missing",
      },
      h("p", { className: "dpb-alert__title" }, translate("chat.unavailable.title")),
      h("p", { className: "dpb-alert__message" }, translate("chat.unavailable.body")),
    ),
    h(
      "button",
      {
        type: "button",
        className: "dpb-button dpb-cta",
        onClick: () => { globalThis.location?.reload?.(); },
      },
      translate("chat.unavailable.reload"),
    ),
  );

  return h(
    "div",
    {
      className: "dpb-chat-surface",
      "data-personal-bot-conversation": sessionId,
      style: {
        display: "flex",
        flexDirection: "column",
        flex: "1 1 auto",
        minHeight: 0,
        width: "100%",
      },
    },
    renderFactorySlot("conversation.content", {
      variant: "embedded",
      phase,
      hero,
      onWorkspaceSelected: openWorkspace,
    }, { slots: { views: BotChatView }, fallback: missingFactory }),
  );
}

module.exports = {
  BotChatSlot,
  BotChatView,
};
