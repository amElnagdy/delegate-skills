const fs = require("node:fs");
const args = process.argv.slice(2);
// A relay whose behavior gates on the probed CLI version (opencode 1.x --variant vs
// 2.x model#variant; vibe --plan-only ask vs plan) drives the gate by overriding
// the version string here.
const fakeVersion = process.env.SMOKE_VERSION || "fake-cli 0.0.0-smoke";
const capturedEnv = () => Object.fromEntries(
  ["PATH", "HOME", "SMOKE_PROVIDER_TOKEN", "SMOKE_SECRET_TOKEN"]
    .filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]),
);
// Environment-isolation tests cannot pass their control variables through the
// environment. Load their fixture beside the fake before handling --version so
// the preflight and dispatch can be captured independently.
if (!process.env.SMOKE_MODE) {
  try {
    Object.assign(process.env, JSON.parse(fs.readFileSync(require("node:path").join(__dirname, "smoke-fallback.json"), "utf8")));
  } catch { /* no environment-isolation fixture */ }
}
// Every probe form one relay or another uses: --version, grok's \`version\` subcommand, and
// agy's \`changelog\`. Treating them alike lets any relay's hang/fail mode be driven by name.
const versionProbe = args.includes("--version") || args[0] === "version" || args[0] === "changelog";
if (versionProbe && process.env.SMOKE_PREFLIGHT_ENV_FILE) {
  fs.writeFileSync(process.env.SMOKE_PREFLIGHT_ENV_FILE, JSON.stringify(capturedEnv()));
}
// devin's relay removes inherited WINDSURF_API_KEY before the version preflight and the
// dispatch alike; this captures what the child actually saw (with a sentinel that must survive).
if (versionProbe && process.env.SMOKE_DEVIN_PREFLIGHT_ENV_FILE) {
  fs.writeFileSync(process.env.SMOKE_DEVIN_PREFLIGHT_ENV_FILE, JSON.stringify({
    windsurfApiKey: process.env.WINDSURF_API_KEY ?? null,
    smokeSecretToken: process.env.SMOKE_SECRET_TOKEN ?? null,
  }));
}
if (versionProbe && process.env.SMOKE_PREFLIGHT_PID_FILE) {
  fs.writeFileSync(process.env.SMOKE_PREFLIGHT_PID_FILE, String(process.pid));
}
if (versionProbe && process.env.SMOKE_MODE === "grok-spawn-error" && process.platform !== "win32") {
  fs.renameSync(require("node:path").join(__dirname, "grok"), require("node:path").join(__dirname, "grok.removed"));
  console.log(fakeVersion);
  process.exit(0);
} else if (versionProbe && process.env.SMOKE_MODE === "grok-version-fallback-budget") {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
  if (args[0] === "version") {
    console.error("fake documented version failure");
    process.exit(7);
  }
  console.log(fakeVersion);
  process.exit(0);
} else if (versionProbe && /-version-hang$/.test(process.env.SMOKE_MODE || "")) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
} else if (versionProbe && /-version-fail-silent$/.test(process.env.SMOKE_MODE || "")) {
  process.exit(7);
} else if (versionProbe && /-version-fail$/.test(process.env.SMOKE_MODE || "")) {
  console.error("fake version failure");
  process.exit(7);
} else if (versionProbe) {
  console.log(fakeVersion);
  process.exit(0);
}
// cursor stall-watchdog modes: emit Cursor-shaped stream-json, then misbehave or finish.
//   cursor-stall      init, then silent forever without exiting (the observed live hang)
//   cursor-slow-tool  a tool call that stays in flight longer than --stall-timeout, then completes
//   cursor-steady     keeps emitting thinking deltas past --stall-timeout, then completes
if (["cursor-stall", "cursor-delayed-shutdown", "cursor-slow-tool", "cursor-steady"].includes(process.env.SMOKE_MODE)) {
  const emit = (event) => console.log(JSON.stringify({ session_id: "cursor-stall-session", ...event }));
  const finish = () => {
    emit({ type: "result", subtype: "success", is_error: false, result: "fake cursor finished" });
    process.exit(0);
  };
  process.stdin.resume();
  process.stdin.on("end", () => {
    emit({ type: "system", subtype: "init", model: "fake", permissionMode: "default" });
    const mode = process.env.SMOKE_MODE;
    if (mode === "cursor-delayed-shutdown") {
      process.once("SIGTERM", () => setTimeout(() => process.exit(0), 2500));
      setInterval(() => {}, 1000);
    } else if (mode === "cursor-stall") {
      emit({ type: "thinking", subtype: "completed" });
      setInterval(() => {}, 1000);
    } else if (mode === "cursor-slow-tool") {
      emit({ type: "tool_call", subtype: "started", call_id: "tool-1" });
      setTimeout(() => {
        emit({ type: "tool_call", subtype: "completed", call_id: "tool-1" });
        finish();
      }, 2500);
    } else {
      const tick = setInterval(() => emit({ type: "thinking", subtype: "delta", text: "." }), 200);
      setTimeout(() => { clearInterval(tick); finish(); }, 2500);
    }
  });
  return;
}
if (process.env.SMOKE_MODE === "capture") {
  fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify(args));
  if (process.env.SMOKE_ENV_FILE) fs.writeFileSync(process.env.SMOKE_ENV_FILE, JSON.stringify(capturedEnv()));
  process.exit(0);
}
if (process.env.SMOKE_WRITE_FILE) {
  fs.writeFileSync(process.env.SMOKE_WRITE_FILE, "written by fake cli\n");
}
if (process.env.SMOKE_APPEND_INVALID_UTF8) {
  fs.appendFileSync(Buffer.from(process.env.SMOKE_APPEND_INVALID_UTF8, "hex"), "appended by fake cli\n");
}
if (process.env.SMOKE_RETARGET_SYMLINK && process.env.SMOKE_SYMLINK_TARGET_HEX) {
  fs.unlinkSync(process.env.SMOKE_RETARGET_SYMLINK);
  fs.symlinkSync(Buffer.from(process.env.SMOKE_SYMLINK_TARGET_HEX, "hex"), process.env.SMOKE_RETARGET_SYMLINK);
}
if (process.env.SMOKE_INDEX_ONLY_FILE) {
  const { execFileSync } = require("node:child_process");
  const oid = execFileSync("git", ["hash-object", "-w", "--stdin"], {
    input: "new staged content\n",
    encoding: "utf8",
  }).trim();
  execFileSync("git", ["update-index", "--cacheinfo", `100644,${oid},${process.env.SMOKE_INDEX_ONLY_FILE}`]);
}
if (process.env.SMOKE_GIT_RENAME_FROM && process.env.SMOKE_GIT_RENAME_TO) {
  require("node:child_process").execFileSync("git", [
    "mv", "-f", process.env.SMOKE_GIT_RENAME_FROM, process.env.SMOKE_GIT_RENAME_TO,
  ]);
}
if (process.env.SMOKE_MODE === "orphan-holds-stdio") {
  // The normal-exit twin of the timeout-tree cases. codex spawns a shell per command, and on
  // Windows a grandchild routinely outlives it; because that grandchild inherited the pipes,
  // the relay's stdout/stderr stay open after codex itself is gone. "exit" fires, "close"
  // never does, and a relay that only settles on "close" waits forever and writes no result.
  // Unlike the timeout-tree fixture (stdio: "ignore") this grandchild inherits, which is the
  // whole point: holding the pipes open is the failure, not merely outliving the parent.
  const logAt = args.indexOf("--log-file");
  if (logAt !== -1) fs.writeFileSync(args[logAt + 1], "fake agy log" + String.fromCharCode(10));
  console.log("fake implementer completed");
  const outAt = args.indexOf("-o");
  if (outAt !== -1) {
    // The relay quotes the path on Windows; strip that before writing.
    fs.writeFileSync(args[outAt + 1].replace(/^"(.*)"$/, "$1"), "fake codex completed" + "\n");
  }
  // detached AND inheriting: it is the pair that holds the pipes. An attached grandchild
  // that inherits still lets "close" fire (verified on Windows/Node 24), so a fixture
  // without detached would pass against the unpatched relay and prove nothing.
  const grand = require("node:child_process").spawn(
    process.execPath, ["-e", "setTimeout(() => {}, 60000)"],
    { stdio: "inherit", detached: true });
  if (process.env.SMOKE_GRAND_PID_FILE) {
    fs.writeFileSync(process.env.SMOKE_GRAND_PID_FILE, String(grand.pid));
  }
  grand.unref();
  const delayMs = Number(process.env.SMOKE_ORPHAN_EXIT_DELAY_MS || 0);
  if (Number.isFinite(delayMs) && delayMs > 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
  }
  process.exit(0);
}
if (process.env.SMOKE_MODE === "muse-stderr-flood") {
  // Many small lines, each written synchronously: the total exceeds the relay's
  // 64 KiB tail window many times over without relying on one huge pipe write.
  for (let i = 1; i <= 20000; i += 1) fs.writeSync(2, `diagnostic ${i}\n`);
  fs.writeSync(2, "fatal: last diagnostic\n");
  process.exit(7);
}
if (process.env.SMOKE_MODE === "codex-stderr-long-line") {
  // The 64 KiB suffix starts inside a four-byte character.
  fs.writeSync(2, "🐎".repeat(20000) + "fin");
  process.exit(7);
}
if (process.env.SMOKE_MODE === "codex-stderr-window-boundary") {
  const first = "first complete diagnostic\n";
  const last = "\nlast diagnostic\n";
  fs.writeSync(2, "outside window\n" + first +
    " ".repeat(64 * 1024 - Buffer.byteLength(first + last)) + last);
  process.exit(7);
}
if (process.env.SMOKE_MODE === "codex-stderr-large") {
  // Many short lines make an unbounded split/map/filter allocate far more than the log.
  const block = Buffer.from("x\n".repeat(32768));
  for (let i = 0; i < 64; i += 1) fs.writeSync(2, block);
  fs.writeSync(2, "\r\n  \r\nfatal: café انتهى 🐎\r\nlast diagnostic without newline");
  process.exit(7);
}
if (process.env.SMOKE_MODE === "codex-stderr-flood") {
  // Stands in for a real `codex exec` transcript: codex streams the banner, its tool calls
  // and the full output of every command it runs to stderr, so the line that explains the
  // failure sits hundreds of lines above the end. Synchronous writes so every line lands
  // before the process dies, and the unread brief on stdin exercises the swallowed-EPIPE path.
  fs.writeSync(2, "early marker: the line that explains the failure\n");
  for (let i = 0; i < 300; i += 1) {
    fs.writeSync(2, `2026-01-01T00:00:00.${String(i).padStart(6, "0")}Z WARN fake cache: failed to renew cache TTL\n`);
  }
  fs.writeSync(2, "fatal: dispatch failed after the flood\n");
  process.exit(1);
}
if (process.env.SMOKE_MODE === "aider-success") {
  fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify(args));
  // Mentions OPENAI_API_KEY in prose so a bare-substring matcher would false-fail.
  console.log("Applied the edit and updated docs to explain OPENAI_API_KEY setup.");
  console.log("If OPENAI_API_KEY is not set, the tool exits.");
  console.log("Unable to connect without following the documented placeholder key steps.");
  process.exit(0);
}
if (process.env.SMOKE_MODE === "aider-auth-fail") {
  console.log("litellm.AuthenticationError: Authentication Error, Invalid API key");
  process.exit(0);
}
if (process.env.SMOKE_MODE === "aider-exit-nonzero") {
  console.error("fake aider nonzero exit");
  process.exit(7);
}
if (process.env.SMOKE_MODE === "agy-permission-denied-default" || process.env.SMOKE_MODE === "agy-permission-denied-strict") {
  // agy's own log lines for a run that stayed in the default agent mode, or ran under strict.
  const logAt = args.indexOf("--log-file");
  const strict = process.env.SMOKE_MODE === "agy-permission-denied-strict";
  if (logAt !== -1) fs.writeFileSync(args[logAt + 1], [
    `I1117 cli_setting_manager.go:98] CLI settings initialized: permissions=&{Allow:[] Deny:[] Ask:[]}, toolPermission=${strict ? "strict" : "request-review"}`,
    "I1117 printmode.go:208] Print mode: starting (promptLength=42, model=\"\", conversationID=\"\")",
    ...(strict ? ["I1117 manager.go:1730] SetCycleMode called: auto"] : []),
    "I1117 tool_confirmation_manager.go:222] Print mode: soft-denying tool confirmation \"Edit\" at step 3",
    "",
  ].join("\n"));
  console.error('jetski: no output produced — a tool required the "write_file" permission that headless mode cannot prompt for, so it was auto-denied.');
  process.exit(0);
}
if (process.env.SMOKE_MODE === "agy-permission-denied") {
  console.error('jetski: no output produced — a tool required the "write_file" permission that headless\nmode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow\nin settings.json (e.g. write_file(<target>)). Alternatively, re-run with\n--dangerously-skip-permissions to auto-approve all tools.');
  process.exit(0);
}
// #194: Auto-mode print run, first MCP tool. agy.log records the soft-deny; stderr
// is empty; agy exits 1 with no final message. The connecting variant adds the
// disabled-but-still-waited MCP server line that delayed the same run.
if (process.env.SMOKE_MODE === "agy-mcp-soft-deny" || process.env.SMOKE_MODE === "agy-mcp-soft-deny-connecting") {
  const logAt = args.indexOf("--log-file");
  if (logAt !== -1) fs.writeFileSync(args[logAt + 1], [
    "I1117 cli_setting_manager.go:98] CLI settings initialized: permissions=&{Allow:[] Deny:[] Ask:[]}, toolPermission=request-review",
    "I1117 printmode.go:208] Print mode: starting (promptLength=42, model=\"\", conversationID=\"\")",
    "I1117 manager.go:1730] SetCycleMode called: auto",
    ...(process.env.SMOKE_MODE === "agy-mcp-soft-deny-connecting"
      ? ["I1117 mcp.go:80] MCP: 1 server(s) still connecting after 5m0s: browser"]
      : []),
    "I1117 tool_confirmation_manager.go:257] Print mode: soft-denying tool confirmation \"McpTool\" at step 8",
    "I1117 rpcs_backend.go:799] CancelCascadeInvocation requested",
    "",
  ].join("\n"));
  process.exit(1);
}
if (process.env.SMOKE_MODE?.startsWith("agy-abandoned-background")) {
  if (process.env.SMOKE_MODE === "agy-abandoned-background-edit") {
    fs.appendFileSync(process.env.SMOKE_EDIT_FILE, "dispatch edit\n");
  }
  console.log("Waiting for the test run to finish.");
  console.error(process.env.SMOKE_MODE === "agy-abandoned-background-uppercase"
    ? "Terminating 2 Background Task(s) on Exit"
    : "terminating 1 background task(s) on exit");
  process.exit(0);
}
if (process.env.SMOKE_MODE === "agy-analysis" || process.env.SMOKE_MODE === "agy-mcp-connecting-ok") {
  if (process.env.SMOKE_ARGS_FILE) fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify(args));
  const logAt = args.indexOf("--log-file");
  if (logAt !== -1) {
    fs.writeFileSync(args[logAt + 1], process.env.SMOKE_MODE === "agy-mcp-connecting-ok"
      ? "I1117 mcp.go:80] MCP: 1 server(s) still connecting after 5m0s: browser\nfake agy log\n"
      : "fake agy log\n");
  }
  console.log("fake agy analysis completed");
  process.exit(0);
}
if (process.env.SMOKE_MODE === "agy-silent-edit") {
  fs.appendFileSync(process.env.SMOKE_EDIT_FILE, "dispatch edit\n");
  process.exit(0);
}
if (process.env.SMOKE_MODE === "agy-silent-noop") process.exit(0);
// agy-stall: one generation call, then only reconnect handshakes - the log keeps growing but
// no model request follows. agy-streaming: generation calls keep coming, each marker written in
// two halves so the relay's log watch must join a marker split across reads.
if (process.env.SMOKE_MODE === "agy-stall" || process.env.SMOKE_MODE === "agy-streaming") {
  const logAt = args.indexOf("--log-file");
  const log = (text) => { if (logAt !== -1) fs.appendFileSync(args[logAt + 1], text); };
  log("I0816 streamGenerateContent\n");
  // #89's shape: the edits land, then the stream dies before the run can finish.
  if (process.env.SMOKE_EDIT_FILE) fs.appendFileSync(process.env.SMOKE_EDIT_FILE, "dispatch edit\n");
  if (process.env.SMOKE_MODE === "agy-stall") {
    setInterval(() => log("I0816 fetchAvailableModels\n"), 100);
  } else {
    let ticks = 0;
    const stream = setInterval(() => {
      ticks += 1;
      log(ticks % 2 ? "I0816 streamGenerate" : "Content\n");
      if (ticks >= 24) {
        clearInterval(stream);
        console.log("fake agy streamed to completion");
        process.exit(0);
      }
    }, 125);
  }
  return;
}
if (process.env.SMOKE_MODE === "zcode-success") {
  fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify(args));
  // ZCode's bundled AI SDK prints this banner with console.info — i.e. on stdout,
  // ahead of the JSON document. The relay must parse past it.
  console.log("AI SDK Warning System: To turn off warning logging, set the AI_SDK_LOG_WARNINGS global to false.");
  console.log(JSON.stringify({
    sessionId: "sess_smoke-1",
    traceId: "trace-1",
    turnId: "turn_1",
    response: "fake zcode completed",
    usage: {
      source: "provider",
      modelRequestCount: 1,
      inputTokens: 7,
      outputTokens: 2,
      totalTokens: 9,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
    },
    eventCount: 12,
    projection: {
      status: "idle",
      turnCount: 1,
      totalTokenCount: 9,
      contextUsed: 9,
      contextWindow: 200000,
    },
  }, null, 2));
  process.exit(0);
}
if (process.env.SMOKE_MODE === "zcode-garbled") {
  // Exit 0 with output that never parses: the relay must still complete, but say so.
  console.log("not json at all");
  process.exit(0);
}
if (process.env.SMOKE_MODE === "qoder-success") {
  fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify(args));
  console.log(JSON.stringify({
    type: "system",
    subtype: "init",
    session_id: "qoder-session-1",
    model: "performance",
    permissionMode: "auto",
  }));
  console.log(JSON.stringify({
    type: "assistant",
    message: { role: "assistant", content: [{ type: "text", text: "working" }] },
    session_id: "qoder-session-1",
  }));
  console.log(JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: "qoder-session-1",
    result: "fake qoder completed",
    usage: { input_tokens: 7, output_tokens: 2 },
  }));
  process.exit(0);
}
if (process.env.SMOKE_MODE === "vibe-success") {
  fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify(args));
  console.log(JSON.stringify({ role: "assistant", content: "working" }));
  fs.writeSync(1, JSON.stringify({ role: "assistant", content: "fake vibe completed" }));
  process.exit(0);
}
if (process.env.SMOKE_MODE === "grok-read-only") {
  if (process.env.SMOKE_APPEND_FILE) {
    fs.appendFileSync(process.env.SMOKE_APPEND_FILE, "appended by fake grok\n");
  }
  console.log(JSON.stringify({ type: "text", data: "fake grok completed" }));
  console.log(JSON.stringify({ type: "end", sessionId: "grok-session-1" }));
  process.exit(0);
}
if (["omp-success", "omp-error"].includes(process.env.SMOKE_MODE)) {
  let brief = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { brief += chunk; });
  process.stdin.on("end", () => {
    const failed = process.env.SMOKE_MODE === "omp-error";
    fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify({ args, brief }));
    console.log(JSON.stringify({ type: "session", version: 3, id: "omp-session-1", timestamp: "2026-01-01T00:00:00.000Z", cwd: process.cwd() }));
    console.log(JSON.stringify({ type: "agent_start" }));
    console.log(JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: failed ? "fake omp failed" : "fake omp completed" }],
        provider: "google",
        model: "fake-model",
        usage: { input: 7, output: 2, cacheRead: 1, cacheWrite: 0, totalTokens: 10, cost: { total: 0.001 } },
        stopReason: failed ? "error" : "stop",
        ...(failed ? { errorMessage: "fake provider failure" } : {}),
      },
    }));
    console.log(JSON.stringify({ type: "agent_end", messages: [] }));
    process.exit(0);
  });
} else if (["pi-success", "pi-error"].includes(process.env.SMOKE_MODE)) {
  let brief = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { brief += chunk; });
  process.stdin.on("end", () => {
    const failed = process.env.SMOKE_MODE === "pi-error";
    fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify({ args, brief }));
    console.log(JSON.stringify({ type: "session", version: 3, id: "pi-session-1", timestamp: "2026-01-01T00:00:00.000Z", cwd: process.cwd() }));
    console.log(JSON.stringify({ type: "agent_start" }));
    console.log(JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: failed ? "fake pi failed" : "fake pi completed" }],
        provider: "google",
        model: "fake-model",
        usage: { input: 7, output: 2, cacheRead: 1, cacheWrite: 0, totalTokens: 10, cost: { total: 0.001 } },
        stopReason: failed ? "error" : "stop",
        ...(failed ? { errorMessage: "fake provider failure" } : {}),
      },
    }));
    console.log(JSON.stringify({ type: "agent_end", messages: [] }));
    process.exit(0);
  });
} else if (["cline-success", "cline-error"].includes(process.env.SMOKE_MODE)) {
  let brief = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { brief += chunk; });
  process.stdin.on("end", () => {
    const failed = process.env.SMOKE_MODE === "cline-error";
    fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify({ args, brief, cwd: process.cwd() }));
    console.log(JSON.stringify({
      type: "run_start",
      modelId: "fake-model",
      providerId: "fake",
      cwd: process.cwd(),
    }));
    console.log(JSON.stringify({ type: "agent_event", agentType: "task", subagent: false, message: { type: "text", text: "working" } }));
    console.log(JSON.stringify({
      type: "run_result",
      finishReason: failed ? "error" : "completed",
      text: failed ? "fake cline failed" : "fake cline completed",
      usage: { inputTokens: 7, outputTokens: 2 },
      model: { id: "fake-model", provider: "fake" },
      durationMs: 42,
    }));
    process.exit(failed ? 1 : 0);
  });
} else if ([
  "commandcode-success",
  "commandcode-unfinished",
  "commandcode-read-only-clean",
  "commandcode-read-only-append",
  "commandcode-truncated-tail",
].includes(process.env.SMOKE_MODE)) {
  let brief = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { brief += chunk; });
  process.stdin.on("end", () => {
    const unfinished = process.env.SMOKE_MODE === "commandcode-unfinished";
    if (process.env.SMOKE_MODE === "commandcode-read-only-append") {
      fs.appendFileSync(process.env.SMOKE_APPEND_FILE ?? "already-dirty.txt", "appended by fake commandcode\n");
    }
    if (process.env.SMOKE_ARGS_FILE) fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify({ args, brief, cwd: process.cwd() }));
    // Blocking writes in the truncated case, so the cut tail is the only thing under test:
    // an async write followed by process.exit would drop these earlier lines too, which is
    // the CLI bug itself rather than the parsing contract this case exists to pin.
    const emit = process.env.SMOKE_MODE === "commandcode-truncated-tail"
      ? (value) => fs.writeSync(1, `${JSON.stringify(value)}\n`)
      : (value) => console.log(JSON.stringify(value));
    // The session id arrives on the FIRST line, and the report in a message_end, both well
    // before the oversized tail — which is why the relay reads them from here.
    emit({ type: "event", event: { type: "run_start", sessionId: "commandcode-session-1" } });
    emit({
      type: "event",
      event: {
        type: "message_end",
        content: [{ type: "text", text: unfinished ? "ran out of turns partway" : "fake commandcode completed" }],
      },
    });
    emit({ type: "event", event: { type: "turn_end", turnNumber: 1, hadToolCalls: true } });
    if (process.env.SMOKE_MODE === "commandcode-truncated-tail") {
      // What cmd does on a real run: an oversized run_end cut mid-write, and no result
      // line after it. writeSync so the cut is the only thing under test — an async write
      // followed by process.exit would drop the earlier lines too, which is the CLI bug
      // itself rather than the parsing contract this case is here to pin.
      fs.writeSync(1, `{"type":"event","event":{"type":"run_end","result":{"nextState":{"blob":"${"y".repeat(4096)}`);
      process.exit(0);
    }
    // run_end carries the session id nested, as the real CLI does; the result line repeats it.
    emit({
      type: "event",
      event: { type: "run_end", result: { nextState: { sessionId: "commandcode-session-1" } } },
    });
    emit({
      type: "result",
      subtype: unfinished ? "max_turns" : "success",
      sessionId: "commandcode-session-1",
      stopReason: unfinished ? "max_turns" : "end_turn",
      usage: { inputTokens: 7, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 0 },
      durationMs: 42,
      finalText: unfinished ? "ran out of turns partway" : "fake commandcode completed",
    });
    // The real CLI exits 0 for a clean run even when the task did not finish.
    process.exit(0);
  });
} else if ([
  "codeneter-success",
  "codeneter-sign-in",
  "codeneter-limit",
  "codeneter-no-result",
  "codeneter-oversized-result",
  "codeneter-oversized-tool",
].includes(process.env.SMOKE_MODE)) {
  let brief = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { brief += chunk; });
  process.stdin.on("end", () => {
    const mode = process.env.SMOKE_MODE;
    if (process.env.SMOKE_ARGS_FILE) fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify({ args, brief, cwd: process.cwd() }));
    const out = [];
    const emit = (value) => out.push(`${JSON.stringify(value)}\n`);
    // One write, and exit only once it drained: a pipe write is asynchronous on macOS,
    // and an oversized event must reach the relay whole. SMOKE_STDOUT_COPY keeps the
    // exact bytes so a test can compare them with events.jsonl.
    const finish = (code) => {
      let text = out.join("");
      if (process.env.SMOKE_NO_TRAILING_NEWLINE) text = text.replace(/\n$/, "");
      if (process.env.SMOKE_STDOUT_COPY) fs.writeFileSync(process.env.SMOKE_STDOUT_COPY, text);
      process.stdout.write(text, () => process.exit(code));
    };
    // Over the relay's 1,048,576-character line limit, with multibyte characters
    // that land on chunk boundaries.
    const oversized = "€x".repeat(600_000);
    const sessionId = "session-1790000000000-fake01";
    if (mode === "codeneter-sign-in") {
      // The real CLI checks its sign-in before anything runs: no init, one failing result.
      emit({ type: "result", ok: false, error: "Not authenticated. Run `codeneter login` first or set CODENETER_AUTH_TOKEN.", errorKind: "sign_in_required" });
      finish(1);
      return;
    }
    emit({ type: "init", sessionId, resumed: args.includes("--resume"), workspaceRoot: process.cwd(), model: "anthropic/fake-model", mode: "agent" });
    emit({ type: "tool_start", toolCallId: "t1", tool: "read_file", args: { target_file: "README.md" } });
    emit({ type: "tool_result", toolCallId: "t1", tool: "read_file", ok: true });
    // Without --auto the CLI refuses a terminal command and the agent carries on.
    emit({ type: "tool_start", toolCallId: "t2", tool: "run_terminal_cmd", args: { command: "npm test" } });
    emit({ type: "tool_result", toolCallId: "t2", tool: "run_terminal_cmd", ok: false, error: "User rejected terminal command" });
    if (mode === "codeneter-oversized-tool") {
      emit({ type: "tool_start", toolCallId: "t3", tool: "read_file", args: { target_file: "big.txt" } });
      emit({ type: "tool_result", toolCallId: "t3", tool: "read_file", ok: true, result: oversized });
    }
    const huge = mode === "codeneter-oversized-result";
    if (huge) {
      // SMOKE_RESULT_SHAPE: ok, failed, unordered (keys out of the CLI's order),
      // after-narration (a short message, then the oversized result), or truncated
      // (that result missing its last 20 characters, exit 0). The real CLI sends a huge
      // final reply as an equally huge assistant message first; the narrated shapes don't.
      const shape = process.env.SMOKE_RESULT_SHAPE || "ok";
      const narrated = shape === "after-narration" || shape === "truncated";
      emit({ type: "assistant_message", text: narrated ? "Still reviewing." : oversized });
      if (shape === "failed") {
        emit({ type: "result", ok: false, error: oversized, sessionId });
        finish(1);
      } else if (shape === "unordered") {
        emit({ type: "result", sessionId, ok: true, response: oversized });
        finish(0);
      } else {
        const result = { type: "result", ok: true, response: oversized, model: "anthropic/fake-model", sessionId };
        if (shape === "truncated") out.push(`${JSON.stringify(result).slice(0, -20)}\n`);
        else emit(result);
        finish(0);
      }
      return;
    }
    emit({ type: "assistant_message", text: "fake codeneter streamed report" });
    if (mode === "codeneter-no-result") {
      finish(0);
      return;
    }
    if (mode === "codeneter-limit") {
      emit({ type: "result", ok: false, model: "anthropic/fake-model", limit: { title: "Usage limit reached", message: "Try again later" }, sessionId });
      finish(1);
      return;
    }
    emit({ type: "result", ok: true, response: "fake codeneter completed", model: "anthropic/fake-model", sessionId });
    finish(0);
  });
} else if ([
  "mcode-success",
  "mcode-limit",
  "mcode-no-completion",
  "mcode-read-only-clean",
  "mcode-read-only-append",
].includes(process.env.SMOKE_MODE)) {
  let brief = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { brief += chunk; });
  process.stdin.on("end", () => {
    const mode = process.env.SMOKE_MODE;
    if (mode === "mcode-read-only-append") {
      fs.appendFileSync(process.env.SMOKE_APPEND_FILE ?? "already-dirty.txt", "appended by fake mcode\n");
    }
    if (process.env.SMOKE_ARGS_FILE) fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify({ args, brief, cwd: process.cwd() }));
    // Every mcode event carries schemaVersion, runId, and sessionId, as the real CLI's do.
    const base = { schemaVersion: 1, runId: "exec_turn_fake", sessionId: "mvs_fake-session", turnId: "turn_fake" };
    const emit = (value) => console.log(JSON.stringify({ ...base, ...value }));
    emit({ type: "exec.started" });
    emit({ type: "item.completed", item: { id: "m1:message", type: "agent_message", content: "fake mcode streamed report" } });
    if (mode === "mcode-no-completion") process.exit(0);
    const limited = mode === "mcode-limit";
    emit({
      type: "exec.completed",
      result: {
        ...base,
        type: "exec.result",
        status: limited ? "limit_exceeded" : "succeeded",
        ...(limited ? {} : { output: "fake mcode completed" }),
        model: { providerId: "minimax", modelId: "Fake-Model", variant: "thinking" },
        usage: { inputTokens: 7, outputTokens: 2, totalTokens: 9 },
        durationMs: 42,
      },
    });
    // The real CLI exits 7 at the step limit.
    process.exit(limited ? 7 : 0);
  });
} else if (process.env.SMOKE_MODE === "copilot-success") {
  fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify(args));
  console.log(JSON.stringify({ type: "assistant.message", data: { content: "working" }, ephemeral: false }));
  console.log(JSON.stringify({ type: "assistant.message", data: { content: "fake copilot completed" }, ephemeral: false }));
  console.log(JSON.stringify({ type: "result", sessionId: "copilot-session-1", exitCode: 0, usage: { codeChanges: { linesAdded: 5, linesRemoved: 2, filesModified: ["src/main.js"] } } }));
  process.exit(0);
} else if (process.env.SMOKE_MODE === "copilot-denied") {
  fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify(args));
  console.log(JSON.stringify({ type: "tool.execution_complete", data: { success: false, error: { message: "Permission denied and could not request permission from user", code: "denied" } } }));
  console.log(JSON.stringify({ type: "result", sessionId: "copilot-session-denied", exitCode: 0, usage: { codeChanges: { linesAdded: 0, linesRemoved: 0, filesModified: [] } } }));
  process.exit(0);
} else if (["cursor-success", "claude-success", "claude-read-only-write", "claude-read-only-clean", "claude-read-only-append", "claude-chunked"].includes(process.env.SMOKE_MODE)) {
  let brief = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { brief += chunk; });
  process.stdin.on("end", async () => {
    const mode = process.env.SMOKE_MODE;
    if (mode === "cursor-success") {
      fs.writeFileSync(process.env.SMOKE_CAPTURE_FILE, JSON.stringify({ args, brief }));
      console.log(JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: "cursor-session-1",
        model: "claude-opus-4-8[context=1m,effort=high,fast=false]",
        permissionMode: args.includes("ask") ? "ask" : args.includes("plan") ? "plan" : "default",
      }));
      console.log(JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: "cursor-session-1",
        result: "fake cursor completed",
        usage: { input_tokens: 11, output_tokens: 4 },
      }));
      return;
    }
    if (mode === "claude-read-only-write") {
      fs.writeFileSync("read-only-violation.txt", "written by fake claude\n");
    }
    if (mode === "claude-read-only-append") {
      fs.appendFileSync(process.env.SMOKE_APPEND_FILE ?? "already-dirty.txt", "appended by fake claude\n");
    }
    if (process.env.SMOKE_CAPTURE_FILE) {
      fs.writeFileSync(process.env.SMOKE_CAPTURE_FILE, JSON.stringify({
        args,
        brief,
        claudeCode: process.env.CLAUDECODE ?? null,
        childSession: process.env.CLAUDE_CODE_CHILD_SESSION ?? null,
      }));
    }
    const permissionMode = mode.startsWith("claude-read-only") ? "plan" : "acceptEdits";
    console.log(JSON.stringify({
      type: "system",
      subtype: "init",
      session_id: "11111111-1111-4111-8111-111111111111",
      permissionMode,
    }));
    const resultEvent = {
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: "11111111-1111-4111-8111-111111111111",
      result: mode === "claude-chunked" ? "café — done ✅" : "fake claude completed",
      num_turns: 3,
      total_cost_usd: 0.0123,
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    if (mode === "claude-chunked") {
      const output = Buffer.from(JSON.stringify(resultEvent));
      for (let i = 0; i < output.length; i += 1) {
        process.stdout.write(output.subarray(i, i + 1));
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      process.stdout.write("\n");
    } else {
      console.log(JSON.stringify(resultEvent));
    }
  });
} else if (["opencode-stall", "opencode-delayed-shutdown", "opencode-steady"].includes(process.env.SMOKE_MODE)) {
  // opencode stall-watchdog modes: opencode-stall emits one event then goes silent without
  // exiting (a live hang); opencode-delayed-shutdown does the same but lingers 2.5s after
  // SIGTERM, keeping the stall poll ticking during a wall-clock kill; opencode-steady keeps
  // emitting past --stall-timeout, then completes.
  const sid = "ses_smoke_opencode_stall";
  const emit = (value) => fs.writeSync(1, `${JSON.stringify(value)}\n`);
  process.stdin.resume();
  process.stdin.on("end", () => {
    emit({ type: "step_start", sessionID: sid, part: { type: "step-start" } });
    const mode = process.env.SMOKE_MODE;
    if (mode === "opencode-delayed-shutdown") {
      // Windows delivers no catchable SIGTERM (taskkill /f), so this lingers on POSIX only.
      process.once("SIGTERM", () => setTimeout(() => process.exit(0), 2500));
      setInterval(() => {}, 1000);
    } else if (mode === "opencode-stall") {
      setInterval(() => {}, 1000);
    } else {
      const tick = setInterval(() => emit({ type: "text", sessionID: sid, part: { id: "prt_1", type: "text", text: "working" } }), 200);
      setTimeout(() => {
        clearInterval(tick);
        emit({ type: "text", sessionID: sid, part: { id: "prt_1", type: "text", text: "fake opencode finished" } });
        process.exit(0);
      }, 2500);
    }
  });
} else if (process.env.SMOKE_MODE === "opencode-success") {
  let brief = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { brief += chunk; });
  process.stdin.on("end", () => {
    const opencodeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith("OPENCODE_")));
    const configDir = opencodeEnv.OPENCODE_CONFIG_DIR;
    const pluginDir = configDir ? require("node:path").join(configDir, "plugins") : null;
    const configPlugins = pluginDir && fs.existsSync(pluginDir)
      ? Object.fromEntries(fs.readdirSync(pluginDir).filter((name) => /\.(?:js|ts)$/.test(name)).sort().map((name) => [name, fs.readFileSync(require("node:path").join(pluginDir, name), "utf8")]))
      : null;
    fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify({ args, brief, opencodeEnv, configPlugins, emptyConfig: configDir ? fs.existsSync(configDir) && fs.readdirSync(configDir).length === 0 : false }));
    const sid = "ses_smoke_opencode";
    const emit = (value) => fs.writeSync(1, `${JSON.stringify(value)}\n`);
    emit({ type: "step_start", sessionID: sid, part: { type: "step-start" } });
    // Streamed updates to one part must replace, not duplicate: the relay keys text by part.id.
    emit({ type: "text", sessionID: sid, part: { id: "prt_1", type: "text", text: "fake opencode" } });
    emit({ type: "text", sessionID: sid, part: { id: "prt_1", type: "text", text: "fake opencode completed" } });
    emit({ type: "text", sessionID: sid, part: { id: "prt_2", type: "text", text: " — second segment" } });
    emit({ type: "step_finish", sessionID: sid, part: { type: "step-finish", cost: 0.001 } });
    emit({ type: "step_finish", sessionID: sid, part: { type: "step-finish", cost: 0.0025 } });
    process.exit(0);
  });
} else if (["opencode-v2-tool-run", "opencode-v2-text-only"].includes(process.env.SMOKE_MODE)) {
  // opencode 2.x event shapes (#147): the final step has no step_finish. A run with one tool
  // call emits two step_start events but one step_finish; a tool-free run emits only text.
  const sid = "ses_smoke_opencode_v2";
  const emit = (value) => fs.writeSync(1, `${JSON.stringify(value)}\n`);
  process.stdin.resume();
  process.stdin.on("end", () => {
    if (process.env.SMOKE_MODE === "opencode-v2-tool-run") {
      emit({ type: "step_start", sessionID: sid, part: { type: "step-start" } });
      emit({ type: "tool_use", sessionID: sid, part: { type: "tool", tool: "read" } });
      emit({ type: "step_finish", sessionID: sid, part: { type: "step-finish", cost: 0.001 } });
      emit({ type: "step_start", sessionID: sid, part: { type: "step-start" } });
    }
    emit({ type: "text", sessionID: sid, part: { id: "prt_1", type: "text", text: "pong" } });
    process.exit(0);
  });
} else if (["muse-success", "muse-unfinished"].includes(process.env.SMOKE_MODE)) {
  if (process.env.SMOKE_ARGS_FILE) fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify(args));
  console.log(JSON.stringify({
    payload_type: "session.run.linked",
    stream: { kind: "session", id: "01a06628-aaaa-bbbb-cccc-ddddeeeeffff" },
    payload: {},
  }));
  if (process.env.SMOKE_MODE === "muse-success") {
    console.log(JSON.stringify({
      payload_type: "run.terminal.completed",
      payload: { kind: "run_terminal", terminal: "completed", text: "fake muse completed" },
    }));
  }
  process.exit(0);
} else if (["devin-success", "devin-error", "devin-auth-fail", "devin-quota"].includes(process.env.SMOKE_MODE)) {
  const argValue = (flag) => {
    const index = args.indexOf(flag);
    return index === -1 ? null : args[index + 1];
  };
  const briefPath = argValue("--prompt-file");
  const brief = briefPath ? fs.readFileSync(briefPath, "utf8") : "";
  if (process.env.SMOKE_ARGS_FILE) {
    fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify({ args, brief, cwd: process.cwd() }));
  }
  if (process.env.SMOKE_CAPTURE_FILE) {
    fs.writeFileSync(process.env.SMOKE_CAPTURE_FILE, JSON.stringify({
      windsurfApiKey: process.env.WINDSURF_API_KEY ?? null,
      smokeSecretToken: process.env.SMOKE_SECRET_TOKEN ?? null,
    }));
  }
  const exportPath = argValue("--export");
  if (exportPath && process.env.SMOKE_MODE === "devin-success") {
    fs.writeFileSync(exportPath, JSON.stringify({ schema_version: "ATIF-v1.7", session_id: "devin-fake-session" }));
  }
  const mode = process.env.SMOKE_MODE;
  if (mode === "devin-success") {
    if (process.env.SMOKE_WRITE_FILE) fs.writeFileSync(process.env.SMOKE_WRITE_FILE, "written by fake devin\n");
    console.log("fake devin completed");
    process.exit(0);
  }
  if (mode === "devin-auth-fail") {
    console.error("not logged in. run `devin auth login` and try again");
    process.exit(1);
  }
  if (mode === "devin-quota") {
    console.error("error: rate limit exceeded (429) — quota exhausted");
    process.exit(1);
  }
  if (mode === "devin-error") {
    console.error("error: the model returned an error");
    process.exit(1);
  }
} else if (process.env.SMOKE_MODE === "devin-abort-flush") {
  // Emits the final report and the ATIF export only when SIGTERM arrives, so the relay's
  // abort grace window is the only chance to capture either (POSIX-only: the abort path
  // needs a catchable SIGTERM).
  if (process.env.SMOKE_PID_FILE) fs.writeFileSync(process.env.SMOKE_PID_FILE, String(process.pid));
  const exportAt = args.indexOf("--export");
  process.on("SIGTERM", () => {
    if (exportAt !== -1 && args[exportAt + 1]) {
      fs.writeFileSync(args[exportAt + 1], JSON.stringify({
        schema_version: "ATIF-v1.7",
        session_id: "devin-shutdown-session",
      }));
    }
    console.log("flushed during shutdown");
    process.exit(0);
  });
  setInterval(() => {}, 1000);
} else if (!process.env.SMOKE_MODE && ((args[0] === "account" && args[1] === "status") || (args[0] === "computer" && args[1] === "models"))) {
  process.exit(1);
} else if ([
  "perplexity-success",
  "perplexity-no-turn-completed",
  "perplexity-turn-failed",
  "perplexity-exit-9",
  "perplexity-exit-5",
  "perplexity-exit-124",
  "perplexity-chunked",
].includes(process.env.SMOKE_MODE)) {
  let brief = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { brief += chunk; });
  process.stdin.on("end", async () => {
    const mode = process.env.SMOKE_MODE;
    if (process.env.SMOKE_ARGS_FILE) {
      fs.writeFileSync(process.env.SMOKE_ARGS_FILE, JSON.stringify({ args, brief, cwd: process.cwd() }));
    }
    if (process.env.SMOKE_WRITE_FILE) {
      fs.writeFileSync(process.env.SMOKE_WRITE_FILE, "written by fake perplexity\n");
    }
    const emit = (value) => console.log(JSON.stringify(value));
    if (mode === "perplexity-exit-9") {
      emit({ schema_version: 1, seq: 1, type: "error", error: "out of computer credits", code: "out_of_credits" });
      process.exit(9);
    }
    const resumed = args.includes("--resume");
    const target = process.env.SMOKE_PPLX_TARGET === "null"
      ? null
      : process.env.SMOKE_PPLX_TARGET !== undefined
        ? process.env.SMOKE_PPLX_TARGET
        : (resumed ? null : "here");
    const targetName = process.env.SMOKE_PPLX_TARGET_NAME || null;
    const deviceId = process.env.SMOKE_PPLX_DEVICE_ID === "null"
      ? null
      : process.env.SMOKE_PPLX_DEVICE_ID !== undefined
        ? process.env.SMOKE_PPLX_DEVICE_ID
        : (resumed ? null : "device-fake-1");
    const startedEvent = {
      schema_version: 1,
      seq: 1,
      type: "session.started",
      thread_id: "pplx-session-1",
      web_url: "https://www.perplexity.ai/computer/tasks/pplx-session-1",
      resumed,
      target,
      target_name: targetName,
      device_id: deviceId,
      incognito: false,
    };
    if (process.env.SMOKE_PPLX_WORKDIR === "__OMIT__") {
      // explicitly omitted
    } else if (process.env.SMOKE_PPLX_WORKDIR !== undefined) {
      startedEvent.working_directory = process.env.SMOKE_PPLX_WORKDIR;
    } else if (!resumed) {
      startedEvent.working_directory = process.cwd();
    }
    emit(startedEvent);
    emit({ schema_version: 1, seq: 2, type: "turn.started", turn_key: "turn-1" });
    if (process.env.SMOKE_PPLX_DIFF_PATH) {
      emit({
        schema_version: 1,
        seq: 3,
        type: "item.completed",
        turn_key: "turn-1",
        item: {
          id: "turn-1/diff:fake#0",
          kind: "diff",
          path: process.env.SMOKE_PPLX_DIFF_PATH,
          lines: [{ kind: "add", text: "edited", new_line: 1 }],
        },
      });
    }
    if (mode === "perplexity-exit-5") {
      emit({ schema_version: 1, seq: 3, type: "turn.awaiting_reply", turn_key: "turn-1", status: "awaiting_reply" });
      emit({ schema_version: 1, seq: 4, type: "error", error: "session asked a question", code: "interaction_required" });
      process.exit(5);
    }
    if (mode === "perplexity-exit-124") {
      emit({ schema_version: 1, seq: 3, type: "error", error: "timed out", code: "timeout" });
      process.exit(124);
    }
    if (mode === "perplexity-turn-failed") {
      emit({
        schema_version: 1,
        seq: 3,
        type: "turn.failed",
        turn_key: "turn-1",
        status: "failed",
        error: { code: "execution_failed", message: "fake turn failure" },
      });
      process.exit(1);
    }
    const answerEvent = {
      schema_version: 1,
      seq: 3,
      type: "item.completed",
      turn_key: "turn-1",
      item: {
        id: "turn-1/answer",
        kind: "answer_markdown",
        markdown: mode === "perplexity-chunked" ? "café — done ✅" : "fake perplexity completed",
      },
    };
    if (mode === "perplexity-chunked") {
      const bytes = Buffer.from(`${JSON.stringify(answerEvent)}\n`, "utf8");
      for (let i = 0; i < bytes.length; i += 1) {
        process.stdout.write(bytes.subarray(i, i + 1));
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      emit({ schema_version: 1, seq: 4, type: "turn.completed", turn_key: "turn-1", status: "completed", privacy_state: "NONE" });
      process.exit(0);
    }
    emit(answerEvent);
    if (mode === "perplexity-no-turn-completed") {
      process.exit(0);
    }
    emit({ schema_version: 1, seq: 4, type: "turn.completed", turn_key: "turn-1", status: "completed", privacy_state: "NONE" });
    process.exit(0);
  });
} else {
  process.stdin.resume();
  const grandProgram = process.env.SMOKE_GRAND_IGNORES_SIGTERM
    ? "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"
    : "setInterval(() => {}, 1000)";
  const grand = require("node:child_process").spawn(process.execPath, ["-e", grandProgram], { stdio: "ignore" });
  fs.writeFileSync(process.env.SMOKE_GRAND_PID_FILE, String(grand.pid));
  fs.writeFileSync(process.env.SMOKE_PID_FILE, String(process.pid)); // written last: its existence means both pid files are readable
  if (process.env.SMOKE_MODE === "abort") {
    process.on("SIGTERM", () => { fs.writeFileSync(process.env.SMOKE_LATE_FILE, "flushed during shutdown"); process.exit(0); });
  } else if (process.env.SMOKE_MODE === "timeout-yield") {
    process.on("SIGTERM", () => process.exit(0)); // the parent complies while the grandchild ignores
  } else {
    process.on("SIGTERM", () => {}); // ignore, so the relay's SIGKILL escalation is what ends it
  }
  setInterval(() => {}, 1000);
}
