// Visual card renderer for welcome banners and leveling rank cards.
// Renders deterministic PNGs via @resvg/resvg-js with bundled SIL OFL TTF fonts so text works
// identically on minimal Linux containers without system fonts installed.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const FONTS_DIR = fileURLToPath(new URL('./fonts', import.meta.url));
export const FONT_FILES = [
  join(FONTS_DIR, 'SpaceGrotesk-Regular.ttf'),
  join(FONTS_DIR, 'SpaceGrotesk-Bold.ttf'),
  join(FONTS_DIR, 'JetBrainsMono-Medium.ttf'),
  join(FONTS_DIR, 'JetBrainsMono-Bold.ttf'),
];

const RESVG_OPTIONS = {
  font: {
    fontFiles: FONT_FILES,
    loadSystemFonts: false,
    defaultFontFamily: 'Space Grotesk',
  },
};

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;
const SAFE_DATA_URI_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const DEFAULT_ACCENT = '#3fb950';

// Melon dark studio palette (matches dashboard theme).
const STUDIO = {
  void: '#070a08',
  soil: '#0c110c',
  panel: '#111710',
  raise: '#172016',
  line: '#22301e',
  lineStrong: '#2f4229',
  bone: '#ece8dd',
  stone: '#9aa694',
  stoneDim: '#8a9784',
  ink: '#07100a',
};

const AVATAR_HOST = 'cdn.discordapp.com';
const AVATAR_TIMEOUT_MS = 3500;
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
const AVATAR_ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const AVATAR_CACHE_MAX = 50;
const AVATAR_CACHE_TTL_MS = 5 * 60 * 1000;

const avatarCache = new Map(); // url -> { uri, expiresAt }

export function escXml(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\r\n\t]/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function cleanText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
}

function safeColor(hex, fallback = DEFAULT_ACCENT) {
  return typeof hex === 'string' && HEX_COLOR_RE.test(hex.trim()) ? hex.trim().toLowerCase() : fallback;
}

function safeDataUri(uri) {
  return typeof uri === 'string' && SAFE_DATA_URI_RE.test(uri) ? uri : null;
}

function hexToRgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

