// Standalone Phase 5 test suite: Minecraft ping/panels and YouTube/Twitch alerts.
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'melon-phase5-'));
process.env.DATA_DIR = dataDir;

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

const { closeDatabase } = await import('../src/db.js');
const { UserError } = await import('../src/util.js');
const ping = await import('../src/minecraft-ping.js');
const minecraftMod = await import('../src/features/minecraft.js');
const alertsMod = await import('../src/features/alerts.js');

const RAKNET_MAGIC = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');

function buildBedrockPong(payloadText) {
  const payload = Buffer.from(payloadText, 'utf8');
  const buf = Buffer.alloc(35 + payload.length);
  buf[0] = 0x1c;
  buf.writeBigInt64BE(BigInt(Date.now()), 1);
  buf.writeBigInt64BE(1234567890n, 9);
  RAKNET_MAGIC.copy(buf, 17);
  buf.writeUInt16BE(payload.length, 33);
  payload.copy(buf, 35);
  return buf;
}

await test('parseAddress: host, port, IPv6, defaults and validation', () => {
  assert.deepEqual(ping.parseAddress('play.hypixel.net'), { host: 'play.hypixel.net', port: 25565, explicitPort: false });
  assert.deepEqual(ping.parseAddress('  Play.Example.NET:25566  '), { host: 'play.example.net', port: 25566, explicitPort: true });
  assert.deepEqual(ping.parseAddress('bedrock.example.net', 19132), { host: 'bedrock.example.net', port: 19132, explicitPort: false });
  assert.deepEqual(ping.parseAddress('[::1]:25565'), { host: '::1', port: 25565, explicitPort: true });
  assert.deepEqual(ping.parseAddress('[::1]', 19132), { host: '::1', port: 19132, explicitPort: false });
  assert.deepEqual(ping.parseAddress('127.0.0.1:25570'), { host: '127.0.0.1', port: 25570, explicitPort: true });

  for (const bad of ['', '   ', 'host:0', 'host:65536', 'host:abc', 'host:', '[::1', 'http://play.example.net', 'bad host']) {
    assert.throws(() => ping.parseAddress(bad), UserError, `expected UserError for ${JSON.stringify(bad)}`);
  }
});

await test('encodeVarInt / decodeVarInt: protocol vectors and bounds', () => {
  const vectors = [
    [0, [0x00]],
    [1, [0x01]],
    [127, [0x7f]],
    [128, [0x80, 0x01]],
    [255, [0xff, 0x01]],
    [25565, [0xdd, 0xc7, 0x01]],
    [2097151, [0xff, 0xff, 0x7f]],
    [2147483647, [0xff, 0xff, 0xff, 0xff, 0x07]],
    [-1, [0xff, 0xff, 0xff, 0xff, 0x0f]],
  ];
  for (const [num, expected] of vectors) {
    const encoded = ping.encodeVarInt(num);
    assert.deepEqual([...encoded], expected, `encodeVarInt(${num})`);
    const decoded = ping.decodeVarInt(encoded, 0);
    assert.deepEqual(decoded, { value: num, bytesRead: expected.length }, `decodeVarInt(${num})`);
  }

  // Non-zero offset
  const combined = Buffer.concat([Buffer.from([0xaa, 0xbb]), ping.encodeVarInt(765)]);
  assert.deepEqual(ping.decodeVarInt(combined, 2), { value: 765, bytesRead: 2 });

  // Incomplete buffer
  assert.throws(() => ping.decodeVarInt(Buffer.from([0x80])), (err) => err instanceof RangeError && err.code === 'VARINT_INCOMPLETE');

  // Exceeds 5 bytes
  assert.throws(() => ping.decodeVarInt(Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x01])), RangeError);
});

await test('stripFormatting: legacy § codes and JSON chat components', () => {
  assert.equal(ping.stripFormatting('§aWelcome to §l§6MelonCraft§r!'), 'Welcome to MelonCraft!');
  assert.equal(ping.stripFormatting('§x§a§b§c§d§e§fRGB §nTitle'), 'RGB Title');
  assert.equal(
    ping.stripFormatting({
      text: '§bMelon ',
      extra: [
        { text: '§eSMP', bold: true },
        { text: '\n§7Season 4 · 1.21' },
      ],
    }),
    'Melon SMP\nSeason 4 · 1.21',
  );
  assert.equal(ping.stripFormatting(null), '');
});

