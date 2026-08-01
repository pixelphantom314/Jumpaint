// fall.js — the stack collapses to the ground over time. STUB (Day 2).
//
// Every FALL_INTERVAL, the lowest not-yet-landed gap closes: island i+1 (and
// everything above it, as a group) tweens down by LAYER_GAP over FALL_DURATION,
// seating onto island i. Over the round the tower "paints" the final canvas in
// true stroke order, bottom-up.
//
// import { CFG } from './config.js';

export function createFallScheduler(/* world */) {
  // TODO(Day2): timer, per-island landed flag, live islandY(i), group descent tween.
  return {
    update(/* dt */) {},
    islandY(i) { return i; },
  };
}
