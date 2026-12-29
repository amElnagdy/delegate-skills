import { runPackageShape } from "./package-shape.mjs";
import { runSyntax } from "./syntax.mjs";
import { runCodex } from "./codex.mjs";
import { runCodexIsolation } from "./codex-isolation.mjs";
import { runCodexOutDir } from "./codex-out-dir.mjs";
import { runCline } from "./cline.mjs";
import { runAgy } from "./agy.mjs";
import { runCursor } from "./cursor.mjs";
import { runVibe } from "./vibe.mjs";
import { runOpencode } from "./opencode.mjs";
import { runAtomic } from "./atomic.mjs";
import { runPreflight } from "./preflight.mjs";
import { runTimeoutBounds } from "./timeout-bounds.mjs";
import { runQoder } from "./qoder.mjs";
import { runPi } from "./pi.mjs";
import { runOmp } from "./omp.mjs";
import { runClaude } from "./claude.mjs";
import { runReadOnlyTripwire } from "./read-only-tripwire.mjs";
import { runTimeoutTree } from "./timeout-tree.mjs";
import { runAbort } from "./abort.mjs";
import { runOrphanStdio } from "./orphan-stdio.mjs";
import { runDelegateSetup } from "./delegate-setup.mjs";
import { runAider } from "./aider.mjs";
import { runCopilot } from "./copilot.mjs";
import { runCommandcode } from "./commandcode.mjs";
import { runMcode } from "./mcode.mjs";
import { runCodeneter } from "./codeneter.mjs";
import { runZcode } from "./zcode.mjs";
import { runGrokGitTrust } from "./grok-git-trust.mjs";
import { runMuse } from "./muse.mjs";
import { runDevin } from "./devin.mjs";
import { runTrae } from "./trae.mjs";
import { runTouchedFiles } from "./touched-files.mjs";

export const runners = [
  ["package-shape", runPackageShape],
  ["syntax", runSyntax],
  ["codex", runCodex],
  ["codex-isolation", runCodexIsolation],
  ["codex-out-dir", runCodexOutDir],
  ["cline", runCline],
  ["agy", runAgy],
  ["cursor", runCursor],
  ["vibe", runVibe],
  ["opencode", runOpencode],
  ["atomic", runAtomic],
  ["preflight", runPreflight],
  ["timeout-bounds", runTimeoutBounds],
  ["qoder", runQoder],
  ["pi", runPi],
  ["omp", runOmp],
  ["claude", runClaude],
  ["aider", runAider],
  ["copilot", runCopilot],
  ["commandcode", runCommandcode],
  ["mcode", runMcode],
  ["codeneter", runCodeneter],
  ["read-only-tripwire", runReadOnlyTripwire],
  ["grok-git-trust", runGrokGitTrust],
  ["timeout-tree", runTimeoutTree],
  ["abort", runAbort],
  ["orphan-stdio", runOrphanStdio],
  ["zcode", runZcode],
  ["muse", runMuse],
  ["devin", runDevin],
  ["trae", runTrae],
  ["touched-files", runTouchedFiles],
  ["delegate-setup", runDelegateSetup],
];
