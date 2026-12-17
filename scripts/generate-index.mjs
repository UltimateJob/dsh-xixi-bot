#!/usr/bin/env node
// node scripts/generate-index.mjs [--version 0.1.0] [--commit <full SHA>] > index.json
// Build DSH market format 1 from a local Git snapshot, never from the working tree.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

function git(...args) {
  return execFileSync("git", args, {
    cwd: new URL("../", import.meta.url),
    encoding: "utf8",
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function release({ commit, version }) {
  let expected = version?.replace(/^v/, "");
  if (commit === undefined) {
    const tag = expected === undefined
      ? git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*")
      : `v${expected}`;
    expected = tag.slice(1);
    commit = git("rev-parse", "--verify", `refs/tags/${tag}^{commit}`);
  }
  if (!/^[0-9a-f]{40}$/.test(commit) || git("cat-file", "-t", commit) !== "commit") {
    throw new Error("--commit must be the full lowercase SHA of a local commit");
  }
  const json = (file) => JSON.parse(git("show", `${commit}:${file}`));
  const pkg = json("package.json");
  if (expected !== undefined && pkg.version !== expected) {
    throw new Error(`Expected version ${expected}, found ${pkg.version} at ${commit}`);
  }
  if (!pkg.dsh?.bundle?.patch || !pkg.engines?.dsh) throw new Error("Expected a DSH bundle with engines.dsh");
  git("cat-file", "-e", `${commit}:${pkg.dsh.bundle.patch.replace(/^\.\//, "")}`);

  const repo = pkg.repository.url.replace(/^git\+/, "").replace(/\.git$/, "");
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Expected a public GitHub repository URL");
  const icon = pkg.icon.replace(/^\.\//, "");
  if (icon.split("/").some((part) => !/^[\w.-]+$/.test(part) || part === "." || part === "..")) {
    throw new Error("Expected a repository-relative package icon");
  }
  git("cat-file", "-e", `${commit}:${icon}`);

  const title = {};
  const description = {};
  for (const file of git("ls-tree", "--name-only", commit, "locale/").split("\n")) {
    const language = /^locale\/([a-z]{2,8}(?:-[a-z0-9]{1,8})*)\.json$/.exec(file)?.[1];
    if (!language) continue;
    const { meta } = json(file);
    if (meta?.title?.trim()) title[language] = meta.title;
    if (meta?.description?.trim()) description[language] = meta.description;
  }
  title.en ??= pkg.name;
  description.en ??= pkg.description;

  return {
    format: 1,
    title,
    description,
    plugins: [{
      name: pkg.name,
      title,
      description,
      author: pkg.author,
      homepage: pkg.homepage ?? repo,
      repository: { url: repo },
      // Git-backed indexes require absolute icons. Pin the image to the same release.
      icon: `${repo.replace("github.com", "raw.githubusercontent.com")}/${commit}/${icon}`,
      versions: [{
        version: pkg.version,
        publishTimestamp: Number(git("show", "-s", "--format=%ct", commit)),
        source: { type: "git", url: repo, commit },
        engines: { dsh: pkg.engines.dsh },
      }],
    }],
  };
}

try {
  const { values } = parseArgs({ options: { version: { type: "string" }, commit: { type: "string" } } });
  console.log(JSON.stringify(release(values), null, 2));
} catch (error) {
  console.error(`Cannot generate DSH market index: ${error.message}`);
  process.exitCode = 1;
}
