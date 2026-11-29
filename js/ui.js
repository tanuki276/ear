(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  const TOOL_CODES = {
    inspect: 'OBS',
    meteor: 'MET',
    rain: 'RAI',
    drought: 'DRT',
    kaiju: 'KJU',
    volcano: 'VLC',
    fire: 'FIR',
    reintroduce: 'RIN',
  };

  const TYPE_LABELS = {
    system: '観測系',
    era: '時代遷移',
    landfall: '動物上陸',
    tectonic: '地殻変動',
    island: '火山島',
    intelligent: '知性種',
    meteor: '隕石衝突',
    rain: '降水介入',
    flood: '洪水',
    drought: '干ばつ',
    kaiju: '怪獣',
    volcano: '火山噴火',
    fire: '山火事',
    iceAge: '氷河期',
    warming: '温暖化',
    reintroduce: '再導入',
    extinction: '絶滅',
    speciation: '種分化',
    epidemic: '疫病',
    migration: '大陸移動',
    conflict: '紛争',
    interchange: '生物相交換',
    siege: '包囲狩猟',
    mutualism: '相利共生',
    domestication: '家畜化',
  };

  // Fix D + Improvement 8: Japanese labels for all per-agent death causes
  const DEATH_CAUSE_LABELS = {
    thermal: '気温不適（熱ストレス）',
    starvation: '飢餓・資源枯渇',
    predation: '捕食',
    epidemic: '疫病',
    disaster: '災害・環境変化',
    competition: '競争・過密',
    parent_comp: '親種・同系統との競合負け',
    invasive: '新規外来種による駆逐',
    overhunting: '知性種による乱獲',
    island_cap: '島嶼の収容力オーバー',
    conflict: '紛争・勢力争い',
    age: '老衰',
    unknown: '不明',
  };

  class UIController {
    constructor(sim, renderer, charts) {
      this.sim = sim;
      this.renderer = renderer;
      this.charts = charts;

      this.activeTool = 'inspect';
      this.meteorPower = 2;
      this.isPointerDown = false;
      this.lastDragGrid = null;
      this.chargeTimer = null;
      this.chargeStart = 0;
      this.chargePos = null;
      this.selectedAgentId = null;
      this.selectedAgentRecord = null; // Fix D: last-known record of the selected agent (kept after death)
      this.selectedMarkerId = null;
      this.activeRightTab = 'chronicle';
      this.activeMobilePanel = null;

      // Species list filter state & guild phylogeny collapse state
      this.spSearch = '';
      this.spStatusFilter = 'all';
      this.spGuildFilter = 'all';
      this.collapsedPhyloGuilds = new Set();
      this.charts.collapsedPhyloGuilds = this.collapsedPhyloGuilds;

      // Signature caches (Fix 0: prevents blinking <select>!)
      this._lastChronicleId = 0;
      this._lastSpeciesSig = '';
      this._lastReintroSig = '';
      this._reintroFocused = false;

      this.bindDOM();
      this.bindCanvasEvents();
      this.syncAll(true);
    }

    bindDOM() {
      // Speed controls (0, 1, 4, 16, 32, 64)
      document.querySelectorAll('.speed-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sp = Number(btn.dataset.speed);
          this.setSpeed(sp);
        });
      });

      // Reset button
      document.getElementById('btn-reset').addEventListener('click', () => {
        ME.Storage.clearAuto();
        this.sim.reset(this.sim.seed);
        this.selectedAgentId = null;
        this.selectedAgentRecord = null;
        this.selectedMarkerId = null;
        this.renderer.selectedAgentId = null;
        this.renderer.selectedMarkerId = null;
        this._lastReintroSig = '';
        this._lastSpeciesSig = '';
        this.syncAll(true);
      });

      // Tool buttons
      document.querySelectorAll('#tool-list .tool-btn').forEach((btn) => {
        btn.addEventListener('click', () => this.setTool(btn.dataset.tool));
      });

      // Meteor power segmented control
      document.querySelectorAll('#meteor-power-group .seg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.meteorPower = Number(btn.dataset.power);
          document.querySelectorAll('#meteor-power-group .seg-btn').forEach((b) =>
            b.classList.toggle('active', b === btn)
          );
        });
      });

      // Track focus/open on reintroduce select so it NEVER flickers while user interacts (Fix 0!)
      const reSel = document.getElementById('reintro-species-select');
      if (reSel) {
        reSel.addEventListener('focus', () => { this._reintroFocused = true; });
        reSel.addEventListener('mousedown', () => { this._reintroFocused = true; });
        reSel.addEventListener('blur', () => {
          this._reintroFocused = false;
          this.updateReintroSelect(null, false);
        });
        reSel.addEventListener('change', () => { this._reintroFocused = false; });
      }

      // Ice Age toggle
      document.getElementById('btn-ice-age').addEventListener('click', () => {
        this.sim.triggerTool('iceAge', 48, 32, { active: !this.sim.climate.iceAgeActive });
        this.syncAll(true);
      });

      // Warming button
      document.getElementById('btn-warming').addEventListener('click', () => {
        this.sim.triggerTool('warming', 48, 32);
        this.syncAll(true);
      });

      // Display layers
      document.querySelectorAll('#layer-list .layer-btn').forEach((btn) => {
        btn.addEventListener('click', () => this.setLayer(btn.dataset.layer));
      });

      // Overlays
      document.getElementById('chk-markers').addEventListener('change', (e) => {
        this.renderer.showMarkers = e.target.checked;
      });
      document.getElementById('chk-currents').addEventListener('change', (e) => {
        this.renderer.showCurrents = e.target.checked;
      });

      // Right panel tabs
      document.querySelectorAll('.rail-right .tab-btn').forEach((btn) => {
        btn.addEventListener('click', () => this.setRightTab(btn.dataset.tab));
      });

      // Species search & filter controls
      const spSearch = document.getElementById('sp-search-input');
      const spStat = document.getElementById('sp-status-filter');
      const spGuild = document.getElementById('sp-guild-filter');
      if (spSearch) {
        spSearch.addEventListener('input', () => {
          this.spSearch = spSearch.value.trim().toLowerCase();
          this.renderSpeciesList(true);
        });
      }
      if (spStat) {
        spStat.addEventListener('change', () => {
          this.spStatusFilter = spStat.value;
          this.renderSpeciesList(true);
        });
      }
      if (spGuild) {
        spGuild.addEventListener('change', () => {
          this.spGuildFilter = spGuild.value;
          this.renderSpeciesList(true);
        });
      }

      // Collapsible guild headers in phylogenetic tree canvas
      const phyloCanvas = document.getElementById('phylo-canvas');
      if (phyloCanvas) {
        phyloCanvas.style.cursor = 'pointer';
        phyloCanvas.addEventListener('click', (e) => {
          const hits = this.charts._phyloHeaderHits || [];
          const rect = phyloCanvas.getBoundingClientRect();
          const y = e.clientY - rect.top;
          for (const h of hits) {
            if (y >= h.y0 && y <= h.y1) {
              if (this.collapsedPhyloGuilds.has(h.guild)) this.collapsedPhyloGuilds.delete(h.guild);
              else this.collapsedPhyloGuilds.add(h.guild);
              this.charts.renderPhylogeny(this.sim, this.collapsedPhyloGuilds);
              break;
            }
          }
        });
      }

      // Population chart mode toggle
      document.querySelectorAll('#pop-mode-group .seg-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.charts.popMode = btn.dataset.popmode;
          document.querySelectorAll('#pop-mode-group .seg-btn').forEach((b) =>
            b.classList.toggle('active', b === btn)
          );
          this.charts.renderAll(this.sim);
        });
      });

      // Mobile bottom drawer navigation
      document.querySelectorAll('#mobile-nav .mnav-btn[data-mpanel]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const panel = btn.dataset.mpanel;
          this.setMobilePanel(this.activeMobilePanel === panel ? null : panel);
        });
      });
      document.getElementById('btn-mobile-collapse').addEventListener('click', () => {
        this.setMobilePanel(null);
      });

      // Save / Load / Export / Seed Modal
      const modal = document.getElementById('save-modal');
      document.getElementById('btn-save-modal').addEventListener('click', () => {
        document.getElementById('input-seed').value = String(this.sim.seed);
        this.renderSlotList();
        modal.hidden = false;
      });
      document.getElementById('btn-modal-close').addEventListener('click', () => {
        modal.hidden = true;
      });
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.hidden = true;
      });

      document.getElementById('btn-save-slot').addEventListener('click', () => {
        const input = document.getElementById('input-slot-name');
        const name = input.value.trim() || `観測記録_Y${this.sim.year}`;
        ME.Storage.saveSlot(name, this.sim);
        input.value = '';
        this.renderSlotList();
      });

      document.getElementById('btn-export-json').addEventListener('click', () => {
        const json = ME.Storage.exportJSON(this.sim);
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `mini_earth_seed${this.sim.seed}_Y${this.sim.year}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });

      document.getElementById('input-import-json').addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          if (ME.Storage.importJSON(this.sim, String(reader.result || ''))) {
            ME.Storage.saveAuto(this.sim);
            this._lastReintroSig = '';
            this.syncAll(true);
            modal.hidden = true;
          }
        };
        reader.readAsText(file);
        e.target.value = '';
      });

      document.getElementById('btn-apply-seed').addEventListener('click', () => {
        const val = document.getElementById('input-seed').value.trim();
        const parsed = /^\d+$/.test(val) ? Number(val) : val || Date.now();
        this.sim.reset(parsed);
        ME.Storage.saveAuto(this.sim);
        this.selectedAgentId = null;
        this.selectedAgentRecord = null;
        this.selectedMarkerId = null;
        this.renderer.selectedAgentId = null;
        this.renderer.selectedMarkerId = null;
        this._lastReintroSig = '';
        this.syncAll(true);
        modal.hidden = true;
      });
    }

    bindCanvasEvents() {
      const canvas = this.renderer.canvas;

      const updateHover = (e) => {
        const pos = this.renderer.screenToGrid(e.clientX, e.clientY);
        this.renderer.hoverCell = pos;
        this.updateCellTelemetry(pos);
        return pos;
      };

      canvas.addEventListener('pointerdown', (e) => {
        canvas.setPointerCapture(e.pointerId);
        const pos = updateHover(e);
        if (!pos) return;
        this.isPointerDown = true;
        this.lastDragGrid = pos;

        if (this.activeTool === 'meteor') {
          this.chargeStart = performance.now();
          this.chargePos = pos;
          this.renderer.chargeState = { x: pos.x, y: pos.y, power: this.meteorPower };
          clearInterval(this.chargeTimer);
          this.chargeTimer = setInterval(() => {
            if (!this.isPointerDown || !this.chargePos) return;
            const heldMs = performance.now() - this.chargeStart;
            const p = heldMs > 950 ? 3 : heldMs > 450 ? Math.max(2, this.meteorPower) : this.meteorPower;
            this.renderer.chargeState = { x: this.chargePos.x, y: this.chargePos.y, power: p };
          }, 80);
          return;
        }

        this.applyToolAt(pos.x, pos.y);
      });

      canvas.addEventListener('pointermove', (e) => {
        const pos = updateHover(e);
        if (!this.isPointerDown || !pos) return;
        if (this.activeTool === 'rain' || this.activeTool === 'drought' || this.activeTool === 'fire') {
          if (!this.lastDragGrid || Math.hypot(pos.x - this.lastDragGrid.x, pos.y - this.lastDragGrid.y) >= 3.0) {
            this.lastDragGrid = pos;
            this.applyToolAt(pos.x, pos.y);
          }
        }
      });

      const finishPointer = () => {
        if (!this.isPointerDown) return;
        this.isPointerDown = false;
        clearInterval(this.chargeTimer);
        if (this.activeTool === 'meteor' && this.chargePos) {
          const heldMs = performance.now() - this.chargeStart;
          const p = heldMs > 950 ? 3 : heldMs > 450 ? Math.max(2, this.meteorPower) : this.meteorPower;
          const pos = this.chargePos;
          this.chargePos = null;
          this.renderer.chargeState = null;
          this.sim.triggerTool('meteor', pos.x, pos.y, { power: p });
          this.syncAll(true);
        } else {
          this.renderer.chargeState = null;
        }
      };

      canvas.addEventListener('pointerup', finishPointer);
      canvas.addEventListener('pointercancel', finishPointer);
      canvas.addEventListener('pointerleave', () => {
        this.renderer.hoverCell = null;
      });
    }

    applyToolAt(gx, gy) {
      if (this.activeTool === 'inspect') {
        const marker = this.renderer.findMarkerAt(this.sim, gx, gy);
        const agent = this.sim.eco.findAgentAt(gx, gy, 2.5);

        if (agent) {
          this.selectedAgentId = agent.id;
          this.captureAgentRecord(agent);
          this.selectedMarkerId = null;
          this.renderer.selectedAgentId = agent.id;
          this.renderer.selectedMarkerId = null;
          this.setRightTab('inspector');
          if (window.innerWidth <= 860) this.setMobilePanel('inspector');
          this.renderInspector();
        } else if (marker) {
          this.selectedMarkerId = marker.id;
          this.selectedAgentId = null;
          this.selectedAgentRecord = null;
          this.renderer.selectedMarkerId = marker.id;
          this.renderer.selectedAgentId = null;
          this.setRightTab('inspector');
          if (window.innerWidth <= 860) this.setMobilePanel('inspector');
          this.renderInspector();
        } else {
          this.selectedAgentId = null;
          this.selectedAgentRecord = null;
          this.selectedMarkerId = null;
          this.renderer.selectedAgentId = null;
          this.renderer.selectedMarkerId = null;
        }
        return;
      }

      if (this.activeTool === 'reintroduce') {
        const sel = document.getElementById('reintro-species-select');
        const spId = sel ? sel.value : null;
        this.sim.triggerTool('reintroduce', gx, gy, { speciesId: spId });
      } else {
        this.sim.triggerTool(this.activeTool, gx, gy);
      }
      this.syncAll(true);
    }

    setSpeed(sp) {
      const prev = this.sim.speed;
      this.sim.speed = sp;
      document.querySelectorAll('.speed-btn').forEach((b) =>
        b.classList.toggle('active', Number(b.dataset.speed) === sp)
      );
      const fastBanner = document.getElementById('fast-banner');
      if (fastBanner) {
        fastBanner.hidden = sp < 32;
        if (sp >= 32) fastBanner.textContent = `高速バッチ演算中 // ×${sp}`;
      }
      // Immediately render latest state & auto-save when leaving high speed or pausing!
      if (sp === 0 || (prev >= 32 && sp < 32)) {
        this.sim.world.dirtyTerrain = true;
        this.renderer.render(this.sim, 0.016);
        this.syncAll(true);
        ME.Storage.saveAuto(this.sim);
      }
    }

    setTool(tool) {
      this.activeTool = tool;
      document.querySelectorAll('#tool-list .tool-btn').forEach((b) =>
        b.classList.toggle('active', b.dataset.tool === tool)
      );
      document.getElementById('active-tool-code').textContent = TOOL_CODES[tool] || 'OBS';
      document.getElementById('sub-meteor').hidden = tool !== 'meteor';
      document.getElementById('sub-reintroduce').hidden = tool !== 'reintroduce';
      if (tool === 'reintroduce') this.updateReintroSelect(null, true);
    }

    setLayer(layer) {
      this.renderer.layer = layer;
      document.querySelectorAll('#layer-list .layer-btn').forEach((b) =>
        b.classList.toggle('active', b.dataset.layer === layer)
      );
      this.sim.world.dirtyTerrain = true;
    }

    setRightTab(tab) {
      this.activeRightTab = tab;
      document.querySelectorAll('.rail-right .tab-btn').forEach((b) => {
        const active = b.dataset.tab === tab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('.rail-right .tab-pane').forEach((p) => {
        p.classList.toggle('active', p.id === `tab-${tab}`);
      });
      if (tab === 'species') {
        this.renderSpeciesList(true);
        this.charts.renderPhylogeny(this.sim, this.collapsedPhyloGuilds);
      } else if (tab === 'inspector') {
        this.renderInspector();
      }
    }

    setMobilePanel(panel) {
      const app = document.getElementById('app');
      app.classList.remove('mpanel-tools', 'mpanel-charts', 'mpanel-chronicle', 'mpanel-species', 'mpanel-inspector');
      this.activeMobilePanel = panel;

      document.querySelectorAll('#mobile-nav .mnav-btn[data-mpanel]').forEach((b) =>
        b.classList.toggle('active', b.dataset.mpanel === panel)
      );

      if (panel) {
        app.classList.add(`mpanel-${panel}`);
        if (panel === 'chronicle' || panel === 'species' || panel === 'inspector') {
          this.setRightTab(panel);
        }
        if (panel === 'charts') {
          setTimeout(() => this.charts.renderAll(this.sim), 20);
        }
      }
      setTimeout(() => this.renderer.resize(), 25);
    }

    updateCellTelemetry(pos) {
      const el = document.getElementById('cell-telemetry');
      if (!pos) return;
      const w = this.sim.world;
      const c = this.sim.climate;
      const i = pos.cy * w.W + pos.cx;
      const ter = ME.TERRAIN_NAMES[w.terrain[i]] || '-';
      const loc = w.getLocationName(pos.cx, pos.cy);
      const t = w.temp[i].toFixed(1);
      const m = Math.round(w.moisture[i] * 100);
      const isLand = w.elev[i] >= c.seaLevel;
      const bioLbl = isLand
        ? `植生 ${Math.round(w.veg[i] * 100)}% (腐肉 ${w.carrion[i].toFixed(1)})`
        : `プランクトン ${Math.round(w.plankton[i] * 100)}%`;
      const altM = Math.round((w.elev[i] - c.seaLevel) * 2000);
      el.textContent = `[${String(pos.cx).padStart(2, '0')},${String(pos.cy).padStart(2, '0')}] ${loc}・${ter} | ${t}°C | 湿度 ${m}% | ${bioLbl} | 標高 ${altM >= 0 ? '+' : ''}${altM}m`;
    }

    syncAll(forceLists = false, lightCharts = false) {
      // Fix D: release the ecosystem's watched-agent slot when nothing is selected
      if (!this.selectedAgentId && this.sim.eco.watchedAgentId !== null) {
        this.sim.eco.watchedAgentId = null;
        this.sim.eco.watchedDeath = null;
      }
      const st = this.sim.getStats();
      const dayLabel = st.dayPhase > 0.22 && st.dayPhase < 0.78 ? '昼' : '夜';

      // Fix 3: the headline clock is the geological world age; the raw
      // simulation (tick) year stays visible as the sub-label.
      document.getElementById('val-year').textContent = st.worldAgeLabel;
      document.getElementById('val-season').textContent = `Y${String(st.year).padStart(4, '0')}・${st.season}・${dayLabel}`;
      document.getElementById('val-bio-era').textContent = st.bioEra;
      document.getElementById('val-climate-era').textContent = st.climateEra;
      document.getElementById('val-temp').textContent = `${st.globalTemp >= 0 ? '+' : ''}${st.globalTemp.toFixed(1)}°C`;
      document.getElementById('val-sealevel').textContent = `${st.seaLevelMeters >= 0 ? '+' : ''}${st.seaLevelMeters.toFixed(1)}m`;
      document.getElementById('val-co2').textContent = `${st.co2}ppm`;
      document.getElementById('val-diversity').textContent = st.diversity.shannon.toFixed(2);
      document.getElementById('val-agents').textContent = st.counts.totalAgents.toLocaleString('en-US');

      document.getElementById('val-seed-short').textContent = `S:${st.seed}`;
      document.getElementById('stat-sp-ratio').textContent = `${st.extantSpecies} / ${st.extinctSpecies} (${st.totalSpeciesEver})`;
      document.getElementById('stat-precip-ice').textContent = `${st.precipIndex}% / ${st.iceFraction.toFixed(0)}%`;
      document.getElementById('stat-veg').textContent = `${(st.vegMean * 100).toFixed(1)}%`;
      document.getElementById('stat-tectonic').textContent = `${st.tectonics.splits} / ${st.tectonics.collisions}`;
      document.getElementById('stat-islands').textContent = `${st.tectonics.islandsActive} / ${st.tectonics.islandsBorn}`;
      document.getElementById('stat-hazards').textContent = `${st.wildfireCount} / ${st.epidemicCount}`;
      document.getElementById('stat-migrations').textContent = `${st.landBridgeMigrations}件`;
      document.getElementById('stat-perf').textContent = this.renderer.lowQuality ? '軽量' : '標準';

      const iceBtn = document.getElementById('btn-ice-age');
      const iceLbl = document.getElementById('lbl-ice-age');
      const iceBanner = document.getElementById('ice-age-banner');
      iceBtn.classList.toggle('active-ice', st.iceAgeActive);
      iceLbl.textContent = st.iceAgeActive ? '氷河期を終わらせる' : '氷河期を開始';
      iceBanner.hidden = !st.iceAgeActive && this.sim.climate.iceAgeStrength < 0.25;

      this.renderChronicle(forceLists);
      if (this.activeRightTab === 'species' || forceLists) {
        this.renderSpeciesList(forceLists);
      }
      if (this.activeRightTab === 'inspector') {
        this.renderInspector();
      }
      // Fix 0: Only update reintro <select> if species membership/extinct status actually changed & dropdown is not active!
      this.updateReintroSelect(null, false);
      if (!lightCharts) this.charts.renderAll(this.sim);
    }

    renderChronicle(force = false) {
      const topId = this.sim.chronicle.length > 0 ? this.sim.chronicle[0].id : 0;
      if (!force && topId === this._lastChronicleId) return;
      this._lastChronicleId = topId;

      const list = document.getElementById('chronicle-list');
      const frag = document.createDocumentFragment();
      const items = this.sim.chronicle.slice(0, 120);

      for (const c of items) {
        const div = document.createElement('div');
        const hasLoc = c.x !== null && c.y !== null;
        div.className = `chron-item${hasLoc ? ' has-loc' : ''}`;

        const tagCls =
          c.type === 'extinction' || c.severity === 'high' ? 'sev-high' :
          c.type === 'speciation' || c.type === 'landfall' || c.type === 'era' ? 'sev-speciation' :
          c.type === 'migration' || c.type === 'tectonic' || c.type === 'island' ? 'sev-migration' : '';

        div.innerHTML =
          `<div class="chron-meta">` +
            `<span class="mono">${c.worldAgeLabel || ME.worldAgeLabel(c.year)} (Y${String(c.year).padStart(4, '0')}) ${c.season}${hasLoc ? ` [${c.x},${c.y}]` : ''}</span>` +
            `<span class="chron-tag ${tagCls}">${TYPE_LABELS[c.type] || c.type}</span>` +
          `</div>` +
          `<div class="chron-text"></div>`;
        div.querySelector('.chron-text').textContent = c.text;

        if (hasLoc) {
          div.addEventListener('click', () => {
            this.selectedMarkerId = c.id;
            this.selectedAgentId = null;
            this.selectedAgentRecord = null;
            this.renderer.selectedMarkerId = c.id;
            this.renderer.selectedAgentId = null;
            this.setRightTab('inspector');
            this.renderInspector();
          });
        }
        frag.appendChild(div);
      }
      list.innerHTML = '';
      list.appendChild(frag);
    }

    renderSpeciesList(force = false) {
      const species = this.sim.eco.species;
      const filterSig = `${this.spSearch}|${this.spStatusFilter}|${this.spGuildFilter}`;
      const sig = filterSig + '||' + species.map((s) => `${s.id}:${s.count}:${s.extinctYear}:${s.techStage}`).join('|');
      if (!force && sig === this._lastSpeciesSig) return;
      this._lastSpeciesSig = sig;

      const extantNum = species.filter((s) => s.extinctYear === null && s.count > 0).length;
      document.getElementById('phylo-count').textContent = `現存${extantNum} / 累計${species.length}種`;

      const filtered = species.filter((sp) => {
        if (this.spStatusFilter === 'extant' && sp.extinctYear !== null) return false;
        if (this.spStatusFilter === 'extinct' && sp.extinctYear === null) return false;
        if (this.spGuildFilter !== 'all' && sp.guild !== this.spGuildFilter) return false;
        if (this.spSearch) {
          const hay = `${sp.code} ${sp.name} ${ME.GUILD_NAMES[sp.guild] || ''}`.toLowerCase();
          if (!hay.includes(this.spSearch)) return false;
        }
        return true;
      });

      const sorted = filtered.slice().sort((a, b) => {
        if ((a.extinctYear === null) !== (b.extinctYear === null)) {
          return a.extinctYear === null ? -1 : 1;
        }
        return b.count - a.count;
      });

      const list = document.getElementById('species-list');
      const frag = document.createDocumentFragment();
      for (const sp of sorted.slice(0, 120)) {
        const dead = sp.extinctYear !== null;
        const row = document.createElement('div');
        row.className = `sp-row${dead ? ' extinct' : ''}`;
        const mt = sp.meanTraits;
        const extraTag =
          (sp.guild === ME.GUILD.GIANT ? ' [巨体]' :
          sp.guild === ME.GUILD.INTELLIGENT ? ` [知性・段階${sp.techStage}]` : '') +
          (sp.isRelic ? ' [遺存]' : '') +
          (sp.domesticatedBy ? ' [家畜]' : '') +
          (sp.mutualismWith ? ' [共生]' : '');
        const locMeta = sp.originLocationName ? ` | 発祥:${sp.originLocationName}` : '';

        row.innerHTML =
          `<div class="sp-top">` +
            `<div class="sp-name-wrap">` +
              `<span class="sp-swatch" style="background:${sp.color}"></span>` +
              `<span class="sp-name">${sp.code} ${sp.name}${extraTag}</span>` +
            `</div>` +
            `<span class="sp-count mono${dead ? ' dead' : ''}">${dead ? `絶滅 Y${sp.extinctYear}` : `${sp.count}体`}</span>` +
          `</div>` +
          `<div class="sp-sub mono">${ME.GUILD_NAMES[sp.guild]} | G${sp.generation || 0} | 出現Y${sp.originYear}${locMeta} | 最大${sp.peakCount}${dead ? ` | 死因:${sp.extinctCause}` : ''}</div>` +
          `<div class="trait-bars mono">` +
            `<div class="t-item">速度 ${(mt.speed * 100).toFixed(0)}<div class="t-bar"><div class="t-fill" style="width:${Math.min(100, (mt.speed * 100)).toFixed(0)}%"></div></div></div>` +
            `<div class="t-item">体格 ${(mt.size * 100).toFixed(0)}<div class="t-bar"><div class="t-fill" style="width:${Math.min(100, (mt.size * 100)).toFixed(0)}%"></div></div></div>` +
            `<div class="t-item">防御 ${((mt.defense !== undefined ? mt.defense : 0.32) * 100).toFixed(0)}<div class="t-bar"><div class="t-fill" style="width:${Math.min(100, ((mt.defense !== undefined ? mt.defense : 0.32) * 100)).toFixed(0)}%"></div></div></div>` +
            `<div class="t-item">脳化 ${((mt.encephalization !== undefined ? mt.encephalization : 0.16) * 100).toFixed(0)}<div class="t-bar"><div class="t-fill" style="width:${Math.min(100, ((mt.encephalization !== undefined ? mt.encephalization : 0.16) * 100)).toFixed(0)}%"></div></div></div>` +
          `</div>`;

        if (dead) {
          const btn = document.createElement('button');
          btn.className = 'ctrl-btn sp-reintro-btn';
          btn.textContent = 'この種を再導入選択';
          btn.addEventListener('click', () => {
            this.setTool('reintroduce');
            this.updateReintroSelect(sp.id, true);
          });
          row.appendChild(btn);
        }
        frag.appendChild(row);
      }

      list.innerHTML = '';
      if (sorted.length === 0) {
        list.innerHTML = `<div class="empty-note" style="padding:8px">該当する種はありません。</div>`;
      } else {
        list.appendChild(frag);
      }
    }

    /**
     * Fix 0: Only rebuild <select> when species IDs or extinct status ACTUALLY changes,
     * and NEVER rebuild while focused/open so the user can smoothly tap & select any species!
     */
    updateReintroSelect(forceSelectedId = null, forceRebuild = false) {
      const sel = document.getElementById('reintro-species-select');
      if (!sel) return;

      // Never disrupt an open/focused dropdown!
      if (!forceSelectedId && (this._reintroFocused || document.activeElement === sel)) {
        return;
      }

      // Signature tracks ONLY species existence & extinct state (NOT per-tick population fluctuations!)
      const sig = this.sim.eco.species.map((s) => `${s.id}:${s.extinctYear === null ? 1 : 0}:${s.name}`).join('|');
      if (!forceRebuild && !forceSelectedId && sig === this._lastReintroSig) {
        return;
      }
      this._lastReintroSig = sig;

      const prev = forceSelectedId || sel.value;
      const sorted = this.sim.eco.species.slice().sort((a, b) => {
        if ((a.extinctYear !== null) !== (b.extinctYear !== null)) {
          return a.extinctYear !== null ? -1 : 1; // extinct species listed first
        }
        return a.originYear - b.originYear;
      });

      const frag = document.createDocumentFragment();
      for (const sp of sorted) {
        const opt = document.createElement('option');
        opt.value = sp.id;
        opt.textContent = `${sp.extinctYear !== null ? '[絶滅] ' : ''}${sp.code} ${sp.name}（${ME.GUILD_NAMES[sp.guild]}）`;
        frag.appendChild(opt);
      }
      sel.innerHTML = '';
      sel.appendChild(frag);

      if (prev && sorted.some((s) => s.id === prev)) {
        sel.value = prev;
      }
    }

    // Fix D: snapshot the selected agent's full record. Refreshed on every
    // inspector render while the agent is alive, so when it dies the panel
    // can keep showing its last known traits / location / fate. Only the
    // single selected agent is retained, so memory stays bounded.
    captureAgentRecord(ag) {
      if (this.sim.eco.watchedAgentId !== ag.id) {
        this.sim.eco.watchedAgentId = ag.id;
        this.sim.eco.watchedDeath = null;
      }
      const sp = this.sim.eco.speciesMap.get(ag.speciesId);
      const cx = ME.wrapX(Math.floor(ag.x));
      const cy = ME.clampY(Math.floor(ag.y));
      this.selectedAgentRecord = {
        id: ag.id,
        speciesId: ag.speciesId,
        guild: ag.guild,
        speciesName: sp ? sp.name : ag.speciesId,
        speciesCode: sp ? sp.code : ag.speciesId,
        speciesColor: sp ? sp.color : '#ccc',
        techStage: sp ? sp.techStage : 0,
        speciesCount: sp ? sp.count : 0,
        originLocationName: sp ? (sp.originLocationName || '') : '',
        generation: sp ? (sp.generation || 0) : 0,
        meanTraits: sp ? Object.assign({}, sp.meanTraits) : null,
        loc: this.sim.world.getLocationNameForGuild(cx, cy, ME.isMarineGuild(ag.guild)),
        cx,
        cy,
        age: ag.age,
        maxAge: ag.maxAge,
        energy: ag.energy,
        infected: ag.infected,
        immune: ag.immune,
        traits: Object.assign({}, ag.traits),
        deathCause: ag.deathCause || null,
        deathYear: typeof ag.deathYear === 'number' ? ag.deathYear : null,
        recordYear: this.sim.year,
      };
      return this.selectedAgentRecord;
    }

    agentCardHTML(rec, dead) {
      const optTemp = (15 + (rec.traits.heatTol - rec.traits.coldTol) * 20).toFixed(1);
      const hunger = Math.max(0, Math.round(100 - rec.energy));
      const stageRow =
        rec.guild === ME.GUILD.INTELLIGENT
          ? `<dt>知性発達段階</dt><dd>段階${rec.techStage}（${rec.techStage === 1 ? '群猟・採集' : rec.techStage === 2 ? '道具使用' : '火使用'}）</dd>`
          : rec.guild === ME.GUILD.GIANT
          ? `<dt>生態区分</dt><dd>巨体種（恐竜級）</dd>`
          : '';
      const fateRows = dead
        ? `<dt>状態</dt><dd>死亡（最終記録）</dd>` +
          `<dt>死亡年</dt><dd>${rec.deathYear !== null ? `${ME.worldAgeLabel(rec.deathYear)} (Y${String(rec.deathYear).padStart(4, '0')})` : '不明'}</dd>` +
          `<dt>死因</dt><dd>${DEATH_CAUSE_LABELS[rec.deathCause] || rec.deathCause || '不明'}</dd>`
        : '';
      const mt = rec.meanTraits;
      const df = rec.traits.defense !== undefined ? rec.traits.defense : 0.32;
      const en = rec.traits.encephalization !== undefined ? rec.traits.encephalization : 0.16;
      const dx = rec.traits.dexterity !== undefined ? rec.traits.dexterity : 0.16;
      return (
        `<div class="insp-card">` +
          `<div class="insp-title">` +
            `<span>個体 #${rec.id}${dead ? '（死亡）' : ''}</span>` +
            `<span class="mono" style="color:${rec.speciesColor}">${rec.speciesCode}</span>` +
          `</div>` +
          `<dl class="kv-grid mono">` +
            `<dt>所属種</dt><dd>${rec.speciesName}</dd>` +
            `<dt>役割ギルド</dt><dd>${ME.GUILD_NAMES[rec.guild] || rec.guild} (G${rec.generation || 0})</dd>` +
            (rec.originLocationName ? `<dt>種の発祥地</dt><dd>${rec.originLocationName}</dd>` : '') +
            stageRow +
            fateRows +
            `<dt>${dead ? '最期の場所' : '現在地'}</dt><dd>${rec.loc} [${rec.cx},${rec.cy}]</dd>` +
            `<dt>年齢 / 寿命</dt><dd>${rec.age.toFixed(1)} / ${rec.maxAge.toFixed(1)} 年</dd>` +
            `<dt>空腹度</dt><dd>${hunger}% (残エネルギー ${rec.energy.toFixed(0)})</dd>` +
            `<dt>健康状態</dt><dd>${rec.infected > 0 ? '感染中' : rec.immune > 0 ? '免疫保有' : '正常'}</dd>` +
            `<dt>至適気温</dt><dd>${optTemp}°C</dd>` +
            `<dt>活動性</dt><dd>${rec.traits.nocturnal > 0.55 ? '夜行性傾向' : '昼行性傾向'}</dd>` +
          `</dl>` +
        `</div>` +
        `<div class="insp-card">` +
          `<div class="insp-title"><span>個体形質 vs 種平均 (${rec.speciesCount}体)</span></div>` +
          `<dl class="kv-grid mono">` +
            `<dt>移動速度</dt><dd>${(rec.traits.speed * 100).toFixed(0)} / 平均 ${mt ? (mt.speed * 100).toFixed(0) : '-'}</dd>` +
            `<dt>体格</dt><dd>${(rec.traits.size * 100).toFixed(0)} / 平均 ${mt ? (mt.size * 100).toFixed(0) : '-'}</dd>` +
            `<dt>防御</dt><dd>${(df * 100).toFixed(0)} / 平均 ${mt ? ((mt.defense !== undefined ? mt.defense : 0.32) * 100).toFixed(0) : '-'}</dd>` +
            `<dt>耐寒性</dt><dd>${(rec.traits.coldTol * 100).toFixed(0)} / 平均 ${mt ? (mt.coldTol * 100).toFixed(0) : '-'}</dd>` +
            `<dt>耐暑性</dt><dd>${(rec.traits.heatTol * 100).toFixed(0)} / 平均 ${mt ? (mt.heatTol * 100).toFixed(0) : '-'}</dd>` +
            `<dt>社会性</dt><dd>${((rec.traits.sociality || 0.45) * 100).toFixed(0)} / 平均 ${mt ? ((mt.sociality || 0.45) * 100).toFixed(0) : '-'}</dd>` +
            `<dt>脳化指数</dt><dd>${(en * 100).toFixed(0)} / 平均 ${mt ? ((mt.encephalization !== undefined ? mt.encephalization : 0.16) * 100).toFixed(0) : '-'}</dd>` +
            `<dt>器用さ</dt><dd>${(dx * 100).toFixed(0)} / 平均 ${mt ? ((mt.dexterity !== undefined ? mt.dexterity : 0.16) * 100).toFixed(0) : '-'}</dd>` +
          `</dl>` +
        `</div>`
      );
    }

    renderInspector() {
      const body = document.getElementById('inspector-body');
      if (this.selectedAgentId) {
        const ag = this.sim.eco.agents.find((a) => a.id === this.selectedAgentId && a.alive);
        if (ag) {
          // Alive: refresh the retained record, then render it live.
          const rec = this.captureAgentRecord(ag);
          body.innerHTML = this.agentCardHTML(rec, false);
          return;
        }
        // Fix D: the agent died — keep showing its last record (with death
        // year & cause) instead of discarding the panel. The exact fate is
        // recovered from the ecosystem's bounded recent-deaths ring.
        const rec = this.selectedAgentRecord;
        if (rec && rec.id === this.selectedAgentId) {
          if (rec.deathYear === null) {
            // First choice: the ecosystem's dedicated watched-agent slot.
            const wd = this.sim.eco.watchedDeath;
            if (wd && wd.id === rec.id) {
              rec.deathYear = wd.year;
              rec.deathCause = wd.cause;
            }
          }
          if (rec.deathYear === null) {
            const deaths = this.sim.eco.recentDeaths || [];
            for (let i = deaths.length - 1; i >= 0; i--) {
              if (deaths[i].id === rec.id) {
                rec.deathYear = deaths[i].year;
                rec.deathCause = deaths[i].cause;
                break;
              }
            }
            if (rec.deathYear === null) {
              // Not in the ring (e.g. died long before selection tracking):
              // fall back to the last year it was seen alive.
              rec.deathYear = rec.recordYear;
              rec.deathCause = rec.deathCause || 'unknown';
            }
          }
          body.innerHTML = this.agentCardHTML(rec, true);
          return;
        }
        body.innerHTML = `<div class="empty-note">選択中の個体 #${this.selectedAgentId} は死亡または消滅しました。マップ上の別個体をタップしてください。</div>`;
        return;
      }

      if (this.selectedMarkerId) {
        const m = this.sim.chronicle.find((c) => c.id === this.selectedMarkerId);
        if (m) {
          body.innerHTML =
            `<div class="insp-card">` +
              `<div class="insp-title">` +
                `<span>歴史観測マーカー</span>` +
                `<span class="mono">${m.worldAgeLabel || ME.worldAgeLabel(m.year)} (Y${String(m.year).padStart(4, '0')}) ${m.season}</span>` +
              `</div>` +
              `<dl class="kv-grid mono" style="margin-bottom:8px">` +
                `<dt>種別</dt><dd>${TYPE_LABELS[m.type] || m.type}</dd>` +
                `<dt>座標</dt><dd>[${m.x}, ${m.y}]</dd>` +
              `</dl>` +
              `<div class="chron-text" id="insp-marker-txt"></div>` +
            `</div>`;
          body.querySelector('#insp-marker-txt').textContent = m.text;
          return;
        }
      }

      body.innerHTML = `<div class="empty-note">マップ上の生物個体、または年代記マーカーをタップすると詳細形質と記録を表示します。</div>`;
    }

    renderSlotList() {
      const container = document.getElementById('slot-list');
      const slots = ME.Storage.listSlots();
      if (slots.length === 0) {
        container.innerHTML = `<div class="empty-note">保存済みスロットはありません。</div>`;
        return;
      }
      container.innerHTML = '';
      for (const sl of slots) {
        const row = document.createElement('div');
        row.className = 'slot-row';
        row.innerHTML =
          `<div>` +
            `<div class="slot-name"></div>` +
            `<div class="slot-meta mono">Y${sl.year} | ${sl.temp.toFixed(1)}°C | ${sl.agents}体 | S:${sl.seed}</div>` +
          `</div>` +
          `<div class="slot-btns">` +
            `<button class="ctrl-btn btn-load">読込</button>` +
            `<button class="ctrl-btn danger-outline btn-del">削除</button>` +
          `</div>`;
        row.querySelector('.slot-name').textContent = sl.name;
        row.querySelector('.btn-load').addEventListener('click', () => {
          if (ME.Storage.loadSlot(sl.name, this.sim)) {
            ME.Storage.saveAuto(this.sim);
            this._lastReintroSig = '';
            this.syncAll(true);
            document.getElementById('save-modal').hidden = true;
          }
        });
        row.querySelector('.btn-del').addEventListener('click', () => {
          ME.Storage.deleteSlot(sl.name);
          this.renderSlotList();
        });
        container.appendChild(row);
      }
    }
  }

  ME.UIController = UIController;
})(window);
