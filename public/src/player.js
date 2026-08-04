// player.js — grid-based platformer controller with jump and gravity motion.

import * as THREE from 'three';
import { CFG } from './config.js?bottom-world-7';

function makeCharacter(u) {
  const group = new THREE.Group();
  const h = u * 0.9;
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(u * 0.5, h, u * 0.5),
    new THREE.MeshBasicMaterial({ color: CFG.ACCENT }),
  );
  body.position.y = h / 2;
  const head = new THREE.Mesh(
    new THREE.BoxGeometry(u * 0.42, u * 0.42, u * 0.42),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
  );
  head.position.y = h + u * 0.21;
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(u * 0.7, u * 0.7),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35 }),
  );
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
  const characterHeight = charUnit * 1.32;
  const cellToWorld = (gx, gy) => ({
    x: (gx - grid / 2 + 0.5) * cellW,
    // Keep baked mask rows aligned with PlaneGeometry's textured image.
    z: (gy - grid / 2 + 0.5) * cellW,
  });
  const worldToCell = (x, z) => ({
    gx: Math.max(0, Math.min(grid - 1, Math.floor(x / cellW + grid / 2))),
    gy: Math.max(0, Math.min(grid - 1, Math.floor(z / cellW + grid / 2))),
  });
  const isSolid = (layer, gx, gy) => !!layer?.mask
    && gx >= 0 && gy >= 0 && gx < grid && gy < grid
    && layer.mask[gy * grid + gx] === '1';

  // Find the centroid cell of the greatest 4-connected island in layer 0.
  // This guarantees that the character starts on painted/solid space.
  const findLargestIslandCenter = (layer) => {
    const seen = new Uint8Array(grid * grid);
    const neighbors = [[0, -1], [-1, 0], [1, 0], [0, 1]];
    let best = null;
    for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
      const start = gy * grid + gx;
      if (seen[start] || !isSolid(layer, gx, gy)) continue;
      seen[start] = 1;
      const queue = [{ gx, gy }];
      let sumX = 0; let sumY = 0;
      for (let q = 0; q < queue.length; q++) {
        const cell = queue[q];
        sumX += cell.gx; sumY += cell.gy;
        for (const [dx, dy] of neighbors) {
          const nx = cell.gx + dx; const ny = cell.gy + dy;
          if (nx < 0 || ny < 0 || nx >= grid || ny >= grid) continue;
          const idx = ny * grid + nx;
          if (seen[idx] || !isSolid(layer, nx, ny)) continue;
          seen[idx] = 1;
          queue.push({ gx: nx, gy: ny });
        }
      }
      const cx = Math.round(sumX / queue.length);
      const cy = Math.round(sumY / queue.length);
      let nearest = queue[0]; let nearestD = Infinity;
      for (const cell of queue) {
        const d = (cell.gx - cx) ** 2 + (cell.gy - cy) ** 2;
        if (d < nearestD) { nearestD = d; nearest = cell; }
      }
      if (!best || queue.length > best.size) best = { size: queue.length, cell: nearest };
    }
    return best?.cell || { gx: Math.floor(grid / 2), gy: Math.floor(grid / 2) };
  };

  // Read the live mesh height so the character follows a layer while it
  // collapses instead of colliding against its original baked height.
  const baseY = (i) => layers[i].mesh.position.y + CFG.PLAYER_LIFT;
  const startIndex = 0;
  const findSpawnCell = (layer) => {
    const baked = layer?.spawn;
    return baked && isSolid(layer, baked.gx, baked.gy)
      ? { gx: baked.gx, gy: baked.gy }
      : findLargestIslandCenter(layer);
  };
  const findNextRespawnLayer = (fromLayer) => {
    for (let i = fromLayer + 1; i < layers.length; i++) {
      if (layers[i]?.mask?.includes('1')) return i;
    }
    return 0;
  };
  const spawn = findSpawnCell(layers[startIndex]);

  const group = makeCharacter(charUnit);
  group.visible = false;
  world.scene.add(group);

  const state = {
    layer: startIndex, cx: spawn.gx, cy: spawn.gy,
    grounded: true, jumping: false, walking: false, dead: false, livesLost: 0,
  };
  const velocity = new THREE.Vector3();
  let jumpCooldown = 0;
  let lastFeetY = baseY(startIndex);
  let walkTween = null;
  let jumpTarget = null;
  let jumpRedirectWindow = 0;

  const findLandingLayer = (gx, gy) => {
    if (isSolid(layers[state.layer], gx, gy)) return state.layer;
    const maxRise = (CFG.JUMP_SPEED * CFG.JUMP_SPEED) / (2 * CFG.GRAVITY);
    for (let i = state.layer + 1; i < layers.length; i++) {
      if (!isSolid(layers[i], gx, gy)) continue;
      if (baseY(i) - group.position.y <= maxRise + 0.001) return i;
      break;
    }
    return null;
  };

  function snap() {
    const p = cellToWorld(state.cx, state.cy);
    group.position.set(p.x, baseY(state.layer), p.z);
    lastFeetY = group.position.y;
  }
  snap();

  function jump(dx = 0, dz = 0) {
    if (state.dead) return;
    // A direction pressed after SPACE replaces the in-place jump. This keeps
    // both key orders usable without allowing repeated SPACE presses to
    // create infinite mid-air jumps.
    if (state.jumping && !(dx || dz)) return;
    if (state.jumping && (dx || dz) && jumpRedirectWindow <= 0) return;
    const wasWalking = state.walking && walkTween;
    const baseCx = wasWalking ? walkTween.fromCx : state.cx;
    const baseCy = wasWalking ? walkTween.fromCy : state.cy;
    const jumpCells = (dx || dz) ? CFG.JUMP_CELLS : 0;
    const tx = baseCx + dx * jumpCells;
    const ty = baseCy + dz * jumpCells;
    if (tx < 0 || ty < 0 || tx >= grid || ty >= grid) return;
    if (state.jumping && (dx || dz)) {
      state.jumping = false;
      state.grounded = false;
      jumpRedirectWindow = 0;
    }

    // Jump has priority over walking. Preserve the character's actual
    // interpolated position, cancel the walk, and launch from there.
    if (wasWalking) {
      state.cx = baseCx;
      state.cy = baseCy;
      state.walking = false;
      walkTween = null;
    }
    // Jump input has priority over the walk cadence cooldown.
    jumpCooldown = 0;

    const landingLayer = (dx || dz) ? findLandingLayer(tx, ty) : state.layer;
    state.cx = tx; state.cy = ty;
    const target = (dx || dz)
      ? cellToWorld(tx, ty)
      : { x: group.position.x, z: group.position.z };
    jumpTarget = {
      gx: tx,
      gy: ty,
      x: target.x,
      z: target.z,
      directional: !!(dx || dz),
      landingLayer,
    };
    const targetY = landingLayer == null ? group.position.y : baseY(landingLayer);
    const rise = targetY - group.position.y;
    const discriminant = CFG.JUMP_SPEED ** 2 - 2 * CFG.GRAVITY * rise;
    const flightTime = discriminant >= 0
      ? (CFG.JUMP_SPEED + Math.sqrt(discriminant)) / CFG.GRAVITY
      : (2 * CFG.JUMP_SPEED) / CFG.GRAVITY;
    velocity.set(
      (target.x - group.position.x) / flightTime,
      CFG.JUMP_SPEED,
      (target.z - group.position.z) / flightTime,
    );
    state.jumping = true;
    state.grounded = false;
    // Only an in-place SPACE jump can be redirected by a direction pressed
    // immediately afterward. Once this short chord window expires, all
    // further jump input is rejected until the character lands.
    jumpRedirectWindow = (!dx && !dz && !wasWalking) ? 0.16 : 0;
    jumpCooldown = CFG.JUMP_COOLDOWN;
  }

  // Walking is a short horizontal interpolation on a solid cell. Stepping
  // into empty space transitions directly into the same gravity simulation
  // used by jumping, so falling remains parabolic and physically consistent.
  function move(dx, dz) {
    if (state.jumping || state.walking || jumpCooldown > 0 || state.dead) return;
    const nx = state.cx + dx; const ny = state.cy + dz;
    if (nx < 0 || ny < 0 || nx >= grid || ny >= grid) return;
    const fromCx = state.cx; const fromCy = state.cy;
    state.cx = nx; state.cy = ny;
    const target = cellToWorld(nx, ny);
    const currentLayer = layers[state.layer];
    if (isSolid(currentLayer, nx, ny)) {
      walkTween = {
        elapsed: 0,
        duration: 0.13,
        fromCx,
        fromCy,
        startX: group.position.x,
        startZ: group.position.z,
        endX: target.x,
        endZ: target.z,
      };
      state.walking = true;
      state.grounded = true;
      jumpCooldown = 0.08;
      return;
    }
    velocity.set(
      (target.x - group.position.x) / 0.22,
      0,
      (target.z - group.position.z) / 0.22,
    );
    // A step into empty space is a fall, not a locked jump. Once the target
    // cell is reached, collision must sample the character's actual position
    // so a lower, wider platform can catch the fall.
    jumpTarget = { gx: nx, gy: ny, x: target.x, z: target.z, directional: false };
    jumpRedirectWindow = 0;
    state.jumping = true;
    state.grounded = false;
    lastFeetY = group.position.y;
  }

  function standOn(layerIndex) {
    state.layer = layerIndex;
    state.jumping = false;
    state.grounded = true;
    velocity.set(0, 0, 0);
    jumpTarget = null;
    jumpRedirectWindow = 0;
    group.position.y = baseY(layerIndex);
    lastFeetY = group.position.y;
    hooks.onPlatformChanged?.(layerIndex);
    if (layerIndex < layers.length - 1
      && layers[layerIndex].landed
      && layers[layerIndex].mesh.position.y <= CFG.GROUND_Y + 0.001) {
      loseLife('platform-reached-bottom', layerIndex);
    }
  }

  function respawn(fromLayer = state.layer, reason = 'void') {
    const respawnLayer = findNextRespawnLayer(fromLayer);
    const s = findSpawnCell(layers[respawnLayer]);
    state.layer = respawnLayer;
    state.cx = s.gx; state.cy = s.gy;
    state.dead = false; state.jumping = false; state.walking = false; state.grounded = true;
    walkTween = null;
    jumpTarget = null;
    jumpRedirectWindow = 0;
    velocity.set(0, 0, 0);
    snap();
    hooks.onPlatformChanged?.(respawnLayer);
    hooks.onFell?.({ reason, fromLayer, respawnLayer, livesLost: state.livesLost });
  }

  function loseLife(reason, fromLayer = state.layer) {
    state.livesLost += 1;
    respawn(fromLayer, reason);
  }

  // A falling WIP crushes the player when its underside crosses the
  // character's head while descending. Jumping into an underside remains a
  // normal ceiling bump and is handled by the existing safe head collision.
  function checkMovingPlatformCrush(previousFeetY, currentFeetY) {
    if (velocity.y > 0) return false;
    const previousHeadY = previousFeetY + characterHeight;
    const currentHeadY = currentFeetY + characterHeight;
    const headCell = worldToCell(group.position.x, group.position.z);
    for (let i = state.layer + 1; i < layers.length; i++) {
      const layer = layers[i];
      const currentLayerY = layer.mesh.position.y;
      const previousLayerY = layer.previousY ?? currentLayerY;
      const depth = layer.depth || 0;
      const previousUndersideY = previousLayerY - depth;
      const currentUndersideY = currentLayerY - depth;
      const movingDown = currentUndersideY < previousUndersideY - 0.0001;
      if (movingDown
        && isSolid(layer, headCell.gx, headCell.gy)
        && previousHeadY <= previousUndersideY
        && currentHeadY >= currentUndersideY) {
        loseLife('crushed', state.layer);
        return true;
      }
    }
    return false;
  }

  function update(dt) {
    jumpCooldown = Math.max(0, jumpCooldown - dt);
    jumpRedirectWindow = Math.max(0, jumpRedirectWindow - dt);
    const previousFeetY = group.position.y;
    if (state.walking && walkTween) {
      walkTween.elapsed += dt;
      const raw = Math.min(1, walkTween.elapsed / walkTween.duration);
      const eased = raw * raw * (3 - 2 * raw);
      group.position.x = THREE.MathUtils.lerp(walkTween.startX, walkTween.endX, eased);
      group.position.z = THREE.MathUtils.lerp(walkTween.startZ, walkTween.endZ, eased);
      group.position.y = baseY(state.layer);
      if (checkMovingPlatformCrush(previousFeetY, group.position.y)) return;
      if (raw >= 1) {
        state.walking = false;
        walkTween = null;
        hooks.onPlatformChanged?.(state.layer);
      }
      return;
    }
    if (state.grounded && !state.jumping) {
      group.position.y = baseY(state.layer);
      lastFeetY = group.position.y;
      if (checkMovingPlatformCrush(previousFeetY, group.position.y)) return;
      return;
    }
    if (!state.jumping || state.dead) return;
    lastFeetY = previousFeetY;
    velocity.y -= CFG.GRAVITY * dt;
    group.position.addScaledVector(velocity, dt);
    if (checkMovingPlatformCrush(previousFeetY, group.position.y)) return;
    if (jumpTarget && !jumpTarget.directional) {
      const dxToTarget = jumpTarget.x - group.position.x;
      const dzToTarget = jumpTarget.z - group.position.z;
      if (Math.hypot(dxToTarget, dzToTarget) <= cellW * 0.2) {
        group.position.x = jumpTarget.x;
        group.position.z = jumpTarget.z;
        velocity.x = 0;
        velocity.z = 0;
      }
    }
    const collisionCell = jumpTarget?.directional
      ? jumpTarget
      : worldToCell(group.position.x, group.position.z);

    // Solid platforms also have an underside. If the character's head crosses
    // that underside while rising, stop the upward motion instead of passing
    // through the platform.
    if (velocity.y > 0) {
      const previousHeadY = previousFeetY + characterHeight;
      const currentHeadY = group.position.y + characterHeight;
      const headCell = worldToCell(group.position.x, group.position.z);
      for (let i = state.layer + 1; i < layers.length; i++) {
        const undersideY = layers[i].mesh.position.y - (layers[i].depth || 0);
        // Use the character's live horizontal cell here. A directional jump
        // may be targeting a distant landing cell, but the head can hit an
        // overhead platform before reaching that target.
        if (isSolid(layers[i], headCell.gx, headCell.gy)
          && previousHeadY <= undersideY && currentHeadY >= undersideY) {
          group.position.y = undersideY - characterHeight;
          // A ceiling bump cancels the jump path. Stop horizontal travel and
          // fall back toward the actual cell below instead of continuing to a
          // distant target and missing the originating platform.
          jumpTarget = {
            gx: headCell.gx,
            gy: headCell.gy,
            x: group.position.x,
            z: group.position.z,
            directional: false,
          };
          state.cx = headCell.gx;
          state.cy = headCell.gy;
          velocity.x = 0;
          velocity.z = 0;
          velocity.y = 0;
          jumpRedirectWindow = 0;
          return;
        }
      }
    }
    if (velocity.y <= 0) {
      // A directional jump has a declared landing cell. This intentionally
      // ignores intermediate cells (B) so A -> C can clear B.
      const under = collisionCell;
      const nearTarget = !jumpTarget?.directional
        || Math.hypot(group.position.x - jumpTarget.x, group.position.z - jumpTarget.z) <= cellW * 0.65;
      const firstLandingLayer = jumpTarget?.directional && jumpTarget.landingLayer != null
        ? jumpTarget.landingLayer
        : layers.length - 1;
      const lastLandingLayer = jumpTarget?.directional && jumpTarget.landingLayer != null ? firstLandingLayer : 0;
      for (let i = firstLandingLayer; i >= lastLandingLayer; i--) {
        const y = baseY(i);
        if (nearTarget && isSolid(layers[i], under.gx, under.gy)
          && lastFeetY >= y && group.position.y <= y) {
          state.cx = under.gx;
          state.cy = under.gy;
          standOn(i);
          return;
        }
      }
    }
    if (group.position.y < CFG.FALL_Y) { state.dead = true; loseLife('void'); }
  }

  return {
    group,
    state,
    grid,
    update,
    move,
    jump(dx = 0, dz = 0) { jump(dx, dz); },
    atGoal: () => state.layer === layers.length - 1 && state.grounded,
    show() { group.visible = true; snap(); },
    hide() { group.visible = false; },
    worldPos() { return group.position; },
    onLayerReachedBottom(layerIndex) {
      if (layerIndex >= layers.length - 1
        || state.layer !== layerIndex || state.jumping || state.walking || state.dead) return;
      loseLife('platform-reached-bottom', layerIndex);
    },
  };
}

