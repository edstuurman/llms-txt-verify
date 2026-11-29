import fs from 'node:fs';
import path from 'node:path';
import { parseLlmsTxt } from './parser.js';
import { estimateTokens, countBytes, countLines, getTextMetrics } from './tokens.js';

export { parseLlmsTxt, estimateTokens, countBytes, countLines, getTextMetrics };

const CANONICAL_LINK_RE = /<link\b([^>]*\brel\s*=\s*(?:"canonical"|'canonical'|canonical)[^>]*)>/i;
const HREF_ATTR_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const ROBOTS_LLMS_REF_RE = /\/llms\.txt\b/i;
const ROBOTS_DISALLOW_RE = /^\s*disallow\s*:/i;

/**
 * Normalize an origin/base URL string.
 * @param {string | null | undefined} value
 * @returns {string | null}
 */
function normalizeBaseUrl(value) {
  if (!value || typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`baseUrl must use http:// or https:// (received "${value}").`);
  }
  return parsed.origin;
}

/**
 * Safely extract an HTTP(S) origin without throwing on malformed URLs.
 * @param {string | null | undefined} value
 * @returns {string | null}
 */
function safeOrigin(value) {
  try {
    return value ? new URL(value).origin : null;
  } catch {
    return null;
  }
}

/**
 * Attempt to extract `<link rel="canonical" href="...">` origin from index.html.
 * @param {string} distDir
 * @returns {string | null}
 */
function inferBaseUrlFromIndexHtml(distDir) {
  const indexPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    return null;
  }
  let html;
  try {
    const stat = fs.statSync(indexPath);
    if (!stat.isFile()) return null;
    html = fs.readFileSync(indexPath, 'utf8');
  } catch {
    return null;
  }

  const linkMatch = html.match(CANONICAL_LINK_RE);
  if (!linkMatch) {
    return null;
  }
  const hrefMatch = linkMatch[1].match(HREF_ATTR_RE);
  const href = hrefMatch ? (hrefMatch[1] ?? hrefMatch[2] ?? hrefMatch[3] ?? '').trim() : '';
  if (!href) {
    return null;
  }
  try {
    const parsed = new URL(href);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Infer majority HTTP(S) origin from parsed llms.txt links.
 * @param {Array<{ url: string }>} links
 * @returns {string | null}
 */
function inferBaseUrlFromLinks(links) {
  const counts = new Map();
  for (const link of links) {
    if (!/^https?:\/\//i.test(link.url)) {
      continue;
    }
    try {
      const origin = new URL(link.url).origin;
      counts.set(origin, (counts.get(origin) ?? 0) + 1);
    } catch {
      // Ignore malformed URLs
    }
  }

  let bestOrigin = null;
  let bestCount = 0;
  for (const [origin, count] of counts.entries()) {
    if (count > bestCount) {
      bestOrigin = origin;
      bestCount = count;
    }
  }
  return bestOrigin;
}

/**
 * Check whether a file path exists and is a regular file.
 * @param {string} filePath
 * @returns {boolean}
 */
function isRegularFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Resolve a local URL pathname within distDir and verify a target file exists.
 * Checks exact file, `<path>/index.html`, and `<path>.html` fallback.
 * @param {string} distRoot
 * @param {string} pathname
 * @returns {boolean}
 */
function localTargetExists(distRoot, pathname) {
  let decodedPath = pathname;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    decodedPath = pathname;
  }

  const rel = decodedPath.replace(/^\/+/, '');
  const isWithinRoot = (candidate) =>
    candidate === distRoot || candidate.startsWith(`${distRoot}${path.sep}`);

  if (rel === '' || decodedPath.endsWith('/')) {
    const indexCandidate = path.resolve(distRoot, rel, 'index.html');
    return isWithinRoot(indexCandidate) && isRegularFile(indexCandidate);
  }

  const candidates = [
    path.resolve(distRoot, rel),
    path.resolve(distRoot, rel, 'index.html'),
    path.resolve(distRoot, `${rel}.html`),
  ];

  for (const candidate of candidates) {
    if (isWithinRoot(candidate) && isRegularFile(candidate)) {
      return true;
    }
  }
  return false;
}

