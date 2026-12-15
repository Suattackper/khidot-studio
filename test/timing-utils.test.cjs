const test = require('node:test');
const assert = require('node:assert/strict');
const { fitVoiceToWindow } = require('../src/timing-utils.cjs');

test('fits a line to its original speech window without unnecessary acceleration', () => {
  const result = fitVoiceToWindow(1.8, 2.2, 0.85, 1.12);
  assert.ok(result.atempo >= 0.85 && result.atempo <= 1.12);
  assert.ok(result.outputDuration <= 2.2);
  assert.equal(result.overrun, false);
});

test('keeps acceleration bounded and flags a line that cannot fit naturally', () => {
  const result = fitVoiceToWindow(3.0, 1.5, 0.85, 1.12);
  assert.equal(result.atempo, 1.12);
  assert.equal(result.overrun, true);
});
