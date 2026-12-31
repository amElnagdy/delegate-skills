#!/usr/bin/env node
/**
 * delegate-skills · perplexity-delegate · relay.mjs
 *
 * Dispatch a self-contained brief to the official Perplexity CLI
 * (`perplexity computer exec`), capture the NDJSON event stream, and write a
 * structured result the orchestrating agent can review. The orchestrator runs
 * this one command and reads `result.json` — every Perplexity-specific mechanic
 * lives here, keeping the loop portable across orchestrators.
 *
 * Trust posture: relay.mjs itself makes no network calls, reads or writes no
 * credentials, sends no telemetry, and uses Node built-ins only. It shells out
 * only to `perplexity` and `git`. The agent itself runs in Perplexity's cloud
 * using your Perplexity account and credits, while its file and shell tools run
 * on this device (`--device here`), so workspace content can leave the machine.
 *
 * Autonomy, in Perplexity's own terms: the relay passes `--on-interaction deny`,
 * which declines approval requests and connector sign-ins so a headless run
 * does not hang waiting for prompts. That is NOT a sandbox, and `perplexity
 * computer exec` has no per-dispatch read-only mode (device sandboxing is set
 * at device-connection / `config.toml` level, off by default). Review the diff.
 *
 * It deliberately does NOT commit. Committing belongs to the reviewer, after it
 * reads the diff and re-runs the project gates.
 *
 * Usage:
 *   node relay.mjs --brief <file> [options]
 *   cat brief.txt | node relay.mjs [options]
 *
 * Options:
 *   --brief <file>    Path to the brief. If omitted, read it from stdin.
 *   --cd <dir>        Working root (default: current directory).
 *   --lane <name>     Fleet lane from delegate-setup config (dials apply;
 *                     explicit flags win).
 *   --model <name>    Model or mode id from `perplexity computer models` for a
 *                     new session (e.g. light, standard, high, ultra, or a
 *                     model id; default: the CLI's configured default).
 *   --effort <level>  Reasoning effort for a new session (values listed by
 *                     `perplexity computer models --efforts`).
 *   --session <id>    Follow up in an existing session by id or session link;
 *                     send only the delta brief. Cannot be combined with
 *                     --resume-last or explicit --model/--effort.
 *   --resume-last     Continue the most recent session in --cd
 *                     (`--resume last`). Mutually exclusive with --session.
 *   --timeout <dur>   h/m/s duration (default: 30m). Passed to the CLI's
 *                     --timeout and enforced by the relay watchdog.
 *   --out-dir <dir>   Where to write run artifacts (default: a fresh private
 *                     dir under the system temp dir, outside the repo).
 *   -h, --help        Show this help.
 *
 * Result: written atomically to <out-dir>/result.json and summarized on stdout —
 *   status, exitCode, signal, perplexityVersion, sessionId, sessionUrl,
 *   turnStatus, errorCode, workdir, requestedWorkdir, placementVerified,
 *   sessionTarget, sessionTargetName, sessionDeviceId, finalMessage,
 *   touchedFiles (git porcelain for the confirmed local tree, null if git can't
 *   report or session placement is remote/unverified), and paths to brief.txt,
 *   final.txt, events.jsonl, and stderr.txt. If `session.started` reports a
 *   different device or working directory than `--cd` (or an unverified resumed
 *   session emits diff paths outside `--cd`), the relay fails closed and reports
 *   the actual location instead of attributing changes to `--cd`.
 *
 * Exit codes: a pre-run usage error (bad/missing args, empty brief, invalid
 * --cd, unsafe --out-dir) exits 2 before any run and writes no result file; a
 * missing `perplexity` binary exits 127 with a result file. A run that exits 0
 * without a `turn.completed` event (or with a CLI error event) is reported
 * failed with exit 1; otherwise CLI exit codes are preserved (3/4 sign-in,
 * 5 interaction required, 6 CLI access not enabled, 7 temporarily unavailable /
 * rate-limited, 8 CLI too old, 9 credits or spending limit, 124 timeout).
 */