function mixHex(a, b, t) {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return rgbToHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// High-contrast ink on an accent fill (dark ink on bright accents, bone on dark accents).
function contrastOn(hex) {
  return 1.05 / (luminance(hex) + 0.05) >= 3.0 ? STUDIO.bone : STUDIO.ink;
}

// Ensures accent-colored text stays legible on dark studio surfaces even for very dark palettes.
function readableAccent(hex) {
  return luminance(hex) < 0.14 ? mixHex(hex, STUDIO.bone, 0.45) : hex;
}

// Approximate character advance width in pixels for Space Grotesk / JetBrains Mono.
function charWidth(ch, fontSize, { mono = false, bold = false, letterSpacing = 0 } = {}) {
  const cp = ch.codePointAt(0) ?? 0;
  let factor;
  if (cp > 0x2e7f) {
    factor = 1.04;
  } else if (mono) {
    factor = 0.61;
  } else if (ch === ' ') {
    factor = 0.28;
  } else if ("ilI1!|.,:;'\`".includes(ch)) {
    factor = 0.31;
  } else if ('tfrj()[]/-'.includes(ch)) {
    factor = 0.41;
  } else if ('WMmw@%#&'.includes(ch)) {
    factor = 0.84;
  } else if (cp >= 65 && cp <= 90) {
    factor = 0.66;
  } else {
    factor = 0.56;
  }
  return fontSize * factor * (bold && !mono ? 1.05 : 1) + letterSpacing;
}

function measureText(text, fontSize, opts) {
  let w = 0;
  for (const ch of Array.from(text)) w += charWidth(ch, fontSize, opts);
  return w;
}

function fitText(raw, maxWidthPx, fontSize, opts = {}) {
  const text = cleanText(raw);
  if (!text) return '';
  if (measureText(text, fontSize, opts) <= maxWidthPx) return text;
  const ellipsisWidth = fontSize * (opts.mono ? 0.62 : 0.75);
  const limit = Math.max(0, maxWidthPx - ellipsisWidth);
  const chars = Array.from(text);
  let out = '';
  let w = 0;
  for (const ch of chars) {
    const cw = charWidth(ch, fontSize, opts);
    if (w + cw > limit) break;
    out += ch;
    w += cw;
  }
  return `${out.trimEnd()}…`;
}

function initialsFrom(username) {
  const clean = cleanText(username);
  if (!clean) return '?';
  const parts = clean.split(/[\s._\-/]+/).filter(Boolean);
  const pick = (s) => {
    for (const ch of Array.from(s)) {
      if (/[\p{L}\p{N}]/u.test(ch)) return ch.toUpperCase();
    }
    return '';
  };
  if (parts.length >= 2) {
    const a = pick(parts[0]);
    const b = pick(parts[1]);
    if (a && b) return `${a}${b}`;
  }
  const letters = Array.from(clean).filter((ch) => /[\p{L}\p{N}]/u.test(ch));
  if (letters.length >= 2) return `${letters[0]}${letters[1]}`.toUpperCase();
  if (letters.length === 1) return letters[0].toUpperCase();
  return '?';
}

function notchedPolygon(x, y, w, h, n) {
  return [
    `${x},${y + n}`, `${x + n},${y + n}`, `${x + n},${y}`,
    `${x + w - n},${y}`, `${x + w - n},${y + n}`, `${x + w},${y + n}`,
    `${x + w},${y + h - n}`, `${x + w - n},${y + h - n}`, `${x + w - n},${y + h}`,
    `${x + n},${y + h}`, `${x + n},${y + h - n}`, `${x},${y + h - n}`,
  ].join(' ');
}

export function isAllowedAvatarUrl(avatarUrl) {
  if (typeof avatarUrl !== 'string' || !avatarUrl || avatarUrl.length > 2048) return false;
  try {
    const u = new URL(avatarUrl);
    return u.protocol === 'https:' && u.hostname === AVATAR_HOST && u.port === '' && !u.username && !u.password;
  } catch {
    return false;
  }
}

function cacheGet(key) {
  const entry = avatarCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    avatarCache.delete(key);
    return null;
  }
  avatarCache.delete(key);
  avatarCache.set(key, entry);
  return entry.uri;
}

function cacheSet(key, uri) {
  avatarCache.delete(key);
  avatarCache.set(key, { uri, expiresAt: Date.now() + AVATAR_CACHE_TTL_MS });
  while (avatarCache.size > AVATAR_CACHE_MAX) {
    avatarCache.delete(avatarCache.keys().next().value);
  }
}

// Fetches a Discord CDN avatar safely (SSRF-restricted, 3.5s timeout, 2MB cap, 5-min LRU cache).
export async function fetchAvatarDataUri(avatarUrl) {
  if (!isAllowedAvatarUrl(avatarUrl)) return null;
  const cached = cacheGet(avatarUrl);
  if (cached) return cached;

  try {
    const res = await fetch(avatarUrl, {
      signal: AbortSignal.timeout(AVATAR_TIMEOUT_MS),
      redirect: 'error',
      headers: { Accept: 'image/png, image/jpeg, image/webp' },
    });
    if (!res.ok) return null;

    const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!AVATAR_ALLOWED_TYPES.has(mime)) return null;

    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > AVATAR_MAX_BYTES) return null;

    let buf;
    if (res.body) {
      const chunks = [];
      let total = 0;
      for await (const chunk of res.body) {
        total += chunk.byteLength;
        if (total > AVATAR_MAX_BYTES) return null;
        chunks.push(chunk);
      }
      if (total === 0) return null;
      buf = Buffer.concat(chunks, total);
    } else {
      const ab = await res.arrayBuffer();
      if (ab.byteLength === 0 || ab.byteLength > AVATAR_MAX_BYTES) return null;
      buf = Buffer.from(ab);
    }

    const uri = `data:${mime};base64,${buf.toString('base64')}`;
    cacheSet(avatarUrl, uri);
    return uri;
  } catch {
    return null;
  }
}

