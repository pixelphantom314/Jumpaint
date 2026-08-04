// solvability.js — conservative, explainable world-solvability analysis.
//
// An island is a 4-connected component of solid cells on one layer. The
// validator follows reachable islands from layer 0 to the final layer and
// checks whether a straight directional jump can connect each step using the
// currently uncapped 1:1 momentum rules. A blocked intermediate layer is kept
// in the visual stack and reported as optional while the validator searches
// for the next reachable layer.

const DIRECTIONS = [
  { x: 1, y: 0 }, { x: -1, y: 0 },
  { x: 0, y: 1 }, { x: 0, y: -1 },
];

function solidAt(mask, grid, x, y) {
  return x >= 0 && y >= 0 && x < grid && y < grid
    && mask?.[y * grid + x] === '1';
}

function buildIslandIndex(mask, grid) {
  const ids = new Int32Array(grid * grid);
  ids.fill(-1);
  const islands = [];
  const queue = [];

  for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
    const start = y * grid + x;
    if (ids[start] !== -1 || !solidAt(mask, grid, x, y)) continue;
    const id = islands.length;
    const cells = [];
    queue.length = 0;
    queue.push(start);
    ids[start] = id;
    for (let head = 0; head < queue.length; head++) {
      const cell = queue[head];
      cells.push(cell);
      const cx = cell % grid;
      const cy = Math.floor(cell / grid);
      for (const direction of DIRECTIONS) {
        const nx = cx + direction.x;
        const ny = cy + direction.y;
        if (nx < 0 || ny < 0 || nx >= grid || ny >= grid) continue;
        const next = ny * grid + nx;
        if (ids[next] !== -1 || !solidAt(mask, grid, nx, ny)) continue;
        ids[next] = id;
        queue.push(next);
      }
    }
    islands.push({ id, size: cells.length, cells });
  }
  return { ids, islands };
}

function spawnIslandId(layerInfo, grid) {
  const spawn = layerInfo.layer.spawn;
  if (spawn && solidAt(layerInfo.mask, grid, spawn.gx, spawn.gy)) {
    return layerInfo.ids[spawn.gy * grid + spawn.gx];
  }
  return layerInfo.islands
    .slice()
    .sort((a, b) => b.size - a.size)[0]?.id ?? -1;
}

function runUpCells(mask, grid, x, y, direction) {
  // Momentum is built by walking toward the eventual jump direction. The
  // cells behind the launch cell must therefore be continuously solid.
  let count = 0;
  let px = x - direction.x;
  let py = y - direction.y;
  while (solidAt(mask, grid, px, py)) {
    count += 1;
    px -= direction.x;
    py -= direction.y;
  }
  return count;
}

function findTransfers(source, target, sourceIslandIds, options) {
  const { grid, baseJumpCells, baseRise, heightPerMomentum, cellW } = options;
  const verticalRise = Math.max(0, target.y - source.y);
  const targetIds = target.ids;
  const found = new Map();

  for (const sourceIslandId of sourceIslandIds) {
    const sourceIsland = source.islands[sourceIslandId];
    if (!sourceIsland) continue;
    for (const encoded of sourceIsland.cells) {
      const sx = encoded % grid;
      const sy = Math.floor(encoded / grid);
      for (const direction of DIRECTIONS) {
        const momentum = runUpCells(source.mask, grid, sx, sy, direction);
        const maxDistance = baseJumpCells + momentum;
        const maxRise = baseRise + momentum * heightPerMomentum * cellW;
        if (verticalRise > maxRise + 0.001) continue;
        for (let distance = baseJumpCells; distance <= maxDistance; distance++) {
          const tx = sx + direction.x * distance;
          const ty = sy + direction.y * distance;
          if (!solidAt(target.mask, grid, tx, ty)) continue;
          const targetIslandId = targetIds[ty * grid + tx];
          if (!found.has(targetIslandId)) found.set(targetIslandId, {
            sourceIslandId,
            targetIslandId,
            source: { gx: sx, gy: sy },
            target: { gx: tx, gy: ty },
            distance,
            momentum: distance - baseJumpCells,
            verticalRise,
          });
          break;
        }
      }
    }
  }
  return [...found.values()];
}

