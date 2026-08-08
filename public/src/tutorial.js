// tutorial.js — "How to Play" visual tutorial overlay (Plan Mode + Live Draw).
//
// A self-contained modal that explains the mechanics with our own visual
// language — the parabolic jump arc, launch/run-up cells, target cell, falling
// WIPs, checkpoint flags — drawn as inline SVG so it reads instantly and stays
// coherent with the BasePaint HUD (dark panel, yellow accent, blue header).

import { CFG, DIFFICULTIES } from './config.js?checkpoint-1';

const C = {
  bg: '#131c2b', panel: 'rgba(16,24,36,0.98)', fg: '#e7ecf5', muted: '#9fb0c8',
  accent: '#fde047', header: '#073eb1', line: 'rgba(148,163,184,0.22)',
  cyan: '#38e1ff', magenta: '#ff5cf0', amber: '#ffb020', runup: '#9be7ff',
  green: '#69f0ae', red: '#ff6b6b', blue: '#4aa3ff', gray: '#55627a', ink: '#ff8c42',
};

// ---- SVG building blocks ---------------------------------------------------
const VB = '0 0 340 190';
const svg = (inner) => `<svg viewBox="${VB}" width="100%" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg" style="display:block;">${inner}</svg>`;

// An iso-ish painted island: a shaded side + a top face with a couple of paint
// strokes so it reads like a BasePaint WIP disc.
const island = (cx, cy, rx = 46, ry = 15, _top = '', tint = C.gray) => `
  <ellipse cx="${cx}" cy="${cy + 7}" rx="${rx}" ry="${ry}" fill="#20293a"/>
  <ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${tint}"/>
  <ellipse cx="${cx - rx * 0.28}" cy="${cy - ry * 0.15}" rx="${rx * 0.4}" ry="${ry * 0.45}" fill="#3a6b4b" opacity="0.55"/>
  <ellipse cx="${cx + rx * 0.3}" cy="${cy + ry * 0.1}" rx="${rx * 0.34}" ry="${ry * 0.4}" fill="#6a4a30" opacity="0.5"/>`;

// The green-body / white-face character (matches the in-game model).
const guy = (cx, feetY, s = 1) => `
  <g>
    <rect x="${cx - 4 * s}" y="${feetY - 13 * s}" width="${8 * s}" height="${13 * s}" rx="1" fill="${C.green}"/>
    <rect x="${cx - 4 * s}" y="${feetY - 21 * s}" width="${8 * s}" height="${8 * s}" rx="1" fill="${C.green}"/>
    <rect x="${cx - 2.6 * s}" y="${feetY - 19 * s}" width="${5.2 * s}" height="${5 * s}" fill="#fff"/>
  </g>`;

const cell = (x, y, w, fill, stroke = 'none', op = 1) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${w}" rx="1.5" fill="${fill}" stroke="${stroke}" stroke-width="1" opacity="${op}"/>`;

const label = (x, y, t, fill = C.muted, size = 9, weight = 400, anchor = 'start') =>
  `<text x="${x}" y="${y}" fill="${fill}" font-family="'Roboto Mono',monospace" font-size="${size}" font-weight="${weight}" text-anchor="${anchor}">${t}</text>`;

const keycap = (x, y, t, w = 16) => `
  <rect x="${x}" y="${y}" width="${w}" height="14" rx="3" fill="#1f2a3c" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>
  ${label(x + w / 2, y + 10, t, '#fff', 8, 700, 'middle')}`;

