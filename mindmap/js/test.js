/*
 * test.js — прохождение тестов в боковой панели (вью #test-view внутри #side-panel).
 *
 * Показывается координатором (app.js), когда открыта боковая панель и выделен
 * узел типа 'test'. Отвечает за 4 экрана и логику попытки:
 *   - «нет теста»      — у узла нет data.test;
 *   - «результат»      — есть data.test и сохранённый data.testResult (последняя попытка);
 *   - «старт/intro»    — есть data.test, результата нет;
 *   - «вопрос»         — во время активной попытки.
 *
 * Определение теста (data.test) и результат (data.testResult) — см. model.js / storage.js.
 * Промежуточное состояние попытки НЕ сохраняется в модель: результат пишется
 * ТОЛЬКО при завершении (finish) или прерывании (abort).
 *
 * Не использует ES-модули — открывается через file:// обычным <script>.
 */

var TestPanel = (function () {
  var viewEl = null;         // #test-view

  // Текущий показываемый узел (не обязательно с активной попыткой).
  var currentNodeId = null;

  // Состояние активной попытки (в памяти). startTime != null → попытка идёт.
  var attempt = null; // { nodeId, test, questions, answers:{qid:Set}, index, startTime }

  // Координатор просит закрыть панель (кнопка ✕ в шапке вью).
  var onCloseRequest = null;
  function setOnCloseRequest(fn) {
    onCloseRequest = (typeof fn === 'function') ? fn : null;
  }

  /* ============================ Инициализация ============================ */

  function init() {
    viewEl = document.getElementById('test-view');
    // Внутренние команды вью (close/prev/next, выбор варианта) — делегированием
    // по data-action; кнопки футера (действия test_*) идут через ActionManager.
    if (viewEl) {
      viewEl.addEventListener('click', onViewClick);
    }
    ActionManager.registerAll({
      test_start: function () {
        startAttempt(currentNodeId);
      },
      test_submit: function () {
        if (!attempt) { return; }
        if (attempt.index < attempt.questions.length - 1) {
          attempt.index += 1;
          renderQuestion();
        } else {
          finalize('finished'); // последний вопрос → завершение
        }
      },
      test_finish: function () {
        if (attempt) { finalize('finished'); } // ранний конец: неотвеченные = неверные
      },
      test_return: function () {
        // Результат остаётся сохранённым; показываем стартовый экран.
        renderIntro(currentNodeId);
      },
      test_retry: function () {
        startAttempt(currentNodeId);
      }
    });
  }

  /* ============================ Показ вью ================================ */

  // Вызывается координатором при показе тест-вью для узла id.
  function show(nodeId) {
    // Если переключились на другой узел во время активной попытки — прерывание.
    if (attempt && attempt.nodeId !== nodeId) {
      abortIfActive();
    }
    currentNodeId = nodeId;

    if (nodeId == null || !Model.getNode(nodeId)) {
      renderEmpty(null);
      return;
    }

    // Если для этого узла уже идёт попытка — продолжаем показывать вопрос.
    if (attempt && attempt.nodeId === nodeId) {
      renderQuestion();
      return;
    }

    if (!Model.hasTest(nodeId)) {
      renderEmpty(nodeId);
      return;
    }

    // Открытие узла (в т.ч. повторное) всегда показывает стартовый экран —
    // он же отражает статус последнего прохождения (см. introStatusHtml). Экран
    // «Результаты теста» с разбором ошибок показывается только сразу
    // после завершения попытки (см. finalize()), а не при обычном показе.
    renderIntro(nodeId);
  }

  // Прерывание активной попытки: посчитать промежуточный результат, сохранить
  // со status='aborted'. Вызывается координатором перед закрытием панели или
  // сменой узла. Безопасно вызывать всегда — no-op, если попытки нет.
  function abortIfActive() {
    if (!attempt || attempt.startTime == null) {
      return;
    }
    finalize('aborted');
  }

  /* ======================= Заголовок узла / утилиты ===================== */

  function nodeTitle(nodeId) {
    var test = Model.getTest(nodeId);
    if (test && test.title) {
      return test.title;
    }
    var node = Model.getNode(nodeId);
    return node ? node.text : '';
  }

  function headerTitle(nodeId) {
    var node = nodeId != null ? Model.getNode(nodeId) : null;
    return node ? node.text : 'ТЕСТ';
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function md(s) {
    return (typeof Markdown !== 'undefined') ? Markdown.toHtml(s) : esc(s);
  }

  function mdInline(s) {
    // Для вариантов/коротких строк: рендерим Markdown, но убираем внешний <p>,
    // чтобы текст оставался инлайновым внутри карточки варианта.
    var html = md(s);
    return html.replace(/^<p>/, '').replace(/<\/p>$/, '');
  }

  // Русское склонение слова «вопрос» по числу: 1 вопрос, 2 вопроса, 5 вопросов.
  function pluralQuestions(n) {
    var d = n % 10;
    var dd = n % 100;
    var word = (d === 1 && dd !== 11) ? 'вопрос'
      : (d >= 2 && d <= 4 && (dd < 10 || dd >= 20)) ? 'вопроса'
      : 'вопросов';
    return n + ' ' + word;
  }

  // Общая шапка вью: зелёный глиф >?, заголовок, кнопка закрытия.
  function headerHtml(title) {
    return '' +
      '<div class="side-view__header">' +
        '<span class="side-view__glyph">&gt;?</span>' +
        '<span class="side-view__title">' + esc(title) + '</span>' +
        '<button type="button" class="side-view__close" data-action="close" title="Закрыть панель">✕</button>' +
      '</div>';
  }

  /* ============================ Экран «нет теста» ======================= */

  function renderEmpty(nodeId) {
    var title = (nodeId != null) ? nodeTitle(nodeId) : '';
    viewEl.innerHTML =
      headerHtml(headerTitle(nodeId)) +
      '<div class="test-body">' +
        '<div class="test-node-title">' + esc(title) + '</div>' +
        '<div class="test-divider"></div>' +
        '<div class="test-empty">Тест отсутствует</div>' +
      '</div>';
  }

  /* ============================ Экран «старт» =========================== */

  function estimatedMinutes(test) {
    if (test.estimatedMinutes != null && !isNaN(test.estimatedMinutes)) {
      return test.estimatedMinutes;
    }
    return Math.max(1, Math.round(test.questions.length * 1.5));
  }

  function renderIntro(nodeId) {
    var test = Model.getTest(nodeId);
    var n = test.questions.length;
    var mins = estimatedMinutes(test);
    var threshold = test.passThreshold;

    viewEl.innerHTML =
      headerHtml(headerTitle(nodeId)) +
      '<div class="test-body">' +
        '<div class="test-node-title">' + esc(nodeTitle(nodeId)) + '</div>' +
        '<div class="test-divider"></div>' +
        (test.description
          ? '<div class="test-desc">' + md(test.description) + '</div>'
          : '') +
        '<div class="test-info-cards">' +
          infoCard('list', pluralQuestions(n)) +
          infoCard('clock', '~' + mins + ' минут') +
          infoCard('check', 'нужно набрать ' + threshold + '%') +
        '</div>' +
        introStatusHtml(nodeId) +
      '</div>' +
      '<div class="test-footer"></div>';
    // Кнопки футера — декларативно, см. ButtonPanels.testIntro/buttonPanel.js.
    viewEl.querySelector('.test-footer').appendChild(ButtonPanel.render(ButtonPanels.testIntro));
  }

  // Статус предыдущего прохождения на стартовом экране: если есть сохранённый
  // результат (пройден/не пройден/прерван) — показываем его; иначе — плейсхолдер
  // «тест не запускался». Статус всегда от только от последнего прохождения (история не хранится).
  function introStatusHtml(nodeId) {
    var result = Model.getTestResult(nodeId);
    if (!result) {
      return '<div class="test-intro-not-started">Тест не запускался</div>';
    }
    var passed = result.passed;
    return '' +
      '<div class="test-intro-status">' +
        '<div class="test-intro-status__title' + (passed ? ' test-intro-status__title--pass' : ' test-intro-status__title--fail') + '">' +
          (passed ? 'Тест пройден' : 'Тест не пройден') +
        '</div>' +
        '<div class="test-intro-status__detail">' +
          result.correctCount + '/' + result.totalCount + ' правильных (' + result.scorePercent + '%)' +
        '</div>' +
      '</div>';
  }

  function infoCard(icon, text) {
    var glyph = icon === 'list'
      ? '<span class="test-info-card__glyph"><img src="assets/icons/small/list-ordered.svg" alt=""></span>'
      : icon === 'clock'
      ? '<span class="test-info-card__glyph"><img src="assets/icons/small/clock.svg" alt=""></span>'
      : '<span class="test-info-card__glyph"><img src="assets/icons/small/check_blue.svg" alt=""></span>';
    return '<div class="test-info-card">' + glyph +
      '<span class="test-info-card__text">' + esc(text) + '</span></div>';
  }

  /* ============================ Экран «вопрос» ========================== */

  function startAttempt(nodeId) {
    var test = Model.getTest(nodeId);
    var answers = {};
    test.questions.forEach(function (q) {
      // 'freeform' хранит одну строку (введённый текст), 'choice' (или тип
      // не задан — старые данные до version 7) — map(optionId -> true).
      answers[q.id] = (q.type === 'freeform') ? '' : {};
    });
    attempt = {
      nodeId: nodeId,
      test: test,
      questions: test.questions,
      answers: answers,     // qid -> map(optionId -> true) | string (freeform)
      index: 0,
      startTime: Date.now()
    };
    renderQuestion();
  }

  function renderQuestion() {
    var q = attempt.questions[attempt.index];
    var total = attempt.questions.length;
    var num = attempt.index + 1;
    var progress = Math.round((num / total) * 100);
    var isFreeform = q.type === 'freeform';

    var answerHtml;
    if (isFreeform) {
      var typed = attempt.answers[q.id] || '';
      answerHtml = '<textarea class="test-answer-input" placeholder="Ваш ответ">' + esc(typed) + '</textarea>';
    } else {
      var selected = attempt.answers[q.id] || {};
      var optionsHtml = q.options.map(function (opt) {
        var isSel = !!selected[opt.id];
        var boxClass = q.multiple ? 'test-choice__box--check' : 'test-choice__box--radio';
        return '' +
          '<label class="test-choice' + (isSel ? ' test-choice--selected' : '') + '" data-opt="' + esc(opt.id) + '">' +
            '<span class="test-choice__box ' + boxClass + (isSel ? ' test-choice__box--on' : '') + '"></span>' +
            '<span class="test-choice__text">' + mdInline(opt.text) + '</span>' +
          '</label>';
      }).join('');
      answerHtml = '<div class="test-choices">' + optionsHtml + '</div>';
    }

    viewEl.innerHTML =
      headerHtml(headerTitle(attempt.nodeId)) +
      '<div class="test-body">' +
        '<div class="test-node-title test-node-title--upper">' + esc(nodeTitle(attempt.nodeId)) + '</div>' +
        '<div class="test-nav">' +
          '<button type="button" class="test-nav__btn" data-action="prev"' + (num === 1 ? ' disabled' : '') + '><img src="assets/icons/small/arrow-left.svg" alt=""></button>' +
          '<span class="test-nav__label">Вопрос ' + num + ' из ' + total + '</span>' +
          '<button type="button" class="test-nav__btn" data-action="next"' + (num === total ? ' disabled' : '') + '><img src="assets/icons/small/arrow-right.svg" alt=""></button>' +
        '</div>' +
        '<div class="test-progress"><div class="test-progress__bar" style="width:' + progress + '%"></div></div>' +
        '<div class="test-question-card">' + md(q.text) + '</div>' +
        answerHtml +
      '</div>' +
      '<div class="test-footer"></div>';
    // Кнопки футера — декларативно, см. ButtonPanels.testQuestion/buttonPanel.js.
    viewEl.querySelector('.test-footer').appendChild(ButtonPanel.render(ButtonPanels.testQuestion));

    // Textarea обновляет attempt.answers напрямую по 'input', БЕЗ повторного
    // renderQuestion() — полная перерисовка на каждый символ пересоздала бы
    // DOM-элемент и сбросила фокус/позицию курсора (см. похожий textarea
    // #notes-source в notes.js — там по той же причине нет ре-рендера на ввод).
    if (isFreeform) {
      var textareaEl = viewEl.querySelector('.test-answer-input');
      textareaEl.addEventListener('input', function (e) {
        attempt.answers[q.id] = e.target.value;
      });
    }
  }

  // Переключение выбора варианта. Для single-выбора — заменяем; для multiple — тогл.
  function toggleOption(optId) {
    var q = attempt.questions[attempt.index];
    var sel = attempt.answers[q.id];
    if (q.multiple) {
      if (sel[optId]) { delete sel[optId]; } else { sel[optId] = true; }
    } else {
      var was = !!sel[optId];
      // radio: очищаем и ставим один (повторный клик снимает выбор).
      attempt.answers[q.id] = {};
      if (!was) { attempt.answers[q.id][optId] = true; }
    }
    renderQuestion();
  }

  /* =========================== Подсчёт / финал ========================== */

  // Верно ли отвечен вопрос.
  // 'choice': множество выбранных == множество correct-вариантов.
  // 'freeform': введённый текст == expectedAnswer с точностью до обрезки
  // пробелов по краям и регистра (см. DATA_FORMAT.md §4.1).
  function isQuestionCorrect(q, answer) {
    if (q.type === 'freeform') {
      var typed = String(answer || '').trim().toLowerCase();
      var expected = String(q.expectedAnswer || '').trim().toLowerCase();
      return typed !== '' && typed === expected;
    }
    var selMap = answer || {};
    var selected = Object.keys(selMap);
    var correct = q.options.filter(function (o) { return o.correct; })
      .map(function (o) { return o.id; });
    if (selected.length !== correct.length) {
      return false;
    }
    for (var i = 0; i < correct.length; i++) {
      if (!selMap[correct[i]]) {
        return false;
      }
    }
    return true;
  }

  function optionTextsByIds(q, ids) {
    var texts = q.options
      .filter(function (o) { return ids.indexOf(o.id) !== -1; })
      .map(function (o) {
        return (typeof Markdown !== 'undefined') ? Markdown.toPlainText(o.text) : String(o.text);
      });
    return texts;
  }

  // Финализация попытки: посчитать результат, сохранить в модель, показать экран.
  function finalize(status) {
    var test = attempt.test;
    var questions = attempt.questions;
    var total = questions.length;
    var correctCount = 0;
    var answeredCount = 0;
    var wrong = [];

    questions.forEach(function (q, i) {
      var answer = attempt.answers[q.id];
      var isFreeform = q.type === 'freeform';
      var answered = isFreeform
        ? String(answer || '').trim() !== ''
        : Object.keys(answer || {}).length > 0;
      if (answered) {
        answeredCount += 1;
      }
      if (isQuestionCorrect(q, answer)) {
        correctCount += 1;
      } else {
        var yourText, correctText;
        if (isFreeform) {
          var typed = String(answer || '').trim();
          yourText = typed !== '' ? typed : '—';
          correctText = String(q.expectedAnswer || '');
        } else {
          var selectedIds = Object.keys(answer || {});
          var yourTexts = optionTextsByIds(q, selectedIds);
          var correctIds = q.options.filter(function (o) { return o.correct; })
            .map(function (o) { return o.id; });
          yourText = yourTexts.length ? yourTexts.join(', ') : '—';
          correctText = optionTextsByIds(q, correctIds).join(', ');
        }
        wrong.push({
          num: i + 1, // 1-based номер вопроса — для подписи «Вопрос N:» в карточке
          questionText: (typeof Markdown !== 'undefined') ? Markdown.toPlainText(q.text) : String(q.text),
          yourText: yourText,
          correctText: correctText
        });
      }
    });

    var scorePercent = total > 0 ? Math.round((correctCount / total) * 100) : 0;
    var passed = scorePercent >= test.passThreshold;
    var elapsedMs = Date.now() - attempt.startTime;

    var result = {
      completedAt: Date.now(),
      status: (status === 'aborted') ? 'aborted' : (passed ? 'passed' : 'failed'),
      correctCount: correctCount,
      answeredCount: answeredCount,
      totalCount: total,
      scorePercent: scorePercent,
      passed: passed,
      elapsedMs: elapsedMs,
      wrong: wrong
    };

    var nodeId = attempt.nodeId;
    Model.setTestResult(nodeId, result);

    // Автоматическая отметка "Выполнен" (data.marked) — проставляется при
    // успешном прохождении (passed) и СНИМАЕТСЯ при провале повторной
    // попытки (иначе зелёная рамка годами показывала бы устаревший
    // результат); прерванная попытка (aborted) отметку не трогает. Смена
    // отметки может каскадно "завершить"/"расзавершить" предков — см.
    // Model.recomputeAncestorMarks.
    var marksChanged = false;
    if (status !== 'aborted') {
      var testNode = Model.getNode(nodeId);
      if (Model.isMarked(nodeId) !== passed) {
        Model.setMarked(nodeId, passed);
        marksChanged = true;
      }
      if (testNode && Model.recomputeAncestorMarks(testNode.parentId).length > 0) {
        marksChanged = true;
      }
    }
    Storage.save();
    // Отражаем изменение отметки на холсте mind map (сам узел и, возможно,
    // предков) — test.js работает только с боковой панелью, Render.renderAll()
    // уже к этому моменту определён (test.js подключается после render.js).
    if (marksChanged && typeof Render !== 'undefined') {
      Render.renderAll();
    }

    // Попытка завершена.
    attempt = null;

    // Если прервали (abort) при закрытии/смене узла — вью не перерисовываем
    // насильно (панель уже уходит); отрисуем результат только если этот узел
    // всё ещё показывается.
    if (status !== 'aborted' && currentNodeId === nodeId) {
      renderResult(nodeId, result);
    }
  }

  /* ============================ Экран «результат» ======================= */

  function renderResult(nodeId, result) {
    var passed = result.passed;
    var test = Model.getTest(nodeId);
    var threshold = test ? test.passThreshold : 0;
    var mins = Math.max(1, Math.round(result.elapsedMs / 60000));

    var wrong = result.wrong || [];
    var wrongHtml = '';
    if (wrong.length > 0) {
      wrongHtml =
        '<div class="test-wrong-head">' +
          '<span class="test-wrong-head__title">Неправильные ответы</span>' +
          '<span class="test-wrong-head__count">' + pluralQuestions(wrong.length) + '</span>' +
        '</div>' +
        '<div class="test-wrong-list">' +
          wrong.map(function (w) {
            var qLabel = (w.num != null) ? ('Вопрос ' + w.num + ': ') : '';
            return '<div class="test-wrong-card">' +
              '<div class="test-wrong-card__q">' + esc(qLabel + w.questionText) + '</div>' +
              '<div class="test-wrong-card__your"><span class="test-mark test-mark--x"><img class="test-mark__icon" src="assets/icons/small/cross.svg" alt=""></span>' +
                'Ваш ответ: ' + esc(w.yourText) + '</div>' +
              '<div class="test-wrong-card__correct"><span class="test-mark test-mark--v"><img class="test-mark__icon" src="assets/icons/small/check.svg" alt=""></span>' +
                'Правильно: ' + esc(w.correctText) + '</div>' +
            '</div>';
          }).join('') +
        '</div>';
    }

    viewEl.innerHTML =
      headerHtml('Результаты теста') +
      '<div class="test-body">' +
        '<div class="test-node-title">' + esc(nodeTitle(nodeId)) + '</div>' +
        '<div class="test-result-card ' + (passed ? 'test-result-card--pass' : 'test-result-card--fail') + '">' +
          '<div class="test-result-status">' + (passed ? 'Тест пройден' : 'Тест не пройден') + '</div>' +
        '</div>' +
        '<div class="test-stats">' +
          statCard('Время', '~' + mins + ' мин', false) +
          statCard('Набрано', result.scorePercent + '% / ' + threshold + '%', passed) +
          statCard('Вопросов', result.answeredCount + ' / ' + result.totalCount, false) +
        '</div>' +
        wrongHtml +
      '</div>' +
      '<div class="test-footer"></div>';
    // Кнопки футера — декларативно, см. ButtonPanels.testResult/buttonPanel.js.
    viewEl.querySelector('.test-footer').appendChild(ButtonPanel.render(ButtonPanels.testResult));
  }

  function statCard(label, value, highlight) {
    return '<div class="test-stat">' +
      '<span class="test-stat__label">' + esc(label) + '</span>' +
      '<span class="test-stat__value' + (highlight ? ' test-stat__value--pass' : '') + '">' +
        esc(value) + '</span>' +
    '</div>';
  }

  /* ============================ Обработка кликов ======================== */

  function onViewClick(e) {
    var choice = e.target.closest ? e.target.closest('.test-choice') : null;
    if (choice && attempt) {
      e.preventDefault();
      toggleOption(choice.getAttribute('data-opt'));
      return;
    }

    var actionEl = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!actionEl) {
      return;
    }
    var action = actionEl.getAttribute('data-action');

    switch (action) {
      case 'close':
        if (onCloseRequest) { onCloseRequest(); }
        break;
      case 'prev':
        if (attempt && attempt.index > 0) { attempt.index -= 1; renderQuestion(); }
        break;
      case 'next':
        if (attempt && attempt.index < attempt.questions.length - 1) {
          attempt.index += 1; renderQuestion();
        }
        break;
      default:
        break;
    }
  }

  return {
    init: init,
    show: show,
    abortIfActive: abortIfActive,
    setOnCloseRequest: setOnCloseRequest
  };
})();
