"use strict";

const React = require("react");
const { BotCharacterAvatar, BotCharacterIcon } = require("./avatar.cjs");
const { BotPet } = require("./pet.cjs");
const {
  formatDuration,
  markResultsSeen,
  platformLabel,
  readNotificationsEnabled,
  readSeenResults,
  relativeTimeLabel,
  taskSteps,
  unseenResults,
  writeNotificationsEnabled,
} = require("./detail-model.cjs");

/** How often the open character panel re-reads unfinished tasks. */
const STATUS_POLL_MS = 5000;
/** Consecutive failed reads after which the panel stops polling until a read succeeds. */
const STATUS_POLL_MAX_FAILURES = 3;
const {
  describePanelError,
  derivePanelView,
  isRegisteredBotSession,
} = require("./store.cjs");
const { createSessionAttachment } = require("./session.cjs");
const {
  BOT_CHAT_SLOT,
  BOT_SESSION_WAIT_MS,
  PANEL_ID,
} = require("./constants.cjs");

const { Computer, Viewer } = require("./cloud.cjs").createCloud(React);
const { Memory, Activity } = require("./activity.cjs").createActivity(React);
const { Controls, usePersonal } = require("./personal.cjs").createPersonalControls(React);
const h = React.createElement;
const { useEffect, useId, useRef, useState } = React;

