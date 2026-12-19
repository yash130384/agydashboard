/* ==========================================================================
   WOHNRAUM & KLIMA // ETAGEN-COCKPIT CONTROLLER
   Steuerung für Etagen-Swipe (Touch + Maus), Lüftungsempfehlung + Timer,
   Raum-Thermostate (Stepper, Slider, Drehregler-Modal), dynamische
   Raum-Lichter und IST/SOLL/Feuchte-Verlaufsgraphen.
   ========================================================================== */
(function () {
  'use strict';

  var hcOverview = null;
  var hcHistory = null;
  var hcHours = 24;
  var hcActiveFloor = localStorage.getItem('hc_active_floor') || 'eg';
  var hcUnassignedExpanded = false;
  var hcCharts = {};
  var hcDetailChart = null;
  var hcDetailRoomId = null;
  var hcOverviewTimer = null;
  var hcHistoryTimer = null;
  var hcCountdownInterval = null;
  var hcUndoTimer = null;
  var hcUndoState = null;
  var hcScrollSyncTimer = null;
  var hcIsInteracting = false;

  // Dial Modal State
  var hcModalDialState = {
    entityId: null,
    roomName: '',
    min: 14,
    max: 26,
    step: 0.5,
    committed: 20,
    current: 20,
    currentTemp: null,
    isDragging: false,
    startAngle: 0,
    lastAngle: 0,
    dragDelta: 0,
    startValue: 20,
    bound: false
  };

  var DIAL_CX = 100;
  var DIAL_CY = 100;
  var DIAL_R = 78;
  var DIAL_START_DEG = -135;
  var DIAL_SPAN_DEG = 270;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  function _esc(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function _fmtNum(val, dec) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) return '--';
    var d = dec === undefined ? 1 : dec;
    return Number(val).toFixed(d).replace('.', ',');
  }

  function _beep(f1, f2) {
    if (typeof window.playLcarsBeep === 'function') {
      window.playLcarsBeep(f1 || 960, f2 || 1440);
    }
  }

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

  function _getThemePalette() {
    var theme = document.documentElement.getAttribute('data-theme') || 'classic';
    var isVG = theme === 'vision-glass';
    return {
      isVG: isVG,
      grid: isVG ? 'rgba(15, 23, 42, 0.10)' : 'rgba(255, 255, 255, 0.10)',
      tick: isVG ? '#475569' : '#9fb0c7',
      text: isVG ? '#151c22' : '#e8eef7',
      ist: isVG ? '#c2410c' : '#fbbf24',
      soll: isVG ? '#005a8c' : '#7aa2ff',
      hum: isVG ? '#0d9488' : '#2dd4bf',
      humFill: isVG ? 'rgba(13, 148, 136, 0.12)' : 'rgba(45, 212, 191, 0.10)'
    };
  }

  function _findRoomById(roomId) {
    if (!hcOverview || !Array.isArray(hcOverview.floors)) return null;
    for (var i = 0; i < hcOverview.floors.length; i++) {
      var fl = hcOverview.floors[i];
      var rooms = fl.rooms || [];
      for (var j = 0; j < rooms.length; j++) {
        if (rooms[j].id === roomId) return rooms[j];
      }
    }
    return null;
  }

  function _findThermostatById(entityId) {
    if (!hcOverview || !Array.isArray(hcOverview.floors)) return null;
    for (var i = 0; i < hcOverview.floors.length; i++) {
      var rooms = hcOverview.floors[i].rooms || [];
      for (var j = 0; j < rooms.length; j++) {
        var ts = rooms[j].thermostats || [];
        for (var k = 0; k < ts.length; k++) {
          if (ts[k].entity_id === entityId) return { room: rooms[j], thermostat: ts[k] };
        }
      }
    }
    return null;
  }

  function _destroyRoomCharts() {
    Object.keys(hcCharts).forEach(function (rid) {
      if (hcCharts[rid]) {
        try { hcCharts[rid].destroy(); } catch (_) {}
      }
    });
    hcCharts = {};
  }

  function _renderHeaderAndSummary() {
    if (!hcOverview) return;
    var demoEl = document.getElementById('hcDemoBadge');
    if (demoEl) demoEl.style.display = hcOverview.demo_mode ? 'inline-flex' : 'none';

    var out = hcOverview.outdoor || {};
    var outEl = document.getElementById('hcOutdoorText');
    if (outEl) {
      var srcTag = out.source === 'estimated' ? ' (ca.)' : '';
      outEl.textContent = 'AUSSEN ' + _fmtNum(out.temperature, 1) + ' °C · ' + _fmtNum(out.humidity, 0) + ' %' + srcTag;
    }

    var sum = hcOverview.summary || {};
    var kpiCli = document.getElementById('hcKpiClimateVal');
    if (kpiCli) {
      kpiCli.textContent = _fmtNum(sum.avg_temp, 1) + ' °C · ' + _fmtNum(sum.avg_humidity, 0) + ' %';
    }

    var kpiLightsVal = document.getElementById('hcKpiLightsVal');
    var kpiLightsBtn = document.getElementById('hcKpiLightsBtn');
    if (kpiLightsVal) {
      kpiLightsVal.textContent = (sum.lights_on || 0) + ' / ' + (sum.lights_total || 0) + ' AN';
    }
    if (kpiLightsBtn) {
      kpiLightsBtn.classList.toggle('has-on', (sum.lights_on || 0) > 0);
    }

    var banner = document.getElementById('hcVentBanner');
    var bannerText = document.getElementById('hcVentBannerText');
    var chipsEl = document.getElementById('hcVentAlertChips');
    var alerts = Array.isArray(hcOverview.ventilation_alerts) ? hcOverview.ventilation_alerts : [];

    if (banner && bannerText && chipsEl) {
      banner.classList.remove('is-ok', 'is-warn', 'is-urgent');
      if (alerts.length === 0) {
        banner.classList.add('is-ok');
        bannerText.textContent = 'RAUMKLIMA OPTIMAL · KEIN LÜFTEN NÖTIG';
        chipsEl.innerHTML = '';
      } else {
        var hasUrgent = alerts.some(function (a) { return a.status === 'urgent'; });
        banner.classList.add(hasUrgent ? 'is-urgent' : 'is-warn');
        bannerText.textContent = alerts.length === 1
          ? '1 RAUM LÜFTEN:'
          : alerts.length + ' RÄUME LÜFTEN:';
        chipsEl.innerHTML = alerts.map(function (a) {
          var cls = 'is-' + (a.status || 'recommended');
          var icon = a.status === 'urgent' ? '⚠️' : (a.status === 'airing' ? '🪟' : '💨');
          var humTxt = a.humidity !== null && a.humidity !== undefined ? (' · ' + _fmtNum(a.humidity, 0) + '%') : '';
          return '<button type="button" class="hc-vent-chip ' + cls + '" data-jump-level="' + _esc(a.level_id) + '" data-jump-room="' + _esc(a.room_id) + '">' +
            '<span>' + icon + '</span>' +
            '<span>' + _esc(a.level_short) + ' ' + _esc(a.room_name) + ' · ' + _esc(a.duration_min) + ' Min' + humTxt + '</span>' +
          '</button>';
        }).join('');
      }
    }
  }

  function _renderFloorTabs() {
    var tabsEl = document.getElementById('hcFloorTabs');
    if (!tabsEl || !hcOverview) return;
    var floors = hcOverview.floors || [];

    var html = '';
    html += '<button type="button" role="tab" class="hc-floor-tab' + (hcActiveFloor === 'all' ? ' is-active' : '') + '" data-floor="all">' +
      '<span class="hc-floor-tab-short">ALLE</span>' +
      '<span class="hc-floor-tab-meta"><span class="hc-floor-tab-name">Alle Etagen</span><span class="hc-floor-tab-stats">' + floors.length + ' Ebenen</span></span>' +
    '</button>';

    floors.forEach(function (fl) {
      var active = hcActiveFloor === fl.id;
      var statsParts = [];
      if (fl.avg_temp !== null && fl.avg_temp !== undefined) statsParts.push(_fmtNum(fl.avg_temp, 1) + '°');
      if (fl.avg_humidity !== null && fl.avg_humidity !== undefined) statsParts.push(_fmtNum(fl.avg_humidity, 0) + '%');
      if (fl.lights_on > 0) statsParts.push('💡' + fl.lights_on);
      var badge = fl.ventilation_needed > 0
        ? '<span class="hc-floor-tab-badge">💨 ' + fl.ventilation_needed + '</span>'
        : '';

      html += '<button type="button" role="tab" class="hc-floor-tab' + (active ? ' is-active' : '') + '" data-floor="' + _esc(fl.id) + '">' +
        '<span class="hc-floor-tab-short">' + _esc(fl.short) + '</span>' +
        '<span class="hc-floor-tab-meta"><span class="hc-floor-tab-name">' + _esc(fl.name) + '</span><span class="hc-floor-tab-stats">' + _esc(statsParts.join(' · ') || '—') + '</span></span>' +
        badge +
      '</button>';
    });

    tabsEl.innerHTML = html;
    _updateFloorNavArrows();
  }

  function _updateFloorNavArrows() {
    var prevBtn = document.getElementById('hcPrevFloorBtn');
    var nextBtn = document.getElementById('hcNextFloorBtn');
    var floors = (hcOverview && hcOverview.floors) || [];
    if (!prevBtn || !nextBtn) return;
    if (hcActiveFloor === 'all' || floors.length <= 1) {
      prevBtn.disabled = true;
      nextBtn.disabled = true;
      return;
    }
    var idx = floors.findIndex(function (f) { return f.id === hcActiveFloor; });
    prevBtn.disabled = idx <= 0;
    nextBtn.disabled = idx < 0 || idx >= floors.length - 1;
  }

  function _renderVentTimerButton(room) {
    var vent = room.ventilation || {};
    var timers = _loadVentTimers();
    var entry = timers[room.id];
    var now = Date.now();
    if (entry && entry.endTs > now) {
      var remSec = Math.ceil((entry.endTs - now) / 1000);
      return '<button type="button" class="hc-timer-btn is-running" data-vent-timer-stop="' + _esc(room.id) + '" title="Lüftungstimer stoppen">⏱️ ' + _formatMMSS(remSec) + '</button>';
    }
    if (entry && entry.endTs <= now) {
      return '<button type="button" class="hc-timer-btn is-done" data-vent-timer-stop="' + _esc(room.id) + '" title="Lüftung beendet — tippen zum Bestätigen">✓ FERTIG</button>';
    }
    if (vent.should_ventilate && vent.duration_min > 0) {
      return '<button type="button" class="hc-timer-btn" data-vent-timer-start="' + _esc(room.id) + '" data-vent-min="' + _esc(vent.duration_min) + '" title="Stoßlüft-Timer starten">⏱️ ' + _esc(vent.duration_min) + 'M START</button>';
    }
    return '';
  }

  function _renderThermostatsHtml(room) {
    var ts = room.thermostats || [];
    if (!ts.length) return '';
    return '<div class="hc-thermostat-list">' + ts.map(function (t) {
      var minT = t.min_temp !== null && t.min_temp !== undefined ? Number(t.min_temp) : 14;
      var maxT = t.max_temp !== null && t.max_temp !== undefined ? Number(t.max_temp) : 26;
      var curSoll = t.target_temperature !== null && t.target_temperature !== undefined ? Number(t.target_temperature) : 20;
      var clamped = Math.max(minT, Math.min(maxT, curSoll));
      var multiName = ts.length > 1 ? t.name : 'SOLL-TEMPERATUR';
      var heatTag = t.is_heating ? ' · 🔥 HEIZT' : '';

      return '<div class="hc-thermostat-row" data-climate="' + _esc(t.entity_id) + '">' +
        '<div class="hc-thermostat-top">' +
          '<span class="hc-thermostat-name">' + _esc(multiName) + _esc(heatTag) + '</span>' +
          '<div class="hc-thermostat-controls">' +
            '<button type="button" class="hc-step-btn" data-step-eid="' + _esc(t.entity_id) + '" data-step-delta="-0.5" aria-label="Solltemperatur verringern">−</button>' +
            '<button type="button" class="hc-soll-badge" data-open-dial="' + _esc(t.entity_id) + '" title="Präzisions-Drehregler öffnen">' +
              '<span class="hc-soll-lbl">SOLL</span>' +
              '<span class="hc-soll-val" id="hcSollVal-' + _esc(t.entity_id) + '">' + _fmtNum(clamped, 1) + ' °C</span>' +
            '</button>' +
            '<button type="button" class="hc-step-btn" data-step-eid="' + _esc(t.entity_id) + '" data-step-delta="0.5" aria-label="Solltemperatur erhöhen">+</button>' +
            '<button type="button" class="hc-dial-open-btn" data-open-dial="' + _esc(t.entity_id) + '" title="Drehregler &amp; Presets">🎛️</button>' +
          '</div>' +
        '</div>' +
        '<input type="range" class="hc-temp-slider" data-slider-eid="' + _esc(t.entity_id) + '" min="' + minT + '" max="' + maxT + '" step="0.5" value="' + clamped + '" aria-label="' + _esc(t.name) + ' Sollwert">' +
      '</div>';
    }).join('') + '</div>';
  }

  function _renderLightsHtml(room) {
    var lights = room.lights || [];
    if (!lights.length) return '';
    var onCount = lights.filter(function (l) { return l.on; }).length;
    var allEids = lights.map(function (l) { return l.entity_id; }).join(',');

    var batchHtml = lights.length > 1
      ? '<div class="hc-lights-batch">' +
          '<button type="button" class="hc-mini-btn" data-batch-lights="' + _esc(allEids) + '" data-batch-action="on">ALLE AN</button>' +
          '<button type="button" class="hc-mini-btn" data-batch-lights="' + _esc(allEids) + '" data-batch-action="off">ALLE AUS</button>' +
        '</div>'
      : '';

    var tilesHtml = lights.map(function (l) {
      var stateTxt = l.available ? (l.on ? (l.has_brightness && l.brightness_pct !== null ? l.brightness_pct + '%' : 'AN') : 'AUS') : 'N/A';
      var dimmerHtml = l.has_brightness
        ? '<input type="range" class="hc-light-dimmer" data-dim-eid="' + _esc(l.entity_id) + '" min="5" max="100" step="5" value="' + (l.on ? (l.brightness_pct || 100) : 0) + '" aria-label="' + _esc(l.name) + ' Helligkeit">'
        : '';

      return '<div class="hc-light-tile' + (l.on ? ' is-on' : '') + '" data-light-tile="' + _esc(l.entity_id) + '">' +
        '<button type="button" class="hc-light-toggle-btn" data-toggle-light="' + _esc(l.entity_id) + '" aria-pressed="' + (l.on ? 'true' : 'false') + '">' +
          '<span class="hc-light-bulb">💡</span>' +
          '<span class="hc-light-name" title="' + _esc(l.name) + '">' + _esc(l.name) + '</span>' +
          '<span class="hc-light-state">' + _esc(stateTxt) + '</span>' +
        '</button>' +
        dimmerHtml +
      '</div>';
    }).join('');

    return '<div class="hc-lights-box">' +
      '<div class="hc-lights-head">' +
        '<span class="hc-lights-title">💡 LICHTER (' + onCount + ' / ' + lights.length + ' AN)</span>' +
        batchHtml +
      '</div>' +
      '<div class="hc-lights-grid">' + tilesHtml + '</div>' +
    '</div>';
  }

  function _renderRoomCard(room) {
    var vent = room.ventilation || {};
    var vStatus = vent.status || 'no_sensor';
    var cardCls = 'hc-room-card';
    if (vStatus === 'urgent') cardCls += ' is-vent-urgent';
    else if (vStatus === 'recommended') cardCls += ' is-vent-recommended';
    else if (vStatus === 'airing') cardCls += ' is-vent-airing';

    var areaStr = room.area !== null && room.area !== undefined ? _fmtNum(room.area, 1) + ' m²' : '';
    var heatBadge = room.is_heating ? '<span class="hc-heat-badge">🔥 HEIZT</span>' : '';
    var winBadge = room.window_open ? '<span class="hc-window-badge">🪟 FENSTER OFFEN</span>' : '';
    var ventBadge = '<span class="hc-vent-badge status-' + _esc(vStatus) + '">' + _esc(vent.label || 'OK') + '</span>';
    var timerBtn = _renderVentTimerButton(room);

    var hasTemp = room.current_temperature !== null && room.current_temperature !== undefined;
    var hasHum = room.humidity !== null && room.humidity !== undefined;

    var humColor = 'var(--hc-ok)';
    if (hasHum) {
      if (vStatus === 'urgent') humColor = 'var(--hc-urgent)';
      else if (vStatus === 'recommended') humColor = 'var(--hc-warn)';
      else if (vStatus === 'dry') humColor = 'var(--hc-dry)';
    }
    var humPct = hasHum ? Math.max(0, Math.min(100, Number(room.humidity))) : 0;

    var metricsHtml = '';
    if (hasTemp || hasHum) {
      var tempSub = room.target_temperature !== null && room.target_temperature !== undefined
        ? 'Soll: ' + _fmtNum(room.target_temperature, 1) + ' °C'
        : 'Raumsensor';
      var humSub = vent.dew_point_c !== null && vent.dew_point_c !== undefined
        ? 'Taupunkt: ' + _fmtNum(vent.dew_point_c, 1) + ' °C'
        : (hasHum ? 'Raumfeuchte' : 'Kein Feuchtesensor');

      metricsHtml = '<div class="hc-metrics-row">' +
        '<div class="hc-metric-box">' +
          '<div class="hc-metric-lbl"><span>🌡️ IST-TEMP</span></div>' +
          '<div class="hc-metric-val">' + (hasTemp ? _fmtNum(room.current_temperature, 1) + ' °C' : '-- °C') + '</div>' +
          '<div class="hc-metric-sub">' + _esc(tempSub) + '</div>' +
        '</div>' +
        '<div class="hc-metric-box">' +
          '<div class="hc-metric-lbl"><span>💧 FEUCHTE</span></div>' +
          '<div class="hc-metric-val" style="color:' + (hasHum ? humColor : 'var(--hc-muted)') + ';">' + (hasHum ? _fmtNum(room.humidity, 0) + ' %' : '-- %') + '</div>' +
          '<div class="hc-hum-bar-track"><div class="hc-hum-bar-fill" style="width:' + humPct + '%; background:' + humColor + ';"></div></div>' +
          '<div class="hc-metric-sub">' + _esc(humSub) + '</div>' +
        '</div>' +
      '</div>';
    }

    var reasonHtml = (vent.reason && vStatus !== 'no_sensor')
      ? '<div class="hc-vent-reason">' + _esc(vent.reason) + '</div>'
      : '';

    var chartHtml = (hasTemp || hasHum)
      ? '<div class="hc-chart-box">' +
          '<div class="hc-chart-head">' +
            '<span class="hc-chart-title">📈 VERLAUF (' + hcHours + 'H · IST / SOLL / %)</span>' +
            '<button type="button" class="hc-chart-expand-btn" data-expand-room="' + _esc(room.id) + '" title="Detailansicht öffnen">⤢</button>' +
          '</div>' +
          '<div class="hc-chart-canvas-wrap"><canvas id="hcRoomChart-' + _esc(room.id) + '"></canvas></div>' +
        '</div>'
      : '';

    return '<article class="' + cardCls + '" id="hcRoomCard-' + _esc(room.id) + '" data-room-id="' + _esc(room.id) + '">' +
      '<div class="hc-room-head">' +
        '<div class="hc-room-name-wrap">' +
          '<div class="hc-room-name">' + _esc(room.name) + '</div>' +
          '<div class="hc-room-meta">' +
            (areaStr ? '<span>' + _esc(areaStr) + '</span>' : '') +
            heatBadge +
            winBadge +
          '</div>' +
        '</div>' +
        '<div class="hc-vent-controls">' +
          ventBadge +
          timerBtn +
        '</div>' +
      '</div>' +
      metricsHtml +
      reasonHtml +
      _renderThermostatsHtml(room) +
      chartHtml +
      _renderLightsHtml(room) +
    '</article>';
  }

  function _renderFloors() {
    var viewport = document.getElementById('hcFloorViewport');
    var track = document.getElementById('hcFloorTrack');
    if (!viewport || !track || !hcOverview) return;

    _destroyRoomCharts();
    var floors = hcOverview.floors || [];
    viewport.classList.toggle('is-all-mode', hcActiveFloor === 'all');

    var slidesHtml = floors.map(function (fl) {
      var activeRooms = (fl.rooms || []).filter(function (r) { return r.has_devices; });
      if (!activeRooms.length) {
        activeRooms = (fl.rooms || []).filter(function (r) { return r.assignable; });
      }
      var allFloorLightIds = [];
      activeRooms.forEach(function (r) {
        (r.lights || []).forEach(function (l) {
          if (l.on) allFloorLightIds.push(l.entity_id);
        });
      });

      var floorLightsOffBtn = allFloorLightIds.length > 0
        ? '<button type="button" class="hc-floor-lights-off-btn" data-batch-lights="' + _esc(allFloorLightIds.join(',')) + '" data-batch-action="off">💡 ETAGE LICHT AUS (' + allFloorLightIds.length + ')</button>'
        : '';

      var metricsParts = [];
      if (fl.avg_temp !== null && fl.avg_temp !== undefined) metricsParts.push('Ø ' + _fmtNum(fl.avg_temp, 1) + ' °C');
      if (fl.avg_humidity !== null && fl.avg_humidity !== undefined) metricsParts.push('Ø ' + _fmtNum(fl.avg_humidity, 0) + ' %');

      var cardsHtml = activeRooms.length
        ? activeRooms.map(_renderRoomCard).join('')
        : '<div class="hc-loading-card">Keine Geräte auf dieser Etage zugeordnet.</div>';

      return '<section class="hc-floor-slide" data-floor-slide="' + _esc(fl.id) + '">' +
        '<div class="hc-floor-slide-head">' +
          '<div class="hc-floor-slide-title"><span>' + _esc(fl.short) + '</span><span>·</span><span>' + _esc(fl.name) + '</span></div>' +
          '<div class="hc-floor-slide-metrics">' +
            (metricsParts.length ? '<span>' + _esc(metricsParts.join(' · ')) + '</span>' : '') +
            floorLightsOffBtn +
          '</div>' +
        '</div>' +
        '<div class="hc-room-grid">' + cardsHtml + '</div>' +
      '</section>';
    }).join('');

    track.innerHTML = slidesHtml;
    _scrollToActiveFloor(false);
    _renderAllRoomCharts();
  }

  function _syncViewportHeight() {
    var viewport = document.getElementById('hcFloorViewport');
    if (!viewport) return;
    if (hcActiveFloor === 'all') {
      viewport.style.height = '';
      return;
    }
    var slideEl = viewport.querySelector('.hc-floor-slide[data-floor-slide="' + hcActiveFloor + '"]');
    if (slideEl && slideEl.offsetHeight > 0) {
      viewport.style.height = slideEl.offsetHeight + 'px';
    }
  }

  function _scrollToActiveFloor(smooth) {
    var viewport = document.getElementById('hcFloorViewport');
    if (!viewport || hcActiveFloor === 'all' || !hcOverview) {
      _syncViewportHeight();
      return;
    }
    var slideEl = viewport.querySelector('.hc-floor-slide[data-floor-slide="' + hcActiveFloor + '"]');
    var floors = hcOverview.floors || [];
    var idx = floors.findIndex(function (f) { return f.id === hcActiveFloor; });
    if (idx < 0) idx = 0;
    var targetLeft = slideEl ? slideEl.offsetLeft : (idx * viewport.clientWidth);
    viewport.scrollTo({ left: targetLeft, behavior: smooth ? 'smooth' : 'auto' });
    _syncViewportHeight();
  }

  function _renderUnassigned() {
    var wrap = document.getElementById('hcUnassignedWrap');
    var countEl = document.getElementById('hcUnassignedCount');
    var body = document.getElementById('hcUnassignedBody');
    if (!wrap || !hcOverview) return;

    var uLights = hcOverview.unassigned_lights || [];
    var uClimates = hcOverview.unassigned_climates || [];
    var total = uLights.length + uClimates.length;

    if (total === 0) {
      wrap.style.display = 'none';
      return;
    }

    wrap.style.display = 'block';
    if (countEl) countEl.textContent = String(total);

    var roomOpts = '<option value="">Raum zuordnen…</option>';
    (hcOverview.floors || []).forEach(function (fl) {
      var assignable = (fl.rooms || []).filter(function (r) { return r.assignable; });
      if (!assignable.length) return;
      roomOpts += '<optgroup label="' + _esc(fl.short + ' · ' + fl.name) + '">';
      assignable.forEach(function (r) {
        roomOpts += '<option value="' + _esc(r.id) + '">' + _esc(r.name) + '</option>';
      });
      roomOpts += '</optgroup>';
    });

    if (body) {
      var html = '';
      uLights.forEach(function (l) {
        html += '<div class="hc-unassigned-item">' +
          '<button type="button" class="hc-light-toggle-btn" data-toggle-light="' + _esc(l.entity_id) + '">' +
            '<span class="hc-light-bulb">💡</span>' +
            '<span class="hc-light-name">' + _esc(l.name) + '</span>' +
            '<span class="hc-light-state">' + (l.on ? 'AN' : 'AUS') + '</span>' +
          '</button>' +
          '<select class="hc-assign-select" data-quick-assign="' + _esc(l.device_id) + '">' + roomOpts + '</select>' +
        '</div>';
      });
      uClimates.forEach(function (c) {
        html += '<div class="hc-unassigned-item">' +
          '<div style="display:flex; justify-content:space-between; font-family:var(--mono-family); font-size:0.8rem; font-weight:700;">' +
            '<span>🌡️ ' + _esc(c.name) + '</span>' +
            '<span>' + _fmtNum(c.current_temperature, 1) + ' °C</span>' +
          '</div>' +
          '<select class="hc-assign-select" data-quick-assign="' + _esc(c.entity_id.split('.')[1]) + '">' + roomOpts + '</select>' +
        '</div>';
      });
      body.innerHTML = html;
      body.style.display = hcUnassignedExpanded ? 'grid' : 'none';
    }
  }

  function _renderAllRoomCharts() {
    if (!hcHistory || !hcHistory.rooms || typeof Chart === 'undefined') return;
    var pal = _getThemePalette();
    var labels = hcHistory.labels || [];

    Object.keys(hcHistory.rooms).forEach(function (roomId) {
      var canvas = document.getElementById('hcRoomChart-' + roomId);
      if (!canvas) return;
      var existing = Chart.getChart(canvas);
      if (existing) {
        try { existing.destroy(); } catch (_) {}
      }
      var series = hcHistory.rooms[roomId] || {};
      var ist = series.temp_ist || [];
      var soll = series.temp_soll || [];
      var hum = series.humidity || [];

      var hasIst = ist.some(function (v) { return v !== null && v !== undefined; });
      var hasSoll = soll.some(function (v) { return v !== null && v !== undefined; });
      var hasHum = hum.some(function (v) { return v !== null && v !== undefined; });

      var datasets = [];
      if (hasIst) {
        datasets.push({
          label: 'Ist °C',
          data: ist,
          yAxisID: 'yTemp',
          borderColor: pal.ist,
          backgroundColor: pal.ist,
          borderWidth: 2.2,
          pointRadius: 1.5,
          pointHoverRadius: 4,
          tension: 0.28,
          fill: false,
          spanGaps: true
        });
      }
      if (hasSoll) {
        datasets.push({
          label: 'Soll °C',
          data: soll,
          yAxisID: 'yTemp',
          borderColor: pal.soll,
          backgroundColor: pal.soll,
          borderWidth: 1.8,
          borderDash: [5, 4],
          pointRadius: 0,
          pointHoverRadius: 3,
          tension: 0.1,
          fill: false,
          spanGaps: true
        });
      }
      if (hasHum) {
        datasets.push({
          label: 'Feuchte %',
          data: hum,
          yAxisID: 'yHum',
          borderColor: pal.hum,
          backgroundColor: pal.humFill,
          borderWidth: 1.5,
          pointRadius: 0,
          pointHoverRadius: 3,
          tension: 0.3,
          fill: true,
          spanGaps: true
        });
      }

      var tempVals = ist.concat(soll).filter(function (v) { return v !== null && v !== undefined && !Number.isNaN(Number(v)); }).map(Number);
      var tMin = tempVals.length ? Math.floor(Math.min.apply(null, tempVals) - 1.5) : 14;
      var tMax = tempVals.length ? Math.ceil(Math.max.apply(null, tempVals) + 1.5) : 26;
      if (tMax - tMin < 4) { tMin -= 1; tMax += 1; }

      hcCharts[roomId] = new Chart(canvas, {
        type: 'line',
        data: { labels: labels, datasets: datasets },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 150 },
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: {
              display: true,
              position: 'top',
              align: 'end',
              labels: {
                color: pal.text,
                boxWidth: 14,
                boxHeight: 3,
                padding: 7,
                font: { family: 'Share Tech Mono, monospace', size: 10 }
              }
            },
            tooltip: {
              callbacks: {
                label: function (ctx) {
                  var v = ctx.parsed && ctx.parsed.y;
                  if (v === null || v === undefined || Number.isNaN(v)) return ctx.dataset.label + ': --';
                  var unit = ctx.dataset.yAxisID === 'yHum' ? ' %' : ' °C';
                  return ctx.dataset.label + ': ' + _fmtNum(v, ctx.dataset.yAxisID === 'yHum' ? 0 : 1) + unit;
                }
              }
            }
          },
          scales: {
            x: {
              ticks: { color: pal.tick, autoSkip: true, maxTicksLimit: 6, font: { family: 'Share Tech Mono, monospace', size: 9 } },
              grid: { color: pal.grid }
            },
            yTemp: {
              type: 'linear',
              position: 'left',
              display: hasIst || hasSoll,
              min: tMin,
              max: tMax,
              ticks: {
                color: pal.tick,
                maxTicksLimit: 5,
                font: { family: 'Share Tech Mono, monospace', size: 9 },
                callback: function (val) { return val + '°'; }
              },
              grid: { color: pal.grid }
            },
            yHum: {
              type: 'linear',
              position: 'right',
              display: hasHum,
              min: 20,
              max: 90,
              ticks: {
                color: pal.hum,
                maxTicksLimit: 4,
                font: { family: 'Share Tech Mono, monospace', size: 9 },
                callback: function (val) { return val + '%'; }
              },
              grid: { drawOnChartArea: false }
            }
          }
        }
      });
    });
  }

  async function loadCockpitOverview(force) {
    if (!document.getElementById('livingCockpit')) return;
    if (hcIsInteracting && !force) return;
    try {
      var resp = await fetch('/api/house/climate-overview', { credentials: 'same-origin' });
      if (!resp.ok) return;
      var data = await resp.json();
      if (!data || !data.ok) return;
      hcOverview = data;

      var floors = hcOverview.floors || [];
      if (hcActiveFloor !== 'all' && !floors.some(function (f) { return f.id === hcActiveFloor; })) {
        hcActiveFloor = floors[0] ? floors[0].id : 'eg';
      }

      _renderHeaderAndSummary();
      _renderFloorTabs();
      _renderFloors();
      _renderUnassigned();

      if (hcDetailRoomId && document.getElementById('hcDetailModal').style.display !== 'none') {
        _populateDetailModal(hcDetailRoomId);
      }
    } catch (err) {
      console.warn('loadCockpitOverview error:', err);
    }
  }

  async function loadCockpitHistory(hours) {
    if (!document.getElementById('livingCockpit')) return;
    var h = parseInt(hours || hcHours || 24, 10);
    hcHours = Number.isNaN(h) ? 24 : Math.max(1, Math.min(72, h));

    document.querySelectorAll('.hc-range-btn').forEach(function (btn) {
      btn.classList.toggle('active', Number(btn.dataset.hours) === hcHours);
    });

    try {
      var resp = await fetch('/api/house/climate-history?hours=' + encodeURIComponent(hcHours), { credentials: 'same-origin' });
      if (!resp.ok) return;
      hcHistory = await resp.json();
      if (typeof window.ensureChart === 'function') {
        window.ensureChart(_renderAllRoomCharts);
      } else {
        _renderAllRoomCharts();
      }
      if (hcDetailRoomId && document.getElementById('hcDetailModal').style.display !== 'none') {
        _populateDetailModal(hcDetailRoomId);
      }
    } catch (err) {
      console.warn('loadCockpitHistory error:', err);
    }
  }

  function _showUndoToast(entityId, roomName, newTemp, prevTemp) {
    if (hcUndoTimer) clearTimeout(hcUndoTimer);
    hcUndoState = { entityId: entityId, prevTemp: prevTemp };
    var toast = document.getElementById('hcUndoToast');
    var txt = document.getElementById('hcUndoText');
    var btn = document.getElementById('hcUndoBtn');
    if (!toast || !txt || !btn) return;

    txt.textContent = roomName + ' auf ' + _fmtNum(newTemp, 1) + ' °C gesetzt';
    btn.onclick = function () {
      var u = hcUndoState;
      toast.style.display = 'none';
      if (u && u.prevTemp !== null && u.prevTemp !== undefined) {
        _commitSetpoint(u.entityId, u.prevTemp, true);
      }
    };
    toast.style.display = 'flex';
    hcUndoTimer = setTimeout(function () {
      toast.style.display = 'none';
    }, 10000);
  }

  async function _commitSetpoint(entityId, targetTemp, isUndo) {
    var info = _findThermostatById(entityId);
    var prevTemp = info && info.thermostat ? info.thermostat.target_temperature : null;
    var roomName = info && info.room ? info.room.name : entityId;
    var snapped = Math.round(Number(targetTemp) * 2) / 2;

    var sollEl = document.getElementById('hcSollVal-' + entityId);
    if (sollEl) sollEl.textContent = _fmtNum(snapped, 1) + ' °C';

    try {
      var resp = await fetch('/api/house/climate-setpoint', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entity_id: entityId, temperature: snapped })
      });
      var data = await resp.json().catch(function () { return {}; });
      if (!resp.ok || !data.success) {
        throw new Error(data.error || ('HTTP ' + resp.status));
      }
      _beep(880, 1320);
      if (!isUndo && prevTemp !== null && prevTemp !== undefined && Math.abs(prevTemp - snapped) >= 0.05) {
        _showUndoToast(entityId, roomName, snapped, prevTemp);
      }
      await loadCockpitOverview(true);
    } catch (err) {
      _beep(300, 150);
      if (sollEl && prevTemp !== null) sollEl.textContent = _fmtNum(prevTemp, 1) + ' °C';
      console.warn('setpoint error:', err);
    }
  }

  async function _toggleOrDimLight(payload) {
    _beep(1100, 1500);
    try {
      var resp = await fetch('/api/house/light', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (resp.ok) {
        await loadCockpitOverview(true);
      }
    } catch (err) {
      console.warn('light control error:', err);
    }
  }

  // Dial Modal Helper
  function _polar(cx, cy, r, deg) {
    var rad = (deg - 90) * Math.PI / 180;
    return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
  }

  function _arcPath(cx, cy, r, startDeg, endDeg) {
    if (endDeg - startDeg <= 0.1) return '';
    var s = _polar(cx, cy, r, startDeg);
    var e = _polar(cx, cy, r, endDeg);
    var large = (endDeg - startDeg) > 180 ? 1 : 0;
    return 'M ' + s.x.toFixed(2) + ' ' + s.y.toFixed(2) + ' A ' + r + ' ' + r + ' 0 ' + large + ' 1 ' + e.x.toFixed(2) + ' ' + e.y.toFixed(2);
  }

  function _tempToDeg(val) {
    var min = hcModalDialState.min;
    var max = hcModalDialState.max;
    var c = Math.max(min, Math.min(max, Number(val)));
    return DIAL_START_DEG + ((c - min) / (max - min)) * DIAL_SPAN_DEG;
  }

  function _svgEl(tag, attrs) {
    var el = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, String(attrs[k])); });
    return el;
  }

  function _renderModalDialSvg() {
    var dial = document.getElementById('hcModalDial');
    if (!dial) return;
    var svg = dial.querySelector('svg');
    if (!svg) return;
    svg.innerHTML = '';

    var min = hcModalDialState.min;
    var max = hcModalDialState.max;
    for (var t = min; t <= max; t += 1) {
      var d = _tempToDeg(t);
      var p1 = _polar(DIAL_CX, DIAL_CY, 88, d);
      var p2 = _polar(DIAL_CX, DIAL_CY, 96, d);
      svg.appendChild(_svgEl('line', {
        x1: p1.x.toFixed(2), y1: p1.y.toFixed(2), x2: p2.x.toFixed(2), y2: p2.y.toFixed(2),
        stroke: '#9fb0c7', 'stroke-width': '2', 'stroke-linecap': 'round', class: 'heating-dial-tick'
      }));
      if (Math.round(t) % 2 === 0) {
        var pl = _polar(DIAL_CX, DIAL_CY, 56, d);
        var txt = _svgEl('text', {
          x: pl.x.toFixed(2), y: pl.y.toFixed(2), fill: '#e8eef7',
          'font-family': 'Share Tech Mono, monospace', 'font-size': '13', 'font-weight': '600',
          'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'heating-dial-scale-num'
        });
        txt.textContent = String(Math.round(t));
        svg.appendChild(txt);
      }
    }

    svg.appendChild(_svgEl('path', {
      d: _arcPath(DIAL_CX, DIAL_CY, DIAL_R, DIAL_START_DEG, DIAL_START_DEG + DIAL_SPAN_DEG),
      fill: 'none', stroke: '#2b3446', 'stroke-width': '16', 'stroke-linecap': 'round', class: 'heating-dial-track'
    }));

    var arcEl = _svgEl('path', {
      id: 'hcModalDialArc', d: '', fill: 'none', stroke: '#ffcc66',
      'stroke-width': '16', 'stroke-linecap': 'round', class: 'heating-dial-arc'
    });
    svg.appendChild(arcEl);

    var dotEl = _svgEl('circle', {
      id: 'hcModalDialCurDot', cx: DIAL_CX, cy: DIAL_CY - DIAL_R, r: '3.8',
      fill: '#60a5fa', stroke: '#0b0f14', 'stroke-width': '1.5', visibility: 'hidden', class: 'heating-dial-current-dot'
    });
    svg.appendChild(dotEl);

    var lbl = _svgEl('text', {
      x: DIAL_CX, y: '72', fill: '#9fb0c7', 'font-family': 'Share Tech Mono, monospace',
      'font-size': '11', 'font-weight': '600', 'text-anchor': 'middle', class: 'heating-dial-sub'
    });
    lbl.textContent = 'SOLL';
    svg.appendChild(lbl);

    var valTxt = _svgEl('text', {
      id: 'hcModalDialValTxt', x: DIAL_CX, y: '103', fill: '#ffd88a',
      'font-family': 'Share Tech Mono, monospace', 'font-size': '34', 'font-weight': '700',
      'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'heating-dial-value'
    });
    valTxt.textContent = '20,0';
    svg.appendChild(valTxt);

    var unitTxt = _svgEl('text', {
      x: DIAL_CX, y: '129', fill: '#c9d3e3', 'font-family': 'Share Tech Mono, monospace',
      'font-size': '14', 'font-weight': '600', 'text-anchor': 'middle', class: 'heating-dial-unit'
    });
    unitTxt.textContent = '°C';
    svg.appendChild(unitTxt);

    var ptr = _svgEl('g', { id: 'hcModalDialPtr', transform: 'rotate(0 100 100)' });
    ptr.appendChild(_svgEl('circle', {
      cx: DIAL_CX, cy: DIAL_CY - DIAL_R, r: '10', fill: '#ffb45c',
      stroke: '#0b0f14', 'stroke-width': '2', class: 'heating-dial-knob'
    }));
    svg.appendChild(ptr);

    _bindModalDialEvents(dial);
  }

  function _updateModalDialVisual(val) {
    var snapped = Math.max(hcModalDialState.min, Math.min(hcModalDialState.max, Math.round(Number(val) * 2) / 2));
    hcModalDialState.current = snapped;
    var deg = _tempToDeg(snapped);
    var arcEl = document.getElementById('hcModalDialArc');
    var ptrEl = document.getElementById('hcModalDialPtr');
    var valEl = document.getElementById('hcModalDialValTxt');
    var curDot = document.getElementById('hcModalDialCurDot');
    if (arcEl) arcEl.setAttribute('d', _arcPath(DIAL_CX, DIAL_CY, DIAL_R, DIAL_START_DEG, deg));
    if (ptrEl) ptrEl.setAttribute('transform', 'rotate(' + deg.toFixed(2) + ' ' + DIAL_CX + ' ' + DIAL_CY + ')');
    if (valEl) valEl.textContent = _fmtNum(snapped, 1);
    if (curDot && hcModalDialState.currentTemp !== null && hcModalDialState.currentTemp !== undefined) {
      var p = _polar(DIAL_CX, DIAL_CY, DIAL_R, _tempToDeg(hcModalDialState.currentTemp));
      curDot.setAttribute('cx', p.x.toFixed(2));
      curDot.setAttribute('cy', p.y.toFixed(2));
      curDot.setAttribute('visibility', 'visible');
    }
  }

  function _bindModalDialEvents(dial) {
    if (hcModalDialState.bound) return;
    hcModalDialState.bound = true;

    function ptrAngle(cx, cy) {
      var rect = dial.getBoundingClientRect();
      var dx = cx - (rect.left + rect.width / 2);
      var dy = cy - (rect.top + rect.height / 2);
      return { angle: Math.atan2(dy, dx) * 180 / Math.PI, dist: Math.hypot(dx, dy) };
    }
    function normDelta(d) {
      return ((d + 180) % 360 + 360) % 360 - 180;
    }

    dial.addEventListener('pointerdown', function (ev) {
      ev.preventDefault();
      try { dial.setPointerCapture(ev.pointerId); } catch (_) {}
      var p = ptrAngle(ev.clientX, ev.clientY);
      hcModalDialState.isDragging = true;
      hcModalDialState.startAngle = p.angle;
      hcModalDialState.lastAngle = p.angle;
      hcModalDialState.dragDelta = 0;
      hcModalDialState.startValue = hcModalDialState.current;
      dial.classList.add('is-dragging');
    });

    dial.addEventListener('pointermove', function (ev) {
      if (!hcModalDialState.isDragging) return;
      ev.preventDefault();
      var p = ptrAngle(ev.clientX, ev.clientY);
      if (p.dist < 6) return;
      hcModalDialState.dragDelta += normDelta(p.angle - hcModalDialState.lastAngle);
      hcModalDialState.lastAngle = p.angle;
      var range = hcModalDialState.max - hcModalDialState.min;
      var raw = hcModalDialState.startValue + (hcModalDialState.dragDelta / DIAL_SPAN_DEG) * range;
      _updateModalDialVisual(raw);
    });

    function finish(ev) {
      if (!hcModalDialState.isDragging) return;
      hcModalDialState.isDragging = false;
      dial.classList.remove('is-dragging');
      try { dial.releasePointerCapture(ev.pointerId); } catch (_) {}
      if (hcModalDialState.entityId && Math.abs(hcModalDialState.current - hcModalDialState.startValue) >= 0.01) {
        _commitSetpoint(hcModalDialState.entityId, hcModalDialState.current, false);
      }
    }
    dial.addEventListener('pointerup', finish);
    dial.addEventListener('pointercancel', finish);

    dial.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var dir = ev.deltaY < 0 ? 1 : -1;
      _updateModalDialVisual(hcModalDialState.current + dir * 0.5);
      clearTimeout(dial._wheelT);
      dial._wheelT = setTimeout(function () {
        if (hcModalDialState.entityId) {
          _commitSetpoint(hcModalDialState.entityId, hcModalDialState.current, false);
        }
      }, 350);
    }, { passive: false });
  }

  window.openCockpitDialModal = function (entityId) {
    var info = _findThermostatById(entityId);
    if (!info) return;
    var t = info.thermostat;
    var r = info.room;
    hcModalDialState.entityId = entityId;
    hcModalDialState.roomName = r.name;
    hcModalDialState.min = Number(t.min_temp || 14);
    hcModalDialState.max = Number(t.max_temp || 26);
    hcModalDialState.committed = Number(t.target_temperature || 20);
    hcModalDialState.currentTemp = t.current_temperature;

    var titleEl = document.getElementById('hcDialModalTitle');
    var subEl = document.getElementById('hcDialModalSub');
    if (titleEl) titleEl.textContent = r.name + (r.thermostats.length > 1 ? ' · ' + t.name : '');
    if (subEl) subEl.textContent = 'IST: ' + _fmtNum(t.current_temperature, 1) + ' °C · ' + (t.is_heating ? 'Heizt aktiv' : 'Idle');

    _renderModalDialSvg();
    _updateModalDialVisual(hcModalDialState.committed);
    document.getElementById('hcDialModal').style.display = 'flex';
    _beep(980, 1420);
  };

  window.closeCockpitDialModal = function () {
    var m = document.getElementById('hcDialModal');
    if (m) m.style.display = 'none';
  };

  window.applyCockpitDialPreset = function (temp) {
    _updateModalDialVisual(temp);
    if (hcModalDialState.entityId) {
      _commitSetpoint(hcModalDialState.entityId, temp, false);
    }
  };

  function _populateDetailModal(roomId) {
    var room = _findRoomById(roomId);
    if (!room) return;
    hcDetailRoomId = roomId;

    var titleEl = document.getElementById('hcDetailModalTitle');
    var subEl = document.getElementById('hcDetailModalSub');
    var statsEl = document.getElementById('hcDetailStatsRow');
    var physEl = document.getElementById('hcDetailPhysicsBox');
    var vent = room.ventilation || {};

    if (titleEl) titleEl.textContent = room.name;
    if (subEl) subEl.textContent = (room.level_short || '') + (room.area ? ' · ' + _fmtNum(room.area, 1) + ' m²' : '') + ' · ' + (vent.label || '');

    if (statsEl) {
      statsEl.innerHTML =
        '<div class="hc-metric-box"><div class="hc-metric-lbl">IST-TEMP</div><div class="hc-metric-val">' + _fmtNum(room.current_temperature, 1) + ' °C</div></div>' +
        '<div class="hc-metric-box"><div class="hc-metric-lbl">SOLL-TEMP</div><div class="hc-metric-val">' + _fmtNum(room.target_temperature, 1) + ' °C</div></div>' +
        '<div class="hc-metric-box"><div class="hc-metric-lbl">LUFTFEUCHTE</div><div class="hc-metric-val">' + _fmtNum(room.humidity, 0) + ' %</div></div>' +
        '<div class="hc-metric-box"><div class="hc-metric-lbl">TAUPUNKT</div><div class="hc-metric-val">' + _fmtNum(vent.dew_point_c, 1) + ' °C</div></div>';
    }

    if (physEl) {
      var ahIn = vent.abs_humidity_g_m3 !== null && vent.abs_humidity_g_m3 !== undefined ? _fmtNum(vent.abs_humidity_g_m3, 1) + ' g/m³' : '--';
      var ahOut = vent.abs_humidity_out_g_m3 !== null && vent.abs_humidity_out_g_m3 !== undefined ? _fmtNum(vent.abs_humidity_out_g_m3, 1) + ' g/m³' : '--';
      physEl.innerHTML =
        '<div><strong>Lüftungs-Analyse:</strong> ' + _esc(vent.reason || 'Keine Daten') + '</div>' +
        '<div><strong>Absolute Feuchte:</strong> Innen ' + _esc(ahIn) + ' · Außen ' + _esc(ahOut) + ' · Schimmelrisiko: <strong>' + _esc(String(vent.mold_risk || 'unknown').toUpperCase()) + '</strong></div>';
    }

    var canvas = document.getElementById('hcDetailChartCanvas');
    if (canvas && hcHistory && hcHistory.rooms && hcHistory.rooms[roomId] && typeof Chart !== 'undefined') {
      if (hcDetailChart) {
        try { hcDetailChart.destroy(); } catch (_) {}
      }
      var pal = _getThemePalette();
      var s = hcHistory.rooms[roomId];
      hcDetailChart = new Chart(canvas, {
        type: 'line',
        data: {
          labels: hcHistory.labels || [],
          datasets: [
            { label: 'Ist °C', data: s.temp_ist || [], yAxisID: 'yTemp', borderColor: pal.ist, backgroundColor: pal.ist, borderWidth: 2.5, tension: 0.25, spanGaps: true },
            { label: 'Soll °C', data: s.temp_soll || [], yAxisID: 'yTemp', borderColor: pal.soll, backgroundColor: pal.soll, borderWidth: 2, borderDash: [6, 4], tension: 0.1, spanGaps: true },
            { label: 'Feuchte %', data: s.humidity || [], yAxisID: 'yHum', borderColor: pal.hum, backgroundColor: pal.humFill, borderWidth: 2, fill: true, tension: 0.3, spanGaps: true }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: { legend: { labels: { color: pal.text, boxWidth: 16, boxHeight: 3, font: { family: 'Share Tech Mono, monospace', size: 12 } } } },
          scales: {
            x: { ticks: { color: pal.tick }, grid: { color: pal.grid } },
            yTemp: { type: 'linear', position: 'left', ticks: { color: pal.tick, callback: function (v) { return v + ' °C'; } }, grid: { color: pal.grid } },
            yHum: { type: 'linear', position: 'right', min: 20, max: 95, ticks: { color: pal.hum, callback: function (v) { return v + ' %'; } }, grid: { drawOnChartArea: false } }
          }
        }
      });
    }
  }

  window.openCockpitDetailModal = function (roomId) {
    _populateDetailModal(roomId);
    var m = document.getElementById('hcDetailModal');
    if (m) m.style.display = 'flex';
    _beep(920, 1380);
  };

  window.closeCockpitDetailModal = function () {
    var m = document.getElementById('hcDetailModal');
    if (m) m.style.display = 'none';
    hcDetailRoomId = null;
  };

  window.selectCockpitFloor = function (floorId) {
    if (!floorId) return;
    var prev = hcActiveFloor;
    hcActiveFloor = floorId;
    localStorage.setItem('hc_active_floor', floorId);
    _beep(880, 1200);
    _renderFloorTabs();
    if (prev === 'all' || floorId === 'all') {
      _renderFloors();
    } else {
      _scrollToActiveFloor(true);
    }
  };

  window.stepCockpitFloor = function (delta) {
    var floors = (hcOverview && hcOverview.floors) || [];
    if (!floors.length) return;
    if (hcActiveFloor === 'all') {
      window.selectCockpitFloor(floors[0].id);
      return;
    }
    var idx = floors.findIndex(function (f) { return f.id === hcActiveFloor; });
    var next = Math.max(0, Math.min(floors.length - 1, idx + delta));
    window.selectCockpitFloor(floors[next].id);
  };

  window.setCockpitHistoryHours = function (hours) {
    _beep(900, 1300);
    loadCockpitHistory(hours);
  };

  window.refreshLivingCockpit = function (force) {
    _beep(960, 1440);
    loadCockpitOverview(Boolean(force));
    loadCockpitHistory(hcHours);
  };

  window.toggleCockpitWallMode = function () {
    var on = document.body.classList.toggle('hc-wall-mode');
    localStorage.setItem('hc_wall_mode', on ? '1' : '0');
    var btn = document.getElementById('hcWallModeBtn');
    var lbl = document.getElementById('hcWallModeLabel');
    if (btn) btn.classList.toggle('is-active', on);
    if (lbl) lbl.textContent = on ? 'VOLL-DASHBOARD' : 'WAND-MODUS';
    _beep(on ? 1200 : 800, on ? 1600 : 600);
  };

  window.toggleCockpitUnassigned = function () {
    hcUnassignedExpanded = !hcUnassignedExpanded;
    var body = document.getElementById('hcUnassignedBody');
    var arr = document.getElementById('hcUnassignedArrow');
    if (body) body.style.display = hcUnassignedExpanded ? 'grid' : 'none';
    if (arr) arr.textContent = hcUnassignedExpanded ? '▲' : '▼';
  };

  window.toggleCockpitAllLightsPopover = function () {
    if (!hcOverview) return;
    var sum = hcOverview.summary || {};
    if ((sum.lights_on || 0) === 0) {
      window.selectCockpitFloor('all');
      return;
    }
    var onEids = [];
    (hcOverview.floors || []).forEach(function (fl) {
      (fl.rooms || []).forEach(function (r) {
        (r.lights || []).forEach(function (l) {
          if (l.on) onEids.push(l.entity_id);
        });
      });
    });
    if (onEids.length) {
      _toggleOrDimLight({ entity_ids: onEids, action: 'off' });
    }
  };

  function _bindCockpitEvents() {
    var root = document.getElementById('livingCockpit');
    if (!root || root.dataset.bound === '1') return;
    root.dataset.bound = '1';

    root.addEventListener('click', function (ev) {
      var floorTab = ev.target.closest('.hc-floor-tab[data-floor]');
      if (floorTab) {
        window.selectCockpitFloor(floorTab.dataset.floor);
        return;
      }

      var jumpChip = ev.target.closest('.hc-vent-chip[data-jump-level]');
      if (jumpChip) {
        var lvl = jumpChip.dataset.jumpLevel;
        var rid = jumpChip.dataset.jumpRoom;
        if (lvl) window.selectCockpitFloor(lvl);
        setTimeout(function () {
          var card = document.getElementById('hcRoomCard-' + rid);
          if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            card.classList.add('is-highlighted');
            setTimeout(function () { card.classList.remove('is-highlighted'); }, 2200);
          }
        }, 280);
        return;
      }

      var startTimerBtn = ev.target.closest('[data-vent-timer-start]');
      if (startTimerBtn) {
        var trid = startTimerBtn.dataset.ventTimerStart;
        var mins = parseInt(startTimerBtn.dataset.ventMin || '8', 10);
        var timers = _loadVentTimers();
        timers[trid] = { endTs: Date.now() + mins * 60 * 1000, durationMin: mins };
        _saveVentTimers(timers);
        _beep(1040, 1560);
        _renderFloors();
        return;
      }

      var stopTimerBtn = ev.target.closest('[data-vent-timer-stop]');
      if (stopTimerBtn) {
        var srid = stopTimerBtn.dataset.ventTimerStop;
        var timers2 = _loadVentTimers();
        delete timers2[srid];
        _saveVentTimers(timers2);
        _beep(660, 440);
        _renderFloors();
        return;
      }

      var stepBtn = ev.target.closest('[data-step-eid]');
      if (stepBtn) {
        var eid = stepBtn.dataset.stepEid;
        var delta = parseFloat(stepBtn.dataset.stepDelta || '0');
        var info = _findThermostatById(eid);
        if (info && info.thermostat) {
          var base = Number(info.thermostat.target_temperature || 20);
          var next = Math.max(Number(info.thermostat.min_temp || 14), Math.min(Number(info.thermostat.max_temp || 26), base + delta));
          _commitSetpoint(eid, next, false);
        }
        return;
      }

      var dialBtn = ev.target.closest('[data-open-dial]');
      if (dialBtn) {
        window.openCockpitDialModal(dialBtn.dataset.openDial);
        return;
      }

      var expBtn = ev.target.closest('[data-expand-room]');
      if (expBtn) {
        window.openCockpitDetailModal(expBtn.dataset.expandRoom);
        return;
      }

      var lightBtn = ev.target.closest('[data-toggle-light]');
      if (lightBtn) {
        _toggleOrDimLight({ entity_id: lightBtn.dataset.toggleLight, action: 'toggle' });
        return;
      }

      var batchBtn = ev.target.closest('[data-batch-lights]');
      if (batchBtn) {
        var eids = String(batchBtn.dataset.batchLights || '').split(',').filter(Boolean);
        var act = batchBtn.dataset.batchAction || 'off';
        if (eids.length) _toggleOrDimLight({ entity_ids: eids, action: act });
        return;
      }
    });

    // Slider & Dimmer: Touch/Pointer isolation so swiping floor doesn't hijack sliders
    root.addEventListener('pointerdown', function (ev) {
      if (ev.target.closest('input[type="range"], select')) {
        ev.stopPropagation();
        hcIsInteracting = true;
      }
    }, true);

    root.addEventListener('pointerup', function () {
      hcIsInteracting = false;
    }, true);

    root.addEventListener('input', function (ev) {
      var tempSlider = ev.target.closest('.hc-temp-slider[data-slider-eid]');
      if (tempSlider) {
        var eid = tempSlider.dataset.sliderEid;
        var valEl = document.getElementById('hcSollVal-' + eid);
        if (valEl) valEl.textContent = _fmtNum(tempSlider.value, 1) + ' °C';
        return;
      }
      var dimmer = ev.target.closest('.hc-light-dimmer[data-dim-eid]');
      if (dimmer) {
        var tile = dimmer.closest('.hc-light-tile');
        var st = tile ? tile.querySelector('.hc-light-state') : null;
        if (st) st.textContent = dimmer.value + '%';
      }
    });

    root.addEventListener('change', function (ev) {
      hcIsInteracting = false;
      var tempSlider = ev.target.closest('.hc-temp-slider[data-slider-eid]');
      if (tempSlider) {
        _commitSetpoint(tempSlider.dataset.sliderEid, tempSlider.value, false);
        return;
      }
      var dimmer = ev.target.closest('.hc-light-dimmer[data-dim-eid]');
      if (dimmer) {
        _toggleOrDimLight({ entity_id: dimmer.dataset.dimEid, brightness_pct: Number(dimmer.value) });
        return;
      }
      var assignSel = ev.target.closest('.hc-assign-select[data-quick-assign]');
      if (assignSel && assignSel.value) {
        var devId = assignSel.dataset.quickAssign;
        var roomId = assignSel.value;
        fetch('/api/house/assign', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device_id: devId, room: roomId })
        }).then(function () {
          _beep(1020, 1540);
          loadCockpitOverview(true);
        }).catch(function () {});
      }
    });

    // Horizontal Scroll-Snap Floor Sync (bei Touch-Swipe)
    var viewport = document.getElementById('hcFloorViewport');
    if (viewport) {
      viewport.addEventListener('scroll', function () {
        if (hcActiveFloor === 'all' || !hcOverview || !viewport.clientWidth) return;
        clearTimeout(hcScrollSyncTimer);
        hcScrollSyncTimer = setTimeout(function () {
          var floors = hcOverview.floors || [];
          var idx = Math.round(viewport.scrollLeft / viewport.clientWidth);
          if (floors[idx] && floors[idx].id !== hcActiveFloor) {
            hcActiveFloor = floors[idx].id;
            localStorage.setItem('hc_active_floor', hcActiveFloor);
            _renderFloorTabs();
            _syncViewportHeight();
          }
        }, 90);
      }, { passive: true });
    }

    // Modal Backdrop Close
    ['hcDialModal', 'hcDetailModal'].forEach(function (id) {
      var m = document.getElementById(id);
      if (m) {
        m.addEventListener('click', function (ev) {
          if (ev.target === m) m.style.display = 'none';
        });
      }
    });
  }

  function _startCockpitTimers() {
    if (!hcOverviewTimer) {
      hcOverviewTimer = setInterval(function () {
        var sysSec = document.getElementById('section-system');
        if (!document.hidden && sysSec && sysSec.classList.contains('active-section')) {
          loadCockpitOverview(false);
        }
      }, 20000);
    }
    if (!hcHistoryTimer) {
      hcHistoryTimer = setInterval(function () {
        var sysSec = document.getElementById('section-system');
        if (!document.hidden && sysSec && sysSec.classList.contains('active-section')) {
          loadCockpitHistory(hcHours);
        }
      }, 180000);
    }
    if (!hcCountdownInterval) {
      hcCountdownInterval = setInterval(function () {
        var timers = _loadVentTimers();
        var keys = Object.keys(timers);
        if (!keys.length) return;
        var now = Date.now();
        keys.forEach(function (rid) {
          var entry = timers[rid];
          var btn = document.querySelector('[data-vent-timer-stop="' + rid + '"]');
          if (!btn) return;
          if (entry.endTs > now) {
            btn.textContent = '⏱️ ' + _formatMMSS(Math.ceil((entry.endTs - now) / 1000));
          } else if (!btn.classList.contains('is-done')) {
            btn.classList.remove('is-running');
            btn.classList.add('is-done');
            btn.textContent = '✓ FERTIG';
            if (typeof window.playLcarsAcknowledge === 'function') window.playLcarsAcknowledge();
          }
        });
      }, 1000);
    }
  }

  function _watchThemeChanges() {
    var obs = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        if (muts[i].attributeName === 'data-theme') {
          _renderAllRoomCharts();
          if (hcDetailRoomId && document.getElementById('hcDetailModal').style.display !== 'none') {
            _populateDetailModal(hcDetailRoomId);
          }
          break;
        }
      }
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  function initLivingCockpit() {
    if (!document.getElementById('livingCockpit')) return;

    // Optional Wall Mode via URL ?wall=1 or localStorage
    var params = new URLSearchParams(window.location.search);
    if (params.get('wall') === '1' || localStorage.getItem('hc_wall_mode') === '1') {
      document.body.classList.add('hc-wall-mode');
      var btn = document.getElementById('hcWallModeBtn');
      var lbl = document.getElementById('hcWallModeLabel');
      if (btn) btn.classList.add('is-active');
      if (lbl) lbl.textContent = 'VOLL-DASHBOARD';
    }

    _bindCockpitEvents();
    _watchThemeChanges();
    _startCockpitTimers();
    loadCockpitOverview(true);
    loadCockpitHistory(hcHours);

    // Bei Rückkehr auf System-Tab (z.B. nach Licht-Zuordnung im Grundriss) direkt aktualisieren
    var origSwitch = window.switchCategory;
    if (typeof origSwitch === 'function' && !origSwitch.__hcWrapped) {
      window.switchCategory = function (catId, skipHistory) {
        var res = origSwitch.apply(this, arguments);
        if (catId === 'system') {
          loadCockpitOverview(true);
        }
        return res;
      };
      window.switchCategory.__hcWrapped = true;
    }

    window.addEventListener('resize', function () {
      if (hcActiveFloor !== 'all') _scrollToActiveFloor(false);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initLivingCockpit);
  } else {
    initLivingCockpit();
  }
})();
