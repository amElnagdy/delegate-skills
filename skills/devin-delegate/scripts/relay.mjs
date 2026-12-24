#!/usr/bin/env node
/**
 * delegate-skills · devin-delegate · relay.mjs
 *
 * Dispatch a self-contained brief to the Devin CLI (`devin --print`), capture
 * the run, and write a structured result the orchestrating agent can review.
 * The orchestrator runs this one command and reads the result JSON — every
 * Devin-specific mechanic lives in here, which keeps the skill
 * orchestrator-agnostic. Shell-capable agents use the same file contract.
 *
 * Trust posture: relay.mjs itself makes no network calls, reads or writes no
 * credentials, and sends no telemetry; it has no dependencies (Node built-ins
 * only). It shells out only to `devin` and `git`. The `devin` process it launches
 * does authenticate — exactly as you do at the terminal. Read this file before
 * you run it.
 *
 * Autonomy, in Devin's own terms: `devin` takes `--permission-mode` of `normal`
 * (alias `auto`, the default), `accept-edits`, `smart`, or `dangerous` (aliases
 * `yolo`, `bypass`), plus a Research Preview `--sandbox` flag that selects
 * `autonomous`. In non-interactive `--print` mode a tool call that would prompt
 * is rejected instead ("rejected a tool call that requires confirmation"), so
 * `normal` is an effective read-only posture at the tool boundary: read-only
 * tools auto-approve, while edits and shell commands are refused. It is not a
 * hard guarantee — the user's own config `allow` rules (e.g. `Write(...)`) still
 * pre-approve those writes — so `--read-only` pairs `--permission-mode normal`
 * with a read-only instruction in the brief and a Git-visible change tripwire
 * reported as `readOnlyViolation`. The relay's default is `--permission-mode
 * smart`: workspace edits auto-approve and a fast model auto-runs clearly-safe
 * shell commands, while installs, mutating `git`, `rm`, and `sudo` are refused
 * in non-interactive mode (so the implementer cannot commit). The relay always
 * passes `--respect-workspace-trust false`, so Devin runs in any --cd directory
 * without its folder trust check and honours that repository's own hooks and
 * agent configuration — point --cd only at repositories you trust.
 *
 * It deliberately does NOT commit. Committing belongs to the reviewer, after it
 * reads the diff and re-runs the project gates.
 *
 * Usage:
 *   node relay.mjs --brief <file> [options]
 *   cat brief.txt | node relay.mjs [options]
 *
 * Options:
 *   --brief <file>          Path to the brief. If omitted, the brief is read from stdin.
 *   --cd <dir>              Working root for Devin (default: current directory).
 *   --lane <name>           Fleet lane from delegate-setup config (dials apply; explicit flags win).
 *   --model <name>          Model for this run (default: Devin's own configured model).
 *   --permission-mode <mode>
 *                           normal | auto | accept-edits | smart | dangerous | yolo | bypass
 *                           (default: smart; `auto` is an alias of normal, `yolo`/`bypass`
 *                           of dangerous).
 *   --sandbox               [Research Preview] Run with Devin's OS-level exec sandbox
 *                           (selects autonomous mode; macOS out of the box, Linux needs
 *                           bwrap+socat). Ignored with --read-only, which is refused.
 *   --read-only             Read-only posture: --permission-mode normal plus a read-only
 *                           instruction in the brief, checked afterwards by a Git-visible
 *                           readOnlyViolation tripwire. Detects a change; a config allow
 *                           rule can still pre-approve one.
 *   --session <id>          Continue a specific session by id (the sessionId from a prior
 *                           result.json); send only the delta brief.
 *   --resume-last           Continue the most recent session in the working directory.
 *                           Mutually exclusive with --session.
 *   --devin-path <file>     The devin executable to launch (overrides PATH; DEVIN_CLI does
 *                           the same). Use it when devin is installed but not on PATH.
 *   --clean-env             Launch Devin and its version preflight with only runtime basics.
 *                           Changes inherited variables only; does not protect files or other
 *                           same-user secrets.
 *   --keep-env <name>       Keep one additional variable under --clean-env (repeatable).
 *                           Required for environment-backed auth and other stripped variables.
 *   --timeout <dur>         Relay-side watchdog (default: off). Durations use h/m/s
 *                           strings like 30m or 2h. On expiry the devin child is killed
 *                           and result.json gets status "timeout". Devin has no timeout
 *                           flag of its own, so the watchdog is relay-only.
 *   --out-dir <dir>         Where to write run artifacts (default: a fresh dir under
 *                           the system temp dir, outside the target repository).
 *   -h, --help              Show this help.
 *
 * Result: written to <out-dir>/result.json and summarized on stdout —
 *   status, exitCode, signal, devinVersion, sessionId (from the ATIF --export, for a
 *   later --session), permissionMode, sandbox, model, finalMessage (Devin's plain-stdout
 *   report), touchedFiles (git porcelain, null if git can't report), readOnlyViolation,
 *   stderrTail on a run that did not succeed, and the paths to brief.txt, final.txt,
 *   session.atif.json and result.json.
 *
 * Exit codes: a pre-run usage error (bad/missing args, empty brief) exits 2
 * before any run and writes no result file; a missing `devin` binary exits 127;
 * otherwise the exit code mirrors Devin's own (0 success, non-zero failure).
 * If the child dies on a signal, the exit code is 128 plus the signal number and
 * `result.json` records the signal.
 * Once the brief validates, `result.json` is written on every outcome —
 * completed, failed, timeout (the --timeout watchdog fired), aborted (the relay
 * itself was killed and forwarded the kill to devin), or devin_unavailable. An
 * orchestrator that polls for the file must therefore also treat a non-zero exit
 * with no file as a usage error.
 *
 * Process model: the relay always passes `--process-model in-process`, so the
 * agent runs inside the `devin` child rather than in a shared background daemon.
 * That is what makes the watchdog and the abort teardown able to fell the whole
 * tree — a daemon-backed run would outlive the client and orphan the agent.
 *
 * Child environment: the relay removes only inherited WINDSURF_API_KEY (injected
 * by Windsurf terminals; Devin's agent prefers it over the stored `devin auth`
 * login and fails with "failed to start ACP agent session" — behavior observed
 * in #124). Every other entry is preserved, and the version preflight uses the
 * same environment. Run `devin` directly if you need the injected-key path.
 */

