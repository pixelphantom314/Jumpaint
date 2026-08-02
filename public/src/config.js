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
  GROUND_Y:  0,
  BG_COLOR:  0x1E2735,  // BasePaint background (fallback if palette[0] missing).
  ACCENT:    0xfde047,  // BasePaint accent (yellow).
  HEADER:    0x073eb1,  // BasePaint header (blue).
  ALPHA_TEST: 0.5,      // avoids z-fighting between stacked transparent quads.

  // --- camera ---
  // 2:1 dimetric game-iso. For TRUE isometric use Math.atan(1 / Math.SQRT2) (35.264 deg).
  ISO_PITCH: Math.atan(0.5),
  ISO_YAW:   Math.PI / 4,
  ORTHO_VIEW: 14,       // half-height (world units) the ortho frustum shows; smaller = zoomed in.
  PLAY_VIEW:  6,        // tighter frustum while playing (follows the character).
  FOLLOW_LERP: 0.15,    // camera-follow smoothing per frame.
  EXPLODE_MS: 1400,
  EXPLODE_STAGGER_MS: 90,
  LOCK_MS: 900,

  // --- movement (grid-hop, no physics) ---
  HOP_MS: 160,
  HOP_HEIGHT: 0.35,
  PLAYER_LIFT: 0.15,
  DROP_RANGE: 1,        // layers you can safely drop through.

  // --- fall / difficulty (the main dial for feel) ---
  FALL_INTERVAL: 6000,  // ms between gap-closes.
  FALL_DURATION: 1200,  // ms for a group to descend one layer.
  CRUSH_GRACE: 120,     // ms leeway before a crush registers.

  // --- content ---
  DAYS: [1086, 500],    // pre-baked days shipped with the build (extend as baked).
  START_DAY: 1086,
};

// Derived
export const CELL_W = CFG.PLANE_W / CFG.GRID_N;
