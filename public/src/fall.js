// fall.js - all WIPs start moving at the same time toward the canvas.
//
// The lowest WIP reaches the bottom first because it starts closest to it.
// Each motion step moves every layer that is still above the bottom by one
// layer gap, keeping the collapse fluid while preserving paint order.

import { CFG } from './config.js?checkpoint-1';

export function createFallScheduler(world, hooks = {}) {
  const layers = world.layers || world.islands || [];
  const bottomY = CFG.GROUND_Y;
  const gap = CFG.LAYER_GAP;
  let initialY = layers.map((layer, i) => layer.mesh?.position.y ?? bottomY + (i + 1) * gap);
  let active = false;
  let fallStep = 0;
  let timer = 0;
  let tween = null;
  let fallDurationSeconds = CFG.FALL_DURATION / 1000;

  const setLayerY = (layer, y) => {
    const previousY = layer.mesh?.position.y ?? y;
    layer.previousY = previousY;
    layer.y = y;
    if (layer.mesh) layer.mesh.position.y = y;
    if (layer.side) layer.side.position.y = y;
    if (layer.bottom) layer.bottom.position.y = y - (layer.depth || 0);
  };

  const syncInitialY = () => {
    initialY = layers.map((layer, i) => layer.mesh?.position.y ?? bottomY + (i + 1) * gap);
  };

  const beginStep = () => {
    if (fallStep >= layers.length) return false;
    tween = {
      step: fallStep + 1,
      elapsed: 0,
      duration: fallDurationSeconds,
      startY: layers.map((layer) => layer.mesh?.position.y ?? bottomY),
    };
    fallStep += 1;
    hooks.onFallStart?.({ step: tween.step, count: layers.length });
    return true;
  };

  return {
    start() {
      syncInitialY();
      active = true;
      timer = 0;
      fallDurationSeconds = CFG.FALL_DURATION / 1000;
      hooks.onStart?.();
    },
    stop() { active = false; },
    pause() { active = false; },
    resume() {
      if (tween || fallStep < layers.length) active = true;
    },
    accelerate(durationMs = CFG.WIN_FALL_DURATION) {
      const nextDuration = Math.max(0.05, Number(durationMs) / 1000);
      fallDurationSeconds = Math.min(fallDurationSeconds, nextDuration);
      if (tween) {
        const progress = tween.duration > 0 ? tween.elapsed / tween.duration : 1;
        tween.duration = fallDurationSeconds;
        tween.elapsed = Math.min(tween.duration, progress * tween.duration);
      }
      timer = 0;
      active = true;
    },
    insertLayer(index, layer) {
      const insertIndex = Math.max(0, Math.min(index, layers.length));
      const currentY = layer.mesh?.position.y ?? bottomY + (insertIndex + 1) * gap;
      const tweenProgress = tween
        ? Math.min(1, tween.elapsed / (CFG.FALL_DURATION / 1000))
        : 0;

      // Preserve the live vertical spacing. Layers at/above the insertion
      // point move up one gap, while the new layer occupies the old slot.
      for (let i = layers.length - 1; i >= insertIndex; i -= 1) {
        const existing = layers[i];
        setLayerY(existing, (existing.mesh?.position.y ?? bottomY) + gap);
        if (initialY[i] != null) initialY[i] += gap;
        if (tween?.startY[i] != null) tween.startY[i] += gap;
      }

      layers.splice(insertIndex, 0, layer);
      initialY.splice(insertIndex, 0, currentY);
      if (tween) tween.startY.splice(insertIndex, 0, currentY + gap * tweenProgress);
      setLayerY(layer, currentY);
    },
    reset() {
      active = false;
      fallStep = 0;
      tween = null;
      timer = 0;
      fallDurationSeconds = CFG.FALL_DURATION / 1000;
      syncInitialY();
      layers.forEach((layer, i) => {
        layer.landed = false;
        setLayerY(layer, initialY[i]);
      });
    },
    update(dt) {
      if (!active) return;
      if (tween) {
        tween.elapsed += dt;
        const raw = Math.min(1, tween.elapsed / tween.duration);
        const eased = raw * raw * (3 - 2 * raw);
        for (let i = 0; i < layers.length; i++) {
          const nextY = Math.max(bottomY, tween.startY[i] - gap * eased);
          setLayerY(layers[i], nextY);
        }
        if (raw >= 1) {
          for (let i = 0; i < layers.length; i++) {
            setLayerY(layers[i], Math.max(bottomY, tween.startY[i] - gap));
          }
          const landedIndex = tween.step - 1;
          layers[landedIndex].landed = true;
          hooks.onFallComplete?.({ layer: landedIndex, step: tween.step });
          tween = null;
          timer = 0;
        }
        return;
      }
      if (fallStep >= layers.length) {
        active = false;
        hooks.onComplete?.();
        return;
      }
      timer -= dt;
      if (timer <= 0) beginStep();
    },
    islandY(i) { return layers[i]?.mesh?.position.y ?? initialY[i] ?? bottomY; },
    isFalling() { return !!tween; },
    isComplete() { return fallStep >= layers.length && !tween; },
    timeToNextFall() { return Math.max(0, timer); },
  };
}