import { spawn, execFileSync, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { constants, tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { TextDecoder } from "node:util";

const VERSION_PROBE_TIMEOUT_MS = 10_000;
const MAX_TIMER_MS = 2_147_483_647;
// Devin's --print report arrives on stdout; bound what the relay holds in memory so a
// pathological stream cannot exhaust it. A real final report is far smaller than this.
const MAX_REPORT_CHARS = 1_048_576;
const SAFE_SESSION = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const SAFE_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Devin's --model takes a fuzzy model name ("claude-opus-4.6", "opus", "codex").
// devin launches without a shell on any platform, but the same shell-safe token
// family keeps the value inert and matches the delegate-setup MODEL_TOKEN.shellSafe.
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
// Devin's own permission modes. `auto` is an alias of `normal`; `yolo`/`bypass`
// are aliases of `dangerous`; `autonomous` is selected by --sandbox, not by name.
const PERMISSION_MODES = ["normal", "auto", "accept-edits", "smart", "dangerous", "yolo", "bypass"];
const PRIVATE_FILE_MODE = 0o600;

const IMPLEMENTER_KEY = "devin";
const DEFAULT_BIN = "devin";

const READ_ONLY_PROMPT = [
  "This run is read-only. Do not create, edit, move, or delete any file, and do not run",
  "commands that change the working tree, the Git index, or anything outside it.",
  "Read, search, and run read-only commands only, then put your whole answer in your",
  "final message.",
].join(" ");

// Devin's exit is 0 or 1 for most failures; the real cause shows up on stderr.
const AUTH_STDERR = /\bnot (?:logged|authenticated|signed)[ -]?in\b|\bauth login\b|unauthori[sz]ed|failed to start acp agent session/i;
const QUOTA_STDERR = /\bquota\b|\brate[ -]?limit\b|too many requests\b|\b429\b/i;

function canonicalizeMode(mode) {
  if (mode === "auto") return "normal";
  if (mode === "yolo" || mode === "bypass") return "dangerous";
  return mode;
}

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
    if (field === "permissionMode" && (flagged.has("permissionMode") || flagged.has("readOnly"))) continue;
    if (field === "readOnly" && flagged.has("readOnly")) continue;
    opts[field] = value;
  }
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
    permissionMode: "smart",
    permissionModeConfigured: false,
    sandbox: false,
    readOnly: false,
    session: null,
    resumeLast: false,
    devinPath: null,
    cleanEnv: false,
    keepEnv: [],
    timeout: null,
    outDir: null,
    launcher: null,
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
      case "--permission-mode":
        opts.permissionMode = next();
        opts.permissionModeConfigured = true;
        flagged.add("permissionMode");
        break;
      case "--sandbox": opts.sandbox = true; flagged.add("sandbox"); break;
      case "--read-only": opts.readOnly = true; flagged.add("readOnly"); break;
      case "--session": opts.session = next(); break;
      case "--resume-last": opts.resumeLast = true; break;
      case "--devin-path": opts.devinPath = next(); break;
      case "--clean-env": opts.cleanEnv = true; break;
      case "--keep-env": opts.keepEnv.push(next()); break;
      case "--timeout": opts.timeout = next(); flagged.add("timeout"); break;
      case "--out-dir": opts.outDir = resolve(next()); break;
      default:
        fail(`unknown option: ${arg}`);
    }
  }
  applyFleetLane(opts, flagged);
  if (opts.model !== null && !SAFE_MODEL.test(opts.model)) {
    fail("--model contains unsupported characters (allowed: letters, digits, . _ : / -)");
  }
  if (!PERMISSION_MODES.includes(opts.permissionMode)) {
    fail(`invalid --permission-mode "${opts.permissionMode}" (expected one of: ${PERMISSION_MODES.join(", ")})`);
  }
  if (opts.readOnly && opts.sandbox) {
    fail("--read-only cannot be combined with --sandbox (--sandbox selects autonomous mode, which is write-capable)");
  }
  if (opts.readOnly && opts.permissionModeConfigured && canonicalizeMode(opts.permissionMode) !== "normal") {
    fail(`--read-only cannot be combined with --permission-mode ${opts.permissionMode} (read-only uses --permission-mode normal)`);
  }
  if (opts.keepEnv.length && !opts.cleanEnv) {
    fail("--keep-env requires --clean-env");
  }
  const invalidEnvName = opts.keepEnv.find((name) => !SAFE_ENV_NAME.test(name));
  if (invalidEnvName) {
    fail(`invalid --keep-env "${invalidEnvName}" (expected an environment variable name)`);
  }
  const missingEnvName = opts.keepEnv.find((name) => process.env[name] === undefined);
  if (missingEnvName) {
    fail(`--keep-env "${missingEnvName}" is not set`);
  }
  // The watchdog is relay-only (devin has no timeout flag), so a malformed
  // --timeout must fail loudly here - a silent no-watchdog fallback would be wrong.
  if (opts.timeout !== null && parseDuration(opts.timeout) === null) {
    fail(`--timeout "${opts.timeout}" is invalid or too long; use a positive h/m/s duration no longer than about 24 days`);
  }
  if (opts.session !== null && opts.resumeLast) {
    fail("--session and --resume-last are mutually exclusive; pass only one");
  }
  if (opts.session !== null && !SAFE_SESSION.test(opts.session)) {
    fail("--session must be a session id (letters, digits, . _ : -)");
  }
  opts.launcher = resolveLauncher(opts.devinPath || process.env.DEVIN_CLI || null);
  return opts;
}

