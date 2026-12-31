using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
class FakeCli {
  static int Main(string[] args) {
    // Mirrors the .cjs fake: any probe form, and hang/fail selected by the mode's suffix,
    // so a native-binary relay (agy, kimi, qoder, vibe, aider, oz, omp) enters the same preflight matrix.
    var mode = Environment.GetEnvironmentVariable("SMOKE_MODE") ?? "";
    bool versionProbe = Array.IndexOf(args, "--version") >= 0
      || (args.Length > 0 && (args[0] == "version" || args[0] == "changelog"));
    if (versionProbe && mode.EndsWith("-version-hang")) {
      Thread.Sleep(Timeout.Infinite);
      return 1;
    }
    if (versionProbe && mode.EndsWith("-version-fail-silent")) {
      return 7;
    }
    if (versionProbe && mode.EndsWith("-version-fail")) {
      Console.Error.WriteLine("fake version failure");
      return 7;
    }
    var devinPreflightEnvFile = Environment.GetEnvironmentVariable("SMOKE_DEVIN_PREFLIGHT_ENV_FILE");
    if (versionProbe && !String.IsNullOrEmpty(devinPreflightEnvFile)) {
      File.WriteAllText(devinPreflightEnvFile,
        "{\"windsurfApiKey\":" + JsonNullable(Environment.GetEnvironmentVariable("WINDSURF_API_KEY")) +
        ",\"smokeSecretToken\":" + JsonNullable(Environment.GetEnvironmentVariable("SMOKE_SECRET_TOKEN")) + "}");
    }
    if (versionProbe) {
      // Mirrors fake-cli.cjs: relays that gate on the probed CLI version
      // (vibe --plan-only ask vs plan) override the string with SMOKE_VERSION.
      var version = Environment.GetEnvironmentVariable("SMOKE_VERSION");
      Console.WriteLine(String.IsNullOrEmpty(version) ? "fake-cli 0.0.0-smoke" : version);
      return 0;
    }
    if (Environment.GetEnvironmentVariable("SMOKE_MODE") == "capture") {
      File.WriteAllLines(Environment.GetEnvironmentVariable("SMOKE_ARGS_FILE"), args);
      return 0;
    }
    var writeFile = Environment.GetEnvironmentVariable("SMOKE_WRITE_FILE");
    if (!String.IsNullOrEmpty(writeFile)) File.WriteAllText(writeFile, "written by fake cli\n");
    if (mode == "aider-success") {
      File.WriteAllLines(Environment.GetEnvironmentVariable("SMOKE_ARGS_FILE"), args);
      Console.WriteLine("Applied the edit and updated docs to explain OPENAI_API_KEY setup.");
      Console.WriteLine("If OPENAI_API_KEY is not set, the tool exits.");
      Console.WriteLine("Unable to connect without following the documented placeholder key steps.");
      return 0;
    }
    if (mode == "aider-auth-fail") {
      Console.WriteLine("litellm.AuthenticationError: Authentication Error, Invalid API key");
      return 0;
    }
    if (mode == "aider-exit-nonzero") {
      Console.Error.WriteLine("fake aider nonzero exit");
      return 7;
    }
    if (mode == "agy-permission-denied-default" || mode == "agy-permission-denied-strict") {
      var strict = mode == "agy-permission-denied-strict";
      var deniedLogAt = Array.IndexOf(args, "--log-file");
      if (deniedLogAt >= 0) File.WriteAllText(args[deniedLogAt + 1],
        "I1117 cli_setting_manager.go:98] CLI settings initialized: permissions=&{Allow:[] Deny:[] Ask:[]}, toolPermission=" + (strict ? "strict" : "request-review") + "\n" +
        "I1117 printmode.go:208] Print mode: starting (promptLength=42, model=\"\", conversationID=\"\")\n" +
        (strict ? "I1117 manager.go:1730] SetCycleMode called: auto\n" : "") +
        "I1117 tool_confirmation_manager.go:222] Print mode: soft-denying tool confirmation \"Edit\" at step 3\n");
      Console.Error.WriteLine("jetski: no output produced — a tool required the \"write_file\" permission that headless mode cannot prompt for, so it was auto-denied.");
      return 0;
    }
    if (mode == "agy-permission-denied") {
      Console.Error.WriteLine("jetski: no output produced — a tool required the \"write_file\" permission that headless\nmode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow\nin settings.json (e.g. write_file(<target>)). Alternatively, re-run with\n--dangerously-skip-permissions to auto-approve all tools.");
      return 0;
    }
    if (mode == "agy-mcp-soft-deny" || mode == "agy-mcp-soft-deny-connecting") {
      var mcpLogAt = Array.IndexOf(args, "--log-file");
      if (mcpLogAt >= 0) File.WriteAllText(args[mcpLogAt + 1],
        "I1117 cli_setting_manager.go:98] CLI settings initialized: permissions=&{Allow:[] Deny:[] Ask:[]}, toolPermission=request-review\n" +
        "I1117 printmode.go:208] Print mode: starting (promptLength=42, model=\"\", conversationID=\"\")\n" +
        "I1117 manager.go:1730] SetCycleMode called: auto\n" +
        (mode == "agy-mcp-soft-deny-connecting" ? "I1117 mcp.go:80] MCP: 1 server(s) still connecting after 5m0s: browser\n" : "") +
        "I1117 tool_confirmation_manager.go:257] Print mode: soft-denying tool confirmation \"McpTool\" at step 8\n" +
        "I1117 rpcs_backend.go:799] CancelCascadeInvocation requested\n");
      return 1;
    }
    if (mode.StartsWith("agy-abandoned-background")) {
      if (mode == "agy-abandoned-background-edit") {
        File.AppendAllText(Environment.GetEnvironmentVariable("SMOKE_EDIT_FILE"), "dispatch edit\n");
      }
      Console.WriteLine("Waiting for the test run to finish.");
      Console.Error.WriteLine(mode == "agy-abandoned-background-uppercase"
        ? "Terminating 2 Background Task(s) on Exit"
        : "terminating 1 background task(s) on exit");
      return 0;
    }
    if (mode == "agy-analysis" || mode == "agy-mcp-connecting-ok") {
      var argsFile = Environment.GetEnvironmentVariable("SMOKE_ARGS_FILE");
      if (!String.IsNullOrEmpty(argsFile)) File.WriteAllLines(argsFile, args);
      var logAt = Array.IndexOf(args, "--log-file");
      if (logAt >= 0) File.WriteAllText(args[logAt + 1], mode == "agy-mcp-connecting-ok"
        ? "I1117 mcp.go:80] MCP: 1 server(s) still connecting after 5m0s: browser\nfake agy log\n"
        : "fake agy log\n");
      Console.WriteLine("fake agy analysis completed");
      return 0;
    }
    if (mode == "agy-silent-edit") {
      File.AppendAllText(Environment.GetEnvironmentVariable("SMOKE_EDIT_FILE"), "dispatch edit\n");
      return 0;
    }
    if (mode == "agy-silent-noop") return 0;
    if (mode == "agy-stall" || mode == "agy-streaming") {
      var logAt = Array.IndexOf(args, "--log-file");
      var logPath = logAt >= 0 ? args[logAt + 1] : null;
      Action<string> log = (text) => { if (logPath != null) File.AppendAllText(logPath, text); };
      log("I0816 streamGenerateContent\n");
      var editFile = Environment.GetEnvironmentVariable("SMOKE_EDIT_FILE");
      if (!String.IsNullOrEmpty(editFile)) File.AppendAllText(editFile, "dispatch edit\n");
      if (mode == "agy-stall") {
        while (true) { Thread.Sleep(100); log("I0816 fetchAvailableModels\n"); }
      }
      for (int tick = 1; tick <= 24; tick++) {
        Thread.Sleep(125);
        log(tick % 2 == 1 ? "I0816 streamGenerate" : "Content\n");
      }
      Console.WriteLine("fake agy streamed to completion");
      return 0;
    }
    if (Environment.GetEnvironmentVariable("SMOKE_MODE") == "qoder-success") {
      File.WriteAllLines(Environment.GetEnvironmentVariable("SMOKE_ARGS_FILE"), args);
      Console.WriteLine("{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"qoder-session-1\",\"model\":\"performance\",\"permissionMode\":\"auto\"}");
      Console.WriteLine("{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"session_id\":\"qoder-session-1\",\"result\":\"fake qoder completed\",\"usage\":{\"input_tokens\":7,\"output_tokens\":2}}");
      return 0;
    }
    if (Environment.GetEnvironmentVariable("SMOKE_MODE") == "vibe-success") {
      File.WriteAllLines(Environment.GetEnvironmentVariable("SMOKE_ARGS_FILE"), args);
      Console.WriteLine("{\"role\":\"assistant\",\"content\":\"working\"}");
      Console.WriteLine("{\"role\":\"assistant\",\"content\":\"fake vibe completed\"}");
      return 0;
    }
    if (mode == "omp-success" || mode == "omp-error") {
      var brief = Console.In.ReadToEnd() ?? "";
      var failed = mode == "omp-error";
      var argsFile = Environment.GetEnvironmentVariable("SMOKE_ARGS_FILE");
      if (!String.IsNullOrEmpty(argsFile)) {
        var payload = new System.Text.StringBuilder();
        payload.Append("{\"args\":[");
        for (int i = 0; i < args.Length; i++) {
          if (i > 0) payload.Append(",");
          payload.Append(JsonString(args[i]));
        }
        payload.Append("],\"brief\":");
        payload.Append(JsonString(brief));
        payload.Append("}");
        File.WriteAllText(argsFile, payload.ToString());
      }
      Console.WriteLine("{\"type\":\"session\",\"version\":3,\"id\":\"omp-session-1\",\"timestamp\":\"2026-01-01T00:00:00.000Z\"}");
      Console.WriteLine("{\"type\":\"agent_start\"}");
      if (failed) {
        Console.WriteLine("{\"type\":\"message_end\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"fake omp failed\"}],\"provider\":\"google\",\"model\":\"fake-model\",\"usage\":{\"input\":7,\"output\":2},\"stopReason\":\"error\",\"errorMessage\":\"fake provider failure\"}}");
      } else {
        Console.WriteLine("{\"type\":\"message_end\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"fake omp completed\"}],\"provider\":\"google\",\"model\":\"fake-model\",\"usage\":{\"input\":7,\"output\":2},\"stopReason\":\"stop\"}}");
      }
      Console.WriteLine("{\"type\":\"agent_end\",\"messages\":[]}");
      return 0;
    }
    if (mode == "devin-success" || mode == "devin-error" || mode == "devin-auth-fail" || mode == "devin-quota") {
      string brief = "";
      string promptFile = null;
      string exportPath = null;
      for (int i = 0; i < args.Length; i++) {
        if (args[i] == "--prompt-file" && i + 1 < args.Length) { promptFile = args[i + 1]; i++; }
        else if (args[i] == "--export" && i + 1 < args.Length) { exportPath = args[i + 1]; i++; }
      }
      if (promptFile != null && File.Exists(promptFile)) brief = File.ReadAllText(promptFile);
      string argsFile = Environment.GetEnvironmentVariable("SMOKE_ARGS_FILE");
      if (!String.IsNullOrEmpty(argsFile)) {
        var payload = new System.Text.StringBuilder();
        payload.Append("{\"args\":[");
        for (int i = 0; i < args.Length; i++) {
          if (i > 0) payload.Append(",");
          payload.Append(JsonString(args[i]));
        }
        payload.Append("],\"brief\":");
        payload.Append(JsonString(brief));
        payload.Append(",\"cwd\":");
        payload.Append(JsonString(Directory.GetCurrentDirectory()));
        payload.Append("}");
        File.WriteAllText(argsFile, payload.ToString());
      }
      string captureFile = Environment.GetEnvironmentVariable("SMOKE_CAPTURE_FILE");
      if (!String.IsNullOrEmpty(captureFile)) {
        File.WriteAllText(captureFile,
          "{\"windsurfApiKey\":" + JsonNullable(Environment.GetEnvironmentVariable("WINDSURF_API_KEY")) +
          ",\"smokeSecretToken\":" + JsonNullable(Environment.GetEnvironmentVariable("SMOKE_SECRET_TOKEN")) + "}");
      }
      if (exportPath != null && mode == "devin-success") {
        File.WriteAllText(exportPath, "{\"schema_version\":\"ATIF-v1.7\",\"session_id\":\"devin-fake-session\"}");
      }
      if (mode == "devin-success") {
        Console.WriteLine("fake devin completed");
        return 0;
      }
      if (mode == "devin-auth-fail") { Console.Error.WriteLine("not logged in. run `devin auth login` and try again"); return 1; }
      if (mode == "devin-quota") { Console.Error.WriteLine("error: rate limit exceeded (429) — quota exhausted"); return 1; }
      if (mode == "devin-error") { Console.Error.WriteLine("error: the model returned an error"); return 1; }
      return 1;
    }
    if (mode == "muse-success" || mode == "muse-unfinished") {
      var argsFile = Environment.GetEnvironmentVariable("SMOKE_ARGS_FILE");
      if (!String.IsNullOrEmpty(argsFile)) File.WriteAllLines(argsFile, args);
      Console.WriteLine("{\"payload_type\":\"session.run.linked\",\"stream\":{\"kind\":\"session\",\"id\":\"01a06628-aaaa-bbbb-cccc-ddddeeeeffff\"},\"payload\":{}}");
      if (mode == "muse-success") {
        Console.WriteLine("{\"payload_type\":\"run.terminal.completed\",\"payload\":{\"kind\":\"run_terminal\",\"terminal\":\"completed\",\"text\":\"fake muse completed\"}}");
      }
      return 0;
    }
    if (mode == "muse-stderr-flood") {
      for (int i = 1; i <= 20000; i++) Console.Error.Write("diagnostic " + i + "\n");
      Console.Error.Write("fatal: last diagnostic\n");
      return 7;
    }
    if (mode == "" && args.Length >= 2 && ((args[0] == "account" && args[1] == "status") || (args[0] == "computer" && args[1] == "models"))) {
      return 1;
    }
    if (mode == "perplexity-success" || mode == "perplexity-no-turn-completed" || mode == "perplexity-turn-failed" || mode == "perplexity-exit-9" || mode == "perplexity-exit-5" || mode == "perplexity-exit-124" || mode == "perplexity-chunked") {
      string brief = Console.In.ReadToEnd();
      string argsFile = Environment.GetEnvironmentVariable("SMOKE_ARGS_FILE");
      if (!String.IsNullOrEmpty(argsFile)) {
        var payload = new System.Text.StringBuilder();
        payload.Append("{\"args\":[");
        for (int i = 0; i < args.Length; i++) {
          if (i > 0) payload.Append(",");
          payload.Append(JsonString(args[i]));
        }
        payload.Append("],\"brief\":");
        payload.Append(JsonString(brief));
        payload.Append(",\"cwd\":");
        payload.Append(JsonString(Directory.GetCurrentDirectory()));
        payload.Append("}");
        File.WriteAllText(argsFile, payload.ToString());
      }
      var stdout = Console.OpenStandardOutput();
      Action<string> writeUtf8Line = (line) => {
        var bytes = System.Text.Encoding.UTF8.GetBytes(line + "\n");
        stdout.Write(bytes, 0, bytes.Length);
        stdout.Flush();
      };
      if (mode == "perplexity-exit-9") {
        writeUtf8Line("{\"schema_version\":1,\"seq\":1,\"type\":\"error\",\"error\":\"out of computer credits\",\"code\":\"out_of_credits\"}");
        return 9;
      }
      bool resumedBool = Array.IndexOf(args, "--resume") >= 0;
      var resumed = resumedBool ? "true" : "false";
      var envTarget = Environment.GetEnvironmentVariable("SMOKE_PPLX_TARGET");
      string target = envTarget == "null" ? null : (envTarget != null ? envTarget : (resumedBool ? null : "here"));
      var targetName = Environment.GetEnvironmentVariable("SMOKE_PPLX_TARGET_NAME");
      if (String.IsNullOrEmpty(targetName)) targetName = null;
      var envDeviceId = Environment.GetEnvironmentVariable("SMOKE_PPLX_DEVICE_ID");
      string deviceId = envDeviceId == "null" ? null : (envDeviceId != null ? envDeviceId : (resumedBool ? null : "device-fake-1"));
      var envWorkdir = Environment.GetEnvironmentVariable("SMOKE_PPLX_WORKDIR");
      string workdirField = "";
      if (envWorkdir == "__OMIT__") {
        workdirField = "";
      } else if (envWorkdir != null) {
        workdirField = ",\"working_directory\":" + JsonString(envWorkdir);
      } else if (!resumedBool) {
        workdirField = ",\"working_directory\":" + JsonString(Directory.GetCurrentDirectory());
      }
      writeUtf8Line("{\"schema_version\":1,\"seq\":1,\"type\":\"session.started\",\"thread_id\":\"pplx-session-1\",\"web_url\":\"https://www.perplexity.ai/computer/tasks/pplx-session-1\",\"resumed\":" + resumed + ",\"target\":" + JsonNullable(target) + ",\"target_name\":" + JsonNullable(targetName) + ",\"device_id\":" + JsonNullable(deviceId) + ",\"incognito\":false" + workdirField + "}");
      writeUtf8Line("{\"schema_version\":1,\"seq\":2,\"type\":\"turn.started\",\"turn_key\":\"turn-1\"}");
      var diffPath = Environment.GetEnvironmentVariable("SMOKE_PPLX_DIFF_PATH");
      if (!String.IsNullOrEmpty(diffPath)) {
        writeUtf8Line("{\"schema_version\":1,\"seq\":3,\"type\":\"item.completed\",\"turn_key\":\"turn-1\",\"item\":{\"id\":\"turn-1/diff:fake#0\",\"kind\":\"diff\",\"path\":" + JsonString(diffPath) + ",\"lines\":[{\"kind\":\"add\",\"text\":\"edited\",\"new_line\":1}]}}");
      }
      if (mode == "perplexity-exit-5") {
        writeUtf8Line("{\"schema_version\":1,\"seq\":3,\"type\":\"turn.awaiting_reply\",\"turn_key\":\"turn-1\",\"status\":\"awaiting_reply\"}");
        writeUtf8Line("{\"schema_version\":1,\"seq\":4,\"type\":\"error\",\"error\":\"session asked a question\",\"code\":\"interaction_required\"}");
        return 5;
      }
      if (mode == "perplexity-exit-124") {
        writeUtf8Line("{\"schema_version\":1,\"seq\":3,\"type\":\"error\",\"error\":\"timed out\",\"code\":\"timeout\"}");
        return 124;
      }
      if (mode == "perplexity-turn-failed") {
        writeUtf8Line("{\"schema_version\":1,\"seq\":3,\"type\":\"turn.failed\",\"turn_key\":\"turn-1\",\"status\":\"failed\",\"error\":{\"code\":\"execution_failed\",\"message\":\"fake turn failure\"}}");
        return 1;
      }
      if (mode == "perplexity-chunked") {
        var msg = "{\"schema_version\":1,\"seq\":3,\"type\":\"item.completed\",\"turn_key\":\"turn-1\",\"item\":{\"id\":\"turn-1/answer\",\"kind\":\"answer_markdown\",\"markdown\":\"caf\u00e9 \u2014 done \u2705\"}}\n";
        var bytes = System.Text.Encoding.UTF8.GetBytes(msg);
        for (int i = 0; i < bytes.Length; i++) {
          stdout.Write(bytes, i, 1);
          stdout.Flush();
        }
        writeUtf8Line("{\"schema_version\":1,\"seq\":4,\"type\":\"turn.completed\",\"turn_key\":\"turn-1\",\"status\":\"completed\",\"privacy_state\":\"NONE\"}");
        return 0;
      }
      writeUtf8Line("{\"schema_version\":1,\"seq\":3,\"type\":\"item.completed\",\"turn_key\":\"turn-1\",\"item\":{\"id\":\"turn-1/answer\",\"kind\":\"answer_markdown\",\"markdown\":\"fake perplexity completed\"}}");
      if (mode == "perplexity-no-turn-completed") {
        return 0;
      }
      writeUtf8Line("{\"schema_version\":1,\"seq\":4,\"type\":\"turn.completed\",\"turn_key\":\"turn-1\",\"status\":\"completed\",\"privacy_state\":\"NONE\"}");
      return 0;
    }
    if (mode == "orphan-holds-stdio") {
      var logAt = Array.IndexOf(args, "--log-file");
      if (logAt >= 0) File.WriteAllText(args[logAt + 1], "fake agy log\n");
      Console.WriteLine("fake implementer completed");
      var outAt = Array.IndexOf(args, "-o");
      if (outAt >= 0) File.WriteAllText(args[outAt + 1].Trim('"'), "fake codex completed\n");
      var delayMs = 0;
      int.TryParse(Environment.GetEnvironmentVariable("SMOKE_ORPHAN_EXIT_DELAY_MS") ?? "0", out delayMs);
      var orphanPsi = new ProcessStartInfo {
        FileName = Environment.GetEnvironmentVariable("SMOKE_NODE") ?? "node",
        Arguments = "-e setTimeout(()=>{},60000)",
        UseShellExecute = false,
      };
      var orphan = Process.Start(orphanPsi);
      var orphanPidFile = Environment.GetEnvironmentVariable("SMOKE_GRAND_PID_FILE");
      if (!String.IsNullOrEmpty(orphanPidFile) && orphan != null) File.WriteAllText(orphanPidFile, orphan.Id.ToString());
      if (delayMs > 0) Thread.Sleep(delayMs);
      return 0;
    }
    var psi = new ProcessStartInfo {
      FileName = Environment.GetEnvironmentVariable("SMOKE_NODE"),
      Arguments = "-e setInterval(()=>{},1000)",
      UseShellExecute = false,
    };
    var grand = Process.Start(psi);
    File.WriteAllText(Environment.GetEnvironmentVariable("SMOKE_GRAND_PID_FILE"), grand.Id.ToString());
    File.WriteAllText(Environment.GetEnvironmentVariable("SMOKE_PID_FILE"), Process.GetCurrentProcess().Id.ToString());
    Thread.Sleep(Timeout.Infinite);
    return 0;
  }
  static string JsonString(string s) {
    if (s == null) s = "";
    return "\"" + s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", "\\r").Replace("\n", "\\n") + "\"";
  }
  static string JsonNullable(string s) {
    return s == null ? "null" : JsonString(s);
  }
}
