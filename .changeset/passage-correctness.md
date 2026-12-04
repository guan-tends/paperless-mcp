---
"@retiform/paperless-mcp": patch
---

Fix four silent passage-correctness defects and two contract mismatches in
`search_passages`.

**Anchors index the original string, not a lowercased copy.** Both passage
builders used `full.toLowerCase().indexOf(term.toLowerCase())`. Lowercasing is not
length-preserving -- `U+0130` (İ) folds to two code points -- so an expanding
character before the match pushed the reported offset past the hit. Measured: 300
of them moved a hit at 300 to a reported 501, and the returned window contained no
part of the match. Both builders now share one matcher
(`src/tools/utils/caseInsensitive.ts`) so the two cannot drift apart again.

**A match's end is mapped, not assumed from the needle's length.** `anchorLength`
was taken from the length of the string searched for rather than the text matched.
A decomposed needle (`i` + combining dot + `stanbul`, 9 code units) is longer than
the composed token it folds to (`İSTANBUL`, 8), so the window ran one character
past the match and returned a trailing space that was not part of the hit.
Containment assertions passed throughout -- the token *was* in the window -- which
is why only the exact span exposes it. `matchSpanIgnoreCase` returns start and end,
deriving the end from the last original code point the match touched.

**Astral HTML entities decode to the real character.** `String.fromCharCode` takes
UTF-16 code units, so any reference above `U+FFFF` -- emoji, rarer CJK -- decoded to
an empty string, the anchor fell through to the document head, and the caller got a
window that did not contain the phrase `highlights` quoted. `String.fromCodePoint`
is correct at both the decimal and hex sites.

**`content_available` distinguishes "not fetched" from "genuinely empty."**
`doc.content ?? ""` collapsed the two, so a `fields` filter excluding content
produced an empty passage with `content_length: 0`, indistinguishable from a
document with no extracted text.

**`max_passages` is capped at five.** The schema advertised 20 while the tool
truncated, so a caller who read the spec and asked for eight received five with no
explanation. Five is the contract stated in the feature request.

**`page_size` is injected only when the caller did not supply one.** The builder
rejects a filter named twice, so `paperless_filters: { page_size: 7 }` failed with
`Duplicate filter 'page_size'` -- an error about a value supplied once.

**A `fields` selection that cannot produce a usable passage is refused before the
request is sent.** `id` and `title` are non-optional on the passage type, so a
response omitting them yields `undefined` and `JSON.stringify` drops the keys
entirely: the caller receives a passage with no identity and no error. `fields` also
arrives as a scalar or an array, and a scalar may be comma-separated, so the guard
normalizes before checking and names which of `content`, `id`, `title` are missing.

29 new tests: 19 unit tests for the shared matcher (both Unicode directions, the
span end, astral width, absent and empty needles), 2 builder tests for the span
delta on this fork's centring arithmetic, and 8 tool-level tests for the `fields`
guard's accept and both reject shapes, the `page_size` collision, the
`max_passages` bound, `content_available` in both directions, and astral entity
decoding. Suite 635 -> 664.
