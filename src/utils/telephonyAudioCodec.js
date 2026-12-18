/**
 * Telnyx PCMU (G.711 µ-law, 8 kHz) ↔ Gemini Live PCM16 helpers.
 * Gemini Live: input 16-bit LE PCM @ 16 kHz; output 16-bit LE PCM @ 24 kHz.
 */

const MULAW_BIAS = 0x84;
const MULAW_CLIP = 32635;
const MULAW_MAX = 0x1fff;

/** Decode one µ-law byte → signed 16-bit linear PCM. */
function mulawToLinear(mu) {
  const u = ~mu & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
  sample -= MULAW_BIAS;
  return sign ? -sample : sample;
}

/** Encode one signed 16-bit linear sample → µ-law byte. */
function linearToMulaw(sample) {
  let s = sample;
  const sign = s < 0 ? 0x80 : 0;
  if (s < 0) s = -s;
  if (s > MULAW_CLIP) s = MULAW_CLIP;
  s += MULAW_BIAS;

  let exponent = 7;
  for (let expMask = 0x4000; (s & expMask) === 0 && exponent > 0; exponent -= 1, expMask >>= 1) {
    /* find segment */
  }
  const mantissa = (s >> (exponent === 0 ? 4 : exponent + 3)) & 0x0f;
  const mu = ~(sign | (exponent << 4) | mantissa) & 0xff;
  return mu;
}

/** PCMU buffer → Int16Array (same sample rate). */
function pcmuToPcm16(pcmuBuf) {
  const out = new Int16Array(pcmuBuf.length);
  for (let i = 0; i < pcmuBuf.length; i += 1) {
    out[i] = mulawToLinear(pcmuBuf[i]);
  }
  return out;
}

/** Int16Array → PCMU Buffer (same sample rate). */
function pcm16ToPcmu(pcm16) {
  const out = Buffer.allocUnsafe(pcm16.length);
  for (let i = 0; i < pcm16.length; i += 1) {
    out[i] = linearToMulaw(pcm16[i]);
  }
  return out;
}

/**
 * Linear resample mono Int16 PCM between sample rates.
 * fromRate/toRate must be positive integers.
 */
function resamplePcm16(input, fromRate, toRate) {
  if (!input?.length) return new Int16Array(0);
  if (fromRate === toRate) return input;
  const outLen = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const out = new Int16Array(outLen);
  const ratio = fromRate / toRate;
  for (let i = 0; i < outLen; i += 1) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = src - i0;
    out[i] = (input[i0] * (1 - frac) + input[i1] * frac) | 0;
  }
  return out;
}

/** Telnyx PCMU base64 (8 kHz) → PCM16 base64 for Gemini (16 kHz). */
function telnyxPcmuBase64ToGeminiPcm16Base64(base64Pcmu) {
  const pcmu = Buffer.from(base64Pcmu, 'base64');
  const pcm8 = pcmuToPcm16(pcmu);
  const pcm16 = resamplePcm16(pcm8, 8000, 16000);
  return Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength).toString('base64');
}

/**
 * Gemini PCM16 base64 (24 kHz default) → Telnyx PCMU base64 (8 kHz).
 * Chunks into ~20 ms PCMU frames (160 bytes) for smoother playout.
 */
function geminiPcm16Base64ToTelnyxPcmuFrames(base64Pcm, inputRate = 24000) {
  const raw = Buffer.from(base64Pcm, 'base64');
  if (raw.length < 2) return [];
  const sampleCount = Math.floor(raw.length / 2);
  const pcmIn = new Int16Array(raw.buffer, raw.byteOffset, sampleCount);
  const pcm8 = resamplePcm16(pcmIn, inputRate, 8000);
  const pcmu = pcm16ToPcmu(pcm8);
  const FRAME = 160; // 20 ms @ 8 kHz
  const frames = [];
  for (let offset = 0; offset < pcmu.length; offset += FRAME) {
    const slice = pcmu.subarray(offset, Math.min(offset + FRAME, pcmu.length));
    if (slice.length) frames.push(Buffer.from(slice).toString('base64'));
  }
  return frames;
}

