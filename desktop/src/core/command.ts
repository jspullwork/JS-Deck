/**
 * "Open" targets may carry command-line arguments, e.g.
 *   C:\Program Files\Google\Chrome\Application\chrome_proxy.exe --profile-directory="Profile 4" --app-id=abc
 * (what Chrome writes into installed-web-app shortcuts). Split them into the program and the
 * argument string so the program can be started with those arguments.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface ParsedCommand {
  file: string;
  /** Raw argument text, passed to the program exactly as written (quotes included). */
  args: string;
}

const RUNNABLE = /\.(exe|com|bat|cmd)$/i;

/** Returns the program + arguments, or null if the target is a plain path / URL without arguments. */
export function parseCommand(target: string): ParsedCommand | null {
  const t = target.trim();
  if (!t) return null;
  // "C:\path with spaces\app.exe" --flag
  if (t.startsWith('"')) {
    const end = t.indexOf('"', 1);
    if (end < 0) return null;
    const file = t.slice(1, end);
    const args = t.slice(end + 1).trim();
    return args ? { file, args } : null;
  }
  // C:\path with spaces\app.exe --flag   (the path ends at the first ".exe" followed by a space)
  const m = /^(.+?\.(?:exe|com|bat|cmd))\s+(.+)$/i.exec(t);
  if (m && RUNNABLE.test(m[1])) return { file: m[1], args: m[2].trim() };
  return null;
}

/** The file part of a target (the whole target when it has no arguments). */
export function commandFile(target: string): string {
  return parseCommand(target)?.file ?? target.trim().replace(/^"(.*)"$/, '$1');
}

/** Starts a program with its raw argument string, detached from JS-Deck. */
export function runCommand(cmd: ParsedCommand): Promise<void> {
  if (!fs.existsSync(cmd.file)) return Promise.reject(new Error(`파일을 찾을 수 없습니다: ${cmd.file}`));
  return new Promise((resolve, reject) => {
    // windowsVerbatimArguments: Node must not re-quote the arguments; the user's quoting
    // (e.g. --profile-directory="Profile 4") is passed through untouched.
    // It also stops Node from quoting the program path itself, so a path with spaces
    // ("C:\Program Files\…") would reach the program split in pieces — quote it ourselves.
    const child = spawn(cmd.file, [cmd.args], {
      argv0: `"${cmd.file}"`,
      cwd: path.dirname(cmd.file),
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments: true,
    });
    child.once('error', (e) => reject(new Error(`실행하지 못했습니다: ${e.message}`)));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
