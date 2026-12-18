#!/usr/bin/env node
/**
 * Start an isolated DSH Web instance for developing dsh-xixi-bot.
 *
 * The script never touches ~/.dsh, the current desktop profile, or the GUI
 * already running on port 65515. Everything it writes lives below --tmp-dir:
 *
 *   <tmp-dir>/home             isolated DSH_HOME
 *   <tmp-dir>/workspace        cwd for the temporary DSH process
 *   <tmp-dir>/mock.patch.yml   llm-mock + mock default model overlay
 *   <tmp-dir>/web.log          stdout/stderr of the DSH Web process
 *   <tmp-dir>/web.pid          PID of that process
 *   <tmp-dir>/web.url          authenticated launch URL (contains a token)
 *   <tmp-dir>/.dsh-xixi-bot-dev.json   state marker for this script
 *
 * Subcommands: start (default), stop, status, url, cleanup, help.
 * Run with --help for options.
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  accessSync, chmodSync, closeSync, constants, existsSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync, rmSync, rmdirSync, statSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const MARKER_NAME = '.dsh-xixi-bot-dev.json';
const TOOL_ID = 'dsh-xixi-bot-dev-web/v1';
const DEFAULT_DSH_BIN = '/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh';
const MOCK_PACKAGE_BASE = '@deepseek-ai/dsh-llm-mock';
/** Used only when the CLI does not report its version. */
const FALLBACK_MOCK_VERSION = '0.3.0-rc.2';
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const DEFAULT_MOCK_REPLY = 'Mock reply from DSH DSH Xixi Bot dev.';
const DEFAULT_TIMEOUT_SECONDS = 120;
const OWNED_ENTRIES = ['home', 'workspace', 'web.log', 'web.pid', 'web.url', 'mock.patch.yml'];
const HARDCODED_AVOIDED_PORTS = new Set([65515]);

const HELP = `Usage:
  node scripts/dev-web.mjs [start] [options]
  node scripts/dev-web.mjs stop    [--tmp-dir <dir>]
  node scripts/dev-web.mjs status  [--tmp-dir <dir>]
  node scripts/dev-web.mjs url     [--tmp-dir <dir>]
  node scripts/dev-web.mjs cleanup [--tmp-dir <dir>]
  node scripts/dev-web.mjs help

Starts a temporary, isolated DSH Web profile, links this repository as a bundle,
installs the official keyless mock LLM, and prints the authenticated URL.

Options (start):
  --tmp-dir <dir>      Isolated state directory. Default: $DSH_DEV_TMP_DIR or
                       <os tmpdir>/dsh-xixi-bot-dev. Must be a dedicated
                       directory outside your home directory.
  --port <port>        Port passed to "dsh web". Default 0 (OS-assigned).
                       Port 65515 and the port in $DSH_WEB_URL are refused.
  --plugin <dir>       Bundle directory to link into the profile.
                       Default: this repository.
  --mock-reply <text>  Fixed reply for @deepseek-ai/dsh-llm-mock.
  --dsh-bin <path>     DSH CLI launcher. Default: $DSH_CLI, $DSH_BIN, or the
                       installed Desktop CLI at:
                       /Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh
  --timeout <seconds>  Seconds to wait for DSH Web to print its URL. Default 120.
  -h, --help           Show this help.

Commands:
  start    Start an instance (idempotent while it is already running).
  stop     Gracefully stop the instance; keep its DSH_HOME and logs.
  status   Show state, PID, URL, log path, and DSH_HOME.
  url      Print the authenticated URL (stdout only).
  cleanup  Stop the instance, then remove only files this script created.
           The temporary directory itself is kept if it contains other files.
`;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CliError extends Error {}

function usageError(message) {
  throw new CliError(message);
}

// ---------------------------------------------------------------------------
// Arguments and safety checks
// ---------------------------------------------------------------------------

