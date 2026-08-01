// player.js — grid-hop isometric movement (no physics). STUB (Day 3).
//
// Player state: { island, cx, cy, hopping }
// - grid->world: worldX=(cx - GRID_N/2 + 0.5)*CELL_W, worldZ likewise, worldY=islandY(i)+PLAYER_LIFT
// - a hop tweens along a parabolic arc (y += HOP_HEIGHT*sin(pi*t)) over HOP_MS, if the
//   target cell's mask is solid.
// - DROP descends one layer through a hole in the island above.
//
// import * as THREE from 'three';
// import { CFG, CELL_W } from './config.js';

export function createPlayer(/* world, startIsland */) {
  // TODO(Day3): mesh, cell coords, input map (iso-aware), hop tween, drop logic.
  return {
    state: { island: 0, cx: 8, cy: 8, hopping: false },
    update(/* dt */) {},
  };
}
