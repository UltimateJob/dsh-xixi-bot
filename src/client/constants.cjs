"use strict";

// Shared identifiers for the Web half of dsh-xixi-bot.
// Keep these values in sync with the Host routes and the package name.
const PANEL_ID = "personal-bot";
const LOCALE_NS = "dsh-xixi-bot";
const HEADER_AVATAR_ID = "personal-bot-avatar";
const API_ROOT = "/api/personal-bot";
const BOT_PATH = API_ROOT + "/bot";
const ENSURE_PATH = API_ROOT + "/bot/ensure";
const STATUS_PATH = API_ROOT + "/status";
const BOT_CHAT_SLOT = "personal-bot.chat";
const BOT_SESSION_SOURCE = "personalBotPanel";
const BOT_SESSION_WAIT_MS = 15000;

// Some DSH Web contexts have getRandomValues but no randomUUID.
function submissionId(crypto = globalThis.crypto) {
  if (crypto?.randomUUID) return crypto.randomUUID();
  if (!crypto?.getRandomValues) return undefined;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(bytes, (n, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + n.toString(16).padStart(2, "0")).join("");
}

module.exports = Object.freeze({
  submissionId,
  PANEL_ID,
  LOCALE_NS,
  HEADER_AVATAR_ID,
  API_ROOT,
  BOT_PATH,
  ENSURE_PATH,
  STATUS_PATH,
  BOT_CHAT_SLOT,
  BOT_SESSION_SOURCE,
  BOT_SESSION_WAIT_MS,
});
