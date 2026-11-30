import { defineConfig, loadEnv } from 'vite';
import { synthesize } from './api/_tts-core.js';
import { readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Exposes `virtual:model-list` — the .glb files present in public/models — so the app only
// requests models that exist. In dev, adding/removing a .glb reloads the page automatically.
const MODELS_DIR = resolve(__dirname, 'public/models');
function modelList() {
  const id = 'virtual:model-list', rid = '\0' + id;
  return {
    name: 'model-list',
    resolveId: s => (s === id ? rid : null),
    load(s) {
      if (s !== rid) return null;
      const files = existsSync(MODELS_DIR) ? readdirSync(MODELS_DIR).filter(f => /\.(glb|gltf)$/i.test(f)) : [];
      return `export default ${JSON.stringify(files)};`;
    },
    configureServer(server) {
      const onChange = f => {
        if (!/[\\/]public[\\/]models[\\/][^\\/]+\.(glb|gltf)$/i.test(f)) return;
        // Vite 7 keeps one module graph per environment — invalidate the list in all of them
        for (const env of Object.values(server.environments || {})) {
          const mod = env.moduleGraph?.getModuleById(rid);
          if (mod) env.moduleGraph.invalidateModule(mod);
        }
        const legacy = server.moduleGraph?.getModuleById(rid);
        if (legacy) server.moduleGraph.invalidateModule(legacy);
        server.ws.send({ type: 'full-reload' });
      };
      server.watcher.on('add', onChange).on('unlink', onChange).on('change', onChange);
    }
  };
}

// In dev, serve POST /api/tts like the Vercel function does. Keys come from .env.local (no VITE_ prefix,
// so they are never bundled into the browser code).
// Every line synthesized in dev is saved to .tts-cache/ (git-ignored), so replaying a scene while testing
// or recording costs no TTS credits after the first time.
const TTS_CACHE = resolve(__dirname, '.tts-cache');
async function cachedSynth(q, env) {
  const { createHash } = await import('node:crypto');
  const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs');
  const file = resolve(TTS_CACHE, createHash('sha1').update(`${q.who}|${q.text}`).digest('hex') + '.mp3');
  if (existsSync(file)) return { status: 200, type: 'audio/mpeg', body: readFileSync(file) };
  const out = await synthesize(q, env);
  if (out.status === 200) { mkdirSync(TTS_CACHE, { recursive: true }); writeFileSync(file, out.body); }
  return out;
}
function ttsDev(env) {
  return {
    name: 'tts-dev',
    configureServer(server) {
      server.middlewares.use('/api/tts', (req, res) => {
        if (req.method === 'GET') {
          const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
          cachedSynth(q, env).then(out => { res.statusCode = out.status; res.setHeader('Content-Type', out.type); res.end(out.body); })
            .catch(e => { res.statusCode = 500; res.end(String(e.message || e)); });
          return;
        }
        let raw = '';
        req.on('data', c => { raw += c; if (raw.length > 8000) req.destroy(); });
        req.on('end', async () => {
          try {
            const out = await cachedSynth(JSON.parse(raw || '{}'), env);
            res.statusCode = out.status; res.setHeader('Content-Type', out.type); res.end(out.body);
          } catch (e) { res.statusCode = 500; res.end(String(e.message || e)); }
        });
      });
    }
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, '');
  return { base: './', plugins: [modelList(), ttsDev(env)], build: { chunkSizeWarningLimit: 2000 } };
});
