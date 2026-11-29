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
      this.world = new ME.World(this.rng);
      this.climate = new ME.ClimateSystem();
      this.eco = new ME.Ecosystem();
      this.events.vfx = [];

      this.year = 0;
      this.tickInYear = 3; // start in Spring
      this.totalTicks = 0;
      this.speed = 1; // 0, 1, 4, 16
      this.wildfireEvents = 0;
      this._rainLogCooldown = -999;

      this.chronicle = [];
      this.nextChronicleId = 1;
      this.history = []; // 1 sample per year (kept up to 600 recent years)

      this.climate.initWorldClimate(this.world);
      this.eco.init(this.world, this.climate, this.rng);

      this.addChronicle(
        'system',
        `惑星観測開始（SEED:${this.seed}）。初期気温 ${this.climate.meanTemp.toFixed(1)}°C、4原種・総個体数 ${this.eco.agents.length}体を確認。`,
        { severity: 'low' }
      );
      this.recordHistoryPoint();
    }

    addChronicle(type, text, meta = {}) {
      const entry = {
        id: this.nextChronicleId++,
        year: this.year,
        season: ME.SEASONS[this.tickInYear] || '春',
        type,
        text,
        x: typeof meta.x === 'number' ? meta.x : null,
        y: typeof meta.y === 'number' ? meta.y : null,
        severity: meta.severity || 'low',
      };
      this.chronicle.unshift(entry);
      if (this.chronicle.length > 260) {
        this.chronicle.length = 260;
      }
      return entry;
    }

    getMapMarkers() {
      const out = [];
      for (let i = 0; i < this.chronicle.length && out.length < 28; i++) {
        const c = this.chronicle[i];
        if (c.x !== null && c.y !== null && (c.severity === 'high' || c.severity === 'mid' || c.type === 'speciation' || c.type === 'migration')) {
          out.push(c);
        }
      }
      return out;
    }

    handleEcoEvent(type, p) {
      const loc = typeof p.x === 'number' ? this.world.getLocationName(p.x, p.y) : '全球';
      if (type === 'extinction') {
        this.addChronicle(
          'extinction',
          `絶滅確認：「${p.speciesName}」が全滅（推定要因：${p.cause}）。再導入ツールで復元可能。`,
          { severity: 'high' }
        );
      } else if (type === 'speciation') {
        this.addChronicle(
          'speciation',
          `種分化を観測：${loc}で「${p.parentName}」から新種「${p.speciesName}」（${p.count}体）が分化。`,
          { x: p.x, y: p.y, severity: 'mid' }
        );
      } else if (type === 'epidemic') {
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

      // Advance day/night cycle subtly for live simulation
      this.climate.dayPhase = (this.climate.dayPhase + 0.19) % 1;

      // 1. Climate, seasons, vegetation, fire
      this.climate.updateClimate(
        this.world,
        this.year,
        this.tickInYear,
        this.rng,
        false,
        (wf) => {
          this.wildfireEvents++;
          const loc = this.world.getLocationName(wf.x, wf.y);
          this.addChronicle(
            'fire',
            `自然山火事：乾燥期の${loc}で延焼発生（焼失面積 ${wf.burnedCells}セル、遷移回復へ移行）。`,
            { x: wf.x, y: wf.y, severity: 'mid' }
          );
        }
      );

      // 2. Ecosystem agents, predation, genetics, speciation, epidemics, kaiju
      this.eco.step(this.world, this.climate, this.year, this.tickInYear, this.rng, (type, payload) =>
        this.handleEcoEvent(type, payload)
      );

      // 3. Yearly telemetry snapshot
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
        herb: counts.herbivore,
        carn: counts.carnivore,
        fish: counts.fish,
        mpred: counts.marinePredator,
        veg: Math.round(bio.vegMean * 1000) / 10, // 0..100 index
        plankton: Math.round(bio.planktonMean * 1000) / 10,
        temp: Math.round(this.climate.meanTemp * 100) / 100,
        co2: Math.round(this.climate.co2),
        seaLevel: Math.round(this.climate.seaLevel * 1000) / 10, // meters equivalent (-100..+100m scale)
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
        tickInYear: this.tickInYear,
        season: ME.SEASONS[this.tickInYear] || '春',
        dayPhase: this.climate.dayPhase,
        globalTemp: Math.round(this.climate.meanTemp * 100) / 100,
        precipIndex: this.climate.meanPrecip,
        seaLevel: Math.round(this.climate.seaLevel * 1000) / 1000,
        seaLevelMeters: Math.round(this.climate.seaLevel * 1000) / 10,
        co2: Math.round(this.climate.co2),
        aerosol: Math.round(this.climate.aerosol * 1000) / 1000,
        iceAgeActive: this.climate.iceAgeActive,
        iceFraction: Math.round(this.climate.iceFraction * 1000) / 10,
        counts,
        vegMean: Math.round(bio.vegMean * 1000) / 1000,
        vegTotal: bio.vegTotal,
        planktonMean: Math.round(bio.planktonMean * 1000) / 1000,
        planktonTotal: bio.planktonTotal,
        diversity: div,
        totalSpeciesEver: this.eco.species.length,
        extantSpecies,
        extinctSpecies,
        wildfireCount: this.wildfireEvents,
        epidemicCount: this.eco.totalEpidemics,
        landBridgeMigrations: this.eco.landBridgeMigrations.length,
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
        version: 2,
        seed: this.seed,
        rng: this.rng.serialize(),
        year: this.year,
        tickInYear: this.tickInYear,
        totalTicks: this.totalTicks,
        wildfireEvents: this.wildfireEvents,
        climate: this.climate.serialize(),
        world: this.world.serialize(),
        eco: this.eco.serialize(),
        chronicle: this.chronicle.slice(0, 140),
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
      this.climate = new ME.ClimateSystem();
      this.climate.deserialize(data.climate);
      this.world = new ME.World(null);
      this.world.deserialize(data.world, this.climate.seaLevel);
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
