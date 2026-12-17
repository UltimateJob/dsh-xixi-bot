#!/usr/bin/env node
/**
 * Minimal authenticated Web check for an isolated DSH development instance.
 *
 * It uses the launch token URL (which contains a process credential), follows
 * the login redirect with a cookie jar kept in memory, reads the authenticated
 * page's window.__DSH_BOOT__ graph, and verifies that a plugin id is present.
 * It then fetches the plugin's client bundle through the same authenticated
 * origin. No browser is required; open the same URL in a browser for UI checks.
 *
 * This file is a skeleton for later UI acceptance tooling. The token URL is
 * never printed by this script.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELP = `Usage:
  node scripts/dev-verify-web.mjs --url-file <path> [options]
  node scripts/dev-verify-web.mjs --url <authenticated-url> [options]
  node scripts/dev-verify-web.mjs <authenticated-url> [options]

Options:
  --url <url>           Authenticated DSH launch URL (contains ?token=...).
  --url-file <path>     File containing the launch URL, for example the
                        <tmp-dir>/web.url written by scripts/dev-web.mjs.
  --plugin-name <id>    Client graph entry id to require. Default: dsh-xixi-bot.
  --timeout <seconds>   Per-request timeout. Default 30.
  --html-out <path>     Save the authenticated HTML shell for later inspection.
  -h, --help            Show this help.

Exit code 0 means the plugin id was found in __DSH_BOOT__, its client bundle
answered with HTTP 200, and (unless --html-out is used) the page was readable.
`;

class CliError extends Error {}

function usageError(message) {
  throw new CliError(message);
}

function redact(text) {
  return String(text ?? '').replace(/token=[^&\s"'<>]+/gi, 'token=<redacted>');
}

function extractSetCookies(headers) {
  if (typeof headers.getSetCookie === 'function') return headers.getSetCookie();
  const raw = headers.get('set-cookie');
  return raw ? [raw] : [];
}

function mergeCookies(current, headers) {
  const jar = new Map();
  for (const pair of String(current ?? '').split('; ')) {
    if (!pair) continue;
    const equals = pair.indexOf('=');
    if (equals > 0) jar.set(pair.slice(0, equals), pair.slice(equals + 1));
  }
  for (const raw of extractSetCookies(headers)) {
    const pair = raw.split(';', 1)[0];
    const equals = pair.indexOf('=');
    if (equals > 0) jar.set(pair.slice(0, equals), pair.slice(equals + 1));
  }
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

/**
 * Fetch the launch URL, follow its login redirect, and return the authenticated
 * shell HTML plus the in-memory cookie header.
 * @param {string} launchUrl Tokenized DSH Web URL.
 * @param {{timeoutMs?: number}} [options]
 * @returns {Promise<{url: string, html: string, cookieHeader: string, status: number}>}
 */
export async function loginAndFetchHtml(launchUrl, { timeoutMs = 30_000 } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let currentUrl = launchUrl;
  let cookieHeader = '';
  let response = await fetch(currentUrl, { redirect: 'manual', signal });

  for (let hop = 0; hop < 8; hop += 1) {
    cookieHeader = mergeCookies(cookieHeader, response.headers);
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) break;
    const next = new URL(location, currentUrl).href;
    await response.body?.cancel();
    currentUrl = next;
    response = await fetch(currentUrl, {
      redirect: 'manual',
      signal,
      headers: cookieHeader ? { cookie: cookieHeader } : undefined,
    });
  }

  const html = await response.text();
  if (response.status < 200 || response.status >= 300) {
    throw new CliError(
      `authenticated request failed with HTTP ${response.status}\n`
      + 'The temporary Web process may have stopped, or its launch token may be invalid. Start a new instance with scripts/dev-web.mjs.',
    );
  }
  return { url: currentUrl, html, cookieHeader, status: response.status };
}

