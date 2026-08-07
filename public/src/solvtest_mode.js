// solvtest_mode.js — visual Solvability_Test Mode (?mode=solvtest).
//
// A temporary tuning instrument: renders the baked stack, runs the capped
// optimal-path solver (solvability_test.js) live, and shows WHICH layers are
// reachable, the optimal jump path, forced ink gaps, and first-order
// lives/pixels/ink suggestions. Mask source, jump/momentum caps and the climb
// model are all adjustable so you can dial the numbers in real time.
//
// It is self-contained: boot() hands it the already-built scene/world/rig and
// returns, so none of the gameplay state machine runs in this mode.

import * as THREE from 'three';
import { CFG } from './config.js?checkpoint-1';
import { panVertical } from './camera.js?solvability-25';
import { createPlayer } from './player.js?paint-1';
import { buildDrawnLayer } from './world.js?paint-1';
import { analyzeSolvability, analyzeTransition } from './solvability_test.js';

const GREEN = 0x69f0ae;
const RED = 0xff6b6b;
const BLUE = 0x4aa3ff;   // "optional" — a layer the winning path skips over
const GRAY = 0x55627a;
const YELLOW = 0xfde047;
const CYAN = 0x38e1ff;   // source / launch cell
const MAGENTA = 0xff5cf0; // target / landing cell
const RUNUP = 0x9be7ff;   // run-up momentum cells
const AMBER = 0xffb020;   // best-approach: closest cell actually reached
const BRIDGE = 0xff8c42;  // cells you'd need to draw to bridge a blocked gap

