(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  function boot() {
    const sim = new ME.Simulation(20260419);

    // Attempt auto-restore from localStorage (`mini_earth_v1`)
    ME.Storage.loadAuto(sim);

    const earthCanvas = document.getElementById('earth-canvas');
    const popCanvas = document.getElementById('pop-canvas');
    const climateCanvas = document.getElementById('climate-canvas');
    const phyloCanvas = document.getElementById('phylo-canvas');

    const renderer = new ME.Renderer(earthCanvas);
    const charts = new ME.Charts(popCanvas, climateCanvas, phyloCanvas);
    const ui = new ME.UIController(sim, renderer, charts);

    // Adaptive performance loop: smoothly maintains simulation speed & drops visual density if frame > 40ms
    let lastTime = performance.now();
    let tickAccum = 0;
    let uiTimer = 0;
    let autoSaveYear = sim.year;
    let slowFrames = 0;

    function frame(now) {
      const dt = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;

      const tStart = performance.now();

      if (sim.speed > 0) {
        // Base 1x = 12 ticks/sec (1 year/sec); 4x = 4 yrs/sec; 16x = 16 yrs/sec
        const ticksPerSec = sim.speed * 12;
        tickAccum += dt * ticksPerSec;
        const maxTicksPerFrame = sim.speed >= 16 ? 12 : sim.speed >= 4 ? 4 : 2;
        let ran = 0;
        while (tickAccum >= 1 && ran < maxTicksPerFrame) {
          sim.stepTick();
          tickAccum -= 1;
          ran++;
        }
        if (tickAccum > maxTicksPerFrame) tickAccum = 0;
      }

      sim.events.updateVFX(dt);
      renderer.render(sim, dt);

      const frameMs = performance.now() - tStart;
      if (frameMs > 42) {
        slowFrames++;
        if (slowFrames >= 10) renderer.lowQuality = true;
      } else if (frameMs < 18 && slowFrames > 0) {
        slowFrames = Math.max(0, slowFrames - 1);
        if (slowFrames === 0) renderer.lowQuality = false;
      }

      uiTimer += dt;
      if (uiTimer >= 0.28) {
        uiTimer = 0;
        ui.syncAll(false);
        if (sim.year - autoSaveYear >= 10) {
          autoSaveYear = sim.year;
          ME.Storage.saveAuto(sim);
        }
      }

      requestAnimationFrame(frame);
    }

    // Save on page hide / unload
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
      getAverageTemp() {
        return sim.getStats().globalTemp;
      },
      getStats() {
        return sim.getStats();
      },
      getPopulations() {
        const counts = sim.eco.getCounts();
        const bio = sim.computeBiomassMeans();
        return {
          herbivore: counts.herbivore,
          carnivore: counts.carnivore,
          fish: counts.fish,
          marinePredator: counts.marinePredator,
          totalAgents: counts.totalAgents,
          kaiju: counts.kaiju,
          vegMean: bio.vegMean,
          vegTotal: bio.vegTotal,
          planktonMean: bio.planktonMean,
          planktonTotal: bio.planktonTotal,
          bySpecies: sim.eco.species.map((s) => ({
            id: s.id,
            code: s.code,
            name: s.name,
            guild: s.guild,
            count: s.count,
            extinctYear: s.extinctYear,
            meanTraits: Object.assign({}, s.meanTraits),
          })),
        };
      },
      getSpecies() {
        return sim.eco.species.map((s) => ({
          id: s.id,
          code: s.code,
          name: s.name,
          guild: s.guild,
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
