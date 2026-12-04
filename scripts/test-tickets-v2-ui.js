// Static & CSP verification for the Tickets v2 dashboard UI module.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ICONS } from '../src/icons.js';

const TARGET = fileURLToPath(new URL('../src/dashboard/public/pages/tickets-v2.js', import.meta.url));
const UI_FILE = fileURLToPath(new URL('../src/dashboard/public/ui.js', import.meta.url));

const source = readFileSync(TARGET, 'utf8');
const uiSource = readFileSync(UI_FILE, 'utf8');
const knownIcons = new Set(Object.keys(ICONS));

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}\n`, error);
    process.exitCode = 1;
  }
}

test('ES syntax check (node --check)', () => {
  execFileSync(process.execPath, ['--check', TARGET], { stdio: 'pipe' });
});

test('Imports only from /ui.js and every imported symbol exists in ui.js', () => {
  const imports = [...source.matchAll(/import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]\s*;/g)];
  assert.ok(imports.length > 0, 'Expected at least one import from /ui.js');
  for (const [, spec, from] of imports) {
    assert.equal(from, '/ui.js', `Unexpected import source: ${from}`);
    const match = /\{([\s\S]*?)\}/.exec(spec);
    assert.ok(match, 'Expected named imports from /ui.js');
    const names = match[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
    const uiExports = new Set([
      ...[...uiSource.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)].map((m) => m[1]),
      ...[...uiSource.matchAll(/export\s+const\s+(\w+)/g)].map((m) => m[1]),
    ]);
    for (const name of names) {
      assert.ok(uiExports.has(name), `Imported symbol "${name}" is not exported by src/dashboard/public/ui.js`);
    }
  }
});

test('Exports ticketsPage with expected page contract', () => {
  assert.match(source, /export\s+const\s+ticketsPage\s*=\s*\{/);
  assert.match(source, /\bkey:\s*'tickets'/);
  assert.match(source, /\bmodule:\s*'tickets'/);
  assert.match(source, /\blabel:\s*'Tickets'/);
  assert.match(source, /\bicon:\s*'ticket'/);
  assert.match(source, /\bgroup:\s*'Tools'/);
  assert.match(source, /\bintro:\s*['"`]/);
  assert.match(source, /\bform\s*\(\s*ctx\s*\)/);
  assert.match(source, /\bpreview\s*\(\s*ctx\s*\)/);
  assert.match(source, /\bextra\s*[:(]/);
});

test('Every icon name exists in src/icons.js', () => {
  const found = new Set();
  const extractStrings = (expr) => {
    for (const m of expr.matchAll(/['"]([a-z0-9-]+)['"]/g)) found.add(m[1]);
  };

  // icon('name', ...) or icon(cond ? 'a' : 'b', ...)
  for (const m of source.matchAll(/\bicon\(\s*([^,)]+)/g)) extractStrings(m[1]);
  // { icon: 'name' } or { icon: cond ? 'a' : 'b' }
  for (const m of source.matchAll(/\bicon\s*:\s*([^,}\n]+)/g)) extractStrings(m[1]);
  // alert('tone', 'iconName', ...)
  for (const m of source.matchAll(/\balert\(\s*['"][^'"]+['"]\s*,\s*([^,)]+)/g)) extractStrings(m[1]);
  // dcEmpty('iconName', ...)
  for (const m of source.matchAll(/\bdcEmpty\(\s*([^,)]+)/g)) extractStrings(m[1]);

  assert.ok(found.size >= 10, `Expected icon usages to be detected, found only ${found.size}`);
  const missing = [...found].filter((name) => !knownIcons.has(name));
  assert.deepEqual(missing, [], `Unknown icon names not in src/icons.js: ${missing.join(', ')}`);
});

test('Strict CSP: no innerHTML, eval, new Function, or inline style attributes', () => {
  const forbidden = [
    [/\binnerHTML\b/, 'innerHTML'],
    [/\bouterHTML\b/, 'outerHTML'],
    [/\binsertAdjacentHTML\b/, 'insertAdjacentHTML'],
    [/\bdocument\.write\b/, 'document.write'],
    [/\beval\s*\(/, 'eval('],
    [/\bnew\s+Function\s*\(/, 'new Function('],
    [/\bstyle\s*=\s*['"][^'"]*['"]/, 'inline style="..." attribute'],
    [/setAttribute\(\s*['"]style['"]/, "setAttribute('style', ...)"],
    [/<script\b/i, 'inline <script> tag'],
  ];
  for (const [re, label] of forbidden) {
    assert.equal(re.test(source), false, `Forbidden CSP pattern found: ${label}`);
  }
});

test('No hardcoded non-Discord-CDN third-party URLs in source or <img> tags', () => {
  const urls = [...source.matchAll(/https?:\/\/[^\s'"`<>)]+/gi)].map((m) => m[0]);
  for (const url of urls) {
    assert.match(
      url,
      /^https:\/\/cdn\.discordapp\.com\//i,
      `Disallowed hardcoded third-party URL found: ${url}`,
    );
  }

  // Every h('img', ...) call must use a Discord CDN guarded source or DEFAULT_AVATAR.
  const imgCalls = [...source.matchAll(/h\(\s*['"]img['"]\s*,\s*\{([^}]+)\}/g)];
  assert.ok(imgCalls.length > 0, 'Expected at least one <img> rendered for Discord avatars/attachments');
  assert.match(source, /DISCORD_CDN_RE\s*=\s*\/\^https:\\\/\\\/cdn\\\.discordapp\\\.com\\\//);
  for (const [full, props] of imgCalls) {
    assert.match(props, /\bsrc\s*:/, `Expected src prop in ${full}`);
    assert.doesNotMatch(props, /\bsrc\s*:\s*['"]https?:\/\/(?!cdn\.discordapp\.com\/)/i, `Non-Discord-CDN image src: ${full}`);
  }
});

console.log(`\ntickets-v2 UI check: ${passed} passed.`);
