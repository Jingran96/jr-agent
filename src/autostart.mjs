// 开机自动在后台开 jr-agent 的本机服务：装到桌面的图标点开就能用，不用每次先在终端里 jot open。
// macOS 用 LaunchAgent，Linux 用 systemd 的用户服务，Windows 放一个隐藏窗口的启动脚本到“启动”文件夹。
// 只管本机这个用户，不要管理员权限；关掉就是把这个文件删了。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DATA, PORT, ROOT } from './config.mjs';

const LABEL = 'com.jr-agent.server';
const home = os.homedir();
const server = () => path.join(ROOT, 'src', 'server.mjs');
const logFile = () => path.join(DATA, 'state', 'server.log');
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function target() {
  if (process.platform === 'darwin') return path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'jr-agent.vbs');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'systemd', 'user', 'jr-agent.service');
}

const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 15_000 }, (err, out, errOut) => resolve({ ok: !err, out: String(out || errOut || '') })));

export function autostartStatus() {
  const file = target();
  return { on: fs.existsSync(file), file, platform: process.platform };
}

export async function autostartOn() {
  const file = target();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(path.dirname(logFile()), { recursive: true });
  const env = { JOT_PORT: String(PORT), ...(process.env.JOT_DATA ? { JOT_DATA: DATA } : {}) };
  if (process.platform === 'darwin') {
    const envXml = Object.entries(env).map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`).join('');
    fs.writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(server())}</string></array>
<key>WorkingDirectory</key><string>${xml(ROOT)}</string>
<key>EnvironmentVariables</key><dict>${envXml}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>StandardOutPath</key><string>${xml(logFile())}</string>
<key>StandardErrorPath</key><string>${xml(logFile())}</string>
</dict></plist>
`);
    await run('launchctl', ['unload', file]);
    await run('launchctl', ['load', '-w', file]);
  } else if (process.platform === 'win32') {
    const q = (s) => `""${s}""`;
    const sets = Object.entries(env).map(([k, v]) => `sh.Environment("Process")("${k}") = "${v}"`).join('\n');
    fs.writeFileSync(file, `Set sh = CreateObject("WScript.Shell")\n${sets}\nsh.CurrentDirectory = "${ROOT}"\nsh.Run "${q(process.execPath)} ${q(server())}", 0, False\n`);
    await run('wscript', [file]);
  } else {
    const envLines = Object.entries(env).map(([k, v]) => `Environment=${k}=${v}`).join('\n');
    fs.writeFileSync(file, `[Unit]\nDescription=jr-agent 本机服务\n\n[Service]\nExecStart=${process.execPath} ${server()}\nWorkingDirectory=${ROOT}\n${envLines}\nRestart=on-failure\n\n[Install]\nWantedBy=default.target\n`);
    await run('systemctl', ['--user', 'daemon-reload']);
    await run('systemctl', ['--user', 'enable', '--now', 'jr-agent.service']);
  }
  return autostartStatus();
}

export async function autostartOff() {
  const file = target();
  if (process.platform === 'darwin') await run('launchctl', ['unload', '-w', file]);
  else if (process.platform !== 'win32') await run('systemctl', ['--user', 'disable', 'jr-agent.service']);
  fs.rmSync(file, { force: true });
  return autostartStatus();
}
