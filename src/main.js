import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { initModelLoader, slot, mixers, findNode, playClip } from './models.js';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';
import { XRHandModelFactory } from 'three/addons/webxr/XRHandModelFactory.js';
import './style.css';
import { measureTone, ensureMic } from './tone.js';
import { aiReady, characterTurn, guideHint, guideReply } from './ai.js';
import { createCritters } from './critters.js';
import { livingEyes, relaxedHands } from './eyes.js';
import { makeLiving } from './living.js';
import { Reflector } from 'three/addons/objects/Reflector.js';

/* =========================================================
   Safe Space HD — a seated, hands-first place to practice being human.
   HD build: no render or model budget. Every prop is a model slot
   (see src/models.js and public/models/README.md).
   ========================================================= */

const canvas = document.querySelector('#scene');
const startScreen = document.querySelector('#start-screen');
const enterVR = document.querySelector('#enter-vr');
const enterDesktop = document.querySelector('#enter-desktop');
const toast = document.querySelector('#toast');
const returningNote = document.querySelector('#returning');

/* ---------- persistence (on-device only) ---------- */
const SAVE_KEY = 'safespace.v1';
const defaultSave = { sessions: 0, insights: [], flowers: 0, mission: null, trust: { sami: 0, leo: 0 } };
function loadSave() {
  try { return { ...defaultSave, ...JSON.parse(localStorage.getItem(SAVE_KEY) || '{}') }; }
  catch { return { ...defaultSave }; }
}
function writeSave() { try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch { /* private mode */ } }
const save = loadSave();
save.trust = { ...defaultSave.trust, ...save.trust }; // older saves may predate a character
if (save.sessions > 0 && returningNote) {
  returningNote.textContent = `Welcome back. Session ${save.sessions + 1} · ${save.insights.length} insights · ${save.flowers} flowers in your garden`;
}

/* ---------- renderer / scene ---------- */
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
// HD: full native resolution, no foveation, real shadows, filmic tone mapping
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
renderer.xr.setFramebufferScaleFactor(1.5);
renderer.xr.setFoveation(0);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NeutralToneMapping; // Khronos PBR Neutral: keeps texture colours (skin, wood) true instead of washing them out
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
renderer.localClippingEnabled = true; // used to trim hanger hooks off jackets worn in the mirror
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
initModelLoader(renderer);

const scene = new THREE.Scene();
const skyColor = new THREE.Color(0xdde8f5);
scene.background = skyColor;
const envFog = new THREE.Fog(0xdde8f5, 30, 240);
// image-based lighting so PBR textures from Meshy look right
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.6;
scene.fog = envFog;

const camera = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.05, 900);
camera.position.set(0, 1.2, 0);
scene.add(camera);

const hemi = new THREE.HemisphereLight(0xfff1dc, 0x8a7d72, 1.3); // warm sky, warm ground bounce
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffd6a0, 2.0); // late-afternoon golden sunlight
sun.position.set(24, 17, 20); // low, from behind-right: long soft shadows, warm light on faces (far enough for the shadow camera)
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.camera.left = -26; sun.shadow.camera.right = 26;
sun.shadow.camera.top = 26; sun.shadow.camera.bottom = -26;
sun.shadow.camera.far = 90;
sun.shadow.bias = -0.0003; sun.shadow.normalBias = 0.02;
scene.add(sun);

/* ---------- helpers ---------- */
const mat = (color, rough = 0.85) => new THREE.MeshStandardMaterial({ color, roughness: rough });
function box(w, h, d, color, x, y, z, parent) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color));
  m.castShadow = m.receiveShadow = true;
  m.position.set(x, y, z); parent.add(m); return m;
}
// A prop holder: a group at (x, y, z) whose primitive fallback gets swapped for models/<name>.glb
function prop(name, parent, x, y, z, rotY = 0, opts = {}) {
  const g = new THREE.Group();
  g.name = name; g.position.set(x, y, z); g.rotation.y = rotY;
  parent.add(g);
  queueMicrotask(() => slot(g, name, opts));
  return g;
}

/* ---------- park layout: the bench faces the user (seated at the origin) ---------- */
// rotation.y that turns an object at (x, z) to face the user at the origin
const faceUser = (x, z) => Math.atan2(-x, -z);
const BENCH = { x: 0.82, z: -2.15 }; // about 2.3 m away: a natural, comfortable talking distance
BENCH.rot = faceUser(BENCH.x, BENCH.z);
// world position of a point given in the bench's own frame (x along the seat, z toward the front)
function onBench(lx, lz) {
  const c = Math.cos(BENCH.rot), s = Math.sin(BENCH.rot);
  return [BENCH.x + lx * c + lz * s, BENCH.z - lx * s + lz * c];
}

/* ---------- environments ---------- */
const office = new THREE.Group();
const park = new THREE.Group();
const calm = new THREE.Group();
scene.add(office, park, calm);

// Office — a light Scandinavian therapy room: oak floor, greige plaster, a window onto the garden.
// Every piece is a model slot (models/<name>.glb); the primitives are only the fallback.
const ROOM_TEX = `${import.meta.env.BASE_URL}textures/`;
function roomTex(file, rx, ry) {
  const t = new THREE.TextureLoader().load(ROOM_TEX + file);
  t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry);
  t.anisotropy = renderer.capabilities.getMaxAnisotropy(); return t;
}
/** A soft, slightly out-of-focus garden seen through the window (like a photo focused on the room). */
function windowView() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 1024; const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, 640);
  sky.addColorStop(0, '#9cc3e6'); sky.addColorStop(0.55, '#d4e6f3'); sky.addColorStop(1, '#f6ead6');
  g.fillStyle = sky; g.fillRect(0, 0, 1024, 1024);
  let s = 11; const r = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  g.filter = 'blur(10px)';
  // far hills and tree line
  g.fillStyle = '#9fb59a'; g.beginPath(); g.moveTo(0, 640);
  for (let x = 0; x <= 1024; x += 32) g.lineTo(x, 600 - Math.sin(x * 0.008) * 30 - r() * 14);
  g.lineTo(1024, 1024); g.lineTo(0, 1024); g.fill();
  const blob = (x, y, rad, col) => { g.fillStyle = col; g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill(); };
  for (let i = 0; i < 26; i++) { const x = r() * 1024, y = 560 + r() * 60; for (let k = 0; k < 5; k++) blob(x + (r() - 0.5) * 70, y - r() * 90, 30 + r() * 30, ['#6f8f62', '#7e9c6d', '#5e7f55'][k % 3]); }
  // cherry trees in bloom, nearer and bigger
  for (const [x, y] of [[180, 470], [820, 430]]) {
    g.fillStyle = '#6b5446'; g.fillRect(x - 10, y, 20, 260);
    for (let k = 0; k < 26; k++) blob(x + (r() - 0.5) * 300, y - 40 + (r() - 0.5) * 170, 40 + r() * 34, ['#f3c6d3', '#f7d7e0', '#e9b2c4', '#fbe6ec'][k % 4]);
  }
  // lawn and a hedge close to the glass
  g.fillStyle = '#8fae6e'; g.fillRect(0, 700, 1024, 324);
  for (let i = 0; i < 40; i++) blob(i * 28, 760 + r() * 20, 46 + r() * 16, ['#4f7340', '#5b7f48', '#46683a'][i % 3]);
  for (let i = 0; i < 30; i++) blob(r() * 1024, 820 + r() * 120, 10 + r() * 8, ['#f6e7a0', '#f2b8c9', '#ffffff'][i % 3]);
  g.filter = 'none';
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
{
  const room = new THREE.Group(); room.name = 'office_room'; office.add(room);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.MeshStandardMaterial({ map: roomTex('oak_floor.jpg', 5, 5), roughness: 0.5, color: 0xdcd2c6 }));
  floor.rotation.x = -Math.PI / 2; floor.position.z = -0.5; floor.receiveShadow = true; room.add(floor);
  const wallMat = new THREE.MeshStandardMaterial({ map: roomTex('plaster.jpg', 3.5, 1.25), roughness: 0.95, color: 0xfff7ee });
  const skirtMat = mat(0xf8f4ee, 0.55);
  // a wall as a shape (uv 0..1 like a plane), optionally with a rectangular hole [x0, y0, x1, y1] in its own frame
  const wallGeo = (w, h, hole) => {
    const sh = new THREE.Shape([[-w / 2, 0], [w / 2, 0], [w / 2, h], [-w / 2, h]].map(([a, b]) => new THREE.Vector2(a, b)));
    if (hole) sh.holes.push(new THREE.Path([[hole[0], hole[1]], [hole[0], hole[3]], [hole[2], hole[3]], [hole[2], hole[1]]].map(([a, b]) => new THREE.Vector2(a, b))));
    const g = new THREE.ShapeGeometry(sh), pa = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < pa.count; i++) uv.setXY(i, (pa.getX(i) + w / 2) / w, pa.getY(i) / h);
    return g;
  };
  const WIN_HOLE = [0.6, 0.88, 2.6, 2.84]; // the window opening (x from the room centre, y from the floor)
  for (const [w, x, z, ry, hole] of [[9, 0, -4, 0, WIN_HOLE], [9, -4.5, -0.5, Math.PI / 2], [9, 4.5, -0.5, -Math.PI / 2], [9, 0, 4, Math.PI]]) {
    const m = new THREE.Mesh(wallGeo(w, 3.2, hole), wallMat); m.position.set(x, 0, z); m.rotation.y = ry; m.receiveShadow = true; room.add(m);
    const sk = new THREE.Mesh(new THREE.BoxGeometry(w, 0.11, 0.025), skirtMat); sk.position.set(x, 0.055, z); sk.rotation.y = ry; sk.translateZ(0.012); room.add(sk);
  }
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), mat(0xfbf8f3, 1)); ceil.rotation.x = Math.PI / 2; ceil.position.set(0, 3.2, -0.5); room.add(ceil);

  // the window: the view is painted just in front of the wall, the Meshy frame + curtains sit over it
  // the reveal (wall thickness) around the opening, and a pane of glass with a faint sheen
  { const [x0, y0, x1, y1] = WIN_HOLE, D = 0.16, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    for (const [w, h, x, y] of [[x1 - x0 + 0.02, 0.02, cx, y0 - 0.01], [x1 - x0 + 0.02, 0.02, cx, y1 + 0.01], [0.02, y1 - y0, x0 - 0.01, cy], [0.02, y1 - y0, x1 + 0.01, cy]]) {
      const r = new THREE.Mesh(new THREE.BoxGeometry(w, h, D), wallMat); r.position.set(x, y, -4 - D / 2); r.receiveShadow = true; room.add(r);
    }
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.06, envMapIntensity: 1.5, depthWrite: false }));
    glass.position.set(cx, cy, -4.06); room.add(glass); }
  const win = prop('window', office, 1.6, 0.78, -3.97, 0, { width: 2.35, floor: true });
  box(2.4, 0.06, 0.08, 0xfff4e8, 0, 0.03, 0, win);
  {
    const out = new THREE.Group(); out.name = 'window_garden'; office.add(out);
    const G = -0.35; // the garden lies a step below the room
    const lawn = new THREE.Mesh(new THREE.PlaneGeometry(70, 46), new THREE.MeshStandardMaterial({ map: roomTex('grass.jpg', 26, 17), roughness: 0.95, color: 0xb9c4ab }));
    lawn.rotation.x = -Math.PI / 2; lawn.position.set(1.6, G, -27); lawn.receiveShadow = true; out.add(lawn);
    const at = (name, x, z, rot, opts) => prop(name, out, x, G, z, rot, opts);
    // turf right under the window so the grass has real blades
    for (let i = 0; i < 10; i++) at('grass_tile', -1.4 + (i % 5) * 1.0 + 0.5, -4.7 - Math.floor(i / 5) * 1.0, (i % 4) * Math.PI / 2, { width: 1.02, sink: 0.66, tint: 0x8f9e84 });
    at('flower_patch', 1.0, -5.3, 0.4, { width: 1.5 });
    at('flower_patch', 3.2, -5.6, 2.1, { width: 1.3 });
    at('bird_bath', 2.5, -6.4, 0.6, { height: 0.95 });
    at('bush', -0.6, -6.1, 1.2, { height: 1.05 });
    at('bush_2', 4.4, -5.4, 0.3, { height: 0.8 });
    for (const [n, x] of [['hedge', -1.8], ['hedge_2', 0.2], ['hedge_3', 2.2], ['hedge', 4.2], ['hedge_2', 6.2]]) at(n, x, -8.3, 0, { width: 2.05, scaleY: 1.85 });
    for (const [x, z] of [[-0.2, -5.0], [3.9, -4.8], [2.0, -7.4], [0.6, -7.6]]) at('grass_clump', x, z, x * 3, { height: 0.5 });
    at('cherry_1', -0.6, -10.5, 0.8, { height: 5.4 });
    at('cherry_2', 4.6, -12.5, 2.2, { height: 5.8 });
    at('oak_2', -5.5, -17, 1.1, { height: 10.5 });
    at('birch_1', 2.4, -18, 0.4, { height: 9.5 });
    at('birch_2', 8.5, -15.5, 1.9, { height: 9 });
    at('oak_3', 10, -23, 2.7, { height: 11 });
    at('cherry_far', -2, -26, 0, { height: 6, shadows: false });
    at('oak_far', 4, -34, 0, { height: 12, shadows: false });
    at('birch_far', -9, -30, 0, { height: 11, shadows: false });
  }

  const rug = prop('rug', office, 0.15, 0.004, -2.05, 0.2, { width: 2.7, scaleY: 0.25 });
  const rugMesh = new THREE.Mesh(new THREE.CircleGeometry(1.35, 48), mat(0xe9dfd2, 1));
  rugMesh.rotation.x = -Math.PI / 2; rugMesh.receiveShadow = true; rug.add(rugMesh);

  // the therapist's armchair, with a side table (vase + cup) at its elbow
  const chair = prop('therapist_chair', office, -2.2, 0, -3.15, 0.45, { height: 0.95 });
  box(0.8, 0.42, 0.75, 0xd9d2c6, 0, 0.21, 0.05, chair);
  box(0.8, 0.75, 0.15, 0xd9d2c6, 0, 0.6, -0.3, chair);
  prop('side_table', office, -3.05, 0, -2.55, 0.3, { height: 0.66 });

  // coffee table between you and the therapist: tea, tissues, a candle, a little succulent
  const table = prop('coffee_table', office, 0.15, 0, -2.45, 0.1, { width: 1.15 });
  box(1.0, 0.05, 0.6, 0xd9b88f, 0, 0.46, 0, table);
  const TOP = 1.15 * 0.809 / 1.902;
  const tea = prop('tea_mug', office, -0.18, TOP, -2.28, 2.6, { height: 0.105 });
  const teaMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.035, 0.09, 24), mat(0xf4efe6, 0.4)); teaMesh.position.y = 0.045; tea.add(teaMesh);
  prop('tissue_box', office, 0.38, TOP, -2.5, 0.35, { width: 0.24 });
  prop('candle', office, 0.02, TOP, -2.62, 0, { height: 0.085 });
  prop('succulent', office, -0.32, TOP, -2.62, 0.8, { height: 0.15 });

  // modern white shelf against the back wall, a snake plant in the gap, a clock above
  const shelf = prop('bookshelf', office, -3.25, 0, -3.78, 0, { height: 1.95 });
  box(1.2, 1.95, 0.35, 0xeeeae4, 0, 0.98, 0, shelf);
  prop('nook_shelf', office, -0.25, 0, -3.76, 0, { height: 1.72 });          // cream shelves with books, plants and keepsakes
  prop('snake_plant', office, -4.12, 0, -3.62, 0.4, { height: 0.85 });        // in the corner beside the white shelf
  prop('snake_plant', office, 0.38, 0, -3.66, 2.0, { height: 0.7 });
  prop('wall_clock', office, -0.25, 2.2, -3.975, 0, { width: 0.4 });

  // window-side corner: the planter of insights sits under the sill (see the garden below), a fiddle-leaf fig beside it
  const plant = prop('office_plant', office, 3.55, 0, -3.45, -0.4, { height: 1.5 });
  box(0.35, 0.4, 0.35, 0xc7774f, 0, 0.2, 0, plant);

  // lounge on the right: sage sofa, knit pouf, the old steamer trunk as an end table (diffuser + notebooks), floor lamp
  prop('couch', office, 3.6, 0, -0.6, -Math.PI / 2, { width: 2.05 });
  prop('ottoman', office, 2.6, 0, -0.35, 0.3, { width: 0.55 });
  prop('trunk', office, 3.75, 0, -2.25, -Math.PI / 2, { width: 0.78 });
  const TRUNK_TOP = 0.78 * 1.366 / 1.9;
  prop('diffuser', office, 3.68, TRUNK_TOP, -2.1, 0, { height: 0.2 });
  prop('notebooks', office, 3.8, TRUNK_TOP, -2.42, 0.4, { width: 0.26 });
  prop('floor_lamp', office, 4.08, 0, -2.95, 0, { height: 1.62 });
  prop('wall_art', office, 4.47, 1.15, -0.6, -Math.PI / 2, { width: 1.3 });   // above the sofa
  // the therapist's framed qualifications, above the wardrobe rail
  for (const [z, title, sub] of [[-1.75, 'Doctor of Clinical Psychology', 'Northbridge University'], [-0.95, 'Registered Psychologist', 'Board of Psychological Practice'], [-2.45, 'Certificate in CBT & Social Anxiety', 'Institute of Cognitive Therapy']]) {
    const c = document.createElement('canvas'); c.width = 512; c.height = 384; const g = c.getContext('2d');
    g.fillStyle = '#fbf8f1'; g.fillRect(0, 0, 512, 384); g.strokeStyle = '#c9b48a'; g.lineWidth = 6; g.strokeRect(22, 22, 468, 340);
    g.fillStyle = '#5a4a32'; g.textAlign = 'center'; g.font = `italic 26px Georgia, serif`; g.fillText('This certifies that', 256, 110);
    g.font = `bold 30px Georgia, serif`; g.fillText(title, 256, 175, 440); g.font = `22px Georgia, serif`; g.fillText(sub, 256, 225, 440);
    g.fillStyle = '#b8402f'; g.beginPath(); g.arc(256, 300, 26, 0, Math.PI * 2); g.fill();
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const frame = new THREE.Group(); frame.position.set(-4.47, 2.28, z); frame.rotation.y = Math.PI / 2; office.add(frame);
    const fb = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.36, 0.025), mat(0x3b2a1e, 0.45)); fb.castShadow = true; frame.add(fb);
    const pic = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.3), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 })); pic.position.z = 0.0135; frame.add(pic);
  }
  // a paper pendant lamp over the coffee table: soft warm light for the room only
  { const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.42, 6), mat(0x222222, 0.6)); cord.position.set(0.15, 2.99, -2.3); office.add(cord);
    const shade = new THREE.Mesh(new THREE.SphereGeometry(0.2, 32, 20), new THREE.MeshStandardMaterial({ color: 0xfff4e0, emissive: 0xffd9a0, emissiveIntensity: 0.6, roughness: 0.9 }));
    shade.scale.y = 0.9; shade.position.set(0.15, 2.62, -2.3); office.add(shade);
    const glow = new THREE.PointLight(0xffd6a0, 6, 6, 1.6); glow.position.set(0.15, 2.4, -2.3); office.add(glow); }
}

// Biscuit, the therapy dog: stands by the therapist's chair, breathes, wags, glances at you
const therapyDog = new THREE.Group(); therapyDog.position.set(-0.6, 0, -2.0); therapyDog.rotation.y = faceUser(-0.6, -2.0) - 0.5; office.add(therapyDog);
slot(therapyDog, 'therapy_dog', { height: 0.55, onLoad: m => critters.idleDog(m) });
const DOG_YAW = therapyDog.rotation.y;
function updateTherapyDog(t) { // looks between you and the therapist, settling for a few seconds each time
  therapyDog.rotation.y = DOG_YAW + (Math.sin(t * 0.23) > 0.3 ? 0.45 : 0) * Math.min(1, Math.abs(Math.sin(t * 0.23)) * 2);
  therapyDog.position.y = Math.sin(t * 2.4) * 0.002;
}

// Garden of insights (grows on the office windowsill / floor)
const garden = new THREE.Group();
garden.position.set(1.6, 0, -3.5);
office.add(garden);
const planter = prop('planter', garden, 0, 0, 0, 0, { width: 1.9 });
box(1.9, 0.38, 0.6, 0xc49a6c, 0, 0.19, 0, planter);
const flowerColors = [0xf28fad, 0xf7c548, 0x9b8cf2, 0x6fc3df, 0xf29e6b, 0xffffff];
function addFlowerMesh(i) {
  const g = new THREE.Group();
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.35), mat(0x3f8f4f));
  stem.position.y = 0.175; g.add(stem);
  const c = flowerColors[i % flowerColors.length];
  for (let p = 0; p < 5; p++) {
    const petal = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), mat(c, 0.6));
    const a = (p / 5) * Math.PI * 2;
    petal.position.set(Math.cos(a) * 0.05, 0.36, Math.sin(a) * 0.05); g.add(petal);
  }
  const center = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), mat(0xffd34d, 0.5));
  center.position.y = 0.37; g.add(center);
  g.position.set(-0.74 + (i % 9) * 0.185 + (Math.floor(i / 9) % 2) * 0.09, 0.35, (Math.floor(i / 9) % 3) * 0.15 - 0.15); // rows across the planter's soil
  g.scale.setScalar(0.001);
  g.userData.grow = 0;
  garden.add(g);
  // models/flower_1.glb ... flower_6.glb for variety, else models/flower.glb
  const fo = { height: 0.46, rotationY: i * 1.3 };
  slot(g, `flower_${(i % 6) + 1}`, fo).then(m => { if (!m) slot(g, 'flower', fo); });
  return g;
}
for (let i = 0; i < save.flowers; i++) { const f = addFlowerMesh(i); f.scale.setScalar(1); f.userData.grow = 1; }

