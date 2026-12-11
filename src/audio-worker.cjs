const sherpa = require('sherpa-onnx-node');

const port = process.parentPort;
if (!port) throw new Error('Audio separation worker must run as an Electron utility process.');

port.on('message', event => {
  const { chunks = [], model } = event.data || {};
  try {
    const separator = new sherpa.OfflineSourceSeparation({
      model: { uvr: { model }, numThreads: 2, provider: 'cpu' }
    });
    const outputs = [];
    for (let index = 0; index < chunks.length; index++) {
      const input = chunks[index];
      const output = input.replace(/source-(\d+)\.wav$/i, 'accompaniment-$1.wav');
      const audio = sherpa.readWaveMultiChannel(input, false);
      const separated = separator.process({
        samples: audio.samples,
        sampleRate: audio.sampleRate,
        enableExternalBuffer: false
      });
      if (!separated.stems?.[1]?.length) throw new Error('Model không trả về stem nhạc nền.');
      sherpa.writeWaveMultiChannel(output, {
        samples: separated.stems[1],
        sampleRate: separated.sampleRate
      });
      outputs.push(output);
      port.postMessage({ type: 'progress', index: index + 1, total: chunks.length });
    }
    port.postMessage({ type: 'result', outputs });
  } catch (error) {
    port.postMessage({ type: 'error', message: error?.message || String(error) });
  }
});