/**
 * --devin-path / DEVIN_CLI → PATH. The official installer puts `devin` in
 * ~/.local/bin, which only a login shell reliably adds to PATH; naming it
 * explicitly is the honest fix when an orchestrator's non-login shell misses it.
 * devin is a native binary on every platform, so no shell is ever needed.
 */
function resolveLauncher(configured) {
  if (configured !== null && !configured.trim()) configured = null;
  const bin = configured && /[\\/]/.test(configured) ? resolve(configured) : configured || DEFAULT_BIN;
  if (process.platform === "win32" && configured && !isAbsolute(configured)) {
    fail("on Windows --devin-path / DEVIN_CLI must be an absolute path");
  }
  return { bin };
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

function headerComment() {
  // The leading block comment doubles as --help text.
  const src = readFileSync(new URL(import.meta.url), "utf8");
  const match = src.match(/\/\*\*([\s\S]*?)\*\//);
  if (!match) return "relay.mjs — dispatch a brief to devin --print\n";
  return match[1].replace(/^\s*\* ?/gm, "").trim() + "\n";
}

function readBrief(opts) {
  if (opts.brief) {
    if (!existsSync(opts.brief)) fail(`brief file not found: ${opts.brief}`);
    return readFileSync(opts.brief, "utf8");
  }
  // No --brief: read from stdin (fd 0). Empty stdin is an error.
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

function versionProbeTimeout(opts) {
  // The watchdog is only armed once devin is running, so the preflight needs a bound of
  // its own: a `devin --version` that never returns would wedge the relay here, before
  // any result.json exists, and --timeout could not reach it.
  const timeoutMs = opts.timeout === null ? null : parseDuration(opts.timeout);
  return timeoutMs === null ? VERSION_PROBE_TIMEOUT_MS : Math.min(timeoutMs, VERSION_PROBE_TIMEOUT_MS);
}

function cleanEnvironment(opts) {
  const keep = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM",
    "TMPDIR", "DEVIN_CLI", "SystemRoot", "SystemDrive", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
    "TEMP", "TMP", "PATHEXT", "COMSPEC", ...opts.keepEnv];
  return Object.fromEntries(keep.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
}

function devinEnv(opts) {
  const env = opts.cleanEnv ? cleanEnvironment(opts) : { ...process.env };
  // Windsurf terminals inject WINDSURF_API_KEY, and Devin's agent prefers it over the
  // stored `devin auth` login, rejecting it with "failed to start ACP agent session"
  // (observed in #124). Remove only that variable — every other entry survives — for
  // the version preflight and the dispatch alike; run `devin` by hand for the key path.
  if (process.platform === "win32") {
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === "WINDSURF_API_KEY") delete env[key];
    }
  } else {
    delete env.WINDSURF_API_KEY;
  }
  return env;
}

function devinVersion(launcher, probeTimeoutMs, env) {
  try {
    const options = { encoding: "utf8", timeout: probeTimeoutMs, killSignal: "SIGKILL", env };
    const version = execFileSync(launcher.bin, ["--version"], options).trim();
    return { version: version || "unknown", error: null };
  } catch (error) {
    if (error?.code === "ENOENT") return { version: null, error: null };
    // Anything else — a hung probe we killed, or a real non-zero exit — means devin is
    // installed but not usable. Reporting that as "unavailable" would send the caller
    // off to reinstall a binary that is already there.
    return { version: null, error };
  }
}

// Devin's read-only is --permission-mode normal (read-only tools auto-approve; edits and
// shell commands are rejected in non-interactive mode), but a config allow rule can still
// pre-approve those writes, so the claim gets checked rather than trusted — the same
// tripwire claude-delegate, grok-delegate, and mcode-delegate carry, and byte-identical to
// theirs by contract.
// Porcelain status alone cannot see every write. A path that is " M file" before a run and
// " M file" after it produces an identical line, so comparing status lines proves nothing about
// its contents — which is why the read-only tripwire below fingerprints the already-dirty paths
// as well. Two sentinels stand for "could not fingerprint"; they are never treated as unchanged.
const FINGERPRINT_UNREADABLE = "<unreadable>";
const FINGERPRINT_DIRECTORY = "<directory>";

function gitRepoRoot(cwd) {
  // Porcelain paths are relative to the repository ROOT, not to the directory git ran in
  // (--porcelain forces status.relativePaths off). Joining them against a --cd that is a
  // subdirectory would look for <repo>/src/src/file and find nothing at either end.
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      timeout: 10_000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\n$/, "") || null;
  } catch {
    return null;
  }
}

