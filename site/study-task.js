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
  return { date, indices, newCount, cursor: 0 };
}
