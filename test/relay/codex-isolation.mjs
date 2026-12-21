import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const configOverrides = (args) => args.flatMap((arg, i) => (arg === "-c" ? [args[i + 1]] : []));
const count = (values, expected) => values.filter((value) => value === expected).length;
const warning = "relay: --isolated ignores the Codex user config, including its Windows sandbox backend; pass --windows-sandbox <elevated|unelevated> if commands are blocked";

export function runCodexIsolation(h) {
  const work = join(h.scratch, "codex-isolation");
  mkdirSync(work);
  for (const file of ["claim-gate.cjs", "fixed-clock.cjs"]) {
    copyFileSync(join(h.testDir, "fixtures", file), join(work, file));
  }
  function invoke(name, flags, mode = "capture") {
    const out = join(work, name);
    const capture = join(work, name + ".json");
    const run = spawnSync(process.execPath,
      [h.relayPath("codex"), "--brief", h.briefPath, "--cd", work, "--out-dir", out, ...flags],
      { env: { ...h.baseEnv, SMOKE_MODE: mode, SMOKE_ARGS_FILE: capture }, encoding: "utf8", timeout: 30_000 });
    const args = existsSync(capture) ? JSON.parse(readFileSync(capture, "utf8")) : [];
    const result = existsSync(join(out, "result.json")) ? h.result(out) : null;
    return { ...run, args, result, out };
  }
  function success(name, flags, expected) {
    const run = invoke(name, flags);
    h.check("isolation: " + name, run.status === 0 && run.args.length > 0 && expected(run));
  }
  const bundle = (args) => args[1] === "--ignore-user-config" && count(args, "--ignore-user-config") === 1
    && count(args, "--disable") === 1 && h.pair(args, "--disable", "apps");
  const plain = ({ args, result, stderr }) => count(args, "--ignore-user-config") === 1 && !args.includes("--disable")
    && result?.isolated === false && result.ignoreUserConfig === true && !stderr.includes("--windows-sandbox");

  success("fresh", ["--isolated"], ({ args, result }) => bundle(args) && args.at(-1) === "-"
    && result?.isolated === true && result.ignoreUserConfig === true && result.schema === "delegate-relay.result.v1");
  success("plain ignore", ["--ignore-user-config"], plain);
  success("explicit plain ignore", ["--no-isolated", "--ignore-user-config"], plain);
  for (const [name, flags] of [["default", []], ["last off", ["--isolated", "--no-isolated"]]]) {
    success(name, flags, ({ args, result }) => !args.includes("--ignore-user-config") && !args.includes("--disable")
      && result?.isolated === false && result.ignoreUserConfig === false && result.windowsSandbox === null);
  }
  success("last on", ["--no-isolated", "--isolated"], ({ args, result }) => bundle(args) && result?.isolated === true);

  for (const [name, flags, target] of [
    ["session", ["--session", "thread-abc"], "thread-abc"],
    ["last", ["--resume-last"], "--last"],
  ]) {
    success("resume " + name, ["--isolated", ...flags, "--read-only", "--effort", "low"], ({ args }) => {
      const t = args.indexOf(target);
      return t > 0 && !args.slice(0, t).includes("-c")
        && args.slice(0, 6).join(" ") === "exec --ignore-user-config -s read-only resume " + target
        && bundle(args) && args.indexOf("--disable") > t
        && count(configOverrides(args.slice(t + 1)), "model_reasoning_effort=low") === 1;
    });
  }
  success("unqualified resume", ["--isolated", "--resume-last"], ({ args }) => bundle(args) && !args.includes("-s"));
  success("all resumed overrides", [
    "--isolated", "--session", "thread-all", "--sandbox", "workspace-write", "--model", "model-x",
    "--effort", "low", "--subagent-model", "model-y", "--subagent-effort", "medium", "--web-search", "live",
    "--network-access", "--no-project-doc", "--windows-sandbox", "elevated", "--skip-git-repo-check",
  ], ({ args }) => {
    const target = args.indexOf("thread-all");
    const expected = ["model_reasoning_effort=low", "agents.default_subagent_model=model-y",
      "agents.default_subagent_reasoning_effort=medium", "web_search=live",
      "sandbox_workspace_write.network_access=true", "project_doc_max_bytes=0"];
    if (h.WIN) expected.push("windows.sandbox=elevated");
    return target > 0 && !args.slice(0, target).includes("-c") && bundle(args)
      && h.pair(args, "-m", "model-x") && args.indexOf("--disable") > args.indexOf("-m")
      && args.indexOf("-c") > args.indexOf("--disable") && args.at(-2) === "--skip-git-repo-check" && args.at(-1) === "-"
      && JSON.stringify(configOverrides(args.slice(target + 1))) === JSON.stringify(expected);
  });
  success("clean environment", ["--isolated", "--clean-env", "--keep-env", "SMOKE_MODE", "--keep-env", "SMOKE_ARGS_FILE"],
    ({ args, result }) => bundle(args) && result?.cleanEnv === true && result.isolated === true);

  for (const [name, flags] of [["fresh", []], ["session", ["--session", "thread-abc"]]]) {
    success("backend " + name, ["--windows-sandbox", "elevated", ...flags], ({ args, result }) => {
      const overrides = configOverrides(args).filter((value) => value?.startsWith("windows.sandbox"));
      if (!h.WIN) return overrides.length === 0 && result?.windowsSandbox === null;
      const target = flags.length ? args.indexOf("thread-abc") : 0;
      return target >= 0 && (!flags.length || target > 0) && overrides.length === 1
        && configOverrides(args.slice(target + 1)).includes("windows.sandbox=elevated")
        && result?.windowsSandbox === "elevated";
    });
  }
  for (const [name, values] of [
    ["missing", []], ["empty", [""]], ["next option", ["--read-only"]], ["metacharacter", ["elevated&whoami"]],
    ["other", ["other"]], ["partial", ["elevate"]],
  ]) {
    const run = invoke("invalid " + name, ["--windows-sandbox", ...values]);
    h.check("isolation: invalid backend " + name, run.status === 2 && run.stderr.includes("--windows-sandbox")
      && (values.length ? run.stderr.includes("expected: elevated, unelevated") : run.stderr.includes("requires a value"))
      && !/unknown option/.test(run.stderr) && !existsSync(run.out));
  }
  const invalidFirst = invoke("invalid first backend", [
    "--windows-sandbox", "--read-only", "--windows-sandbox", "elevated",
  ]);
  h.check("isolation: invalid first backend before valid backend", invalidFirst.status === 2
    && invalidFirst.stderr.includes('invalid --windows-sandbox "--read-only" (expected: elevated, unelevated)')
    && !existsSync(invalidFirst.out) && !existsSync(invalidFirst.out + ".json"));
  for (const [flags, override] of [
    [["--no-project-doc"], "project_doc_max_bytes=0"],
    [["--web-search", "live"], "web_search=live"],
    [["--subagent-model", "gpt-x"], "agents.default_subagent_model=gpt-x"],
    [["--subagent-effort", "low"], "agents.default_subagent_reasoning_effort=low"],
    [["--network-access", "--sandbox", "workspace-write"], "sandbox_workspace_write.network_access=true"],
  ]) {
    success("with " + flags[0], ["--isolated", ...flags], ({ args }) => bundle(args) && count(configOverrides(args), override) === 1);
  }
  for (const [name, flags, warned] of [
    ["read-only", ["--read-only"], h.WIN],
    ["backend", ["--read-only", "--windows-sandbox", "unelevated"], false],
    ["full access", ["--sandbox", "danger-full-access"], false],
  ]) {
    success("warning " + name, ["--isolated", ...flags], ({ args, result, stderr }) => {
      const warnings = stderr.split(/\r?\n/).filter((line) => line.includes("pass --windows-sandbox"));
      return (warned ? warnings.length === 1 && warnings[0] === warning : warnings.length === 0)
        && (name !== "backend" || (result?.windowsSandbox === (h.WIN ? "unelevated" : null)
          && count(configOverrides(args), "windows.sandbox=unelevated") === Number(h.WIN)));
    });
  }
  success("out dir with spaces", ["--isolated"], ({ args, out }) => {
    const i = args.indexOf("-o");
    return i >= 0 && args[i + 1]?.replace(/^"(.*)"$/, "$1") === join(out, "final.txt") && args.at(-1) === "-";
  });
  const rejected = invoke("rejected flag", ["--isolated"], "codex-rejects-flag");
  h.check("isolation: Codex rejected flag", rejected.status === 2 && rejected.result?.status === "failed"
    && rejected.result.exitCode === 2 && rejected.result.isolated === true
    && rejected.result.stderrTail?.includes("error: unexpected argument '--disable' found"));

  const help = invoke("help", ["--help"]);
  h.check("isolation: help", help.status === 0
    && ["--isolated", "--no-isolated", "--windows-sandbox", "missing or empty"].every((text) => help.stdout.includes(text)));
  for (const flag of ["--isolated", "--no-isolated", "--windows-sandbox"]) {
    h.check("isolation: help option " + flag, help.stdout.split(/\r\n|[\r\n]/).some((line) => line.trimStart().split(/\s+/, 1)[0] === flag));
  }
}