/**
 * Coefficients d'un filtre passe-bas (sinus cardinal fenêtré, fenêtre de Blackman), gain unitaire.
 * Sans ce filtre, passer de 24 kHz à 8 kHz replie les aigus (4 à 12 kHz) dans la bande téléphonique : voix métallique, peu claire.
 */
function lowPassTaps(rate, cutoffHz, count) {
  const taps = new Float64Array(count);
  const fc = cutoffHz / rate;
  const mid = (count - 1) / 2;
  let sum = 0;
  for (let i = 0; i < count; i += 1) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (count - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (count - 1));
    taps[i] = sinc * w;
    sum += taps[i];
  }
  for (let i = 0; i < count; i += 1) taps[i] /= sum;
  return taps;
}

const TAPS_CACHE = new Map();
function tapsFor(rate) {
  if (!TAPS_CACHE.has(rate)) TAPS_CACHE.set(rate, lowPassTaps(rate, 3400, 63));
  return TAPS_CACHE.get(rate);
}

/**
 * Conversion continue de la voix du moteur (PCM16, 16 ou 24 kHz) vers des trames téléphoniques µ-law 8 kHz de 20 ms.
 * Garde l'état entre les morceaux reçus (historique du filtre, phase, reste de trame) : pas de clic à chaque morceau.
 */
class PcmToPcmuStream {
  constructor() {
    this.reset();
  }

  reset() {
    this.rate = 0;
    this.history = new Float64Array(0);
    this.phase = 0;
    this.pending = [];
  }

  /** @returns {string[]} trames µ-law base64 complètes (160 octets) */
  push(base64Pcm, inputRate = 24000) {
    const raw = Buffer.from(base64Pcm, 'base64');
    const n = Math.floor(raw.length / 2);
    if (!n) return [];
    const pcmIn = new Int16Array(raw.buffer, raw.byteOffset, n);
    const factor = inputRate / 8000;
    if (!Number.isInteger(factor) || factor < 1) {
      // Taux inattendu : ancien chemin, sans état.
      return this.frames(Array.from(resamplePcm16(pcmIn, inputRate, 8000)));
    }
    if (this.rate !== inputRate) {
      this.rate = inputRate;
      this.history = new Float64Array(0);
      this.phase = 0;
    }
    const taps = factor === 1 ? null : tapsFor(inputRate);
    const keep = taps ? taps.length - 1 : 0;
    const buf = new Float64Array(this.history.length + n);
    buf.set(this.history, 0);
    for (let i = 0; i < n; i += 1) buf[this.history.length + i] = pcmIn[i];
    const out = [];
    if (!taps) {
      for (let i = 0; i < n; i += 1) out.push(pcmIn[i]);
    } else {
      // Sortie centrée sur l'échantillon d'entrée `pos`, qui doit avoir `keep` échantillons avant lui dans buf.
      let pos = Math.max(this.phase, keep);
      for (; pos < buf.length; pos += factor) {
        let acc = 0;
        for (let k = 0; k < taps.length; k += 1) acc += taps[k] * buf[pos - k];
        out.push(Math.max(-32768, Math.min(32767, Math.round(acc))));
      }
      const start = Math.max(0, buf.length - keep);
      this.phase = pos - start;
      this.history = buf.slice(start);
    }
    return this.frames(out);
  }

  frames(samples) {
    for (const v of samples) this.pending.push(linearToMulaw(v));
    const FRAME = 160;
    const frames = [];
    while (this.pending.length >= FRAME) {
      frames.push(Buffer.from(this.pending.splice(0, FRAME)).toString('base64'));
    }
    return frames;
  }

  /** Fin de tour du moteur : envoie le reste (trame courte) puis repart à zéro. */
  flush() {
    const rest = this.pending.length ? [Buffer.from(this.pending).toString('base64')] : [];
    this.reset();
    return rest;
  }
}

module.exports = {
  PcmToPcmuStream,
  lowPassTaps,
  mulawToLinear,
  linearToMulaw,
  pcmuToPcm16,
  pcm16ToPcmu,
  resamplePcm16,
  telnyxPcmuBase64ToGeminiPcm16Base64,
  geminiPcm16Base64ToTelnyxPcmuFrames,
  MULAW_MAX,
};
