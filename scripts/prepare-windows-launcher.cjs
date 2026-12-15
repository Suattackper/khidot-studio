const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const appDirectory = path.resolve(__dirname, '..', 'dist', 'win-unpacked');
const appExecutable = path.join(appDirectory, 'KhiDot Dub Studio.exe');
const runtimeExecutable = path.join(appDirectory, 'KhiDot Dub Studio Runtime.exe');
const launcherSource = path.join(__dirname, 'KhiDotLauncher.cs');
const launcherIcon = path.resolve(__dirname, '..', 'assets', 'khidot.ico');
const launcherBuildDirectory = path.join(appDirectory, '.launcher-build');
const launcherOutput = path.join(launcherBuildDirectory, 'KhiDot Dub Studio.exe');
const compilerCandidates = [
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
];
const compiler = compilerCandidates.find(candidate => fs.existsSync(candidate));

if (!fs.existsSync(appExecutable)) {
  throw new Error(`Không tìm thấy Electron EXE sau khi đóng gói: ${appExecutable}`);
}
if (!compiler) {
  throw new Error('Không tìm thấy C# compiler có sẵn trên Windows để tạo launcher EXE.');
}

fs.rmSync(launcherBuildDirectory, { recursive: true, force: true });
fs.mkdirSync(launcherBuildDirectory, { recursive: true });

try {
  execFileSync(compiler, [
    '/nologo',
    '/target:winexe',
    '/platform:x64',
    '/optimize+',
    `/win32icon:${launcherIcon}`,
    `/out:${launcherOutput}`,
    '/reference:System.dll',
    '/reference:System.Windows.Forms.dll',
    launcherSource
  ], { stdio: 'inherit' });

  fs.rmSync(runtimeExecutable, { force: true });
  fs.renameSync(appExecutable, runtimeExecutable);
  fs.copyFileSync(launcherOutput, appExecutable);
} finally {
  fs.rmSync(launcherBuildDirectory, { recursive: true, force: true });
}

console.log(`Launcher đã tạo tại ${appExecutable}`);
