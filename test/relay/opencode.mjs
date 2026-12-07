import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { basename, join } from "node:path";

export async function runOpencode(h) {
  const workDir = h.freshRepo("work-opencode");

  // Agent and session values reach cmd.exe on Windows. Reject unsafe tokens before
  // even the version probe, not just before dispatch or result.json publication.
  for (const [flag, prefix] of [["--agent", "build"], ["--session", "ses_123"]]) {
    for (const [name, value] of [
      ["empty", ""],
      ["option-like", "--help"],
      ["space", `${prefix} extra`],
      ["ampersand", `${prefix}&echo smoke`],
      ["pipe", `${prefix}|echo smoke`],
      ["output redirection", `${prefix}>smoke`],
      ["input redirection", `${prefix}<smoke`],
      ["caret", `${prefix}^smoke`],
      ["double quote", `${prefix}\"smoke`],
      ["single quote", `${prefix}'smoke`],
      ["percent expansion", `${prefix}%SMOKE_MODE%`],
      ["delayed expansion", `${prefix}!SMOKE_MODE!`],
      ["parentheses", `${prefix}(smoke)`],
      ["newline", `${prefix}\nsmoke`],
      ["trailing newline", `${prefix}\n`],
      ["carriage return", `${prefix}\rsmoke`],
      ["tab", `${prefix}\tsmoke`],
    ]) {
      const slug = `${flag.slice(2)}-${name.replaceAll(" ", "-")}`;
      const outDir = join(h.scratch, `out-opencode-invalid-${slug}`);
      const argsFile = join(h.scratch, `args-opencode-invalid-${slug}`);
      const probeFile = join(h.scratch, `probe-opencode-invalid-${slug}`);
      const run = spawnSync(process.execPath, [
        h.relayPath("opencode"),
        "--brief", h.briefPath,
        "--cd", workDir,
        "--out-dir", outDir,
        "--model", "fake/model",
        flag, value,
      ], {
        env: {
          ...h.baseEnv,
          SMOKE_MODE: "opencode-success",
          SMOKE_ARGS_FILE: argsFile,
          SMOKE_PREFLIGHT_PID_FILE: probeFile,
        },
        encoding: "utf8",
      });
      h.check(`opencode ${flag} (${name}): usage error names the flag`,
        run.status === 2 && run.stderr.includes(`${flag} contains unsupported characters`));
      h.check(`opencode ${flag} (${name}): no preflight, dispatch, or artifacts`,
        !existsSync(probeFile) && !existsSync(argsFile) && !existsSync(outDir));
    }
  }

  // Keep custom agents and session resume working, including the session tokens
  // emitted by the fake CLI and used by the fleet read-only lane fixture.
  for (const session of ["ses_AbC123", "ses_review", "ses_smoke_opencode"]) {
    const outDir = join(h.scratch, `out-opencode-session-${session}`);
    const argsFile = join(h.scratch, `args-opencode-session-${session}`);
    const run = spawnSync(process.execPath, [
      h.relayPath("opencode"),
      "--brief", h.briefPath,
      "--cd", workDir,
      "--out-dir", outDir,
      "--agent", "reviewer.v2-custom_1",
      "--session", session,
    ], {
      env: { ...h.baseEnv, SMOKE_MODE: "opencode-success", SMOKE_ARGS_FILE: argsFile },
      encoding: "utf8",
    });
    const capture = existsSync(argsFile) ? JSON.parse(readFileSync(argsFile, "utf8")) : {};
    h.check(`opencode session ${session}: custom agent and session forwarded verbatim`,
      run.status === 0 &&
      JSON.stringify(capture.args) === JSON.stringify([
        "run", "--format", "json", "--session", session,
        "--agent", "reviewer.v2-custom_1", "--auto",
      ]) &&
      existsSync(join(outDir, "result.json")) &&
      h.result(outDir).agent === "reviewer.v2-custom_1" &&
      h.result(outDir).resumed === true);
  }

  // Model + variant on opencode 2.x: 2.x replaced the --variant flag with a
  // provider/model#variant model value (2.0.11's run --help), so the relay joins the dials.
  const variantOutDir = join(h.scratch, "out-opencode-model-variant");
  const variantArgsFile = join(h.scratch, "args-opencode-model-variant");
  const variantRun = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", variantOutDir,
    "--model", "fake/model",
    "--variant", "high",
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "opencode-success",
      SMOKE_ARGS_FILE: variantArgsFile,
      SMOKE_VERSION: "opencode v2.0.11",
    },
    encoding: "utf8",
  });
  const variantCapture = existsSync(variantArgsFile) ? JSON.parse(readFileSync(variantArgsFile, "utf8")) : {};
  h.check("opencode model+variant: relay exits zero", variantRun.status === 0);
  h.check("opencode model+variant: variant joins the model value",
    JSON.stringify(variantCapture.args) === JSON.stringify([
      "run", "--format", "json",
      "--agent", "build",
      "--model", "fake/model#high",
      "--auto",
    ]));
  h.check("opencode model+variant: brief delivered through stdin",
    variantCapture.brief === "smoke brief: run until killed.");
  h.check("opencode model+variant: result.json exists", existsSync(join(variantOutDir, "result.json")));
  if (existsSync(join(variantOutDir, "result.json"))) {
    const value = h.result(variantOutDir);
    h.check("opencode model+variant: event stream parsed (session, text parts, cost)",
      value.status === "completed" &&
      value.sessionId === "ses_smoke_opencode" &&
      // prt_1's streamed update replaced its partial text; prt_2 appended after it.
      value.finalMessage === "fake opencode completed — second segment" &&
      value.cost === 0.0035 &&
      value.model === "fake/model" &&
      value.variant === "high" &&
      value.agent === "build" &&
      value.auto === true &&
      value.resumed === false &&
      Array.isArray(value.touchedFiles) &&
      value.finalPath !== null &&
      value.opencodeVersion === "opencode v2.0.11");
  }

  // opencode 2.x leaves the final step without a step_finish (#147). The sum of the steps that
  // did finish is partial, so cost is unknown (null), not an undercount; a tool-free run, which
  // reports no step at all, stays null too. The fully closed stream above still sums to 0.0035.
  for (const mode of ["opencode-v2-tool-run", "opencode-v2-text-only"]) {
    const outDir = join(h.scratch, `out-${mode}`);
    const run = spawnSync(process.execPath, [
      h.relayPath("opencode"),
      "--brief", h.briefPath,
      "--cd", workDir,
      "--out-dir", outDir,
      "--model", "fake/model",
    ], {
      env: { ...h.baseEnv, SMOKE_MODE: mode, SMOKE_VERSION: "opencode v2.0.20" },
      encoding: "utf8",
    });
    const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
    h.check(`${mode}: an unfinished final step leaves cost unknown, not partial`,
      run.status === 0 &&
      value.status === "completed" &&
      value.sessionId === "ses_smoke_opencode_v2" &&
      value.finalMessage === "pong" &&
      value.cost === null);
  }

  // Model only: no # join, no --variant anywhere.
  const modelOutDir = join(h.scratch, "out-opencode-model-only");
  const modelArgsFile = join(h.scratch, "args-opencode-model-only");
  const modelRun = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", modelOutDir,
    "--model", "fake/model",
  ], {
    env: { ...h.baseEnv, SMOKE_MODE: "opencode-success", SMOKE_ARGS_FILE: modelArgsFile },
    encoding: "utf8",
  });
  const modelCapture = existsSync(modelArgsFile) ? JSON.parse(readFileSync(modelArgsFile, "utf8")) : {};
  h.check("opencode model only: argv is exact",
    modelRun.status === 0 &&
    JSON.stringify(modelCapture.args) === JSON.stringify([
      "run", "--format", "json",
      "--agent", "build",
      "--model", "fake/model",
      "--auto",
    ]) &&
    existsSync(join(modelOutDir, "result.json")) &&
    h.result(modelOutDir).model === "fake/model" &&
    h.result(modelOutDir).variant === null);

  // Plan agent on 2.x: the join still applies, and --auto must never reach a read-only run.
  const planOutDir = join(h.scratch, "out-opencode-plan-variant");
  const planArgsFile = join(h.scratch, "args-opencode-plan-variant");
  const planRun = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", planOutDir,
    "--agent", "plan",
    "--model", "fake/model",
    "--variant", "low",
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "opencode-success",
      SMOKE_ARGS_FILE: planArgsFile,
      SMOKE_VERSION: "opencode v2.0.11",
    },
    encoding: "utf8",
  });
  const planCapture = existsSync(planArgsFile) ? JSON.parse(readFileSync(planArgsFile, "utf8")) : {};
  h.check("opencode plan: variant joins the model value and no --auto is passed",
    planRun.status === 0 &&
    JSON.stringify(planCapture.args) === JSON.stringify([
      "run", "--format", "json",
      "--agent", "plan",
      "--model", "fake/model#low",
    ]) &&
    existsSync(join(planOutDir, "result.json")) &&
    h.result(planOutDir).agent === "plan");

  // A variant does not satisfy the model requirement on a fresh run.
  const bareVariant = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--variant", "high",
  ], { env: h.baseEnv, encoding: "utf8" });
  h.check("opencode --variant without --model is a usage error",
    bareVariant.status === 2 && /--model/.test(bareVariant.stderr));

  // opencode 1.x still documents --variant; the probe gates the mapping back to the flag.
  const v1OutDir = join(h.scratch, "out-opencode-v1-variant");
  const v1ArgsFile = join(h.scratch, "args-opencode-v1-variant");
  const v1Run = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", v1OutDir,
    "--model", "fake/model",
    "--variant", "high",
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "opencode-success",
      SMOKE_ARGS_FILE: v1ArgsFile,
      SMOKE_VERSION: "1.18.30",
    },
    encoding: "utf8",
  });
  const v1Capture = existsSync(v1ArgsFile) ? JSON.parse(readFileSync(v1ArgsFile, "utf8")) : {};
  h.check("opencode 1.x model+variant: --variant is passed as its own flag",
    v1Run.status === 0 &&
    JSON.stringify(v1Capture.args) === JSON.stringify([
      "run", "--format", "json",
      "--agent", "build",
      "--model", "fake/model",
      "--variant", "high",
      "--auto",
    ]) &&
    existsSync(join(v1OutDir, "result.json")) &&
    h.result(v1OutDir).opencodeVersion === "1.18.30" &&
    h.result(v1OutDir).variant === "high");

  // An unparseable version keeps the 1.x mapping — the long-standing behavior.
  const unknownOutDir = join(h.scratch, "out-opencode-unknown-version");
  const unknownArgsFile = join(h.scratch, "args-opencode-unknown-version");
  const unknownRun = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", unknownOutDir,
    "--model", "fake/model",
    "--variant", "high",
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "opencode-success",
      SMOKE_ARGS_FILE: unknownArgsFile,
      SMOKE_VERSION: "unknown",
    },
    encoding: "utf8",
  });
  const unknownCapture = existsSync(unknownArgsFile) ? JSON.parse(readFileSync(unknownArgsFile, "utf8")) : {};
  h.check("opencode unknown version: falls back to the 1.x --variant mapping",
    unknownRun.status === 0 &&
    unknownCapture.args.includes("--variant") &&
    !unknownCapture.args.some((a) => typeof a === "string" && a.includes("#")));

  // A joined model value is forwarded verbatim on 2.x.
  const joinedOutDir = join(h.scratch, "out-opencode-joined-model");
  const joinedArgsFile = join(h.scratch, "args-opencode-joined-model");
  const joinedRun = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", joinedOutDir,
    "--model", "fake/model#high",
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "opencode-success",
      SMOKE_ARGS_FILE: joinedArgsFile,
      SMOKE_VERSION: "opencode v2.0.11",
    },
    encoding: "utf8",
  });
  const joinedCapture = existsSync(joinedArgsFile) ? JSON.parse(readFileSync(joinedArgsFile, "utf8")) : {};
  h.check("opencode joined model value: forwarded verbatim, no --variant",
    joinedRun.status === 0 &&
    h.pair(joinedCapture.args, "--model", "fake/model#high") &&
    !joinedCapture.args.includes("--variant"));

  // Catalog ids carrying '@' (Workers AI @cf/, Vertex @default) or '~' (OpenRouter ~latest)
  // are forwarded verbatim.
  for (const [shape, model] of [
    ["Workers AI @cf/", "cloudflare-workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast"],
    ["Vertex @default", "google-vertex-anthropic/claude-opus-4-8@default"],
    ["OpenRouter ~latest", "openrouter/~anthropic/claude-sonnet-latest"],
  ]) {
    const slug = shape.replace(/\W+/g, "-");
    const catalogOutDir = join(h.scratch, `out-opencode-catalog-model-${slug}`);
    const catalogArgsFile = join(h.scratch, `args-opencode-catalog-model-${slug}`);
    const catalogRun = spawnSync(process.execPath, [
      h.relayPath("opencode"),
      "--brief", h.briefPath,
      "--cd", workDir,
      "--out-dir", catalogOutDir,
      "--model", model,
    ], {
      env: { ...h.baseEnv, SMOKE_MODE: "opencode-success", SMOKE_ARGS_FILE: catalogArgsFile },
      encoding: "utf8",
    });
    const catalogCapture = existsSync(catalogArgsFile) ? JSON.parse(readFileSync(catalogArgsFile, "utf8")) : {};
    h.check(`opencode catalog model id (${shape}): forwarded verbatim`,
      catalogRun.status === 0 && h.pair(catalogCapture.args, "--model", model));
  }

  // A model that already carries a variant plus an explicit --variant is ambiguous.
  const conflict = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--model", "fake/model#high",
    "--variant", "low",
  ], { env: h.baseEnv, encoding: "utf8" });
  h.check("opencode joined model plus --variant is a usage error",
    conflict.status === 2 && /already carries a variant/.test(conflict.stderr));

  // opencode 2.x dropped --pure from `run`; the relay rejects it before dispatching.
  const pure2ArgsFile = join(h.scratch, "args-opencode-v2-pure");
  const pure2 = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", join(h.scratch, "out-opencode-v2-pure"),
    "--model", "fake/model",
    "--pure",
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "opencode-success",
      SMOKE_ARGS_FILE: pure2ArgsFile,
      SMOKE_VERSION: "opencode v2.0.21",
    },
    encoding: "utf8",
  });
  h.check("opencode 2.x --pure is a usage error",
    pure2.status === 2 && /--pure/.test(pure2.stderr));
  h.check("opencode 2.x --pure: the CLI is never dispatched", !existsSync(pure2ArgsFile));

  // 1.x still accepts --pure and forwards it.
  const pure1OutDir = join(h.scratch, "out-opencode-v1-pure");
  const pure1ArgsFile = join(h.scratch, "args-opencode-v1-pure");
  const pure1 = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", pure1OutDir,
    "--model", "fake/model",
    "--pure",
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "opencode-success",
      SMOKE_ARGS_FILE: pure1ArgsFile,
      SMOKE_VERSION: "1.18.30",
    },
    encoding: "utf8",
  });
  const pure1Capture = existsSync(pure1ArgsFile) ? JSON.parse(readFileSync(pure1ArgsFile, "utf8")) : {};
  h.check("opencode 1.x --pure: forwarded to the CLI",
    pure1.status === 0 &&
    JSON.stringify(pure1Capture.args) === JSON.stringify([
      "run", "--format", "json", "--pure",
      "--agent", "build",
      "--model", "fake/model",
      "--auto",
    ]));

  // --stall-timeout: a live-but-silent opencode is killed early and reported "stalled";
  // a steadily streaming run must not trip it.
  const stallRun = (name, mode, extra = ["--stall-timeout", "1s"], timeout = "60s") => {
    const outDir = join(h.scratch, `out-${name}-opencode`);
    const started = Date.now();
    const run = spawnSync(process.execPath, [
      h.relayPath("opencode"),
      "--brief", h.briefPath,
      "--cd", h.freshRepo(`work-${name}-opencode`),
      "--out-dir", outDir,
      "--model", "fake/model",
      "--timeout", timeout,
      ...extra,
    ], { env: { ...h.baseEnv, SMOKE_MODE: mode }, encoding: "utf8", timeout: 30_000 });
    return { run, elapsed: Date.now() - started, value: existsSync(join(outDir, "result.json")) ? h.result(outDir) : {} };
  };
  const stall = stallRun("stall", "opencode-stall");
  h.check("opencode stall: silent live run is killed well before --timeout and reported stalled",
    stall.value.status === "stalled" &&
    stall.run.status !== 0 &&
    stall.elapsed < 20_000 &&
    stall.value.stallTimeout === "1s" &&
    stall.value.error?.includes("--stall-timeout 1s") &&
    stall.value.sessionId === "ses_smoke_opencode_stall");
  const steady = stallRun("steady", "opencode-steady");
  h.check("opencode stall: a steadily streaming run longer than --stall-timeout completes",
    steady.run.status === 0 && steady.value.status === "completed" &&
    steady.value.finalMessage === "fake opencode finished");
  const wallClock = stallRun("wall-clock-first", "opencode-stall", ["--stall-timeout", "30s"], "2s");
  h.check("opencode stall: a wall-clock timeout that fires first keeps its cause",
    wallClock.value.status === "timeout" &&
    wallClock.value.error?.includes("--timeout 2s") &&
    !wallClock.value.error?.includes("--stall-timeout"));
  // The stall poll keeps ticking after a wall-clock kill until the child is gone, so a
  // catcher that lingers must not relabel the run. opencode-delayed-shutdown exits 2.5s
  // after SIGTERM: long enough for a 2s stall clock to trip if the poll did not stand
  // down. Windows delivers no catchable SIGTERM (taskkill /f), so the fake cannot linger.
  if (!h.WIN) {
    const delayed = stallRun("wall-clock-delayed", "opencode-delayed-shutdown", ["--stall-timeout", "2s"], "1s");
    h.check("opencode stall: a wall-clock timeout keeps its cause while the child shuts down",
      delayed.run.status === 1 &&
      delayed.value.status === "timeout" &&
      delayed.value.exitCode === 1 &&
      delayed.value.signal === null &&
      delayed.value.error?.includes("--timeout 1s") &&
      !delayed.value.error?.includes("--stall-timeout") &&
      delayed.elapsed >= 3000);
  }
  const off = stallRun("stall-off", "opencode-steady", []);
  h.check("opencode stall: --stall-timeout is opt-in (stallTimeout null by default)",
    off.value.status === "completed" && off.value.stallTimeout === null);
  const bad = spawnSync(process.execPath, [
    h.relayPath("opencode"), "--brief", h.briefPath, "--model", "fake/model", "--stall-timeout", "soon",
  ], { env: h.baseEnv, encoding: "utf8" });
  h.check("opencode stall: invalid --stall-timeout is a usage error (exit 2)", bad.status === 2);

  // 2.x --isolated: a private server and an empty config root, so the shared background service's
  // plugins and the user's or project's config never reach the run.
  const isolatedOutDir = join(h.scratch, "out-opencode-v2-isolated");
  const isolatedArgsFile = join(h.scratch, "args-opencode-v2-isolated");
  const isolated = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", isolatedOutDir,
    "--model", "fake/model",
    "--read-only",
    "--isolated",
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "opencode-success",
      SMOKE_ARGS_FILE: isolatedArgsFile,
      SMOKE_VERSION: "opencode v2.0.32",
      // Inherited config inputs that would bring user config back.
      OPENCODE_CONFIG: join(h.scratch, "user-opencode.json"),
      OPENCODE_CONFIG_CONTENT: '{"plugin":["user-plugin"]}',
      OPENCODE_CONFIG_PROJECT_DISABLE: "0",
    },
    encoding: "utf8",
  });
  const isolatedCapture = existsSync(isolatedArgsFile) ? JSON.parse(readFileSync(isolatedArgsFile, "utf8")) : {};
  const isolatedConfig = isolatedCapture.opencodeEnv?.OPENCODE_CONFIG_DIR ?? "";
  h.check("opencode 2.x --isolated: runs on a private server",
    isolated.status === 0 &&
    JSON.stringify(isolatedCapture.args) === JSON.stringify([
      "run", "--format", "json", "--standalone",
      "--agent", "plan",
      "--model", "fake/model",
    ]));
  h.check("opencode 2.x --isolated: user and project config are off",
    isolatedCapture.opencodeEnv?.OPENCODE_DISABLE_PROJECT_CONFIG === "1" &&
    isolatedCapture.opencodeEnv?.OPENCODE_DISABLE_CLAUDE_CODE === "1" &&
    basename(isolatedConfig).startsWith("opencode-isolated-") &&
    isolatedCapture.emptyConfig === true && !existsSync(isolatedConfig));
  h.check("opencode 2.x --isolated: inherited config inputs are dropped",
    ["OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_PROJECT_DISABLE"]
      .every((key) => isolatedCapture.opencodeEnv && !(key in isolatedCapture.opencodeEnv)));
  h.check("opencode 2.x --isolated: recorded in result.json",
    JSON.parse(readFileSync(join(isolatedOutDir, "result.json"), "utf8")).isolated === true);

  // 2.x --keep-plugin: named plugin files (a custom provider, say) are copied into the isolated root.
  const keepDir = join(h.scratch, "keep-plugins");
  mkdirSync(join(keepDir, "other"), { recursive: true });
  const providerPlugin = join(keepDir, "provider.js");
  const extraPlugin = join(keepDir, "other", "extra.ts");
  writeFileSync(providerPlugin, "export default { id: 'provider' };\n");
  writeFileSync(extraPlugin, "export default { id: 'extra' };\n");
  const runKeep = (name, extraArgs, version = "opencode v2.0.32") => {
    const argsFile = join(h.scratch, `args-opencode-${name}`);
    const outDir = join(h.scratch, `out-opencode-${name}`);
    const run = spawnSync(process.execPath, [
      h.relayPath("opencode"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
      "--model", "fake/model", "--read-only", ...extraArgs,
    ], { env: { ...h.baseEnv, SMOKE_MODE: "opencode-success", SMOKE_ARGS_FILE: argsFile, SMOKE_VERSION: version }, encoding: "utf8" });
    const capture = existsSync(argsFile) ? JSON.parse(readFileSync(argsFile, "utf8")) : null;
    return { run, capture, outDir };
  };
  const kept = runKeep("v2-keep-plugin", ["--isolated", "--keep-plugin", providerPlugin, "--keep-plugin", extraPlugin]);
  h.check("opencode 2.x --keep-plugin: still a private server",
    kept.run.status === 0 && kept.capture?.args.includes("--standalone"));
  h.check("opencode 2.x --keep-plugin: only the named plugins reach the isolated root",
    JSON.stringify(kept.capture?.configPlugins) === JSON.stringify({
      "extra.ts": "export default { id: 'extra' };\n",
      "provider.js": "export default { id: 'provider' };\n",
    }));
  h.check("opencode 2.x --keep-plugin: recorded in result.json",
    JSON.stringify(JSON.parse(readFileSync(join(kept.outDir, "result.json"), "utf8")).keptPlugins) === JSON.stringify([providerPlugin, extraPlugin]));
  h.check("opencode 2.x --isolated alone keeps no plugins",
    isolatedCapture.configPlugins === null &&
    JSON.stringify(JSON.parse(readFileSync(join(isolatedOutDir, "result.json"), "utf8")).keptPlugins) === "[]");
  for (const [name, args, pattern] of [
    ["keep-plugin-no-isolated", ["--keep-plugin", providerPlugin], /--keep-plugin needs --isolated/],
    ["keep-plugin-relative", ["--isolated", "--keep-plugin", "provider.js"], /absolute path/],
    ["keep-plugin-extension", ["--isolated", "--keep-plugin", join(keepDir, "provider.json")], /\.js or \.ts/],
    ["keep-plugin-mjs", ["--isolated", "--keep-plugin", join(keepDir, "provider.mjs")], /OpenCode loads no other/],
    ["keep-plugin-missing", ["--isolated", "--keep-plugin", join(keepDir, "missing.js")], /not a readable regular file/],
    ["keep-plugin-directory", ["--isolated", "--keep-plugin", join(keepDir, "other.js")], /not a readable regular file/],
    // chmod 000 makes a file unreadable only on POSIX, and never for root.
    ...(process.platform === "win32" || process.getuid?.() === 0 ? [] : [["keep-plugin-unreadable", ["--isolated", "--keep-plugin", join(keepDir, "unreadable.js")], /not a readable regular file/]]),
    ["keep-plugin-duplicate", ["--isolated", "--keep-plugin", providerPlugin, "--keep-plugin", join(keepDir, "other", "provider.js")], /two files called provider\.js/],
    ["keep-plugin-case-duplicate", ["--isolated", "--keep-plugin", providerPlugin, "--keep-plugin", join(keepDir, "other", "Provider.js")], /two files called Provider\.js/],
  ]) {
    if (name === "keep-plugin-directory") mkdirSync(join(keepDir, "other.js"), { recursive: true });
    if (name === "keep-plugin-unreadable") { writeFileSync(join(keepDir, "unreadable.js"), ""); chmodSync(join(keepDir, "unreadable.js"), 0o000); }
    if (name === "keep-plugin-duplicate") writeFileSync(join(keepDir, "other", "provider.js"), "");
    if (name === "keep-plugin-case-duplicate") writeFileSync(join(keepDir, "other", "Provider.js"), "");
    const bad = runKeep(name, args);
    h.check(`opencode --keep-plugin usage error: ${name}`, bad.run.status === 2 && pattern.test(bad.run.stderr) && bad.capture === null);
  }
  const keep1 = runKeep("v1-keep-plugin", ["--isolated", "--keep-plugin", providerPlugin], "1.18.30");
  h.check("opencode 1.x --keep-plugin is a usage error and never dispatched",
    keep1.run.status === 2 && /--isolated needs opencode 2\.x/.test(keep1.run.stderr) && keep1.capture === null);

  // 1.x has no --standalone, and its OPENCODE_CONFIG_DIR only adds a config root.
  const isolated1ArgsFile = join(h.scratch, "args-opencode-v1-isolated");
  const isolated1 = spawnSync(process.execPath, [
    h.relayPath("opencode"),
    "--brief", h.briefPath,
    "--cd", workDir,
    "--out-dir", join(h.scratch, "out-opencode-v1-isolated"),
    "--model", "fake/model",
    "--isolated",
  ], {
    env: {
      ...h.baseEnv,
      SMOKE_MODE: "opencode-success",
      SMOKE_ARGS_FILE: isolated1ArgsFile,
      SMOKE_VERSION: "1.18.30",
    },
    encoding: "utf8",
  });
  h.check("opencode 1.x --isolated is a usage error",
    isolated1.status === 2 && /--isolated needs opencode 2\.x/.test(isolated1.stderr));
  h.check("opencode 1.x --isolated: the CLI is never dispatched", !existsSync(isolated1ArgsFile));
}
