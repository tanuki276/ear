(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  ME.GRID_W = 96;
  ME.GRID_H = 64;
  ME.CELL_COUNT = ME.GRID_W * ME.GRID_H;
  ME.TICKS_PER_YEAR = 12; // 1 tick = 1 month
  ME.MAX_AGENTS = 3200;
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

  // Muted, earth-derived cartographic palette (RGB)
  ME.TERRAIN_RGB = {
    0: [24, 52, 74],     // Deep ocean
    1: [44, 88, 110],    // Shallow sea
    2: [122, 132, 86],   // Plains (modulated by veg)
    3: [54, 89, 58],     // Forest
    4: [176, 152, 108],  // Desert
    5: [212, 218, 218],  // Snowfield
    6: [176, 198, 208],  // Ice / sea ice
    7: [108, 104, 96],   // Mountain rock
    8: [84, 76, 70],     // Crater
    9: [72, 46, 38],     // Scorched / cooling lava
    10: [112, 54, 42],   // Volcano
  };

  ME.GUILD = {
    HERB: 'herb',
    CARN: 'carn',
    FISH: 'fish',
    MPRED: 'mpred',
  };

  ME.GUILD_NAMES = {
    herb: '草食獣',
    carn: '肉食獣',
    fish: '魚群',
    mpred: '捕食魚',
  };

  ME.SEASONS = ['冬', '冬', '春', '春', '春', '夏', '夏', '夏', '秋', '秋', '秋', '冬'];

  ME.REGION_BASE_NAMES = [
    '西大陸',
    '東大陸',
    '北大陸',
    '南大陸',
    '中央諸島',
    '外縁列島',
    '極北台地',
    '赤道諸島',
    '環海孤島',
  ];

  ME.INITIAL_SPECIES = [
    {
      id: 'H0',
      code: 'H-01',
      name: '草原草食獣（原種）',
      guild: 'herb',
      parentId: null,
      originYear: 0,
      color: '#d9c98e',
      baseTraits: { speed: 0.48, size: 0.48, coldTol: 0.45, heatTol: 0.48, nocturnal: 0.25 },
      originBiome: 'plains',
    },
    {
      id: 'C0',
      code: 'C-01',
      name: '平原肉食獣（原種）',
      guild: 'carn',
      parentId: null,
      originYear: 0,
      color: '#c95c48',
      baseTraits: { speed: 0.58, size: 0.55, coldTol: 0.46, heatTol: 0.48, nocturnal: 0.45 },
      originBiome: 'plains',
    },
    {
      id: 'F0',
      code: 'M-01',
      name: '沿岸回遊魚（原種）',
      guild: 'fish',
      parentId: null,
      originYear: 0,
      color: '#8cc2bd',
      baseTraits: { speed: 0.50, size: 0.35, coldTol: 0.50, heatTol: 0.50, nocturnal: 0.30 },
      originBiome: 'ocean',
    },
    {
      id: 'P0',
      code: 'P-01',
      name: '外洋捕食魚（原種）',
      guild: 'mpred',
      parentId: null,
      originYear: 0,
      color: '#d48b45',
      baseTraits: { speed: 0.60, size: 0.65, coldTol: 0.50, heatTol: 0.50, nocturnal: 0.50 },
      originBiome: 'ocean',
    },
  ];

  // Naturalistic, clearly distinguishable species colors for speciation
  ME.SPECIES_PALETTES = {
    herb: ['#e4e8e2', '#c8a66e', '#a8c28c', '#d4b483', '#b5b8a3', '#dfd0a8', '#98b498'],
    carn: ['#a83e32', '#d47452', '#8f4a3d', '#c78846', '#e09a78', '#783c36', '#b85b3f'],
    fish: ['#6ba8b5', '#9ed4be', '#7496bf', '#a3c9c7', '#5a8f96'],
    mpred: ['#c96f32', '#e0a952', '#a85232', '#bf8548', '#8f5236'],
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
})(window);
