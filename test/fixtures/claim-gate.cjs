const fs = require("node:fs");
const { basename, dirname, join } = require("node:path");
const { syncBuiltinESMExports } = require("node:module");

const writeFileSync = fs.writeFileSync;
const openSync = fs.openSync;
fs.writeFileSync = function (path, data, options) {
  if (basename(String(path)) === "brief.txt") {
    if (process.env.SMOKE_BRIEF_WRITE_FAIL === "1" && options?.flag === "wx") {
      writeFileSync(path, "", { flag: "wx" });
      throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
    }
    const gate = process.env.SMOKE_GATE_DIR;
    if (gate) {
      writeFileSync(join(gate, "ready-" + process.pid), "");
      const deadline = Date.now() + 10_000;
      const sleeper = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(join(gate, "go"))) {
        if (Date.now() >= deadline) {
          fs.writeSync(2, "relay-fixture: claim gate timed out\n");
          process.exit(97);
        }
        Atomics.wait(sleeper, 0, 0, 20);
      }
    }
  }
  return writeFileSync.apply(this, arguments);
};

fs.openSync = function (path, flags) {
  if (basename(String(path)) === "events.jsonl" && flags === "ax") {
    if (process.env.SMOKE_EVENTS_OPEN_FAIL === "1") {
      throw Object.assign(new Error("EACCES: permission denied, open '" + path + "'"), { code: "EACCES" });
    }
    if (process.env.SMOKE_PLANT_STDERR_ON_EVENTS_OPEN === "1") {
      const fd = openSync.apply(this, arguments);
      writeFileSync(join(dirname(path), "stderr.txt"), "foreign\n", { flag: "wx" });
      return fd;
    }
  }
  return openSync.apply(this, arguments);
};

syncBuiltinESMExports();
