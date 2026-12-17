'use strict';
const zlib = require('zlib');

function octal(n, len) {
  return n.toString(8).padStart(len - 1, '0') + '\0';
}

function header({ name, size = 0, type = '0', prefix = '', ustar = true }) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, 'utf8');
  h.write('0000644\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(octal(size, 12), 124);
  h.write(octal(0, 12), 136);
  h.write('        ', 148);
  h.write(type, 156);
  if (ustar) {
    h.write('ustar\0', 257);
    h.write('00', 263);
    if (prefix) h.write(prefix, 345, 155, 'utf8');
  }
  let sum = 0;
  for (const b of h) sum += b;
  h.write(octal(sum, 7) + ' ', 148);
  return h;
}

function pad(data) {
  const rem = data.length % 512;
  return rem ? Buffer.concat([data, Buffer.alloc(512 - rem)]) : data;
}

/** entries: {name, content?, type?, prefix?, pax?: string (long path), gnu?: string (long path)} */
function buildTar(entries) {
  const parts = [];
  for (const e of entries) {
    const data = Buffer.from(e.content || '', 'utf8');
    if (e.pax) {
      let rec = ` path=${e.pax}\n`;
      let len = rec.length + String(rec.length).length;
      if (String(len).length !== String(rec.length).length) len++;
      rec = `${len}${rec}`;
      const pd = Buffer.from(rec, 'utf8');
      parts.push(header({ name: 'PaxHeader/x', size: pd.length, type: 'x' }), pad(pd));
    }
    if (e.gnu) {
      const gd = Buffer.from(e.gnu + '\0', 'utf8');
      parts.push(header({ name: '././@LongLink', size: gd.length, type: 'L' }), pad(gd));
    }
    parts.push(header({ name: e.name, size: data.length, type: e.type || '0', prefix: e.prefix }), pad(data));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

function buildTarGz(entries) {
  return zlib.gzipSync(buildTar(entries));
}

/** Fake fetch response. */
function res(body, { status = 200, headers = {} } = {}) {
  const isBuf = Buffer.isBuffer(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    arrayBuffer: async () => (isBuf ? body.buffer.slice(body.byteOffset, body.byteOffset + body.length) : new ArrayBuffer(0)),
    json: async () => body,
  };
}

module.exports = { buildTar, buildTarGz, res };
