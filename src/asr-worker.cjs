const fs = require('node:fs/promises');
const path = require('node:path');
const port = process.parentPort;
if (!port) throw new Error('ASR worker must run as an Electron utility process.');

const asrByModel = new Map();
let lastProgressAt = 0;
let lastProgressPercent = '';

async function loadAsr(userData, send, modelId, allowDownload) {
  if (asrByModel.has(modelId)) return asrByModel.get(modelId);
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = path.join(userData, 'models');
  env.allowLocalModels = true;
  env.allowRemoteModels = Boolean(allowDownload);
  send({ type: 'progress', modelManager: Boolean(allowDownload), message: `${allowDownload ? 'Đang tải và kiểm tra' : 'Đang nạp'} ${modelId} cục bộ.` });
  const asr = await pipeline('automatic-speech-recognition', modelId, {
    device: 'cpu',
    progress_callback: progress => {
      if (progress?.status === 'progress' || progress?.status === 'download') {
        const loaded = Number(progress.loaded) || 0, total = Number(progress.total) || 0;
        const percent = total ? `${Math.round(loaded / total * 100)}%` : 'đang tải';
        const now = Date.now();
        if (percent !== lastProgressPercent || now - lastProgressAt > 250) {
          lastProgressAt = now;
          lastProgressPercent = percent;
          send({ type: 'progress', modelManager: Boolean(allowDownload), percent: total ? Math.round(loaded / total * 100) : null,
            message: `${allowDownload ? 'Đang tải' : 'Đang nạp'} ${path.basename(progress.file || modelId)} (${percent}).` });
        }
      }
    }
  });
  env.allowRemoteModels = false;
  asrByModel.set(modelId, asr);
  return asr;
}

port.on('message', async event => {
  const { id, wav, userData, modelId = 'Xenova/whisper-small', task = 'transcribe' } = event.data || {};
  const send = message => port.postMessage({ id, ...message });
  try {
    const allowDownload = task === 'download';
    const model = await loadAsr(userData, send, modelId, allowDownload);
    if (allowDownload) {
      send({ type: 'ready', modelId });
      return;
    }
    const { env } = await import('@huggingface/transformers');
    env.allowRemoteModels = false;
    const buf = await fs.readFile(wav);
    const headerSize = 44;
    const samples = new Float32Array((buf.length - headerSize) / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(headerSize + i * 2) / 32768;
    const result = await model(samples, { chunk_length_s: 30, stride_length_s: 5, return_timestamps: 'word' });
    let chunks = result.chunks || [];
    if (!chunks.length && result.text) chunks = [{ text: result.text, timestamp: [0, 4] }];
    send({ type: 'result', chunks: chunks.map((c, i) => ({
      id: i,
      start: Number(c.timestamp?.[0]) || 0,
      end: Number(c.timestamp?.[1]) || (Number(c.timestamp?.[0]) || 0) + 3,
      source: String(c.text || '').trim(),
      translated: ''
    })).filter(c => c.source) });
  } catch (error) {
    send({ type: 'error', message: error?.message || String(error) });
  }
});
