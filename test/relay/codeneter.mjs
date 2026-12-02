import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const setupDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills", "delegate-setup", "scripts");

// Every dispatch carries these, in this order: stream-json is what makes the run
// machine-readable, and --workspace makes a resumed session refuse another folder.
const constant = (workDir) => ["run", "--output-format", "stream-json", "--workspace", workDir];

function dispatch(h, name, relayArgs, env = {}) {
  const outDir = join(h.scratch, `out-${name}-codeneter`);
  const workDir = h.freshRepo(`work-${name}-codeneter`);
  const argsFile = join(h.scratch, `args-${name}-codeneter`);
  const run = spawnSync(process.execPath, [
    h.relayPath("codeneter"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", outDir,
    ...relayArgs,
  ], {
    env: { ...h.baseEnv, SMOKE_MODE: "codeneter-success", SMOKE_ARGS_FILE: argsFile, ...env },
    encoding: "utf8",
  });
  const captured = existsSync(argsFile) ? JSON.parse(readFileSync(argsFile, "utf8")) : { args: [], brief: "" };
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  return { run, outDir, workDir, captured, value };
}

// A HOME whose ~/.codeneter/config.json says what the scenario needs.
function homeWith(h, name, contents) {
  const home = join(h.scratch, `home-${name}-codeneter`);
  mkdirSync(join(home, ".codeneter"), { recursive: true });
  if (contents !== null) writeFileSync(join(home, ".codeneter", "config.json"), contents);
  return home;
}

// Scenarios that hold on every platform, so they run on the Windows CI leg too:
// there the relay launches codeneter.cmd through cmd.exe, and the filesystem
// ignores case. os.homedir() reads USERPROFILE on Windows and HOME elsewhere.
async function runPortable(h) {
const homeEnv = (home) => ({ HOME: home, USERPROFILE: home });
const cleanEnv = homeEnv(homeWith(h, "portable", null));
const wholeEvents = (bytes) => bytes.toString("utf8").trimEnd().split("\n").every((line) => {
  try { JSON.parse(line); return true; } catch { return false; }
});
// events.jsonl is the CLI's stdout byte for byte. A huge final report puts both its
// assistant message and the result event over the relay's line limit; the verdict is
// still read from the `ok` that opens the result line.
for (const [shape, expected] of [
  ["ok", { exit: 0, status: "completed", error: null }],
  ["failed", { exit: 1, status: "failed", error: "codeneter reported a failure, but its result event is over the relay's 1048576-character event limit" }],
  ["unordered", { exit: 1, status: "failed", error: "cannot confirm the outcome" }],
]) {
  const copy = join(h.scratch, `stdout-oversized-${shape}-codeneter`);
  const { run, outDir, value } = dispatch(h, `oversized-${shape}`, [], {
    ...cleanEnv, SMOKE_MODE: "codeneter-oversized-result", SMOKE_RESULT_SHAPE: shape, SMOKE_STDOUT_COPY: copy,
  });
  const logged = readFileSync(join(outDir, "events.jsonl"));
  h.check(`codeneter oversized result (${shape}): events.jsonl is the CLI's stdout byte for byte`,
    logged.equals(readFileSync(copy)) && wholeEvents(logged));
  h.check(`codeneter oversized result (${shape}): reported as over the size limit, never as missing`,
    run.status === expected.exit &&
    value.status === expected.status &&
    value.exitCode === expected.exit &&
    value.resultEvent === "over_limit" &&
    value.oversizedEvents === 2 &&
    (expected.error === null ? value.error === undefined : value.error?.includes(expected.error)) &&
    !String(value.error ?? "").includes("without a result event") &&
    value.sessionId === "session-1790000000000-fake01");
  // The unread report is never replaced by an older message.
  h.check(`codeneter oversized result (${shape}): no earlier message stands in for the report`,
    value.finalMessage === "" && value.finalPath === null);
  if (shape === "ok") {
    h.check("codeneter oversized result (ok): the summary points to events.jsonl for the report",
      /reported success, but its result event is over the relay's 1048576-character limit/.test(run.stdout));
  }
}
// Only the oversized line is skipped: the result event after it still parses.
{
  const copy = join(h.scratch, "stdout-oversized-tool-codeneter");
  const { run, outDir, value } = dispatch(h, "oversized-tool", [], {
    ...cleanEnv, SMOKE_MODE: "codeneter-oversized-tool", SMOKE_STDOUT_COPY: copy,
  });
  const logged = readFileSync(join(outDir, "events.jsonl"));
  h.check("codeneter oversized tool event: events.jsonl is the CLI's stdout byte for byte",
    logged.equals(readFileSync(copy)) && wholeEvents(logged));
  h.check("codeneter oversized tool event: the result event after it still completes the run",
    run.status === 0 &&
    value.status === "completed" &&
    value.resultEvent === "parsed" &&
    value.oversizedEvents === 1 &&
    value.tools.started === 3 &&
    value.finalMessage === "fake codeneter completed");
  h.check("codeneter oversized tool event: the summary says a line was not parsed",
    /1 event line was over the relay's 1048576-character limit and not parsed/.test(run.stdout));
}
{
  const copy = join(h.scratch, "stdout-unterminated-codeneter");
  const { run, outDir, value } = dispatch(h, "unterminated", [], {
    ...cleanEnv, SMOKE_NO_TRAILING_NEWLINE: "1", SMOKE_STDOUT_COPY: copy,
  });
  h.check("codeneter unterminated last line: parsed, and logged without an added newline",
    run.status === 0 &&
    value.status === "completed" &&
    readFileSync(join(outDir, "events.jsonl")).equals(readFileSync(copy)));
}
// On a case-insensitive filesystem (Windows, macOS) Result.json IS result.json:
// publishing the result would replace it. The relay refuses any differently cased
// artifact before dispatch; a case-sensitive filesystem keeps them apart.
{
  const caseProbe = join(h.scratch, "case-probe-codeneter");
  writeFileSync(caseProbe, "lower\n");
  writeFileSync(join(h.scratch, "CASE-PROBE-CODENETER"), "upper\n");
  const caseSensitive = readFileSync(caseProbe, "utf8") === "lower\n";
  for (const artifact of ["Result.json", "FINAL.txt", "Brief.txt", "Events.JSONL"]) {
    const slug = `case-${artifact.toLowerCase().replace(".", "-")}`;
    const workDir = h.freshRepo(`work-${slug}-codeneter`);
    const outDir = join(h.scratch, `out-${slug}-codeneter`);
    const argsFile = join(h.scratch, `args-${slug}-codeneter`);
    mkdirSync(outDir, { recursive: true });
    const userFile = join(outDir, artifact);
    writeFileSync(userFile, "the user's own file\n");
    const run = spawnSync(process.execPath, [
      h.relayPath("codeneter"),
      "--brief", h.briefPath,
      "--cd", workDir,
      "--out-dir", outDir,
    ], {
      env: { ...h.baseEnv, ...cleanEnv, SMOKE_MODE: "codeneter-success", SMOKE_ARGS_FILE: argsFile },
      encoding: "utf8",
    });
    const kept = readFileSync(userFile, "utf8") === "the user's own file\n";
    if (caseSensitive) {
      h.check(`codeneter ${artifact}: a distinct file on a case-sensitive filesystem is left alone`,
        run.status === 0 && kept && h.result(outDir).status === "completed");
    } else {
      h.check(`codeneter ${artifact}: a case-aliased artifact is refused before dispatch and left untouched`,
        run.status === 2 &&
        run.stderr.includes(`case-aliased ${artifact.toLowerCase()} artifact`) &&
        !existsSync(argsFile) &&
        kept);
    }
  }
}
// A lane's effort needs a model. Setup refuses an effort-only lane when it is written;
// one edited in by hand is refused the same way when the relay resolves it.
{
  const fleetHome = homeWith(h, "lane", null);
  const configDir = join(fleetHome, ".config", "delegate-skills");
  mkdirSync(configDir, { recursive: true });
  // Pin XDG to the same place, so a host XDG_CONFIG_HOME cannot point elsewhere.
  const fleetEnv = { ...homeEnv(fleetHome), XDG_CONFIG_HOME: join(fleetHome, ".config") };
  const lanes = {
    "effort-only": { implementer: "codeneter", effort: "high" },
  };
  writeFileSync(join(configDir, "config.json"), `${JSON.stringify({ version: "delegate-fleet.v1", lanes })}\n`);
  const outDir = join(h.scratch, "out-lane-effort-only-codeneter");
  const argsFile = join(h.scratch, "args-lane-effort-only-codeneter");
  const run = spawnSync(process.execPath, [
    h.relayPath("codeneter"),
    "--brief", h.briefPath,
    "--cd", h.freshRepo("work-lane-effort-only-codeneter"),
    "--out-dir", outDir,
    "--lane", "effort-only",
  ], { env: { ...h.baseEnv, ...fleetEnv, SMOKE_MODE: "codeneter-success", SMOKE_ARGS_FILE: argsFile }, encoding: "utf8" });
  h.check("codeneter lane: an effort-only lane is refused with setup's reason, before dispatch",
    run.status === 2 &&
    /codeneter effort requires model/.test(run.stderr) &&
    !existsSync(argsFile) &&
    !existsSync(join(outDir, "result.json")));

  // A fresh home: setup will not write over the invalid config above.
  const tunedHome = homeWith(h, "lane-tuned", null);
  const tunedEnv = { ...homeEnv(tunedHome), XDG_CONFIG_HOME: join(tunedHome, ".config") };
  const laneFile = join(h.scratch, "lanes-codeneter.json");
  writeFileSync(laneFile, `${JSON.stringify({
    version: "delegate-fleet.v1",
    lanes: { tuned: { implementer: "codeneter", model: "anthropic/fake-model", effort: "high" } },
  })}\n`);
  const written = spawnSync(process.execPath, [join(setupDir, "config.mjs"), "write", "--scope", "global", laneFile], {
    env: { ...h.baseEnv, ...tunedEnv },
    encoding: "utf8",
  });
  h.check("codeneter lane: setup writes a model and effort lane", written.status === 0);
  const { run: tuned, captured, value } = dispatch(h, "lane-tuned", ["--lane", "tuned"], tunedEnv);
  // On Windows the workspace reaches cmd.exe quoted, so only the model words are compared.
  h.check("codeneter lane: model and effort from the lane reach the CLI as <id>?effort=<level>",
    tuned.status === 0 &&
    JSON.stringify(captured.args.slice(-2)) === JSON.stringify(["--model", "anthropic/fake-model?effort=high"]) &&
    value.lane === "tuned" &&
    value.model === "anthropic/fake-model" &&
    value.effort === "high");
}
}

export async function runCodeneter(h) {
await runPortable(h);
if (h.WIN) {
  const { run, captured } = dispatch(h, "windows-codeneter-shim", []);
  const worked = run.status === 0 && captured.brief.includes("smoke brief");
  if (!worked) {
    console.error(`codeneter windows shim stdout:\n${run.stdout}`);
    console.error(`codeneter windows shim stderr:\n${run.stderr}`);
  }
  h.check("codeneter windows: codeneter.cmd receives the brief through stdin", worked);
  return;
}
// The host's own config must not decide these scenarios: pin a HOME with no config.
const cleanHome = homeWith(h, "clean", null);
for (const scenario of [
  { name: "default", relayArgs: [], extra: [] },
  { name: "auto", relayArgs: ["--auto"], extra: ["--auto"] },
  { name: "session", relayArgs: ["--session", "session-1789999999999-prior1"], extra: ["--resume", "session-1789999999999-prior1"] },
  { name: "model", relayArgs: ["--model", "anthropic/fake-model"], extra: ["--model", "anthropic/fake-model"] },
  { name: "effort", relayArgs: ["--model", "anthropic/fake-model", "--effort", "high"], extra: ["--model", "anthropic/fake-model?effort=high"] },
  { name: "mode", relayArgs: ["--mode", "plan"], extra: ["--mode", "plan"] },
]) {
  const { run, workDir, outDir, captured, value } = dispatch(h, scenario.name, scenario.relayArgs, { HOME: cleanHome });
  h.check(`codeneter ${scenario.name}: relay exits zero`, run.status === 0);
  h.check(`codeneter ${scenario.name}: documented argv is exact`,
    JSON.stringify(captured.args) === JSON.stringify([...constant(workDir), ...scenario.extra]));
  h.check(`codeneter ${scenario.name}: the brief arrives on stdin, never in argv, and the workspace is the cwd`,
    captured.brief.includes("smoke brief") &&
    !captured.args.some((arg) => arg.includes("smoke brief")) &&
    captured.cwd === realpathSync(workDir));
  h.check(`codeneter ${scenario.name}: init and result events are parsed into the result`,
    value.status === "completed" &&
    value.exitCode === 0 &&
    value.finalMessage === "fake codeneter completed" &&
    value.sessionId === "session-1790000000000-fake01" &&
    value.resolvedModel === "anthropic/fake-model" &&
    value.resolvedMode === "agent" &&
    value.auto === scenario.relayArgs.includes("--auto") &&
    value.resumed === scenario.relayArgs.includes("--session") &&
    JSON.stringify(value.tools) === JSON.stringify({ started: 2, failed: 1, refused: 1 }) &&
    value.resultEvent === "parsed" &&
    value.oversizedEvents === 0 &&
    Array.isArray(value.touchedFiles) && value.touchedFiles.length === 0);
  h.check(`codeneter ${scenario.name}: final.txt holds the report`,
    value.finalPath === join(outDir, "final.txt") &&
    readFileSync(join(outDir, "final.txt"), "utf8").trim() === "fake codeneter completed");
}
{
  const { run } = dispatch(h, "refused-note", [], { HOME: cleanHome });
  h.check("codeneter refused: the summary says approvals were refused",
    /1 action was refused because approvals are off/.test(run.stdout));
}
{
  const { value } = dispatch(h, "touched", [], { HOME: cleanHome, SMOKE_WRITE_FILE: "edited.txt" });
  h.check("codeneter touched: a file the CLI wrote is in touchedFiles",
    Array.isArray(value.touchedFiles) && value.touchedFiles.includes("?? edited.txt"));
}
// A sign-in failure is the CLI's own result event, carried through with its kind.
{
  const { run, value } = dispatch(h, "sign-in", [], { HOME: cleanHome, SMOKE_MODE: "codeneter-sign-in" });
  h.check("codeneter sign-in: relay preserves the CLI's exit 1", run.status === 1);
  h.check("codeneter sign-in: result reports failed with errorKind and a login hint",
    value.status === "failed" &&
    value.errorKind === "sign_in_required" &&
    value.error?.includes("Not authenticated") &&
    /codeneter login/.test(run.stdout));
}
// A usage limit is unfinished work, and the streamed message still reaches the report.
{
  const { run, value } = dispatch(h, "limit", [], { HOME: cleanHome, SMOKE_MODE: "codeneter-limit" });
  h.check("codeneter limit: relay exits 1", run.status === 1);
  h.check("codeneter limit: result reports failed and names the limit",
    value.status === "failed" &&
    value.limit?.title === "Usage limit reached" &&
    value.error?.includes("usage limit") &&
    value.finalMessage === "fake codeneter streamed report");
}
// Exit 0 is not proof: without a result event nothing shows the task finished.
{
  const { run, value } = dispatch(h, "no-result", [], { HOME: cleanHome, SMOKE_MODE: "codeneter-no-result" });
  h.check("codeneter no result: relay exits 1 despite the CLI's exit 0", run.status === 1);
  h.check("codeneter no result: result reports failed and says why",
    value.status === "failed" &&
    value.error?.includes("without a result event") &&
    value.resultEvent === "missing" &&
    value.sessionId === "session-1790000000000-fake01");
}
// autoApprove in the CLI's config would approve everything with no flag: refuse it
// unless the orchestrator passed --auto, and never guess at a config it cannot read.
for (const [name, contents, relayArgs, expectedExit, pattern] of [
  ["auto-approve-on", "{\"autoApprove\":true}", [], 2, /autoApprove on/],
  ["config-invalid", "not json", [], 2, /not a JSON object/],
  ["config-array", "[]", [], 2, /not a JSON object/],
  ["auto-approve-accepted", "{\"autoApprove\":true}", ["--auto"], 0, null],
  ["auto-approve-off", "{\"autoApprove\":false}", [], 0, null],
]) {
  const home = homeWith(h, name, contents);
  const { run, outDir, captured, value } = dispatch(h, name, relayArgs, { HOME: home });
  if (expectedExit === 2) {
    h.check(`codeneter ${name}: refused before dispatch`,
      run.status === 2 && pattern.test(run.stderr) && captured.args.length === 0 && !existsSync(outDir));
  } else {
    h.check(`codeneter ${name}: dispatched`, run.status === 0 && value.status === "completed");
  }
}
{
  const { value } = dispatch(h, "auto-approve-recorded", ["--auto"], { HOME: homeWith(h, "auto-approve-recorded", "{\"autoApprove\":true}") });
  h.check("codeneter autoApprove: the config value is recorded", value.configAutoApprove === true && value.auto === true);
}
// Usage errors: exit 2, a named cause, and no result.json — nothing was dispatched.
{
  const slashBrief = join(h.scratch, "slash-brief-codeneter.txt");
  writeFileSync(slashBrief, "/review everything\n");
  for (const [name, args, pattern] of [
    ["invalid mode", ["--mode", "yolo"], /invalid --mode/],
    ["effort without model", ["--effort", "high"], /--effort requires --model/],
    ["invalid model", ["--model", "a b;c"], /--model must be a Model ID/],
    ["model with effort query", ["--model", "anthropic/fake-model?effort=high"], /pass effort with --effort/],
    ["invalid session", ["--session", "-x"], /--session must be a session id/],
    ["slash brief", ["--brief", slashBrief], /starts with "\/"/],
    ["missing workspace", ["--cd", join(h.scratch, "no-such-dir-codeneter")], /is not a directory/],
  ]) {
    const slug = name.replace(/\s+/g, "-");
    const workDir = h.freshRepo(`work-${slug}-codeneter`);
    const outDir = join(h.scratch, `out-${slug}-codeneter`);
    const bad = spawnSync(process.execPath, [
      h.relayPath("codeneter"),
      "--brief", h.briefPath,
      "--cd", workDir,
      "--out-dir", outDir,
      ...args,
    ], { env: { ...h.baseEnv, HOME: cleanHome }, encoding: "utf8" });
    h.check(`codeneter ${name}: exits 2 before dispatch`,
      bad.status === 2 && pattern.test(bad.stderr) && !existsSync(join(outDir, "result.json")));
  }
}
// Session, model, and effort values reach cmd.exe on Windows (shell:true for the
// codeneter.cmd shim). Reject unsafe tokens before even the version probe.
for (const [flag, prefix, pattern, before] of [
  ["--session", "session-1", /--session must be a session id/, []],
  ["--model", "anthropic/fake-model", /--model must be a Model ID/, []],
  ["--effort", "high", /invalid --effort/, ["--model", "anthropic/fake-model"]],
]) {
  for (const [name, value] of [
    ["empty", ""],
    ["option-like", "--help"],
    ["space", `${prefix} extra`],
    ["ampersand", `${prefix}&echo smoke`],
    ["pipe", `${prefix}|echo smoke`],
    ["output redirection", `${prefix}>smoke`],
    ["input redirection", `${prefix}<smoke`],
    ["caret", `${prefix}^smoke`],
    ["double quote", `${prefix}"smoke`],
    ["single quote", `${prefix}'smoke`],
    ["percent expansion", `${prefix}%SMOKE_MODE%`],
    ["delayed expansion", `${prefix}!SMOKE_MODE!`],
    ["parentheses", `${prefix}(smoke)`],
    ["newline", `${prefix}\nsmoke`],
    ["carriage return", `${prefix}\rsmoke`],
    ["tab", `${prefix}\tsmoke`],
  ]) {
    const slug = `${flag.slice(2)}-${name.replaceAll(" ", "-")}`;
    const workDir = h.freshRepo(`work-invalid-${slug}-codeneter`);
    const outDir = join(h.scratch, `out-invalid-${slug}-codeneter`);
    const argsFile = join(h.scratch, `args-invalid-${slug}-codeneter`);
    const probeFile = join(h.scratch, `probe-invalid-${slug}-codeneter`);
    const bad = spawnSync(process.execPath, [
      h.relayPath("codeneter"),
      "--brief", h.briefPath,
      "--cd", workDir,
      "--out-dir", outDir,
      ...before,
      flag, value,
    ], {
      env: { ...h.baseEnv, HOME: cleanHome, SMOKE_MODE: "codeneter-success", SMOKE_ARGS_FILE: argsFile, SMOKE_PREFLIGHT_PID_FILE: probeFile },
      encoding: "utf8",
    });
    h.check(`codeneter ${flag} (${name}): usage error names the flag`,
      bad.status === 2 && pattern.test(bad.stderr));
    h.check(`codeneter ${flag} (${name}): no preflight, dispatch, or artifacts`,
      !existsSync(probeFile) && !existsSync(argsFile) && !existsSync(outDir));
  }
}
{
  const workDir = h.freshRepo("work-abort-preflight-codeneter");
  const outDir = join(h.scratch, "out-abort-preflight-codeneter");
  const preflight = h.runRelay("codeneter", workDir, outDir, [], {
    HOME: cleanHome,
    SMOKE_MODE: "codeneter-version-hang",
  });
  h.check("codeneter preflight abort: run artifacts are prepared",
    await h.until(() => existsSync(join(outDir, "events.jsonl")), 2000));
  preflight.kill("SIGTERM");
  const exited = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 5000);
    preflight.on("close", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  h.check("codeneter preflight abort: result is aborted and dispatch never starts",
    exited &&
    value.status === "aborted" &&
    value.signal === "SIGTERM" &&
    value.error?.includes("version preflight") &&
    value.error?.includes("was not dispatched"));
}
}
