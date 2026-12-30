/**
 * Canonical implementer registry for delegate-setup.
 *
 * One table: skill key → binary, launch hints, supported lane dials, probes.
 * Consumed by discover.mjs and config.mjs. Relays will share this in Phase 2.
 *
 * `usageProbe.path` walks down from the CLI's state directory to the folders that
 * hold session entries ("*" matches any directory at that level); `entry` + `match`
 * say which names count as one session. Session files hold the user's conversations,
 * so these are listed and stat'd only — never opened.
 *
 * Node built-ins only. No network, credentials, or telemetry.
 */

/** @typedef {"model"|"effort"|"variant"|"timeout"|"readOnly"|"sandbox"|"permissionMode"|"force"|"provider"} Dial */

/**
 * @type {readonly {
 *   key: string,
 *   skill: string,
 *   binary: string,
 *   versionArgs: string[],
 *   versionFallbackArgs?: string[],
 *   versionFormat?: "colon-prefix",
 *   authProbe: null | {
 *     args: string[],
 *     jsonField?: string,
 *     successPattern?: RegExp,
 *     failPattern?: RegExp,
 *     missMeansFalse?: boolean,
 *   },
 *   modelProbe: null
 *     | { args: string[], format: "lines"|"cursor"|"grok"|"table"|"commandcode"|"trae"|"perplexity" }
 *     | { envDir: string, homeSubdir: string, file: string, format: "codex-cache" }
 *     | { static: readonly string[] },
 *   usageProbe: null | {
 *     envDir?: string,
 *     envSubdir?: string,
 *     homeSubdir: string,
 *     path: readonly string[],
 *     entry: "file"|"dir"|"any",
 *     match: RegExp,
 *   },
 *   supports: Dial[],
 *   winShell: boolean,
 * }[]}
 */
