// Dashboard branding: the custom CSS an owner can add, cleaned before it is served.
// The CSS is a normal same-origin stylesheet (/custom.css), so the Content Security Policy still
// holds. Anything that could load another site's file or break out of the stylesheet is removed.

export const CSS_LIMIT = 20_000;

const CDN = /^https:\/\/cdn\.discordapp\.com\//i;
// A scheme (https:, data:, javascript:, mailto:) or a protocol-relative address.
const ABSOLUTE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

function safeTarget(raw) {
  const target = raw.trim();
  if (!target) return false;
  // Backslashes are CSS escapes; browsers turn "/\host" into a protocol-relative address.
  if (target.includes('\\') || /[\u0000-\u001f\u007f]/.test(target)) return false;
  if (target.startsWith('//')) return false;
  if (ABSOLUTE.test(target)) return CDN.test(target);
  // A relative path stays on this site.
  return true;
}

// Removes @import, outside url(...) targets, expression(), </style and javascript:.
export function sanitizeCss(css) {
  let out = typeof css === 'string' ? css : '';
  if (!out) return '';
  out = out.slice(0, CSS_LIMIT);
  out = out.replace(/@import[^;{}]*(?:;|$)/gi, '');
  out = out.replace(/<\/style/gi, '');
  out = out.replace(/expression\s*\(/gi, '');
  out = out.replace(/javascript\s*:/gi, '');
  out = out.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (match, _quote, target) => (safeTarget(target) ? match : 'none'));
  return out;
}
