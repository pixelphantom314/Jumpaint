// camera.js — one OrthographicCamera, three states:
//   (A) FLAT  : front-on, looking at the finished canvas
//   (B) ORBIT : free inspect of the exploded stack (OrbitControls)
//   (C) ISO   : locked isometric for play
// Ortho keeps pixels crisp and makes true isometric trivial.

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CFG } from './config.js?solvability-25';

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

// Flat XY overview used by the lobby introduction and planning entry.
// World X/Z are the canvas axes; world Y is the layer height.
export function setFlat(cam, target) {
  const d = 200;
  cam.position.set(target.x, target.y + d, target.z);
  cam.up.set(0, 0, -1);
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

// Close third-person isometric view for play. The character's local +Z face
// is the eyes/front side. The camera stays behind and slightly to one side of
// that facing direction, so the player can see the route they are choosing.
export function setThirdPersonIso(cam, player, facing = { x: 0, z: -1 }) {
  const d = 40;
  const p = CFG.ISO_PITCH;
  const fx = Number(facing?.x) || 0;
  const fz = Number(facing?.z) || -1;
  const length = Math.hypot(fx, fz) || 1;
  const nx = fx / length;
  const nz = fz / length;
  // Perpendicular side offset preserves a dimetric/isometric silhouette while
  // still keeping the camera behind the character.
  const sx = -nz;
  const sz = nx;
  const desiredPosition = new THREE.Vector3(
    player.x - nx * d * Math.cos(p) + sx * d * CFG.CAMERA_SIDE_OFFSET * Math.cos(p),
    player.y + d * Math.sin(p) + 1.2,
    player.z - nz * d * Math.cos(p) + sz * d * CFG.CAMERA_SIDE_OFFSET * Math.cos(p),
  );
  const desiredFocus = new THREE.Vector3(
    player.x + nx * CFG.CAMERA_LOOK_AHEAD,
    player.y + 0.9,
    player.z + nz * CFG.CAMERA_LOOK_AHEAD,
  );
  const smooth = Number.isFinite(CFG.FOLLOW_LERP) ? CFG.FOLLOW_LERP : 0.15;
  if (!cam.userData.thirdPersonFocus) {
    cam.userData.thirdPersonFocus = desiredFocus.clone();
    cam.position.copy(desiredPosition);
  } else {
    cam.userData.thirdPersonFocus.lerp(desiredFocus, smooth);
    cam.position.lerp(desiredPosition, smooth);
  }
  cam.up.set(0, 1, 0);
  cam.lookAt(cam.userData.thirdPersonFocus);
  cam.updateProjectionMatrix();
}

export function resetThirdPersonCamera(cam) {
  delete cam.userData.thirdPersonFocus;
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

