// Vercel serverless function: GET /api/tts?who=sami&text=... -> audio/mpeg
// GET (not POST) so Vercel's CDN caches each spoken line: a scripted line is synthesized once,
// then served from the cache for everyone, which keeps a free TTS plan's quota for the live AI lines.
import { synthesize } from './_tts-core.js';

export default async function handler(req, res) {
  try {
    const q = req.method === 'POST' ? (typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {})) : req.query;
    const out = await synthesize({ text: q.text, who: q.who, code: q.code }, process.env);
    res.status(out.status).setHeader('Content-Type', out.type);
    if (out.status === 200) res.setHeader('Cache-Control', 'public, max-age=604800, s-maxage=31536000, immutable');
    else res.setHeader('Cache-Control', 'no-store');
    res.send(out.body);
  } catch (e) {
    res.status(500).send(String(e.message || e).slice(0, 200));
  }
}