// Park — a round sandstone plaza with the bench, ringed by granite edging and 3D turf, two winding
// paths, a hedge-and-flower "garden room" behind the bench, a pond with stepping stones and a
// bird bath, cherry, oak and birch groves, and a far ring of lighter trees on the horizon.
buildPark();
const critters = createCritters(park);
function buildPark() {
  const TEX = `${import.meta.env.BASE_URL}textures/`;
  const texLoader = new THREE.TextureLoader();
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const tex = (file, repeat = 1) => {
    const t = texLoader.load(TEX + file);
    t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat); t.anisotropy = maxAniso; return t;
  };
  // polar placement: deg 0 = straight ahead of the user (-z), positive = to the right
  const P = (deg, r) => [r * Math.sin(deg * Math.PI / 180), -r * Math.cos(deg * Math.PI / 180)];
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const place = (name, x, z, rot, opts, y = 0) => prop(name, park, x, y, z, rot, opts);

  /* ---- ground: lawn with large-scale colour variation so the tiling isn't visible ---- */
  const lawnMat = new THREE.MeshStandardMaterial({ map: tex('grass.jpg', 1), roughness: 0.95, color: 0xb9c4ab });
  lawnMat.onBeforeCompile = s => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `
      vec4 g1 = texture2D(map, vMapUv);
      vec4 g2 = texture2D(map, vMapUv * 0.137 + 0.31);
      float patchy = smoothstep(0.25, 0.65, dot(g2.rgb, vec3(0.33)));
      vec4 gc = mix(g1, g1 * vec4(1.1, 1.05, 0.8, 1.0), patchy) * mix(0.86, 1.05, patchy);
      gc.rgb = mix(vec3(dot(gc.rgb, vec3(0.3, 0.59, 0.11))), gc.rgb, 0.78); // a touch less saturated than the raw texture
      diffuseColor *= gc;`);
  };
  const lawn = new THREE.Mesh(new THREE.CircleGeometry(120, 96), lawnMat);
  lawn.geometry.attributes.uv.array.forEach((v, i, a) => { a[i] = v * 240 / 2.6; }); // one tile ≈ 2.6 m
  lawn.rotation.x = -Math.PI / 2; lawn.receiveShadow = true; park.add(lawn);

  // a flat decal on the lawn (paths, plaza, soil under trees). layer → polygon offset so they never flicker
  const decal = (geo, material, layer) => {
    material.polygonOffset = true; material.polygonOffsetFactor = -layer; material.polygonOffsetUnits = -layer * 4;
    const m = new THREE.Mesh(geo, material); m.receiveShadow = true; m.renderOrder = layer;
    m.position.y = 0.004 * layer; park.add(m); return m;
  };

  /* ---- the plaza the user and the bench are on ---- */
  const PLAZA_R = 3.45;
  const plazaGeo = new THREE.CircleGeometry(PLAZA_R, 72); plazaGeo.rotateX(-Math.PI / 2);
  plazaGeo.attributes.uv.array.forEach((v, i, a) => { a[i] = v * PLAZA_R * 2 / 2.2; });
  // soften the paver texture: about half its saturation, nudged toward a pale, warm limestone
  const softStone = m => { m.onBeforeCompile = sh => { sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', `
      vec4 tc = texture2D(map, vMapUv);
      float l = dot(tc.rgb, vec3(0.3, 0.59, 0.11));
      tc.rgb = mix(vec3(l) * vec3(1.05, 1.0, 0.9), tc.rgb, 0.42);
      diffuseColor *= tc;`); }; return m; };
  decal(plazaGeo, softStone(new THREE.MeshStandardMaterial({ map: tex('path.jpg'), roughness: 0.9, color: 0xf4f0ea })), 3);

  /* ---- winding paths (ribbons of the paver texture along a curve) ---- */
  const pathMat = softStone(new THREE.MeshStandardMaterial({ map: tex('path.jpg'), roughness: 0.9, color: 0xf4f0ea }));
  const PATH_W = 2.0;
  const paths = [
    [[0, 0], [-2.3, -3.3], [-4, -8], [-3.6, -13], [-5.8, -19], [-8.6, -26], [-10, -34], [-9, -48]], // ahead-left, under the big oak
    [[0, 0], [0, 4], [1.5, 9], [0.4, 15], [2.8, 22], [4, 32], [2, 46]]                            // behind you
  ].map(pts => new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal'));
  for (const curve of paths) {
    const n = 220, L = curve.getLength(), pos = [], uv = [], idx = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n, p = curve.getPointAt(u), t = curve.getTangentAt(u), side = new THREE.Vector3(-t.z, 0, t.x);
      for (const s of [-1, 1]) {
        pos.push(p.x + side.x * s * PATH_W / 2, 0, p.z + side.z * s * PATH_W / 2);
        uv.push((s + 1) / 2 * PATH_W / 2.2, u * L / 2.2);
      }
      if (i < n) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    g.setIndex(idx); // (left, right, next-left) winds counter-clockwise seen from above, so it faces up
    decal(g, pathMat, 2);
  }
  const distToPaths = (x, z) => {
    let best = Infinity;
    for (const c of paths) for (let i = 0; i <= 160; i++) { const p = c.getPointAt(i / 160); best = Math.min(best, Math.hypot(p.x - x, p.z - z)); }
    return best;
  };

  // granite edging: along both sides of each path, and around the plaza (gaps where paths leave)
  const edgeRot = (tx, tz) => Math.atan2(-tz, tx);
  let edgeN = 0;
  for (const c of paths) {
    const L = c.getLength();
    for (let s = 4.2; s < Math.min(L, 24); s += 2.02) {
      const u = (s + 1) / L, p = c.getPointAt(u), t = c.getTangentAt(u);
      for (const side of [-1, 1]) {
        const x = p.x - t.z * side * (PATH_W / 2 + 0.07), z = p.z + t.x * side * (PATH_W / 2 + 0.07);
        place(edgeN++ % 2 ? 'path_edge_2' : 'path_edge', x, z, edgeRot(t.x, t.z), { width: 2.0 });
      }
    }
  }
  const EXITS = [[-35, 24], [180, 24], [88, 13], [21, 0]]; // [angle, half-gap°] — paths and the stepping stones
  const inGap = (deg, extra = 0) => EXITS.some(([a, h]) => h && Math.abs(((deg - a + 540) % 360) - 180) < h + extra);
  for (let deg = 0; deg < 360; deg += 360 / 11) {
    if (inGap(deg)) continue;
    const [x, z] = P(deg, PLAZA_R + 0.07);
    place(edgeN++ % 2 ? 'path_edge_2' : 'path_edge', x, z, faceUser(x, z), { width: 1.96 });
  }

  /* ---- 3D turf ring just outside the edging: real grass blades at your feet ---- */
  const TILE_SKIP = [[-35, 22], [180, 22], [88, 12], [21, 15], [64, 20]]; // [64]: the pond
  for (let deg = 0; deg < 360; deg += 360 / 26) {
    if (TILE_SKIP.some(([a, h]) => Math.abs(((deg - a + 540) % 360) - 180) < h)) continue;
    for (const r of [4.15, 5.12]) {
      if (r > 5 && deg > -5 && deg < 50) continue; // hedge stands there
      const [x, z] = P(deg + (r > 5 ? 7 : 0), r);
      place('grass_tile', x, z, faceUser(x, z) + Math.floor(rnd() * 4) * Math.PI / 2, { width: 1.02, sink: 0.66, tint: 0x8f9e84 });
    }
  }

  /* ---- the garden room behind the bench ---- */
  [['hedge', 0], ['hedge_2', 21], ['hedge_3', 42]].forEach(([n, a]) => { const [x, z] = P(a, 5.75); place(n, x, z, faceUser(x, z), { width: 2.05, scaleY: 1.85 }); }); // Meshy made them low; stretch to a 1.3 m garden hedge
  for (const [n, a, r, w] of [['flower_patch', 21, 4.5, 1.7], ['flower_patch', -64, 5.3, 1.6], ['flower_patch', 150, 5.1, 1.6], ['flower_patch', 210, 5.1, 1.6], ['flower_patch', 121, 7.7, 1.5]]) {
    const [x, z] = P(a, r); place(n, x, z, faceUser(x, z), { width: w });
  }
  for (const [a, r] of [[-17, 5.4], [104, 6.4], [-72, 6.4], [132, 6.2], [232, 5.4], [255, 7]]) { const [x, z] = P(a, r); place('bush', x, z, rnd() * 6, { height: 1.0 + rnd() * 0.25 }); }
  for (const [a, r] of [[-56, 4.05], [-14, 4.05], [161, 4.05], [199, 4.05]]) { const [x, z] = P(a, r); place('bush_2', x, z, rnd() * 6, { height: 0.75 }); }

  /* ---- lamps, bin ---- */
  for (const [n, a, r] of [['park_lamp', 52, 3.85], ['park_lamp_2', -58, 3.95], ['park_lamp', 160, 3.95]]) { const [x, z] = P(a, r); place(n, x, z, faceUser(x, z), { height: 3.3 }); }
  for (const [c, s, side, n] of [[0, 12, 1, 'park_lamp_2'], [1, 12, -1, 'park_lamp_2'], [0, 8, 1, 'trash_bin']]) {
    const L = paths[c].getLength(), p = paths[c].getPointAt(s / L), t = paths[c].getTangentAt(s / L);
    const x = p.x - t.z * side * (PATH_W / 2 + 0.55), z = p.z + t.x * side * (PATH_W / 2 + 0.55);
    place(n, x, z, Math.atan2(t.z * side, -t.x * side) , n === 'trash_bin' ? { height: 0.92 } : { height: 3.3 });
  }

  /* ---- pond, stepping stones, rocks, bird bath ---- */
  const pondC = P(68, 6.5); // front-right, just past the plaza: in view while you talk on the bench
  place('pond', pondC[0], pondC[1], -0.3, { width: 4.3 });
  { const [x, z] = P(88, 4.95); place('stepping_stones', x, z, faceUser(x, z) + Math.PI / 2, { width: 2.6 }); }
  for (let i = 0; i < 7; i++) {
    const a = -1.4 + i * 0.75 + rnd() * 0.3, r = 2.5 + rnd() * 0.4;
    place('rock', pondC[0] + Math.cos(a) * r * 1.05, pondC[1] + Math.sin(a) * r * 0.75, rnd() * 6, { width: 0.35 + rnd() * 0.5 });
  }
  { const [x, z] = P(50, 2.95); place('bird_bath', x, z, faceUser(x, z), { height: 0.95 }); } // right beside the bench, so the robin is easy to see

  /* ---- rustic fence along the far side of the path ahead ---- */
  {
    const c = paths[0], L = c.getLength();
    for (let s = 9; s < 23; s += 2.0) {
      const p = c.getPointAt(s / L), t = c.getTangentAt(s / L);
      place('fence', p.x + t.z * 2.4, p.z - t.x * 2.4, edgeRot(t.x, t.z), { width: 2.0 });
    }
  }

  /* ---- trees: name, angle, distance, height. Soil is mulched under the near ones ---- */
  const soilMats = ['soil.jpg', 'soil_2.jpg', 'soil_3.jpg', 'soil_4.jpg'].map(f => {
    const c = document.createElement('canvas'); c.width = c.height = 128;
    const g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 20, 64, 64, 64);
    gr.addColorStop(0, '#fff'); gr.addColorStop(0.7, '#fff'); gr.addColorStop(1, '#000');
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    return new THREE.MeshStandardMaterial({ map: tex(f, 2), alphaMap: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, roughness: 1 });
  });
  const TREES = [
    ['cherry_1', 5, 8.3, 5.2], ['cherry_2', 42, 8.9, 5.6], ['cherry_2', -100, 9.2, 5.0], ['cherry_1', 235, 8.2, 4.8],
    ['tree', -4, 16, 10], ['oak_2', 68, 15, 10.5], ['oak_3', -76, 11.5, 10], ['oak_2', 150, 13.5, 11], ['oak_3', 215, 12.5, 10.5], ['oak_3', 115, 18.5, 11.5],
    ['birch_1', -48, 17.5, 9.5], ['birch_2', -44, 19.6, 8.8], ['birch_1', -52, 20.8, 10],
    ['birch_2', 95, 21.5, 9.2], ['birch_1', 100, 23, 8.6], ['birch_2', 196, 15.5, 9.4], ['birch_1', 202, 17, 8.4]
  ];
  TREES.forEach(([n, a, r, h], i) => {
    const [x, z] = P(a, r);
    place(n, x, z, rnd() * Math.PI * 2, { height: h });
    const rr = n.startsWith('birch') ? 1.3 : n.startsWith('cherry') ? 1.8 : 2.6;
    const soil = decal(new THREE.CircleGeometry(rr, 40).rotateX(-Math.PI / 2), soilMats[i % 4], 1);
    soil.position.x = x; soil.position.z = z;
    for (let k = 0; k < 2; k++) { const b = rnd() * 6.28; place('grass_clump', x + Math.cos(b) * rr * 0.95, z + Math.sin(b) * rr * 0.95, rnd() * 6, { height: 0.45 + rnd() * 0.2 }); }
  });

  /* ---- grass clumps: pond rim, hedge foot, lawn ---- */
  for (let i = 0; i < 9; i++) { const a = rnd() * 6.28, r = 2.35 + rnd() * 0.5; place('grass_clump', pondC[0] + Math.cos(a) * r, pondC[1] + Math.sin(a) * r * 0.72, rnd() * 6, { height: 0.5 + rnd() * 0.3 }); }
  for (const a of [-6, 8, 30, 50]) { const [x, z] = P(a, 6.35); place('grass_clump', x, z, rnd() * 6, { height: 0.55 }); }
  for (let placed = 0, tries = 0; placed < 16 && tries < 400; tries++) {
    const a = rnd() * 360, r = 6.5 + rnd() * 12, [x, z] = P(a, r);
    if (distToPaths(x, z) < 1.8 || Math.hypot(x - pondC[0], z - pondC[1]) < 3.2) continue;
    if (TREES.some(([, ta, tr]) => { const [tx, tz] = P(ta, tr); return Math.hypot(tx - x, tz - z) < 1.6; })) continue;
    place('grass_clump', x, z, rnd() * 6, { height: 0.4 + rnd() * 0.3 }); placed++;
  }

  /* ---- horizon: a far ring of light-weight trees so the park never ends in a hard edge ---- */
  const FAR = ['oak_far', 'birch_far', 'cherry_far', 'birch_far', 'oak_far', 'birch_far'];
  for (let i = 0; i < 30; i++) {
    const a = i * 12 + rnd() * 8, r = 32 + rnd() * 12, [x, z] = P(a, r);
    if (distToPaths(x, z) < 3) continue;
    const n = FAR[i % FAR.length];
    place(n, x, z, rnd() * 6, { height: n === 'cherry_far' ? 6 : 10 + rnd() * 4, shadows: false });
  }
  // a second, denser belt further out: reads as woodland at the edge of the park
  const BELT = ['birch_far', 'oak_far', 'birch_far', 'cherry_far', 'birch_far'];
  for (let i = 0; i < 44; i++) {
    const a = i * (360 / 44) + rnd() * 5, r = 54 + rnd() * 20, [x, z] = P(a, r);
    if (distToPaths(x, z) < 4) continue;
    const n = BELT[i % BELT.length];
    place(n, x, z, rnd() * 6, { height: n === 'cherry_far' ? 7 : 12 + rnd() * 6, shadows: false });
  }
  // soft rolling hills on the horizon, hazed by the fog
  {
    const seg = 256, pos = [], idx = [], hill = a => 9 + 6 * Math.sin(a * 3 + 1) + 4 * Math.sin(a * 7 + 2.3) + 2.5 * Math.sin(a * 13 + 0.7);
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2, c = Math.cos(a), s2 = Math.sin(a);
      pos.push(c * 170, -1, s2 * 170, c * 185, hill(a), s2 * 185);
      if (i < seg) { const k = i * 2; idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    park.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x5d7d58, roughness: 1, side: THREE.DoubleSide })));
  }

  /* ---- sky dome (follows the weather colour at the horizon) ---- */
  const sky = new THREE.Mesh(new THREE.SphereGeometry(400, 32, 16), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { horizon: { value: skyColor }, zenith: { value: new THREE.Color(0x6a9fd6) }, sunDir: { value: sun.position.clone().normalize() }, overcast: { value: 0 } },
    vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform vec3 horizon; uniform vec3 zenith; uniform vec3 sunDir; uniform float overcast; varying vec3 vP;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
      float fbm(vec2 p){ float v = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; } return v; }
      void main(){
        vec3 d = normalize(vP); float h = clamp(d.y, 0.0, 1.0);
        vec3 col = mix(horizon * vec3(1.05, 1.0, 0.93), zenith, pow(h, 0.5));
        float sd = max(dot(d, normalize(sunDir)), 0.0);
        col = mix(col, vec3(0.62, 0.66, 0.71) * (0.85 + 0.15 * h), overcast * 0.85);
        col += vec3(1.0, 0.78, 0.5) * (pow(sd, 6.0) * 0.28 + pow(sd, 400.0) * 1.2) * (1.0 - overcast);
        vec2 uv = d.xz / (d.y + 0.12) * 1.4;
        float c = smoothstep(0.52 - 0.35 * overcast, 0.8 - 0.2 * overcast, fbm(uv + vec2(3.0, 1.0))) * smoothstep(0.03, 0.22, d.y);
        vec3 cloud = mix(vec3(0.97, 0.95, 0.93), vec3(1.0, 0.88, 0.74), pow(sd, 3.0));
        cloud *= mix(0.86, 1.0, fbm(uv * 2.0 + 7.0));
        cloud = mix(cloud, vec3(0.55, 0.58, 0.63) * mix(0.8, 1.05, fbm(uv * 1.5 + 2.0)), overcast); // grey rain clouds
        gl_FragColor = vec4(mix(col, cloud, c * 0.9), 1.0);
      }`
  }));
  sky.renderOrder = -10; park.add(sky); park.userData.sky = sky;

  // park bench, turned to face the user so whoever sits on it is talking to you
  const bench = prop('bench', park, BENCH.x, 0, BENCH.z, BENCH.rot, { width: 1.9 });
  box(2.4, 0.08, 0.5, 0x8a5a3b, 0, 0.45, 0, bench);
  box(2.4, 0.4, 0.06, 0x8a5a3b, 0, 0.75, -0.25, bench);
  for (const x of [-1.05, 1.05]) box(0.08, 0.45, 0.45, 0x3d3d45, x, 0.22, 0, bench);
}

