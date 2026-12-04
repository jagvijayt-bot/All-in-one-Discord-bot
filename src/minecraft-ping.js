// Zero-dependency Minecraft server ping for Java Edition (TCP SLP) and Bedrock Edition (UDP RakNet).
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { lookup, resolveSrv } from 'node:dns/promises';
import net from 'node:net';
import { UserError } from './util.js';

const JAVA_DEFAULT_PORT = 25565;
const BEDROCK_DEFAULT_PORT = 19132;
const JAVA_PROTOCOL_VERSION = 765; // Minecraft 1.20.4
const MAX_PACKET_BYTES = 512 * 1024;
const RAKNET_MAGIC = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');

// Parses "host", "host:port", "[::1]", or "[::1]:25565". Throws UserError on invalid input.
export function parseAddress(input, defaultPort = JAVA_DEFAULT_PORT) {
  if (!Number.isInteger(defaultPort) || defaultPort < 1 || defaultPort > 65535) {
    throw new UserError('Port must be a number between 1 and 65535.');
  }
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw || raw.length > 260) {
    throw new UserError('Enter a valid Minecraft server address, like `play.example.net` or `play.example.net:25565`.');
  }
  if (/[\s/?#@\\]/.test(raw)) {
    throw new UserError('Enter just the server host (and optional `:port`), without spaces or `http://`.');
  }

  let host = '';
  let port = defaultPort;
  let explicitPort = false;

  if (raw.startsWith('[')) {
    const close = raw.indexOf(']');
    if (close <= 1) throw new UserError('Invalid IPv6 server address. Use `[::1]` or `[::1]:25565`.');
    host = raw.slice(1, close);
    if (!net.isIPv6(host)) throw new UserError('That does not look like a valid IPv6 address.');
    const rest = raw.slice(close + 1);
    if (rest !== '') {
      if (!rest.startsWith(':')) throw new UserError('Invalid port after IPv6 address.');
      port = parsePort(rest.slice(1));
      explicitPort = true;
    }
  } else {
    const firstColon = raw.indexOf(':');
    const lastColon = raw.lastIndexOf(':');
    if (firstColon === -1) {
      host = raw;
    } else if (firstColon === lastColon) {
      host = raw.slice(0, firstColon);
      port = parsePort(raw.slice(firstColon + 1));
      explicitPort = true;
    } else if (net.isIPv6(raw)) {
      host = raw;
    } else {
      throw new UserError('Invalid server address. For IPv6 with a port, wrap the address in brackets like `[::1]:25565`.');
    }
  }

  host = host.trim().toLowerCase();
  if (!host || host.length > 253) {
    throw new UserError('Enter a valid server hostname or IP address.');
  }
  if (!net.isIP(host) && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$/.test(host)) {
    throw new UserError('That server address contains invalid characters.');
  }
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host) throw new UserError('Enter a valid server hostname or IP address.');

  return { host, port, explicitPort };
}

function parsePort(text) {
  if (!/^\d{1,5}$/.test(text)) throw new UserError('Port must be a number between 1 and 65535.');
  const n = Number.parseInt(text, 10);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new UserError('Port must be a number between 1 and 65535.');
  }
  return n;
}

// Standard Minecraft 32-bit VarInt encoding (1 to 5 bytes).
export function encodeVarInt(n) {
  if (!Number.isInteger(n) || n < -2_147_483_648 || n > 2_147_483_647) {
    throw new RangeError('VarInt value must be a 32-bit signed integer');
  }
  const bytes = [];
  let value = n >>> 0;
  do {
    let part = value & 0x7f;
    value >>>= 7;
    if (value !== 0) part |= 0x80;
    bytes.push(part);
  } while (value !== 0);
  return Buffer.from(bytes);
}

// Standard Minecraft 32-bit VarInt decoding (max 5 bytes).
export function decodeVarInt(buf, offset = 0) {
  if (!Buffer.isBuffer(buf) && !(buf instanceof Uint8Array)) {
    throw new TypeError('Expected a Buffer or Uint8Array');
  }
  let value = 0;
  let position = 0;
  let bytesRead = 0;
  while (true) {
    if (offset + bytesRead >= buf.length) {
      const error = new RangeError('Incomplete VarInt');
      error.code = 'VARINT_INCOMPLETE';
      throw error;
    }
    const byte = buf[offset + bytesRead];
    bytesRead += 1;
    value |= (byte & 0x7f) << position;
    if ((byte & 0x80) === 0) break;
    position += 7;
    if (position >= 35) {
      throw new RangeError('VarInt exceeds 5 bytes');
    }
  }
  return { value: value | 0, bytesRead };
}

