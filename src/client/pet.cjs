"use strict";

const React = require("react");
const { petSheet } = require("./assets.generated.cjs");
const {
  PET_AVATAR_CROP,
  PET_CELL_HEIGHT,
  PET_CELL_WIDTH,
  PET_COLUMNS,
  PET_ROWS,
  trackForStatus,
} = require("./pet-model.cjs");

const h = React.createElement;
const { useEffect, useState } = React;

function prefersReducedMotion() {
  try {
    return typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/**
 * The circular character avatar that floats over the top center of the
 * DSH Xixi Bot conversation, like the Dot in Codex.
 *
 * It is fixed in place: no drag, keyboard movement or stored position. The
 * only interaction is the circle itself, a button that opens or closes the
 * character details. The state animation is a component-local timer that
 * stops with reduced motion and on unmount.
 */
function BotPet(props) {
  const status = typeof props.status === "string" ? props.status : "ready";
  const name = typeof props.name === "string" ? props.name : "";
  const statusLabel = typeof props.statusLabel === "string" ? props.statusLabel : "";
  const activateLabel = typeof props.activateLabel === "string" ? props.activateLabel : "";
  const badgeCount = Number.isInteger(props.badgeCount) && props.badgeCount > 0 ? props.badgeCount : 0;
  const active = props.active === true;
  const track = trackForStatus(status);

  const [reducedMotion, setReducedMotion] = useState(() => prefersReducedMotion());
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", update);
      return () => query.removeEventListener("change", update);
    }
    if (typeof query.addListener === "function") {
      query.addListener(update);
      return () => query.removeListener(update);
    }
    return undefined;
  }, []);

  useEffect(() => {
    setFrame(0);
    if (reducedMotion) return undefined;

    let cancelled = false;
    let timer = null;
    let index = 0;

    function schedule() {
      const duration = track.durations[index] || 0;
      timer = window.setTimeout(() => {
        if (cancelled) return;
        index = (index + 1) % track.frames;
        setFrame(index);
        schedule();
      }, duration);
    }

    schedule();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [status, reducedMotion]);

  // Optional status pill under the name: connecting, failed with a retry, or
  // new task results.
  const pill = props.pill && typeof props.pill === "object"
    ? h(
        "div",
        {
          className: "dpb-pet__pill",
          "data-personal-bot-pill": "",
          "data-state": props.pill.state,
          role: props.pill.state === "error" ? "alert" : "status",
        },
        h("span", { className: "dpb-pet__pill-state" }, props.pill.text),
        h("span", { className: "dpb-pet__pill-name" }, name),
        props.pill.actionLabel
          ? h("span", { className: "dpb-pet__pill-sep", "aria-hidden": true }, "›")
          : null,
        props.pill.actionLabel
          ? h(
              "button",
              {
                type: "button",
                className: "dpb-pet__pill-action",
                "data-personal-bot-pill-action": "",
                onClick: props.pill.onAction,
              },
              props.pill.actionLabel,
            )
          : null,
      )
    : null;

  return h(
    "div",
    {
      className: "dpb-pet",
      "data-personal-bot-pet": "",
      "data-state": status,
      style: {
        "--dpb-pet-columns": String(PET_COLUMNS),
        "--dpb-pet-rows": String(PET_ROWS),
        "--dpb-pet-cell-w": PET_CELL_WIDTH + "px",
        "--dpb-pet-cell-h": PET_CELL_HEIGHT + "px",
        "--dpb-pet-crop": String(PET_AVATAR_CROP.size),
        "--dpb-pet-crop-x": PET_AVATAR_CROP.x + "px",
        "--dpb-pet-crop-y": PET_AVATAR_CROP.y + "px",
        "--dpb-pet-frame": String(frame),
        "--dpb-pet-row": String(track.row),
      },
    },
    h(
      "div",
      {
        className: "dpb-pet__avatar",
        "data-personal-bot-pet-avatar": "",
        "data-state": status,
      },
      h(
        "span",
        {
          className: "dpb-pet__sprite",
          "data-personal-bot-pet-sprite": "",
        },
        h("img", {
          src: petSheet,
          draggable: false,
          alt: "",
          "aria-hidden": true,
        }),
      ),
      h("span", { className: "dpb-pet__ring", "data-personal-bot-pet-ring": "", "aria-hidden": true }),
      h("button", {
        type: "button",
        className: "dpb-pet__handle",
        "data-personal-bot-pet-handle": "",
        "aria-label": activateLabel || name || undefined,
        title: activateLabel || undefined,
        "aria-expanded": typeof props.expanded === "boolean" ? (props.expanded ? "true" : "false") : undefined,
        onClick: typeof props.onActivate === "function" ? props.onActivate : undefined,
      }),
      badgeCount > 0
        ? h("span", { className: "dpb-pet__badge", "data-personal-bot-pet-badge": "", "aria-hidden": true }, String(badgeCount))
        : null,
      badgeCount === 0 && active
        ? h("span", { className: "dpb-pet__dot", "data-personal-bot-pet-dot": "", "aria-hidden": true })
        : null,
    ),
    h(
      "button",
      {
        type: "button",
        className: "dpb-pet__label",
        title: activateLabel || undefined,
        "aria-expanded": typeof props.expanded === "boolean" ? String(props.expanded) : undefined,
        onClick: props.onActivate,
        "data-personal-bot-pet-label": "",
      },
      h(
        "span",
        {
          className: "dpb-pet__name",
          "data-personal-bot-pet-name": "",
        },
        name,
      ),
      h("span", { className: "dpb-pet__chevron", "aria-hidden": true }, "›"),
      statusLabel
        ? h(
            "span",
            {
              className: "dpb-pet__status",
              "data-personal-bot-status": status,
              "aria-live": "polite",
            },
            h("span", { className: "dpb-chat__dot", "data-state": status, "aria-hidden": true }),
            h("span", null, statusLabel),
          )
        : null,
    ),
    pill,
  );
}

module.exports = { BotPet };
