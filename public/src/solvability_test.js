// solvability_test.js — capped OPTIMAL-path solver for Solvability_Test Mode.
//
// Unlike solvability.js (greedy "skip to first reachable layer", uncapped),
// this models the two constraints that actually gate a humane platformer:
//   1. horizontal jump cap  (JUMP_MAX_CELLS / MOMENTUM_MAX_CELLS)
//   2. vertical-rise gate    (ballistic apex from run-up momentum)
// and runs a real shortest-path search over island nodes across ALL layers.
//
// It returns the optimal jump-only path (for visualization) plus a first-order
// tuning model: forced ink gaps, min bridge pixels, and suggested lives.
// Pixel/lives figures are labelled first-order — tune them with the sliders.

const DIRECTIONS = [
  { x: 1, y: 0 }, { x: -1, y: 0 },
  { x: 0, y: 1 }, { x: 0, y: -1 },
];

function solidAt(mask, grid, x, y) {
  return x >= 0 && y >= 0 && x < grid && y < grid && mask?.[y * grid + x] === '1';
}

// 4-connected island decomposition of one layer's mask.
function buildIslands(mask, grid) {
  const ids = new Int32Array(grid * grid).fill(-1);
  const islands = [];
  const queue = [];
  for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
    const start = y * grid + x;
    if (ids[start] !== -1 || !solidAt(mask, grid, x, y)) continue;
    const id = islands.length;
    const cells = [];
    queue.length = 0; queue.push(start); ids[start] = id;
    for (let head = 0; head < queue.length; head++) {
      const cell = queue[head]; cells.push(cell);
      const cx = cell % grid; const cy = (cell / grid) | 0;
      for (const d of DIRECTIONS) {
        const nx = cx + d.x; const ny = cy + d.y;
        if (nx < 0 || ny < 0 || nx >= grid || ny >= grid) continue;
        const next = ny * grid + nx;
        if (ids[next] !== -1 || !solidAt(mask, grid, nx, ny)) continue;
        ids[next] = id; queue.push(next);
      }
    }
    islands.push({ id, size: cells.length, cells });
  }
  return { ids, islands };
}

function runUpCells(mask, grid, x, y, direction, cap) {
  let count = 0;
  let px = x - direction.x; let py = y - direction.y;
  while (solidAt(mask, grid, px, py) && count < cap) {
    count += 1; px -= direction.x; py -= direction.y;
  }
  return count;
}

function spawnIslandId(layer, grid) {
  const spawn = layer.raw.spawn;
  if (spawn && solidAt(layer.mask, grid, spawn.gx, spawn.gy)) {
    return layer.ids[spawn.gy * grid + spawn.gx];
  }
  return layer.islands.slice().sort((a, b) => b.size - a.size)[0]?.id ?? -1;
}

