/**
 * Case-insensitive substring matching that returns a position valid in the
 * ORIGINAL string.
 *
 * Paperless search is case-insensitive, so every passage builder here has to
 * find a term without caring about case -- and both obvious implementations are
 * wrong in opposite directions. This module exists once so the two passage
 * builders (documents.ts and search.ts) cannot drift apart on it again.
 *
 * TRAP 1 -- searching the lowercased copy. `haystack.toLowerCase().indexOf(...)`
 * returns an index into the LOWERED string. Lowercasing is not length
 * preserving: U+0130 (Latin capital I with dot above) folds to two code points
 * under Unicode special casing. So whenever an expanding character appears
 * before the match, the returned index overshoots the real position, and the
 * window is cut past the hit. Measured on this branch: 300 of them pushed the
 * offset from ~201 to 501 and the passage did not contain the term at all.
 *
 * TRAP 2 -- folding one character at a time. Comparing folded characters while
 * carrying the original index fixes trap 1 and breaks the MATCH instead: a
 * query for U+0130 + "stanbul" folds to "i" + combining dot + "stanbul", whose
 * first folded unit is two code points, while the stored uppercase form folds
 * its first character to one. They never compare equal, so a real hit is
 * reported as absent and the caller silently gets the document head.
 *
 * THE RESOLUTION: fold the whole string once, keeping an index map from every
 * folded code unit back to the original code unit that produced it, then search
 * inside the folded string and translate the winning position back through the
 * map. Expansions map several folded units onto one original position,
 * contractions map one to one, and the result always indexes the string the
 * caller is going to slice.
 */

/** A string folded for case-insensitive comparison, plus a folded->original map. */
export interface FoldedText {
  /** The whole input lowercased, one entry per folded code unit. */
  folded: string;
  /** originalIndex[i] is the position in the source string that folded[i] came from. */
  originalIndex: number[];
}

/**
 * Folds a string to lowercase while recording, for every folded code unit, the
 * offset in the original string it came from.
 *
 * Iterates by CODE POINT rather than by code unit so astral characters (emoji,
 * rarer CJK) stay intact and their two-unit width is counted once.
 */
export function foldWithIndexMap(original: string): FoldedText {
  const pieces: string[] = [];
  const originalIndex: number[] = [];
  for (let i = 0; i < original.length; ) {
    const cp = original.codePointAt(i);
    if (cp === undefined) break;
    const ch = String.fromCodePoint(cp);
    const folded = ch.toLowerCase();
    for (let k = 0; k < folded.length; k++) originalIndex.push(i);
    pieces.push(folded);
    i += ch.length;
  }
  return { folded: pieces.join(""), originalIndex };
}

/**
 * Finds `needle` in `haystack`, ignoring case, and returns the offset in the
 * ORIGINAL haystack -- or -1 when the needle is absent or empty.
 *
 * Empty needle returns -1 rather than 0 deliberately: every caller here treats
 * a non-negative result as "the term occurs here", and an empty query term is
 * not an occurrence. Paperless never emits an empty term, but a caller-supplied
 * filter can.
 */
export function indexOfIgnoreCase(haystack: string, needle: string): number {
  if (!needle) return -1;
  const { folded, originalIndex } = foldWithIndexMap(haystack);
  const foldedNeedle = foldWithIndexMap(needle).folded;
  const at = folded.indexOf(foldedNeedle);
  if (at < 0) return -1;
  const mapped = originalIndex[at];
  return mapped === undefined ? -1 : mapped;
}

/**
 * Finds `needle` in `haystack`, ignoring case, and returns the span it occupies
 * in the ORIGINAL haystack -- or null when the needle is absent or empty.
 *
 * `indexOfIgnoreCase` answers "where does it start"; window arithmetic needs
 * "where does it END". Those differ whenever the needle and the stored text
 * spell the same word in different forms, and using the needle's length for the
 * end overstates the match by exactly that difference.
 *
 * Measured on the upstream branch before this existed: a needle of "i" +
 * combining dot + "stanbul" (9 code units, decomposed) matched a stored U+0130 +
 * "STANBUL" (8 code units), so `anchorLength = needle.length` ran the window one
 * character past the token and returned a trailing space that was not part of
 * the hit. Containment assertions still passed -- the token WAS in the window --
 * which is why only the exact span exposes it.
 *
 * The end is taken from the last ORIGINAL code point the match touched, not from
 * the code unit after it. A match can end mid-expansion: the needle "i" against
 * a stored U+0130 matches the first of the two folded units that character
 * produced, and reading the FOLLOWING unit's original index would report a
 * zero-length span, collapsing the window to the bare start.
 */
export function matchSpanIgnoreCase(
  haystack: string,
  needle: string
): { start: number; end: number } | null {
  if (!needle) return null;
  const { folded, originalIndex } = foldWithIndexMap(haystack);
  const foldedNeedle = foldWithIndexMap(needle).folded;
  const at = folded.indexOf(foldedNeedle);
  if (at < 0) return null;
  const start = originalIndex[at];
  const lastOriginal = originalIndex[at + foldedNeedle.length - 1];
  if (start === undefined || lastOriginal === undefined) return null;
  const codePoint = haystack.codePointAt(lastOriginal);
  const width = codePoint === undefined ? 1 : String.fromCodePoint(codePoint).length;
  return { start, end: Math.min(lastOriginal + width, haystack.length) };
}
