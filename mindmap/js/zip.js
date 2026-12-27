/*
 * zip.js — чтение и запись ZIP без внешних библиотек. Общий модуль для
 * экспорта в Word (wordExport.js) и файлов схемы с изображениями (storage.js).
 *
 * Запись — без сжатия: картинки уже сжаты. Чтение понимает и deflate, чтобы
 * открывался архив, перепакованный сторонней программой. ZIP64 и шифрование
 * не поддерживаются.
 */
var Zip = (function () {
  var LOCAL_SIGNATURE = 0x04034b50;
  var CENTRAL_SIGNATURE = 0x02014b50;
  var END_SIGNATURE = 0x06054b50;
  var END_SIZE = 22;
  var MAX_COMMENT_LENGTH = 0xFFFF;
  // Защита от «zip-бомбы»: предел суммарного размера распакованных файлов.
  var MAX_TOTAL_SIZE = 512 * 1024 * 1024;

  function utf8(str) {
    return new TextEncoder().encode(str);
  }

  function crc32(bytes) {
    var table = crc32.table;
    if (!table) {
      table = new Uint32Array(256);
      for (var n = 0; n < 256; n++) {
        var c = n;
        for (var k = 0; k < 8; k++) {
          c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[n] = c >>> 0;
      }
      crc32.table = table;
    }
    var crc = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      crc = table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function dosDateTime(d) {
    return {
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
      date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
    };
  }

  function concat(parts) {
    var total = parts.reduce(function (sum, part) { return sum + part.length; }, 0);
    var result = new Uint8Array(total);
    var pos = 0;
    parts.forEach(function (part) {
      result.set(part, pos);
      pos += part.length;
    });
    return result;
  }

  /** Собирает архив из [{ name, data: Uint8Array | string }]. */
  function make(files) {
    var body = [];
    var central = [];
    var offset = 0;
    var stamp = dosDateTime(new Date());

    files.forEach(function (file) {
      var name = utf8(file.name);
      var data = file.data instanceof Uint8Array ? file.data : utf8(file.data);
      var crc = crc32(data);

      var local = new Uint8Array(30 + name.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, LOCAL_SIGNATURE, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // имена в UTF-8
      lv.setUint16(10, stamp.time, true);
      lv.setUint16(12, stamp.date, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      local.set(name, 30);
      body.push(local, data);

      var entry = new Uint8Array(46 + name.length);
      var cv = new DataView(entry.buffer);
      cv.setUint32(0, CENTRAL_SIGNATURE, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(12, stamp.time, true);
      cv.setUint16(14, stamp.date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, offset, true);
      entry.set(name, 46);
      central.push(entry);

      offset += local.length + data.length;
    });

    var directory = concat(central);
    var end = new Uint8Array(END_SIZE);
    var ev = new DataView(end.buffer);
    ev.setUint32(0, END_SIGNATURE, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, directory.length, true);
    ev.setUint32(16, offset, true);

    return concat(body.concat([directory, end]));
  }

  function isZip(bytes) {
    return bytes.length >= END_SIZE &&
      bytes[0] === 0x50 && bytes[1] === 0x4B && bytes[2] === 0x03 && bytes[3] === 0x04;
  }

  function damaged() {
    return new Error('Архив повреждён.');
  }

  function findEnd(view) {
    var min = Math.max(0, view.byteLength - END_SIZE - MAX_COMMENT_LENGTH);
    for (var i = view.byteLength - END_SIZE; i >= min; i--) {
      if (view.getUint32(i, true) === END_SIGNATURE) {
        return i;
      }
    }
    throw damaged();
  }

  // Останавливается, как только данных больше заявленного размера.
  function inflate(data, size) {
    if (typeof DecompressionStream === 'undefined') {
      return Promise.reject(new Error('Браузер не поддерживает чтение сжатых архивов.'));
    }
    var reader = new Blob([data]).stream()
      .pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    var out = new Uint8Array(size);
    var pos = 0;
    function pump() {
      return reader.read().then(function (chunk) {
        if (chunk.done) {
          return out.subarray(0, pos);
        }
        if (pos + chunk.value.length > size) {
          reader.cancel();
          throw damaged();
        }
        out.set(chunk.value, pos);
        pos += chunk.value.length;
        return pump();
      });
    }
    return pump();
  }

  function readEntries(bytes) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var decoder = new TextDecoder();
    var end = findEnd(view);
    var count = view.getUint16(end + 10, true);
    var pos = view.getUint32(end + 16, true);
    var total = 0;
    var entries = [];

    for (var i = 0; i < count; i++) {
      if (view.getUint32(pos, true) !== CENTRAL_SIGNATURE) {
        throw damaged();
      }
      var nameLength = view.getUint16(pos + 28, true);
      var entry = {
        encrypted: (view.getUint16(pos + 8, true) & 1) === 1,
        method: view.getUint16(pos + 10, true),
        crc: view.getUint32(pos + 16, true),
        size: view.getUint32(pos + 24, true),
        // Часть программ для Windows пишет в пути «\» вместо «/».
        name: decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLength)).replace(/\\/g, '/')
      };
      var compressedSize = view.getUint32(pos + 20, true);
      var local = view.getUint32(pos + 42, true);
      if (view.getUint32(local, true) !== LOCAL_SIGNATURE) {
        throw damaged();
      }
      var start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      if (start + compressedSize > bytes.length) {
        throw damaged();
      }
      entry.data = bytes.subarray(start, start + compressedSize);
      total += entry.size;
      if (total > MAX_TOTAL_SIZE) {
        throw new Error('Архив слишком большой.');
      }
      entries.push(entry);
      pos += 46 + nameLength + view.getUint16(pos + 30, true) + view.getUint16(pos + 32, true);
    }
    return entries;
  }

  function extract(entry) {
    if (entry.encrypted) {
      return Promise.reject(new Error('Архивы с паролем не поддерживаются.'));
    }
    if (entry.method === 0) {
      return Promise.resolve(entry.data);
    }
    if (entry.method === 8) {
      return inflate(entry.data, entry.size);
    }
    return Promise.reject(new Error('Способ сжатия архива не поддерживается.'));
  }

  /** Читает архив: Promise<{ имя файла: Uint8Array }>; контрольные суммы проверяются. */
  function read(bytes) {
    return Promise.resolve().then(function () {
      var entries;
      try {
        entries = readEntries(bytes);
      } catch (e) {
        throw e instanceof RangeError ? damaged() : e; // смещение за концом файла
      }
      var files = Object.create(null);
      return entries.reduce(function (chain, entry) {
        return chain.then(function () {
          return extract(entry);
        }).then(function (data) {
          if (data.length !== entry.size || crc32(data) !== entry.crc) {
            throw damaged();
          }
          files[entry.name] = data;
        });
      }, Promise.resolve()).then(function () {
        return files;
      });
    });
  }

  return {
    make: make,
    read: read,
    isZip: isZip,
    utf8: utf8
  };
})();
