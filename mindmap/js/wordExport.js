var WordExport = (function () {
  'use strict';

  var W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  var R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  var WP_NS = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
  var A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  var PIC_NS = 'http://schemas.openxmlformats.org/drawingml/2006/picture';

  var REL_DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
  var REL_STYLES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
  var REL_HYPERLINK = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink';
  var REL_IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

  var MAX_IMAGE_WIDTH_PX = 576;
  var MAX_IMAGE_HEIGHT_PX = 700;
  var EMU_PER_PX = 9525;
  var INLINE_RE = /!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]*)\]\(([^)]+)\)|<u>([\s\S]*?)<\/u>|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*]+)\*|_([^_]+)_/g;

  function escapeXml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function encodeUtf8(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(str);
    }
    var utf8 = unescape(encodeURIComponent(str));
    var bytes = new Uint8Array(utf8.length);
    for (var i = 0; i < utf8.length; i++) {
      bytes[i] = utf8.charCodeAt(i);
    }
    return bytes;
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

  function dosDateTime(date) {
    var d = date || new Date();
    var time = ((d.getHours() & 0x1F) << 11) | ((d.getMinutes() & 0x3F) << 5) | ((d.getSeconds() >> 1) & 0x1F);
    var day = (((d.getFullYear() - 1980) & 0x7F) << 9) | ((d.getMonth() + 1) << 5) | (d.getDate() & 0x1F);
    return { time: time, date: day };
  }

  function makeZip(files) {
    var chunks = [];
    var central = [];
    var offset = 0;
    var dt = dosDateTime();

    function addChunk(parts, size) {
      chunks.push(parts);
      return size;
    }

    files.forEach(function (file) {
      var nameBytes = encodeUtf8(file.name);
      var data = file.data instanceof Uint8Array ? file.data : encodeUtf8(file.data);
      var crc = crc32(data);
      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint16(8, 0, true);
      lv.setUint16(10, dt.time, true);
      lv.setUint16(12, dt.date, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      addChunk([local, data], local.length + data.length);

      var cd = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dt.time, true);
      cv.setUint16(14, dt.date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + data.length;
    });

    var centralSize = 0;
    central.forEach(function (cd) { centralSize += cd.length; });

    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    var total = offset + centralSize + eocd.length;
    var result = new Uint8Array(total);
    var pos = 0;
    chunks.forEach(function (parts) {
      parts.forEach(function (part) {
        result.set(part, pos);
        pos += part.length;
      });
    });
    central.forEach(function (cd) {
      result.set(cd, pos);
      pos += cd.length;
    });
    result.set(eocd, pos);
    return result;
  }

  function clampHeading(level) {
    return Math.max(1, Math.min(9, level));
  }

  function parseInline(text, style) {
    style = style || {};
    var runs = [];
    var s = String(text == null ? '' : text);

    function pushText(value) {
      if (!value) {
        return;
      }
      runs.push({
        type: 'text',
        text: value,
        bold: !!style.bold,
        italic: !!style.italic,
        underline: !!style.underline,
        code: !!style.code,
        link: !!style.link
      });
    }

    var re = new RegExp(INLINE_RE.source, 'g');
    var last = 0;
    var m;
    while ((m = re.exec(s)) !== null) {
      if (m.index > last) {
        pushText(s.slice(last, m.index));
      }
      if (m[2] !== undefined) {
        runs.push({ type: 'image', url: m[2], alt: m[1] });
      } else if (m[4] !== undefined) {
        runs.push({
          type: 'link',
          url: m[4],
          runs: parseInline(m[3], Object.assign({}, style, { link: true }))
        });
      } else if (m[5] !== undefined) {
        runs = runs.concat(parseInline(m[5], Object.assign({}, style, { underline: true })));
      } else if (m[6] !== undefined) {
        runs = runs.concat(parseInline(m[6], Object.assign({}, style, { bold: true })));
      } else if (m[7] !== undefined) {
        runs = runs.concat(parseInline(m[7], Object.assign({}, style, { bold: true })));
      } else if (m[8] !== undefined) {
        runs = runs.concat(parseInline(m[8], Object.assign({}, style, { italic: true })));
      } else if (m[9] !== undefined) {
        runs = runs.concat(parseInline(m[9], Object.assign({}, style, { italic: true })));
      }
      last = re.lastIndex;
    }
    if (last < s.length) {
      pushText(s.slice(last));
    }
    return runs;
  }

  function createContext() {
    return {
      items: [],
      rels: [],
      nextRelId: 2,
      media: [],
      images: {},
      hyperlinkRels: {},
      nextDocPrId: 1
    };
  }

  function addItem(ctx, item) {
    ctx.items.push(item);
    return item;
  }

  function addParagraph(ctx, runs, options) {
    options = options || {};
    return addItem(ctx, {
      type: 'paragraph',
      runs: runs,
      style: options.style || null,
      indent: options.indent || 0
    });
  }

  function addHeading(ctx, level, runs) {
    var lvl = clampHeading(level);
    return addItem(ctx, {
      type: 'paragraph',
      runs: runs,
      style: 'Heading' + lvl,
      indent: 0
    });
  }

  function appendNote(ctx, markdown, childHeadingLevel) {
    var lines = String(markdown == null ? '' : markdown).replace(/\r\n/g, '\n').split('\n');
    var listType = null;
    var listIndex = 0;
    var inCode = false;
    var codeLines = [];

    function closeList() {
      listType = null;
      listIndex = 0;
    }

    function flushCode() {
      if (!codeLines.length) {
        codeLines = [];
        return;
      }
      var runs = [];
      codeLines.forEach(function (line, index) {
        if (index > 0) {
          runs.push({ type: 'text', text: '\n', code: true });
        }
        runs.push({ type: 'text', text: line, code: true });
      });
      addParagraph(ctx, runs, { indent: 360 });
      codeLines = [];
    }

    lines.forEach(function (line) {
      var isFence = /^\s*```\s*\S*\s*$/.test(line);
      if (isFence) {
        if (inCode) {
          flushCode();
          inCode = false;
        } else {
          closeList();
          inCode = true;
        }
        return;
      }
      if (inCode) {
        codeLines.push(line);
        return;
      }

      var headingMatch = /^\s*#{1,6}\s+(.*)$/.exec(line);
      var ulMatch = /^\s*[-*]\s+(.*)$/.exec(line);
      var olMatch = /^\s*\d+\.\s+(.*)$/.exec(line);

      if (headingMatch) {
        closeList();
        addHeading(ctx, childHeadingLevel, parseInline(headingMatch[1]));
      } else if (ulMatch) {
        if (listType !== 'ul') {
          closeList();
          listType = 'ul';
        }
        listIndex += 1;
        var ulRuns = [{ type: 'text', text: '• ' }].concat(parseInline(ulMatch[1]));
        addParagraph(ctx, ulRuns, { indent: 360 });
      } else if (olMatch) {
        if (listType !== 'ol') {
          closeList();
          listType = 'ol';
        }
        listIndex += 1;
        var olRuns = [{ type: 'text', text: listIndex + '. ' }].concat(parseInline(olMatch[1]));
        addParagraph(ctx, olRuns, { indent: 360 });
      } else if (line.trim() === '') {
        closeList();
      } else {
        closeList();
        addParagraph(ctx, parseInline(line));
      }
    });
    closeList();
    if (inCode) {
      flushCode();
    }
  }

  function appendTest(ctx, test) {
    if (!test || !Array.isArray(test.questions)) {
      return;
    }
    test.questions.forEach(function (question, index) {
      var questionRuns = [{ type: 'text', text: (index + 1) + '. ', bold: true }]
        .concat(parseInline(question.text, { bold: true }));
      addParagraph(ctx, questionRuns);

      if (question.type === 'freeform') {
        var expected = String(question.expectedAnswer == null ? '' : question.expectedAnswer);
        if (expected) {
          addParagraph(ctx, parseInline(expected, { underline: true }));
        }
        return;
      }

      var options = Array.isArray(question.options) ? question.options : [];
      options.forEach(function (option, optionIndex) {
        var optionRuns = [{ type: 'text', text: (optionIndex + 1) + '. ' }]
          .concat(parseInline(option && option.text, { underline: !!(option && option.correct) }));
        addParagraph(ctx, optionRuns, { indent: 360 });
      });
    });
  }

  function appendNode(ctx, node, level, numberPrefix) {
    var titleRuns;
    if (node.type === 'link') {
      var url = (typeof Model.getComment === 'function') ? String(Model.getComment(node.id) || '') : '';
      if (url) {
        titleRuns = [{
          type: 'link',
          url: url,
          runs: [{ type: 'text', text: node.text || '', link: true }]
        }];
      } else {
        titleRuns = [{ type: 'text', text: node.text || '' }];
      }
    } else {
      titleRuns = [{ type: 'text', text: node.text || '' }];
    }

    if (numberPrefix) {
      titleRuns = [{ type: 'text', text: numberPrefix + '. ' }].concat(titleRuns);
    } else {
      titleRuns = titleRuns.slice();
    }

    var lvl = clampHeading(level);
    addItem(ctx, {
      type: 'paragraph',
      runs: titleRuns,
      style: 'Heading' + lvl,
      indent: 0
    });

    var note = (typeof Model.getNote === 'function') ? Model.getNote(node.id) : undefined;
    if (note !== undefined && note !== null && String(note).trim() !== '') {
      appendNote(ctx, String(note), lvl + 1);
    }

    if (node.type === 'test') {
      var test = (typeof Model.getTest === 'function') ? Model.getTest(node.id) : (node.data && node.data.test);
      appendTest(ctx, test);
    }

    var children = (typeof Model.getChildren === 'function') ? Model.getChildren(node.id) : [];
    children.forEach(function (child, index) {
      var childNumber = numberPrefix ? numberPrefix + '.' + (index + 1) : String(index + 1);
      appendNode(ctx, child, lvl + 1, childNumber);
    });
  }

  function collectRunsImages(runs, urls) {
    if (!Array.isArray(runs)) {
      return;
    }
    runs.forEach(function (run) {
      if (!run) {
        return;
      }
      if (run.type === 'image' && run.url) {
        urls[run.url] = true;
      } else if (run.type === 'link') {
        collectRunsImages(run.runs, urls);
      }
    });
  }

  function collectImages(ctx) {
    var urls = {};
    ctx.items.forEach(function (item) {
      collectRunsImages(item.runs, urls);
    });
    return Object.keys(urls);
  }

  function decodeBase64(base64) {
    var cleaned = base64.replace(/\s+/g, '');
    var binary = atob(cleaned);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function parseDataUri(uri) {
    var match = /^data:([^;,]*)(;[^,]*)?,(.*)$/i.exec(uri);
    if (!match) {
      return null;
    }
    var mime = match[1] || 'text/plain';
    var params = match[2] || '';
    var payload = match[3];
    var bytes;
    if (/;base64/i.test(params)) {
      try {
        bytes = decodeBase64(payload);
      } catch (e) {
        return null;
      }
    } else {
      try {
        bytes = encodeUtf8(decodeURIComponent(payload));
      } catch (e) {
        return null;
      }
    }
    return { bytes: bytes, mime: mime };
  }

  function sniffImage(bytes) {
    if (!bytes || bytes.length < 4) {
      return null;
    }
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
      return 'image/png';
    }
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
      return 'image/jpeg';
    }
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
      return 'image/gif';
    }
    if (bytes[0] === 0x42 && bytes[1] === 0x4D) {
      return 'image/bmp';
    }
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes.length >= 12 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
      return 'image/webp';
    }
    return null;
  }

  var EXT_BY_MIME = {
    'image/png': 'png',
    'image/jpeg': 'jpeg',
    'image/jpg': 'jpeg',
    'image/gif': 'gif',
    'image/bmp': 'bmp'
  };

  function loadImageFromBytes(bytes, mime) {
    return new Promise(function (resolve) {
      var detectedMime = sniffImage(bytes) || mime || 'image/png';
      var ext = EXT_BY_MIME[detectedMime];
      var blob = new Blob([bytes], { type: detectedMime });
      var objectUrl = URL.createObjectURL(blob);

      function cleanup() {
        URL.revokeObjectURL(objectUrl);
      }

      var img = new Image();
      img.onload = function () {
        var width = img.naturalWidth || img.width;
        var height = img.naturalHeight || img.height;
        if (!width || !height) {
          cleanup();
          resolve(null);
          return;
        }
        if (ext) {
          cleanup();
          resolve({ bytes: bytes, ext: ext, width: width, height: height });
          return;
        }
        try {
          var canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          var context = canvas.getContext('2d');
          context.drawImage(img, 0, 0, width, height);
          var dataUrl = canvas.toDataURL('image/png');
          var parsed = parseDataUri(dataUrl);
          cleanup();
          if (!parsed) {
            resolve(null);
            return;
          }
          resolve({ bytes: parsed.bytes, ext: 'png', width: width, height: height });
        } catch (e) {
          cleanup();
          resolve(null);
        }
      };
      img.onerror = function () {
        cleanup();
        resolve(null);
      };
      img.src = objectUrl;
    });
  }

  function loadImageWithMime(url) {
    var trimmed = String(url || '').trim();
    if (!trimmed) {
      return Promise.resolve(null);
    }
    if (/^data:/i.test(trimmed)) {
      var parsed = parseDataUri(trimmed);
      if (!parsed) {
        return Promise.resolve(null);
      }
      return loadImageFromBytes(parsed.bytes, parsed.mime);
    }
    if (typeof fetch !== 'function') {
      return Promise.resolve(null);
    }
    return fetch(trimmed).then(function (response) {
      if (!response.ok) {
        throw new Error('HTTP ' + response.status);
      }
      return response.blob();
    }).then(function (blob) {
      var mime = blob.type;
      return blob.arrayBuffer().then(function (buffer) {
        return loadImageFromBytes(new Uint8Array(buffer), mime);
      });
    }).catch(function () {
      return null;
    });
  }

  function preloadImages(ctx) {
    var urls = collectImages(ctx);
    var jobs = urls.map(function (url) {
      return loadImageWithMime(url).then(function (info) {
        ctx.images[url] = info;
      });
    });
    return Promise.all(jobs);
  }

  function addRel(ctx, type, target, external) {
    var id = 'rId' + (ctx.nextRelId++);
    ctx.rels.push({
      id: id,
      type: type,
      target: target,
      external: !!external
    });
    return id;
  }

  function hyperlinkRel(ctx, url) {
    if (ctx.hyperlinkRels[url]) {
      return ctx.hyperlinkRels[url];
    }
    var id = addRel(ctx, REL_HYPERLINK, url, true);
    ctx.hyperlinkRels[url] = id;
    return id;
  }

  function ensureImage(ctx, url) {
    var info = ctx.images[url];
    if (!info) {
      return null;
    }
    if (!info.relId) {
      var index = ctx.media.length + 1;
      var name = 'image' + index + '.' + info.ext;
      info.relId = addRel(ctx, REL_IMAGE, 'media/' + name, false);
      info.mediaName = name;
      info.docPrId = ctx.nextDocPrId++;
      var scale = Math.min(1, MAX_IMAGE_WIDTH_PX / info.width, MAX_IMAGE_HEIGHT_PX / info.height);
      info.cx = Math.max(1, Math.round(info.width * scale * EMU_PER_PX));
      info.cy = Math.max(1, Math.round(info.height * scale * EMU_PER_PX));
      ctx.media.push({ name: 'media/' + name, data: info.bytes });
    }
    return info;
  }

  function renderTextRun(run) {
    var rPr = [];
    if (run.link) {
      rPr.push('<w:rStyle w:val="Hyperlink"/>');
    }
    if (run.code) {
      rPr.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>');
      rPr.push('<w:sz w:val="20"/><w:szCs w:val="20"/>');
    }
    if (run.bold) {
      rPr.push('<w:b/><w:bCs/>');
    }
    if (run.italic) {
      rPr.push('<w:i/><w:iCs/>');
    }
    if (run.underline) {
      rPr.push('<w:u w:val="single"/>');
    }
    var rPrXml = rPr.length ? '<w:rPr>' + rPr.join('') + '</w:rPr>' : '';
    var parts = String(run.text == null ? '' : run.text).split('\n');
    var content = '';
    parts.forEach(function (part, index) {
      if (index > 0) {
        content += '<w:br/>';
      }
      if (part !== '') {
        content += '<w:t xml:space="preserve">' + escapeXml(part) + '</w:t>';
      }
    });
    return '<w:r>' + rPrXml + content + '</w:r>';
  }

  function renderDrawingRun(info) {
    var id = info.docPrId;
    return '<w:r><w:drawing>' +
      '<wp:inline distT="0" distB="0" distL="0" distR="0">' +
      '<wp:extent cx="' + info.cx + '" cy="' + info.cy + '"/>' +
      '<wp:docPr id="' + id + '" name="Picture ' + id + '"/>' +
      '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:pic>' +
      '<pic:nvPicPr><pic:cNvPr id="' + id + '" name="' + escapeXml(info.mediaName || 'image') + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="' + info.relId + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + info.cx + '" cy="' + info.cy + '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
      '</pic:pic></a:graphicData></a:graphic>' +
      '</wp:inline></w:drawing></w:r>';
  }

  function renderRun(ctx, run) {
    if (!run) {
      return '';
    }
    if (run.type === 'text') {
      return renderTextRun(run);
    }
    if (run.type === 'link') {
      var url = String(run.url || '').trim();
      if (!url) {
        return renderRuns(ctx, run.runs);
      }
      var rid = hyperlinkRel(ctx, url);
      var innerRuns = (run.runs || []).map(function (inner) {
        if (inner.type === 'text') {
          var copy = Object.assign({}, inner, { link: true });
          return renderTextRun(copy);
        }
        return renderRun(ctx, inner);
      }).join('');
      return '<w:hyperlink r:id="' + rid + '" w:history="1">' + innerRuns + '</w:hyperlink>';
    }
    if (run.type === 'image') {
      var info = ensureImage(ctx, run.url);
      if (info) {
        return renderDrawingRun(info);
      }
      var alt = String(run.alt || run.url || '');
      if (/^https?:\/\//i.test(String(run.url || ''))) {
        return renderRun(ctx, {
          type: 'link',
          url: run.url,
          runs: [{ type: 'text', text: alt || run.url }]
        });
      }
      return renderTextRun({ type: 'text', text: alt });
    }
    return '';
  }

  function renderRuns(ctx, runs) {
    if (!Array.isArray(runs)) {
      return '';
    }
    return runs.map(function (run) { return renderRun(ctx, run); }).join('');
  }

  function renderParagraph(ctx, item) {
    var pPr = [];
    if (item.style) {
      pPr.push('<w:pStyle w:val="' + item.style + '"/>');
    }
    if (item.indent) {
      pPr.push('<w:ind w:left="' + item.indent + '"/>');
    }
    var pPrXml = pPr.length ? '<w:pPr>' + pPr.join('') + '</w:pPr>' : '';
    return '<w:p>' + pPrXml + renderRuns(ctx, item.runs) + '</w:p>';
  }

  function buildDocumentXml(ctx) {
    var body = ctx.items.map(function (item) {
      return renderParagraph(ctx, item);
    }).join('');
    var sectPr = '<w:sectPr>' +
      '<w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1134" w:right="850" w:bottom="1134" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/>' +
      '</w:sectPr>';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="' + W_NS + '" xmlns:r="' + R_NS + '" xmlns:wp="' + WP_NS + '" xmlns:a="' + A_NS + '" xmlns:pic="' + PIC_NS + '">' +
      '<w:body>' + body + sectPr + '</w:body></w:document>';
  }

  function buildStylesXml() {
    var sizes = [32, 28, 26, 24, 22, 22, 22, 22, 22];
    var headings = '';
    for (var i = 1; i <= 9; i++) {
      var size = sizes[i - 1];
      headings += '<w:style w:type="paragraph" w:styleId="Heading' + i + '">' +
        '<w:name w:val="heading ' + i + '"/>' +
        '<w:basedOn w:val="Normal"/>' +
        '<w:next w:val="Normal"/>' +
        '<w:qFormat/>' +
        '<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="' + (i - 1) + '"/></w:pPr>' +
        '<w:rPr><w:b/><w:bCs/><w:color w:val="1F3864"/><w:sz w:val="' + size + '"/><w:szCs w:val="' + size + '"/></w:rPr>' +
        '</w:style>';
    }
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:styles xmlns:w="' + W_NS + '">' +
      '<w:docDefaults>' +
      '<w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="ru-RU"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
      '</w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
      headings +
      '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
      '</w:styles>';
  }

  function buildRelsXml(rels, root) {
    var inner = rels.map(function (rel) {
      return '<Relationship Id="' + rel.id + '" Type="' + rel.type + '" Target="' + escapeXml(rel.target) + '"' +
        (rel.external ? ' TargetMode="External"' : '') + '/>';
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + inner + '</Relationships>';
  }

  function buildContentTypesXml(media) {
    var defaults = {
      rels: 'application/vnd.openxmlformats-package.relationships+xml',
      xml: 'application/xml'
    };
    media.forEach(function (item) {
      var ext = item.name.split('.').pop().toLowerCase();
      if (ext === 'jpg' || ext === 'jpeg') {
        defaults.jpeg = 'image/jpeg';
      } else if (ext === 'png') {
        defaults.png = 'image/png';
      } else if (ext === 'gif') {
        defaults.gif = 'image/gif';
      } else if (ext === 'bmp') {
        defaults.bmp = 'image/bmp';
      }
    });
    var defaultXml = Object.keys(defaults).map(function (ext) {
      return '<Default Extension="' + ext + '" ContentType="' + defaults[ext] + '"/>';
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      defaultXml +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>';
  }

  function buildBlob(node) {
    return new Promise(function (resolve, reject) {
      try {
        var ctx = createContext();
        appendNode(ctx, node, 1, null);
        preloadImages(ctx).then(function () {
          var documentXml = buildDocumentXml(ctx);
          var stylesXml = buildStylesXml();
          var docRels = [{
            id: 'rId1',
            type: REL_STYLES,
            target: 'styles.xml',
            external: false
          }].concat(ctx.rels);
          var documentRelsXml = buildRelsXml(docRels, true);
          var rootRelsXml = buildRelsXml([{
            id: 'rId1',
            type: REL_DOC,
            target: 'word/document.xml',
            external: false
          }], true);
          var contentTypesXml = buildContentTypesXml(ctx.media);

          var files = [
            { name: '[Content_Types].xml', data: contentTypesXml },
            { name: '_rels/.rels', data: rootRelsXml },
            { name: 'word/document.xml', data: documentXml },
            { name: 'word/styles.xml', data: stylesXml },
            { name: 'word/_rels/document.xml.rels', data: documentRelsXml }
          ];
          ctx.media.forEach(function (item) {
            files.push({ name: 'word/' + item.name, data: item.data });
          });

          var zipBytes = makeZip(files);
          var blob = new Blob([zipBytes], {
            type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          });
          resolve(blob);
        }).catch(reject);
      } catch (e) {
        reject(e);
      }
    });
  }

  function sanitizeFileName(raw) {
    var safe = String(raw == null ? '' : raw)
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .replace(/[\\/:*?"<>|]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[\s.]+|[\s.]+$/g, '');
    if (!safe || safe === 'Без названия') {
      return 'Схема';
    }
    if (safe.length > 80) {
      safe = safe.slice(0, 80).replace(/[\s.]+$/g, '');
    }
    return safe;
  }

  function downloadBlob(blob, fileName) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function resolveNode(nodeId) {
    var node = nodeId ? Model.getNode(nodeId) : null;
    return node || Model.getRoot();
  }

  function buildDocument(nodeId) {
    var node = resolveNode(nodeId);
    if (!node) {
      return Promise.reject(new Error('Схема пуста'));
    }
    return buildBlob(node);
  }

  function exportFromNode(nodeId) {
    var node = resolveNode(nodeId);
    if (!node) {
      alert('Нет узла для экспорта');
      return Promise.resolve();
    }
    return buildBlob(node).then(function (blob) {
      downloadBlob(blob, sanitizeFileName(node.text) + '.docx');
    }).catch(function (e) {
      console.error('Ошибка экспорта в Word:', e);
      alert('Не удалось экспортировать схему в Word: ' + (e && e.message ? e.message : e));
    });
  }

  return {
    exportFromNode: exportFromNode,
    buildDocument: buildDocument
  };
})();
