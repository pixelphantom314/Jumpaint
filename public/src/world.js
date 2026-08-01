// world.js — scene, background, ground, and the stack of island planes.

import * as THREE from 'three';
import { CFG } from './config.js';
import { loadPixelTexture } from './data.js';

export function createWorld(scene, bgColor = CFG.BG_COLOR) {
  scene.background = new THREE.Color(bgColor);

  // The ground the finished canvas rebuilds onto.
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(CFG.PLANE_W * 1.5, CFG.PLANE_W * 1.5),
    new THREE.MeshBasicMaterial({ color: 0x161d29 }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = CFG.GROUND_Y - 0.02;
  scene.add(ground);

  return { scene, islands: [], ground };
}

// SKELETON ONLY: colored quads standing in for real island textures.
// Replaced by buildStack() once scripts/build_islands.py emits days/<day>/.
export function buildPlaceholderStack(world, n = CFG.ISLAND_COUNT) {
  const colors = [CFG.HEADER, CFG.ACCENT, 0xffffff];
  for (let i = 0; i < n; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: colors[i % colors.length],
      transparent: true,
      opacity: 0.82,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(CFG.PLANE_W, CFG.PLANE_W), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = CFG.GROUND_Y + i * CFG.LAYER_GAP;
    world.scene.add(mesh);
    world.islands.push({ index: i, mesh, y: mesh.position.y, mask: null, landed: false });
  }
  return world.islands;
}

// The real thing — one textured plane per binned island, stacked by index
// (index 0 = earliest paint, lowest; last = newest, top, where the player spawns).
export async function buildStack(world, dayData) {
  const metas = dayData.islands;
  const texs = await Promise.all(
    metas.map((m) => loadPixelTexture(`${dayData._base}/${m.file}`)),
  );
  metas.forEach((isl, k) => {
    const mat = new THREE.MeshBasicMaterial({
      map: texs[k],
      transparent: true,
      alphaTest: CFG.ALPHA_TEST, // discards blank texels -> no z-fighting between layers
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(CFG.PLANE_W, CFG.PLANE_W), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = CFG.GROUND_Y + isl.index * CFG.LAYER_GAP;
    world.scene.add(mesh);
    world.islands.push({
      index: isl.index,
      mesh,
      y: mesh.position.y,
      mask: isl.mask,
      grid: dayData.grid,
      landed: false,
    });
  });
  return world.islands;
}

export function topStackY(n = CFG.ISLAND_COUNT) {
  return CFG.GROUND_Y + (n - 1) * CFG.LAYER_GAP;
}