function flattenChat(input) {
  if (input == null) return '';
  if (typeof input === 'string') return input;
  if (typeof input === 'number' || typeof input === 'boolean') return String(input);
  if (Array.isArray(input)) return input.map(flattenChat).join('');
  if (typeof input === 'object') {
    let out = '';
    if (typeof input.text === 'string') out += input.text;
    else if (typeof input.translate === 'string') out += input.translate;
    if (input.extra !== undefined) out += flattenChat(input.extra);
    return out;
  }
  return '';
}

// Flattens JSON chat components and strips Minecraft legacy § formatting codes.
export function stripFormatting(input) {
  return flattenChat(input)
    .replace(/§[0-9a-fk-orx]/gi, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line, index, lines) => line !== '' || (index > 0 && index < lines.length - 1))
    .join('\n')
    .trim();
}

// Parses a RakNet Unconnected Pong (0x1c) UDP packet from a Bedrock server.
export function parseBedrockPong(buf) {
  if (!Buffer.isBuffer(buf)) throw new TypeError('Expected a Buffer');
  if (buf.length < 35) throw new Error('RakNet pong packet is too short');
  if (buf[0] !== 0x1c) throw new Error(`Unexpected RakNet packet ID 0x${buf[0].toString(16)}`);
  if (!buf.subarray(17, 33).equals(RAKNET_MAGIC)) throw new Error('Invalid RakNet offline magic');

  const strLen = buf.readUInt16BE(33);
  const end = Math.min(buf.length, 35 + strLen);
  const payload = buf.subarray(35, end).toString('utf8');
  const parts = payload.split(';');
  if (parts.length < 6) throw new Error('Malformed Bedrock pong payload');

  const motdLine1 = stripFormatting(parts[1] ?? '');
  const subMotd = stripFormatting(parts[7] ?? '');
  const motd = [motdLine1, subMotd].filter(Boolean).join('\n');

  return {
    editionTag: parts[0] || 'MCPE',
    motd,
    protocol: Number.parseInt(parts[2], 10) || 0,
    version: stripFormatting(parts[3] ?? ''),
    players: {
      online: Number.parseInt(parts[4], 10) || 0,
      max: Number.parseInt(parts[5], 10) || 0,
      sample: [],
    },
    serverId: parts[6] || '',
    subMotd,
    gamemode: stripFormatting(parts[8] ?? ''),
  };
}

function framePacket(packetId, body = Buffer.alloc(0)) {
  const payload = Buffer.concat([encodeVarInt(packetId), body]);
  return Buffer.concat([encodeVarInt(payload.length), payload]);
}

function encodeMcString(text) {
  const buf = Buffer.from(text, 'utf8');
  return Buffer.concat([encodeVarInt(buf.length), buf]);
}

function buildHandshakePacket(host, port) {
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(port, 0);
  const body = Buffer.concat([
    encodeVarInt(JAVA_PROTOCOL_VERSION),
    encodeMcString(host),
    portBuf,
    encodeVarInt(1), // nextState = Status
  ]);
  return framePacket(0x00, body);
}

function buildStatusRequestPacket() {
  return framePacket(0x00);
}

async function resolveJavaTarget(host, port, explicitPort, timeoutMs) {
  if (explicitPort || net.isIP(host)) return { host, port };
  let timer;
  try {
    const records = await Promise.race([
      resolveSrv(`_minecraft._tcp.${host}`),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('SRV timeout')), Math.min(timeoutMs, 2000));
        timer.unref?.();
      }),
    ]);
    if (Array.isArray(records) && records.length > 0) {
      records.sort((a, b) => a.priority - b.priority || b.weight - a.weight);
      const target = records[0].name.replace(/\.$/, '');
      if (target && records[0].port >= 1 && records[0].port <= 65535) {
        return { host: target, port: records[0].port };
      }
    }
  } catch {
    // Non-fatal fallback to direct host:25565
  } finally {
    clearTimeout(timer);
  }
  return { host, port };
}

function offlineResult(edition, address, host, port) {
  return {
    online: false,
    edition,
    address,
    host,
    port,
    latencyMs: null,
    version: null,
    players: { online: 0, max: 0, sample: [] },
    motd: '',
  };
}

