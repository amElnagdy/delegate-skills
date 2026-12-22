import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// trae-delegate relays a brief to `traecli exec` and writes result.json on completion.
// The relay feeds the brief on stdin and takes the final report from `-o final.txt`,
// so the shared `capture` fake mode (writes args to SMOKE_ARGS_FILE, exits 0, writes
// no report file) is enough to drive the launch-argument and out-dir contracts here.

export async function runTrae(h) {
  // A space-containing --output-schema path must survive the shell:true serialization
  // the relay uses on win32 to resolve the traecli.cmd shim. On Windows the compiled
  // fake receives it as one intact argument; POSIX never serializes through a shell.
  if (h.WIN) {
    const workDir = h.freshRepo("work-schema-space-trae");
    const outDir = join(h.scratch, "out-schema-space-trae");
    const argsFile = join(h.scratch, "args-schema-space-trae");
    const schemaPath = join(h.scratch, "schema with space.json");
    const run = spawnSync(process.execPath, [
      h.relayPath("trae"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
      "--output-schema", schemaPath,
    ], { env: { ...h.baseEnv, SMOKE_MODE: "capture", SMOKE_ARGS_FILE: argsFile }, encoding: "utf8" });
    const args = existsSync(argsFile) ? JSON.parse(readFileSync(argsFile, "utf8")) : [];
    const at = args.indexOf("--output-schema");
    h.check("trae windows: a space-containing --output-schema arrives as one intact arg",
      run.status === 0 && at !== -1 && args[at + 1] === schemaPath);
  }

  // A reused --out-dir with a valid prior result.json retires the stale terminal
  // artifacts before dispatch, so a poller never reads the preceding run's final.txt.
  {
    const workDir = h.freshRepo("work-reuse-trae");
    const outDir = join(h.scratch, "out-reuse-trae");
    mkdirSync(outDir);
    const staleFinal = join(outDir, "final.txt");
    writeFileSync(staleFinal, "previous run's report\n");
    writeFileSync(join(outDir, "result.json"),
      JSON.stringify({ schema: "delegate-relay.result.v1", status: "completed" }));
    const run = spawnSync(process.execPath, [
      h.relayPath("trae"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
    ], { env: { ...h.baseEnv, SMOKE_MODE: "capture", SMOKE_ARGS_FILE: join(h.scratch, "args-reuse-trae") }, encoding: "utf8" });
    h.check("trae reuse: relay exits zero", run.status === 0);
    h.check("trae reuse: the stale final.txt is retired before dispatch", !existsSync(staleFinal));
    const value = existsSync(join(outDir, "result.json")) ? h.result(outDir) : {};
    h.check("trae reuse: the fresh result does not inherit the stale final.txt",
      value.status === "completed" && value.finalPath === null);
  }

  // Artifacts without a valid prior result.json are refused untouched, rather than
  // clobbering a file the relay does not own.
  {
    const workDir = h.freshRepo("work-foreign-trae");
    const outDir = join(h.scratch, "out-foreign-trae");
    mkdirSync(outDir);
    const foreignFinal = join(outDir, "final.txt");
    writeFileSync(foreignFinal, "do not clobber\n");
    const run = spawnSync(process.execPath, [
      h.relayPath("trae"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
    ], { env: { ...h.baseEnv, SMOKE_MODE: "capture" }, encoding: "utf8" });
    h.check("trae foreign: artifacts without a prior result are refused before dispatch",
      run.status === 2 &&
      /prior delegate-relay\.result\.v1/.test(run.stderr) &&
      readFileSync(foreignFinal, "utf8") === "do not clobber\n" &&
      !existsSync(join(outDir, "result.json")));
  }

  // A schema path carrying a quote or newline is rejected at parse time: it would
  // otherwise break the win32 quoting and reach cmd.exe as multiple tokens.
  {
    const workDir = h.freshRepo("work-schema-unsafe-trae");
    const outDir = join(h.scratch, "out-schema-unsafe-trae");
    const run = spawnSync(process.execPath, [
      h.relayPath("trae"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir,
      "--output-schema", "schema\"evil.json",
    ], { env: { ...h.baseEnv, SMOKE_MODE: "capture" }, encoding: "utf8" });
    h.check("trae unsafe schema: a quote is rejected before dispatch",
      run.status === 2 && /--output-schema must not contain quotes/.test(run.stderr));
  }
}
