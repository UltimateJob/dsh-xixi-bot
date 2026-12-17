"use strict";

const React = require("react");
const { icon } = require("./assets.generated.cjs");

const h = React.createElement;

function isNamedImage(props) {
  return !props.decorative
    && typeof props.label === "string"
    && props.label.length > 0;
}

function imageSemantics(props, named) {
  return {
    alt: named ? props.label : "",
    role: named ? "img" : undefined,
    "aria-label": named ? props.label : undefined,
    "aria-hidden": named ? undefined : true,
  };
}

const IMAGE_STYLE = Object.freeze({
  display: "block",
  pointerEvents: "none",
  userSelect: "none",
});

/**
 * Small character icon used by the sidebar entry and the native Conversation
 * header. The raster artwork is a licensed, transparent head crop; it is kept
 * separate from the host tile so both light and dark themes show through.
 */
function BotCharacterIcon(props) {
  const fallback = 20;
  const size = typeof props.size === "number" && Number.isFinite(props.size) && props.size > 0
    ? props.size
    : fallback;
  const named = isNamedImage(props);
  return h("img", {
    src: icon,
    width: size,
    height: size,
    draggable: false,
    className: props.className,
    "data-personal-bot-character-icon": "",
    "data-active": props.active ? "true" : undefined,
    ...imageSemantics(props, named),
    style: {
      ...IMAGE_STYLE,
      flex: "0 0 auto",
      width: size,
      height: size,
      objectFit: "contain",
    },
  });
}

/**
 * Circular character avatar used on the first-run welcome view. The parent
 * layout owns the diameter; the image fills the circle.
 */
function BotCharacterAvatar(props) {
  const named = isNamedImage(props);
  return h(
    "span",
    {
      className: props.className,
      "data-personal-bot-character-avatar": "",
      style: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        position: "relative",
        flex: "0 0 auto",
        width: "100%",
        height: "100%",
        borderRadius: "50%",
        overflow: "hidden",
      },
    },
    h("img", {
      src: icon,
      draggable: false,
      "data-personal-bot-character-avatar-image": "",
      ...imageSemantics(props, named),
      style: {
        ...IMAGE_STYLE,
        width: "100%",
        height: "100%",
        objectFit: "cover",
      },
    }),
  );
}

module.exports = { BotCharacterAvatar, BotCharacterIcon };
