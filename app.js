/* Экзамен-тренажёр — логика приложения (без внешних зависимостей). */
(function () {
  'use strict';

  const DATA = window.EXAM_DATA;
  const app = document.getElementById('app');
  const modalEl = document.getElementById('modal');
  const modalTitle = document.getElementById('modal-title');
  const modalText = document.getElementById('modal-text');
  const modalConfirm = document.getElementById('modal-confirm');
  const toastEl = document.getElementById('toast');

  if (!DATA || !Array.isArray(DATA.questions) || !app) {
    if (app) app.innerHTML = '<div class="empty-state">Не удалось загрузить вопросы. Проверьте, что файл questions.js находится рядом с index.html.</div>';
    return;
  }

  const QMAP = new Map(DATA.questions.map(function (q) { return [q.id, q]; }));
  const TESTMAP = new Map(DATA.tests.map(function (t) { return [t.id, t]; }));
  const STORAGE_KEY = 'exam-trainer-v1';
  const DEFAULT_SETTINGS = { shuffleQuestions: true, shuffleOptions: true, immediate: true };
  const PAGE_SIZE = 10;
  const ALPHABET = 'АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЩЭЮЯ';

  const state = {
    settings: Object.assign({}, DEFAULT_SETTINGS),
    session: null,
    history: [],
    lastMistakes: [],
    lastResult: null,
    view: 'home',
    result: null,
    revealAll: false,
    revealedQid: null,
    reviewLimit: PAGE_SIZE,
    modalAction: null
  };

  let timerId = null;
  let toastTimer = null;

  /* ----------------------------- Хранилище ----------------------------- */

  function readStore() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (err) {
      return {};
    }
  }

  function save() {
    const s = state.session;
    if (s && s.resumedAt) {
      const now = Date.now();
      s.elapsedMs += Math.max(0, now - s.resumedAt);
      s.resumedAt = now;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        version: 1,
        settings: state.settings,
        session: state.session,
        history: state.history,
        lastMistakes: state.lastMistakes,
        lastResult: state.lastResult
      }));
    } catch (err) {
      /* Хранилище может быть недоступно в приватном режиме — игра продолжает работать без сохранения. */
    }
  }

  /* ------------------------------ Утилиты ------------------------------ */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function shuffle(list) {
    const arr = list.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function range(n) {
    return Array.from({ length: n }, function (_, i) { return i; });
  }

  function sameArray(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function optionIndexes(n) {
    return range(n);
  }

  function orderLength(q) {
    if (q.type === 'match') return q.rights.length;
    if (q.type === 'order') return q.items.length;
    return q.options.length;
  }

  function optionLetter(pos) {
    return ALPHABET[pos] || String(pos + 1);
  }

  function plural(n, one, few, many) {
    const abs = Math.abs(n) % 100;
    const last = abs % 10;
    if (abs > 10 && abs < 20) return many;
    if (last > 1 && last < 5) return few;
    if (last === 1) return one;
    return many;
  }

  function questionsWord(n) {
    return plural(n, 'вопрос', 'вопроса', 'вопросов');
  }

  function mistakesWord(n) {
    return plural(n, 'ошибка', 'ошибки', 'ошибок');
  }

  function formatDuration(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }

  function formatDurationLong(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    if (m === 0) return s + ' сек';
    return m + ' мин ' + String(s).padStart(2, '0') + ' сек';
  }

  function formatDate(ts) {
    try {
      return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
    } catch (err) {
      return new Date(ts).toLocaleString();
    }
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function scrollTop() {
    window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }

  function showToast(text) {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('is-visible'); }, 2800);
  }

  /* --------------------------- Состояние попытки --------------------------- */

  function sanitizeStored() {
    const stored = readStore();
    const settings = Object.assign({}, DEFAULT_SETTINGS);
    if (stored.settings && typeof stored.settings === 'object') {
      ['shuffleQuestions', 'shuffleOptions', 'immediate'].forEach(function (key) {
        if (typeof stored.settings[key] === 'boolean') settings[key] = stored.settings[key];
      });
    }
    state.settings = settings;

    if (Array.isArray(stored.history)) {
      state.history = stored.history.filter(function (h) {
        return h && typeof h === 'object' && Number.isFinite(h.date) && Number.isFinite(h.percent);
      }).slice(0, 20);
    }
    const known = function (id) { return QMAP.has(id); };
    if (Array.isArray(stored.lastMistakes)) state.lastMistakes = stored.lastMistakes.filter(known);
    if (stored.lastResult && typeof stored.lastResult === 'object') state.lastResult = stored.lastResult;

    const s = stored.session;
    if (!s || !Array.isArray(s.items) || !s.items.length) return;
    const validItems = s.items.every(function (it) {
      if (!it || !QMAP.has(it.qid) || !Array.isArray(it.order)) return false;
      const q = QMAP.get(it.qid);
      return it.order.length === orderLength(q) && new Set(it.order).size === orderLength(q) && it.order.every(function (i) { return Number.isInteger(i) && i >= 0 && i < orderLength(q); });
    });
    if (!validItems) return;

    s.settings = Object.assign({}, DEFAULT_SETTINGS, s.settings && typeof s.settings === 'object' ? s.settings : {});
    s.answers = s.answers && typeof s.answers === 'object' ? s.answers : {};
    s.checked = s.checked && typeof s.checked === 'object' ? s.checked : {};
    s.elapsedMs = Number.isFinite(s.elapsedMs) ? Math.max(0, s.elapsedMs) : 0;
    // null означает, что пользователь сознательно вышел на главную и попытка на паузе.
    s.resumedAt = s.resumedAt === null ? null : Date.now();
    s.index = Math.min(Math.max(0, parseInt(s.index, 10) || 0), s.items.length - 1);
    s.title = typeof s.title === 'string' ? s.title : 'Тренировка';
    // Режимы: экзамен 09.02 (seo), экзамен 09.03 (security), общий экзамен по обоим тестам (all) и повтор ошибок.
    s.mode = ['all', 'seo', 'security', 'mistakes'].indexOf(s.mode) >= 0 ? s.mode : null;
    if (!s.mode) return;
    s.questionIds = Array.isArray(s.questionIds) ? s.questionIds.filter(known) : null;
    if (!Array.isArray(s.questionIds) || !s.questionIds.length) s.questionIds = null;

    // В вопросах на порядок ответ появляется только после того, как пользователь переставил пункты.
    s.items.forEach(function (it) {
      const q = QMAP.get(it.qid);
      if (q.type === 'order') {
        const a = s.answers[q.id];
        const ok = Array.isArray(a) && a.length === q.items.length && new Set(a).size === a.length && a.every(function (i) { return Number.isInteger(i) && i >= 0 && i < q.items.length; });
        if (!ok) delete s.answers[q.id];
      }
      if (!s.settings.immediate) delete s.checked[q.id];
    });
    state.session = s;
  }

  function makeOrder(q, shouldShuffle) {
    const n = orderLength(q);
    let order = optionIndexes(n);
    if (q.type === 'order') {
      order = shuffle(order);
      if (n > 1 && sameArray(order, q.correct)) order.push(order.shift());
    } else if (shouldShuffle) {
      order = shuffle(order);
    }
    return order;
  }

  function examLabel(test) {
    return test && test.exam ? 'Экзамен ' + test.exam : 'Экзамен';
  }

  function startSession(mode, options) {
    const opts = options || {};
    let pool;
    if (opts.questionIds && opts.questionIds.length) {
      pool = opts.questionIds.map(function (id) { return QMAP.get(id); }).filter(Boolean);
    } else if (mode === 'all') {
      // Общий экзамен сразу по двум тестам: 09.02 и 09.03 вместе.
      pool = DATA.questions.slice();
    } else {
      // Только вопросы одного экзамена: seo (09.02) или security (09.03).
      pool = DATA.questions.filter(function (q) { return q.test === mode; });
    }
    if (!pool.length) {
      showToast('Для этой попытки нет вопросов');
      return;
    }
    if (state.settings.shuffleQuestions) pool = shuffle(pool);

    const testMeta = TESTMAP.get(mode);
    const defaultTitle = mode === 'mistakes'
      ? 'Повтор ошибок · ' + pool.length
      : mode === 'all'
        ? 'Экзамен 09.02 + 09.03 · Все вопросы'
        : (testMeta ? examLabel(testMeta) + ' · ' + testMeta.shortTitle : 'Тренировка');

    const items = pool.map(function (q) {
      return { qid: q.id, order: makeOrder(q, state.settings.shuffleOptions) };
    });
    // Ответы не заполняются заранее: вопрос на порядок считается отвеченным только после перестановки пунктов.
    const answers = {};

    state.session = {
      id: 's' + Date.now(),
      mode: mode,
      questionIds: opts.questionIds && opts.questionIds.length ? opts.questionIds.slice() : null,
      title: opts.title || defaultTitle,
      settings: Object.assign({}, state.settings),
      items: items,
      index: 0,
      answers: answers,
      checked: {},
      elapsedMs: 0,
      resumedAt: Date.now(),
      startedAt: Date.now()
    };
    state.view = 'quiz';
    state.result = null;
    state.revealAll = false;
    state.revealedQid = null;
    closeModal();
    save();
    render(true);
  }

  function pauseSession() {
    const s = state.session;
    if (!s) return;
    if (s.resumedAt) {
      s.elapsedMs += Math.max(0, Date.now() - s.resumedAt);
      s.resumedAt = null;
    }
  }

  function resumeSession() {
    const s = state.session;
    if (!s) return;
    if (!s.resumedAt) s.resumedAt = Date.now();
    state.view = 'quiz';
    state.result = null;
    closeModal();
    save();
    render(true);
  }

  function elapsedNow(session) {
    const s = session || state.session;
    if (!s) return 0;
    return s.elapsedMs + (s.resumedAt ? Math.max(0, Date.now() - s.resumedAt) : 0);
  }

  /* --------------------------- Проверка ответов --------------------------- */

  function isAnswered(q, answer) {
    if (q.type === 'single') return Number.isInteger(answer) && answer >= 0 && answer < q.options.length;
    if (q.type === 'multi') return Array.isArray(answer) && answer.length > 0;
    if (q.type === 'order') return Array.isArray(answer) && answer.length === q.items.length;
    if (q.type === 'match') {
      return !!answer && typeof answer === 'object' && q.left.every(function (_, i) { return Number.isInteger(answer[i]) && answer[i] >= 0 && answer[i] < q.rights.length; });
    }
    return false;
  }

  function isCorrect(q, answer) {
    if (q.type === 'single') return answer === q.correct[0];
    if (q.type === 'multi') {
      if (!Array.isArray(answer)) return false;
      const selected = answer.slice().sort(function (a, b) { return a - b; });
      const expected = q.correct.slice().sort(function (a, b) { return a - b; });
      return sameArray(selected, expected);
    }
    if (q.type === 'order') return sameArray(answer, q.correct);
    if (q.type === 'match') {
      return !!answer && q.correct.every(function (value, i) { return answer[i] === value; });
    }
    return false;
  }

  function typeLabel(q) {
    return { single: 'Один ответ', multi: 'Несколько ответов', order: 'Порядок', match: 'Соответствие' }[q.type] || 'Вопрос';
  }

  function typeHint(q) {
    if (q.type === 'single') return 'Выберите один вариант ответа.';
    if (q.type === 'multi') return 'Отметьте все подходящие варианты.';
    if (q.type === 'order') return 'Расставьте пункты в правильном порядке кнопками ↑ и ↓.';
    return 'Для каждого пункта слева выберите подходящее соответствие.';
  }

  /* ----------------------- Отображение ответов ----------------------- */

  function answerHtml(q, answer) {
    if (!isAnswered(q, answer)) return '<em>Ответ не дан</em>';
    if (q.type === 'single') return esc(q.options[answer]);
    if (q.type === 'multi') {
      const picked = answer.slice().sort(function (a, b) { return a - b; });
      return '<ul>' + picked.map(function (i) { return '<li>' + esc(q.options[i]) + '</li>'; }).join('') + '</ul>';
    }
    if (q.type === 'order') {
      return '<ol>' + answer.map(function (i) { return '<li>' + esc(q.items[i]) + '</li>'; }).join('') + '</ol>';
    }
    if (q.type === 'match') {
      return '<ul>' + q.left.map(function (left, i) {
        const right = Number.isInteger(answer[i]) ? q.rights[answer[i]] : '—';
        return '<li><strong>' + esc(left) + '</strong> → ' + esc(right) + '</li>';
      }).join('') + '</ul>';
    }
    return '';
  }

  function correctAnswerHtml(q) {
    // Для вопросов с одним ответом ключ хранится массивом индексов, а answerHtml ждёт сам индекс.
    if (q.type === 'single') return esc(q.options[q.correct[0]]);
    return answerHtml(q, q.correct);
  }

  function verdictText(q, answer) {
    if (!isAnswered(q, answer)) return 'Ответ не дан — вопрос засчитан как ошибка.';
    if (q.type === 'multi') {
      const picked = Array.isArray(answer) ? answer.length : 0;
      return picked === 0 ? 'Ни один вариант не выбран.' : 'Выбраны не все верные варианты или среди них есть лишние.';
    }
    if (q.type === 'single') return 'Выбран неверный вариант.';
    if (q.type === 'order') return 'Последовательность пунктов отличается от правильной.';
    return 'Не все пары составлены верно.';
  }

  /* ------------------------------ Главная ------------------------------ */

  function getStats() {
    const attempts = state.history.length;
    if (!attempts) return { attempts: 0, avg: 0, best: 0, last: null };
    let sum = 0;
    let best = 0;
    state.history.forEach(function (h) {
      sum += h.percent;
      if (h.percent > best) best = h.percent;
    });
    return { attempts: attempts, avg: Math.round(sum / attempts), best: best, last: state.history[0] };
  }

  function scoreClass(percent) {
    if (percent >= 75) return 'good';
    if (percent >= 60) return 'mid';
    return 'low';
  }

  function resumeBannerHtml() {
    const s = state.session;
    if (!s) return '';
    const item = s.items[s.index];
    const q = QMAP.get(item.qid);
    return '' +
      '<div class="resume-banner" role="status">' +
        '<div>' +
          '<span class="resume-banner__label">Незаконченная попытка</span>' +
          '<p class="resume-banner__title">' + esc(s.title) + '</p>' +
          '<p class="resume-banner__meta">Вы остановились на вопросе ' + (s.index + 1) + ' из ' + s.items.length + ' · «' + esc(shortText(q.prompt, 70)) + '»</p>' +
        '</div>' +
        '<button class="btn btn--primary" type="button" data-action="resume">Продолжить <span class="btn__arrow" aria-hidden="true">→</span></button>' +
      '</div>';
  }

  function shortText(text, max) {
    const clean = String(text).replace(/\s+/g, ' ').trim();
    return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
  }

  function homeTemplate() {
    const stats = getStats();
    const total = DATA.questions.length;
    const counts = {};
    DATA.tests.forEach(function (t) { counts[t.id] = 0; });
    DATA.questions.forEach(function (q) { counts[q.test] = (counts[q.test] || 0) + 1; });
    const seoTest = TESTMAP.get('seo');
    const secTest = TESTMAP.get('security');
    const mistakesCount = state.lastMistakes.length;

    // Три режима: экзамен 09.02, экзамен 09.03 и общий экзамен по обоим тестам сразу.
    const cards = [
      {
        mode: 'seo', tag: examLabel(seoTest), count: counts.seo || 0,
        title: seoTest ? seoTest.title : 'SEO',
        desc: seoTest ? seoTest.description : '',
        source: seoTest ? seoTest.source + ' · ' + (counts.seo || 0) + ' ' + questionsWord(counts.seo || 0) : '',
        cta: 'Начать ' + examLabel(seoTest).toLowerCase()
      },
      {
        mode: 'security', tag: examLabel(secTest), count: counts.security || 0,
        title: secTest ? secTest.title : 'Веб-безопасность и PHP',
        desc: secTest ? secTest.description : '',
        source: secTest ? secTest.source + ' · ' + (counts.security || 0) + ' ' + questionsWord(counts.security || 0) : '',
        cta: 'Начать ' + examLabel(secTest).toLowerCase()
      },
      {
        mode: 'all', tag: 'Экзамен 09.02 + 09.03', count: total,
        title: 'Все вопросы',
        desc: 'Общий экзамен сразу по двум тестам: вопросы 09.02 и 09.03 идут вперемешку. Можно пропускать вопросы и переходить к любому по номеру.',
        source: '2 исходных теста · ' + total + ' ' + questionsWord(total),
        cta: 'Начать общий экзамен'
      }
    ];

    const cardsHtml = cards.map(function (c) {
      return '' +
        '<article class="test-card test-card--' + c.mode + '">' +
          '<div class="test-card__top">' +
            '<span class="test-card__tag">' + esc(c.tag) + '</span>' +
            '<span class="test-card__count">' + c.count + '<small>' + questionsWord(c.count) + '</small></span>' +
          '</div>' +
          '<h3 class="test-card__title">' + esc(c.title) + '</h3>' +
          '<p class="test-card__desc">' + esc(c.desc) + '</p>' +
          '<p class="test-card__source">' + esc(c.source) + '</p>' +
          '<div class="test-card__foot">' +
            '<button class="btn btn--primary btn--wide" type="button" data-action="start" data-mode="' + c.mode + '">' + esc(c.cta) + ' <span class="btn__arrow" aria-hidden="true">→</span></button>' +
          '</div>' +
        '</article>';
    }).join('');

    const settings = [
      { key: 'shuffleQuestions', title: 'Перемешивать вопросы', desc: 'Порядок вопросов не совпадает с документом.' },
      { key: 'shuffleOptions', title: 'Перемешивать варианты', desc: 'Ответы и пары в заданиях идут в случайном порядке.' },
      { key: 'immediate', title: 'Проверять сразу', desc: 'Показывать результат и пояснение после каждого ответа. Если выключить — только в конце теста.' }
    ];

    const settingsHtml = settings.map(function (item) {
      const on = !!state.settings[item.key];
      return '' +
        '<div class="setting-row">' +
          '<div>' +
            '<span class="setting-row__title" id="setting-' + item.key + '">' + esc(item.title) + '</span>' +
            '<span class="setting-row__desc">' + esc(item.desc) + '</span>' +
          '</div>' +
          '<button class="switch" type="button" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" aria-labelledby="setting-' + item.key + '" data-action="toggle-setting" data-setting="' + item.key + '"></button>' +
        '</div>';
    }).join('');

    const historyHtml = state.history.length
      ? '<ul class="history">' + state.history.slice(0, 6).map(function (h) {
          const cls = scoreClass(h.percent);
          const mistakes = Array.isArray(h.mistakes) ? h.mistakes.length : 0;
          return '' +
            '<li class="history-item">' +
              '<span class="history-item__date">' + esc(formatDate(h.date)) + '</span>' +
              '<div>' +
                '<span class="history-item__title">' + esc(h.title || 'Тренировка') + '</span>' +
                '<span class="history-item__meta">' + h.correct + ' из ' + h.total + ' верно · ' + esc(formatDuration(h.elapsed || 0)) + ' · ' + (mistakes ? mistakes + ' ' + mistakesWord(mistakes) : 'без ошибок') + '</span>' +
              '</div>' +
              '<span class="history-item__score history-item__score--' + cls + '">' + h.percent + '%</span>' +
            '</li>';
        }).join('') + '</ul>'
      : '<div class="empty-state">Здесь появится история попыток: дата, результат и время. Начните с любого теста выше.</div>';

    const lastFoot = stats.last
      ? 'Последняя попытка: ' + esc(stats.last.title) + ' — ' + stats.last.percent + '%.'
      : 'Пройдите первый тест — статистика появится здесь.';

    const mistakesHtml = mistakesCount
      ? '<button class="btn btn--primary btn--wide" type="button" data-action="start-mistakes">Повторить ошибки <span class="btn__arrow" aria-hidden="true">→</span></button>'
      : '<div class="mistakes-empty"><span aria-hidden="true">✓</span><span>Ошибок для повтора пока нет. Они появятся после первой завершённой попытки.</span></div>';

    return '' +
      '<div class="view">' +
        resumeBannerHtml() +
        '<section class="hero">' +
          '<div class="hero__copy">' +
            '<span class="eyebrow">Подготовка к экзамену</span>' +
            '<h1 class="hero__title">Сдайте экзамен <em>по SEO и безопасности</em> — спокойно и по делу.</h1>' +
            '<p class="hero__lead">Два экзамена — по отдельности или вместе. ' + esc(examLabel(seoTest)) + ': ' + (counts.seo || 0) + ' ' + questionsWord(counts.seo || 0) + ' о поисковой оптимизации, ссылках, HTTPS и SPA. ' + esc(examLabel(secTest)) + ': ' + (counts.security || 0) + ' ' + questionsWord(counts.security || 0) + ' о веб-безопасности и PHP. А общий экзамен смешивает все ' + total + ' ' + questionsWord(total) + ' из двух тестов. Пропускайте сложные вопросы и переходите к любому по номеру.</p>' +
            '<div class="hero__actions">' +
              '<button class="btn btn--accent" type="button" data-action="start" data-mode="seo">' + esc(examLabel(seoTest)) + ' <span class="btn__arrow" aria-hidden="true">→</span></button>' +
              '<button class="btn btn--outline" type="button" data-action="start" data-mode="security">' + esc(examLabel(secTest)) + ' <span class="btn__arrow" aria-hidden="true">→</span></button>' +
              '<button class="btn btn--outline" type="button" data-action="start" data-mode="all">Оба экзамена · ' + total + ' <span class="btn__arrow" aria-hidden="true">→</span></button>' +
              (mistakesCount ? '<button class="btn btn--ghost" type="button" data-action="start-mistakes">Повторить ошибки · ' + mistakesCount + '</button>' : '') +
            '</div>' +
            '<ul class="hero__chips">' +
              '<li>' + esc(examLabel(seoTest)) + ' · ' + (counts.seo || 0) + ' ' + questionsWord(counts.seo || 0) + ' по SEO и SPA</li>' +
              '<li>' + esc(examLabel(secTest)) + ' · ' + (counts.security || 0) + ' ' + questionsWord(counts.security || 0) + ' по PHP и безопасности</li>' +
              '<li>Общий экзамен · ' + total + ' ' + questionsWord(total) + '</li>' +
              '<li>Разбор каждого ответа</li>' +
            '</ul>' +
          '</div>' +
          '<aside class="scorecard" aria-label="Ваша статистика">' +
            '<div class="scorecard__top"><span>Ваша статистика</span><span class="scorecard__badge">' + (stats.attempts ? 'В деле' : 'Старт') + '</span></div>' +
            '<div class="scorecard__main">' +
              '<span class="scorecard__big">' + (stats.attempts ? stats.avg : '—') + '</span>' +
              '<span class="scorecard__unit">' + (stats.attempts ? '%<br>средний результат' : 'пока нет<br>попыток') + '</span>' +
            '</div>' +
            '<div class="scorecard__grid">' +
              '<div class="scorecard__cell"><span>Лучший результат</span><strong>' + (stats.attempts ? stats.best + '%' : '—') + '</strong></div>' +
              '<div class="scorecard__cell"><span>Попыток</span><strong>' + stats.attempts + '</strong></div>' +
            '</div>' +
            '<p class="scorecard__foot">' + lastFoot + '</p>' +
          '</aside>' +
        '</section>' +

        '<section class="section" aria-labelledby="tests-heading">' +
          '<div class="section-head"><span class="section-head__index">01</span><h2 id="tests-heading">Выберите экзамен</h2></div>' +
          '<p class="section-lead">Можно сдать каждый экзамен отдельно — 09.02 и 09.03 — или пройти общий экзамен сразу по всем ' + total + ' ' + questionsWord(total) + ' из двух тестов. Настройки ниже применяются к новой попытке.</p>' +
          '<div class="tests-grid">' + cardsHtml + '</div>' +
        '</section>' +

        '<section class="section" aria-labelledby="settings-heading">' +
          '<div class="section-head"><span class="section-head__index">02</span><h2 id="settings-heading">Настройте тренировку</h2></div>' +
          '<div class="workbench">' +
            '<div class="panel">' +
              '<span class="panel__eyebrow">Режим</span>' +
              '<h3 class="panel__title">Как проходить вопросы</h3>' +
              '<p class="panel__text">Эти переключатели сохраняются в браузере и не меняют уже начатую попытку.</p>' +
              '<div class="settings-list">' + settingsHtml + '</div>' +
            '</div>' +
            '<div class="panel panel--mistakes">' +
              '<span class="panel__eyebrow">Работа над ошибками</span>' +
              '<h3 class="panel__title">' + (mistakesCount ? 'Повторить ' + mistakesCount + ' ' + questionsWord(mistakesCount) : 'Ошибок для повтора нет') + '</h3>' +
              '<p class="panel__text">' + (mistakesCount ? 'В подборку попали вопросы, в которых вы ошиблись в последней попытке. Если ответить верно, они уйдут из списка.' : 'После завершения теста сюда попадут вопросы, которые стоит проработать ещё раз.') + '</p>' +
              mistakesHtml +
            '</div>' +
          '</div>' +
        '</section>' +

        '<section class="section" aria-labelledby="history-heading">' +
          '<div class="section-head"><span class="section-head__index">03</span><h2 id="history-heading">История попыток</h2></div>' +
          historyHtml +
          '<div class="history-footer"><button class="link-button" type="button" data-action="reset-progress">Сбросить статистику и прогресс</button></div>' +
        '</section>' +

        '<footer class="footnote">' +
          '<span class="footnote__mark" aria-hidden="true">!</span>' +
          '<p><strong>Как составлен ключ.</strong> В исходных RTF-документах правильные ответы не отмечены, поэтому ключ восстановлен по смыслу формулировок и учебным материалам. Очевидные опечатки исправлены, а спорные вопросы сопровождаются пояснениями в разборе. Перед экзаменом сверьтесь с конспектом преподавателя.</p>' +
        '</footer>' +
      '</div>';
  }

  /* -------------------------------- Тест -------------------------------- */

  function renderAnswer(q, item, answer, locked, immediateChecked) {
    if (q.type === 'single' || q.type === 'multi') {
      const isMulti = q.type === 'multi';
      const selected = isMulti
        ? (Array.isArray(answer) ? answer : [])
        : (Number.isInteger(answer) ? [answer] : []);
      return item.order.map(function (origIdx, pos) {
        const checked = selected.indexOf(origIdx) >= 0;
        const correct = q.correct.indexOf(origIdx) >= 0;
        let cls = 'option' + (isMulti ? ' option--multi' : '');
        if (locked) {
          if (correct) cls += ' option--correct';
          else if (checked) cls += ' option--wrong';
          else cls += ' option--muted';
        }
        const inputType = isMulti ? 'checkbox' : 'radio';
        return '' +
          '<label class="' + cls + '">' +
            '<input type="' + inputType + '" name="q-' + esc(q.id) + '" value="' + origIdx + '" data-kind="' + q.type + '" data-qid="' + esc(q.id) + '"' + (checked ? ' checked' : '') + (locked ? ' disabled' : '') + '>' +
            '<span class="option__mark" aria-hidden="true">' + optionLetter(pos) + '</span>' +
            '<span class="option__text">' + esc(q.options[origIdx]) + '</span>' +
          '</label>';
      }).join('');
    }

    if (q.type === 'order') {
      const sequence = Array.isArray(answer) ? answer : item.order.slice();
      return '<ol class="order-list">' + sequence.map(function (itemIdx, pos) {
        let cls = 'order-item';
        if (locked) cls += q.correct[pos] === itemIdx ? ' order-item--ok' : ' order-item--wrong';
        return '' +
          '<li class="' + cls + '">' +
            '<span class="order-item__pos" aria-hidden="true">' + (pos + 1) + '</span>' +
            '<span class="order-item__text">' + esc(q.items[itemIdx]) + '</span>' +
            (locked ? '' : '<span class="order-item__controls">' +
              '<button class="icon-btn" type="button" data-action="move-up" data-pos="' + pos + '" aria-label="Переместить пункт «' + esc(q.items[itemIdx]) + '» выше"' + (pos === 0 ? ' disabled' : '') + '>↑</button>' +
              '<button class="icon-btn" type="button" data-action="move-down" data-pos="' + pos + '" aria-label="Переместить пункт «' + esc(q.items[itemIdx]) + '» ниже"' + (pos === sequence.length - 1 ? ' disabled' : '') + '>↓</button>' +
            '</span>') +
          '</li>';
      }).join('') + '</ol>';
    }

    if (q.type === 'match') {
      const picks = answer && typeof answer === 'object' ? answer : {};
      return '<div class="match-list">' + q.left.map(function (leftText, leftIdx) {
        const selectedRight = Number.isInteger(picks[leftIdx]) ? picks[leftIdx] : -1;
        let cls = 'match-row';
        if (locked) cls += selectedRight === q.correct[leftIdx] ? ' match-row--ok' : ' match-row--wrong';
        const optionsHtml = '<option value=""' + (selectedRight < 0 ? ' selected' : '') + '>Выберите соответствие…</option>' + item.order.map(function (rightOrigIdx, pos) {
          return '<option value="' + rightOrigIdx + '"' + (selectedRight === rightOrigIdx ? ' selected' : '') + '>' + optionLetter(pos) + '. ' + esc(q.rights[rightOrigIdx]) + '</option>';
        }).join('');
        return '' +
          '<div class="' + cls + '">' +
            '<div class="match-row__left"><span class="match-row__num" aria-hidden="true">' + (leftIdx + 1) + '</span><span>' + esc(leftText) + '</span></div>' +
            '<span class="match-row__arrow" aria-hidden="true">→</span>' +
            '<div class="match-row__select">' +
              '<label class="sr-only" for="match-' + esc(q.id) + '-' + leftIdx + '">Соответствие для пункта ' + (leftIdx + 1) + ': ' + esc(leftText) + '</label>' +
              '<select id="match-' + esc(q.id) + '-' + leftIdx + '" data-kind="match" data-qid="' + esc(q.id) + '" data-left="' + leftIdx + '"' + (locked ? ' disabled' : '') + '>' + optionsHtml + '</select>' +
            '</div>' +
          '</div>';
      }).join('') + '</div>';
    }

    return '';
  }

  function feedbackHtml(q, answer, ok) {
    return '' +
      '<div class="feedback ' + (ok ? 'feedback--ok' : 'feedback--bad') + '" tabindex="-1" role="status" aria-live="polite" data-feedback>' +
        '<span class="feedback__icon" aria-hidden="true">' + (ok ? '✓' : '!') + '</span>' +
        '<div class="feedback__body">' +
          '<h2 class="feedback__title">' + (ok ? 'Верно!' : 'Есть ошибка') + '</h2>' +
          '<p class="feedback__verdict">' + (ok ? 'Ответ совпал с ключом.' : esc(verdictText(q, answer))) + '</p>' +
          (!ok ? '<div class="feedback__answer"><span class="feedback__label">Правильный ответ</span>' + correctAnswerHtml(q) + '</div>' : '') +
          (q.note ? '<p class="feedback__note"><b>Пояснение.</b> ' + esc(q.note) + '</p>' : '') +
        '</div>' +
      '</div>';
  }

  function quizTemplate() {
    const s = state.session;
    const item = s.items[s.index];
    const q = QMAP.get(item.qid);
    const answer = s.answers[q.id];
    const immediate = !!s.settings.immediate;
    const checkedNow = !!(immediate && s.checked[q.id]);
    const locked = checkedNow;
    const ok = checkedNow && isCorrect(q, answer);
    const answered = isAnswered(q, answer);
    const isLast = s.index === s.items.length - 1;
    const test = TESTMAP.get(q.test);
    const progress = Math.round(((s.index + 1) / s.items.length) * 100);
    const answeredCount = s.items.filter(function (it) {
      const iq = QMAP.get(it.qid);
      return isAnswered(iq, s.answers[iq.id]);
    }).length;

    let primaryLabel;
    let primaryAction;
    if (checkedNow) {
      primaryLabel = isLast ? 'Показать результат' : 'Следующий вопрос';
      primaryAction = 'next';
    } else if (immediate) {
      primaryLabel = 'Проверить ответ';
      primaryAction = 'check';
    } else {
      primaryLabel = isLast ? 'Завершить тест' : 'Далее';
      primaryAction = 'next';
    }

    const backBtn = s.index > 0
      ? '<button class="btn btn--ghost" type="button" data-action="prev">← Назад</button>'
      : '';
    // Пропустить вопрос, не отвечая: перейдём к следующему неотвеченному.
    const skipBtn = (!checkedNow && !answered)
      ? '<button class="btn btn--ghost" type="button" data-action="skip">Пропустить <span class="btn__arrow" aria-hidden="true">→</span></button>'
      : '';
    const finishLink = (isLast && !immediate)
      ? ''
      : '<button class="link-button quiz__finish" type="button" data-action="finish">Завершить тест</button>';

    // Навигатор по вопросам: номера идут в порядке текущей попытки (в том числе перемешанной).
    const navItems = s.items.map(function (it, idx) {
      const iq = QMAP.get(it.qid);
      const iAnswered = isAnswered(iq, s.answers[iq.id]);
      const iChecked = !!(immediate && s.checked[iq.id]);
      const iCurrent = idx === s.index;
      let cls = 'qnav__btn';
      let stateText = 'без ответа';
      if (iChecked) {
        cls += isCorrect(iq, s.answers[iq.id]) ? ' is-correct' : ' is-wrong';
        stateText = isCorrect(iq, s.answers[iq.id]) ? 'верно' : 'ошибка';
      } else if (iAnswered) {
        cls += ' is-answered';
        stateText = 'отвечен';
      }
      if (iCurrent) cls += ' is-current';
      return '<li><button class="' + cls + '" type="button" data-action="jump" data-index="' + idx + '"' +
        (iCurrent ? ' aria-current="step"' : '') +
        ' aria-label="Вопрос ' + (idx + 1) + ', ' + stateText + '" title="Вопрос ' + (idx + 1) + ' — ' + stateText + '">' +
        (idx + 1) + '</button></li>';
    }).join('');

    return '' +
      '<div class="view quiz">' +
        '<div class="quiz__top">' +
          '<button class="btn btn--ghost btn--small quiz__back" type="button" data-action="exit-quiz">← Выйти</button>' +
          '<div class="quiz__title" title="' + esc(s.title) + '">' + esc(s.title) + '</div>' +
          '<div class="quiz__timer" id="timer" aria-label="Время прохождения">' + esc(formatDuration(elapsedNow(s))) + '</div>' +
        '</div>' +
        '<div class="progress" role="progressbar" aria-label="Прогресс по вопросам" aria-valuemin="0" aria-valuemax="' + s.items.length + '" aria-valuenow="' + (s.index + 1) + '">' +
          '<div class="progress__bar" style="width:' + progress + '%"></div>' +
        '</div>' +
        '<div class="quiz__meta">' +
          '<span>Вопрос ' + (s.index + 1) + ' из ' + s.items.length + '</span>' +
          '<span class="quiz__meta-answered">Отвечено: ' + answeredCount + ' из ' + s.items.length + '</span>' +
          finishLink +
        '</div>' +
        '<nav class="qnav" aria-label="Навигация по вопросам">' +
          '<div class="qnav__head">' +
            '<span class="qnav__title">Все вопросы</span>' +
            '<span class="qnav__hint">Нажмите на номер, чтобы перейти к любому вопросу — даже если они перемешаны.</span>' +
          '</div>' +
          '<ol class="qnav__grid">' + navItems + '</ol>' +
        '</nav>' +
        '<article class="question-card question-card--' + esc(q.test) + '" data-qid="' + esc(q.id) + '" aria-labelledby="question-prompt">' +
          '<div class="question-card__head">' +
            '<span class="pill pill--type">' + esc(typeLabel(q)) + '</span>' +
            '<span class="question-origin">' + esc(test ? test.shortTitle : '') + ' · вопрос ' + q.number + ' из исходного теста</span>' +
          '</div>' +
          '<h1 class="question-card__prompt" id="question-prompt">' + esc(q.prompt) + '</h1>' +
          '<p class="question-hint" id="answer-hint">' + esc(typeHint(q)) + '</p>' +
          '<form class="answer-area' + (locked ? ' answer-area--locked' : '') + '" id="answer-form" autocomplete="off" aria-describedby="answer-hint">' +
            renderAnswer(q, item, answer, locked, immediate) +
          '</form>' +
          (checkedNow ? feedbackHtml(q, answer, ok) : '') +
          '<div class="question-card__actions">' +
            backBtn +
            '<span class="question-card__actions-spacer"></span>' +
            skipBtn +
            '<button class="btn btn--primary" type="button" id="primary-btn" data-action="' + primaryAction + '"' + (!checkedNow && !answered && !(isLast && !immediate) ? ' disabled' : '') + '>' + primaryLabel + ' <span class="btn__arrow" aria-hidden="true">→</span></button>' +
          '</div>' +
        '</article>' +
      '</div>';
  }

  function updatePrimaryState() {
    const s = state.session;
    if (!s || state.view !== 'quiz') return;
    const q = QMAP.get(s.items[s.index].qid);
    const btn = document.getElementById('primary-btn');
    if (!btn) return;
    const checkedNow = !!(s.settings.immediate && s.checked[q.id]);
    const isLast = s.index === s.items.length - 1;
    // В экзамене на последнем вопросе кнопка «Завершить тест» доступна, даже если он пропущен.
    btn.disabled = !checkedNow && !isAnswered(q, s.answers[q.id]) && !(isLast && !s.settings.immediate);
    const counter = app.querySelector('.quiz__meta-answered');
    if (counter) {
      const answeredCount = s.items.filter(function (it) {
        const iq = QMAP.get(it.qid);
        return isAnswered(iq, s.answers[iq.id]);
      }).length;
      counter.textContent = 'Отвечено: ' + answeredCount + ' из ' + s.items.length;
    }
  }

  /* ------------------------------ Результат ------------------------------ */

  function gradeInfo(percent) {
    if (percent >= 90) return { title: 'Отлично!', text: 'Материал усвоен уверенно. Можно закрепить результат полным прогоном ещё раз — или сразу переходить к экзамену.', ring: '' };
    if (percent >= 75) return { title: 'Хороший результат', text: 'Основные темы понятны, но несколько вопросов ещё требуют внимания. Разберите ошибки и повторите их.', ring: '' };
    if (percent >= 60) return { title: 'Есть над чем поработать', text: 'База уже есть, однако до уверенного результата не хватает. Начните с разбора ошибок, затем повторите тест целиком.', ring: ' result__ring--mid' };
    return { title: 'Стоит повторить материал', text: 'Пока ошибок больше, чем хотелось бы. Прочитайте пояснения к неверным ответам, повторите их отдельно и попробуйте снова.', ring: ' result__ring--low' };
  }

  function reviewBodyHtml(q, answer) {
    const answered = isAnswered(q, answer);
    const ok = answered && isCorrect(q, answer);
    return '' +
      '<div class="answer-block ' + (ok ? 'answer-block--ok' : 'answer-block--bad') + '">' +
        '<span class="answer-block__label">' + (ok ? 'Ваш ответ · верно' : (answered ? 'Ваш ответ · ошибка' : 'Ваш ответ · не дан')) + '</span>' +
        answerHtml(q, answer) +
      '</div>' +
      (!ok ? '<div class="answer-block answer-block--ok"><span class="answer-block__label">Правильный ответ</span>' + correctAnswerHtml(q) + '</div>' : '') +
      (q.note ? '<p class="feedback__note"><b>Пояснение.</b> ' + esc(q.note) + '</p>' : '');
  }

  function resultTemplate() {
    const r = state.result;
    const grade = gradeInfo(r.percent);
    const mistakes = r.details.filter(function (d) { return !d.correct; });
    const testStats = {};
    r.details.forEach(function (d) {
      const test = TESTMAP.get(d.q.test);
      const key = d.q.test;
      if (!testStats[key]) testStats[key] = { title: test ? test.title : key, correct: 0, total: 0 };
      testStats[key].total += 1;
      if (d.correct) testStats[key].correct += 1;
    });

    const breakdownHtml = Object.keys(testStats).map(function (key) {
      const st = testStats[key];
      const pct = Math.round((st.correct / st.total) * 100);
      const cls = scoreClass(pct);
      return '' +
        '<div class="breakdown__row">' +
          '<div class="breakdown__top"><strong class="breakdown__name">' + esc(st.title) + '</strong><span class="breakdown__value">' + st.correct + ' из ' + st.total + ' · ' + pct + '%</span></div>' +
          '<div class="breakdown__track"><div class="breakdown__fill' + (cls === 'mid' ? ' breakdown__fill--mid' : cls === 'low' ? ' breakdown__fill--low' : '') + '" style="width:' + pct + '%"></div></div>' +
        '</div>';
    }).join('');

    const mistakesHtml = mistakes.length
      ? '<div class="review-list">' + mistakes.map(function (d, idx) {
          const test = TESTMAP.get(d.q.test);
          return '' +
            '<details class="review"' + (idx === 0 ? ' open' : '') + '>' +
              '<summary>' +
                '<span class="review__status review__status--bad" aria-hidden="true">!</span>' +
                '<span class="review__summary-text"><small>' + esc(test ? test.shortTitle : '') + ' · вопрос ' + d.q.number + '</small>' + esc(d.q.prompt) + '</span>' +
              '</summary>' +
              '<div class="review__body">' + reviewBodyHtml(d.q, d.answer) + '</div>' +
            '</details>';
        }).join('') + '</div>'
      : '<div class="result-success"><span class="result-success__icon" aria-hidden="true">✓</span><span>Ни одной ошибки. Отличная работа — можно закрепить результат повторным прохождением или увеличить сложность, включив перемешивание.</span></div>';

    const allReviewHtml = state.revealAll
      ? '<div class="review-all__list">' + r.details.map(function (d) {
          const test = TESTMAP.get(d.q.test);
          const isOpen = state.revealedQid === d.qid;
          return '' +
            '<details class="review-all__item"' + (isOpen ? ' open' : '') + ' data-qid="' + esc(d.qid) + '">' +
              '<summary><span class="review-all__dot' + (d.correct ? '' : ' review-all__dot--bad') + '" aria-hidden="true"></span><span>' + esc(test ? test.shortTitle : '') + ' · вопрос ' + d.q.number + ' — ' + esc(shortText(d.q.prompt, 78)) + '</span></summary>' +
              '<div class="review-all__body">' + reviewBodyHtml(d.q, d.answer) + '</div>' +
            '</details>';
        }).join('') + '</div>'
      : '';

    return '' +
      '<div class="view result">' +
        '<section class="result__hero">' +
          '<div>' +
            '<span class="result__eyebrow">Попытка завершена · ' + esc(r.title) + '</span>' +
            '<h1 class="result__title">' + esc(grade.title) + '</h1>' +
            '<p class="result__text">' + esc(grade.text) + '</p>' +
            '<div class="result__actions">' +
              '<button class="btn btn--primary" type="button" data-action="retry-same">Пройти ещё раз</button>' +
              (mistakes.length ? '<button class="btn btn--accent" type="button" data-action="retry-mistakes">Повторить ошибки · ' + mistakes.length + '</button>' : '') +
              '<button class="btn btn--ghost" type="button" data-action="go-home">К выбору теста</button>' +
            '</div>' +
          '</div>' +
          '<div class="result__ring' + grade.ring + '" style="--pct:' + r.percent + '" role="img" aria-label="Результат: ' + r.percent + ' процентов, ' + r.correct + ' из ' + r.total + '">' +
            '<div class="result__ring-inner"><strong>' + r.percent + '%</strong><span>' + r.correct + ' из ' + r.total + '</span></div>' +
          '</div>' +
        '</section>' +

        '<div class="result__stats">' +
          '<div class="stat-card"><span>Верных ответов</span><strong>' + r.correct + ' / ' + r.total + '</strong><small>' + (r.total - r.correct) + ' ' + mistakesWord(r.total - r.correct) + '</small></div>' +
          '<div class="stat-card"><span>Время</span><strong>' + esc(formatDuration(r.elapsed)) + '</strong><small>' + esc(formatDurationLong(r.elapsed)) + '</small></div>' +
          '<div class="stat-card"><span>Темп</span><strong>' + Math.max(1, Math.round((r.elapsed / 1000) / Math.max(1, r.total))) + ' сек</strong><small>в среднем на вопрос</small></div>' +
        '</div>' +

        (Object.keys(testStats).length > 1 || Object.keys(testStats).length === 1
          ? '<section class="result-section"><h2 class="result-section__title"><span>01</span> По темам</h2><div class="breakdown">' + breakdownHtml + '</div></section>'
          : '') +

        '<section class="result-section">' +
          '<h2 class="result-section__title"><span>02</span> ' + (mistakes.length ? 'Разбор ошибок · ' + mistakes.length : 'Разбор ошибок') + '</h2>' +
          mistakesHtml +
        '</section>' +

        '<section class="result-section">' +
          '<h2 class="result-section__title"><span>03</span> Все вопросы</h2>' +
          '<button class="btn btn--outline btn--small" type="button" data-action="toggle-reveal-all" aria-expanded="' + (state.revealAll ? 'true' : 'false') + '">' + (state.revealAll ? 'Скрыть все вопросы' : 'Показать все вопросы и ответы') + '</button>' +
          allReviewHtml +
        '</section>' +

        (state.result && mistakes.length ? '<p class="section-lead" style="margin-top:28px">Повтор ошибок формируется из вопросов этой попытки. Если ответить на них верно, они исчезнут из списка для повторения.</p>' : '') +
      '</div>';
  }

  /* ------------------------------ Завершение ------------------------------ */

  function finishSession() {
    const s = state.session;
    if (!s) return;
    const elapsed = elapsedNow(s);
    const details = s.items.map(function (it) {
      const q = QMAP.get(it.qid);
      const answer = s.answers[q.id];
      const answered = isAnswered(q, answer);
      return {
        qid: q.id,
        q: q,
        answer: answer == null ? null : JSON.parse(JSON.stringify(answer)),
        correct: answered && isCorrect(q, answer)
      };
    });
    const total = details.length;
    const correctCount = details.filter(function (d) { return d.correct; }).length;
    const mistakes = details.filter(function (d) { return !d.correct; }).map(function (d) { return d.qid; });
    const percent = Math.round((correctCount / total) * 100);
    const now = Date.now();
    const result = {
      id: 'r' + now,
      date: now,
      title: s.title,
      mode: s.mode,
      questionIds: s.questionIds ? s.questionIds.slice() : null,
      total: total,
      correct: correctCount,
      percent: percent,
      elapsed: elapsed,
      mistakes: mistakes,
      details: details
    };
    state.history.unshift({
      id: result.id,
      date: result.date,
      title: result.title,
      mode: result.mode,
      correct: result.correct,
      total: result.total,
      percent: result.percent,
      elapsed: result.elapsed,
      mistakes: result.mistakes.slice()
    });
    state.history = state.history.slice(0, 20);
    state.lastMistakes = mistakes.slice();
    state.lastResult = {
      id: result.id, date: result.date, title: result.title, mode: result.mode,
      correct: result.correct, total: result.total, percent: result.percent,
      elapsed: result.elapsed, mistakes: mistakes.slice()
    };
    state.result = result;
    state.session = null;
    state.view = 'result';
    state.revealAll = false;
    state.revealedQid = null;
    save();
    render(true);
  }

  /* ------------------------------ Модалка ------------------------------ */

  function openModal(config) {
    state.modalAction = config.onConfirm;
    modalTitle.textContent = config.title;
    modalText.textContent = config.text;
    modalConfirm.textContent = config.confirmLabel || 'Подтвердить';
    modalConfirm.className = 'btn ' + (config.danger ? 'btn--accent' : 'btn--primary');
    modalReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalEl.hidden = false;
    document.body.classList.add('modal-open');
    const cancel = modalEl.querySelector('[data-action="modal-cancel"]:not(.modal__backdrop)');
    if (cancel) cancel.focus();
  }

  function closeModal() {
    if (modalEl.hidden) return;
    modalEl.hidden = true;
    document.body.classList.remove('modal-open');
    state.modalAction = null;
    const toRestore = modalReturnFocus;
    modalReturnFocus = null;
    if (toRestore && document.contains(toRestore) && typeof toRestore.focus === 'function') {
      toRestore.focus({ preventScroll: true });
    }
  }

  function confirmModal() {
    const action = state.modalAction;
    closeModal();
    if (typeof action === 'function') action();
  }

  function requestStart(mode) {
    if (mode === 'mistakes') {
      if (!state.lastMistakes.length) {
        showToast('Ошибок для повтора пока нет');
        return;
      }
      const ids = state.lastMistakes.slice();
      if (state.session) {
        openModal({
          title: 'Начать повтор ошибок?',
          text: 'Незаконченная попытка «' + state.session.title + '» будет заменена новой. Текущие ответы не сохранятся.',
          confirmLabel: 'Начать повтор',
          onConfirm: function () { startSession('mistakes', { questionIds: ids }); }
        });
      } else {
        startSession('mistakes', { questionIds: ids });
      }
      return;
    }
    if (state.session) {
      openModal({
        title: 'Начать новую попытку?',
        text: 'Незаконченная попытка «' + state.session.title + '» будет заменена. Если хотите вернуться к ней, нажмите «Отмена» и выберите «Продолжить».',
        confirmLabel: 'Начать заново',
        onConfirm: function () { startSession(mode); }
      });
    } else {
      startSession(mode);
    }
  }

  function requestExit() {
    if (!state.session) {
      state.view = 'home';
      state.result = null;
      render(true);
      return;
    }
    openModal({
      title: 'Прервать попытку?',
      text: 'Ответы и время сохранятся. Вы сможете продолжить с этого же вопроса, нажав «Продолжить» на главной.',
      confirmLabel: 'Выйти на главную',
      onConfirm: function () {
        pauseSession();
        state.view = 'home';
        state.result = null;
        save();
        render(true);
      }
    });
  }

  function requestFinish() {
    const s = state.session;
    if (!s) return;
    const unanswered = s.items.filter(function (it) {
      const q = QMAP.get(it.qid);
      return !isAnswered(q, s.answers[q.id]);
    }).length;
    if (!unanswered) {
      finishSession();
      return;
    }
    openModal({
      title: 'Завершить тест?',
      text: (unanswered === 1 ? 'Без ответа остался 1 вопрос' : 'Без ответа осталось ' + unanswered + ' ' + questionsWord(unanswered)) + '. Пропущенные вопросы будут засчитаны как ошибки, но вы сможете вернуться к ним в разборе. Чтобы ответить, нажмите «Отмена» и выберите номер в списке «Все вопросы».',
      confirmLabel: 'Завершить тест',
      onConfirm: function () { finishSession(); }
    });
  }

  function requestReset() {
    openModal({
      title: 'Сбросить прогресс?',
      text: 'История попыток, статистика, список ошибок и незаконченная попытка будут удалены. Настройки тренировки останутся прежними. Это действие нельзя отменить.',
      confirmLabel: 'Сбросить всё',
      danger: true,
      onConfirm: function () {
        state.session = null;
        state.history = [];
        state.lastMistakes = [];
        state.lastResult = null;
        state.result = null;
        state.view = 'home';
        state.revealAll = false;
        save();
        render(true);
        showToast('Прогресс сброшен');
      }
    });
  }

  /* ------------------------------ События ------------------------------ */

  app.addEventListener('click', function (event) {
    const target = event.target.closest('[data-action]');
    if (!target || !app.contains(target)) return;
    const action = target.dataset.action;

    if (action === 'start') {
      requestStart(target.dataset.mode);
      return;
    }
    if (action === 'start-mistakes') {
      requestStart('mistakes');
      return;
    }
    if (action === 'resume') {
      resumeSession();
      return;
    }
    if (action === 'toggle-setting') {
      const key = target.dataset.setting;
      if (!(key in state.settings)) return;
      state.settings[key] = !state.settings[key];
      save();
      render(false);
      const toggled = app.querySelector('[data-action="toggle-setting"][data-setting="' + key + '"]');
      if (toggled) toggled.focus({ preventScroll: true });
      return;
    }
    if (action === 'reset-progress') {
      requestReset();
      return;
    }
    if (action === 'exit-quiz') {
      requestExit();
      return;
    }
    if (action === 'check') {
      const s = state.session;
      if (!s) return;
      const q = QMAP.get(s.items[s.index].qid);
      if (!isAnswered(q, s.answers[q.id]) || s.checked[q.id]) return;
      s.checked[q.id] = true;
      save();
      render(false);
      const feedback = app.querySelector('[data-feedback]');
      if (feedback) {
        feedback.focus({ preventScroll: true });
        feedback.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      }
      return;
    }
    if (action === 'next') {
      const s = state.session;
      if (!s) return;
      const q = QMAP.get(s.items[s.index].qid);
      const isLast = s.index >= s.items.length - 1;
      if (!s.settings.immediate && !isAnswered(q, s.answers[q.id]) && !isLast) return;
      if (isLast) {
        // На последнем вопросе можно завершить тест, даже если часть вопросов пропущена.
        if (!s.settings.immediate || s.checked[q.id]) requestFinish();
      } else {
        s.index += 1;
        save();
        render(true);
      }
      return;
    }
    if (action === 'prev') {
      const s = state.session;
      if (!s || s.index <= 0) return;
      s.index -= 1;
      save();
      render(true);
      return;
    }
    if (action === 'skip') {
      const s = state.session;
      if (!s) return;
      const q = QMAP.get(s.items[s.index].qid);
      if (s.settings.immediate && s.checked[q.id]) return;
      // Ищем следующий неотвеченный вопрос по кругу — порядок может быть перемешан.
      let target = -1;
      for (let step = 1; step < s.items.length; step++) {
        const idx = (s.index + step) % s.items.length;
        const iq = QMAP.get(s.items[idx].qid);
        if (!isAnswered(iq, s.answers[iq.id])) { target = idx; break; }
      }
      if (target < 0) {
        showToast('Других вопросов без ответа нет — выберите нужный в списке «Все вопросы»');
        return;
      }
      s.index = target;
      save();
      render(true);
      return;
    }
    if (action === 'jump') {
      const s = state.session;
      if (!s) return;
      const idx = parseInt(target.dataset.index, 10);
      if (!Number.isInteger(idx) || idx < 0 || idx >= s.items.length) return;
      if (idx === s.index) return;
      s.index = idx;
      save();
      render(true);
      return;
    }
    if (action === 'finish') {
      if (!state.session) return;
      requestFinish();
      return;
    }
    if (action === 'move-up' || action === 'move-down') {
      const s = state.session;
      if (!s) return;
      const q = QMAP.get(s.items[s.index].qid);
      if (q.type !== 'order' || s.checked[q.id]) return;
      const pos = parseInt(target.dataset.pos, 10);
      const delta = action === 'move-up' ? -1 : 1;
      const nextPos = pos + delta;
      const base = Array.isArray(s.answers[q.id]) ? s.answers[q.id] : s.items[s.index].order;
      const arr = base.slice();
      if (nextPos < 0 || nextPos >= arr.length) return;
      const tmp = arr[pos];
      arr[pos] = arr[nextPos];
      arr[nextPos] = tmp;
      s.answers[q.id] = arr;
      save();
      render(false);
      const moved = app.querySelector('[data-action="' + action + '"][data-pos="' + nextPos + '"]');
      const fallbackAction = nextPos === 0 ? 'move-down' : nextPos === arr.length - 1 ? 'move-up' : action;
      const fallback = app.querySelector('[data-action="' + fallbackAction + '"][data-pos="' + nextPos + '"]');
      if (moved && !moved.disabled) moved.focus({ preventScroll: true });
      else if (fallback) fallback.focus({ preventScroll: true });
      return;
    }
    if (action === 'go-home') {
      state.view = 'home';
      state.result = null;
      state.revealAll = false;
      save();
      render(true);
      return;
    }
    if (action === 'retry-same') {
      const r = state.result;
      if (!r) return;
      if (r.mode === 'mistakes' && r.questionIds && r.questionIds.length) {
        startSession('mistakes', { questionIds: r.questionIds.slice() });
      } else if (r.mode === 'all' || r.mode === 'seo' || r.mode === 'security') {
        startSession(r.mode);
      }
      return;
    }
    if (action === 'retry-mistakes') {
      const r = state.result;
      if (!r || !r.mistakes.length) return;
      startSession('mistakes', { questionIds: r.mistakes.slice() });
      return;
    }
    if (action === 'toggle-reveal-all') {
      state.revealAll = !state.revealAll;
      if (!state.revealAll) state.revealedQid = null;
      render(false);
      const btn = app.querySelector('[data-action="toggle-reveal-all"]');
      if (btn) btn.focus({ preventScroll: true });
    }
  });

  app.addEventListener('change', function (event) {
    const el = event.target;
    if (!el || !el.dataset || !el.dataset.kind) return;
    const s = state.session;
    if (!s) return;
    const qid = el.dataset.qid;
    const q = QMAP.get(qid);
    if (!q) return;
    if (s.settings.immediate && s.checked[qid]) return;

    const kind = el.dataset.kind;
    if (kind === 'single') {
      s.answers[qid] = parseInt(el.value, 10);
    } else if (kind === 'multi') {
      const picked = Array.from(app.querySelectorAll('input[data-kind="multi"][data-qid="' + cssEscape(qid) + '"]:checked')).map(function (input) {
        return parseInt(input.value, 10);
      }).sort(function (a, b) { return a - b; });
      if (picked.length) s.answers[qid] = picked;
      else delete s.answers[qid];
    } else if (kind === 'match') {
      const leftIdx = parseInt(el.dataset.left, 10);
      const current = s.answers[qid] && typeof s.answers[qid] === 'object' ? Object.assign({}, s.answers[qid]) : {};
      if (el.value === '') delete current[leftIdx];
      else current[leftIdx] = parseInt(el.value, 10);
      // Проверяем, что во всех полях есть выбор; иначе сохраняем объект с дырами — isAnswered вернёт false.
      s.answers[qid] = current;
    } else {
      return;
    }
    save();
    updatePrimaryState();
  });

  app.addEventListener('submit', function (event) {
    if (event.target && event.target.id === 'answer-form') event.preventDefault();
  });

  // Раскрытие вопросов в блоке «Все вопросы» запоминает последний открытый.
  app.addEventListener('toggle', function (event) {
    const details = event.target;
    if (!details || !details.classList || !details.classList.contains('review-all__item')) return;
    if (details.open) state.revealedQid = details.dataset.qid;
    else if (state.revealedQid === details.dataset.qid) state.revealedQid = null;
  }, true);

  function cssEscape(value) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(value);
    return String(value).replace(/["\\]/g, '\\$&');
  }

  const brandButton = document.querySelector('.brand');
  if (brandButton) {
    brandButton.addEventListener('click', function () {
      if (!modalEl.hidden) return;
      if (state.view === 'quiz' && state.session) {
        requestExit();
      } else if (state.view !== 'home') {
        state.view = 'home';
        state.result = null;
        state.revealAll = false;
        save();
        render(true);
      } else {
        scrollTop();
      }
    });
  }

  let modalReturnFocus = null;

  modalEl.addEventListener('click', function (event) {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    if (target.dataset.action === 'modal-cancel') closeModal();
    if (target.dataset.action === 'modal-confirm') confirmModal();
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !modalEl.hidden) {
      event.preventDefault();
      closeModal();
    }
  });

  /* ------------------------------- Таймер ------------------------------- */

  function tickTimer() {
    if (state.view !== 'quiz' || !state.session) return;
    const el = document.getElementById('timer');
    if (el) el.textContent = formatDuration(elapsedNow(state.session));
  }

  function startTimer() {
    clearInterval(timerId);
    tickTimer();
    timerId = setInterval(tickTimer, 1000);
  }

  /* ------------------------------- Рендер ------------------------------- */

  function render(shouldScroll) {
    clearInterval(timerId);
    timerId = null;

    if (state.view === 'quiz' && state.session) {
      app.innerHTML = quizTemplate();
      startTimer();
    } else if (state.view === 'result' && state.result) {
      app.innerHTML = resultTemplate();
    } else {
      state.view = 'home';
      app.innerHTML = homeTemplate();
    }

    if (shouldScroll) {
      scrollTop();
      app.focus({ preventScroll: true });
    }
  }

  /* -------------------------------- Старт -------------------------------- */

  sanitizeStored();
  if (state.session && state.session.resumedAt !== null) {
    state.view = 'quiz';
    render(false);
    showToast('Незаконченная попытка восстановлена');
  } else {
    state.view = 'home';
    render(false);
  }
})();