export function analyzeWorld(world, config) {
  const layers = world.layers || world.islands || [];
  const grid = layers[0]?.grid || config.GRID_N;
  const cellW = config.PLANE_W / grid;
  const sourceLayerCount = layers.length;
  const baseRise = (config.JUMP_SPEED ** 2) / (2 * config.GRAVITY);
  const layerInfo = layers.map((layer, originalIndex) => ({
    index: originalIndex,
    originalIndex,
    layer,
    mask: layer.mask || '',
    y: layer.mesh?.position.y ?? config.GROUND_Y + (originalIndex + 1) * config.LAYER_GAP,
    ...buildIslandIndex(layer.mask || '', grid),
  }));

  const options = {
    grid,
    baseJumpCells: config.JUMP_BASE_CELLS,
    baseRise,
    heightPerMomentum: config.JUMP_HEIGHT_CELLS_PER_MOMENTUM,
    cellW,
  };
  const issues = [];
  const skippedLayers = [];
  const transitions = [];

  const start = layerInfo[0];
  const startIsland = start ? spawnIslandId(start, grid) : -1;
  if (!start || startIsland < 0) issues.push('Layer 0 has no valid starting island.');

  // Keep every WIP in the rendered world. For each current source layer,
  // search forward for the first reachable target. Layers between them remain
  // visible but are marked optional/skipped for solvability review.
  let sourceIndex = 0;
  let sourceIslands = startIsland >= 0 ? new Set([startIsland]) : new Set();
  let firstBlocked = null;
  while (sourceIndex < layerInfo.length - 1 && sourceIslands.size) {
    const source = layerInfo[sourceIndex];
    let targetIndex = sourceIndex + 1;
    let routes = [];
    while (targetIndex < layerInfo.length && !routes.length) {
      routes = findTransfers(source, layerInfo[targetIndex], [...sourceIslands], options);
      if (routes.length) break;
      skippedLayers.push({
        layer: targetIndex,
        wip: layerInfo[targetIndex].originalIndex,
        after: source.index,
      });
      targetIndex += 1;
    }

    if (!routes.length) {
      firstBlocked = {
        from: source.index,
        to: source.index + 1,
        fromWip: source.originalIndex,
        toWip: layerInfo[source.index + 1]?.originalIndex,
      };
      break;
    }

    const target = layerInfo[targetIndex];
    const targetIslands = new Set(routes.map((route) => route.targetIslandId));
    transitions.push({
      from: source.index,
      to: target.index,
      fromWip: source.originalIndex,
      toWip: target.originalIndex,
      reachable: true,
      skipped: skippedLayers.filter((item) => item.after === source.index),
      routes,
    });
    sourceIslands = targetIslands;
    sourceIndex = targetIndex;
  }

  const finalLayerIndex = layerInfo.length - 1;
  const emptyLayers = layerInfo.filter((item) => item.islands.length === 0);
  if (emptyLayers.length) {
    issues.push(`Empty layers: ${emptyLayers.map((item) => item.index).join(', ')}`);
  }
  const solved = layerInfo.length > 0
    && startIsland >= 0
    && !firstBlocked
    && sourceIndex === finalLayerIndex;
  if (firstBlocked) {
    issues.push(`No reachable route from layer ${firstBlocked.from} to layer ${firstBlocked.to}.`);
  }

  const reachedLayerIndices = startIsland >= 0
    ? transitions.flatMap((transition) => [transition.from, transition.to])
      .filter((value, index, values) => values.indexOf(value) === index)
    : [];
  const solidLayers = layerInfo.filter((item) => item.islands.length > 0).length;
  const totalIslands = layerInfo.reduce((sum, item) => sum + item.islands.length, 0);

  return {
    valid: solved && emptyLayers.length === 0,
    grid,
    layers: layerInfo.length,
    sourceLayers: sourceLayerCount,
    solidLayers,
    totalIslands,
    startIsland,
    transitions,
    reachedLayerIndices,
    skippedLayers,
    layerMap: layerInfo.map((item) => ({ layer: item.index, wip: item.originalIndex })),
    firstBlocked,
    issues,
    rules: {
      connectivity: '4-neighbor islands',
      jump: `${config.JUMP_BASE_CELLS} base cell + 1 cell per continuous run-up cell`,
      height: `base ballistic height + ${config.JUMP_HEIGHT_CELLS_PER_MOMENTUM} cell per run-up cell`,
      caps: 'jump and momentum caps are not applied',
      replacement: 'blocked intermediate WIPs remain visible and are reported as optional; the next reachable WIP is tested',
    },
  };
}