import { spawn, execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { constants, tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { StringDecoder } from "node:string_decoder";

const MAX_BUFFERED_CHARS = 1_048_576;
const DEFAULT_TIMEOUT = "30m";
// A loaded Windows host made a 10s ceiling abort healthy dispatches; allow 60s (see #149).
const VERSION_PROBE_TIMEOUT_MS = 60_000;
const MAX_TIMER_MS = 2_147_483_647;
const PRIVATE_FILE_MODE = 0o600;
const IMPLEMENTER_KEY = "perplexity";
const DEFAULT_BIN = "perplexity";

// Flag-injection defense; keep in lockstep with delegate-setup MODEL_TOKEN.shellSafe.
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:\/-]*$/;
const SAFE_EFFORT = /^[a-z][a-z0-9-]*$/i;
// Accepts both thread UUIDs and Perplexity session URLs, never a leading dash or whitespace.
const SAFE_SESSION = /^[A-Za-z0-9][A-Za-z0-9._:\/-]*$/;

const EXIT_HINTS = {
  3: "sign-in required — ask the user to run `perplexity login`, then re-dispatch",
  4: "sign-in rejected or expired — ask the user to run `perplexity login`, then re-dispatch",
  5: "the session stopped to ask for input — read the session link and follow up with `--session <id>`",
  6: "Perplexity Computer CLI access is not enabled for this account or plan — stop and tell the user",
  7: "Perplexity is temporarily unavailable or rate-limited — retry later only if no sessionId was created",
  8: "the installed `perplexity` CLI is too old — ask the user to run `perplexity update`",
  9: "Perplexity credits or spending limit reached — stop and tell the user",
};

function applyFleetLane(opts, flagged) {
  if (!opts.lane) return;
  const script = join(dirname(fileURLToPath(import.meta.url)), "../../delegate-setup/scripts/lane.mjs");
  if (!existsSync(script)) {
    fail("--lane requires the delegate-setup skill installed beside this relay");
  }
  const r = spawnSync(
    process.execPath,
    [script, "resolve", "--cwd", opts.cd, "--lane", opts.lane, "--implementer", IMPLEMENTER_KEY],
    { encoding: "utf8", env: process.env },
  );
  if (r.error) fail(`lane resolve failed: ${r.error.message}`);
  if (r.status !== 0) {
    fail((r.stderr || "lane resolve failed").trim().replace(/^lane\.mjs:\s*/, ""));
  }
  let resolved;
  try {
    const lines = (r.stdout || "").trim().split("\n").filter(Boolean);
    resolved = JSON.parse(lines[lines.length - 1]);
  } catch {
    fail("lane resolve returned invalid JSON");
  }
  opts.laneSource = resolved.source;
  for (const [field, value] of Object.entries(resolved.dials || {})) {
    if (flagged.has(field)) continue;
    opts[field] = value;
  }
}

function makeEventScanner(onObject) {
  let buf = "";
  let index = 0;
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  return (chunk) => {
    if (!chunk) return;
    buf += chunk;
    for (;;) {
      while (index < buf.length) {
        const ch = buf[index];
        // Only track strings inside an object (depth > 0). At depth 0 we are
        // skipping a junk prefix, and an unmatched `"` there must not swallow the
        // real `{...}` that follows in the same chunk.
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === "\\") escaped = true;
          else if (ch === '"') inString = false;
        } else if (ch === '"') {
          if (depth > 0) inString = true;
        } else if (ch === "{") {
          if (depth === 0) start = index;
          depth += 1;
        } else if (ch === "}") {
          if (depth > 0) {
            depth -= 1;
            if (depth === 0 && start !== -1) {
              const slice = buf.slice(start, index + 1);
              try { onObject(JSON.parse(slice)); } catch { /* skip malformed */ }
              start = -1;
            }
          }
        }
        index += 1;
      }
      if (depth === 0 || start === -1 || buf.length - start <= MAX_BUFFERED_CHARS) break;
      // A complete object may exceed the retained-input cap within this chunk.
      // Drop only an oversized partial, then rescan its suffix so a later
      // concatenated event is not lost.
      buf = buf.slice(start + MAX_BUFFERED_CHARS);
      index = 0;
      start = -1;
      depth = 0;
      inString = false;
      escaped = false;
    }
    if (depth > 0 && start !== -1) {
      if (start > 0) {
        buf = buf.slice(start);
        index -= start;
        start = 0;
      }
    } else {
      buf = "";
      index = 0;
      start = -1;
    }
  };
}

