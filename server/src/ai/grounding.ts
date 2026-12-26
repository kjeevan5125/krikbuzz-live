/**
 * The guardrail behind every AI sentence. A prompt can ask a model not to invent
 * numbers; this code checks that it did not. Text that fails is thrown away.
 */
const WORDS: Record<string, number> = {
  zero: 0, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100, thousand: 1000,
};

/** Every number in the text, digits and words, as canonical strings: "8.50" and "8.5" are equal. */
export function numbersIn(text: string): string[] {
  const digits = [...text.replace(/(\d),(?=\d{3}\b)/g, '$1').matchAll(/\d+(?:\.\d+)?/g)].map((m) => String(Number(m[0])));
  const words = [...text.toLowerCase().matchAll(/[a-z]+/g)].map((m) => WORDS[m[0].replace(/s$/, '')] ?? WORDS[m[0]]).filter((n) => n !== undefined).map(String);
  return [...digits, ...words];
}

/** Numbers in `text` that do not appear anywhere in `source`. */
export function inventedNumbers(text: string, source: string): string[] {
  const allowed = new Set(numbersIn(source));
  return numbersIn(text).filter((n) => !allowed.has(n));
}

/**
 * Capitalised words that are neither in the source nor the first word of a sentence.
 * Catches real players, teams and grounds that a model might bring from its training.
 */
const COMMON = new Set(['i', 'the', 'a', 'an', 'no', 'free', 'dot', 'lbw', 'ai', 'crr', 'rrr', 'overs', 'over', 't20', 'wicket', 'six', 'four', 'run', 'runs']);
export function inventedNames(text: string, source: string): string[] {
  const known = new Set(source.toLowerCase().match(/[a-z]+/g) ?? []);
  const found: string[] = [];
  for (const m of text.matchAll(/(^|[.!?:"“]\s*|\s|[(\-–—'‘])([A-Z][a-zA-Z]+)/g)) {
    const sentenceStart = m.index === 0 || /[.!?:"“]/.test(m[1]) || /[.!?:]["”]?\s*$/.test(text.slice(0, m.index + 1));
    const word = m[2].toLowerCase();
    if (!sentenceStart && !known.has(word) && !known.has(word.replace(/s$/, '')) && !COMMON.has(word)) found.push(m[2]);
  }
  return found;
}
