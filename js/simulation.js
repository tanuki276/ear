(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  class Simulation {
    constructor(seed = 20260419) {
      this.events = new ME.EventSystem();
      this.reset(seed);
    }

    reset(seed = 20260419) {
      this.rng = new ME.PRNG(seed);
      this.seed = this.rng.initialSeed;
      this.tectonics = new ME.TectonicsSystem();
      this.world = new ME.World(this.rng, this.tectonics);
      this.climate = new ME.ClimateSystem();
      this.eco = new ME.Ecosystem();
      this.events.vfx = [];

      this.year = 0;
      this.tickInYear = 3; // start in Spring
      this.totalTicks = 0;
      this.speed = 1; // 0, 1, 4, 16, 32, 64
      this.wildfireEvents = 0;
      this._rainLogCooldown = -999;

      // Dual-axis Era system: Bio Era + Climate Era
      this.bioEra = ME.ERAS.PRIMORDIAL;
      this.eraHistory = [{ year: 0, worldAge: 0, worldAgeLabel: ME.formatWorldAge(0), era: ME.ERAS.PRIMORDIAL }];

      this.chronicle = [];
      this.nextChronicleId = 1;
      this.history = [];

      // Primordial ocean start (land barren, only phytoplankton + zooplankton!)
      this.climate.initWorldClimate(this.world, true);
      this.eco.init(this.world, this.climate, this.rng);

      this.addChronicle(
        'era',
        `【${this.bioEra}】観測開始（SEED:${this.seed}）。陸地は不毛。初期気温 ${this.climate.meanTemp.toFixed(1)}°C、海洋に植物プランクトンと原始動物プランクトン ${this.eco.agents.length}体を確認。`,
        { severity: 'mid' }
      );
      this.recordHistoryPoint();
    }

    // Elapsed simulation time in (fractional) tick years
    elapsedTickYears() {
      return this.year + this.tickInYear / ME.TICKS_PER_YEAR;
    }

    // Geological world age (Fix 3): Earth-scale age derived from tick years
    getWorldAgeYears() {
      return ME.worldAgeYears(this.elapsedTickYears());
    }

    getWorldAgeLabel() {
      return ME.formatWorldAge(this.getWorldAgeYears());
    }

    setBioEra(newEra) {
      if (this.bioEra === newEra) return;
      // Never regress bio era backward (monotone evolutionary milestone eras)
      const order = [
        ME.ERAS.PRIMORDIAL,
        ME.ERAS.FISH,
        ME.ERAS.LANDFALL,
        ME.ERAS.TERRESTRIAL,
        ME.ERAS.GIANT,
        ME.ERAS.INTELLIGENT,
      ];
      if (order.indexOf(newEra) <= order.indexOf(this.bioEra)) return;
      this.bioEra = newEra;
      this.eraHistory.push({
        year: this.year,
        worldAge: Math.round(this.getWorldAgeYears()),
        worldAgeLabel: this.getWorldAgeLabel(),
        era: newEra,
      });
    }

    addChronicle(type, text, meta = {}) {
      const entry = {
        id: this.nextChronicleId++,
        year: this.year,
        worldAge: Math.round(this.getWorldAgeYears()),
        worldAgeLabel: this.getWorldAgeLabel(),
        season: ME.SEASONS[this.tickInYear] || '春',
        type,
        text,
        x: typeof meta.x === 'number' ? meta.x : null,
        y: typeof meta.y === 'number' ? meta.y : null,
        severity: meta.severity || 'low',
      };
      this.chronicle.unshift(entry);
      if (this.chronicle.length > 360) {
        this.chronicle.length = 360;
      }
      return entry;
    }

    getMapMarkers() {
      const out = [];
      for (let i = 0; i < this.chronicle.length && out.length < 30; i++) {
        const c = this.chronicle[i];
        if (
          c.x !== null &&
          c.y !== null &&
          (c.severity === 'high' ||
            c.severity === 'mid' ||
            c.type === 'speciation' ||
            c.type === 'migration' ||
            c.type === 'landfall' ||
            c.type === 'tectonic' ||
            c.type === 'island' ||
            c.type === 'intelligent')
        ) {
          out.push(c);
        }
      }
      return out;
    }

    handleClimateEvent(type, p) {
      if (type === 'plant_landfall') {
        const loc = this.world.getLocationNameForGuild(p.x, p.y, false);
        this.eco.milestones.plantLandfallYear = this.year;
        this.addChronicle(
          'era',
          `植物の上陸：${loc}の湿潤沿岸に原始陸上植物が定着。内陸部への緑化遷移を開始。`,
          { x: p.x, y: p.y, severity: 'high' }
        );
      } else if (type === 'wildfire') {
        this.wildfireEvents++;
        const loc = this.world.getLocationNameForGuild(p.x, p.y, false);
        this.addChronicle(
          'fire',
          `自然山火事：乾燥期の${loc}で延焼発生（焼失面積 ${p.burnedCells}セル、遷移回復へ移行）。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      }
    }

    handleGeoEvent(type, p) {
      if (type === 'split') {
        this.eco.triggerRadiationBoost(60);
        this.addChronicle(
          'tectonic',
          `大陸分裂：プレート張力により${p.parentName}が裂開し海域が侵入（新陸塊 ${p.childName} 形成）。個体群隔離により適応放散が加速。`,
          { x: p.x, y: p.y, severity: 'high' }
        );
      } else if (type === 'collision') {
        this.eco.triggerRadiationBoost(55);
        this.addChronicle(
          'tectonic',
          `大陸衝突・造山：${p.plates[0]}と${p.plates[1]}が衝突合体し山脈が隆起。異大陸の生物相交流と競争が発生。`,
          { x: p.x, y: p.y, severity: 'high' }
        );
        this.eco.triggerBioticInterchange(this.world, this.climate, p, this.year, this.rng, (t, pl) =>
          this.handleEcoEvent(t, pl)
        );
      } else if (type === 'island_born') {
        this.addChronicle(
          'island',
          `新島誕生：海底火山活動により${this.world.getOceanSectorName(p.x, p.y)}に「${p.islandName}」（約${p.sizeCells}セル）が隆起。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      } else if (type === 'island_colonized') {
        this.eco.triggerRadiationBoost(25);
        this.addChronicle(
          'island',
          `新島定着：「${p.islandName}」に「${p.speciesName}」が初到達し定着を開始。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      } else if (type === 'island_sunk') {
        this.addChronicle(
          'island',
          `島嶼水没：侵食と沈降により「${p.islandName}」が海面下へ没し浅瀬化。`,
          { x: p.x, y: p.y, severity: 'low' }
        );
      }
    }

    handleEcoEvent(type, p) {
      if (type === 'era_fish') {
        this.setBioEra(ME.ERAS.FISH);
        this.addChronicle(
          'era',
          `【${ME.ERAS.FISH}】${p.location}で「${p.ancestorName}」から最初の魚類「${p.speciesName}」が分化。`,
          { x: p.x, y: p.y, severity: 'high' }
        );
      } else if (type === 'mpred_emerged') {
        this.addChronicle(
          'speciation',
          `大型捕食魚出現：${p.location}で「${p.ancestorName}」から「${p.speciesName}」が分化し海洋捕食圧が成立。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      } else if (type === 'landfall') {
        this.setBioEra(ME.ERAS.LANDFALL);
        this.addChronicle(
          'landfall',
          `【${ME.ERAS.LANDFALL}・動物上陸】${p.location}沿岸にて「${p.ancestorName}」から陸上草食獣祖先「${p.speciesName}」が上陸。`,
          { x: p.x, y: p.y, severity: 'high' }
        );
      } else if (type === 'era_terrestrial') {
        this.setBioEra(ME.ERAS.TERRESTRIAL);
        this.addChronicle(
          'era',
          `【${ME.ERAS.TERRESTRIAL}】${p.location}で「${p.ancestorName}」から陸上肉食獣「${p.speciesName}」が分化し陸上食物網が完成。`,
          { x: p.x, y: p.y, severity: 'high' }
        );
      } else if (type === 'giant_emerged') {
        this.setBioEra(ME.ERAS.GIANT);
        this.addChronicle(
          'speciation',
          `【巨体種出現】温暖・多資源な${p.location}（${p.temp.toFixed(1)}°C）で「${p.parentName}」から恐竜級「${p.speciesName}」が分化。`,
          { x: p.x, y: p.y, severity: 'high' }
        );
      } else if (type === 'intelligent_emerged') {
        this.setBioEra(ME.ERAS.INTELLIGENT);
        this.addChronicle(
          'intelligent',
          `【${ME.ERAS.INTELLIGENT}】${p.location}で高社会性の「${p.ancestorName}」から知性種「${p.speciesName}」（段階1：群猟・採集）が出現。`,
          { x: p.x, y: p.y, severity: 'high' }
        );
      } else if (type === 'intelligent_stage') {
        this.addChronicle(
          'intelligent',
          `知性種発達（段階${p.stage}）：「${p.speciesName}」が${p.desc}へ到達。`,
          { severity: 'high' }
        );
      } else if (type === 'conflict') {
        this.addChronicle(
          'conflict',
          `紛争：${p.location}で「${p.winnerName}」と「${p.loserName}」が狩猟場を巡り衝突。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      } else if (type === 'interchange') {
        const spList = p.affectedSpecies && p.affectedSpecies.length > 0 ? p.affectedSpecies.join('・') : '複数系統';
        this.addChronicle(
          'interchange',
          `生物相交換：${p.plates[0]}と${p.plates[1]}の合体により大規模流入が発生（移動 ${p.moved}体、影響種：${spList}）。`,
          { x: p.x, y: p.y, severity: 'high' }
        );
      } else if (type === 'siege') {
        const msg =
          p.outcome === 'win'
            ? `包囲狩猟成功：${p.location}で「${p.hunterName}」の集団が「${p.preyName}」を仕留めた。`
            : `包囲狩猟・返り討ち：${p.location}で「${p.hunterName}」が「${p.preyName}」への包囲狩猟に失敗し反撃死。`;
        this.addChronicle('siege', msg, { x: p.x, y: p.y, severity: 'mid' });
      } else if (type === 'mutualism') {
        this.addChronicle(
          'mutualism',
          `相利共生成立：${p.location}で「${p.hostName}」と「${p.partnerName}」が警戒・採餌の共生関係を形成。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      } else if (type === 'domestication') {
        this.addChronicle(
          'domestication',
          `家畜化成立：${p.location}で「${p.intelName}」が「${p.herbName}」を家畜化し安定食料基盤を確立。`,
          { x: p.x, y: p.y, severity: 'high' }
        );
      } else if (type === 'island_rafting') {
        this.addChronicle(
          'island',
          `海洋漂着：「${p.speciesName}」の少数個体が流木等により「${p.islandName}」へ漂着・定着。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      } else if (type === 'extinction') {
        this.addChronicle(
          'extinction',
          `絶滅確認：「${p.speciesName}」が全滅（死因分析：${p.cause}）。再導入ツールで復元可能。`,
          { severity: 'high' }
        );
      } else if (type === 'speciation') {
        const loc = p.location || this.world.getLocationNameForGuild(p.x, p.y, ME.isMarineGuild(p.guild));
        this.addChronicle(
          'speciation',
          `種分化（${p.reason || '適応'}）：${loc}で「${p.parentName}」から新種「${p.speciesName}」（${ME.GUILD_NAMES[p.guild]}・${p.count}体）が分化。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      } else if (type === 'epidemic') {
        const loc = p.location || this.world.getLocationNameForGuild(p.x, p.y, ME.isMarineGuild(p.guild));
        this.addChronicle(
          'epidemic',
          `疫病流行：${loc}の「${p.speciesName}」密集域で感染症拡大（感染 ${p.cases}体、死亡 ${p.deaths}体）。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      } else if (type === 'migration') {
        this.addChronicle(
          'migration',
          `大陸間移動：海面変動（${(p.seaLevel * 100).toFixed(0)}m）により「${p.speciesName}」が${p.fromRegion}から${p.toRegion}へ拡散。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      } else if (type === 'kaiju_roar') {
        this.events.pushVFX({ type: 'roar', x: p.x, y: p.y, radius: 7.5, maxAge: 1.2 });
      } else if (type === 'kaiju_end') {
        this.addChronicle(
          'kaiju',
          `${p.name}が活動停止・退去（累計捕食/踏潰 ${p.kills}体、焦土化 ${p.cellsDestroyed}セル）。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      }
    }

    stepTick() {
      this.totalTicks++;
      this.tickInYear++;
      if (this.tickInYear >= ME.TICKS_PER_YEAR) {
        this.tickInYear = 0;
        this.year++;
      }

      this.climate.dayPhase = (this.climate.dayPhase + 0.19) % 1;

      // 1. Geological step every 10 years (plate drift, splits, collisions, volcanic islands, rafting)
      if (this.tickInYear === 0 && this.year > 0 && this.year % 10 === 0) {
        this.tectonics.stepGeological(this, (type, payload) => this.handleGeoEvent(type, payload));
        this.eco.attemptIslandRafting(this.world, this.climate, this.tectonics, this.year, this.rng, (type, payload) =>
          this.handleEcoEvent(type, payload)
        );
      }

      // 2. Climate, seasons, plant landfall, vegetation succession, wildfires
      this.climate.updateClimate(
        this.world,
        this.year,
        this.tickInYear,
        this.rng,
        false,
        (type, payload) => this.handleClimateEvent(type, payload)
      );

      // 3. Ecosystem agents, primordial transitions, speciation, epidemics, kaiju
      this.eco.step(this.world, this.climate, this.year, this.tickInYear, this.rng, (type, payload) =>
        this.handleEcoEvent(type, payload)
      );

      // 4. Yearly telemetry snapshot
      if (this.tickInYear === 0) {
        this.recordHistoryPoint();
      }
    }

    stepYears(n) {
      const ticks = Math.max(0, Math.round(n * ME.TICKS_PER_YEAR));
      for (let i = 0; i < ticks; i++) {
        this.stepTick();
      }
      return this.getStats();
    }

    computeBiomassMeans() {
      const world = this.world;
      const seaLevel = this.climate.seaLevel;
      let vegSum = 0, landCnt = 0, plkSum = 0, seaCnt = 0;
      for (let i = 0; i < world.N; i++) {
        if (world.elev[i] >= seaLevel) {
          vegSum += world.veg[i];
          landCnt++;
        } else {
          plkSum += world.plankton[i];
          seaCnt++;
        }
      }
      return {
        vegMean: landCnt > 0 ? vegSum / landCnt : 0,
        vegTotal: Math.round(vegSum),
        planktonMean: seaCnt > 0 ? plkSum / seaCnt : 0,
        planktonTotal: Math.round(plkSum),
      };
    }

    recordHistoryPoint() {
      const counts = this.eco.getCounts();
      const bio = this.computeBiomassMeans();
      const div = this.eco.computeBiodiversityIndex();
      const spCounts = {};
      for (const sp of this.eco.species) {
        if (sp.count > 0) spCounts[sp.id] = sp.count;
      }

      this.history.push({
        year: this.year,
        herb: counts.herbivore + counts.giant + counts.flying + counts.intelligent,
        carn: counts.carnivore,
        fish: counts.fish,
        mpred: counts.marinePredator,
        veg: Math.round(bio.vegMean * 1000) / 10,
        plankton: Math.round(bio.planktonMean * 1000) / 10,
        temp: Math.round(this.climate.meanTemp * 100) / 100,
        co2: Math.round(this.climate.co2),
        seaLevel: Math.round(this.climate.seaLevel * 1000) / 10,
        shannon: div.shannon,
        richness: div.richness,
        spCounts,
      });

      if (this.history.length > 500) {
        this.history.shift();
      }
    }

    getStats() {
      const counts = this.eco.getCounts();
      const bio = this.computeBiomassMeans();
      const div = this.eco.computeBiodiversityIndex();
      const extantSpecies = this.eco.species.filter((s) => s.extinctYear === null && s.count > 0).length;
      const extinctSpecies = this.eco.species.filter((s) => s.extinctYear !== null).length;

      return {
        seed: this.seed,
        year: this.year,
        worldAgeYears: Math.round(this.getWorldAgeYears()),
        worldAgeLabel: this.getWorldAgeLabel(),
        tickInYear: this.tickInYear,
        season: ME.SEASONS[this.tickInYear] || '春',
        dayPhase: this.climate.dayPhase,
        bioEra: this.bioEra,
        climateEra: this.climate.getClimateEraLabel(),
        eraHistory: this.eraHistory.slice(),
        globalTemp: Math.round(this.climate.meanTemp * 100) / 100,
        precipIndex: this.climate.meanPrecip,
        seaLevel: Math.round(this.climate.seaLevel * 1000) / 1000,
        seaLevelMeters: Math.round(this.climate.seaLevel * 1000) / 10,
        co2: Math.round(this.climate.co2),
        aerosol: Math.round(this.climate.aerosol * 1000) / 1000,
        iceAgeActive: this.climate.iceAgeActive,
        iceFraction: Math.round(this.climate.iceFraction * 1000) / 10,
        landPlantStage: this.climate.landPlantStage,
        counts,
        vegMean: Math.round(bio.vegMean * 1000) / 1000,
        vegTotal: bio.vegTotal,
        planktonMean: Math.round(bio.planktonMean * 1000) / 1000,
        planktonTotal: bio.planktonTotal,
        diversity: div,
        totalSpeciesEver: this.eco.species.length,
        extantSpecies,
        extantSpeciesCap: ME.getExtantSpeciesCap(this.world.N),
        extinctSpecies,
        wildfireCount: this.wildfireEvents,
        epidemicCount: this.eco.totalEpidemics,
        landBridgeMigrations: this.eco.landBridgeMigrations.length,
        conflictStats: Object.assign({}, this.eco.conflictStats),
        interchangeCount: this.eco.interchangeEvents.length,
        siegeStats: Object.assign({}, this.eco.siegeStats),
        mutualismCount: this.eco.mutualismPairs.length,
        domesticationCount: this.eco.domesticationPairs.length,
        guildGaps: this.eco.getGuildGapsSummary(this.year),
        deathCauseDefinitions: Object.assign({}, ME.DEATH_CAUSE_DEFINITIONS),
        tectonics: {
          plates: this.tectonics.plates.length,
          splits: this.tectonics.splitCount,
          collisions: this.tectonics.collisionCount,
          islandsBorn: this.tectonics.islands.length,
          islandsActive: this.tectonics.islands.filter((i) => !i.dead).length,
          islandsColonized: this.tectonics.islands.filter((i) => i.colonized).length,
        },
        milestones: this.eco.milestones,
      };
    }

    triggerTool(tool, x, y, options = {}) {
      const gx = typeof x === 'number' ? x : Math.floor(ME.GRID_W / 2);
      const gy = typeof y === 'number' ? y : Math.floor(ME.GRID_H / 2);

      switch (tool) {
        case 'meteor':
          return this.events.triggerMeteor(this, gx, gy, options.power || 2);
        case 'rain':
          return this.events.triggerRain(this, gx, gy, options.radius || 6.5);
        case 'drought':
          return this.events.triggerDrought(this, gx, gy, options.radius || 8.5);
        case 'kaiju':
          return this.events.triggerKaiju(this, gx, gy, options.variant || null);
        case 'volcano':
          return this.events.triggerVolcano(this, gx, gy);
        case 'fire':
          return this.events.triggerFire(this, gx, gy);
        case 'iceAge':
          return this.events.setIceAge(this, options.active !== undefined ? !!options.active : !this.climate.iceAgeActive);
        case 'endIceAge':
          return this.events.setIceAge(this, false);
        case 'warming':
          return this.events.triggerWarming(this, options.deltaCO2 || 150, options.deltaForcing || 1.6);
        case 'reintroduce':
          return this.events.triggerReintroduce(this, gx, gy, options.speciesId || null, options.count || 16);
        default:
          return { ok: false, error: `Unknown tool: ${tool}` };
      }
    }

    serialize() {
      return {
        version: 3,
        seed: this.seed,
        rng: this.rng.serialize(),
        year: this.year,
        tickInYear: this.tickInYear,
        totalTicks: this.totalTicks,
        wildfireEvents: this.wildfireEvents,
        bioEra: this.bioEra,
        eraHistory: this.eraHistory.slice(),
        climate: this.climate.serialize(),
        tectonics: this.tectonics.serialize(),
        world: this.world.serialize(),
        eco: this.eco.serialize(),
        chronicle: this.chronicle.slice(0, 180),
        nextChronicleId: this.nextChronicleId,
        history: this.history.slice(-360),
      };
    }

    deserialize(data) {
      if (!data || !data.world || !data.eco) return false;
      this.seed = data.seed || 20260419;
      this.rng = ME.PRNG.deserialize(data.rng || { initialSeed: this.seed });
      this.year = data.year || 0;
      this.tickInYear = data.tickInYear || 0;
      this.totalTicks = data.totalTicks || 0;
      this.wildfireEvents = data.wildfireEvents || 0;
      this.bioEra = data.bioEra || ME.ERAS.PRIMORDIAL;
      this.eraHistory = (data.eraHistory || [{ year: 0, era: this.bioEra }]).slice();
      this.climate = new ME.ClimateSystem();
      this.climate.deserialize(data.climate);
      this.tectonics = new ME.TectonicsSystem();
      this.world = new ME.World(null);
      this.world.deserialize(data.world, this.climate.seaLevel);
      if (data.tectonics) {
        this.tectonics.deserialize(data.tectonics, this.world, this.rng);
      } else {
        this.tectonics.init(this.world, new ME.PRNG(this.seed));
      }
      this.eco = new ME.Ecosystem();
      this.eco.deserialize(data.eco);
      this.chronicle = (data.chronicle || []).slice();
      this.nextChronicleId = data.nextChronicleId || (this.chronicle.length + 1);
      this.history = (data.history || []).slice();
      this.events.vfx = [];
      this.climate.updateClimate(this.world, this.year, this.tickInYear, this.rng, true);
      this.climate.classifyTerrain(this.world);
      this.world.dirtyTerrain = true;
      return true;
    }
  }

  ME.Simulation = Simulation;
})(window);
