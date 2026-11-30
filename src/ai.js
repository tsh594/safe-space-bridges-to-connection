/* =========================================================
   All AI in Safe Space goes through Firebase AI Logic.

   - Characters (Sami, Leo) and the guide's hints: hybrid inference,
     PREFER_ON_DEVICE → Gemini Nano in Chrome when available, the cloud
     Gemini model otherwise. Conversations stay on the device when they can.
   - Tone Coach + voice transcription: audio understanding, in the cloud
     (PREFER_IN_CLOUD).
   - App Check protects every call (debug token in development).
   ========================================================= */
import { initializeApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaV3Provider } from 'firebase/app-check';
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode } from 'firebase/ai';
import { firebaseConfig, recaptchaSiteKey } from './firebase-config.js';

const CLOUD_MODEL = 'gemini-3.5-flash-lite';
let ai = null;
export let aiReady = false;
export let lastSource = null; // 'on_device' | 'in_cloud' — shown in the UI so you can see where inference ran

try {
  if (firebaseConfig) {
    const app = initializeApp(firebaseConfig);
    const debugToken = import.meta.env.VITE_APPCHECK_DEBUG_TOKEN;
    if (debugToken) self.FIREBASE_APPCHECK_DEBUG_TOKEN = debugToken;
    initializeAppCheck(app, { provider: new ReCaptchaV3Provider(recaptchaSiteKey || 'debug-only'), isTokenAutoRefreshEnabled: true });
    ai = getAI(app, { backend: new GoogleAIBackend() });
    aiReady = true;
  }
} catch (e) { console.warn('Firebase AI Logic unavailable:', e); }

const EN = [{ type: 'text', languages: ['en'] }];
const json = schema => ({
  inCloud: { responseMimeType: 'application/json', responseSchema: schema },
  onDevice: { responseConstraint: schema }
});
// Cloud Gemini (the hybrid fallback and the Tone Coach) is for judges: their link carries ?code=..., which the
// app remembers on that device. Everyone else gets on-device Gemini Nano only (and the scripted lines if
// their Chrome has no Nano), so public traffic never uses the project's cloud quota.
export function cloudAllowed() {
  try { return !!(new URLSearchParams(location.search).get('code') || localStorage.getItem('ss_voice_code')); } catch { return false; }
}
function model(mode, { temperature = 0.9, schema } = {}) {
  const j = schema ? json(schema) : null;
  if (!cloudAllowed()) mode = InferenceMode.ONLY_ON_DEVICE;
  return getGenerativeModel(ai, {
    mode,
    inCloudParams: { model: CLOUD_MODEL, generationConfig: { temperature, ...(j?.inCloud || {}) } },
    onDeviceParams: { createOptions: { expectedInputs: EN, expectedOutputs: EN }, promptOptions: j ? j.onDevice : undefined }
  });
}

function parseJSON(text) {
  try { return JSON.parse(text); } catch { /* fall through */ }
  const m = text.match(/\{[\s\S]*\}/);
  if (m) try { return JSON.parse(m[0]); } catch { /* */ }
  throw new Error('the model returned an unreadable answer');
}
async function ask(m, parts) {
  const res = await m.generateContent(parts);
  lastSource = res.response.inferenceSource || null;
  return res.response.text();
}

/* ---------- characters ---------- */
export const MOODS = ['nervous', 'relieved', 'happy', 'calm', 'hurt', 'annoyed'];
const TURN_SCHEMA = {
  type: 'object',
  properties: {
    reply: { type: 'string' },
    mood: { type: 'string', enum: MOODS },
    comfort: { type: 'integer', minimum: -2, maximum: 2 },
    options: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 3 }
  },
  required: ['reply', 'mood', 'comfort', 'options']
};

/**
 * One conversation turn for a character.
 * persona: who they are; state: running notes (topic, events, history).
 * Returns { reply, mood, comfort, options, source }.
 */
