// config.js — single source of truth for every tunable in Canvas Collapse.
// Gameplay "feel" lives here; touch these before touching game logic.

export const CFG = {
  // --- data / binning (mirrored by scripts/build_islands.py) ---
  ISLAND_COUNT: 30,   // K target islands per day (bins).
  GRID_N:       64,   // intended bake grid. The GAME reads the actual grid from
                      // islands.json, so changing this alone does nothing until
                      // you re-bake:  build_islands.py --grid <this value>


  // --- world / render ---
  PLANE_W:   10,        // world size of one 256px island plane.
  LAYER_GAP: 1.2,       // vertical spacing between stacked islands.
  GROUND_Y:  0,         // the bottom/canvas surface; layer 0 starts one gap above it.
  BG_COLOR:  0x1E2735,  // BasePaint background (fallback if palette[0] missing).
  ACCENT:    0xfde047,  // BasePaint accent (yellow).
  HEADER:    0x073eb1,  // BasePaint header (blue).
  ALPHA_TEST: 0.5,      // avoids z-fighting between stacked transparent quads.
  PLATFORM_DEPTH_CELLS: 1,
  BOTTOM_TINT: 0xc0c0c0, // same island silhouette, only slightly darkened

  // --- camera ---
  // 2:1 dimetric game-iso. For TRUE isometric use Math.atan(1 / Math.SQRT2) (35.264 deg).
  ISO_PITCH: Math.atan(1 / Math.SQRT2),
  ISO_YAW:   Math.PI / 4,
  ORTHO_VIEW: 14,       // half-height (world units) the ortho frustum shows; smaller = zoomed in.
  PLAY_VIEW:  3.2,      // close third-person gameplay view.
  FOLLOW_LERP: 0.15,    // camera-follow smoothing per frame.
  CAMERA_SIDE_OFFSET: 0.72, // keeps the auto camera dimetric while staying behind the player.
  CAMERA_LOOK_AHEAD: 1.8,   // world units the camera looks ahead of the character.
  EXPLODE_MS: 1400,
  EXPLODE_STAGGER_MS: 90,
  LOCK_MS: 900,
  // Inspection modes are selected with ?mode=world or ?mode=character.
  // These legacy flags remain for compatibility with older cached modules.
  WORLD_PHYSICS_ONLY: false,
  CHARACTER_PHYSICS_INSPECTION: false,

  // --- movement / physics ---
  MAX_LIVES: 30,              // restored whenever a new level checkpoint is reached.
  PLAN_TIME: 500,
  // Temporary planning-stage paint budget. Keep this as one dial until the
  // BasePaint-style quota rules are finalized.
  PLAN_DRAW_CELL_LIMIT: 2000,
  PLAN_DRAW_BRUSH_MAX: 8,
  LIVE_DRAW_TIME: 45,         // seconds available for one emergency ink pause.
  LIVE_DRAW_CELL_LIMIT: 200,   // smaller mid-game charge than the planning budget.
  LIVE_DRAW_CHARGES: 10,       // one emergency platform per run for the experiment.
  MOVE_SPEED: 5.2,
  JUMP_SPEED: 7.2,
  JUMP_BASE_CELLS: 0,         // horizontal jump distance = run-up cells (symmetric); 0 run-up = vertical hop.
  JUMP_CELLS_PER_MOMENTUM: 1, // symmetric rule: each completed run-up cell adds one jump cell.
  JUMP_MAX_CELLS: 20,         // reserved future safety cap; currently not applied.
  MOMENTUM_MAX_CELLS: 3,      // reserved future safety cap; currently not applied.
  JUMP_HEIGHT_CELLS_PER_MOMENTUM: 1, // each run-up cell adds one cell to apex height.
  GRAVITY: 18,
  JUMP_COOLDOWN: 0.12,
  PLAYER_LIFT: 0.04,
  FALL_Y: -0.8,         // crossing the bottom surface counts as a lost life.
  LEVEL_BORDER_CELLS: 1, // safe margin beyond the baked canvas before a life is lost.

  // Day 1086 is currently a 53-layer world: four 13-layer sections plus the
  // final WIP at layer 52. These are array positions before any player-drawn
  // layers are inserted; the runtime shifts them when that happens.
  LEVEL_CHECKPOINT_LAYERS: [13, 26, 39],
  FINAL_WIP_INDEX: 52,

  // --- fall / difficulty (the main dial for feel) ---
  FALL_INTERVAL: 1700,  // ms between collapse steps; matches the fall duration for a continuous wave.
  FALL_DURATION: 40000,  // ms for a group to descend one layer.
  WIN_FALL_DURATION: 900, // ms per remaining collapse step after the final WIP is reached.
  CRUSH_GRACE: 120,     // ms leeway before a crush registers.

  // --- content ---
  DAYS: [1086, 500, 0], // pre-baked days shipped with the build (extend as baked).
  START_DAY: 1086,
};

