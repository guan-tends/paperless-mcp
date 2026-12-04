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

/**
 * The Unicode simple case fold, keyed on POST-LOWERCASE values.
 *
 * ## Why a table and not just `toLowerCase`
 *
 * `toLowerCase()` is a case MAPPING; case-insensitive search needs a case FOLD.
 * Unicode keeps them in two separate data files because they are different
 * operations, and using the mapping where the fold is required produces silent
 * FALSE NEGATIVES -- "not found" for text that is plainly present, which the
 * caller cannot distinguish from the word genuinely being absent.
 *
 * Three hazards, all measured:
 *
 * 1. **Mapping is context-sensitive, folding is not.** `SpecialCasing.txt` maps
 *    capital sigma to FINAL sigma at word-end and MEDIAL sigma elsewhere. Folding
 *    one code point at a time always takes the medial branch, because the
 *    word-final lookahead is gone. A stored "\u039A\u039F\u03A3\u039C\u039F\u03A3"
 *    then folds to a string ending in MEDIAL sigma, while a query typed as the
 *    word appears ends in FINAL sigma -- which is ALREADY lowercase, so
 *    `toLowerCase` is the identity on it and the mapping has no mechanism to say
 *    the two are the same letter. `indexOf` returns -1.
 *
 * 2. **Asymmetric pairs lowercasing cannot unify.** U+017F LATIN SMALL LETTER
 *    LONG S and U+0073 are the same letter and both are already their own
 *    lowercase result; likewise U+00B5 MICRO SIGN and U+03BC GREEK SMALL LETTER
 *    MU. There are 132 such post-lowercase code points, so a fix that
 *    special-cases only the reported sigma closes one of them.
 *
 * 3. **Lowercasing is not always length-preserving.** "\u0130".toLowerCase() is
 *    two code points. That is already handled here by the index map, but it is
 *    why the map exists and why it cannot be dropped.
 *
 * ## Why SIMPLE (`C` + `S`) and not FULL (`C` + `F`)
 *
 * `CaseFolding.txt` reserves status `F` for "mappings that cause strings to grow
 * in length". Simple folding is therefore 1:1 in code points and one folded unit
 * sequence per original code point is preserved, which is what keeps offset
 * translation well-defined. Full folding would map "\u00DF" to `ss` and "\uFB01"
 * to `fi`: real capabilities, but many-to-one, so a match could begin or end
 * inside another character's folded expansion and "the span the match occupies"
 * stops having a single answer. Half-implementing it would be worse than not
 * offering it.
 *
 * ## One deliberate deviation
 *
 * `U+0130` has only `F` and `T` rows, so strict simple folding leaves it alone --
 * and that would REGRESS a case that already works, a stored "\u0130stanbul"
 * matching a query typed as decomposed `i` + combining dot. Those two strings are
 * canonically equivalent under NFD/NFC and the lowercase expansion is what makes
 * them compare equal, so the expansion is kept for that code point and the table
 * is built around it.
 *
 * ## Provenance
 *
 * Derived from `CaseFolding-18.0.0.txt` (2026-02-03), rows with status `C` or `S`
 * only: for every code point, compare `simpleFold(cp)` against
 * `toLowerCase(cp)`; where they differ, record the pair keyed by the POST-LOWERCASE
 * value; dedupe; compress into constant-delta runs of four or more. The suite
 * re-runs that derivation against a re-parsed table, so a stale table fails a test
 * rather than rotting silently.
 */
const FOLD_RANGES: ReadonlyArray<readonly [number, number, number]> = [
  // U+13F8..U+13FD: 6 contiguous code points, constant target delta -8
  [0x13F8, 0x13FD, -8],
  // U+AB70..U+ABBF: 80 contiguous code points, constant target delta -38864
  [0xAB70, 0xABBF, -38864],
];

const FOLD_SINGLES: ReadonlyArray<readonly [number, number]> = [
  [0x00B5, 0x03BC], [0x017F, 0x0073], [0x0345, 0x03B9], [0x03C2, 0x03C3],
  [0x03D0, 0x03B2], [0x03D1, 0x03B8], [0x03D5, 0x03C6], [0x03D6, 0x03C0],
  [0x03F0, 0x03BA], [0x03F1, 0x03C1], [0x03F5, 0x03B5], [0x1C80, 0x0432],
  [0x1C81, 0x0434], [0x1C82, 0x043E], [0x1C83, 0x0441], [0x1C84, 0x0442],
  [0x1C85, 0x0442], [0x1C86, 0x044A], [0x1C87, 0x0463], [0x1C88, 0xA64B],
  [0x1E9B, 0x1E61], [0x1FBE, 0x03B9], [0x1FD3, 0x0390], [0x1FE3, 0x03B0],
  [0xA7DD, 0x0277], [0xA7E2, 0x027C], [0xAB6C, 0xAB4B], [0xAB6D, 0xAB4C],
  [0xFB05, 0xFB06], [0x1DF40, 0x1DF41], [0x1DF48, 0x1DF49], [0x1DF4A, 0x1DF4B],
  [0x1DF4D, 0x1DF4E], [0x1DF51, 0x1DF52], [0x1DF68, 0x1DF69], [0x1DF6A, 0x1DF6B],
  [0x1DF6C, 0x1DF6D], [0x1DF6E, 0x1DF6F], [0x1DF72, 0x1DF73], [0x1DF74, 0x1DF75],
  [0x1DF76, 0x1DF77], [0x1DF78, 0x1DF79], [0x1DF7A, 0x1DF7B], [0x1DF7C, 0x1DF7D],
  [0x1DF7E, 0x1DF7F], [0x1DF95, 0x00DF],
];

/**
 * Post-lowercase code point -> its simple-fold target, for the 132 code points
 * where lowercasing alone does not reach it.
 *
 * Built once at module load: two constant-delta runs cover 86 entries, and the
 * remaining 46 are listed individually because they are scattered singletons.
 */
const SIMPLE_FOLD: ReadonlyMap<number, number> = (() => {
  const map = new Map<number, number>();
  for (const [start, end, delta] of FOLD_RANGES) {
    for (let codePoint = start; codePoint <= end; codePoint++) {
      map.set(codePoint, codePoint + delta);
    }
  }
  for (const [from, to] of FOLD_SINGLES) map.set(from, to);
  return map;
})();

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
 *
 * Each code point is lowercased and then passed through the simple-fold table,
 * because lowercasing alone leaves 132 code points un-unified -- sigma, long s,
 * micro sign, KELVIN, ANGSTROM, the Cherokee ranges and others. See the table's
 * docblock.
 */
export function foldWithIndexMap(original: string): FoldedText {
  const pieces: string[] = [];
  const originalIndex: number[] = [];
  for (let i = 0; i < original.length; ) {
    const cp = original.codePointAt(i);
    if (cp === undefined) break;
    const ch = String.fromCodePoint(cp);
    // Lowercase FIRST and apply the table to each resulting code point: the
    // table is keyed on post-lowercase values because that is the form
    // lowercasing actually produces. `for...of` over the lowered string
    // iterates by code point, so a two-code-point expansion (U+0130) is
    // handled without splitting the pair it produces.
    let out = "";
    for (const loweredChar of ch.toLowerCase()) {
      const loweredCodePoint = loweredChar.codePointAt(0);
      if (loweredCodePoint === undefined) continue;
      out += String.fromCodePoint(SIMPLE_FOLD.get(loweredCodePoint) ?? loweredCodePoint);
    }
    for (let k = 0; k < out.length; k++) originalIndex.push(i);
    pieces.push(out);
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
