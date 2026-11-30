import { insertionBetween, loadState, modes, normalizeState, normalizeTyping, sameCharacter, saveState } from './state.js';
import { buildDailyTask, studyHistory } from './study-task.js';
import { initCloud, queueCloudSync } from './cloud.js';

const $ = id => document.getElementById(id);
const dataRoot = new URL('../data/', import.meta.url).pathname;
const typing = $('typing');
const feedback = $('feedback');
const modeButtons = [...document.querySelectorAll('[data-mode]')];
const pageLinks = [...document.querySelectorAll('nav [data-page]')];
const pages = {
  home: null,
  words: null,
  articles: ['READING', '文章练习', '新概念英语第一册 · 按段输入课文'],
  settings: null,
};
const settingsControls = {
  'ignore-case': 'ignoreCase', sounds: 'sounds', 'auto-next': 'autoNext', repetitions: 'repetitions',
  'word-ignore-case': 'ignoreCase', 'word-auto-next': 'autoNext', 'word-repetitions': 'repetitions',
  'word-sounds': 'sounds', 'word-volume': 'volume',
  'typing-sound': 'typingSound', 'word-typing-sound': 'typingSound',
};
const modeNames = { copy: '跟写', spell: '拼写', listen: '听写', recall: '默写' };
const wordIdleTime = 180_000;

let state = loadState();
let wordBooks = [];
const bookCards = new Map();
let returnToLibrary = false;
let pickingPlanStart = false;
let selectingBook = false;
let activeBook;
let words = [];
let articles = [];
let wordByText = new Map();
let page = 'home';
let current = null;
let input = '';
let capturedEdit = null;
let revealed = false;
let solved = false;
let checkedWordInput = false;
let repetitions = 0;
let nextTimer = null;
let audio = null;
let audioEndHandler = null;
let typingAudio = null;
let pendingWordSpeech = false;
let wordSession = null;
let dailyTask = null;
let showGroupSummaryOnHome = false;
let previousWordMode = 'copy';
let recordPeriod = 'week';

function setAccess(allowed) {
  document.body.dataset.auth = allowed ? 'ready' : 'locked';
  $('auth-screen').hidden = allowed;
  document.querySelector('.sidebar').hidden = !allowed;
  $('app-main').hidden = !allowed;
  if (allowed) route();
  else {
    clearTimeout(nextTimer);
    stopAudio();
  }
}
let studyTick = performance.now();
let studyActivity = studyTick;
let studyVisible = !document.hidden;
let studyLastSave = studyTick;

function formatStudyTime(milliseconds) {
  const minutes = Math.floor(milliseconds / 60_000);
  const hours = Math.floor(minutes / 60);
  return hours ? hours + '小时' + (minutes % 60 ? minutes % 60 + '分钟' : '') : minutes + '分钟';
}

function updateStudyTime() {
  const now = performance.now();
  let changed = false;
  const practicing = document.body.dataset.auth === 'ready' && (page === 'words' || page === 'articles') && current;
  if (practicing && studyVisible && !wordSession?.paused) {
    const elapsed = Math.max(0, Math.min(now, studyActivity + wordIdleTime) - studyTick);
    if (elapsed) {
      const day = dateKey(new Date());
      state.studyTime[day] = (state.studyTime[day] ?? 0) + Math.round(elapsed);
      changed = true;
      if (now - studyLastSave >= 10_000) {
        persist();
        studyLastSave = now;
      }
    }
  }
  studyTick = now;
  studyVisible = !document.hidden;
  return changed;
}

function markStudyActivity() {
  updateStudyTime();
  studyActivity = studyTick;
}

function persist() {
  if (!saveState(state)) {
    $('error').textContent = '浏览器无法保存数据。本次练习仍可进行，可在设置中导出备份。';
    $('error').hidden = false;
  } else {
    queueCloudSync();
  }
}

async function applyCloudState(value) {
  const restored = normalizeState(value);
  const loadedBook = await loadWordBook(restored.book);
  state = restored;
  activateWordBook(loadedBook);
  saveState(state);
  renderSettings();
  route();
}

async function getJSON(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(path + ' (' + response.status + ')');
  return response.json();
}

