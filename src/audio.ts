import { DUAL_MONO_TOLERANCE, FADE_OUT_MS, type DecodedAudio } from "./types";

export interface ProcessWavOptions {
  targetDurationSec?: number;
  gainDb: number;
  applyFadeOut3ms: boolean;
}

const IS_LITTLE_ENDIAN = new Uint16Array(new Uint8Array([1, 0]).buffer)[0] === 1;

function sanitizeSample(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/**
 * Decodes a WAV buffer once into normalized Float32 PCM, sanitizes NaN/Inf,
 * collapses identical dual-mono stereo down to mono, and computes peak amplitude.
 */
export function decodeWavBuffer(buffer: Buffer): DecodedAudio {
  if (
    buffer.length < 44 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("Invalid WAV buffer.");
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;
    const remaining = buffer.length - chunkDataStart;

    if (remaining < 0) break;
    const safeChunkSize = Math.min(chunkSize, remaining);

    if (chunkId === "fmt ") {
      if (safeChunkSize < 16) {
        throw new Error("Corrupted WAV fmt chunk.");
      }
      audioFormat = buffer.readUInt16LE(chunkDataStart);
      numChannels = buffer.readUInt16LE(chunkDataStart + 2);
      sampleRate = buffer.readUInt32LE(chunkDataStart + 4);
      bitsPerSample = buffer.readUInt16LE(chunkDataStart + 14);

      if (audioFormat === 0xfffe && safeChunkSize >= 26) {
        audioFormat = buffer.readUInt16LE(chunkDataStart + 24);
      }
    } else if (chunkId === "data") {
      dataOffset = chunkDataStart;
      dataSize = safeChunkSize;
    }

    if (chunkSize > remaining) break;
    const nextOffset = chunkDataStart + chunkSize + (chunkSize % 2);
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  if (dataOffset < 0 || numChannels <= 0 || sampleRate <= 0 || bitsPerSample <= 0) {
    throw new Error("Unsupported or incomplete WAV file.");
  }

  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  if (!Number.isInteger(bytesPerSample) || blockAlign <= 0) {
    throw new Error("Invalid WAV block alignment.");
  }

  const frames = Math.floor(dataSize / blockAlign);
  const totalSamples = frames * numChannels;
  const rawSamples = new Float32Array(totalSamples);

  if (audioFormat === 3 && bitsPerSample === 32) {
    for (let i = 0; i < totalSamples; i++) {
      rawSamples[i] = sanitizeSample(buffer.readFloatLE(dataOffset + i * 4));
    }
  } else if (audioFormat === 3 && bitsPerSample === 64) {
    for (let i = 0; i < totalSamples; i++) {
      rawSamples[i] = sanitizeSample(buffer.readDoubleLE(dataOffset + i * 8));
    }
  } else if (audioFormat === 1 && bitsPerSample === 16) {
    for (let i = 0; i < totalSamples; i++) {
      rawSamples[i] = buffer.readInt16LE(dataOffset + i * 2) / 32768;
    }
  } else if (audioFormat === 1 && bitsPerSample === 24) {
    for (let i = 0; i < totalSamples; i++) {
      const pos = dataOffset + i * 3;
      const b0 = buffer[pos]!;
      const b1 = buffer[pos + 1]!;
      const b2 = buffer[pos + 2]!;
      let val = b0 | (b1 << 8) | (b2 << 16);
      if (val & 0x800000) val |= 0xff000000;
      rawSamples[i] = val / 8388608;
    }
  } else if (audioFormat === 1 && bitsPerSample === 32) {
    for (let i = 0; i < totalSamples; i++) {
      rawSamples[i] = buffer.readInt32LE(dataOffset + i * 4) / 2147483648;
    }
  } else if (audioFormat === 1 && bitsPerSample === 8) {
    for (let i = 0; i < totalSamples; i++) {
      rawSamples[i] = (buffer[dataOffset + i]! - 128) / 128;
    }
  } else {
    throw new Error(`Unsupported WAV format (code ${audioFormat}, ${bitsPerSample}-bit).`);
  }

  // Collapse identical dual-mono stereo renders to single-channel mono once
  let outChannels = numChannels;
  let samples = rawSamples;
  let peakAmplitude = 0;

  if (numChannels === 2 && frames > 0) {
    let isDualMono = true;
    for (let f = 0; f < frames; f++) {
      const idx = f * 2;
      const l = rawSamples[idx]!;
      const r = rawSamples[idx + 1]!;
      const absL = Math.abs(l);
      const absR = Math.abs(r);
      if (absL > peakAmplitude) peakAmplitude = absL;
      if (absR > peakAmplitude) peakAmplitude = absR;
      if (isDualMono && Math.abs(l - r) > DUAL_MONO_TOLERANCE) {
        isDualMono = false;
      }
    }

    if (isDualMono) {
      outChannels = 1;
      const mono = new Float32Array(frames);
      for (let f = 0; f < frames; f++) {
        const idx = f * 2;
        mono[f] = (rawSamples[idx]! + rawSamples[idx + 1]!) * 0.5;
      }
      samples = mono;
    }
  } else {
    for (let i = 0; i < totalSamples; i++) {
      const absVal = Math.abs(rawSamples[i]!);
      if (absVal > peakAmplitude) peakAmplitude = absVal;
    }
  }

  return {
    sampleRate,
    numChannels: outChannels,
    frames,
    durationSec: sampleRate > 0 ? frames / sampleRate : 0,
    peakAmplitude,
    samples,
  };
}

/**
 * Encodes Float32 PCM into a spec-compliant IEEE Float WAV (18-byte fmt with cbSize=0 + fact).
 */
function encodeFloat32Wav(
  samples: Float32Array,
  sampleRate: number,
  numChannels: number,
  frames: number,
): Buffer {
  const bytesPerSample = 4;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = frames * blockAlign;
  const headerSize = 58;
  const out = Buffer.allocUnsafe(headerSize + dataSize);

  // RIFF header (12 bytes)
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(50 + dataSize, 4);
  out.write("WAVE", 8, "ascii");

  // fmt chunk (26 bytes: 8-byte header + 18-byte WAVEFORMATEX body)
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(18, 16);
  out.writeUInt16LE(3, 20); // WAVE_FORMAT_IEEE_FLOAT
  out.writeUInt16LE(numChannels, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(byteRate, 28);
  out.writeUInt16LE(blockAlign, 32);
  out.writeUInt16LE(32, 34);
  out.writeUInt16LE(0, 36); // cbSize = 0

  // fact chunk (12 bytes)
  out.write("fact", 38, "ascii");
  out.writeUInt32LE(4, 42);
  out.writeUInt32LE(frames, 46);

  // data chunk header (8 bytes)
  out.write("data", 50, "ascii");
  out.writeUInt32LE(dataSize, 54);

  if (dataSize > 0) {
    if (IS_LITTLE_ENDIAN) {
      out.set(
        new Uint8Array(samples.buffer, samples.byteOffset, dataSize),
        headerSize,
      );
    } else {
      const totalSamples = frames * numChannels;
      for (let i = 0; i < totalSamples; i++) {
        out.writeFloatLE(samples[i]!, headerSize + i * 4);
      }
    }
  }

  return out;
}

/**
 * Fast in-memory variant generator from already-decoded PCM (trim, gain, 3ms raised-cosine fade-out).
 */
export function encodeDecodedVariantToWav(
  audio: DecodedAudio,
  options: ProcessWavOptions,
): Buffer {
  const { sampleRate, numChannels, samples } = audio;

  let outFrames = audio.frames;
  if (options.targetDurationSec !== undefined && options.targetDurationSec > 0) {
    const requestedFrames = Math.max(1, Math.round(options.targetDurationSec * sampleRate));
    outFrames = Math.min(outFrames, requestedFrames);
  }

  const totalOutSamples = outFrames * numChannels;
  const gainLinear = Math.abs(options.gainDb) > 1e-6 ? Math.pow(10, options.gainDb / 20) : 1;
  const needsGain = Math.abs(gainLinear - 1) > 1e-7;
  const needsFade = options.applyFadeOut3ms && outFrames > 1;

  // Fast path: full length, 0 dB, no fade-out -> zero extra Float32Array allocation
  if (outFrames === audio.frames && !needsGain && !needsFade) {
    return encodeFloat32Wav(samples, sampleRate, numChannels, outFrames);
  }

  const outSamples = new Float32Array(totalOutSamples);
  if (needsGain) {
    for (let i = 0; i < totalOutSamples; i++) {
      outSamples[i] = samples[i]! * gainLinear;
    }
  } else {
    outSamples.set(samples.subarray(0, totalOutSamples));
  }

  if (needsFade) {
    const fadeFrames = Math.min(
      outFrames,
      Math.max(1, Math.round((FADE_OUT_MS / 1000) * sampleRate)),
    );
    const fadeStart = outFrames - fadeFrames;

    for (let i = 0; i < fadeFrames; i++) {
      const t = (i + 1) / fadeFrames;
      const env = 0.5 * (1 + Math.cos(Math.PI * t));
      const frameOffset = (fadeStart + i) * numChannels;
      for (let ch = 0; ch < numChannels; ch++) {
        outSamples[frameOffset + ch] = outSamples[frameOffset + ch]! * env;
      }
    }
  }

  return encodeFloat32Wav(outSamples, sampleRate, numChannels, outFrames);
}

export function processWavBuffer(inputWav: Buffer, options: ProcessWavOptions): Buffer {
  return encodeDecodedVariantToWav(decodeWavBuffer(inputWav), options);
}