export const IMPLEMENTERS = Object.freeze([
  {
    key: "claude",
    skill: "claude-delegate",
    binary: "claude",
    versionArgs: ["--version"],
    authProbe: { args: ["auth", "status"], jsonField: "loggedIn" },
    // No listing command; `--model` takes one of these aliases or a full model name.
    modelProbe: { static: ["fable", "opus", "sonnet", "haiku"] },
    // <config>/projects/<project-slug>/<session-uuid>.jsonl — one file per session.
    usageProbe: {
      envDir: "CLAUDE_CONFIG_DIR",
      homeSubdir: ".claude",
      path: ["projects", "*"],
      entry: "file",
      match: /\.jsonl$/,
    },
    supports: ["model", "effort", "timeout", "readOnly"],
    winShell: true,
  },
  {
    key: "cline",
    skill: "cline-delegate",
    binary: "cline",
    versionArgs: ["--version"],
    // No status command exposes login state; usage stays unknown rather than guessed —
    // the CLI's conversations live under a profile that has no documented stable path.
    authProbe: null,
    modelProbe: null,
    usageProbe: null,
    // Plan mode is a dispatch flag (--plan), not a lane dial; readOnly is unsupported.
    supports: ["provider", "model", "timeout"],
    winShell: true,
  },
  {
    key: "codex",
    skill: "codex-delegate",
    binary: "codex",
    versionArgs: ["--version"],
    // codex writes login status to stderr, not stdout.
    authProbe: {
      args: ["login", "status"],
      successPattern: /logged in/i,
      failPattern: /not logged in/i,
    },
    // Never spawn `codex models`: the positional word is read as a prompt and hits the API.
    // The locally cached catalog is the only offline listing.
    modelProbe: {
      envDir: "CODEX_HOME",
      homeSubdir: ".codex",
      file: "models_cache.json",
      format: "codex-cache",
    },
    // sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl. archived_sessions is a second
    // store of the same shape; counting only live rollouts keeps one meaning per number.
    usageProbe: {
      envDir: "CODEX_HOME",
      homeSubdir: ".codex",
      path: ["sessions", "*", "*", "*"],
      entry: "file",
      match: /^rollout-.*\.jsonl$/,
    },
    supports: ["model", "effort", "sandbox", "timeout", "readOnly"],
    winShell: true,
  },
  {
    key: "commandcode",
    skill: "commandcode-delegate",
    // Command Code uses `cmdc` on Windows because `cmd` is the system shell.
    // resolveLaunch owns that platform-specific lookup.
    binary: "cmd",
    versionArgs: ["--version"],
    authProbe: { args: ["status"], successPattern: /Authenticated/i, failPattern: /not authenticated|logged out/i },
    // Must stay a flag: `cmd models` would be read as a prompt. --list-models prints
    // "vendor/name  description" rows under section headers.
    modelProbe: { args: ["--list-models"], format: "commandcode" },
    // projects/<project-slug>/<session-uuid>.jsonl, with a sibling
    // <session-uuid>.checkpoints.jsonl that must not count as a second session.
    usageProbe: {
      homeSubdir: ".commandcode",
      path: ["projects", "*"],
      entry: "file",
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/i,
    },
    // No sandbox or permissionMode dial: headless Command Code has only the withheld-tools
    // default and --yolo, and --permission-mode does not change either.
    supports: ["model", "effort", "timeout", "readOnly"],
    winShell: false,
  },
  {
    key: "mcode",
    skill: "mcode-delegate",
    // The official installer puts mcode in ~/.minimax-code/bin, which only a shell profile adds
    // to PATH; MCODE_CLI names it explicitly, the same override the relay honours.
    binary: "mcode",
    versionArgs: ["--version"],
    // No headless sign-in status command, and `mcode provider list` returns no model ids for the
    // managed MiniMax providers, so auth and models stay unknown rather than guessed.
    authProbe: null,
    modelProbe: null,
    // <data-dir>/v2/sessions/<yyyy>/<mm>/<dd>/<time>-session_<id>/ — one directory per session.
    usageProbe: {
      envDir: "MINIMAX_DATA_DIR",
      homeSubdir: ".minimax",
      path: ["v2", "sessions", "*", "*", "*"],
      entry: "dir",
      match: /-session_/,
    },
    // No sandbox or permissionMode dial: --permission smart|full is a per-dispatch choice, and
    // readOnly is advisory (a prompt plus the relay tripwire).
    supports: ["model", "effort", "timeout", "readOnly"],
    winShell: true,
  },
  {
    key: "codeneter",
    skill: "codeneter-delegate",
    binary: "codeneter",
    versionArgs: ["--version"],
    // `codeneter whoami` prints the signed-in account, or fails with "Not authenticated."
    // It asks the service, so a network failure reads as unknown rather than signed out.
    authProbe: { args: ["whoami"], failPattern: /Not authenticated/ },
    // A "Model ID  Supported effort" table; every selectable id carries a provider slash
    // (the bare `auto` row is the default, which omitting --model already gives).
    modelProbe: { args: ["models"], format: "commandcode" },
    // ~/.codeneter/workspaces/<workspace>/sessions/session-<id>/ — one directory per CLI
    // session (the desktop app's sessions sit beside them as desktop-session-<id>).
    usageProbe: {
      homeSubdir: ".codeneter",
      path: ["workspaces", "*", "sessions"],
      entry: "dir",
      match: /^session-/,
    },
    // No sandbox, read-only, or permission-mode dial: edits run in every --mode, and
    // --auto is a per-dispatch choice the user must accept, never a lane default.
    supports: ["model", "effort", "timeout"],
    winShell: true,
  },
  {
    key: "opencode",
    skill: "opencode-delegate",
    binary: "opencode",
    versionArgs: ["--version"],
    // Exits 0 with an empty list too; match legacy "●" rows and credential rows ending
    // in "stored". A clean run without either is the logged-out state.
    authProbe: { args: ["auth", "list"], successPattern: /^●\s|\sstored\s*$/m, missMeansFalse: true },
    modelProbe: { args: ["models"], format: "lines" },
    // No usage probe: the session files under ~/.local/share/opencode/storage stopped
    // being written when OpenCode moved to opencode.db, and a session count from that
    // database would mean opening conversation content.
    usageProbe: null,
    // OpenCode reasoning intensity is --variant, not --effort.
    supports: ["model", "variant", "timeout", "readOnly"],
    winShell: true,
  },
  {
    key: "agy",
    skill: "agy-delegate",
    binary: "agy",
    versionArgs: ["changelog"],
    versionFormat: "colon-prefix",
    authProbe: null,
    modelProbe: { args: ["models"], format: "lines" },
    // Antigravity keeps CLI state under ~/.gemini, one .db per conversation.
    usageProbe: {
      homeSubdir: ".gemini/antigravity-cli",
      path: ["conversations"],
      entry: "file",
      match: /\.db$/,
    },
    supports: ["model", "effort", "timeout", "readOnly"],
    winShell: false,
  },
  {
    key: "grok",
    skill: "grok-delegate",
    binary: "grok",
    versionArgs: ["version"],
    versionFallbackArgs: ["--version"],
    authProbe: { args: ["models"], failPattern: /not authenticated/i },
    modelProbe: { args: ["models"], format: "grok" },
    // sessions/<url-encoded-cwd>/<session-uuid>/ — one directory per session; the
    // prompt_history.jsonl sitting beside them is per-workspace, not per-session.
    usageProbe: {
      homeSubdir: ".grok",
      path: ["sessions", "*"],
      entry: "dir",
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-/i,
    },
    supports: ["model", "effort", "sandbox", "timeout", "readOnly"],
    winShell: true,
  },
  {
    key: "kimi",
    skill: "kimi-delegate",
    binary: "kimi",
    versionArgs: ["--version"],
    authProbe: { args: ["provider", "list"], successPattern: /source=(oauth|api)/ },
    // No credential-free listing exists: the provider-list JSON and the config file behind it
    // both inline provider api keys, and this script may not buffer credentials.
    modelProbe: null,
    // sessions/<wd_workspace>/session_<uuid>/ — one directory per session.
    usageProbe: {
      homeSubdir: ".kimi-code",
      path: ["sessions", "*"],
      entry: "dir",
      match: /^session_/,
    },
    supports: ["model", "timeout"],
    winShell: false,
  },
  {
    key: "muse",
    skill: "muse-delegate",
    binary: "muse",
    versionArgs: ["--version"],
    // No status command that is safe to parse; `muse login` / META_API_KEY are the
    // documented auth paths, and auth.json must not be opened.
    authProbe: null,
    modelProbe: null,
    // sessions/<yyyy>/<mm>/<dd>/<id>/ — one directory per session; session.jsonl
    // inside is conversation content and is never opened. XDG_DATA_HOME selects
    // the store root; an absent store reports unknown, never legacy usage.
    usageProbe: {
      envDir: "XDG_DATA_HOME",
      envSubdir: "muse",
      homeSubdir: ".local/share/muse",
      path: ["sessions", "*", "*", "*"],
      entry: "dir",
      match: /./,
    },
    // --provider echo|meta is relay-only, not a fleet dial.
    supports: ["model", "effort", "timeout", "readOnly"],
    winShell: false,
  },
  {
    key: "qoder",
    skill: "qoder-delegate",
    binary: "qodercli",
    versionArgs: ["--version"],
    authProbe: null,
    modelProbe: null,
    // No documented local session store; usage stays unknown rather than guessed.
    usageProbe: null,
    supports: ["model", "permissionMode", "timeout", "readOnly"],
    winShell: false,
  },
  {
    key: "vibe",
    skill: "vibe-delegate",
    binary: "vibe",
    versionArgs: ["--version"],
    authProbe: null,
    modelProbe: null,
    usageProbe: null,
    supports: ["timeout", "readOnly"],
    winShell: false,
  },
  {
    key: "cursor",
    skill: "cursor-delegate",
    binary: "cursor-agent",
    versionArgs: ["--version"],
    authProbe: {
      args: ["status"],
      successPattern: /logged in as/i,
      failPattern: /not logged in/i,
    },
    modelProbe: { args: ["models"], format: "cursor" },
    // projects/<project-slug>/agent-transcripts/<chat-uuid>/ — what the CLI writes per
    // chat; some layouts write flat <chat-uuid>.txt files instead, so accept either.
    // ~/.cursor/chats holds only a handful of older IDE-side entries.
    usageProbe: {
      homeSubdir: ".cursor",
      path: ["projects", "*", "agent-transcripts"],
      entry: "any",
      match: /^[0-9a-f]{8}-[0-9a-f]{4}-/i,
    },
    // Cursor sandbox is explicit per dispatch only; it is intentionally not a fleet dial.
    supports: ["model", "force", "timeout", "readOnly"],
    winShell: true,
  },
  {
    key: "pi",
    skill: "pi-delegate",
    binary: "pi",
    versionArgs: ["--version"],
    authProbe: null,
    // Must stay a flag: `pi models` is read as a prompt and hits the API.
    modelProbe: { args: ["--list-models"], format: "table" },
    // ~/.pi/agent/sessions/<encoded-cwd>/<timestamp>_<uuid>.jsonl.
    usageProbe: {
      homeSubdir: ".pi/agent",
      path: ["sessions", "*"],
      entry: "file",
      match: /\.jsonl$/,
    },
    supports: ["provider", "model", "timeout", "readOnly"],
    winShell: true,
  },
  {
    key: "omp",
    skill: "omp-delegate",
    binary: "omp",
    versionArgs: ["--version"],
    authProbe: null,
    // Must stay the `models` subcommand: `omp --list-models` is a stale flag and a
    // hard error. Catalog output is grouped/JSON, not a stable identifier list, so
    // this script does not parse it — the skill documents `omp models` instead.
    modelProbe: null,
    // ~/.omp/agent/sessions/<encoded-cwd>/<timestamp>_<sessionId>.jsonl.
    usageProbe: {
      envDir: "PI_CODING_AGENT_DIR",
      homeSubdir: ".omp/agent",
      path: ["sessions", "*"],
      entry: "file",
      match: /\.jsonl$/,
    },
    supports: ["provider", "model", "effort", "timeout", "readOnly"],
    winShell: false,
  },
  {
    key: "aider",
    skill: "aider-delegate",
    binary: "aider",
    versionArgs: ["--version"],
    // Aider has no auth subcommand; it reads provider keys from the environment
    // and its own config, and reports a failure only once a run reaches the model.
    authProbe: null,
    // `aider --list-models` needs a partial-name argument, so there is no listing
    // that covers the catalog; leaving this null beats probing with a guessed query.
    modelProbe: null,
    // No global session store: Aider keeps its chat history in the repo itself
    // (.aider.chat.history.md), so there is nothing per-user to count.
    usageProbe: null,
    supports: ["model", "timeout", "readOnly"],
    winShell: false,
  },
  {
    key: "copilot",
    skill: "copilot-delegate",
    binary: "copilot",
    versionArgs: ["version"],
    // No status command exposes login state; copilot login is interactive only
    // and there is no `copilot auth status` equivalent.
    authProbe: null,
    // No credential-free model listing command exists.
    modelProbe: null,
    // No documented local session store path is verified.
    usageProbe: null,
    supports: ["model", "effort", "timeout", "readOnly"],
    winShell: true,
  },
  {
    key: "warp",
    skill: "warp-delegate",
    binary: "oz",
    versionArgs: ["--version"],
    // `--output-format text` prints one `type:id` line; the default `pretty` format
    // spells the type out ("User ID: …") and so reads differently per principal. A
    // headless host authenticated with WARP_API_KEY is a service account, not a
    // user, so the probe must accept both or it reports CI as logged out.
    authProbe: {
      args: ["whoami", "--output-format", "text"],
      successPattern: /^(?:user|service_account):\S/m,
    },
    // `oz model list` emits a JSON array of {id} objects, which none of the shared
    // list formats parse; ids are read from the CLI directly instead of probed.
    modelProbe: null,
    // Conversations live server-side, so there is no local session directory to count.
    usageProbe: null,
    // `oz agent run` exposes no sandbox, permission-mode, or read-only flag, so
    // those dials are deliberately absent — the relay refuses a lane that sets one.
    supports: ["model", "timeout"],
    winShell: false,
  },
  {
    key: "zcode",
    skill: "zcode-delegate",
    binary: "zcode",
    versionArgs: ["--version"],
    // ZCode ships its CLI inside the desktop app rather than on PATH or npm, so
    // discovery falls back to the installed bundle. Consulted only when `binary`
    // is absent from PATH; the bundle is a Node bundle, hence the node launcher.
    locate: {
      launcher: "node",
      candidates: {
        win32: ["%LOCALAPPDATA%/Programs/ZCode/resources/glm/zcode.cjs"],
        darwin: [
          "/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs",
          "~/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs",
        ],
        // Linux ships an AppImage with no fixed install path: nothing honest to guess.
        linux: [],
      },
    },
    // No auth-status command exists, and `zcode login` fails with ZaiCliOAuthError
    // (seen on 0.16.1 and 0.16.3), so auth stays unknown rather than guessed.
    authProbe: null,
    // No --model flag: the model is chosen in the CLI's own config file.
    modelProbe: null,
    // ~/.zcode/cli holds sess_* directories under several subdirectories, but their
    // counts disagree, so none is proven one-per-session. Unknown, not guessed.
    usageProbe: null,
    supports: ["permissionMode", "timeout", "readOnly"],

    winShell: false,

  },
  {
    key: "devin",
    skill: "devin-delegate",
    // The official installer puts devin in ~/.local/bin, which only a login shell reliably
    // adds to PATH; DEVIN_CLI names it explicitly, the same override the relay honours.
    binary: "devin",
    versionArgs: ["--version"],
    authProbe: { args: ["auth", "status"], successPattern: /logged in/i, failPattern: /not logged in/i },
    // `devin models list --format json` emits a JSON array, which none of the shared list
    // formats parse; models stay unknown rather than guessed.
    modelProbe: null,
    // Sessions live in a sqlite database (~/.local/share/devin/sessions.db); counting them
    // would mean opening conversation content, so usage stays unknown.
    usageProbe: null,
    // --sandbox is a Research Preview per-dispatch flag, not a fleet dial; permissionMode is
    // Devin's own --permission-mode; readOnly maps to --permission-mode normal plus a tripwire.
    supports: ["model", "permissionMode", "timeout", "readOnly"],
    winShell: false,
  },
  {
    key: "trae",
    skill: "trae-delegate",
    binary: "traecli",
    versionArgs: ["--version"],
    // traecli is a Codex fork and, like codex, writes login status to stderr
    // (stdout stays empty), so the probe must read stderr.
    authProbe: {
      args: ["login", "status"],
      successPattern: /logged in/i,
      failPattern: /not logged in/i,
    },
    // `traecli models` prints nothing usable, but `traecli debug models` renders
    // the account's catalog as JSON ({"models":[{"slug":...}, ...]}). It needs a
    // signed-in session, and fails gracefully to an empty list when there is none.
    modelProbe: { args: ["debug", "models"], format: "trae" },
    // No verified one-per-session local store; TRAE CLI keeps its state in
    // ~/.trae/cli/*.sqlite, which this script must not open. Unknown, not guessed.
    usageProbe: null,
    supports: ["model", "permissionMode", "sandbox", "timeout", "readOnly"],
    winShell: true,
  },
  {
    key: "perplexity",
    skill: "perplexity-delegate",
    binary: "perplexity",
    versionArgs: ["--version"],
    // `perplexity account status --json` works locally without network and prints
    // {"signed_in": true|false, ...}.
    authProbe: { args: ["account", "status", "--json"], jsonField: "signed_in" },
    // `perplexity computer models --json` returns {"modes":[{"mode":...}],
    // "models":[{"model":...,"speeds":[{"model":...}]}]}. Needs sign-in and network,
    // and fails cleanly to status "failed" when unreachable.
    modelProbe: { args: ["computer", "models", "--json"], format: "perplexity" },
    // Sessions live server-side in Perplexity Computer, so there is no local per-session store.
    usageProbe: null,
    // No sandbox or readOnly dial: `perplexity computer exec` has no per-dispatch read-only
    // mode, and device sandboxing is configured on the device connection rather than per exec.
    supports: ["model", "effort", "timeout"],
    winShell: false,
  },
]);

