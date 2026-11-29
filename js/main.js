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
    let chartSkip = 0;
    let autoSaveYear = sim.year;
    let slowFrames = 0;

    function frame(now) {
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      // Keep the high-speed simulation pump alive (see pump below).
      if (sim.speed >= 32 && pumpTimer === null) {
        pumpTimer = setTimeout(pump, 0);
      }

      const tStart = performance.now();
      const sp = sim.speed;

      if (sp > 0) {
        if (sp >= 32) {
          // 32x/64x batch mode (Fix 2, second pass): the simulation is NOT
          // stepped here. requestAnimationFrame is throttled by vsync and
          // by the frame's own cost (measured: ~10 callbacks/sec headless,
          // 51% sim duty cycle, 12-17 years/sec). A setTimeout pump (below)
          // owns stepping at these speeds and runs back-to-back batches;
          // this rAF loop only renders and syncs the UI, which also keeps
          // "on pause, the latest state is drawn" intact.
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

      // Render canvas every frame at <=16x, every 5th frame at 32x, every 10th frame at 64x (Fix 2)
      const shouldRender = sp < 32 || (sp === 32 && renderSkip % 5 === 0) || (sp >= 64 && renderSkip % 10 === 0);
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
      const uiInterval = sp >= 32 ? 0.6 : 0.28;
      if (uiTimer >= uiInterval) {
        uiTimer = 0;
        // At high speed, alternate syncs are "light" (charts skipped) so the
        // DOM/chart work cannot starve the simulation loop (Fix 2). The
        // header numbers and lists still refresh every sync.
        chartSkip++;
        ui.syncAll(false, sp >= 32 && chartSkip % 2 === 0);
        const saveStep = sp >= 64 ? 100 : sp >= 32 ? 50 : 10;
        if (sim.year - autoSaveYear >= saveStep) {
          autoSaveYear = sim.year;
          ME.Storage.saveAuto(sim);
        }
      }

      requestAnimationFrame(frame);
    }

    // Simulation pump for 32x/64x (Fix 2, second pass): runs stepTick in
    // ~80ms batches chained through a MessageChannel, independent of the
    // rAF rate, so the sim stays busy ~95% of wall time instead of waiting
    // for vsync. MessageChannel yields are not subject to the nested
    // setTimeout clamp (measured ~12ms lost per setTimeout(0) hop under
    // headless Chrome). The chain stops by itself as soon as the speed
    // drops below 32x (the rAF loop then owns stepping again at <=16x,
    // and renders every frame, so pausing still shows the exact latest
    // state). frame() restarts the pump whenever it observes speed >= 32
    // with no pump running.
    let pumpTimer = null;
    const pumpChannel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
    function pump() {
      if (sim.speed < 32) {
        pumpTimer = null;
        return;
      }
      const t0 = performance.now();
      const budgetMs = sim.speed >= 64 ? 80 : 60;
      while (performance.now() - t0 < budgetMs) {
        sim.stepTick();
      }
      if (pumpChannel) {
        pumpTimer = 1; // sentinel: chain alive
        pumpChannel.port2.postMessage(0);
      } else {
        pumpTimer = setTimeout(pump, 0);
      }
    }
    if (pumpChannel) {
      pumpChannel.port1.onmessage = () => {
        if (pumpTimer !== null && sim.speed >= 32) pump();
        else pumpTimer = null;
      };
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
      getWorldAge() {
        return {
          tickYear: sim.year,
          tickInYear: sim.tickInYear,
          worldAgeYears: Math.round(sim.getWorldAgeYears()),
          worldAgeLabel: sim.getWorldAgeLabel(),
          bioEra: sim.bioEra,
        };
      },
      getGiantClimate() {
        return sim.eco._giantClimateInfo || null;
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
          generation: s.generation || 0,
          originBiome: s.originBiome,
          originLocationName: s.originLocationName || '',
          isRelic: !!s.isRelic,
          mutualismWith: s.mutualismWith || null,
          domesticatedBy: s.domesticatedBy || null,
          domesticatedSpecies: s.domesticatedSpecies || null,
          extinctYear: s.extinctYear,
          extinctCause: s.extinctCause,
          count: s.count,
          peakCount: s.peakCount,
          color: s.color,
          birthIntervalSum: s.birthIntervalSum || 0,
          birthIntervalCount: s.birthIntervalCount || 0,
          baseTraits: Object.assign({}, s.baseTraits),
          meanTraits: Object.assign({}, s.meanTraits),
          deathCauses: Object.assign({}, s.deathCauses),
        }));
      },
      getGuildGaps() {
        return sim.eco.getGuildGapsSummary(sim.year);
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
            originLocationName: s.originLocationName || '',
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
