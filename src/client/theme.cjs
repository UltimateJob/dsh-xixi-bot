"use strict";

// Use the host's semantic colors for light, dark and high-contrast themes.
module.exports = `
.dpb-panel {
  --xx-blue: var(--dsw-alias-state-business-primary);
  --xx-ink: var(--dsw-alias-label-primary);
  --xx-muted: var(--dsw-alias-label-secondary);
  --xx-line: var(--dsw-alias-border-l1);
  --xx-paper: var(--dsw-alias-bg-layer-1);
  --xx-wash: color-mix(in srgb, var(--xx-blue) 5%, var(--xx-paper));
  --xx-edge: color-mix(in srgb, var(--xx-blue) 12%, var(--xx-line));
  --xx-surface: color-mix(in srgb, var(--xx-muted) 5%, var(--xx-paper));
}
/* Scope the controls to the space left for chat after a side pane opens. */
.dpb-pet-layer { container: xixi-pet / inline-size; }
.dpb-pet__avatar, .dpb-pet__sprite, .dpb-pet__ring, .dpb-pet__handle { corner-shape: round; }
.dpb-pet__avatar {
  background: var(--xx-paper);
  box-shadow: 0 0 0 3px var(--xx-paper), 0 0 0 4px var(--xx-edge), 0 5px 14px var(--xx-edge);
}
.dpb-pet__label { min-height: 24px; }
.dpb-pet__label:hover, .dpb-pet__label[aria-expanded=true] { background: var(--xx-wash); }
.dpb-pet__label:hover .dpb-pet__name, .dpb-pet__label[aria-expanded=true] .dpb-pet__name { color: var(--xx-blue); }
.xx-tabs { position: absolute; top: 15px; right: 18px; display: flex; gap: 6px; }
.xx-toggle {
  pointer-events: auto; cursor: pointer; appearance: none;
  display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 34px; padding: 0 11px;
  background: var(--xx-paper); border: 1px solid var(--xx-line); color: var(--xx-muted);
  font: inherit; font-weight: 500; font-size: 13px; border-radius: 10px;
}
.xx-toggle:focus-visible { outline: 2px solid var(--xx-blue); outline-offset: 2px; }
@container xixi-pet (max-width: 620px) {
  .xx-tabs { right: 12px; }
  .xx-toggle { padding: 0; width: 34px; }
  .xx-toggle span { display: none; }
}
@container xixi-pet (max-width: 310px) {
  .xx-tabs { left: 12px; justify-content: space-between; }
  .xx-toggle:only-child { margin-left: auto; }
}
.xx-toggle:hover, .xx-toggle[aria-expanded=true] { color: var(--xx-blue); background: var(--xx-wash); border-color: var(--xx-edge); }
.dpb-panel:not(.dpb-panel--chat) {
  background: radial-gradient(ellipse 58% 46% at 50% 12%, var(--xx-wash), transparent), var(--xx-paper);
}
.dpb-panel .dpb-hero__avatar { width: 108px; height: 108px; background: var(--xx-paper); box-shadow: 0 0 0 7px var(--xx-paper), 0 0 0 8px var(--xx-edge), 0 14px 32px var(--xx-edge); }
.dpb-panel .dpb-tagline { max-width: 26em; font-size: 15px; text-wrap: balance; line-height: 1.8; }
.dpb-panel .dpb-hint { max-width: 34em; text-wrap: balance; }
.dpb-panel .dpb-cta { border-radius: 12px; min-width: 172px; background: var(--xx-blue); border-color: var(--xx-blue); box-shadow: 0 5px 18px var(--xx-edge); }
.dpb-panel .dpb-cta:hover { filter: brightness(.94); }
.dpb-panel .dpb-details { border-top: none; max-width: 450px; margin-top: 28px; }
.dpb-panel .dpb-detail { gap: 16px; padding: 11px 4px; align-items: baseline; }
.dpb-panel .dpb-detail dt { color: var(--xx-ink); font-size: 13px; }
.dpb-panel .dpb-detail dd { font-size: 13px; }
.dpb-char {
  background: var(--xx-paper); box-shadow: -5px 0 24px color-mix(in srgb, var(--xx-ink) 2%, transparent);
}
.dpb-char__identity {
  position: relative; isolation: isolate; min-height: 86px; padding: 16px 70px 22px 18px;
  background: linear-gradient(122deg, var(--xx-wash), var(--xx-paper));
}
.xx-tide { pointer-events: none; color: var(--xx-blue); position: absolute; z-index: -1; width: 100%; height: 100%; inset: 0; }
.dpb-char__avatar { corner-shape: round; width: 44px; height: 44px; background: var(--xx-paper); box-shadow: 0 0 0 3px var(--xx-paper), 0 0 0 4px var(--xx-edge); }
.dpb-char__name { display: flex; align-items: center; gap: 8px; font-size: 17px; }
.dpb-char__role { font-size: 10px; font-weight: 650; letter-spacing: .08em; padding: 2px 5px; border-radius: 5px; color: var(--xx-blue); background: var(--xx-paper); }
.dpb-char__close, .dpb-char__corner { top: 25px; border-radius: 8px; }
.dpb-char__pages { margin: 13px 15px 0; padding: 3px; gap: 1px; border: none; background: var(--xx-surface); border-radius: 11px; }
.dpb-char__pages button { padding: 6px 2px; flex: 1; font-size: 13px; border: none; line-height: 18px; border-radius: 8px; }
.dpb-char__pages button:hover { color: var(--xx-ink); }
.dpb-char__pages button[aria-pressed=true] { background: var(--xx-paper); color: var(--xx-ink); box-shadow: 0 1px 4px var(--xx-line), 0 0 0 1px var(--xx-line); }
.dpb-char__page { padding: 15px 16px 28px; gap: 17px; }
.dpb-char__page .dpb-char__section-title { font-size: 13px; color: var(--xx-ink); font-weight: 600; }
.xx-feed > h3 { margin-bottom: 5px; }
.xx-feed .wl-group { position: relative; --xx-mark: var(--xx-blue); }
.xx-feed .wl-group + .wl-group::before {
  content: ""; position: absolute; inset: 0 3px auto 42px; height: 1px; background: var(--xx-line);
}
.xx-feed [data-activity=agents] { --xx-mark: #7961d9; }
.xx-feed [data-activity=jobs] { --xx-mark: #188a88; }
.xx-feed [data-activity=outputs], .xx-feed [data-activity=sources] { --xx-mark: #bd7622; }
.xx-feed .xx-feed-mark {
  display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: 9px;
  color: color-mix(in srgb, var(--xx-mark) 88%, var(--xx-ink));
  background: color-mix(in srgb, var(--xx-mark) 10%, var(--xx-paper));
}
.xx-feed h4 { width: 100%; margin: 0; font: inherit; }
.xx-feed h4 button, .xx-feed .xx-feed-action {
  display: flex; align-items: center; gap: 10px; padding: 8px 7px 8px 2px; width: 100%;
  min-height: 48px; border-radius: 9px; font-size: 13.5px; font-weight: 550; color: var(--xx-ink);
}
.xx-feed .xx-feed-action { min-height: 58px; }
.xx-feed .xx-feed-action strong { display: block; font-weight: inherit; }
.xx-feed .xx-feed-action small { display: block; margin-top: 1px; font-size: 12px; color: var(--xx-muted); }
.xx-feed h4 small { margin-left: -4px; font-size: 12px; }
.xx-feed h4 button > svg, .xx-feed-action > svg { margin-inline-start: auto; color: var(--xx-muted); }
.xx-feed h4 button:hover, .xx-feed .xx-feed-action:hover { background: var(--xx-surface); }
.xx-feed h4 button:hover > svg, .xx-feed-action:hover > svg { color: var(--xx-blue); }
.xx-feed button:focus-visible { outline: 2px solid var(--xx-blue); outline-offset: 1px; }
.xx-feed .wl-row { margin: 0 7px 0 9px; }
.xx-feed .wl-row:last-child { padding-bottom: 7px; }
.xx-feed .wl-row summary { gap: 9px; color: var(--xx-muted); }
.xx-feed .wl-row summary > svg { color: var(--xx-muted); opacity: .75; }
.xx-feed h4 button[aria-expanded=false] > svg, .xx-feed .wl-row:not([open]) summary > svg { transform: rotate(-90deg); }
.xx-feed .wl-row[open] summary { color: var(--xx-ink); background: var(--xx-wash); }
.xx-feed .wl-row[open] .wl-label { white-space: normal; overflow-wrap: anywhere; }
.xx-feed .wl-row .wl-info { padding-top: 6px; font-size: 12px; }
.xx-feed .wl-icon[data-tone] { corner-shape: round; }
.xx-feed .wl-status { flex: none; }
.xx-project { margin: 0 6px 4px; font-size: 12.5px; }
.xx-project summary { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 4px 8px; border-radius: 8px; color: var(--xx-muted); cursor: pointer; list-style: none; }
.xx-project summary::-webkit-details-marker { display: none; }
.xx-project summary:focus-visible { outline: 2px solid var(--xx-blue); }
.xx-project summary:hover { background: var(--xx-surface); }
.xx-project[open] summary { background: var(--xx-wash); }
.xx-project summary > svg { flex: none; }
.xx-project:not([open]) summary > svg { transform: rotate(-90deg); }
.xx-project summary > strong { flex: 1; min-width: 0; color: var(--xx-ink); font-size: 13px; font-weight: 530; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.xx-project[open] summary > strong { white-space: normal; overflow-wrap: anywhere; }
.xx-project summary small, .xx-history time { font-size: 12px; font-variant-numeric: tabular-nums; }
.xx-project summary > span { max-width: 45%; font-size: 12px; }
.xx-project [data-phase=active], .xx-project [data-phase=paused] { color: var(--xx-blue); }
.xx-project [data-phase=delivered] { color: color-mix(in srgb, #188a88 80%, var(--xx-ink)); }
.xx-history { margin: 4px 9px 10px 14px; padding-inline-start: 13px; border-inline-start: 1px solid var(--xx-edge); color: var(--xx-muted); overflow-wrap: anywhere; }
.xx-history > div { display: flex; flex-wrap: wrap; column-gap: 9px; align-items: baseline; line-height: 1.6; padding-block: 3px; }
.xx-history > div span { color: var(--xx-ink); }
.xx-history .xx-project-actions { margin-top: 5px; gap: 4px 12px; }
.xx-history .xx-project-actions .xx-remove { margin-inline-start: auto; color: var(--xx-muted); }
.xx-steps .xx-quiet { margin-block: 6px; line-height: 1.6; }
.xx-feed .xx-batch { display: block; font-size: 11.5px; color: var(--xx-muted); margin: 5px 12px 3px; font-variant-numeric: tabular-nums; }
.xx-feed .wl-group[data-activity=deliveries] .wl-label { color: var(--xx-ink); }
.xx-feed .wl-group[data-activity=deliveries] .wl-icon { color: var(--xx-blue); }
.xx-feed .wl-info .wl-head { justify-content: flex-start; gap: 14px; flex-wrap: wrap; }
.xx-feed .xx-find-file { display: block; box-sizing: border-box; width: calc(100% - 20px); margin: 0 10px 9px; padding: 7px 10px; border: 0; border-radius: 8px; background: var(--xx-surface); color: var(--xx-ink); font: inherit; font-size: 12.5px; }
.xx-feed .xx-find-file:focus-visible { outline: 1px solid var(--xx-blue); }
.xx-step-actions { display: flex; gap: 12px; align-items: center; margin-inline-start: auto; flex-wrap: wrap; }
.xx-steps .xx-resume { color: white; background: var(--xx-blue); border-radius: 8px; padding: 6px 11px; font-size: 12.5px; font-weight: 550; }
.xx-steps .xx-resume:disabled { opacity: .55; }
.xx-steps .xx-resume:hover { filter: brightness(.95); }
.xx-steps { padding: 0 8px 10px 3px; }
.xx-track { height: 4px; border-radius: 8px; background: var(--xx-edge); overflow: hidden; }
.xx-track span { display: block; height: 100%; background: var(--xx-blue); border-radius: inherit; }
.xx-steps ol { list-style: none; padding: 0; margin: 10px 0 6px; display: grid; gap: 7px; }
.xx-steps li { display: flex; gap: 9px; align-items: flex-start; overflow-wrap: anywhere; font-size: 13px; line-height: 20px; color: var(--xx-ink); }
.xx-steps li > span { color: var(--xx-muted); flex: none; display: flex; margin-top: 2px; }
.xx-steps li[data-step=completed], .xx-steps small { color: var(--xx-muted); }
.xx-steps li[data-step=completed] > span { color: #188a88; }
.xx-steps li[data-step=running] > span { color: var(--xx-blue); }
.xx-steps li[data-step=paused] > span { color: #bd7622; }
.xx-steps small { font-size: 12px; font-variant-numeric: tabular-nums; }
.xx-steps > small { display: block; }
.xx-steps li[data-step=running] { font-weight: 550; }
.xx-recent { margin: 10px 0 6px; border-top: 1px solid var(--xx-line); font-size: 12px; color: var(--xx-muted); }
.xx-recent summary, .xx-recent > div { display: flex; gap: 6px; align-items: center; padding-block: 4px; }
.xx-recent summary { cursor: pointer; list-style: none; min-height: 28px; color: var(--xx-ink); }
.xx-recent summary::-webkit-details-marker { display: none; }
.xx-recent summary:focus-visible { outline: 2px solid var(--xx-blue); outline-offset: 1px; }
.xx-recent summary > svg { flex: none; color: var(--xx-muted); transform: rotate(-90deg); }
.xx-recent[open] summary > svg { transform: none; }
.xx-recent time { margin-inline-start: auto; color: var(--xx-muted); font-variant-numeric: tabular-nums; }
.xx-recent > div, .xx-recent > small { padding-inline-start: 18px; }
.xx-recent > small { display: block; margin: 4px 0 8px; line-height: 1.5; }
.xx-step-foot { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.xx-feed .wl-group > .wl-link { margin: 2px 0 9px 42px; }
.wl-icon { color: color-mix(in srgb, var(--xx-blue) 45%, var(--xx-muted)); background: var(--xx-wash); border-radius: 7px; }
.dpb-char__page .dpb-char__section-head { min-height: 23px; }
.dpb-char__section .dpb-char__row-button, .dpb-char__refresh, .dpb-char__result-ask, .dpb-char__result-copy { font-weight: 500; min-height: 24px; }
.dpb-personal .dpb-personal__primary { padding: 7px 13px; border-radius: 9px; font-size: 13px; background: var(--xx-blue); }
.dpb-personal__primary:hover { filter: brightness(.95); }
.dpb-char__section .dpb-char__refresh {
  display: inline-grid; place-items: center; color: var(--xx-muted); width: 26px; border-radius: 7px;
}
.dpb-char__section .dpb-char__refresh:hover { background: var(--xx-surface); color: var(--xx-ink); }
.dpb-char__page .dpb-char__empty { display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; }
.dpb-char__empty p { margin: 0; flex: 1 0 160px; }
.dpb-personal__item { gap: 4px; }
.dpb-personal__item > .dpb-char__section-head { justify-content: start; gap: 6px; margin-top: 4px; }
.dpb-personal__item .dpb-char__row-button { padding: 3px 9px; border-radius: 7px; background: var(--xx-surface); color: var(--xx-muted); }
.dpb-personal__item .dpb-char__row-button:hover { background: var(--xx-wash); color: var(--xx-blue); }
.dpb-personal__item strong { font-weight: 550; }
.dpb-char__page .dpb-char__action {
  background: var(--xx-paper); border: 1px solid var(--xx-line); border-radius: 11px; gap: 7px; padding: 11px 3px;
  font-size: 12.5px; font-weight: 500; color: var(--xx-ink);
}
.dpb-char__page .dpb-char__action svg { color: var(--xx-blue); width: 19px; height: 19px; }
.dpb-char__page [data-personal-bot-quick=workspaces] svg { color: color-mix(in srgb, #ce8b30 88%, var(--xx-ink)); }
.dpb-char__page [data-personal-bot-quick=tasks] svg { color: color-mix(in srgb, #229c7b 88%, var(--xx-ink)); }
.dpb-char__page .dpb-char__action:hover { background: var(--xx-wash); border-color: var(--xx-edge); }
.dpb-char__page .dpb-char__action:hover, .dpb-char__page .dpb-char__action:hover svg { color: var(--xx-blue); }
.dpb-personal textarea, .dpb-personal input, .dpb-personal select { background: var(--xx-paper); border-color: var(--dsw-alias-border-l2); color: var(--xx-ink); }
.dpb-personal textarea:focus, .dpb-personal input:focus, .dpb-personal select:focus { outline: 2px solid var(--xx-edge); border-color: var(--xx-blue); }
/* Connectors share one vertical rhythm. The account, status and trigger
   stay in their own columns, including in a 260px-wide workbench. */
[data-personal-bot-connectors-section] { gap: 6px; }
[data-personal-bot-connectors="list"] { gap: 0; }
.xx-connector {
  --xx-flame: rgb(250, 168, 51);
  --xx-aqua: rgb(32, 192, 181);
  position: relative;
}
.xx-connector + .xx-connector::before {
  content: ""; position: absolute; inset: 0 3px auto 42px; height: 1px; background: var(--xx-line);
}
.xx-connector > .dpb-char__row {
  display: grid; grid-template-columns: 30px minmax(0, 1fr) 32px;
  align-items: center; padding: 9px 0 9px 2px; gap: 10px; min-height: 56px;
  background: transparent; border-radius: 0; position: relative;
}
.xx-connector-mark { display: grid; place-items: center; color: var(--xx-ink); }
.xx-connector-mark [data-connector-mark="gitlab"] { color: rgb(235, 85, 38); }
.xx-connector-mark [data-connector-mark="feishu"] { color: rgb(43, 111, 245); }
.xx-connector-mark [data-connector-mark="wecom"] { color: rgb(30, 137, 239); }
.xx-connector-mark [data-connector-mark="email"] { color: rgb(104, 111, 196); }
.dpb-char__page .xx-connector .dpb-char__row-text { min-width: 0; gap: 2px; }
.xx-connector-name { display: flex; align-items: center; gap: 6px; }
.xx-connector .dpb-char__row-title { font-size: 13.5px; font-weight: 550; }
.xx-connector-status { display: inline-flex; flex-shrink: 0; }
.xx-connector-status svg { width: 13px; height: 13px; }
.xx-connector-status[data-tone="on"] { color: var(--dsw-alias-state-success-primary); }
.xx-connector-status[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); }
.xx-connector-status[data-tone="error"] { color: var(--dsw-alias-state-error-primary); }
.xx-connector-trigger, .xx-connector-menu button {
  display: flex; align-items: center; border: 0; border-radius: 8px;
  appearance: none; background: transparent; color: var(--xx-muted); font: inherit; cursor: pointer;
}
.xx-connector-trigger { justify-content: center; width: 32px; height: 32px; padding: 0; }
.xx-connector-trigger svg { width: 18px; height: 18px; }
.xx-connector-trigger:not(:disabled):hover, .xx-connector-trigger[aria-expanded=true] {
  background: var(--xx-wash); color: var(--xx-blue);
}
.xx-connector-trigger:disabled { cursor: default; opacity: .65; }
.xx-connector-menu {
  position: absolute; z-index: 3; inset-inline-end: 0; top: calc(100% - 9px);
  min-width: min(146px, 100%); max-width: 100%; padding: 5px;
  background: var(--xx-paper); border: 1px solid var(--xx-line); border-radius: 12px;
  box-shadow: 0 5px 22px color-mix(in srgb, var(--xx-ink) 12%, transparent);
}
.xx-connector-menu[data-above=true] { top: auto; bottom: calc(100% - 9px); }
.xx-connector-menu button { padding: 7px 9px; gap: 10px; width: 100%; color: var(--xx-ink); font-size: 13px; }
.xx-connector-menu button:hover, .xx-connector-menu button:focus-visible { background: var(--xx-surface); }
.xx-connector button[data-personal-bot-connector-remove] { color: var(--dsw-alias-state-error-primary); }
.xx-connector-confirm, .xx-connector .dpb-char__form {
  background: var(--xx-surface); margin-bottom: 10px; padding: 12px; border-radius: 11px; border: 0;
}
.xx-connector-confirm { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px 14px; }
.xx-connector-confirm p { flex-basis: 100%; margin: 0; font-size: 13px; }
.xx-connector .dpb-char__form { gap: 11px; }
.xx-connector .dpb-char__input { min-width: 0; width: 100%; background: var(--xx-paper); border-radius: 8px; }
.xx-connector .dpb-char__form-actions { flex-wrap: wrap; }
.xx-connector .dpb-char__form-actions button:first-child, .xx-connector-confirm button:first-of-type { color: var(--xx-muted); }
.xx-connector button[data-personal-bot-form-save] {
  padding: 6px 12px; color: var(--dsw-alias-button-primary-text, white);
  background: var(--xx-blue); border-radius: 8px;
}
[data-personal-bot-connectors-section] > .dpb-char__switch-row {
  border-top: 1px solid var(--xx-line); padding: 12px 0 0 2px; min-height: 36px;
}
[data-personal-bot-connectors-section] .dpb-char__switch-title { font-size: 13px; font-weight: 450; }
@media (pointer: coarse) {
  .xx-connector > .dpb-char__row { grid-template-columns: 30px minmax(0, 1fr) 40px; }
  .xx-connector-trigger { height: 40px; width: 40px; }
  .xx-connector-menu button { min-height: 40px; }
}
.xx-cloud { display: grid; gap: 8px; padding: 12px; border: 1px solid var(--xx-line); border-radius: 13px; }
.xx-cloud .wl-head > svg { color: var(--xx-blue); }
.xx-cloud .wl-head > strong { flex: 1; font-weight: 600; }
.xx-cloud .wl-link { padding: 0; background: none; border: 0; cursor: pointer; font: inherit; font-size: 12px; color: var(--xx-blue); }
.xx-cloud .wl-link:hover { text-decoration: underline; }
.xx-cloud .wl-link.xx-more { font-size: 10px; min-width: 26px; height: 24px; color: var(--xx-muted); letter-spacing: 1px; border-radius: 6px; }
.xx-cloud .wl-link.xx-more:hover, .xx-cloud .wl-link.xx-more[aria-expanded=true] { text-decoration: none; background: var(--xx-surface); }
.xx-cloud .xx-manage { border-top: 1px solid var(--xx-line); padding-top: 8px; display:flex; gap: 14px; flex-wrap: wrap; }
.xx-cloud .xx-manage button { color: var(--xx-muted); }
.xx-cloud .xx-manage button:last-child { margin-inline-start: auto; }
.xx-cloud p { color: var(--xx-muted); margin: 0; line-height: 1.65; font-size: 12px; }
.xx-cloud p[role=alert] { color: var(--dsw-alias-state-error-primary); }
.xx-host { justify-content: space-between; font-size: 12px; }
.xx-host span, .xx-window { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; color: var(--xx-muted); }
.xx-form, .xx-form label { display: grid; gap: 7px; font-size: 12px; min-width: 0; }
.xx-form { gap: 12px; overflow-wrap: anywhere; }
.xx-form > code { white-space: normal; padding: 9px; border-radius: 8px; background: var(--xx-surface); user-select: all; }
.xx-form > .wl-link { justify-self: start; }
.xx-form input { width: 100%; min-width: 0; box-sizing: border-box; }
.xx-form .wl-head { justify-content: space-between; }
.xx-screen {
  flex: 0 0 54%; min-width: 0; display: flex; flex-direction: column; color: var(--xx-ink);
  background: var(--xx-paper); border-left: 1px solid var(--xx-line); container-type: inline-size;
}
.xx-screen.xx-wide { position: absolute; inset: 0; z-index: 32; }
.xx-bar { display: flex; align-items: center; min-height: 60px; padding: 0 16px; gap: 8px; border-bottom: 1px solid var(--xx-line); }
.xx-bar > svg { color: var(--xx-blue); }
.xx-window { margin-left: 10px; font-size: 12px; }
.xx-screen .xx-tool {
  background: none; font: inherit; padding: 8px; border: 0; display: flex; align-items: center; justify-content: center; gap: 7px;
  border-radius: 8px; color: var(--xx-muted); cursor: pointer;
}
.xx-screen .xx-tool:hover { color: var(--xx-ink); background: var(--xx-surface); }
.xx-screen .xx-tool[aria-pressed=true] { background: var(--xx-wash); color: var(--xx-blue); }
.xx-stage {
  flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; align-items: center;
  gap: 20px; padding: 24px clamp(12px, 3cqw, 36px); background: linear-gradient(155deg, var(--xx-paper),var(--xx-surface));
}
.xx-stage::before, .xx-stage::after { content:""; margin: auto; }
.xx-monitor {
  flex: none; width: min(100%, calc(118vh - 236px)); overflow: hidden; border-radius: 13px; background: var(--xx-paper);
  border: 1px solid var(--xx-line); box-shadow: 0 12px 42px color-mix(in srgb, var(--xx-ink) 7%, transparent), 0 1px 3px var(--xx-line);
}
.xx-dock { display:flex; align-items:center; justify-content: center; gap: 8px; padding: 7px; border-top: 1px solid var(--xx-line); }
.xx-dock .xx-tool { padding: 7px 13px; font-size: 12px; }
.xx-control { display:flex; flex: none; align-items:center; gap: 10px; background: var(--xx-paper); border: 1px solid var(--xx-line); border-radius: 28px; padding: 5px 5px 5px 15px; box-shadow:0 3px 9px var(--xx-line); }
.xx-control .dpb-personal__primary { border-radius: 22px; min-width: 85px; }
.xx-indicator { width: 7px; height: 7px; border-radius:50%; background: var(--xx-muted); }
.xx-indicator[data-live=true] { background: var(--dsw-alias-state-success-primary); }
.xx-indicator[data-busy=true] { background: var(--xx-blue); box-shadow: 0 0 0 4px var(--xx-edge); }
.xx-foot,.xx-keys { display:flex; flex-wrap:wrap; align-items:center; justify-content:center; gap:12px; font-size:12px; color: var(--xx-muted); }
.xx-keys { width:min(100%,820px); }
.xx-keys input { flex: 1 1 130px; }
.xx-screen .wl-link { background:none; border:0; color:var(--xx-blue); padding:0; cursor:pointer; font:inherit; }
.xx-monitor { position: relative; }
.xx-monitor[data-focused=true] { outline: 2px solid var(--xx-edge); }
.xx-screen textarea.xx-remote-input { position: absolute; width: 1px; height: 1px; min-height: 0; min-width: 0; margin:0; padding:0; opacity:0; pointer-events:none; border:0; left: 50%; top: 52%; resize:none; }
.xx-canvas { touch-action: manipulation; display:block; background:transparent; border:0; padding:0; width:100%; }
.xx-canvas img { display:block; width:100%; height:auto; }
.xx-screen button.xx-canvas:disabled { opacity:1; cursor:default; }
.xx-screen button.xx-canvas:enabled { cursor:pointer; }
.xx-screen [role=alert] { color:var(--dsw-alias-state-error-primary); }
.xx-reconnect { text-align: center; color: var(--xx-muted); max-width: 34em; font-size: 13px; line-height: 1.6; }
.xx-reconnect p { margin: 0 0 8px; }
@container (max-width: 330px) {
  .xx-dock .xx-tool span, .xx-window { display: none; }
  .xx-bar strong { margin-right: auto; }
}
.dpb-chat { container-type:inline-size; }
@container (max-width: 880px) {
  .xx-screen { position:absolute; inset:0; z-index:31; }
}
@container (max-width: 450px) {
  .xx-dock { gap: 0; }
  .xx-dock .xx-tool { padding: 7px 6px; }
  .xx-foot span { text-align:center; }
  .xx-bar { gap:3px; }
}
@media (max-width: 520px) {
  .dpb-panel .dpb-detail { row-gap: 3px; }
  .dpb-char__pages button { padding-block: 9px; }
}
`;
