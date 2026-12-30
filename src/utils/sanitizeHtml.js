'use strict';

const ALLOWED_TAGS = new Set([
  'p', 'br', 'b', 'strong', 'i', 'em', 'u', 's', 'strike',
  'ol', 'ul', 'li', 'table', 'tbody', 'thead', 'tr', 'td', 'th', 'div', 'span', 'hr',
]);

const ALLOWED_STYLE_PROPS = new Set([
  'font-family',
  'font-size',
  'text-align',
  'text-indent',
  'margin-top',
  'margin-bottom',
  'margin-left',
  'margin-right',
  'padding-left',
  'line-height',
  'width',
  'font-weight',
  'font-style',
  'text-decoration',
]);

function sanitizeStyle(styleVal) {
  if (!styleVal) return '';
  const kept = [];
  for (const decl of String(styleVal).split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!ALLOWED_STYLE_PROPS.has(prop)) continue;
    if (/url\s*\(|expression\s*\(|javascript:/i.test(val)) continue;
    if (/^[a-zA-Z0-9.%#,\s\-'"]+$/.test(val)) {
      kept.push(`${prop}: ${val}`);
    }
  }
  return kept.join('; ');
}

function sanitizeRichHtml(input) {
  const str = String(input || '').trim();
  if (!str) return '';
  // If plain text without HTML tags, preserve as-is
  if (!/<[a-zA-Z!/]/.test(str)) {
    return str;
  }

  // Strip dangerous container tags with contents first
  let cleaned = str
    .replace(/<(script|style|iframe|object|embed|svg|math)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // Filter tags and attributes
  cleaned = cleaned.replace(/<\/?([a-zA-Z0-9-]+)([^>]*)>/g, (full, rawTag, rawAttrs) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      return '';
    }
    if (full.startsWith('</')) {
      return `</${tag}>`;
    }
    if (tag === 'br' || tag === 'hr') {
      return `<${tag}>`;
    }

    const attrs = [];
    const alignMatch = rawAttrs.match(/\balign\s*=\s*(?:"(left|center|right|justify)"|'(left|center|right|justify)'|(left|center|right|justify))/i);
    const styleMatch = rawAttrs.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    let safeStyle = styleMatch ? sanitizeStyle(styleMatch[1] ?? styleMatch[2]) : '';
    if (alignMatch && !/text-align\s*:/i.test(safeStyle)) {
      const alignVal = (alignMatch[1] || alignMatch[2] || alignMatch[3]).toLowerCase();
      safeStyle = safeStyle ? `${safeStyle}; text-align: ${alignVal}` : `text-align: ${alignVal}`;
    }
    if (safeStyle) attrs.push(`style="${safeStyle}"`);

    const classMatch = rawAttrs.match(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (classMatch) {
      const safeClass = (classMatch[1] ?? classMatch[2])
        .split(/\s+/)
        .filter((c) => /^(letter-|notulen-|kv-)[a-zA-Z0-9_-]+$/.test(c))
        .join(' ');
      if (safeClass) attrs.push(`class="${safeClass}"`);
    }

    if (tag === 'td' || tag === 'th') {
      const colspanMatch = rawAttrs.match(/\bcolspan\s*=\s*(?:"(\d+)"|'(\d+)'|(\d+))/i);
      if (colspanMatch) {
        const span = Number(colspanMatch[1] || colspanMatch[2] || colspanMatch[3]);
        if (span >= 1 && span <= 10) attrs.push(`colspan="${span}"`);
      }
    }

    return `<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>`;
  });

  return cleaned;
}

module.exports = { sanitizeRichHtml };
