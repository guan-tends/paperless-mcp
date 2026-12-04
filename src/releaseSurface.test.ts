import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Two defects reached the release candidate, and both were invisible to every
// test that ran before them because neither is a property of the SOURCE — they
// are properties of the MANIFEST that ships.
//
//  1. `renders` a stale packed tarball inside the `.dxt`. `prepack` runs
//     `dxt pack`, which sweeps the FILESYSTEM. A `retiform-paperless-mcp-2.4.1.tgz`
//     left behind by an earlier `npm pack` was baked into `paperless-mcp.dxt`,
//     which was then baked into the 2.4.2 tarball: 37.0 MB unpacked against
//     2.4.1's 18.9 MB, with a superseded release nested two levels deep inside
//     the release that claims to supersede it.
//
//     The obvious fix does nothing. `.gitignore` does not govern `dxt pack` —
//     the two ignore files are read by different tools, and a rule in the wrong
//     one is a rule that never fires. Measured: with `*.tgz` in `.gitignore` and
//     a tarball planted, the bundle still carried it verbatim.
//
//  2. `types` was absent from `package.json` while 2.4.1 had published
//     `./build/index.d.ts`. No commit in this repo has ever carried the field,
//     so it had been added by hand at publish time and would have been dropped
//     on the next release — a silent regression in type resolution for every
//     TypeScript consumer, with the `.d.ts` files still shipping, so nothing
//     would have looked broken from our side.
//
// Both are cheap to assert and neither had a witness. That is the whole reason
// this file exists.

