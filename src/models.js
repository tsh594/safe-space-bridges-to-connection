import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import modelFiles from 'virtual:model-list';

/* =========================================================
   Model slots: every object in Safe Space has a primitive fallback
   and a slot name. Drop `public/models/<slot>.glb` in and the
   primitive is swapped for your model. No polygon or texture budget —
   any GLB Meshy (or Blender) exports will load, compressed or not.

   Per-slot tweaks (scale / position / rotation) can be made without
   touching code in `public/models/overrides.json`.
   ========================================================= */

const BASE = `${import.meta.env.BASE_URL}`;
let loader = null;
let overrides = {};
const overridesReady = fetch(`${BASE}models/overrides.json`)
  .then(r => (r.ok ? r.json() : {}))
  .then(o => { overrides = o || {}; })
  .catch(() => {});

export const mixers = [];
export const loaded = new Set();

export function initModelLoader(renderer) {
  const draco = new DRACOLoader().setDecoderPath(`${BASE}decoders/draco/`);
  const ktx2 = new KTX2Loader().setTranscoderPath(`${BASE}decoders/basis/`).detectSupport(renderer);
  loader = new GLTFLoader().setDRACOLoader(draco).setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder);
  return loader;
}

// One fetch per file, even when a slot is used many times (trees, flowers).
// Only files that actually exist in public/models are requested.
const available = new Set(modelFiles.map(f => f.toLowerCase()));
const cache = new Map();
function loadGLTF(file) {
  if (!available.has(file.toLowerCase())) return Promise.reject(new Error(`no ${file}`));
  if (!cache.has(file)) {
    cache.set(file, overridesReady.then(() => new Promise((resolve, reject) => {
      loader.load(`${BASE}models/${file}`, resolve, undefined, reject);
    })));
  }
  return cache.get(file);
}

/** Scale a model to a target size and stand it on y = 0, centred on x/z. */
function fit(model, { height, width, depth, center = true, floor = true }) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  let s = 1;
  if (height) s = height / (size.y || 1);
  else if (width) s = width / (Math.max(size.x, size.z) || 1);
  else if (depth) s = depth / (size.z || 1);
  model.scale.multiplyScalar(s);
  model.updateMatrixWorld(true);
  const b2 = new THREE.Box3().setFromObject(model);
  const c = b2.getCenter(new THREE.Vector3());
  if (center) { model.position.x -= c.x; model.position.z -= c.z; }
  if (floor) model.position.y -= b2.min.y;
}

function prepMaterials(model, { shadows = true, tint } = {}) {
  const o_tint = tint !== undefined ? new THREE.Color(tint) : null;
  model.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = shadows;
    o.receiveShadow = true;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      // Meshy exports sometimes flag opaque textures as BLEND, which causes sorting glitches
      if (m.transparent && !m.userData.keepTransparent && (m.opacity ?? 1) >= 0.99) {
        m.transparent = false; m.alphaTest = 0; m.depthWrite = true;
      }
      if (m.map) m.map.anisotropy = 16;
      // blend a model's colour into its surroundings (materials are shared between copies: tint once)
      if (o_tint && !m.userData.tinted) { m.color.multiply(o_tint); m.userData.tinted = true; }
    }
  });
}

/**
 * Attach a model slot to a fallback group.
 * @param {THREE.Object3D} holder  group that holds the primitive fallback; the model is added here
 * @param {string} name            slot name → loads models/<name>.glb
 * @param {object} opts            { height | width | depth, offset:[x,y,z], rotationY, keep:[objects],
 *                                   clip:/regex/, onLoad(model, gltf) }
 */
