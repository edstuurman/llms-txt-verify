# llms-txt-verify

Zero-dependency CLI, Node.js library, GitHub Composite Action, and GitLab CI/CD Component to validate `llms.txt`, `llms-full.txt`, and `llms.json` against the [llmstxt.org](https://llmstxt.org/) specification.

## Features

- **Zero Runtime Dependencies**: Pure Node.js (`>= 18.0.0`) ESM package with TypeScript declarations.
- **Spec-Compliant Parser (`llmstxt.org`)**:
  - Validates clean UTF-8 text (rejects NUL `\u0000` bytes).
  - Enforces a single leading `# Title` H1 heading (ignoring headings inside fenced code blocks).
  - Detects optional `> blockquote` summary before the first `## H2` section.
  - Extracts `## H2` sections and Markdown links `[Label](URL)` across list items and prose while ignoring code blocks and inline code spans.
  - Validates link URL syntax (allows `http://`, `https://`, and root/relative paths; rejects empty URLs, unescaped whitespace, protocol-relative `//`, and `javascript:` / `data:` schemes).
  - Detects duplicate URLs (warnings by default, or errors with `--strict-duplicates`).
- **Local Build & Remote Verification**:
  - Verifies relative and same-origin links against a static build directory (`--dist`), checking exact files, `/index.html` directory indexes, and `.html` fallbacks (with query/hash stripping).
  - Auto-infers `--base-url` from `<link rel="canonical">` in `index.html` or the majority link origin.
  - Optionally checks external/HTTP(S) links via `HEAD` with `GET` fallback on `405`/`501`, bounded concurrency, and configurable timeouts.
- **Companion & Token Budget Enforcement**:
  - Optional checks for `> blockquote` (`--require-blockquote`), non-empty `llms-full.txt` (`--require-full`), valid JSON object `llms.json` (`--require-json`), and `robots.txt` reference to `/llms.txt` (`--require-robots-ref`).
  - Deterministic token budgets via `--max-tokens` and `--max-full-tokens`.

## Installation & CLI Usage

Run directly with `npx`:

```bash
npx llms-txt-verify --dist ./dist
```

Or install as a dev dependency:

```bash
npm install -D llms-txt-verify
```

### Examples

```bash
# Validate a local static site build (e.g. Astro, Hugo, Next.js static export)
llms-txt-verify --dist ./dist --require-blockquote --require-full --require-json --require-robots-ref

# Enforce token budgets and fail on duplicate URLs
llms-txt-verify --dist ./dist --strict-duplicates --max-tokens 8000 --max-full-tokens 120000

# Validate a live deployed site and verify all HTTP links
llms-txt-verify --url https://www.example.com/llms.txt --require-full --require-json --require-robots-ref

# Validate a single standalone file with JSON output
llms-txt-verify --file ./public/llms.txt --no-check-local --json
```

### CLI Options

| Flag | Description | Default |
| :--- | :--- | :--- |
| `--dist <dir>` | Static site build output directory containing `llms.txt` | `./dist` |
| `--file <path>` | Explicit path to a local `llms.txt` file | — |
| `--url <url>` | Remote `llms.txt` URL to fetch and verify | — |
| `--base-url <url>` | Canonical origin for resolving/matching local URLs | Auto-inferred |
| `--require-blockquote` | Require a `> blockquote` summary after `# Title` | `false` |
| `--require-full` | Require a non-empty companion `llms-full.txt` | `false` |
| `--require-json` | Require a valid JSON object in companion `llms.json` | `false` |
| `--require-robots-ref` | Require `robots.txt` to reference `/llms.txt` | `false` |
| `--no-check-local` | Disable local file existence checks in `--dist` | `false` |
| `--check-remote` | Verify HTTP(S) links over network (`HEAD` + `GET` fallback) | `false` (`true` with `--url`) |
| `--strict-duplicates` | Treat duplicate link URLs as errors instead of warnings | `false` |
| `--max-tokens <n>` | Fail if `llms.txt` estimated tokens exceed `<n>` | — |
| `--max-full-tokens <n>` | Fail if `llms-full.txt` estimated tokens exceed `<n>` | — |
| `--timeout-ms <n>` | HTTP request timeout in milliseconds | `10000` |
| `--concurrency <n>` | Maximum parallel HTTP link checks | `8` |
| `--json` | Print machine-readable JSON output to stdout | `false` |
| `-q, --quiet` | Suppress output on pass; print only errors on fail | `false` |
| `-v, --version` | Print version number and exit | — |
| `-h, --help` | Show help message and exit | — |

## Token Estimation Formula

`estimateTokens(text)` uses a fast, deterministic, zero-dependency approximation suitable for CI budget gates:

- **CJK / Fullwidth characters** (`\u3000-\u303F`, `\u3040-\u309F`, `\u30A0-\u30FF`, `\u3400-\u4DBF`, `\u4E00-\u9FFF`, `\uAC00-\uD7AF`, `\uFF00-\uFFEF`): weighted at **1.5 tokens per character**.
- **Non-CJK characters**: weighted at **1 token per 4 characters** (`nonCjkChars / 4`).
- **Formula**: `Math.ceil(nonCjkChars / 4 + cjkCount * 1.5)` (or `0` for empty strings).

## Programmatic API

```js
import {
  verifyLlmsTxt,
  parseLlmsTxt,
  estimateTokens,
  formatReport,
} from 'llms-txt-verify';

const result = await verifyLlmsTxt({
  distDir: './dist',
  requireBlockquote: true,
  requireFull: true,
  requireJson: true,
  requireRobotsRef: true,
  maxTokens: 8000,
});

if (!result.ok) {
  console.error(formatReport(result));
  process.exit(1);
}
```

## GitHub Composite Action

```yaml
- name: Verify llms.txt
  uses: edstuurman/llms-txt-verify@v1
  with:
    dist-dir: ./dist
    require-blockquote: 'true'
    require-full: 'true'
    require-json: 'true'
    require-robots-ref: 'true'
    strict-duplicates: 'true'
    max-tokens: '8000'
```

## GitLab CI/CD Component

```yaml
include:
  - component: gitlab.com/edstuurman/llms-txt-verify/verify@1.0.0
    inputs:
      dist_dir: ./dist
      require_blockquote: true
      require_full: true
      require_json: true
      require_robots_ref: true
      strict_duplicates: true
      max_tokens: '8000'
```

## License

MIT © [Edouard Stuurman](https://www.stuurman.com)
