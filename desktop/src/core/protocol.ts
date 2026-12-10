/**
 * JS-Deck wire protocol (v1). Mirrored by mobile/lib/protocol/messages.dart.
 * See docs/PROTOCOL.md for the full description.
 */
export const PROTOCOL_VERSION = 1;
/** mDNS service type: _jsdeck._tcp */
export const SERVICE_TYPE = 'jsdeck';
export const DEFAULT_PORT = 47800;

// ---------- Profile / configuration model (stored on the PC) ----------

export type MediaCommand = 'playpause' | 'next' | 'prev' | 'stop' | 'volup' | 'voldown' | 'mute';

export type KeyAction =
  | { type: 'none' }
  /** Key combo, e.g. ["mod","shift","s"]. "mod" = Cmd on macOS, Ctrl elsewhere. */
  | { type: 'hotkey'; keys: string[] }
  /** Insert text. "paste" (default) goes through the clipboard and supports any language. */
  | { type: 'text'; text: string; method?: 'paste' | 'type' }
  /** URL, file, folder or application path. */
  | { type: 'open'; target: string }
  | { type: 'media'; command: MediaCommand }
  /** Navigate the pressing device to another page (folder). */
  | { type: 'page'; pageId: string }
  /** Navigate back to the previous page. */
  | { type: 'back' }
  /** Wait before the next step (used inside multi actions). */
  | { type: 'delay'; ms: number }
  /**
   * Run several actions in order. `delayMs` is a legacy gap applied between every step;
   * new configs use explicit `delay` steps instead.
   */
  | { type: 'multi'; steps: KeyAction[]; delayMs?: number };

export interface KeyConfig {
  title?: string;
  /** Emoji or short text shown large on the key. */
  icon?: string;
  /** Optional image as a data: URL (PNG/JPEG). Overrides icon. */
  image?: string;
  /** Background color, #RRGGBB */
  color?: string;
  /** Title color, #RRGGBB */
  textColor?: string;
  action: KeyAction;
}

export interface Page {
  id: string;
  name: string;
  /** Key index (row-major, 0-based) -> key */
  keys: Record<string, KeyConfig>;
}

export interface Profile {
  id: string;
  name: string;
  rows: number;
  cols: number;
  homePageId: string;
  pages: Record<string, Page>;
}

export interface PairedDevice {
  deviceId: string;
  name: string;
  platform: string;
  /** sha256(token) hex — the raw token lives only on the phone. */
  tokenHash: string;
  pairedAt: string;
  lastSeen?: string;
}

// ---------- Wire messages ----------

/** Key as sent to the phone (action details stay on the PC). */
export interface WireKey {
  index: number;
  title?: string;
  icon?: string;
  image?: string;
  color?: string;
  textColor?: string;
  /** Action type, so the phone can e.g. show a folder hint. */
  kind: KeyAction['type'];
}

export type ClientMessage =
  | { type: 'hello'; v: number; deviceId: string; deviceName: string; platform: string; token?: string }
  | { type: 'pair'; code: string }
  | { type: 'press'; pageId: string; index: number }
  | { type: 'ping'; t?: number };

export type ServerMessage =
  | { type: 'welcome'; v: number; serverId: string; serverName: string; authed: boolean }
  | { type: 'paired'; token: string }
  | { type: 'pairFailed'; reason: 'badCode' | 'expired' | 'tooManyAttempts' }
  | {
      type: 'layout';
      pageId: string;
      pageName: string;
      rows: number;
      cols: number;
      canGoBack: boolean;
      keys: WireKey[];
    }
  | { type: 'keyResult'; pageId: string; index: number; ok: boolean; error?: string }
  | { type: 'error'; code: string; message: string }
  | { type: 'pong'; t?: number }
  /** Device was revoked on the PC; the phone should forget its token. */
  | { type: 'revoked' };
