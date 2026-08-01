// rules.js — death + win as PURE functions of state (unit-testable). STUB.
//
// crush:  a descending island whose mask is solid at the player's (cx,cy) reaches
//         the player's y while the player is still there -> death.
//         (escape: stand under a hole, or hop away before the gap closes.)
// fall:   after a hop/drop, player's cell isn't solid and no solid cell within
//         DROP_RANGE below -> death.
// win:    player stands on the terminal island when it lands at GROUND_Y.
//
// import { CFG } from './config.js';

export const VERDICT = { NONE: 'NONE', CRUSHED: 'CRUSHED', FELL: 'FELL', WON: 'WON' };

export function checkRules(/* player, islandYs, masks, schedule */) {
  // TODO(Day3): implement. Keep it pure.
  return VERDICT.NONE;
}
