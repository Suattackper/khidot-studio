function limitSpeakerClusters(turns, profiles, expectedSpeakers) {
  const speakers = [...new Set(turns.map(turn => Number(turn.speaker)))].filter(Number.isFinite);
  const expected = Math.max(0, Math.min(12, Number(expectedSpeakers) || 0));
  const mapping = Object.fromEntries(speakers.map(speaker => [String(speaker), speaker]));
  if (!expected || speakers.length <= expected) return { mapping, expected, detected: speakers.length };

  const duration = new Map(speakers.map(speaker => [speaker, 0]));
  for (const turn of turns) duration.set(Number(turn.speaker), (duration.get(Number(turn.speaker)) || 0) + Math.max(0, Number(turn.end) - Number(turn.start)));
  const ranked = [...speakers].sort((a, b) =>
    (duration.get(b) || 0) - (duration.get(a) || 0)
    || (Number(profiles?.[String(b)]?.voicedFrames) || 0) - (Number(profiles?.[String(a)]?.voicedFrames) || 0)
    || a - b);
  const kept = ranked.slice(0, expected);
  const extras = ranked.slice(expected).sort((a, b) => (duration.get(a) || 0) - (duration.get(b) || 0));
  for (const extra of extras) {
    const source = profiles?.[String(extra)] || {};
    const destination = [...kept].sort((a, b) => {
      const left = profiles?.[String(a)] || {}, right = profiles?.[String(b)] || {};
      const sourceF0 = Number(source.medianF0);
      const leftCost = (source.gender && left.gender && source.gender !== left.gender ? 500 : 0)
        + (Number.isFinite(sourceF0) && Number.isFinite(Number(left.medianF0)) ? Math.abs(sourceF0 - Number(left.medianF0)) : 100);
      const rightCost = (source.gender && right.gender && source.gender !== right.gender ? 500 : 0)
        + (Number.isFinite(sourceF0) && Number.isFinite(Number(right.medianF0)) ? Math.abs(sourceF0 - Number(right.medianF0)) : 100);
      return leftCost - rightCost || (duration.get(a) || 0) - (duration.get(b) || 0);
    })[0];
    mapping[String(extra)] = destination;
  }
  return { mapping, expected, detected: speakers.length };
}

module.exports = { limitSpeakerClusters };