export async function characterTurn({ persona, history, userText, moment }) {
  if (!aiReady) throw new Error('AI is not configured');
  const transcript = history.map(h => `${h.who}: ${h.text}`).join('\n');
  const prompt = `${persona}

Stay fully in character. Speak naturally, like a real person in a park: 1–3 short sentences, under 45 words. Never mention being an AI, a simulation, or therapy practice. Be surprising and specific: mention concrete details from your life, react to what is happening around you, sometimes ask the user a question back. Do not repeat earlier lines.
${moment ? `Something just happened that you should react to: ${moment}` : ''}

Conversation so far:
${transcript || '(you have just met)'}
User: ${userText}

Answer as JSON:
- "reply": your next line.
- "mood": how you feel after what the user said (${MOODS.join(', ')}).
- "comfort": -2 (user made you much more uncomfortable) to 2 (user made you feel much safer).
- "options": three short, different things the user could say next (max 12 words each): one warm and gentle, one curious or playful, one awkward, blunt or a bit clumsy — so the user can practise and see the difference.`;
  const out = parseJSON(await ask(model(InferenceMode.PREFER_ON_DEVICE, { temperature: 1.1, schema: TURN_SCHEMA }), prompt));
  if (!MOODS.includes(out.mood)) out.mood = 'calm';
  out.options = (out.options || []).filter(Boolean).slice(0, 3);
  return { ...out, source: lastSource };
}

/** The guide's private hint: what the other person may be feeling, and one thing to try. */
export async function guideHint({ name, history }) {
  if (!aiReady) throw new Error('AI is not configured');
  const transcript = history.map(h => `${h.who}: ${h.text}`).join('\n');
  const text = await ask(model(InferenceMode.PREFER_ON_DEVICE, { temperature: 0.6 }),
    `You are a warm social-skills coach whispering to a user who is practising a conversation with ${name}.
Conversation:
${transcript}

In at most 2 short sentences: name what ${name} is probably feeling (point to a concrete cue in their words) and suggest one gentle thing the user could try next. Plain text, no lists.`);
  return { text: text.trim(), source: lastSource };
}

/** Free conversation with the guide, at any moment of the session. */
export async function guideReply({ history, userText, context }) {
  if (!aiReady) throw new Error('AI is not configured');
  const transcript = history.slice(-8).map(h => `${h.who}: ${h.text}`).join('\n');
  const text = await ask(model(InferenceMode.PREFER_ON_DEVICE, { temperature: 0.7 }),
    `You are the warm, calm guide inside Safe Space, an app where people practise social situations (reading people, holding their ground, small talk). You are supportive and practical, not a doctor or therapist, and you never diagnose. Keep answers to 1–3 short sentences (under 50 words), in plain language, and gently bring the user back to practising when it fits.
If the user mentions self-harm, suicide or being in danger, kindly encourage them to contact local emergency services or a crisis line right now.
Where the user is: ${context}
${transcript ? `Earlier:\n${transcript}\n` : ''}User: ${userText}
Guide:`);
  return { text: text.trim(), source: lastSource };
}

/* ---------- voice: Tone Coach + transcription (audio understanding, cloud) ---------- */
const TONE_SCHEMA = {
  type: 'object',
  properties: {
    transcript: { type: 'string' },
    expressions: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, p: { type: 'number' } }, required: ['name', 'p'] } },
    voice: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } }
  },
  required: ['transcript', 'expressions', 'voice']
};
/** wavBase64: 16 kHz mono WAV. Returns { transcript, expressions:[{name,p}], voice:[{name}] }. */
export async function analyseVoice(wavBase64) {
  if (!aiReady) throw new Error('AI is not configured');
  if (!cloudAllowed()) throw new Error('the Tone Coach needs the judge link');
  const m = getGenerativeModel(ai, {
    mode: InferenceMode.PREFER_IN_CLOUD,
    inCloudParams: { model: CLOUD_MODEL, generationConfig: { temperature: 0.2, responseMimeType: 'application/json', responseSchema: TONE_SCHEMA } }
  });
  const text = await ask(m, [
    { inlineData: { mimeType: 'audio/wav', data: wavBase64 } },
    { text: `Listen to this short voice clip. Return JSON with:
- "transcript": exactly what was said (empty string if nothing).
- "expressions": the 3 strongest emotions you hear in the voice (e.g. calm, anxiety, warmth, confidence, tiredness, frustration, joy, awkwardness), each with "p" from 0 to 1.
- "voice": 1–3 words for how it sounds (e.g. soft, steady, rushed, loud, tense, warm).` }
  ]);
  return parseJSON(text);
}
