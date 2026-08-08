// main.js — boot, state machine, render loop.
//
// STATUS: loads a baked day, builds the real island stack, spawns a character on
// the top island, and supports isometric grid-hop movement + manual descend.
// Falling islands + crush/fall death + win are next (Days 2-3) — see README.

import * as THREE from 'three';
import { CFG, DIFFICULTIES, DEFAULT_DIFFICULTY, DIFFICULTY_KEYS } from './config.js?checkpoint-1';

const DIFFICULTY_STORAGE_KEY = 'canvas-collapse.difficulty';
function readStoredDifficulty() {
  try {
    const t = window.localStorage.getItem(DIFFICULTY_STORAGE_KEY);
    return DIFFICULTIES[t] ? t : DEFAULT_DIFFICULTY;
  } catch {
    return DEFAULT_DIFFICULTY;
  }
}
// Overwrite the tunables in CFG from a difficulty preset. CFG is read live by
// the gameplay consumers (draw limits, fall duration, plan/ink timers) and at
// creation time for the player's lives / ink charges, so this must run BEFORE
// createPlayer for lives to take, and callers refresh already-captured state.
function applyDifficultyToCFG(tier) {
  const preset = DIFFICULTIES[tier] || DIFFICULTIES[DEFAULT_DIFFICULTY];
  for (const key of DIFFICULTY_KEYS) if (preset[key] != null) CFG[key] = preset[key];
  return preset;
}
import { createWorld, buildStack, buildFinalCanvas, buildCharacterTestArena, buildPlaceholderStack, buildDrawnLayer } from './world.js?paint-1';
import { createCameraRig, applyFrustum, setIso, setFlat, setThirdPersonIso, resetThirdPersonCamera, frameStack, panVertical } from './camera.js?solvability-25';
import { loadDay } from './data.js';
import { createPlayer } from './player.js?paint-1';
import { createFallScheduler } from './fall.js?paint-1';
import { createEffects } from './effects.js?paint-1';
import { createTutorial } from './tutorial.js?paint-1';
import { initSolvtestMode } from './solvtest_mode.js?solvtest-1';
// import { checkRules } from './rules.js';

export const STATE = { LOADING: 'LOADING', FLAT: 'FLAT', ORBIT: 'ORBIT', PLAY: 'PLAY', WIN: 'WIN', LOST: 'LOST' };

boot().catch((e) => {
  console.error('[boot] failed:', e);
  const el = document.getElementById('day-label');
  if (el) el.textContent = 'BOOT ERROR: ' + (e && e.message ? e.message : e);
  document.documentElement.dataset.appBoot = 'error';
  const loading = document.getElementById('boot-loading');
  if (loading) loading.style.display = 'none';
  const error = document.getElementById('boot-error');
  if (error) error.style.display = 'grid';
});

