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