// Calm Corner — a still lake at dusk. You sit on a little meditation deck; lotus flowers drift,
// paper lanterns rise slowly into a lilac sky, a bamboo chime moves in the breeze, and far away
// a blossoming island floats. Nothing asks anything of you.
const calmLive = [];
{
  // sky: a soft gradient dome (deep blue overhead -> lilac -> peach at the horizon)
  const dome = new THREE.Mesh(new THREE.SphereGeometry(70, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, fog: false, depthWrite: false,
    uniforms: { top: { value: new THREE.Color(0x2c3566) }, mid: { value: new THREE.Color(0x9c8fc0) }, low: { value: new THREE.Color(0xf3c3b3) } },
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 top, mid, low; varying vec3 vP;
      void main(){ float h = max(vP.y, 0.0);
        vec3 c = mix(low, mid, smoothstep(0.0, 0.22, h)); c = mix(c, top, smoothstep(0.22, 0.85, h));
        gl_FragColor = vec4(c, 1.0); }`
  }));
  dome.renderOrder = -1; calm.add(dome);
  // a few early stars, high up only
  const starGeo = new THREE.BufferGeometry(), sp = [];
  for (let i = 0; i < 160; i++) { const a = Math.random() * 6.283, e = 0.55 + Math.random() * 0.95; sp.push(Math.cos(a) * Math.cos(e) * 60, Math.sin(e) * 60, Math.sin(a) * Math.cos(e) * 60); }
  starGeo.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  calm.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.18, fog: false, transparent: true, opacity: 0.8 })));

  // water: the pastel lake texture, drifting very slowly
  const wt = roomTex('calm_water.jpg', 14, 14);
  const water = new THREE.Mesh(new THREE.CircleGeometry(60, 96), new THREE.MeshStandardMaterial({ map: wt, roughness: 0.12, metalness: 0.0, envMapIntensity: 1.4 }));
  water.rotation.x = -Math.PI / 2; water.receiveShadow = true; calm.add(water);
  calmLive.push(dt => { wt.offset.x += dt * 0.0035; wt.offset.y += dt * 0.0012; });

  // warm candle light on the props near you, flickering a little
  const glow = new THREE.PointLight(0xffc89a, 6, 9, 1.6); glow.position.set(0.9, 1.0, -1.1); calm.add(glow);
  calmLive.push((dt, t) => { glow.intensity = 5.5 + Math.sin(t * 7.3) * 0.4 + Math.sin(t * 13.1) * 0.25; });

  /** Something floating on the lake: it bobs and rocks a little, each with its own rhythm. */
  const floaty = (g, amp = 0.025, rock = 0.02) => {
    const ph = Math.random() * 6.28, y0 = g.position.y;
    calmLive.push((dt, t) => { g.position.y = y0 + Math.sin(t * 0.9 + ph) * amp; g.rotation.x = Math.sin(t * 0.7 + ph) * rock; g.rotation.z = Math.cos(t * 0.8 + ph) * rock; });
    return g;
  };

  // your meditation deck: you sit right on it
  floaty(prop('calm_deck', calm, 0, -0.06, 0.15, Math.PI * 0.75, { width: 2.3 }), 0.012, 0.006);
  // candles at the deck's front edge
  prop('calm_candles', calm, 0.9, 0.0, -1.1, 0.4, { height: 0.34 });
  // two zen trays floating beside you
  floaty(prop('calm_zen', calm, -2.1, -0.05, -1.7, 0.45, { width: 1.35 }));
  floaty(prop('calm_zen_2', calm, 2.5, -0.05, -2.3, -0.6, { width: 1.2 }));
  // bonsai on a flat river stone to the right
  {
    const st = new THREE.Group(); st.position.set(2.3, 0, 0.3); calm.add(st);
    const rock = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 0.3, 28), new THREE.MeshStandardMaterial({ color: 0x6d6a66, roughness: 0.85 }));
    rock.scale.set(1, 1, 0.8); rock.position.y = 0.08; rock.castShadow = rock.receiveShadow = true; st.add(rock);
    prop('calm_bonsai', st, 0, 0.23, 0, -0.9, { height: 0.85 });
  }
  // stone cairns standing in the shallows
  prop('calm_cairn', calm, -3.1, -0.12, -3.4, 0.3, { height: 0.85 });
  prop('calm_cairn', calm, 4.6, -0.15, -6.5, 1.2, { height: 1.25 });
  prop('calm_cairn', calm, -1.6, -0.1, 1.9, 2.0, { height: 0.6 });
  // lotus flowers drifting around you
  for (const [x, z, w] of [[-1.3, -2.9, 0.75], [1.3, -3.6, 0.6], [-3.6, -1.0, 0.85], [3.4, -1.4, 0.7], [-0.4, -5.2, 0.9], [-5.2, -4.8, 1.0], [5.6, -3.6, 0.9], [2.0, 2.2, 0.7], [-2.7, 1.2, 0.6]]) {
    const g = floaty(prop('calm_lotus', calm, x, -0.02, z, Math.random() * 6.28, { width: w }), 0.012, 0.03);
    const drift = Math.random() * 6.28;
    calmLive.push((dt, t) => { g.rotation.y += dt * 0.02; g.position.x = x + Math.sin(t * 0.05 + drift) * 0.25; });
  }
  // a bamboo wind chime hanging from a slim post on your left; it sways and tinkles softly
  {
    const post = new THREE.Group(); post.position.set(-1.35, 0, -0.25); calm.add(post);
    const bamboo = new THREE.MeshStandardMaterial({ color: 0xb79a63, roughness: 0.6 });
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 2.35, 12), bamboo); pole.position.y = 1.1; pole.castShadow = true; post.add(pole);
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.55, 10), bamboo); arm.rotation.z = Math.PI / 2; arm.position.set(0.26, 2.2, 0); post.add(arm);
    const pivot = new THREE.Group(); pivot.position.set(0.48, 2.18, 0); post.add(pivot);
    const ch = prop('calm_chime', pivot, 0, -0.62, 0, 0, { height: 0.62 });
    let next = 3;
    calmLive.push((dt, t) => {
      pivot.rotation.z = Math.sin(t * 0.9) * 0.05 + Math.sin(t * 2.3) * 0.015; pivot.rotation.x = Math.sin(t * 0.7 + 1) * 0.04;
      ch.rotation.y = Math.sin(t * 0.35) * 0.4;
      if ((next -= dt) < 0) { next = 4 + Math.random() * 7; windChime(); }
    });
  }
  // the floating island, far ahead, turning very slowly
  {
    const isl = new THREE.Group(); isl.position.set(2.5, 5.5, -19); calm.add(isl);
    prop('calm_island', isl, 0, 0, 0, 0, { height: 7, floor: false });
    calmLive.push((dt, t) => { isl.position.y = 5.5 + Math.sin(t * 0.25) * 0.35; isl.rotation.y += dt * 0.012; });
  }
  // paper lanterns rising slowly from the lake (they glow; two carry a real light)
  for (let i = 0; i < 11; i++) {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4, r = 2.6 + i * 0.9 + Math.random() * 1.5;
    const g = new THREE.Group(); calm.add(g);
    const lp = prop('calm_lantern', g, 0, 0, 0, Math.random() * 6.28, { height: 0.5 + Math.random() * 0.22, floor: false, shadows: false,
      onLoad: m => m.traverse(o => { if (o.isMesh) { o.material = o.material.clone(); o.material.emissive = new THREE.Color(0xffa860); o.material.emissiveMap = o.material.map; o.material.emissiveIntensity = 1.1; } }) });
    if (i < 2) g.add(new THREE.PointLight(0xffb070, 1.6, 6, 2));
    const L = { x: Math.cos(a) * r, z: Math.sin(a) * r, y: 0.5 + Math.random() * 4.5, v: 0.05 + Math.random() * 0.06, ph: Math.random() * 6.28 };
    calmLive.push((dt, t) => {
      L.y += L.v * dt; if (L.y > 11) L.y = 0.3;
      g.position.set(L.x + Math.sin(t * 0.3 + L.ph) * 0.3, L.y, L.z + Math.cos(t * 0.27 + L.ph) * 0.3);
      lp.rotation.z = Math.sin(t * 0.8 + L.ph) * 0.06;
    });
  }
}
/** A soft bamboo chime: two or three hollow, woody notes from a pentatonic scale. */
function windChime() {
  if (!audioCtx || audioCtx.state !== 'running') return;
  const notes = [392, 440, 523, 587, 659, 784], n = 2 + Math.floor(Math.random() * 2);
  for (let i = 0; i < n; i++) {
    const t = audioCtx.currentTime + i * (0.18 + Math.random() * 0.25), f = notes[Math.floor(Math.random() * notes.length)];
    for (const [mul, vol] of [[1, 0.022], [2.76, 0.007]]) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = f * mul; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 1.6);
      o.connect(g).connect(audioCtx.destination); o.start(t); o.stop(t + 1.7);
    }
  }
}
function updateCalm(dt, t) { if (calm.visible) for (const f of calmLive) f(dt, t); }

// Breathing orb (used in breathing coach + calm corner)
const breathOrb = new THREE.Mesh(
  new THREE.SphereGeometry(0.16, 32, 24),
  new THREE.MeshStandardMaterial({ color: 0x9fc6ff, emissive: 0x4a6fb0, emissiveIntensity: 0.6, transparent: true, opacity: 0.85 })
);
breathOrb.visible = false;
scene.add(breathOrb);

// Emotion weather — soft rain when anxious: thin falling streaks around the viewer + a gentle rain sound
const rainCount = 3000, RAIN_BOX = 26, RAIN_TOP = 14, DROP_LEN = 0.42, WIND = 0.12;
const rainPos = new Float32Array(rainCount * 6), rainSpeed = new Float32Array(rainCount);
for (let i = 0; i < rainCount; i++) {
  const x = (Math.random() - 0.5) * RAIN_BOX, y = Math.random() * RAIN_TOP, z = (Math.random() - 0.5) * RAIN_BOX;
  rainPos.set([x, y, z, x - WIND * DROP_LEN, y - DROP_LEN, z], i * 6);
  rainSpeed[i] = 8 + Math.random() * 3;
}
const rainGeo = new THREE.BufferGeometry();
rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
const rain = new THREE.LineSegments(rainGeo, new THREE.LineBasicMaterial({ color: 0xd2dce8, transparent: true, opacity: 0, depthWrite: false }));
rain.frustumCulled = false; rain.visible = false; rain.userData.amount = 0;
scene.add(rain);

// rain sound: filtered noise, made in code (no audio file). Started on first rain, after a user click.
let rainAudio = null;
function rainSound() {
  if (rainAudio) return rainAudio;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const buf = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 500;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
    const gain = ctx.createGain(); gain.gain.value = 0;
    src.connect(hp).connect(lp).connect(gain).connect(ctx.destination); src.start();
    rainAudio = { ctx, gain };
  } catch { rainAudio = { ctx: null, gain: null }; }
  return rainAudio;
}

const weatherTargets = {
  calm: { sky: 0xcfe8ff, sun: 2.4, rain: false },
  nervous: { sky: 0xb8c2cf, sun: 1.0, rain: true },
  unsure: { sky: 0xd8dde8, sun: 1.6, rain: false },
  calmcorner: { sky: 0xd9b6c4, sun: 0.7, rain: false }
};
let weather = 'calm';
function setWeather(name) {
  weather = name;
  if (weatherTargets[name].rain) { rain.visible = true; rainSound().ctx?.resume(); }
}

/* ---------- characters ---------- */
function makeFigure({ skin, shirt, pants = 0x3b3f55, hair, hairStyle = 'short', seated = true }) {
  const g = new THREE.Group();
  const skinM = mat(skin, 0.7), shirtM = mat(shirt), pantsM = mat(pants), hairM = mat(hair, 0.9);
  const hipY = seated ? 0.5 : 0.95;
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.38, 6, 16), shirtM);
  torso.position.y = hipY + 0.32; g.add(torso);
  const head = new THREE.Group(); head.position.y = hipY + 0.82; g.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.13, 24, 16), skinM);
  skull.scale.set(0.92, 1.08, 0.95); head.add(skull);
  const hairMesh = new THREE.Mesh(new THREE.SphereGeometry(0.138, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.55), hairM);
  hairMesh.position.y = 0.02; hairMesh.rotation.x = -0.25; head.add(hairMesh);
  if (hairStyle === 'long') {
    const back = new THREE.Mesh(new THREE.CapsuleGeometry(0.12, 0.22, 4, 12), hairM);
    back.position.set(0, -0.1, -0.06); head.add(back);
  }
  const eyeM = mat(0x22252e, 0.4);
  for (const x of [-0.045, 0.045]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.016, 10, 8), eyeM);
    eye.position.set(x, 0.015, 0.118); head.add(eye);
  }
  const mouth = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.008, 0.01), mat(0x7a3b3b));
  mouth.position.set(0, -0.05, 0.12); head.add(mouth);
  for (const s of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.055, 0.42, 4, 10), shirtM);
    arm.position.set(s * 0.25, hipY + 0.3, 0.06); arm.rotation.x = -0.5; arm.rotation.z = s * 0.12; g.add(arm);
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.36, 4, 10), pantsM);
    if (seated) { thigh.rotation.x = Math.PI / 2; thigh.position.set(s * 0.1, hipY, 0.2); }
    else { thigh.position.set(s * 0.1, hipY - 0.45, 0); thigh.scale.y = 2; }
    g.add(thigh);
    if (seated) {
      const shin = new THREE.Mesh(new THREE.CapsuleGeometry(0.065, 0.36, 4, 10), pantsM);
      shin.position.set(s * 0.1, 0.25, 0.4); g.add(shin);
    }
  }
  g.userData = { head, mouth, talking: 0, mood: 0 };
  return g;
}

const sami = makeFigure({ skin: 0xd9a988, shirt: 0x8fb59a, hair: 0x3a2a20, hairStyle: 'short' });
// Sami sits on the right half of the bench, turned toward you (a 19-year-old design student)
{ const [x, z] = onBench(0.4, 0); sami.position.set(x, 0, z); sami.rotation.y = faceUser(x, z); }
park.add(sami);
const leo = makeFigure({ skin: 0x8d5a3f, shirt: 0x3e5c7a, pants: 0x2b2b2b, hair: 0x1b1b1b, seated: false });
// Leo stands at the right of the bench, off to the side of the dialogue panel, facing you
{ const [x, z] = onBench(0.3, 0.25); leo.position.set(x, 0, z); leo.rotation.y = faceUser(x, z); }
leo.visible = false;
park.add(leo);
// Character models: models/sami.glb (rigged, with a sitting clip), models/leo.glb, models/you.glb
// Rigged models are measured in their standing bind pose; a static (unrigged) seated mesh is shorter.
function characterSlot(ch, name, height, { seatedHeight, clip, lockRoot } = {}) {
  return slot(ch, name, {
    height: seatedHeight ? (gltf, rigged) => (rigged ? height : seatedHeight) : height,
    clip, lockRoot,
    onLoad: (model, gltf) => {
      ch.userData.head = findNode(model, /head/i) || null;
      ch.userData.headBase = ch.userData.head?.rotation.x || 0;
      ch.userData.mouth = null;
      // eye contact, blinks, lip sync and mood on the face: the shared living-character layer
      ch.userData.living = makeLiving(model, { viewer, clips: gltf.animations || [], talking: () => speakingChar === name,
        level: () => voiceLevel(clock.elapsedTime), mood: () => THREE.MathUtils.clamp(ch.userData.mood || 0, -1, 1) });
    }
  });
}
characterSlot(sami, 'sami', 1.78, { seatedHeight: 1.3, clip: 'Chair_Sit_Idle' });
characterSlot(leo, 'leo', 1.8, { clip: 'idle', lockRoot: true }); // models/leo.glb when it exists

/* Leo's Character Creator model comes in a standing pose with no sitting clip, so we pose his skeleton:
   each limb bone is turned (in world space) to point where a seated person's limb points, then his hips
   are lowered onto the bench seat. Works whatever the bones' local axes are. */
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _pa = new THREE.Vector3(), _pb = new THREE.Vector3();
function aimBone(bone, child, dir) {
  bone.updateWorldMatrix(true, true);
  const cur = child.getWorldPosition(_pb).sub(bone.getWorldPosition(_pa)).normalize();
  _qa.setFromUnitVectors(cur, dir.clone().normalize());          // world-space turn
  bone.getWorldQuaternion(_qb).premultiply(_qa);                   // new world rotation
  const parentQ = bone.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
  bone.quaternion.copy(parentQ.multiply(_qb));
  bone.updateWorldMatrix(false, true);
}
function sitLeo() {
  const model = leo.userData.model;
  if (!model) return;
  leo.userData.mixer?.stopAllAction();
  leo.rotation.y = BENCH.rot; leo.position.set(...(([x, z]) => [x, 0, z])(onBench(0, 0)));
  leo.updateMatrixWorld(true);
  const B = n => findNode(model, new RegExp('^CC_Base_' + n + '$'));
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(leo.getWorldQuaternion(new THREE.Quaternion()));
  const down = new THREE.Vector3(0, -1, 0);
  const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
  for (const s of ['L', 'R']) {
    const thigh = B(s + '_Thigh'), calf = B(s + '_Calf'), foot = B(s + '_Foot');
    const arm = B(s + '_Upperarm'), fore = B(s + '_Forearm'), hand = B(s + '_Hand');
    if (thigh && calf) aimBone(thigh, calf, fwd.clone().multiplyScalar(1).add(down.clone().multiplyScalar(0.12)));
    if (calf && foot) aimBone(calf, foot, down.clone().add(fwd.clone().multiplyScalar(0.12)));
    if (arm && fore) {
      const side = Math.sign(arm.getWorldPosition(_pa).sub(leo.getWorldPosition(_pb)).dot(right)) || 1;
      aimBone(arm, fore, down.clone().add(fwd.clone().multiplyScalar(0.35)).add(right.clone().multiplyScalar(0.12 * side)));
    }
    if (fore && hand) aimBone(fore, hand, fwd.clone().add(down.clone().multiplyScalar(0.35)));
  }
  // lower the hips onto the seat (ray-cast the bench, like Sami)
  const bench = park.getObjectByName('bench'), hip = B('Hip') || B('Pelvis');
  leo.updateMatrixWorld(true);
  if (hip) {
    const hp = hip.getWorldPosition(new THREE.Vector3());
    const [sx, sz] = onBench(0, -0.08);
    leo.position.x += sx - hp.x; leo.position.z += sz - hp.z;
    let seatY = 0.47;
    if (bench) {
      _ray.set(new THREE.Vector3(sx, 3, sz), down);
      const hit = _ray.intersectObject(bench, true).find(i => i.object.isMesh);
      if (hit) seatY = hit.point.y;
    }
    leo.position.y += seatY + 0.1 - hp.y;
  }
  leo.userData.seated = true;
}

// Sami's body language — clips baked into models/sami.glb (Meshy Animate)
const SAMI_CLIPS = {
  idle: 'Chair_Sit_Idle',              // listening, default loop
  talk: 'Sitting_Answering',           // while he is speaking
  nervous: 'Sit_Hands_on_Head',        // flustered (one-shot)
  relieved: 'Sit_Thumbs_Up',           // relaxes, agrees (one-shot)
  happy: 'Sitting_Clap'                // warmed up (one-shot)
};
/**
 * Seat an animated character on the bench: sample the sitting pose, find the hip bone, and move the
 * character so the hips rest on the real seat surface (ray-cast on whatever bench is loaded).
 * lx = position along the seat, lz = hip depth in the bench's frame (backrest is negative z).
 */
const _ray = new THREE.Raycaster(), _v = new THREE.Vector3();
function seatOnBench(ch, lx = 0.4, lz = -0.08) {
  const bench = park.getObjectByName('bench');
  const model = ch.userData.model;
  const hips = model && findNode(model, /hips/i);
  if (!bench || !hips || !ch.userData.mixer) return false;
  ch.rotation.y = BENCH.rot;                      // sit square on the bench (it already faces the user)
  model.position.y = ch.userData.baseY ??= model.position.y;
  ch.userData.mixer.update(0);
  ch.updateMatrixWorld(true);
  const h = bench.worldToLocal(hips.getWorldPosition(_v.set(0, 0, 0)));
  // move horizontally in the bench's frame
  const dx = lx - h.x, dz = lz - h.z, c = Math.cos(BENCH.rot), s = Math.sin(BENCH.rot);
  ch.position.x += dx * c + dz * s;
  ch.position.z += -dx * s + dz * c;
  // seat height: cast a ray straight down onto the bench at the hip position
  const top = bench.localToWorld(new THREE.Vector3(lx, 3, lz));
  _ray.set(top, new THREE.Vector3(0, -1, 0));
  const hit = _ray.intersectObject(bench, true).find(i => i.object.isMesh);
  if (hit) model.position.y += hit.point.y + 0.1 - hips.getWorldPosition(_v).y; // hip joint sits ~10 cm above the seat
  ch.userData.seatedOn = bench.userData.model || 'fallback';
  return true;
}

/** Play one of Sami's reactions once, then settle back into his idle/talking loop. */
function samiReact(name) {
  playClip(sami, SAMI_CLIPS[name], { once: true, returnTo: SAMI_CLIPS.idle, fade: 0.4 });
}
/** Story mood: -1 flustered, 0 neutral, 1 relaxed — drives posture and a matching reaction. */
function samiMood(m) {
  sami.userData.mood = m;
  if (m < 0) samiReact('nervous');
  else if (m > 0) samiReact('relieved');
}
// Therapist — Meshy-generated scan, finished in Blender. Any detail level: models/therapist.glb
const therapist = new THREE.Group();
therapist.position.set(-1.3, 0, -2.25);
therapist.rotation.y = 0.46;
office.add(therapist);
const therapistFallback = makeFigure({ skin: 0xaa7057, shirt: 0x59669c, hair: 0x2a1d18, seated: true });
therapistFallback.position.z = -0.1;
therapist.add(therapistFallback);
let therapistEyes = null, therapistHands = null; // his scan has the lids modelled shut: open them, blink, and look at you
const viewer = { getWorldPosition: v => (renderer.xr.isPresenting ? renderer.xr.getCamera() : camera).getWorldPosition(v) };
slot(therapist, 'therapist', { height: 1.78, lockRoot: true, onLoad: (m, gltf) => {
  therapist.position.z = -2.6; therapistHands = relaxedHands(m, { curl: 0 });
  therapistEyes = livingEyes(m, { camera: viewer, radius: [0.0142, 0.0075], drop: 0.0, maxLook: 0.65, talking: () => speakingChar === 'therapist', level: () => voiceLevel(clock.elapsedTime) });
  therapist.userData.living = makeLiving(m, { viewer, clips: gltf.animations, talking: () => speakingChar === 'therapist', level: () => voiceLevel(clock.elapsedTime), mood: () => 0.4 });
} });

/* =========================================================
   The Wardrobe — a corner of the office with a clothing rail and a standing
   mirror. In the wardrobe you stand in front of the mirror and it shows YOU
   (a sleek display-mannequin body that only exists in the reflection, so it
   never blocks your own view) wearing whatever you try on. Browse, dye the
   white pieces, turn around — and every jacket changes the first impression
   you make: the guide reacts, and Leo greets you differently.
   ========================================================= */
// imp = first impression [confident, warm, playful] 1–4; vibe drives Leo's mood; own = the scan includes its hanger
const WARDROBE = [
  { key: 'jacket', file: 'jacket_blazer', h: 0.78, label: 'Smart blazer', imp: [4, 2, 1], leoMood: 1, leoC: 1,
    quip: 'Very "I have a meeting at ten." People tend to read a blazer as capable and prepared.',
    leo: ['You look like you mean business. Fine. I\'ll hear you out.', 'Nice blazer. Job interview? …What do you need?'] },
  { key: 'hoodie', file: 'jacket_puffer', h: 0.9, own: true, label: 'Navy puffer', imp: [2, 4, 2], leoMood: 0, leoC: 0,
    quip: 'A walking duvet. Soft, warm clothes usually read as approachable.',
    leo: ["Hey. Neighbour, right? I'm kind of in a rush.", 'Cold out, huh? What\'s up? Quickly.'] },
  { key: 'leather', file: 'jacket_leather', h: 0.66, label: 'Shearling bomber', imp: [4, 2, 2], leoMood: -1, leoC: 0,
    quip: 'Aviator energy. Leather reads as confident, maybe a little guarded.',
    leo: ["Nice jacket. You look like you're about to tell me off. …Go on.", 'Okay, leather jacket. Sounds serious. What\'s up?'] },
  { key: 'parka', file: 'jacket_parka', h: 1.0, own: true, label: 'Olive parka', imp: [2, 3, 2], leoMood: 0, leoC: 0,
    quip: 'Ready for a long walk in the rain. Relaxed and practical.',
    leo: ['Off on a hike? What\'s up, quickly?', 'Oh, hey. Cold out, huh? What do you need?'] },
  { key: 'varsity', file: 'jacket_varsity', h: 0.7, label: 'Varsity jacket', imp: [3, 3, 4], leoMood: 1, leoC: 1,
    quip: 'Team spirit! A varsity jacket reads as playful and sociable.',
    leo: ['Ha, varsity jacket. Big game? …What\'s up?', 'Hey, neighbour. Nice jacket. I\'m in a rush though.'] },
  { key: 'trench', file: 'jk_trench', h: 1.05, label: 'Detective trench coat', imp: [3, 1, 3], leoMood: -1, leoC: -1,
    quip: 'The game is afoot. Mysterious, a little intimidating. People may wonder what you are investigating.',
    leo: ['…Why are you dressed like a detective? Am I being investigated?', 'Whoa. Trench coat. Is this an interrogation?'] },
  { key: 'tailcoat', file: 'jk_tailcoat', h: 0.95, label: 'Victorian tailcoat', imp: [3, 2, 4], leoMood: 1, leoC: 0,
    quip: 'Straight out of 1890s London. A bold choice for a chat about noise.',
    leo: ["Is there a costume party I wasn't invited to? …Okay, what's up?", 'Nice coat. Very… Victorian. What do you need?'] },
  { key: 'military', file: 'jk_military', h: 1.0, dye: true, label: 'Brocade officer coat', imp: [4, 1, 3], leoMood: -1, leoC: 0,
    quip: 'Very regal. People might expect a royal announcement.',
    leo: ['Uh. Are you about to knight me? What is it?', 'Whoa, fancy. Is this official business?'] },
  { key: 'whitetail', file: 'jk_tailcoat_white', h: 1.0, dye: true, label: 'Brocade tailcoat', imp: [3, 2, 4], leoMood: 1, leoC: 0,
    quip: 'Part concert pianist, part magician. Nobody will forget this first impression.',
    leo: ['Are you… about to do a magic trick? What\'s up?', 'Big night out? …Okay, what do you need?'] },
  { key: 'retro', file: 'jk_80s', h: 0.72, label: 'Retro 80s windbreaker', imp: [2, 3, 4], leoMood: 1, leoC: 1,
    quip: 'Totally rad. Bright colours read as fun and fearless.',
    leo: ['Ha! Very 1986. Okay, I\'m listening.', 'That jacket is loud. Like my music. …Wait.'] },
  { key: 'neon', file: 'jk_neon', h: 0.7, label: 'Neon puffer', imp: [2, 3, 4], leoMood: 1, leoC: 0,
    quip: 'Visible from space. Playful, confident, impossible to ignore.',
    leo: ['My eyes. Okay. Hi. What\'s up?', 'Wow. Bright. What do you need?'] },
  { key: 'silver', file: 'jk_silver', h: 0.68, label: 'Silver bomber', imp: [3, 2, 4], leoMood: 0, leoC: 0,
    quip: 'Space-age. People will think you are either a pop star or an astronaut.',
    leo: ['Are you… from the future? What\'s up?', 'Shiny. Okay. What do you need, quickly?'] },
  { key: 'biker', file: 'jk_biker', h: 0.66, label: 'Black biker jacket', imp: [4, 1, 2], leoMood: -1, leoC: -1,
    quip: 'Rock and roll. Strong and confident, but a bit of armour, too.',
    leo: ['Uh. Hi. Am I in trouble?', 'Okay… tough jacket. What is this about?'] },
  { key: 'denim', file: 'jk_denim', h: 0.7, label: 'Black denim jacket', imp: [3, 3, 2], leoMood: 0, leoC: 0,
    quip: 'Easy, classic, a little cool. Hard to get wrong.',
    leo: ['Hey. What\'s up? Quickly.', 'Oh, hey. Neighbour. What do you need?'] },
  { key: 'red', file: 'jk_red', h: 0.85, own: true, label: 'Red rider jacket', imp: [4, 2, 3], leoMood: 0, leoC: 0,
    quip: 'Red says energy and confidence. You will not blend in.',
    leo: ['Nice jacket. You ride? …What\'s up?', 'Okay, red jacket. What is it?'] },
  { key: 'track', file: 'jk_track', h: 0.7, dye: true, label: 'Track jacket', imp: [2, 3, 3], leoMood: 0, leoC: 1,
    quip: 'Sporty and easy-going. Reads as relaxed and friendly.',
    leo: ['Going for a run? What\'s up?', 'Hey, neighbour. What\'s up? Quickly.'] },
  { key: 'zip', file: 'jk_hoodie', h: 0.7, dye: true, label: 'Zip hoodie', imp: [1, 4, 3], leoMood: 0, leoC: 0,
    quip: 'The comfiest thing here. Approachable, maybe a little "just woke up".',
    leo: ['Hey. Did I wake you? …Oh. Right. The music.', 'Make it quick. I\'ve got places to be.'] },
  { key: 'cream', file: 'jk_cream_puffer', h: 0.78, dye: true, label: 'Quilted puffer', imp: [2, 4, 2], leoMood: 0, leoC: 0,
    quip: 'Soft and quilted. Warm colours make you look even more approachable.',
    leo: ['Hey. Neighbour, right? I\'m in a rush.', 'Oh, hi. What\'s up?'] },
  { key: 'beige', file: 'jk_beige', h: 0.92, own: true, dye: true, label: 'Hooded rain jacket', imp: [2, 3, 2], leoMood: 0, leoC: 0,
    quip: 'Practical and calm. Ready for weather, and for a hard conversation.',
    leo: ['Hey. Is it raining? …What do you need?', 'Oh. Hey. Neighbour. Quickly?'] }
];
const DYES = [['Original', 0xffffff], ['Sky blue', 0x8fbde8], ['Sage', 0x9dbd93], ['Blush', 0xf0a9b8], ['Mustard', 0xe3b74a], ['Burgundy', 0x8a2f42], ['Charcoal', 0x4c4f56]];
const DYE_IMP = { 'Sky blue': [0, 1, 0], Sage: [0, 1, 0], Blush: [0, 1, 1], Mustard: [0, 0, 1], Burgundy: [1, 0, 0], Charcoal: [1, -1, 0] };
const OWN_LOOK = { key: 'own', label: 'Your own look', imp: [2, 3, 2], quip: 'Being yourself is a choice too, and often the strongest one.', leo: ["Yeah? What is it? I don't have all day.", "Oh. Hey. Neighbour. What's up? Quickly."], leoMood: 0, leoC: 0 };
let outfit = 'own', outfitDye = 0;
const outfitInfo = () => WARDROBE.find(w => w.key === outfit) || OWN_LOOK;

const disguise = new THREE.Group(); office.add(disguise); // always part of the room: a wardrobe corner
const RAIL = { x: -4.02, z: -1.25 }; RAIL.rot = Math.PI / 2;   // along the left wall
const rail = new THREE.Group(); rail.position.set(RAIL.x, 0, RAIL.z); rail.rotation.y = RAIL.rot; disguise.add(rail);
const RAIL_Y = 1.64;
{
  const oak = mat(0xcaa47c, 0.5), brass = new THREE.MeshStandardMaterial({ color: 0xc9a66b, metalness: 0.9, roughness: 0.28 });
  for (const sd of [-1, 1]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.022, RAIL_Y + 0.03, 16), oak); post.position.set(sd * 0.82, (RAIL_Y + 0.03) / 2, 0); post.castShadow = true; rail.add(post);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.035, 0.46), oak); foot.position.set(sd * 0.82, 0.018, 0); foot.castShadow = true; rail.add(foot);
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.024, 16, 12), brass); cap.position.set(sd * 0.82, RAIL_Y + 0.035, 0); rail.add(cap);
  }
  const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 1.66, 16), brass); bar.rotation.z = Math.PI / 2; bar.position.y = RAIL_Y; bar.castShadow = true; rail.add(bar);
  const shelfBoard = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.025, 0.34), oak); shelfBoard.position.y = 0.16; shelfBoard.castShadow = shelfBoard.receiveShadow = true; rail.add(shelfBoard);
}
/** A walnut hanger with a chrome hook; its origin is the middle of the shoulder bar. */
function makeHanger() {
  const g = new THREE.Group();
  const curve = new THREE.CatmullRomCurve3([[-0.2, -0.05, 0], [-0.1, -0.012, 0], [0, 0, 0], [0.1, -0.012, 0], [0.2, -0.05, 0]].map(v => new THREE.Vector3(...v)));
  const wood = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.009, 8), new THREE.MeshStandardMaterial({ color: 0x7a4e30, roughness: 0.45 }));
  wood.castShadow = true; g.add(wood);
  const chrome = new THREE.MeshStandardMaterial({ color: 0xdedede, metalness: 1, roughness: 0.2 });
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.05, 8), chrome); neck.position.y = 0.03; g.add(neck);
  const hook = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.0028, 8, 24, Math.PI * 1.35), chrome);
  hook.position.set(-0.024, 0.08, 0); hook.rotation.z = -Math.PI * 0.18; g.add(hook);
  return g;
}
// six pieces hang on the rail; the whole wardrobe (19 pieces) is browsed in the mirror
const jackets = WARDROBE.slice(0, 6).map((J, i) => {
  const g = new THREE.Group(); g.position.set(-0.68 + i * 0.27, 0, 0); g.rotation.y = -0.85; rail.add(g);
  const holder = new THREE.Group(); holder.position.y = (J.own ? RAIL_Y + 0.035 : RAIL_Y - 0.06) - J.h; g.add(holder);
  if (!J.own) { const hg = makeHanger(); hg.position.y = RAIL_Y - 0.085; g.add(hg); }
  slot(holder, J.file, { height: J.h });
  g.userData = { key: J.key };
  return g;
});

/* ---- the mirror ---- */
const MIRROR = { x: -4.22, z: 0.75 };
const SPOT = { x: -3.05, z: 0.75, yaw: Math.PI / 2 }; // where you stand in the wardrobe, facing the mirror
const YOU_LAYER = 5;                                   // the mirror-you lives on a layer only the mirror's camera renders
let mirrorGlass = null;
const mirrorFrame = prop('mirror', disguise, MIRROR.x, 0, MIRROR.z, Math.PI / 2, { height: 1.95, onLoad: fitMirrorGlass });
box(0.6, 1.95, 0.04, 0xd7c2a4, 0, 0.98, 0, mirrorFrame);
function fitMirrorGlass(model) {
  mirrorFrame.updateWorldMatrix(true, true);
  const H = 1.95, W = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3()).z; // rotated 90°: its width runs along world z
  const rc = new THREE.Raycaster(), pts = [];
  for (const f of [0.3, 0.75]) {
    const o = mirrorFrame.localToWorld(new THREE.Vector3(0, f * H, 1.5));
    rc.set(o, mirrorFrame.localToWorld(new THREE.Vector3(0, f * H, 0)).sub(o).normalize());
    const hit = rc.intersectObject(model, true)[0];
    pts.push(hit ? mirrorFrame.worldToLocal(hit.point.clone()) : new THREE.Vector3(0, f * H, 0));
  }
  const dvec = pts[1].clone().sub(pts[0]).normalize(), tilt = Math.atan2(-dvec.z, dvec.y);
  const yb = 0.045 * H, yt = 0.965 * H, L = (yt - yb) / Math.cos(tilt), w = W * 0.84;
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, 0); shape.lineTo(w / 2, 0); shape.lineTo(w / 2, L - w / 2);
  shape.absarc(0, L - w / 2, w / 2, 0, Math.PI, false); shape.lineTo(-w / 2, 0);
  const glass = new Reflector(new THREE.ShapeGeometry(shape, 32), { clipBias: 0.003, color: 0xd9dede, textureWidth: 640, textureHeight: 1280 });
  glass.position.copy(pts[0].clone().addScaledVector(dvec, (yb - pts[0].y) / dvec.y)); glass.rotation.x = -tilt; glass.translateZ(0.006);
  glass.camera.layers.enable(YOU_LAYER);
  const before = glass.onBeforeRender;
  glass.onBeforeRender = (...a) => { const v = ui.visible; ui.visible = false; before.apply(glass, a); ui.visible = v; };
  mirrorFrame.add(glass); mirrorGlass = glass;
}

/* ---- the mirror-you: a glossy display mannequin, sized like a person, wearing the current piece ---- */
const you = new THREE.Group(); you.visible = false; office.add(you);
const youBody = new THREE.Group(); you.add(youBody);
const youHead = new THREE.Group(); youHead.position.y = 1.53; youBody.add(youHead);
{
  const shell = new THREE.MeshPhysicalMaterial({ color: 0xebe6df, roughness: 0.3, clearcoat: 0.7, clearcoatRoughness: 0.2 });
  const cloth = new THREE.MeshStandardMaterial({ color: 0x2d3240, roughness: 0.85 });
  const shoe = new THREE.MeshStandardMaterial({ color: 0xf1efe9, roughness: 0.5 });
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.1, 32, 24), shell); head.scale.set(0.8, 1.08, 0.92); head.position.y = 0.12; youHead.add(head);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.05, 0.13, 20), shell); neck.position.y = 1.5; youBody.add(neck);
  const torso = new THREE.Mesh(new THREE.LatheGeometry([[0, 0.9], [0.13, 0.91], [0.155, 0.98], [0.15, 1.08], [0.14, 1.16], [0.155, 1.28], [0.17, 1.38], [0.14, 1.44], [0.06, 1.47], [0, 1.48]].map(([r, y]) => new THREE.Vector2(r, y)), 32), shell);
  torso.scale.z = 0.62; youBody.add(torso);
  const hips = new THREE.Mesh(new THREE.SphereGeometry(0.15, 24, 16), cloth); hips.scale.set(1, 0.6, 0.66); hips.position.y = 0.9; youBody.add(hips);
  for (const s of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.062, 0.78, 6, 16), cloth); leg.position.set(s * 0.085, 0.47, 0); youBody.add(leg);
    const foot = new THREE.Mesh(new THREE.CapsuleGeometry(0.045, 0.14, 4, 12), shoe); foot.rotation.x = Math.PI / 2; foot.position.set(s * 0.09, 0.045, 0.05); youBody.add(foot);
    // arm: a pivot at the shoulder, aimed into the jacket's sleeve; a hand at the end
    const arm = new THREE.Group(); arm.position.set(s * 0.175, 1.4, 0); youBody.add(arm);
    const limb = new THREE.Mesh(new THREE.CapsuleGeometry(0.036, 0.5, 6, 12), shell); limb.position.y = -0.27; arm.add(limb);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.045, 16, 12), shell); hand.scale.set(0.7, 1.25, 0.45); hand.position.y = -0.58; arm.add(hand);
    arm.userData = { side: s, limb, hand };
    arm.rotation.z = s * 0.09;
    youBody.userData[s < 0 ? 'armR' : 'armL'] = arm;
  }
}
// Ghost mannequin (as in shop product photos): the body is invisible, only the clothes keep its shape.
// The parts stay in the scene, hidden, so a visible avatar can be switched back on later.
for (const c of [...youBody.children]) c.visible = false;
const worn = new THREE.Group(); youBody.add(worn);
{ // a soft contact shadow on the floor, so the piece stands where you stand instead of floating
  const cv = document.createElement('canvas'); cv.width = cv.height = 128;
  const g2 = cv.getContext('2d'), gr = g2.createRadialGradient(64, 64, 4, 64, 64, 64);
  gr.addColorStop(0, 'rgba(0,0,0,0.42)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g2.fillStyle = gr; g2.fillRect(0, 0, 128, 128);
  const blob = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.42), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2; blob.position.y = 0.004; you.add(blob);
}
/** Show the inside of the jacket as shaded lining (the inner faces are darker, as they'd be in shadow). */
function ghostLining(m) {
  m.side = THREE.DoubleSide;
  m.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <dithering_fragment>',
      '#include <dithering_fragment>\n  if (!gl_FrontFacing) gl_FragColor.rgb *= 0.42;');
  };
  m.customProgramCacheKey = () => 'ghostLining';
}
let wornModel = null, wornIdx = 0, wornToken = 0;
const _wv = new THREE.Vector3();
/** Aim the mannequin's arms down the sleeves: the cuffs are the lowest, outermost parts of the jacket. */
function aimArms(model, top, hem) {
  youBody.updateWorldMatrix(true, true);
  const pts = [];
  model.traverse(o => {
    if (!o.isMesh) return;
    const pa = o.geometry.attributes.position, step = Math.max(1, Math.floor(pa.count / 4000));
    for (let i = 0; i < pa.count; i += step) pts.push(youBody.worldToLocal(o.localToWorld(_wv.fromBufferAttribute(pa, i))).clone());
  });
  const halfW = Math.max(...pts.map(p => Math.abs(p.x))), H = top - hem;
  for (const s of [-1, 1]) {
    const arm = youBody.userData[s < 0 ? 'armR' : 'armL'];
    const side = pts.filter(p => p.x * s > halfW * 0.45 && p.y < top - H * 0.2);
    side.sort((a, b) => (Math.abs(b.x) / halfW - 0.4 * (b.y - hem) / H) - (Math.abs(a.x) / halfW - 0.4 * (a.y - hem) / H));
    const best = side.slice(0, 40);
    if (best.length < 5) { arm.rotation.set(0, 0, s * 0.09); continue; }
    const cuff = best.reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(1 / best.length);
    cuff.x -= s * 0.025; // the cuff centre sits a little inside its outer edge
    const dir = cuff.clone().sub(arm.position);
    const len = Math.max(0.35, Math.min(0.72, dir.length()));
    arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir.normalize());
    arm.userData.limb.scale.y = (len - 0.04) / 0.58; arm.userData.limb.position.y = -(len - 0.04) / 2;
    arm.userData.hand.position.y = -len - 0.02;
  }
}
function setLayer(o, l) { o.traverse(c => c.layers.set(l)); }
/** Dress the mirror-you in wardrobe piece i (loads on demand), with an optional dye. */
function dressYou(i) {
  wornIdx = i; const J = WARDROBE[i], token = ++wornToken;
  const holder = new THREE.Group();
  const COLLAR = 1.53, hook = J.own ? J.h * 0.1 : 0;
  holder.position.set(0, COLLAR + hook - J.h, 0.005);
  slot(holder, J.file, { height: J.h }).then(model => {
    if (token !== wornToken) return;
    worn.clear();
    if (!model) return;
    model.traverse(o => {
      if (!o.isMesh) return;
      o.material = o.material.clone();
      o.material.userData.baseColor = o.material.color.clone();
      ghostLining(o.material);
      // a hanger's hook pokes above the collar: cut it off
      if (J.own) o.material.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, -1, 0), 0)];
    });
    worn.add(holder); wornModel = model;
    setLayer(holder, YOU_LAYER);
    applyDye();
    aimArms(model, COLLAR, COLLAR + hook - J.h);
  });
}
function applyDye() {
  if (!wornModel) return;
  const c = new THREE.Color(DYES[outfitDye][1]);
  wornModel.traverse(o => { if (o.isMesh && o.material.userData.baseColor) o.material.color.copy(o.material.userData.baseColor).multiply(c); });
}
let youTurn = 0;
/** Every frame in the wardrobe: the mirror-you stands where you are and turns and looks where you look. */
function updateYou(dt, t) {
  if (!you.visible) return;
  const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  cam.getWorldPosition(_wv); const dir = new THREE.Vector3(); cam.getWorldDirection(dir);
  you.position.set(_wv.x, 0, _wv.z);
  const bodyYaw = Math.atan2(dir.x, dir.z) + youTurn;
  you.rotation.y += Math.atan2(Math.sin(bodyYaw - you.rotation.y), Math.cos(bodyYaw - you.rotation.y)) * Math.min(1, dt * 6);
  youHead.rotation.x = THREE.MathUtils.clamp(-Math.asin(dir.y), -0.5, 0.4);
  youBody.position.y = Math.sin(t * 1.6) * 0.004; // breathing
  // keep the world clipping planes at the collar height
  worn.traverse(o => { if (o.isMesh && o.material.clippingPlanes) o.material.clippingPlanes[0].constant = 1.56 + youBody.position.y; });
}
setLayer(you, YOU_LAYER);

/* ---- stepping into / out of the wardrobe ---- */
let wardrobeSaved = null, xrBaseSpace = null;
renderer.xr.addEventListener('sessionstart', () => { xrBaseSpace = renderer.xr.getReferenceSpace(); });
function enterWardrobe() {
  if (you.visible) return;
  you.visible = true; youTurn = 0;
  if (renderer.xr.isPresenting && xrBaseSpace) {
    // move the player: head to SPOT at standing eye height, facing the mirror
    const head = new THREE.Vector3(); renderer.xr.getCamera().getWorldPosition(head);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -SPOT.yaw);
    const t = new THREE.Vector3(SPOT.x, 1.6, SPOT.z).applyQuaternion(q);
    const off = new XRRigidTransform({ x: head.x - t.x, y: head.y - t.y, z: head.z - t.z }, { x: q.x, y: q.y, z: q.z, w: q.w });
    renderer.xr.setReferenceSpace(xrBaseSpace.getOffsetReferenceSpace(off));
    placeUiNextFrame = true; ui.rotation.set(0, SPOT.yaw + uiYawOffset, 0);
  } else {
    wardrobeSaved = { pos: camera.position.clone(), yaw, pitch };
    camera.position.set(SPOT.x, 1.6, SPOT.z); yaw = SPOT.yaw; pitch = -0.2; camera.rotation.set(pitch, yaw, 0, 'YXZ');
  }
}
function leaveWardrobe() {
  if (!you.visible) return;
  you.visible = false;
  if (renderer.xr.isPresenting && xrBaseSpace) { renderer.xr.setReferenceSpace(xrBaseSpace); placeUiNextFrame = true; ui.rotation.set(0, uiYawOffset, 0); }
  else if (wardrobeSaved) { camera.position.copy(wardrobeSaved.pos); yaw = wardrobeSaved.yaw; pitch = wardrobeSaved.pitch; camera.rotation.set(pitch, yaw, 0, 'YXZ'); }
}
const dots = n => '●'.repeat(Math.max(1, Math.min(4, n))) + '○'.repeat(4 - Math.max(1, Math.min(4, n)));
function impressionOf(J, dye) {
  const d = DYE_IMP[DYES[dye]?.[0]] || [0, 0, 0];
  return J.imp.map((v, i) => v + (J.dye ? d[i] : 0));
}
function wearOutfit(key) {
  outfit = key;
  if (key === 'own') { outfitDye = 0; }
}

/* ---------- voice (on-device speech synthesis) ---------- */
let voiceOn = true;
const voices = { therapist: { pitch: 0.9, rate: 0.92 }, sami: { pitch: 1.08, rate: 1.12 }, leo: { pitch: 0.75, rate: 1.05 }, guide: { pitch: 1.0, rate: 0.9 } };
let speakingChar = null;
// Prefer high-quality natural voices (Edge "Online (Natural)", Google) — distinct voice per character
const VOICE_PREFS = {
  therapist: [/Andrew.*Natural/i, /Guy.*Natural/i, /Brian.*Natural/i, /Christopher.*Natural/i, /Natural.*Male/i, /Google UK English Male/i],
  guide: [/Emma.*Natural/i, /Aria.*Natural/i, /Jenny.*Natural/i, /Google US English/i],
  sami: [/Liam.*Natural/i, /Ryan.*Natural/i, /Tony.*Natural/i, /Brandon.*Natural/i, /Steffan.*Natural/i, /Google UK English Male/i],
  leo: [/Davis.*Natural/i, /Eric.*Natural/i, /Roger.*Natural/i, /Steffan.*Natural/i, /Guy.*Natural/i, /Google UK English Male/i]
};
function pickVoice(who) {
  let list = [];
  try { list = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang)); } catch { return null; }
  for (const re of VOICE_PREFS[who] || VOICE_PREFS.therapist) { const v = list.find(x => re.test(x.name)); if (v) return v; }
  return list.find(x => /natural|neural|online/i.test(x.name)) || null;
}
try { speechSynthesis.getVoices(); speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices(); } catch { /* */ }
/* Natural voices: each line is spoken by a hosted human-sounding TTS voice through /api/tts (the key stays
   on the server). If that isn't set up, is slow or fails, the browser's own voice reads the line instead. */
let remoteVoice = true, voiceAudio = null, speakToken = 0;
// judge access code for the natural voices: arrives once as ?code=..., then is remembered on this device
const voiceCode = (() => {
  try {
    const c = new URLSearchParams(location.search).get('code');
    if (c) localStorage.setItem('ss_voice_code', c);
    return c || localStorage.getItem('ss_voice_code') || '';
  } catch { return ''; }
})();
const voiceCache = new Map(); // `${who}|${text}` -> object URL, so repeated lines play instantly
// voice loudness, for lip sync: an analyser on the natural-voice audio; a speech-like rhythm for browser voices
let voiceAnalyser = null, voiceBuf = null, voiceLv = 0;
function meterVoice(a) {
  try {
    audioCtx = audioCtx || new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    if (!voiceAnalyser) { voiceAnalyser = audioCtx.createAnalyser(); voiceAnalyser.fftSize = 512; voiceBuf = new Uint8Array(512); voiceAnalyser.connect(audioCtx.destination); }
    audioCtx.createMediaElementSource(a).connect(voiceAnalyser);
  } catch { /* plays normally, just without the meter */ }
}
function voiceLevel(t) {
  if (voiceAudio && voiceAnalyser) {
    voiceAnalyser.getByteTimeDomainData(voiceBuf);
    let e = 0; for (const v of voiceBuf) { const x = (v - 128) / 128; e += x * x; }
    voiceLv += (Math.min(1, Math.sqrt(e / voiceBuf.length) * 4.5) - voiceLv) * 0.5;
    return voiceLv;
  }
  return 0.3 + 0.35 * Math.abs(Math.sin(t * 12.5)) * (0.65 + 0.35 * Math.sin(t * 2.9));
}
function stopSpeaking() {
  speakToken++;
  if (voiceAudio) { voiceAudio.pause(); voiceAudio = null; }
  try { speechSynthesis.cancel(); } catch { /* */ }
}
async function fetchVoice(text, who) {
  const key = `${who}|${text}`;
  if (voiceCache.has(key)) return voiceCache.get(key);
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 7000);
  try {
    const r = await fetch(`/api/tts?who=${encodeURIComponent(who)}&text=${encodeURIComponent(text)}${voiceCode ? `&code=${encodeURIComponent(voiceCode)}` : ''}`, { signal: ctl.signal });
    if ([401, 404, 405, 501].includes(r.status)) { remoteVoice = false; return null; } // not set up here, or no judge code
    if (!r.ok || !/audio/.test(r.headers.get('content-type') || '')) return null;
    const url = URL.createObjectURL(await r.blob());
    voiceCache.set(key, url); return url;
  } catch { return null; } finally { clearTimeout(timer); }
}
function speak(text, who = 'therapist') {
  speakingChar = who;
  if (!voiceOn) return;
  stopSpeaking();
  const line = text.split('⟡')[0].replace(/[—–]/g, ', ').trim();
  if (!line) { speakingChar = null; return; }
  const token = speakToken;
  if (remoteVoice) {
    fetchVoice(line, who).then(url => {
      if (token !== speakToken) return; // a newer line started meanwhile
      if (!url) { browserSpeak(line, who); return; }
      const a = new Audio(url); voiceAudio = a; meterVoice(a);
      a.onended = () => { if (voiceAudio === a) { voiceAudio = null; speakingChar = null; } };
      a.play().catch(() => { if (token === speakToken) browserSpeak(line, who); });
    });
    return;
  }
  browserSpeak(line, who);
}
function browserSpeak(line, who) {
  if (!('speechSynthesis' in window)) { speakingChar = null; return; }
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(line);
    Object.assign(u, voices[who] || voices.therapist);
    const v = pickVoice(who);
    if (v) { u.voice = v; if (/natural|neural|online|google/i.test(v.name)) u.pitch = 1; }
    u.onend = () => { speakingChar = null; };
    speechSynthesis.speak(u);
  } catch { /* speech not available */ }
}

/* ---------- UI: panel + buttons (ray pinch, poke, mouse) ---------- */
const ui = new THREE.Group();
ui.position.set(0, 1.2, 0);
scene.add(ui);

function wrap(ctx, text, maxWidth) {
  const words = text.split(' '); const lines = []; let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = w; } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

const SPEAKER_STYLE = {
  therapist: { name: 'Your guide', color: '#7b86f0' },
  guide: { name: 'Guide · hint', color: '#4fc79a' },
  sami: { name: 'Sami', color: '#4f8f6a' },
  leo: { name: 'Leo', color: '#3e5c7a' },
  system: { name: 'Safe Space', color: '#8a93ff' },
  insight: { name: '✦ Insight unlocked', color: '#f3c86b' }
};
const FONT = '"Segoe UI", system-ui, sans-serif';
const easeOut = t => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);

/* ---------- narrator card: dark frosted glass, like film subtitles (guide, therapist, hints) ---------- */
const panelCanvas = document.createElement('canvas');
panelCanvas.width = 1024; panelCanvas.height = 600;
const panelTex = new THREE.CanvasTexture(panelCanvas);
panelTex.colorSpace = THREE.SRGBColorSpace;
const panel = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: panelTex, transparent: true, depthWrite: false, depthTest: false, fog: false }));
panel.renderOrder = 10;
ui.add(panel);

function fitText(c, text, width, sizes, maxLines) {
  for (const [f, lh] of sizes) { c.font = `${f}px ${FONT}`; const lines = wrap(c, text, width); if (lines.length <= maxLines(lh)) return { f, lh, lines }; }
  const [f, lh] = sizes[sizes.length - 1]; c.font = `${f}px ${FONT}`; return { f, lh, lines: wrap(c, text, width).slice(0, maxLines(lh)) };
}
function drawNarrator(st, text, full = text) {
  const c = panelCanvas.getContext('2d'), W = 1024, CH = 600;
  const fit = fitText(c, full, W - 140, [[46, 56], [40, 49], [35, 43]], lh => Math.floor((CH - 24 - 44 - 176) / lh) + 1);
  const H = Math.max(300, 176 + (fit.lines.length - 1) * fit.lh + 44 + 24);
  c.clearRect(0, 0, W, CH);
  c.save(); c.shadowColor = st.color; c.shadowBlur = 38;
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, 'rgba(30,34,58,0.92)'); g.addColorStop(1, 'rgba(14,16,30,0.92)');
  c.fillStyle = g; c.beginPath(); c.roundRect(24, 24, W - 48, H - 48, 34); c.fill(); c.restore();
  const hl = c.createLinearGradient(0, 24, 0, 160);
  hl.addColorStop(0, 'rgba(255,255,255,0.10)'); hl.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = hl; c.beginPath(); c.roundRect(24, 24, W - 48, 136, [34, 34, 0, 0]); c.fill();
  c.strokeStyle = 'rgba(255,255,255,0.18)'; c.lineWidth = 2; c.beginPath(); c.roundRect(25, 25, W - 50, H - 50, 33); c.stroke();
  c.fillStyle = st.color; c.beginPath(); c.roundRect(56, 62, 8, 52, 4); c.fill();
  c.fillStyle = st.color; c.font = `700 34px ${FONT}`; c.textAlign = 'left'; c.fillText(st.name.toUpperCase(), 82, 100);
  c.fillStyle = '#f4f1ea'; c.font = `${fit.f}px ${FONT}`;
  wrap(c, text, W - 140).slice(0, fit.lines.length).forEach((l, i) => c.fillText(l, 64, 176 + i * fit.lh));
  // show only the used top part of the canvas, so the card is exactly as tall as its text
  const r = H / CH; panelTex.repeat.set(1, r); panelTex.offset.set(0, 1 - r); hud.panelR = H / W;
  panelTex.needsUpdate = true;
}

/* ---------- speech bubble: floats above whoever is talking in the scene ---------- */
const bubbleCanvas = document.createElement('canvas');
bubbleCanvas.width = 1024; bubbleCanvas.height = 640;
const bubbleTex = new THREE.CanvasTexture(bubbleCanvas);
bubbleTex.colorSpace = THREE.SRGBColorSpace;
const BUBBLE_W = 1.3, BUBBLE_H = BUBBLE_W * 640 / 1024;
const bubble = new THREE.Mesh(new THREE.PlaneGeometry(BUBBLE_W, BUBBLE_H), new THREE.MeshBasicMaterial({ map: bubbleTex, transparent: true, depthWrite: false, depthTest: false, fog: false }));
bubble.renderOrder = 20; bubble.visible = false;
scene.add(bubble);

function drawBubble(st, text, full = text) {
  const c = bubbleCanvas.getContext('2d'), W = 1024, H = 640, boxH = 540;
  c.clearRect(0, 0, W, H);
  const fit = fitText(c, full, W - 140, [[50, 60], [43, 52], [37, 45]], lh => Math.floor(400 / lh));
  const lines = wrap(c, text, W - 140).slice(0, fit.lines.length);
  const h = Math.max(200, 90 + fit.lines.length * fit.lh), top = boxH - h + 20;
  c.save(); c.shadowColor = 'rgba(0,0,0,0.35)'; c.shadowBlur = 30; c.shadowOffsetY = 10;
  c.fillStyle = 'rgba(255,252,245,0.97)';
  c.beginPath(); c.roundRect(30, top, W - 60, h, 44); c.fill();
  // tail pointing down at the speaker
  c.beginPath(); c.moveTo(W / 2 - 34, top + h - 2); c.lineTo(W / 2, top + h + 70); c.lineTo(W / 2 + 34, top + h - 2); c.closePath(); c.fill();
  c.restore();
  // name tag
  c.font = `700 32px ${FONT}`;
  const tw = c.measureText(st.name).width + 48;
  c.fillStyle = st.color; c.beginPath(); c.roundRect(64, top - 26, tw, 54, 27); c.fill();
  c.fillStyle = '#fff'; c.textAlign = 'left'; c.fillText(st.name, 88, top + 12);
  c.fillStyle = '#26303f'; c.font = `${fit.f}px ${FONT}`;
  lines.forEach((l, i) => c.fillText(l, 70, top + 40 + fit.lh + i * fit.lh));
  bubbleTex.needsUpdate = true;
}

/* typewriter state: text reveals at ~45 characters a second */
const dialogue = { st: SPEAKER_STYLE.system, text: '', shown: -1, start: 0, mode: 'panel', who: null, born: 0 };
function drawPanel(speaker, text) {
  const st = SPEAKER_STYLE[speaker] || SPEAKER_STYLE.system;
  const ch = speaker === 'sami' ? sami : speaker === 'leo' ? leo : null;
  const inScene = ch && ch.visible && ch.parent?.visible;
  Object.assign(dialogue, { st, text, shown: -1, start: performance.now(), mode: inScene ? 'bubble' : 'panel', who: inScene ? ch : null, born: performance.now() });
  bubble.visible = dialogue.mode === 'bubble';
  panel.visible = dialogue.mode === 'panel';
}
const _head = new THREE.Vector3(), _cam = new THREE.Vector3();
function updateDialogue() {
  const now = performance.now();
  const n = Math.min(dialogue.text.length, Math.floor((now - dialogue.start) / 22));
  if (n !== dialogue.shown) {
    dialogue.shown = n;
    const t = dialogue.text.slice(0, n) + (n < dialogue.text.length ? '▍' : '');
    if (dialogue.mode === 'bubble') drawBubble(dialogue.st, t, dialogue.text + '▍'); else drawNarrator(dialogue.st, t, dialogue.text + '▍');
  }
  const pop = easeOut((now - dialogue.born) / 320);
  if (dialogue.mode === 'bubble' && dialogue.who) {
    // float above the speaker's head, turned to face you, gently bobbing
    const d = dialogue.who.userData;
    if (d.head) d.head.getWorldPosition(_head); else dialogue.who.getWorldPosition(_head).add(new THREE.Vector3(0, 1.25, 0));
    (renderer.xr.isPresenting ? renderer.xr.getCamera() : camera).getWorldPosition(_cam);
    bubble.position.set(_head.x, _head.y + 0.14 + BUBBLE_H / 2 + Math.sin(now / 900) * 0.01, _head.z);
    bubble.position.lerp(_cam, 0.1); // a little toward you so it never clips into the bench or trees
    bubble.lookAt(_cam.x, bubble.position.y, _cam.z);
    bubble.scale.setScalar(0.85 + 0.15 * pop);
    bubble.material.opacity = pop;
  } else {
    const k = hud.panelW * (0.94 + 0.06 * pop); panel.scale.set(k, k * hud.panelR, 1);
    panel.material.opacity = pop;
  }
}

/* ---------- social battery: a glowing ring that drains and recharges ---------- */
const battCanvas = document.createElement('canvas'); battCanvas.width = battCanvas.height = 512;
const battTex = new THREE.CanvasTexture(battCanvas); battTex.colorSpace = THREE.SRGBColorSpace;
const battGroup = new THREE.Group();
const battGlowTex = (() => {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const r = g.createRadialGradient(64, 64, 8, 64, 64, 64); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(c);
})();
const battGlow = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.26), new THREE.MeshBasicMaterial({ map: battGlowTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, fog: false, opacity: 0.5 }));
const battFace = new THREE.Mesh(new THREE.PlaneGeometry(0.15, 0.15), new THREE.MeshBasicMaterial({ map: battTex, transparent: true, depthWrite: false, depthTest: false, fog: false }));
battFace.position.z = 0.002; battGlow.renderOrder = 9; battFace.renderOrder = 10; battGroup.add(battGlow, battFace);
const battDelta = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3 * 150 / 512), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, depthTest: false, fog: false, opacity: 0 }));
battDelta.position.set(0, 0.1, 0.004); battDelta.renderOrder = 11; battGroup.add(battDelta);
ui.add(battGroup);
let battReason = '';
let battery = 1, battShown = 1, battPulse = 0, battLast = 1, battDeltaT = 9;
const battColor = v => (v > 0.6 ? '#5fe3a1' : v > 0.35 ? '#f5c451' : '#ff7a6b');
function drawBattery(v) {
  // drawn at 512 px so the numbers stay sharp; all text sits well inside the ring
  const c = battCanvas.getContext('2d'), S = 512, C = 256;
  c.clearRect(0, 0, S, S);
  c.fillStyle = 'rgba(14,16,30,0.92)'; c.beginPath(); c.arc(C, C, 228, 0, Math.PI * 2); c.fill();
  c.lineCap = 'round'; c.lineWidth = 32;
  c.strokeStyle = 'rgba(255,255,255,0.13)'; c.beginPath(); c.arc(C, C, 192, 0, Math.PI * 2); c.stroke();
  c.save(); c.shadowColor = battColor(v); c.shadowBlur = 30; c.strokeStyle = battColor(v);
  c.beginPath(); c.arc(C, C, 192, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * v); c.stroke(); c.restore();
  c.textAlign = 'center'; c.textBaseline = 'alphabetic';
  c.fillStyle = '#fff'; c.font = `800 136px ${FONT}`; c.fillText(`${Math.round(v * 100)}`, C, 268);
  c.fillStyle = 'rgba(255,255,255,0.88)'; c.font = `700 38px ${FONT}`;
  c.fillText('SOCIAL', C, 326); c.fillText('BATTERY', C, 368);
  battTex.needsUpdate = true;
}
function showBattDelta(d) {
  const c = document.createElement('canvas'); c.width = 512; c.height = 150; const g = c.getContext('2d');
  const col = d > 0 ? '#5fe3a1' : '#ff8a7a';
  g.fillStyle = 'rgba(12,14,26,0.88)'; g.beginPath(); g.roundRect(6, 6, 500, 138, 34); g.fill();
  g.strokeStyle = col; g.lineWidth = 3; g.beginPath(); g.roundRect(7, 7, 498, 136, 33); g.stroke();
  g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = col;
  g.font = `800 64px ${FONT}`; const num = `${d > 0 ? '+' : '−'}${Math.max(1, Math.abs(Math.round(d * 100)))}`; g.fillText(num, 30, 76);
  const nw = g.measureText(num).width;
  g.fillStyle = '#fff'; g.font = `600 38px ${FONT}`;
  const lines = wrap(g, battReason || (d > 0 ? 'recharged' : 'social effort'), 500 - nw - 70).slice(0, 2);
  lines.forEach((l, i) => g.fillText(l, nw + 52, 76 + (i - (lines.length - 1) / 2) * 42));
  battDelta.material.map?.dispose(); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  battDelta.material.map = t; battDelta.material.needsUpdate = true;
  battDeltaT = 0;
}
function updateBattery(dt) {
  if (Math.abs(battery - battLast) > 0.004) { showBattDelta(battery - battLast); battPulse = 1; battLast = battery; }
  const before = Math.round(battShown * 100);
  battShown += (battery - battShown) * Math.min(1, dt * 3);
  if (Math.round(battShown * 100) !== before || !battTex.userData.drawn) { drawBattery(battShown); battTex.userData.drawn = true; }
  battPulse = Math.max(0, battPulse - dt * 1.5);
  const t = performance.now() / 1000;
  battGlow.material.color.set(battColor(battShown));
  battGlow.material.opacity = 0.35 + 0.15 * Math.sin(t * 2) + battPulse * 0.5;
  battGroup.scale.setScalar(hud.battS * (1 + battPulse * 0.15));
  battDeltaT += dt;
  battDelta.position.set(-hud.side * 0.245, -0.015 + Math.min(battDeltaT, 0.4) * 0.04, 0.004);
  battDelta.material.opacity = battDeltaT < 0.25 ? battDeltaT / 0.25 : battDeltaT < 2.6 ? 1 : Math.max(0, 1 - (battDeltaT - 2.6) / 0.6);
}

/* ---------- choices: glass cards that fly in, lift and glow when you point at them ---------- */
const buttons = [];
function makeButtonTexture(label, color, hover, cw = 512, font = 31) {
  const c = document.createElement('canvas'); c.width = cw; c.height = 112;
  const x = c.getContext('2d');
  x.save(); x.shadowColor = hover ? color : 'rgba(0,0,0,0.4)'; x.shadowBlur = hover ? 26 : 12;
  const g = x.createLinearGradient(0, 0, 0, 112);
  g.addColorStop(0, hover ? 'rgba(52,58,92,0.96)' : 'rgba(30,34,56,0.9)'); g.addColorStop(1, hover ? 'rgba(32,36,64,0.96)' : 'rgba(16,18,32,0.9)');
  x.fillStyle = g; x.beginPath(); x.roundRect(10, 10, cw - 20, 92, 26); x.fill(); x.restore();
  x.strokeStyle = hover ? color : 'rgba(255,255,255,0.16)'; x.lineWidth = hover ? 4 : 2;
  x.beginPath(); x.roundRect(11, 11, cw - 22, 90, 25); x.stroke();
  x.fillStyle = color; x.beginPath(); x.roundRect(26, 30, 7, 52, 4); x.fill();
  x.fillStyle = '#fff'; x.font = `600 ${font}px ${FONT}`; x.textAlign = 'left'; x.textBaseline = 'middle';
  let lines = wrap(x, label, cw - 76);
  if (lines.length > 2) { font = Math.round(font * 0.82); x.font = `600 ${font}px ${FONT}`; lines = wrap(x, label, cw - 76); }
  lines.slice(0, 2).forEach((l, i, arr) => x.fillText(l, 50, 56 + (i - (arr.length - 1) / 2) * font * 1.1));
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
function clearButtons() {
  for (const b of buttons) { if (b.userData.util) continue; ui.remove(b); b.userData.baseTex?.dispose(); b.userData.hoverTex?.dispose(); }
  buttons.length = 0;
  buttons.push(calmBtn, voiceBtn);
}
let currentChoices = [];
function setChoices(choices) {
  currentChoices = choices;
  clearButtons();
  // one column when it fits under the card, two columns for long menus
  const cardH1 = hud.colW * 112 / 768 + hud.gap;
  const avail = panel.visible ? hud.availPanel : hud.availNoPanel;
  hud.cols = choices.length > 1 && choices.length * cardH1 > avail ? 2 : 1;
  const cw = hud.cols === 1 ? 768 : 512, font = hud.cols === 1 ? 31 : 38;
  const born = performance.now();
  choices.forEach((ch, i) => {
    const color = ch.color || '#8a93ff';
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 112 / cw), new THREE.MeshBasicMaterial({ map: makeButtonTexture(ch.label, color, false, cw, font), transparent: true, opacity: 0, depthWrite: false, depthTest: false, fog: false, side: THREE.DoubleSide }));
    m.userData = { action: ch.action, baseTex: m.material.map, hoverTex: makeButtonTexture(ch.label, color, true, cw, font), base: new THREE.Vector3(0, 0, -1), size: 0.001, slot: i, born: born + 450 + i * 70 };
    m.position.set(0, 0, -1);
    m.renderOrder = 11;
    ui.add(m); buttons.push(m);
  });
}
function updateButtons(dt) {
  const now = performance.now();
  for (const b of buttons) {
    const d = b.userData; if (!d.base) continue;
    const e = d.util ? 1 : easeOut((now - d.born) / 380);
    const lift = d.hover ? d.size * 0.04 : 0;
    b.position.x = d.base.x; b.position.y = d.base.y - (1 - e) * d.size * 0.12;
    b.position.z += (d.base.z + lift - b.position.z) * Math.min(1, dt * 12);
    b.material.opacity = e;
    const want = (d.hover ? 1.04 : 1) * (now - (d.pressed || 0) < 140 ? 0.94 : 1);
    d.k = (d.k ?? 1) + (want - (d.k ?? 1)) * Math.min(1, dt * 14);
    b.scale.setScalar(Math.max(0.001, d.size * d.k));
  }
}

/* ---------- HUD layout ----------
   Desktop: the interface rides with the camera like a game HUD, so it is always fully on screen, flat and
   readable at any window size, wherever you look. It sits in a column on the side away from the person you
   are with, and slides across if they are on that side.
   VR/MR: the same layout on a comfortable virtual "screen" ~0.9 m in front of you (world-anchored, follows
   your head when you turn away). */
const hud = { panelR: 300 / 1024, panelW: 0.5, battS: 1, colW: 0.5, gap: 0.012, cols: 1, availPanel: 9, availNoPanel: 9, side: -1, sideT: -1 };
const _hp = new THREE.Vector3();
function hudTarget() {
  if (sceneName === 'office') return therapist;
  if (sceneName === 'park') return dialogue.who || (leo.visible ? leo : sami.visible ? sami : null);
  return null;
}
function layoutHUD(dt) {
  const xr = renderer.xr.isPresenting;
  let D, halfH, halfW;
  if (xr) { D = 0.9; halfH = 0.36; halfW = 0.68; }
  else {
    D = 1; halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * D; halfW = halfH * camera.aspect;
    camera.getWorldPosition(ui.position); camera.getWorldQuaternion(ui.quaternion);
    // keep the person you are with clear: the column goes on the other side of the screen
    const t = hudTarget();
    if (t && t.visible) {
      if (t.userData.head) t.userData.head.getWorldPosition(_hp); else t.getWorldPosition(_hp).y += 1.2;
      _hp.project(camera);
      if (_hp.z < 1 && Math.abs(_hp.x) < 1.2) { if (_hp.x < -0.1) hud.side = 1; else if (_hp.x > 0.1) hud.side = -1; }
    } else hud.side = -1;
  }
  hud.sideT += (hud.side - hud.sideT) * Math.min(1, dt * 5);
  const H = halfH * 2, m = H * 0.035, z = -D;
  const colW = Math.min(0.36 * halfW * 2, 0.62 * H), outer = halfW - m;
  // lay out for the target side, then slide the whole block across while it switches sides
  const s = hud.side, shift = (hud.sideT - hud.side) * (outer - colW / 2), cx = s * (outer - colW / 2) + shift;
  hud.colW = colW; hud.gap = H * 0.012;

  // social battery in the outer top corner, Calm Corner + Voice beside it
  const battD = H * 0.12, topY = halfH - m;
  battGroup.position.set(s * (outer - battD * 0.5) + shift, topY - battD * 0.5, z);
  hud.battS = battD / 0.15;
  const uW = Math.min(colW - battD - m * 0.6, H * 0.3), uH = uW * 112 / 512, ux = s * (outer - battD - m * 0.6 - uW / 2) + shift;
  for (const [btn, dy] of [[calmBtn, 0.53], [voiceBtn, -0.53]]) { btn.userData.base.set(ux, topY - battD * 0.5 + uH * dy, z); btn.userData.size = uW; }

  // guide card under them, then the choice cards
  let y = topY - battD - m * 0.45;
  const pH = colW * hud.panelR;
  hud.panelW = colW;
  panel.position.set(cx, y - pH / 2, z);
  const bottom = -halfH + (xr ? m : H * 0.14); // leave room for the chat bar on desktop
  hud.availPanel = y - pH - m * 0.2 - bottom; hud.availNoPanel = y - bottom;
  if (panel.visible) y -= pH + m * 0.2;
  const cards = buttons.filter(b => !b.userData.util);
  if (cards.length) {
    const cols = hud.cols, gap = hud.gap;
    const cw = cols === 1 ? colW : (colW - gap) / 2, ch = cw * 112 / (cols === 1 ? 768 : 512);
    const rows = Math.ceil(cards.length / cols);
    const fit = Math.min(1, (y - bottom) / (rows * (ch + gap)));
    cards.forEach((b, i) => {
      const row = Math.floor(i / cols), col = i % cols, inRow = Math.min(cols, cards.length - row * cols);
      const x = cx + (col - (inRow - 1) / 2) * (cw + gap) * fit;
      b.userData.base.set(x, y - (row * (ch + gap) + ch / 2) * fit, z);
      b.userData.size = cw * fit;
    });
  }
  ui.updateMatrixWorld(true);
}

// Always-available utility buttons (left side)
function utilButton(label, y, action) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 112 / 512), new THREE.MeshBasicMaterial({ map: makeButtonTexture(label, '#9aa3c7', false, 512, 40), transparent: true, depthWrite: false, depthTest: false, fog: false, side: THREE.DoubleSide }));
  m.userData = { action, baseTex: m.material.map, hoverTex: makeButtonTexture(label, '#9aa3c7', true, 512, 40), util: true, base: new THREE.Vector3(0, y, -1), size: 0.2 };
  m.renderOrder = 11;
  ui.add(m); return m;
}
const calmBtn = utilButton('☁ Calm Corner', 0.06, () => enterCalmCorner());
const voiceBtn = utilButton('🔊 Voice: on', 0.0, () => {
  voiceOn = !voiceOn;
  if (!voiceOn) stopSpeaking();
  voiceBtn.userData.baseTex = makeButtonTexture(voiceOn ? '🔊 Voice: on' : '🔇 Voice: off', '#9aa3c7', false, 512, 40);
  voiceBtn.material.map = voiceBtn.userData.baseTex;
});

let pressLock = 0;
function press(btn) {
  const now = performance.now();
  if (!btn || now < pressLock) return;
  pressLock = now + 450;
  btn.userData.pressed = now;
  click();
  btn.userData.action?.();
}

// tiny on-device click sound
let audioCtx;
function click() {
  try {
    audioCtx = audioCtx || new AudioContext();
    const o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.frequency.value = 660; g.gain.setValueAtTime(0.06, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.12);
    o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.13);
  } catch { /* */ }
}
function chime() {
  try {
    audioCtx = audioCtx || new AudioContext();
    [523, 659, 784].forEach((f, i) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain(), t = audioCtx.currentTime + i * 0.12;
      o.frequency.value = f; g.gain.setValueAtTime(0.05, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      o.connect(g).connect(audioCtx.destination); o.start(t); o.stop(t + 0.5);
    });
  } catch { /* */ }
}

function showToast(text) {
  toast.textContent = text; toast.classList.add('visible');
  setTimeout(() => toast.classList.remove('visible'), 2600);
}

/* ---------- dialogue engine ---------- */
function say(speaker, text, choices) {
  drawPanel(speaker, text);
  speak(text, speaker === 'insight' || speaker === 'system' ? 'guide' : speaker);
  setChoices(choices);
}
function drain(amount) { battery = Math.max(0.1, battery - amount); }

function unlockInsight(id, text, next) {
  const fresh = !save.insights.includes(id);
  if (fresh) { save.insights.push(id); save.flowers += 1; addFlowerMesh(save.flowers - 1); }
  writeSave(); chime();
  showToast(fresh ? `✦ New insight (${save.insights.length} found) · a flower grows in your garden` : '✦ Insight revisited · try different choices to discover new ones');
  say('insight', text, [{ label: 'Continue', action: next, color: '#2f856a' }]);
}

let sceneName = 'office';
let uiYawOffset = 0;
function goTo(name) {
  sceneName = name;
  office.visible = name === 'office';
  park.visible = name === 'park';
  calm.visible = name === 'calm';
  // in the park the characters sit ahead-right, so the dialogue panel moves to the left and never covers them
  uiYawOffset = name === 'park' ? 0.12 : 0;
}

/* ---------- story beats ---------- */
const MISSIONS = [
  'Say hello to one person tomorrow.',
  'Ask someone one follow-up question about their day.',
  'Give one genuine compliment.',
  'When you feel rushed, take one slow breath before you answer.'
];

function begin() {
  goTo('office');
  save.sessions += 1; writeSave();
  if (save.mission) {
    say('therapist', `Welcome back. Last time your real-world mission was: "${save.mission}" How did it go?`, [
      { label: 'I did it!', action: () => { save.flowers += 0; chime(); say('therapist', 'That is wonderful. Small steps are how big changes happen.', [{ label: 'Continue', action: checkIn }]); } },
      { label: 'Not yet', action: () => say('therapist', 'That is okay. There is no deadline on growth. It is still there for you.', [{ label: 'Continue', action: checkIn }]) }
    ]);
  } else {
    say('therapist', 'Welcome. This is your space, and we will go at your pace. Click an answer, or type or speak below whenever you like.', [
      { label: 'Okay', action: checkIn }
    ]);
  }
}

/* ---------- Tone Coach (Gemini audio understanding through Firebase AI Logic) ---------- */
const ANXIOUS = /anxi|distress|fear|nerv|awkward|confus|doubt|sad|tired|embarrass|horror|pain/i;
const STEADY = /calm|content|relief|determin|concentrat|interest|clear|steady|confident|warm|soft|joy|satisf/i;
function describeTone(r) {
  const ex = (r.expressions || []).map(e => `${e.name} ${Math.round(e.p * 100)}%`).join(', ') || 'no clear expression';
  const vo = (r.voice || []).map(e => e.name).join(', ');
  return `Tone Coach heard: ${ex}${vo ? `. Voice: ${vo}` : ''}.`;
}
function toneCheck(promptText, onResult, onCancel) {
  clearButtons();
  drawPanel('guide', `🎙 ${promptText} — speak now (4 seconds)…`);
  speak('Speak now.', 'guide');
  setTimeout(() => {
    measureTone(4).then(r => onResult(r)).catch(err => {
      say('guide', `Tone Coach is unavailable right now (${err.message}). No problem — you can choose with buttons instead.`, [{ label: 'Continue', action: onCancel }]);
    });
    setTimeout(() => drawPanel('guide', '⏳ Listening… then asking Gemini how your voice sounded.'), 4000);
  }, 900);
}

/* ---------- Live conversation: characters powered by Firebase AI Logic (hybrid: Gemini Nano on device, cloud fallback) ---------- */
const pick = a => a[Math.floor(Math.random() * a.length)];
const PERSONA = {
  sami: () => `You are Sami, a kind but anxious 19-year-old university design student, sitting on a park bench in a calm park with cherry trees, a pond, a bird bath and old oaks. When nervous you ramble, over-explain and apologise; when someone is patient and kind you slowly relax and become funny, warm and curious. Bluntness, pressure or being ignored makes you more anxious. Something on your mind today: ${pick([
    'a typography poster due Friday that you secretly think is brilliant', 'your cat Pixel, who learned to open the fridge', 'you just started learning the ukulele, badly',
    'you spilled coffee on your sketchbook this morning', 'you have a café shift later and dread the rush', 'you are designing a board game with a friend',
    'your mum keeps texting you about eating vegetables', 'you are trying to photograph every bird in this park'])}.`,
  leo: () => `You are Leo, a 32-year-old busy, impatient professional and the user's next-door neighbour (your music sometimes plays past midnight), cutting through the park between meetings, glancing at your smartwatch. You are curt but not cruel. You respect people who are calm, clear and direct, and you soften (even show a dry sense of humour) when they are. Rambling, over-apologising or aggression make you dismissive. Something on your mind today: ${pick([
    'a client call in eleven minutes', 'your flight tonight got delayed', 'your team just shipped a product late', 'you skipped lunch again', 'your sister asked you to give a speech at her wedding'])}.`
};
const MOMENTS = {
  sami: ['a robin just landed on the bird bath next to the bench', 'your phone buzzed: a message from your mum', 'a dog ran past chasing a ball and nearly hit the bench', 'a gust of wind blew cherry petals all over you', 'you dropped your pen and it rolled under the bench', 'you just remembered you left your umbrella at the café', 'a duck on the pond made a very loud noise'],
  leo: ['your smartwatch buzzed with a meeting reminder', 'someone on a bike rang their bell right behind you', 'you just got an email that made you sigh', 'a cherry petal landed on your blazer and you brushed it off']
};
const OPENERS = {
  sami: ["Oh! Hi. Sorry, I didn't see you there. I'm Sami. I was just — sorry, I'm rambling. How are you?",
    "Oh — hey! Sorry, is this your bench? I can move. I'm Sami, by the way. Sorry. Hi.",
    "Hi! Sorry, I was just talking to that robin. Not, like, talking talking. I'm Sami. Sorry."]
};
const FIRST_OPTIONS = {
  sami: ['Hi Sami! No need to apologise.', 'Do you come to this park often?', 'Uh… why do you keep saying sorry?'],
  leo: ["Hi Leo, I'd like two minutes of your time.", "Sorry, sorry, I know you're busy, I just…", 'Can you at least look at me when I talk?']
};
const MOOD_REACTION = { nervous: 'nervous', hurt: 'nervous', annoyed: 'nervous', relieved: 'relieved', happy: 'happy', calm: null };

// Chat bar (desktop): type or talk to whoever you are with, any time. In VR, use the 🎤 button.
let activeTalk = null; // set while a live conversation is running: (text, tone) => void
const chatBar = document.createElement('form');
chatBar.id = 'chat-bar';
chatBar.innerHTML = `
  <button type="button" class="mic" title="Hold a 5-second voice message">🎤</button>
  <input maxlength="220" autocomplete="off" placeholder="Ask your guide anything…" />
  <button type="submit" class="send">Send</button>`;
document.body.appendChild(chatBar);
const chatStyle = document.createElement('style');
chatStyle.textContent = `
  #chat-bar { position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%); z-index: 20; display: none; gap: 10px; align-items: center;
    width: min(760px, 94vw); padding: 10px; border-radius: 22px; background: rgba(16,18,32,0.78); backdrop-filter: blur(14px);
    border: 1px solid rgba(255,255,255,0.16); box-shadow: 0 10px 40px rgba(0,0,0,0.35); }
  #chat-bar input { flex: 1; padding: 14px 16px; font: 19px system-ui, sans-serif; color: #fff; background: rgba(255,255,255,0.08);
    border: 1px solid rgba(255,255,255,0.18); border-radius: 14px; outline: none; }
  #chat-bar input::placeholder { color: rgba(255,255,255,0.6); }
  #chat-bar input:focus { border-color: #8a93ff; box-shadow: 0 0 0 3px rgba(138,147,255,0.25); }
  #chat-bar button { font: 600 18px system-ui, sans-serif; border: 0; border-radius: 14px; cursor: pointer; color: #fff; padding: 14px 18px; }
  #chat-bar .mic { background: #2f856a; font-size: 22px; padding: 11px 15px; }
  #chat-bar .mic.rec { background: #d9534f; animation: recpulse 1s infinite; }
  #chat-bar .send { background: #5b65c7; }
  @keyframes recpulse { 50% { box-shadow: 0 0 0 8px rgba(217,83,79,0.25); } }`;
document.head.appendChild(chatStyle);
const chatInput = chatBar.querySelector('input'), chatMic = chatBar.querySelector('.mic');
function setChatTarget(name) { chatInput.placeholder = name ? `Say something to ${name}…` : 'Ask your guide anything…'; }
function showChatBar(on) { chatBar.style.display = on ? 'flex' : 'none'; }
function needAI() {
  if (aiReady) return false;
  showToast('Free talk needs Firebase AI Logic. Add your Firebase config to switch it on.');
  return true;
}
function submitLine(text, tone) {
  if (!text) return;
  if (needAI()) return;
  if (activeTalk) activeTalk(text, tone); else talkToGuide(text);
}
chatBar.addEventListener('submit', e => { e.preventDefault(); const t = chatInput.value.trim(); chatInput.value = ''; submitLine(t); });
chatInput.addEventListener('keydown', e => e.stopPropagation()); // typing must not move the camera
chatMic.addEventListener('click', () => {
  if (needAI() || chatMic.classList.contains('rec')) return;
  chatMic.classList.add('rec'); showToast('🎤 Listening for 5 seconds…');
  measureTone(5).then(r => {
    chatMic.classList.remove('rec');
    const tone = [...(r.voice || []).map(v => v.name), ...(r.expressions || []).slice(0, 2).map(e => e.name)].join(', ');
    if (!r.transcript?.trim()) return showToast('I did not catch any words. Try again a little closer to the mic.');
    submitLine(r.transcript.trim(), tone);
  }).catch(err => { chatMic.classList.remove('rec'); showToast(`Mic not available: ${err.message}`); });
});

// Talk to your guide at any moment; afterwards the story continues where it was.
const guideHistory = [];
function talkToGuide(text) {
  const resume = currentChoices;
  clearButtons();
  drawPanel('guide', `You: "${text}"  ·  your guide is thinking…`);
  guideReply({ history: guideHistory, userText: text, context: `${sceneName} scene. On screen: "${dialogue.text}"` }).then(r => {
    guideHistory.push({ who: 'User', text }, { who: 'Guide', text: r.text });
    showSource(r.source);
    say('therapist', r.text, resume);
  }).catch(err => say('guide', `Your guide can't answer right now (${err.message}).`, resume));
}

