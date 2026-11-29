(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  class World {
    constructor(rng) {
      this.W = ME.GRID_W;
      this.H = ME.GRID_H;
      this.N = ME.CELL_COUNT;

      // Primary terrain & climate grids
      this.elev = new Float32Array(this.N);       // -1.0 .. +1.0
      this.temp = new Float32Array(this.N);       // Celsius
      this.moisture = new Float32Array(this.N);   // 0 .. 1
      this.veg = new Float32Array(this.N);        // 0 .. 1 terrestrial biomass
      this.vegStage = new Uint8Array(this.N);     // 0=bare, 1=grass, 2=shrub, 3=forest
      this.fertility = new Float32Array(this.N);  // 0.2 .. 2.0
      this.plankton = new Float32Array(this.N);   // 0 .. 1 marine biomass
      this.upwelling = new Float32Array(this.N);  // 0 .. 1 ocean nutrient current intensity
      this.currentX = new Float32Array(this.N);
      this.currentY = new Float32Array(this.N);

      this.terrain = new Uint8Array(this.N);
      this.snowCover = new Float32Array(this.N);  // 0 .. 1
      this.fire = new Float32Array(this.N);       // 0 .. 1
      this.burnTimer = new Float32Array(this.N);  // remaining ticks as scorched
      this.floodTimer = new Float32Array(this.N); // remaining ticks flooded
      this.rainBoost = new Float32Array(this.N);  // -0.6 .. +0.7 regional moisture anomaly
      this.craterMask = new Uint8Array(this.N);   // 0..255 residual crater depth
      this.volcanoMask = new Uint8Array(this.N);  // 0 or 1
      this.regionId = new Int16Array(this.N);     // connected land mass ID (-1 = ocean)
      this.baseRegionId = new Int16Array(this.N); // baseline continent ID at seaLevel=0 for migration detection

      this.regionNames = {};
      this.regionSizes = {};
      this.baseRegionNames = {};
      this.landCount = 0;
      this.iceCount = 0;
      this.forestCount = 0;
      this.desertCount = 0;
      this.dirtyTerrain = true;

      if (rng) {
        this.generate(rng);
      }
    }

    idx(x, y) {
      return y * this.W + x;
    }

    generate(rng) {
      const W = this.W;
      const H = this.H;
      const fbm = ME.createFBM(rng, 4);
      const ridgeNoise = ME.createFBM(rng, 3);
      const detailNoise = ME.createFBM(rng, 2);

      // Construct 2 main continents + 1 smaller polar/southern continent with a guaranteed shallow strait
      // Seed-randomized tectonic centers for variety while ensuring reliable ecological structure
      const shiftX = rng.range(0, 1);
      const westCx = (0.24 + shiftX) % 1;
      const eastCx = (0.71 + shiftX) % 1;
      const northCx = (0.48 + shiftX) % 1;
      const westCy = rng.range(0.38, 0.56);
      const eastCy = rng.range(0.36, 0.58);
      const northCy = rng.range(0.16, 0.25);

      // Shallow bridge sill connecting west and east continents around mid-latitude
      const straitX = ((westCx + eastCx) * 0.5) % 1;
      const straitY = (westCy + eastCy) * 0.5;

      const wrapDist = (x1, x2) => {
        let dx = Math.abs(x1 - x2);
        if (dx > 0.5) dx = 1 - dx;
        return dx;
      };

      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        const latAbs = Math.abs(ny - 0.5) * 2; // 0 equator .. 1 pole
        for (let x = 0; x < W; x++) {
          const nx = x / W;
          const i = y * W + x;

          // Continental lobes
          const dW = Math.hypot(wrapDist(nx, westCx) * 1.45, (ny - westCy) * 1.35);
          const dE = Math.hypot(wrapDist(nx, eastCx) * 1.35, (ny - eastCy) * 1.30);
          const dN = Math.hypot(wrapDist(nx, northCx) * 1.80, (ny - northCy) * 2.10);

          const lobeW = Math.max(0, 0.58 - dW * 1.15);
          const lobeE = Math.max(0, 0.62 - dE * 1.12);
          const lobeN = Math.max(0, 0.44 - dN * 1.25);

          let base = Math.max(lobeW, lobeE, lobeN) - 0.23;

          // Add procedural continental coastline & terrain noise
          const n1 = fbm(nx * 1.15, ny * 1.15);
          const n2 = detailNoise(nx * 2.6, ny * 2.6);
          base += n1 * 0.32 + n2 * 0.08;

          // Carve an ocean channel between west and east continents with a shallow submerged sill (-0.064)
          // so that at normal sea level (0) they are separated, and during Ice Age (-0.095) a land bridge emerges!
          const dChannelX = wrapDist(nx, (westCx + 0.235) % 1);
          const channelWidth = 0.060;
          if (dChannelX < channelWidth) {
            const t = 1 - dChannelX / channelWidth;
            // Near straitY, leave shallow shelf (-0.062..-0.075); elsewhere deeper water
            const dStraitY = Math.abs(ny - straitY);
            if (dStraitY < 0.09) {
              const sillTarget = -0.062 - 0.014 * (dStraitY / 0.09);
              base = Math.min(base, sillTarget + n2 * 0.008);
              base = Math.max(base, -0.082);
            } else {
              base -= t * 0.36;
            }
          }

          // Also carve opposite side oceanic trench so continents don't wrap into one supercontinent
          const oppChannelX = wrapDist(nx, (westCx + 0.74) % 1);
          if (oppChannelX < 0.075) {
            const t = 1 - oppChannelX / 0.075;
            base -= t * 0.42;
          }

          // Polar ocean slightly depressed at very top/bottom edge
          if (latAbs > 0.88) {
            base -= (latAbs - 0.88) * 1.4;
          }

          // Mountain ranges along continental interiors (ridge noise)
          if (base > 0.06) {
            const ridge = 1 - Math.abs(ridgeNoise(nx * 1.8 + 0.3, ny * 1.8 + 0.2));
            const mtn = Math.pow(Math.max(0, ridge - 0.45) / 0.55, 2.0) * 0.52;
            base += mtn * Math.min(1, (base - 0.05) * 4.5);
          }

          this.elev[i] = ME.clamp(base, -0.95, 0.95);
          this.fertility[i] = 1.0 + n2 * 0.12;
          this.burnTimer[i] = 0;
          this.floodTimer[i] = 0;
          this.rainBoost[i] = 0;
          this.fire[i] = 0;
          this.craterMask[i] = 0;
          this.volcanoMask[i] = 0;
          this.snowCover[i] = 0;
        }
      }

      this.computeOceanCurrents();
      this.recomputeRegions(0.0, true);
      this.dirtyTerrain = true;
    }

    computeOceanCurrents() {
      const W = this.W;
      const H = this.H;
      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        const lat = (ny - 0.5) * 2; // -1 north pole .. +1 south pole
        const absLat = Math.abs(lat);
        // Trade winds near equator (westward), westerlies in mid-latitudes (eastward)
        const baseVx = absLat < 0.38 ? -0.8 : absLat < 0.78 ? 0.9 : -0.4;
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const e = this.elev[i];
          if (e >= 0.05) {
            this.currentX[i] = 0;
            this.currentY[i] = 0;
            this.upwelling[i] = 0;
            continue;
          }
          // Coastal deflection + upwelling along western margins of continents
          const eRight = this.elev[y * W + ME.wrapX(x + 1)];
          const eLeft = this.elev[y * W + ME.wrapX(x - 1)];
          const eUp = this.elev[ME.clampY(y - 1) * W + x];
          const eDown = this.elev[ME.clampY(y + 1) * W + x];

          let vx = baseVx;
          let vy = 0;
          if (eRight > 0 && vx > 0) {
            vy = lat >= 0 ? 0.7 : -0.7;
            vx *= 0.25;
          } else if (eLeft > 0 && vx < 0) {
            vy = lat >= 0 ? -0.7 : 0.7;
            vx *= 0.25;
          }
          this.currentX[i] = vx;
          this.currentY[i] = vy;

          // Upwelling strongest near continental shelves & equatorial divergence
          const nearCoast = (eRight > -0.02 || eLeft > -0.02 || eUp > -0.02 || eDown > -0.02) ? 1 : 0;
          const shelf = e > -0.22 ? 0.55 : 0.15;
          const eqDiv = absLat < 0.12 ? 0.45 : 0;
          const midGyre = (absLat > 0.32 && absLat < 0.52) ? 0.25 : 0;
          this.upwelling[i] = ME.clamp(shelf + nearCoast * 0.4 + eqDiv + midGyre, 0.1, 1.0);
        }
      }
    }

    recomputeRegions(seaLevel, saveAsBaseline = false) {
      const W = this.W;
      const H = this.H;
      const N = this.N;
      const reg = this.regionId;
      reg.fill(-1);

      const queue = new Int32Array(N);
      const sizes = [];
      const sumX = [];
      const sumY = [];
      let nextId = 0;

      for (let i = 0; i < N; i++) {
        if (reg[i] !== -1 || this.elev[i] < seaLevel) continue;
        const id = nextId++;
        let qh = 0;
        let qt = 0;
        queue[qt++] = i;
        reg[i] = id;
        let cnt = 0;
        let sx = 0;
        let sy = 0;

        while (qh < qt) {
          const cur = queue[qh++];
          const cx = cur % W;
          const cy = (cur - cx) / W;
          cnt++;
          sx += cx;
          sy += cy;

          // 4-neighbor flood fill (periodic X)
          const n1 = cy * W + ((cx + 1) % W);
          const n2 = cy * W + ((cx + W - 1) % W);
          if (reg[n1] === -1 && this.elev[n1] >= seaLevel) {
            reg[n1] = id;
            queue[qt++] = n1;
          }
          if (reg[n2] === -1 && this.elev[n2] >= seaLevel) {
            reg[n2] = id;
            queue[qt++] = n2;
          }
          if (cy > 0) {
            const n3 = (cy - 1) * W + cx;
            if (reg[n3] === -1 && this.elev[n3] >= seaLevel) {
              reg[n3] = id;
              queue[qt++] = n3;
            }
          }
          if (cy < H - 1) {
            const n4 = (cy + 1) * W + cx;
            if (reg[n4] === -1 && this.elev[n4] >= seaLevel) {
              reg[n4] = id;
              queue[qt++] = n4;
            }
          }
        }
        sizes.push(cnt);
        sumX.push(sx / cnt);
        sumY.push(sy / cnt);
      }

      this.regionSizes = {};
      this.regionNames = {};
      // Sort regions by size descending to assign meaningful cardinal continent names
      const order = sizes.map((sz, id) => ({ id, sz, cx: sumX[id], cy: sumY[id] }));
      order.sort((a, b) => b.sz - a.sz);

      const usedNames = new Set();
      for (let k = 0; k < order.length; k++) {
        const o = order[k];
        this.regionSizes[o.id] = o.sz;
        let name;
        if (o.sz >= 140) {
          if (o.cy < H * 0.30 && !usedNames.has('北大陸')) name = '北大陸';
          else if (o.cy > H * 0.72 && !usedNames.has('南大陸')) name = '南大陸';
          else if (o.cx < W * 0.5 && !usedNames.has('西大陸')) name = '西大陸';
          else if (!usedNames.has('東大陸')) name = '東大陸';
          else if (!usedNames.has('中央大陸')) name = '中央大陸';
          else name = `第${k + 1}大陸`;
        } else if (o.sz >= 30) {
          if (o.cy < H * 0.35 && !usedNames.has('北部諸島')) name = '北部諸島';
          else if (o.cy > H * 0.65 && !usedNames.has('南部諸島')) name = '南部諸島';
          else if (!usedNames.has('中央諸島')) name = '中央諸島';
          else name = `外縁島-${k + 1}`;
        } else {
          name = `小島-${o.id + 1}`;
        }
        usedNames.add(name);
        this.regionNames[o.id] = name;
      }

      if (saveAsBaseline) {
        this.baseRegionId.set(reg);
        this.baseRegionNames = Object.assign({}, this.regionNames);
        this.baseRegionSizes = Object.assign({}, this.regionSizes);
      }
    }

    getLocationName(x, y) {
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      const i = cy * this.W + cx;
      const rid = this.regionId[i];
      if (rid >= 0 && this.regionNames[rid]) {
        return this.regionNames[rid];
      }
      // Ocean sector name
      const ns = cy < this.H * 0.33 ? '北' : cy > this.H * 0.67 ? '南' : '赤道';
      const ew = cx < this.W * 0.5 ? '西' : '東';
      return `${ns}${ew}海域`;
    }

    serialize() {
      const toArr = (ta, digits = 3) => {
        const out = new Array(ta.length);
        const m = Math.pow(10, digits);
        for (let i = 0; i < ta.length; i++) {
          out[i] = Math.round(ta[i] * m) / m;
        }
        return out;
      };
      return {
        elev: toArr(this.elev, 4),
        veg: toArr(this.veg, 3),
        vegStage: Array.from(this.vegStage),
        fertility: toArr(this.fertility, 2),
        plankton: toArr(this.plankton, 3),
        snowCover: toArr(this.snowCover, 2),
        fire: toArr(this.fire, 2),
        burnTimer: toArr(this.burnTimer, 1),
        floodTimer: toArr(this.floodTimer, 1),
        rainBoost: toArr(this.rainBoost, 2),
        craterMask: Array.from(this.craterMask),
        volcanoMask: Array.from(this.volcanoMask),
        baseRegionId: Array.from(this.baseRegionId),
        baseRegionNames: this.baseRegionNames,
        baseRegionSizes: this.baseRegionSizes,
      };
    }

    deserialize(data, seaLevel) {
      if (!data) return;
      this.elev.set(data.elev);
      this.veg.set(data.veg);
      this.vegStage.set(data.vegStage);
      this.fertility.set(data.fertility);
      this.plankton.set(data.plankton);
      this.snowCover.set(data.snowCover);
      this.fire.set(data.fire);
      this.burnTimer.set(data.burnTimer);
      this.floodTimer.set(data.floodTimer);
      this.rainBoost.set(data.rainBoost);
      this.craterMask.set(data.craterMask);
      this.volcanoMask.set(data.volcanoMask);
      if (data.baseRegionId) this.baseRegionId.set(data.baseRegionId);
      if (data.baseRegionNames) this.baseRegionNames = Object.assign({}, data.baseRegionNames);
      if (data.baseRegionSizes) this.baseRegionSizes = Object.assign({}, data.baseRegionSizes);
      this.computeOceanCurrents();
      this.recomputeRegions(seaLevel, false);
      this.dirtyTerrain = true;
    }
  }

  ME.World = World;
})(window);
