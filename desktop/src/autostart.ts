/**
 * Start JS-Deck when the user logs in to Windows.
 *
 * Uses a Task Scheduler task with a logon trigger instead of the usual "Run" registry entry:
 * Windows starts everything in the Run list several seconds after logon (to keep logon
 * smooth), while a logon task starts right away, so the deck is ready before the other startup
 * programs. If the task can't be created (e.g. blocked by policy), falls back to the Run entry.
 */
import { app } from 'electron';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/** Task name; one per Windows user (task names are shared by all users of the PC). */
export function taskName(user = process.env.USERNAME ?? os.userInfo().username): string {
  return `JS-Deck - ${user}`;
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function taskXml(exe: string): string {
  const user = `${process.env.USERDOMAIN ?? os.hostname()}\\${process.env.USERNAME ?? os.userInfo().username}`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>JS-Deck: Windows에 로그인하면 바로 트레이에서 시작합니다. (JS-Deck 설정에서 켜고 끕니다)</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${xmlEscape(user)}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xmlEscape(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(exe)}</Command>
      <Arguments>--hidden</Arguments>
    </Exec>
  </Actions>
</Task>
`;
}

function schtasks(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('schtasks.exe', args, { windowsHide: true, timeout: 15_000 }, (err, _out, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim()));
      else resolve();
    });
  });
}

/** Creates (or replaces) the logon task. Exported for tests. */
export async function createTask(exe: string, name = taskName()): Promise<void> {
  const file = path.join(os.tmpdir(), `jsdeck-task-${process.pid}.xml`);
  // schtasks wants the XML as UTF-16 with a byte order mark.
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml(exe), 'utf16le')]));
  try {
    await schtasks(['/Create', '/TN', name, '/XML', file, '/F']);
  } finally {
    fs.rmSync(file, { force: true });
  }
}

export async function deleteTask(name = taskName()): Promise<void> {
  try {
    await schtasks(['/Delete', '/TN', name, '/F']);
  } catch {
    /* not there */
  }
}

/**
 * Turns start-at-login on or off (installed app on Windows only). Recreating the task on every
 * start keeps its path right after an update or a move.
 */
export async function applyAutostart(enabled: boolean): Promise<void> {
  if (!app.isPackaged || process.platform !== 'win32') {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
    return;
  }
  if (!enabled) {
    await deleteTask();
    app.setLoginItemSettings({ openAtLogin: false, args: ['--hidden'] });
    return;
  }
  try {
    await createTask(process.execPath);
    // The task replaces the old Run entry (otherwise Windows would start it twice).
    app.setLoginItemSettings({ openAtLogin: false, args: ['--hidden'] });
  } catch (e: any) {
    console.warn('[autostart] scheduled task failed, using the Run entry instead:', e?.message ?? e);
    app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
  }
}