export function initSolvtestMode({ scene, world, rig, renderer, day }) {
  const layers = world.layers;
  const grid = layers[0]?.grid || CFG.GRID_N;
  // Tag each real day layer with its source index so solverWorld can still
  // apply the visual/cumulative mask toggle after a bridge is spliced in.
  layers.forEach((l, i) => { l.dayIndex = i; });
  const dayLayerCount = layers.length; // before any bridges are spliced in

  // Levels: LEVEL_CHECKPOINT_LAYERS splits the day layers into sections (+final).
  const CHECKPOINTS = CFG.LEVEL_CHECKPOINT_LAYERS || [];
  const levelCount = CHECKPOINTS.length + 1;
  const levelOf = (dayIndex) => { let l = 0; for (const c of CHECKPOINTS) if (dayIndex >= c) l += 1; return l; };
  const levelRange = (l) => [l === 0 ? 0 : CHECKPOINTS[l - 1], l < CHECKPOINTS.length ? CHECKPOINTS[l] - 1 : dayLayerCount - 1];
  const cellW = CFG.PLANE_W / grid;
  const half = CFG.PLANE_W / 2;

  const cellToWorld = (gx, gy, y) => new THREE.Vector3(
    (gx - grid / 2 + 0.5) * cellW, y, (gy - grid / 2 + 0.5) * cellW,
  );
  const layerY = (i) => layers[i]?.mesh?.position.y ?? CFG.GROUND_Y + (i + 1) * CFG.LAYER_GAP;

  // Overlay group holds every solver-driven visual so a re-solve can clear it.
  const vizGroup = new THREE.Group();
  scene.add(vizGroup);
  // The status ladder lives in its own group so it can be shown/hidden alone.
  const ladderGroup = new THREE.Group();
  scene.add(ladderGroup);
  let showLadder = true;
  const disposeViz = () => {
    while (vizGroup.children.length) {
      const child = vizGroup.children.pop();
      child.geometry?.dispose?.();
      if (Array.isArray(child.material)) child.material.forEach((m) => m.dispose());
      else child.material?.dispose?.();
    }
  };

  // Hop-highlight group is separate from vizGroup so selecting a route step
  // never wipes the ladder / path / ink markers. It holds three section
  // sub-groups (Best jump / Closest cell / Jump SIM) so each can be shown or
  // hidden independently from the report checkboxes.
  const hopGroup = new THREE.Group();
  scene.add(hopGroup);
  const secGroups = { best: new THREE.Group(), closest: new THREE.Group(), sim: new THREE.Group(), bridge: new THREE.Group() };
  // Jump SIM measuring aids (apex dot + rulers) — toggled independently, but
  // also hidden whenever the whole Jump SIM section is hidden.
  const aidGroups = { apex: new THREE.Group(), vruler: new THREE.Group(), hruler: new THREE.Group(), reach: new THREE.Group() };
  hopGroup.add(...Object.values(secGroups), ...Object.values(aidGroups));
  const disposeMat = (m) => { m.map?.dispose?.(); m.dispose(); };
  const clearGroup = (g) => {
    while (g.children.length) {
      const child = g.children.pop();
      child.geometry?.dispose?.();
      if (Array.isArray(child.material)) child.material.forEach(disposeMat);
      else if (child.material) disposeMat(child.material);
    }
  };
  const disposeHop = () => { Object.values(secGroups).forEach(clearGroup); Object.values(aidGroups).forEach(clearGroup); };

  // Ballistic constants (mirror solvability_test.js) for the apex readout.
  const baseRise = (CFG.JUMP_SPEED ** 2) / (2 * CFG.GRAVITY);
  const heightPerMomentum = CFG.JUMP_HEIGHT_CELLS_PER_MOMENTUM;
  // Character height (feet→head), mirroring player.js, so the apex bracket shows
  // that landing needs the FEET (apex) to clear the platform, not just the head.
  const charHeight = Math.max(cellW, CFG.PLANE_W * 0.035) * 1.32;

  // Run-up (momentum) needed to gain a given rise: rise = baseRise + run·HPM·cellW.
  const runForHeight = (rise) => Math.max(0, Math.ceil((rise - baseRise) / (heightPerMomentum * cellW) - 1e-9));
  // One readable "height" line: rise required vs apex this jump reaches, and the
  // run-up the height alone demands (distance and height are locked to momentum).
  const heightLine = (rise, apex, momentum) => `height Y: rise ${rise.toFixed(2)} vs apex ${apex.toFixed(2)} ${apex >= rise - 1e-6 ? '✓' : '✗ too low'} · needs run ≥ ${runForHeight(rise)} (this jump run ${momentum})`;
  // Horizontal companion to heightLine: distance and height are locked to the
  // same momentum, so distance = 1 base + run. World units let you compare it to
  // the height line (a steep jump is much taller than it is wide).
  // axis = 'X' or 'Z' (the horizontal axis this jump travels along).
  const distLine = (cells, momentum, axis) => `dist   ${axis}: ${cells} cell(s) = ${(cells * cellW).toFixed(2)} world · = run ${momentum} (1:1 with run-up)`;

  // Translate the whole inspection view so `p` becomes the orbit centre —
  // "navigate to this hop" without changing the iso angle.
  function focusOn(p) {
    const delta = p.clone().sub(rig.target);
    rig.cam.position.add(delta);
    rig.target.copy(p);
    rig.controls.target.copy(p);
    rig.controls.update();
  }

  const dirName = (dx, dy) => (dx > 0 ? '+X →' : dx < 0 ? '−X ←' : dy > 0 ? '+Z ↓' : dy < 0 ? '−Z ↑' : '—');

  // Solvtest owns its player so its hooks never touch main.js gameplay state.
  const player = createPlayer(world, {
    // Fall/respawn status is shown in the char readout, not the centre HUD hint
    // (which overlapped the redraw bar).
    onFell: () => updateCharStatus(),
    onPlatformChanged: () => updateCharStatus(),
    onLanded: () => updateCharStatus(),
  });
  const hintEl = document.getElementById('hint');
  if (hintEl) hintEl.textContent = '';

  // Shared cube marker so hops and the best-approach sim highlight identically.
  const markerGeo = new THREE.BoxGeometry(cellW * 0.96, cellW * 0.96, cellW * 0.96);
  const addMarker = (sec, p, color, scale = 1) => {
    const m = new THREE.Mesh(markerGeo, new THREE.MeshBasicMaterial({ color }));
    m.position.copy(p); m.scale.setScalar(scale);
    secGroups[sec].add(m); return m;
  };
  const addLine = (sec, points, color) => secGroups[sec].add(new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color }),
  ));

  // --- controls state ---
  // Symmetric, uncapped momentum is the game's rule: jump reach is limited only
  // by the run-up a platform physically allows (bounded by grid size, never an
  // artificial cap). Pass grid as the "cap" so the solver counts all run-up.
  const UNCAPPED = grid;
  const ctrl = { maskSource: 'visual', adjacentOnly: true, playable: false };

  // --- vertical displacement: same as Plan_Mode intro ---
  // Move the inspection camera and its orbit target together along world Y with
  // the keyboard, so you can travel up and down the WIP stack while orbiting.
  // Arrow Up/Down = ±2, PageUp/PageDown and R/F = ±6 (matches main.js ORBIT).
  // While PLAY is active the arrows drive the character instead, so only the
  // PageUp/PageDown and R/F pans remain.
  const verticalPanKeys = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'KeyR', 'KeyF', 'r', 'f'];
  window.addEventListener('keydown', (e) => {
    const key = e.code || e.key;
    if (!verticalPanKeys.includes(key)) return;
    if (ctrl.playable && (key === 'ArrowUp' || key === 'ArrowDown')) return; // character owns arrows
    e.preventDefault();
    const amount = ['ArrowUp', 'PageUp', 'KeyR', 'r'].includes(key)
      ? (['PageUp', 'KeyR', 'r'].includes(key) ? 6 : 2)
      : ['ArrowDown'].includes(key) ? -2
        : -6;
    panVertical(rig, amount);
  });

  // --- playable verification: drive the real character to test routes ---
  // Character-relative arrows, matching Plan_Mode / LiveDraw_Mode gameplay:
  // ↑ forward, ↓ back, ←/→ strafe — all relative to the character's facing.
  // SPACE (+ held direction) = jump.
  const MOVE = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  const heldKeys = new Set();
  const facingAnchors = new Map();
  // Resolve an arrow into a world direction using the facing captured when the
  // key was pressed, so holding a key walks a straight relative line instead of
  // rotating 90° each cell (identical to main.js characterWorldDirection).
  function relativeDir(code, input) {
    if (!player) return input;
    if (!facingAnchors.has(code)) facingAnchors.set(code, player.facing());
    const f = facingAnchors.get(code);
    const forward = { x: Math.round(f.x), z: Math.round(f.z) };
    const right = { x: -forward.z, z: forward.x };
    const [ix, iz] = input;
    const fwd = -iz;
    return [right.x * ix + forward.x * fwd, right.z * ix + forward.z * fwd];
  }
  window.addEventListener('keydown', (e) => {
    if (!ctrl.playable || !player) return;
    const code = e.code;
    if (MOVE[code]) {
      e.preventDefault();
      heldKeys.add(code);
      const dir = relativeDir(code, MOVE[code]);
      if (heldKeys.has('Space') && !e.repeat) player.jump(...dir);
      else if (!player.state.jumping && !player.state.walking) player.move(...dir);
    } else if (code === 'Space') {
      e.preventDefault();
      heldKeys.add('Space');
      const held = Object.keys(MOVE).find((k) => heldKeys.has(k));
      player.jump(...(held ? relativeDir(held, MOVE[held]) : [0, 0]));
    }
  });
  window.addEventListener('keyup', (e) => { heldKeys.delete(e.code); facingAnchors.delete(e.code); });

  // --- redraw bar: reuse the game's own control to reveal layers 0..cutoff ---
  const redrawControls = document.getElementById('redraw-controls');
  const redrawRange = document.getElementById('redraw-layer');
  const redrawValue = document.getElementById('redraw-value');
  const redrawHL = document.getElementById('redraw-hl');
  const redraw = { cutoff: layers.length - 1, highlight: false };
  if (redrawControls) redrawControls.hidden = false;
  if (redrawRange) {
    redrawRange.min = '0';
    redrawRange.max = String(Math.max(0, layers.length - 1));
    redrawRange.value = String(redraw.cutoff);
  }
  function applyRedraw() {
    redraw.cutoff = redrawRange ? Number(redrawRange.value) || 0 : layers.length - 1;
    redraw.highlight = !!redrawHL?.checked;
    if (redrawValue) redrawValue.textContent = `Layer ${redraw.cutoff}`;
    layers.forEach((layer) => {
      const visible = layer.index <= redraw.cutoff;
      const dimmed = redraw.highlight && visible && layer.index !== redraw.cutoff;
      [layer.mesh, layer.tileMesh, layer.side, layer.bottom].forEach((part) => {
        if (!part) return;
        part.visible = visible;
        if (part.material) { part.material.transparent = true; part.material.opacity = dimmed ? 0.22 : 1; }
      });
    });
    applyLadderVisibility();
  }
  // Ladder follows the redraw cutoff: a cube shows only if its layer is revealed
  // (index ≤ cutoff), and the whole ladder obeys its own show/hide checkbox.
  function applyLadderVisibility() {
    ladderGroup.visible = showLadder;
    ladderGroup.children.forEach((cube, i) => { cube.visible = i <= redraw.cutoff; });
  }
  redrawRange?.addEventListener('input', applyRedraw);
  redrawHL?.addEventListener('change', applyRedraw);

  // Build a solver-world using the chosen mask source but the REAL stack heights.
  // Solver view of the CURRENT stack (world.layers), so a spliced-in bridge is a
  // real layer in reachability. Day layers use the visual/cumulative mask toggle
  // (via dayIndex); a built bridge uses its own drawn mask. Heights come live
  // from the (re-spaced) meshes.
  function solverWorld() {
    return {
      layers: layers.map((l, i) => {
        const isl = Number.isInteger(l.dayIndex) ? day.islands[l.dayIndex] : null;
        const mask = l.playerDrawn || !isl
          ? (l.mask || '')
          : (ctrl.maskSource === 'cumulative' ? (isl.mask || '') : (isl.visual_mask || isl.mask || ''));
        return { index: i, grid, mask, spawn: l.spawn ?? isl?.spawn, mesh: { position: { y: layerY(i) } } };
      }),
    };
  }

  // --- status ladder: one cube per layer beside the tower (reach at a glance) ---
  // Each cube colours the layer by whether you can PROGRESS from it to the next
  // (its own transition), matching the Route Report bar — so layer 0 with a
  // blocked 0→1 reads red, not green. Final layer = goal (green).
  function drawLadder() {
    clearGroup(ladderGroup);
    const cube = new THREE.BoxGeometry(cellW * 1.5, cellW * 1.5, cellW * 1.5);
    const world = solverWorld();
    const caps = capsObj();
    const last = layers.length - 1;
    for (let i = 0; i < layers.length; i++) {
      const solid = world.layers[i].mask.includes('1');
      // After an AUTO-SOLVE run the ladder shows the walked path: green (on the
      // winning route / bridged), blue (optional, skipped), red (stuck).
      const fc = flowActive ? flowColor.get(layers[i]) : null;
      let color;
      if (fc === 'green') color = GREEN;
      else if (fc === 'blue') color = BLUE;
      else if (fc === 'red') color = RED;
      else if (!solid) color = GRAY;                             // empty layer
      else if (i === last) color = GREEN;                        // goal — nothing to climb to
      else color = analyzeTransition(world, CFG, caps, i).success ? GREEN : RED;
      const m = new THREE.Mesh(cube, new THREE.MeshBasicMaterial({ color }));
      m.position.set(-half - 0.8, layerY(i), -half - 0.8);
      ladderGroup.add(m);
    }
    applyLadderVisibility();
  }

  // --- path polyline + hop markers through the optimal route ---
  function drawPath(report) {
    if (!report.path.length) return;
    const pts = [];
    const first = report.path[0];
    pts.push(cellToWorld(first.source.gx, first.source.gy, layerY(first.fromLayer) + 0.05));
    report.path.forEach((e) => {
      pts.push(cellToWorld(e.target.gx, e.target.gy, layerY(e.toLayer) + 0.05));
    });
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: YELLOW }));
    vizGroup.add(line);
    const dot = new THREE.SphereGeometry(cellW * 1.4, 8, 8);
    pts.forEach((p, idx) => {
      const mat = new THREE.MeshBasicMaterial({ color: idx === 0 ? 0xffffff : YELLOW });
      const s = new THREE.Mesh(dot, mat);
      s.position.copy(p);
      vizGroup.add(s);
    });
  }


  // Themed slim scrollbar for both panels (matches the cyan Route Report chrome)
  // instead of the chunky default. Firefox uses scrollbar-color; Chromium uses
  // the ::-webkit rules below.
  const scrollStyle = document.createElement('style');
  scrollStyle.textContent = `
    #solvtest-panel, #solvtest-route { scrollbar-width: thin; scrollbar-color: rgba(56,225,255,0.4) transparent; }
    #solvtest-panel::-webkit-scrollbar, #solvtest-route::-webkit-scrollbar { width: 8px; }
    #solvtest-panel::-webkit-scrollbar-track, #solvtest-route::-webkit-scrollbar-track { background: transparent; }
    #solvtest-panel::-webkit-scrollbar-thumb, #solvtest-route::-webkit-scrollbar-thumb { background: rgba(56,225,255,0.35); border-radius: 8px; border: 2px solid transparent; background-clip: padding-box; }
    #solvtest-panel::-webkit-scrollbar-thumb:hover, #solvtest-route::-webkit-scrollbar-thumb:hover { background: rgba(56,225,255,0.6); background-clip: padding-box; }`;
  document.head.appendChild(scrollStyle);

  // --- panel ---
  const panel = document.createElement('div');
  panel.id = 'solvtest-panel';
  panel.style.cssText = [
    'position:fixed', 'top:16px', 'right:16px', 'width:340px', 'max-height:86vh', 'overflow-y:auto', 'z-index:30',
    'display:flex', 'flex-direction:column', 'padding:12px 14px',
    'border:1px solid rgba(56,225,255,0.45)', 'border-radius:10px', 'background:rgba(16,24,36,0.94)',
    'color:#e7ecf5', 'font:11px/1.5 "Roboto Mono",ui-monospace,monospace',
    'pointer-events:auto', 'box-shadow:0 10px 30px rgba(0,0,0,0.4)',
  ].join(';');
  document.body.appendChild(panel);

  const rowStyle = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin:7px 0;';
  panel.innerHTML = `
    <div id="st-header" style="display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;user-select:none;">
      <span style="font-weight:700;letter-spacing:1px;color:${cssHex(CYAN)};">SOLVABILITY · TEST</span>
      <span style="display:flex;align-items:center;gap:8px;"><span id="st-verdict" style="font-weight:700;font-size:10px;"></span><span id="st-chev" style="color:#9fb0c8;">▾</span></span>
    </div>
    <div id="st-body" style="margin-top:8px;">
    <div style="${rowStyle}"><label style="display:flex;gap:6px;align-items:center;cursor:pointer;"><input id="st-adj" type="checkbox">Adjacent-only climb</label></div>
    <hr style="border:0;border-top:1px solid rgba(148,163,184,0.25);margin:10px 0;">
    <button id="st-play" type="button" style="width:100%;padding:7px;margin-bottom:6px;border:1px solid ${cssHex(GREEN)};border-radius:6px;background:rgba(105,240,174,0.14);color:${cssHex(GREEN)};font:700 12px 'Roboto Mono',ui-monospace,monospace;cursor:pointer;">▶ PLAY — drive character</button>
    <div id="st-char" style="min-height:15px;color:${cssHex(GREEN)};margin-bottom:8px;"></div>
    <div id="st-metrics" style="white-space:pre-line;"></div>
    <label style="margin-top:8px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:10px;color:#9fb0c8;cursor:pointer;">
      <span style="display:flex;gap:5px;align-items:center;"><input type="checkbox" id="st-ladder" checked style="accent-color:${cssHex(GREEN)};">ladder</span>
      <span><b style="color:${cssHex(GREEN)}">■</b> reachable</span>
      <span><b style="color:${cssHex(BLUE)}">■</b> optional</span>
      <span><b style="color:${cssHex(RED)}">■</b> unreachable</span>
      <span><b style="color:${cssHex(GRAY)}">■</b> empty</span>
    </label>
    <button id="st-help-btn" type="button" aria-label="Legend & controls" aria-expanded="false" title="Legend & controls" style="margin-top:8px;width:26px;height:26px;padding:5px;border:1px solid rgba(56,225,255,0.35);border-radius:6px;background:rgba(16,24,36,0.9);cursor:pointer;">
      <img src="./assets/icon-question.svg" alt="" style="display:block;width:100%;height:100%;object-fit:contain;" />
    </button>
    <div id="st-help" hidden>
      <div style="margin-top:6px;font-size:10px;color:#9fb0c8;">Yellow line = optimal jump path. Ladder (left of tower) = per-layer reach.</div>
      <div style="margin-top:4px;font-size:10px;color:#9fb0c8;">Inspect: <b>↑/↓</b> or <b>PgUp/PgDn</b>/<b>R/F</b> pan · drag to orbit.</div>
      <div style="margin-top:2px;font-size:10px;color:#9fb0c8;">Play: <b>↑</b> forward · <b>↓</b> back · <b>←/→</b> strafe (relative to facing) · <b>SPACE</b>+dir = jump · <b>PgUp/PgDn</b> pan.</div>
    </div>
    </div>`;

  const el = (id) => panel.querySelector(id);
  const verdict = el('#st-verdict');
  const metrics = el('#st-metrics');
  // "?" toggles the legend / controls help (kept out of the default first view).
  el('#st-help-btn').addEventListener('click', () => {
    const help = el('#st-help');
    help.hidden = !help.hidden;
    el('#st-help-btn').setAttribute('aria-expanded', String(!help.hidden));
  });

  // --- navigable route report (bottom-left) ---
  // The bar scrubs between SOURCE LAYERS; each position analyses that layer's
  // transition to the next (a successful jump, or the best-approach when blocked).
  const route = { layer: 0 };
  const capsObj = () => ({ jumpMaxCells: UNCAPPED, momentumMaxCells: UNCAPPED, adjacentOnly: ctrl.adjacentOnly });
  const routePanel = document.createElement('div');
  routePanel.id = 'solvtest-route';
  routePanel.style.cssText = [
    'position:fixed', 'left:16px', 'bottom:16px', 'width:340px', 'max-height:86vh', 'overflow-y:auto', 'z-index:30',
    'display:flex', 'flex-direction:column', 'padding:12px 14px',
    'border:1px solid rgba(56,225,255,0.45)', 'border-radius:10px', 'background:rgba(16,24,36,0.94)',
    'color:#e7ecf5', 'font:11px/1.5 "Roboto Mono",ui-monospace,monospace',
    'pointer-events:auto', 'box-shadow:0 10px 30px rgba(0,0,0,0.4)',
  ].join(';');
  const sectionStyle = 'padding:6px 8px;margin-bottom:6px;border:1px solid rgba(56,225,255,0.22);border-radius:6px;background:rgba(11,18,30,0.6);';
  // Each section carries its own checkbox in an always-visible header, so its
  // title/toggle stays on screen even when the body is hidden.
  // Each section: checkbox toggles its FUNCTION (3D), chevron collapses its INFO
  // (text body) while the function stays active.
  const section = (key, title, color) => `
    <div id="rt-${key}" style="${sectionStyle}">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:700;letter-spacing:1px;font-size:10px;color:${color};">
          <input type="checkbox" id="rt-cb-${key}" checked style="accent-color:${color};">${title}
        </label>
        <span id="rt-col-${key}" title="collapse info" style="cursor:pointer;color:#9fb0c8;user-select:none;">▾</span>
      </div>
      <div id="rt-${key}-body" style="white-space:pre-line;"></div>
    </div>`;
  routePanel.innerHTML = `
    <div id="rt-header" style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;cursor:pointer;user-select:none;">
      <span style="font-weight:700;letter-spacing:1px;color:${cssHex(CYAN)};">ROUTE REPORT</span>
      <span style="display:flex;align-items:center;gap:8px;"><span id="rt-count" style="color:#9fb0c8;"></span><span id="rt-chev" style="color:#9fb0c8;">▾</span></span>
    </div>
    <div id="rt-body">
    <input id="rt-slider" type="range" min="0" max="0" step="1" value="0"
      style="width:100%;margin:2px 0 10px;accent-color:${cssHex(CYAN)};cursor:pointer;">
    ${section('bridge', 'PLATFORM TO BUILD', cssHex(BRIDGE))}
    ${section('best', 'BEST JUMP', cssHex(MAGENTA))}
    ${section('closest', 'CLOSEST CELL', cssHex(CYAN))}
    ${section('sim', 'JUMP SIM', cssHex(AMBER))}
    <div style="margin-top:6px;font-size:10px;color:#9fb0c8;">
      <b style="color:${cssHex(CYAN)}">■</b> launch&nbsp;
      <b style="color:${cssHex(MAGENTA)}">■</b> target&nbsp;
      <b style="color:${cssHex(GREEN)}">■</b>/<b style="color:${cssHex(RED)}">■</b> lands / falls&nbsp;
      <b style="color:${cssHex(RUNUP)}">■</b> run-up · <b style="color:${cssHex(AMBER)}">—</b> arc · <b style="color:${cssHex(BRIDGE)}">■</b> platform
    </div>
    </div>`;
  document.body.appendChild(routePanel);
  const rt = (id) => routePanel.querySelector(id);

  // Collapsible headers: clicking the title bar folds the panel to just its header.
  function makeCollapsible(headerEl, bodyEl, chevEl) {
    headerEl.addEventListener('click', () => {
      const collapsed = bodyEl.style.display === 'none';
      bodyEl.style.display = collapsed ? '' : 'none';
      chevEl.textContent = collapsed ? '▾' : '▸';
    });
  }
  makeCollapsible(el('#st-header'), el('#st-body'), el('#st-chev'));
  makeCollapsible(rt('#rt-header'), rt('#rt-body'), rt('#rt-chev'));

  // Section show/hide: the header (title + checkbox) always stays visible; the
  // checkbox toggles only the body text and the matching 3D group.
  const SECTIONS = ['best', 'closest', 'sim', 'bridge'];
  const sections = { best: true, closest: true, sim: true, bridge: true };   // checkbox = function (3D)
  const collapsed = { best: true, closest: true, sim: true, bridge: true }; // chevron = info detail (start collapsed for a clean first view)
  const AIDS = ['apex', 'vruler', 'hruler', 'reach'];
  const simAids = { apex: false, vruler: false, hruler: false, reach: false };
  function applySectionVisibility() {
    for (const key of SECTIONS) {
      secGroups[key].visible = sections[key];                                 // function on/off
      const body = rt(`#rt-${key}-body`);
      if (body) body.style.display = collapsed[key] ? 'none' : '';            // info collapse (function stays)
      const chev = rt(`#rt-col-${key}`);
      if (chev) chev.textContent = collapsed[key] ? '▸' : '▾';
    }
    // Aids show only when the Jump SIM section is on AND their box is checked.
    for (const aid of AIDS) aidGroups[aid].visible = sections.sim && simAids[aid];
  }
  for (const key of SECTIONS) {
    rt(`#rt-cb-${key}`).addEventListener('change', (e) => { sections[key] = e.target.checked; applySectionVisibility(); });
    rt(`#rt-col-${key}`).addEventListener('click', () => { collapsed[key] = !collapsed[key]; applySectionVisibility(); });
  }
  // Cartesian aids live inside the Jump SIM section.
  rt('#rt-sim').insertAdjacentHTML('beforeend', `
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px;padding-top:5px;border-top:1px solid rgba(148,163,184,0.18);font-size:9px;color:#9fb0c8;">
      <label style="display:flex;gap:4px;align-items:center;cursor:pointer;"><input type="checkbox" id="rt-aid-apex" style="accent-color:#ffffff;">apex dot</label>
      <label style="display:flex;gap:4px;align-items:center;cursor:pointer;"><input type="checkbox" id="rt-aid-vruler" style="accent-color:#66ccff;">V-ruler (Y)</label>
      <label style="display:flex;gap:4px;align-items:center;cursor:pointer;"><input type="checkbox" id="rt-aid-hruler" style="accent-color:#ffcc66;">H-ruler (X/Z)</label>
      <label style="display:flex;gap:4px;align-items:center;cursor:pointer;"><input type="checkbox" id="rt-aid-reach" style="accent-color:#69f0ae;">feet/head</label>
    </div>`);
  for (const aid of AIDS) {
    rt(`#rt-aid-${aid}`).addEventListener('change', (e) => { simAids[aid] = e.target.checked; applySectionVisibility(); });
  }

  // Bridge width control (auto-built platform, no manual drawing).
  const BRIDGE_WIDTH_MIN = 1;
  const BRIDGE_WIDTH_MAX = 8;
  let bridgeWidth = 1;
  let bridgeOptimize = true; // only a run-up pad + leap, vs a full walkway
  const stepBtn = (id, label) => `<button id="${id}" type="button" style="min-width:20px;padding:2px 6px;border:1px solid ${cssHex(BRIDGE)};border-radius:5px;background:transparent;color:${cssHex(BRIDGE)};font:700 inherit;cursor:pointer;">${label}</button>`;
  rt('#rt-bridge').insertAdjacentHTML('beforeend', `
    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:6px;padding-top:5px;border-top:1px solid rgba(148,163,184,0.18);font-size:9px;color:#9fb0c8;">
      <span>Auto-solve: build a platform on every blocked hop &amp; walk to the top.</span>
      <button id="rt-flow" type="button" style="margin-left:auto;padding:3px 10px;border:1px solid ${cssHex(GREEN)};border-radius:5px;background:rgba(105,240,174,0.18);color:${cssHex(GREEN)};font:700 10px inherit;cursor:pointer;">AUTO-SOLVE ▸ flow</button>
      <button id="rt-flow-reset" type="button" style="padding:2px 8px;border:1px solid #33415a;border-radius:5px;background:transparent;color:#9fb0c8;font:inherit;cursor:pointer;">reset</button>
    </div>
    <div id="rt-flow-status" style="margin-top:4px;font-size:9px;color:#9fb0c8;"></div>
    <div id="rt-buildreport"></div>
    <div style="margin-top:8px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.18);font-size:9px;color:#9fb0c8;">
      <div style="color:#66788f;">Manual: build one platform for the selected hop.</div>
      <label style="display:flex;gap:4px;align-items:center;cursor:pointer;margin-top:5px;"><input type="checkbox" id="rt-bopt" checked style="accent-color:${cssHex(BRIDGE)};">optimize (run-up)</label>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:5px;">
        <span style="display:flex;gap:4px;align-items:center;">width ${stepBtn('rt-bw-minus', '−')}<span id="rt-bw-val" style="min-width:30px;text-align:center;color:#e7ecf5;">1 px</span>${stepBtn('rt-bw-plus', '+')}</span>
        <button id="rt-build" type="button" style="margin-left:auto;padding:2px 8px;border:1px solid ${cssHex(BRIDGE)};border-radius:5px;background:rgba(255,140,66,0.16);color:${cssHex(BRIDGE)};font:700 9px inherit;cursor:pointer;">BUILD ▸ solid</button>
        <button id="rt-build-clear" type="button" style="padding:2px 8px;border:1px solid #33415a;border-radius:5px;background:transparent;color:#9fb0c8;font:inherit;cursor:pointer;">clear</button>
      </div>
    </div>`);
  rt('#rt-build').addEventListener('click', () => { buildBuiltBridge(); rt('#rt-build').textContent = builtBridge ? 'BUILT ✓' : 'BUILD ▸ solid'; });
  rt('#rt-build-clear').addEventListener('click', () => { clearBuiltBridge(); rt('#rt-build').textContent = 'BUILD ▸ solid'; });
  rt('#rt-flow').addEventListener('click', () => {
    const r = runFlow();
    rt('#rt-flow-status').innerHTML = r.solved
      ? `<b style="color:${cssHex(GREEN)}">✓ solved</b> — built ${r.built} platform(s); ladder shows the route.`
      : `<b style="color:${cssHex(RED)}">✗ stuck</b> after ${r.built} platform(s) — see the red rung.`;
    rt('#rt-build').textContent = 'BUILD ▸ solid';
  });
  rt('#rt-flow-reset').addEventListener('click', () => { resetFlow(); rt('#rt-flow-status').textContent = ''; rt('#rt-build').textContent = 'BUILD ▸ solid'; });
  function setBridgeWidth(w) {
    bridgeWidth = Math.max(BRIDGE_WIDTH_MIN, Math.min(BRIDGE_WIDTH_MAX, w));
    rt('#rt-bw-val').textContent = `${bridgeWidth} px`;
    rt('#rt-bw-minus').disabled = bridgeWidth <= BRIDGE_WIDTH_MIN;
    rt('#rt-bw-plus').disabled = bridgeWidth >= BRIDGE_WIDTH_MAX;
    selectLayer(route.layer);
  }
  rt('#rt-bw-minus').addEventListener('click', () => setBridgeWidth(bridgeWidth - 1));
  rt('#rt-bw-plus').addEventListener('click', () => setBridgeWidth(bridgeWidth + 1));
  rt('#rt-bopt').addEventListener('change', (e) => { bridgeOptimize = e.target.checked; selectLayer(route.layer); });
  rt('#rt-bw-val').textContent = `${bridgeWidth} px`;
  rt('#rt-bw-minus').disabled = true;

  // Point the slider at N steps (0..max). Disabled + dimmed when there is only
  // one step, so a single-step (blocked) state never looks draggable-but-dead.
  function setSliderRange(maxIndex) {
    const slider = rt('#rt-slider');
    slider.max = String(Math.max(0, maxIndex));
    slider.disabled = maxIndex <= 0;
    slider.style.opacity = maxIndex <= 0 ? '0.35' : '1';
  }
  rt('#rt-slider').addEventListener('input', () => selectLayer(Number(rt('#rt-slider').value)));

  // Scrub to a source layer and analyse its transition to the next layer.
  function selectLayer(i) {
    route.layer = Math.max(0, Math.min(layers.length - 1, i));
    rt('#rt-slider').value = String(route.layer);
    renderTransition(analyzeTransition(solverWorld(), CFG, capsObj(), route.layer));
  }

  function setBodies(best, closest, sim, bridge = '—') {
    rt('#rt-best-body').textContent = best;
    rt('#rt-closest-body').textContent = closest;
    rt('#rt-sim-body').textContent = sim;
    rt('#rt-bridge-body').textContent = bridge;
  }

  // L-corridor path of cells from a→b (both inclusive).
  function bridgePath(a, b) {
    const path = [{ gx: a.gx, gy: a.gy }];
    let x = a.gx; let y = a.gy;
    const sx = Math.sign(b.gx - x); const sy = Math.sign(b.gy - y);
    while (x !== b.gx) { x += sx; path.push({ gx: x, gy: y }); }
    while (y !== b.gy) { y += sy; path.push({ gx: x, gy: y }); }
    return path;
  }
  // Widen a path to `width` cells perpendicular to the local run.
  function widenPath(path, width) {
    const seen = new Set(); const out = [];
    const push = (gx, gy) => {
      const k = `${gx},${gy}`;
      if (!seen.has(k) && gx >= 0 && gy >= 0 && gx < grid && gy < grid) { seen.add(k); out.push({ gx, gy }); }
    };
    for (let i = 0; i < path.length; i++) {
      const c = path[i];
      const prev = path[Math.max(0, i - 1)]; const next = path[Math.min(path.length - 1, i + 1)];
      const perp = Math.sign(next.gx - prev.gx) !== 0 ? { x: 0, y: 1 } : { x: 1, y: 0 };
      const off = -Math.floor((width - 1) / 2);
      for (let w = 0; w < width; w++) push(c.gx + perp.x * (off + w), c.gy + perp.y * (off + w));
    }
    return out;
  }

  // Catch-the-jump bridge: a NEW drawn layer at the slot one gap above the source
  // (where it lands after splicing), so the best jump lands on it. It runs from
  // the catch (start = best-jump landing) toward the target; the target cell is
  // excluded (next real layer).
  //   optimize=false → a solid walkway the whole residual (character walks it).
  //   optimize=true  → only a RUN-UP pad of ceil(R/2)+1 cells; the character runs
  //                    up and LEAPS the remaining floor(R/2) onto the target
  //                    (run-up length = jump distance, symmetric). ~half the ink.
  // Pure geometry of a catch-jump bridge — no meshes. Shared by the preview
  // (buildBridge) and the auto-solve flow (which only needs the cells to splice).
  function bridgeGeometry(srcY, start, target, width, optimize) {
    const bridgeY = srcY + CFG.LAYER_GAP;
    const full = bridgePath(start, target).filter((c) => !(c.gx === target.gx && c.gy === target.gy));
    const residual = full.length;
    const runupLen = optimize ? Math.min(residual, Math.ceil(residual / 2) + 1) : residual;
    const jumpCells = Math.max(0, residual - Math.max(0, runupLen - 1));
    const cells = widenPath(full.slice(0, runupLen), width);
    const pixels = cells.length;
    const charges = Math.max(1, Math.ceil(pixels / CFG.LIVE_DRAW_CELL_LIMIT));
    const seconds = charges * CFG.LIVE_DRAW_TIME;
    return { pixels, charges, seconds, bridgeY, cells, residual, runupLen, jumpCells };
  }
  function buildBridge(srcY, start, target, width, optimize) {
    const info = bridgeGeometry(srcY, start, target, width, optimize);
    const { bridgeY, cells } = info;
    const geo = new THREE.BoxGeometry(cellW * 0.92, cellW * 0.28, cellW * 0.92);
    cells.forEach((c) => {
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: BRIDGE, transparent: true, opacity: 0.85 }));
      m.position.copy(cellToWorld(c.gx, c.gy, bridgeY + cellW * 0.2));
      secGroups.bridge.add(m);
    });
    return info;
  }

  // --- BUILD: turn the previewed bridge into a REAL solid drawn layer, using the
  // same gameplay mechanic (buildDrawnLayer), inserted into world.layers so the
  // player physics can walk/jump on it at the platform's height. ---
  let lastBridge = null;   // the bridge preview data for the current transition
  let builtBridge = null;  // the committed drawn layer (physics)

  // Re-space every layer to its slot: array index k → GROUND_Y + (k+1)·LAYER_GAP.
  // Splicing a bridge in pushes the layers above it up by one gap, exactly like
  // inserting a drawn layer grows the stack.
  function respaceStack() {
    layers.forEach((l, i) => {
      const y = CFG.GROUND_Y + (i + 1) * CFG.LAYER_GAP;
      l.index = i; l.y = y;
      if (l.mesh) l.mesh.position.y = y;
      if (l.tileMesh) l.tileMesh.position.y = y;
      if (l.side) l.side.position.y = y;
      if (l.bottom) l.bottom.position.y = y - (l.depth || 0);
    });
    if (redrawRange) {
      redraw.cutoff = layers.length - 1;
      redrawRange.max = String(layers.length - 1);
      redrawRange.value = String(redraw.cutoff);
    }
  }

  function disposeLayerMeshes(layer) {
    [layer.mesh, layer.tileMesh, layer.side, layer.bottom].forEach((m) => {
      if (!m) return;
      scene.remove(m); m.geometry?.dispose?.();
      if (Array.isArray(m.material)) m.material.forEach((x) => x.dispose()); else m.material?.dispose?.();
    });
  }

  // Splice a drawn bridge (same gameplay mechanic as buildDrawnLayer) into the
  // stack at insertIndex, re-space, and return the new layer. No solve() here so
  // callers can splice many bridges (the flow) before a single re-solve.
  function spliceBridgeLayer(cellList, insertIndex) {
    const cells = new Map();
    cellList.forEach((c) => cells.set(c.gy * grid + c.gx, cssHex(BRIDGE)));
    insertIndex = Math.max(1, Math.min(layers.length, insertIndex));
    const slotY = CFG.GROUND_Y + (insertIndex + 1) * CFG.LAYER_GAP;
    const layer = buildDrawnLayer(world, { index: insertIndex, y: slotY, grid, cells });
    layer.builtBridge = true;
    layers.splice(insertIndex, 0, layer);
    respaceStack();
    return layer;
  }

  function clearBuiltBridge() {
    if (!builtBridge) return;
    setPlayable(false);
    const idx = layers.indexOf(builtBridge);
    if (idx >= 0) layers.splice(idx, 1);
    disposeLayerMeshes(builtBridge);
    builtBridge = null;
    respaceStack();
    solve(true); // reachability without the bridge; keep the current layer in view
  }

  // Commit the previewed bridge as a REAL layer, then re-run reachability so the
  // bridge is a genuine new layer everywhere.
  function buildBuiltBridge() {
    if (!lastBridge) return;
    setPlayable(false);
    clearBuiltBridge();
    builtBridge = spliceBridgeLayer(lastBridge.cells, lastBridge.insertIndex);
    solve(true); // reachability re-run WITH the bridge; keep the current layer in view
  }

  // ---- AUTO-SOLVE FLOW -------------------------------------------------------
  // Walk the stack from layer 0. At each frontier the solver reports the first
  // reachable higher layer (skips allowed when Adjacent-only is off):
  //   • reachable  i → i+n : mark i GREEN, mark every skipped layer i+1..i+n-1
  //                          BLUE ("optional"), advance the frontier to i+n.
  //   • blocked            : auto-build the optimized bridge above i (real splice,
  //                          same mechanic as a manual BUILD), mark i GREEN, step
  //                          onto the bridge, and re-solve from there.
  // Colours are keyed by layer OBJECT (indices shift as bridges splice in) and
  // read back by drawLadder.
  let flowColor = new Map();   // layer object -> 'green' | 'blue' | 'red' | 'gray'
  let flowActive = false;
  const autoBuilt = [];        // bridges the flow spliced in (for reset)

  function bridgeInfoFor(tr, from, optimize) {
    const ba = tr.bestApproach;
    if (!ba) return null;
    const g = bridgeGeometry(layerY(from), ba.sim.landing, ba.target, bridgeWidth, optimize);
    return g.cells.length ? { cells: g.cells, insertIndex: from + 1 } : null;
  }
  // Splice a bridge for a blocked transition and return the new layer if it
  // actually unlocks progress (checked from the bridge). Tries the optimized
  // run-up pad first, then a full walkway (guaranteed 1-cell hop onto target)
  // when the optimized pad's run-up is cut by a bend. Null if neither works.
  function autoBridge(tr, from) {
    for (const optimize of (bridgeOptimize ? [true, false] : [false])) {
      const info = bridgeInfoFor(tr, from, optimize);
      if (!info) continue;
      const layer = spliceBridgeLayer(info.cells, info.insertIndex);
      const chk = analyzeTransition(solverWorld(), CFG, capsObj(), from + 1);
      if (chk.success || chk.isLast) {
        layer.buildPixels = info.cells.length;
        layer.buildCharges = Math.max(1, Math.ceil(info.cells.length / CFG.LIVE_DRAW_CELL_LIMIT));
        layer.buildMode = optimize ? 'pad' : 'walkway';
        return layer;
      }
      // didn't help — remove it and try the next strategy
      const idx = layers.indexOf(layer);
      if (idx >= 0) layers.splice(idx, 1);
      disposeLayerMeshes(layer);
      respaceStack();
    }
    return null;
  }

  function clearFlowBridges() {
    const toRemove = [...autoBuilt];
    if (builtBridge) toRemove.push(builtBridge);
    for (const layer of toRemove) {
      const idx = layers.indexOf(layer);
      if (idx >= 0) layers.splice(idx, 1);
      disposeLayerMeshes(layer);
    }
    autoBuilt.length = 0;
    builtBridge = null;
    respaceStack();
  }

  let buildLog = [];   // per-bridge: { baseDayIndex, level, atLayer, pixels, charges, mode }

  function runFlow() {
    setPlayable(false);
    clearFlowBridges();
    flowColor = new Map();
    flowActive = true;
    buildLog = [];
    let frontier = 0;
    let built = 0;
    const maxIter = layers.length * 4 + 40;
    let guard = 0;
    while (frontier < layers.length - 1 && guard++ < maxIter) {
      const src = layers[frontier];
      const tr = analyzeTransition(solverWorld(), CFG, capsObj(), frontier);
      if (tr.isLast) break;
      if (tr.empty) { if (!flowColor.has(src)) flowColor.set(src, 'gray'); frontier += 1; continue; }
      if (tr.success) {
        flowColor.set(src, 'green');
        for (let k = frontier + 1; k < tr.toLayer; k++) if (!flowColor.has(layers[k])) flowColor.set(layers[k], 'blue');
        frontier = tr.toLayer;
      } else {
        const layer = autoBridge(tr, frontier);
        if (!layer) { flowColor.set(src, 'red'); break; } // no bridge unlocks it — stuck
        // Attribute the bridge to the original day layer it climbs from (a bridge
        // stacked on a bridge inherits the base), so it lands in the right level.
        const baseDayIndex = Number.isInteger(src.dayIndex) ? src.dayIndex : (src.baseDayIndex ?? 0);
        layer.baseDayIndex = baseDayIndex;
        layer.autoBuilt = true; autoBuilt.push(layer); built += 1;
        buildLog.push({
          baseDayIndex, level: levelOf(baseDayIndex), atLayer: frontier,
          pixels: layer.buildPixels ?? 0, charges: layer.buildCharges ?? 1, mode: layer.buildMode ?? 'pad',
        });
        flowColor.set(src, 'green');
        flowColor.set(layer, 'green');
        frontier += 1; // step onto the bridge
      }
    }
    const solved = frontier >= layers.length - 1;
    if (solved) flowColor.set(layers[layers.length - 1], 'green');
    solve(true); // recompute metrics/verdict on the bridged stack; keep layer
    renderBuildReport(solved);
    return { solved, built };
  }

  function resetFlow() {
    flowActive = false;
    flowColor = new Map();
    buildLog = [];
    clearFlowBridges();
    renderBuildReport(null);
    solve(true);
  }

  // Build Report: pixels + ink charges the flow spent, grouped by level, so you
  // can read off the cost to solve each level and the whole world.
  function renderBuildReport(solved) {
    const box = rt('#rt-buildreport');
    if (!box) return;
    if (!flowActive || solved === null) { box.innerHTML = ''; return; }
    const totalPixels = buildLog.reduce((s, b) => s + b.pixels, 0);
    const totalCharges = buildLog.reduce((s, b) => s + b.charges, 0);
    const rows = [];
    for (let l = 0; l < levelCount; l++) {
      const inLevel = buildLog.filter((b) => b.level === l);
      const [lo, hi] = levelRange(l);
      const px = inLevel.reduce((s, b) => s + b.pixels, 0);
      const ch = inLevel.reduce((s, b) => s + b.charges, 0);
      const dim = inLevel.length ? '' : 'opacity:0.45;';
      rows.push(`<div style="display:flex;justify-content:space-between;gap:8px;${dim}"><span>L${l + 1} <span style="color:#66788f;">(${lo}–${hi})</span></span><span>${px} px · ${ch} charge(s) · ${inLevel.length} platform(s)</span></div>`);
    }
    box.innerHTML = `
      <div style="margin-top:8px;padding:7px 8px;border:1px solid ${cssHex(BRIDGE)}44;border-radius:6px;background:rgba(255,140,66,0.06);font-size:10px;color:#cdd7e6;">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;">
          <b style="color:${cssHex(BRIDGE)};letter-spacing:1px;">BUILD REPORT</b>
          <span style="color:${solved ? cssHex(GREEN) : cssHex(RED)};">${solved ? 'world solvable' : 'partial'}</span>
        </div>
        ${rows.join('')}
        <div style="margin-top:5px;padding-top:5px;border-top:1px solid rgba(148,163,184,0.2);display:flex;justify-content:space-between;font-weight:700;color:#e7ecf5;">
          <span>WORLD TOTAL</span><span>${totalPixels} px · ${totalCharges} ink charge(s)</span>
        </div>
        <div style="margin-top:3px;color:#66788f;">${buildLog.length} platform(s) · budget ${CFG.LIVE_DRAW_CELL_LIMIT}px/charge · ~${totalCharges * CFG.LIVE_DRAW_TIME}s draw time</div>
      </div>`;
  }

  function renderTransition(tr) {
    disposeHop();
    lastBridge = null; // set only for blocked transitions (which draw a bridge)
    // Remember the launch/closest cell so PLAY can spawn there (falls back to a
    // solid cell when this layer has no launch cell, e.g. final/empty layers).
    route.launchCell = tr.success ? { gx: tr.hop.source.gx, gy: tr.hop.source.gy }
      : tr.bestApproach ? { gx: tr.bestApproach.launch.gx, gy: tr.bestApproach.launch.gy }
        : null;
    if (tr.isLast) {
      rt('#rt-count').textContent = `layer ${tr.fromLayer} · final`;
      setBodies(`Layer ${tr.fromLayer} is the final layer — nothing to climb to.`, '—', '—');
      applySectionVisibility();
      return;
    }
    if (tr.empty) {
      rt('#rt-count').textContent = `layer ${tr.fromLayer} · empty`;
      setBodies(`Layer ${tr.fromLayer} has no solid cells to stand on.`, '—', '—');
      applySectionVisibility();
      return;
    }
    const from = tr.fromLayer; const to = tr.toLayer;
    const srcY = layerY(from); const tgtY = layerY(to);

    if (tr.success) {
      const h = tr.hop;
      const dx = h.dir.x; const dy = h.dir.y;
      const apexAbove = baseRise + h.momentum * heightPerMomentum * cellW;
      const src = cellToWorld(h.source.gx, h.source.gy, srcY + cellW);
      const tgt = cellToWorld(h.target.gx, h.target.gy, tgtY + cellW);
      rt('#rt-count').textContent = `layer ${from}→${to} · reachable ✓`;
      const skipNote = tr.skipped > 0 ? `\n(skips ${tr.skipped} layer${tr.skipped > 1 ? 's' : ''})` : '';
      setBodies(
        `Layer ${from} → Layer ${to} — reachable ✓${skipNote}\nlands on platform cell (${h.target.gx}, ${h.target.gy}).`,
        `Launch cell (${h.source.gx}, ${h.source.gy}), run ${h.momentum} cell(s) ${dirName(dx, dy)}.`,
        `run ${h.momentum}, jump ${h.distance} cell(s) ${dirName(dx, dy)}\n${heightLine(h.rise, h.apex, h.momentum)}\n${distLine(h.distance, h.momentum, dx !== 0 ? 'X' : 'Z')}\n${apexCellText(src, tgt, apexAbove)}\n→ lands on cell (${h.target.gx}, ${h.target.gy}) — ON platform ${to} ✓`,
        'No platform needed — reachable ✓',
      );
      addMarker('closest', src, CYAN, 1.6);
      for (let k = 1; k <= h.momentum; k++) addMarker('closest', cellToWorld(h.source.gx - dx * k, h.source.gy - dy * k, srcY + cellW * 0.6), RUNUP, 0.9);
      addMarker('best', tgt, MAGENTA, 1.6);
      addLine('sim', ballisticArc(src, tgt, apexAbove), AMBER);
      addMarker('sim', tgt, GREEN, 1.4);
      drawJumpAids(src, tgt, apexAbove, tgt.y);
      applySectionVisibility();
      focusOn(src.clone().add(tgt).multiplyScalar(0.5));
      return;
    }

    // Blocked: best-approach simulation.
    const ba = tr.bestApproach;
    rt('#rt-count').textContent = `blocked ${from}→${to}`;
    if (!ba) {
      setBodies(`Layer ${from} → Layer ${to} (blocked)\nno cardinal-aligned target to aim at.`, '—', '—');
      applySectionVisibility();
      return;
    }
    const sim = ba.sim;
    const dX = ba.target.gx - ba.launch.gx;
    const dZ = ba.target.gy - ba.launch.gy;
    const shape = ba.aligned ? 'cardinal' : 'diagonal';
    const outcome = sim.landsOn === 'target' ? `lands ON platform ${to} ✓`
      : sim.landsOn === 'source' ? `lands back on layer ${from} (no gap crossed)`
        : 'FALLS into the gap ✗';
    const lands = sim.landsOn === 'target' || sim.landsOn === 'source';
    const landY = sim.landsOn === 'target' ? tgtY : srcY;
    const launch = cellToWorld(ba.launch.gx, ba.launch.gy, srcY + cellW);
    const target = cellToWorld(ba.target.gx, ba.target.gy, tgtY + cellW);
    const landing = cellToWorld(sim.landing.gx, sim.landing.gy, landY + cellW);
    // Compute + draw the bridge you'd need to build to close this gap.
    const bridge = buildBridge(srcY, sim.landing, ba.target, bridgeWidth, bridgeOptimize);
    lastBridge = { cells: bridge.cells, insertIndex: from + 1 }; // spliced just above the source layer
    setBodies(
      `Layer ${from} → Layer ${to} (blocked)\nnearest platform cell (${ba.target.gx}, ${ba.target.gy}) is ${ba.gap} away\n(Δ ${Math.abs(dX)} X, ${Math.abs(dZ)} Z — ${shape})\n→ ${ba.residual} cell(s) short (ink ≈ ${ba.residual}px).`,
      ba.aligned
        ? `Launch cell (${ba.launch.gx}, ${ba.launch.gy}), aimed ${dirName(ba.dir.x, ba.dir.y)}` + (ba.riseOK ? '.' : ' (cannot clear the rise).')
        : `Launch cell (${ba.launch.gx}, ${ba.launch.gy}); platform ${to} shares no row/column with it.`,
      `run ${sim.momentum}, max jump ${sim.maxJump} cell(s) ${dirName(sim.dir.x, sim.dir.y)}\n${heightLine(ba.rise, sim.apexAbove, sim.momentum)}\n${distLine(sim.maxJump, sim.momentum, sim.dir.x !== 0 ? 'X' : 'Z')}\n${apexCellText(launch, landing, sim.apexAbove)}\n→ lands on cell (${sim.landing.gx}, ${sim.landing.gy}) — ${outcome}`,
      `catch-jump pad — new layer at Y ${bridge.bridgeY.toFixed(2)} (above L${from})\ncatches the best jump at (${sim.landing.gx}, ${sim.landing.gy})\n`
      + (bridge.jumpCells > 0
        ? `${bridge.pixels}px ×${bridgeWidth} run-up pad, then LEAP ${bridge.jumpCells} to target`
        : `${bridge.pixels}px ×${bridgeWidth} walkway to target`)
      + `\n${bridge.charges} ink charge(s) · ~${bridge.seconds}s`,
    );

    addMarker('closest', launch, CYAN, 1.6);
    for (let k = 1; k <= sim.momentum; k++) addMarker('closest', cellToWorld(ba.launch.gx - sim.dir.x * k, ba.launch.gy - sim.dir.y * k, srcY + cellW * 0.6), RUNUP, 0.9);
    addMarker('best', target, MAGENTA, 1.6);
    addLine('best', [landing, target], RED);
    addLine('sim', ballisticArc(launch, landing, sim.apexAbove), AMBER);
    addMarker('sim', landing, lands ? GREEN : RED, 1.5);
    if (!lands) addLine('sim', [landing, landing.clone().add(new THREE.Vector3(0, -CFG.LAYER_GAP, 0))], RED);
    drawJumpAids(launch, landing, sim.apexAbove, target.y);
    applySectionVisibility();
    focusOn(launch.clone().add(target).multiplyScalar(0.5));
  }

  // The REAL feet trajectory: y(t) = a.y + v·t − ½·g·t², with v set so the apex
  // sits exactly apexAbove over the launch (v = √(2·g·apexAbove)). Matches the
  // game's ballistics, so the drawn arc peak equals the reported apex — and it
  // is the FEET path, so landing needs the apex to reach the platform, not just
  // the character's head.
  function jumpTrajectory(a, b, apexAbove) {
    const g = CFG.GRAVITY;
    const v = Math.sqrt(2 * g * Math.max(1e-4, apexAbove));
    const disc = v * v - 2 * g * (b.y - a.y);
    const tEnd = disc >= 0 ? (v + Math.sqrt(disc)) / g : (2 * v) / g;
    const at = (t) => {
      const f = tEnd > 0 ? t / tEnd : 0;
      return new THREE.Vector3(a.x + (b.x - a.x) * f, a.y + v * t - 0.5 * g * t * t, a.z + (b.z - a.z) * f);
    };
    const points = [];
    const N = 32;
    for (let i = 0; i <= N; i++) points.push(at((i / N) * tEnd));
    return { points, apex: at(Math.min(tEnd, v / g)) };
  }
  function ballisticArc(a, b, apexAbove) { return jumpTrajectory(a, b, apexAbove).points; }

  // Grid (X, Z) coordinates of the apex dot, inverting cellToWorld. The apex is
  // between cells (the peak sits past the horizontal midpoint), so it's shown
  // with a decimal.
  function apexCellText(a, b, apexAbove) {
    const p = jumpTrajectory(a, b, apexAbove).apex;
    const gx = p.x / cellW + grid / 2 - 0.5;
    const gy = p.z / cellW + grid / 2 - 0.5;
    return `apex @ X ${gx.toFixed(1)} · Z ${gy.toFixed(1)} · Y ${p.y.toFixed(2)}`;
  }

  // Cartesian measuring aids for a jump: apex dot (+ drop to the floor), a
  // vertical height ruler at the launch, and a horizontal distance ruler along
  // the launch height. Each goes in its own aid group so it toggles alone.
  // Small billboard text label (axis letter) at a world position.
  function makeAxisLabel(text, cssColor) {
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = cssColor;
    ctx.font = 'bold 52px "Roboto Mono", monospace';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 32, 34);
    const tex = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    sprite.scale.set(cellW * 0.6, cellW * 0.6, 1);
    return sprite;
  }

  function drawJumpAids(launch, landing, apexAbove, targetTopY) {
    const apex = jumpTrajectory(launch, landing, apexAbove).apex;
    const apexY = apex.y;
    const line = (group, pts, color) => group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color })));

    const dot = new THREE.Mesh(new THREE.SphereGeometry(cellW * 0.11, 8, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    dot.position.copy(apex);
    aidGroups.apex.add(dot);
    line(aidGroups.apex, [apex, new THREE.Vector3(apex.x, launch.y, apex.z)], 0xffffff);

    const vTop = new THREE.Vector3(launch.x, apexY, launch.z);
    const vt = cellW * 1.2;
    line(aidGroups.vruler, [launch, vTop], 0x66ccff);
    line(aidGroups.vruler, [new THREE.Vector3(launch.x - vt, launch.y, launch.z), new THREE.Vector3(launch.x + vt, launch.y, launch.z)], 0x66ccff);
    line(aidGroups.vruler, [new THREE.Vector3(vTop.x - vt, vTop.y, vTop.z), new THREE.Vector3(vTop.x + vt, vTop.y, vTop.z)], 0x66ccff);

    const hEnd = new THREE.Vector3(landing.x, launch.y, landing.z);
    const ht = cellW * 1.2;
    line(aidGroups.hruler, [launch, hEnd], 0xffcc66);
    line(aidGroups.hruler, [new THREE.Vector3(launch.x, launch.y - ht, launch.z), new THREE.Vector3(launch.x, launch.y + ht, launch.z)], 0xffcc66);
    line(aidGroups.hruler, [new THREE.Vector3(hEnd.x, hEnd.y - ht, hEnd.z), new THREE.Vector3(hEnd.x, hEnd.y + ht, hEnd.z)], 0xffcc66);

    // Horizontal direction of the jump (for laying ticks + axis label flat along the path).
    const dirH = new THREE.Vector3(landing.x - launch.x, 0, landing.z - launch.z);
    if (dirH.lengthSq() < 1e-6) dirH.set(1, 0, 0);
    dirH.normalize();

    // Axis labels: V ruler = Y (height); H ruler = X or Z (grid gx→X, gy→Z).
    const yLabel = makeAxisLabel('Y', '#66ccff');
    yLabel.position.set(vTop.x, vTop.y + cellW * 2.2, vTop.z);
    aidGroups.vruler.add(yLabel);
    const hLabel = makeAxisLabel(Math.abs(dirH.x) >= Math.abs(dirH.z) ? 'X' : 'Z', '#ffcc66');
    hLabel.position.set(hEnd.x + dirH.x * cellW * 2.2, hEnd.y, hEnd.z + dirH.z * cellW * 2.2);
    aidGroups.hruler.add(hLabel);

    // --- feet/head vs platform-top threshold (aidGroups.reach) ---
    // Platform-top level of the TARGET, drawn as a level line beneath the apex.
    const thrLen = cellW * 12;
    const thrMid = new THREE.Vector3(apex.x, targetTopY, apex.z);
    line(aidGroups.reach, [thrMid.clone().addScaledVector(dirH, -thrLen / 2), thrMid.clone().addScaledVector(dirH, thrLen / 2)], GREEN);
    // Feet→head bracket at the apex, vertically aligned with the threshold, so
    // you can read whether the FEET (apex) clear the platform — the head alone
    // clearing (feet below the green line) means it FALLS.
    const feet = new THREE.Vector3(apex.x, apexY, apex.z);
    const head = new THREE.Vector3(apex.x, apexY + charHeight, apex.z);
    const bt = cellW * 1.0;
    line(aidGroups.reach, [feet, head], 0xffffff);
    line(aidGroups.reach, [feet.clone().addScaledVector(dirH, -bt), feet.clone().addScaledVector(dirH, bt)], 0xffffff); // feet tick
    line(aidGroups.reach, [head.clone().addScaledVector(dirH, -bt), head.clone().addScaledVector(dirH, bt)], 0xffffff); // head tick
  }

  function renderRoute(report, preserveLayer = false) {
    // The bar spans source layers 0..N-2. Start on the first blocked transition
    // if there is one, so the interesting layer is shown immediately — unless
    // we're re-solving after a build/clear, where we keep the layer in view so
    // the user sees the effect of their bridge instead of snapping away.
    setSliderRange(layers.length - 2);
    const start = preserveLayer
      ? Math.max(0, Math.min(layers.length - 2, route.layer))
      : Math.max(0, Math.min(layers.length - 2, report.blocked?.from ?? 0));
    selectLayer(start);
  }


  function solve(preserveLayer = false) {
    // Mask source is fixed to the game's visual_mask (ctrl.maskSource = 'visual').
    ctrl.adjacentOnly = el('#st-adj').checked;
    showLadder = el('#st-ladder') ? el('#st-ladder').checked : true;

    // Re-apply the redraw cutoff on every solve so a fresh layout keeps the
    // revealed layers and highlight in sync.
    applyRedraw();

    const report = analyzeSolvability(solverWorld(), CFG, {
      jumpMaxCells: UNCAPPED,
      momentumMaxCells: UNCAPPED,
      adjacentOnly: ctrl.adjacentOnly,
    });

    verdict.textContent = report.finalReached ? '✓ SOLVABLE' : '✗ BLOCKED';
    verdict.style.color = report.finalReached ? cssHex(GREEN) : cssHex(RED);
    const t = report.tuning;
    const d = report.distanceStats;
    metrics.textContent = [
      `layers reached : ${report.reachedLayerCount}/${report.layers}`,
      `optimal hops   : ${report.hops}`,
      `ink charges    : ${t.inkCharges}   (forced platforms)`,
      `platform pixels: ${t.bridgePixelsMax} max/platform`,
      `lives (est.)   : ${t.suggestedLives}`,
      d ? `jump dist      : min ${d.min} · p50 ${d.p50} · p90 ${d.p90} · max ${d.max}` : 'jump dist      : —',
      `— pixels/lives are first-order; tune here —`,
    ].join('\n');

    disposeViz();
    drawLadder();
    drawPath(report);
    renderRoute(report, preserveLayer);
  }

  panel.querySelectorAll('input,select').forEach((node) => {
    node.addEventListener('input', () => solve());
    node.addEventListener('change', () => solve());
  });

  // --- playable toggle ---
  const playButton = el('#st-play');
  const charStatus = el('#st-char');
  function updateCharStatus() {
    if (!player) return;
    const c = player.getCell?.();
    const s = player.state || {};
    charStatus.textContent = ctrl.playable
      ? `▶ char: layer ${s.layer} · cell (${c?.gx}, ${c?.gy}) · lives ${s.lives ?? '—'}${s.jumping ? ' · jumping' : ''}`
      : '';
  }
  // Physics uses the real world.layers mask (visual_mask); the Route Report may
  // analyse a different mask, so validate the launch cell against physics solidity.
  const physicsSolid = (L, gx, gy) => {
    const m = layers[L]?.mask;
    return !!m && gx >= 0 && gy >= 0 && gx < grid && gy < grid && m[gy * grid + gx] === '1';
  };
  const firstPhysicsSolidCell = (L) => {
    const m = layers[L]?.mask;
    if (!m) return null;
    for (let idx = 0; idx < m.length; idx++) if (m[idx] === '1') return { gx: idx % grid, gy: (idx / grid) | 0 };
    return null;
  };

  function setPlayable(on) {
    ctrl.playable = on && !!player;
    heldKeys.clear();
    if (ctrl.playable) {
      // Spawn on the layer marked by the Route Report bar, at its launch cell
      // when that cell is physics-solid, else the first solid cell on that layer.
      const L = route.layer;
      const cell = (route.launchCell && physicsSolid(L, route.launchCell.gx, route.launchCell.gy))
        ? route.launchCell : firstPhysicsSolidCell(L);
      if (cell) {
        Object.assign(player.state, {
          layer: L, cx: cell.gx, cy: cell.gy,
          grounded: true, jumping: false, walking: false, dead: false, momentumCells: 0,
        });
        player.setCheckpoint(L, cell.gx, cell.gy);
      }
      player.show();
      focusOn(player.worldPos().clone());
      playButton.textContent = '■ STOP — inspect';
      playButton.style.color = cssHex(AMBER);
      playButton.style.borderColor = cssHex(AMBER);
      playButton.style.background = 'rgba(255,176,32,0.14)';
    } else {
      player?.hide();
      playButton.textContent = '▶ PLAY — drive character';
      playButton.style.color = cssHex(GREEN);
      playButton.style.borderColor = cssHex(GREEN);
      playButton.style.background = 'rgba(105,240,174,0.14)';
    }
    updateCharStatus();
  }
  playButton.addEventListener('click', () => setPlayable(!ctrl.playable));

  // --- own render loop: inspection, plus live character physics when playing ---
  rig.controls.enabled = true;
  rig.controls.update();
  const clock = new THREE.Clock();
  renderer.setAnimationLoop(() => {
    const dt = clock.getDelta();
    if (ctrl.playable && player) {
      const held = Object.keys(MOVE).find((k) => heldKeys.has(k));
      const dir = held ? relativeDir(held, MOVE[held]) : null;
      player.setMovementIntent(...(dir || [0, 0]));
      if (dir && !player.state.jumping && !player.state.walking) player.move(...dir);
      player.update(dt);
      // Soft follow: translate the whole view toward the character while
      // keeping the iso angle and zoom, so it stays framed as it climbs.
      const p = player.worldPos();
      const step = new THREE.Vector3(p.x, p.y, p.z).sub(rig.controls.target).multiplyScalar(0.12);
      rig.controls.target.add(step);
      rig.cam.position.add(step);
      rig.target.copy(rig.controls.target);
      updateCharStatus();
    }
    rig.controls.update();
    renderer.render(scene, rig.cam);
  });
  window.addEventListener('resize', () => renderer.setSize(window.innerWidth, window.innerHeight));

  solve();
  return { solve, player };
}

function cssHex(n) { return `#${n.toString(16).padStart(6, '0')}`; }
