import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

// Devin is launched as `devin --print --process-model in-process --respect-workspace-trust false`,
// with the permission mode explicit and the brief on --prompt-file (never argv).
const CONSTANT = ["--print", "--process-model", "in-process", "--respect-workspace-trust", "false"];

function dispatch(h, name, relayArgs, env = {}) {
  const outDir = join(h.scratch, `out-${name}-devin`);
  const workDir = h.freshRepo(`work-${name}-devin`);
  const argsFile = join(h.scratch, `args-${name}-devin`);
  const run = spawnSync(process.execPath, [
    h.relayPath("devin"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", outDir,
    ...relayArgs,
  ], {
    env: { ...h.baseEnv, SMOKE_MODE: "devin-success", SMOKE_ARGS_FILE: argsFile, ...env },
    encoding: "utf8",
  });
  const captured = existsSync(argsFile) ? JSON.parse(readFileSync(argsFile, "utf8")) : { args: [], brief: "" };
  return { run, outDir, workDir, captured };
}

export async function runDevin(h) {
// A differently-cased ATIF export endpoint is the relay's own file on a case-insensitive
// volume (Windows, default macOS): devin's --export would overwrite it. The guard rejects
// every endpoint before dispatch; on a case-sensitive volume the name is simply a distinct
// file and the run proceeds. Runs on both platforms so the native Windows gate covers it.
{
  const caseProbe = join(h.scratch, "case-probe-devin");
  writeFileSync(caseProbe, "lower\n");
  writeFileSync(join(h.scratch, "CASE-PROBE-DEVIN"), "upper\n");
  const caseSensitive = readFileSync(caseProbe, "utf8") === "lower\n";
  const workDir = h.freshRepo("work-case-aliased-devin");
  const outDir = join(h.scratch, "out-case-aliased-devin");
  mkdirSync(outDir);
  const exportVictim = join(outDir, "Session.Atif.Json");
  writeFileSync(exportVictim, "user export\n");
  const run = spawnSync(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
  ], { env: { ...h.baseEnv, SMOKE_MODE: "devin-success" }, encoding: "utf8" });
  if (caseSensitive) {
    h.check("devin case-aliased export: a distinct name on a case-sensitive volume is left alone",
      run.status === 0 && readFileSync(exportVictim, "utf8") === "user export\n");
  } else {
    h.check("devin case-aliased export: a differently-cased endpoint is rejected before dispatch",
      run.status === 2 && /case-aliased/.test(run.stderr) && readFileSync(exportVictim, "utf8") === "user export\n");
  }
}
if (h.WIN) {
  // devin is a native .exe on Windows (no .cmd shim), so the smoke compiles a
  // real fake devin.exe; assert the launch resolves it, the brief arrives on
  // --prompt-file, and the inherited WINDSURF_API_KEY is stripped (with a sentinel
  // that must survive) at the preflight and the dispatch alike.
  const outDir = join(h.scratch, "out-windows-shim-devin");
  const argsFile = join(h.scratch, "args-windows-shim-devin");
  const captureFile = join(h.scratch, "capture-windows-shim-devin");
  const preflightEnvFile = join(h.scratch, "preflight-env-windows-shim-devin");
  const workDir = h.freshRepo("work-windows-shim-devin");
  const run = spawnSync(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "devin-success",
      SMOKE_ARGS_FILE: argsFile,
      SMOKE_CAPTURE_FILE: captureFile,
      SMOKE_DEVIN_PREFLIGHT_ENV_FILE: preflightEnvFile,
      WINDSURF_API_KEY: "bogus-windsurf-key",
      SMOKE_SECRET_TOKEN: "must-survive",
    },
    encoding: "utf8",
  });
  const captured = existsSync(argsFile) ? JSON.parse(readFileSync(argsFile, "utf8")) : { brief: "" };
  h.check("devin windows: the native fake receives the brief through --prompt-file",
    run.status === 0 && captured.brief.includes("smoke brief"));
  const capture = existsSync(captureFile) ? JSON.parse(readFileSync(captureFile, "utf8")) : {};
  h.check("devin windows: inherited WINDSURF_API_KEY removed at dispatch",
    capture.windsurfApiKey === null && capture.smokeSecretToken === "must-survive");
  const preflight = existsSync(preflightEnvFile) ? JSON.parse(readFileSync(preflightEnvFile, "utf8")) : {};
  h.check("devin windows: preflight WINDSURF_API_KEY removed",
    preflight.windsurfApiKey === null && preflight.smokeSecretToken === "must-survive");
  return;
}
// Windsurf terminals inject WINDSURF_API_KEY; the relay strips it from the environment it
// hands devin, at the version preflight and the dispatch alike (behavior carried from #124).
{
  const workDir = h.freshRepo("work-env-strip-devin");
  const outDir = join(h.scratch, "out-env-strip-devin");
  const argsFile = join(h.scratch, "args-env-strip-devin");
  const captureFile = join(h.scratch, "capture-env-strip-devin");
  const preflightEnvFile = join(h.scratch, "preflight-env-strip-devin");
  const run = spawnSync(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "devin-success",
      SMOKE_ARGS_FILE: argsFile,
      SMOKE_CAPTURE_FILE: captureFile,
      SMOKE_DEVIN_PREFLIGHT_ENV_FILE: preflightEnvFile,
      WINDSURF_API_KEY: "bogus-windsurf-key",
      SMOKE_SECRET_TOKEN: "must-survive",
    },
    encoding: "utf8",
  });
  h.check("devin env strip: relay exits zero with the key set", run.status === 0);
  const capture = existsSync(captureFile) ? JSON.parse(readFileSync(captureFile, "utf8")) : {};
  h.check("devin env strip: inherited WINDSURF_API_KEY removed at dispatch",
    capture.windsurfApiKey === null && capture.smokeSecretToken === "must-survive");
  const preflight = existsSync(preflightEnvFile) ? JSON.parse(readFileSync(preflightEnvFile, "utf8")) : {};
  h.check("devin env strip: preflight WINDSURF_API_KEY removed",
    preflight.windsurfApiKey === null && preflight.smokeSecretToken === "must-survive");
}
// A reused --out-dir may only continue from a prior relay result; stale terminal
// artifacts disappear before the current run writes its own.
{
  const workDir = h.freshRepo("work-reused-out-dir-devin");
  const outDir = join(h.scratch, "out-reused-devin");
  const resultPath = join(outDir, "result.json");
  const finalPath = join(outDir, "final.txt");
  mkdirSync(outDir);
  writeFileSync(resultPath, "{\"schema\":\"delegate-relay.result.v1\"}\n");
  writeFileSync(finalPath, "stale report\n");
  const child = spawn(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir, "--timeout", "5s",
  ], { env: { ...h.baseEnv, SMOKE_MODE: "devin-version-hang" }, stdio: "ignore" });
  h.check("devin reused out-dir: stale terminal artifacts disappear before completion",
    await h.until(() => !existsSync(resultPath) && !existsSync(finalPath), 4_000));
  const exitCode = await new Promise((resolve) => child.on("close", resolve));
  h.check("devin reused out-dir: current run publishes its own terminal result",
    exitCode === 124 && h.result(outDir).status === "timeout");
}
{
  const workDir = h.freshRepo("work-untrusted-out-dir-devin");
  const outDir = join(h.scratch, "out-untrusted-out-dir-devin");
  mkdirSync(outDir);
  const finalPath = join(outDir, "final.txt");
  writeFileSync(finalPath, "user report\n");
  const rejected = spawnSync(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
  ], { env: h.baseEnv, encoding: "utf8" });
  h.check("devin untrusted out-dir: existing artifacts are rejected untouched",
    rejected.status === 2 && readFileSync(finalPath, "utf8") === "user report\n");
}
{
  const workDir = h.freshRepo("work-result-symlink-devin");
  const outDir = join(h.scratch, "out-result-symlink-devin");
  const victimPath = join(h.scratch, "result-symlink-victim-devin");
  mkdirSync(outDir);
  writeFileSync(victimPath, "protected\n");
  const resultPath = join(outDir, "result.json");
  symlinkSync(victimPath, resultPath);
  const rejected = spawnSync(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
  ], { env: h.baseEnv, encoding: "utf8" });
  h.check("devin result symlink: rejects without replacing the link or target",
    rejected.status === 2 && lstatSync(resultPath).isSymbolicLink() && readFileSync(victimPath, "utf8") === "protected\n");
}
// The installer's ~/.local/bin is only on a login shell's PATH, so an explicit path must
// reach both the preflight and the dispatch — from the flag and from DEVIN_CLI.
{
  const missingPath = join(h.scratch, "missing-devin-override");
  const devinShim = join(h.scratch, "shim", "devin");
  // The shim itself needs node, dirname, and sh, but nothing that would resolve `devin`.
  const pathless = { PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(":") };
  const viaFlag = dispatch(h, "devin-path-flag", ["--devin-path", devinShim], pathless);
  h.check("devin --devin-path: preflight and dispatch use the named executable without PATH",
    viaFlag.run.status === 0 && viaFlag.captured.brief.includes("smoke brief"));
  const viaEnv = dispatch(h, "devin-cli-env", [], { ...pathless, DEVIN_CLI: `./${relative(process.cwd(), devinShim)}` });
  h.check("devin relative DEVIN_CLI: preflight and dispatch use the same executable",
    viaEnv.run.status === 0 && viaEnv.captured.brief.includes("smoke brief"));
  const flagWins = dispatch(h, "devin-path-wins", ["--devin-path", devinShim], { DEVIN_CLI: missingPath });
  h.check("devin --devin-path: the flag wins over DEVIN_CLI", flagWins.run.status === 0);
}
// A trusted project fleet lane drives the relay's dials: readOnly maps to
// --permission-mode normal and arms the tripwire.
{
  const workDir = h.freshRepo("work-lane-devin");
  const outDir = join(h.scratch, "out-lane-devin");
  const argsFile = join(h.scratch, "args-lane-devin");
  const fleetFile = join(h.scratch, "fleet-devin.json");
  writeFileSync(fleetFile, JSON.stringify({
    version: "delegate-fleet.v1",
    lanes: { "devin-review": { implementer: "devin", readOnly: true } },
  }));
  const setupDir = join(h.testDir, "..", "skills", "delegate-setup", "scripts");
  const written = spawnSync(process.execPath, [
    join(setupDir, "config.mjs"), "write", "--scope", "project", "--cwd", workDir, fleetFile,
  ], { env: h.baseEnv, encoding: "utf8" });
  h.check("devin lane: project fleet config is written and trusted", written.status === 0);
  const run = spawnSync(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
    "--lane", "devin-review",
  ], { env: { ...h.baseEnv, SMOKE_MODE: "devin-success", SMOKE_ARGS_FILE: argsFile }, encoding: "utf8" });
  const captured = existsSync(argsFile) ? JSON.parse(readFileSync(argsFile, "utf8")) : { args: [] };
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check("devin lane: a readOnly lane drives --permission-mode normal and the tripwire",
    run.status === 0 &&
    h.pair(captured.args, "--permission-mode", "normal") &&
    value.readOnly === true &&
    value.readOnlyViolation === false &&
    value.lane === "devin-review");
}
for (const scenario of [
  {
    name: "default",
    relayArgs: [],
    forwarded: (out) => [...CONSTANT, "--permission-mode", "smart", "--export", join(out, "session.atif.json"), "--prompt-file", join(out, "brief.txt")],
    readOnly: false,
    permissionMode: "smart",
    sandbox: false,
  },
  {
    name: "read-only",
    relayArgs: ["--read-only"],
    forwarded: (out) => [...CONSTANT, "--permission-mode", "normal", "--export", join(out, "session.atif.json"), "--prompt-file", join(out, "brief.txt")],
    readOnly: true,
    permissionMode: "normal",
    sandbox: false,
  },
  {
    name: "dangerous",
    relayArgs: ["--permission-mode", "dangerous"],
    forwarded: (out) => [...CONSTANT, "--permission-mode", "dangerous", "--export", join(out, "session.atif.json"), "--prompt-file", join(out, "brief.txt")],
    readOnly: false,
    permissionMode: "dangerous",
    sandbox: false,
  },
  {
    name: "sandbox",
    relayArgs: ["--sandbox"],
    forwarded: (out) => [...CONSTANT, "--sandbox", "--export", join(out, "session.atif.json"), "--prompt-file", join(out, "brief.txt")],
    readOnly: false,
    permissionMode: "autonomous",
    sandbox: true,
  },
  {
    name: "session",
    relayArgs: ["--session", "devin-prior-1"],
    forwarded: (out) => [...CONSTANT, "--permission-mode", "smart", "--resume", "devin-prior-1", "--export", join(out, "session.atif.json"), "--prompt-file", join(out, "brief.txt")],
    readOnly: false,
    permissionMode: "smart",
    sandbox: false,
  },
  {
    name: "resume-last",
    relayArgs: ["--resume-last"],
    forwarded: (out) => [...CONSTANT, "--permission-mode", "smart", "--continue", "--export", join(out, "session.atif.json"), "--prompt-file", join(out, "brief.txt")],
    readOnly: false,
    permissionMode: "smart",
    sandbox: false,
  },
  {
    name: "model",
    relayArgs: ["--model", "claude-opus-4.6"],
    forwarded: (out) => [...CONSTANT, "--permission-mode", "smart", "--model", "claude-opus-4.6", "--export", join(out, "session.atif.json"), "--prompt-file", join(out, "brief.txt")],
    readOnly: false,
    permissionMode: "smart",
    sandbox: false,
  },
]) {
  const { run, outDir, workDir, captured } = dispatch(h, scenario.name, scenario.relayArgs);
  h.check(`devin ${scenario.name}: relay exits zero`, run.status === 0);
  h.check(`devin ${scenario.name}: documented argv is exact`,
    JSON.stringify(captured.args) === JSON.stringify(scenario.forwarded(outDir)));
  h.check(`devin ${scenario.name}: the brief arrives on --prompt-file, never in argv, and the workspace is the cwd`,
    captured.brief.includes("smoke brief") &&
    !captured.args.some((arg) => arg.includes("smoke brief")) &&
    captured.cwd === realpathSync(workDir));
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check(`devin ${scenario.name}: plain-stdout report and session id are parsed`,
    value.status === "completed" &&
    value.finalMessage === "fake devin completed" &&
    value.sessionId === "devin-fake-session" &&
    value.readOnly === scenario.readOnly &&
    value.permissionMode === scenario.permissionMode &&
    value.sandbox === scenario.sandbox);
  h.check(`devin ${scenario.name}: final.txt holds the report`,
    value.finalPath === join(outDir, "final.txt") &&
    readFileSync(join(outDir, "final.txt"), "utf8").trim() === "fake devin completed");
}
{
  const { outDir } = dispatch(h, "read-only-prompt", ["--read-only"]);
  h.check("devin read-only: the brief appends the read-only instruction",
    /read-only/i.test(readFileSync(join(outDir, "brief.txt"), "utf8")));
}
{
  const { outDir } = dispatch(h, "read-only-clean", ["--read-only"]);
  h.check("devin read-only clean: no violation on an untouched tree",
    h.result(outDir).readOnlyViolation === false);
}
{
  const { outDir } = dispatch(h, "read-only-write", ["--read-only"], { SMOKE_WRITE_FILE: "sneaked.txt" });
  h.check("devin read-only write: a tree change is reported as a violation",
    h.result(outDir).readOnlyViolation === true);
}
{
  const { outDir } = dispatch(h, "write-capable", []);
  h.check("devin write-capable: the read-only question does not apply",
    h.result(outDir).readOnlyViolation === null);
}
// A non-zero exit is a failure with the stderr tail surfaced; auth and quota get named hints.
{
  const { run, outDir } = dispatch(h, "auth-fail", [], { SMOKE_MODE: "devin-auth-fail" });
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check("devin auth fail: relay preserves the non-zero exit and reports failed",
    run.status === 1 && value.status === "failed" && Array.isArray(value.stderrTail));
  h.check("devin auth fail: the summary names `devin auth login`", /devin auth login/.test(run.stdout));
}
{
  const { run, outDir } = dispatch(h, "quota", [], { SMOKE_MODE: "devin-quota" });
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check("devin quota: relay preserves the non-zero exit and reports failed",
    run.status === 1 && value.status === "failed");
  h.check("devin quota: the summary names the quota cause", /quota|rate-limit/i.test(run.stdout));
}
// Default artifacts are private on POSIX.
{
  const workDir = h.freshRepo("work-private-artifacts-devin");
  const run = spawnSync(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir,
  ], { env: { ...h.baseEnv, SMOKE_MODE: "devin-success" }, encoding: "utf8" });
  const resultPath = /^result: (.+)$/m.exec(run.stdout)?.[1];
  const runResult = resultPath && existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, "utf8")) : null;
  const outDir = resultPath ? dirname(resultPath) : null;
  // The ATIF export is written by devin (or the fake) itself, so its mode is not the relay's
  // to claim; the relay-created artifacts are brief.txt, final.txt, and result.json.
  const artifactPaths = runResult
    ? [runResult.briefPath, runResult.finalPath, resultPath]
    : [];
  h.check("devin default artifacts: directory and files are private",
    run.status === 0 &&
    outDir !== null &&
    (statSync(outDir).mode & 0o777) === 0o700 &&
    artifactPaths.every((path) => path && (statSync(path).mode & 0o777) === 0o600));
  if (outDir) rmSync(outDir, { recursive: true, force: true });
}
// Usage errors: exit 2, a named cause, and no result.json — nothing was dispatched.
for (const [name, args, pattern] of [
  ["invalid permission-mode", ["--permission-mode", "everything"], /invalid --permission-mode/],
  ["read-only with sandbox", ["--read-only", "--sandbox"], /cannot be combined with --sandbox/],
  ["read-only with dangerous", ["--read-only", "--permission-mode", "dangerous"], /cannot be combined/],
  ["invalid model", ["--model", "a b;c"], /--model contains unsupported characters/],
  ["invalid session", ["--session", "-x"], /--session must be a session id/],
  ["session with resume-last", ["--session", "devin-prior-1", "--resume-last"], /mutually exclusive/],
  ["keep-env without clean-env", ["--keep-env", "PATH"], /--keep-env requires --clean-env/],
]) {
  const workDir = h.freshRepo(`work-${name.replace(/\s+/g, "-")}-devin`);
  const outDir = join(h.scratch, `out-${name.replace(/\s+/g, "-")}-devin`);
  const bad = spawnSync(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir, ...args,
  ], { env: h.baseEnv, encoding: "utf8" });
  h.check(`devin ${name}: exits 2 before dispatch`,
    bad.status === 2 && pattern.test(bad.stderr) && !existsSync(join(outDir, "result.json")));
}
// Preflight is bounded and explicit: a hung or failing `devin --version` never dispatches.
for (const [mode, expectedStatus, expectedExit, timeout] of [
  ["devin-version-hang", "timeout", 124, "1s"],
  ["devin-version-fail", "failed", 7, "30s"],
]) {
  const workDir = h.freshRepo(`work-${mode}`);
  const outDir = join(h.scratch, `out-${mode}`);
  const preflight = spawnSync(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir, "--timeout", timeout,
  ], { env: { ...h.baseEnv, SMOKE_MODE: mode }, encoding: "utf8", timeout: 15_000 });
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check(`devin preflight: ${mode} is explicit and prevents dispatch`,
    preflight.status === expectedExit &&
    value.status === expectedStatus &&
    value.error?.includes("version preflight") &&
    value.error?.includes("was not dispatched"));
}
{
  const workDir = h.freshRepo("work-unavailable-devin");
  const outDir = join(h.scratch, "out-unavailable-devin");
  const missing = spawnSync(process.execPath, [
    h.relayPath("devin"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
    "--devin-path", join(h.scratch, "missing-devin"),
  ], { env: h.baseEnv, encoding: "utf8" });
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check("devin unavailable: structured result names the missing CLI",
    missing.status === 127 && value.status === "devin_unavailable" && /--devin-path/.test(missing.stderr));
}
// The abort grace window must capture what devin flushes while shutting down: the final
// report on stdout and the ATIF export (shutdown handling carried forward from #124).
{
  const workDir = h.freshRepo("work-abort-flush-devin");
  const outDir = join(h.scratch, "out-abort-flush-devin");
  const pidFile = join(h.scratch, "pid-abort-flush-devin");
  const child = h.runRelay("devin", workDir, outDir, [], {
    SMOKE_MODE: "devin-abort-flush",
    SMOKE_PID_FILE: pidFile,
  });
  h.check("devin abort flush: the fake implementer came up",
    await h.until(() => existsSync(pidFile), 10_000));
  child.kill("SIGTERM");
  const exited = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 15_000);
    child.on("close", () => { clearTimeout(timer); resolve(true); });
  });
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check("devin abort flush: relay exits after the grace window", exited);
  h.check("devin abort flush: status is aborted", value.status === "aborted");
  h.check("devin abort flush: the shutdown-flushed report and session id reach the result",
    value.finalMessage === "flushed during shutdown" && value.sessionId === "devin-shutdown-session");
}
// A late-only report must never truncate a final.txt the relay does not own. Creation is
// deferred to the grace window and stays exclusive, so an endpoint occupied while the
// child runs survives byte-for-byte and the collision is surfaced (review follow-up).
{
  const workDir = h.freshRepo("work-abort-collision-devin");
  const outDir = join(h.scratch, "out-abort-collision-devin");
  const pidFile = join(h.scratch, "pid-abort-collision-devin");
  const child = h.runRelay("devin", workDir, outDir, [], {
    SMOKE_MODE: "devin-abort-flush",
    SMOKE_PID_FILE: pidFile,
  });
  h.check("devin abort collision: the fake implementer came up",
    await h.until(() => existsSync(pidFile), 10_000));
  // prepareRunDir has completed and the child runs with an empty report: occupy final.txt now.
  const finalPath = join(outDir, "final.txt");
  const foreign = "foreign content that must survive\n";
  writeFileSync(finalPath, foreign);
  child.kill("SIGTERM");
  h.check("devin abort collision: the initial aborted result is published during the grace window",
    await h.until(() => existsSync(join(outDir, "result.json")), 1_500));
  const initial = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check("devin abort collision: the initial result is aborted without a final report",
    initial.status === "aborted" && initial.finalPath === null && initial.finalMessage === "");
  const exited = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 15_000);
    child.on("close", () => { clearTimeout(timer); resolve(true); });
  });
  h.check("devin abort collision: relay exits after the grace window", exited);
  h.check("devin abort collision: the foreign final.txt is preserved byte-for-byte",
    readFileSync(finalPath, "utf8") === foreign);
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check("devin abort collision: the late report and session id still reach result.json",
    value.status === "aborted" && value.finalMessage === "flushed during shutdown" &&
      value.sessionId === "devin-shutdown-session");
  h.check("devin abort collision: finalPath is null and the collision is surfaced",
    value.finalPath === null && /could not safely create final\.txt: EEXIST/.test(value.error ?? ""));
}
}