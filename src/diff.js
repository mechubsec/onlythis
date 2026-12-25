// Line diff of two config texts. Order matters in a firewall config, so a moved
// line shows up as one removal and one addition.

const linesOf = (text) => text.split('\n').filter((line) => line.trim() !== '');

/**
 * Diff two config texts line by line (longest common subsequence).
 * @param {string} beforeText
 * @param {string} afterText
 * @returns {{added: string[], removed: string[]}} lines only in `after`, and lines only in `before`, each in order
 */
export function diffConfig(beforeText, afterText) {
  const before = linesOf(beforeText);
  const after = linesOf(afterText);
  // lengths[i][j] = LCS length of before[i:] and after[j:]
  const lengths = Array.from({ length: before.length + 1 }, () => new Uint16Array(after.length + 1));
  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lengths[i][j] = before[i] === after[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const added = [];
  const removed = [];
  let i = 0;
  let j = 0;
  while (i < before.length && j < after.length) {
    if (before[i] === after[j]) { i++; j++; } else if (lengths[i + 1][j] >= lengths[i][j + 1]) removed.push(before[i++]);
    else added.push(after[j++]);
  }
  removed.push(...before.slice(i));
  added.push(...after.slice(j));
  return { added, removed };
}