export async function pingJava(address, { timeoutMs = 5000 } = {}) {
  const parsed = parseAddress(address, JAVA_DEFAULT_PORT);
  const displayAddress = address.trim();
  const target = await resolveJavaTarget(parsed.host, parsed.port, parsed.explicitPort, timeoutMs);

  return new Promise((resolve) => {
    let settled = false;
    let pingStart = Date.now();
    let buffer = Buffer.alloc(0);

    const socket = net.createConnection({ host: target.host, port: target.port });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };

    const fail = () => finish(offlineResult('java', displayAddress, target.host, target.port));

    const timer = setTimeout(fail, timeoutMs);
    timer.unref?.();

    socket.on('error', fail);
    socket.on('close', fail);

    socket.on('connect', () => {
      pingStart = Date.now();
      const handshake = buildHandshakePacket(target.host, target.port);
      const request = buildStatusRequestPacket();
      socket.write(Buffer.concat([handshake, request]));
    });

    socket.on('data', (chunk) => {
      if (settled) return;
      if (buffer.length + chunk.length > MAX_PACKET_BYTES) {
        fail();
        return;
      }
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;

      let packetLength;
      let lengthSize;
      try {
        const decoded = decodeVarInt(buffer, 0);
        packetLength = decoded.value;
        lengthSize = decoded.bytesRead;
      } catch (error) {
        if (error.code === 'VARINT_INCOMPLETE') return;
        fail();
        return;
      }

      if (packetLength <= 0 || packetLength > MAX_PACKET_BYTES) {
        fail();
        return;
      }
      if (buffer.length < lengthSize + packetLength) return;

      const latencyMs = Math.max(0, Date.now() - pingStart);
      const body = buffer.subarray(lengthSize, lengthSize + packetLength);

      try {
        const packetId = decodeVarInt(body, 0);
        if (packetId.value !== 0x00) {
          fail();
          return;
        }
        const jsonLen = decodeVarInt(body, packetId.bytesRead);
        const start = packetId.bytesRead + jsonLen.bytesRead;
        if (jsonLen.value < 0 || start + jsonLen.value > body.length) {
          fail();
          return;
        }
        const jsonText = body.subarray(start, start + jsonLen.value).toString('utf8');
        const status = JSON.parse(jsonText);

        const sample = Array.isArray(status.players?.sample)
          ? status.players.sample.map((p) => stripFormatting(p?.name ?? '')).filter(Boolean)
          : [];

        finish({
          online: true,
          edition: 'java',
          address: displayAddress,
          host: target.host,
          port: target.port,
          latencyMs,
          version: stripFormatting(status.version?.name ?? '') || 'Unknown',
          players: {
            online: Number.isFinite(status.players?.online) ? status.players.online : 0,
            max: Number.isFinite(status.players?.max) ? status.players.max : 0,
            sample,
          },
          motd: stripFormatting(status.description ?? ''),
        });
      } catch {
        fail();
      }
    });
  });
}

export async function pingBedrock(address, { timeoutMs = 5000 } = {}) {
  const parsed = parseAddress(address, BEDROCK_DEFAULT_PORT);
  const displayAddress = address.trim();

  let ip = parsed.host;
  let family = net.isIP(parsed.host);
  if (!family) {
    let dnsTimer;
    try {
      const resolved = await Promise.race([
        lookup(parsed.host),
        new Promise((_, reject) => {
          dnsTimer = setTimeout(() => reject(new Error('DNS timeout')), Math.min(timeoutMs, 3000));
          dnsTimer.unref?.();
        }),
      ]);
      ip = resolved.address;
      family = resolved.family;
    } catch {
      return offlineResult('bedrock', displayAddress, parsed.host, parsed.port);
    } finally {
      clearTimeout(dnsTimer);
    }
  }

  return new Promise((resolve) => {
    let settled = false;
    const socket = dgram.createSocket(family === 6 ? 'udp6' : 'udp4');

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      try {
        socket.close();
      } catch {
        // already closed
      }
      resolve(result);
    };

    const fail = () => finish(offlineResult('bedrock', displayAddress, parsed.host, parsed.port));

    const timer = setTimeout(fail, timeoutMs);
    timer.unref?.();

    const packet = Buffer.alloc(33);
    packet[0] = 0x01; // RakNet Unconnected Ping
    packet.writeBigInt64BE(BigInt(Date.now()), 1);
    RAKNET_MAGIC.copy(packet, 9);
    randomBytes(8).copy(packet, 25);

    let pingStart = Date.now();

    socket.on('error', fail);
    socket.on('message', (msg) => {
      if (settled) return;
      try {
        const pong = parseBedrockPong(msg);
        const latencyMs = Math.max(0, Date.now() - pingStart);
        finish({
          online: true,
          edition: 'bedrock',
          address: displayAddress,
          host: parsed.host,
          port: parsed.port,
          latencyMs,
          version: pong.version || 'Bedrock',
          players: pong.players,
          motd: pong.motd,
        });
      } catch {
        // ignore stray/malformed UDP packets until timeout
      }
    });

    pingStart = Date.now();
    socket.send(packet, parsed.port, ip, (err) => {
      if (err) fail();
    });
  });
}

export function pingMinecraft(address, edition = 'java', options = {}) {
  return edition === 'bedrock' ? pingBedrock(address, options) : pingJava(address, options);
}