function parseArgv(argv) {
  let command = 'start';
  let index = 0;
  if (argv[0] !== undefined && !argv[0].startsWith('-')) {
    command = argv[0];
    index = 1;
  }
  if (!['start', 'stop', 'status', 'url', 'cleanup', 'help'].includes(command)) {
    usageError(`unknown command ${JSON.stringify(command)} (try --help)`);
  }

  const options = {
    tmpDir: process.env.DSH_DEV_TMP_DIR || path.join(os.tmpdir(), 'dsh-xixi-bot-dev'),
    port: '0',
    plugin: REPO_ROOT,
    mockReply: DEFAULT_MOCK_REPLY,
    dshBin: process.env.DSH_CLI || process.env.DSH_BIN || DEFAULT_DSH_BIN,
    timeoutSeconds: String(DEFAULT_TIMEOUT_SECONDS),
  };

  const take = (flag) => {
    const value = argv[index];
    if (value === undefined) usageError(`${flag} needs a value`);
    index += 1;
    return value;
  };

  while (index < argv.length) {
    const raw = argv[index];
    index += 1;
    if (raw === '-h' || raw === '--help') {
      return { command: 'help', options };
    }
    let flag = raw;
    let inline;
    const equals = raw.indexOf('=');
    if (raw.startsWith('--') && equals > 2) {
      flag = raw.slice(0, equals);
      inline = raw.slice(equals + 1);
    }
    const value = () => inline ?? take(flag);
    switch (flag) {
      case '--tmp-dir': options.tmpDir = value(); break;
      case '--port': options.port = value(); break;
      case '--plugin': options.plugin = value(); break;
      case '--mock-reply': options.mockReply = value(); break;
      case '--dsh-bin': options.dshBin = value(); break;
      case '--timeout': options.timeoutSeconds = value(); break;
      default:
        usageError(`unknown option ${JSON.stringify(raw)} (try --help)`);
    }
  }
  return { command, options };
}

function assertSafeTmpDir(rawTmpDir) {
  if (typeof rawTmpDir !== 'string' || rawTmpDir.trim() === '') {
    usageError('--tmp-dir must be a non-empty path');
  }
  const tmpDir = path.resolve(rawTmpDir);
  const home = path.resolve(os.homedir());
  const repo = path.resolve(REPO_ROOT);
  const tmpRoot = path.resolve(os.tmpdir());
  const filesystemRoot = path.parse(tmpDir).root;

  const exactForbidden = new Set([
    filesystemRoot,
    home,
    path.resolve('/tmp'),
    path.resolve('/private/tmp'),
    path.resolve('/var/tmp'),
    tmpRoot,
    repo,
  ]);
  if (exactForbidden.has(tmpDir)) {
    usageError(`refusing to use ${tmpDir} as --tmp-dir; pass a dedicated child directory under a temporary location`);
  }
  if (isSameOrInside(home, tmpDir)) {
    usageError(`refusing --tmp-dir inside your home directory (${tmpDir}); use a dedicated directory under os.tmpdir() such as /tmp/dsh-xixi-bot-dev`);
  }
  if (isSameOrInside(repo, tmpDir)) {
    usageError(`refusing --tmp-dir inside the repository (${tmpDir})`);
  }

  if (existsSync(tmpDir)) {
    const stats = statSync(tmpDir);
    if (!stats.isDirectory()) usageError(`--tmp-dir is not a directory: ${tmpDir}`);
    // A symlink must not redirect deletions into a protected location.
    let real;
    try {
      real = realpathSync(tmpDir);
    } catch (error) {
      throw new CliError(`cannot resolve --tmp-dir ${tmpDir}: ${error.message}`);
    }
    const realHome = realpathSync(home);
    if (
      real === realHome
      || isSameOrInside(realHome, real)
      || real === path.parse(real).root
      || real === realpathSync(tmpRoot)
      || real === realpathSync(repo)
      || isSameOrInside(realpathSync(repo), real)
    ) {
      usageError(`refusing --tmp-dir ${tmpDir}: it resolves to protected location ${real}`);
    }
  }
  return tmpDir;
}

function isSameOrInside(parent, candidate) {
  const rel = path.relative(parent, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function normalizeStartOptions(options) {
  const tmpDir = assertSafeTmpDir(options.tmpDir);
  const pluginDir = path.resolve(options.plugin);
  const dshBin = path.resolve(options.dshBin);
  const port = Number(options.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    usageError(`--port must be an integer between 0 and 65535 (got ${JSON.stringify(options.port)})`);
  }
  const avoided = new Set(HARDCODED_AVOIDED_PORTS);
  if (process.env.DSH_WEB_URL) {
    try {
      const current = new URL(process.env.DSH_WEB_URL);
      if (current.port) avoided.add(Number(current.port));
    } catch {
      // The current environment's URL is advisory only.
    }
  }
  if (avoided.has(port)) {
    usageError(`refusing port ${port}: it is the user's current DSH GUI port; use --port 0 or another free port`);
  }
  const timeoutSeconds = Number(options.timeoutSeconds);
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 900) {
    usageError(`--timeout must be a positive number of seconds up to 900 (got ${JSON.stringify(options.timeoutSeconds)})`);
  }
  if (typeof options.mockReply !== 'string' || options.mockReply.trim() === '') {
    usageError('--mock-reply must be a non-empty string');
  }
  if (!existsSync(dshBin)) {
    throw new CliError(`DSH CLI not found: ${dshBin}\nPass --dsh-bin <path> or set DSH_CLI. Expected launcher: ${DEFAULT_DSH_BIN}`);
  }
  try {
    accessSync(dshBin, constants.X_OK);
  } catch {
    throw new CliError(`DSH CLI is not executable: ${dshBin}`);
  }
  return {
    ...options,
    tmpDir,
    pluginDir,
    dshBin,
    port,
    timeoutMs: Math.round(timeoutSeconds * 1000),
  };
}

// ---------------------------------------------------------------------------
// Temp-directory marker and crash-safe file handling
// ---------------------------------------------------------------------------

function markerPath(tmpDir) {
  return path.join(tmpDir, MARKER_NAME);
}

function readMarker(tmpDir, { allowMissing = false } = {}) {
  const file = markerPath(tmpDir);
  if (!existsSync(file)) {
    if (allowMissing) return undefined;
    throw new CliError(`no dev instance marker at ${file}; ${tmpDir} was not created by this script`);
  }
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new CliError(`cannot read marker ${file}: ${error.message}; refusing to modify ${tmpDir}`);
  }
  if (
    !data
    || data.tool !== TOOL_ID
    || typeof data.schema !== 'number'
    || path.resolve(String(data.tmpDir ?? '')) !== tmpDir
  ) {
    throw new CliError(`marker ${file} does not belong to this script or this directory; refusing to modify ${tmpDir}`);
  }
  return data;
}