/**
 * Execute fetch with an AbortController timeout and clean up timer.
 * @param {string} url
 * @param {RequestInit} init
 * @param {number} timeoutMs
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<Response>}
 */
async function fetchWithTimeout(url, init, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Drain/cancel response body so underlying HTTP connections can close cleanly.
 * @param {Response | null | undefined} res
 */
async function discardBody(res) {
  try {
    if (res?.body && typeof res.body.cancel === 'function') {
      await res.body.cancel();
    }
  } catch {
    // Ignore stream cancellation errors
  }
}

/**
 * Verify a remote HTTP(S) URL via HEAD with GET fallback on 405 or 501.
 * @param {string} targetUrl
 * @param {number} timeoutMs
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<{ ok: boolean, status?: number, method: string, error?: string }>}
 */
async function checkRemoteUrl(targetUrl, timeoutMs, fetchImpl) {
  const headers = { 'user-agent': 'llms-txt-verify/1.0.0' };
  let res;
  try {
    res = await fetchWithTimeout(
      targetUrl,
      { method: 'HEAD', redirect: 'follow', headers },
      timeoutMs,
      fetchImpl,
    );

    if (res.status === 405 || res.status === 501) {
      await discardBody(res);
      res = await fetchWithTimeout(
        targetUrl,
        { method: 'GET', redirect: 'follow', headers },
        timeoutMs,
        fetchImpl,
      );
      await discardBody(res);
      return {
        ok: res.ok,
        status: res.status,
        method: 'GET',
        error: res.ok ? undefined : `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`,
      };
    }

    await discardBody(res);
    return {
      ok: res.ok,
      status: res.status,
      method: 'HEAD',
      error: res.ok ? undefined : `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`,
    };
  } catch (err) {
    await discardBody(res);
    const message = err?.name === 'AbortError'
      ? `Request timed out after ${timeoutMs}ms`
      : (err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      method: 'HEAD',
      error: message,
    };
  }
}

/**
 * Fetch a remote UTF-8 text resource.
 * @param {string} targetUrl
 * @param {number} timeoutMs
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<{ ok: boolean, status?: number, text?: string, error?: string }>}
 */
async function fetchRemoteText(targetUrl, timeoutMs, fetchImpl) {
  let res;
  try {
    res = await fetchWithTimeout(
      targetUrl,
      { method: 'GET', redirect: 'follow', headers: { 'user-agent': 'llms-txt-verify/1.0.0' } },
      timeoutMs,
      fetchImpl,
    );
    if (!res.ok) {
      await discardBody(res);
      return {
        ok: false,
        status: res.status,
        error: `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''}`,
      };
    }
    const text = await res.text();
    return { ok: true, status: res.status, text };
  } catch (err) {
    await discardBody(res);
    const message = err?.name === 'AbortError'
      ? `Request timed out after ${timeoutMs}ms`
      : (err instanceof Error ? err.message : String(err));
    return { ok: false, error: message };
  }
}

/**
 * Run async tasks over an array with bounded concurrency.
 * @template T, R
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
async function mapWithConcurrency(items, concurrency, worker) {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx]);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

/**
 * Verify llms.txt and optional companion files against the llmstxt.org specification.
 * @param {{
 *   distDir?: string,
 *   file?: string,
 *   url?: string,
 *   baseUrl?: string,
 *   checkLocal?: boolean,
 *   checkRemote?: boolean,
 *   strictDuplicates?: boolean,
 *   requireBlockquote?: boolean,
 *   requireFull?: boolean,
 *   requireJson?: boolean,
 *   requireRobotsRef?: boolean,
 *   maxTokens?: number,
 *   maxFullTokens?: number,
 *   timeoutMs?: number,
 *   concurrency?: number,
 *   fetchImpl?: typeof fetch,
 * }} [options]
 */
export async function verifyLlmsTxt(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 10000;
  const concurrency = Number.isFinite(options.concurrency) && options.concurrency > 0 ? Math.floor(options.concurrency) : 8;
  const strictDuplicates = Boolean(options.strictDuplicates);
  const requireBlockquote = Boolean(options.requireBlockquote);
  const requireFull = Boolean(options.requireFull);
  const requireJson = Boolean(options.requireJson);
  const requireRobotsRef = Boolean(options.requireRobotsRef);
  const maxTokens = options.maxTokens !== undefined && options.maxTokens !== null ? Number(options.maxTokens) : null;
  const maxFullTokens = options.maxFullTokens !== undefined && options.maxFullTokens !== null ? Number(options.maxFullTokens) : null;

  if (maxTokens !== null && (!Number.isFinite(maxTokens) || maxTokens < 0)) {
    throw new Error('maxTokens must be a non-negative number.');
  }
  if (maxFullTokens !== null && (!Number.isFinite(maxFullTokens) || maxFullTokens < 0)) {
    throw new Error('maxFullTokens must be a non-negative number.');
  }

  const hasDist = Boolean(options.distDir);
  const hasFile = Boolean(options.file);
  const hasUrl = Boolean(options.url);

  const distDir = hasDist ? path.resolve(options.distDir) : (!hasFile && !hasUrl ? path.resolve('./dist') : null);
  const filePath = hasFile ? path.resolve(options.file) : (distDir ? path.join(distDir, 'llms.txt') : null);
  const sourceType = hasUrl && !hasDist && !hasFile ? 'url' : (hasFile ? 'file' : 'dist');

  const checkLocal = options.checkLocal ?? Boolean(distDir);
  const checkRemote = options.checkRemote ?? (sourceType === 'url');

  const explicitBaseUrl = normalizeBaseUrl(options.baseUrl);
  const errors = [];
  const warnings = [];

  let llmsText = '';
  let sourceUrl = hasUrl ? options.url : undefined;

  // 1. Load primary llms.txt content
  if (sourceType === 'url') {
    if (typeof fetchImpl !== 'function') {
      throw new Error('A fetch implementation is required for remote verification.');
    }
    const fetched = await fetchRemoteText(options.url, timeoutMs, fetchImpl);
    if (!fetched.ok) {
      errors.push({
        level: 'error',
        code: 'FETCH_LLMS_TXT_FAILED',
        message: `Failed to fetch ${options.url}: ${fetched.error}`,
        url: options.url,
      });
      return {
        ok: false,
        source: { type: 'url', url: options.url, baseUrl: explicitBaseUrl ?? safeOrigin(options.url) },
        parsed: null,
        metrics: { bytes: 0, chars: 0, lines: 0, tokens: 0 },
        checks: {
          spec: { ok: false },
          localLinks: { enabled: false, checked: 0, passed: 0, external: 0, failed: 0, failures: [] },
          remoteLinks: { enabled: checkRemote, checked: 0, passed: 0, skipped: 0, failed: 0, failures: [] },
          companions: {
            llmsFull: { checked: false, ok: true },
            llmsJson: { checked: false, ok: true },
            robotsTxt: { checked: false, ok: true },
          },
          budgets: { maxTokens, maxFullTokens },
        },
        errors,
        warnings,
      };
    }
    llmsText = fetched.text ?? '';
  } else {
    if (!isRegularFile(filePath)) {
      const msg = distDir && !hasFile
        ? `Missing llms.txt in build directory: ${filePath}`
        : `llms.txt file not found: ${filePath}`;
      errors.push({
        level: 'error',
        code: 'MISSING_LLMS_TXT',
        message: msg,
      });
      return {
        ok: false,
        source: {
          type: sourceType,
          path: filePath,
          distDir: distDir ?? undefined,
          baseUrl: explicitBaseUrl ?? (distDir ? inferBaseUrlFromIndexHtml(distDir) : null),
        },
        parsed: null,
        metrics: { bytes: 0, chars: 0, lines: 0, tokens: 0 },
        checks: {
          spec: { ok: false },
          localLinks: { enabled: checkLocal, checked: 0, passed: 0, external: 0, failed: 0, failures: [] },
          remoteLinks: { enabled: checkRemote, checked: 0, passed: 0, skipped: 0, failed: 0, failures: [] },
          companions: {
            llmsFull: { checked: false, ok: true },
            llmsJson: { checked: false, ok: true },
            robotsTxt: { checked: false, ok: true },
          },
          budgets: { maxTokens, maxFullTokens },
        },
        errors,
        warnings,
      };
    }
    llmsText = fs.readFileSync(filePath, 'utf8');
  }

  // 2. Parse & validate llms.txt spec
  const parsed = parseLlmsTxt(llmsText, { strictDuplicates });
  errors.push(...parsed.errors);
  warnings.push(...parsed.warnings);

  const metrics = getTextMetrics(llmsText);

  // 3. Auto-infer baseUrl if omitted
  let resolvedBaseUrl = explicitBaseUrl;
  if (!resolvedBaseUrl) {
    if (distDir) {
      resolvedBaseUrl = inferBaseUrlFromIndexHtml(distDir) ?? inferBaseUrlFromLinks(parsed.links);
    } else if (sourceType === 'url' && sourceUrl) {
      resolvedBaseUrl = safeOrigin(sourceUrl);
    } else {
      resolvedBaseUrl = inferBaseUrlFromLinks(parsed.links);
    }
  }

  // 4. Optional blockquote requirement & token budget
  if (requireBlockquote && !parsed.hasBlockquote) {
    errors.push({
      level: 'error',
      code: 'MISSING_BLOCKQUOTE',
      message: 'Required `> blockquote` summary following `# Title` is missing.',
      line: 1,
    });
  }

  if (maxTokens !== null && metrics.tokens > maxTokens) {
    errors.push({
      level: 'error',
      code: 'MAX_TOKENS_EXCEEDED',
      message: `llms.txt estimated tokens (${metrics.tokens}) exceed maxTokens budget (${maxTokens}).`,
    });
  }

  // 5. Local link verification (distDir)
  const localLinksReport = {
    enabled: Boolean(checkLocal && distDir),
    checked: 0,
    passed: 0,
    external: 0,
    failed: 0,
    failures: [],
  };

  if (localLinksReport.enabled && distDir) {
    const distRoot = path.resolve(distDir);
    for (const link of parsed.links) {
      const urlErrorsOnLine = parsed.errors.some(
        (e) => e.line === link.line && e.url === link.url && e.code !== 'DUPLICATE_URL',
      );
      if (urlErrorsOnLine) {
        continue;
      }

      let localPathname = null;
      if (/^https?:\/\//i.test(link.url)) {
        try {
          const parsedUrl = new URL(link.url);
          if (resolvedBaseUrl && parsedUrl.origin === resolvedBaseUrl) {
            localPathname = parsedUrl.pathname;
          } else {
            localLinksReport.external += 1;
            continue;
          }
        } catch {
          continue;
        }
      } else {
        try {
          const resolvedRel = new URL(link.url, 'https://local.invalid/');
          localPathname = resolvedRel.pathname;
        } catch {
          continue;
        }
      }

      localLinksReport.checked += 1;
      if (localTargetExists(distRoot, localPathname)) {
        localLinksReport.passed += 1;
      } else {
        localLinksReport.failed += 1;
        const message = `Broken local link "${link.url}" at line ${link.line}: target does not exist in ${distDir}.`;
        localLinksReport.failures.push({
          url: link.url,
          line: link.line,
          pathname: localPathname,
          message,
        });
        errors.push({
          level: 'error',
          code: 'BROKEN_LOCAL_LINK',
          message,
          line: link.line,
          url: link.url,
        });
      }
    }
  }

  // 6. Remote link verification (HEAD with GET fallback on 405/501)
  const remoteLinksReport = {
    enabled: Boolean(checkRemote),
    checked: 0,
    passed: 0,
    skipped: 0,
    failed: 0,
    failures: [],
  };

  if (remoteLinksReport.enabled) {
    if (typeof fetchImpl !== 'function') {
      throw new Error('A fetch implementation is required when checkRemote is enabled.');
    }

    const remoteTargets = new Map();
    const resolveBase = sourceUrl || (resolvedBaseUrl ? `${resolvedBaseUrl}/` : null);

    for (const link of parsed.links) {
      const urlErrorsOnLine = parsed.errors.some(
        (e) => e.line === link.line && e.url === link.url && e.code !== 'DUPLICATE_URL',
      );
      if (urlErrorsOnLine) {
        continue;
      }

      let targetHref = null;
      if (/^https?:\/\//i.test(link.url)) {
        targetHref = link.url;
      } else if (resolveBase) {
        try {
          targetHref = new URL(link.url, resolveBase).href;
        } catch {
          targetHref = null;
        }
      }

      if (!targetHref) {
        remoteLinksReport.skipped += 1;
        continue;
      }

      const existing = remoteTargets.get(targetHref);
      if (existing) {
        existing.lines.push(link.line);
      } else {
        remoteTargets.set(targetHref, { targetUrl: targetHref, originalUrl: link.url, lines: [link.line] });
      }
    }

    const entries = Array.from(remoteTargets.values());
    const outcomes = await mapWithConcurrency(entries, concurrency, async (entry) => {
      const check = await checkRemoteUrl(entry.targetUrl, timeoutMs, fetchImpl);
      return { entry, check };
    });

    remoteLinksReport.checked = entries.length;
    for (const { entry, check } of outcomes) {
      if (check.ok) {
        remoteLinksReport.passed += 1;
      } else {
        remoteLinksReport.failed += 1;
        const message = `Remote link "${entry.targetUrl}" failed (${check.error}) at line ${entry.lines.join(', ')}.`;
        remoteLinksReport.failures.push({
          url: entry.targetUrl,
          lines: entry.lines,
          status: check.status,
          error: check.error,
          message,
        });
        errors.push({
          level: 'error',
          code: 'BROKEN_REMOTE_LINK',
          message,
          line: entry.lines[0],
          url: entry.targetUrl,
        });
      }
    }
  }

  // 7. Companion file checks (llms-full.txt, llms.json, robots.txt)
  const localRootDir = distDir ?? (filePath ? path.dirname(filePath) : null);
  const companions = {
    llmsFull: { checked: false, ok: true },
    llmsJson: { checked: false, ok: true },
    robotsTxt: { checked: false, ok: true },
  };

  // 7a. llms-full.txt
  const shouldCheckFull = requireFull || maxFullTokens !== null;
  if (shouldCheckFull) {
    companions.llmsFull.checked = true;
    let fullText = null;
    let fetchError = null;

    if (sourceType === 'url') {
      const fullUrl = new URL('llms-full.txt', sourceUrl).href;
      const fetched = await fetchRemoteText(fullUrl, timeoutMs, fetchImpl);
      if (fetched.ok) {
        fullText = fetched.text ?? '';
      } else {
        fetchError = `Failed to fetch ${fullUrl}: ${fetched.error}`;
      }
    } else if (localRootDir) {
      const fullPath = path.join(localRootDir, 'llms-full.txt');
      if (isRegularFile(fullPath)) {
        fullText = fs.readFileSync(fullPath, 'utf8');
      } else {
        fetchError = `Missing companion file: ${fullPath}`;
      }
    }

    if (fetchError !== null) {
      if (requireFull) {
        companions.llmsFull.ok = false;
        companions.llmsFull.error = fetchError;
        errors.push({
          level: 'error',
          code: 'MISSING_LLMS_FULL',
          message: fetchError,
        });
      }
    } else if (fullText !== null) {
      if (fullText.trim().length === 0) {
        if (requireFull) {
          companions.llmsFull.ok = false;
          companions.llmsFull.error = 'llms-full.txt exists but is empty.';
          errors.push({
            level: 'error',
            code: 'EMPTY_LLMS_FULL',
            message: 'llms-full.txt exists but is empty.',
          });
        }
      } else {
        const fullMetrics = getTextMetrics(fullText);
        metrics.fullBytes = fullMetrics.bytes;
        metrics.fullLines = fullMetrics.lines;
        metrics.fullTokens = fullMetrics.tokens;
        companions.llmsFull.bytes = fullMetrics.bytes;
        companions.llmsFull.lines = fullMetrics.lines;
        companions.llmsFull.tokens = fullMetrics.tokens;

        if (maxFullTokens !== null && fullMetrics.tokens > maxFullTokens) {
          companions.llmsFull.ok = false;
          const msg = `llms-full.txt estimated tokens (${fullMetrics.tokens}) exceed maxFullTokens budget (${maxFullTokens}).`;
          companions.llmsFull.error = msg;
          errors.push({
            level: 'error',
            code: 'MAX_FULL_TOKENS_EXCEEDED',
            message: msg,
          });
        }
      }
    }
  }

  // 7b. llms.json
  if (requireJson) {
    companions.llmsJson.checked = true;
    let jsonText = null;
    let jsonLocation = '';
    let missingError = null;

    if (sourceType === 'url') {
      jsonLocation = new URL('llms.json', sourceUrl).href;
      const fetched = await fetchRemoteText(jsonLocation, timeoutMs, fetchImpl);
      if (fetched.ok) {
        jsonText = fetched.text ?? '';
      } else {
        missingError = `Failed to fetch ${jsonLocation}: ${fetched.error}`;
      }
    } else if (localRootDir) {
      jsonLocation = path.join(localRootDir, 'llms.json');
      if (isRegularFile(jsonLocation)) {
        jsonText = fs.readFileSync(jsonLocation, 'utf8');
      } else {
        missingError = `Missing companion file: ${jsonLocation}`;
      }
    }

    if (missingError) {
      companions.llmsJson.ok = false;
      companions.llmsJson.error = missingError;
      errors.push({
        level: 'error',
        code: 'MISSING_LLMS_JSON',
        message: missingError,
      });
    } else {
      try {
        const data = JSON.parse(jsonText);
        if (data === null || typeof data !== 'object' || Array.isArray(data)) {
          companions.llmsJson.ok = false;
          companions.llmsJson.error = `llms.json (${jsonLocation}) must parse to a JSON object.`;
          errors.push({
            level: 'error',
            code: 'INVALID_LLMS_JSON',
            message: companions.llmsJson.error,
          });
        }
      } catch (err) {
        companions.llmsJson.ok = false;
        companions.llmsJson.error = `llms.json (${jsonLocation}) is not valid JSON: ${err instanceof Error ? err.message : String(err)}`;
        errors.push({
          level: 'error',
          code: 'INVALID_LLMS_JSON',
          message: companions.llmsJson.error,
        });
      }
    }
  }

  // 7c. robots.txt reference to /llms.txt
  if (requireRobotsRef) {
    companions.robotsTxt.checked = true;
    let robotsText = null;
    let robotsLocation = '';
    let missingError = null;

    if (sourceType === 'url') {
      robotsLocation = new URL('/robots.txt', sourceUrl).href;
      const fetched = await fetchRemoteText(robotsLocation, timeoutMs, fetchImpl);
      if (fetched.ok) {
        robotsText = fetched.text ?? '';
      } else {
        missingError = `Failed to fetch ${robotsLocation}: ${fetched.error}`;
      }
    } else if (localRootDir) {
      robotsLocation = path.join(localRootDir, 'robots.txt');
      if (isRegularFile(robotsLocation)) {
        robotsText = fs.readFileSync(robotsLocation, 'utf8');
      } else {
        missingError = `Missing robots.txt: ${robotsLocation}`;
      }
    }

    if (missingError) {
      companions.robotsTxt.ok = false;
      companions.robotsTxt.error = missingError;
      errors.push({
        level: 'error',
        code: 'MISSING_ROBOTS_TXT',
        message: missingError,
      });
    } else {
      const robotsLines = (robotsText ?? '').split(/\r\n|\r|\n/);
      const hasReference = robotsLines.some(
        (line) => ROBOTS_LLMS_REF_RE.test(line) && !ROBOTS_DISALLOW_RE.test(line),
      );
      if (!hasReference) {
        companions.robotsTxt.ok = false;
        companions.robotsTxt.error = `robots.txt (${robotsLocation}) does not reference /llms.txt.`;
        errors.push({
          level: 'error',
          code: 'MISSING_ROBOTS_LLMS_REF',
          message: companions.robotsTxt.error,
        });
      }
    }
  }

  return {
    ok: errors.length === 0,
    source: {
      type: sourceType,
      path: filePath ?? undefined,
      url: sourceUrl,
      distDir: distDir ?? undefined,
      baseUrl: resolvedBaseUrl ?? null,
    },
    parsed,
    metrics,
    checks: {
      spec: { ok: parsed.valid },
      localLinks: localLinksReport,
      remoteLinks: remoteLinksReport,
      companions,
      budgets: {
        maxTokens,
        maxFullTokens,
      },
    },
    errors,
    warnings,
  };
}

/**
 * Format a human-readable verification report.
 * @param {Awaited<ReturnType<typeof verifyLlmsTxt>>} result
 * @param {{ quiet?: boolean }} [options]
 * @returns {string}
 */
export function formatReport(result, options = {}) {
  const quiet = Boolean(options.quiet);
  const lines = [];
  const statusLabel = result.ok ? 'PASS' : 'FAIL';
  const targetLabel = result.source.url || result.source.path || result.source.distDir || 'llms.txt';

  if (!quiet || !result.ok) {
    lines.push(`[${statusLabel}] llms-txt-verify: ${targetLabel}`);
  }

  if (!quiet) {
    if (result.source.baseUrl) {
      lines.push(`Base URL: ${result.source.baseUrl}`);
    }
    if (result.parsed) {
      lines.push(
        `Title: ${result.parsed.title ?? '(none)'} | Blockquote: ${result.parsed.hasBlockquote ? 'yes' : 'no'} | Sections: ${result.parsed.sections.length} | Links: ${result.parsed.links.length}`,
      );
    }
    const tokenBudgetSuffix = result.checks.budgets.maxTokens !== null
      ? ` / ${result.checks.budgets.maxTokens}`
      : '';
    let metricLine = `Metrics: ${result.metrics.bytes} bytes, ${result.metrics.lines} lines, ~${result.metrics.tokens}${tokenBudgetSuffix} tokens`;
    if (result.metrics.fullTokens !== undefined) {
      const fullBudgetSuffix = result.checks.budgets.maxFullTokens !== null
        ? ` / ${result.checks.budgets.maxFullTokens}`
        : '';
      metricLine += ` | llms-full.txt: ~${result.metrics.fullTokens}${fullBudgetSuffix} tokens`;
    }
    lines.push(metricLine);

    if (result.checks.localLinks.enabled) {
      const l = result.checks.localLinks;
      lines.push(`Local links: ${l.passed}/${l.checked} passed (${l.external} external skipped, ${l.failed} failed)`);
    }
    if (result.checks.remoteLinks.enabled) {
      const r = result.checks.remoteLinks;
      lines.push(`Remote links: ${r.passed}/${r.checked} passed (${r.skipped} skipped, ${r.failed} failed)`);
    }
  }

  if (result.errors.length > 0) {
    lines.push(`Errors (${result.errors.length}):`);
    for (const err of result.errors) {
      const loc = err.line ? ` (line ${err.line})` : '';
      lines.push(`  - [${err.code}]${loc} ${err.message}`);
    }
  }

  if (!quiet && result.warnings.length > 0) {
    lines.push(`Warnings (${result.warnings.length}):`);
    for (const warn of result.warnings) {
      const loc = warn.line ? ` (line ${warn.line})` : '';
      lines.push(`  - [${warn.code}]${loc} ${warn.message}`);
    }
  }

  return lines.join('\n');
}
