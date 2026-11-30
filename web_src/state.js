const storageKey = 'typewords-native-v1';
export const modes = ['copy', 'spell', 'listen', 'recall'];
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const isBookId = value => typeof value === 'string' && /^[a-z0-9-]{1,40}$/.test(value);
const wordList = value => Array.isArray(value)
  ? [...new Set(value.filter(word => typeof word === 'string' && word.length <= 150))]
  : [];

export function normalizeState(value = {}) {
  const settings = value?.settings ?? {};
  const positions = Object.create(null);
  for (const [key, index] of Object.entries(value?.positions ?? {})) {
    if (key === 'words' || /^article:\d+$/.test(key) || /^(?:word|free):[a-z0-9-]{1,40}$/.test(key)) {
      positions[key] = count(index);
    }
  }
  const stats = value?.stats ?? {};
  const keys = count(stats.keys);
  const studyPlans = Object.create(null);
  for (const [id, plan] of Object.entries(value?.studyPlans ?? {})) {
    if (!isBookId(id) || !count(plan?.dailyGoal)) continue;
    studyPlans[id] = {
      dailyGoal: Math.min(500, plan.dailyGoal),
      reviewRatio: Number.isSafeInteger(plan.reviewRatio) ? Math.max(0, Math.min(10, plan.reviewRatio)) : 3,
    };
  }
  const dailyTasks = Object.create(null);
  for (const [id, task] of Object.entries(value?.dailyTasks ?? {})) {
    if (!isBookId(id) || !/^\d{4}-\d{2}-\d{2}$/.test(task?.date) || !Array.isArray(task.indices)) continue;
    const indices = task.indices.slice(0, 5500);
    if (!indices.every(index => Number.isSafeInteger(index) && index >= 0)) continue;
    dailyTasks[id] = {
      date: task.date,
      indices,
      newCount: Math.min(indices.length, count(task.newCount)),
      cursor: Math.min(indices.length, count(task.cursor)),
    };
  }
  const history = Object.create(null);
  for (const [date, day] of Object.entries(value?.history ?? {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !count(day?.completed)) continue;
    const books = Object.create(null);
    for (const [id, entries] of Object.entries(day.books ?? {})) {
      if (isBookId(id)) books[id] = wordList(entries);
    }
    if (Array.isArray(day.words) && !Object.hasOwn(books, 'cet4')) books.cet4 = wordList(day.words);
    history[date] = { completed: day.completed, books };
  }
  const studyTime = Object.create(null);
  for (const [date, duration] of Object.entries(value?.studyTime ?? {})) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && count(duration)) studyTime[date] = duration;
  }
  return {
    version: 1,
    mode: modes.includes(value?.mode) ? value.mode : 'copy',
    article: count(value?.article),
    book: isBookId(value?.book) ? value.book : 'cet4',
    studyPlans,
    dailyTasks,
    positions,
    mistakes: wordList(value?.mistakes),
    mastered: wordList(value?.mastered),
    favorites: wordList(value?.favorites),
    stats: { keys, right: Math.min(keys, count(stats.right)), completed: count(stats.completed) },
    history,
    studyTime,
    settings: {
      ignoreCase: settings.ignoreCase !== false,
      sounds: settings.sounds !== false,
      typingSound: settings.typingSound === true,
      autoNext: settings.autoNext === true,
      repetitions: [1, 2, 3].includes(settings.repetitions) ? settings.repetitions : 1,
      dailyGoal: count(settings.dailyGoal) || 20,
      wordTranslation: settings.wordTranslation !== false,
      volume: Number.isInteger(settings.volume) ? Math.max(0, Math.min(settings.volume, 100)) : 100,
    },
  };
}

export function loadState() {
  try {
    return normalizeState(JSON.parse(localStorage.getItem(storageKey)));
  } catch {
    return normalizeState();
  }
}

export function saveState(state) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function sameCharacter(left, right, ignoreCase) {
  if (left === undefined || right === undefined) return false;
  return ignoreCase ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function normalizeTyping(value) {
  return value.replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[\u00a0\u3000]/g, ' ');
}

export function insertionBetween(before, after) {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd--;
    afterEnd--;
  }
  return { start, end: afterEnd };
}
