(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});
  const T = ME.TERRAIN;
  const G = ME.GUILD;

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.layer = 'normal'; // normal | temp | moisture | veg | biota
      this.showMarkers = true;
      this.showCurrents = false;
      this.lowQuality = false;
      this.selectedAgentId = null;
      this.selectedMarkerId = null;
      this.hoverCell = null; // { x, y }
      this.chargeState = null; // { x, y, progress, power } for meteor hold

      // Offscreen terrain buffer (96 x 64) for O(1) blitting
      this.offCanvas = document.createElement('canvas');
      this.offCanvas.width = ME.GRID_W;
      this.offCanvas.height = ME.GRID_H;
      this.offCtx = this.offCanvas.getContext('2d');
      this.imgData = this.offCtx.createImageData(ME.GRID_W, ME.GRID_H);

      // Blizzard particles for Ice Age visual atmosphere
      this.snowParticles = [];
      for (let i = 0; i < 90; i++) {
        this.snowParticles.push({
          x: Math.random(),
          y: Math.random(),
          s: 0.6 + Math.random() * 1.4,
          vx: 0.08 + Math.random() * 0.14,
          vy: 0.12 + Math.random() * 0.16,
        });
      }

      this._lastLayer = null;
      this._biotaHeat = new Float32Array(ME.CELL_COUNT);
      this.pixelW = 960;
      this.pixelH = 640;
      this.mapRect = { x: 26, y: 18, w: 910, h: 604 };
    }

    resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, this.lowQuality ? 1 : 2);
      const cw = Math.max(280, Math.floor(rect.width));
      const ch = Math.max(200, Math.floor(rect.height));

      if (this.canvas.width !== Math.floor(cw * dpr) || this.canvas.height !== Math.floor(ch * dpr)) {
        this.canvas.width = Math.floor(cw * dpr);
        this.canvas.height = Math.floor(ch * dpr);
      }
      this.dpr = dpr;
      this.viewW = cw;
      this.viewH = ch;

      // Fit 96:64 (3:2) map inside canvas with crisp cartographic margins
      const padL = cw < 460 ? 22 : 30;
      const padR = 10;
      const padT = 16;
      const padB = cw < 460 ? 14 : 18;
      const availW = cw - padL - padR;
      const availH = ch - padT - padB;
      const aspect = ME.GRID_W / ME.GRID_H;

      let mw = availW;
      let mh = mw / aspect;
      if (mh > availH) {
        mh = availH;
        mw = mh * aspect;
      }
      const mx = Math.floor(padL + (availW - mw) * 0.5);
      const my = Math.floor(padT + (availH - mh) * 0.5);
      this.mapRect = { x: mx, y: my, w: Math.floor(mw), h: Math.floor(mh) };
    }

    screenToGrid(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const mr = this.mapRect;
      if (sx < mr.x || sx > mr.x + mr.w || sy < mr.y || sy > mr.y + mr.h) {
        return null;
      }
      const gx = ((sx - mr.x) / mr.w) * ME.GRID_W;
      const gy = ((sy - mr.y) / mr.h) * ME.GRID_H;
      return {
        x: ME.clamp(gx, 0, ME.GRID_W - 0.001),
        y: ME.clamp(gy, 0, ME.GRID_H - 0.001),
        cx: ME.clamp(Math.floor(gx), 0, ME.GRID_W - 1),
        cy: ME.clamp(Math.floor(gy), 0, ME.GRID_H - 1),
      };
    }

    buildTerrainBuffer(sim) {
      const world = sim.world;
      const climate = sim.climate;
      const data = this.imgData.data;
      const W = world.W;
      const H = world.H;
      const seaLevel = climate.seaLevel;
      const layer = this.layer;

      // Autumn deciduous tint factor (Northern hemisphere autumn around ticks 8-10, SH around 2-4)
      const tick = sim.tickInYear;

      if (layer === 'biota') {
        this._biotaHeat.fill(0);
        for (let i = 0; i < sim.eco.agents.length; i++) {
          const a = sim.eco.agents[i];
          if (!a.alive) continue;
          const cx = ME.wrapX(Math.floor(a.x));
          const cy = ME.clampY(Math.floor(a.y));
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= H) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = ME.wrapX(cx + dx);
              const w = dx === 0 && dy === 0 ? 1.0 : 0.35;
              this._biotaHeat[ny * W + nx] += w;
            }
          }
        }
      }

      for (let y = 0; y < H; y++) {
        const isNorth = y < H * 0.5;
        const autumnAmt = isNorth
          ? tick === 8 ? 0.45 : tick === 9 ? 0.85 : tick === 10 ? 0.5 : 0
          : tick === 2 ? 0.45 : tick === 3 ? 0.85 : tick === 4 ? 0.5 : 0;

        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const p = i * 4;
          const e = world.elev[i];
          const t = world.temp[i];
          const m = world.moisture[i];
          const v = world.veg[i];
          const ter = world.terrain[i];
          const isLand = e >= seaLevel;

          let r = 30, g = 40, b = 45;

          if (layer === 'normal') {
            // Relief hillshading from NW elevation gradient
            const eLeft = world.elev[y * W + ME.wrapX(x - 1)];
            const eUp = world.elev[ME.clampY(y - 1) * W + x];
            const shade = isLand ? ME.clamp((e - eLeft) * 180 + (e - eUp) * 140, -24, 24) : 0;

            if (!isLand) {
              if (ter === T.ICE) {
                r = 178; g = 198; b = 208;
              } else {
                const depth = ME.clamp((seaLevel - e) / 0.55, 0, 1);
                const plk = world.plankton[i];
                // Deep ocean navy-slate to turquoise-olive productive shelf
                r = 44 - depth * 22 + plk * 10;
                g = 86 - depth * 36 + plk * 30;
                b = 108 - depth * 34 + plk * 8;
              }
            } else if (world.fire[i] > 0.1) {
              r = 216; g = 88; b = 34;
            } else if (ter === T.VOLCANO) {
              r = 106; g = 52; b = 42;
            } else if (ter === T.SCORCHED) {
              const hot = world.burnTimer[i] > 16 ? 1 : 0;
              r = hot ? 128 : 66;
              g = hot ? 56 : 52;
              b = hot ? 38 : 44;
            } else if (ter === T.CRATER) {
              r = 88 + shade * 0.7;
              g = 80 + shade * 0.7;
              b = 72 + shade * 0.6;
            } else if (ter === T.ICE) {
              r = 186 + shade * 0.4;
              g = 206 + shade * 0.4;
              b = 214 + shade * 0.4;
            } else if (ter === T.SNOW) {
              r = 212 + shade * 0.5;
              g = 216 + shade * 0.5;
              b = 214 + shade * 0.5;
            } else if (ter === T.MOUNTAIN) {
              r = 114 + shade;
              g = 108 + shade;
              b = 98 + shade;
            } else if (ter === T.DESERT) {
              r = 176 + shade * 0.7;
              g = 152 + shade * 0.6;
              b = 106 + shade * 0.5;
            } else {
              // Plains / Shrub / Forest smoothly blended by vegetation & succession + seasonal autumn tint
              const baseSoilR = 148, baseSoilG = 134, baseSoilB = 100;
              const grassR = 112, grassG = 132, grassB = 76;
              const forestR = 46, forestG = 86, forestB = 54;
              const st = world.vegStage[i];

              if (st >= 3) {
                const f = ME.clamp((v - 0.45) / 0.5, 0, 1);
                r = grassR + (forestR - grassR) * (0.45 + 0.55 * f);
                g = grassG + (forestG - grassG) * (0.45 + 0.55 * f);
                b = grassB + (forestB - grassB) * (0.45 + 0.55 * f);
                // Temperate deciduous autumn shift
                if (t > 3 && t < 18 && autumnAmt > 0) {
                  r += 48 * autumnAmt;
                  g += 12 * autumnAmt;
                  b -= 16 * autumnAmt;
                }
              } else {
                const f = ME.clamp(v / 0.6, 0, 1);
                r = baseSoilR + (grassR - baseSoilR) * f;
                g = baseSoilG + (grassG - baseSoilG) * f;
                b = baseSoilB + (grassB - baseSoilB) * f;
                if (st === 2) {
                  r -= 14; g -= 10; b -= 8;
                }
              }

              // Snow dusting overlay during winter
              const sn = world.snowCover[i];
              if (sn > 0.08) {
                const sf = ME.clamp(sn, 0, 0.85);
                r = r + (216 - r) * sf;
                g = g + (220 - g) * sf;
                b = b + (218 - b) * sf;
              }
              // Flooded lowland dark blue-slate tint
              if (world.floodTimer[i] > 0) {
                r = r * 0.55 + 24;
                g = g * 0.65 + 42;
                b = b * 0.70 + 62;
              }
              r += shade * 0.75;
              g += shade * 0.75;
              b += shade * 0.65;
            }

            // Crisp coastline contour darkening
            if (isLand) {
              const coast =
                world.elev[y * W + ME.wrapX(x + 1)] < seaLevel ||
                world.elev[y * W + ME.wrapX(x - 1)] < seaLevel ||
                world.elev[ME.clampY(y + 1) * W + x] < seaLevel ||
                world.elev[ME.clampY(y - 1) * W + x] < seaLevel;
              if (coast) {
                r *= 0.86; g *= 0.86; b *= 0.86;
              }
            }
          } else if (layer === 'temp') {
            // Scientific diverging thermal scale: -25°C (slate blue) -> +12°C (neutral sand) -> +40°C (terracotta crimson)
            const norm = ME.clamp((t + 25) / 65, 0, 1);
            if (norm < 0.5) {
              const k = norm * 2;
              r = 38 + k * 142;
              g = 82 + k * 102;
              b = 148 + k * 16;
            } else {
              const k = (norm - 0.5) * 2;
              r = 180 + k * 42;
              g = 184 - k * 124;
              b = 164 - k * 122;
            }
            if (!isLand) { r *= 0.78; g *= 0.78; b *= 0.82; }
          } else if (layer === 'moisture') {
            if (!isLand) {
              r = 26; g = 46; b = 60;
            } else {
              // Arid ochre -> humid deep slate-teal
              r = 178 - m * 144;
              g = 148 - m * 42;
              b = 96 + m * 46;
            }
          } else if (layer === 'veg') {
            if (!isLand) {
              const plk = world.plankton[i];
              r = 20 + plk * 36;
              g = 40 + plk * 94;
              b = 54 + plk * 66;
            } else {
              r = 96 - v * 58;
              g = 86 + v * 72;
              b = 68 - v * 22;
            }
          } else if (layer === 'biota') {
            const dens = ME.clamp(this._biotaHeat[i] / 5.5, 0, 1);
            const base = isLand ? 44 : 24;
            r = base + dens * 174;
            g = base + (isLand ? 4 : 10) + dens * 110;
            b = base + (isLand ? 0 : 18) + dens * 24;
          }

          // Ice Age cold blue-white atmospheric shift on normal layer
          if (layer === 'normal' && climate.iceAgeStrength > 0.05) {
            const iceAmt = climate.iceAgeStrength * 0.22;
            r = r * (1 - iceAmt) + 150 * iceAmt;
            g = g * (1 - iceAmt) + 174 * iceAmt;
            b = b * (1 - iceAmt) + 196 * iceAmt;
          }

          data[p] = ME.clamp(Math.round(r), 0, 255);
          data[p + 1] = ME.clamp(Math.round(g), 0, 255);
          data[p + 2] = ME.clamp(Math.round(b), 0, 255);
          data[p + 3] = 255;
        }
      }

      this.offCtx.putImageData(this.imgData, 0, 0);
      world.dirtyTerrain = false;
      this._lastLayer = layer;
    }

    render(sim, dt = 0.016) {
      this.resize();
      const ctx = this.ctx;
      const dpr = this.dpr || 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Console instrument slate background
      ctx.fillStyle = '#141716';
      ctx.fillRect(0, 0, this.viewW, this.viewH);

      if (sim.world.dirtyTerrain || this._lastLayer !== this.layer || this.layer === 'biota') {
        this.buildTerrainBuffer(sim);
      }

      const mr = this.mapRect;
      const cellW = mr.w / ME.GRID_W;
      const cellH = mr.h / ME.GRID_H;

      // Draw crisp map pixels
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.offCanvas, mr.x, mr.y, mr.w, mr.h);
      ctx.imageSmoothingEnabled = true;

      // Subtle day/night solar terminator wave across longitude (normal layer only)
      if (this.layer === 'normal' && !this.lowQuality) {
        const subSolarX = ((1 - sim.climate.dayPhase) * ME.GRID_W) % ME.GRID_W;
        const nightX = ((subSolarX + ME.GRID_W * 0.5) % ME.GRID_W) / ME.GRID_W;
        const grad = ctx.createLinearGradient(mr.x, mr.y, mr.x + mr.w, mr.y);
        for (let s = 0; s <= 8; s++) {
          const frac = s / 8;
          let d = Math.abs(frac - nightX);
          if (d > 0.5) d = 1 - d;
          const alpha = d < 0.28 ? (1 - d / 0.28) * 0.22 : 0;
          grad.addColorStop(frac, `rgba(10, 16, 24, ${alpha.toFixed(3)})`);
        }
        ctx.fillStyle = grad;
        ctx.fillRect(mr.x, mr.y, mr.w, mr.h);
      }

      // Optional ocean currents overlay
      if (this.showCurrents && !this.lowQuality) {
        this.drawOceanCurrents(ctx, sim, mr, cellW, cellH);
      }

      // Draw graticule grid lines & coordinate labels
      this.drawGraticule(ctx, mr);

      // Draw individual organism agents (with adaptive thinning if lowQuality)
      this.drawAgents(ctx, sim, mr, cellW, cellH);

      // Draw animated Kaiju sprites
      this.drawKaiju(ctx, sim, mr, cellW, cellH);

      // Draw Ice Age blowing snow particles
      if (sim.climate.iceAgeStrength > 0.15) {
        this.drawBlizzard(ctx, mr, sim.climate.iceAgeStrength, dt);
      }

      // Draw active non-blocking VFX (meteor flash/shockwave, rain, volcano, roar, lightning)
      this.drawVFX(ctx, sim, mr, cellW, cellH);

      // Draw Chronicle map markers
      if (this.showMarkers) {
        this.drawMarkers(ctx, sim, mr, cellW, cellH);
      }

      // Draw hover reticle & meteor charge ring
      if (this.hoverCell) {
        const hx = mr.x + this.hoverCell.cx * cellW;
        const hy = mr.y + this.hoverCell.cy * cellH;
        ctx.strokeStyle = 'rgba(216, 214, 206, 0.72)';
        ctx.lineWidth = 1;
        ctx.strokeRect(hx + 0.5, hy + 0.5, cellW, cellH);
      }

      if (this.chargeState) {
        const cx = mr.x + this.chargeState.x * cellW;
        const cy = mr.y + this.chargeState.y * cellH;
        const rad = (this.chargeState.power === 1 ? 4.2 : this.chargeState.power === 2 ? 7.2 : 11.2) * cellW;
        ctx.strokeStyle = '#c4493b';
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.arc(cx, cy, rad, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Outer 1px frame
      ctx.strokeStyle = '#3a403c';
      ctx.lineWidth = 1;
      ctx.strokeRect(mr.x - 0.5, mr.y - 0.5, mr.w + 1, mr.h + 1);
    }

    drawGraticule(ctx, mr) {
      ctx.save();
      ctx.strokeStyle = 'rgba(216, 214, 206, 0.10)';
      ctx.lineWidth = 1;

      const lats = [
        { frac: 1 / 6, label: '60°N' },
        { frac: 2 / 6, label: '30°N' },
        { frac: 3 / 6, label: '0°' },
        { frac: 4 / 6, label: '30°S' },
        { frac: 5 / 6, label: '60°S' },
      ];
      ctx.font = '9px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#7c827a';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      for (const l of lats) {
        const y = Math.round(mr.y + mr.h * l.frac) + 0.5;
        ctx.beginPath();
        ctx.moveTo(mr.x, y);
        ctx.lineTo(mr.x + mr.w, y);
        ctx.stroke();
        ctx.fillText(l.label, mr.x - 4, y);
      }

      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const lons = [
        { frac: 0.25, label: '90°W' },
        { frac: 0.50, label: '0°' },
        { frac: 0.75, label: '90°E' },
      ];
      for (const lo of lons) {
        const x = Math.round(mr.x + mr.w * lo.frac) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, mr.y);
        ctx.lineTo(x, mr.y + mr.h);
        ctx.stroke();
        ctx.fillText(lo.label, x, mr.y - 3);
      }
      ctx.restore();
    }

    drawOceanCurrents(ctx, sim, mr, cellW, cellH) {
      const world = sim.world;
      const seaLevel = sim.climate.seaLevel;
      ctx.save();
      ctx.strokeStyle = 'rgba(150, 198, 210, 0.36)';
      ctx.lineWidth = 1;
      for (let y = 2; y < world.H - 2; y += 4) {
        for (let x = 2; x < world.W - 2; x += 4) {
          const i = y * world.W + x;
          if (world.elev[i] >= seaLevel) continue;
          const vx = world.currentX[i];
          const vy = world.currentY[i];
          if (Math.abs(vx) + Math.abs(vy) < 0.1) continue;
          const px = mr.x + (x + 0.5) * cellW;
          const py = mr.y + (y + 0.5) * cellH;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px + vx * cellW * 1.4, py + vy * cellH * 1.4);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    drawAgents(ctx, sim, mr, cellW, cellH) {
      const agents = sim.eco.agents;
      const spMap = sim.eco.speciesMap;
      const step = this.lowQuality && agents.length > 1000 ? 2 : 1;
      const baseScale = Math.max(0.75, Math.min(1.6, cellW / 8));

      for (let i = 0; i < agents.length; i += step) {
        const a = agents[i];
        if (!a.alive) continue;
        const sp = spMap.get(a.speciesId);
        if (!sp) continue;

        const px = mr.x + a.x * cellW;
        const py = mr.y + a.y * cellH;
        const g = a.guild;
        const sz = (1.6 + a.traits.size * 2.1) * baseScale;

        ctx.fillStyle = a.infected > 0 ? '#d9534f' : sp.color;

        if (g === G.ZOOPLANKTON) {
          // Tiny marine plankton speck
          ctx.fillRect(px - 1, py - 1, 2.1, 2.1);
        } else if (g === G.FISH) {
          ctx.fillRect(px - sz, py - sz * 0.42, sz * 2, sz * 0.85);
        } else if (g === G.MPRED) {
          ctx.beginPath();
          ctx.moveTo(px + sz * 1.45, py);
          ctx.lineTo(px - sz * 1.1, py - sz * 0.88);
          ctx.lineTo(px - sz * 1.1, py + sz * 0.88);
          ctx.closePath();
          ctx.fill();
        } else if (g === G.HERB) {
          ctx.beginPath();
          ctx.arc(px, py, sz, 0, Math.PI * 2);
          ctx.fill();
          if (sz >= 2.0) {
            ctx.strokeStyle = 'rgba(15, 18, 16, 0.65)';
            ctx.lineWidth = 0.7;
            ctx.stroke();
          }
        } else if (g === G.SMALL) {
          // Compact fast small/insular circle
          ctx.beginPath();
          ctx.arc(px, py, Math.max(1.4, sz * 0.72), 0, Math.PI * 2);
          ctx.fill();
        } else if (g === G.CARN) {
          ctx.beginPath();
          ctx.moveTo(px, py - sz * 1.35);
          ctx.lineTo(px + sz * 1.15, py);
          ctx.lineTo(px, py + sz * 1.35);
          ctx.lineTo(px - sz * 1.15, py);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = 'rgba(15, 18, 16, 0.8)';
          ctx.lineWidth = 0.7;
          ctx.stroke();
        } else if (g === G.FLYING) {
          // Swept bird/pterosaur V-wing silhouette
          ctx.strokeStyle = a.infected > 0 ? '#d9534f' : sp.color;
          ctx.lineWidth = 1.35;
          ctx.beginPath();
          ctx.moveTo(px - sz * 1.35, py - sz * 0.45);
          ctx.lineTo(px, py + sz * 0.35);
          ctx.lineTo(px + sz * 1.35, py - sz * 0.45);
          ctx.stroke();
        } else if (g === G.SCAVENGER) {
          // Distinct hollow square / scavenger badge
          const s2 = sz * 0.9;
          ctx.fillRect(px - s2, py - s2, s2 * 2, s2 * 2);
          ctx.strokeStyle = '#141716';
          ctx.lineWidth = 0.8;
          ctx.strokeRect(px - s2, py - s2, s2 * 2, s2 * 2);
        } else if (g === G.GIANT) {
          // Oversized dinosaur-class silhouette (clearly larger than normal species!)
          const gsz = (3.8 + a.traits.size * 2.4) * baseScale;
          ctx.beginPath();
          if (sp.diet === 'giant_carn') {
            ctx.moveTo(px, py - gsz * 1.2);
            ctx.lineTo(px + gsz * 1.05, py + gsz * 0.85);
            ctx.lineTo(px - gsz * 1.05, py + gsz * 0.85);
          } else {
            ctx.arc(px, py, gsz, 0, Math.PI * 2);
          }
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#e8e2cc';
          ctx.lineWidth = 1.1;
          ctx.stroke();
        } else if (g === G.INTELLIGENT) {
          // Upright hex/beacon marker for intelligent species (+ ember ring at Stage 3 fire use!)
          const isz = (2.6 + a.traits.size * 1.6) * baseScale;
          if (sp.techStage >= 3) {
            ctx.strokeStyle = 'rgba(222, 126, 56, 0.8)';
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.arc(px, py, isz + 2.2, 0, Math.PI * 2);
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.moveTo(px, py - isz * 1.25);
          ctx.lineTo(px + isz, py);
          ctx.lineTo(px + isz * 0.55, py + isz * 1.1);
          ctx.lineTo(px - isz * 0.55, py + isz * 1.1);
          ctx.lineTo(px - isz, py);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#141716';
          ctx.lineWidth = 0.9;
          ctx.stroke();
        }

        if (this.selectedAgentId === a.id) {
          ctx.strokeStyle = '#e8c47a';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(px, py, Math.max(5, sz + 5), 0, Math.PI * 2);
          ctx.stroke();
        }
      }
    }

    drawKaiju(ctx, sim, mr, cellW, cellH) {
      const list = sim.eco.kaiju;
      if (list.length === 0) return;

      for (const k of list) {
        const px = mr.x + k.x * cellW;
        const py = mr.y + k.y * cellH;
        const s = Math.max(10, cellW * 2.2);
        const dir = k.vx >= 0 ? 1 : -1;
        const phase = k.animPhase;
        const stride = Math.sin(phase) * s * 0.28;
        const bob = Math.abs(Math.cos(phase)) * s * 0.14;

        ctx.save();
        ctx.translate(px, py - bob);

        // Ground shadow
        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        ctx.beginPath();
        ctx.ellipse(0, s * 0.75 + bob, s * 0.85, s * 0.3, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.scale(dir, 1);

        if (k.morph === 'terrestrial') {
          // Classic bipedal kaiju silhouette with animated legs, sweeping tail & dorsal plates
          const bodyCol = k.behavior === 'destroyer' ? '#3a2c29' : '#2f3831';
          const spineCol = k.behavior === 'destroyer' ? '#c95c3a' : '#b8964e';

          // Tail
          ctx.strokeStyle = bodyCol;
          ctx.lineWidth = s * 0.32;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(-s * 0.2, s * 0.25);
          ctx.quadraticCurveTo(-s * 0.85, s * 0.45 + stride * 0.3, -s * 1.25, s * 0.15 - stride * 0.25);
          ctx.stroke();

          // Back leg
          ctx.fillStyle = '#202220';
          ctx.fillRect(-s * 0.32 - stride * 0.5, s * 0.28, s * 0.28, s * 0.52);

          // Torso
          ctx.fillStyle = bodyCol;
          ctx.beginPath();
          ctx.ellipse(0, 0, s * 0.48, s * 0.58, -0.25, 0, Math.PI * 2);
          ctx.fill();

          // Front leg
          ctx.fillStyle = bodyCol;
          ctx.fillRect(s * 0.02 + stride * 0.5, s * 0.28, s * 0.30, s * 0.52);

          // Dorsal jagged plates
          ctx.fillStyle = spineCol;
          for (let p = 0; p < 4; p++) {
            const bx = -s * 0.42 + p * s * 0.16;
            const by = -s * 0.45 + p * s * 0.18;
            ctx.beginPath();
            ctx.moveTo(bx, by);
            ctx.lineTo(bx - s * 0.22, by - s * 0.22);
            ctx.lineTo(bx + s * 0.10, by - s * 0.04);
            ctx.closePath();
            ctx.fill();
          }

          // Head & roaring jaw
          ctx.fillStyle = bodyCol;
          ctx.beginPath();
          ctx.ellipse(s * 0.34, -s * 0.56, s * 0.34, s * 0.22, 0.1, 0, Math.PI * 2);
          ctx.fill();
          // Eye
          ctx.fillStyle = '#e6c25a';
          ctx.fillRect(s * 0.42, -s * 0.63, s * 0.11, s * 0.09);
          // Arm
          ctx.strokeStyle = bodyCol;
          ctx.lineWidth = s * 0.16;
          ctx.beginPath();
          ctx.moveTo(s * 0.22, -s * 0.12);
          ctx.lineTo(s * 0.62, -s * 0.02 + stride * 0.2);
          ctx.stroke();
        } else if (k.morph === 'flying') {
          // Winged pterosaur/wyvern kaiju with animated flapping wings
          const wingY = Math.sin(phase * 1.4) * s * 0.72;
          ctx.fillStyle = k.behavior === 'destroyer' ? '#4a2a24' : '#323a3d';
          ctx.beginPath();
          ctx.moveTo(s * 0.65, -s * 0.15);
          ctx.lineTo(-s * 0.15, -s * 0.22 - wingY);
          ctx.lineTo(-s * 0.85, s * 0.15 - wingY * 0.5);
          ctx.lineTo(-s * 0.25, s * 0.22);
          ctx.lineTo(-s * 0.10, s * 0.55 + wingY * 0.6);
          ctx.lineTo(s * 0.35, s * 0.15);
          ctx.closePath();
          ctx.fill();
          ctx.strokeStyle = '#b88946';
          ctx.lineWidth = 1.2;
          ctx.stroke();
          // Eye
          ctx.fillStyle = '#e86f42';
          ctx.fillRect(s * 0.38, -s * 0.18, s * 0.12, s * 0.09);
        } else {
          // Marine leviathan serpent with undulating wave body
          ctx.strokeStyle = k.behavior === 'destroyer' ? '#2c484e' : '#1f3d4d';
          ctx.lineWidth = s * 0.38;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(s * 0.6, -s * 0.1);
          ctx.bezierCurveTo(
            s * 0.1, -s * 0.55 + stride,
            -s * 0.45, s * 0.55 - stride,
            -s * 1.1, stride * 0.5
          );
          ctx.stroke();
          // Dorsal fin ridge
          ctx.strokeStyle = '#92b8b4';
          ctx.lineWidth = 1.5;
          ctx.stroke();
          // Head & eye
          ctx.fillStyle = '#1f3d4d';
          ctx.beginPath();
          ctx.arc(s * 0.65, -s * 0.12, s * 0.26, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#e8c468';
          ctx.fillRect(s * 0.72, -s * 0.2, s * 0.1, s * 0.08);
        }

        ctx.restore();

        // Compact instrument HP bar above kaiju
        const barW = s * 1.6;
        const hpFrac = ME.clamp(k.hp / k.maxHp, 0, 1);
        ctx.fillStyle = 'rgba(20, 23, 22, 0.85)';
        ctx.fillRect(px - barW * 0.5, py - s * 1.18, barW, 4);
        ctx.fillStyle = '#c4493b';
        ctx.fillRect(px - barW * 0.5, py - s * 1.18, barW * hpFrac, 4);
      }
    }

    drawBlizzard(ctx, mr, strength, dt) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(mr.x, mr.y, mr.w, mr.h);
      ctx.clip();
      ctx.fillStyle = `rgba(225, 236, 242, ${(0.22 + strength * 0.42).toFixed(2)})`;
      for (const p of this.snowParticles) {
        p.x = (p.x + p.vx * dt * (0.6 + strength)) % 1;
        p.y = (p.y + p.vy * dt * (0.6 + strength)) % 1;
        ctx.fillRect(mr.x + p.x * mr.w, mr.y + p.y * mr.h, p.s, p.s);
      }
      ctx.restore();
    }

    drawVFX(ctx, sim, mr, cellW, cellH) {
      const list = sim.events.vfx;
      if (!list.length) return;

      ctx.save();
      ctx.beginPath();
      ctx.rect(mr.x, mr.y, mr.w, mr.h);
      ctx.clip();

      for (const fx of list) {
        const t = ME.clamp(fx.age / fx.maxAge, 0, 1);
        const px = mr.x + fx.x * cellW;
        const py = mr.y + fx.y * cellH;
        const rad = (fx.radius || 5) * cellW;

        if (fx.type === 'meteor') {
          // Impact flash
          if (t < 0.25) {
            const a = (1 - t / 0.25) * 0.72;
            ctx.fillStyle = `rgba(250, 234, 195, ${a.toFixed(2)})`;
            ctx.beginPath();
            ctx.arc(px, py, rad * (0.5 + t * 2.5), 0, Math.PI * 2);
            ctx.fill();
          }
          // Expanding shockwave ring
          ctx.strokeStyle = `rgba(218, 128, 72, ${(1 - t).toFixed(2)})`;
          ctx.lineWidth = 2.5 * (1 - t * 0.6);
          ctx.beginPath();
          ctx.arc(px, py, rad * (0.3 + t * 1.45), 0, Math.PI * 2);
          ctx.stroke();
        } else if (fx.type === 'rain') {
          ctx.strokeStyle = `rgba(145, 192, 212, ${((1 - t) * 0.75).toFixed(2)})`;
          ctx.lineWidth = 1.2;
          for (let k = 0; k < 18; k++) {
            const ang = (k * 2.39996) % (Math.PI * 2);
            const dist = ((k * 0.37 + t * 0.4) % 1) * rad;
            const rx = px + Math.cos(ang) * dist;
            const ry = py + Math.sin(ang) * dist - 6 + t * 14;
            ctx.beginPath();
            ctx.moveTo(rx, ry);
            ctx.lineTo(rx - 2, ry + 7);
            ctx.stroke();
          }
        } else if (fx.type === 'drought') {
          ctx.strokeStyle = `rgba(198, 152, 74, ${((1 - t) * 0.8).toFixed(2)})`;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.arc(px, py, rad * (0.6 + t * 0.5), 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (fx.type === 'volcano') {
          ctx.fillStyle = `rgba(196, 86, 46, ${((1 - t) * 0.55).toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(px, py, rad * (0.25 + t * 0.85), 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = `rgba(120, 114, 108, ${((1 - t) * 0.75).toFixed(2)})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(px, py, rad * (0.4 + t * 1.05), 0, Math.PI * 2);
          ctx.stroke();
        } else if (fx.type === 'roar') {
          for (let r = 0; r < 2; r++) {
            const rt = ME.clamp(t * 1.2 - r * 0.2, 0, 1);
            if (rt <= 0) continue;
            ctx.strokeStyle = `rgba(202, 82, 62, ${((1 - rt) * 0.85).toFixed(2)})`;
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.arc(px, py, rad * rt, 0, Math.PI * 2);
            ctx.stroke();
          }
        } else if (fx.type === 'lightning') {
          ctx.strokeStyle = `rgba(244, 232, 184, ${(1 - t).toFixed(2)})`;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(px - 6, py - 24);
          ctx.lineTo(px + 4, py - 11);
          ctx.lineTo(px - 3, py - 9);
          ctx.lineTo(px + 1, py + 2);
          ctx.stroke();
        } else if (fx.type === 'reintroduce') {
          ctx.strokeStyle = `rgba(148, 196, 128, ${(1 - t).toFixed(2)})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.arc(px, py, rad * (0.25 + t * 0.9), 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    drawMarkers(ctx, sim, mr, cellW, cellH) {
      const markers = sim.getMapMarkers();
      for (const m of markers) {
        const px = mr.x + (m.x + 0.5) * cellW;
        const py = mr.y + (m.y + 0.5) * cellH;
        const isSel = this.selectedMarkerId === m.id;
        const col =
          m.type === 'meteor' || m.type === 'volcano' || m.type === 'kaiju' ? '#c4493b' :
          m.type === 'speciation' ? '#8eb87a' :
          m.type === 'migration' ? '#7eaec2' : '#c7974c';

        ctx.save();
        ctx.translate(px, py);
        ctx.fillStyle = '#141716';
        ctx.strokeStyle = isSel ? '#f0ede4' : col;
        ctx.lineWidth = isSel ? 2 : 1.25;
        ctx.beginPath();
        ctx.moveTo(0, -5.5);
        ctx.lineTo(5.5, 0);
        ctx.lineTo(0, 5.5);
        ctx.lineTo(-5.5, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
    }

    findMarkerAt(sim, gx, gy) {
      if (!this.showMarkers) return null;
      const markers = sim.getMapMarkers();
      let best = null;
      let bestD = 3.2 * 3.2;
      for (const m of markers) {
        const dx = m.x + 0.5 - gx;
        const dy = m.y + 0.5 - gy;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD) {
          bestD = d2;
          best = m;
        }
      }
      return best;
    }
  }

  ME.Renderer = Renderer;
})(window);