const PANEL_CSS = `
.dpb-panel {
  --dpb-space-1: 4px;
  --dpb-space-2: 8px;
  --dpb-space-3: 12px;
  --dpb-space-4: 16px;
  --dpb-space-5: 20px;
  --dpb-space-6: 24px;
  --dpb-space-8: 32px;
  --dpb-space-10: 40px;
  --dpb-control-height: 40px;
  --dpb-hero-avatar: 120px;
  --dpb-pet-avatar: 72;
  --dpb-pet-lane: 116px;
  --dpb-font-display: 32px;
  --dpb-font-lead: 16px;
  --dpb-font-body: 14px;
  --dpb-font-small: 12px;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-height: 100%;
  overflow: auto;
  display: flex;
  flex-direction: column;
  padding: calc(var(--dpb-space-6) + var(--dsh-frame-top-clearance, 0px)) clamp(var(--dpb-space-5), 5vw, 48px) var(--dpb-space-10);
  padding-inline-start: calc(clamp(var(--dpb-space-5), 5vw, 48px) + var(--dsh-frame-leading-clearance, 0px));
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
  font-size: var(--dpb-font-body);
  line-height: 1.5;
  overflow-wrap: anywhere;
  -webkit-font-smoothing: antialiased;
  overscroll-behavior: contain;
}
.dpb-panel *,
.dpb-panel *::before,
.dpb-panel *::after {
  box-sizing: border-box;
}
.dpb-panel--chat {
  padding: 0;
  overflow: hidden;
}
.dpb-chat {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-height: 0;
}
.dpb-chat__main {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
}
.dpb-chat__body {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
  /* The first message starts below the floating avatar; later ones scroll under it. */
  padding-top: var(--dpb-pet-lane);
}
/* A status pill makes the avatar block taller; reserve its height as well. */
.dpb-chat__body[data-pet-pill="true"] {
  padding-top: calc(var(--dpb-pet-lane) + 36px);
}
.dpb-pet-layer {
  position: absolute;
  inset: 0;
  z-index: 5;
  pointer-events: none;
}
/* The Dot floats over the conversation at the top center, like Codex. It is
   fixed: nothing here positions it by pointer, keyboard or stored state. */
.dpb-pet {
  /* Unitless diameter: the sprite crop scales by it without a second length. */
  --dpb-pet-k: calc(var(--dpb-pet-avatar) / var(--dpb-pet-crop, 128));
  position: absolute;
  top: var(--dpb-space-3);
  left: 50%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--dpb-space-1);
  width: max-content;
  max-width: 100%;
  transform: translateX(-50%);
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
}
.dpb-pet__avatar {
  position: relative;
  flex: 0 0 auto;
  width: calc(var(--dpb-pet-avatar) * 1px);
  aspect-ratio: 1 / 1;
  border-radius: 50%;
  pointer-events: auto;
}
/* The visible circle is drawn by the sprite and the ring, both clipped to a
   circle, so a host stylesheet that rounds the container cannot square it. */
.dpb-pet__sprite {
  position: absolute;
  inset: 0;
  display: block;
  overflow: hidden;
  border-radius: 50%;
  clip-path: circle(50% at 50% 50%);
  background: var(--dsw-alias-bg-layer-2);
}
.dpb-pet__ring {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  clip-path: circle(50% at 50% 50%);
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l2);
  pointer-events: none;
}
.dpb-pet__sprite > img {
  position: absolute;
  max-width: none;
  width: calc(var(--dpb-pet-cell-w, 192px) * var(--dpb-pet-k) * var(--dpb-pet-columns, 8));
  height: calc(var(--dpb-pet-cell-h, 208px) * var(--dpb-pet-k) * var(--dpb-pet-rows, 4));
  left: calc(var(--dpb-pet-crop-x, 32px) * var(--dpb-pet-k) * -1);
  top: calc(var(--dpb-pet-crop-y, 12px) * var(--dpb-pet-k) * -1);
  transform: translate(
    calc(var(--dpb-pet-cell-w, 192px) * var(--dpb-pet-k) * var(--dpb-pet-frame, 0) * -1),
    calc(var(--dpb-pet-cell-h, 208px) * var(--dpb-pet-k) * var(--dpb-pet-row, 0) * -1)
  );
  pointer-events: none;
}
.dpb-pet__handle {
  appearance: none;
  -webkit-appearance: none;
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: transparent;
  touch-action: manipulation;
  cursor: pointer;
}
.dpb-pet__label:focus-visible,
.dpb-pet__handle:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dpb-pet__label {
  appearance: none;
  font-family: inherit;
  cursor: pointer;
  pointer-events: auto;
  margin: 0;
  border: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 20px;
  max-width: 100%;
  padding: 0 var(--dpb-space-2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  font-weight: 500;
  line-height: 1.4;
  text-align: center;
}
.dpb-pet__name {
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
  white-space: nowrap;
}
.dpb-pet__chevron {
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}
.dpb-pet__status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  white-space: nowrap;
}
.dpb-pet__pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: min(280px, 100%);
  min-height: 28px;
  margin-top: 2px;
  padding: 4px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-overlay);
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  line-height: 1.4;
  white-space: nowrap;
  pointer-events: auto;
}
.dpb-pet__pill-state {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dpb-pet__pill-name {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-primary);
  font-weight: 600;
}
.dpb-pet__pill-sep {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
}
.dpb-pet__pill-action {
  appearance: none;
  -webkit-appearance: none;
  flex: 0 0 auto;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--dsw-alias-state-business-primary);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.dpb-pet__pill-action:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dpb-chat__dot {
  width: 6px;
  height: 6px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--dsw-alias-state-idle-primary);
}
.dpb-chat__dot[data-state="ready"] {
  background: var(--dsw-alias-state-success-primary);
}
.dpb-chat__dot[data-state="working"] {
  background: var(--dsw-alias-brand-primary);
}
.dpb-chat__dot[data-state="error"] {
  background: var(--dsw-alias-state-error-primary);
}
/* Unread results and unfinished tasks mark the avatar itself. */
.dpb-pet__badge {
  position: absolute;
  top: -2px;
  inset-inline-end: -2px;
  z-index: 2;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  box-shadow: 0 0 0 1px var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
  text-align: center;
  pointer-events: none;
}
.dpb-pet__dot {
  position: absolute;
  top: 0;
  inset-inline-end: 0;
  z-index: 2;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary);
  box-shadow: 0 0 0 2px var(--dsw-alias-bg-base);
  pointer-events: none;
}
/* The hidden Bot Session is a side-origin Session, which some sidebar plugins
   decorate with side-conversation controls. They do not apply to the Bot
   inside this panel, so they stay out of its composer. */
.dpb-panel [data-better-sidechat-actions] {
  display: none;
}
/* Character panel: the Dot-style detail pane beside the conversation. */
.dpb-chat {
  position: relative;
  flex-direction: row;
}
.dpb-char {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0;
  flex: 0 0 var(--dpb-char-width, 320px);
  width: var(--dpb-char-width, 320px);
  min-width: 0;
  height: 100%;
  padding: 0;
  overflow: hidden;
  border-inline-start: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}
.dpb-char > * { flex-shrink: 0; }
.dpb-char__pages {
  padding-inline: 18px;
  display: flex;
  gap: 20px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.dpb-char__pages button {
  font: inherit;
  font-size: 14px;
  color: var(--dsw-alias-label-secondary);
  background: none;
  padding: 6px 0 10px;
  border: 0;
  border-bottom: 2px solid transparent;
  cursor: pointer;
}
.dpb-char__pages button[aria-pressed=true] {
  border-color: var(--dsw-alias-state-business-primary);
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}
.dpb-char button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dpb-char__page { display: flex; flex: 1 1 auto; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; padding: 14px 18px 28px; flex-direction: column; gap: 18px; min-width: 0; min-height: 0; scrollbar-width: thin; }
.dpb-char__page > * { flex-shrink: 0; }
.dpb-char__page[hidden] { display: none; }
.dpb-char__page > .dpb-char__section + .dpb-char__section { padding-top: 14px; border-top: 1px solid var(--dsw-alias-border-l1); }
.dpb-char__page .dpb-char__result-actions { flex-wrap: wrap; }
.dpb-char__page .dpb-char__result + .dpb-char__result { border-top: 1px solid var(--dsw-alias-border-l1); }
.dpb-char__page .dpb-char__action {
  white-space: normal;
  overflow-wrap: anywhere;
  flex-direction: column;
  min-height: 44px;
  border-radius: 7px;
  padding: 6px 2px;
  font-size: 12px;
}
.dpb-char__page .dpb-char__action svg { color: var(--dsw-alias-state-business-primary); width: 15px; height: 15px; }
.dpb-char__page .dpb-char__action:hover { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 13%, transparent); }
.dpb-char__page .dpb-char__empty { padding: 0; line-height: 1.65; }
.dpb-char__empty p { margin: 0 0 4px; }
.dpb-char__page .dpb-char__section-title { font-size: 13px; font-weight: 550; }
.dpb-char__page .dpb-char__result-text { line-height: 1.6; }
.dpb-char__page .dpb-char__row { flex-wrap: wrap; }
.dpb-char__page .dpb-char__row-text { flex: 1 1 80px; min-width: 70px; }
[data-personal-bot-connectors] .dpb-char__row {
  display: grid; grid-template-columns: 16px minmax(0, 1fr) auto auto;
  gap: 6px 9px; padding: 8px 3px;
}
[data-personal-bot-connectors] .dpb-char__row-text { min-width: 0; }
[data-personal-bot-connectors] .dpb-char__tag { padding: 0; }
.wl-connector-actions { display: flex; gap: 12px; justify-content: end; flex-wrap: wrap; }
.wl-connector-actions:has(button + button) { grid-column: 2 / -1; }
.dpb-char__page .dpb-char__section-head { flex-wrap: wrap; }
.dpb-personal { font-size: 13px; overflow-wrap: anywhere; line-height: 1.5; }
.dpb-personal textarea, .dpb-personal input, .dpb-personal select {
  box-sizing: border-box; min-width: 0; max-width: 100%; padding: 8px 10px;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px; font: inherit;
}
.dpb-personal textarea { resize: vertical; }
.dpb-personal textarea:focus, .dpb-personal input:focus, .dpb-personal select:focus { outline: 2px solid var(--dsw-alias-brand-primary); }
.dpb-personal__primary {
  background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); border-radius: 9px;
  padding: 8px 15px; font: inherit; cursor: pointer; border: none;
}
.dpb-personal button:disabled { opacity: .55; cursor: wait; }
.dpb-personal__item { display: grid; gap: 6px; padding: 10px 0; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.dpb-personal__fields { margin: 4px 0; max-height: 240px; overflow: auto; }
.dpb-personal__fields > div { display: grid; grid-template-columns: minmax(60px, 28%) minmax(0, 1fr); gap: 8px; padding: 3px 0; }
.dpb-personal__fields dt { color: var(--dsw-alias-label-secondary); }
.dpb-personal__fields dd { white-space: pre-wrap; margin: 0; overflow-wrap: anywhere; }
.dpb-personal__item strong { white-space: pre-wrap; }
.dpb-personal > button { align-self: start; }
.wl-group { font-size: 13px; line-height: 1.55; min-width: 0; }
.wl-group :where(button) { font: inherit; cursor: pointer; }
.wl-group :where(button:not(.dpb-personal__primary)) { appearance: none; padding: 0; border: 0; background: none; text-align: start; color: inherit; }
.wl-group svg { flex: none; }
.wl-head, .wl-head h3 button, .wl-row, .wl-row summary, .wl-icon, .wl-add, .wl-status { display: flex; align-items: center; gap: 8px; }
.wl-head h3 { flex: 1; margin: 0; font: inherit; color: var(--dsw-alias-label-secondary); font-weight: 550; }
.wl-head h3 button { width: 100%; min-height: 26px; gap: 6px; }
.wl-head h3 button svg:last-child { opacity: .62; }
.wl-head h3 button[aria-expanded=false] svg:last-child { transform: rotate(-90deg); }
.wl-group small { font-size: 12px; color: var(--dsw-alias-label-secondary); font-weight: 400; font-variant-numeric: tabular-nums; }
.wl-group .wl-add { justify-content: center; width: 26px; height: 26px; border-radius: 6px; color: var(--dsw-alias-label-secondary); }
.wl-group[data-activity=memory] h3 svg:first-child { color: var(--dsw-alias-state-business-primary); }
.wl-group .wl-note, .wl-group .wl-hint { display: grid; gap: 4px; padding-block: 4px; width: 100%; }
.wl-group .wl-note span { white-space: pre-wrap; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 5; overflow: hidden; line-height: 1.65; }
.wl-group .wl-hint { color: var(--dsw-alias-label-secondary); }
.wl-group .wl-link { color: var(--dsw-alias-state-business-primary); font-size: 12px; line-height: 24px; }
.wl-group .wl-danger, .wl-status[data-status=failed], .wl-editor [role=alert] { color: var(--dsw-alias-state-error-primary); }
.wl-editor { display: grid; gap: 7px; padding-top: 6px; }
.wl-editor .dpb-personal__primary { padding: 5px 12px; border-radius: 7px; }
details.wl-row { display: block; }
.wl-row summary, .wl-group button.wl-blank { list-style: none; cursor: pointer; min-height: 35px; padding: 3px 6px; border-radius: 7px; margin-inline: -6px; gap: 10px; }
.wl-group button.wl-blank { width: calc(100% + 12px); color: var(--dsw-alias-label-secondary); }
.wl-blank > svg { margin-inline-start: auto; }
.wl-row summary::-webkit-details-marker { display: none; }
.wl-row summary:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); }
.wl-row summary:hover, .wl-group .wl-add:hover, .wl-group button.wl-blank:hover { background: var(--dsw-alias-bg-layer-2); }
.wl-group .wl-note:hover small, .wl-group .wl-hint:hover, .wl-group h3 button:hover { color: var(--dsw-alias-state-business-primary); }
.wl-label { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wl-label strong { font-weight: 550; }
.wl-group[data-activity=jobs] .wl-label { font: 12px ui-monospace, monospace; }
.wl-icon { justify-content: center; flex: 0 0 24px; height: 24px; border-radius: 6px; color: var(--dsw-alias-label-secondary); background: color-mix(in srgb, currentColor 10%, transparent); }
.wl-icon[data-picture=true], .wl-status[data-status=completed] { color: var(--dsw-alias-state-success-primary); }
.wl-icon[data-tone] {
  border-radius: 50%; flex-basis: 20px; height: 20px; margin-inline: 2px;
  background: linear-gradient(165deg, var(--dsw-alias-state-business-primary), color-mix(in srgb, var(--dsw-alias-state-success-primary) 48%, var(--dsw-alias-bg-layer-1)));
  box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l1);
}
.wl-icon[data-tone="1"] { filter: hue-rotate(125deg); }
.wl-icon[data-tone="2"] { filter: hue-rotate(54deg); }
.wl-icon[data-tone="3"] { filter: hue-rotate(-70deg); }
.wl-icon[data-tone="4"] { filter: hue-rotate(20deg); }
.wl-status { color: var(--dsw-alias-label-secondary); }
.wl-status[data-status=running] { color: var(--dsw-alias-state-business-primary); }
.wl-info { display: grid; gap: 2px; padding: 3px 0 6px 34px; overflow-wrap: anywhere; }
@media (pointer: coarse) {
  .wl-row summary, .wl-group button.wl-blank, .wl-head h3 button, .wl-group .wl-add { min-height: 42px; }
}

/* The drag handle on the pane's inner edge, and the divider it draws. */
.dpb-char__resizer {
  position: absolute;
  top: 0;
  bottom: 0;
  inset-inline-start: 0;
  z-index: 2;
  /* Inside the pane's padding, so the pane's own scrolling never clips it. */
  width: 10px;
  cursor: col-resize;
  touch-action: none;
}
.dpb-char__resizer::after {
  position: absolute;
  top: 50%;
  left: 4px;
  width: 2px;
  height: 32px;
  margin-top: -16px;
  border-radius: 999px;
  background: transparent;
  content: "";
  transition: background-color 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
@media (hover: hover) {
  .dpb-char__resizer:hover::after {
    background: var(--dsw-alias-border-l2);
  }
}
.dpb-char__resizer:focus-visible {
  outline: none;
}
.dpb-char__resizer:focus-visible::after {
  background: var(--dsw-alias-state-business-primary);
}
.dpb-char__close {
  appearance: none;
  -webkit-appearance: none;
  position: absolute;
  top: 21px;
  inset-inline-end: 12px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
@media (hover: hover) {
  .dpb-char__close:hover {
    background: var(--dsw-alias-bg-layer-2);
    color: var(--dsw-alias-label-primary);
  }
}
.dpb-char__close:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
/* The second corner button: the native DeepSeek right sidebar. */
.dpb-char__corner {
  appearance: none;
  -webkit-appearance: none;
  position: absolute;
  top: 21px;
  inset-inline-end: 44px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-md, 12px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
@media (hover: hover) {
  .dpb-char__corner:hover {
    background: var(--dsw-alias-bg-layer-2);
    color: var(--dsw-alias-label-primary);
  }
}
.dpb-char__corner:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dpb-char__identity {
  display: flex;
  align-items: center;
  gap: 11px;
  padding: 15px 74px 10px 18px;
}
.dpb-char__avatar {
  flex: 0 0 auto;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: 0 0 0 1px var(--dsw-alias-border-l2);
}
.dpb-char__identity-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.dpb-char__name {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.3;
}
.dpb-char__role { padding-inline-start: 8px; font-weight: 450; }
.dpb-char__role,
.dpb-char__active {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.4;
}
.dpb-char__section {
  display: flex;
  flex-direction: column;
  gap: var(--dpb-space-2);
}
.dpb-char__section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--dpb-space-2);
}
.dpb-char__section-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--dpb-space-3);
}
.dpb-char__section-title {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  font-weight: 600;
}
.dpb-char__section-note {
  margin: 0;
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font-size: var(--dpb-font-small);
  line-height: 1.4;
}
.dpb-char__summary {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  line-height: 1.4;
}
.dpb-char__note {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  line-height: 1.4;
}
.dpb-char__note--error {
  color: var(--dsw-alias-state-error-primary);
}
/* Shortcuts prefill the composer without sending a message. */
.dpb-char__actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--dpb-space-2);
}
.dpb-char__action {
  appearance: none;
  -webkit-appearance: none;
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--dpb-space-1);
  min-height: 56px;
  margin: 0;
  padding: var(--dpb-space-2);
  border: 0;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: var(--dpb-font-small);
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
@media (hover: hover) {
  .dpb-char__action:hover {
    background: var(--dsw-alias-border-l1);
  }
}
.dpb-char__action svg,
.dpb-char__row-icon svg {
  flex: 0 0 auto;
}
.dpb-char__action:focus-visible,
.dpb-char__row-button:focus-visible,
.dpb-char__refresh:focus-visible,
.dpb-char__result-ask:focus-visible,
.dpb-char__result-copy:focus-visible,
.dpb-char__chip:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dpb-char__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
/* Rows are flat, like the Dot's device list: no cards, a tint on hover. */
.dpb-char__row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 6px 10px;
  border-radius: 10px;
}
@media (hover: hover) {
  .dpb-char__row:hover {
    background: var(--dsw-alias-bg-layer-2);
  }
}
.dpb-char__row-icon {
  display: inline-flex;
  flex: 0 0 auto;
  color: var(--dsw-alias-label-secondary);
}
.dpb-char__row-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1 1 auto;
  min-width: 0;
}
.dpb-char__row-title {
  overflow: hidden;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dpb-char__row-meta {
  overflow: hidden;
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dpb-char__tag {
  flex: 0 0 auto;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
}
.dpb-char__tag[data-tone="on"] {
  color: var(--dsw-alias-state-success-primary);
}
.dpb-char__tag[data-tone="error"] {
  color: var(--dsw-alias-state-error-primary);
}
.dpb-char__tag[data-tone="warn"] {
  color: var(--dsw-alias-state-warn-primary);
}
.dpb-char__row-button,
.dpb-char__refresh,
.dpb-char__result-ask,
.dpb-char__result-copy {
  appearance: none;
  -webkit-appearance: none;
  flex: 0 0 auto;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: none;
  color: var(--dsw-alias-state-business-primary);
  font: inherit;
  font-size: var(--dpb-font-small);
  font-weight: 600;
  cursor: pointer;
}
.dpb-char__row-button--standalone {
  align-self: flex-start;
  text-align: start;
}
.dpb-char__row-button:disabled {
  opacity: 0.5;
  cursor: default;
}
.dpb-char__result {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 10px;
}
@media (hover: hover) {
  .dpb-char__result:hover {
    background: var(--dsw-alias-bg-layer-2);
  }
}
.dpb-char__result-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.dpb-char__state-dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--dsw-alias-state-idle-primary);
}
.dpb-char__state-dot[data-state="completed"] {
  background: var(--dsw-alias-state-success-primary);
}
.dpb-char__state-dot[data-state="failed"] {
  background: var(--dsw-alias-state-error-primary);
}
.dpb-char__state-dot[data-state="unknown"] {
  background: var(--dsw-alias-state-warn-primary);
}
.dpb-char__state-dot[data-state="running"],
.dpb-char__state-dot[data-state="delivered"],
.dpb-char__state-dot[data-state="dispatching"] {
  background: var(--dsw-alias-state-business-primary);
}
.dpb-char__result-title {
  min-width: 0;
  overflow: hidden;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dpb-char__result-instruction {
  margin: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dpb-char__result-text {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.5;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}
.dpb-char__result-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--dpb-space-1) var(--dpb-space-2);
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font-size: 11px;
  line-height: 1.4;
}
.dpb-char__result-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--dpb-space-3);
}
.dpb-char__result-steps {
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  line-height: 1.5;
}
.dpb-char__result-steps > summary {
  cursor: pointer;
  color: var(--dsw-alias-label-secondary);
  font-weight: 600;
}
.dpb-char__result-steps > summary:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
  border-radius: 4px;
}
.dpb-char__steps {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: var(--dpb-space-2) 0 0;
  padding: 0;
  list-style: none;
}
.dpb-char__step {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--dpb-space-2);
}
.dpb-char__step[data-done="false"] {
  opacity: 0.6;
}
.dpb-char__step-time {
  color: var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary));
  font-size: 11px;
}
.dpb-char__step-reason {
  margin: var(--dpb-space-2) 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.dpb-char__pulse {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary);
  animation: dpb-char-pulse 1.6s ease-in-out infinite;
}
@keyframes dpb-char-pulse {
  0%, 100% {
    opacity: 0.35;
  }
  50% {
    opacity: 1;
  }
}
.dpb-char__switch-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 6px 10px;
}
.dpb-char__switch-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 auto;
  min-width: 0;
}
.dpb-char__switch-title {
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
}
.dpb-char__switch {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  flex: 0 0 auto;
  width: 40px;
  height: 24px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: var(--dsw-alias-border-l2);
  cursor: pointer;
  transition: background-color 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.dpb-char__switch::after {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--dsw-alias-bg-base);
  content: "";
  transition: transform 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.dpb-char__switch[aria-checked="true"] {
  background: var(--dsw-alias-state-business-primary);
}
.dpb-char__switch[aria-checked="true"]::after {
  transform: translateX(16px);
}
.dpb-char__switch:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dpb-char__form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-base);
}
.dpb-char__chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.dpb-char__chip {
  appearance: none;
  -webkit-appearance: none;
  height: 28px;
  margin: 0;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: var(--dpb-font-small);
  cursor: pointer;
}
.dpb-char__chip[aria-pressed="true"] {
  background: var(--dsw-alias-bg-layer-2);
  border-color: var(--dsw-alias-state-business-primary);
}
.dpb-char__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.dpb-char__field-label {
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
}
.dpb-char__input {
  height: 34px;
  margin: 0;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
}
.dpb-char__input:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 1px;
}
.dpb-char__check {
  display: flex;
  align-items: center;
  gap: var(--dpb-space-2);
}
.dpb-char__guide {
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  line-height: 1.5;
}
.dpb-char__guide > summary {
  cursor: pointer;
  color: var(--dsw-alias-state-business-primary);
  font-weight: 600;
}
.dpb-char__guide > p {
  margin: var(--dpb-space-1) 0 0;
  overflow-wrap: anywhere;
}
.dpb-char__form-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--dpb-space-3);
}
.dpb-char__empty {
  margin: 0;
  padding: 6px 10px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.5;
}
.dpb-chat__state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
  overflow: auto;
  padding: var(--dpb-space-8) clamp(var(--dpb-space-5), 5vw, 48px);
}
.dpb-chat__state .dpb-status {
  margin: 0;
}
.dpb-chat__state .dpb-alert {
  margin-top: 0;
}
.dpb-chat__state .dpb-cta {
  margin-top: var(--dpb-space-5);
}
.dpb-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
.dpb-panel__inner {
  width: 100%;
  max-width: 560px;
  margin: auto;
  display: flex;
  flex-direction: column;
  align-items: stretch;
}
.dpb-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}
.dpb-hero__avatar {
  width: var(--dpb-hero-avatar);
  height: var(--dpb-hero-avatar);
  margin-bottom: var(--dpb-space-6);
  border-radius: 50%;
  overflow: hidden;
  background: var(--dsw-alias-bg-layer-2);
  box-shadow: 0 0 0 1px var(--dsw-alias-border-l2);
}
.dpb-hero__character {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--dpb-space-2);
  margin: 0 0 var(--dpb-space-2);
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  font-weight: 500;
  line-height: 1.4;
  letter-spacing: 0.01em;
}
.dpb-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: var(--dpb-font-display);
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: -0.02em;
  text-wrap: balance;
}
.dpb-tagline {
  max-width: 44ch;
  margin: var(--dpb-space-3) 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-lead);
  line-height: 1.55;
  text-wrap: pretty;
}
.dpb-button {
  appearance: none;
  -webkit-appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--dpb-space-2);
  min-width: 148px;
  height: var(--dpb-control-height);
  margin: 0;
  padding: 0 var(--dpb-space-5);
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-md, 12px);
  color: var(--dsw-alias-label-primary-foreground);
  background: var(--dsw-alias-button-primary-fill);
  font: inherit;
  font-size: var(--dpb-font-body);
  font-weight: 500;
  line-height: 1.5;
  cursor: pointer;
  transition: background-color 160ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
@media (hover: hover) {
  .dpb-button:hover {
    background: var(--dsw-alias-button-primary-hover);
  }
}
.dpb-button:active {
  background: var(--dsw-alias-button-primary-hover);
}
.dpb-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dpb-button:disabled {
  opacity: 0.5;
  cursor: default;
}
.dpb-cta {
  margin-top: var(--dpb-space-6);
}
.dpb-hint {
  max-width: 42ch;
  margin: var(--dpb-space-3) 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  line-height: 1.5;
  text-wrap: pretty;
}
.dpb-status {
  display: inline-flex;
  align-items: center;
  gap: var(--dpb-space-2);
  margin: var(--dpb-space-4) 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-lead);
  line-height: 1.55;
}
.dpb-spinner {
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
  border: 2px solid var(--dsw-alias-border-l4);
  border-top-color: var(--dsw-alias-label-primary);
  border-radius: 50%;
  animation: dpb-spin 0.9s linear infinite;
}
@keyframes dpb-spin {
  to { transform: rotate(360deg); }
}
.dpb-alert {
  width: 100%;
  max-width: 460px;
  margin: var(--dpb-space-6) auto 0;
  padding: var(--dpb-space-4);
  border: 1px solid var(--dsw-alias-border-l2);
  border-inline-start: 2px solid var(--dsw-alias-state-error-primary);
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-card-fill);
  text-align: start;
  overflow-wrap: anywhere;
}
.dpb-alert__title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: var(--dpb-font-body);
  font-weight: 600;
  line-height: 1.5;
}
.dpb-alert__message {
  margin: var(--dpb-space-2) 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-body);
  line-height: 1.55;
}
.dpb-details {
  width: 100%;
  max-width: 520px;
  margin: var(--dpb-space-8) auto 0;
  padding: 0;
  border-top: 1px solid var(--dsw-alias-border-l2);
  text-align: start;
}
.dpb-detail {
  display: grid;
  grid-template-columns: minmax(48px, max-content) minmax(0, 1fr);
  column-gap: var(--dpb-space-6);
  align-items: start;
  padding: var(--dpb-space-3) 0;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.dpb-detail:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}
.dpb-detail dt {
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-small);
  font-weight: 600;
  line-height: 1.6;
}
.dpb-detail dd {
  min-width: 0;
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: var(--dpb-font-body);
  line-height: 1.55;
}
@media (pointer: coarse) {
  .dpb-panel {
    --dpb-control-height: 44px;
  }
}
@media (max-width: 900px) {
  /* The pane becomes a sheet over the conversation, composer included. */
  .dpb-char {
    position: absolute;
    inset: 0 0 0 auto;
    z-index: 30;
    width: min(var(--dpb-char-width, 320px), 100%);
    box-shadow: -8px 0 24px var(--dsw-alias-shadow, rgba(0, 0, 0, 0.12));
  }
  .dpb-char__resizer {
    display: none;
  }
}
@media (max-width: 720px) {
  .dpb-panel {
    --dpb-hero-avatar: 104px;
  }
}
@media (max-width: 480px) {
  .dpb-panel {
    --dpb-hero-avatar: 96px;
    --dpb-control-height: 44px;
    --dpb-pet-avatar: 56;
    --dpb-pet-lane: 100px;
  }
  .dpb-char {
    width: 100%;
  }
}
@media (max-width: 420px) {
  .dpb-detail {
    grid-template-columns: minmax(0, 1fr);
    row-gap: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .dpb-button {
    transition: none;
  }
  .dpb-char__quick-button,
  .dpb-char__switch,
  .dpb-char__switch::after {
    transition: none;
  }
  .dpb-spinner,
  .dpb-char__pulse {
    animation: none;
  }
}
${require("./theme.cjs")}
`;