await test('parseBedrockPong: decodes RakNet 0x1c payload and rejects invalid packets', () => {
  const buf = buildBedrockPong(
    'MCPE;§aMelon §lBedrock;748;1.21.50;12;50;13253860892328930865;§7Survival World;Survival;1;19132;19133;',
  );
  const parsed = ping.parseBedrockPong(buf);
  assert.equal(parsed.editionTag, 'MCPE');
  assert.equal(parsed.motd, 'Melon Bedrock\nSurvival World');
  assert.equal(parsed.protocol, 748);
  assert.equal(parsed.version, '1.21.50');
  assert.deepEqual(parsed.players, { online: 12, max: 50, sample: [] });
  assert.equal(parsed.gamemode, 'Survival');

  // Reject wrong packet ID
  const badId = Buffer.from(buf);
  badId[0] = 0x1b;
  assert.throws(() => ping.parseBedrockPong(badId));

  // Reject bad magic
  const badMagic = Buffer.from(buf);
  badMagic[20] ^= 0xff;
  assert.throws(() => ping.parseBedrockPong(badMagic));
});

await test('pingJava: local mock TCP SLP server (fragmented response) and offline port', async () => {
  let receivedHandshake = null;
  let receivedStatusReq = false;

  const server = net.createServer((socket) => {
    let incoming = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      incoming = Buffer.concat([incoming, chunk]);
      try {
        // Parse Handshake packet
        let off = 0;
        const hsLen = ping.decodeVarInt(incoming, off);
        off += hsLen.bytesRead;
        if (incoming.length < off + hsLen.value) return;
        const hsEnd = off + hsLen.value;

        const hsId = ping.decodeVarInt(incoming, off);
        off += hsId.bytesRead;
        const proto = ping.decodeVarInt(incoming, off);
        off += proto.bytesRead;
        const hostLen = ping.decodeVarInt(incoming, off);
        off += hostLen.bytesRead;
        const host = incoming.subarray(off, off + hostLen.value).toString('utf8');
        off += hostLen.value;
        const port = incoming.readUInt16BE(off);
        off += 2;
        const nextState = ping.decodeVarInt(incoming, off);
        receivedHandshake = { id: hsId.value, proto: proto.value, host, port, nextState: nextState.value };

        // Parse Status Request packet
        off = hsEnd;
        const reqLen = ping.decodeVarInt(incoming, off);
        off += reqLen.bytesRead;
        if (incoming.length < off + reqLen.value) return;
        const reqId = ping.decodeVarInt(incoming, off);
        if (reqId.value === 0x00) receivedStatusReq = true;

        // Build framed SLP JSON response
        const statusJson = Buffer.from(JSON.stringify({
          version: { name: '§aPaper 1.21.4', protocol: 769 },
          players: {
            max: 100,
            online: 3,
            sample: [{ name: '§6Steve', id: '1' }, { name: 'Alex', id: '2' }],
          },
          description: { text: '§aMelon ', extra: [{ text: '§lSurvival' }, { text: '\n§7Have fun!' }] },
        }), 'utf8');
        const body = Buffer.concat([
          ping.encodeVarInt(0x00),
          ping.encodeVarInt(statusJson.length),
          statusJson,
        ]);
        const framed = Buffer.concat([ping.encodeVarInt(body.length), body]);

        // Send in two chunks to verify VarInt TCP reassembly
        const splitAt = Math.floor(framed.length / 2);
        socket.write(framed.subarray(0, splitAt));
        setTimeout(() => {
          if (!socket.destroyed) socket.write(framed.subarray(splitAt));
        }, 5);
      } catch (error) {
        if (error.code !== 'VARINT_INCOMPLETE') socket.destroy();
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const res = await ping.pingJava(`127.0.0.1:${port}`, { timeoutMs: 2000 });
    assert.equal(res.online, true);
    assert.equal(res.edition, 'java');
    assert.equal(res.host, '127.0.0.1');
    assert.equal(res.port, port);
    assert.equal(res.version, 'Paper 1.21.4');
    assert.deepEqual(res.players, { online: 3, max: 100, sample: ['Steve', 'Alex'] });
    assert.equal(res.motd, 'Melon Survival\nHave fun!');
    assert.ok(typeof res.latencyMs === 'number' && res.latencyMs >= 0);

    assert.deepEqual(receivedHandshake, { id: 0, proto: 765, host: '127.0.0.1', port, nextState: 1 });
    assert.equal(receivedStatusReq, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // Now port is closed: should resolve cleanly to online: false
  const offline = await ping.pingJava(`127.0.0.1:${port}`, { timeoutMs: 1000 });
  assert.equal(offline.online, false);
  assert.equal(offline.edition, 'java');
  assert.equal(offline.latencyMs, null);
});

await test('pingBedrock: local mock UDP RakNet server', async () => {
  const udp = dgram.createSocket('udp4');
  await new Promise((resolve) => udp.bind(0, '127.0.0.1', resolve));
  const { port } = udp.address();

  udp.on('message', (msg, rinfo) => {
    if (msg.length >= 33 && msg[0] === 0x01 && msg.subarray(9, 25).equals(RAKNET_MAGIC)) {
      const pong = buildBedrockPong('MCPE;§eLocal Bedrock;748;1.21.50;5;20;999;§bCreative;Creative;1;19132;19133;');
      udp.send(pong, rinfo.port, rinfo.address);
    }
  });

  try {
    const res = await ping.pingMinecraft(`127.0.0.1:${port}`, 'bedrock', { timeoutMs: 2000 });
    assert.equal(res.online, true);
    assert.equal(res.edition, 'bedrock');
    assert.equal(res.version, '1.21.50');
    assert.deepEqual(res.players, { online: 5, max: 20, sample: [] });
    assert.equal(res.motd, 'Local Bedrock\nCreative');
    assert.ok(typeof res.latencyMs === 'number' && res.latencyMs >= 0);
  } finally {
    udp.close();
  }
});

await test('parseYouTubeAtom: extracts channelTitle, entries and decodes XML entities', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
  <title>Melon &amp; Friends &lt;Official&gt;</title>
  <entry>
    <id>yt:video:abc123XYZ01</id>
    <yt:videoId>abc123XYZ01</yt:videoId>
    <title>Episode 1: &quot;Survival&quot; &amp; It&#39;s Live &#x27;26!</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=abc123XYZ01"/>
    <author>
      <name>Melon &amp; Friends</name>
    </author>
    <published>2026-12-01T15:00:00+00:00</published>
    <media:group>
      <media:title>Should not override entry title</media:title>
    </media:group>
  </entry>
  <entry>
    <id>yt:video:old999Video</id>
    <yt:videoId>old999Video</yt:videoId>
    <title>Older &lt;Test&gt; &amp;lt;Literal&amp;gt;</title>
    <link rel="alternate" href="https://www.youtube.com/watch?v=old999Video"/>
    <author>
      <name>Melon &amp; Friends</name>
    </author>
    <published>2026-11-28T10:00:00+00:00</published>
  </entry>
</feed>`;

  const parsed = alertsMod.parseYouTubeAtom(xml);
  assert.equal(parsed.channelTitle, 'Melon & Friends <Official>');
  assert.equal(parsed.entries.length, 2);
  assert.deepEqual(parsed.entries[0], {
    id: 'yt:video:abc123XYZ01',
    videoId: 'abc123XYZ01',
    title: 'Episode 1: "Survival" & It\'s Live \'26!',
    url: 'https://www.youtube.com/watch?v=abc123XYZ01',
    author: 'Melon & Friends',
    published: '2026-12-01T15:00:00+00:00',
  });
  assert.equal(parsed.entries[1].title, 'Older <Test> &lt;Literal&gt;');
  assert.equal(parsed.entries[1].videoId, 'old999Video');
});

await test('processAlertItem: YouTube seed/dedup/notify and Twitch live state transitions', () => {
  // YouTube
  const ytKey = '100000000000000001:youtube:UC1234567890123456789012';
  assert.deepEqual(alertsMod.processAlertItem(ytKey, 'vid-1'), { shouldNotify: false, seeded: true });
  assert.deepEqual(alertsMod.processAlertItem(ytKey, 'vid-1'), { shouldNotify: false, seeded: false });
  assert.deepEqual(alertsMod.processAlertItem(ytKey, 'vid-2'), { shouldNotify: true, seeded: false });
  assert.deepEqual(alertsMod.processAlertItem(ytKey, 'vid-2'), { shouldNotify: false, seeded: false });

  // Twitch
  const twKey = '100000000000000001:twitch:melonstreamer';
  assert.deepEqual(alertsMod.processAlertItem(twKey, null, { isLive: false }), { shouldNotify: false, seeded: true });
  // Offline -> Live
  assert.deepEqual(alertsMod.processAlertItem(twKey, 'stream-1', { isLive: true }), { shouldNotify: true, seeded: false });
  // Live -> Live same stream
  assert.deepEqual(alertsMod.processAlertItem(twKey, 'stream-1', { isLive: true }), { shouldNotify: false, seeded: false });
  // Live -> Offline
  assert.deepEqual(alertsMod.processAlertItem(twKey, null, { isLive: false }), { shouldNotify: false, seeded: false });
  // Offline -> New stream
  assert.deepEqual(alertsMod.processAlertItem(twKey, 'stream-2', { isLive: true }), { shouldNotify: true, seeded: false });
  // Still live on same new stream
  assert.deepEqual(alertsMod.processAlertItem(twKey, 'stream-2', { isLive: true }), { shouldNotify: false, seeded: false });
});

await test('resolveFeedTarget: direct YouTube UC IDs, channel URLs and Twitch logins', async () => {
  const uc = 'UCX6OQ3DkcsbYNE6H8uQQuVA';
  assert.deepEqual(await alertsMod.resolveFeedTarget('youtube', uc), { channelId: uc, name: uc });
  assert.deepEqual(
    await alertsMod.resolveFeedTarget('youtube', `https://www.youtube.com/channel/${uc}/videos`),
    { channelId: uc, name: uc },
  );
  assert.deepEqual(await alertsMod.resolveFeedTarget('twitch', '@Shroud'), { channelId: 'shroud', name: 'shroud' });
  assert.deepEqual(await alertsMod.resolveFeedTarget('twitch', 'https://www.twitch.tv/Melon_Dev/about'), { channelId: 'melon_dev', name: 'melon_dev' });
  await assert.rejects(() => alertsMod.resolveFeedTarget('twitch', 'invalid name!'), UserError);
});

await test('feature exports, /mc slash command schema and embed builders', () => {
  const mcFeature = minecraftMod.default;
  assert.equal(mcFeature.name, 'Minecraft');
  assert.equal(mcFeature.slot, 'server');
  assert.equal(mcFeature.module, 'minecraft');
  assert.equal(typeof mcFeature.register, 'function');
  assert.equal(mcFeature.commands.length, 1);

  const cmd = mcFeature.commands[0];
  assert.equal(typeof cmd.run, 'function');
  const json = cmd.data.toJSON();
  assert.equal(json.name, 'mc');
  assert.ok(json.description.length >= 1 && json.description.length <= 100);
  assert.equal(json.options.length, 2);

  const statusSub = json.options.find((o) => o.name === 'status');
  const playerSub = json.options.find((o) => o.name === 'player');
  assert.ok(statusSub, 'has /mc status subcommand');
  assert.ok(playerSub, 'has /mc player subcommand');
  assert.ok(statusSub.options.some((o) => o.name === 'address' && o.required));
  const editionOpt = statusSub.options.find((o) => o.name === 'edition');
  assert.deepEqual(editionOpt.choices.map((c) => c.value), ['java', 'bedrock']);
  assert.ok(playerSub.options.some((o) => o.name === 'username' && o.required));

  const onlineEmbed = minecraftMod.buildServerEmbed('100000000000000001', { name: 'Survival', address: 'play.example.net', edition: 'java' }, {
    online: true,
    edition: 'java',
    address: 'play.example.net',
    latencyMs: 22,
    version: '1.21.4',
    players: { online: 5, max: 50, sample: ['Steve'] },
    motd: 'Welcome!',
  });
  assert.ok(onlineEmbed.data.title.includes('Survival'));
  assert.ok(onlineEmbed.data.fields.some((f) => f.name === 'Online players'));

  const alertsFeature = alertsMod.default;
  assert.equal(alertsFeature.name, 'Social alerts');
  assert.equal(alertsFeature.slot, 'reminder');
  assert.equal(alertsFeature.module, 'alerts');
  assert.deepEqual(alertsFeature.commands, []);
  assert.equal(typeof alertsFeature.register, 'function');

  const payload = alertsMod.buildAlertPayload('100000000000000001', {
    platform: 'twitch',
    handle: 'melon',
    pingRole: '100000000000000099',
    message: '**{creator}** is live playing {game}: {title} {url}',
  }, {
    platform: 'twitch',
    creator: 'Melon',
    title: 'Speedrun!',
    url: 'https://www.twitch.tv/melon',
    game: 'Minecraft',
    viewers: 120,
  });
  assert.ok(payload.content.startsWith('<@&100000000000000099> '));
  assert.deepEqual(payload.allowedMentions, { parse: [], roles: ['100000000000000099'] });
  assert.equal(payload.embeds.length, 1);
});

closeDatabase();
rmSync(dataDir, { recursive: true, force: true });
console.log(process.exitCode ? 'Some Phase 5 tests failed.' : `All ${passed} Phase 5 tests passed.`);
