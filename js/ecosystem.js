(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});
  const G = ME.GUILD;
  const T = ME.TERRAIN;

  class Ecosystem {
    constructor() {
      this.agents = [];
      this.nextAgentId = 1;
      this.species = [];
      this.speciesMap = new Map();
      this.speciesSeq = { herb: 1, carn: 1, fish: 1, mpred: 1 };

      this.kaiju = [];
      this.nextKaijuId = 1;

      // Fast O(N) spatial hash linked list
      this.cellHead = new Int32Array(ME.CELL_COUNT);
      this.agentNext = new Int32Array(ME.MAX_AGENTS + 512);

      // Speciation & epidemic & migration trackers
      this.isolationScore = {};
      this.epidemicTrack = {}; // speciesId -> { active, cases, deaths, x, y, startYear }
      this.totalEpidemics = 0;
      this.landBridgeMigrations = [];
      this.migrationRecorded = new Set(); // "speciesId:from->to"
      this.recentDisasterCause = { cause: '環境変動・飢餓', year: -100 };
    }

    init(world, climate, rng) {
      this.agents = [];
      this.nextAgentId = 1;
      this.species = [];
      this.speciesMap.clear();
      this.speciesSeq = { herb: 1, carn: 1, fish: 1, mpred: 1 };
      this.kaiju = [];
      this.nextKaijuId = 1;
      this.isolationScore = {};
      this.epidemicTrack = {};
      this.totalEpidemics = 0;
      this.landBridgeMigrations = [];
      this.migrationRecorded.clear();
      this.recentDisasterCause = { cause: '環境変動・飢餓', year: -100 };

      // Register initial 4 species
      for (const def of ME.INITIAL_SPECIES) {
        const sp = {
          id: def.id,
          code: def.code,
          name: def.name,
          guild: def.guild,
          parentId: def.parentId,
          originYear: 0,
          extinctYear: null,
          extinctCause: null,
          color: def.color,
          baseTraits: Object.assign({}, def.baseTraits),
          meanTraits: Object.assign({}, def.baseTraits),
          count: 0,
          peakCount: 0,
          originBiome: def.originBiome,
          originBaseRegion: -1,
          visitedBaseRegions: [],
          wasAlive: true,
        };
        this.species.push(sp);
        this.speciesMap.set(sp.id, sp);
      }

      // Find habitable land cells & habitable ocean cells
      const landCells = [];
      const oceanCells = [];
      const W = world.W;
      const H = world.H;

      // Identify largest initial continent so initial terrestrial life starts on main continents
      let mainRegion = -1;
      let maxSz = -1;
      for (const [rid, sz] of Object.entries(world.regionSizes)) {
        if (sz > maxSz) {
          maxSz = sz;
          mainRegion = Number(rid);
        }
      }

      for (let y = 2; y < H - 2; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (world.elev[i] >= climate.seaLevel) {
            if (world.veg[i] > 0.25 && world.temp[i] > 2 && world.temp[i] < 32) {
              landCells.push({ x, y, i, rid: world.baseRegionId[i] });
            }
          } else {
            if (world.plankton[i] > 0.28 && world.temp[i] > 0) {
              oceanCells.push({ x, y, i });
            }
          }
        }
      }

      // Seed herbivores across continents (mostly main continent + secondary continent for future speciation,
      // while leaving some continents/islands either lightly populated or distinct!)
      const primaryLand = landCells.filter((c) => c.rid === mainRegion);
      const otherLand = landCells.filter((c) => c.rid !== mainRegion);
      const herbPool = primaryLand.length >= 40 ? primaryLand : landCells;

      const spH = this.speciesMap.get('H0');
      const spC = this.speciesMap.get('C0');
      spH.originBaseRegion = mainRegion;
      spC.originBaseRegion = mainRegion;
      if (mainRegion >= 0) {
        spH.visitedBaseRegions.push(mainRegion);
        spC.visitedBaseRegions.push(mainRegion);
      }

      // 320 initial herbivores (260 on main continent, 60 on other continent if available so isolation starts naturally,
      // OR keep one continent initially open if there are 3+ regions for clear land-bridge colonization!)
      const regionIds = Object.keys(world.regionSizes).map(Number).sort((a, b) => world.regionSizes[b] - world.regionSizes[a]);
      const secondRegion = regionIds.length >= 2 ? regionIds[1] : -1;
      // Put herbivores on main continent only (and optionally 3rd if exists) so second continent is a clear target for Ice Age land-bridge migration!
      // Wait: putting a small group on main continent only guarantees that when seaLevel drops during Ice Age, crossing to the second continent is unmistakably observable AND speciation happens both by biome (cold/arid/alpine on main continent) AND on newly colonized continents!
      // Let's seed 85% on main continent, and if there is a 3rd continent, 15% there; keep 2nd continent pristine or lightly seeded?
      // Actually: if 2nd continent has no terrestrial species at year 0, then in normal 1000-yr run without ice age, biome speciation still occurs on main continent (north snow/tundra, central forest, subtropical desert, mountain), AND when Ice Age creates a land bridge, terrestrial animals flood into the 2nd continent!
      const seedLand = herbPool.length > 30 ? herbPool : landCells;

      for (let k = 0; k < 360 && seedLand.length > 0; k++) {
        const c = rng.pick(seedLand);
        this.spawnAgent('H0', c.x + rng.next(), c.y + rng.next(), null, rng, world, true);
      }
      // 38 initial carnivores (~10:1 trophic pyramid)
      for (let k = 0; k < 38 && seedLand.length > 0; k++) {
        const c = rng.pick(seedLand);
        this.spawnAgent('C0', c.x + rng.next(), c.y + rng.next(), null, rng, world, true);
      }
      // 300 initial fish schools
      for (let k = 0; k < 300 && oceanCells.length > 0; k++) {
        const c = rng.pick(oceanCells);
        this.spawnAgent('F0', c.x + rng.next(), c.y + rng.next(), null, rng, world, true);
      }
      // 34 initial marine predators
      for (let k = 0; k < 34 && oceanCells.length > 0; k++) {
        const c = rng.pick(oceanCells);
        this.spawnAgent('P0', c.x + rng.next(), c.y + rng.next(), null, rng, world, true);
      }

      this.recomputeSpeciesStats(0, null);
    }

    spawnAgent(speciesId, x, y, parentTraits, rng, world, randomAge = false) {
      if (this.agents.length >= ME.MAX_AGENTS) return null;
      const sp = this.speciesMap.get(speciesId);
      if (!sp) return null;

      const base = parentTraits || sp.baseTraits;
      const mutate = (val, sd) => ME.clamp(val + rng.gaussian(0, sd), 0.05, 0.95);
      const sd = parentTraits ? 0.042 : 0.055;

      const traits = {
        speed: mutate(base.speed, sd),
        size: mutate(base.size, sd),
        coldTol: mutate(base.coldTol, sd),
        heatTol: mutate(base.heatTol, sd),
        nocturnal: mutate(base.nocturnal, sd * 0.7),
      };

      const isCarn = sp.guild === G.CARN || sp.guild === G.MPRED;
      const isMarine = sp.guild === G.FISH || sp.guild === G.MPRED;
      const maxAge = (isMarine ? 9 : 13) + traits.size * 8;
      const age = randomAge ? rng.range(0.5, maxAge * 0.65) : 0;

      const wx = ME.wrapX(x);
      const wy = ME.clamp(y, 0.5, ME.GRID_H - 1.5);
      const ci = Math.floor(wy) * ME.GRID_W + Math.floor(wx);

      const agent = {
        id: this.nextAgentId++,
        speciesId,
        guild: sp.guild,
        x: wx,
        y: wy,
        vx: rng.range(-0.3, 0.3),
        vy: rng.range(-0.3, 0.3),
        migX: 0,
        migY: 0,
        migTimer: 0,
        energy: isCarn ? 64 : 56,
        age,
        maxAge,
        reproCooldown: randomAge ? rng.int(0, 6) : 8,
        infected: 0,
        immune: 0,
        originBaseRegion: world ? world.baseRegionId[ci] : -1,
        traits,
        alive: true,
      };
      this.agents.push(agent);
      return agent;
    }

    rebuildSpatialIndex() {
      this.cellHead.fill(-1);
      const W = ME.GRID_W;
      const H = ME.GRID_H;
      const agents = this.agents;
      if (this.agentNext.length < agents.length) {
        this.agentNext = new Int32Array(agents.length + 512);
      }
      for (let i = 0; i < agents.length; i++) {
        const a = agents[i];
        if (!a.alive) continue;
        const cx = ((Math.floor(a.x) % W) + W) % W;
        const cy = a.y < 0 ? 0 : a.y >= H ? H - 1 : Math.floor(a.y);
        const ci = cy * W + cx;
        this.agentNext[i] = this.cellHead[ci];
        this.cellHead[ci] = i;
      }
    }

    getThermalStress(traits, cellTemp) {
      // Optimal temperature shifted by coldTol & heatTol; genuine directional selection under Ice Age / Warming
      const optTemp = 15.0 + (traits.heatTol - traits.coldTol) * 20.0;
      const halfWidth = 7.5 + (traits.coldTol + traits.heatTol) * 4.0;
      const diff = Math.abs(cellTemp - optTemp);
      let stress = diff > halfWidth ? (diff - halfWidth) / 9.5 : 0;
      if (cellTemp < 6) {
        stress += Math.max(0, (6 - cellTemp) / 14) * Math.max(0, 0.85 - traits.coldTol);
      } else if (cellTemp > 27) {
        stress += Math.max(0, (cellTemp - 27) / 14) * Math.max(0, 0.85 - traits.heatTol);
      }
      return stress;
    }

    step(world, climate, year, tickInYear, rng, onEvent) {
      this.rebuildSpatialIndex();

      const W = world.W;
      const H = world.H;
      const seaLevel = climate.seaLevel;
      const agents = this.agents;
      const countAtStart = agents.length;
      const newborns = [];

      // Night factor from dayPhase (0.5 = noon, 0 or 1 = midnight)
      const nightFactor = 0.5 + 0.5 * Math.cos(climate.dayPhase * Math.PI * 2);

      // Update each agent
      for (let idx = 0; idx < countAtStart; idx++) {
        const a = agents[idx];
        if (!a.alive) continue;

        const isMarine = a.guild === G.FISH || a.guild === G.MPRED;
        const isPred = a.guild === G.CARN || a.guild === G.MPRED;
        const tr = a.traits;

        // Age & natural senescence
        a.age += 1 / ME.TICKS_PER_YEAR;
        if (a.reproCooldown > 0) a.reproCooldown--;
        if (a.immune > 0) a.immune--;

        if (a.age >= a.maxAge) {
          if (rng.next() < 0.35 + (a.age - a.maxAge) * 0.4) {
            a.alive = false;
            continue;
          }
        }

        const cx = ME.wrapX(Math.floor(a.x));
        const cy = ME.clampY(Math.floor(a.y));
        const ci = cy * W + cx;
        const elev = world.elev[ci];
        const cellTemp = world.temp[ci];

        // Habitat check (sea level shift / flooding / fire)
        if (!isMarine) {
          if (elev < seaLevel) {
            // Land submerged! Try emergency hop to adjacent dry land, else drown
            let escaped = false;
            for (let dy = -1; dy <= 1 && !escaped; dy++) {
              for (let dx = -1; dx <= 1 && !escaped; dx++) {
                const nx = ME.wrapX(cx + dx);
                const ny = ME.clampY(cy + dy);
                if (world.elev[ny * W + nx] >= seaLevel) {
                  a.x = nx + 0.5;
                  a.y = ny + 0.5;
                  escaped = true;
                }
              }
            }
            if (!escaped) {
              a.alive = false;
              continue;
            }
          }
          // Wildfire & fresh lava hazard
          if (world.fire[ci] > 0.25) {
            a.energy -= 24 * world.fire[ci];
            if (rng.next() < 0.42) {
              a.alive = false;
              continue;
            }
          } else if (world.burnTimer[ci] > 18) {
            a.energy -= 18;
          }
          // Heavy flood hazard in low coastal/plains areas
          if (world.floodTimer[ci] > 0 && elev - seaLevel < 0.14) {
            a.energy -= 9;
            if (rng.next() < 0.16) {
              a.alive = false;
              continue;
            }
          }
        } else {
          if (elev >= seaLevel) {
            // Water receded into land bridge! Hop to adjacent ocean, else beach/die
            let escaped = false;
            for (let dy = -1; dy <= 1 && !escaped; dy++) {
              for (let dx = -1; dx <= 1 && !escaped; dx++) {
                const nx = ME.wrapX(cx + dx);
                const ny = ME.clampY(cy + dy);
                if (world.elev[ny * W + nx] < seaLevel) {
                  a.x = nx + 0.5;
                  a.y = ny + 0.5;
                  escaped = true;
                }
              }
            }
            if (!escaped) {
              a.alive = false;
              continue;
            }
          }
        }

        // Day/night activity modulation
        const activity = ME.clamp(
          1.0 - nightFactor * (0.45 - tr.nocturnal * 0.40) - (1 - nightFactor) * (tr.nocturnal * 0.22),
          0.48,
          1.15
        );

        // Basal metabolic cost (scales with size & speed & thermal stress)
        const thermalStress = this.getThermalStress(tr, cellTemp);
        const baseRate = a.guild === G.CARN ? 2.48 : a.guild === G.MPRED ? 2.95 : 2.65;
        const basalCost =
          baseRate *
          (0.68 + tr.size * 0.44 + tr.speed * 0.26) *
          (0.85 + activity * 0.15) +
          thermalStress * thermalStress * 4.2;
        a.energy -= basalCost;

        // Disease progression & transmission
        if (a.infected > 0) {
          a.infected--;
          a.energy -= 4.8;
          if (rng.next() < 0.062) {
            a.alive = false;
            this.recordEpidemicDeath(a.speciesId);
            continue;
          }
          if (a.infected === 0) {
            a.immune = 60; // 5 years immunity
          }
        }

        // Local neighborhood scan (same-species crowding, disease spread, prey/predator)
        let sameCount = 0;
        let preyIdx = -1;
        let localPreyCount = 0;
        let bestPreyDist = 99;
        let threatDx = 0;
        let threatDy = 0;
        let threatCount = 0;
        const targetPreyGuild = a.guild === G.CARN ? G.HERB : a.guild === G.MPRED ? G.FISH : null;
        const threatGuild = a.guild === G.HERB ? G.CARN : a.guild === G.FISH ? G.MPRED : null;
        const scanRad = isPred ? 2 : 1;

        for (let dy = -scanRad; dy <= scanRad; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= H) continue;
          for (let dx = -scanRad; dx <= scanRad; dx++) {
            const nx = ME.wrapX(cx + dx);
            const isClose = Math.abs(dx) <= 1 && Math.abs(dy) <= 1;
            let otherIdx = this.cellHead[ny * W + nx];
            while (otherIdx !== -1) {
              if (otherIdx !== idx) {
                const o = agents[otherIdx];
                if (o.alive) {
                  if (isClose && o.speciesId === a.speciesId) {
                    sameCount++;
                    // Spread disease to nearby susceptible kin
                    if (a.infected > 0 && o.infected === 0 && o.immune === 0 && rng.next() < 0.13) {
                      o.infected = 9;
                      this.recordEpidemicCase(o.speciesId, o.x, o.y, year);
                    }
                  }
                  if (targetPreyGuild && o.guild === targetPreyGuild) {
                    localPreyCount++;
                    let ddx = o.x - a.x;
                    if (ddx > W * 0.5) ddx -= W;
                    if (ddx < -W * 0.5) ddx += W;
                    const ddy = o.y - a.y;
                    const dist = ddx * ddx + ddy * ddy;
                    if (dist < bestPreyDist) {
                      bestPreyDist = dist;
                      preyIdx = otherIdx;
                    }
                  } else if (isClose && threatGuild && o.guild === threatGuild) {
                    let ddx = a.x - o.x;
                    if (ddx > W * 0.5) ddx -= W;
                    if (ddx < -W * 0.5) ddx += W;
                    threatDx += ddx;
                    threatDy += a.y - o.y;
                    threatCount++;
                  }
                }
              }
              otherIdx = this.agentNext[otherIdx];
            }
          }
        }

        // Density-dependent epidemic emergence (only triggers in genuinely crowded clusters)
        if (sameCount >= 10 && a.infected === 0 && a.immune === 0 && rng.next() < 0.00055 * (sameCount - 9)) {
          a.infected = 9;
          this.recordEpidemicCase(a.speciesId, a.x, a.y, year);
        }

        // Territorial interference for predators (Beddington-DeAngelis) & crowding stress for prey
        if (isPred && sameCount >= 2) {
          a.energy -= (sameCount - 1) * 1.35;
        } else if (!isPred && sameCount > 7) {
          a.energy -= (sameCount - 7) * 0.70;
        }

        // FORAGING & MOVEMENT
        const moveStep = (0.55 + tr.speed * 1.15) * activity;

        if (!isPred) {
          // Primary consumer: graze veg (herb) or plankton (fish)
          const resArr = isMarine ? world.plankton : world.veg;
          const localFood = resArr[ci];
          const minFood = isMarine ? 0.07 : 0.08;

          if (localFood > minFood) {
            const bite = Math.min(localFood - 0.03, 0.10 + tr.size * 0.07);
            if (bite > 0) {
              resArr[ci] = Math.max(0, localFood - bite);
              a.energy += bite * (isMarine ? 148 : 165);
              // Overgrazing penalty: if terrestrial herbivore strips cell bare, soil degrades slightly
              if (!isMarine && resArr[ci] < 0.08) {
                world.fertility[ci] = Math.max(0.35, world.fertility[ci] - 0.06);
                world.vegStage[ci] = 0;
              }
            }
            a.migTimer = Math.max(0, a.migTimer - 2);
          } else {
            // Food depleted -> activate long-distance migration!
            if (a.migTimer <= 0) {
              const ang = rng.range(0, Math.PI * 2);
              a.migX = Math.cos(ang);
              a.migY = Math.sin(ang);
              a.migTimer = rng.int(6, 14);
            } else {
              a.migTimer--;
            }
          }

          // Choose movement direction: flee predator > follow best food neighbor > migrate
          let dirX = rng.range(-0.45, 0.45);
          let dirY = rng.range(-0.45, 0.45);

          if (threatCount > 0) {
            const len = Math.hypot(threatDx, threatDy) || 1;
            dirX = (threatDx / len) * 1.3;
            dirY = (threatDy / len) * 1.3;
          } else if (a.migTimer > 0) {
            dirX = a.migX * 1.15 + rng.range(-0.25, 0.25);
            dirY = a.migY * 1.15 + rng.range(-0.25, 0.25);
          } else {
            // Sample 3x3 for richest habitable food cell
            let bestVal = localFood * 1.05;
            let bx = 0;
            let by = 0;
            for (let dy = -1; dy <= 1; dy++) {
              const ny = cy + dy;
              if (ny < 0 || ny >= H) continue;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = ME.wrapX(cx + dx);
                const ni = ny * W + nx;
                const valid = isMarine ? world.elev[ni] < seaLevel : world.elev[ni] >= seaLevel;
                if (!valid) continue;
                if (!isMarine && (world.fire[ni] > 0 || world.burnTimer[ni] > 0)) continue;
                const tPen = this.getThermalStress(tr, world.temp[ni]) * 0.25;
                const val = resArr[ni] - tPen;
                if (val > bestVal) {
                  bestVal = val;
                  bx = dx;
                  by = dy;
                }
              }
            }
            if (bx !== 0 || by !== 0) {
              dirX = bx + rng.range(-0.25, 0.25);
              dirY = by + rng.range(-0.25, 0.25);
            }
          }

          // Ocean currents drift marine fish
          if (isMarine) {
            dirX += world.currentX[ci] * 0.35;
            dirY += world.currentY[ci] * 0.35;
          }

          this.tryMoveAgent(a, dirX, dirY, moveStep, world, seaLevel, isMarine);
        } else {
          // Predator: only actively hunts when hungry (satiation prevents surplus slaughter!)
          let dirX = a.vx * 0.6 + rng.range(-0.55, 0.55);
          let dirY = a.vy * 0.6 + rng.range(-0.55, 0.55);

          if (preyIdx !== -1 && a.energy < 70) {
            const prey = agents[preyIdx];
            if (prey.alive) {
              let ddx = prey.x - a.x;
              if (ddx > W * 0.5) ddx -= W;
              if (ddx < -W * 0.5) ddx += W;
              const ddy = prey.y - a.y;
              const dist = Math.hypot(ddx, ddy) || 0.01;
              dirX = ddx / dist;
              dirY = ddy / dist;

              // Attack if within striking range
              if (dist < (a.guild === G.CARN ? 1.80 : 1.65)) {
                // Holling Type-III + Beddington-DeAngelis interference + forest cover refuge
                const k2 = a.guild === G.CARN ? 1.8 : 3.2;
                const densityFactor = (localPreyCount * localPreyCount) / (localPreyCount * localPreyCount + k2);
                const interference = 1 / (1 + sameCount * 0.42);
                const preyCi = ME.clampY(Math.floor(prey.y)) * W + ME.wrapX(Math.floor(prey.x));
                const coverRefuge = a.guild === G.CARN && world.veg[preyCi] > 0.42 ? 0.68 : 1.0;
                const guildPreyCount = a.guild === G.CARN ? (this._lastHerbCount || 150) : (this._lastFishCount || 400);
                const sparseDilution = a.guild === G.CARN ? ME.clamp(guildPreyCount / 90, 0.28, 1.0) : 1.0;
                const catchProb =
                  ME.clamp(
                    0.50 + (tr.speed - prey.traits.speed) * 0.36 + (tr.size - prey.traits.size) * 0.22,
                    0.16,
                    0.80
                  ) *
                  densityFactor *
                  interference *
                  coverRefuge *
                  sparseDilution;

                if (rng.next() < catchProb) {
                  prey.alive = false;
                  // Realistic trophic conversion (~26-34 energy per kill)
                  a.energy += (a.guild === G.CARN ? 26 : 24) + prey.traits.size * 14;
                } else {
                  a.energy -= 1.2;
                }
              }
            }
          } else {
            // Roam toward greener/richer habitat where prey tend to gather
            const resArr = isMarine ? world.plankton : world.veg;
            let bestVal = -1;
            let bx = 0;
            let by = 0;
            for (let dy = -2; dy <= 2; dy += 2) {
              const ny = cy + dy;
              if (ny < 0 || ny >= H) continue;
              for (let dx = -2; dx <= 2; dx += 2) {
                if (dx === 0 && dy === 0) continue;
                const nx = ME.wrapX(cx + dx);
                const ni = ny * W + nx;
                const valid = isMarine ? world.elev[ni] < seaLevel : world.elev[ni] >= seaLevel;
                if (!valid) continue;
                if (resArr[ni] > bestVal) {
                  bestVal = resArr[ni];
                  bx = dx;
                  by = dy;
                }
              }
            }
            if (bestVal > 0.2) {
              dirX = dirX * 0.45 + bx * 0.35;
              dirY = dirY * 0.45 + by * 0.35;
            }
          }

          this.tryMoveAgent(a, dirX, dirY, moveStep * 1.15, world, seaLevel, isMarine);
        }

        // Check cross-continent land-bridge dispersal for terrestrial species!
        if (!isMarine) {
          const ncx = ME.wrapX(Math.floor(a.x));
          const ncy = ME.clampY(Math.floor(a.y));
          const newBaseRid = world.baseRegionId[ncy * W + ncx];
          const fromSz = (world.baseRegionSizes && world.baseRegionSizes[a.originBaseRegion]) || 0;
          const toSz = (world.baseRegionSizes && world.baseRegionSizes[newBaseRid]) || 0;
          if (newBaseRid >= 0 && a.originBaseRegion >= 0 && newBaseRid !== a.originBaseRegion && fromSz >= 60 && toSz >= 60) {
            const sp = this.speciesMap.get(a.speciesId);
            const fromName = world.baseRegionNames[a.originBaseRegion] || `陸域${a.originBaseRegion}`;
            const toName = world.baseRegionNames[newBaseRid] || `陸域${newBaseRid}`;
            const key = `${a.speciesId}:${a.originBaseRegion}->${newBaseRid}`;
            if (sp && !this.migrationRecorded.has(key)) {
              this.migrationRecorded.add(key);
              if (!sp.visitedBaseRegions.includes(newBaseRid)) {
                sp.visitedBaseRegions.push(newBaseRid);
              }
              const rec = {
                year,
                speciesId: sp.id,
                speciesName: sp.name,
                fromRegion: fromName,
                toRegion: toName,
                x: ncx,
                y: ncy,
                seaLevel: climate.seaLevel,
              };
              this.landBridgeMigrations.push(rec);
              if (onEvent) {
                onEvent('migration', rec);
              }
            }
            a.originBaseRegion = newBaseRid;
          }
        }

        // Clamp energy & starvation check
        a.energy = Math.min(a.energy, 118);
        if (a.energy <= 0) {
          a.alive = false;
          continue;
        }

        // Reproduction (predators reproduce slower & maintain territories; prey reproduce faster)
        const maturity = isPred ? 1.5 : isMarine ? 0.8 : 1.0;
        const reproThresh = isPred ? 82 + tr.size * 12 : 68 + tr.size * 12;
        const maxPerCellCrowd = isPred ? 2 : 7;

        if (
          a.energy >= reproThresh &&
          a.reproCooldown === 0 &&
          a.age >= maturity &&
          a.age <= a.maxAge * 0.85 &&
          sameCount < maxPerCellCrowd &&
          agents.length + newborns.length < ME.MAX_AGENTS
        ) {
          const childEnergy = a.energy * 0.44;
          a.energy *= 0.50;
          a.reproCooldown = isPred ? Math.round(14 + tr.size * 8) : Math.round(6 + tr.size * 5);
          newborns.push({
            speciesId: a.speciesId,
            x: a.x + rng.range(-0.6, 0.6),
            y: a.y + rng.range(-0.6, 0.6),
            traits: tr,
            energy: childEnergy,
            originBaseRegion: a.originBaseRegion,
          });
        }
      }

      // Add newborns
      for (let i = 0; i < newborns.length; i++) {
        const nb = newborns[i];
        const child = this.spawnAgent(nb.speciesId, nb.x, nb.y, nb.traits, rng, world, false);
        if (child) {
          child.energy = nb.energy;
          if (nb.originBaseRegion >= 0) child.originBaseRegion = nb.originBaseRegion;
        }
      }

      // Update Kaiju (autonomous destruction & consumption)
      this.stepKaiju(world, climate, year, rng, onEvent);

      // Compact dead agents
      let write = 0;
      for (let i = 0; i < agents.length; i++) {
        if (agents[i].alive) {
          agents[write++] = agents[i];
        }
      }
      agents.length = write;

      // Flush epidemic reports & recompute species stats
      this.flushEpidemicReports(year, onEvent);
      this.recomputeSpeciesStats(year, onEvent);

      // Periodic speciation check (every 5 years in summer)
      if (year >= 25 && year % 5 === 0 && tickInYear === 6) {
        this.checkSpeciation(world, climate, year, rng, onEvent);
      }
    }

    tryMoveAgent(a, dx, dy, stepLen, world, seaLevel, isMarine) {
      const len = Math.hypot(dx, dy);
      if (len < 0.001) return;
      const ux = (dx / len) * stepLen;
      const uy = (dy / len) * stepLen;

      const nx = ME.wrapX(a.x + ux);
      const ny = ME.clamp(a.y + uy, 0.5, ME.GRID_H - 1.5);
      const nci = Math.floor(ny) * ME.GRID_W + Math.floor(nx);
      const valid = isMarine ? world.elev[nci] < seaLevel : world.elev[nci] >= seaLevel;

      if (valid) {
        a.x = nx;
        a.y = ny;
        a.vx = ux;
        a.vy = uy;
      } else {
        // Slide along coastline
        const nxOnly = ME.wrapX(a.x + ux);
        const ciX = Math.floor(a.y) * ME.GRID_W + Math.floor(nxOnly);
        if (isMarine ? world.elev[ciX] < seaLevel : world.elev[ciX] >= seaLevel) {
          a.x = nxOnly;
          a.vx = ux;
          a.vy = -uy * 0.5;
        } else {
          const nyOnly = ME.clamp(a.y + uy, 0.5, ME.GRID_H - 1.5);
          const ciY = Math.floor(nyOnly) * ME.GRID_W + Math.floor(a.x);
          if (isMarine ? world.elev[ciY] < seaLevel : world.elev[ciY] >= seaLevel) {
            a.y = nyOnly;
            a.vx = -ux * 0.5;
            a.vy = uy;
          } else {
            a.vx = -a.vx;
            a.vy = -a.vy;
            a.migX = -a.migX;
            a.migY = -a.migY;
          }
        }
      }
    }

    recordEpidemicCase(speciesId, x, y, year) {
      let tr = this.epidemicTrack[speciesId];
      if (!tr) {
        tr = { active: true, cases: 0, deaths: 0, sumX: 0, sumY: 0, startYear: year, quietTicks: 0 };
        this.epidemicTrack[speciesId] = tr;
      }
      tr.active = true;
      tr.cases++;
      tr.sumX += x;
      tr.sumY += y;
      tr.quietTicks = 0;
    }

    recordEpidemicDeath(speciesId) {
      const tr = this.epidemicTrack[speciesId];
      if (tr) tr.deaths++;
    }

    flushEpidemicReports(year, onEvent) {
      for (const [spId, tr] of Object.entries(this.epidemicTrack)) {
        tr.quietTicks++;
        if (tr.quietTicks >= 12) {
          if (tr.cases >= 12 && tr.deaths >= 4) {
            this.totalEpidemics++;
            const sp = this.speciesMap.get(spId);
            if (onEvent && sp) {
              onEvent('epidemic', {
                year,
                speciesId: spId,
                speciesName: sp.name,
                cases: tr.cases,
                deaths: tr.deaths,
                x: Math.round(tr.sumX / Math.max(1, tr.cases)),
                y: Math.round(tr.sumY / Math.max(1, tr.cases)),
              });
            }
          }
          delete this.epidemicTrack[spId];
        }
      }
    }

    recomputeSpeciesStats(year, onEvent) {
      const accum = new Map();
      for (const sp of this.species) {
        accum.set(sp.id, { count: 0, speed: 0, size: 0, coldTol: 0, heatTol: 0, nocturnal: 0 });
      }

      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        if (!a.alive) continue;
        const acc = accum.get(a.speciesId);
        if (!acc) continue;
        acc.count++;
        acc.speed += a.traits.speed;
        acc.size += a.traits.size;
        acc.coldTol += a.traits.coldTol;
        acc.heatTol += a.traits.heatTol;
        acc.nocturnal += a.traits.nocturnal;
      }

      for (const sp of this.species) {
        const acc = accum.get(sp.id);
        sp.count = acc.count;
        if (acc.count > sp.peakCount) sp.peakCount = acc.count;

        if (acc.count > 0) {
          sp.meanTraits = {
            speed: acc.speed / acc.count,
            size: acc.size / acc.count,
            coldTol: acc.coldTol / acc.count,
            heatTol: acc.heatTol / acc.count,
            nocturnal: acc.nocturnal / acc.count,
          };
          sp.wasAlive = true;
          if (sp.extinctYear !== null) {
            // Reintroduced!
            sp.extinctYear = null;
            sp.extinctCause = null;
          }
        } else if (sp.wasAlive && sp.extinctYear === null) {
          sp.extinctYear = year;
          sp.extinctCause =
            year - this.recentDisasterCause.year <= 15
              ? this.recentDisasterCause.cause
              : '資源枯渇・個体群崩壊';
          if (onEvent) {
            onEvent('extinction', {
              year,
              speciesId: sp.id,
              speciesName: sp.name,
              guild: sp.guild,
              cause: sp.extinctCause,
            });
          }
        }
      }

      let herbTot = 0;
      let fishTot = 0;
      for (const sp of this.species) {
        if (sp.guild === G.HERB) herbTot += sp.count;
        else if (sp.guild === G.FISH) fishTot += sp.count;
      }
      this._lastHerbCount = herbTot;
      this._lastFishCount = fishTot;
    }

    classifyBiomeTag(world, climate, ci, isMarine) {
      const t = world.temp[ci];
      const m = world.moisture[ci];
      const alt = world.elev[ci] - climate.seaLevel;
      if (isMarine) {
        if (t < 4) return 'polar_sea';
        if (world.elev[ci] < -0.35) return 'deep_sea';
        if (t > 22) return 'warm_sea';
        return 'ocean';
      }
      if (t < 4.5 || world.snowCover[ci] > 0.4) return 'cold';
      if (alt > 0.28) return 'alpine';
      if (m < 0.30 && t > 16) return 'arid';
      if (t > 22 && m >= 0.45) return 'tropical';
      return 'plains';
    }

    checkSpeciation(world, climate, year, rng, onEvent) {
      const extant = this.species.filter((s) => s.count > 0).length;
      if (extant >= 12 || this.species.length >= 26) return;

      const W = world.W;
      const groups = new Map();

      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        if (!a.alive) continue;
        const sp = this.speciesMap.get(a.speciesId);
        if (!sp || sp.count < 32) continue;

        const isMarine = sp.guild === G.FISH || sp.guild === G.MPRED;
        const cx = ME.wrapX(Math.floor(a.x));
        const cy = ME.clampY(Math.floor(a.y));
        const ci = cy * W + cx;
        const reg = isMarine ? (cy < world.H * 0.5 ? 101 : 102) : world.baseRegionId[ci];
        const biome = this.classifyBiomeTag(world, climate, ci, isMarine);

        const isIsolatedRegion = !isMarine && reg >= 0 && sp.originBaseRegion >= 0 && reg !== sp.originBaseRegion;
        const isNovelBiome = biome !== sp.originBiome;
        if (!isIsolatedRegion && !isNovelBiome) continue;

        const key = `${sp.id}|${reg}|${biome}`;
        let grp = groups.get(key);
        if (!grp) {
          grp = { sp, reg, biome, isIsolatedRegion, members: [], sSpeed: 0, sSize: 0, sCold: 0, sHeat: 0, sNoc: 0, sumX: 0, sumY: 0 };
          groups.set(key, grp);
        }
        grp.members.push(a);
        grp.sSpeed += a.traits.speed;
        grp.sSize += a.traits.size;
        grp.sCold += a.traits.coldTol;
        grp.sHeat += a.traits.heatTol;
        grp.sNoc += a.traits.nocturnal;
        grp.sumX += a.x;
        grp.sumY += a.y;
      }

      for (const [key, grp] of groups.entries()) {
        const n = grp.members.length;
        if (n < 16 || n > grp.sp.count * 0.72) {
          this.isolationScore[key] = Math.max(0, (this.isolationScore[key] || 0) - 0.5);
          continue;
        }
        const mSpeed = grp.sSpeed / n;
        const mSize = grp.sSize / n;
        const mCold = grp.sCold / n;
        const mHeat = grp.sHeat / n;
        const mNoc = grp.sNoc / n;
        const b = grp.sp.baseTraits;

        const traitDist = Math.hypot(
          (mCold - b.coldTol) * 1.25,
          (mHeat - b.heatTol) * 1.25,
          (mSize - b.size) * 0.9,
          (mSpeed - b.speed) * 0.9
        );

        const increment = (grp.isIsolatedRegion ? 1.1 : 0.65) + traitDist * 5.0;
        this.isolationScore[key] = (this.isolationScore[key] || 0) + increment;

        if (this.isolationScore[key] >= 16.5 && traitDist >= 0.085) {
          const newSp = this.createChildSpecies(
            grp.sp,
            { speed: mSpeed, size: mSize, coldTol: mCold, heatTol: mHeat, nocturnal: mNoc },
            grp.biome,
            grp.reg,
            year,
            rng
          );

          for (let k = 0; k < grp.members.length; k++) {
            grp.members[k].speciesId = newSp.id;
          }
          delete this.isolationScore[key];

          if (onEvent) {
            onEvent('speciation', {
              year,
              parentId: grp.sp.id,
              parentName: grp.sp.name,
              speciesId: newSp.id,
              speciesName: newSp.name,
              biome: grp.biome,
              count: n,
              x: Math.round(grp.sumX / n),
              y: Math.round(grp.sumY / n),
            });
          }
          break;
        }
      }
    }

    createChildSpecies(parent, meanTraits, biome, reg, year, rng) {
      const guild = parent.guild;
      const isMarine = guild === G.FISH || guild === G.MPRED;
      const seq = ++this.speciesSeq[guild];
      const prefix = guild === G.HERB ? 'H' : guild === G.CARN ? 'C' : guild === G.FISH ? 'M' : 'P';
      const id = `${prefix}${seq}`;
      const code = `${prefix}-${String(seq).padStart(2, '0')}`;

      const biomePrefix = {
        cold: '雪原',
        alpine: '高山',
        arid: '砂漠',
        tropical: '熱帯',
        plains: '離島',
        polar_sea: '極海',
        deep_sea: '深海',
        warm_sea: '暖海',
        ocean: '外洋',
      }[biome] || '固有';

      let morphAdj = '';
      if (meanTraits.coldTol - parent.baseTraits.coldTol > 0.05) {
        morphAdj = isMarine ? '耐寒' : (biome === 'cold' || biome === 'alpine' ? '白毛' : '厚毛');
      } else if (meanTraits.size - parent.baseTraits.size > 0.04) morphAdj = '大型';
      else if (meanTraits.speed - parent.baseTraits.speed > 0.04) morphAdj = '俊足';
      else if (meanTraits.heatTol - parent.baseTraits.heatTol > 0.05) morphAdj = '耐熱';
      else if (meanTraits.size - parent.baseTraits.size < -0.04) morphAdj = '小型';

      const guildNoun = {
        herb: '草食獣',
        carn: '肉食獣',
        fish: '魚群',
        mpred: '捕食魚',
      }[guild];

      let baseName = `${biomePrefix}${morphAdj}${guildNoun}`;
      // Ensure unique species name
      const existingNames = new Set(this.species.map((s) => s.name));
      if (existingNames.has(baseName)) {
        baseName = `${baseName}（${code}）`;
      }

      // Adaptive color derived from biome/traits
      let color;
      if (biome === 'cold' && (guild === G.HERB || guild === G.CARN)) {
        color = guild === G.HERB ? '#e8efee' : '#c8b8b2';
      } else if (biome === 'arid') {
        color = guild === G.HERB ? '#d6a868' : '#b86c3c';
      } else if (biome === 'alpine') {
        color = guild === G.HERB ? '#a6aba0' : '#85584c';
      } else if (biome === 'tropical') {
        color = guild === G.HERB ? '#8cb87a' : '#d65a3c';
      } else {
        const pal = ME.SPECIES_PALETTES[guild];
        color = pal[(seq - 2) % pal.length];
      }

      const sp = {
        id,
        code,
        name: baseName,
        guild,
        parentId: parent.id,
        originYear: year,
        extinctYear: null,
        extinctCause: null,
        color,
        baseTraits: Object.assign({}, meanTraits),
        meanTraits: Object.assign({}, meanTraits),
        count: 0,
        peakCount: 0,
        originBiome: biome,
        originBaseRegion: reg,
        visitedBaseRegions: reg >= 0 ? [reg] : [],
        wasAlive: true,
      };

      this.species.push(sp);
      this.speciesMap.set(id, sp);
      return sp;
    }

    spawnKaiju(x, y, world, climate, year, rng, forcedVariant = null) {
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      const isWater = world.elev[cy * world.W + cx] < climate.seaLevel;

      const morph =
        forcedVariant?.morph ||
        (isWater
          ? rng.next() < 0.72
            ? 'marine'
            : 'flying'
          : rng.next() < 0.65
          ? 'terrestrial'
          : 'flying');

      const behavior =
        forcedVariant?.behavior || (rng.next() < 0.5 ? 'predator' : 'destroyer');

      const names = {
        terrestrial_predator: '陸棲捕食怪獣・ガロア',
        terrestrial_destroyer: '地殻破壊怪獣・バグマ',
        flying_predator: '翼竜型怪獣・レイヴン',
        flying_destroyer: '焼尽飛翔怪獣・イグニス',
        marine_predator: '海棲巨獣・リヴァイア',
        marine_destroyer: '深海災害怪獣・クラグ',
      };

      const maxHp = morph === 'flying' ? 84 : 112;
      const k = {
        id: this.nextKaijuId++,
        name: names[`${morph}_${behavior}`] || '未確認巨大生物',
        morph,     // terrestrial | flying | marine
        behavior,  // predator | destroyer
        x: ME.wrapX(x),
        y: ME.clamp(y, 2, ME.GRID_H - 3),
        vx: rng.range(-0.6, 0.6),
        vy: rng.range(-0.6, 0.6),
        hp: maxHp,
        maxHp,
        ageTicks: 0,
        kills: 0,
        cellsDestroyed: 0,
        spawnYear: year,
        animPhase: 0,
        roarCooldown: 8,
      };
      this.kaiju.push(k);
      this.recentDisasterCause = { cause: `怪獣襲来（${k.name}）`, year };
      return k;
    }

    stepKaiju(world, climate, year, rng, onEvent) {
      const W = world.W;
      const H = world.H;
      const seaLevel = climate.seaLevel;

      for (let ki = this.kaiju.length - 1; ki >= 0; ki--) {
        const k = this.kaiju[ki];
        k.ageTicks++;
        k.animPhase += 0.65;
        k.roarCooldown--;

        const cx = ME.wrapX(Math.floor(k.x));
        const cy = ME.clampY(Math.floor(k.y));
        const ci = cy * W + cx;

        // Environment stamina drain (extreme cold drains kaiju faster — player can counter via Ice Age!)
        const coldDrain = world.temp[ci] < -5 ? 1.4 : 0;
        k.hp -= 1.0 + coldDrain;

        // Movement steering
        let targetDx = k.vx;
        let targetDy = k.vy;

        if (k.behavior === 'predator') {
          // Seek nearest agent cluster
          let bestDist = 9999;
          let bx = 0;
          let by = 0;
          for (let i = 0; i < this.agents.length; i += 3) {
            const a = this.agents[i];
            if (!a.alive) continue;
            if (k.morph === 'marine' && a.guild !== G.FISH && a.guild !== G.MPRED) continue;
            if (k.morph === 'terrestrial' && a.guild !== G.HERB && a.guild !== G.CARN) continue;
            let ddx = a.x - k.x;
            if (ddx > W * 0.5) ddx -= W;
            if (ddx < -W * 0.5) ddx += W;
            const ddy = a.y - k.y;
            const d = ddx * ddx + ddy * ddy;
            if (d < bestDist) {
              bestDist = d;
              bx = ddx;
              by = ddy;
            }
          }
          if (bestDist < 400) {
            const l = Math.hypot(bx, by) || 1;
            targetDx = (bx / l) * 0.9;
            targetDy = (by / l) * 0.9;
          } else {
            targetDx += rng.range(-0.3, 0.3);
            targetDy += rng.range(-0.3, 0.3);
          }
        } else {
          // Destroyer seeks dense forest / high-veg land (or coastal areas if marine)
          let bestVeg = -1;
          let bx = 0;
          let by = 0;
          for (let s = 0; s < 8; s++) {
            const ang = (s / 8) * Math.PI * 2;
            const sx = ME.wrapX(Math.floor(k.x + Math.cos(ang) * 4));
            const sy = ME.clampY(Math.floor(k.y + Math.sin(ang) * 4));
            const si = sy * W + sx;
            const ok =
              k.morph === 'flying' ||
              (k.morph === 'marine' ? world.elev[si] < seaLevel : world.elev[si] >= seaLevel);
            if (!ok) continue;
            const score = k.morph === 'marine' ? world.plankton[si] : world.veg[si];
            if (score > bestVeg) {
              bestVeg = score;
              bx = Math.cos(ang);
              by = Math.sin(ang);
            }
          }
          targetDx = targetDx * 0.4 + bx * 0.7 + rng.range(-0.2, 0.2);
          targetDy = targetDy * 0.4 + by * 0.7 + rng.range(-0.2, 0.2);
        }

        const speed = k.morph === 'flying' ? 1.85 : k.morph === 'marine' ? 1.35 : 1.15;
        const len = Math.hypot(targetDx, targetDy) || 1;
        const nx = ME.wrapX(k.x + (targetDx / len) * speed);
        const ny = ME.clamp(k.y + (targetDy / len) * speed, 1.5, H - 2.5);
        const nci = Math.floor(ny) * W + Math.floor(nx);

        const canStep =
          k.morph === 'flying' ||
          (k.morph === 'marine' ? world.elev[nci] < seaLevel : world.elev[nci] >= seaLevel);

        if (canStep) {
          k.x = nx;
          k.y = ny;
          k.vx = (targetDx / len) * speed;
          k.vy = (targetDy / len) * speed;
        } else {
          k.vx = -targetDx * 0.8 + rng.range(-0.5, 0.5);
          k.vy = -targetDy * 0.8 + rng.range(-0.5, 0.5);
        }

        // Destruction footprint (flatten forest, scorch ground, ignite dry wood)
        const rad = k.behavior === 'destroyer' ? 2 : 1;
        const kcx = ME.wrapX(Math.floor(k.x));
        const kcy = ME.clampY(Math.floor(k.y));
        for (let dy = -rad; dy <= rad; dy++) {
          const ty = kcy + dy;
          if (ty < 0 || ty >= H) continue;
          for (let dx = -rad; dx <= rad; dx++) {
            if (dx * dx + dy * dy > rad * rad + 0.5) continue;
            const tx = ME.wrapX(kcx + dx);
            const ti = ty * W + tx;
            if (world.elev[ti] >= seaLevel) {
              if (world.veg[ti] > 0.1) k.cellsDestroyed++;
              world.veg[ti] *= 0.15;
              world.vegStage[ti] = 0;
              world.burnTimer[ti] = Math.max(world.burnTimer[ti], k.behavior === 'destroyer' ? 18 : 10);
              world.fertility[ti] = Math.max(0.45, world.fertility[ti] - 0.15);
              if (k.behavior === 'destroyer' && world.moisture[ti] < 0.42 && rng.next() < 0.22) {
                world.fire[ti] = 0.85;
              }
            } else if (k.morph === 'marine') {
              world.plankton[ti] *= 0.25;
            }
          }
        }

        // Crush / devour organisms within radius
        const killRad = k.behavior === 'predator' ? 3.2 : 2.5;
        const killRad2 = killRad * killRad;
        for (let i = 0; i < this.agents.length; i++) {
          const a = this.agents[i];
          if (!a.alive) continue;
          let ddx = a.x - k.x;
          if (ddx > W * 0.5) ddx -= W;
          if (ddx < -W * 0.5) ddx += W;
          const ddy = a.y - k.y;
          if (ddx * ddx + ddy * ddy <= killRad2) {
            a.alive = false;
            k.kills++;
            if (k.behavior === 'predator') {
              k.hp = Math.min(k.maxHp, k.hp + 0.35);
            }
          }
        }

        // Periodic roar VFX
        if (k.roarCooldown <= 0) {
          k.roarCooldown = rng.int(10, 18);
          if (onEvent) {
            onEvent('kaiju_roar', { x: k.x, y: k.y, morph: k.morph });
          }
        }

        // Departure / collapse when HP exhausted
        if (k.hp <= 0) {
          this.kaiju.splice(ki, 1);
          if (onEvent) {
            onEvent('kaiju_end', {
              year,
              name: k.name,
              kills: k.kills,
              cellsDestroyed: k.cellsDestroyed,
              x: kcx,
              y: kcy,
            });
          }
        }
      }
    }

    getCounts() {
      let herb = 0, carn = 0, fish = 0, mpred = 0;
      for (let i = 0; i < this.species.length; i++) {
        const sp = this.species[i];
        if (sp.guild === G.HERB) herb += sp.count;
        else if (sp.guild === G.CARN) carn += sp.count;
        else if (sp.guild === G.FISH) fish += sp.count;
        else if (sp.guild === G.MPRED) mpred += sp.count;
      }
      return {
        herbivore: herb,
        carnivore: carn,
        fish,
        marinePredator: mpred,
        totalAgents: herb + carn + fish + mpred,
        kaiju: this.kaiju.length,
      };
    }

    computeBiodiversityIndex() {
      // Shannon Diversity Index H' = -sum(p_i * ln(p_i)) and species richness
      let total = 0;
      let extantSpecies = 0;
      for (const sp of this.species) {
        if (sp.count > 0) {
          total += sp.count;
          extantSpecies++;
        }
      }
      if (total === 0 || extantSpecies === 0) {
        return { shannon: 0, evenness: 0, richness: 0 };
      }
      let H = 0;
      for (const sp of this.species) {
        if (sp.count > 0) {
          const p = sp.count / total;
          H -= p * Math.log(p);
        }
      }
      const evenness = extantSpecies > 1 ? H / Math.log(extantSpecies) : 1;
      return {
        shannon: Math.round(H * 1000) / 1000,
        evenness: Math.round(evenness * 1000) / 1000,
        richness: extantSpecies,
      };
    }

    findAgentAt(x, y, maxDist = 2.2) {
      let best = null;
      let bestD = maxDist * maxDist;
      const W = ME.GRID_W;
      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        if (!a.alive) continue;
        let dx = a.x - x;
        if (dx > W * 0.5) dx -= W;
        if (dx < -W * 0.5) dx += W;
        const dy = a.y - y;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD) {
          bestD = d2;
          best = a;
        }
      }
      return best;
    }

    serialize() {
      return {
        nextAgentId: this.nextAgentId,
        speciesSeq: Object.assign({}, this.speciesSeq),
        nextKaijuId: this.nextKaijuId,
        species: this.species.map((s) => Object.assign({}, s, {
          baseTraits: Object.assign({}, s.baseTraits),
          meanTraits: Object.assign({}, s.meanTraits),
          visitedBaseRegions: s.visitedBaseRegions.slice(),
        })),
        agents: this.agents.map((a) => [
          a.id,
          a.speciesId,
          Math.round(a.x * 100) / 100,
          Math.round(a.y * 100) / 100,
          Math.round(a.energy * 10) / 10,
          Math.round(a.age * 100) / 100,
          Math.round(a.maxAge * 10) / 10,
          a.reproCooldown,
          a.infected,
          a.immune,
          a.originBaseRegion,
          Math.round(a.traits.speed * 1000) / 1000,
          Math.round(a.traits.size * 1000) / 1000,
          Math.round(a.traits.coldTol * 1000) / 1000,
          Math.round(a.traits.heatTol * 1000) / 1000,
          Math.round(a.traits.nocturnal * 1000) / 1000,
        ]),
        kaiju: this.kaiju.map((k) => Object.assign({}, k)),
        isolationScore: Object.assign({}, this.isolationScore),
        totalEpidemics: this.totalEpidemics,
        landBridgeMigrations: this.landBridgeMigrations.slice(-60),
        migrationRecorded: Array.from(this.migrationRecorded),
      };
    }

    deserialize(data) {
      if (!data) return;
      this.nextAgentId = data.nextAgentId || 1;
      this.speciesSeq = Object.assign({ herb: 1, carn: 1, fish: 1, mpred: 1 }, data.speciesSeq);
      this.nextKaijuId = data.nextKaijuId || 1;
      this.species = (data.species || []).map((s) => Object.assign({}, s));
      this.speciesMap.clear();
      for (const sp of this.species) this.speciesMap.set(sp.id, sp);

      this.agents = (data.agents || []).map((row) => {
        const sp = this.speciesMap.get(row[1]);
        return {
          id: row[0],
          speciesId: row[1],
          guild: sp ? sp.guild : G.HERB,
          x: row[2],
          y: row[3],
          vx: 0,
          vy: 0,
          migX: 0,
          migY: 0,
          migTimer: 0,
          energy: row[4],
          age: row[5],
          maxAge: row[6],
          reproCooldown: row[7],
          infected: row[8],
          immune: row[9],
          originBaseRegion: row[10],
          traits: {
            speed: row[11],
            size: row[12],
            coldTol: row[13],
            heatTol: row[14],
            nocturnal: row[15],
          },
          alive: true,
        };
      });

      this.kaiju = (data.kaiju || []).map((k) => Object.assign({}, k));
      this.isolationScore = Object.assign({}, data.isolationScore || {});
      this.totalEpidemics = data.totalEpidemics || 0;
      this.landBridgeMigrations = (data.landBridgeMigrations || []).slice();
      this.migrationRecorded = new Set(data.migrationRecorded || []);
      this.epidemicTrack = {};
      this.recomputeSpeciesStats(0, null);
    }
  }

  ME.Ecosystem = Ecosystem;
})(window);
