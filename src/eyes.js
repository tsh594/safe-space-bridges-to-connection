import * as THREE from 'three';

/* =========================================================
   Living eyes and talking mouth for the therapist.
   His model was made with the eyelids closed and separate eyeballs
   placed inside the head; everything is skinned to the head bone.

   - An almond-shaped opening is cut into the eyelid skin in the shader,
     centred on each eyeball and oriented with the model's true frame,
     so the therapist's eyes are open naturally.
   - Blinking: smooth natural blink cycle (fast closure, smooth reopening).
   - Eyeball tracking: continuous gaze oriented toward the user/camera.
   - Talking mouth: lower lip deformation and jaw opening synchronized
     with speech audio and syllables.
   ========================================================= */

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion();

/** Bind-space centre, radius and resting gaze of each eyeball (split by the side of the face). */
function analyseEyeballs(mesh) {
  const pos = mesh.geometry.attributes.position, uv = mesh.geometry.attributes.uv;
  const sides = [[], []];
  for (let i = 0; i < pos.count; i++) sides[pos.getX(i) < 0 ? 0 : 1].push(i);

  // read the eyeball texture to find iris centre vs sclera
  let px = null, W = 0, H = 0;
  const img = mesh.material.map?.image;
  if (img && uv) {
    try {
      W = Math.min(512, img.width); H = Math.min(512, img.height);
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0, W, H); px = g.getImageData(0, 0, W, H).data;
    } catch { px = null; }
  }
  return sides.map(idx => {
    const box = new THREE.Box3();
    for (const i of idx) box.expandByPoint(_a.fromBufferAttribute(pos, i));
    const c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 3.4;
    const gaze = new THREE.Vector3();
    if (px) {
      for (const i of idx) {
        const u = uv.getX(i) % 1, v = uv.getY(i) % 1;
        const x = Math.min(W - 1, Math.max(0, Math.floor((u < 0 ? u + 1 : u) * W)));
        const y = Math.min(H - 1, Math.max(0, Math.floor((v < 0 ? v + 1 : v) * H)));
        const k = (y * W + x) * 4, lum = (px[k] + px[k + 1] + px[k + 2]) / 765;
        if (lum < 0.55) gaze.add(_a.fromBufferAttribute(pos, i).sub(c).normalize().multiplyScalar(0.55 - lum));
      }
    }
    if (gaze.lengthSq() < 1e-8) gaze.set(0, 0, 1);
    return { idx: idx[0], c, r, gaze: gaze.normalize() };
  });
}

/**
 * @param model  the loaded therapist character
 * @param opts   { skin, eyes, camera, radius, drop, maxLook, talking, level }
 */
