// player.js — isometric grid movement WITH gravity.
//
// Islands are solid platforms (their mask footprint). The character always
// rests on a solid cell. Stepping onto a hole or past a border makes it FALL:
// it drops to the first solid island below at that column; if there is none it
// falls off the world and respawns on the first WIP.
//
// Grid -> world (plane is PLANE_W wide, centred at XZ origin, rotated -90deg
// about X with texture flipY): gx -> +X, gy -> +Z, no mirroring:
//   x = (gx - GRID_N/2 + 0.5) * CELL_W
//   z = (gy - GRID_N/2 + 0.5) * CELL_W
//   y = island.mesh.position.y + PLAYER_LIFT   (live Y -> rides a moving island)

import * as THREE from 'three';
import { CFG, CELL_W } from './config.js';

const GRID = CFG.GRID_N;

function isSolid(island, gx, gy) {
  if (!island || !island.mask) return false;
  if (gx < 0 || gy < 0 || gx >= GRID || gy >= GRID) return false;
  return island.mask[gy * GRID + gx] === '1';
}

function cellToWorld(gx, gy) {
  return {
    x: (gx - GRID / 2 + 0.5) * CELL_W,
    z: (gy - GRID / 2 + 0.5) * CELL_W,
  };
}

function findSpawnCell(island) {
  const c = GRID / 2 - 0.5; // solid cell nearest the grid centre
  let best = null;
  let bestD = Infinity;
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      if (island.mask && island.mask[gy * GRID + gx] === '1') {
        const d = (gx - c) ** 2 + (gy - c) ** 2;
        if (d < bestD) { bestD = d; best = { gx, gy }; }
      }
    }
  }
  return best || { gx: Math.floor(c), gy: Math.floor(c) };
}

function makeCharacter() {
  const group = new THREE.Group();
  const h = CELL_W * 0.9;
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(CELL_W * 0.5, h, CELL_W * 0.5),
    new THREE.MeshBasicMaterial({ color: CFG.ACCENT }),
  );
  body.position.y = h / 2;
  const head = new THREE.Mesh(
    new THREE.BoxGeometry(CELL_W * 0.42, CELL_W * 0.42, CELL_W * 0.42),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
  );
  head.position.y = h + CELL_W * 0.21;
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(CELL_W * 0.7, CELL_W * 0.7),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35 }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.01;
  group.add(shadow, body, head);
  return group;
}

export function createPlayer(world, hooks = {}) {
  // Start on the FIRST WIP (index 0, lowest island); goal is the LAST WIP (top).
  const startIndex = 0;
  const spawn = findSpawnCell(world.islands[startIndex]);

  const group = makeCharacter();
  group.visible = false;
  world.scene.add(group);

  const state = { island: startIndex, cx: spawn.gx, cy: spawn.gy, hopping: false };
  let anim = null;

  const baseY = (i) => world.islands[i].mesh.position.y + CFG.PLAYER_LIFT;

  // highest solid island at (gx,gy) at or below `from`; -1 if none
  function landingIndex(from, gx, gy) {
    for (let j = from; j >= 0; j--) {
      if (isSolid(world.islands[j], gx, gy)) return j;
    }
    return -1;
  }

  function snap() {
    const { x, z } = cellToWorld(state.cx, state.cy);
    group.position.set(x, baseY(state.island), z);
  }
  snap();

  function startAnim(nx, ny, toIsland, arc, dur, opts = {}) {
    const from = cellToWorld(state.cx, state.cy);
    const to = cellToWorld(nx, ny);
    anim = {
      fromX: from.x, fromZ: from.z, fromY: baseY(state.island),
      toX: to.x, toZ: to.z,
      toY: opts.fallOff ? CFG.GROUND_Y - 16 : baseY(toIsland),
      arc, t: 0, dur, fallOff: !!opts.fallOff,
    };
    if (!opts.fallOff) { state.cx = nx; state.cy = ny; state.island = toIsland; }
    state.hopping = true;
  }

  // apply gravity to a horizontal step onto (nx,ny)
  function stepTo(nx, ny) {
    const cur = state.island;
    if (isSolid(world.islands[cur], nx, ny)) {
      startAnim(nx, ny, cur, CFG.HOP_HEIGHT, CFG.HOP_MS / 1000); // walk
      return;
    }
    const land = landingIndex(cur - 1, nx, ny);
    if (land >= 0) {
      const drop = baseY(cur) - baseY(land);
      startAnim(nx, ny, land, 0.12, Math.min(0.7, 0.14 + drop * 0.05)); // fall to platform
    } else {
      startAnim(nx, ny, cur, 0.1, 0.7, { fallOff: true });            // fall off the world
    }
  }

  function move(dgx, dgy) {
    if (state.hopping) return;
    stepTo(state.cx + dgx, state.cy + dgy);
  }

  function ascend() {
    if (state.hopping) return;
    const above = state.island + 1;
    if (above >= world.islands.length) return;                 // already on the final WIP
    if (!isSolid(world.islands[above], state.cx, state.cy)) return; // no platform to climb onto
    startAnim(state.cx, state.cy, above, CFG.HOP_HEIGHT * 0.6, CFG.HOP_MS / 1000);
  }

  function descend() {
    if (state.hopping) return;
    const land = landingIndex(state.island - 1, state.cx, state.cy);
    if (land >= 0) {
      const drop = baseY(state.island) - baseY(land);
      startAnim(state.cx, state.cy, land, 0.12, Math.min(0.7, 0.14 + drop * 0.05));
    } else {
      startAnim(state.cx, state.cy, state.island, 0.1, 0.7, { fallOff: true });
    }
  }

  function respawn() {
    const s = findSpawnCell(world.islands[startIndex]);
    state.island = startIndex; state.cx = s.gx; state.cy = s.gy;
    state.hopping = false; anim = null; snap();
    hooks.onFell && hooks.onFell();
  }

  const atGoal = () => state.island === world.islands.length - 1 && !state.hopping;

  function update(dt) {
    if (!anim) { snap(); return; }
    anim.t += dt;
    const u = Math.min(1, anim.t / anim.dur);
    const x = anim.fromX + (anim.toX - anim.fromX) * u;
    const z = anim.fromZ + (anim.toZ - anim.fromZ) * u;
    const y = anim.fromY + (anim.toY - anim.fromY) * u + anim.arc * Math.sin(Math.PI * u);
    group.position.set(x, y, z);
    if (u >= 1) {
      if (anim.fallOff) { anim = null; respawn(); return; }
      state.hopping = false; anim = null; snap();
    }
  }

  return {
    group,
    state,
    update,
    move,
    ascend,
    descend,
    atGoal,
    show() { group.visible = true; snap(); },
    hide() { group.visible = false; },
    worldPos() { return group.position; },
  };
}
