const { app, BrowserWindow, ipcMain, dialog, safeStorage, shell, utilityProcess } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

let win;
let asr;
let active = false;
let currentJob;
const previewFrames = new Map();
const userData = app.getPath('userData');
const keyFile = path.join(userData, 'api-key.bin');
const settingsFile = path.join(userData, 'settings.json');
const DEFAULT_OUTPUT_DIR = 'E:\\SatoSolution\\khidot-studio\\Videos\\KhiDot Dub Studio';

async function readAppSettings() {
  try { return JSON.parse(await fs.readFile(settingsFile, 'utf8')); }
  catch { return {}; }
}

function createWindow() {
  win = new BrowserWindow({ width: 1180, height: 820, minWidth: 920, minHeight: 680,
    backgroundColor: '#101318', title: 'KhiDot Dub Studio',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
}

function emitProgress(stage, message, percent) {
  if (win && !win.isDestroyed()) win.webContents.send('job:progress', { stage, message, percent });
}
function emitSegments(phase, segments) {
  if (win && !win.isDestroyed()) win.webContents.send('job:segments', { phase, segments });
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
    const { stdin, ...spawnOptions } = options;
    const child = spawn(cmd, args, { windowsHide: true, ...spawnOptions });
    let stdout = '', stderr = '';
    child.stdout?.on('data', d => stdout += d.toString());
    child.stderr?.on('data', d => stderr += d.toString());
    if (stdin !== undefined) child.stdin.end(stdin);
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(stderr.slice(-1800) || `${cmd} exited with ${code}`)));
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

function getSubtitleStyle(options, videoHeight) {
  const subtitleSize = Math.max(18, Math.min(44, Number(options.subtitleSize) || 26));
  const subtitleColor = /^#[0-9a-f]{6}$/i.test(options.subtitleColor || '') ? options.subtitleColor : '#ffffff';
  const verticalInput = Number(options.subtitleVertical);
  const subtitleVertical = Number.isFinite(verticalInput) ? Math.max(0, Math.min(90, verticalInput)) : 4;
  const colorHex = subtitleColor.slice(1);
  const assColor = `&H00${colorHex.slice(4,6)}${colorHex.slice(2,4)}${colorHex.slice(0,2)}&`;
  const margin = Math.round(videoHeight * subtitleVertical / 100);
  return { subtitleSize, subtitleColor, subtitleVertical, forceStyle: `FontName=Arial,FontSize=${subtitleSize},PrimaryColour=${assColor},Outline=2,Shadow=1,MarginV=${margin},Alignment=2` };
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
    await run(getFfmpeg(), ['-y','-ss','0.5','-i',source,'-frames:v','1','-q:v','3',frame]);
    previewFrames.set(cacheKey, frame);
    if (previewFrames.size > 3) {
      const [oldKey, oldFrame] = previewFrames.entries().next().value;
      previewFrames.delete(oldKey);
      await fs.rm(oldFrame, { force: true }).catch(() => {});
    }
  }

  const sequence = ++renderSubtitlePreview.sequence;
  const srt = path.join(userData, `subtitle-preview-${sequence}.srt`);
  const output = path.join(userData, `subtitle-preview-${sequence}.jpg`);
  const sample = String(options.sample || 'Phụ đề mẫu sẽ hiển thị như thế này').replace(/-->/g, '—>').slice(0, 500);
  const style = getSubtitleStyle(options, dimensions.height);
  await fs.writeFile(srt, `1\n00:00:00,000 --> 00:01:00,000\n${sample}\n`, 'utf8');
  try {
    const subtitlePath = escapeFilterPath(srt);
    const filter = `subtitles='${subtitlePath}':force_style='${style.forceStyle}',scale=1280:-2`;
    await run(getFfmpeg(), ['-y','-i',frame,'-vf',filter,'-frames:v','1','-q:v','3',output]);
    const image = `data:image/jpeg;base64,${(await fs.readFile(output)).toString('base64')}`;
    return { image, ...dimensions, message: 'Preview render cùng kiểu phụ đề của video xuất.' };
  } finally {
    await Promise.all([fs.rm(srt, { force: true }), fs.rm(output, { force: true })]);
  }
}
renderSubtitlePreview.sequence = 0;

