/* Natural voices for Safe Space: turns a line of dialogue into speech with a hosted TTS service.
   The API key lives only on the server (Vercel env vars, or .env.local in dev), never in the browser.
   Works with whichever key is set: ELEVENLABS_API_KEY (tried first) and/or FISH_API_KEY (backup).
   If neither is set, the endpoint answers 501 and the app keeps using the browser's own voices. */

const SPEAKERS = ['therapist', 'guide', 'sami', 'leo', 'system'];
const MAX_CHARS = 600; // one dialogue line; stops the endpoint being used as a free general TTS service

// ElevenLabs premade voices (any voice ID from your ElevenLabs library can replace these via env vars)
const ELEVEN_DEFAULTS = {
  therapist: 'JBFqnCBsd6RMkjVDRZzb', // George: warm, mature, reassuring
  guide: 'pFZP5JQG7iQjIQuC4Bku',     // Lily: calm, velvety
  system: 'pFZP5JQG7iQjIQuC4Bku',
  sami: 'TX3LPaxmHKxFdv7VOQHJ',      // Liam: young, articulate
  leo: 'cjVigY5qzO86Huf0OWal'        // Eric: smooth, a bit brisk
};
// how steady vs. expressive each character sounds
const ELEVEN_STYLE = {
  therapist: { stability: 0.6, similarity_boost: 0.8, style: 0.2, speed: 0.95 },
  guide: { stability: 0.7, similarity_boost: 0.8, style: 0.1, speed: 0.9 },
  system: { stability: 0.6, similarity_boost: 0.8, style: 0.1, speed: 1.0 },
  sami: { stability: 0.3, similarity_boost: 0.75, style: 0.45, speed: 1.08 },
  leo: { stability: 0.45, similarity_boost: 0.8, style: 0.3, speed: 1.05 }
};

const voiceFor = (env, prefix, who, defaults = {}) =>
  env[`${prefix}_VOICE_${who.toUpperCase()}`] || (who === 'system' && env[`${prefix}_VOICE_GUIDE`]) || defaults[who] || '';

export function ttsConfigured(env) { return !!(env.FISH_API_KEY || env.ELEVENLABS_API_KEY); }

/** Returns { status, type, body } where body is a Buffer of audio, or an error message. */
export async function synthesize({ text, who, code }, env) {
  if (!ttsConfigured(env)) return { status: 501, type: 'text/plain', body: 'no TTS key configured' };
  // Judges-only: when TTS_ACCESS_CODE is set, natural voices need that code (shared in the Devpost testing
  // instructions). Everyone else still gets the full app with the browser's built-in voices.
  if (env.TTS_ACCESS_CODE && String(code || '') !== env.TTS_ACCESS_CODE) return { status: 401, type: 'text/plain', body: 'access code required' };
  if (typeof text !== 'string' || !text.trim()) return { status: 400, type: 'text/plain', body: 'text required' };
  if (!SPEAKERS.includes(who)) who = 'guide';
  text = text.trim().slice(0, MAX_CHARS);

  // ElevenLabs first (most natural), Fish Audio as the backup when ElevenLabs' free quota runs out
  let err = '';
  if (env.ELEVENLABS_API_KEY) {
    const voice = voiceFor(env, 'ELEVENLABS', who, ELEVEN_DEFAULTS);
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_64`, {
      method: 'POST',
      headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: env.ELEVENLABS_MODEL || 'eleven_flash_v2_5', voice_settings: ELEVEN_STYLE[who] })
    });
    if (r.ok) return { status: 200, type: 'audio/mpeg', body: Buffer.from(await r.arrayBuffer()) };
    err = `elevenlabs ${r.status}: ${(await r.text()).slice(0, 160)}`;
  }
  if (env.FISH_API_KEY) {
    const r = await fetch('https://api.fish.audio/v1/tts', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.FISH_API_KEY}`, 'Content-Type': 'application/json', model: env.FISH_MODEL || 's1' },
      body: JSON.stringify({ text, reference_id: voiceFor(env, 'FISH', who) || undefined, format: 'mp3', mp3_bitrate: 64, latency: 'balanced' })
    });
    if (r.ok) return { status: 200, type: 'audio/mpeg', body: Buffer.from(await r.arrayBuffer()) };
    err += ` fish ${r.status}: ${(await r.text()).slice(0, 160)}`;
  }
  return { status: 502, type: 'text/plain', body: err.trim() };
}