// --- difficulty presets (Controls › SET UP) ---------------------------------
// Tuned against the Solvability_Test Build Report for Day 1086: the world needs
// ~355 drawable pixels and 21 bridges (ink charges) to be fully solvable. All
// three tiers stay SOLVABLE, tightening the margin each step:
//   • total plan pixels  ≥ 355   (Plan mode budget)
//   • ink charges        ≥ 21    (Live Draw budget; the binding constraint)
//   • per-charge pixels kept generous so any single bridge still fits in one pause
// Lives, fall speed and the plan / ink timers shrink alongside.
export const DIFFICULTIES = {
  easy: {
    label: 'EASY', blurb: 'Roomy — ~2.5× the pixels/charges needed, slow fall, long timers.',
    MAX_LIVES: 30,
    PLAN_DRAW_CELL_LIMIT: 900,   // total plan-mode pixel budget
    LIVE_DRAW_CHARGES: 40,       // emergency-ink pauses
    LIVE_DRAW_CELL_LIMIT: 100,   // pixels per pause (covers any single bridge)
    FALL_DURATION: 52000, FALL_INTERVAL: 2200,
    PLAN_TIME: 600,              // planning seconds per level
    LIVE_DRAW_TIME: 60,          // seconds per emergency-ink pause
  },
  normal: {
    label: 'NORMAL', blurb: 'Balanced — ~1.5× the minimum, medium fall and timers.',
    MAX_LIVES: 18,
    PLAN_DRAW_CELL_LIMIT: 550,
    LIVE_DRAW_CHARGES: 28,
    LIVE_DRAW_CELL_LIMIT: 80,
    FALL_DURATION: 38000, FALL_INTERVAL: 1500,
    PLAN_TIME: 420,
    LIVE_DRAW_TIME: 45,
  },
  hard: {
    label: 'HARD', blurb: 'Barely enough — just above the 355px / 21-charge minimum, fast fall, short timers.',
    MAX_LIVES: 8,
    PLAN_DRAW_CELL_LIMIT: 400,   // only ~13% over the 355px minimum
    LIVE_DRAW_CHARGES: 22,       // only one spare bridge over the 21 needed
    LIVE_DRAW_CELL_LIMIT: 60,
    FALL_DURATION: 24000, FALL_INTERVAL: 1100,
    PLAN_TIME: 240,
    LIVE_DRAW_TIME: 30,
  },
};
export const DEFAULT_DIFFICULTY = 'normal';
// Keys DIFFICULTIES entries write into CFG when a tier is applied.
export const DIFFICULTY_KEYS = [
  'MAX_LIVES', 'PLAN_DRAW_CELL_LIMIT', 'LIVE_DRAW_CHARGES', 'LIVE_DRAW_CELL_LIMIT',
  'FALL_DURATION', 'FALL_INTERVAL', 'PLAN_TIME', 'LIVE_DRAW_TIME',
];

// Derived
export const CELL_W = CFG.PLANE_W / CFG.GRID_N;
