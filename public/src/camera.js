// camera.js — one OrthographicCamera, three states:
//   (A) FLAT  : front-on, looking at the finished canvas
//   (B) ORBIT : free inspect of the exploded stack (OrbitControls)
//   (C) ISO   : locked isometric for play
// Ortho keeps pixels crisp and makes true isometric trivial.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CFG } from './config.js';

export function applyFrustum(cam, renderer, viewSize = CFG.ORTHO_VIEW) {
  const el = renderer.domElement;
  const aspect = el.clientWidth / Math.max(1, el.clientHeight);
  const v = viewSize;
  cam.left = -v * aspect;
  cam.right = v * aspect;
  cam.top = v;
  cam.bottom = -v;
  cam.near = 0.1;
  cam.far = 4000;
  cam.updateProjectionMatrix();
}

// Snap the camera to the canonical isometric rig around `target`.
export function setIso(cam, target) {
  const d = 200; // ortho: distance only affects clipping, not apparent size.
  const p = CFG.ISO_PITCH;
  const y = CFG.ISO_YAW;
  cam.position.set(
    target.x + d * Math.cos(p) * Math.sin(y),
    target.y + d * Math.sin(p),
    target.z + d * Math.cos(p) * Math.cos(y),
  );
  cam.up.set(0, 1, 0);
  cam.lookAt(target);
  cam.updateProjectionMatrix();
}

export function createCameraRig(renderer, target, viewSize = CFG.ORTHO_VIEW) {
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 4000);
  applyFrustum(cam, renderer, viewSize);
  setIso(cam, target);

  const controls = new OrbitControls(cam, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.target.copy(target);
  controls.update();

  return { cam, controls, target, viewSize };
}

// TODO(Day4): explode()  — tween islands from coincident-at-ground to stacked, staggered.
// TODO(Day4): lockToIso() — animate position/quaternion/zoom to the iso rig, then disable controls.