async function boot() {
  let state = STATE.LOADING;
  const params = new URLSearchParams(window.location.search);
  const requestedDayParam = params.get('day');
  const introTourRequested = params.get('intro') === '1';
  const autoStartPlanning = params.get('start') === 'planning';
  const lobby = document.getElementById('lobby');
  const gameCanvas = document.getElementById('game');
  const hud = document.getElementById('hud');
  const bootLoading = document.getElementById('boot-loading');
  if (!requestedDayParam) {
    document.documentElement.dataset.appBoot = 'lobby';
    if (bootLoading) bootLoading.style.display = 'none';
    lobby?.removeAttribute('hidden');
    if (gameCanvas) gameCanvas.hidden = true;
    if (hud) hud.hidden = true;
    return;
  }
  document.documentElement.dataset.appBoot = 'loading';
  if (bootLoading) bootLoading.style.display = '';
  lobby?.setAttribute('hidden', '');
  if (gameCanvas) gameCanvas.hidden = false;
  if (hud) hud.hidden = false;
  const requestedMode = params.get('mode');
  const normalizedMode = requestedMode === 'live-draw' ? 'livedraw' : requestedMode;
  const mode = ['drawtest', 'livedraw', 'solvtest'].includes(normalizedMode) ? normalizedMode : 'drawtest';
  const solvtest = mode === 'solvtest';
  const worldInspection = mode === 'world';
  const characterInspection = mode === 'character';
  const drawPhysicsTest = mode === 'drawtest';
  const liveDraw = mode === 'livedraw';
  const characterPhysics = characterInspection || drawPhysicsTest || liveDraw;
  // Apply the chosen difficulty into CFG before the world/player are built, so
  // lives, ink charges, plan pixels and fall speed all take from the preset.
  // Solvtest keeps the raw CFG so its Build Report stays a stable reference.
  let difficulty = readStoredDifficulty();
  if (!solvtest) applyDifficultyToCFG(difficulty);
  let introTourActive = introTourRequested;
  let introTourStep = 0;
  let introTourElapsed = 0;
  let introDemoPath = -1;
  let introDemoActions = [];
  let introDemoActionIndex = 0;
  let introDemoWait = 0;
  let introDemoJumpStarted = false;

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
  let finalCanvas = null;
  const requestedDay = requestedDayParam || CFG.START_DAY;
  try {
    day = await loadDay(requestedDay);
    if (characterInspection) buildCharacterTestArena(world, day.grid);
    else await buildStack(world, day);
    if (!characterInspection) {
      try {
        finalCanvas = await buildFinalCanvas(world, day);
      } catch (error) {
        console.warn('[boot] completed canvas unavailable:', error.message);
      }
    }
    setDayLabel(characterInspection
      ? `Day ${day.canvas.day} · ${day.canvas.theme} · CHARACTER TEST ARENA · 3 PLATFORMS`
      : drawPhysicsTest
        ? `Day ${day.canvas.day} · ${day.canvas.theme} · DRAW TEST · ${world.layers.length} LAYERS`
      : liveDraw
        ? `Day ${day.canvas.day} · ${day.canvas.theme} · LIVE DRAW · ${world.layers.length} LAYERS`
      : `Day ${day.canvas.day} · ${day.canvas.theme} · ${world.layers.length} layers`);
  } catch (err) {
    console.warn('[boot] no baked day, using placeholder stack:', err.message);
    buildPlaceholderStack(world);
    setDayLabel(`placeholder stack · ${err.message}`);
  }

  // The world is now complete enough to reveal. The loading layer stays above
  // the canvas while the async build is in progress, so no empty/partial scene
  // flashes between the lobby and the selected world.
  document.documentElement.dataset.appBoot = 'ready';
  if (bootLoading) bootLoading.style.display = 'none';

  renderSolvabilityReport(null);

  // --- character (only when we have real masks) ---
  let planningLeft = 0;
  let planningActive = false;
  let planningReady = false;
  let inkActive = false;
  let inkLeft = 0;
  let inkCharges = liveDraw ? CFG.LIVE_DRAW_CHARGES : 0;
  let inkTargetLayer = null;
  let planPlayerVisible = false;
  let closeCharacterCamera = false;
  let finalWipReached = false;
  let finalCelebrationStarted = false;
  let completedCanvasShown = false;
  let runStarted = false;
  let runElapsed = 0;
  let runElapsedAtWin = 0;
  let runPixelsSpent = 0;
  const COMPLETED_CANVAS_HOLD_MS = 3000;
  const CAMERA_MODE_STORAGE_KEY = 'canvas-collapse.camera-mode';
  let gameplayCameraMode = (() => {
    try {
      return window.localStorage.getItem(CAMERA_MODE_STORAGE_KEY) === 'free' ? 'free' : 'fixed';
    } catch {
      return 'fixed';
    }
  })();
  const redraw = { cutoff: Math.max(0, world.layers.length - 1), highlight: false };
  const redrawControls = document.getElementById('redraw-controls');
  const redrawRange = document.getElementById('redraw-layer');
  const redrawValue = document.getElementById('redraw-value');
  const redrawHL = document.getElementById('redraw-hl');
  const levelStatus = document.getElementById('level-status');
  const drawToolbox = document.getElementById('draw-toolbox');
  const drawModeButton = document.getElementById('draw-mode');
  const eraseModeButton = document.getElementById('erase-mode');
  const drawColorButtons = [...document.querySelectorAll('[data-draw-color]')];
  const drawBrushMinus = document.getElementById('draw-brush-minus');
  const drawBrushValue = document.getElementById('draw-brush-value');
  const drawBrushPlus = document.getElementById('draw-brush-plus');
  const drawUndoButton = document.getElementById('draw-undo');
  const drawRedoButton = document.getElementById('draw-redo');
  const drawDumpButton = document.getElementById('draw-dump');
  const drawSaveButton = document.getElementById('draw-save');
  const drawRemaining = document.getElementById('draw-remaining');
  const introModeChoice = document.getElementById('intro-mode-choice');
  const introModeHelp = document.getElementById('intro-mode-help');
  const introPlanButton = document.getElementById('intro-plan-mode');
  const introLiveDrawButton = document.getElementById('intro-live-draw-mode');
  const introHelpButton = document.getElementById('intro-mode-help-button');
  const introTutorialButton = document.getElementById('intro-tutorial');
  const introSolvtestButton = document.getElementById('intro-solvtest'); // HACKATHON JUDGE ONLY
  const tutorial = createTutorial();
  const startModeActions = document.getElementById('start-actions');
  const startModeButton = document.getElementById('start-mode');
  const startKeysHelpButton = document.getElementById('start-keys-help-button');
  const startKeysHelpOverlay = document.getElementById('start-keys-help-overlay');
  const startKeysHelpClose = document.getElementById('start-keys-help-close');
  const startKeysInkRow = document.getElementById('start-keys-ink-row');
  const startKeysFreeCameraRow = document.getElementById('start-keys-free-camera-row');
  const startKeysFixedCameraRow = document.getElementById('start-keys-fixed-camera-row');
  const cameraModeFreeButton = document.getElementById('camera-mode-free');
  const cameraModeFixedButton = document.getElementById('camera-mode-fixed');
  const cameraDescription = document.getElementById('camera-description');
  const difficultyButtons = [...document.querySelectorAll('[data-difficulty]')];
  const difficultyDescription = document.getElementById('difficulty-description');
  const DRAW_DEFAULT_COLORS = ['#fde047', '#073eb1', '#69b6a4', '#e42133'];
  const drawing = {
    active: false,
    mode: 'draw',
    colorIndex: 0,
    brushSize: 1,
    colors: Array.from({ length: 4 }, (_, index) => day?.palette?.[index] || DRAW_DEFAULT_COLORS[index]),
    cells: new Map(),
    history: [],
    historyIndex: -1,
    strokeBefore: null,
    preview: null,
    pointerId: null,
    lastCell: null,
    cameraSnapshot: null,
    savedCount: 0,
  };
  // A baked day may declare its own level layout (e.g. the 6-layer Tutorial
  // World); otherwise fall back to the global CFG defaults tuned for day 1086.
  const dayCheckpointLayers = day?.checkpointLayers ?? day?.canvas?.checkpointLayers ?? CFG.LEVEL_CHECKPOINT_LAYERS;
  const dayFinalLayer = day?.finalLayer ?? day?.canvas?.finalLayer ?? CFG.FINAL_WIP_INDEX;
  const levelState = {
    currentLevel: 1,
    checkpointLayers: dayCheckpointLayers
      .filter((layerIndex) => layerIndex < world.layers.length),
    finalLayer: Math.min(dayFinalLayer, Math.max(0, world.layers.length - 1)),
    checkpointLayer: 0,
  };
  // Solvability_Test Mode builds its own player with self-contained hooks, so
  // don't create the gameplay-wired one here (its hooks reference HUD state
  // declared after the solvtest early-return).
  const player = day && !solvtest
    ? createPlayer(world, {
      onFell: ({ respawnLayer = 0, livesLost = 0, lives = 0, maxLives = CFG.MAX_LIVES } = {}) => {
        updateLevelHud();
        if (lives <= 0) { gameOver(); return; }
        flash(`LIFE LOST · ${lives}/${maxLives} · respawned on layer ${respawnLayer}`);
      },
      onPlatformChanged: () => {
        updatePlayableVisibility();
        updateLevelHud();
      },
      onLanded: (layerIndex) => handleCheckpointLanding(layerIndex),
    })
    : null;
  const fall = day ? createFallScheduler(world, {
    onFallComplete: ({ layer }) => {
      const settledLayer = world.layers[layer];
      if (settledLayer?.playerDrawn) settledLayer.hideAtBottom = true;
      updatePlayableVisibility();
      player?.onLayerReachedBottom(layer);
    },
    onComplete: () => flash('Canvas painted — all WIPs reached the bottom'),
  }) : null;

  // --- gameplay visual effects: checkpoint flags + celebrations ---
  const effects = (player && (drawPhysicsTest || liveDraw))
    ? createEffects({ scene, world, grid: day?.grid || CFG.GRID_N })
    : null;
  const refreshCheckpointFlags = () => {
    effects?.placeCheckpointFlags(
      levelState.checkpointLayers,
      (layerIndex) => player?.platformCenterCell?.(layerIndex),
    );
  };
  refreshCheckpointFlags();

  // --- frame the camera on the ISLAND STACK only (centered + fit, true iso) ---
  const islandBox = new THREE.Box3();
  world.layers.forEach((o) => islandBox.expandByObject(o.mesh));
  const rig = createCameraRig(renderer, islandBox.getCenter(new THREE.Vector3()));
  frameStack(rig, renderer, islandBox);

  // Visual Solvability_Test Mode is self-contained: it drives its own overlay,
  // solver and render loop, so hand off here and skip the gameplay machine.
  if (solvtest) {
    if (!day) { setDayLabel('SOLVABILITY TEST needs a baked day (islands.json).'); return; }
    setDayLabel(`Day ${day.canvas.day} · ${day.canvas.theme} · SOLVABILITY TEST · ${world.layers.length} layers`);
    const solvtestApi = initSolvtestMode({ scene, world, rig, renderer, day });
    window.CC = { THREE, scene, world, rig, renderer, day, player: solvtestApi.player };
    return;
  }

  if (redrawRange) {
    redrawRange.max = String(Math.max(0, world.layers.length - 1));
    redrawRange.value = String(redraw.cutoff);
  }

  setState(STATE.ORBIT);
  updateRedrawView();
  if (introTourActive) startIntroTour();

  // Dev hook.
  window.CC = { THREE, scene, world, rig, renderer, day, player, fall, effects };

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
  // Fixed Camera's intro heading is independent from the character's
  // Arrow-key facing. The initial heading is north, matching W / world -Z.
  let cameraFacing = { x: 0, z: -1 };
  const heldKeys = new Set();
  const relativeFacingAnchors = new Map();

  // Convert an Arrow-key intent from character-relative coordinates into the
  // cardinal world direction consumed by the grid physics. The anchor stays
  // fixed for the duration of a held key so holding Right keeps walking in a
  // straight relative direction instead of rotating 90 degrees every cell.
  function characterWorldDirection(code, inputDirection) {
    if (!player) return inputDirection;
    if (!relativeFacingAnchors.has(code)) relativeFacingAnchors.set(code, player.facing());
    const facing = relativeFacingAnchors.get(code);
    const forward = {
      x: Math.round(facing.x),
      z: Math.round(facing.z),
    };
    const right = { x: -forward.z, z: forward.x };
    const [inputX, inputZ] = inputDirection;
    const forwardAmount = -inputZ;
    return [
      right.x * inputX + forward.x * forwardAmount,
      right.z * inputX + forward.z * forwardAmount,
    ];
  }

  window.addEventListener('keydown', (e) => {
    heldKeys.add(e.code);
    if (startKeysHelpOverlay && !startKeysHelpOverlay.hidden) {
      e.preventDefault();
      if (e.code === 'Escape') setKeysHelpOpen(false);
      return;
    }
    if (state === STATE.ORBIT && introTourActive) {
      e.preventDefault();
      if (e.code === 'Enter') selectIntroMode('drawtest');
      return;
    }
    // In the character sandbox, SPACE is also a quick test entry: it ends
    // planning and launches the first jump immediately, so physics can be
    // tested without waiting for the 30-second inspection timer.
    if (state === STATE.ORBIT && planningActive && characterPhysics && e.code === 'Space') {
      e.preventDefault();
      closeCharacterCamera = gameplayCameraMode === 'fixed';
      lockPlay();
      player?.jump();
      return;
    }
    // Before gameplay, WASD can choose the initial heading of the Fixed
    // Camera. Once gameplay starts, Fixed Camera follows the character face.
    const fixedCameraFacingActive = CAMERA_KEYS[e.code] && (
      state === STATE.ORBIT && planningReady && !planningActive && gameplayCameraMode === 'fixed'
    );
    if (fixedCameraFacingActive) {
      e.preventDefault();
      cameraFacing = { x: CAMERA_KEYS[e.code][0], z: CAMERA_KEYS[e.code][1] };
      // Intro has no animation branch that follows the character, so update
      // the fixed camera immediately instead of waiting for gameplay.
      if (state === STATE.ORBIT) setFixedCharacterCamera();
      return;
    }
    const verticalKey = e.code || e.key;
    const cameraVerticalKeys = state === STATE.ORBIT
      ? ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'KeyR', 'KeyF', 'r', 'f']
      : worldInspection
        ? ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'KeyW', 'KeyS', 'w', 's']
        : characterPhysics
          ? ['PageUp', 'PageDown', 'KeyR', 'KeyF', 'r', 'f']
          : ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'];
    if ((state === STATE.ORBIT || (state === STATE.PLAY
      && (worldInspection || characterInspection || drawPhysicsTest || liveDraw)))
      && cameraVerticalKeys.includes(verticalKey)
      && !drawing.cameraSnapshot) {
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
    if (finalWipReached && (CHARACTER_KEYS[e.code] || e.code === 'Space')) {
      e.preventDefault();
      return;
    }
    if (liveDraw && e.code === 'KeyI' && !inkActive) {
      e.preventDefault();
      enterLiveInk();
      return;
    }
    if (liveDraw && inkActive) {
      e.preventDefault();
      if (e.code === 'Escape' || e.code === 'KeyI') cancelLiveInk();
      return;
    }
    const characterKeys = characterPhysics ? CHARACTER_KEYS : KEYS;
    if (characterKeys[e.code]) {
      e.preventDefault();
      const direction = characterWorldDirection(e.code, characterKeys[e.code]);
      // Support either key order: SPACE+direction and direction+SPACE both
      // become the same directional parabolic jump. A later direction key
      // replaces an already-started vertical jump immediately.
      if (heldKeys.has('Space') && !e.repeat) player.jump(...direction);
      else player.move(...direction);
    }
    else if (e.code === 'Space') {
      e.preventDefault();
      // Combine SPACE with the currently held walk direction for a
      // directional parabolic jump.
      const directionKeys = characterPhysics ? CHARACTER_KEYS : KEYS;
      const directionEntry = Object.entries(directionKeys)
        .find(([code]) => heldKeys.has(code));
      const direction = directionEntry
        ? characterWorldDirection(directionEntry[0], directionEntry[1])
        : [0, 0];
      player.jump(...direction);
    }
    else if (e.code === 'KeyO' || e.code === 'Escape') { e.preventDefault(); toOrbit(); }
  });
  window.addEventListener('keyup', (e) => {
    heldKeys.delete(e.code);
    if (CHARACTER_KEYS[e.code]) relativeFacingAnchors.delete(e.code);
  });

  redrawRange?.addEventListener('input', () => {
    redraw.cutoff = Number(redrawRange.value) || 0;
    updateRedrawView();
  });
  redrawHL?.addEventListener('change', () => {
    redraw.highlight = !!redrawHL.checked;
    updateRedrawView();
  });
  setupDrawingTools();
  setupIntroModeChoice();
  if (!introTourActive && autoStartPlanning) startPlanning({ deferStart: true });

  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight);
    if (state === STATE.PLAY) applyFrustum(rig.cam, renderer, rig.viewSize);
    else if (introTourActive) setFlatOverview();
    else if (state === STATE.ORBIT && planningActive) applyFrustum(rig.cam, renderer, rig.viewSize);
    else frameStack(rig, renderer, islandBox); // keep the world centered + fit
  });

  // --- loop ---
  const tmp = new THREE.Vector3();
  const clock = new THREE.Clock();
  // Recenter a free-orbit gameplay camera without changing its current
  // orbit angle or zoom. The camera and OrbitControls target move together.
  const freeFollowPlayerTarget = new THREE.Vector3();
  const freeFollowPreviousTarget = new THREE.Vector3();
  const freeFollowDelta = new THREE.Vector3();
  renderer.setAnimationLoop(() => {
    const dt = clock.getDelta();
    if (runStarted && !completedCanvasShown && state !== STATE.WIN && state !== STATE.LOST) {
      runElapsed += dt;
    }
    effects?.update(dt);
    if (state === STATE.ORBIT && introTourActive) {
      updateIntroTour(dt);
    } else if (state === STATE.ORBIT && planningActive) {
      planningLeft = Math.max(0, planningLeft - dt);
      setTimer(planningLeft);
      if (planningLeft <= 0) {
        closeCharacterCamera = gameplayCameraMode === 'fixed';
        lockPlay();
      }
      if (closeCharacterCamera && !drawing.cameraSnapshot) updateCloseCharacterCamera();
      else rig.controls.update();
    } else if (state === STATE.ORBIT && planningReady && !planningActive
      && gameplayCameraMode === 'fixed' && closeCharacterCamera) {
      // Mode Intro uses the same continuous fixed-camera behavior as
      // gameplay: held WASD changes the facing while the camera follows the
      // stationary spawn character every frame.
      const cameraDirection = Object.entries(CAMERA_KEYS).find(([code]) => heldKeys.has(code))?.[1];
      if (cameraDirection) cameraFacing = { x: cameraDirection[0], z: cameraDirection[1] };
      if (!drawing.cameraSnapshot) updateCloseCharacterCamera();
    } else if (state === STATE.PLAY && player) {
      if (inkActive) {
        inkLeft = Math.max(0, inkLeft - dt);
        setTimer(inkLeft);
        rig.controls.update();
        if (inkLeft <= 0) cancelLiveInk('INK TIME EXPIRED');
      } else {
        fall?.update(dt);
        if (worldInspection) {
        // Physics inspection keeps the exploded-level orbit camera interactive.
        rig.controls.update();
        } else if (characterPhysics) {
        // Arrows are character-relative. Resolve the held key against the
        // facing that was active when that key was pressed, so holding a key
        // walks in one world direction while the character faces that way.
        const characterKeys = CHARACTER_KEYS;
        const directionEntry = Object.entries(characterKeys)
          .find(([code]) => heldKeys.has(code));
        const direction = directionEntry
          ? characterWorldDirection(directionEntry[0], directionEntry[1])
          : null;
        player.setMovementIntent(...(direction || [0, 0]));
        if (direction && !player.state.jumping && !player.state.walking) player.move(...direction);
        player.update(dt);
        if (gameplayCameraMode === 'fixed' || closeCharacterCamera) {
          // Fixed Camera follows the character's actual facing during
          // gameplay. WASD is not a second camera-heading control here.
          cameraFacing = player.facing();
          const p = player.worldPos();
          tmp.set(p.x, p.y, p.z);
          rig.target.lerp(tmp, CFG.FOLLOW_LERP);
          setThirdPersonIso(rig.cam, tmp, player.facing());
        } else {
          // Free orbit remains player-following during gameplay. Moving the
          // camera and its orbit target by the same amount preserves the
          // chosen orbit angle, zoom, and any small pan offset.
          updateFreeGameplayCamera();
        }
        updateFinalProgress();
        } else {
        // Keep walking while a direction is held instead of depending on
        // operating-system key-repeat timing.
        const directionEntry = Object.entries(KEYS).find(([code]) => heldKeys.has(code));
        const direction = directionEntry
          ? characterWorldDirection(directionEntry[0], directionEntry[1])
          : null;
        player.setMovementIntent(...(direction || [0, 0]));
        if (direction && !player.state.jumping && !player.state.walking) player.move(...direction);
        player.update(dt);
        // Both gameplay cameras follow the character. Fixed mode also
        // changes its facing; free mode preserves the user's orbit/zoom.
        if (gameplayCameraMode === 'fixed') {
          const p = player.worldPos();
          tmp.set(p.x, p.y, p.z);
          rig.target.lerp(tmp, CFG.FOLLOW_LERP);
          setThirdPersonIso(rig.cam, tmp, player.facing());
        } else {
          updateFreeGameplayCamera();
        }
        updatePlayableVisibility();
        updateFinalProgress();
        }
      }
    } else if (rig.controls.enabled) {
      rig.controls.update();
    }
    renderer.render(scene, rig.cam);
  });

  function setupIntroModeChoice() {
    introPlanButton?.addEventListener('click', () => selectIntroMode('drawtest'));
    introLiveDrawButton?.addEventListener('click', () => selectIntroMode('livedraw'));
    introSolvtestButton?.addEventListener('click', () => selectIntroMode('solvtest')); // HACKATHON JUDGE ONLY
    // Open the visual tutorial for whichever mode this intro is framed around.
    introTutorialButton?.addEventListener('click', () => tutorial.open(liveDraw ? 'livedraw' : 'drawtest'));
    document.getElementById('controls-tutorial')?.addEventListener('click', () => {
      setKeysHelpOpen(false);
      tutorial.open(liveDraw ? 'livedraw' : 'drawtest');
    });
    startModeButton?.addEventListener('click', startSelectedMode);
    startKeysHelpButton?.addEventListener('click', () => setKeysHelpOpen(true));
    cameraModeFreeButton?.addEventListener('click', () => selectGameplayCamera('free'));
    cameraModeFixedButton?.addEventListener('click', () => selectGameplayCamera('fixed'));
    difficultyButtons.forEach((b) => b.addEventListener('click', () => selectDifficulty(b.dataset.difficulty)));
    startKeysHelpClose?.addEventListener('click', () => setKeysHelpOpen(false));
    startKeysHelpOverlay?.addEventListener('click', (e) => {
      if (e.target === startKeysHelpOverlay) setKeysHelpOpen(false);
    });
    introHelpButton?.addEventListener('click', () => {
      // The Intro question button uses the same Controls panel as gameplay.
      // Keep the old mode-help node hidden so Intro has one consistent help UI.
      if (introModeHelp) introModeHelp.hidden = true;
      introHelpButton.setAttribute('aria-expanded', 'true');
      setKeysHelpOpen(true);
    });
    syncCameraSetup();
    syncCameraKeyRows();
    syncDifficultySetup();
    syncIntroModeChoice();
  }

  // Difficulty: mirror the camera-setup pattern. Persist the choice, re-apply it
  // into CFG, and refresh the values already captured at boot (player lives/max
  // and the live-draw charge count) so the change takes effect without a reload.
  function selectDifficulty(tier) {
    if (!DIFFICULTIES[tier]) return;
    difficulty = tier;
    try {
      window.localStorage.setItem(DIFFICULTY_STORAGE_KEY, tier);
    } catch {
      // Difficulty still applies this session where storage is blocked.
    }
    if (!solvtest) {
      applyDifficultyToCFG(tier);
      if (player) {
        player.state.maxLives = CFG.MAX_LIVES;
        // A setup change resets the run's life pool (difficulty is picked before
        // playing); never leave lives above the new cap.
        player.state.lives = Math.min(player.state.lives ?? CFG.MAX_LIVES, CFG.MAX_LIVES);
        if (state !== STATE.PLAY) player.state.lives = CFG.MAX_LIVES;
      }
      if (liveDraw && !inkActive) inkCharges = CFG.LIVE_DRAW_CHARGES;
      syncDrawingControls();
      updateLevelHud();
    }
    syncDifficultySetup();
  }

  function syncDifficultySetup() {
    difficultyButtons.forEach((button) => {
      const selected = button.dataset.difficulty === difficulty;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    if (difficultyDescription) {
      const p = DIFFICULTIES[difficulty] || DIFFICULTIES[DEFAULT_DIFFICULTY];
      const liveTotal = p.LIVE_DRAW_CHARGES * p.LIVE_DRAW_CELL_LIMIT;
      difficultyDescription.innerHTML = `${p.blurb}<br>`
        + `Lives ${p.MAX_LIVES} · fall ${(p.FALL_DURATION / 1000).toFixed(0)}s/layer`
        + `<br>Plan: ${p.PLAN_DRAW_CELL_LIMIT}px budget · ${p.PLAN_TIME}s to plan`
        + `<br>Live Draw: ${p.LIVE_DRAW_CHARGES} ink charges (${p.LIVE_DRAW_CELL_LIMIT}px each, ${liveTotal}px total) · ${p.LIVE_DRAW_TIME}s/pause`;
    }
  }

  function selectGameplayCamera(mode) {
    gameplayCameraMode = mode === 'free' ? 'free' : 'fixed';
    try {
      window.localStorage.setItem(CAMERA_MODE_STORAGE_KEY, gameplayCameraMode);
    } catch {
      // Camera setup still works in private contexts where storage is blocked.
    }
    syncCameraSetup();
    syncCameraKeyRows();
    if (drawing.cameraSnapshot) {
      // Camera setup is allowed to take over even during a temporary XY draw
      // view. Keep the draft cells, but return to the normal camera first.
      drawing.active = false;
      restoreDrawingView();
      syncDrawingControls();
    }
    if (state === STATE.PLAY) {
      applyGameplayCameraSetup();
    } else if (state === STATE.ORBIT && !introTourActive) {
      // Camera setup changes are immediate in both Intro and Plan Stage.
      applyPlanModeIntroCamera();
    }
  }

  function syncCameraSetup() {
    const buttons = [cameraModeFreeButton, cameraModeFixedButton];
    const free = gameplayCameraMode === 'free';
    buttons.forEach((button) => {
      if (!button) return;
      const selected = button.dataset.cameraMode === gameplayCameraMode;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    if (cameraDescription) {
      cameraDescription.textContent = free
        ? 'Drag to orbit around the level and use the wheel to zoom. The full world stays visible for inspection.'
        : 'Intro: use W/A/S/D to choose the initial heading. Gameplay: the close camera follows the character\'s facing.';
    }
  }

  function syncCameraKeyRows() {
    const free = gameplayCameraMode === 'free';
    if (startKeysFreeCameraRow) startKeysFreeCameraRow.hidden = !free;
    const showIntroHeading = !free
      && state === STATE.ORBIT
      && planningReady
      && !planningActive;
    if (startKeysFixedCameraRow) startKeysFixedCameraRow.hidden = !showIntroHeading;
  }

  function setKeysHelpOpen(open) {
    if (!startKeysHelpOverlay || !startKeysHelpButton) return;
    startKeysHelpOverlay.hidden = !open;
    startKeysHelpButton.setAttribute('aria-expanded', String(open));
    if (!open && introHelpButton) introHelpButton.setAttribute('aria-expanded', 'false');
  }

  function startSelectedMode() {
    if (state !== STATE.ORBIT || !planningReady || planningActive) return;
    if (!runStarted) {
      runStarted = true;
      runElapsed = 0;
    }
    if (liveDraw) {
      // Live Draw has no pre-collapse countdown: START begins the fall and
      // immediately gives the player the close character camera.
      closeCharacterCamera = gameplayCameraMode === 'fixed';
      lockPlay();
      return;
    }
    // Plan Mode starts its countdown only after the player presses START.
    drawing.active = false;
    syncDrawingControls();
    // Keep Plan Mode as a freely inspectable planning camera. The selected
    // gameplay camera is applied only when the countdown finishes.
    closeCharacterCamera = false;
    planningActive = true;
    setTimer(planningLeft);
    // Re-sync AFTER activation: the earlier syncDrawingControls() ran while
    // planningActive was still false, so the draw toolbox needs this pass to
    // appear now that the timed Plan Stage is live.
    syncDrawingControls();
    syncStartButton();
    syncIntroModeChoice();
    // Plan Stage always uses the free tactical camera, and START must leave
    // it close to the real spawn character even on the Tutorial World.
    player?.show();
    setFreeCharacterCamera({ resetView: true });
  }

  function selectIntroMode(nextMode) {
    if (!introTourActive) return;
    const next = new URL(window.location.href);
    next.searchParams.set('mode', nextMode);
    next.searchParams.delete('intro');
    // SolvTest is its own self-contained overlay (no planning stage). Gameplay
    // modes jump straight into the timed Plan Stage.
    if (nextMode === 'solvtest') next.searchParams.delete('start');
    else next.searchParams.set('start', 'planning');
    window.location.assign(next.toString());
  }

  function syncIntroModeChoice() {
    const visible = introTourActive && state === STATE.ORBIT;
    const startVisible = state === STATE.ORBIT && planningReady && !planningActive;
    const planStageActive = state === STATE.ORBIT && planningReady && planningActive;
    const controlsVisible = startVisible || planStageActive || state === STATE.PLAY;
    const hideActivePlanHint = state === STATE.ORBIT && planningReady && planningActive && !liveDraw;
    const hidePlanModeHint = state === STATE.PLAY && drawPhysicsTest;
    const hideLiveDrawHint = state === STATE.PLAY && liveDraw;
    const hint = document.getElementById('hint');
    if (introModeChoice) introModeChoice.hidden = !visible;
    if (introSolvtestButton) introSolvtestButton.hidden = !visible; // HACKATHON JUDGE ONLY
    if (startModeActions) startModeActions.hidden = !controlsVisible;
    if (startModeButton) startModeButton.hidden = !startVisible;
    if (hint) hint.hidden = visible || startVisible || hideActivePlanHint || hidePlanModeHint || hideLiveDrawHint;
    if (!visible && introModeHelp && introHelpButton) {
      introModeHelp.hidden = true;
      introHelpButton.setAttribute('aria-expanded', 'false');
    }
  }

  function syncStartButton() {
    if (!startModeButton) return;
    const visible = state === STATE.ORBIT && planningReady && !planningActive;
    const planStageActive = state === STATE.ORBIT && planningReady && planningActive;
    if (startModeActions) startModeActions.hidden = !(visible || planStageActive || state === STATE.PLAY);
    startModeButton.hidden = !visible;
    if (startKeysInkRow) startKeysInkRow.hidden = !liveDraw;
    if (!visible) setKeysHelpOpen(false);
  }

  function shiftLevelBoundaries(insertIndex) {
    levelState.checkpointLayers = levelState.checkpointLayers
      .map((layerIndex) => layerIndex >= insertIndex ? layerIndex + 1 : layerIndex);
    if (levelState.finalLayer >= insertIndex) levelState.finalLayer += 1;
    if (levelState.checkpointLayer >= insertIndex) levelState.checkpointLayer += 1;
  }

  function resetCheckpointResources() {
    player?.restoreLives();
    clearDrawingDraft();
    drawing.active = false;
    drawing.mode = 'draw';
    inkLeft = 0;
    inkTargetLayer = null;
    if (liveDraw) inkCharges = CFG.LIVE_DRAW_CHARGES;
    syncDrawingControls();
  }

  function handleCheckpointLanding(layerIndex) {
    const checkpointPosition = levelState.checkpointLayers.indexOf(layerIndex);
    if (checkpointPosition < 0) return;

    const checkpointLevel = checkpointPosition + 2;
    if (checkpointLevel <= levelState.currentLevel) return;

    const layer = world.layers[layerIndex];
    if (!layer || layer.landed || layer.mesh.position.y <= CFG.GROUND_Y + 0.001) return;

    // Anchor the checkpoint at the CENTER of this platform's largest island
    // (a stable, reachable respawn) rather than the exact cell you landed on.
    const cell = player?.platformCenterCell?.(layerIndex) || player?.getCell?.();
    if (!cell) return;
    levelState.currentLevel = checkpointLevel;
    levelState.checkpointLayer = layerIndex;
    player?.setCheckpoint(layerIndex, cell.gx, cell.gy);
    effects?.celebrate(player?.worldPos?.(), { big: false });
    resetCheckpointResources();

    if (drawPhysicsTest) {
      // Plan Mode gets a fresh planning stage at the checkpoint. Pause the
      // collapse while the player draws, then lockPlay() resumes it when the
      // new countdown expires.
      fall?.pause();
      startPlanning();
    } else {
      updatePlayableVisibility();
      setTimer(0);
    }
    updateLevelHud();
    flash(`LEVEL ${checkpointLevel} CHECKPOINT`);
  }

  function startPlanning({ deferStart = false } = {}) {
    const wasIntroTour = introTourActive;
    stopIntroTour();
    if (wasIntroTour) setFlatOverview();
    planningReady = true;
    planningActive = !deferStart;
    if (planningActive && !runStarted) {
      runStarted = true;
      runElapsed = 0;
    }
    planningLeft = CFG.PLAN_TIME;
    closeCharacterCamera = false;
    planPlayerVisible = !worldInspection;
    if (worldInspection) player.hide();
    else player.show();
    world.ground.visible = true;
    if (planningActive) {
      // An active Plan Stage always uses the free inspection camera.
      closeCharacterCamera = false;
      setFreeCharacterCamera();
    } else {
      // The initial Free Orbit intro stays framed on the full world. A later
      // setup change intentionally recenters on the character.
      applyPlanModeIntroCamera({ focusCharacter: false });
    }
    setState(STATE.ORBIT);
    setTimer(planningActive ? planningLeft : 0);
    syncDrawingControls();
    syncStartButton();
    syncIntroModeChoice();
  }

  function lockPlay() {
    if (!runStarted) {
      runStarted = true;
      runElapsed = 0;
    }
    planningActive = false;
    planningReady = false;
    planPlayerVisible = false;
    rig.controls.enabled = false;
    setTimer(0);
    if (worldInspection || characterInspection || drawPhysicsTest || liveDraw) {
      // Inspection modes keep the full exploded world visible. The character
      // sandbox updates the player but deliberately does not start collapse.
      // Keep the character rendered during inspection as well; this prevents
      // the collapse transition from making the player appear to disappear.
      if (characterInspection || drawPhysicsTest || liveDraw) player.show();
      else player.hide();
      if (characterInspection || closeCharacterCamera) rig.controls.enabled = false;
      else enableInspectionCamera();
      world.ground.visible = true;
      world.layers.forEach((o) => {
        [o.mesh, o.tileMesh, o.side, o.bottom].forEach((part) => { if (part) part.visible = !o.hideAtBottom; });
      });
      if (characterInspection || closeCharacterCamera) {
        // Character physics and selected play modes use the close camera.
        // Press O to return to the orbit/planning view when needed.
        resetThirdPersonCamera(rig.cam);
        const p = player.worldPos();
        rig.target.set(p.x, p.y, p.z);
        rig.cam.zoom = 1;
        rig.viewSize = CFG.PLAY_VIEW;
        applyFrustum(rig.cam, renderer, rig.viewSize);
        setThirdPersonIso(rig.cam, rig.target, player.facing());
      } else if (drawPhysicsTest || liveDraw) {
        // DRAW TEST and LIVE DRAW begin gameplay in a close character view.
        // Free setup remains orbitable; fixed setup uses the branch above.
        cameraFacing = player.facing();
        setFreeCharacterCamera();
      } else {
        // Re-enter inspection from a deterministic full-level view, even if
        // the previous session left the camera in close gameplay mode.
        frameStack(rig, renderer, islandBox);
        enableInspectionCamera();
      }
      if (worldInspection || drawPhysicsTest || liveDraw) fall?.start();
      setTimer(0);
      setState(STATE.PLAY);
      // Apply the selected gameplay camera after the PLAY state is committed.
      // This is important for the small Tutorial World as well as Day 1086:
      // its START transition must end on the character, not the intro frame.
      if (drawPhysicsTest || liveDraw) applyGameplayCameraSetup();
      return;
    }
    player.show();
    world.ground.visible = false;
    if (gameplayCameraMode === 'fixed') {
      setFixedCharacterCamera({ resetView: true, followFacing: true });
    } else {
      frameStack(rig, renderer, islandBox);
      enableInspectionCamera();
    }
    updatePlayableVisibility();
    fall?.start();
    setState(STATE.PLAY);
  }

  function toOrbit() {
    planningReady = true;
    planningActive = true;
    planningLeft = CFG.PLAN_TIME;
    closeCharacterCamera = false;
    planPlayerVisible = false;
    player.hide();
    world.ground.visible = true;
    world.layers.forEach((o) => {
      [o.mesh, o.tileMesh, o.side, o.bottom].forEach((part) => { if (part) part.visible = !o.hideAtBottom; });
    });
    resetThirdPersonCamera(rig.cam);
    frameStack(rig, renderer, islandBox); // re-center only when explicitly reopening the plan view
    enableInspectionCamera();
    setTimer(planningLeft);
    setState(STATE.ORBIT);
  }

  function setFlatOverview() {
    const target = islandBox.getCenter(new THREE.Vector3());
    target.y = islandBox.max.y;
    rig.target.copy(target);
    rig.controls.target.copy(target);
    rig.cam.zoom = 1;
    rig.viewSize = CFG.PLANE_W * 0.62;
    applyFrustum(rig.cam, renderer, rig.viewSize);
    setFlat(rig.cam, target);
    rig.controls.update();
  }

  function startIntroTour() {
    introTourActive = true;
    introTourStep = 0;
    introTourElapsed = 0;
    planningActive = false;
    rig.controls.enabled = false;
    setFlatOverview();
    setState(STATE.ORBIT);
  }

  function stopIntroTour() {
    introTourActive = false;
    introTourElapsed = 0;
  }

  function introCameraFrame(target, yaw, pitch, viewSize, up = [0, 1, 0]) {
    const distance = 200;
    rig.target.copy(target);
    rig.controls.target.copy(target);
    rig.cam.position.set(
      target.x + distance * Math.cos(pitch) * Math.sin(yaw),
      target.y + distance * Math.sin(pitch),
      target.z + distance * Math.cos(pitch) * Math.cos(yaw),
    );
    rig.cam.up.set(up[0], up[1], up[2]).normalize();
    rig.viewSize = viewSize;
    applyFrustum(rig.cam, renderer, rig.viewSize);
    rig.cam.lookAt(target);
    rig.cam.updateProjectionMatrix();
  }

  function introStartTarget() {
    const p = player?.worldPos?.() || islandBox.getCenter(new THREE.Vector3());
    return new THREE.Vector3(p.x, p.y, p.z);
  }

  function beginIntroCharacterDemo(pathIndex) {
    introDemoPath = pathIndex;
    introDemoActionIndex = 0;
    introDemoWait = 0.65;
    introDemoJumpStarted = false;
    introDemoActions = [];
    const layer = world.layers[player?.state?.layer ?? 0];
    const grid = player?.grid || CFG.GRID_N;
    const originX = player?.state?.cx ?? Math.floor(grid / 2);
    const originY = player?.state?.cy ?? Math.floor(grid / 2);
    const directions = [
      [0, -1], // north
      [0, 1],  // south
      [-1, 0], // west
      [1, 0],  // east
    ];
    const isSolid = (gx, gy) => gx >= 0 && gy >= 0 && gx < grid && gy < grid
      && layer?.mask?.[gy * grid + gx] === '1';
    for (const [dx, dz] of directions) {
      if (!isSolid(originX + dx, originY + dz)) continue;
      // Visit one valid neighboring cell, then return to the spawn cell.
      introDemoActions.push([dx, dz], [-dx, -dz]);
    }
    player?.show();
  }

  function updateIntroCharacterDemo(dt) {
    // The demo uses the real walk and jump controller, but does not start the
    // fall scheduler. It therefore cannot spend lives or alter the level.
    player?.update(dt);
    if (!player || player.state.walking || player.state.jumping) return;
    if (introDemoWait > 0) {
      introDemoWait = Math.max(0, introDemoWait - dt);
      return;
    }
    if (introDemoActionIndex < introDemoActions.length) {
      const [dx, dz] = introDemoActions[introDemoActionIndex++];
      player.move(dx, dz);
      introDemoWait = 0.16;
      return;
    }
    if (!introDemoJumpStarted) {
      introDemoJumpStarted = true;
      player.jump(0, 0);
    }
  }

  function updateIntroTour(dt) {
    // Each path has a readable outbound and return journey. The character
    // demonstration happens only at the close end of the outbound journey.
    // Paths 0 and 1 use different orbit angles; both return to the centered
    // XY view before the next path begins.
    const stepDurations = [1.4, 2.2, 5.4, 2.8, 6.2, 2.2, 5.4, 2.8];
    const stepDuration = stepDurations[introTourStep % 8] || 1.4;
    introTourElapsed += dt;
    const progress = Math.min(1, introTourElapsed / stepDuration);
    const eased = progress * progress * (3 - 2 * progress);

    const localStep = introTourStep % 8;
    const pathIndex = Math.floor(introTourStep / 8);
    const variant = pathIndex === 1;
    const path = variant
      ? { farYaw: 1.25, farPitch: 0.58, closeYaw: -0.9, closePitch: 0.5 }
      : { farYaw: -0.25, farPitch: 0.46, closeYaw: 0.95, closePitch: 0.62 };
    const farViewSize = Math.max(
      CFG.PLANE_W * 1.5,
      (islandBox.max.y - islandBox.min.y) * 0.75,
    );
    const closeViewSize = CFG.PLAY_VIEW * 1.15;
    const center = islandBox.getCenter(new THREE.Vector3());
    const topTarget = new THREE.Vector3(center.x, islandBox.max.y, center.z);
    const verticalEnd = new THREE.Vector3(center.x, introStartTarget().y, center.z);
    const startTarget = introStartTarget();

    if (localStep === 0) {
      setFlatOverview();
    } else if (localStep === 1) {
      // Pull back from the full redraw, revealing the vertical level.
      const pitch = THREE.MathUtils.lerp(Math.PI / 2, path.farPitch, eased);
      const yaw = THREE.MathUtils.lerp(0, path.farYaw, eased);
      const viewSize = THREE.MathUtils.lerp(CFG.PLANE_W * 0.62, farViewSize, eased);
      // At progress 0 this is exactly the flat XY camera, preventing a jump
      // when the first outbound travel begins.
      introCameraFrame(topTarget, yaw, pitch, viewSize, [0, eased, -(1 - eased)]);
    } else if (localStep === 2) {
      // Keep the X/Z route centered while the camera travels downward through
      // the WIP stack toward the layer containing the spawn island.
      const target = new THREE.Vector3(
        verticalEnd.x,
        THREE.MathUtils.lerp(topTarget.y, verticalEnd.y, eased),
        verticalEnd.z,
      );
      introCameraFrame(target, path.farYaw, path.farPitch, farViewSize);
    } else if (localStep === 3) {
      // Finish by moving onto the exact spawn island and zooming in.
      const target = verticalEnd.clone().lerp(startTarget, eased);
      const yaw = THREE.MathUtils.lerp(path.farYaw, path.closeYaw, eased);
      const pitch = THREE.MathUtils.lerp(path.farPitch, path.closePitch, eased);
      const viewSize = THREE.MathUtils.lerp(farViewSize, closeViewSize, eased);
      introCameraFrame(target, yaw, pitch, viewSize);
    } else if (localStep === 4) {
      // The camera is now over the real spawn island. No neighboring cells
      // are highlighted; the character alone demonstrates valid movement.
      if (introDemoPath !== pathIndex) beginIntroCharacterDemo(pathIndex);
      introCameraFrame(startTarget, path.closeYaw, path.closePitch, closeViewSize);
      updateIntroCharacterDemo(dt);
    } else if (localStep === 5) {
      // Reverse the close approach while the character remains visible.
      const target = startTarget.clone().lerp(verticalEnd, eased);
      const yaw = THREE.MathUtils.lerp(path.closeYaw, path.farYaw, eased);
      const pitch = THREE.MathUtils.lerp(path.closePitch, path.farPitch, eased);
      const viewSize = THREE.MathUtils.lerp(closeViewSize, farViewSize, eased);
      introCameraFrame(target, yaw, pitch, viewSize);
    } else if (localStep === 6) {
      // Continue the reverse journey upward through the stack.
      const target = new THREE.Vector3(
        verticalEnd.x,
        THREE.MathUtils.lerp(verticalEnd.y, topTarget.y, eased),
        verticalEnd.z,
      );
      introCameraFrame(target, path.farYaw, path.farPitch, farViewSize);
    } else {
      // Tilt back to the original centered XY redraw view.
      const pitch = THREE.MathUtils.lerp(path.farPitch, Math.PI / 2, eased);
      const yaw = THREE.MathUtils.lerp(path.farYaw, 0, eased);
      const viewSize = THREE.MathUtils.lerp(farViewSize, CFG.PLANE_W * 0.62, eased);
      // At progress 1 this is exactly the flat XY camera, preventing a jump
      // when the loop restarts its centered view.
      introCameraFrame(topTarget, yaw, pitch, viewSize, [0, 1 - eased, -eased]);
      if (progress > 0.72) player?.hide();
    }

    if (progress >= 1) {
      introTourElapsed = 0;
      introTourStep = (introTourStep + 1) % 16;
      if (introTourStep % 8 === 0 || introTourStep % 8 === 1) {
        setFlatOverview();
        player?.hide();
      }
    }
  }

  function enableInspectionCamera() {
    rig.controls.enabled = true;
    rig.controls.enableRotate = true;
    rig.controls.enableZoom = true;
    rig.controls.enablePan = true;
    rig.controls.screenSpacePanning = true;
    rig.controls.update();
  }

  function setFixedCharacterCamera({ resetView = false, followFacing = state === STATE.PLAY } = {}) {
    if (!player) return;
    rig.controls.enabled = false;
    if (resetView) {
      resetThirdPersonCamera(rig.cam);
      rig.cam.zoom = 1;
      rig.viewSize = CFG.PLAY_VIEW;
      applyFrustum(rig.cam, renderer, rig.viewSize);
    }
    const p = player.worldPos();
    rig.target.set(p.x, p.y, p.z);
    rig.controls.target.copy(rig.target);
    const facing = followFacing ? player.facing() : cameraFacing;
    if (followFacing) cameraFacing = facing;
    setThirdPersonIso(rig.cam, rig.target, facing);
  }

  function applyPlanModeIntroCamera({ focusCharacter = true } = {}) {
    if (gameplayCameraMode === 'fixed') {
      closeCharacterCamera = true;
      setFixedCharacterCamera({ resetView: true });
    } else {
      closeCharacterCamera = false;
      if (focusCharacter) setFreeCharacterCamera();
      else {
        frameStack(rig, renderer, islandBox);
        enableInspectionCamera();
      }
    }
  }

  function applyGameplayCameraSetup() {
    // `show()` also snaps the character to its current valid cell/layer. Do
    // this before reading worldPos so small worlds such as Tutorial World do
    // not focus the camera on a stale pre-start transform.
    player?.show();
    cameraFacing = player?.facing() || cameraFacing;
    if (gameplayCameraMode === 'fixed') {
      closeCharacterCamera = true;
      setFixedCharacterCamera({ resetView: true, followFacing: true });
    } else {
      closeCharacterCamera = false;
      setFreeCharacterCamera();
    }
  }

  function setFreeCharacterCamera({ resetView = true } = {}) {
    if (!player) return;
    rig.controls.enabled = true;
    if (resetView) {
      resetThirdPersonCamera(rig.cam);
      rig.cam.zoom = 1;
      rig.viewSize = CFG.PLAY_VIEW;
      applyFrustum(rig.cam, renderer, rig.viewSize);
    }
    const p = player.worldPos();
    rig.target.set(p.x, p.y, p.z);
    rig.controls.target.copy(rig.target);
    setThirdPersonIso(rig.cam, rig.target, cameraFacing);
    enableInspectionCamera();
  }

  function updateCloseCharacterCamera({ resetView = false } = {}) {
    if (!player) return;
    rig.controls.enabled = false;
    if (resetView) {
      resetThirdPersonCamera(rig.cam);
      rig.cam.zoom = 1;
      rig.viewSize = CFG.PLAY_VIEW;
      applyFrustum(rig.cam, renderer, rig.viewSize);
    }
    const p = player.worldPos();
    tmp.set(p.x, p.y, p.z);
    rig.target.lerp(tmp, CFG.FOLLOW_LERP);
    setThirdPersonIso(rig.cam, tmp, cameraFacing);
  }

  function updateFreeGameplayCamera() {
    if (!player) return;
    const p = player.worldPos();
    freeFollowPlayerTarget.set(p.x, p.y, p.z);
    freeFollowPreviousTarget.copy(rig.controls.target);
    rig.controls.target.lerp(freeFollowPlayerTarget, CFG.FOLLOW_LERP);

    // OrbitControls stores the camera offset from its target. Translate both
    // together so a jump/walk never leaves the player behind on screen.
    freeFollowDelta.copy(rig.controls.target).sub(freeFollowPreviousTarget);
    rig.cam.position.add(freeFollowDelta);
    rig.target.copy(rig.controls.target);
    rig.controls.update();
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
    // Redraw remains available while the level is running in either gameplay
    // mode, so the player can inspect/filter the falling WIPs without leaving
    // the game. Drawing itself is still gated separately by drawingIsAvailable().
    const active = !!day && (state === STATE.ORBIT || state === STATE.PLAY || inkActive);
    if (redrawControls) redrawControls.hidden = !active;
    if (redrawValue) redrawValue.textContent = active ? `Layer ${redraw.cutoff}` : '';
    if (redrawHL) redrawHL.checked = redraw.highlight;
    world.layers.forEach((layer) => {
      // Redraw is cumulative: layer N shows the canvas state after WIP N,
      // so every earlier layer remains visible beneath it.
      const visible = !layer.hideAtBottom && (!active || layer.index <= redraw.cutoff);
      const dimmed = active && redraw.highlight && visible && layer.index !== redraw.cutoff;
      [layer.mesh, layer.tileMesh, layer.side, layer.bottom].forEach((part) => {
        if (!part) return;
        part.visible = visible;
        setRedrawMaterial(part, dimmed);
      });
    });
    // A plan cutoff may hide layer 0, so do not leave the character floating
    // in the inspection view. Gameplay restores it when the plan is locked.
    if (active && (planningReady || inkActive) && player) {
      if (planningReady) {
        if (!planPlayerVisible || redraw.cutoff < player.state.layer) player.hide();
        else player.show();
      } else if (redraw.cutoff < player.state.layer) {
        player.hide();
      } else {
        player.show();
      }
    }
    if (drawing.preview) {
      const previewVisible = active && (planningReady || inkActive) && drawing.cells.size > 0;
      [drawing.preview.mesh, drawing.preview.tileMesh, drawing.preview.side, drawing.preview.bottom]
        .forEach((part) => { if (part) part.visible = previewVisible; });
    }
    syncDrawingControls();
  }

  function drawingLimit() {
    return inkActive ? CFG.LIVE_DRAW_CELL_LIMIT : CFG.PLAN_DRAW_CELL_LIMIT;
  }

  function drawingIsAvailable() {
    // The mode intro may already be prepared, but drawing starts only after
    // START opens the active timed Plan Stage.
    const planning = state === STATE.ORBIT && planningReady && planningActive;
    const emergency = liveDraw && state === STATE.PLAY && inkActive;
    return !!day && (planning || emergency) && !worldInspection && !characterInspection;
  }

  function syncDrawingControls() {
    const available = drawingIsAvailable();
    if (drawToolbox) drawToolbox.hidden = !available;
    if (drawModeButton) {
      drawModeButton.classList.toggle('active', drawing.active && drawing.mode === 'draw');
      drawModeButton.setAttribute('aria-pressed', String(drawing.active && drawing.mode === 'draw'));
    }
    if (eraseModeButton) {
      eraseModeButton.classList.toggle('active', drawing.active && drawing.mode === 'erase');
      eraseModeButton.setAttribute('aria-pressed', String(drawing.active && drawing.mode === 'erase'));
    }
    drawColorButtons.forEach((button, index) => {
      const color = drawing.colors[index] || '#555';
      button.style.background = color;
      button.classList.toggle('active', drawing.colorIndex === index);
    });
    if (drawBrushValue) drawBrushValue.textContent = `${drawing.brushSize}px`;
    if (drawBrushMinus) drawBrushMinus.disabled = drawing.brushSize <= 1;
    if (drawBrushPlus) drawBrushPlus.disabled = drawing.brushSize >= CFG.PLAN_DRAW_BRUSH_MAX;
    if (drawUndoButton) drawUndoButton.disabled = drawing.historyIndex < 0;
    if (drawRedoButton) drawRedoButton.disabled = drawing.historyIndex >= drawing.history.length - 1;
    if (drawRemaining) drawRemaining.textContent = String(Math.max(0, drawingLimit() - drawing.cells.size));
    if (state === STATE.ORBIT && planningReady) {
      const hint = document.getElementById('hint');
      if (hint) hint.textContent = drawing.active
        ? 'PLAN · XY PAINT · SAVE platform'
        : 'PLAN · redraw layer + HL · DRAW to paint cells · SAVE platform';
    }
    if (inkActive) {
      const hint = document.getElementById('hint');
      if (hint) hint.textContent = 'INK · XY PAINT · SAVE platform · ESC cancel';
    }
    if (available && drawing.active) {
      if (!drawing.cameraSnapshot) enterDrawingView();
    } else if (drawing.cameraSnapshot) {
      restoreDrawingView();
    }
    if (rig?.controls && !drawing.cameraSnapshot) rig.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  }

  function enterDrawingView() {
    const controls = rig.controls;
    drawing.cameraSnapshot = {
      position: rig.cam.position.clone(),
      up: rig.cam.up.clone(),
      zoom: rig.cam.zoom,
      viewSize: rig.viewSize,
      target: controls.target.clone(),
      rigTarget: rig.target.clone(),
      enabled: controls.enabled,
      enableRotate: controls.enableRotate,
      enableZoom: controls.enableZoom,
      enablePan: controls.enablePan,
      leftButton: controls.mouseButtons.LEFT,
      middleButton: controls.mouseButtons.MIDDLE,
      rightButton: controls.mouseButtons.RIGHT,
    };
    const target = new THREE.Vector3(0, paintPlaneY(), 0);
    rig.target.copy(target);
    controls.target.copy(target);
    rig.cam.position.set(target.x, target.y + 200, target.z);
    rig.cam.up.set(0, 0, -1);
    rig.cam.zoom = 1;
    rig.viewSize = CFG.PLANE_W * 0.62;
    applyFrustum(rig.cam, renderer, rig.viewSize);
    rig.cam.lookAt(target);
    rig.cam.updateProjectionMatrix();
    controls.enabled = true;
    controls.enableRotate = false;
    controls.enableZoom = true;
    controls.enablePan = false;
    controls.mouseButtons.LEFT = null;
    controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
    controls.mouseButtons.RIGHT = null;
    controls.update();
  }

  function restoreDrawingView() {
    const snapshot = drawing.cameraSnapshot;
    if (!snapshot) return;
    rig.cam.position.copy(snapshot.position);
    rig.cam.up.copy(snapshot.up);
    rig.cam.zoom = snapshot.zoom;
    rig.viewSize = snapshot.viewSize;
    rig.target.copy(snapshot.rigTarget);
    rig.controls.target.copy(snapshot.target);
    applyFrustum(rig.cam, renderer, rig.viewSize);
    rig.controls.enabled = snapshot.enabled;
    rig.controls.enableRotate = snapshot.enableRotate;
    rig.controls.enableZoom = snapshot.enableZoom;
    rig.controls.enablePan = snapshot.enablePan;
    rig.controls.mouseButtons.LEFT = snapshot.leftButton;
    rig.controls.mouseButtons.MIDDLE = snapshot.middleButton;
    rig.controls.mouseButtons.RIGHT = snapshot.rightButton;
    rig.controls.update();
    rig.cam.lookAt(rig.controls.target);
    rig.cam.updateProjectionMatrix();
    drawing.cameraSnapshot = null;
  }

  function setupDrawingTools() {
    drawing.colors = Array.from({ length: 4 }, (_, index) => drawing.colors[index] || DRAW_DEFAULT_COLORS[index]);
    drawModeButton?.addEventListener('click', () => {
      drawing.active = !(drawing.active && drawing.mode === 'draw');
      drawing.mode = 'draw';
      syncDrawingControls();
    });
    eraseModeButton?.addEventListener('click', () => {
      drawing.active = !(drawing.active && drawing.mode === 'erase');
      drawing.mode = 'erase';
      syncDrawingControls();
    });
    drawColorButtons.forEach((button, index) => button.addEventListener('click', () => {
      drawing.colorIndex = index;
      drawing.mode = 'draw';
      drawing.active = true;
      syncDrawingControls();
    }));
    drawBrushMinus?.addEventListener('click', () => {
      drawing.brushSize = Math.max(1, drawing.brushSize - 1);
      syncDrawingControls();
    });
    drawBrushPlus?.addEventListener('click', () => {
      drawing.brushSize = Math.min(CFG.PLAN_DRAW_BRUSH_MAX, drawing.brushSize + 1);
      syncDrawingControls();
    });
    drawUndoButton?.addEventListener('click', undoDrawing);
    drawRedoButton?.addEventListener('click', redoDrawing);
    drawDumpButton?.addEventListener('click', () => {
      const before = new Map(drawing.cells);
      drawing.cells.clear();
      recordDrawingHistory(before);
      updateDrawingPreview();
      syncDrawingControls();
    });
    drawSaveButton?.addEventListener('click', saveDrawingAsLayer);

    canvas.addEventListener('pointerdown', (event) => {
      if (!drawingIsAvailable() || !drawing.active || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      drawing.pointerId = event.pointerId;
      drawing.lastCell = cellFromPointer(event);
      drawing.strokeBefore = new Map(drawing.cells);
      if (drawing.lastCell) paintLine(drawing.lastCell, drawing.lastCell);
      canvas.setPointerCapture?.(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
      if (drawing.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const next = cellFromPointer(event);
      if (!next || !drawing.lastCell) return;
      paintLine(drawing.lastCell, next);
      drawing.lastCell = next;
    });
    const finishPaint = (event) => {
      if (drawing.pointerId !== event.pointerId) return;
      drawing.pointerId = null;
      drawing.lastCell = null;
      if (drawing.strokeBefore) {
        recordDrawingHistory(drawing.strokeBefore);
        drawing.strokeBefore = null;
      }
      canvas.releasePointerCapture?.(event.pointerId);
    };
    canvas.addEventListener('pointerup', finishPaint);
    canvas.addEventListener('pointercancel', finishPaint);
    syncDrawingControls();
  }

  function paintPlaneY() {
    if (inkActive) {
      const below = world.layers[inkTargetLayer - 1];
      return below?.mesh?.position.y + CFG.LAYER_GAP
        || CFG.GROUND_Y + (inkTargetLayer + 1) * CFG.LAYER_GAP;
    }
    const layer = world.layers[Math.min(redraw.cutoff, world.layers.length - 1)];
    return layer?.mesh?.position.y ?? CFG.GROUND_Y + (redraw.cutoff + 1) * CFG.LAYER_GAP;
  }

  function cellFromPointer(event) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    layerPointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    layerPointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    layerRaycaster.setFromCamera(layerPointer, rig.cam);
    const hit = new THREE.Vector3();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -paintPlaneY());
    if (!layerRaycaster.ray.intersectPlane(plane, hit)) return null;
    const grid = day?.grid || CFG.GRID_N;
    const cellW = CFG.PLANE_W / grid;
    const gx = Math.max(0, Math.min(grid - 1, Math.floor(hit.x / cellW + grid / 2)));
    const gy = Math.max(0, Math.min(grid - 1, Math.floor(hit.z / cellW + grid / 2)));
    return { gx, gy };
  }

  function paintLine(from, to) {
    const dx = Math.abs(to.gx - from.gx);
    const dy = Math.abs(to.gy - from.gy);
    const sx = from.gx < to.gx ? 1 : -1;
    const sy = from.gy < to.gy ? 1 : -1;
    let err = dx - dy;
    let x = from.gx;
    let y = from.gy;
    let changed = false;
    while (true) {
      changed = paintBrush(x, y) || changed;
      if (x === to.gx && y === to.gy) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x += sx; }
      if (e2 < dx) { err += dx; y += sy; }
    }
    if (changed) updateDrawingPreview();
  }

  function paintCell(gx, gy) {
    const grid = day?.grid || CFG.GRID_N;
    const cellIndex = gy * grid + gx;
    if (drawing.mode === 'erase') return drawing.cells.delete(cellIndex);
    const color = drawing.colors[drawing.colorIndex] || '#fde047';
    if (drawing.cells.get(cellIndex) === color) return false;
    if (!drawing.cells.has(cellIndex) && drawing.cells.size >= drawingLimit()) {
      flash(`DRAW LIMIT ${drawingLimit()} CELLS`);
      return false;
    }
    drawing.cells.set(cellIndex, color);
    return true;
  }

  function paintBrush(gx, gy) {
    const size = drawing.brushSize;
    const offset = Math.floor(size / 2);
    let changed = false;
    for (let y = gy - offset; y < gy - offset + size; y += 1) {
      for (let x = gx - offset; x < gx - offset + size; x += 1) {
        if (x < 0 || y < 0 || x >= (day?.grid || CFG.GRID_N) || y >= (day?.grid || CFG.GRID_N)) continue;
        changed = paintCell(x, y) || changed;
      }
    }
    return changed;
  }

  function sameDrawingCells(a, b) {
    if (a.size !== b.size) return false;
    for (const [cellIndex, color] of a) {
      if (b.get(cellIndex) !== color) return false;
    }
    return true;
  }

  function recordDrawingHistory(before) {
    const after = new Map(drawing.cells);
    if (sameDrawingCells(before, after)) return;
    drawing.history.splice(drawing.historyIndex + 1);
    drawing.history.push({ before: new Map(before), after });
    drawing.historyIndex = drawing.history.length - 1;
    syncDrawingControls();
  }

  function undoDrawing() {
    if (drawing.historyIndex < 0) return;
    drawing.cells = new Map(drawing.history[drawing.historyIndex].before);
    drawing.historyIndex -= 1;
    updateDrawingPreview();
  }

  function redoDrawing() {
    if (drawing.historyIndex >= drawing.history.length - 1) return;
    drawing.historyIndex += 1;
    drawing.cells = new Map(drawing.history[drawing.historyIndex].after);
    updateDrawingPreview();
  }

  function clearDrawingDraft() {
    if (drawing.preview) {
      disposeLayerVisuals(drawing.preview);
      drawing.preview = null;
    }
    drawing.cells.clear();
    drawing.history = [];
    drawing.historyIndex = -1;
    drawing.strokeBefore = null;
    drawing.pointerId = null;
    drawing.lastCell = null;
  }

  function disposeLayerVisuals(layer) {
    const parts = new Set([layer?.mesh, layer?.tileMesh, layer?.side, layer?.bottom]);
    for (const part of parts) {
      if (!part) continue;
      world.scene.remove(part);
      part.geometry?.dispose?.();
      const materials = Array.isArray(part.material) ? part.material : [part.material];
      materials.forEach((material) => material?.dispose?.());
    }
  }

  function updateDrawingPreview() {
    if (drawing.preview) {
      disposeLayerVisuals(drawing.preview);
      drawing.preview = null;
    }
    if (!drawing.cells.size) {
      syncDrawingControls();
      return;
    }
    drawing.preview = buildDrawnLayer(world, {
      index: inkActive ? inkTargetLayer : redraw.cutoff,
      y: paintPlaneY(),
      grid: day?.grid || CFG.GRID_N,
      cells: new Map(drawing.cells),
    });
    drawing.preview.previewOnly = true;
    drawing.preview.mesh.visible = drawingIsAvailable();
    syncDrawingControls();
  }

  function setLayerVisualY(layer, y) {
    layer.y = y;
    if (layer.mesh) layer.mesh.position.y = y;
    if (layer.side) layer.side.position.y = y;
    if (layer.bottom) layer.bottom.position.y = y - (layer.depth || 0);
  }

  function reindexLayerStack() {
    // The array is the authoritative z-order. Recompute every layer's index
    // and Y from that order after insertion so earlier drawings never inherit
    // the most recently selected redraw position.
    world.layers.forEach((layer, index) => {
      layer.index = index;
      setLayerVisualY(layer, CFG.GROUND_Y + (index + 1) * CFG.LAYER_GAP);
    });
  }

  function reindexLayerMetadata() {
    world.layers.forEach((layer, index) => { layer.index = index; });
  }

  function enterLiveInk() {
    if (!liveDraw || state !== STATE.PLAY || inkActive) return;
    if (inkCharges <= 0) { flash('NO INK CHARGES LEFT'); return; }
    if (fall?.isComplete()) { flash('THE CANVAS IS ALREADY COMPLETE'); return; }

    const standingLayer = Math.max(0, Math.min(
      player?.state.layer ?? 0,
      Math.max(0, world.layers.length - 1),
    ));
    redraw.cutoff = standingLayer;
    if (redrawRange) redrawRange.value = String(standingLayer);
    inkTargetLayer = Math.max(0, Math.min(standingLayer + 1, world.layers.length));
    clearDrawingDraft();
    inkActive = true;
    inkLeft = CFG.LIVE_DRAW_TIME;
    drawing.active = true;
    drawing.mode = 'draw';
    fall?.pause();
    updateRedrawView();
    syncDrawingControls();
    setTimer(inkLeft);
  }

  function cancelLiveInk(message = 'INK CANCELLED') {
    if (!inkActive) return;
    inkActive = false;
    inkLeft = 0;
    inkTargetLayer = null;
    drawing.active = false;
    clearDrawingDraft();
    fall?.resume();
    syncDrawingControls();
    setTimer(0);
    flash(message);
  }

  function saveDrawingAsLayer() {
    if (!drawingIsAvailable()) return;
    if (!drawing.cells.size) { flash('DRAW SOMETHING BEFORE SAVE'); return; }
    const liveSave = liveDraw && inkActive;
    if (!liveSave && (world.layers.some((layer) => layer.landed) || fall?.isFalling())) {
      flash('SAVE PAINT BEFORE COLLAPSE STARTS');
      return;
    }
    const insertIndex = liveSave
      ? Math.max(0, Math.min(inkTargetLayer, world.layers.length))
      : Math.max(0, Math.min(redraw.cutoff, world.layers.length));
    if (drawing.preview) {
      disposeLayerVisuals(drawing.preview);
      drawing.preview = null;
    }
    const layer = buildDrawnLayer(world, {
      index: insertIndex,
      y: liveSave ? paintPlaneY() : CFG.GROUND_Y + (insertIndex + 1) * CFG.LAYER_GAP,
      grid: day?.grid || CFG.GRID_N,
      cells: new Map(drawing.cells),
    });
    layer.playerLayerId = `drawn-${++drawing.savedCount}`;
    layer.insertedAtRedraw = insertIndex;
    if (liveSave) fall?.insertLayer(insertIndex, layer);
    else world.layers.splice(insertIndex, 0, layer);
    world.islands = world.layers;
    // Keep checkpoint boundaries tied to the original WIP sequence. A drawn
    // platform inserted before a boundary shifts that boundary upward by one.
    shiftLevelBoundaries(insertIndex);
    if (liveSave) reindexLayerMetadata();
    else reindexLayerStack();
    player?.onLayerInserted(insertIndex);
    refreshCheckpointFlags(); // boundaries shifted — re-anchor the flags
    updateLevelHud();
    if (liveSave) inkCharges = Math.max(0, inkCharges - 1);
    runPixelsSpent += drawing.cells.size;
    clearDrawingDraft();
    drawing.active = false;
    redraw.cutoff = insertIndex;
    if (redrawRange) {
      redrawRange.max = String(Math.max(0, world.layers.length - 1));
      redrawRange.value = String(insertIndex);
    }
    setDayLabel(drawPhysicsTest
      ? `Day ${day.canvas.day} · ${day.canvas.theme} · DRAW TEST · ${world.layers.length} LAYERS`
      : liveDraw
        ? `Day ${day.canvas.day} · ${day.canvas.theme} · LIVE DRAW · ${world.layers.length} LAYERS`
          : `Day ${day.canvas.day} · ${day.canvas.theme} · ${world.layers.length} layers`);
    flash(`SAVED AS LAYER ${insertIndex}`);
    if (liveSave) {
      inkActive = false;
      inkLeft = 0;
      inkTargetLayer = null;
      fall?.resume();
      updatePlayableVisibility();
      setTimer(0);
    }
    updateRedrawView();
  }

  function updatePlayableVisibility() {
    if (!player || state !== STATE.PLAY) return;
    const redrawActive = !!day && (state === STATE.PLAY || inkActive);
    const visibleThroughRedraw = (layer) => (
      !layer.hideAtBottom && (!redrawActive || layer.index <= redraw.cutoff)
    );
    if (worldInspection || characterInspection || drawPhysicsTest || liveDraw) {
      world.layers.forEach((o) => {
        [o.mesh, o.tileMesh, o.side, o.bottom].forEach((part) => {
          if (part) part.visible = visibleThroughRedraw(o);
        });
      });
      return;
    }
    const current = player.state.layer;
    world.layers.forEach((o) => {
      const visible = visibleThroughRedraw(o) && o.index <= current + 1;
      [o.mesh, o.tileMesh, o.side, o.bottom].forEach((part) => { if (part) part.visible = visible; });
    });
  }

  function updateLevelHud() {
    if (!levelStatus) return;
    const visible = !!player && (
      state === STATE.PLAY
      || (state === STATE.ORBIT && planningReady)
    );
    levelStatus.hidden = !visible;
    if (!visible || !world.layers.length) return;

    const currentLayer = Math.max(
      0,
      Math.min(player.state.layer, Math.max(0, world.layers.length - 1)),
    );
    const lives = Math.max(0, player.state.lives ?? CFG.MAX_LIVES);
    const maxLives = player.state.maxLives ?? CFG.MAX_LIVES;
    const nextCheckpoint = levelState.checkpointLayers
      .find((layerIndex) => layerIndex > currentLayer);
    const targetLayer = nextCheckpoint ?? levelState.finalLayer;

    let progress;
    if (currentLayer >= levelState.finalLayer) {
      progress = 'FINAL WIP REACHED';
    } else {
      const remaining = Math.max(0, targetLayer - currentLayer);
      const unit = remaining === 1 ? 'LAYER' : 'LAYERS';
      progress = nextCheckpoint == null
        ? `FINAL WIP IN ${remaining} ${unit}`
        : `NEXT LEVEL IN ${remaining} ${unit}`;
    }
    levelStatus.textContent = `LEVEL ${levelState.currentLevel} · LIVES ${lives}/${maxLives} · ${progress}`;
  }

  function updateFinalProgress() {
    if (!player || completedCanvasShown) return;
    if (!finalWipReached && player.atGoal(levelState.finalLayer)) {
      finalWipReached = true;
      player.lockMovement?.();
      player.setMovementIntent?.(0, 0);
      // Celebrate as soon as the character reaches the final WIP. The
      // character remains locked while the accelerated collapse completes.
      if (!finalCelebrationStarted) {
        finalCelebrationStarted = true;
        effects?.celebrate(player?.worldPos?.(), { big: true });
      }
      // The player has reached the objective: let the remaining WIPs paint
      // the canvas quickly while the character stays safely on the final WIP.
      fall?.accelerate?.(CFG.WIN_FALL_DURATION);
      updateLevelHud();
    }
    if (finalWipReached && fall?.isComplete()) finishPlay();
  }

  function finishPlay() {
    if (completedCanvasShown) return;
    runElapsedAtWin = runElapsed;
    player?.lockMovement?.();
    fall?.stop?.();
    setState(STATE.WIN);
    revealCompletedCanvas();
    window.setTimeout(showCanvasUnlockOverlay, COMPLETED_CANVAS_HOLD_MS);
  }

  function revealCompletedCanvas() {
    if (completedCanvasShown) return;
    completedCanvasShown = true;
    world.layers.forEach((layer) => {
      [layer.mesh, layer.tileMesh, layer.side, layer.bottom].forEach((part) => {
        if (part) part.visible = false;
      });
    });
    world.ground.visible = true;
    if (finalCanvas) finalCanvas.visible = true;
    player?.show();

    const target = finalCanvas
      ? new THREE.Box3().setFromObject(finalCanvas).getCenter(new THREE.Vector3())
      : new THREE.Vector3(0, CFG.GROUND_Y, 0);
    target.y = CFG.GROUND_Y;
    rig.controls.enabled = false;
    rig.target.copy(target);
    rig.controls.target.copy(target);
    rig.cam.zoom = 1;
    rig.viewSize = CFG.PLANE_W * 0.62;
    applyFrustum(rig.cam, renderer, rig.viewSize);
    setFlat(rig.cam, target);
    setDayLabel(`Day ${day?.canvas?.day ?? requestedDay} · ${day?.canvas?.theme ?? 'Canvas'} · CANVAS COMPLETE`);
  }

  function formatRunTime(seconds) {
    const totalSeconds = Math.max(0, Math.round(seconds));
    const minutes = Math.floor(totalSeconds / 60);
    const remainder = String(totalSeconds % 60).padStart(2, '0');
    return `${minutes}:${remainder}`;
  }

  function showCanvasUnlockOverlay() {
    if (document.getElementById('canvas-unlock')) return;
    const isTutorialWorld = Number(day?.canvas?.day) === 0;
    const unlockedWorld = isTutorialWorld
      ? {
        day: '404',
        title: 'BasePaint Day #404',
        image: './gallery/day-404.png',
        alt: 'BasePaint Day 404 canvas',
        layers: 'layers pending',
        status: 'COMING SOON',
        palette: ['#0954e8', '#ffffff'],
      }
      : {
        day: '1085',
        title: 'Milk Poster',
        image: './gallery/day-1085.png',
        alt: 'Day 1085: Milk Poster',
        layers: 'layers pending',
        status: 'COMING SOON',
        palette: ['#09091a', '#442a8c', '#3274a2', '#a8bf4c', '#f4f5e9'],
      };
    const palette = unlockedWorld.palette
      .map((color) => `<span class="palette-swatch" style="background:${color}"></span>`)
      .join('');
    const overlay = document.createElement('div');
    overlay.id = 'canvas-unlock';
    overlay.innerHTML = `
      <section class="canvas-unlock-card" role="dialog" aria-modal="true" aria-labelledby="canvas-unlock-title">
        <div class="canvas-unlock-panel canvas-unlock-left canvas-unlock-copy">
          <div class="canvas-unlock-kicker">CONGRATULATIONS</div>
          <h2 id="canvas-unlock-title">WORLD COMPLETE</h2>
          <p>You completed this world and unlocked another canvas.</p>
          <div class="canvas-unlock-stats" aria-label="World stats">
            <div><span>TIME</span><strong>${formatRunTime(runElapsedAtWin)}</strong></div>
            <div><span>LIVES</span><strong>${Math.max(0, player?.state?.lives ?? 0)}/${player?.state?.maxLives ?? CFG.MAX_LIVES}</strong></div>
            <div><span>PIXELS SPENT</span><strong>${runPixelsSpent}</strong></div>
          </div>
          <a class="canvas-unlock-button" href="./">BACK TO GALLERY</a>
        </div>
        <div class="canvas-unlock-panel canvas-unlock-right">
          <div class="canvas-unlock-kicker">NEW CANVAS UNLOCKED</div>
          <article class="day-card canvas-unlock-world-card">
            <div class="card-art"><img src="${unlockedWorld.image}" alt="${unlockedWorld.alt}" /></div>
            <div class="card-details">
              <h3 class="card-title">Day <strong>${unlockedWorld.day}:</strong> ${unlockedWorld.title}</h3>
              <div class="card-stats"><span>${unlockedWorld.layers}</span><span>${unlockedWorld.status}</span></div>
              <div class="card-lower">
                <div class="card-palette" aria-label="Unlocked canvas palette">${palette}</div>
                <span class="card-action" aria-disabled="true">PLAY</span>
              </div>
            </div>
          </article>
        </div>
      </section>`;
    document.body.appendChild(overlay);
  }

  // Out of lives: freeze the world, show a pop-up, then restart from scratch
  // (a full reload — same day/mode/difficulty, life pool and stack all reset).
  let gameLost = false;
  function gameOver() {
    if (gameLost) return;
    gameLost = true;
    setState(STATE.LOST);
    fall?.pause?.();
    if (rig?.controls) rig.controls.enabled = false;
    showGameOverOverlay();
    window.setTimeout(() => window.location.reload(), 3500);
  }

  function showGameOverOverlay() {
    if (document.getElementById('game-over')) return;
    const overlay = document.createElement('div');
    overlay.id = 'game-over';
    overlay.style.cssText = [
      'position:fixed', 'inset:0', 'z-index:40', 'display:grid', 'place-items:center',
      'background:rgba(9,14,22,0.82)', 'pointer-events:auto',
      "font-family:'Roboto Mono',ui-monospace,monospace", 'color:#e7ecf5',
    ].join(';');
    overlay.innerHTML = `
      <div style="text-align:center;padding:26px 34px;border:1px solid rgba(255,107,107,0.6);border-radius:14px;background:rgba(16,24,36,0.96);box-shadow:0 16px 48px rgba(0,0,0,0.5);">
        <div style="font-size:24px;font-weight:700;letter-spacing:2px;color:#ff6b6b;">OUT OF LIVES</div>
        <div style="margin-top:10px;font-size:12px;color:#9fb0c8;">Restarting the world…</div>
        <button id="game-over-restart" type="button" style="margin-top:18px;padding:9px 22px;border:1px solid rgba(253,224,71,0.55);border-radius:8px;background:rgba(7,62,177,0.62);color:#e7ecf5;font:700 13px 'Roboto Mono',ui-monospace,monospace;letter-spacing:0.5px;cursor:pointer;">RESTART NOW</button>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelector('#game-over-restart')?.addEventListener('click', () => window.location.reload());
  }

  function setState(s) {
    state = s;
    const hint = document.getElementById('hint');
    if (!hint) return;
    hint.textContent =
      s === STATE.ORBIT ? (introTourActive
        ? 'CHOOSE A MODE'
        : planningReady
        ? (drawing.active
          ? 'PLAN · XY PAINT · wheel/middle drag to zoom · SAVE platform'
          : 'PLAN · redraw layer + HL · DRAW to paint cells · orbit/inspect · SAVE platform')
        : (player ? 'Orbit / zoom · Arrow keys or PageUp/PageDown move vertically · ENTER to begin planning' : 'Orbit / zoom'))
      : s === STATE.PLAY ? (worldInspection
        ? 'WORLD PHYSICS · Drag to orbit · watching WIPs fall into the canvas'
        : characterInspection
          ? 'CHARACTER PHYSICS · Arrow keys relative to facing · SPACE jump · O opens orbit view'
          : liveDraw
            ? 'LIVE DRAW · Arrow keys relative to facing · SPACE jump · I emergency ink · Drag to orbit/zoom'
          : drawPhysicsTest
            ? 'DRAW TEST · Arrow keys relative to facing · SPACE jump · Drag to orbit/zoom · O opens plan view'
            : 'GAMEPLAY · Arrows relative to facing · SPACE jump · O reopen the plan view')
      : '';
    updateRedrawView();
    updateLevelHud();
    syncIntroModeChoice();
    syncCameraKeyRows();
  }

  function setTimer(seconds) {
    const el = document.getElementById('timer');
    if (!el) return;
    const active = planningActive || inkActive;
    el.textContent = planningActive
      ? `PLAN ${Math.ceil(seconds)}s`
      : inkActive
        ? `INK ${Math.ceil(seconds)}s · ${inkCharges} CHARGE${inkCharges === 1 ? '' : 'S'}`
        : '';
    el.style.opacity = active ? '1' : '0';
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