function renderCircleAvatar({ cx, cy, r, avatarDataUri, username, accent, ringStyle = 'accent' }) {
  const safeUri = safeDataUri(avatarDataUri);
  const clipId = `av-${cx}-${cy}`;
  const initials = escXml(initialsFrom(username));
  const ink = contrastOn(accent);
  const accentDark = mixHex(accent, STUDIO.void, 0.32);

  const rings =
    ringStyle === 'minimal'
      ? `<circle cx="${cx}" cy="${cy}" r="${r + 5}" fill="none" stroke="${STUDIO.lineStrong}" stroke-width="1.5"/>
  <circle cx="${cx}" cy="${cy}" r="${r + 2}" fill="none" stroke="${accent}" stroke-opacity="0.7" stroke-width="2"/>`
      : `<circle cx="${cx}" cy="${cy}" r="${r + 10}" fill="none" stroke="${accent}" stroke-opacity="0.22" stroke-width="2"/>
  <circle cx="${cx}" cy="${cy}" r="${r + 4}" fill="none" stroke="${accent}" stroke-width="3.5"/>`;

  const inner = safeUri
    ? `<clipPath id="${clipId}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="${STUDIO.raise}"/>
  <image href="${safeUri}" x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice"/>`
    : `<defs><linearGradient id="mg-${clipId}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${accent}"/><stop offset="100%" stop-color="${accentDark}"/></linearGradient></defs>
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#mg-${clipId})"/>
  <circle cx="${cx}" cy="${cy}" r="${r - 1}" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="1.5"/>
  <text x="${cx}" y="${cy + Math.round(r * 0.25)}" text-anchor="middle" font-family="Space Grotesk" font-weight="700" font-size="${Math.round(r * 0.72)}" fill="${ink}">${initials}</text>`;

  return `${rings}
  <circle cx="${cx}" cy="${cy}" r="${r + 1}" fill="${STUDIO.soil}"/>
  ${inner}`;
}

function renderPixelAvatar({ x, y, size, avatarDataUri, username, accent }) {
  const safeUri = safeDataUri(avatarDataUri);
  const initials = escXml(initialsFrom(username));
  const ink = contrastOn(accent);
  const accentDark = mixHex(accent, STUDIO.void, 0.35);
  const pad = 6;
  const innerSize = size - pad * 2;
  const cx = x + size / 2;
  const cy = y + size / 2;

  const outerPts = notchedPolygon(x, y, size, size, 10);
  const midPts = notchedPolygon(x + 3, y + 3, size - 6, size - 6, 8);
  const innerPts = notchedPolygon(x + pad, y + pad, innerSize, innerSize, 7);

  const inner = safeUri
    ? `<clipPath id="px-av"><polygon points="${innerPts}"/></clipPath>
  <polygon points="${innerPts}" fill="${STUDIO.raise}"/>
  <image href="${safeUri}" x="${x + pad}" y="${y + pad}" width="${innerSize}" height="${innerSize}" clip-path="url(#px-av)" preserveAspectRatio="xMidYMid slice"/>`
    : `<defs><linearGradient id="px-mg" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${accent}"/><stop offset="100%" stop-color="${accentDark}"/></linearGradient></defs>
  <polygon points="${innerPts}" fill="url(#px-mg)"/>
  <text x="${cx}" y="${cy + 16}" text-anchor="middle" font-family="Space Grotesk" font-weight="700" font-size="46" fill="${ink}">${initials}</text>`;

  return `<polygon points="${outerPts}" fill="${accent}"/>
  <polygon points="${midPts}" fill="${STUDIO.void}"/>
  ${inner}`;
}

