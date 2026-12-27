/*
 * markdown.js — единый конвертер Markdown → HTML (без внешних библиотек) для
 * текста узла (notes.js) и тестов (test.js), а также поиска по ним.
 *
 * Модуль намеренно поддерживает ограниченный набор конструкций:
 *   - заголовки  #.. (h1..h6)
 *   - списки     - / *  (маркированный),  N.  (нумерованный)
 *   - инлайн     **bold** / __bold__,  *italic* / _italic_,  <u>underline</u>,
 *                [текст](url),  ![alt](url)
 *   - абзацы     прочие непустые строки
 *   - блок-цитата ```...``` — только с options.quoteBlockClass (текст узла);
 *                внутри цитаты разметка не разбирается
 *
 * Экранирование HTML-спецсимволов (&<>) выполняется для «сырого» текста, поэтому
 * произвольный HTML из данных не попадает в разметку (кроме разрешённого <u>).
 *
 * Не использует ES-модули — открывается через file:// обычным <script>.
 */

var Markdown = (function () {

  // Экранирование HTML-спецсимволов для «сырого» текста.
  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // Инлайновые Markdown-конструкции внутри одной строки → HTML.
  // Порядок важен: сначала экранируем спецсимволы, затем восстанавливаем
  // разрешённый <u>, затем изображения/ссылки, затем bold/italic. Теги с адресами
  // спрятаны за плейсхолдеры: иначе «_» и «*» в URL стали бы курсивом.
  function inline(text, options) {
    var protectedTags = [];
    function protect(html) {
      protectedTags.push(html);
      return '\u0000P' + (protectedTags.length - 1) + '\u0000';
    }
    var s = escapeHtml(text);

    // Разрешённый inline-HTML <u>...</u> (в escapeHtml он стал &lt;u&gt;).
    s = s.replace(/&lt;u&gt;/g, '<u>').replace(/&lt;\/u&gt;/g, '</u>');

    // Изображения ![alt](url) — раньше ссылок, т.к. синтаксис пересекается.
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, function (m, alt, url) {
      return protect(Images.html(alt, url));
    });
    // Ссылки [text](url)
    s = s.replace(/\[([^\]]*)\]\(([^)]+)\)/g, function (m, txt, url) {
      // Ссылка в тексте узла открывается кликом (обработчик в notes.js), поэтому
      // атрибуты открытия в новой вкладке ей не нужны.
      var target = options && options.openLinksInNewTab ? ' target="_blank" rel="noopener"' : '';
      return protect('<a href="' + url + '"' + target + '>') + txt + '</a>';
    });

    // Полужирный **x** или __x__
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    // Курсив *x* или _x_. Подчёркивание — только вне слова: this_is_a_string
    // не курсив, иначе символ «_» превращался бы в форматирование.
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    s = s.replace(/(^|[^\w])_([^_]+)_(?![\w])/g, '$1<em>$2</em>');

    return s.replace(/\u0000P(\d+)\u0000/g, function (m, index) {
      return protectedTags[index];
    });
  }

  // Markdown → HTML. Построчно: заголовки, списки в <ul>/<ol>, прочие
  // непустые строки — в <p>. Пустые строки разделяют блоки.
  // options.quoteBlockClass — класс CSS для блок-цитат ```...```, см. шапку файла.
  function toHtml(md, options) {
    var lines = String(md == null ? '' : md).replace(/\r\n/g, '\n').split('\n');
    var html = [];
    var listType = null; // 'ul' | 'ol' | null
    var inCodeFence = false;
    var codeFenceLines = [];
    var quoteBlockClass = options && options.quoteBlockClass;

    function closeList() {
      if (listType) {
        html.push('</' + listType + '>');
        listType = null;
      }
    }

    // Рендерит накопленные строки цитаты без инлайн-markdown, экранированными,
    // с <br> вместо переносов строк (это единый <div>, не отдельные <p> на каждую строку).
    function flushCodeFence() {
      var escaped = codeFenceLines.map(escapeHtml).join('<br>');
      html.push('<div class="' + quoteBlockClass + '">' + escaped + '</div>');
      codeFenceLines = [];
    }

    lines.forEach(function (line) {
      // После открывающих ``` может идти название языка (```python, ```js и т.п.) —
      // оно допускается регулярным выражением, но игнорируется (подсветки синтаксиса нет).
      if (quoteBlockClass && /^\s*```\s*\S*\s*$/.test(line)) {
        if (inCodeFence) {
          flushCodeFence();
          inCodeFence = false;
        } else {
          closeList(); // не оставляем открытый список перед цитатой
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
        html.push('<h' + level + '>' + inline(headingMatch[2], options) + '</h' + level + '>');
      } else if (ulMatch) {
        if (listType !== 'ul') { closeList(); html.push('<ul>'); listType = 'ul'; }
        html.push('<li>' + inline(ulMatch[1], options) + '</li>');
      } else if (olMatch) {
        if (listType !== 'ol') { closeList(); html.push('<ol>'); listType = 'ol'; }
        html.push('<li>' + inline(olMatch[1], options) + '</li>');
      } else if (line.trim() === '') {
        closeList();
      } else {
        closeList();
        html.push('<p>' + inline(line, options) + '</p>');
      }
    });
    closeList();
    // Цитата не закрыта до конца документа — всё равно рендерим накопленное.
    if (inCodeFence) {
      flushCodeFence();
    }

    return html.join('');
  }

  // Markdown → простой текст (для компактного отображения, напр. в блоке
  // «Wrong Answers»): снимаем разметку, оставляя человекочитаемый текст.
  function toPlainText(md) {
    var s = String(md == null ? '' : md).replace(/\r\n/g, '\n');
    s = s.replace(/^\s*#{1,6}\s+/gm, '');          // заголовки
    s = s.replace(/^\s*[-*]\s+/gm, '');            // маркеры списков
    s = s.replace(/^\s*\d+\.\s+/gm, '');           // нумерация списков
    s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '$1'); // изображения → alt
    s = s.replace(/\[([^\]]*)\]\(([^)]+)\)/g, '$1');  // ссылки → текст
    s = s.replace(/<\/?u>/g, '');                  // <u>
    s = s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1'); // bold
    s = s.replace(/\*([^*]+)\*/g, '$1');                             // *курсив*
    s = s.replace(/(^|[^\w])_([^_]+)_(?![\w])/g, '$1$2');            // _курсив_, не внутри слова
    s = s.replace(/\n+/g, ' ').trim();
    return s;
  }

  return {
    toHtml: toHtml,
    toPlainText: toPlainText
  };
})();
