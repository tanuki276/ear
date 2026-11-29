(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});
  const G = ME.GUILD;

  class Ecosystem {
    constructor() {
      this.agents = [];
      this.nextAgentId = 1;
      this.species = [];
      this.speciesMap = new Map();
      this.speciesSeq = {};
      for (const g of ME.GUILD_ORDER) this.speciesSeq[g] = 0;

      this.kaiju = [];
      this.nextKaijuId = 1;

      this.cellHead = new Int32Array(ME.CELL_COUNT);
      this.agentNext = new Int32Array(ME.MAX_AGENTS + 512);

      // Evolution, adaptive radiation, epidemic, migration, & milestone tracking
      this.isolationScore = {};
      this.isolationDuration = {}; // how many checks a subpopulation has persisted -> decays threshold!
      this.radiationBoostYears = 0;
      this.epidemicTrack = {};
      this.totalEpidemics = 0;
      this.landBridgeMigrations = [];
      this.migrationRecorded = new Set();
      this.recentDisasterCause = { cause: '天変地異', year: -100 };

      // Cached guild counts for O(1) lookup
      this._guildCounts = {};
      for (const g of ME.GUILD_ORDER) this._guildCounts[g] = 0;

      // Evolutionary milestone records
      this.milestones = {
        fishYear: null,
        mpredYear: null,
        plantLandfallYear: null,
        landfall: null,        // { year, location, x, y, ancestorName, speciesName }
        carnYear: null,
        giantFirst: null,      // { year, location, name, temp, veg }
        intelligentFirst: null, // { year, ancestorName, name, maxStage }
        islandSpeciations: [],
      };
      this.giantPressure = {};       // speciesId -> accumulated warm+lush large-size score
      this.intelligentPressure = {}; // speciesId -> accumulated sociality+stability score
      this._statTick = 0;
      this._curYear = 0;              // current tick year (for death records)
      this._tempTrail = [];          // recent global meanTemp samples (climate stability for giant pressure)
      this.recentDeaths = [];        // last <=128 individual deaths { id, speciesId, cause, year } (Fix D)
      this.watchedAgentId = null;    // agent id the inspector is showing (Fix D)
      this.watchedDeath = null;      // exact fate of the watched agent, single slot (Fix D)
    }

    init(world, climate, rng) {
      this.agents = [];
      this.nextAgentId = 1;
      this.species = [];
      this.speciesMap.clear();
      for (const g of ME.GUILD_ORDER) {
        this.speciesSeq[g] = 0;
        this._guildCounts[g] = 0;
      }
      this.kaiju = [];
      this.nextKaijuId = 1;
      this.isolationScore = {};
      this.isolationDuration = {};
      this.radiationBoostYears = 0;
      this.epidemicTrack = {};
      this.totalEpidemics = 0;
      this.landBridgeMigrations = [];
      this.migrationRecorded.clear();
      this.recentDisasterCause = { cause: '天変地異', year: -100 };
      this.giantPressure = {};
      this.intelligentPressure = {};
      this._statTick = 0;
      this._curYear = 0;
      this._tempTrail = [];
      this.recentDeaths = [];
      this.watchedAgentId = null;
      this.watchedDeath = null;
      this.milestones = {
        fishYear: null,
        mpredYear: null,
        plantLandfallYear: null,
        landfall: null,
        carnYear: null,
        giantFirst: null,
        intelligentFirst: null,
        islandSpeciations: [],
      };

      // Primordial Ocean Start: ONLY marine zooplankton (Z0) at Year 0!
      for (const def of ME.PRIMORDIAL_SPECIES) {
        this.speciesSeq[def.guild] = 1;
        const sp = this.makeSpeciesObject({
          id: def.id,
          code: def.code,
          name: def.name,
          guild: def.guild,
          diet: def.diet,
          parentId: null,
          originYear: 0,
          color: def.color,
          baseTraits: def.baseTraits,
          originBiome: def.originBiome,
          originBaseRegion: -1,
        });
        this.species.push(sp);
        this.speciesMap.set(sp.id, sp);
      }

      // Seed Z0 across productive ocean cells
      const oceanCells = [];
      const W = world.W;
      const H = world.H;
      for (let y = 3; y < H - 3; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (world.elev[i] < climate.seaLevel && world.plankton[i] > 0.25 && world.temp[i] > 1) {
            oceanCells.push({ x, y, i });
          }
        }
      }

      for (let k = 0; k < 280 && oceanCells.length > 0; k++) {
        const c = rng.pick(oceanCells);
        this.spawnAgent('Z0', c.x + rng.next(), c.y + rng.next(), null, rng, world, true);
      }

      this.recomputeSpeciesStats(0, climate, null, true);
    }

    makeSpeciesObject(cfg) {
      return {
        id: cfg.id,
        code: cfg.code,
        name: cfg.name,
        guild: cfg.guild,
        diet: cfg.diet || 'general', // plankton | grazer | browser | meat | omnivore | carrion | giant_herb | giant_carn
        parentId: cfg.parentId || null,
        originYear: cfg.originYear || 0,
        extinctYear: null,
        extinctCause: null,
        color: cfg.color || '#c8c4b0',
        baseTraits: Object.assign({ speed: 0.5, size: 0.5, coldTol: 0.5, heatTol: 0.5, nocturnal: 0.3, sociality: 0.45 }, cfg.baseTraits),
        meanTraits: Object.assign({ speed: 0.5, size: 0.5, coldTol: 0.5, heatTol: 0.5, nocturnal: 0.3, sociality: 0.45 }, cfg.baseTraits),
        count: 0,
        peakCount: 0,
        originBiome: cfg.originBiome || 'plains',
        originBaseRegion: cfg.originBaseRegion !== undefined ? cfg.originBaseRegion : -1,
        originIslandId: cfg.originIslandId || 0,
        visitedBaseRegions: cfg.originBaseRegion >= 0 ? [cfg.originBaseRegion] : [],
        techStage: cfg.guild === G.INTELLIGENT ? 1 : 0, // 1=coop hunting, 2=tools, 3=fire
        stageYear: cfg.originYear || 0,
        deathCauses: { thermal: 0, starvation: 0, predation: 0, epidemic: 0, disaster: 0, age: 0 },
        wasAlive: true,
      };
    }

    triggerRadiationBoost(years = 45) {
      this.radiationBoostYears = Math.max(this.radiationBoostYears, years);
    }

    recordDeath(speciesId, cause, agent) {
      const sp = this.speciesMap.get(speciesId);
      if (sp && sp.deathCauses && sp.deathCauses[cause] !== undefined) {
        sp.deathCauses[cause] += 1;
      }
      // Stamp the individual agent so the inspector can keep showing its
      // record (incl. death year & cause) after death (Fix D).
      if (agent) {
        agent.deathCause = cause;
        agent.deathYear = this._curYear;
        // Bounded ring of recent deaths so the UI can recover the exact
        // fate of a selected agent even after it leaves the agents array.
        this.recentDeaths.push({ id: agent.id, speciesId, cause, year: this._curYear });
        if (this.recentDeaths.length > 128) this.recentDeaths.shift();
        // The UI-watched agent (the one shown in the inspector) gets a
        // dedicated single-slot record that can never be evicted.
        if (agent.id === this.watchedAgentId) {
          this.watchedDeath = { id: agent.id, speciesId, cause, year: this._curYear };
        }
      }
    }

    spawnAgent(speciesId, x, y, parentTraits, rng, world, randomAge = false) {
      if (this.agents.length >= ME.MAX_AGENTS) return null;
      const sp = this.speciesMap.get(speciesId);
      if (!sp) return null;

      const base = parentTraits || sp.baseTraits;
      const isGiant = sp.guild === G.GIANT;
      const isSmall = sp.guild === G.SMALL;
      const maxSizeCap = isGiant ? 1.45 : isSmall ? 0.34 : 0.96;
      const minSizeCap = isGiant ? 1.02 : 0.06;
      const mutate = (val, sd, lo = 0.05, hi = 0.95) => ME.clamp(val + rng.gaussian(0, sd), lo, hi);
      const sd = parentTraits ? 0.044 : 0.055;

      const traits = {
        speed: mutate(base.speed, sd, 0.08, sp.guild === G.FLYING ? 0.98 : 0.95),
        size: mutate(base.size, sd, minSizeCap, maxSizeCap),
        coldTol: mutate(base.coldTol, sd),
        heatTol: mutate(base.heatTol, sd),
        nocturnal: mutate(base.nocturnal, sd * 0.75),
        sociality: mutate(base.sociality !== undefined ? base.sociality : 0.45, sd * 0.8),
      };


      const isMarine = ME.isMarineGuild(sp.guild);
      const maxAge =
        sp.guild === G.ZOOPLANKTON ? 5.5 + traits.size * 3 :
        sp.guild === G.SMALL ? 7.5 + traits.size * 5 :
        sp.guild === G.GIANT ? 24 + traits.size * 10 :
        sp.guild === G.INTELLIGENT ? 22 + traits.size * 8 :
        (isMarine ? 9.5 : 13.5) + traits.size * 8;
      const age = randomAge ? rng.range(0.5, maxAge * 0.62) : 0;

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
        energy: isGiant ? 120 : sp.guild === G.CARN || sp.guild === G.MPRED ? 66 : 58,
        age,
        maxAge,
        reproCooldown: randomAge ? rng.int(0, 6) : 7,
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

    getThermalStress(traits, cellTemp, sp) {
      const optTemp = 15.0 + (traits.heatTol - traits.coldTol) * 20.0;
      const isGiant = sp && sp.guild === G.GIANT;
      // Giants have narrower thermal tolerance & slow adaptability. Tuned so a
      // giant lineage can persist for centuries while the climate stays warm
      // and stable, yet still collapses quickly under cooling / sharp swings
      // (climate-coupled fragility is intentional, per design directive).
      const halfWidth = (isGiant ? 6.0 : 7.6) + (traits.coldTol + traits.heatTol) * (isGiant ? 2.8 : 4.2);
      const diff = Math.abs(cellTemp - optTemp);
      let stress = diff > halfWidth ? (diff - halfWidth) / (isGiant ? 7.5 : 9.5) : 0;

      if (cellTemp < 6) {
        let coldPen = Math.max(0, (6 - cellTemp) / 14) * Math.max(0, 0.85 - traits.coldTol);
        // Intelligent Stage 3 (Fire use) cuts cold stress by 70%!
        if (sp && sp.guild === G.INTELLIGENT && sp.techStage >= 3) {
          coldPen *= 0.30;
          stress *= 0.35;
        }
        if (isGiant) coldPen *= 1.9;
        stress += coldPen;
      } else if (cellTemp > 27) {
        let heatPen = Math.max(0, (cellTemp - 27) / 14) * Math.max(0, 0.85 - traits.heatTol);
        if (isGiant) heatPen *= 1.4;
        stress += heatPen;
      }
      return stress;
    }

    depositCarrion(world, ci, size, isMarine) {
      if (isMarine) return;
      world.carrion[ci] = Math.min(3.5, world.carrion[ci] + 0.35 + size * 0.65);
    }

    isPreyFor(hunterGuild, hunterDiet, preyGuild) {
      // Memoized (Fix B support): this is a pure function of its three
      // arguments and is called for every nearby agent pair every tick.
      // The cache changes no result and consumes no RNG.
      if (!this._preyCache) this._preyCache = new Map();
      const ck = hunterGuild + '|' + hunterDiet + '|' + preyGuild;
      const cached = this._preyCache.get(ck);
      if (cached !== undefined) return cached;
      const result = this._isPreyForRaw(hunterGuild, hunterDiet, preyGuild);
      this._preyCache.set(ck, result);
      return result;
    }

    _isPreyForRaw(hunterGuild, hunterDiet, preyGuild) {
      if (hunterGuild === G.FISH) return preyGuild === G.ZOOPLANKTON;
      if (hunterGuild === G.MPRED) return preyGuild === G.FISH || preyGuild === G.ZOOPLANKTON;
      if (hunterGuild === G.CARN) {
        return preyGuild === G.HERB || preyGuild === G.SMALL || preyGuild === G.SCAVENGER || preyGuild === G.INTELLIGENT || preyGuild === G.FLYING;
      }
      if (hunterGuild === G.GIANT && hunterDiet === 'giant_carn') {
        return preyGuild === G.GIANT || preyGuild === G.HERB || preyGuild === G.CARN;
      }
      if (hunterGuild === G.INTELLIGENT) {
        return preyGuild === G.HERB || preyGuild === G.SMALL || preyGuild === G.CARN || preyGuild === G.GIANT || preyGuild === G.SCAVENGER;
      }
      if (hunterGuild === G.FLYING) {
        return preyGuild === G.SMALL || preyGuild === G.FISH;
      }
      if (hunterGuild === G.SCAVENGER) {
        return preyGuild === G.SMALL;
      }
      return false;
    }

    step(world, climate, year, tickInYear, rng, onEvent) {
      this._curYear = year;
      this.rebuildSpatialIndex();

      const W = world.W;
      const H = world.H;
      const seaLevel = climate.seaLevel;
      const agents = this.agents;
      const countAtStart = agents.length;
      const newborns = [];
      const nightFactor = 0.5 + 0.5 * Math.cos(climate.dayPhase * Math.PI * 2);

      if (tickInYear === 0 && this.radiationBoostYears > 0) {
        this.radiationBoostYears--;
      }

      for (let idx = 0; idx < countAtStart; idx++) {
        const a = agents[idx];
        if (!a.alive) continue;

        const sp = this.speciesMap.get(a.speciesId);
        if (!sp) {
          a.alive = false;
          a.deathCause = 'unknown';
          a.deathYear = year;
          continue;
        }

        const g = a.guild;
        const isMarine = ME.isMarineGuild(g);
        const isFlying = g === G.FLYING;
        const isGiant = g === G.GIANT;
        const isIntel = g === G.INTELLIGENT;
        const isScav = g === G.SCAVENGER;
        const isSmall = g === G.SMALL;
        const isPurePred = g === G.CARN || g === G.MPRED || (isGiant && sp.diet === 'giant_carn');
        const tr = a.traits;

        // Age & natural senescence
        a.age += 1 / ME.TICKS_PER_YEAR;
        if (a.reproCooldown > 0) a.reproCooldown--;
        if (a.immune > 0) a.immune--;

        if (a.age >= a.maxAge) {
          if (rng.next() < 0.35 + (a.age - a.maxAge) * 0.4) {
            a.alive = false;
            this.recordDeath(a.speciesId, 'age', a);
            this.depositCarrion(world, ME.clampY(Math.floor(a.y)) * W + ME.wrapX(Math.floor(a.x)), tr.size, isMarine);
            continue;
          }
        }

        const cx = ME.wrapX(Math.floor(a.x));
        const cy = ME.clampY(Math.floor(a.y));
        const ci = cy * W + cx;
        const elev = world.elev[ci];
        const cellTemp = world.temp[ci];

        // Habitat survival checks (flying species can cross ocean freely!)
        if (!isMarine && !isFlying) {
          if (elev < seaLevel) {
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
              this.recordDeath(a.speciesId, 'disaster', a);
              continue;
            }
          }
          if (world.fire[ci] > 0.25) {
            a.energy -= 24 * world.fire[ci];
            if (rng.next() < 0.42) {
              a.alive = false;
              this.recordDeath(a.speciesId, 'disaster', a);
              this.depositCarrion(world, ci, tr.size, false);
              continue;
            }
          } else if (world.burnTimer[ci] > 18) {
            a.energy -= 18;
          }
          if (world.floodTimer[ci] > 0 && elev - seaLevel < 0.14) {
            a.energy -= 9;
            if (rng.next() < 0.16) {
              a.alive = false;
              this.recordDeath(a.speciesId, 'disaster', a);
              continue;
            }
          }
        } else if (isMarine) {
          if (elev >= seaLevel) {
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
              this.recordDeath(a.speciesId, 'disaster', a);
              continue;
            }
          }
        }

        // Day/night activity modulation
        let activity = ME.clamp(
          1.0 - nightFactor * (0.45 - tr.nocturnal * 0.40) - (1 - nightFactor) * (tr.nocturnal * 0.22),
          0.48,
          1.15
        );
        if (isIntel && sp.techStage >= 3) activity = Math.max(activity, 0.90);

        // Basal metabolic cost & thermal stress
        const thermalStress = this.getThermalStress(tr, cellTemp, sp);
        const baseRate =
          g === G.ZOOPLANKTON ? 2.15 :
          g === G.SMALL ? 2.10 :
          g === G.FLYING ? 2.55 :
          g === G.SCAVENGER ? 2.25 :
          g === G.CARN ? 2.48 :
          g === G.MPRED ? 2.90 :
          g === G.GIANT ? 4.45 :
          g === G.INTELLIGENT ? 2.75 :
          2.65;
        const basalCost =
          baseRate *
          (0.65 + tr.size * 0.46 + tr.speed * 0.25) *
          (0.85 + activity * 0.15) +
          thermalStress * thermalStress * (isGiant ? 6.2 : 4.2);
        a.energy -= basalCost;

        // Disease progression
        if (a.infected > 0) {
          a.infected--;
          a.energy -= 4.8;
          if (rng.next() < 0.062) {
            a.alive = false;
            this.recordDeath(a.speciesId, 'epidemic', a);
            this.recordEpidemicDeath(a.speciesId);
            this.depositCarrion(world, ci, tr.size, isMarine);
            continue;
          }
          if (a.infected === 0) {
            a.immune = 60;
          }
        }

        // Neighborhood scan
        let sameCount = 0;
        let preyIdx = -1;
        let localPreyCount = 0;
        let bestPreyDist = 99;
        let threatDx = 0;
        let threatDy = 0;
        let threatCount = 0;
        const canHunt = isPurePred || isIntel || isFlying || g === G.FISH || isScav;
        const scanRad = isPurePred || isIntel || isFlying ? 2 : 1;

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
                    if (a.infected > 0 && o.infected === 0 && o.immune === 0 && rng.next() < 0.13) {
                      o.infected = 9;
                      this.recordEpidemicCase(o.speciesId, cx, cy, year, isMarine);
                    }
                  }
                  if (canHunt && o.speciesId !== a.speciesId && this.isPreyFor(g, sp.diet, o.guild)) {
                    // For giant_carn hunting giant, only hunt giant_herb (not same species)
                    if (isGiant && o.guild === G.GIANT && this.speciesMap.get(o.speciesId)?.diet === 'giant_carn') {
                      // skip cannibalizing fellow giant carnivores
                    } else {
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
                    }
                  } else if (isClose && this.isPreyFor(o.guild, this.speciesMap.get(o.speciesId)?.diet, g)) {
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

        // Density-dependent epidemic emergence (rare species protected against spontaneous outbreak)
        if (sp.count >= 25 && sameCount >= 10 && a.infected === 0 && a.immune === 0 && rng.next() < 0.0005 * (sameCount - 9)) {
          a.infected = 9;
          this.recordEpidemicCase(a.speciesId, cx, cy, year, isMarine);
        }

        // Territorial interference / crowding stress (reduced for small rare populations!)
        if (isPurePred && sameCount >= 2) {
          a.energy -= (sameCount - 1) * (isGiant ? 1.1 : 1.35);
        } else if (!isPurePred && sameCount > (isIntel ? 10 : 7)) {
          a.energy -= (sameCount - 7) * 0.68;
        }

        // FORAGING, HUNTING & MOVEMENT
        const moveStep = (0.55 + tr.speed * (isFlying ? 1.85 : 1.15)) * activity;
        let dirX = a.vx * 0.5 + rng.range(-0.48, 0.48);
        let dirY = a.vy * 0.5 + rng.range(-0.48, 0.48);

        // 1. SCAVENGER: seeks & consumes carrion biomass!
        if (isScav) {
          if (world.carrion[ci] > 0.05) {
            const take = Math.min(world.carrion[ci], 0.35 + tr.size * 0.25);
            world.carrion[ci] = Math.max(0, world.carrion[ci] - take);
            a.energy += take * 88;
          } else if (world.veg[ci] > 0.16 && a.energy < 52) {
            // Detritus / fallen-matter scavenging keeps scavengers viable between carcass booms
            world.veg[ci] = Math.max(0, world.veg[ci] - 0.04);
            a.energy += 9.5;
          }
          // Steer toward highest carrion in 5x5
          let bestCar = world.carrion[ci] * 1.1;
          let bx = 0, by = 0;
          for (let dy = -2; dy <= 2; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= H) continue;
            for (let dx = -2; dx <= 2; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = ME.wrapX(cx + dx);
              const ni = ny * W + nx;
              if (world.elev[ni] < seaLevel) continue;
              if (world.carrion[ni] > bestCar) {
                bestCar = world.carrion[ni];
                bx = dx;
                by = dy;
              }
            }
          }
          if (bx !== 0 || by !== 0) {
            dirX = bx;
            dirY = by;
          } else if (preyIdx !== -1 && a.energy < 48) {
            const prey = agents[preyIdx];
            if (prey.alive && bestPreyDist < 2.2 && rng.next() < 0.28) {
              prey.alive = false;
              this.recordDeath(prey.speciesId, 'predation', prey);
              a.energy += 20;
            }
          }
          this.tryMoveAgent(a, dirX, dirY, moveStep, world, seaLevel, false, false);
        }
        // 2. PURE PREDATORS (Carnivores, Marine Predators, Giant Carnivores)
        else if (isPurePred) {
          if (preyIdx !== -1 && a.energy < (isGiant ? 105 : 70)) {
            const prey = agents[preyIdx];
            if (prey.alive) {
              let ddx = prey.x - a.x;
              if (ddx > W * 0.5) ddx -= W;
              if (ddx < -W * 0.5) ddx += W;
              const ddy = prey.y - a.y;
              const dist = Math.hypot(ddx, ddy) || 0.01;
              dirX = ddx / dist;
              dirY = ddy / dist;

              if (dist < (g === G.CARN || isGiant ? 1.85 : 1.65)) {
                const k2 = g === G.CARN ? 1.8 : isGiant ? 1.2 : 3.2;
                const densityFactor = (localPreyCount * localPreyCount) / (localPreyCount * localPreyCount + k2);
                const interference = 1 / (1 + sameCount * 0.42);
                const preyCi = ME.clampY(Math.floor(prey.y)) * W + ME.wrapX(Math.floor(prey.x));
                const coverRefuge = !isMarine && world.veg[preyCi] > 0.42 ? 0.70 : 1.0;
                const smallEvade = prey.guild === G.SMALL ? 0.42 : prey.guild === G.FLYING ? 0.22 : 1.0;
                const preySp = this.speciesMap.get(prey.speciesId);
                const rareRefuge = preySp && preySp.count < 16 ? 0.45 : 1.0;
                const herbTot = this._guildCounts[G.HERB] + this._guildCounts[G.SMALL] + this._guildCounts[G.GIANT];
                const sparseDilution = g === G.CARN ? ME.clamp(herbTot / 90, 0.28, 1.0) : 1.0;

                const catchProb =
                  ME.clamp(
                    0.50 + (tr.speed - prey.traits.speed) * 0.36 + (tr.size - prey.traits.size) * 0.24,
                    0.15,
                    0.82
                  ) *
                  densityFactor *
                  interference *
                  coverRefuge *
                  smallEvade *
                  rareRefuge *
                  sparseDilution;

                if (rng.next() < catchProb) {
                  prey.alive = false;
                  this.recordDeath(prey.speciesId, 'predation', prey);
                  this.depositCarrion(world, preyCi, prey.traits.size * 0.6, isMarine);
                  a.energy += (isGiant ? 48 : g === G.CARN ? 26 : 24) + prey.traits.size * (isGiant ? 28 : 14);
                } else {
                  a.energy -= 1.2;
                }
              }
            }
          } else {
            // Roam toward rich habitat
            const resArr = isMarine ? world.plankton : world.veg;
            let bestVal = -1, bx = 0, by = 0;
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
            if (bestVal > 0.18) {
              dirX = dirX * 0.45 + bx * 0.35;
              dirY = dirY * 0.45 + by * 0.35;
            }
          }
          this.tryMoveAgent(a, dirX, dirY, moveStep * 1.15, world, seaLevel, isMarine, false);
        }
        // 3. INTELLIGENT SPECIES (Omnivorous, Cooperative Hunting Stage 1, Tools Stage 2, Fire Stage 3!)
        else if (isIntel) {
          const coopBonus = 1 + Math.min(0.6, sameCount * 0.14); // Stage 1: cooperative group efficiency
          const toolBonus = sp.techStage >= 2 ? 1.45 : 1.0;      // Stage 2: tools unlock hidden roots/nuts/shells

          // Opportunistic foraging (plants + roots/shells via tools)
          const vegHere = world.veg[ci];
          if (vegHere > 0.06 || sp.techStage >= 2) {
            const avail = Math.max(vegHere, sp.techStage >= 2 ? 0.14 : 0);
            const bite = Math.min(avail, 0.09);
            if (vegHere > 0.04) world.veg[ci] = Math.max(0, vegHere - bite * 0.7);
            a.energy += bite * 105 * toolBonus * (0.8 + coopBonus * 0.25);
          }

          // Cooperative hunting — REBALANCED (Fix F): intelligent hunters are
          // a real extinction risk, but must not erase the terrestrial
          // guilds. Three brakes, all rooted in optimal foraging:
          //  (1) Prey switching: as total terrestrial prey falls, hunting
          //      efficiency collapses toward zero and the band lives by
          //      gathering instead (steep scarcity dilution, near-zero floor).
          //  (2) Rare-prey protection: hunting profitability scales with
          //      the target species' abundance (see speciesFactor below),
          //      so a species down to a few dozen individuals is almost
          //      never worth taking and intelligence alone rarely delivers
          //      the finishing blow.
          //  (3) Own-density dependence: the more intelligent hunters there
          //      are, the less each one gains (interference / territorial
          //      division), and their breeding threshold rises (below).
          if (preyIdx !== -1 && a.energy < 74) {
            const prey = agents[preyIdx];
            if (prey.alive) {
              let ddx = prey.x - a.x;
              if (ddx > W * 0.5) ddx -= W;
              if (ddx < -W * 0.5) ddx += W;
              const ddy = prey.y - a.y;
              const dist = Math.hypot(ddx, ddy) || 0.01;
              dirX = ddx / dist;
              dirY = ddy / dist;

              if (dist < 1.90) {
                const terrPrey = this._guildCounts[G.HERB] + this._guildCounts[G.SMALL] + this._guildCounts[G.GIANT];
                const sparseDil = ME.clamp((terrPrey - 30) / 170, 0.04, 1.0);
                const intelCrowd = ME.clamp(1.12 - (this._guildCounts[G.INTELLIGENT] || 0) / 500, 0.55, 1.0);
                const k2 = 2.0;
                const densF = (localPreyCount * localPreyCount) / (localPreyCount * localPreyCount + k2);
                // Per-species profitability (Fix F, second pass — measured
                // failure of the first pass: the starvation override on
                // rare-prey protection switched protection OFF exactly when
                // prey got scarce, and prey populations were hunted to
                // absolute zero and stayed there for 2,000 years). Optimal
                // foraging is now per prey SPECIES: encounter profitability
                // scales with that species' total abundance, so a rare
                // species is almost never worth taking and hunters
                // effectively switch to abundant prey or gathering. There is
                // no hunger override — a starving band gathers, it does not
                // finish off the last members of a rare species.
                const preySp = this.speciesMap.get(prey.speciesId);
                const speciesFactor = preySp ? ME.clamp(preySp.count / 200, 0.02, 1.0) : 1.0;
                // Base rate also lowered (0.32 -> 0.18, cap 0.50 -> 0.32):
                // intelligent bands are omnivores whose staple is gathering;
                // even against abundant prey the first-pass kill rate erased
                // mid-size herbivore species within decades of emergence.
                const huntProb = ME.clamp(0.18 * coopBonus * (sp.techStage >= 2 ? 1.15 : 1.0), 0.08, 0.32) * densF * sparseDil * intelCrowd * speciesFactor;
                if (rng.next() < huntProb) {
                  prey.alive = false;
                  this.recordDeath(prey.speciesId, 'predation', prey);
                  const preyCi = ME.clampY(Math.floor(prey.y)) * W + ME.wrapX(Math.floor(prey.x));
                  this.depositCarrion(world, preyCi, prey.traits.size * 0.4, false);
                  a.energy += 26 + prey.traits.size * 16;
                }
              }
            }
          } else {
            // Move toward richest food / kin group
            let bestVal = vegHere * 1.05, bx = 0, by = 0;
            for (let dy = -1; dy <= 1; dy++) {
              const ny = cy + dy;
              if (ny < 0 || ny >= H) continue;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = ME.wrapX(cx + dx);
                const ni = ny * W + nx;
                if (world.elev[ni] < seaLevel) continue;
                const val = world.veg[ni] - this.getThermalStress(tr, world.temp[ni], sp) * 0.2;
                if (val > bestVal) {
                  bestVal = val;
                  bx = dx;
                  by = dy;
                }
              }
            }
            if (bx !== 0 || by !== 0) {
              dirX = bx + rng.range(-0.2, 0.2);
              dirY = by + rng.range(-0.2, 0.2);
            }
          }

          // Stage 3 (Fire use): occasional escaped fire in dry forests!
          if (sp.techStage >= 3 && world.veg[ci] > 0.36 && world.moisture[ci] < 0.38 && world.fire[ci] === 0 && rng.next() < 0.0005) {
            world.fire[ci] = 0.85;
          }

          this.tryMoveAgent(a, dirX, dirY, moveStep * 1.05, world, seaLevel, false, false);
        }
        // 4. FLYING SPECIES (Crosses ocean, colonizes islands, feeds on canopy/coastal fish/small prey!)
        else if (isFlying) {
          const overLand = elev >= seaLevel;
          if (overLand && world.veg[ci] > 0.14) {
            const bite = Math.min(world.veg[ci] - 0.04, 0.08);
            world.veg[ci] = Math.max(0, world.veg[ci] - bite);
            a.energy += bite * 140;
          } else if (!overLand && world.plankton[ci] > 0.25) {
            // Coastal/pelagic foraging
            a.energy += 6.5 * world.plankton[ci];
          }
          if (preyIdx !== -1 && a.energy < 68) {
            const prey = agents[preyIdx];
            if (prey.alive && bestPreyDist < 2.4 && rng.next() < 0.36) {
              prey.alive = false;
              this.recordDeath(prey.speciesId, 'predation', prey);
              a.energy += 22;
            }
          }

          // Flying long-range dispersal across sea & continents
          if (a.migTimer <= 0 && (!overLand || world.veg[ci] < 0.18)) {
            const ang = rng.range(0, Math.PI * 2);
            a.migX = Math.cos(ang);
            a.migY = Math.sin(ang);
            a.migTimer = rng.int(8, 18);
          }
          if (a.migTimer > 0) {
            a.migTimer--;
            dirX = a.migX * 1.2 + rng.range(-0.25, 0.25);
            dirY = a.migY * 1.2 + rng.range(-0.25, 0.25);
          } else {
            let bestVal = overLand ? world.veg[ci] : 0;
            let bx = 0, by = 0;
            for (let dy = -2; dy <= 2; dy += 2) {
              const ny = cy + dy;
              if (ny < 0 || ny >= H) continue;
              for (let dx = -2; dx <= 2; dx += 2) {
                const nx = ME.wrapX(cx + dx);
                const ni = ny * W + nx;
                const val = world.elev[ni] >= seaLevel ? world.veg[ni] : world.plankton[ni] * 0.35;
                if (val > bestVal) {
                  bestVal = val;
                  bx = dx;
                  by = dy;
                }
              }
            }
            if (bx !== 0 || by !== 0) {
              dirX = bx;
              dirY = by;
            }
          }
          this.tryMoveAgent(a, dirX, dirY, moveStep, world, seaLevel, false, true);
        }
        // 5. PRIMARY CONSUMERS (Zooplankton, Fish, Herbivores, Small, Giant Herbivores)
        else {
          const resArr = isMarine ? world.plankton : world.veg;
          const localFood = resArr[ci];
          const minFood = isGiant ? 0.15 : isMarine ? 0.06 : 0.08;

          // Diet niche bonus: browser prefers forest (vegStage >= 2), grazer prefers plains (vegStage <= 2)
          let nicheBonus = 1.0;
          if (g === G.HERB || isGiant) {
            if (sp.diet === 'browser') nicheBonus = world.vegStage[ci] >= 2 ? 1.22 : 0.78;
            else if (sp.diet === 'grazer') nicheBonus = world.vegStage[ci] <= 2 ? 1.18 : 0.84;
          }

          if (localFood > minFood) {
            const bite = Math.min(localFood - 0.02, (isGiant ? 0.28 : isSmall ? 0.06 : 0.10) + tr.size * 0.06);
            if (bite > 0) {
              resArr[ci] = Math.max(0, localFood - bite);
              const gainMult =
                g === G.ZOOPLANKTON ? 128 :
                g === G.FISH ? 142 :
                isGiant ? 155 :
                isSmall ? 172 : 164;
              a.energy += bite * gainMult * nicheBonus;
              if (!isMarine && resArr[ci] < 0.08) {
                world.fertility[ci] = Math.max(0.35, world.fertility[ci] - 0.06);
                world.vegStage[ci] = 0;
              }
            }
            a.migTimer = Math.max(0, a.migTimer - 2);
          } else {
            // Depleted local pasture -> long-distance migration
            if (a.migTimer <= 0) {
              // Giants (Fix A persistence): a random walk starves a giant
              // herd in a grazed-out area, so they first scan a wide radius
              // for the richest pasture and head straight for it.
              let headed = false;
              if (isGiant && !isMarine) {
                let bestV = minFood, bx = 0, by = 0;
                for (let dy = -3; dy <= 3; dy++) {
                  const ny = cy + dy;
                  if (ny < 0 || ny >= H) continue;
                  for (let dx = -3; dx <= 3; dx++) {
                    if (dx === 0 && dy === 0) continue;
                    const nx = ME.wrapX(cx + dx);
                    const ni = ny * W + nx;
                    if (world.elev[ni] < seaLevel || world.fire[ni] > 0) continue;
                    if (world.veg[ni] > bestV) { bestV = world.veg[ni]; bx = dx; by = dy; }
                  }
                }
                if (bx !== 0 || by !== 0) {
                  const len = Math.hypot(bx, by) || 1;
                  a.migX = bx / len;
                  a.migY = by / len;
                  a.migTimer = 5;
                  headed = true;
                }
              }
              if (!headed) {
                const ang = rng.range(0, Math.PI * 2);
                a.migX = Math.cos(ang);
                a.migY = Math.sin(ang);
                a.migTimer = rng.int(6, 14);
              }
            } else {
              a.migTimer--;
            }
          }

          // Fish also opportunistically eat zooplankton!
          if (g === G.FISH && preyIdx !== -1 && a.energy < 70 && bestPreyDist < 2.0) {
            const zp = agents[preyIdx];
            if (zp.alive && rng.next() < 0.35) {
              zp.alive = false;
              this.recordDeath(zp.speciesId, 'predation', zp);
              a.energy += 18;
            }
          }

          if (threatCount > 0 && !isGiant) {
            const len = Math.hypot(threatDx, threatDy) || 1;
            dirX = (threatDx / len) * 1.3;
            dirY = (threatDy / len) * 1.3;
          } else if (a.migTimer > 0) {
            dirX = a.migX * 1.15 + rng.range(-0.25, 0.25);
            dirY = a.migY * 1.15 + rng.range(-0.25, 0.25);
          } else {
            let bestVal = localFood * 1.05, bx = 0, by = 0;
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
                const tPen = this.getThermalStress(tr, world.temp[ni], sp) * 0.25;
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

          if (isMarine) {
            dirX += world.currentX[ci] * (g === G.ZOOPLANKTON ? 0.65 : 0.35);
            dirY += world.currentY[ci] * (g === G.ZOOPLANKTON ? 0.65 : 0.35);
          }

          this.tryMoveAgent(a, dirX, dirY, moveStep, world, seaLevel, isMarine, false);
        }

        // Cross-continent land-bridge dispersal check (terrestrial non-flying)
        if (!isMarine && !isFlying) {
          const ncx = ME.wrapX(Math.floor(a.x));
          const ncy = ME.clampY(Math.floor(a.y));
          const newBaseRid = world.baseRegionId[ncy * W + ncx];
          const fromSz = (world.baseRegionSizes && world.baseRegionSizes[a.originBaseRegion]) || 0;
          const toSz = (world.baseRegionSizes && world.baseRegionSizes[newBaseRid]) || 0;
          if (newBaseRid >= 0 && a.originBaseRegion >= 0 && newBaseRid !== a.originBaseRegion && fromSz >= 60 && toSz >= 60) {
            const fromName = world.baseRegionNames[a.originBaseRegion] || `陸域${a.originBaseRegion}`;
            const toName = world.baseRegionNames[newBaseRid] || `陸域${newBaseRid}`;
            const key = `${a.speciesId}:${a.originBaseRegion}->${newBaseRid}`;
            if (!this.migrationRecorded.has(key)) {
              this.migrationRecorded.add(key);
              if (!sp.visitedBaseRegions.includes(newBaseRid)) sp.visitedBaseRegions.push(newBaseRid);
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
              if (onEvent) onEvent('migration', rec);
            }
            a.originBaseRegion = newBaseRid;
          }
        }

        // Energy clamp & exact death-cause attribution (Fix 2!)
        a.energy = Math.min(a.energy, isGiant ? 215 : 118);
        if (a.energy <= 0) {
          a.alive = false;
          const cause = thermalStress >= 0.45 ? 'thermal' : 'starvation';
          this.recordDeath(a.speciesId, cause, a);
          this.depositCarrion(world, ci, tr.size, isMarine);
          continue;
        }

        // Reproduction (with gentle low-population Allee/recovery boost so rare species aren't instantly snuffed out by noise)
        const rareRecovery = sp.count > 0 && sp.count < 16 ? 0.86 : 1.0;
        const maturity = isGiant ? 3.5 : isIntel ? 2.6 : isPurePred ? 1.5 : isSmall ? 0.55 : 0.9;
        let reproThresh =
          (isGiant ? 112 : isPurePred ? 82 : isSmall ? 54 : isIntel ? 84 : 68) * rareRecovery +
          tr.size * 10;
        // Fix F: intelligent species are density-limited — as their own
        // population grows, territories and social friction raise the
        // energy needed to breed, so they plateau instead of overrunning
        // the continent and hunting everything else to extinction.
        if (isIntel) {
          reproThresh *= 1 + (this._guildCounts[G.INTELLIGENT] || 0) / 320;
        }
        const maxPerCellCrowd = isGiant ? 2 : isPurePred ? 2 : isSmall ? 10 : 7;

        // Per-guild soft ceiling so no single guild starves MAX_AGENTS for all others
        const guildCap =
          g === G.ZOOPLANKTON ? 620 :
          g === G.FISH ? 720 :
          g === G.MPRED ? 260 :
          g === G.HERB ? 680 :
          g === G.CARN ? 220 :
          g === G.SMALL ? 340 :
          g === G.FLYING ? 280 :
          g === G.SCAVENGER ? 180 :
          g === G.GIANT ? 110 :
          g === G.INTELLIGENT ? 190 : 300;

        if (
          a.energy >= reproThresh &&
          a.reproCooldown === 0 &&
          a.age >= maturity &&
          a.age <= a.maxAge * 0.86 &&
          sameCount < maxPerCellCrowd &&
          (this._guildCounts[g] || 0) < guildCap &&
          agents.length + newborns.length < ME.MAX_AGENTS
        ) {
          const childEnergy = a.energy * 0.44;
          a.energy *= 0.50;
          a.reproCooldown =
            isGiant ? Math.round(20 + tr.size * 8) :
            isIntel ? Math.round(14 + tr.size * 6) :
            isPurePred ? Math.round(14 + tr.size * 8) :
            isSmall ? Math.round(3 + tr.size * 3) :
            Math.round(6 + tr.size * 5);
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

      // Update Kaiju
      this.stepKaiju(world, climate, year, rng, onEvent);

      // Compact dead agents
      let write = 0;
      for (let i = 0; i < agents.length; i++) {
        if (agents[i].alive) agents[write++] = agents[i];
      }
      agents.length = write;

      // Flush epidemic reports (with strict land/sea naming!)
      this.flushEpidemicReports(world, year, onEvent);

      // Throttled full trait averaging (every 3 ticks) while updating exact counts every tick
      this._statTick++;
      this.recomputeSpeciesStats(year, climate, onEvent, this._statTick % 3 === 0);

      // Check Primordial -> Fish -> Landfall -> Carnivore transitions (twice a year)
      if (tickInYear === 3 || tickInYear === 9) {
        this.checkEvolutionaryTransitions(world, climate, year, rng, onEvent);
      }

      // Check Speciation, New Roles, Giants, Intelligence (every 8 years in summer for natural century-scale pacing!)
      if (year >= 24 && year % 8 === 0 && tickInYear === 6) {
        this.checkSpeciationAndRoles(world, climate, year, rng, onEvent);
        this.stepIntelligentStages(year, onEvent);
      }
    }

    tryMoveAgent(a, dx, dy, stepLen, world, seaLevel, isMarine, canFly) {
      const len = Math.hypot(dx, dy);
      if (len < 0.001) return;
      const ux = (dx / len) * stepLen;
      const uy = (dy / len) * stepLen;

      const nx = ME.wrapX(a.x + ux);
      const ny = ME.clamp(a.y + uy, 0.5, ME.GRID_H - 1.5);
      if (canFly) {
        a.x = nx;
        a.y = ny;
        a.vx = ux;
        a.vy = uy;
        return;
      }

      const nci = Math.floor(ny) * ME.GRID_W + Math.floor(nx);
      const valid = isMarine ? world.elev[nci] < seaLevel : world.elev[nci] >= seaLevel;

      if (valid) {
        a.x = nx;
        a.y = ny;
        a.vx = ux;
        a.vy = uy;
      } else {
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

    /**
     * Fix 3: Store an actual infected organism's exact cell (never a cross-bay centroid!)
     */
    recordEpidemicCase(speciesId, cx, cy, year, isMarine) {
      let tr = this.epidemicTrack[speciesId];
      if (!tr) {
        tr = { active: true, cases: 0, deaths: 0, sampleX: cx, sampleY: cy, isMarine, startYear: year, quietTicks: 0 };
        this.epidemicTrack[speciesId] = tr;
      }
      tr.active = true;
      tr.cases++;
      tr.quietTicks = 0;
    }

    recordEpidemicDeath(speciesId) {
      const tr = this.epidemicTrack[speciesId];
      if (tr) tr.deaths++;
    }

    flushEpidemicReports(world, year, onEvent) {
      for (const [spId, tr] of Object.entries(this.epidemicTrack)) {
        tr.quietTicks++;
        if (tr.quietTicks >= 12) {
          if (tr.cases >= 12 && tr.deaths >= 4) {
            this.totalEpidemics++;
            const sp = this.speciesMap.get(spId);
            if (onEvent && sp) {
              const isMarine = ME.isMarineGuild(sp.guild);
              const locName = world.getLocationNameForGuild(tr.sampleX, tr.sampleY, isMarine);
              onEvent('epidemic', {
                year,
                speciesId: spId,
                speciesName: sp.name,
                guild: sp.guild,
                location: locName,
                cases: tr.cases,
                deaths: tr.deaths,
                x: tr.sampleX,
                y: tr.sampleY,
              });
            }
          }
          delete this.epidemicTrack[spId];
        }
      }
    }

    /**
     * Fix 2: Determine actual extinction cause from recorded mortality breakdown!
     */
    resolveExtinctionCause(sp, year, climate) {
      const dc = sp.deathCauses || {};
      const entries = [
        { k: 'thermal', v: dc.thermal || 0 },
        { k: 'starvation', v: dc.starvation || 0 },
        { k: 'predation', v: dc.predation || 0 },
        { k: 'epidemic', v: dc.epidemic || 0 },
        { k: 'disaster', v: dc.disaster || 0 },
      ];
      entries.sort((a, b) => b.v - a.v);

      const top = entries[0];
      const second = entries[1];
      const recentDis = year - this.recentDisasterCause.year <= 14;

      // On tie or very low counts, prioritize active climate/disaster event
      if (top.v === 0 || (second && Math.abs(top.v - second.v) < 0.6)) {
        if (climate && climate.iceAgeActive) return '寒冷死・氷河期';
        if (climate && climate.meanTemp >= 18.0) return '高温死・温暖化';
        if (recentDis) return this.recentDisasterCause.cause;
      }

      if (top.k === 'thermal') {
        if (climate && (climate.iceAgeActive || climate.meanTemp < 9)) return '寒冷死・氷河期';
        if (climate && climate.meanTemp >= 17.5) return '高温死・温暖化';
        return '気温不適・環境変動';
      }
      if (top.k === 'predation') return '捕食圧・生存競争';
      if (top.k === 'epidemic') return '疫病・感染症流行';
      if (top.k === 'disaster') return recentDis ? this.recentDisasterCause.cause : '天変地異（災害・火災等）';
      if (top.k === 'starvation') return '飢餓・資源枯渇';
      return '個体群衰退・自然淘汰';
    }

    recomputeSpeciesStats(year, climate, onEvent, fullTraits = true) {
      const gc = this._guildCounts;
      for (let i = 0; i < ME.GUILD_ORDER.length; i++) gc[ME.GUILD_ORDER[i]] = 0;

      const species = this.species;
      for (let i = 0; i < species.length; i++) {
        const sp = species[i];
        sp._c = 0;
        if (fullTraits) {
          sp._sp = 0; sp._sz = 0; sp._ct = 0; sp._ht = 0; sp._nc = 0; sp._so = 0;
        }
      }

      const agents = this.agents;
      const spMap = this.speciesMap;
      for (let i = 0; i < agents.length; i++) {
        const a = agents[i];
        if (!a.alive) continue;
        const sp = spMap.get(a.speciesId);
        if (!sp) continue;
        sp._c++;
        if (fullTraits) {
          sp._sp += a.traits.speed;
          sp._sz += a.traits.size;
          sp._ct += a.traits.coldTol;
          sp._ht += a.traits.heatTol;
          sp._nc += a.traits.nocturnal;
          sp._so += a.traits.sociality;
        }
      }

      for (let i = 0; i < species.length; i++) {
        const sp = species[i];
        const c = sp._c;
        sp.count = c;
        if (c > 0) {
          gc[sp.guild] = (gc[sp.guild] || 0) + c;
          if (c > sp.peakCount) sp.peakCount = c;
          if (fullTraits) {
            sp.meanTraits.speed = sp._sp / c;
            sp.meanTraits.size = sp._sz / c;
            sp.meanTraits.coldTol = sp._ct / c;
            sp.meanTraits.heatTol = sp._ht / c;
            sp.meanTraits.nocturnal = sp._nc / c;
            sp.meanTraits.sociality = sp._so / c;
            if (sp.deathCauses) {
              sp.deathCauses.thermal *= 0.86;
              sp.deathCauses.starvation *= 0.86;
              sp.deathCauses.predation *= 0.86;
              sp.deathCauses.epidemic *= 0.86;
              sp.deathCauses.disaster *= 0.86;
              sp.deathCauses.age *= 0.86;
            }
          }
          sp.wasAlive = true;
          if (sp.extinctYear !== null) {
            sp.extinctYear = null;
            sp.extinctCause = null;
          }
        } else if (sp.wasAlive && sp.extinctYear === null) {
          sp.extinctYear = year;
          sp.extinctCause = this.resolveExtinctionCause(sp, year, climate);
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
    }

    /**
     * Major Expansion 1: Emergent Primordial -> Fish -> Marine Predator -> Landfall -> Carnivore transitions!
     * Strictly condition-driven (never hardcoded years): disasters genuinely delay or alter timing.
     */
    checkEvolutionaryTransitions(world, climate, year, rng, onEvent) {
      const W = world.W;
      const H = world.H;
      const seaLevel = climate.seaLevel;

      // 1. Primordial Fish emergence from Zooplankton (needs evolved larger & faster cohort -> takes ~25-65 yrs naturally!)
      if (this.milestones.fishYear === null && this._guildCounts[G.FISH] === 0) {
        const zpAgents = this.agents.filter((a) => a.alive && a.guild === G.ZOOPLANKTON);
        if (zpAgents.length >= 260) {
          // Natural upward selection on faster/larger zooplankton that graze more efficiently
          const candidates = zpAgents.filter((a) => a.traits.size >= 0.28 && a.traits.speed >= 0.32);
          if (candidates.length >= 18) {
            const parentSp = this.speciesMap.get(candidates[0].speciesId) || this.species[0];
            const fishSp = this.registerNewSpecies({
              parent: parentSp,
              guild: G.FISH,
              diet: 'plankton',
              name: '原始無顎魚',
              color: '#72b0b8',
              biome: 'ocean',
              reg: -1,
              year,
              traits: { speed: 0.50, size: 0.38, coldTol: 0.48, heatTol: 0.50, nocturnal: 0.30, sociality: 0.50 },
            });
            const founders = candidates.slice(0, Math.min(28, candidates.length));
            let sx = 0, sy = 0;
            for (const f of founders) {
              f.speciesId = fishSp.id;
              f.guild = G.FISH;
              f.traits.size = ME.clamp(f.traits.size + 0.10, 0.34, 0.55);
              f.traits.speed = ME.clamp(f.traits.speed + 0.12, 0.42, 0.65);
              f.maxAge = 10.5;
              sx += f.x;
              sy += f.y;
            }
            const fx = Math.round(sx / founders.length);
            const fy = Math.round(sy / founders.length);
            this.milestones.fishYear = year;
            this.triggerRadiationBoost(30);
            if (onEvent) {
              onEvent('era_fish', {
                year,
                ancestorName: parentSp.name,
                speciesName: fishSp.name,
                x: fx,
                y: fy,
                location: world.getOceanSectorName(fx, fy),
              });
            }
          }
        }
        return;
      }

      // 2. Large Marine Predators emerge ONLY after Fish population is thriving (>= 180)
      if (this.milestones.mpredYear === null && this._guildCounts[G.FISH] >= 180 && this._guildCounts[G.MPRED] === 0) {
        const fishAgents = this.agents.filter((a) => a.alive && a.guild === G.FISH);
        const bigFish = fishAgents.filter((a) => a.traits.size >= 0.42 || a.traits.speed >= 0.54);
        if (bigFish.length >= 16) {
          const parentSp = this.speciesMap.get(bigFish[0].speciesId);
          const mpredSp = this.registerNewSpecies({
            parent: parentSp,
            guild: G.MPRED,
            diet: 'meat',
            name: '原始甲冑捕食魚',
            color: '#d48b45',
            biome: 'ocean',
            reg: -1,
            year,
            traits: { speed: 0.60, size: 0.64, coldTol: 0.48, heatTol: 0.50, nocturnal: 0.48, sociality: 0.35 },
          });
          const founders = bigFish.slice(0, Math.min(22, bigFish.length));
          let sx = 0, sy = 0;
          for (const f of founders) {
            f.speciesId = mpredSp.id;
            f.guild = G.MPRED;
            f.traits.size = ME.clamp(f.traits.size + 0.16, 0.56, 0.78);
            f.traits.speed = ME.clamp(f.traits.speed + 0.08, 0.52, 0.72);
            f.energy = 75;
            f.maxAge = 14;
            sx += f.x;
            sy += f.y;
          }
          const fx = Math.round(sx / founders.length);
          const fy = Math.round(sy / founders.length);
          this.milestones.mpredYear = year;
          this.triggerRadiationBoost(30);
          if (onEvent) {
            onEvent('mpred_emerged', {
              year,
              ancestorName: parentSp.name,
              speciesName: mpredSp.name,
              x: fx,
              y: fy,
              location: world.getOceanSectorName(fx, fy),
            });
          }
        }
      }

      // 3. Animal Landfall: coastal/shallow fish evolve into terrestrial herbivore ONLY after land plants are established!
      if (
        this.milestones.landfall === null &&
        climate.landPlantStage >= 1 &&
        world.vegetatedLandCount >= 75 &&
        this._guildCounts[G.FISH] >= 80
      ) {
        // Find fish located in shallow sea adjacent to vegetated land!
        const coastalFish = [];
        for (let i = 0; i < this.agents.length; i++) {
          const a = this.agents[i];
          if (!a.alive || a.guild !== G.FISH) continue;
          const cx = ME.wrapX(Math.floor(a.x));
          const cy = ME.clampY(Math.floor(a.y));
          if (world.elev[cy * W + cx] < seaLevel - 0.18) continue; // must be shallow coastal shelf
          // Check adjacent land cell with vegetation
          let landCell = null;
          for (let dy = -2; dy <= 2 && !landCell; dy++) {
            const ny = cy + dy;
            if (ny < 2 || ny >= H - 2) continue;
            for (let dx = -2; dx <= 2; dx++) {
              const nx = ME.wrapX(cx + dx);
              const ni = ny * W + nx;
              if (world.elev[ni] >= seaLevel && world.veg[ni] >= 0.18) {
                landCell = { x: nx, y: ny, i: ni };
                break;
              }
            }
          }
          if (landCell) coastalFish.push({ agent: a, land: landCell });
        }

        if (coastalFish.length >= 10) {
          const anchor = coastalFish[0];
          const parentSp = this.speciesMap.get(anchor.agent.speciesId);
          const landReg = world.baseRegionId[anchor.land.i];
          const locName = world.getLocationNameForGuild(anchor.land.x, anchor.land.y, false);

          const herbSp = this.registerNewSpecies({
            parent: parentSp,
            guild: G.HERB,
            diet: 'grazer',
            name: '上陸両生草食種',
            color: '#d9c98e',
            biome: 'plains',
            reg: landReg,
            year,
            traits: { speed: 0.46, size: 0.46, coldTol: 0.46, heatTol: 0.50, nocturnal: 0.28, sociality: 0.50 },
          });

          // Move founding cohort onto vegetated shoreline!
          const count = Math.min(26, coastalFish.length);
          for (let k = 0; k < count; k++) {
            const item = coastalFish[k];
            const f = item.agent;
            f.speciesId = herbSp.id;
            f.guild = G.HERB;
            f.x = anchor.land.x + rng.range(-1.2, 1.2);
            f.y = ME.clamp(anchor.land.y + rng.range(-1.2, 1.2), 2, H - 3);
            const fi = Math.floor(f.y) * W + ME.wrapX(Math.floor(f.x));
            if (world.elev[fi] < seaLevel) {
              f.x = anchor.land.x + 0.5;
              f.y = anchor.land.y + 0.5;
            }
            f.originBaseRegion = landReg;
            f.energy = 74;
            f.maxAge = 14;
          }
          // Ensure viable founding colony on shore (~26 individuals)
          for (let k = count; k < 26; k++) {
            this.spawnAgent(herbSp.id, anchor.land.x + 0.5, anchor.land.y + 0.5, herbSp.baseTraits, rng, world, false);
          }

          this.milestones.landfall = {
            year,
            worldAge: Math.round(ME.worldAgeYears(year)),
            worldAgeLabel: ME.worldAgeLabel(year),
            location: locName,
            x: anchor.land.x,
            y: anchor.land.y,
            ancestorId: parentSp.id,
            ancestorName: parentSp.name,
            speciesId: herbSp.id,
            speciesName: herbSp.name,
          };
          this.triggerRadiationBoost(55);
          if (onEvent) onEvent('landfall', this.milestones.landfall);
        }
        return;
      }

      // 4. Terrestrial Carnivores emerge ONLY AFTER terrestrial herbivores reach >= 140!
      if (
        this.milestones.landfall !== null &&
        this.milestones.carnYear === null &&
        this._guildCounts[G.HERB] >= 140 &&
        this._guildCounts[G.CARN] === 0
      ) {
        const herbs = this.agents.filter((a) => a.alive && a.guild === G.HERB);
        const agile = herbs.filter((a) => a.traits.speed >= 0.46 || a.traits.size >= 0.48);
        if (agile.length >= 16) {
          const parentSp = this.speciesMap.get(agile[0].speciesId);
          const carnSp = this.registerNewSpecies({
            parent: parentSp,
            guild: G.CARN,
            diet: 'meat',
            name: '原始陸上捕食獣',
            color: '#c95c48',
            biome: 'plains',
            reg: parentSp.originBaseRegion,
            year,
            traits: { speed: 0.58, size: 0.54, coldTol: 0.46, heatTol: 0.50, nocturnal: 0.44, sociality: 0.42 },
          });
          const founders = agile.slice(0, Math.min(22, agile.length));
          let sx = 0, sy = 0;
          for (const f of founders) {
            f.speciesId = carnSp.id;
            f.guild = G.CARN;
            f.traits.speed = ME.clamp(f.traits.speed + 0.10, 0.52, 0.72);
            f.traits.size = ME.clamp(f.traits.size + 0.08, 0.48, 0.68);
            f.energy = 78;
            sx += f.x;
            sy += f.y;
          }
          const fx = Math.round(sx / founders.length);
          const fy = Math.round(sy / founders.length);
          this.milestones.carnYear = year;
          this.triggerRadiationBoost(45);
          if (onEvent) {
            onEvent('era_terrestrial', {
              year,
              ancestorName: parentSp.name,
              speciesName: carnSp.name,
              x: fx,
              y: fy,
              location: world.getLocationNameForGuild(fx, fy, false),
            });
          }
        }
      }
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
      if (world.islandMask[ci] > 0 && (world.regionSizes[world.regionId[ci]] || 999) <= 75) return 'island';
      if (t < 4.5 || world.snowCover[ci] > 0.4) return 'cold';
      if (alt > 0.28) return 'alpine';
      if (m < 0.30 && t > 16) return 'arid';
      if (world.vegStage[ci] >= 3) return 'forest';
      if (t > 22 && m >= 0.45) return 'tropical';
      return 'plains';
    }

    /**
     * Improvements 0, 1 + Major Expansions 2, 4, 5, 6:
     * Continuous speciation without 26-species hard cap, adaptive radiation, decaying isolation threshold,
     * diet splits, insular dwarfism, flying/small/scavenger/giant/intelligent role differentiation!
     */
    checkSpeciationAndRoles(world, climate, year, rng, onEvent) {
      const extantCount = this.species.filter((s) => s.count > 0).length;
      const W = world.W;
      const groups = new Map();
      const radMult = this.radiationBoostYears > 0 ? 1.75 : 1.0;

      // Climate suitability for giant evolution (Fix A): sample the global
      // mean temperature once per check (checks run every 8 tick years, so
      // the trail spans ~80 years). Warmth sets the ceiling, stability over
      // the trail scales it, and ice ages / impact winters shut it off.
      this._tempTrail.push(climate.meanTemp);
      if (this._tempTrail.length > 10) this._tempTrail.shift();
      let tMin = Infinity, tMax = -Infinity;
      for (const t of this._tempTrail) { if (t < tMin) tMin = t; if (t > tMax) tMax = t; }
      const tempSwing = this._tempTrail.length > 1 ? tMax - tMin : 0;
      const warmFactor = ME.clamp((climate.meanTemp - 10.0) / 6.0, 0, 1);
      const stabilityFactor = ME.clamp(1 - Math.max(0, tempSwing - 2.5) / 6.0, 0, 1);
      let giantClimateScore = warmFactor * (0.35 + 0.65 * stabilityFactor);
      if (climate.iceAgeActive || climate.iceAgeStrength >= 0.35) giantClimateScore = 0;
      else if (climate.aerosol >= 0.35) giantClimateScore *= 0.25;
      this._giantClimateScore = giantClimateScore;
      this._giantClimateInfo = {
        score: Math.round(giantClimateScore * 1000) / 1000,
        meanTemp: Math.round(climate.meanTemp * 100) / 100,
        tempSwing: Math.round(tempSwing * 100) / 100,
        iceAge: !!climate.iceAgeActive,
      };

      // Regional food-base caches for the giant pressure (Fix A): the
      // vegetation on the exact cells a herbivore group stands on is grazed
      // down BY the group itself, so food abundance is judged on the whole
      // region's vegetation, and carnivore food on regional prey numbers.
      const regionVegSum = new Map();
      const regionVegCnt = new Map();
      for (let ci = 0; ci < world.N; ci++) {
        const r = world.regionId[ci];
        if (r >= 0 && world.elev[ci] >= climate.seaLevel) {
          regionVegSum.set(r, (regionVegSum.get(r) || 0) + world.veg[ci]);
          regionVegCnt.set(r, (regionVegCnt.get(r) || 0) + 1);
        }
      }
      const regionVegMean = new Map();
      for (const [r, s] of regionVegSum.entries()) regionVegMean.set(r, s / Math.max(1, regionVegCnt.get(r)));
      this._regionVegMean = regionVegMean;

      // Count extant species per guild to prevent one guild from monopolizing all diversity slots
      const extantByGuild = {};
      for (const s of this.species) {
        if (s.count > 0) extantByGuild[s.guild] = (extantByGuild[s.guild] || 0) + 1;
      }

      // Partition agents by (speciesId, region/island, biome)
      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        if (!a.alive) continue;
        const sp = this.speciesMap.get(a.speciesId);
        if (!sp || sp.count < 24) continue;

        const isMarine = ME.isMarineGuild(sp.guild);
        const cx = ME.wrapX(Math.floor(a.x));
        const cy = ME.clampY(Math.floor(a.y));
        const ci = cy * W + cx;
        const reg = isMarine ? (cy < world.H * 0.5 ? 101 : 102) : world.regionId[ci];
        const regSz = !isMarine && reg >= 0 ? (world.regionSizes[reg] || 0) : 999;
        const islId = !isMarine ? world.islandMask[ci] : 0;
        const biome = this.classifyBiomeTag(world, climate, ci, isMarine);

        const key = `${sp.id}|${reg}|${biome}`;
        let grp = groups.get(key);
        if (!grp) {
          grp = {
            sp,
            reg,
            regSz,
            islId,
            biome,
            isMarine,
            members: [],
            sSpeed: 0,
            sSize: 0,
            sCold: 0,
            sHeat: 0,
            sNoc: 0,
            sSoc: 0,
            sTemp: 0,
            sVeg: 0,
            sCar: 0,
            sampleX: cx,
            sampleY: cy,
          };
          groups.set(key, grp);
        }
        grp.members.push(a);
        grp.sSpeed += a.traits.speed;
        grp.sSize += a.traits.size;
        grp.sCold += a.traits.coldTol;
        grp.sHeat += a.traits.heatTol;
        grp.sNoc += a.traits.nocturnal;
        grp.sSoc += a.traits.sociality;
        grp.sTemp += world.temp[ci];
        grp.sVeg += world.veg[ci];
        grp.sCar += world.carrion[ci];
      }

      // Regional prey abundance (for carnivore giant pressure, Fix A)
      const regionPrey = new Map();
      for (const g2 of groups.values()) {
        if (g2.isMarine) continue;
        if (g2.sp.guild === G.HERB || g2.sp.guild === G.SMALL || g2.sp.guild === G.GIANT) {
          regionPrey.set(g2.reg, (regionPrey.get(g2.reg) || 0) + g2.members.length);
        }
      }
      this._regionPrey = regionPrey;
      let speciatedThisCheck = 0;

      for (const [key, grp] of groups.entries()) {
        if (speciatedThisCheck >= 1) break;
        const n = grp.members.length;
        const sp = grp.sp;
        const isSmallIsland = !grp.isMarine && grp.regSz >= 4 && grp.regSz <= 75;
        const minGroupSize = isSmallIsland ? 6 : 16;
        if (n < minGroupSize || (!isSmallIsland && n > sp.count * 0.78)) {
          this.isolationScore[key] = Math.max(0, (this.isolationScore[key] || 0) - 0.35);
          continue;
        }

        const mt = {
          speed: grp.sSpeed / n,
          size: grp.sSize / n,
          coldTol: grp.sCold / n,
          heatTol: grp.sHeat / n,
          nocturnal: grp.sNoc / n,
          sociality: grp.sSoc / n,
        };
        const meanTemp = grp.sTemp / n;
        const meanVeg = grp.sVeg / n;
        const meanCar = grp.sCar / n;

        // Track Giant & Intelligent evolutionary pressure (ALWAYS runs even if extantCount is high!)
        if (!grp.isMarine && !isSmallIsland && (sp.guild === G.HERB || sp.guild === G.CARN)) {
          // --- Giant pressure (Fix A, climate-coupled redesign) -------------
          // The old rule required the *species mean* size >= 0.34, but in
          // this ecosystem successful herbivores evolve relentlessly SMALLER
          // (measured: the landfall herbivore collapses from 0.46 to ~0.08),
          // so no size threshold on the standing population is ever met.
          // Instead, pressure represents the sustained persistence of a
          // thriving regional subpopulation under giant-favourable
          // conditions: while the climate is warm AND stable AND the food
          // base is rich AND the lineage is thriving, pressure accrues —
          // faster when the subpopulation's large-bodied tail (top-quartile
          // size) is already big, i.e. large individuals literally add up.
          // Cooling, sharp climate swings, ice ages, impact winters and
          // food-base collapse stop the drift and drain the pressure, so
          // giants belong to long warm eras and vanish with them.
          const cs = this._giantClimateScore || 0;
          const regionVeg = grp.reg >= 0 ? (this._regionVegMean.get(grp.reg) || 0) : 0;
          const foodRich =
            sp.guild === G.HERB
              ? regionVeg >= 0.10
              : this._guildCounts[G.HERB] + this._guildCounts[G.GIANT] + this._guildCounts[G.SMALL] >= 100 ||
                (this._regionPrey.get(grp.reg) || 0) >= 40;
          let topQSize = 0;
          if (n >= 4) {
            const sizes = grp.members.map((m) => m.traits.size).sort((x, y) => y - x);
            const qn = Math.max(1, Math.floor(n / 4));
            let qSum = 0;
            for (let qi = 0; qi < qn; qi++) qSum += sizes[qi];
            topQSize = qSum / qn;
          }
          if (cs >= 0.45 && foodRich && n >= 10 && sp.count >= 50) {
            const gain = cs * (1.0 + Math.max(0, topQSize - 0.25) * 4.0);
            this.giantPressure[sp.id] = (this.giantPressure[sp.id] || 0) + gain;
          } else {
            // Gentle decay in merely mediocre times; fast drain when the
            // climate itself turns (low climate score / ice age / winter).
            const drain = 0.35 + Math.max(0, 0.45 - cs) * 2.2;
            this.giantPressure[sp.id] = Math.max(0, (this.giantPressure[sp.id] || 0) - drain);
          }

          if (meanTemp >= 7 && meanTemp <= 28 && !climate.iceAgeActive && mt.sociality >= 0.40) {
            this.intelligentPressure[sp.id] = (this.intelligentPressure[sp.id] || 0) + 0.75 + Math.max(0, mt.sociality - 0.40) * 3.8;
          }
        }

        // 1. Check Giant Species emergence (Major Expansion 5 - warm, lush continents, never islands/cold!)
        // Fix A + Fix C: emergence additionally requires the geological
        // giant band (world age >= 4.0 billion years, clearly before the
        // intelligence gate at 4.4 billion) and a currently suitable
        // climate, so giants are creatures of long warm eras only.
        if (
          !grp.isMarine &&
          !isSmallIsland &&
          (sp.guild === G.HERB || sp.guild === G.CARN) &&
          (extantByGuild[G.GIANT] || 0) < 3 &&
          this._guildCounts[G.GIANT] < 70 &&
          (this.giantPressure[sp.id] || 0) >= 8.0 &&
          ME.worldAgeYears(year) >= ME.WORLD_AGE_GIANT_GATE &&
          (this._giantClimateScore || 0) >= 0.5 &&
          meanTemp >= 11.5 &&
          (sp.guild === G.HERB ? (grp.reg >= 0 ? (this._regionVegMean.get(grp.reg) || 0) : 0) >= 0.10 : this._guildCounts[G.GIANT] >= 6 || this._guildCounts[G.HERB] >= 90)
        ) {
          this.giantPressure[sp.id] = 0;
          const isGiantCarn = sp.guild === G.CARN;
          const giantTraits = Object.assign({}, mt, {
            size: isGiantCarn ? 1.18 : 1.24,
            speed: ME.clamp(mt.speed * 0.85, 0.30, 0.58),
            coldTol: ME.clamp(mt.coldTol * 0.72, 0.16, 0.44),
          });
          const gName = isGiantCarn
            ? `巨体捕食竜（${grp.biome === 'forest' ? '密林' : '大陸'}）`
            : `巨体草食竜（${grp.biome === 'forest' ? '高木' : '草原'}）`;
          const newSp = this.registerNewSpecies({
            parent: sp,
            guild: G.GIANT,
            diet: isGiantCarn ? 'giant_carn' : 'giant_herb',
            name: gName,
            biome: grp.biome,
            reg: grp.reg,
            year,
            traits: giantTraits,
          });
          // Founders are the largest-bodied members of the subpopulation:
          // the giant lineage literally grows out of its large morph.
          const founders = grp.members
            .slice()
            .sort((x, y) => y.traits.size - x.traits.size)
            .slice(0, Math.min(22, n));
          for (const m of founders) {
            m.speciesId = newSp.id;
            m.guild = G.GIANT;
            m.traits.size = giantTraits.size;
            m.maxAge = 36;
            m.energy = 180;
          }
          const loc = world.getLocationNameForGuild(grp.sampleX, grp.sampleY, false);
          if (!this.milestones.giantFirst) {
            this.milestones.giantFirst = {
              year,
              worldAge: Math.round(ME.worldAgeYears(year)),
              worldAgeLabel: ME.worldAgeLabel(year),
              location: loc,
              name: newSp.name,
              temp: Math.round(meanTemp * 10) / 10,
              veg: Math.round(meanVeg * 100) / 100,
              x: grp.sampleX,
              y: grp.sampleY,
            };
          }
          if (onEvent) {
            onEvent('giant_emerged', {
              year,
              parentName: sp.name,
              speciesName: newSp.name,
              location: loc,
              temp: meanTemp,
              x: grp.sampleX,
              y: grp.sampleY,
            });
          }
          speciatedThisCheck++;
          continue;
        }

        // 2. Check Intelligent Species emergence (Major Expansion 6 - social terrestrial lineages after terrestrial/giant maturity!)
        // Fix C: intelligence is additionally gated on the geological clock —
        // it cannot emerge before the world is ~4.4 billion years old
        // (~96% of Earth history), no matter how favourable conditions are.
        if (
          !grp.isMarine &&
          !isSmallIsland &&
          sp.guild !== G.FLYING &&
          sp.guild !== G.GIANT &&
          sp.guild !== G.INTELLIGENT &&
          this.milestones.landfall !== null &&
          year - this.milestones.landfall.year >= 650 &&
          ME.worldAgeYears(year) >= ME.WORLD_AGE_INTELLIGENCE_GATE &&
          this._guildCounts[G.INTELLIGENT] === 0 &&
          (this.intelligentPressure[sp.id] || 0) >= 22 &&
          // Fix C/F reliability: the bare 0.28 roll left emergence to luck —
          // candidate lineages typically go extinct or lose group eligibility
          // within a few checks, so whole runs could pass 3,000 years with
          // pressure far above threshold and no emergence (measured: top
          // pressure 125.7, zero emergence). A lineage whose pressure reaches
          // twice the threshold is "ripe" and emerges deterministically;
          // marginal candidates keep the original stochastic roll.
          (rng.next() < 0.28 || (this.intelligentPressure[sp.id] || 0) >= 44)
        ) {
          this.intelligentPressure[sp.id] = 0;
          const intelTraits = Object.assign({}, mt, {
            sociality: 0.78,
            speed: ME.clamp(mt.speed, 0.45, 0.65),
            size: ME.clamp(mt.size, 0.45, 0.65),
          });
          const loc = world.getLocationNameForGuild(grp.sampleX, grp.sampleY, false);
          const newSp = this.registerNewSpecies({
            parent: sp,
            guild: G.INTELLIGENT,
            diet: 'omnivore',
            name: '原始知性種（群猟系）',
            color: '#e6c88a',
            biome: grp.biome,
            reg: grp.reg,
            year,
            traits: intelTraits,
          });
          const founders = grp.members.slice(0, Math.min(22, n));
          for (const m of founders) {
            m.speciesId = newSp.id;
            m.guild = G.INTELLIGENT;
            m.traits.sociality = 0.78;
            m.maxAge = 26;
            m.energy = 88;
          }
          if (!this.milestones.intelligentFirst) {
            this.milestones.intelligentFirst = {
              year,
              worldAge: Math.round(ME.worldAgeYears(year)),
              worldAgeLabel: ME.worldAgeLabel(year),
              ancestorId: sp.id,
              ancestorName: sp.name,
              speciesId: newSp.id,
              speciesName: newSp.name,
              location: loc,
              maxStage: 1,
              x: grp.sampleX,
              y: grp.sampleY,
            };
          }
          this.triggerRadiationBoost(40);
          if (onEvent) {
            onEvent('intelligent_emerged', {
              year,
              ancestorName: sp.name,
              speciesName: newSp.name,
              location: loc,
              x: grp.sampleX,
              y: grp.sampleY,
            });
          }
          speciatedThisCheck++;
          continue;
        }

        // Standard & Role Speciation (soft cap ONLY on concurrent extant species; balanced per guild!)
        if (extantCount >= 26) continue;
        const maxPerGuildExtant =
          sp.guild === G.INTELLIGENT ? 2 :
          sp.guild === G.FLYING ? 4 :
          sp.guild === G.FISH ? 6 :
          sp.guild === G.HERB ? 6 : 4;
        if ((extantByGuild[sp.guild] || 0) >= maxPerGuildExtant && !isSmallIsland) {
          // Still allow cross-guild role differentiation (e.g. herb -> scavenger/flying/small)!
          if (sp.guild !== G.HERB && sp.guild !== G.CARN) continue;
        }

        const isIsolatedRegion = !grp.isMarine && grp.reg >= 0 && sp.originBaseRegion >= 0 && grp.reg !== sp.originBaseRegion;
        const isNovelBiome = grp.biome !== sp.originBiome;
        const b = sp.baseTraits;
        const traitDist = Math.hypot(
          (mt.coldTol - b.coldTol) * 1.2,
          (mt.heatTol - b.heatTol) * 1.2,
          (mt.size - b.size) * 1.0,
          (mt.speed - b.speed) * 1.0,
          (mt.nocturnal - b.nocturnal) * 0.9,
          (mt.sociality - (b.sociality || 0.45)) * 0.8
        );

        // Improvement 1: Long-isolated subpopulations gradually lower required trait divergence threshold!
        this.isolationDuration[key] = (this.isolationDuration[key] || 0) + 1;
        const dur = this.isolationDuration[key];
        const effTraitThresh = Math.max(0.032, 0.082 - Math.min(0.050, dur * 0.0045));

        const baseInc =
          (isSmallIsland ? 2.5 : isIsolatedRegion ? 1.35 : isNovelBiome ? 0.90 : 0.45) * radMult +
          traitDist * 6.0;
        this.isolationScore[key] = (this.isolationScore[key] || 0) + baseInc;

        const scoreThresh = isSmallIsland ? 11.0 : 21.0;
        if (this.isolationScore[key] >= scoreThresh && traitDist >= effTraitThresh) {
          let targetGuild = sp.guild;
          let targetDiet = sp.diet;
          let roleReason = '気候・地理隔離';

          if (isSmallIsland && (sp.guild === G.HERB || sp.guild === G.CARN || sp.guild === G.SMALL)) {
            targetGuild = G.SMALL;
            targetDiet = 'grazer';
            mt.size = Math.min(mt.size, 0.28);
            roleReason = '島嶼化（小型固有進化）';
          } else if (!grp.isMarine && (sp.guild === G.CARN || sp.guild === G.HERB) && (extantByGuild[G.SCAVENGER] || 0) < 3 && (meanCar >= 0.02 || this._guildCounts[G.CARN] >= 15 || this._guildCounts[G.HERB] >= 120) && rng.next() < 0.28) {
            targetGuild = G.SCAVENGER;
            targetDiet = 'carrion';
            roleReason = '腐肉食ニッチへの特化';
          } else if (!grp.isMarine && sp.guild === G.HERB && (extantByGuild[G.FLYING] || 0) < 4 && mt.speed >= 0.44 && mt.size <= 0.56 && rng.next() < 0.24) {
            targetGuild = G.FLYING;
            targetDiet = 'omnivore';
            mt.speed = Math.max(mt.speed, 0.62);
            mt.size = Math.min(mt.size, 0.36);
            roleReason = '飛行能力の獲得';
          } else if (!grp.isMarine && sp.guild === G.HERB && (extantByGuild[G.SMALL] || 0) < 4 && this._guildCounts[G.CARN] >= 15 && mt.size <= 0.50 && rng.next() < 0.24) {
            targetGuild = G.SMALL;
            targetDiet = 'grazer';
            mt.size = Math.min(mt.size, 0.29);
            roleReason = '捕食圧による小型防御特化';
          } else if ((extantByGuild[sp.guild] || 0) >= maxPerGuildExtant && !isSmallIsland) {
            continue;
          } else if (sp.guild === G.HERB && grp.biome === 'forest' && sp.diet !== 'browser') {
            targetDiet = 'browser';
            roleReason = '高木食（森林）への食性分化';
          } else if (sp.guild === G.HERB && grp.biome === 'plains' && sp.diet !== 'grazer') {
            targetDiet = 'grazer';
            roleReason = '草原食への食性分化';
          } else if (mt.nocturnal >= 0.58 && (sp.baseTraits.nocturnal || 0.3) < 0.52) {
            roleReason = '夜行性への特化';
          }

          const newSp = this.registerNewSpecies({
            parent: sp,
            guild: targetGuild,
            diet: targetDiet,
            biome: grp.biome,
            reg: grp.reg,
            islandId: grp.islId,
            year,
            traits: mt,
            roleReason,
          });

          for (let k = 0; k < grp.members.length; k++) {
            const m = grp.members[k];
            m.speciesId = newSp.id;
            m.guild = targetGuild;
            if (targetGuild === G.SMALL) m.traits.size = Math.min(m.traits.size, 0.30);
            if (targetGuild === G.FLYING) m.traits.speed = Math.max(m.traits.speed, 0.62);
          }

          delete this.isolationScore[key];
          delete this.isolationDuration[key];

          const loc = world.getLocationNameForGuild(grp.sampleX, grp.sampleY, ME.isMarineGuild(targetGuild));
          if (isSmallIsland || grp.islId > 0) {
            this.milestones.islandSpeciations.push({
              year,
              islandId: grp.islId,
              location: loc,
              parentName: sp.name,
              speciesName: newSp.name,
              guild: targetGuild,
            });
          }

          if (onEvent) {
            onEvent('speciation', {
              year,
              parentId: sp.id,
              parentName: sp.name,
              speciesId: newSp.id,
              speciesName: newSp.name,
              guild: targetGuild,
              biome: grp.biome,
              reason: roleReason,
              location: loc,
              count: n,
              x: grp.sampleX,
              y: grp.sampleY,
            });
          }
          speciatedThisCheck++;
        }
      }

    }

    /**
     * Advance Intelligent Species cultural/ecological stages (1 -> 2 Tools -> 3 Fire)
     */
    stepIntelligentStages(year, onEvent) {
      for (const sp of this.species) {
        if (sp.guild !== G.INTELLIGENT || sp.extinctYear !== null || sp.count < 28) continue;
        if (sp.techStage === 1 && year - sp.stageYear >= 90 && sp.count >= 34) {
          sp.techStage = 2;
          sp.stageYear = year;
          sp.name = sp.name.replace(/（.*）/, '') + '（道具使用期）';
          if (this.milestones.intelligentFirst) {
            this.milestones.intelligentFirst.maxStage = Math.max(this.milestones.intelligentFirst.maxStage, 2);
          }
          if (onEvent) onEvent('intelligent_stage', { year, speciesName: sp.name, stage: 2, desc: '道具の使用（硬殻・地中資源の利用開放）' });
        } else if (sp.techStage === 2 && year - sp.stageYear >= 130 && sp.count >= 42) {
          sp.techStage = 3;
          sp.stageYear = year;
          sp.name = sp.name.replace(/（.*）/, '') + '（火使用期）';
          if (this.milestones.intelligentFirst) {
            this.milestones.intelligentFirst.maxStage = Math.max(this.milestones.intelligentFirst.maxStage, 3);
          }
          if (onEvent) onEvent('intelligent_stage', { year, speciesName: sp.name, stage: 3, desc: '火の使用（寒冷地進出・環境改変能力）' });
        }
      }
    }

    /**
     * Rare oceanic rafting dispersal to newly formed volcanic islands (Major Expansion 4)
     */
    attemptIslandRafting(world, climate, tectonics, year, rng, onEvent) {
      if (!tectonics || this.milestones.landfall === null) return;
      const W = ME.GRID_W;
      const H = ME.GRID_H;

      for (const isl of tectonics.islands) {
        if (isl.dead || isl.colonized || isl.age < 35) continue;
        // Island needs some vegetation before herbivores can survive on it
        const icx = ME.wrapX(Math.round(isl.x));
        const icy = ME.clampY(Math.round(isl.y));
        let landTarget = null;
        for (let dy = -2; dy <= 2 && !landTarget; dy++) {
          const ty = ME.clampY(icy + dy);
          for (let dx = -2; dx <= 2; dx++) {
            const tx = ME.wrapX(icx + dx);
            const ti = ty * W + tx;
            if (world.elev[ti] >= climate.seaLevel && world.burnTimer[ti] === 0) {
              // Ensure pioneer vegetation reaches island via ocean-drifted seeds
              if (climate.landPlantStage >= 1 && world.veg[ti] < 0.20) {
                world.veg[ti] = 0.24;
                world.vegStage[ti] = 1;
              }
              if (world.veg[ti] >= 0.16) {
                landTarget = { x: tx, y: ty, i: ti };
                break;
              }
            }
          }
        }
        if (!landTarget) continue;

        // Low probability rafting from nearest continental herbivore/small species within 28 cells
        if (rng.next() > 0.22) continue;
        let bestAgent = null;
        let bestD = 28 * 28;
        for (let i = 0; i < this.agents.length; i += 2) {
          const a = this.agents[i];
          if (!a.alive || (a.guild !== G.HERB && a.guild !== G.SMALL)) continue;
          let dx = a.x - isl.x;
          if (dx > W * 0.5) dx -= W;
          if (dx < -W * 0.5) dx += W;
          const dy = a.y - isl.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > 16 && d2 < bestD) {
            bestD = d2;
            bestAgent = a;
          }
        }
        if (!bestAgent) continue;

        const sp = this.speciesMap.get(bestAgent.speciesId);
        if (!sp) continue;
        // Raft 7 founding individuals onto the island!
        for (let k = 0; k < 7; k++) {
          const ag = this.spawnAgent(sp.id, landTarget.x + rng.range(-0.6, 0.6), landTarget.y + rng.range(-0.6, 0.6), bestAgent.traits, rng, world, false);
          if (ag) {
            ag.age = 1.3;
            ag.energy = 72;
          }
        }
        isl.colonized = true;
        isl.colonizedYear = year;
        isl.firstColonizer = sp.name;
        if (onEvent) {
          onEvent('island_rafting', {
            year,
            islandName: isl.name,
            speciesName: sp.name,
            x: landTarget.x,
            y: landTarget.y,
          });
        }
      }
    }

    registerNewSpecies(cfg) {
      const guild = cfg.guild;
      const isMarine = ME.isMarineGuild(guild);
      const seq = ++this.speciesSeq[guild];
      const prefix = ME.GUILD_PREFIX[guild] || 'X';
      const id = `${prefix}${seq}`;
      const code = `${prefix}-${String(seq).padStart(2, '0')}`;

      let name = cfg.name;
      if (!name) {
        const biomePrefix = {
          cold: '雪原',
          alpine: '高山',
          arid: '砂漠',
          forest: '森林',
          tropical: '熱帯',
          island: '島嶼',
          plains: '草原',
          polar_sea: '極海',
          deep_sea: '深海',
          warm_sea: '暖海',
          ocean: '外洋',
        }[cfg.biome] || '固有';

        const parentBase = cfg.parent ? cfg.parent.baseTraits : cfg.traits;
        let morphAdj = '';
        if (cfg.traits.nocturnal >= 0.58 && (parentBase.nocturnal || 0.3) < 0.52) morphAdj = '夜行';
        else if (cfg.diet === 'browser' && guild === G.HERB) morphAdj = '高木食';
        else if (cfg.traits.coldTol - parentBase.coldTol > 0.05) {
          morphAdj = isMarine ? '耐寒' : (cfg.biome === 'cold' || cfg.biome === 'alpine' ? '白毛' : '厚毛');
        } else if (guild !== G.SMALL && cfg.traits.size - parentBase.size > 0.04) morphAdj = '大型';
        else if (cfg.traits.speed - parentBase.speed > 0.04) morphAdj = '俊足';
        else if (cfg.traits.heatTol - parentBase.heatTol > 0.05) morphAdj = '耐熱';
        else if (guild !== G.SMALL && cfg.traits.size - parentBase.size < -0.04) morphAdj = '小型';

        const guildNoun = {
          zooplankton: 'プランクトン',
          fish: '魚群',
          mpred: '捕食魚',
          herb: '草食獣',
          carn: '肉食獣',
          flying: '翼鳥種',
          small: '小型獣',
          scavenger: '腐肉食獣',
          giant: '巨体竜',
          intelligent: '知性種',
        }[guild] || '生物種';

        name = `${biomePrefix}${morphAdj}${guildNoun}`;
      }

      const existingNames = new Set(this.species.map((s) => s.name));
      if (existingNames.has(name)) {
        name = `${name}（${code}）`;
      }

      let color = cfg.color;
      if (!color) {
        if (cfg.biome === 'cold' && !isMarine) color = guild === G.HERB || guild === G.SMALL ? '#e4ecea' : '#c6b4ae';
        else if (cfg.biome === 'arid' && !isMarine) color = guild === G.HERB ? '#d6a868' : '#b86c3c';
        else {
          const pal = ME.SPECIES_PALETTES[guild] || ME.SPECIES_PALETTES.herb;
          color = pal[(seq - 1) % pal.length];
        }
      }

      const sp = this.makeSpeciesObject({
        id,
        code,
        name,
        guild,
        diet: cfg.diet || (cfg.parent ? cfg.parent.diet : 'general'),
        parentId: cfg.parent ? cfg.parent.id : null,
        originYear: cfg.year,
        color,
        baseTraits: cfg.traits,
        originBiome: cfg.biome,
        originBaseRegion: cfg.reg,
        originIslandId: cfg.islandId || 0,
      });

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
        (isWater ? (rng.next() < 0.72 ? 'marine' : 'flying') : rng.next() < 0.65 ? 'terrestrial' : 'flying');
      const behavior = forcedVariant?.behavior || (rng.next() < 0.5 ? 'predator' : 'destroyer');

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
        morph,
        behavior,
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

        const coldDrain = world.temp[ci] < -5 ? 1.4 : 0;
        k.hp -= 1.0 + coldDrain;

        let targetDx = k.vx;
        let targetDy = k.vy;

        if (k.behavior === 'predator') {
          let bestDist = 9999, bx = 0, by = 0;
          for (let i = 0; i < this.agents.length; i += 3) {
            const a = this.agents[i];
            if (!a.alive) continue;
            if (k.morph === 'marine' && !ME.isMarineGuild(a.guild)) continue;
            if (k.morph === 'terrestrial' && ME.isMarineGuild(a.guild)) continue;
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
          let bestVeg = -1, bx = 0, by = 0;
          for (let s = 0; s < 8; s++) {
            const ang = (s / 8) * Math.PI * 2;
            const sx = ME.wrapX(Math.floor(k.x + Math.cos(ang) * 4));
            const sy = ME.clampY(Math.floor(k.y + Math.sin(ang) * 4));
            const si = sy * W + sx;
            const ok = k.morph === 'flying' || (k.morph === 'marine' ? world.elev[si] < seaLevel : world.elev[si] >= seaLevel);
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
        const canStep = k.morph === 'flying' || (k.morph === 'marine' ? world.elev[nci] < seaLevel : world.elev[nci] >= seaLevel);

        if (canStep) {
          k.x = nx;
          k.y = ny;
          k.vx = (targetDx / len) * speed;
          k.vy = (targetDy / len) * speed;
        } else {
          k.vx = -targetDx * 0.8 + rng.range(-0.5, 0.5);
          k.vy = -targetDy * 0.8 + rng.range(-0.5, 0.5);
        }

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
            this.recordDeath(a.speciesId, 'disaster', a);
            k.kills++;
            if (k.behavior === 'predator') k.hp = Math.min(k.maxHp, k.hp + 0.35);
          }
        }

        if (k.roarCooldown <= 0) {
          k.roarCooldown = rng.int(10, 18);
          if (onEvent) onEvent('kaiju_roar', { x: k.x, y: k.y, morph: k.morph });
        }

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
      const gc = this._guildCounts;
      const herb = (gc[G.HERB] || 0) + (gc[G.SMALL] || 0);
      const carn = (gc[G.CARN] || 0) + (gc[G.SCAVENGER] || 0);
      const fish = (gc[G.FISH] || 0) + (gc[G.ZOOPLANKTON] || 0);
      const mpred = gc[G.MPRED] || 0;
      const total = Object.values(gc).reduce((s, v) => s + v, 0);
      return {
        herbivore: herb,
        carnivore: carn,
        fish,
        marinePredator: mpred,
        zooplankton: gc[G.ZOOPLANKTON] || 0,
        fishOnly: gc[G.FISH] || 0,
        herbOnly: gc[G.HERB] || 0,
        carnOnly: gc[G.CARN] || 0,
        flying: gc[G.FLYING] || 0,
        small: gc[G.SMALL] || 0,
        scavenger: gc[G.SCAVENGER] || 0,
        giant: gc[G.GIANT] || 0,
        intelligent: gc[G.INTELLIGENT] || 0,
        byGuild: Object.assign({}, gc),
        totalAgents: total,
        kaiju: this.kaiju.length,
      };
    }

    computeBiodiversityIndex() {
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
        species: this.species.map((s) =>
          Object.assign({}, s, {
            baseTraits: Object.assign({}, s.baseTraits),
            meanTraits: Object.assign({}, s.meanTraits),
            deathCauses: Object.assign({}, s.deathCauses),
            visitedBaseRegions: (s.visitedBaseRegions || []).slice(),
          })
        ),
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
          Math.round((a.traits.sociality || 0.45) * 1000) / 1000,
        ]),
        kaiju: this.kaiju.map((k) => Object.assign({}, k)),
        isolationScore: Object.assign({}, this.isolationScore),
        isolationDuration: Object.assign({}, this.isolationDuration),
        radiationBoostYears: this.radiationBoostYears,
        giantPressure: Object.assign({}, this.giantPressure),
        intelligentPressure: Object.assign({}, this.intelligentPressure),
        tempTrail: this._tempTrail.slice(),
        milestones: JSON.parse(JSON.stringify(this.milestones)),
        totalEpidemics: this.totalEpidemics,
        landBridgeMigrations: this.landBridgeMigrations.slice(-60),
        migrationRecorded: Array.from(this.migrationRecorded),
      };
    }

    deserialize(data) {
      if (!data) return;
      this.nextAgentId = data.nextAgentId || 1;
      this.speciesSeq = Object.assign({}, this.speciesSeq, data.speciesSeq);
      this.nextKaijuId = data.nextKaijuId || 1;
      this.species = (data.species || []).map((s) => this.makeSpeciesObject(s));
      // Restore non-default fields
      for (let i = 0; i < this.species.length; i++) {
        const src = data.species[i];
        Object.assign(this.species[i], src);
      }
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
            sociality: row[16] !== undefined ? row[16] : 0.45,
          },
          alive: true,
        };
      });

      this.kaiju = (data.kaiju || []).map((k) => Object.assign({}, k));
      this.isolationScore = Object.assign({}, data.isolationScore || {});
      this.isolationDuration = Object.assign({}, data.isolationDuration || {});
      this.radiationBoostYears = data.radiationBoostYears || 0;
      this.giantPressure = Object.assign({}, data.giantPressure || {});
      this.intelligentPressure = Object.assign({}, data.intelligentPressure || {});
      this._tempTrail = (data.tempTrail || []).slice(-10);
      if (data.milestones) this.milestones = JSON.parse(JSON.stringify(data.milestones));
      this.totalEpidemics = data.totalEpidemics || 0;
      this.landBridgeMigrations = (data.landBridgeMigrations || []).slice();
      this.migrationRecorded = new Set(data.migrationRecorded || []);
      this.epidemicTrack = {};
      this.recomputeSpeciesStats(0, null, null, true);
    }
  }

  ME.Ecosystem = Ecosystem;
})(window);
