/**
 * Zero-dependency parser and structural validator for the llmstxt.org specification.
 */

const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
const H1_RE = /^[ ]{0,3}#(?:[ \t]+(.*))?$/;
const H2_RE = /^[ ]{0,3}##(?:[ \t]+(.*))?$/;
const BLOCKQUOTE_RE = /^[ ]{0,3}>[ \t]?(.*)$/;
const SCHEME_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;

/**
 * Strip optional ATX closing hash sequence from a heading title.
 * @param {string} raw
 * @returns {string}
 */
function cleanHeadingText(raw) {
  return (raw ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim();
}

/**
 * Validate link URL syntax per llmstxt.org & safety requirements.
 * Allows valid http://, https://, or root/relative paths (/foo, ./foo, ../foo, foo.md).
 * Rejects empty URLs, unescaped whitespace, protocol-relative //, and javascript:/data:/etc.
 * @param {string} rawUrl
 * @returns {{ valid: boolean, code?: string, message?: string }}
 */
export function validateLinkUrl(rawUrl) {
  const url = typeof rawUrl === 'string' ? rawUrl.trim() : '';

  if (url.length === 0) {
    return {
      valid: false,
      code: 'EMPTY_URL',
      message: 'Markdown link has an empty URL destination.',
    };
  }

  if (/\s/.test(url)) {
    return {
      valid: false,
      code: 'UNESCAPED_WHITESPACE_URL',
      message: `Link URL "${url}" contains unescaped whitespace.`,
    };
  }

  if (CONTROL_CHARS_RE.test(url)) {
    return {
      valid: false,
      code: 'INVALID_URL',
      message: `Link URL "${url}" contains invalid control characters.`,
    };
  }

  const schemeMatch = url.match(SCHEME_RE);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return {
        valid: false,
        code: 'DISALLOWED_URL_SCHEME',
        message: `Link URL "${url}" uses disallowed scheme "${scheme}:"; only http://, https://, or relative paths are permitted.`,
      };
    }

    try {
      const parsed = new URL(url);
      if (!parsed.hostname) {
        return {
          valid: false,
          code: 'INVALID_URL',
          message: `Link URL "${url}" is missing a valid hostname.`,
        };
      }
      return { valid: true };
    } catch {
      return {
        valid: false,
        code: 'INVALID_URL',
        message: `Link URL "${url}" is not a valid ${scheme}:// URL.`,
      };
    }
  }

  if (url.startsWith('//')) {
    return {
      valid: false,
      code: 'INVALID_URL',
      message: `Protocol-relative URL "${url}" is not allowed; use https://, http://, or a root/relative path.`,
    };
  }

  // Root or relative path (e.g. /docs, ./guide.md, ../index.html, page.md)
  try {
    new URL(url, 'https://example.invalid/');
    return { valid: true };
  } catch {
    return {
      valid: false,
      code: 'INVALID_URL',
      message: `Relative link URL "${url}" has invalid syntax.`,
    };
  }
}

/**
 * Extract markdown inline links `[Label](URL)` from a single line outside code blocks.
 * Skips image syntax `![Alt](URL)` and standalone inline code spans `` `[not](a-link)` ``.
 * Supports balanced parentheses in URLs and optional link titles.
 * @param {string} line
 * @returns {Array<{ label: string, url: string }>}
 */