function writeMarker(tmpDir, data) {
  const file = markerPath(tmpDir);
  writeFileSync(file, `${JSON.stringify({
    ...data,
    tool: TOOL_ID,
    schema: 1,
    tmpDir,
  }, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

function setPrivateFile(file, data) {
  writeFileSync(file, data, { mode: 0o600 });
  chmodSync(file, 0o600);
}

function removeOwnedEntries(tmpDir) {
  for (const name of OWNED_ENTRIES) {
    const target = path.join(tmpDir, name);
    if (path.dirname(target) !== tmpDir) throw new CliError(`internal safety error: ${target}`);
    rmSync(target, { recursive: true, force: true });
  }
}

function prepareTmpDir(tmpDir) {
  if (!existsSync(tmpDir)) {
    mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    return;
  }
  const entries = readdirSync(tmpDir);
  if (entries.length > 0 && !existsSync(markerPath(tmpDir))) {
    throw new CliError(
      `refusing to use non-empty directory ${tmpDir}: it has no ${MARKER_NAME} marker.\n`
      + 'Choose an empty --tmp-dir or let this script create one.',
    );
  }
  if (entries.length > 0) {
    // We own only the entries listed above; clear leftovers from a previous run.
    removeOwnedEntries(tmpDir);
  }
}

// ---------------------------------------------------------------------------
// Plugin validation
// ---------------------------------------------------------------------------

function readJsonFile(file, label) {
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    throw new CliError(`${label} is missing or unreadable: ${file} (${error.code ?? error.message})`);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new CliError(`${label} is not valid JSON: ${file} (${error.message})`);
  }
}

function resolveExportTarget(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of ['default', 'import', 'node', 'require']) {
      if (typeof value[key] === 'string') return value[key];
      const nested = resolveExportTarget(value[key]);
      if (nested) return nested;
    }
    for (const nestedValue of Object.values(value)) {
      if (typeof nestedValue === 'string') return nestedValue;
    }
  }
  return undefined;
}

function resolveExports(manifest, subpath) {
  const exported = manifest.exports;
  if (typeof exported === 'string') return subpath === '.' ? exported : undefined;
  if (!exported || typeof exported !== 'object' || Array.isArray(exported)) return undefined;
  const keys = Object.keys(exported);
  const hasSubpathKeys = keys.some((key) => key.startsWith('.'));
  if (!hasSubpathKeys) return subpath === '.' ? resolveExportTarget(exported) : undefined;
  if (Object.hasOwn(exported, subpath)) return resolveExportTarget(exported[subpath]);
  return undefined;
}

function validatePlugin(pluginDir) {
  if (!existsSync(pluginDir)) {
    throw new CliError(`plugin directory does not exist: ${pluginDir}`);
  }
  if (!statSync(pluginDir).isDirectory()) {
    throw new CliError(`plugin path is not a directory: ${pluginDir}`);
  }
  const manifestFile = path.join(pluginDir, 'package.json');
  if (!existsSync(manifestFile)) {
    throw new CliError(
      `plugin files are not ready: ${manifestFile} does not exist.\n`
      + 'This repository has no built DSH bundle yet. Create package.json, index.js/tools.js/client.js (or run the build) before starting dev Web.',
    );
  }
  const manifest = readJsonFile(manifestFile, 'plugin package.json');
  if (typeof manifest.name !== 'string' || manifest.name.trim() === '') {
    throw new CliError(`plugin ${manifestFile} has no valid "name"`);
  }
  if (!manifest.dsh || typeof manifest.dsh !== 'object') {
    throw new CliError(`plugin ${manifest.name} has no "dsh" section; it is not a DSH bundle`);
  }
  const patch = manifest.dsh.bundle?.patch;
  const patchFiles = typeof patch === 'string' ? [patch] : Array.isArray(patch) ? patch : [];
  if (patchFiles.length === 0 || patchFiles.some((file) => typeof file !== 'string')) {
    throw new CliError(`plugin ${manifest.name} has no valid dsh.bundle.patch; an installed bundle will not activate`);
  }
  const client = manifest.dsh.client;
  if (!client || typeof client !== 'object') {
    throw new CliError(`plugin ${manifest.name} has no dsh.client declaration; the Web client bundle will not load`);
  }
  if (client.platform !== 'web') {
    throw new CliError(`plugin ${manifest.name} declares dsh.client.platform=${JSON.stringify(client.platform)}; Web development needs "web"`);
  }

  const targets = [
    ['package.json', manifestFile],
    ...patchFiles.map((file) => [`dsh.bundle.patch (${file})`, path.resolve(pluginDir, file)]),
  ];
  const addExport = (label, target) => {
    if (!target) {
      throw new CliError(`plugin ${manifest.name} has no ${label} in package.json exports`);
    }
    targets.push([label, path.resolve(pluginDir, target)]);
  };
  addExport('host entry (".")', resolveExports(manifest, '.') ?? manifest.main);
  addExport('client entry ("./client")', resolveExports(manifest, './client'));
  addExport('tools entry ("./tools")', resolveExports(manifest, './tools'));

  const missing = [];
  for (const [label, file] of targets) {
    if (!isSameOrInside(pluginDir, file)) {
      throw new CliError(`plugin ${manifest.name} declares ${label} outside its package directory: ${file}`);
    }
    if (!existsSync(file)) {
      missing.push(`${label}: ${path.relative(pluginDir, file)}`);
    } else if (statSync(file).isDirectory()) {
      throw new CliError(`plugin ${manifest.name} ${label} points to a directory, not a file: ${file}`);
    }
  }
  if (missing.length > 0) {
    throw new CliError(
      `plugin files are not ready for ${manifest.name} at ${pluginDir}:\n`
      + missing.map((line) => `  - missing ${line}`).join('\n')
      + '\nBuild the host/client entries first (this repository currently expects index.js, tools.js, and a built client.js).',
    );
  }
  if (manifest.icon) {
    const iconFile = path.resolve(pluginDir, manifest.icon);
    if (!existsSync(iconFile)) {
      console.warn(`[dev-web] warning: declared icon is missing: ${iconFile}`);
    }
  }
  return {
    dir: pluginDir,
    manifest,
    name: manifest.name,
    patchFiles: patchFiles.map((file) => path.resolve(pluginDir, file)),
  };
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function processCommand(pid) {
  const result = spawnSync('ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  if (result.error || result.status !== 0) return '';
  return result.stdout.trim();
}

function processStartTime(pid) {
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8' });
  if (result.error || result.status !== 0) return null;
  return result.stdout.trim() || null;
}

export function matchesDevWeb(pid, marker, command, started) {
  if (!marker || marker.pid !== pid || !started || started !== marker.processStartedAt) return false;
  if (typeof marker.tmpDir !== 'string' || !path.isAbsolute(marker.tmpDir) || !Number.isInteger(marker.port)) return false;
  const args = ` web --patch ${path.join(marker.tmpDir, 'mock.patch.yml')} --no-open --port ${marker.port}`;
  if (!command.endsWith(args)) return false;
  const launcher = command.slice(0, -args.length);
  // Desktop execs its bundled CLI. npm can preserve the .bin symlink or
  // show the package entrypoint. Scope all three to our exact patch path.
  return /[\\/]dsh-desktop-host[\\/]lib[\\/]cli\.js$/.test(launcher)
    || /[\\/]@deepseek-ai[\\/]dsh[\\/]lib[\\/]bin\.js$/.test(launcher)
    || (typeof marker.dshBin === 'string' && path.isAbsolute(marker.dshBin)
      && (launcher === marker.dshBin || launcher.endsWith(' ' + marker.dshBin)));
}

function isOurDshWeb(pid, marker) {
  return matchesDevWeb(pid, marker, processCommand(pid), processStartTime(pid));
}

function readPid(tmpDir) {
  const file = path.join(tmpDir, 'web.pid');
  if (!existsSync(file)) return null;
  const raw = readFileSync(file, 'utf8').trim();
  const pid = Number(raw);
  return Number.isInteger(pid) && pid > 1 ? pid : NaN;
}

function readUrl(tmpDir) {
  const file = path.join(tmpDir, 'web.url');
  if (!existsSync(file)) return '';
  return readFileSync(file, 'utf8').trim();
}

function redact(text) {
  return String(text ?? '').replace(/token=[^&\s"'<>]+/gi, 'token=<redacted>');
}

function tail(text, lines = 60) {
  const all = String(text ?? '').replace(/\s+$/, '').split(/\r?\n/);
  return all.slice(-lines).join('\n');
}

function describeInstance(tmpDir) {
  const marker = readMarker(tmpDir, { allowMissing: true });
  let pid = readPid(tmpDir);
  let pidInvalid = false;
  if (Number.isNaN(pid)) {
    pid = null;
    pidInvalid = true;
  }
  const alive = pid !== null && isAlive(pid);
  const ours = alive && pid !== null && isOurDshWeb(pid, marker);
  return {
    marker,
    pid,
    pidInvalid,
    alive,
    ours,
    url: readUrl(tmpDir),
  };
}

function formatStatus(tmpDir, instance) {
  const lines = [
    `tmp dir:     ${tmpDir}`,
    `DSH_HOME:    ${path.join(tmpDir, 'home')}`,
    `log:         ${path.join(tmpDir, 'web.log')}`,
    `plugin:      ${instance.marker?.pluginName ?? '(unknown)'} (${instance.marker?.pluginDir ?? 'not recorded'})`,
  ];
  if (instance.pidInvalid) {
    lines.push('state:       invalid web.pid (no live lookup possible)');
  } else if (instance.pid === null) {
    lines.push('state:       stopped');
  } else if (instance.alive && !instance.ours) {
    lines.push(`state:       PID ${instance.pid} is alive but does not look like this script's DSH Web process`);
  } else if (instance.alive) {
    lines.push(`state:       running (pid ${instance.pid})`);
  } else {
    lines.push(`state:       stopped (stale pid ${instance.pid})`);
  }
  if (instance.url) lines.push(`URL:         ${instance.url}`);
  return lines.join('\n');
}