ipcMain.handle('settings:get', async () => ({ configured: Boolean(decodeApiKey()), outputDir: (await readAppSettings()).outputDir || DEFAULT_OUTPUT_DIR, baseUrl: 'https://api.shopdonk.com/v1', model: 'gpt-6-luna' }));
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
ipcMain.handle('video:preview', async (_e, options) => renderSubtitlePreview(options));
ipcMain.handle('folder:choose-output', async () => {
  const current = await readAppSettings();
  const result = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: current.outputDir || DEFAULT_OUTPUT_DIR, title: 'Chọn thư mục lưu video' });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle('folder:open', (_e, folder) => shell.openPath(folder));
ipcMain.handle('job:transcribe', async (_e, options) => {
  if (active) throw new Error('Đang có một tác vụ chạy.');
  active = true;
  try { return await prepareTranscript(options); } finally { active = false; }
});
ipcMain.handle('job:run', async (_e, options) => {
  if (active) throw new Error('Đang có một tác vụ chạy.');
  active = true;
  try {
    const prepared = await prepareTranscript(options);
    const target = String(options.target || 'Vietnamese');
    emitSegments('source', prepared.segments);
    const translated = await translateSegments(prepared.segments, target);
    emitSegments('translated', translated);
    currentJob.target = target;
    currentJob.exportOptions = options;
    return await exportVideo(currentJob, translated, options.locale, options);
  } finally { active = false; }
});
ipcMain.handle('job:translate', async (_e, payload) => {
  if (!currentJob) throw new Error('Chưa có transcript đang mở.');
  const segments = (payload.segments || []).map((s,i) => ({ id:i, start:Number(s.start)||0, end:Number(s.end)||0, speakerId:Math.max(0, Number(s.speakerId)||0), source:String(s.source||'').trim(), translated:'' })).filter(s=>s.source);
  currentJob.segments = await translateSegments(segments, payload.target || 'Vietnamese');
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

async function loadAsr() {
  if (asr) return asr;
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = path.join(userData, 'models');
  env.allowLocalModels = true;
  const modelDir = path.join(env.cacheDir, 'Xenova', 'whisper-small');
  const localWeights = await findOnnxWeight(modelDir).catch(() => null);
  emitProgress('asr', localWeights ? 'Đang nạp Whisper small đã tải trên máy.' : 'Đang tải các file Whisper small còn thiếu (chỉ lần đầu).', 15);
  asr = await pipeline('automatic-speech-recognition', 'Xenova/whisper-small', {
    device: 'cpu',
    progress_callback: progress => {
      if (progress?.status === 'progress') {
        const loaded = Number(progress.loaded) || 0, total = Number(progress.total) || 0;
        const percent = total ? `${Math.round(loaded / total * 100)}%` : 'đang tải';
        emitProgress('asr', `Đang tải ${path.basename(progress.file || 'file model Whisper')} (${percent}).`, 15);
      }
    }
  });
  return asr;
}

async function transcribe(wav) {
  const model = await loadAsr();
  const { readFile } = require('node:fs/promises');
  const buf = await readFile(wav);
  const headerSize = 44;
  const samples = new Float32Array((buf.length - headerSize) / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(headerSize + i * 2) / 32768;
  const result = await model(samples, { chunk_length_s: 30, stride_length_s: 5, return_timestamps: 'word' });
  let chunks = result.chunks || [];
  if (!chunks.length && result.text) chunks = [{ text: result.text, timestamp: [0, 4] }];
  return chunks.map((c, i) => ({ id: i, start: Number(c.timestamp?.[0]) || 0, end: Number(c.timestamp?.[1]) || (Number(c.timestamp?.[0]) || 0) + 3, source: String(c.text || '').trim(), translated: '' })).filter(c => c.source);
}

async function ensureDiarizationModels() {
  const modelDir = path.join(userData, 'models', 'speaker-diarization');
  await fs.mkdir(modelDir, { recursive: true });
  let segmentation = await findFile(modelDir, 'model.onnx').catch(() => null);
  const embedding = path.join(modelDir, '3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx');
  if (!segmentation) {
    emitProgress('asr', 'Lần đầu: tải mô hình nhận diện người nói cục bộ.', 38);
    const archive = path.join(modelDir, 'segmentation.tar.bz2');
    await downloadFile('https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2', archive);
    await run('tar.exe', ['-xjf', archive, '-C', modelDir]);
    await fs.rm(archive, { force: true });
    segmentation = await findFile(modelDir, 'model.onnx');
  }
  if (!(await fs.stat(embedding).catch(() => null))) {
    emitProgress('asr', 'Lần đầu: tải mô hình nhận dạng đặc trưng giọng nói.', 39);
    await downloadFile('https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx', embedding);
  }
  if (!segmentation) throw new Error('Không tìm thấy model phân đoạn người nói sau khi giải nén.');
  return { segmentation, embedding };
}

function overlapSeconds(a, b) {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

function groupSpeakerWords(marked) {
  const grouped = [];
  for (const word of marked) {
    const previous = grouped[grouped.length - 1];
    const gap = previous ? word.start - previous.end : Infinity;
    const sentenceEnd = /[.!?。！？]$/.test(previous?.source || '');
    if (previous && previous.speakerId === word.speakerId && gap <= 0.7 && !sentenceEnd && word.end - previous.start <= 7) {
      previous.end = word.end;
      const nextText = String(word.source || '').trimStart();
      previous.source = `${previous.source.trimEnd()}${/^[,.;:!?，。！？]/.test(nextText) ? '' : ' '}${nextText}`;
    } else {
      grouped.push({ ...word });
    }
  }
  return grouped.map((segment, id) => ({ ...segment, id, source: segment.source.trim(), translated: '' }));
}

async function assignSpeakers(wav, words, expectedSpeakers = 0) {
  const models = await ensureDiarizationModels();
  emitProgress('asr', 'Đang phân biệt người nói cục bộ.', 41);
  const turns = await runDiarizationWorker(wav, models, expectedSpeakers);
  if (!turns.length) throw new Error('Mô hình không tìm thấy lượt lời thoại nào.');
  const turnSpeakers = new Set(turns.map(turn => Number(turn.speaker)).filter(Number.isFinite));
  emitProgress('asr', `Nhận diện được ${turnSpeakers.size} người nói qua ${turns.length} lượt thoại.`, 42);
  const ids = new Map();
  const speakerFor = segment => {
    let selected = null, bestOverlap = 0;
    for (const turn of turns) {
      const amount = overlapSeconds(segment, turn);
      if (amount > bestOverlap) { bestOverlap = amount; selected = turn.speaker; }
    }
    if (selected === null || selected < 0) selected = 0;
    if (!ids.has(selected)) ids.set(selected, ids.size);
    return ids.get(selected);
  };
  return groupSpeakerWords(words.map(word => ({ ...word, speakerId: speakerFor(word) })));
}

function runDiarizationWorker(wav, models, expectedSpeakers = 0) {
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
      if (message?.type === 'result') finish(null, message.turns || []);
      else if (message?.type === 'error') finish(new Error(message.message || 'Tiến trình nhận diện người nói gặp lỗi.'));
    });
    worker.on('exit', code => {
      if (!settled) finish(new Error(`Tiến trình nhận diện người nói đã dừng bất thường (mã ${code}).`));
    });
    worker.on('error', (type, location) => finish(new Error(`Không khởi động được tiến trình nhận diện người nói: ${type} ${location || ''}`)));
    worker.stderr?.on('data', data => console.warn('[speaker-worker]', data.toString().trim()));
    worker.postMessage({ wav, models, expectedSpeakers });
  });
}

