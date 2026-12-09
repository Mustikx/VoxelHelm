import { gunzipSync, inflateSync } from 'node:zlib';

const MAX_NBT_BYTES = 16 * 1024 * 1024;
const MAX_DEPTH = 64;

const TAG_END = 0;
const TAG_BYTE = 1;
const TAG_SHORT = 2;
const TAG_INT = 3;
const TAG_LONG = 4;
const TAG_FLOAT = 5;
const TAG_DOUBLE = 6;
const TAG_BYTE_ARRAY = 7;
const TAG_STRING = 8;
const TAG_LIST = 9;
const TAG_COMPOUND = 10;
const TAG_INT_ARRAY = 11;
const TAG_LONG_ARRAY = 12;

export function decompressNbtBuffer(buf) {
  if (!Buffer.isBuffer(buf)) throw Error('Expected Buffer');
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return gunzipSync(buf, { maxOutputLength: MAX_NBT_BYTES });
  }
  if (buf.length >= 2 && buf[0] === 0x78) {
    return inflateSync(buf, { maxOutputLength: MAX_NBT_BYTES });
  }
  if (buf.length > MAX_NBT_BYTES) throw Error('NBT payload exceeds size limit');
  return buf;
}

export function parseNbt(rawBuffer) {
  const buf = decompressNbtBuffer(rawBuffer);
  let offset = 0;

  function ensure(bytes) {
    if (offset + bytes > buf.length) throw Error('Unexpected end of NBT data');
  }

  function readString() {
    ensure(2);
    const len = buf.readUInt16BE(offset);
    offset += 2;
    ensure(len);
    const str = buf.subarray(offset, offset + len).toString('utf8');
    offset += len;
    return str;
  }

  function readPayload(tagType, depth) {
    if (depth > MAX_DEPTH) throw Error('NBT nesting depth exceeded');
    switch (tagType) {
      case TAG_BYTE: {
        ensure(1);
        const v = buf.readInt8(offset);
        offset += 1;
        return v;
      }
      case TAG_SHORT: {
        ensure(2);
        const v = buf.readInt16BE(offset);
        offset += 2;
        return v;
      }
      case TAG_INT: {
        ensure(4);
        const v = buf.readInt32BE(offset);
        offset += 4;
        return v;
      }
      case TAG_LONG: {
        ensure(8);
        const v = buf.readBigInt64BE(offset);
        offset += 8;
        return v.toString();
      }
      case TAG_FLOAT: {
        ensure(4);
        const v = buf.readFloatBE(offset);
        offset += 4;
        return v;
      }
      case TAG_DOUBLE: {
        ensure(8);
        const v = buf.readDoubleBE(offset);
        offset += 8;
        return v;
      }
      case TAG_BYTE_ARRAY: {
        ensure(4);
        const len = buf.readInt32BE(offset);
        offset += 4;
        if (len < 0) throw Error('Invalid NBT byte array length');
        ensure(len);
        const arr = Array.from(buf.subarray(offset, offset + len));
        offset += len;
        return arr;
      }
      case TAG_STRING:
        return readString();
      case TAG_LIST: {
        ensure(5);
        const elemType = buf.readUInt8(offset);
        const len = buf.readInt32BE(offset + 1);
        offset += 5;
        if (len < 0) throw Error('Invalid NBT list length');
        const list = [];
        for (let i = 0; i < len; i++) {
          list.push(readPayload(elemType, depth + 1));
        }
        return list;
      }
      case TAG_COMPOUND: {
        const obj = {};
        while (true) {
          ensure(1);
          const nextType = buf.readUInt8(offset);
          offset += 1;
          if (nextType === TAG_END) break;
          const name = readString();
          obj[name] = readPayload(nextType, depth + 1);
        }
        return obj;
      }
      case TAG_INT_ARRAY: {
        ensure(4);
        const len = buf.readInt32BE(offset);
        offset += 4;
        if (len < 0) throw Error('Invalid NBT int array length');
        ensure(len * 4);
        const arr = [];
        for (let i = 0; i < len; i++) {
          arr.push(buf.readInt32BE(offset));
          offset += 4;
        }
        return arr;
      }
      case TAG_LONG_ARRAY: {
        ensure(4);
        const len = buf.readInt32BE(offset);
        offset += 4;
        if (len < 0) throw Error('Invalid NBT long array length');
        ensure(len * 8);
        const arr = [];
        for (let i = 0; i < len; i++) {
          arr.push(buf.readBigInt64BE(offset).toString());
          offset += 8;
        }
        return arr;
      }
      default:
        throw Error(`Unsupported NBT tag type: ${tagType}`);
    }
  }

  ensure(1);
  const rootType = buf.readUInt8(offset);
  offset += 1;
  if (rootType !== TAG_COMPOUND) throw Error('Expected root NBT Compound tag');
  const rootName = readString();
  const value = readPayload(TAG_COMPOUND, 0);
  return { name: rootName, value };
}
