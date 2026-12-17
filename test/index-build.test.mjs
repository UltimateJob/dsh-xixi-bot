import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const options = { cwd: new URL("../", import.meta.url), encoding: "utf8" };
const script = fileURLToPath(new URL("../scripts/generate-index.mjs", import.meta.url));
const git = (...args) => execFileSync("git", args, options).trim();
const generate = (...args) => JSON.parse(execFileSync(process.execPath, [script, ...args], options));
const head = spawnSync("git", ["rev-parse", "--verify", "HEAD"], options).stdout?.trim();
const tag = spawnSync("git", ["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*"], options).stdout?.trim();

test("the market index describes one immutable snapshot, including both locales and its icon", { skip: !head }, () => {
  const snapshot = (file) => JSON.parse(git("show", `${head}:${file}`));
  const pkg = snapshot("package.json");
  const index = generate("--version", pkg.version, "--commit", head);
  assert.deepEqual(index, generate("--commit", head));
  assert.equal(index.format, 1);
  assert.equal(index.plugins.length, 1);
  const [plugin] = index.plugins;
  assert.equal(plugin.name, pkg.name);
  assert.equal(plugin.author, pkg.author);
  assert.equal(plugin.homepage, pkg.homepage);
  for (const language of ["en", "zh"]) {
    const { meta } = snapshot(`locale/${language}.json`);
    assert.equal(plugin.title[language], meta.title);
    assert.equal(plugin.description[language], meta.description);
  }
  const url = pkg.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");
  assert.deepEqual(plugin.repository, { url });
  assert.equal(plugin.icon, `https://raw.githubusercontent.com${new URL(url).pathname}/${head}/icon.png`);
  assert.deepEqual(plugin.versions, [{
    version: pkg.version,
    publishTimestamp: Number(git("log", "-1", "--format=%ct", head)),
    source: { type: "git", url, commit: head },
    engines: { dsh: pkg.engines.dsh },
  }]);
});

test("the default tag and explicit release options produce identical JSON", { skip: !tag }, () => {
  const commit = git("rev-parse", `${tag}^{commit}`);
  const index = generate();
  assert.deepEqual(index, generate("--version", tag));
  assert.deepEqual(index, generate("--version", tag.slice(1), "--commit", commit));
});

test("invalid or mismatched release selectors never emit a partial index", () => {
  const selectors = [["--commit", "main"], ["--commit", "0123456"], ["--commit", "a".repeat(39) + "Z"]];
  if (head) selectors.push(["--commit", head, "--version", "0.0.0-invalid-release"]);
  for (const args of selectors) {
    const result = spawnSync(process.execPath, [script, ...args], options);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Cannot generate DSH market index/);
  }
});

// Set NODE_PATH to an existing DSH installation's node_modules to check its
// official schema and install resolver without adding a production dependency.
const require = createRequire(import.meta.url);
let market;
try {
  market = require.resolve("@deepseek-ai/dsh-plugin-market-index");
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND") throw error;
}
if (market && head) {
  test("DSH accepts the Git index and resolves its pinned package", async () => {
    const { parseMarketIndex, marketInstallTarget } = await import(market);
    const { gitMarketIndexSource } = await import(require.resolve("@deepseek-ai/dsh-plugin-market-index/source"));
    const index = generate("--commit", head);
    const url = index.plugins[0].repository.url;
    const { plugins: [plugin] } = parseMarketIndex(index, gitMarketIndexSource(url));
    assert.deepEqual(marketInstallTarget(plugin.name, plugin.versions[0]), { spec: `git+${url}.git#${head}` });
  });
}
