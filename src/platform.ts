// Which computer the command line is setting up, for the parts that differ on Windows (windows.ts): its path rules, how
// it finds a program on PATH, and where a Windows path is on this computer's own disk. A leaf module: it imports nothing
// of the command line's own.
import { posix, win32 } from 'node:path'
import type { Io } from './io.ts'

/**
 * The path module for the computer `io` is: Windows' on Windows, POSIX's elsewhere. On a real computer it's node:path's
 * own; a test on Linux that says `win32` gets real Windows paths (C:\Users\ann\.config\pendingyou\bin\…).
 */
export const pathFor = (io: Partial<Pick<Io, 'platform'>>) =>
  io.platform === 'win32' ? win32 : posix

/**
 * A Windows path as this computer's own file calls take it (0.47.0): as it is on Windows. Anywhere else the only way to
 * have one is a test that says `win32` over a POSIX home (`\tmp\x\.config\…`, path.win32's spelling of `/tmp/x/.config`),
 * and its slashes come back.
 */
export const hostPath = (path: string) =>
  process.platform === 'win32' ? path : path.replaceAll('\\', '/')

/** What Windows runs a program by when PATHEXT doesn't say (its own default). */
export const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD'

/** PATHEXT's extensions, lower case, in order. */
export const pathExts = (env: Io['env']) =>
  (env.PATHEXT || DEFAULT_PATHEXT)
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => /^\.[a-z0-9]+$/.test(ext))

/** PATH's folders on Windows: split on `;`, quotes taken off, only full paths (a drive's or a share's). */
export const windowsPathDirs = (env: Io['env']) =>
  (env.PATH ?? env.Path ?? '')
    .split(';')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1'))
    .filter((dir) => /^[A-Za-z]:[\\/]/.test(dir) || /^\\\\[^\\]/.test(dir))
