const { PcmToPcmuStream, pcmuToPcm16, geminiPcm16Base64ToTelnyxPcmuFrames } = require('../utils/telephonyAudioCodec');

function tone(freq, rate, seconds, amp = 12000) {
  const n = Math.round(rate * seconds);
  const a = new Int16Array(n);
  for (let i = 0; i < n; i += 1) a[i] = Math.round(amp * Math.sin((2 * Math.PI * freq * i) / rate));
  return a;
}
const b64 = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
function decode(frames) {
  return Array.from(pcmuToPcm16(Buffer.concat(frames.map((f) => Buffer.from(f, 'base64')))));
}
function rms(samples) {
  const s = samples.slice(200, samples.length - 200);
  return Math.sqrt(s.reduce((acc, v) => acc + v * v, 0) / s.length);
}
function streamAll(pcm, rate, chunk) {
  const st = new PcmToPcmuStream();
  const frames = [];
  for (let i = 0; i < pcm.length; i += chunk) frames.push(...st.push(b64(pcm.subarray(i, i + chunk)), rate));
  frames.push(...st.flush());
  return frames;
}

describe('voix du moteur vers le téléphone (24 kHz → 8 kHz µ-law)', () => {
  test('la voix (1 kHz) passe sans perte', () => {
    const out = decode(streamAll(tone(1000, 24000, 0.5), 24000, 4800));
    expect(rms(out)).toBeGreaterThan(12000 * 0.707 * 0.85);
  });

  test('les aigus hors bande (6 kHz) sont filtrés au lieu de se replier dans la voix', () => {
    const before = rms(decode(geminiPcm16Base64ToTelnyxPcmuFrames(b64(tone(6000, 24000, 0.5)), 24000)));
    const after = rms(decode(streamAll(tone(6000, 24000, 0.5), 24000, 4800)));
    expect(before).toBeGreaterThan(3000);
    expect(after).toBeLessThan(before / 20);
  });

  test('découper le flux en morceaux ne change pas le son (pas de clic aux jonctions)', () => {
    const pcm = tone(700, 24000, 0.4);
    const whole = decode(streamAll(pcm, 24000, pcm.length));
    const pieces = decode(streamAll(pcm, 24000, 1237));
    expect(pieces.length).toBe(whole.length);
    expect(pieces).toEqual(whole);
  });

  test('trames de 20 ms exactement, sauf la dernière au flush', () => {
    const st = new PcmToPcmuStream();
    const frames = st.push(b64(tone(500, 24000, 0.05)), 24000);
    frames.forEach((f) => expect(Buffer.from(f, 'base64').length).toBe(160));
    const rest = st.flush();
    expect(rest.length).toBeLessThanOrEqual(1);
  });
});
