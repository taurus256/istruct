/*
 * images.js — изображения в Markdown-полях (заметки, тесты).
 *
 * В тексте изображение задаётся одним из двух способов:
 *   ![подпись](https://...)      — внешний адрес, картинку грузит браузер;
 *   ![подпись](image:<sha-256>)  — локальная картинка из IndexedDB (Storage).
 * Ключ — хэш содержимого: одинаковые картинки хранятся один раз, а ссылка из
 * JSON находит свою картинку после импорта файла .istruct на другом компьютере.
 *
 * В DOM локальная картинка — <img data-image-ref="image:...">, src (blob:)
 * проставляется асинхронно и в Markdown никогда не попадает.
 */
var Images = (function () {
  var PREFIX = 'image:';
  var MAX_BYTES = 10 * 1024 * 1024;
  var ID_RE = /^[0-9a-f]{64}$/;

  var EXTENSIONS = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/bmp': 'bmp',
    'image/webp': 'webp',
    'image/svg+xml': 'svg'
  };

  var urls = {};      // id → blob: URL загруженной картинки
  var refsByUrl = {}; // тот же URL → ссылка image:...
  var hydrateTimer = null;

  /* ========================= Формат и содержимое ======================== */

  // Тип по содержимому: расширению и MIME из файла доверять нельзя.
  function sniff(bytes) {
    function startsWith(signature, offset) {
      return signature.every(function (b, i) { return bytes[(offset || 0) + i] === b; });
    }
    if (startsWith([0x89, 0x50, 0x4E, 0x47])) { return 'image/png'; }
    if (startsWith([0xFF, 0xD8, 0xFF])) { return 'image/jpeg'; }
    if (startsWith([0x47, 0x49, 0x46])) { return 'image/gif'; }
    if (startsWith([0x42, 0x4D])) { return 'image/bmp'; }
    if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) {
      return 'image/webp';
    }
    var head = new TextDecoder().decode(bytes.subarray(0, 1024));
    if (/^\s*(<\?xml|<!--|<!doctype svg|<svg)/i.test(head) && /<svg[\s>]/i.test(head)) {
      return 'image/svg+xml';
    }
    return null;
  }

  function toHex(bytes) {
    return Array.prototype.map.call(bytes, function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }

  // crypto.subtle есть только на https/localhost; при открытии приложения по
  // http в локальной сети ключи должны получаться теми же — считаем сами.
  function sha256(bytes) {
    function fraction(x) {
      return ((x - Math.floor(x)) * 0x100000000) | 0;
    }
    var k = [];
    var h = [];
    for (var n = 2; k.length < 64; n++) {
      var prime = true;
      for (var d = 2; d * d <= n; d++) {
        if (n % d === 0) { prime = false; break; }
      }
      if (prime) {
        if (h.length < 8) { h.push(fraction(Math.sqrt(n))); }
        k.push(fraction(Math.cbrt(n)));
      }
    }
    var padded = new Uint8Array(((bytes.length + 8 >> 6) + 1) * 64);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    var view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x20000000));
    view.setUint32(padded.length - 4, (bytes.length << 3) >>> 0);

    function rotr(x, r) { return (x >>> r) | (x << (32 - r)); }
    var w = new Int32Array(64);
    for (var offset = 0; offset < padded.length; offset += 64) {
      var s = h.slice();
      for (var i = 0; i < 64; i++) {
        if (i < 16) {
          w[i] = view.getInt32(offset + i * 4);
        } else {
          var a = w[i - 15];
          var b = w[i - 2];
          w[i] = w[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) +
            w[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10));
        }
        var t1 = (s[7] + (rotr(s[4], 6) ^ rotr(s[4], 11) ^ rotr(s[4], 25)) +
          ((s[4] & s[5]) ^ (~s[4] & s[6])) + k[i] + w[i]) | 0;
        var t2 = ((rotr(s[0], 2) ^ rotr(s[0], 13) ^ rotr(s[0], 22)) +
          ((s[0] & s[1]) ^ (s[0] & s[2]) ^ (s[1] & s[2]))) | 0;
        s = [(t1 + t2) | 0, s[0], s[1], s[2], (s[3] + t1) | 0, s[4], s[5], s[6]];
      }
      for (var j = 0; j < 8; j++) { h[j] = (h[j] + s[j]) | 0; }
    }
    return h.map(function (x) { return ('0000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
  }

  /** Запись хранилища по байтам файла: Promise<{ id, mime, bytes } | null>. */
  function makeRecord(bytes) {
    var mime = sniff(bytes);
    if (!mime) {
      return Promise.resolve(null);
    }
    var digest = (window.crypto && crypto.subtle)
      ? crypto.subtle.digest('SHA-256', bytes).then(function (hash) { return toHex(new Uint8Array(hash)); })
      : Promise.resolve(sha256(bytes));
    return digest.then(function (id) {
      return { id: id, mime: mime, bytes: bytes };
    });
  }

  function parseDataUri(uri) {
    var match = /^data:([^;,]*)((?:;[^,]*)?),([\s\S]*)$/i.exec(uri);
    if (!match) {
      return null;
    }
    try {
      if (!/;base64/i.test(match[2])) {
        return { mime: match[1], bytes: Zip.utf8(decodeURIComponent(match[3])) };
      }
      var binary = atob(match[3].replace(/\s+/g, ''));
      var bytes = new Uint8Array(binary.length);
      for (var i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return { mime: match[1], bytes: bytes };
    } catch (e) {
      return null;
    }
  }

  /* ============================== Ссылки ================================= */

  function isRef(url) {
    return String(url).indexOf(PREFIX) === 0;
  }

  function idFromRef(ref) {
    var id = String(ref).slice(PREFIX.length);
    return isRef(ref) && ID_RE.test(id) ? id : null;
  }

  /** Ключи всех локальных картинок, упомянутых в payload'е схемы. */
  function collectIds(payload) {
    var ids = {};
    (JSON.stringify(payload).match(/image:[0-9a-f]{64}/g) || []).forEach(function (ref) {
      ids[ref.slice(PREFIX.length)] = true;
    });
    return Object.keys(ids);
  }

  function fileName(record) {
    return record.id + '.' + EXTENSIONS[record.mime];
  }

  /* ============================ Добавление =============================== */

  function remember(record) {
    if (!urls[record.id]) {
      // SVG — через data:, а не blob:: иначе скрипт из чужого файла выполнился бы с
      // правами приложения, если открыть картинку в отдельной вкладке.
      var url = record.mime === 'image/svg+xml'
        ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new TextDecoder().decode(record.bytes))
        : URL.createObjectURL(new Blob([record.bytes], { type: record.mime }));
      urls[record.id] = url;
      refsByUrl[url] = PREFIX + record.id;
    }
  }

  function store(bytes) {
    return makeRecord(bytes).then(function (record) {
      if (!record) {
        throw new Error('формат не поддерживается (нужен PNG, JPEG, GIF, WebP, BMP или SVG)');
      }
      return Storage.putImages([record]).then(function () {
        remember(record);
        return PREFIX + record.id;
      });
    });
  }

  /** Сохраняет файл изображения; Promise со ссылкой image:... */
  function addFile(file) {
    if (file.size > MAX_BYTES) {
      return Promise.reject(new Error('файл больше 10 МБ'));
    }
    return file.arrayBuffer().then(function (buffer) {
      return store(new Uint8Array(buffer));
    });
  }

  function addDataUri(uri) {
    var parsed = parseDataUri(uri);
    return parsed ? store(parsed.bytes) : Promise.reject(new Error('данные повреждены'));
  }

  // Вызывает fn(объект, поле) для каждого Markdown-поля схемы.
  function eachMarkdownField(payload, fn) {
    function visit(owner, field) {
      if (owner && typeof owner[field] === 'string') {
        fn(owner, field);
      }
    }
    Object.keys(payload.nodes).forEach(function (key) {
      var data = payload.nodes[key].data;
      if (!data) {
        return;
      }
      visit(data, 'note');
      if (!data.test) {
        return;
      }
      visit(data.test, 'description');
      (Array.isArray(data.test.questions) ? data.test.questions : []).forEach(function (question) {
        visit(question, 'text');
        (question && Array.isArray(question.options) ? question.options : []).forEach(function (option) {
          visit(option, 'text');
        });
      });
    });
  }

  /**
   * Переносит картинки, встроенные в Markdown как base64 (так их хранили
   * прежние версии), в хранилище и заменяет их ссылками. Payload меняется
   * только после записи картинок. Нераспознанные данные остаются как есть.
   * Promise<boolean> — изменился ли payload.
   */
  function internalize(payload) {
    var DATA_IMAGE_RE = /(!\[[^\]]*\]\()(data:image\/[^)]+)(\))/g;
    var refs = {};
    eachMarkdownField(payload, function (owner, field) {
      owner[field].replace(DATA_IMAGE_RE, function (m, before, uri) {
        refs[uri] = null;
      });
    });
    var records = [];
    return Promise.all(Object.keys(refs).map(function (uri) {
      var parsed = parseDataUri(uri);
      return parsed && makeRecord(parsed.bytes).then(function (record) {
        if (record) {
          records.push(record);
          refs[uri] = PREFIX + record.id;
        }
      });
    })).then(function () {
      if (!records.length) {
        return false;
      }
      return Storage.putImages(records).then(function () {
        eachMarkdownField(payload, function (owner, field) {
          owner[field] = owner[field].replace(DATA_IMAGE_RE, function (m, before, uri, after) {
            return before + (refs[uri] || uri) + after;
          });
        });
        return true;
      });
    });
  }

  /* ============================ Отображение ============================== */

  function escapeQuotes(s) {
    return s.replace(/"/g, '&quot;');
  }

  /** HTML картинки. alt и url — уже с экранированными &, < и >. */
  function html(alt, url) {
    var altAttr = ' alt="' + escapeQuotes(alt) + '"';
    if (!isRef(url)) {
      return '<img src="' + escapeQuotes(url) + '"' + altAttr + '>';
    }
    scheduleHydrate();
    var src = urls[idFromRef(url)];
    return '<img data-image-ref="' + escapeQuotes(url) + '"' + altAttr + (src ? ' src="' + src + '"' : '') + '>';
  }

  // Вызывающий код вставляет HTML синхронно, поэтому к таймеру картинки уже
  // в документе. Картинки из разметки, не попавшей в документ (текст для
  // поиска), не загружаются.
  function scheduleHydrate() {
    if (hydrateTimer === null) {
      hydrateTimer = setTimeout(hydrate, 0);
    }
  }

  function hydrate() {
    hydrateTimer = null;
    var pending = Array.prototype.slice.call(document.querySelectorAll('img[data-image-ref]:not([src])'));
    if (!pending.length) {
      return;
    }
    var ids = pending.map(function (img) {
      return idFromRef(img.getAttribute('data-image-ref'));
    });
    Storage.getImages(ids.filter(function (id) { return id && !urls[id]; })).then(function (records) {
      Object.keys(records).forEach(function (id) { remember(records[id]); });
      pending.forEach(function (img, i) {
        var src = urls[ids[i]];
        img.classList.toggle('image-missing', !src);
        if (src) {
          img.src = src;
          img.removeAttribute('title');
        } else {
          img.title = 'Изображения нет на этом компьютере. Загрузите файл схемы с изображениями (.istruct).';
        }
      });
    }).catch(function (e) {
      console.error('Не удалось загрузить изображения', e);
    });
  }

  // Скобка в адресе закрыла бы Markdown-ссылку раньше времени.
  function escapeUrl(url) {
    return url.replace(/\(/g, '%28').replace(/\)/g, '%29');
  }

  /** Адрес картинки для Markdown: ссылка image:... либо внешний URL. */
  function refOf(img) {
    var src = img.getAttribute('src') || '';
    return img.getAttribute('data-image-ref') || refsByUrl[src] || escapeUrl(src);
  }

  function urlOf(ref) {
    return urls[idFromRef(ref)];
  }

  return {
    sniff: sniff,
    sha256: sha256,
    makeRecord: makeRecord,
    parseDataUri: parseDataUri,
    isRef: isRef,
    idFromRef: idFromRef,
    collectIds: collectIds,
    fileName: fileName,
    addFile: addFile,
    addDataUri: addDataUri,
    internalize: internalize,
    html: html,
    refresh: scheduleHydrate,
    escapeUrl: escapeUrl,
    refOf: refOf,
    urlOf: urlOf
  };
})();