async function loadWordBook(id) {
  const book = wordBooks.find(entry => entry.id === id) ?? wordBooks[0];
  if (book === activeBook) return { book, entries: words };
  const entries = (await getJSON(dataRoot + book.path.replace(/^\/?data\//, ''))).filter(entry => typeof entry.word === 'string' && entry.word.trim());
  if (entries.length !== book.length) throw new Error('Unexpected word count: ' + book.id);
  return { book, entries };
}

function activateWordBook({ book, entries }) {
  if (activeBook !== book) wordSession = null;
  activeBook = book;
  words = entries;
  wordByText = new Map(entries.map(entry => [entry.word, entry]));
  state.book = book.id;
  for (const [id, card] of bookCards) card.setAttribute('aria-pressed', String(id === book.id));
  $('jump-index').max = entries.length;
  $('library-title').textContent = book.name + ' 词表';
}

function parseArticle(article) {
  const lines = text => (text ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const translations = lines(article.textTranslate);
  return {
    ...article,
    paragraphs: lines(article.text).map((line, index) => ({
      text: normalizeTyping(line).replace(/\s+/g, ' '),
      translation: translations[index] ?? '',
      audioTime: article.lrcPosition?.[index],
    })),
  };
}

const selectedArticle = () => articles.find(article => article.id === state.article) ?? articles[0];
const wordPositionKey = () => activeBook.id === 'cet4' ? 'words' : 'word:' + activeBook.id;
const freePositionKey = () => 'free:' + activeBook.id;
const positionKey = () => page === 'articles' ? 'article:' + selectedArticle().id : freePositionKey();
const itemCount = () => page === 'articles' ? selectedArticle().paragraphs.length : dailyTask?.indices.length ?? words.length;
const position = () => Math.min(dailyTask?.cursor ?? state.positions[positionKey()] ?? (page === 'words' ? wordOffset() : 0), itemCount());
const submissionMode = () => page !== 'articles' && (state.mode === 'recall' || state.mode === 'listen');
const characters = text => Array.from(text);
const same = (left, right) => sameCharacter(left, right, state.settings.ignoreCase);

function stopAudio() {
  pendingWordSpeech = false;
  if (audio) {
    audio.pause();
    if (audioEndHandler) audio.removeEventListener('timeupdate', audioEndHandler);
    audio = null;
    audioEndHandler = null;
  }
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

function setFeedback(text = '', type = '') {
  feedback.textContent = text;
  feedback.className = type;
}

function setPosition(index, focus = true) {
  if (refreshExpiredTask()) return;
  markWordActivity();
  const next = Math.max(0, Math.min(itemCount(), index));
  if (dailyTask) {
    dailyTask.cursor = index > position() ? nextPendingTaskIndex(dailyTask, next) : next;
  } else {
    state.positions[positionKey()] = next;
  }
  persist();
  if (isWordGroupFinished()) {
    returnHomeWithGroupSummary();
    return;
  }
  renderQuestion(focus);
  if (focus && page === 'words' && current) {
    const surface = $('typing-surface');
    const bounds = surface.getBoundingClientRect();
    if (bounds.top < 0 || bounds.bottom > window.innerHeight) surface.scrollIntoView({ block: 'center' });
  }
}

function renderStats() {
  const { completed, keys, right } = state.stats;
  $('completed').textContent = completed;
  $('accuracy').textContent = keys ? Math.round(right / keys * 100) + '%' : '—';
  $('mistakes').textContent = state.mistakes.filter(word => wordByText.has(word)).length;
}

function renderSettings() {
  for (const [id, key] of Object.entries(settingsControls)) {
    if ($(id).type === 'checkbox') $(id).checked = state.settings[key];
    else $(id).value = state.settings[key];
  }
}

function updateWordTimer() {
  if (!wordSession) return;
  const now = performance.now();
  const idleAt = wordSession.activity + wordIdleTime;
  if (current && !document.hidden && !wordSession.paused) {
    wordSession.elapsed += Math.max(0, Math.min(now, idleAt) - wordSession.tick);
  }
  wordSession.tick = now;
  const paused = wordSession.paused || now >= idleAt;
  const seconds = Math.floor(wordSession.elapsed / 1000);
  const timer = $('word-timer');
  timer.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  timer.setAttribute('aria-pressed', String(paused));
  timer.title = paused ? '恢复计时' : '暂停计时';
  timer.setAttribute('aria-label', timer.title + ' · ' + timer.textContent);
}

function markWordActivity() {
  if (!wordSession) return;
  const wasIdle = performance.now() >= wordSession.activity + wordIdleTime;
  updateWordTimer();
  wordSession.activity = wordSession.tick;
  if (wasIdle) updateWordTimer();
}

function renderWordToolbar() {
  if (!wordSession || page !== 'words' || !current) return;
  const index = Math.min(position(), itemCount() - 1);
  const wrong = wordSession.wrong.size;
  const mode = state.mode;
  const stageWrong = wordSession.wrongByMode[mode]?.size ?? 0;
  $('word-stage-position').textContent = (index + 1) + ' / ' + (stageWrong || '—') + ' / ' + itemCount();
  const stage = dailyTask ? (index < dailyTask.newCount ? '新词 · ' : '复习 · ') : '';
  $('word-stage-label').textContent = stage + modeNames[mode];
  $('word-session-total').textContent = (wrong || '—') + ' / ' + wordSession.completed.size;
  $('word-mask').setAttribute('aria-pressed', String(mode === 'recall'));
  $('word-translate').setAttribute('aria-pressed', String(state.settings.wordTranslation));
  wordSession.progress[mode] = index + Number(solved);
  for (const button of $('word-stages').querySelectorAll('[data-mode]')) {
    const progress = Math.min(1, (wordSession.progress[button.dataset.mode] ?? 0) / itemCount());
    button.firstElementChild.style.width = (progress * 100) + '%';
  }
  updateWordTimer();
}

function focusTyping() {
  typing.focus({ preventScroll: true });
}

function restoreWordTypingFocus() {
  if (page !== 'words' || !current || document.activeElement === typing) return;
  if (!window.matchMedia('(any-pointer: fine)').matches || document.querySelector('dialog[open]')) return;
  if (document.activeElement?.closest?.('input, textarea, select, [contenteditable]')) return;
  focusTyping();
}

function typingSelection() {
  return {
    start: characters(typing.value.slice(0, typing.selectionStart)).length,
    end: characters(typing.value.slice(0, typing.selectionEnd)).length,
  };
}

function dateKey(date) {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return date.getFullYear() + '-' + month + '-' + day;
}

function dailyGoal() {
  return Math.min(dailyGoalMax(), state.studyPlans[activeBook.id]?.dailyGoal ?? state.settings.dailyGoal);
}

const dailyGoalMax = () => Math.min(500, words.length);
const reviewRatio = () => state.studyPlans[activeBook.id]?.reviewRatio ?? 3;
const wordOffset = () => Math.min(words.length, state.positions[wordPositionKey()] ?? 0);

function taskFinishedWords(task) {
  return new Set([...(state.history[task.date]?.books[activeBook.id] ?? []), ...state.mastered]);
}

function nextPendingTaskIndex(task, start = 0) {
  const finished = taskFinishedWords(task);
  for (let index = start; index < task.indices.length; index++) {
    if (!finished.has(words[task.indices[index]].word)) return index;
  }
  return task.indices.length;
}

function buildWordGroup(date, extraGroup = false) {
  return buildDailyTask({
    words, date, offset: wordOffset(), dailyGoal: dailyGoal(), reviewRatio: reviewRatio(),
    history: state.history, bookId: activeBook.id, mastered: state.mastered, extraGroup,
  });
}

function getDailyTask() {
  const date = dateKey(new Date());
  let task = state.dailyTasks[activeBook.id];
  if (task?.date === date && task.indices.every(index => index < words.length)) {
    const cursor = nextPendingTaskIndex(task, task.cursor);
    if (cursor !== task.cursor) {
      task.cursor = cursor;
      persist();
    }
    return task;
  }
  task = buildWordGroup(date);
  state.dailyTasks[activeBook.id] = task;
  persist();
  return task;
}

function startNextWordGroup() {
  const task = state.dailyTasks[activeBook.id];
  if (!task) return;
  if (task.date !== dateKey(new Date())) {
    enterWordPractice();
    return;
  }
  if (nextPendingTaskIndex(task) < task.indices.length) return;
  const next = buildWordGroup(task.date, true);
  if (!next.indices.length) return;
  state.dailyTasks[activeBook.id] = next;
  persist();
  enterWordPractice();
}

function resumeWordGroup() {
  const task = state.dailyTasks[activeBook.id];
  if (!task) return;
  if (task.date === dateKey(new Date())) {
    task.cursor = nextPendingTaskIndex(task);
    persist();
  }
  enterWordPractice();
}

function enterWordPractice() {
  $('word-group-summary').close();
  location.hash = 'words-study';
}

function isWordGroupFinished() {
  return Boolean(dailyTask && dailyTask.cursor >= dailyTask.indices.length);
}

function returnHomeWithGroupSummary() {
  clearTimeout(nextTimer);
  stopAudio();
  showGroupSummaryOnHome = true;
  location.replace('#words');
}

function showWordGroupSummary() {
  if (page !== 'home' || !showGroupSummaryOnHome || document.querySelector('dialog[open]')) return;
  showGroupSummaryOnHome = false;
  const task = state.dailyTasks[activeBook.id];
  if (!task || task.cursor < task.indices.length) return;
  const dialog = $('word-group-summary');
  const pending = nextPendingTaskIndex(task) < task.indices.length;
  const nextCount = pending ? 0 : buildWordGroup(task.date, true).indices.length;
  $('word-group-title').textContent = pending ? '已到本组末尾'
    : task.indices.length ? '本组练习已完成'
    : nextCount ? '今日目标已达成' : '当前进度后没有待练的新词';
  $('word-group-description').textContent = pending ? '还可以继续练习本组未完成的单词。'
    : nextCount ? '下一组还有 ' + nextCount + ' 个新词。'
    : '当前进度后没有新的单词，可以返回学习首页。';
  $('next-study-group').hidden = !nextCount;
  $('continue-word-group').hidden = !pending;
  dialog.showModal();
}

function refreshExpiredTask() {
  if (!dailyTask || dailyTask.date === dateKey(new Date())) return false;
  route();
  return true;
}

function updateWordOffset() {
  const { previous, today } = studyHistory(state.history, activeBook.id, dateKey(new Date()));
  const mastered = new Set(state.mastered);
  let offset = wordOffset();
  while (offset < words.length) {
    const word = words[offset].word;
    if (!mastered.has(word) && !today.has(word) && !previous.has(word)) break;
    offset++;
  }
  state.positions[wordPositionKey()] = offset;
}

function renderDashboard() {
  const now = new Date();
  const todayKey = dateKey(now);
  const today = state.history[todayKey];
  const learned = new Set(Object.values(state.history).flatMap(day => day.books[activeBook.id] ?? []).filter(word => wordByText.has(word)));
  const todayWords = (today?.books[activeBook.id] ?? []).filter(word => wordByText.has(word));
  const { previous: earlierWords } = studyHistory(state.history, activeBook.id, todayKey);
  const todayNewWords = todayWords.filter(word => !earlierWords.has(word)).length;
  const goal = dailyGoal();
  const left = words.length - wordOffset();
  $('home-book-name').textContent = activeBook.name;
  $('home-book-description').textContent = activeBook.description;
  $('home-progress').max = words.length;
  $('home-progress').value = learned.size;
  $('home-progress-text').textContent = learned.size + ' / ' + words.length + ' 词';
  $('home-estimate').textContent = left ? '从当前学习位置预计还需 ' + Math.ceil(left / goal) + ' 天' : '已到词书末尾';
  $('home-plan-summary').textContent = '每日 ' + goal + ' 个新词 · 计划复习上限 ' + (goal * reviewRatio()) + ' 个词';
  $('home-today').textContent = todayWords.length;
  $('home-remaining').textContent = Math.max(0, goal - todayNewWords);
  $('home-today-time').textContent = formatStudyTime(state.studyTime[todayKey] ?? 0);
  $('home-days').textContent = new Set([...Object.keys(state.history), ...Object.keys(state.studyTime)]).size;
  $('home-total-time').textContent = formatStudyTime(Object.values(state.studyTime).reduce((sum, duration) => sum + duration, 0));
  const task = state.dailyTasks[activeBook.id];
  $('start-learning').textContent = task?.date === todayKey && task.cursor > 0
    ? (task.cursor >= task.indices.length ? '继续学习 →' : '继续本组 →')
    : '开始学习 →';

  renderStudyRecords(now);
}

function renderStudyRecords(now = new Date()) {
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  if (recordPeriod === 'week') first.setDate(now.getDate() - (now.getDay() + 6) % 7);
  const length = recordPeriod === 'week' ? 7 : new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const days = Array.from({ length }, (_, offset) => {
    const date = new Date(first);
    date.setDate(first.getDate() + offset);
    const key = dateKey(date);
    const books = Object.values(state.history[key]?.books ?? {});
    return { date, key, words: new Set(books.flat()).size };
  });
  const max = Math.max(1, ...days.map(day => day.words));
  const chart = $('home-records');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 620 135');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  for (const y of [25, 72, 120]) {
    const grid = document.createElementNS(svg.namespaceURI, 'line');
    grid.setAttribute('x1', '10');
    grid.setAttribute('x2', '610');
    grid.setAttribute('y1', y);
    grid.setAttribute('y2', y);
    grid.setAttribute('class', 'study-chart-grid');
    svg.append(grid);
  }
  const points = days.map(({ words }, index) => ({
    x: 10 + index * 600 / (length - 1),
    y: 120 - words / max * 95,
  }));
  const line = document.createElementNS(svg.namespaceURI, 'polyline');
  line.setAttribute('points', points.map(({ x, y }) => x + ',' + y).join(' '));
  line.setAttribute('class', 'study-chart-line');
  svg.append(line);
  days.forEach(({ key, words }, index) => {
    const point = document.createElementNS(svg.namespaceURI, 'circle');
    const title = document.createElementNS(svg.namespaceURI, 'title');
    point.setAttribute('cx', points[index].x);
    point.setAttribute('cy', points[index].y);
    point.setAttribute('r', recordPeriod === 'week' ? '4' : '3');
    point.setAttribute('class', 'study-chart-point' + (key === dateKey(now) ? ' is-today' : ''));
    title.textContent = key + '，学习 ' + words + ' 词';
    point.append(title);
    svg.append(point);
  });
  const labels = document.createElement('div');
  labels.className = 'study-chart-dates';
  labels.style.setProperty('--days', String(length));
  labels.replaceChildren(...days.map(({ date, key, words }) => {
    const label = document.createElement('span');
    const dayNumber = date.getDate();
    label.textContent = recordPeriod === 'week' ? '日一二三四五六'[date.getDay()]
      : dayNumber === 1 || dayNumber === length || (dayNumber % 5 === 0 && length - dayNumber >= 3) ? dayNumber : '';
    label.title = key + '，学习 ' + words + ' 词';
    if (key === dateKey(now)) label.className = 'is-today';
    return label;
  }));
  chart.setAttribute('aria-label', (recordPeriod === 'week' ? '本周' : '本月') + '每日学习单词数：' + days.map(({ date, words }) => date.getDate() + '日 ' + words + '词').join('，'));
  chart.replaceChildren(svg, labels);
  for (const button of document.querySelectorAll('[data-period]')) {
    button.setAttribute('aria-pressed', String(button.dataset.period === recordPeriod));
  }
}

function studyPlanDraft() {
  const daily = $('plan-daily').valueAsNumber;
  const start = $('plan-position').valueAsNumber;
  const ratio = $('plan-review-ratio').valueAsNumber;
  return {
    daily: Number.isInteger(daily) && daily >= 1 && daily <= dailyGoalMax() ? daily : null,
    start: Number.isInteger(start) && start >= 0 && start <= words.length ? start : null,
    ratio: Number.isInteger(ratio) && ratio >= 0 && ratio <= 10 ? ratio : null,
  };
}

function renderStudyPlan() {
  const { daily, start, ratio } = studyPlanDraft();
  if (daily !== null) $('plan-daily-range').value = daily;
  if (start !== null) $('plan-position-range').value = start;
  $('plan-days').textContent = daily !== null && start !== null ? Math.ceil((words.length - start) / daily) : '—';
  $('plan-review-limit').textContent = daily !== null && ratio !== null ? daily * ratio : '—';
  $('plan-ratio-minus').disabled = ratio === 0;
  $('plan-ratio-plus').disabled = ratio === 10;
}

function openStudyPlan() {
  for (const id of ['plan-position', 'plan-position-range']) $(id).max = words.length;
  for (const id of ['plan-daily', 'plan-daily-range']) $(id).max = dailyGoalMax();
  $('plan-total').textContent = words.length;
  $('plan-position-max').textContent = words.length;
  $('plan-daily-max').textContent = dailyGoalMax();
  $('plan-position').value = wordOffset();
  $('plan-daily').value = dailyGoal();
  $('plan-review-ratio').value = reviewRatio();
  renderStudyPlan();
  $('study-plan').showModal();
}

function bindStudyPlan() {
  $('study-plan-open').addEventListener('click', openStudyPlan);
  for (const id of ['study-plan-close', 'study-plan-cancel']) {
    $(id).addEventListener('click', () => $('study-plan').close());
  }
  for (const id of ['plan-position', 'plan-daily', 'plan-review-ratio']) {
    $(id).addEventListener('input', renderStudyPlan);
  }
  for (const id of ['plan-position', 'plan-daily']) {
    $(id + '-range').addEventListener('input', event => {
      $(id).value = event.target.value;
      renderStudyPlan();
    });
  }
  for (const [id, step] of [['plan-ratio-minus', -1], ['plan-ratio-plus', 1]]) {
    $(id).addEventListener('click', () => {
      $('plan-review-ratio').value = Math.max(0, Math.min(10, (studyPlanDraft().ratio ?? 0) + step));
      renderStudyPlan();
    });
  }
  $('plan-pick-position').addEventListener('click', () => openLibrary(true));
  $('study-plan-form').addEventListener('submit', event => {
    event.preventDefault();
    const { daily, start, ratio } = studyPlanDraft();
    if (daily === null || start === null || ratio === null) return;
    if (daily !== dailyGoal() || start !== wordOffset() || ratio !== reviewRatio()) {
      delete state.dailyTasks[activeBook.id];
    }
    state.studyPlans[activeBook.id] = { dailyGoal: daily, reviewRatio: ratio };
    state.positions[wordPositionKey()] = start;
    persist();
    renderDashboard();
    $('study-plan').close();
    $('goal-feedback').textContent = '学习计划已保存。';
  });
}

function route() {
  if (updateStudyTime()) persist();
  const hash = location.hash.slice(1);
  if (hash === 'account') {
    location.replace('#settings');
    return;
  }
  page = hash === 'words-free' || hash === 'words-study' ? 'words'
    : hash === 'words' || hash === 'home' ? 'home'
    : Object.hasOwn(pages, hash) ? hash : 'home';
  const task = hash === 'words-study' ? getDailyTask() : null;
  if (task !== dailyTask) wordSession = null;
  dailyTask = task;
  if (isWordGroupFinished()) {
    returnHomeWithGroupSummary();
    return;
  }
  if (page !== 'home') {
    showGroupSummaryOnHome = false;
    if ($('word-group-summary').open) $('word-group-summary').close();
  }
  if (page !== 'words') wordSession = null;
  else if (!wordSession) {
    const now = performance.now();
    wordSession = {
      elapsed: 0, tick: now, activity: now, paused: false,
      wrong: new Set(), wrongByMode: {}, completed: new Set(), progress: {},
    };
  }
  document.body.dataset.page = page;
  $('page-header').hidden = !pages[page];
  const [category, title, description] = pages[page] ?? ['', '', ''];
  $('category').textContent = category;
  $('title').textContent = title;
  $('description').textContent = description;
  for (const link of pageLinks) {
    if (link.dataset.page === (page === 'home' ? 'words' : page)) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('settings').hidden = page !== 'settings';
  $('dashboard').hidden = page !== 'home';
  if (page === 'home') {
    $('goal-feedback').textContent = '';
    renderDashboard();
  }
  renderQuestion(window.matchMedia('(any-pointer: fine)').matches);
  studyTick = studyActivity = performance.now();
  showWordGroupSummary();
}

function renderQuestion(focus) {
  clearTimeout(nextTimer);
  stopAudio();
  current = null;
  input = typing.value = '';
  capturedEdit = null;
  revealed = solved = checkedWordInput = false;
  repetitions = 0;
  typing.readOnly = false;
  setFeedback();
  $('empty').hidden = true;
  if (page === 'settings' || page === 'home') {
    $('practice').hidden = true;
    return;
  }

  const total = itemCount();
  const index = position();
  const article = page === 'articles';
  const item = article ? selectedArticle().paragraphs[index] : words[dailyTask ? dailyTask.indices[index] : index];
  $('practice').hidden = false;
  $('word-toolbar').hidden = page !== 'words' || !item;
  $('word-home').hidden = page !== 'words';
  $('article-choice').hidden = !article;
  if (article) $('article').value = selectedArticle().id;
  $('question').hidden = !item;
  for (const id of ['stats', 'hint']) $(id).hidden = !item || page === 'words';
  if (!item) {
    $('empty').hidden = false;
    return;
  }
  const explanation = article ? item.translation : (item.trans ?? []).map(entry =>
    [entry.pos, entry.cn].filter(Boolean).join(' ')).join('；');
  current = {
    text: article ? item.text : normalizeTyping(item.word),
    word: article ? null : item.word,
    phonetic: article ? '' : item.phonetic0 || item.phonetic1,
    explanation,
    audioTime: item.audioTime,
  };
  for (const button of modeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === state.mode));
  }
  $('source').textContent = article ? selectedArticle().title : activeBook.name;
  $('position').textContent = (index + 1) + ' / ' + total;
  $('progress').max = total;
  $('progress').value = index + 1;
  $('prompt').textContent = article ? '输入下方课文' : '';
  $('detail').textContent = state.mode === 'listen' && !article ? '' : explanation;
  for (const id of ['word-pronunciation', 'word-status-actions', 'word-notes']) $(id).hidden = page !== 'words';
  if (page === 'words') {
    renderWordNotes(item);
    renderWordStatus();
  }
  $('previous').disabled = position() === 0;
  if (!article && state.mode === 'copy' && state.settings.repetitions > 1) renderRepetitionCount();
  renderLetters();
  renderStats();
  renderWordToolbar();
  const modalOpen = document.querySelector('dialog[open]');
  if (focus && !modalOpen) focusTyping();
  if (page === 'words') {
    if (modalOpen) pendingWordSpeech = true;
    else speak(current.text, true);
  }
}

function renderWordStatus() {
  const mastered = state.mastered.includes(current.word);
  const favorite = state.favorites.includes(current.word);
  $('word-mastered').setAttribute('aria-pressed', String(mastered));
  $('word-mastered').title = mastered ? '取消已掌握' : '标记为已掌握';
  $('word-favorite').setAttribute('aria-pressed', String(favorite));
  $('word-favorite').title = favorite ? '取消收藏' : '收藏单词';
}

function toggleWordStatus(key) {
  const list = state[key];
  const index = list.indexOf(current.word);
  if (index === -1) list.push(current.word);
  else list.splice(index, 1);
  if (key === 'mastered' && index === -1) {
    updateWordOffset();
    setPosition(position() + 1);
    return;
  }
  persist();
  renderWordStatus();
  restoreWordTypingFocus();
}

function renderRepetitionCount() {
  $('prompt').textContent = '第 ' + (repetitions + 1) + ' / ' + state.settings.repetitions + ' 遍';
}

function addWordHighlight(element, text, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp('\\b' + escaped + '\\b', 'gi');
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    element.append(text.slice(end, match.index));
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    element.append(mark);
    end = match.index + match[0].length;
  }
  element.append(text.slice(end));
}

function renderWordNotes(word) {
  const definitions = document.createDocumentFragment();
  for (const entry of (word.trans ?? []).filter(entry => entry.cn)) {
    const label = document.createElement('dt');
    const definition = document.createElement('dd');
    label.textContent = entry.pos || '释义';
    definition.textContent = entry.cn;
    definitions.append(label, definition);
  }
  $('word-definitions').replaceChildren(definitions);
  const extras = document.createDocumentFragment();
  for (const [title, entries, synonyms] of [
    ['例句', word.sentences, false], ['短语', word.phrases, false], ['近义词', word.synos, true],
  ]) {
    if (!entries?.length) continue;
    const block = document.createElement('section');
    block.className = 'word-note-group';
    const heading = document.createElement('h2');
    heading.textContent = title;
    const list = document.createElement('ul');
    for (const entry of entries.slice(0, 3)) {
      const english = synonyms ? (entry.ws ?? []).join(' / ') : entry.c;
      if (!english) continue;
      const row = document.createElement('li');
      const line = document.createElement('p');
      addWordHighlight(line, english, word.word);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'audio-link';
      button.setAttribute('aria-label', '朗读 ' + english);
      button.textContent = '♪';
      button.addEventListener('click', () => hear(english));
      line.append(button);
      const translation = document.createElement('p');
      translation.className = 'word-note-translation';
      translation.textContent = entry.cn ?? '';
      row.append(line, translation);
      list.append(row);
    }
    if (!list.childElementCount) continue;
    block.append(heading, list);
    extras.append(block);
  }
  $('word-extras').replaceChildren(extras);
}

function renderLetters() {
  const answer = characters(current.text);
  const typed = characters(input);
  const caret = typingSelection().start;
  const fragment = document.createDocumentFragment();
  const showInputColors = !submissionMode() || revealed || checkedWordInput || solved;
  const showAnswer = page === 'articles' || state.mode === 'copy' || revealed || solved;
  if (page === 'words') {
    $('word-audio').textContent = showAnswer && current.phonetic ? '/ ' + current.phonetic + ' /' : '读音';
    $('word-definitions').hidden = !state.settings.wordTranslation || (state.mode === 'listen' && !showAnswer);
    $('word-extras').hidden = !showAnswer;
    $('word-notes').classList.toggle('translations-hidden', !state.settings.wordTranslation);
    $('detail').textContent = $('word-definitions').hidden ? '' : current.explanation;
  }
  $('accessible-answer').textContent = showAnswer
    ? current.text
    : state.mode === 'spell' ? '字符数：' + answer.length : '';
  const length = submissionMode() && !showAnswer ? Math.max(1, typed.length) : Math.max(answer.length, typed.length);
  for (let index = 0; index < length; index++) {
    const span = document.createElement('span');
    if (index < typed.length && showInputColors) {
      span.className = same(typed[index], answer[index]) ? 'correct' : 'incorrect';
    } else if (index >= typed.length) {
      span.className = page === 'words' && checkedWordInput ? 'incorrect' : 'pending';
    }
    if (index === caret && !solved) span.classList.add('cursor');
    span.textContent = typed[index] ?? (showAnswer ? answer[index] : '·');
    fragment.append(span);
  }
  if (!solved && caret === length) {
    const end = document.createElement('span');
    end.className = 'cursor cursor-end';
    fragment.append(end);
  }
  $('letters').replaceChildren(fragment);
}

function playEffect(name) {
  if (!state.settings.sounds || !state.settings.volume) return;
  const effect = new Audio(dataRoot + 'sound/' + name + '.wav');
  effect.volume = state.settings.volume / 100;
  effect.play().catch(() => {});
}

function playTypingSound(preview = false) {
  if ((!preview && !state.settings.typingSound) || !state.settings.volume) return;
  typingAudio ??= new Audio(dataRoot + 'sound/key-tap.wav');
  typingAudio.volume = state.settings.volume / 100;
  typingAudio.currentTime = 0;
  typingAudio.play().catch(() => {});
}

function recordMistake() {
  if (current.word && !state.mistakes.includes(current.word)) state.mistakes.push(current.word);
  if (wordSession) {
    wordSession.wrong.add(current.word);
    (wordSession.wrongByMode[state.mode] ??= new Set()).add(current.word);
  }
  renderWordToolbar();
}

function complete() {
  playEffect('correct');
  if (page !== 'articles' && state.mode === 'copy' && ++repetitions < state.settings.repetitions) {
    input = typing.value = '';
    checkedWordInput = false;
    renderRepetitionCount();
    setFeedback();
    renderLetters();
    persist();
    return;
  }
  solved = typing.readOnly = true;
  wordSession?.completed.add(current.word);
  state.stats.completed++;
  const today = dateKey(new Date());
  const day = state.history[today] ??= { completed: 0, books: Object.create(null) };
  day.completed++;
  if (current.word) {
    const studied = day.books[activeBook.id] ??= [];
    if (!studied.includes(current.word)) studied.push(current.word);
    updateWordOffset();
  }
  if (page === 'words') setFeedback();
  else setFeedback('拼写正确。', 'good');
  renderLetters();
  renderStats();
  renderWordToolbar();
  persist();
  if (state.settings.autoNext) {
    nextTimer = setTimeout(() => setPosition(position() + 1), 420);
  }
}

function isCorrect() {
  const typed = characters(input);
  const answer = characters(current.text);
  return typed.length === answer.length && typed.every((char, index) => same(char, answer[index]));
}

function countInput(answer, typed, range) {
  let wrong = false;
  for (let index = range.start; index < range.end; index++) {
    state.stats.keys++;
    if (same(typed[index], answer[index])) state.stats.right++;
    else wrong = true;
  }
  return wrong;
}

function consumeInput(event) {
  if (!current || typing.readOnly || event.isComposing) return;
  markWordActivity();
  const nextInput = normalizeTyping(typing.value);
  if (nextInput === input && !capturedEdit) return;
  if (nextInput !== input && !['insertFromPaste', 'insertFromDrop', 'historyUndo', 'historyRedo'].includes(event.inputType)) {
    playTypingSound();
  }
  let wrong = false;
  if (page === 'articles') {
    const typed = characters(nextInput);
    const before = characters(input);
    const range = capturedEdit ?? insertionBetween(before, typed);
    const start = Math.min(range.start, typed.length);
    const end = capturedEdit ? Math.max(start, typed.length - (before.length - range.end)) : range.end;
    wrong = end > start && countInput(characters(current.text), typed, { start, end });
  } else if (nextInput !== input) {
    checkedWordInput = false;
  }
  capturedEdit = null;
  if (typing.value !== nextInput) {
    const cursor = typing.selectionStart;
    typing.value = nextInput;
    typing.setSelectionRange(cursor, cursor);
  }
  input = nextInput;
  setFeedback();
  if (page === 'words') {
    renderLetters();
    return;
  }
  if (wrong) {
    setFeedback('有字符不匹配，按退格键或移动光标修改。', 'bad');
    playEffect('beep');
  }
  renderLetters();
  renderStats();
  if (isCorrect()) complete();
  persist();
}

function submit(advance = false) {
  if (refreshExpiredTask()) return;
  if (isWordGroupFinished()) {
    returnHomeWithGroupSummary();
    return;
  }
  if (!current) return;
  markWordActivity();
  if (solved) {
    setPosition(position() + 1);
    return;
  }
  if (!input) {
    if (page !== 'words') setFeedback('请输入内容再提交。');
    return;
  }
  if (page === 'words') {
    if (checkedWordInput) return;
    const typed = characters(input);
    countInput(characters(current.text), typed, { start: 0, end: typed.length });
  }
  if (isCorrect()) {
    complete();
    if (advance && solved && !state.settings.autoNext) setPosition(position() + 1);
    return;
  }
  if (page === 'words') {
    checkedWordInput = true;
    recordMistake();
    if (submissionMode()) revealed = true;
    if (revealed) setFeedback('参考答案：' + current.text, 'bad');
  } else {
    setFeedback('还有字符需要修改。', 'bad');
  }
  playEffect('beep');
  renderLetters();
  renderStats();
  persist();
}

function speak(text = current?.text, automatic = false) {
  if (!current) return;
  stopAudio();
  if (automatic && !state.settings.volume) return;
  const article = page === 'articles' ? selectedArticle() : null;
  if (article?.audioSrc && current.audioTime) {
    const [start, end] = current.audioTime;
    audio = new Audio(dataRoot + article.audioSrc.replace(/^\/?data\//, ''));
    audio.volume = state.settings.volume / 100;
    audio.currentTime = start;
    audioEndHandler = () => { if (audio.currentTime >= end) audio.pause(); };
    audio.addEventListener('timeupdate', audioEndHandler);
    audio.play().catch(() => setFeedback('音频无法播放。', 'bad'));
  } else if ('speechSynthesis' in window) {
    if (automatic && navigator.userActivation?.hasBeenActive === false) {
      pendingWordSpeech = true;
      return;
    }
    const question = current;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'en-US';
    utterance.rate = 0.9;
    utterance.volume = state.settings.volume / 100;
    utterance.onerror = event => {
      if (current !== question) return;
      if (automatic) {
        if (event.error === 'not-allowed') pendingWordSpeech = true;
      } else if (!['canceled', 'interrupted'].includes(event.error)) {
        setFeedback('发音不可用，请检查浏览器的英语语音设置。', 'bad');
      }
    };
    window.speechSynthesis.speak(utterance);
  } else if (!automatic) {
    setFeedback('当前浏览器不支持语音播放。', 'bad');
  }
}

function retryWordSpeech() {
  if (pendingWordSpeech && page === 'words' && current && !document.querySelector('dialog[open]')) {
    speak(current.text, true);
  }
}

function hear(text) {
  speak(text);
  if (window.matchMedia('(any-pointer: fine)').matches) focusTyping();
}

function openWord(index) {
  if (!Number.isInteger(index) || index < 0 || index >= words.length) return;
  if (pickingPlanStart) {
    $('plan-position').value = index;
    renderStudyPlan();
    $('library').close();
    return;
  }
  $('library').close();
  if (page === 'words' && dailyTask) {
    const taskIndex = dailyTask.indices.indexOf(index);
    if (taskIndex >= 0 && !taskFinishedWords(dailyTask).has(words[index].word)) {
      setPosition(taskIndex);
      return;
    }
  }
  if (page === 'home' || dailyTask) {
    state.positions[freePositionKey()] = index;
    persist();
    location.hash = 'words-free';
  } else {
    setPosition(index);
  }
}

function openLibrary(pickPlanStart = false) {
  clearTimeout(nextTimer);
  pickingPlanStart = pickPlanStart;
  $('library-switch-book').hidden = pickingPlanStart;
  const offset = pickingPlanStart
    ? studyPlanDraft().start ?? wordOffset()
    : (dailyTask?.indices[dailyTask.cursor] ?? (page === 'words' && !dailyTask ? position() : wordOffset()));
  $('jump-index').value = Math.min(offset + 1, words.length);
  searchWords();
  $('library').showModal();
  $('search').focus();
}

function openBookPicker(fromLibrary = false) {
  clearTimeout(nextTimer);
  returnToLibrary = fromLibrary;
  if (fromLibrary) $('library').close();
  $('book-picker-status').textContent = '';
  $('book-picker').showModal();
  bookCards.get(activeBook.id).focus();
}

function buildBookCards() {
  const fragment = document.createDocumentFragment();
  const numberFormat = new Intl.NumberFormat('zh-CN');
  for (const book of wordBooks) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'book-card';
    const title = document.createElement('span');
    title.className = 'book-card-name';
    title.textContent = book.name;
    const count = document.createElement('span');
    count.className = 'book-card-count';
    count.textContent = numberFormat.format(book.length) + ' 词';
    card.append(title, count);
    card.addEventListener('click', () => selectWordBook(book.id));
    bookCards.set(book.id, card);
    fragment.append(card);
  }
  $('book-cards').replaceChildren(fragment);
}

async function selectWordBook(id) {
  if (selectingBook) return;
  const picker = $('book-picker');
  if (id === activeBook.id) {
    picker.close();
    return;
  }
  selectingBook = true;
  const controls = [$('book-picker-close'), ...bookCards.values()];
  for (const control of controls) control.disabled = true;
  $('book-picker-status').textContent = '正在加载词书…';
  let loaded = false;
  try {
    activateWordBook(await loadWordBook(id));
    persist();
    $('search').value = '';
    if (page === 'home' || page === 'words') route();
    loaded = true;
  } catch {
    $('book-picker-status').textContent = '无法加载所选词书，请重试。';
  } finally {
    selectingBook = false;
    for (const control of controls) control.disabled = false;
  }
  if (loaded) picker.close();
  else bookCards.get(id).focus();
}

function searchWords() {
  const term = $('search').value.trim().toLowerCase();
  const results = $('search-results');
  results.replaceChildren();
  if (!term) {
    $('search-status').textContent = words.length + ' 个词条';
    return;
  }
  const matches = words.map((word, index) => ({ word, index }))
    .filter(({ word }) => word.word.toLowerCase().includes(term));
  for (const { word, index } of matches.slice(0, 30)) {
    const row = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button secondary';
    button.textContent = (index + 1) + ' · ' + word.word + '　' + (word.trans?.[0]?.cn ?? '');
    button.addEventListener('click', () => openWord(index));
    row.append(button);
    results.append(row);
  }
  $('search-status').textContent = matches.length > 30
    ? '找到 ' + matches.length + ' 项，显示前 30 项'
    : '找到 ' + matches.length + ' 项';
}

function changeMode(mode) {
  if (mode === state.mode) {
    focusTyping();
    return;
  }
  markWordActivity();
  if (state.mode !== 'recall') previousWordMode = state.mode;
  state.mode = mode;
  persist();
  renderQuestion(true);
}

function bindWordToolbar() {
  window.setInterval(updateWordTimer, 1000);
  document.addEventListener('visibilitychange', updateWordTimer);
  $('word-timer').addEventListener('click', () => {
    const paused = wordSession.paused || performance.now() >= wordSession.activity + wordIdleTime;
    markWordActivity();
    wordSession.paused = !paused;
    updateWordTimer();
    if (window.matchMedia('(any-pointer: fine)').matches) focusTyping();
  });
  $('word-next-mode').addEventListener('click', () => changeMode(modes[(modes.indexOf(state.mode) + 1) % modes.length]));
  $('word-mask').addEventListener('click', () => changeMode(state.mode === 'recall' ? previousWordMode : 'recall'));
  $('word-translate').addEventListener('click', () => {
    markWordActivity();
    state.settings.wordTranslation = !state.settings.wordTranslation;
    persist();
    renderLetters();
    renderWordToolbar();
    if (window.matchMedia('(any-pointer: fine)').matches) focusTyping();
  });
  for (const name of ['settings', 'volume']) {
    const dialog = $('word-' + name + '-dialog');
    $('word-' + name + '-open').addEventListener('click', () => {
      clearTimeout(nextTimer);
      renderSettings();
      dialog.showModal();
    });
    dialog.addEventListener('close', () => {
      if (page === 'words' && current && window.matchMedia('(any-pointer: fine)').matches) focusTyping();
    });
  }
  $('word-volume-preview').addEventListener('click', () => speak());
  $('word-typing-preview').addEventListener('click', () => playTypingSound(true));
}

function isWordConfirmationSpace() {
  if (page !== 'words' || !current) return false;
  if (solved || !current.text.includes(' ')) return true;
  const value = typing.value;
  if (!value) return true;
  if (typing.selectionStart < value.length) return false;
  return value.endsWith(' ') || value.split(' ').length >= current.text.split(' ').length;
}

function isSubmitKey(key) {
  return key === 'Enter' || (key === ' ' && isWordConfirmationSpace());
}

function handleUnfocusedTyping(event) {
  if (!current || event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target === typing || document.querySelector('dialog[open]')) return;
  if (page !== 'words' && event.target !== document.body) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;

  if (isSubmitKey(event.key)) {
    if (event.target.closest?.('button, a[href], summary, [role="button"]')) return;
    event.preventDefault();
    focusTyping();
    if (!event.repeat) submit(event.key === ' ');
    return;
  }
  if (typing.readOnly) return;
  const backspace = page === 'words' && event.key === 'Backspace';
  if (!backspace && characters(event.key).length !== 1) return;

  event.preventDefault();
  focusTyping();
  let start = typing.selectionStart;
  const end = typing.selectionEnd;
  if (backspace && start === end) {
    start -= characters(typing.value.slice(0, start)).at(-1)?.length ?? 0;
  }
  capturedEdit = backspace ? null : typingSelection();
  typing.setRangeText(backspace ? '' : event.key, start, end, 'end');
  consumeInput(event);
}

function bindEvents() {
  window.addEventListener('hashchange', route);
  for (const button of document.querySelectorAll('[data-period]')) {
    button.addEventListener('click', () => {
      recordPeriod = button.dataset.period;
      renderStudyRecords();
    });
  }
  window.setInterval(updateStudyTime, 1000);
  window.addEventListener('pagehide', () => { updateStudyTime(); persist(); });
  document.addEventListener('visibilitychange', () => { updateStudyTime(); persist(); });
  document.addEventListener('keydown', markStudyActivity);
  document.addEventListener('pointerdown', markStudyActivity);
  bindWordToolbar();
  bindStudyPlan();
  document.addEventListener('click', event => {
    if (event.detail > 0 && !event.target.closest?.('a[href]') && document.getSelection()?.isCollapsed !== false) {
      restoreWordTypingFocus();
    }
  });
  $('library').addEventListener('close', () => {
    pickingPlanStart = false;
    restoreWordTypingFocus();
    retryWordSpeech();
    showWordGroupSummary();
  });
  $('book-picker').addEventListener('cancel', event => {
    if (selectingBook) event.preventDefault();
  });
  $('book-picker').addEventListener('close', () => {
    if (returnToLibrary) {
      returnToLibrary = false;
      if (showGroupSummaryOnHome) showWordGroupSummary();
      else openLibrary();
    } else {
      restoreWordTypingFocus();
      retryWordSpeech();
    }
  });
  $('library-switch-book').addEventListener('click', () => openBookPicker(true));
  $('home-library').addEventListener('click', () => openBookPicker());
  $('typing-surface').addEventListener('click', focusTyping);
  typing.addEventListener('beforeinput', event => {
    if (event.isComposing || !event.inputType || event.inputType.startsWith('history')) return;
    if (event.cancelable && event.inputType === 'insertText' && event.data === ' ' && isWordConfirmationSpace()) {
      event.preventDefault();
      submit(true);
      return;
    }
    capturedEdit = event.inputType.startsWith('insert') ? typingSelection() : null;
  });
  typing.addEventListener('input', consumeInput);
  typing.addEventListener('compositionend', consumeInput);
  typing.addEventListener('selectionchange', () => {
    if (current && !solved && typing.value === input) renderLetters();
  });
  typing.addEventListener('keydown', event => {
    if (isSubmitKey(event.key) && !event.isComposing && event.keyCode !== 229 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      if (!event.repeat) submit(event.key === ' ');
    }
  });
  window.addEventListener('keydown', handleUnfocusedTyping);
  window.addEventListener('keydown', retryWordSpeech);
  window.addEventListener('click', retryWordSpeech);
  for (const button of modeButtons) {
    button.addEventListener('click', () => changeMode(button.dataset.mode));
  }
  $('article').addEventListener('change', () => {
    state.article = Number($('article').value);
    persist();
    renderQuestion(true);
  });
  $('speak').addEventListener('click', () => hear());
  $('word-audio').addEventListener('click', () => hear());
  $('word-mastered').addEventListener('click', () => toggleWordStatus('mastered'));
  $('word-favorite').addEventListener('click', () => toggleWordStatus('favorites'));
  $('word-skip').addEventListener('click', () => setPosition(position() + 1));
  $('reveal').addEventListener('click', () => {
    revealed = true;
    $('detail').textContent = current.explanation;
    setFeedback('参考答案：' + current.text);
    renderLetters();
    focusTyping();
  });
  $('previous').addEventListener('click', () => setPosition(position() - 1));
  $('next').addEventListener('click', () => setPosition(position() + 1));
  $('restart').addEventListener('click', () => setPosition(0));
  $('next-study-group').addEventListener('click', startNextWordGroup);
  $('continue-word-group').addEventListener('click', resumeWordGroup);
  $('word-group-home').addEventListener('click', () => $('word-group-summary').close());
  $('pick').addEventListener('click', () => openLibrary());
  $('search').addEventListener('input', searchWords);
  $('jump').addEventListener('submit', event => {
    event.preventDefault();
    openWord(Number($('jump-index').value) - 1);
  });
  for (const [id, key] of Object.entries(settingsControls)) {
    $(id).addEventListener('change', () => {
      const control = $(id);
      state.settings[key] = control.type === 'checkbox' ? control.checked : Number(control.value);
      persist();
    });
  }
  $('export').addEventListener('click', () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
    link.download = 'typewords-backup.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  $('import').addEventListener('change', async event => {
    const field = event.target;
    if (!field.files.length) return;
    try {
      const data = JSON.parse(await field.files[0].text());
      if (data?.version !== 1 || !data.settings || !data.positions || !Array.isArray(data.mistakes)) {
        throw new Error('Invalid TypeWords backup');
      }
      if (!window.confirm('用这个备份覆盖当前练习进度、错词和设置？')) return;
      const restored = normalizeState(data);
      const loadedBook = await loadWordBook(restored.book);
      state = restored;
      activateWordBook(loadedBook);
      persist();
      renderSettings();
      $('settings-feedback').textContent = '已导入备份。';
    } catch {
      $('settings-feedback').textContent = '无法导入，请选择这个版本导出的 JSON 备份。';
    } finally {
      field.value = '';
    }
  });
}

async function start() {
  renderSettings();
  try {
    const [catalog, book] = await Promise.all([
      getJSON(dataRoot + 'dicts/word-books.json'),
      getJSON(dataRoot + 'dicts/en/article/NCE_1.json'),
    ]);
    wordBooks = catalog;
    buildBookCards();
    activateWordBook(await loadWordBook(state.book));
    articles = book.map(parseArticle).filter(article => article.paragraphs.length);
    for (const article of articles) $('article').add(new Option(article.title, article.id));
    bindEvents();
    route();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register(new URL('./service-worker.js', import.meta.url))
        .then(() => caches.open('type2learn-static-v2'))
        .then(cache => cache.add(dataRoot + activeBook.path.replace(/^\/?data\//, '')))
        .catch(() => {});
    }
    initCloud({
      getState: () => state,
      applyState: applyCloudState,
      hasProgress: value => JSON.stringify(value) !== JSON.stringify(normalizeState()),
      onAccess: () => setAccess(true),
      onSignedOut: () => setAccess(false),
    });
  } catch {
    $('error').textContent = '无法加载练习数据。请从项目根目录用 Live Server 预览 web_src/index.html，或运行 web_server.py。';
    $('error').hidden = false;
    $('auth-status').textContent = '无法加载练习数据。请从项目根目录启动本地服务器后刷新。';
  }
}

start();
