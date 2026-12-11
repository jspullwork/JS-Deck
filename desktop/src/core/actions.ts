import { spawn } from 'node:child_process';
import type { KeyAction } from './protocol';
import type { InputDriver } from './input';
import { parseCommand, runCommand } from './command';

/** Opens a URL / file / app. Electron supplies an implementation based on `shell`. */
export type Opener = (target: string, opts?: { focusExisting?: boolean }) => Promise<void>;

/** Fallback opener for headless mode. */
export const spawnOpener: Opener = async (target) => {
  const command = parseCommand(target);
  if (command) return runCommand(command);
  const [cmd, args] =
    process.platform === 'win32'
      ? ['explorer.exe', [target]]
      : process.platform === 'darwin'
        ? ['open', [target]]
        : ['xdg-open', [target]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.on('error', (e) => console.error('[open] failed:', e.message));
  child.unref();
};

/** Navigation requests are handled by the session, not the OS. */
export interface NavigationTarget {
  goToPage(pageId: string): void;
  goBack(): void;
  /** Move among top-level pages: +1 next, -1 previous. */
  stepPage(delta: 1 | -1): void;
}

const MAX_MULTI_DEPTH = 4;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ActionRunner {
  constructor(
    private readonly input: InputDriver,
    private readonly opener: Opener,
  ) {}

  async run(action: KeyAction, nav: NavigationTarget, depth = 0): Promise<void> {
    switch (action.type) {
      case 'none':
        return;
      case 'hotkey':
        return this.input.hotkey(action.keys);
      case 'text':
        return action.method === 'type' ? this.input.typeText(action.text) : this.input.pasteText(action.text);
      case 'open':
        if (!action.target) throw new Error('open action has no target');
        return this.opener(action.target, { focusExisting: action.alwaysNew !== true });
      case 'media':
        return this.input.media(action.command);
      case 'page':
        return nav.goToPage(action.pageId);
      case 'back':
        return nav.goBack();
      case 'pageNext':
        return nav.stepPage(1);
      case 'pagePrev':
        return nav.stepPage(-1);
      case 'delay':
        await sleep(Math.max(0, Math.min(Number(action.ms) || 0, 60_000)));
        return;
      case 'multi': {
        if (depth >= MAX_MULTI_DEPTH) throw new Error('multi action nested too deeply');
        for (const [i, step] of action.steps.entries()) {
          if (i > 0 && action.delayMs) await sleep(Math.min(action.delayMs, 10_000));
          await this.run(step, nav, depth + 1);
        }
        return;
      }
      default:
        throw new Error(`Unknown action type: ${(action as any).type}`);
    }
  }
}
