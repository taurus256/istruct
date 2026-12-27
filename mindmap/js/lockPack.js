/*
 * lockPack.js — обфускация файла «Сохранить с защитой» (см. Storage.exportLocked).
 * Цель — затруднить учащемуся ручную правку схемы и правильных ответов тестов,
 * а НЕ криптостойкая защита: приложение разворачивает файл без участия
 * пользователя, поэтому весь алгоритм лежит в открытом JS. Изменить файл
 * можно, но только написав код, а не поправив пару символов в редакторе.
 *
 * Версия 2 (пишется сейчас) — двоичный файл:
 *   "ISTRUCTL" (8 байт) | версия (1) | соль (8) | контрольная сумма (4) | данные
 * Данные — ZIP схемы с изображениями (как в .istruct), перемешанный целиком,
 * поэтому архиватором его не открыть.
 *
 * Версия 1 (только чтение) — JSON-конверт без изображений:
 *   { "format": "istruct-locked", "v": 1, "salt": "...", "data": "<base64>" },
 *   data = base64( контрольная сумма (8 hex) + перемешанный UTF-8 JSON схемы ).
 *
 * Перемешивание — XOR с потоком из ключа и кольцевой сдвиг. Ключ выводится из
 * случайной соли: файл не зависит ни от браузера, ни от id схемы, ни от имени
 * файла, а одинаковые схемы дают разные файлы. Контрольная сумма считается по
 * исходным данным с тем же ключом: правка любого байта — «файл повреждён».
 */
var LockPack = (function () {
  var FORMAT = 'istruct-locked';
  var SECRET = 'istruct:course:v1';
  var SUM_LENGTH_V1 = 8;

  var MAGIC = 'ISTRUCTL';
  var VERSION = 2;
  var VERSION_OFFSET = 8;
  var SALT_OFFSET = 9;
  var SUM_OFFSET = 17;
  var DATA_OFFSET = 21;

  // FNV-1a (32 бита); умножение на 16777619 разложено на сдвиги, чтобы не
  // терять точность за пределами 2^53.
  function fnv1aStep(h, code) {
    h ^= code;
    return (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;
  }

  function fnv1aText(str, seed) {
    var h = seed >>> 0;
    for (var i = 0; i < str.length; i++) {
      h = fnv1aStep(h, str.charCodeAt(i));
    }
    return h;
  }

  function fnv1aBytes(bytes, seed) {
    var h = seed >>> 0;
    for (var i = 0; i < bytes.length; i++) {
      h = fnv1aStep(h, bytes[i]);
    }
    return h;
  }

  function keyFromSalt(salt) {
    return fnv1aText(SECRET + '|' + salt, 0x811c9dc5);
  }

  function sumSeed(key) {
    return (key ^ 0x27d4eb2f) >>> 0;
  }

  function toHex(bytes) {
    return Array.prototype.map.call(bytes, function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }

  // Перемешивание: XOR с потоком из ключа + кольцевой сдвиг байта.
  // inverse=true снимает преобразование.
  function mix(bytes, key, inverse) {
    var out = new Uint8Array(bytes.length);
    var k = key >>> 0;
    for (var i = 0; i < bytes.length; i++) {
      k = (k + 0x9e3779b1) >>> 0;
      var mask = (k ^ (k >>> 15)) & 0xff;
      var rot = (k >>> 8) & 7;
      var b = bytes[i];
      if (inverse) {
        out[i] = ((b >> rot) | (b << (8 - rot))) ^ mask;
      } else {
        b ^= mask;
        out[i] = (b << rot) | (b >> (8 - rot));
      }
    }
    return out;
  }

  /** Упаковывает байты архива схемы в содержимое защищённого файла. */
  function pack(data) {
    var out = new Uint8Array(DATA_OFFSET + data.length);
    out.set(Zip.utf8(MAGIC), 0);
    out[VERSION_OFFSET] = VERSION;
    var salt = crypto.getRandomValues(new Uint8Array(SUM_OFFSET - SALT_OFFSET));
    out.set(salt, SALT_OFFSET);
    var key = keyFromSalt(toHex(salt));
    new DataView(out.buffer).setUint32(SUM_OFFSET, fnv1aBytes(data, sumSeed(key)));
    out.set(mix(data, key, false), DATA_OFFSET);
    return out;
  }

  // true, если байты файла — защищённая схема версии 2 и новее.
  function isPacked(bytes) {
    return bytes.length > DATA_OFFSET &&
      String.fromCharCode.apply(null, bytes.subarray(0, MAGIC.length)) === MAGIC;
  }

  /** Возвращает байты архива; при ошибке — исключение с текстом для пользователя. */
  function unpack(bytes) {
    if (bytes[VERSION_OFFSET] !== VERSION) {
      throw new Error('Версия защищённого формата не поддерживается: ' + bytes[VERSION_OFFSET] + '.');
    }
    var key = keyFromSalt(toHex(bytes.subarray(SALT_OFFSET, SUM_OFFSET)));
    var data = mix(bytes.subarray(DATA_OFFSET), key, true);
    var sum = new DataView(bytes.buffer, bytes.byteOffset).getUint32(SUM_OFFSET);
    if (fnv1aBytes(data, sumSeed(key)) !== sum) {
      throw new Error('Файл повреждён или был изменён.');
    }
    return data;
  }

  // true, если распарсенный JSON — конверт защищённой схемы версии 1.
  function isPackedV1(obj) {
    return !!obj && typeof obj === 'object' && obj.format === FORMAT;
  }

  /** Разворачивает конверт версии 1 в payload схемы; ошибки — как у unpack. */
  function unpackV1(container) {
    if (container.v !== 1) {
      throw new Error('Версия защищённого формата не поддерживается: ' + container.v + '.');
    }
    try {
      var raw = atob(container.data);
      var bytes = new Uint8Array(raw.length - SUM_LENGTH_V1);
      for (var i = 0; i < bytes.length; i++) {
        bytes[i] = raw.charCodeAt(i + SUM_LENGTH_V1);
      }
      var key = keyFromSalt(container.salt);
      var json = new TextDecoder('utf-8', { fatal: true }).decode(mix(bytes, key, true));
      var sum = ('0000000' + fnv1aText(json, sumSeed(key)).toString(16)).slice(-SUM_LENGTH_V1);
      if (sum === raw.slice(0, SUM_LENGTH_V1)) {
        return JSON.parse(json);
      }
    } catch (e) {
      console.warn('Защищённый файл не читается', e);
    }
    throw new Error('Файл повреждён или был изменён.');
  }

  return {
    pack: pack,
    unpack: unpack,
    isPacked: isPacked,
    unpackV1: unpackV1,
    isPackedV1: isPackedV1
  };
})();
