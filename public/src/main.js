// main.js — boot, state machine, render loop.
//
// STATUS: loads a baked day, builds the real island stack, spawns a character on
// the top island, and supports isometric grid-hop movement + manual descend.
// Falling islands + crush/fall death + win are next (Days 2-3) — see README.

import * as THREE from 'three';
import { CFG } from './config.js?solvability-25';
import { createWorld, buildStack, buildCharacterTestArena, buildPlaceholderStack } from './world.js?solvability-25';
import { createCameraRig, applyFrustum, setIso, setThirdPersonIso, resetThirdPersonCamera, frameStack, panVertical } from './camera.js?solvability-25';
import { loadDay } from './data.js';
import { createPlayer } from './player.js?solvability-25';
import { createFallScheduler } from './fall.js?solvability-25';
import { analyzeWorld } from './solvability.js?solvability-33-revert';
// import { checkRules } from './rules.js';

export const STATE = { LOADING: 'LOADING', FLAT: 'FLAT', ORBIT: 'ORBIT', PLAY: 'PLAY', WIN: 'WIN' };

boot().catch((e) => {
  console.error('[boot] failed:', e);
  const el = document.getElementById('day-label');
  if (el) el.textContent = 'BOOT ERROR: ' + (e && e.message ? e.message : e);
});

