import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { foldWithIndexMap, indexOfIgnoreCase, matchSpanIgnoreCase } from "./caseInsensitive";

/**
 * Unit coverage for the shared case-insensitive matcher.
 *
 * This module exists because the two passage builders in this repo (documents.ts
 * and search.ts) each had their own copy of the lowering logic, and each copy
 * was wrong in a different way. Everything below is a case that one of those
 * copies got wrong against a live corpus.
 *
 * The two Unicode directions are deliberately tested together. Fixing either
 * one in isolation reintroduces the other, so a suite that pins only one of them
 * would pass while the tool regressed.
 */

describe("indexOfIgnoreCase", () => {
  test("finds an ASCII term regardless of case", () => {
    assert.equal(indexOfIgnoreCase("hello world", "WORLD"), 6);
    assert.equal(indexOfIgnoreCase("Hello World", "hello"), 0);
  });

  test("returns -1 for an absent term", () => {
    assert.equal(indexOfIgnoreCase("hello", "zzz"), -1);
  });

  test("returns -1 for an EMPTY term rather than 0", () => {
    // Every caller treats a non-negative result as "the term occurs here".
    // An empty term is not an occurrence, and returning 0 would anchor every
    // window at the document head.
    assert.equal(indexOfIgnoreCase("hello", ""), -1);
  });

  test("an offset survives a length-changing prefix", () => {
    // TRAP 1. U+0130 lowercases to TWO code points, so a position found in the
    // lowered copy overshoots. Measured on this codebase before the fix: with
    // 300 of them before the term, the reported offset was 501 for a term that
    // actually started at 300, and the resulting window contained no hit.
    const prefix = "\u0130".repeat(300);
    assert.ok(
      prefix.toLowerCase().length !== prefix.length,
      "fixture is worthless if this character lowercases to the same length"
    );
    const haystack = prefix + "needle";
    assert.equal(indexOfIgnoreCase(haystack, "needle"), 300);
    assert.equal(haystack.slice(indexOfIgnoreCase(haystack, "needle")), "needle");
  });

  test("a term whose OWN first character expands still matches", () => {
    // TRAP 2, and the regression a per-character fold introduces. The query
    // "\u0130stanbul" folds to "i\u0307stanbul" -- two code points for the
    // first character -- so a character-by-character comparison against a
    // stored "\u0130STANBUL" never matches and the hit reads as absent.
    const term = "\u0130stanbul";
    assert.ok(
      term.toLowerCase().length !== term.length,
      "fixture is worthless if this term lowercases to the same length"
    );
    const haystack = "x".repeat(1000) + "\u0130STANBUL" + " tail";
    assert.equal(indexOfIgnoreCase(haystack, term), 1000);
  });

  test("an astral needle is found at its code-unit offset", () => {
    // Astral characters occupy two code units. The matcher iterates by code
    // point so it neither splits them nor miscounts their width.
    assert.equal(indexOfIgnoreCase("a\u{1F600}b", "\u{1F600}"), 1);
  });

  test("a needle past the end of the haystack is absent, not a crash", () => {
    assert.equal(indexOfIgnoreCase("ab", "abcdef"), -1);
  });

  test("repeated folding is stable -- the same inputs give the same offset", () => {
    const haystack = "\u0130".repeat(50) + "target";
    const first = indexOfIgnoreCase(haystack, "target");
    const second = indexOfIgnoreCase(haystack, "target");
    assert.equal(first, second);
    assert.equal(first, 50);
  });
});

describe("foldWithIndexMap", () => {
  test("the map has one entry per folded code unit", () => {
    const { folded, originalIndex } = foldWithIndexMap("a\u0130b");
    assert.equal(originalIndex.length, folded.length);
  });

  test("an expanding character maps both folded units to ONE original index", () => {
    const { folded, originalIndex } = foldWithIndexMap("\u0130");
    assert.equal(folded.length, 2, "U+0130 must fold to two code units");
    assert.deepEqual(originalIndex, [0, 0], "both folded units trace to position 0");
  });

  test("an astral character is counted once at its own offset", () => {
    const { folded, originalIndex } = foldWithIndexMap("a\u{1F600}b");
    // 'a' (1) + astral (2 units) + 'b' (1) = 4 folded units
    assert.equal(folded.length, 4);
    assert.deepEqual(originalIndex, [0, 1, 1, 3]);
  });

  test("the empty string folds to an empty map", () => {
    const { folded, originalIndex } = foldWithIndexMap("");
    assert.equal(folded, "");
    assert.deepEqual(originalIndex, []);
  });
});