export function livingEyes(model, {
  skin = 'Material_0_002',
  eyes = 'Material_0_003',
  camera,
  radius = [0.0142, 0.0075],
  drop = 0.0,
  maxLook = 0.65,
  talking = () => false,
  level = () => 0
} = {}) {
  const head = model.getObjectByName('CC_Base_Head');
  let skinMesh = null, eyeMesh = null, lowerTeeth = null;
  model.traverse(o => {
    if (o.isMesh && o.material?.name === skin) skinMesh = o;
    if (o.isMesh && o.material?.name === eyes) eyeMesh = o;
    if (o.isMesh && o.material?.name === 'Material_0_004') lowerTeeth = o;
  });
  if (!head || !skinMesh || !eyeMesh) return { update() {} };
  const balls = analyseEyeballs(eyeMesh);

  /* ---- eyelid openings and talking mouth in the skin ---- */
  const U = {
    uEyeC: { value: [new THREE.Vector3(), new THREE.Vector3()] },
    uAx: { value: new THREE.Vector3(1, 0, 0) },
    uAy: { value: new THREE.Vector3(0, 1, 0) },
    uAz: { value: new THREE.Vector3(0, 0, 1) },
    uR: { value: new THREE.Vector2(...radius) },
    uOpen: { value: 1 },
    uDrop: { value: drop },
    uMouthOpen: { value: 0 }
  };
  const sm = skinMesh.material = skinMesh.material.clone();
  sm.onBeforeCompile = s => {
    Object.assign(s.uniforms, U);
    s.vertexShader = 'uniform float uMouthOpen;\nvarying vec3 vEyeW;\n' + s.vertexShader
      .replace('#include <skinning_vertex>', `#include <skinning_vertex>
  if (uMouthOpen > 0.001 && position.y < 0.812 && position.y > 0.74 && abs(position.x) < 0.038 && position.z > -0.045) {
    float xWeight = 1.0 - smoothstep(0.0, 0.038, abs(position.x));
    float yWeight = smoothstep(0.74, 0.805, position.y);
    float disp = uMouthOpen * 0.016 * xWeight * yWeight;
    transformed.y -= disp;
    transformed.z += disp * 0.25;
  }`)
      .replace('#include <project_vertex>', '#include <project_vertex>\n  vEyeW = (modelMatrix * vec4(transformed, 1.0)).xyz;');

    s.fragmentShader = 'varying vec3 vEyeW; uniform vec3 uEyeC[2]; uniform vec3 uAx, uAy, uAz; uniform vec2 uR; uniform float uOpen, uDrop;\n'
      + s.fragmentShader.replace('void main() {', `void main() {
  for (int i = 0; i < 2; i++) {
    vec3 d = vEyeW - uEyeC[i];
    float x = dot(d, uAx) / uR.x, y = dot(d, uAy) + uDrop, z = dot(d, uAz);
    float hh = uR.y * uOpen * (1.0 - x * x);
    if (abs(x) < 1.0 && z > 0.0 && z < 0.038 && y < hh && y > -hh * 0.75) discard;
  }`);
  };
  sm.customProgramCacheKey = () => 'livingEyes-skin';

  /* ---- eyeballs rotating to gaze at user ---- */
  const E = {
    uBallC: { value: [new THREE.Vector3(), new THREE.Vector3()] },
    uBallR: { value: [0.02, 0.02] },
    uRot: { value: [new THREE.Matrix3(), new THREE.Matrix3()] },
    uInv: { value: new THREE.Matrix4() }
  };
  const em = eyeMesh.material = eyeMesh.material.clone();
  em.onBeforeCompile = s => {
    Object.assign(s.uniforms, E);
    s.vertexShader = 'uniform vec3 uBallC[2]; uniform float uBallR[2]; uniform mat3 uRot[2]; uniform mat4 uInv;\n' + s.vertexShader
      .replace('#include <skinning_vertex>', `#include <skinning_vertex>
  { vec3 w = (modelMatrix * vec4(transformed, 1.0)).xyz;
    for (int i = 0; i < 2; i++) if (distance(w, uBallC[i]) < uBallR[i]) { w = uBallC[i] + uRot[i] * (w - uBallC[i]); transformed = (uInv * vec4(w, 1.0)).xyz; } }`);
  };
  em.customProgramCacheKey = () => 'livingEyes-ball';

  let blinkT = 2.5 + Math.random() * 2.5, blink = -1, double = false, sacT = 0;
  let mouthOpen = 0;
  const sac = new THREE.Vector2();
  const fwd = new THREE.Vector3(), up = new THREE.Vector3(), side = new THREE.Vector3(), mid = new THREE.Vector3(), cam = new THREE.Vector3();
  const gazeW = [new THREE.Vector3(), new THREE.Vector3()], m4 = new THREE.Matrix4();
  const tune = { maxLook, look: true };

  const toWorld = (i, p, out) => { out.copy(p); eyeMesh.applyBoneTransform(i, out); return out.applyMatrix4(eyeMesh.matrixWorld); };

  return {
    U, E, tune, balls,
    update(dt, t = 0) {
      if (!skinMesh.visible) return;
      model.updateMatrixWorld(true);
      eyeMesh.skeleton.update();

      for (let k = 0; k < 2; k++) {
        const B = balls[k];
        toWorld(B.idx, B.c, E.uBallC.value[k]);
        toWorld(B.idx, _b.copy(B.c).addScaledVector(B.gaze, B.r), gazeW[k]).sub(E.uBallC.value[k]).normalize();
        E.uBallR.value[k] = toWorld(B.idx, _b.copy(B.c).add(_a.set(B.r, 0, 0)), _a).distanceTo(E.uBallC.value[k]) * 1.15;
      }
      E.uInv.value.copy(eyeMesh.matrixWorld).invert();

      // Stable head reference frame
      U.uEyeC.value[0].copy(E.uBallC.value[0]);
      U.uEyeC.value[1].copy(E.uBallC.value[1]);
      mid.addVectors(U.uEyeC.value[0], U.uEyeC.value[1]).multiplyScalar(0.5);
      side.subVectors(U.uEyeC.value[1], U.uEyeC.value[0]).normalize();

      model.getWorldQuaternion(_q);
      up.set(0, 1, 0).applyQuaternion(_q).normalize();
      fwd.crossVectors(side, up).normalize();
      camera.getWorldPosition(cam);
      if (fwd.dot(_a.copy(cam).sub(mid)) < 0) fwd.negate();
      up.crossVectors(fwd, side).normalize();
      if (up.y < 0) up.negate();

      U.uAx.value.copy(side);
      U.uAy.value.copy(up);
      U.uAz.value.copy(fwd);

      // Natural blink cycle
      blinkT -= dt;
      if (blink < 0 && blinkT < 0) {
        blink = 0;
        double = Math.random() < 0.2;
        blinkT = 2.5 + Math.random() * 3.5;
      }
      if (blink >= 0) {
        blink += dt;
        if (blink < 0.05) {
          U.uOpen.value = Math.max(0, 1 - blink / 0.05);
        } else if (blink < 0.08) {
          U.uOpen.value = 0;
        } else if (blink < 0.18) {
          const s = (blink - 0.08) / 0.10;
          U.uOpen.value = s * s * (3 - 2 * s);
        } else {
          U.uOpen.value = 1;
          if (double) { double = false; blink = 0; }
          else { blink = -1; }
        }
      }

      // Looking at the user all the time
      if ((sacT -= dt) < 0) {
        sacT = 0.8 + Math.random() * 2.5;
        sac.set((Math.random() - 0.5) * 0.04, (Math.random() - 0.5) * 0.03);
      }
      for (let k = 0; k < 2; k++) {
        const want = _a.copy(cam).addScaledVector(side, sac.x * 0.3).addScaledVector(up, sac.y * 0.3 - 0.01).sub(E.uBallC.value[k]).normalize();
        if (!tune.look) want.copy(fwd);
        const ang = Math.acos(THREE.MathUtils.clamp(want.dot(fwd), -1, 1));
        if (ang > tune.maxLook) want.lerp(fwd, 1 - tune.maxLook / ang).normalize();
        _q.setFromUnitVectors(gazeW[k], want);
        E.uRot.value[k].setFromMatrix4(m4.makeRotationFromQuaternion(_q));
      }

      // Mouth opening while speaking
      const isSpeaking = talking();
      const targetMouth = isSpeaking
        ? Math.min(1.0, Math.max(0.2, level() * 1.7) * (0.55 + 0.45 * Math.sin(t * 15)))
        : 0.0;
      mouthOpen += (targetMouth - mouthOpen) * Math.min(1.0, dt * (targetMouth > mouthOpen ? 24 : 12));
      U.uMouthOpen.value = mouthOpen;
      if (lowerTeeth) {
        lowerTeeth.position.y = -mouthOpen * 0.012;
      }
    }
  };
}

