#!/usr/bin/env node
import fs from 'node:fs';
import { verifyLlmsTxt, formatReport } from '../src/index.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

function printHelp() {
  console.log(`llms-txt-verify v${pkg.version}
${pkg.description}

Usage:
  llms-txt-verify [options]

Options:
  --dist <dir>               Build output directory containing llms.txt (default: ./dist)
  --file <path>              Explicit path to a local llms.txt file
  --url <url>                Remote llms.txt URL to fetch and verify
  --base-url <url>           Canonical site origin for resolving/matching local URLs
  --require-blockquote       Require a > blockquote summary after the H1 title
  --require-full             Require a non-empty companion llms-full.txt file
  --require-json             Require a valid JSON object in companion llms.json
  --require-robots-ref       Require robots.txt to reference /llms.txt
  --no-check-local           Disable local file existence checks against --dist
  --check-remote             Verify HTTP(S) links over network (HEAD with GET fallback)
  --strict-duplicates        Treat duplicate link URLs as errors instead of warnings
  --max-tokens <n>           Fail if llms.txt estimated tokens exceed <n>
  --max-full-tokens <n>      Fail if llms-full.txt estimated tokens exceed <n>
  --timeout-ms <n>           HTTP request timeout in milliseconds (default: 10000)
  --concurrency <n>          Maximum parallel HTTP link checks (default: 8)
  --json                     Print machine-readable JSON output to stdout
  -q, --quiet                Suppress output on pass; print only errors on fail
  -v, --version              Print version number and exit
  -h, --help                 Show this help message and exit

Examples:
  llms-txt-verify --dist ./dist
  llms-txt-verify --dist ./dist --require-blockquote --require-full --require-json --require-robots-ref
  llms-txt-verify --url https://www.example.com/llms.txt --max-tokens 8000
  llms-txt-verify --file ./public/llms.txt --strict-duplicates --json`);
}

/**
 * Parse positive/non-negative integer CLI option.
 * @param {string} flagName
 * @param {string} rawValue
 * @param {{ min?: number }} [opts]
 * @returns {number}
 */
function parseIntFlag(flagName, rawValue, { min = 0 } = {}) {
  if (!/^\d+$/.test(rawValue)) {
    throw new Error(`Option ${flagName} expects an integer >= ${min}, received "${rawValue}".`);
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isFinite(parsed) || parsed < min) {
    throw new Error(`Option ${flagName} expects an integer >= ${min}, received "${rawValue}".`);
  }
  return parsed;
}

/**
 * Parse CLI arguments supporting `--flag value` and `--flag=value`.
 * @param {string[]} argv
 */
function parseCliArgs(argv) {
  const opts = {
    distDir: undefined,
    file: undefined,
    url: undefined,
    baseUrl: undefined,
    requireBlockquote: false,
    requireFull: false,
    requireJson: false,
    requireRobotsRef: false,
    checkLocal: undefined,
    checkRemote: undefined,
    strictDuplicates: false,
    maxTokens: undefined,
    maxFullTokens: undefined,
    timeoutMs: undefined,
    concurrency: undefined,
    json: false,
    quiet: false,
    help: false,
    version: false,
  };

  const readNextValue = (args, index, flagName) => {
    const next = args[index + 1];
    if (next === undefined || next.startsWith('-')) {
      throw new Error(`Option ${flagName} requires a value.`);
    }
    return next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      opts.version = true;
      continue;
    }
    if (arg === '-q' || arg === '--quiet') {
      opts.quiet = true;
      continue;
    }
    if (arg === '--json') {
      opts.json = true;
      continue;
    }
    if (arg === '--require-blockquote') {
      opts.requireBlockquote = true;
      continue;
    }
    if (arg === '--require-full') {
      opts.requireFull = true;
      continue;
    }
    if (arg === '--require-json') {
      opts.requireJson = true;
      continue;
    }
    if (arg === '--require-robots-ref') {
      opts.requireRobotsRef = true;
      continue;
    }
    if (arg === '--no-check-local') {
      opts.checkLocal = false;
      continue;
    }
    if (arg === '--check-local') {
      opts.checkLocal = true;
      continue;
    }
    if (arg === '--check-remote') {
      opts.checkRemote = true;
      continue;
    }
    if (arg === '--no-check-remote') {
      opts.checkRemote = false;
      continue;
    }
    if (arg === '--strict-duplicates') {
      opts.strictDuplicates = true;
      continue;
    }

    const eqIndex = arg.indexOf('=');
    const flag = eqIndex !== -1 ? arg.slice(0, eqIndex) : arg;
    const inlineVal = eqIndex !== -1 ? arg.slice(eqIndex + 1) : null;

    const consumeValue = () => {
      if (inlineVal !== null) {
        if (inlineVal.length === 0) {
          throw new Error(`Option ${flag} requires a non-empty value.`);
        }
        return inlineVal;
      }
      const val = readNextValue(argv, i, flag);
      i += 1;
      return val;
    };

    switch (flag) {
      case '--dist':
        opts.distDir = consumeValue();
        break;
      case '--file':
        opts.file = consumeValue();
        break;
      case '--url':
        opts.url = consumeValue();
        break;
      case '--base-url':
        opts.baseUrl = consumeValue();
        break;
      case '--max-tokens':
        opts.maxTokens = parseIntFlag(flag, consumeValue(), { min: 0 });
        break;
      case '--max-full-tokens':
        opts.maxFullTokens = parseIntFlag(flag, consumeValue(), { min: 0 });
        break;
      case '--timeout-ms':
        opts.timeoutMs = parseIntFlag(flag, consumeValue(), { min: 1 });
        break;
      case '--concurrency':
        opts.concurrency = parseIntFlag(flag, consumeValue(), { min: 1 });
        break;
      default:
        throw new Error(`Unknown option: ${arg}. Run with --help for usage.`);
    }
  }

  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }

  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (opts.version) {
    console.log(pkg.version);
    process.exit(0);
  }

  try {
    const result = await verifyLlmsTxt({
      distDir: opts.distDir,
      file: opts.file,
      url: opts.url,
      baseUrl: opts.baseUrl,
      checkLocal: opts.checkLocal,
      checkRemote: opts.checkRemote,
      strictDuplicates: opts.strictDuplicates,
      requireBlockquote: opts.requireBlockquote,
      requireFull: opts.requireFull,
      requireJson: opts.requireJson,
      requireRobotsRef: opts.requireRobotsRef,
      maxTokens: opts.maxTokens,
      maxFullTokens: opts.maxFullTokens,
      timeoutMs: opts.timeoutMs,
      concurrency: opts.concurrency,
    });

    if (opts.json) {
      console.log(JSON.stringify(result, null, 2));
    } else if (!opts.quiet || !result.ok) {
      const report = formatReport(result, { quiet: opts.quiet });
      if (report.length > 0) {
        if (result.ok) {
          console.log(report);
        } else {
          console.error(report);
        }
      }
    }

    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, error: message }, null, 2));
    } else {
      console.error(`Error: ${message}`);
    }
    process.exit(1);
  }
}

main();
