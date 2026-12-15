const test = require('node:test');
const assert = require('node:assert/strict');
const { mapPiperVoices } = require('../src/voice-mapping.cjs');

const voices = [
  { speakerId: 0, gender: 'female', medianF0: 220 },
  { speakerId: 1, gender: 'female', medianF0: 180 },
  { speakerId: 2, gender: 'male', medianF0: 115 },
  { speakerId: 3, gender: 'male', medianF0: 155 }
];

test('automatically chooses same-gender voice nearest in pitch for each speaker', () => {
  const result = mapPiperVoices(
    [{ speakerId: 0 }, { speakerId: 0 }, { speakerId: 1 }],
    { '0': { gender: 'female', medianF0: 211 }, '1': { gender: 'male', medianF0: 149 } },
    voices,
    { mode: 'match' }
  );
  assert.equal(result['0'].speakerId, 0);
  assert.equal(result['1'].speakerId, 3);
});

test('manual voice override is stable for that speaker and precedes global mode', () => {
  const result = mapPiperVoices(
    [{ speakerId: 0 }, { speakerId: 0 }, { speakerId: 1 }],
    { '0': { gender: 'female', medianF0: 211 }, '1': { gender: 'male', medianF0: 149 } },
    voices,
    { mode: 'fixed', speakerId: 1, speakerById: { '0': 3 } }
  );
  assert.equal(result['0'].speakerId, 3);
  assert.equal(result['0'].mode, 'manual');
  assert.equal(result['1'].speakerId, 1);
  assert.equal(result['1'].mode, 'fixed');
});

test('invalid manual voice id falls back to automatic matching', () => {
  const result = mapPiperVoices(
    [{ speakerId: 4 }],
    { '4': { gender: 'male', medianF0: 121 } },
    voices,
    { mode: 'match', speakerById: { '4': 99 } }
  );
  assert.equal(result['4'].speakerId, 2);
});
