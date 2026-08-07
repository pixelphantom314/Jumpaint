// effects.js — visual flourishes for gameplay: checkpoint flags on level-up
// platforms + confetti celebrations (small on level up, big on world complete).
//
// Self-contained: createEffects() owns its own scene groups and a per-frame
// update(dt). It reads world.layers live so flags follow the collapsing stack.

import * as THREE from 'three';
import { CFG } from './config.js?checkpoint-1';

export function createEffects({ scene, world, grid }) {
  const cellW = CFG.PLANE_W / grid;
  const u = Math.max(cellW, CFG.PLANE_W * 0.035); // matches the character unit
  const cellToWorld = (gx, gy) => ({
    x: (gx - grid / 2 + 0.5) * cellW,
    z: (gy - grid / 2 + 0.5) * cellW,
  });

  const disposeObj = (o) => {
    o.traverse?.((c) => {
      c.geometry?.dispose?.();
      if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
      else c.material?.dispose?.();
    });
  };

  // --- checkpoint flags ------------------------------------------------------
  const flagGroup = new THREE.Group();
  scene.add(flagGroup);
  const flags = []; // { layerIndex, group, cloth }

  function buildFlag() {
    const g = new THREE.Group();
    const poleH = u * 1.7;
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(u * 0.03, u * 0.03, poleH, 6),
      new THREE.MeshBasicMaterial({ color: 0xf2f2f2 }),
    );
    pole.position.y = poleH / 2;
    const cloth = new THREE.Mesh(
      new THREE.PlaneGeometry(u * 0.62, u * 0.42),
      new THREE.MeshBasicMaterial({ color: 0xff3b3b, side: THREE.DoubleSide }),
    );
    cloth.position.set(u * 0.33, poleH - u * 0.26, 0);
    g.add(pole, cloth);
    g.userData.cloth = cloth;
    return g;
  }

  function clearFlags() {
    while (flagGroup.children.length) {
      const c = flagGroup.children.pop();
      disposeObj(c);
    }
    flags.length = 0;
  }

  // Place one flag at the center cell of each checkpoint platform. centerCellFn
  // maps a layer index → { gx, gy } (the platform's largest-island center).
  function placeCheckpointFlags(layerIndices = [], centerCellFn) {
    clearFlags();
    for (const layerIndex of layerIndices) {
      const cell = centerCellFn?.(layerIndex);
      if (!cell) continue;
      const w = cellToWorld(cell.gx, cell.gy);
      const g = buildFlag();
      g.position.set(w.x, 0, w.z);
      flagGroup.add(g);
      flags.push({ layerIndex, group: g, cloth: g.userData.cloth });
    }
  }

  // --- confetti bursts -------------------------------------------------------
  const bursts = []; // { group, parts:[{mesh,v,spin}], life, maxLife }
  const SMALL_COLORS = [0x69f0ae, 0xfde047, 0xffffff, 0x4aa3ff];
  const BIG_COLORS = [0xffd700, 0xff3b3b, 0x4aa3ff, 0x69f0ae, 0xff5cf0, 0xffffff];

  function celebrate(pos, { big = false } = {}) {
    if (!pos) return;
    const count = big ? 220 : 70;
    const colors = big ? BIG_COLORS : SMALL_COLORS;
    const size = u * (big ? 0.16 : 0.12);
    const geo = new THREE.BoxGeometry(size, size, size);
    const group = new THREE.Group();
    const parts = [];
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({ color: colors[i % colors.length], transparent: true }),
      );
      mesh.position.set(pos.x, pos.y + u * 0.6, pos.z);
      const ang = Math.random() * Math.PI * 2;
      const spread = (big ? 3.2 : 2.0) * u * (0.4 + Math.random());
      const up = (big ? 8 : 5.5) * u * (0.6 + Math.random() * 0.8);
      mesh.userData = {
        v: new THREE.Vector3(Math.cos(ang) * spread, up, Math.sin(ang) * spread),
        spin: new THREE.Vector3(
          (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12, (Math.random() - 0.5) * 12,
        ),
      };
      group.add(mesh);
      parts.push(mesh);
    }
    scene.add(group);
    bursts.push({ group, parts, life: 0, maxLife: big ? 2.8 : 1.7 });
  }

  const GRAVITY = -11 * u; // world-units / s²

  function update(dt) {
    // Flags ride their platform down and hide once it collapses to the bottom.
    let t = 0;
    for (const f of flags) {
      const layer = world.layers[f.layerIndex];
      if (!layer) { f.group.visible = false; continue; }
      const y = layer.mesh?.position?.y ?? 0;
      const active = !!layer.mask?.includes('1') && !layer.landed && y > CFG.GROUND_Y + 0.001;
      f.group.visible = active;
      if (!active) continue;
      f.group.position.y = y;
      // gentle wave so the flag reads as alive
      t = (f.group.userData.t = (f.group.userData.t ?? 0) + dt);
      f.cloth.rotation.y = Math.sin(t * 4) * 0.35;
    }
    // Confetti: ballistic fall + spin + fade, then dispose.
    for (let b = bursts.length - 1; b >= 0; b--) {
      const burst = bursts[b];
      burst.life += dt;
      const fade = Math.max(0, 1 - burst.life / burst.maxLife);
      for (const m of burst.parts) {
        m.userData.v.y += GRAVITY * dt;
        m.position.addScaledVector(m.userData.v, dt);
        m.rotation.x += m.userData.spin.x * dt;
        m.rotation.y += m.userData.spin.y * dt;
        m.rotation.z += m.userData.spin.z * dt;
        m.material.opacity = fade;
      }
      if (burst.life >= burst.maxLife) {
        scene.remove(burst.group);
        disposeObj(burst.group);
        bursts.splice(b, 1);
      }
    }
  }

  return { placeCheckpointFlags, celebrate, update, flagGroup };
}
