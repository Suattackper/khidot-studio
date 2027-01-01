const { app, BrowserWindow, ipcMain, dialog, safeStorage, shell, utilityProcess, Menu } = require('electron');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { Readable, Transform } = require('node:stream');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { estimatePitchProfile, classifyVoiceGender, readPcmWav } = require('./voice-profile.cjs');
const { limitSpeakerClusters } = require('./diarization-utils.cjs');
const { fitVoiceToWindow } = require('./timing-utils.cjs');
const { mapPiperVoices } = require('./voice-mapping.cjs');

let win;
let asrWorker;
let asrRequestId = 0;
const asrRequests = new Map();
let active = false;
let jobCancelled = false;
const activeChildren = new Set();
let currentJob;
let reviewResolver;
let activeModelInstall = false;
let modelDownloadProgress;
const previewFrames = new Map();
let piperVoiceProfilesPromise;
const userData = app.getPath('userData');
const keyFile = path.join(userData, 'api-key.bin');
const settingsFile = path.join(userData, 'settings.json');
const DEFAULT_OUTPUT_DIR = path.join(app.getPath('videos') || app.getPath('home'), 'KhiDot Dub Studio');
app.disableHardwareAcceleration();
const ASR_MODELS = [
  { id: 'Xenova/whisper-tiny', key: 'whisper-tiny', name: 'Whisper Tiny', size: 'khoảng 75 MB', note: 'Tải nhanh, xử lý nhẹ, độ chính xác thấp hơn.', hardware: 'CPU 4 nhân, RAM 8 GB. Không cần GPU.', languages: 'Đa ngôn ngữ, gồm tiếng Việt.', license: 'Apache-2.0' },
  { id: 'Xenova/whisper-base', key: 'whisper-base', name: 'Whisper Base', size: 'khoảng 150 MB', note: 'Cân bằng giữa tốc độ và chất lượng.', hardware: 'CPU 4–6 nhân, RAM 8 GB. Không cần GPU.', languages: 'Đa ngôn ngữ, gồm tiếng Việt.', license: 'Apache-2.0' },
  { id: 'Xenova/whisper-small', key: 'whisper-small', name: 'Whisper Small', size: 'khoảng 500 MB', note: 'Mặc định hiện tại, phù hợp chất lượng transcript tốt hơn.', hardware: 'CPU 6 nhân, RAM 8–12 GB. Không cần GPU.', languages: 'Đa ngôn ngữ, gồm tiếng Việt.', license: 'Apache-2.0' },
  { id: 'Xenova/whisper-medium', key: 'whisper-medium', name: 'Whisper Medium', size: 'khoảng 1.5 GB', note: 'Độ chính xác cao hơn, cần RAM và thời gian xử lý lớn hơn.', hardware: 'CPU 8 nhân, RAM 16 GB trở lên. Không cần GPU.', languages: 'Đa ngôn ngữ, gồm tiếng Việt.', license: 'Apache-2.0' },
  { id: 'Xenova/whisper-large-v3', key: 'whisper-large-v3', name: 'Whisper Large v3', size: 'khoảng 3 GB', note: 'Tùy chọn nặng cho máy RAM từ 16 GB, chạy CPU có thể chậm.', hardware: 'CPU 8 nhân trở lên, RAM 24 GB khuyến nghị. Không cần GPU.', languages: 'Đa ngôn ngữ, gồm tiếng Việt.', license: 'Apache-2.0' },
  { id: 'onnx-community/whisper-large-v3-turbo', key: 'whisper-large-v3-turbo', name: 'Whisper Large v3 Turbo', size: 'khoảng 1.1 GB', note: 'Bản đa ngôn ngữ tối ưu tốc độ, nhẹ hơn Large v3 đầy đủ.', hardware: 'CPU 8 nhân, RAM 16 GB trở lên. Không cần GPU, CPU vẫn có thể xử lý lâu.', languages: 'Đa ngôn ngữ, gồm tiếng Việt.', license: 'MIT' }
];
const DEFAULT_ASR_MODEL = 'Xenova/whisper-small';
const PIPER_VOICES = [
  {
    key: 'piper-vi-vivos',
    name: 'Giọng tổng hợp tiếng Việt · Piper VIVOS',
    filename: 'vi_VN-vivos-x_low.onnx',
    urlBase: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/vi/vi_VN/vivos/x_low',
    size: 'khoảng 55 MB',
    note: 'Gồm bộ chạy Piper và 65 giọng đa người nói có thể nghe thử, dùng offline.',
    license: 'Model MIT · dữ liệu VIVOS CC BY-NC-SA 4.0',
    licenseUrl: 'https://huggingface.co/rhasspy/piper-voices/tree/main/vi/vi_VN/vivos/x_low',
    hardware: 'RAM 8 GB; chạy CPU, không cần GPU.',
    languages: 'Tiếng Việt (65 giọng).'
  },
  {
    key: 'piper-vi-vais1000',
    name: 'Giọng nữ tiếng Việt chất lượng cao · Piper VAIS-1000',
    filename: 'vi_VN-vais1000-medium.onnx',
    urlBase: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/vi/vi_VN/vais1000/medium',
    size: 'khoảng 63 MB',
    note: 'Chất lượng Medium 22 kHz, phát âm rõ và tự nhiên hơn VIVOS (1 giọng nữ).',
    license: 'MIT (rhasspy/piper-voices)',
    licenseUrl: 'https://huggingface.co/rhasspy/piper-voices/tree/main/vi/vi_VN/vais1000/medium',
    hardware: 'RAM 8 GB; chạy CPU, không cần GPU.',
    languages: 'Tiếng Việt (1 giọng nữ).'
  },
  {
    key: 'piper-vi-25hours',
    name: 'Giọng đọc tiếng Việt ổn định · Piper 25hours Single',
    filename: 'vi_VN-25hours_single-low.onnx',
    urlBase: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/vi/vi_VN/25hours_single/low',
    size: 'khoảng 63 MB',
    note: 'Đơn giọng, nhịp đọc đều và ổn định cho video thuyết minh dài.',
    license: 'MIT (rhasspy/piper-voices)',
    licenseUrl: 'https://huggingface.co/rhasspy/piper-voices/tree/main/vi/vi_VN/25hours_single/low',
    hardware: 'RAM 8 GB; chạy CPU, không cần GPU.',
    languages: 'Tiếng Việt (1 giọng).'
  }
];
const DEFAULT_TTS_VOICE = 'vieneu-v3-turbo';
const DEFAULT_VIENEU_VOICE = 'Hải Đăng';

function getVieneuWorkerPath() {
  const raw = path.join(__dirname, 'vieneu-worker.py');
  return app.isPackaged ? raw.replace('app.asar', 'app.asar.unpacked') : raw;
}

async function getVieneuMeta() {
  const dir = path.join(await getModelDirectory(), 'vieneu-v3-turbo');
  const marker = path.join(dir, 'ready.json');
  const data = await fs.readFile(marker, 'utf8').then(JSON.parse).catch(() => null);
  return { dir, marker, cacheDir: path.join(dir, 'hf-cache'), data };
}

async function findPythonBinary() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const candidates = [];
  if (localAppData) {
    for (const ver of ['Python313', 'Python312', 'Python311', 'Python310']) {
      candidates.push({ cmd: path.join(localAppData, 'Programs', 'Python', ver, 'python.exe'), baseArgs: [] });
    }
  }
  for (const ver of ['Python313', 'Python312', 'Python311', 'Python310']) {
    candidates.push({ cmd: path.join('C:\\', ver, 'python.exe'), baseArgs: [] });
  }
  candidates.push({ cmd: 'python', baseArgs: [] }, { cmd: 'py', baseArgs: ['-3'] });
  for (const candidate of candidates) {
    try {
      if (path.isAbsolute(candidate.cmd) && !(await fs.stat(candidate.cmd).catch(() => null))) continue;
      const { stdout: out } = await run(candidate.cmd, [...candidate.baseArgs, '-c', 'import sys; print(sys.version)']);
      if (/^3\.(1[0-9]|[2-9]\d)\./.test(String(out || '').trim())) return candidate;
    } catch {}
  }
  throw new Error('Không tìm thấy Python 3.10+ trên máy. Cần cài Python 3.10+ để chạy VieNeu-TTS v3 Turbo (hoặc chọn giọng Piper ở mục Model & giọng đọc).');
}

async function installVieneuTts() {
  emitModelProgress('vieneu-v3-turbo', 5, 'Đang kiểm tra Python trên máy…');
  const py = await findPythonBinary();
  let hasPkg = false;
  try {
    await run(py.cmd, [...py.baseArgs, '-c', 'import vieneu']);
    hasPkg = true;
  } catch {}
  if (!hasPkg) {
    emitModelProgress('vieneu-v3-turbo', 20, 'Đang cài đặt gói vieneu (có thể mất vài phút lần đầu)…');
    await run(py.cmd, [...py.baseArgs, '-m', 'pip', 'install', '-U', 'vieneu']);
  }
  const meta = await getVieneuMeta();
  await fs.mkdir(meta.cacheDir, { recursive: true });
  emitModelProgress('vieneu-v3-turbo', 60, 'Đang tải model VieNeu-TTS v3 Turbo và danh sách giọng…');
  const { stdout } = await run(py.cmd, [...py.baseArgs, getVieneuWorkerPath(), 'install'], {
    env: { ...process.env, HF_HOME: meta.cacheDir, PYTHONIOENCODING: 'utf-8' }
  });
  const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
  const parsed = JSON.parse(lines[lines.length - 1]);
  await fs.writeFile(meta.marker, JSON.stringify({
    installed: true,
    defaultVoiceId: parsed.defaultVoiceId || DEFAULT_VIENEU_VOICE,
    defaultVoiceLabel: parsed.defaultVoiceLabel || 'Hải Đăng (Nam - Bắc)',
    voices: Array.isArray(parsed.voices) ? parsed.voices : []
  }, null, 2), 'utf8');
  emitModelProgress('vieneu-v3-turbo', 100, 'VieNeu-TTS v3 Turbo đã sẵn sàng (mặc định: Hải Đăng - Nam - Bắc).');
  return parsed;
}

async function runVieneuSynthesize(items) {
  const py = await findPythonBinary();
  const meta = await getVieneuMeta();
  await fs.mkdir(meta.cacheDir, { recursive: true });
  const payloadFile = path.join(userData, 'cache', `vieneu-job-${Date.now()}.json`);
  await fs.mkdir(path.dirname(payloadFile), { recursive: true });
  await fs.writeFile(payloadFile, JSON.stringify({ items }, null, 2), 'utf8');
  try {
    const { stdout } = await run(py.cmd, [...py.baseArgs, getVieneuWorkerPath(), 'synthesize', payloadFile], {
      env: { ...process.env, HF_HOME: meta.cacheDir, PYTHONIOENCODING: 'utf-8' }
    });
    const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
    return JSON.parse(lines[lines.length - 1]);
  } finally {
    await fs.rm(payloadFile, { force: true }).catch(() => {});
  }
}

async function readAppSettings() {
  try { return JSON.parse(await fs.readFile(settingsFile, 'utf8')); }
  catch { return {}; }
}

async function getModelDirectory() {
  const settings = await readAppSettings();
  const custom = String(settings.modelDirectory || '').trim();
  return custom && path.isAbsolute(custom) ? custom : path.join(userData, 'models');
}

function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({ width: 1180, height: 820, minWidth: 920, minHeight: 680,
    backgroundColor: '#101318', title: 'KhiDot Dub Studio', icon: path.join(__dirname, '..', 'assets', 'khidot.ico'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}

function emitProgress(stage, message, percent) {
  if (win && !win.isDestroyed()) win.webContents.send('job:progress', { stage, message, percent });
}
function emitModelProgress(key, percent, message) {
  const activeKey = modelDownloadProgress?.key || key;
  if (win && !win.isDestroyed()) win.webContents.send('models:progress', { key: activeKey, percent: Number.isFinite(Number(percent)) ? Number(percent) : null, message: String(message || '') });
}
function emitSegments(phase, segments) {
  if (win && !win.isDestroyed()) win.webContents.send('job:segments', { phase, segments });
}
function sanitizeSpeakerVoiceMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).slice(0, 16)
    .filter(([speaker, voiceId]) => /^\d{1,2}$/.test(speaker) && Number(speaker) <= 11 && /^\d{1,2}$/.test(String(voiceId)) && Number(voiceId) <= 64)
    .map(([speaker, voiceId]) => [speaker, Number(voiceId)]));
}