const arrow = (x1, y1, x2, y2, color = C.accent) => {
  const a = Math.atan2(y2 - y1, x2 - x1);
  const ah = 5;
  const p1 = `${x2 - ah * Math.cos(a - 0.5)},${y2 - ah * Math.sin(a - 0.5)}`;
  const p2 = `${x2 - ah * Math.cos(a + 0.5)},${y2 - ah * Math.sin(a + 0.5)}`;
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="2"/>
    <polygon points="${x2},${y2} ${p1} ${p2}" fill="${color}"/>`;
};

// ---- diagrams --------------------------------------------------------------

// Plan-time countdown before the collapse.
const dgPlanTime = () => svg(`
  ${island(90, 150, 54, 17, '', '#37425a')}
  ${island(90, 130, 42, 13, '', '#3a4a63')}
  ${island(90, 112, 30, 10, '', '#42536f')}
  ${guy(90, 104, 0.9)}
  <circle cx="250" cy="90" r="46" fill="none" stroke="${C.line}" stroke-width="8"/>
  <circle cx="250" cy="90" r="46" fill="none" stroke="${C.accent}" stroke-width="8"
    stroke-dasharray="216 289" stroke-linecap="round" transform="rotate(-90 250 90)"/>
  ${label(250, 88, 'PLAN', C.accent, 12, 700, 'middle')}
  ${label(250, 104, '420s', C.fg, 13, 700, 'middle')}
  ${label(250, 150, 'then it collapses', C.muted, 9, 400, 'middle')}`);

// Draw toolbox in the top-down XY paint view, save = new platform.
const dgToolbox = () => {
  const gx = 24; const gy = 40; const n = 7; const s = 15;
  let grid = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const painted = (r >= 3 && r <= 4 && c >= 1 && c <= 5);
    grid += cell(gx + c * s, gy + r * s, s - 1.5, painted ? C.ink : '#182234', 'rgba(148,163,184,0.18)');
  }
  return svg(`
    ${grid}
    ${label(gx, gy - 8, 'XY PAINT VIEW (top-down)', C.muted, 9)}
    <!-- pencil -->
    <g transform="translate(96 66) rotate(35)"><rect x="0" y="0" width="6" height="20" fill="${C.accent}"/><polygon points="0,20 6,20 3,26" fill="#fff"/></g>
    <!-- tools -->
    ${['#fde047', '#073eb1', '#69b6a4', '#e42133'].map((col, i) => `<rect x="240" y="${44 + i * 18}" width="14" height="14" rx="2" fill="${col}" stroke="rgba(255,255,255,0.2)"/>`).join('')}
    ${label(262, 55, 'palette', C.muted, 9)}
    ${label(262, 73, 'brush ±', C.muted, 9)}
    ${label(262, 91, 'undo/redo', C.muted, 9)}
    <rect x="238" y="120" width="72" height="20" rx="5" fill="rgba(105,240,174,0.16)" stroke="${C.green}"/>
    ${label(274, 133, 'SAVE', C.green, 10, 700, 'middle')}
    ${label(274, 156, '= new platform layer', C.muted, 8, 400, 'middle')}`);
};

// The collapse: WIPs fall onto the canvas.
const dgFall = () => svg(`
  ${[0, 1, 2, 3].map((i) => island(90 + i * 4, 40 + i * 26, 40 - i * 2, 12, '', ['#4a5b78', '#42536f', '#3a4a63', '#334059'][i])).join('')}
  ${[0, 1, 2].map((i) => arrow(90 + i * 4, 52 + i * 26, 90 + i * 4, 66 + i * 26, C.muted)).join('')}
  <ellipse cx="118" cy="168" rx="70" ry="14" fill="#1b2536" stroke="${C.accent}" stroke-dasharray="3 3" stroke-width="1"/>
  ${label(118, 172, 'CANVAS (bottom)', C.accent, 8, 400, 'middle')}
  ${guy(102, 40, 0.85)}
  ${label(250, 60, 'Layers (WIPs) fall', C.fg, 11, 700)}
  ${label(250, 78, 'one by one onto', C.muted, 10)}
  ${label(250, 92, 'the canvas.', C.muted, 10)}
  ${label(250, 118, 'Climb before your', C.amber, 10, 700)}
  ${label(250, 132, 'platform lands —', C.amber, 10)}
  ${label(250, 146, 'or you fall with it.', C.amber, 10)}`);

// The signature jump: run-up = distance = height; launch → arc → target.
const dgJump = () => {
  const lx = 96; const ly = 128; const tx = 250; const ty = 78;
  const cs = 11;
  // run-up cells behind launch
  let run = '';
  for (let i = 1; i <= 3; i++) run += cell(lx - i * (cs + 1) - cs, ly - cs, cs, C.runup, 'none', 0.9);
  // parabola launch->target (peak above midpoint)
  const mx = (lx + tx) / 2; const peakY = Math.min(ly, ty) - 42;
  const path = `M ${lx} ${ly - cs} Q ${mx} ${peakY} ${tx} ${ty - cs}`;
  return svg(`
    ${island(70, 150, 60, 16, '', '#37425a')}
    ${island(258, 100, 44, 13, '', '#3a4a63')}
    ${run}
    ${cell(lx - cs, ly - cs, cs, C.cyan)}
    ${cell(tx - cs, ty - cs, cs, C.magenta)}
    <path d="${path}" fill="none" stroke="${C.amber}" stroke-width="2.5" stroke-dasharray="1 5" stroke-linecap="round"/>
    ${guy(lx - cs / 2, ly - cs, 0.8)}
    ${label(lx - 44, ly - cs - 6, 'run-up', C.runup, 8)}
    ${label(lx - cs / 2, ly + 16, 'closest cell', C.cyan, 8, 700, 'middle')}
    ${label(tx - cs / 2, ty - cs - 6, 'target', C.magenta, 8, 700, 'middle')}
    ${label(mx, peakY - 4, 'arc', C.amber, 9, 700, 'middle')}
    ${label(20, 178, 'Run-up cells = jump distance = jump height (symmetric).', C.fg, 9)}
    <g transform="translate(232 150)">
      ${keycap(0, 0, '↑')} ${keycap(18, 0, '↓')} ${keycap(36, 0, '←')} ${keycap(54, 0, '→')}
      ${keycap(0, 18, 'SPACE', 72)}
    </g>
    ${label(228, 148, 'move / jump', C.muted, 8, 400, 'end')}`);
};

// Respawn to the checkpoint platform's center.
const dgRespawn = () => svg(`
  ${island(80, 60, 40, 12, '', '#3a4a63')}
  ${island(235, 120, 48, 14, '', '#3a4a63')}
  <!-- flag on checkpoint -->
  <line x1="235" y1="120" x2="235" y2="92" stroke="#f2f2f2" stroke-width="2"/>
  <polygon points="235,92 251,98 235,104" fill="${C.red}"/>
  <!-- fall path -->
  <path d="M 92 56 Q 150 40 150 120 T 150 170" fill="none" stroke="${C.red}" stroke-width="1.5" stroke-dasharray="3 3"/>
  ${guy(150, 172, 0.7)}
  ${arrow(168, 150, 214, 128, C.green)}
  ${guy(235, 120, 0.8)}
  ${label(80, 40, 'miss the jump', C.red, 9, 400, 'middle')}
  ${label(235, 150, 'respawn at checkpoint centre', C.green, 9, 400, 'middle')}
  ${label(300, 168, '−1 life', C.muted, 9, 400, 'end')}`);

// Lives pool, one spent.
const dgLives = () => {
  const heart = (x, spent) => `<path transform="translate(${x} 70) scale(0.9)" d="M10 6 C10 2 4 2 4 7 C4 11 10 15 10 15 C10 15 16 11 16 7 C16 2 10 2 10 6 Z" fill="${spent ? 'none' : C.red}" stroke="${C.red}" stroke-width="1.5" opacity="${spent ? 0.35 : 1}"/>`;
  const d = DIFFICULTIES;
  return svg(`
    ${[0, 1, 2, 3, 4, 5].map((i) => heart(60 + i * 24, i >= 5)).join('')}
    ${label(60, 60, 'LIVES', C.accent, 11, 700)}
    ${label(196, 100, 'each death spends one', C.muted, 9)}
    ${label(60, 135, `Easy ${d.easy.MAX_LIVES}  ·  Normal ${d.normal.MAX_LIVES}  ·  Hard ${d.hard.MAX_LIVES}`, C.fg, 11, 700)}
    ${label(60, 152, 'set your pool in SET UP → Difficulty', C.muted, 9)}`);
};

// Checkpoints: flag platform, refill.
const dgCheckpoint = () => svg(`
  ${island(150, 120, 56, 16, '', '#3a4a63')}
  <line x1="150" y1="120" x2="150" y2="80" stroke="#f2f2f2" stroke-width="2.5"/>
  <polygon points="150,80 172,88 150,96" fill="${C.red}"/>
  ${guy(150, 120, 0.95)}
  <!-- confetti -->
  ${[[120, 60, C.accent], [180, 55, C.green], [110, 78, C.magenta], [190, 75, C.cyan], [150, 48, C.ink]].map(([x, y, c]) => `<rect x="${x}" y="${y}" width="5" height="5" rx="1" fill="${c}"/>`).join('')}
  ${label(150, 40, 'LEVEL CHECKPOINT', C.accent, 11, 700, 'middle')}
  ${label(150, 152, 'refills lives + ink · sets your respawn', C.muted, 9, 400, 'middle')}
  ${label(150, 168, 'small celebration plays', C.green, 9, 400, 'middle')}`);

// Lose / Win.
const dgLoseWin = () => svg(`
  <line x1="170" y1="20" x2="170" y2="172" stroke="${C.line}" stroke-width="1"/>
  <!-- lose -->
  ${label(85, 40, 'LOSE', C.red, 12, 700, 'middle')}
  <path transform="translate(78 58) scale(0.9)" d="M10 6 C10 2 4 2 4 7 C4 11 10 15 10 15 C10 15 16 11 16 7 C16 2 10 2 10 6 Z" fill="none" stroke="${C.red}" stroke-width="1.5" opacity="0.4"/>
  ${label(85, 100, 'lives reach 0', C.fg, 10, 400, 'middle')}
  ${label(85, 116, 'the world restarts', C.muted, 9, 400, 'middle')}
  <!-- win -->
  ${label(255, 40, 'WIN', C.green, 12, 700, 'middle')}
  ${island(255, 96, 34, 10, '', '#3a4a63')}
  ${guy(255, 96, 0.8)}
  ${[[230, 60, C.accent], [280, 58, C.green], [255, 50, C.magenta], [270, 74, C.cyan], [238, 76, C.ink]].map(([x, y, c]) => `<rect x="${x}" y="${y}" width="5" height="5" rx="1" fill="${c}"/>`).join('')}
  ${label(255, 128, 'reach the final WIP', C.fg, 10, 400, 'middle')}
  ${label(255, 144, 'big celebration!', C.green, 9, 400, 'middle')}`);

// Emergency Ink mid-run (Live Draw): time, pixels, charges limits.
const dgEmergencyInk = () => {
  const gx = 22; const gy = 46; const n = 5; const s = 15;
  let grid = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const painted = (r === 2 && c >= 1 && c <= 3);
    grid += cell(gx + c * s, gy + r * s, s - 1.5, painted ? C.ink : '#182234', 'rgba(148,163,184,0.18)');
  }
  return svg(`
    ${grid}
    ${label(gx, gy - 8, 'PAUSE · draw a platform', C.ink, 9, 700)}
    <rect x="238" y="128" width="72" height="20" rx="5" fill="rgba(105,240,174,0.16)" stroke="${C.green}"/>
    ${label(274, 141, 'SAVE', C.green, 10, 700, 'middle')}
    ${label(150, 48, 'press', C.muted, 9)}${keycap(178, 39, 'I', 16)}
    ${label(198, 48, 'to ink', C.muted, 9)}
    <!-- limit chips -->
    ${label(150, 78, '⏱ seconds / pause', C.amber, 10, 700)}
    ${label(150, 98, '▣ pixel budget / charge', C.cyan, 10, 700)}
    ${label(150, 118, '⚡ limited ink charges', C.ink, 10, 700)}`);
};

// ---- slide sets ------------------------------------------------------------
const S = {
  objective: { tag: 'GAMEPLAY', title: 'Mission', svg: dgFall,
    subtitle: 'Reach the final WIP before it is minted.',
    details: 'The painting’s layers (WIPs) collapse downward, one at a time, onto the canvas at the bottom. Keep climbing: if your platform reaches the bottom, you fall with it.' },
  respawn: { tag: 'GAMEPLAY', title: 'Respawn', svg: dgRespawn,
    subtitle: 'Miss a jump, lose a life, and you respawn.',
    details: 'Respawn at your last checkpoint platform’s centre while it still stands; otherwise, return to the lowest surviving platform. Each death costs one life.' },
  planTime: { tag: 'PLAN STAGE', title: 'Plan before the collapse', svg: dgPlanTime,
    subtitle: 'Draw a platform between the desired layers, then save it.',
    details: 'Use Redraw to choose where the platform belongs in the stack. Paint it in the XY view and press SAVE to insert that new platform between the selected layers. Then choose another layer position and draw the next platform. When the timer hits 0, the collapse begins and gameplay starts.' },
  toolbox: { tag: 'PLAN STAGE', title: 'Draw toolbox', svg: dgToolbox,
    subtitle: 'Hit the brush to paint in a top-down (XY) view.',
    details: 'Pick a palette colour, set brush size, paint cells while watching the pixel budget, then SAVE. Each save inserts a NEW platform layer into the stack.' },
  jump: { tag: 'GAMEPLAY', title: 'Jump', svg: dgJump,
    subtitle: 'Run toward an edge to build momentum.',
    details: 'The cells you run equal how FAR and how HIGH you jump (symmetric). Launch from the closest cell, arc over the gap, and land on the target platform. ↑ forward · ↓ back · ←/→ strafe · SPACE + direction = jump.' },
  checkpoint: { tag: 'GAMEPLAY', title: 'Checkpoints', svg: dgCheckpoint,
    subtitle: 'Reaching a level platform (marked with a flag) banks a checkpoint.',
    details: 'It refills your lives, restocks ink, and sets where you respawn.' },
  ink: { tag: 'LIVE DRAW', title: 'Draw', svg: dgEmergencyInk,
    subtitle: 'No pre-planning here. Mid-run, press I to PAUSE and draw a platform.',
    details: 'No pre-planning here. Mid-run, press I to PAUSE and draw a platform.' },
};

const PLAN_SLIDES = ['objective', 'respawn', 'planTime', 'toolbox', 'jump', 'checkpoint'];
const LIVE_SLIDES = ['objective', 'respawn', 'ink', 'toolbox', 'jump', 'checkpoint'];

// ---- real-footage swap ------------------------------------------------------
// Drop gameplay clips here to REPLACE the SVG diagram for a slide. Key = slide
// key (above); value = a path under public/. Extension decides the element:
//   .gif / .png / .jpg  → <img>      · .mp4 / .webm → autoplay looping <video>
// Any slide without an entry keeps its SVG diagram, so you can add clips one at
// a time. Record to ~16:9 (the diagrams are 340×190) so slides don't jump.
// Suggested files (create public/assets/tutorial/):
//   objective.webm · respawn.webm · planTime.webm · toolbox.webm
//   jump.webm · checkpoint.webm · ink.webm
const MEDIA = {
  objective: 'assets/Tutorial/Mission.mp4',
  respawn: 'assets/Tutorial/Respawn.mp4',
  ink: 'assets/Tutorial/Draw.mp4',
  planTime: 'assets/Tutorial/PlanDraw.mp4',
  toolbox: 'assets/Tutorial/ToolBox.mp4',
  checkpoint: 'assets/Tutorial/Checkpoint.mp4',
  jump: 'assets/Tutorial/Jump.mp4',
  // jump: 'assets/tutorial/jump.webm',
  // fall: 'assets/tutorial/fall.gif',
};
function mediaEl(src) {
  const isVideo = /\.(mp4|webm)(\?|$)/i.test(src);
  const box = isVideo
    ? 'display:block;width:100%;height:100%;object-fit:contain;border-radius:6px;background:#131c2b;'
    : 'display:block;width:100%;aspect-ratio:340/190;object-fit:cover;border-radius:6px;background:#131c2b;';
  return isVideo
    ? `<video src="${src}" autoplay loop muted playsinline style="${box}"></video>`
    : `<img src="${src}" alt="" style="${box}">`;
}

export function createTutorial() {
  let overlay = null;
  let mode = 'livedraw';
  let index = 0;

  const keyList = () => (mode === 'drawtest' ? PLAN_SLIDES : LIVE_SLIDES);

  function build() {
    overlay = document.createElement('div');
    overlay.id = 'tutorial-overlay';
    overlay.innerHTML = `
      <div class="tut-card" role="dialog" aria-modal="true" aria-label="How to play">
        <div class="tut-head">
          <div class="tut-modes">
            <button type="button" data-tmode="drawtest">PLAN MODE</button>
            <button type="button" data-tmode="livedraw">LIVE DRAW</button>
          </div>
          <button type="button" class="tut-close" aria-label="Close tutorial">×</button>
        </div>
        <div class="tut-stage">
          <div class="tut-tag" id="tut-tag"></div>
          <div class="tut-svg" id="tut-svg"></div>
          <h3 class="tut-title" id="tut-title"></h3>
          <p class="tut-subtitle" id="tut-subtitle"></p>
          <p class="tut-details" id="tut-details"></p>
        </div>
        <div class="tut-foot">
          <button type="button" class="tut-nav" id="tut-prev">◀ Prev</button>
          <div class="tut-dots" id="tut-dots"></div>
          <button type="button" class="tut-nav tut-next" id="tut-next">Next ▶</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    overlay.querySelector('.tut-close').addEventListener('click', close);
    overlay.querySelector('#tut-prev').addEventListener('click', () => go(-1));
    overlay.querySelector('#tut-next').addEventListener('click', () => go(1));
    overlay.querySelectorAll('[data-tmode]').forEach((b) =>
      b.addEventListener('click', () => { mode = b.dataset.tmode; index = 0; render(); }));
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    });
    injectStyle();
  }

  function go(d) {
    const list = keyList();
    index = Math.max(0, Math.min(list.length - 1, index + d));
    render();
  }

  function render() {
    const list = keyList();
    const slide = S[list[index]];
    overlay.querySelectorAll('[data-tmode]').forEach((b) =>
      b.classList.toggle('active', b.dataset.tmode === mode));
    overlay.querySelector('#tut-tag').textContent = slide.tag;
    const src = MEDIA[list[index]];
    overlay.querySelector('#tut-svg').innerHTML = src ? mediaEl(src) : slide.svg();
    overlay.querySelector('#tut-title').textContent = slide.title;
    overlay.querySelector('#tut-subtitle').textContent = slide.subtitle;
    overlay.querySelector('#tut-details').textContent = slide.details;
    overlay.querySelector('#tut-dots').innerHTML = list
      .map((_, i) => `<span class="tut-dot${i === index ? ' on' : ''}"></span>`).join('');
    overlay.querySelector('#tut-prev').disabled = index === 0;
    const next = overlay.querySelector('#tut-next');
    next.textContent = index === list.length - 1 ? 'Got it ✓' : 'Next ▶';
  }

  function open(m) {
    if (!overlay) build();
    if (m === 'drawtest' || m === 'livedraw') mode = m;
    index = 0;
    overlay.classList.add('show');
    render();
    overlay.querySelector('.tut-card').focus?.();
    overlay.tabIndex = -1;
    overlay.querySelector('.tut-card').setAttribute('tabindex', '-1');
    overlay.querySelector('.tut-card').focus();
  }
  function close() { overlay?.classList.remove('show'); }

  return { open, close };
}

