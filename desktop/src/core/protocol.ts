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
  /**
   * URL, file, folder or application path (optionally followed by arguments).
   * If the program is already running its window is brought to the front instead,
   * unless `alwaysNew` is set.
   */
  | { type: 'open'; target: string; alwaysNew?: boolean }
  | { type: 'media'; command: MediaCommand }
  /** Navigate the pressing device to another page (folder). */
  | { type: 'page'; pageId: string }
  /** Navigate back to the previous page. */
  | { type: 'back' }
  /** Move to the next / previous top-level page (Profile.pageOrder). */
  | { type: 'pageNext' }
  | { type: 'pagePrev' }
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
  /** Background color: #RRGGBB, or #RRGGBBAA with opacity ("transparent" = opacity 0, older profiles) */
  color?: string;
  /** Title / text color: #RRGGBB or #RRGGBBAA. Also used for live readouts, bars and marks. */
  textColor?: string;
  /** Where the title is drawn. Default: bottom. */
  titlePosition?: TitlePosition;
  /** Default: medium. */
  titleSize?: TitleSize;
  action: KeyAction;
  /** Runs instead of `action` when the key is held for LONG_PRESS_MS. */
  longAction?: KeyAction;
  /**
   * Holding the key repeats `action` (e.g. volume up/down): once on touch, then every
   * `intervalMs` after an initial REPEAT_DELAY_MS. Timed by the phone. Excludes longAction.
   */
  repeat?: { intervalMs: number };
  /**
   * Makes this a two-state key. State 0 uses the fields above; state 1 uses these
   * (missing appearance fields fall back to state 0). Each press runs the current
   * state's action, then flips the state.
   */
  toggle?: ToggleState;
  /**
   * Live key: the PC redraws its icon/title every second (clock, timer, usage meters).
   * Timer/stopwatch keys handle presses themselves (short = start/pause, long = reset).
   */
  live?: LiveSpec;
}

export type LiveSpec =
  | { kind: 'clock'; format?: 'time' | 'timeSeconds' | 'date' }
  | { kind: 'timer'; seconds: number }
  | { kind: 'stopwatch' }
  /** CPU, memory and GPU usage together, one row each. */
  | { kind: 'system' }
  /** Real speaker / microphone state (mute + volume) of the PC; pressing toggles mute. */
  | { kind: 'speaker' }
  | { kind: 'mic' }
  /** Single meters (older configs; the editor now offers `system` instead). */
  | { kind: 'cpu' }
  | { kind: 'memory' }
  | { kind: 'gpu' };

/** One row of a multi-meter live key. `value` is a percentage, or null while unknown. */
export interface Meter {
  label: string;
  value: number | null;
}

export type TitlePosition = 'top' | 'middle' | 'bottom' | 'hidden';
export type TitleSize = 'small' | 'medium' | 'large';

export interface ToggleState {
  action: KeyAction;
  title?: string;
  icon?: string;
  image?: string;
  color?: string;
  textColor?: string;
}

/** How long a key must be held to count as a long press (phone side). */
export const LONG_PRESS_MS = 500;
/** Hold time before a repeating key starts repeating (phone side). */
export const REPEAT_DELAY_MS = 400;

export interface Page {
  id: string;
  name: string;
  /** Key index (row-major, 0-based) -> key */
  keys: Record<string, KeyConfig>;
  /**
   * Keys that fall outside the grid after it was made smaller, by "row,col". Kept (not sent to
   * phones) so they come back in the same place when the grid grows again.
   */
  hidden?: Record<string, KeyConfig>;
  /** This page's own button grid. Missing: the profile's rows / cols. */
  rows?: number;
  cols?: number;
}

/** The button grid of a page: its own size, or the profile's. */
export function pageGrid(profile: Pick<Profile, 'rows' | 'cols'>, page: Pick<Page, 'rows' | 'cols'> | undefined): { rows: number; cols: number } {
  return { rows: page?.rows ?? profile.rows, cols: page?.cols ?? profile.cols };
}