// Build every feasible capped jump edge between island nodes across all layers.
// Node key = `${layerIndex}:${islandId}`. Edges progress by increasing world Y
// (layer index), matching the spawn-to-final solvability convention.
function buildJumpGraph(layers, grid, opts) {
  const { jumpMaxCells, momentumMaxCells, baseJumpCells, baseRise, heightPerMomentum, cellW } = opts;
  // Per-cell list of layer indices whose mask is solid there — makes landing
  // lookups O(layers-at-cell) instead of O(all layers).
  const solidLayersAt = Array.from({ length: grid * grid }, () => []);
  layers.forEach((layer) => {
    for (let c = 0; c < grid * grid; c++) if (layer.mask[c] === '1') solidLayersAt[c].push(layer.index);
  });

  const edges = new Map(); // fromKey -> Map(toKey -> best edge)
  const addEdge = (edge) => {
    const fromKey = `${edge.fromLayer}:${edge.fromIsland}`;
    const toKey = `${edge.toLayer}:${edge.toIsland}`;
    if (!edges.has(fromKey)) edges.set(fromKey, new Map());
    const bucket = edges.get(fromKey);
    const prev = bucket.get(toKey);
    if (!prev || edge.distance < prev.distance) bucket.set(toKey, edge);
  };

  for (const source of layers) {
    for (const island of source.islands) {
      for (const encoded of island.cells) {
        const sx = encoded % grid; const sy = (encoded / grid) | 0;
        for (const direction of DIRECTIONS) {
          const runUp = runUpCells(source.mask, grid, sx, sy, direction, momentumMaxCells);
          const maxDistance = Math.min(jumpMaxCells, baseJumpCells + runUp);
          // Min distance 1: a rising jump must travel horizontally to arc onto a
          // platform's TOP. A straight-up (distance 0) jump hits the underside
          // (the character's head), so it can never land on a cell directly above.
          for (let distance = Math.max(1, baseJumpCells); distance <= maxDistance; distance++) {
            const tx = sx + direction.x * distance;
            const ty = sy + direction.y * distance;
            if (tx < 0 || ty < 0 || tx >= grid || ty >= grid) break;
            const landCell = ty * grid + tx;
            const candidates = solidLayersAt[landCell];
            if (!candidates.length) continue;
            // Distance and height are LOCKED to the same momentum in the game
            // (jumpCells = 1 + momentum sets both), so the apex reachable by a
            // jump that LANDS at this distance is fixed — no borrowing height
            // from spare run-up.
            const apex = baseRise + (distance - baseJumpCells) * heightPerMomentum * cellW;
            for (const targetIndex of candidates) {
              if (targetIndex <= source.index) continue; // progress upward only
              // adjacentOnly models the real climb: one layer at a time as the
              // collapse brings layer i+1 within reach. Skipping layers is not
              // generally survivable, so it is excluded from the base model.
              if (opts.adjacentOnly && targetIndex !== source.index + 1) continue;
              const target = layers[targetIndex];
              const rise = Math.max(0, target.y - source.y);
              if (!opts.ignoreRise && rise > apex + 1e-6) continue;
              addEdge({
                fromLayer: source.index, fromIsland: island.id,
                toLayer: target.index, toIsland: target.ids[landCell],
                source: { gx: sx, gy: sy }, target: { gx: tx, gy: ty },
                distance, momentum: distance - baseJumpCells, rise,
              });
            }
          }
        }
      }
    }
  }
  return edges;
}

// Dijkstra minimizing total jump distance (proxy for "least risky / tightest"
// route). Returns the optimal path of edges to the best final-layer island.
function shortestPath(edges, startKey, goalLayer) {
  const dist = new Map([[startKey, 0]]);
  const prev = new Map();
  const visited = new Set();
  const pending = new Set([startKey]);
  let bestGoal = null;
  while (pending.size) {
    let uKey = null; let uDist = Infinity;
    for (const key of pending) { const d = dist.get(key); if (d < uDist) { uDist = d; uKey = key; } }
    pending.delete(uKey); visited.add(uKey);
    if (Number(uKey.split(':')[0]) === goalLayer) { bestGoal = uKey; break; }
    const bucket = edges.get(uKey);
    if (!bucket) continue;
    for (const [vKey, edge] of bucket) {
      if (visited.has(vKey)) continue;
      const nd = uDist + edge.distance;
      if (nd < (dist.get(vKey) ?? Infinity)) {
        dist.set(vKey, nd); prev.set(vKey, { key: uKey, edge }); pending.add(vKey);
      }
    }
  }
  if (!bestGoal) return null;
  const chain = [];
  let cur = bestGoal;
  while (prev.has(cur)) { const { key, edge } = prev.get(cur); chain.unshift(edge); cur = key; }
  return { chain, totalDistance: dist.get(bestGoal) };
}