function welcomeAccentSvg({ title, username, subtitle, serverName, avatarDataUri, accent }) {
  const accentText = readableAccent(accent);
  const textX = 252;
  const maxW = 540;

  const titleSize = measureText(title, 34, { bold: true }) > maxW ? 28 : 34;
  const fitTitle = escXml(fitText(title, maxW, titleSize, { bold: true }));
  const userSize = measureText(username, 24) > maxW - 22 ? 20 : 24;
  const fitUser = escXml(fitText(username, maxW - 22, userSize));
  const fitSub = subtitle ? escXml(fitText(subtitle, maxW - 44, 14, { mono: true })) : '';
  const subTextWidth = fitSub ? measureText(fitText(subtitle, maxW - 44, 14, { mono: true }), 14, { mono: true }) : 0;
  const badgeW = fitSub ? Math.min(maxW, Math.max(110, Math.round(subTextWidth + 44))) : 0;

  const eyebrow = serverName && !title.toLowerCase().includes(serverName.toLowerCase())
    ? escXml(fitText(serverName.toUpperCase(), maxW, 11, { mono: true, letterSpacing: 1.2 }))
    : '';

  const titleY = eyebrow ? 118 : 112;
  const userY = eyebrow ? 158 : 156;
  const badgeY = eyebrow ? 186 : 186;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300" viewBox="0 0 900 300">
  <defs>
    <clipPath id="card-clip"><rect width="900" height="300" rx="16"/></clipPath>
    <clipPath id="text-clip"><rect x="${textX - 4}" y="24" width="${maxW + 16}" height="252"/></clipPath>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${STUDIO.soil}"/>
      <stop offset="100%" stop-color="${STUDIO.panel}"/>
    </linearGradient>
    <radialGradient id="av-glow" cx="144" cy="150" r="150" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="diag-grad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="${accent}" stop-opacity="0.04"/>
    </linearGradient>
    <linearGradient id="stripe-grad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.95"/>
      <stop offset="100%" stop-color="${accent}" stop-opacity="0.25"/>
    </linearGradient>
    <pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="1.2" fill="${STUDIO.bone}" fill-opacity="0.07"/>
    </pattern>
  </defs>
  <g clip-path="url(#card-clip)">
    <rect width="900" height="300" fill="url(#bg)"/>
    <rect x="240" y="0" width="660" height="300" fill="url(#dots)"/>
    <circle cx="144" cy="150" r="150" fill="url(#av-glow)"/>
    <polygon points="815,0 900,0 900,300 725,300" fill="url(#diag-grad)"/>
    <polygon points="798,0 806,0 716,300 708,300" fill="url(#stripe-grad)"/>
    <rect x="0.75" y="0.75" width="898.5" height="298.5" rx="15.25" fill="none" stroke="${STUDIO.line}" stroke-width="1.5"/>
    <rect x="36" y="0" width="112" height="4" fill="${accent}"/>
    ${renderCircleAvatar({ cx: 144, cy: 150, r: 64, avatarDataUri, username, accent, ringStyle: 'accent' })}
    <g clip-path="url(#text-clip)">
      ${eyebrow ? `<text x="${textX}" y="76" font-family="JetBrains Mono" font-weight="500" font-size="11" letter-spacing="1.4" fill="${STUDIO.stoneDim}">${eyebrow}</text>` : ''}
      <text x="${textX}" y="${titleY}" font-family="Space Grotesk" font-weight="700" font-size="${titleSize}" fill="${STUDIO.bone}">${fitTitle}</text>
      <circle cx="${textX + 5}" cy="${userY - 8}" r="4.5" fill="${accent}"/>
      <text x="${textX + 20}" y="${userY}" font-family="Space Grotesk" font-weight="400" font-size="${userSize}" fill="${accentText}">${fitUser}</text>
      ${fitSub ? `
      <rect x="${textX}" y="${badgeY}" width="${badgeW}" height="34" rx="17" fill="${STUDIO.raise}"/>
      <rect x="${textX}" y="${badgeY}" width="${badgeW}" height="34" rx="17" fill="${accent}" fill-opacity="0.12" stroke="${accent}" stroke-opacity="0.55" stroke-width="1.5"/>
      <circle cx="${textX + 18}" cy="${badgeY + 17}" r="3.5" fill="${accent}"/>
      <text x="${textX + 30}" y="${badgeY + 22}" font-family="JetBrains Mono" font-weight="500" font-size="14" fill="${STUDIO.bone}">${fitSub}</text>` : ''}
    </g>
  </g>
</svg>`;
}

function welcomeMinimalSvg({ title, username, subtitle, avatarDataUri, accent }) {
  const textX = 232;
  const maxW = 616;

  const titleSize = measureText(title, 32, { bold: true }) > maxW ? 26 : 32;
  const fitTitle = escXml(fitText(title, maxW, titleSize, { bold: true }));
  const userSize = measureText(username, 22) > maxW ? 18 : 22;
  const fitUser = escXml(fitText(username, maxW, userSize));
  const fitSub = subtitle ? escXml(fitText(subtitle, maxW - 18, 13, { mono: true, letterSpacing: 0.8 })) : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300" viewBox="0 0 900 300">
  <defs>
    <clipPath id="min-clip"><rect width="900" height="300" rx="8"/></clipPath>
    <clipPath id="min-text"><rect x="${textX - 2}" y="28" width="${maxW + 8}" height="244"/></clipPath>
  </defs>
  <g clip-path="url(#min-clip)">
    <rect width="900" height="300" fill="${STUDIO.panel}"/>
    <rect x="0.75" y="0.75" width="898.5" height="298.5" rx="7.25" fill="none" stroke="${STUDIO.line}" stroke-width="1.5"/>
    <rect x="0" y="0" width="8" height="300" fill="${accent}"/>
    <line x1="8.5" y1="0" x2="8.5" y2="300" stroke="${STUDIO.void}" stroke-opacity="0.5" stroke-width="1"/>
    ${renderCircleAvatar({ cx: 132, cy: 150, r: 58, avatarDataUri, username, accent, ringStyle: 'minimal' })}
    <g clip-path="url(#min-text)">
      <text x="${textX}" y="118" font-family="Space Grotesk" font-weight="700" font-size="${titleSize}" fill="${STUDIO.bone}">${fitTitle}</text>
      <text x="${textX}" y="158" font-family="Space Grotesk" font-weight="400" font-size="${userSize}" fill="${STUDIO.stone}">${fitUser}</text>
      <rect x="${textX}" y="182" width="56" height="2.5" rx="1.25" fill="${accent}"/>
      ${fitSub ? `<text x="${textX}" y="216" font-family="JetBrains Mono" font-weight="500" font-size="13" letter-spacing="0.8" fill="${STUDIO.stoneDim}">${fitSub}</text>` : ''}
    </g>
  </g>
</svg>`;
}

