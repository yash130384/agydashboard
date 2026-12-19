/* ==========================================================================
   DRAGONHOUSE MOBILE & TABLET FLOORPLAN PWA CONTROLLER
   Adaptive Touch & Mouse UI: Architectural SVG Floorplans (EG/OG/DG),
   Live Telemetry, Ventilation Timers & Full HA Entity Control.
   Note: Device assignment & positioning remain exclusively in desktop HAUS tab.
   ========================================================================== */
(function () {
  'use strict';

  // ---- State ----
  var state = {
    data: null,
    history: null,
    historyHours: 24,
    activeFloor: localStorage.getItem('m_active_floor') || 'eg',
    activeMobileTab: 'plan',     // 'plan' | 'rooms' | 'climate'
    activeSideTab: 'rooms',      // 'rooms' | 'climate'
    deviceFilter: 'all',         // 'all' | 'light' | 'climate' | 'sensor' | 'other'
    selectedType: null,          // null | 'device' | 'room'
    selectedId: null,
    isLoading: false,
    isInteracting: false,
    interactReleaseTimer: null,
    unlockConfirm: {},           // { [entityId]: timeoutId }
    deferredInstallPrompt: null,
    zoom: { scale: 1, tx: 0, ty: 0 },
    lastTap: { ts: 0, x: 0, y: 0 },
    pollTimer: null,
    histTimer: null,
    ventTickTimer: null,
    toastTimer: null,
    undoAction: null,
    roomChart: null,
    roomChartKey: null,
    climateCharts: {},
    lastSplitMode: null,
    lastHistoryFetchTs: 0,
    lastRoomsHtmlHash: ''
  };

  var RGB_SWATCHES = [
    { label: 'Warmweiß', rgb: [255, 196, 120], hex: '#ffc478' },
    { label: 'Neutral', rgb: [255, 244, 224], hex: '#fff4e0' },
    { label: 'Amber', rgb: [245, 158, 11], hex: '#f59e0b' },
    { label: 'Koralle', rgb: [251, 113, 133], hex: '#fb7185' },
    { label: 'Lavendel', rgb: [167, 139, 250], hex: '#a78bfa' },
    { label: 'Himmel', rgb: [56, 189, 248], hex: '#38bdf8' },
    { label: 'Minze', rgb: [45, 212, 191], hex: '#2dd4bf' }
  ];

  var HVAC_LABELS = {
    heat: 'Heizen',
    off: 'Aus',
    auto: 'Auto',
    cool: 'Kühlen',
    heat_cool: 'Auto H/K',
    dry: 'Entfeuchten',
    fan_only: 'Lüfter'
  };

  var KIND_FALLBACK_ICON = {
    climate: '🌡️',
    light: '💡',
    switch: '🔌',
    cover: '🪟',
    fan: '💨',
    lock: '🔒',
    media_player: '📺',
    vacuum: '🤖',
    binary_sensor: '👁️',
    sensor: '🌡️',
    solar: '☀️'
  };

  // ---- Helpers ----
  function $(id) {
    return document.getElementById(id);
  }

  function _esc(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function _fmtNum(val, dec) {
    if (val === null || val === undefined || val === '' || Number.isNaN(Number(val))) return '--';
    var d = dec === undefined ? 1 : dec;
    return Number(val).toFixed(d).replace('.', ',');
  }

  function _rgbToHex(rgb) {
    if (!Array.isArray(rgb) || rgb.length !== 3) return '#ffc478';
    return '#' + rgb.map(function (c) {
      var n = Math.max(0, Math.min(255, Math.round(Number(c) || 0)));
      return n.toString(16).padStart(2, '0');
    }).join('');
  }

  function _hexToRgb(hex) {
    var clean = String(hex || '').replace('#', '');
    if (clean.length !== 6) return [255, 196, 120];
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0
    ];
  }

  function _relTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    var diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    if (diffSec < 60) return 'gerade eben';
    var min = Math.floor(diffSec / 60);
    if (min < 60) return 'vor ' + min + ' Min.';
    var hrs = Math.floor(min / 60);
    if (hrs < 24) return 'vor ' + hrs + ' Std.';
    var days = Math.floor(hrs / 24);
    return 'vor ' + days + ' Tg.';
  }

  function _shortLabel(str, maxLen) {
    var s = String(str || '').trim();
    if (s.length <= maxLen) return s;
    return s.slice(0, maxLen - 1).trimEnd() + '…';
  }

  function _vibrate(ms) {
    try {
      if (navigator.vibrate) navigator.vibrate(ms || 10);
    } catch (_) {}
  }

  function _isSplitMode() {
    var isWide = window.matchMedia && window.matchMedia('(min-width: 900px)').matches;
    var isLandscapePhone = window.matchMedia && window.matchMedia('(min-width: 560px) and (max-height: 500px)').matches;
    return Boolean(isWide || isLandscapePhone);
  }

  function _isVisionGlass() {
    return document.documentElement.getAttribute('data-theme') === 'vision-glass';
  }

  function _getChartPalette() {
    var isVG = _isVisionGlass();
    return {
      isVG: isVG,
      grid: isVG ? 'rgba(15, 23, 42, 0.09)' : 'rgba(148, 163, 184, 0.14)',
      tick: isVG ? '#475569' : '#94a3b8',
      text: isVG ? '#0f172a' : '#f1f5f9',
      ist: isVG ? '#c2410c' : '#fbbf24',
      soll: isVG ? '#005a8c' : '#38bdf8',
      hum: isVG ? '#0f766e' : '#2dd4bf',
      humFill: isVG ? 'rgba(15, 118, 110, 0.12)' : 'rgba(45, 212, 191, 0.11)'
    };
  }

  function _markInteracting(holdMs) {
    state.isInteracting = true;
    if (state.interactReleaseTimer) {
      clearTimeout(state.interactReleaseTimer);
      state.interactReleaseTimer = null;
    }
    if (holdMs && holdMs > 0) {
      state.interactReleaseTimer = setTimeout(function () {
        state.isInteracting = false;
        state.interactReleaseTimer = null;
      }, holdMs);
    }
  }

  function _releaseInteracting(delayMs) {
    if (state.interactReleaseTimer) {
      clearTimeout(state.interactReleaseTimer);
      state.interactReleaseTimer = null;
    }
    state.interactReleaseTimer = setTimeout(function () {
      state.isInteracting = false;
      state.interactReleaseTimer = null;
    }, delayMs === undefined ? 650 : delayMs);
  }

  // ---- Shared Ventilation Timers (same localStorage key as desktop cockpit) ----
  function _loadVentTimers() {
    try {
      var raw = localStorage.getItem('hc_vent_timers');
      var parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function _saveVentTimers(map) {
    try {
      localStorage.setItem('hc_vent_timers', JSON.stringify(map));
    } catch (_) {}
  }

  function _formatMMSS(totalSec) {
    var s = Math.max(0, Math.floor(totalSec));
    var m = Math.floor(s / 60);
    var r = s % 60;
    return String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
  }

  function _getActiveTimer(roomId) {
    var timers = _loadVentTimers();
    var entry = timers[roomId];
    if (!entry || !entry.endTs) return null;
    var remSec = Math.floor((entry.endTs - Date.now()) / 1000);
    if (remSec <= 0) {
      delete timers[roomId];
      _saveVentTimers(timers);
      return null;
    }
    return { endTs: entry.endTs, durationMin: entry.durationMin || 5, remSec: remSec };
  }

  function _startVentTimer(roomId, durationMin) {
    var mins = Math.max(1, Math.min(60, Number(durationMin) || 10));
    var timers = _loadVentTimers();
    timers[roomId] = { endTs: Date.now() + mins * 60000, durationMin: mins };
    _saveVentTimers(timers);
    _vibrate(15);
    _showToast('Lüftungstimer gestartet · ' + mins + ' Min');
    _renderAll();
  }

  function _stopVentTimer(roomId) {
    var timers = _loadVentTimers();
    if (timers[roomId]) {
      delete timers[roomId];
      _saveVentTimers(timers);
      _showToast('Lüftungstimer gestoppt');
      _renderAll();
    }
  }

  // ---- Toast / Undo ----
  function _showToast(msg, undoLabel, onUndo) {
    var toast = $('mToast');
    var txt = $('mToastText');
    var undoBtn = $('mToastUndo');
    if (!toast || !txt || !undoBtn) return;

    txt.textContent = msg;
    if (typeof onUndo === 'function') {
      state.undoAction = onUndo;
      undoBtn.textContent = undoLabel || 'Rückgängig';
      undoBtn.style.display = 'inline-flex';
    } else {
      state.undoAction = null;
      undoBtn.style.display = 'none';
    }
    toast.style.display = 'flex';
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      toast.style.display = 'none';
      state.undoAction = null;
    }, onUndo ? 5500 : 2800);
  }

  // ---- Theme ----
  function _syncThemeUi() {
    var isVG = _isVisionGlass();
    var icon = $('mThemeIcon');
    if (icon) icon.textContent = isVG ? '🌙' : '☀️';
    var meta = $('metaThemeColor');
    if (meta) meta.setAttribute('content', isVG ? '#f0f6fc' : '#080d16');
  }

  function _toggleTheme() {
    var isVG = _isVisionGlass();
    if (isVG) {
      document.documentElement.setAttribute('data-theme', 'dark');
      try { localStorage.setItem('lcars-theme', 'classic'); } catch (_) {}
    } else {
      document.documentElement.setAttribute('data-theme', 'vision-glass');
      try { localStorage.setItem('lcars-theme', 'vision-glass'); } catch (_) {}
    }
    _syncThemeUi();
    _destroyRoomChart();
    _renderAll();
  }

  // ---- Data Access Helpers ----
  function _getLevels() {
    if (!state.data || !state.data.plan || !Array.isArray(state.data.plan.levels)) return [];
    return state.data.plan.levels;
  }

  function _getLevelObj(levelId) {
    var lvls = _getLevels();
    for (var i = 0; i < lvls.length; i++) {
      if (lvls[i].id === levelId) return lvls[i];
    }
    return lvls[0] || null;
  }

  function _getFloorMeta(levelId) {
    var list = (state.data && state.data.floors_meta) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === levelId) return list[i];
    }
    return null;
  }

  function _getRoomMeta(roomId) {
    if (!state.data || !state.data.rooms) return null;
    return state.data.rooms[roomId] || null;
  }

  function _getDeviceById(deviceId) {
    var list = (state.data && state.data.devices) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === deviceId) return list[i];
    }
    return null;
  }

  function _getFloorDevices(levelId) {
    var list = (state.data && state.data.devices) || [];
    return list.filter(function (d) { return d.level === levelId; });
  }

  function _getRoomDevices(roomId) {
    var list = (state.data && state.data.devices) || [];
    return list.filter(function (d) { return d.room === roomId; });
  }

  function _matchesFilter(dev, filter) {
    if (!filter || filter === 'all') return true;
    var ents = dev.entities || [];
    if (filter === 'light') return dev.kind === 'light' || ents.some(function (e) { return e.domain === 'light'; });
    if (filter === 'climate') return dev.kind === 'climate' || ents.some(function (e) { return e.domain === 'climate'; });
    if (filter === 'sensor') {
      return dev.kind === 'sensor' || dev.kind === 'binary_sensor' || dev.kind === 'solar' ||
        ents.some(function (e) { return e.domain === 'sensor' || e.domain === 'binary_sensor'; });
    }
    if (filter === 'other') {
      return ['switch', 'cover', 'fan', 'lock', 'media_player', 'vacuum'].indexOf(dev.kind) !== -1 ||
        ents.some(function (e) {
          return ['switch', 'cover', 'fan', 'lock', 'media_player', 'vacuum'].indexOf(e.domain) !== -1;
        });
    }
    return true;
  }

  function _findEntity(entityId) {
    var devs = (state.data && state.data.devices) || [];
    for (var i = 0; i < devs.length; i++) {
      var ents = devs[i].entities || [];
      for (var j = 0; j < ents.length; j++) {
        if (ents[j].entity_id === entityId) return { device: devs[i], entity: ents[j] };
      }
    }
    return null;
  }

  // ---- API Fetch & Control ----
  function _setConnBanner(msg, showLogin) {
    var banner = $('mConnBanner');
    var text = $('mConnBannerText');
    var loginLink = $('mConnLoginLink');
    if (!banner || !text || !loginLink) return;
    if (!msg) {
      banner.style.display = 'none';
      return;
    }
    text.textContent = msg;
    loginLink.style.display = showLogin ? 'inline-flex' : 'none';
    banner.style.display = 'flex';
  }

  function fetchState(manual) {
    if (state.isLoading && !manual) return Promise.resolve();
    state.isLoading = true;
    var spin = document.querySelector('#mRefreshBtn .m-refresh-glyph');
    if (manual && spin) spin.classList.add('is-spinning');

    return fetch('/api/mobile/state', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (resp) {
        if (resp.status === 401 || resp.status === 403) {
          _setConnBanner(
            resp.status === 401 ? 'Sitzung abgelaufen — bitte neu anmelden' : 'Kein Zugriff auf die Smart-Home-Steuerung',
            resp.status === 401
          );
          throw new Error('auth_' + resp.status);
        }
        if (!resp.ok) {
          return resp.json().catch(function () { return {}; }).then(function (j) {
            throw new Error(j.error || ('HTTP ' + resp.status));
          });
        }
        return resp.json();
      })
      .then(function (payload) {
        if (!payload || !payload.ok) {
          throw new Error((payload && payload.error) || 'Ungültige Antwort');
        }
        state.data = payload;
        _setConnBanner('', false);

        // Validate activeFloor against plan
        var lvls = _getLevels();
        if (lvls.length && !lvls.some(function (l) { return l.id === state.activeFloor; })) {
          state.activeFloor = lvls[0].id;
        }
        // Clear stale selection if removed
        if (state.selectedType === 'device' && state.selectedId && !_getDeviceById(state.selectedId)) {
          state.selectedType = null;
          state.selectedId = null;
        }
        if (state.selectedType === 'room' && state.selectedId && !_getRoomMeta(state.selectedId)) {
          state.selectedType = null;
          state.selectedId = null;
        }

        _renderAll();
      })
      .catch(function (err) {
        if (err && String(err.message || '').indexOf('auth_') === 0) return;
        _setConnBanner('Verbindung unterbrochen — ' + (err && err.message ? err.message : 'Offline'), false);
      })
      .finally(function () {
        state.isLoading = false;
        if (spin) spin.classList.remove('is-spinning');
      });
  }

  function fetchHistory(hours, force) {
    var h = hours || state.historyHours || 24;
    if (!force && state.history && state.history.hours === h && (Date.now() - state.lastHistoryFetchTs) < 120000) {
      return Promise.resolve(state.history);
    }
    state.historyHours = h;
    return fetch('/api/house/climate-history?hours=' + encodeURIComponent(h), { credentials: 'same-origin', cache: 'no-store' })
      .then(function (resp) {
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return resp.json();
      })
      .then(function (hist) {
        state.history = hist;
        state.lastHistoryFetchTs = Date.now();
        if (state.selectedType === 'room' && state.selectedId) {
          _renderRoomChart(state.selectedId, true);
        }
        return hist;
      })
      .catch(function () {
        return null;
      });
  }

  function _sendControl(payload, opts) {
    opts = opts || {};
    _vibrate(10);
    return fetch('/api/mobile/control', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
      .then(function (resp) {
        if (resp.status === 401 || resp.status === 403) {
          _setConnBanner(
            resp.status === 401 ? 'Sitzung abgelaufen — bitte neu anmelden' : 'Keine Steuerberechtigung',
            resp.status === 401
          );
          throw new Error('Keine Berechtigung');
        }
        return resp.json().then(function (j) {
          if (!resp.ok || !j.success) {
            throw new Error(j.error || ('HTTP ' + resp.status));
          }
          return j;
        });
      })
      .then(function (res) {
        if (opts.toast) {
          _showToast(opts.toast, opts.undoLabel, opts.onUndo);
        }
        setTimeout(function () {
          if (!state.isInteracting) fetchState(false);
        }, 350);
        return res;
      })
      .catch(function (err) {
        _showToast('Fehler: ' + (err && err.message ? err.message : 'Steuerung fehlgeschlagen'));
        fetchState(false);
        throw err;
      });
  }

  // Optimistic local mutations for snappy touch feedback
  function _optimisticLight(eids, targetOn, brightnessPct, ctKelvin, rgbColor) {
    var set = {};
    eids.forEach(function (id) { set[id] = true; });
    ((state.data && state.data.devices) || []).forEach(function (dev) {
      var changed = false;
      (dev.entities || []).forEach(function (ent) {
        if (ent.domain === 'light' && set[ent.entity_id]) {
          if (targetOn !== null && targetOn !== undefined) {
            ent.controls.on = targetOn;
            ent.active = targetOn;
            ent.state = targetOn ? 'on' : 'off';
          }
          if (brightnessPct !== null && brightnessPct !== undefined) {
            ent.controls.brightness_pct = brightnessPct;
            if (brightnessPct > 0) {
              ent.controls.on = true;
              ent.active = true;
              ent.state = 'on';
            } else {
              ent.controls.on = false;
              ent.active = false;
              ent.state = 'off';
            }
          }
          if (ctKelvin !== null && ctKelvin !== undefined) ent.controls.color_temp_kelvin = ctKelvin;
          if (rgbColor) ent.controls.rgb_color = rgbColor;
          changed = true;
        }
      });
      if (changed) {
        dev.active = (dev.entities || []).some(function (e) { return e.active; });
      }
    });
    // Recalculate room lights_on quickly
    if (state.data && state.data.rooms) {
      Object.keys(state.data.rooms).forEach(function (rid) {
        var r = state.data.rooms[rid];
        var onCnt = 0;
        var totCnt = 0;
        _getRoomDevices(rid).forEach(function (d) {
          (d.entities || []).forEach(function (e) {
            if (e.domain === 'light') {
              totCnt += 1;
              if (e.controls && e.controls.on) onCnt += 1;
            }
          });
        });
        r.lights_on = onCnt;
        r.lights_total = totCnt;
      });
    }
    _recomputeFloorLightCounts();
  }

  function _recomputeFloorLightCounts() {
    if (!state.data || !state.data.floors_meta) return;
    var totalOn = 0;
    state.data.floors_meta.forEach(function (fm) {
      var on = 0;
      var tot = 0;
      _getFloorDevices(fm.id).forEach(function (d) {
        (d.entities || []).forEach(function (e) {
          if (e.domain === 'light') {
            tot += 1;
            if (e.controls && e.controls.on) on += 1;
          }
        });
      });
      fm.lights_on = on;
      fm.lights_total = tot;
      totalOn += on;
    });
    if (state.data.summary) state.data.summary.lights_on = totalOn;
  }

  function _toggleLightEntities(entityIds, action, extra, label) {
    var eids = Array.isArray(entityIds) ? entityIds.filter(Boolean) : [entityIds];
    if (!eids.length) return;
    extra = extra || {};
    var payload = {
      domain: 'light',
      action: action,
      entity_ids: eids
    };
    if (extra.brightness_pct !== undefined) payload.brightness_pct = extra.brightness_pct;
    if (extra.color_temp_kelvin !== undefined) payload.color_temp_kelvin = extra.color_temp_kelvin;
    if (extra.rgb_color !== undefined) payload.rgb_color = extra.rgb_color;

    var optOn = action === 'turn_off' ? false : (action === 'turn_on' ? true : null);
    if (action === 'toggle' && eids.length === 1) {
      var found = _findEntity(eids[0]);
      if (found) optOn = !found.entity.controls.on;
    }
    _optimisticLight(eids, optOn, extra.brightness_pct, extra.color_temp_kelvin, extra.rgb_color);
    _renderAll();
    _sendControl(payload, { toast: label || null });
  }

  function _setClimateTemp(entityId, newTemp, roomName) {
    var found = _findEntity(entityId);
    if (!found) return;
    var ctrls = found.entity.controls || {};
    var minT = Number(ctrls.min_temp);
    var maxT = Number(ctrls.max_temp);
    if (!Number.isFinite(minT)) minT = 14;
    if (!Number.isFinite(maxT)) maxT = 26;
    var clamped = Math.max(minT, Math.min(maxT, Math.round(Number(newTemp) * 2) / 2));
    var prev = ctrls.target_temperature;

    ctrls.target_temperature = clamped;
    var cur = ctrls.current_temperature;
    ctrls.is_heating = ctrls.hvac_mode !== 'off' && cur !== null && clamped > cur + 0.05;
    found.entity.active = ctrls.is_heating;
    var rm = _getRoomMeta(found.device.room);
    if (rm) {
      rm.target_temperature = clamped;
      rm.is_heating = ctrls.is_heating;
    }
    _renderAll();

    _sendControl(
      { domain: 'climate', action: 'set_temperature', entity_id: entityId, temperature: clamped },
      {
        toast: (roomName || found.entity.name) + ': ' + _fmtNum(clamped, 1) + ' °C',
        undoLabel: prev !== null && prev !== undefined ? ('↺ ' + _fmtNum(prev, 1) + '°') : null,
        onUndo: (prev !== null && prev !== undefined && prev !== clamped)
          ? function () { _setClimateTemp(entityId, prev, roomName); }
          : null
      }
    );
  }

  // ---- Geometry Helpers (matching desktop lcars_dashboard.js) ----
  function _roomPolygon(r) {
    if (r && Array.isArray(r.polygon) && r.polygon.length >= 3) return r.polygon;
    if (r && Array.isArray(r.rect) && r.rect.length === 4) {
      var rx = Number(r.rect[0]) || 0, ry = Number(r.rect[1]) || 0,
          rw = Number(r.rect[2]) || 1, rh = Number(r.rect[3]) || 1;
      return [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]];
    }
    return [[0, 0], [1, 0], [1, 1], [0, 1]];
  }

  function _polyBbox(poly) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (var i = 0; i < poly.length; i++) {
      var x = Number(poly[i][0]), y = Number(poly[i][1]);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (!Number.isFinite(minX)) return [0, 0, 1, 1];
    return [minX, minY, maxX - minX, maxY - minY];
  }

  function _distPtSeg(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var l2 = dx * dx + dy * dy;
    if (l2 <= 1e-12) return Math.hypot(px - ax, py - ay);
    var t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function _distPtPolyEdges(px, py, poly) {
    var best = Infinity;
    var n = poly.length;
    for (var i = 0; i < n; i++) {
      var p1 = poly[i], p2 = poly[(i + 1) % n];
      var d = _distPtSeg(px, py, Number(p1[0]), Number(p1[1]), Number(p2[0]), Number(p2[1]));
      if (d < best) best = d;
    }
    return best;
  }

  function _pointInPoly(px, py, poly, eps) {
    if (!Array.isArray(poly) || poly.length < 3) return false;
    if (_distPtPolyEdges(px, py, poly) <= (eps || 1e-6)) return true;
    var inside = false;
    var n = poly.length;
    for (var i = 0; i < n; i++) {
      var x1 = Number(poly[i][0]), y1 = Number(poly[i][1]);
      var x2 = Number(poly[(i + 1) % n][0]), y2 = Number(poly[(i + 1) % n][1]);
      if ((y1 > py) !== (y2 > py)) {
        var xInt = x1 + (py - y1) * (x2 - x1) / (y2 - y1);
        if (px < xInt) inside = !inside;
      }
    }
    return inside;
  }

  function _polyCentroid(poly, bbox) {
    var n = poly.length;
    if (n < 3) {
      var bb0 = bbox || _polyBbox(poly);
      return { x: bb0[0] + bb0[2] * 0.5, y: bb0[1] + bb0[3] * 0.5 };
    }
    var a2 = 0, cx = 0, cy = 0;
    for (var i = 0; i < n; i++) {
      var x1 = Number(poly[i][0]), y1 = Number(poly[i][1]);
      var x2 = Number(poly[(i + 1) % n][0]), y2 = Number(poly[(i + 1) % n][1]);
      var cr = x1 * y2 - x2 * y1;
      a2 += cr;
      cx += (x1 + x2) * cr;
      cy += (y1 + y2) * cr;
    }
    if (Math.abs(a2) > 1e-9) {
      cx /= 3 * a2;
      cy /= 3 * a2;
    } else {
      cx = poly.reduce(function (s, p) { return s + Number(p[0]); }, 0) / n;
      cy = poly.reduce(function (s, p) { return s + Number(p[1]); }, 0) / n;
    }
    if (_pointInPoly(cx, cy, poly)) return { x: cx, y: cy };
    var bb = bbox || _polyBbox(poly);
    var best = { x: bb[0] + bb[2] * 0.5, y: bb[1] + bb[3] * 0.5 };
    var bestD = -1;
    for (var ix = 1; ix <= 9; ix++) {
      for (var iy = 1; iy <= 9; iy++) {
        var sx = bb[0] + bb[2] * (ix / 10);
        var sy = bb[1] + bb[3] * (iy / 10);
        if (_pointInPoly(sx, sy, poly)) {
          var d = _distPtPolyEdges(sx, sy, poly);
          if (d > bestD) { bestD = d; best = { x: sx, y: sy }; }
        }
      }
    }
    return best;
  }

  function _polyToPoints(poly) {
    return poly.map(function (p) { return Number(p[0]).toFixed(3) + ',' + Number(p[1]).toFixed(3); }).join(' ');
  }

  function _polyToPathD(poly) {
    if (!poly || !poly.length) return '';
    return 'M ' + poly.map(function (p) { return Number(p[0]).toFixed(3) + ' ' + Number(p[1]).toFixed(3); }).join(' L ') + ' Z';
  }

  function _insetOutlinePath(outline, halfW) {
    if (!outline || outline.length < 3) return '';
    var bb = _polyBbox(outline);
    if (outline.length === 4) {
      var x0 = bb[0] + halfW, y0 = bb[1] + halfW;
      var x1 = bb[0] + bb[2] - halfW, y1 = bb[1] + bb[3] - halfW;
      if (x1 > x0 && y1 > y0) {
        return _polyToPathD([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
      }
    }
    return _polyToPathD(outline);
  }

  function _markerPillText(dev) {
    var ents = dev.entities || [];
    if (dev.kind === 'light') {
      var l = ents.find(function (e) { return e.domain === 'light'; });
      if (l && l.controls) {
        if (!l.controls.on) return '';
        return (l.controls.has_brightness && l.controls.brightness_pct !== null)
          ? (l.controls.brightness_pct + '%')
          : 'EIN';
      }
    }
    if (dev.kind === 'climate') {
      var c = ents.find(function (e) { return e.domain === 'climate'; });
      if (c && c.controls && c.controls.current_temperature !== null) {
        return _fmtNum(c.controls.current_temperature, 1) + '°';
      }
    }
    if (dev.kind === 'cover') {
      var cv = ents.find(function (e) { return e.domain === 'cover'; });
      if (cv && cv.controls) {
        if (cv.controls.current_position !== null && cv.controls.current_position !== undefined) {
          return cv.controls.current_position + '%';
        }
        return cv.controls.is_open ? 'OFFEN' : 'ZU';
      }
    }
    if (dev.kind === 'fan') {
      var f = ents.find(function (e) { return e.domain === 'fan'; });
      if (f && f.controls) {
        if (!f.controls.on) return '';
        return f.controls.has_percentage ? (f.controls.percentage + '%') : 'EIN';
      }
    }
    if (dev.kind === 'lock') {
      var lk = ents.find(function (e) { return e.domain === 'lock'; });
      if (lk && lk.controls) return lk.controls.locked ? 'ZU' : 'OFFEN';
    }
    if (dev.kind === 'switch') {
      var sw = ents.find(function (e) { return e.domain === 'switch'; });
      if (sw && sw.controls) return sw.controls.on ? 'EIN' : '';
    }
    if (dev.kind === 'binary_sensor') {
      var bs = ents.find(function (e) { return e.domain === 'binary_sensor'; });
      if (bs && bs.controls && bs.controls.state_label) return bs.controls.is_on ? bs.controls.state_label : '';
    }
    if (dev.kind === 'sensor') {
      var ts = ents.find(function (e) { return e.domain === 'sensor' && e.device_class === 'temperature' && e.available; });
      if (ts && ts.controls && ts.controls.numeric_value !== null) return _fmtNum(ts.controls.numeric_value, 1) + '°';
      var hs = ents.find(function (e) { return e.domain === 'sensor' && e.device_class === 'humidity' && e.available; });
      if (hs && hs.controls && hs.controls.numeric_value !== null) return Math.round(hs.controls.numeric_value) + '%';
    }
    if (dev.kind === 'solar') {
      var pv = ents.find(function (e) { return e.name === 'PV' && e.available; });
      if (pv) return _shortLabel(pv.state + pv.unit, 8);
    }
    if (dev.kind === 'media_player') {
      var mp = ents.find(function (e) { return e.domain === 'media_player'; });
      if (mp && mp.active) return 'PLAY';
    }
    if (dev.kind === 'vacuum') {
      var vc = ents.find(function (e) { return e.domain === 'vacuum'; });
      if (vc && vc.active) return 'AKTIV';
    }
    return '';
  }

  // ---- Architectural SVG Renderer ----
  function renderFloorplanSvg() {
    var svg = $('mFloorSvg');
    if (!svg || !state.data || !state.data.plan) return;
    var plan = state.data.plan;
    var lvl = _getLevelObj(state.activeFloor);
    if (!lvl) return;

    var fp = plan.footprint || { width: 4.67, depth: 11.06 };
    var wallsCfg = plan.walls || { outer: 0.22, inner: 0.10 };
    var wOuter = Number(wallsCfg.outer) || 0.22;
    var wInner = Number(wallsCfg.inner) || 0.10;

    var outline = (Array.isArray(lvl.outline) && lvl.outline.length >= 3)
      ? lvl.outline
      : [[0, 0], [Number(fp.width) || 4.67, 0], [Number(fp.width) || 4.67, Number(fp.depth) || 11.06], [0, Number(fp.depth) || 11.06]];
    var ob = _polyBbox(outline);
    var W = ob[2] || Number(fp.width) || 4.67;
    var D = ob[3] || Number(fp.depth) || 11.06;

    var doors = Array.isArray(lvl.doors) ? lvl.doors : [];
    var windows = Array.isArray(lvl.windows) ? lvl.windows : [];
    var stairs = Array.isArray(lvl.stairs) ? lvl.stairs : [];
    var rooms = Array.isArray(lvl.rooms) ? lvl.rooms : [];

    var entranceDoor = doors.find(function (d) { return d.kind === 'entrance'; });
    var bottomExtra = entranceDoor ? 0.56 : 0.20;
    var vbMinX = ob[0] - 0.18;
    var vbMinY = ob[1] - 0.78;
    var vbW = W + 0.36;
    var vbH = D + 0.78 + bottomExtra;

    svg.setAttribute('viewBox', vbMinX.toFixed(2) + ' ' + vbMinY.toFixed(2) + ' ' + vbW.toFixed(2) + ' ' + vbH.toFixed(2));
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

    var roomsById = {};
    rooms.forEach(function (r) { roomsById[r.id] = r; });

    var parts = [];

    // 0. Compass
    var orient = plan.orientation || {};
    var arrowDir = orient.arrow_at_top || 'SSW';
    var bearingVal = orient.bearing_deg !== undefined ? Number(orient.bearing_deg).toFixed(1).replace('.', ',') + '°' : '202,5°';
    var compX = ob[0] + W - 0.22;
    var compY = ob[1] - 0.15;
    parts.push(
      '<g transform="translate(' + compX.toFixed(2) + ',' + compY.toFixed(2) + ')" pointer-events="none">' +
        '<line class="m-compass-arrow" x1="0" y1="0.02" x2="0" y2="-0.46" stroke-width="0.045" />' +
        '<polygon class="m-compass-arrow" stroke="none" points="0,-0.55 -0.09,-0.38 0.09,-0.38" />' +
        '<text class="m-compass-text" x="-0.16" y="-0.32" font-size="0.20" text-anchor="end">' + _esc(arrowDir) + '</text>' +
        '<text class="m-compass-text" x="-0.16" y="-0.10" font-size="0.15" text-anchor="end" opacity="0.82">' + _esc(bearingVal) + '</text>' +
      '</g>'
    );

    // 1. Walls & room underlay
    var wallParts = ['<g pointer-events="none">'];
    var wallFillD = _polyToPathD(outline);
    rooms.forEach(function (r) { wallFillD += ' ' + _polyToPathD(_roomPolygon(r)); });
    wallParts.push('<path class="m-wall-fill" d="' + wallFillD + '" fill-rule="evenodd" />');
    wallParts.push(
      '<path class="m-wall-outline" d="' + _insetOutlinePath(outline, wOuter * 0.5) +
      '" stroke-width="' + wOuter.toFixed(3) + '" />'
    );
    rooms.forEach(function (r) {
      wallParts.push('<polygon class="m-wall-inner" points="' + _polyToPoints(_roomPolygon(r)) + '" stroke-width="' + wInner.toFixed(3) + '" />');
    });
    rooms.forEach(function (r) {
      wallParts.push('<polygon class="m-room-underlay" points="' + _polyToPoints(_roomPolygon(r)) + '" />');
    });
    wallParts.push('</g>');
    parts.push(wallParts.join(''));

    // 2. Room polygons (interactive!)
    rooms.forEach(function (r) {
      var poly = _roomPolygon(r);
      var meta = _getRoomMeta(r.id) || {};
      var color = r.color || '#6B7A90';
      var rkind = r.kind || 'room';
      var isSel = state.selectedType === 'room' && state.selectedId === r.id;
      var hasLight = Boolean(meta.lights_on && meta.lights_on > 0);
      var isUrgent = Boolean(meta.ventilation && meta.ventilation.status === 'urgent');

      var fillOp = rkind === 'outdoor' ? '0.11' : (rkind === 'tech' ? '0.07' : '0.16');
      var dashAttr = rkind === 'outdoor' ? ' stroke-dasharray="0.14 0.08"' : '';
      var cls = 'm-room' + (isSel ? ' is-selected' : '') + (hasLight ? ' has-light' : '') + (isUrgent ? ' is-vent-urgent' : '');

      var glowLayer = hasLight
        ? '<polygon points="' + _polyToPoints(poly) + '" fill="#fbbf24" fill-opacity="0.13" pointer-events="none" />'
        : '';

      parts.push(
        '<g class="' + cls + '" data-room="' + _esc(r.id) + '">' +
          '<polygon class="m-room-poly" points="' + _polyToPoints(poly) + '" fill="' + _esc(color) +
            '" fill-opacity="' + fillOp + '" stroke="' + _esc(color) + '" stroke-width="0.032"' + dashAttr + ' />' +
          glowLayer +
        '</g>'
      );
    });

    // 3. Stairs
    if (stairs.length) {
      var stParts = ['<g pointer-events="none">'];
      stairs.forEach(function (st) {
        var spoly = Array.isArray(st.polygon) ? st.polygon : [];
        if (spoly.length < 3) return;
        stParts.push('<polygon points="' + _polyToPoints(spoly) + '" fill="#9fb3cc" fill-opacity="0.07" stroke="#9fb3cc" stroke-width="0.025" />');
        var treads = Array.isArray(st.treads) ? st.treads : [];
        treads.forEach(function (seg) {
          if (!Array.isArray(seg) || seg.length !== 2) return;
          stParts.push(
            '<line class="m-stair-tread" x1="' + Number(seg[0][0]).toFixed(3) + '" y1="' + Number(seg[0][1]).toFixed(3) +
            '" x2="' + Number(seg[1][0]).toFixed(3) + '" y2="' + Number(seg[1][1]).toFixed(3) + '" stroke-width="0.024" />'
          );
        });
        if (treads.length >= 2) {
          var first = treads[0], last = treads[treads.length - 1];
          var sx1 = (Number(first[0][0]) + Number(first[1][0])) * 0.5;
          var sy1 = (Number(first[0][1]) + Number(first[1][1])) * 0.5;
          var sx2 = (Number(last[0][0]) + Number(last[1][0])) * 0.5;
          var sy2 = (Number(last[0][1]) + Number(last[1][1])) * 0.5;
          var dx = sx2 - sx1, dy = sy2 - sy1;
          var len = Math.hypot(dx, dy);
          if (len > 0.05) {
            var ux = dx / len, uy = dy / len;
            var nx = -uy, ny = ux;
            var baseX = sx2 - ux * 0.14, baseY = sy2 - uy * 0.14;
            stParts.push(
              '<line class="m-stair-arrow" x1="' + sx1.toFixed(3) + '" y1="' + sy1.toFixed(3) +
              '" x2="' + baseX.toFixed(3) + '" y2="' + baseY.toFixed(3) + '" stroke-width="0.03" />' +
              '<polygon class="m-stair-arrow" stroke="none" points="' +
                sx2.toFixed(3) + ',' + sy2.toFixed(3) + ' ' +
                (baseX + nx * 0.075).toFixed(3) + ',' + (baseY + ny * 0.075).toFixed(3) + ' ' +
                (baseX - nx * 0.075).toFixed(3) + ',' + (baseY - ny * 0.075).toFixed(3) + '" />'
            );
            var dirLbl = st.direction === 'up' ? 'AUF' : (st.direction === 'down' ? 'AB' : '');
            if (dirLbl) {
              stParts.push(
                '<text class="m-stair-label" x="' + ((sx1 + sx2) * 0.5).toFixed(3) + '" y="' + (((sy1 + sy2) * 0.5) + 0.04).toFixed(3) +
                '" font-size="0.12" text-anchor="middle">' + dirLbl + '</text>'
              );
            }
          }
        }
      });
      stParts.push('</g>');
      parts.push(stParts.join(''));
    }

    // Gather floor devices once so labels can gently avoid marker collisions
    var levelDevs = _getFloorDevices(lvl.id).filter(function (d) {
      return d.x !== null && d.x !== undefined && d.y !== null && d.y !== undefined;
    });

    // 4. Room labels + live climate telemetry + vent badge
    var lblParts = ['<g pointer-events="none">'];
    rooms.forEach(function (r) {
      var poly = _roomPolygon(r);
      var bb = Array.isArray(r.bbox) && r.bbox.length === 4 ? r.bbox.map(Number) : _polyBbox(poly);
      var c = _polyCentroid(poly, bb);
      for (var s = 0; s < stairs.length; s++) {
        var st = stairs[s];
        if (st.room === r.id && Array.isArray(st.polygon) && _pointInPoly(c.x, c.y, st.polygon)) {
          var sbb = _polyBbox(st.polygon);
          var cand = { x: (sbb[0] + sbb[2] + bb[0] + bb[2]) * 0.5, y: c.y };
          if (_pointInPoly(cand.x, cand.y, poly) && !_pointInPoly(cand.x, cand.y, st.polygon)) c = cand;
        }
      }

      var meta = _getRoomMeta(r.id) || {};
      var planLabel = r.plan_label || r.name || r.id;
      var isNarrowVertical = bb[2] < 0.65 && bb[3] > 1.0 && planLabel.length > 6;

      if (isNarrowVertical) {
        var fsN = Math.min(0.15, Math.max(0.10, (bb[3] * 0.72) / Math.max(4, planLabel.length * 0.62)));
        lblParts.push(
          '<text class="m-room-label" x="' + c.x.toFixed(3) + '" y="' + c.y.toFixed(3) +
          '" font-size="' + fsN.toFixed(3) + '" text-anchor="middle" dominant-baseline="central" ' +
          'transform="rotate(-90 ' + c.x.toFixed(3) + ' ' + c.y.toFixed(3) + ')">' + _esc(planLabel) + '</text>'
        );
        return;
      }

      // Gently nudge label vertically away if a device marker sits directly on the centroid
      var roomMarkers = levelDevs.filter(function (d) { return d.room === r.id; });
      var collides = roomMarkers.some(function (d) {
        return Math.abs(Number(d.x) - c.x) < 0.9 && Math.abs(Number(d.y) - c.y) < 0.48;
      });
      if (collides && bb[3] >= 1.15) {
        var candDown = c.y + 0.58;
        var candUp = c.y - 0.55;
        var downFree = candDown < (bb[1] + bb[3] - 0.30) && !roomMarkers.some(function (d) {
          return Math.abs(Number(d.x) - c.x) < 0.9 && Math.abs(Number(d.y) - candDown) < 0.38;
        });
        var upFree = candUp > (bb[1] + 0.30) && !roomMarkers.some(function (d) {
          return Math.abs(Number(d.x) - c.x) < 0.9 && Math.abs(Number(d.y) - candUp) < 0.38;
        });
        if (downFree) c = { x: c.x, y: candDown };
        else if (upFree) c = { x: c.x, y: candUp };
      }

      var maxW = Math.max(0.48, bb[2] - 0.14);
      var baseFs = 0.22;
      var estW = planLabel.length * baseFs * 0.62;
      var lblFs = estW > maxW ? Math.max(0.105, baseFs * (maxW / estW)) : baseFs;

      var climParts = [];
      if (meta.current_temperature !== null && meta.current_temperature !== undefined) {
        climParts.push(_fmtNum(meta.current_temperature, 1) + '°');
      }
      if (meta.humidity !== null && meta.humidity !== undefined) {
        climParts.push(Math.round(meta.humidity) + '%');
      }
      var climTxt = climParts.join(' · ');
      var showVent = Boolean(meta.ventilation && meta.ventilation.should_ventilate && bb[2] >= 0.9);
      var lblY = (climTxt ? c.y - 0.08 : c.y + lblFs * 0.32) - (showVent ? 0.05 : 0);

      lblParts.push(
        '<text class="m-room-label" x="' + c.x.toFixed(3) + '" y="' + lblY.toFixed(3) +
        '" font-size="' + lblFs.toFixed(3) + '" text-anchor="middle">' + _esc(planLabel) + '</text>'
      );
      if (climTxt) {
        var climFs = Math.min(0.145, lblFs * 0.72);
        var estCW = climTxt.length * climFs * 0.58;
        var fitCFs = estCW > maxW ? Math.max(0.09, climFs * (maxW / estCW)) : climFs;
        lblParts.push(
          '<text class="m-room-climate" x="' + c.x.toFixed(3) + '" y="' + (lblY + Math.max(0.17, lblFs * 0.85)).toFixed(3) +
          '" font-size="' + fitCFs.toFixed(3) + '" text-anchor="middle">' + _esc(climTxt) + '</text>'
        );
      }
      if (showVent) {
        var v = meta.ventilation;
        var vColor = v.status === 'urgent' ? '#f87171' : (v.status === 'airing' ? '#2dd4bf' : '#fbbf24');
        var vTxt = v.status === 'airing' ? 'OFFEN' : ('LÜFT ' + v.duration_min + 'm');
        var pillW = Math.max(0.66, vTxt.length * 0.082 + 0.16);
        var pillY = lblY + (climTxt ? 0.25 : 0.11);
        lblParts.push(
          '<rect x="' + (c.x - pillW / 2).toFixed(3) + '" y="' + pillY.toFixed(3) +
            '" width="' + pillW.toFixed(3) + '" height="0.18" rx="0.09" fill="' + vColor + '" fill-opacity="0.24" stroke="' + vColor + '" stroke-width="0.018" />' +
          '<text class="m-room-vent-pill" x="' + c.x.toFixed(3) + '" y="' + (pillY + 0.125).toFixed(3) +
            '" font-size="0.098" fill="' + vColor + '" text-anchor="middle">' + _esc(vTxt) + '</text>'
        );
      }
    });
    lblParts.push('</g>');
    parts.push(lblParts.join(''));

    // 5. Doors
    if (doors.length) {
      var doorParts = ['<g pointer-events="none">'];
      doors.forEach(function (d) {
        if (!Array.isArray(d.a) || !Array.isArray(d.b)) return;
        var ax = Number(d.a[0]), ay = Number(d.a[1]);
        var bx = Number(d.b[0]), by = Number(d.b[1]);
        var dx = bx - ax, dy = by - ay;
        var segLen = Math.hypot(dx, dy);
        if (segLen < 0.05) return;
        var width = Number(d.width) || segLen;
        var mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;
        var isHeavy = d.kind === 'entrance' || d.kind === 'terrace';
        var dRooms = Array.isArray(d.rooms) ? d.rooms : [];
        var gapWidth = (isHeavy || dRooms.indexOf('outside') !== -1) ? (wOuter + 0.08) : (Math.max(wInner, 0.24) + 0.04);

        var n1x = -dy / segLen, n1y = dx / segLen;
        var n2x = dy / segLen, n2y = -dx / segLen;
        var targetRoomId = d.swing === 'out' ? dRooms[1] : dRooms[0];
        var nx = n1x, ny = n1y;
        var probe = 0.30;

        if (targetRoomId === 'outside') {
          if (_pointInPoly(mx + n1x * probe, my + n1y * probe, outline) && !_pointInPoly(mx + n2x * probe, my + n2y * probe, outline)) {
            nx = n2x; ny = n2y;
          }
        } else if (targetRoomId && roomsById[targetRoomId]) {
          var tPoly = _roomPolygon(roomsById[targetRoomId]);
          var in1 = _pointInPoly(mx + n1x * probe, my + n1y * probe, tPoly);
          var in2 = _pointInPoly(mx + n2x * probe, my + n2y * probe, tPoly);
          if (!in1 && in2) { nx = n2x; ny = n2y; }
          else if (!in1 && !in2) {
            var tc = _polyCentroid(tPoly, roomsById[targetRoomId].bbox);
            if ((tc.x - mx) * n1x + (tc.y - my) * n1y < 0) { nx = n2x; ny = n2y; }
          }
        }

        var isHingeB = d.hinge === 'b';
        var hx = isHingeB ? bx : ax, hy = isHingeB ? by : ay;
        var px = isHingeB ? ax : bx, py = isHingeB ? ay : by;
        var tx = hx + nx * width, ty = hy + ny * width;
        var sweepFlag = ((tx - hx) * (py - hy) - (ty - hy) * (px - hx)) > 0 ? 1 : 0;

        doorParts.push(
          '<line class="m-door-gap" x1="' + ax.toFixed(3) + '" y1="' + ay.toFixed(3) + '" x2="' + bx.toFixed(3) + '" y2="' + by.toFixed(3) + '" stroke-width="' + gapWidth.toFixed(3) + '" stroke-linecap="butt" />' +
          '<line class="m-door-leaf" x1="' + hx.toFixed(3) + '" y1="' + hy.toFixed(3) + '" x2="' + tx.toFixed(3) + '" y2="' + ty.toFixed(3) + '" stroke-width="' + (isHeavy ? '0.04' : '0.03') + '" stroke-linecap="round" />' +
          '<path class="m-door-arc" d="M ' + tx.toFixed(3) + ' ' + ty.toFixed(3) + ' A ' + width.toFixed(3) + ' ' + width.toFixed(3) + ' 0 0 ' + sweepFlag + ' ' + px.toFixed(3) + ' ' + py.toFixed(3) + '" stroke-width="' + (isHeavy ? '0.038' : '0.024') + '" stroke-dasharray="0.06 0.04" />'
        );

        if (d.kind === 'entrance') {
          var ey = ob[1] + D;
          doorParts.push(
            '<polygon stroke="none" points="' + mx.toFixed(3) + ',' + (ey + 0.05).toFixed(3) + ' ' + (mx - 0.10).toFixed(3) + ',' + (ey + 0.19).toFixed(3) + ' ' + (mx + 0.10).toFixed(3) + ',' + (ey + 0.19).toFixed(3) + '" fill="var(--m-accent, #f59e0b)" />' +
            '<text class="m-entrance-label" x="' + mx.toFixed(3) + '" y="' + (ey + 0.40).toFixed(3) + '" font-size="0.16" text-anchor="middle">EINGANG</text>'
          );
        }
      });
      doorParts.push('</g>');
      parts.push(doorParts.join(''));
    }

    // 6. Windows
    if (windows.length) {
      var winParts = ['<g pointer-events="none">'];
      var halfSep = 0.025;
      var gapSW = (wOuter + 0.08).toFixed(3);
      windows.forEach(function (w) {
        if (!Array.isArray(w.a) || !Array.isArray(w.b)) return;
        var ax = Number(w.a[0]), ay = Number(w.a[1]);
        var bx = Number(w.b[0]), by = Number(w.b[1]);
        var dx = bx - ax, dy = by - ay;
        var len = Math.hypot(dx, dy);
        if (len < 0.05) return;
        var nx = (-dy / len) * halfSep, ny = (dx / len) * halfSep;
        winParts.push(
          '<line class="m-window-gap" x1="' + ax.toFixed(3) + '" y1="' + ay.toFixed(3) + '" x2="' + bx.toFixed(3) + '" y2="' + by.toFixed(3) + '" stroke-width="' + gapSW + '" />' +
          '<line class="m-window-glass" x1="' + (ax + nx).toFixed(3) + '" y1="' + (ay + ny).toFixed(3) + '" x2="' + (bx + nx).toFixed(3) + '" y2="' + (by + ny).toFixed(3) + '" stroke-width="0.022" />' +
          '<line class="m-window-glass" x1="' + (ax - nx).toFixed(3) + '" y1="' + (ay - ny).toFixed(3) + '" x2="' + (bx - nx).toFixed(3) + '" y2="' + (by - ny).toFixed(3) + '" stroke-width="0.022" />' +
          '<line class="m-window-glass" x1="' + (ax - nx).toFixed(3) + '" y1="' + (ay - ny).toFixed(3) + '" x2="' + (ax + nx).toFixed(3) + '" y2="' + (ay + ny).toFixed(3) + '" stroke-width="0.022" />' +
          '<line class="m-window-glass" x1="' + (bx - nx).toFixed(3) + '" y1="' + (by - ny).toFixed(3) + '" x2="' + (bx + nx).toFixed(3) + '" y2="' + (by + ny).toFixed(3) + '" stroke-width="0.022" />'
        );
      });
      winParts.push('</g>');
      parts.push(winParts.join(''));
    }

    // 7. Assigned device markers (uses levelDevs gathered above)
    levelDevs.forEach(function (d) {
      var isSel = state.selectedType === 'device' && state.selectedId === d.id;
      var cls = 'm-marker' + (d.active ? ' is-active' : '') + (isSel ? ' is-selected' : '') + (!d.available ? ' is-unavail' : '');
      var pill = _markerPillText(d);
      var pillSvg = '';
      if (pill) {
        var pw = Math.max(0.36, pill.length * 0.072 + 0.12);
        pillSvg =
          '<rect class="m-marker-pill-bg" x="' + (-pw / 2).toFixed(3) + '" y="0.18" width="' + pw.toFixed(3) + '" height="0.155" rx="0.077" />' +
          '<text class="m-marker-pill-txt" x="0" y="0.292" font-size="0.105" text-anchor="middle">' + _esc(pill) + '</text>';
      }
      parts.push(
        '<g class="' + cls + '" data-device="' + _esc(d.id) + '" data-kind="' + _esc(d.kind || 'default') +
          '" transform="translate(' + Number(d.x).toFixed(2) + ',' + Number(d.y).toFixed(2) + ')">' +
          '<circle class="m-marker-hit" cx="0" cy="0" r="0.30" />' +
          '<circle class="m-marker-halo" cx="0" cy="0" r="0.285" />' +
          '<circle class="m-marker-ring" cx="0" cy="0" r="0.245" />' +
          '<circle class="m-marker-circle" cx="0" cy="0" r="0.19" />' +
          '<text class="m-marker-icon" x="0" y="0" font-size="0.20" text-anchor="middle" dominant-baseline="central">' +
            _esc(d.icon || KIND_FALLBACK_ICON[d.kind] || '⚙️') + '</text>' +
          pillSvg +
        '</g>'
      );
    });

    svg.innerHTML = parts.join('');
    _applyZoomTransform();
  }

  // ---- Zoom & Touch Gestures ----
  function _applyZoomTransform() {
    var svg = $('mFloorSvg');
    if (!svg) return;
    var z = state.zoom;
    z.scale = Math.max(1, Math.min(3.5, z.scale));
    if (z.scale <= 1.01) {
      z.scale = 1;
      z.tx = 0;
      z.ty = 0;
    } else {
      var vp = $('mMapViewport');
      var maxX = vp ? vp.clientWidth * 0.45 * (z.scale - 1) : 260;
      var maxY = vp ? vp.clientHeight * 0.45 * (z.scale - 1) : 340;
      z.tx = Math.max(-maxX, Math.min(maxX, z.tx));
      z.ty = Math.max(-maxY, Math.min(maxY, z.ty));
    }
    svg.style.transform = 'translate3d(' + z.tx.toFixed(1) + 'px,' + z.ty.toFixed(1) + 'px,0) scale(' + z.scale.toFixed(3) + ')';
  }

  function _setZoom(nextScale) {
    state.zoom.scale = Math.max(1, Math.min(3.5, nextScale));
    if (state.zoom.scale <= 1.01) {
      state.zoom.tx = 0;
      state.zoom.ty = 0;
    }
    _applyZoomTransform();
  }

  function _switchFloor(levelId, resetZoom) {
    if (!levelId || levelId === state.activeFloor) return;
    state.activeFloor = levelId;
    try { localStorage.setItem('m_active_floor', levelId); } catch (_) {}
    if (resetZoom !== false) _setZoom(1);
    _vibrate(8);
    _renderAll();
  }

  function _stepFloor(delta) {
    var lvls = _getLevels();
    if (lvls.length < 2) return;
    var idx = lvls.findIndex(function (l) { return l.id === state.activeFloor; });
    if (idx === -1) idx = 0;
    var nextIdx = idx + delta;
    if (nextIdx >= 0 && nextIdx < lvls.length) {
      _switchFloor(lvls[nextIdx].id, true);
    }
  }

  function _bindMapGestures() {
    var vp = $('mMapViewport');
    if (!vp) return;
    var pointers = new Map();
    var startInfo = null;
    var pinchStart = null;
    var moved = false;

    function _dist(a, b) {
      return Math.hypot(b.x - a.x, b.y - a.y);
    }

    vp.addEventListener('pointerdown', function (e) {
      if (e.target && e.target.closest('button, .m-zoom-controls, .m-hud-btn')) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { vp.setPointerCapture(e.pointerId); } catch (_) {}
      if (pointers.size === 1) {
        moved = false;
        startInfo = {
          x: e.clientX,
          y: e.clientY,
          tx: state.zoom.tx,
          ty: state.zoom.ty,
          ts: Date.now(),
          target: e.target
        };
        pinchStart = null;
      } else if (pointers.size === 2) {
        var pts = Array.from(pointers.values());
        pinchStart = {
          dist: Math.max(10, _dist(pts[0], pts[1])),
          scale: state.zoom.scale,
          midX: (pts[0].x + pts[1].x) * 0.5,
          midY: (pts[0].y + pts[1].y) * 0.5,
          tx: state.zoom.tx,
          ty: state.zoom.ty
        };
        moved = true;
      }
    });

    vp.addEventListener('pointermove', function (e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2 && pinchStart) {
        var pts = Array.from(pointers.values());
        var curDist = Math.max(10, _dist(pts[0], pts[1]));
        var curMidX = (pts[0].x + pts[1].x) * 0.5;
        var curMidY = (pts[0].y + pts[1].y) * 0.5;
        state.zoom.scale = pinchStart.scale * (curDist / pinchStart.dist);
        state.zoom.tx = pinchStart.tx + (curMidX - pinchStart.midX);
        state.zoom.ty = pinchStart.ty + (curMidY - pinchStart.midY);
        _applyZoomTransform();
        return;
      }
      if (pointers.size === 1 && startInfo) {
        var dx = e.clientX - startInfo.x;
        var dy = e.clientY - startInfo.y;
        if (Math.hypot(dx, dy) > 8) moved = true;
        if (state.zoom.scale > 1.04) {
          state.zoom.tx = startInfo.tx + dx;
          state.zoom.ty = startInfo.ty + dy;
          _applyZoomTransform();
        }
      }
    });

    function _endPointer(e) {
      if (!pointers.has(e.pointerId)) return;
      var wasSingle = pointers.size === 1;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchStart = null;

      if (wasSingle && startInfo) {
        var dx = e.clientX - startInfo.x;
        var dy = e.clientY - startInfo.y;
        var dt = Date.now() - startInfo.ts;
        var target = startInfo.target;
        startInfo = null;

        if (!moved) {
          var markerEl = target && target.closest ? target.closest('[data-device]') : null;
          if (markerEl) {
            _openDevice(markerEl.getAttribute('data-device'));
            return;
          }
          var roomEl = target && target.closest ? target.closest('[data-room]') : null;
          if (roomEl) {
            _openRoom(roomEl.getAttribute('data-room'));
            return;
          }
          // Double-tap zoom toggle on empty map area
          var now = Date.now();
          if (now - state.lastTap.ts < 290 && Math.hypot(e.clientX - state.lastTap.x, e.clientY - state.lastTap.y) < 26) {
            _setZoom(state.zoom.scale > 1.2 ? 1 : 1.85);
            state.lastTap.ts = 0;
          } else {
            state.lastTap = { ts: now, x: e.clientX, y: e.clientY };
          }
          return;
        }

        // Horizontal floor swipe when not zoomed in
        if (state.zoom.scale <= 1.04 && dt < 700 && Math.abs(dx) > 58 && Math.abs(dx) > 1.7 * Math.abs(dy)) {
          _stepFloor(dx < 0 ? 1 : -1);
        }
      }
    }

    vp.addEventListener('pointerup', _endPointer);
    vp.addEventListener('pointercancel', _endPointer);

    vp.addEventListener('wheel', function (e) {
      e.preventDefault();
      var factor = e.deltaY < 0 ? 1.14 : 0.88;
      _setZoom(state.zoom.scale * factor);
    }, { passive: false });
  }

  // ---- Selection & Sheet Open/Close ----
  function _openDevice(deviceId) {
    var dev = _getDeviceById(deviceId);
    if (!dev) return;
    if (dev.level && dev.level !== state.activeFloor) {
      state.activeFloor = dev.level;
      try { localStorage.setItem('m_active_floor', dev.level); } catch (_) {}
    }
    state.selectedType = 'device';
    state.selectedId = deviceId;
    _vibrate(8);
    _renderAll();
    if (!_isSplitMode()) _setSheetOpen(true);
  }

  function _openRoom(roomId) {
    var rm = _getRoomMeta(roomId);
    if (!rm) return;
    if (rm.level && rm.level !== state.activeFloor) {
      state.activeFloor = rm.level;
      try { localStorage.setItem('m_active_floor', rm.level); } catch (_) {}
    }
    state.selectedType = 'room';
    state.selectedId = roomId;
    _vibrate(8);
    _renderAll();
    if (!_isSplitMode()) _setSheetOpen(true);
    fetchHistory(state.historyHours, false);
  }

  function _clearSelection() {
    state.selectedType = null;
    state.selectedId = null;
    _destroyRoomChart();
    _setSheetOpen(false);
    _renderAll();
  }

  function _setSheetOpen(open) {
    var insp = $('mInspector');
    var scrim = $('mSheetScrim');
    if (insp) insp.classList.toggle('is-open', Boolean(open));
    if (scrim) scrim.classList.toggle('is-open', Boolean(open) && !_isSplitMode());
  }

  // ---- Header, Floor Strip & Mobile Tab Bar ----
  function _renderChrome() {
    if (!state.data) return;
    var sum = state.data.summary || {};
    var out = state.data.outdoor || {};
    var fm = _getFloorMeta(state.activeFloor);

    // Topbar status
    var topStatus = $('mTopStatus');
    if (topStatus) {
      var stParts = [];
      if (sum.avg_temp !== null && sum.avg_temp !== undefined) stParts.push(_fmtNum(sum.avg_temp, 1) + '°');
      if (sum.avg_humidity !== null && sum.avg_humidity !== undefined) stParts.push(Math.round(sum.avg_humidity) + '%');
      stParts.push((sum.assigned_total || 0) + ' Geräte');
      if (state.data.demo_mode) stParts.push('DEMO');
      topStatus.textContent = stParts.join(' · ');
    }

    // Vent pill
    var ventBtn = $('mTopVentBtn');
    var ventCnt = $('mTopVentCount');
    var vNeed = Number(sum.ventilation_needed) || 0;
    if (ventBtn && ventCnt) {
      ventCnt.textContent = String(vNeed);
      ventBtn.style.display = vNeed > 0 ? 'inline-flex' : 'none';
    }
    var tabBadge = $('mTabClimateBadge');
    if (tabBadge) {
      tabBadge.textContent = String(vNeed);
      tabBadge.style.display = vNeed > 0 ? 'inline-flex' : 'none';
    }

    // Lights pill
    var lightsBtn = $('mTopLightsBtn');
    var lightsCnt = $('mTopLightsCount');
    var lOn = Number(sum.lights_on) || 0;
    if (lightsBtn && lightsCnt) {
      lightsCnt.textContent = String(lOn);
      lightsBtn.classList.toggle('has-on', lOn > 0);
    }

    // Outdoor chip
    var outVal = $('mOutdoorVal');
    if (outVal) {
      var op = [];
      if (out.temperature !== null && out.temperature !== undefined) op.push(_fmtNum(out.temperature, 1) + '°');
      if (out.humidity !== null && out.humidity !== undefined) op.push(Math.round(out.humidity) + '%');
      outVal.textContent = op.length ? op.join(' · ') : '--°';
    }

    // Demo badge
    var demoBadge = $('mDemoBadge');
    if (demoBadge) demoBadge.style.display = state.data.demo_mode ? 'inline-flex' : 'none';

    // Map HUD floor stats
    if (fm) {
      var hudLbl = $('mHudFloorLabel');
      var hudMeta = $('mHudFloorMeta');
      if (hudLbl) hudLbl.textContent = fm.short;
      if (hudMeta) {
        var mp = [];
        if (fm.avg_temp !== null && fm.avg_temp !== undefined) mp.push(_fmtNum(fm.avg_temp, 1) + '°');
        if (fm.avg_humidity !== null && fm.avg_humidity !== undefined) mp.push(Math.round(fm.avg_humidity) + '%');
        if (fm.lights_on > 0) mp.push('💡' + fm.lights_on);
        hudMeta.textContent = mp.length ? mp.join(' · ') : (fm.device_count + ' Geräte');
      }
      var flOffBtn = $('mFloorLightsOffBtn');
      var flOffLbl = $('mFloorLightsOffLabel');
      if (flOffBtn && flOffLbl) {
        flOffBtn.style.display = fm.lights_on > 0 ? 'inline-flex' : 'none';
        flOffLbl.textContent = fm.short + ' Aus (' + fm.lights_on + ')';
      }
    }

    // Floor tabs
    var tabsEl = $('mFloorTabs');
    if (tabsEl) {
      tabsEl.innerHTML = (state.data.floors_meta || []).map(function (f) {
        var active = f.id === state.activeFloor;
        var mTxt = f.avg_temp !== null ? (_fmtNum(f.avg_temp, 1) + '°') : (f.device_count + 'G');
        var badge = f.ventilation_needed > 0
          ? '<span class="m-ft-badge">💨' + f.ventilation_needed + '</span>'
          : (f.lights_on > 0 ? '<span class="m-ft-meta">💡' + f.lights_on + '</span>' : '');
        return (
          '<button type="button" class="m-floor-tab' + (active ? ' is-active' : '') +
            '" role="tab" aria-selected="' + (active ? 'true' : 'false') + '" data-floor="' + _esc(f.id) + '">' +
            '<span class="m-ft-short">' + _esc(f.short) + '</span>' +
            '<span class="m-ft-meta">' + _esc(mTxt) + '</span>' +
            badge +
          '</button>'
        );
      }).join('');
    }
  }

  // ---- Shared List Builders (Rooms/Devices & Climate/Ventilation) ----
  function _buildEntityQuickRow(dev) {
    var qa = dev.quick_action;
    var hasToggle = qa && (qa.domain === 'light' || qa.domain === 'switch' || qa.domain === 'fan');
    var toggleHtml = hasToggle
      ? '<button type="button" class="m-toggle' + (dev.active ? ' is-on' : '') +
          '" data-quick-device="' + _esc(dev.id) + '" aria-label="' + _esc(dev.name) + ' umschalten"></button>'
      : '<span class="m-badge' + (dev.active ? ' is-warn' : '') + '">' + _esc(_shortLabel(dev.state_text || '—', 12)) + '</span>';

    return (
      '<div class="m-entity-row' + (dev.active ? ' is-on' : '') + '" data-open-device="' + _esc(dev.id) + '">' +
        '<div class="m-entity-row-left">' +
          '<span class="m-entity-row-icon">' + _esc(dev.icon || KIND_FALLBACK_ICON[dev.kind] || '⚙️') + '</span>' +
          '<div class="m-entity-row-text">' +
            '<div class="m-entity-row-name">' + _esc(dev.name) + '</div>' +
            '<div class="m-entity-row-sub">' + _esc(dev.state_text || '—') + (dev.battery !== null && dev.battery !== undefined ? ' · 🔋' + dev.battery + '%' : '') + '</div>' +
          '</div>' +
        '</div>' +
        toggleHtml +
      '</div>'
    );
  }

  function _buildRoomsListHtml(includeFilterRow) {
    if (!state.data) return '<div class="m-insp-loading">Lade zugeordnete Geräte…</div>';
    var lvl = _getLevelObj(state.activeFloor);
    if (!lvl) return '<div class="m-empty">Keine Etage gefunden.</div>';

    var filterHtml = '';
    if (includeFilterRow) {
      var opts = [
        ['all', 'Alle'],
        ['light', '💡 Licht'],
        ['climate', '🌡️ Klima'],
        ['sensor', '👁️ Sensoren'],
        ['other', '🔌 Geräte']
      ];
      filterHtml = '<div class="m-filter-row" role="tablist">' + opts.map(function (o) {
        return '<button type="button" class="m-filter-pill' + (state.deviceFilter === o[0] ? ' is-active' : '') +
          '" data-filter="' + o[0] + '">' + o[1] + '</button>';
      }).join('') + '</div>';
    }

    var groups = [];
    (lvl.rooms || []).forEach(function (r) {
      var meta = _getRoomMeta(r.id);
      if (!meta) return;
      var devs = _getRoomDevices(r.id).filter(function (d) { return _matchesFilter(d, state.deviceFilter); });
      if (!devs.length) return;
      var mParts = [];
      if (meta.current_temperature !== null) mParts.push(_fmtNum(meta.current_temperature, 1) + '°');
      if (meta.humidity !== null) mParts.push(Math.round(meta.humidity) + '%');
      var ventBadge = (meta.ventilation && meta.ventilation.should_ventilate)
        ? ' <span class="m-badge ' + (meta.ventilation.status === 'urgent' ? 'is-danger' : 'is-warn') + '">💨 ' + meta.ventilation.duration_min + 'm</span>'
        : '';
      groups.push(
        '<div class="m-room-group">' +
          '<div class="m-room-group-head" data-open-room="' + _esc(r.id) + '">' +
            '<div><div class="m-room-group-title">' + _esc(meta.name) + ventBadge + '</div>' +
            '<div class="m-room-group-meta">' + _esc(mParts.join(' · ') || (devs.length + ' Geräte')) + '</div></div>' +
            '<span class="m-badge">Öffnen ›</span>' +
          '</div>' +
          devs.map(_buildEntityQuickRow).join('') +
        '</div>'
      );
    });

    if (!groups.length) {
      return filterHtml + '<div class="m-empty">Keine zugeordneten Geräte auf ' + _esc(lvl.short || lvl.id.toUpperCase()) + ' für diesen Filter.</div>';
    }
    return filterHtml + '<div class="m-rooms-list">' + groups.join('') + '</div>';
  }

  function _buildVentCardHtml(rm) {
    var v = rm.ventilation || {};
    var status = v.status || 'ok';
    var cls = 'm-vent-card' +
      (status === 'urgent' ? ' is-urgent' : (status === 'recommended' ? ' is-recommended' : (status === 'airing' ? ' is-airing' : '')));
    var timer = _getActiveTimer(rm.id);
    var timerHtml = '';
    if (timer) {
      timerHtml =
        '<div class="m-action-grid-2">' +
          '<span class="m-btn is-teal m-btn-sm" data-vent-countdown="' + _esc(rm.id) + '">⏱ ' + _formatMMSS(timer.remSec) + '</span>' +
          '<button type="button" class="m-btn m-btn-sm" data-vent-stop="' + _esc(rm.id) + '">Stoppen</button>' +
        '</div>';
    } else if (v.should_ventilate) {
      timerHtml =
        '<button type="button" class="m-btn ' + (status === 'urgent' ? 'is-danger' : 'is-primary') + ' m-btn-sm" ' +
        'data-vent-start="' + _esc(rm.id) + '" data-vent-min="' + (v.duration_min || 10) + '">' +
        '⏱ Timer starten (' + (v.duration_min || 10) + ' Min)</button>';
    }

    var physParts = [];
    if (v.dew_point_c !== null && v.dew_point_c !== undefined) physParts.push('Taupunkt ' + _fmtNum(v.dew_point_c, 1) + ' °C');
    if (v.abs_humidity_g_m3 !== null && v.abs_humidity_g_m3 !== undefined) physParts.push('Innen ' + _fmtNum(v.abs_humidity_g_m3, 1) + ' g/m³');
    if (v.abs_humidity_out_g_m3 !== null && v.abs_humidity_out_g_m3 !== undefined) physParts.push('Außen ' + _fmtNum(v.abs_humidity_out_g_m3, 1) + ' g/m³');

    return (
      '<div class="' + cls + '">' +
        '<div class="m-vent-head">' +
          '<span>' + _esc(rm.name) + ' · ' + _esc(rm.level_short || '') + '</span>' +
          '<span class="m-badge ' + (status === 'urgent' ? 'is-danger' : (status === 'recommended' ? 'is-warn' : 'is-ok')) + '">' + _esc(v.short_label || v.label || 'OK') + '</span>' +
        '</div>' +
        '<div class="m-vent-reason">' + _esc(v.reason || '') + '</div>' +
        (physParts.length ? '<div class="m-ctrl-meta">' + _esc(physParts.join(' · ')) + '</div>' : '') +
        timerHtml +
      '</div>'
    );
  }

  function _buildClimateListHtml() {
    if (!state.data) return '<div class="m-insp-loading">Lade Klimadaten…</div>';
    var sum = state.data.summary || {};
    var out = state.data.outdoor || {};
    var kpiHtml =
      '<div class="m-kpi-grid">' +
        '<div class="m-kpi-box"><div class="m-kpi-lbl">Haus Ø Temp</div><div class="m-kpi-val">' + _fmtNum(sum.avg_temp, 1) + ' °C</div></div>' +
        '<div class="m-kpi-box"><div class="m-kpi-lbl">Haus Ø Feuchte</div><div class="m-kpi-val">' + (sum.avg_humidity !== null && sum.avg_humidity !== undefined ? Math.round(sum.avg_humidity) + ' %' : '--') + '</div></div>' +
        '<div class="m-kpi-box"><div class="m-kpi-lbl">Außen</div><div class="m-kpi-val">' + _fmtNum(out.temperature, 1) + ' °C</div></div>' +
        '<div class="m-kpi-box"><div class="m-kpi-lbl">Lüftungsbedarf</div><div class="m-kpi-val" style="color:' + (sum.ventilation_needed > 0 ? 'var(--m-danger)' : 'var(--m-ok)') + ';">' + (sum.ventilation_needed || 0) + ' Räume</div></div>' +
      '</div>';

    var roomsArr = Object.keys(state.data.rooms || {}).map(function (rid) { return state.data.rooms[rid]; })
      .filter(function (rm) { return rm.current_temperature !== null || rm.humidity !== null; });

    var prio = { urgent: 0, airing: 1, recommended: 2, warning_humid_out: 3, dry: 4, ok: 5 };
    roomsArr.sort(function (a, b) {
      var pa = prio[(a.ventilation && a.ventilation.status) || 'ok'];
      var pb = prio[(b.ventilation && b.ventilation.status) || 'ok'];
      if (pa !== pb) return pa - pb;
      return (b.humidity || 0) - (a.humidity || 0);
    });

    var cards = roomsArr.map(function (rm) {
      var climDevs = _getRoomDevices(rm.id).filter(function (d) { return d.kind === 'climate'; });
      var tBtn = climDevs.length
        ? '<button type="button" class="m-btn m-btn-sm" data-open-room="' + _esc(rm.id) + '">Steuern &amp; Verlauf ›</button>'
        : '<button type="button" class="m-btn m-btn-sm" data-open-room="' + _esc(rm.id) + '">Raum öffnen ›</button>';
      return _buildVentCardHtml(rm) +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-top:-0.35rem;padding:0 0.25rem 0.25rem;">' +
          '<span class="m-ctrl-meta">IST ' + _fmtNum(rm.current_temperature, 1) + '°' +
            (rm.target_temperature !== null ? ' · SOLL ' + _fmtNum(rm.target_temperature, 1) + '°' : '') +
            (rm.humidity !== null ? ' · ' + Math.round(rm.humidity) + '%' : '') +
          '</span>' + tBtn +
        '</div>';
    });

    return '<div class="m-climate-wrap">' + kpiHtml + (cards.length ? cards.join('') : '<div class="m-empty">Keine Klimasensoren zugewiesen.</div>') + '</div>';
  }

  // ---- Domain Control Cards ----
  function _buildEntityControlCard(ent, roomName) {
    var dom = ent.domain;
    var c = ent.controls || {};
    var eid = ent.entity_id;
    var availBadge = !ent.available ? '<span class="m-badge is-danger">Nicht verfügbar</span>' : '';

    if (dom === 'light') {
      var bri = c.brightness_pct !== null && c.brightness_pct !== undefined ? c.brightness_pct : (c.on ? 100 : 0);
      var briHtml = c.has_brightness
        ? '<div class="m-slider-group">' +
            '<div class="m-slider-lbl"><span>Helligkeit</span><span id="lbl-bri-' + _esc(eid) + '">' + bri + ' %</span></div>' +
            '<input type="range" class="m-range is-bright" min="0" max="100" step="1" value="' + bri + '" data-ctrl="light-bri" data-eid="' + _esc(eid) + '">' +
            '<div class="m-preset-row">' +
              [25, 50, 75, 100].map(function (p) {
                return '<button type="button" class="m-btn m-btn-sm' + (c.on && Math.abs(bri - p) <= 3 ? ' is-primary' : '') +
                  '" data-light-preset="' + p + '" data-eid="' + _esc(eid) + '">' + p + '%</button>';
              }).join('') +
            '</div>' +
          '</div>'
        : '';

      var ctHtml = c.has_color_temp
        ? '<div class="m-slider-group">' +
            '<div class="m-slider-lbl"><span>Farbtemperatur</span><span id="lbl-ct-' + _esc(eid) + '">' + (c.color_temp_kelvin || 3000) + ' K</span></div>' +
            '<input type="range" class="m-range is-ct" min="' + (c.min_color_temp_kelvin || 2200) + '" max="' + (c.max_color_temp_kelvin || 6500) +
              '" step="50" value="' + (c.color_temp_kelvin || 3000) + '" data-ctrl="light-ct" data-eid="' + _esc(eid) + '">' +
          '</div>'
        : '';

      var rgbHtml = c.has_color
        ? '<div class="m-slider-group">' +
            '<div class="m-slider-lbl"><span>Lichtfarbe</span><span>' + _esc(_rgbToHex(c.rgb_color)) + '</span></div>' +
            '<div class="m-swatch-row">' +
              RGB_SWATCHES.map(function (sw) {
                return '<button type="button" class="m-swatch" style="background:' + sw.hex + ';" title="' + sw.label +
                  '" aria-label="' + sw.label + '" data-light-rgb="' + sw.rgb.join(',') + '" data-eid="' + _esc(eid) + '"></button>';
              }).join('') +
              '<input type="color" class="m-color-input" value="' + _rgbToHex(c.rgb_color) + '" data-ctrl="light-rgb" data-eid="' + _esc(eid) + '" aria-label="Eigene Farbe wählen">' +
            '</div>' +
          '</div>'
        : '';

      return (
        '<div class="m-ctrl-card">' +
          '<div class="m-ctrl-head">' +
            '<div><div class="m-ctrl-title">💡 ' + _esc(ent.name) + '</div><div class="m-ctrl-meta">' + _esc(c.on ? 'Eingeschaltet' : 'Ausgeschaltet') + '</div></div>' +
            availBadge +
            '<button type="button" class="m-toggle' + (c.on ? ' is-on' : '') + '" data-toggle-light="' + _esc(eid) + '" aria-label="Licht umschalten"></button>' +
          '</div>' +
          briHtml + ctHtml + rgbHtml +
        '</div>'
      );
    }

    if (dom === 'climate') {
      var minT = Number.isFinite(Number(c.min_temp)) ? Number(c.min_temp) : 14;
      var maxT = Number.isFinite(Number(c.max_temp)) ? Number(c.max_temp) : 26;
      var tgt = c.target_temperature !== null && c.target_temperature !== undefined ? Number(c.target_temperature) : 20;
      var presets = [17.5, 19.5, 21.0, 22.5].filter(function (p) { return p >= minT && p <= maxT; });
      var modes = (Array.isArray(c.hvac_modes) && c.hvac_modes.length) ? c.hvac_modes : ['heat', 'off'];
      return (
        '<div class="m-ctrl-card">' +
          '<div class="m-ctrl-head">' +
            '<div><div class="m-ctrl-title">🌡️ ' + _esc(ent.name) + '</div>' +
              '<div class="m-ctrl-meta">IST ' + _fmtNum(c.current_temperature, 1) + ' °C' +
              (c.current_humidity !== null ? ' · ' + Math.round(c.current_humidity) + '%' : '') +
              (c.is_heating ? ' · 🔥 Heizt' : '') + '</div></div>' +
            availBadge +
          '</div>' +
          '<div class="m-stepper-row">' +
            '<button type="button" class="m-step-btn" data-temp-step="-0.5" data-eid="' + _esc(eid) + '" data-rname="' + _esc(roomName || '') + '" aria-label="0,5 Grad kälter">−</button>' +
            '<div class="m-temp-readout">' +
              '<div class="m-temp-big" id="lbl-temp-' + _esc(eid) + '">' + _fmtNum(tgt, 1) + '°</div>' +
              '<div class="m-temp-sub">SOLL-TEMPERATUR</div>' +
            '</div>' +
            '<button type="button" class="m-step-btn" data-temp-step="0.5" data-eid="' + _esc(eid) + '" data-rname="' + _esc(roomName || '') + '" aria-label="0,5 Grad wärmer">+</button>' +
          '</div>' +
          '<input type="range" class="m-range is-temp" min="' + minT + '" max="' + maxT + '" step="0.5" value="' + tgt +
            '" data-ctrl="climate-temp" data-eid="' + _esc(eid) + '" data-rname="' + _esc(roomName || '') + '">' +
          '<div class="m-preset-row">' + presets.map(function (p) {
            return '<button type="button" class="m-btn m-btn-sm' + (Math.abs(tgt - p) < 0.2 ? ' is-primary' : '') +
              '" data-temp-set="' + p + '" data-eid="' + _esc(eid) + '" data-rname="' + _esc(roomName || '') + '">' + _fmtNum(p, 1) + '°</button>';
          }).join('') + '</div>' +
          '<div class="m-mode-row">' + modes.map(function (m) {
            return '<button type="button" class="m-btn m-btn-sm' + (c.hvac_mode === m ? ' is-primary' : '') +
              '" data-hvac-mode="' + _esc(m) + '" data-eid="' + _esc(eid) + '">' + _esc(HVAC_LABELS[m] || m.toUpperCase()) + '</button>';
          }).join('') + '</div>' +
        '</div>'
      );
    }

    if (dom === 'switch') {
      return (
        '<div class="m-ctrl-card">' +
          '<div class="m-ctrl-head">' +
            '<div><div class="m-ctrl-title">🔌 ' + _esc(ent.name) + '</div><div class="m-ctrl-meta">' + (c.on ? 'Eingeschaltet' : 'Ausgeschaltet') + '</div></div>' +
            '<button type="button" class="m-toggle' + (c.on ? ' is-on' : '') + '" data-simple-ctrl="switch:toggle" data-eid="' + _esc(eid) + '" aria-label="Schalter umschalten"></button>' +
          '</div>' +
        '</div>'
      );
    }

    if (dom === 'cover') {
      var pos = c.current_position !== null && c.current_position !== undefined ? c.current_position : (c.is_open ? 100 : 0);
      return (
        '<div class="m-ctrl-card">' +
          '<div class="m-ctrl-head">' +
            '<div><div class="m-ctrl-title">🪟 ' + _esc(ent.name) + '</div><div class="m-ctrl-meta">Position ' + pos + ' % · ' + _esc(c.state || '') + '</div></div>' +
            availBadge +
          '</div>' +
          '<div class="m-action-grid-3">' +
            '<button type="button" class="m-btn" data-simple-ctrl="cover:open_cover" data-eid="' + _esc(eid) + '">▲ Auf</button>' +
            '<button type="button" class="m-btn" data-simple-ctrl="cover:stop_cover" data-eid="' + _esc(eid) + '">■ Stop</button>' +
            '<button type="button" class="m-btn" data-simple-ctrl="cover:close_cover" data-eid="' + _esc(eid) + '">▼ Zu</button>' +
          '</div>' +
          (c.can_set_position
            ? '<div class="m-slider-group"><div class="m-slider-lbl"><span>Öffnung</span><span id="lbl-cov-' + _esc(eid) + '">' + pos + ' %</span></div>' +
              '<input type="range" class="m-range" min="0" max="100" step="1" value="' + pos + '" data-ctrl="cover-pos" data-eid="' + _esc(eid) + '"></div>'
            : '') +
        '</div>'
      );
    }

    if (dom === 'fan') {
      var pct = c.percentage !== null && c.percentage !== undefined ? c.percentage : (c.on ? 100 : 0);
      return (
        '<div class="m-ctrl-card">' +
          '<div class="m-ctrl-head">' +
            '<div><div class="m-ctrl-title">💨 ' + _esc(ent.name) + '</div><div class="m-ctrl-meta">' + (c.on ? ('Aktiv · ' + pct + '%') : 'Ausgeschaltet') + '</div></div>' +
            '<button type="button" class="m-toggle' + (c.on ? ' is-on' : '') + '" data-simple-ctrl="fan:toggle" data-eid="' + _esc(eid) + '" aria-label="Lüfter umschalten"></button>' +
          '</div>' +
          (c.has_percentage
            ? '<div class="m-slider-group"><div class="m-slider-lbl"><span>Drehzahl</span><span id="lbl-fan-' + _esc(eid) + '">' + pct + ' %</span></div>' +
              '<input type="range" class="m-range" min="0" max="100" step="5" value="' + pct + '" data-ctrl="fan-pct" data-eid="' + _esc(eid) + '"></div>'
            : '') +
        '</div>'
      );
    }

    if (dom === 'lock') {
      var locked = Boolean(c.locked);
      var armed = Boolean(state.unlockConfirm[eid]);
      return (
        '<div class="m-ctrl-card">' +
          '<div class="m-ctrl-head">' +
            '<div><div class="m-ctrl-title">🔒 ' + _esc(ent.name) + '</div>' +
              '<div class="m-ctrl-meta">' + (locked ? 'Verriegelt' : 'Entriegelt') + '</div></div>' +
            '<span class="m-badge ' + (locked ? 'is-ok' : 'is-danger') + '">' + (locked ? 'SICHER' : 'OFFEN') + '</span>' +
          '</div>' +
          '<div class="m-action-grid-2">' +
            '<button type="button" class="m-btn ' + (locked ? 'is-primary' : '') + '" data-simple-ctrl="lock:lock" data-eid="' + _esc(eid) + '">🔒 Verriegeln</button>' +
            '<button type="button" class="m-btn is-danger" data-lock-unlock="' + _esc(eid) + '">' +
              (armed ? 'Bestätigen!' : '🔓 Entriegeln') + '</button>' +
          '</div>' +
        '</div>'
      );
    }

    if (dom === 'media_player') {
      var vol = c.volume_pct !== null && c.volume_pct !== undefined ? c.volume_pct : 50;
      var track = [c.media_title, c.media_artist].filter(Boolean).join(' — ') || (c.state || 'Bereit');
      return (
        '<div class="m-ctrl-card">' +
          '<div class="m-ctrl-head">' +
            '<div><div class="m-ctrl-title">📺 ' + _esc(ent.name) + '</div><div class="m-ctrl-meta">' + _esc(track) + '</div></div>' +
            '<button type="button" class="m-btn m-btn-sm" data-simple-ctrl="media_player:' + (ent.active ? 'turn_off' : 'turn_on') + '" data-eid="' + _esc(eid) + '">⏻</button>' +
          '</div>' +
          '<div class="m-action-grid-3">' +
            '<button type="button" class="m-btn" data-simple-ctrl="media_player:media_previous_track" data-eid="' + _esc(eid) + '">⏮</button>' +
            '<button type="button" class="m-btn is-primary" data-simple-ctrl="media_player:media_play_pause" data-eid="' + _esc(eid) + '">' + (c.state === 'playing' ? '⏸' : '▶') + '</button>' +
            '<button type="button" class="m-btn" data-simple-ctrl="media_player:media_next_track" data-eid="' + _esc(eid) + '">⏭</button>' +
          '</div>' +
          '<div class="m-slider-group">' +
            '<div class="m-slider-lbl"><span>Lautstärke</span><span id="lbl-vol-' + _esc(eid) + '">' + (c.is_volume_muted ? 'Stumm' : (vol + ' %')) + '</span></div>' +
            '<div style="display:flex;gap:0.5rem;align-items:center;">' +
              '<button type="button" class="m-btn m-btn-sm" data-media-mute="' + (!c.is_volume_muted) + '" data-eid="' + _esc(eid) + '">' + (c.is_volume_muted ? '🔇' : '🔊') + '</button>' +
              '<input type="range" class="m-range" min="0" max="100" step="1" value="' + vol + '" data-ctrl="media-vol" data-eid="' + _esc(eid) + '">' +
            '</div>' +
          '</div>' +
        '</div>'
      );
    }

    if (dom === 'vacuum') {
      return (
        '<div class="m-ctrl-card">' +
          '<div class="m-ctrl-head">' +
            '<div><div class="m-ctrl-title">🤖 ' + _esc(ent.name) + '</div><div class="m-ctrl-meta">Status: ' + _esc(c.state || 'idle') +
              (c.battery_level !== null && c.battery_level !== undefined ? ' · 🔋' + c.battery_level + '%' : '') + '</div></div>' +
            availBadge +
          '</div>' +
          '<div class="m-action-grid-2">' +
            '<button type="button" class="m-btn is-primary" data-simple-ctrl="vacuum:start" data-eid="' + _esc(eid) + '">▶ Start</button>' +
            '<button type="button" class="m-btn" data-simple-ctrl="vacuum:pause" data-eid="' + _esc(eid) + '">⏸ Pause</button>' +
            '<button type="button" class="m-btn" data-simple-ctrl="vacuum:return_to_base" data-eid="' + _esc(eid) + '">⌂ Basis</button>' +
            '<button type="button" class="m-btn" data-simple-ctrl="vacuum:locate" data-eid="' + _esc(eid) + '">📍 Suchen</button>' +
          '</div>' +
        '</div>'
      );
    }

    // Read-only telemetry (sensor / binary_sensor)
    var displayVal = dom === 'binary_sensor'
      ? (c.state_label || ent.state)
      : ([ent.state, ent.unit].filter(Boolean).join(' ') || '—');
    var rel = _relTime(ent.last_changed);
    return (
      '<div class="m-ctrl-card">' +
        '<div class="m-ctrl-head">' +
          '<div><div class="m-ctrl-title">' + _esc(ent.name) + '</div>' +
            '<div class="m-ctrl-meta">' + _esc(ent.device_class || dom) + (rel ? ' · ' + rel : '') + '</div></div>' +
          '<span class="m-badge ' + (ent.active ? 'is-warn' : '') + '">' + _esc(displayVal) + '</span>' +
        '</div>' +
      '</div>'
    );
  }

  // ---- Chart.js History Chart inside Room Inspector ----
  function _destroyRoomChart() {
    if (state.roomChart) {
      try { state.roomChart.destroy(); } catch (_) {}
      state.roomChart = null;
    }
    state.roomChartKey = null;
  }

  function _renderRoomChart(roomId, force) {
    var canvas = $('mRoomChartCanvas');
    if (!canvas || typeof window.Chart === 'undefined' || !state.history || !state.history.rooms) return;
    var rHist = state.history.rooms[roomId];
    if (!rHist) return;

    var key = roomId + '|' + state.history.hours + '|' + (_isVisionGlass() ? 'vg' : 'dk');
    if (!force && state.roomChart && state.roomChartKey === key) return;
    _destroyRoomChart();

    var pal = _getChartPalette();
    state.roomChart = new window.Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: state.history.labels || [],
        datasets: [
          {
            label: 'IST °C',
            data: rHist.temp_ist || [],
            borderColor: pal.ist,
            borderWidth: 2.2,
            pointRadius: 0,
            tension: 0.35,
            yAxisID: 'yT'
          },
          {
            label: 'SOLL °C',
            data: rHist.temp_soll || [],
            borderColor: pal.soll,
            borderWidth: 1.8,
            borderDash: [4, 4],
            pointRadius: 0,
            stepped: true,
            yAxisID: 'yT'
          },
          {
            label: 'Feuchte %',
            data: rHist.humidity || [],
            borderColor: pal.hum,
            backgroundColor: pal.humFill,
            fill: true,
            borderWidth: 1.8,
            pointRadius: 0,
            tension: 0.35,
            yAxisID: 'yH'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            display: true,
            labels: { color: pal.tick, boxWidth: 10, font: { size: 10, family: 'Share Tech Mono, monospace' } }
          }
        },
        scales: {
          x: {
            grid: { color: pal.grid },
            ticks: { color: pal.tick, maxTicksLimit: 6, font: { size: 10 } }
          },
          yT: {
            position: 'left',
            grid: { color: pal.grid },
            ticks: { color: pal.ist, font: { size: 10 }, callback: function (v) { return v + '°'; } }
          },
          yH: {
            position: 'right',
            min: 20,
            max: 95,
            grid: { drawOnChartArea: false },
            ticks: { color: pal.hum, font: { size: 10 }, callback: function (v) { return v + '%'; } }
          }
        }
      }
    });
    state.roomChartKey = key;
  }

  // ---- Render Inspector & Mobile Panels ----
  function _renderInspector() {
    var body = $('mInspBody');
    var backBtn = $('mInspBackBtn');
    var tabletTabs = $('mTabletTabs');
    var titleWrap = $('mInspTitleWrap');
    var titleEl = $('mInspTitle');
    var subEl = $('mInspSub');
    if (!body) return;

    var split = _isSplitMode();
    if (state.isInteracting) return;

    if (state.selectedType === 'device' && state.selectedId) {
      var dev = _getDeviceById(state.selectedId);
      if (!dev) return;
      if (backBtn) backBtn.style.display = split ? 'inline-flex' : 'none';
      if (tabletTabs) tabletTabs.style.display = 'none';
      if (titleWrap) titleWrap.style.display = 'block';
      if (titleEl) titleEl.textContent = (dev.icon || '') + ' ' + dev.name;
      if (subEl) subEl.textContent = dev.room_name + ' · ' + dev.level_short + (dev.battery !== null && dev.battery !== undefined ? ' · 🔋' + dev.battery + '%' : '');

      var html = '';
      if (dev.kind === 'solar') {
        html = '<div class="m-kpi-grid">' + (dev.entities || []).map(function (ent) {
          return '<div class="m-kpi-box"><div class="m-kpi-lbl">' + _esc(ent.name) + '</div>' +
            '<div class="m-kpi-val">' + _esc(ent.state) + ' <small style="font-size:0.75rem;">' + _esc(ent.unit) + '</small></div></div>';
        }).join('') + '</div>';
      } else {
        html = (dev.entities || []).map(function (ent) {
          return _buildEntityControlCard(ent, dev.room_name);
        }).join('');
        if (!html) html = '<div class="m-empty">Keine Entitäten verfügbar.</div>';
      }

      var rm = _getRoomMeta(dev.room);
      if (rm && (dev.kind === 'sensor' || dev.kind === 'binary_sensor' || dev.kind === 'climate') && rm.ventilation) {
        html += _buildVentCardHtml(rm);
      }
      html += '<button type="button" class="m-btn" data-open-room="' + _esc(dev.room) + '">🏠 Alle Geräte in ' + _esc(dev.room_name) + '</button>';
      _destroyRoomChart();
      body.innerHTML = html;
      return;
    }

    if (state.selectedType === 'room' && state.selectedId) {
      var room = _getRoomMeta(state.selectedId);
      if (!room) return;
      if (backBtn) backBtn.style.display = split ? 'inline-flex' : 'none';
      if (tabletTabs) tabletTabs.style.display = 'none';
      if (titleWrap) titleWrap.style.display = 'block';
      if (titleEl) titleEl.textContent = room.name;
      var subParts = [room.level_short];
      if (room.area) subParts.push(_fmtNum(room.area, 1) + ' m²');
      if (room.current_temperature !== null) subParts.push(_fmtNum(room.current_temperature, 1) + ' °C');
      if (room.humidity !== null) subParts.push(Math.round(room.humidity) + '%');
      if (subEl) subEl.textContent = subParts.join(' · ');

      var rDevs = _getRoomDevices(room.id);
      var roomLightIds = [];
      var rHtml = '';

      if (room.ventilation && (room.current_temperature !== null || room.humidity !== null)) {
        rHtml += _buildVentCardHtml(room);
      }

      // Collect controllable entities (climate first, then lights, then rest)
      var climCards = [];
      var lightCards = [];
      var otherCards = [];
      rDevs.forEach(function (d) {
        if (d.kind === 'solar') {
          otherCards.push('<div class="m-ctrl-card"><div class="m-ctrl-title">☀️ ' + _esc(d.name) + '</div><div class="m-kpi-grid">' +
            (d.entities || []).map(function (e) {
              return '<div class="m-kpi-box"><div class="m-kpi-lbl">' + _esc(e.name) + '</div><div class="m-kpi-val">' + _esc(e.state) + ' ' + _esc(e.unit) + '</div></div>';
            }).join('') + '</div></div>');
          return;
        }
        (d.entities || []).forEach(function (ent) {
          var card = _buildEntityControlCard(ent, room.name);
          if (ent.domain === 'climate') climCards.push(card);
          else if (ent.domain === 'light') {
            roomLightIds.push(ent.entity_id);
            lightCards.push(card);
          } else {
            otherCards.push(card);
          }
        });
      });

      rHtml += climCards.join('');

      if (roomLightIds.length > 1) {
        rHtml +=
          '<div class="m-action-grid-2">' +
            '<button type="button" class="m-btn is-primary m-btn-sm" data-batch-lights="turn_on" data-eids="' + _esc(roomLightIds.join(',')) + '">💡 Alle Ein (' + roomLightIds.length + ')</button>' +
            '<button type="button" class="m-btn m-btn-sm" data-batch-lights="turn_off" data-eids="' + _esc(roomLightIds.join(',')) + '">Alle Aus</button>' +
          '</div>';
      }
      rHtml += lightCards.join('');

      if (state.history && state.history.rooms && state.history.rooms[room.id]) {
        rHtml +=
          '<div class="m-ctrl-card">' +
            '<div class="m-ctrl-head">' +
              '<div class="m-ctrl-title">📈 Klima-Verlauf</div>' +
              '<div class="m-range-pills">' + [6, 12, 24].map(function (h) {
                return '<button type="button" class="m-range-pill' + (state.historyHours === h ? ' is-active' : '') +
                  '" data-hist-hours="' + h + '">' + h + 'h</button>';
              }).join('') + '</div>' +
            '</div>' +
            '<div class="m-chart-wrap"><canvas id="mRoomChartCanvas"></canvas></div>' +
          '</div>';
      }

      rHtml += otherCards.join('');
      if (!rHtml) rHtml = '<div class="m-empty">Diesem Raum sind aktuell keine Geräte zugeordnet.</div>';

      body.innerHTML = rHtml;
      if (state.history && state.history.rooms && state.history.rooms[room.id]) {
        _renderRoomChart(room.id, true);
      }
      return;
    }

    // Overview mode inside tablet permanent right panel
    _destroyRoomChart();
    if (backBtn) backBtn.style.display = 'none';
    if (titleWrap) titleWrap.style.display = 'none';
    if (tabletTabs) {
      tabletTabs.style.display = split ? 'flex' : 'none';
      Array.prototype.forEach.call(tabletTabs.querySelectorAll('[data-side-tab]'), function (btn) {
        btn.classList.toggle('is-active', btn.getAttribute('data-side-tab') === state.activeSideTab);
      });
    }
    if (split) {
      body.innerHTML = state.activeSideTab === 'climate'
        ? _buildClimateListHtml()
        : _buildRoomsListHtml(true);
    }
  }

  function _renderMobilePanels() {
    var split = _isSplitMode();
    var pPlan = $('mPanelPlan');
    var pRooms = $('mPanelRooms');
    var pClim = $('mPanelClimate');
    if (split) {
      if (pPlan) pPlan.classList.add('is-active');
      if (pRooms) pRooms.classList.remove('is-active');
      if (pClim) pClim.classList.remove('is-active');
      return;
    }

    if (pPlan) pPlan.classList.toggle('is-active', state.activeMobileTab === 'plan');
    if (pRooms) pRooms.classList.toggle('is-active', state.activeMobileTab === 'rooms');
    if (pClim) pClim.classList.toggle('is-active', state.activeMobileTab === 'climate');

    var roomsList = $('mRoomsList');
    if (roomsList && state.activeMobileTab === 'rooms' && !state.isInteracting) {
      roomsList.innerHTML = _buildRoomsListHtml(false);
    }
    var climList = $('mClimateList');
    if (climList && state.activeMobileTab === 'climate' && !state.isInteracting) {
      climList.innerHTML = _buildClimateListHtml();
    }

    Array.prototype.forEach.call(document.querySelectorAll('#mMobileFilterRow [data-filter]'), function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-filter') === state.deviceFilter);
    });
    Array.prototype.forEach.call(document.querySelectorAll('.m-tabbar [data-tab]'), function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-tab') === state.activeMobileTab);
    });
  }

  function _renderAll() {
    _renderChrome();
    renderFloorplanSvg();
    _renderMobilePanels();
    _renderInspector();
  }

  // ---- Event Delegation ----
  function _handleActionClick(e) {
    var el = e.target.closest('button, [data-open-device], [data-open-room]');
    if (!el) return;

    if (el.hasAttribute('data-floor')) {
      _switchFloor(el.getAttribute('data-floor'), true);
      return;
    }
    if (el.hasAttribute('data-tab')) {
      state.activeMobileTab = el.getAttribute('data-tab');
      _setSheetOpen(false);
      _renderMobilePanels();
      return;
    }
    if (el.hasAttribute('data-side-tab')) {
      state.activeSideTab = el.getAttribute('data-side-tab');
      state.selectedType = null;
      state.selectedId = null;
      _renderInspector();
      return;
    }
    if (el.hasAttribute('data-filter')) {
      state.deviceFilter = el.getAttribute('data-filter');
      _renderMobilePanels();
      _renderInspector();
      return;
    }
    if (el.hasAttribute('data-quick-device')) {
      e.stopPropagation();
      var qDev = _getDeviceById(el.getAttribute('data-quick-device'));
      if (qDev && qDev.quick_action) {
        var qa = qDev.quick_action;
        if (qa.domain === 'light') {
          _toggleLightEntities([qa.entity_id], 'toggle', {}, qDev.name + ' umgeschaltet');
        } else {
          _sendControl({ domain: qa.domain, action: qa.action, entity_id: qa.entity_id }, { toast: qDev.name });
        }
      }
      return;
    }
    if (el.hasAttribute('data-toggle-light')) {
      _toggleLightEntities([el.getAttribute('data-toggle-light')], 'toggle', {});
      return;
    }
    if (el.hasAttribute('data-light-preset')) {
      var pVal = Number(el.getAttribute('data-light-preset'));
      _toggleLightEntities([el.getAttribute('data-eid')], 'turn_on', { brightness_pct: pVal }, 'Helligkeit ' + pVal + '%');
      return;
    }
    if (el.hasAttribute('data-light-rgb')) {
      var rgb = el.getAttribute('data-light-rgb').split(',').map(function (n) { return parseInt(n, 10) || 0; });
      _toggleLightEntities([el.getAttribute('data-eid')], 'turn_on', { rgb_color: rgb }, 'Lichtfarbe gesetzt');
      return;
    }
    if (el.hasAttribute('data-batch-lights')) {
      var act = el.getAttribute('data-batch-lights');
      var eids = (el.getAttribute('data-eids') || '').split(',').filter(Boolean);
      _toggleLightEntities(eids, act, {}, act === 'turn_on' ? 'Lichter eingeschaltet' : 'Lichter ausgeschaltet');
      return;
    }
    if (el.hasAttribute('data-temp-step')) {
      var step = Number(el.getAttribute('data-temp-step'));
      var tEid = el.getAttribute('data-eid');
      var found = _findEntity(tEid);
      if (found && found.entity.controls) {
        var baseT = found.entity.controls.target_temperature;
        _setClimateTemp(tEid, (baseT !== null && baseT !== undefined ? Number(baseT) : 20) + step, el.getAttribute('data-rname'));
      }
      return;
    }
    if (el.hasAttribute('data-temp-set')) {
      _setClimateTemp(el.getAttribute('data-eid'), Number(el.getAttribute('data-temp-set')), el.getAttribute('data-rname'));
      return;
    }
    if (el.hasAttribute('data-hvac-mode')) {
      var mode = el.getAttribute('data-hvac-mode');
      var mEid = el.getAttribute('data-eid');
      var mFound = _findEntity(mEid);
      if (mFound && mFound.entity.controls) {
        mFound.entity.controls.hvac_mode = mode;
        _renderAll();
      }
      _sendControl({ domain: 'climate', action: 'set_hvac_mode', entity_id: mEid, hvac_mode: mode }, { toast: 'Modus: ' + (HVAC_LABELS[mode] || mode) });
      return;
    }
    if (el.hasAttribute('data-simple-ctrl')) {
      var parts = el.getAttribute('data-simple-ctrl').split(':');
      _sendControl({ domain: parts[0], action: parts[1], entity_id: el.getAttribute('data-eid') });
      return;
    }
    if (el.hasAttribute('data-media-mute')) {
      var muted = el.getAttribute('data-media-mute') === 'true';
      _sendControl({ domain: 'media_player', action: 'volume_mute', entity_id: el.getAttribute('data-eid'), is_volume_muted: muted });
      return;
    }
    if (el.hasAttribute('data-lock-unlock')) {
      var lEid = el.getAttribute('data-lock-unlock');
      if (state.unlockConfirm[lEid]) {
        clearTimeout(state.unlockConfirm[lEid]);
        delete state.unlockConfirm[lEid];
        _sendControl({ domain: 'lock', action: 'unlock', entity_id: lEid }, { toast: 'Schloss entriegelt' });
        _renderInspector();
      } else {
        state.unlockConfirm[lEid] = setTimeout(function () {
          delete state.unlockConfirm[lEid];
          _renderInspector();
        }, 4000);
        _showToast('Zum Entriegeln nochmal tippen');
        _renderInspector();
      }
      return;
    }
    if (el.hasAttribute('data-vent-start')) {
      _startVentTimer(el.getAttribute('data-vent-start'), Number(el.getAttribute('data-vent-min')));
      return;
    }
    if (el.hasAttribute('data-vent-stop')) {
      _stopVentTimer(el.getAttribute('data-vent-stop'));
      return;
    }
    if (el.hasAttribute('data-hist-hours')) {
      fetchHistory(Number(el.getAttribute('data-hist-hours')), true);
      return;
    }
    if (el.hasAttribute('data-open-device')) {
      _openDevice(el.getAttribute('data-open-device'));
      return;
    }
    if (el.hasAttribute('data-open-room')) {
      _openRoom(el.getAttribute('data-open-room'));
      return;
    }
  }

  function _bindSliderEvents() {
    document.addEventListener('pointerdown', function (e) {
      if (e.target && e.target.matches('input[type="range"], input[type="color"]')) {
        e.stopPropagation();
        _markInteracting(0);
      }
    }, true);

    document.addEventListener('input', function (e) {
      var el = e.target;
      if (!el || !el.hasAttribute('data-ctrl')) return;
      var ctrl = el.getAttribute('data-ctrl');
      var eid = el.getAttribute('data-eid');
      _markInteracting(0);

      if (ctrl === 'light-bri') {
        var lbl = $('lbl-bri-' + eid);
        if (lbl) lbl.textContent = el.value + ' %';
      } else if (ctrl === 'light-ct') {
        var lblCt = $('lbl-ct-' + eid);
        if (lblCt) lblCt.textContent = el.value + ' K';
      } else if (ctrl === 'climate-temp') {
        var lblT = $('lbl-temp-' + eid);
        if (lblT) lblT.textContent = _fmtNum(el.value, 1) + '°';
      } else if (ctrl === 'cover-pos') {
        var lblC = $('lbl-cov-' + eid);
        if (lblC) lblC.textContent = el.value + ' %';
      } else if (ctrl === 'fan-pct') {
        var lblF = $('lbl-fan-' + eid);
        if (lblF) lblF.textContent = el.value + ' %';
      } else if (ctrl === 'media-vol') {
        var lblV = $('lbl-vol-' + eid);
        if (lblV) lblV.textContent = el.value + ' %';
      }
    });

    document.addEventListener('change', function (e) {
      var el = e.target;
      if (!el || !el.hasAttribute('data-ctrl')) return;
      var ctrl = el.getAttribute('data-ctrl');
      var eid = el.getAttribute('data-eid');
      _releaseInteracting(750);

      if (ctrl === 'light-bri') {
        var bVal = Number(el.value);
        _toggleLightEntities([eid], bVal <= 0 ? 'turn_off' : 'turn_on', { brightness_pct: bVal });
      } else if (ctrl === 'light-ct') {
        _toggleLightEntities([eid], 'turn_on', { color_temp_kelvin: Number(el.value) });
      } else if (ctrl === 'light-rgb') {
        _toggleLightEntities([eid], 'turn_on', { rgb_color: _hexToRgb(el.value) });
      } else if (ctrl === 'climate-temp') {
        _setClimateTemp(eid, Number(el.value), el.getAttribute('data-rname'));
      } else if (ctrl === 'cover-pos') {
        _sendControl({ domain: 'cover', action: 'set_cover_position', entity_id: eid, position: Number(el.value) });
      } else if (ctrl === 'fan-pct') {
        _sendControl({ domain: 'fan', action: 'set_percentage', entity_id: eid, percentage: Number(el.value) });
      } else if (ctrl === 'media-vol') {
        _sendControl({ domain: 'media_player', action: 'volume_set', entity_id: eid, volume_level: Number(el.value) / 100 });
      }
    });
  }

  // ---- PWA Install Prompt & Service Worker ----
  function _initPwa() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/mobile/sw.js', { scope: '/mobile' }).catch(function () {});
    }

    var installBtn = $('mInstallBtn');
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      if (installBtn) installBtn.style.display = 'inline-flex';
    });
    window.addEventListener('appinstalled', function () {
      state.deferredInstallPrompt = null;
      if (installBtn) installBtn.style.display = 'none';
      _showToast('DragonHouse installiert');
    });
    if (installBtn) {
      installBtn.addEventListener('click', function () {
        if (!state.deferredInstallPrompt) return;
        state.deferredInstallPrompt.prompt();
        state.deferredInstallPrompt.userChoice.catch(function () {}).finally(function () {
          state.deferredInstallPrompt = null;
          installBtn.style.display = 'none';
        });
      });
    }

    // iOS Safari install banner (non-standalone)
    var isIos = /iphone|ipad|ipod/i.test(navigator.userAgent || '');
    var isStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || Boolean(window.navigator.standalone);
    var hint = $('mIosInstallHint');
    var hintClose = $('mIosHintClose');
    if (isIos && !isStandalone && hint) {
      try {
        if (localStorage.getItem('m_ios_hint_dismissed') !== '1') {
          hint.style.display = 'flex';
        }
      } catch (_) {}
    }
    if (hintClose && hint) {
      hintClose.addEventListener('click', function () {
        hint.style.display = 'none';
        try { localStorage.setItem('m_ios_hint_dismissed', '1'); } catch (_) {}
      });
    }
  }

  // ---- Init ----
  function init() {
    _syncThemeUi();
    state.lastSplitMode = _isSplitMode();

    // Global delegated clicks
    document.addEventListener('click', _handleActionClick);
    _bindSliderEvents();
    _bindMapGestures();

    // Direct buttons
    var themeBtn = $('mThemeBtn');
    if (themeBtn) themeBtn.addEventListener('click', _toggleTheme);

    var refreshBtn = $('mRefreshBtn');
    if (refreshBtn) refreshBtn.addEventListener('click', function () {
      fetchState(true);
      fetchHistory(state.historyHours, true);
    });

    var retryBtn = $('mConnRetryBtn');
    if (retryBtn) retryBtn.addEventListener('click', function () { fetchState(true); });

    var topVent = $('mTopVentBtn');
    if (topVent) topVent.addEventListener('click', function () {
      if (_isSplitMode()) {
        state.selectedType = null;
        state.selectedId = null;
        state.activeSideTab = 'climate';
        _renderInspector();
      } else {
        state.activeMobileTab = 'climate';
        _setSheetOpen(false);
        _renderMobilePanels();
      }
    });

    var topLights = $('mTopLightsBtn');
    if (topLights) topLights.addEventListener('click', function () {
      if (_isSplitMode()) {
        state.selectedType = null;
        state.selectedId = null;
        state.activeSideTab = 'rooms';
        state.deviceFilter = 'light';
        _renderInspector();
      } else {
        state.activeMobileTab = 'rooms';
        state.deviceFilter = 'light';
        _setSheetOpen(false);
        _renderMobilePanels();
      }
    });

    var floorLightsOff = $('mFloorLightsOffBtn');
    if (floorLightsOff) floorLightsOff.addEventListener('click', function () {
      var eids = [];
      _getFloorDevices(state.activeFloor).forEach(function (d) {
        (d.entities || []).forEach(function (e) {
          if (e.domain === 'light' && e.controls && e.controls.on) eids.push(e.entity_id);
        });
      });
      if (eids.length) {
        var fm = _getFloorMeta(state.activeFloor);
        _toggleLightEntities(eids, 'turn_off', {}, (fm ? fm.short : 'Etage') + ': Lichter aus');
      }
    });

    var zOut = $('mZoomOutBtn');
    var zReset = $('mZoomResetBtn');
    var zIn = $('mZoomInBtn');
    if (zOut) zOut.addEventListener('click', function () { _setZoom(state.zoom.scale / 1.3); });
    if (zReset) zReset.addEventListener('click', function () { _setZoom(1); });
    if (zIn) zIn.addEventListener('click', function () { _setZoom(state.zoom.scale * 1.3); });

    var inspClose = $('mInspCloseBtn');
    var inspBack = $('mInspBackBtn');
    var scrim = $('mSheetScrim');
    var handle = $('mSheetHandle');
    if (inspClose) inspClose.addEventListener('click', _clearSelection);
    if (inspBack) inspBack.addEventListener('click', function () {
      state.selectedType = null;
      state.selectedId = null;
      _destroyRoomChart();
      _renderAll();
    });
    if (scrim) scrim.addEventListener('click', _clearSelection);
    if (handle) handle.addEventListener('click', _clearSelection);

    var undoBtn = $('mToastUndo');
    if (undoBtn) undoBtn.addEventListener('click', function () {
      var fn = state.undoAction;
      state.undoAction = null;
      var toast = $('mToast');
      if (toast) toast.style.display = 'none';
      if (typeof fn === 'function') fn();
    });

    // Resize / orientation switch
    window.addEventListener('resize', function () {
      var splitNow = _isSplitMode();
      if (splitNow !== state.lastSplitMode) {
        state.lastSplitMode = splitNow;
        if (splitNow) _setSheetOpen(false);
        _renderAll();
      } else {
        _applyZoomTransform();
      }
    });

    // Live countdown ticker for active ventilation timers
    state.ventTickTimer = setInterval(function () {
      var els = document.querySelectorAll('[data-vent-countdown]');
      if (!els.length) return;
      Array.prototype.forEach.call(els, function (el) {
        var rid = el.getAttribute('data-vent-countdown');
        var t = _getActiveTimer(rid);
        if (t) {
          el.textContent = '⏱ ' + _formatMMSS(t.remSec);
        } else {
          _showToast('Lüftungszeit beendet — Fenster schließen');
          _renderAll();
        }
      });
    }, 1000);

    // Polling
    state.pollTimer = setInterval(function () {
      if (document.visibilityState === 'visible' && !state.isInteracting) {
        fetchState(false);
      }
    }, 10000);
    state.histTimer = setInterval(function () {
      if (document.visibilityState === 'visible') fetchHistory(state.historyHours, true);
    }, 180000);

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') fetchState(false);
    });

    _initPwa();
    fetchState(true).then(function () {
      fetchHistory(24, false);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