export interface Profile {
  id: string;
  name: string;
  rows: number;
  cols: number;
  homePageId: string;
  /**
   * Top-level pages the phone can flip through, in order. Pages not listed here are
   * folders, reachable only through a `page` key. Missing = [homePageId].
   */
  pageOrder?: string[];
  pages: Record<string, Page>;
  /** Picture behind the keys on the phone. `dim` 0..0.9 darkens it so keys stay readable. */
  background?: { image: string; dim?: number };
}

/** File format for profile import/export. */
export interface ProfileFile {
  format: 'jsdeck-profile';
  version: 1;
  exportedAt: string;
  profile: Profile;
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
  /**
   * Phones with the 'images' capability get this id instead of `image`; the picture itself
   * arrives once in an 'images' message and is reused for every page after that.
   */
  imageId?: string;
  color?: string;
  textColor?: string;
  /** Action type of the current state, so the phone can e.g. show a folder hint. */
  kind: KeyAction['type'];
  titlePosition?: TitlePosition;
  titleSize?: TitleSize;
  /** The key has a long-press action: the phone must wait to tell short from long. */
  hasLong?: boolean;
  /** Repeat the press every this many ms while held (see KeyConfig.repeat). */
  repeatMs?: number;
  /** Toggle key currently in its second state. */
  toggled?: boolean;
  /** Live keys: 0..1 fill of a bar along the bottom (usage meters, timer remaining). */
  progress?: number;
  /**
   * Multi-meter live key (system usage): drawn as rows of label + bar + percent instead of
   * icon/title. Older phones ignore it and fall back to `title`, which carries the same numbers.
   */
  meters?: Meter[];
  /**
   * Stopwatch state so the phone can draw hundredths itself (a 100 Hz push would be wasteful):
   * shown time = elapsedMs + (running ? time since this message arrived : 0).
   */
  stopwatch?: { running: boolean; elapsedMs: number };
}

export type ClientMessage =
  | {
      type: 'hello';
      v: number;
      deviceId: string;
      deviceName: string;
      platform: string;
      token?: string;
      /** Optional features the phone understands. 'images': key pictures by id (see 'images'). */
      caps?: string[];
      /**
       * Picture ids the phone still holds from an earlier connection to this PC (ids are
       * content hashes, so a changed picture has a new id). The PC doesn't send these again.
       */
      have?: string[];
    }
  | { type: 'pair'; code: string }
  | { type: 'press'; pageId: string; index: number; long?: boolean }
  /** Flip between top-level pages (page indicator on the phone). */
  | { type: 'navigate'; dir: 'next' | 'prev' }
  | { type: 'ping'; t?: number };

export type ServerMessage =
  | { type: 'welcome'; v: number; serverId: string; serverName: string; authed: boolean }
  | { type: 'paired'; token: string }
  /** locked: too many wrong codes, try again later. closed: the JS-Deck window on the PC is not open. */
  | { type: 'pairFailed'; reason: 'badCode' | 'expired' | 'tooManyAttempts' | 'locked' | 'closed' }
  | {
      type: 'layout';
      pageId: string;
      pageName: string;
      rows: number;
      cols: number;
      canGoBack: boolean;
      /** Position among top-level pages; absent inside a folder. */
      pageIndex?: number;
      pageCount?: number;
      keys: WireKey[];
      /** Deck background: by id for phones with the 'images' capability, inline otherwise. */
      background?: { image?: string; imageId?: string; dim: number };
    }
  | { type: 'keyResult'; pageId: string; index: number; ok: boolean; error?: string }
  /** Key pictures by id (data: URLs). Sent before the layout that needs them, then the rest in the background. */
  | { type: 'images'; images: Record<string, string> }
  /** Partial update: replaces these keys of the current page (live keys, ~1/s). */
  | { type: 'keys'; pageId: string; keys: WireKey[] }
  | { type: 'error'; code: string; message: string }
  | { type: 'pong'; t?: number }
  /** Phone-side settings chosen on the PC (sent after auth and whenever they change). */
  | { type: 'settings'; screenTimeoutMinutes: number }
  /** Device was revoked on the PC; the phone should forget its token. */
  | { type: 'revoked' };
