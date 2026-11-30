// Copies three.js Draco + Basis (KTX2) decoders into public/decoders so compressed GLBs load offline.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
const libs = 'node_modules/three/examples/jsm/libs';
for (const [from, to] of [['draco/gltf', 'public/decoders/draco'], ['basis', 'public/decoders/basis']]) {
  if (!existsSync(`${libs}/${from}`)) { console.warn(`skip: ${libs}/${from} not found`); continue; }
  mkdirSync(to, { recursive: true });
  cpSync(`${libs}/${from}`, to, { recursive: true });
}
console.log('decoders copied to public/decoders');
