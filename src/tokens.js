/**
 * Deterministic token estimation and text metrics utilities for llms.txt & llms-full.txt.
 *
 * Token estimation formula:
 * - CJK / Fullwidth characters (`[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]`):
 *   counted at 1.5 tokens per character, reflecting BPE tokenization density for Japanese/Chinese/Korean text.
 * - Non-CJK characters: counted at 1 token per 4 characters (`nonCjkChars / 4`), matching standard English/Markdown BPE averages.
 * - Result is `Math.ceil(nonCjkChars / 4 + cjkCount * 1.5)` (or `0` for empty input).
 */

const CJK_CHAR_RE = /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/g;

/**
 * Estimate LLM token count deterministically without external tokenizer dependencies.
 * @param {string} text
 * @returns {number}
 */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return 0;
  }

  const cjkMatches = text.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkCount = text.length - cjkCount;

  return Math.ceil(nonCjkCount / 4 + cjkCount * 1.5);
}

/**
 * Count UTF-8 byte length of a string.
 * @param {string} text
 * @returns {number}
 */
export function countBytes(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return 0;
  }
  return Buffer.byteLength(text, 'utf8');
}

/**
 * Count logical lines in a string (treats a single trailing newline as line terminator).
 * @param {string} text
 * @returns {number}
 */
export function countLines(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return 0;
  }
  const normalized = text.replace(/\r\n|\r/g, '\n');
  const trimmedTrailing = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  if (trimmedTrailing.length === 0) {
    return 1;
  }
  return trimmedTrailing.split('\n').length;
}

/**
 * Compute byte, character, line, and estimated token metrics for a string.
 * @param {string} text
 * @returns {{ bytes: number, chars: number, lines: number, tokens: number }}
 */
export function getTextMetrics(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return { bytes: 0, chars: 0, lines: 0, tokens: 0 };
  }
  return {
    bytes: countBytes(text),
    chars: text.length,
    lines: countLines(text),
    tokens: estimateTokens(text),
  };
}
