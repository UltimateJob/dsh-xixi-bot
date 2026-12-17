import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { createConnectorsController, localized } = require(path.join(ROOT, "src/client/connectors.cjs"));

const LIST = {
  connectors: [
    {
      id: "github",
      name: { zh: "GitHub", en: "GitHub" },
      description: { zh: "仓库、Issue 与搜索", en: "Repositories, issues, and search" },
      fields: [
        { key: "token", label: { zh: "个人访问令牌", en: "Personal access token" }, secret: true, required: true, placeholder: "ghp_…" },
        { key: "apiBase", label: { zh: "API 地址", en: "API base URL" }, secret: false, required: false },
      ],
      configured: true,
      status: "ok",
      message: "GitHub: xixi",
      values: { apiBase: "https://api.github.com" },
    },
    {
      id: "email",
      name: { zh: "邮箱", en: "Email" },
      description: { zh: "IMAP 收信与 SMTP 发信", en: "IMAP inbox and SMTP sending" },
      fields: [{ key: "insecure", label: { zh: "允许明文", en: "Allow plaintext" }, boolean: true }],
      configured: false,
      status: "untested",
      message: null,
    },
  ],
};

function harness(answer) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    calls.push({ url: input, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
    const result = typeof answer === "function" ? answer(input, init) : answer;
    if (result instanceof Error) throw result;
    return { ok: result.ok !== false, status: result.status ?? 200, json: async () => result.body };
  };
  const controller = createConnectorsController({ fetchImpl, language: () => "zh" });
  return { controller, calls };
}

async function settle() {
  for (let index = 0; index < 10; index += 1) await Promise.resolve();
}

test("localized text falls back to English", () => {
  assert.equal(localized({ zh: "飞书", en: "Feishu" }, "zh"), "飞书");
  assert.equal(localized({ zh: "飞书", en: "Feishu" }, "fr"), "Feishu");
  assert.equal(localized("plain", "zh"), "plain");
  assert.equal(localized(null, "zh"), "");
});

test("the controller reads the platform's connector list and localizes it", async () => {
  const { controller, calls } = harness({ body: LIST });
  const changes = [];
  controller.subscribe(() => changes.push(controller.getSnapshot()));
  controller.start();
  controller.start();
  await settle();
  const state = controller.getSnapshot();
  assert.equal(state.phase, "ready");
  assert.deepEqual(calls.map((call) => call.url), ["/api/personal-bot/connectors"]);
  assert.deepEqual(state.connectors.map((connector) => [connector.id, connector.name, connector.configured, connector.status, connector.message]), [
    ["github", "GitHub", true, "ok", "GitHub: xixi"],
    ["email", "邮箱", false, "untested", null],
  ]);
  assert.deepEqual(state.connectors[0].fields.map((field) => [field.key, field.label, field.secret, field.required, field.placeholder]), [
    ["token", "个人访问令牌", true, true, "ghp_…"],
    ["apiBase", "API 地址", false, false, ""],
  ]);
  // Secrets are never in the list; the other values are there for the form.
  assert.deepEqual(state.connectors[0].values, { apiBase: "https://api.github.com" });
  assert.deepEqual(state.connectors[1].fields[0], { key: "insecure", label: "允许明文", secret: false, required: false, boolean: true, placeholder: "" });
  assert.ok(changes.length >= 2);
});

test("saving, testing, and removing go to the platform's routes and update the row", async () => {
  const { controller, calls } = harness((url) => {
    if (url.endsWith("/version")) return { body: { hostBootedAt: 0 } };
    if (url.endsWith("/connectors")) return { body: LIST };
    if (url.endsWith("/save")) return { body: { ok: true, connector: { ...LIST.connectors[1], configured: true, status: "error", message: "login failed", values: { insecure: true } } } };
    if (url.endsWith("/test")) return { body: { ok: true, connector: { ...LIST.connectors[0], message: "GitHub: xixi" } } };
    return { body: { ok: true, connector: { ...LIST.connectors[0], configured: false, status: "untested", message: null, values: {} } } };
  });
  controller.start();
  await settle();

  const saved = await controller.save("email", { imapHost: "imap.example.com", insecure: true });
  assert.equal(saved.ok, true);
  assert.equal(saved.connector.status, "error");
  assert.equal(saved.connector.message, "login failed");
  assert.deepEqual(calls.at(-1), { url: "/api/personal-bot/connectors/save", method: "POST", body: { id: "email", config: { imapHost: "imap.example.com", insecure: true } } });
  assert.equal(controller.getSnapshot().connectors[1].configured, true);
  assert.equal(controller.getSnapshot().busy, null);

  await controller.test("github");
  assert.deepEqual(calls.at(-1).body, { id: "github" });
  await controller.remove("github");
  assert.equal(calls.at(-1).url, "/api/personal-bot/connectors/remove");
  assert.deepEqual(await controller.version(), { hostBootedAt: 0 });
  assert.equal(calls.at(-1).url, "/api/personal-bot/version");
  assert.equal(controller.getSnapshot().connectors[0].configured, false);
});

test("a refused change is reported and a failed read leaves the list in its error state", async () => {
  const { controller } = harness((url) => {
    if (url.endsWith("/connectors")) return { body: LIST };
    return { ok: false, status: 400, body: { ok: false, message: "token is required" } };
  });
  controller.start();
  await settle();
  const result = await controller.save("github", {});
  assert.deepEqual(result, { ok: false, message: "token is required" });
  assert.deepEqual(controller.getSnapshot().error, { message: "token is required" });
  assert.equal(controller.getSnapshot().busy, null);

  const broken = harness(new Error("offline"));
  broken.controller.start();
  await settle();
  assert.equal(broken.controller.getSnapshot().phase, "error");
});