// Reachable set from start via jump edges (BFS), for gap detection.
function reachableLayers(edges, startKey) {
  const seen = new Set([startKey]);
  const stack = [startKey];
  const layerSet = new Set();
  const islandMap = new Map(); // layer -> Set(islandId)
  const note = (key) => {
    const [l, i] = key.split(':').map(Number);
    layerSet.add(l);
    if (!islandMap.has(l)) islandMap.set(l, new Set());
    islandMap.get(l).add(i);
  };
  note(startKey);
  while (stack.length) {
    const key = stack.pop();
    const bucket = edges.get(key);
    if (!bucket) continue;
    for (const vKey of bucket.keys()) if (!seen.has(vKey)) {
      seen.add(vKey); stack.push(vKey); note(vKey);
    }
  }
  return { reachedKeys: seen, reachedLayers: layerSet, reachedIslands: islandMap };
}

// Best-effort jump toward a still-unreachable target layer: the launch cell on
// the reachable frontier from which a maximal capped jump lands CLOSEST to the
// target platform along a cardinal ray. Reports how many cells short it falls —
// i.e. how long a drawn bridge would have to be. Purely a simulation; it never
// claims the target is reached.
function computeBestApproach(source, target, sourceIslandIds, grid, opts) {
  const { baseJumpCells, momentumMaxCells, jumpMaxCells, baseRise, heightPerMomentum, cellW } = opts;
  const rise = Math.max(0, target.y - source.y);
  const targetCells = target.islands.flatMap((isl) => isl.cells).map((c) => ({ x: c % grid, y: (c / grid) | 0 }));
  if (!targetCells.length) return null;
  const nearestTarget = (x, y) => {
    let cell = null; let dist = Infinity;
    for (const tc of targetCells) { const m = Math.abs(tc.x - x) + Math.abs(tc.y - y); if (m < dist) { dist = m; cell = tc; } }
    return { cell, dist };
  };

  // Search every frontier cell × cardinal direction. For each, simulate the
  // maximal capped jump and measure how close its LANDING gets to the platform.
  // Launch cell, direction AND landing all come from this single choice, so the
  // marked closest cell and the drawn parabola are always consistent (fixes the
  // earlier mismatch where the launch was Manhattan-picked but the jump fired
  // along a separately-chosen axis).
  let best = null;
  for (const sid of sourceIslandIds) {
    const island = source.islands[sid];
    if (!island) continue;
    for (const encoded of island.cells) {
      const sx = encoded % grid; const sy = (encoded / grid) | 0;
      for (const d of DIRECTIONS) {
        const momentum = runUpCells(source.mask, grid, sx, sy, d, momentumMaxCells);
        const maxRise = baseRise + momentum * heightPerMomentum * cellW;
        const riseOK = rise <= maxRise + 1e-6;
        const maxJump = Math.min(jumpMaxCells, baseJumpCells + momentum);
        const lx = sx + d.x * maxJump;
        const ly = sy + d.y * maxJump;
        const near = nearestTarget(lx, ly);
        if (!best || near.dist < best.near.dist || (near.dist === best.near.dist && maxJump < best.maxJump)) {
          best = { sx, sy, d, momentum, maxJump, riseOK, lx, ly, near };
        }
      }
    }
  }
  if (!best) return null;

  const inBounds = best.lx >= 0 && best.ly >= 0 && best.lx < grid && best.ly < grid;
  let landsOn = !inBounds ? 'void'
    : target.mask[best.ly * grid + best.lx] === '1' ? 'target'
      : source.mask[best.ly * grid + best.lx] === '1' ? 'source' : 'void';
  // A cell solid on the target layer is only a real landing if the jump can
  // actually clear the rise; otherwise the character can't gain the height.
  if (landsOn === 'target' && !best.riseOK) landsOn = 'void';

  const launch = { gx: best.sx, gy: best.sy };
  const tgt = { gx: best.near.cell.x, gy: best.near.cell.y };
  // Aligned = the jump ray runs through the nearest platform cell (same row for
  // a horizontal jump, same column for a vertical one).
  const aligned = best.d.x !== 0 ? tgt.gy === launch.gy : tgt.gx === launch.gx;
  return {
    launch,
    dir: best.d,
    target: tgt,
    gap: Math.abs(tgt.gx - launch.gx) + Math.abs(tgt.gy - launch.gy),
    residual: best.near.dist, // cells from the LANDING to the nearest platform cell
    aligned,
    riseOK: best.riseOK,
    rise,
    sim: {
      dir: best.d, momentum: best.momentum, maxJump: best.maxJump,
      landing: { gx: best.lx, gy: best.ly }, inBounds, landsOn,
      apexAbove: baseRise + best.momentum * heightPerMomentum * cellW,
    },
  };
}

