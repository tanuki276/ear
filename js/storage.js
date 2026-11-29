(function (global) {
  'use strict';

  const ME = (global.MiniEarth = global.MiniEarth || {});

  const Storage = {
    saveAuto(sim) {
      try {
        const json = JSON.stringify(sim.serialize());
        localStorage.setItem(ME.STORAGE_KEY, json);
        return true;
      } catch (e) {
        console.warn('Auto-save failed:', e);
        return false;
      }
    },

    loadAuto(sim) {
      try {
        const raw = localStorage.getItem(ME.STORAGE_KEY);
        if (!raw) return false;
        const data = JSON.parse(raw);
        return sim.deserialize(data);
      } catch (e) {
        console.warn('Auto-load failed:', e);
        return false;
      }
    },

    clearAuto() {
      try {
        localStorage.removeItem(ME.STORAGE_KEY);
      } catch (_) {}
    },

    listSlots() {
      try {
        const raw = localStorage.getItem(ME.SLOTS_KEY);
        if (!raw) return [];
        const obj = JSON.parse(raw);
        return Object.entries(obj)
          .map(([name, entry]) => ({
            name,
            savedAt: entry.savedAt,
            year: entry.year,
            seed: entry.seed,
            temp: entry.temp,
            agents: entry.agents,
          }))
          .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
      } catch (_) {
        return [];
      }
    },

    saveSlot(name, sim) {
      const cleanName = String(name || '').trim().slice(0, 40) || `記録-${sim.year}年`;
      try {
        const raw = localStorage.getItem(ME.SLOTS_KEY);
        const obj = raw ? JSON.parse(raw) : {};
        const stats = sim.getStats();
        obj[cleanName] = {
          savedAt: Date.now(),
          year: stats.year,
          seed: stats.seed,
          temp: stats.globalTemp,
          agents: stats.counts.totalAgents,
          state: sim.serialize(),
        };
        localStorage.setItem(ME.SLOTS_KEY, JSON.stringify(obj));
        return cleanName;
      } catch (e) {
        console.warn('Save slot failed:', e);
        return null;
      }
    },

    loadSlot(name, sim) {
      try {
        const raw = localStorage.getItem(ME.SLOTS_KEY);
        if (!raw) return false;
        const obj = JSON.parse(raw);
        if (!obj[name] || !obj[name].state) return false;
        return sim.deserialize(obj[name].state);
      } catch (e) {
        console.warn('Load slot failed:', e);
        return false;
      }
    },

    deleteSlot(name) {
      try {
        const raw = localStorage.getItem(ME.SLOTS_KEY);
        if (!raw) return false;
        const obj = JSON.parse(raw);
        delete obj[name];
        localStorage.setItem(ME.SLOTS_KEY, JSON.stringify(obj));
        return true;
      } catch (_) {
        return false;
      }
    },

    exportJSON(sim) {
      const data = sim.serialize();
      const st = sim.getStats();
      const season = ME.SEASONS[sim.tickInYear] || '春';

      // Fix E: human-facing export layout (key order is intentional).
      // 1) The very first key records WHEN this world was exported, both in
      //    the game's own calendar (miniEarthDate: tick year / season) and
      //    in the reconstructed real geological age (worldAgeYears/Label).
      const exportedAt = {
        miniEarthDate: {
          tickYear: sim.year,
          season,
          tickInYear: sim.tickInYear,
          totalTicks: sim.totalTicks,
          label: `Y${sim.year} ${season}`,
        },
        worldAgeYears: st.worldAgeYears,
        worldAgeLabel: st.worldAgeLabel,
      };

      // 2) Each species record leads with its traits (特徴), then its birth
      //    year (originYear) and extinction year (extinctYear). The original
      //    trait keys are ALSO kept in their usual places so that import /
      //    deserialize reads exactly the same fields as before.
      const reorderSpecies = (s) => {
        const rec = {
          traits: {
            baseTraits: s.baseTraits,
            meanTraits: s.meanTraits,
          },
          originYear: s.originYear !== undefined ? s.originYear : 0,
          extinctYear: s.extinctYear !== undefined ? s.extinctYear : null,
        };
        for (const k of Object.keys(s)) {
          if (k === 'originYear' || k === 'extinctYear') continue;
          rec[k] = s[k];
        }
        return rec;
      };

      const out = {
        exportedAt,
        guildGaps: st.guildGaps,
        deathCauseDefinitions: Object.assign({}, ME.DEATH_CAUSE_DEFINITIONS),
      };
      for (const k of Object.keys(data)) {
        if (k === 'eco' && data.eco) {
          const ecoOut = {};
          for (const ek of Object.keys(data.eco)) {
            ecoOut[ek] = ek === 'species' ? (data.eco.species || []).map(reorderSpecies) : data.eco[ek];
          }
          out.eco = ecoOut;
        } else {
          out[k] = data[k];
        }
      }
      return JSON.stringify(out);
    },

    importJSON(sim, jsonStr) {
      try {
        const data = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
        return sim.deserialize(data);
      } catch (e) {
        console.warn('Import JSON failed:', e);
        return false;
      }
    },
  };

  ME.Storage = Storage;
})(window);
