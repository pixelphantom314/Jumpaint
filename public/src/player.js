// player.js — small platformer controller with actual jump/gravity motion.
// The baked masks remain the collision model; the artwork is still the level.

import * as THREE from 'three';
import { CFG } from './config.js';

function makeCharacter(u) {
  const group = new THREE.Group();
  const h = u * 0.9;
  const body = new THREE.Mesh(new THREE.BoxGeometry(u * 0.5, h, u * 0.5), new THREE.MeshBasicMaterial({ color: CFG.ACCENT }));
  body.position.y = h / 2;
  const head = new THREE.Mesh(new THREE.BoxGeometry(u * 0.42, u * 0.42, u * 0.42), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  head.position.y = h + u * 0.21;
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(u * 0.7, u * 0.7), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35 }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.01;
  group.add(shadow, body, head);
  return group;
}

export function createPlayer(world, hooks = {}) {
  const layers = world.layers || world.islands || [];
  const grid = layers[0]?.grid || CFG.GRID_N;
  const cellW = CFG.PLANE_W / grid;
  const charUnit = Math.max(cellW, CFG.PLANE_W * 0.035);
  const cellToWorld = (gx, gy) => ({ x: (gx - grid / 2 + 0.5) * cellW, z: (gy - grid / 2 + 0.5) * cellW });
  const isSolid = (layer, gx, gy) => !!layer?.mask && gx >= 0 && gy >= 0 && gx < grid && gy < grid && layer.mask[gy * grid + gx] === '1';
  // An island is one connected component of solid cells inside a layer.
  // Spawn at the centroid cell of the greatest island in layer 0, not at the
  // canvas center (which may intentionally be empty space).
  const findLargestIslandCenter = (layer) => {
    const seen = new Uint8Array(grid * grid);
    let best = null;
    // Match the bake pipeline's 4-way connectivity: corner-touching pixels
    // are not one island; they must share an edge.
    const neighbors = [[0, -1], [-1, 0], [1, 0], [0, 1]];
    for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
      const start = gy * grid + gx;
      if (seen[start] || !isSolid(layer, gx, gy)) continue;
      seen[start] = 1;
      const queue = [{ gx, gy }];
      let count = 0; let sumX = 0; let sumY = 0; let nearest = { gx, gy }; let nearestD = Infinity;
      for (let q = 0; q < queue.length; q++) {
        const cell = queue[q];
        count++; sumX += cell.gx; sumY += cell.gy;
        for (const [dx, dy] of neighbors) {
          const nx = cell.gx + dx; const ny = cell.gy + dy;
          if (nx < 0 || ny < 0 || nx >= grid || ny >= grid) continue;
          const idx = ny * grid + nx;
          if (seen[idx] || !isSolid(layer, nx, ny)) continue;
          seen[idx] = 1; queue.push({ gx: nx, gy: ny });
        }
      }
      const cx = Math.round(sumX / count); const cy = Math.round(sumY / count);
      // The centroid can land in a hole after rounding; choose the component
      // cell nearest to it so the spawn is guaranteed solid.
      for (const cell of queue) {
        const d = (cell.gx - cx) ** 2 + (cell.gy - cy) ** 2;
        if (d < nearestD) { nearestD = d; nearest = cell; }
      }
      if (!best || count > best.size) best = { size: count, cell: nearest };
    }
    return best?.cell || { gx: Math.floor(grid / 2), gy: Math.floor(grid / 2) };
  };
  const baseY = (i) => layers[i].mesh.position.y + CFG.PLAYER_LIFT;
  const startIndex = 0;
  const bakedSpawn = layers[startIndex]?.spawn;
  const spawn = bakedSpawn && isSolid(layers[startIndex], bakedSpawn.gx, bakedSpawn.gy)
    ? { gx: bakedSpawn.gx, gy: bakedSpawn.gy }
    : findLargestIslandCenter(layers[startIndex]);
  const group = makeCharacter(charUnit);
  group.visible = false;
  world.scene.add(group);

  const state = { layer: startIndex, cx: spawn.gx, cy: spawn.gy, grounded: true, jumping: false, dead: false };
  const velocity = new THREE.Vector3();
  let jumpCooldown = 0;
  let lastFeetY = baseY(startIndex);

  function snap() {
    const p = cellToWorld(state.cx, state.cy);
    group.position.set(p.x, baseY(state.layer), p.z);
    lastFeetY = group.position.y;
  }
  snap();

  function jump(dx = 0, dz = 0) {
    if (state.jumping || jumpCooldown > 0 || state.dead) return;
    const nx = state.cx + dx; const ny = state.cy + dz;
    if (nx < 0 || ny < 0 || nx >= grid || ny >= grid) return;
    state.cx = nx; state.cy = ny;
    const target = cellToWorld(nx, ny);
    velocity.set((target.x - group.position.x) / 0.42, CFG.JUMP_SPEED, (target.z - group.position.z) / 0.42);
    state.jumping = true; state.grounded = false; jumpCooldown = CFG.JUMP_COOLDOWN;
  }

  function standOn(layerIndex) {
    state.layer = layerIndex;
    state.jumping = false; state.grounded = true;
    velocity.set(0, 0, 0);
    group.position.y = baseY(layerIndex);
    lastFeetY = group.position.y;
    hooks.onPlatformChanged?.(layerIndex);
  }

  function respawn() {
    const baked = layers[startIndex]?.spawn;
    const s = baked && isSolid(layers[startIndex], baked.gx, baked.gy)
      ? { gx: baked.gx, gy: baked.gy }
      : findLargestIslandCenter(layers[startIndex]);
    state.layer = startIndex; state.cx = s.gx; state.cy = s.gy;
    state.dead = false; state.jumping = false; state.grounded = true;
    velocity.set(0, 0, 0); snap();
    hooks.onPlatformChanged?.(startIndex);
    hooks.onFell?.();
  }

  function update(dt) {
    jumpCooldown = Math.max(0, jumpCooldown - dt);
    if (!state.jumping || state.dead) return;
    lastFeetY = group.position.y;
    velocity.y -= CFG.GRAVITY * dt;
    group.position.addScaledVector(velocity, dt);
    if (velocity.y <= 0) {
      for (let i = layers.length - 1; i >= 0; i--) {
        const y = baseY(i);
        if (isSolid(layers[i], state.cx, state.cy) && lastFeetY >= y && group.position.y <= y) {
          standOn(i); return;
        }
      }
    }
    if (group.position.y < CFG.FALL_Y) { state.dead = true; respawn(); }
  }

  return {
    group, state, grid, update,
    move(dx, dz) { jump(dx, dz); },
    jump() { jump(); },
    atGoal: () => state.layer === layers.length - 1 && state.grounded,
    show() { group.visible = true; snap(); },
    hide() { group.visible = false; },
    worldPos() { return group.position; },
  };
}
