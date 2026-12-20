(function installBridgeArchive(root) {
  "use strict";

  const crcTable = Uint32Array.from({length: 256}, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit++) {
      value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    }
    return value;
  });

  function crc32(bytes) {
    let value = 0xffffffff;
    for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 0xff];
    return (value ^ 0xffffffff) >>> 0;
  }

  function zipParts(files) {
    const encoder = new TextEncoder();
    const local = [];
    const central = [];
    const now = new Date();
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    let offset = 0;
    let centralLength = 0;
    for (const [filename, bytes] of files) {
      const name = encoder.encode(filename);
      const checksum = crc32(bytes);
      const header = new DataView(new ArrayBuffer(30));
      header.setUint32(0, 0x04034b50, true);
      header.setUint16(4, 20, true);
      header.setUint16(6, 0x0800, true);
      header.setUint16(10, time, true);
      header.setUint16(12, date, true);
      header.setUint32(14, checksum, true);
      header.setUint32(18, bytes.length, true);
      header.setUint32(22, bytes.length, true);
      header.setUint16(26, name.length, true);
      local.push(new Uint8Array(header.buffer), name, bytes);

      const directory = new DataView(new ArrayBuffer(46));
      directory.setUint32(0, 0x02014b50, true);
      directory.setUint16(4, 20, true);
      directory.setUint16(6, 20, true);
      directory.setUint16(8, 0x0800, true);
      directory.setUint16(12, time, true);
      directory.setUint16(14, date, true);
      directory.setUint32(16, checksum, true);
      directory.setUint32(20, bytes.length, true);
      directory.setUint32(24, bytes.length, true);
      directory.setUint16(28, name.length, true);
      directory.setUint32(42, offset, true);
      central.push(new Uint8Array(directory.buffer), name);
      offset += header.byteLength + name.length + bytes.length;
      centralLength += directory.byteLength + name.length;
    }

    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralLength, true);
    end.setUint32(16, offset, true);
    return [...local, ...central, new Uint8Array(end.buffer)];
  }

  const api = Object.freeze({zipParts});
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.BridgeArchive = api;
})(globalThis);
