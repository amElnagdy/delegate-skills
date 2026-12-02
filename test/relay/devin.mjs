import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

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
if (h.WIN) {
  // devin is a native .exe on Windows (no .cmd shim), so the smoke compiles a
  // real fake devin.exe; assert the launch resolves it and the brief arrives on
  // --prompt-file. Detailed argv checks stay POSIX-only, same as mcode.
  const { run, captured } = dispatch(h, "windows-shim", []);
  h.check("devin windows: the native fake receives the brief through --prompt-file",
    run.status === 0 && captured.brief.includes("smoke brief"));
  return;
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
}