function welcomePixelSvg({ title, username, subtitle, avatarDataUri, accent }) {
  const accentText = readableAccent(accent);
  const textX = 248;
  const maxW = 558;

  const titleSize = measureText(title, 32, { bold: true }) > maxW ? 26 : 32;
  const fitTitle = escXml(fitText(title, maxW, titleSize, { bold: true }));
  const userSize = measureText(username, 21, { mono: true }) > maxW ? 18 : 21;
  const fitUser = escXml(fitText(username, maxW, userSize, { mono: true }));
  const rawSub = subtitle ? fitText(subtitle, maxW - 36, 13, { mono: true }) : '';
  const fitSub = escXml(rawSub);
  const badgeW = rawSub ? Math.min(maxW, Math.max(108, Math.round(measureText(rawSub, 13, { mono: true }) + 40))) : 0;

  const outerFrame = notchedPolygon(10, 10, 880, 280, 10);
  const innerFrame = notchedPolygon(14, 14, 872, 272, 8);
  const badgePts = badgeW ? notchedPolygon(textX, 198, badgeW, 34, 4) : '';

  // Pixel mosaic accent blocks in top-right and bottom-right corners.
  const mosaic = [
    [834, 30, 0.85], [848, 30, 0.45], [820, 30, 0.25], [848, 44, 0.85], [834, 44, 0.2], [848, 58, 0.35],
    [848, 246, 0.75], [834, 246, 0.3], [848, 232, 0.22], [820, 246, 0.14],
  ]
    .map(([px, py, op]) => `<rect x="${px}" y="${py}" width="10" height="10" fill="${accent}" fill-opacity="${op}"/>`)
    .join('\n    ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300" viewBox="0 0 900 300">
  <defs>
    <clipPath id="px-text"><rect x="${textX - 2}" y="28" width="${maxW + 10}" height="244"/></clipPath>
    <pattern id="px-grid" width="16" height="16" patternUnits="userSpaceOnUse">
      <rect x="0" y="0" width="2" height="2" fill="${STUDIO.lineStrong}" fill-opacity="0.45"/>
    </pattern>
  </defs>
  <rect width="900" height="300" fill="${STUDIO.void}"/>
  <polygon points="${outerFrame}" fill="${STUDIO.lineStrong}"/>
  <polygon points="${innerFrame}" fill="${STUDIO.panel}"/>
  <rect x="24" y="24" width="852" height="252" fill="url(#px-grid)"/>
  <!-- Corner pixel brackets -->
  <rect x="22" y="22" width="14" height="4" fill="${accent}"/>
  <rect x="22" y="22" width="4" height="14" fill="${accent}"/>
  <rect x="22" y="274" width="14" height="4" fill="${accent}"/>
  <rect x="22" y="264" width="4" height="14" fill="${accent}"/>
  ${mosaic}
  ${renderPixelAvatar({ x: 64, y: 78, size: 144, avatarDataUri, username, accent })}
  <g clip-path="url(#px-text)">
    <rect x="${textX}" y="70" width="8" height="8" fill="${accent}"/>
    <text x="${textX + 16}" y="78" font-family="JetBrains Mono" font-weight="700" font-size="11" letter-spacing="1.8" fill="${accentText}">NEW MEMBER</text>
    <text x="${textX}" y="128" font-family="Space Grotesk" font-weight="700" font-size="${titleSize}" fill="${STUDIO.bone}">${fitTitle}</text>
    <text x="${textX}" y="168" font-family="JetBrains Mono" font-weight="500" font-size="${userSize}" fill="${STUDIO.stone}">${fitUser}</text>
    ${fitSub ? `
    <polygon points="${badgePts}" fill="${STUDIO.raise}"/>
    <polygon points="${badgePts}" fill="${accent}" fill-opacity="0.16" stroke="${accent}" stroke-opacity="0.75" stroke-width="1.5"/>
    <rect x="${textX + 12}" y="212" width="6" height="6" fill="${accent}"/>
    <text x="${textX + 26}" y="220" font-family="JetBrains Mono" font-weight="700" font-size="13" fill="${STUDIO.bone}">${fitSub}</text>` : ''}
  </g>
</svg>`;
}

// Synchronous SVG builder for welcome banners (900x300).
export function welcomeCardSvg({
  username = 'Member',
  memberCount = null,
  serverName = '',
  title,
  subtitle,
  style = 'accent',
  avatarDataUri = null,
  colors,
} = {}) {
  const accent = safeColor(colors?.primary);
  const cleanServer = cleanText(serverName);
  const cleanUser = cleanText(username) || 'Member';
  const resolvedTitle = cleanText(title) || (cleanServer ? `Welcome to ${cleanServer}` : 'Welcome');
  const resolvedSubtitle =
    subtitle !== undefined
      ? cleanText(subtitle)
      : memberCount != null
        ? `Member #${memberCount}`
        : '';

  const opts = {
    title: resolvedTitle,
    username: cleanUser,
    subtitle: resolvedSubtitle,
    serverName: cleanServer,
    avatarDataUri,
    accent,
  };

  if (style === 'minimal') return welcomeMinimalSvg(opts);
  if (style === 'pixel') return welcomePixelSvg(opts);
  return welcomeAccentSvg(opts);
}

// Renders a 900x300 PNG welcome banner.
export async function renderWelcomeCard({
  username = 'Member',
  memberCount = null,
  serverName = '',
  title,
  subtitle,
  style = 'accent',
  avatarUrl = null,
  colors,
} = {}) {
  const avatarDataUri = await fetchAvatarDataUri(avatarUrl);
  const svg = welcomeCardSvg({ username, memberCount, serverName, title, subtitle, style, avatarDataUri, colors });
  const out = new Resvg(svg, RESVG_OPTIONS).render().asPng();
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}

// Synchronous SVG builder for leveling rank cards (900x240).
export function rankCardSvg({
  username = 'Member',
  rank = null,
  level = 0,
  currentXp = 0,
  neededXp = 100,
  totalXp = 0,
  avatarDataUri = null,
  colors,
} = {}) {
  const accent = safeColor(colors?.primary);
  const accentText = readableAccent(accent);
  const accentBright = mixHex(accent, '#ffffff', 0.22);

  const safeLevel = Math.max(0, Math.floor(Number(level) || 0));
  const safeNeeded = Math.max(1, Math.floor(Number(neededXp) || 100));
  const safeCurrent = Math.max(0, Math.floor(Number(currentXp) || 0));
  const safeTotal = Math.max(0, Math.floor(Number(totalXp) || 0));
  const safeRank = Number.isFinite(Number(rank)) && Number(rank) > 0 ? Math.floor(Number(rank)) : null;

  const ratio = Math.max(0, Math.min(1, safeCurrent / safeNeeded));
  const pct = Math.round(ratio * 100);

  const levelVal = safeLevel.toLocaleString('en-US');
  const rankVal = safeRank ? `#${safeRank.toLocaleString('en-US')}` : 'UNRANKED';
  const curStr = safeCurrent.toLocaleString('en-US');
  const needStr = safeNeeded.toLocaleString('en-US');
  const totalStr = safeTotal.toLocaleString('en-US');

  // Size right-aligned pills dynamically so they never collide with each other or the username.
  const rightEdge = 854;
  const contentX = 204;
  const barWidth = rightEdge - contentX; // 650

  const levelPillW = Math.max(108, Math.round(measureText('LEVEL', 11, { mono: true, letterSpacing: 1 }) + measureText(levelVal, 18, { mono: true }) + 40));
  const levelPillX = rightEdge - levelPillW;

  const rankPillW = safeRank
    ? Math.max(104, Math.round(measureText('RANK', 11, { mono: true, letterSpacing: 1 }) + measureText(rankVal, 18, { mono: true }) + 40))
    : 112;
  const rankPillX = levelPillX - 12 - rankPillW;

  const maxNameW = Math.max(120, rankPillX - contentX - 20);
  const cleanUser = cleanText(username) || 'Member';
  const nameSize = measureText(cleanUser, 32, { bold: true }) > maxNameW ? 26 : 32;
  const fitUser = escXml(fitText(cleanUser, maxNameW, nameSize, { bold: true }));

  const barInnerW = barWidth - 3;
  const fillW = ratio <= 0 ? 0 : Math.min(barInnerW, Math.max(8, Math.round(barInnerW * ratio)));

  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="240" viewBox="0 0 900 240">
  <defs>
    <clipPath id="rk-clip"><rect width="900" height="240" rx="16"/></clipPath>
    <clipPath id="rk-name"><rect x="${contentX - 2}" y="36" width="${maxNameW + 6}" height="68"/></clipPath>
    <clipPath id="rk-bar"><rect x="${contentX + 1.5}" y="149.5" width="${barInnerW}" height="19" rx="9.5"/></clipPath>
    <linearGradient id="rk-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${STUDIO.soil}"/>
      <stop offset="100%" stop-color="${STUDIO.panel}"/>
    </linearGradient>
    <radialGradient id="rk-glow" cx="108" cy="120" r="130" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.20"/>
      <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="rk-top" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${accent}" stop-opacity="0.95"/>
      <stop offset="60%" stop-color="${accent}" stop-opacity="0.25"/>
      <stop offset="100%" stop-color="${accent}" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="rk-fill" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${accent}"/>
      <stop offset="100%" stop-color="${accentBright}"/>
    </linearGradient>
    <pattern id="rk-dots" width="22" height="22" patternUnits="userSpaceOnUse">
      <circle cx="2" cy="2" r="1.15" fill="${STUDIO.bone}" fill-opacity="0.06"/>
    </pattern>
  </defs>
  <g clip-path="url(#rk-clip)">
    <rect width="900" height="240" fill="url(#rk-bg)"/>
    <rect x="200" y="0" width="700" height="240" fill="url(#rk-dots)"/>
    <circle cx="108" cy="120" r="130" fill="url(#rk-glow)"/>
    <rect x="0.75" y="0.75" width="898.5" height="238.5" rx="15.25" fill="none" stroke="${STUDIO.line}" stroke-width="1.5"/>
    <rect x="0" y="0" width="900" height="3.5" fill="url(#rk-top)"/>
    ${renderCircleAvatar({ cx: 108, cy: 120, r: 58, avatarDataUri, username: cleanUser, accent, ringStyle: 'accent' })}
    <g clip-path="url(#rk-name)">
      <text x="${contentX}" y="84" font-family="Space Grotesk" font-weight="700" font-size="${nameSize}" fill="${STUDIO.bone}">${fitUser}</text>
    </g>
    <!-- Rank pill -->
    <rect x="${rankPillX}" y="52" width="${rankPillW}" height="38" rx="8" fill="${STUDIO.raise}" stroke="${STUDIO.lineStrong}" stroke-width="1.5"/>
    ${safeRank
      ? `<text x="${rankPillX + 14}" y="75" font-family="JetBrains Mono" font-weight="500" font-size="11" letter-spacing="1" fill="${STUDIO.stoneDim}">RANK</text>
    <text x="${rankPillX + rankPillW - 14}" y="77" text-anchor="end" font-family="JetBrains Mono" font-weight="700" font-size="18" fill="${STUDIO.bone}">${escXml(rankVal)}</text>`
      : `<text x="${rankPillX + rankPillW / 2}" y="76" text-anchor="middle" font-family="JetBrains Mono" font-weight="500" font-size="12" letter-spacing="1" fill="${STUDIO.stone}">UNRANKED</text>`}
    <!-- Level pill -->
    <rect x="${levelPillX}" y="52" width="${levelPillW}" height="38" rx="8" fill="${STUDIO.raise}"/>
    <rect x="${levelPillX}" y="52" width="${levelPillW}" height="38" rx="8" fill="${accent}" fill-opacity="0.16" stroke="${accent}" stroke-opacity="0.75" stroke-width="1.5"/>
    <text x="${levelPillX + 14}" y="75" font-family="JetBrains Mono" font-weight="500" font-size="11" letter-spacing="1" fill="${accentText}">LEVEL</text>
    <text x="${levelPillX + levelPillW - 14}" y="77" text-anchor="end" font-family="JetBrains Mono" font-weight="700" font-size="18" fill="${STUDIO.bone}">${escXml(levelVal)}</text>
    <!-- Progress header -->
    <text x="${contentX}" y="135" font-family="JetBrains Mono" font-weight="500" font-size="11" letter-spacing="1.1" fill="${STUDIO.stoneDim}">EXPERIENCE</text>
    <text x="${rightEdge}" y="136" text-anchor="end" font-family="JetBrains Mono" font-size="15">
      <tspan font-weight="700" fill="${STUDIO.bone}">${escXml(curStr)}</tspan><tspan font-weight="500" fill="${STUDIO.stone}"> / ${escXml(needStr)} XP</tspan>
    </text>
    <!-- Progress bar -->
    <rect x="${contentX}" y="148" width="${barWidth}" height="22" rx="11" fill="${STUDIO.void}" stroke="${STUDIO.line}" stroke-width="1.5"/>
    ${fillW > 0 ? `<g clip-path="url(#rk-bar)">
      <rect x="${contentX + 1.5}" y="149.5" width="${fillW}" height="19" fill="url(#rk-fill)"/>
      <rect x="${contentX + 1.5}" y="149.5" width="${fillW}" height="5" fill="#ffffff" fill-opacity="0.14"/>
    </g>` : ''}
    <!-- Footer stats -->
    <text x="${contentX}" y="198" font-family="JetBrains Mono" font-size="12">
      <tspan font-weight="700" fill="${accentText}">${pct}%</tspan><tspan font-weight="500" fill="${STUDIO.stoneDim}"> TO LEVEL ${escXml((safeLevel + 1).toLocaleString('en-US'))}</tspan>
    </text>
    <text x="${rightEdge}" y="198" text-anchor="end" font-family="JetBrains Mono" font-size="12">
      <tspan font-weight="500" fill="${STUDIO.stoneDim}">TOTAL </tspan><tspan font-weight="700" fill="${STUDIO.bone}">${escXml(totalStr)} XP</tspan>
    </text>
  </g>
</svg>`;
}

// Renders a 900x240 PNG rank card.
export async function renderRankCard({
  username = 'Member',
  rank = null,
  level = 0,
  currentXp = 0,
  neededXp = 100,
  totalXp = 0,
  avatarUrl = null,
  colors,
} = {}) {
  const avatarDataUri = await fetchAvatarDataUri(avatarUrl);
  const svg = rankCardSvg({ username, rank, level, currentXp, neededXp, totalXp, avatarDataUri, colors });
  const out = new Resvg(svg, RESVG_OPTIONS).render().asPng();
  return Buffer.isBuffer(out) ? out : Buffer.from(out);
}
