// fall.js — the stack collapses to the ground over time.
//
// Every FALL_INTERVAL, the lowest not-yet-landed gap closes: island i+1 (and
// everything above it, as a group) tweens down by LAYER_GAP over FALL_DURATION,
// seating onto island i. Over the round the tower "paints" the final canvas in
// true stroke order, bottom-up.
//
import { CFG } from './config.js';

export function createFallScheduler(world, hooks = {}) {
  const layers = world.layers || world.islands || [];
  const gap = CFG.LAYER_GAP;
  const initialY = layers.map((layer, i) => CFG.GROUND_Y + i * gap);
  let active = false;
  let nextGap = 0;
  let timer = CFG.FALL_INTERVAL / 1000;
  let tween = null;

  const setLayerY = (layer, y) => {
    layer.y = y;
    if (layer.mesh) layer.mesh.position.y = y;
    if (layer.side) layer.side.position.y = y;
    if (layer.bottom) layer.bottom.position.y = y - (layer.depth || 0);
  };

  const beginGapFall = () => {
    const from = nextGap + 1;
    if (from >= layers.length) return false;
    tween = {
      from,
      elapsed: 0,
      startY: layers.slice(from).map((layer) => layer.mesh.position.y),
    };
    hooks.onFallStart?.({ gap: nextGap, from, count: layers.length - from });
    nextGap += 1;
    return true;
  };

  return {
    start() {
      active = true;
      timer = CFG.FALL_INTERVAL / 1000;
      hooks.onStart?.();
    },
    stop() { active = false; },
    reset() {
      active = false;
      nextGap = 0;
      tween = null;
      timer = CFG.FALL_INTERVAL / 1000;
      layers.forEach((layer, i) => {
        layer.landed = false;
        setLayerY(layer, initialY[i]);
      });
    },
    update(dt) {
      if (!active) return;
      if (tween) {
        tween.elapsed += dt;
        const raw = Math.min(1, tween.elapsed / (CFG.FALL_DURATION / 1000));
        const eased = raw * raw * (3 - 2 * raw);
        for (let i = tween.from; i < layers.length; i++) {
          setLayerY(layers[i], tween.startY[i - tween.from] - gap * eased);
        }
        if (raw >= 1) {
          for (let i = tween.from; i < layers.length; i++) {
            setLayerY(layers[i], tween.startY[i - tween.from] - gap);
          }
          layers[tween.from - 1].landed = true;
          hooks.onFallComplete?.({ gap: tween.from - 1, from: tween.from });
          tween = null;
        }
        return;
      }
      if (nextGap >= layers.length - 1) {
        active = false;
        hooks.onComplete?.();
        return;
      }
      timer -= dt;
      if (timer <= 0) {
        beginGapFall();
        timer = CFG.FALL_INTERVAL / 1000;
      }
    },
    islandY(i) { return layers[i]?.mesh?.position.y ?? initialY[i] ?? CFG.GROUND_Y; },
    isFalling() { return !!tween; },
    isComplete() { return nextGap >= layers.length - 1 && !tween; },
    timeToNextFall() { return Math.max(0, timer); },
  };
}
