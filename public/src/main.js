// main.js — boot, state machine, render loop.
//
// STATUS: loads a baked day, builds the real island stack, spawns a character on
// the top island, and supports isometric grid-hop movement + manual descend.
// Falling islands + crush/fall death + win are next (Days 2-3) — see README.

import * as THREE from 'three';
import { CFG } from './config.js';
import { createWorld, buildStack, buildPlaceholderStack } from './world.js';
import { createCameraRig, applyFrustum, setIso, frameStack } from './camera.js';
import { loadDay } from './data.js';
import { createPlayer } from './player.js';
// import { createFallScheduler } from './fall.js';
// import { checkRules } from './rules.js';

export const STATE = { LOADING: 'LOADING', FLAT: 'FLAT', ORBIT: 'ORBIT', PLAY: 'PLAY', WIN: 'WIN' };

boot().catch((e) => {
  console.error('[boot] failed:', e);
  const el = document.getElementById('day-label');
  if (el) el.textContent = 'BOOT ERROR: ' + (e && e.message ? e.message : e);
});

async function boot() {
  let state = STATE.LOADING;

  // --- renderer ---
  const canvas = document.getElementById('game');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);

  // --- scene + world ---
  const scene = new THREE.Scene();
  const world = createWorld(scene);

  // --- load the baked day (fall back to a placeholder stack if not baked) ---
  let day = null;
  try {
    day = await loadDay(CFG.START_DAY);
    await buildStack(world, day);
    setDayLabel(`Day ${day.canvas.day} · ${day.canvas.theme} · ${world.islands.length} islands`);
  } catch (err) {
    console.warn('[boot] no baked day, using placeholder stack:', err.message);
    buildPlaceholderStack(world);
    setDayLabel(`placeholder stack · ${err.message}`);
  }

  // --- character (only when we have real masks) ---
  const player = day
    ? createPlayer(world, { onFell: () => flash('You fell — back to the first WIP') })
    : null;

  // --- frame the camera on the ISLAND STACK only (centered + fit, true iso) ---
  const islandBox = new THREE.Box3();
  world.islands.forEach((o) => islandBox.expandByObject(o.mesh));
  const rig = createCameraRig(renderer, islandBox.getCenter(new THREE.Vector3()));
  frameStack(rig, renderer, islandBox);

  setState(STATE.ORBIT);

  // Dev hook.
  window.CC = { THREE, scene, world, rig, renderer, day, player };

  // --- input ---
  const KEYS = {
    ArrowUp: [0, -1], KeyW: [0, -1],
    ArrowDown: [0, 1], KeyS: [0, 1],
    ArrowLeft: [-1, 0], KeyA: [-1, 0],
    ArrowRight: [1, 0], KeyD: [1, 0],
  };
  window.addEventListener('keydown', (e) => {
    if (state === STATE.ORBIT && e.code === 'Enter' && player) {
      e.preventDefault(); startPlay(); return;
    }
    if (state !== STATE.PLAY || !player) return;
    if (KEYS[e.code]) { e.preventDefault(); player.move(...KEYS[e.code]); }
    else if (e.code === 'Space') { e.preventDefault(); player.ascend(); }
    else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') { e.preventDefault(); player.descend(); }
    else if (e.code === 'KeyO' || e.code === 'Escape') { e.preventDefault(); toOrbit(); }
  });

  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight);
    if (state === STATE.PLAY) applyFrustum(rig.cam, renderer, rig.viewSize);
    else frameStack(rig, renderer, islandBox); // keep the world centered + fit
  });

  // --- loop ---
  const tmp = new THREE.Vector3();
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const dt = clock.getDelta();
    if (state === STATE.PLAY && player) {
      player.update(dt);
      // camera follows the character
      const p = player.worldPos();
      tmp.set(p.x, p.y, p.z);
      rig.target.lerp(tmp, CFG.FOLLOW_LERP);
      setIso(rig.cam, rig.target);
    } else if (rig.controls.enabled) {
      rig.controls.update();
    }
    renderer.render(scene, rig.cam);
  });

  function startPlay() {
    rig.controls.enabled = false;
    player.show();
    const p = player.worldPos();
    rig.target.set(p.x, p.y, p.z);
    rig.cam.zoom = 1;
    rig.viewSize = CFG.PLAY_VIEW;
    applyFrustum(rig.cam, renderer, rig.viewSize);
    setIso(rig.cam, rig.target);
    setState(STATE.PLAY);
  }

  function toOrbit() {
    rig.controls.enabled = true;
    frameStack(rig, renderer, islandBox); // re-center + fit the stack
    setState(STATE.ORBIT);
  }

  function setState(s) {
    state = s;
    const hint = document.getElementById('hint');
    if (!hint) return;
    hint.textContent =
      s === STATE.ORBIT ? (player ? 'Drag to orbit · ENTER to start' : 'Drag to orbit')
      : s === STATE.PLAY ? 'WASD/Arrows move (step off = fall) · SPACE climb · SHIFT drop · O orbit'
      : '';
  }

  let flashTimer = 0;
  function flash(msg) {
    const hint = document.getElementById('hint');
    if (!hint) return;
    hint.textContent = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => setState(state), 1500);
  }
}

function setDayLabel(text) {
  const el = document.getElementById('day-label');
  if (el) el.textContent = text;
}
