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
      return JSON.stringify(sim.serialize());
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
