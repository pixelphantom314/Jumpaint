// main.js — boot, state machine, render loop.
//
// STATUS: loads a baked day, builds the real island stack, spawns a character on
// the top island, and supports isometric grid-hop movement + manual descend.
// Falling islands + crush/fall death + win are next (Days 2-3) — see README.

import * as THREE from 'three';
import { CFG } from './config.js';
import { createWorld, buildStack, buildPlaceholderStack } from './world.js?review53-2';
import { createCameraRig, applyFrustum, setIso, setThirdPersonIso, frameStack } from './camera.js';
import { loadDay } from './data.js';
import { createPlayer } from './player.js?review53-2';
import { createFallScheduler } from './fall.js';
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
  // Keep sessions that still have an older cached world module compatible
  // while the terminology migrates from `islands` to `layers`.
  world.layers = world.layers || world.islands || [];
  world.islands = world.islands || world.layers;

  // --- load the baked day (fall back to a placeholder stack if not baked) ---
  let day = null;
  const requestedDay = new URLSearchParams(window.location.search).get('day') || CFG.START_DAY;
  try {
    day = await loadDay(requestedDay);
    await buildStack(world, day);
    setDayLabel(`Day ${day.canvas.day} · ${day.canvas.theme} · ${world.layers.length} layers`);
  } catch (err) {
    console.warn('[boot] no baked day, using placeholder stack:', err.message);
    buildPlaceholderStack(world);
    setDayLabel(`placeholder stack · ${err.message}`);
  }

  // --- character (only when we have real masks) ---
  let planningLeft = 0;
  let planningActive = false;
  const player = day
    ? createPlayer(world, {
      onFell: () => flash('You fell — back to the first WIP'),
      onPlatformChanged: () => updatePlayableVisibility(),
    })
    : null;
  const fall = day ? createFallScheduler(world, {
    onFallStart: ({ from }) => flash(`WIP ${from} falling to the canvas`),
    onComplete: () => flash('Canvas painted — all WIPs reached the bottom'),
  }) : null;

  // --- frame the camera on the ISLAND STACK only (centered + fit, true iso) ---
  const islandBox = new THREE.Box3();
  world.layers.forEach((o) => islandBox.expandByObject(o.mesh));
  const rig = createCameraRig(renderer, islandBox.getCenter(new THREE.Vector3()));
  frameStack(rig, renderer, islandBox);

  setState(STATE.ORBIT);

  // Dev hook.
  window.CC = { THREE, scene, world, rig, renderer, day, player, fall };

  // --- input ---
  const KEYS = {
    ArrowUp: [0, -1], KeyW: [0, -1],
    ArrowDown: [0, 1], KeyS: [0, 1],
    ArrowLeft: [-1, 0], KeyA: [-1, 0],
    ArrowRight: [1, 0], KeyD: [1, 0],
  };
  window.addEventListener('keydown', (e) => {
    if (state === STATE.ORBIT && e.code === 'Enter' && player) {
      e.preventDefault(); startPlanning(); return;
    }
    if (state !== STATE.PLAY || !player) return;
    if (KEYS[e.code]) { e.preventDefault(); player.move(...KEYS[e.code]); }
    else if (e.code === 'Space') { e.preventDefault(); player.jump(); }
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
    if (state === STATE.ORBIT && planningActive) {
      planningLeft = Math.max(0, planningLeft - dt);
      setTimer(planningLeft);
      if (planningLeft <= 0) lockPlay();
      rig.controls.update();
    } else if (state === STATE.PLAY && player) {
      fall?.update(dt);
      player.update(dt);
      // camera follows the character
      const p = player.worldPos();
      tmp.set(p.x, p.y, p.z);
      rig.target.lerp(tmp, CFG.FOLLOW_LERP);
      setThirdPersonIso(rig.cam, rig.target);
      updatePlayableVisibility();
      if (player.atGoal()) finishPlay();
    } else if (rig.controls.enabled) {
      rig.controls.update();
    }
    renderer.render(scene, rig.cam);
  });

  function startPlanning() {
    planningActive = true;
    planningLeft = CFG.PLAN_TIME;
    player.show();
    world.ground.visible = true;
    rig.controls.enabled = true;
    setState(STATE.ORBIT);
    setTimer(planningLeft);
  }

  function lockPlay() {
    planningActive = false;
    rig.controls.enabled = false;
    setTimer(0);
    player.show();
    world.ground.visible = false;
    const p = player.worldPos();
    rig.target.set(p.x, p.y, p.z);
    rig.cam.zoom = 1;
    rig.viewSize = CFG.PLAY_VIEW;
    applyFrustum(rig.cam, renderer, rig.viewSize);
    setThirdPersonIso(rig.cam, rig.target);
    updatePlayableVisibility();
    fall?.start();
    setState(STATE.PLAY);
  }

  function toOrbit() {
    planningActive = true;
    planningLeft = CFG.PLAN_TIME;
    rig.controls.enabled = true;
    player.hide();
    world.ground.visible = true;
    world.layers.forEach((o) => {
      [o.mesh, o.side, o.bottom].forEach((part) => { if (part) part.visible = true; });
    });
    frameStack(rig, renderer, islandBox); // re-center + fit the stack
    setTimer(planningLeft);
    setState(STATE.ORBIT);
  }

  function updatePlayableVisibility() {
    if (!player || state !== STATE.PLAY) return;
    const current = player.state.layer;
    world.layers.forEach((o) => {
      const visible = o.index <= current + 1;
      [o.mesh, o.side, o.bottom].forEach((part) => { if (part) part.visible = visible; });
    });
  }

  function finishPlay() {
    setState(STATE.WIN);
    flash('Canvas complete — final WIP reached');
  }

  function setState(s) {
    state = s;
    const hint = document.getElementById('hint');
    if (!hint) return;
    hint.textContent =
      s === STATE.ORBIT ? (planningActive ? 'Plan the route · camera locks when the timer ends' : (player ? 'Drag to inspect · ENTER to begin planning' : 'Drag to orbit'))
      : s === STATE.PLAY ? 'WASD/Arrows jump · SPACE jump in place · O reopen the plan view'
      : '';
  }

  function setTimer(seconds) {
    const el = document.getElementById('timer');
    if (!el) return;
    el.textContent = planningActive ? `PLAN ${Math.ceil(seconds)}s` : '';
    el.style.opacity = planningActive ? '1' : '0';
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
