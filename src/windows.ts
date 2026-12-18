// Native Windows (2026-12-17): the launchers and command lines Codex needs there. Since 0.47.0 init sets Codex up with
// them (init.ts writes the launchers, apps/codex.ts the helper's line and the hooks' lines); OpenCode, Pi and
// Antigravity are still skipped on Windows, and Claude Code's Windows setup is as it was (claude.ts's hookCommand).
// docs/apps.md, "Windows", says what's here.
//
// How Codex runs things on Windows (its source at tag rust-v0.178.0):
// - the MCP server's `http_headers_helper`: `%COMSPEC% /Q /D /C "<command>"` (cmd.exe when COMSPEC is unset), 10
//   seconds, stdin and stderr closed, with only Windows' core variables (USERPROFILE, PATH, PATHEXT, COMSPEC,
//   SYSTEMROOT, APPDATA, LOCALAPPDATA, …; no HOME), run again after a 401 or 403 (http-headers-helper/src/lib.rs,
//   rmcp-client/src/http_headers.rs, protocol/src/shell_environment.rs);
// - hooks: through the session's shell, `<pwsh or powershell.exe> -NoProfile -Command <command>` (cmd.exe /C when
//   neither is there), with `\nif ($?) { exit 0 }\nif ($LASTEXITCODE) { exit $LASTEXITCODE }\nexit 1` added after a
//   PowerShell command; a handler's `commandWindows` replaces `command` on Windows (core/src/session/mod.rs,
//   hooks/src/engine/command_runner.rs, shell-command/src/shell_detect.rs, protocol/src/hooks.rs).
//
// So each launcher is a .cmd file beside its sh twin (`pendingyou-mcp-headers.cmd`, `pendingyou-hook.cmd`), and two
// command lines run them: one for cmd /C (the helper), one for PowerShell 5.1 (the hooks: no `||` or `&&` there).
//
// Paths under the person's home are written as %USERPROFILE%\…: cmd reads a .cmd file in the console's code page, not
// UTF-8 (a home like C:\Users\José would be misread), and a command line has no way to keep a % in a name as it is. A
// variable's value is never read again for % or quotes, so whatever the home's name holds is safe that way.
import { rm, rmdir, stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import { type AppId, DEFAULT_APP } from './apps/ids.ts'
import { DEFAULT_ORIGIN } from './args.ts'
import { configDir, PERMISSION_FOLDER, readText, writeWhole } from './files.ts'
import { originArgs } from './hooks.ts'
import type { Installed } from './install.ts'
import type { Io } from './io.ts'
import { DEFAULT_PATHEXT, hostPath, pathFor } from './platform.ts'
import { checkOutcome, HELPER, type HelperCheck } from './remote.ts'
import { SHIM } from './shim.ts'
import { VERSION } from './version.ts'

/**
 * Where the launchers are on the computer `io` is, by its own path rules: the config folder (configDir's: on Windows
 * %USERPROFILE%\.config\pendingyou, Claude Code's there since 0.10.0, so one computer has one folder), its `bin`, the
 * sign-in helper (remote.ts) and the hooks' shim (shim.ts); on Windows each is the .cmd file of that name.
 */
export function launcherPaths(io: Pick<Io, 'env' | 'home' | 'platform'>) {
  const path = pathFor(io)
  const ext = io.platform === 'win32' ? '.cmd' : ''
  const config = configDir(io, path.join)
  const bin = path.join(config, 'bin')
  return {
    config,
    bin,
    helper: path.join(bin, `${HELPER}${ext}`),
    shim: path.join(bin, `${SHIM}${ext}`),
  }
}

/** launcherPaths on Windows, wherever this runs (a test on Linux gets C:\Users\ann\.config\pendingyou\bin\…). */
export const windowsPaths = (io: Pick<Io, 'env' | 'home'>) =>
  launcherPaths({ env: io.env, home: io.home, platform: 'win32' })

/** Text a .cmd file or a cmd line can carry as it is, or why it can't. */
export type WindowsText = { ok: true; text: string } | { ok: false; why: string }

/** A control character or a double quote: neither can be quoted for cmd (and no Windows path has one). */
const untakeable = (text: string) =>
  [...text].some((char) => char === '"' || char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)

/**
 * A path as it goes into a .cmd file or a command line: under the home (when %USERPROFILE% is that home) as
 * `%USERPROFILE%\…`; `rest` is the part written as it is.
 */
function homeRelative(io: Pick<Io, 'env' | 'home'>, path: string): { head: string; rest: string } {
  const home = io.env.USERPROFILE
  if (home && win32.normalize(home).toLowerCase() === win32.normalize(io.home).toLowerCase()) {
    const base = win32.normalize(home).replace(/\\+$/, '')
    const full = win32.normalize(path)
    if (full.toLowerCase().startsWith(`${base.toLowerCase()}\\`))
      return { head: '%USERPROFILE%', rest: full.slice(base.length) }
  }
  return { head: '', rest: path }
}

/**
 * A path for inside double quotes in a .cmd file: %USERPROFILE% for the home, `%` doubled in the rest (a .cmd file's
 * only escape inside quotes; `&`, `^`, `(` and `)` are plain there, and the launcher turns delayed expansion off, so `!`
 * is too). Anything outside ASCII left in it can't be: cmd would read it in the console's code page.
 */
export function batchPath(io: Pick<Io, 'env' | 'home'>, path: string): WindowsText {
  const { head, rest } = homeRelative(io, path)
  if (untakeable(rest)) return { ok: false, why: `${path} has a character cmd can’t take` }
  if (/[^\u0020-\u007e]/.test(rest))
    return {
      ok: false,
      why: `${path} has a character outside ASCII, which cmd misreads in a .cmd file`,
    }
  return { ok: true, text: `${head}${rest.replaceAll('%', '%%')}` }
}

/**
 * A path for a cmd command line (cmd /C), in double quotes: %USERPROFILE% for the home. A `%` left in it can't be kept
 * from expanding on a command line, so it's refused; everything else is plain inside the quotes.
 */
export function cmdLinePath(io: Pick<Io, 'env' | 'home'>, path: string): WindowsText {
  const { head, rest } = homeRelative(io, path)
  if (untakeable(rest)) return { ok: false, why: `${path} has a character cmd can’t take` }
  if (rest.includes('%'))
    return { ok: false, why: `${path} has a % in it, which cmd would read as a variable` }
  return { ok: true, text: `"${head}${rest}"` }
}

/** `--origin <it>` for a cmd line, only when it isn't production; quoted unless it's plain. */
function cmdOrigin(origin: string): WindowsText {
  if (origin === DEFAULT_ORIGIN) return { ok: true, text: '' }
  if (untakeable(origin) || origin.includes('%'))
    return { ok: false, why: `${origin} can’t go on a cmd line as it is` }
  return { ok: true, text: ` --origin ${/^[\w:./-]+$/.test(origin) ? origin : `"${origin}"`}` }
}

/** What a launcher runs: the hooks' verbs (`hook`: whatever it's given, exit 0 always) or one pendingyou command. */
export type LauncherKind = { kind: 'hook' } | { kind: 'command'; sub: string; about: string }

const CRLF = (lines: readonly string[]) => `${lines.join('\r\n')}\r\n`

/**
 * A .cmd launcher, for this version's private copy (its Node and cli.js) and config folder: CRLF line endings, no BOM,
 * nothing printed but what pendingyou prints (a line on stderr when its Node or its copy is gone). It runs the Node init
 * ran with, else the first node.exe on PATH. A `command` launcher returns pendingyou's exit code; the hooks' (`hook`)
 * exits 0 whatever happens, as the sh shim's `|| true` lines do, so no hook ever blocks the person or reads as failed.
 */
export function cmdLauncher(
  io: Pick<Io, 'env' | 'home'>,
  run: Pick<Installed, 'node' | 'script'>,
  config: string,
  launcher: LauncherKind,
): WindowsText {
  const node = batchPath(io, run.node)
  if (!node.ok) return node
  const cli = batchPath(io, run.script)
  if (!cli.ok) return cli
  const folder = batchPath(io, config)
  if (!folder.ok) return folder
  const hook = launcher.kind === 'hook'
  const about = hook
    ? `rem Pending You's hooks run this, by this path, which never changes: upgrading pendingyou rewrites this file, never your agents' hook definitions. Written by npx pendingyou init (pendingyou ${VERSION}); run that again to repair it.`
    : `rem ${launcher.about} Written by npx pendingyou init (pendingyou ${VERSION}); run that again to repair it.`
  return {
    ok: true,
    text: CRLF([
      '@echo off',
      about,
      'setlocal DisableDelayedExpansion',
      `set "PENDINGYOU_CONFIG_DIR=${folder.text}"`,
      // A tool call ran: nothing to do unless a permission card may be open (the sh shim's fast path).
      ...(hook
        ? [
            `if "%~1"=="permission-done" if not exist "%PENDINGYOU_CONFIG_DIR%\\${PERMISSION_FOLDER}\\*.json" exit /b 0`,
          ]
        : []),
      'set "PENDINGYOU_NODE_FROM=recorded"',
      `set "pendingyou_node=${node.text}"`,
      `set "pendingyou_cli=${cli.text}"`,
      // The Node init ran with is gone: the first node.exe on PATH.
      'if not exist "%pendingyou_node%" set "PENDINGYOU_NODE_FROM=PATH"',
      'if not exist "%pendingyou_node%" for %%I in (node.exe) do set "pendingyou_node=%%~$PATH:I"',
      'if not exist "%pendingyou_node%" goto gone',
      'if not exist "%pendingyou_cli%" goto gone',
      `"%pendingyou_node%" "%pendingyou_cli%"${hook ? '' : ` ${launcher.sub}`} %*`,
      hook ? 'exit /b 0' : 'exit /b %errorlevel%',
      ':gone',
      '>&2 echo pendingyou: its Node or its copy of pendingyou is gone. Run: npx -y pendingyou@latest init',
      hook ? 'exit /b 0' : 'exit /b 1',
    ]),
  }
}

/** The sign-in helper's launcher text (remote.ts's helperScript, for Windows). */
export const helperCmd = (
  io: Pick<Io, 'env' | 'home'>,
  run: Pick<Installed, 'node' | 'script'>,
  config = windowsPaths(io).config,
) =>
  cmdLauncher(io, run, config, {
    kind: 'command',
    sub: 'mcp-headers',
    about:
      "Pending You's sign-in for your agents' pendingyou MCP servers on this computer: each runs it each time it connects, and it prints their headers from that app's own sign-in here, and nothing else.",
  })

/** The hooks' shim's launcher text (shim.ts's shimScript, for Windows). */
export const shimCmd = (
  io: Pick<Io, 'env' | 'home'>,
  run: Pick<Installed, 'node' | 'script'>,
  config = windowsPaths(io).config,
) => cmdLauncher(io, run, config, { kind: 'hook' })

/** Every launcher Codex runs on Windows, where it goes and what it says (or why it can't be written). */
export function windowsLaunchers(
  io: Pick<Io, 'env' | 'home'>,
  run: Pick<Installed, 'node' | 'script'>,
): { path: string; text: WindowsText }[] {
  const paths = windowsPaths(io)
  return [
    { path: paths.helper, text: helperCmd(io, run, paths.config) },
    { path: paths.shim, text: shimCmd(io, run, paths.config) },
  ]
}

/** Writes a .cmd launcher as it is (CRLF, no BOM) unless it's already exactly that. Throws when it can't. */
export async function writeCmdLauncher(
  path: string,
  text: string,
): Promise<{ path: string; changed: boolean }> {
  if ((await readText(path).catch(() => null)) === text) return { path, changed: false }
  await writeWhole(path, text, { mode: 0o755 })
  return { path, changed: true }
}

/**
 * Writes every launcher Codex runs on Windows (0.47.0, init): the sign-in helper and the hooks' shim, each rewritten when
 * it isn't exactly what this version writes (a broken or older one is repaired), with the Node the hooks should run
 * (install.ts's windowsHookNode: the PATH entry that leads to the running one). `changed`: whether either was written;
 * `why` says what couldn't be, and nothing is then.
 */
export async function writeWindowsLaunchers(
  io: Pick<Io, 'env' | 'home'>,
  run: Pick<Installed, 'node' | 'script'>,
): Promise<{ ok: true; changed: boolean } | { ok: false; why: string }> {
  const launchers = windowsLaunchers(io, run)
  for (const { text } of launchers) if (!text.ok) return text
  let changed = false
  for (const { path, text } of launchers)
    changed =
      (await writeCmdLauncher(hostPath(path), (text as { text: string }).text)).changed || changed
  return { ok: true, changed }
}

/** Removes the launchers (uninstall, once no app is left set up). True when there were any. */
export async function removeWindowsLaunchers(io: Pick<Io, 'env' | 'home'>): Promise<boolean> {
  const paths = windowsPaths(io)
  let there = false
  for (const path of [paths.helper, paths.shim]) {
    there = (await isFile(hostPath(path))) || there
    await rm(hostPath(path), { force: true })
  }
  await rmdir(hostPath(paths.bin)).catch(() => {})
  return there
}

/**
 * What Codex's `http_headers_helper` runs on Windows, which Codex hands to `%COMSPEC% /Q /D /C "<it>"` (cmd takes the
 * outer quotes off): the .cmd launcher, quoted, `--app` for an app but Claude Code, `--origin` off production.
 */
export function windowsHelperCommand(
  io: Pick<Io, 'env' | 'home'>,
  origin: string,
  app: AppId = DEFAULT_APP,
): WindowsText {
  const path = cmdLinePath(io, windowsPaths(io).helper)
  if (!path.ok) return path
  const flag = cmdOrigin(origin)
  if (!flag.ok) return flag
  return {
    ok: true,
    text: `${path.text}${app === DEFAULT_APP ? '' : ` --app ${app}`}${flag.text}`,
  }
}

/** One word for PowerShell, in single quotes: a quote doubled, PowerShell's curly ones too (it reads ‘ ’ ‚ ‛ as '). */
export const powershellWord = (text: string) =>
  `'${text.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`

/**
 * A hook's command for Codex on Windows, which runs it with `powershell.exe -NoProfile -Command` (5.1: no `||`): the
 * shim's launcher by its fixed path, the hook's command, the app, `--origin` off production. The launcher exits 0
 * whatever happens; `; exit 0` makes the line exit 0 too when the launcher can't start (gone), or when PowerShell marks
 * it failed anyway (5.1 may, for what a native command wrote to stderr), before the lines Codex adds after it run.
 * Refused for a path with % in it: PowerShell starts a .cmd through cmd, which would read it as a variable.
 */
export function windowsHookLine(
  io: Pick<Io, 'env' | 'home'>,
  origin: string,
  app: AppId,
  sub: string,
): WindowsText {
  const shim = windowsPaths(io).shim
  if (untakeable(shim)) return { ok: false, why: `${shim} has a character cmd can’t take` }
  if (shim.includes('%'))
    return { ok: false, why: `${shim} has a % in it, which cmd would read as a variable` }
  const flag =
    origin === DEFAULT_ORIGIN
      ? ''
      : ` --origin ${/^[\w:./-]+$/.test(origin) ? origin : powershellWord(origin)}`
  return { ok: true, text: `& ${powershellWord(shim)} ${sub} --app ${app}${flag}; exit 0` }
}

/** A Codex hook as init writes it on Windows: what Codex runs there, and what it would run anywhere else. */
export interface WindowsHook {
  command: string
  commandWindows: string
}

/**
 * A Codex hook's definition written on Windows (0.47.0). Codex on Windows runs a handler's `commandWindows` in place of
 * its `command`, and trusts it by that line alone (hooks/src/engine/discovery.rs at rust-v0.178.0: `command_windows
 * .unwrap_or(command)` under `cfg!(windows)`, the hashed handler then has `command_windows: None`), so `commandWindows`
 * is windowsHookLine's. `command` is only for a Codex elsewhere that reads the same hooks.json (WSL with CODEX_HOME on
 * this folder): the sh shim at its usual place under that computer's own home, `|| true`, so it does nothing there
 * unless Pending You is set up there too, and never blocks. sh would read the PowerShell line as a syntax error (exit 2,
 * which blocks a prompt).
 */
export function windowsHook(
  io: Pick<Io, 'env' | 'home'>,
  origin: string,
  app: AppId,
  sub: string,
): { ok: true; hook: WindowsHook } | { ok: false; why: string } {
  const line = windowsHookLine(io, origin, app, sub)
  if (!line.ok) return line
  return {
    ok: true,
    hook: {
      command: `"$HOME/.config/pendingyou/bin/pendingyou-hook" ${sub} --app ${app}${originArgs(origin)} || true`,
      commandWindows: line.text,
    },
  }
}

/** Windows' own folders, as bare a PATH as a program can be given there (the sh check's /usr/bin:/bin). */
export const windowsBarePath = (env: Io['env']) => {
  const root = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows'
  return `${root}\\System32;${root}`
}

const isFile = (path: string) =>
  stat(path).then(
    (info) => info.isFile(),
    () => false,
  )

/**
 * Runs the helper's launcher as Codex would on Windows (`%COMSPEC% /Q /D /C "<command> --check"`, the line passed as it
 * is), with a bare PATH and only the variables it needs, in its check mode: it finds Node and runs pendingyou's copy,
 * which says which Node it is, and nothing is signed in or printed. `exists`: whether the launcher is there (a test's
 * own, for a Windows path).
 */
export async function checkWindowsHelper(
  io: Pick<Io, 'env' | 'home' | 'run'>,
  origin: string,
  app: AppId = DEFAULT_APP,
  exists: (path: string) => Promise<boolean> = (path) => isFile(hostPath(path)),
): Promise<HelperCheck> {
  const path = windowsPaths(io).helper
  if (!(await exists(path))) return { ok: false, why: `${path} is gone` }
  const line = windowsHelperCommand(io, origin, app)
  if (!line.ok) return { ok: false, why: line.why }
  const root = io.env.SystemRoot || io.env.SYSTEMROOT || 'C:\\Windows'
  const comspec = io.env.ComSpec || io.env.COMSPEC || win32.join(root, 'System32', 'cmd.exe')
  const result = await io.run(comspec, ['/Q', '/D', '/C', `"${line.text} --check"`], 15_000, {
    verbatim: true,
    env: {
      USERPROFILE: io.env.USERPROFILE || io.home,
      SystemRoot: root,
      ComSpec: comspec,
      PATH: windowsBarePath(io.env),
      PATHEXT: DEFAULT_PATHEXT,
    },
  })
  return checkOutcome(result)
}