/** Prototype-free map so names like "toString" cannot pass as implementers. */
export const IMPLEMENTER_BY_KEY = Object.freeze(
  IMPLEMENTERS.reduce((map, impl) => {
    map[impl.key] = impl;
    return map;
  }, Object.create(null)),
);

export const CLAUDE_EFFORT = Object.freeze(["low", "medium", "high", "xhigh", "max", "ultracode"]);
export const AGY_EFFORT = Object.freeze(["low", "medium", "high"]);
export const COPILOT_EFFORT = Object.freeze(["low", "medium", "high", "xhigh", "max"]);
export const OMP_THINKING = Object.freeze(["off", "auto", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const MUSE_EFFORT = Object.freeze(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
export const CODEX_SANDBOX = Object.freeze(["read-only", "workspace-write", "danger-full-access"]);
export const GROK_SANDBOX = Object.freeze(["workspace", "read-only", "off"]);
export const QODER_PERMISSION = Object.freeze([
  "default",
  "accept_edits",
  "auto",
  "bypass_permissions",
  "dont_ask",
  "plan",
]);
/**
 * ZCode's --mode, carried as the `permissionMode` dial. `build` and `edit` are
 * deliberately absent: a headless run has no permission client, so they block
 * every write tool and exit 0 having changed nothing. The relay rejects them for
 * the same reason, so a lane must not be able to select one either.
 */
export const ZCODE_MODE = Object.freeze(["plan", "yolo"]);
/**
 * Devin's --permission-mode, carried as the `permissionMode` dial. `auto` is an
 * alias of `normal`; `yolo`/`bypass` are aliases of `dangerous`. `autonomous` is
 * selected by the `--sandbox` flag (a per-dispatch choice, not a lane dial), so
 * it is not listed here. Keep in lockstep with devin-delegate's PERMISSION_MODES.
 */
export const DEVIN_PERMISSION = Object.freeze(["normal", "auto", "accept-edits", "smart", "dangerous", "yolo", "bypass"]);
/** Positive h/m/s duration, same shape relays accept. */
export const TIMEOUT_RE = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/;

/**
 * Model/provider token shapes mirrored from each relay's parseArgs.
 * Relays that do not constrain the string still get a non-empty check in config.mjs.
 */
export const MODEL_TOKEN = Object.freeze({
  /** Keep in lockstep with claude-delegate SAFE_MODEL. */
  claude: /^[A-Za-z0-9][A-Za-z0-9._:@\/\[\]-]*$/,
  /** Keep in lockstep with cursor-delegate SAFE_MODEL. */
  cursor: /^[A-Za-z0-9][A-Za-z0-9._:@\/\[\]\,=-]*$/,
  /** Keep in lockstep with grok/pi/codex/commandcode shell-safe tokens. */
  shellSafe: /^[A-Za-z0-9][A-Za-z0-9._:\/-]*$/,
  /** Keep in lockstep with opencode-delegate MODEL_TOKEN: adds # for provider/model#variant (opencode 2.x), plus @ and ~ for catalog ids (@cf/..., model@default, ~vendor/model-latest). */
  opencode: /^[A-Za-z0-9][A-Za-z0-9._:@~\/#-]*$/,
  /** Keep in lockstep with mcode-delegate SAFE_MODEL: shell-safe plus # for provider/model#variant. */
  mcode: /^[A-Za-z0-9][A-Za-z0-9._:\/#-]*$/,
});

export const CONFIG_VERSION = "delegate-fleet.v1";
export const LANE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const ALL_DIALS = Object.freeze([
  "model",
  "effort",
  "variant",
  "timeout",
  "readOnly",
  "sandbox",
  "permissionMode",
  "force",
  "provider",
]);