function extractLinksFromLine(line) {
  const results = [];
  const len = line.length;
  let i = 0;

  while (i < len) {
    const ch = line[i];

    if (ch === '\\') {
      i += 2;
      continue;
    }

    if (ch === '`') {
      let ticks = 1;
      while (i + ticks < len && line[i + ticks] === '`') {
        ticks += 1;
      }
      const closeIdx = line.indexOf('`'.repeat(ticks), i + ticks);
      if (closeIdx !== -1) {
        i = closeIdx + ticks;
        continue;
      }
      i += ticks;
      continue;
    }

    if (ch === '[') {
      const isImage = i > 0 && line[i - 1] === '!' && (i < 2 || line[i - 2] !== '\\');
      let j = i + 1;
      let bracketDepth = 1;

      while (j < len && bracketDepth > 0) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === '`') {
          let ticks = 1;
          while (j + ticks < len && line[j + ticks] === '`') {
            ticks += 1;
          }
          const closeTick = line.indexOf('`'.repeat(ticks), j + ticks);
          if (closeTick !== -1) {
            j = closeTick + ticks;
            continue;
          }
          j += ticks;
          continue;
        }
        if (line[j] === '[') {
          bracketDepth += 1;
        } else if (line[j] === ']') {
          bracketDepth -= 1;
          if (bracketDepth === 0) break;
        }
        j += 1;
      }

      if (bracketDepth === 0 && line[j + 1] === '(') {
        const label = line.slice(i + 1, j);
        let k = j + 2;

        while (k < len && (line[k] === ' ' || line[k] === '\t')) {
          k += 1;
        }

        let rawUrl = '';
        let closedParen = -1;

        if (line[k] === '<') {
          // Angle-bracketed destination: [label](<url> "optional title")
          const closeAngle = line.indexOf('>', k + 1);
          if (closeAngle !== -1) {
            rawUrl = line.slice(k + 1, closeAngle);
            let m = closeAngle + 1;
            while (m < len && (line[m] === ' ' || line[m] === '\t')) {
              m += 1;
            }
            if (line[m] === ')') {
              closedParen = m;
            } else if (line[m] === '"' || line[m] === "'") {
              const quote = line[m];
              m += 1;
              while (m < len && line[m] !== quote) {
                if (line[m] === '\\') m += 1;
                m += 1;
              }
              if (line[m] === quote) {
                m += 1;
                while (m < len && (line[m] === ' ' || line[m] === '\t')) m += 1;
                if (line[m] === ')') closedParen = m;
              }
            }
          }
        } else {
          // Standard destination: [label](url "optional title")
          let parenDepth = 1;
          const urlStart = k;
          let urlEnd = -1;

          while (k < len && parenDepth > 0) {
            const c = line[k];
            if (c === '\\') {
              k += 2;
              continue;
            }
            if (c === '(') {
              parenDepth += 1;
              k += 1;
              continue;
            }
            if (c === ')') {
              parenDepth -= 1;
              if (parenDepth === 0) {
                closedParen = k;
                if (urlEnd === -1) urlEnd = k;
                break;
              }
              k += 1;
              continue;
            }
            if ((c === ' ' || c === '\t') && parenDepth === 1 && urlEnd === -1) {
              // Only treat whitespace as title separator if followed by an optional quoted/parenthesized title.
              let look = k + 1;
              while (look < len && (line[look] === ' ' || line[look] === '\t')) {
                look += 1;
              }
              if (line[look] === ')') {
                urlEnd = k;
                closedParen = look;
                break;
              }
              if (line[look] === '"' || line[look] === "'") {
                const quote = line[look];
                let q = look + 1;
                while (q < len && line[q] !== quote) {
                  if (line[q] === '\\') q += 1;
                  q += 1;
                }
                if (line[q] === quote) {
                  let afterQuote = q + 1;
                  while (afterQuote < len && (line[afterQuote] === ' ' || line[afterQuote] === '\t')) {
                    afterQuote += 1;
                  }
                  if (line[afterQuote] === ')') {
                    urlEnd = k;
                    closedParen = afterQuote;
                    break;
                  }
                }
              }
            }
            k += 1;
          }

          if (closedParen !== -1 && urlEnd !== -1) {
            rawUrl = line.slice(urlStart, urlEnd);
          }
        }

        if (closedParen !== -1) {
          if (!isImage) {
            results.push({ label: label.trim(), url: rawUrl.trim() });
          }
          i = closedParen + 1;
          continue;
        }
      }
    }

    i += 1;
  }

  return results;
}

/**
 * Parse and validate llms.txt Markdown content against the llmstxt.org specification.
 * @param {string} content
 * @param {{ strictDuplicates?: boolean }} [options]
 * @returns {{
 *   valid: boolean,
 *   title: string | null,
 *   blockquote: string | null,
 *   hasBlockquote: boolean,
 *   sections: Array<{ title: string, line: number, links: Array<{ label: string, url: string, section: string | null, line: number }> }>,
 *   links: Array<{ label: string, url: string, section: string | null, line: number }>,
 *   duplicateUrls: Array<{ url: string, lines: number[] }>,
 *   errors: Array<{ level: 'error', code: string, message: string, line?: number, url?: string }>,
 *   warnings: Array<{ level: 'warning', code: string, message: string, line?: number, url?: string }>,
 * }}
 */