function injectStyle() {
  if (document.getElementById('tutorial-style')) return;
  const s = document.createElement('style');
  s.id = 'tutorial-style';
  s.textContent = `
    #tutorial-overlay { position: fixed; inset: 0; z-index: 60; display: none;
      place-items: center; padding: 20px; background: rgba(7,11,18,0.78);
      pointer-events: auto; font-family: 'Roboto Mono', ui-monospace, monospace; }
    #tutorial-overlay.show { display: grid; }
    #tutorial-overlay .tut-card { width: 780px; height: 620px; max-width: calc(100vw - 40px); max-height: calc(100vh - 24px);
      display: flex; flex-direction: column; overflow: hidden; border: 1px solid rgba(56,225,255,0.4); border-radius: 14px;
      background: ${C.panel}; box-shadow: 0 20px 60px rgba(0,0,0,0.55); color: ${C.fg};
      outline: none; }
    #tutorial-overlay .tut-head { display: flex; align-items: center; justify-content: space-between;
      gap: 10px; padding: 12px 14px; border-bottom: 1px solid ${C.line}; }
    #tutorial-overlay .tut-modes { display: flex; gap: 6px; }
    #tutorial-overlay .tut-modes button { padding: 6px 12px; border: 1px solid #33415a;
      border-radius: 7px; background: transparent; color: ${C.muted}; font: 700 11px 'Roboto Mono',monospace;
      letter-spacing: 0.5px; cursor: pointer; }
    #tutorial-overlay .tut-modes button.active { color: ${C.accent}; border-color: ${C.accent};
      background: rgba(253,224,71,0.08); }
    #tutorial-overlay .tut-close { width: 30px; height: 30px; border: 0; border-radius: 7px;
      background: transparent; color: ${C.muted}; font: 20px/1 'Roboto Mono',monospace; cursor: pointer; }
    #tutorial-overlay .tut-close:hover { color: ${C.accent}; }
    #tutorial-overlay .tut-stage { flex: 1 1 auto; min-height: 0; padding: 14px 18px 6px; }
    #tutorial-overlay .tut-tag { display: none; }
    #tutorial-overlay .tut-svg { height: 260px; border: 1px solid ${C.line}; border-radius: 10px;
      background: ${C.bg}; padding: 8px; }
    #tutorial-overlay .tut-svg > svg,
    #tutorial-overlay .tut-svg > img,
    #tutorial-overlay .tut-svg > video { display: block; width: 100%; height: 100%; object-fit: contain; }
    #tutorial-overlay .tut-title { margin: 14px 0 6px; font-size: 16px; color: ${C.accent};
      letter-spacing: 0.5px; }
    #tutorial-overlay .tut-subtitle { margin: 0 0 8px; font-size: 13px; line-height: 1.55;
      font-weight: 700; color: ${C.fg}; }
    #tutorial-overlay .tut-details { margin: 0 0 6px; font-size: 12px; line-height: 1.65;
      color: #cdd7e6; }
    #tutorial-overlay .tut-foot { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between;
      gap: 10px; padding: 10px 14px 14px; margin-top: auto; }
    #tutorial-overlay .tut-nav { padding: 8px 16px; border: 1px solid rgba(253,224,71,0.5);
      border-radius: 8px; background: rgba(7,62,177,0.5); color: ${C.fg};
      font: 700 12px 'Roboto Mono',monospace; cursor: pointer; }
    #tutorial-overlay .tut-nav:hover { border-color: ${C.accent}; color: ${C.accent}; }
    #tutorial-overlay .tut-nav:disabled { opacity: 0.35; cursor: default; }
    #tutorial-overlay .tut-dots { display: flex; gap: 6px; }
    #tutorial-overlay .tut-dot { width: 7px; height: 7px; border-radius: 50%;
      background: rgba(148,163,184,0.35); }
    #tutorial-overlay .tut-dot.on { background: ${C.accent}; }
    @media (max-height: 640px) {
      #tutorial-overlay { padding: 10px; }
      #tutorial-overlay .tut-card { height: calc(100vh - 20px); }
    }`;
  document.head.appendChild(s);
}
