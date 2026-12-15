const sherpa = require('sherpa-onnx-node');
const { estimatePitchProfile, classifyVoiceGender } = require('./voice-profile.cjs');

const port = process.parentPort;
if (!port) throw new Error('Speaker worker must run as an Electron utility process.');

port.on('message', event => {
  const { wav, pitchWav, models, expectedSpeakers = 0 } = event.data || {};
  try {
    // Electron utility processes disable external buffers, so always request
    // a JS-owned copy when reading audio for diarization.
    const audio = sherpa.readWave(wav, false);
    if (audio.sampleRate !== 16000) {
      throw new Error(`Audio nhận diện người nói cần 16 kHz, hiện là ${audio.sampleRate} Hz.`);
    }
    const diarizer = new sherpa.OfflineSpeakerDiarization({
      segmentation: { pyannote: { model: models.segmentation } },
      embedding: { model: models.embedding },
      clustering: { numClusters: Math.max(0, Math.min(12, Number(expectedSpeakers) || 0)), threshold: 0.3 },
      minDurationOn: 0.12,
      minDurationOff: 0.15
    });
    let turns = diarizer.process(audio.samples);
    const candidateSummary = [];
    // Sherpa's automatic clustering can merge distinct voices at a single
    // threshold. Probe a small threshold range and prefer the finest stable
    // clustering that does not create one-turn noise speakers.
    if (!Number(expectedSpeakers)) {
      const candidates = [turns];
      for (const threshold of [0.24, 0.30, 0.36, 0.42]) {
        diarizer.setConfig({ clustering: { numClusters: 0, threshold } });
        const candidate = diarizer.process(audio.samples);
        candidates.push(candidate);
        candidateSummary.push({ threshold, turns: candidate.length, speakers: [...new Set(candidate.map(turn => Number(turn.speaker)))].filter(Number.isFinite).length });
      }
      const score = candidate => {
        const counts = new Map();
        for (const turn of candidate) counts.set(turn.speaker, (counts.get(turn.speaker) || 0) + 1);
        const labels = [...counts.values()];
        const stable = labels.filter(count => count >= 2).length;
        const singleton = labels.filter(count => count === 1).length;
        return stable * 100 + labels.length - singleton * 3;
      };
      turns = candidates.reduce((best, candidate) => score(candidate) > score(best) ? candidate : best, candidates[0]);
    }
    turns = turns.map(turn => ({
      start: Number(turn.start),
      end: Number(turn.end),
      speaker: Number(turn.speaker)
    }));
    let speakerProfiles = {};
    let pitchError = '';
    try {
      const pitchAudio = pitchWav && pitchWav !== wav ? sherpa.readWave(pitchWav, false) : audio;
      const pitchValues = new Map();
      for (const turn of turns) {
        const start = Math.max(0, Math.floor(turn.start * pitchAudio.sampleRate));
        const end = Math.min(pitchAudio.samples.length, Math.ceil(turn.end * pitchAudio.sampleRate));
        if (end - start < pitchAudio.sampleRate * 0.22) continue;
        const profile = estimatePitchProfile(pitchAudio.samples.subarray(start, end), pitchAudio.sampleRate);
        if (!profile.pitches?.length) continue;
        if (!pitchValues.has(turn.speaker)) pitchValues.set(turn.speaker, []);
        pitchValues.get(turn.speaker).push(...profile.pitches);
      }
      speakerProfiles = Object.fromEntries([...pitchValues.entries()].map(([speaker, pitches]) => {
        const sorted = [...pitches].sort((a, b) => a - b);
        const middle = Math.floor(sorted.length / 2);
        const medianF0 = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
        const profile = { medianF0: Math.round(medianF0 * 10) / 10, voicedFrames: sorted.length };
        return [String(speaker), { ...profile, gender: classifyVoiceGender(profile) }];
      }));
    } catch (error) {
      pitchError = error?.message || String(error);
      console.warn('Could not estimate speaker pitch:', pitchError);
    }
    port.postMessage({ type: 'result', turns, speakerProfiles, diagnostics: {
      expectedSpeakers: Number(expectedSpeakers) || 0,
      selectedTurns: turns.length,
      selectedSpeakers: [...new Set(turns.map(turn => turn.speaker))].length,
      candidateSummary,
      pitchProfileCount: Object.keys(speakerProfiles).length,
      pitchError
    } });
  } catch (error) {
    port.postMessage({ type: 'error', message: error?.message || String(error) });
  }
});
