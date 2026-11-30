import * as THREE from 'three';

/* =========================================================
   Living characters: one system for every person in Safe Space
   (the therapist, Sami, Leo, and anyone added later).

   It reads what a model offers and uses the best it can:
   - Face shapes (Character Creator / ARKit / visemes): real blinks, lip sync
     (jaw + mouth shapes from the voice), smiles and frowns with the mood.
   - Only bones (Meshy + AccuRig, Mixamo): eye contact by turning the head
     and neck toward you, jaw movement if there is a jaw bone, nods.
   Everything is layered on top of the body animation clips, every frame.

   Drop a better model in (e.g. a Character Creator export as leo.glb) and it
   upgrades automatically: no code per character.
   ========================================================= */

const ANY = (names, re) => names.find(n => re.test(n));
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _q = new THREE.Quaternion(), _pq = new THREE.Quaternion(), _ax = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/** Morph targets by name across all meshes: setMorph('jawOpen', 0.4) drives every mesh that has it. */
function morphTable(model) {
  const table = new Map();
  model.traverse(o => {
    if (!o.isMesh || !o.morphTargetDictionary) return;
    for (const [name, idx] of Object.entries(o.morphTargetDictionary)) {
      if (!table.has(name)) table.set(name, []);
      table.get(name).push([o, idx]);
    }
  });
  return table;
}

/** Rotate a bone (from the pose the animation just set) about a world axis. */
function turnWorld(bone, axisWorld, ang) {
  if (!bone || !ang) return;
  bone.parent.getWorldQuaternion(_pq);
  _ax.copy(axisWorld).applyQuaternion(_pq.invert()).normalize();
  bone.quaternion.premultiply(_q.setFromAxisAngle(_ax, ang));
}

/**
 * @param model   the loaded character model
 * @param opts    {
 *   viewer: { getWorldPosition(v) }   who they look at (the player's head)
 *   talking(): boolean                 is this character speaking right now
 *   level(): number                    voice loudness 0..1 while speaking
 *   mood(): number                     -1 tense … 0 neutral … 1 warm
 *   clips: AnimationClip[]             to know which bones the animation already drives
 *   lookLimit, headShare, jawBoneOpen  optional tuning
 * }
 */