function gitStatusEntries(cwd) {
  // -z so a path containing a space, a quote, or a newline stays one field rather than being
  // quoted and escaped; -uall so an untracked directory is expanded into its files, because a
  // collapsed "?? dir/" line never changes when a file inside it does.
  try {
    const output = execFileSync("git", ["status", "--porcelain", "-z", "-uall"], {
      cwd,
      timeout: 10_000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
    const fields = new TextDecoder("utf-8", { fatal: true }).decode(output)
      .split("\0").filter((field) => field.length > 0);
    const entries = [];
    for (let i = 0; i < fields.length; i += 1) {
      const entry = fields[i];
      const status = entry.slice(0, 2);
      const path = entry.slice(3);
      // R and C can sit in EITHER status column, and under -z such an entry is followed by its
      // origin path as its own unprefixed field. Consume that field in both cases. A rename
      // origin belongs in the dirty set (the file moved away from it); a copy origin does not,
      // since a copy source can be a perfectly clean file.
      const renamed = status.includes("R");
      const copied = status.includes("C");
      let origin = null;
      if (renamed || copied) {
        i += 1;
        origin = fields[i] ?? null;
      }
      entries.push({ status, path, origin });
    }
    return entries;
  } catch {
    return null;
  }
}

function dirtyPaths(cwd) {
  const entries = gitStatusEntries(cwd);
  if (entries === null) return null;
  const paths = [];
  for (const entry of entries) {
    paths.push(entry.path);
    if (entry.status.includes("R") && entry.origin !== null) paths.push(entry.origin);
  }
  return paths;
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

function gitPathKey(root, path) {
  let canonicalRoot;
  try { canonicalRoot = realpathSync.native(root); } catch { canonicalRoot = resolve(root); }
  const key = relative(canonicalRoot, canonicalFilePath(path));
  return process.platform === "win32" ? key.replaceAll("\\", "/") : key;
}

function gitPathIsExcluded(root, path, excluded, foldedExcluded) {
  return excluded.has(path) ||
    (foldedExcluded.has(asciiFold(path)) && excluded.has(gitPathKey(root, join(root, path))));
}

function gitTripwireState(cwd, excludedPaths) {
  const root = gitRepoRoot(cwd);
  if (root === null) return null;
  const entries = gitStatusEntries(cwd);
  if (entries === null) return null;
  const excluded = new Set(excludedPaths.map((path) => gitPathKey(root, path)));
  const foldedExcluded = new Set([...excluded].map(asciiFold));
  return entries.flatMap((entry) => [
    [entry.status, "path", entry.path],
    ...(entry.origin === null ? [] : [[entry.status.replace(/[^RC]/g, " "), "origin", entry.origin]]),
  ]
    .filter(([, , path]) => !gitPathIsExcluded(root, path, excluded, foldedExcluded)));
}

function pathFingerprint(absolutePath) {
  // Identity, not just bytes: a retargeted symlink, a flipped mode bit, or a file replaced by a
  // directory are all writes, and none of them change file contents.
  let stats;
  try {
    stats = lstatSync(absolutePath);
  } catch (error) {
    // Absence is a state, not a failure - it differs from every real fingerprint, so a deletion
    // or a re-creation still registers. Any other errno means we genuinely cannot tell.
    return error && error.code === "ENOENT" ? "absent" : FINGERPRINT_UNREADABLE;
  }
  if (stats.isSymbolicLink()) {
    try {
      return `symlink:${readlinkSync(absolutePath, { encoding: "buffer" }).toString("hex")}`;
    } catch {
      return FINGERPRINT_UNREADABLE;
    }
  }
  // A directory in the dirty set is a submodule, whose contents belong to another repository.
  // Reported as unknown coverage rather than silently passed off as unchanged.
  if (stats.isDirectory()) return FINGERPRINT_DIRECTORY;
  if (!stats.isFile()) return FINGERPRINT_UNREADABLE;
  let fd;
  try {
    // Streamed rather than read whole: an unignored multi-gigabyte artifact must not be pulled
    // into memory just to answer whether it changed.
    const hash = createHash("sha256");
    fd = openSync(absolutePath, "r");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      hash.update(buffer.subarray(0, read));
    }
    return `file:${(stats.mode & 0o7777).toString(8)}:${hash.digest("hex")}`;
  } catch {
    return FINGERPRINT_UNREADABLE;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* already closed */ }
    }
  }
}

