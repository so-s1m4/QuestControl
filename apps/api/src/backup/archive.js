import crypto from "node:crypto";
import fs from "node:fs";
import {promisify} from "node:util";
import {createGzip, createGunzip} from "node:zlib";
import {pipeline} from "node:stream/promises";
import {PassThrough} from "node:stream";

// QCB1 | salt (16) | nonce (12) | AES-256-GCM(gzip(frames)) | tag (16).
// Frame 0 is the manifest. Each COPY stream ends with a zero-length frame.
const magic = Buffer.from("QCB1");
const maxFrame = 8 * 1024 ** 2;
export const maxArchive = 2 * 1024 ** 3;
export function check(value, code = "INVALID_ARCHIVE") {
  if (!value) throw Object.assign(new Error(code), {backupCode: code});
}
export function checkPassword(password) {
  check(typeof password === "string" && password.trim().length >= 16 && password.length <= 512, "PASSWORD_LENGTH");
}
async function derive(password, header) {
  checkPassword(password);
  return promisify(crypto.scrypt)(password, header.subarray(4,20), 32,
    {N:65536, r:8, p:1, maxmem:128*1024**2});
}
async function* frames(source) {
  for await (const chunk of source) {
    check(chunk.length <= maxFrame, "FRAME_LIMIT");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(chunk.length);
    yield length;
    if (chunk.length) yield chunk;
  }
}
function limit(max) {
  return async function* (source) {
    let count = 0;
    for await (const chunk of source) {
      count += chunk.length;
      check(count <= max, "ARCHIVE_LIMIT");
      yield chunk;
    }
  };
}
export async function encode(file, password, source) {
  const header = Buffer.concat([magic, crypto.randomBytes(28)]);
  const cipher = crypto.createCipheriv("aes-256-gcm", await derive(password, header), header.subarray(20));
  cipher.setAAD(header);
  await pipeline(frames(source), limit(maxArchive*4), createGzip({level:3}), cipher,
    async function* (body) {
      yield header;
      yield* body;
      yield cipher.getAuthTag();
    }, limit(maxArchive), fs.createWriteStream(file,{flags:"wx",mode:0o600}));
}

async function* split(source) {
  let buffer = Buffer.alloc(4), offset = 0, prefix = true;
  for await (const chunk of source) {
    let pos = 0;
    while (pos < chunk.length) {
      const n = chunk.copy(buffer, offset, pos, pos + buffer.length - offset);
      offset += n;
      pos += n;
      if (offset !== buffer.length) continue;
      if (prefix) {
        const length = buffer.readUInt32BE();
        check(length <= maxFrame);
        buffer = Buffer.alloc(length);
        prefix = false;
        offset = 0;
        if (length) continue;
      }
      yield buffer;
      prefix = true;
      buffer = Buffer.alloc(4);
      offset = 0;
    }
  }
  check(prefix && offset === 0);
}

// Authenticate the entire file before decompressing or sending data to PostgreSQL.
// Keep the same private file handle open and authenticate the second pass as well.
export async function decode(file, password, consume) {
  const input = await fs.promises.open(file,"r");
  try {
    const {size} = await input.stat();
    check(size > 48 && size <= maxArchive);
    const header = Buffer.alloc(32), tag = Buffer.alloc(16);
    await input.read(header,0,32,0);
    await input.read(tag,0,16,size-16);
    check(header.subarray(0,4).equals(magic));
    const key = await derive(password,header);
    function streams() {
      const decipher = crypto.createDecipheriv("aes-256-gcm",key,header.subarray(20));
      decipher.setAAD(header);
      decipher.setAuthTag(tag);
      return [fs.createReadStream(file,{fd:input.fd,start:32,end:size-17,autoClose:false}),decipher];
    }
    try {
      await pipeline(...streams(),async body=>{for await (const _ of body) { /* verify only */ }});
    } catch { check(false,"AUTH_FAILED"); }
    const chunks = new PassThrough({objectMode:true, highWaterMark:2});
    const done = pipeline(...streams(), createGunzip(), limit(maxArchive*4), split, chunks);
    done.catch(()=>{});
    try {
      const it = chunks[Symbol.asyncIterator]();
      const manifest = await it.next();
      check(!manifest.done);
      const result = await consume(JSON.parse(manifest.value.toString("utf8")),it);
      check((await it.next()).done);
      await done;
      return result;
    } finally {
      chunks.destroy();
      await done.catch(()=>{});
    }
  } finally { await input.close(); }
}