function runDsh(dshBin, args, { env, cwd, timeoutMs = 180_000 }) {
  const result = spawnSync(dshBin, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  if (result.error) {
    throw new CliError(
      `failed to run DSH CLI: ${result.error.message}\nCommand: dsh ${args.join(' ')}\n${tail(redact(stderr || stdout), 40)}`,
    );
  }
  if (result.status !== 0) {
    const detail = tail(redact(`${stdout}${stderr}`), 60);
    throw new CliError(
      `DSH command failed with exit ${result.status ?? result.signal}:\n  dsh ${args.join(' ')}\n${detail}`.trimEnd(),
    );
  }
  return { stdout, stderr };
}

function warningLines(result) {
  return `${result.stdout}\n${result.stderr}`
    .split(/\r?\n/)
    .filter((line) => /(^|\b)(warning|incompatible|skipping)\b/i.test(line));
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** The mock LLM must match the running DSH, so its version follows the CLI. */
function resolveMockPackage(dshBin, { env, cwd }) {
  let version = '';
  try {
    const { stdout } = runDsh(dshBin, ['--version'], { env, cwd, timeoutMs: 60_000 });
    version = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => SEMVER_PATTERN.test(line))
      .pop() ?? '';
  } catch {
    version = '';
  }
  return `${MOCK_PACKAGE_BASE}@${version || FALLBACK_MOCK_VERSION}`;
}

function isolatedEnv(homeDir) {
  const env = {
    ...process.env,
    DSH_HOME: homeDir,
    DSH_TELEMETRY_DISABLED: '1',
  };
  delete env.DSH_PROFILE;
  delete env.DSH_PROFILE_DIR;
  delete env.DSH_SESSION_ID;
  delete env.DSH_WEB_URL;
  return env;
}

async function start(options) {
  const normalized = normalizeStartOptions(options);
  const { tmpDir, pluginDir, dshBin, port, timeoutMs, mockReply } = normalized;
  const marker = readMarker(tmpDir, { allowMissing: true });

  if (marker) {
    const instance = describeInstance(tmpDir);
    if (instance.pidInvalid) {
      throw new CliError(`invalid web.pid in ${tmpDir}; inspect and remove it, or run cleanup`);
    }
    if (instance.alive && instance.ours) {
      console.log(`[dev-web] already running (pid ${instance.pid})`);
      if (instance.url) console.log(instance.url);
      console.log(`[dev-web] tmp dir: ${tmpDir}`);
      return;
    }
    if (instance.alive) {
      throw new CliError(
        `web.pid in ${tmpDir} points to PID ${instance.pid}, which is alive but is not this script's DSH Web process.\n`
        + 'Refusing to reuse or stop it. Inspect the process and remove the stale pid file manually, or use another --tmp-dir.',
      );
    }
    if (instance.pid !== null) {
      console.log(`[dev-web] removing stale pid ${instance.pid} from a previous run`);
      rmSync(path.join(tmpDir, 'web.pid'), { force: true });
    }
  }

  // Validate before creating or clearing anything, so a missing plugin never
  // destroys a previous temp state.
  const plugin = validatePlugin(pluginDir);

  prepareTmpDir(tmpDir);
  const homeDir = path.join(tmpDir, 'home');
  const workspaceDir = path.join(tmpDir, 'workspace');
  mkdirSync(workspaceDir, { recursive: true, mode: 0o700 });
  writeMarker(tmpDir, {
    createdAt: marker?.createdAt ?? new Date().toISOString(),
    pluginName: plugin.name,
    pluginDir: plugin.dir,
    dshBin,
    port,
  });

  const env = isolatedEnv(homeDir);
  const cwd = workspaceDir;

  console.log(`[dev-web] tmp dir: ${tmpDir}`);
  console.log(`[dev-web] initializing isolated DSH_HOME ${homeDir}`);
  runDsh(dshBin, ['web', '--help'], { env, cwd });

  const profileManifestFile = path.join(homeDir, 'profiles', 'web', 'package.json');
  if (!existsSync(profileManifestFile)) {
    throw new CliError(`temporary web profile was not initialized: ${profileManifestFile} is missing`);
  }

  const mockPackage = resolveMockPackage(dshBin, { env, cwd });
  console.log(`[dev-web] installing ${mockPackage} into the temporary profile`);
  const mockInstall = runDsh(dshBin, ['plugin', '--profile', 'web', 'add', mockPackage], { env, cwd });
  for (const line of warningLines(mockInstall)) {
    if (!/declares no dsh\.bundle/.test(line)) console.log(`[dev-web] ${line}`);
  }
  const mockDir = path.join(homeDir, 'profiles', 'web', 'node_modules', '@deepseek-ai', 'dsh-llm-mock');
  if (!existsSync(path.join(mockDir, 'package.json'))) {
    throw new CliError(`llm-mock was installed but its package directory is missing: ${mockDir}`);
  }

  console.log(`[dev-web] linking bundle ${plugin.name} from ${plugin.dir}`);
  const pluginInstall = runDsh(dshBin, ['plugin', '--profile', 'web', 'add', `link:${plugin.dir}`], { env, cwd });
  for (const line of warningLines(pluginInstall)) console.log(`[dev-web] ${line}`);

  const profileManifest = readJsonFile(profileManifestFile, 'temporary profile package.json');
  const bundles = profileManifest.dsh?.profile?.bundles;
  if (!Array.isArray(bundles) || !bundles.includes(plugin.name)) {
    throw new CliError(
      `bundle ${plugin.name} was installed but did not become active in the temporary web profile.\n`
      + `Inspect ${profileManifestFile} and the install output. The package must declare dsh.bundle.patch and satisfy the DSH runtime compatibility check.`,
    );
  }

  const mockPatchFile = path.join(tmpDir, 'mock.patch.yml');
  setPrivateFile(
    mockPatchFile,
    [
      '# Generated by scripts/dev-web.mjs for an isolated development profile.',
      '- insert:',
      '    - id: llm-mock',
      "      name: '@deepseek-ai/dsh-llm-mock'",
      '      config:',
      `        reply: ${JSON.stringify(mockReply)}`,
      '- id: agent-default-model',
      "  name: '@deepseek-ai/dsh-agent-default-model'",
      '  config:',
      '    provider: mock',
      '    model: mock',
      '',
    ].join('\n'),
  );

  const dump = runDsh(dshBin, ['web', '--patch', mockPatchFile, '--dump-config'], { env, cwd });
  if (!dump.stdout.includes(plugin.name)) {
    throw new CliError(
      `bundle ${plugin.name} is in dsh.profile.bundles but did not appear in --dump-config.\n`
      + 'The bundle layer may have been skipped (check compatibility and cordis.patch.yml).',
    );
  }
  if (!dump.stdout.includes('id: llm-mock') || !dump.stdout.includes('provider: mock')) {
    throw new CliError('the generated llm-mock overlay did not appear in --dump-config');
  }

  const logPath = path.join(tmpDir, 'web.log');
  const pidPath = path.join(tmpDir, 'web.pid');
  const urlPath = path.join(tmpDir, 'web.url');
  let spawnError;
  const exitInfo = { code: null, signal: null };
  const outFd = openSync(logPath, 'w', 0o600);
  let child;
  try {
    child = spawn(
      dshBin,
      ['web', '--patch', mockPatchFile, '--no-open', '--port', String(port)],
      {
        cwd,
        env,
        detached: true,
        stdio: ['ignore', outFd, outFd],
      },
    );
  } finally {
    closeSync(outFd);
  }
  child.on('error', (error) => { spawnError = error; });
  child.on('exit', (code, signal) => {
    exitInfo.code = code;
    exitInfo.signal = signal;
  });
  if (!child.pid) {
    throw new CliError(`failed to spawn DSH Web${spawnError ? `: ${spawnError.message}` : ''}`);
  }
  const pid = child.pid;
  setPrivateFile(pidPath, `${pid}\n`);
  child.unref();

  const readLog = () => (existsSync(logPath) ? readFileSync(logPath, 'utf8') : '');
  const logFailure = (message) => {
    const log = readLog();
    return new CliError(`${message}\n--- web.log (last 60 lines, tokens redacted) ---\n${tail(redact(log), 60)}\n--- end web.log ---\nLog: ${logPath}`);
  };

  let url = '';
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = readLog().match(/(?:^|\n)dsh web:\s+(https?:\/\/[^\s]+)/);
    if (match) {
      url = match[1];
      break;
    }
    if (spawnError) {
      try { rmSync(pidPath, { force: true }); } catch { /* best effort */ }
      throw logFailure(`failed to start DSH Web: ${spawnError.message}`);
    }
    if (exitInfo.code !== null || exitInfo.signal !== null) {
      try { rmSync(pidPath, { force: true }); } catch { /* best effort */ }
      const why = exitInfo.signal ? `signal ${exitInfo.signal}` : `exit ${exitInfo.code}`;
      throw logFailure(`DSH Web exited before printing its URL (${why})`);
    }
    await sleep(200);
  }
  if (!url) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
    try { rmSync(pidPath, { force: true }); } catch { /* best effort */ }
    throw logFailure(`timed out after ${timeoutMs / 1000}s waiting for DSH Web to print its URL`);
  }

  // Catch a process that prints its URL and dies immediately afterwards.
  await sleep(250);
  if (!isAlive(pid)) {
    try { rmSync(pidPath, { force: true }); } catch { /* best effort */ }
    throw logFailure('DSH Web exited immediately after printing its URL');
  }

  setPrivateFile(urlPath, `${url}\n`);
  writeMarker(tmpDir, {
    createdAt: marker?.createdAt ?? new Date().toISOString(),
    pluginName: plugin.name,
    pluginDir: plugin.dir,
    dshBin,
    port,
    pid,
    processStartedAt: processStartTime(pid),
    startedAt: new Date().toISOString(),
  });

  console.log(`[dev-web] isolated DSH Web is running (pid ${pid})`);
  console.log(url);
  console.log(`[dev-web] DSH_HOME: ${homeDir}`);
  console.log(`[dev-web] log: ${logPath}`);
  console.log(`[dev-web] verify: node scripts/dev-verify-web.mjs --url-file ${urlPath}`);
  console.log(`[dev-web] stop:   node scripts/dev-web.mjs stop --tmp-dir ${tmpDir}`);
  console.log(`[dev-web] clean:  node scripts/dev-web.mjs cleanup --tmp-dir ${tmpDir}`);
}