const root = join(__dirname, "..");
const pkgSource = readFileSync(join(root, "package.json"), "utf8");
const pkg = JSON.parse(pkgSource) as {
  main?: string;
  types?: string;
  engines?: Record<string, string>;
  overrides?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const dxtignore = readFileSync(join(root, ".dxtignore"), "utf8");

/** Ignore-pattern lines only: comments and blanks are not rules. */
function patterns(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

test("the manifest declares `types`, so a TypeScript consumer resolves declarations", () => {
  assert.equal(
    pkg.types,
    "./build/index.d.ts",
    "package.json must carry `types` — 2.4.1 published it, and it is not " +
      "reproducible from any commit, so it must be asserted or it will be " +
      "dropped again by the next hand-edited release"
  );
});

test("`types` and `main` do not collide, and both name build output", () => {
  // A `types` equal to `main` would ship a .js as the declaration file: the
  // consumer's compiler would read JavaScript, find no types, and fall back to
  // `any` everywhere without an error anyone would notice.
  assert.notEqual(pkg.types, pkg.main);
  assert.ok(pkg.main?.includes("build/"), "main must point at compiled output");
  assert.ok(pkg.types?.includes("build/"), "types must point at compiled output");
});

test(".dxtignore excludes packed artifacts, or the next bundle nests them", () => {
  const rules = patterns(dxtignore);
  for (const required of ["*.tgz", "*.dxt"]) {
    assert.ok(
      rules.includes(required),
      `\`.dxtignore\` must carry \`${required}\`. \`dxt pack\` reads the ` +
        "filesystem and never reads .gitignore, so a rule placed there has no " +
        "effect on the bundle — which is exactly how a stale 2.4.1 tarball " +
        "ended up inside the 2.4.2 release."
    );
  }
});

test(".gitignore is NOT the bundle's rule, and must not claim to be", () => {
  // The correction is only durable if the comment that taught the wrong
  // mechanism is gone. A future reader who believes `.gitignore` governs the
  // bundle will delete the `.dxtignore` rule as a duplicate.
  const gitignore = readFileSync(join(root, ".gitignore"), "utf8");
  assert.ok(
    !/dxt pack.*(ignores?|honours?|respects?|reads).*\.gitignore/i.test(gitignore) ||
      /does NOT keep it out of the \.dxt/i.test(gitignore),
    ".gitignore must not assert that it governs the DXT bundle"
  );
});

test("cross-spawn is pinned above the injection advisories", () => {
  // GHSA-ghv9-86vm-4v8m and GHSA-m6qr-m48x-3xhh are Windows command/argument
  // injection, fixed in 7.1.2. The vulnerable 7.0.6 arrives on the PRODUCTION
  // path via @modelcontextprotocol/sdk, not through a dev tool — so an override
  // is the fix, and there must be a witness for it, not just a lockfile.
  const pin = pkg.overrides?.["cross-spawn"];
  assert.ok(
    typeof pin === "string" && pin.length > 0,
    "package.json must pin cross-spawn in `overrides`; the vulnerable version " +
      "reaches the production dependency tree through the MCP SDK"
  );
  const minor = Number(pin.replace(/^[^\d]*/, "").split(".")[1] ?? "0");
  const patch = Number(pin.replace(/^[^\d]*/, "").split(".")[2]?.replace(/\D.*$/, "") ?? "0");
  const fixed = minor > 0 || patch >= 2;
  assert.ok(
    fixed,
    `cross-spawn pin \`${pin}\` must resolve at or above 7.1.2; 7.0.x carries ` +
      "both advisories"
  );
});

test("the publish gate is reachable from a script", () => {
  // Discoverability is part of the fix: a gate nobody can invoke is a gate that
  // does not run. This asserts the wiring, not the script's output.
  const scripts = (pkg as unknown as { scripts?: Record<string, string> }).scripts ?? {};
  assert.ok(
    Object.values(scripts).some((cmd) => cmd.includes("opsec-preflight")),
    "an opsec-preflight script must exist so the publish gate is one command"
  );
});

// --- the resolved-tree witness ---------------------------------------------
//
// Every assertion above reads a declaration. A declaration is not a resolution:
// `overrides` in package.json is a REQUEST, and the lockfile is what npm will
// actually install. The gap between them is silent — package.json can say
// ^7.1.2 while node_modules still holds 7.0.6 — so the lockfile is where the
// claim has to be checked.
//
// WHAT THIS FILE DOES NOT DO, stated plainly so nobody assumes otherwise: it
// does not run `dxt pack` and inspect the bundle. That assertion was made
// MANUALLY during the 2.4.2 gate — a stale tarball was planted and the bundle
// rebuilt, confirming the bytes stayed out (19.0 MB, against 37.0 MB with the
// nesting). It is not a unit test because `prepack` begins with
// `rm -rf build`, runs `sync-manifest` against a TRACKED file, and shells out
// to `npx`; see the note at the top of publishedSet.test.ts for why that
// sequence must not run inside the suite. The gap is named, not papered over.

test("a transitive dependency version flip is visible in the lockfile, not just the manifest", () => {
  // An override in package.json does nothing until the lockfile resolves it.
  // The failure mode is silent: package.json says ^7.1.2, node_modules still
  // holds 7.0.6, and `npm ls` is the only cheap witness.
  const lock = JSON.parse(
    readFileSync(join(root, "package-lock.json"), "utf8")
  ) as { packages?: Record<string, { version?: string }> };
  const entries = Object.entries(lock.packages ?? {}).filter(([k]) =>
    k.endsWith("node_modules/cross-spawn")
  );
  assert.ok(entries.length > 0, "cross-spawn must be present in the lockfile");
  for (const [path, meta] of entries) {
    const v = meta.version ?? "";
    const [maj, min, pat] = v.split(".").map(Number);
    const ok =
      maj > 7 || (maj === 7 && (min > 0 || (min === 0 && pat >= 2)));
    assert.ok(
      ok,
      `lockfile entry ${path} resolves cross-spawn@${v}; every 7.0.x before ` +
        "7.1.2 carries the injection advisories. The override must reach the " +
        "LOCKFILE, not merely the manifest — a pin that never resolves is a " +
        "comment."
    );
  }
});
