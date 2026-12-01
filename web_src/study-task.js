export function studyHistory(history, bookId, date) {
  const previous = new Map();
  for (const [day, record] of Object.entries(history)) {
    if (day >= date) continue;
    for (const word of record.books[bookId] ?? []) {
      if (!previous.has(word) || previous.get(word) < day) previous.set(word, day);
    }
  }
  return { previous, today: new Set(history[date]?.books[bookId] ?? []) };
}

export function buildDailyTask({ words, offset, dailyGoal, reviewRatio, mastered, history, bookId, date, extraGroup = false }) {
  const { previous, today } = studyHistory(history, bookId, date);
  const known = new Set(mastered);
  const newLimit = extraGroup ? dailyGoal : Math.max(0, dailyGoal - [...today].filter(word => !previous.has(word)).length);
  const reviewLimit = extraGroup ? 0 : Math.max(0, dailyGoal * reviewRatio - [...today].filter(word => previous.has(word)).length);
  const indices = [];
  const chosen = new Set();
  for (let index = offset; index < words.length && indices.length < newLimit; index++) {
    const word = words[index].word;
    if (known.has(word) || previous.has(word) || today.has(word) || chosen.has(word)) continue;
    chosen.add(word);
    indices.push(index);
  }
  const newCount = indices.length;
  if (reviewLimit) {
    const wordIndices = new Map(words.map((entry, index) => [entry.word, index]));
    const due = [...previous].filter(([word]) => wordIndices.has(word) && !known.has(word) && !today.has(word));
    due.sort(([left, leftDate], [right, rightDate]) =>
      leftDate.localeCompare(rightDate) || wordIndices.get(left) - wordIndices.get(right));
    indices.push(...due.slice(0, reviewLimit).map(([word]) => wordIndices.get(word)));
  }
  return resetStudyGroup({ date, indices, newCount });
}
export const studyStages = [
  { label: '跟写', mode: 'copy' },
  { label: '听写', mode: 'listen' },
  { label: '默写', mode: 'recall' },
  { label: '复习', mode: 'recall' },
];

export const emptyGroupResults = () => ({ elapsed: 0, attempts: 0, correct: 0, newWords: 0, reviewWords: 0, mistakes: {} });

export function resetStudyGroup(task) {
  return { date: task.date, indices: task.indices, newCount: task.newCount, stage: 0, cursor: 0, passed: [], results: emptyGroupResults() };
}

export function stageBounds(task, stage = task.stage) {
  if (stage >= studyStages.length) return [task.indices.length, task.indices.length];
  return stage === studyStages.length - 1 ? [task.newCount, task.indices.length] : [0, task.newCount];
}

export function advanceStudyTask(task, start, masteredIndices) {
  while (task.stage < studyStages.length) {
    const [first, end] = stageBounds(task);
    const passed = new Set(task.passed);
    const from = Math.min(end, Math.max(first, start));
    // A word skipped earlier in this stage returns after the last word.
    for (const [left, right] of [[from, end], [first, from]]) {
      for (let index = left; index < right; index++) {
        if (!passed.has(index) && !masteredIndices.has(task.indices[index])) {
          task.cursor = index;
          return;
        }
      }
    }
    task.stage++;
    task.passed = [];
    [start] = stageBounds(task);
  }
  task.cursor = task.indices.length;
}
