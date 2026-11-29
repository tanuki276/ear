(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  ME.GRID_W = 96;
  ME.GRID_H = 64;
  ME.CELL_COUNT = ME.GRID_W * ME.GRID_H;
  ME.TICKS_PER_YEAR = 12; // 1 tick = 1 month
  ME.MAX_AGENTS = 2800;
  ME.STORAGE_KEY = 'mini_earth_v1';
  ME.SLOTS_KEY = 'mini_earth_slots_v1';

  ME.TERRAIN = {
    DEEP_OCEAN: 0,
    SHALLOW_SEA: 1,
    PLAINS: 2,
    FOREST: 3,
    DESERT: 4,
    SNOW: 5,
    ICE: 6,
    MOUNTAIN: 7,
    CRATER: 8,
    SCORCHED: 9,
    VOLCANO: 10,
  };

  ME.TERRAIN_NAMES = {
    0: '深海',
    1: '浅瀬',
    2: '平地',
    3: '森林',
    4: '砂漠',
    5: '雪原',
    6: '氷床',
    7: '高山',
    8: 'クレーター',
    9: '焦土・溶岩',
    10: '火山',
  };

  // Expanded guilds covering primordial origin + 5 new ecological roles
  ME.GUILD = {
    ZOOPLANKTON: 'zooplankton',
    FISH: 'fish',
    MPRED: 'mpred',
    HERB: 'herb',
    CARN: 'carn',
    FLYING: 'flying',
    SMALL: 'small',
    SCAVENGER: 'scavenger',
    GIANT: 'giant',
    INTELLIGENT: 'intelligent',
  };

  ME.GUILD_NAMES = {
    zooplankton: '動物プランクトン',
    fish: '魚群',
    mpred: '捕食魚',
    herb: '草食獣',
    carn: '肉食獣',
    flying: '飛行種',
    small: '小型種',
    scavenger: '腐肉食種',
    giant: '巨体種',
    intelligent: '知性種',
  };

  ME.GUILD_PREFIX = {
    zooplankton: 'Z',
    fish: 'F',
    mpred: 'P',
    herb: 'H',
    carn: 'C',
    flying: 'A',
    small: 'S',
    scavenger: 'V',
    giant: 'G',
    intelligent: 'I',
  };

  ME.GUILD_ORDER = [
    'zooplankton',
    'fish',
    'mpred',
    'herb',
    'carn',
    'small',
    'flying',
    'scavenger',
    'giant',
    'intelligent',
  ];

  ME.isMarineGuild = function (g) {
    return g === 'zooplankton' || g === 'fish' || g === 'mpred';
  };

  ME.isTerrestrialGuild = function (g) {
    return !ME.isMarineGuild(g);
  };

  ME.ERAS = {
    PRIMORDIAL: '原始海洋期',
    FISH: '魚類の時代',
    LANDFALL: '上陸期',
    TERRESTRIAL: '陸上拡大期',
    GIANT: '巨体種の時代',
    INTELLIGENT: '知性種の時代',
  };

  ME.SEASONS = ['冬', '冬', '春', '春', '春', '夏', '夏', '夏', '秋', '秋', '秋', '冬'];

  // Primordial Ocean initial species: ONLY marine zooplankton at Year 0!
  ME.PRIMORDIAL_SPECIES = [
    {
      id: 'Z0',
      code: 'Z-01',
      name: '原始動物プランクトン',
      guild: 'zooplankton',
      diet: 'plankton',
      parentId: null,
      originYear: 0,
      color: '#7da89f',
      baseTraits: { speed: 0.20, size: 0.16, coldTol: 0.48, heatTol: 0.50, nocturnal: 0.35, sociality: 0.45 },
      originBiome: 'ocean',
    },
  ];

  // Earth-derived naturalistic palettes per guild
  ME.SPECIES_PALETTES = {
    zooplankton: ['#7da89f', '#6b9a9e', '#8ab59e', '#7691a6'],
    fish: ['#6ba8b5', '#92c9b8', '#7094bf', '#a3c9c7', '#5a8f96', '#84b2a8', '#6a89a8'],
    mpred: ['#c97b3e', '#d9a452', '#a85a32', '#bf8548', '#b56338', '#8f5236'],
    herb: ['#d9c98e', '#c8a66e', '#a8c28c', '#d4b483', '#b8bca6', '#dfd0a8', '#98b498', '#c4b898'],
    carn: ['#c95c48', '#a83e32', '#d47452', '#94483a', '#c77c46', '#b8543d', '#823c34'],
    flying: ['#d6d2c2', '#a8b8c2', '#c8b494', '#8ea498', '#c2a68a', '#b6c4ba'],
    small: ['#c4b888', '#b09a74', '#9ab082', '#bfa892', '#a6a494', '#c9be9c'],
    scavenger: ['#8e8274', '#7a6c5e', '#9c8c72', '#6e685c', '#a39178'],
    giant: ['#6e8f64', '#9e7a48', '#846854', '#5c7a5c', '#a85a3e', '#7e8860'],
    intelligent: ['#e6c88a', '#d4a46a', '#c9945a', '#dec07c'],
  };

  ME.clamp = function (v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  };

  ME.wrapX = function (x) {
    const W = ME.GRID_W;
    return ((x % W) + W) % W;
  };

  ME.clampY = function (y) {
    return y < 0 ? 0 : y >= ME.GRID_H ? ME.GRID_H - 1 : y;
  };

  ME.isWaterTerrain = function (t) {
    return t === ME.TERRAIN.DEEP_OCEAN || t === ME.TERRAIN.SHALLOW_SEA;
  };

  // ==========================================================================
  // Geological world-age scale (Fix 3): the simulation runs in tick years,
  // but the world also carries a "world age" on an Earth-like geological
  // timescale (~4.6 billion years total). A compressive power curve maps
  // tick years -> world-age years so that early eras span billions of years
  // while the total stays Earth-proportioned, WITHOUT waiting real eons:
  //   tick 124 (animal landfall)  -> ~4.00e9 years (approx. Earth's landfall)
  //   tick 536                    -> ~4.40e9 years (intelligence gate, ~96%)
  //   tick 3000                   -> ~4.55e9 years
  //   tick -> infinity            ->  4.60e9 years (asymptote)
  // ==========================================================================
  ME.WORLD_AGE_MAX_YEARS = 4.6e9;
  ME.WORLD_AGE_CURVE_A = 12.2;
  ME.WORLD_AGE_CURVE_B = 0.817;
  ME.WORLD_AGE_INTELLIGENCE_GATE = 4.4e9; // intelligent species never emerge before this world age
  ME.WORLD_AGE_GIANT_GATE = 4.0e9; // giant species band opens at this world age (well before intelligence)

  ME.worldAgeYears = function (tickYears) {
    const t = Math.max(0, tickYears || 0);
    if (t <= 0) return 0;
    const u = Math.pow(t / ME.WORLD_AGE_CURVE_A, ME.WORLD_AGE_CURVE_B);
    return ME.WORLD_AGE_MAX_YEARS * (1 - 1 / (1 + u));
  };

  // Inverse of ME.worldAgeYears (for reporting / tests).
  ME.tickYearsForWorldAge = function (worldAgeYears) {
    const y = ME.clamp(worldAgeYears || 0, 0, ME.WORLD_AGE_MAX_YEARS * 0.999999);
    const f = y / ME.WORLD_AGE_MAX_YEARS;
    const u = f / (1 - f);
    return ME.WORLD_AGE_CURVE_A * Math.pow(u, 1 / ME.WORLD_AGE_CURVE_B);
  };

  // Human-readable geological age label. Coarse （億年） while the age is
  // huge, finer （万年） as the curve flattens toward the present.
  ME.formatWorldAge = function (worldAgeYears) {
    const y = Math.max(0, Math.round(worldAgeYears || 0));
    if (y < 1e8) {
      const man = Math.floor(y / 1e4);
      const rest = y % 1e4;
      return man > 0 ? `${man.toLocaleString('en-US')}万${rest > 0 ? rest.toLocaleString('en-US') : ''}年` : `${y.toLocaleString('en-US')}年`;
    }
    const oku = Math.floor(y / 1e8);
    const man = Math.floor((y % 1e8) / 1e4);
    if (man > 0) return `${oku}億${man.toLocaleString('en-US')}万年`;
    return `${oku}億年`;
  };

  ME.worldAgeLabel = function (tickYears) {
    return ME.formatWorldAge(ME.worldAgeYears(tickYears));
  };
})(window);