async function ensureSourceSeparationModel() {
  const modelDir = path.join(userData, 'models', 'source-separation');
  const model = path.join(modelDir, 'UVR_MDXNET_9482.onnx');
  const existing = await fs.stat(model).catch(() => null);
  if (!existing || existing.size < 5 * 1024 * 1024) {
    emitProgress('mux', 'Lần đầu: tải model tách giọng khỏi nhạc (chạy cục bộ).', 70);
    const partial = `${model}.download`;
    await fs.rm(partial, { force: true });
    await downloadFile('https://github.com/k2-fsa/sherpa-onnx/releases/download/source-separation-models/UVR_MDXNET_9482.onnx', partial);
    await fs.rename(partial, model);
  }
  return model;
}

function runSourceSeparationWorker(chunks, model) {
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
        const percent = Math.round(72 + 7 * (message.index / Math.max(1, message.total)));
        emitProgress('mux', `Đang giữ nhạc/hiệu ứng và tách giọng gốc (${message.index}/${message.total}).`, percent);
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

async function createAccompaniment(job) {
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
    const outputs = await runSourceSeparationWorker(chunks, model);
    if (outputs.length !== chunks.length) throw new Error('Model trả thiếu các đoạn nhạc nền.');
    const list = path.join(workDir, 'accompaniment.ffconcat');
    const contents = outputs.map(filename => `file '${concatFilePath(filename)}'`).join('\n');
    await fs.writeFile(list, `ffconcat version 1.0\n${contents}\n`, 'utf8');
    const accompaniment = path.join(job.jobDir, 'background-accompaniment.wav');
    await run(ffmpeg, ['-y','-f','concat','-safe','0','-i',list,'-c:a','pcm_s16le',accompaniment]);
    return accompaniment;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function translateSegments(segments, targetLanguage) {
  const key = decodeApiKey();
  if (!key) throw new Error('Nhập ShopDonk API key trong mục Cài đặt để dịch transcript. Video và audio không được gửi lên API.');
  emitProgress('translate', `Dịch ${segments.length} đoạn sang ${targetLanguage} qua API.`, 48);
  const text = segments.map(s => `${s.id}\t${s.source}`).join('\n');
  const response = await fetch('https://api.shopdonk.com/v1/chat/completions', {
    method: 'POST', headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-6-luna', temperature: 0.2,
      messages: [
        { role: 'system', content: `Translate each numbered subtitle line into ${targetLanguage}. Preserve every line number, tone, names, and line order. Return only lines in the exact format ID<TAB>translation. Do not merge lines or add commentary.` },
        { role: 'user', content: text }
      ] })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`Lỗi dịch API (${response.status}): ${data.error?.message || 'kiểm tra model/quyền API key'}`);
  const out = data.choices?.[0]?.message?.content || '';
  const map = new Map(out.split(/\r?\n/).map(line => { const m = line.match(/^\s*(\d+)\s*\t\s*(.*?)\s*$/); return m ? [Number(m[1]), m[2]] : null; }).filter(Boolean));
  const translated = segments.map(s => ({ ...s, translated: map.get(s.id) || '' }));
  if (translated.some(s => !s.translated)) throw new Error('API trả thiếu dòng dịch. Chạy lại bước dịch hoặc chỉnh nội dung thủ công.');
  return translated;
}

function srtTime(value) {
  const ms = Math.max(0, Math.round(value * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, f = ms % 1000;
  return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')},${String(f).padStart(3,'0')}`;
}

function quotePs(s) { return `'${String(s).replace(/'/g, "''")}'`; }
async function downloadFile(url, destination) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`Không tải được thành phần TTS (${response.status}).`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination));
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

async function ensurePiperVietnamese() {
  const home = path.join(userData, 'piper-runtime');
  let binary = await findFile(home, 'piper.exe').catch(() => null);
  if (!binary) {
    emitProgress('tts', 'Lần đầu: tải bộ tổng hợp giọng offline (~25 MB).', 64);
    const archive = path.join(userData, 'piper-windows.zip');
    await downloadFile('https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip', archive);
    await fs.mkdir(home, { recursive: true });
    await run('tar.exe', ['-xf', archive, '-C', home]);
    await fs.rm(archive, { force: true });
    binary = await findFile(home, 'piper.exe');
  }
  if (!binary) throw new Error('Không tìm thấy piper.exe sau khi giải nén bộ TTS.');
  const voiceDir = path.join(userData, 'voices', 'vi-VN');
  const model = path.join(voiceDir, 'vi_VN-vivos-x_low.onnx');
  const config = `${model}.json`;
  if (!(await fs.stat(model).catch(() => null))) {
    emitProgress('tts', 'Lần đầu: tải voice tiếng Việt đa người nói offline.', 66);
    const root = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/vi/vi_VN/vivos/x_low';
    await downloadFile(`${root}/vi_VN-vivos-x_low.onnx`, model);
    await downloadFile(`${root}/vi_VN-vivos-x_low.onnx.json`, config);
  }
  return { binary, model, config };
}

async function synthesizeWindowsVoice(segments, directory, languageTag) {
  if (/^vi[-_]vn$/i.test(languageTag)) {
    const piper = await ensurePiperVietnamese();
    emitProgress('tts', 'Đang tạo giọng tiếng Việt riêng cho từng người nói.', 70);
    for (const segment of segments) {
      const speaker = Math.max(0, Math.min(64, Number(segment.speakerId) || 0));
      await run(piper.binary, ['--model', piper.model, '--config', piper.config, '--speaker', String(speaker), '--output_file', path.join(directory, `voice-${segment.id}.wav`)], { cwd: path.dirname(piper.binary), stdin: `${segment.translated}\n` });
    }
    return;
  }
  const payload = path.join(directory, 'tts-input.json');
  const script = path.join(directory, 'synthesize.ps1');
  await fs.writeFile(payload, JSON.stringify(segments.map(s => ({ id: s.id, text: s.translated, speakerId: s.speakerId || 0 }))));
  const ps = `Add-Type -AssemblyName System.Speech\n$items = Get-Content -Raw ${quotePs(payload)} | ConvertFrom-Json\n$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer\n$voices = $synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo }\n$voice = $voices | Where-Object { $_.Culture.Name -like ${quotePs(languageTag + '*')} } | Select-Object -First 1\nif (-not $voice) { throw 'No installed offline voice for ${languageTag}. Install a Windows speech voice for the target language.' }\n$synth.SelectVoice($voice.Name)\nforeach ($item in $items) { $synth.SetOutputToWaveFile((Join-Path ${quotePs(directory)} ('voice-' + $item.id + '.wav'))); $synth.Speak($item.text) }\n$synth.Dispose()\n`;
  await fs.writeFile(script, ps, 'utf8');
  await run('powershell.exe', ['-NoProfile','-ExecutionPolicy','Bypass','-File',script]);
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
  emitProgress('asr', 'Nhận diện lời nói cục bộ bằng Whisper small.', 15);
  let segments = await transcribe(wav);
  if (!segments.length) throw new Error('Không tìm thấy lời nói trong video.');
  let speakerWarning = '';
  try {
    segments = await assignSpeakers(wav, segments, options.expectedSpeakers);
  } catch (error) {
    console.error('Speaker diarization failed:', error);
    segments = groupSpeakerWords(segments.map(segment => ({ ...segment, speakerId: 0 })));
    speakerWarning = ` · không phân biệt được người nói (${error.message}), dùng giọng dự phòng`;
  }
  const speakerCount = new Set(segments.map(segment => segment.speakerId)).size;
  emitProgress('asr', `Đã nhận diện ${segments.length} đoạn, ${speakerCount} người nói${speakerWarning}.`, 43);
  await fs.writeFile(path.join(jobDir, 'transcript-source.json'), JSON.stringify(segments, null, 2), 'utf8');
  currentJob = { source, wav, jobDir, duration, target, segments, expectedSpeakers: Number(options.expectedSpeakers) || 0 };
  return { segments, folder:jobDir, duration };
}

async function exportVideo(job, payload, requestedLocale, requestedOptions = {}) {
  const translated = (payload || job.segments || []).map((s,i)=>({ id:i, start:Number(s.start)||0, end:Number(s.end)||0, source:String(s.source||''), translated:String(s.translated||'').trim(), speakerId:Math.max(0, Number(s.speakerId)||0) })).filter(s=>s.translated);
  if (!translated.length) throw new Error('Không có bản dịch để xuất.');
  const target = job.target || 'Vietnamese';
  const transcriptPath = path.join(job.jobDir, 'captions.srt');
  await fs.writeFile(transcriptPath, translated.map((s,i) => `${i+1}\n${srtTime(s.start)} --> ${srtTime(Math.max(s.start + 0.6, s.end))}\n${s.translated}\n`).join('\n'), 'utf8');
  emitProgress('tts', `Tạo giọng ${target} offline${/^vi[-_]vn$/i.test(requestedLocale || job.locale || '') ? ' theo từng người nói' : ''}.`, 62);
  const locale = requestedLocale || job.locale || ({ Vietnamese:'vi-VN', English:'en-US', Japanese:'ja-JP', Korean:'ko-KR', French:'fr-FR', Spanish:'es-ES', Chinese:'zh-CN', German:'de-DE' }[target] || 'vi-VN');
  await synthesizeWindowsVoice(translated, job.jobDir, locale);
  emitProgress('mux', 'Tách lời gốc ra khỏi nhạc/hiệu ứng để ghép giọng dịch.', 70);
  const accompaniment = await createAccompaniment(job);
  const out = path.join(job.jobDir, 'dubbed.mp4');
  const args = ['-y','-i',job.source];
  if (accompaniment) args.push('-i', accompaniment);
  for (const s of translated) args.push('-i', path.join(job.jobDir, `voice-${s.id}.wav`));
  const options = { ...(job.exportOptions || {}), ...requestedOptions };
  const speed = Math.max(0.7, Math.min(1.2, Number(options.speechSpeed) || 0.85));
  const { height: videoHeight } = await getVideoDimensions(job.source);
  const subtitleStyle = getSubtitleStyle(options, videoHeight);
  const speechRanges = [];
  for (const segment of translated) {
    const start = Math.max(0, segment.start - 0.18), end = Math.max(start + 0.1, segment.end + 0.22);
    const last = speechRanges[speechRanges.length - 1];
    if (last && start <= last[1] + 0.08) last[1] = Math.max(last[1], end);
    else speechRanges.push([start, end]);
  }
  const speaking = speechRanges.length ? `gt(${speechRanges.map(([start,end]) => `between(t,${start.toFixed(3)},${end.toFixed(3)})`).join('+')},0)` : '0';
  const filters = [];
  const mixLabels = [];
  if (accompaniment) {
    filters.push(`[0:a]volume='if(${speaking},0,1)'[original]`);
    filters.push(`[1:a]volume='if(${speaking},0.58,0)'[background]`);
    mixLabels.push('[original]', '[background]');
  }
  const voiceInputStart = accompaniment ? 2 : 1;
  translated.forEach((s, i) => filters.push(`[${voiceInputStart+i}:a]atempo=${speed.toFixed(2)},adelay=${Math.round(s.start*1000)}|${Math.round(s.start*1000)},volume=1.15[v${i}]`));
  const voiceLabels = translated.map((_,i) => `[v${i}]`).join('');
  filters.push(`${voiceLabels}amix=inputs=${translated.length}:normalize=0[voices]`);
  mixLabels.push('[voices]');
  filters.push(`${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=longest:normalize=0,alimiter=limit=0.95[mix]`);
  const subEscaped = escapeFilterPath(transcriptPath);
  filters.push(`[0:v]subtitles='${subEscaped}':force_style='${subtitleStyle.forceStyle}'[vout]`);
  args.push('-filter_complex', filters.join(';'), '-map','[vout]','-map','[mix]','-c:v','libx264','-preset','veryfast','-crf','23','-c:a','aac','-b:a','192k','-shortest',out);
  const ffmpeg = getFfmpeg();
  await run(ffmpeg, args);
  emitProgress('done', 'Hoàn tất video lồng tiếng.', 100);
  return { output: out, playbackUrl: pathToFileURL(out).href, subtitles: transcriptPath, folder: job.jobDir, segments: translated.length, sourceLanguage: 'auto-detected' };
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
