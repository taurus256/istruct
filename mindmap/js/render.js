/*
 * render.js — отрисовка модели в радиальный (4-направленный) layout и
 * обработка взаимодействий: выделение, редактирование текста, кнопки узлов,
 * drag&drop.
 *
 * Общая структура DOM внутри #mindmap-root (см. также layout.css):
 *   .mm-row.mm-row-middle — единственная строка верхнего уровня:
 *     [.mm-zone-left] [.mm-center-column] [.mm-zone-right]
 *   .mm-center-column — НЕ растягивается (flex: 0 0 auto), поэтому её
 *     высота равна сумме реального контента; внутри неё по вертикали:
 *       .mm-row-up   — поддеревья direction='up'   (смежные с root сверху)
 *       root box
 *       .mm-row-down — поддеревья direction='down' (смежные с root снизу)
 *   svg.mm-connectors — абсолютный оверлей с линиями-коннекторами
 *
 * Каждое поддерево (ветвь) рендерится рекурсивно функцией renderBranch():
 * узел + контейнер его детей — соседи по flex, направление раскладки
 * зависит от направления ветви (см. buildWrapClass/childrenClass).
 */

var Render = (function () {
  var DIRECTIONS = ['up', 'down', 'left', 'right'];


  var container = null;
  var selectedId = null;
  // Текущий масштаб схемы (зум колесом при зажатом Ctrl, см. zoom.js).
  // Применяется CSS-свойством zoom к .mm-row-middle (обёртке всего дерева),
  // что меняет и визуальный, и layout-размер — поэтому scrollWidth/scrollHeight
  // контейнера растут и прокрутка к увеличенным краям работает без обёрток.
  var currentZoom = 1;
  // Ссылка на текущую .mm-row-middle (пересоздаётся в renderAll) — чтобы
  // переприменять зум после перестроения дерева и не терять масштаб.
  var rowMiddleEl = null;
  // Реестр DOM-элементов узлов (.node) по id — используется для пересчёта
  // координат SVG-коннекторов после каждого рендера/ресайза.
  var nodeEls = {};
  // Реестр видимых боксов (.node__body) по id узла — именно по геометрии
  // бокса (а не внешнего .node, который включает комментарий под ним)
  // рисуются SVG-коннекторы.
  var nodeBodyEls = {};
  // Реестр DOM-элементов комментариев (.node__comment) по id узла —
  // чтобы можно было запустить редактирование комментария по кнопке.
  var commentEls = {};
  // id узла, комментарий которого нужно начать редактировать сразу после
  // ближайшего renderAll() (например, после нажатия «добавить комментарий»,
  // когда пустой комментарий ещё не был в DOM).
  var pendingCommentEditId = null;
  var connectorsRaf = null;
  var canvasEl = null;
  var canvasLayoutEl = null;
  var panGeometry = null;
  var layoutObserver = null;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  // Координаты без запаса: прежняя система прокрутки, используемая в pan и зуме.
  function getScrollPosition() {
    return panGeometry ? {
      x: container.scrollLeft + panGeometry.minX,
      y: container.scrollTop + panGeometry.minY
    } : { x: 0, y: 0 };
  }

  // Flex-центрирование меняет начало схемы при изменении масштаба.
  function getZoomOrigin() {
    var root = Model.getRoot();
    var body = root && nodeBodyEls[root.id];
    if (!body) {
      return { x: 0, y: 0 };
    }
    var rect = body.getBoundingClientRect();
    var origin = canvasLayoutEl.getBoundingClientRect();
    return { x: rect.left + rect.width / 2 - origin.left,
      y: rect.top + rect.height / 2 - origin.top };
  }

  function setScrollPosition(x, y) {
    var g = panGeometry;
    if (!g) {
      return;
    }
    x = clamp(x, g.minX, g.maxX);
    y = clamp(y, g.minY, g.maxY);
    var nearest = null;
    var distance = Infinity;
    // В углу габаритов может не быть узлов. Найти ближайшую позицию, в
    // которой в кадре есть хотя бы небольшой фрагмент реального узла.
    for (var i = 0; i < g.regions.length; i++) {
      var r = g.regions[i];
      var nx = clamp(x, r.left, r.right);
      var ny = clamp(y, r.top, r.bottom);
      var d = (nx - x) * (nx - x) + (ny - y) * (ny - y);
      if (d < distance) {
        nearest = { x: nx, y: ny };
        distance = d;
        if (d === 0) {
          break;
        }
      }
    }
    container.scrollLeft = (nearest ? nearest.x : x) - g.minX;
    container.scrollTop = (nearest ? nearest.y : y) - g.minY;
  }

  function centerScheme() {
    if (panGeometry) {
      setScrollPosition(panGeometry.centerX, panGeometry.centerY);
    }
  }

  // Центрирует видимую область на узле (Enter на результате поиска).
  // Координаты — как у centerScheme: центр узла в системе canvasLayoutEl
  // минус половина окна; setScrollPosition сам ограничит прокрутку габаритами.
  function centerOnNode(id) {
    var box = nodeBodyEls[id];
    if (!box || !panGeometry) {
      return;
    }
    var rect = box.getBoundingClientRect();
    var origin = canvasLayoutEl.getBoundingClientRect();
    setScrollPosition(
      rect.left + rect.width / 2 - origin.left - container.clientWidth / 2,
      rect.top + rect.height / 2 - origin.top - container.clientHeight / 2
    );
  }

  function updatePanGeometry(position) {
    if (!canvasLayoutEl || !container.clientWidth || !container.clientHeight) {
      return;
    }
    position = position || getScrollPosition();
    var width = container.clientWidth;
    var height = container.clientHeight;
    canvasLayoutEl.style.width = width + 'px';
    canvasLayoutEl.style.height = height + 'px';
    var origin = canvasLayoutEl.getBoundingClientRect();
    var left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    var boxes = Object.keys(nodeBodyEls).map(function (id) {
      var r = nodeBodyEls[id].getBoundingClientRect();
      var box = { left: r.left - origin.left, top: r.top - origin.top,
        right: r.right - origin.left, bottom: r.bottom - origin.top };
      left = Math.min(left, box.left);
      top = Math.min(top, box.top);
      right = Math.max(right, box.right);
      bottom = Math.max(bottom, box.bottom);
      return box;
    });
    // Крайние позиции окна оставляют 20% схемы по оси, если столько влезает.
    var visibleX = Math.min(width, (right - left) * 0.2);
    var visibleY = Math.min(height, (bottom - top) * 0.2);
    var minX = Math.ceil(left - width + visibleX);
    var minY = Math.ceil(top - height + visibleY);
    var maxX = Math.max(minX, Math.floor(right - visibleX));
    var maxY = Math.max(minY, Math.floor(bottom - visibleY));
    var regions = boxes.map(function (box) {
      return {
        left: Math.max(minX, Math.ceil(box.left - width + 1)),
        top: Math.max(minY, Math.ceil(box.top - height + 1)),
        right: Math.min(maxX, Math.floor(box.right - 1)),
        bottom: Math.min(maxY, Math.floor(box.bottom - 1))
      };
    }).filter(function (r) {
      return r.left <= r.right && r.top <= r.bottom;
    });
    panGeometry = {
      minX: minX, minY: minY, maxX: maxX, maxY: maxY, regions: regions,
      centerX: (left + right - width) / 2,
      centerY: (top + bottom - height) / 2
    };
    canvasEl.style.width = (width + maxX - minX) + 'px';
    canvasEl.style.height = (height + maxY - minY) + 'px';
    canvasLayoutEl.style.left = -minX + 'px';
    canvasLayoutEl.style.top = -minY + 'px';
    setScrollPosition(position.x, position.y);
  }

  function onViewportResize() {
    updatePanGeometry();
    scheduleConnectorsUpdate();
  }

  function init(rootContainer) {
    container = rootContainer;
    container.classList.add('mindmap-root');

    // Пересчитываем коннекторы при изменении размеров контейнера
    // (например, при разворачивании/сворачивании ветвей или ресайзе окна).
    if (typeof ResizeObserver !== 'undefined') {
      layoutObserver = new ResizeObserver(onViewportResize);
      layoutObserver.observe(container);
    }
    window.addEventListener('resize', onViewportResize);

    // Нативный скролл соблюдает границы по осям, но не знает о пустых углах.
    container.addEventListener('scroll', function () {
      var position = getScrollPosition();
      setScrollPosition(position.x, position.y);
    });

    // Ручное позиционирование: drop на свободном месте контейнера (не на
    // другом узле — тот сценарий уже обрабатывается attachHandlers()/onDrop
    // в renderNodeBox() и означает смену родителя) сдвигает перетаскиваемый
    // узел (и всю его ветвь — см. transform в renderBranch()) на дельту
    // перемещения мыши между dragstart и drop.
    // Активен между первым onRepositionDrag данного drag-жеста и onRepositionCancel/Drop —
    // гарантирует ровно один startConnectorsFollow()/stopConnectorsFollow() на весь жест,
    // а не на каждый из множества onRepositionDrag-вызовов за один drag.
    var liveRepositionActive = false;

    DragDrop.attachContainerHandlers(container, {
      // Live-превью перемещения: вызывается на каждый кадр во время перетаскивания
      // (dragdrop.js сам троттлит через requestAnimationFrame), ДО любой мутации модели —
      // ветвь визуально следует за курсором до отпускания кнопки мыши. Пока ветвь движется
      // таким образом — связи-линии к ней тоже должны пересчитываться каждый кадр — см.
      // startConnectorsFollow() (непрерывный rAF-цикл, в отличие от одноразового scheduleConnectorsUpdate).
      onRepositionDrag: function (draggedId, dx, dy) {
        if (Model.isLocked()) {
          return;
        }
        if (!liveRepositionActive) {
          liveRepositionActive = true;
          startConnectorsFollow();
        }
        applyLiveRepositionTransform(draggedId, dx, dy);
      },
      // Drag завершён без drop (Escape, отпущено за пределами окна) — сбрасываем
      // live-превью к тому, что бы отрисовал обычный renderBranch() (мутации не было),
      // и останавливаем непрерывный пересчёт связей (если он был запущен — live даже один раз).
      onRepositionCancel: function (draggedId) {
        applyLiveRepositionTransform(draggedId, 0, 0);
        if (liveRepositionActive) {
          liveRepositionActive = false;
          stopConnectorsFollow();
        }
      },
      onRepositionDrop: function (draggedId, dx, dy) {
        if (liveRepositionActive) {
          liveRepositionActive = false;
          stopConnectorsFollow();
        }
        if (Model.isLocked()) {
          // Схема «только для чтения»: ручное позиционирование запрещено,
          // live-превью просто сбрасываем к авто-позиции.
          applyLiveRepositionTransform(draggedId, 0, 0);
          return;
        }
        if (dx === 0 && dy === 0) {
          // Отпустили практически на месте — ничего не меняем, но live-превью сбросим
          // (она всё равно уже нулевая при dx=dy=0, но на всякий случай).
          applyLiveRepositionTransform(draggedId, 0, 0);
          return;
        }
        Undo.push();
        var moved = Model.addOffset(draggedId, dx, dy);
        if (moved) {
          Storage.save();
          // FLIP-анимация перемещения отключена: при быстром drag&drop и отпускании
          // последний кадр live-превью (applyLiveRepositionTransform, троттлится через rAF
          // в dragdrop.js) мог не успеть примениться до drop — тогда animateBranchMove стартовал
          // анимацию от устаревшей визуальной позиции (старый кадр live-превью), что выглядело
          // как «откат назад» перед переходом на финальную позицию. Убран по решению
          // пользователя — обычный renderAll() без промежуточной анимации.
          renderAll();
        }
      }
    });
  }

  // Live-превью ручного позиционирования во время drag (ДО drop, без мутации модели): накладывает
  // временный (dx, dy) над уже существующим базовым data.offset ветви (тот же приём,
  // что и в animateBranchMove), БЕЗ transition и БЕЗ мутации модели — чисто визуальный
  // эффект «ветвь едет за курсором». dx/dy — экранные (незазумленные) пиксели смещения
  // курсора, как и в onRepositionDrop/Model.addOffset.
  function applyLiveRepositionTransform(nodeId, dx, dy) {
    var el = nodeEls[nodeId];
    var wrap = el && el.closest('.mm-node-wrap');
    if (!wrap) {
      return;
    }
    var node = Model.getNode(nodeId);
    var baseOffset = (node && node.data && node.data.offset) || null;
    var baseDx = baseOffset ? baseOffset.dx : 0;
    var baseDy = baseOffset ? baseOffset.dy : 0;

    // dx/dy — разница экранных координат курсора (e.clientX/Y), а CSS transform на элементе
    // внутри zoom-контекста (.mm-row-middle) задаётся в НЕЗАЗУМЛЕННЫХ единицах — делим
    // на текущий zoom, как и в animateBranchMove/zoom.js:applyZoomAt.
    var zoom = currentZoom || 1;
    wrap.style.transition = 'none';
    wrap.style.transform = 'translate(' + (baseDx + dx / zoom) + 'px, ' + (baseDy + dy / zoom) + 'px)';
  }

  function getSelectedId() {
    return selectedId;
  }

  // Лёгкое переключение выделения: НЕ пересобирает DOM (renderAll()), а просто
  // переключает класс node--selected у существующих элементов из реестра
  // nodeEls. Это критично для двойного клика по тексту узла — если бы каждый
  // одиночный click (в т.ч. первый клик двойного клика) вызывал полный
  // renderAll(), то textEl пересоздавался бы синхронно ДО того, как браузер
  // диспатчит dblclick, и dblclick прилетал бы в уже отсоединённый от
  // документа узел (см. историю багов). Структурные изменения модели
  // (добавление узла, импорт JSON) должны вызывать renderAll() явно сами,
  // а не полагаться на побочный эффект этой функции.
  function selectNode(id) {
    if (selectedId === id) {
      return;
    }
    var prevId = selectedId;
    selectedId = id;

    if (prevId != null && nodeEls[prevId]) {
      nodeEls[prevId].classList.remove('node--selected');
    }
    if (id != null && nodeEls[id]) {
      nodeEls[id].classList.add('node--selected');
      // Выделенный узел показывает попап-панель действий НАД собой (см.
      // .node__panel--edit в layout.css) — если узел стоит у самого верхнего
      // края видимой области #mindmap-root (чаще всего это root: в отличие
      // от остальных узлов у него нет соседей сверху, дающих естественный
      // запас), панель уходит выше границы контейнера и обрезается его
      // overflow — кнопки в ней становятся недоступны. Подскролливаем, чтобы
      // панель гарантированно попадала в видимую область.
      scrollNodeIntoViewIfNeeded(id);
    }
    notifySelectionChanged();
  }

  // Необязательный колбэк смены выделения (регистрируется из app.js).
  // Развязывает render.js от notes.js: render.js не знает о Notes, а
  // просто уведомляет подписчика, если он есть.
  var onSelectionChange = null;
  function setOnSelectionChange(fn) {
    onSelectionChange = (typeof fn === 'function') ? fn : null;
  }
  function notifySelectionChanged() {
    if (onSelectionChange) {
      onSelectionChange(selectedId);
    }
  }

  // Публичный форс-вызов уведомления о текущем выделении БЕЗ его изменения —
  // нужен undo.js:restore() после renderAll(): если узел, выделенный до
  // undo/redo, пережил восстановление состояния, `selectedId` не меняется
  // (renderNodeBox сама проставила класс node--selected при перестроении дерева),
  // поэтому обычный selectNode(selectedId) был бы no-op и не дал бы панели
  // заметок/теста шанс перезагрузить восстановленное содержимое узла.
  function refreshSelection() {
    notifySelectionChanged();
  }

  // Необязательный колбэк «открыть боковую панель и показать там узел»
  // (регистрируется из app.js) — дёргается кнопкой открытия заметки/теста
  // во всплывающей панели узла. render.js не знает о координаторе #side-panel
  // в app.js — просто уведомляет подписчика, если он есть.
  var onOpenPanelRequest = null;
  function setOnOpenPanelRequest(fn) {
    onOpenPanelRequest = (typeof fn === 'function') ? fn : null;
  }

  // Пространственная навигация выделения стрелками клавиатуры.
  // direction ∈ {'up','down','left','right'} — выбирает ближайший узел,
  // физически расположенный в этом направлении на экране, а НЕ по структуре дерева.
  // Это соответствует радиальному layout: стрелка ведёт туда, куда смотрит
  // пользователь, независимо от того, кто кому родитель.
  function moveSelection(direction) {
    var rootId = Model.getState().rootId;

    // Нет выделения (или выделенный узел исчез из DOM) — выделяем корень.
    if (selectedId == null || !nodeEls[selectedId]) {
      if (rootId != null && nodeEls[rootId]) {
        selectNode(rootId);
        scrollNodeIntoViewIfNeeded(rootId);
      }
      return;
    }

    var curBox = nodeBodyEls[selectedId];
    if (!curBox) {
      return;
    }
    var curRect = curBox.getBoundingClientRect();
    var verticalMove = direction === 'up' || direction === 'down';
    function navigationX(id, rect) {
      if (verticalMove) {
        // Боковые ветви выровнены по краю, обращённому к корню.
        var branchDirection = Model.getDirection(id);
        if (branchDirection === 'right') { return rect.left; }
        if (branchDirection === 'left') { return rect.right; }
      }
      return (rect.left + rect.right) / 2;
    }
    var curX = navigationX(selectedId, curRect);
    var curY = (curRect.top + curRect.bottom) / 2;

    // Собираем смещения навигационных точек прочих узлов.
    var candidates = [];
    Object.keys(nodeBodyEls).forEach(function (id) {
      if (id === selectedId) {
        return;
      }
      var el = nodeBodyEls[id];
      if (!el) {
        return;
      }
      var r = el.getBoundingClientRect();
      candidates.push({
        id: id,
        dx: navigationX(id, r) - curX,
        dy: (r.top + r.bottom) / 2 - curY
      });
    });

    var EPS = 1;
    var PERP_WEIGHT = 2;

    // Продольная (along, в сторону direction) и поперечная (perp) составляющие.
    function along(c) {
      if (direction === 'right') { return c.dx; }
      if (direction === 'left') { return -c.dx; }
      if (direction === 'down') { return c.dy; }
      return -c.dy; // up
    }
    function perp(c) {
      if (direction === 'right' || direction === 'left') { return Math.abs(c.dy); }
      return Math.abs(c.dx); // up / down
    }

    // Двухступенчатый конус: сперва узкий (±45°, perp <= along), если пусто —
    // расширенный (~±63°, perp <= along*2). Среди годных — минимальный
    // взвешенный score (предпочитаем узлы «прямо по курсу»).
    function pick(coneFactor) {
      var best = null;
      var bestScore = Infinity;
      candidates.forEach(function (c) {
        var a = along(c);
        if (a <= EPS) {
          return;
        }
        var p = perp(c);
        if (p > a * coneFactor) {
          return;
        }
        var score = a + PERP_WEIGHT * p;
        if (score < bestScore) {
          bestScore = score;
          best = c;
        }
      });
      return best;
    }

    var chosen = pick(1) || pick(2);
    if (chosen) {
      selectNode(chosen.id);
      scrollNodeIntoViewIfNeeded(chosen.id);
    }
  }

  // Доскроллить #mindmap-root минимально, чтобы узел стал видимым — но только
  // если он выходит за края видимой области контейнера. Скроллим сам
  // контейнер (scrollLeft/scrollTop), НЕ используя scrollIntoView, чтобы не
  // задеть прокрутку страницы/родительских контейнеров. Изменение scrollLeft/
  // scrollTop триггерит существующий обработчик 'scroll' → пересчёт коннекторов.
  function scrollNodeIntoViewIfNeeded(id) {
    if (!container) {
      return;
    }
    var box = nodeBodyEls[id];
    if (!box) {
      return;
    }
    var nodeRect = box.getBoundingClientRect();
    var contRect = container.getBoundingClientRect();
    var dx = 0;
    var dy = 0;

    // node__panel--edit всплывает НАД боксом (bottom: calc(100% + 4px) в
    // layout.css), т.е. физически выше nodeRect.top — её собственный
    // getBoundingClientRect() учитываем ОТДЕЛЬНО (а не просто "добавляем
    // высоту"), т.к. это абсолютно позиционированный элемент со своей
    // геометрией, не обязанной быть прямо над боксом по высоте вплотную.
    // Элемент панели существует в DOM всегда (видимость переключается CSS
    // по классу node--selected), поэтому его rect корректен уже сейчас.
    // Скрытая настройкой «Панели узлов» (display: none) панель не имеет
    // геометрии (rect из нулей) — её не учитываем.
    var panel = box.querySelector('.node__panel--edit');
    if (panel && !panel.getClientRects().length) {
      panel = null;
    }
    var topEdge = (panel ? Math.min(nodeRect.top, panel.getBoundingClientRect().top) : nodeRect.top);

    if (nodeRect.left < contRect.left) {
      dx = nodeRect.left - contRect.left;
    } else if (nodeRect.right > contRect.right) {
      dx = nodeRect.right - contRect.right;
    }
    if (topEdge < contRect.top) {
      dy = topEdge - contRect.top;
    } else if (nodeRect.bottom > contRect.bottom) {
      dy = nodeRect.bottom - contRect.bottom;
    }

    if (dx !== 0 || dy !== 0) {
      var position = getScrollPosition();
      setScrollPosition(position.x + dx, position.y + dy);
    }
  }

  // Необязательный колбэк смены масштаба (регистрируется из app.js) — для
  // индикатора масштаба и кнопки сброса в статус-баре. Вызывается из setZoom,
  // поэтому срабатывает при любом пути изменения зума (колесо, клавиатура,
  // восстановление из localStorage, кнопка сброса).
  var onZoomChange = null;
  function setOnZoomChange(fn) {
    onZoomChange = (typeof fn === 'function') ? fn : null;
  }

  // Длительность CSS-перехода задана в CSS (.mm-node-wrap--flip, layout.css) — JS сам
  // длительность не знает, дожидается события transitionend ниже.

  // Применяет FLIP-анимацию (First-Last-Invert-Play) к ветви узла nodeId при
  // её перемещении через drag&drop (смена родителя ИЛИ ручное смещение).
  // renderAll() пересоздаёт ВЕСЬ DOM (container.innerHTML = ''), поэтому обычный
  // CSS transition на перестроенном элементе не сработает напрямую (это новый элемент,
  // а не тот же, что был). Фикс: замерить позицию ветви ДО перестройки ("First"),
  // выполнить renderAll() как обычно, затем найти ту же ветвь в новом DOM и сравнить
  // с её новой позицией ("Last") — разница даёт смещение, с которого нужно
  // "стартовать" анимацию ("Invert"), после чего она плавно съедет к реальному
  // месту через CSS transition ("Play").
  //
  // Анимируется ТОЛЬКО сама перемещённая ветвь (узел + потомки) — остальные узлы
  // схемы, даже сдвинувшиеся из-за перестройки layout'а, НЕ анимируются (согласовано).
  //
  // ВАЖНО про CSS-переменные vs инлайн-transform: .mm-node-wrap может уже иметь
  // ПОСТОЯННЫЙ инлайн-transform (data.offset, см. renderBranch: wrap.style.transform =
  // 'translate(...)'). Инлайн-стиль всегда перебивает правило из CSS-файла для того
  // же свойства независимо от специфичности — поэтому подход с CSS-переменными/классами
  // ЗДЕСЬ НЕ СРАБОТАЕТ. Вместо этого FLIP комбинирует своё смещение НАПРЯМУЮ в
  // style.transform: читает базовое смещение из data.offset через Model.getNode(nodeId).data.offset
  // (то же значение, что использовал последний renderBranch), добавляет к нему FLIP-дельту
  // и пишет сумму одним translate(...) в style.transform напрямую; сам CSS transition
  // навешивается через класс .mm-node-wrap--flip (см. layout.css, transition: transform).
  //
  // callback — функция, выполняющая саму мутацию/renderAll() (синхронно).
  function animateBranchMove(nodeId, callback) {
    var beforeEl = nodeEls[nodeId];
    var beforeWrap = beforeEl && beforeEl.closest('.mm-node-wrap');
    var beforeRect = beforeWrap ? beforeWrap.getBoundingClientRect() : null;

    callback();

    if (!beforeRect) {
      return; // ветвь до мутации не найдена (например узел только что создан) — анимировать нечего
    }

    var afterEl = nodeEls[nodeId];
    var afterWrap = afterEl && afterEl.closest('.mm-node-wrap');
    if (!afterWrap) {
      return; // узел удалён/не найден после мутации — нечего анимировать
    }

    var afterRect = afterWrap.getBoundingClientRect();
    var dx = beforeRect.left - afterRect.left;
    var dy = beforeRect.top - afterRect.top;
    if (!dx && !dy) {
      return; // визуальное положение не изменилось — анимировать нечего
    }

    // Учитываем CSS zoom на .mm-row-middle: getBoundingClientRect() уже возвращает
    // масштабированные экранные координаты, но CSS transform на самом элементе внутри
    // zoom-контекста задаётся в НЕЗАЗУМЛЕННЫХ (CSS-пиксельных) единицах, делённых
    // на текущий zoom — иначе смещение будет в 2-3 раза больше/меньше нужного при
    // zoom != 1 (см. аналогичный расчёт в zoom.js:applyZoomAt).
    var zoom = currentZoom || 1;
    var invertDx = dx / zoom;
    var invertDy = dy / zoom;

    // Базовое смещение (data.offset) уже применено к afterWrap.style.transform в
    // renderBranch — прочитаем те же числа из модели (не парсим style.transform строкой,
    // чтобы не зависеть от формата вывода CSS-движка).
    var afterNode = Model.getNode(nodeId);
    var baseOffset = (afterNode && afterNode.data && afterNode.data.offset) || null;
    var baseDx = baseOffset ? baseOffset.dx : 0;
    var baseDy = baseOffset ? baseOffset.dy : 0;

    // Устанавливаем СТАРТОВОЕ (смещённое) положение БЕЗ transition — ветвь визуально
    // оказывается там же, где была до мутации ("Invert").
    afterWrap.style.transition = 'none';
    afterWrap.style.transform = 'translate(' + (baseDx + invertDx) + 'px, ' + (baseDy + invertDy) + 'px)';

    // Связи-линии должны следовать за ветвью на каждом кадре FLIP-перехода — одноразовый
    // scheduleConnectorsUpdate (вызываемый внутри renderAll выше, до этой точки) посчитает линии по
    // ФИНАЛЬНОЙ геометрии, тогда как ветвь сейчас ещё 260мс будет визуально двигаться через
    // CSS transition — без непрерывного пересчёта линии остались бы на старом месте всё время движения.
    startConnectorsFollow();

    // Двойной rAF (как и в scheduleConnectorsUpdate): первый кадр гарантирует, что браузер
    // уже применил начальное (смещённое) положение без transition, второй запускает сам
    // переход к реальному (базовому) положению через CSS transition.
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        // afterWrap могло уже быть удалено из DOM очередным renderAll за это время
        // (например быстрое последовательные действия пользователя) — проверяем через
        // isConnected перед применением финального состояния. Если afterWrap удалён — непрерывный
        // пересчёт связей тоже нужно остановить, иначе он останется висеть навсегда.
        if (!afterWrap.isConnected) {
          stopConnectorsFollow();
          return;
        }
        afterWrap.classList.add('mm-node-wrap--flip');
        afterWrap.style.transition = '';
        afterWrap.style.transform = 'translate(' + baseDx + 'px, ' + baseDy + 'px)';
        afterWrap.addEventListener('transitionend', function cleanup(e) {
          if (e.target !== afterWrap) { return; }
          afterWrap.removeEventListener('transitionend', cleanup);
          afterWrap.classList.remove('mm-node-wrap--flip');
          afterWrap.style.transition = '';
          // Приводим инлайн-стиль точно к тому, что бы произвёл обычный renderBranch() — если
          // у узла нет ручного offset, там вообще нет style.transform (не "translate(0px, 0px)").
          if (!baseOffset) {
            afterWrap.style.transform = '';
          }
          // Анимация завершилась — останавливаем непрерывный пересчёт (он делает последний точный
          // проход сам, см. stopConnectorsFollow).
          stopConnectorsFollow();
        });
      });
    });
  }

  // Полная перерисовка дерева от корня.
  function renderAll() {
    if (!container) {
      return;
    }
    var position = getScrollPosition();
    if (layoutObserver && rowMiddleEl) {
      layoutObserver.unobserve(rowMiddleEl);
    }
    rowMiddleEl = null;
    container.innerHTML = '';
    canvasEl = null;
    canvasLayoutEl = null;
    panGeometry = null;
    nodeEls = {};
    nodeBodyEls = {};
    commentEls = {};

    var root = Model.getRoot();
    document.title = root ? 'iStruct - ' + (root.text || 'Без названия') : 'iStruct';
    if (!root) {
      return;
    }

    var rowMiddle = document.createElement('div');
    rowMiddle.className = 'mm-row mm-row-middle';
    rowMiddleEl = rowMiddle;
    // Переприменяем текущий масштаб к свежесозданной обёртке дерева —
    // иначе после renderAll() (добавление/удаление узла и т.п.) зум сбросился бы.
    if (currentZoom !== 1) {
      rowMiddle.style.zoom = currentZoom;
    }

    var zoneLeft = document.createElement('div');
    zoneLeft.className = 'mm-zone mm-zone-left';

    var zoneRight = document.createElement('div');
    zoneRight.className = 'mm-zone mm-zone-right';

    // Центральная колонка: [rowUp][rootBox][rowDown] вложены в одну колонку,
    // которая НЕ растягивается на всю высоту rowMiddle (flex: 0 0 auto в CSS),
    // благодаря чему root оказывается зажат между up- и down-ветками без зазоров.
    var centerColumn = document.createElement('div');
    centerColumn.className = 'mm-center-column';

    var rowUp = document.createElement('div');
    rowUp.className = 'mm-row mm-row-up';

    var rowDown = document.createElement('div');
    rowDown.className = 'mm-row mm-row-down';

    var rootBox = renderNodeBox(root);
    rootBox.classList.add('mm-root-box');

    // DOM-порядок здесь ВАЖЕН не только для флекс-раскладки: при равном
    // z-index браузер разрешает наложение элементов в пользу того, кто
    // ПОЗЖЕ в DOM. Всплывающие панели root'а (кнопки добавления) выходят
    // за границы его бокса и могут пересекаться с уже существующей веткой
    // в этом направлении — чтобы root/его панели всегда оказывались НАД
    // такой веткой (а не наоборот), rootBox добавляется в DOM ПОСЛЕДНИМ
    // среди соседей по каждому flex-контейнеру. Визуальный порядок
    // (up/root/down, left/center/right) при этом сохраняется через CSS
    // order (см. .mm-row-up/.mm-row-down/.mm-root-box и
    // .mm-zone-left/.mm-zone-right/.mm-center-column в layout.css).
    centerColumn.appendChild(rowUp);
    centerColumn.appendChild(rowDown);
    centerColumn.appendChild(rootBox);

    rowMiddle.appendChild(zoneLeft);
    rowMiddle.appendChild(zoneRight);
    rowMiddle.appendChild(centerColumn);

    var children = Model.getChildren(root.id);
    children.forEach(function (child) {
      // Фолбэк на 'right' для старых данных (из localStorage до появления
      // радиального layout), у которых ещё нет data.direction.
      var direction = (child.data && child.data.direction) || 'right';
      if (Model.isCollapsed(root.id, direction)) {
        return;
      }
      var branchEl = renderBranch(child, direction);
      if (direction === 'up') {
        rowUp.appendChild(branchEl);
      } else if (direction === 'down') {
        rowDown.appendChild(branchEl);
      } else if (direction === 'left') {
        zoneLeft.appendChild(branchEl);
      } else {
        zoneRight.appendChild(branchEl);
      }
    });

    canvasEl = document.createElement('div');
    canvasEl.className = 'mm-canvas';
    canvasLayoutEl = document.createElement('div');
    canvasLayoutEl.className = 'mm-canvas-layout';
    canvasLayoutEl.style.width = container.clientWidth + 'px';
    canvasLayoutEl.style.height = container.clientHeight + 'px';
    canvasLayoutEl.appendChild(rowMiddle);
    canvasEl.appendChild(canvasLayoutEl);
    container.appendChild(canvasEl);

    // Компенсируем «отрицательное» смещение контента от ручных offset'ов
    // (см. compensateNegativeOffsets) — чтобы узлы, сдвинутые вверх/влево,
    // оставались достижимы скроллом/панорамированием.
    compensateNegativeOffsets();

    // SVG-оверлей с линиями между узлами — создаём после того, как остальной
    // DOM уже на месте, чтобы он лежал сверху и покрывал весь контейнер.
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'mm-connectors');
    canvasEl.appendChild(svg);
    updatePanGeometry(position);
    if (layoutObserver) {
      layoutObserver.observe(rowMiddle);
    }
    scheduleConnectorsUpdate();

    // Если был запрошен автостарт редактирования комментария (например,
    // только что создан пустой комментарий) — запускаем его теперь,
    // когда элемент комментария уже в DOM.
    if (pendingCommentEditId && commentEls[pendingCommentEditId]) {
      var cid = pendingCommentEditId;
      pendingCommentEditId = null;
      startEditingComment(commentEls[cid], cid);
    } else {
      pendingCommentEditId = null;
    }
  }

  /**
   * Рекурсивно рисует одну ветвь (узел + его потомков) в заданном
   * направлении. Направление не хранится у глубоких потомков — оно просто
   * передаётся дальше при рекурсии (наследуется от прямого ребёнка root).
   */
  function renderBranch(node, direction) {
    var wrap = document.createElement('div');
    wrap.className = 'mm-node-wrap mm-dir-' + direction;

    // Ручное смещение (data.offset) применяется к wrapper'у узла+дети через
    // transform: translate — оно не влияет на flex-раскладку соседей
    // (остальные ветви не "прыгают"), а все потомки внутри wrap
    // смещаются вместе с ним как единое целое.
    var offset = node.data && node.data.offset;
    if (offset && (offset.dx || offset.dy)) {
      wrap.style.transform = 'translate(' + offset.dx + 'px, ' + offset.dy + 'px)';
      wrap.classList.add('mm-node-wrap--offset');
    }

    var box = renderNodeBox(node, direction);
    wrap.appendChild(box);

    var children = Model.isCollapsed(node.id) ? [] : Model.getChildren(node.id);
    if (children.length > 0) {
      var childrenContainer = document.createElement('div');
      childrenContainer.className = 'mm-children mm-dir-' + direction;
      children.forEach(function (child) {
        childrenContainer.appendChild(renderBranch(child, direction));
      });
      wrap.appendChild(childrenContainer);
    }

    return wrap;
  }

  // Создаёт DOM-элемент самого узла (.node) с текстом и тулбаром,
  // навешивает обработчики клика/редактирования/drag&drop.
  function renderNodeBox(node, branchDirection) {
    var typeDef = NodeTypeRegistry.get(node.type) || {
      cssClass: '', label: node.type, canHaveChildren: true
    };
    var isRoot = node.id === Model.getState().rootId;

    // Внешний контейнер .node — якорь позиционирования для абсолютных
    // всплывающих панелей и контейнер для [видимый бокс + комментарий].
    // Сам по себе не имеет рамки/фона — визуальный бокс это .node__body.
    var box = document.createElement('div');
    box.className = 'node';
    box.dataset.id = node.id;
    if (node.id === selectedId) {
      box.classList.add('node--selected');
    }

    // Видимый бокс узла: рамка/фон/текст. На нём же типовые модификаторы
    // (node--main/test/link) и node--root — чтобы цвета/шрифты применялись
    // именно к боксу, а не к комментарию под ним.
    var bodyEl = document.createElement('div');
    bodyEl.className = 'node__body ' + typeDef.cssClass;
    if (isRoot) {
      bodyEl.classList.add('node--root');
    }
    if (node.data && node.data.marked) {
      bodyEl.classList.add('node--marked');
    }
    if (node.data && node.data.color) {
      bodyEl.classList.add('node--color-' + node.data.color);
    }

    var textEl = document.createElement('span');
    textEl.className = 'node__text';
    textEl.textContent = node.text;
    bodyEl.appendChild(textEl);

    // Фиксированная панель редактирования (удаление, комментарий, сброс
    // позиции) — сверху бокса с привязкой к правому краю; видна при hover.
    var editPanel = buildEditPanel(node, typeDef, isRoot);

    // Всплывающие панели добавления дочерних узлов — с той стороны, где
    // может быть создана связь: для root — со всех 4 сторон, для
    // остальных — только со стороны направления ветви. Видны при hover.
    // Панель направления 'up' располагалась бы сверху бокса и перекрывалась
    // бы с панелью действий (edit, тоже сверху), поэтому её кнопки
    // объединяются в одну панель с действиями (см. node__panel--add-group).
    var childDirections = new Set(Model.getChildren(node.id).map(function (child) {
      return isRoot ? Model.getDirection(child.id) : branchDirection;
    }));
    var addableTypes = typeDef.canHaveChildren === false ? [] : getAddableTypes();
    var comment = Model.getComment(node.id);
    var panelBelowComment = null;
    var dirs = isRoot ? DIRECTIONS : [branchDirection];
    dirs.forEach(function (direction) {
      var hasChildren = childDirections.has(direction);
      var collapsed = hasChildren && Model.isCollapsed(node.id, direction);
      if (collapsed) {
        bodyEl.classList.add('node__body--collapsed-' + direction);
        bodyEl.appendChild(createCollapsedMarker(node.id, direction));
      }
      if (!addableTypes.length) {
        return;
      }
      var panel = document.createElement('span');
      makeAddButtons(panel, node.id, isRoot ? direction : undefined, addableTypes);
      if (direction === 'up') {
        panel.className = 'node__panel-add-group';
        editPanel.insertBefore(panel, editPanel.firstChild);
        editPanel.classList.add('node__panel--merged');
      } else {
        panel.className = 'node__panel node__panel--add node__panel--add-' + direction;
        if (collapsed && direction === 'down' && comment !== undefined) {
          panelBelowComment = panel;
        } else {
          bodyEl.appendChild(panel);
        }
      }
    });

    // Если у корневого узла есть заметка/тест — встраиваем кнопку открытия
    // в ту же (единственную для root) панель действий — вместо отдельной попап-панели,
    // чтобы не создавать вторую панель над боксом. Условие строго isRoot (НЕ
    // направление 'up') — у обычных узлов с унаследованным направлением 'up' кнопка
    // встраиваться НЕ должна — для них действует только отдельный попап ниже.
    if (isRoot) {
      var mergedNoteTestBtn = createNoteTestButton(node.id);
      if (mergedNoteTestBtn) {
        editPanel.appendChild(mergedNoteTestBtn);
      }
    }

    // Отдельная попап-панель «открыть заметку/тест» — создаётся для ЛЮБОГО узла
    // (включая root — видна при наведении, пока он не выделен), когда у узла есть
    // note/test. Взаимное исключение с editPanel обеспечено CSS (см. layout.css): эта панель
    // видна только у НЕвыделенного узла (:hover:not(.node--selected)), а editPanel —
    // только у выделенного (.node--selected), поэтому одновременной видимости обеих
    // не бывает. Обычные узлы (не root) при выделении не показывают кнопку вовсе
    // (осознанный пробел в ТЗ: встраивание в edit-панель специфицировано только для root).
    var noteTestBtn = createNoteTestButton(node.id);
    if (noteTestBtn) {
      var noteTestPanel = document.createElement('span');
      noteTestPanel.className = 'node__panel node__panel--note-test';
      noteTestPanel.appendChild(noteTestBtn);
      bodyEl.appendChild(noteTestPanel);
    }

    bodyEl.appendChild(editPanel);

    box.appendChild(bodyEl);
    nodeBodyEls[node.id] = bodyEl;

    // Комментарий-атрибут: мелкий серый текст под боксом узла,
    // выровненный по левому краю. Показывается только когда задан (не undefined).
    if (comment !== undefined) {
      var commentEl = document.createElement('div');
      commentEl.className = 'node__comment';
      commentEl.textContent = comment;
      box.appendChild(commentEl);
      commentEls[node.id] = commentEl;

      commentEl.addEventListener('dblclick', function (e) {
        e.stopPropagation();
        if (Model.isLocked()) {
          return;
        }
        startEditingComment(commentEl, node.id);
      });
    }

    if (panelBelowComment) {
      box.appendChild(panelBelowComment);
    }

    // Клик по узлу — выделение (stopPropagation, чтобы не сбрасывалось кликом по фону).
    box.addEventListener('click', function (e) {
      e.stopPropagation();
      selectNode(node.id);
    });

    // Правый клик по узлу — контекстное меню (см. Popups.node/popupMenu.js)
    // ВМЕСТО стандартного браузерного меню (preventDefault). stopPropagation —
    // чтобы клик не доходил до фона канвы (там нет своего contextmenu-
    // обработчика сейчас, но так симметрично обычному click-обработчику выше).
    // Меню ставится ЛЕВЫМ ВЕРХНИМ углом точно в курсор (options.atPoint), а
    // не у границ узла — перекрытие с попап-панелями самого узла (edit/add/
    // note-test) при этом ожидаемо, это не баг (см. positionAtPoint).
    // Видимость части пунктов (Создать детей.../Сбросить позицию/Открыть
    // заметку.../Удалить) зависит от состояния ИМЕННО ЭТОГО узла на момент
    // клика — вычисляем свежо, а не берём из замыкания renderNodeBox (node
    // — тот же объект, что в Model.state.nodes, так что node.data.* уже
    // актуален и без полной перерисовки, но hasTest/getNote — через Model
    // для единообразия с createNoteTestButton выше).
    box.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof PopupMenu === 'undefined') {
        return;
      }
      selectNode(node.id);
      var hasTest = Model.hasTest(node.id);
      // Режим аннотирования сюда не передаётся — popupMenu.js сам
      // скрывает пункты с недоступными действиями (ActionManager.isAvailable).
      var visibility = {
        notRoot: !isRoot,
        hasOffset: !!(node.data && node.data.offset),
        hasTest: hasTest,
        hasNote: !hasTest && Model.getNote(node.id) !== undefined
      };
      PopupMenu.open('node', null, node.id, {
        visibility: visibility,
        atPoint: { x: e.clientX, y: e.clientY },
        delayMs: 100
      });
    });

    // Ctrl+клик по тексту узла-ссылки — переход по URL из комментария узла
    // (открывается в новой вкладке, чтобы не терять состояние mind map).
    // Без Ctrl или для узлов не типа 'link' — событие не перехватываем,
    // оно всплывает на .node как обычно (выделение узла).
    textEl.addEventListener('click', function (e) {
      if (node.type !== 'link' || !e.ctrlKey) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      var url = Model.getComment(node.id);
      if (url) {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    });

    // Двойной клик по тексту — редактирование через contenteditable.
    // В режиме «только для чтения» (схема "locked") стартовать редактирование
    // нельзя ни двойным кликом, ни Enter (см. editNode).
    textEl.addEventListener('dblclick', function (e) {
      e.stopPropagation();
      if (Model.isLocked()) {
        return;
      }
      startEditing(textEl, node.id);
    });

    DragDrop.attachHandlers(box, node, {
      onDrop: function (draggedId, targetId) {
        // Контейнер вызывает onDrop только после успешной canDrop() (см. dragdrop.js),
        // поэтому Model.moveNode ниже практически всегда успешен (проверки
        // дублируются); push до вызова на случай, если result.ok всё же окажется
        // false — лишний шаг в истории безвреден (undo на него просто ничего видимо не меняет).
        Undo.push();
        var draggedNode = Model.getNode(draggedId);
        var oldParentId = draggedNode && draggedNode.parentId;
        var result = Model.moveNode(draggedId, targetId);
        if (!result.ok) {
          console.warn('Перенос узла отклонён: ' + result.reason);
          renderAll();
        } else {
          // Перенос меняет набор детей и у старого, и у нового родителя —
          // "завершённость" обоих могла поменяться в любую сторону (см.
          // Model.recomputeAncestorMarks).
          Model.setCollapsed(targetId, false, Model.getDirection(draggedId));
          Model.recomputeAncestorMarks(targetId);
          if (oldParentId) {
            Model.recomputeAncestorMarks(oldParentId);
          }
          Storage.save();
          // FLIP-анимация перемещения отключена (см. такое же решение в onRepositionDrop выше) —
          // простой renderAll() без промежуточной анимации.
          renderAll();
        }
      }
    });

    nodeEls[node.id] = box;

    return box;
  }

  function createCollapsedMarker(nodeId, direction) {
    var marker = document.createElement('button');
    var isRoot = nodeId === Model.getState().rootId;
    var count = Model.countDescendants(nodeId, isRoot ? direction : undefined);
    marker.type = 'button';
    marker.className = 'node__collapsed-marker node__collapsed-marker--' + direction;
    marker.textContent = count;
    marker.title = 'Развернуть';
    marker.setAttribute('aria-label', 'Развернуть. Скрыто узлов: ' + count);
    marker.addEventListener('click', function (e) {
      e.stopPropagation();
      ActionManager.run('node_toggle_collapse', nodeId, isRoot ? { direction: direction } : undefined);
    });
    return marker;
  }

  // Положение тела узла в видимой области контейнера (null, если узла нет в DOM).
  function getNodeViewportPosition(id) {
    var body = nodeBodyEls[id];
    if (!body) {
      return null;
    }
    var rect = body.getBoundingClientRect();
    var contRect = container.getBoundingClientRect();
    return { x: rect.left - contRect.left, y: rect.top - contRect.top };
  }

  // renderAll() сохраняет прокрутку в координатах схемы, но дерево центрируется
  // flex-раскладкой, поэтому при смене размеров дерева узел смещается на экране.
  // Возвращаем узел на прежнее экранное место прокруткой (setScrollPosition сам ограничит
  // её габаритами схемы).
  function keepNodeViewportPosition(id, before) {
    var after = before && getNodeViewportPosition(id);
    if (!after || (after.x === before.x && after.y === before.y)) {
      return;
    }
    var position = getScrollPosition();
    setScrollPosition(position.x + after.x - before.x, position.y + after.y - before.y);
  }

  // Меняет узел местами с соседом по порядку (delta = -1 вверх / +1 вниз).
  function moveNodeOrder(id, delta) {
    if (!Model.getSibling(id, delta) || Model.isLocked()) {
      return;
    }
    Undo.push();
    Model.swapWithSibling(id, delta);
    Storage.save();
    renderAll();
    scrollNodeIntoViewIfNeeded(id);
  }

  function setNodeCollapsed(id, collapsed, options) {
    var direction = options && options.direction;
    var isRoot = id === Model.getState().rootId;
    var affected = Model.getChildren(id).some(function (child) {
      var side = isRoot ? Model.getDirection(child.id) : undefined;
      return (!direction || side === direction) && Model.isCollapsed(id, side) !== collapsed;
    });
    if (!affected) {
      return;
    }
    Undo.push();
    Model.setCollapsed(id, collapsed, direction);
    var visibleId = Model.getVisibleAncestor(selectedId);
    var selectionChanged = visibleId !== selectedId;
    selectedId = visibleId;
    Storage.save();
    var anchorBefore = getNodeViewportPosition(id);
    renderAll();
    keepNodeViewportPosition(id, anchorBefore);
    if (selectionChanged) {
      notifySelectionChanged();
    }
  }

  // Фиксированная панель редактирования узла: всегда сверху с привязкой к
  // правому краю узла (абсолютное позиционирование в CSS). Содержит кнопки
  // редактирования самого узла (комментарий, сброс позиции, удаление).
  // Кнопки добавления детей — в боковых/нижней панелях (node__panel--add-*);
  // исключение — направление 'up', кнопки которого встраиваются в эту панель
  // (см. renderNodeBox), чтобы верхние панели не перекрывались.
  function buildEditPanel(node, typeDef, isRoot) {
    var panel = document.createElement('span');
    panel.className = 'node__panel node__panel--edit';

    var hasComment = Model.getComment(node.id) !== undefined;
    appendNodeActionButton(panel, 'node_comment', node.id, 'node__btn--comment',
      hasComment ? 'Редактировать комментарий' : 'Добавить комментарий');

    // Кнопка сброса ручного позиционирования — только у узлов с data.offset.
    if (!isRoot && node.data && node.data.offset) {
      appendNodeActionButton(panel, 'node_reset_position', node.id, 'node__btn--reset-position',
        'Сбросить ручное положение узла');
    }

    if (!isRoot) {
      appendNodeActionButton(panel, 'node_remove', node.id, 'node__btn--delete',
        'Удалить узел (дети перейдут к родителю)');
    }

    return panel;
  }

  // Кнопка панели узла для действия actionId (иконка — из actions.js). Не
  // создаётся, если действие недоступно (режим «только для чтения») — при
  // смене режима дерево всё равно перерисовывается (renderAll).
  function appendNodeActionButton(panel, actionId, nodeId, modifier, title, options) {
    if (!ActionManager.isAvailable(actionId)) {
      return;
    }
    var action = getAction(actionId);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'node__btn ' + modifier;
    btn.title = title || action.name;
    btn.innerHTML = '<img src="' + (action.smallicon || action.icon) + '" alt="">';
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      ActionManager.run(actionId, nodeId, options);
    });
    panel.appendChild(btn);
  }

  // Типы узлов, дочерний узел которых сейчас можно добавить (их addAction доступен).
  function getAddableTypes() {
    return NodeTypeRegistry.getAll().filter(function (typeDef) {
      return typeDef.addAction && ActionManager.isAvailable(typeDef.addAction);
    });
  }

  // Создаёт кнопку «открыть заметку/тест» для узла на основе того, ЧТО у него
  // есть (не от типа узла): есть data.test → иконка теста (приоритетнее заметки);
  // иначе если есть data.note → иконка заметки; иначе кнопка не нужна (null).
  // По клику: выделяет узел и просит координатор в app.js открыть боковую
  // панель (см. setOnOpenPanelRequest) и показать в ней этот узел.
  function createNoteTestButton(nodeId) {
    var hasTest = Model.hasTest(nodeId);
    var hasNote = Model.getNote(nodeId) !== undefined;
    if (!hasTest && !hasNote) {
      return null;
    }
    var actionId = hasTest ? 'node_open_test' : 'node_open_note';
    if (!ActionManager.isAvailable(actionId)) {
      return null;
    }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'node__btn node__btn--note-test';
    if (hasTest) {
      btn.title = 'Открыть тест';
      // Тот же паттерн light/dark, что и у кнопок добавления типа test (makeAddButtons):
      // обе иконки в DOM, нужную показывает CSS по data-theme.
      btn.innerHTML =
        '<img class="node__btn__icon--light" src="assets/icons/small/test.svg" alt="">' +
        '<img class="node__btn__icon--dark" src="assets/icons/small/dark/test.svg" alt="">';
    } else {
      btn.title = 'Открыть заметку';
      // Для заметки тёмного варианта иконки нет — одинаково в обеих темах.
      btn.innerHTML = '<img src="assets/icons/small/note.svg" alt="">';
    }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      ActionManager.run(actionId, nodeId);
    });
    return btn;
  }

  // Сбрасывает ручное позиционирование узла (data.offset) — кнопка в
  // обработчик действия 'node_reset_position' (см. app.js).
  function resetPosition(nodeId) {
    Undo.push();
    Model.clearOffset(nodeId);
    Storage.save();
    renderAll();
  }

  // Выделяет узел и просит координатор в app.js открыть боковую панель
  // заметки/теста (см. setOnOpenPanelRequest) — используется и кнопкой
  // «открыть заметку/тест» на самом узле (createNoteTestButton), и
  // действиями 'node_open_test'/'node_open_note' контекстного меню
  // (оба ведут к одному и тому же — какой вид показать, решает routeSelection
  // в app.js по фактическому наличию data.test/data.note у узла).
  function openNotePanel(nodeId) {
    selectNode(nodeId);
    if (onOpenPanelRequest) {
      onOpenPanelRequest(nodeId);
    }
  }

  // Создаёт кнопки добавления по одной на каждый доступный тип узла
  // (+У/+Т/+С) в указанном направлении; клик запускает addAction типа. direction
  // передаётся только для прямых детей root; у остальных направление
  // наследуется (передаём undefined).
  function makeAddButtons(parentContainer, nodeId, direction, addableTypes) {
    addableTypes.forEach(function (childTypeDef) {
      var addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'node__btn node__btn--add node__btn--add-' + childTypeDef.type;
      addBtn.title = 'Добавить: ' + childTypeDef.label;
      if (childTypeDef.icon && childTypeDef.iconDark) {
        // Обе иконки в DOM, нужную показывает CSS по data-theme (см. layout.css).
        // Обычный <img>, а не mask-image — mask не грузится при открытии по file://.
        addBtn.innerHTML =
          '<img class="node__btn__icon--light" src="' + childTypeDef.icon + '" alt="">' +
          '<img class="node__btn__icon--dark" src="' + childTypeDef.iconDark + '" alt="">';
      } else if (childTypeDef.icon) {
        addBtn.innerHTML = '<img src="' + childTypeDef.icon + '" alt="">';
      } else {
        addBtn.textContent = '+' + childTypeDef.label.charAt(0).toUpperCase();
      }
      addBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        ActionManager.run(childTypeDef.addAction, nodeId, { direction: direction });
      });
      parentContainer.appendChild(addBtn);
    });
  }

  // Публичный запуск редактирования текста узла по его id (например по
  // нажатию Enter на выделенном узле — аналогично двойному клику по тексту).
  function editNode(nodeId) {
    if (Model.isLocked()) {
      return;
    }
    var bodyEl = nodeBodyEls[nodeId];
    if (!bodyEl) {
      return;
    }
    var textEl = bodyEl.querySelector('.node__text');
    if (textEl) {
      startEditing(textEl, nodeId);
    }
  }

  // Редактирование текста узла прямо в дереве через contenteditable.
  function startEditing(textEl, nodeId) {
    textEl.contentEditable = 'true';
    textEl.classList.add('node__text--editing');
    textEl.focus();

    // Выделяем весь текст, чтобы удобно было сразу всё перепечатать.
    var range = document.createRange();
    range.selectNodeContents(textEl);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    function finishEditing() {
      textEl.removeEventListener('blur', finishEditing);
      textEl.removeEventListener('keydown', onKeyDown);
      textEl.contentEditable = 'false';
      textEl.classList.remove('node__text--editing');

      var node = Model.getNode(nodeId);
      if (!node) {
        return;
      }
      var typeDef = NodeTypeRegistry.get(node.type);
      var newText = textEl.textContent.trim() || (typeDef ? typeDef.defaultText : '');
      if (newText !== node.text) {
        Undo.push();
        Model.updateNodeText(nodeId, newText);
        Storage.save();
        renderAll();
      }
    }

    function onKeyDown(e) {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        // КРИТИЧНО: stopPropagation() до textEl.blur() — без него этот же
        // keydown продолжает всплываться после выхода из этой функции и доходит
        // до глобального хоткея в app.js. blur() вызывает finishEditing()
        // СИНХРОННО (renderAll() уже отработал к тому моменту), поэтому
        // document.activeElement к моменту всплытия уже НЕ isContentEditable, и
        // глобальный обработчик Enter/Delete в app.js ошибочно срабатывал (например,
        // создавал лишний дочерний узел по Enter, из-за чего визуально казалось,
        // что у отредактированного узла сбросилось ручное позиционирование).
        e.stopPropagation();
      }
      if (e.key === 'Enter') {
        textEl.blur(); // сохранить по Enter
      } else if (e.key === 'Escape') {
        var node = Model.getNode(nodeId);
        textEl.textContent = node ? node.text : ''; // отменить правку
        textEl.blur();
      }
    }

    textEl.addEventListener('blur', finishEditing);
    textEl.addEventListener('keydown', onKeyDown);
  }

  // Нажатие кнопки комментария в панели редактирования. Если комментария
  // ещё нет — создаём пустой и перерисовываем, чтобы элемент появился в DOM,
  // а затем (через pendingCommentEditId в renderAll) автоматически входим в
  // режим редактирования. Если комментарий уже есть — сразу редактируем.
  function editOrAddComment(nodeId) {
    selectNode(nodeId);
    if (Model.getComment(nodeId) === undefined) {
      Model.setComment(nodeId, '');
      pendingCommentEditId = nodeId;
      renderAll();
    } else if (commentEls[nodeId]) {
      startEditingComment(commentEls[nodeId], nodeId);
    }
  }

  // Редактирование комментария-атрибута через contenteditable (аналогично
  // startEditing для основного текста). Отличия: комментарий МНОГОСТРОЧНЫЙ —
  // Enter вставляет перенос строки (не завершает редактирование), а завершение —
  // по blur или Escape; пустой комментарий после редактирования удаляется.
  function startEditingComment(commentEl, nodeId) {
    commentEl.contentEditable = 'true';
    commentEl.classList.add('node__comment--editing');
    commentEl.focus();

    var range = document.createRange();
    range.selectNodeContents(commentEl);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    function finishEditing() {
      commentEl.removeEventListener('blur', finishEditing);
      commentEl.removeEventListener('keydown', onKeyDown);
      commentEl.contentEditable = 'false';
      commentEl.classList.remove('node__comment--editing');

      var newText = commentEl.textContent.replace(/\s+$/, '');
      var oldText = Model.getComment(nodeId);
      if (newText !== (oldText === undefined ? '' : oldText)) {
        Undo.push();
        if (newText === '') {
          // Пустой комментарий — удаляем атрибут целиком («комментария нет»).
          Model.clearComment(nodeId);
        } else {
          Model.setComment(nodeId, newText);
        }
        Storage.save();
        renderAll();
      }
    }

    function onKeyDown(e) {
      // Enter без Shift — перенос строки внутри комментария (многострочный
      // текст). Завершаем редактирование только по Escape (или blur кликом
      // вне элемента). stopPropagation — чтобы клавиши не всплывали в
      // глобальный хоткей app.js (аналогично багу с основным текстом).
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        var node = Model.getNode(nodeId);
        commentEl.textContent = (node && node.data.comment !== undefined) ? node.data.comment : '';
        commentEl.blur();
      } else if (e.key === 'Enter') {
        // Не завершаем — пусть браузер вставит перенос строки; останавливаем
        // всплытие, чтобы глобальный хоткей Enter не добавил узел.
        e.stopPropagation();
      }
    }

    commentEl.addEventListener('blur', finishEditing);
    commentEl.addEventListener('keydown', onKeyDown);
  }

  // direction передаётся только когда явно выбрана стрелка в тулбаре root'а;
  // для остальных случаев Model.createNode сама решит, нужен ли фолбэк.
  function addChild(parentId, type, direction) {
    if (Model.isLocked()) {
      return;
    }
    try {
      Undo.push();
      var newNode = Model.createNode(type, parentId, null, direction);
      Model.setCollapsed(newNode.parentId, false, Model.getDirection(newNode.id));

      // Узел типа "ссылка": сразу запрашиваем URL и кладём его в комментарий
      // узла (НЕ в текст) — так панель узла продолжает показывать обычный
      // заголовок, а URL хранится как атрибут-комментарий (см. Model.setComment).
      if (type === 'link') {
        var linkUrl = window.prompt('URL ссылки:', 'https://');
        if (linkUrl != null && linkUrl.trim() !== '') {
          Model.setComment(newNode.id, linkUrl.trim());
        }
      }

      // Новый узел не отмечен — родитель (и его предки), ранее помеченный
      // как "выполнен" из-за того, что ВСЕ дети были отмечены, перестаёт им
      // быть (см. Model.recomputeAncestorMarks). До Storage.save(), чтобы
      // пересчитанная отметка тоже сохранилась.
      Model.recomputeAncestorMarks(newNode.parentId);
      Storage.save();
      // Структурное изменение модели: новый узел ещё не существует в DOM,
      // поэтому нужен полный renderAll() (не полагаемся на побочный эффект
      // selectNode() — он теперь лёгкий и только переключает класс).
      selectedId = newNode.id;
      renderAll();
      notifySelectionChanged();
    } catch (e) {
      alert('Не удалось добавить узел: ' + e.message);
    }
  }

  function deleteNode(id) {
    if (id === Model.getState().rootId) {
      return; // root неудаляем — блокируем в UI
    }
    var node = Model.getNode(id);
    if (!node) {
      return;
    }
    var newSelection = node.parentId; // после удаления выделяем родителя

    Undo.push();
    var removed = Model.removeNode(id);
    if (removed) {
      // Удаление узла могло оставить у родителя только отмеченных детей —
      // пересчитываем "завершённость" родителя и его предков (см.
      // Model.recomputeAncestorMarks), до Storage.save().
      Model.recomputeAncestorMarks(newSelection);
      Storage.save();
      selectedId = newSelection;
      renderAll();
      notifySelectionChanged();
    }
  }

  // Переключает отметку узла (data.marked, кнопка "Выполнен" тулбара).
  // Лёгкое обновление, как selectNode(): DOM-классы переключаются точечно,
  // без renderAll() — структура дерева не меняется. Переключение может
  // каскадно повлиять на предков (см. Model.recomputeAncestorMarks — "все
  // дети отмечены ⇒ родитель тоже отмечен"), поэтому точечно обновляем
  // класс и у них, если их отметка реально изменилась.
  function toggleMarked(id) {
    if (id == null || id === Model.getState().rootId) {
      return; // root не отмечается — он и так выделен сильнее всех узлов
    }
    var node = Model.getNode(id);
    if (!node) {
      return;
    }
    Undo.push();
    var marked = Model.toggleMarked(id);
    if (marked === null) {
      return;
    }
    var changedAncestors = Model.recomputeAncestorMarks(node.parentId);
    Storage.save();
    var box = nodeEls[id];
    var bodyEl = box && box.querySelector('.node__body');
    if (bodyEl) {
      bodyEl.classList.toggle('node--marked', marked);
    }
    changedAncestors.forEach(function (ancestorId) {
      var ancestorBox = nodeEls[ancestorId];
      var ancestorBodyEl = ancestorBox && ancestorBox.querySelector('.node__body');
      if (ancestorBodyEl) {
        ancestorBodyEl.classList.toggle('node--marked', Model.isMarked(ancestorId));
      }
    });
  }

  // Устанавливает/сбрасывает цвет фона узла (data.color, кнопки группы
  // "Цвета" тулбара). colorKey — одна из Model.NODE_COLORS, либо
  // null/undefined/'reset' (любое недопустимое значение) — сбрасывает цвет
  // (см. Model.setColor). Лёгкое обновление, как toggleMarked() — цвет не
  // каскадируется на предков, в отличие от отметки.
  function setNodeColor(id, colorKey) {
    if (id == null || id === Model.getState().rootId) {
      return; // root не окрашивается — у него фиксированный фирменный цвет
    }
    if (!Model.getNode(id)) {
      return;
    }
    Undo.push();
    Model.setColor(id, colorKey);
    Storage.save();
    var box = nodeEls[id];
    var bodyEl = box && box.querySelector('.node__body');
    if (bodyEl) {
      Model.NODE_COLORS.forEach(function (key) {
        bodyEl.classList.remove('node--color-' + key);
      });
      var current = Model.getColor(id);
      if (current) {
        bodyEl.classList.add('node--color-' + current);
      }
    }
  }

  // Компенсация «отрицательного» смещения контента: узлы, сдвинутые вручную
  // (data.offset → transform: translate) далеко вверх/влево, визуально уходят
  // в координаты < 0 контейнера. transform НЕ участвует в layout и НЕ создаёт
  // прокручиваемую область, а scrollLeft/scrollTop не могут быть отрицательными,
  // поэтому такие узлы становятся недостижимы. Измеряем фактические границы
  // всех узлов и, если минимум по X/Y ушёл в минус, добавляем .mm-row-middle
  // padding (реальный layout-сдвиг, увеличивающий scrollWidth/scrollHeight — в
  // отличие от ещё одного transform), возвращая весь контент в положительную
  // зону + небольшой отступ GUTTER.
  function compensateNegativeOffsets() {
    if (!container || !rowMiddleEl) {
      return;
    }
    // Сбрасываем прежнюю компенсацию, чтобы измерить естественные границы.
    rowMiddleEl.style.paddingLeft = '';
    rowMiddleEl.style.paddingTop = '';

    if (Object.keys(nodeBodyEls).length === 0) {
      return;
    }

    var GUTTER = 24; // небольшой отступ, чтобы узлы не прижимались к краю

    // Измеряет минимальные координаты всех узлов в системе контента. Учитываем
    // не только сам бокс узла, но и его всплывающие панели, уходящие ЕЩЁ
    // ДАЛЬШЕ вверх/влево за пределы бокса (node__panel--edit/--note-test —
    // выше бокса, node__panel--add-left — левее): иначе компенсация доводит
    // до GUTTER только сам бокс, а его панель (например, кнопки добавления у
    // узла, перетащенного вручную через data.offset близко к верхнему краю —
    // см. баг с "Feed-forward слой" в mindmap (3).json) всё равно остаётся в
    // отрицательной, недостижимой scroll'ом зоне и визуально пропадает.
    // Панели существуют в DOM всегда (видимость переключается CSS), поэтому
    // их геометрия корректна независимо от текущего hover/selected.
    function measureMin() {
      var cr = canvasLayoutEl.getBoundingClientRect();
      var mnX = Infinity;
      var mnY = Infinity;
      function consider(el) {
        // Скрытая (display: none) панель отдаёт нулевой rect — это не «уход в минус».
        if (!el || !el.getClientRects().length) {
          return;
        }
        var r = el.getBoundingClientRect();
        var x = r.left - cr.left;
        var y = r.top - cr.top;
        if (x < mnX) { mnX = x; }
        if (y < mnY) { mnY = y; }
      }
      Object.keys(nodeBodyEls).forEach(function (id) {
        consider(nodeBodyEls[id]);
        var box = nodeEls[id];
        if (!box) {
          return;
        }
        consider(box.querySelector('.node__panel--edit'));
        consider(box.querySelector('.node__panel--note-test'));
        consider(box.querySelector('.node__panel--add-left'));
      });
      return { x: mnX, y: mnY };
    }

    // Компенсируем ТОЛЬКО реально «ушедший в минус» контент — обычные схемы
    // (без offset или со смещениями вправо/вниз) имеют minX/minY >= 0 и не
    // получают лишних отступов. Паддинг задаётся внутри zoom-контекста
    // .mm-row-middle (CSS-свойство zoom масштабирует и padding), поэтому работаем
    // с экранными величинами и делим накопленный padding на zoom.
    //
    // Итеративно: у .mm-row-middle align-items:center — добавление paddingTop
    // смещает центрируемый контент НЕ 1:1 (часть «съедается»
    // вертикальным центрированием), поэтому доводим min до >=0 за
    // несколько проходов (быстро сходится), накапливая padding.
    var zoom = currentZoom || 1;
    var padLeft = 0;
    var padTop = 0;
    for (var pass = 0; pass < 5; pass++) {
      var mn = measureMin();
      if (!isFinite(mn.x) || !isFinite(mn.y)) {
        return;
      }
      var needMore = false;
      // Триггер — СТРОГО отрицательный min (контент вылез за 0 и недостижим),
      // чтобы не трогать обычные схемы (у них верхний/левый узел естественно
      // стоит на padding контейнера ~24px, min >= 0). Целим в GUTTER для отступа.
      if (mn.x < 0) {
        padLeft += (GUTTER - mn.x);
        rowMiddleEl.style.paddingLeft = (padLeft / zoom) + 'px';
        needMore = true;
      }
      if (mn.y < 0) {
        padTop += (GUTTER - mn.y);
        rowMiddleEl.style.paddingTop = (padTop / zoom) + 'px';
        needMore = true;
      }
      if (!needMore) {
        break;
      }
    }
  }

  // Откладываем пересчёт координат коннекторов на следующий кадр, чтобы
  // браузер успел применить flex-layout и getBoundingClientRect() вернул
  // актуальные координаты.
  //
  // ВАЖНО: если обновление уже запланировано — НЕ отменяем и не
  // перезапускаем его (было так раньше: cancelAnimationFrame + новый rAF).
  // При частых повторных вызовах за короткое время (например, быстрая
  // прокрутка колесом с Ctrl — несколько wheel-событий подряд меняют зум
  // быстрее, чем успевают отработать 2 кадра) такой "debounce" постоянно
  // откладывал выполнение на ещё 2 кадра вперёд и при определённом стечении
  // обстоятельств (в частности — throttling rAF в фоновой/неактивной
  // вкладке) последний запланированный вызов вовсе не срабатывал: линии
  // коннекторов застывали с координатами ОДНОГО из промежуточных состояний
  // зума (обычно предпоследнего) и больше никогда не обновлялись — узлы
  // визуально двигались (CSS zoom/flex-layout пересчитывался браузером
  // как обычно), а прямые линии коннекторов — нет, пока пользователь не
  // triggered zoom ещё раз. Ниже — throttle вместо debounce: НЕ отменяем
  // уже запланированный вызов, просто не добавляем второй; он гарантированно
  // сработает в течение ближайших ~2 кадров и на момент срабатывания
  // прочитает АКТУАЛЬНЫЕ (getBoundingClientRect на момент вызова, а не
  // закэшированные) координаты — то есть всегда отражает последнее
  // состояние зума/скролла, даже если триггеров было много подряд.
  function scheduleConnectorsUpdate() {
    if (connectorsRaf) {
      return;
    }
    // Двойной rAF: первый кадр гарантирует, что браузер уже применил свежий
    // flex-layout (в частности — самый первый рендер сразу после вставки
    // #mindmap-root в DOM), второй — что все синхронные layout-мутации из
    // этого же тика точно улеглись перед чтением getBoundingClientRect().
    connectorsRaf = requestAnimationFrame(function () {
      connectorsRaf = requestAnimationFrame(function () {
        connectorsRaf = null;
        renderConnectors();
        verifyConnectorsSettled(0);
      });
    });
  }

  // НЕПРЕРЫВНЫЙ (а не одноразовый, в отличие от scheduleConnectorsUpdate выше) цикл
  // пересчёта коннекторов — нужен, пока ветвь узла ВИЗУАЛЬНО движется кадр за кадром
  // (live-превью ручного перетаскивания ДО drop, см. applyLiveRepositionTransform, и
  // CSS transition FLIP-анимации ПОСЛЕ drop/reparent, см. animateBranchMove) — в эти
  // моменты позиция узла меняется НЕ через renderAll()/scheduleConnectorsUpdate, а
  // напрямую через style.transform без единого "официального" события перерисовки,
  // поэтому связи-линии, посчитанные один раз, визуально отстают от реально движущейся
  // ветви. followConnectorsRaf — id текущего requestAnimationFrame цикла (не null,
  // пока цикл активен); несколько источников движения (drag и, в редком случае быстрой
  // повторной мутации, одновременно идущая анимация) используют один и тот же цикл —
  // followConnectorsRefCount считает, сколько источников сейчас требуют пересчёта, чтобы
  // цикл не останавливался раньше времени, если он нужен более чем одному из них.
  var followConnectorsRaf = null;
  var followConnectorsRefCount = 0;

  function startConnectorsFollow() {
    followConnectorsRefCount += 1;
    if (followConnectorsRaf) {
      return; // цикл уже идёт — новый не нужен, просто увеличили счётчик выше
    }
    function tick() {
      renderConnectors();
      followConnectorsRaf = requestAnimationFrame(tick);
    }
    followConnectorsRaf = requestAnimationFrame(tick);
  }

  function stopConnectorsFollow() {
    followConnectorsRefCount = Math.max(0, followConnectorsRefCount - 1);
    if (followConnectorsRefCount > 0) {
      return; // другой источник движения всё ещё активен — цикл не останавливаем
    }
    if (followConnectorsRaf) {
      cancelAnimationFrame(followConnectorsRaf);
      followConnectorsRaf = null;
    }
    // Финальный точный пересчёт после остановки цикла — на случай, если последний tick()
    // уже запланированный кадр не успел сработать до cancelAnimationFrame.
    renderConnectors();
  }

  // Подстраховка сверх двойного rAF (воспроизводится в Chrome, не
  // воспроизводится в Firefox): у узла со смещением (data.offset) позиция
  // задаётся через CSS transform на .mm-node-wrap. При быстрых повторных
  // сменах zoom (например, туда-обратно колесом с Ctrl) Chrome иногда ещё
  // несколько кадров ПОСЛЕ уже применённого нового zoom продолжает отдавать
  // из getBoundingClientRect() для такого узла позицию, посчитанную как бы
  // для ПРЕДЫДУЩЕГО zoom (задержка именно на composited-transform слое —
  // обычный flex/zoom-layout у getBoundingClientRect() всегда синхронный и
  // верный). Из-за этого renderConnectors() выше мог отрисовать линию по
  // ещё неактуальным координатам, и, поскольку линии — статичные значения
  // (не пересчитываются сами по себе), она застывала неверной насовсем.
  // Вместо того чтобы гадать, сколько кадров "достаточно", сверяем позиции
  // смещённых узлов на следующем кадре: если они ещё отличаются от того,
  // что было мгновение назад — измерения ещё "доезжают", перерисовываем
  // коннекторы заново и проверяем снова (не более MAX_SETTLE_ATTEMPTS раз,
  // чтобы гарантированно не зациклиться).
  var MAX_SETTLE_ATTEMPTS = 8;
  // Пока идёт проверка (см. verifyConnectorsSettled) — true. Используется
  // renderConnectors(), чтобы на это время СКРЫВАТЬ (не рисовать видимо)
  // смещённые узлы и их коннекторы вместо того, чтобы показывать их
  // "прыжок" от неверной промежуточной позиции к верной — см.
  // beginConnectorsSettle/endConnectorsSettle/setOffsetNodesHidden ниже.
  var connectorsSettling = false;

  // Очередь одноразовых колбэков, ждущих завершения текущей стабилизации
  // геометрии (connectorsSettling) — см. whenGeometrySettled.
  var settledCallbacks = [];

  function hasOffset(id) {
    var node = Model.getNode(id);
    var offset = node && node.data && node.data.offset;
    return !!(offset && (offset.dx || offset.dy));
  }

  // hasOffset(id) проверяет только сам узел — этого достаточно для узлов
  // (см. setOffsetNodesHidden: скрытие через visibility на .mm-node-wrap
  // наследуется всеми вложенными потомками автоматически, DOM есть DOM).
  // Но коннекторы — ОТДЕЛЬНЫЕ SVG-элементы в другой части дерева (сам
  // .mm-connectors — сосед узлов, а не их потомок), поэтому такое
  // наследование на них не действует. Если у узла нет СВОЕГО смещения, но
  // он вложен внутри ветки смещённого предка (чей transform ещё "не
  // доехал" после смены zoom), сам узел визуально смещается вместе с
  // предком (обычный layout/nesting), а его коннекторы — нет, если не
  // проверить всю цепочку родителей. hasOffsetInChain(id) идёт вверх по
  // parentId и считает узел смещённым, если смещение есть у него самого
  // или у ЛЮБОГО его предка.
  function hasOffsetInChain(id) {
    var current = id;
    while (current) {
      if (hasOffset(current)) {
        return true;
      }
      var node = Model.getNode(current);
      current = node ? node.parentId : null;
    }
    return false;
  }

  function offsetNodesFingerprint() {
    var parts = [];
    Object.keys(nodeBodyEls).forEach(function (id) {
      if (!hasOffset(id)) {
        return;
      }
      var r = nodeBodyEls[id].getBoundingClientRect();
      parts.push(id + ':' + r.left.toFixed(1) + ',' + r.top.toFixed(1));
    });
    return parts.join('|');
  }

  // Скрывает (visibility:hidden — без схлопывания layout, чтобы не сбить
  // измерения соседей) .mm-node-wrap смещённых узлов на время "доезда"
  // измерений после смены zoom (см. комментарий у verifyConnectorsSettled
  // ниже). Их коннекторы скрывает сам renderConnectors() (см. ниже) — он
  // проверяет connectorsSettling при отрисовке каждой линии.
  //
  // ПРИНУДИТЕЛЬНО: пишем visibility и transition через ИНЛАЙН-СТИЛЬ (а не
  // CSS-класс) — это гарантированно перебивает любое другое правило
  // (специфичность инлайн-стиля максимальна) и применяется немедленно, без
  // допущений о порядке разбора стилей. transition:none на время скрытия —
  // отдельная подстраховка: .mm-node-wrap--offset анимирует transform 120мс
  // (см. layout.css, нужно для плавности при ручном перетаскивании); если
  // при смене zoom тоже запускается такой переход, обычное сравнение
  // getBoundingClientRect() в verifyConnectorsSettled может решить, что
  // позиция "устоялась", уже когда layout посчитал финальное значение, но
  // ДО того как реально доиграется 120-мс визуальный переход — тогда узел
  // раскрывается ПРЯМО ПОСЕРЕДИНЕ анимации, и пользователь всё равно видит
  // "доезд". transition:none на время скрытия убирает саму возможность
  // такого — раскрытие всегда мгновенный снап на уже верную позицию.
  function setOffsetNodesHidden(hidden) {
    Object.keys(nodeEls).forEach(function (id) {
      if (!hasOffset(id)) {
        return;
      }
      var wrap = nodeEls[id] && nodeEls[id].parentElement;
      if (!wrap || !wrap.classList.contains('mm-node-wrap')) {
        return;
      }
      wrap.style.visibility = hidden ? 'hidden' : '';
      wrap.style.transition = hidden ? 'none' : '';
    });
  }

  // Начать "затишье": вызывается ТОЛЬКО из setZoom() (не из resize/scroll/
  // renderAll — там позиции смещённых узлов не "прыгают", прятать нечего),
  // синхронно, ДО первой отрисовки коннекторов на новом zoom — чтобы
  // пользователь вообще не увидел неверный промежуточный кадр.
  function beginConnectorsSettle() {
    if (!offsetNodesFingerprint()) {
      return; // в схеме нет смещённых узлов — незачем прятать
    }
    connectorsSettling = true;
    setOffsetNodesHidden(true);
  }

  function endConnectorsSettle() {
    if (!connectorsSettling) {
      return;
    }
    connectorsSettling = false;
    setOffsetNodesHidden(false);
    updatePanGeometry();
    renderConnectors(); // перерисовать: коннекторы смещённых узлов теперь видимы
    flushSettledCallbacks();
  }

  function flushSettledCallbacks() {
    var callbacks = settledCallbacks;
    settledCallbacks = [];
    callbacks.forEach(function (fn) {
      try { fn(); } catch (e) { /* не даём одному коллбэку сломать остальные */ }
    });
  }

  // Вызывает callback когда геометрия дерева точно устоялась (см. beginConnectorsSettle/
  // verifyConnectorsSettled — после setZoom() на схемах с ручным data.offset позиция
  // смещённых узлов — а значит, и scrollWidth/scrollHeight контейнера — досчитывается
  // асинхронно в течение нескольких кадров). Если стабилизация сейчас НЕ идёт
  // (connectorsSettling === false — нет смещённых узлов или зум не менялся) — вызывается
  // СИНХРОННО, сразу. Используется Pan.restore(), чтобы не восстанавливать
  // scrollLeft/scrollTop до того, как maxScrollLeft/maxScrollTop достигнут финального значения.
  function whenGeometrySettled(callback) {
    if (typeof callback !== 'function') {
      return;
    }
    if (!connectorsSettling) {
      callback();
      return;
    }
    settledCallbacks.push(callback);
  }

  // Подстраховка сверх двойного rAF (воспроизводится в Chrome, не
  // воспроизводится в Firefox): у узла со смещением (data.offset) позиция
  // задаётся через CSS transform на .mm-node-wrap. При быстрых повторных
  // сменах zoom (например, туда-обратно колесом с Ctrl) Chrome иногда ещё
  // несколько кадров ПОСЛЕ уже применённого нового zoom продолжает отдавать
  // из getBoundingClientRect() для такого узла позицию, посчитанную как бы
  // для ПРЕДЫДУЩЕГО zoom (задержка именно на composited-transform слое —
  // обычный flex/zoom-layout у getBoundingClientRect() всегда синхронный и
  // верный). Пока это не улеглось, смещённые узлы и их коннекторы скрыты
  // (см. beginConnectorsSettle) — так пользователь видит либо верную
  // финальную позицию, либо ничего, но никогда неверный промежуточный
  // "прыжок". Сверяем позиции смещённых узлов на следующем кадре: если они
  // ещё отличаются от того, что было мгновение назад — измерения ещё
  // "доезжают", перерисовываем коннекторы заново (по-прежнему скрытыми) и
  // проверяем снова (не более MAX_SETTLE_ATTEMPTS раз, чтобы гарантированно
  // не зациклиться и не оставить узлы скрытыми навсегда); как только позиции
  // стабилизировались (или попытки исчерпаны) — раскрываем.
  function verifyConnectorsSettled(attempt) {
    var before = offsetNodesFingerprint();
    if (!before) {
      return; // в схеме нет узлов со смещением — баг неприменим, нечего проверять
    }
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        var after = offsetNodesFingerprint();
        if (after !== before && attempt < MAX_SETTLE_ATTEMPTS) {
          renderConnectors();
          verifyConnectorsSettled(attempt + 1);
          return;
        }
        renderConnectors();
        endConnectorsSettle();
      });
    });
  }

  // Пересчитывает и перерисовывает все линии-коннекторы между узлами и их
  // родителями поверх текущего DOM (SVG-оверлей .mm-connectors).
  function renderConnectors() {
    if (!container) {
      return;
    }
    var svg = container.querySelector('.mm-connectors');
    if (!svg) {
      return;
    }

    svg.innerHTML = '';
    var canvasRect = canvasEl.getBoundingClientRect();

    function toContentX(clientX) {
      return clientX - canvasRect.left;
    }
    function toContentY(clientY) {
      return clientY - canvasRect.top;
    }

    Object.keys(nodeEls).forEach(function (id) {
      var node = Model.getNode(id);
      if (!node || !node.parentId) {
        return; // у root нет родителя — линию рисовать не от чего
      }
      // Коннекторы привязываем к видимому боксу (.node__body), а не к внешнему
      // .node, который может включать комментарий под боксом и исказить
      // точку присоединения линии.
      var parentBox = nodeBodyEls[node.parentId];
      var childBox = nodeBodyEls[id];
      if (!parentBox || !childBox) {
        return;
      }

      var direction = Model.getDirection(id) || 'right';
      var p = parentBox.getBoundingClientRect();
      var c = childBox.getBoundingClientRect();

      // Координаты пересчитываем относительно контента контейнера (не
      // видимой области), соединяя ближний к родителю край с ближним к
      // ребёнку краем.
      var x1, y1, x2, y2;
      if (direction === 'right') {
        x1 = toContentX(p.right);
        y1 = toContentY(p.top + p.height / 2);
        x2 = toContentX(c.left);
        y2 = toContentY(c.top + c.height / 2);
      } else if (direction === 'left') {
        x1 = toContentX(p.left);
        y1 = toContentY(p.top + p.height / 2);
        x2 = toContentX(c.right);
        y2 = toContentY(c.top + c.height / 2);
      } else if (direction === 'up') {
        x1 = toContentX(p.left + p.width / 2);
        y1 = toContentY(p.top);
        x2 = toContentX(c.left + c.width / 2);
        y2 = toContentY(c.bottom);
      } else { // down
        x1 = toContentX(p.left + p.width / 2);
        y1 = toContentY(p.bottom);
        x2 = toContentX(c.left + c.width / 2);
        y2 = toContentY(c.top);
      }

      var line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', x1);
      line.setAttribute('y1', y1);
      line.setAttribute('x2', x2);
      line.setAttribute('y2', y2);
      line.setAttribute('class', 'mm-connector-line');
      // Пока идёт "затишье" после смены zoom (см. connectorsSettling) —
      // принудительно прячем коннектор инлайн-стилем (см. комментарий у
      // setOffsetNodesHidden про инлайн вместо класса), если ЛЮБОЙ из его
      // концов — сам смещённый узел ИЛИ вложен в ветку смещённого предка
      // (hasOffsetInChain, а не hasOffset: сам узел в таком случае визуально
      // "едет" вместе с предком благодаря обычному DOM-вложению, но линия —
      // отдельный SVG-элемент вне этого поддерева и так не защищена).
      // Координаты этого конца ещё могут "доехать" до финальных (см.
      // verifyConnectorsSettled), и без этого пользователь видел бы, как
      // линия дёргается вслед за прыгающим узлом.
      if (connectorsSettling && (hasOffsetInChain(id) || hasOffsetInChain(node.parentId))) {
        line.style.visibility = 'hidden';
      }
      svg.appendChild(line);
    });
  }

  var ZOOM_MIN = 0.2;
  var ZOOM_MAX = 3.0;

  // Устанавливает масштаб схемы (клампит в [ZOOM_MIN, ZOOM_MAX]), применяет его
  // к .mm-row-middle через CSS zoom и пересчитывает SVG-связи (ResizeObserver
  // на #mindmap-root не сработает — размер самого контейнера не меняется).
  // Возвращает фактически применённый (склампленный) масштаб.
  function setZoom(z) {
    var clamped = z;
    if (!isFinite(clamped)) { clamped = 1; }
    if (clamped < ZOOM_MIN) { clamped = ZOOM_MIN; }
    if (clamped > ZOOM_MAX) { clamped = ZOOM_MAX; }
    currentZoom = clamped;
    // Прячем смещённые узлы ДО применения нового zoom (а не после) — на
    // случай, если браузер решит отрисовать кадр между сменой style.zoom и
    // скрытием (в теории обе мутации попадают в один синхронный таск и один
    // paint, но так мы не полагаемся на это допущение: скрытое состояние
    // применяется первым и гарантированно действует уже к моменту, когда
    // zoom меняется). См. beginConnectorsSettle/verifyConnectorsSettled.
    beginConnectorsSettle();
    if (rowMiddleEl) {
      rowMiddleEl.style.zoom = clamped;
    }
    updatePanGeometry();
    scheduleConnectorsUpdate();
    if (onZoomChange) {
      onZoomChange(clamped);
    }
    return clamped;
  }

  function getZoom() {
    return currentZoom;
  }

  return {
    init: init,
    renderAll: renderAll,
    getSelectedId: getSelectedId,
    selectNode: selectNode,
    refreshSelection: refreshSelection,
    moveSelection: moveSelection,
    setOnSelectionChange: setOnSelectionChange,
    setOnOpenPanelRequest: setOnOpenPanelRequest,
    setOnZoomChange: setOnZoomChange,
    addChild: addChild,
    editNode: editNode,
    deleteNode: deleteNode,
    toggleMarked: toggleMarked,
    setNodeColor: setNodeColor,
    editOrAddComment: editOrAddComment,
    resetPosition: resetPosition,
    openNotePanel: openNotePanel,
    setZoom: setZoom,
    getZoom: getZoom,
    getZoomOrigin: getZoomOrigin,
    getScrollPosition: getScrollPosition,
    setScrollPosition: setScrollPosition,
    centerScheme: centerScheme,
    centerOnNode: centerOnNode,
    collapseNode: function (id, options) { setNodeCollapsed(id, true, options); },
    expandNode: function (id, options) { setNodeCollapsed(id, false, options); },
    moveNodeOrder: moveNodeOrder,
    toggleNodeCollapsed: function (id, options) {
      setNodeCollapsed(id, !Model.isCollapsed(id, options && options.direction), options);
    },
    whenGeometrySettled: whenGeometrySettled
  };
})();