function DetailList(props) {
  const { t } = props;
  const rows = [
    ["detail.look.label", "detail.look.body"],
    ["detail.delegate.label", "detail.delegate.body"],
    ["detail.limits.label", "detail.limits.body"],
  ];
  return h(
    "dl",
    { className: "dpb-details" },
    rows.map(([labelKey, bodyKey]) => h(
      "div",
      { className: "dpb-detail", key: labelKey },
      h("dt", null, t(labelKey)),
      h("dd", null, t(bodyKey)),
    )),
  );
}

/**
 * The Bot panel's own identity header. The embedded Conversation content has
 * no main-panel header, so this is the sole chrome above it.
 */
/** Ask for desktop notification permission when the user turns the switch on. */
async function requestDesktopPermission() {
  try {
    const api = window.Notification;
    if (!api) return false;
    if (api.permission === "granted") return true;
    return await api.requestPermission() === "granted";
  } catch {
    return false;
  }
}

/** Best-effort desktop notification for one newly finished task. */
function notifyDesktopResult(t, result) {
  try {
    const api = typeof window === "undefined" ? null : window.Notification;
    if (!api || api.permission !== "granted") return;
    const title = t("detail.notification.title").replace("{state}", resultStateLabel(t, result.state));
    const body = [result.targetTitle || result.targetSessionId]
      .filter((part) => typeof part === "string" && part.length > 0)
      .join(" · ")
      .slice(0, 200);
    new api(title, { body, tag: "personal-bot-" + result.taskId });
  } catch {
    // A failed notification never breaks the panel.
  }
}