describe("matchSpanIgnoreCase", () => {
  test("returns the span the MATCH occupies, not the needle's length", () => {
    // The defect this exists to prevent. A decomposed needle is longer than the
    // composed token it folds to, so a span measured from needle.length runs
    // past the match. Containment still passes -- only the exact end exposes it.
    const token = "\u0130STANBUL";
    const needle = "i\u0307stanbul";
    assert.ok(
      needle.length !== token.length,
      "fixture is worthless unless the needle and the token differ in length"
    );

    const haystack = "x".repeat(100) + token + " tail";
    const span = matchSpanIgnoreCase(haystack, needle);
    assert.ok(span, "the needle was not found");
    assert.equal(span.start, 100);
    assert.equal(
      span.end - span.start,
      token.length,
      `span width ${span.end - span.start} must equal the matched token's ${token.length}, not the needle's ${needle.length}`
    );
    assert.equal(haystack.slice(span.start, span.end), token);
  });

  test("an ASCII match spans exactly the needle", () => {
    const span = matchSpanIgnoreCase("hello world", "WORLD");
    assert.ok(span);
    assert.equal(span.start, 6);
    assert.equal(span.end, 11);
  });

  test("a match ending mid-expansion is non-empty", () => {
    // The end comes from the last ORIGINAL code point the match touched. Reading
    // the code unit AFTER the match would land on the same original position for
    // a match ending on the first of two folded units, reporting zero width.
    const span = matchSpanIgnoreCase("a\u0130b", "i");
    assert.ok(span, "a single folded unit of an expanding character must match");
    assert.equal(span.start, 1);
    assert.ok(span.end > span.start, "the span collapsed to zero width");
  });

  test("an astral match spans both code units of the character", () => {
    const span = matchSpanIgnoreCase("a\u{1F600}b", "\u{1F600}");
    assert.ok(span);
    assert.equal(span.start, 1);
    assert.equal(span.end, 3, "an astral character is two code units wide");
    assert.equal("a\u{1F600}b".slice(span.start, span.end), "\u{1F600}");
  });

  test("an absent needle is null, not a zero-width span", () => {
    assert.equal(matchSpanIgnoreCase("hello", "zzz"), null);
  });

  test("an empty needle is null rather than a match at zero", () => {
    assert.equal(matchSpanIgnoreCase("hello", ""), null);
  });

  test("the span never exceeds the haystack", () => {
    const haystack = "abc\u0130";
    const span = matchSpanIgnoreCase(haystack, "\u0130");
    assert.ok(span);
    assert.ok(span.end <= haystack.length, "span end ran past the string");
    assert.equal(haystack.slice(span.start, span.end), "\u0130");
  });
});

/**
 * The simple-fold table.
 *
 * These are the cases where `toLowerCase` is not enough because the two strings
 * being compared are already lowercase, or where its context sensitivity makes
 * the same letter fold two different ways. Each one was a silent false negative
 * before the table existed: the search said "not found" for a word that was
 * plainly in the document.
 */