async function stopInstance(tmpDir, { quiet = false } = {}) {
  const marker = readMarker(tmpDir, { allowMissing: true });
  if (!marker) {
    if (!quiet) console.log(`[dev-web] no managed dev instance at ${tmpDir}`);
    return false;
  }
  const instance = describeInstance(tmpDir);
  if (instance.pidInvalid) {
    throw new CliError(`invalid web.pid at ${path.join(tmpDir, 'web.pid')}; inspect it before removing it`);
  }
  if (instance.pid === null) {
    if (!quiet) console.log('[dev-web] already stopped');
    return false;
  }
  if (!instance.alive) {
    rmSync(path.join(tmpDir, 'web.pid'), { force: true });
    rmSync(path.join(tmpDir, 'web.url'), { force: true });
    if (!quiet) console.log(`[dev-web] removed stale pid ${instance.pid}; instance was not running`);
    return false;
  }
  if (!instance.ours) {
    throw new CliError(
      `PID ${instance.pid} is alive but does not look like this script's DSH Web process; refusing to kill it.\n`
      + 'Inspect the process and remove the stale web.pid manually if appropriate.',
    );
  }

  const pid = instance.pid;
  try {
    process.kill(pid, 'SIGTERM');
  } catch (error) {
    if (error.code !== 'ESRCH') throw new CliError(`could not signal PID ${pid}: ${error.message}`);
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && isAlive(pid)) await sleep(200);
  if (isAlive(pid)) {
    if (!isOurDshWeb(pid, marker)) throw new CliError('The original DSH process changed; refusing to force-stop it');
    try {
      process.kill(pid, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') throw new CliError(`could not force-stop PID ${pid}: ${error.message}`);
    }
    await sleep(300);
  }
  if (isAlive(pid)) {
    throw new CliError(`PID ${pid} is still alive after SIGTERM and SIGKILL; inspect it manually`);
  }
  rmSync(path.join(tmpDir, 'web.pid'), { force: true });
  rmSync(path.join(tmpDir, 'web.url'), { force: true });
  writeMarker(tmpDir, {
    ...marker,
    pid: null,
    processStartedAt: null,
    stoppedAt: new Date().toISOString(),
  });
  if (!quiet) console.log(`[dev-web] stopped pid ${pid}; DSH_HOME, logs, and marker are kept at ${tmpDir}`);
  return true;
}

async function stop(options) {
  const tmpDir = assertSafeTmpDir(options.tmpDir);
  if (!existsSync(tmpDir)) {
    console.log(`[dev-web] no managed dev instance at ${tmpDir}`);
    return;
  }
  await stopInstance(tmpDir);
}

async function status(options) {
  const tmpDir = assertSafeTmpDir(options.tmpDir);
  if (!existsSync(tmpDir)) {
    console.log(`[dev-web] no managed dev instance at ${tmpDir}`);
    return;
  }
  const marker = readMarker(tmpDir, { allowMissing: true });
  if (!marker) {
    console.log(`[dev-web] no managed dev instance at ${tmpDir} (directory has no marker)`);
    return;
  }
  console.log(formatStatus(tmpDir, describeInstance(tmpDir)));
}

async function urlCommand(options) {
  const tmpDir = assertSafeTmpDir(options.tmpDir);
  const marker = readMarker(tmpDir, { allowMissing: true });
  if (!marker) throw new CliError(`no managed dev instance at ${tmpDir}`);
  const instance = describeInstance(tmpDir);
  if (!instance.alive || !instance.ours) {
    throw new CliError('the isolated dev instance is not running');
  }
  if (!instance.url) throw new CliError('the running dev instance has no recorded URL');
  process.stdout.write(`${instance.url}\n`);
}

async function cleanup(options) {
  const tmpDir = assertSafeTmpDir(options.tmpDir);
  if (!existsSync(tmpDir)) {
    console.log(`[dev-web] nothing to clean at ${tmpDir}`);
    return;
  }
  const marker = readMarker(tmpDir, { allowMissing: true });
  if (!marker) {
    throw new CliError(
      `refusing to clean ${tmpDir}: it has no ${MARKER_NAME} marker and was not created by this script`,
    );
  }
  await stopInstance(tmpDir, { quiet: true });
  removeOwnedEntries(tmpDir);
  rmSync(markerPath(tmpDir), { force: true });
  try {
    rmdirSync(tmpDir);
    console.log(`[dev-web] removed temporary directory ${tmpDir}`);
  } catch (error) {
    if (error.code === 'ENOTEMPTY' || error.code === 'EEXIST') {
      console.log(`[dev-web] removed generated files from ${tmpDir}, but kept the directory because other files remain`);
    } else if (error.code === 'ENOENT') {
      console.log(`[dev-web] removed temporary directory ${tmpDir}`);
    } else {
      throw new CliError(`generated files were removed, but ${tmpDir} could not be removed: ${error.message}`);
    }
  }
}

async function main() {
  let parsed;
  try {
    parsed = parseArgv(process.argv.slice(2));
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`[dev-web] error: ${error.message}`);
      console.error('Run: node scripts/dev-web.mjs --help');
      process.exitCode = 1;
      return;
    }
    throw error;
  }
  if (parsed.command === 'help') {
    console.log(HELP);
    return;
  }
  try {
    switch (parsed.command) {
      case 'start': await start(parsed.options); break;
      case 'stop': await stop(parsed.options); break;
      case 'status': await status(parsed.options); break;
      case 'url': await urlCommand(parsed.options); break;
      case 'cleanup': await cleanup(parsed.options); break;
      default: throw new CliError(`unknown command ${parsed.command}`);
    }
  } catch (error) {
    if (error instanceof CliError) {
      console.error(`[dev-web] error: ${error.message}`);
      process.exitCode = 1;
      return;
    }
    console.error(error?.stack ?? String(error));
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) await main();