// Shortest successful jump from any cell of the source islands onto the target
// layer, under the caps + rise gate. Null when no jump connects them.
function findSuccessfulJump(source, target, sourceIslandIds, grid, opts) {
  const { baseJumpCells, momentumMaxCells, jumpMaxCells, baseRise, heightPerMomentum, cellW } = opts;
  const rise = Math.max(0, target.y - source.y);
  let best = null;
  for (const sid of sourceIslandIds) {
    const island = source.islands[sid];
    if (!island) continue;
    for (const encoded of island.cells) {
      const sx = encoded % grid; const sy = (encoded / grid) | 0;
      for (const d of DIRECTIONS) {
        const runUp = runUpCells(source.mask, grid, sx, sy, d, momentumMaxCells);
        const maxJump = Math.min(jumpMaxCells, baseJumpCells + runUp);
        for (let dist = Math.max(1, baseJumpCells); dist <= maxJump; dist++) {
          const tx = sx + d.x * dist; const ty = sy + d.y * dist;
          if (tx < 0 || ty < 0 || tx >= grid || ty >= grid) break;
          // Momentum = dist-1 sets BOTH distance and height (game-locked), so
          // the apex a landing at this distance reaches is fixed.
          const momentum = dist - baseJumpCells;
          const apex = baseRise + momentum * heightPerMomentum * cellW;
          if (rise > apex + 1e-6) continue;            // this distance can't gain the height
          if (target.mask[ty * grid + tx] !== '1') continue;
          if (!best || dist < best.distance) {
            best = { source: { gx: sx, gy: sy }, target: { gx: tx, gy: ty }, dir: { x: d.x, y: d.y }, distance: dist, momentum, rise, apex };
          }
          break;
        }
      }
    }
  }
  return best;
}

