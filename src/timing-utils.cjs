function fitVoiceToWindow(rawDuration, availableDuration, baseSpeed = 0.85, maxSpeed = 1.12) {
  const raw = Math.max(0, Number(rawDuration) || 0);
  const available = Math.max(0.25, Number(availableDuration) || 0.25);
  const minimum = Math.max(0.7, Math.min(1.05, Number(baseSpeed) || 0.85));
  const maximum = Math.max(minimum, Math.min(1.12, Number(maxSpeed) || 1.12));
  const required = raw > 0 ? raw / available : minimum;
  const atempo = Math.max(minimum, Math.min(maximum, required));
  const outputDuration = raw / atempo;
  return { atempo, rawDuration: raw, available, outputDuration, overrun: outputDuration > available + 0.08 };
}

module.exports = { fitVoiceToWindow };
