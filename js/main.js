(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  function boot() {
    const sim = new ME.Simulation(20260419);

    // Attempt auto-restore from localStorage (`mini_earth_v1`), only if compatible v3 schema or fallback safely
    ME.Storage.loadAuto(sim);

    const earthCanvas = document.getElementById('earth-canvas');
    const popCanvas = document.getElementById('pop-canvas');
    const climateCanvas = document.getElementById('climate-canvas');
    const phyloCanvas = document.getElementById('phylo-canvas');

    const renderer = new ME.Renderer(earthCanvas);
    const charts = new ME.Charts(popCanvas, climateCanvas, phyloCanvas);
    const ui = new ME.UIController(sim, renderer, charts);

    // Non-blocking adaptive loop with real batching for 32x & 64x speeds!
    let lastTime = performance.now();
    let tickAccum = 0;
    let uiTimer = 0;
    let renderSkip = 0;
    let autoSaveYear = sim.year;
    let slowFrames = 0;

    function frame(now) {
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      const tStart = performance.now();
      const sp = sim.speed;

      if (sp > 0) {
        if (sp >= 64) {
          // 64x Ultra-fast non-blocking batch mode: compute multi-year burst within ~26ms budget per frame!
          // Skips intermediate rendering so actual throughput hits 64+ years/sec even on mobile without locking UI.
          const budgetMs = 26;
          let ran = 0;
          const targetMaxTicks = 96; // up to 8 years per frame slice
          while (ran < targetMaxTicks && performance.now() - tStart < budgetMs) {
            sim.stepTick();
            ran++;
          }
          renderSkip++;
        } else if (sp >= 32) {
          // 32x High-speed batch mode (~20ms frame budget, renders every 3rd frame)
          const budgetMs = 20;
          let ran = 0;
          const targetMaxTicks = 48; // up to 4 years per frame slice
          while (ran < targetMaxTicks && performance.now() - tStart < budgetMs) {
            sim.stepTick();
            ran++;
          }
          renderSkip++;
        } else {
          // 1x, 4x, 16x smooth realtime rates
          const ticksPerSec = sp * 12;
          tickAccum += dt * ticksPerSec;
          const maxTicksPerFrame = sp >= 16 ? 12 : sp >= 4 ? 4 : 2;
          let ran = 0;
          while (tickAccum >= 1 && ran < maxTicksPerFrame) {
            sim.stepTick();
            tickAccum -= 1;
            ran++;
          }
          if (tickAccum > maxTicksPerFrame) tickAccum = 0;
          renderSkip = 0;
        }
      } else {
        renderSkip = 0;
      }

      sim.events.updateVFX(dt);

      // Render canvas every frame at <=16x, every 3rd frame at 32x, every 6th frame at 64x
      const shouldRender = sp < 32 || (sp === 32 && renderSkip % 3 === 0) || (sp >= 64 && renderSkip % 6 === 0);
      if (shouldRender) {
        renderer.render(sim, dt);
      }

      const frameMs = performance.now() - tStart;
      if (sp < 32) {
        if (frameMs > 42) {
          slowFrames++;
          if (slowFrames >= 10) renderer.lowQuality = true;
        } else if (frameMs < 18 && slowFrames > 0) {
          slowFrames = Math.max(0, slowFrames - 1);
          if (slowFrames === 0) renderer.lowQuality = false;
        }
      }

      uiTimer += dt;
      const uiInterval = sp >= 64 ? 0.35 : 0.28;
      if (uiTimer >= uiInterval) {
        uiTimer = 0;
        ui.syncAll(false);
        const saveStep = sp >= 32 ? 25 : 10;
        if (sim.year - autoSaveYear >= saveStep) {
          autoSaveYear = sim.year;
          ME.Storage.saveAuto(sim);
        }
      }

      requestAnimationFrame(frame);
    }

    window.addEventListener('beforeunload', () => ME.Storage.saveAuto(sim));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) ME.Storage.saveAuto(sim);
    });
    window.addEventListener('resize', () => {
      renderer.resize();
      charts.renderAll(sim);
    });

    // =========================================================================
    // Verification & Automation Hook: window.__EARTH__
    // =========================================================================
    global.__EARTH__ = {
      getYear() {
        return sim.year;
      },
      getSeed() {
        return sim.seed;
      },
      getEra() {
        return { bioEra: sim.bioEra, climateEra: sim.climate.getClimateEraLabel(), history: sim.eraHistory.slice() };
      },
      getMilestones() {
        return JSON.parse(JSON.stringify(sim.eco.milestones));
      },
      getTectonics() {
        return {
          plates: sim.tectonics.plates.length,
          splits: sim.tectonics.splitCount,
          collisions: sim.tectonics.collisionCount,
          splitHistory: sim.tectonics.splitHistory.slice(),
          collisionHistory: sim.tectonics.collisionHistory.slice(),
          islands: sim.tectonics.islands.map((i) => ({
            id: i.id,
            name: i.name,
            birthYear: i.birthYear,
            sunkYear: i.sunkYear,
            colonized: i.colonized,
            colonizedYear: i.colonizedYear,
            firstColonizer: i.firstColonizer,
            dead: i.dead,
          })),
        };
      },
      getAverageTemp() {
        return sim.getStats().globalTemp;
      },
      getStats() {
        return sim.getStats();
      },
      getPopulations() {
        const counts = sim.eco.getCounts();
        const bio = sim.computeBiomassMeans();
        return Object.assign({}, counts, {
          vegMean: bio.vegMean,
          vegTotal: bio.vegTotal,
          planktonMean: bio.planktonMean,
          planktonTotal: bio.planktonTotal,
          bySpecies: sim.eco.species.map((s) => ({
            id: s.id,
            code: s.code,
            name: s.name,
            guild: s.guild,
            diet: s.diet,
            techStage: s.techStage,
            count: s.count,
            extinctYear: s.extinctYear,
            extinctCause: s.extinctCause,
            meanTraits: Object.assign({}, s.meanTraits),
          })),
        });
      },
      getSpecies() {
        return sim.eco.species.map((s) => ({
          id: s.id,
          code: s.code,
          name: s.name,
          guild: s.guild,
          diet: s.diet,
          techStage: s.techStage,
          parentId: s.parentId,
          originYear: s.originYear,
          extinctYear: s.extinctYear,
          extinctCause: s.extinctCause,
          count: s.count,
          peakCount: s.peakCount,
          color: s.color,
          meanTraits: Object.assign({}, s.meanTraits),
        }));
      },
      getExtinctSpecies() {
        return sim.eco.species
          .filter((s) => s.extinctYear !== null)
          .map((s) => ({
            id: s.id,
            code: s.code,
            name: s.name,
            guild: s.guild,
            originYear: s.originYear,
            extinctYear: s.extinctYear,
            extinctCause: s.extinctCause,
          }));
      },
      getChronicle() {
        return sim.chronicle.slice();
      },
      getHistory() {
        return sim.history.slice();
      },
      getMigrations() {
        return sim.eco.landBridgeMigrations.slice();
      },
      triggerTool(tool, x, y, options = {}) {
        const res = sim.triggerTool(tool, x, y, options);
        renderer.render(sim, 0.016);
        ui.syncAll(true);
        return res;
      },
      stepTicks(n = 1) {
        const count = Math.max(0, Math.round(n));
        for (let i = 0; i < count; i++) sim.stepTick();
        renderer.render(sim, 0.016);
        ui.syncAll(true);
        return sim.getStats();
      },
      stepYears(n = 1) {
        const st = sim.stepYears(n);
        renderer.render(sim, 0.016);
        ui.syncAll(true);
        return st;
      },
      advanceYears(n = 1) {
        return this.stepYears(n);
      },
      reset(seed) {
        const targetSeed = seed !== undefined ? seed : sim.seed;
        sim.reset(targetSeed);
        autoSaveYear = sim.year;
        renderer.render(sim, 0.016);
        ui.syncAll(true);
        return sim.getStats();
      },
      setLayer(layer) {
        ui.setLayer(layer);
        renderer.render(sim, 0.016);
        return layer;
      },
      setSpeed(speed) {
        ui.setSpeed(speed);
        return speed;
      },
      saveToStorage() {
        return ME.Storage.saveAuto(sim);
      },
      loadFromStorage() {
        const ok = ME.Storage.loadAuto(sim);
        renderer.render(sim, 0.016);
        ui.syncAll(true);
        return ok;
      },
      exportJSON() {
        return ME.Storage.exportJSON(sim);
      },
      importJSON(str) {
        const ok = ME.Storage.importJSON(sim, str);
        renderer.render(sim, 0.016);
        ui.syncAll(true);
        return ok;
      },
      _sim: sim,
      _renderer: renderer,
      _ui: ui,
    };

    renderer.render(sim, 0.016);
    ui.syncAll(true);
    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
