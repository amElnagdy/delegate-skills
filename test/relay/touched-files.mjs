import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

// gitTouchedFiles is byte-identical in every relay (relay-parity.mjs), so one relay covers them all.
export function runTouchedFiles(h) {
  const workDir = h.freshRepo("work-touched-files");
  const git = (...args) => spawnSync("git", ["-C", workDir, "-c", "user.name=smoke", "-c", "user.email=smoke@example.com", ...args], { encoding: "utf8" });
  const write = (name, text) => writeFileSync(join(workDir, name), text);
  // copy detection is off by default, so ask for it to cover the two-field copy record too
  git("config", "status.renames", "copies");
  write("old name.txt", "renamed\n");
  write("source.txt", "one\ntwo\nthree\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  git("mv", "old name.txt", "নতুন নাম.txt");
  write("copy.txt", "one\ntwo\nthree\n");
  write("source.txt", "one\ntwo\nthree\nfour\n");
  git("add", "-A");
  write("রিপোর্ট.md", "");
  // Windows file names cannot hold a line break
  if (!h.WIN) write("line\nbreak.txt", "");

  const outDir = join(h.scratch, "out-touched-files");
  spawnSync(process.execPath,
    [h.relayPath("codex"), "--brief", h.briefPath, "--cd", workDir, "--out-dir", outDir],
    { env: { ...h.baseEnv, SMOKE_MODE: "capture", SMOKE_ARGS_FILE: join(h.scratch, "args-touched-files") }, encoding: "utf8" });

  const expected = [
    "C  source.txt -> copy.txt",
    "M  source.txt",
    "R  old name.txt -> নতুন নাম.txt",
    "?? রিপোর্ট.md",
    ...(h.WIN ? [] : ["?? line\nbreak.txt"]),
  ];
  h.check("touchedFiles: names are unquoted, and renames and copies keep their origin",
    JSON.stringify(h.result(outDir).touchedFiles?.toSorted()) === JSON.stringify(expected.toSorted()));
}