let lastSourceShown = null;
function showSource(src) {
  if (!src || src === lastSourceShown) return;
  lastSourceShown = src;
  showToast(src === 'on_device' ? '⚡ Running on your device (Gemini Nano)' : '☁ Running in the cloud (Gemini via Firebase)');
}

/**
 * A live, unpredictable conversation. Every reply, mood and suggested line comes from Gemini through
 * Firebase AI Logic; the character's mood drives their animation. onFinish({ comfort, turns, history }).
 */
function liveTalk(who, { opener, onFinish }) {
  const name = who === 'leo' ? 'Leo' : 'Sami';
  const persona = PERSONA[who]();
  const history = [{ who: name, text: opener }];
  const moments = [...MOMENTS[who]];
  let comfort = 0, turns = 0, options = FIRST_OPTIONS[who];
  const setMood = mood => {
    const m = mood === 'happy' || mood === 'relieved' ? 1 : mood === 'calm' ? 0 : -1;
    if (who === 'sami') { sami.userData.mood = m; const r = MOOD_REACTION[mood]; if (r) samiReact(r); }
    else leo.userData.mood = m;
  };
  const done = r => { activeTalk = null; setChatTarget(null); onFinish(r); };
  const menu = () => {
    const ch = options.map(o => ({ label: `"${o}"`, action: () => send(o) }));
    if (renderer.xr.isPresenting) ch.push({ label: '🎤 Say it out loud', color: '#2f856a', action: voiceTurn });
    ch.push({ label: `💡 What is ${name} feeling?`, color: '#7b5ea7', action: hint });
    if (turns >= 2) ch.push({ label: '✓ Finish the conversation', color: '#41499e', action: () => done({ comfort, turns, history }) });
    setChoices(ch);
  };
  const send = (text, tone) => {
    clearButtons();
    drawPanel('guide', `You: "${text}"${tone ? `  (${tone})` : ''}  ·  ${name} is thinking…`);
    const moment = Math.random() < 0.35 && moments.length ? moments.splice(Math.floor(Math.random() * moments.length), 1)[0] : null;
    const userText = tone ? `${text} [the user's voice sounded: ${tone}]` : text;
    characterTurn({ persona, history, userText, moment }).then(r => {
      history.push({ who: 'User', text }, { who: name, text: r.reply });
      comfort += r.comfort; turns++;
      energy(r.comfort * 0.05 - 0.02, r.comfort > 0 ? 'they felt safer' : r.comfort < 0 ? 'tension' : 'small talk');
      setMood(r.mood); showSource(r.source);
      options = r.options.length ? r.options : options;
      say(who, r.reply, []); menu();
    }).catch(err => say('guide', `${name} can't hear you right now (${err.message}).`, [{ label: 'Try again', action: menu }, { label: 'Continue the story', action: () => done({ comfort, turns, history, failed: true }) }]));
  };
  const voiceTurn = () => {
    clearButtons();
    drawPanel('guide', `🎤 Speak to ${name} now (5 seconds)…`);
    measureTone(5).then(r => {
      const tone = [...(r.voice || []).map(v => v.name), ...(r.expressions || []).slice(0, 2).map(e => e.name)].join(', ');
      if (!r.transcript?.trim()) return say('guide', 'I did not catch any words. Try again a little closer to the mic?', [{ label: 'Back', action: menu }]);
      send(r.transcript.trim(), tone);
    }).catch(err => say('guide', `The mic is not available (${err.message}). You can tap or type instead.`, [{ label: 'Back', action: menu }]));
  };
  const hint = () => {
    clearButtons(); drawPanel('guide', '💡 Thinking about what you are seeing…');
    guideHint({ name, history }).then(h => { showSource(h.source); say('guide', h.text, []); menu(); })
      .catch(() => { say('guide', `Watch ${name}'s words and pace: fast and apologetic usually means nervous; short and clipped usually means stressed.`, []); menu(); });
  };
  activeTalk = send; setChatTarget(name);
  say(who, opener, []); menu();
}

