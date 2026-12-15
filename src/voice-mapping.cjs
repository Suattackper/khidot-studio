const { classifyVoiceGender } = require('./voice-profile.cjs');

function mapPiperVoices(segments, speakerProfiles, targetVoices, voiceOptions = {}) {
  const speakers = [...new Set(segments.map(segment => Math.max(0, Number(segment.speakerId) || 0)))].sort((a, b) => a - b);
  const used = new Set();
  const result = {};
  for (const speakerId of speakers) {
    const source = speakerProfiles?.[String(speakerId)] || {};
    const sourceF0 = Number(source.medianF0);
    const gender = source.gender || classifyVoiceGender(source);
    const manualVoiceId = voiceOptions.speakerById?.[String(speakerId)];
    if (manualVoiceId !== undefined && manualVoiceId !== null && manualVoiceId !== '') {
      const selected = targetVoices.find(voice => Number(voice.speakerId) === Number(manualVoiceId));
      if (selected) {
        result[String(speakerId)] = {
          speakerId: selected.speakerId, gender, sourceF0: Number.isFinite(sourceF0) ? sourceF0 : null,
          voiceGender: selected.gender, voiceF0: selected.medianF0, mode: 'manual'
        };
        used.add(selected.speakerId);
        continue;
      }
    }
    if (voiceOptions.mode === 'fixed') {
      const selected = targetVoices.find(voice => Number(voice.speakerId) === Number(voiceOptions.speakerId)) || targetVoices[0];
      result[String(speakerId)] = {
        speakerId: selected.speakerId, gender, sourceF0: Number.isFinite(sourceF0) ? sourceF0 : null,
        voiceGender: selected.gender, voiceF0: selected.medianF0, mode: 'fixed'
      };
      continue;
    }
    let candidates = targetVoices.filter(voice => gender === 'unknown' || voice.gender === gender);
    if (!candidates.length) candidates = targetVoices;
    candidates = [...candidates].sort((a, b) => {
      const pitchA = Number.isFinite(sourceF0) ? Math.abs(a.medianF0 - sourceF0) : 0;
      const pitchB = Number.isFinite(sourceF0) ? Math.abs(b.medianF0 - sourceF0) : 0;
      return pitchA - pitchB || a.speakerId - b.speakerId;
    });
    const selected = candidates.find(voice => !used.has(voice.speakerId)) || candidates[0] || { speakerId: 0, medianF0: null, gender: 'unknown' };
    used.add(selected.speakerId);
    result[String(speakerId)] = {
      speakerId: selected.speakerId,
      gender,
      sourceF0: Number.isFinite(sourceF0) ? sourceF0 : null,
      voiceGender: selected.gender,
      voiceF0: selected.medianF0
    };
  }
  return result;
}

module.exports = { mapPiperVoices };
