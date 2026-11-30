import * as THREE from 'three';
import { slot, playClip } from './models.js';

/* =========================================================
   Park wildlife. The Meshy scans of the birds and dogs are single
   sculpted meshes with no skeleton, so their motion is done in the
   vertex shader: wings hinge at the shoulders and beat, legs swing in
   a diagonal trot, tails wag. Paths, hops and timing are done here.
   models: bird.glb (on the bird bath), bird_fly.glb (circles high),
           kingfisher.glb (darts low over the pond), dog.glb (chases a
           ball past the bench), dog_2.glb (wanders the far path)
   ========================================================= */

const time = { value: 0 };

/** Wings: vertices beyond the body (|x| > b0) rotate about the shoulder, more toward the tips. */
function patchWings(model, u) {
  model.traverse(o => {
    if (!o.isMesh) return;
    o.geometry.computeBoundingBox();
    const bb = o.geometry.boundingBox, half = Math.max(-bb.min.x, bb.max.x);
    const un = { uTime: time, uAmp: u.amp, uFreq: u.freq, uB0: { value: half * (u.body ?? 0.16) }, uB1: { value: half * (u.tip ?? 0.7) },
      uPy: { value: bb.min.y + (bb.max.y - bb.min.y) * (u.shoulder ?? 0.55) } };
    o.material = o.material.clone();
    o.material.onBeforeCompile = s => {
      Object.assign(s.uniforms, un);
      s.vertexShader = 'uniform float uTime, uFreq, uB0, uB1, uPy; uniform float uAmp;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        { float ax = abs(transformed.x), sx = transformed.x < 0.0 ? -1.0 : 1.0;
          float ang = smoothstep(uB0, uB1, ax) * uAmp * sin(uTime * uFreq);
          vec2 p = vec2(ax - uB0, transformed.y - uPy), cs = vec2(cos(ang), sin(ang));
          vec2 r = vec2(p.x * cs.x - p.y * cs.y, p.x * cs.y + p.y * cs.x);
          transformed.x = sx * (r.x + uB0); transformed.y = r.y + uPy; }`);
    };
    o.castShadow = false;
  });
}

/** Four-legged trot: legs (below the hip line) shear back and forth in diagonal pairs; the tail wags. */
function patchGait(model, g) {
  model.traverse(o => {
    if (!o.isMesh) return;
    o.geometry.computeBoundingBox();
    const bb = o.geometry.boundingBox, H = bb.max.y - bb.min.y, Lz = bb.max.z - bb.min.z;
    const un = { uTime: time, uMove: g.move, uFreq: g.freq, uAmp: { value: g.amp }, uY0: { value: bb.min.y }, uHip: { value: H * (g.hip ?? 0.42) },
      uZc: { value: (bb.min.z + bb.max.z) / 2 }, uXc: { value: (bb.min.x + bb.max.x) / 2 }, uZt: { value: bb.min.z + Lz * 0.16 }, uLz: { value: Lz }, uWag: g.wag };
    o.material = o.material.clone();
    o.material.onBeforeCompile = s => {
      Object.assign(s.uniforms, un);
      s.vertexShader = 'uniform float uTime, uMove, uFreq, uAmp, uY0, uHip, uZc, uXc, uZt, uLz, uWag;\n' + s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        { float yy = transformed.y - uY0;
          float leg = 1.0 - smoothstep(uHip * 0.6, uHip, yy);
          float ph = uTime * uFreq + (transformed.z > uZc ? 0.0 : 3.14159) + (transformed.x > uXc ? 3.14159 : 0.0);
          float sw = sin(ph) * uAmp * uMove;
          transformed.z += sw * (uHip - yy) * leg;
          transformed.y += max(0.0, cos(ph)) * 0.12 * uHip * uMove * leg * (1.0 - yy / uHip);
          float tail = smoothstep(uZt, uZt - uLz * 0.12, transformed.z) * smoothstep(uHip * 1.1, uHip * 1.5, yy);
          transformed.x += sin(uTime * 13.0) * uWag * tail * (uZt - transformed.z) * 1.6; }`);
    };
  });
}