// The client plugin outlives the conversation panel. A background tab can
// still receive completions without retaining the Bot Session itself.
function watchResults(store, t) {
  if (typeof window === "undefined" || typeof window.setInterval !== "function") return () => {};
  let previous = null;
  function update() {
    const rows = store.getSnapshot().character?.results;
    if (!rows) return;
    if (previous && readNotificationsEnabled()) {
      for (const row of rows) if (!previous.has(row.taskId)) notifyDesktopResult(t, row);
    }
    previous = new Set(rows.map(row => row.taskId));
  }
  const unsubscribe = store.subscribe(update);
  function refresh() {
    if (readNotificationsEnabled()) void store.loadCharacterStatus();
  }
  refresh();
  const timer = window.setInterval(refresh, 20000);
  window.addEventListener("online", refresh);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("online", refresh);
    unsubscribe();
  };
}

const QUICK_ACTIONS = Object.freeze([
  Object.freeze({ id: "sessions", label: "detail.quick.sessions", prompt: "detail.quick.prompt.sessions" }),
  Object.freeze({ id: "workspaces", label: "detail.quick.workspaces", prompt: "detail.quick.prompt.workspaces" }),
  Object.freeze({ id: "tasks", label: "detail.quick.tasks", prompt: "detail.quick.prompt.tasks" }),
]);

const ACTIVE_STATE_KEYS = Object.freeze({
  queued: "detail.state.queued",
  dispatching: "detail.state.dispatching",
  delivered: "detail.state.delivered",
  running: "detail.state.running",
});

function resultStateLabel(t, state) {
  if (state === "completed") return t("detail.results.completed");
  if (state === "failed") return t("detail.results.failed");
  return t("detail.results.unknown");
}

function activeStateLabel(t, state) {
  return t(Object.hasOwn(ACTIVE_STATE_KEYS, state) ? ACTIVE_STATE_KEYS[state] : "detail.results.unknown");
}

