// data.js — loads the DERIVED day data (islands.json) and pixel-art textures.
// Runs fully keyless over CORS. islands.json is produced offline by
// scripts/build_islands.py from the raw manifest.json (per-stroke fragments).

import * as THREE from 'three';

const loader = new THREE.TextureLoader();
const texturePromises = new Map();
const dayPromises = new Map();

// Three's FileLoader can reuse the browser-side response cache when enabled.
// Keep a promise cache as well: switching between modes in the same document
// must not start another request for the same WIP texture.
if (THREE.Cache) THREE.Cache.enabled = true;

// Crisp pixel-art texture: nearest filtering, no mipmaps, sRGB.
export function loadPixelTexture(url) {
  const cached = texturePromises.get(url);
  if (cached) return cached;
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
  });
  texturePromises.set(url, request);
  request.catch(() => texturePromises.delete(url));
  return request;
}

export function preloadDayTextures(dayData) {
  const metas = dayData?.layers || dayData?.islands || [];
  return Promise.all(metas.map((meta) => loadPixelTexture(`${dayData._base}/${meta.file}`)));
}
// Consumes days/<day>/islands.json (see README "islands.json contract").
export async function loadDay(day) {
  const cached = dayPromises.get(String(day));
  if (cached) return cached;
  const base = `days/${day}`;
  const request = (async () => {
    const res = await fetch(`${base}/islands.json?v=layer-model-2`, { cache: 'default' });
    if (!res.ok) {
      throw new Error(
        `No islands.json for day ${day} (${res.status}). ` +
        `Bake it first:  python scripts/build_islands.py --day ${day}`,
      );
    }
    const raw = await res.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch (parseError) {
      // Keep a baked world bootable if a local merge left conflict markers in
      // its generated manifest. Prefer the first (HEAD) JSON payload; the
      // loader still throws for any other malformed response.
      const start = raw.indexOf('<<<<<<<');
      const startLineEnd = raw.indexOf('\n', start);
      const divider = raw.indexOf('=======', startLineEnd);
      const end = raw.indexOf('>>>>>>>', divider);
      if (start !== 0 || startLineEnd < 0 || divider < 0 || end < 0) throw parseError;
      data = JSON.parse(raw.slice(startLineEnd + 1, divider).trim());
    }
    data._base = base;
    return data;
  })();
  dayPromises.set(String(day), request);
  request.catch(() => dayPromises.delete(String(day)));
  return request;
}