function checkIn() {
  say('therapist', 'Before we start — how are you arriving today?', [
    { label: '🎙 Say it out loud (Tone Coach)', color: '#2f856a', action: () => toneCheck('Tell me how you are feeling today', r => {
      const top = (r.expressions || []).map(e => e.name).join(' ') + ' ' + (r.voice || []).map(e => e.name).join(' ');
      const anxious = ANXIOUS.test(top);
      setWeather(anxious ? 'nervous' : 'calm');
      say('therapist', `${describeTone(r)} ${anxious ? 'I hear some tension in your voice. Let us breathe together first.' : 'You sound fairly settled. A good place to begin.'}`, [
        anxious ? { label: 'Breathe with me', action: () => breathing(3, intro) } : { label: 'Continue', action: intro },
        { label: 'Skip', action: intro }
      ]);
    }, checkIn) },
    { label: "I'm nervous", action: () => { setWeather('nervous'); say('therapist', 'Thank you for telling me. Most people are. Let us take three slow breaths together first.', [{ label: 'Breathe with me', action: () => breathing(3, intro) }, { label: 'Skip for now', action: intro }]); } },
    { label: 'I feel calm', action: () => { setWeather('calm'); say('therapist', 'That is a good place to begin. Notice the sun in the room? The world here reflects how you feel.', [{ label: 'Continue', action: intro }]); } },
    { label: "I'm not sure", action: () => { setWeather('unsure'); say('therapist', 'That is okay. You do not have to know yet. Want to take a few slow breaths?', [{ label: 'Breathe with me', action: () => breathing(3, intro) }, { label: 'Let us start', action: intro }]); } }
  ]);
}

