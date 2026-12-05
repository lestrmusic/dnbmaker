import { DUAL_MONO_TOLERANCE, FADE_OUT_MS } from "./types";

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function readSampleNormalized(
  buf: Buffer,
  pos: number,
  audioFormat: number,
  bitsPerSample: number,
): number {
  if (audioFormat === 1 && bitsPerSample === 16) {
    return buf.readInt16LE(pos) / 32768;
  }
  if (audioFormat === 1 && bitsPerSample === 24) {
    let sample = buf[pos]! | (buf[pos + 1]! << 8) | (buf[pos + 2]! << 16);
    if (sample & 0x800000) sample |= ~0xffffff;
    return sample / 8388608;
  }
  if (audioFormat === 1 && bitsPerSample === 32) {
    return buf.readInt32LE(pos) / 2147483648;
  }
  return buf.readFloatLE(pos);
}

function scaleSampleInPlace(
  buf: Buffer,
  pos: number,
  gain: number,
  audioFormat: number,
  bitsPerSample: number,
): void {
  if (audioFormat === 1 && bitsPerSample === 16) {
    const sample = buf.readInt16LE(pos);
    buf.writeInt16LE(clamp(Math.round(sample * gain), -32768, 32767), pos);
  } else if (audioFormat === 1 && bitsPerSample === 24) {
    let sample = buf[pos]! | (buf[pos + 1]! << 8) | (buf[pos + 2]! << 16);
    if (sample & 0x800000) sample |= ~0xffffff;
    const scaled = clamp(Math.round(sample * gain), -8388608, 8388607);
    buf[pos] = scaled & 0xff;
    buf[pos + 1] = (scaled >> 8) & 0xff;
    buf[pos + 2] = (scaled >> 16) & 0xff;
  } else if (audioFormat === 1 && bitsPerSample === 32) {
    const sample = buf.readInt32LE(pos);
    buf.writeInt32LE(clamp(Math.round(sample * gain), -2147483648, 2147483647), pos);
  } else if (audioFormat === 3 && bitsPerSample === 32) {
    const sample = buf.readFloatLE(pos);
    buf.writeFloatLE(sample * gain, pos);
  }
}

