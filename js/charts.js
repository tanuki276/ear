(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  function setupHiDPI(canvas) {
    const parent = canvas.parentElement;
    if (!parent) return null;
    const rect = parent.getBoundingClientRect();
    const w = Math.max(160, Math.floor(rect.width));
    const h = Math.max(96, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  class Charts {
    constructor(popCanvas, climateCanvas, phyloCanvas) {
      this.popCanvas = popCanvas;
      this.climateCanvas = climateCanvas;
      this.phyloCanvas = phyloCanvas;
      this.popMode = 'guild'; // 'guild' | 'species'
    }

    renderAll(sim) {
      if (this.popCanvas && this.popCanvas.offsetParent !== null) {
        this.renderPopulation(sim);
      }
      if (this.climateCanvas && this.climateCanvas.offsetParent !== null) {
        this.renderClimate(sim);
      }
      if (this.phyloCanvas && this.phyloCanvas.offsetParent !== null) {
        this.renderPhylogeny(sim);
      }
    }

    renderPopulation(sim) {
      const setup = setupHiDPI(this.popCanvas);
      if (!setup) return;
      const { ctx, w, h } = setup;

      ctx.fillStyle = '#171a18';
      ctx.fillRect(0, 0, w, h);

      const hist = sim.history;
      if (hist.length < 2) {
        ctx.fillStyle = '#7e847c';
        ctx.font = '10px "IBM Plex Mono", monospace';
        ctx.fillText('データ収集中...', 12, 24);
        return;
      }

      const slice = hist.slice(-260);
      const padL = 38;
      const padR = 10;
      const padT = 18;
      const padB = 18;
      const pw = w - padL - padR;
      const ph = h - padT - padB;

      // Determine Y max
      let maxPop = 120;
      if (this.popMode === 'guild') {
        for (const pt of slice) {
          if (pt.herb > maxPop) maxPop = pt.herb;
          if (pt.fish > maxPop) maxPop = pt.fish;
          if (pt.carn > maxPop) maxPop = pt.carn;
          if (pt.mpred > maxPop) maxPop = pt.mpred;
        }
      } else {
        for (const pt of slice) {
          for (const v of Object.values(pt.spCounts || {})) {
            if (v > maxPop) maxPop = v;
          }
        }
      }
      maxPop = Math.ceil(maxPop / 50) * 50;

      // Gridlines & Y labels
      ctx.strokeStyle = '#252a27';
      ctx.lineWidth = 1;
      ctx.font = '9px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#7c827a';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';

      for (let g = 0; g <= 3; g++) {
        const y = Math.round(padT + (ph * g) / 3) + 0.5;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();
        const val = Math.round(maxPop * (1 - g / 3));
        ctx.fillText(String(val), padL - 4, y);
      }

      // X axis year ticks
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const firstY = slice[0].year;
      const lastY = slice[slice.length - 1].year;
      for (let t = 0; t <= 4; t++) {
        const x = padL + (pw * t) / 4;
        const yr = Math.round(firstY + ((lastY - firstY) * t) / 4);
        ctx.fillText(`Y${yr}`, x, h - padB + 4);
      }

      const xAt = (idx) => padL + (idx / Math.max(1, slice.length - 1)) * pw;
      const yAt = (val) => padT + ph - (ME.clamp(val, 0, maxPop) / maxPop) * ph;

      // Subtle vegetation index backdrop band (0..100 mapped to chart height)
      ctx.beginPath();
      for (let i = 0; i < slice.length; i++) {
        const x = xAt(i);
        const y = padT + ph - (ME.clamp(slice[i].veg, 0, 100) / 100) * ph;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = 'rgba(102, 148, 92, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      const drawLine = (accessor, color, width = 1.4) => {
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < slice.length; i++) {
          const val = accessor(slice[i]);
          if (val === null || val === undefined) continue;
          const x = xAt(i);
          const y = yAt(val);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        if (started) {
          ctx.strokeStyle = color;
          ctx.lineWidth = width;
          ctx.stroke();
        }
      };

      if (this.popMode === 'guild') {
        drawLine((p) => p.fish, '#6ea6a8', 1.2);
        drawLine((p) => p.mpred, '#b88246', 1.1);
        drawLine((p) => p.herb, '#d9c98e', 1.6);
        drawLine((p) => p.carn, '#c4493b', 1.6);

        // Compact instrument legend top-left inside chart
        const latest = slice[slice.length - 1];
        const items = [
          { label: `草食 ${latest.herb}`, col: '#d9c98e' },
          { label: `肉食 ${latest.carn}`, col: '#c4493b' },
          { label: `魚群 ${latest.fish}`, col: '#6ea6a8' },
          { label: `捕食魚 ${latest.mpred}`, col: '#b88246' },
          { label: `植生 ${latest.veg.toFixed(0)}%`, col: '#66945c' },
        ];
        this.drawLegendRow(ctx, padL + 2, 7, items, w - padL - padR);
      } else {
        // Multi-species overlay
        const activeSp = sim.eco.species.filter((s) => s.peakCount >= 15).slice(0, 12);
        for (const sp of activeSp) {
          drawLine((p) => (p.spCounts && p.spCounts[sp.id]) || 0, sp.color, sp.count > 0 ? 1.4 : 0.7);
        }
        const topLive = sim.eco.species
          .filter((s) => s.count > 0)
          .sort((a, b) => b.count - a.count)
          .slice(0, 5)
          .map((s) => ({ label: `${s.code}:${s.count}`, col: s.color }));
        this.drawLegendRow(ctx, padL + 2, 7, topLive, w - padL - padR);
      }
    }

    renderClimate(sim) {
      const setup = setupHiDPI(this.climateCanvas);
      if (!setup) return;
      const { ctx, w, h } = setup;

      ctx.fillStyle = '#171a18';
      ctx.fillRect(0, 0, w, h);

      const hist = sim.history;
      if (hist.length < 2) return;

      const slice = hist.slice(-260);
      const padL = 36;
      const padR = 34;
      const padT = 18;
      const padB = 18;
      const pw = w - padL - padR;
      const ph = h - padT - padB;

      // Temperature range (-5°C to +30°C fixed scientific axis so Ice Age & Warming shifts are visually unmistakable)
      const tMin = -5;
      const tMax = 30;

      ctx.strokeStyle = '#252a27';
      ctx.lineWidth = 1;
      ctx.font = '9px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#7c827a';

      for (let g = 0; g <= 3; g++) {
        const y = Math.round(padT + (ph * g) / 3) + 0.5;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();

        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        const tv = Math.round(tMax - ((tMax - tMin) * g) / 3);
        ctx.fillText(`${tv}°`, padL - 4, y);

        // Right axis: Shannon H' (0..3)
        ctx.textAlign = 'left';
        const hv = (3.0 * (1 - g / 3)).toFixed(1);
        ctx.fillText(hv, w - padR + 4, y);
      }

      // X ticks
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const firstY = slice[0].year;
      const lastY = slice[slice.length - 1].year;
      for (let t = 0; t <= 4; t++) {
        const x = padL + (pw * t) / 4;
        const yr = Math.round(firstY + ((lastY - firstY) * t) / 4);
        ctx.fillText(`Y${yr}`, x, h - padB + 4);
      }

      const xAt = (i) => padL + (i / Math.max(1, slice.length - 1)) * pw;

      // CO2 line (140..1200 ppm)
      ctx.beginPath();
      for (let i = 0; i < slice.length; i++) {
        const x = xAt(i);
        const y = padT + ph - (ME.clamp((slice[i].co2 - 140) / 1060, 0, 1)) * ph;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = 'rgba(164, 156, 134, 0.5)';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Sea level (-100..+100m)
      ctx.beginPath();
      for (let i = 0; i < slice.length; i++) {
        const x = xAt(i);
        const y = padT + ph - (ME.clamp((slice[i].seaLevel + 100) / 200, 0, 1)) * ph;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#6290a8';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Shannon Diversity H' (0..3)
      ctx.beginPath();
      for (let i = 0; i < slice.length; i++) {
        const x = xAt(i);
        const y = padT + ph - (ME.clamp(slice[i].shannon / 3.0, 0, 1)) * ph;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#7ea86c';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // Global Mean Temperature (°C)
      ctx.beginPath();
      for (let i = 0; i < slice.length; i++) {
        const x = xAt(i);
        const y = padT + ph - (ME.clamp((slice[i].temp - tMin) / (tMax - tMin), 0, 1)) * ph;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = '#d49a4a';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      const latest = slice[slice.length - 1];
      this.drawLegendRow(
        ctx,
        padL + 2,
        7,
        [
          { label: `気温 ${latest.temp.toFixed(1)}°C`, col: '#d49a4a' },
          { label: `海面 ${latest.seaLevel >= 0 ? '+' : ''}${latest.seaLevel.toFixed(0)}m`, col: '#6290a8' },
          { label: `CO2 ${latest.co2}`, col: '#a49c86' },
          { label: `H' ${latest.shannon.toFixed(2)}`, col: '#7ea86c' },
        ],
        w - padL - padR
      );
    }

    renderPhylogeny(sim, collapsedGuilds = null) {
      const species = sim.eco.species;
      if (!species.length || !this.phyloCanvas) return;

      const collapsed = collapsedGuilds || this.collapsedPhyloGuilds || new Set();

      // Group by guild with collapsible headers, preserving parent-child DFS order inside each guild
      const byGuild = new Map();
      for (const g of ME.GUILD_ORDER) byGuild.set(g, []);
      for (const sp of species) {
        if (!byGuild.has(sp.guild)) byGuild.set(sp.guild, []);
        byGuild.get(sp.guild).push(sp);
      }

      const rows = [];
      for (const g of ME.GUILD_ORDER) {
        const list = byGuild.get(g);
        if (!list || list.length === 0) continue;
        const live = list.filter((s) => s.count > 0).length;
        const isCol = collapsed.has(g);
        rows.push({ isHeader: true, guild: g, total: list.length, live, collapsed: isCol });
        if (!isCol) {
          for (const sp of list) {
            rows.push({ isHeader: false, sp });
          }
        }
      }

      const parent = this.phyloCanvas.parentElement;
      if (!parent) return;
      const w = Math.max(180, Math.floor(parent.clientWidth));
      const rowH = 14;
      const padT = 16;
      const padB = 8;
      const h = Math.max(138, padT + rows.length * rowH + padB);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      this.phyloCanvas.style.height = `${h}px`;
      if (this.phyloCanvas.width !== Math.floor(w * dpr) || this.phyloCanvas.height !== Math.floor(h * dpr)) {
        this.phyloCanvas.width = Math.floor(w * dpr);
        this.phyloCanvas.height = Math.floor(h * dpr);
      }
      const ctx = this.phyloCanvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      ctx.fillStyle = '#151816';
      ctx.fillRect(0, 0, w, h);

      const padL = 8;
      const padR = 96;
      const pw = Math.max(60, w - padL - padR);
      const maxYear = Math.max(20, sim.year);

      const yMap = new Map();
      this._phyloHeaderHits = [];
      for (let i = 0; i < rows.length; i++) {
        const y = padT + i * rowH + rowH * 0.5;
        if (rows[i].isHeader) {
          this._phyloHeaderHits.push({ y0: padT + i * rowH, y1: padT + (i + 1) * rowH, guild: rows[i].guild });
        } else {
          yMap.set(rows[i].sp.id, y);
        }
      }

      const xYear = (yr) => padL + (ME.clamp(yr, 0, maxYear) / maxYear) * pw;

      // Vertical time gridlines
      ctx.strokeStyle = '#232825';
      ctx.lineWidth = 1;
      ctx.font = '8px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#6f756d';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (let t = 0; t <= 4; t++) {
        const x = Math.round(padL + (pw * t) / 4) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, padT - 4);
        ctx.lineTo(x, padT + rows.length * rowH);
        ctx.stroke();
        ctx.fillText(`Y${Math.round((maxYear * t) / 4)}`, x, 2);
      }

      ctx.font = '9px "IBM Plex Mono", monospace';
      ctx.textBaseline = 'middle';

      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const y = Math.round(padT + i * rowH + rowH * 0.5) + 0.5;

        if (r.isHeader) {
          ctx.fillStyle = '#1d221f';
          ctx.fillRect(0, padT + i * rowH, w, rowH - 1);
          ctx.fillStyle = '#c29148';
          ctx.textAlign = 'left';
          const caret = r.collapsed ? '▸' : '▾';
          ctx.fillText(`${caret} ${ME.GUILD_NAMES[r.guild]} (${r.live}/${r.total})`, 4, y);
          continue;
        }

        const sp = r.sp;
        const x0 = xYear(sp.originYear);
        const endYr = sp.extinctYear !== null ? sp.extinctYear : sim.year;
        const x1 = xYear(endYr);

        if (sp.parentId && yMap.has(sp.parentId)) {
          const py = Math.round(yMap.get(sp.parentId)) + 0.5;
          ctx.strokeStyle = 'rgba(100, 108, 102, 0.5)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x0, py);
          ctx.lineTo(x0, y);
          ctx.stroke();
        }

        ctx.strokeStyle = sp.extinctYear !== null ? 'rgba(130, 134, 128, 0.42)' : sp.color;
        ctx.lineWidth = sp.count > 0 ? 2 : 1.1;
        ctx.beginPath();
        ctx.moveTo(x0, y);
        ctx.lineTo(Math.max(x0 + 2, x1), y);
        ctx.stroke();

        if (sp.extinctYear !== null) {
          ctx.strokeStyle = '#c4493b';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(x1 - 2.3, y - 2.3);
          ctx.lineTo(x1 + 2.3, y + 2.3);
          ctx.moveTo(x1 + 2.3, y - 2.3);
          ctx.lineTo(x1 - 2.3, y + 2.3);
          ctx.stroke();
        } else {
          ctx.fillStyle = sp.color;
          ctx.fillRect(x1 - 2, y - 2, 4, 4);
        }

        ctx.fillStyle = sp.extinctYear !== null ? '#6b7069' : '#c8c6be';
        ctx.textAlign = 'left';
        const shortName = `${sp.code} ${sp.count > 0 ? sp.count : '絶滅'}`;
        ctx.fillText(shortName, padL + pw + 6, y);
      }
    }

    drawLegendRow(ctx, startX, y, items, maxW) {
      ctx.font = '9px "IBM Plex Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      let cx = startX;
      for (const it of items) {
        const tw = ctx.measureText(it.label).width;
        if (cx + tw + 16 > startX + maxW) break;
        ctx.fillStyle = it.col;
        ctx.fillRect(cx, y - 2, 7, 3);
        ctx.fillStyle = '#b4b8b0';
        ctx.fillText(it.label, cx + 10, y);
        cx += tw + 18;
      }
    }
  }

  ME.Charts = Charts;
})(window);
