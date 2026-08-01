// main.js — boot, state machine, render loop.
//
// SKELETON STATUS: boots Three.js, renders a placeholder island stack, and lets
// you free-orbit / toggle a locked isometric view. Real content (baked days,
// movement, falling, win) is wired in over Days 1-5 — see README roadmap.

import * as THREE from 'three';
import { CFG } from './config.js';
import { createWorld, buildPlaceholderStack, topStackY } from './world.js';
import { createCameraRig, applyFrustum, setIso } from './camera.js';
// import { createPlayer } from './player.js';
// import { createFallScheduler } from './fall.js';
// import { checkRules } from './rules.js';
// import { loadDay } from './data.js';
// import { buildStack } from './world.js';

export const STATE = { LOADING: 'LOADING', FLAT: 'FLAT', ORBIT: 'ORBIT', PLAY: 'PLAY', WIN: 'WIN' };
let state = STATE.LOADING;

// --- renderer ---
const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);

// --- scene + world ---
const scene = new THREE.Scene();
const world = createWorld(scene);
buildPlaceholderStack(world); // TODO(Day1): replace with buildStack(world, await loadDay(CFG.START_DAY))

// --- camera rig framed on the middle of the stack ---
const target = new THREE.Vector3(0, topStackY() / 2, 0);
const rig = createCameraRig(renderer, target);
applyFrustum(rig.cam, renderer);
setState(STATE.ORBIT);

// --- input (skeleton: SPACE toggles orbit <-> locked iso) ---
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space') {
    e.preventDefault();
    state === STATE.ORBIT ? lockIso() : unlockOrbit();
  }
});

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  applyFrustum(rig.cam, renderer);
});

// --- loop ---
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  if (rig.controls.enabled) rig.controls.update();
  // TODO: player.update(dt); fall.update(dt); const verdict = checkRules(...);
  renderer.render(scene, rig.cam);
});

function lockIso() {
  rig.controls.enabled = false;
  setIso(rig.cam, rig.target);
  setState(STATE.PLAY);
}

function unlockOrbit() {
  rig.controls.enabled = true;
  setState(STATE.ORBIT);
}

function setState(s) {
  state = s;
  const hint = document.getElementById('hint');
  if (!hint) return;
  hint.textContent =
    s === STATE.ORBIT ? 'Drag to orbit · SPACE to lock isometric'
    : s === STATE.PLAY ? 'Locked isometric · SPACE to free-orbit · (movement TBD)'
    : '';
}
