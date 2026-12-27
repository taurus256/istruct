/*
 * help.js — встроенная справка приложения (панель #help-panel, СЛЕВА от диаграммы).
 *
 * Полностью самостоятельный независимый модуль: НЕ связан с координатором
 * общей боковой панели #side-panel (заметки/тест, см. app.js) — управляет
 * своей собственной левой панелью САМ, без участия координатора. Обе панели
 * (эта и #side-panel) могут быть открыты одновременно и переключаются
 * независимо. Кнопка тулбара — действие help_docs (см. ribbonConfig.js;
 * подсветка ставится сразу всем кнопкам с data-action="help_docs").
 *
 * Контент разделов (массив SECTIONS: { id, title, bodyHtml }) СГЕНЕРИРОВАН из
 * text.md в корне репозитория скриптом mindmap/tools/gen-help.js. НЕ редактируйте
 * его здесь вручную — правьте text.md и перезапускайте `node mindmap/tools/gen-help.js`.
 * bodyHtml — уже готовый HTML (не Markdown), поэтому Markdown.toHtml не используется.
 *
 * Не использует ES-модули — открывается через file:// обычным <script>.
 */

var Help = (function () {
  var panelEl = null;   // #help-panel
  var active = false;
  var currentSection = null; // null = оглавление, иначе id раздела

  /* BEGIN GENERATED SECTIONS — сгенерировано mindmap/tools/gen-help.js из text.md.
     НЕ РЕДАКТИРОВАТЬ ВРУЧНУЮ: правьте text.md и перезапускайте генератор. */
  var SECTIONS = [
    {
      id: 'topic-1',
      title: 'Общая информация',
      bodyHtml: '<p><strong>iStruct</strong> - приложение для структурирования информации в виде графических схем. Для генерации схем может использоваться чат практически любой нейронной сети.</p>\n<p>Совмещает редактор диаграмм и средство ведения заметок; при этом основная функция - дать возможность "разложить по полочкам" какую-либо тему в виде структурной диаграммы.</p>'
    },
    {
      id: 'topic-2',
      title: 'Работа со схемой',
      bodyHtml: '<p>Приложение позволяет организовывать информацию в виде иерархии узлов. Корневой узел один, дочерние "растут" от него в четырех направлениях.<br>Существует несколько типов узлов:</p>\n<ul><li><img class="help-article-icon" src="assets/icons/small/text.svg" alt="text.svg"> текстовый узел.  Используется чаще всего</li><li><img class="help-article-icon" src="assets/icons/small/link.svg" alt="link.svg"> ссылка. Хранит ссылку на страницу в Интернет</li><li><img class="help-article-icon" src="assets/icons/small/test.svg" alt="test.svg"> тест. Используется для хранения тестов.</li></ul>\n<p>Можно создавать узлы всех типов, редактировать - все, кроме тестового. "Наполнение" тестового узла данными производится с помощью LLM. </p>\n<p>Также к каждому узлу можно добавлять текстовый комментарий (<img class="help-article-icon" src="assets/icons/small/comment.svg" alt="comment.svg">). Ввод комментария завершается клавишей Enter, перенос строки — Shift+Enter, отмена правки — Esc.</p>\n<p class="help-article-figure"><img class="help-article-img" src="assets/images/help_node_popup.png" alt="help_node_popup.png"></p>\n<p>Панель, которая появляется при наведении мыши на узел, позволяет:</p>\n<ul><li>создать дочерний узел одного из трех типов</li><li>добавить комментарий</li><li>удалить текущий узел.</li></ul>\n<p>Также к узлам можно прикреплять заметки — для этого используется боковая панель (<img class="help-article-icon" src="assets/icons/panel.svg" alt="panel.svg">).</p>\n<p><strong>Изображения.</strong> Изображение можно вставить в текст узла из буфера обмена, перетащить файлом или добавить кнопкой «Вставить изображение»: с компьютера (до 10 МБ) либо по ссылке. Изображения с компьютера хранятся в браузере.</p>\n<p><strong>Сохранение в файл</strong> (вкладка «Схема»):</p>\n<ul><li>«Сохранить в файл» — JSON для работы с нейросетью. Изображения с компьютера в него не входят, остаются только ссылки на них; в том же браузере они покажутся снова</li><li>«Сохранить с изображениями» — файл .istruct, чтобы передать схему вместе с изображениями на другой компьютер</li><li>«Сохранить с защитой» — файл .istruct-course с изображениями, который открывается только для чтения.</li></ul>\n<p>Изображения, которые не использует ни одна схема, удаляются из браузера при первом запуске спустя сутки.</p>\n<p><strong>Сворачивание ветвей.</strong> Выделите узел с дочерними узлами и нажмите кнопку «Свернуть ветвь» (вкладка «Редактирование», группа «Свойства узла»); пока ветвь свёрнута, кнопка подсвечена, повторное нажатие разворачивает её. У корня каждая сторона сворачивается отдельно. Маркер показывает число скрытых потомков; нажмите на него, чтобы развернуть ветвь. Клавиши <em><strong>−</strong></em> и <em><strong>+</strong></em> сворачивают и разворачивают ветви выделенного узла (у корня — сразу со всех сторон). Состояние сохраняется вместе со схемой; сворачивание и разворачивание можно отменить.</p>\n<p><strong>Отображение узлов.</strong> Кнопки «Панели узлов» и «Комментарии» (вкладка «Вид», группа «Показать») скрывают и снова показывают всплывающие панели узлов и комментарии под узлами. Настройка действует для всего приложения и запоминается в браузере.</p>'
    },
    {
      id: 'topic-3',
      title: 'Горячие клавиши',
      bodyHtml: '<p><strong>Масштаб</strong></p>\n<p><em><strong>Alt + &lt;плюс&gt;</strong></em> увеличить масштаб</p>\n<p><em><strong>Alt + &lt;минус&gt;</strong></em> уменьшить масштаб</p>\n<p><em><strong>Alt + 0</strong></em> масштаб по умолчанию</p>\n<p><strong>Панели</strong></p>\n<p><em><strong>Alt + 1</strong></em> показать/скрыть левую панель (справку)</p>\n<p><em><strong>Alt + 2</strong></em> показать/скрыть правую панель (тесты/заметки)</p>\n<p><em><strong>Alt + 3</strong></em> показать/скрыть меню "ФАЙЛ"</p>\n<p><strong>Порядок узлов</strong></p>\n<p><em><strong>Ctrl + &lt;стрелка влево&gt;</strong></em> или <em><strong>Ctrl + &lt;стрелка вверх&gt;</strong></em> переместить выделенный узел вверх по порядку (меняется местами с предыдущим узлом того же уровня)</p>\n<p><em><strong>Ctrl + &lt;стрелка вправо&gt;</strong></em> или <em><strong>Ctrl + &lt;стрелка вниз&gt;</strong></em> переместить выделенный узел вниз по порядку (меняется местами со следующим узлом того же уровня)</p>\n<p><strong>Поиск</strong></p>\n<p><em><strong>Alt + F</strong></em> открыть/закрыть поиск по схеме (названия узлов, комментарии, заметки, тесты). Стрелки <em><strong>Вверх/Вниз</strong></em> — переход по результатам, <em><strong>Enter</strong></em> — перейти к результату (центрировать узел на схеме или открыть боковую панель ресурса), <em><strong>Esc</strong></em> — закрыть поиск</p>\n<p><strong>Использование мыши</strong></p>\n<p><em><strong>Ctrl + &lt;щелчок по ссылке&gt;</strong></em> переход по ссылке</p>\n<p><em><strong>Ctrl + &lt;перемещение узла поверх другого&gt;</strong></em> привязка к другому родительскому узлу</p>\n<p><em><strong>Ctrl + &lt;колесо мыши&gt;</strong></em> изменение масштаба</p>'
    },
    {
      id: 'topic-4',
      title: 'Работа с нейросетью в режиме чата',
      bodyHtml: '<p>Самый простой способ начать работать с программой - использовать чат какой-либо нейронной сети. Нужно прикрепить к сообщению чата файл описания формата DATA_FORMAT.md, после чего "попросить" нейросеть создать схему с нужными вам данными. Например для создания схемы изучения регулярных выражений языка Python можно написать:</p>\n<pre class="help-article-pre">Я передаю тебе описание формата данных Mind Map. Реализуй схему для изучения регулярных выражений с примерами на языке Python 3. Проставь ссылки на источники. Не забудь тесты.</pre>\n<p>После чего дождаться завершения вывода нейросети, скопировать сгенерированные JSON-данные в файл и загрузить его с помощью кнопки<br><img class="help-article-icon" src="assets/icons/arrow-down.svg" alt="arrow-down.svg">"Загрузить из файла".<br>Если всё прошло успешно, схема откроется для редактирования. Для запуска тестов (если такие есть), нужно выделить узел с тестом, открыть боковую панель, после чего нажать на кнопку "Начать тест". </p>\n<pre class="help-article-pre">Внимание!\nНейросети могут и любят галлюцинировать. Вполне вероятно, что созданная схема будет содержать ошибки. Используйте её как "отправную точку" для работы.</pre>'
    },
    {
      id: 'topic-5',
      title: 'О программе',
      bodyHtml: '<p>Текущая версия 0.93 beta</p>\n<p>Описание версий и анонсы будущих изменений здесь: <a class="help-inline-link" href="https://vk.ru/club241372985" target="_blank" rel="noopener">сообщество Вконтакте</a>.</p>\n<p>Код приложения <a class="help-inline-link" href="https://github.com/taurus256/istruct" target="_blank" rel="noopener">лежит на github </a> и лицензируется под Creative Commons Attribution (CC BY 4.0). Разработчик - Евгений Остапенко.</p>'
    }
  ];
  /* END GENERATED SECTIONS */

  /* ============================ Инициализация ============================ */

  function init() {
    panelEl = document.getElementById('help-panel');

    if (panelEl) {
      panelEl.addEventListener('click', onPanelClick);
    }
  }

  // Подсветка кнопок-триггеров ("Справка") — ищем по data-action, а не по
  // DOM id: одна и та же кнопка-действие может стоять в нескольких местах
  // ribbon'а (см. ribbonConfig.js).
  function syncButtons(isOpen) {
    var btns = document.querySelectorAll('[data-action="help_docs"]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('ribbon-btn--selected', !!isOpen);
    }
  }

  /* ============================ Открытие/закрытие ========================= */

  function toggle() {
    if (active) {
      close();
    } else {
      open();
    }
  }

  function open() {
    if (active) {
      return;
    }
    active = true;
    currentSection = null; // всегда начинаем с оглавления
    if (panelEl) {
      panelEl.hidden = false;
    }
    syncButtons(true);
    renderIndex();
  }

  function close() {
    if (!active) {
      return;
    }
    active = false;
    if (panelEl) {
      panelEl.hidden = true;
    }
    syncButtons(false);
  }

  function isActive() {
    return active;
  }

  /* ============================ Рендер ==================================== */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function headerHtml(title, showBack) {
    // Кнопка ✕ и коробка кнопки «назад» — по эталону правой панели
    // (.notes-panel__close): иконка вместо текстового глифа, см. layout.css.
    var backBtn = showBack
      ? '<button type="button" class="help-panel__back" data-action="back" title="К оглавлению"><img src="assets/icons/small/chevron-left.svg" alt=""></button>'
      : '';
    return '' +
      '<div class="side-view__header">' +
        backBtn +
        '<span class="side-view__glyph"><img src="assets/icons/book.svg" alt=""></span>' +
        '<span class="side-view__title">' + esc(title) + '</span>' +
        '<button type="button" class="help-panel__close" data-action="close" title="Закрыть панель"><img src="assets/icons/notes-close.svg" alt=""></button>' +
      '</div>';
  }

  function renderIndex() {
    if (!panelEl) {
      return;
    }
    var cardsHtml = SECTIONS.map(function (s) {
      return '<button type="button" class="help-card" data-action="open-section" data-section="' + s.id + '">' +
        '<span class="help-card__title">' + esc(s.title) + '</span>' +
        '<span class="help-card__arrow"><img src="assets/icons/small/chevron-right.svg" alt=""></span>' +
      '</button>';
    }).join('');

    var filesHtml = '' +
      '<a class="help-file-card" href="DATA_FORMAT.md" download>' +
        '<svg class="help-file-card__icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
          '<path d="M12 4.9992V19.0008M4.99921 12L12 19.0008L19.0008 12" stroke="currentColor" stroke-linecap="round"/>' +
        '</svg>' +
        '<span class="help-file-card__text">' +
          '<span class="help-file-card__title">DATA_FORMAT.md</span>' +
          '<span class="help-file-card__desc">Описание формата данных для передачи нейросети</span>' +
        '</span>' +
      '</a>';

    panelEl.innerHTML =
      headerHtml('Справка', false) +
      '<div class="test-body">' +
        '<div class="help-card-list">' + cardsHtml + '</div>' +
        '<div class="help-card-list help-card-list--files">' + filesHtml + '</div>' +
      '</div>';
    currentSection = null;
  }

  function renderSection(id) {
    var section = SECTIONS.filter(function (s) { return s.id === id; })[0];
    if (!section) {
      renderIndex();
      return;
    }
    // Заголовок раздела показывает шапка панели (.side-view__title) — в теле
    // его не дублируем.
    panelEl.innerHTML =
      headerHtml(section.title, true) +
      '<div class="test-body">' +
        '<div class="help-article-body">' + section.bodyHtml + '</div>' +
      '</div>';
    currentSection = id;
  }

  /* ============================ Клики ====================================== */

  function onPanelClick(e) {
    var actionEl = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!actionEl) {
      return; // клики по <a download> и т.п. не перехватываем — работают штатно
    }
    var action = actionEl.getAttribute('data-action');
    if (action === 'close') {
      close();
    } else if (action === 'back') {
      renderIndex();
    } else if (action === 'open-section') {
      renderSection(actionEl.getAttribute('data-section'));
    }
  }

  return {
    init: init,
    open: open,
    toggle: toggle,
    isActive: isActive
  };
})();
