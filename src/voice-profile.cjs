function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function estimatePitchProfile(samples, sampleRate) {
  const values = [];
  if (!samples || sampleRate < 8000) return { medianF0: null, voicedFrames: 0, confidence: 0 };

  const frameSize = Math.round(sampleRate * 0.04);
  const hopSize = Math.round(sampleRate * 0.01);
  const minLag = Math.max(2, Math.floor(sampleRate / 360));
  const maxLag = Math.min(frameSize - 2, Math.ceil(sampleRate / 65));

  for (let offset = 0; offset + frameSize <= samples.length; offset += hopSize) {
    let mean = 0;
    for (let i = 0; i < frameSize; i++) mean += samples[offset + i];
    mean /= frameSize;

    let energy = 0;
    for (let i = 0; i < frameSize; i++) {
      const centered = samples[offset + i] - mean;
      energy += centered * centered;
    }
    const rms = Math.sqrt(energy / frameSize);
    if (rms < 0.008) continue;

    let bestLag = 0;
    let bestCorrelation = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let cross = 0, leftEnergy = 0, rightEnergy = 0;
      const limit = frameSize - lag;
      for (let i = 0; i < limit; i++) {
        const left = samples[offset + i] - mean;
        const right = samples[offset + i + lag] - mean;
        cross += left * right;
        leftEnergy += left * left;
        rightEnergy += right * right;
      }
      const correlation = cross / Math.sqrt(Math.max(1e-12, leftEnergy * rightEnergy));
      // Choosing the first strong local peak avoids many octave-down errors.
      const isLocalPeak = lag > minLag && correlation >= bestCorrelation;
      if (correlation > 0.58 && (isLocalPeak || !bestLag)) {
        bestLag = lag;
        bestCorrelation = correlation;
        if (correlation > 0.78) break;
      }
      if (!bestLag && correlation > bestCorrelation) bestCorrelation = correlation;
    }
    if (bestLag && bestCorrelation > 0.58) {
      const pitch = sampleRate / bestLag;
      if (pitch >= 65 && pitch <= 360) values.push(pitch);
    }
  }

  const medianF0 = median(values);
  const totalFrames = Math.max(1, Math.floor((samples.length - frameSize) / hopSize) + 1);
  return {
    medianF0: medianF0 ? Math.round(medianF0 * 10) / 10 : null,
    voicedFrames: values.length,
    confidence: Math.min(1, values.length / Math.max(5, totalFrames * 0.18)),
    pitches: values
  };
}

function classifyVoiceGender(profile) {
  const f0 = Number(profile?.medianF0);
  if (!Number.isFinite(f0) || Number(profile?.voicedFrames || 0) < 5) return 'unknown';
  // The measured Piper/VIVOS samples place the natural split near 185 Hz
  // after frame autocorrelation. Treat this as an acoustic estimate.
  return f0 >= 185 ? 'female' : 'male';
}

function readPcmWav(fileBuffer) {
  if (fileBuffer.toString('ascii', 0, 4) !== 'RIFF' || fileBuffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Tệp giọng mẫu không phải WAV PCM.');
  }
  let offset = 12, format = null, data = null;
  while (offset + 8 <= fileBuffer.length) {
    const tag = fileBuffer.toString('ascii', offset, offset + 4);
    const size = fileBuffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (tag === 'fmt ') format = fileBuffer.subarray(body, body + size);
    else if (tag === 'data') { data = fileBuffer.subarray(body, body + size); break; }
    offset = body + size + (size % 2);
  }
  if (!format || !data || format.length < 16) throw new Error('WAV giọng mẫu thiếu phần định dạng hoặc dữ liệu audio.');

  let encoding = format.readUInt16LE(0);
  const channels = Math.max(1, format.readUInt16LE(2));
  const sampleRate = format.readUInt32LE(4);
  const bits = format.readUInt16LE(14);
  if (encoding === 0xfffe && format.length >= 40) encoding = format.readUInt16LE(24);
  const bytesPerSample = Math.ceil(bits / 8);
  if (![1, 3].includes(encoding) || ![16, 24, 32].includes(bits) || !bytesPerSample) {
    throw new Error(`Định dạng WAV giọng mẫu chưa hỗ trợ (format ${encoding}, ${bits}-bit).`);
  }

  const samples = new Float32Array(Math.floor(data.length / (bytesPerSample * channels)));
  for (let frame = 0; frame < samples.length; frame++) {
    let mixed = 0;
    for (let channel = 0; channel < channels; channel++) {
      const index = (frame * channels + channel) * bytesPerSample;
      let value;
      if (encoding === 3 && bits === 32) value = data.readFloatLE(index);
      else if (bits === 16) value = data.readInt16LE(index) / 32768;
      else if (bits === 24) {
        let integer = data[index] | (data[index + 1] << 8) | (data[index + 2] << 16);
        if (integer & 0x800000) integer |= 0xff000000;
        value = integer / 8388608;
      } else value = data.readInt32LE(index) / 2147483648;
      mixed += Number.isFinite(value) ? value : 0;
    }
    samples[frame] = mixed / channels;
  }
  return { samples, sampleRate };
}

module.exports = { estimatePitchProfile, classifyVoiceGender, readPcmWav };
