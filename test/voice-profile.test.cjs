const test = require('node:test');
const assert = require('node:assert/strict');
const { estimatePitchProfile, classifyVoiceGender } = require('../src/voice-profile.cjs');

function voicedTone(fundamental, sampleRate = 16000, seconds = 0.8) {
  const count = Math.floor(sampleRate * seconds);
  return Float32Array.from({ length: count }, (_, index) => {
    const time = index / sampleRate;
    return 0.18 * Math.sin(2 * Math.PI * fundamental * time)
      + 0.05 * Math.sin(2 * Math.PI * fundamental * 2 * time)
      + 0.02 * Math.sin(2 * Math.PI * fundamental * 3 * time);
  });
}

test('estimates a low voice and classifies it as a male-presenting voice', () => {
  const profile = estimatePitchProfile(voicedTone(120), 16000);
  assert.ok(profile.medianF0 > 90 && profile.medianF0 < 160, `measured ${profile.medianF0} Hz`);
  assert.equal(classifyVoiceGender(profile), 'male');
});

test('estimates a higher voice and classifies it as a female-presenting voice', () => {
  const profile = estimatePitchProfile(voicedTone(220), 16000);
  assert.ok(profile.medianF0 > 185, `measured ${profile.medianF0} Hz`);
  assert.equal(classifyVoiceGender(profile), 'female');
});

test('does not classify silence', () => {
  const profile = estimatePitchProfile(new Float32Array(16000), 16000);
  assert.equal(profile.medianF0, null);
  assert.equal(classifyVoiceGender(profile), 'unknown');
});
