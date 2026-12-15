const test = require('node:test');
const assert = require('node:assert/strict');
const { limitSpeakerClusters } = require('../src/diarization-utils.cjs');

test('keeps a known speaker count as a hard upper bound and merges short clusters by voice profile', () => {
  const turns = [
    { speaker: 10, start: 0, end: 5 },
    { speaker: 11, start: 5, end: 9 },
    { speaker: 12, start: 9, end: 12 },
    { speaker: 13, start: 12, end: 14 },
    { speaker: 14, start: 14, end: 15 },
    { speaker: 15, start: 15, end: 15.4 }
  ];
  const profiles = {
    '10': { medianF0: 120, gender: 'male', voicedFrames: 100 },
    '11': { medianF0: 225, gender: 'female', voicedFrames: 90 },
    '12': { medianF0: 135, gender: 'male', voicedFrames: 70 },
    '13': { medianF0: 210, gender: 'female', voicedFrames: 50 },
    '14': { medianF0: 128, gender: 'male', voicedFrames: 20 },
    '15': { medianF0: 219, gender: 'female', voicedFrames: 8 }
  };
  const limited = limitSpeakerClusters(turns, profiles, 3);
  assert.equal(limited.expected, 3);
  assert.equal(limited.detected, 6);
  assert.equal(new Set(Object.values(limited.mapping)).size, 3);
  assert.equal(limited.mapping['14'], 12);
  assert.equal(limited.mapping['15'], 11);
});

test('leaves automatic clustering unchanged when no speaker count is specified', () => {
  const turns = [{ speaker: 2, start: 0, end: 1 }, { speaker: 7, start: 1, end: 2 }];
  const limited = limitSpeakerClusters(turns, {}, 0);
  assert.equal(limited.detected, 2);
  assert.deepEqual(limited.mapping, { '2': 2, '7': 7 });
});