export function slot(holder, name, opts = {}) {
  holder.userData.slot = name;
  const file = opts.file || `${name}.glb`;
  return loadGLTF(file).then(gltf => {
    const o = { ...opts, ...(overrides[name] || {}) };
    if (typeof o.height === 'function') o.height = o.height(gltf, hasSkin(gltf.scene));
    const model = gltf.animations?.length || hasSkin(gltf.scene) ? cloneSkinned(gltf.scene) : gltf.scene.clone(true);
    if (o.rotationX) model.rotation.x = o.rotationX;
    if (o.rotationY) model.rotation.y = o.rotationY;
    if (o.rotationZ) model.rotation.z = o.rotationZ;
    fit(model, o);
    if (o.scale) model.scale.multiplyScalar(o.scale);
    if (o.scaleY) { model.scale.y *= o.scaleY; model.position.y *= o.scaleY; } // stretch height only (keeps it on the floor)
    if (o.offset) model.position.add(new THREE.Vector3(...o.offset));
    // sink: push part of the model below the ground (e.g. only the blades of a turf tile show)
    if (o.sink) model.position.y -= new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3()).y * o.sink;
    prepMaterials(model, o);
    // remove the primitive fallback (everything except what we were told to keep)
    const keep = new Set(o.keep || []);
    for (const child of [...holder.children]) if (!keep.has(child)) holder.remove(child);
    holder.add(model);
    holder.userData.model = model;
    if (gltf.animations?.length && o.lockRoot) lockRootMotion(gltf.animations);
    if (gltf.animations?.length) {
      const mixer = new THREE.AnimationMixer(model);
      const clip = gltf.animations.find(c => (o.clip ? new RegExp(o.clip, 'i') : /idle|breath|sit|stand/i).test(c.name)) || gltf.animations[0];
      const action = mixer.clipAction(clip);
      action.play();
      holder.userData.mixer = mixer;
      holder.userData.clips = gltf.animations;
      holder.userData.current = action;
      mixers.push(mixer);
    }
    loaded.add(name);
    o.onLoad?.(model, gltf);
    return model;
  }).catch(() => null); // no file yet → keep the primitive
}

/**
 * Stop a character "skating": many Meshy / Mixamo clips move the hips across the floor (root motion).
 * Keep the hips' height (for breathing, bobbing) but pin their horizontal position to the first frame.
 */
export function lockRootMotion(clips) {
  for (const clip of clips) for (const t of clip.tracks) {
    if (!/\.position$/.test(t.name) || !/hip|root|pelvis|armature/i.test(t.name) || t.userData?.locked) continue;
    const v = t.values, x0 = v[0], z0 = v[2];
    for (let i = 0; i < v.length; i += 3) { v[i] = x0; v[i + 2] = z0; }
    t.userData = { locked: true };
  }
}

function hasSkin(root) {
  let s = false; root.traverse(o => { if (o.isSkinnedMesh) s = true; }); return s;
}

/**
 * Smoothly switch a character to another of its clips (matched by name).
 * once: play a single time, then fade back to `returnTo` (a pattern) when it ends.
 * Returns false if the character has no model / no matching clip.
 */
export function playClip(holder, pattern, { fade = 0.5, once = false, returnTo = null } = {}) {
  const d = holder.userData;
  if (!d.mixer || !d.clips) return false;
  const re = pattern instanceof RegExp ? pattern : new RegExp(pattern, 'i');
  const clip = d.clips.find(c => re.test(c.name));
  if (!clip) return false;
  const next = d.mixer.clipAction(clip);
  if (next === d.current && !once) return true;
  next.reset();
  next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
  next.clampWhenFinished = once;
  next.enabled = true;
  next.play();
  if (d.current && d.current !== next) d.current.crossFadeTo(next, fade, false);
  d.current = next;
  d.oneShot = once;
  if (once && returnTo) {
    const onDone = e => {
      if (e.action !== next) return;
      d.mixer.removeEventListener('finished', onDone);
      d.oneShot = false;
      if (d.current === next) playClip(holder, returnTo, { fade });
    };
    d.mixer.addEventListener('finished', onDone);
  }
  return true;
}

/** Find a bone/node by name (e.g. Head) in a loaded character so we can nod it while talking. */
export function findNode(root, re) {
  let found = null;
  root.traverse(o => { if (!found && re.test(o.name)) found = o; });
  return found;
}
