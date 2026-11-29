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
      this.usedSpeciesNames = new Set();

      this.kaiju = [];
      this.nextKaijuId = 1;

      this.cellHead = new Int32Array(ME.CELL_COUNT);
      this.maxAgents = ME.CELL_COUNT > 6144 ? Math.round(ME.MAX_AGENTS * Math.pow(ME.CELL_COUNT / 6144, 0.35)) : ME.MAX_AGENTS;
      this.agentNext = new Int32Array(this.maxAgents + 512);

      // Evolution, adaptive radiation, epidemic, migration, & milestone tracking
      this.isolationScore = {};
      this.isolationDuration = {}; // how many checks a subpopulation has persisted -> decays threshold!
      this.radiationBoostYears = 0;
      this.epidemicTrack = {};
      this.totalEpidemics = 0;
      this.landBridgeMigrations = [];
      this.migrationRecorded = new Set();
      this.recentDisasterCause = { cause: '天変地異', year: -100 };

      // v3 tracking: guild gaps, conflicts, interchange, siege, symbiosis, food chain
      this.guildGaps = {};
      this._guildGapOpen = {};
      this._guildUnlocked = {};
      for (const g of ME.GUILD_ORDER) {
        this.guildGaps[g] = [];
        this._guildGapOpen[g] = null;
        this._guildUnlocked[g] = false;
      }
      this.conflictStats = { events: 0, deaths: 0 };
      this._conflictLogCooldown = {};
      this._conflictAnnualLoss = {};
      this.interchangeEvents = [];
      this.interchangeTimer = 0;
      this.invasiveSpeciesIds = new Set();
      this.siegeStats = { wins: 0, counterKills: 0 };
      this._siegeWinLogCooldown = 0;
      this._siegeCounterLogCooldown = 0;
      this.mutualismPairs = [];
      this.domesticationPairs = [];
      this.foodChainLowYears = { zooplankton: 0, fish: 0 };
      this._totalTicks = 0;
      this._nicheUpdatedYear = -999;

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
      this.intelligentPressure = {}; // speciesId -> legacy compatibility field
      this._statTick = 0;
      this._curYear = 0;              // current tick year (for death records)
      this._tempTrail = [];          // recent global meanTemp samples (climate stability for giant pressure)
      this.recentDeaths = [];        // last <=128 individual deaths { id, speciesId, cause, year } (Fix D)
      this.watchedAgentId = null;    // agent id the inspector is showing (Fix D)
      this.watchedDeath = null;      // exact fate of the watched agent, single slot (Fix D)
    }

    init(world, climate, rng) {
      if (world && this.cellHead.length !== world.N) {
        this.cellHead = new Int32Array(world.N);
      }
      this.agents = [];
      this.nextAgentId = 1;
      this.species = [];
      this.speciesMap.clear();
      this.usedSpeciesNames.clear();
      for (const g of ME.GUILD_ORDER) {
        this.speciesSeq[g] = 0;
        this._guildCounts[g] = 0;
        this.guildGaps[g] = [];
        this._guildGapOpen[g] = null;
        this._guildUnlocked[g] = false;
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
      this.conflictStats = { events: 0, deaths: 0 };
      this._conflictLogCooldown = {};
      this._conflictAnnualLoss = {};
      this.interchangeEvents = [];
      this.interchangeTimer = 0;
      this.invasiveSpeciesIds.clear();
      this.siegeStats = { wins: 0, counterKills: 0 };
      this._siegeWinLogCooldown = 0;
      this._siegeCounterLogCooldown = 0;
      this.mutualismPairs = [];
      this.domesticationPairs = [];
      this.foodChainLowYears = { zooplankton: 0, fish: 0 };
      this._totalTicks = 0;
      this._nicheUpdatedYear = -999;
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
          generation: def.generation || 0,
          color: def.color,
          baseTraits: def.baseTraits,
          originBiome: def.originBiome,
          originBaseRegion: -1,
          originLocationName: def.originLocationName || '原始海洋',
        });
        this.species.push(sp);
        this.speciesMap.set(sp.id, sp);
        this.usedSpeciesNames.add(sp.name);
        this._guildUnlocked[sp.guild] = true;
      }

      // Seed Z0 across productive ocean cells with thermal suitability check
      const oceanCells = [];
      const W = world.W;
      const H = world.H;
      const z0 = this.speciesMap.get('Z0');
      for (let y = 3; y < H - 3; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (world.elev[i] < climate.seaLevel && world.plankton[i] > 0.25 && world.temp[i] > 2) {
            if (!z0 || this.getThermalStress(z0.baseTraits, world.temp[i], z0) < 0.55) {
              oceanCells.push({ x, y, i });
            }
          }
        }
      }

      for (let k = 0; k < 280 && oceanCells.length > 0; k++) {
        const c = rng.pick(oceanCells);
        this.spawnAgent('Z0', c.x + rng.next(), c.y + rng.next(), null, rng, world, true, climate);
      }

      this.recomputeSpeciesStats(0, climate, null, true, world);
    }

    makeDefaultDeathCauses() {
      return {
        thermal: 0,
        starvation: 0,
        predation: 0,
        epidemic: 0,
        disaster: 0,
        competition: 0,
        parent_comp: 0,
        invasive: 0,
        overhunting: 0,
        island_cap: 0,
        conflict: 0,
        age: 0,
      };
    }

    makeSpeciesObject(cfg) {
      const defaultTraits = {
        speed: 0.5,
        size: 0.5,
        coldTol: 0.5,
        heatTol: 0.5,
        nocturnal: 0.3,
        sociality: 0.45,
        defense: 0.32,
        encephalization: 0.16,
        dexterity: 0.16,
      };
      const bt = Object.assign({}, defaultTraits, cfg.baseTraits);
      const mt = Object.assign({}, defaultTraits, cfg.meanTraits || cfg.baseTraits);
      return {
        id: cfg.id,
        code: cfg.code,
        name: cfg.name,
        guild: cfg.guild,
        diet: cfg.diet || 'general', // plankton | grazer | browser | meat | omnivore | carrion | giant_herb | giant_carn
        parentId: cfg.parentId || null,
        originYear: cfg.originYear || 0,
        generation: cfg.generation !== undefined ? cfg.generation : 0,
        extinctYear: null,
        extinctCause: null,
        color: cfg.color || '#c8c4b0',
        baseTraits: bt,
        meanTraits: mt,
        count: 0,
        peakCount: 0,
        originBiome: cfg.originBiome || 'plains',
        originLocationName: cfg.originLocationName || '原始海洋',
        originBaseRegion: cfg.originBaseRegion !== undefined ? cfg.originBaseRegion : -1,
        originIslandId: cfg.originIslandId || 0,
        visitedBaseRegions: cfg.originBaseRegion >= 0 ? [cfg.originBaseRegion] : [],
        techStage: cfg.guild === G.INTELLIGENT ? (cfg.techStage || 1) : 0, // 1=coop hunting, 2=tools, 3=fire
        stageYear: cfg.stageYear !== undefined ? cfg.stageYear : (cfg.originYear || 0),
        isRelic: !!cfg.isRelic,
        nicheCompPressure: 0,
        competitorCentroid: null,
        rarityBonus: 1.0,
        meanHabitatTemp: 15.0,
        mutualismWith: cfg.mutualismWith || null,
        domesticatedBy: cfg.domesticatedBy || null,
        domesticatedSpecies: cfg.domesticatedSpecies || null,
        birthIntervalSum: cfg.birthIntervalSum || 0,
        birthIntervalCount: cfg.birthIntervalCount || 0,
        deathCauses: Object.assign(this.makeDefaultDeathCauses(), cfg.deathCauses || {}),
        wasAlive: true,
      };
    }

    triggerRadiationBoost(years = 45) {
      this.radiationBoostYears = Math.max(this.radiationBoostYears, years);
    }

    recordDeath(speciesId, cause, agent) {
      const sp = this.speciesMap.get(speciesId);
      if (sp && sp.deathCauses) {
        if (sp.deathCauses[cause] === undefined) sp.deathCauses[cause] = 0;
        sp.deathCauses[cause] += 1;
      }
      // Stamp the individual agent so the inspector can keep showing its
      // record (incl. death year & cause) after death (Fix D).
      if (agent) {
        agent.deathCause = cause;
        agent.deathYear = this._curYear;
        this.recentDeaths.push({ id: agent.id, speciesId, cause, year: this._curYear });
        if (this.recentDeaths.length > 128) this.recentDeaths.shift();
        if (agent.id === this.watchedAgentId) {
          this.watchedDeath = { id: agent.id, speciesId, cause, year: this._curYear };
        }
      }
    }

    mutateTraits(base, sp, rng, extraShift = null) {
      const isGiant = sp.guild === G.GIANT;
      const isSmall = sp.guild === G.SMALL;
      const maxSizeCap = isGiant ? 1.45 : isSmall ? 0.34 : 0.96;
      const minSizeCap = isGiant ? 1.02 : 0.06;
      const mutate = (val, sd, lo = 0.05, hi = 0.95, bias = 0) =>
        ME.clamp(val + bias + rng.gaussian(0, sd), lo, hi);
      const sd = 0.046;
      const sh = extraShift || {};

      return {
        speed: mutate(base.speed, sd, 0.08, sp.guild === G.FLYING ? 0.98 : 0.95, sh.speed || 0),
        size: mutate(base.size, sd, minSizeCap, maxSizeCap, sh.size || 0),
        coldTol: mutate(base.coldTol, sd, 0.05, 0.95, sh.coldTol || 0),
        heatTol: mutate(base.heatTol, sd, 0.05, 0.95, sh.heatTol || 0),
        nocturnal: mutate(base.nocturnal, sd * 0.78, 0.05, 0.95, sh.nocturnal || 0),
        sociality: mutate(base.sociality !== undefined ? base.sociality : 0.45, sd * 0.82, 0.05, 0.95, sh.sociality || 0),
        defense: mutate(base.defense !== undefined ? base.defense : 0.32, sd * 0.95, 0.05, 0.95, sh.defense || 0),
        encephalization: mutate(base.encephalization !== undefined ? base.encephalization : 0.16, sd * 0.75, 0.05, 0.95, sh.encephalization || 0),
        dexterity: mutate(base.dexterity !== undefined ? base.dexterity : 0.16, sd * 0.75, 0.05, 0.95, sh.dexterity || 0),
      };
    }

    /**
     * Improvement 1: Strict birth & placement suitability check.
     * - Rejects cells where child thermalStress >= 0.6.
     * - For terrestrial primary consumers (herb, small, giant_herb), requires veg >= 0.10.
     * - For marine primary consumers (zooplankton, fish), requires plankton >= 0.10.
     * - Searches radius 2 around (cx, cy) and returns best suitable cell or null (cancel without parent cost).
     */
    findSuitableBirthCell(world, climate, cx, cy, traits, sp, rng, maxRad = 2) {
      if (!world || !climate || !sp) return { x: cx + 0.5, y: cy + 0.5 };
      const W = world.W;
      const H = world.H;
      const seaLevel = climate.seaLevel;
      const isMarine = ME.isMarineGuild(sp.guild);
      const isFlying = sp.guild === G.FLYING;
      const needsVeg =
        sp.guild === G.HERB ||
        sp.guild === G.SMALL ||
        (sp.guild === G.GIANT && sp.diet !== 'giant_carn');
      const needsPlankton = sp.guild === G.ZOOPLANKTON || sp.guild === G.FISH;

      // Fast check on parent cell first
      const c0 = cy * W + cx;
      const med0 = isFlying || (isMarine ? world.elev[c0] < seaLevel : world.elev[c0] >= seaLevel);
      if (med0 && (isMarine || (world.fire[c0] === 0 && world.burnTimer[c0] === 0))) {
        const s0 = this.getThermalStress(traits, world.temp[c0], sp);
        const f0 = (!needsVeg || world.veg[c0] >= 0.10) && (!needsPlankton || world.plankton[c0] >= 0.10);
        if (s0 < 0.6 && f0) {
          return { x: ME.wrapX(cx + (rng ? rng.range(0.15, 0.85) : 0.5)), y: ME.clamp(cy + (rng ? rng.range(0.15, 0.85) : 0.5), 0.5, H - 1.5) };
        }
      }

      let bestX = -1;
      let bestY = -1;
      let bestScore = -Infinity;
      for (let dy = -maxRad; dy <= maxRad; dy++) {
        const ty = cy + dy;
        if (ty < 1 || ty >= H - 1) continue;
        for (let dx = -maxRad; dx <= maxRad; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (dx * dx + dy * dy > maxRad * maxRad + 1) continue;
          const tx = ME.wrapX(cx + dx);
          const ti = ty * W + tx;
          const okMed = isFlying || (isMarine ? world.elev[ti] < seaLevel : world.elev[ti] >= seaLevel);
          if (!okMed) continue;
          if (!isMarine && (world.fire[ti] > 0 || world.burnTimer[ti] > 0)) continue;
          const stress = this.getThermalStress(traits, world.temp[ti], sp);
          if (stress >= 0.6) continue;
          if (needsVeg && world.veg[ti] < 0.10) continue;
          if (needsPlankton && world.plankton[ti] < 0.10) continue;
          const foodVal = isMarine ? world.plankton[ti] : world.veg[ti];
          const sc = (1.0 - stress) * 2.0 + foodVal - (dx * dx + dy * dy) * 0.08;
          if (sc > bestScore) {
            bestScore = sc;
            bestX = tx;
            bestY = ty;
          }
        }
      }

      if (bestX === -1) return null;
      return {
        x: ME.wrapX(bestX + (rng ? rng.range(0.15, 0.85) : 0.5)),
        y: ME.clamp(bestY + (rng ? rng.range(0.15, 0.85) : 0.5), 0.5, H - 1.5),
      };
    }

    spawnAgent(speciesId, x, y, parentTraits, rng, world, randomAge = false, climate = null, preMutatedTraits = null) {
      if (this.agents.length >= this.maxAgents) return null;
      const sp = this.speciesMap.get(speciesId);
      if (!sp) return null;

      const base = parentTraits || sp.baseTraits;
      const isGiant = sp.guild === G.GIANT;
      const traits = preMutatedTraits ? Object.assign({}, preMutatedTraits) : this.mutateTraits(base, sp, rng);

      const W = world ? world.W : ME.GRID_W;
      const H = world ? world.H : ME.GRID_H;
      let wx = ME.wrapX(x);
      let wy = ME.clamp(y, 0.5, H - 1.5);

      if (world && climate && !preMutatedTraits) {
        const cx0 = ((Math.floor(wx) % W) + W) % W;
        const cy0 = ME.clamp(Math.floor(wy), 0, H - 1);
        const pos = this.findSuitableBirthCell(world, climate, cx0, cy0, traits, sp, rng, 2);
        if (!pos) return null;
        wx = pos.x;
        wy = pos.y;
      }

      const isMarine = ME.isMarineGuild(sp.guild);
      const maxAge =
        sp.guild === G.ZOOPLANKTON ? 5.5 + traits.size * 3 :
        sp.guild === G.SMALL ? 7.5 + traits.size * 5 :
        sp.guild === G.GIANT ? 26 + traits.size * 11 :
        sp.guild === G.INTELLIGENT ? 22 + traits.size * 8 :
        (isMarine ? 9.5 : 13.5) + traits.size * 8;
      const age = randomAge ? rng.range(0.5, maxAge * 0.62) : 0;

      const ci = Math.floor(wy) * W + Math.floor(wx);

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
        energy: isGiant ? 125 : sp.guild === G.CARN || sp.guild === G.MPRED ? 66 : 58,
        age,
        maxAge,
        reproCooldown: randomAge ? rng.int(0, 6) : Math.round(3 + Math.pow(traits.size, 1.6) * 14),
        lastBirthTick: -1,
        infected: 0,
        immune: 0,
        originBaseRegion: world ? world.baseRegionId[ci] : -1,
        traits,
        alive: true,
      };
      this.agents.push(agent);
      return agent;
    }

    rebuildSpatialIndex(world = null) {
      const W = world ? world.W : ME.GRID_W;
      const H = world ? world.H : ME.GRID_H;
      const N = W * H;
      if (this.cellHead.length !== N) {
        this.cellHead = new Int32Array(N);
      }
      this.cellHead.fill(-1);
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
      if (world.carrionFreshness) world.carrionFreshness[ci] = 1.0;
    }

    /**
     * Improvement 8: Track guild gap periods (startYear, endYear, duration) per guild.
     */
    updateGuildGaps(year) {
      const extantByGuild = {};
      for (const g of ME.GUILD_ORDER) extantByGuild[g] = 0;
      for (const sp of this.species) {
        if (sp.count > 0 && sp.extinctYear === null) {
          extantByGuild[sp.guild] = (extantByGuild[sp.guild] || 0) + 1;
        }
      }
      for (const g of ME.GUILD_ORDER) {
        if (extantByGuild[g] > 0) {
          this._guildUnlocked[g] = true;
          if (this._guildGapOpen[g] !== null && this._guildGapOpen[g] !== undefined) {
            const startY = this._guildGapOpen[g];
            if (year > startY) {
              this.guildGaps[g].push({ startYear: startY, endYear: year, duration: year - startY });
            }
            this._guildGapOpen[g] = null;
          }
        } else if (this._guildUnlocked[g]) {
          if (this._guildGapOpen[g] === null || this._guildGapOpen[g] === undefined) {
            this._guildGapOpen[g] = year;
          }
        }
      }
    }

    getGuildGapsSummary(currentYear) {
      const out = {};
      for (const g of ME.GUILD_ORDER) {
        const list = (this.guildGaps[g] || []).map((x) => Object.assign({}, x));
        const openStart = this._guildGapOpen[g];
        if (openStart !== null && openStart !== undefined && currentYear >= openStart) {
          list.push({ startYear: openStart, endYear: null, duration: currentYear - openStart });
        }
        out[g] = list;
      }
      return out;
    }

    isPreyFor(hunterGuild, hunterDiet, preyGuild) {
      if (hunterGuild === G.FISH) return preyGuild === G.ZOOPLANKTON;
      if (hunterGuild === G.MPRED) return preyGuild === G.FISH || preyGuild === G.ZOOPLANKTON;
      if (hunterGuild === G.CARN) {
        return preyGuild === G.HERB || preyGuild === G.SMALL || preyGuild === G.SCAVENGER || preyGuild === G.INTELLIGENT || preyGuild === G.FLYING;
      }
      if (hunterGuild === G.GIANT) {
        return hunterDiet === 'giant_carn' && (preyGuild === G.GIANT || preyGuild === G.HERB || preyGuild === G.CARN);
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

    _isPreyForRaw(hunterGuild, hunterDiet, preyGuild) {
      return this.isPreyFor(hunterGuild, hunterDiet, preyGuild);
    }

    step(world, climate, year, tickInYear, rng, onEvent) {
      this._curYear = year;
      this._totalTicks++;
      this.rebuildSpatialIndex(world);

      const W = world.W;
      const H = world.H;
      const seaLevel = climate.seaLevel;
      const agents = this.agents;
      const countAtStart = agents.length;
      const newborns = [];
      const guildBorn = {};
      const nightFactor = 0.5 + 0.5 * Math.cos(climate.dayPhase * Math.PI * 2);
      const FE = ME.FOOD_ENERGY;

      if (tickInYear === 0) {
        if (this.radiationBoostYears > 0) this.radiationBoostYears--;
        if (this.interchangeTimer > 0) {
          this.interchangeTimer--;
          if (this.interchangeTimer === 0) this.invasiveSpeciesIds.clear();
        }
        this._conflictAnnualLoss = {};
        // Strict food-chain sustained-collapse detector (Improvement 10: reacts only to genuine collapse, not normal oscillation)
        if (this.milestones.fishYear !== null) {
          if ((this._guildCounts[G.ZOOPLANKTON] || 0) < 6) this.foodChainLowYears.zooplankton++;
          else this.foodChainLowYears.zooplankton = 0;
        }
        if (this.milestones.mpredYear !== null) {
          if ((this._guildCounts[G.FISH] || 0) < 12) this.foodChainLowYears.fish++;
          else this.foodChainLowYears.fish = 0;
        }
      }

      if (this._siegeWinLogCooldown > 0) this._siegeWinLogCooldown--;
      if (this._siegeCounterLogCooldown > 0) this._siegeCounterLogCooldown--;

      // Update niche competition & rarity bonus every 2 years
      if (year !== this._nicheUpdatedYear && year % 2 === 0 && tickInYear === 2) {
        this._nicheUpdatedYear = year;
        this.updateNicheAndRarity(world, climate);
      }

      const fishFoodCollapse = this.milestones.fishYear !== null && this.foodChainLowYears.zooplankton >= 3;
      const mpredFoodCollapse = this.milestones.mpredYear !== null && this.foodChainLowYears.fish >= 3;
      const earlyLandfallWindow =
        this.milestones.landfall !== null && year - this.milestones.landfall.year <= 140;

      // Count Stage 3 intelligent population for Anthropocene environmental load (Improvement 6)
      let stage3IntelPop = 0;
      for (let i = 0; i < this.species.length; i++) {
        const s = this.species[i];
        if (s.guild === G.INTELLIGENT && s.extinctYear === null && s.techStage >= 3) {
          stage3IntelPop += s.count;
        }
      }
      if (stage3IntelPop >= 20) {
        // Global CO2 rise proportional to Stage 3 population (capped safely below runaway collapse)
        const co2Add = Math.min(0.45, (stage3IntelPop - 18) * 0.0042);
        if (climate.co2 < 610) {
          climate.co2 = Math.min(610, climate.co2 + co2Add);
        }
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
        const cellRid = !isMarine ? world.regionId[ci] : -1;
        const cellRegSz = cellRid >= 0 ? (world.regionSizes[cellRid] || 999) : 999;
        const onSmallIsland = !isMarine && !isFlying && cellRid >= 0 && cellRegSz >= 2 && cellRegSz <= 80;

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

        // Basal metabolic cost & thermal stress (+ defense / encephalization upkeep + island size pressure)
        const thermalStress = this.getThermalStress(tr, cellTemp, sp);
        const baseRate =
          g === G.ZOOPLANKTON ? 2.15 :
          g === G.SMALL ? 2.10 :
          g === G.FLYING ? 2.55 :
          g === G.SCAVENGER ? 2.25 :
          g === G.CARN ? 2.48 :
          g === G.MPRED ? 2.90 :
          g === G.GIANT ? 3.65 :
          g === G.INTELLIGENT ? 2.75 :
          2.65;
        let basalCost =
          baseRate *
          (0.62 + tr.size * 0.46 + tr.speed * 0.24 + (tr.defense || 0.3) * 0.11 + (tr.encephalization || 0.16) * 0.12) *
          (0.85 + activity * 0.15) +
          thermalStress * thermalStress * (isGiant ? 6.0 : 4.4);
        if (onSmallIsland && tr.size > 0.34) {
          // Improvement 5: Strict insular bottleneck penalizes large bodies on small islands
          basalCost *= 1.0 + (tr.size - 0.34) * 1.65;
        }
        if (g === G.MPRED && mpredFoodCollapse) {
          // Improvement 10: Sustained fish collapse starves marine predators
          basalCost *= 1.70;
        }
        a.energy -= basalCost;

        // Red Queen age-dependent epidemic severity (Improvement 10: stops 3,000-yr immortal species, incl. dispersed marine!)
        const spAge = Math.max(0, year - (sp.originYear || 0));
        const rqActive = spAge >= 500 && sp.count >= 8 && (!sp.isRelic || spAge >= 1400);
        const rqFactor = rqActive ? (spAge - 500) / 300 : 0;

        // Disease progression
        if (a.infected > 0) {
          a.infected--;
          a.energy -= 4.8 + Math.min(6.5, rqFactor * 2.2);
          const lethalProb = 0.062 + Math.min(0.32, rqFactor * 0.09);
          if (rng.next() < lethalProb) {
            a.alive = false;
            this.recordDeath(a.speciesId, 'epidemic', a);
            this.recordEpidemicDeath(a.speciesId);
            this.depositCarrion(world, ci, tr.size, isMarine);
            continue;
          }
          if (a.infected === 0) {
            a.immune = Math.max(8, 60 - Math.round(rqFactor * 24));
          }
        }

        // Neighborhood scan
        let sameCount = 0;
        let localGiantSame = 0;
        let localGiantOther = 0;
        let preyIdx = -1;
        let localPreyCount = 0;
        let bestPreyDist = 99;
        let megaPreyIdx = -1;
        let megaPreyDist = 99;
        let rivalIntelIdx = -1;
        let rivalIntelDist = 99;
        let nearMutualist = false;
        let nearLivestock = false;
        let nearKeeper = false;
        let threatDx = 0;
        let threatDy = 0;
        let threatCount = 0;
        const canHunt = isPurePred || isIntel || isFlying || g === G.FISH || isScav;
        const scanRad = isPurePred || isIntel || isFlying || isGiant ? 2 : 1;
        const insTransMult = !isMarine ? (1 + (world.insectDensity ? world.insectDensity[ci] : 0) * 0.45) : 1.0;

        for (let dy = -scanRad; dy <= scanRad; dy++) {
          const ny = cy + dy;
          if (ny < 0 || ny >= H) continue;
          const rowOff = ny * W;
          for (let dx = -scanRad; dx <= scanRad; dx++) {
            let nx = cx + dx;
            if (nx < 0) nx += W;
            else if (nx >= W) nx -= W;
            const isClose = dx >= -1 && dx <= 1 && dy >= -1 && dy <= 1;
            let otherIdx = this.cellHead[rowOff + nx];
            while (otherIdx !== -1) {
              if (otherIdx !== idx) {
                const o = agents[otherIdx];
                if (o.alive) {
                  if (isClose && o.speciesId === a.speciesId) {
                    sameCount++;
                    if (a.infected > 0 && o.infected === 0 && o.immune === 0 && rng.next() < 0.13 * insTransMult) {
                      o.infected = 9;
                      this.recordEpidemicCase(o.speciesId, cx, cy, year, isMarine);
                    }
                  }
                  // Giant-vs-giant overlap tracking (Improvement 2a)
                  if (isGiant && o.guild === G.GIANT) {
                    if (o.speciesId === a.speciesId) localGiantSame++;
                    else localGiantOther++;
                  }
                  // Symbiosis & Domestication proximity (Improvement 11)
                  if (sp.mutualismWith && o.speciesId === sp.mutualismWith) nearMutualist = true;
                  if (isIntel && sp.domesticatedSpecies && o.speciesId === sp.domesticatedSpecies) nearLivestock = true;
                  if (sp.domesticatedBy && o.speciesId === sp.domesticatedBy) nearKeeper = true;

                  // Rival intelligent species detection (Improvement 2b & 11)
                  if (isIntel && o.guild === G.INTELLIGENT && o.speciesId !== a.speciesId) {
                    let ddx = o.x - a.x;
                    if (ddx > W * 0.5) ddx -= W;
                    if (ddx < -W * 0.5) ddx += W;
                    const ddy = o.y - a.y;
                    const dist = ddx * ddx + ddy * ddy;
                    if (dist < rivalIntelDist) {
                      rivalIntelDist = dist;
                      rivalIntelIdx = otherIdx;
                    }
                  }

                  if (canHunt && o.speciesId !== a.speciesId && this.isPreyFor(g, sp.diet, o.guild)) {
                    const oSp = this.speciesMap.get(o.speciesId);
                    const skipDomesticated = isIntel && oSp && oSp.domesticatedBy === sp.id;
                    const skipGiantCarn = isGiant && o.guild === G.GIANT && oSp && oSp.diet === 'giant_carn';
                    if (!skipDomesticated && !skipGiantCarn) {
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
                      if (isIntel && (o.guild === G.GIANT || (o.guild === G.HERB && o.traits.size >= 0.44)) && dist < megaPreyDist) {
                        megaPreyDist = dist;
                        megaPreyIdx = otherIdx;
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

        // Density-dependent & Red Queen epidemic emergence (Improvement 10: hits dispersed ancient species too!)
        if (a.infected === 0 && a.immune === 0) {
          if (rqActive) {
            const rqProb = (0.00065 + 0.0024 * rqFactor) * (1 + sameCount * 0.42) * insTransMult;
            if (rng.next() < rqProb) {
              a.infected = 10;
              this.recordEpidemicCase(a.speciesId, cx, cy, year, isMarine);
            }
          } else if (sp.count >= 25 && sameCount >= 10 && rng.next() < 0.0005 * (sameCount - 9) * insTransMult) {
            a.infected = 9;
            this.recordEpidemicCase(a.speciesId, cx, cy, year, isMarine);
          }
        }

        // Improvement 2a: Intraspecific crowding competition & Giant-vs-giant overlap penalty
        let crowdLoss = 0;
        let giantCompLoss = 0;
        if (isGiant && (localGiantSame >= 3 || localGiantOther >= 1)) {
          const ageMonopFactor = spAge > 160 ? 1.35 : 1.0;
          giantCompLoss = (Math.max(0, localGiantSame - 2) * 1.9 + localGiantOther * 2.4) * ageMonopFactor;
          a.energy -= giantCompLoss;
        }
        if (sameCount >= 8) {
          crowdLoss = (sameCount - 7) * (isIntel ? 1.05 : 1.45);
          a.energy -= crowdLoss;
        } else if (isPurePred && sameCount >= 2) {
          crowdLoss = (sameCount - 1) * (isGiant ? 1.2 : 1.35);
          a.energy -= crowdLoss;
        }

        // Niche competition efficiency, Rarity bonus, Generation bonus, Mutualism bonus (Imp 2c, 3, 10, 11)
        const genBonus = 1.0 + Math.min(0.16, (sp.generation || 0) * 0.015);
        const relicCompMult = sp.isRelic ? 0.5 : 1.0;
        const nicheCompMult = 1.0 - Math.min(0.24, (sp.nicheCompPressure || 0) * 0.14 * relicCompMult);
        const rarityMult = sp.rarityBonus || 1.0;
        const mutualMult = nearMutualist ? 1.10 : 1.0;
        const foragingEff = nicheCompMult * rarityMult * genBonus * mutualMult;

        // FORAGING, HUNTING & MOVEMENT
        const moveStep = (0.55 + tr.speed * (isFlying ? 1.85 : 1.15)) * activity;
        let dirX = a.vx * 0.5 + rng.range(-0.48, 0.48);
        let dirY = a.vy * 0.5 + rng.range(-0.48, 0.48);

        // 1. SCAVENGER: seeks & consumes carrion biomass (scaled by freshness — Improvement 14)
        if (isScav) {
          if (world.carrion[ci] > 0.05) {
            const take = Math.min(world.carrion[ci], 0.35 + tr.size * 0.25);
            world.carrion[ci] = Math.max(0, world.carrion[ci] - take);
            const fresh = Math.max(0.25, world.carrionFreshness ? world.carrionFreshness[ci] : 0.6);
            a.energy += take * FE.carrionMaxPerUnit * fresh * foragingEff;
          } else if (world.veg[ci] > 0.16 && a.energy < 52) {
            world.veg[ci] = Math.max(0, world.veg[ci] - 0.04);
            a.energy += 0.04 * FE.vegPerUnit * 1.15 * foragingEff;
          }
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
              a.energy += (FE.preyBase + prey.traits.size * FE.preyPerSize) * 0.85;
            }
          }
          this.tryMoveAgent(a, dirX, dirY, moveStep, world, seaLevel, false, false);
        }
        // 2. PURE PREDATORS (Carnivores, Marine Predators, Giant Carnivores)
        else if (isPurePred) {
          if (preyIdx !== -1 && a.energy < (isGiant ? 115 : 74)) {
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
                const coverRefuge = !isMarine && world.veg[preyCi] > 0.42 ? 0.72 : 1.0;
                const smallEvade = prey.guild === G.SMALL ? 0.44 : prey.guild === G.FLYING ? 0.24 : 1.0;
                const preySp = this.speciesMap.get(prey.speciesId);
                // Improvement 9: Stage 1 intelligent species get NO rare-prey protection (vulnerable to carnivores/giants!)
                const isWeakStage1 = prey.guild === G.INTELLIGENT && preySp && preySp.techStage === 1;
                const rareRefuge = isWeakStage1 ? 1.20 : (preySp && preySp.count < 16 ? 0.45 : 1.0);
                const relicRefuge = preySp && preySp.isRelic ? 0.45 : 1.0;
                const domRefuge = preySp && preySp.domesticatedBy ? 0.48 : 1.0;
                const mutRefuge = preySp && preySp.mutualismWith ? 0.86 : 1.0;
                const herbTot = this._guildCounts[G.HERB] + this._guildCounts[G.SMALL] + this._guildCounts[G.GIANT];
                const sparseDilution = g === G.CARN && !isWeakStage1 ? ME.clamp(herbTot / 90, 0.28, 1.0) : 1.0;

                // Improvement 3: Predation defense arms race!
                const defenseTerm = ME.clamp(
                  1.0 - (prey.traits.defense || 0.30) * 0.46 + (tr.size * 0.22 + tr.speed * 0.18),
                  0.22,
                  1.15
                );
                // Improvement 12: Slightly elevated marine predator pressure on abundant fish for higher turnover
                const marineTurnoverBoost = g === G.MPRED && prey.guild === G.FISH ? 1.15 : 1.0;

                const catchProb =
                  ME.clamp(
                    0.50 + (tr.speed - prey.traits.speed) * 0.36 + (tr.size - prey.traits.size) * 0.24,
                    0.15,
                    0.84
                  ) *
                  defenseTerm *
                  densityFactor *
                  interference *
                  coverRefuge *
                  smallEvade *
                  rareRefuge *
                  relicRefuge *
                  domRefuge *
                  mutRefuge *
                  sparseDilution *
                  marineTurnoverBoost;

                if (rng.next() < catchProb) {
                  prey.alive = false;
                  this.recordDeath(prey.speciesId, 'predation', prey);
                  this.depositCarrion(world, preyCi, prey.traits.size * 0.6, isMarine);
                  // Improvement 14: Unified food energy table proportional to prey size!
                  a.energy += (FE.preyBase + prey.traits.size * FE.preyPerSize) * foragingEff;
                } else {
                  a.energy -= 1.2;
                }
              }
            }
          } else {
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
                const val = resArr[ni] - this.getThermalStress(tr, world.temp[ni], sp) * 0.55;
                if (val > bestVal) {
                  bestVal = val;
                  bx = dx;
                  by = dy;
                }
              }
            }
            if (bestVal > 0.12) {
              dirX = dirX * 0.45 + bx * 0.35;
              dirY = dirY * 0.45 + by * 0.35;
            }
          }
          this.tryMoveAgent(a, dirX, dirY, moveStep * 1.15, world, seaLevel, isMarine, false);
        }
        // 3. INTELLIGENT SPECIES (Weak Stage 1 -> Stage 2 Tools/Siege/Conquest -> Stage 3 Fire/Anthropocene/Overhunting/Domestication!)
        else if (isIntel) {
          // Improvement 9: Stage 1 has minimal cooperation bonus (genuinely weak!); Stage >= 2 unlocks full cooperation
          const coopBonus =
            sp.techStage <= 1
              ? 1.0 + Math.min(0.10, sameCount * 0.025)
              : 1.0 + Math.min(0.55, sameCount * 0.13);
          const toolBonus = sp.techStage >= 2 ? 1.38 : 1.0;

          // Anthropocene local habitat clearing when Stage 3 pop >= 20 (Improvement 6, floor 0.10 to prevent self-extinction!)
          if (sp.techStage >= 3 && stage3IntelPop >= 20 && world.veg[ci] > 0.12) {
            world.veg[ci] = Math.max(0.10, world.veg[ci] - 0.016);
          }

          // Steady energy from domesticated livestock (Improvement 11 & 14)
          if (sp.techStage >= 3 && nearLivestock && a.energy < 85) {
            a.energy += FE.livestockSteady * 0.55;
          }

          // Opportunistic foraging (plants + roots/shells via tools)
          const vegHere = world.veg[ci];
          if (vegHere > 0.06 || sp.techStage >= 2) {
            const avail = Math.max(vegHere, sp.techStage >= 2 ? 0.13 : 0);
            const bite = Math.min(avail, 0.09);
            if (vegHere > 0.04) world.veg[ci] = Math.max(0.04, vegHere - bite * 0.65);
            a.energy += bite * FE.vegPerUnit * 0.72 * toolBonus * (0.8 + coopBonus * 0.22) * foragingEff;
          }

          // Improvement 2b & 11: Rival Intelligent Conflict & Conquest!
          let foughtRival = false;
          if (rivalIntelIdx !== -1) {
            const rival = agents[rivalIntelIdx];
            const rivalSp = this.speciesMap.get(rival.speciesId);
            if (rival.alive && rivalSp) {
              let ddx = rival.x - a.x;
              if (ddx > W * 0.5) ddx -= W;
              if (ddx < -W * 0.5) ddx += W;
              const ddy = rival.y - a.y;
              const dist = Math.hypot(ddx, ddy) || 0.01;

              // Stage >= 2 actively moves to confront & displace rival intelligent species!
              if (sp.techStage >= 2) {
                dirX = ddx / dist;
                dirY = ddy / dist;
                foughtRival = true;
              }

              if (dist < 2.25) {
                const popRatio = sp.count / Math.max(1, sp.count + rivalSp.count);
                const stageAdv = 1.0 + (sp.techStage - rivalSp.techStage) * 0.25;
                const baseConflictRate = sp.techStage >= 2 ? 0.34 : 0.12;
                const strikeProb = ME.clamp(baseConflictRate * (0.55 + popRatio * 0.95) * stageAdv, 0.06, 0.62);

                const annualCap = Math.max(2, Math.floor(rivalSp.count * 0.35));
                const curLoss = this._conflictAnnualLoss[rivalSp.id] || 0;

                if (curLoss < annualCap && rng.next() < strikeProb) {
                  rival.alive = false;
                  this.recordDeath(rival.speciesId, 'conflict', rival);
                  this._conflictAnnualLoss[rivalSp.id] = curLoss + 1;
                  this.conflictStats.deaths++;
                  this.depositCarrion(world, ME.clampY(Math.floor(rival.y)) * W + ME.wrapX(Math.floor(rival.x)), rival.traits.size * 0.4, false);

                  // Emit Chronicle entry (throttled per pair)
                  const pairKey = sp.id < rivalSp.id ? `${sp.id}|${rivalSp.id}` : `${rivalSp.id}|${sp.id}`;
                  if (!this._conflictLogCooldown[pairKey] || year - this._conflictLogCooldown[pairKey] >= 12) {
                    this._conflictLogCooldown[pairKey] = year;
                    this.conflictStats.events++;
                    if (onEvent) {
                      onEvent('conflict', {
                        year,
                        winnerName: sp.name,
                        loserName: rivalSp.name,
                        location: world.getLocationNameForGuild(cx, cy, false),
                        x: cx,
                        y: cy,
                      });
                    }
                  }

                  // Mutual counter-injury chance (smaller side inflicts occasional losses too)
                  const selfCap = Math.max(2, Math.floor(sp.count * 0.30));
                  const selfLoss = this._conflictAnnualLoss[sp.id] || 0;
                  if (selfLoss < selfCap && rng.next() < 0.24 * (1.15 - popRatio)) {
                    a.alive = false;
                    this.recordDeath(a.speciesId, 'conflict', a);
                    this._conflictAnnualLoss[sp.id] = selfLoss + 1;
                    this.conflictStats.deaths++;
                    continue;
                  }
                } else {
                  // Forced retreat (敗走) of the outnumbered rival away from the aggressor!
                  const len = Math.hypot(ddx, ddy) || 1;
                  if (rivalSp.count <= sp.count) {
                    rival.migX = ddx / len;
                    rival.migY = ddy / len;
                    rival.migTimer = 10;
                  } else {
                    a.migX = -ddx / len;
                    a.migY = -ddy / len;
                    a.migTimer = 10;
                  }
                }
              }
            }
          }

          // Stage 2 Siege Hunt & Stage 3 Organized Overhunting on Megafauna (Improvement 6 & 11)
          const targetIdx = megaPreyIdx !== -1 && sp.techStage >= 2 ? megaPreyIdx : preyIdx;
          if (!foughtRival && targetIdx !== -1 && a.energy < 78) {
            const prey = agents[targetIdx];
            if (prey.alive) {
              const preySp = this.speciesMap.get(prey.speciesId);
              const isOverhuntTarget = prey.guild === G.GIANT || (prey.guild === G.HERB && prey.traits.size >= 0.56);
              const isSiegeTarget = prey.guild === G.GIANT || (prey.guild === G.HERB && prey.traits.size >= 0.44);
              let ddx = prey.x - a.x;
              if (ddx > W * 0.5) ddx -= W;
              if (ddx < -W * 0.5) ddx += W;
              const ddy = prey.y - a.y;
              const dist = Math.hypot(ddx, ddy) || 0.01;
              dirX = ddx / dist;
              dirY = ddy / dist;

              if (dist < 2.05) {
                if (isOverhuntTarget && sp.techStage >= 3) {
                  // Improvement 6: Stage 3 organized megafauna overhunting (NO Fix F rare-prey protection!)
                  const overhuntProb = ME.clamp(0.42 * coopBonus, 0.24, 0.78);
                  if (rng.next() < overhuntProb) {
                    prey.alive = false;
                    this.recordDeath(prey.speciesId, 'overhunting', prey);
                    const preyCi = ME.clampY(Math.floor(prey.y)) * W + ME.wrapX(Math.floor(prey.x));
                    this.depositCarrion(world, preyCi, prey.traits.size * 0.45, false);
                    a.energy += (FE.preyBase + prey.traits.size * FE.preyPerSize) * foragingEff;
                  }
                } else if (isSiegeTarget && sp.techStage === 2) {
                  // Improvement 11: Stage 2 risky Siege Hunt (requires group >= 2 incl. self, failure risks counter-attack death!)
                  if (sameCount >= 1) {
                    const siegeProb = ME.clamp(0.28 + sameCount * 0.09 - prey.traits.size * 0.18, 0.16, 0.54);
                    if (rng.next() < siegeProb) {
                      prey.alive = false;
                      this.recordDeath(prey.speciesId, 'predation', prey);
                      const preyCi = ME.clampY(Math.floor(prey.y)) * W + ME.wrapX(Math.floor(prey.x));
                      this.depositCarrion(world, preyCi, prey.traits.size * 0.45, false);
                      a.energy += (FE.preyBase + prey.traits.size * FE.preyPerSize) * foragingEff;
                      this.siegeStats.wins++;
                      if (this._siegeWinLogCooldown === 0 && onEvent) {
                        this._siegeWinLogCooldown = 48;
                        onEvent('siege', {
                          year,
                          outcome: 'win',
                          hunterName: sp.name,
                          preyName: preySp ? preySp.name : prey.speciesId,
                          location: world.getLocationNameForGuild(cx, cy, false),
                          x: cx,
                          y: cy,
                        });
                      }
                    } else if (rng.next() < 0.36) {
                      // Counter-attack! Hunter killed by megafauna
                      a.alive = false;
                      this.recordDeath(a.speciesId, 'predation', a);
                      this.depositCarrion(world, ci, tr.size * 0.5, false);
                      this.siegeStats.counterKills++;
                      if (this._siegeCounterLogCooldown === 0 && onEvent) {
                        this._siegeCounterLogCooldown = 48;
                        onEvent('siege', {
                          year,
                          outcome: 'counter',
                          hunterName: sp.name,
                          preyName: preySp ? preySp.name : prey.speciesId,
                          location: world.getLocationNameForGuild(cx, cy, false),
                          x: cx,
                          y: cy,
                        });
                      }
                      continue;
                    }
                  }
                } else {
                  // Fix F preserved for normal herbivores & small prey!
                  const terrPrey = this._guildCounts[G.HERB] + this._guildCounts[G.SMALL] + this._guildCounts[G.GIANT];
                  const sparseDil = ME.clamp((terrPrey - 30) / 170, 0.04, 1.0);
                  const intelCrowd = ME.clamp(1.12 - (this._guildCounts[G.INTELLIGENT] || 0) / 500, 0.55, 1.0);
                  const densF = (localPreyCount * localPreyCount) / (localPreyCount * localPreyCount + 2.0);
                  const speciesFactor = preySp ? ME.clamp(preySp.count / 200, 0.02, 1.0) : 1.0;
                  const baseH = sp.techStage <= 1 ? 0.11 : 0.18;
                  const huntProb =
                    ME.clamp(baseH * coopBonus * (sp.techStage >= 2 ? 1.15 : 1.0), 0.06, 0.30) *
                    densF *
                    sparseDil *
                    intelCrowd *
                    speciesFactor;
                  if (rng.next() < huntProb) {
                    prey.alive = false;
                    this.recordDeath(prey.speciesId, 'predation', prey);
                    const preyCi = ME.clampY(Math.floor(prey.y)) * W + ME.wrapX(Math.floor(prey.x));
                    this.depositCarrion(world, preyCi, prey.traits.size * 0.4, false);
                    a.energy += (FE.preyBase + prey.traits.size * FE.preyPerSize) * foragingEff;
                  }
                }
              }
            }
          } else if (!foughtRival) {
            if (a.migTimer > 0) {
              a.migTimer--;
              dirX = a.migX * 1.2 + rng.range(-0.2, 0.2);
              dirY = a.migY * 1.2 + rng.range(-0.2, 0.2);
            } else {
              let bestVal = vegHere * 1.05 - thermalStress * 0.55, bx = 0, by = 0;
              for (let dy = -1; dy <= 1; dy++) {
                const ny = cy + dy;
                if (ny < 0 || ny >= H) continue;
                for (let dx = -1; dx <= 1; dx++) {
                  if (dx === 0 && dy === 0) continue;
                  const nx = ME.wrapX(cx + dx);
                  const ni = ny * W + nx;
                  if (world.elev[ni] < seaLevel) continue;
                  const val = world.veg[ni] - this.getThermalStress(tr, world.temp[ni], sp) * 0.55;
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
          }

          // Stage 3 (Fire use): occasional escaped fire in dry forests
          if (sp.techStage >= 3 && world.veg[ci] > 0.36 && world.moisture[ci] < 0.38 && world.fire[ci] === 0 && world.burnTimer[ci] === 0 && rng.next() < 0.0005) {
            world.fire[ci] = 0.85;
          }

          this.tryMoveAgent(a, dirX, dirY, moveStep * 1.05, world, seaLevel, false, false);
        }
        // 4. FLYING SPECIES (Crosses ocean, colonizes islands, feeds on canopy/insects/coastal fish/small prey!)
        else if (isFlying) {
          const overLand = elev >= seaLevel;
          if (overLand && world.veg[ci] > 0.14) {
            const bite = Math.min(world.veg[ci] - 0.04, 0.08);
            world.veg[ci] = Math.max(0, world.veg[ci] - bite);
            a.energy += bite * FE.vegPerUnit * foragingEff;
          } else if (!overLand && world.plankton[ci] > 0.25) {
            a.energy += 0.06 * world.plankton[ci] * FE.planktonPerUnit * foragingEff;
          }
          // Improvement 12: Supplemental insect foraging for flying species
          if (overLand && world.insectDensity && world.insectDensity[ci] > 0.08) {
            a.energy += world.insectDensity[ci] * FE.insectPerUnit * 0.24 * foragingEff;
          }
          if (preyIdx !== -1 && a.energy < 68) {
            const prey = agents[preyIdx];
            if (prey.alive && bestPreyDist < 2.4 && rng.next() < 0.36) {
              prey.alive = false;
              this.recordDeath(prey.speciesId, 'predation', prey);
              a.energy += (FE.preyBase + prey.traits.size * FE.preyPerSize) * 0.88 * foragingEff;
            }
          }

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
            let bestVal = (overLand ? world.veg[ci] : 0) - thermalStress * 0.55;
            let bx = 0, by = 0;
            for (let dy = -2; dy <= 2; dy += 2) {
              const ny = cy + dy;
              if (ny < 0 || ny >= H) continue;
              for (let dx = -2; dx <= 2; dx += 2) {
                const nx = ME.wrapX(cx + dx);
                const ni = ny * W + nx;
                const val =
                  (world.elev[ni] >= seaLevel ? world.veg[ni] : world.plankton[ni] * 0.35) -
                  this.getThermalStress(tr, world.temp[ni], sp) * 0.55;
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
          const minFood = isGiant ? 0.14 : isMarine ? 0.06 : 0.08;

          let nicheBonus = 1.0;
          if (g === G.HERB || isGiant) {
            if (sp.diet === 'browser') nicheBonus = world.vegStage[ci] >= 2 ? 1.22 : 0.78;
            else if (sp.diet === 'grazer') nicheBonus = world.vegStage[ci] <= 2 ? 1.18 : 0.84;
          }
          // Improvement 10: Fish foraging collapses if zooplankton has sustained collapse
          const foodChainMult = g === G.FISH && fishFoodCollapse ? 0.36 : 1.0;
          // Improvement 11: Domesticated herd receives steady care near keepers
          if (sp.domesticatedBy && nearKeeper && a.energy < 70) {
            a.energy += 6.5;
          }

          if (localFood > minFood) {
            const bite = Math.min(localFood - 0.02, (isGiant ? 0.28 : isSmall ? 0.06 : 0.10) + tr.size * 0.06);
            if (bite > 0) {
              resArr[ci] = Math.max(0, localFood - bite);
              const perUnit = isMarine ? FE.planktonPerUnit : FE.vegPerUnit;
              const guildScale =
                g === G.ZOOPLANKTON ? 1.15 :
                g === G.FISH ? 1.22 :
                isGiant ? 1.14 :
                isSmall ? 1.16 : 1.24;
              a.energy += bite * perUnit * guildScale * nicheBonus * foragingEff * foodChainMult;
              if (!isMarine && resArr[ci] < 0.08) {
                world.fertility[ci] = Math.max(0.35, world.fertility[ci] - 0.06);
                world.vegStage[ci] = 0;
              }
            }
            a.migTimer = Math.max(0, a.migTimer - 2);
          } else {
            if (a.migTimer <= 0) {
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
                    const score = world.veg[ni] - this.getThermalStress(tr, world.temp[ni], sp) * 0.5;
                    if (score > bestV) { bestV = score; bx = dx; by = dy; }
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

          // Improvement 12: Background insect food for small species and early-landfall herbivores
          if (!isMarine && world.insectDensity && world.insectDensity[ci] > 0.08 && (isSmall || (g === G.HERB && earlyLandfallWindow))) {
            a.energy += world.insectDensity[ci] * FE.insectPerUnit * (isSmall ? 0.26 : 0.22) * foragingEff;
          }

          // Fish opportunistically eat zooplankton when zooplankton is abundant!
          if (g === G.FISH && preyIdx !== -1 && (this._guildCounts[G.ZOOPLANKTON] || 0) >= 30 && a.energy < 70 && bestPreyDist < 2.0) {
            const zp = agents[preyIdx];
            if (zp.alive && rng.next() < 0.28) {
              zp.alive = false;
              this.recordDeath(zp.speciesId, 'predation', zp);
              a.energy += (FE.preyBase + zp.traits.size * FE.preyPerSize) * 0.85 * foragingEff;
            }
          }

          // Improvement 1: Stronger thermal-stress escape weight!
          if (thermalStress >= 0.45) {
            let bestStress = thermalStress, bx = 0, by = 0;
            for (let dy = -1; dy <= 1; dy++) {
              const ny = cy + dy;
              if (ny < 0 || ny >= H) continue;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = ME.wrapX(cx + dx);
                const ni = ny * W + nx;
                const valid = isMarine ? world.elev[ni] < seaLevel : world.elev[ni] >= seaLevel;
                if (!valid) continue;
                const s = this.getThermalStress(tr, world.temp[ni], sp);
                if (s < bestStress) {
                  bestStress = s;
                  bx = dx;
                  by = dy;
                }
              }
            }
            if (bx !== 0 || by !== 0) {
              dirX = bx * 1.4;
              dirY = by * 1.4;
            }
          } else if (threatCount > 0 && !isGiant) {
            const len = Math.hypot(threatDx, threatDy) || 1;
            dirX = (threatDx / len) * 1.3;
            dirY = (threatDy / len) * 1.3;
          } else if (a.migTimer > 0) {
            dirX = a.migX * 1.15 + rng.range(-0.25, 0.25);
            dirY = a.migY * 1.15 + rng.range(-0.25, 0.25);
          } else {
            let bestVal = localFood * 1.05 - thermalStress * 0.65, bx = 0, by = 0;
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
                const tPen = this.getThermalStress(tr, world.temp[ni], sp) * 0.65;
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

        // Energy clamp & fine-grained death-cause attribution (Improvements 2a, 5, 8)
        a.energy = Math.min(a.energy, isGiant ? 215 : 118);
        if (a.energy <= 0) {
          a.alive = false;
          let cause = 'starvation';
          if (thermalStress >= 0.45) {
            cause = 'thermal';
          } else if (isGiant && localGiantOther > 0) {
            cause = 'parent_comp';
          } else if (crowdLoss > 0 || giantCompLoss > 0) {
            cause = 'competition';
          } else if ((sp.nicheCompPressure || 0) >= 0.42) {
            if (this.interchangeTimer > 0 && !this.invasiveSpeciesIds.has(sp.id)) {
              cause = 'invasive';
            } else {
              cause = 'parent_comp';
            }
          } else if (onSmallIsland && tr.size > 0.34) {
            cause = 'island_cap';
          }
          this.recordDeath(a.speciesId, cause, a);
          this.depositCarrion(world, ci, tr.size, isMarine);
          continue;
        }

        // Improvement 14: r/K-selected Reproduction coupled to body size + Improvement 1 Birth Suitability!
        const rareRecovery = sp.count > 0 && sp.count < 16 ? 0.86 : 1.0;
        const maturity = ME.clamp(0.50 + Math.pow(tr.size, 1.35) * 3.0, 0.50, 5.0);
        let reproThresh = (isGiant ? 96 : g === G.HERB ? 50 + tr.size * 48 : 56 + tr.size * 56) * rareRecovery;
        if (isPurePred) reproThresh += 10;
        if (isIntel) {
          reproThresh = Math.max(reproThresh, 82 * rareRecovery);
          reproThresh *= 1 + (this._guildCounts[G.INTELLIGENT] || 0) / 320;
        }
        if (onSmallIsland) {
          // Improvement 5: Small morphs reproduce easier on islands, large morphs struggle
          reproThresh *= 0.80 + tr.size * 1.10;
        }
        if (spAge >= 800) {
          // Improvement 10: Long-lived lineage genetic senescence prevents 3,000-yr immortal stagnation
          reproThresh *= 1.0 + Math.min(0.65, (spAge - 800) / 650);
        }
        const maxPerCellCrowd = isGiant ? 3 : isPurePred ? 2 : isSmall ? 10 : 7;

        const baseGuildCap =
          g === G.ZOOPLANKTON ? 600 :
          g === G.FISH ? 740 :
          g === G.MPRED ? 260 :
          g === G.HERB ? 660 :
          g === G.CARN ? 220 :
          g === G.SMALL ? 340 :
          g === G.FLYING ? 280 :
          g === G.SCAVENGER ? 180 :
          g === G.GIANT ? 110 :
          g === G.INTELLIGENT ? 190 : 300;
        const guildCap = world.N > 6144 ? Math.round(baseGuildCap * Math.pow(world.N / 6144, 0.35)) : baseGuildCap;

        // Relic refugia cap (Improvement 10)
        const relicBlocked = sp.isRelic && sp.count >= 14;
        const guildNow = (this._guildCounts[g] || 0) + (guildBorn[g] || 0);

        if (
          !relicBlocked &&
          a.energy >= reproThresh &&
          a.reproCooldown === 0 &&
          a.age >= maturity &&
          a.age <= a.maxAge * 0.86 &&
          sameCount < maxPerCellCrowd &&
          guildNow < guildCap &&
          agents.length + newborns.length < this.maxAgents
        ) {
          // Improvement 9: Subtle natural cognitive selection on social terrestrial populations facing challenge
          let cogShift = null;
          if (!isMarine && !isFlying && !isGiant && !isIntel && tr.sociality >= 0.46) {
            const challenged = thermalStress > 0.10 || threatCount > 0 || world.vegStage[ci] >= 2;
            if (challenged) {
              cogShift = { encephalization: 0.009, dexterity: 0.008 };
            }
          }
          // Pre-mutate child traits FIRST so birth suitability tests exact child traits (0% violation guarantee!)
          const childTraits = this.mutateTraits(tr, sp, rng, cogShift);
          const birthCx = ME.wrapX(Math.floor(a.x));
          const birthCy = ME.clampY(Math.floor(a.y));
          const birthPos = this.findSuitableBirthCell(world, climate, birthCx, birthCy, childTraits, sp, rng, 2);

          // Improvement 1: If no suitable birth cell in radius 2, cancel reproduction WITHOUT consuming parent energy!
          if (birthPos) {
            const canTwin =
              tr.size < 0.26 &&
              (g === G.SMALL || g === G.ZOOPLANKTON || g === G.FISH) &&
              guildNow + 2 <= guildCap &&
              agents.length + newborns.length + 1 < this.maxAgents &&
              rng.next() < 0.35;
            const litterSize = canTwin ? 2 : 1;
            const childEnergy = (a.energy * 0.44) / litterSize;
            a.energy *= 0.50;
            // Improvement 14: Size-coupled reproduction interval (Small ~5-7 ticks, Giants ~38-48 ticks)
            a.reproCooldown = Math.round(5 + Math.pow(tr.size, 1.75) * 24 + (isPurePred ? 4 : 0));

            if (a.lastBirthTick >= 0) {
              sp.birthIntervalSum = (sp.birthIntervalSum || 0) + (this._totalTicks - a.lastBirthTick);
              sp.birthIntervalCount = (sp.birthIntervalCount || 0) + 1;
            }
            a.lastBirthTick = this._totalTicks;

            for (let li = 0; li < litterSize; li++) {
              const lTraits = li === 0 ? childTraits : this.mutateTraits(tr, sp, rng, cogShift);
              const lPos = li === 0 ? birthPos : this.findSuitableBirthCell(world, climate, birthCx, birthCy, lTraits, sp, rng, 2);
              if (lPos) {
                newborns.push({
                  speciesId: a.speciesId,
                  x: lPos.x,
                  y: lPos.y,
                  traits: lTraits,
                  energy: childEnergy,
                  originBaseRegion: a.originBaseRegion,
                });
                guildBorn[g] = (guildBorn[g] || 0) + 1;
              }
            }
          }
        }
      }

      // Add newborns — re-validate cell food/thermal suitability after same-tick grazing so violations are strictly 0!
      for (let i = 0; i < newborns.length; i++) {
        const nb = newborns[i];
        const sp = this.speciesMap.get(nb.speciesId);
        if (!sp) continue;
        let bx = nb.x;
        let by = nb.y;
        const bci = Math.floor(by) * W + (((Math.floor(bx) % W) + W) % W);
        const needsVeg = sp.guild === G.HERB || sp.guild === G.SMALL || (sp.guild === G.GIANT && sp.diet !== 'giant_carn');
        const needsPlk = sp.guild === G.ZOOPLANKTON || sp.guild === G.FISH;
        const stillOk =
          (!needsVeg || world.veg[bci] >= 0.10) &&
          (!needsPlk || world.plankton[bci] >= 0.10) &&
          this.getThermalStress(nb.traits, world.temp[bci], sp) < 0.6;
        if (!stillOk) {
          const retry = this.findSuitableBirthCell(world, climate, ((Math.floor(bx) % W) + W) % W, Math.floor(by), nb.traits, sp, rng, 2);
          if (!retry) continue;
          bx = retry.x;
          by = retry.y;
        }
        const child = this.spawnAgent(nb.speciesId, bx, by, nb.traits, rng, world, false, null, nb.traits);
        if (child) {
          child.energy = nb.energy;
          if (nb.originBaseRegion >= 0) child.originBaseRegion = nb.originBaseRegion;
        }
      }

      // Update Kaiju
      this.stepKaiju(world, climate, year, rng, onEvent);

      // Yearly island carrying capacity bottleneck (Improvement 5)
      if (tickInYear === 0 && year > 0) {
        this.enforceIslandCarryingCapacity(world, climate, year, rng);
      }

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
      this.recomputeSpeciesStats(year, climate, onEvent, this._statTick % 3 === 0, world);

      // Track guild gaps yearly (Improvement 8)
      if (tickInYear === 0) {
        this.updateGuildGaps(year);
      }

      // Check Primordial -> Fish -> Landfall -> Carnivore transitions (twice a year)
      if (tickInYear === 3 || tickInYear === 9) {
        this.checkEvolutionaryTransitions(world, climate, year, rng, onEvent);
      }

      // Check Vacant-Guild Re-evolution every 4 years (Improvement 10)
      if (year >= 40 && year % 4 === 0 && tickInYear === 3) {
        this.checkVacantGuildReevolution(world, climate, year, rng, onEvent);
      }

      // Check Speciation, New Roles, Giants, Emergent Intelligence, Symbiosis (every 8 years in summer)
      if (year >= 24 && year % 8 === 0 && tickInYear === 6) {
        this.checkSpeciationAndRoles(world, climate, year, rng, onEvent);
        this.stepIntelligentStages(year, onEvent);
        this.checkSymbiosisAndDomestication(world, climate, year, rng, onEvent);
      }
    }

    tryMoveAgent(a, dx, dy, stepLen, world, seaLevel, isMarine, canFly) {
      const len = Math.hypot(dx, dy);
      if (len < 0.001) return;
      const W = world ? world.W : ME.GRID_W;
      const H = world ? world.H : ME.GRID_H;
      const ux = (dx / len) * stepLen;
      const uy = (dy / len) * stepLen;

      const nx = ((a.x + ux) % W + W) % W;
      const ny = ME.clamp(a.y + uy, 0.5, H - 1.5);
      if (canFly) {
        a.x = nx;
        a.y = ny;
        a.vx = ux;
        a.vy = uy;
        return;
      }

      const nci = Math.floor(ny) * W + Math.floor(nx);
      const valid = isMarine ? world.elev[nci] < seaLevel : world.elev[nci] >= seaLevel;

      if (valid) {
        a.x = nx;
        a.y = ny;
        a.vx = ux;
        a.vy = uy;
      } else {
        const nxOnly = ((a.x + ux) % W + W) % W;
        const ciX = Math.floor(a.y) * W + Math.floor(nxOnly);
        if (isMarine ? world.elev[ciX] < seaLevel : world.elev[ciX] >= seaLevel) {
          a.x = nxOnly;
          a.vx = ux;
          a.vy = -uy * 0.5;
        } else {
          const nyOnly = ME.clamp(a.y + uy, 0.5, H - 1.5);
          const ciY = Math.floor(nyOnly) * W + Math.floor(a.x);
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
     * Improvements 2c & 3: Compute per-species Niche Competition Pressure, Competitor Centroid
     * (for character displacement), and Rarity Bonus (negative frequency dependence).
     */
    updateNicheAndRarity(world, climate) {
      const extant = this.species.filter((s) => s.count > 0 && s.extinctYear === null);
      const tKeys = ['speed', 'size', 'coldTol', 'heatTol', 'nocturnal', 'defense'];
      const sameNicheGroup = (a, b) => {
        if (a.guild === b.guild) return true;
        const prim = (s) => s.guild === G.HERB || s.guild === G.SMALL || (s.guild === G.GIANT && s.diet !== 'giant_carn');
        if (prim(a) && prim(b)) return true;
        const pred = (s) => s.guild === G.CARN || (s.guild === G.GIANT && s.diet === 'giant_carn');
        if (pred(a) && pred(b)) return true;
        return false;
      };

      for (let i = 0; i < extant.length; i++) {
        const sp = extant[i];
        const mt = sp.meanTraits;
        let guildDistSum = 0;
        let guildPeers = 0;
        let compPressure = 0;
        let wSum = 0;
        const cent = { speed: 0, size: 0, coldTol: 0, heatTol: 0, nocturnal: 0, defense: 0 };

        for (let j = 0; j < extant.length; j++) {
          if (i === j) continue;
          const o = extant[j];
          const omt = o.meanTraits;
          let sq = 0;
          for (let k = 0; k < tKeys.length; k++) {
            const d = (mt[tKeys[k]] || 0.35) - (omt[tKeys[k]] || 0.35);
            sq += d * d;
          }
          const dist = Math.sqrt(sq);

          if (o.guild === sp.guild) {
            guildDistSum += dist;
            guildPeers++;
          }

          if (sameNicheGroup(sp, o)) {
            const tempOv = Math.max(0, 1.0 - Math.abs((sp.meanHabitatTemp || 15) - (o.meanHabitatTemp || 15)) / 14.0);
            const traitOv = Math.max(0, 1.0 - dist / 0.85);
            const abunW = o.count / (sp.count + o.count + 20);
            let ov = tempOv * traitOv * abunW * 1.5;
            if (this.interchangeTimer > 0 && this.invasiveSpeciesIds.has(o.id) !== this.invasiveSpeciesIds.has(sp.id)) {
              ov *= 2.4;
            }
            if (ov > 0.01) {
              compPressure += ov;
              wSum += ov;
              for (let k = 0; k < tKeys.length; k++) {
                cent[tKeys[k]] += (omt[tKeys[k]] || 0.35) * ov;
              }
            }
          }
        }

        sp.nicheCompPressure = Math.min(1.6, compPressure);
        if (wSum > 0.01) {
          for (let k = 0; k < tKeys.length; k++) cent[tKeys[k]] /= wSum;
          sp.competitorCentroid = cent;
        } else {
          sp.competitorCentroid = null;
        }

        if (guildPeers > 0) {
          const meanDist = guildDistSum / guildPeers;
          sp.rarityBonus = 1.0 + Math.min(0.10, meanDist * 0.22);
        } else {
          sp.rarityBonus = 1.04;
        }
      }
    }

    /**
     * Improvement 5: Strict area-coupled carrying capacity bottleneck on small islands (<= 80 cells).
     * Excess biomass is culled largest-first with death cause 'island_cap', driving insular dwarfism.
     */
    enforceIslandCarryingCapacity(world, climate, year, rng) {
      const W = world.W;
      const H = world.H;
      const byIsland = new Map();

      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        if (!a.alive || ME.isMarineGuild(a.guild) || a.guild === G.FLYING) continue;
        const cx = ((Math.floor(a.x) % W) + W) % W;
        const cy = ME.clamp(Math.floor(a.y), 0, H - 1);
        const rid = world.regionId[cy * W + cx];
        if (rid < 0) continue;
        const rsz = world.regionSizes[rid] || 999;
        if (rsz < 2 || rsz > 80) continue;
        let arr = byIsland.get(rid);
        if (!arr) {
          arr = { size: rsz, agents: [] };
          byIsland.set(rid, arr);
        }
        arr.agents.push(a);
      }

      for (const [, isl] of byIsland.entries()) {
        // Strict dwarfism filter on small islands (<= 60 cells): large individuals (> 0.52) suffer severe scarcity
        if (isl.size <= 60) {
          for (let k = 0; k < isl.agents.length; k++) {
            const a = isl.agents[k];
            if (a.alive && a.traits.size > 0.52) {
              a.energy -= 36 * (a.traits.size - 0.35);
              if (a.energy <= 0 || a.traits.size > 0.65) {
                a.alive = false;
                this.recordDeath(a.speciesId, 'island_cap', a);
              }
            }
          }
        }
        const aliveList = isl.agents.filter((a) => a.alive);
        const cap = Math.max(4, Math.floor(isl.size * 0.44));
        let load = 0;
        for (let k = 0; k < aliveList.length; k++) {
          const a = aliveList[k];
          load += 0.55 + a.traits.size * 2.4;
        }
        if (load <= cap) continue;

        // Sort largest & lowest-energy individuals first so large morphs are culled unless they dwarf!
        aliveList.sort((x, y) => (y.traits.size * 2.4 - y.energy * 0.008) - (x.traits.size * 2.4 - x.energy * 0.008));
        for (let k = 0; k < aliveList.length && load > cap; k++) {
          const a = aliveList[k];
          load -= 0.55 + a.traits.size * 2.4;
          a.alive = false;
          this.recordDeath(a.speciesId, 'island_cap', a);
        }
      }
    }

    /**
     * Improvement 5 & 13: Great American Interchange triggered when two continents collide!
     * Transfers a wave of terrestrial fauna across the suture into the opposite continent,
     * marks invaders, amplifies niche competition, and logs 'interchange' to Chronicle.
     */
    triggerBioticInterchange(world, climate, collisionPayload, year, rng, onEvent) {
      if (!collisionPayload || this.milestones.landfall === null) return;
      const W = world.W;
      const H = world.H;
      const midX = collisionPayload.x;
      const midY = collisionPayload.y;
      const centers = collisionPayload.plateCenters || [
        { x: ME.wrapX(midX - 10), y: midY },
        { x: ME.wrapX(midX + 10), y: midY },
      ];
      const cA = centers[0];
      const cB = centers[1];

      const wrapDx = (x1, x2) => {
        let d = x1 - x2;
        if (d > W * 0.5) d -= W;
        if (d < -W * 0.5) d += W;
        return d;
      };

      const sideA = [];
      const sideB = [];
      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        if (!a.alive || ME.isMarineGuild(a.guild) || a.guild === G.FLYING) continue;
        const dA = Math.hypot(wrapDx(a.x, cA.x), a.y - cA.y);
        const dB = Math.hypot(wrapDx(a.x, cB.x), a.y - cB.y);
        if (dA < dB && dA < 28) sideA.push(a);
        else if (dB <= dA && dB < 28) sideB.push(a);
      }

      const affectedSpecies = new Set();
      let moved = 0;
      const transferWave = (src, destCenter) => {
        const waveN = Math.min(28, Math.max(4, Math.floor(src.length * 0.22)));
        for (let k = 0; k < waveN && src.length > 0; k++) {
          const ag = src[Math.floor(rng.next() * src.length)];
          const sp = this.speciesMap.get(ag.speciesId);
          if (!sp) continue;
          const tx = ME.wrapX(Math.round(destCenter.x + rng.range(-6, 6)));
          const ty = ME.clamp(Math.round(destCenter.y + rng.range(-6, 6)), 2, H - 3);
          const pos = this.findSuitableBirthCell(world, climate, tx, ty, ag.traits, sp, rng, 5);
          if (pos) {
            ag.x = pos.x;
            ag.y = pos.y;
            ag.originBaseRegion = world.baseRegionId[Math.floor(pos.y) * W + Math.floor(pos.x)];
            this.invasiveSpeciesIds.add(sp.id);
            affectedSpecies.add(sp.name);
            moved++;
          }
        }
      };

      transferWave(sideA, cB);
      transferWave(sideB, cA);

      this.interchangeTimer = 65;
      this.updateNicheAndRarity(world, climate);

      const rec = {
        year,
        x: midX,
        y: midY,
        plates: collisionPayload.plates || ['大陸A', '大陸B'],
        moved,
        affectedSpecies: Array.from(affectedSpecies).slice(0, 6),
      };
      this.interchangeEvents.push(rec);
      if (onEvent) onEvent('interchange', rec);
    }

    /**
     * Improvement 10: Vacant-Guild Re-Evolution Guarantee.
     * Prevents multi-century guild gaps by strongly boosting re-evolution into any unlocked vacant guild.
     */
    checkVacantGuildReevolution(world, climate, year, rng, onEvent) {
      const extantByGuild = {};
      for (const g of ME.GUILD_ORDER) extantByGuild[g] = 0;
      for (const sp of this.species) {
        if (sp.count > 0 && sp.extinctYear === null) {
          extantByGuild[sp.guild] = (extantByGuild[sp.guild] || 0) + 1;
        }
      }

      const parentPriority = {
        zooplankton: [G.FISH],
        fish: [G.ZOOPLANKTON, G.MPRED],
        mpred: [G.FISH],
        herb: [G.SMALL, G.FLYING, G.FISH],
        carn: [G.HERB, G.SCAVENGER, G.SMALL],
        small: [G.HERB, G.FLYING],
        flying: [G.SMALL, G.HERB],
        scavenger: [G.CARN, G.HERB, G.SMALL],
        giant: [G.HERB, G.CARN],
        intelligent: [G.HERB, G.SMALL, G.CARN],
      };

      const W = world.W;
      const H = world.H;
      const seaLevel = climate.seaLevel;

      for (const g of ME.GUILD_ORDER) {
        if (!this._guildUnlocked[g]) continue;
        if (extantByGuild[g] > 0) continue;
        const openY = this._guildGapOpen[g];
        if (openY === null || openY === undefined) continue;
        const gapDur = year - openY;
        if (gapDur < 10) continue;

        // Respect world-age, transition order, & climate gates!
        if (g === G.GIANT) {
          if (ME.worldAgeYears(year) < ME.WORLD_AGE_GIANT_GATE || climate.iceAgeActive || climate.meanTemp < 11.5) continue;
          if (gapDur < 24) continue;
        }
        if (g === G.INTELLIGENT) {
          if (ME.worldAgeYears(year) < ME.WORLD_AGE_INTELLIGENCE_GATE || this.milestones.giantFirst === null) continue;
          if (gapDur < 36) continue; // Allow real Stage 1 extinction gaps before re-awakening!
        }

        const pGuilds = parentPriority[g] || [];
        let parentSp = null;
        for (const pg of pGuilds) {
          const candidates = this.species
            .filter((s) => s.guild === pg && s.count >= 12 && s.extinctYear === null)
            .sort((a, b) =>
              g === G.INTELLIGENT
                ? ((b.meanTraits.encephalization || 0) + (b.meanTraits.dexterity || 0)) -
                  ((a.meanTraits.encephalization || 0) + (a.meanTraits.dexterity || 0))
                : b.count - a.count
            );
          if (candidates.length > 0) {
            parentSp = candidates[0];
            break;
          }
        }
        if (!parentSp) continue;

        let parentAgents = this.agents.filter((a) => a.alive && a.speciesId === parentSp.id);
        if (g === G.GIANT) {
          // Giants must only re-evolve on lush, warm, continental cells (never deserts/small islands!)
          parentAgents = parentAgents.filter((a) => {
            const cx = ((Math.floor(a.x) % W) + W) % W;
            const cy = ME.clamp(Math.floor(a.y), 0, H - 1);
            const ci = cy * W + cx;
            const rid = world.regionId[ci];
            return rid >= 0 && (world.regionSizes[rid] || 0) > 85 && world.veg[ci] >= 0.16 && world.temp[ci] >= 11;
          });
        }
        if (parentAgents.length < 8) continue;

        const anchor = parentAgents[Math.floor(rng.next() * parentAgents.length)];
        const acx = ME.wrapX(Math.floor(anchor.x));
        const acy = ME.clampY(Math.floor(anchor.y));
        const aci = acy * W + acx;
        const isMarineTarget = ME.isMarineGuild(g);
        const biome = this.classifyBiomeTag(world, climate, aci, isMarineTarget);
        const meanTemp = world.temp[aci];
        const loc = world.getLocationNameForGuild(acx, acy, isMarineTarget);

        const baseT = Object.assign({}, parentSp.meanTraits);
        if (g === G.GIANT) {
          baseT.size = 1.22;
          baseT.speed = ME.clamp(baseT.speed * 0.85, 0.30, 0.56);
        } else if (g === G.SMALL) {
          baseT.size = Math.min(baseT.size, 0.26);
        } else if (g === G.FLYING) {
          baseT.speed = Math.max(baseT.speed, 0.64);
          baseT.size = Math.min(baseT.size, 0.34);
        } else if (g === G.CARN || g === G.MPRED) {
          baseT.speed = Math.max(baseT.speed, 0.56);
          baseT.size = Math.max(baseT.size, 0.52);
        } else if (g === G.INTELLIGENT) {
          baseT.sociality = Math.max(baseT.sociality || 0.5, 0.72);
          baseT.encephalization = Math.max(baseT.encephalization || 0.3, 0.36);
          baseT.dexterity = Math.max(baseT.dexterity || 0.3, 0.34);
          baseT.size = ME.clamp(baseT.size, 0.42, 0.64);
        } else if (g === G.ZOOPLANKTON) {
          baseT.size = 0.18;
          baseT.speed = 0.24;
        }

        const targetDiet =
          g === G.ZOOPLANKTON || g === G.FISH ? 'plankton' :
          g === G.MPRED || g === G.CARN ? 'meat' :
          g === G.SCAVENGER ? 'carrion' :
          g === G.FLYING || g === G.INTELLIGENT ? 'omnivore' :
          g === G.GIANT ? (parentSp.guild === G.CARN ? 'giant_carn' : 'giant_herb') :
          'grazer';

        const newSp = this.registerNewSpecies({
          parent: parentSp,
          guild: g,
          diet: targetDiet,
          biome,
          meanTemp,
          locationName: loc,
          reg: isMarineTarget ? -1 : world.regionId[aci],
          year,
          traits: baseT,
          roleReason: '空きニッチ再進化',
        });

        // Convert up to 16 suitable parent individuals (or spawn on valid cells)
        const founderCount = g === G.INTELLIGENT ? 14 : Math.min(18, Math.floor(parentAgents.length * 0.45));
        let placed = 0;
        for (let k = 0; k < parentAgents.length && placed < founderCount; k++) {
          const m = parentAgents[k];
          const mcx = ME.wrapX(Math.floor(m.x));
          const mcy = ME.clampY(Math.floor(m.y));
          const pos = this.findSuitableBirthCell(world, climate, mcx, mcy, baseT, newSp, rng, 4);
          if (!pos) continue;
          m.speciesId = newSp.id;
          m.guild = g;
          m.x = pos.x;
          m.y = pos.y;
          m.traits = Object.assign({}, baseT);
          m.energy = g === G.GIANT ? 170 : 80;
          if (g === G.GIANT) m.maxAge = 36;
          if (g === G.INTELLIGENT) m.maxAge = 26;
          placed++;
        }
        if (placed === 0) {
          // Roll back unused species if no suitable cell existed
          this.species.pop();
          this.speciesMap.delete(newSp.id);
          continue;
        }

        if (onEvent) {
          onEvent('speciation', {
            year,
            parentId: parentSp.id,
            parentName: parentSp.name,
            speciesId: newSp.id,
            speciesName: newSp.name,
            guild: g,
            biome,
            reason: '空きニッチ再進化',
            location: loc,
            count: placed,
            x: acx,
            y: acy,
          });
        }
        break; // At most 1 vacant-guild re-evolution per 4-year check
      }
    }

    /**
     * Improvement 11: Mutualism (herb/giant_herb x small/flying) & Domestication (Stage 3 intelligent x herb).
     */
    checkSymbiosisAndDomestication(world, climate, year, rng, onEvent) {
      const W = world.W;
      const H = world.H;
      // Map extant terrestrial species -> set of regions they occupy
      const spRegions = new Map();
      const spLoc = new Map();
      for (let i = 0; i < this.agents.length; i += 2) {
        const a = this.agents[i];
        if (!a.alive || ME.isMarineGuild(a.guild)) continue;
        const cx = ((Math.floor(a.x) % W) + W) % W;
        const cy = ME.clamp(Math.floor(a.y), 0, H - 1);
        const rid = world.regionId[cy * W + cx];
        if (rid < 0) continue;
        let set = spRegions.get(a.speciesId);
        if (!set) {
          set = new Set();
          spRegions.set(a.speciesId, set);
          spLoc.set(a.speciesId, { x: cx, y: cy });
        }
        set.add(rid);
      }

      const sharesRegion = (idA, idB) => {
        const sA = spRegions.get(idA);
        const sB = spRegions.get(idB);
        if (!sA || !sB) return false;
        for (const r of sA) if (sB.has(r)) return true;
        return false;
      };

      // 1. Mutualism: small/flying + herb/giant_herb
      const helpers = this.species.filter(
        (s) => s.extinctYear === null && s.count >= 16 && !s.mutualismWith && (s.guild === G.SMALL || s.guild === G.FLYING)
      );
      const hosts = this.species.filter(
        (s) =>
          s.extinctYear === null &&
          s.count >= 18 &&
          !s.mutualismWith &&
          (s.guild === G.HERB || (s.guild === G.GIANT && s.diet !== 'giant_carn'))
      );
      if (helpers.length > 0 && hosts.length > 0 && rng.next() < 0.22) {
        for (const h of hosts) {
          const partner = helpers.find((p) => sharesRegion(h.id, p.id));
          if (partner) {
            h.mutualismWith = partner.id;
            partner.mutualismWith = h.id;
            const pt = spLoc.get(h.id) || { x: Math.floor(W / 2), y: Math.floor(H / 2) };
            const loc = world.getLocationNameForGuild(pt.x, pt.y, false);
            this.mutualismPairs.push({ year, hostId: h.id, hostName: h.name, partnerId: partner.id, partnerName: partner.name, location: loc });
            if (onEvent) {
              onEvent('mutualism', { year, hostName: h.name, partnerName: partner.name, location: loc, x: pt.x, y: pt.y });
            }
            break;
          }
        }
      }

      // 2. Domestication: Stage 3 intelligent + non-giant herbivore (size < 0.72)
      const stage3Intels = this.species.filter(
        (s) => s.guild === G.INTELLIGENT && s.extinctYear === null && s.techStage >= 3 && s.count >= 22 && !s.domesticatedSpecies
      );
      const domHerbs = this.species.filter(
        (s) => s.guild === G.HERB && s.extinctYear === null && s.count >= 16 && !s.domesticatedBy && (s.meanTraits.size || 0.5) < 0.72
      );
      if (stage3Intels.length > 0 && domHerbs.length > 0 && rng.next() < 0.35) {
        for (const intel of stage3Intels) {
          const herb = domHerbs.find((h) => sharesRegion(intel.id, h.id)) || domHerbs[0];
          if (herb) {
            intel.domesticatedSpecies = herb.id;
            herb.domesticatedBy = intel.id;
            const pt = spLoc.get(intel.id) || { x: Math.floor(W / 2), y: Math.floor(H / 2) };
            const loc = world.getLocationNameForGuild(pt.x, pt.y, false);
            this.domesticationPairs.push({ year, intelId: intel.id, intelName: intel.name, herbId: herb.id, herbName: herb.name, location: loc });
            if (onEvent) {
              onEvent('domestication', { year, intelName: intel.name, herbName: herb.name, location: loc, x: pt.x, y: pt.y });
            }
            break;
          }
        }
      }
    }

    /**
     * Improvement 8: Fine-grained extinction cause attribution across all standardized death causes!
     */
    resolveExtinctionCause(sp, year, climate) {
      const dc = sp.deathCauses || {};
      const keys = [
        'overhunting',
        'conflict',
        'invasive',
        'island_cap',
        'parent_comp',
        'competition',
        'epidemic',
        'predation',
        'thermal',
        'disaster',
        'starvation',
      ];
      const entries = keys.map((k) => ({ k, v: dc[k] || 0 }));
      entries.sort((a, b) => b.v - a.v);

      const top = entries[0];
      const second = entries[1];
      const recentDis = year - this.recentDisasterCause.year <= 14;

      if (top.v === 0 || (second && Math.abs(top.v - second.v) < 0.45 && top.k === 'starvation')) {
        if (climate && climate.iceAgeActive) return '寒冷死・氷河期';
        if (climate && climate.meanTemp >= 18.0) return '高温死・温暖化';
        if (recentDis) return this.recentDisasterCause.cause;
      }

      if (top.k === 'overhunting') return ME.DEATH_CAUSE_DEFINITIONS.overhunting;
      if (top.k === 'conflict') return ME.DEATH_CAUSE_DEFINITIONS.conflict;
      if (top.k === 'invasive') return ME.DEATH_CAUSE_DEFINITIONS.invasive;
      if (top.k === 'island_cap') return ME.DEATH_CAUSE_DEFINITIONS.island_cap;
      if (top.k === 'parent_comp') return ME.DEATH_CAUSE_DEFINITIONS.parent_comp;
      if (top.k === 'competition') return ME.DEATH_CAUSE_DEFINITIONS.competition;
      if (top.k === 'thermal') {
        if (climate && (climate.iceAgeActive || climate.meanTemp < 9)) return '寒冷死・氷河期';
        if (climate && climate.meanTemp >= 17.5) return '高温死・温暖化';
        return ME.DEATH_CAUSE_DEFINITIONS.thermal;
      }
      if (top.k === 'predation') return ME.DEATH_CAUSE_DEFINITIONS.predation;
      if (top.k === 'epidemic') return ME.DEATH_CAUSE_DEFINITIONS.epidemic;
      if (top.k === 'disaster') return recentDis ? this.recentDisasterCause.cause : ME.DEATH_CAUSE_DEFINITIONS.disaster;
      if (top.k === 'starvation') return ME.DEATH_CAUSE_DEFINITIONS.starvation;
      return '個体群衰退・自然淘汰';
    }

    recomputeSpeciesStats(year, climate, onEvent, fullTraits = true, world = null) {
      const gc = this._guildCounts;
      for (let i = 0; i < ME.GUILD_ORDER.length; i++) gc[ME.GUILD_ORDER[i]] = 0;

      const species = this.species;
      for (let i = 0; i < species.length; i++) {
        const sp = species[i];
        sp._c = 0;
        if (fullTraits) {
          sp._sp = 0; sp._sz = 0; sp._ct = 0; sp._ht = 0; sp._nc = 0; sp._so = 0;
          sp._df = 0; sp._en = 0; sp._dx = 0; sp._tm = 0; sp._ref = 0;
        }
      }

      const agents = this.agents;
      const spMap = this.speciesMap;
      const W = world ? world.W : ME.GRID_W;
      const H = world ? world.H : ME.GRID_H;
      const seaLevel = climate ? climate.seaLevel : 0;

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
          sp._df += a.traits.defense !== undefined ? a.traits.defense : 0.32;
          sp._en += a.traits.encephalization !== undefined ? a.traits.encephalization : 0.16;
          sp._dx += a.traits.dexterity !== undefined ? a.traits.dexterity : 0.16;
          if (world) {
            const cx = ((Math.floor(a.x) % W) + W) % W;
            const cy = a.y < 0 ? 0 : a.y >= H ? H - 1 : Math.floor(a.y);
            const ci = cy * W + cx;
            sp._tm += world.temp[ci];
            const inRefugia = ME.isMarineGuild(sp.guild)
              ? world.elev[ci] < seaLevel - 0.34 || (world.marineRegionId && world.marineRegionId[ci] > 0)
              : world.regionId[ci] >= 0 && (world.regionSizes[world.regionId[ci]] || 999) <= 80;
            if (inRefugia) sp._ref++;
          }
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
            sp.meanTraits.defense = sp._df / c;
            sp.meanTraits.encephalization = sp._en / c;
            sp.meanTraits.dexterity = sp._dx / c;
            if (world) {
              sp.meanHabitatTemp = sp._tm / c;
              // Improvement 10: Relic refugia designation for ancient small populations in deep sea / islands
              const spAge = year - (sp.originYear || 0);
              sp.isRelic = spAge >= 550 && spAge < 1700 && c <= 14 && sp._ref >= c * 0.5;
            }
            if (sp.deathCauses) {
              for (const k of Object.keys(sp.deathCauses)) {
                sp.deathCauses[k] *= 0.88;
              }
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
          // Clear symbiosis/domestication links if partner went extinct
          if (sp.mutualismWith) {
            const p = this.speciesMap.get(sp.mutualismWith);
            if (p && p.mutualismWith === sp.id) p.mutualismWith = null;
            sp.mutualismWith = null;
          }
          if (sp.domesticatedSpecies) {
            const h = this.speciesMap.get(sp.domesticatedSpecies);
            if (h && h.domesticatedBy === sp.id) h.domesticatedBy = null;
            sp.domesticatedSpecies = null;
          }
          if (sp.domesticatedBy) {
            const kSp = this.speciesMap.get(sp.domesticatedBy);
            if (kSp && kSp.domesticatedSpecies === sp.id) kSp.domesticatedSpecies = null;
            sp.domesticatedBy = null;
          }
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

      // 1. Primordial Fish emergence from Zooplankton
      if (this.milestones.fishYear === null && this._guildCounts[G.FISH] === 0) {
        const zpAgents = this.agents.filter((a) => a.alive && a.guild === G.ZOOPLANKTON);
        if (zpAgents.length >= 260) {
          const candidates = zpAgents.filter((a) => a.traits.size >= 0.28 && a.traits.speed >= 0.32);
          if (candidates.length >= 18) {
            const parentSp = this.speciesMap.get(candidates[0].speciesId) || this.species[0];
            const founders = candidates.slice(0, Math.min(28, candidates.length));
            let sx = 0, sy = 0, st = 0;
            for (const f of founders) {
              sx += f.x;
              sy += f.y;
              const ci = ME.clampY(Math.floor(f.y)) * W + ME.wrapX(Math.floor(f.x));
              st += world.temp[ci];
            }
            const fx = Math.round(sx / founders.length);
            const fy = Math.round(sy / founders.length);
            const loc = world.getOceanSectorName(fx, fy);
            const fishSp = this.registerNewSpecies({
              parent: parentSp,
              guild: G.FISH,
              diet: 'plankton',
              name: '原始無顎魚',
              color: '#72b0b8',
              biome: world.getMarineZone(ME.clampY(fy) * W + ME.wrapX(fx), seaLevel),
              meanTemp: st / founders.length,
              locationName: loc,
              reg: -1,
              year,
              traits: {
                speed: 0.50, size: 0.38, coldTol: 0.48, heatTol: 0.50,
                nocturnal: 0.30, sociality: 0.50, defense: 0.28, encephalization: 0.14, dexterity: 0.12,
              },
            });
            for (const f of founders) {
              f.speciesId = fishSp.id;
              f.guild = G.FISH;
              f.traits.size = ME.clamp(f.traits.size + 0.10, 0.34, 0.55);
              f.traits.speed = ME.clamp(f.traits.speed + 0.12, 0.42, 0.65);
              f.maxAge = 10.5;
            }
            this.milestones.fishYear = year;
            this.triggerRadiationBoost(30);
            if (onEvent) {
              onEvent('era_fish', {
                year,
                ancestorName: parentSp.name,
                speciesName: fishSp.name,
                x: fx,
                y: fy,
                location: loc,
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
          const founders = bigFish.slice(0, Math.min(22, bigFish.length));
          let sx = 0, sy = 0, st = 0;
          for (const f of founders) {
            sx += f.x;
            sy += f.y;
            const ci = ME.clampY(Math.floor(f.y)) * W + ME.wrapX(Math.floor(f.x));
            st += world.temp[ci];
          }
          const fx = Math.round(sx / founders.length);
          const fy = Math.round(sy / founders.length);
          const loc = world.getOceanSectorName(fx, fy);
          const mpredSp = this.registerNewSpecies({
            parent: parentSp,
            guild: G.MPRED,
            diet: 'meat',
            name: '原始甲冑捕食魚',
            color: '#d48b45',
            biome: world.getMarineZone(ME.clampY(fy) * W + ME.wrapX(fx), seaLevel),
            meanTemp: st / founders.length,
            locationName: loc,
            reg: -1,
            year,
            traits: {
              speed: 0.60, size: 0.64, coldTol: 0.48, heatTol: 0.50,
              nocturnal: 0.48, sociality: 0.35, defense: 0.40, encephalization: 0.18, dexterity: 0.14,
            },
          });
          for (const f of founders) {
            f.speciesId = mpredSp.id;
            f.guild = G.MPRED;
            f.traits.size = ME.clamp(f.traits.size + 0.16, 0.56, 0.78);
            f.traits.speed = ME.clamp(f.traits.speed + 0.08, 0.52, 0.72);
            f.energy = 75;
            f.maxAge = 14;
          }
          this.milestones.mpredYear = year;
          this.triggerRadiationBoost(30);
          if (onEvent) {
            onEvent('mpred_emerged', {
              year,
              ancestorName: parentSp.name,
              speciesName: mpredSp.name,
              x: fx,
              y: fy,
              location: loc,
            });
          }
        }
      }

      // 3. Animal Landfall: coastal/shallow fish evolve into terrestrial herbivore ONLY after land plants are established!
      const vegMinCells = Math.round(75 * (world.N / 6144));
      if (
        this.milestones.landfall === null &&
        climate.landPlantStage >= 1 &&
        world.vegetatedLandCount >= vegMinCells &&
        this._guildCounts[G.FISH] >= 80
      ) {
        const coastalFish = [];
        for (let i = 0; i < this.agents.length; i++) {
          const a = this.agents[i];
          if (!a.alive || a.guild !== G.FISH) continue;
          const cx = ME.wrapX(Math.floor(a.x));
          const cy = ME.clampY(Math.floor(a.y));
          if (world.elev[cy * W + cx] < seaLevel - 0.18) continue;
          let landCell = null;
          for (let dy = -2; dy <= 2 && !landCell; dy++) {
            const ny = cy + dy;
            if (ny < 2 || ny >= H - 2) continue;
            for (let dx = -2; dx <= 2; dx++) {
              const nx = ME.wrapX(cx + dx);
              const ni = ny * W + nx;
              if (world.elev[ni] >= seaLevel && world.veg[ni] >= 0.16) {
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
          const landTemp = world.temp[anchor.land.i];

          const herbTraits = {
            speed: 0.46, size: 0.46,
            coldTol: landTemp < 10 ? 0.62 : 0.46,
            heatTol: landTemp > 22 ? 0.64 : 0.50,
            nocturnal: 0.28, sociality: 0.50, defense: 0.30, encephalization: 0.18, dexterity: 0.18,
          };

          const herbSp = this.registerNewSpecies({
            parent: parentSp,
            guild: G.HERB,
            diet: 'grazer',
            name: '上陸両生草食種',
            color: '#d9c98e',
            biome: this.classifyBiomeTag(world, climate, anchor.land.i, false),
            meanTemp: landTemp,
            locationName: locName,
            reg: landReg,
            year,
            traits: herbTraits,
          });

          const count = Math.min(26, coastalFish.length);
          for (let k = 0; k < count; k++) {
            const item = coastalFish[k];
            const f = item.agent;
            const pos = this.findSuitableBirthCell(world, climate, anchor.land.x, anchor.land.y, herbTraits, herbSp, rng, 3);
            f.speciesId = herbSp.id;
            f.guild = G.HERB;
            f.x = pos ? pos.x : anchor.land.x + 0.5;
            f.y = pos ? pos.y : anchor.land.y + 0.5;
            f.traits = Object.assign({}, herbTraits);
            f.originBaseRegion = landReg;
            f.energy = 74;
            f.maxAge = 14;
          }
          for (let k = count; k < 26; k++) {
            this.spawnAgent(herbSp.id, anchor.land.x + 0.5, anchor.land.y + 0.5, herbTraits, rng, world, false, climate);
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
          const founders = agile.slice(0, Math.min(22, agile.length));
          let sx = 0, sy = 0, st = 0;
          for (const f of founders) {
            sx += f.x;
            sy += f.y;
            const ci = ME.clampY(Math.floor(f.y)) * W + ME.wrapX(Math.floor(f.x));
            st += world.temp[ci];
          }
          const fx = Math.round(sx / founders.length);
          const fy = Math.round(sy / founders.length);
          const loc = world.getLocationNameForGuild(fx, fy, false);
          const carnSp = this.registerNewSpecies({
            parent: parentSp,
            guild: G.CARN,
            diet: 'meat',
            name: '原始陸上捕食獣',
            color: '#c95c48',
            biome: this.classifyBiomeTag(world, climate, ME.clampY(fy) * W + ME.wrapX(fx), false),
            meanTemp: st / founders.length,
            locationName: loc,
            reg: parentSp.originBaseRegion,
            year,
            traits: {
              speed: 0.58, size: 0.54, coldTol: 0.46, heatTol: 0.50,
              nocturnal: 0.44, sociality: 0.42, defense: 0.36, encephalization: 0.20, dexterity: 0.18,
            },
          });
          for (const f of founders) {
            f.speciesId = carnSp.id;
            f.guild = G.CARN;
            f.traits.speed = ME.clamp(f.traits.speed + 0.10, 0.52, 0.72);
            f.traits.size = ME.clamp(f.traits.size + 0.08, 0.48, 0.68);
            f.energy = 78;
          }
          this.milestones.carnYear = year;
          this.triggerRadiationBoost(45);
          if (onEvent) {
            onEvent('era_terrestrial', {
              year,
              ancestorName: parentSp.name,
              speciesName: carnSp.name,
              x: fx,
              y: fy,
              location: loc,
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
        // Improvement 12: Ocean subdivision into shallow_sea, pelagic, deep_sea, polar_sea
        return world.getMarineZone ? world.getMarineZone(ci, climate.seaLevel) : (t < 4 ? 'polar_sea' : world.elev[ci] < -0.34 ? 'deep_sea' : 'pelagic');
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
     * Speciation, Role Differentiation, Giants, Emergent Intelligence (Improvements 1, 2c, 3, 4, 9, 12, 13)
     */
    checkSpeciationAndRoles(world, climate, year, rng, onEvent) {
      const extantCount = this.species.filter((s) => s.count > 0 && s.extinctYear === null).length;
      const extantCap = ME.getExtantSpeciesCap(world.N);
      const areaScale = Math.pow(world.N / 6144, 0.35);
      const W = world.W;
      const H = world.H;
      const groups = new Map();
      const radMult = this.radiationBoostYears > 0 ? 1.75 : 1.0;

      // Climate suitability for giant evolution (Fix A preserved)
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

      const extantByGuild = {};
      for (const s of this.species) {
        if (s.count > 0 && s.extinctYear === null) extantByGuild[s.guild] = (extantByGuild[s.guild] || 0) + 1;
      }

      // Partition agents by (speciesId, region/marineBasin, biome)
      for (let i = 0; i < this.agents.length; i++) {
        const a = this.agents[i];
        if (!a.alive) continue;
        const sp = this.speciesMap.get(a.speciesId);
        if (!sp || sp.count < 20) continue;

        const isMarine = ME.isMarineGuild(sp.guild);
        const cx = ((Math.floor(a.x) % W) + W) % W;
        const cy = ME.clamp(Math.floor(a.y), 0, H - 1);
        const ci = cy * W + cx;

        let reg;
        let regSz = 999;
        let isInlandSea = false;
        if (isMarine) {
          const mrid = world.marineRegionId ? world.marineRegionId[ci] : 0;
          if (mrid > 0) {
            reg = 500 + mrid; // Isolated inland sea / ancient lake!
            regSz = (world.marineRegionSizes && world.marineRegionSizes[mrid]) || 40;
            isInlandSea = true;
          } else {
            // Subdivide open ocean by lat band (3) x hemisphere (2) for richer marine allopatric radiation
            const latBand = cy < H * 0.33 ? 0 : cy > H * 0.67 ? 2 : 1;
            const hemi = cx < W * 0.5 ? 0 : 1;
            reg = 100 + latBand * 2 + hemi;
          }
        } else {
          reg = world.regionId[ci];
          regSz = reg >= 0 ? (world.regionSizes[reg] || 0) : 999;
        }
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
            isInlandSea,
            biome,
            isMarine,
            members: [],
            sSpeed: 0, sSize: 0, sCold: 0, sHeat: 0, sNoc: 0, sSoc: 0,
            sDef: 0, sEnc: 0, sDex: 0,
            sTemp: 0, sVeg: 0, sCar: 0,
            sampleX: cx, sampleY: cy,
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
        grp.sDef += a.traits.defense !== undefined ? a.traits.defense : 0.32;
        grp.sEnc += a.traits.encephalization !== undefined ? a.traits.encephalization : 0.16;
        grp.sDex += a.traits.dexterity !== undefined ? a.traits.dexterity : 0.16;
        grp.sTemp += world.temp[ci];
        grp.sVeg += world.veg[ci];
        grp.sCar += world.carrion[ci];
      }

      const regionPrey = new Map();
      for (const g2 of groups.values()) {
        if (g2.isMarine) continue;
        if (g2.sp.guild === G.HERB || g2.sp.guild === G.SMALL || g2.sp.guild === G.GIANT) {
          regionPrey.set(g2.reg, (regionPrey.get(g2.reg) || 0) + g2.members.length);
        }
      }
      this._regionPrey = regionPrey;

      // Dedicated marine fish radiation slot + terrestrial speciation slot so fish diversifies richly (#1 cumulative!)
      const largeMap = world.N > 6144;
      const fishSpecLimit = largeMap ? Math.max(2, Math.round(2 * areaScale)) : 2;
      const otherSpecLimit = largeMap ? Math.max(1, Math.round(1.8 * areaScale)) : 1;
      let fishSpecThisCheck = 0;
      let otherSpecThisCheck = 0;

      for (const [key, grp] of groups.entries()) {
        const sp = grp.sp;
        const isFishGrp = sp.guild === G.FISH;
        if (isFishGrp && fishSpecThisCheck >= fishSpecLimit) continue;
        if (!isFishGrp && otherSpecThisCheck >= otherSpecLimit) continue;
        const n = grp.members.length;
        const isSmallIsland = !grp.isMarine && grp.regSz >= 4 && grp.regSz <= 75;
        const isInlandSea = grp.isMarine && grp.isInlandSea;
        const isIsolatedHotspot = isSmallIsland || isInlandSea;
        const minGroupSize = isIsolatedHotspot ? 6 : (isFishGrp ? 10 : 15);
        if (n < minGroupSize || (!isIsolatedHotspot && n > sp.count * 0.82)) {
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
          defense: grp.sDef / n,
          encephalization: grp.sEnc / n,
          dexterity: grp.sDex / n,
        };
        const meanTemp = grp.sTemp / n;
        const meanVeg = grp.sVeg / n;
        const meanCar = grp.sCar / n;

        // Track Giant evolutionary pressure (Fix A preserved)
        if (!grp.isMarine && !isSmallIsland && (sp.guild === G.HERB || sp.guild === G.CARN)) {
          const cs = this._giantClimateScore || 0;
          const regionVeg = grp.reg >= 0 ? (this._regionVegMean.get(grp.reg) || 0) : 0;
          const foodRich =
            sp.guild === G.HERB
              ? regionVeg >= 0.10
              : this._guildCounts[G.HERB] + this._guildCounts[G.GIANT] + this._guildCounts[G.SMALL] >= 80 ||
                (this._regionPrey.get(grp.reg) || 0) >= 32;
          let topQSize = 0;
          if (n >= 4) {
            const sizes = grp.members.map((m) => m.traits.size).sort((x, y) => y - x);
            const qn = Math.max(1, Math.floor(n / 4));
            let qSum = 0;
            for (let qi = 0; qi < qn; qi++) qSum += sizes[qi];
            topQSize = qSum / qn;
          }
          if (cs >= 0.42 && foodRich && n >= 10 && sp.count >= 35) {
            const gain = cs * (1.15 + Math.max(0, topQSize - 0.22) * 4.2);
            this.giantPressure[sp.id] = (this.giantPressure[sp.id] || 0) + gain;
          } else {
            const drain = 0.30 + Math.max(0, 0.42 - cs) * 2.0;
            this.giantPressure[sp.id] = Math.max(0, (this.giantPressure[sp.id] || 0) - drain);
          }
        }

        // 1. Check Giant Species emergence (World Age >= 4.0e9 gate preserved; emerges reliably before 4.4e9 intelligence!)
        if (
          !grp.isMarine &&
          !isSmallIsland &&
          (sp.guild === G.HERB || sp.guild === G.CARN) &&
          (extantByGuild[G.GIANT] || 0) < 3 &&
          this._guildCounts[G.GIANT] < 75 &&
          (this.giantPressure[sp.id] || 0) >= 5.0 &&
          ME.worldAgeYears(year) >= ME.WORLD_AGE_GIANT_GATE &&
          (this._giantClimateScore || 0) >= 0.45 &&
          meanTemp >= 11.0 &&
          (sp.guild === G.HERB ? (grp.reg >= 0 ? (this._regionVegMean.get(grp.reg) || 0) : 0) >= 0.10 : this._guildCounts[G.GIANT] >= 6 || this._guildCounts[G.HERB] >= 60)
        ) {
          this.giantPressure[sp.id] = 0;
          const isGiantCarn = sp.guild === G.CARN;
          const giantTraits = Object.assign({}, mt, {
            size: isGiantCarn ? 1.18 : 1.24,
            speed: ME.clamp(mt.speed * 0.85, 0.30, 0.58),
            coldTol: ME.clamp(mt.coldTol * 0.72, 0.16, 0.44),
            defense: ME.clamp(mt.defense + 0.12, 0.35, 0.85),
          });
          const loc = world.getLocationNameForGuild(grp.sampleX, grp.sampleY, false);
          const gName = isGiantCarn
            ? `巨体捕食竜（${grp.biome === 'forest' ? '密林' : '大陸'}）`
            : `巨体草食竜（${grp.biome === 'forest' ? '高木' : '草原'}）`;
          const newSp = this.registerNewSpecies({
            parent: sp,
            guild: G.GIANT,
            diet: isGiantCarn ? 'giant_carn' : 'giant_herb',
            name: gName,
            biome: grp.biome,
            meanTemp,
            locationName: loc,
            reg: grp.reg,
            year,
            traits: giantTraits,
          });
          const founders = grp.members
            .slice()
            .sort((x, y) => y.traits.size - x.traits.size)
            .slice(0, Math.min(20, n));
          let placed = 0;
          for (const m of founders) {
            const pos = this.findSuitableBirthCell(world, climate, Math.floor(m.x), Math.floor(m.y), giantTraits, newSp, rng, 3);
            if (!pos) continue;
            m.speciesId = newSp.id;
            m.guild = G.GIANT;
            m.x = pos.x;
            m.y = pos.y;
            m.traits = Object.assign({}, giantTraits);
            m.maxAge = 36;
            m.energy = 180;
            placed++;
          }
          if (placed === 0) {
            this.species.pop();
            this.speciesMap.delete(newSp.id);
            continue;
          }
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
          otherSpecThisCheck++;
          continue;
        }

        // 2. Improvement 9: Emergent Intelligent Awakening (NO deterministic script!)
        // Enforces transition order (giantFirst !== null) AND World Age >= 4.4e9 AND evolved cognitive traits!
        if (
          !grp.isMarine &&
          !isSmallIsland &&
          sp.guild !== G.FLYING &&
          sp.guild !== G.GIANT &&
          sp.guild !== G.INTELLIGENT &&
          this.milestones.landfall !== null &&
          this.milestones.giantFirst !== null &&
          year - this.milestones.landfall.year >= 420 &&
          ME.worldAgeYears(year) >= ME.WORLD_AGE_INTELLIGENCE_GATE &&
          (extantByGuild[G.INTELLIGENT] || 0) < 2 &&
          mt.encephalization >= 0.24 &&
          mt.dexterity >= 0.22 &&
          mt.sociality >= 0.44
        ) {
          const cogScore =
            (mt.encephalization - 0.21) * 2.8 +
            (mt.dexterity - 0.19) * 2.8 +
            (mt.sociality - 0.40) * 1.4 +
            (grp.biome === 'forest' || grp.biome === 'plains' ? 0.12 : 0.04);
          const existingPenalty = (extantByGuild[G.INTELLIGENT] || 0) > 0 ? 0.30 : 1.0;
          const awakenProb = ME.clamp(cogScore * 0.25 * existingPenalty, 0.04, 0.34);

          if (rng.next() < awakenProb) {
            const loc = world.getLocationNameForGuild(grp.sampleX, grp.sampleY, false);
            const intelTraits = Object.assign({}, mt, {
              sociality: ME.clamp(mt.sociality + 0.16, 0.65, 0.88),
              encephalization: ME.clamp(mt.encephalization + 0.14, 0.38, 0.85),
              dexterity: ME.clamp(mt.dexterity + 0.14, 0.36, 0.85),
              speed: ME.clamp(mt.speed, 0.42, 0.64),
              size: ME.clamp(mt.size, 0.38, 0.62),
            });
            const newSp = this.registerNewSpecies({
              parent: sp,
              guild: G.INTELLIGENT,
              diet: 'omnivore',
              name: `${loc}系原始知性種（群猟期）`,
              color: '#e6c88a',
              biome: grp.biome,
              meanTemp,
              locationName: loc,
              reg: grp.reg,
              year,
              traits: intelTraits,
            });
            // Improvement 9: Weak Stage 1 starts with modest founding band (14 individuals)
            const founders = grp.members.slice(0, Math.min(14, n));
            let placed = 0;
            for (const m of founders) {
              const pos = this.findSuitableBirthCell(world, climate, Math.floor(m.x), Math.floor(m.y), intelTraits, newSp, rng, 3);
              if (!pos) continue;
              m.speciesId = newSp.id;
              m.guild = G.INTELLIGENT;
              m.x = pos.x;
              m.y = pos.y;
              m.traits = Object.assign({}, intelTraits);
              m.maxAge = 24;
              m.energy = 78;
              placed++;
            }
            if (placed === 0) {
              this.species.pop();
              this.speciesMap.delete(newSp.id);
              continue;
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
            this.triggerRadiationBoost(35);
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
            otherSpecThisCheck++;
            continue;
          }
        }

        // Improvement 4: Dynamic area-based extant species cap; bypassed on small islands & isolated inland seas!
        if (extantCount >= extantCap && !isIsolatedHotspot) continue;
        const maxPerGuildExtant =
          sp.guild === G.INTELLIGENT ? 2 :
          sp.guild === G.FLYING ? Math.round(3 * areaScale) :
          sp.guild === G.FISH ? Math.round(14 * areaScale) :
          sp.guild === G.HERB ? Math.round(7 * areaScale) :
          sp.guild === G.MPRED ? Math.round(5 * areaScale) :
          sp.guild === G.CARN ? Math.round(4 * areaScale) :
          Math.round(4 * areaScale);

        if ((extantByGuild[sp.guild] || 0) >= maxPerGuildExtant && !isIsolatedHotspot) {
          if (sp.guild !== G.HERB && sp.guild !== G.CARN && sp.guild !== G.SMALL) continue;
        }

        const isIsolatedRegion =
          (!grp.isMarine && grp.reg >= 0 && sp.originBaseRegion >= 0 && grp.reg !== sp.originBaseRegion) ||
          isInlandSea;
        const isNovelBiome = grp.biome !== sp.originBiome;
        const b = sp.baseTraits;
        const traitDist = Math.hypot(
          (mt.coldTol - b.coldTol) * 1.2,
          (mt.heatTol - b.heatTol) * 1.2,
          (mt.size - b.size) * 1.0,
          (mt.speed - b.speed) * 1.0,
          (mt.nocturnal - b.nocturnal) * 0.9,
          (mt.sociality - (b.sociality || 0.45)) * 0.8,
          (mt.defense - (b.defense || 0.32)) * 0.9
        );

        this.isolationDuration[key] = (this.isolationDuration[key] || 0) + 1;
        const dur = this.isolationDuration[key];
        const effTraitThresh = Math.max(0.024, (isFishGrp ? 0.052 : 0.078) - Math.min(0.045, dur * 0.0045));

        // Improvement 12: Rich marine fish radiation across subdivided ocean zones & inland seas!
        const marineFishBoost = isFishGrp ? 2.25 : 1.0;
        const baseInc =
          (isIsolatedHotspot ? 3.0 : isIsolatedRegion ? 1.50 : isNovelBiome ? 1.10 : 0.55) * radMult * marineFishBoost +
          traitDist * 6.5;
        this.isolationScore[key] = (this.isolationScore[key] || 0) + baseInc;

        const scoreThresh =
          (isIsolatedHotspot ? (isFishGrp ? 6.5 : 10.5) :
          isFishGrp ? 8.5 :
          sp.guild === G.INTELLIGENT ? 34.0 :
          sp.guild === G.FLYING ? 26.0 :
          21.0) * (largeMap ? 0.80 : 1.0);

        if (this.isolationScore[key] >= scoreThresh && traitDist >= effTraitThresh) {
          let targetGuild = sp.guild;
          let targetDiet = sp.diet;
          let roleReason = isInlandSea ? '内海・古代湖隔離' : '気候・地理隔離';

          // Improvement 2c: Character displacement away from competitor centroid under high niche competition!
          if ((sp.nicheCompPressure || 0) >= 0.20 && sp.competitorCentroid) {
            const shiftMag = Math.min(0.14, sp.nicheCompPressure * 0.11);
            const c = sp.competitorCentroid;
            const push = (val, ref, lo = 0.06, hi = 0.94) => {
              const dir = val >= ref ? 1 : -1;
              return ME.clamp(val + dir * shiftMag * (0.6 + rng.next() * 0.8), lo, hi);
            };
            mt.speed = push(mt.speed, c.speed, 0.10, 0.95);
            if (sp.guild !== G.GIANT && sp.guild !== G.SMALL) mt.size = push(mt.size, c.size, 0.10, 0.92);
            mt.coldTol = push(mt.coldTol, c.coldTol);
            mt.heatTol = push(mt.heatTol, c.heatTol);
            mt.nocturnal = push(mt.nocturnal, c.nocturnal);
            mt.defense = push(mt.defense, c.defense);
            roleReason = 'ニッチ競合による形質置換';
          }

          if (isSmallIsland && (sp.guild === G.HERB || sp.guild === G.CARN || sp.guild === G.SMALL)) {
            targetGuild = G.SMALL;
            targetDiet = 'grazer';
            mt.size = Math.min(mt.size, 0.26);
            roleReason = '島嶼化（小型固有進化）';
          } else if (!grp.isMarine && (sp.guild === G.CARN || sp.guild === G.HERB) && (extantByGuild[G.SCAVENGER] || 0) < 3 && (meanCar >= 0.02 || this._guildCounts[G.CARN] >= 15 || this._guildCounts[G.HERB] >= 100) && rng.next() < 0.26) {
            targetGuild = G.SCAVENGER;
            targetDiet = 'carrion';
            roleReason = '腐肉食ニッチへの特化';
          } else if (!grp.isMarine && (sp.guild === G.HERB || sp.guild === G.SMALL) && (extantByGuild[G.FLYING] || 0) < Math.round(3 * areaScale) && mt.speed >= 0.36 && mt.size <= 0.56 && rng.next() < 0.26) {
            targetGuild = G.FLYING;
            targetDiet = 'omnivore';
            mt.speed = Math.max(mt.speed, 0.62);
            mt.size = Math.min(mt.size, 0.35);
            roleReason = '飛行能力の獲得';
          } else if (!grp.isMarine && sp.guild === G.HERB && (extantByGuild[G.SMALL] || 0) < Math.round(4 * areaScale) && this._guildCounts[G.CARN] >= 12 && mt.size <= 0.50 && rng.next() < 0.24) {
            targetGuild = G.SMALL;
            targetDiet = 'grazer';
            mt.size = Math.min(mt.size, 0.29);
            roleReason = '捕食圧による小型防御特化';
          } else if ((extantByGuild[sp.guild] || 0) >= maxPerGuildExtant && !isIsolatedHotspot) {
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

          const loc = world.getLocationNameForGuild(grp.sampleX, grp.sampleY, ME.isMarineGuild(targetGuild));
          const newSp = this.registerNewSpecies({
            parent: sp,
            guild: targetGuild,
            diet: targetDiet,
            biome: grp.biome,
            meanTemp,
            locationName: loc,
            reg: grp.reg,
            islandId: grp.islId,
            year,
            traits: mt,
            roleReason,
          });

          // Improvement 1: Validate founder cells on speciation!
          let placed = 0;
          for (let k = 0; k < grp.members.length; k++) {
            const m = grp.members[k];
            const fTraits = Object.assign({}, m.traits);
            if (targetGuild === G.SMALL) fTraits.size = Math.min(fTraits.size, 0.28);
            if (targetGuild === G.FLYING) fTraits.speed = Math.max(fTraits.speed, 0.62);
            fTraits.speed = ME.clamp(fTraits.speed * 0.6 + mt.speed * 0.4, 0.08, 0.96);
            fTraits.defense = ME.clamp((fTraits.defense || 0.32) * 0.6 + mt.defense * 0.4, 0.05, 0.95);
            const pos = this.findSuitableBirthCell(world, climate, Math.floor(m.x), Math.floor(m.y), fTraits, newSp, rng, 3);
            if (!pos) continue;
            m.speciesId = newSp.id;
            m.guild = targetGuild;
            m.x = pos.x;
            m.y = pos.y;
            m.traits = fTraits;
            placed++;
          }
          if (placed === 0) {
            this.species.pop();
            this.speciesMap.delete(newSp.id);
            continue;
          }

          delete this.isolationScore[key];
          delete this.isolationDuration[key];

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
              count: placed,
              x: grp.sampleX,
              y: grp.sampleY,
            });
          }
          if (isFishGrp) fishSpecThisCheck++;
          else otherSpecThisCheck++;
        }
      }
    }

    /**
     * Advance Intelligent Species cultural/ecological stages (1 -> 2 Tools -> 3 Fire)
     * Ensures renamed stage names stay globally unique (Improvement 13)!
     */
    stepIntelligentStages(year, onEvent) {
      const makeUniqueStageName = (base, stageLabel, code) => {
        let cand = `${base}（${stageLabel}）`;
        if (this.usedSpeciesNames.has(cand)) {
          cand = `${base}（${stageLabel}・${code}）`;
        }
        this.usedSpeciesNames.add(cand);
        return cand;
      };

      for (const sp of this.species) {
        if (sp.guild !== G.INTELLIGENT || sp.extinctYear !== null || sp.count < 22) continue;
        const base = sp.name.replace(/（[^）]*）/g, '');
        if (sp.techStage === 1 && year - sp.stageYear >= 72 && sp.count >= 26) {
          sp.techStage = 2;
          sp.stageYear = year;
          sp.name = makeUniqueStageName(base, '道具使用期', sp.code);
          if (this.milestones.intelligentFirst) {
            this.milestones.intelligentFirst.maxStage = Math.max(this.milestones.intelligentFirst.maxStage, 2);
          }
          if (onEvent) onEvent('intelligent_stage', { year, speciesName: sp.name, stage: 2, desc: '道具の使用（包囲狩猟・硬殻資源の利用開放）' });
        } else if (sp.techStage === 2 && year - sp.stageYear >= 115 && sp.count >= 34) {
          sp.techStage = 3;
          sp.stageYear = year;
          sp.name = makeUniqueStageName(base, '火使用期', sp.code);
          if (this.milestones.intelligentFirst) {
            this.milestones.intelligentFirst.maxStage = Math.max(this.milestones.intelligentFirst.maxStage, 3);
          }
          if (onEvent) onEvent('intelligent_stage', { year, speciesName: sp.name, stage: 3, desc: '火の使用（寒冷地進出・人新世環境改変・家畜化）' });
        }
      }
    }

    /**
     * Rare oceanic rafting dispersal to newly formed volcanic islands (with Improvement 1 suitability check)
     */
    attemptIslandRafting(world, climate, tectonics, year, rng, onEvent) {
      if (!tectonics || this.milestones.landfall === null) return;
      const W = world.W;
      const H = world.H;

      for (const isl of tectonics.islands) {
        if (isl.dead || isl.colonized || isl.age < 35) continue;
        const icx = ME.wrapX(Math.round(isl.x));
        const icy = ME.clampY(Math.round(isl.y));
        let landTarget = null;
        for (let dy = -2; dy <= 2 && !landTarget; dy++) {
          const ty = ME.clampY(icy + dy);
          for (let dx = -2; dx <= 2; dx++) {
            const tx = ME.wrapX(icx + dx);
            const ti = ty * W + tx;
            if (world.elev[ti] >= climate.seaLevel && world.burnTimer[ti] === 0) {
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

        // Check suitability on island target before rafting (Improvement 1)
        const testPos = this.findSuitableBirthCell(world, climate, landTarget.x, landTarget.y, bestAgent.traits, sp, rng, 2);
        if (!testPos) continue;

        let spawned = 0;
        for (let k = 0; k < 7; k++) {
          const ag = this.spawnAgent(sp.id, testPos.x, testPos.y, bestAgent.traits, rng, world, false, climate);
          if (ag) {
            ag.age = 1.3;
            ag.energy = 72;
            spawned++;
          }
        }
        if (spawned === 0) continue;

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

    /**
     * Improvement 13: Climate-filtered morphology vocabulary, global unique naming across ALL past/extant species,
     * immutable originLocationName, and generation tracking.
     */
    registerNewSpecies(cfg) {
      const guild = cfg.guild;
      const isMarine = ME.isMarineGuild(guild);
      const seq = ++this.speciesSeq[guild];
      const prefix = ME.GUILD_PREFIX[guild] || 'X';
      const id = `${prefix}${seq}`;
      const code = `${prefix}-${String(seq).padStart(2, '0')}`;
      const meanTemp = typeof cfg.meanTemp === 'number' ? cfg.meanTemp : 15.0;
      const originLocationName = cfg.locationName || cfg.originLocationName || (isMarine ? '原始海洋' : '大陸沿岸');
      const generation = cfg.generation !== undefined ? cfg.generation : (cfg.parent ? (cfg.parent.generation || 0) + 1 : 0);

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
          shallow_sea: '浅瀬',
          pelagic: '外洋',
          polar_sea: '極海',
          deep_sea: '深海',
          warm_sea: '暖海',
          ocean: '外洋',
        }[cfg.biome] || '固有';

        const parentBase = cfg.parent ? cfg.parent.baseTraits : cfg.traits;
        // Strict climate filter: NEVER assign cold morphology in warm/tropical/arid habitats, NEVER heat morphology in cold/polar habitats!
        const allowColdAdj = meanTemp <= 11.0 && cfg.biome !== 'tropical' && cfg.biome !== 'arid' && cfg.biome !== 'warm_sea';
        const allowHeatAdj = meanTemp >= 18.0 && cfg.biome !== 'cold' && cfg.biome !== 'alpine' && cfg.biome !== 'polar_sea' && cfg.biome !== 'deep_sea';

        let morphAdj = '';
        if (cfg.traits.nocturnal >= 0.58 && (parentBase.nocturnal || 0.3) < 0.52) {
          morphAdj = '夜行';
        } else if (cfg.diet === 'browser' && guild === G.HERB) {
          morphAdj = '高木食';
        } else if ((cfg.traits.defense || 0.32) - (parentBase.defense || 0.32) > 0.06) {
          morphAdj = isMarine ? '硬鱗' : '装甲';
        } else if (allowColdAdj && cfg.traits.coldTol - parentBase.coldTol > 0.05) {
          morphAdj = isMarine ? '耐寒' : (cfg.biome === 'cold' || cfg.biome === 'alpine' ? '白毛' : '厚毛');
        } else if (allowHeatAdj && cfg.traits.heatTol - parentBase.heatTol > 0.05) {
          morphAdj = isMarine ? '暖流' : '耐熱';
        } else if (guild !== G.SMALL && cfg.traits.size - parentBase.size > 0.04) {
          morphAdj = '大型';
        } else if (cfg.traits.speed - parentBase.speed > 0.04) {
          morphAdj = '俊足';
        } else if (guild !== G.SMALL && cfg.traits.size - parentBase.size < -0.04) {
          morphAdj = '小型';
        }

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

      // Global unique name guarantee across ALL extant AND extinct past species (Improvement 13)
      if (this.usedSpeciesNames.has(name)) {
        name = `${name}（${code}）`;
        let suffix = 2;
        while (this.usedSpeciesNames.has(name)) {
          name = `${name.replace(/（[^）]*）$/, '')}（${code}-${suffix++}）`;
        }
      }
      this.usedSpeciesNames.add(name);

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
        generation,
        color,
        baseTraits: cfg.traits,
        originBiome: cfg.biome,
        originLocationName,
        originBaseRegion: cfg.reg,
        originIslandId: cfg.islandId || 0,
      });

      this.species.push(sp);
      this.speciesMap.set(id, sp);
      this._guildUnlocked[guild] = true;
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
        deathCauseDefinitions: Object.assign({}, ME.DEATH_CAUSE_DEFINITIONS),
        guildGaps: this.getGuildGapsSummary(this._curYear),
        _guildGapOpen: Object.assign({}, this._guildGapOpen),
        _guildUnlocked: Object.assign({}, this._guildUnlocked),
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
          Math.round((a.traits.defense !== undefined ? a.traits.defense : 0.32) * 1000) / 1000,
          Math.round((a.traits.encephalization !== undefined ? a.traits.encephalization : 0.16) * 1000) / 1000,
          Math.round((a.traits.dexterity !== undefined ? a.traits.dexterity : 0.16) * 1000) / 1000,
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
        usedSpeciesNames: Array.from(this.usedSpeciesNames),
        conflictStats: Object.assign({}, this.conflictStats),
        interchangeEvents: this.interchangeEvents.slice(-30),
        interchangeTimer: this.interchangeTimer,
        siegeStats: Object.assign({}, this.siegeStats),
        mutualismPairs: this.mutualismPairs.slice(-40),
        domesticationPairs: this.domesticationPairs.slice(-40),
        foodChainLowYears: Object.assign({}, this.foodChainLowYears),
      };
    }

    deserialize(data) {
      if (!data) return;
      this.nextAgentId = data.nextAgentId || 1;
      this.speciesSeq = Object.assign({}, this.speciesSeq, data.speciesSeq);
      this.nextKaijuId = data.nextKaijuId || 1;
      this.species = (data.species || []).map((s) => this.makeSpeciesObject(s));
      for (let i = 0; i < this.species.length; i++) {
        const src = data.species[i];
        Object.assign(this.species[i], src);
        this.species[i].deathCauses = Object.assign(this.makeDefaultDeathCauses(), src.deathCauses || {});
        this.species[i].baseTraits = Object.assign(
          { speed: 0.5, size: 0.5, coldTol: 0.5, heatTol: 0.5, nocturnal: 0.3, sociality: 0.45, defense: 0.32, encephalization: 0.16, dexterity: 0.16 },
          src.baseTraits || {}
        );
        this.species[i].meanTraits = Object.assign({}, this.species[i].baseTraits, src.meanTraits || {});
      }
      this.speciesMap.clear();
      this.usedSpeciesNames.clear();
      for (const sp of this.species) {
        this.speciesMap.set(sp.id, sp);
        this.usedSpeciesNames.add(sp.name);
      }
      if (data.usedSpeciesNames) {
        for (const nm of data.usedSpeciesNames) this.usedSpeciesNames.add(nm);
      }

      for (const g of ME.GUILD_ORDER) {
        this.guildGaps[g] = [];
        this._guildGapOpen[g] = null;
        this._guildUnlocked[g] = false;
      }
      if (data.guildGaps) {
        for (const g of ME.GUILD_ORDER) {
          if (Array.isArray(data.guildGaps[g])) {
            this.guildGaps[g] = data.guildGaps[g].filter((x) => x.endYear !== null).map((x) => Object.assign({}, x));
          }
        }
      }
      if (data._guildGapOpen) Object.assign(this._guildGapOpen, data._guildGapOpen);
      if (data._guildUnlocked) Object.assign(this._guildUnlocked, data._guildUnlocked);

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
          lastBirthTick: -1,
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
            defense: row[17] !== undefined ? row[17] : 0.32,
            encephalization: row[18] !== undefined ? row[18] : 0.16,
            dexterity: row[19] !== undefined ? row[19] : 0.16,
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
      this.conflictStats = Object.assign({ events: 0, deaths: 0 }, data.conflictStats || {});
      this.interchangeEvents = (data.interchangeEvents || []).slice();
      this.interchangeTimer = data.interchangeTimer || 0;
      this.siegeStats = Object.assign({ wins: 0, counterKills: 0 }, data.siegeStats || {});
      this.mutualismPairs = (data.mutualismPairs || []).slice();
      this.domesticationPairs = (data.domesticationPairs || []).slice();
      this.foodChainLowYears = Object.assign({ zooplankton: 0, fish: 0 }, data.foodChainLowYears || {});
      this.epidemicTrack = {};
      this.recomputeSpeciesStats(0, null, null, true);
    }
  }

  ME.Ecosystem = Ecosystem;
})(window);
