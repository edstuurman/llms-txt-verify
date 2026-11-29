import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseLlmsTxt,
  estimateTokens,
  countBytes,
  countLines,
  getTextMetrics,
  verifyLlmsTxt,
  formatReport,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../bin/llms-txt-verify.mjs');

function makeTempDir(prefix = 'llms-txt-verify-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(root, relPath, content) {
  const fullPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  return fullPath;
}

test('parseLlmsTxt parses valid llmstxt.org document with blockquote, sections, and links', () => {
  const doc = `

# Example Docs

> Concise summary of the documentation.
> Second line of summary.

## Guides

- [Getting Started](https://example.com/guides/start/ "Start Guide"): Intro guide
- [Local Page](/about/): About page
- [Wikipedia](https://en.wikipedia.org/wiki/Markdown_(markup)): Balanced parens

Prose link to [Relative](./contact.html).
`;

  const res = parseLlmsTxt(doc);
  assert.equal(res.valid, true);
  assert.equal(res.title, 'Example Docs');
  assert.equal(res.hasBlockquote, true);
  assert.equal(res.blockquote, 'Concise summary of the documentation.\nSecond line of summary.');
  assert.equal(res.sections.length, 1);
  assert.equal(res.sections[0].title, 'Guides');
  assert.equal(res.links.length, 4);
  assert.deepEqual(
    res.links.map((l) => ({ label: l.label, url: l.url, section: l.section })),
    [
      { label: 'Getting Started', url: 'https://example.com/guides/start/', section: 'Guides' },
      { label: 'Local Page', url: '/about/', section: 'Guides' },
      { label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/Markdown_(markup)', section: 'Guides' },
      { label: 'Relative', url: './contact.html', section: 'Guides' },
    ],
  );
  assert.equal(res.errors.length, 0);
  assert.equal(res.warnings.length, 0);
});

test('parseLlmsTxt ignores headings and links inside fenced code blocks and inline code', () => {
  const doc = `# Main Title

\`\`\`markdown
# Fake H1 Inside Fence
[Bad Link](javascript:alert(1))
\`\`\`

~~~
# Another Fake H1
[Another Bad](data:text/plain,hi)
~~~

Inline example \`[Ignore Me](javascript:void(0))\` in prose.

## Real Section

- [Valid](https://example.com/ok)
`;

  const res = parseLlmsTxt(doc);
  assert.equal(res.valid, true);
  assert.equal(res.title, 'Main Title');
  assert.equal(res.links.length, 1);
  assert.equal(res.links[0].url, 'https://example.com/ok');
  assert.equal(res.errors.length, 0);
});

test('parseLlmsTxt rejects NUL bytes, missing H1, multiple H1s, and unsafe/malformed URLs', () => {
  const nulRes = parseLlmsTxt('# Title\n\u0000bad');
  assert.equal(nulRes.valid, false);
  assert.ok(nulRes.errors.some((e) => e.code === 'INVALID_UTF8_NUL'));

  const noH1 = parseLlmsTxt('## Section First\n- [Link](/ok)\n');
  assert.equal(noH1.valid, false);
  assert.ok(noH1.errors.some((e) => e.code === 'MISSING_LEADING_H1'));

  const multiH1 = parseLlmsTxt('# First\n# Second\n');
  assert.equal(multiH1.valid, false);
  assert.ok(multiH1.errors.some((e) => e.code === 'MULTIPLE_H1'));

  const badUrls = parseLlmsTxt(`# Title

## Links

- [Empty]()
- [Spaces](https://example.com/has space)
- [JS](javascript:alert(1))
- [Data](data:text/html,hi)
- [ProtoRel](//example.com/foo)
`);
  assert.equal(badUrls.valid, false);
  const codes = badUrls.errors.map((e) => e.code);
  assert.ok(codes.includes('EMPTY_URL'));
  assert.ok(codes.includes('UNESCAPED_WHITESPACE_URL'));
  assert.ok(codes.includes('DISALLOWED_URL_SCHEME'));
  assert.ok(codes.includes('INVALID_URL'));
});

test('parseLlmsTxt reports duplicate URLs as warnings by default and errors when strictDuplicates is true', () => {
  const doc = `# Title

## Links

- [One](https://example.com/page)
- [Two](https://example.com/page)
`;

  const defaultRes = parseLlmsTxt(doc);
  assert.equal(defaultRes.valid, true);
  assert.equal(defaultRes.duplicateUrls.length, 1);
  assert.equal(defaultRes.warnings.length, 1);
  assert.equal(defaultRes.warnings[0].code, 'DUPLICATE_URL');

  const strictRes = parseLlmsTxt(doc, { strictDuplicates: true });
  assert.equal(strictRes.valid, false);
  assert.equal(strictRes.errors.length, 1);
  assert.equal(strictRes.errors[0].code, 'DUPLICATE_URL');
});

test('estimateTokens and text metrics are deterministic and CJK-aware', () => {
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('abcde'), 2);
  assert.equal(estimateTokens('日本語'), 5); // 3 * 1.5 = 4.5 -> ceil = 5

  const metrics = getTextMetrics('Hello\nWorld\n');
  assert.equal(metrics.bytes, countBytes('Hello\nWorld\n'));
  assert.equal(metrics.lines, countLines('Hello\nWorld\n'));
  assert.equal(metrics.lines, 2);
  assert.equal(metrics.tokens, 3);
});

