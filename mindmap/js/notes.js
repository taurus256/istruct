/*
 * notes.js — вью «Заметки» (#notes-view) внутри общей боковой панели #side-panel.
 *
 * ВАЖНО: открытием/закрытием самой панели и классом кнопки #btn-notes теперь
 * управляет координатор в app.js (панель общая для заметок и тестов). Этот
 * модуль отвечает ТОЛЬКО за содержимое вью заметок: загрузку/сохранение заметки
 * выделенного узла и форматирование. Координатор вызывает Notes.showNode(id)
 * при показе вью и Notes.saveCurrent() перед уходом с узла/закрытием.
 *
 * Заметка хранится как атрибут узла node.data.note (Markdown-строка), см. model.js.
 *
 * Два режима редактирования:
 *   - 'source'  — правка Markdown-исходника в <textarea id="notes-source">;
 *   - 'visual'  — визуальная правка в <div id="notes-visual" contenteditable>.
 * Кнопка #notes-mode-toggle переключает режим и конвертирует содержимое через
 * пару компактных конвертеров mdToHtml()/htmlToMd() (без внешних библиотек).
 *
 * Модуль не использует ES-модули — открывается через file:// обычным <script>.
 */

var Notes = (function () {
  var mode = 'visual'; // 'source' | 'visual' — по умолчанию визуальный режим
  var currentNodeId = null;
  var saveTimer = null;
  var SAVE_DEBOUNCE_MS = 350;

  // DOM-ссылки (заполняются в init()).
  var viewEl = null;      // #notes-view
  var titleEl = null;     // .notes-panel__title
  var iconEl = null;      // .notes-panel__icon img
  var toolbarEl = null;
  var sourceEl = null;    // <textarea>
  var visualEl = null;    // contenteditable <div>
  var modeToggleEl = null;

  // Необязательный колбэк «закрыть панель» — регистрируется координатором
  // (app.js), т.к. кнопкой ✕ теперь управляет общая панель.
  var onCloseRequest = null;
  function setOnCloseRequest(fn) {
    onCloseRequest = (typeof fn === 'function') ? fn : null;
  }

  /* ============================ Инициализация ============================ */

  function init() {
    viewEl = document.getElementById('notes-view');
    titleEl = viewEl ? viewEl.querySelector('.notes-panel__title') : null;
    iconEl = viewEl ? viewEl.querySelector('.notes-panel__icon img') : null;
    toolbarEl = document.getElementById('notes-toolbar');
    sourceEl = document.getElementById('notes-source');
    visualEl = document.getElementById('notes-visual');
    modeToggleEl = document.getElementById('notes-mode-toggle');

    if (!viewEl) {
      return; // разметки нет — модуль неактивен
    }

    // Кнопка закрытия в шапке панели — просим координатор закрыть панель.
    var closeBtn = document.getElementById('notes-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', function () {
        if (onCloseRequest) {
          onCloseRequest();
        }
      });
    }

    // Кнопки форматирования (data-cmd), кроме кнопки переключения режима.
    if (toolbarEl) {
      toolbarEl.addEventListener('click', function (e) {
        var btn = e.target.closest ? e.target.closest('button[data-cmd]') : null;
        if (!btn) {
          return;
        }
        if (btn.getAttribute('data-cmd') === 'image') {
          openImageMenu(btn);
          return;
        }
        applyFormat(btn.getAttribute('data-cmd'));
      });
    }
    initImages();

    if (modeToggleEl) {
      modeToggleEl.addEventListener('click', toggleMode);
    }

    // Ввод в любом из редакторов — отложенное сохранение.
    if (sourceEl) {
      sourceEl.addEventListener('input', scheduleSave);
    }
    if (visualEl) {
      visualEl.addEventListener('input', scheduleSave);
      visualEl.addEventListener('input', normalizeImages);
      visualEl.addEventListener('input', clearHighlight);
      // Плейсхолдер через CSS :empty; убеждаемся, что пустой редактор реально
      // пуст (без <br>), чтобы :empty срабатывал.
      visualEl.addEventListener('blur', normalizeVisualIfEmpty);
      // Клик по ссылке внутри визуального редактора — переход по URL в новой
      // вкладке (то же поведение, что Ctrl+клик по узлу-ссылке на диаграмме).
      // Внутри contenteditable ссылки по умолчанию не открываются кликом —
      // без preventDefault курсор просто встал бы в текст ссылки.
      visualEl.addEventListener('click', function (e) {
        var link = e.target.closest ? e.target.closest('a') : null;
        if (!link) {
          return;
        }
        e.preventDefault();
        var url = link.getAttribute('href');
        if (url) {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      });
    }

    updateModeClass();
  }

  /* ================== Показ вью и смена выделения ==================== */

  // Показать заметку узла id (вызывает координатор при показе вью заметок).
  // Перед сменой узла координатор сам вызывает saveCurrent() при необходимости,
  // но на всякий случай сохраняем предыдущий, если узел меняется.
  function showNode(id) {
    if (id !== currentNodeId) {
      saveCurrent();
    }
    loadNode(id);
  }

  // Загружает заметку узла id в редактор (в текущем режиме).
  function loadNode(id) {
    clearHighlight();
    currentNodeId = (id != null) ? id : null;

    var md = '';
    var node = null;
    if (currentNodeId != null) {
      node = Model.getNode(currentNodeId);
      var stored = Model.getNote(currentNodeId);
      md = (stored !== undefined && stored !== null) ? String(stored) : '';
    }
    if (titleEl) {
      titleEl.textContent = 'Текст узла';
    }
    if (iconEl) {
      iconEl.src = (node && node.type === 'link')
        ? 'assets/icons/link.svg'
        : 'assets/icons/type.svg';
    }

    // Заметки редактируются и в схеме курса ("locked") — это конспект учащегося.
    var editable = currentNodeId != null;
    var placeholder = editable ? 'Добавьте текст узла' : 'Узел не выбран';
    if (sourceEl) {
      sourceEl.placeholder = placeholder;
      sourceEl.value = md;
      sourceEl.disabled = !editable;
    }
    if (visualEl) {
      visualEl.dataset.placeholder = placeholder;
      visualEl.innerHTML = md ? mdToHtml(md) : '';
      visualEl.setAttribute('contenteditable', editable ? 'true' : 'false');
    }
  }

  /* ============================ Сохранение ============================== */

  function scheduleSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
    }
    saveTimer = setTimeout(saveCurrent, SAVE_DEBOUNCE_MS);
  }

  // Сериализует текущее содержимое редактора в Markdown и пишет в модель.
  function saveCurrent() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (currentNodeId == null || !Model.getNode(currentNodeId)) {
      return;
    }
    var md = getEditorMarkdown();
    var trimmed = md.trim();
    var stored = Model.getNote(currentNodeId);
    var storedNormalized = (stored === undefined || stored === null) ? '' : String(stored);
    if (trimmed === storedNormalized.trim() && !(trimmed === '' && storedNormalized !== '')) {
      // Заметка фактически не изменилась с момента загрузки/последнего сохранения —
      // не засоряем undo-стек пустым шагом.
      return;
    }
    Undo.push();
    if (trimmed === '') {
      Model.clearNote(currentNodeId);
    } else {
      Model.setNote(currentNodeId, md);
    }
    Storage.save();
  }

  // Возвращает текущее содержимое активного редактора как Markdown.
  function getEditorMarkdown() {
    if (mode === 'visual') {
      return visualEl ? htmlToMd(visualEl.innerHTML) : '';
    }
    return sourceEl ? sourceEl.value : '';
  }

  /* ======================= Переключение режимов ========================= */

  function toggleMode() {
    clearHighlight();
    // Конвертируем содержимое из текущего режима в другой.
    if (mode === 'source') {
      var md = sourceEl ? sourceEl.value : '';
      if (visualEl) {
        visualEl.innerHTML = md ? mdToHtml(md) : '';
      }
      mode = 'visual';
    } else {
      var html = visualEl ? visualEl.innerHTML : '';
      if (sourceEl) {
        sourceEl.value = htmlToMd(html);
      }
      mode = 'source';
    }
    updateModeClass();
  }

  function updateModeClass() {
    if (viewEl) {
      viewEl.classList.toggle('notes-panel--visual', mode === 'visual');
      viewEl.classList.toggle('notes-panel--source', mode === 'source');
    }
    if (modeToggleEl) {
      // Иконка кнопки статична (notes-code.svg, задана в index.html) — в визуальном режиме
      // кнопка предлагает уйти в исходник и наоборот, меняется только title.
      modeToggleEl.title = (mode === 'visual')
        ? 'Показать Markdown-исходник'
        : 'Показать визуальный редактор';
      // "Нажатое" состояние (см. .notes-btn--selected в layout.css) — пока
      // открыт Markdown-исходник, т.к. это отклонение от визуального режима
      // по умолчанию, а не наоборот.
      modeToggleEl.classList.toggle('notes-btn--selected', mode === 'source');
    }
  }

  /* ========================= Форматирование ============================= */

  function applyFormat(cmd) {
    if (currentNodeId == null) {
      return; // нет узла — форматировать нечего
    }
    if (mode === 'visual') {
      applyVisualFormat(cmd);
    } else {
      applySourceFormat(cmd);
    }
    scheduleSave();
  }

  // Визуальный режим: используем execCommand над contenteditable.
  function applyVisualFormat(cmd) {
    if (!visualEl) {
      return;
    }
    visualEl.focus();
    switch (cmd) {
      case 'bold':
        document.execCommand('bold', false, null);
        break;
      case 'italic':
        document.execCommand('italic', false, null);
        break;
      case 'underline':
        document.execCommand('underline', false, null);
        break;
      case 'heading':
        // Тогл заголовка: если текущий блок уже h1..h6 — возвращаем в абзац,
        // иначе делаем h1. queryCommandValue('formatBlock') возвращает имя
        // блочного тега активной строки.
        var block = '';
        try { block = document.queryCommandValue('formatBlock') || ''; } catch (e) { block = ''; }
        var isHeading = /^h[1-6]$/.test(String(block).toLowerCase());
        document.execCommand('formatBlock', false, isHeading ? 'P' : 'H1');
        break;
      case 'ul':
        document.execCommand('insertUnorderedList', false, null);
        break;
      case 'ol':
        document.execCommand('insertOrderedList', false, null);
        break;
      case 'link':
        var url = window.prompt('URL ссылки:', 'https://');
        if (url) {
          document.execCommand('createLink', false, url);
        }
        break;
      default:
        break;
    }
  }

  // Markdown-режим: модифицируем выделение в <textarea> вручную.
  function applySourceFormat(cmd) {
    if (!sourceEl) {
      return;
    }
    sourceEl.focus();
    var start = sourceEl.selectionStart;
    var end = sourceEl.selectionEnd;
    var value = sourceEl.value;
    var sel = value.slice(start, end);

    var replacement = sel;
    var newStart = start;
    var newEnd = end;

    switch (cmd) {
      case 'bold':
        replacement = '**' + sel + '**';
        newStart = start + 2;
        newEnd = newStart + sel.length;
        break;
      case 'italic':
        replacement = '*' + sel + '*';
        newStart = start + 1;
        newEnd = newStart + sel.length;
        break;
      case 'underline':
        replacement = '<u>' + sel + '</u>';
        newStart = start + 3;
        newEnd = newStart + sel.length;
        break;
      case 'heading':
        // Заголовок работает построчно — расширяем выделение до границ строк,
        // чтобы тоглить префикс "# " целиком у каждой затронутой строки.
        var lineStart = value.lastIndexOf('\n', start - 1) + 1;
        var lineEndIdx = value.indexOf('\n', end);
        if (lineEndIdx === -1) { lineEndIdx = value.length; }
        var block = value.slice(lineStart, lineEndIdx);
        // Если все непустые строки уже заголовки — снимаем, иначе добавляем.
        var blockLines = block.split('\n');
        var allHeadings = blockLines.every(function (l) {
          return l.trim() === '' || /^#{1,6}\s+/.test(l);
        });
        var toggled = blockLines.map(function (l) {
          if (l.trim() === '') { return l; }
          return allHeadings ? l.replace(/^#{1,6}\s+/, '') : ('# ' + l);
        }).join('\n');
        sourceEl.value = value.slice(0, lineStart) + toggled + value.slice(lineEndIdx);
        sourceEl.setSelectionRange(lineStart, lineStart + toggled.length);
        return;
      case 'ul':
        replacement = prefixLines(sel || '', function () { return '- '; });
        newEnd = start + replacement.length;
        newStart = start;
        break;
      case 'ol':
        replacement = prefixLines(sel || '', function (i) { return (i + 1) + '. '; });
        newEnd = start + replacement.length;
        newStart = start;
        break;
      case 'link':
        var url = window.prompt('URL ссылки:', 'https://');
        if (!url) { return; }
        replacement = '[' + (sel || 'ссылка') + '](' + url + ')';
        newStart = start;
        newEnd = start + replacement.length;
        break;
      default:
        return;
    }

    sourceEl.value = value.slice(0, start) + replacement + value.slice(end);
    sourceEl.setSelectionRange(newStart, newEnd);
  }

  // Добавляет к каждой строке текста префикс, вычисляемый функцией makePrefix(index).
  function prefixLines(text, makePrefix) {
    var lines = (text === '') ? [''] : text.split('\n');
    return lines.map(function (line, i) {
      return makePrefix(i) + line;
    }).join('\n');
  }

  /* ============================ Изображения ============================ */

  var DEFAULT_ALT = 'изображение';
  var imageInputEl = null;
  var imagePlace = null;             // место вставки, запомненное при открытии меню
  var convertedImages = new WeakSet(); // <img> с base64, уже отправленные в хранилище

  function initImages() {
    imageInputEl = document.getElementById('input-note-image');
    imageInputEl.addEventListener('change', function () {
      insertFiles(imagePlace, Array.prototype.slice.call(imageInputEl.files));
      imageInputEl.value = ''; // чтобы тот же файл можно было выбрать снова
    });
    ActionManager.registerAll({
      note_image_file: function () { imageInputEl.click(); },
      note_image_url: insertImageByUrl
    });
    [sourceEl, visualEl].forEach(function (editor) {
      editor.addEventListener('paste', onPaste);
      editor.addEventListener('dragover', function (e) {
        if (hasFiles(e.dataTransfer)) {
          e.preventDefault();
        }
      });
      editor.addEventListener('drop', onDrop);
    });
  }

  function openImageMenu(btn) {
    if (currentNodeId == null) {
      return;
    }
    imagePlace = currentPlace();
    PopupMenu.open('noteImage', btn);
  }

  // Место вставки запоминается заранее: меню и выбор файла забирают фокус,
  // а запись файла в хранилище асинхронна.
  function currentPlace() {
    var selection = window.getSelection();
    var inVisual = selection.rangeCount && visualEl.contains(selection.getRangeAt(0).commonAncestorContainer);
    return {
      nodeId: currentNodeId,
      mode: mode,
      range: inVisual ? selection.getRangeAt(0).cloneRange() : null
    };
  }

  function insertImageByUrl() {
    var place = imagePlace;
    var url = (window.prompt('Адрес изображения:', 'https://') || '').trim();
    if (!url || url === 'https://') {
      return;
    }
    if (/^data:/i.test(url)) {
      Images.addDataUri(url).then(function (ref) {
        insertImages(place, [{ alt: DEFAULT_ALT, url: ref }]);
      }).catch(reportImageError);
      return;
    }
    insertImages(place, [{ alt: DEFAULT_ALT, url: Images.escapeUrl(url) }]);
  }

  // Подпись — имя файла: по ней картинку распознаёт нейросеть. Скриншоту
  // из буфера браузер даёт общее имя image.png.
  function altFor(file) {
    var name = file.name.replace(/\.[^.]+$/, '').replace(/[\[\]\s]+/g, ' ').trim();
    return (name && name !== 'image') ? name : DEFAULT_ALT;
  }

  function insertFiles(place, files) {
    if (!files.length) {
      return Promise.resolve();
    }
    return Promise.all(files.map(function (file) {
      return Images.addFile(file).then(function (ref) {
        return { alt: altFor(file), url: ref };
      }).catch(function (e) {
        throw new Error('«' + file.name + '»: ' + e.message);
      });
    })).then(function (images) {
      insertImages(place, images);
    }).catch(reportImageError);
  }

  function reportImageError(e) {
    console.error('Не удалось вставить изображение', e);
    alert('Не удалось вставить изображение. ' + e.message);
  }

  function insertImages(place, images) {
    if (place.nodeId !== currentNodeId || place.mode !== mode) {
      alert('Изображение не вставлено: узел или режим редактора изменился.');
      return;
    }
    if (mode === 'source') {
      sourceEl.setRangeText(images.map(function (image) {
        return '![' + image.alt + '](' + image.url + ')';
      }).join('\n'), sourceEl.selectionStart, sourceEl.selectionEnd, 'end');
      sourceEl.focus();
      scheduleSave();
      return;
    }
    visualEl.focus();
    var range = place.range;
    if (!range || !visualEl.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(visualEl);
      range.collapse(false);
    }
    var selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    // execCommand сохраняет браузерный undo и сам вызывает input → scheduleSave.
    document.execCommand('insertHTML', false, images.map(function (image) {
      return Images.html(escapeHtml(image.alt), escapeHtml(image.url));
    }).join(' '));
  }

  function onPaste(e) {
    var files = Array.prototype.filter.call(e.clipboardData.files, function (file) {
      return file.type.indexOf('image/') === 0;
    });
    // Word и Excel кладут в буфер и текст, и его снимок — тогда нужен текст.
    if (!files.length || currentNodeId == null || e.clipboardData.getData('text/plain').trim()) {
      return;
    }
    e.preventDefault();
    insertFiles(currentPlace(), files);
  }

  function hasFiles(dataTransfer) {
    return Array.prototype.indexOf.call(dataTransfer.types, 'Files') !== -1;
  }

  function onDrop(e) {
    // Перетаскивание картинки внутри заметки тоже несёт файл, но это перенос HTML.
    if (!hasFiles(e.dataTransfer) || e.dataTransfer.getData('text/html')) {
      return;
    }
    e.preventDefault();
    if (currentNodeId == null) {
      return;
    }
    var place = currentPlace();
    if (mode === 'visual' && document.caretRangeFromPoint) {
      place.range = document.caretRangeFromPoint(e.clientX, e.clientY);
    }
    insertFiles(place, Array.prototype.slice.call(e.dataTransfer.files));
  }

  // Картинки из вставленного HTML: base64 переносится в хранилище, а blob-адрес,
  // скопированный из другой вкладки iStruct, заменяется своим.
  function normalizeImages() {
    visualEl.querySelectorAll('img').forEach(function (img) {
      var src = img.getAttribute('src');
      var ref = img.getAttribute('data-image-ref');
      if (ref) {
        if (src && src !== Images.urlOf(ref)) {
          img.removeAttribute('src');
          Images.refresh();
        }
        return;
      }
      if (!src || !/^data:image\//i.test(src) || convertedImages.has(img)) {
        return;
      }
      convertedImages.add(img);
      Images.addDataUri(src).then(function (newRef) {
        img.setAttribute('data-image-ref', newRef);
        img.src = Images.urlOf(newRef);
        if (visualEl.contains(img)) {
          scheduleSave();
        }
      }).catch(function (e) {
        console.error('Изображение осталось встроенным в текст', e);
      });
    });
  }

  /* ===================== Конвертеры Markdown <-> HTML =================== */

  // Экранирование HTML-спецсимволов для «сырого» текста.
  function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // Инлайновые Markdown-конструкции внутри одной строки → HTML.
  // Порядок важен: сначала экранируем спецсимволы, затем восстанавливаем
  // разрешённый <u>, затем изображения/ссылки (ЗАЩИЩЁННЫЕ плейсхолдерами, чтобы
  // их href/src не попадал под последующий bold/italic-regex), затем bold/italic,
  // в самом конце восстанавливаем плейсхолдеры на готовый HTML ссылок/картинок.
  //
  // Зачем это нужно (багфикс): без защиты строка вида "[test](http://link_to_site)"
  // после вставки <a href="http://link_to_site"> обрабатывалась целиком как
  // обычная строка последующим regexом курсива /_([^_]+)_/ — он случайно находил
  // "_to_" внутри самого URL (внутри href) и ломал href на <em>-тег. Плейсхолдеры не
  // содержат ни "*", ни "_", поэтому bold/italic regex их гарантированно не затронут.
  function inlineMdToHtml(text) {
    var s = escapeHtml(text);

    // Разрешённый inline-HTML <u>...</u> (в escapeHtml он стал &lt;u&gt;).
    s = s.replace(/&lt;u&gt;/g, '<u>').replace(/&lt;\/u&gt;/g, '</u>');

    var protectedFragments = [];
    function protect(html) {
      var token = '\u0000P' + protectedFragments.length + '\u0000';
      protectedFragments.push(html);
      return token;
    }

    // Изображения ![alt](url) — раньше ссылок, т.к. синтаксис пересекается.
    // Сразу прячем HTML за плейсхолдер — URL внутри src никогда не попадёт под bold/italic.
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, function (m, alt, url) {
      return protect(Images.html(alt, url));
    });
    // Ссылки [text](url) — аналогично защищаем плейсхолдером.
    s = s.replace(/\[([^\]]*)\]\(([^)]+)\)/g, function (m, txt, url) {
      return protect('<a href="' + url + '">' + txt + '</a>');
    });

    // Полужирный **x** или __x__ — безопасно, плейсхолдеры выше не содержат * или _.
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    // Курсив *x* или _x_
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    s = s.replace(/_([^_]+)_/g, '<em>$1</em>');

    // Восстанавливаем защищённые ссылки/картинки последними — их href/src никогда не
    // проходили через bold/italic-regex выше.
    s = s.replace(/\u0000P(\d+)\u0000/g, function (m, idx) {
      return protectedFragments[idx];
    });

    return s;
  }

  // Markdown → HTML (для визуального редактора). Построчно: списки в <ul>/<ol>,
  // прочие непустые строки — в <p>. Пустые строки разделяют блоки.
  // Ссылающийся CSS-класс для блока-цитаты: тот же визуальный стиль (жёлтый
  // акцентный блок), что и в панели справки (см. .help-callout в layout.css/help.js).
  var QUOTE_BLOCK_CLASS = 'help-callout';

  // Markdown → HTML (для визуального редактора). Построчно: списки в <ul>/<ol>,
  // прочие непустые строки — в <p>. Пустые строки разделяют блоки.
  //
  // Блок-цитата (```...```, тройные обратные кавычки) — в тулбаре редактора
  // кнопки для её создания НЕТ, но если такой блок пришёл извне (например, из
  // импортированного JSON от внешнего LLM-агента), рендерим его как акцентный
  // блок. Содержимое внутри ЦИТАТЫ НЕ проходит через inlineMdToHtml (только
  // escapeHtml) — markdown-разметка внутри цитаты намеренно отключена.
  function mdToHtml(md) {
    var lines = String(md).replace(/\r\n/g, '\n').split('\n');
    var html = [];
    var listType = null; // 'ul' | 'ol' | null
    var inCodeFence = false;
    var codeFenceLines = [];

    function closeList() {
      if (listType) {
        html.push('</' + listType + '>');
        listType = null;
      }
    }

    // Рендерит накопленные строки цитаты без инлайн-markdown, экранированными,
    // с <br> вместо переносов строк (это единый <div>, не отдельные <p> на каждую строку).
    function flushCodeFence() {
      var escaped = codeFenceLines.map(function (l) { return escapeHtml(l); }).join('<br>');
      html.push('<div class="' + QUOTE_BLOCK_CLASS + '">' + escaped + '</div>');
      codeFenceLines = [];
    }

    lines.forEach(function (line) {
      // После открывающих ``` может идти название языка (```python, ```js и т.п.) —
      // оно допускается регулярным выражением, но игнорируется (подсветки синтаксиса нет).
      var isFenceMarker = /^\s*```\s*\S*\s*$/.test(line);

      if (isFenceMarker) {
        if (inCodeFence) {
          flushCodeFence();
          inCodeFence = false;
        } else {
          closeList(); // на всякий случай закрываем открытый список перед цитатой
          inCodeFence = true;
        }
        return; // сама строка-маркер ``` не попадает в вывод
      }

      if (inCodeFence) {
        codeFenceLines.push(line); // копим сырые строки, НЕ обрабатывая markdown
        return;
      }

      var headingMatch = /^\s*(#{1,6})\s+(.*)$/.exec(line);
      var ulMatch = /^\s*[-*]\s+(.*)$/.exec(line);
      var olMatch = /^\s*\d+\.\s+(.*)$/.exec(line);

      if (headingMatch) {
        closeList();
        var level = headingMatch[1].length; // количество '#' = уровень h1..h6
        html.push('<h' + level + '>' + inlineMdToHtml(headingMatch[2]) + '</h' + level + '>');
      } else if (ulMatch) {
        if (listType !== 'ul') { closeList(); html.push('<ul>'); listType = 'ul'; }
        html.push('<li>' + inlineMdToHtml(ulMatch[1]) + '</li>');
      } else if (olMatch) {
        if (listType !== 'ol') { closeList(); html.push('<ol>'); listType = 'ol'; }
        html.push('<li>' + inlineMdToHtml(olMatch[1]) + '</li>');
      } else if (line.trim() === '') {
        closeList();
      } else {
        closeList();
        html.push('<p>' + inlineMdToHtml(line) + '</p>');
      }
    });
    closeList();
    if (inCodeFence) {
      // Не закрыт до конца документа — всё равно рендерим накопленное, без ошибки.
      flushCodeFence();
    }

    return html.join('');
  }

  // HTML → Markdown (сериализация визуального редактора). Обходим DOM-дерево
  // рекурсивно, покрывая наш набор тегов.
  function htmlToMd(html) {
    var container = document.createElement('div');
    container.innerHTML = html;

    var blocks = [];

    function inline(node) {
      var out = '';
      node.childNodes.forEach(function (child) {
        out += serializeInline(child);
      });
      return out;
    }

    function serializeInline(node) {
      if (node.nodeType === 3) { // текст
        return node.nodeValue;
      }
      if (node.nodeType !== 1) {
        return '';
      }
      var tag = node.tagName.toLowerCase();
      switch (tag) {
        case 'b':
        case 'strong':
          return '**' + inline(node) + '**';
        case 'i':
        case 'em':
          return '*' + inline(node) + '*';
        case 'u':
          return '<u>' + inline(node) + '</u>';
        case 'a':
          return '[' + inline(node) + '](' + (node.getAttribute('href') || '') + ')';
        case 'img':
          return '![' + (node.getAttribute('alt') || '') + '](' + Images.refOf(node) + ')';
        case 'br':
          return '\n';
        default:
          return inline(node);
      }
    }

    // Обход блоков верхнего уровня.
    function walkBlock(node) {
      if (node.nodeType === 3) {
        var t = node.nodeValue.trim();
        if (t !== '') {
          blocks.push(inlineText(node.nodeValue));
        }
        return;
      }
      if (node.nodeType !== 1) {
        return;
      }
      var tag = node.tagName.toLowerCase();
      if (tag === 'ul' || tag === 'ol') {
        var idx = 0;
        node.childNodes.forEach(function (li) {
          if (li.nodeType === 1 && li.tagName.toLowerCase() === 'li') {
            idx += 1;
            var prefix = (tag === 'ul') ? '- ' : (idx + '. ');
            blocks.push(prefix + inline(li));
          }
        });
      } else if (/^h[1-6]$/.test(tag)) {
        // Заголовок hN → префикс из N решёток. В нашем редакторе
        // генерируется только h1, но поддерживаем любой уровень.
        var hInner = inline(node);
        if (hInner.trim() !== '') {
          blocks.push(new Array(parseInt(tag.slice(1), 10) + 1).join('#') + ' ' + hInner);
        }
      } else if (tag === 'div' && node.classList && node.classList.contains('help-callout')) {
        // Блок-цитата (создана mdToHtml из ```...```) — сериализуем обратно в
        // тройные кавычки. Содержимое берём через textContent (НЕ inline()) — внутри
        // цитаты нет markdown-разметки, только сырой текст + <br> вместо переносов.
        var quoteLines = [];
        node.childNodes.forEach(function (child) {
          if (child.nodeType === 1 && child.tagName.toLowerCase() === 'br') {
            quoteLines.push('\n');
          } else {
            quoteLines.push(child.textContent || '');
          }
        });
        var quoteText = quoteLines.join('').split('\n');
        blocks.push('```\n' + quoteText.join('\n') + '\n```');
      } else if (tag === 'p' || tag === 'div') {
        var inner = inline(node);
        if (inner.trim() !== '' || inner === '') {
          if (inner.trim() !== '') {
            blocks.push(inner);
          }
        }
      } else if (tag === 'br') {
        blocks.push('');
      } else {
        var s = serializeInline(node);
        if (s.trim() !== '') {
          blocks.push(s);
        }
      }
    }

    function inlineText(text) {
      return text.replace(/\s+/g, ' ').trim();
    }

    container.childNodes.forEach(walkBlock);

    return blocks.join('\n');
  }

  /* ===================== Подсветка найденного (search.js) ===================== */

  // Подсветка — CSS Custom Highlight API: Range поверх текста редактора, без
  // вставки разметки, поэтому в сохраняемую заметку она попасть не может.
  var HIGHLIGHT_NAME = 'search-match';

  function isVisible() {
    var sidePanel = document.getElementById('side-panel');
    return !!(viewEl && sidePanel && !sidePanel.hidden && !viewEl.hidden);
  }

  function clearHighlight() {
    if (typeof CSS !== 'undefined' && CSS.highlights) {
      CSS.highlights.delete(HIGHLIGHT_NAME);
    }
  }

  // Обход видимого текста HTML-разметки заметки: onText(textNode) для текста,
  // onSeparator() между блоками и на месте <br>/картинок. Общий для текста поиска
  // (searchText) и подсветки (highlightMatch) — иначе номера вхождений разойдутся.
  function walkVisibleText(rootEl, onText, onSeparator) {
    var prevBlock = null;
    var walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, null);
    var node;
    while ((node = walker.nextNode())) {
      if (node.nodeType === 1) {
        if (node.tagName === 'BR' || node.tagName === 'IMG') {
          onSeparator();
        }
        continue;
      }
      var block = node.parentElement ? node.parentElement.closest('p, li, h1, h2, h3, h4, h5, h6, div') : null;
      if (prevBlock && block !== prevBlock) {
        onSeparator();
      }
      prevBlock = block;
      onText(node);
    }
  }

  // Видимый текст со схлопнутыми пробелами (как normalize в search.js) и картой
  // map[i] — текстовый узел и смещение i-го символа (null для разделителей).
  function collectText(rootEl) {
    var text = '';
    var map = [];
    function push(ch, ref) {
      if (/\s/.test(ch)) {
        if (text === '' || text.charAt(text.length - 1) === ' ') {
          return;
        }
        ch = ' ';
      }
      text += ch;
      map.push(ref);
    }
    walkVisibleText(rootEl, function (node) {
      for (var i = 0; i < node.nodeValue.length; i++) {
        push(node.nodeValue.charAt(i), { node: node, offset: i });
      }
    }, function () {
      push(' ', null);
    });
    if (text.charAt(text.length - 1) === ' ') {
      text = text.slice(0, -1);
      map.pop();
    }
    return { text: text, map: map };
  }

  // Текст заметки для поиска — ровно тот, что покажет визуальный редактор.
  function searchText(md) {
    // <template> инертен: картинки заметки при разборе не загружаются.
    var template = document.createElement('template');
    template.innerHTML = mdToHtml(md);
    // Без посимвольной карты: поиск сам схлопывает пробелы тем же правилом.
    var parts = [];
    walkVisibleText(template.content, function (node) {
      parts.push(node.nodeValue);
    }, function () {
      parts.push(' ');
    });
    return parts.join('');
  }

  // Подсвечивает occurrence-е (с 0) вхождение query в визуальном редакторе и
  // прокручивает к нему. В режиме Markdown-исходника подсветки нет.
  function highlightMatch(query, occurrence) {
    clearHighlight();
    if (mode !== 'visual' || !visualEl || !query || typeof Highlight === 'undefined' || !CSS.highlights) {
      return;
    }
    var collected = collectText(visualEl);
    var haystack = collected.text.toLowerCase();
    // Вхождения без перекрытий — как считает их search.js.
    var index = -query.length;
    for (var n = 0; n <= occurrence; n++) {
      index = haystack.indexOf(query, index + query.length);
      if (index === -1) {
        return;
      }
    }
    var start = null;
    var end = null;
    for (var i = index; i < index + query.length; i++) {
      if (collected.map[i]) {
        start = start || collected.map[i];
        end = collected.map[i];
      }
    }
    if (!start) {
      return;
    }
    var range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset + 1);
    CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(range));

    var rangeRect = range.getBoundingClientRect();
    var viewRect = visualEl.getBoundingClientRect();
    if (rangeRect.top < viewRect.top || rangeRect.bottom > viewRect.bottom) {
      visualEl.scrollTop += rangeRect.top - viewRect.top - viewRect.height / 2;
    }
  }

  /* ============================ Вспомогательное ========================= */

  // Если в contenteditable остался «мусорный» <br>/пустой узел — очищаем,
  // чтобы CSS :empty корректно показал плейсхолдер.
  function normalizeVisualIfEmpty() {
    if (visualEl && visualEl.textContent.trim() === '' && !visualEl.querySelector('img')) {
      visualEl.innerHTML = '';
    }
  }

  return {
    init: init,
    showNode: showNode,
    saveCurrent: saveCurrent,
    setOnCloseRequest: setOnCloseRequest,
    isVisible: isVisible,
    searchText: searchText,
    highlightMatch: highlightMatch,
    clearHighlight: clearHighlight
  };
})();
