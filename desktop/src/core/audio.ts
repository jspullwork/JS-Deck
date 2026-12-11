/**
 * Windows speaker / microphone state (mute + volume) read from Core Audio, and mute toggling.
 *
 * One long-lived PowerShell process hosts a small C# helper: it prints the state whenever it
 * changes (checked every 500 ms, and right after a toggle) and takes "toggle out" / "toggle in"
 * commands on stdin. Toggling therefore needs no new process and the key updates at once.
 * The helper exits by itself when JS-Deck goes away (stdin closes or the parent PID is gone),
 * so a crash can't leave it running.
 */
import { spawn, ChildProcess } from 'node:child_process';

export interface AudioEndpointState {
  muted: boolean;
  /** 0..100 */
  volume: number;
}

export interface AudioState {
  speaker: AudioEndpointState | null;
  mic: AudioEndpointState | null;
}

const HELPER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
namespace JsDeckAudio {
  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(); int UnregisterControlChangeNotify(); int GetChannelCount(); int SetMasterVolumeLevel();
    int SetMasterVolumeLevelScalar(float level, Guid ctx);
    int GetMasterVolumeLevel();
    int GetMasterVolumeLevelScalar(out float level);
    int SetChannelVolumeLevel(); int SetChannelVolumeLevelScalar(); int GetChannelVolumeLevel(); int GetChannelVolumeLevelScalar();
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid ctx);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice { int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, out IAudioEndpointVolume aev); }
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator { int EnumAudioEndpoints(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }

  public static class Helper {
    // dataFlow 0 = speakers (render), 1 = microphone (capture). Re-read every time so a
    // change of default device (e.g. plugging in a headset) is followed.
    static IAudioEndpointVolume Endpoint(int flow) {
      var en = (IMMDeviceEnumerator)new MMDeviceEnumerator();
      IMMDevice dev;
      if (en.GetDefaultAudioEndpoint(flow, 1, out dev) != 0 || dev == null) return null;
      Guid iid = typeof(IAudioEndpointVolume).GUID;
      IAudioEndpointVolume v;
      if (dev.Activate(ref iid, 23, IntPtr.Zero, out v) != 0) return null;
      return v;
    }
    static string State(int flow) {
      try {
        var v = Endpoint(flow);
        if (v == null) return "none";
        bool m; float l;
        v.GetMute(out m);
        v.GetMasterVolumeLevelScalar(out l);
        return (m ? "1" : "0") + "," + (int)Math.Round(l * 100);
      } catch { return "none"; }
    }
    static void Toggle(int flow) {
      try {
        var v = Endpoint(flow);
        if (v == null) return;
        bool m;
        v.GetMute(out m);
        v.SetMute(!m, Guid.Empty);
      } catch { }
    }
    public static void Run(int parentPid) {
      var wake = new AutoResetEvent(false);
      var reader = new Thread(() => {
        string line;
        while ((line = Console.In.ReadLine()) != null) {
          if (line == "toggle out") Toggle(0);
          else if (line == "toggle in") Toggle(1);
          wake.Set();
        }
        Environment.Exit(0); // JS-Deck closed our stdin: it is gone
      });
      reader.IsBackground = true;
      reader.Start();
      string last = null;
      while (true) {
        try { System.Diagnostics.Process.GetProcessById(parentPid); } catch { Environment.Exit(0); }
        string s = "out=" + State(0) + ";in=" + State(1);
        if (s != last) { Console.Out.WriteLine(s); Console.Out.Flush(); last = s; }
        wake.WaitOne(500);
      }
    }
  }
}
'@
[JsDeckAudio.Helper]::Run([int]$env:JSDECK_PARENT_PID)
`;

function parseEndpoint(s: string | undefined): AudioEndpointState | null {
  if (!s || s === 'none') return null;
  const [m, v] = s.split(',');
  const volume = Number(v);
  return Number.isFinite(volume) ? { muted: m === '1', volume } : null;
}

/** Same surface as AudioSampler; used in dry-run so tests never touch the PC's real audio. */
export class FakeAudio {
  private state: AudioState = { speaker: { muted: false, volume: 50 }, mic: { muted: false, volume: 80 } };
  onChange?: () => void;
  get(): AudioState {
    return this.state;
  }
  toggle(device: 'speaker' | 'mic'): void {
    const cur = this.state[device]!;
    this.state = { ...this.state, [device]: { ...cur, muted: !cur.muted } };
    setTimeout(() => this.onChange?.(), 10);
  }
  stop(): void {}
}

export class AudioSampler {
  private proc?: ChildProcess;
  private state: AudioState = { speaker: null, mic: null };
  private lastUsed = 0;
  private stopTimer?: NodeJS.Timeout;
  /** No restart before this time (the helper keeps dying, e.g. PowerShell blocked by policy). */
  private retryAt = 0;
  private retryDelay = 0;
  /** Called whenever the state changes (so the PC can push the keys right away). */
  onChange?: () => void;

  /** Current state; starts the helper on first use (Windows only). */
  get(): AudioState {
    this.lastUsed = Date.now();
    if (!this.proc && process.platform === 'win32' && Date.now() >= this.retryAt) this.start();
    return this.state;
  }

  toggle(device: 'speaker' | 'mic'): void {
    this.get();
    this.proc?.stdin?.write(device === 'speaker' ? 'toggle out\n' : 'toggle in\n');
  }

  private start(): void {
    if (this.stopTimer) clearInterval(this.stopTimer);
    const startedAt = Date.now();
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', HELPER], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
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
        const m = /^out=([^;]*);in=(.*)$/.exec(line);
        if (!m) continue;
        this.state = { speaker: parseEndpoint(m[1]), mic: parseEndpoint(m[2]) };
        this.onChange?.();
      }
    });
    const gone = () => {
      if (this.proc !== proc) return;
      this.proc = undefined;
      // Died on its own within seconds: wait before trying again (30 s, doubling up to 10 min),
      // instead of starting PowerShell every second while the key is on screen.
      if (Date.now() - startedAt < 10_000) {
        this.retryDelay = Math.min(600_000, this.retryDelay ? this.retryDelay * 2 : 30_000);
        this.retryAt = Date.now() + this.retryDelay;
        console.warn(`[audio] helper exited right away; retrying in ${this.retryDelay / 1000}s`);
      } else {
        this.retryDelay = 0;
      }
    };
    proc.on('exit', gone);
    proc.on('error', gone);
    proc.stdin!.on('error', () => {});
    // Stop the helper when no audio key has been shown for a while.
    this.stopTimer = setInterval(() => {
      if (Date.now() - this.lastUsed > 15_000) this.stop();
    }, 5_000);
    this.stopTimer.unref();
  }

  stop(): void {
    if (this.stopTimer) clearInterval(this.stopTimer);
    this.stopTimer = undefined;
    this.proc?.stdin?.end();
    this.proc?.kill();
    this.proc = undefined;
    this.state = { speaker: null, mic: null };
  }
}
