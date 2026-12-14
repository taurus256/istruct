/*
 * pan.js — панорамирование (pan) видимой области дерева перетаскиванием
 * пустого фона контейнера #mindmap-root левой кнопкой мыши, как в
 * графических редакторах/картах ("drag to pan").
 *
 * Использует координаты Render без дополнительных полей канвы, чтобы
 * сохранённая позиция не зависела от размера прокручиваемой области.
 */

var Pan = (function () {
  var container = null;
  var panning = false;
  var moved = false; // отличаем настоящий drag от простого клика без движения
  var startX = 0;
  var startY = 0;

  // Порог в пикселях, после которого движение мыши считается "перетаскиванием"
  // (а не дрожанием руки во время обычного клика).
  var DRAG_THRESHOLD = 3;

  function init(rootContainer) {
    container = rootContainer;

    container.addEventListener('mousedown', onMouseDown);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }

  function onMouseDown(e) {
    if (e.button !== 0) {
      return; // только левая кнопка мыши
    }
    // Клик по узлу (или по чему-то внутри узла — тексту, кнопкам тулбара) —
    // это не панорамирование, обычное взаимодействие с узлом.
    if (e.target.closest && e.target.closest('.node')) {
      return;
    }

    // Подавляем нативное поведение браузера, запускаемое тем же mousedown
    // (drag-выделение текста на фоне контейнера). Без этого браузер начинает
    // собственное text-selection-drag, а при выходе курсора мыши за пределы
    // окна включается встроенный auto-scroll-при-выделении — он работает по
    // своим правилам (через внутренний таймер браузера, не через наши
    // mousemove) и визуально выглядит как панорамирование в обратную сторону,
    // упирающееся в предельные значения scrollLeft/scrollTop.
    e.preventDefault();

    panning = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
  }

  function onMouseMove(e) {
    if (!panning) {
      return;
    }
    var dx = e.clientX - startX;
    var dy = e.clientY - startY;

    if (!moved && (Math.abs(dx) > DRAG_THRESHOLD || Math.abs(dy) > DRAG_THRESHOLD)) {
      moved = true;
      container.classList.add('mm-panning');
    }

    if (moved) {
      var position = Render.getScrollPosition();
      Render.setScrollPosition(position.x - dx, position.y - dy);
      startX = e.clientX;
      startY = e.clientY;
    }
  }

  // true сразу после того, как завершилось панорамирование с реальным
  // перемещением мыши (не просто клик) — на этот же tick ещё придёт click
  // от mouseup, и app.js может проверить этот флаг, чтобы не сбрасывать
  // выделение узла при обычном клике по фону после pan'а.
  var wasDragging = false;

  function onMouseUp() {
    if (!panning) {
      return;
    }
    panning = false;
    wasDragging = moved;
    moved = false;
    container.classList.remove('mm-panning');

    // Если реально было перемещение (а не просто клик по фону) —
    // сохраняем итоговую позицию панорамирования в модель данных активной
    // схемы, чтобы при следующем открытии показать ту же область. Храним в
    // координатах без запаса канвы и без учёта текущего масштаба.
    if (wasDragging) {
      save();
    }
  }

  // Запоминает текущую позицию прокрутки в активной схеме (после drag и «Центрировать»).
  function save() {
    if (typeof Storage !== 'undefined' && typeof Storage.setPan === 'function') {
      var zoom = Render.getZoom();
      var position = Render.getScrollPosition();
      Storage.setPan(position.x / zoom, position.y / zoom);
    }
  }

  function wasPanning() {
    return wasDragging;
  }

  // Защита от «зависшего» panning: если пользователь утащил курсор за
  // пределы окна браузера целиком (на другой монитор/приложение) и отпустил
  // кнопку мыши уже там, mouseup на document нашей страницы вообще не
  // произойдёт — panning остался бы true навсегда (до следующего клика).
  // При потере фокуса окна принудительно завершаем панорамирование, как
  // при обычном mouseup, но без выставления wasDragging (это не завершение
  // пользовательского действия кликом, а аварийный сброс состояния).
  function onWindowBlur() {
    if (!panning) {
      return;
    }
    panning = false;
    moved = false;
    container.classList.remove('mm-panning');
  }

  window.addEventListener('blur', onWindowBlur);

  // Вызывать после рендера и применения зума. Если позиции нет, возвращаем
  // исходный вид, а не левый верхний край расширенной канвы.
  function restore() {
    if (!container || typeof Storage === 'undefined' || typeof Storage.getPan !== 'function') {
      return;
    }
    var pan = Storage.getPan();
    function apply() {
      var zoom = Render.getZoom();
      Render.setScrollPosition(pan ? pan.x * zoom : 0, pan ? pan.y * zoom : 0);
    }

    // Ручные смещения могут досчитываться после смены зума.
    Render.whenGeometrySettled(apply);
  }

  return {
    init: init,
    wasPanning: wasPanning,
    save: save,
    restore: restore
  };
})();