describe("the simple case fold", () => {
  test("Greek final sigma matches capital sigma at a word end (the reported defect)", () => {
    // SpecialCasing.txt maps capital sigma to FINAL sigma at word-end and MEDIAL
    // sigma elsewhere. Folding per code point discards the lookahead and always
    // takes the medial branch; a query typed the way the word appears carries
    // final sigma, which is already lowercase and unmoved by `toLowerCase`.
    const haystack = "\u039A\u039F\u03A3\u039C\u039F\u03A3"; // capital
    const finalSigma = "\u03BA\u03BF\u03C3\u03BC\u03BF\u03C2"; // ends U+03C2
    assert.equal(finalSigma.codePointAt(finalSigma.length - 1), 0x03c2, "fixture must end in FINAL sigma");
    assert.equal(indexOfIgnoreCase(haystack, finalSigma), 0);
  });

  test("medial sigma still matches, so the fix did not trade one form for the other", () => {
    // Fixing final sigma alone would regress this: the old per-code-point fold
    // produced medial sigma and got THIS case right by accident.
    const haystack = "\u039A\u039F\u03A3\u039C\u039F\u03A3";
    const medialSigma = "\u03BA\u03BF\u03C3\u03BC\u03BF\u03C3"; // ends U+03C3
    assert.equal(medialSigma.codePointAt(medialSigma.length - 1), 0x03c3);
    assert.equal(indexOfIgnoreCase(haystack, medialSigma), 0);
  });

  test("LATIN SMALL LETTER LONG S matches ordinary s", () => {
    // U+017F is already lowercase and is its own lowercase result, so no amount
    // of lowercasing unifies it with U+0073. They are the same letter.
    assert.equal(indexOfIgnoreCase("\u017Fong", "song"), 0);
    assert.equal(indexOfIgnoreCase("Song", "\u017Fong"), 0);
  });

  test("MICRO SIGN matches GREEK SMALL LETTER MU", () => {
    assert.equal(indexOfIgnoreCase("10\u00B5g", "10\u03BCg"), 0);
  });

  test("KELVIN SIGN matches ordinary k", () => {
    // U+212A lowercases to U+006B, so this one works through the mapping;
    // pinned because a table keyed on the wrong side of lowercasing breaks it.
    assert.equal(indexOfIgnoreCase("\u212Aelvin", "kelvin"), 0);
  });

  test("ANGSTROM SIGN matches ring-above a", () => {
    assert.equal(indexOfIgnoreCase("\u212B", "\u00E5"), 0);
  });

  test("a match after a final sigma still reports its TRUE offset", () => {
    // The table must not disturb offset translation: four chars ahead of the
    // hit, one of them a sigma. A folded-copy index would drift here.
    const haystack = "\u03C2\u03C2\u03C2\u03C2target";
    assert.equal(indexOfIgnoreCase(haystack, "TARGET"), 4);
  });

  test("the span of a final-sigma match covers the original code point", () => {
    const haystack = "prefix \u039A\u039F\u03A3\u039C\u039F\u03A3 suffix";
    const span = matchSpanIgnoreCase(haystack, "\u03BA\u03BF\u03C3\u03BC\u03BF\u03C2");
    assert.notEqual(span, null);
    assert.equal(span!.start, 7);
    assert.equal(haystack.slice(span!.start, span!.end), "\u039A\u039F\u03A3\u039C\u039F\u03A3");
  });

  test("the table is 1:1 in code points, so no folded unit is ever dropped", () => {
    // The table's defining property: simple fold never lengthens a string. The
    // one UTF-16 WIDTH change (U+1DF95, two units -> U+00DF, one) is the sole
    // reason the index map cannot be replaced by arithmetic.
    const expanded = foldWithIndexMap("\u0130\u0130\u0130");
    assert.equal(expanded.folded.length, 6, "each U+0130 expands to two folded units");
    // The map holds ORIGINAL positions, one entry per FOLDED unit. Three U+0130
    // occupy original positions 0, 1, 2 -- one UTF-16 unit each -- and each
    // emits two folded units, so the map reads [0,0,1,1,2,2]. Writing
    // [0,0,2,2,4,4] is the folded-position reading, and it is wrong: those are
    // not indices into the string the caller slices.
    assert.deepEqual(expanded.originalIndex, [0, 0, 1, 1, 2, 2]);

    const contracted = foldWithIndexMap("\u{1DF95}");
    assert.equal(contracted.folded, "\u00DF");
    assert.equal(contracted.folded.length, 1);
    assert.equal(contracted.originalIndex.length, 1);
    assert.equal(contracted.originalIndex[0], 0, "the surviving unit maps to the pair's start");
  });
});