function gitIndexFingerprints(root, paths) {
  if (paths.length === 0) return new Map();
  try {
    const output = execFileSync("git", ["ls-files", "--stage", "-z"], {
      cwd: root,
      timeout: 10_000,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
    const wanted = new Set(paths);
    const prints = new Map(paths.map((path) => [path, []]));
    for (const field of new TextDecoder("utf-8", { fatal: true }).decode(output).split("\0")) {
      if (!field) continue;
      const separator = field.indexOf("\t");
      if (separator === -1) return null;
      const path = field.slice(separator + 1);
      if (wanted.has(path)) prints.get(path).push(field.slice(0, separator));
    }
    return prints;
  } catch {
    return null;
  }
}

function fingerprintPaths(root, paths) {
  // `complete` goes false the moment one path cannot be fingerprinted, so the caller reports
  // "unknown" instead of an unearned clean bill of health.
  const indexPrints = gitIndexFingerprints(root, paths);
  const prints = new Map();
  let complete = indexPrints !== null;
  for (const path of paths) {
    const file = pathFingerprint(join(root, path));
    if (file === FINGERPRINT_UNREADABLE || file === FINGERPRINT_DIRECTORY) complete = false;
    prints.set(path, { file, index: indexPrints?.get(path) ?? null });
  }
  return { prints, complete };
}

function fingerprintDirtyPaths(cwd, excludedPaths) {
  // Only the already-dirty set is covered. A path that is clean at dispatch and gets written
  // surfaces as a brand-new porcelain line anyway, and fingerprinting a whole repository per run
  // would cost far more than the case it covers.
  const root = gitRepoRoot(cwd);
  if (root === null) return null;
  const paths = dirtyPaths(cwd);
  if (paths === null) return null;
  const excluded = new Set(excludedPaths.map((path) => gitPathKey(root, path)));
  const foldedExcluded = new Set([...excluded].map(asciiFold));
  return {
    root,
    ...fingerprintPaths(root, paths.filter((path) => !gitPathIsExcluded(root, path, excluded, foldedExcluded))),
  };
}

function changedDirtyPaths(before) {
  // Re-fingerprint exactly the baseline paths, not whatever happens to be dirty now: a path the
  // run newly dirtied is already reported by the porcelain comparison, and letting an unreadable
  // one of those blind this signal would be a regression, not caution.
  if (!before) return { changed: [], complete: false };
  const now = fingerprintPaths(before.root, [...before.prints.keys()]);
  const changed = [];
  for (const [path, print] of before.prints) {
    const current = now.prints.get(path);
    const fileKnown = print.file !== FINGERPRINT_UNREADABLE && current.file !== FINGERPRINT_UNREADABLE;
    const fileChanged = fileKnown &&
      !(print.file === FINGERPRINT_DIRECTORY && current.file === FINGERPRINT_DIRECTORY) &&
      current.file !== print.file;
    const indexChanged = print.index !== null && current.index !== null &&
      JSON.stringify(current.index) !== JSON.stringify(print.index);
    if (fileChanged || indexChanged) changed.push(path);
  }
  return { changed: changed.sort(), complete: before.complete && now.complete };
}

function readOnlyVerdict(beforeTree, afterTree, beforeFingerprints) {
  // Three-valued on purpose. Proof of a write settles it even when the other signal is unknown;
  // only when nothing is proven AND coverage is incomplete is the answer genuinely unknown.
  // Collapsing that last case to false is the false assurance a tripwire must never give.
  const changed = changedDirtyPaths(beforeFingerprints);
  const porcelainMoved =
    beforeTree !== null && afterTree !== null && JSON.stringify(beforeTree) !== JSON.stringify(afterTree);
  if (porcelainMoved || changed.changed.length > 0) return true;
  if (beforeTree === null || afterTree === null || !changed.complete) return null;
  return false;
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

function effectivePermissionMode(opts) {
  if (opts.sandbox) return "autonomous";
  if (opts.readOnly) return "normal";
  return canonicalizeMode(opts.permissionMode);
}

function autonomyLabel(opts) {
  if (opts.readOnly) {
    return "--permission-mode normal + read-only instruction (edits and shell rejected in non-interactive mode; config allow rules may pre-approve; a git tripwire reports any change)";
  }
  if (opts.sandbox) {
    return "--sandbox (autonomous: exec confined by the OS sandbox; direct edit/write tools still prompt)";
  }
  return `--permission-mode ${canonicalizeMode(opts.permissionMode)} (devin's own mode; config allow rules may broaden it)`;
}

function buildArgv(opts, run) {
  // The brief goes in via --prompt-file, never argv, so it stays out of the host
  // process list and a brief that begins with "-" can't be misread as a flag.
  // devin is a native binary on every platform, so nothing here is shell-quoted.
  const argv = [
    "--print",
    "--process-model", "in-process",
    "--respect-workspace-trust", "false",
  ];
  if (opts.sandbox) {
    argv.push("--sandbox");
  } else {
    argv.push("--permission-mode", effectivePermissionMode(opts));
  }
  if (opts.resumeLast) argv.push("--continue");
  else if (opts.session) argv.push("--resume", opts.session);
  if (opts.model) argv.push("--model", opts.model);
  argv.push("--export", run.exportPath);
  argv.push("--prompt-file", run.briefPath);
  return argv;
}

/** The relay's own files, excluded from the read-only tripwire: --out-dir may sit inside the repo. */
function relayArtifacts(run) {
  return [run.briefPath, run.finalPath, run.exportPath, run.resultPath];
}

function prepareRunDir(opts, brief) {
  const startedAt = new Date().toISOString();
  // Keep relay artifacts outside the target repository so touchedFiles reports
  // Devin's Git-visible edits without the helper's own files.
  const outDir = opts.outDir || mkdtempSync(join(tmpdir(), "delegate-relay-"));
  if (opts.outDir) mkdirSync(outDir, { recursive: true });
  const run = {
    startedAt,
    finalPath: join(outDir, "final.txt"),
    briefPath: join(outDir, "brief.txt"),
    exportPath: join(outDir, "session.atif.json"),
    resultPath: join(outDir, "result.json"),
    // Set only when the relay itself creates final.txt. result.json reports finalPath
    // from this flag, never from existsSync: a pre-existing file at that name (a
    // rename, a symlink, or one placed during the abort grace window) is not ours.
    finalCreated: false,
  };
  const paths = [run.finalPath, run.briefPath, run.exportPath, run.resultPath];
  // On a case-insensitive volume a differently-cased endpoint IS the relay's file:
  // brief.txt/final.txt would be created over it, and devin's --export would overwrite
  // it. Reject every endpoint, not just result.json, before anything is dispatched.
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
  // Exact relay files may be reused, but no stale artifact endpoint may survive:
  // final.txt and the export are written after dispatch and would otherwise follow a symlink.
  for (const path of paths) {
    if (!entries.includes(basename(path))) continue;
    try {
      const artifact = lstatSync(path);
      if (artifact.isFile() || artifact.isSymbolicLink()) {
        rmSync(path, { force: true });
      }
    } catch { /* the writer will report an unusable artifact path */ }
  }
  // Exclusive creation closes the cleanup-to-write race and refuses a
  // differently cased endpoint on case-insensitive filesystems.
  const briefContents = opts.readOnly ? `${brief.trimEnd()}\n\n${READ_ONLY_PROMPT}\n` : brief;
  writeFileSync(run.briefPath, briefContents, { encoding: "utf8", mode: PRIVATE_FILE_MODE, flag: "wx" });
  // final.txt is created once at the end from the captured stdout, exclusively, so an
  // implementer that renamed a file to `final.txt` is not clobbered. The ATIF export is
  // written by devin itself, so its mode is devin's, not this relay's.
  return run;
}

function makeResultWriter(opts, version, run, beforeTree, beforeFingerprints) {
  // Returns writeResult(extra): merges the per-outcome fields onto the run's
  // standing metadata, persists result.json, and returns the object it just
  // wrote so the caller can hand it straight to printSummary. It also owns the
  // read-only verdict, so every outcome path — completed, failed, timeout,
  // aborted — gets a freshly measured one without threading it through.
  return (extra) => {
    const result = {
      schema: "delegate-relay.result.v1",
      lane: opts.lane,
      laneSource: opts.laneSource,
      workdir: opts.cd,
      readOnly: opts.readOnly,
      permissionMode: effectivePermissionMode(opts),
      sandbox: opts.sandbox,
      autonomy: autonomyLabel(opts),
      model: opts.model,
      session: opts.session,
      resumeLast: opts.resumeLast,
      cleanEnv: opts.cleanEnv,
      keepEnv: opts.keepEnv,
      devinVersion: version,
      startedAt: run.startedAt,
      finishedAt: new Date().toISOString(),
      briefPath: run.briefPath,
      finalPath: run.finalCreated ? run.finalPath : null,
      exportPath: run.exportPath,
      sessionId: null,
      // Absent on write-capable runs would read as "not checked"; null says the
      // question does not apply, and only --read-only replaces it with a verdict.
      readOnlyViolation: null,
      ...extra,
    };
    if (opts.readOnly) {
      result.readOnlyViolation = readOnlyVerdict(
        beforeTree,
        gitTripwireState(opts.cd, relayArtifacts(run)),
        beforeFingerprints,
      );
    }
    // Publish atomically so a polling orchestrator never reads a half-written file
    // (same idiom as claude-delegate's writeJsonAtomic and qoder-delegate).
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

function readSessionId(exportPath) {
  // Devin's --export writes an ATIF JSON with session_id at the top level.
  if (!existsSync(exportPath)) return null;
  try {
    const doc = JSON.parse(readFileSync(exportPath, "utf8"));
    return typeof doc.session_id === "string" && doc.session_id ? doc.session_id : null;
  } catch {
    return null;
  }
}

function reportUnavailable(opts, writeResult, resultPath) {
  const result = writeResult({
    status: "devin_unavailable",
    exitCode: 127,
    signal: null,
    finalMessage: "",
    touchedFiles: null,
  });
  printSummary(result, resultPath);
  process.stderr.write(`relay: \`${opts.launcher.bin}\` not found. Install the Devin CLI (https://cli.devin.ai/install.sh), run \`devin auth login\`, or point --devin-path / DEVIN_CLI at the binary.\n`);
  process.exit(127);
}

function reportVersionFailure(opts, writeResult, run, error, probeTimeoutMs) {
  const timedOut = error?.code === "ETIMEDOUT";
  const stderr = String(error?.stderr || "").trim();
  const message = timedOut
    ? `${opts.launcher.bin} --version preflight timed out after ${probeTimeoutMs}ms; Devin was not dispatched`
    : `${opts.launcher.bin} --version preflight failed${Number.isInteger(error?.status) ? ` with exit ${error.status}` : ""}; Devin was not dispatched`;
  const result = writeResult({
    status: timedOut ? "timeout" : "failed",
    exitCode: timedOut ? 124 : Number.isInteger(error?.status) ? error.status : 1,
    signal: null,
    finalMessage: "",
    touchedFiles: gitTouchedFiles(opts.cd),
    stderrTail: stderr ? stderr.split("\n").slice(-20) : [],
    error: message,
  });
  printSummary(result, run.resultPath);
  process.stderr.write(`relay: ${message}\n`);
  process.exit(result.exitCode);
}

function dispatchToDevin(opts, brief, run, writeResult, env) {
  const argv = buildArgv(opts, run);
  // detached on POSIX: the child leads a new process group so killChild can fell the whole tree.
  const child = spawn(opts.launcher.bin, argv, { cwd: opts.cd, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32", env });

  const stderrTail = [];
  const stderrDecoder = new StringDecoder("utf8");
  const stdoutDecoder = new StringDecoder("utf8");
  let reportBuf = "";
  let reportTruncated = false;

  // Devin's --print writes the final report to plain stdout. It is buffered (bounded)
  // and written to final.txt once at the end with an exclusive create, so a file the
  // implementer renamed to `final.txt` is never clobbered and the report file stays private.
  child.stdout.on("data", (chunk) => {
    if (reportBuf.length >= MAX_REPORT_CHARS) {
      reportTruncated = true;
      return;
    }
    reportBuf += stdoutDecoder.write(chunk);
  });

  child.stderr.on("data", (chunk) => {
    process.stderr.write(chunk); // surface devin progress/warnings live for the orchestrator
    const text = stderrDecoder.write(chunk);
    for (const line of text.split("\n")) {
      if (line.trim()) stderrTail.push(line.trimEnd());
    }
    while (stderrTail.length > 20) stderrTail.shift();
  });

  // Flush the stream decoders only at points where no further output can arrive (the
  // child is dead and the pipes drained): StringDecoder.end() mid-stream would corrupt
  // a multibyte character split across the flush boundary.
  const flushStreams = () => {
    reportBuf += stdoutDecoder.end();
    const tail = stderrDecoder.end();
    if (tail.trim()) stderrTail.push(tail.trimEnd());
    while (stderrTail.length > 20) stderrTail.shift();
  };

  // The report lives in memory until one exclusive create at the end. assembleReport
  // formats it without touching the filesystem; persistFinal is the single write.
  const assembleReport = () =>
    (reportBuf + (reportTruncated ? "\n[report truncated by relay at 1 MiB]" : "")).trim();

  const persistFinal = () => {
    const text = assembleReport();
    if (!text) return { text: "", error: null };
    try {
      // final.txt is created exactly once, exclusively (wx), and only by the relay: this
      // refuses a symlink, a case-aliased endpoint, or a file an implementer renamed to
      // `final.txt` — and it is never reopened by pathname, so a file swapped in after
      // this point is never truncated. An occupied endpoint leaves the existing file
      // untouched and surfaces the collision in result.json.
      writeFileSync(run.finalPath, `${text}\n`, { encoding: "utf8", mode: PRIVATE_FILE_MODE, flag: "wx" });
      run.finalCreated = true;
      return { text, error: null };
    } catch (error) {
      return { text, error: `could not safely create final.txt: ${error.code || error.message}` };
    }
  };

  let settled = false;
  let watchdogFired = false;
  let watchdogTimer = null;
  let sigkillTimer = null;
  const timeoutMs = opts.timeout === null ? null : parseDuration(opts.timeout);
  if (timeoutMs !== null) {
    watchdogTimer = setTimeout(() => {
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
  }

  const clearWatchdog = () => {
    if (watchdogTimer) clearTimeout(watchdogTimer);
    if (sigkillTimer) clearTimeout(sigkillTimer);
  };

  // The relay's own death must still produce a result: without this, a kill from the
  // orchestrator's side (its command timeout, a stopped task, a closed terminal) writes
  // no result.json and leaves the devin child running or dying mid-edit with nothing
  // recording why. SIGTERM/SIGHUP registration is a no-op on Windows; SIGINT works there.
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.on(sig, () => {
      if (settled) return;
      settled = true;
      clearWatchdog();
      killChild(child);
      const abortError = `the relay was killed by ${sig}; devin was terminated with it — inspect the working tree before re-dispatching`;
      try {
        // Publish the aborted result immediately, but defer final.txt: the grace window
        // below is the only place it is created, exactly once and exclusively. Until
        // then finalPath stays null, so result.json does not advertise the path before
        // the relay creates the report.
        const abortedFields = {
          status: "aborted",
          exitCode: 128 + (constants.signals[sig] || 15),
          signal: sig,
          sessionId: readSessionId(run.exportPath),
          finalMessage: assembleReport(),
          touchedFiles: gitTouchedFiles(opts.cd),
          stderrTail: stderrTail.slice(-20),
          error: abortError,
        };
        const result = writeResult(abortedFields);
        printSummary(result, run.resultPath);
        setTimeout(() => {
          killChild(child, "SIGKILL");
          // Shutdown handling carried forward from #124: the child may flush its final
          // report to stdout and write the ATIF export during the grace window, and
          // with no event stream the buffered stdout is the only copy — so the
          // refreshed write re-reads both. final.txt is created here, once, exclusively:
          // an occupied endpoint keeps the existing file and surfaces the collision.
          flushStreams();
          const lateFinal = persistFinal();
          writeResult({
            ...abortedFields,
            sessionId: readSessionId(run.exportPath),
            finalMessage: lateFinal.text,
            touchedFiles: gitTouchedFiles(opts.cd),
            error: lateFinal.error ? `${abortError}; ${lateFinal.error}` : abortError,
          });
          process.exit(result.exitCode);
        }, 2000);
      } catch (error) {
        killChild(child, "SIGKILL");
        throw error;
      }
    });
  }

  // A grandchild that outlives devin and inherited the pipes keeps stdout/stderr open, so
  // "close" never fires and the relay waits forever, writing no result. Once devin itself is
  // gone the pipes hold nothing we still need — finalMessage is read from final.txt, and the
  // stderr log is appended synchronously as it arrives — so drop them after a short drain
  // grace and let "close" run. This is the normal-exit twin of the stream teardown the
  // watchdog already does on the timeout path.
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
    const result = writeResult({
      status: "failed",
      exitCode: 1,
      signal: null,
      sessionId: readSessionId(run.exportPath),
      finalMessage: "",
      touchedFiles: gitTouchedFiles(opts.cd),
      error: String(err && err.message ? err.message : err),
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
    flushStreams();
    const final = persistFinal();
    // A timed-out run is never a success even if devin handles SIGTERM by exiting 0 -
    // orchestrators key off status and the relay exit code.
    const succeeded = code === 0 && !watchdogFired && final.error === null;
    const mapped = code ?? (constants.signals[signal] ? 128 + constants.signals[signal] : 1);
    const result = writeResult({
      status: succeeded ? "completed" : watchdogFired ? "timeout" : "failed",
      exitCode: succeeded ? 0 : mapped === 0 ? 1 : mapped,
      signal: signal ?? null,
      sessionId: readSessionId(run.exportPath),
      finalMessage: final.text,
      touchedFiles: gitTouchedFiles(opts.cd),
      ...(succeeded ? {} : { stderrTail: stderrTail.slice(-20) }),
      ...(final.error
        ? { error: final.error }
        : watchdogFired
        ? { error: `devin did not finish within --timeout ${opts.timeout}; killed by the relay watchdog` }
        : {}),
    });
    printSummary(result, run.resultPath);
    process.exit(result.exitCode);
  });

  // devin takes the brief from --prompt-file, never stdin, so close stdin at once
  // rather than leave it open for an interactive prompt that can never be answered.
  child.stdin.on("error", () => {});
  child.stdin.end();
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const brief = readBrief(opts);
  if (!brief.trim()) fail("empty brief (pass --brief <file> or pipe the brief on stdin)");

  // Prepare the run dir before probing, so a preflight that times out or fails still has
  // somewhere to publish result.json rather than exiting silently.
  const run = prepareRunDir(opts, brief);
  const beforeTree = opts.readOnly ? gitTripwireState(opts.cd, relayArtifacts(run)) : null;
  const beforeFingerprints = opts.readOnly ? fingerprintDirtyPaths(opts.cd, relayArtifacts(run)) : null;
  const probeTimeoutMs = versionProbeTimeout(opts);
  const env = devinEnv(opts);
  const probe = devinVersion(opts.launcher, probeTimeoutMs, env);
  const writeResult = makeResultWriter(opts, probe.version, run, beforeTree, beforeFingerprints);

  if (!probe.version && !probe.error) {
    reportUnavailable(opts, writeResult, run.resultPath);
    return;
  }
  if (probe.error) {
    reportVersionFailure(opts, writeResult, run, probe.error, probeTimeoutMs);
    return;
  }

  dispatchToDevin(opts, brief, run, writeResult, env);
}

function printSummary(result, resultPath) {
  const lines = [];
  lines.push("");
  lines.push(`relay: ${result.status} (exit ${result.exitCode}${result.signal ? `, killed by ${result.signal}` : ""})  ·  devin ${result.devinVersion ?? "?"}`);
  if (result.status === "failed" && [result.error, ...(result.stderrTail ?? [])].some((line) => line && AUTH_STDERR.test(line))) {
    lines.push("hint: this looks like an authentication problem — run `devin auth login` at a terminal, then re-dispatch");
  }
  if (result.status === "failed" && [result.error, ...(result.stderrTail ?? [])].some((line) => line && QUOTA_STDERR.test(line))) {
    lines.push("hint: this looks like a quota or rate-limit error — check your Devin plan limits and retry later");
  }
  if (result.signal === "SIGKILL" && result.status === "failed") lines.push("hint: the host killed the process (commonly the OOM killer or a supervisor timeout) — this is not a Devin error; check host memory and re-dispatch, or split the task into smaller briefs.");
  if (result.signal === "SIGTERM" && result.status === "failed") lines.push("hint: something outside the relay terminated devin (a supervisor, the session ending, or a manual kill) — when the relay itself does the killing it reports status \"timeout\" or \"aborted\" instead; inspect the working tree before re-dispatching.");
  lines.push(`autonomy: ${result.autonomy}`);
  if (result.resumeLast) lines.push("mode: resumed most recent session");
  if (result.session) lines.push(`mode: resumed session ${result.session}`);
  if (result.sessionId) lines.push(`session id (resume with: --session ${result.sessionId})`);
  if (result.readOnly) {
    lines.push(result.readOnlyViolation === null
      ? "read-only check: not verifiable (git could not report) — inspect the working tree directly"
      : result.readOnlyViolation
        ? "read-only check: FAILED — the tree changed beyond this relay's artifacts; treat the run as write-capable and review the diff"
        : "read-only check: no Git-visible change detected (ignored or outside-repository paths are not covered)");
  }
  const touched = result.touchedFiles;
  if (touched === null) {
    lines.push("touched files: git unavailable — inspect the working tree directly");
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
  lines.push("--- devin final report ---");
  lines.push(result.finalMessage || "(no final message captured)");
  lines.push("--- end report ---");
  lines.push("");
  lines.push(`result: ${resultPath}`);
  lines.push("relay does not commit. Review the diff, re-run the project gates yourself, then commit from the orchestrator.");
  process.stdout.write(`${lines.join("\n")}\n`);
}

main();