let breath = null;
function breathing(cycles, done) {
  breathOrb.visible = true;
  breath = { start: performance.now(), cycles, done };
  clearButtons();
  setChoices([{ label: 'Finish early', action: endBreathing }]);
  drawPanel('therapist', 'Breathe in as the light grows… and out as it shrinks. (4 seconds in, 4 seconds out)');
  speak('Breathe in as the light grows, and out as it shrinks.');
}
function endBreathing() {
  if (!breath) return;
  const done = breath.done; breath = null; breathOrb.visible = false;
  energy(0.3, 'deep breaths');
  if (weather === 'nervous') setWeather('unsure');
  done?.();
}

function intro() {
  say('therapist', 'Let us start small. I am going to take you to a park. Someone there is about to say hello. Notice how they speak — not just what they say.', [
    { label: 'Take me there', action: samiScene }
  ]);
}

/* ---------- Scripted conversations (no AI needed) ----------
   Every choice changes how the other person feels (hidden comfort) and how much energy it costs you
   (the social battery, with the reason shown). Topics, surprise moments and lines are picked at random,
   so no two runs are the same, and the insight at the end is built from what you actually did. */
const shuffle = a => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
let talkResume = null, lowWarned = false, talkToken = 0;

function energy(d, why) {
  if (!d) return;
  battery = Math.max(0.05, Math.min(1, battery + d));
  battReason = why || '';
  if (battery < 0.2) showToast('🔋 Running on empty. Real conversations cost energy. The ☁ breather button is right there.');
}
const HINT = {
  sami: c => c <= 0 ? "Look at his 'sorry's and how fast he talks. He's bracing for rejection. Something warm and patient will help more than anything clever."
    : c < 3 ? "He's starting to relax: he's sharing details now. A curious follow-up question about HIS thing will open him up."
      : "He feels safe with you now. Listen for what's underneath the jokes. This is where real connection happens.",
  leo: c => c < 0 ? "Leo's guard is up. Short, calm and specific works better than long or loud. If you got sharp, owning it can turn this around."
    : "Leo isn't angry, he's busy. He respects people who say exactly what they need in one breath, without apologising for it."
};
function talkMenu(S, choices, resume) {
  talkResume = resume;
  const name = S.who === 'leo' ? 'Leo' : 'Sami';
  const list = shuffle(choices);
  list.push({ label: `💡 What is ${name} feeling?`, color: '#7b5ea7', action: () => say('guide', HINT[S.who](S.comfort), list) });
  if (battery < 0.35) {
    list.push({ label: '☁ I need a breather', color: '#5b8fb0', action: enterCalmCorner });
    if (!lowWarned) { lowWarned = true; showToast('🔋 Your social battery is low. That is real: conversations cost energy. Taking a breather is a skill, not a failure.'); }
  }
  return list;
}
function applyFx(S, fx, label) {
  S.comfort += fx.c || 0;
  energy(fx.e, fx.why);
  fx.stat?.(S);
  if ((fx.c || 0) < 0 && !S.lowLine) S.lowLine = label;
  if (S.comfort >= 2 && !S.settled) S.settled = true;
  const ch = S.who === 'leo' ? leo : sami;
  ch.userData.mood = S.comfort >= 2 ? 1 : S.comfort < 0 ? -1 : 0;
  if (S.who === 'sami' && fx.react) samiReact(fx.react);
}
const opt = (S, label, fx, next) => ({ label, color: fx.color, action: () => { applyFx(S, fx, label); next(); } });
function countSorry(S, text) {
  if (S.who !== 'sami') return;
  const n = (text.match(/sorry/gi) || []).length;
  if (S.settled) S.sorryAfter += n; else S.sorryBefore += n;
}
function cSay(S, text, choices) { talkToken++; countSorry(S, text); say(S.who, text, talkMenu(S, choices, () => cSay(S, text, choices))); }
function cThen(S, text, next) {
  const tok = ++talkToken; countSorry(S, text);
  talkResume = next;
  say(S.who, text, []);
  const ms = voiceOn ? text.length * 62 + 900 : text.length * 22 + 1900;
  setTimeout(() => { if (tok === talkToken && sceneName === 'park') next(); }, ms);
}
const stars = c => { const n = c >= 6 ? 5 : c >= 4 ? 4 : c >= 2 ? 3 : c >= 0 ? 2 : 1; return '★'.repeat(n) + '☆'.repeat(5 - n); };
function pickInsight(cands) {
  const fresh = cands.find(c => !save.insights.includes(c.id));
  return fresh || cands[Math.floor(Math.random() * cands.length)];
}

/* Sami — the anxious rambler */
const SAMI_TOPICS = [
  { hook: "My cat Pixel learned to open the fridge this week. Sorry. That's… random.", ask: '"Wait. Your cat opens the fridge?"',
    follow: "She hooks her paw on the handle and just leans back. I came home and she was sitting INSIDE it. Eating cheese. Like a tiny landlord.",
    ask2: '"Does she do any other tricks?"', follow2: "She steals hair ties. Only hair ties. I don't own any hair ties. Where does she GET them?",
    deep: "Honestly? She's who I talk to most days. Uni's been kind of… quiet. I don't really know anyone here yet.",
    joke: '"Well, now you know me. And I know Pixel. That\'s two."', jokeReply: "Ha! Okay. Two is a lot more than zero. Sorry. I mean, thanks.", bye: '"Say hi to Pixel for me."' },
  { hook: "I've been learning ukulele. Badly. My neighbour knocked on the wall. Twice. Sorry.", ask: '"How long have you been playing?"',
    follow: "Three weeks! I know three chords. But you can play, like, four hundred songs with three chords, so technically I'm… sorry, I'm explaining ukulele to you.",
    ask2: '"What song are you learning?"', follow2: "'Over the Rainbow'. Everyone learns it first. My version is more… over the drizzle.",
    deep: "I wanted to play at my friend's birthday. But when people watch me, my hands just… stop working.",
    joke: '"Play it for the heron first. Tough crowd, great practice."', jokeReply: "Ha! He would absolutely boo me. Okay. Heron first. Sorry, I mean, deal.", bye: '"Play me a song next time."' },
  { hook: "I have a typography poster due Friday. Sorry, that's boring.", ask: '"What\'s the poster about?"',
    follow: "It's one letter. A giant lowercase g. Everyone thinks it's weird. I secretly think it's the best thing I've ever made.",
    ask2: '"Why a lowercase g?"', follow2: "It's the only letter with glasses! Look at it. Two loops. It's a little nerd. I relate to it.",
    deep: "My tutor looked at it and said 'interesting'. Just 'interesting'. I've been thinking about that word for four days.",
    joke: '"\'Interesting\' is tutor for \'I wish I\'d thought of it.\'"', jokeReply: "Ha! Oh, I'm writing that down. That's going on the poster. Small. Very small.", bye: '"Good luck with the g!"' },
  { hook: "I'm trying to photograph every bird in this park. I'm at eleven. Sorry, it's a weird hobby.", ask: '"Eleven! Which one is next?"',
    follow: "A heron. He comes at dusk and just stares at you. Very judgemental. I respect him.",
    ask2: '"What was number eleven?"', follow2: "A wren. Tiny, furious, the loudest thing in the whole park. Honestly? Role model.",
    deep: "It's nice. Birds don't care if you're awkward. People kind of… do.",
    joke: '"I promise to be less judgemental than the heron."', jokeReply: "Ha! That's a low bar, but… thank you. Genuinely.", bye: '"Good luck finding the heron."' }
];
const SAMI_MOMENTS = [
  { short: 'the robin landed on the bird bath', react: 'happy', line: "Oh! Oh, look, the robin's back on the bird bath. Sorry. I get really excited about birds.",
    share: '"Ha, it\'s splashing everywhere."', shareReply: "It does this every day! Little bath goblin. Sorry, I mean, it's cute." },
  { short: 'the dog nearly crashed into the bench', react: 'nervous', line: "Whoa! Sorry. That dog nearly took out the whole bench! Are you okay?",
    share: '"I\'m fine! That dog was on a mission."', shareReply: "A mission! Yeah. Ball or nothing. Honestly, I respect the commitment." },
  { short: 'the wind covered him in petals', react: 'nervous', line: "Oh no. I'm covered in petals. Sorry. Do I look like a wedding?",
    share: '"A little. It suits you."', shareReply: "Ha! Okay. I'll take it. Petal guy. That's me now." },
  { short: 'his mum texted about vegetables', react: 'nervous', line: "Sorry, that's my mum. She's asking if I've eaten a vegetable today. I haven't.",
    share: '"Tell her the petals count."', shareReply: "Ha! I'm sending that. She's going to hate it. Thank you." },
  { short: 'the duck yelled at you both', react: 'happy', line: "Did… did that duck just yell at us? Sorry. I think we're in its spot.",
    share: '"I think we owe it an apology."', shareReply: "Sorry, duck. See? I apologise to everyone. Even ducks." }
];