export function parseLlmsTxt(content, options = {}) {
  if (typeof content !== 'string') {
    throw new TypeError('llms.txt content must be a string.');
  }

  const strictDuplicates = Boolean(options.strictDuplicates);
  const errors = [];
  const warnings = [];

  let normalized = content;
  if (normalized.startsWith('\uFEFF')) {
    normalized = normalized.slice(1);
  }
  normalized = normalized.replace(/\r\n|\r/g, '\n');

  const lines = normalized.split('\n');

  // Check clean UTF-8 text (reject NUL bytes)
  if (normalized.includes('\u0000')) {
    const nulLineIdx = lines.findIndex((l) => l.includes('\u0000'));
    errors.push({
      level: 'error',
      code: 'INVALID_UTF8_NUL',
      message: 'llms.txt contains NUL (\\u0000) bytes and is not clean UTF-8 text.',
      line: nulLineIdx >= 0 ? nulLineIdx + 1 : 1,
    });
  }

  let fenceChar = null;
  let fenceLen = 0;
  let firstContentLineChecked = false;
  const h1List = [];
  let title = null;
  const blockquoteLines = [];
  let currentSection = null;
  const sections = [];
  const links = [];

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const rawLine = lines[i];

    const fenceMatch = rawLine.match(FENCE_OPEN_RE);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const info = fenceMatch[2] ?? '';
      if (fenceChar === null) {
        // CommonMark: backtick fences cannot have backticks in the info string
        if (marker[0] !== '`' || !info.includes('`')) {
          fenceChar = marker[0];
          fenceLen = marker.length;
          continue;
        }
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && info.trim() === '') {
        fenceChar = null;
        fenceLen = 0;
        continue;
      }
    }

    if (fenceChar !== null) {
      continue;
    }

    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      continue;
    }

    const h1Match = rawLine.match(H1_RE);
    const h2Match = !h1Match ? rawLine.match(H2_RE) : null;

    if (!firstContentLineChecked) {
      firstContentLineChecked = true;
      if (!h1Match) {
        errors.push({
          level: 'error',
          code: 'MISSING_LEADING_H1',
          message: 'llms.txt must start with a top-level `# Title` H1 heading.',
          line: lineNum,
        });
      }
    }

    if (h1Match) {
      const headingText = cleanHeadingText(h1Match[1] ?? '');
      h1List.push({ title: headingText, line: lineNum });

      if (headingText.length === 0) {
        errors.push({
          level: 'error',
          code: 'EMPTY_H1',
          message: 'H1 heading `#` must have a non-empty title.',
          line: lineNum,
        });
      } else if (h1List.length === 1) {
        title = headingText;
      }

      if (h1List.length > 1) {
        errors.push({
          level: 'error',
          code: 'MULTIPLE_H1',
          message: `Multiple H1 headings found (line ${h1List[0].line} and line ${lineNum}); llmstxt.org requires a single # Title heading.`,
          line: lineNum,
        });
      }
      continue;
    }

    if (h2Match) {
      const sectionTitle = cleanHeadingText(h2Match[1] ?? '');
      if (sectionTitle.length === 0) {
        warnings.push({
          level: 'warning',
          code: 'EMPTY_H2',
          message: 'H2 section heading `##` is empty.',
          line: lineNum,
        });
      }
      const sectionObj = {
        title: sectionTitle,
        line: lineNum,
        links: [],
      };
      sections.push(sectionObj);
      currentSection = sectionObj;
      continue;
    }

    // Optional > blockquote summary anywhere after H1 and before the first H2
    if (currentSection === null && h1List.length >= 1) {
      const bqMatch = rawLine.match(BLOCKQUOTE_RE);
      if (bqMatch) {
        const bqText = bqMatch[1].trim();
        if (bqText.length > 0) {
          blockquoteLines.push(bqText);
        }
      }
    }

    // Extract markdown links from list items, blockquotes, or prose
    const extracted = extractLinksFromLine(rawLine);
    for (const item of extracted) {
      const linkEntry = {
        label: item.label,
        url: item.url,
        section: currentSection ? currentSection.title : null,
        line: lineNum,
      };
      links.push(linkEntry);
      if (currentSection) {
        currentSection.links.push(linkEntry);
      }
    }
  }

  if (h1List.length === 0 && !errors.some((e) => e.code === 'MISSING_LEADING_H1')) {
    errors.push({
      level: 'error',
      code: 'MISSING_H1',
      message: 'llms.txt is empty or missing a top-level `# Title` H1 heading.',
      line: 1,
    });
  }

  // Validate link labels, URL syntax, and duplicate URLs
  const seenUrls = new Map();

  for (const link of links) {
    if (link.label.length === 0) {
      warnings.push({
        level: 'warning',
        code: 'EMPTY_LINK_LABEL',
        message: `Markdown link at line ${link.line} has an empty label.`,
        line: link.line,
        url: link.url,
      });
    }

    const urlCheck = validateLinkUrl(link.url);
    if (!urlCheck.valid) {
      errors.push({
        level: 'error',
        code: urlCheck.code,
        message: `${urlCheck.message} (line ${link.line})`,
        line: link.line,
        url: link.url,
      });
    }

    if (link.url.length > 0) {
      const lineList = seenUrls.get(link.url);
      if (lineList) {
        lineList.push(link.line);
      } else {
        seenUrls.set(link.url, [link.line]);
      }
    }
  }

  const duplicateUrls = [];
  for (const [url, lineNums] of seenUrls.entries()) {
    if (lineNums.length > 1) {
      duplicateUrls.push({ url, lines: lineNums });
      const issue = {
        level: strictDuplicates ? 'error' : 'warning',
        code: 'DUPLICATE_URL',
        message: `Duplicate URL "${url}" appears ${lineNums.length} times (lines ${lineNums.join(', ')}).`,
        line: lineNums[1],
        url,
      };
      if (strictDuplicates) {
        errors.push(issue);
      } else {
        warnings.push(issue);
      }
    }
  }

  const hasBlockquote = blockquoteLines.length > 0;
  const blockquote = hasBlockquote ? blockquoteLines.join('\n') : null;

  return {
    valid: errors.length === 0,
    title,
    blockquote,
    hasBlockquote,
    sections,
    links,
    duplicateUrls,
    errors,
    warnings,
  };
}