function buildWav(
  audioFormat: number,
  numChannels: number,
  sampleRate: number,
  bitsPerSample: number,
  pcmData: Buffer,
  frameCount: number,
): Buffer {
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;

  if (audioFormat === 3) {
    const header = Buffer.alloc(58);
    header.write("RIFF", 0, 4, "ascii");
    header.writeUInt32LE(50 + pcmData.length, 4);
    header.write("WAVE", 8, 4, "ascii");
    header.write("fmt ", 12, 4, "ascii");
    header.writeUInt32LE(18, 16);
    header.writeUInt16LE(3, 20);
    header.writeUInt16LE(numChannels, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(byteRate, 28);
    header.writeUInt16LE(blockAlign, 32);
    header.writeUInt16LE(32, 34);
    header.writeUInt16LE(0, 36);
    header.write("fact", 38, 4, "ascii");
    header.writeUInt32LE(4, 42);
    header.writeUInt32LE(frameCount, 46);
    header.write("data", 50, 4, "ascii");
    header.writeUInt32LE(pcmData.length, 54);
    return Buffer.concat([header, pcmData]);
  }

  const header = Buffer.alloc(44);
  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write("WAVE", 8, 4, "ascii");
  header.write("fmt ", 12, 4, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(audioFormat, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, 4, "ascii");
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
}

export function processWavBuffer(
  buffer: Buffer,
  options: {
    targetDurationSec?: number;
    gainDb: number;
    applyFadeOut3ms: boolean;
  },
): Buffer {
  if (
    buffer.length < 44 ||
    buffer.toString("ascii", 0, 4) !== "RIFF" ||
    buffer.toString("ascii", 8, 12) !== "WAVE"
  ) {
    throw new Error("Unsupported file format (WAV expected).");
  }

  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let blockAlign = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString("ascii", offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;

    if (chunkId === "fmt " && chunkDataStart + 16 <= buffer.length) {
      audioFormat = buffer.readUInt16LE(chunkDataStart);
      numChannels = buffer.readUInt16LE(chunkDataStart + 2);
      sampleRate = buffer.readUInt32LE(chunkDataStart + 4);
      blockAlign = buffer.readUInt16LE(chunkDataStart + 12);
      bitsPerSample = buffer.readUInt16LE(chunkDataStart + 14);

      if (audioFormat === 0xfffe && chunkSize >= 40 && chunkDataStart + 26 <= buffer.length) {
        audioFormat = buffer.readUInt16LE(chunkDataStart + 24);
      }
    } else if (chunkId === "data" && dataOffset === -1) {
      dataOffset = chunkDataStart;
      dataSize = Math.min(chunkSize, buffer.length - chunkDataStart);
    }

    const nextOffset = chunkDataStart + chunkSize + (chunkSize % 2);
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  if (dataOffset === -1 || sampleRate <= 0 || numChannels <= 0 || blockAlign <= 0) {
    throw new Error("Failed to parse WAV headers.");
  }

  const isPcm =
    audioFormat === 1 && (bitsPerSample === 16 || bitsPerSample === 24 || bitsPerSample === 32);
  const isFloat = audioFormat === 3 && bitsPerSample === 32;

  if (!isPcm && !isFloat) {
    throw new Error(`Unsupported WAV format (format=${audioFormat}, bits=${bitsPerSample}).`);
  }

  const bytesPerSample = bitsPerSample / 8;
  const minBlockAlign = numChannels * bytesPerSample;
  if (blockAlign < minBlockAlign) {
    throw new Error("Malformed WAV header (invalid blockAlign).");
  }

  const availableBytes = Math.max(0, Math.min(dataSize, buffer.length - dataOffset));
  const totalFrames = Math.floor(availableBytes / blockAlign);

  let effectiveFrames = totalFrames;
  if (options.targetDurationSec !== undefined && options.targetDurationSec > 0) {
    const requestedFrames = Math.round(options.targetDurationSec * sampleRate);
    if (requestedFrames > 0 && requestedFrames < totalFrames) {
      effectiveFrames = requestedFrames;
    }
  }

  let collapseToMono = false;
  if (numChannels === 2 && effectiveFrames > 0) {
    collapseToMono = true;
    for (let f = 0; f < effectiveFrames; f++) {
      const framePos = dataOffset + f * blockAlign;
      const left = readSampleNormalized(buffer, framePos, audioFormat, bitsPerSample);
      const right = readSampleNormalized(
        buffer,
        framePos + bytesPerSample,
        audioFormat,
        bitsPerSample,
      );
      if (Math.abs(left - right) > DUAL_MONO_TOLERANCE) {
        collapseToMono = false;
        break;
      }
    }
  }

  const outChannels = collapseToMono ? 1 : numChannels;
  const outBlockAlign = outChannels * bytesPerSample;
  const pcmOut = Buffer.alloc(effectiveFrames * outBlockAlign);

  if (collapseToMono || blockAlign !== minBlockAlign) {
    for (let f = 0; f < effectiveFrames; f++) {
      const srcPos = dataOffset + f * blockAlign;
      const dstPos = f * outBlockAlign;
      buffer.copy(pcmOut, dstPos, srcPos, srcPos + outBlockAlign);
    }
  } else {
    buffer.copy(pcmOut, 0, dataOffset, dataOffset + effectiveFrames * blockAlign);
  }

  const linearGain = options.gainDb === 0 ? 1.0 : Math.pow(10, options.gainDb / 20);
  if (Math.abs(linearGain - 1.0) > 1e-6) {
    for (let f = 0; f < effectiveFrames; f++) {
      const frameOffset = f * outBlockAlign;
      for (let ch = 0; ch < outChannels; ch++) {
        scaleSampleInPlace(
          pcmOut,
          frameOffset + ch * bytesPerSample,
          linearGain,
          audioFormat,
          bitsPerSample,
        );
      }
    }
  }

  if (options.applyFadeOut3ms && effectiveFrames > 0) {
    const requestedFadeFrames = Math.round((sampleRate * FADE_OUT_MS) / 1000);
    const fadeFrames = Math.min(requestedFadeFrames, effectiveFrames);
    for (let i = 0; i < fadeFrames; i++) {
      const t = i / fadeFrames;
      const fadeGain = t * t;
      const outFrameOffset = (effectiveFrames - 1 - i) * outBlockAlign;
      for (let ch = 0; ch < outChannels; ch++) {
        scaleSampleInPlace(
          pcmOut,
          outFrameOffset + ch * bytesPerSample,
          fadeGain,
          audioFormat,
          bitsPerSample,
        );
      }
    }
  }

  return buildWav(audioFormat, outChannels, sampleRate, bitsPerSample, pcmOut, effectiveFrames);
}
