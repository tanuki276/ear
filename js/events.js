(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  class EventSystem {
    constructor() {
      this.vfx = [];
    }

    pushVFX(effect) {
      this.vfx.push(Object.assign({ age: 0, maxAge: 1.4 }, effect));
      if (this.vfx.length > 60) this.vfx.shift();
    }

    updateVFX(dt) {
      for (let i = this.vfx.length - 1; i >= 0; i--) {
        this.vfx[i].age += dt;
        if (this.vfx[i].age >= this.vfx[i].maxAge) this.vfx.splice(i, 1);
      }
    }

    triggerMeteor(sim, x, y, power = 2) {
      const p = ME.clamp(Math.round(power), 1, 3);
      const radius = p === 1 ? 4.2 : p === 2 ? 7.2 : 11.2;
      const aerosolAdd = p === 1 ? 0.24 : p === 2 ? 0.52 : 0.88;
      const label = p === 1 ? '小型隕石' : p === 2 ? '中型隕石' : '巨大隕石';

      const world = sim.world;
      const climate = sim.climate;
      const eco = sim.eco;
      const W = world.W;
      const H = world.H;
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      const loc = world.getLocationName(cx, cy);

      const beforeCounts = eco.getCounts();
      const beforeTemp = climate.meanTemp;

      const rInt = Math.ceil(radius + 2);
      for (let dy = -rInt; dy <= rInt; dy++) {
        const ty = cy + dy;
        if (ty < 0 || ty >= H) continue;
        for (let dx = -rInt; dx <= rInt; dx++) {
          const dist = Math.hypot(dx, dy);
          if (dist > radius + 1.5) continue;
          const tx = ME.wrapX(cx + dx);
          const ti = ty * W + tx;
          const f = ME.clamp(1 - dist / radius, 0, 1);

          if (dist <= radius) {
            if (dist < radius * 0.65) {
              world.elev[ti] = Math.max(-0.9, world.elev[ti] - 0.14 * f * p * 0.55);
              world.craterMask[ti] = Math.min(255, Math.max(world.craterMask[ti], Math.round(140 + 115 * f)));
            } else {
              world.elev[ti] = Math.min(0.92, world.elev[ti] + 0.03 * p * 0.4);
            }
            world.veg[ti] = 0;
            world.vegStage[ti] = 0;
            world.plankton[ti] *= 0.1;
            world.burnTimer[ti] = Math.max(world.burnTimer[ti], Math.round(16 + 22 * f * p * 0.6));
            world.fertility[ti] = Math.max(0.35, world.fertility[ti] - 0.35 * f);
            world.snowCover[ti] = 0;
          } else if (world.elev[ti] >= climate.seaLevel && world.veg[ti] > 0.25) {
            world.fire[ti] = 0.9;
          }
        }
      }

      const killRad = radius * 1.28;
      let killed = 0;
      for (let i = 0; i < eco.agents.length; i++) {
        const a = eco.agents[i];
        if (!a.alive) continue;
        let dx = a.x - cx;
        if (dx > W * 0.5) dx -= W;
        if (dx < -W * 0.5) dx += W;
        const dy = a.y - cy;
        const d = Math.hypot(dx, dy);
        if (d <= killRad) {
          const killProb = d <= radius * 0.8 ? 0.98 : 0.72;
          if (sim.rng.next() < killProb) {
            a.alive = false;
            eco.recordDeath(a.speciesId, 'disaster');
            killed++;
          }
        }
      }

      eco.agents = eco.agents.filter((a) => a.alive);
      eco.recentDisasterCause = { cause: `${label}衝突（${loc}）`, year: sim.year };
      eco.triggerRadiationBoost(45);
      eco.recomputeSpeciesStats(sim.year, climate, (type, payload) => sim.handleEcoEvent(type, payload), true);

      climate.aerosol = ME.clamp(climate.aerosol + aerosolAdd, 0, 1.15);
      world.recomputeRegions(climate.seaLevel, false);
      climate.updateClimate(world, sim.year, sim.tickInYear, sim.rng, false);

      const afterCounts = eco.getCounts();
      const afterTemp = climate.meanTemp;
      const herbPct = beforeCounts.herbivore > 0
        ? Math.round(((afterCounts.herbivore - beforeCounts.herbivore) / beforeCounts.herbivore) * 100)
        : 0;
      const totalPct = beforeCounts.totalAgents > 0
        ? Math.round(((afterCounts.totalAgents - beforeCounts.totalAgents) / beforeCounts.totalAgents) * 100)
        : 0;
      const dTemp = (afterTemp - beforeTemp).toFixed(1);

      this.pushVFX({ type: 'meteor', x: cx + 0.5, y: cy + 0.5, radius, power: p, maxAge: 2.2 });

      const text = `${label}が${loc}へ衝突（半径${Math.round(radius)}セル）。生物損耗 ${killed}体（総個体数 ${totalPct}%、草食獣 ${herbPct}%）、エアロゾル噴出により気温 ${dTemp}°C 変動。`;
      sim.addChronicle('meteor', text, { x: cx, y: cy, severity: p >= 2 ? 'high' : 'mid' });

      return { killed, herbPct, totalPct, beforeTemp, afterTemp, aerosol: climate.aerosol };
    }

    triggerRain(sim, x, y, radius = 6.5) {
      const world = sim.world;
      const climate = sim.climate;
      const eco = sim.eco;
      const W = world.W;
      const H = world.H;
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      const rInt = Math.ceil(radius);

      let floodedCells = 0;
      let greenedCells = 0;

      for (let dy = -rInt; dy <= rInt; dy++) {
        const ty = cy + dy;
        if (ty < 0 || ty >= H) continue;
        for (let dx = -rInt; dx <= rInt; dx++) {
          const d = Math.hypot(dx, dy);
          if (d > radius) continue;
          const tx = ME.wrapX(cx + dx);
          const ti = ty * W + tx;
          const f = 1 - d / radius;

          world.rainBoost[ti] = ME.clamp(world.rainBoost[ti] + 0.42 * f, -0.5, 0.85);
          world.moisture[ti] = ME.clamp(world.moisture[ti] + 0.35 * f, 0, 1);
          world.fire[ti] = 0;

          if (world.elev[ti] >= climate.seaLevel) {
            if (world.burnTimer[ti] > 0) {
              world.burnTimer[ti] = Math.max(0, world.burnTimer[ti] - 6);
            } else if (climate.landPlantStage >= 1) {
              world.veg[ti] = Math.min(0.95, world.veg[ti] + 0.14 * f);
              if (world.veg[ti] > 0.14 && world.vegStage[ti] === 0) world.vegStage[ti] = 1;
              greenedCells++;
            }
            if (world.rainBoost[ti] > 0.62 && world.elev[ti] - climate.seaLevel < 0.16) {
              world.floodTimer[ti] = Math.max(world.floodTimer[ti], 10);
              floodedCells++;
            }
          }
        }
      }

      let floodLosses = 0;
      if (floodedCells >= 6) {
        for (let i = 0; i < eco.agents.length; i++) {
          const a = eco.agents[i];
          if (!a.alive || ME.isMarineGuild(a.guild) || a.guild === ME.GUILD.FLYING) continue;
          const ax = ME.wrapX(Math.floor(a.x));
          const ay = ME.clampY(Math.floor(a.y));
          if (world.floodTimer[ay * W + ax] > 0 && sim.rng.next() < 0.42) {
            a.alive = false;
            eco.recordDeath(a.speciesId, 'disaster');
            floodLosses++;
          }
        }
        if (floodLosses > 0) {
          eco.agents = eco.agents.filter((a) => a.alive);
          eco.recomputeSpeciesStats(sim.year, climate, (type, payload) => sim.handleEcoEvent(type, payload), true);
        }
      }

      climate.classifyTerrain(world);
      world.dirtyTerrain = true;
      this.pushVFX({ type: 'rain', x: cx + 0.5, y: cy + 0.5, radius, maxAge: 1.6 });

      const loc = world.getLocationName(cx, cy);
      if (floodedCells >= 6) {
        sim.addChronicle(
          'flood',
          `${loc}で集中豪雨に伴う洪水発生（浸水 ${floodedCells}セル、低地生物損耗 ${floodLosses}体）。`,
          { x: cx, y: cy, severity: 'mid' }
        );
      } else if (!sim._rainLogCooldown || sim.totalTicks - sim._rainLogCooldown >= 6) {
        sim._rainLogCooldown = sim.totalTicks;
        sim.addChronicle(
          'rain',
          `${loc}へ降水介入を実施（緑化域 ${greenedCells}セル、土壌湿度上昇）。`,
          { x: cx, y: cy, severity: 'low' }
        );
      }

      return { greenedCells, floodedCells, floodLosses };
    }

    triggerDrought(sim, x, y, radius = 8.5) {
      const world = sim.world;
      const climate = sim.climate;
      const W = world.W;
      const H = world.H;
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      const rInt = Math.ceil(radius);

      let dried = 0;
      for (let dy = -rInt; dy <= rInt; dy++) {
        const ty = cy + dy;
        if (ty < 0 || ty >= H) continue;
        for (let dx = -rInt; dx <= rInt; dx++) {
          const d = Math.hypot(dx, dy);
          if (d > radius) continue;
          const tx = ME.wrapX(cx + dx);
          const ti = ty * W + tx;
          const f = 1 - d / radius;
          world.rainBoost[ti] = ME.clamp(world.rainBoost[ti] - 0.52 * f, -0.65, 0.5);
          world.moisture[ti] = ME.clamp(world.moisture[ti] - 0.40 * f, 0.03, 1);
          if (world.elev[ti] >= climate.seaLevel) {
            world.veg[ti] = Math.max(0, world.veg[ti] - 0.22 * f);
            world.floodTimer[ti] = 0;
            dried++;
          }
        }
      }

      climate.classifyTerrain(world);
      world.dirtyTerrain = true;
      this.pushVFX({ type: 'drought', x: cx + 0.5, y: cy + 0.5, radius, maxAge: 1.5 });
      const loc = world.getLocationName(cx, cy);
      sim.addChronicle(
        'drought',
        `${loc}で広域干ばつを誘発（乾燥域 ${dried}セル、植生後退・火災リスク上昇）。`,
        { x: cx, y: cy, severity: 'mid' }
      );
      return { dried };
    }

    triggerKaiju(sim, x, y, variant = null) {
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      // During Primordial Ocean era (before landfall), favor marine kaiju if clicked near water or automatically
      let forced = variant;
      if (!forced && sim.eco.milestones.landfall === null && sim.world.elev[cy * sim.world.W + cx] < sim.climate.seaLevel) {
        forced = { morph: 'marine' };
      }
      const k = sim.eco.spawnKaiju(cx + 0.5, cy + 0.5, sim.world, sim.climate, sim.year, sim.rng, forced);
      const loc = sim.world.getLocationName(cx, cy);
      const morphJp = { terrestrial: '陸上型', flying: '飛行型', marine: '海棲型' }[k.morph];
      const behJp = k.behavior === 'predator' ? '捕食性' : '無差別破壊性';

      this.pushVFX({ type: 'roar', x: k.x, y: k.y, radius: 9, maxAge: 1.6 });
      sim.addChronicle(
        'kaiju',
        `${loc}に${k.name}（${morphJp}・${behJp}）が出現。自律活動を開始。`,
        { x: cx, y: cy, severity: 'high' }
      );
      return k;
    }

    triggerVolcano(sim, x, y) {
      const world = sim.world;
      const climate = sim.climate;
      const eco = sim.eco;
      const W = world.W;
      const H = world.H;
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      const ci = cy * W + cx;
      const loc = world.getLocationName(cx, cy);

      world.elev[ci] = Math.min(0.88, Math.max(climate.seaLevel + 0.36, world.elev[ci] + 0.28));
      world.volcanoMask[ci] = 1;

      const lavaRad = 3.2;
      const ashRad = 8.0;
      const rInt = Math.ceil(ashRad);

      for (let dy = -rInt; dy <= rInt; dy++) {
        const ty = cy + dy;
        if (ty < 0 || ty >= H) continue;
        for (let dx = -rInt; dx <= rInt; dx++) {
          const d = Math.hypot(dx, dy);
          if (d > ashRad) continue;
          const tx = ME.wrapX(cx + dx);
          const ti = ty * W + tx;
          if (d <= lavaRad) {
            const f = 1 - d / lavaRad;
            world.elev[ti] = Math.min(0.88, world.elev[ti] + 0.10 * f);
            world.veg[ti] = 0;
            world.vegStage[ti] = 0;
            world.burnTimer[ti] = Math.max(world.burnTimer[ti], Math.round(24 + 16 * f));
            world.fertility[ti] = Math.min(1.85, Math.max(world.fertility[ti], 1.55));
          } else if (world.elev[ti] >= climate.seaLevel) {
            const f = 1 - (d - lavaRad) / (ashRad - lavaRad);
            world.veg[ti] *= 1 - 0.65 * f;
            world.fertility[ti] = Math.min(1.80, world.fertility[ti] + 0.45 * f);
            if (world.moisture[ti] < 0.40 && world.veg[ti] > 0.25 && sim.rng.next() < 0.25) {
              world.fire[ti] = 0.85;
            }
          }
        }
      }

      let killed = 0;
      for (let i = 0; i < eco.agents.length; i++) {
        const a = eco.agents[i];
        if (!a.alive) continue;
        let dx = a.x - cx;
        if (dx > W * 0.5) dx -= W;
        if (dx < -W * 0.5) dx += W;
        const dy = a.y - cy;
        if (Math.hypot(dx, dy) <= lavaRad * 1.45) {
          a.alive = false;
          eco.recordDeath(a.speciesId, 'disaster');
          killed++;
        }
      }
      eco.agents = eco.agents.filter((a) => a.alive);
      eco.recentDisasterCause = { cause: `火山噴火（${loc}）`, year: sim.year };
      eco.triggerRadiationBoost(30);
      eco.recomputeSpeciesStats(sim.year, climate, (type, payload) => sim.handleEcoEvent(type, payload), true);

      climate.aerosol = ME.clamp(climate.aerosol + 0.34, 0, 1.15);
      climate.co2 = ME.clamp(climate.co2 + 24, 140, 1400);
      world.recomputeRegions(climate.seaLevel, false);
      climate.updateClimate(world, sim.year, sim.tickInYear, sim.rng, false);

      this.pushVFX({ type: 'volcano', x: cx + 0.5, y: cy + 0.5, radius: ashRad, maxAge: 2.0 });
      sim.addChronicle(
        'volcano',
        `${loc}で火山噴火を観測。溶岩流出・火山灰降下（生物損耗 ${killed}体、周辺土壌肥沃度 +55%）。`,
        { x: cx, y: cy, severity: 'high' }
      );
      return { killed, aerosol: climate.aerosol };
    }

    triggerFire(sim, x, y) {
      const world = sim.world;
      const climate = sim.climate;
      const W = world.W;
      const H = world.H;
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));
      let ignited = 0;

      for (let dy = -2; dy <= 2; dy++) {
        const ty = cy + dy;
        if (ty < 0 || ty >= H) continue;
        for (let dx = -2; dx <= 2; dx++) {
          if (dx * dx + dy * dy > 5) continue;
          const tx = ME.wrapX(cx + dx);
          const ti = ty * W + tx;
          if (world.elev[ti] >= climate.seaLevel && world.veg[ti] > 0.14 && world.burnTimer[ti] === 0) {
            world.fire[ti] = 0.95;
            ignited++;
          }
        }
      }

      world.dirtyTerrain = true;
      this.pushVFX({ type: 'lightning', x: cx + 0.5, y: cy + 0.5, radius: 3.5, maxAge: 0.9 });
      const loc = world.getLocationName(cx, cy);
      if (ignited > 0) {
        sim.addChronicle(
          'fire',
          `${loc}で落雷による山火事が発生（初期着火 ${ignited}セル）。`,
          { x: cx, y: cy, severity: 'mid' }
        );
      }
      return { ignited };
    }

    setIceAge(sim, active) {
      const climate = sim.climate;
      if (climate.iceAgeActive === active) return { active };
      climate.iceAgeActive = active;
      sim.eco.triggerRadiationBoost(55);
      if (active) {
        sim.eco.recentDisasterCause = { cause: '寒冷死・氷河期', year: sim.year };
        sim.addChronicle(
          'iceAge',
          `氷河期へ移行。全球気温の大幅低下と海面低下が進行中（現在平均 ${climate.meanTemp.toFixed(1)}°C）。`,
          { severity: 'high' }
        );
      } else {
        sim.addChronicle(
          'warming',
          `氷河期が終結。間氷期への温暖化と氷床融解を開始（現在平均 ${climate.meanTemp.toFixed(1)}°C）。`,
          { severity: 'mid' }
        );
      }
      return { active };
    }

    triggerWarming(sim, deltaCO2 = 150, deltaForcing = 1.6) {
      const climate = sim.climate;
      if (climate.iceAgeActive) climate.iceAgeActive = false;
      const beforeTemp = climate.meanTemp;
      climate.co2 = ME.clamp(climate.co2 + deltaCO2, 140, 1400);
      climate.warmingForcing = ME.clamp(climate.warmingForcing + deltaForcing, -4, 9.5);
      climate.updateClimate(sim.world, sim.year, sim.tickInYear, sim.rng, false);
      const afterTemp = climate.meanTemp;
      sim.eco.recentDisasterCause = { cause: '高温死・温暖化', year: sim.year };
      sim.eco.triggerRadiationBoost(45);

      sim.addChronicle(
        'warming',
        `温暖化介入を実施。CO2濃度 ${Math.round(climate.co2)}ppm、平均気温 ${beforeTemp.toFixed(1)}°C → ${afterTemp.toFixed(1)}°C（海面上昇が進行）。`,
        { severity: 'mid' }
      );
      return { co2: climate.co2, beforeTemp, afterTemp };
    }

    triggerReintroduce(sim, x, y, speciesId = null, count = 16) {
      const world = sim.world;
      const climate = sim.climate;
      const eco = sim.eco;
      const W = world.W;
      const H = world.H;

      let sp = speciesId ? eco.speciesMap.get(speciesId) : null;
      if (!sp) {
        sp = eco.species.find((s) => s.extinctYear !== null) || eco.species[0];
      }
      if (!sp) return { spawned: 0 };

      const isMarine = ME.isMarineGuild(sp.guild);
      const isFlying = sp.guild === ME.GUILD.FLYING;
      const cx = ME.wrapX(Math.floor(x));
      const cy = ME.clampY(Math.floor(y));

      let anchorX = isFlying ? cx : -1;
      let anchorY = isFlying ? cy : -1;
      for (let r = 0; r <= 14 && anchorX === -1; r++) {
        for (let dy = -r; dy <= r && anchorX === -1; dy++) {
          const ty = cy + dy;
          if (ty < 1 || ty >= H - 1) continue;
          for (let dx = -r; dx <= r; dx++) {
            const tx = ME.wrapX(cx + dx);
            const ti = ty * W + tx;
            const ok = isMarine ? world.elev[ti] < climate.seaLevel : world.elev[ti] >= climate.seaLevel;
            if (ok) {
              anchorX = tx;
              anchorY = ty;
              break;
            }
          }
        }
      }

      if (anchorX === -1) return { spawned: 0, speciesId: sp.id };

      let spawned = 0;
      for (let k = 0; k < count; k++) {
        const sx = ME.wrapX(anchorX + sim.rng.range(-1.8, 1.8));
        const sy = ME.clamp(anchorY + sim.rng.range(-1.8, 1.8), 1, H - 2);
        const si = Math.floor(sy) * W + Math.floor(sx);
        const ok = isFlying || (isMarine ? world.elev[si] < climate.seaLevel : world.elev[si] >= climate.seaLevel);
        const fx = ok ? sx : anchorX + 0.5;
        const fy = ok ? sy : anchorY + 0.5;
        const ag = eco.spawnAgent(sp.id, fx, fy, sp.baseTraits, sim.rng, world, false);
        if (ag) {
          ag.age = 1.8;
          ag.energy = sp.guild === ME.GUILD.GIANT ? 110 : 74;
          spawned++;
        }
      }

      eco.recomputeSpeciesStats(sim.year, climate, null, true);
      this.pushVFX({ type: 'reintroduce', x: anchorX + 0.5, y: anchorY + 0.5, radius: 4.5, maxAge: 1.3 });
      const loc = world.getLocationNameForGuild(anchorX, anchorY, isMarine);
      sim.addChronicle(
        'reintroduce',
        `${loc}へ「${sp.name}」を再導入（放流個体数 ${spawned}体）。`,
        { x: anchorX, y: anchorY, severity: 'low' }
      );
      return { spawned, speciesId: sp.id, speciesName: sp.name, x: anchorX, y: anchorY };
    }
  }

  ME.EventSystem = EventSystem;
})(window);
