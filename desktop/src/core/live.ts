/**
 * Live keys: values the PC redraws every second (clock, timer, stopwatch, CPU/memory/GPU usage).
 * Timer/stopwatch state lives here and is shared by every phone, like toggle state.
 */
import * as os from 'node:os';
import { spawn, ChildProcess } from 'node:child_process';
import type { KeyConfig, LiveSpec, WireKey } from './protocol';
import { AudioSampler, FakeAudio } from './audio';

/** Fields that override the key's static appearance. */
export type LiveView = Pick<WireKey, 'icon' | 'title' | 'color' | 'progress' | 'meters' | 'stopwatch'>;

interface ClockState {
  running: boolean;
  /** Accumulated ms before the current run. */
  elapsedMs: number;
  /** Date.now() when the current run started. */
  startedAt: number;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const DAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** mm:ss:cc (hundredths), or h:mm:ss:cc past an hour. */
export function formatStopwatch(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 10)); // hundredths
  const cs = total % 100;
  const s = Math.floor(total / 100) % 60;
  const m = Math.floor(total / 6000) % 60;
  const h = Math.floor(total / 360000);
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}:${pad2(cs)}` : `${pad2(m)}:${pad2(s)}:${pad2(cs)}`;
}

/** mm:ss, or h:mm:ss past an hour. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

// ---------------- system metrics ----------------

class CpuSampler {
  private prev = os.cpus().map((c) => c.times);
  private value = 0;

  /** Usage % since the previous call (call about once a second). */
  sample(): number {
    const now = os.cpus().map((c) => c.times);
    let idle = 0;
    let total = 0;
    now.forEach((t, i) => {
      const p = this.prev[i] ?? t;
      const d = (k: keyof typeof t) => t[k] - p[k];
      const all = d('user') + d('nice') + d('sys') + d('irq') + d('idle');
      idle += d('idle');
      total += all;
    });
    this.prev = now;
    if (total > 0) this.value = Math.round((1 - idle / total) * 100);
    return this.value;
  }
}

/**
 * GPU usage on Windows: sum of the "3D" engine utilization counters (what Task Manager shows),
 * read by one long-lived PowerShell process. Started on demand, stopped when no GPU key is shown.
 * The English counter path works on localized Windows too.
 */
class GpuSampler {
  private proc?: ChildProcess;
  private value: number | null = null;
  private lastUsed = 0;
  private stopTimer?: NodeJS.Timeout;

  get(): number | null {
    this.lastUsed = Date.now();
    if (!this.proc && process.platform === 'win32') this.start();
    return this.value;
  }

  private start(): void {
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      '$parent = [int]$env:JSDECK_PARENT_PID',
      'while ($true) {',
      '  if (-not (Get-Process -Id $parent -ErrorAction SilentlyContinue)) { exit }',
      "  $s = (Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage').CounterSamples",
      "  if ($s) { [Console]::Out.WriteLine([math]::Round(($s | Measure-Object CookedValue -Sum).Sum)) } else { [Console]::Out.WriteLine('NA') }",
      '  Start-Sleep -Milliseconds 500',
      '}',
    ].join('\n');
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      // The sampler exits by itself when this process is gone (crash / forced quit included).
      env: { ...process.env, JSDECK_PARENT_PID: String(process.pid) },
    });
    this.proc = proc;
    let buf = '';
    proc.stdout!.on('data', (d) => {
      buf += d.toString();
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        const n = Number(line);
        this.value = Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : null;
      }
    });
    proc.on('exit', () => {
      if (this.proc === proc) this.proc = undefined;
    });
    proc.on('error', () => {
      if (this.proc === proc) this.proc = undefined;
    });
    // Stop the sampler when nobody has looked at a GPU key for a while.
    this.stopTimer = setInterval(() => {
      if (Date.now() - this.lastUsed > 15_000) this.stop();
    }, 5_000);
    this.stopTimer.unref();
  }

  stop(): void {
    if (this.stopTimer) clearInterval(this.stopTimer);
    this.stopTimer = undefined;
    this.proc?.kill();
    this.proc = undefined;
    this.value = null;
  }
}

// ---------------- live manager ----------------

export class LiveManager {
  private readonly clocks = new Map<string, ClockState>();
  private readonly cpu = new CpuSampler();
  private readonly gpu = new GpuSampler();
  private readonly audio: AudioSampler | FakeAudio;

  constructor(opts: { dryRun?: boolean } = {}) {
    this.audio = opts.dryRun ? new FakeAudio() : new AudioSampler();
  }

  /** Called when something changes outside a tick (e.g. muted from the keyboard): push keys now. */
  set onChange(cb: (() => void) | undefined) {
    this.audio.onChange = cb;
  }
  private cpuValue = 0;
  private cpuSampledAt = 0;

  private cpuPercent(): number {
    // Several keys / sessions may ask in the same tick; sample at most twice a second.
    if (Date.now() - this.cpuSampledAt > 500) {
      this.cpuValue = this.cpu.sample();
      this.cpuSampledAt = Date.now();
    }
    return this.cpuValue;
  }

  private state(id: string): ClockState {
    let s = this.clocks.get(id);
    if (!s) {
      s = { running: false, elapsedMs: 0, startedAt: 0 };
      this.clocks.set(id, s);
    }
    return s;
  }

  private elapsed(s: ClockState, now: number): number {
    return s.elapsedMs + (s.running ? now - s.startedAt : 0);
  }

  /** Timer/stopwatch keys take presses themselves. Returns true if handled. */
  press(id: string, spec: LiveSpec, long: boolean): boolean {
    if (spec.kind === 'speaker' || spec.kind === 'mic') {
      this.audio.toggle(spec.kind);
      return true;
    }
    if (spec.kind !== 'timer' && spec.kind !== 'stopwatch') return false;
    const now = Date.now();
    const s = this.state(id);
    const finished = spec.kind === 'timer' && this.elapsed(s, now) >= spec.seconds * 1000;
    if (long || finished) {
      // Reset (a finished timer also resets on a short press, to stop the alarm).
      s.running = false;
      s.elapsedMs = 0;
    } else if (s.running) {
      s.elapsedMs = this.elapsed(s, now);
      s.running = false;
    } else {
      s.startedAt = now;
      s.running = true;
    }
    return true;
  }

  /** Whether a key handles long presses on its own (the phone must then wait to tell them apart). */
  static hasBuiltInLong(spec: LiveSpec | undefined): boolean {
    return spec?.kind === 'timer' || spec?.kind === 'stopwatch';
  }

  view(id: string, key: KeyConfig, now = Date.now()): LiveView | undefined {
    const spec = key.live;
    if (!spec) return undefined;
    const title = (fallback: string) => key.title || fallback;
    switch (spec.kind) {
      case 'clock': {
        const d = new Date(now);
        const date = `${d.getMonth() + 1}월 ${d.getDate()}일 (${DAYS[d.getDay()]})`;
        const time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
        if (spec.format === 'date') return { icon: `${d.getDate()}`, title: date };
        if (spec.format === 'timeSeconds') return { icon: `${time}:${pad2(d.getSeconds())}`, title: key.title || date };
        return { icon: time, title: key.title || date };
      }
      case 'timer': {
        const totalMs = Math.max(1, spec.seconds) * 1000;
        const s = this.state(id);
        const left = totalMs - this.elapsed(s, now);
        if (left <= 0) {
          // Done: blink red until pressed.
          const blink = Math.floor(now / 1000) % 2 === 0;
          if (s.running) {
            s.running = false;
            s.elapsedMs = totalMs;
          }
          return { icon: '00:00', title: '완료!', color: blink ? '#d93a3a' : '#5a1f1f', progress: 0 };
        }
        // Round up so a 5:00 timer shows 05:00 → 04:59 → … → 00:01 → done.
        const shown = formatDuration(Math.ceil(left / 1000) * 1000);
        const status = s.running ? '' : s.elapsedMs > 0 ? '일시정지' : '';
        return { icon: shown, title: status || title('타이머'), progress: left / totalMs };
      }
      case 'stopwatch': {
        const s = this.state(id);
        const ms = this.elapsed(s, now);
        const status = !s.running && s.elapsedMs > 0 ? '일시정지' : '';
        // icon: fallback for older phones (updated once a second); newer phones animate from `stopwatch`.
        return {
          icon: formatStopwatch(ms),
          title: status || title('스톱워치'),
          stopwatch: { running: s.running, elapsedMs: Math.round(ms) },
        };
      }
      case 'system': {
        const cpu = this.cpuPercent();
        const mem = Math.round((1 - os.freemem() / os.totalmem()) * 100);
        const gpu = this.gpu.get();
        const meters = [
          { label: 'CPU', value: cpu },
          { label: 'MEM', value: mem },
          { label: 'GPU', value: gpu },
        ];
        // Title doubles as the fallback for phones that don't draw meters yet.
        const text = meters.map((m) => `${m.label} ${m.value === null ? '--' : m.value + '%'}`).join(' · ');
        return { icon: '', title: text, meters };
      }
      case 'speaker': {
        const s = this.audio.get().speaker;
        if (!s) return { icon: '🔈', title: process.platform === 'win32' ? '--' : 'Windows 전용' };
        if (s.muted) return { icon: '🔇', title: key.title || '음소거', color: '#8a2d2d', progress: s.volume / 100 };
        const icon = s.volume === 0 ? '🔈' : s.volume < 50 ? '🔉' : '🔊';
        return { icon, title: `${s.volume}%`, progress: s.volume / 100 };
      }
      case 'mic': {
        const m = this.audio.get().mic;
        if (!m) return { icon: '🎙️', title: process.platform === 'win32' ? '마이크 없음' : 'Windows 전용' };
        if (m.muted) return { icon: '🎙️', title: '마이크 꺼짐', color: '#8a2d2d' };
        return { icon: '🎙️', title: key.title || '마이크 켜짐' };
      }
      case 'cpu': {
        const p = this.cpuPercent();
        return { icon: `${p}%`, title: title('CPU'), progress: p / 100 };
      }
      case 'memory': {
        const total = os.totalmem();
        const used = total - os.freemem();
        const p = Math.round((used / total) * 100);
        const gb = (n: number) => (n / 1024 ** 3).toFixed(n >= 10 * 1024 ** 3 ? 0 : 1);
        return { icon: `${p}%`, title: key.title || `메모리 ${gb(used)}/${gb(total)}G`, progress: p / 100 };
      }
      case 'gpu': {
        const p = this.gpu.get();
        if (p === null) {
          return { icon: '--', title: process.platform === 'win32' ? title('GPU') : 'GPU (Windows 전용)', progress: 0 };
        }
        return { icon: `${p}%`, title: title('GPU'), progress: p / 100 };
      }
    }
  }

  dispose(): void {
    this.gpu.stop();
    this.audio.stop();
  }
}