test('verifyLlmsTxt validates local distDir, auto-infers baseUrl from canonical, and checks companions', async () => {
  const dir = makeTempDir();
  try {
    writeFile(
      dir,
      'index.html',
      '<!doctype html><html><head><link href="https://www.example.com/" rel="canonical"></head><body>Hi</body></html>',
    );
    writeFile(dir, 'about/index.html', '<html><body>About</body></html>');
    writeFile(dir, 'contact.html', '<html><body>Contact</body></html>');
    writeFile(dir, 'llms-full.txt', '# Example Full\n\nComplete archive.');
    writeFile(dir, 'llms.json', '{"title":"Example","version":1}');
    writeFile(dir, 'robots.txt', 'User-agent: *\nAllow: /llms.txt\n');
    writeFile(
      dir,
      'llms.txt',
      `# Example

> Summary text.

## Pages

- [Home](https://www.example.com/)
- [About](https://www.example.com/about/?ref=llms#top)
- [Contact](/contact)
- [Full](/llms-full.txt)
- [External](https://github.com/edstuurman/llms-txt-verify)
`,
    );

    const res = await verifyLlmsTxt({
      distDir: dir,
      requireBlockquote: true,
      requireFull: true,
      requireJson: true,
      requireRobotsRef: true,
      strictDuplicates: true,
      maxTokens: 1000,
      maxFullTokens: 1000,
    });

    assert.equal(res.ok, true);
    assert.equal(res.source.baseUrl, 'https://www.example.com');
    assert.equal(res.checks.localLinks.checked, 4);
    assert.equal(res.checks.localLinks.passed, 4);
    assert.equal(res.checks.localLinks.external, 1);
    assert.equal(res.checks.localLinks.failed, 0);
    assert.equal(res.checks.companions.llmsFull.ok, true);
    assert.equal(res.checks.companions.llmsJson.ok, true);
    assert.equal(res.checks.companions.robotsTxt.ok, true);

    const report = formatReport(res);
    assert.match(report, /^\[PASS\]/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyLlmsTxt infers baseUrl from majority links and reports broken local links, invalid JSON, and token budget violations', async () => {
  const dir = makeTempDir();
  try {
    writeFile(dir, 'index.html', '<html><body>No canonical</body></html>');
    writeFile(dir, 'llms-full.txt', 'a'.repeat(400));
    writeFile(dir, 'llms.json', '["not-an-object"]');
    writeFile(dir, 'robots.txt', 'User-agent: *\nDisallow: /llms.txt\n');
    writeFile(
      dir,
      'llms.txt',
      `# Site

## Links

- [Home](https://docs.example.org/)
- [Missing](https://docs.example.org/does-not-exist/)
- [Other](https://other.example.net/)
`,
    );

    const res = await verifyLlmsTxt({
      distDir: dir,
      requireBlockquote: true,
      requireFull: true,
      requireJson: true,
      requireRobotsRef: true,
      maxTokens: 5,
      maxFullTokens: 10,
    });

    assert.equal(res.ok, false);
    assert.equal(res.source.baseUrl, 'https://docs.example.org');
    const codes = res.errors.map((e) => e.code);
    assert.ok(codes.includes('MISSING_BLOCKQUOTE'));
    assert.ok(codes.includes('BROKEN_LOCAL_LINK'));
    assert.ok(codes.includes('INVALID_LLMS_JSON'));
    assert.ok(codes.includes('MISSING_ROBOTS_LLMS_REF'));
    assert.ok(codes.includes('MAX_TOKENS_EXCEEDED'));
    assert.ok(codes.includes('MAX_FULL_TOKENS_EXCEEDED'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyLlmsTxt verifies remote llms.txt, HEAD -> GET fallback on 405/501, 404 failures, and timeouts', async () => {
  const server = http.createServer((req, res) => {
    const reqUrl = req.url || '/';

    if (reqUrl === '/llms.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`# Remote Site

> Remote summary.

## Endpoints

- [OK](/ok)
- [Fallback 405](/head-405)
- [Fallback 501](/head-501)
`);
      return;
    }

    if (reqUrl === '/llms-bad.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`# Remote Bad

## Endpoints

- [Not Found](/missing)
- [Too Slow](/slow)
`);
      return;
    }

    if (reqUrl === '/llms-full.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('# Full\n\nContent.');
      return;
    }

    if (reqUrl === '/llms.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }

    if (reqUrl === '/robots.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('User-agent: *\nAllow: /llms.txt\n');
      return;
    }

    if (reqUrl === '/ok') {
      res.writeHead(200);
      res.end(req.method === 'HEAD' ? undefined : 'ok');
      return;
    }

    if (reqUrl === '/head-405') {
      if (req.method === 'HEAD') {
        res.writeHead(405);
        res.end();
      } else {
        res.writeHead(200);
        res.end('ok');
      }
      return;
    }

    if (reqUrl === '/head-501') {
      if (req.method === 'HEAD') {
        res.writeHead(501);
        res.end();
      } else {
        res.writeHead(200);
        res.end('ok');
      }
      return;
    }

    if (reqUrl === '/slow') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200);
          res.end('late');
        }
      }, 300);
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  try {
    const passRes = await verifyLlmsTxt({
      url: `${origin}/llms.txt`,
      requireBlockquote: true,
      requireFull: true,
      requireJson: true,
      requireRobotsRef: true,
      timeoutMs: 2000,
    });

    assert.equal(passRes.ok, true);
    assert.equal(passRes.checks.remoteLinks.enabled, true);
    assert.equal(passRes.checks.remoteLinks.checked, 3);
    assert.equal(passRes.checks.remoteLinks.passed, 3);
    assert.equal(passRes.checks.remoteLinks.failed, 0);

    const failRes = await verifyLlmsTxt({
      url: `${origin}/llms-bad.txt`,
      timeoutMs: 80,
      concurrency: 2,
    });

    assert.equal(failRes.ok, false);
    assert.equal(failRes.checks.remoteLinks.failed, 2);
    assert.ok(failRes.errors.every((e) => e.code === 'BROKEN_REMOTE_LINK'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('CLI supports --version, --help, --dist --json, and exits non-zero on failure', () => {
  const versionRun = spawnSync(process.execPath, [CLI_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(versionRun.status, 0);
  assert.equal(versionRun.stdout.trim(), '1.0.0');

  const helpRun = spawnSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' });
  assert.equal(helpRun.status, 0);
  assert.match(helpRun.stdout, /--require-blockquote/);

  const dir = makeTempDir();
  try {
    writeFile(dir, 'index.html', '<html><body>Home</body></html>');
    writeFile(
      dir,
      'llms.txt',
      `# CLI Site

> Summary.

## Pages

- [Home](/)
`,
    );

    const passRun = spawnSync(process.execPath, [CLI_PATH, '--dist', dir, '--require-blockquote', '--json'], {
      encoding: 'utf8',
    });
    assert.equal(passRun.status, 0);
    const parsedOut = JSON.parse(passRun.stdout);
    assert.equal(parsedOut.ok, true);
    assert.equal(parsedOut.parsed.title, 'CLI Site');

    const failRun = spawnSync(process.execPath, [CLI_PATH, '--dist', dir, '--require-full', '--quiet'], {
      encoding: 'utf8',
    });
    assert.equal(failRun.status, 1);
    assert.match(failRun.stderr, /MISSING_LLMS_FULL/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