// Per-layer transition analysis for the "scrub between layers" bar: standing on
// layer `fromLayer`, can the character reach the next layer? Returns a
// successful jump, or the best-approach simulation when it can't.
export function analyzeTransition(world, config, caps = {}, fromLayer = 0) {
  const rawLayers = world.layers || world.islands || [];
  const grid = rawLayers[0]?.grid || config.GRID_N;
  const cellW = config.PLANE_W / grid;
  const baseRise = (config.JUMP_SPEED ** 2) / (2 * config.GRAVITY);
  const opts = {
    jumpMaxCells: caps.jumpMaxCells ?? config.JUMP_MAX_CELLS,
    momentumMaxCells: caps.momentumMaxCells ?? config.MOMENTUM_MAX_CELLS,
    baseJumpCells: config.JUMP_BASE_CELLS,
    baseRise, heightPerMomentum: config.JUMP_HEIGHT_CELLS_PER_MOMENTUM, cellW,
  };
  const layerY = (i) => rawLayers[i]?.mesh?.position.y ?? config.GROUND_Y + (i + 1) * config.LAYER_GAP;
  const buildLayer = (i) => ({ index: i, mask: rawLayers[i].mask || '', y: layerY(i), ...buildIslands(rawLayers[i].mask || '', grid) });

  if (fromLayer < 0 || fromLayer >= rawLayers.length - 1) return { fromLayer, toLayer: null, isLast: true };
  const source = buildLayer(fromLayer);
  const sourceIslandIds = source.islands.map((isl) => isl.id);
  if (!sourceIslandIds.length) return { fromLayer, toLayer: null, empty: true };

  // Adjacent-only: strictly test the next layer up.
  if (caps.adjacentOnly) {
    const toIndex = fromLayer + 1;
    const target = buildLayer(toIndex);
    const hop = findSuccessfulJump(source, target, sourceIslandIds, grid, opts);
    if (hop) return { fromLayer, toLayer: toIndex, success: true, hop };
    return { fromLayer, toLayer: toIndex, success: false, bestApproach: computeBestApproach(source, target, sourceIslandIds, grid, opts) };
  }

  // Skips allowed: scan higher solid layers for the FIRST reachable one, so a
  // jump that clears a blocked layer (e.g. 2 → 4) is surfaced. Bounded by the
  // height a full run-up on this platform can gain.
  const maxRisePossible = opts.baseRise + grid * opts.heightPerMomentum * opts.cellW;
  let firstSolid = -1;
  for (let j = fromLayer + 1; j < rawLayers.length; j++) {
    if (!(rawLayers[j].mask || '').includes('1')) continue;
    if (firstSolid < 0) firstSolid = j;
    if (layerY(j) - source.y > maxRisePossible + 1e-6) break;
    const hop = findSuccessfulJump(source, buildLayer(j), sourceIslandIds, grid, opts);
    if (hop) return { fromLayer, toLayer: j, success: true, hop, skipped: j - fromLayer - 1 };
  }
  if (firstSolid < 0) return { fromLayer, toLayer: null, isLast: true };
  const target = buildLayer(firstSolid);
  return { fromLayer, toLayer: firstSolid, success: false, bestApproach: computeBestApproach(source, target, sourceIslandIds, grid, opts) };
}

