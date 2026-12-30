#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const RELAYS = ["claude", "cline", "codex", "opencode", "agy", "grok", "kimi", "muse", "qoder", "vibe", "cursor", "pi", "omp", "aider", "copilot", "warp", "zcode", "commandcode", "mcode", "devin", "trae", "codeneter", "perplexity"];
const READ_ONLY_TRIPWIRE_RELAYS = ["claude", "grok", "zcode", "commandcode", "mcode", "devin"];
const SYMBOLS = [
  ["MAX_TIMER_MS", "const", RELAYS],
  ["parseDuration", "function", RELAYS],
  ["killChild", "function", RELAYS],
  ["gitTouchedFiles", "function", RELAYS],
  ["FINGERPRINT_UNREADABLE", "const", READ_ONLY_TRIPWIRE_RELAYS],
  ["FINGERPRINT_DIRECTORY", "const", READ_ONLY_TRIPWIRE_RELAYS],
  ["gitRepoRoot", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["gitStatusEntries", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["dirtyPaths", "function", READ_ONLY_TRIPWIRE_RELAYS],
  // codeneter and perplexity have no read-only tripwire but use these two to refuse a case-aliased --out-dir artifact.
  ["canonicalFilePath", "function", [...READ_ONLY_TRIPWIRE_RELAYS, "codeneter", "perplexity"]],
  ["asciiFold", "function", [...READ_ONLY_TRIPWIRE_RELAYS, "codeneter", "perplexity"]],
  ["gitPathKey", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["gitPathIsExcluded", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["gitTripwireState", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["pathFingerprint", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["gitIndexFingerprints", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["fingerprintPaths", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["fingerprintDirtyPaths", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["changedDirtyPaths", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["readOnlyVerdict", "function", READ_ONLY_TRIPWIRE_RELAYS],
  ["MAX_BUFFERED_CHARS", "const", ["claude", "cline", "copilot", "cursor", "grok", "kimi", "muse", "opencode", "pi", "omp", "qoder", "vibe", "warp", "zcode", "commandcode", "mcode", "codeneter", "perplexity"]],
  ["makeLineScanner", "function", ["vibe", "copilot", "muse"]],
  ["makeEventScanner", "function", ["claude", "cline", "cursor", "grok", "kimi", "opencode", "pi", "omp", "qoder", "warp", "perplexity"]],
];

// A symbol list that omits a relay which DEFINES that symbol is a silent hole:
// parity stays green while that copy is free to drift. Every such omission is
// recorded here with its reason, so a new relay can never quietly widen the
// ungated surface.
const UNGATED_DEFINITIONS = new Map([
  // agy takes one sha256 over the whole worktree (gitWorktreeFingerprint:
  // status, both raw diffs, then hash-object per dirty path) rather than the
  // per-path fingerprints the other four share, so its readOnlyVerdict has a
  // different signature and cannot be byte-compared with theirs.
  ["readOnlyVerdict", ["agy"]],
]);

const sources = new Map();
const relaySource = (relay) => {
  if (!sources.has(relay)) {
    sources.set(relay, readFileSync(join(here, "..", "skills", `${relay}-delegate`, "scripts", "relay.mjs"), "utf8"));
  }
  return sources.get(relay);
};
const anchorFor = (symbol, kind) => (kind === "const"
  ? new RegExp(`^const ${symbol} =.*$`, "gm")
  : new RegExp(`^function ${symbol}\\(`, "gm"));

let failed = 0;
const check = (name, condition) => {
  console.log(`${condition ? "  ok " : "  FAIL"}  ${name}`);
  if (!condition) failed += 1;
};

function extract(source, symbol, kind, relay) {
  const matches = [...source.matchAll(anchorFor(symbol, kind))];
  if (matches.length !== 1) {
    throw new Error(`${relay}: expected one top-level ${kind} ${symbol}, found ${matches.length}`);
  }
  const start = matches[0].index;
  if (kind === "const") return source.slice(start, source.indexOf("\n", start));
  const next = /^(?:async )?function /gm;
  next.lastIndex = start + 1;
  const end = next.exec(source)?.index ?? source.length;
  return source.slice(start, end);
}

for (const [symbol, kind, relays] of SYMBOLS) {
  try {
    const copies = relays.map((relay) => [
      relay,
      extract(relaySource(relay), symbol, kind, relay),
    ]);
    const groups = new Map();
    for (const [relay, source] of copies) groups.set(source, [...(groups.get(source) || []), relay]);
    const majority = [...groups.values()].sort((a, b) => b.length - a.length)[0];
    const divergent = copies.filter(([, source]) => source !== copies.find(([relay]) => majority.includes(relay))[1]).map(([relay]) => relay);
    check(`${symbol}: byte-identical across relays`, divergent.length === 0);
    if (divergent.length) {
      console.log(`        diverges from majority (${majority.join(", ")}): ${divergent.join(", ")}`);
    }
  } catch (error) {
    check(`${symbol}: extract shared source`, false);
    console.log(`        ${error.message}`);
  }
}

for (const [symbol, kind, relays] of SYMBOLS) {
  const exempt = UNGATED_DEFINITIONS.get(symbol) ?? [];
  const ungated = RELAYS.filter((relay) =>
    !relays.includes(relay) && !exempt.includes(relay) && anchorFor(symbol, kind).test(relaySource(relay)));
  check(`${symbol}: no ungated definition`, ungated.length === 0);
  if (ungated.length) {
    console.log(`        defines ${symbol} but is absent from its relay list: ${ungated.join(", ")}`);
  }
}

if (failed) {
  console.error(`relay parity: ${failed} failure(s)`);
  process.exit(1);
}
console.log("relay parity: all checks passed");