export function makeLiving(model, opts) {
  const { viewer, talking = () => false, level = () => 0, mood = () => 0, clips = [], lookLimit = 0.75, jawBoneOpen = 0.22 } = opts;
  const bones = []; model.traverse(o => { if (o.isBone) bones.push(o); });
  const byName = n => bones.find(b => b.name === n);
  const find = re => bones.find(b => re.test(b.name) && !/end|top|nub|twist/i.test(b.name));
  const head = byName('CC_Base_Head') || find(/(^|[_:])head$/i) || find(/head/i);
  const neck = byName('CC_Base_NeckTwist01') || find(/neck/i);
  const jaw = byName('CC_Base_JawRoot') || find(/jaw/i);
  const eyeL = byName('CC_Base_L_Eye') || find(/(left|_l_|l_)eye|eye[_.]?l$/i);
  const eyeR = byName('CC_Base_R_Eye') || find(/(right|_r_|r_)eye|eye[_.]?r$/i);
  const animated = new Set(clips.flatMap(c => c.tracks.map(t => t.name.split('.')[0])));
  const rest = new Map(); for (const b of [head, neck, jaw, eyeL, eyeR]) if (b) rest.set(b, b.quaternion.clone());

  // face shapes, by the naming schemes in common use (ARKit, Character Creator, Oculus visemes)
  const M = morphTable(model), names = [...M.keys()];
  const shape = {
    blinkL: ANY(names, /^(eyeBlinkLeft|Eye_Blink_L|eyeBlink_L|Blink_L)$/i), blinkR: ANY(names, /^(eyeBlinkRight|Eye_Blink_R|eyeBlink_R|Blink_R)$/i),
    blink: ANY(names, /^(eyesClosed|Eye_Blink|blink|eyeBlink)$/i),
    jaw: ANY(names, /^(jawOpen|Jaw_Open|Mouth_Open|mouthOpen|V_Open|viseme_aa)$/i),
    oh: ANY(names, /^(viseme_O|V_Tight_O|mouthFunnel|Mouth_Funnel|viseme_U)$/i),
    ee: ANY(names, /^(viseme_E|viseme_I|V_Wide|mouthStretchLeft|Mouth_Stretch_L)$/i),
    mbp: ANY(names, /^(viseme_PP|V_Explosive|mouthClose|Mouth_Close)$/i),
    smileL: ANY(names, /^(mouthSmileLeft|Mouth_Smile_L|mouthSmile_L)$/i), smileR: ANY(names, /^(mouthSmileRight|Mouth_Smile_R|mouthSmile_R)$/i),
    smile: ANY(names, /^(mouthSmile|Mouth_Smile|smile)$/i),
    browIn: ANY(names, /^(browInnerUp|Brow_Raise_Inner_L|browInnerUp_L)$/i),
    frownL: ANY(names, /^(mouthFrownLeft|Mouth_Frown_L)$/i), frownR: ANY(names, /^(mouthFrownRight|Mouth_Frown_R)$/i)
  };
  const set = (name, v) => { if (!name) return; for (const [o, i] of M.get(name)) o.morphTargetInfluences[i] = v; };
  const hasFace = !!(shape.jaw || shape.blinkL || shape.blink);

  const S = { yaw: 0, pitch: 0, blinkT: 1 + Math.random() * 3, blink: -1, dbl: false, open: 0, vis: 0, visT: 0, visK: 0, smile: 0, sacT: 0, sac: new THREE.Vector2(), nodT: 0, nod: 0 };
  const view = new THREE.Vector3(), fwd = new THREE.Vector3(), side = new THREE.Vector3();

  return {
    hasFace, shapes: shape, bones: { head, neck, jaw, eyeL, eyeR },
    update(dt, t) {
      if (!model.visible || !head) return;
      // bones the clips don't drive would otherwise accumulate our rotations: start them from rest
      for (const [b, q] of rest) if (!animated.has(b.name)) b.quaternion.copy(q);
      model.updateMatrixWorld(true);

      /* ---- eye contact: turn neck + head toward you, within natural limits, smoothly ---- */
      viewer.getWorldPosition(view);
      if ((S.sacT -= dt) < 0) { S.sacT = 0.6 + Math.random() * 2.5; S.sac.set((Math.random() - 0.5) * 0.08, (Math.random() - 0.5) * 0.05); }
      model.getWorldQuaternion(_q); fwd.set(0, 0, 1).applyQuaternion(_q); fwd.y = 0; fwd.normalize();
      side.crossVectors(UP, fwd).normalize();
      head.getWorldPosition(_a);
      _b.subVectors(view, _a);
      const wantYaw = THREE.MathUtils.clamp(Math.atan2(_b.dot(side), _b.dot(fwd)) + S.sac.x, -lookLimit, lookLimit);
      const wantPitch = THREE.MathUtils.clamp(Math.atan2(_b.y, Math.hypot(_b.dot(side), _b.dot(fwd))) + S.sac.y, -0.35, 0.3);
      const k = Math.min(1, dt * 4);
      S.yaw += (wantYaw - S.yaw) * k; S.pitch += (wantPitch - S.pitch) * k;

      // nods: small, frequent while listening to you; rhythmic while talking
      const speakingNow = talking(), lv = speakingNow ? level() : 0;
      if ((S.nodT -= dt) < 0) { S.nodT = speakingNow ? 0.5 + Math.random() * 0.8 : 3 + Math.random() * 5; S.nod = speakingNow ? 0.04 + lv * 0.05 : 0.06; }
      S.nod *= Math.pow(0.02, dt);
      const nod = Math.sin(t * 7) * S.nod;

      const sideW = _a.crossVectors(fwd, UP).normalize(); // pitch axis across the face: +angle lifts the face
      turnWorld(neck, UP, S.yaw * 0.35); turnWorld(neck, sideW, S.pitch * 0.3);
      neck?.updateMatrixWorld(true);
      turnWorld(head, UP, S.yaw * (neck ? 0.65 : 1)); turnWorld(head, sideW, S.pitch * (neck ? 0.7 : 1) - nod);

      /* ---- blinking ---- */
      if ((S.blinkT -= dt) < 0 && S.blink < 0) { S.blink = 0; S.dbl = Math.random() < 0.15; S.blinkT = 2 + Math.random() * 4; }
      let b = 0;
      if (S.blink >= 0) {
        S.blink += dt;
        b = S.blink < 0.07 ? S.blink / 0.07 : S.blink < 0.11 ? 1 : Math.max(0, 1 - (S.blink - 0.11) / 0.13);
        if (S.blink > 0.24) { if (S.dbl) { S.dbl = false; S.blink = 0; } else S.blink = -1; }
      }
      set(shape.blinkL, b); set(shape.blinkR, b); if (!shape.blinkL) set(shape.blink, b);

      /* ---- talking: jaw follows the voice, mouth shapes cycle with syllables ---- */
      const wantOpen = speakingNow ? Math.min(1, lv * 1.6) : 0;
      S.open += (wantOpen - S.open) * Math.min(1, dt * (wantOpen > S.open ? 22 : 12));
      if ((S.visT -= dt) < 0) { S.visT = 0.09 + Math.random() * 0.09; S.vis = speakingNow ? Math.floor(Math.random() * 4) : 0; }
      S.visK += ((speakingNow ? 1 : 0) - S.visK) * Math.min(1, dt * 10);
      if (shape.jaw) set(shape.jaw, S.open * 0.55);
      else if (jaw) turnWorld(jaw, sideW, -S.open * jawBoneOpen); // negative = chin down
      set(shape.oh, S.vis === 1 ? S.open * 0.6 * S.visK : 0);
      set(shape.ee, S.vis === 2 ? S.open * 0.5 * S.visK : 0);
      set(shape.mbp, S.vis === 3 && S.open < 0.3 ? 0.5 * S.visK : 0);

      /* ---- mood on the face ---- */
      const m = mood();
      S.smile += ((m > 0 ? 0.35 * m : 0) - S.smile) * Math.min(1, dt * 2);
      set(shape.smileL, S.smile); set(shape.smileR, S.smile); if (!shape.smileL) set(shape.smile, S.smile);
      const tense = m < 0 ? -m * 0.35 : 0;
      set(shape.browIn, tense); set(shape.frownL, tense * 0.6); set(shape.frownR, tense * 0.6);
    }
  };
}
