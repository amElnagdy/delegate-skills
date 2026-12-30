import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { join, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { SKILLS, WIN, binaryName } from "./constants.mjs";

const harnessDir = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(harnessDir, "..", "fixtures");

export function installShim(h) {
  const shimDir = join(h.scratch, "shim");
  mkdirSync(shimDir);
  copyFileSync(join(fixturesDir, "fake-cli.cjs"), join(shimDir, "fake-cli.cjs"));

  if (WIN) {
    for (const skill of ["claude", "cline", "codex", "opencode", "grok", "cursor", "pi", "copilot", "zcode", "commandcode", "mcode", "trae", "codeneter"]) {
      writeFileSync(join(shimDir, `${binaryName(skill)}.cmd`), `@node "%~dp0fake-cli.cjs" %*\r\n`);
    }
    const windir = process.env.WINDIR || "C:\\Windows";
    const csc = [
      join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
      join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
    ].find((p) => existsSync(p));
    h.check("windows: the in-box C# compiler exists (builds the native fake for agy/kimi/muse/qoder/vibe/aider/oz/omp/devin/perplexity)", Boolean(csc));
    if (csc) {
      const csFile = join(shimDir, "fake-cli.cs");
      copyFileSync(join(fixturesDir, "fake-cli.cs"), csFile);
      const compiled = spawnSync(csc, ["/nologo", `/out:${join(shimDir, "kimi.exe")}`, csFile], { encoding: "utf8" });
      h.check("windows: the native fake compiled", compiled.status === 0);
      if (compiled.status === 0) {
        copyFileSync(join(shimDir, "kimi.exe"), join(shimDir, "agy.exe"));
        copyFileSync(join(shimDir, "kimi.exe"), join(shimDir, "qodercli.exe"));
        copyFileSync(join(shimDir, "kimi.exe"), join(shimDir, "vibe.exe"));
        // aider's pip install puts a native aider.exe in Scripts, and the relay spawns it
        // without a shell, so a .cmd shim would never be found the way the real one is.
        copyFileSync(join(shimDir, "kimi.exe"), join(shimDir, "aider.exe"));
        copyFileSync(join(shimDir, "kimi.exe"), join(shimDir, "oz.exe"));
        copyFileSync(join(shimDir, "kimi.exe"), join(shimDir, "omp.exe"));
        copyFileSync(join(shimDir, "kimi.exe"), join(shimDir, "muse.exe"));
        copyFileSync(join(shimDir, "kimi.exe"), join(shimDir, "devin.exe"));
        copyFileSync(join(shimDir, "kimi.exe"), join(shimDir, "perplexity.exe"));
      } else {
        console.error(`${compiled.stdout ?? ""}${compiled.stderr ?? ""}`);
      }
    }
  } else {
    for (const skill of SKILLS) {
      const shim = join(shimDir, binaryName(skill));
      writeFileSync(shim, `#!/bin/sh\nexec node "$(dirname "$0")/fake-cli.cjs" "$@"\n`);
      chmodSync(shim, 0o755);
    }
  }

  h.briefPath = join(h.scratch, "brief.txt");
  writeFileSync(h.briefPath, "smoke brief: run until killed.");
  // Pin POSIX to the fake because an unrelated `cmd` may exist on the host. Windows
  // intentionally uses the `cmdc.cmd` shim on PATH, matching the npm install.
  h.baseEnv = {
    ...process.env,
    PATH: shimDir + delimiter + process.env.PATH,
    SMOKE_NODE: process.execPath,
    COMMANDCODE_BIN: WIN ? "" : join(shimDir, "cmd"),
    // The shim on PATH stands in for mcode; a host MCODE_CLI would otherwise win over it.
    MCODE_CLI: "",
  };

  const slowWriteHook = join(h.scratch, "slow-result-write.cjs");
  copyFileSync(join(fixturesDir, "slow-result-write.cjs"), slowWriteHook);
  h.slowWriteNodeOptions = [process.env.NODE_OPTIONS, `--require=${JSON.stringify(slowWriteHook.replaceAll("\\", "/"))}`]
    .filter(Boolean)
    .join(" ");
}
