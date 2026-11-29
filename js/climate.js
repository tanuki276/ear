(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});
  const T = ME.TERRAIN;

  class ClimateSystem {
    constructor() {
      this.co2 = 280;            // ppm (baseline 280)
      this.aerosol = 0.0;        // 0..1 volcanic/meteor cooling dust
      this.iceAgeActive = false;
      this.iceAgeStrength = 0.0; // smooth 0..1 ramp over ~18 years
      this.warmingForcing = 0.0; // extra player warming offset (°C)
      this.globalPrecipMod = 1.0;

      this.seaLevel = 0.0;       // -0.105 (ice age) .. +0.095 (hothouse)
      this.lastRegionSeaLevel = 0.0;
      this.meanTemp = 14.5;
      this.meanPrecip = 100;     // % index
      this.iceFraction = 0.08;
      this.dayPhase = 0.35;      // 0..1 (0.5 = noon, 0/1 = midnight)

      // Primordial Plant Landfall state: 0 = barren land, 1 = coastal colonization, 2 = inland expansion
      this.landPlantStage = 0;
      this.coastalAlgaeAccum = 0;
      this.plantLandfallYear = null;

      this.activeWildfires = 0;
      this.wildfireAreaAccum = 0;
      this.wildfireCenterX = 0;
      this.wildfireCenterY = 0;
      this.wildfireReportCooldown = 0;
    }

    getClimateEraLabel() {
      if (this.aerosol >= 0.35) return '衝突・火山冬';
      if (this.iceAgeActive || this.iceAgeStrength >= 0.35) return '氷河期';
      if (this.meanTemp >= 18.0) return '高温期';
      if (this.meanTemp <= 8.5) return '寒冷期';
      return '温暖安定期';
    }

    initWorldClimate(world, primordial = true) {
      this.landPlantStage = primordial ? 0 : 2;
      this.coastalAlgaeAccum = 0;
      this.plantLandfallYear = primordial ? null : 0;

      this.updateClimate(world, 0, 3, null, true);
      const N = world.N;
      for (let i = 0; i < N; i++) {
        const e = world.elev[i];
        const temp = world.temp[i];
        const moist = world.moisture[i];
        if (e < this.seaLevel) {
          world.veg[i] = 0;
          world.vegStage[i] = 0;
          const tempOpt = Math.max(0.18, 1 - Math.abs(temp - 15) / 28);
          world.plankton[i] = ME.clamp(0.42 + world.upwelling[i] * 0.45 * tempOpt, 0.12, 0.94);
        } else {
          world.plankton[i] = 0;
          if (!primordial && temp > 1 && moist > 0.22 && e < 0.48) {
            const suitability = ME.clamp((moist - 0.16) / 0.65, 0, 1) * ME.clamp(1 - Math.abs(temp - 18) / 22, 0.1, 1);
            world.veg[i] = ME.clamp(suitability * 0.88, 0.05, 0.92);
            world.vegStage[i] = world.veg[i] > 0.62 ? 3 : world.veg[i] > 0.32 ? 2 : 1;
          } else {
            // Primordial barren land!
            world.veg[i] = 0;
            world.vegStage[i] = 0;
          }
        }
      }
      this.classifyTerrain(world);
    }

    updateClimate(world, year, tickInYear, rng, initOnly = false, onClimateEvent = null) {
      const W = world.W;
      const H = world.H;
      const N = world.N;

      // 1. Global atmospheric state evolution
      if (!initOnly) {
        const targetIce = this.iceAgeActive ? 1.0 : 0.0;
        const rampRate = this.iceAgeActive ? 0.009 : 0.012;
        this.iceAgeStrength += (targetIce - this.iceAgeStrength) * rampRate;
        if (Math.abs(targetIce - this.iceAgeStrength) < 0.001) this.iceAgeStrength = targetIce;

        this.aerosol *= this.aerosol > 0.08 ? 0.992 : 0.984;
        if (this.aerosol < 0.001) this.aerosol = 0;

        this.co2 += (280 - this.co2) * 0.00045;
        if (this.iceAgeActive && this.co2 > 190) this.co2 -= 0.12;
        this.co2 = ME.clamp(this.co2, 140, 1400);

        this.warmingForcing *= 0.9992;
      }

      const co2Forcing = 3.2 * Math.log2(this.co2 / 280);
      const iceAgeForcing = -9.6 * this.iceAgeStrength;
      const aerosolCooling = -10.5 * this.aerosol;
      const albedoFeedback = (0.10 - this.iceFraction) * 6.0;
      const globalOffset = co2Forcing + iceAgeForcing + aerosolCooling + this.warmingForcing + albedoFeedback;

      if (!initOnly) {
        const targetSea = ME.clamp(globalOffset * 0.0105, -0.105, 0.095);
        this.seaLevel += (targetSea - this.seaLevel) * 0.014;
        if (Math.abs(this.seaLevel - this.lastRegionSeaLevel) >= 0.012) {
          world.recomputeRegions(this.seaLevel, false);
          this.lastRegionSeaLevel = this.seaLevel;
        }
      }

      const seasonAngle = ((tickInYear - 3) / ME.TICKS_PER_YEAR) * Math.PI * 2;
      const seasonSin = Math.sin(seasonAngle);

      // 2. Temperature per cell (latitude x season x globalOffset x elevation)
      let tempSum = 0;
      const seaLevel = this.seaLevel;

      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        const signedLat = 1 - 2 * ny;
        const absLat = Math.abs(signedLat);
        const latTemp = 31.6 - 38.8 * Math.pow(absLat, 1.52);
        const seasonalSwing = signedLat * seasonSin * (3.5 + 12.8 * absLat);

        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const e = world.elev[i];
          const isLand = e >= seaLevel;
          const alt = isLand ? Math.max(0, e - seaLevel) : 0;
          const lapse = alt * 25.5;
          const modSeason = isLand ? seasonalSwing : seasonalSwing * 0.42;
          const lavaHeat = world.burnTimer[i] > 18 ? 6.0 : 0;
          const t = latTemp + modSeason + globalOffset - lapse + lavaHeat;
          world.temp[i] = t;
          tempSum += t;
        }
      }
      this.meanTemp = tempSum / N;

      // 3. Moisture & Orographic Rain Shadow
      let precipSum = 0;
      const warmEvapFactor = ME.clamp(1.0 + (this.meanTemp - 14.8) * 0.022 - this.aerosol * 0.25, 0.55, 1.35);

      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        const absLat = Math.abs(ny - 0.5) * 2;
        const latMoistBase =
          absLat < 0.16 ? 0.92 :
          absLat < 0.36 ? 0.46 + (absLat - 0.16) * 0.65 :
          absLat < 0.76 ? 0.80 : 0.56;
        const itczShift = Math.sin(seasonAngle) * 0.08 * (1 - 2 * ny);
        const windDir = absLat < 0.34 ? -1 : 1;
        let airMoist = 0.86 * warmEvapFactor;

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
            if (step >= 24) world.moisture[i] = 1.0;
          } else {
            const slope = Math.max(0, e - prevE);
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

      const landApprox = Math.max(1, world.landCount || N * 0.42);
      this.meanPrecip = Math.round((precipSum / landApprox) * 185);

      if (initOnly) return;

      this.updateBiomesAndFire(world, year, tickInYear, rng, onClimateEvent);
      this.classifyTerrain(world);
      world.dirtyTerrain = true;
    }

    updateBiomesAndFire(world, year, tickInYear, rng, onClimateEvent) {
      const W = world.W;
      const H = world.H;
      const N = world.N;
      const seaLevel = this.seaLevel;

      if (!this._nextFire || this._nextFire.length !== N) {
        this._nextFire = new Float32Array(N);
      } else {
        this._nextFire.fill(0);
      }
      const nextFire = this._nextFire;
      let fireCells = 0;
      let fireSumX = 0;
      let fireSumY = 0;
      let vegLandCount = 0;
      let coastalAlgaeTick = 0;
      let firstPlantX = -1;
      let firstPlantY = -1;

      // Snapshot veg for spatial spreading during coastal plant colonization (landPlantStage === 1)
      const prevVeg = this.landPlantStage === 1 ? new Float32Array(world.veg) : null;
      const aerosolLightMult = ME.clamp(1 - this.aerosol * 0.78, 0.14, 1.0);
      const aerosolCapMult = ME.clamp(1 - this.aerosol * 0.68, 0.18, 1.0);

      for (let y = 0; y < H; y++) {
        const ny = y / (H - 1);
        const signedLat = 1 - 2 * ny;
        const seasonAngle = ((tickInYear - 3) / ME.TICKS_PER_YEAR) * Math.PI * 2;
        const baseLight = ME.clamp(0.75 + 0.35 * signedLat * Math.sin(seasonAngle), 0.25, 1.15);
        const lightFactor = ME.clamp(baseLight * aerosolLightMult, 0.08, 1.15);

        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const e = world.elev[i];
          const t = world.temp[i];
          const m = world.moisture[i];

          // Decay rain/drought boost, flood timers, and carrion (+ freshness)
          if (world.rainBoost[i] !== 0) {
            world.rainBoost[i] *= 0.93;
            if (Math.abs(world.rainBoost[i]) < 0.01) world.rainBoost[i] = 0;
          }
          if (world.floodTimer[i] > 0) {
            world.floodTimer[i] = Math.max(0, world.floodTimer[i] - 1);
          }
          if (world.carrion[i] > 0) {
            const decomp = 0.87 - 0.07 * world.insectDensity[i];
            const prevCar = world.carrion[i];
            world.carrion[i] *= decomp;
            if (e >= seaLevel && world.insectDensity[i] > 0.05) {
              world.fertility[i] = Math.min(1.65, world.fertility[i] + (prevCar - world.carrion[i]) * 0.015 * world.insectDensity[i]);
            }
            if (world.carrion[i] < 0.02) {
              world.carrion[i] = 0;
              world.carrionFreshness[i] = 0;
            } else {
              world.carrionFreshness[i] = Math.max(0.22, (world.carrionFreshness[i] || 0.5) * 0.88);
            }
          } else if (world.carrionFreshness[i] > 0) {
            world.carrionFreshness[i] = 0;
          }

          if (world.craterMask[i] > 0 && tickInYear === 0 && rng.next() < 0.03) {
            world.craterMask[i] = Math.max(0, world.craterMask[i] - 1);
          }

          // MARINE CELL
          if (e < seaLevel) {
            world.veg[i] *= 0.5;
            world.vegStage[i] = 0;
            world.fire[i] = 0;
            world.insectDensity[i] = 0;
            world.snowCover[i] = t < -2.5 ? Math.min(1, world.snowCover[i] + 0.25) : Math.max(0, world.snowCover[i] - 0.35);

            const iceBlock = t < -2.5 ? 0.12 : 1.0;
            const tempSuit = ME.clamp(1 - Math.abs(t - 15) / 28, 0.14, 1.0);
            const K = ME.clamp((0.30 + world.upwelling[i] * 0.65) * tempSuit * iceBlock * lightFactor * aerosolCapMult, 0.04, 0.96);
            const p = world.plankton[i];
            let nextP;
            if (p <= K) {
              const growth = 0.20 * lightFactor * p * (1 - p / Math.max(0.04, K)) + (p < 0.06 ? 0.016 * K : 0);
              nextP = p + growth;
            } else {
              // Dark-winter / aerosol dieback pulls marine productivity down clearly
              nextP = p - (p - K) * (0.14 + this.aerosol * 0.18);
            }
            world.plankton[i] = ME.clamp(nextP, 0.02, 0.96);
            continue;
          }

          // LAND CELL
          world.plankton[i] = 0;

          if (t < 0.5) {
            world.snowCover[i] = Math.min(1, world.snowCover[i] + 0.22 * (0.4 + m));
          } else {
            world.snowCover[i] = Math.max(0, world.snowCover[i] - 0.14 * (t / 4));
          }

          // Background insect/microbe density layer (Improvement 12)
          // Driven by vegetation, warmth (optimal 14..30°C), moisture, snow, and fire/scorch
          if (this.landPlantStage >= 1 && world.burnTimer[i] === 0 && world.fire[i] === 0) {
            const insTemp =
              t < 2 ? 0 :
              t < 14 ? (t - 2) / 12 :
              t <= 30 ? 1.0 :
              ME.clamp(1 - (t - 30) / 16, 0, 1);
            const insMoist = ME.clamp((m - 0.10) / 0.48, 0, 1);
            const insSnow = 1 - world.snowCover[i] * 0.92;
            const vegBase = Math.max(world.veg[i], this.landPlantStage === 1 && m > 0.35 ? 0.18 : 0);
            const targetIns = ME.clamp(insTemp * insMoist * insSnow * (0.20 + 0.85 * vegBase) * aerosolCapMult, 0, 1.0);
            world.insectDensity[i] += (targetIns - world.insectDensity[i]) * 0.28;
          } else {
            world.insectDensity[i] *= 0.65;
            if (world.insectDensity[i] < 0.01) world.insectDensity[i] = 0;
          }

          if (world.burnTimer[i] > 0) {
            world.burnTimer[i] = Math.max(0, world.burnTimer[i] - 1);
            world.veg[i] = 0;
            world.vegStage[i] = 0;
            if (world.burnTimer[i] === 0 && world.volcanoMask[i] === 0 && world.fertility[i] < 1.0) {
              world.fertility[i] = Math.min(1.0, world.fertility[i] + 0.05);
            }
            continue;
          }

          if (world.fertility[i] < 0.98) {
            world.fertility[i] += 0.004;
          } else if (world.fertility[i] > 1.05) {
            world.fertility[i] -= 0.0005;
          }

          // Check primordial plant landfall progression!
          if (this.landPlantStage === 0) {
            // Land is barren; measure warm moist coastline bordered by fertile ocean phytoplankton
            if (t > 9 && m > 0.36 && world.snowCover[i] < 0.1) {
              const nL = y * W + ME.wrapX(x - 1);
              const nR = y * W + ME.wrapX(x + 1);
              const nU = ME.clampY(y - 1) * W + x;
              const nD = ME.clampY(y + 1) * W + x;
              const adjPlk = Math.max(
                world.elev[nL] < seaLevel ? world.plankton[nL] : 0,
                world.elev[nR] < seaLevel ? world.plankton[nR] : 0,
                world.elev[nU] < seaLevel ? world.plankton[nU] : 0,
                world.elev[nD] < seaLevel ? world.plankton[nD] : 0
              );
              if (adjPlk > 0.30) {
                coastalAlgaeTick += adjPlk;
                if (firstPlantX === -1 || rng.next() < 0.02) {
                  firstPlantX = x;
                  firstPlantY = y;
                }
              }
            }
            world.veg[i] = 0;
            world.vegStage[i] = 0;
            continue;
          }

          // Active wildfire spread & burn-out
          if (world.fire[i] > 0) {
            fireCells++;
            fireSumX += x;
            fireSumY += y;
            world.veg[i] = Math.max(0, world.veg[i] - 0.35);
            if (world.veg[i] <= 0.04 || m > 0.72 || t < 2 || world.floodTimer[i] > 0) {
              if (world.veg[i] <= 0.05) {
                world.burnTimer[i] = 16;
                world.vegStage[i] = 0;
              }
              nextFire[i] = 0;
            } else {
              nextFire[i] = Math.max(0, world.fire[i] - 0.32);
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
                  if (rng.next() < prob) nextFire[ni] = 0.85;
                }
              }
            }
          } else {
            if (
              world.veg[i] > 0.28 &&
              m < 0.54 &&
              t > 18 &&
              world.snowCover[i] < 0.05 &&
              world.floodTimer[i] === 0 &&
              world.burnTimer[i] === 0 &&
              rng.next() < 0.00038 * (0.56 - m) * 4.0
            ) {
              nextFire[i] = 0.9;
              fireCells++;
              fireSumX += x;
              fireSumY += y;
            }
          }

          // Vegetation growth & succession
          // During Stage 1 (coastal colonization), vegetation only grows on cells adjacent to coast or already-vegetated cells!
          let canColonize = this.landPlantStage >= 2 || world.veg[i] > 0.02;
          if (!canColonize && prevVeg) {
            const nL = y * W + ME.wrapX(x - 1);
            const nR = y * W + ME.wrapX(x + 1);
            const nU = ME.clampY(y - 1) * W + x;
            const nD = ME.clampY(y + 1) * W + x;
            const nearCoastWet =
              m > 0.40 &&
              (world.elev[nL] < seaLevel || world.elev[nR] < seaLevel || world.elev[nU] < seaLevel || world.elev[nD] < seaLevel);
            const nearVeg =
              prevVeg[nL] > 0.16 || prevVeg[nR] > 0.16 || prevVeg[nU] > 0.16 || prevVeg[nD] > 0.16;
            if (nearCoastWet && rng.next() < 0.08) canColonize = true;
            else if (nearVeg && rng.next() < 0.18) canColonize = true;
          }

          if (!canColonize) {
            world.veg[i] = 0;
            world.vegStage[i] = 0;
            continue;
          }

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
            tempFactor * moistFactor * altPenalty * world.fertility[i] * craterPenalty * aerosolCapMult * 0.95,
            0,
            0.98
          );

          // Insect pollination buff (Improvement 12): visibly boosts vegetation regeneration rate
          const pollinationBuff = 0.76 + 0.52 * world.insectDensity[i];

          let v = world.veg[i];
          if (Kveg > 0.04) {
            const growRate = 0.21 * lightFactor * snowPenalty * world.fertility[i] * pollinationBuff;
            if (v < Kveg) {
              v += growRate * Math.max(0.04, v) * (1 - v / Kveg) + (v < 0.05 ? 0.02 * Kveg * pollinationBuff : 0);
            } else {
              v -= (v - Kveg) * (0.08 + this.aerosol * 0.16);
            }
          } else {
            v = Math.max(0, v - (0.06 + this.aerosol * 0.06));
          }

          world.veg[i] = ME.clamp(v, 0, 0.98);
          if (world.veg[i] >= 0.12) vegLandCount++;

          const st = world.vegStage[i];
          if (v < 0.07) world.vegStage[i] = 0;
          else if (st === 0 && v >= 0.12) world.vegStage[i] = 1;
          else if (st === 1 && v >= 0.38 && m > 0.28 && rng.next() < 0.09) world.vegStage[i] = 2;
          else if (st === 2 && v >= 0.64 && m > 0.42 && t > 5 && rng.next() < 0.06) world.vegStage[i] = 3;
          else if (st === 3 && (v < 0.42 || m < 0.25)) world.vegStage[i] = 2;
          else if (st === 2 && v < 0.20) world.vegStage[i] = 1;
        }
      }

      world.vegetatedLandCount = vegLandCount;

      // Trigger Plant Landfall (Stage 0 -> 1) when coastal algal productivity accumulates enough (delayed by meteor winter / ice age!)
      const areaScale = N / 6144;
      const algaeThresh = 26000 * Math.sqrt(areaScale);
      if (this.landPlantStage === 0) {
        this.coastalAlgaeAccum += coastalAlgaeTick * (1 - this.aerosol * 0.8) * (this.iceAgeActive ? 0.2 : 1.0);
        if (this.coastalAlgaeAccum >= algaeThresh && firstPlantX !== -1) {
          this.landPlantStage = 1;
          this.plantLandfallYear = year;
          // Seed initial moist coastal mosses around colonization sites
          for (let y = 4; y < H - 4; y++) {
            for (let x = 0; x < W; x++) {
              const i = y * W + x;
              if (world.elev[i] >= seaLevel && world.moisture[i] > 0.44 && world.temp[i] > 10) {
                const adjSea =
                  world.elev[y * W + ME.wrapX(x - 1)] < seaLevel ||
                  world.elev[y * W + ME.wrapX(x + 1)] < seaLevel ||
                  world.elev[ME.clampY(y - 1) * W + x] < seaLevel ||
                  world.elev[ME.clampY(y + 1) * W + x] < seaLevel;
                if (adjSea && rng.next() < 0.32) {
                  world.veg[i] = 0.24;
                  world.vegStage[i] = 1;
                }
              }
            }
          }
          if (onClimateEvent) {
            onClimateEvent('plant_landfall', { x: firstPlantX, y: firstPlantY, year });
          }
        }
      } else if (this.landPlantStage === 1 && vegLandCount >= Math.round(260 * areaScale)) {
        this.landPlantStage = 2;
      }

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
        if (onClimateEvent) {
          onClimateEvent('wildfire', {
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
        landPlantStage: this.landPlantStage,
        coastalAlgaeAccum: this.coastalAlgaeAccum,
        plantLandfallYear: this.plantLandfallYear,
      };
    }

    deserialize(d) {
      if (!d) return;
      Object.assign(this, d);
    }
  }

  ME.ClimateSystem = ClimateSystem;
})(window);