function samiScene() {
  goTo('park'); sami.visible = true; leo.visible = false; lowWarned = false;
  energy(-0.08, 'meeting someone new');
  const opener = pick(OPENERS.sami);
  if (aiReady) return liveTalk('sami', { opener, onFinish: samiAfterTalk });
  samiScripted(opener);
}
let lastSami = null;
function samiScripted(opener) {
  const S = lastSami = { who: 'sami', comfort: 0, q: 0, named: false, disclosed: false, laughs: 0, bid: false, empathy: false, repaired: false,
    settled: false, sorryBefore: 0, sorryAfter: 0, lowLine: null, deepDone: false, rescueDone: false, askedBack: false,
    start: battery, topic: pick(SAMI_TOPICS), moment: pick(SAMI_MOMENTS) };
  cSay(S, opener, [
    opt(S, '"Hi! No need to apologise. I\'m good, you?"', { c: 1, e: 0.03, why: 'warm start', react: 'relieved' }, () => samiHook(S, pick(['Oh! Good. Yeah. Good, thanks.', "Oh, thanks. Yeah, I'm okay."]))),
    opt(S, '"Hey! What brings you to the park?"', { c: 1, e: -0.02, why: 'small talk', stat: s => s.q++ }, () => samiHook(S, 'Oh, um, I come here most days, actually.')),
    opt(S, '"…Hi."', { c: -1, e: -0.05, why: 'awkward pause' }, () => samiHook(S, '…Right. Yeah. Hi. Sorry. Um.')),
    opt(S, '"Why are you apologising?"', { c: -2, e: -0.08, why: 'tension', react: 'nervous' }, () => samiHook(S, "Oh, sorry. I mean, I don't know. Habit. Sorry. Oh no, I did it again."))
  ]);
}
function samiHook(S, lead) {
  const T = S.topic;
  const others = shuffle([
    opt(S, '"You seem a little nervous. That\'s okay, no rush."', { c: 2, e: 0.05, why: 'you named it', react: 'relieved', stat: s => { s.named = true; } },
      () => cThen(S, pick(["…Is it that obvious? Sorry. I mean, thanks. That actually helps.", 'Ha. Yeah. A bit. Thanks for saying it like that.']), () => samiFollowOrMoment(S))),
    opt(S, '"Honestly? I ramble too when I meet people."', { c: 1, e: 0.02, why: 'you opened up', stat: s => { s.disclosed = true; } },
      () => cThen(S, 'Really? Oh, thank goodness. I thought it was just me.', () => samiFollowOrMoment(S))),
    opt(S, '"Anyway… nice weather, huh?"', { c: -1, e: -0.05, why: 'topic dropped' }, () => cThen(S, "Oh. Yeah. Weather. It's… weather. Sorry.", () => samiMoment(S))),
    opt(S, '📱 Check your phone', { c: -2, e: -0.06, why: 'you checked out', react: 'nervous' }, () => cThen(S, "…Sorry. I'll let you… you're busy. Sorry.", () => samiMoment(S)))
  ]).slice(0, 3);
  cSay(S, `${lead} ${T.hook}`, [opt(S, T.ask, { c: 2, e: 0.05, why: 'he lit up', react: 'happy', stat: s => s.q++ }, () => samiFollow(S)), ...others]);
}
function samiFollowOrMoment(S) { if (Math.random() < 0.5) samiFollow(S, true); else samiMoment(S); }
function samiFollow(S, offered) {
  const T = S.topic;
  cSay(S, offered ? `Anyway! ${T.follow}` : T.follow, [
    opt(S, '"Ha! That\'s brilliant."', { c: 1, e: 0.05, why: 'shared a laugh', react: 'happy', stat: s => s.laughs++ }, () => cThen(S, "Right?! Sorry, I mean, yes. It's ridiculous. I love it.", () => samiMoment(S))),
    opt(S, T.ask2, { c: 1, e: 0.03, why: 'curious', stat: s => s.q++ }, () => cThen(S, T.follow2, () => samiMoment(S))),
    opt(S, '"Cool. Anyway, I had the weirdest week…"', { c: -1, e: -0.04, why: 'made it about you' }, () => cThen(S, 'Oh! Yeah, sorry, go ahead. …', () => samiMoment(S))),
    opt(S, '"Hm."', { c: -1, e: -0.04, why: 'flat reply' }, () => cThen(S, "…Yeah. Sorry. It's not that interesting.", () => samiMoment(S)))
  ]);
}
function samiMoment(S) {
  const M = S.moment;
  samiReact(M.react);
  if (/dog/.test(M.short)) critters.dogDash();
  if (/robin/.test(M.short)) critters.birdSplash();
  if (/duck/.test(M.short)) critters.duckQuack();
  cSay(S, M.line, [
    opt(S, M.share, { c: 1, e: 0.05, why: 'shared the moment', react: 'happy', stat: s => { s.laughs++; s.bid = true; } }, () => cThen(S, M.shareReply, () => samiDeep(S))),
    opt(S, '(Ignore it and wait)', { e: -0.02, why: 'moment missed' }, () => cThen(S, pick(['Sorry. Anyway.', '…Anyway. Sorry. Where was I?']), () => samiDeep(S))),
    opt(S, '"Uh… okay."', { c: -1, e: -0.04, why: 'awkward' }, () => cThen(S, 'Sorry. Yeah. Never mind.', () => samiDeep(S)))
  ]);
}
function samiDeep(S) {
  const T = S.topic;
  if (S.comfort >= 3 && !S.deepDone) {
    S.deepDone = true;
    return cSay(S, T.deep, [
      opt(S, '"That sounds hard. I\'m really glad you told me."', { c: 2, e: 0.06, why: 'real connection', react: 'relieved', stat: s => { s.empathy = true; } },
        () => cThen(S, pick(["…Thanks. Wow. I don't usually say that stuff out loud.", 'Yeah. It is. Huh. It feels lighter, saying it.']), () => samiEnd(S))),
      opt(S, '"I get that. New places are hard for me too."', { c: 1, e: 0.04, why: 'you related', stat: s => { s.disclosed = true; } },
        () => cThen(S, 'Wait, really? You seem so calm. Okay. That helps, actually.', () => samiEnd(S))),
      opt(S, '"You should just join a club or something."', { e: -0.03, why: 'advice too soon' }, () => cThen(S, 'Yeah… maybe. Sorry. People say that a lot.', () => samiEnd(S))),
      opt(S, T.joke, { c: 1, e: 0.05, why: 'made him laugh', react: 'happy', stat: s => s.laughs++ }, () => cThen(S, T.jokeReply, () => samiEnd(S)))
    ]);
  }
  if (S.comfort <= 0 && !S.rescueDone) {
    S.rescueDone = true; samiReact('nervous');
    return cSay(S, pick(['Sorry, I should probably go. I have a… thing. A café thing.', "I'm being weird. Sorry. I'll… I should go."]), [
      opt(S, '"Wait. Sorry if I was a bit short. I\'d actually like to hear more."', { c: 3, e: -0.03, why: 'repair takes courage', react: 'relieved', stat: s => { s.repaired = true; } },
        () => cThen(S, "Oh. …Really? Okay. Okay, I can stay a minute.", () => samiDeep(S))),
      opt(S, '"Okay. Nice meeting you, Sami."', {}, () => samiEnd(S)),
      opt(S, '"Fine."', { c: -1, e: -0.05, why: 'cold goodbye' }, () => samiEnd(S))
    ]);
  }
  if (!S.askedBack) {
    S.askedBack = true;
    return cSay(S, pick(["Sorry, I've been talking this whole time. What about you? What do you do for fun?", "Wait, I haven't asked you anything. Sorry! What do you like doing?"]), [
      opt(S, '"Long walks. Places like this, actually."', { c: 1, e: 0.03, why: 'you shared', stat: s => { s.disclosed = true; } },
        () => cThen(S, pick(["Oh nice! Then you've probably met the heron. He judges everyone equally.", "Same! This is the best bench. Don't tell anyone."]), () => samiDeep(S))),
      opt(S, '"Oh, nothing much."', { c: -1, e: -0.03, why: 'closed off' }, () => cThen(S, 'Oh. Okay. Sorry.', () => samiDeep(S))),
      opt(S, '"Not much! But I want to hear more about yours."', { c: 1, e: 0.02, why: 'curious', stat: s => s.q++ }, () => cThen(S, 'Ha! Okay. You asked for it.', () => samiDeep(S)))
    ]);
  }
  samiEnd(S);
}
function samiEnd(S) {
  talkResume = null; talkToken++;
  const go = () => samiInsight(S);
  if (S.comfort >= 3) {
    samiReact('happy'); energy(0.05, 'good goodbye');
    say('sami', pick(["This was… really nice. I didn't say sorry for, like, five whole minutes. Same bench tomorrow?", "Okay, I have to get to my shift, but this was nice. Really nice. Will you be here tomorrow?"]),
      [{ label: '"Same bench tomorrow."', action: go, color: '#2f856a' }, { label: S.topic.bye, action: go }]);
  } else if (S.comfort >= 1) {
    say('sami', "Okay, I should get going. It was nice to meet you. Sorry, I mean, it WAS nice. No sorry.", [{ label: '"Bye, Sami!"', action: go }]);
  } else {
    samiReact('nervous');
    say('sami', pick(['Okay. Bye. Sorry.', "I'll… see you around. Sorry."]), [{ label: '(Watch him go)', action: go }]);
  }
}
function samiInsight(S) {
  const used = Math.round((S.start - battery) * 100);
  const head = `Connection ${stars(S.comfort)} · battery ${used >= 0 ? `−${used}` : `+${-used}`}. `;
  const c = [];
  if (S.repaired) c.push({ id: 'sami-repair', text: `It went wrong, and you came back: "sorry if I was a bit short." Sami went from leaving to staying. Relationship researchers found that repairing a moment matters more than never making mistakes (Gottman).` });
  if (S.named) c.push({ id: 'sami-naming', text: `You named what he was feeling, gently. Sami said "sorry" ${S.sorryBefore} times before he relaxed and ${S.sorryAfter} after. Putting feelings into words turns down the brain's alarm system (Lieberman, 2007).` });
  if (S.q >= 2) c.push({ id: 'sami-followup', text: `You asked ${S.q} questions about his life, and each one made him talk longer and apologise less. In a study of thousands of chats, people who asked more follow-up questions were liked more (Huang et al., Harvard, 2017).` });
  if (S.bid) c.push({ id: 'sami-bids', text: `When ${S.moment.short}, you joined in instead of ignoring it. Psychologists call tiny moments like that "bids" for connection. People who turn toward them build closer relationships (Gottman).` });
  if (S.disclosed || S.empathy) c.push({ id: 'sami-disclosure', text: `You shared a bit of yourself, and Sami relaxed. Closeness grows when both people open up a little at a time: it's the idea behind the famous "36 questions" study (Aron et al., 1997).` });
  if (S.comfort <= 0) c.push({ id: 'sami-spotlight', text: `It got tense${S.lowLine ? ` after ${S.lowLine}` : ''}. Anxious people already expect rejection, so short replies land hard. And Sami will replay this far more than you will: we all overestimate how much others notice our awkward moments (the "spotlight effect", 2000).` });
  c.push({ id: 'liking-gap', text: `After a first chat, people almost always underestimate how much the other person liked them (the "liking gap", Boothby et al., 2018). Sami is probably at home right now worrying he talked too much. You likely did better than you think.` });
  save.trust.sami += S.comfort >= 3 ? 1 : 0; writeSave();
  const i = pickInsight(c);
  unlockInsight(i.id, head + i.text, samiDebrief);
}
function samiAfterTalk({ comfort, failed }) {
  if (failed) return samiScripted(pick(OPENERS.sami));
  save.trust.sami += Math.max(0, comfort); writeSave();
  lastSami = { comfort: comfort >= 2 ? 3 : comfort };
  if (comfort >= 2) unlockInsight('sami-anxious', 'Sami was anxious, and your patience helped him settle. Nervous people often ramble and apologise. Slowing down and naming it gently makes them feel safe.', samiDebrief);
  else say('therapist', comfort < 0 ? 'Sami seemed to tense up as the conversation went on. That happens. Nervous people often need us to slow down first. Want to try again, gently?' : 'You kept the conversation going. Notice how Sami kept apologising: that was nerves, not boredom. Want to try again and see if you can help him relax?', [
    { label: 'Try again', action: samiScene }, { label: 'Move on', action: samiDebrief }]);
}
function samiDebrief() {
  const c = lastSami?.comfort ?? 1;
  say('therapist', c >= 3 ? 'Sami left smiling. You did that. How did it feel on your side?' : c <= 0 ? 'That one got bumpy, and that is fine: bumpy is where the learning is. How did it feel?' : 'You kept it going, and he warmed up a little. How did that feel?', [
    { label: 'Good', action: () => say('therapist', 'Hold onto that feeling. You helped someone feel safe.', [{ label: 'Continue', action: disguiseScene }]) },
    { label: 'Awkward', action: () => say('therapist', 'Awkward is normal. Awkward means you are trying something new.', [{ label: 'Continue', action: disguiseScene }]) },
    { label: 'Hard', action: () => say('therapist', 'It is hard. And you did it anyway. That counts.', [{ label: 'Continue', action: disguiseScene }]) },
    { label: '↺ Try Sami again', color: '#2f856a', action: samiScene }
  ]);
}

/* The Disguise — presentation is a variable */
function disguiseScene() {
  goTo('office'); enterWardrobe();
  if (!you.userData.dressed) { you.userData.dressed = true; dressYou(0); }
  say('therapist', 'Welcome to the wardrobe. This mirror shows you. Try things on, dye the white pieces, turn around. Every piece changes the first impression you make, and people will react to it.', [
    { label: 'Let me try things on', color: '#2f856a', action: () => wardrobeMenu() }
  ]);
}
function wardrobeMenu() {
  const J = WARDROBE[wornIdx], imp = impressionOf(J, outfitDye);
  const dyed = J.dye && outfitDye ? `, dyed ${DYES[outfitDye][0].toLowerCase()}` : '';
  const text = `${J.label}${dyed} (${wornIdx + 1} of ${WARDROBE.length}). ${J.quip} ⟡ Confident ${dots(imp[0])} · Warm ${dots(imp[1])} · Playful ${dots(imp[2])}`;
  const go = d => () => { outfitDye = 0; dressYou((wornIdx + d + WARDROBE.length) % WARDROBE.length); wardrobeMenu(); };
  const opts = [{ label: '◀ Previous', action: go(-1) }, { label: 'Next ▶', action: go(1) }];
  if (J.dye) opts.push({ label: `🎨 Dye it ${DYES[(outfitDye + 1) % DYES.length][0].toLowerCase()}`, action: () => { outfitDye = (outfitDye + 1) % DYES.length; applyDye(); wardrobeMenu(); } });
  opts.push({ label: youTurn ? '↺ Face the mirror' : '↻ Turn around', action: () => { youTurn = youTurn ? 0 : Math.PI; wardrobeMenu(); } });
  opts.push({ label: `✓ Wear it to meet Leo`, color: '#2f856a', action: () => { wearOutfit(J.key); leaveWardrobe(); afterOutfit(); } });
  opts.push({ label: 'Keep my own look', action: () => { wearOutfit('own'); leaveWardrobe(); afterOutfit(); } });
  say('therapist', text, opts);
}
function afterOutfit() {
  const O = outfitInfo(), dyed = O.dye && outfitDye ? ` (${DYES[outfitDye][0].toLowerCase()})` : '';
  say('therapist', `${O.label}${dyed}. ${O.key === 'own' ? O.quip : 'Watch how Leo reacts to it.'} Now, Leo. He is your neighbour, and his music keeps you awake past midnight. He is blunt and always in a hurry. You have decided to ask him to turn it down.`, [
    { label: 'Meet Leo', action: leoScene }
  ]);
}

/* Leo — the blunt neighbour (holding your ground). His late-night music keeps you awake; you ask him to stop. */
function leoScene() {
  goTo('park'); sami.visible = false; leo.visible = true; lowWarned = false;
  energy(-0.1, 'tough talk ahead');
  const L = { who: 'leo', comfort: 0, clear: 0, sorry: 0, snapped: false, repaired: false, humour: false, istatement: false, vague: 0, start: battery, lowLine: null };
  // the outfit is the first thing he reacts to: his opening line, his mood and how much patience he starts with
  const O = outfitInfo();
  L.firstLine = pick(O.leo); L.outfit = O.key === 'own' ? null : O.label; L.comfort += O.leoC; leo.userData.mood = O.leoMood;
  cSay(L, L.firstLine, [
    opt(L, '"Hi Leo. Got a second? It\'s about the music."', { c: 1, why: '' }, () => leoPush(L)),
    opt(L, '"Sorry, sorry to bother you, I know you\'re busy…"', { c: -1, e: -0.05, why: 'over-apologising', stat: s => s.sorry++ }, () => leoPush(L))
  ]);
}
const leoGo = L => cThen(L, pick(['…Fair. Two minutes. Go.', 'Fine. Two minutes. Go.', "Okay. Clock's running. Go."]), () => leoAsk(L));
function leoPush(L) {
  const choices = [
    opt(L, '"Two minutes, then I\'ll let you go."', { c: 2, e: 0.04, why: 'held your ground', stat: s => s.clear++ }, () => leoGo(L)),
    opt(L, '"Sorry, sorry, I know you\'re busy, I just, um…"', { c: -1, e: -0.08, why: 'over-apologising', stat: s => s.sorry++ }, () => cThen(L, "You're apologising for existing. Just say it.", () => leoPush2(L))),
    opt(L, '"Don\'t talk to me like that!"', { c: -2, e: -0.12, why: 'escalation', stat: s => { s.snapped = true; } }, () => leoRepair(L)),
    opt(L, '"Never mind."', { e: -0.05, why: 'avoided it' }, () => say('therapist', 'Walking away is always allowed, and sometimes it is the right call. But you did nothing wrong by asking. Want to try holding your ground, gently?', [
      { label: 'Try again', action: () => leoPush(L) }, { label: 'Move on', action: leoDebrief }]))
  ];
  if (aiReady) choices.push({ label: '💬 Talk it out with Leo (live)', color: '#2f856a', action: () => liveTalk('leo', { opener: 'Look, get to the point. What do you want?', onFinish: ({ comfort, failed }) => {
    if (failed) return leoPush(L);
    if (comfort >= 1) { save.trust.leo += 1; leo.userData.mood = 1; unlockInsight('leo-direct', 'Leo respects directness. Calm and clear beats loud. Holding your ground does not require raising your voice.', leoDebrief); }
    else say('therapist', 'Leo stayed guarded. With busy, blunt people, short and calm usually works better than long and apologetic. Want another go?', [{ label: 'Try again', action: () => leoPush(L) }, { label: 'Move on', action: leoDebrief }]);
  } }) });
  choices.push({ label: '🎙 Say it out loud to Leo', color: '#2f856a', action: () => toneCheck('Say to Leo, calmly: I would like two minutes, then I will let you go', r => {
    const top = (r.expressions || []).map(e => e.name).join(' ') + ' ' + (r.voice || []).map(e => e.name).join(' ');
    const steady = STEADY.test(top) && !ANXIOUS.test((r.expressions || [])[0]?.name || '');
    if (steady) { applyFx(L, { c: 2, e: 0.06, why: 'steady voice', stat: s => { s.clear++; s.voice = true; } }, 'your voice'); say('leo', `…Fair. Two minutes. Go. (${describeTone(r)})`, [{ label: 'Continue', action: () => leoAsk(L) }]); }
    else say('therapist', `${describeTone(r)} Leo might hear that as hesitation. Try again: slower, lower, and breathe out before you speak.`, [{ label: 'Try again', action: () => leoPush(L) }]);
  }, () => leoPush(L)) });
  cSay(L, pick(['Look, get to the point. What do you want?', 'Okay. What is it? Quickly.', "I've got a call in eleven minutes. What's up?"]), choices);
}
function leoPush2(L) {
  cSay(L, pick(["Clock's ticking.", 'Still waiting.', 'And…?']), [
    opt(L, '"Two minutes, then I\'ll let you go."', { c: 2, e: 0.04, why: 'found your voice', stat: s => s.clear++ }, () => leoGo(L)),
    opt(L, '"Sorry, it\'s just, it\'s kind of, sorry…"', { c: -2, e: -0.08, why: 'lost your nerve', stat: s => s.sorry++ }, () => cThen(L, "Okay, I'm going to be late. Catch me another time.", () => leoEnd(L)))
  ]);
}
function leoRepair(L) {
  leo.userData.mood = -1;
  cSay(L, pick(["Whoa. Okay. Then we're done here.", 'Wow. Okay. Forget it.']), [
    opt(L, '"You\'re right, that came out hot. Can I have two minutes?"', { c: 3, e: -0.03, why: 'repair takes courage', stat: s => { s.repaired = true; } }, () => cThen(L, '…Okay. Respect. Two minutes.', () => leoAsk(L))),
    opt(L, '"Whatever."', { c: -1, e: -0.05, why: 'walked off angry' }, () => leoEnd(L))
  ]);
}
function leoAsk(L) {
  cSay(L, pick(["Go on. What's this about?", 'Okay. What is the problem?', 'Right. Go on, I am listening.']), [
    opt(L, '"When the music runs past midnight, I can\'t sleep. Could you turn it down after 11?"', { c: 2, e: 0.05, why: 'clear request', stat: s => { s.istatement = true; s.clear++; } },
      () => cThen(L, pick(["…Huh. I didn't know it carried through the wall. Yeah. Eleven. Fair.", "Oh. I didn't realise. Okay, eleven. Knock if I forget."]), () => leoEnd(L))),
    opt(L, '"It\'s just… the noise. Sometimes. Maybe?"', { c: -1, e: -0.05, why: 'too vague', stat: s => s.vague++ },
      () => L.vague < 2 ? cThen(L, "What noise? Be specific. I've got a call in ten minutes.", () => leoAsk(L)) : cThen(L, "I don't know what you want from me. I have to go.", () => leoEnd(L))),
    opt(L, '"You\'re the most inconsiderate neighbour ever."', { c: -3, e: -0.1, why: 'blame' }, () => cThen(L, 'Wow. Great chat. Bye.', () => leoEnd(L))),
    opt(L, '"I now know every song on your playlist. Could we cap it at 11?"', { c: 2, e: 0.06, why: 'humour + honesty', stat: s => { s.humour = true; s.clear++; } },
      () => cThen(L, "…Ha. Okay. That's fair. Eleven. And I'll skip the encore.", () => leoEnd(L)))
  ]);
}
function leoEnd(L) {
  talkResume = null; talkToken++;
  leo.userData.mood = L.comfort >= 2 ? 1 : L.comfort < 0 ? -1 : 0;
  if (L.comfort >= 2) { save.trust.leo += 1; energy(0.05, 'you got a yes'); }
  writeSave();
  const used = Math.round((L.start - battery) * 100);
  const head = `Respect ${stars(L.comfort)} · battery ${used >= 0 ? `−${used}` : `+${-used}`}. `;
  const c = [];
  if (L.repaired) c.push({ id: 'leo-repair', text: 'You snapped, then owned it: "that came out hot." Leo went from leaving to listening. Taking responsibility for your tone is one of the fastest ways to calm a conflict, and it costs nothing.' });
  if (L.istatement) c.push({ id: 'leo-istatement', text: 'You said what happens, how it affects you, and what you need, in one breath. That shape gives people a clear, blame-free way to say yes. It comes from Nonviolent Communication (Marshall Rosenberg).' });
  if (L.humour) c.push({ id: 'leo-humour', text: 'You opened with a joke and then made a clear ask. Light humour lowers defences, but it only worked because you still said exactly what you needed.' });
  if (L.snapped && !L.repaired) c.push({ id: 'leo-escalation', text: 'Matching Leo\'s sharpness ended the talk. When someone is curt, it is usually stress, not you. Slowing down and lowering your voice keeps you in control.' });
  if (L.sorry >= 1 && L.comfort <= 0) c.push({ id: 'leo-apology', text: `You apologised ${L.sorry} time${L.sorry > 1 ? 's' : ''} before making your point. To a busy person, extra apologies sound like "this isn't important." Say sorry once, then say what you need.` });
  if (L.vague >= 1 && !L.istatement) c.push({ id: 'leo-specific', text: 'Leo kept asking "what noise?" Vague requests are easy to brush off. Say what, when, and what you\'d like instead: "after midnight, could you turn it down at 11?"' });
  if (L.outfit) c.push({ id: 'leo-outfit', text: `You wore the ${L.outfit.toLowerCase()}, and Leo's very first words were about it: "${L.firstLine}" People form a first impression in about a tenth of a second (Willis & Todorov, 2006), and clothes are part of it. What changed the conversation, though, was how you asked.` });
  c.push({ id: 'leo-direct', text: 'Leo respects directness. Calm and clear beats loud. Holding your ground does not require raising your voice.' });
  const i = pickInsight(c);
  unlockInsight(i.id, head + i.text, leoDebrief);
}
function leoDebrief() {
  say('therapist', 'You learned something: presentation is a variable, and calm is a strength. You can experiment. The world responds.', [
    { label: 'Back to the office', action: journal }
  ]);
}