function timeLabel(value) {
  const date = typeof value === "number" ? new Date(value) : (typeof value === "string" ? new Date(value) : null);
  if (!date || Number.isNaN(date.getTime())) return "";
  try {
    return date.toLocaleString(undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

const ICON_PATHS = Object.freeze({
  sessions: "M3 4.5h10v7H7l-3 2.5v-2.5H3z",
  code: "M5.5 5L2.5 8l3 3M10.5 5l3 3-3 3",
  users: "M6 7.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM2.5 13a3.5 3.5 0 0 1 7 0M11 4a2 2 0 0 1 0 4M12 9.5a3.5 3.5 0 0 1 1.5 3.5",
  mail: "M2.5 4h11v8h-11zM2.5 4.5l5.5 4 5.5-4",
  workspaces: "M2.5 5V3.5h4l1.5 1.5h5.5V12.5h-11z",
  tasks: "M3 4.5l1.5 1.5L7 3.5M3 9.5l1.5 1.5L7 8.5M9.5 5h4M9.5 10h4",
  bell: "M8 2.5a3.5 3.5 0 0 0-3.5 3.5v2.5L3 10.5v1h10v-1l-1.5-2V6A3.5 3.5 0 0 0 8 2.5zM6.5 12.5a1.5 1.5 0 0 0 3 0",
  device: "M2.5 3.5h11v7.5h-11zM6 13.5h4M8 11v2.5",
  link: "M6.5 9.5l3-3M5.5 7.5l-1.5 1.5a2.1 2.1 0 0 0 3 3l1.5-1.5M10.5 8.5l1.5-1.5a2.1 2.1 0 0 0-3-3L7.5 5.5",
  sync: "M13 7a5 5 0 1 0-.8 4M13 3v4H9",
  server: "M3 3.5h10v3.5H3zM3 9h10v3.5H3zM5 5.2h.01M5 10.7h.01",
});

function charIcon(name) {
  return h(
    "svg",
    { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true, focusable: false },
    h("path", { d: ICON_PATHS[name], stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round" }),
  );
}

function shortTitle(t, task) {
  if (task.targetTitle) return task.targetTitle;
  const id = task.targetSessionId || "";
  return /^session-[0-9a-f-]{36}$/i.test(id) ? t("plan.session") + " · " + id.slice(8, 14) : id;
}

function BotActiveTask(props) {
  const { t, task, now } = props;
  const created = task.createdAt === null ? null : Date.parse(task.createdAt);
  // A client clock behind the Host must not blank the elapsed time.
  const elapsed = created === null ? "" : formatDuration(t, Math.max(0, now - created));
  return h(
    "li",
    { className: "dpb-char__row", "data-personal-bot-active": task.taskId, "data-state": task.state },
    h("span", { className: "dpb-char__state-dot", "data-state": task.state, title: activeStateLabel(t, task.state), "aria-label": activeStateLabel(t, task.state) }),
    h(
      "span",
      { className: "dpb-char__row-text" },
      h("span", { className: "dpb-char__row-title", title: task.targetTitle || task.targetSessionId }, shortTitle(t, task)),
      task.instruction ? h("span", { className: "dpb-char__row-meta", title: task.instruction }, task.instruction) : null,
    ),
    h("span", { className: "dpb-char__tag" }, elapsed ? t("detail.active.elapsed").replace("{d}", elapsed) : activeStateLabel(t, task.state)),
    props.onOpen && task.targetSessionId ? h("button", { type: "button", className: "dpb-char__row-button", onClick: () => props.onOpen(task.targetSessionId) }, t("panel.open")) : null,
    h("span", { className: "dpb-char__pulse", "aria-hidden": true }),
  );
}

function BotResultCard(props) {
  const { t, result, onQuickAction, onCopy, canCopy } = props;
  // A counter, not a flag: every successful copy restarts the feedback timer.
  const [copySeq, setCopySeq] = useState(0);
  useEffect(() => {
    if (copySeq === 0) return undefined;
    const timer = setTimeout(() => setCopySeq(0), 1500);
    return () => clearTimeout(timer);
  }, [copySeq]);

  const created = result.createdAt === null ? null : Date.parse(result.createdAt);
  const finished = result.terminalAt === null ? null : Date.parse(result.terminalAt);
  const duration = created === null || finished === null ? "" : formatDuration(t, finished - created);
  const copyText = result.resultText || result.failureReason || "";
  const steps = taskSteps(t, result, { terminal: true });
  return h(
    "li",
    {
      className: "dpb-char__result",
      "data-personal-bot-result": result.taskId,
      "data-state": result.state,
    },
    h(
      "div",
      { className: "dpb-char__result-head" },
      h("span", { className: "dpb-char__state-dot", "data-state": result.state, title: resultStateLabel(t, result.state), "aria-label": resultStateLabel(t, result.state) }),
      h("span", { className: "dpb-char__result-title", title: result.targetTitle || result.targetSessionId }, shortTitle(t, result)),
    ),
    result.deliveryFailed ? h("p", { className: "dpb-char__note dpb-char__note--error" }, t("panel.delivery"), " ", h("button", { type: "button", className: "dpb-char__row-button", onClick: () => props.onRetry(result.taskId) }, t("plan.retry"))) : null,
    result.instruction ? h("p", { className: "dpb-char__result-instruction", title: result.instruction }, result.instruction) : null,
    h(
      "p",
      { className: "dpb-char__result-text" },
      result.resultText
        || (result.state === "failed"
          ? t("detail.results.failedText")
          : result.state === "unknown"
            ? t("detail.results.unknownText")
            : result.resultEmpty ? t("detail.results.emptyResult") : ""),
    ),
    h(
      "div",
      { className: "dpb-char__result-foot" },
      h("span", null, [timeLabel(result.terminalAt), duration].filter(Boolean).join(" · ")),
      h(
        "span",
        { className: "dpb-char__result-actions" },
        props.onOpen && result.targetSessionId ? h("button", { type: "button", className: "dpb-char__result-ask", onClick: () => props.onOpen(result.targetSessionId) }, t("panel.open")) : null,
        copyText && canCopy
          ? h(
              "button",
              {
                type: "button",
                className: "dpb-char__result-copy",
                "data-personal-bot-result-copy": "",
                "aria-live": "polite",
                onClick: () => {
                  Promise.resolve(onCopy(copyText)).then((ok) => {
                    if (ok) setCopySeq((value) => value + 1);
                  });
                },
              },
              copySeq > 0 ? t("detail.results.copied") : t("detail.results.copy"),
            )
          : null,
        h(
          "button",
          {
            type: "button",
            className: "dpb-char__result-ask",
            onClick: () => onQuickAction(t("detail.results.askPrompt").replace("{id}", result.taskId)),
          },
          t("detail.results.ask"),
        ),
      ),
    ),
    h(
      "details",
      { className: "dpb-char__result-steps", "data-personal-bot-result-steps": "" },
      h("summary", null, t("detail.results.steps")),
      h(
        "ol",
        { className: "dpb-char__steps" },
        steps.map((step) => h(
          "li",
          { key: step.key, className: "dpb-char__step", "data-done": step.done ? "true" : "false" },
          h("span", { className: "dpb-char__step-label" }, step.label),
          h("span", { className: "dpb-char__step-time" }, step.done ? timeLabel(step.at) : t("detail.step.pending")),
        )),
      ),
      // The Host records why a task ended in its own words; keep that as
      // diagnostic detail instead of the card's headline.
      result.failureReason
        ? h(
            "p",
            { className: "dpb-char__step-reason", "data-personal-bot-result-reason": "" },
            t("detail.results.reason"),
            "：",
            result.failureReason,
          )
        : null,
    ),
  );
}

const CONNECTOR_ICONS = Object.freeze({ github: "code", gitlab: "code", feishu: "sessions", wecom: "users", email: "mail" });

const PANE_WIDTH_KEY = "dsh-xixi-bot:pane-width:v1";
const PANE_WIDTH_DEFAULT = 320;
const PANE_WIDTH_MIN = 260;
const PANE_WIDTH_MAX = 560;

function clampPaneWidth(value) {
  return Math.min(PANE_WIDTH_MAX, Math.max(PANE_WIDTH_MIN, Math.round(value)));
}

function storedPaneWidth() {
  try {
    const stored = typeof window === "undefined" ? null : window.localStorage?.getItem?.(PANE_WIDTH_KEY);
    const value = Number(stored);
    return Number.isFinite(value) && value > 0 ? clampPaneWidth(value) : PANE_WIDTH_DEFAULT;
  } catch {
    return PANE_WIDTH_DEFAULT;
  }
}

function connectorTag(t, connector) {
  if (!connector.configured) return ["connectors.tag.missing", "off"];
  if (connector.status === "ok") return ["connectors.tag.connected", "on"];
  if (connector.status === "error") return ["connectors.tag.failed", "error"];
  return ["connectors.tag.untested", "warn"];
}

/** One connector, as a flat row with its actions. */
function connectorRow(props, children) {
  const { key, icon, title, meta, tag, tone } = props;
  return h(
    "li",
    { key, className: "dpb-char__row" },
    h("span", { className: "dpb-char__row-icon" }, charIcon(icon)),
    h(
      "span",
      { className: "dpb-char__row-text" },
      h("span", { className: "dpb-char__row-title", title }, title),
      meta ? h("span", { className: "dpb-char__row-meta", title: meta }, meta) : null,
    ),
    h("span", { className: tone === "off" ? "dpb-sr-only" : "dpb-char__tag", "data-tone": tone }, tag),
    h("span", { className: "wl-connector-actions" }, children),
  );
}

/** The configuration form of one connector; the section owns the values. */
function connectorForm(t, form, change) {
  const { connector } = form;
  return h(
    "div",
    { className: "dpb-char__form", "data-personal-bot-connector-form": connector.id },
    h("strong", null, connector.name),
    h("p", { className: "dpb-char__note" }, t("connectors.note")),
    connector.fields.map((field) => (field.boolean
      ? h(
          "label",
          { key: field.key, className: "dpb-char__check" },
          h("input", {
            type: "checkbox",
            "data-personal-bot-field": field.key,
            checked: form.values[field.key] === true,
            onChange: (event) => change({ ...form, values: { ...form.values, [field.key]: event.target.checked } }),
          }),
          h("span", { className: "dpb-char__field-label" }, field.label),
        )
      : h(
          "label",
          { key: field.key, className: "dpb-char__field" },
          h(
            "span",
            { className: "dpb-char__field-label" },
            field.label,
            field.required ? " *" : "",
            field.secret ? ` · ${t("connectors.form.secretHint")}` : "",
          ),
          h("input", {
            className: "dpb-char__input",
            type: field.secret ? "password" : "text",
            placeholder: field.placeholder,
            "data-personal-bot-field": field.key,
            value: typeof form.values[field.key] === "string" ? form.values[field.key] : "",
            onChange: (event) => change({ ...form, values: { ...form.values, [field.key]: event.target.value } }),
          }),
        ))),
    connector.guide
      ? h(
          "details",
          { className: "dpb-char__guide", "data-personal-bot-connector-guide": connector.id },
          h("summary", null, t("connectors.form.guide")),
          h("p", null, connector.guide),
        )
      : null,
    form.error
      ? h("p", { className: "dpb-char__note dpb-char__note--error", role: "alert", "data-personal-bot-form-error": "" }, form.error)
      : null,
    h(
      "div",
      { className: "dpb-char__form-actions" },
      h("button", { type: "button", className: "dpb-char__row-button", onClick: () => change(null) }, t("connectors.form.cancel")),
      h(
        "button",
        {
          type: "button",
          className: "dpb-char__row-button",
          "data-personal-bot-form-save": "",
          disabled: form.busy === true,
          onClick: () => change({ ...form, submit: true }),
        },
        t("connectors.form.save"),
      ),
    ),
  );
}

/** The platform's own connectors: configure, test, and remove each one. */
function BotConnectorsSection(props) {
  const { t, connectors, personal } = props;
  const faceRef = useRef(connectors);
  faceRef.current = connectors;
  const controllerRef = useRef(null);
  const [snapshot, setSnapshot] = useState(null);
  const [form, setForm] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(null);
  useEffect(() => {
    const face = faceRef.current;
    if (!face || typeof face.open !== "function") return undefined;
    const opened = face.open();
    controllerRef.current = opened;
    setSnapshot(opened.getSnapshot());
    const unsubscribe = opened.subscribe(() => setSnapshot(opened.getSnapshot()));
    return () => {
      unsubscribe();
      controllerRef.current = null;
      if (typeof face.close === "function") face.close();
    };
  }, []);

  if (!connectors) return null;
  const controller = controllerRef.current;
  const state = snapshot;
  const failure = key => h("div", { role: "alert", className: "dpb-char__section-head", key },
    h("p", { className: "dpb-char__note", "data-personal-bot-connectors": "error" }, t(key)),
    controller?.reload ? h("button", { type: "button", className: "dpb-char__row-button", onClick: () => controller.reload() }, t("plan.refresh")) : null);
  let body;
  if (!state || state.phase === "idle" || state.phase === "loading") {
    body = h("p", { className: "dpb-char__empty", "data-personal-bot-connectors": "loading" }, t("connectors.loading"));
  } else if (state.phase === "error") {
    body = failure("connectors.error.load");
  } else {
    const rows = state.connectors.map((connector) => {
      const [tagKey, tone] = connectorTag(t, connector);
      const buttons = [
        h(
          "button",
          {
            key: "configure",
            type: "button",
            className: "dpb-char__row-button",
            "data-personal-bot-connector-configure": connector.id,
            "aria-label": t("connectors.configure") + " " + connector.name,
            disabled: Boolean(state.busy),
            onClick: () => {
              setConfirmRemove(null);
              setForm({ connector, values: { ...connector.values }, error: null });
            },
          },
          t("connectors.configure"),
        ),
      ];
      if (connector.configured) {
        buttons.push(h(
          "button",
          {
            key: "test",
            type: "button",
            className: "dpb-char__row-button",
            "data-personal-bot-connector-test": connector.id,
            disabled: Boolean(state.busy),
            onClick: () => { void controller.test(connector.id); },
          },
          t("connectors.test"),
        ));
        buttons.push(h(
          "button",
          {
            key: "remove",
            type: "button",
            className: "dpb-char__row-button",
            "data-personal-bot-connector-remove": connector.id,
            disabled: Boolean(state.busy),
            onClick: () => {
              if (confirmRemove !== connector.id) {
                setConfirmRemove(connector.id);
                return;
              }
              setConfirmRemove(null);
              void controller.remove(connector.id);
            },
          },
          confirmRemove === connector.id ? t("connectors.removeConfirm") : t("connectors.remove"),
        ));
      }
      return connectorRow({
        key: connector.id,
        icon: CONNECTOR_ICONS[connector.id] || "link",
        title: connector.name,
        meta: connector.message || connector.description,
        tag: t(tagKey),
        tone,
      }, buttons);
    });
    body = [
      state.error && !form ? failure("connectors.error.change") : null,
      h("ul", { key: "list", className: "dpb-char__list", "data-personal-bot-connectors": "list" }, rows),
      form
        ? connectorForm(t, { ...form, busy: Boolean(state.busy) }, (next) => {
            if (!next) {
              setForm(null);
              return;
            }
            if (next.submit) {
              const config = {};
              for (const field of next.connector.fields) {
                const value = next.values[field.key];
                if (field.boolean) config[field.key] = value === true;
                else if (typeof value === "string" && value.trim()) config[field.key] = value.trim();
              }
              setForm({ ...next, submit: false, error: null });
              void Promise.resolve(controller.save(next.connector.id, config)).then((result) => {
                if (result.ok && result.connector?.status === "error") {
                  setForm(current => current?.connector.id === next.connector.id ? { ...current, error: result.connector.message || t("connectors.tag.failed") } : current);
                  return;
                }
                if (result.ok) {
                  setForm(current => current?.connector.id === next.connector.id ? null : current);
                  return;
                }
                setForm((current) => (current && current.connector.id === next.connector.id ? { ...current, error: result.message } : current));
              });
              return;
            }
            setForm(next);
          })
        : null,
    ];
  }
  return h(
    "section",
    { className: "dpb-char__section", "data-personal-bot-connectors-section": "" },
    h("h3", { className: "dpb-char__section-title" }, t("connectors.title")),
    personal?.data && (personal.data.shared || state?.connectors?.some(item => item.configured))
      ? h("div", { className: "dpb-char__switch-row" },
          h("span", { className: "dpb-char__switch-text" },
            h("span", { className: "dpb-char__switch-title" }, t("plan.share")),
            personal.data.shared ? h("span", { className: "dpb-char__note" }, t("plan.shared")) : null),
          h("button", {
            type: "button", role: "switch", className: "dpb-char__switch",
            "aria-label": t("plan.share"), "aria-checked": String(personal.data.shared),
            disabled: personal.busy,
            onClick: () => personal.request({ action: "shared", value: !personal.data.shared }),
          }))
      : null,
    body,
  );
}

/**
 * The Dot-style character pane beside the conversation: who the Bot is, when
 * it was last active, quick prompts, the tasks it is running, the results it
 * received, its connectors, the desktop notification switch, and where it runs.
 */
function BotCharacterPane(props) {
  const {
    t,
    host,
    counts,
    active,
    results,
    phase,
    lastActiveAt,
    now,
    cwd,
    notifications,
    onToggleNotifications,
    onQuickAction,
    onRefresh,
    onClose,
    onOpenRightbar,
    onCopy,
    canCopy,
    connectors,
  } = props;
  // The pane's width is the user's: dragged, nudged by keyboard, remembered.
  const [width, setWidth] = useState(storedPaneWidth);
  useEffect(() => {
    try {
      window.localStorage?.setItem?.(PANE_WIDTH_KEY, String(width));
    } catch {
      // Storage may be unavailable; the width then lasts for this panel only.
    }
  }, [width]);
  const dragRef = useRef(null);
  const widthRef = useRef(width);
  widthRef.current = width;
  useEffect(() => () => {
    if (typeof window === "undefined" || !dragRef.current) return;
    for (const type of ["pointermove", "pointerup", "pointercancel"]) window.removeEventListener(type, dragRef.current);
  }, []);
  function startDrag(event) {
    if (event.button !== undefined && event.button !== 0) return;
    event.preventDefault?.();
    if (typeof window === "undefined") return;
    const startX = event.clientX;
    const startWidth = widthRef.current;
    const handlers = (moveEvent) => {
      if (moveEvent.type === "pointermove") {
        setWidth(clampPaneWidth(startWidth + startX - moveEvent.clientX));
        return;
      }
      for (const type of ["pointermove", "pointerup", "pointercancel"]) window.removeEventListener(type, handlers);
      dragRef.current = null;
    };
    dragRef.current = handlers;
    for (const type of ["pointermove", "pointerup", "pointercancel"]) window.addEventListener(type, handlers);
  }
  function nudge(event) {
    const step = event.shiftKey ? 48 : 16;
    if (event.key === "ArrowLeft") setWidth((value) => clampPaneWidth(value + step));
    else if (event.key === "ArrowRight") setWidth((value) => clampPaneWidth(value - step));
    else if (event.key === "Home") setWidth(PANE_WIDTH_DEFAULT);
    else return;
    event.preventDefault?.();
  }
  const [page, setPage] = useState(props.pageRequest?.page || "activity");
  useEffect(() => { props.onActivity?.(page === "activity"); }, [page]);
  const personal = props.personal || { data: null };
  useEffect(() => {
    if (props.pageRequest) setPage(props.pageRequest.page);
  }, [props.pageRequest]);
  const controls = id => h(Controls, { state: personal, page: id, t });
  const [attention, setAttention] = useState(false);
  const needsReview = results.filter(row => row.state !== "completed" || row.deliveryFailed);
  const filtered = attention && needsReview.length ? needsReview : results;
  let resultsBody;
  if (results.length === 0) {
    resultsBody = h(
      "div",
      { className: "dpb-char__empty", "data-personal-bot-results-empty": "" },
      h(
        "p",
        null,
        phase === "loading" ? t("detail.results.loading") : phase === "error" ? t("detail.results.error") : t("detail.results.empty"),
      ),
      phase === "ready"
        ? h(
            "button",
            {
              type: "button",
              className: "dpb-char__row-button",
              "data-personal-bot-empty-cta": "",
              onClick: () => onQuickAction(t("detail.empty.prompt")),
            },
            t("detail.empty.cta"),
          )
        : null,
    );
  } else {
    resultsBody = h(
      "ul",
      { className: "dpb-char__list" },
      filtered.map((result) => h(BotResultCard, { onRetry: async id => { if (await personal.request({ action: "retryNotice", id })) onRefresh(); }, onOpen: props.onOpen, key: result.taskId, t, result, onQuickAction, onCopy, canCopy })),
    );
  }
  const deviceMeta = [platformLabel(host && host.platform), t("detail.runtime.connected")].filter(Boolean).join(" · ");
  // The buckets add up to the total, so an unconfirmed result is named too.
  const summaryParts = counts.total > 0
    ? [
        [counts.total, "detail.tasks.summary.total"],
        [counts.active, "detail.tasks.summary.active"],
        [counts.completed, "detail.tasks.summary.completed"],
        [counts.failed, "detail.tasks.summary.failed"],
        ...(counts.unknown > 0 ? [[counts.unknown, "detail.tasks.summary.unknown"]] : []),
      ].map(([value, key]) => t(key).replace("{n}", String(value)))
    : [];
  const summary = summaryParts.join(" · ");
  const hiddenActive = Math.max(0, counts.active - active.length);
  const finishedTotal = counts.total - counts.active;
  const hiddenResults = Math.max(0, finishedTotal - results.length);
  return h(
    "aside",
    {
      className: "dpb-char",
      "data-personal-bot-detail": "",
      "aria-label": t("detail.title"),
      style: { "--dpb-char-width": `${width}px` },
    },
    h("div", {
      className: "dpb-char__resizer",
      "data-personal-bot-resizer": "",
      role: "separator",
      tabIndex: 0,
      "aria-orientation": "vertical",
      "aria-label": t("detail.resize"),
      "aria-valuemin": PANE_WIDTH_MIN,
      "aria-valuemax": PANE_WIDTH_MAX,
      "aria-valuenow": width,
      onPointerDown: startDrag,
      onKeyDown: nudge,
    }),
    typeof onOpenRightbar === "function"
      ? h(
          "button",
          {
            type: "button",
            className: "dpb-char__corner",
            "data-personal-bot-open-rightbar": "",
            "aria-label": t("detail.rightbar"),
            title: t("detail.rightbar"),
            onClick: onOpenRightbar,
          },
          h(
            "svg",
            { width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true, focusable: false },
            h("path", { d: "M2.5 3h11v10h-11zM10 3v10", stroke: "currentColor", strokeWidth: 1.4, strokeLinejoin: "round" }),
          ),
        )
      : null,
    h(
      "button",
      {
        type: "button",
        className: "dpb-char__close",
        "data-personal-bot-detail-close": "",
        "aria-label": t("detail.close"),
        title: t("detail.close"),
        onClick: onClose,
      },
      h(
        "svg",
        { width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true, focusable: false },
        h("path", { d: "M4 4l8 8M12 4l-8 8", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" }),
      ),
    ),
    h(
      "div",
      { className: "dpb-char__identity" },
      h("svg", { className: "xx-tide", viewBox: "0 0 340 86", preserveAspectRatio: "none", "aria-hidden": true },
        h("path", { fill: "currentColor", opacity: 0.06, d: "M0 64Q62 92 128 64T252 45T340 40V86H0Z" }),
        h("path", { fill: "currentColor", opacity: 0.07, d: "M0 82Q63 53 126 73T276 63T340 52V86H0Z" }),
        h("path", { fill: "none", stroke: "currentColor", opacity: 0.18, d: "M0 79Q54 57 120 72T270 58T340 48" })) ,
      h("div", { className: "dpb-char__avatar" }, h(BotCharacterAvatar, { decorative: true })),
      h(
        "div",
        { className: "dpb-char__identity-text" },
        h("p", { className: "dpb-char__name" }, t("character.name"), h("span", { className: "dpb-char__role" }, "DSH")),
        h(
          "p",
          { className: "dpb-char__active", "data-personal-bot-detail-active": "" },
          t("detail.active"),
          "：",
          relativeTimeLabel(t, lastActiveAt, now),
        ),
      ),
    ),
    h("nav", { className: "dpb-char__pages", "aria-label": t("detail.title") },
      ["activity", "plans", "settings"].map(id => h("button", {
        key: id, type: "button", "aria-pressed": page === id, onClick: () => setPage(id),
      }, t("panel." + id), id === "activity" && personal.data?.requests?.length ? " · " + personal.data.requests.length : null)),
    ),
    h("div", { className: "dpb-char__page", hidden: page !== "activity" },
    controls("activity"),
    h(Memory, { t, state: personal }),
    h(Computer, { t, state: personal, compact: true }),
    active.length > 0
      ? h(
          "section",
          { className: "dpb-char__section", "data-personal-bot-active-section": "" },
          h("h3", { className: "dpb-char__section-title" }, t("detail.tasks.title")),
          h(
            "ul",
            { className: "dpb-char__list" },
            active.map((task) => h(BotActiveTask, { onOpen: props.onOpen, key: task.taskId, t, task, now })),
          ),
          hiddenActive > 0
            ? h("p", { className: "dpb-char__note", "data-personal-bot-active-more": "" }, t("detail.tasks.more").replace("{n}", String(hiddenActive)))
            : null,
        )
      : null,
    h(Activity, { t, state: personal, onCopy, canCopy, onOpen: props.onOpen, onQuickAction }),
    h(
      "section",
      { className: "dpb-char__section" },
      h(
        "div",
        { className: "dpb-char__section-head" },
        h("h3", { className: "dpb-char__section-title" }, t("detail.results.title")),
        h(
          "span",
          { className: "dpb-char__section-actions" },
          phase === "error"
            ? h("span", { className: "dpb-char__note dpb-char__note--error", role: "status", "data-personal-bot-results-error": "" }, t("detail.results.error"))
            : null,
          h(
            "button",
            {
              type: "button",
              className: "dpb-char__refresh",
              title: t("detail.results.refresh"), "aria-label": t("detail.results.refresh"),
              "data-personal-bot-results-refresh": "",
              onClick: onRefresh,
            },
            charIcon("sync"),
          ),
        ),
      ),
      results.length ? h("div", { className: "dpb-char__section-head" },
        h("button", { type: "button", className: "dpb-char__row-button", onClick: () => onQuickAction(t("panel.review")) }, t("panel.check")),
        needsReview.length ? h("button", { type: "button", className: "dpb-char__row-button", "aria-pressed": attention,
          onClick: () => setAttention(!attention) }, attention ? t("panel.all") : t("panel.attention") + " (" + needsReview.length + ")") : null,
      ) : null,
      summary ? h("p", { className: "dpb-char__summary", "data-personal-bot-summary": "" }, summary) : null,
      hiddenResults > 0
        ? h("p", { className: "dpb-char__note", "data-personal-bot-results-more": "" }, t("detail.results.more").replace("{n}", String(hiddenResults)))
        : null,
      resultsBody,
    ),
    h(
      "section",
      { className: "dpb-char__section" },
      h("h3", { className: "dpb-char__section-title" }, t("detail.quick.title")),
      h(
        "div",
        { className: "dpb-char__actions" },
        QUICK_ACTIONS.map((action) => h(
          "button",
          {
            key: action.id,
            type: "button",
            className: "dpb-char__action",
            "data-personal-bot-quick": action.id,
            title: t(action.prompt),
            onClick: () => onQuickAction(t(action.prompt), { replace: true }),
          },
          charIcon(action.id),
          h("span", null, t(action.label)),
        )),
      ),
    ),
    ),
    h("div", { className: "dpb-char__page", hidden: page !== "plans" }, controls("plans")),
    h("div", { className: "dpb-char__page", hidden: page !== "settings" },
    h(Computer, { t, state: personal }),
    controls("settings"),
    h(BotConnectorsSection, { t, connectors, personal }),
    h(
      "section",
      { className: "dpb-char__section" },
      h("h3", { className: "dpb-char__section-title" }, t("detail.notifications.title")),
      props.denied ? h("p", { role: "alert", className: "dpb-char__note" }, t("panel.off")) : null,
      h(
        "div",
        { className: "dpb-char__switch-row" },
        h("span", { className: "dpb-char__row-icon" }, charIcon("bell")),
        h(
          "span",
          { className: "dpb-char__switch-text" },
          h("span", { className: "dpb-char__switch-title" }, t("detail.notifications.body")),
        ),
        h("button", {
          type: "button",
          role: "switch",
          className: "dpb-char__switch",
          "data-personal-bot-notifications": "",
          "aria-checked": notifications ? "true" : "false",
          "aria-label": t("detail.notifications.body"),
          onClick: onToggleNotifications,
        }),
      ),
    ),
    h(
      "section",
      { className: "dpb-char__section" },
      h("h3", { className: "dpb-char__section-title" }, t("detail.runtime.title")),
      h(
        "div",
        { className: "dpb-char__row", "data-personal-bot-runtime": "" },
        h("span", { className: "dpb-char__row-icon" }, charIcon("device")),
        h(
          "span",
          { className: "dpb-char__row-text" },
          h("span", { className: "dpb-char__row-title" }, (host && host.hostname) || t("detail.runtime.thisDevice")),
          h("span", { className: "dpb-char__row-meta" }, deviceMeta),
        ),
      ),
      cwd ? h("p", { className: "dpb-char__note" }, t("detail.runtime.directory"), "：", cwd) : null,
      personal.data?.tools?.desktop || personal.data?.takeover
        ? h("div", { className: "dpb-char__switch-row" },
            h("span", { className: "dpb-char__switch-text" },
              h("span", { className: "dpb-char__switch-title" }, t("plan.pauseDesktop"))),
            h("button", {
              type: "button", role: "switch", className: "dpb-char__switch",
              "aria-label": t("plan.pauseDesktop"), "aria-checked": String(personal.data.takeover),
              disabled: personal.busy,
              onClick: () => personal.request({ action: "takeover", value: !personal.data.takeover }),
            }))
        : null,
    ),
    ),
  );
}

/**
 * Build the three slot components against one shared state store. The store
 * lives for the plugin application, not for any component or Session.
 */
function createComponents(store) {
  function BotSidebarIcon(props) {
    return h(BotCharacterIcon, {
      size: typeof props.size === "number" ? props.size : 20,
      active: Boolean(props.active),
      decorative: true,
    });
  }

  function BotHeaderAvatar(props) {
    const { sessionId, useBot, t } = props;
    const snapshot = useBot((value) => value);

    useEffect(() => {
      void store.loadOnce();
    }, []);

    if (!isRegisteredBotSession(snapshot, sessionId)) return null;
    const label = t("avatar.label");
    return h(
      "span",
      {
        className: "dpb-header-avatar",
        role: "img",
        "aria-label": label,
        title: label,
        "data-personal-bot-avatar": "",
        style: {
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: "20px",
          height: "20px",
          flex: "0 0 auto",
          verticalAlign: "middle",
        },
      },
      h(BotCharacterIcon, { size: 18, decorative: true }),
    );
  }

  function BotPanel(props) {
    const { t, usePanelInfo, useBot, sessions, renderSlot, SessionProvider, promptBot, connectors, openNative } = props;
    const titleId = useId();
    const hintId = useId();
    const snapshot = useBot((value) => value);
    const active = usePanelInfo((info) => info.activePanelId === PANEL_ID);
    const [checked, setChecked] = useState(false);
    const [detailOpen, setDetails] = useState(false);
    const [cloudOpen, setCloudOpen] = useState(false);
    const [pageRequest, setPageRequest] = useState(null);
    function setDetailOpen(value, page = "activity") {
      setCloudOpen(false);
      setReadingActivity(page === "activity");
      setPageRequest({ page });
      setDetails(value);
    }
    const [readingActivity, setReadingActivity] = useState(true);
    const [seenResults, setSeenResults] = useState(() => readSeenResults());
    const [denied, setDenied] = useState(false);
    const [notifications, setNotifications] = useState(() => readNotificationsEnabled());
    const [now, setNow] = useState(() => Date.now());
    const [sessionInfo, setSessionInfo] = useState(null);

    const [attach, setAttach] = useState({
      phase: "idle",
      sessionId: null,
      reference: null,
      snapshot: null,
      error: null,
    });
    const [attachAttempt, setAttachAttempt] = useState(0);
    const checkSeqRef = useRef(0);
    const activeRef = useRef(false);
    const activationRef = useRef(0);
    const busyRef = useRef(false);
    const retryRef = useRef(null);

    function isCurrentActivation(token) {
      return activeRef.current && activationRef.current === token;
    }

    function requestStateCheck() {
      setChecked(false);
      const seq = ++checkSeqRef.current;
      const token = activationRef.current;
      void store.refresh().then(() => {
        if (seq !== checkSeqRef.current || !isCurrentActivation(token)) return;
        setChecked(true);
      });
    }

    function startConversation() {
      if (busyRef.current || snapshot.ensuring) return;
      if (!activeRef.current) return;
      busyRef.current = true;
      void store.ensure().then(() => {
        busyRef.current = false;
      });
    }

    useEffect(() => {
      if (!active) {
        activeRef.current = false;
        activationRef.current += 1;
        checkSeqRef.current += 1;
        busyRef.current = false;
        setChecked(false);
        return undefined;
      }
      activationRef.current += 1;
      activeRef.current = true;
      requestStateCheck();
      return () => {
        activationRef.current += 1;
        activeRef.current = false;
        checkSeqRef.current += 1;
        busyRef.current = false;
      };
    }, [active]);

    const storeReady = snapshot.phase === "ready"
      && snapshot.state === "ready"
      && snapshot.bot
      && snapshot.bot.sessionId
      && !snapshot.ensureError
      && !snapshot.ensuring;
    const attachSessionId = active && checked && storeReady ? snapshot.bot.sessionId : null;
    const attachForSession = attach && attach.sessionId === attachSessionId ? attach : null;

    useEffect(() => {
      if (!active || !attachSessionId) return undefined;
      const controller = createSessionAttachment({
        sessions,
        sessionId: attachSessionId,
        waitMs: BOT_SESSION_WAIT_MS,
        onState: (next) => setAttach(next),
      });
      return () => {
        controller.dispose();
      };
    }, [active, attachSessionId, attachAttempt]);

    useEffect(() => {
      if (attachSessionId) return;
      setAttach((current) => (
        current.phase === "idle" && current.sessionId === null
          ? current
          : { phase: "idle", sessionId: null, reference: null, snapshot: null, error: null }
      ));
    }, [attachSessionId]);

    function retryAttach() {
      const token = activationRef.current;
      // The Bot may have moved to a hidden Session since this panel attached;
      // re-read the registration before retrying the same id.
      void store.recheck().then(() => {
        if (!isCurrentActivation(token)) return;
        setAttachAttempt((value) => value + 1);
      });
    }

    const storeView = derivePanelView(snapshot, { checked });
    let view = storeView;
    let chatReference = null;
    if (storeView.view === "opening" && storeView.source === "open") {
      if (attachForSession && attachForSession.phase === "error") {
        view = {
          view: "error",
          source: "attach",
          error: attachForSession.error || { code: "session-open-failed" },
        };
      } else if (attachForSession && attachForSession.phase === "chat" && attachForSession.reference) {
        view = { view: "chat", source: "attach", error: null };
        chatReference = attachForSession.reference;
      } else {
        view = { view: "loading", source: "attach", error: null };
      }
    }
    const errorInfo = view.view === "error" ? describePanelError(view, t) : null;

    useEffect(() => {
      if (view.view === "error" && retryRef.current) retryRef.current.focus();
    }, [view.view, view.source]);

    const hasKnownBot = Boolean(snapshot.bot && snapshot.bot.sessionId);
    const chatMode = hasKnownBot && (
      view.view === "chat"
      || view.view === "loading"
      || view.view === "opening"
      || (view.view === "error" && view.source === "attach")
    );
    const personal = usePersonal(active && chatMode);
    personal.openCloud = () => { setDetails(false); setCloudOpen(true); };
    const draftId = personal.data?.cloudSetup?.draft?.id;
    const shownDraft = useRef(null);
    useEffect(() => {
      // A fresh proposal from chat should lead to its private form exactly
      // once. Keep an open desktop uninterrupted until the user closes it.
      if (!active || cloudOpen || !draftId || shownDraft.current === draftId) return;
      shownDraft.current = draftId;
      setDetailOpen(true, "settings");
    }, [active, cloudOpen, draftId]);
    const sessionRunning = Boolean(attachForSession && attachForSession.snapshot && attachForSession.snapshot.running);

    // The Host moves a listed Bot Session to a hidden one as soon as it goes
    // idle, which can happen while this panel is open. Re-read the registration
    // when the embedded Session stops running or reports an attach failure; a
    // changed Bot Session id re-attaches the panel without user action.
    const wasRunningRef = useRef(false);
    useEffect(() => {
      const wasRunning = wasRunningRef.current;
      wasRunningRef.current = sessionRunning;
      if (wasRunning && !sessionRunning && activeRef.current) void store.recheck();
    }, [sessionRunning]);
    const attachPhase = attachForSession ? attachForSession.phase : null;
    useEffect(() => {
      if (attachPhase === "error" && activeRef.current) void store.recheck();
    }, [attachPhase]);

    // Character panel data: read when the pane opens and whenever the Bot
    // finishes a turn, because that is when new task results arrive.
    const character = snapshot.character || null;
    const results = character ? character.results : [];
    const activeTasks = character ? character.active : [];
    const counts = character ? character.counts : { total: 0, active: 0, completed: 0, failed: 0 };
    const unseen = unseenResults(results, seenResults);
    // Unfinished tasks move without the Bot taking a turn, so the open pane
    // keeps re-reading them. It stops when none are left, and stalls after
    // three failed reads until a manual refresh or the Bot's next idle
    // moment succeeds. The timer is chained to each answer, so a count change
    // does not restart the interval.
    const hasActiveTasks = activeTasks.length > 0;
    const characterStalled = (snapshot.characterFailures || 0) >= STATUS_POLL_MAX_FAILURES;
    useEffect(() => {
      if (!detailOpen || !hasActiveTasks || characterStalled) return undefined;
      let cancelled = false;
      let timer = null;
      const schedule = () => {
        timer = setTimeout(() => {
          if (cancelled) return;
          setNow(Date.now());
          void store.loadCharacterStatus().then(() => {
            if (!cancelled) schedule();
          });
        }, STATUS_POLL_MS);
      };
      schedule();
      return () => {
        cancelled = true;
        if (timer !== null) clearTimeout(timer);
      };
    }, [detailOpen, hasActiveTasks, characterStalled]);
    useEffect(() => {
      if (!detailOpen) return;
      setNow(Date.now());
      void store.loadCharacterStatus();
    }, [detailOpen]);
    useEffect(() => {
      // The Bot is idle (first render, or it just finished a turn): a
      // notification may have delivered a result.
      if (sessionRunning || !activeRef.current) return;
      void store.loadCharacterStatus();
    }, [sessionRunning]);
    useEffect(() => {
      if (!detailOpen || !readingActivity || results.length === 0) return;
      setSeenResults(markResultsSeen(results));
    }, [detailOpen, readingActivity, character]);
    useEffect(() => {
      const list = sessions && sessions.list;
      if (!list || typeof list.subscribe !== "function") return undefined;
      const read = () => {
        const row = list.getSnapshot ? list.getSnapshot()?.byId?.[attachSessionId] : null;
        setSessionInfo(row ? { updatedAt: row.updatedAt, cwd: row.cwd } : null);
      };
      read();
      return list.subscribe(read);
    }, [sessions, attachSessionId]);
    function toggleNotifications() {
      const next = !notifications;
      setNotifications(next);
      writeNotificationsEnabled(next);
      setDenied(false);
      if (next && typeof window !== "undefined") {
        void requestDesktopPermission().then(granted => {
          if (granted) return;
          writeNotificationsEnabled(false);
          setNotifications(false);
          setDenied(true);
        });
      }
    }

    function quickAction(prompt, { replace = false } = {}) {
      if (typeof promptBot !== "function" || !attachSessionId) return;
      const inserted = promptBot(attachSessionId, prompt, replace ? undefined : t("detail.quick.draftKept"));
      if (inserted && typeof window !== "undefined" && window.innerWidth <= 900) setDetailOpen(false);
    }

    const clipboard = typeof navigator === "undefined" ? null : navigator.clipboard;
    const canCopy = Boolean(clipboard && typeof clipboard.writeText === "function");

    async function copyText(text) {
      try {
        if (!canCopy) return false;
        await clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    }

    function refreshCharacter() {
      // A read that is already in flight answers first; the pane then shows
      // the fresh one.
      void Promise.resolve(store.loadCharacterStatus()).then(() => store.loadCharacterStatus());
    }
    let petStatus = "loading";
    let petStatusLabel = "chat.status.loading";
    if (view.view === "chat") {
      petStatus = sessionRunning ? "working" : "ready";
      petStatusLabel = sessionRunning ? "chat.status.working" : "chat.status.ready";
    } else if (view.view === "error") {
      petStatus = "error";
      petStatusLabel = "chat.status.error";
    }
    const retryAction = view.source === "ensure"
      ? startConversation
      : view.source === "attach"
        ? retryAttach
        : requestStateCheck;
    const rootProps = {
      className: chatMode ? "dpb-panel dpb-panel--chat" : "dpb-panel",
      "data-personal-bot-panel": "",
      "data-personal-bot-character": "xixi",
      "data-personal-bot-state": view.view,
      role: "region",
      "aria-labelledby": titleId,
      "aria-busy": view.view === "loading" || view.view === "opening" ? true : undefined,
    };
    if (view.view === "error") {
      rootProps["data-personal-bot-error-source"] = view.source;
    }

    let errorBody = null;
    if (view.view === "error" && errorInfo) {
      errorBody = [
        h(
          "div",
          {
            key: "alert",
            className: "dpb-alert",
            role: "alert",
            "data-personal-bot-error": "",
            "data-personal-bot-error-code": errorInfo.code,
          },
          h("p", { className: "dpb-alert__title" }, errorInfo.title),
          h("p", { className: "dpb-alert__message" }, errorInfo.body),
        ),
        h(
          "button",
          {
            key: "retry",
            ref: retryRef,
            type: "button",
            className: "dpb-button dpb-cta",
            "data-personal-bot-retry": "",
            onClick: retryAction,
          },
          errorInfo.retryLabel,
        ),
      ];
    }

    if (chatMode) {
      const attachedReference = attachForSession && attachForSession.phase === "chat"
        ? attachForSession.reference
        : chatReference;
      let chatBody;
      if (attachedReference) {
        chatBody = h(SessionProvider, { session: attachedReference }, renderSlot(BOT_CHAT_SLOT, {}));
      } else if (view.view === "error" && errorBody) {
        chatBody = h("div", { className: "dpb-chat__state" }, errorBody);
      } else {
        chatBody = h(
          "div",
          { className: "dpb-chat__state", role: "status", "aria-live": "polite" },
          h("span", { className: "dpb-spinner", "aria-hidden": true }),
          h("span", null, t("opening.open")),
        );
      }
      let pill = null;
      if (!attachedReference) {
        pill = { state: "loading", text: t("chat.status.loading"), actionLabel: null, onAction: null };
      } else if (personal.data?.requests?.length && (!detailOpen || !readingActivity)) {
        pill = { state: "results", text: t("plan.confirm"), actionLabel: t("detail.results.view"), onAction: () => { setDetailOpen(true); } };
      } else if (unseen.length > 0) {
        pill = {
          state: "results",
          text: t("detail.results.new").replace("{n}", String(unseen.length)),
          actionLabel: t("detail.results.view"),
          onAction: () => { setDetailOpen(true); },
        };
      }
      return h(
        "div",
        rootProps,
        h("style", null, PANEL_CSS),
        h(
          "div",
          { className: "dpb-chat", "data-personal-bot-chat": "" },
          h(
            "div",
            { className: "dpb-chat__main" },
            h("h1", { id: titleId, className: "dpb-sr-only" }, t("name")),
            h(
              "div",
              {
                className: "dpb-chat__body",
                "data-personal-bot-body": "",
                "data-pet-pill": pill ? "true" : undefined,
              },
              chatBody,
              h(
                "div",
                { className: "dpb-pet-layer", "data-personal-bot-pet-layer": "" },
                h("div", { className: "xx-tabs" },
                personal.data?.cloud ? h("button", { type: "button", className: "xx-toggle", "aria-expanded": cloudOpen,
                  "aria-label": t("cloud.title"), title: t("cloud.title"),
                  onClick: cloudOpen ? () => setCloudOpen(false) : personal.openCloud },
                  h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.6, "aria-hidden": true },
                    h("rect", { x: 3, y: 4, width: 18, height: 13, rx: 2 }), h("path", { d: "M12 17v4m-5 0h10" })), h("span", null, t("cloud.title"))) : null,
                h("button", { type: "button", className: "xx-toggle", "aria-expanded": detailOpen,
                  "aria-label": t("cloud.panel"), title: t("cloud.panel"),
                  onClick: () => setDetailOpen(open => !open) },
                  h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, "aria-hidden": true },
                    h("rect", { x: 3, y: 4, width: 18, height: 16, rx: 3 }), h("path", { d: "M14 4v16" })),
                  h("span", null, t("cloud.panel")))),
                h(BotPet, {
                  status: petStatus,
                  statusLabel: t(petStatusLabel),
                  name: t("character.name"),
                  activateLabel: unseen.length > 0
                    ? t("detail.toggleUnseen").replace("{n}", String(unseen.length))
                    : hasActiveTasks
                      ? t("detail.toggleActive")
                      : t("pet.activate"),
                  pill,
                  expanded: detailOpen,
                  onActivate: () => setDetailOpen((open) => !open),
                  badgeCount: unseen.length,
                  active: hasActiveTasks,
                }),
              ),
            ),
          ),
          cloudOpen && personal.data?.cloud ? h(Viewer, {
            key: JSON.stringify(personal.data.cloud), t, state: personal, close: () => setCloudOpen(false),
            approvals: () => { setDetailOpen(true); },
          }) : null,
          detailOpen
            ? h(BotCharacterPane, {
                personal,
                pageRequest, onActivity: setReadingActivity,
                t,
                host: character ? character.host : null,
                counts,
                active: activeTasks,
                results,
                phase: snapshot.characterPhase,
                lastActiveAt: sessionInfo ? sessionInfo.updatedAt : null,
                now,
                cwd: sessionInfo ? sessionInfo.cwd : null,
                notifications, denied,
                onToggleNotifications: toggleNotifications,
                onQuickAction: quickAction,
                onRefresh: refreshCharacter,
                onCopy: copyText,
                canCopy,
                connectors,
                onOpen: openNative,
                onOpenRightbar: snapshot.bot && snapshot.bot.sessionId && typeof openNative === "function"
                  ? () => openNative(snapshot.bot.sessionId)
                  : undefined,
                onClose: () => setDetailOpen(false),
              })
            : null,
        ),
      );
    }

    let body = null;
    if (view.view === "loading") {
      body = h(
        "div",
        { className: "dpb-status", role: "status", "aria-live": "polite" },
        h("span", { className: "dpb-spinner", "aria-hidden": true }),
        h("span", null, t("loading.check")),
      );
    } else if (view.view === "opening") {
      body = h(
        "div",
        { className: "dpb-status", role: "status", "aria-live": "polite" },
        h("span", { className: "dpb-spinner", "aria-hidden": true }),
        h("span", null, t(view.source === "ensure" ? "opening.ensure" : "opening.open")),
      );
    } else if (view.view === "welcome") {
      body = [
        h("p", { key: "tagline", className: "dpb-tagline" }, t("hero.tagline")),
        h(
          "button",
          {
            key: "start",
            type: "button",
            className: "dpb-button dpb-cta",
            "data-personal-bot-start": "",
            "aria-describedby": hintId,
            onClick: startConversation,
          },
          t("hero.cta"),
        ),
        h("p", { key: "hint", id: hintId, className: "dpb-hint" }, t("hero.hint")),
      ];
    } else if (view.view === "error" && errorBody) {
      body = errorBody;
    }

    return h(
      "div",
      rootProps,
      h("style", null, PANEL_CSS),
      h(
        "div",
        { className: "dpb-panel__inner" },
        h(
          "div",
          { className: "dpb-hero" },
          h(
            "div",
            { className: "dpb-hero__avatar" },
            h(BotCharacterAvatar, { decorative: true }),
          ),
          h(
            "span",
            { className: "dpb-hero__character", "data-personal-bot-character-label": "" },
            t("character.role"),
            " · ",
            t("character.name"),
          ),
          h("h1", { id: titleId, className: "dpb-title" }, t("name")),
          body,
        ),
        view.view === "welcome" ? h(DetailList, { t }) : null,
      ),
    );
  }

  return { BotSidebarIcon, BotHeaderAvatar, BotPanel };
}

module.exports = {
  PANEL_CSS,
  watchResults,
  STATUS_POLL_MAX_FAILURES,
  STATUS_POLL_MS,
  BotActiveTask,
  BotCharacterPane,
  BotConnectorsSection,
  BotResultCard,
  createComponents,
};
