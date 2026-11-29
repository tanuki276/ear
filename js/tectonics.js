(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  /**
   * Tectonic & Submarine Hotspot Island Engine
   * - Smooth continental plate drift (deterministic from seed)
   * - Continental rifting / splitting (creates sea channels -> allopatric speciation)
   * - Continental collision / merging (uplifts mountain ranges -> biotic interchange)
   * - Oceanic mantle hotspots spawning volcanic islands (birth -> growth -> subsidence -> island arcs)
   */
  class TectonicsSystem {
    constructor() {
      this.plates = [];
      this.hotspots = [];
      this.islands = [];
      this.nextPlateId = 1;
      this.nextIslandId = 1;
      this.splitCount = 0;
      this.collisionCount = 0;
      this.splitHistory = [];
      this.collisionHistory = [];
      this.islandHistory = [];
      this.orogenyField = new Float32Array(ME.CELL_COUNT); // accumulated collision mountain ridges
      this.staticNoise = new Float32Array(ME.CELL_COUNT);  // fine crustal relief
      this.ridgeNoise = new Float32Array(ME.CELL_COUNT);
      this.prevMajorRegions = 0;
      this.lastGeoYear = 0;
      this.geologicalStepInterval = 10; // update plates every 10 years
    }

    init(world, rng) {
      const W = world ? world.W : ME.GRID_W;
      const H = world ? world.H : ME.GRID_H;
      const N = W * H;
      if (this.orogenyField.length !== N) {
        this.orogenyField = new Float32Array(N);
        this.staticNoise = new Float32Array(N);
        this.ridgeNoise = new Float32Array(N);
      }
      this.plates = [];
      this.hotspots = [];
      this.islands = [];
      this.nextPlateId = 1;
      this.nextIslandId = 1;
      this.splitCount = 0;
      this.collisionCount = 0;
      this.splitHistory = [];
      this.collisionHistory = [];
      this.islandHistory = [];
      this.orogenyField.fill(0);
      this.lastGeoYear = 0;

      // Bake deterministic fine terrain detail & ridge noise fields
      const fbm = ME.createFBM(rng, 4);
      const ridge = ME.createFBM(rng, 3);
      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        for (let x = 0; x < W; x++) {
          const nx = x / W;
          const i = y * W + x;
          this.staticNoise[i] = fbm(nx * 1.35, ny * 1.35);
          this.ridgeNoise[i] = 1 - Math.abs(ridge(nx * 1.9 + 0.25, ny * 1.9 + 0.15));
        }
      }

      // Create 3 distinct drifting continental plates with rich tectonic geometry
      // Plate 1 (large west/central super-continent that is predisposed to rift/split around Y600-1400)
      // Plate 2 (east continent drifting slowly toward/past Plate 1 for eventual collision/interchange!)
      // Plate 3 (northern temperate-subpolar plate drifting gently)
      const shiftX = rng.range(0, W);
      const makeLobes = (count, spreadX, spreadY) => {
        const lobes = [];
        for (let k = 0; k < count; k++) {
          lobes.push({
            ox: rng.range(-spreadX, spreadX),
            oy: rng.range(-spreadY, spreadY),
            rx: rng.range(8.5, 13.5),
            ry: rng.range(7.0, 11.5),
            h: rng.range(0.42, 0.58),
          });
        }
        return lobes;
      };

      const p1 = {
        id: this.nextPlateId++,
        name: '西プレート',
        cx: ME.wrapX(shiftX + 24),
        cy: rng.range(26, 36),
        vx: rng.range(0.011, 0.017), // drifts east toward Plate 2
        vy: rng.range(-0.004, 0.004),
        lobes: [
          { ox: -7, oy: -3, rx: 12.5, ry: 11.5, h: 0.56 },
          { ox: 6, oy: 2, rx: 12.0, ry: 10.5, h: 0.55 },
          { ox: -2, oy: 7, rx: 11.0, ry: 8.5, h: 0.48 },
          ...makeLobes(2, 6, 5),
        ],
        riftProgress: 0,
        riftRate: rng.range(0.0011, 0.0016), // will cleanly rift & split after ~600-950 yrs!
        canSplit: true,
        splitCooldown: 0,
        collideCooldown: 0,
      };

      const p2 = {
        id: this.nextPlateId++,
        name: '東プレート',
        cx: ME.wrapX(shiftX + 68),
        cy: rng.range(25, 37),
        vx: rng.range(-0.016, -0.010), // drifts west -> meets West Plate in ~1,200-2,000 yrs!
        vy: rng.range(-0.004, 0.004),
        lobes: [
          { ox: -5, oy: -4, rx: 12.0, ry: 10.5, h: 0.56 },
          { ox: 6, oy: 3, rx: 12.5, ry: 11.0, h: 0.54 },
          { ox: 0, oy: -8, rx: 9.5, ry: 8.0, h: 0.46 },
          ...makeLobes(2, 6, 5),
        ],
        riftProgress: 0,
        riftRate: rng.range(0.00055, 0.00085), // secondary continental split in later millennia
        canSplit: true,
        splitCooldown: 0,
        collideCooldown: 0,
      };

      const p3 = {
        id: this.nextPlateId++,
        name: '北プレート',
        cx: ME.wrapX(shiftX + 46),
        cy: rng.range(13, 18),
        vx: rng.range(-0.008, 0.008),
        vy: rng.range(0.003, 0.006), // gently drifts equatorward
        lobes: [
          { ox: -5, oy: 0, rx: 10.0, ry: 7.2, h: 0.48 },
          { ox: 5, oy: 1, rx: 9.5, ry: 7.0, h: 0.47 },
        ],
        riftProgress: 0,
        riftRate: 0,
        canSplit: false,
        splitCooldown: 0,
        collideCooldown: 0,
      };

      this.plates.push(p1, p2, p3);

      // Initialize 3 oceanic mantle hotspots (fixed mantle plumes that spawn volcanic islands & arcs)
      for (let h = 0; h < 3; h++) {
        this.hotspots.push({
          id: h + 1,
          x: ME.wrapX(shiftX + 45 + h * 31 + rng.range(-6, 6)),
          y: rng.range(16, 48),
          driftVx: rng.range(0.006, 0.012) * (h % 2 === 0 ? 1 : -1),
          driftVy: rng.range(-0.003, 0.003),
          cooldown: rng.int(120, 260) + h * 90, // first islands appear organically in centuries 2-5
        });
      }

      this.rebuildElevation(world, 0.0, true);
      world.computeOceanCurrents();
      world.recomputeRegions(0.0, true);
      this.prevMajorRegions = this.countMajorRegions(world);
    }

    wrapDx(x1, x2) {
      let dx = x1 - x2;
      const W = ME.GRID_W;
      if (dx > W * 0.5) dx -= W;
      if (dx < -W * 0.5) dx += W;
      return dx;
    }

    countMajorRegions(world) {
      let cnt = 0;
      for (const sz of Object.values(world.regionSizes)) {
        if (sz >= 80) cnt++;
      }
      return cnt;
    }

    /**
     * Compose cell elevations from plates + collision orogeny + volcanic islands + fine noise.
     */
    rebuildElevation(world, seaLevel, isInit = false) {
      const W = ME.GRID_W;
      const H = ME.GRID_H;
      const N = ME.CELL_COUNT;

      // Preserve crater depressions & player volcanoes while updating tectonic base
      const prevElev = isInit ? null : new Float32Array(world.elev);

      // Compute plate contributions & overlap (for mountain building!)
      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        const latAbs = Math.abs(ny - 0.5) * 2;
        for (let x = 0; x < W; x++) {
          const i = y * W + x;

          let bestPlateH = 0;
          let secondPlateH = 0;

          for (let pi = 0; pi < this.plates.length; pi++) {
            const pl = this.plates[pi];
            let ph = 0;
            for (let li = 0; li < pl.lobes.length; li++) {
              const lb = pl.lobes[li];
              const lcx = ME.wrapX(pl.cx + lb.ox);
              const lcy = pl.cy + lb.oy;
              const dx = this.wrapDx(x, lcx) / lb.rx;
              const dy = (y - lcy) / lb.ry;
              const d2 = dx * dx + dy * dy;
              if (d2 < 1.35) {
                const falloff = Math.max(0, 1 - d2 / 1.35);
                const val = lb.h * falloff * falloff * (2 - falloff);
                if (val > ph) ph = val;
              }
            }

            // Apply active continental rift valley carving right through center of splitting plate!
            if (pl.canSplit && pl.riftProgress > 0.25) {
              const rdx = Math.abs(this.wrapDx(x, pl.cx));
              const riftW = 1.6 + pl.riftProgress * 3.8;
              if (rdx < riftW) {
                const rf = 1 - rdx / riftW;
                ph -= rf * pl.riftProgress * 0.42;
              }
            }

            if (ph > bestPlateH) {
              secondPlateH = bestPlateH;
              bestPlateH = ph;
            } else if (ph > secondPlateH) {
              secondPlateH = ph;
            }
          }

          // Base ocean floor (-0.36) + continental plate height + static fractal relief
          let e = -0.34 + bestPlateH * 1.12 + this.staticNoise[i] * 0.16;

          // Subtle shallow sill between nearby continents so Ice Age (-0.095) creates land bridges
          if (bestPlateH > 0.14 && secondPlateH > 0.10) {
            // Two plates approaching -> shallow shelf, and when truly overlapping -> OROGENY mountain uplift!
            const overlap = Math.min(bestPlateH, secondPlateH);
            if (overlap > 0.18) {
              const uplift = (overlap - 0.18) * 1.15;
              this.orogenyField[i] = Math.min(0.45, Math.max(this.orogenyField[i], uplift));
            }
            e = Math.max(e, -0.068 + (overlap - 0.10) * 0.85);
          }

          // Add tectonic ridge mountains on continental interiors + collision orogeny
          if (e > 0.05) {
            const mtn = Math.pow(Math.max(0, this.ridgeNoise[i] - 0.46) / 0.54, 2.0) * 0.38;
            e += mtn * Math.min(1, (e - 0.04) * 4.0);
          }
          e += this.orogenyField[i];

          // Add volcanic hotspot islands!
          for (let ii = 0; ii < this.islands.length; ii++) {
            const isl = this.islands[ii];
            if (isl.dead) continue;
            const dx = this.wrapDx(x, isl.x);
            const dy = y - isl.y;
            const d = Math.hypot(dx, dy);
            if (d < isl.radius * 1.55) {
              const f = Math.max(0, 1 - d / (isl.radius * 1.55));
              const islElev = -0.18 + isl.height * f * f;
              if (islElev > e) {
                e = islElev;
              }
            }
          }

          // Polar basin depression at top/bottom rows
          if (latAbs > 0.90) {
            e -= (latAbs - 0.90) * 1.3;
          }

          // Re-apply player craters & player-created volcanoes
          if (world.craterMask[i] > 20) {
            e -= (world.craterMask[i] / 255) * 0.16;
          }
          if (world.volcanoMask[i] === 1) {
            e = Math.max(e, seaLevel + 0.36);
          }

          // Smooth blending during geological updates so coastlines shift gracefully
          if (!isInit && prevElev) {
            e = prevElev[i] * 0.35 + e * 0.65;
          }
          world.elev[i] = ME.clamp(e, -0.95, 0.95);
        }
      }

      // Mark islandMask for fast insular-dwarfism / colonization checks
      if (world.islandMask) {
        world.islandMask.fill(0);
        for (const isl of this.islands) {
          if (isl.dead || isl.height < 0.20) continue;
          const rInt = Math.ceil(isl.radius + 1);
          const icx = Math.round(isl.x);
          const icy = Math.round(isl.y);
          for (let dy = -rInt; dy <= rInt; dy++) {
            const ty = icy + dy;
            if (ty < 1 || ty >= H - 1) continue;
            for (let dx = -rInt; dx <= rInt; dx++) {
              if (dx * dx + dy * dy > (isl.radius + 0.5) * (isl.radius + 0.5)) continue;
              const tx = ME.wrapX(icx + dx);
              const ti = ty * W + tx;
              if (world.elev[ti] >= seaLevel) {
                world.islandMask[ti] = isl.id;
              }
            }
          }
        }
      }
    }

    /**
     * Step continental drift, rifting/splitting, collision/orogeny, and submarine volcanic islands.
     * Called once every `geologicalStepInterval` years (10 years).
     */
    stepGeological(sim, onGeoEvent) {
      const dtYears = sim.year - this.lastGeoYear;
      if (dtYears < this.geologicalStepInterval) return;
      this.lastGeoYear = sim.year;

      const world = sim.world;
      const climate = sim.climate;
      const rng = sim.rng;
      const W = ME.GRID_W;
      const H = ME.GRID_H;

      // 1. Slow erosion of old collision mountain ridges
      for (let i = 0; i < this.orogenyField.length; i++) {
        if (this.orogenyField[i] > 0) {
          this.orogenyField[i] = Math.max(0, this.orogenyField[i] - 0.0025);
        }
      }

      // 2. Move continental plates & track split/collision
      const prevPlatePos = this.plates.map((p) => ({ id: p.id, cx: p.cx, cy: p.cy }));

      for (let pi = 0; pi < this.plates.length; pi++) {
        const pl = this.plates[pi];
        pl.cx = ME.wrapX(pl.cx + pl.vx * dtYears);
        pl.cy = ME.clamp(pl.cy + pl.vy * dtYears, 13, H - 14);
        if (pl.cy <= 14 || pl.cy >= H - 15) {
          pl.vy = -pl.vy;
        }
        if (pl.splitCooldown > 0) pl.splitCooldown -= dtYears;
        if (pl.collideCooldown > 0) pl.collideCooldown -= dtYears;

        // Advance internal rifting on splittable plates
        if (pl.canSplit && pl.splitCooldown <= 0 && this.plates.length < 6) {
          pl.riftProgress += pl.riftRate * dtYears;
          if (pl.riftProgress >= 1.0) {
            this.performPlateSplit(pl, sim, onGeoEvent);
          }
        }
      }

      // 3. Detect plate collisions (two separate plates approaching within suture threshold)
      for (let i = 0; i < this.plates.length; i++) {
        for (let j = i + 1; j < this.plates.length; j++) {
          const a = this.plates[i];
          const b = this.plates[j];
          if (a.collideCooldown > 0 || b.collideCooldown > 0) continue;
          const dx = this.wrapDx(a.cx, b.cx);
          const dy = a.cy - b.cy;
          const dist = Math.hypot(dx, dy);

          // Check if approaching each other and entering continental collision zone
          const relVx = a.vx - b.vx;
          const relVy = a.vy - b.vy;
          const closing = dx * relVx + dy * relVy < 0;

          if (dist < 16.5 && closing) {
            this.collisionCount++;
            a.collideCooldown = 560;
            b.collideCooldown = 560;

            const midX = ME.wrapX(b.cx + dx * 0.5);
            const midY = ME.clamp(b.cy + dy * 0.5, 4, H - 5);

            // Uplift collision mountain belt along suture!
            const r = 6;
            for (let oy = -r; oy <= r; oy++) {
              const ty = Math.round(midY + oy);
              if (ty < 1 || ty >= H - 1) continue;
              for (let ox = -r; ox <= r; ox++) {
                const d = Math.hypot(ox, oy);
                if (d > r) continue;
                const tx = ME.wrapX(Math.round(midX + ox));
                const ti = ty * W + tx;
                this.orogenyField[ti] = Math.min(0.48, this.orogenyField[ti] + (1 - d / r) * 0.28);
              }
            }

            const nx = dx / (dist || 1);
            const ny = dy / (dist || 1);
            a.vx = nx * rng.range(0.008, 0.014);
            b.vx = -nx * rng.range(0.008, 0.014);
            a.vy = ny * rng.range(0.002, 0.005);
            b.vy = -ny * rng.range(0.002, 0.005);
            a.canSplit = true;
            a.riftProgress = 0;
            a.splitCooldown = 340;
            a.riftRate = rng.range(0.0010, 0.0015);

            const rec = {
              year: sim.year,
              x: Math.round(midX),
              y: Math.round(midY),
              plates: [a.name, b.name],
              plateCenters: [
                { x: Math.round(a.cx), y: Math.round(a.cy) },
                { x: Math.round(b.cx), y: Math.round(b.cy) },
              ],
            };
            this.collisionHistory.push(rec);
            if (onGeoEvent) onGeoEvent('collision', rec);
          }
        }
      }

      // 4. Update submarine volcanic hotspots & island lifecycles
      this.stepHotspotsAndIslands(sim, dtYears, onGeoEvent);

      // 5. Rebuild elevation grid & ride terrestrial agents smoothly with plate drift
      const beforeRegions = world.regionId.slice();
      this.rebuildElevation(world, climate.seaLevel, false);
      world.computeOceanCurrents();
      world.recomputeRegions(climate.seaLevel, false);
      world.dirtyTerrain = true;

      // Gently nudge terrestrial agents along their nearest plate's displacement so they stay aboard drifting continents
      for (let i = 0; i < sim.eco.agents.length; i++) {
        const ag = sim.eco.agents[i];
        if (!ag.alive || ME.isMarineGuild(ag.guild) || ag.guild === ME.GUILD.FLYING) continue;
        // Find nearest plate
        let bestPl = null;
        let bestD = 9999;
        for (let pi = 0; pi < this.plates.length; pi++) {
          const pl = this.plates[pi];
          const d = Math.hypot(this.wrapDx(ag.x, pl.cx), ag.y - pl.cy);
          if (d < bestD) {
            bestD = d;
            bestPl = pl;
          }
        }
        if (bestPl && bestD < 20) {
          const nx = ME.wrapX(ag.x + bestPl.vx * dtYears);
          const ny = ME.clamp(ag.y + bestPl.vy * dtYears, 1.5, H - 2.5);
          const nci = Math.floor(ny) * W + Math.floor(nx);
          if (world.elev[nci] >= climate.seaLevel) {
            ag.x = nx;
            ag.y = ny;
          }
        }
      }

      // Rescue any terrestrial agent stranded by 1-cell coastline retreat onto an adjacent land cell
      for (let i = 0; i < sim.eco.agents.length; i++) {
        const ag = sim.eco.agents[i];
        if (!ag.alive || ME.isMarineGuild(ag.guild) || ag.guild === ME.GUILD.FLYING) continue;
        const cx = ME.wrapX(Math.floor(ag.x));
        const cy = ME.clampY(Math.floor(ag.y));
        if (world.elev[cy * W + cx] < climate.seaLevel) {
          for (let r = 1; r <= 3; r++) {
            let found = false;
            for (let dy = -r; dy <= r && !found; dy++) {
              const ty = ME.clampY(cy + dy);
              for (let dx = -r; dx <= r; dx++) {
                const tx = ME.wrapX(cx + dx);
                if (world.elev[ty * W + tx] >= climate.seaLevel) {
                  ag.x = tx + 0.5;
                  ag.y = ty + 0.5;
                  found = true;
                  break;
                }
              }
            }
            if (found) break;
          }
        }
      }

      // 6. Track island colonization (check if any terrestrial species now lives on a volcanic island!)
      for (const isl of this.islands) {
        if (isl.dead) continue;
        let onIslandAgents = 0;
        for (let i = 0; i < sim.eco.agents.length; i++) {
          const ag = sim.eco.agents[i];
          if (!ag.alive || ME.isMarineGuild(ag.guild)) continue;
          const ci = ME.clampY(Math.floor(ag.y)) * W + ME.wrapX(Math.floor(ag.x));
          if (world.islandMask[ci] === isl.id) {
            onIslandAgents++;
            if (!isl.colonized) {
              isl.colonized = true;
              isl.colonizedYear = sim.year;
              const sp = sim.eco.speciesMap.get(ag.speciesId);
              isl.firstColonizer = sp ? sp.name : ag.speciesId;
              if (onGeoEvent) {
                onGeoEvent('island_colonized', {
                  year: sim.year,
                  islandId: isl.id,
                  islandName: isl.name,
                  speciesName: isl.firstColonizer,
                  x: Math.round(isl.x),
                  y: Math.round(isl.y),
                });
              }
            }
          }
        }
        isl.currentPop = onIslandAgents;
      }

      // Suppress unused warning
      void prevPlatePos;
      void beforeRegions;
    }

    performPlateSplit(pl, sim, onGeoEvent) {
      const rng = sim.rng;
      this.splitCount++;
      pl.riftProgress = 0;
      pl.splitCooldown = 750;
      pl.canSplit = false;

      // Split lobes into western half & eastern half
      const leftLobes = [];
      const rightLobes = [];
      for (const lb of pl.lobes) {
        if (lb.ox <= 0) leftLobes.push(Object.assign({}, lb, { ox: lb.ox + 2.5, rx: lb.rx * 0.88 }));
        else rightLobes.push(Object.assign({}, lb, { ox: lb.ox - 2.5, rx: lb.rx * 0.88 }));
      }
      if (leftLobes.length === 0) leftLobes.push({ ox: 0, oy: 0, rx: 9.5, ry: 9.0, h: 0.50 });
      if (rightLobes.length === 0) rightLobes.push({ ox: 0, oy: 0, rx: 9.5, ry: 9.0, h: 0.50 });

      const splitX = pl.cx;
      const splitY = pl.cy;

      pl.lobes = leftLobes;
      pl.cx = ME.wrapX(splitX - 5.5);
      pl.vx = -rng.range(0.012, 0.018);

      const newPlate = {
        id: this.nextPlateId++,
        name: `分裂大陸-${this.nextPlateId - 1}`,
        cx: ME.wrapX(splitX + 5.5),
        cy: ME.clamp(splitY + rng.range(-2, 2), 14, ME.GRID_H - 15),
        vx: rng.range(0.012, 0.018),
        vy: rng.range(-0.004, 0.004),
        lobes: rightLobes,
        riftProgress: 0,
        riftRate: 0,
        canSplit: false,
        splitCooldown: 900,
        collideCooldown: 120,
      };
      this.plates.push(newPlate);

      const rec = {
        year: sim.year,
        x: Math.round(splitX),
        y: Math.round(splitY),
        parentName: pl.name,
        childName: newPlate.name,
      };
      this.splitHistory.push(rec);
      if (onGeoEvent) onGeoEvent('split', rec);
    }

    stepHotspotsAndIslands(sim, dtYears, onGeoEvent) {
      const world = sim.world;
      const climate = sim.climate;
      const rng = sim.rng;
      const W = ME.GRID_W;
      const H = ME.GRID_H;

      // Update existing volcanic islands (growth -> mature -> subsidence)
      for (const isl of this.islands) {
        if (isl.dead) continue;
        isl.age += dtYears;

        // Drift island slowly away from mantle hotspot (forms island arcs!)
        isl.x = ME.wrapX(isl.x + isl.vx * dtYears);
        isl.y = ME.clamp(isl.y + isl.vy * dtYears, 8, H - 9);

        if (isl.age < isl.growthDuration) {
          // Growth phase: submarine volcano builds up
          const prog = isl.age / isl.growthDuration;
          isl.height = 0.30 + isl.maxHeight * Math.sin(prog * Math.PI * 0.5);
          isl.radius = isl.baseRadius * (0.72 + 0.38 * prog);
        } else if (isl.age < isl.growthDuration + isl.matureDuration) {
          // Mature stable island
          isl.height = 0.30 + isl.maxHeight;
          isl.radius = isl.baseRadius * 1.1;
        } else {
          // Erosion & subsidence back into shallow seamount/reef
          const subAge = isl.age - (isl.growthDuration + isl.matureDuration);
          const frac = subAge / isl.subsideDuration;
          isl.height = Math.max(0.08, (0.30 + isl.maxHeight) * (1 - frac * 0.85));
          isl.radius = Math.max(1.2, isl.baseRadius * (1.1 - frac * 0.55));
          if (frac >= 1.0) {
            isl.dead = true;
            isl.sunkYear = sim.year;
            if (onGeoEvent) {
              onGeoEvent('island_sunk', {
                year: sim.year,
                islandId: isl.id,
                islandName: isl.name,
                x: Math.round(isl.x),
                y: Math.round(isl.y),
              });
            }
          }
        }
      }

      // Check hotspots for spawning new volcanic islands in open ocean
      const activeCount = this.islands.filter((i) => !i.dead).length;
      for (const hs of this.hotspots) {
        hs.cooldown -= dtYears;
        if (hs.cooldown > 0 || activeCount >= 6) continue;

        // Find open ocean cell near hotspot
        let spawnX = ME.wrapX(hs.x + rng.range(-5, 5));
        let spawnY = ME.clamp(hs.y + rng.range(-4, 4), 10, H - 11);
        const ci = Math.floor(spawnY) * W + Math.floor(spawnX);

        // Must be open deep/shallow ocean (not on top of existing continent)
        if (world.elev[ci] >= climate.seaLevel - 0.04) {
          hs.cooldown = 40;
          hs.x = ME.wrapX(hs.x + rng.range(-12, 12));
          continue;
        }

        const id = this.nextIslandId++;
        const radius = rng.range(2.6, 3.8);
        const isl = {
          id,
          name: `火山島-${id}`,
          birthYear: sim.year,
          sunkYear: null,
          x: spawnX,
          y: spawnY,
          vx: hs.driftVx,
          vy: hs.driftVy,
          age: 0,
          baseRadius: radius,
          radius: radius * 0.72,
          height: 0.34,
          maxHeight: rng.range(0.18, 0.32),
          growthDuration: rng.int(80, 140),
          matureDuration: rng.int(320, 560),
          subsideDuration: rng.int(260, 420),
          colonized: false,
          colonizedYear: null,
          firstColonizer: null,
          endemicSpecies: [],
          currentPop: 0,
          dead: false,
        };
        this.islands.push(isl);
        this.islandHistory.push({
          id: isl.id,
          name: isl.name,
          birthYear: sim.year,
          x: Math.round(spawnX),
          y: Math.round(spawnY),
          radius: Math.round(radius * 10) / 10,
        });

        // Fresh volcanic rock: barren lava initially + fertile soil once cooled!
        const rInt = Math.ceil(radius + 1);
        const icx = Math.round(spawnX);
        const icy = Math.round(spawnY);
        for (let dy = -rInt; dy <= rInt; dy++) {
          const ty = icy + dy;
          if (ty < 1 || ty >= H - 1) continue;
          for (let dx = -rInt; dx <= rInt; dx++) {
            if (dx * dx + dy * dy > radius * radius) continue;
            const tx = ME.wrapX(icx + dx);
            const ti = ty * W + tx;
            world.veg[ti] = 0;
            world.vegStage[ti] = 0;
            world.burnTimer[ti] = 18; // cools in ~1.5 yrs, then fertile volcanic soil
            world.fertility[ti] = 1.45;
          }
        }

        hs.cooldown = rng.int(220, 420);
        if (onGeoEvent) {
          onGeoEvent('island_born', {
            year: sim.year,
            islandId: isl.id,
            islandName: isl.name,
            x: Math.round(spawnX),
            y: Math.round(spawnY),
            sizeCells: Math.round(Math.PI * radius * radius),
          });
        }
      }
    }

    serialize() {
      return {
        plates: JSON.parse(JSON.stringify(this.plates)),
        hotspots: JSON.parse(JSON.stringify(this.hotspots)),
        islands: JSON.parse(JSON.stringify(this.islands)),
        nextPlateId: this.nextPlateId,
        nextIslandId: this.nextIslandId,
        splitCount: this.splitCount,
        collisionCount: this.collisionCount,
        splitHistory: this.splitHistory.slice(-40),
        collisionHistory: this.collisionHistory.slice(-40),
        islandHistory: this.islandHistory.slice(-60),
        lastGeoYear: this.lastGeoYear,
        orogenyField: Array.from(this.orogenyField, (v) => Math.round(v * 1000) / 1000),
      };
    }

    deserialize(d, world, rng) {
      if (!d) return;
      this.plates = d.plates || [];
      this.hotspots = d.hotspots || [];
      this.islands = d.islands || [];
      this.nextPlateId = d.nextPlateId || 1;
      this.nextIslandId = d.nextIslandId || 1;
      this.splitCount = d.splitCount || 0;
      this.collisionCount = d.collisionCount || 0;
      this.splitHistory = d.splitHistory || [];
      this.collisionHistory = d.collisionHistory || [];
      this.islandHistory = d.islandHistory || [];
      this.lastGeoYear = d.lastGeoYear || 0;
      if (d.orogenyField) this.orogenyField.set(d.orogenyField);

      // Re-bake deterministic static noise from PRNG or fallback
      if (rng) {
        const tmpRng = new ME.PRNG(rng.initialSeed);
        const fbm = ME.createFBM(tmpRng, 4);
        const ridge = ME.createFBM(tmpRng, 3);
        const W = ME.GRID_W;
        const H = ME.GRID_H;
        for (let y = 0; y < H; y++) {
          const ny = y / (H - 1);
          for (let x = 0; x < W; x++) {
            const nx = x / W;
            const i = y * W + x;
            this.staticNoise[i] = fbm(nx * 1.35, ny * 1.35);
            this.ridgeNoise[i] = 1 - Math.abs(ridge(nx * 1.9 + 0.25, ny * 1.9 + 0.15));
          }
        }
      }
      void world;
    }
  }

  ME.TectonicsSystem = TectonicsSystem;
})(window);