const lerpAngle = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k;

export function createCritters(park) {
  const live = [];
  const ray = new THREE.Raycaster();

  /* ---- the "robin" on the bird bath: hops, turns, preens, splashes ---- */
  const perch = new THREE.Group(); perch.name = 'critter_bird'; park.add(perch);
  const birdU = { amp: { value: 0.08 }, freq: { value: 9 } };
  let birdModel = null;
  slot(perch, 'bird', { width: 0.24, onLoad: m => { birdModel = m; patchWings(m, { ...birdU, body: 0.2, shoulder: 0.6 }); } });
  const bath = { yaw: 0, hopT: 2, hop: 0, splash: 0, base: null };
  const drops = new THREE.Group(); park.add(drops);
  const dropMat = new THREE.MeshStandardMaterial({ color: 0xdff2ff, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.75 });
  const dropGeo = new THREE.SphereGeometry(0.006, 6, 4);
  function findPerch() {
    const b = park.getObjectByName('bird_bath');
    if (!b?.userData.model) return false;
    b.updateMatrixWorld(true);
    const c = new THREE.Box3().setFromObject(b.userData.model).getCenter(new THREE.Vector3());
    // perch on the rim, on the side facing the bench and the user
    const toUser = new THREE.Vector3(-c.x, 0, -c.z).normalize();
    const size = new THREE.Box3().setFromObject(b.userData.model).getSize(new THREE.Vector3());
    const p = c.clone().addScaledVector(toUser, Math.min(size.x, size.z) * 0.4);
    ray.set(new THREE.Vector3(p.x, 5, p.z), new THREE.Vector3(0, -1, 0));
    const hit = ray.intersectObject(b, true).find(i => i.object.isMesh);
    bath.base = new THREE.Vector3(p.x, hit ? hit.point.y : 0.86, p.z);
    bath.center = c;
    bath.yaw = Math.atan2(-c.x, -c.z) + 0.6;
    return true;
  }
  live.push(dt => {
    if (!birdModel) return;
    if (!bath.base && !findPerch()) return;
    bath.hopT -= dt;
    if (bath.hopT < 0) { bath.hopT = 1.2 + Math.random() * 3; bath.hop = 1; bath.yawT = bath.yaw + (Math.random() - 0.5) * 1.6; }
    bath.hop = Math.max(0, bath.hop - dt * 4);
    const target = bath.yawT ?? bath.yaw;
    perch.rotation.y = lerpAngle(perch.rotation.y, target, Math.min(1, dt * 10));
    perch.position.copy(bath.base);
    perch.position.y += Math.sin(bath.hop * Math.PI) * 0.035 + (bath.splash > 0 ? Math.abs(Math.sin(time.value * 18)) * 0.012 : 0);
    bath.splash = Math.max(0, bath.splash - dt);
    birdU.amp.value = bath.splash > 0 ? 0.55 : 0.05 + (bath.hop > 0.5 ? 0.25 : 0) + Math.max(0, Math.sin(time.value * 0.7) - 0.93) * 4;
    birdU.freq.value = bath.splash > 0 ? 26 : 14;
    // water droplets while it bathes
    if (bath.splash > 0 && Math.random() < dt * 40) {
      const d = new THREE.Mesh(dropGeo, dropMat);
      d.position.copy(bath.base).add(new THREE.Vector3((Math.random() - 0.5) * 0.08, 0.02, (Math.random() - 0.5) * 0.08));
      d.userData.v = new THREE.Vector3((Math.random() - 0.5) * 0.8, 0.8 + Math.random() * 0.7, (Math.random() - 0.5) * 0.8);
      drops.add(d);
    }
    for (const d of [...drops.children]) {
      d.userData.v.y -= 9.8 * dt; d.position.addScaledVector(d.userData.v, dt);
      if (d.position.y < bath.base.y - 0.06) drops.remove(d);
    }
  });

  /* ---- a white bird circling high over the park, gliding between wingbeats ---- */
  const glider = new THREE.Group(); park.add(glider);
  const gU = { amp: { value: 0.5 }, freq: { value: 7 } };
  slot(glider, 'bird_fly', { width: 0.42, floor: false, onLoad: m => patchWings(m, { ...gU, body: 0.12, shoulder: 0.5 }) });
  live.push(() => {
    const t = time.value * 0.085, R = 15;
    glider.position.set(Math.sin(t) * R + 2, 9 + Math.sin(t * 2.3) * 1.5, -14 + Math.cos(t) * R * 0.7);
    glider.rotation.set(0, Math.atan2(Math.cos(t), -0.7 * Math.sin(t)), 0); // face along the flight path
    glider.rotateZ(-0.35); // bank into the turn
    // flap a few beats, then glide
    const beat = (Math.sin(time.value * 0.9) + 1) / 2;
    gU.amp.value = beat > 0.55 ? 0.55 : 0.04;
  });

  /* ---- a kingfisher darting low over the pond every so often ---- */
  const kf = new THREE.Group(); kf.visible = false; park.add(kf);
  const kU = { amp: { value: 0.6 }, freq: { value: 34 } };
  slot(kf, 'kingfisher', { width: 0.26, floor: false, onLoad: m => patchWings(m, { ...kU, body: 0.14, shoulder: 0.55 }) });
  const kfPath = new THREE.CatmullRomCurve3([[1.5, 4, -14], [4.4, 1.4, -6.5], [5.6, 0.5, -3.0], [6.9, 0.65, -0.6], [11, 3, 7]].map(p => new THREE.Vector3(...p)));
  let kfT = -8;
  live.push(dt => {
    kfT += dt;
    if (kfT > 26) kfT = -10 - Math.random() * 15;
    const u = kfT / 3.2;
    kf.visible = u >= 0 && u <= 1;
    if (!kf.visible) return;
    const p = kfPath.getPointAt(u), tg = kfPath.getTangentAt(u);
    kf.position.copy(p); kf.rotation.set(0, Math.atan2(tg.x, tg.z), 0); kf.rotateX(-tg.y * 0.8);
  });

  /* ---- dogs ---- */
  function makeDog(name, height, gait) {
    const g = new THREE.Group(); g.visible = false; park.add(g);
    const move = { value: 0 }, wag = { value: 0.25 };
    slot(g, name, { height, onLoad: m => patchGait(m, { move, wag, ...gait }) });
    return { g, move, wag };
  }
  function follow(dog, curve, u, speed, dt) {
    const p = curve.getPointAt(Math.min(1, u)), tg = curve.getTangentAt(Math.min(1, u));
    dog.g.position.set(p.x, Math.abs(Math.sin(time.value * dog.freq.value)) * dog.bob * dog.move.value, p.z);
    dog.g.rotation.y = lerpAngle(dog.g.rotation.y, Math.atan2(tg.x, tg.z), Math.min(1, dt * 8));
    return u + speed * dt / curve.getLength();
  }

  // the terrier that chases its ball past the bench
  const terrier = makeDog('dog', 0.42, { freq: { value: 15 }, amp: 0.5, hip: 0.45 });
  terrier.freq = { value: 7.5 }; terrier.bob = 0.03;
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.033, 16, 12), new THREE.MeshStandardMaterial({ color: 0xd8f04a, roughness: 0.85 }));
  ball.castShadow = true; ball.visible = false; park.add(ball);
  const dashPath = new THREE.CatmullRomCurve3([[8, 0, 1.5], [3.4, 0, -1.0], [1.0, 0, -1.5], [-1.4, 0, -1.65], [-4.5, 0, -3.2], [-9, 0, -8], [-12, 0, -16]].map(p => new THREE.Vector3(...p)));
  let dashU = -1;
  live.push(dt => {
    if (dashU < 0) return;
    terrier.g.visible = ball.visible = true; terrier.move.value = 1; terrier.wag.value = 0.5;
    const bu = Math.min(1, dashU + 0.06), bp = dashPath.getPointAt(bu);
    ball.position.set(bp.x, 0.033 + Math.abs(Math.sin(dashU * 38)) * 0.28 * (1 - dashU), bp.z);
    dashU = follow(terrier, dashPath, dashU, 5.2, dt);
    if (dashU >= 1) { dashU = -1; terrier.g.visible = ball.visible = false; }
  });

  // a bull terrier (really animated: walk, sit, wag, sniff) wandering down the far path toward you,
  // stopping for a sit and a tail wag, then heading home
  const wanderer = new THREE.Group(); wanderer.name = 'critter_wanderer'; wanderer.visible = false; park.add(wanderer);
  let wLoaded = false, wClip = '';
  slot(wanderer, 'dog_anim', { height: 0.5, clip: 'dog_walk', onLoad: () => { wLoaded = true; } });
  const wPlay = (re, opts) => { if (wClip !== String(re)) { wClip = String(re); playClip(wanderer, re, { fade: 0.4, ...opts }); } };
  const walkPath = new THREE.CatmullRomCurve3([[-9.5, 0, -40], [-10, 0, -34], [-8.6, 0, -26], [-5.8, 0, -19], [-3.6, 0, -13], [-4.2, 0, -9.5]].map(p => new THREE.Vector3(...p)));
  let walk = { u: 0, dir: 1, pause: 0, sniff: 0, t: 5 };
  live.push(dt => {
    walk.t -= dt;
    if (!wLoaded || walk.t > 0) { wanderer.visible = false; return; }
    wanderer.visible = true;
    if (walk.pause > 0) { // at the near end: sit, wag, look around
      walk.pause -= dt;
      wPlay(walk.pause > 3.5 ? /squat/ : /yaoweiba/);
      return;
    }
    if (walk.sniff > 0) { walk.sniff -= dt; wPlay(/dog_idle1/); return; } // a stop to sniff the grass
    wPlay(/dog_walk/);
    const u = walk.dir > 0 ? walk.u : 1 - walk.u;
    const p = walkPath.getPointAt(u), tg = walkPath.getTangentAt(u).multiplyScalar(walk.dir);
    wanderer.position.set(p.x, 0, p.z);
    wanderer.rotation.y = lerpAngle(wanderer.rotation.y, Math.atan2(tg.x, tg.z), Math.min(1, dt * 4));
    const prev = walk.u;
    walk.u += 0.95 * dt / walkPath.getLength();
    if (prev < 0.45 && walk.u >= 0.45 && Math.random() < 0.7) walk.sniff = 3 + Math.random() * 3;
    if (walk.u >= 1) {
      walk.u = 0;
      if (walk.dir > 0) { walk.dir = -1; walk.pause = 9; } else { walk.dir = 1; walk.t = 25 + Math.random() * 30; }
    }
  });

  /* ---- mallards on the pond: rigged, so heads bob, look around, tails waggle; now and then one
     tips up to feed; in Sami's duck moment one rears up and quacks at you ---- */
  const DOWN = new THREE.Vector3(0, -1, 0), UP = new THREE.Vector3(0, 1, 0);
  const pond = { c: null, y: 0, rx: 1.2, rz: 0.8 };
  function findPond() {
    const p = park.getObjectByName('pond');
    if (!p?.userData.model) return false;
    p.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(p.userData.model), c = bb.getCenter(new THREE.Vector3()), s = bb.getSize(new THREE.Vector3());
    ray.set(new THREE.Vector3(c.x, 5, c.z), DOWN);
    const hit = ray.intersectObject(p, true).find(i => i.object.isMesh);
    pond.c = c; pond.rx = s.x * 0.27; pond.rz = s.z * 0.27;
    // height map of the pond: open water is the most common height; lily pads (part of the pond model) sit higher
    const N = 28, hs = [];
    pond.grid = { N, x0: bb.min.x, z0: bb.min.z, dx: s.x / N, dz: s.z / N, h: new Float32Array(N * N).fill(99) };
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const x = bb.min.x + (i + 0.5) * s.x / N, z = bb.min.z + (j + 0.5) * s.z / N;
      if (((x - c.x) / (s.x * 0.36)) ** 2 + ((z - c.z) / (s.z * 0.36)) ** 2 > 1) continue;
      ray.set(new THREE.Vector3(x, 5, z), DOWN);
      const h = ray.intersectObject(p, true).find(q => q.object.isMesh);
      if (h) { pond.grid.h[i * N + j] = h.point.y; hs.push(h.point.y); }
    }
    hs.sort((a, b) => a - b);
    pond.y = hs.length ? hs[Math.floor(hs.length * 0.3)] : (hit ? hit.point.y : bb.max.y - 0.08);
    return true;
  }
  /** Is this spot open water (not a lily pad, rock or bank)? */
  function openWater(x, z) {
    const G = pond.grid; if (!G) return true;
    const i = Math.floor((x - G.x0) / G.dx), j = Math.floor((z - G.z0) / G.dz);
    for (const [a, b] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const h = G.h[(i + a) * G.N + (j + b)];
      if (h === undefined || h > pond.y + 0.012) return false;
    }
    return true;
  }
  const _pq = new THREE.Quaternion(), _q = new THREE.Quaternion(), _ax = new THREE.Vector3(), _side = new THREE.Vector3();
  /** Rotate a bone from its rest pose about a world-space axis. */
  function turnBone(b, axisWorld, ang) {
    if (!b) return;
    b.quaternion.copy(b.userData.rest);
    if (!ang) return;
    b.parent.getWorldQuaternion(_pq);
    _ax.copy(axisWorld).applyQuaternion(_pq.invert());
    b.quaternion.premultiply(_q.setFromAxisAngle(_ax, ang));
  }
  const rings = new THREE.Group(); park.add(rings);
  const ringGeo = new THREE.RingGeometry(0.85, 1, 40); ringGeo.rotateX(-Math.PI / 2);
  function ripple(x, z, size = 0.25, life = 2.2) {
    const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false }));
    m.position.set(x, pond.y + 0.01, z); m.userData = { age: 0, life, size }; m.scale.setScalar(size * 0.3); rings.add(m);
  }
  live.push(dt => {
    for (const r of [...rings.children]) {
      const d = r.userData; d.age += dt; const k = d.age / d.life;
      r.scale.setScalar(d.size * (0.3 + k * 1.6)); r.material.opacity = 0.35 * (1 - k);
      if (k >= 1) { rings.remove(r); r.material.dispose(); }
    }
  });
  const ducks = [0, 1, 2].map(i => {
    const g = new THREE.Group(); g.visible = false; park.add(g);
    const body = new THREE.Group(); g.add(body);
    const D = { g, body, bones: null, a: i * 2.1, speed: (0.09 + i * 0.025) * (i % 2 ? -1 : 1), r: 0.55 + i * 0.18, wob: Math.random() * 6,
      look: 0, lookT: 0, dr: 0, drV: 0, dabble: -1, dabbleT: 8 + i * 7, quack: -1, wake: 0 };
    slot(body, 'duck', { width: 0.46 - i * 0.03, sink: 0.32, onLoad: m => {
      const b = n => { const o = m.getObjectByName(n); if (o) o.userData.rest = o.quaternion.clone(); return o; };
      D.bones = { neck: b('Bone_006'), head: b('Bone_005'), beak: b('Bone_004'), tailA: b('Bone_008'), tailB: b('Bone_010') };
    } });
    return D;
  });
  let quackSoundAt = -1;
  live.push(dt => {
    if (!pond.c && !findPond()) return;
    const t = time.value;
    for (const D of ducks) {
      if (!D.bones) continue;
      D.g.visible = true;
      const busy = D.dabble >= 0 || D.quack >= 0;
      // lazy loops around the pond, the loop slowly breathing in and out
      if (!busy) D.a += D.speed * dt;
      // steer around lily pads: look a little ahead, and drift the loop in or out until the water is open
      const ahead = D.a + D.speed * 2.2, rr0 = D.r + Math.sin(t * 0.13 + D.wob) * 0.15;
      if (!openWater(pond.c.x + Math.cos(ahead) * pond.rx * (rr0 + D.dr), pond.c.z + Math.sin(ahead) * pond.rz * (rr0 + D.dr))) {
        const tryIn = openWater(pond.c.x + Math.cos(ahead) * pond.rx * (rr0 + D.dr - 0.25), pond.c.z + Math.sin(ahead) * pond.rz * (rr0 + D.dr - 0.25));
        const tryOut = openWater(pond.c.x + Math.cos(ahead) * pond.rx * (rr0 + D.dr + 0.2), pond.c.z + Math.sin(ahead) * pond.rz * (rr0 + D.dr + 0.2));
        D.drV = tryIn || !tryOut ? -0.35 : 0.35; // prefer the open middle; never push out onto the rim rocks
      } else D.drV *= 0.97;
      D.dr = Math.max(-0.55, Math.min(0.2, D.dr + D.drV * dt));
      const rr = rr0 + D.dr;
      const x = pond.c.x + Math.cos(D.a) * pond.rx * rr, z = pond.c.z + Math.sin(D.a) * pond.rz * rr;
      D.g.position.set(x, pond.y + Math.sin(t * 1.7 + D.wob) * 0.006, z);
      const dir = Math.sign(D.speed);
      const tx = -Math.sin(D.a) * pond.rx * dir, tz = Math.cos(D.a) * pond.rz * dir;
      D.g.rotation.y = lerpAngle(D.g.rotation.y, Math.atan2(tx, tz), Math.min(1, dt * 2));
      D.g.updateMatrixWorld(true);
      _side.set(1, 0, 0).applyQuaternion(D.g.quaternion);
      // wake ripples while swimming
      if (!busy && (D.wake -= dt) < 0) { D.wake = 0.7; ripple(x, z, 0.22); }
      // look around now and then
      if ((D.lookT -= dt) < 0) { D.lookT = 1.5 + Math.random() * 3; D.lookTo = (Math.random() - 0.5) * 1.3; }
      D.look += ((D.lookTo || 0) - D.look) * Math.min(1, dt * 3);
      // feeding: tip up, head under, tail in the air
      if (D.dabble < 0 && D.quack < 0 && (D.dabbleT -= dt) < 0) { D.dabble = 0; D.dabbleT = 14 + Math.random() * 18; ripple(x, z, 0.3, 2.6); }
      let pitch = 0, neck = Math.sin(t * 3.2 + D.wob) * 0.05, tail = Math.sin(t * 1.1 + D.wob) * 0.08, headUp = 0;
      if (D.dabble >= 0) {
        D.dabble += dt; const k = D.dabble / 2.6, e = Math.sin(Math.min(1, k) * Math.PI);
        pitch = e * 1.15; neck += e * 0.4; tail = Math.sin(t * 16) * 0.35 * e;
        if (k > 1) { D.dabble = -1; ripple(x, z, 0.35, 2.4); tail = 0; }
      }
      if (D.quack >= 0) { // rear up, flap the tail, stretch the neck and shout
        D.quack += dt; const k = D.quack / 2.4, e = Math.sin(Math.min(1, k) * Math.PI);
        pitch = -0.45 * e; headUp = e * 0.5; tail = Math.sin(t * 22) * 0.4 * e;
        neck = -0.35 * e + Math.abs(Math.sin(D.quack * 9)) * 0.25 * e;
        if (D.quack > 0.25 && quackSoundAt < 0) { quackSoundAt = 0; quackSound(); ripple(x, z, 0.5, 2.5); }
        if (k > 1) { D.quack = -1; quackSoundAt = -1; }
      }
      // tipping pivots near the breast, so the tail lifts up out of the water
      D.body.rotation.x = pitch; D.body.position.set(0, Math.max(0, pitch) * 0.05 + Math.max(0, -pitch) * 0.04, Math.max(0, pitch) * -0.05);
      D.body.updateMatrixWorld(true);
      turnBone(D.bones.neck, _side, neck - headUp);
      turnBone(D.bones.head, UP, D.look * (1 - Math.min(1, Math.abs(pitch))));
      turnBone(D.bones.beak, _side, headUp * -0.3);
      turnBone(D.bones.tailA, UP, tail);
      turnBone(D.bones.tailB, UP, tail * 0.8);
    }
  });
  /** "quack-quack-quack": a nasal buzz through a formant filter, made in code. */
  let qCtx = null;
  function quackSound() {
    try {
      qCtx = qCtx || new (window.AudioContext || window.webkitAudioContext)();
      for (let i = 0; i < 3; i++) {
        const t0 = qCtx.currentTime + i * 0.24, o = qCtx.createOscillator(), f = qCtx.createBiquadFilter(), g = qCtx.createGain();
        o.type = 'sawtooth'; o.frequency.setValueAtTime(290, t0); o.frequency.exponentialRampToValueAtTime(185, t0 + 0.17);
        f.type = 'bandpass'; f.frequency.value = 1150; f.Q.value = 2.5;
        g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(0.16, t0 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.19);
        o.connect(f).connect(g).connect(qCtx.destination); o.start(t0); o.stop(t0 + 0.2);
      }
    } catch { /* no audio */ }
  }

  // the terrier also chases its ball across the far lawn now and then, so there is always life in the park
  const farPath = new THREE.CatmullRomCurve3([[-14, 0, -9], [-6, 0, -7.2], [0, 0, -7.6], [6, 0, -6.5], [14, 0, -9]].map(p => new THREE.Vector3(...p)));
  let farU = -1, farWait = 12;
  live.push(dt => {
    if (dashU >= 0) return;
    if (farU < 0) { farWait -= dt; if (farWait <= 0) { farU = 0; farWait = 35 + Math.random() * 25; } return; }
    terrier.g.visible = ball.visible = true; terrier.move.value = 1; terrier.wag.value = 0.5;
    const bp = farPath.getPointAt(Math.min(1, farU + 0.05));
    ball.position.set(bp.x, 0.033 + Math.abs(Math.sin(farU * 60)) * 0.25, bp.z);
    farU = follow(terrier, farPath, farU, 4.6, dt);
    if (farU >= 1) { farU = -1; terrier.g.visible = ball.visible = false; }
  });

  return {
    update(dt) { time.value += dt; for (const f of live) f(dt); },
    /** A dog standing still: breathing, wagging (used for the therapy dog in the office). */
    idleDog(model) { patchGait(model, { move: { value: 0 }, wag: { value: 0.35 }, freq: { value: 0 }, amp: 0, hip: 0.42 }); },
    /** The dog-and-ball moment in Sami's chat. */
    dogDash(from = 0) { dashU = from; },
    /** The robin moment: it splashes in the bird bath. */
    birdSplash() { bath.splash = 3.2; },
    /** The duck moment: the nearest mallard rears up and quacks at you. */
    duckQuack() { const d = ducks.filter(x => x.bones).sort((a, b) => a.g.position.length() - b.g.position.length())[0]; if (d) { d.dabble = -1; d.quack = 0; } },
    ducks
  };
}
