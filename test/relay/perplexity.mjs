import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const setupDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills", "delegate-setup", "scripts");

function dispatch(h, name, relayArgs, env = {}) {
  const outDir = join(h.scratch, `out-${name}-perplexity`);
  const workDir = h.freshRepo(`work-${name}-perplexity`);
  const argsFile = join(h.scratch, `args-${name}-perplexity.json`);
  const run = spawnSync(process.execPath, [
    h.relayPath("perplexity"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", outDir,
    ...relayArgs,
  ], {
    env: { ...h.baseEnv, SMOKE_MODE: "perplexity-success", SMOKE_ARGS_FILE: argsFile, ...env },
    encoding: "utf8",
  });
  const captured = existsSync(argsFile) ? JSON.parse(readFileSync(argsFile, "utf8")) : { args: [], brief: "", cwd: "" };
  const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
  return { run, outDir, workDir, captured, value };
}

export async function runPerplexity(h) {
  // Fresh dispatch: argv, stdin brief delivery, NDJSON event parsing, final.txt, and touchedFiles.
  {
    const outDir = join(h.scratch, "out-fresh-perplexity");
    const workDir = h.freshRepo("work-fresh-perplexity");
    const argsFile = join(h.scratch, "args-fresh-perplexity.json");
    const editedFile = join(workDir, "edited.txt");
    const run = spawnSync(process.execPath, [
      h.relayPath("perplexity"),
      "--brief", h.briefPath,
      "--cd", workDir,
      "--out-dir", outDir,
      "--model", "light",
      "--effort", "high",
      "--timeout", "15m",
    ], {
      env: {
        ...h.baseEnv,
        SMOKE_MODE: "perplexity-success",
        SMOKE_ARGS_FILE: argsFile,
        SMOKE_WRITE_FILE: editedFile,
      },
      encoding: "utf8",
    });
    const captured = existsSync(argsFile) ? JSON.parse(readFileSync(argsFile, "utf8")) : { args: [], brief: "" };
    const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
    const expectedArgs = [
      "computer", "exec", "--json", "--on-interaction", "deny",
      "--timeout", "15m", "--no-save-assets",
      "--device", "here", "-C", workDir, "--no-project",
      "--model", "light", "--effort", "high", "-",
    ];
    h.check("perplexity fresh: exits 0 with completed status and parsed session/report",
      run.status === 0 &&
      value.status === "completed" &&
      value.exitCode === 0 &&
      value.tool === "perplexity" &&
      value.resumed === false &&
      value.sessionId === "pplx-session-1" &&
      value.sessionUrl === "https://www.perplexity.ai/computer/tasks/pplx-session-1" &&
      value.turnStatus === "completed" &&
      value.errorCode === null &&
      value.finalMessage === "fake perplexity completed" &&
      value.finalPath === join(outDir, "final.txt") &&
      existsSync(join(outDir, "final.txt")) &&
      Array.isArray(value.touchedFiles) &&
      value.touchedFiles.includes("?? edited.txt"));
    h.check("perplexity fresh: passes exact CLI flags and pipes brief on stdin",
      JSON.stringify(captured.args) === JSON.stringify(expectedArgs) &&
      captured.brief === readFileSync(h.briefPath, "utf8"));
  }

  // Resume by session id and by --resume-last: omits --device, -C, --no-project, --model, --effort.
  for (const [label, flags, expectedResumeTarget] of [
    ["session", ["--session", "pplx-session-1"], "pplx-session-1"],
    ["session-url", ["--session", "https://www.perplexity.ai/computer/tasks/pplx-session-1"], "https://www.perplexity.ai/computer/tasks/pplx-session-1"],
    ["resume-last", ["--resume-last"], "last"],
  ]) {
    const { run, captured, value } = dispatch(h, `resume-${label}`, flags);
    const expectedArgs = [
      "computer", "exec", "--json", "--on-interaction", "deny",
      "--timeout", "30m", "--no-save-assets",
      "--resume", expectedResumeTarget, "-",
    ];
    h.check(`perplexity ${label}: passes --resume without fresh-session flags`,
      run.status === 0 &&
      value.status === "completed" &&
      value.resumed === true &&
      JSON.stringify(captured.args) === JSON.stringify(expectedArgs));
  }

  // Multibyte UTF-8 split across chunks decodes intact via StringDecoder.
  {
    const { run, value } = dispatch(h, "chunked", [], { SMOKE_MODE: "perplexity-chunked" });
    h.check("perplexity chunked UTF-8: multibyte markdown survives chunk splits",
      run.status === 0 &&
      value.status === "completed" &&
      value.finalMessage === "café — done ✅");
  }

  // Exit 0 without turn.completed fails closed with exit 1.
  {
    const { run, value } = dispatch(h, "no-turn-completed", [], { SMOKE_MODE: "perplexity-no-turn-completed" });
    h.check("perplexity missing turn.completed: exit 0 fails closed with exit 1",
      run.status === 1 &&
      value.status === "failed" &&
      value.exitCode === 1 &&
      value.turnStatus === null &&
      /without a turn\.completed event/.test(value.error ?? ""));
  }

  // turn.failed captures errorCode and error message.
  {
    const { run, value } = dispatch(h, "turn-failed", [], { SMOKE_MODE: "perplexity-turn-failed" });
    h.check("perplexity turn.failed: reports failed status, errorCode, and message",
      run.status === 1 &&
      value.status === "failed" &&
      value.turnStatus === "failed" &&
      value.errorCode === "execution_failed" &&
      /fake turn failure/.test(value.error ?? ""));
  }

  // Documented exit codes: 9 (credits), 5 (interaction_required), 124 (CLI timeout).
  {
    const { run, value } = dispatch(h, "exit-9", [], { SMOKE_MODE: "perplexity-exit-9" });
    h.check("perplexity exit 9: preserves exit code, errorCode, and credits hint",
      run.status === 9 &&
      value.status === "failed" &&
      value.exitCode === 9 &&
      value.errorCode === "out_of_credits" &&
      /credits or spending limit/.test(run.stdout));
  }
  {
    const { run, value } = dispatch(h, "exit-5", [], { SMOKE_MODE: "perplexity-exit-5" });
    h.check("perplexity exit 5: preserves exit code, awaiting_reply status, and session link",
      run.status === 5 &&
      value.status === "failed" &&
      value.exitCode === 5 &&
      value.turnStatus === "awaiting_reply" &&
      value.errorCode === "interaction_required" &&
      value.sessionId === "pplx-session-1" &&
      value.sessionUrl === "https://www.perplexity.ai/computer/tasks/pplx-session-1");
  }
  {
    const { run, value } = dispatch(h, "exit-124", [], { SMOKE_MODE: "perplexity-exit-124" });
    h.check("perplexity exit 124: maps CLI timeout to status timeout with exit 124",
      run.status === 124 &&
      value.status === "timeout" &&
      value.exitCode === 124 &&
      /reached --timeout/.test(value.error ?? ""));
  }

  // Usage errors exit 2 before creating --out-dir or writing result.json.
  {
    const workDir = h.freshRepo("work-usage-perplexity");
    const cases = [
      ["both --session and --resume-last", ["--session", "abc", "--resume-last"], /mutually exclusive/],
      ["--session with --model", ["--session", "abc", "--model", "light"], /new sessions only/],
      ["--session with --effort", ["--session", "abc", "--effort", "high"], /new sessions only/],
      ["--resume-last with --model", ["--resume-last", "--model", "light"], /new sessions only/],
      ["flag-like --model", ["--model", "--gpu"], /--model must be/],
      ["unsafe --effort", ["--effort", "high;rm"], /invalid --effort/],
      ["flag-like --session", ["--session", "--bad"], /--session must be/],
      ["missing --cd directory", ["--cd", join(h.scratch, "does-not-exist-pplx")], /is not a directory/],
    ];
    for (const [label, extra, pattern] of cases) {
      const outDir = join(h.scratch, `out-usage-${label.replace(/[^a-z0-9]+/gi, "-")}-perplexity`);
      const args = [h.relayPath("perplexity"), "--brief", h.briefPath, "--out-dir", outDir];
      if (!extra.includes("--cd")) args.push("--cd", workDir);
      args.push(...extra);
      const run = spawnSync(process.execPath, args, { env: h.baseEnv, encoding: "utf8" });
      h.check(`perplexity usage (${label}): exits 2 before artifacts`,
        run.status === 2 && pattern.test(run.stderr) && !existsSync(outDir));
    }
  }

  // --out-dir safety: reuse with valid result.json retires stale final.txt; foreign files are refused.
  {
    const workDir = h.freshRepo("work-reuse-perplexity");
    const outDir = join(h.scratch, "out-reuse-perplexity");
    mkdirSync(outDir);
    const staleFinal = join(outDir, "final.txt");
    writeFileSync(staleFinal, "stale report\n");
    writeFileSync(join(outDir, "result.json"), JSON.stringify({ schema: "delegate-relay.result.v1", status: "completed" }));
    const run = spawnSync(process.execPath, [
      h.relayPath("perplexity"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
    ], { env: { ...h.baseEnv, SMOKE_MODE: "perplexity-exit-9" }, encoding: "utf8" });
    const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
    h.check("perplexity reuse: retires stale final.txt before dispatch",
      run.status === 9 && !existsSync(staleFinal) && value.finalPath === null);
  }
  {
    const workDir = h.freshRepo("work-foreign-perplexity");
    const outDir = join(h.scratch, "out-foreign-perplexity");
    mkdirSync(outDir);
    const foreign = join(outDir, "final.txt");
    writeFileSync(foreign, "do not touch\n");
    const run = spawnSync(process.execPath, [
      h.relayPath("perplexity"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
    ], { env: { ...h.baseEnv, SMOKE_MODE: "perplexity-success" }, encoding: "utf8" });
    h.check("perplexity foreign --out-dir: refuses artifacts without prior result.json",
      run.status === 2 &&
      /prior delegate-relay\.result\.v1/.test(run.stderr) &&
      readFileSync(foreign, "utf8") === "do not touch\n" &&
      !existsSync(join(outDir, "result.json")));
  }
  {
    const caseProbe = join(h.scratch, "case-probe-perplexity");
    writeFileSync(caseProbe, "lower\n");
    writeFileSync(join(h.scratch, "CASE-PROBE-PERPLEXITY"), "upper\n");
    const caseSensitive = readFileSync(caseProbe, "utf8") === "lower\n";
    for (const artifact of ["Result.json", "FINAL.txt", "Brief.txt", "Events.JSONL", "Stderr.txt"]) {
      const slug = `case-${artifact.toLowerCase().replace(".", "-")}`;
      const workDir = h.freshRepo(`work-${slug}-perplexity`);
      const outDir = join(h.scratch, `out-${slug}-perplexity`);
      const argsFile = join(h.scratch, `args-${slug}-perplexity.json`);
      mkdirSync(outDir, { recursive: true });
      const userFile = join(outDir, artifact);
      writeFileSync(userFile, "the user's own file\n");
      const run = spawnSync(process.execPath, [
        h.relayPath("perplexity"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
      ], { env: { ...h.baseEnv, SMOKE_MODE: "perplexity-success", SMOKE_ARGS_FILE: argsFile }, encoding: "utf8" });
      const kept = readFileSync(userFile, "utf8") === "the user's own file\n";
      if (caseSensitive) {
        h.check(`perplexity ${artifact}: distinct file on case-sensitive filesystem is left alone`,
          run.status === 0 && kept && h.result(outDir).status === "completed");
      } else {
        h.check(`perplexity ${artifact}: case-aliased artifact is refused before dispatch`,
          run.status === 2 &&
          run.stderr.includes(`case-aliased ${artifact.toLowerCase()} artifact`) &&
          !existsSync(argsFile) &&
          kept);
      }
    }
  }

  // Fleet --lane resolution: applies dials, explicit flags win, and --session drops lane model/effort.
  {
    const home = join(h.scratch, "home-lane-perplexity");
    mkdirSync(home, { recursive: true });
    const cfgFile = join(home, "fleet.json");
    writeFileSync(cfgFile, JSON.stringify({
      version: "delegate-fleet.v1",
      lanes: {
        pplx: { implementer: "perplexity", model: "standard", effort: "high", timeout: "12m" },
        other: { implementer: "codex", model: "o4-mini" },
      },
    }));
    const env = { ...h.baseEnv, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config") };
    const written = spawnSync(process.execPath, [join(setupDir, "config.mjs"), "write", "--scope", "global", cfgFile], {
      env, encoding: "utf8",
    });
    h.check("perplexity lane setup: global fleet config writes cleanly", written.status === 0);

    const fresh = dispatch(h, "lane-fresh", ["--lane", "pplx"], env);
    h.check("perplexity --lane: applies model, effort, and timeout dials",
      fresh.run.status === 0 &&
      fresh.value.lane === "pplx" &&
      fresh.value.laneSource === "global" &&
      fresh.value.model === "standard" &&
      fresh.value.effort === "high" &&
      fresh.captured.args.includes("--model") &&
      fresh.captured.args[fresh.captured.args.indexOf("--model") + 1] === "standard" &&
      fresh.captured.args[fresh.captured.args.indexOf("--effort") + 1] === "high" &&
      fresh.captured.args[fresh.captured.args.indexOf("--timeout") + 1] === "12m");

    const override = dispatch(h, "lane-override", ["--lane", "pplx", "--model", "light", "--timeout", "5m"], env);
    h.check("perplexity --lane override: explicit flags win over lane dials",
      override.run.status === 0 &&
      override.captured.args[override.captured.args.indexOf("--model") + 1] === "light" &&
      override.captured.args[override.captured.args.indexOf("--effort") + 1] === "high" &&
      override.captured.args[override.captured.args.indexOf("--timeout") + 1] === "5m");

    const resumed = dispatch(h, "lane-resume", ["--lane", "pplx", "--session", "pplx-session-1"], env);
    h.check("perplexity --lane + --session: drops lane model/effort and keeps lane timeout",
      resumed.run.status === 0 &&
      resumed.value.resumed === true &&
      resumed.value.model === null &&
      resumed.value.effort === null &&
      !resumed.captured.args.includes("--model") &&
      !resumed.captured.args.includes("--effort") &&
      resumed.captured.args[resumed.captured.args.indexOf("--timeout") + 1] === "12m");

    const wrong = dispatch(h, "lane-wrong", ["--lane", "other"], env);
    h.check("perplexity --lane mismatch: wrong implementer exits 2",
      wrong.run.status === 2 && /use codex-delegate/.test(wrong.run.stderr));
  }
}
