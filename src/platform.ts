// Which computer the command line is setting up, for the parts that differ on Windows (windows.ts): its path rules and
// how it finds a program on PATH. A leaf module: it imports nothing of the command line's own.
import { posix, win32 } from 'node:path'
import type { Io } from './io.ts'

/**
 * The path module for the computer `io` is: Windows' on Windows, POSIX's elsewhere. On a real computer it's node:path's
 * own; a test on Linux that says `win32` gets real Windows paths (C:\Users\ann\.config\pendingyou\bin\…).
 */
export const pathFor = (io: Partial<Pick<Io, 'platform'>>) =>
  io.platform === 'win32' ? win32 : posix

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
