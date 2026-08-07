// data.js — loads the DERIVED day data (islands.json) and pixel-art textures.
// Runs fully keyless over CORS. islands.json is produced offline by
// scripts/build_islands.py from the raw manifest.json (per-stroke fragments).

import * as THREE from 'three';

const loader = new THREE.TextureLoader();
const textureCache = new Map();

// Crisp pixel-art texture: nearest filtering, no mipmaps, sRGB.
export function loadPixelTexture(url) {
  if (textureCache.has(url)) return textureCache.get(url);
  const request = new Promise((resolve, reject) => {
    loader.load(
      url,
      (tex) => {
        tex.magFilter = THREE.NearestFilter;
        tex.minFilter = THREE.NearestFilter;
        tex.generateMipmaps = false;
        tex.colorSpace = THREE.SRGBColorSpace;
        resolve(tex);
      },
      undefined,
      reject,
    );
  }).catch((error) => {
    textureCache.delete(url);
    throw error;
  });
  textureCache.set(url, request);
  return request;
}
// Consumes days/<day>/islands.json (see README "islands.json contract").
export async function loadDay(day) {
  const base = `days/${day}`;
  const res = await fetch(`${base}/islands.json?v=layer-model-2`, { cache: 'default' });
  if (!res.ok) {
    throw new Error(
      `No islands.json for day ${day} (${res.status}). ` +
      `Bake it first:  python scripts/build_islands.py --day ${day}`,
    );
  }
  const data = await res.json();
  data._base = base;
  return data;
}

