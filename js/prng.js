(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  /**
   * Deterministic Mulberry32 PRNG with serializable state.
   */
  class PRNG {
    constructor(seed) {
      this.initialSeed = PRNG.normalizeSeed(seed);
      this.state = this.initialSeed >>> 0;
    }

    static normalizeSeed(seed) {
      if (typeof seed === 'number' && Number.isFinite(seed)) {
        return (Math.floor(seed) >>> 0) || 1;
      }
      if (typeof seed === 'string' && seed.length > 0) {
        let h = 2166136261 >>> 0;
        for (let i = 0; i < seed.length; i++) {
          h ^= seed.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        return (h >>> 0) || 1;
      }
      return 20260419;
    }

    next() {
      let t = (this.state += 0x6d2b79f5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }

    range(min, max) {
      return min + (max - min) * this.next();
    }

    int(min, maxInclusive) {
      return min + Math.floor(this.next() * (maxInclusive - min + 1));
    }

    gaussian(mean = 0, std = 1) {
      let u = 0;
      let v = 0;
      while (u === 0) u = this.next();
      while (v === 0) v = this.next();
      const z = Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
      return mean + z * std;
    }

    pick(arr) {
      if (!arr || arr.length === 0) return undefined;
      return arr[Math.floor(this.next() * arr.length)];
    }

    serialize() {
      return { initialSeed: this.initialSeed, state: this.state >>> 0 };
    }

    static deserialize(obj) {
      const p = new PRNG(obj ? obj.initialSeed : 20260419);
      if (obj && typeof obj.state === 'number') {
        p.state = obj.state >>> 0;
      }
      return p;
    }
  }

  /**
   * 2D deterministic periodic-X value noise for cylindrical planet wrapping.
   */
  class ValueNoise2D {
    constructor(rng, gridW = 32, gridH = 32) {
      this.gw = gridW;
      this.gh = gridH;
      this.table = new Float32Array(gridW * gridH);
      for (let i = 0; i < this.table.length; i++) {
        this.table[i] = rng.next() * 2 - 1;
      }
    }

    sample(x, y) {
      const gx = ((x % this.gw) + this.gw) % this.gw;
      const gy = ((y % this.gh) + this.gh) % this.gh;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const x1 = (x0 + 1) % this.gw;
      const y1 = (y0 + 1) % this.gh;
      const fx = gx - x0;
      const fy = gy - y0;
      const u = fx * fx * (3 - 2 * fx);
      const v = fy * fy * (3 - 2 * fy);

      const n00 = this.table[y0 * this.gw + x0];
      const n10 = this.table[y0 * this.gw + x1];
      const n01 = this.table[y1 * this.gw + x0];
      const n11 = this.table[y1 * this.gw + x1];

      const nx0 = n00 + (n10 - n00) * u;
      const nx1 = n01 + (n11 - n01) * u;
      return nx0 + (nx1 - nx0) * v;
    }
  }

  function createFBM(rng, octaves = 4) {
    const layers = [];
    for (let i = 0; i < octaves; i++) {
      const scale = 1 << i;
      layers.push({
        noise: new ValueNoise2D(rng, 12 * scale, 8 * scale),
        amp: Math.pow(0.5, i),
        freqX: 12 * scale,
        freqY: 8 * scale,
      });
    }
    return function fbm(nx, ny) {
      let sum = 0;
      let norm = 0;
      for (let i = 0; i < layers.length; i++) {
        const L = layers[i];
        sum += L.noise.sample(nx * L.freqX, ny * L.freqY) * L.amp;
        norm += L.amp;
      }
      return sum / norm;
    };
  }

  ME.PRNG = PRNG;
  ME.ValueNoise2D = ValueNoise2D;
  ME.createFBM = createFBM;
})(window);