function getAsrWorker() {
  if (asrWorker) return asrWorker;
  asrWorker = utilityProcess.fork(path.join(__dirname, 'asr-worker.cjs'), [], {
    serviceName: 'KhiDot speech recognition',
    stdio: 'pipe'
  });
  asrWorker.on('message', message => {
    if (message.type === 'progress') {
      if (message.modelManager) emitModelProgress('whisper', message.percent, message.message);
      else emitProgress('asr', message.message, 15);
      return;
    }
    const request = asrRequests.get(message.id);
    if (!request) return;
    asrRequests.delete(message.id);
    if (message.type === 'error') request.reject(new Error(message.message || 'Nhận diện lời nói bị lỗi.'));
    else request.resolve(message.chunks || []);
  });
  asrWorker.on('error', (type, location) => {
    const error = new Error(`Không khởi động được tiến trình nhận diện lời nói: ${type} ${location || ''}`);
    for (const request of asrRequests.values()) request.reject(error);
    asrRequests.clear();
    asrWorker = null;
  });
  asrWorker.on('exit', code => {
    if (code && asrRequests.size) {
      for (const request of asrRequests.values()) request.reject(new Error(`Tiến trình nhận diện lời nói dừng bất thường (${code}).`));
      asrRequests.clear();
    }
    asrWorker = null;
  });
  asrWorker.stderr?.on('data', data => console.warn('[asr-worker]', data.toString().trim()));
  return asrWorker;
}

function getFfmpeg() {
  const bundled = app.isPackaged ? path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe') : require('ffmpeg-static');
  return bundled || 'ffmpeg';
}
function getFfprobe() {
  return app.isPackaged ? path.join(process.resourcesPath, 'ffmpeg', 'ffprobe.exe') : require('ffprobe-static').path;
}

function run(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    if (jobCancelled && active) return reject(new Error('Tác vụ đã bị hủy bởi người dùng.'));
    const { stdin, ...spawnOptions } = options;
    const child = spawn(cmd, args, { windowsHide: true, ...spawnOptions });
    if (active) activeChildren.add(child);
    let stdout = '', stderr = '';
    child.stdout?.on('data', d => stdout += d.toString());
    child.stderr?.on('data', d => stderr += d.toString());
    if (stdin !== undefined) child.stdin.end(stdin);
    child.on('error', err => { activeChildren.delete(child); reject(err); });
    child.on('close', code => {
      activeChildren.delete(child);
      if (jobCancelled && active) return reject(new Error('Tác vụ đã bị hủy bởi người dùng.'));
      return code === 0 ? resolve({ stdout, stderr }) : reject(new Error(stderr.slice(-1800) || `${cmd} exited with ${code}`));
    });
  });
}

async function getDuration(input) {
  const ffprobe = getFfprobe();
  try {
    const { stdout } = await run(ffprobe, ['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',input]);
    return Number(stdout.trim()) || 0;
  } catch { return 0; }
}

async function getVideoDimensions(input) {
  try {
    const { stdout } = await run(getFfprobe(), ['-v','error','-select_streams','v:0','-show_entries','stream=width,height','-of','csv=s=x:p=0',input]);
    const [width, height] = stdout.trim().split('x').map(Number);
    if (width > 0 && height > 0) return { width, height };
  } catch {}
  return { width: 1920, height: 1080 };
}

function decodeApiKey() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return '';
    const encrypted = require('node:fs').readFileSync(keyFile);
    return safeStorage.decryptString(encrypted);
  } catch { return ''; }
}

function getSubtitleStyle(options, videoHeight, videoWidth = 1920) {
  const subtitleSize = Math.max(18, Math.min(44, Number(options.subtitleSize) || 26));
  const subtitleColor = /^#[0-9a-f]{6}$/i.test(options.subtitleColor || '') ? options.subtitleColor : '#ffffff';
  const outlineColor = /^#[0-9a-f]{6}$/i.test(options.subtitleOutlineColor || '') ? options.subtitleOutlineColor : '#111111';
  const backgroundColor = /^#[0-9a-f]{6}$/i.test(options.subtitleBackgroundColor || '') ? options.subtitleBackgroundColor : '#000000';
  const fontName = /^[\p{L}\p{N} ._-]{1,40}$/u.test(options.subtitleFont || '') ? options.subtitleFont : 'Arial';
  const bold = options.subtitleBold === false || options.subtitleBold === 'false' ? 0 : 1;
  const outline = Math.max(0, Math.min(6, Number(options.subtitleOutline) || 0));
  const shadow = Math.max(0, Math.min(5, Number(options.subtitleShadow) || 0));
  const backgroundOpacity = Math.max(0, Math.min(100, Number(options.subtitleBackgroundOpacity) || 0));
  const alpha = Math.round(255 * (1 - backgroundOpacity / 100)).toString(16).padStart(2, '0').toUpperCase();
  const verticalInput = Number(options.subtitleVertical);
  const subtitleVertical = Number.isFinite(verticalInput) ? Math.max(0, Math.min(90, verticalInput)) : 4;
  const colorHex = subtitleColor.slice(1);
  const assColor = `&H00${colorHex.slice(4,6)}${colorHex.slice(2,4)}${colorHex.slice(0,2)}&`;
  const outlineHex = outlineColor.slice(1), backgroundHex = backgroundColor.slice(1);
  const assOutline = `&H00${outlineHex.slice(4,6)}${outlineHex.slice(2,4)}${outlineHex.slice(0,2)}&`;
  const assBack = `&H${alpha}${backgroundHex.slice(4,6)}${backgroundHex.slice(2,4)}${backgroundHex.slice(0,2)}&`;
  const vertical = ['top', 'middle', 'bottom'].includes(options.subtitlePlacement) ? options.subtitlePlacement : 'bottom';
  const horizontal = ['left', 'center', 'right'].includes(options.subtitleAlignment) ? options.subtitleAlignment : 'center';
  const alignment = (vertical === 'top' ? 7 : vertical === 'middle' ? 4 : 1) + (horizontal === 'left' ? 0 : horizontal === 'center' ? 1 : 2);
  const margin = Math.round(videoHeight * subtitleVertical / 100);
  const marginH = Math.max(12, Math.round(videoWidth * 0.04));
  const forceStyle = `FontName=${fontName},FontSize=${subtitleSize},Bold=${bold},PrimaryColour=${assColor},OutlineColour=${assOutline},BackColour=${assBack},BorderStyle=${backgroundOpacity ? 3 : 1},Outline=${outline},Shadow=${shadow},MarginV=${margin},MarginL=${marginH},MarginR=${marginH},Alignment=${alignment}`;
  return { subtitleSize, subtitleColor, subtitleVertical, forceStyle, fontName, bold, outline, shadow, backgroundOpacity, alignment, vertical, horizontal };
}

function escapeFilterPath(value) {
  return value.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

async function renderSubtitlePreview(options = {}) {
  const source = String(options.input || '').trim();
  if (!source || /^https?:\/\//i.test(source)) return { image: '', message: 'Chọn file video trên máy để xem khung hình mẫu.' };
  if (!path.isAbsolute(source)) throw new Error('Chọn file video hoặc nhập đường dẫn đầy đủ để xem trước.');
  const sourceStat = await fs.stat(source).catch(() => null);
  if (!sourceStat?.isFile()) throw new Error('Không tìm thấy file video để xem trước.');
  const dimensions = await getVideoDimensions(source);
  const cacheKey = `${source.toLowerCase()}|${sourceStat.size}|${sourceStat.mtimeMs}`;
  let frame = previewFrames.get(cacheKey);
  if (!frame || !(await fs.stat(frame).catch(() => null))) {
    await fs.mkdir(userData, { recursive: true });
    frame = path.join(userData, `preview-source-${Date.now()}-${Math.random().toString(36).slice(2)}.jpg`);
    await run(getFfmpeg(), ['-y','-ss','0.5','-i',source,'-frames:v','1','-q:v','3','-update','1',frame]);
    previewFrames.set(cacheKey, frame);
    if (previewFrames.size > 3) {
      const [oldKey, oldFrame] = previewFrames.entries().next().value;
      previewFrames.delete(oldKey);
      await fs.rm(oldFrame, { force: true }).catch(() => {});
    }
  }

  const image = `data:image/jpeg;base64,${(await fs.readFile(frame)).toString('base64')}`;
  return { image, ...dimensions, message: 'Kéo phụ đề để xem vị trí tức thời; kiểu chữ hiển thị gần đúng.' };
}

ipcMain.handle('settings:get', async () => {
  const settings = await readAppSettings();
  const modelDirectory = await getModelDirectory();
  return { ...settings, configured: Boolean(decodeApiKey()), outputDir: settings.outputDir || DEFAULT_OUTPUT_DIR, defaultOutputDir: DEFAULT_OUTPUT_DIR,
    baseUrl: 'https://api.shopdonk.com/v1', model: 'gpt-6-luna', asrModel: settings.asrModel || DEFAULT_ASR_MODEL,
    modelDirectory, userDataDirectory: userData };
});
let gpuInfoCache = null;
let gpuProbePromise = null;
let hasNvidiaSmi = null;

async function getGpuStaticInfo() {
  if (gpuInfoCache) return gpuInfoCache;
  if (gpuProbePromise) return gpuProbePromise;
  gpuProbePromise = (async () => {
    try {
      const { stdout: out } = await run('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        'Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM | ConvertTo-Json -Compress'
      ]);
      const parsed = JSON.parse(String(out || '').trim() || '[]');
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const valid = list.filter(item => item?.Name);
      const preferred = valid.find(item => /nvidia|rtx|gtx|radeon|rx\s?\d|arc/i.test(item.Name)) || valid[0];
      const name = preferred?.Name ? String(preferred.Name).trim() : 'Không rõ';
      const vramGb = preferred?.AdapterRAM ? Math.round((Number(preferred.AdapterRAM) / (1024 ** 3)) * 10) / 10 : null;
      gpuInfoCache = { name, vramGb };
    } catch {
      gpuInfoCache = { name: 'Không rõ', vramGb: null };
    }
    return gpuInfoCache;
  })();
  return gpuProbePromise;
}

async function sampleGpuMetrics() {
  const staticInfo = await getGpuStaticInfo();
  if (hasNvidiaSmi === false) return { gpuName: staticInfo.name, gpuPercent: null };
  try {
    const { stdout: out } = await run('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits']);
    hasNvidiaSmi = true;
    const val = parseInt(String(out || '').trim().split(/\r?\n/)[0], 10);
    return { gpuName: staticInfo.name, gpuPercent: Number.isFinite(val) ? Math.max(0, Math.min(100, val)) : null };
  } catch {
    hasNvidiaSmi = false;
    return { gpuName: staticInfo.name, gpuPercent: null };
  }
}

let lastCpuSample = null;
function sampleCpuPercent() {
  const cpus = os.cpus() || [];
  let idle = 0, total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  if (!lastCpuSample) {
    lastCpuSample = { idle, total };
    return 0;
  }
  const idleDiff = idle - lastCpuSample.idle;
  const totalDiff = total - lastCpuSample.total;
  lastCpuSample = { idle, total };
  if (totalDiff <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - idleDiff / totalDiff) * 100)));
}

ipcMain.handle('system:metrics', async () => {
  const cpuPercent = sampleCpuPercent();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const ramTotalGb = Math.round((totalMem / (1024 ** 3)) * 10) / 10;
  const ramUsedGb = Math.round((usedMem / (1024 ** 3)) * 10) / 10;
  const ramPercent = totalMem ? Math.round((usedMem / totalMem) * 100) : 0;
  let freeDiskGb = null;
  try {
    const modelDirectory = await getModelDirectory();
    const stat = await fs.statfs(modelDirectory);
    freeDiskGb = Math.round(((stat.bavail * stat.bsize) / (1024 ** 3)) * 10) / 10;
  } catch {}
  const gpu = await sampleGpuMetrics();
  const status = (ramPercent >= 88 || (freeDiskGb !== null && freeDiskGb < 2))
    ? 'warn'
    : (cpuPercent >= 80 || (gpu.gpuPercent !== null && gpu.gpuPercent >= 85) ? 'busy' : 'good');
  return { cpuPercent, ramUsedGb, ramTotalGb, ramPercent, freeDiskGb, gpuName: gpu.gpuName, gpuPercent: gpu.gpuPercent, status };
});

