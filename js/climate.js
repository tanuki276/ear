(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});
  const T = ME.TERRAIN;

  class ClimateSystem {
    constructor() {
      this.co2 = 280;            // ppm (baseline 280)
      this.aerosol = 0.0;        // 0..1 volcanic/meteor cooling dust
      this.iceAgeActive = false;
      this.iceAgeStrength = 0.0; // smooth 0..1 ramp over ~20 years
      this.warmingForcing = 0.0; // extra player warming offset (°C)
      this.globalPrecipMod = 1.0;

      this.seaLevel = 0.0;       // -0.11 (ice age) .. +0.10 (hothouse)
      this.lastRegionSeaLevel = 0.0;
      this.meanTemp = 14.5;
      this.meanPrecip = 100;     // % index
      this.iceFraction = 0.10;
      this.dayPhase = 0.35;      // 0..1 (0.5 = noon, 0/1 = midnight)

      this.activeWildfires = 0;
      this.wildfireAreaAccum = 0;
      this.wildfireCenterX = 0;
      this.wildfireCenterY = 0;
      this.wildfireReportCooldown = 0;
    }

    initWorldClimate(world) {
      // Run one clean climate initialization and seed lush initial vegetation & plankton
      this.updateClimate(world, 0, 3, null, true); // spring start
      const N = world.N;
      for (let i = 0; i < N; i++) {
        const e = world.elev[i];
        const temp = world.temp[i];
        const moist = world.moisture[i];
        if (e < this.seaLevel) {
          world.veg[i] = 0;
          world.vegStage[i] = 0;
          const tempOpt = Math.max(0.15, 1 - Math.abs(temp - 14) / 26);
          world.plankton[i] = ME.clamp(0.35 + world.upwelling[i] * 0.45 * tempOpt, 0.08, 0.92);
        } else {
          world.plankton[i] = 0;
          if (temp > 1 && moist > 0.22 && e < 0.48) {
            const suitability = ME.clamp((moist - 0.16) / 0.65, 0, 1) * ME.clamp(1 - Math.abs(temp - 18) / 22, 0.1, 1);
            world.veg[i] = ME.clamp(suitability * 0.88, 0.05, 0.92);
            world.vegStage[i] = world.veg[i] > 0.62 ? 3 : world.veg[i] > 0.32 ? 2 : 1;
          } else if (temp > -2 && moist > 0.15 && e < 0.52) {
            world.veg[i] = 0.14;
            world.vegStage[i] = 1;
          } else {
            world.veg[i] = 0;
            world.vegStage[i] = 0;
          }
        }
      }
      this.classifyTerrain(world);
    }

    updateClimate(world, year, tickInYear, rng, initOnly = false, onWildfireEvent = null) {
      const W = world.W;
      const H = world.H;
      const N = world.N;

      // 1. Global atmospheric state evolution
      if (!initOnly) {
        // Ice age smoothly ramps over ~18 years (216 ticks)
        const targetIce = this.iceAgeActive ? 1.0 : 0.0;
        const rampRate = this.iceAgeActive ? 0.009 : 0.012;
        this.iceAgeStrength += (targetIce - this.iceAgeStrength) * rampRate;
        if (Math.abs(targetIce - this.iceAgeStrength) < 0.001) this.iceAgeStrength = targetIce;

        // Atmospheric aerosols settle exponentially (~3-5 year half-life)
        this.aerosol *= 0.975;
        if (this.aerosol < 0.001) this.aerosol = 0;

        // CO2 slow natural carbon-silicate weathering drift back toward 280 ppm (very slow, centuries)
        this.co2 += (280 - this.co2) * 0.00045;
        // Ice age draws down CO2 slightly; warming releases CO2 slightly
        if (this.iceAgeActive && this.co2 > 190) this.co2 -= 0.12;
        this.co2 = ME.clamp(this.co2, 140, 1400);

        // Warming forcing decays slowly only if not sustained
        this.warmingForcing *= 0.9992;
      }

      // Radiative forcing (°C)
      const co2Forcing = 3.2 * Math.log2(this.co2 / 280);
      const iceAgeForcing = -9.6 * this.iceAgeStrength;
      const aerosolCooling = -10.5 * this.aerosol;
      const albedoFeedback = (0.11 - this.iceFraction) * 6.5; // more ice -> cooler
      const globalOffset = co2Forcing + iceAgeForcing + aerosolCooling + this.warmingForcing + albedoFeedback;

      // Target sea level responds with glacial inertia to globalOffset
      if (!initOnly) {
        const targetSea = ME.clamp(globalOffset * 0.0105, -0.105, 0.095);
        this.seaLevel += (targetSea - this.seaLevel) * 0.014;
        if (Math.abs(this.seaLevel - this.lastRegionSeaLevel) >= 0.012) {
          world.recomputeRegions(this.seaLevel, false);
          this.lastRegionSeaLevel = this.seaLevel;
        }
      }

      // Seasonal phase: tick 0 = Jan (winter NH), tick 6 = Jul (summer NH)
      const seasonAngle = ((tickInYear - 3) / ME.TICKS_PER_YEAR) * Math.PI * 2; // +1 in NH summer (tick 6), -1 in NH winter (tick 0)
      const seasonSin = Math.sin(seasonAngle);

      // 2. Temperature per cell (latitude x season x globalOffset x elevation)
      let tempSum = 0;
      const seaLevel = this.seaLevel;

      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        const signedLat = 1 - 2 * ny; // +1 north pole .. -1 south pole
        const absLat = Math.abs(signedLat);
        // Realistic Earth latitudinal temperature profile: ~31°C equator, ~-8°C poles -> ~14.8°C global mean
        const latTemp = 31.2 - 39.0 * Math.pow(absLat, 1.52);
        // Seasonal swing grows with latitude
        const seasonalSwing = signedLat * seasonSin * (3.5 + 13.0 * absLat);

        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const e = world.elev[i];
          const isLand = e >= seaLevel;
          const alt = isLand ? Math.max(0, e - seaLevel) : 0;
          const lapse = alt * 26.0; // Mountains are significantly colder
          const modSeason = isLand ? seasonalSwing : seasonalSwing * 0.42;

          // Subtle volcanic heat on active volcano/fresh lava
          const lavaHeat = world.burnTimer[i] > 18 ? 6.0 : 0;

          const t = latTemp + modSeason + globalOffset - lapse + lavaHeat;
          world.temp[i] = t;
          tempSum += t;
        }
      }
      this.meanTemp = tempSum / N;

      // 3. Moisture & Orographic Rain Shadow (prevailing winds carry moisture from ocean over mountains)
      let precipSum = 0;
      const warmEvapFactor = ME.clamp(1.0 + (this.meanTemp - 14.8) * 0.022 - this.aerosol * 0.25, 0.55, 1.35);

      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        const absLat = Math.abs(ny - 0.5) * 2;
        // ITCZ wet belt near equator + mid-latitude storm track; subtropical dry belt ~0.22-0.40
        const latMoistBase =
          absLat < 0.16 ? 0.92 :
          absLat < 0.36 ? 0.46 + (absLat - 0.16) * 0.65 :
          absLat < 0.76 ? 0.80 : 0.56;

        // Seasonal monsoon shift
        const itczShift = Math.sin(seasonAngle) * 0.08 * (1 - 2 * ny);

        // Prevailing wind direction: trade winds westward near equator, westerlies eastward in mid-latitudes
        const windDir = absLat < 0.34 ? -1 : 1;
        let airMoist = 0.86 * warmEvapFactor;

        // Double wrap pass for seamless cylindrical rain shadow
        const startX = windDir > 0 ? 0 : W - 1;
        for (let step = 0; step < W + 24; step++) {
          const x = ME.wrapX(startX + windDir * step);
          const i = y * W + x;
          const e = world.elev[i];
          const prevX = ME.wrapX(x - windDir);
          const prevE = world.elev[y * W + prevX];

          if (e < seaLevel) {
            const icePenalty = world.temp[i] < -2 ? 0.45 : 1.0;
            airMoist = Math.min(1.0, airMoist + 0.18 * warmEvapFactor * icePenalty);
            if (step >= 24) {
              world.moisture[i] = 1.0;
            }
          } else {
            const slope = Math.max(0, e - prevE);
            // Orographic lift dumps rain on windward slope & depletes air mass for leeward rain shadow!
            const oroRain = slope * 2.4;
            const localM = ME.clamp(
              airMoist * 0.82 * (0.58 + 0.52 * latMoistBase) + oroRain + itczShift + world.rainBoost[i],
              0.04,
              1.0
            );
            airMoist = Math.max(0.18, airMoist - 0.022 - oroRain * 0.85);
            if (step >= 24) {
              world.moisture[i] = localM;
              precipSum += localM;
            }
          }
        }
      }

      // Compute precip index relative to baseline (~100%)
      const landApprox = Math.max(1, world.landCount || N * 0.42);
      this.meanPrecip = Math.round((precipSum / landApprox) * 185);

      if (initOnly) return;

      // 4. Vegetation growth, succession, snow cover, plankton, wildfires, & decay of local anomalies
      this.updateBiomesAndFire(world, year, tickInYear, rng, onWildfireEvent);
      this.classifyTerrain(world);
      world.dirtyTerrain = true;
    }

    updateBiomesAndFire(world, year, tickInYear, rng, onWildfireEvent) {
      const W = world.W;
      const H = world.H;
      const N = world.N;
      const seaLevel = this.seaLevel;

      const nextFire = new Float32Array(N);
      let fireCells = 0;
      let fireSumX = 0;
      let fireSumY = 0;

      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        const signedLat = 1 - 2 * ny;
        // Seasonal daylight factor (higher in local spring/summer)
        const seasonAngle = ((tickInYear - 3) / ME.TICKS_PER_YEAR) * Math.PI * 2;
        const lightFactor = ME.clamp(0.75 + 0.35 * signedLat * Math.sin(seasonAngle) - this.aerosol * 0.45, 0.15, 1.15);

        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const e = world.elev[i];
          const t = world.temp[i];
          const m = world.moisture[i];

          // Decay rain/drought boost & flood timers
          if (world.rainBoost[i] !== 0) {
            world.rainBoost[i] *= 0.93;
            if (Math.abs(world.rainBoost[i]) < 0.01) world.rainBoost[i] = 0;
          }
          if (world.floodTimer[i] > 0) {
            world.floodTimer[i] = Math.max(0, world.floodTimer[i] - 1);
          }

          // Slow crater weathering over centuries
          if (world.craterMask[i] > 0 && tickInYear === 0 && rng.next() < 0.03) {
            world.craterMask[i] = Math.max(0, world.craterMask[i] - 1);
          }

          // MARINE CELL
          if (e < seaLevel) {
            world.veg[i] *= 0.5;
            world.vegStage[i] = 0;
            world.fire[i] = 0;
            world.snowCover[i] = t < -2.5 ? Math.min(1, world.snowCover[i] + 0.25) : Math.max(0, world.snowCover[i] - 0.35);

            // Phytoplankton logistic growth driven by upwelling, light, & unfrozen water
            const iceBlock = t < -2.5 ? 0.12 : 1.0;
            const tempSuit = ME.clamp(1 - Math.abs(t - 15) / 28, 0.12, 1.0);
            const K = ME.clamp((0.28 + world.upwelling[i] * 0.65) * tempSuit * iceBlock * lightFactor, 0.05, 0.96);
            const p = world.plankton[i];
            const growth = 0.19 * p * (1 - p / Math.max(0.06, K)) + (p < 0.06 ? 0.014 * K : 0);
            world.plankton[i] = ME.clamp(p + growth, 0.02, 0.96);
            continue;
          }

          // LAND CELL
          world.plankton[i] = 0;

          // Snow accumulation & melt
          if (t < 0.5) {
            world.snowCover[i] = Math.min(1, world.snowCover[i] + 0.22 * (0.4 + m));
          } else {
            world.snowCover[i] = Math.max(0, world.snowCover[i] - 0.14 * (t / 4));
          }

          // Burn timer cooling
          if (world.burnTimer[i] > 0) {
            world.burnTimer[i] = Math.max(0, world.burnTimer[i] - 1);
            world.veg[i] = 0;
            world.vegStage[i] = 0;
            // Volcanic ash leaves fertile soil once cooled
            if (world.burnTimer[i] === 0 && world.volcanoMask[i] === 0 && world.fertility[i] < 1.0) {
              world.fertility[i] = Math.min(1.0, world.fertility[i] + 0.05);
            }
            continue;
          }

          // Fertility recovery slowly toward 1.0 (or stays elevated if volcanic > 1.0, slowly decaying over centuries)
          if (world.fertility[i] < 0.98) {
            world.fertility[i] += 0.004;
          } else if (world.fertility[i] > 1.05) {
            world.fertility[i] -= 0.0006;
          }

          // Active wildfire spread & burn-out
          if (world.fire[i] > 0) {
            fireCells++;
            fireSumX += x;
            fireSumY += y;
            world.veg[i] = Math.max(0, world.veg[i] - 0.35);
            if (world.veg[i] <= 0.04 || m > 0.72 || t < 2 || world.floodTimer[i] > 0) {
              // Fire burns out leaving scorched ground (takes ~1.5-2.5 years to start succession)
              if (world.veg[i] <= 0.05) {
                world.burnTimer[i] = 16;
                world.vegStage[i] = 0;
              }
              nextFire[i] = 0;
            } else {
              nextFire[i] = Math.max(0, world.fire[i] - 0.32);
              // Spread to dry vegetated neighbors
              const dirs = [
                y * W + ME.wrapX(x + 1),
                y * W + ME.wrapX(x - 1),
                ME.clampY(y - 1) * W + x,
                ME.clampY(y + 1) * W + x,
              ];
              for (let d = 0; d < 4; d++) {
                const ni = dirs[d];
                if (
                  world.elev[ni] >= seaLevel &&
                  world.veg[ni] > 0.24 &&
                  world.fire[ni] === 0 &&
                  world.burnTimer[ni] === 0 &&
                  world.snowCover[ni] < 0.2
                ) {
                  const dryFactor = ME.clamp((0.52 - world.moisture[ni]) / 0.34, 0.05, 1.0);
                  const prob = dryFactor * (0.34 + 0.40 * world.veg[ni]);
                  if (rng.next() < prob) {
                    nextFire[ni] = 0.85;
                  }
                }
              }
            }
          } else {
            // Natural lightning ignition in dry, warm forests/shrubs
            if (
              world.veg[i] > 0.28 &&
              m < 0.54 &&
              t > 18 &&
              world.snowCover[i] < 0.05 &&
              world.floodTimer[i] === 0 &&
              rng.next() < 0.00045 * (0.56 - m) * 4.0
            ) {
              nextFire[i] = 0.9;
              fireCells++;
              fireSumX += x;
              fireSumY += y;
            }
          }

          // Vegetation growth & ecological succession (0=bare -> 1=grass -> 2=shrub -> 3=forest)
          const altPenalty = e - seaLevel > 0.44 ? ME.clamp(1 - (e - seaLevel - 0.44) * 4.5, 0, 1) : 1;
          const tempFactor =
            t < -1 ? 0 :
            t < 8 ? (t + 1) / 9 :
            t <= 28 ? 1.0 :
            ME.clamp(1 - (t - 28) / 20, 0, 1);
          const moistFactor = ME.clamp((m - 0.12) / 0.52, 0, 1);
          const snowPenalty = 1 - world.snowCover[i] * 0.72;
          const craterPenalty = world.craterMask[i] > 40 ? 0.55 : 1.0;

          const Kveg = ME.clamp(
            tempFactor * moistFactor * altPenalty * world.fertility[i] * craterPenalty * 0.95,
            0,
            0.98
          );

          let v = world.veg[i];
          if (Kveg > 0.04) {
            const growRate = 0.21 * lightFactor * snowPenalty * world.fertility[i];
            if (v < Kveg) {
              v += growRate * Math.max(0.04, v) * (1 - v / Kveg) + (v < 0.05 ? 0.018 * Kveg : 0);
            } else {
              // Seasonal winter dieback or drought dieback
              v -= (v - Kveg) * 0.08;
            }
          } else {
            // Cold/arid dieback
            v = Math.max(0, v - 0.06);
          }

          world.veg[i] = ME.clamp(v, 0, 0.98);

          // Succession stage transitions (gradual: grassland -> shrub -> forest)
          const st = world.vegStage[i];
          if (v < 0.07) {
            world.vegStage[i] = 0;
          } else if (st === 0 && v >= 0.12) {
            world.vegStage[i] = 1;
          } else if (st === 1 && v >= 0.38 && m > 0.28 && rng.next() < 0.08) {
            world.vegStage[i] = 2;
          } else if (st === 2 && v >= 0.64 && m > 0.42 && t > 5 && rng.next() < 0.05) {
            world.vegStage[i] = 3;
          } else if (st === 3 && (v < 0.42 || m < 0.25)) {
            world.vegStage[i] = 2;
          } else if (st === 2 && v < 0.20) {
            world.vegStage[i] = 1;
          }
        }
      }

      // Apply nextFire
      for (let i = 0; i < N; i++) {
        world.fire[i] = nextFire[i];
      }

      this.activeWildfires = fireCells;
      if (this.wildfireReportCooldown > 0) this.wildfireReportCooldown--;

      if (fireCells > 0) {
        this.wildfireAreaAccum += fireCells;
        this.wildfireCenterX = fireSumX / fireCells;
        this.wildfireCenterY = fireSumY / fireCells;
      } else if (this.wildfireAreaAccum >= 10 && this.wildfireReportCooldown === 0) {
        if (onWildfireEvent) {
          onWildfireEvent({
            x: Math.round(this.wildfireCenterX),
            y: Math.round(this.wildfireCenterY),
            burnedCells: Math.round(this.wildfireAreaAccum),
          });
        }
        this.wildfireAreaAccum = 0;
        this.wildfireReportCooldown = 24;
      } else if (fireCells === 0) {
        this.wildfireAreaAccum = Math.max(0, this.wildfireAreaAccum - 1);
      }
    }

    classifyTerrain(world) {
      const N = world.N;
      const seaLevel = this.seaLevel;
      let land = 0;
      let ice = 0;
      let forest = 0;
      let desert = 0;

      for (let i = 0; i < N; i++) {
        const e = world.elev[i];
        const t = world.temp[i];
        const m = world.moisture[i];
        const v = world.veg[i];

        if (e < seaLevel) {
          if (t < -3.2 && world.snowCover[i] > 0.45) {
            world.terrain[i] = T.ICE;
            ice++;
          } else if (e > seaLevel - 0.14) {
            world.terrain[i] = T.SHALLOW_SEA;
          } else {
            world.terrain[i] = T.DEEP_OCEAN;
          }
          continue;
        }

        land++;
        if (world.volcanoMask[i] === 1) {
          world.terrain[i] = T.VOLCANO;
        } else if (world.burnTimer[i] > 0 || world.fire[i] > 0) {
          world.terrain[i] = T.SCORCHED;
        } else if (world.craterMask[i] > 90 && v < 0.25) {
          world.terrain[i] = T.CRATER;
        } else if (t < -6.5) {
          world.terrain[i] = T.ICE;
          ice++;
        } else if (t < 0.2 || world.snowCover[i] > 0.58) {
          world.terrain[i] = T.SNOW;
          ice++;
        } else if (e - seaLevel > 0.44) {
          world.terrain[i] = T.MOUNTAIN;
        } else if (m < 0.24 && v < 0.18 && t > 14) {
          world.terrain[i] = T.DESERT;
          desert++;
        } else if (world.vegStage[i] >= 3 && v >= 0.54) {
          world.terrain[i] = T.FOREST;
          forest++;
        } else {
          world.terrain[i] = T.PLAINS;
        }
      }

      world.landCount = land;
      world.iceCount = ice;
      world.forestCount = forest;
      world.desertCount = desert;
      this.iceFraction = ice / N;
    }

    serialize() {
      return {
        co2: this.co2,
        aerosol: this.aerosol,
        iceAgeActive: this.iceAgeActive,
        iceAgeStrength: this.iceAgeStrength,
        warmingForcing: this.warmingForcing,
        globalPrecipMod: this.globalPrecipMod,
        seaLevel: this.seaLevel,
        lastRegionSeaLevel: this.lastRegionSeaLevel,
        meanTemp: this.meanTemp,
        meanPrecip: this.meanPrecip,
        iceFraction: this.iceFraction,
        dayPhase: this.dayPhase,
      };
    }

    deserialize(d) {
      if (!d) return;
      Object.assign(this, d);
    }
  }

  ME.ClimateSystem = ClimateSystem;
})(window);
