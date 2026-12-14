/*
 * search.js — полнотекстовый поиск по схеме: названия узлов, комментарии,
 * заметки и тесты (без правильных ответов: correct/expectedAnswer не ищутся).
 *
 * Интерфейс живёт в #search-box строки вкладок (создаёт ribbonRenderer.js):
 * кнопка-лупа раскрывается в поисковую строку, под ней — список результатов.
 *
 * Результат — либо узел (совпадение в названии или комментарии), либо
 * отдельное вхождение в заметке/тесте узла; вхождения показываются под
 * строкой-заголовком с названием узла.
 *
 * Поиск не блокирует ввод: проход по модели идёт порциями по TIME_SLICE_MS
 * через setTimeout, каждый новый ввод начинает новое «поколение», и порции
 * старого прохода просто прекращаются. Проход останавливается, найдя
 * PAGE_SIZE + 1 результат: лишний результат только говорит, что есть
 * продолжение («Ещё результаты»), и показывается первым в следующей порции.
 */
var Search = (function () {
  'use strict';

  var PAGE_SIZE = 10;
  var SNIPPET_MAX = 60;
  var CONTEXT_WORDS = 2;
  var TIME_SLICE_MS = 8;
  var ELLIPSIS = '…';

  var boxEl = null;
  var barEl = null;
  var inputEl = null;
  var resultsEl = null;
  var countEl = null;
  var listEl = null;
  var moreEl = null;

  var isOpen = false;
  var query = '';
  var generation = 0;
  var cursor = null;     // позиция прохода по модели, см. createCursor
  var pendingHit = null; // найденный сверх страницы результат
  var shownCount = 0;
  var searching = false;
  var rows = [];         // выбираемые строки: { el, hit }
  var activeIndex = -1;
  var lastRowNodeId = null;

  function init() {
    boxEl = document.getElementById('search-box');
    if (!boxEl) {
      return;
    }
    barEl = boxEl.querySelector('.search-box__bar');

    inputEl = document.createElement('input');
    inputEl.type = 'text';
    inputEl.className = 'search-box__input';
    inputEl.placeholder = 'Поиск по схеме';
    inputEl.spellcheck = false;
    inputEl.tabIndex = -1;
    barEl.appendChild(inputEl);

    barEl.appendChild(createIconButton('search-box__clear', 'assets/icons/small/clear-text.svg', 'Стереть текст', clearQuery));
    barEl.appendChild(createIconButton('search-box__close', 'assets/icons/small/close.svg', 'Закрыть панель поиска (Esc)', close));

    resultsEl = document.createElement('div');
    resultsEl.className = 'search-results';
    resultsEl.hidden = true;
    countEl = document.createElement('div');
    countEl.className = 'search-results__count';
    listEl = document.createElement('div');
    listEl.className = 'search-results__list';
    moreEl = document.createElement('button');
    moreEl.type = 'button';
    moreEl.className = 'search-results__more';
    moreEl.textContent = 'Ещё результаты';
    moreEl.hidden = true;
    moreEl.addEventListener('click', showMore);
    resultsEl.appendChild(countEl);
    resultsEl.appendChild(listEl);
    resultsEl.appendChild(moreEl);
    boxEl.appendChild(resultsEl);

    // Фокус должен оставаться в поле: иначе перестанут работать стрелки и Esc.
    resultsEl.addEventListener('mousedown', function (e) {
      e.preventDefault();
    });

    inputEl.addEventListener('input', function () {
      startSearch();
    });
    inputEl.addEventListener('keydown', onInputKeydown);
    // Esc закрывает поиск и когда фокус ушёл из поля (клик по схеме). Не в других
    // редакторах: там Esc завершает редактирование текста узла/комментария.
    document.addEventListener('keydown', function (e) {
      var active = document.activeElement;
      if (!isOpen || e.key !== 'Escape' || active === inputEl) {
        return;
      }
      if (active && (active.isContentEditable || active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) {
        return;
      }
      close();
    });
  }

  function createIconButton(className, icon, title, onClick) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-box__icon-btn ' + className;
    btn.title = title;
    btn.tabIndex = -1;
    btn.innerHTML = '<img src="' + icon + '" alt="">';
    btn.addEventListener('mousedown', function (e) {
      e.preventDefault();
    });
    btn.addEventListener('click', onClick);
    return btn;
  }

  /* ============================ Открытие/закрытие ============================ */

  function open() {
    if (!boxEl || isOpen) {
      return;
    }
    isOpen = true;
    boxEl.classList.add('search-box--open');
    inputEl.tabIndex = 0;
    inputEl.focus();
  }

  function close() {
    if (!boxEl || !isOpen) {
      return;
    }
    isOpen = false;
    boxEl.classList.remove('search-box--open');
    inputEl.value = '';
    inputEl.tabIndex = -1;
    inputEl.blur();
    resetResults();
    resultsEl.hidden = true;
    Notes.clearHighlight();
  }

  function toggle() {
    if (isOpen) {
      close();
    } else {
      open();
    }
  }

  function clearQuery() {
    inputEl.value = '';
    startSearch();
    inputEl.focus();
  }

  // Схема изменилась (undo/redo, правка, смена схемы) — показанные
  // результаты могли устареть, ищем заново. Откладываем: Undo.push
  // вызывается ДО самой правки модели.
  var refreshTimer = null;
  function refresh() {
    if (!isOpen || !query || refreshTimer) {
      return;
    }
    refreshTimer = setTimeout(function () {
      refreshTimer = null;
      if (isOpen && query) {
        startSearch();
      }
    }, 0);
  }

  /* ================================ Поиск =================================== */

  function normalize(text) {
    return String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  }

  // Тексты узла в порядке выдачи. Название и комментарий дают результат-узел,
  // заметка и тест — результаты-вхождения (resource).
  function getFields(node) {
    var fields = [];
    var data = node.data || {};
    fields.push({ resource: null, text: normalize(node.text) });
    if (data.comment) {
      fields.push({ resource: null, text: normalize(data.comment) });
    }
    if (data.note) {
      fields.push({ resource: 'note', text: getNoteText(String(data.note)) });
    }
    var test = data.test;
    if (test) {
      var parts = [test.title, test.description];
      (test.questions || []).forEach(function (q) {
        parts.push(q && q.text);
        (q && q.options || []).forEach(function (o) {
          parts.push(o && o.text);
        });
      });
      parts.forEach(function (part) {
        if (part) {
          fields.push({ resource: 'test', text: normalize(Markdown.toPlainText(part)) });
        }
      });
    }
    return fields;
  }

  // Текст заметки берётся из того же HTML, что показывает редактор заметок: по
  // нему же Notes.highlightMatch ищет N-е вхождение. Построение DOM не даром,
  // поэтому результат кэшируется по самой Markdown-строке.
  var NOTE_CACHE_MAX = 5000;
  var noteTextCache = new Map();
  function getNoteText(md) {
    var text = noteTextCache.get(md);
    if (text === undefined) {
      if (noteTextCache.size >= NOTE_CACHE_MAX) {
        noteTextCache.clear();
      }
      text = normalize(Notes.searchText(md));
      noteTextCache.set(md, text);
    }
    return text;
  }

  // Узлы в порядке обхода дерева в глубину от корня.
  function buildOrder() {
    var state = Model.getState();
    var children = {};
    Object.keys(state.nodes).forEach(function (id) {
      var parentId = state.nodes[id].parentId;
      if (parentId != null) {
        (children[parentId] = children[parentId] || []).push(id);
      }
    });
    var order = [];
    var stack = state.rootId != null ? [state.rootId] : [];
    while (stack.length) {
      var id = stack.pop();
      order.push(id);
      var kids = children[id];
      for (var i = kids ? kids.length - 1 : -1; i >= 0; i--) {
        stack.push(kids[i]);
      }
    }
    return order;
  }

  function createCursor() {
    return {
      order: buildOrder(),
      nodeIndex: -1,
      node: null,
      fields: null,
      fieldIndex: 0,
      pos: 0,
      nodeMatched: false,
      noteOccurrence: 0
    };
  }

  function advanceNode(c) {
    c.nodeIndex += 1;
    c.node = null;
    while (c.nodeIndex < c.order.length) {
      var node = Model.getNode(c.order[c.nodeIndex]);
      if (node) {
        c.node = node;
        c.fields = getFields(node);
        c.fieldIndex = 0;
        c.pos = 0;
        c.nodeMatched = false;
        c.noteOccurrence = 0;
        return true;
      }
      c.nodeIndex += 1;
    }
    return false;
  }

  // Следующий результат от позиции курсора или null, если модель пройдена.
  // Вернёт PAUSE, если время порции истекло: без совпадений один вызов иначе
  // проходил бы всю модель за раз и блокировал ввод.
  var PAUSE = {};
  function nextHit(c, q, deadline) {
    while (true) {
      if (!c.node) {
        if (Date.now() >= deadline) {
          return PAUSE;
        }
        if (!advanceNode(c)) {
          return null;
        }
      }
      if (c.fieldIndex >= c.fields.length) {
        c.node = null;
        continue;
      }
      var field = c.fields[c.fieldIndex];
      // Совпадение в названии и в комментарии — один и тот же результат-узел.
      if (!field.resource && c.nodeMatched) {
        c.fieldIndex += 1;
        c.pos = 0;
        continue;
      }
      var index = field.text.toLowerCase().indexOf(q, c.pos);
      if (index === -1) {
        c.fieldIndex += 1;
        c.pos = 0;
        continue;
      }
      c.pos = index + q.length;
      var hit = {
        nodeId: c.node.id,
        resource: field.resource,
        snippet: makeSnippet(field.text, index, q.length)
      };
      if (!field.resource) {
        c.nodeMatched = true;
      } else if (field.resource === 'note') {
        hit.occurrence = c.noteOccurrence;
        c.noteOccurrence += 1;
      }
      return hit;
    }
  }

  // Найденный текст с обрамлением: до CONTEXT_WORDS слов с каждой стороны,
  // всего не длиннее SNIPPET_MAX символов (вместе с многоточиями).
  function makeSnippet(text, start, length) {
    var match = text.slice(start, start + length);
    // Рядом с совпадением нет места даже для двух многоточий — показываем только его.
    // Без этого посимвольная обрезка ниже не смогла бы уложиться в SNIPPET_MAX.
    if (match.length > SNIPPET_MAX - 2) {
      return {
        before: '',
        match: match.length > SNIPPET_MAX ? match.slice(0, SNIPPET_MAX - 1) + ELLIPSIS : match,
        after: ''
      };
    }
    var left = text.slice(0, start);
    var right = text.slice(start + length);
    // Слово, разрезанное совпадением, остаётся целиком и в счёт слов не идёт.
    var before = left.match(new RegExp('(?:\\S+\\s+){0,' + CONTEXT_WORDS + '}\\S*$'))[0];
    var after = right.match(new RegExp('^\\S*(?:\\s+\\S+){0,' + CONTEXT_WORDS + '}'))[0];

    function total() {
      return (before.length < left.length ? 1 : 0) + before.length + match.length +
        after.length + (after.length < right.length ? 1 : 0);
    }

    // Лишние слова отбрасываем с более длинной стороны.
    while (total() > SNIPPET_MAX && (/\s/.test(before) || /\s/.test(after))) {
      if (/\s/.test(before) && (before.length >= after.length || !/\s/.test(after))) {
        before = before.replace(/^\S*\s+/, '');
      } else {
        after = after.replace(/\s+\S*$/, '');
      }
    }
    // Остались только куски разрезанных слов — обрезаем их посимвольно.
    while (total() > SNIPPET_MAX) {
      if (before.length >= after.length) {
        before = before.slice(1);
      } else {
        after = after.slice(0, -1);
      }
    }
    return {
      before: (before.length < left.length ? ELLIPSIS : '') + before,
      match: match,
      after: after + (after.length < right.length ? ELLIPSIS : '')
    };
  }

  function startSearch() {
    resetResults();
    // Подсветка относилась к выбранному результату прежнего запроса.
    Notes.clearHighlight();
    query = normalize(inputEl.value).toLowerCase();
    if (!query) {
      resultsEl.hidden = true;
      return;
    }
    resultsEl.hidden = false;
    cursor = createCursor();
    runPage(generation);
  }

  function showMore() {
    if (searching || !pendingHit) {
      return;
    }
    var hit = pendingHit;
    pendingHit = null;
    moreEl.hidden = true;
    renderHit(hit);
    runPage(generation);
  }

  // Ищет до заполнения текущей страницы; лишний найденный результат
  // откладывается в pendingHit.
  function runPage(gen) {
    var pageEnd = Math.ceil((shownCount + 1) / PAGE_SIZE) * PAGE_SIZE;
    searching = true;
    updateCount();

    function step() {
      if (gen !== generation) {
        return;
      }
      var deadline = Date.now() + TIME_SLICE_MS;
      while (Date.now() < deadline) {
        var hit = nextHit(cursor, query, deadline);
        if (hit === PAUSE) {
          break;
        }
        if (!hit) {
          finish();
          return;
        }
        if (shownCount >= pageEnd) {
          pendingHit = hit;
          finish();
          return;
        }
        renderHit(hit);
      }
      updateCount();
      setTimeout(step, 0);
    }

    function finish() {
      searching = false;
      moreEl.hidden = !pendingHit;
      updateCount();
    }

    step();
  }

  /* ============================ Список результатов ============================ */

  // Новое поколение останавливает уже запланированные порции прежнего прохода.
  function resetResults() {
    generation += 1;
    cursor = null;
    pendingHit = null;
    shownCount = 0;
    searching = false;
    rows = [];
    activeIndex = -1;
    lastRowNodeId = null;
    listEl.innerHTML = '';
    moreEl.hidden = true;
    countEl.textContent = '';
  }

  function updateCount() {
    if (shownCount === 0) {
      countEl.textContent = searching ? 'Поиск…' : 'Результатов нет';
      return;
    }
    countEl.textContent = 'Найдено: ' + shownCount + (pendingHit ? '+' : '');
  }

  function appendTypeIcon(rowEl, node) {
    var typeDef = NodeTypeRegistry.get(node.type);
    if (!typeDef || !typeDef.icon) {
      var placeholder = document.createElement('span');
      placeholder.className = 'search-results__icon';
      rowEl.appendChild(placeholder);
      return;
    }
    if (typeDef.iconDark) {
      rowEl.appendChild(createIcon(typeDef.icon, 'search-results__icon--light'));
      rowEl.appendChild(createIcon(typeDef.iconDark, 'search-results__icon--dark'));
    } else {
      rowEl.appendChild(createIcon(typeDef.icon, 'search-results__icon--neutral'));
    }
  }

  function createIcon(src, modifier) {
    var img = document.createElement('img');
    img.className = 'search-results__icon' + (modifier ? ' ' + modifier : '');
    img.src = src;
    img.alt = '';
    return img;
  }

  function createRow(className) {
    var rowEl = document.createElement('div');
    rowEl.className = 'search-results__row ' + className;
    return rowEl;
  }

  function createText(snippet) {
    var textEl = document.createElement('span');
    textEl.className = 'search-results__text';
    textEl.appendChild(document.createTextNode(snippet.before));
    var matchEl = document.createElement('b');
    matchEl.className = 'search-results__match';
    matchEl.textContent = snippet.match;
    textEl.appendChild(matchEl);
    textEl.appendChild(document.createTextNode(snippet.after));
    return textEl;
  }

  function renderHit(hit) {
    var node = Model.getNode(hit.nodeId);
    if (!node) {
      return;
    }
    var rowEl;
    if (hit.resource) {
      // Заголовок с названием узла не нужен, если строки этого узла уже идут прямо над вхождением.
      if (lastRowNodeId !== hit.nodeId) {
        var headerEl = createRow('search-results__row--header');
        appendTypeIcon(headerEl, node);
        var titleEl = document.createElement('span');
        titleEl.className = 'search-results__text';
        titleEl.textContent = normalize(node.text);
        headerEl.appendChild(titleEl);
        listEl.appendChild(headerEl);
      }
      rowEl = createRow('search-results__row--entry');
      rowEl.appendChild(createIcon('assets/icons/small/content.svg', ''));
    } else {
      rowEl = createRow('search-results__row--node');
      appendTypeIcon(rowEl, node);
    }
    rowEl.appendChild(createText(hit.snippet));
    var index = rows.length;
    rowEl.addEventListener('click', function () {
      setActive(index);
    });
    rows.push({ el: rowEl, hit: hit });
    listEl.appendChild(rowEl);
    lastRowNodeId = hit.nodeId;
    shownCount += 1;
  }

  /* ======================== Клавиатура и выбор результата ======================== */

  function onInputKeydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) {
        return;
      }
      var next = e.key === 'ArrowDown' ? activeIndex + 1 : activeIndex - 1;
      setActive(Math.max(0, Math.min(rows.length - 1, next)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      confirmActive();
    }
  }

  // Enter подтверждает выбранный результат и закрывает поиск: узел —
  // центрируем схему на нём, ресурс — открываем боковую панель.
  function confirmActive() {
    var row = activeIndex >= 0 && rows[activeIndex];
    if (!row || !Model.getNode(row.hit.nodeId)) {
      return;
    }
    var hit = row.hit;
    var q = query;
    close();
    if (Model.getVisibleAncestor(hit.nodeId) !== hit.nodeId) {
      Undo.push();
      Model.expandPath(hit.nodeId);
      Storage.save();
      Render.renderAll();
    }
    if (hit.resource) {
      // Выделяет узел и открывает панель; вью (заметка/тест) выбирает app.js.
      Render.openNotePanel(hit.nodeId);
      // Подсветку ставим ПОСЛЕ close() (он её сбрасывает): найденное место
      // должно остаться видимым в только что открытой панели.
      if (hit.resource === 'note' && Notes.isVisible()) {
        Notes.highlightMatch(q, hit.occurrence);
      }
    } else {
      Render.selectNode(hit.nodeId);
      Render.centerOnNode(hit.nodeId);
    }
  }

  function setActive(index) {
    if (activeIndex >= 0 && rows[activeIndex]) {
      rows[activeIndex].el.classList.remove('search-results__row--active');
    }
    activeIndex = index;
    var row = rows[index];
    row.el.classList.add('search-results__row--active');
    row.el.scrollIntoView({ block: 'nearest' });
    activate(row.hit);
  }

  function activate(hit) {
    if (!Model.getNode(hit.nodeId)) {
      return;
    }
    // selectNode синхронно переключает панель заметок на этот узел.
    var visibleId = Model.getVisibleAncestor(hit.nodeId);
    Render.selectNode(visibleId);
    if (visibleId === hit.nodeId && hit.resource === 'note' && Notes.isVisible()) {
      Notes.highlightMatch(query, hit.occurrence);
    } else {
      Notes.clearHighlight();
    }
  }

  return {
    init: init,
    open: open,
    close: close,
    toggle: toggle,
    refresh: refresh
  };
})();