export function analyzeSolvability(world, config, caps = {}) {
  const rawLayers = world.layers || world.islands || [];
  const grid = rawLayers[0]?.grid || config.GRID_N;
  const cellW = config.PLANE_W / grid;
  const baseRise = (config.JUMP_SPEED ** 2) / (2 * config.GRAVITY);
  const jumpMaxCells = caps.jumpMaxCells ?? config.JUMP_MAX_CELLS;
  const momentumMaxCells = caps.momentumMaxCells ?? config.MOMENTUM_MAX_CELLS;

  const layers = rawLayers.map((raw, index) => {
    const mask = raw.mask || '';
    return {
      index, raw, mask,
      y: raw.mesh?.position.y ?? config.GROUND_Y + (index + 1) * config.LAYER_GAP,
      ...buildIslands(mask, grid),
    };
  });
  const opts = {
    jumpMaxCells, momentumMaxCells,
    baseJumpCells: config.JUMP_BASE_CELLS,
    baseRise, heightPerMomentum: config.JUMP_HEIGHT_CELLS_PER_MOMENTUM, cellW,
    ignoreRise: !!caps.ignoreRise,
    adjacentOnly: !!caps.adjacentOnly,
  };

  const start = layers[0];
  const startIsland = start ? spawnIslandId(start, grid) : -1;
  const goalLayer = layers.length - 1;
  const issues = [];
  if (!start || startIsland < 0) issues.push('Layer 0 has no valid starting island.');

  const edges = startIsland >= 0 ? buildJumpGraph(layers, grid, opts) : new Map();
  const startKey = `0:${startIsland}`;
  const path = startIsland >= 0 ? shortestPath(edges, startKey, goalLayer) : null;
  const { reachedLayers, reachedIslands } = startIsland >= 0
    ? reachableLayers(edges, startKey)
    : { reachedLayers: new Set(), reachedIslands: new Map() };

  // Best-jump simulation: when a layer is unreachable, how close can the
  // character get to the next platform, and how many cells short does it fall?
  let bestApproach = null;
  let blocked = null;
  if (startIsland >= 0 && !reachedLayers.has(goalLayer) && reachedLayers.size) {
    const sourceIndex = Math.max(...reachedLayers);
    const target = layers.find((l) => l.index > sourceIndex && l.islands.length > 0);
    if (target) {
      const srcIds = [...(reachedIslands.get(sourceIndex) || [])];
      bestApproach = computeBestApproach(layers[sourceIndex], target, srcIds, grid, opts);
      blocked = { from: sourceIndex, to: target.index };
    }
  }

  // Forced ink gaps: layers with solid islands that the jump graph cannot enter.
  // Each is a candidate that needs a drawn bridge → one ink charge.
  const solidLayerIndices = layers.filter((l) => l.islands.length > 0).map((l) => l.index);
  const unreachedSolid = solidLayerIndices.filter((i) => !reachedLayers.has(i));

  // First-order min bridge pixels: for each unreached solid layer, the shortest
  // Manhattan gap from any reached-layer island cell to that layer's nearest
  // island cell, minus what a single capped jump already covers. Cells beyond
  // one jump must be drawn.
  const reachedCells = [];
  layers.forEach((l) => { if (reachedLayers.has(l.index)) for (const isl of l.islands) for (const c of isl.cells) reachedCells.push({ gx: c % grid, gy: (c / grid) | 0 }); });
  const bridgeEstimate = (layer) => {
    let best = Infinity;
    for (const isl of layer.islands) for (const c of isl.cells) {
      const tx = c % grid; const ty = (c / grid) | 0;
      for (const r of reachedCells) {
        const gap = Math.abs(tx - r.gx) + Math.abs(ty - r.gy);
        if (gap < best) best = gap;
      }
    }
    if (!Number.isFinite(best)) return 0;
    // Two capped jumps (onto the bridge, off the bridge) span 2*jumpMaxCells for
    // free; the remainder is drawn cells (min one-wide line).
    return Math.max(0, best - 2 * jumpMaxCells);
  };
  const inkGaps = unreachedSolid.map((i) => ({ layer: i, wip: layers[i].raw.index ?? i, bridgePixels: bridgeEstimate(layers[i]) }));

  const solvedByJumps = !!path && path.chain.length > 0;
  const finalReached = reachedLayers.has(goalLayer);

  // ---- first-order tuning suggestions ----
  const hops = path?.chain.length ?? 0;
  const inkCharges = inkGaps.length; // one drawn bridge per unreachable solid layer
  const bridgePixelsMax = inkGaps.reduce((m, g) => Math.max(m, g.bridgePixels), 0);
  // Lives model: every hop is one death opportunity; scale by a retry factor and
  // add headroom for ink-bridge segments. First-order — adjust with playtesting.
  const RETRY_FACTOR = 0.35;
  const suggestedLives = Math.max(3, Math.ceil((hops + inkCharges) * RETRY_FACTOR));

  const distances = path ? path.chain.map((e) => e.distance) : [];
  const sorted = [...distances].sort((a, b) => a - b);
  const percentile = (p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p / 100 * sorted.length))] : 0;

  return {
    grid,
    caps: { jumpMaxCells, momentumMaxCells },
    layers: layers.length,
    solidLayers: solidLayerIndices.length,
    startIsland,
    goalLayer,
    finalReached,
    valid: finalReached && issues.length === 0,
    solvedByJumps,
    path: path ? path.chain : [],
    totalDistance: path?.totalDistance ?? 0,
    hops,
    distanceStats: distances.length
      ? { min: sorted[0], p50: percentile(50), p90: percentile(90), max: sorted[sorted.length - 1] }
      : null,
    reachedLayerCount: reachedLayers.size,
    bestApproach,
    blocked,
    inkGaps,
    tuning: {
      inkCharges,
      bridgePixelsMax,
      suggestedLives,
      note: 'inkCharges & lives are first-order; refine with playtesting and the sliders.',
    },
    issues,
    // Convert a path edge's cells to layer/grid coords for the caller to render.
    cellToLayer: layers.map((l) => ({ index: l.index, y: l.y })),
  };
}
