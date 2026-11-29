(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  class World {
    constructor(rng, tectonics = null) {
      this.W = ME.GRID_W;
      this.H = ME.GRID_H;
      this.N = this.W * this.H;
      ME.CELL_COUNT = this.N;

      // Primary terrain & climate grids
      this.elev = new Float32Array(this.N);       // -1.0 .. +1.0
      this.temp = new Float32Array(this.N);       // Celsius
      this.moisture = new Float32Array(this.N);   // 0 .. 1
      this.veg = new Float32Array(this.N);        // 0 .. 1 terrestrial biomass
      this.vegStage = new Uint8Array(this.N);     // 0=bare, 1=grass, 2=shrub, 3=forest
      this.fertility = new Float32Array(this.N);  // 0.2 .. 2.0
      this.plankton = new Float32Array(this.N);   // 0 .. 1 marine biomass
      this.carrion = new Float32Array(this.N);    // 0 .. 3 decomposing carcass biomass for scavengers
      this.carrionFreshness = new Float32Array(this.N); // 0 .. 1 freshness (Improvement 14)
      this.insectDensity = new Float32Array(this.N);    // 0 .. 1 background insect/microbe layer (Improvement 12)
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
      this.islandMask = new Uint16Array(this.N);  // volcanic hotspot island ID (0 = none)
      this.regionId = new Int16Array(this.N);     // connected land mass ID (-1 = ocean)
      this.baseRegionId = new Int16Array(this.N); // baseline continent ID for migration tracking
      this.marineRegionId = new Int16Array(this.N); // connected ocean/inland-sea basin ID (-1 = land)

      this.regionNames = {};
      this.regionSizes = {};
      this.marineRegionSizes = {};
      this.baseRegionNames = {};
      this.baseRegionSizes = {};
      this.landCount = 0;
      this.vegetatedLandCount = 0;
      this.iceCount = 0;
      this.forestCount = 0;
      this.desertCount = 0;
      this.dirtyTerrain = true;

      if (rng) {
        this.generate(rng, tectonics);
      }
    }

    idx(x, y) {
      return y * this.W + x;
    }

    generate(rng, tectonics = null) {
      this.fertility.fill(1.0);
      this.veg.fill(0);
      this.vegStage.fill(0);
      this.carrion.fill(0);
      this.carrionFreshness.fill(0);
      this.insectDensity.fill(0);
      this.burnTimer.fill(0);
      this.floodTimer.fill(0);
      this.rainBoost.fill(0);
      this.fire.fill(0);
      this.craterMask.fill(0);
      this.volcanoMask.fill(0);
      this.islandMask.fill(0);
      this.snowCover.fill(0);
      this.marineRegionId.fill(-1);

      if (tectonics) {
        tectonics.init(this, rng);
      } else {
        // Fallback non-tectonic generation
        const tmpTec = new ME.TectonicsSystem();
        tmpTec.init(this, rng);
      }

      // Slight spatial fertility variation
      for (let i = 0; i < this.N; i++) {
        this.fertility[i] = 0.94 + rng.next() * 0.14;
      }
      this.dirtyTerrain = true;
    }

    computeOceanCurrents() {
      const W = this.W;
      const H = this.H;
      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        const lat = (ny - 0.5) * 2;
        const absLat = Math.abs(lat);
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
      const islVote = [];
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
        let vIslId = 0;

        while (qh < qt) {
          const cur = queue[qh++];
          const cx = cur % W;
          const cy = (cur - cx) / W;
          cnt++;
          sx += cx;
          sy += cy;
          if (this.islandMask[cur] > 0) vIslId = this.islandMask[cur];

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
        islVote.push(vIslId);
      }

      this.regionSizes = {};
      this.regionNames = {};
      const order = sizes.map((sz, id) => ({ id, sz, cx: sumX[id], cy: sumY[id], vIslId: islVote[id] }));
      order.sort((a, b) => b.sz - a.sz);

      const usedNames = new Set();
      for (let k = 0; k < order.length; k++) {
        const o = order[k];
        this.regionSizes[o.id] = o.sz;
        let name;
        if (o.vIslId > 0 && o.sz < 80) {
          name = `火山島-${o.vIslId}`;
        } else if (o.sz >= 130) {
          if (o.cy < H * 0.30 && !usedNames.has('北大陸')) name = '北大陸';
          else if (o.cy > H * 0.72 && !usedNames.has('南大陸')) name = '南大陸';
          else if (o.cx < W * 0.5 && !usedNames.has('西大陸')) name = '西大陸';
          else if (!usedNames.has('東大陸')) name = '東大陸';
          else if (!usedNames.has('中央大陸')) name = '中央大陸';
          else name = `第${k + 1}大陸`;
        } else if (o.sz >= 26) {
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

      // Connected marine basin flood-fill (Improvement 12: inland sea / ancient lake isolation)
      const mreg = this.marineRegionId;
      mreg.fill(-1);
      const mSizes = [];
      let mNext = 0;
      for (let i = 0; i < N; i++) {
        if (mreg[i] !== -1 || this.elev[i] >= seaLevel) continue;
        const id = mNext++;
        let qh = 0;
        let qt = 0;
        queue[qt++] = i;
        mreg[i] = id;
        let cnt = 0;
        while (qh < qt) {
          const cur = queue[qh++];
          const cx = cur % W;
          const cy = (cur - cx) / W;
          cnt++;
          const n1 = cy * W + ((cx + 1) % W);
          const n2 = cy * W + ((cx + W - 1) % W);
          if (mreg[n1] === -1 && this.elev[n1] < seaLevel) {
            mreg[n1] = id;
            queue[qt++] = n1;
          }
          if (mreg[n2] === -1 && this.elev[n2] < seaLevel) {
            mreg[n2] = id;
            queue[qt++] = n2;
          }
          if (cy > 0) {
            const n3 = (cy - 1) * W + cx;
            if (mreg[n3] === -1 && this.elev[n3] < seaLevel) {
              mreg[n3] = id;
              queue[qt++] = n3;
            }
          }
          if (cy < H - 1) {
            const n4 = (cy + 1) * W + cx;
            if (mreg[n4] === -1 && this.elev[n4] < seaLevel) {
              mreg[n4] = id;
              queue[qt++] = n4;
            }
          }
        }
        mSizes.push(cnt);
      }
      // Remap marine IDs so 0 is always the largest main ocean, >=1 are isolated inland seas/lakes
      const mOrder = mSizes.map((sz, id) => ({ id, sz })).sort((a, b) => b.sz - a.sz);
      const remap = new Int16Array(mNext);
      this.marineRegionSizes = {};
      for (let k = 0; k < mOrder.length; k++) {
        remap[mOrder[k].id] = k;
        this.marineRegionSizes[k] = mOrder[k].sz;
      }
      if (mNext > 0) {
        for (let i = 0; i < N; i++) {
          if (mreg[i] >= 0) mreg[i] = remap[mreg[i]];
        }
      }
    }

    getMarineZone(ci, seaLevel) {
      const t = this.temp[ci];
      const e = this.elev[ci];
      if (t < 4.0) return 'polar_sea';
      if (e < seaLevel - 0.34) return 'deep_sea';
      if (e >= seaLevel - 0.16) return 'shallow_sea';
      return 'pelagic';
    }

    getOceanSectorName(x, y) {
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      const i = cy * this.W + cx;
      const mrid = this.marineRegionId[i];
      if (mrid > 0) {
        const msz = this.marineRegionSizes[mrid] || 0;
        if (msz > 0 && msz <= 45) return `古代湖-${mrid}`;
        if (msz > 0 && msz < this.N * 0.14) return `内海-${mrid}`;
      }
      const ns = cy < this.H * 0.33 ? '北' : cy > this.H * 0.67 ? '南' : '赤道';
      const ew = cx < this.W * 0.5 ? '西' : '東';
      return `${ns}${ew}海域`;
    }

    getLocationName(x, y) {
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      const i = cy * this.W + cx;
      if (this.islandMask[i] > 0 && this.regionId[i] >= 0 && (this.regionSizes[this.regionId[i]] || 0) < 85) {
        return `火山島-${this.islandMask[i]}`;
      }
      const rid = this.regionId[i];
      if (rid >= 0 && this.regionNames[rid]) {
        return this.regionNames[rid];
      }
      return this.getOceanSectorName(cx, cy);
    }

    /**
     * Strictly habitat-matched location name (Fix 3):
     * Terrestrial species always resolve to a landmass/island name; marine species always resolve to an ocean sector.
     */
    getLocationNameForGuild(x, y, isMarine) {
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      if (isMarine) {
        return this.getOceanSectorName(cx, cy);
      }
      const i = cy * this.W + cx;
      if (this.regionId[i] >= 0) {
        return this.getLocationName(cx, cy);
      }
      // Snap to nearest land cell within radius 6
      for (let r = 1; r <= 6; r++) {
        for (let dy = -r; dy <= r; dy++) {
          const ty = ME.clampY(cy + dy);
          for (let dx = -r; dx <= r; dx++) {
            const tx = ME.wrapX(cx + dx);
            const ti = ty * this.W + tx;
            if (this.regionId[ti] >= 0) {
              return this.getLocationName(tx, ty);
            }
          }
        }
      }
      return '沿岸陸域';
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
        carrion: toArr(this.carrion, 2),
        carrionFreshness: toArr(this.carrionFreshness, 2),
        insectDensity: toArr(this.insectDensity, 2),
        snowCover: toArr(this.snowCover, 2),
        fire: toArr(this.fire, 2),
        burnTimer: toArr(this.burnTimer, 1),
        floodTimer: toArr(this.floodTimer, 1),
        rainBoost: toArr(this.rainBoost, 2),
        craterMask: Array.from(this.craterMask),
        volcanoMask: Array.from(this.volcanoMask),
        islandMask: Array.from(this.islandMask),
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
      if (data.carrion) this.carrion.set(data.carrion);
      if (data.carrionFreshness) this.carrionFreshness.set(data.carrionFreshness);
      if (data.insectDensity) this.insectDensity.set(data.insectDensity);
      this.snowCover.set(data.snowCover);
      this.fire.set(data.fire);
      this.burnTimer.set(data.burnTimer);
      this.floodTimer.set(data.floodTimer);
      this.rainBoost.set(data.rainBoost);
      this.craterMask.set(data.craterMask);
      this.volcanoMask.set(data.volcanoMask);
      if (data.islandMask) this.islandMask.set(data.islandMask);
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
