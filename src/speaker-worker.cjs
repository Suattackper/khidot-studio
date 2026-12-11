const sherpa = require('sherpa-onnx-node');

const port = process.parentPort;
if (!port) throw new Error('Speaker worker must run as an Electron utility process.');

port.on('message', event => {
  const { wav, models, expectedSpeakers = 0 } = event.data || {};
  try {
    const audio = sherpa.readWave(wav);
    if (audio.sampleRate !== 16000) {
      throw new Error(`Audio nhận diện người nói cần 16 kHz, hiện là ${audio.sampleRate} Hz.`);
    }
    const diarizer = new sherpa.OfflineSpeakerDiarization({
      segmentation: { pyannote: { model: models.segmentation } },
      embedding: { model: models.embedding },
      clustering: { numClusters: Math.max(0, Math.min(12, Number(expectedSpeakers) || 0)), threshold: 0.4 },
      minDurationOn: 0.12,
      minDurationOff: 0.15
    });
    const turns = diarizer.process(audio.samples).map(turn => ({
      start: Number(turn.start),
      end: Number(turn.end),
      speaker: Number(turn.speaker)
    }));
    port.postMessage({ type: 'result', turns });
  } catch (error) {
    port.postMessage({ type: 'error', message: error?.message || String(error) });
  }
});