function fail(message, code = 2) {
  process.stderr.write(`relay: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const flagged = new Set();
  const opts = {
    lane: null,
    laneSource: null,
    brief: null,
    cd: process.cwd(),
    model: null,
    effort: null,
    session: null,
    resumeLast: false,
    timeout: DEFAULT_TIMEOUT,
    outDir: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) fail(`${arg} requires a value`);
      i += 1;
      return value;
    };
    switch (arg) {
      case "-h":
      case "--help":
        process.stdout.write(headerComment());
        process.exit(0);
        break;
      case "--brief": opts.brief = next(); break;
      case "--cd": opts.cd = resolve(next()); break;
      case "--lane": opts.lane = next(); break;
      case "--model": opts.model = next(); flagged.add("model"); break;
      case "--effort": opts.effort = next(); flagged.add("effort"); break;
      case "--session": opts.session = next(); break;
      case "--resume-last": opts.resumeLast = true; break;
      case "--timeout": opts.timeout = next(); flagged.add("timeout"); break;
      case "--out-dir": opts.outDir = resolve(next()); break;
      default:
        fail(`unknown option: ${arg}`);
    }
  }
  applyFleetLane(opts, flagged);
  if (opts.session && opts.resumeLast) {
    fail("--session and --resume-last are mutually exclusive");
  }
  const resuming = Boolean(opts.session || opts.resumeLast);
  if (resuming && (flagged.has("model") || flagged.has("effort"))) {
    fail("--model and --effort apply to new sessions only; drop them when resuming with --session or --resume-last");
  }
  if (resuming) {
    // Lane defaults for model/effort cannot be passed alongside `perplexity computer exec --resume`.
    opts.model = null;
    opts.effort = null;
  }
  if (opts.model !== null && !SAFE_MODEL.test(opts.model)) {
    fail("--model must be a model or mode id from `perplexity computer models` (letters, digits, . _ : / -)");
  }
  if (opts.effort !== null && !SAFE_EFFORT.test(opts.effort)) {
    fail(`invalid --effort "${opts.effort}" (expected a bare token such as low, medium, high, xhigh, or max)`);
  }
  if (opts.session !== null && !SAFE_SESSION.test(opts.session)) {
    fail("--session must be a session id or link (letters, digits, . _ : / -)");
  }
  if (parseDuration(opts.timeout) === null) {
    fail(`--timeout "${opts.timeout}" is invalid or too long; use a positive h/m/s duration no longer than about 24 days`);
  }
  let workspace = null;
  try { workspace = statSync(opts.cd); } catch { /* reported below */ }
  if (!workspace?.isDirectory()) fail(`--cd ${opts.cd} is not a directory`);
  return opts;
}

function headerComment() {
  // The leading block comment doubles as --help text.
  const src = readFileSync(new URL(import.meta.url), "utf8");
  const match = src.match(/\/\*\*([\s\S]*?)\*\//);
  if (!match) return "relay.mjs — dispatch a brief to perplexity computer exec\n";
  return `${match[1].replace(/^\s*\* ?/gm, "").trim()}\n`;
}

function readBrief(opts) {
  if (opts.brief) {
    if (!existsSync(opts.brief)) fail(`brief file not found: ${opts.brief}`);
    return readFileSync(opts.brief, "utf8");
  }
  if (process.stdin.isTTY) {
    fail("no --brief given and stdin is a TTY; pass --brief <file> or pipe the brief on stdin");
  }
  let stdin = "";
  try {
    stdin = readFileSync(0, "utf8");
  } catch {
    stdin = "";
  }
  return stdin;
}

function parseDuration(duration) {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(duration);
  if (!match || (!match[1] && !match[2] && !match[3])) return null;
  try {
    const seconds =
      BigInt(match[1] || 0) * 3600n +
      BigInt(match[2] || 0) * 60n +
      BigInt(match[3] || 0);
    const milliseconds = seconds * 1000n;
    if (milliseconds <= 0n || milliseconds > BigInt(MAX_TIMER_MS)) return null;
    return Number(milliseconds);
  } catch {
    return null;
  }
}

function killChild(child, signal = "SIGTERM") {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    if (signal !== "SIGTERM") return;
    try {
      execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
        stdio: ["ignore", "ignore", "inherit"],
      });
    } catch {
      // The process tree already exited.
    }
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // The process group already exited.
    }
  }
}

function versionProbeTimeout(opts) {
  // The watchdog is only armed once perplexity is running, so the preflight needs a bound of its
  // own: a `perplexity --version` that never returns would wedge the relay here, before any
  // result.json exists, and --timeout could not reach it.
  return Math.min(parseDuration(opts.timeout), VERSION_PROBE_TIMEOUT_MS);
}

async function perplexityVersion(probeTimeoutMs, onChild) {
  const probe = await new Promise((resolveProbe) => {
    const child = spawn(DEFAULT_BIN, ["--version"], {
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    onChild(child);
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolveProbe({ stdout, stderr, ...result });
    };
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => finish({ code: null, error, timedOut: false }));
    child.on("close", (code) => finish({ code, error: null, timedOut }));
    timer = setTimeout(() => {
      timedOut = true;
      killChild(child, process.platform === "win32" ? "SIGTERM" : "SIGKILL");
      if (process.platform === "win32") {
        try { child.kill(); } catch { /* already exited */ }
      }
    }, probeTimeoutMs);
  });
  if (probe.timedOut) {
    return { version: null, error: Object.assign(new Error("perplexity --version timed out"), { code: "ETIMEDOUT", stderr: probe.stderr }) };
  }
  if (probe.error?.code === "ENOENT") return { version: null, error: null };
  if (probe.error) return { version: null, error: probe.error };
  if (probe.code !== 0) {
    return { version: null, error: Object.assign(new Error("perplexity --version failed"), { status: probe.code, stderr: probe.stderr }) };
  }
  return { version: probe.stdout.trim() || "unknown", error: null };
}

function gitTouchedFiles(cwd) {
  try {
    const output = execFileSync("git", ["status", "--porcelain", "-z"], {
      cwd,
      encoding: "utf8",
      timeout: 10_000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
    // -z keeps each name as it is on disk, unquoted. A rename or copy is followed by its
    // origin as a separate field; join the two back into "XY origin -> path".
    const fields = output.split("\0").filter((field) => field.length > 0);
    const lines = [];
    for (let i = 0; i < fields.length; i += 1) {
      const entry = fields[i];
      const status = entry.slice(0, 2);
      if (status.includes("R") || status.includes("C")) {
        i += 1;
        lines.push(`${status} ${fields[i]} -> ${entry.slice(3)}`);
      } else {
        lines.push(entry);
      }
    }
    return lines;
  } catch {
    return null;
  }
}

function asciiFold(value) {
  return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function canonicalFilePath(path) {
  const absolute = resolve(path);
  let parent;
  try { parent = realpathSync.native(dirname(absolute)); } catch { return absolute; }
  const leaf = basename(absolute);
  const canonical = join(parent, leaf);
  try { lstatSync(canonical); } catch { return canonical; }
  try {
    const entries = readdirSync(parent);
    if (entries.includes(leaf)) return canonical;
    const matches = entries.filter((entry) => asciiFold(entry) === asciiFold(leaf));
    return join(parent, matches.length === 1 ? matches[0] : leaf);
  } catch {
    return canonical;
  }
}

function buildArgv(opts) {
  const argv = ["computer", "exec", "--json", "--on-interaction", "deny", "--timeout", opts.timeout, "--no-save-assets"];
  if (opts.session) {
    argv.push("--resume", opts.session);
  } else if (opts.resumeLast) {
    argv.push("--resume", "last");
  } else {
    argv.push("--device", "here", "-C", opts.cd, "--no-project");
    if (opts.model) argv.push("--model", opts.model);
    if (opts.effort) argv.push("--effort", opts.effort);
  }
  argv.push("-"); // the brief goes on stdin, not argv
  return argv;
}

function isForeignAbsolutePath(value) {
  if (typeof value !== "string" || !value) return false;
  if (process.platform === "win32") return value.startsWith("/") && !value.startsWith("//");
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

function isAbsoluteAnyPlatform(value) {
  if (typeof value !== "string" || !value) return false;
  return isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\") || value.startsWith("/");
}

function normalizeDirPath(dir) {
  const absolute = resolve(dir);
  let real = absolute;
  try { real = realpathSync.native(absolute); } catch { /* directory may not exist on this device */ }
  return process.platform === "win32" ? asciiFold(real) : real;
}

function sameDirectory(left, right) {
  if (!left || !right) return false;
  if (isForeignAbsolutePath(left) || isForeignAbsolutePath(right)) return false;
  return normalizeDirPath(left) === normalizeDirPath(right);
}

function isPathInsideDir(filePath, dir) {
  if (!filePath || !dir || !isAbsoluteAnyPlatform(filePath)) return true;
  if (isForeignAbsolutePath(filePath)) return false;
  const normDir = normalizeDirPath(dir);
  const absFile = resolve(filePath);
  let realFile = absFile;
  try {
    realFile = realpathSync.native(absFile);
  } catch {
    try {
      const parent = realpathSync.native(dirname(absFile));
      realFile = join(parent, basename(absFile));
    } catch { /* fall back to resolved path */ }
  }
  const normFile = process.platform === "win32" ? asciiFold(realFile) : realFile;
  const rel = relative(normDir, normFile);
  return rel === "" || (rel !== ".." && !rel.startsWith("..\\") && !rel.startsWith("../") && !isAbsolute(rel));
}

function evaluatePlacement(opts, state) {
  const {
    resuming,
    sessionStarted,
    sessionTarget,
    sessionTargetName,
    sessionDeviceId,
    sessionWorkdir,
    diffPaths,
  } = state;
  const outsideDiffPaths = diffPaths.filter((path) => !isPathInsideDir(path, opts.cd));
  const base = {
    requestedWorkdir: opts.cd,
    sessionTarget,
    sessionTargetName,
    sessionDeviceId,
    ...(outsideDiffPaths.length ? { outsideDiffPaths } : {}),
  };

  // A session on Cloud or another connected device did not run in local --cd.
  if (sessionTarget !== null && sessionTarget !== "here") {
    const targetLabel = sessionTargetName ? `${sessionTarget} (${sessionTargetName})` : sessionTarget;
    const where = sessionWorkdir ? ` in "${sessionWorkdir}"` : "";
    return {
      ...base,
      workdir: sessionWorkdir,
      placementVerified: false,
      mismatch: `session ran on target "${targetLabel}"${where}, not on this device at --cd "${opts.cd}" — inspect the session link or target device directly`,
      touchedFilesDir: null,
    };
  }

  // A session whose reported working directory differs from --cd ran in another tree.
  if (sessionWorkdir !== null && !sameDirectory(sessionWorkdir, opts.cd)) {
    const canInspectActual = sessionTarget === "here" && !isForeignAbsolutePath(sessionWorkdir) && existsSync(sessionWorkdir);
    return {
      ...base,
      workdir: sessionWorkdir,
      placementVerified: false,
      mismatch: `session ran in "${sessionWorkdir}", not --cd "${opts.cd}" — inspect "${sessionWorkdir}" before continuing`,
      touchedFilesDir: canInspectActual ? sessionWorkdir : null,
    };
  }

  // Both this device ("here") and a matching working directory were confirmed.
  if (sessionTarget === "here" && sessionWorkdir !== null) {
    return {
      ...base,
      workdir: opts.cd,
      placementVerified: true,
      mismatch: null,
      touchedFilesDir: opts.cd,
    };
  }

  // Fresh runs pass `--device here -C <cd>` explicitly; a session.started event that fails to
  // confirm both cannot be attributed to --cd.
  if (!resuming && sessionStarted) {
    const actualWorkdir = sessionWorkdir ?? null;
    const canInspect = sessionTarget === "here" && actualWorkdir !== null && !isForeignAbsolutePath(actualWorkdir) && existsSync(actualWorkdir);
    return {
      ...base,
      workdir: actualWorkdir,
      placementVerified: false,
      mismatch: `session.started did not confirm local placement in --cd "${opts.cd}" (target=${sessionTarget ?? "unknown"}, working_directory=${sessionWorkdir ?? "omitted"}) — inspect the session link before trusting the working tree`,
      touchedFilesDir: canInspect ? actualWorkdir : null,
    };
  }

  // `perplexity computer exec --resume` omits `working_directory` and sets `target: null` in
  // `session.started`. Reject any observed edit outside `--cd`, and otherwise leave `workdir`
  // and `touchedFiles` unverified rather than attributing `--cd`'s git status to the session.
  if (resuming) {
    if (outsideDiffPaths.length > 0) {
      const sample = outsideDiffPaths.slice(0, 3).join(", ");
      const extra = outsideDiffPaths.length > 3 ? ` (+${outsideDiffPaths.length - 3} more)` : "";
      return {
        ...base,
        workdir: sessionWorkdir,
        placementVerified: false,
        mismatch: `resumed session did not confirm --cd "${opts.cd}" and edited paths outside it (${sample}${extra}) — inspect the actual repository and session link before continuing`,
        touchedFilesDir: null,
      };
    }
    return {
      ...base,
      workdir: sessionWorkdir,
      placementVerified: false,
      mismatch: null,
      touchedFilesDir: null,
    };
  }

  // Fresh run ended (failed, timed out, or aborted) before session.started arrived.
  return {
    ...base,
    workdir: opts.cd,
    placementVerified: false,
    mismatch: null,
    touchedFilesDir: opts.cd,
  };
}

function prepareRunDir(opts, brief) {
  const startedAt = new Date().toISOString();
  // Keep relay artifacts outside the target repository so touchedFiles reports
  // Perplexity's Git-visible edits without the helper's own files.
  const outDir = opts.outDir || mkdtempSync(join(tmpdir(), "delegate-relay-"));
  if (opts.outDir) mkdirSync(outDir, { recursive: true });
  const run = {
    startedAt,
    briefPath: join(outDir, "brief.txt"),
    finalPath: join(outDir, "final.txt"),
    eventsPath: join(outDir, "events.jsonl"),
    stderrPath: join(outDir, "stderr.txt"),
    resultPath: join(outDir, "result.json"),
  };
  const paths = [run.finalPath, run.resultPath, run.briefPath, run.eventsPath, run.stderrPath];
  // Refuse differently cased artifacts on case-insensitive filesystems (macOS/Windows).
  for (const path of paths) {
    if (basename(canonicalFilePath(path)) !== basename(path)) {
      fail(`--out-dir contains a case-aliased ${basename(path)} artifact`);
    }
  }
  let entries = [];
  try { entries = readdirSync(outDir); } catch { /* the writers report an unusable output directory */ }
  const collides = paths.some((path) => entries.includes(basename(path)));
  if (collides) {
    let priorRun = false;
    try {
      priorRun = lstatSync(run.resultPath).isFile() &&
        JSON.parse(readFileSync(run.resultPath, "utf8")).schema === "delegate-relay.result.v1";
    } catch { /* an absent, malformed, or linked marker is not reusable */ }
    if (!priorRun) fail("--out-dir contains relay artifacts without a prior delegate-relay.result.v1 result");
  }
  for (const path of paths) {
    if (!entries.includes(basename(path))) continue;
    try {
      const artifact = lstatSync(path);
      if (artifact.isFile() || artifact.isSymbolicLink()) {
        rmSync(path, { force: true });
      }
    } catch { /* the writer will report an unusable artifact path */ }
  }
  writeFileSync(run.briefPath, brief, { encoding: "utf8", mode: PRIVATE_FILE_MODE, flag: "wx" });
  writeFileSync(run.eventsPath, "", { encoding: "utf8", mode: PRIVATE_FILE_MODE, flag: "wx" });
  writeFileSync(run.stderrPath, "", { encoding: "utf8", mode: PRIVATE_FILE_MODE, flag: "wx" });
  return run;
}

function makeResultWriter(opts, version, run) {
  return (extra) => {
    const result = {
      schema: "delegate-relay.result.v1",
      lane: opts.lane,
      laneSource: opts.laneSource,
      tool: "perplexity",
      workdir: opts.cd,
      requestedWorkdir: opts.cd,
      placementVerified: null,
      sessionTarget: null,
      sessionTargetName: null,
      sessionDeviceId: null,
      model: opts.model,
      effort: opts.effort,
      autonomy: "--device here --on-interaction deny: local tools run on this device and approval prompts are declined (no per-dispatch sandbox, no read-only mode)",
      session: opts.session,
      resumed: Boolean(opts.session || opts.resumeLast),
      perplexityVersion: version,
      startedAt: run.startedAt,
      finishedAt: new Date().toISOString(),
      briefPath: run.briefPath,
      finalPath: existsSync(run.finalPath) ? run.finalPath : null,
      eventsPath: run.eventsPath,
      stderrPath: run.stderrPath,
      sessionUrl: null,
      turnStatus: null,
      errorCode: null,
      ...extra,
    };
    const resultContents = `${JSON.stringify(result, null, 2)}\n`;
    let resultTemporary = null;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const resultCandidate = `${run.resultPath}.${process.pid}.${randomBytes(12).toString("hex")}.tmp`;
      try {
        writeFileSync(resultCandidate, resultContents, { encoding: "utf8", mode: PRIVATE_FILE_MODE, flag: "wx" });
        resultTemporary = resultCandidate;
        break;
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
    }
    if (resultTemporary === null) throw new Error("could not reserve a result.json temporary file");
    try {
      renameSync(resultTemporary, run.resultPath);
    } catch (error) {
      rmSync(resultTemporary, { force: true });
      throw error;
    }
    return result;
  };
}

function reportUnavailable(writeResult, resultPath) {
  const result = writeResult({
    status: "perplexity_unavailable",
    exitCode: 127,
    signal: null,
    sessionId: null,
    finalMessage: "",
    touchedFiles: null,
  });
  printSummary(result, resultPath);
  process.stderr.write("relay: `perplexity` not found on PATH. Install the official Perplexity CLI and run `perplexity login`.\n");
  process.exit(127);
}

function reportVersionFailure(opts, writeResult, run, error, probeTimeoutMs) {
  const timedOut = error?.code === "ETIMEDOUT";
  const stderr = String(error?.stderr || "").trim();
  if (stderr) appendFileSync(run.stderrPath, `${stderr}\n`, "utf8");
  const message = timedOut
    ? `perplexity --version preflight timed out after ${probeTimeoutMs}ms; Perplexity was not dispatched`
    : `perplexity --version preflight failed${Number.isInteger(error?.status) ? ` with exit ${error.status}` : ""}; Perplexity was not dispatched`;
  const result = writeResult({
    status: timedOut ? "timeout" : "failed",
    exitCode: timedOut ? 124 : Number.isInteger(error?.status) ? error.status : 1,
    signal: null,
    sessionId: null,
    finalMessage: "",
    touchedFiles: gitTouchedFiles(opts.cd),
    stderrTail: stderr ? stderr.split("\n").slice(-20) : [],
    error: message,
  });
  printSummary(result, run.resultPath);
  process.stderr.write(`relay: ${message}\n`);
  process.exit(result.exitCode);
}

function installPreflightSignalHandlers(opts, run, writeResult, getChild) {
  let active = true;
  const handlers = new Map();
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    const handler = () => {
      if (!active) return;
      active = false;
      const child = getChild();
      if (child) killChild(child, process.platform === "win32" ? "SIGTERM" : "SIGKILL");
      const result = writeResult({
        status: "aborted",
        exitCode: 128 + (constants.signals[sig] || 15),
        signal: sig,
        sessionId: null,
        finalMessage: "",
        touchedFiles: gitTouchedFiles(opts.cd),
        error: `the relay was killed by ${sig} during the perplexity version preflight; Perplexity was not dispatched`,
      });
      printSummary(result, run.resultPath);
      process.exit(result.exitCode);
    };
    handlers.set(sig, handler);
    process.on(sig, handler);
  }
  return () => {
    active = false;
    for (const [sig, handler] of handlers) process.removeListener(sig, handler);
  };
}

function dispatchToPerplexity(opts, brief, run, writeResult) {
  const child = spawn(DEFAULT_BIN, buildArgv(opts), {
    cwd: opts.cd,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32", // POSIX: lead a new process group so killChild can fell the whole tree
  });

  child.stdin.on("error", () => {}); // an early exit is reported through "close"
  child.stdin.end(brief);

  const resuming = Boolean(opts.session || opts.resumeLast);
  let sessionStarted = false;
  let sessionId = null;
  let sessionUrl = null;
  let sessionTarget = null;
  let sessionTargetName = null;
  let sessionDeviceId = null;
  let sessionWorkdir = null;
  let turnStatus = null;
  let errorCode = null;
  let cliError = null;
  const diffPaths = [];
  const seenDiffPaths = new Set();
  const textChunks = [];
  const stderrTail = [];

  const placementFields = () => {
    const placement = evaluatePlacement(opts, {
      resuming,
      sessionStarted,
      sessionTarget,
      sessionTargetName,
      sessionDeviceId,
      sessionWorkdir,
      diffPaths,
    });
    return {
      placement,
      fields: {
        workdir: placement.workdir,
        requestedWorkdir: placement.requestedWorkdir,
        placementVerified: placement.placementVerified,
        sessionTarget: placement.sessionTarget,
        sessionTargetName: placement.sessionTargetName,
        sessionDeviceId: placement.sessionDeviceId,
        ...(placement.outsideDiffPaths ? { outsideDiffPaths: placement.outsideDiffPaths } : {}),
        touchedFiles: placement.touchedFilesDir ? gitTouchedFiles(placement.touchedFilesDir) : null,
      },
    };
  };

  const scan = makeEventScanner((event) => {
    if (!event || typeof event !== "object") return;
    if (event.type === "session.started") {
      sessionStarted = true;
      if (typeof event.thread_id === "string" && event.thread_id) sessionId = event.thread_id;
      if (typeof event.web_url === "string" && event.web_url) sessionUrl = event.web_url;
      if (typeof event.target === "string" && event.target) sessionTarget = event.target;
      if (typeof event.target_name === "string" && event.target_name) sessionTargetName = event.target_name;
      if (typeof event.device_id === "string" && event.device_id) sessionDeviceId = event.device_id;
      if (typeof event.working_directory === "string" && event.working_directory) sessionWorkdir = event.working_directory;
    } else if ((event.type === "item.completed" || event.type === "item.started") && event.item?.kind === "diff") {
      const path = typeof event.item.path === "string" ? event.item.path.trim() : "";
      if (path && !seenDiffPaths.has(path)) {
        seenDiffPaths.add(path);
        diffPaths.push(path);
      }
    } else if (event.type === "item.completed" && event.item?.kind === "answer_markdown") {
      const text = String(event.item.markdown ?? "");
      if (text) textChunks.push(text);
    } else if (event.type === "turn.completed") {
      turnStatus = typeof event.status === "string" && event.status ? event.status : "completed";
    } else if (event.type === "turn.failed" || event.type === "turn.cancelled" || event.type === "turn.awaiting_reply") {
      turnStatus = typeof event.status === "string" && event.status
        ? event.status
        : event.type.slice("turn.".length);
      if (event.error && typeof event.error === "object") {
        if (typeof event.error.code === "string" && event.error.code) errorCode = event.error.code;
        const msg = typeof event.error.message === "string" ? event.error.message : "";
        cliError = errorCode && msg ? `${errorCode}: ${msg}` : msg || errorCode || cliError;
      }
    } else if (event.type === "error") {
      if (typeof event.code === "string" && event.code) errorCode = event.code;
      const msg = typeof event.error === "string" ? event.error : "";
      cliError = errorCode && msg ? `${errorCode}: ${msg}` : msg || errorCode || "perplexity error";
    }
  });

  // Decode across chunk boundaries: a multibyte UTF-8 character split between
  // two data events would otherwise decode as U+FFFD and corrupt the report.
  // Files get the raw bytes; only in-memory parsing goes through the decoders.
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");

  const recordStderr = (text) => {
    for (const line of text.split("\n")) {
      if (line.trim()) stderrTail.push(line.trimEnd());
    }
    while (stderrTail.length > 20) stderrTail.shift();
  };

  child.stdout.on("data", (chunk) => {
    appendFileSync(run.eventsPath, chunk);
    scan(stdoutDecoder.write(chunk));
  });

  child.stderr.on("data", (chunk) => {
    process.stderr.write(chunk);
    appendFileSync(run.stderrPath, chunk);
    recordStderr(stderrDecoder.write(chunk));
  });

  const persistFinal = () => {
    const message = textChunks.join("\n\n").trim();
    if (!message) return { text: "", error: null };
    try {
      // Create final.txt once with wx so a symlink cannot be followed after prepareRunDir.
      writeFileSync(run.finalPath, `${message}\n`, { encoding: "utf8", mode: PRIVATE_FILE_MODE, flag: "wx" });
      return { text: message, error: null };
    } catch (error) {
      return { text: message, error: `could not safely create final.txt: ${error.code || error.message}` };
    }
  };

  let settled = false;
  let watchdogFired = false;
  let sigkillTimer = null;
  const timeoutMs = parseDuration(opts.timeout) ?? parseDuration(DEFAULT_TIMEOUT);
  const watchdogTimer = setTimeout(() => {
    watchdogFired = true;
    child.once("exit", () => {
      child.stdout.destroy();
      child.stderr.destroy();
    });
    killChild(child);
    sigkillTimer = setTimeout(() => {
      if (!settled) killChild(child, "SIGKILL");
    }, 10_000);
  }, timeoutMs);

  const clearWatchdog = () => {
    clearTimeout(watchdogTimer);
    if (sigkillTimer) clearTimeout(sigkillTimer);
  };

  // The relay's own death must still produce a result: without this, a kill from the
  // orchestrator's side (its command timeout, a stopped task, a closed terminal) writes
  // no result.json and leaves the perplexity child running or dying mid-edit with nothing
  // recording why. SIGTERM/SIGHUP registration is a no-op on Windows; SIGINT works there.
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(sig, () => {
      if (settled) return;
      settled = true;
      clearWatchdog();
      killChild(child);
      try {
        scan(stdoutDecoder.end());
        recordStderr(stderrDecoder.end());
        const final = persistFinal();
        const { fields: placed } = placementFields();
        const abortedFields = {
          status: "aborted",
          exitCode: 128 + (constants.signals[sig] || 15),
          signal: sig,
          sessionId,
          sessionUrl,
          turnStatus,
          errorCode,
          finalMessage: final.text,
          ...placed,
          stderrTail: stderrTail.slice(-20),
          error: final.error || `the relay was killed by ${sig}; perplexity was terminated with it — inspect the working tree before re-dispatching`,
        };
        const result = writeResult(abortedFields);
        printSummary(result, run.resultPath);
        setTimeout(() => {
          killChild(child, "SIGKILL");
          // the child may flush files during the grace window; refresh the snapshot so the
          // artifact matches the tree the orchestrator will actually find
          const { fields: refreshed } = placementFields();
          writeResult({ ...abortedFields, ...refreshed });
          process.exit(result.exitCode);
        }, 2000);
      } catch (error) {
        killChild(child, "SIGKILL");
        throw error;
      }
    });
  }

  // A grandchild that outlives perplexity and inherited the pipes keeps stdout/stderr open, so
  // "close" never fires and the relay waits forever, writing no result. Once perplexity itself is
  // gone the pipes hold nothing we still need, so drop them after a short drain grace and let
  // "close" run. This is the normal-exit twin of the stream teardown the watchdog already
  // does on the timeout path.
  child.once("exit", () => {
    // The implementer already exited. Leaving the watchdog armed lets a drain that
    // overlaps the remaining budget fire, set watchdogFired, and report timeout.
    if (!watchdogFired) clearWatchdog();
    const drain = setTimeout(() => {
      if (settled) return;
      child.stdout.destroy();
      child.stderr.destroy();
    }, 500);
    if (typeof drain.unref === "function") drain.unref();
  });

  child.on("error", (err) => {
    if (settled) return;
    settled = true;
    clearWatchdog();
    scan(stdoutDecoder.end());
    recordStderr(stderrDecoder.end());
    const final = persistFinal();
    const { fields: placed } = placementFields();
    const result = writeResult({
      status: "failed",
      exitCode: 1,
      signal: null,
      sessionId,
      sessionUrl,
      turnStatus,
      errorCode,
      finalMessage: final.text,
      ...placed,
      stderrTail: stderrTail.slice(-20),
      error: final.error || String(err && err.message ? err.message : err),
    });
    printSummary(result, run.resultPath);
    process.exit(1);
  });

  child.on("close", (code, signal) => {
    if (settled) return;
    settled = true;
    clearWatchdog();
    // a descendant that ignored SIGTERM must not outlive the timeout report: once the
    // parent is down, sweep the group (no-op where taskkill already felled the tree)
    if (watchdogFired) killChild(child, "SIGKILL");
    scan(stdoutDecoder.end());
    recordStderr(stderrDecoder.end());
    const final = persistFinal();
    const { placement, fields: placed } = placementFields();
    // A timed-out run is failed even if perplexity handles SIGTERM by exiting 0 -
    // orchestrators key off status and the relay exit code.
    const timedOut = watchdogFired || code === 124;
    // A parsed turn.completed event with status "completed" and no error event proves
    // the turn finished cleanly; exit 0 with a cut stream, error event, or placement
    // mismatch fails closed.
    const turnOk = turnStatus === "completed" && !cliError;
    const succeeded = code === 0 && turnOk && !timedOut && final.error === null && placement.mismatch === null;
    const mapped = code ?? (constants.signals[signal] ? 128 + constants.signals[signal] : 1);
    const exitCode = succeeded ? 0 : timedOut ? 124 : mapped === 0 ? 1 : mapped;
    const baseReason = final.error
      ? final.error
      : watchdogFired
        ? `perplexity did not finish within --timeout ${opts.timeout}; killed by the relay watchdog`
        : timedOut
          ? `perplexity reached --timeout ${opts.timeout}`
          : cliError
            ? cliError
            : code === 0 && !turnOk
              ? turnStatus
                ? `perplexity exited 0 with turn status "${turnStatus}" instead of "completed"`
                : "perplexity exited 0 without a turn.completed event"
              : null;
    const failureReason = baseReason && placement.mismatch
      ? `${baseReason}; ${placement.mismatch}`
      : baseReason || placement.mismatch;
    const result = writeResult({
      status: succeeded ? "completed" : timedOut ? "timeout" : "failed",
      exitCode,
      signal: signal ?? null,
      sessionId,
      sessionUrl,
      turnStatus,
      errorCode,
      finalMessage: final.text,
      ...placed,
      ...(succeeded ? {} : { stderrTail: stderrTail.slice(-20) }),
      ...(failureReason ? { error: failureReason } : {}),
    });
    printSummary(result, run.resultPath);
    process.exit(result.exitCode);
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const brief = readBrief(opts);
  if (!brief.trim()) fail("empty brief (pass --brief <file> or pipe the brief on stdin)");

  // Prepare the run dir before probing, so a preflight that times out or fails still has
  // somewhere to publish result.json rather than exiting silently.
  const run = prepareRunDir(opts, brief);
  let resultWriter = makeResultWriter(opts, null, run);
  const writeResult = (extra) => resultWriter(extra);
  let preflightChild = null;
  const clearPreflightSignals = installPreflightSignalHandlers(opts, run, writeResult, () => preflightChild);
  const probeTimeoutMs = versionProbeTimeout(opts);
  const probe = await perplexityVersion(probeTimeoutMs, (child) => { preflightChild = child; });
  resultWriter = makeResultWriter(opts, probe.version, run);

  if (!probe.version && !probe.error) {
    clearPreflightSignals();
    reportUnavailable(writeResult, run.resultPath);
    return;
  }
  if (probe.error) {
    clearPreflightSignals();
    reportVersionFailure(opts, writeResult, run, probe.error, probeTimeoutMs);
    return;
  }
  clearPreflightSignals();
  dispatchToPerplexity(opts, brief, run, writeResult);
}

function printSummary(result, resultPath) {
  const lines = [];
  lines.push("");
  const versionLabel = result.perplexityVersion
    ? (result.perplexityVersion.startsWith("perplexity ") ? result.perplexityVersion : `perplexity ${result.perplexityVersion}`)
    : "perplexity ?";
  lines.push(`relay: ${result.status} (exit ${result.exitCode}${result.signal ? `, killed by ${result.signal}` : ""})  ·  ${versionLabel}`);
  if (result.error) lines.push(`error: ${result.error}`);
  if (EXIT_HINTS[result.exitCode]) lines.push(`hint: ${EXIT_HINTS[result.exitCode]}`);
  if (result.signal === "SIGKILL" && result.status === "failed") lines.push("hint: the host killed the process (commonly the OOM killer or a supervisor timeout) — this is not a perplexity error; check host memory and re-dispatch, or split the task into smaller briefs.");
  if (result.signal === "SIGTERM" && result.status === "failed") lines.push("hint: something outside the relay terminated perplexity (a supervisor, the session ending, or a manual kill) — when the relay itself does the killing it reports status \"timeout\" or \"aborted\" instead; inspect the working tree before re-dispatching.");
  lines.push(`autonomy: ${result.autonomy}`);
  if (result.resumed) lines.push(result.session ? `mode: resumed session ${result.session}` : "mode: resumed last session in --cd");
  if (result.sessionTarget && result.sessionTarget !== "here") {
    const targetLabel = result.sessionTargetName
      ? `${result.sessionTarget} (${result.sessionTargetName})`
      : result.sessionTarget;
    lines.push(`location: ${targetLabel}${result.workdir ? ` · ${result.workdir}` : ""} (requested --cd: ${result.requestedWorkdir})`);
  } else if (result.workdir && result.requestedWorkdir && !sameDirectory(result.workdir, result.requestedWorkdir)) {
    lines.push(`workdir: ${result.workdir} (requested --cd: ${result.requestedWorkdir})`);
  } else if (result.placementVerified === false && result.resumed && result.requestedWorkdir) {
    lines.push(`workdir: ${result.workdir ?? "unverified"} (requested --cd: ${result.requestedWorkdir}; Perplexity did not confirm session device/folder on resume)`);
  }
  if (result.outsideDiffPaths && result.outsideDiffPaths.length) {
    lines.push(`edits reported outside --cd: ${result.outsideDiffPaths.slice(0, 10).join(", ")}${result.outsideDiffPaths.length > 10 ? ` (+${result.outsideDiffPaths.length - 10} more)` : ""}`);
  }
  if (result.sessionId) lines.push(`session id (follow up with: --session ${result.sessionId})`);
  if (result.sessionUrl) lines.push(`session link: ${result.sessionUrl}`);
  if (result.status === "timeout" || result.status === "aborted") lines.push("check the session on the web: it may still be running in Perplexity's cloud");
  const touched = result.touchedFiles;
  if (touched === null) {
    if (result.placementVerified === false && (result.resumed || (result.sessionTarget && result.sessionTarget !== "here"))) {
      lines.push("touched files: unverified — inspect git status in the session's actual working tree and check session link");
    } else {
      lines.push("touched files: git unavailable — inspect the working tree directly");
    }
  } else {
    lines.push(`touched files: ${touched.length}`);
    for (const file of touched.slice(0, 40)) lines.push(`  ${file}`);
    if (touched.length > 40) lines.push(`  … and ${touched.length - 40} more`);
  }
  if (result.stderrTail && result.stderrTail.length) {
    lines.push("last stderr:");
    for (const line of result.stderrTail.slice(-8)) lines.push(`  ${line}`);
  }
  lines.push("");
  lines.push("--- Perplexity final report ---");
  lines.push(result.finalMessage || "(no final message captured)");
  lines.push("--- end report ---");
  lines.push("");
  lines.push(`result: ${resultPath}`);
  lines.push("relay does not commit. Review the diff, re-run the project gates yourself, then commit from the orchestrator.");
  process.stdout.write(`${lines.join("\n")}\n`);
}

main();
