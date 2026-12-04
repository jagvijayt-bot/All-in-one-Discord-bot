// Standalone verification suite for Phase 3: visual welcome banners & leveling rank cards.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-phase3-'));
process.env.DATA_DIR = dataDir;

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const readPngDims = (buf) => ({
  width: buf.readUInt32BE(16),
  height: buf.readUInt32BE(20),
});

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS ${name}`);
  } catch (error) {
    console.error(`  FAIL ${name}\n`, error);
    process.exitCode = 1;
  }
}

try {
  const cards = await import('../src/cards.js');
  const settings = await import('../src/settings.js');
  const { sql } = await import('../src/db.js');
  const welcome = await import('../src/features/welcome.js');
  const levelingMod = await import('../src/features/leveling.js');

  await test('bundled SIL OFL TTF fonts and licenses exist in src/fonts/', () => {
    const fontsDir = fileURLToPath(new URL('../src/fonts', import.meta.url));
    const required = [
      'SpaceGrotesk-Regular.ttf',
      'SpaceGrotesk-Bold.ttf',
      'JetBrainsMono-Medium.ttf',
      'JetBrainsMono-Bold.ttf',
      'OFL-SpaceGrotesk.txt',
      'OFL-JetBrainsMono.txt',
    ];
    for (const file of required) {
      const full = join(fontsDir, file);
      assert.ok(existsSync(full), `missing ${file}`);
      assert.ok(statSync(full).size > 1000, `${file} is unexpectedly small`);
    }
    assert.ok(cards.FONT_FILES.length >= 4);
    for (const fontPath of cards.FONT_FILES) {
      assert.ok(existsSync(fontPath), `FONT_FILES entry missing: ${fontPath}`);
    }
  });

  await test('Resvg renders real text pixels with loadSystemFonts: false', () => {
    const opts = { font: { fontFiles: cards.FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Space Grotesk' } };
    const countLit = (svg) => {
      const px = new Resvg(svg, opts).render().pixels;
      let lit = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] > 80 || px[i + 1] > 80 || px[i + 2] > 80) lit++;
      return lit;
    };
    const empty = countLit('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="80"><rect width="400" height="80" fill="#000"/></svg>');
    const sgReg = countLit('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="80"><rect width="400" height="80" fill="#000"/><text x="20" y="52" font-family="Space Grotesk" font-weight="400" font-size="36" fill="#fff">Melon Studio</text></svg>');
    const sgBold = countLit('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="80"><rect width="400" height="80" fill="#000"/><text x="20" y="52" font-family="Space Grotesk" font-weight="700" font-size="36" fill="#fff">Melon Studio</text></svg>');
    const jbmMed = countLit('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="80"><rect width="400" height="80" fill="#000"/><text x="20" y="52" font-family="JetBrains Mono" font-weight="500" font-size="28" fill="#fff">RANK #42 XP</text></svg>');
    const jbmBold = countLit('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="80"><rect width="400" height="80" fill="#000"/><text x="20" y="52" font-family="JetBrains Mono" font-weight="700" font-size="28" fill="#fff">RANK #42 XP</text></svg>');
    assert.equal(empty, 0);
    assert.ok(sgReg > 1000 && sgBold > sgReg, `Space Grotesk Regular (${sgReg}) < Bold (${sgBold})`);
    assert.ok(jbmMed > 1000 && jbmBold > jbmMed, `JetBrains Mono Medium (${jbmMed}) < Bold (${jbmBold})`);
  });

  await test('XML escaping and color sanitization protect SVG output', async () => {
    const evil = '<script>alert("x")</script>&\'"';
    const escaped = cards.escXml(evil);
    assert.ok(!escaped.includes('<') && !escaped.includes('>'));
    assert.ok(escaped.includes('&lt;script&gt;') && escaped.includes('&amp;') && escaped.includes('&quot;') && escaped.includes('&apos;'));

    const wSvg = cards.welcomeCardSvg({
      username: evil,
      serverName: evil,
      title: evil,
      subtitle: evil,
      style: 'accent',
      colors: { primary: '" onclick="evil()' },
    });
    assert.ok(!wSvg.includes('<script>'));
    assert.ok(!wSvg.includes('onclick='));
    assert.ok(wSvg.includes('#3fb950'), 'invalid color falls back to default primary');

    const rSvg = cards.rankCardSvg({
      username: evil,
      rank: 1,
      level: 5,
      currentXp: 50,
      neededXp: 100,
      totalXp: 500,
      colors: { primary: 'javascript:bad' },
    });
    assert.ok(!rSvg.includes('<script>'));
    assert.ok(!rSvg.includes('javascript:'));

    const wPng = await cards.renderWelcomeCard({ username: evil, title: evil, subtitle: evil, serverName: evil, avatarUrl: null });
    assert.ok(wPng.subarray(0, 8).equals(PNG_SIG));
    const rPng = await cards.renderRankCard({ username: evil, rank: 1, level: 5, currentXp: 50, neededXp: 100, totalXp: 500, avatarUrl: null });
    assert.ok(rPng.subarray(0, 8).equals(PNG_SIG));
  });

  await test('avatar loader enforces SSRF allowlist, content-type, 2MB cap, and LRU cache', async () => {
    const realFetch = globalThis.fetch;
    let calls = 0;
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    try {
      globalThis.fetch = async (url) => {
        calls += 1;
        if (String(url).includes('html-type')) {
          return new Response('<html>nope</html>', { status: 200, headers: { 'content-type': 'text/html' } });
        }
        if (String(url).includes('svg-type')) {
          return new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } });
        }
        if (String(url).includes('too-big')) {
          return new Response(Buffer.alloc(2 * 1024 * 1024 + 16), { status: 200, headers: { 'content-type': 'image/png' } });
        }
        return new Response(tinyPng, { status: 200, headers: { 'content-type': 'image/png' } });
      };

      // Disallowed URLs must never touch fetch.
      const disallowed = [
        null,
        '',
        'http://cdn.discordapp.com/avatars/1/a.png',
        'https://evil.example/a.png',
        'https://cdn.discordapp.com.evil.example/a.png',
        'https://169.254.169.254/latest/meta-data/',
        'https://cdn.discordapp.com:8443/avatars/1/a.png',
        'https://user:pass@cdn.discordapp.com/avatars/1/a.png',
        'file:///etc/passwd',
      ];
      for (const bad of disallowed) {
        assert.equal(await cards.fetchAvatarDataUri(bad), null, `should reject ${bad}`);
      }
      assert.equal(calls, 0, 'disallowed URLs must not trigger any network request');

      // Non-image / SVG / >2MB rejected.
      assert.equal(await cards.fetchAvatarDataUri('https://cdn.discordapp.com/avatars/1/html-type.png'), null);
      assert.equal(await cards.fetchAvatarDataUri('https://cdn.discordapp.com/avatars/1/svg-type.png'), null);
      assert.equal(await cards.fetchAvatarDataUri('https://cdn.discordapp.com/avatars/1/too-big.png'), null);
      assert.equal(calls, 3);

      // Valid PNG fetched once, then served from LRU cache.
      const okUrl = 'https://cdn.discordapp.com/avatars/1/good.png';
      const first = await cards.fetchAvatarDataUri(okUrl);
      const second = await cards.fetchAvatarDataUri(okUrl);
      assert.ok(first?.startsWith('data:image/png;base64,'));
      assert.equal(first, second);
      assert.equal(calls, 4, 'second fetch should hit LRU cache');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  await test('renderWelcomeCard works for all 3 styles (accent, minimal, pixel)', async () => {
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('should not fetch disallowed or null avatar URLs');
    };
    try {
      const outputs = new Map();
      for (const style of ['accent', 'minimal', 'pixel']) {
        const png = await cards.renderWelcomeCard({
          username: 'Alex Mercer',
          memberCount: 42,
          serverName: 'Melon Studio',
          title: 'Welcome to Melon Studio',
          subtitle: 'Member #42',
          style,
          avatarUrl: style === 'pixel' ? 'https://evil.example/nope.png' : null,
          colors: { primary: '#3fb950' },
        });
        assert.ok(Buffer.isBuffer(png), `${style} returns Buffer`);
        assert.ok(png.subarray(0, 8).equals(PNG_SIG), `${style} PNG signature`);
        assert.ok(png.length > 5000, `${style} PNG > 5 KB (got ${png.length})`);
        assert.deepEqual(readPngDims(png), { width: 900, height: 300 }, `${style} dimensions 900x300`);
        outputs.set(style, png);
      }
      assert.equal(fetchCalls, 0);
      assert.ok(!outputs.get('accent').equals(outputs.get('minimal')), 'accent and minimal differ');
      assert.ok(!outputs.get('accent').equals(outputs.get('pixel')), 'accent and pixel differ');
      assert.ok(!outputs.get('minimal').equals(outputs.get('pixel')), 'minimal and pixel differ');

      // Long strings truncate gracefully without throwing.
      const longPng = await cards.renderWelcomeCard({
        username: 'A'.repeat(120),
        title: 'Welcome to '.concat('Supercalifragilistic '.repeat(10)),
        subtitle: 'Member #999999999 — '.concat('Long subtitle '.repeat(10)),
        style: 'accent',
        avatarUrl: null,
        colors: { primary: '#4493f8' },
      });
      assert.ok(longPng.subarray(0, 8).equals(PNG_SIG));
      assert.deepEqual(readPngDims(longPng), { width: 900, height: 300 });
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  await test('renderRankCard produces valid 900x240 PNG and clamps progress bar (0%, 50%, 100%)', async () => {
    const svg0 = cards.rankCardSvg({ username: 'Zero', rank: null, level: 0, currentXp: 0, neededXp: 100, totalXp: 0 });
    assert.ok(svg0.includes('UNRANKED'));
    assert.ok(!svg0.includes('url(#rk-fill)'), '0% progress renders no fill rect');

    const svgNeg = cards.rankCardSvg({ username: 'Neg', rank: 9, level: 1, currentXp: -25, neededXp: 100, totalXp: 100 });
    assert.ok(!svgNeg.includes('url(#rk-fill)'), 'negative XP clamps to 0%');

    const svg50 = cards.rankCardSvg({ username: 'Half', rank: 5, level: 4, currentXp: 50, neededXp: 100, totalXp: 850 });
    assert.ok(svg50.includes('url(#rk-fill)'));
    assert.ok(svg50.includes('50%'));
    assert.ok(svg50.includes('#5'));

    const svg100 = cards.rankCardSvg({ username: 'Full', rank: 1, level: 20, currentXp: 100, neededXp: 100, totalXp: 25000 });
    const svgOver = cards.rankCardSvg({ username: 'Over', rank: 1, level: 20, currentXp: 999, neededXp: 100, totalXp: 25000 });
    const matchFill = (s) => Number(s.match(/width="(\d+)" height="19" fill="url\(#rk-fill\)"/)?.[1] ?? -1);
    const w50 = matchFill(svg50);
    const w100 = matchFill(svg100);
    const wOver = matchFill(svgOver);
    assert.ok(w50 > 300 && w50 < 340, `50% fill width ~324 (got ${w50})`);
    assert.equal(w100, 647, `100% fill width is 647 (got ${w100})`);
    assert.equal(wOver, 647, `>100% clamps to 647 (got ${wOver})`);

    for (const [label, cur, need] of [['0%', 0, 100], ['50%', 50, 100], ['100%', 100, 100]]) {
      const png = await cards.renderRankCard({
        username: `Player ${label}`,
        rank: 2,
        level: 7,
        currentXp: cur,
        neededXp: need,
        totalXp: 3450,
        avatarUrl: null,
        colors: { primary: '#3fb950' },
      });
      assert.ok(Buffer.isBuffer(png));
      assert.ok(png.subarray(0, 8).equals(PNG_SIG), `${label} PNG signature`);
      assert.ok(png.length > 5000, `${label} PNG > 5 KB (got ${png.length})`);
      assert.deepEqual(readPngDims(png), { width: 900, height: 240 }, `${label} dimensions 900x240`);
    }
  });

  await test('welcome.js sends welcome.png attachment when welcome.card is true', async () => {
    const guildId = '300000000000000001';
    const channelId = '300000000000000002';
    const sent = [];
    const channel = {
      id: channelId,
      isTextBased: () => true,
      async send(payload) {
        sent.push(payload);
        return { id: 'msg1' };
      },
    };
    const member = {
      id: '300000000000000003',
      displayName: 'Melon Tester',
      toString: () => '<@300000000000000003>',
      user: {
        username: 'melontester',
        displayAvatarURL: () => 'https://not-discord.invalid/skip.png',
      },
      guild: {
        id: guildId,
        name: 'Melon Test Guild',
        memberCount: 77,
        channels: { cache: new Map([[channelId, channel]]) },
      },
    };

    // Case 1: card = true, embed = true -> embed image attachment://welcome.png, no thumbnail, file attached
    settings.patchGuild(guildId, {
      welcome: { channel: channelId, card: true, embed: true, cardStyle: 'pixel', cardTitle: 'Welcome to {server}', cardSubtitle: 'Member #{count}' },
    });
    await welcome.sendWelcome(member);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].files?.length, 1);
    assert.equal(sent[0].files[0].name, 'welcome.png');
    assert.ok(sent[0].files[0].attachment.subarray(0, 8).equals(PNG_SIG));
    assert.equal(sent[0].embeds?.[0]?.data?.image?.url, 'attachment://welcome.png');
    assert.equal(sent[0].embeds?.[0]?.data?.thumbnail, undefined, 'omits duplicate thumbnail');

    // Case 2: card = true, embed = false -> plain content + file attached
    settings.patchGuild(guildId, { welcome: { embed: false } });
    await welcome.sendWelcome(member);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].embeds, undefined);
    assert.ok(typeof sent[1].content === 'string' && sent[1].content.includes('Melon Test Guild'));
    assert.equal(sent[1].files?.length, 1);
    assert.equal(sent[1].files[0].name, 'welcome.png');

    // Case 3: card = false, embed = true -> standard embed with thumbnail, no files
    settings.patchGuild(guildId, { welcome: { card: false, embed: true } });
    await welcome.sendWelcome(member);
    assert.equal(sent.length, 3);
    assert.equal(sent[2].files, undefined);
    assert.ok(sent[2].embeds?.[0]?.data?.thumbnail?.url);
  });

  await test('leveling.js /rank sends rank.png when rankCard is true and embed when false', async () => {
    const guildId = '400000000000000001';
    const userId = '400000000000000002';
    sql('INSERT INTO levels (guild_id, user_id, xp) VALUES (?, ?, ?)').run(guildId, userId, 420);

    const rankCmd = levelingMod.default.commands.find((c) => c.data.name === 'rank');
    assert.ok(rankCmd, '/rank command exists');

    const makeInteraction = () => {
      const state = { deferred: false, replied: false, replyPayload: null };
      const user = {
        id: userId,
        username: 'ranktester',
        globalName: 'Rank Tester',
        bot: false,
        displayAvatarURL: () => 'https://not-discord.invalid/skip.png',
      };
      return {
        state,
        interaction: {
          guildId,
          user,
          member: { displayName: 'Rank Tester' },
          get deferred() { return state.deferred; },
          get replied() { return state.replied; },
          options: {
            getUser: () => null,
            getMember: () => null,
          },
          async deferReply() { state.deferred = true; },
          async editReply(payload) { state.replied = true; state.replyPayload = payload; },
          async reply(payload) { state.replied = true; state.replyPayload = payload; },
        },
      };
    };

    // Default rankCard = true -> defers and sends rank.png attachment
    const on = makeInteraction();
    await rankCmd.run(on.interaction);
    assert.equal(on.state.deferred, true, 'defers reply before rendering');
    assert.equal(on.state.replyPayload?.files?.length, 1);
    assert.equal(on.state.replyPayload.files[0].name, 'rank.png');
    const png = on.state.replyPayload.files[0].attachment;
    assert.ok(png.subarray(0, 8).equals(PNG_SIG));
    assert.deepEqual(readPngDims(png), { width: 900, height: 240 });

    // rankCard = false -> falls back to classic embed without deferring
    settings.patchGuild(guildId, { leveling: { rankCard: false } });
    const off = makeInteraction();
    await rankCmd.run(off.interaction);
    assert.equal(off.state.deferred, false);
    assert.equal(off.state.replyPayload?.files, undefined);
    assert.equal(off.state.replyPayload?.embeds?.length, 1);
  });
} finally {
  rmSync(dataDir, { recursive: true, force: true });
}

console.log(process.exitCode ? 'Some Phase 3 tests failed.' : `All ${passed} Phase 3 tests passed.`);
