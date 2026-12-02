import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Must match RESUME_DIRECTIVE in skills/copilot-delegate/scripts/relay.mjs
const RESUME_DIRECTIVE =
  "Execute the instructions in the referenced file, then report what you did. Do not just summarize the file: ";

export async function runCopilot(h) {
if (h.WIN) {
  const outDir = join(h.scratch, "copilot-100%-complete");
  const run = spawnSync(process.execPath, [h.relayPath("copilot"), "--brief", h.briefPath, "--out-dir", outDir], {
    env: h.baseEnv, encoding: "utf8",
  });
  h.check("copilot refuses a Windows output path subject to shell expansion before creating artifacts",
    run.status === 2 && run.stderr.includes("--out-dir") && !existsSync(outDir));
}
for (const scenario of [
  {
    name: "default",
    relayArgs: [],
    forwarded: ["--output-format", "json", "--no-color", "--stream", "off"],
    readOnly: false,
    allowAllTools: false,
    resumed: false,
  },
  {
    name: "read only",
    relayArgs: ["--read-only"],
    forwarded: ["--output-format", "json", "--no-color", "--stream", "off", "--mode", "plan"],
    readOnly: true,
    allowAllTools: false,
    resumed: false,
  },
  {
    name: "allow all tools",
    relayArgs: ["--allow-all-tools"],
    forwarded: ["--output-format", "json", "--no-color", "--stream", "off", "--allow-all-tools"],
    readOnly: false,
    allowAllTools: true,
    resumed: false,
  },
  {
    name: "session resume",
    relayArgs: ["--session", "copilot-session-1"],
    forwarded: ["--output-format", "json", "--no-color", "--stream", "off", "--resume=copilot-session-1"],
    readOnly: false,
    allowAllTools: false,
    resumed: true,
  },
  {
    name: "resume last",
    relayArgs: ["--resume-last"],
    forwarded: ["--output-format", "json", "--no-color", "--stream", "off", "--continue"],
    readOnly: false,
    allowAllTools: false,
    resumed: true,
  },
  {
    name: "model and effort",
    relayArgs: ["--model", "fake-model", "--effort", "high"],
    forwarded: ["--output-format", "json", "--no-color", "--stream", "off", "--model", "fake-model", "--effort", "high"],
    readOnly: false,
    allowAllTools: false,
    resumed: false,
  },
]) {
  const outDir = join(h.scratch, `out-${scenario.name}-copilot`);
  const workDir = h.freshRepo(`work-${scenario.name}-copilot`);
  const argsFile = join(h.scratch, `args-${scenario.name}-copilot`);
  const run = spawnSync(process.execPath, [
    h.relayPath("copilot"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", outDir,
    ...scenario.relayArgs,
  ], {
    env: { ...h.baseEnv, SMOKE_MODE: "copilot-success", SMOKE_ARGS_FILE: argsFile },
    encoding: "utf8",
  });
  const args = existsSync(argsFile)
    ? JSON.parse(readFileSync(argsFile, "utf8"))
    : [];
  h.check(`copilot ${scenario.name}: relay exits zero`, run.status === 0);
  const expectedArgv = [
    ...scenario.forwarded,
    "--add-dir", outDir,
    "-p", scenario.resumed
      ? `${RESUME_DIRECTIVE}@${join(outDir, "brief.txt")}`
      : `@${join(outDir, "brief.txt")}`,
  ];
  h.check(`copilot ${scenario.name}: documented argv is exact`,
    JSON.stringify(args) === JSON.stringify(expectedArgv));
  h.check(`copilot ${scenario.name}: result and assistant output are captured`,
    existsSync(join(outDir, "result.json")) &&
    h.result(outDir).status === "completed" &&
    h.result(outDir).finalMessage === "fake copilot completed" &&
    h.result(outDir).resumed === scenario.resumed &&
    h.result(outDir).readOnly === scenario.readOnly &&
    h.result(outDir).allowAllTools === scenario.allowAllTools &&
    h.result(outDir).sessionId === "copilot-session-1");
}
// Denial detection: copilot exits 0 but tools denied → relay reports failed
{
  const outDir = join(h.scratch, "out-denied-copilot");
  const workDir = h.freshRepo("work-denied-copilot");
  const argsFile = join(h.scratch, "args-denied-copilot");
  const run = spawnSync(process.execPath, [
    h.relayPath("copilot"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", outDir,
  ], {
    env: { ...h.baseEnv, SMOKE_MODE: "copilot-denied", SMOKE_ARGS_FILE: argsFile },
    encoding: "utf8",
  });
  h.check("copilot denied: relay exits non-zero despite copilot exit 0",
    run.status !== 0);
  h.check("copilot denied: result reports failed with denial error",
    existsSync(join(outDir, "result.json")) &&
    h.result(outDir).status === "failed" &&
    h.result(outDir).error?.includes("auto-denied") &&
    h.result(outDir).error?.includes("--allow-all-tools"));
}
// A denial despite --allow-all-tools can have several causes. The error must not
// tell the caller to pass the flag they already passed.
{
  const outDir = join(h.scratch, "out-denied-allow-all-copilot");
  const workDir = h.freshRepo("work-denied-allow-all-copilot");
  const argsFile = join(h.scratch, "args-denied-allow-all-copilot");
  const run = spawnSync(process.execPath, [
    h.relayPath("copilot"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", outDir,
    "--allow-all-tools",
  ], {
    env: { ...h.baseEnv, SMOKE_MODE: "copilot-denied", SMOKE_ARGS_FILE: argsFile },
    encoding: "utf8",
  });
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check("copilot denied with --allow-all-tools: failed with a permission-policy hint, no flag hint",
    run.status !== 0 &&
    value.status === "failed" &&
    value.error?.includes("despite --allow-all-tools") &&
    value.error?.includes("managed policy") &&
    !value.error?.includes("Pass --allow-all-tools"));
}
// --read-only and --allow-all-tools conflict → exit 2
{
  const workDir = h.freshRepo("work-conflict-copilot");
  const outDir = join(h.scratch, "out-conflict-copilot");
  const conflict = spawnSync(process.execPath, [
    h.relayPath("copilot"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", outDir,
    "--read-only",
    "--allow-all-tools",
  ], { env: h.baseEnv, encoding: "utf8" });
  h.check("copilot conflict: --read-only + --allow-all-tools exits 2",
    conflict.status === 2);
}
// Unknown --effort is a usage error: exit 2, no result.json, no dispatch.
{
  const workDir = h.freshRepo("work-bad-effort-copilot");
  const outDir = join(h.scratch, "out-bad-effort-copilot");
  const bad = spawnSync(process.execPath, [
    h.relayPath("copilot"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", outDir,
    "--effort", "foo",
  ], { env: h.baseEnv, encoding: "utf8" });
  h.check("copilot invalid effort: exits 2 before dispatch",
    bad.status === 2 &&
    /invalid --effort "foo"/.test(bad.stderr) &&
    !existsSync(join(outDir, "result.json")));
}
// A readOnly lane must not block an explicit --allow-all-tools (flags win).
{
  const setupDir = join(h.testDir, "..", "skills", "delegate-setup", "scripts");
  const cfgHome = join(h.scratch, "home-lane-copilot");
  const cfgRepo = h.freshRepo("work-lane-copilot");
  mkdirSync(cfgHome, { recursive: true });
  const laneFile = join(cfgRepo, "copilot-readonly.json");
  writeFileSync(laneFile, `${JSON.stringify({
    version: "delegate-fleet.v1",
    lanes: { review: { implementer: "copilot", readOnly: true } },
  })}\n`);
  const fleetEnv = { ...h.baseEnv, HOME: cfgHome, USERPROFILE: cfgHome };
  delete fleetEnv.XDG_CONFIG_HOME;
  const writeCfg = spawnSync(process.execPath, [join(setupDir, "config.mjs"), "write", "--scope", "global", laneFile], {
    encoding: "utf8",
    env: fleetEnv,
  });
  h.check("copilot lane: global readOnly lane is written", writeCfg.status === 0);
  // Control: the lane's readOnly dial applies on its own.
  const controlOut = join(h.scratch, "out-lane-control-copilot");
  const controlArgsFile = join(h.scratch, "args-lane-control-copilot");
  const control = spawnSync(process.execPath, [
    h.relayPath("copilot"),
    "--brief", h.briefPath,
    "--cd", cfgRepo,
    "--out-dir", controlOut,
    "--lane", "review",
  ], {
    env: { ...fleetEnv, SMOKE_MODE: "copilot-success", SMOKE_ARGS_FILE: controlArgsFile },
    encoding: "utf8",
  });
  const controlArgs = existsSync(controlArgsFile)
    ? JSON.parse(readFileSync(controlArgsFile, "utf8"))
    : [];
  h.check("copilot lane: readOnly dial applies without an override flag",
    control.status === 0 &&
    controlArgs.includes("--mode") &&
    controlArgs.includes("plan") &&
    h.result(controlOut).readOnly === true &&
    h.result(controlOut).allowAllTools === false);
  const outDir = join(h.scratch, "out-lane-copilot");
  const argsFile = join(h.scratch, "args-lane-copilot");
  const run = spawnSync(process.execPath, [
    h.relayPath("copilot"),
    "--brief", h.briefPath,
    "--cd", cfgRepo,
    "--out-dir", outDir,
    "--lane", "review",
    "--allow-all-tools",
  ], {
    env: { ...fleetEnv, SMOKE_MODE: "copilot-success", SMOKE_ARGS_FILE: argsFile },
    encoding: "utf8",
  });
  const args = existsSync(argsFile)
    ? JSON.parse(readFileSync(argsFile, "utf8"))
    : [];
  h.check("copilot lane: explicit --allow-all-tools wins over a readOnly lane",
    run.status === 0 &&
    args.includes("--allow-all-tools") &&
    !args.some((a) => a === "--mode" || a === "plan") &&
    h.result(outDir).allowAllTools === true &&
    h.result(outDir).readOnly === false);
}
for (const [mode, expectedStatus, expectedExit] of [
  ["copilot-version-hang", "timeout", 124],
  ["copilot-version-fail", "failed", 7],
]) {
  const workDir = h.freshRepo(`work-${mode}`);
  const outDir = join(h.scratch, `out-${mode}`);
  const preflight = spawnSync(process.execPath, [
    h.relayPath("copilot"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", outDir,
    "--timeout", "1s",
  ], { env: { ...h.baseEnv, SMOKE_MODE: mode }, encoding: "utf8", timeout: 5000 });
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check(`copilot preflight: ${mode} is explicit and prevents dispatch`,
    preflight.status === expectedExit &&
    value.status === expectedStatus &&
    value.error?.includes("version preflight") &&
    value.error?.includes("was not dispatched"));
}
{
  const workDir = h.freshRepo("work-unavailable-copilot");
  const outDir = join(h.scratch, "out-unavailable-copilot");
  mkdirSync(outDir);
  writeFileSync(join(outDir, "result.json"), "{\"status\":\"stale\"}\n");
  writeFileSync(join(outDir, "final.txt"), "stale final\n");
  const missing = spawnSync(process.execPath, [
    h.relayPath("copilot"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", outDir,
  ], { env: { ...process.env, PATH: "" }, encoding: "utf8" });
  h.check("copilot unavailable: structured result replaces stale artifacts",
    missing.status === 127 &&
    h.result(outDir).status === "copilot_unavailable" &&
    !existsSync(join(outDir, "final.txt")));
}
if (!h.WIN) {
  const workDir = h.freshRepo("work-abort-preflight-copilot");
  const outDir = join(h.scratch, "out-abort-preflight-copilot");
  const preflight = h.runRelay("copilot", workDir, outDir, ["--timeout", "1s"], {
    SMOKE_MODE: "copilot-version-hang",
  });
  // Attach the close promise immediately so an early exit cannot miss it.
  const exited = new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 10000);
    preflight.on("close", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  h.check("copilot preflight abort: run artifacts are prepared",
    await h.until(() => existsSync(join(outDir, "events.jsonl")), 2000));
  preflight.kill("SIGTERM");
  const didExit = await exited;
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check("copilot preflight abort: result is aborted and dispatch never starts",
    didExit &&
    value.status === "aborted" &&
    value.signal === "SIGTERM" &&
    value.error?.includes("version preflight") &&
    value.error?.includes("was not dispatched"));
}
}