async function boot() {
  let state = STATE.LOADING;
  const params = new URLSearchParams(window.location.search);
  const requestedMode = params.get('mode');
  const mode = ['world', 'character', 'test', 'solvability', 'game'].includes(requestedMode) ? requestedMode : 'game';
  const worldInspection = mode === 'world';
  const characterInspection = mode === 'character';
  const physicsTest = mode === 'test';
  const solvabilityTest = mode === 'solvability';
  const characterPhysics = characterInspection || physicsTest || solvabilityTest;

  // --- renderer ---
  const canvas = document.getElementById('game');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  const layerRaycaster = new THREE.Raycaster();
  const layerPointer = new THREE.Vector2();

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
    if (characterInspection) buildCharacterTestArena(world, day.grid);
    else await buildStack(world, day);
    if (solvabilityTest) setDayLabel(`Day ${day.canvas.day} · ${day.canvas.theme} · WORLD SOLVABILITY TEST · ${world.layers.length} LAYERS`);
    else setDayLabel(characterInspection
      ? `Day ${day.canvas.day} · ${day.canvas.theme} · CHARACTER TEST ARENA · 3 PLATFORMS`
      : physicsTest
        ? `Day ${day.canvas.day} · ${day.canvas.theme} · REAL PHYSICS TEST · ${world.layers.length} LAYERS`
      : `Day ${day.canvas.day} · ${day.canvas.theme} · ${world.layers.length} layers`);
  } catch (err) {
    console.warn('[boot] no baked day, using placeholder stack:', err.message);
    buildPlaceholderStack(world);
    setDayLabel(`placeholder stack · ${err.message}`);
  }

  const solvability = solvabilityTest && day ? analyzeWorld(world, CFG) : null;
  if (solvabilityTest && solvability) {
    setDayLabel(`Day ${day.canvas.day} · ${day.canvas.theme} · WORLD SOLVABILITY TEST · ${solvability.layers} LAYERS`);
  }
  renderSolvabilityReport(solvability);

  // --- character (only when we have real masks) ---
  let planningLeft = 0;
  let planningActive = false;
  let planPlayerVisible = false;
  const redraw = { cutoff: 0, highlight: false };
  const redrawControls = document.getElementById('redraw-controls');
  const redrawRange = document.getElementById('redraw-layer');
  const redrawValue = document.getElementById('redraw-value');
  const redrawHL = document.getElementById('redraw-hl');
  const player = day
    ? createPlayer(world, {
      onFell: ({ respawnLayer = 0, livesLost = 0 } = {}) => flash(`LIFE LOST ${livesLost} / respawned on layer ${respawnLayer}`),
      onPlatformChanged: () => updatePlayableVisibility(),
    })
    : null;
  const fall = day ? createFallScheduler(world, {
    onFallComplete: ({ layer }) => player?.onLayerReachedBottom(layer),
    onComplete: () => flash('Canvas painted — all WIPs reached the bottom'),
  }) : null;

  // --- frame the camera on the ISLAND STACK only (centered + fit, true iso) ---
  const islandBox = new THREE.Box3();
  world.layers.forEach((o) => islandBox.expandByObject(o.mesh));
  const rig = createCameraRig(renderer, islandBox.getCenter(new THREE.Vector3()));
  frameStack(rig, renderer, islandBox);

  if (redrawRange) {
    redrawRange.max = String(Math.max(0, world.layers.length - 1));
    redrawRange.value = String(redraw.cutoff);
  }

  setState(STATE.ORBIT);
  updateRedrawView();

  // Dev hook.
  window.CC = { THREE, scene, world, rig, renderer, day, player, fall };

  // --- input ---
  const CHARACTER_KEYS = {
    ArrowUp: [0, -1], ArrowDown: [0, 1],
    ArrowLeft: [-1, 0], ArrowRight: [1, 0],
  };
  const CAMERA_KEYS = {
    KeyW: [0, -1], KeyS: [0, 1],
    KeyA: [-1, 0], KeyD: [1, 0],
  };
  const KEYS = { ...CHARACTER_KEYS, ...CAMERA_KEYS };
  // TEST camera heading is independent from the character's Arrow-key facing.
  // The initial heading is north, matching W / world -Z.
  let cameraFacing = { x: 0, z: -1 };
  const heldKeys = new Set();
  window.addEventListener('keydown', (e) => {
    heldKeys.add(e.code);
    // In the character sandbox, SPACE is also a quick test entry: it ends
    // planning and launches the first jump immediately, so physics can be
    // tested without waiting for the 30-second inspection timer.
    if (state === STATE.ORBIT && planningActive && characterPhysics && e.code === 'Space') {
      e.preventDefault();
      lockPlay();
      player?.jump();
      return;
    }
    const verticalKey = e.code || e.key;
    const cameraVerticalKeys = state === STATE.ORBIT
      ? ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'KeyW', 'KeyS', 'w', 's', 'KeyR', 'KeyF', 'r', 'f']
      : worldInspection
        ? ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'KeyW', 'KeyS', 'w', 's']
        : characterPhysics
          ? ['PageUp', 'PageDown', 'KeyR', 'KeyF', 'r', 'f']
          : ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'];
    if ((state === STATE.ORBIT || (state === STATE.PLAY
      && (worldInspection || characterInspection || physicsTest || solvabilityTest)))
      && cameraVerticalKeys.includes(verticalKey)) {
      e.preventDefault();
      const amount = ['ArrowUp', 'KeyW', 'w', 'PageUp', 'KeyR', 'r'].includes(verticalKey)
        ? (['PageUp', 'KeyR', 'r'].includes(verticalKey) ? 6 : 2)
        : ['ArrowDown', 'KeyS', 's'].includes(verticalKey) ? -2
          : -6;
      panVertical(rig, amount);
      return;
    }
    if (state === STATE.ORBIT && e.code === 'Enter' && player) {
      e.preventDefault(); startPlanning(); return;
    }
    if (state !== STATE.PLAY || !player) return;
    // TEST mode reserves WASD for the camera. Arrow keys are the only
    // character movement keys in that mode.
    if (characterPhysics && CAMERA_KEYS[e.code]) {
      e.preventDefault();
      cameraFacing = { x: CAMERA_KEYS[e.code][0], z: CAMERA_KEYS[e.code][1] };
      return;
    }
    const characterKeys = characterPhysics ? CHARACTER_KEYS : KEYS;
    if (characterKeys[e.code]) {
      e.preventDefault();
      // Support either key order: SPACE+direction and direction+SPACE both
      // become the same directional parabolic jump. A later direction key
      // replaces an already-started vertical jump immediately.
      if (heldKeys.has('Space') && !e.repeat) player.jump(...characterKeys[e.code]);
      else player.move(...characterKeys[e.code]);
    }
    else if (e.code === 'Space') {
      e.preventDefault();
      // Combine SPACE with the currently held walk direction for a
      // directional parabolic jump.
      const directionKeys = characterPhysics ? CHARACTER_KEYS : KEYS;
      const direction = Object.entries(directionKeys).find(([code]) => heldKeys.has(code))?.[1] || [0, 0];
      player.jump(...direction);
    }
    else if (e.code === 'KeyO' || e.code === 'Escape') { e.preventDefault(); toOrbit(); }
  });
  window.addEventListener('keyup', (e) => heldKeys.delete(e.code));

  redrawRange?.addEventListener('input', () => {
    const previous = redraw.cutoff;
    redraw.cutoff = Number(redrawRange.value) || 0;
    updateRedrawView();
    if (previous !== redraw.cutoff) frameRedrawStack();
  });
  redrawHL?.addEventListener('change', () => {
    redraw.highlight = !!redrawHL.checked;
    updateRedrawView();
  });

  // TEST S starts in the orbit/planning view. Let the reviewer identify a
  // visible WIP before pressing ENTER, without changing the camera state.
  // Use click instead of pointerup: OrbitControls also listens to pointer
  // events and may move the release event away from the canvas during a drag.
  // A normal click is still suppressed by the browser when the pointer moved,
  // so orbit dragging remains orbit dragging rather than selecting a WIP.
  canvas.addEventListener('click', (event) => {
    if (solvabilityTest && state === STATE.ORBIT && !planningActive) {
      pickSolvabilityLayer(event);
    }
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
      if (worldInspection) {
        // Physics inspection keeps the exploded-level orbit camera interactive.
        rig.controls.update();
      } else if (characterPhysics) {
        // Character physics modes keep camera and character controls separate:
        // WASD selects the camera heading, while arrows drive the character.
        const characterKeys = characterPhysics ? CHARACTER_KEYS : KEYS;
        const direction = Object.entries(characterKeys).find(([code]) => heldKeys.has(code))?.[1];
        player.setMovementIntent(...(direction || [0, 0]));
        if (direction && !player.state.jumping && !player.state.walking) player.move(...direction);
        player.update(dt);
        if (characterInspection) {
          const cameraDirection = Object.entries(CAMERA_KEYS).find(([code]) => heldKeys.has(code))?.[1];
          if (cameraDirection) cameraFacing = { x: cameraDirection[0], z: cameraDirection[1] };
          const p = player.worldPos();
          tmp.set(p.x, p.y, p.z);
          rig.target.lerp(tmp, CFG.FOLLOW_LERP);
          setThirdPersonIso(rig.cam, tmp, cameraFacing);
        } else if (physicsTest || solvabilityTest) {
          // TEST and TEST S keep the full physics scene inspectable.
          // OrbitControls owns the camera while Arrow keys control the player.
          rig.controls.update();
        } else {
          rig.controls.update();
        }
      } else {
        // Keep walking while a direction is held instead of depending on
        // operating-system key-repeat timing.
        const direction = Object.entries(KEYS).find(([code]) => heldKeys.has(code))?.[1];
        player.setMovementIntent(...(direction || [0, 0]));
        if (direction && !player.state.jumping && !player.state.walking) player.move(...direction);
        player.update(dt);
        // Gameplay camera follows the character only in normal game mode.
        const p = player.worldPos();
        tmp.set(p.x, p.y, p.z);
        rig.target.lerp(tmp, CFG.FOLLOW_LERP);
        setThirdPersonIso(rig.cam, rig.target, player.facing());
        updatePlayableVisibility();
        if (player.atGoal() && fall?.isComplete()) finishPlay();
      }
    } else if (rig.controls.enabled) {
      rig.controls.update();
    }
    renderer.render(scene, rig.cam);
  });

  function startPlanning() {
    planningActive = true;
    planningLeft = CFG.PLAN_TIME;
    planPlayerVisible = !worldInspection;
    if (worldInspection) player.hide();
    else player.show();
    world.ground.visible = true;
    enableInspectionCamera();
    setState(STATE.ORBIT);
    setTimer(planningLeft);
  }

  function lockPlay() {
    planningActive = false;
    planPlayerVisible = false;
    rig.controls.enabled = false;
    setTimer(0);
    if (worldInspection || characterInspection || physicsTest || solvabilityTest) {
      // Inspection modes keep the full exploded world visible. The character
      // sandbox updates the player but deliberately does not start collapse.
      // Keep the character rendered during inspection as well; this prevents
      // the collapse transition from making the player appear to disappear.
      if (characterInspection || physicsTest || solvabilityTest) player.show();
      else player.hide();
      if (characterInspection) rig.controls.enabled = false;
      else enableInspectionCamera();
      world.ground.visible = true;
      world.layers.forEach((o) => {
        [o.mesh, o.tileMesh, o.side, o.bottom].forEach((part) => { if (part) part.visible = true; });
      });
      if (characterInspection) {
        // Character physics modes exercise the real close camera. Press O to
        // return to the orbit/planning view when the whole stack needs inspection.
        resetThirdPersonCamera(rig.cam);
        const p = player.worldPos();
        rig.target.set(p.x, p.y, p.z);
        rig.cam.zoom = 1;
        rig.viewSize = CFG.PLAY_VIEW;
        applyFrustum(rig.cam, renderer, rig.viewSize);
        setThirdPersonIso(rig.cam, rig.target, cameraFacing);
      } else if (physicsTest || solvabilityTest) {
        // TEST and TEST S use the real physics scene with a manually orbitable
        // full-level camera, so the report, player, and WIPs remain visible.
        frameStack(rig, renderer, islandBox);
        enableInspectionCamera();
      } else {
        // Re-enter inspection from a deterministic full-level view, even if
        // the previous session left the camera in close gameplay mode.
        frameStack(rig, renderer, islandBox);
        enableInspectionCamera();
      }
      if (worldInspection || physicsTest || solvabilityTest) fall?.start();
      setTimer(0);
      setState(STATE.PLAY);
      return;
    }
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
    planPlayerVisible = false;
    enableInspectionCamera();
    player.hide();
    world.ground.visible = true;
    world.layers.forEach((o) => {
      [o.mesh, o.tileMesh, o.side, o.bottom].forEach((part) => { if (part) part.visible = true; });
    });
    resetThirdPersonCamera(rig.cam);
    frameRedrawStack(); // re-center + fit the currently selected redraw stack
    setTimer(planningLeft);
    setState(STATE.ORBIT);
  }

  function enableInspectionCamera() {
    rig.controls.enabled = true;
    rig.controls.enableRotate = true;
    rig.controls.enableZoom = true;
    rig.controls.enablePan = true;
    rig.controls.screenSpacePanning = true;
    rig.controls.update();
  }

  function frameRedrawStack() {
    const box = new THREE.Box3();
    world.layers
      .filter((layer) => layer.index >= redraw.cutoff)
      .forEach((layer) => box.expandByObject(layer.mesh));
    frameStack(rig, renderer, box.isEmpty() ? islandBox : box);
  }

  function setRedrawMaterial(part, dimmed) {
    if (!part?.material) return;
    const materials = Array.isArray(part.material) ? part.material : [part.material];
    for (const material of materials) {
      material.userData ||= {};
      material.userData.ccRedrawOriginal ||= {
        opacity: material.opacity,
        transparent: material.transparent,
        depthWrite: material.depthWrite,
      };
      const original = material.userData.ccRedrawOriginal;
      material.opacity = dimmed ? 0.16 : original.opacity;
      material.transparent = dimmed || original.transparent;
      material.depthWrite = dimmed ? false : original.depthWrite;
      material.needsUpdate = true;
    }
  }

  function updateRedrawView() {
    const active = state === STATE.ORBIT && !!day;
    if (redrawControls) redrawControls.hidden = !active;
    if (redrawValue) redrawValue.textContent = active ? `Layer ${redraw.cutoff} +` : '';
    if (redrawHL) redrawHL.checked = redraw.highlight;
    world.layers.forEach((layer) => {
      const visible = !active || layer.index >= redraw.cutoff;
      const dimmed = active && redraw.highlight && visible && layer.index !== redraw.cutoff;
      [layer.mesh, layer.tileMesh, layer.side, layer.bottom].forEach((part) => {
        if (!part) return;
        part.visible = visible;
        setRedrawMaterial(part, dimmed);
      });
    });
    // A plan cutoff may hide layer 0, so do not leave the character floating
    // in the inspection view. Gameplay restores it when the plan is locked.
    if (active && planningActive && player) {
      if (!planPlayerVisible || redraw.cutoff > player.state.layer) player.hide();
      else player.show();
    }
  }

  function pickSolvabilityLayer(event) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    layerPointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    layerPointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    layerRaycaster.setFromCamera(layerPointer, rig.cam);

    const pickables = [];
    const pickableLayers = new Map();
    const topMeshes = new Set();
    for (const layer of world.layers) {
      for (const part of [layer.mesh, layer.tileMesh, layer.side, layer.bottom]) {
        if (!part) continue;
        pickables.push(part);
        pickableLayers.set(part, layer);
        if (part === layer.mesh) topMeshes.add(part);
      }
    }
    const hits = layerRaycaster.intersectObjects(pickables, false);
    const grid = day?.grid || CFG.GRID_N;
    const cellW = CFG.PLANE_W / grid;
    for (const hit of hits) {
      const layer = pickableLayers.get(hit.object);
      if (!layer) continue;
      // Top planes are geometrically full rectangles, so reject transparent
      // cells. Side/bottom geometry is already generated only from solid data.
      if (topMeshes.has(hit.object)) {
        const gx = Math.max(0, Math.min(grid - 1, Math.floor(hit.point.x / cellW + grid / 2)));
        const gy = Math.max(0, Math.min(grid - 1, Math.floor(hit.point.z / cellW + grid / 2)));
        if (layer.mask?.[gy * grid + gx] !== '1') continue;
      }
      flash(`Layer ${layer.index}`);
      return;
    }
    flash('No island at pointer');
  }

  function updatePlayableVisibility() {
    if (!player || state !== STATE.PLAY) return;
    if (worldInspection || characterInspection || physicsTest || solvabilityTest) {
      world.layers.forEach((o) => {
        [o.mesh, o.tileMesh, o.side, o.bottom].forEach((part) => { if (part) part.visible = true; });
      });
      return;
    }
    const current = player.state.layer;
    world.layers.forEach((o) => {
      const visible = o.index <= current + 1;
      [o.mesh, o.tileMesh, o.side, o.bottom].forEach((part) => { if (part) part.visible = visible; });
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
      s === STATE.ORBIT ? (planningActive ? 'Orbit / zoom · Arrow keys or PageUp/PageDown move vertically · camera locks when timer ends' : (player ? 'Orbit / zoom · Arrow keys or PageUp/PageDown move vertically · ENTER to begin planning' : 'Orbit / zoom'))
      : s === STATE.PLAY ? (worldInspection
        ? 'WORLD PHYSICS · Drag to orbit · watching WIPs fall into the canvas'
        : characterInspection
          ? 'CHARACTER PHYSICS · Arrow keys character · SPACE jump · WASD camera heading · O opens orbit view'
          : solvabilityTest
            ? 'TEST S · solvability report · Arrow keys character · SPACE jump · Drag to orbit/zoom'
          : physicsTest
            ? 'PHYSICS TEST · Arrow keys character · SPACE jump · Drag to orbit/zoom · O opens plan view'
            : 'REAL GAME · WASD/Arrows walk · SPACE jump · O reopen the plan view')
      : '';
    updateRedrawView();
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

  function renderSolvabilityReport(report) {
    const panel = document.getElementById('solvability-report');
    if (!panel) return;
    if (!report) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    panel.className = report.valid ? 'pass' : 'fail';
    const status = report.valid ? 'SOLVABLE · PASS' : 'SOLVABILITY BLOCKED · REVIEW';
    const route = report.firstBlocked
      ? `first blocked transfer: layer ${report.firstBlocked.from} → ${report.firstBlocked.to}`
      : 'route reaches the final layer';
    const issues = report.issues.length
      ? `\n${report.issues.slice(0, 3).map((issue) => `• ${issue}`).join('\n')}`
      : '';
    const layerSummary = report.sourceLayers && report.sourceLayers !== report.layers
      ? `${report.sourceLayers} source layers → ${report.layers} playable layers`
      : `${report.layers} layers`;
    const optional = report.skippedLayers?.length
      ? `\nretained optional layers: ${report.skippedLayers.slice(0, 12).map(({ layer, wip }) => `${layer} (WIP ${wip})`).join(', ')}${report.skippedLayers.length > 12 ? `, +${report.skippedLayers.length - 12} more` : ''}`
      : '';
    panel.textContent = `${status}\n${layerSummary} · ${report.solidLayers} solid · ${report.totalIslands} islands\n${route}${optional}${issues}`;
  }
}

function setDayLabel(text) {
  const el = document.getElementById('day-label');
  if (el) el.textContent = text;
}