ipcMain.handle('system:info', async () => {
  const cpus = os.cpus() || [];
  const cpuCores = cpus.length;
  const cpuModel = (cpus[0]?.model || 'CPU').trim();
  const totalRamGb = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10;
  const freeRamGb = Math.round((os.freemem() / (1024 ** 3)) * 10) / 10;
  const gpu = await getGpuStaticInfo();
  const modelDirectory = await getModelDirectory();
  let freeDiskGb = null;
  try {
    await fs.mkdir(modelDirectory, { recursive: true });
    const stat = await fs.statfs(modelDirectory);
    freeDiskGb = Math.round(((stat.bavail * stat.bsize) / (1024 ** 3)) * 10) / 10;
  } catch {}
  const recommendedAsrModel = totalRamGb >= 12 && cpuCores >= 6
    ? 'Xenova/whisper-small'
    : totalRamGb >= 8
      ? 'Xenova/whisper-base'
      : 'Xenova/whisper-tiny';
  const warnings = [];
  if (totalRamGb < 8) warnings.push(`RAM hiện tại (${totalRamGb} GB) thấp hơn mức khuyến nghị 8 GB; nên chọn Whisper Tiny hoặc Base.`);
  if (freeDiskGb !== null && freeDiskGb < 2) warnings.push(`Ổ đĩa lưu model chỉ còn ${freeDiskGb} GB trống; cần tối thiểu 2 GB.`);
  return {
    platform: process.platform,
    arch: process.arch,
    cpuModel,
    cpuCores,
    totalRamGb,
    freeRamGb,
    freeDiskGb,
    gpuName: gpu.name,
    gpuVramGb: gpu.vramGb,
    recommendedAsrModel,
    warnings,
    modelDirectory
  };
});
ipcMain.handle('settings:set-preferences', async (_e, preferences) => {
  const current = await readAppSettings();
  const safe = { ...(current.preferences || {}) };
  for (const key of ['theme', 'accent', 'density']) {
    const value = String(preferences?.[key] || '');
    if (key === 'theme' && ['dark', 'light', 'system'].includes(value)) safe[key] = value;
    if (key === 'accent' && ['lime', 'violet', 'blue', 'coral'].includes(value)) safe[key] = value;
    if (key === 'density' && ['comfortable', 'compact'].includes(value)) safe[key] = value;
  }
  const style = { ...(current.subtitle || {}) };
  for (const key of ['subtitleSize','subtitleColor','subtitleVertical','subtitleFont','subtitleBold','subtitleOutline','subtitleOutlineColor','subtitleShadow','subtitleBackgroundOpacity','subtitleBackgroundColor','subtitlePlacement','subtitleAlignment']) {
    if (preferences?.subtitle?.[key] !== undefined) style[key] = preferences.subtitle[key];
  }
  const voice = { ...(current.voice || {}) };
  if (['match', 'fixed'].includes(String(preferences?.voice?.mode || ''))) voice.mode = preferences.voice.mode;
  if (preferences?.voice?.speakerId !== undefined) voice.speakerId = Math.max(0, Math.min(64, Number(preferences.voice.speakerId) || 0));
  if (preferences?.voice?.vieneuVoice !== undefined) voice.vieneuVoice = String(preferences.voice.vieneuVoice || DEFAULT_VIENEU_VOICE).trim() || DEFAULT_VIENEU_VOICE;
  if (preferences?.voice?.speakerById && typeof preferences.voice.speakerById === 'object') voice.speakerById = sanitizeSpeakerVoiceMap(preferences.voice.speakerById);
  const next = { ...current, preferences: safe, subtitle: style,
    voice,
    speechSpeed: Number(preferences?.speechSpeed) || current.speechSpeed || 1.0,
    videoSpeed: Number(preferences?.videoSpeed) || current.videoSpeed || 1.0,
    backgroundDuringSpeech: Number(preferences?.backgroundDuringSpeech) || current.backgroundDuringSpeech || 0.65 };
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(settingsFile, JSON.stringify(next, null, 2), 'utf8');
  return { preferences: safe, subtitle: style };
});
ipcMain.handle('settings:set-asr-model', async (_e, modelId) => {
  if (!ASR_MODELS.some(model => model.id === modelId)) throw new Error('Model nhận diện không nằm trong danh sách hỗ trợ.');
  if (!(await isWhisperModelInstalled(modelId))) throw new Error('Hãy tải model này trong mục Model & giọng đọc trước khi chọn.');
  const settings = await readAppSettings();
  await fs.writeFile(settingsFile, JSON.stringify({ ...settings, asrModel: modelId }, null, 2), 'utf8');
  return { asrModel: modelId };
});
ipcMain.handle('settings:set-tts-voice', async (_e, voiceKey) => {
  const models = await listModels();
  const entry = models.items.find(item => item.category === 'tts' && item.key === voiceKey);
  if (!entry) throw new Error('Không tìm thấy giọng đọc này.');
  if (!entry.installed) throw new Error('Hãy tải hoặc nhập giọng đọc này trước khi chọn.');
  const settings = await readAppSettings();
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(settingsFile, JSON.stringify({ ...settings, ttsVoiceKey: voiceKey }, null, 2), 'utf8');
  return listModels();
});
ipcMain.handle('models:import-piper-voice', async () => {
  if (active || activeModelInstall) throw new Error('Đợi tác vụ hiện tại hoàn tất trước khi nhập giọng.');
  const picked = await dialog.showOpenDialog(win, {
    title: 'Chọn file giọng Piper (.onnx)',
    properties: ['openFile'],
    filters: [{ name: 'Piper ONNX Model', extensions: ['onnx'] }]
  });
  if (picked.canceled || !picked.filePaths?.[0]) return null;
  const modelPath = picked.filePaths[0];
  let configPath = `${modelPath}.json`;
  if (!(await fs.stat(configPath).catch(() => null))) {
    const pickedJson = await dialog.showOpenDialog(win, {
      title: 'Chọn file cấu hình giọng (.onnx.json)',
      defaultPath: path.dirname(modelPath),
      properties: ['openFile'],
      filters: [{ name: 'Piper Config JSON', extensions: ['json'] }]
    });
    if (pickedJson.canceled || !pickedJson.filePaths?.[0]) {
      throw new Error('Cần có file cấu hình .onnx.json đi kèm với model Piper.');
    }
    configPath = pickedJson.filePaths[0];
  }
  await ensurePiperRuntime('piper-vi-custom');
  const name = path.basename(modelPath, '.onnx');
  const settings = await readAppSettings();
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(settingsFile, JSON.stringify({
    ...settings,
    ttsVoiceKey: 'piper-vi-custom',
    customPiperVoice: { name, model: modelPath, config: configPath }
  }, null, 2), 'utf8');
  return listModels();
});
ipcMain.handle('models:list', async () => listModels());
ipcMain.handle('models:download', async (_e, modelKey) => downloadModel(String(modelKey || '')));
ipcMain.handle('models:download-core', async (_e, asrModelId) => downloadCoreModels(asrModelId));
ipcMain.handle('models:preview-voice', async (_e, payload = {}) => previewPiperVoice(payload));
ipcMain.handle('models:voice-profiles', async () => {
  const tts = (await listModels()).items.find(item => item.key === 'piper-vi-vivos');
  if (!tts?.installed) throw new Error('Hãy tải Piper VIVOS trước khi xem danh sách giọng.');
  return profilePiperVoices(await ensurePiperVietnamese(), false);
});
ipcMain.handle('models:open-folder', async () => shell.openPath(await getModelDirectory()));
ipcMain.handle('models:choose-folder', async () => {
  if (activeModelInstall) throw new Error('Không thể đổi thư mục khi đang tải model.');
  const currentDir = await getModelDirectory();
  const result = await dialog.showOpenDialog(win, {
    title: 'Chọn thư mục lưu model AI',
    defaultPath: currentDir,
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths?.[0]) return null;
  const chosen = result.filePaths[0];
  await fs.mkdir(chosen, { recursive: true });
  const current = await readAppSettings();
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(settingsFile, JSON.stringify({ ...current, modelDirectory: chosen }, null, 2), 'utf8');
  return { modelDirectory: chosen };
});
ipcMain.handle('settings:open-folder', () => shell.openPath(userData));
ipcMain.handle('settings:set-output', async (_e, outputDir) => {
  const value = String(outputDir || '').trim();
  if (!path.isAbsolute(value)) throw new Error('Chọn đường dẫn thư mục đầy đủ.');
  const current = await readAppSettings();
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(settingsFile, JSON.stringify({ ...current, outputDir: value }, null, 2), 'utf8');
  return { outputDir: value };
});
ipcMain.handle('settings:set-key', async (_e, key) => {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows chưa bật mã hóa cục bộ cho API key.');
  const value = String(key || '').trim();
  if (!value) { await fs.rm(keyFile, { force: true }); return { configured: false }; }
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(keyFile, safeStorage.encryptString(value));
  return { configured: true };
});
ipcMain.handle('video:pick', async () => {
  const result = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Video', extensions: ['mp4','mov','mkv','webm','avi'] }] });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle('video:duration', async (_e, input) => {
  const value = String(input || '').trim();
  if (!value || /^https?:\/\//i.test(value)) return null;
  return getDuration(value);
});
ipcMain.handle('video:preview', async (_e, options) => renderSubtitlePreview(options));
ipcMain.handle('folder:choose-output', async () => {
  const current = await readAppSettings();
  const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: current.outputDir || DEFAULT_OUTPUT_DIR, title: 'Chọn thư mục lưu video' });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle('folder:open', (_e, folder) => shell.openPath(folder));
ipcMain.handle('job:transcribe', async (_e, options) => {
  if (active) throw new Error('Đang có một tác vụ chạy.');
  options.asrModel = await assertModelsReady(options);
  active = true;
  try { return await prepareTranscript(options); } finally { active = false; }
});
ipcMain.handle('job:cancel', async () => {
  if (!active) return { cancelled: false };
  jobCancelled = true;
  if (reviewResolver) {
    const cancel = reviewResolver;
    reviewResolver = null;
    cancel(null);
  }
  for (const child of activeChildren) {
    try { child.kill('SIGTERM'); } catch {}
  }
  activeChildren.clear();
  emitProgress('cancelled', 'Đang hủy tác vụ…', 0);
  return { cancelled: true };
});
ipcMain.handle('job:run', async (_e, options) => {
  if (active) throw new Error('Đang có một tác vụ chạy.');
  options.asrModel = await assertModelsReady(options);
  active = true;
  jobCancelled = false;
  try {
    const prepared = await prepareTranscript(options);
    if (jobCancelled) throw new Error('Tác vụ đã bị hủy bởi người dùng.');
    const target = String(options.target || 'Vietnamese');
    emitSegments('source', prepared.segments);
    const translated = await translateSegments(prepared.segments, target, Number(options.expectedSpeakers) || 0);
    if (jobCancelled) throw new Error('Tác vụ đã bị hủy bởi người dùng.');
    currentJob.speakerProfiles = mergeSpeakerProfilesByTranslation(currentJob.speakerProfiles, translated);
    emitSegments('translated', translated);
    currentJob.target = target;
    currentJob.exportOptions = options;
    let approvedSegments = translated;
    if (options.reviewBeforeVoice) {
      emitProgress('review', 'Rà lại transcript, thời gian và người nói trước khi tạo giọng.', 55);
      approvedSegments = await new Promise(resolve => { reviewResolver = resolve; });
      reviewResolver = null;
      if (jobCancelled || !approvedSegments) throw new Error('Tác vụ đã bị hủy bởi người dùng.');
    }
    if (jobCancelled) throw new Error('Tác vụ đã bị hủy bởi người dùng.');
    return await exportVideo(currentJob, approvedSegments, options.locale, options);
  } finally {
    reviewResolver = null;
    active = false;
    jobCancelled = false;
  }
});
ipcMain.handle('job:review-submit', async (_e, payload) => {
  if (!reviewResolver) throw new Error('Không có bước rà soát nào đang chờ.');
  const segments = Array.isArray(payload) ? payload : payload?.segments;
  if (!Array.isArray(segments)) throw new Error('Không nhận được các dòng transcript đã rà soát.');
  currentJob.reviewVoiceAssignments = sanitizeSpeakerVoiceMap(payload?.speakerById);
  const clean = (segments || []).map((s, i) => ({
    id: i,
    start: Math.max(0, Number(s.start) || 0),
    end: Math.max(0, Number(s.end) || 0),
    speakerId: Math.max(0, Math.min(64, Number(s.speakerId) || 0)),
    source: String(s.source || '').trim(),
    speakerGender: currentJob.speakerProfiles?.[String(Math.max(0, Number(s.speakerId) || 0))]?.gender || 'unknown',
    speakerPitchHz: Number(currentJob.speakerProfiles?.[String(Math.max(0, Number(s.speakerId) || 0))]?.medianF0) || null,
    translated: String(s.translated || '').trim()
  })).filter(s => s.translated && s.end > s.start);
  if (!clean.length) throw new Error('Cần ít nhất một đoạn có bản dịch và thời gian hợp lệ.');
  const resolve = reviewResolver;
  reviewResolver = null;
  resolve(clean);
  return { accepted: clean.length };
});
ipcMain.handle('job:translate', async (_e, payload) => {
  if (!currentJob) throw new Error('Chưa có transcript đang mở.');
  const segments = (payload.segments || []).map((s,i) => ({ id:i, start:Number(s.start)||0, end:Number(s.end)||0, speakerId:Math.max(0, Number(s.speakerId)||0), speakerGender:currentJob.speakerProfiles?.[String(Math.max(0, Number(s.speakerId)||0))]?.gender || 'unknown', speakerPitchHz:Number(currentJob.speakerProfiles?.[String(Math.max(0, Number(s.speakerId)||0))]?.medianF0) || null, source:String(s.source||'').trim(), translated:'' })).filter(s=>s.source);
  currentJob.segments = await translateSegments(segments, payload.target || 'Vietnamese');
  currentJob.speakerProfiles = mergeSpeakerProfilesByTranslation(currentJob.speakerProfiles, currentJob.segments);
  currentJob.target = payload.target || 'Vietnamese';
  currentJob.locale = payload.locale;
  return currentJob.segments;
});
ipcMain.handle('job:export', async (_e, payload) => {
  if (!currentJob) throw new Error('Chưa có bản dịch để xuất.');
  if (active) throw new Error('Đang có một tác vụ chạy.');
  active = true;
  try { return await exportVideo(currentJob, payload.segments, payload.locale, payload); } finally { active = false; }
});

async function transcribe(wav, modelId = DEFAULT_ASR_MODEL) {
  const modelDir = await getModelDirectory();
  const id = ++asrRequestId;
  return new Promise((resolve, reject) => {
    asrRequests.set(id, { resolve, reject });
    getAsrWorker().postMessage({ id, wav, userData, modelDir, modelId, task: 'transcribe' });
  });
}

async function downloadWhisperModel(modelId) {
  if (!ASR_MODELS.some(model => model.id === modelId)) throw new Error('Model Whisper không được hỗ trợ.');
  const modelDir = await getModelDirectory();
  const id = ++asrRequestId;
  await new Promise((resolve, reject) => {
    asrRequests.set(id, { resolve, reject });
    getAsrWorker().postMessage({ id, userData, modelDir, modelId, task: 'download' });
  });
  emitModelProgress('whisper', 100, `${modelId} đã tải xong.`);
}

async function ensureDiarizationModels() {
  const modelDir = path.join(await getModelDirectory(), 'speaker-diarization');
  let segmentation = await findFile(modelDir, 'model.onnx').catch(() => null);
  const embedding = path.join(modelDir, '3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx');
  if (!segmentation || !(await fs.stat(embedding).catch(() => null))) {
    throw new Error('Model phân biệt người nói chưa được tải. Mở mục Model & giọng đọc và tải model trước khi chạy.');
  }
  return { segmentation, embedding };
}

async function installDiarizationModels() {
  const modelDir = path.join(await getModelDirectory(), 'speaker-diarization');
  await fs.mkdir(modelDir, { recursive: true });
  let segmentation = await findFile(modelDir, 'model.onnx').catch(() => null);
  const embedding = path.join(modelDir, '3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx');
  if (!segmentation) {
    emitModelProgress('speaker-diarization', 0, 'Đang tải model phân đoạn người nói.');
    const archive = path.join(modelDir, 'segmentation.tar.bz2');
    await downloadFile('https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2', archive, (loaded, total) => emitModelProgress('speaker-diarization', total ? loaded / total * 45 : null, 'Đang tải model phân đoạn người nói.'));
    await run('tar.exe', ['-xjf', archive, '-C', modelDir]);
    await fs.rm(archive, { force: true });
    segmentation = await findFile(modelDir, 'model.onnx');
  }
  if (!(await fs.stat(embedding).catch(() => null))) {
    emitModelProgress('speaker-diarization', 45, 'Đang tải model đặc trưng giọng nói.');
    await downloadFile('https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx', embedding, (loaded, total) => emitModelProgress('speaker-diarization', 45 + (total ? loaded / total * 54 : 0), 'Đang tải model đặc trưng giọng nói.'));
  }
  if (!segmentation) throw new Error('Không tìm thấy model phân đoạn người nói sau khi giải nén.');
  emitModelProgress('speaker-diarization', 100, 'Model phân biệt người nói đã sẵn sàng.');
  return { segmentation, embedding };
}

function overlapSeconds(a, b) {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

function containsOnlyAudioEventTags(segments) {
  if (!segments.length) return true;
  return segments.every(segment => /^\[(?:music(?: playing)?|applause|laughter|silence|noise|sound effect)\]$/i.test(String(segment.source || '').trim()));
}

function groupSpeakerWords(marked) {
  const grouped = [];
  for (const word of marked) {
    const previous = grouped[grouped.length - 1];
    const gap = previous ? word.start - previous.end : Infinity;
    const sentenceEnd = /[.!?。！？]$/.test(previous?.source || '');
    if (previous && previous.speakerId === word.speakerId && gap <= 0.7 && !sentenceEnd && word.end - previous.start <= 7) {
      previous.end = word.end;
      previous.speakerConfidence = Math.min(previous.speakerConfidence ?? 1, word.speakerConfidence ?? 1);
      const nextText = String(word.source || '').trimStart();
      previous.source = `${previous.source.trimEnd()}${/^[,.;:!?，。！？]/.test(nextText) ? '' : ' '}${nextText}`;
    } else {
      grouped.push({ ...word });
    }
  }
  return grouped.map((segment, id) => ({ ...segment, id, source: segment.source.trim(), translated: '' }));
}

function stabilizeSpeakerWithinSentence(words) {
  const phrases = [];
  let phrase = [];
  const flush = () => {
    if (phrase.length) phrases.push(phrase);
    phrase = [];
  };
  for (const word of words) {
    const previous = phrase[phrase.length - 1];
    const gap = previous ? word.start - previous.end : 0;
    const sentenceEnd = /[.!?。！？][\"'”’)]*$/.test(previous?.source || '');
    if (phrase.length && (gap > 0.55 || sentenceEnd || word.end - phrase[0].start > 7)) flush();
    phrase.push(word);
  }
  flush();

  for (const sentence of phrases) {
    const speakers = [...new Set(sentence.map(word => word.speakerId))];
    if (speakers.length !== 2) continue;
    let transitions = 0, boundary = -1;
    for (let index = 1; index < sentence.length; index++) {
      if (sentence[index].speakerId !== sentence[index - 1].speakerId) {
        transitions++;
        boundary = index;
      }
    }
    if (transitions !== 1 || boundary < 1) continue;
    const left = sentence[boundary - 1], right = sentence[boundary];
    if (right.start - left.end > 0.12 || /[.!?。！？][\"'”’)]*$/.test(left.source || '')) continue;

    const scores = new Map(speakers.map(speaker => [speaker, 0]));
    for (const word of sentence) {
      const weight = Math.max(0, word.end - word.start) * (Number(word.speakerConfidence) || 0);
      scores.set(word.speakerId, (scores.get(word.speakerId) || 0) + weight);
    }
    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
    if (ranked[0][1] - ranked[1][1] > 0.1) continue;
    const selected = ranked[0][0];
    for (const word of sentence) {
      if (word.speakerId !== selected) {
        word.speakerId = selected;
        word.speakerConfidence = Math.min(Number(word.speakerConfidence) || 1, 0.3);
      }
    }
  }
  return phrases.flat();
}

async function assignSpeakers(wav, words, expectedSpeakers = 0, jobDir, pitchWav = wav) {
  const models = await ensureDiarizationModels();
  emitProgress('asr', 'Đang phân biệt người nói cục bộ.', 41);
  const diarization = await runDiarizationWorker(wav, models, expectedSpeakers, pitchWav);
  let turns = diarization.turns;
  if (!turns.length) throw new Error('Mô hình không tìm thấy lượt lời thoại nào.');
  if (jobDir) await fs.writeFile(path.join(jobDir, 'diarization-turns.json'), JSON.stringify({ diagnostics: diarization.diagnostics, turns }, null, 2), 'utf8');
  const speakerKey = turn => Number(turn.speaker ?? turn.speakerId ?? turn.speaker_id ?? turn.id);
  turns = turns.map(turn => ({ ...turn, speaker: speakerKey(turn) }))
    .filter(turn => Number.isFinite(turn.speaker) && Number.isFinite(turn.start) && Number.isFinite(turn.end) && turn.end > turn.start);
  if (!turns.length) throw new Error('Model trả về lượt thoại nhưng không có mã speaker/thời gian hợp lệ.');
  const turnSpeakers = new Set(turns.map(turn => turn.speaker));
  const clusterLimit = limitSpeakerClusters(turns, diarization.speakerProfiles, expectedSpeakers);
  if (clusterLimit.expected && turnSpeakers.size > clusterLimit.expected) {
    turns = turns.map(turn => ({ ...turn, speaker: clusterLimit.mapping[String(turn.speaker)] ?? turn.speaker }));
    emitProgress('asr', `Mô hình tách thành ${turnSpeakers.size} cụm, đang gộp về tối đa ${clusterLimit.expected} người theo cấu hình.`, 42);
  } else {
    emitProgress('asr', `Nhận diện được ${turnSpeakers.size} người nói qua ${turns.length} lượt thoại.`, 42);
  }
  const ids = new Map();
  const speakerProfiles = {};
  const speakerFor = segment => {
    let selected = null, bestOverlap = 0;
    const midpoint = (segment.start + segment.end) / 2;
    for (const turn of turns) {
      const amount = overlapSeconds(segment, turn);
      if (amount > bestOverlap || (amount === bestOverlap && amount > 0 && midpoint >= turn.start && midpoint <= turn.end)) {
        bestOverlap = amount;
        selected = turn.speaker;
      }
    }
    const duration = Math.max(0.04, segment.end - segment.start);
    let confidence = Math.min(1, bestOverlap / duration);
    if (selected === null || bestOverlap < 0.04) {
      const midpoint = (segment.start + segment.end) / 2;
      const nearest = turns.reduce((best, turn) => {
        const distance = midpoint < turn.start ? turn.start - midpoint : midpoint > turn.end ? midpoint - turn.end : 0;
        return !best || distance < best.distance ? { turn, distance } : best;
      }, null);
      if (nearest && nearest.distance <= 0.35) {
        selected = nearest.turn.speaker;
        confidence = Math.max(0.15, 1 - nearest.distance / 0.35);
      }
    }
    if (selected === null || selected < 0) { selected = 0; confidence = 0; }
    if (!ids.has(selected)) ids.set(selected, ids.size);
    const speakerId = ids.get(selected);
    const representative = clusterLimit.mapping[String(selected)] ?? selected;
    const profile = diarization.speakerProfiles?.[String(representative)] || {};
    speakerProfiles[String(speakerId)] = {
      medianF0: Number(profile.medianF0) || null,
      voicedFrames: Number(profile.voicedFrames) || 0,
      gender: profile.gender || 'unknown'
    };
    return {
      speakerId,
      speakerConfidence: confidence,
      speakerGender: profile.gender || 'unknown',
      speakerPitchHz: Number(profile.medianF0) || null
    };
  };
  const assigned = stabilizeSpeakerWithinSentence(words.map(word => ({ ...word, ...speakerFor(word) })));
  if (jobDir) {
    await fs.writeFile(path.join(jobDir, 'speaker-assignments.json'), JSON.stringify(assigned, null, 2), 'utf8');
    await fs.writeFile(path.join(jobDir, 'speaker-profiles.json'), JSON.stringify(speakerProfiles, null, 2), 'utf8');
    await fs.writeFile(path.join(jobDir, 'speaker-cluster-remap.json'), JSON.stringify(clusterLimit, null, 2), 'utf8');
  }
  return { segments: groupSpeakerWords(assigned), speakerProfiles, clusterLimit };
}

function runDiarizationWorker(wav, models, expectedSpeakers = 0, pitchWav = wav) {
  return new Promise((resolve, reject) => {
    const worker = utilityProcess.fork(path.join(__dirname, 'speaker-worker.cjs'), [], {
      serviceName: 'KhiDot speaker detection',
      stdio: 'pipe'
    });
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      worker.kill();
      error ? reject(error) : resolve(value);
    };
    const timeout = setTimeout(() => finish(new Error('Nhận diện người nói quá thời gian chờ.')), 15 * 60 * 1000);
    worker.on('message', message => {
      if (message?.type === 'result') finish(null, { turns: message.turns || [], speakerProfiles: message.speakerProfiles || {}, diagnostics: message.diagnostics || {} });
      else if (message?.type === 'error') finish(new Error(message.message || 'Tiến trình nhận diện người nói gặp lỗi.'));
    });
    worker.on('exit', code => {
      if (!settled) finish(new Error(`Tiến trình nhận diện người nói đã dừng bất thường (mã ${code}).`));
    });
    worker.on('error', (type, location) => finish(new Error(`Không khởi động được tiến trình nhận diện người nói: ${type} ${location || ''}`)));
    worker.stderr?.on('data', data => console.warn('[speaker-worker]', data.toString().trim()));
    worker.postMessage({ wav, pitchWav, models, expectedSpeakers });
  });
}

async function ensureSourceSeparationModel() {
  const modelDir = path.join(await getModelDirectory(), 'source-separation');
  const model = path.join(modelDir, 'UVR-MDX-NET-Voc_FT.onnx');
  const existing = await fs.stat(model).catch(() => null);
  if (!existing || existing.size < 5 * 1024 * 1024) throw new Error('Model tách lời thoại khỏi nhạc chưa được tải. Mở mục Model & giọng đọc và tải model trước khi chạy.');
  return model;
}

async function installSourceSeparationModel() {
  const modelDir = path.join(await getModelDirectory(), 'source-separation');
  const model = path.join(modelDir, 'UVR-MDX-NET-Voc_FT.onnx');
  const existing = await fs.stat(model).catch(() => null);
  if (existing?.size >= 5 * 1024 * 1024) return model;
  await fs.mkdir(modelDir, { recursive: true });
  const partial = `${model}.download`;
  await fs.rm(partial, { force: true });
  await downloadFile('https://github.com/k2-fsa/sherpa-onnx/releases/download/source-separation-models/UVR-MDX-NET-Voc_FT.onnx', partial,
    (loaded, total) => emitModelProgress('source-separation', total ? loaded / total * 99 : null, 'Đang tải model tách giọng khỏi nhạc.'));
  await fs.rename(partial, model);
  emitModelProgress('source-separation', 100, 'Model tách giọng khỏi nhạc đã sẵn sàng.');
  return model;
}

function runSourceSeparationWorker(chunks, model, progress = {}) {
  return new Promise((resolve, reject) => {
    const worker = utilityProcess.fork(path.join(__dirname, 'audio-worker.cjs'), [], {
      serviceName: 'KhiDot audio separation',
      stdio: 'pipe'
    });
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      worker.kill();
      error ? reject(error) : resolve(value);
    };
    const timeout = setTimeout(() => finish(new Error('Tách giọng và nhạc quá thời gian chờ.')), 60 * 60 * 1000);
    worker.on('message', message => {
      if (message?.type === 'progress') {
        const start = Number(progress.start) || 70;
        const span = Number(progress.span) || 7;
        const percent = Math.round(start + span * (message.index / Math.max(1, message.total)));
        emitProgress(progress.stage || 'mux', `Đang tách lời thoại và nhạc/hiệu ứng (${message.index}/${message.total}).`, percent);
      } else if (message?.type === 'result') finish(null, message.outputs || []);
      else if (message?.type === 'error') finish(new Error(message.message || 'Tách nguồn audio bị lỗi.'));
    });
    worker.on('exit', code => {
      if (!settled) finish(new Error(`Tiến trình tách audio dừng bất thường (mã ${code}).`));
    });
    worker.on('error', (type, location) => finish(new Error(`Không khởi động được tiến trình tách audio: ${type} ${location || ''}`)));
    worker.stderr?.on('data', data => console.warn('[audio-worker]', data.toString().trim()));
    worker.postMessage({ chunks, model });
  });
}

function concatFilePath(value) {
  return String(value).replace(/\\/g, '/').replace(/'/g, "'\\''");
}

async function createSeparatedAudio(job) {
  const { stdout } = await run(getFfprobe(), ['-v','error','-select_streams','a:0','-show_entries','stream=index','-of','csv=p=0',job.source]);
  if (!stdout.trim()) return null;

  const model = await ensureSourceSeparationModel();
  const workDir = path.join(job.jobDir, 'audio-separation-work');
  await fs.mkdir(workDir, { recursive: true });
  const chunkPattern = path.join(workDir, 'source-%04d.wav');
  const ffmpeg = getFfmpeg();
  try {
    await run(ffmpeg, ['-y','-i',job.source,'-vn','-ac','2','-ar','44100','-c:a','pcm_s16le','-f','segment','-segment_time','30','-reset_timestamps','1',chunkPattern]);
    const chunks = (await fs.readdir(workDir)).filter(name => /^source-\d+\.wav$/i.test(name)).sort().map(name => path.join(workDir, name));
    if (!chunks.length) throw new Error('Không tách được audio stereo từ video nguồn.');
    const outputs = await runSourceSeparationWorker(chunks, model, job.separationProgress);
    if (outputs.length !== chunks.length || outputs.some(item => !item?.accompaniment || !item?.vocals)) throw new Error('Model trả thiếu stem lời thoại hoặc nhạc nền.');
    const accompaniment = path.join(job.jobDir, 'background-accompaniment.wav');
    const vocals = path.join(job.jobDir, 'source-vocals.wav');
    for (const stemName of ['accompaniment', 'vocals']) {
      const list = path.join(workDir, `${stemName}.ffconcat`);
      const contents = outputs.map(item => `file '${concatFilePath(item[stemName])}'`).join('\n');
      await fs.writeFile(list, `ffconcat version 1.0\n${contents}\n`, 'utf8');
      await run(ffmpeg, ['-y','-f','concat','-safe','0','-i',list,'-c:a','pcm_s16le',stemName === 'accompaniment' ? accompaniment : vocals]);
    }
    return { accompaniment, vocals };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function translateSegments(segments, targetLanguage) {
  const key = decodeApiKey();
  if (!key) throw new Error('Nhập ShopDonk API key trong mục Cài đặt để dịch transcript. Video và audio không được gửi lên API.');
  emitProgress('translate', `Dịch ${segments.length} đoạn sang ${targetLanguage} qua API.`, 48);
  const syllablesPerSecond = /^vietnamese$/i.test(targetLanguage) ? 4.2 : 3.1;
  const expectedSpeakers = Number(currentJob?.expectedSpeakers) || 0;
  const chunkSize = 90;
  const map = new Map();
  for (let offset = 0; offset < segments.length; offset += chunkSize) {
    const chunk = segments.slice(offset, offset + chunkSize);
    const contextBefore = segments.slice(Math.max(0, offset - 2), offset);
    const contextAfter = segments.slice(offset + chunk.length, offset + chunk.length + 2);
    const formatRow = segment => {
    const duration = Math.max(0.25, Number(segment.end) - Number(segment.start));
    const targetSyllables = Math.max(2, Math.round(duration * syllablesPerSecond));
    const source = String(segment.source || '').replace(/[\t\r\n]+/g, ' ').trim();
    return `${segment.id}\t${Number(segment.speakerId) || 0}\t${duration.toFixed(2)}\t${targetSyllables}\t${source}`;
    };
    const contextText = [...contextBefore, ...contextAfter].map(formatRow).join('\n');
    const text = `${contextText ? `CONTEXT ONLY, do not output these rows:\n${contextText}\n\n` : ''}ROWS TO TRANSLATE:\n${chunk.map(formatRow).join('\n')}`;
    const response = await fetch('https://api.shopdonk.com/v1/chat/completions', {
      method: 'POST', headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6-luna', temperature: 0.2,
        messages: [
          { role: 'system', content: Number(expectedSpeakers) === 1
            ? `Translate the numbered video transcript into natural conversational ${targetLanguage} for single-voice dubbing. Each input row is ID<TAB>0<TAB>source duration seconds<TAB>approximate target syllable budget<TAB>original words. Do NOT split or classify speakers. Focus strictly on natural phrasing, accurate meaning, and matching each row's approximate target syllable budget. Also suggest a natural delivery pace multiplier (0.90 to 1.15, where 1.00 is normal, 0.90-0.95 is slower/emotional, 1.05-1.15 is brisk/fast). Return exactly one line per active row as ID<TAB>0<TAB>pace<TAB>translation, with no header, markdown, or commentary.`
            : `Translate the numbered video transcript into natural conversational ${targetLanguage} for voice-over. Each input row is ID<TAB>local speaker ID<TAB>source duration seconds<TAB>approximate target syllable budget<TAB>original words. Use all active rows and context rows to maintain dialogue and names. Preserve meaning, turn order, and distinct character voices. Aim near each syllable budget while keeping a natural sentence. Keep existing speaker IDs unless text strongly indicates two local IDs are the same character. Never create IDs absent from the active rows. ${expectedSpeakers ? `The user specified ${expectedSpeakers} speakers, so output IDs only from 0 to ${expectedSpeakers - 1} and merge likely over-split IDs only when justified by dialogue context.` : 'Do not force a speaker count when it is unknown.'} ${segments.length > chunkSize ? 'Speaker IDs are stable across transcript batches, so keep the same mapping used in the surrounding context.' : ''} Text alone cannot prove identity, so preserve uncertain labels. Also suggest a natural delivery pace multiplier (0.90 to 1.15, where 1.00 is normal, 0.90-0.95 is slower/emotional, 1.05-1.15 is brisk/fast). Return exactly one line per active row as ID<TAB>speakerID<TAB>pace<TAB>translation, with no header, markdown, or commentary.` },
          { role: 'user', content: text }
        ] })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Lỗi dịch API (${response.status}): ${data.error?.message || 'kiểm tra model/quyền API key'}`);
    const out = data.choices?.[0]?.message?.content || '';
    for (const line of out.split(/\r?\n/)) {
      const rowWithPace = line.match(/^\s*(\d+)\s*\t\s*(\d+)\s*\t\s*(\d+(?:\.\d+)?)\s*\t\s*(.*?)\s*$/);
      if (rowWithPace) {
        const pace = Math.max(0.90, Math.min(1.15, Number(rowWithPace[3]) || 1.0));
        map.set(Number(rowWithPace[1]), { speakerId: Number(rowWithPace[2]), suggestedPace: pace, translated: rowWithPace[4] });
        continue;
      }
      const row = line.match(/^\s*(\d+)\s*\t\s*(\d+)\s*\t\s*(.*?)\s*$/);
      if (row) map.set(Number(row[1]), { speakerId: Number(row[2]), suggestedPace: 1.0, translated: row[3] });
      else {
        const legacy = line.match(/^\s*(\d+)\s*\t\s*(.*?)\s*$/);
        if (legacy) map.set(Number(legacy[1]), { speakerId: null, suggestedPace: 1.0, translated: legacy[2] });
      }
    }
    const percent = 48 + Math.round((Math.min(segments.length, offset + chunk.length) / Math.max(1, segments.length)) * 5);
    emitProgress('translate', `Đã dịch ${Math.min(segments.length, offset + chunk.length)}/${segments.length} đoạn theo nhóm có ngữ cảnh.`, percent);
  }
  const validIds = new Set(segments.map(segment => Number(segment.speakerId) || 0));
  const translated = segments.map(segment => {
    const row = map.get(segment.id);
    const proposedSpeaker = Number(row?.speakerId);
    const speakerId = Number.isInteger(proposedSpeaker) && validIds.has(proposedSpeaker)
      && (!expectedSpeakers || proposedSpeaker < expectedSpeakers)
      ? proposedSpeaker : Number(segment.speakerId) || 0;
    return { ...segment, localSpeakerId: Number(segment.speakerId) || 0, speakerId, suggestedPace: Number(row?.suggestedPace) || 1.0, translated: row?.translated || '' };
  });
  if (translated.some(s => !s.translated)) throw new Error('API trả thiếu dòng dịch. Chạy lại bước dịch hoặc chỉnh nội dung thủ công.');
  return translated;
}

function mergeSpeakerProfilesByTranslation(profiles, segments) {
  const grouped = new Map();
  for (const segment of segments) {
    const outputId = String(Number(segment.speakerId) || 0);
    const sourceId = String(Number(segment.localSpeakerId ?? segment.speakerId) || 0);
    const profile = profiles?.[sourceId];
    if (!profile) continue;
    if (!grouped.has(outputId)) grouped.set(outputId, []);
    grouped.get(outputId).push(profile);
  }
  const merged = {};
  for (const [id, items] of grouped) {
    const pitches = items.map(item => Number(item.medianF0)).filter(Number.isFinite).sort((a, b) => a - b);
    const genders = new Map();
    for (const item of items) if (item.gender && item.gender !== 'unknown') genders.set(item.gender, (genders.get(item.gender) || 0) + Number(item.voicedFrames || 1));
    const gender = [...genders.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 'unknown';
    merged[id] = {
      medianF0: pitches.length ? pitches[Math.floor(pitches.length / 2)] : null,
      voicedFrames: items.reduce((sum, item) => sum + (Number(item.voicedFrames) || 0), 0),
      gender
    };
  }
  return merged;
}

function srtTime(value) {
  const ms = Math.max(0, Math.round(value * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, f = ms % 1000;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(f).padStart(3,'0')}`;
}

function quotePs(s) { return `'${String(s).replace(/'/g, "''")}'`; }
async function downloadFile(url, destination, onProgress) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`Không tải được thành phần TTS (${response.status}).`);
  const total = Number(response.headers.get('content-length')) || 0;
  let loaded = 0;
  const tracker = new Transform({ transform(chunk, _encoding, callback) {
    loaded += chunk.length;
    onProgress?.(loaded, total);
    callback(null, chunk);
  } });
  try { await pipeline(Readable.fromWeb(response.body), tracker, createWriteStream(destination)); }
  catch (error) { await fs.rm(destination, { force: true }).catch(() => {}); throw error; }
}

async function findFile(root, filename) {
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === filename.toLowerCase()) return full;
    if (entry.isDirectory()) { const found = await findFile(full, filename); if (found) return found; }
  }
  return null;
}

async function findOnnxWeight(root) {
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.onnx')) return full;
    if (entry.isDirectory()) { const found = await findOnnxWeight(full); if (found) return found; }
  }
  return null;
}

async function ensurePiperRuntime(progressKey = 'piper-vi-vivos') {
  const home = path.join(userData, 'piper-runtime');
  let binary = await findFile(home, 'piper.exe').catch(() => null);
  if (!binary) {
    const archive = path.join(userData, 'piper-windows.zip');
    await downloadFile('https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip', archive,
      (loaded, total) => emitModelProgress(progressKey, total ? loaded / total * 35 : null, 'Đang tải bộ chạy Piper cho Windows.'));
    await fs.mkdir(home, { recursive: true });
    await run('tar.exe', ['-xf', archive, '-C', home]);
    await fs.rm(archive, { force: true });
    binary = await findFile(home, 'piper.exe');
  }
  if (!binary) throw new Error('Không tìm thấy piper.exe sau khi giải nén bộ TTS.');
  return binary;
}

async function resolvePiperVoiceFiles(voiceKey) {
  const settings = await readAppSettings();
  const key = voiceKey || settings.ttsVoiceKey || DEFAULT_TTS_VOICE;
  if (key === 'piper-vi-custom' && settings.customPiperVoice?.model && settings.customPiperVoice?.config) {
    return { key, model: settings.customPiperVoice.model, config: settings.customPiperVoice.config };
  }
  const spec = PIPER_VOICES.find(v => v.key === key) || PIPER_VOICES[0];
  const voiceDir = path.join(userData, 'voices', 'vi-VN');
  const model = path.join(voiceDir, spec.filename);
  return { key: spec.key, model, config: `${model}.json`, spec };
}

async function sanitizePiperConfig(configPath) {
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const cfg = JSON.parse(raw);
    if (cfg?.phoneme_id_map && typeof cfg.phoneme_id_map === 'object') {
      let changed = false;
      for (const key of Object.keys(cfg.phoneme_id_map)) {
        if ([...key].length > 1) {
          delete cfg.phoneme_id_map[key];
          changed = true;
        }
      }
      if (changed) {
        await fs.writeFile(configPath, JSON.stringify(cfg, null, 2), 'utf8');
      }
    }
    return cfg;
  } catch {
    return null;
  }
}

async function ensurePiperVietnamese(voiceKey) {
  const home = path.join(userData, 'piper-runtime');
  const binary = await findFile(home, 'piper.exe').catch(() => null);
  if (!binary) throw new Error('Bộ giọng Piper chưa được tải. Mở mục Model & giọng đọc và tải model trước khi chạy.');
  const resolved = await resolvePiperVoiceFiles(voiceKey);
  if (!(await fs.stat(resolved.model).catch(() => null)) || !(await fs.stat(resolved.config).catch(() => null))) {
    throw new Error('Giọng tiếng Việt Piper đang chọn chưa được tải. Mở mục Model & giọng đọc và tải model trước khi chạy.');
  }
  const cfg = await sanitizePiperConfig(resolved.config);
  const numSpeakers = Number(cfg?.num_speakers) || 1;
  return { binary, model: resolved.model, config: resolved.config, key: resolved.key, numSpeakers, multiSpeaker: numSpeakers > 1 };
}

async function installPiperVoice(voiceKey = DEFAULT_TTS_VOICE) {
  const spec = PIPER_VOICES.find(v => v.key === voiceKey) || PIPER_VOICES[0];
  const binary = await ensurePiperRuntime(spec.key);
  const voiceDir = path.join(userData, 'voices', 'vi-VN');
  const model = path.join(voiceDir, spec.filename);
  const config = `${model}.json`;
  if (!(await fs.stat(model).catch(() => null))) {
    await downloadFile(`${spec.urlBase}/${spec.filename}`, model,
      (loaded, total) => emitModelProgress(spec.key, 35 + (total ? loaded / total * 63 : 0), `Đang tải ${spec.name}.`));
  }
  if (!(await fs.stat(config).catch(() => null))) {
    await downloadFile(`${spec.urlBase}/${spec.filename}.json`, config,
      (loaded, total) => emitModelProgress(spec.key, 98 + (total ? loaded / total * 1 : 0), 'Đang tải cấu hình giọng đọc.'));
  }
  emitModelProgress(spec.key, 100, `${spec.name} đã sẵn sàng.`);
  return { binary, model, config };
}

function whisperCachePath(modelDir, modelId) {
  const [owner, name] = modelId.split('/');
  return path.join(modelDir, owner, name);
}

async function isWhisperModelInstalled(modelId, modelDir) {
  if (!ASR_MODELS.some(model => model.id === modelId)) return false;
  const baseDir = modelDir || await getModelDirectory();
  const root = whisperCachePath(baseDir, modelId);
  const config = await fs.stat(path.join(root, 'config.json')).catch(() => null);
  if (!config?.isFile()) return false;
  return Boolean(await findOnnxWeight(root).catch(() => null));
}

async function listModels() {
  const settings = await readAppSettings();
  const modelDir = await getModelDirectory();
  const selected = ASR_MODELS.some(model => model.id === settings.asrModel) ? settings.asrModel : DEFAULT_ASR_MODEL;
  const asr = await Promise.all(ASR_MODELS.map(async model => ({
    key: model.key, modelId: model.id, name: model.name, category: 'asr', size: model.size, note: model.note,
    installed: await isWhisperModelInstalled(model.id, modelDir), selected: selected === model.id,
    license: model.license, licenseUrl: 'https://huggingface.co/' + model.id,
    hardware: model.hardware, languages: model.languages
  })));
  const diarizationDir = path.join(modelDir, 'speaker-diarization');
  const segmentation = await findFile(diarizationDir, 'model.onnx').catch(() => null);
  const embeddingPath = path.join(diarizationDir, '3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx');
  const embedding = await fs.stat(embeddingPath).catch(() => null);
  const separationPath = path.join(modelDir, 'source-separation', 'UVR-MDX-NET-Voc_FT.onnx');
  const separation = await fs.stat(separationPath).catch(() => null);
  const piperBinary = await findFile(path.join(userData, 'piper-runtime'), 'piper.exe').catch(() => null);
  const selectedTts = settings.ttsVoiceKey || DEFAULT_TTS_VOICE;
  const vieneuMeta = await getVieneuMeta();
  const vieneuItem = {
    key: 'vieneu-v3-turbo',
    name: 'VieNeu-TTS v3 Turbo · Giọng Việt chất lượng cao (Mặc định)',
    category: 'tts',
    size: 'khoảng 400–800 MB',
    note: 'Giọng Việt chuẩn 48 kHz, đa vùng miền Bắc–Trung–Nam (mặc định: Hải Đăng - Nam - Bắc). Chạy offline qua Python.',
    installed: Boolean(vieneuMeta.data?.installed),
    selected: selectedTts === 'vieneu-v3-turbo',
    voices: vieneuMeta.data?.voices || [],
    defaultVoiceId: vieneuMeta.data?.defaultVoiceId || DEFAULT_VIENEU_VOICE,
    license: 'Open Source (pnnbao97/VieNeu-TTS)',
    licenseUrl: 'https://github.com/pnnbao97/VieNeu-TTS',
    hardware: 'Python 3.10+, RAM 8 GB trở lên; chạy CPU hoặc GPU.',
    languages: 'Tiếng Việt (Bắc / Trung / Nam) + Anh–Việt.'
  };
  const piperItems = await Promise.all(PIPER_VOICES.map(async spec => {
    const modelPath = path.join(userData, 'voices', 'vi-VN', spec.filename);
    const modelStat = await fs.stat(modelPath).catch(() => null);
    const cfgStat = await fs.stat(`${modelPath}.json`).catch(() => null);
    return {
      key: spec.key, name: spec.name, category: 'tts', size: spec.size, note: spec.note,
      installed: Boolean(piperBinary && modelStat?.isFile() && cfgStat?.isFile()),
      selected: selectedTts === spec.key,
      license: spec.license, licenseUrl: spec.licenseUrl, hardware: spec.hardware, languages: spec.languages
    };
  }));
  const ttsItems = [vieneuItem, ...piperItems];
  if (settings.customPiperVoice?.model && settings.customPiperVoice?.config) {
    const mStat = await fs.stat(settings.customPiperVoice.model).catch(() => null);
    const cStat = await fs.stat(settings.customPiperVoice.config).catch(() => null);
    ttsItems.push({
      key: 'piper-vi-custom',
      name: `Giọng tùy chỉnh · ${settings.customPiperVoice.name || 'Custom Piper'}`,
      category: 'tts',
      size: mStat?.size ? `${Math.round(mStat.size / (1024 * 1024))} MB` : 'Tùy chỉnh',
      note: `File model: ${settings.customPiperVoice.model}`,
      installed: Boolean(piperBinary && mStat?.isFile() && cStat?.isFile()),
      selected: selectedTts === 'piper-vi-custom',
      license: 'Theo model người dùng nhập',
      licenseUrl: '#',
      hardware: 'Chạy CPU cục bộ qua Piper.',
      languages: 'Tùy model đã nhập.'
    });
  }
  return {
    directory: modelDir, selectedAsr: selected, selectedTts,
    items: [
      ...asr,
      { key: 'speaker-diarization', name: 'Nhận diện người nói · Pyannote + 3D-Speaker', category: 'speaker', size: 'khoảng 100 MB', note: 'Phân đoạn lượt thoại và gom các đoạn theo đặc trưng giọng.', installed: Boolean(segmentation && embedding?.isFile()), license: 'Xem giấy phép của từng model upstream', licenseUrl: 'https://github.com/k2-fsa/sherpa-onnx', hardware: 'RAM 8 GB trở lên, CPU đa nhân; GPU không bắt buộc.', languages: 'Phân biệt đặc trưng âm thanh, không dịch transcript.' },
      { key: 'source-separation', name: 'Tách giọng khỏi nhạc · UVR MDX-Net', category: 'separation', size: 'khoảng 64 MB', note: 'Tách stem giọng nói và nhạc nền trước khi nhận diện.', installed: Boolean(separation?.isFile() && separation.size > 5 * 1024 * 1024), license: 'Xem giấy phép của model và mã nguồn upstream', licenseUrl: 'https://github.com/k2-fsa/sherpa-onnx', hardware: 'RAM 8 GB trở lên; CPU đa nhân. GPU hỗ trợ tăng tốc nếu có.', languages: 'Xử lý âm thanh, không phụ thuộc ngôn ngữ văn bản.' },
      ...ttsItems
    ]
  };
}

async function installModelByKey(key) {
  const whisper = ASR_MODELS.find(model => model.key === key);
  if (whisper) {
    modelDownloadProgress = { key };
    emitModelProgress(key, 0, `Chuẩn bị tải ${whisper.name}.`);
    await downloadWhisperModel(whisper.id);
    return;
  }
  modelDownloadProgress = { key };
  if (key === 'speaker-diarization') await installDiarizationModels();
  else if (key === 'source-separation') await installSourceSeparationModel();
  else if (key === 'vieneu-v3-turbo') await installVieneuTts();
  else if (PIPER_VOICES.some(v => v.key === key)) await installPiperVoice(key);
  else throw new Error('Không có model nào với mã này.');
}

async function downloadModel(key) {
  if (active) throw new Error('Không thể tải model khi quy trình video đang chạy.');
  if (activeModelInstall) throw new Error('Đang tải model khác. Hãy đợi tải xong rồi thử lại.');
  activeModelInstall = true;
  try {
    await installModelByKey(key);
    return listModels();
  } catch (error) {
    emitModelProgress(key, null, `Tải thất bại: ${error.message || error}`);
    throw error;
  } finally {
    activeModelInstall = false;
    modelDownloadProgress = null;
  }
}

async function downloadCoreModels(requestedAsrModelId) {
  if (active) throw new Error('Không thể tải model khi quy trình video đang chạy.');
  if (activeModelInstall) throw new Error('Đang tải model khác. Hãy đợi tải xong rồi thử lại.');
  activeModelInstall = true;
  try {
    const settings = await readAppSettings();
    let selected = ASR_MODELS.some(model => model.id === settings.asrModel) ? settings.asrModel : DEFAULT_ASR_MODEL;
    if (requestedAsrModelId && ASR_MODELS.some(model => model.id === requestedAsrModelId)) {
      selected = requestedAsrModelId;
      await fs.mkdir(userData, { recursive: true });
      await fs.writeFile(settingsFile, JSON.stringify({ ...settings, asrModel: selected }, null, 2), 'utf8');
    }
    const selectedAsr = ASR_MODELS.find(model => model.id === selected);
    for (const key of [selectedAsr.key, 'speaker-diarization', 'source-separation', 'vieneu-v3-turbo']) {
      const current = await listModels();
      if (current.items.find(item => item.key === key)?.installed) {
        emitModelProgress(key, 100, 'Model đã có sẵn, bỏ qua tải lại.');
        continue;
      }
      await installModelByKey(key);
    }
    return listModels();
  } catch (error) {
    emitModelProgress(modelDownloadProgress?.key || 'core', null, `Tải bộ model cơ bản thất bại: ${error.message || error}`);
    throw error;
  } finally {
    activeModelInstall = false;
    modelDownloadProgress = null;
  }
}

async function previewPiperVoice(payload = {}) {
  const settings = await readAppSettings();
  const selectedTts = settings.ttsVoiceKey || DEFAULT_TTS_VOICE;
  const text = String(payload.text || 'Xin chào, đây là giọng đọc xem thử.').trim().slice(0, 220);
  if (!text) throw new Error('Nhập câu ngắn để nghe thử giọng.');
  if (selectedTts === 'vieneu-v3-turbo') {
    const meta = await getVieneuMeta();
    if (!meta.data?.installed) throw new Error('Hãy tải VieNeu-TTS v3 Turbo trước khi nghe thử.');
    const voiceReq = String(payload.vieneuVoice || settings.voice?.vieneuVoice || DEFAULT_VIENEU_VOICE);
    const output = path.join(userData, 'cache', `vieneu-preview-${Date.now()}.wav`);
    await fs.mkdir(path.dirname(output), { recursive: true });
    try {
      const res = await runVieneuSynthesize([{ id: 'preview', text, voice: voiceReq, output }]);
      return { audio: `data:audio/wav;base64,${(await fs.readFile(output)).toString('base64')}`, voiceLabel: res.labels?.preview || voiceReq };
    } finally { await fs.rm(output, { force: true }).catch(() => {}); }
  }
  const piper = await ensurePiperVietnamese();
  const speaker = piper.multiSpeaker
    ? (payload.mode === 'match'
      ? Number(mapPiperVoices([{ speakerId: 0 }], { '0': { gender: payload.gender || 'unknown', medianF0: Number(payload.pitchHz) || null } }, await profilePiperVoices(piper, false), { mode: 'match' })['0']?.speakerId) || 0
      : Math.max(0, Math.min(piper.numSpeakers - 1, Number(payload.speakerId) || 0)))
    : 0;
  const output = path.join(userData, 'cache', `voice-preview-${Date.now()}-${speaker}.wav`);
  await fs.mkdir(path.dirname(output), { recursive: true });
  try {
    const args = ['--model', piper.model, '--config', piper.config];
    if (piper.multiSpeaker) args.push('--speaker', String(speaker));
    args.push('--noise_scale', '0.72', '--noise_w', '0.85', '--length_scale', '0.97', '--sentence_silence', '0.05', '--output_file', output);
    await run(piper.binary, args, { cwd: path.dirname(piper.binary), stdin: `${text}\n` });
    return { audio: `data:audio/wav;base64,${(await fs.readFile(output)).toString('base64')}`, speakerId: speaker };
  } finally { await fs.rm(output, { force: true }).catch(() => {}); }
}

async function assertModelsReady(options = {}) {
  if (activeModelInstall) throw new Error('Đang tải model. Hãy chờ tải xong trước khi chạy video.');
  const settings = await readAppSettings();
  const modelId = ASR_MODELS.some(model => model.id === settings.asrModel) ? settings.asrModel : DEFAULT_ASR_MODEL;
  const models = await listModels();
  const missing = [];
  if (!models.items.find(item => item.modelId === modelId)?.installed) missing.push('Whisper đã chọn');
  const requiredAux = Number(options.expectedSpeakers) === 1 ? ['source-separation'] : ['speaker-diarization', 'source-separation'];
  for (const key of requiredAux) if (!models.items.find(item => item.key === key)?.installed) missing.push(models.items.find(item => item.key === key).name);
  if (/^Vietnamese$/i.test(String(options.target || 'Vietnamese')) && !models.items.some(item => item.category === 'tts' && item.installed)) missing.push('Giọng Piper tiếng Việt');
  if (missing.length) throw new Error(`Cần tải model trước khi chạy. Thiếu ${missing.join(', ')}. Mở mục Model & giọng đọc để tải trước.`);
  return modelId;
}

function piperGenderForPitch(medianF0) {
  return classifyVoiceGender({ medianF0, voicedFrames: 5 });
}

async function buildPiperVoiceProfiles(piper, reportProgress = true) {
  const profilePath = path.join(path.dirname(piper.model), 'speaker-profiles-v1.json');
  const cached = await fs.readFile(profilePath, 'utf8').then(JSON.parse).catch(() => null);
  if (cached?.version === 1 && Array.isArray(cached.voices) && cached.voices.filter(voice => Number.isFinite(Number(voice.medianF0))).length >= 60) {
    return cached.voices;
  }

  if (reportProgress) emitProgress('tts', 'Đang đo âm vực 65 giọng tiếng Việt để chọn giọng gần với người nói.', 65);
  const scratch = path.join(userData, 'cache', `voice-profile-${Date.now()}`);
  await fs.mkdir(scratch, { recursive: true });
  const voices = [];
  const requests = [];
  try {
    for (let speakerId = 0; speakerId < 65; speakerId++) {
      const sample = path.join(scratch, `speaker-${speakerId}.wav`);
      requests.push(JSON.stringify({ text: 'Xin chào, hôm nay chúng ta cùng bắt đầu nhé!', speaker_id: speakerId, output_file: sample }));
    }
    // Keep one Piper process open so loading the 28 MB model happens only once.
    await run(piper.binary, [
      '--model', piper.model, '--config', piper.config, '--json-input', '--quiet',
      '--noise_scale', '0.72', '--noise_w', '0.85', '--length_scale', '0.97',
      '--sentence_silence', '0.05'
    ], { cwd: path.dirname(piper.binary), stdin: `${requests.join('\n')}\n` });
    for (let speakerId = 0; speakerId < 65; speakerId++) {
      const sample = path.join(scratch, `speaker-${speakerId}.wav`);
      try {
        const audio = readPcmWav(await fs.readFile(sample));
        const profile = estimatePitchProfile(audio.samples, audio.sampleRate);
        if (profile.medianF0) voices.push({ speakerId, medianF0: profile.medianF0, gender: piperGenderForPitch(profile.medianF0) });
      } catch (error) {
        console.warn(`Unable to profile Piper speaker ${speakerId}:`, error?.message || error);
      }
      if (speakerId % 16 === 15 || speakerId === 64) {
        if (reportProgress) emitProgress('tts', `Đang đo âm vực giọng tiếng Việt (${speakerId + 1}/65).`, 65 + Math.round((speakerId + 1) / 65 * 3));
      }
    }
  } finally {
    await fs.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
  if (voices.length < 2) {
    console.warn('Piper voice profiling returned too few speakers. Using voice IDs in detection order.');
    return Array.from({ length: 65 }, (_, speakerId) => ({ speakerId, medianF0: null, gender: 'unknown' }));
  }
  await fs.mkdir(path.dirname(profilePath), { recursive: true });
  await fs.writeFile(profilePath, JSON.stringify({ version: 1, voices }, null, 2), 'utf8');
  return voices;
}

function profilePiperVoices(piper, reportProgress = true) {
  if (!piperVoiceProfilesPromise) {
    piperVoiceProfilesPromise = buildPiperVoiceProfiles(piper, reportProgress).catch(error => {
      piperVoiceProfilesPromise = null;
      throw error;
    });
  }
  return piperVoiceProfilesPromise;
}

function textForNaturalSpeech(segment) {
  let text = String(segment.translated || '').trim();
  if (!text) return text;
  const source = String(segment.source || '').trim();
  const sourceEnd = source.match(/([!?。！？])(?:["'”’)]*)$/)?.[1];
  const targetEnd = text.match(/([.!?。！？…])(["'”’)]*)$/);
  if (targetEnd) {
    if (sourceEnd === '?' || sourceEnd === '？' || sourceEnd === '!' || sourceEnd === '！') {
      const punctuation = sourceEnd === '？' ? '?' : sourceEnd === '！' ? '!' : sourceEnd;
      return text.replace(/([.!?。！？…])(["'”’)]*)$/, `${punctuation}$2`);
    }
    return text;
  }
  const punctuation = sourceEnd === '？' ? '?' : sourceEnd === '！' ? '!' : sourceEnd || '.';
  return `${text}${punctuation}`;
}

async function synthesizeWindowsVoice(segments, directory, languageTag, speakerProfiles = {}, voiceOptions = {}) {
  const voiceLabelsById = {};
  if (/^vi[-_]vn$/i.test(languageTag)) {
    const settings = await readAppSettings();
    const selectedTts = settings.ttsVoiceKey || DEFAULT_TTS_VOICE;
    if (selectedTts === 'vieneu-v3-turbo') {
      const meta = await getVieneuMeta();
      if (!meta.data?.installed) throw new Error('VieNeu-TTS v3 Turbo chưa được tải. Mở mục Model & giọng đọc để tải trước.');
      const chosenVoice = String(voiceOptions.vieneuVoice || settings.voice?.vieneuVoice || DEFAULT_VIENEU_VOICE);
      emitProgress('tts', `Đang tạo giọng tiếng Việt bằng VieNeu-TTS v3 Turbo (${chosenVoice}).`, 70);
      const items = segments.map(segment => ({
        id: segment.id,
        text: textForNaturalSpeech(segment),
        voice: chosenVoice,
        output: path.join(directory, `voice-${segment.id}.wav`)
      }));
      const res = await runVieneuSynthesize(items);
      for (const segment of segments) {
        voiceLabelsById[segment.id] = `VieNeu · ${res.labels?.[String(segment.id)] || chosenVoice}`;
      }
      return voiceLabelsById;
    }
    const piper = await ensurePiperVietnamese();
    const spec = PIPER_VOICES.find(v => v.key === piper.key);
    const shortVoiceName = piper.key === 'piper-vi-vivos' ? 'Piper VIVOS'
      : piper.key === 'piper-vi-vais1000' ? 'Piper VAIS-1000'
        : piper.key === 'piper-vi-25hours' ? 'Piper 25hours'
          : (spec?.name || path.basename(piper.model, '.onnx'));
    if (piper.multiSpeaker && !voiceOptions.singleVoice) {
      const targetVoices = await profilePiperVoices(piper);
      const voiceMap = mapPiperVoices(segments, speakerProfiles, targetVoices, voiceOptions);
      await fs.writeFile(path.join(directory, 'speaker-voice-mapping.json'), JSON.stringify(voiceMap, null, 2), 'utf8');
      emitProgress('tts', 'Đang tạo giọng có âm vực phù hợp với từng người nói, giữ nhịp đọc tự nhiên.', 70);
      for (const segment of segments) {
        const speaker = Math.max(0, Math.min(piper.numSpeakers - 1, Number(voiceMap[String(segment.speakerId)]?.speakerId) || 0));
        voiceLabelsById[segment.id] = `${shortVoiceName} #${String(speaker + 1).padStart(2, '0')}`;
        await run(piper.binary, [
          '--model', piper.model, '--config', piper.config, '--speaker', String(speaker),
          '--noise_scale', '0.72', '--noise_w', '0.85', '--length_scale', '0.97',
          '--sentence_silence', '0.05', '--output_file', path.join(directory, `voice-${segment.id}.wav`)
        ], { cwd: path.dirname(piper.binary), stdin: `${textForNaturalSpeech(segment)}\n` });
      }
    } else if (piper.multiSpeaker && voiceOptions.singleVoice) {
      const speaker = Math.max(0, Math.min(piper.numSpeakers - 1, Number(voiceOptions.speakerId) || 0));
      const label = `${shortVoiceName} #${String(speaker + 1).padStart(2, '0')}`;
      emitProgress('tts', `Đang tạo 1 giọng đọc tiếng Việt (${label}).`, 70);
      for (const segment of segments) {
        voiceLabelsById[segment.id] = label;
        await run(piper.binary, [
          '--model', piper.model, '--config', piper.config, '--speaker', String(speaker),
          '--noise_scale', '0.72', '--noise_w', '0.85', '--length_scale', '0.97',
          '--sentence_silence', '0.05', '--output_file', path.join(directory, `voice-${segment.id}.wav`)
        ], { cwd: path.dirname(piper.binary), stdin: `${textForNaturalSpeech(segment)}\n` });
      }
    } else {
      emitProgress('tts', `Đang tạo giọng đọc tiếng Việt offline (${shortVoiceName}).`, 70);
      for (const segment of segments) {
        voiceLabelsById[segment.id] = shortVoiceName;
        await run(piper.binary, [
          '--model', piper.model, '--config', piper.config,
          '--noise_scale', '0.72', '--noise_w', '0.85', '--length_scale', '0.97',
          '--sentence_silence', '0.05', '--output_file', path.join(directory, `voice-${segment.id}.wav`)
        ], { cwd: path.dirname(piper.binary), stdin: `${textForNaturalSpeech(segment)}\n` });
      }
    }
    return voiceLabelsById;
  }
  const payload = path.join(directory, 'tts-input.json');
  const script = path.join(directory, 'synthesize.ps1');
  await fs.writeFile(payload, JSON.stringify(segments.map(s => ({ id: s.id, text: textForNaturalSpeech(s), speakerId: s.speakerId || 0, gender: s.speakerGender || 'unknown' }))));
  const ps = `Add-Type -AssemblyName System.Speech\n$items = Get-Content -Raw ${quotePs(payload)} | ConvertFrom-Json\n$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer\n$voices = $synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo }\n$culture = ${quotePs(languageTag + '*')}\nforeach ($item in $items) {\n  $voice = $voices | Where-Object { $_.Culture.Name -like $culture -and ($item.gender -eq 'unknown' -or $_.Gender.ToString().ToLowerInvariant() -eq $item.gender) } | Select-Object -First 1\n  if (-not $voice) { $voice = $voices | Where-Object { $_.Culture.Name -like $culture } | Select-Object -First 1 }\n  if (-not $voice) { throw 'No installed offline voice for ${languageTag}. Install a Windows speech voice for the target language.' }\n  $synth.SelectVoice($voice.Name); $synth.SetOutputToWaveFile((Join-Path ${quotePs(directory)} ('voice-' + $item.id + '.wav'))); $synth.Speak($item.text)\n}\n$synth.Dispose()\n`;
  await fs.writeFile(script, ps, 'utf8');
  await run('powershell.exe', ['-NoProfile','-ExecutionPolicy','Bypass','-File',script]);
  for (const segment of segments) voiceLabelsById[segment.id] = `Windows TTS (${languageTag})`;
  return voiceLabelsById;
}

async function prepareTranscript(options) {
  const input = String(options.input || '').trim();
  const target = String(options.target || 'Vietnamese');
  const outputRoot = options.outputDir || (await readAppSettings()).outputDir || DEFAULT_OUTPUT_DIR;
  if (!input) throw new Error('Chọn file hoặc nhập URL video.');
  const jobDir = path.join(outputRoot, `job-${new Date().toISOString().replace(/[:.]/g,'-')}`);
  await fs.mkdir(jobDir, { recursive: true });
  let source = input;
  if (/^https?:\/\//i.test(input)) {
    emitProgress('download', 'Đang tải URL video trực tiếp.', 5);
    const res = await fetch(input);
    if (!res.ok || !res.headers.get('content-type')?.startsWith('video/')) throw new Error('URL cần trỏ trực tiếp tới file video có thể tải; trang YouTube/TikTok chưa hỗ trợ trong bản demo.');
    source = path.join(jobDir, 'source-video');
    await fs.writeFile(source, Buffer.from(await res.arrayBuffer()));
  }
  const ffmpeg = getFfmpeg();
  const duration = await getDuration(source);
  if (!duration) throw new Error('Không đọc được video. Kiểm tra codec/định dạng và FFmpeg.');
  const wav = path.join(jobDir, 'source-16k.wav');
  emitProgress('audio', 'Tách âm thanh cục bộ bằng FFmpeg.', 8);
  await run(ffmpeg, ['-y','-i',source,'-vn','-ac','1','-ar','16000','-c:a','pcm_s16le',wav]);
  emitProgress('audio', 'Tách riêng lời thoại, nhạc và hiệu ứng bằng model chạy cục bộ.', 10);
  const separatedAudio = await createSeparatedAudio({ source, jobDir, duration, separationProgress: { stage: 'audio', start: 10, span: 5 } });
  let recognitionWav = wav;
  if (separatedAudio?.vocals) {
    recognitionWav = path.join(jobDir, 'source-vocals-16k.wav');
    await run(ffmpeg, ['-y','-i',separatedAudio.vocals,'-ac','1','-ar','16000','-c:a','pcm_s16le',recognitionWav]);
  }
  emitProgress('asr', `Nhận diện lời nói cục bộ bằng ${options.asrModel || DEFAULT_ASR_MODEL} trên stem thoại.`, 16);
  let segments = await transcribe(recognitionWav, options.asrModel || DEFAULT_ASR_MODEL);
  if (containsOnlyAudioEventTags(segments)) {
    emitProgress('asr', 'Stem thoại không có câu chữ rõ ràng, đang thử nhận diện lại audio nguồn.', 19);
    segments = await transcribe(wav, options.asrModel || DEFAULT_ASR_MODEL);
  }
  if (containsOnlyAudioEventTags(segments)) throw new Error('Không tìm thấy lời thoại nhận diện được trong video.');
  let speakerWarning = '';
  let speakerDiagnostics = null;
  let speakerProfiles = {};
  if (Number(options.expectedSpeakers) === 1) {
    segments = groupSpeakerWords(segments.map(segment => ({ ...segment, speakerId: 0 })));
    speakerProfiles = { '0': { medianF0: null, voicedFrames: 0, gender: 'unknown' } };
    speakerDiagnostics = { expectedSpeakers: 1, mode: 'single-voice-fast', transcriptSegments: segments.length };
  } else {
    try {
      const assigned = await assignSpeakers(wav, segments, options.expectedSpeakers, jobDir, recognitionWav);
      segments = assigned.segments;
      speakerProfiles = assigned.speakerProfiles;
      speakerDiagnostics = {
        expectedSpeakers: Number(options.expectedSpeakers) || 0,
        transcriptSpeakers: [...new Set(segments.map(segment => Number(segment.speakerId)))],
        transcriptSegments: segments.length,
        speakerProfiles,
        localClusterRemap: assigned.clusterLimit
      };
    } catch (error) {
      console.error('Speaker diarization failed:', error);
      await fs.writeFile(path.join(jobDir, 'diarization-error.txt'), error?.stack || String(error), 'utf8').catch(() => {});
      segments = groupSpeakerWords(segments.map(segment => ({ ...segment, speakerId: 0 })));
      speakerProfiles = { '0': { medianF0: null, voicedFrames: 0, gender: 'unknown' } };
      speakerWarning = ` · không phân biệt được người nói (${error.message}), dùng giọng dự phòng`;
    }
  }
  const speakerCount = new Set(segments.map(segment => segment.speakerId)).size;
  speakerDiagnostics = { ...(speakerDiagnostics || {}), transcriptSpeakerCount: speakerCount, warning: speakerWarning };
  await fs.writeFile(path.join(jobDir, 'speaker-diagnostics.json'), JSON.stringify(speakerDiagnostics, null, 2), 'utf8').catch(() => {});
  emitProgress('asr', `Đã nhận diện ${segments.length} đoạn, ${speakerCount} người nói${speakerWarning}.`, 43);
  await fs.writeFile(path.join(jobDir, 'transcript-source.json'), JSON.stringify(segments, null, 2), 'utf8');
  currentJob = { source, wav, recognitionWav, separatedAudio, jobDir, duration, target, segments, speakerProfiles, expectedSpeakers: Number(options.expectedSpeakers) || 0 };
  return { segments, folder:jobDir, duration };
}

async function exportVideo(job, payload, requestedLocale, requestedOptions = {}) {
  const translated = (payload || job.segments || []).map((s,i)=>{
    const speakerId = Math.max(0, Number(s.speakerId)||0);
    const profile = job.speakerProfiles?.[String(speakerId)] || {};
    return { id:i, start:Number(s.start)||0, end:Number(s.end)||0, source:String(s.source||''), translated:String(s.translated||'').trim(), speakerId, suggestedPace: Math.max(0.90, Math.min(1.15, Number(s.suggestedPace) || 1.0)), speakerGender:profile.gender || 'unknown', speakerPitchHz:Number(profile.medianF0) || null };
  }).filter(s=>s.translated);
  if (!translated.length) throw new Error('Không có bản dịch để xuất.');
  const target = job.target || 'Vietnamese';
  const transcriptPath = path.join(job.jobDir, 'captions.srt');
  await fs.writeFile(transcriptPath, translated.map((s,i) => `${i+1}\n${srtTime(s.start)} --> ${srtTime(Math.max(s.start + 0.6, s.end))}\n${s.translated}\n`).join('\n'), 'utf8');
  emitProgress('tts', `Tạo giọng ${target} offline${/^vi[-_]vn$/i.test(requestedLocale || job.locale || '') ? ' theo từng người nói' : ''}.`, 62);
  const locale = requestedLocale || job.locale || ({ Vietnamese:'vi-VN', English:'en-US', Japanese:'ja-JP', Korean:'ko-KR', French:'fr-FR', Spanish:'es-ES', Chinese:'zh-CN', German:'de-DE' }[target] || 'vi-VN');
  const settings = await readAppSettings();
  const singleVoice = Number(job.expectedSpeakers) === 1;
  const voiceLabelsById = await synthesizeWindowsVoice(translated, job.jobDir, locale, job.speakerProfiles || {}, {
    singleVoice,
    mode: requestedOptions.voiceAssignmentMode || settings.voice?.mode || 'match',
    speakerId: requestedOptions.piperSpeakerId ?? settings.voice?.speakerId ?? 0,
    speakerById: sanitizeSpeakerVoiceMap(job.reviewVoiceAssignments || requestedOptions.voiceBySpeaker || settings.voice?.speakerById)
  });
  emitSegments('translated', translated.map(segment => ({
    ...segment,
    singleVoice,
    voiceLabel: voiceLabelsById?.[segment.id] || ''
  })));
  const baseSpeed = Math.max(0.5, Math.min(1.5, Number(requestedOptions.speechSpeed ?? job.exportOptions?.speechSpeed) || 1.0));
  const voiceTimeline = [];
  for (let index = 0; index < translated.length; index++) {
    const segment = translated[index];
    const rawDuration = await getDuration(path.join(job.jobDir, `voice-${segment.id}.wav`));
    const nextStart = translated.slice(index + 1).map(next => Number(next.start)).find(start => start > segment.start + 0.08);
    // Start at exact original start time; allow natural speech to extend into silence
    // before nextStart, leaving a 0.10s safety breathing gap before the next line.
    const boundary = Number.isFinite(nextStart) ? Math.min(job.duration, nextStart - 0.10) : job.duration;
    const available = Math.max(0.30, boundary - segment.start);
    const lineBaseSpeed = Math.max(0.65, Math.min(1.35, baseSpeed * (segment.suggestedPace || 1.0)));
    voiceTimeline.push(fitVoiceToWindow(rawDuration, available, lineBaseSpeed, 1.25));
  }
  const overrunCount = voiceTimeline.filter(item => item.overrun).length;
  if (overrunCount) emitProgress('tts', `${overrunCount} câu vượt khoảng thời lượng gốc sau khi giới hạn tăng tốc. App giữ nhịp đọc và báo lại trong log job.`, 69);
  await fs.writeFile(path.join(job.jobDir, 'voice-timing.json'), JSON.stringify(translated.map((segment, index) => ({
    id: segment.id, start: segment.start, sourceEnd: segment.end,
    rawDuration: voiceTimeline[index].rawDuration,
    available: voiceTimeline[index].available,
    atempo: voiceTimeline[index].atempo,
    predictedEnd: segment.start + voiceTimeline[index].outputDuration,
    overrun: voiceTimeline[index].overrun
  })), null, 2), 'utf8');
  emitProgress('mux', 'Hạ stem nền trong lúc thoại rồi ghép giọng dịch và phụ đề.', 70);
  const separatedAudio = job.separatedAudio || await createSeparatedAudio(job);
  const accompaniment = separatedAudio?.accompaniment || null;
  const out = path.join(job.jobDir, 'dubbed.mp4');
  const args = ['-y','-i',job.source];
  if (accompaniment) args.push('-i', accompaniment);
  for (const s of translated) args.push('-i', path.join(job.jobDir, `voice-${s.id}.wav`));
  const options = { ...(job.exportOptions || {}), ...requestedOptions };
  const videoDimensions = await getVideoDimensions(job.source);
  const subtitleStyle = getSubtitleStyle(options, videoDimensions.height, videoDimensions.width);
  const filters = [];
  const mixLabels = [];
  if (accompaniment) {
    // The source mix contains the original dialogue. Use the separated
    // accompaniment as the continuous bed so dialogue outside transcript
    // ranges cannot leak through from the original track.
    const windows = [];
    for (const segment of translated) {
      const start = Math.max(0, segment.start - 0.18);
      const end = Math.min(job.duration, Math.max(segment.end, segment.start + 0.2) + 0.28);
      const previous = windows[windows.length - 1];
      if (previous && start <= previous.end + 0.04) previous.end = Math.max(previous.end, end);
      else windows.push({ start, end });
    }
    const requestedBedGain = Number(options.backgroundDuringSpeech);
    const speechBedGain = Number.isFinite(requestedBedGain) ? Math.max(0.35, Math.min(1, requestedBedGain)) : 0.65;
    const gainExpression = windows.reduceRight((expression, window) =>
      `if(between(t,${window.start.toFixed(3)},${window.end.toFixed(3)}),${speechBedGain.toFixed(2)},${expression})`, '0.92');
    filters.push(`[1:a]volume='${gainExpression}':eval=frame[background]`);
    mixLabels.push('[background]');
  }
  const voiceInputStart = accompaniment ? 2 : 1;
  translated.forEach((s, i) => filters.push(`[${voiceInputStart+i}:a]atempo=${voiceTimeline[i].atempo.toFixed(3)},adelay=${Math.round(s.start*1000)}|${Math.round(s.start*1000)},volume=1.15[v${i}]`));
  const voiceLabels = translated.map((_,i) => `[v${i}]`).join('');
  filters.push(`${voiceLabels}amix=inputs=${translated.length}:normalize=0,dynaudnorm=f=150:g=11[voices]`);
  mixLabels.push('[voices]');
  const videoSpeed = Math.max(0.75, Math.min(2.0, Number(options.videoSpeed) || 1.0));
  const hasVideoSpeed = Math.abs(videoSpeed - 1.0) > 0.01;
  filters.push(`${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=longest:normalize=0,alimiter=limit=0.95${hasVideoSpeed ? `,atempo=${videoSpeed.toFixed(3)}` : ''}[mix]`);
  const subEscaped = escapeFilterPath(transcriptPath);
  filters.push(`[0:v]subtitles='${subEscaped}':force_style='${subtitleStyle.forceStyle}'${hasVideoSpeed ? `,setpts=${(1 / videoSpeed).toFixed(4)}*PTS` : ''}[vout]`);
  args.push('-filter_complex', filters.join(';'), '-map','[vout]','-map','[mix]','-c:v','libx264','-preset','veryfast','-crf','23','-c:a','aac','-b:a','192k','-shortest',out);
  const ffmpeg = getFfmpeg();
  await run(ffmpeg, args);
  emitProgress('done', 'Hoàn tất video lồng tiếng.', 100);
  return { output: out, playbackUrl: pathToFileURL(out).href, subtitles: transcriptPath, folder: job.jobDir, segments: translated.length, sourceLanguage: 'auto-detected' };
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
