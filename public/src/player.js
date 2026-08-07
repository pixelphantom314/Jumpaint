// player.js — grid-based platformer controller with jump and gravity motion.

import * as THREE from 'three';
import { CFG } from './config.js?checkpoint-1';

function makeCharacter(u) {
  const group = new THREE.Group();
  const h = u * 0.9;
  const CHAR_GREEN = 0x2fbf5b; // whole body + head are green…
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(u * 0.5, h, u * 0.5),
    new THREE.MeshBasicMaterial({ color: CHAR_GREEN }),
  );
  body.position.y = h / 2;
  const head = new THREE.Mesh(
    new THREE.BoxGeometry(u * 0.42, u * 0.42, u * 0.42),
    new THREE.MeshBasicMaterial({ color: CHAR_GREEN }),
  );
  head.position.y = h + u * 0.21;
  // …and only the local +Z FRONT carries a white face plate, so which way the
  // character is looking reads instantly (the white face points where it faces).
  const face = new THREE.Mesh(
    new THREE.BoxGeometry(u * 0.34, u * 0.34, u * 0.06),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
  );
  face.position.set(0, h + u * 0.21, u * 0.22);
  // Dark eyes sit on the white face for extra facing clarity.
  const eyeMaterial = new THREE.MeshBasicMaterial({ color: 0x1e2735 });
  const eyeGeometry = new THREE.BoxGeometry(u * 0.07, u * 0.09, u * 0.03);
  const leftEye = new THREE.Mesh(eyeGeometry, eyeMaterial);
  leftEye.position.set(-u * 0.08, h + u * 0.25, u * 0.25);
  const rightEye = new THREE.Mesh(eyeGeometry, eyeMaterial);
  rightEye.position.set(u * 0.08, h + u * 0.25, u * 0.25);
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(u * 0.7, u * 0.7),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35 }),
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.01;
  group.add(shadow, body, head, face, leftEye, rightEye);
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
  let checkpoint = null;
  const findNextRespawnLayer = (fromLayer, reason = 'void') => {
    const current = layers[fromLayer];
    const currentY = current?.mesh?.position.y ?? Infinity;
    const currentIsActive = current?.mask?.includes('1')
      && !current?.landed
      && currentY > CFG.GROUND_Y + 0.001;

    if (reason !== 'platform-reached-bottom') {
      // Once a checkpoint exists, ordinary falls and crushes return to its
      // saved active platform. Before the first checkpoint this is equivalent
      // to the original rule: respawn on the platform where the character was
      // standing, provided that platform is still active.
      const checkpointLayer = checkpoint?.layer;
      const checkpointPlatform = layers[checkpointLayer];
      const checkpointIsActive = checkpointPlatform?.mask?.includes('1')
        && !checkpointPlatform?.landed
        && (checkpointPlatform.mesh?.position.y ?? Infinity) > CFG.GROUND_Y + 0.001;
      if (checkpointIsActive) return checkpointLayer;
      if (currentIsActive) return fromLayer;
    }

    // When the current platform reaches the canvas bottom it becomes
    // inactive. Choose the lowest remaining active solid platform, regardless
    // of array index: this is the next playable platform x+1.
    const active = layers
      .map((layer, index) => ({
        index,
        y: layer?.mesh?.position.y ?? Infinity,
        solid: layer?.mask?.includes('1'),
        landed: !!layer?.landed,
      }))
      .filter(({ index, y, solid, landed }) => index !== fromLayer
        && solid
        && !landed
        && y > CFG.GROUND_Y + 0.001)
      .sort((a, b) => a.y - b.y);
    return active[0]?.index ?? 0;
  };
  const spawn = findSpawnCell(layers[startIndex]);

  const group = makeCharacter(charUnit);
  group.visible = false;
  world.scene.add(group);

  const state = {
    layer: startIndex, cx: spawn.gx, cy: spawn.gy,
    grounded: true, jumping: false, walking: false, dead: false,
    lives: CFG.MAX_LIVES, maxLives: CFG.MAX_LIVES, livesLost: 0,
    facing: { x: 0, z: -1 },
    momentumCells: 0,
  };
  checkpoint = { layer: startIndex, gx: spawn.gx, gy: spawn.gy };
  const velocity = new THREE.Vector3();
  let jumpCooldown = 0;
  let lastFeetY = baseY(startIndex);
  let walkTween = null;
  let jumpTarget = null;
  let jumpRedirectWindow = 0;
  let movementIntent = { x: 0, z: 0 };
  let momentumDirection = null;

  const setFacing = (dx, dz) => {
    if (!(dx || dz)) return;
    const length = Math.hypot(dx, dz) || 1;
    state.facing.x = dx / length;
    state.facing.z = dz / length;
    group.rotation.y = Math.atan2(state.facing.x, state.facing.z);
  };
  setFacing(state.facing.x, state.facing.z);

  const resetMomentum = () => {
    state.momentumCells = 0;
    momentumDirection = null;
  };

  function setMovementIntent(dx = 0, dz = 0) {
    if (!(dx || dz)) {
      movementIntent = { x: 0, z: 0 };
      resetMomentum();
      return;
    }
    setFacing(dx, dz);
    const sameDirection = momentumDirection
      && momentumDirection.x === dx && momentumDirection.z === dz;
    if (!sameDirection) state.momentumCells = 0;
    movementIntent = { x: dx, z: dz };
    momentumDirection = { x: dx, z: dz };
  }

  const landingCandidates = (gx, gy) => layers
    .map((layer, index) => ({ index, y: baseY(index) }))
    .filter(({ index }) => index !== state.layer && isSolid(layers[index], gx, gy))
    // Physical height, not array order, determines which solid surface is hit.
    .sort((a, b) => b.y - a.y);

  const findLandingLayer = (gx, gy, jumpSpeed = CFG.JUMP_SPEED) => {
    const maxRise = (jumpSpeed * jumpSpeed) / (2 * CFG.GRAVITY);
    // A target cell can be solid on several overlapping layers. Prefer the
    // highest reachable platform; otherwise a smaller upper island sitting on
    // the large layer-0 island can never become the jump's landing surface.
    const reachableAbove = landingCandidates(gx, gy)
      .filter(({ y }) => y > group.position.y + 0.001
        && y - group.position.y <= maxRise + 0.001);
    if (reachableAbove.length) return reachableAbove[0].index;
    if (isSolid(layers[state.layer], gx, gy)) return state.layer;
    return landingCandidates(gx, gy)
      .find(({ y }) => y - group.position.y <= maxRise + 0.001)?.index ?? null;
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
    if (dx || dz) setMovementIntent(dx, dz);
    const jumpMomentum = (dx || dz) ? state.momentumCells : 0;
    // Momentum is deliberately uncapped while we tune the movement model:
    // every completed, continuous grounded cell contributes one cell of
    // horizontal jump displacement in the chosen direction.
    const jumpCells = (dx || dz)
      ? CFG.JUMP_BASE_CELLS + jumpMomentum * CFG.JUMP_CELLS_PER_MOMENTUM
      : 0;
    const tx = baseCx + dx * jumpCells;
    const ty = baseCy + dz * jumpCells;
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

    // Use the same 1:1 momentum rule vertically. JUMP_SPEED defines the
    // no-run-up apex; every banked run-up cell adds one grid cell of height.
    // Convert the requested height back into a launch speed so the existing
    // ballistic solver and platform landing tests remain physically correct.
    const baseJumpHeight = (CFG.JUMP_SPEED ** 2) / (2 * CFG.GRAVITY);
    const jumpHeight = baseJumpHeight
      + jumpMomentum * CFG.JUMP_HEIGHT_CELLS_PER_MOMENTUM * cellW;
    const jumpSpeed = Math.sqrt(2 * CFG.GRAVITY * jumpHeight);
    const landingLayer = (dx || dz) ? findLandingLayer(tx, ty, jumpSpeed) : state.layer;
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
    const discriminant = jumpSpeed ** 2 - 2 * CFG.GRAVITY * rise;
    const flightTime = discriminant >= 0
      ? (jumpSpeed + Math.sqrt(discriminant)) / CFG.GRAVITY
      : (2 * jumpSpeed) / CFG.GRAVITY;
    velocity.set(
      (target.x - group.position.x) / flightTime,
      jumpSpeed,
      (target.z - group.position.z) / flightTime,
    );
    resetMomentum();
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
    setMovementIntent(dx, dz);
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
        dx,
        dz,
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
    resetMomentum();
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
    resetMomentum();
    group.position.y = baseY(layerIndex);
    lastFeetY = group.position.y;
    hooks.onPlatformChanged?.(layerIndex);
    hooks.onLanded?.(layerIndex);
    if (layerIndex < layers.length - 1
      && layers[layerIndex].landed
      && layers[layerIndex].mesh.position.y <= CFG.GROUND_Y + 0.001) {
      loseLife('platform-reached-bottom', layerIndex);
    }
  }

  function respawn(fromLayer = state.layer, reason = 'void') {
    const respawnLayer = findNextRespawnLayer(fromLayer, reason);
    const s = checkpoint?.layer === respawnLayer
      ? { gx: checkpoint.gx, gy: checkpoint.gy }
      : findSpawnCell(layers[respawnLayer]);
    state.layer = respawnLayer;
    state.cx = s.gx; state.cy = s.gy;
    state.dead = false; state.jumping = false; state.walking = false; state.grounded = true;
    walkTween = null;
    jumpTarget = null;
    jumpRedirectWindow = 0;
    resetMomentum();
    movementIntent = { x: 0, z: 0 };
    velocity.set(0, 0, 0);
    snap();
    hooks.onPlatformChanged?.(respawnLayer);
    hooks.onFell?.({
      reason,
      fromLayer,
      respawnLayer,
      livesLost: state.livesLost,
      lives: state.lives,
      maxLives: state.maxLives,
    });
  }

  function loseLife(reason, fromLayer = state.layer) {
    state.lives = Math.max(0, state.lives - 1);
    state.livesLost += 1;
    respawn(fromLayer, reason);
  }

  const borderHalf = CFG.PLANE_W / 2 + CFG.LEVEL_BORDER_CELLS * cellW;
  const characterHalf = charUnit * 0.25;
  function checkLevelBorder() {
    const outside = group.position.x < -borderHalf - characterHalf
      || group.position.x > borderHalf + characterHalf
      || group.position.z < -borderHalf - characterHalf
      || group.position.z > borderHalf + characterHalf;
    if (!outside) return false;
    state.dead = true;
    loseLife('level-border');
    return true;
  }

  // A falling WIP crushes the player when its underside crosses the
  // character's head while descending. Jumping into an underside remains a
  // normal ceiling bump and is handled by the existing safe head collision.
  function checkMovingPlatformCrush(previousFeetY, currentFeetY) {
    if (velocity.y > 0) return false;
    const previousHeadY = previousFeetY + characterHeight;
    const currentHeadY = currentFeetY + characterHeight;
    const headCell = worldToCell(group.position.x, group.position.z);
    for (let i = 0; i < layers.length; i++) {
      if (i === state.layer) continue;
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
        const completedSameDirection = movementIntent.x === walkTween.dx
          && movementIntent.z === walkTween.dz;
        if (completedSameDirection) {
          // Keep banking run-up cells without a cap for this tuning pass.
          state.momentumCells += 1;
        } else {
          resetMomentum();
        }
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
    if (checkLevelBorder()) return;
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
      for (let i = 0; i < layers.length; i++) {
        if (i === state.layer) continue;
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
            // After an underside hit, fall back onto the platform the
            // character launched from when that cell is solid.
            landingLayer: state.layer,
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
      const surfaces = jumpTarget?.landingLayer != null
        ? [{ index: jumpTarget.landingLayer, y: baseY(jumpTarget.landingLayer) }]
        : landingCandidates(under.gx, under.gy);
      for (const surface of surfaces) {
        const i = surface.index;
        const y = surface.y;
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
    setMovementIntent,
    jump(dx = 0, dz = 0) { jump(dx, dz); },
    atGoal: (goalLayer = layers.length - 1) => state.layer === goalLayer && state.grounded,
    show() { group.visible = true; snap(); },
    hide() { group.visible = false; },
    worldPos() { return group.position; },
    facing() { return { x: state.facing.x, z: state.facing.z }; },
    onLayerReachedBottom(layerIndex) {
      if (layerIndex >= layers.length - 1
        || state.layer !== layerIndex || state.jumping || state.walking || state.dead) return;
      loseLife('platform-reached-bottom', layerIndex);
    },
    onLayerInserted(insertIndex) {
      // A newly drawn layer is inserted into the z-ordered array. Keep the
      // player attached to the same original WIP if it was at/above it.
      if (checkpoint && checkpoint.layer >= insertIndex) checkpoint.layer += 1;
      if (state.layer < insertIndex) return;
      state.layer += 1;
      group.position.y = baseY(state.layer);
      lastFeetY = group.position.y;
    },
    getCell() { return { gx: state.cx, gy: state.cy }; },
    // Center cell of a platform's largest island — where a checkpoint respawn
    // should land (a stable, reachable spot vs. the exact landing cell).
    platformCenterCell(layerIndex) { return findLargestIslandCenter(layers[layerIndex]); },
    setCheckpoint(layerIndex, gx = state.cx, gy = state.cy) {
      checkpoint = { layer: layerIndex, gx, gy };
    },
    reset(layerIndex = startIndex, gx = state.cx, gy = state.cy) {
      state.layer = layerIndex;
      state.cx = gx;
      state.cy = gy;
      state.grounded = true;
      state.jumping = false;
      state.walking = false;
      state.dead = false;
      state.momentumCells = 0;
      state.lives = state.maxLives;
      state.livesLost = 0;
      state.facing.x = 0;
      state.facing.z = -1;
      group.rotation.y = 0;
      velocity.set(0, 0, 0);
      jumpCooldown = 0;
      walkTween = null;
      jumpTarget = null;
      jumpRedirectWindow = 0;
      movementIntent = { x: 0, z: 0 };
      momentumDirection = null;
      snap();
      checkpoint = { layer: layerIndex, gx, gy };
    },
    restoreLives() {
      state.lives = state.maxLives;
    },
  };
}