/* The Return — journal, garden, mission */
function journal() {
  goTo('office'); leaveWardrobe();
  setWeather('calm');
  const mission = MISSIONS[(save.sessions - 1) % MISSIONS.length];
  save.mission = mission; writeSave();
  say('therapist', `Session journal — you practiced reading anxiety and holding your ground. Insights: ${save.insights.length}. Garden: ${save.flowers} flowers (look by the window). Sami trusts you more. Leo respects you. Your real-world mission: "${mission}"`, [
    { label: 'Accept mission', action: finale, color: '#2f856a' },
    { label: 'Calm Corner first', action: enterCalmCorner }
  ]);
}
function finale() {
  say('therapist', 'I will ask about it next time. You did real work today. Would you like to come back tomorrow?', [
    { label: 'Yes — see you tomorrow', action: () => say('system', 'Session saved on this device only. Come back whenever you are ready, or start again.', [{ label: 'Start a new session', action: begin }]) },
    { label: 'Practice again now', action: () => { battery = 1; samiScene(); } }
  ]);
}

/* Calm Corner — pause anything, anytime */
let resumeFrom = null;
function enterCalmCorner() {
  if (sceneName === 'calm') return;
  resumeFrom = { scene: sceneName, weather, resume: talkResume }; talkToken++;
  goTo('calm'); setWeather('calmcorner');
  breathOrb.visible = true; breath = { start: performance.now(), cycles: Infinity, done: null };
  say('system', 'Calm Corner. No characters. No pressure. Just you, the water and the lanterns. Breathe with the light. Return whenever you are ready.', [
    { label: 'Return', action: leaveCalmCorner, color: '#2f856a' }
  ]);
}
function leaveCalmCorner() {
  breath = null; breathOrb.visible = false;
  energy(1, 'recharged');
  goTo(resumeFrom?.scene || 'office'); setWeather(resumeFrom?.weather === 'calmcorner' ? 'calm' : (resumeFrom?.weather || 'calm'));
  if (resumeFrom?.scene === 'park' && resumeFrom.resume) resumeFrom.resume();
  else journalOrStart();
}
function journalOrStart() {
  say('therapist', 'Welcome back. Your social battery is full again. Where would you like to go?', [
    { label: 'Practice with Sami', action: samiScene },
    { label: 'Practice with Leo', action: disguiseScene },
    { label: 'Session journal', action: journal }
  ]);
}

/* ---------- input: hands (pinch ray + poke), controllers, mouse ---------- */
const raycaster = new THREE.Raycaster();
const controllerModels = new XRControllerModelFactory();
const handModels = new XRHandModelFactory();
const pointers = [];
const hands = [];
const tmp = new THREE.Vector3();

for (let i = 0; i < 2; i++) {
  const controller = renderer.xr.getController(i);
  scene.add(controller);
  const grip = renderer.xr.getControllerGrip(i);
  grip.add(controllerModels.createControllerModel(grip));
  scene.add(grip);
  const hand = renderer.xr.getHand(i);
  hand.add(handModels.createHandModel(hand, 'mesh'));
  scene.add(hand);
  hands.push(hand);

  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 })
  );
  line.scale.z = 1.5; line.visible = false;
  controller.add(line);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.008, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  dot.visible = false; scene.add(dot);

  controller.addEventListener('connected', e => { line.visible = !!e.data && e.data.targetRayMode === 'tracked-pointer'; });
  controller.addEventListener('disconnected', () => { line.visible = false; dot.visible = false; });
  controller.addEventListener('select', () => {
    raycaster.setFromXRController(controller);
    const hit = raycaster.intersectObjects(buttons, false)[0];
    if (hit) press(hit.object);
  });
  pointers.push({ controller, line, dot });
}

// Desktop / emulator: mouse
const mouse = new THREE.Vector2(9, 9);
canvas.addEventListener('pointermove', e => {
  const r = canvas.getBoundingClientRect();
  mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
});
canvas.addEventListener('pointerdown', () => {
  raycaster.setFromCamera(mouse, camera);
  const hit = raycaster.intersectObjects(buttons, false)[0];
  if (hit) press(hit.object);
});
// Desktop look-around (drag) for previews
let yaw = 0, pitch = -0.16, dragging = false, lastX = 0, lastY = 0;
canvas.addEventListener('pointerdown', e => { dragging = true; lastX = e.clientX; lastY = e.clientY; });
window.addEventListener('pointerup', () => { dragging = false; });
window.addEventListener('pointermove', e => {
  if (!dragging || renderer.xr.isPresenting) return;
  const lookK = 0.003 * camera.fov / BASE_FOV; // slower when zoomed in
  yaw -= (e.clientX - lastX) * lookK; pitch -= (e.clientY - lastY) * lookK;
  pitch = Math.max(-0.8, Math.min(0.8, pitch)); lastX = e.clientX; lastY = e.clientY;
  camera.rotation.set(pitch, yaw, 0, 'YXZ');
});
// Keyboard accessibility on desktop: number keys pick choices
window.addEventListener('keydown', e => {
  const n = parseInt(e.key, 10);
  const choices = buttons.filter(b => !b.userData.util);
  if (n >= 1 && n <= choices.length) press(choices[n - 1]);
  if (e.key === 'c') enterCalmCorner();
  if (e.key === '+' || e.key === '=') zoomBy(0.8);
  if (e.key === '-' || e.key === '_') zoomBy(1.25);
  if (e.key === '0') setZoom(BASE_FOV);
});

/* ---------- zoom (desktop / phone): mouse wheel, trackpad or touch pinch, + / − keys, or the on-screen buttons.
   It narrows the camera's field of view, like a camera lens, so you stay where you are; the HUD keeps its size. ---------- */
const BASE_FOV = camera.fov, MIN_FOV = 18;
let zoomFov = BASE_FOV;
function setZoom(f) { zoomFov = THREE.MathUtils.clamp(f, MIN_FOV, BASE_FOV); zoomUI.reset.style.opacity = zoomFov < BASE_FOV - 0.5 ? 1 : 0.45; }
function zoomBy(k) { setZoom(zoomFov * k); }
canvas.addEventListener('wheel', e => {
  if (renderer.xr.isPresenting) return;
  e.preventDefault();
  zoomBy(Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))); // ctrlKey = trackpad pinch
}, { passive: false });
{ // two-finger pinch on touch screens
  const touches = new Map(); let pinch0 = 0, fov0 = BASE_FOV;
  const dist = () => { const [a, b] = [...touches.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  canvas.addEventListener('pointerdown', e => { if (e.pointerType !== 'touch') return; touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (touches.size === 2) { pinch0 = dist(); fov0 = zoomFov; } });
  canvas.addEventListener('pointermove', e => { if (!touches.has(e.pointerId)) return; touches.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (touches.size === 2 && pinch0) setZoom(fov0 * pinch0 / dist()); });
  const up = e => { touches.delete(e.pointerId); if (touches.size < 2) pinch0 = 0; };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
}
const zoomUI = (() => {
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;right:18px;bottom:96px;display:flex;flex-direction:column;gap:8px;z-index:20';
  const mk = (label, title, fn) => {
    const b = document.createElement('button'); b.textContent = label; b.title = title; b.setAttribute('aria-label', title);
    b.style.cssText = 'width:44px;height:44px;border-radius:12px;border:1px solid rgba(255,255,255,.18);background:rgba(16,18,40,.72);color:#fff;font:600 22px system-ui;cursor:pointer;backdrop-filter:blur(8px);transition:opacity .2s';
    b.addEventListener('click', e => { e.stopPropagation(); fn(); }); box.appendChild(b); return b;
  };
  const r = { in: mk('+', 'Zoom in (+ or mouse wheel)', () => zoomBy(0.75)), out: mk('−', 'Zoom out (−)', () => zoomBy(1.33)), reset: mk('⤢', 'Reset zoom (0)', () => setZoom(BASE_FOV)) };
  r.reset.style.fontSize = '18px'; r.reset.style.opacity = 0.45;
  document.body.appendChild(box); r.box = box; return r;
})();
function updateZoom(dt) {
  if (renderer.xr.isPresenting) return;
  zoomUI.box.style.display = startScreen.classList.contains('hidden') ? 'flex' : 'none';
  if (Math.abs(camera.fov - zoomFov) < 0.01) return;
  camera.fov += (zoomFov - camera.fov) * Math.min(1, dt * 8);
  camera.updateProjectionMatrix();
}

const GAZE_SECONDS = 2.0;
const gazeOrigin = new THREE.Vector3(), gazeDir = new THREE.Vector3();
let gazeTarget = null, gazeTime = 0, gazeArmed = true, gazeDt = 0;
const gazeRing = new THREE.Mesh(new THREE.RingGeometry(0.012, 0.018, 32), new THREE.MeshBasicMaterial({ color: 0xf3c86b, depthTest: false, transparent: true }));
gazeRing.renderOrder = 10; gazeRing.visible = false; scene.add(gazeRing);
function updateHover() {
  const hovered = new Set();
  if (renderer.xr.isPresenting) {
    for (const p of pointers) {
      if (!p.line.visible) { p.dot.visible = false; continue; }
      raycaster.setFromXRController(p.controller);
      const hit = raycaster.intersectObjects(buttons, false)[0];
      if (hit) { hovered.add(hit.object); p.dot.position.copy(hit.point); p.dot.visible = true; p.line.scale.z = hit.distance; }
      else { p.dot.visible = false; p.line.scale.z = 1.5; }
    }
    // Poke: touch a button with an index fingertip
    for (const hand of hands) {
      const tip = hand.joints && hand.joints['index-finger-tip'];
      if (!tip || !tip.visible) continue;
      tip.getWorldPosition(tmp);
      let touching = null;
      for (const b of buttons) {
        const local = b.worldToLocal(tmp.clone());
        const w = b.geometry.parameters.width / 2, h = b.geometry.parameters.height / 2;
        if (Math.abs(local.x) < w && Math.abs(local.y) < h && local.z < 0.03 && local.z > -0.05) touching = b;
        else if (Math.abs(local.x) < w && Math.abs(local.y) < h && local.z < 0.1 && local.z > 0) hovered.add(b);
      }
      // poke must leave all buttons before it can press again (no accidental double-press)
      if (touching) { hovered.add(touching); if (hand.userData.pokeArmed !== false) { hand.userData.pokeArmed = false; press(touching); } }
      else hand.userData.pokeArmed = true;
    }
    // Gaze: look at a button for 2 seconds to select it (hands-free / accessibility)
    const xrCam = renderer.xr.getCamera();
    xrCam.getWorldPosition(gazeOrigin); xrCam.getWorldDirection(gazeDir);
    raycaster.set(gazeOrigin, gazeDir);
    const g = raycaster.intersectObjects(buttons, false)[0];
    const target = g ? g.object : null;
    if (target !== gazeTarget) { gazeTarget = target; gazeTime = 0; }
    if (!target) gazeArmed = true;
    if (target && gazeArmed) {
      gazeTime += gazeDt; hovered.add(target);
      gazeRing.visible = true; gazeRing.position.copy(g.point); gazeRing.quaternion.copy(target.getWorldQuaternion(new THREE.Quaternion()));
      gazeRing.translateZ(0.005);
      gazeRing.scale.setScalar(0.2 + 0.8 * Math.min(1, gazeTime / GAZE_SECONDS));
      if (gazeTime >= GAZE_SECONDS) { gazeArmed = false; gazeTime = 0; press(target); }
    } else gazeRing.visible = false;
  } else {
    raycaster.setFromCamera(mouse, camera);
    const hit = raycaster.intersectObjects(buttons, false)[0];
    if (hit) hovered.add(hit.object);
    canvas.style.cursor = hit ? 'pointer' : 'grab';
  }
  for (const b of buttons) {
    b.userData.hover = hovered.has(b);
    const want = hovered.has(b) ? b.userData.hoverTex : b.userData.baseTex;
    if (b.material.map !== want) { b.material.map = want; b.material.needsUpdate = true; }
  }
}

/* ---------- start / session ---------- */
let started = false;
function startExperience() {
  if (started) return;
  started = true;
  begin();
}

let mrMode = false;
function setMixedReality(on) {
  mrMode = on;
  // passthrough: hide virtual rooms, keep characters, UI and garden in the user's real space
  for (const group of [office, park, calm]) group.children.forEach(c => { if (c.userData.env) c.visible = !on; });
  scene.background = on ? null : skyColor;
  scene.fog = on ? null : envFog;
  renderer.setClearAlpha(on ? 0 : 1);
}
async function startSession(mode) {
  if (!navigator.xr || !(await navigator.xr.isSessionSupported(mode).catch(() => false))) {
    showToast(mode === 'immersive-ar' ? 'Passthrough not available here. Open in Meta Quest Browser.' : 'WebXR VR not available here. Open this page in Meta Quest Browser — or use desktop preview.');
    return;
  }
  try {
    const session = await navigator.xr.requestSession(mode, { optionalFeatures: ['local-floor', 'hand-tracking'] });
    setMixedReality(mode === 'immersive-ar'); showChatBar(false);
    await renderer.xr.setSession(session);
    startScreen.classList.add('hidden');
    placeUiNextFrame = true; ui.rotation.set(0, uiYawOffset, 0);
    startExperience();
    session.addEventListener('end', () => { setMixedReality(false); startScreen.classList.remove('hidden'); stopSpeaking(); });
    // clean pause/resume: when the system menu opens, pause speech
    session.addEventListener('visibilitychange', () => {
      try { if (session.visibilityState !== 'visible') speechSynthesis.pause(); else speechSynthesis.resume(); } catch { /* */ }
    });
  } catch (err) {
    showToast(`Unable to start: ${err.message}`);
  }
}
enterVR.addEventListener('click', () => startSession('immersive-vr'));
document.querySelector('#enter-mr')?.addEventListener('click', () => startSession('immersive-ar'));
enterDesktop.addEventListener('click', () => {
  startScreen.classList.add('hidden');
  showChatBar(true);
  startExperience();
});

let placeUiNextFrame = false;
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

/* ---------- loop ---------- */
const clock = new THREE.Clock();
const targetSky = new THREE.Color();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  if (placeUiNextFrame && renderer.xr.isPresenting) {
    const cam = renderer.xr.getCamera();
    cam.getWorldPosition(tmp);
    if (tmp.y > 0.3) {
      // Seated comfort: anchor UI to the user's actual head height
      ui.position.set(tmp.x, Math.min(1.8, Math.max(0.9, tmp.y - 0.05)), tmp.z);
      placeUiNextFrame = false;
    }
  }

  gazeDt = dt;
  // FoV-aware: if the user turns away (>40°), the dialogue gently re-centers in front of them
  if (renderer.xr.isPresenting && !placeUiNextFrame) {
    const cam = renderer.xr.getCamera();
    cam.getWorldDirection(gazeDir);
    const headYaw = Math.atan2(-gazeDir.x, -gazeDir.z);
    let diff = headYaw + uiYawOffset - ui.rotation.y;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    if (Math.abs(diff) > 0.7) ui.userData.following = true;
    if (ui.userData.following) {
      ui.rotation.y += diff * Math.min(1, dt * 2.5);
      if (Math.abs(diff) < 0.05) ui.userData.following = false;
    }
  }

  // weather blend
  const w = weatherTargets[weather];
  targetSky.setHex(w.sky);
  skyColor.lerp(targetSky, dt * 1.5);
  envFog.color.copy(skyColor);
  sun.intensity += (w.sun - sun.intensity) * dt * 1.5;
  // rain fades in/out with the mood; the sky clouds over while it rains
  const wantRain = w.rain && !mrMode ? 1 : 0;
  rain.userData.amount += (wantRain - rain.userData.amount) * Math.min(1, dt * 0.8);
  const rainAmt = rain.userData.amount;
  if (rainAudio?.gain) rainAudio.gain.gain.value = rainAmt * 0.09;
  const parkSky = park.userData.sky;
  if (parkSky) parkSky.material.uniforms.overcast.value = rainAmt;
  hemi.intensity = 1.3 - rainAmt * 0.35;
  if (rain.visible) {
    rain.material.opacity = rainAmt * 0.38;
    if (rainAmt < 0.01 && !wantRain) rain.visible = false;
    const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
    cam.getWorldPosition(tmp); rain.position.set(tmp.x, 0, tmp.z); // the rain box travels with you
    const a = rain.geometry.attributes.position.array;
    for (let i = 0; i < rainCount; i++) {
      const k = i * 6, dy = rainSpeed[i] * dt;
      a[k + 1] -= dy; a[k + 4] -= dy; a[k] -= dy * WIND; a[k + 3] -= dy * WIND;
      if (a[k + 4] < 0) {
        const x = (Math.random() - 0.5) * RAIN_BOX, z = (Math.random() - 0.5) * RAIN_BOX, y = RAIN_TOP;
        a[k] = x; a[k + 1] = y; a[k + 2] = z; a[k + 3] = x - WIND * DROP_LEN; a[k + 4] = y - DROP_LEN; a[k + 5] = z;
      }
    }
    rain.geometry.attributes.position.needsUpdate = true;
  }

  // breathing orb: 4s in, 4s out
  if (breath) {
    const e = (performance.now() - breath.start) / 1000;
    const phase = (Math.sin((e / 8) * Math.PI * 2 - Math.PI / 2) + 1) / 2;
    breathOrb.scale.setScalar(0.6 + phase * 1.2);
    breathOrb.position.set(ui.position.x, ui.position.y + 0.38, ui.position.z - 1.2);
    if (e > breath.cycles * 8) endBreathing();
  }

  // model animations (idle clips from Meshy Animate / Blender) run first so the talking nod layers on top
  for (const m of mixers) m.update(dt);

  // (re)seat Sami once his model is in, and again if the bench model arrives after him
  if (sami.userData.model && sami.userData.seatedOn !== (park.getObjectByName('bench')?.userData.model || 'fallback')) seatOnBench(sami);

  // Sami: talking loop while he speaks, listening loop otherwise (one-shot reactions play through first)
  if (sami.visible && sami.userData.clips && !sami.userData.oneShot) {
    playClip(sami, speakingChar === 'sami' ? SAMI_CLIPS.talk : SAMI_CLIPS.idle, { fade: 0.5 });
  }

  // characters: idle breathing + talking nod + mood posture
  for (const [ch, id] of [[sami, 'sami'], [leo, 'leo']]) {
    if (!ch.visible) continue;
    const d = ch.userData;
    const talking = speakingChar === id;
    const nod = Math.sin(t * (talking ? 9 : 1.2)) * (talking ? 0.05 : 0.02) + (d.mood < 0 ? 0.25 : d.mood > 0 ? -0.05 : 0);
    if (d.living) d.living.update(dt, t);
    else if (d.head) {
      if (d.model) d.head.rotation.x = (d.mixer ? d.head.rotation.x : d.headBase) + nod * 0.5;
      else d.head.rotation.x = nod;
    }
    if (d.mouth) d.mouth.scale.y = talking ? 1 + Math.abs(Math.sin(t * 14)) * 3 : 1;
    ch.position.y = Math.sin(t * 1.4) * 0.004;
  }
  if (therapist.userData.model) therapist.userData.model.position.x = Math.sin(t * 0.6) * 0.004;

  // grow new flowers
  garden.children.forEach(f => {
    if (f.userData.grow !== undefined && f.userData.grow < 1) {
      f.userData.grow = Math.min(1, f.userData.grow + dt * 0.7);
      f.scale.setScalar(Math.max(0.001, f.userData.grow));
    }
  });

  critters.update(dt); updateZoom(dt); updateYou(dt, t); updateTherapyDog(t);
  if (office.visible) {
    therapistHands?.update();
    therapistEyes?.update(dt, t);
    therapist.userData.living?.update(dt, t);
  }
  if (park.visible) {
    if (sami.visible) sami.userData.living?.update(dt, t);
    if (leo.visible) {
      if (leo.userData.model) {
        const spine = findNode(leo.userData.model, /^CC_Base_Spine01$/);
        const spine2 = findNode(leo.userData.model, /^CC_Base_Spine02$/);
        const lArm = findNode(leo.userData.model, /^CC_Base_L_Upperarm$/);
        const rArm = findNode(leo.userData.model, /^CC_Base_R_Upperarm$/);
        if (spine) spine.rotation.x = Math.sin(t * 1.8) * 0.02;
        if (spine2) spine2.rotation.x = Math.sin(t * 1.8 + 0.3) * 0.025;
        if (lArm) lArm.rotation.z = -0.15 + Math.sin(t * 1.8) * 0.015;
        if (rArm) rArm.rotation.z = 0.15 - Math.sin(t * 1.8) * 0.015;
        leo.position.y = Math.sin(t * 1.8) * 0.003;
      }
      leo.userData.living?.update(dt, t);
    }
  }
  updateCalm(dt, t);
  layoutHUD(dt);
  updateHover();
  updateDialogue(); updateBattery(dt); updateButtons(dt);
  renderer.render(scene, camera);
});

const keep = new Set([therapist, garden, sami, leo, disguise, you, therapyDog]);
for (const group of [office, park, calm]) group.children.forEach(c => { if (!keep.has(c)) c.userData.env = true; });
goTo('office');
camera.rotation.set(pitch, yaw, 0, 'YXZ');
// Model preview: ?scene=park|office|calm jumps straight to a scene; add &debug to expose the camera
{
  const qs = new URLSearchParams(location.search);
  const sc = qs.get('scene');
  if (sc && ['office', 'park', 'calm'].includes(sc)) goTo(sc);
  if (qs.has('debug')) window.__safeSpace = { THREE, camera, scene, goTo, get therapistEyes() { return therapistEyes; }, get therapistHands() { return therapistHands; }, critters, disguise, jackets, wearOutfit, disguiseScene, dressYou, wardrobeMenu, you, enterWardrobe, leaveWardrobe, setWeather, say, drain, sami, leo, ui, samiReact, playClip, SAMI_CLIPS };
}
drawPanel('system', 'Welcome to Safe Space.');
document.querySelector('#enable-mic')?.addEventListener('click', () => {
  ensureMic().then(() => showToast('Microphone ready — Tone Coach on (Gemini via Firebase AI Logic)')).catch(e => showToast(`Microphone blocked: ${e.message}`));
});