/* =========================================================
   Relaxed hands
   ========================================================= */
const FINGERS = ['Thumb', 'Index', 'Mid', 'Ring', 'Pinky'];
export function relaxedHands(model, { curl = 0.25, sign = 1 } = {}) {
  const joints = [];
  for (const side of ['L', 'R']) for (const [fi, f] of FINGERS.entries()) for (let k = 1; k <= 3; k++) {
    const b = model.getObjectByName(`CC_Base_${side}_${f}${k}`);
    if (b) joints.push({ b, rest: b.quaternion.clone(), f: fi, k, side });
  }
  const knuckle = s => [model.getObjectByName(`CC_Base_${s}_Index1`), model.getObjectByName(`CC_Base_${s}_Pinky1`)];
  const K = { L: knuckle('L'), R: knuckle('R') };
  const tune = { curl, sign, on: true };
  const ax = { L: new THREE.Vector3(), R: new THREE.Vector3() }, _a2 = new THREE.Vector3(), _ax = new THREE.Vector3(), _pq2 = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
  return {
    joints, tune,
    update() {
      if (!tune.on || !joints.length) return;
      for (const J of joints) J.b.quaternion.copy(J.rest);
      if (!tune.curl) return;
      model.updateMatrixWorld(true);
      for (const s of ['L', 'R']) if (K[s][0] && K[s][1]) {
        K[s][1].getWorldPosition(ax[s]);
        K[s][0].getWorldPosition(_a2);
        ax[s].sub(_a2).normalize();
        if (s === 'R') ax[s].negate();
      }
      for (const J of joints) {
        const amt = tune.sign * tune.curl * (J.f === 0 ? 0.25 : 0.75 + J.f * 0.12) * (J.k === 1 ? 0.7 : 1.15);
        J.b.parent.getWorldQuaternion(_pq2);
        _ax.copy(ax[J.side]).applyQuaternion(_pq2.invert()).normalize();
        J.b.quaternion.premultiply(_q2.setFromAxisAngle(_ax, amt));
        J.b.updateMatrixWorld(true);
      }
    }
  };
}