/**
 * Extract and parse window.__DSH_BOOT__ from an authenticated DSH Web shell.
 * @param {string} html
 * @returns {{rev?: string, release?: object, entries: Array<{id: string, url?: string, rev?: string}>}}
 */
export function parseBootGraph(html) {
  if (typeof html !== 'string') throw new CliError('page HTML is not a string');
  const marker = /globalThis\[["']__DSH_BOOT__["']\]\s*=/.exec(html);
  if (!marker) {
    throw new CliError(
      'the authenticated page does not contain globalThis["__DSH_BOOT__"].\n'
      + 'Check that the URL is the DSH Web launch URL, that the temporary instance is running, and that login succeeded.',
    );
  }
  const start = marker.index + marker[0].length;
  const end = html.indexOf('</script>', start);
  if (end < 0) throw new CliError('found __DSH_BOOT__ but no closing script tag');
  let jsonText = html.slice(start, end).trim();
  if (jsonText.endsWith(';')) jsonText = jsonText.slice(0, -1).trimEnd();
  let boot;
  try {
    boot = JSON.parse(jsonText);
  } catch (error) {
    throw new CliError(`could not parse __DSH_BOOT__ JSON: ${error.message}`);
  }
  if (!boot || typeof boot !== 'object' || !Array.isArray(boot.entries)) {
    throw new CliError('__DSH_BOOT__ has no entries array');
  }
  return boot;
}

/**
 * Verify that a plugin id is in the authenticated client graph and that its
 * client bundle is served. Throws CliError on a definitive failure.
 * @param {{url: string, pluginName?: string, timeoutMs?: number, htmlOut?: string}} options
 */
export async function verifyWebClientGraph({
  url,
  pluginName = 'dsh-xixi-bot',
  timeoutMs = 30_000,
  htmlOut,
}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new CliError('the launch URL is not a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CliError(`unsupported URL protocol ${parsed.protocol}`);
  }
  const login = await loginAndFetchHtml(url, { timeoutMs });
  const boot = parseBootGraph(login.html);
  if (htmlOut) {
    mkdirSync(path.dirname(path.resolve(htmlOut)), { recursive: true });
    writeFileSync(htmlOut, login.html);
  }
  const entry = boot.entries.find((candidate) => candidate && candidate.id === pluginName);
  const result = {
    origin: new URL(login.url).origin,
    finalUrl: login.url,
    entries: boot.entries.length,
    release: boot.release,
    pluginName,
    entry: entry ?? null,
    bundle: null,
    ok: false,
  };
  if (!entry) {
    const ids = boot.entries.map((candidate) => candidate?.id).filter(Boolean);
    const close = ids.filter((id) => /personal|bot/i.test(id)).slice(0, 20);
    result.availableIds = ids.slice(0, 30);
    const hint = close.length > 0 ? `\nRelated ids in the graph: ${close.join(', ')}` : '';
    throw new CliError(
      `plugin "${pluginName}" is not in __DSH_BOOT__ (${boot.entries.length} entries).${hint}\n`
      + 'Check that the bundle was linked into this temporary profile, that its client entry is built, and that the instance was started after the build. '
      + 'Host/client activation errors appear in <tmp-dir>/web.log and the browser console.',
    );
  }

  if (typeof entry.url !== 'string' || entry.url.trim() === '') {
    throw new CliError(`client graph entry "${pluginName}" has no bundle url`);
  }
  const bundleUrl = new URL(entry.url, login.url);
  const response = await fetch(bundleUrl, {
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
    headers: login.cookieHeader ? { cookie: login.cookieHeader } : undefined,
  });
  const body = await response.text();
  result.bundle = {
    status: response.status,
    contentType: response.headers.get('content-type'),
    bytes: body.length,
    mentionsPluginId: body.includes(pluginName),
    hasModuleLoader: body.includes('__ModuleLoader__'),
  };
  if (!response.ok) {
    throw new CliError(
      `client bundle for "${pluginName}" returned HTTP ${response.status} (${entry.url}).\n`
      + 'The bundle may have been removed while the graph still points at an old revision. Rebuild and restart the dev instance.',
    );
  }
  result.ok = true;
  return result;
}

function parseArgv(argv) {
  const options = {
    url: undefined,
    urlFile: undefined,
    pluginName: 'dsh-xixi-bot',
    timeoutSeconds: '30',
    htmlOut: undefined,
  };
  let positional;
  let index = 0;
  const take = (flag) => {
    const value = argv[index];
    if (value === undefined) usageError(`${flag} needs a value`);
    index += 1;
    return value;
  };
  while (index < argv.length) {
    const raw = argv[index];
    index += 1;
    if (raw === '-h' || raw === '--help') return { help: true, options };
    if (!raw.startsWith('-')) {
      if (positional !== undefined) usageError(`Unexpected extra argument ${JSON.stringify(raw)}`);
      positional = raw;
      continue;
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
      case '--url': options.url = value(); break;
      case '--url-file': options.urlFile = value(); break;
      case '--plugin-name': options.pluginName = value(); break;
      case '--timeout': options.timeoutSeconds = value(); break;
      case '--html-out': options.htmlOut = value(); break;
      default: usageError(`unknown option ${JSON.stringify(raw)} (try --help)`);
    }
  }
  if (positional !== undefined) {
    if (options.url !== undefined || options.urlFile !== undefined) {
      usageError('pass the URL either positionally or with --url/--url-file, not both');
    }
    options.url = positional;
  }
  if (options.url !== undefined && options.urlFile !== undefined) {
    usageError('--url and --url-file are mutually exclusive');
  }
  return { help: false, options };
}

async function main() {
  let parsed;
  try {
    parsed = parseArgv(process.argv.slice(2));
  } catch (error) {
    console.error(`[verify-web] error: ${error.message}`);
    console.error('Run: node scripts/dev-verify-web.mjs --help');
    process.exitCode = 1;
    return;
  }
  if (parsed.help) {
    console.log(HELP);
    return;
  }
  const { options } = parsed;
  try {
    let url = options.url;
    if (!url && options.urlFile) {
      try {
        url = readFileSync(options.urlFile, 'utf8').trim();
      } catch (error) {
        throw new CliError(`cannot read --url-file ${options.urlFile}: ${error.message}`);
      }
    }
    if (!url) usageError('missing URL; pass --url-file <path>, --url <url>, or a positional URL');
    if (typeof options.pluginName !== 'string' || options.pluginName.trim() === '') {
      usageError('--plugin-name must be non-empty');
    }
    const timeoutSeconds = Number(options.timeoutSeconds);
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0 || timeoutSeconds > 600) {
      usageError(`--timeout must be positive seconds (got ${JSON.stringify(options.timeoutSeconds)})`);
    }
    const result = await verifyWebClientGraph({
      url,
      pluginName: options.pluginName,
      timeoutMs: Math.round(timeoutSeconds * 1000),
      htmlOut: options.htmlOut,
    });
    console.log(`[verify-web] authenticated origin: ${result.origin}`);
    console.log(`[verify-web] client graph entries: ${result.entries}`);
    console.log(`[verify-web] found plugin: ${result.pluginName} rev=${result.entry.rev ?? '(none)'} url=${result.entry.url}`);
    console.log(`[verify-web] bundle: HTTP ${result.bundle.status}, ${result.bundle.contentType ?? 'unknown content-type'}, ${result.bundle.bytes} bytes`);
    if (!result.bundle.mentionsPluginId) {
      console.log('[verify-web] note: bundle body does not contain the literal plugin id; the graph entry still matched');
    }
    console.log('[verify-web] OK');
  } catch (error) {
    const message = error instanceof CliError ? error.message : (error?.stack ?? String(error));
    console.error(`[verify-web] error: ${redact(message)}`);
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();
