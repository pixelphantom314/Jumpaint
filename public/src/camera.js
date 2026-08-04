// camera.js — one OrthographicCamera, three states:
//   (A) FLAT  : front-on, looking at the finished canvas
//   (B) ORBIT : free inspect of the exploded stack (OrbitControls)
//   (C) ISO   : locked isometric for play
// Ortho keeps pixels crisp and makes true isometric trivial.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CFG } from './config.js?bottom-world-7';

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

// Close, locked gameplay view. It looks down over the current platform
// instead of framing the whole tower, so route planning ends when play begins.
export function setOverPlatform(cam, target) {
  const d = 200;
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

// Close third-person isometric view for play. The focus point is deliberately
// ahead and above the player, which places the character in the lower third of
// the frame and keeps the route immediately in front readable.
export function setThirdPersonIso(cam, player, focus = new THREE.Vector3()) {
  const d = 40;
  const p = CFG.ISO_PITCH;
  const y = CFG.ISO_YAW;
  focus.copy(player).add(new THREE.Vector3(-2.2, 0.9, -2.2));
  cam.position.set(
    player.x + d * Math.cos(p) * Math.sin(y),
    player.y + d * Math.sin(p) + 1.2,
    player.z + d * Math.cos(p) * Math.cos(y),
  );
  cam.up.set(0, 1, 0);
  cam.lookAt(focus);
  cam.updateProjectionMatrix();
}

// Move the inspection camera and its orbit target together along world Y.
// This is intentionally explicit because browser mouse-button mappings vary.
export function panVertical(rig, amount) {
  rig.target.y += amount;
  rig.cam.position.y += amount;
  rig.controls.target.y += amount;
  rig.controls.update();
  rig.cam.lookAt(rig.controls.target);
  rig.cam.updateProjectionMatrix();
}

export function createCameraRig(renderer, target, viewSize = CFG.ORTHO_VIEW) {
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 4000);
  applyFrustum(cam, renderer, viewSize);
  setIso(cam, target);

  const controls = new OrbitControls(cam, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  // Make every inspection gesture explicit. This prevents a previous play
  // state or browser-specific OrbitControls default from disabling a gesture.
  controls.enableRotate = true;
  controls.enableZoom = true;
  controls.enablePan = true;
  controls.screenSpacePanning = true;
  controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
  controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
  controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
  controls.touches.ONE = THREE.TOUCH.ROTATE;
  controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
  controls.target.copy(target);
  controls.update();

  return { cam, controls, target, viewSize };
}

// Center + fit the whole island stack in the ortho frustum at the true iso angle.
// Deterministic: does not depend on window size at boot or on OrbitControls state.
export function frameStack(rig, renderer, box, margin = 1.15) {
  const cam = rig.cam;
  const center = box.getCenter(new THREE.Vector3());
  rig.target.copy(center);
  cam.zoom = 1;
  setIso(cam, center); // authoritative iso orientation + position
  cam.updateMatrixWorld();

  // fit: bound the stack's 8 corners in view space
  const { min, max } = box;
  const v = new THREE.Vector3();
  let halfX = 0;
  let halfY = 0;
  for (let i = 0; i < 8; i++) {
    v.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z);
    v.applyMatrix4(cam.matrixWorldInverse);
    halfX = Math.max(halfX, Math.abs(v.x));
    halfY = Math.max(halfY, Math.abs(v.y));
  }
  const el = renderer.domElement;
  const aspect = el.clientWidth / Math.max(1, el.clientHeight);
  rig.viewSize = Math.max(halfY, halfX / aspect) * margin;
  applyFrustum(cam, renderer, rig.viewSize);
  if (rig.controls) { rig.controls.target.copy(center); rig.controls.update(); }
}

// TODO(Day4): explode()  — tween islands from coincident-at-ground to stacked, staggered.
// TODO(Day4): lockToIso() — animate position/quaternion/zoom to the iso rig, then disable controls.

