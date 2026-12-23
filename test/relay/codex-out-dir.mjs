import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual as equal } from "node:util";

const artifacts = ["brief.txt", "events.jsonl", "final.txt", "result.json", "stderr.txt"];
const events = '{"type":"thread.started","thread_id":"thread-gated"}\n{"type":"turn.completed"}\n';
const read = (file) => existsSync(file) ? readFileSync(file, "utf8") : null;
const names = (dir) => readdirSync(dir).sort();
const snapshot = (dir) => Object.fromEntries(names(dir).map((name) => [name, readFileSync(join(dir, name))]));
const result = (dir) => {
  try { return JSON.parse(read(join(dir, "result.json"))); } catch { return null; }
};

export async function runCodexOutDir(h) {
  const root = join(h.scratch, "codex-out-dir");
  mkdirSync(root);
  function preload(file) {
    const path = join(root, file);
    copyFileSync(join(h.testDir, "fixtures", file), path);
    return [h.baseEnv.NODE_OPTIONS, "--require=" + JSON.stringify(path.replaceAll("\\", "/"))].filter(Boolean).join(" ");
  }
  const claim = preload("claim-gate.cjs");
  const clock = preload("fixed-clock.cjs");
  function fixture(name, { out, brief = "brief " + name, mode = "capture", extra = {}, flags = [], useDefault = false } = {}) {
    const dir = join(root, name);
    mkdirSync(dir);
    const capture = join(dir, "args.json");
    const pid = join(dir, "preflight.pid");
    const input = join(dir, "input.txt");
    writeFileSync(input, brief);
    out ??= join(dir, "run");
    const argv = [h.relayPath("codex"), "--brief", input, "--cd", root, ...flags];
    if (!useDefault) argv.push("--out-dir", out);
    const env = { ...h.baseEnv, SMOKE_MODE: mode, SMOKE_ARGS_FILE: capture, SMOKE_PREFLIGHT_PID_FILE: pid, ...extra };
    return { dir, out, brief, capture, pid, argv, env };
  }
  const sync = (f) => spawnSync(process.execPath, f.argv, { env: f.env, encoding: "utf8", timeout: 30_000 });
  function start(f) {
    const child = spawn(process.execPath, f.argv, { env: f.env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (data) => { stderr += data; });
    const done = new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (status) => resolve({ status, stderr }));
    });
    return { child, done };
  }
  const check = (name, ok) => h.check("out-dir: " + name, ok);
  function markers(label, f, started) {
    check(label + " preflight", existsSync(f.pid) === started);
    check(label + " dispatch", existsSync(f.capture) === started);
  }
  async function atGate(name, children, reached) {
    const ready = await h.until(reached, 10_000);
    check(name + ": fixture reached its gate", ready);
    if (!ready) {
      for (const { child } of children) child.kill();
      await Promise.all(children.map(({ done }) => done));
    }
    return ready;
  }

  for (const name of ["notes.md", ".gitkeep", ...artifacts]) {
    const f = fixture("seed-" + name);
    mkdirSync(f.out);
    writeFileSync(join(f.out, name), "user data\n");
    const before = snapshot(f.out);
    const r = sync(f);
    check("seeded " + name, r.status === 2 && r.stderr.includes(f.out) && r.stderr.includes("not empty")
      && equal(before, snapshot(f.out)));
    markers("seeded " + name, f, false);
  }
  const first = fixture("finished", { mode: "codex-gated-final", extra: { SMOKE_FINAL_TEXT: "first" } });
  const finished = sync(first);
  const firstResult = result(first.out);
  check("finished run", finished.status === 0 && equal(names(first.out), artifacts)
    && firstResult?.finalMessage === "first" && firstResult?.threadId === "thread-gated"
    && read(join(first.out, "events.jsonl")) === events);
  check("finished result paths", finished.status === 0 && firstResult?.schema === "delegate-relay.result.v1"
    && firstResult.workdir === root && firstResult.briefPath === join(first.out, "brief.txt")
    && firstResult.eventsPath === join(first.out, "events.jsonl") && firstResult.finalPath === join(first.out, "final.txt")
    && firstResult.stderrPath === join(first.out, "stderr.txt"));
  const second = fixture("reuse", { out: first.out, mode: "codex-gated-final", extra: { SMOKE_FINAL_TEXT: "second" } });
  if (existsSync(first.out)) {
    const before = snapshot(first.out);
    check("refuse finished run", sync(second).status === 2 && equal(snapshot(first.out), before));
  } else {
    check("refuse finished run", false);
  }
  markers("refuse finished run", second, false);

  const empty = fixture("empty");
  mkdirSync(empty.out);
  check("empty folder", sync(empty).status === 0 && equal(names(empty.out), artifacts.filter((v) => v !== "final.txt")));
  markers("empty folder", empty, true);
  const nested = fixture("nested", { out: join(root, "a", "b", "c") });
  check("missing nested folder", sync(nested).status === 0 && result(nested.out)?.status === "completed");
  const file = fixture("regular-file");
  writeFileSync(file.out, "user data\n");
  const regular = sync(file);
  check("regular file", regular.status === 2 && regular.stderr.startsWith("relay:") && regular.stderr.includes(file.out)
    && !/\n\s+at /.test(regular.stderr) && read(file.out) === "user data\n");
  markers("regular file", file, false);

  const gate = join(root, "race-gate");
  const shared = join(root, "race-output");
  mkdirSync(gate);
  mkdirSync(shared);
  const racers = ["A", "B"].map((id) => fixture("race-" + id, {
    out: shared, brief: "brief " + id, mode: "codex-gated-final",
    extra: { NODE_OPTIONS: claim, SMOKE_GATE_DIR: gate, SMOKE_FINAL_TEXT: "final " + id },
  }));
  const children = racers.map(start);
  const readyFiles = (dir) => names(dir).filter((name) => /^ready-\d+$/.test(name));
  const ready = await atGate("race", children, () => readyFiles(gate).length === 2);
  if (ready) writeFileSync(join(gate, "go"), "");
  const exits = await Promise.all(children.map(({ done }) => done));
  const claimedOnce = ready && equal(exits.map((r) => r.status).sort(), [0, 2]);
  const winner = claimedOnce ? exits.findIndex(({ status }) => status === 0) : -1;
  const loser = claimedOnce ? exits.findIndex(({ status }) => status === 2) : -1;
  check("race exits and diagnostic", claimedOnce
    && exits[loser].stderr.includes("claimed by another relay run"));
  check("race winner owns artifacts", ready && winner >= 0 && read(join(shared, "brief.txt")) === racers[winner].brief
    && read(join(shared, "final.txt")) === racers[winner].env.SMOKE_FINAL_TEXT + "\n"
    && result(shared)?.status === "completed" && equal(names(shared), artifacts));
  for (const [label, i, started] of [["winner", winner, true], ["loser", loser, false]]) {
    if (ready && i >= 0) markers("race " + label, racers[i], started);
    else {
      check("race " + label + " preflight", false);
      check("race " + label + " dispatch", false);
    }
  }

  for (const name of ["result.json", "final.txt", "result temp", "notes.md", "brief.txt"]) {
    const gate = join(root, "gate-" + name);
    mkdirSync(gate);
    const f = fixture("plant-" + name, { extra: { NODE_OPTIONS: claim, SMOKE_GATE_DIR: gate } });
    mkdirSync(f.out);
    const child = start(f);
    const ready = await atGate("plant " + name, [child], () => readyFiles(gate).length === 1);
    let planted = name;
    if (ready) {
      const pid = readyFiles(gate)[0].slice("ready-".length);
      if (name === "result temp") planted = "result.json." + pid + ".tmp";
      writeFileSync(join(f.out, planted), "foreign\n", { flag: "wx" });
      writeFileSync(join(gate, "go"), "");
    }
    const r = await child.done;
    const brief = planted === "brief.txt";
    check("plant " + name, ready && r.status === 2
      && (brief ? r.stderr.includes("claimed by another relay run") : r.stderr.includes("changed while it was being claimed")
        && r.stderr.includes("(found: " + planted + ")"))
      && equal(names(f.out), brief ? ["brief.txt"] : ["brief.txt", planted].sort())
      && read(join(f.out, planted)) === "foreign\n" && (brief || read(join(f.out, "brief.txt")) === f.brief));
    if (ready) markers("plant " + name, f, false);
    else {
      check("plant " + name + " preflight", false);
      check("plant " + name + " dispatch", false);
    }
  }

  for (const [name, nth] of [["initial read failure", "1"], ["re-check read failure", "2"]]) {
    const f = fixture(name, { extra: { NODE_OPTIONS: claim, SMOKE_READDIR_FAIL: nth } });
    mkdirSync(f.out);
    f.env.SMOKE_READDIR_FAIL_DIR = f.out;
    const r = sync(f);
    check(name + " diagnostic", r.status === 2 && r.stderr.startsWith("relay:") && r.stderr.includes(f.out)
      && r.stderr.includes("EACCES") && !/\n\s+at /.test(r.stderr) && (nth === "1" || r.stderr.includes("left in place")));
    check(name + " retained files", nth === "1" ? equal(names(f.out), [])
      : equal(names(f.out), ["brief.txt"]) && read(join(f.out, "brief.txt")) === f.brief);
    markers(name, f, false);
  }

  for (const [name, hook, fragments, forbidden, remaining] of [
    ["brief failure", "SMOKE_BRIEF_WRITE_FAIL", ["could not write brief.txt", "ENOSPC", "may remain"], "claimed by another relay run", ["brief.txt"]],
    ["first log failure", "SMOKE_EVENTS_OPEN_FAIL", ["could not create events.jsonl", "EACCES", "already created (brief.txt)", "left in place"], "stderr.txt", ["brief.txt"]],
    ["partial claim", "SMOKE_PLANT_STDERR_ON_EVENTS_OPEN", ["stderr.txt", "EEXIST", "already created (brief.txt, events.jsonl)", "left in place"], null,
      ["brief.txt", "events.jsonl", "stderr.txt"]],
  ]) {
    const f = fixture(name, { extra: { NODE_OPTIONS: claim, [hook]: "1" } });
    mkdirSync(f.out);
    const r = sync(f);
    check(name + " diagnostic", r.status === 2 && r.stderr.includes(f.out) && fragments.every((v) => r.stderr.includes(v))
      && (!forbidden || !r.stderr.includes(forbidden)) && !/\n\s+at /.test(r.stderr));
    check(name + " retained files", equal(names(f.out), remaining)
      && read(join(f.out, "brief.txt")) === (name === "brief failure" ? "" : f.brief)
      && (name !== "partial claim" || (read(join(f.out, "events.jsonl")) === "" && read(join(f.out, "stderr.txt")) === "foreign\n")));
    markers(name, f, false);
    const retry = fixture(name + " retry", { out: f.out });
    const before = snapshot(f.out);
    check(name + " retry", sync(retry).status === 2 && equal(before, snapshot(f.out)));
    markers(name + " retry", retry, false);
  }

  const rotate = fixture("descriptor", { mode: "codex-gated-final" });
  rotate.env.SMOKE_READY_FILE = join(rotate.dir, "ready");
  rotate.env.SMOKE_RELEASE_FILE = join(rotate.dir, "release");
  const child = start(rotate);
  // The fake signals readiness after writing to its pipe. Wait for the relay to log those bytes before taking a snapshot.
  const rotateReady = await atGate("descriptor", [child], () => existsSync(rotate.env.SMOKE_READY_FILE)
    && read(join(rotate.out, "stderr.txt")) === "gated: before release\n");
  if (rotateReady) {
    const resume = fixture("descriptor resume", { out: rotate.out, flags: ["--session", "thread-abc"] });
    const before = snapshot(rotate.out);
    const r = sync(resume);
    check("descriptor resume", r.status === 2 && r.stderr.includes("not empty") && equal(snapshot(rotate.out), before));
    markers("descriptor resume", resume, false);
  } else {
    check("descriptor resume", false);
    check("descriptor resume preflight", false);
    check("descriptor resume dispatch", false);
  }
  let rotated = false;
  if (rotateReady) {
    try {
      for (const [from, to] of [["events.jsonl", "events.moved"], ["stderr.txt", "stderr.moved"]]) {
        renameSync(join(rotate.out, from), join(rotate.out, to));
        writeFileSync(join(rotate.out, from), "foreign\n", { flag: "wx" });
      }
      rotated = true;
    } catch (error) {
      console.error("descriptor fixture could not rotate logs", error.message);
    } finally {
      writeFileSync(rotate.env.SMOKE_RELEASE_FILE, "");
    }
  }
  const closed = await child.done;
  check("descriptor events", rotated && closed.status === 0 && read(join(rotate.out, "events.jsonl")) === "foreign\n"
    && read(join(rotate.out, "events.moved")) === events);
  check("descriptor stderr", rotated && closed.status === 0 && read(join(rotate.out, "stderr.txt")) === "foreign\n"
    && read(join(rotate.out, "stderr.moved")) === "gated: before release\ngated: after release\n");

  const tmp = join(root, "tmp-default");
  mkdirSync(tmp);
  const defaults = { useDefault: true, mode: "codex-gated-final", extra: {
    TEMP: tmp, TMP: tmp, TMPDIR: tmp, NODE_OPTIONS: clock, SMOKE_FIXED_ISO: "2026-01-01T00:00:00.000Z",
  } };
  function defaultRun(label) {
    const r = sync(fixture(label, defaults));
    const path = /^result: (.+)$/m.exec(r.stdout)?.[1].trimEnd();
    return r.status === 0 && path ? dirname(path) : null;
  }
  const a = defaultRun("default A");
  const before = a && snapshot(a);
  const b = defaultRun("default B");
  check("default first path", a === join(tmp, "delegate-relay", basename(root) + "-2026-01-01T00-00-00-000Z"));
  check("default collision", a && b && b.startsWith(a + "-") && result(a)?.status === "completed"
    && result(b)?.status === "completed" && equal(snapshot(a), before));

  if (h.WIN) {
    const pct = join(h.scratch, "pct");
    const literal = join(pct, "%SMOKE_PCT%");
    const control = join(pct, "control", "run");
    const other = join(pct, "other", "run");
    let confined = false;
    try {
      const scratch = realpathSync(h.scratch);
      // Only the placeholder below may expand in the shell command.
      if (!/[%!"]/.test(h.scratch) && realpathSync(root) === join(scratch, "codex-out-dir")) {
        mkdirSync(pct);
        mkdirSync(control, { recursive: true });
        mkdirSync(other, { recursive: true });
        confined = realpathSync(control) === join(scratch, "pct", "control", "run")
          && realpathSync(other) === join(scratch, "pct", "other", "run");
      }
    } catch (error) {
      console.error("Windows percent fixture could not verify confinement", error.message);
    }
    check("Windows percent confinement", confined);
    if (!confined) {
      check("Windows percent control", false);
      check("Windows percent", false);
      check("Windows percent preflight", false);
      check("Windows percent dispatch", false);
    } else {
      const controlFile = join(control, "final.txt");
      const otherFile = join(other, "final.txt");
      const seed = "other bytes\n";
      writeFileSync(controlFile, seed, { flag: "wx" });
      writeFileSync(otherFile, seed, { flag: "wx" });

      const out = join(literal, "run");
      const mode = "codex-gated-final";
      const extra = { SMOKE_FINAL_TEXT: "overwritten", SMOKE_READY_FILE: undefined, SMOKE_RELEASE_FILE: undefined };
      const probe = spawnSync('codex exec -o "' + join(out, "final.txt") + '" -', {
        shell: true, cwd: root, timeout: 30_000,
        env: { ...h.baseEnv, ...extra, SMOKE_MODE: mode, SMOKE_PCT: "control", SMOKE_ARGS_FILE: undefined },
      });
      check("Windows percent control", probe.status === 0 && read(controlFile) === "overwritten\n" && read(otherFile) === seed);

      const f = fixture("percent", { out, mode, extra: { ...extra, SMOKE_PCT: "other" } });
      const r = sync(f);
      check("Windows percent", r.status === 2 && r.stderr.includes("percent signs")
        && read(otherFile) === seed && !existsSync(literal));
      markers("Windows percent", f, false);
    }

    for (const [name, component, diagnostic] of [
      ["bang", "bang!x", "exclamation marks"], ["quote", 'q"x', "double quotes"],
    ]) {
      const parent = join(root, component);
      const f = fixture(name, { out: join(parent, "run") });
      const r = sync(f);
      check("Windows " + name, r.status === 2 && r.stderr.includes(diagnostic) && !existsSync(parent) && !/\n\s+at /.test(r.stderr));
      markers("Windows " + name, f, false);
    }
    const temp = join(root, "tmp%SMOKE_PCT%x");
    const f = fixture("unsafe default", { useDefault: true, extra: { TEMP: temp, TMP: temp, TMPDIR: temp, SMOKE_PCT: "other" } });
    const r = sync(f);
    check("Windows unsafe default", r.status === 2 && r.stderr.includes("pass --out-dir") && !existsSync(temp));
    markers("Windows unsafe default", f, false);
  }

  const prefix = fixture("version prefix", { mode: "codex-version-fail", flags: ["--windows-sandbox", "elevated"] });
  prefix.env.SMOKE_STDERR_PREFIX_FILE = join(prefix.out, "stderr.txt");
  const version = sync(prefix);
  const record = result(prefix.out);
  check("preflight prefix", version.status === 7 && read(prefix.env.SMOKE_STDERR_PREFIX_FILE) === "prefix from preflight\nfake version failure\n"
    && record?.status === "failed" && equal(record.stderrTail, ["prefix from preflight", "fake version failure"])
    && record.windowsSandbox === (h.WIN ? "elevated" : null));
  const swap = fixture("version descriptor", { mode: "codex-version-fail" });
  swap.env.SMOKE_STDERR_SWAP_FILE = join(swap.out, "stderr.txt");
  check("preflight descriptor", sync(swap).status === 7 && read(join(swap.out, "stderr.moved")) === "fake version failure\n"
    && read(swap.env.SMOKE_STDERR_SWAP_FILE) === "foreign\n");
}
