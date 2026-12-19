  var historyChart = null;
  var sysAiTimelineChart = null;
  var hermesChart = null;
  var nineRouterTimelineChart = null;
  var nineRouterModelChart = null;
  var currentNineRouterData = initialStats?.nine_router || null;
  var currentNineRouterOrigin = initialStats?.nine_router_origin || null;
  var currentRoutellm = initialStats?.routellm || null;
  var nrOriginSortField = 'cost';
  var nrOriginSortDir = -1;
  var activeRange = '30m';
  var currentHistorySamples = initialStats?.history_samples || [];
  var visibleDatasets = [true, true, true, false]; // 0: Temp, 1: CPU, 2: Throttle, 3: RAM
  var currentCategory = 'system';
  var categoryHistory = ['system'];
  var categoryHistoryIndex = 0;

  function isUserAllowedSection(secId) {
    if (!currentLcarsUser) return true;
    if (currentLcarsUser.is_super_admin) return true;
    const allowed = currentLcarsUser.allowed_sections || [];
    if (allowed.includes('*') || allowed.includes('all') || allowed.includes(secId)) return true;
    const svcs = currentLcarsUser.allowed_services || [];
    if (svcs.includes('*') || svcs.includes('all') || svcs.includes(secId)) return true;
    return false;
  }

  function navigateCategoryHistory(delta) {
    const targetIndex = categoryHistoryIndex + delta;
    if (targetIndex >= 0 && targetIndex < categoryHistory.length) {
      categoryHistoryIndex = targetIndex;
      const catId = categoryHistory[categoryHistoryIndex];
      switchCategory(catId, true);
      return true;
    }
    return false;
  }
  var lastServicesFingerprint = '';
  var lastNrConnFingerprint = '';
  var lastNrHistoryFingerprint = '';
  var lastNrInstancesFingerprint = '';
  var latestDiscoveredServers = initialStats?.discovered_servers || [];

  // Sound Engine (Web Audio API Synthesizer)
  let audioContext = null;
  let soundEnabled = (localStorage.getItem('lcars-sound') !== 'false');

  function getAudioCtx() {
    if (!audioContext) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        try {
          audioContext = new AudioCtx({ sampleRate: 16000 });
        } catch (e) {
          try {
            audioContext = new AudioCtx();
          } catch (e2) {
            audioContext = null;
          }
        }
      }
    }
    return audioContext;
  }

  function playLcarsBeep(f1 = 880, f2 = 1760) {
    if (!soundEnabled) return;
    try {
      const ctx = getAudioCtx();
      if (!ctx) return;
      if (ctx.state === 'suspended') ctx.resume();

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f1, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(f2, ctx.currentTime + 0.08);

      gain.gain.setValueAtTime(0.04, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.08);
    } catch (e) {
      // Audio optional
    }
  }

  function playLcarsChirp() {
    if (!soundEnabled) return;
    try {
      const ctx = getAudioCtx();
      if (!ctx) return;
      if (ctx.state === 'suspended') ctx.resume();
      const now = ctx.currentTime;
      // Tone 1: E5 (659Hz) -> A5 (880Hz)
      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(659, now);
      osc1.frequency.exponentialRampToValueAtTime(880, now + 0.07);
      gain1.gain.setValueAtTime(0.06, now);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
      osc1.connect(gain1);
      gain1.connect(ctx.destination);
      osc1.start(now);
      osc1.stop(now + 0.08);

      // Tone 2: E6 (1318Hz) -> A6 (1760Hz)
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(1318, now + 0.075);
      osc2.frequency.exponentialRampToValueAtTime(1760, now + 0.16);
      gain2.gain.setValueAtTime(0.07, now + 0.075);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.165);
      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(now + 0.075);
      osc2.stop(now + 0.17);
    } catch(e) {}
  }

  function playLcarsAcknowledge() {
    if (!soundEnabled) return;
    try {
      const ctx = getAudioCtx();
      if (!ctx) return;
      if (ctx.state === 'suspended') ctx.resume();
      const now = ctx.currentTime;
      // Star Trek affirmative chime: Dual-tone B5 (988Hz) + E6 (1318Hz)
      [988, 1318].forEach(freq => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(0.05, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.23);
      });
    } catch(e) {}
  }

  function playLcarsError() {
    if (!soundEnabled) return;
    try {
      const ctx = getAudioCtx();
      if (!ctx) return;
      if (ctx.state === 'suspended') ctx.resume();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.setValueAtTime(180, now + 0.12);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.27);
    } catch(e) {}
  }

  function toggleAudio() {
    soundEnabled = !soundEnabled;
    localStorage.setItem('lcars-sound', soundEnabled);
    updateAudioUI();
    if (soundEnabled) playLcarsBeep(880, 1760);
  }

  function updateAudioUI() {
    const label = soundEnabled ? 'AUDIO AN' : 'AUDIO AUS';
    const icon = soundEnabled ? '🔊' : '🔇';
    const btn = document.getElementById('audioBtn');
    const cfgLabel = document.getElementById('cfgAudioLabel');
    if (btn) btn.innerHTML = `<span>${icon}</span> <span>${label}</span>`;
    if (cfgLabel) cfgLabel.textContent = soundEnabled ? 'SOUND EFFEKTE: AKTIV' : 'SOUND EFFEKTE: STUMM';
  }

  // Stardate Berechnung gemäß offizieller LCARS-Formel (thelcars.com)
  function calculateStardate(d = new Date()) {
    const currentHour = d.getHours();
    let dateForCalc = new Date(d);
    if (currentHour === 0) {
      dateForCalc.setDate(dateForCalc.getDate() + 1);
    }
    const firstNum = dateForCalc.getFullYear() - 1946;
    const startOfYear = new Date(dateForCalc.getFullYear(), 0, 1);
    const diffTime = Math.abs(dateForCalc - startOfYear);
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    const calculatedSecondNumber = Math.floor(diffDays * 2.732);
    const secondNum = String(calculatedSecondNumber).padStart(3, '0');
    let finalNum;
    if (currentHour === 0) {
      finalNum = "0";
    } else if (currentHour >= 1 && currentHour <= 9) {
      finalNum = String(currentHour).padStart(2, '0');
    } else if (currentHour >= 10 && currentHour <= 11) {
      finalNum = String(currentHour);
    } else if (currentHour >= 12 && currentHour <= 21) {
      let hour12 = currentHour % 12;
      if (hour12 === 0) hour12 = 12;
      finalNum = String(hour12);
    } else {
      finalNum = String(currentHour);
    }
    return `${firstNum}${secondNum}.${finalNum}`;
  }

  function updateStardate() {
    const stardateStr = calculateStardate();
    const elBanner = document.getElementById('stardateValue');
    if (elBanner) elBanner.textContent = stardateStr;
    const elTop = document.getElementById('topStardateVal');
    if (elTop) elTop.textContent = stardateStr;
  }
  setInterval(updateStardate, 1000);
  updateStardate();

  // Fullscreen Handler
  function toggleFullscreen() {
    playLcarsBeep(1200, 1600);
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(err => {
        console.warn("Fullscreen abgelehnt:", err);
      });
    } else {
      if (document.exitFullscreen) document.exitFullscreen();
    }
  }

  document.addEventListener('fullscreenchange', () => {
    const isFs = !!document.fullscreenElement;
    const icon = document.getElementById('fsIcon');
    const label = document.getElementById('fsLabel');
    if (icon && label) {
      icon.textContent = isFs ? '🗗' : '⛶';
      label.textContent = isFs ? 'FENSTER' : 'VOLLBILD';
    }
  });

  // 10 KATEGORIEN NAVIGATION (OHNE ZAHLEN)
  const CATEGORY_NAMES = {
    'system': 'SYSTEM & SENSOR VERLAUF',
    'services': 'SERVICES & PROZESS-SCANNER',
    'ai': 'LCARS KÜNSTLICHE INTELLIGENZ // BEREICHSÜBERSICHT',
    '9router': '9ROUTER COMM-LINK // SUBRAUM CHAT',
    'hermes': 'HERMES AUTONOMOUS RUNTIME // SYSTEM-AGENTEN',
    'ide': 'GOOGLE ANTIGRAVITY // ENTWICKLUNGSUMGEBUNG',
    'agents': 'LCARS SUBRAUM COMM-LINK // KI-AGENTEN',
    'ai-info': 'KI-INFO // 9ROUTER & NEURAL TELEMETRIE',
    'db': 'KI-INFO // 9ROUTER & NEURAL TELEMETRIE',
    'config': 'SYSTEM CONFIG & FARBMODI',
    'fantasy': 'ESPN FANTASY FOOTBALL // INCOMPLETE PASS',
    'personal': 'LCARS PERSÖNLICHER BEREICH // ÜBERSICHT',
    'solar': 'LCARS ENERGIE-MANAGEMENT // BALKONSOLAR',
    'heating': 'HEIZUNG // KASA THERMOSTATE',
    'house': 'HAUS // GRUNDRISS & GERÄTE',
    'homeassistant': 'LCARS HAUSSTEUERUNG // HOME ASSISTANT',
    'cycle': 'LCARS BIO-TELEMETRIE // PARTNERINNEN-ZYKLUS',
    'pulsecast': 'LCARS PULSECAST // MEDIA & DOWNLOAD HUB',
    'devteam': 'DEV-TEAM // KANBAN WORKFLOW ENGINE',
    'knowledge': 'LCARS WISSENSDATENBANK // QA, REVIEWS & ADRS',
    'files': 'LCARS DATEI-EXPLORER // FESTPLATTEN & PAPIERKORB',
    'media': 'LCARS PRIVAT-MEDIEN // FOTOS & GOPRO, NUR VORMERKEN'
  };

  let aiNavExpanded = false;

  function toggleAiNav(forceState = null) {
    aiNavExpanded = (forceState !== null) ? forceState : !aiNavExpanded;
    const subpillar = document.getElementById('ai-subpillar');
    const icon = document.getElementById('aiFoldIcon');
    if (subpillar) {
      subpillar.style.display = aiNavExpanded ? 'flex' : 'none';
    }
    if (icon) {
      icon.textContent = aiNavExpanded ? '▼' : '▶';
    }
  }

  function handleAiPillClick() {
    if (currentCategory === 'ai') {
      toggleAiNav();
    } else {
      toggleAiNav(true);
      if (typeof isUserAllowedSection === 'function' && isUserAllowedSection('ai')) {
        switchCategory('ai');
      } else {
        const aiSubs = ['ai-info'];
        const first = aiSubs.find(s => isUserAllowedSection(s));
        if (first) switchCategory(first);
      }
    }
  }

  async function initAiOverview() {
    try {
      const resp = await fetch('/api/status');
      if (resp.ok) {
        const d = await resp.json();
        const nr = d.nine_router;
        const reqEl = document.getElementById('aiOverviewRequests');
        const stEl = document.getElementById('aiOverviewStatus');
        if (nr) {
          if (reqEl && nr.totals) reqEl.textContent = nr.totals.requests !== undefined ? nr.totals.requests : 0;
          if (stEl) stEl.textContent = (nr.status || 'ONLINE').toUpperCase();
        }
      }
    } catch (e) {
      console.warn('AI Overview status error:', e);
    }
    try {
      const resp = await fetch('/api/hermes/profiles');
      if (resp.ok) {
        const d = await resp.json();
        const countEl = document.getElementById('aiHermesCount');
        if (countEl && d.profiles) {
          countEl.textContent = d.profiles.length + ' Profile aktiv';
        }
      }
    } catch (e) {
      console.warn('AI Overview hermes error:', e);
    }
  }

  let personalNavExpanded = false;

  function togglePersonalNav(forceState = null) {
    personalNavExpanded = (forceState !== null) ? forceState : !personalNavExpanded;
    const subpillar = document.getElementById('personal-subpillar');
    const icon = document.getElementById('personalFoldIcon');
    if (subpillar) {
      subpillar.style.display = personalNavExpanded ? 'flex' : 'none';
    }
    if (icon) {
      icon.textContent = personalNavExpanded ? '▼' : '▶';
    }
  }

  function handlePersonalPillClick() {
    if (currentCategory === 'personal') {
      togglePersonalNav();
    } else {
      togglePersonalNav(true);
      if (typeof isUserAllowedSection === 'function' && isUserAllowedSection('personal')) {
        switchCategory('personal');
      } else {
        const persSubs = ['fantasy', 'solar'];
        const first = persSubs.find(s => isUserAllowedSection(s));
        if (first) switchCategory(first);
      }
    }
  }

  async function initPersonalOverview() {
    try {
      const resp = await fetch('/api/fantasy');
      if (resp.ok) {
        const d = await resp.json();
        const fTeam = document.getElementById('personalFantasyTeam');
        const fRank = document.getElementById('personalFantasyRank');
        const fMatchup = document.getElementById('personalFantasyMatchup');
        if (fTeam) {
          fTeam.textContent = (d.team_name || 'Norderstedt Railsguns') + (d.league_name ? ' (' + d.league_name + ')' : '');
        }
        if (fRank) {
          const myStanding = (d.standings || []).find(s => s.is_my_team);
          const rec = myStanding ? `(${myStanding.wins}-${myStanding.losses}-${myStanding.ties})` : '';
          fRank.textContent = (d.my_rank ? 'Rang #' + d.my_rank + ' ' : '') + rec;
        }
        if (fMatchup) {
          if (d.matchup) {
            fMatchup.textContent = `${d.matchup.my_score || 0} : ${d.matchup.opp_score || 0} PTS`;
          } else {
            fMatchup.textContent = 'Kein aktives Matchup';
          }
        }
      }
    } catch (e) {
      console.warn('Personal Fantasy overview error:', e);
    }

    try {
      const resp = await fetch('/api/solar/data');
      if (resp.ok) {
        const d = await resp.json();
        const pv = d.pv_power !== undefined ? d.pv_power : (d.production !== undefined ? d.production : '--');
        const bat = d.battery_soc !== undefined ? d.battery_soc : (d.soc !== undefined ? d.soc : '--');
        const house = d.house_consumption !== undefined ? d.house_consumption : (d.consumption !== undefined ? d.consumption : '--');
        const pvEl = document.getElementById('personalSolarPv');
        const batEl = document.getElementById('personalSolarBat');
        const houseEl = document.getElementById('personalSolarHouse');
        if (pvEl) pvEl.textContent = (pv !== '--' ? Math.round(pv) + ' W' : '-- W');
        if (batEl) batEl.textContent = (bat !== '--' ? Math.round(bat) + ' %' : '-- %');
        if (houseEl) houseEl.textContent = (house !== '--' ? Math.round(house) + ' W' : '-- W');
      }
    } catch (e) {
      console.warn('Personal Solar overview error:', e);
    }

    try {
      const resp = await fetch('/api/homeassistant/config');
      if (resp.ok) {
        const d = await resp.json();
        const stEl = document.getElementById('personalHaStatus');
        const entEl = document.getElementById('personalHaEntities');
        if (stEl) {
          stEl.textContent = (d.configured && d.enabled) ? 'ONLINE' : 'INAKTIV';
          stEl.style.color = (d.configured && d.enabled) ? '#44dd88' : '#888';
        }
        if (entEl) {
          entEl.textContent = d.configured ? (d.name || 'Assistant') : 'Nicht konfiguriert';
        }
      }
    } catch (e) {
      console.warn('Personal HA overview error:', e);
    }

    try {
      const resp = await fetch('/api/cycle/partners');
      if (resp.ok) {
        const partners = await resp.json();
        const partner = Array.isArray(partners) && partners.length > 0 ? partners[0] : null;
        const pEl = document.getElementById('personalCyclePartner');
        const dEl = document.getElementById('personalCycleDay');
        const phEl = document.getElementById('personalCyclePhase');
        if (partner) {
          if (pEl) pEl.textContent = partner.name || '--';
          if (dEl) dEl.textContent = (partner.current_cycle_day ? 'Tag ' + partner.current_cycle_day : '--');
          if (phEl) phEl.textContent = partner.current_phase || '--';
        } else {
          if (pEl) pEl.textContent = 'Keine Partnerin';
          if (dEl) dEl.textContent = '--';
          if (phEl) phEl.textContent = 'Nicht konfiguriert';
        }
      }
    } catch (e) {
      console.warn('Personal Cycle overview error:', e);
    }

  }

  function switchCategory(catId, skipHistory = false) {
    if (catId === 'agents') {
      catId = '9router';
    }
    if (catId === 'db') {
      catId = 'ai-info';
    }

    if (typeof isUserAllowedSection === 'function' && !isUserAllowedSection(catId)) {
      playLcarsBeep(300, 150);
      return;
    }

    if (typeof isCategoryLocked === 'function' && isCategoryLocked(catId)) {
      pendingUnlockCategory = catId;
      openAuthModal();
      return;
    }

    if (catId !== 'pulsecast' && typeof stopPulsecastPolling === 'function') {
      stopPulsecastPolling();
    }
    if (catId !== 'heating' && typeof stopHeatingPolling === 'function') {
      stopHeatingPolling();
    }
    if (catId !== 'house') {
      if (typeof stopHousePolling === 'function') stopHousePolling();
      if (typeof stopHouse3DRender === 'function') stopHouse3DRender();
    }

    playLcarsBeep(980, 1400);
    currentCategory = catId;

    const aiCategories = ['ai', '9router', 'hermes', 'ide', 'agents', 'ai-info', 'db'];
    const aiBtn = document.getElementById('btn-cat-ai');
    if (aiCategories.includes(catId)) {
      toggleAiNav(true);
      if (aiBtn) {
        if (catId === 'ai') {
          aiBtn.classList.add('active');
          aiBtn.classList.remove('active-parent');
        } else {
          aiBtn.classList.remove('active');
          aiBtn.classList.add('active-parent');
        }
      }
    } else {
      toggleAiNav(false);
      if (aiBtn) {
        aiBtn.classList.remove('active', 'active-parent');
      }
    }

    const personalCategories = ['personal', 'fantasy', 'solar', 'heating', 'house', 'homeassistant', 'cycle'];
    const personalBtn = document.getElementById('btn-cat-personal');
    if (personalCategories.includes(catId)) {
      togglePersonalNav(true);
      if (personalBtn) {
        if (catId === 'personal') {
          personalBtn.classList.add('active');
          personalBtn.classList.remove('active-parent');
        } else {
          personalBtn.classList.remove('active');
          personalBtn.classList.add('active-parent');
        }
      }
    } else {
      togglePersonalNav(false);
      if (personalBtn) {
        personalBtn.classList.remove('active', 'active-parent');
      }
    }

    if (!skipHistory) {
      if (typeof categoryHistory !== 'undefined' && typeof categoryHistoryIndex !== 'undefined') {
        if (categoryHistory[categoryHistoryIndex] !== catId) {
          categoryHistory = categoryHistory.slice(0, categoryHistoryIndex + 1);
          categoryHistory.push(catId);
          categoryHistoryIndex = categoryHistory.length - 1;
        }
      }
    }

    document.querySelectorAll('.lcars-pill-btn').forEach(btn => btn.classList.remove('active'));
    const activeBtn = document.getElementById('btn-cat-' + catId);
    if (activeBtn) activeBtn.classList.add('active');

    document.querySelectorAll('.lcars-section').forEach(sec => sec.classList.remove('active-section'));
    const activeSec = document.getElementById('section-' + catId);
    if (activeSec) activeSec.classList.add('active-section');

    const banner = document.getElementById('bannerSectionTitle');
    if (banner && CATEGORY_NAMES[catId]) {
      banner.textContent = CATEGORY_NAMES[catId];
    }

    // Chart Resizing & Re-Render
    if (catId === 'system') {
      setTimeout(() => {
        if (historyChart) {
          historyChart.resize();
          historyChart.update('none');
        } else {
          initHistoryChart();
        }
        if (sysAiTimelineChart) {
          sysAiTimelineChart.resize();
          sysAiTimelineChart.update('none');
        }
      }, 60);
    }
    if (catId === 'services') {
      if (latestDiscoveredServers && latestDiscoveredServers.length > 0) {
        updateServicesCards(latestDiscoveredServers);
      }
      fetchServicesTelemetry(false);
    }
    if (catId === 'ai') {
      fetchAiTelemetry(false);
      setTimeout(() => {
        initAiOverview();
      }, 60);
    }
    if (catId === '9router') {
      activeAgentSubgroup = '9router';
      fetchAiTelemetry(false);
      setTimeout(() => {
        loadChatModels();
        const inp = document.getElementById('lcarsChatInput');
        if (inp) inp.focus();
      }, 60);
    }
    if (catId === 'hermes') {
      activeAgentSubgroup = 'hermes';
      fetchAiTelemetry(false);
      setTimeout(() => {
        loadHermesProfiles();
        const inp = document.getElementById('hermesChatInput');
        if (inp) inp.focus();
      }, 60);
    }
    if (catId === 'ide') {
      activeAgentSubgroup = 'ide';
      fetchAiTelemetry(false);
      setTimeout(() => {
        loadIdeConfig();
      }, 60);
    }
    if (catId === 'ai-info') {
      fetchAiTelemetry(false);
      setTimeout(() => {
        initNineRouterCharts();
        initHermesChart();
        if (currentRoutellm) {
          renderRoutellmStats(currentRoutellm);
        } else {
          fetchRoutellmStats();
        }
        if (currentNineRouterOrigin) {
          renderNineRouterOrigin(currentNineRouterOrigin);
          setupNineRouterOriginSorting();
        } else {
          fetchNineRouterTokenOrigin();
        }
      }, 60);
    }
    if (catId === 'fantasy') {
      startFantasyAutoRefresh();
      setTimeout(() => {
        fantasyCountdownSeconds = 30;
        updateFantasyCountdownUI();
        loadFantasyData(false);
      }, 60);
    }
    if (catId === 'personal') {
      setTimeout(() => {
        initPersonalOverview();
      }, 60);
    }
    if (catId === 'solar') {
      startSolarAutoRefresh();
      setTimeout(() => {
        solarCountdownSeconds = 15;
        updateSolarCountdownUI();
        loadSolarData(false);
        if (typeof loadSolarHistory === 'function') {
          loadSolarHistory(currentSolarHistoryPeriod || 'day');
        }
      }, 60);
    }
    if (catId === 'heating') {
      if (typeof startHeatingPolling === 'function') {
        startHeatingPolling();
      }
      setTimeout(() => {
        if (typeof loadHeatingThermostats === 'function') {
          loadHeatingThermostats();
        }
        if (typeof loadHeatingHistory === 'function') {
          loadHeatingHistory(currentHeatingHours || 24);
        }
      }, 60);
    }
    if (catId === 'house') {
      if (typeof startHousePolling === 'function') {
        startHousePolling();
      }
      setTimeout(() => {
        if (typeof loadHouseData === 'function') {
          loadHouseData(false);
        }
        if (houseView === '3d' && typeof renderHouse3D === 'function') {
          renderHouse3D();
        }
      }, 60);
    }
    if (catId === 'homeassistant') {
      if (!window.__lcarsHaConfigChecked) {
        window.__lcarsHaConfigChecked = true;
        checkHomeAssistantConfig();
      }
      startHaAutoRefresh();
      setTimeout(() => {
        haCountdownSeconds = 15;
        updateHaCountdownUI();
        loadHomeAssistantData(false);
      }, 60);
    }
    if (catId === 'cycle') {
      setTimeout(() => {
        loadCycleData();
      }, 60);
    }
    if (catId === 'fitness') {
      setTimeout(() => {
        loadFitnessData();
        if (fitnessGpsMap) {
          fitnessGpsMap.invalidateSize();
        }
      }, 60);
    }
    if (catId === 'pulsecast') {
      setTimeout(() => {
        initPulsecastSection();
      }, 60);
    }
    if (catId === 'devteam') {
      startDevteamAutoRefresh();
      fetchDevteamData(true);
    }
    if (catId === 'knowledge') {
      startKnowledgeAutoRefresh();
      fetchKnowledgeData(true);
    }
    if (catId === 'research') {
      startResearchAutoRefresh();
      fetchResearchData(true);
    }
  }

  // ESPN FANTASY CONTROLLER
  let isFantasyLoading = false;
  let fantasyCountdownSeconds = 30;

  function updateFantasyCountdownUI() {
    const badge = document.getElementById('fantasyCountdownBadge');
    if (!badge) return;
    if (isFantasyLoading) {
      badge.textContent = '● SYNC...';
      badge.style.color = 'var(--c-gold)';
      badge.style.borderColor = 'var(--c-gold)';
      badge.style.background = 'rgba(237, 179, 120, 0.15)';
    } else {
      badge.textContent = `● REFRESH IN ${fantasyCountdownSeconds}S`;
      badge.style.color = '#44dd88';
      badge.style.borderColor = 'rgba(68, 221, 136, 0.4)';
      badge.style.background = 'rgba(68, 221, 136, 0.15)';
    }
  }

  window.testFantasyFlash = async function(e) {
    if (e) e.preventDefault();
    const btn = document.getElementById('fantasyTestFlashBtn');
    if (!btn) return;
    const origText = btn.textContent;
    btn.textContent = '⚡ FLASHING...';
    btn.style.color = 'var(--c-gold)';
    btn.style.borderColor = 'var(--c-gold)';
    btn.disabled = true;
    try {
      const resp = await fetch('/api/fantasy/test-flash');
      const data = await resp.json();
      if (data.success) {
        btn.textContent = '✓ FLASH OK';
        btn.style.color = '#44dd88';
        btn.style.borderColor = '#44dd88';
      } else {
        btn.textContent = '✗ FEHLER';
        btn.style.color = 'var(--c-red)';
        btn.style.borderColor = 'var(--c-red)';
      }
    } catch (err) {
      btn.textContent = '✗ NETZWERK';
      btn.style.color = 'var(--c-red)';
      btn.style.borderColor = 'var(--c-red)';
    }
    setTimeout(() => {
      btn.textContent = origText;
      btn.style.color = 'var(--c-primary)';
      btn.style.borderColor = 'rgba(235,148,58,0.4)';
      btn.disabled = false;
    }, 2200);
  };

  // ESPN KI-MANAGER STEUERUNG & SETTINGS
  let currentFantasyMode = 'manual';
  let currentFantasyRiskLevel = 3;
  let currentFlashEnabled = true;

  const FANTASY_RISK_LABELS = {
    1: '1: ULTRA-KONSERVATIV (FLOOR)',
    2: '2: KONSERVATIV',
    3: '3: AUSGEWOGEN (STANDARD)',
    4: '4: OFFENSIV (CEILING)',
    5: '5: BOOM-OR-BUST (MAX UPSIDE)'
  };

  function updateFantasyModeButtons(mode) {
    const modes = ['manual', 'semi', 'full'];
    modes.forEach(m => {
      const btn = document.getElementById(`btn-fantasy-mode-${m}`);
      if (!btn) return;
      if (m === mode) {
        btn.classList.add('active');
        if (m === 'manual') {
          btn.style.background = 'var(--c-butterscotch)';
          btn.style.color = '#000';
          btn.style.boxShadow = '0 0 10px rgba(218,165,32,0.4)';
        } else if (m === 'semi') {
          btn.style.background = 'var(--c-gold)';
          btn.style.color = '#000';
          btn.style.boxShadow = '0 0 10px rgba(237,179,120,0.6)';
        } else if (m === 'full') {
          btn.style.background = 'var(--c-primary)';
          btn.style.color = '#000';
          btn.style.boxShadow = '0 0 12px rgba(235,148,58,0.7)';
        }
      } else {
        btn.classList.remove('active');
        btn.style.background = 'transparent';
        btn.style.color = '#888';
        btn.style.boxShadow = 'none';
      }
    });
  }

  function updateFantasyRiskButtons(level) {
    const lvl = parseInt(level, 10) || 3;
    currentFantasyRiskLevel = lvl;
    for (let i = 1; i <= 5; i++) {
      const btn = document.getElementById(`btn-fantasy-risk-${i}`);
      if (!btn) continue;
      if (i === lvl) {
        btn.classList.add('active');
        if (i === 1 || i === 2) {
          btn.style.background = 'var(--c-blue, #6688cc)';
          btn.style.color = '#000';
          btn.style.boxShadow = '0 0 10px rgba(102,136,204,0.6)';
        } else if (i === 3) {
          btn.style.background = 'var(--c-butterscotch, #cc9933)';
          btn.style.color = '#000';
          btn.style.boxShadow = '0 0 10px rgba(218,165,32,0.4)';
        } else if (i === 4) {
          btn.style.background = 'var(--c-primary, #eb943a)';
          btn.style.color = '#000';
          btn.style.boxShadow = '0 0 10px rgba(235,148,58,0.6)';
        } else if (i === 5) {
          btn.style.background = 'var(--c-red, #eb4444)';
          btn.style.color = '#fff';
          btn.style.boxShadow = '0 0 12px rgba(235,68,68,0.7)';
        }
      } else {
        btn.classList.remove('active');
        btn.style.background = 'transparent';
        btn.style.color = '#888';
        btn.style.boxShadow = 'none';
      }
    }
    const statusEl = document.getElementById('fantasyAiRiskStatus');
    if (statusEl) {
      statusEl.textContent = `STRATEGIE: ${FANTASY_RISK_LABELS[lvl] || ('STUFE ' + lvl)}`;
    }
  }

  let currentFantasyInterval = 4;

  function updateFantasyIntervalButtons(hours) {
    const h = parseInt(hours, 10) || 4;
    currentFantasyInterval = h;
    [4, 8, 12, 24].forEach(val => {
      const btn = document.getElementById(`btn-fantasy-interval-${val}`);
      if (!btn) return;
      if (val === h) {
        btn.classList.add('active');
        btn.style.background = 'var(--c-butterscotch, #cc9933)';
        btn.style.color = '#000';
        btn.style.boxShadow = '0 0 10px rgba(218,165,32,0.4)';
      } else {
        btn.classList.remove('active');
        btn.style.background = 'transparent';
        btn.style.color = '#888';
        btn.style.boxShadow = 'none';
      }
    });
    const intervalStatusEl = document.getElementById('fantasyAiIntervalStatus');
    if (intervalStatusEl) {
      intervalStatusEl.textContent = `INTERVALL: ${h}H + KICKOFF (T-20M)`;
    }
  }

  window.setFantasyInterval = async function(hours) {
    const h = parseInt(hours, 10);
    if (![4, 8, 12, 24].includes(h)) return;
    updateFantasyIntervalButtons(h);
    try {
      const resp = await fetch('/api/espn/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interval_hours: h })
      });
      const res = await resp.json();
      if (res.status === 'ok' || res.interval_hours) {
        updateFantasyIntervalButtons(res.interval_hours || h);
        loadFantasyData(false);
      }
    } catch (e) {
      console.error('Fehler beim Setzen des Fantasy-Intervalls:', e);
    }
  };

  window.setFantasyRiskLevel = async function(level) {
    const lvl = parseInt(level, 10);
    if (!lvl || lvl < 1 || lvl > 5) return;
    updateFantasyRiskButtons(lvl);
    try {
      const resp = await fetch('/api/espn/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ risk_level: lvl })
      });
      const res = await resp.json();
      if (res.status === 'ok' || res.risk_level) {
        updateFantasyRiskButtons(res.risk_level || lvl);
      }
    } catch (e) {
      console.error('Fehler beim Setzen des Risk-Levels:', e);
    }
  };

  function updateFantasyFlashToggle(enabled) {
    currentFlashEnabled = Boolean(enabled);
    const btn = document.getElementById('fantasyFlashToggleBtn');
    if (!btn) return;
    if (currentFlashEnabled) {
      btn.textContent = '⚡ FLASH: AN';
      btn.style.color = '#44dd88';
      btn.style.background = 'rgba(68,221,136,0.15)';
      btn.style.borderColor = 'rgba(68,221,136,0.5)';
      btn.title = 'Flash-Lichtsignal bei Score aktiviert (Klicken zum Ausschalten)';
    } else {
      btn.textContent = '⚡ FLASH: AUS';
      btn.style.color = '#888';
      btn.style.background = 'rgba(255,255,255,0.05)';
      btn.style.borderColor = 'rgba(255,255,255,0.15)';
      btn.title = 'Flash-Lichtsignal deaktiviert (Klicken zum Einschalten)';
    }
  }

  window.toggleFantasyFlash = async function(event) {
    if (event) event.stopPropagation();
    const nextState = !currentFlashEnabled;
    updateFantasyFlashToggle(nextState);
    try {
      const resp = await fetch('/api/espn/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flash_enabled: nextState })
      });
      const res = await resp.json();
      if (res.status === 'ok' || res.flash_enabled !== undefined) {
        updateFantasyFlashToggle(res.flash_enabled !== undefined ? res.flash_enabled : nextState);
      }
    } catch (e) {
      console.error('Fehler beim Umschalten des Flash-Signals:', e);
    }
  };

  function updateFantasyAiStats(stats) {
    const modelEl = document.getElementById('fantasyAiModelText');
    if (!modelEl || !stats) return;
    const tokens = (stats.last_token_usage && stats.last_token_usage.total_tokens) ? stats.last_token_usage.total_tokens : 1200;
    const tokenStr = tokens >= 1000 ? (tokens / 1000).toFixed(1) + 'k' : tokens;
    const cost = stats.estimated_cost_usd || 0.0002;
    const costCt = (cost * 100).toFixed(2).replace('.', ',');
    modelEl.textContent = `Gemini 3.8 Flash | ~${tokenStr} Tokens / Run (<${costCt}ct)`;
  }

  window.setFantasyMode = async function(mode) {
    if (!mode) return;
    updateFantasyModeButtons(mode);
    try {
      const resp = await fetch('/api/espn/mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: mode })
      });
      const res = await resp.json();
      if (res.status === 'ok' || res.success) {
        currentFantasyMode = res.mode || mode;
        updateFantasyModeButtons(currentFantasyMode);
        loadFantasyData(false);
      } else {
        console.error('Fehler beim Setzen des Fantasy-Modus:', res.message || res.error);
        loadFantasyData(false);
      }
    } catch (e) {
      console.error('Netzwerkfehler beim Setzen des Fantasy-Modus:', e);
      loadFantasyData(false);
    }
  };

  window.applyFantasyProposal = async function(proposalId) {
    if (!proposalId) return;
    const applyBtn = document.getElementById('fantasyProposalApplyBtn');
    const dismissBtn = document.getElementById('fantasyProposalDismissBtn');
    if (applyBtn) {
      applyBtn.disabled = true;
      applyBtn.textContent = '⚡ AUSFÜHREN...';
      applyBtn.style.opacity = '0.7';
    }
    if (dismissBtn) dismissBtn.disabled = true;

    try {
      const resp = await fetch(`/api/espn/proposals/${encodeURIComponent(proposalId)}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const res = await resp.json();
      if (res.success) {
        if (applyBtn) {
          applyBtn.textContent = '✓ FREIGEGEBEN';
          applyBtn.style.background = '#44dd88';
          applyBtn.style.color = '#000';
        }
        setTimeout(() => {
          loadFantasyData(true);
        }, 1200);
      } else {
        alert(`Fehler beim Ausführen des Vorschlags: ${res.error || res.message || 'Safeguard-Abweisung'}`);
        if (applyBtn) {
          applyBtn.disabled = false;
          applyBtn.textContent = '⚡ FREIGEBEN';
          applyBtn.style.opacity = '1';
        }
        if (dismissBtn) dismissBtn.disabled = false;
      }
    } catch (e) {
      alert(`Netzwerkfehler: ${e.message}`);
      if (applyBtn) {
        applyBtn.disabled = false;
        applyBtn.textContent = '⚡ FREIGEBEN';
        applyBtn.style.opacity = '1';
      }
      if (dismissBtn) dismissBtn.disabled = false;
    }
  };

  window.dismissFantasyProposal = async function(proposalId) {
    if (!proposalId) return;
    const banner = document.getElementById('fantasyProposalBanner');
    if (banner) banner.style.display = 'none';
    try {
      await fetch(`/api/espn/proposals/${encodeURIComponent(proposalId)}/dismiss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      loadFantasyData(true);
    } catch (e) {
      console.error('Fehler beim Verwerfen des Vorschlags:', e);
      loadFantasyData(false);
    }
  };

  let currentFantasyLog = [];
  let currentFantasyLogFilter = 'all';
  let botNextRunSeconds = null;
  let botNextRunType = 'interval';
  let botNextKickoffSlot = null;

  function updateFantasyBotStatus(status) {
    if (!status) return;
    const badge = document.getElementById('fantasyBotStatusBadge');
    const lastRunEl = document.getElementById('fantasyBotLastRun');
    const lastActionEl = document.getElementById('fantasyBotLastAction');
    const lastReasonEl = document.getElementById('fantasyBotLastReason');
    const lastReasonWrap = document.getElementById('fantasyBotLastReasonWrapper');

    if (badge) {
      if (status.mode === 'full') {
        badge.textContent = 'BOT: VOLLAUTONOM (FULL)';
        badge.style.background = 'var(--c-primary)';
        badge.style.color = '#000';
      } else if (status.mode === 'semi') {
        badge.textContent = 'BOT: SEMI-AUTONOM (SEMI)';
        badge.style.background = 'var(--c-gold)';
        badge.style.color = '#000';
      } else {
        badge.textContent = 'BOT: MANUELL (PAUSIERT)';
        badge.style.background = '#555';
        badge.style.color = '#aaa';
      }
    }

    if (lastRunEl) {
      lastRunEl.textContent = status.last_run_datetime || 'Noch kein Lauf';
    }

    if (status.next_run_in_seconds !== null && status.next_run_in_seconds !== undefined) {
      botNextRunSeconds = parseInt(status.next_run_in_seconds, 10);
    } else {
      botNextRunSeconds = null;
    }
    botNextRunType = status.next_run_type || 'interval';
    botNextKickoffSlot = status.next_kickoff_slot || null;
    updateFantasyBotCountdownUI(status.next_run_text);

    if (lastActionEl) {
      lastActionEl.textContent = status.last_action || 'Kader geprüft: Keine Änderungen erforderlich';
    }

    if (lastReasonEl && lastReasonWrap) {
      if (status.last_reason && String(status.last_reason).trim()) {
        lastReasonEl.textContent = status.last_reason;
        lastReasonWrap.style.display = 'inline-flex';
      } else {
        lastReasonWrap.style.display = 'none';
      }
    }

    const slotChecksEl = document.getElementById('fantasyBotSlotChecks');
    if (slotChecksEl) {
      if (status.mode === 'manual') {
        slotChecksEl.textContent = 'PAUSIERT';
        slotChecksEl.style.color = '#888';
      } else {
        slotChecksEl.textContent = 'AKTIV (T-20M)';
        slotChecksEl.style.color = '#44dd88';
      }
    }

    if (status.interval_hours) {
      updateFantasyIntervalButtons(status.interval_hours);
    }
  }

  function updateFantasyBotCountdownUI(fallbackText) {
    const nextRunEl = document.getElementById('fantasyBotNextRun');
    if (!nextRunEl) return;
    if (currentFantasyMode === 'manual') {
      nextRunEl.textContent = 'Pausiert (Modus Manuell)';
      nextRunEl.style.color = '#888';
    } else if (botNextRunSeconds !== null) {
      if (botNextRunSeconds <= 0) {
        nextRunEl.textContent = '● KI-CHECK LÄUFT...';
        nextRunEl.style.color = 'var(--c-gold)';
      } else {
        const hours = Math.floor(botNextRunSeconds / 3600);
        const mins = Math.floor((botNextRunSeconds % 3600) / 60);
        const secs = botNextRunSeconds % 60;
        let timeStr = '';
        if (hours > 0) {
          timeStr = `${hours}h ${mins}m`;
        } else if (mins > 0) {
          timeStr = `${mins}m ${secs < 10 ? '0' : ''}${secs}s`;
        } else {
          timeStr = `${secs}s`;
        }
        if (botNextRunType === 'kickoff_slot' && botNextKickoffSlot) {
          nextRunEl.textContent = `In ${timeStr} (Kickoff ${botNextKickoffSlot})`;
        } else {
          nextRunEl.textContent = `In ${timeStr}`;
        }
        nextRunEl.style.color = '#44dd88';
      }
    } else {
      nextRunEl.textContent = fallbackText || 'In Kürze...';
      nextRunEl.style.color = '#44dd88';
    }
  }

  function updateFantasyDecisionLog(history) {
    if (Array.isArray(history)) {
      currentFantasyLog = history;
    }
    renderFantasyDecisionLogTable();
  }

  window.filterFantasyLog = function(filter) {
    currentFantasyLogFilter = filter;
    ['all', 'moves', 'checks', 'config'].forEach(f => {
      const btn = document.getElementById(`flt-${f}`);
      if (!btn) return;
      if (f === filter) {
        btn.classList.add('active');
        btn.style.background = 'var(--c-butterscotch)';
        btn.style.color = '#000';
      } else {
        btn.classList.remove('active');
        btn.style.background = 'transparent';
        btn.style.color = '#888';
      }
    });
    renderFantasyDecisionLogTable();
  };

  function renderFantasyDecisionLogTable() {
    const tbody = document.getElementById('fantasyDecisionLogTableBody');
    const badgeCount = document.getElementById('fantasyLogCountBadge');
    if (!tbody) return;

    const escapeFn = typeof escapeHtml === 'function' ? escapeHtml : (s => String(s || ''));

    let items = (currentFantasyLog || []).slice().reverse(); // neueste zuerst
    if (currentFantasyLogFilter === 'moves') {
      items = items.filter(e => ['AUTO_MOVE_EXECUTED', 'TRANSACTION_EXECUTED', 'PROPOSAL_CREATED', 'PROPOSAL_APPLIED', 'AUTO_MOVE_FAILED', 'TRANSACTION_FAILED'].includes(e.action));
    } else if (currentFantasyLogFilter === 'checks') {
      items = items.filter(e => e.action === 'ROSTER_CHECK' || e.action === 'ROSTER_ANALYSIS_MANUAL' || e.action === 'MANUAL_CHECK_RESULT');
    } else if (currentFantasyLogFilter === 'config') {
      items = items.filter(e => ['MODE_CHANGE', 'RISK_LEVEL_CHANGE', 'FLASH_TOGGLE', 'INTERVAL_CHANGE'].includes(e.action));
    }

    if (badgeCount) {
      badgeCount.textContent = `${items.length} EINTRÄGE`;
    }

    if (!items.length) {
      tbody.innerHTML = '<tr><td colspan="4" style="padding:1.2rem; text-align:center; color:#888;">Keine Einträge für diese Filterauswahl vorhanden.</td></tr>';
      return;
    }

    let html = '';
    items.forEach(e => {
      const meta = e.metadata || {};
      const action = e.action || '';
      let typeBadge = '<span style="background:#555; color:#fff; font-size:0.7rem; font-weight:700; padding:2px 6px; border-radius:6px;">INFO</span>';
      
      if (action === 'AUTO_MOVE_EXECUTED' || action === 'TRANSACTION_EXECUTED' || action === 'PROPOSAL_APPLIED') {
        typeBadge = '<span style="background:#44dd88; color:#000; font-size:0.7rem; font-weight:800; padding:2px 6px; border-radius:6px;">WECHSEL</span>';
      } else if (action === 'PROPOSAL_CREATED') {
        typeBadge = '<span style="background:var(--c-gold); color:#000; font-size:0.7rem; font-weight:800; padding:2px 6px; border-radius:6px;">VORSCHLAG</span>';
      } else if (action === 'PROPOSAL_DISMISSED') {
        typeBadge = '<span style="background:#777; color:#fff; font-size:0.7rem; font-weight:700; padding:2px 6px; border-radius:6px;">ABGELEHNT</span>';
      } else if (action === 'ROSTER_CHECK' || action === 'ROSTER_ANALYSIS_MANUAL' || action === 'MANUAL_CHECK_RESULT') {
        typeBadge = '<span style="background:var(--c-secondary); color:#000; font-size:0.7rem; font-weight:700; padding:2px 6px; border-radius:6px;">KADER-CHECK</span>';
      } else if (action === 'MODE_CHANGE' || action === 'RISK_LEVEL_CHANGE' || action === 'FLASH_TOGGLE' || action === 'INTERVAL_CHANGE') {
        typeBadge = '<span style="background:var(--c-primary); color:#000; font-size:0.7rem; font-weight:700; padding:2px 6px; border-radius:6px;">EINSTELLUNG</span>';
      } else if (action === 'AUTO_MOVE_FAILED' || action === 'TRANSACTION_FAILED' || action === 'TRANSACTION_ERROR' || !e.success) {
        typeBadge = '<span style="background:var(--c-red); color:#fff; font-size:0.7rem; font-weight:800; padding:2px 6px; border-radius:6px;">FEHLER</span>';
      }

      let modeLabel = (e.mode || 'manual').toUpperCase();
      if (modeLabel === 'FULL') modeLabel = '<span style="color:var(--c-primary); font-weight:700;">FULL</span>';
      else if (modeLabel === 'SEMI') modeLabel = '<span style="color:var(--c-gold); font-weight:700;">SEMI</span>';
      else modeLabel = '<span style="color:#888;">MANUELL</span>';

      let detailsHtml = `<div style="font-weight:600; color:#fff; margin-bottom:2px;">${escapeFn(e.details || action)}</div>`;
      
      if (meta.player_in && meta.player_out) {
        const gainStr = meta.projected_gain != null ? ` | Erwartet: <strong>+${Number(meta.projected_gain).toFixed(1)} PTS</strong>` : '';
        detailsHtml += `<div style="font-size:0.78rem; color:var(--c-gold); margin-top:2px;">
          🔄 Tausch: <strong>${escapeFn(meta.player_in)}</strong> (Bank ➔ Start) für <strong>${escapeFn(meta.player_out)}</strong>${gainStr}
        </div>`;
      }

      const reason = meta.reason || meta.assessment;
      if (reason && String(reason).trim()) {
        detailsHtml += `<div style="font-size:0.76rem; color:var(--c-butterscotch); margin-top:2px; font-style:italic;">
          💡 Begründung: ${escapeFn(reason)}
        </div>`;
      }

      html += `<tr style="border-bottom:1px solid rgba(255,255,255,0.06); font-family:var(--mono-family);">
        <td style="padding:0.45rem 0.5rem; color:#aaa; font-size:0.78rem; white-space:nowrap; vertical-align:top;">${escapeFn(e.datetime || '')}</td>
        <td style="padding:0.45rem 0.5rem; vertical-align:top;">${typeBadge}</td>
        <td style="padding:0.45rem 0.5rem; vertical-align:top; font-size:0.75rem;">${modeLabel}</td>
        <td style="padding:0.45rem 0.5rem; vertical-align:top;">${detailsHtml}</td>
      </tr>`;
    });

    tbody.innerHTML = html;
  }

  window.triggerFantasyBotCheck = async function() {
    const btn = document.getElementById('btnFantasyRunNow');
    const origText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⚡ PRÜFE...';
      btn.style.opacity = '0.7';
    }

    try {
      const resp = await fetch('/api/espn/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await resp.json();
      if (btn) {
        btn.textContent = '✓ FERTIG';
        btn.style.background = '#44dd88';
        btn.style.color = '#000';
      }
      setTimeout(() => {
        loadFantasyData(true);
      }, 500);
    } catch (e) {
      console.error('Fehler bei manueller Bot-Prüfung:', e);
      if (btn) {
        btn.textContent = '✗ FEHLER';
        btn.style.background = 'var(--c-red)';
        btn.style.color = '#fff';
      }
    } finally {
      setTimeout(() => {
        if (btn) {
          btn.disabled = false;
          btn.textContent = origText || '⚡ JETZT PRÜFEN';
          btn.style.background = 'var(--c-gold)';
          btn.style.color = '#000';
          btn.style.opacity = '1';
        }
      }, 2500);
    }
  };

  window.scanFantasyFreeAgents = async function() {
    const btn = document.getElementById('btnFantasyScanFreeAgents');
    const origText = btn ? btn.textContent : '';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ SCANNE...';
      btn.style.opacity = '0.7';
    }

    try {
      const resp = await fetch('/api/espn/scan-freeagents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 50 })
      });
      const res = await resp.json();
      if (res.status === 'ok' || res.success) {
        const created = (res.proposals || []).length;
        if (btn) {
          btn.textContent = `✓ ${created} VORSCHLÄGE`;
          btn.style.background = '#44dd88';
          btn.style.color = '#000';
        }
      } else {
        if (btn) {
          btn.textContent = '✗ SCAN FEHLER';
          btn.style.background = 'var(--c-red)';
          btn.style.color = '#fff';
        }
        alert(`Free-Agent-Scan fehlgeschlagen: ${res.message || res.error || 'Unbekannter Fehler'}`);
      }
      setTimeout(() => { loadFantasyData(true); }, 500);
    } catch (e) {
      if (btn) {
        btn.textContent = '✗ NETZWERKFEHLER';
        btn.style.background = 'var(--c-red)';
        btn.style.color = '#fff';
      }
    } finally {
      setTimeout(() => {
        if (btn) {
          btn.disabled = false;
          btn.textContent = origText.trim() || '🔍 FREE AGENTS PRÜFEN';
          btn.style.background = 'rgba(68,221,136,0.15)';
          btn.style.color = '#44dd88';
          btn.style.opacity = '1';
        }
      }, 2500);
    }
  };

  async function loadFantasyData(force = false) {
    if (isFantasyLoading) return;
    isFantasyLoading = true;
    updateFantasyCountdownUI();

    try {
      const url = force ? '/api/fantasy/refresh' : '/api/fantasy';
      const resp = await fetch(url);
      const data = await resp.json();

      if (data.status === 'error') {
        const badge = document.getElementById('fantasyCountdownBadge');
        if (badge) {
          badge.textContent = '● FEHLER BEIM ABRUF';
          badge.style.color = 'var(--c-red)';
          badge.style.borderColor = 'var(--c-red)';
        }
        isFantasyLoading = false;
        return;
      }

      // Modus-Button anhand von data.mode markieren
      if (data.mode) {
        currentFantasyMode = data.mode;
        updateFantasyModeButtons(data.mode);
      }
      if (data.risk_level !== undefined) {
        updateFantasyRiskButtons(data.risk_level);
      }
      if (data.interval_hours !== undefined) {
        updateFantasyIntervalButtons(data.interval_hours);
      }
      if (data.flash_enabled !== undefined) {
        updateFantasyFlashToggle(data.flash_enabled);
      }
      if (data.ai_stats) {
        updateFantasyAiStats(data.ai_stats);
      }
      if (data.bot_status) {
        updateFantasyBotStatus(data.bot_status);
      }
      if (data.decision_history) {
        updateFantasyDecisionLog(data.decision_history);
      }

      // Aktiven Vorschlag rendern
      const banner = document.getElementById('fantasyProposalBanner');
      if (banner) {
        const prop = data.active_proposal;
        const addDropBox = document.getElementById('fantasyProposalAddDrop');
        if (prop && prop.status === 'pending') {
          banner.style.display = 'block';
          const reasonEl = document.getElementById('fantasyProposalReason');
          const detailsEl = document.getElementById('fantasyProposalDetails');
          const confEl = document.getElementById('fantasyProposalConfidence');
          const labelEl = document.getElementById('fantasyProposalLabel');
          const applyBtn = document.getElementById('fantasyProposalApplyBtn');
          const dismissBtn = document.getElementById('fantasyProposalDismissBtn');

          if (reasonEl) reasonEl.textContent = prop.reason || 'Strategische Aufstellungsoptimierung empfohlen.';

          const escapeFn = typeof escapeHtml === 'function' ? escapeHtml : (s => String(s || ''));
          const isAddDrop = String(prop.action || '').toUpperCase() === 'ADD_DROP';
          let detailsText = '';
          if (prop.player_in_name && prop.player_out_name) {
            detailsText = isAddDrop
              ? `🔄 DROP/ADD: <strong>${escapeFn(prop.player_in_name)}</strong> (Free Agent ➔ Kader) für <strong>${escapeFn(prop.player_out_name)}</strong> (Bank ➔ Free Agent)`
              : `🔄 TAUSCH: <strong>${escapeFn(prop.player_in_name)}</strong> (Bank ➔ Start) für <strong>${escapeFn(prop.player_out_name)}</strong> (Start ➔ Bank)`;
          } else if (prop.moves && prop.moves.length > 0) {
            detailsText = `🔄 TAUSCH: ${prop.moves.length} Spielerwechsel`;
          }
          if (prop.projected_gain != null && prop.projected_gain !== 0) {
            const gainSign = prop.projected_gain > 0 ? '+' : '';
            detailsText += ` | Erwarteter Zuwachs: ${gainSign}${Number(prop.projected_gain).toFixed(1)} PTS`;
          }
          if (detailsEl) detailsEl.innerHTML = detailsText;

          // ADD_DROP-Karte: (+) HOLEN grün, (-) DROPPEN rot + LCARS Stat-Bars & Status-Tags
          const statusTagsBox = document.getElementById('fantasyProposalStatusTags');
          const statBarsBox = document.getElementById('fantasyProposalStatBars');
          if (addDropBox) {
            if (isAddDrop && prop.player_in_name && prop.player_out_name) {
              addDropBox.style.display = 'flex';
              const fmtPts = v => (v == null ? '--' : `${Number(v).toFixed(1)} PTS PROJ.`);
              document.getElementById('fantasyProposalInName').textContent = prop.player_in_name;
              document.getElementById('fantasyProposalInMeta').textContent = fmtPts(prop.player_in_projected);
              document.getElementById('fantasyProposalOutName').textContent = prop.player_out_name;
              document.getElementById('fantasyProposalOutMeta').textContent = fmtPts(prop.player_out_projected);

              // Metriken extrahieren
              const inPts = Number(prop.player_in_projected || 0);
              const outPts = Number(prop.player_out_projected || 0);
              const maxPts = Math.max(20, inPts, outPts, 1);
              const inWidth = Math.min(100, Math.max(8, Math.round((inPts / maxPts) * 100)));
              const outWidth = Math.min(100, Math.max(8, Math.round((outPts / maxPts) * 100)));

              const starterUp = prop.starter_upgrade || {};
              const isUpgrade = starterUp.is_starter_upgrade != null ? starterUp.is_starter_upgrade : Boolean(prop.is_starter_upgrade);
              const ptsVsStarter = starterUp.pts_vs_starter != null ? Number(starterUp.pts_vs_starter) : Number(prop.pts_vs_starter || 0);

              const byeCov = prop.bye_week_coverage || {};
              const hasBye = byeCov.has_protection != null ? byeCov.has_protection : Boolean(prop.has_bye_protection);
              const byeText = byeCov.text || prop.bye_week_text;

              const impactScore = prop.total_impact_score != null
                ? Math.round(Number(prop.total_impact_score))
                : Math.round((Number(prop.confidence) || 0.7) * 100);

              // 1. Status-Tags
              if (statusTagsBox) {
                statusTagsBox.style.display = 'flex';
                const tagUpgrade = document.getElementById('fantasyProposalTagUpgrade');
                const tagBye = document.getElementById('fantasyProposalTagBye');
                const tagImpact = document.getElementById('fantasyProposalTagImpact');

                if (tagUpgrade) {
                  if (isUpgrade) {
                    const sign = ptsVsStarter > 0 ? '+' : '';
                    tagUpgrade.textContent = `[STARTER UPGRADE: ${sign}${ptsVsStarter.toFixed(1)}]`;
                    tagUpgrade.style.background = 'rgba(68,221,136,0.2)';
                    tagUpgrade.style.color = '#44dd88';
                    tagUpgrade.style.border = '1px solid rgba(68,221,136,0.5)';
                  } else {
                    tagUpgrade.textContent = '[BANK TIEFE]';
                    tagUpgrade.style.background = 'rgba(237,179,120,0.2)';
                    tagUpgrade.style.color = 'var(--c-gold)';
                    tagUpgrade.style.border = '1px solid rgba(237,179,120,0.5)';
                  }
                }

                if (tagBye) {
                  if (hasBye && byeText && byeText !== 'KEINE') {
                    tagBye.style.display = 'inline-block';
                    tagBye.textContent = `[BYE-WEEK SCHUTZ: ${byeText.startsWith('KW') ? byeText : 'KW ' + byeText}]`;
                  } else {
                    tagBye.style.display = 'none';
                  }
                }

                if (tagImpact) {
                  tagImpact.style.display = 'inline-block';
                  tagImpact.textContent = `[IMPACT: ${impactScore}/100]`;
                }
              }

              // 2. LCARS Stat-Bars
              if (statBarsBox) {
                statBarsBox.style.display = 'block';
                const inBar = document.getElementById('fantasyProposalInBar');
                const outBar = document.getElementById('fantasyProposalOutBar');
                const inBarLabel = document.getElementById('fantasyProposalInBarLabel');
                const inBarMeta = document.getElementById('fantasyProposalInBarMeta');
                const outBarLabel = document.getElementById('fantasyProposalOutBarLabel');
                const outBarMeta = document.getElementById('fantasyProposalOutBarMeta');

                if (inBar) inBar.style.width = `${inWidth}%`;
                if (outBar) outBar.style.width = `${outWidth}%`;
                if (inBarLabel) inBarLabel.textContent = `(+) IN: ${prop.player_in_name} (${prop.player_in_position || 'FA'})`;
                if (inBarMeta) inBarMeta.textContent = `${inPts.toFixed(1)} PTS | IMPACT: ${impactScore}/100`;
                if (outBarLabel) outBarLabel.textContent = `(-) OUT: ${prop.player_out_name} (${prop.player_out_position || 'BENCH'})`;
                if (outBarMeta) outBarMeta.textContent = `${outPts.toFixed(1)} PTS`;
              }
            } else {
              addDropBox.style.display = 'none';
              if (statusTagsBox) statusTagsBox.style.display = 'none';
              if (statBarsBox) statBarsBox.style.display = 'none';
            }
          }
          if (labelEl) {
            labelEl.textContent = isAddDrop
              ? '🔁 DROP/ADD-VORSCHLAG // FREIGABE ERFORDERLICH'
              : '⚠️ KI-EMPFEHLUNG // FREIGABE ERFORDERLICH';
          }

          if (confEl) {
            const confPct = Math.round((prop.confidence || 0.9) * 100);
            confEl.textContent = `KONFIDENZ: ${confPct}%`;
          }

          if (applyBtn) {
            applyBtn.disabled = false;
            applyBtn.textContent = '⚡ FREIGEBEN';
            applyBtn.style.opacity = '1';
            applyBtn.style.background = '#44dd88';
            applyBtn.style.color = '#000';
            applyBtn.onclick = () => applyFantasyProposal(prop.id);
          }
          if (dismissBtn) {
            dismissBtn.disabled = false;
            dismissBtn.textContent = '✕ ABLEHNEN';
            dismissBtn.onclick = () => dismissFantasyProposal(prop.id);
          }
        } else {
          banner.style.display = 'none';
        }
      }

      // League & Team info
      if (document.getElementById('fantasySectionTitle') && data.league_name) {
        document.getElementById('fantasySectionTitle').textContent = `LCARS SUBRAUM RELAY // ${data.league_name.toUpperCase()} LIGA`;
      }
      if (document.getElementById('fantasyCardTeamName')) {
        document.getElementById('fantasyCardTeamName').textContent = data.team_name || 'NORDERSTEDT RAILSGUNS';
      }
      if (document.getElementById('fantasyCardLeagueName')) {
        document.getElementById('fantasyCardLeagueName').textContent = data.league_name || 'Incomplete Pass';
      }
      if (document.getElementById('fantasyCardRank')) {
        document.getElementById('fantasyCardRank').textContent = `RANG #${data.my_rank || '--'}`;
      }

      // My team record & points in standings
      const myTeamStanding = (data.standings || []).find(s => s.is_my_team);
      if (myTeamStanding) {
        if (document.getElementById('fantasyCardRecord')) {
          document.getElementById('fantasyCardRecord').textContent = `(${myTeamStanding.wins}-${myTeamStanding.losses}-${myTeamStanding.ties})`;
        }
        if (document.getElementById('fantasyCardTotalPoints')) {
          document.getElementById('fantasyCardTotalPoints').textContent = `${Number(myTeamStanding.points_for).toFixed(1)} PTS`;
        }
      }

      if (document.getElementById('fantasyCardWeek')) {
        document.getElementById('fantasyCardWeek').textContent = `WEEK ${data.current_week || 1}`;
      }

      // Matchup
      if (data.matchup) {
        const m = data.matchup;
        if (document.getElementById('fantasyMatchupWeekBadge')) {
          document.getElementById('fantasyMatchupWeekBadge').textContent = `WEEK ${m.week}`;
        }
        if (document.getElementById('fantasyMatchupMyName')) {
          document.getElementById('fantasyMatchupMyName').textContent = m.my_team.name;
        }
        if (document.getElementById('fantasyMatchupMyScore')) {
          document.getElementById('fantasyMatchupMyScore').textContent = Number(m.my_team.score).toFixed(1);
        }
        if (document.getElementById('fantasyMatchupMyProj')) {
          document.getElementById('fantasyMatchupMyProj').textContent = m.my_team.projected != null ? Number(m.my_team.projected).toFixed(1) : '--';
        }
        if (document.getElementById('fantasyMatchupMyWinProb')) {
          document.getElementById('fantasyMatchupMyWinProb').textContent = m.my_team.win_prob;
        }

        if (document.getElementById('fantasyMatchupOppName')) {
          document.getElementById('fantasyMatchupOppName').textContent = m.opponent.name;
        }
        if (document.getElementById('fantasyMatchupOppScore')) {
          document.getElementById('fantasyMatchupOppScore').textContent = Number(m.opponent.score).toFixed(1);
        }
        if (document.getElementById('fantasyMatchupOppProj')) {
          document.getElementById('fantasyMatchupOppProj').textContent = m.opponent.projected != null ? Number(m.opponent.projected).toFixed(1) : '--';
        }
        if (document.getElementById('fantasyMatchupOppWinProb')) {
          document.getElementById('fantasyMatchupOppWinProb').textContent = m.opponent.win_prob;
        }

        // Win prob bar
        if (document.getElementById('fantasyProbLabelMy')) {
          document.getElementById('fantasyProbLabelMy').textContent = `${m.my_team.name}: ${m.my_team.win_prob}%`;
        }
        if (document.getElementById('fantasyProbLabelOpp')) {
          document.getElementById('fantasyProbLabelOpp').textContent = `${m.opponent.name}: ${m.opponent.win_prob}%`;
        }
        if (document.getElementById('fantasyProbBarMy')) {
          document.getElementById('fantasyProbBarMy').style.width = `${Math.max(5, Math.min(95, m.my_team.win_prob))}%`;
        }
        if (document.getElementById('fantasyProbBarOpp')) {
          document.getElementById('fantasyProbBarOpp').style.width = `${Math.max(5, Math.min(95, m.opponent.win_prob))}%`;
        }
      }

      // Roster Table
      const rosterBody = document.getElementById('fantasyRosterBody');
      if (rosterBody && data.roster) {
        window.currentFantasyRoster = data.roster;
        renderFantasyRosterRows();
      }

      // Standings Table
      const standingsBody = document.getElementById('fantasyStandingsBody');
      if (standingsBody && data.standings) {
        let html = '';
        data.standings.forEach((s, idx) => {
          const isMe = s.is_my_team;
          const rowBg = isMe ? 'background:rgba(235,148,58,0.18); border-left:3px solid var(--c-primary);' : 'border-bottom:1px solid rgba(255,255,255,0.06);';
          const nameColor = isMe ? 'var(--c-gold)' : '#fff';
          const fontW = isMe ? 'font-weight:700;' : '';

          html += `<tr style="${rowBg} font-family:var(--mono-family);">
            <td style="padding:0.4rem 0.3rem; color:var(--c-primary); font-weight:700;">#${idx + 1}</td>
            <td style="padding:0.4rem 0.4rem; font-family:var(--font-family); ${fontW} color:${nameColor};">
              ${s.name} ${isMe ? '<span style="font-size:0.75rem; color:var(--c-primary); margin-left:4px;">★ MEIN TEAM</span>' : ''}
            </td>
            <td style="padding:0.4rem 0.4rem; text-align:center; color:#ccc;">${s.wins}-${s.losses}-${s.ties}</td>
            <td style="padding:0.4rem 0.4rem; text-align:right; font-weight:700; color:var(--c-blue);">${Number(s.points_for).toFixed(1)}</td>
            <td style="padding:0.4rem 0.4rem; text-align:right; color:#888;">${Number(s.points_against).toFixed(1)}</td>
          </tr>`;
        });
        standingsBody.innerHTML = html;
      }

      // Matchup History Grid
      if (data.matchup_history) {
        renderFantasyMatchupHistory(data.matchup_history, data.current_week);
      }

    } catch (e) {
      console.error('ESPN Fantasy Ladefehler:', e);
      const badge = document.getElementById('fantasyCountdownBadge');
      if (badge) {
        badge.textContent = '● FEHLER BEIM ABRUF';
        badge.style.color = 'var(--c-red)';
        badge.style.borderColor = 'var(--c-red)';
      }
    } finally {
      isFantasyLoading = false;
      fantasyCountdownSeconds = 30;
      updateFantasyCountdownUI();
    }
  }

  // Auto-Refresh für Fantasy (sekündlicher Countdown, alle 30s Refresh)
  let fantasyAutoRefreshTimer = null;
  function startFantasyAutoRefresh() {
    if (fantasyAutoRefreshTimer) clearInterval(fantasyAutoRefreshTimer);
    fantasyCountdownSeconds = 30;
    updateFantasyCountdownUI();

    fantasyAutoRefreshTimer = setInterval(() => {
      const sec = document.getElementById('section-fantasy');
      const isVisible = sec && sec.classList.contains('active-section') && !document.hidden;

      if (!isVisible) {
        fantasyCountdownSeconds = 30;
        return;
      }

      fantasyCountdownSeconds--;
      if (botNextRunSeconds !== null && currentFantasyMode !== 'manual') {
        botNextRunSeconds = Math.max(0, botNextRunSeconds - 1);
        updateFantasyBotCountdownUI();
      }
      if (fantasyCountdownSeconds <= 0) {
        fantasyCountdownSeconds = 30;
        updateFantasyCountdownUI();
        loadFantasyData(false);
      } else {
        updateFantasyCountdownUI();
      }
    }, 1000);
  }

  // --- FANTASY ROSTER SWAP & LINEUP MANAGEMENT ---
  let fantasySwapSelectedPlayerId = null;
  let isFantasySwapping = false;

  function isFantasySlotEligible(player, targetSlotId) {
    if (!player) return false;
    const targetId = Number(targetSlotId);
    // Bench (slot 20) is always allowed for every player
    if (targetId === 20) return true;
    // IR (slot 21) only allowed for OUT or INJURY_RESERVE
    if (targetId === 21) {
      const isOut = (player.injury === 'OUT' || player.injury === 'INJURY_RESERVE');
      if (!isOut) return false;
      if (Array.isArray(player.eligible_slots) && player.eligible_slots.length > 0) {
        return player.eligible_slots.map(Number).includes(21);
      }
      return true;
    }
    // Check player's eligible_slots array
    if (Array.isArray(player.eligible_slots) && player.eligible_slots.length > 0) {
      return player.eligible_slots.map(Number).includes(targetId);
    }
    // Fallback based on position name
    const pos = (player.position || '').toUpperCase();
    if (pos === 'QB' && targetId === 0) return true;
    if (pos === 'RB' && (targetId === 2 || targetId === 3 || targetId === 23)) return true;
    if (pos === 'WR' && (targetId === 3 || targetId === 4 || targetId === 5 || targetId === 23)) return true;
    if (pos === 'TE' && (targetId === 5 || targetId === 6 || targetId === 23)) return true;
    if (pos === 'K' && targetId === 17) return true;
    if ((pos === 'D/ST' || pos === 'DST') && targetId === 16) return true;
    return false;
  }

  function canSwapFantasyPlayers(playerA, playerB) {
    if (!playerA || !playerB) return false;
    if (playerA.player_id === playerB.player_id) return false;
    if (playerA.is_locked || playerB.is_locked) return false;
    return isFantasySlotEligible(playerA, playerB.slot_id) && isFantasySlotEligible(playerB, playerA.slot_id);
  }

  function renderFantasyMatchupHistory(matchupHistory, currentWeek) {
    const grid = document.getElementById('fantasyMatchupHistoryGrid');
    if (!grid) return;
    if (!Array.isArray(matchupHistory) || matchupHistory.length === 0) {
      grid.innerHTML = '<div style="padding:1rem; text-align:center; color:#888; grid-column:1/-1;">Keine Spielplan- oder Historiedaten verfügbar.</div>';
      return;
    }

    let html = '';
    matchupHistory.forEach(m => {
      const isCurrent = (m.week === currentWeek);
      let statusColor = '#888';
      let statusBg = 'rgba(255,255,255,0.08)';
      let statusText = m.result || 'UPCOMING';

      if (m.result === 'WIN') {
        statusColor = 'var(--c-green, #4ade80)';
        statusBg = 'rgba(74, 222, 128, 0.15)';
      } else if (m.result === 'LOSS') {
        statusColor = 'var(--c-red, #f87171)';
        statusBg = 'rgba(248, 113, 113, 0.15)';
      } else if (m.result === 'TIE') {
        statusColor = 'var(--c-butterscotch, #fbbf24)';
        statusBg = 'rgba(251, 191, 36, 0.15)';
      } else if (m.result === 'LIVE') {
        statusColor = 'var(--c-blue, #38bdf8)';
        statusBg = 'rgba(56, 189, 248, 0.2)';
      }

      const scoreDisplay = (m.my_score !== null && m.opp_score !== null)
        ? `<span style="font-weight:700; color:#fff;">${Number(m.my_score).toFixed(1)}</span> <span style="color:#666;">:</span> <span style="color:#aaa;">${Number(m.opp_score).toFixed(1)}</span>`
        : '<span style="color:#666; font-size:0.8rem;">NOCH NICHT GESPIELT</span>';

      const homeAwayPrefix = m.is_home ? 'vs' : '@';
      const currentBorder = isCurrent ? 'border:1px solid var(--c-primary); box-shadow:0 0 8px rgba(235,148,58,0.25);' : 'border:1px solid rgba(255,255,255,0.08);';

      html += `
        <div style="background:rgba(0,0,0,0.45); border-radius:8px; padding:0.65rem 0.85rem; display:flex; flex-direction:column; gap:0.4rem; ${currentBorder}">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <span style="font-family:var(--font-family); font-size:0.75rem; font-weight:700; color:var(--c-primary); letter-spacing:0.5px;">
              WOCHE ${m.week}${isCurrent ? ' <span style="font-size:0.65rem; color:var(--c-gold); margin-left:4px;">● AKTUELL</span>' : ''}
            </span>
            <span style="font-size:0.7rem; font-weight:700; padding:2px 7px; border-radius:4px; color:${statusColor}; background:${statusBg}; letter-spacing:0.5px;">
              ${statusText}
            </span>
          </div>
          <div style="display:flex; justify-content:space-between; align-items:baseline; margin-top:0.1rem;">
            <div style="font-size:0.85rem; font-family:var(--font-family); color:#ddd; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:65%;">
              <span style="color:#777; font-size:0.75rem; margin-right:3px;">${homeAwayPrefix}</span>${m.opponent_name || 'Gegner'}
            </div>
            <div style="font-family:var(--mono-family); font-size:0.9rem; text-align:right;">
              ${scoreDisplay}
            </div>
          </div>
        </div>
      `;
    });

    grid.innerHTML = html;
  }

  function renderFantasyRosterRows() {
    const rosterBody = document.getElementById('fantasyRosterBody');
    if (!rosterBody) return;
    const roster = window.currentFantasyRoster || [];
    if (roster.length === 0) {
      rosterBody.innerHTML = '<tr><td colspan="7" style="padding:1rem; text-align:center; color:#888;">Keine Kaderdaten vorhanden.</td></tr>';
      return;
    }

    const selectedPlayer = fantasySwapSelectedPlayerId != null
      ? roster.find(p => p.player_id === fantasySwapSelectedPlayerId)
      : null;

    const banner = document.getElementById('fantasySwapStatusBanner');
    const bannerText = document.getElementById('fantasySwapStatusText');

    if (selectedPlayer) {
      if (banner) banner.style.display = 'flex';
      if (bannerText) {
        const slotName = selectedPlayer.slot === 'BENCH' ? 'BE' : selectedPlayer.slot;
        bannerText.textContent = `Tausche ${selectedPlayer.name} (${slotName}) — Wähle Zielspieler (HERE)...`;
      }
    } else {
      if (banner) banner.style.display = 'none';
    }

    let html = '';
    let benchStarted = false;

    roster.forEach(p => {
      if (!p.is_starter && !benchStarted) {
        benchStarted = true;
        html += `<tr style="border-top:2px solid var(--c-primary); background:rgba(255,255,255,0.03);">
          <td colspan="7" style="padding:0.4rem; font-size:0.75rem; color:var(--c-gold); font-weight:700; letter-spacing:0.08em;">-- BENCH & RESERVES --</td>
        </tr>`;
      }

      let injBadge = '<span style="color:#44dd88; font-size:0.75rem;">AKTIV</span>';
      if (p.injury === 'QUESTIONABLE') {
        injBadge = '<span style="color:var(--c-gold); font-weight:700; font-size:0.75rem;">QUESTIONABLE</span>';
      } else if (p.injury === 'DOUBTFUL') {
        injBadge = '<span style="color:var(--c-butterscotch); font-weight:700; font-size:0.75rem;">DOUBTFUL</span>';
      } else if (p.injury === 'OUT') {
        injBadge = '<span style="color:var(--c-red); font-weight:700; font-size:0.75rem;">OUT</span>';
      } else if (p.injury === 'INJURY_RESERVE') {
        injBadge = '<span style="color:var(--c-secondary); font-weight:700; font-size:0.75rem;">IR</span>';
      }

      const slotColor = p.is_starter ? 'var(--c-primary)' : '#888';
      const pointsColor = (p.actual > 0) ? 'var(--c-gold)' : '#aaa';
      const isRecentScore = !!p.is_recently_scored;
      const scoreBadge = isRecentScore 
        ? `<span style="display:inline-block; margin-left:6px; background:#44dd88; color:#000; font-weight:800; font-size:0.7rem; padding:1px 5px; border-radius:4px; vertical-align:middle;" title="Punkte vor ca. ${p.gain_minutes_ago || 1} Min. erhalten">▲ +${p.score_gain || ''}</span>` 
        : '';

      const slotLabel = p.slot === 'BENCH' ? 'BE' : p.slot;
      const teamPosLabel = p.position ? `${p.position} / ${p.pro_team}` : p.pro_team;

      const isSelected = selectedPlayer && selectedPlayer.player_id === p.player_id;
      const isCompatible = selectedPlayer && !isSelected && canSwapFantasyPlayers(selectedPlayer, p);
      const isIncompatible = selectedPlayer && !isSelected && !isCompatible;

      let rowStyle = 'border-bottom:1px solid rgba(255,255,255,0.06); font-family:var(--mono-family);';
      if (isSelected) {
        rowStyle += ' background:rgba(255,180,0,0.22); border-left:3px solid var(--c-gold);';
      } else if (isCompatible) {
        rowStyle += ' background:rgba(68,221,136,0.08); border-left:3px solid #44dd88;';
      } else if (isIncompatible) {
        rowStyle += ' opacity:0.38;';
      }

      let actionBtnHtml = '';
      if (!selectedPlayer) {
        if (p.is_locked) {
          actionBtnHtml = `<button type="button" class="lcars-btn-pill" disabled style="opacity:0.4; cursor:not-allowed; padding:0.2rem 0.5rem; font-size:0.75rem; background:#333; color:#777; border:1px solid #444;" title="Spieler ist gelockt">LOCK</button>`;
        } else {
          actionBtnHtml = `<button type="button" class="lcars-btn-pill" onclick="startFantasySwap(${p.player_id})" style="padding:0.2rem 0.6rem; font-size:0.75rem; background:rgba(235,148,58,0.2); color:var(--c-primary); border:1px solid var(--c-primary); cursor:pointer;">SWAP</button>`;
        }
      } else {
        if (isSelected) {
          actionBtnHtml = `<button type="button" class="lcars-btn-pill" onclick="cancelFantasySwap()" style="padding:0.2rem 0.6rem; font-size:0.75rem; background:var(--c-gold); color:#000; font-weight:700; border:1px solid var(--c-gold); cursor:pointer;" title="Klick zum Abbrechen">AKTIV</button>`;
        } else if (isCompatible) {
          actionBtnHtml = `<button type="button" class="lcars-btn-pill" onclick="executeFantasySwap(${p.player_id})" style="padding:0.2rem 0.6rem; font-size:0.75rem; background:#44dd88; color:#000; font-weight:700; border:1px solid #44dd88; cursor:pointer;" title="Hier einwechseln">HERE</button>`;
        } else {
          actionBtnHtml = `<button type="button" class="lcars-btn-pill" disabled style="padding:0.2rem 0.5rem; font-size:0.75rem; opacity:0.3; cursor:not-allowed; background:#222; color:#555; border:1px solid #333;" title="${p.is_locked ? 'Spieler ist gelockt' : 'Inkompatible Position'}">--</button>`;
        }
      }

      const rowClass = isRecentScore ? 'class="player-scored-highlight"' : '';
      html += `<tr ${rowClass} style="${rowStyle}">
        <td style="padding:0.4rem 0.3rem; font-weight:700; color:${slotColor};">${slotLabel}</td>
        <td style="padding:0.4rem 0.4rem; font-family:var(--font-family); font-weight:600; color:#fff;">${p.name}${scoreBadge}</td>
        <td style="padding:0.4rem 0.3rem; color:var(--c-blue);">${teamPosLabel}</td>
        <td style="padding:0.4rem 0.3rem;">${injBadge}</td>
        <td style="padding:0.4rem 0.4rem; text-align:right; color:#888;">${p.projected != null ? Number(p.projected).toFixed(1) : '--'}</td>
        <td style="padding:0.4rem 0.4rem; text-align:right; font-weight:700; color:${isRecentScore ? '#44dd88' : pointsColor}; font-size:0.95rem;">${Number(p.actual).toFixed(1)}</td>
        <td style="padding:0.4rem 0.4rem; text-align:center;">${actionBtnHtml}</td>
      </tr>`;
    });

    rosterBody.innerHTML = html;
  }

  function startFantasySwap(playerId) {
    if (isFantasySwapping) return;
    const roster = window.currentFantasyRoster || [];
    const player = roster.find(p => p.player_id === playerId);
    if (!player || player.is_locked) return;

    fantasySwapSelectedPlayerId = playerId;
    if (typeof playLcarsBeep === 'function') playLcarsBeep(900, 300);
    renderFantasyRosterRows();
  }

  function cancelFantasySwap() {
    if (isFantasySwapping) return;
    fantasySwapSelectedPlayerId = null;
    const banner = document.getElementById('fantasySwapStatusBanner');
    if (banner) banner.style.display = 'none';
    if (typeof playLcarsBeep === 'function') playLcarsBeep(600, 200);
    renderFantasyRosterRows();
  }

  async function executeFantasySwap(targetPlayerId) {
    if (isFantasySwapping || !fantasySwapSelectedPlayerId) return;
    const roster = window.currentFantasyRoster || [];
    const playerA = roster.find(p => p.player_id === fantasySwapSelectedPlayerId);
    const playerB = roster.find(p => p.player_id === targetPlayerId);

    if (!playerA || !playerB) {
      cancelFantasySwap();
      return;
    }

    isFantasySwapping = true;
    const bannerText = document.getElementById('fantasySwapStatusText');
    if (bannerText) {
      bannerText.textContent = `Tausche ${playerA.name} ⮂ ${playerB.name}...`;
    }

    try {
      const payload = {
        items: [
          { playerId: playerA.player_id, toSlotId: playerB.slot_id, toLineupSlotId: playerB.slot_id },
          { playerId: playerB.player_id, toSlotId: playerA.slot_id, toLineupSlotId: playerA.slot_id }
        ],
        dry_run: false
      };

      const resp = await fetch('/api/espn/lineup/move', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const res = await resp.json();
      if (resp.ok && res.success) {
        if (typeof playLcarsAcknowledge === 'function') {
          playLcarsAcknowledge();
        } else if (typeof playLcarsBeep === 'function') {
          playLcarsBeep(1200, 400);
        }
        fantasySwapSelectedPlayerId = null;
        const banner = document.getElementById('fantasySwapStatusBanner');
        if (banner) banner.style.display = 'none';
        if (typeof loadFantasyData === 'function') {
          loadFantasyData(true);
        }
      } else {
        if (typeof playLcarsBeep === 'function') playLcarsBeep(300, 300);
        alert('Tausch fehlgeschlagen: ' + (res.error || res.message || 'Serverfehler'));
        cancelFantasySwap();
      }
    } catch (e) {
      if (typeof playLcarsBeep === 'function') playLcarsBeep(300, 300);
      alert('Netzwerkfehler beim Roster-Swap: ' + e.message);
      cancelFantasySwap();
    } finally {
      isFantasySwapping = false;
    }
  }

  window.renderFantasyRosterRows = renderFantasyRosterRows;
  window.startFantasySwap = startFantasySwap;
  window.cancelFantasySwap = cancelFantasySwap;
  window.executeFantasySwap = executeFantasySwap;

  // ===========================================================================
  // HOME ASSISTANT CONTROLLER
  // ===========================================================================
  let haCachedData = null;
  let haActiveRoomFilter = 'all';
  let haCountdownSeconds = 15;
  let isHaLoading = false;
  let haAutoRefreshTimer = null;

  function updateHaCountdownUI() {
    const badge = document.getElementById('haCountdownBadge');
    if (!badge) return;
    if (isHaLoading) {
      badge.textContent = '● LÄDT DATEN...';
      badge.style.color = 'var(--c-primary)';
    } else {
      badge.textContent = `AUTO-REFRESH: ${haCountdownSeconds}S`;
      badge.style.color = '#888';
    }
  }

  async function checkHomeAssistantConfig() {
    try {
      const resp = await fetch('/api/homeassistant/config');
      if (!resp.ok) return;
      const data = await resp.json();

      const btn = document.getElementById('btn-cat-homeassistant');
      const cfgName = (data.name || 'ASSISTANT').toUpperCase();

      if (data.configured && data.enabled) {
        if (btn) {
          btn.style.display = 'flex';
          btn.textContent = cfgName;
        }
        CATEGORY_NAMES['homeassistant'] = 'LCARS HAUSSTEUERUNG // ' + cfgName;
        const secTitle = document.getElementById('haSectionTitle');
        if (secTitle) secTitle.textContent = 'LCARS HAUSSTEUERUNG // ' + cfgName;
      } else {
        if (btn) btn.style.display = 'none';
      }

      // Populate form in Config section
      const urlInp = document.getElementById('cfgHaUrl');
      const nameInp = document.getElementById('cfgHaName');
      const userInp = document.getElementById('cfgHaUser');
      const passInp = document.getElementById('cfgHaPass');
      const tokInp = document.getElementById('cfgHaToken');
      const enInp = document.getElementById('cfgHaEnabled');
      const badge = document.getElementById('cfgHaBadge');
      const tokStatus = document.getElementById('cfgHaTokenStatus');
      const statusMsg = document.getElementById('cfgHaStatusMsg');

      if (urlInp && data.url) urlInp.value = data.url;
      if (nameInp && data.name) nameInp.value = data.name;
      if (userInp && data.username) userInp.value = data.username;
      if (passInp && data.has_creds) passInp.value = '********';
      if (tokInp && data.token_masked) tokInp.placeholder = data.token_masked;
      if (enInp) enInp.checked = data.enabled !== false;

      if (badge && statusMsg) {
        if (data.configured) {
          badge.className = 'badge-status badge-online';
          badge.textContent = 'ONLINE';
          statusMsg.textContent = 'Verbindung konfiguriert';
        } else {
          badge.className = 'badge-status badge-warn';
          badge.textContent = 'UNVOLLSTÄNDIG';
          statusMsg.textContent = 'Zugangsdaten fehlen oder deaktiviert';
        }
      }

      if (tokStatus) {
        if (data.has_token) {
          tokStatus.textContent = '● TOKEN AKTIV (' + (data.token_masked || 'GÜLTIG') + ')';
          tokStatus.style.color = '#44dd88';
        } else if (data.has_creds) {
          tokStatus.textContent = '● BENUTZER: ' + data.username;
          tokStatus.style.color = 'var(--c-primary)';
        } else {
          tokStatus.textContent = 'KEIN TOKEN';
          tokStatus.style.color = '#888';
        }
      }
    } catch(e) {
      console.warn('Home Assistant Config Check Error:', e);
    }
  }

  async function saveHomeAssistantConfig(e) {
    if (e) e.preventDefault();
    playLcarsBeep(980, 1400);

    const url = document.getElementById('cfgHaUrl')?.value?.trim();
    const name = document.getElementById('cfgHaName')?.value?.trim() || 'Assistant';
    const username = document.getElementById('cfgHaUser')?.value?.trim() || '';
    const password = document.getElementById('cfgHaPass')?.value?.trim() || '';
    const token = document.getElementById('cfgHaToken')?.value?.trim() || '';
    const enabled = document.getElementById('cfgHaEnabled')?.checked ?? true;

    const payload = { url, name, username, password, token, enabled };
    const msgEl = document.getElementById('cfgHaSaveMsg');

    try {
      const resp = await fetch('/api/config/homeassistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const res = await resp.json();
      if (res.success) {
        if (msgEl) {
          msgEl.style.display = 'block';
          msgEl.style.color = 'var(--c-primary)';
          msgEl.textContent = '✓ HOME ASSISTANT KONFIGURATION ERFOLGREICH GESPEICHERT';
          setTimeout(() => { msgEl.style.display = 'none'; }, 4000);
        }
        playLcarsBeep(1400, 2100);
        await checkHomeAssistantConfig();
        loadHomeAssistantData(true);
      } else {
        throw new Error(res.error || 'Fehler beim Speichern');
      }
    } catch(err) {
      if (msgEl) {
        msgEl.style.display = 'block';
        msgEl.style.color = 'var(--c-red)';
        msgEl.textContent = '✗ FEHLER: ' + err.message;
      }
      playLcarsBeep(440, 220);
    }
  }

  async function testHomeAssistantConnection() {
    playLcarsBeep(980, 1400);
    const btn = document.getElementById('btnTestHa');
    if (btn) btn.disabled = true;

    const badge = document.getElementById('cfgHaBadge');
    const msg = document.getElementById('cfgHaStatusMsg');
    if (badge) {
      badge.className = 'badge-status badge-warn';
      badge.textContent = 'TESTET...';
    }

    const url = document.getElementById('cfgHaUrl')?.value?.trim();
    const username = document.getElementById('cfgHaUser')?.value?.trim();
    const password = document.getElementById('cfgHaPass')?.value?.trim();
    const token = document.getElementById('cfgHaToken')?.value?.trim();

    try {
      const resp = await fetch('/api/homeassistant/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, username, password, token })
      });
      const data = await resp.json();
      if (data.success) {
        if (badge) {
          badge.className = 'badge-status badge-online';
          badge.textContent = 'ONLINE';
        }
        if (msg) msg.textContent = '✓ ' + (data.message || 'Verbindung erfolgreich');
        playLcarsBeep(1400, 2100);
      } else {
        if (badge) {
          badge.className = 'badge-status badge-offline';
          badge.textContent = 'FEHLER';
        }
        if (msg) msg.textContent = '✗ ' + (data.error || 'Fehlgeschlagen');
        playLcarsBeep(440, 220);
      }
    } catch(err) {
      if (badge) {
        badge.className = 'badge-status badge-offline';
        badge.textContent = 'OFFLINE';
      }
      if (msg) msg.textContent = '✗ ' + err.message;
      playLcarsBeep(440, 220);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function loadHomeAssistantData(force = false) {
    if (isHaLoading && !force) return;
    isHaLoading = true;
    updateHaCountdownUI();

    try {
      const resp = await fetch('/api/homeassistant/data');
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const data = await resp.json();

      if (data.success) {
        haCachedData = data;
        renderHaRooms();
        const liveBadge = document.getElementById('haLiveBadge');
        const statsBadge = document.getElementById('haStatsBadge');
        if (liveBadge) {
          liveBadge.className = 'badge-status badge-online';
          liveBadge.textContent = '● ONLINE';
        }
        if (statsBadge && data.stats) {
          statsBadge.textContent = `${data.stats.areas_count} RÄUME // ${data.stats.total_entities} ENTITIES (${data.stats.active_count} AKTIV)`;
        }
      } else {
        const container = document.getElementById('haRoomsContainer');
        if (container) {
          container.innerHTML = `
            <div class="ha-room-card" style="border-left-color:var(--c-red); text-align:center; padding:2.5rem 1.5rem;">
              <div style="font-size:2.2rem; margin-bottom:0.6rem;">⚠️</div>
              <div style="font-size:1.3rem; font-weight:700; color:var(--c-red); margin-bottom:0.5rem;">HOME ASSISTANT NICHT ERREICHBAR</div>
              <div style="color:#bbb; font-family:var(--mono-family); max-width:500px; margin:0 auto 1.2rem auto;">${escapeHtml(data.error || 'Bitte Zugangsdaten in der Config prüfen.')}</div>
              <button class="left-action-btn" onclick="switchCategory('config')" style="display:inline-flex; border-color:var(--c-gold); color:var(--c-gold);">
                ⚙️ ZUR CONFIG GEHEN
              </button>
            </div>
          `;
        }
        const liveBadge = document.getElementById('haLiveBadge');
        if (liveBadge) {
          liveBadge.className = 'badge-status badge-offline';
          liveBadge.textContent = 'OFFLINE';
        }
      }
    } catch(err) {
      console.warn('loadHomeAssistantData error:', err);
      const liveBadge = document.getElementById('haLiveBadge');
      if (liveBadge) {
        liveBadge.className = 'badge-status badge-offline';
        liveBadge.textContent = 'OFFLINE';
      }
    } finally {
      isHaLoading = false;
      haCountdownSeconds = 15;
      updateHaCountdownUI();
    }
  }

  function setHaRoomFilter(roomId) {
    haActiveRoomFilter = roomId;
    playLcarsBeep(980, 1400);

    document.querySelectorAll('#haRoomFilterBar button').forEach(b => {
      b.classList.remove('active-room-filter');
      b.style.borderColor = 'rgba(255,255,255,0.2)';
      b.style.color = '#bbb';
    });
    const curBtn = document.getElementById('ha-room-btn-' + roomId);
    if (curBtn) {
      curBtn.classList.add('active-room-filter');
      curBtn.style.borderColor = 'var(--c-primary)';
      curBtn.style.color = 'var(--c-primary)';
    }
    filterHaEntities();
  }

  function filterHaEntities() {
    const domain = document.getElementById('haDomainFilter')?.value || 'all';
    const search = (document.getElementById('haSearchInput')?.value || '').toLowerCase().trim();

    document.querySelectorAll('.ha-room-card').forEach(roomCard => {
      const roomId = roomCard.getAttribute('data-room-id');
      const roomMatch = (haActiveRoomFilter === 'all' || haActiveRoomFilter === roomId);

      let visibleInRoom = 0;
      roomCard.querySelectorAll('.ha-entity-tile').forEach(tile => {
        const tDomain = tile.getAttribute('data-domain');
        const tName = (tile.getAttribute('data-name') || '').toLowerCase();
        const tId = (tile.getAttribute('data-entity-id') || '').toLowerCase();
        const tControllable = tile.getAttribute('data-controllable') === 'true';

        let domainMatch = true;
        if (domain === 'controllable') {
          domainMatch = tControllable;
        } else if (domain !== 'all') {
          domainMatch = (tDomain === domain);
        }

        const searchMatch = !search || tName.includes(search) || tId.includes(search);

        if (domainMatch && searchMatch) {
          tile.style.display = 'flex';
          visibleInRoom++;
        } else {
          tile.style.display = 'none';
        }
      });

      if (roomMatch && visibleInRoom > 0) {
        roomCard.style.display = 'block';
      } else {
        roomCard.style.display = 'none';
      }
    });
  }

  function renderHaRooms() {
    if (!haCachedData) return;
    const areas = haCachedData.areas || [];
    const unassigned = haCachedData.unassigned || [];
    const container = document.getElementById('haRoomsContainer');
    const filterBar = document.getElementById('haRoomFilterBar');

    if (!container || !filterBar) return;

    // 1. Build Filter Tabs
    let filterHtml = `
      <button class="left-action-btn ${haActiveRoomFilter === 'all' ? 'active-room-filter' : ''}" onclick="setHaRoomFilter('all')" id="ha-room-btn-all" style="padding:0.3rem 0.75rem; font-size:0.82rem; ${haActiveRoomFilter === 'all' ? 'border-color:var(--c-primary); color:var(--c-primary);' : 'border-color:rgba(255,255,255,0.2); color:#bbb;'}">
        ALLE RÄUME (${areas.length})
      </button>
    `;

    areas.forEach(a => {
      const isActive = (haActiveRoomFilter === a.id);
      filterHtml += `
        <button class="left-action-btn ${isActive ? 'active-room-filter' : ''}" onclick="setHaRoomFilter('${escapeHtml(a.id)}')" id="ha-room-btn-${escapeHtml(a.id)}" style="padding:0.3rem 0.75rem; font-size:0.82rem; ${isActive ? 'border-color:var(--c-primary); color:var(--c-primary);' : 'border-color:rgba(255,255,255,0.2); color:#bbb;'}">
          ${escapeHtml(a.icon || '🚪')} ${escapeHtml(a.name.toUpperCase())} (${a.entities.length})
        </button>
      `;
    });

    if (unassigned.length > 0) {
      const isUn = (haActiveRoomFilter === 'unassigned');
      filterHtml += `
        <button class="left-action-btn ${isUn ? 'active-room-filter' : ''}" onclick="setHaRoomFilter('unassigned')" id="ha-room-btn-unassigned" style="padding:0.3rem 0.75rem; font-size:0.82rem; ${isUn ? 'border-color:var(--c-primary); color:var(--c-primary);' : 'border-color:rgba(255,255,255,0.2); color:#bbb;'}">
          🌐 WEITERE (${unassigned.length})
        </button>
      `;
    }

    filterBar.innerHTML = filterHtml;

    // 2. Build Room Cards & Entity Grids
    let roomsHtml = '';

    areas.forEach(a => {
      const lightEntities = a.entities.filter(e => e.domain === 'light');
      const hasLights = lightEntities.length > 0;
      const anyLightOn = lightEntities.some(e => e.state === 'on');

      roomsHtml += `
        <div class="ha-room-card" data-room-id="${escapeHtml(a.id)}">
          <div class="ha-room-header">
            <div class="ha-room-title">
              <span>${escapeHtml(a.icon || '🚪')}</span>
              <span>${escapeHtml(a.name)}</span>
              <span style="font-size:0.8rem; color:var(--c-gold); font-family:var(--mono-family); font-weight:normal; margin-left:0.5rem;">
                (${a.active_count > 0 ? a.active_count + ' AKTIV / ' : ''}${a.entities.length} OBJEKTE)
              </span>
            </div>
            <div style="display:flex; align-items:center; gap:0.5rem;">
              ${hasLights ? `
                <button class="left-action-btn" onclick="toggleRoomLights('${escapeHtml(a.id)}', ${!anyLightOn})" style="padding:0.25rem 0.65rem; font-size:0.75rem; border-color:${anyLightOn ? '#44dd88' : 'rgba(255,255,255,0.2)'}; color:${anyLightOn ? '#44dd88' : '#bbb'};">
                  💡 ${anyLightOn ? 'LICHTER AUS' : 'LICHTER AN'}
                </button>
              ` : ''}
            </div>
          </div>
          <div class="ha-entities-grid">
            ${a.entities.map(e => renderHaEntityTile(e)).join('')}
          </div>
        </div>
      `;
    });

    if (unassigned.length > 0) {
      roomsHtml += `
        <div class="ha-room-card" data-room-id="unassigned" style="border-left-color:var(--c-gold);">
          <div class="ha-room-header">
            <div class="ha-room-title">
              <span>🌐</span>
              <span>WEITERE GERÄTE &amp; SENSOREN</span>
              <span style="font-size:0.8rem; color:var(--c-gold); font-family:var(--mono-family); font-weight:normal; margin-left:0.5rem;">
                (${unassigned.length} OBJEKTE)
              </span>
            </div>
          </div>
          <div class="ha-entities-grid">
            ${unassigned.map(e => renderHaEntityTile(e)).join('')}
          </div>
        </div>
      `;
    }

    container.innerHTML = roomsHtml;
    filterHaEntities();
  }

  function renderHaEntityTile(e) {
    const isAuto = (e.domain === 'automation');
    const isOn = ['on', 'open', 'playing', 'cleaning'].includes(e.state);
    const isActiveState = (isOn || (e.domain === 'vacuum' && e.state !== 'docked') || (e.domain === 'climate' && e.state !== 'off'));
    
    let displayState = e.state;
    if (isAuto) {
      displayState = (e.state === 'on') ? 'AKTIV' : 'INAKTIV';
    } else if (e.state === 'on') displayState = 'AN';
    else if (e.state === 'off') displayState = 'AUS';
    else if (e.state === 'docked') displayState = 'DOCK';
    else if (e.state === 'cleaning') displayState = 'REINIGT';
    else if (e.state === 'open') displayState = 'OFFEN';
    else if (e.state === 'closed') displayState = 'ZU';
    else if (e.controls?.unit) displayState = `${e.state} ${e.controls.unit}`;

    const badgeClass = isOn ? 'ha-tile-state-badge state-on' : (isActiveState ? 'ha-tile-state-badge state-active' : 'ha-tile-state-badge');

    return `
      <div class="ha-entity-tile ${isActiveState ? 'entity-active' : ''}" 
           data-entity-id="${escapeHtml(e.entity_id)}"
           data-domain="${escapeHtml(e.domain)}"
           data-name="${escapeHtml(e.friendly_name)}"
           data-controllable="${e.controllable}"
           onclick="openHaControlModal('${escapeHtml(e.entity_id)}')">
        <div class="ha-tile-top">
          <div style="min-width:0;">
            <div class="ha-tile-name" title="${escapeHtml(e.friendly_name)}">${escapeHtml(e.friendly_name)}</div>
            <div class="ha-tile-id" title="${escapeHtml(e.entity_id)}">${escapeHtml(e.entity_id)}</div>
          </div>
          <span style="font-size:1.3rem; flex-shrink:0;">${escapeHtml(e.icon)}</span>
        </div>
        <div class="ha-tile-bottom">
          <span class="${badgeClass}">${escapeHtml(displayState)}</span>
          ${isAuto ? `
            <div style="display:flex; gap:0.35rem; align-items:center;" onclick="event.stopPropagation()">
              <button class="ha-tile-toggle-btn" style="border-color:var(--c-primary); color:var(--c-primary); padding:0.2rem 0.5rem; font-size:0.75rem;" 
                      onclick="triggerHaAutomation(event, '${escapeHtml(e.entity_id)}')" title="Automation jetzt ausführen">
                ▶ START
              </button>
              <button class="ha-tile-toggle-btn ${isOn ? 'btn-active' : ''}" 
                      onclick="toggleHaEntity(event, '${escapeHtml(e.entity_id)}', '${escapeHtml(e.domain)}')" title="${isOn ? 'Deaktivieren' : 'Aktivieren'}">
                ${isOn ? 'AUS' : 'AN'}
              </button>
            </div>
          ` : (e.controls?.can_toggle ? `
            <button class="ha-tile-toggle-btn ${isOn ? 'btn-active' : ''}" 
                    onclick="toggleHaEntity(event, '${escapeHtml(e.entity_id)}', '${escapeHtml(e.domain)}')">
              ${isOn ? 'AUS' : 'AN'}
            </button>
          ` : (e.controllable ? `
            <span style="font-size:0.75rem; color:var(--c-primary); font-family:var(--mono-family); font-weight:700;">
              STEUERN ▶
            </span>
          ` : ''))}
        </div>
      </div>
    `;
  }

  async function triggerHaAutomation(event, entityId) {
    if (event) event.stopPropagation();
    playLcarsBeep(1400, 1800);
    await callHaService('automation', 'trigger', { entity_id: entityId });
  }

  async function toggleHaEntity(event, entityId, domain) {
    if (event) event.stopPropagation();
    playLcarsBeep(1200, 1600);

    const srv = (domain === 'light' || domain === 'switch' || domain === 'input_boolean' || domain === 'automation') ? 'toggle' : 'toggle';
    await callHaService(domain, srv, { entity_id: entityId });
  }

  async function toggleRoomLights(roomId, turnOn) {
    playLcarsBeep(1200, 1600);
    if (!haCachedData) return;
    const area = haCachedData.areas.find(a => a.id === roomId);
    if (!area) return;

    const lights = area.entities.filter(e => e.domain === 'light');
    const srv = turnOn ? 'turn_on' : 'turn_off';

    for (const l of lights) {
      callHaService('light', srv, { entity_id: l.entity_id });
    }
  }

  function openHaControlModal(entityId) {
    if (!haCachedData) return;
    playLcarsBeep(980, 1400);

    let found = null;
    for (const a of (haCachedData.areas || [])) {
      found = a.entities.find(e => e.entity_id === entityId);
      if (found) break;
    }
    if (!found && haCachedData.unassigned) {
      found = haCachedData.unassigned.find(e => e.entity_id === entityId);
    }
    if (!found) return;

    const modal = document.getElementById('haControlModal');
    const iconEl = document.getElementById('haModalIcon');
    const titleEl = document.getElementById('haModalTitle');
    const eidEl = document.getElementById('haModalEntityId');
    const bodyEl = document.getElementById('haModalBody');

    if (!modal || !bodyEl) return;

    iconEl.textContent = found.icon || '💡';
    titleEl.textContent = found.friendly_name;
    eidEl.textContent = found.entity_id;

    const ctrl = found.controls || {};
    const isOn = ['on', 'open', 'playing', 'cleaning'].includes(found.state);
    let controlsHtml = '';

    // Status Banner
    controlsHtml += `
      <div style="background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.1); border-radius:8px; padding:0.85rem 1rem; margin-bottom:1.25rem; display:flex; justify-content:space-between; align-items:center;">
        <div>
          <div style="font-size:0.75rem; color:#888; text-transform:uppercase;">Aktueller Status</div>
          <div style="font-size:1.3rem; font-weight:700; color:${isOn ? '#44dd88' : 'var(--c-primary)'}; font-family:var(--mono-family); margin-top:0.2rem;">
            ${escapeHtml(found.state.toUpperCase())} ${ctrl.unit ? escapeHtml(ctrl.unit) : ''}
          </div>
        </div>
        ${ctrl.can_toggle ? `
          <div style="display:flex; gap:0.5rem;">
            <button class="left-action-btn" onclick="callHaService('${found.domain}', 'turn_off', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.4rem 0.9rem; font-size:0.85rem; border-color:${!isOn ? 'var(--c-red)' : '#666'}; color:${!isOn ? '#fff' : '#888'}; background:${!isOn ? 'rgba(207,79,79,0.3)' : 'transparent'};">
              AUS
            </button>
            <button class="left-action-btn" onclick="callHaService('${found.domain}', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.4rem 0.9rem; font-size:0.85rem; border-color:${isOn ? '#44dd88' : '#666'}; color:${isOn ? '#000' : '#888'}; background:${isOn ? '#44dd88' : 'transparent'}; font-weight:700;">
              AN
            </button>
          </div>
        ` : ''}
      </div>
    `;

    // 1. LIGHT CONTROLS
    if (found.domain === 'light') {
      const curBri = ctrl.brightness_pct ?? (isOn ? 100 : 0);
      controlsHtml += `
        <div class="ha-ctrl-row">
          <div class="ha-ctrl-label">
            <span>💡 HELLIGKEIT</span>
            <span id="haBriVal" style="font-family:var(--mono-family);">${curBri}%</span>
          </div>
          <input type="range" min="1" max="100" value="${curBri}" class="ha-slider" 
                 oninput="document.getElementById('haBriVal').textContent = this.value + '%'"
                 onchange="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', brightness_pct: parseInt(this.value)})">
        </div>

        <div class="ha-ctrl-row">
          <div class="ha-ctrl-label">
            <span>🌡️ FARBTEMPERATUR</span>
            <span id="haTempLabel">WEISS-TÖNE</span>
          </div>
          <div style="display:flex; gap:0.4rem; margin-top:0.4rem;">
            <button class="left-action-btn" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', color_temp_kelvin: 2700})" style="flex:1; padding:0.35rem; font-size:0.75rem; border-color:#ffaa44; color:#ffaa44;">
              WARM (2700K)
            </button>
            <button class="left-action-btn" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', color_temp_kelvin: 4000})" style="flex:1; padding:0.35rem; font-size:0.75rem; border-color:#ffeecc; color:#ffeecc;">
              NEUTRAL (4000K)
            </button>
            <button class="left-action-btn" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', color_temp_kelvin: 6500})" style="flex:1; padding:0.35rem; font-size:0.75rem; border-color:#88bbff; color:#88bbff;">
              KALT (6500K)
            </button>
          </div>
        </div>

        <div class="ha-ctrl-row">
          <div class="ha-ctrl-label">
            <span>🎨 FARBAUSWAHL (RGB)</span>
          </div>
          <div style="display:flex; gap:0.6rem; flex-wrap:wrap; margin-top:0.4rem;">
            <div class="ha-color-circle" style="background:#ff3333;" title="Rot" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', rgb_color: [255, 51, 51]})"></div>
            <div class="ha-color-circle" style="background:#ff9933;" title="Orange" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', rgb_color: [255, 153, 51]})"></div>
            <div class="ha-color-circle" style="background:#ffff33;" title="Gelb" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', rgb_color: [255, 255, 51]})"></div>
            <div class="ha-color-circle" style="background:#33cc33;" title="Grün" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', rgb_color: [51, 204, 51]})"></div>
            <div class="ha-color-circle" style="background:#33ccff;" title="Cyan" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', rgb_color: [51, 204, 255]})"></div>
            <div class="ha-color-circle" style="background:#3366ff;" title="Blau" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', rgb_color: [51, 102, 255]})"></div>
            <div class="ha-color-circle" style="background:#cc33ff;" title="Lila" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', rgb_color: [204, 51, 255]})"></div>
            <div class="ha-color-circle" style="background:#ffffff;" title="Weiß" onclick="callHaService('light', 'turn_on', {entity_id: '${escapeHtml(found.entity_id)}', rgb_color: [255, 255, 255]})"></div>
          </div>
        </div>
      `;
    }

    // 2. CLIMATE CONTROLS
    else if (found.domain === 'climate') {
      const curTemp = ctrl.current_temperature ?? '--';
      const targetTemp = ctrl.temperature ?? 21.0;
      controlsHtml += `
        <div class="ha-ctrl-row">
          <div style="display:flex; justify-content:space-around; align-items:center; background:rgba(0,0,0,0.4); border-radius:8px; padding:1rem; margin-bottom:1rem;">
            <div style="text-align:center;">
              <div style="font-size:0.75rem; color:#888;">IST-TEMPERATUR</div>
              <div style="font-size:2rem; font-weight:800; color:var(--c-blue); font-family:var(--mono-family);">${curTemp}°C</div>
            </div>
            <div style="text-align:center;">
              <div style="font-size:0.75rem; color:#888;">SOLL-TEMPERATUR</div>
              <div style="font-size:2rem; font-weight:800; color:var(--c-gold); font-family:var(--mono-family);" id="haTargetTempVal">${targetTemp}°C</div>
            </div>
          </div>

          <div style="display:flex; gap:0.5rem; justify-content:center; align-items:center; margin-bottom:1rem;">
            <button class="left-action-btn" onclick="adjustClimateTemp('${escapeHtml(found.entity_id)}', -0.5)" style="padding:0.4rem 1rem; font-size:1.1rem; font-weight:700;">- 0.5°</button>
            <button class="left-action-btn" onclick="adjustClimateTemp('${escapeHtml(found.entity_id)}', +0.5)" style="padding:0.4rem 1rem; font-size:1.1rem; font-weight:700;">+ 0.5°</button>
          </div>

          <div class="ha-ctrl-label">
            <span>BETRIEBSMODUS</span>
          </div>
          <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
            ${(ctrl.hvac_modes || ['heat', 'cool', 'auto', 'off']).map(m => `
              <button class="left-action-btn" onclick="callHaService('climate', 'set_hvac_mode', {entity_id: '${escapeHtml(found.entity_id)}', hvac_mode: '${m}'})" style="padding:0.35rem 0.75rem; font-size:0.8rem; text-transform:uppercase; ${found.state === m ? 'border-color:var(--c-primary); color:var(--c-primary); font-weight:700;' : 'color:#aaa;'}">
                ${m}
              </button>
            `).join('')}
          </div>
        </div>
      `;
    }

    // 3. COVER / ROLLO CONTROLS
    else if (found.domain === 'cover') {
      const pos = ctrl.current_position ?? 50;
      controlsHtml += `
        <div class="ha-ctrl-row">
          <div class="ha-ctrl-label">
            <span>STEUERUNG</span>
          </div>
          <div style="display:flex; gap:0.6rem; justify-content:space-between; margin-bottom:1.2rem;">
            <button class="left-action-btn" onclick="callHaService('cover', 'open_cover', {entity_id: '${escapeHtml(found.entity_id)}'})" style="flex:1; padding:0.6rem; font-size:0.9rem; border-color:var(--c-primary); color:var(--c-primary); font-weight:700;">
              ▲ ÖFFNEN
            </button>
            <button class="left-action-btn" onclick="callHaService('cover', 'stop_cover', {entity_id: '${escapeHtml(found.entity_id)}'})" style="flex:1; padding:0.6rem; font-size:0.9rem; border-color:var(--c-red); color:var(--c-red);">
              ■ STOPP
            </button>
            <button class="left-action-btn" onclick="callHaService('cover', 'close_cover', {entity_id: '${escapeHtml(found.entity_id)}'})" style="flex:1; padding:0.6rem; font-size:0.9rem; border-color:var(--c-blue); color:var(--c-blue);">
              ▼ SCHLIESSEN
            </button>
          </div>

          <div class="ha-ctrl-label">
            <span>POSITION</span>
            <span id="haCoverPosVal" style="font-family:var(--mono-family);">${pos}%</span>
          </div>
          <input type="range" min="0" max="100" value="${pos}" class="ha-slider" 
                 oninput="document.getElementById('haCoverPosVal').textContent = this.value + '%'"
                 onchange="callHaService('cover', 'set_cover_position', {entity_id: '${escapeHtml(found.entity_id)}', position: parseInt(this.value)})">
        </div>
      `;
    }

    // 4. MEDIA PLAYER CONTROLS
    else if (found.domain === 'media_player') {
      const vol = ctrl.volume_pct ?? 50;
      controlsHtml += `
        <div class="ha-ctrl-row">
          ${ctrl.media_title ? `
            <div style="background:rgba(0,0,0,0.4); border-radius:6px; padding:0.75rem; margin-bottom:1rem; text-align:center;">
              <div style="font-size:1.1rem; font-weight:700; color:#fff;">${escapeHtml(ctrl.media_title)}</div>
              <div style="font-size:0.85rem; color:var(--c-gold);">${escapeHtml(ctrl.media_artist || '')}</div>
            </div>
          ` : ''}

          <div class="ha-ctrl-label">
            <span>WIEDERGABE</span>
          </div>
          <div style="display:flex; gap:0.4rem; justify-content:center; margin-bottom:1.2rem;">
            <button class="left-action-btn" onclick="callHaService('media_player', 'media_previous_track', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.5rem 0.8rem; font-size:1rem;">⏮</button>
            <button class="left-action-btn" onclick="callHaService('media_player', 'media_play_pause', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.5rem 1.2rem; font-size:1.1rem; border-color:var(--c-primary); color:var(--c-primary); font-weight:700;">⏯ PLAY / PAUSE</button>
            <button class="left-action-btn" onclick="callHaService('media_player', 'media_stop', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.5rem 0.8rem; font-size:1rem;">⏹</button>
            <button class="left-action-btn" onclick="callHaService('media_player', 'media_next_track', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.5rem 0.8rem; font-size:1rem;">⏭</button>
          </div>

          <div class="ha-ctrl-label">
            <span>LAUTSTÄRKE</span>
            <span id="haVolVal" style="font-family:var(--mono-family);">${vol}%</span>
          </div>
          <input type="range" min="0" max="100" value="${vol}" class="ha-slider" 
                 oninput="document.getElementById('haVolVal').textContent = this.value + '%'"
                 onchange="callHaService('media_player', 'volume_set', {entity_id: '${escapeHtml(found.entity_id)}', volume_level: parseFloat(this.value) / 100})">
        </div>
      `;
    }

    // 5. VACUUM CONTROLS
    else if (found.domain === 'vacuum') {
      const bat = ctrl.battery_level;
      controlsHtml += `
        <div class="ha-ctrl-row">
          ${bat !== undefined ? `
            <div style="background:rgba(0,0,0,0.4); border-radius:6px; padding:0.6rem 1rem; margin-bottom:1rem; display:flex; justify-content:space-between; align-items:center;">
              <span style="font-size:0.85rem; color:#aaa;">BATTERIE</span>
              <span style="font-size:1.1rem; font-weight:700; color:${bat > 20 ? '#44dd88' : 'var(--c-red)'}; font-family:var(--mono-family);">${bat}% 🔋</span>
            </div>
          ` : ''}

          <div class="ha-ctrl-label">
            <span>REINIGUNG STEUERN</span>
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:0.6rem; margin-top:0.4rem;">
            <button class="left-action-btn" onclick="callHaService('vacuum', 'start', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.6rem; font-size:0.85rem; border-color:#44dd88; color:#44dd88; font-weight:700;">
              ▶ REINIGEN STARTEN
            </button>
            <button class="left-action-btn" onclick="callHaService('vacuum', 'pause', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.6rem; font-size:0.85rem; border-color:var(--c-gold); color:var(--c-gold);">
              ⏸ PAUSIEREN
            </button>
            <button class="left-action-btn" onclick="callHaService('vacuum', 'return_to_base', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.6rem; font-size:0.85rem; border-color:var(--c-blue); color:var(--c-blue); font-weight:700;">
              🏠 ZUR LADESTATION
            </button>
            <button class="left-action-btn" onclick="callHaService('vacuum', 'locate', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.6rem; font-size:0.85rem; border-color:var(--c-secondary); color:var(--c-secondary);">
              🔊 LOKALISIEREN (BEEP)
            </button>
          </div>
        </div>
      `;
    }

    // 6. NUMBER CONTROLS
    else if (found.domain === 'number' || found.domain === 'input_number') {
      const min = ctrl.min_val ?? 0;
      const max = ctrl.max_val ?? 255;
      const step = ctrl.step_val ?? 1;
      const cur = parseFloat(found.state) || min;
      controlsHtml += `
        <div class="ha-ctrl-row">
          <div class="ha-ctrl-label">
            <span>WERT EINSTELLEN</span>
            <span id="haNumVal" style="font-family:var(--mono-family);">${cur}</span>
          </div>
          <input type="range" min="${min}" max="${max}" step="${step}" value="${cur}" class="ha-slider" 
                 oninput="document.getElementById('haNumVal').textContent = this.value"
                 onchange="callHaService('${found.domain}', 'set_value', {entity_id: '${escapeHtml(found.entity_id)}', value: parseFloat(this.value)})">
        </div>
      `;
    }

    // 7. SELECT CONTROLS
    else if (found.domain === 'select' || found.domain === 'input_select') {
      const opts = ctrl.options || [];
      controlsHtml += `
        <div class="ha-ctrl-row">
          <div class="ha-ctrl-label">
            <span>OPTION WÄHLEN</span>
          </div>
          <select class="lcars-input" style="width:100%; margin-top:0.4rem;" onchange="callHaService('${found.domain}', 'select_option', {entity_id: '${escapeHtml(found.entity_id)}', option: this.value})">
            ${opts.map(o => `
              <option value="${escapeHtml(o)}" ${found.state === o ? 'selected' : ''}>${escapeHtml(o)}</option>
            `).join('')}
          </select>
        </div>
      `;
    }

    // 8. AUTOMATION CONTROLS
    else if (found.domain === 'automation') {
      const lastTrig = ctrl.last_triggered ? ctrl.last_triggered.replace('T', ' ').slice(0, 19) : 'Nie';
      const mode = ctrl.mode || 'single';
      controlsHtml += `
        <div class="ha-ctrl-row" style="text-align:center; padding:0.5rem 0 1rem 0;">
          <button class="left-action-btn" onclick="callHaService('automation', 'trigger', {entity_id: '${escapeHtml(found.entity_id)}'})" style="width:100%; padding:0.85rem 1.25rem; font-size:1.05rem; border-color:var(--c-primary); color:var(--c-primary); font-weight:700; background:rgba(255,153,0,0.12);">
            ⚡ AUTOMATION JETZT AUSFÜHREN (TRIGGERN)
          </button>
        </div>
        <div class="ha-ctrl-row">
          <div style="background:rgba(0,0,0,0.4); border-radius:6px; padding:1rem; font-family:var(--mono-family); font-size:0.85rem; color:#ccc;">
            <div style="margin-bottom:0.5rem;"><strong style="color:var(--c-gold);">Status:</strong> ${isOn ? '<span style="color:#44dd88; font-weight:bold;">AKTIV (Eingeschaltet)</span>' : '<span style="color:#888; font-weight:bold;">INAKTIV (Deaktiviert)</span>'}</div>
            <div style="margin-bottom:0.5rem;"><strong style="color:var(--c-gold);">Modus:</strong> ${escapeHtml(mode)}</div>
            <div><strong style="color:var(--c-gold);">Zuletzt ausgeführt:</strong> ${escapeHtml(lastTrig)}</div>
          </div>
        </div>
      `;
    }

    // 9. BUTTON / SCENE / SCRIPT
    else if (['button', 'scene', 'script', 'input_button'].includes(found.domain)) {
      const srv = found.domain === 'scene' ? 'turn_on' : (found.domain === 'button' ? 'press' : 'turn_on');
      controlsHtml += `
        <div class="ha-ctrl-row" style="text-align:center; padding:1rem 0;">
          <button class="left-action-btn" onclick="callHaService('${found.domain}', '${srv}', {entity_id: '${escapeHtml(found.entity_id)}'})" style="padding:0.75rem 2rem; font-size:1.1rem; border-color:var(--c-primary); color:var(--c-primary); font-weight:700;">
            🔘 AKTION JETZT AUSFÜHREN
          </button>
        </div>
      `;
    }

    // 9. SENSORS & ATTRIBUTES
    else {
      controlsHtml += `
        <div class="ha-ctrl-row">
          <div style="background:rgba(0,0,0,0.4); border-radius:6px; padding:1rem; font-family:var(--mono-family); font-size:0.85rem; color:#ccc;">
            <div style="margin-bottom:0.4rem;"><strong style="color:var(--c-gold);">Zustand:</strong> ${escapeHtml(found.state)} ${escapeHtml(ctrl.unit || '')}</div>
            <div style="margin-bottom:0.4rem;"><strong style="color:var(--c-gold);">Typ:</strong> ${escapeHtml(ctrl.device_class || found.domain)}</div>
            ${found.last_changed ? `<div><strong style="color:var(--c-gold);">Aktualisiert:</strong> ${escapeHtml(found.last_changed.replace('T', ' ').slice(0, 19))}</div>` : ''}
          </div>
        </div>
      `;
    }

    bodyEl.innerHTML = controlsHtml;
    modal.style.display = 'flex';
  }

  function closeHaControlModal() {
    playLcarsBeep(880, 440);
    const modal = document.getElementById('haControlModal');
    if (modal) modal.style.display = 'none';
  }

  function handleModalBackdropClick(e) {
    if (e.target && e.target.id === 'haControlModal') {
      closeHaControlModal();
    }
  }

  async function adjustClimateTemp(entityId, delta) {
    if (!haCachedData) return;
    let found = null;
    for (const a of (haCachedData.areas || [])) {
      found = a.entities.find(e => e.entity_id === entityId);
      if (found) break;
    }
    if (!found) return;

    const cur = found.controls?.temperature || 21.0;
    const next = Math.round((cur + delta) * 10) / 10;
    const labelEl = document.getElementById('haTargetTempVal');
    if (labelEl) labelEl.textContent = next + '°C';
    await callHaService('climate', 'set_temperature', { entity_id: entityId, temperature: next });
  }

  async function callHaService(domain, service, serviceData) {
    playLcarsBeep(1200, 1600);
    try {
      const resp = await fetch('/api/homeassistant/service', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain, service, service_data: serviceData })
      });
      const res = await resp.json();
      if (!res.success) {
        console.warn('Service Call Error:', res.error);
        playLcarsBeep(440, 220);
      }
      setTimeout(() => { loadHomeAssistantData(true); }, 350);
    } catch(err) {
      console.warn('callHaService error:', err);
      playLcarsBeep(440, 220);
    }
  }

  function startHaAutoRefresh() {
    if (haAutoRefreshTimer) clearInterval(haAutoRefreshTimer);
    haCountdownSeconds = 15;
    updateHaCountdownUI();

    haAutoRefreshTimer = setInterval(() => {
      const sec = document.getElementById('section-homeassistant');
      const isVisible = sec && sec.classList.contains('active-section') && !document.hidden;

      if (!isVisible) {
        haCountdownSeconds = 15;
        return;
      }

      haCountdownSeconds--;
      if (haCountdownSeconds <= 0) {
        haCountdownSeconds = 15;
        updateHaCountdownUI();
        loadHomeAssistantData(false);
      } else {
        updateHaCountdownUI();
      }
    }, 1000);
  }

  // BALKONSOLAR & DACHTERRASSE CONTROLLER
  let isSolarLoading = false;
  let solarCountdownSeconds = 15;
  let solarAutoRefreshTimer = null;
  let solarCurrentData = null;
  let currentSolarHistoryPeriod = 'day';
  let solarHistoryChart = null;
  let isSolarHistoryLoading = false;

  function updateSolarCountdownUI() {
    const badge = document.getElementById('solarCountdownBadge');
    if (!badge) return;
    if (isSolarLoading) {
      badge.textContent = '● SYNC...';
      badge.style.color = 'var(--c-gold)';
      badge.style.borderColor = 'var(--c-gold)';
      badge.style.background = 'rgba(237, 179, 120, 0.15)';
    } else {
      badge.textContent = `● REFRESH IN ${solarCountdownSeconds}S`;
      badge.style.color = 'var(--c-gold)';
      badge.style.borderColor = 'rgba(237, 179, 120, 0.4)';
      badge.style.background = 'rgba(237, 179, 120, 0.15)';
    }
  }

  async function loadSolarData(force = false) {
    if (isSolarLoading) return;
    isSolarLoading = true;
    updateSolarCountdownUI();

    try {
      const resp = await fetch('/api/solar/data');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      solarCurrentData = data;
      renderSolarUI(data);
      if (force && typeof loadSolarHistory === 'function') {
        loadSolarHistory(currentSolarHistoryPeriod || 'day');
      }
    } catch(err) {
      console.warn('loadSolarData error:', err);
      const liveBadge = document.getElementById('solarLiveBadge');
      if (liveBadge) {
        liveBadge.textContent = 'OFFLINE';
        liveBadge.className = 'badge-status badge-offline';
      }
    } finally {
      isSolarLoading = false;
      solarCountdownSeconds = 15;
      updateSolarCountdownUI();
    }
  }

  function renderSolarUI(data) {
    if (!data || !data.success || !data.summary) return;
    const s = data.summary;

    // Badges oben
    const liveBadge = document.getElementById('solarLiveBadge');
    if (liveBadge) {
      liveBadge.textContent = 'ONLINE';
      liveBadge.className = 'badge-status badge-online';
    }

    const cloudBadge = document.getElementById('solarCloudBadge');
    if (cloudBadge) {
      const c1 = (s.cloud_state || 'online').toUpperCase();
      const c2 = (s.ecotracker_cloud || 'online').toUpperCase();
      cloudBadge.textContent = `ANKER CLOUD: ${c1} // ECOTRACKER: ${c2}`;
      cloudBadge.style.color = (c1 === 'ONLINE' && c2 === 'ONLINE') ? 'var(--c-gold)' : 'var(--c-red)';
    }

    // Top Right Badges (Header)
    const topBat = document.getElementById('topBatVal');
    if (topBat && s.battery_soc_str) topBat.textContent = s.battery_soc_str;
    const itemBat = document.getElementById('topVitalBat');
    if (itemBat && s.battery_soc !== null && s.battery_soc !== undefined) {
      itemBat.classList.toggle('vital-alert', s.battery_soc < 10);
    }

    const topHouse = document.getElementById('topHouseVal');
    if (topHouse && s.house_power_str) topHouse.textContent = s.house_power_str;

    // Power Flow Nodes
    const nSolarVal = document.getElementById('nodeSolarVal');
    if (nSolarVal) nSolarVal.textContent = s.solar_power_str || '0 W';

    const nBatVal = document.getElementById('nodeBatVal');
    if (nBatVal) nBatVal.textContent = s.battery_soc_str || '--%';

    const nBatStatus = document.getElementById('nodeBatStatus');
    if (nBatStatus) {
      nBatStatus.textContent = s.battery_status || 'STANDBY';
      nBatStatus.style.color = s.battery_status_color || 'var(--c-secondary)';
    }

    const nBatSub = document.getElementById('nodeBatSub');
    if (nBatSub) {
      nBatSub.textContent = `${s.battery_energy_wh || 0} Wh / ${s.battery_capacity_wh || 1600} Wh (${s.battery_temp_str || '--'})`;
    }

    const nHouseVal = document.getElementById('nodeHouseVal');
    if (nHouseVal) nHouseVal.textContent = s.house_power_str || '-- W';

    const nGridVal = document.getElementById('nodeGridVal');
    if (nGridVal) nGridVal.textContent = s.grid_power_str || '-- W';

    const nGridSub = document.getElementById('nodeGridSub');
    if (nGridSub) {
      if (s.grid_feed_in > 0) {
        nGridSub.textContent = `Einspeisung: ${s.grid_feed_in_str} // Bezug: 0 W`;
      } else {
        nGridSub.textContent = `Netzbezug // ${s.grid_feed_in_str || '0 W'} Einspeisung`;
      }
    }

    // Summary Tag
    const flowTag = document.getElementById('solarFlowSummaryTag');
    if (flowTag) {
      if (s.solar_power > (s.house_power || 0) && s.solar_power > 0) {
        flowTag.textContent = '⚡ SOLAR-ÜBERSCHUSS';
        flowTag.style.backgroundColor = '#44dd88';
      } else if (s.battery_discharge_power > 20) {
        flowTag.textContent = '🔋 AKKU-VERSORGUNG';
        flowTag.style.backgroundColor = 'var(--c-secondary)';
      } else if (s.grid_power > 0) {
        flowTag.textContent = '🌐 LIVE NETZBEZUG';
        flowTag.style.backgroundColor = 'var(--c-gold)';
      } else {
        flowTag.textContent = 'AUTARK';
        flowTag.style.backgroundColor = '#44dd88';
      }
    }

    // Card 1: Photovoltaik
    const cSolVal = document.getElementById('cardSolarVal');
    if (cSolVal) cSolVal.textContent = s.solar_power_str || '0 W';

    const setPvBar = (valId, barId, val) => {
      const elVal = document.getElementById(valId);
      const elBar = document.getElementById(barId);
      if (elVal) elVal.textContent = `${val} W`;
      if (elBar) elBar.style.width = Math.min(100, Math.round((val / 500) * 100)) + '%';
    };
    setPvBar('pv1Val', 'pv1Bar', s.pv1 || 0);
    setPvBar('pv2Val', 'pv2Bar', s.pv2 || 0);
    setPvBar('pv3Val', 'pv3Bar', s.pv3 || 0);
    setPvBar('pv4Val', 'pv4Bar', s.pv4 || 0);

    const elYield = document.getElementById('solYieldTotal');
    if (elYield) elYield.textContent = (s.yield_total !== null && s.yield_total !== undefined) ? `${s.yield_total} kWh` : '-- kWh';
    const elCo2 = document.getElementById('solCo2Saved');
    if (elCo2) elCo2.textContent = (s.co2_saved !== null && s.co2_saved !== undefined) ? `${s.co2_saved} kg` : '-- kg';
    const elCost = document.getElementById('solCostSaved');
    if (elCost) elCost.textContent = (s.cost_saved !== null && s.cost_saved !== undefined) ? `${Number(s.cost_saved).toFixed(2)} €` : '-- €';

    // Card 2: Akku
    const cBatVal = document.getElementById('cardBatVal');
    if (cBatVal) cBatVal.textContent = s.battery_soc_str || '--%';
    const cBatSub = document.getElementById('cardBatSub');
    if (cBatSub) {
      cBatSub.textContent = `Akkustand (${s.battery_status || 'STANDBY'})`;
      cBatSub.style.color = s.battery_status_color || 'var(--c-secondary)';
    }
    const cBatBar = document.getElementById('cardBatBar');
    if (cBatBar) {
      const pct = Math.min(100, Math.max(0, s.battery_soc || 0));
      cBatBar.style.width = pct + '%';
      if (pct < 10) cBatBar.style.backgroundColor = 'var(--c-red)';
      else if (pct < 30) cBatBar.style.backgroundColor = 'var(--c-gold)';
      else cBatBar.style.backgroundColor = 'var(--c-secondary)';
    }

    const elEnergyWh = document.getElementById('solEnergyWh');
    if (elEnergyWh) elEnergyWh.textContent = `${s.battery_energy_wh || 0} Wh / ${s.battery_capacity_wh || 1600} Wh`;
    const elBatCharge = document.getElementById('solBatCharge');
    if (elBatCharge) elBatCharge.textContent = `${s.battery_charge_power || 0} W`;
    const elBatDischarge = document.getElementById('solBatDischarge');
    if (elBatDischarge) elBatDischarge.textContent = `${s.battery_discharge_power || 0} W`;
    const elBatTemp = document.getElementById('solBatTemp');
    if (elBatTemp) elBatTemp.textContent = s.battery_temp_str || '--';
    const elSocLimits = document.getElementById('solSocLimits');
    if (elSocLimits) elSocLimits.textContent = `Min ${s.battery_soc_min || 5}% / Max ${s.battery_soc_max || 100}%`;
    const elBatHeating = document.getElementById('solBatHeating');
    if (elBatHeating) elBatHeating.textContent = s.battery_heating ? `Aktiv (${s.battery_heat_power || 0} W)` : 'Inaktiv (0 W)';
    const elOpState = document.getElementById('solOpState');
    if (elOpState) elOpState.textContent = s.operating_state || '--';

    // Card 3: Hausnetz & Zähler
    const cHouseVal = document.getElementById('cardHouseVal');
    if (cHouseVal) cHouseVal.textContent = s.house_power_str || '-- W';
    const elAcOut = document.getElementById('solAcOutput');
    if (elAcOut) elAcOut.textContent = `${s.inverter_ac_output || 0} W`;
    const elDcOut = document.getElementById('solDcOutput');
    if (elDcOut) elDcOut.textContent = `${s.inverter_dc_output || 0} W`;
    const elGridUsage = document.getElementById('solGridUsage');
    if (elGridUsage) elGridUsage.textContent = s.grid_power_str || '-- W';
    const elGridFeed = document.getElementById('solGridFeedIn');
    if (elGridFeed) elGridFeed.textContent = s.grid_feed_in_str || '0 W';
    const elAcSocket = document.getElementById('solAcSocket');
    if (elAcSocket) elAcSocket.textContent = `${s.inverter_socket || 0} W`;
    const elFeedTarget = document.getElementById('solFeedTarget');
    if (elFeedTarget) elFeedTarget.textContent = `${s.feed_target || 0} W`;
    const elFeedLimit = document.getElementById('solFeedLimit');
    if (elFeedLimit) elFeedLimit.textContent = `${s.feed_limit || 800} W`;

    // Card 4: Telemetrie & Schnellsteuerung
    const elMode = document.getElementById('solMode');
    if (elMode) elMode.textContent = s.mode || 'smartmeter';
    const elCloudState = document.getElementById('solCloudState');
    if (elCloudState) {
      elCloudState.textContent = (s.cloud_state || 'online').toUpperCase();
      elCloudState.style.color = (s.cloud_state === 'online') ? '#44dd88' : 'var(--c-red)';
    }
    const elEcoCloud = document.getElementById('solEcoCloudState');
    if (elEcoCloud) {
      elEcoCloud.textContent = (s.ecotracker_cloud || 'online').toUpperCase();
      elEcoCloud.style.color = (s.ecotracker_cloud === 'online') ? '#44dd88' : 'var(--c-red)';
    }
    const elWifiState = document.getElementById('solWifiState');
    if (elWifiState) {
      const w1 = s.wifi_storage ? 'Verbunden' : 'Getrennt';
      const w2 = s.wifi_tracker ? 'Verbunden' : 'Getrennt';
      elWifiState.textContent = `${w1} / ${w2}`;
    }
    const elMqttTime = document.getElementById('solMqttTime');
    if (elMqttTime) elMqttTime.textContent = s.mqtt_time || '--';

    // Buttons / Switch State
    const btnFeed = document.getElementById('btnToggleFeed');
    if (btnFeed) {
      btnFeed.textContent = s.grid_feed_allowed ? 'NETZEINSPEISUNG: AN' : 'NETZEINSPEISUNG: AUS';
      btnFeed.style.borderColor = s.grid_feed_allowed ? '#44dd88' : '#888';
      btnFeed.style.color = s.grid_feed_allowed ? '#44dd88' : '#888';
    }
    const btnLed = document.getElementById('btnToggleLed');
    if (btnLed) {
      btnLed.textContent = s.led_light ? 'LED LICHT: AN' : 'LED LICHT: AUS';
      btnLed.style.borderColor = s.led_light ? 'var(--c-gold)' : '#888';
      btnLed.style.color = s.led_light ? 'var(--c-gold)' : '#888';
    }

    // Entities Grid
    renderSolarEntitiesGrid(data.entities || []);
  }

  function renderSolarEntitiesGrid(entities) {
    const container = document.getElementById('solarEntitiesGrid');
    if (!container) return;

    if (!entities || entities.length === 0) {
      container.innerHTML = '<div style="padding:2rem; text-align:center; color:#888; font-family:var(--mono-family); grid-column:1/-1;">Keine Dachterassen-Objekte gefunden.</div>';
      return;
    }

    const domainFilter = document.getElementById('solarDomainFilter')?.value || 'all';
    const searchVal = (document.getElementById('solarSearchInput')?.value || '').toLowerCase().trim();

    const filtered = entities.filter(e => {
      if (domainFilter === 'controllable' && !e.controllable) return false;
      if (domainFilter !== 'all' && domainFilter !== 'controllable' && e.domain !== domainFilter) return false;
      if (searchVal) {
        const matchName = (e.friendly_name || '').toLowerCase().includes(searchVal);
        const matchId = (e.entity_id || '').toLowerCase().includes(searchVal);
        const matchState = (e.state || '').toLowerCase().includes(searchVal);
        if (!matchName && !matchId && !matchState) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      container.innerHTML = '<div style="padding:2rem; text-align:center; color:#888; font-family:var(--mono-family); grid-column:1/-1;">Keine Objekte entsprechen dem aktuellen Filter.</div>';
      return;
    }

    let html = '';
    filtered.forEach(e => {
      const isActive = ['on', 'open', 'playing', 'cleaning'].includes(e.state);
      const activeClass = isActive ? 'entity-active' : '';
      const unit = e.controls?.unit ? ` ${e.controls.unit}` : '';
      const stateDisplay = (e.state || 'unknown') + unit;

      html += `
        <div class="ha-entity-tile ${activeClass}" onclick="openHaControlModal('${e.entity_id}')" title="${e.entity_id}">
          <div class="ha-tile-top">
            <span class="ha-tile-icon">${e.icon || '⚙️'}</span>
            <span class="ha-tile-state" style="font-family:var(--mono-family); font-weight:700; font-size:0.85rem; color:${isActive ? 'var(--c-primary)' : '#ccc'};">${stateDisplay}</span>
          </div>
          <div class="ha-tile-name" style="margin-top:0.4rem; font-weight:600; font-size:0.82rem; color:#fff; text-overflow:ellipsis; overflow:hidden; white-space:nowrap;">${e.friendly_name}</div>
          <div class="ha-tile-id" style="font-size:0.68rem; color:#777; font-family:var(--mono-family); text-overflow:ellipsis; overflow:hidden; white-space:nowrap;">${e.entity_id}</div>
        </div>
      `;
    });

    container.innerHTML = html;
  }

  function filterSolarEntities() {
    if (solarCurrentData && solarCurrentData.entities) {
      renderSolarEntitiesGrid(solarCurrentData.entities);
    }
  }

  async function triggerSolarAction(entityId, label) {
    playLcarsBeep(980, 1400);
    try {
      const resp = await fetch('/api/homeassistant/service', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: 'button',
          service: 'press',
          service_data: { entity_id: entityId }
        })
      });
      const res = await resp.json();
      if (res.success) {
        playLcarsBeep(1200, 1600);
        setTimeout(() => { loadSolarData(true); }, 400);
      } else {
        console.warn('triggerSolarAction error:', res.error);
        playLcarsBeep(440, 220);
      }
    } catch(e) {
      console.warn('triggerSolarAction exception:', e);
      playLcarsBeep(440, 220);
    }
  }

  async function toggleSolarFeedSwitch() {
    if (!solarCurrentData || !solarCurrentData.summary) return;
    const current = solarCurrentData.summary.grid_feed_allowed;
    const service = current ? 'turn_off' : 'turn_on';
    playLcarsBeep(880, 1760);
    try {
      await fetch('/api/homeassistant/service', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: 'switch',
          service: service,
          service_data: { entity_id: 'switch.christophs_energiespeicher_erlaube_netzeinspeisung' }
        })
      });
      setTimeout(() => { loadSolarData(true); }, 400);
    } catch(e) {
      console.warn('toggleSolarFeedSwitch error:', e);
    }
  }

  async function toggleSolarLedSwitch() {
    if (!solarCurrentData || !solarCurrentData.summary) return;
    const current = solarCurrentData.summary.led_light;
    const service = current ? 'turn_off' : 'turn_on';
    playLcarsBeep(880, 1760);
    try {
      await fetch('/api/homeassistant/service', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: 'switch',
          service: service,
          service_data: { entity_id: 'switch.christophs_energiespeicher_led_licht' }
        })
      });
      setTimeout(() => { loadSolarData(true); }, 400);
    } catch(e) {
      console.warn('toggleSolarLedSwitch error:', e);
    }
  }

  function startSolarAutoRefresh() {
    if (solarAutoRefreshTimer) clearInterval(solarAutoRefreshTimer);
    solarCountdownSeconds = 15;
    updateSolarCountdownUI();

    solarAutoRefreshTimer = setInterval(() => {
      const sec = document.getElementById('section-solar');
      const isVisible = sec && sec.classList.contains('active-section') && !document.hidden;

      if (!isVisible) {
        solarCountdownSeconds = 15;
        return;
      }

      solarCountdownSeconds--;
      if (solarCountdownSeconds <= 0) {
        solarCountdownSeconds = 15;
        updateSolarCountdownUI();
        loadSolarData(false);
      } else {
        updateSolarCountdownUI();
      }
    }, 1000);
  }

  // LCARS SOLAR HISTORIE (TAGES- & WOCHENVERLAUF)
  async function loadSolarHistory(period = 'day') {
    if (period !== 'day' && period !== 'week') period = 'day';
    currentSolarHistoryPeriod = period;

    const btnDay = document.getElementById('btnSolarHistoryDay');
    const btnWeek = document.getElementById('btnSolarHistoryWeek');
    if (btnDay && btnWeek) {
      if (period === 'day') {
        btnDay.classList.add('active');
        btnWeek.classList.remove('active');
      } else {
        btnWeek.classList.add('active');
        btnDay.classList.remove('active');
      }
    }

    const syncBadge = document.getElementById('solarHistoryLastUpdate');
    if (syncBadge) syncBadge.textContent = 'SYNC: LÄDT...';

    try {
      isSolarHistoryLoading = true;
      const resp = await fetch(`/api/solar/history?period=${encodeURIComponent(period)}`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (!data || !data.success) throw new Error(data?.error || 'Ungültige Antwort');

      const t = data.totals || {};
      const elSol = document.getElementById('histTotalSolar');
      if (elSol) elSol.textContent = (t.solar_yield_kwh !== undefined ? t.solar_yield_kwh : '--') + ' kWh';

      const elHouse = document.getElementById('histTotalHouse');
      if (elHouse) elHouse.textContent = (t.house_consumption_kwh !== undefined ? t.house_consumption_kwh : '--') + ' kWh';

      const throughput = t.battery_throughput_kwh !== undefined
        ? t.battery_throughput_kwh
        : Math.round(((t.battery_charged_kwh || 0) + (t.battery_discharged_kwh || 0)) * 100) / 100;
      const elBat = document.getElementById('histTotalBattery');
      if (elBat) elBat.textContent = throughput + ' kWh';

      let autarky = t.autarky_pct;
      if (autarky === undefined && t.house_consumption_kwh > 0) {
        autarky = Math.min(100, Math.round(((t.solar_yield_kwh || 0) / t.house_consumption_kwh) * 1000) / 10);
      } else if (autarky === undefined) {
        autarky = 100;
      }
      const elAut = document.getElementById('histAutarkyRate');
      if (elAut) elAut.textContent = autarky + ' %';

      if (syncBadge) {
        syncBadge.textContent = `SYNC: ${data.timestamp || new Date().toLocaleTimeString()} (${period === 'day' ? '24H' : '7 TAGE'})`;
      }

      renderSolarHistoryChart(data);
    } catch (err) {
      console.warn('loadSolarHistory error:', err);
      if (syncBadge) syncBadge.textContent = 'SYNC: FEHLER';
    } finally {
      isSolarHistoryLoading = false;
    }
  }

  function renderSolarHistoryChart(data) {
    const canvas = document.getElementById('solarHistoryCanvas');
    if (!canvas) return;

    if (typeof Chart === 'undefined') {
      console.warn('Chart.js nicht geladen');
      return;
    }

    const existing = Chart.getChart(canvas);
    if (existing) {
      try { existing.destroy(); } catch (e) {}
    }
    if (solarHistoryChart) {
      try { solarHistoryChart.destroy(); } catch (e) {}
      solarHistoryChart = null;
    }

    const s = data.series || {};
    const labels = data.labels || [];

    solarHistoryChart = new Chart(canvas, {
      type: 'line',
      data: {
        labels: labels,
        datasets: [
          {
            label: 'PV-Erzeugung (W)',
            data: s.solar_power || [],
            borderColor: '#edb378',
            backgroundColor: 'rgba(237, 179, 120, 0.22)',
            borderWidth: 2,
            pointRadius: data.period === 'week' ? 3 : 1.5,
            pointHoverRadius: 5,
            fill: true,
            tension: 0.35,
            yAxisID: 'y'
          },
          {
            label: 'Hausverbrauch (W)',
            data: s.house_power || [],
            borderColor: '#eb943a',
            backgroundColor: 'rgba(235, 148, 58, 0.08)',
            borderWidth: 2,
            pointRadius: data.period === 'week' ? 3 : 1.5,
            pointHoverRadius: 5,
            fill: false,
            tension: 0.35,
            yAxisID: 'y'
          },
          {
            label: 'Speicher-Laden (W)',
            data: s.battery_charge || [],
            borderColor: '#4d88ff',
            backgroundColor: 'rgba(77, 136, 255, 0.12)',
            borderWidth: 1.5,
            borderDash: [5, 4],
            pointRadius: data.period === 'week' ? 2.5 : 1,
            pointHoverRadius: 4,
            fill: false,
            tension: 0.3,
            yAxisID: 'y'
          },
          {
            label: 'Speicher-Entladen (W)',
            data: s.battery_discharge || [],
            borderColor: '#baa4e5',
            backgroundColor: 'rgba(186, 164, 229, 0.12)',
            borderWidth: 1.5,
            borderDash: [3, 3],
            pointRadius: data.period === 'week' ? 2.5 : 1,
            pointHoverRadius: 4,
            fill: false,
            tension: 0.3,
            yAxisID: 'y'
          },
          {
            label: 'Akku SoC (%)',
            data: s.battery_soc || [],
            borderColor: '#00e5ff',
            backgroundColor: 'rgba(0, 229, 255, 0.1)',
            borderWidth: 2,
            pointRadius: data.period === 'week' ? 3 : 1.5,
            pointHoverRadius: 5,
            fill: false,
            tension: 0.3,
            yAxisID: 'ySoc'
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 300 },
        interaction: {
          mode: 'index',
          intersect: false
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#05070d',
            borderColor: '#edb378',
            borderWidth: 1,
            titleFont: { family: 'Antonio', size: 12 },
            bodyFont: { family: 'Share Tech Mono', size: 11 },
            callbacks: {
              label: function(ctx) {
                const val = Number(ctx.raw || 0);
                if (ctx.dataset.yAxisID === 'ySoc') {
                  return ` ${ctx.dataset.label}: ${val.toFixed(1)}%`;
                }
                return ` ${ctx.dataset.label}: ${val.toFixed(1)} W`;
              }
            }
          }
        },
        scales: {
          x: {
            grid: {
              color: 'rgba(255, 255, 255, 0.06)'
            },
            ticks: {
              color: '#888',
              font: { family: 'Share Tech Mono', size: 9 },
              maxRotation: 0,
              autoSkip: true,
              maxTicksLimit: data.period === 'week' ? 8 : 13
            }
          },
          y: {
            type: 'linear',
            position: 'left',
            beginAtZero: true,
            grid: {
              color: 'rgba(255, 255, 255, 0.06)'
            },
            ticks: {
              color: '#edb378',
              font: { family: 'Share Tech Mono', size: 9 },
              callback: (val) => val + ' W'
            },
            title: {
              display: true,
              text: 'LEISTUNG (W)',
              color: '#edb378',
              font: { family: 'Antonio', size: 10 }
            }
          },
          ySoc: {
            type: 'linear',
            position: 'right',
            min: 0,
            max: 100,
            grid: { display: false },
            ticks: {
              color: '#00e5ff',
              font: { family: 'Share Tech Mono', size: 9 },
              callback: (val) => val + '%'
            },
            title: {
              display: true,
              text: 'SoC (%)',
              color: '#00e5ff',
              font: { family: 'Antonio', size: 10 }
            }
          }
        }
      }
    });
  }

  function playRedAlertKlaxon() {
    if (!soundEnabled) return;
    try {
      const ctx = getAudioContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      for (let i = 0; i < 2; i++) {
        const start = now + (i * 0.65);
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(660, start);
        osc.frequency.exponentialRampToValueAtTime(440, start + 0.42);
        gain.gain.setValueAtTime(0.01, start);
        gain.gain.linearRampToValueAtTime(0.2, start + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.5);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.55);
      }
    } catch(e) {
      console.warn("Red Alert Klaxon audio error:", e);
    }
  }

  // Theme Switcher (Farbmodi)
  let lastUserTheme = localStorage.getItem('lcars-theme') || 'classic';
  if (lastUserTheme === 'redalert') lastUserTheme = 'classic';
  let isCurrentlyRedAlert = false;

  function setLcarsTheme(themeName) {
    if (themeName === 'redalert') return; // Red Alert kann nicht manuell gewählt werden
    playLcarsBeep(1100, 1800);
    lastUserTheme = themeName;
    localStorage.setItem('lcars-theme', themeName);

    if (!isCurrentlyRedAlert) {
      document.documentElement.setAttribute('data-theme', themeName);
    }

    document.querySelectorAll('.theme-btn').forEach(btn => btn.classList.remove('active-theme'));
    const btn = document.getElementById('theme-btn-' + themeName);
    if (btn) btn.classList.add('active-theme');

    const toggleIcon = document.getElementById('topThemeToggleIcon');
    const toggleText = document.getElementById('topThemeToggleText');
    if (toggleText) {
      if (themeName === 'vision-glass') {
        if (toggleIcon) toggleIcon.textContent = '🛸';
        toggleText.textContent = 'LCARS THEME';
      } else {
        if (toggleIcon) toggleIcon.textContent = '💎';
        toggleText.textContent = 'VISION GLASS';
      }
    }

    if (typeof Chart !== 'undefined') {
      const cs = getComputedStyle(document.documentElement);
      const tickCol = (cs.getPropertyValue('--c-text-muted') || (themeName === 'vision-glass' ? '#475569' : '#a3adc0')).trim();
      const gridCol = (cs.getPropertyValue('--c-chart-grid') || (themeName === 'vision-glass' ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.10)')).trim();
      const textCol = (cs.getPropertyValue('--c-text') || (themeName === 'vision-glass' ? '#151c22' : '#ffffff')).trim();
      Chart.defaults.color = tickCol;
      Chart.defaults.borderColor = gridCol;
      const chartList = Object.values(Chart.instances || {});
      chartList.forEach(ch => {
        if (!ch || !ch.options) return;
        if (ch.options.scales) {
          Object.values(ch.options.scales).forEach(sc => {
            if (sc && sc.ticks && (!sc.ticks.color || sc.ticks.color === '#aaa' || sc.ticks.color === '#888' || sc.ticks.color === '#475569' || sc.ticks.color === '#a3adc0')) {
              sc.ticks.color = tickCol;
            }
            if (sc && sc.grid && sc.grid.display !== false) {
              sc.grid.color = gridCol;
            }
          });
        }
        if (ch.options.plugins && ch.options.plugins.legend && ch.options.plugins.legend.labels) {
          ch.options.plugins.legend.labels.color = textCol;
        }
        try { ch.update('none'); } catch (_) {}
      });
    } else if (historyChart) {
      historyChart.update();
    }
  }

  function toggleVisionGlassTheme() {
    const cur = document.documentElement.getAttribute('data-theme');
    if (cur === 'vision-glass') {
      const prev = localStorage.getItem('lcars-prev-theme') || 'classic';
      setLcarsTheme(prev === 'vision-glass' ? 'classic' : prev);
    } else {
      localStorage.setItem('lcars-prev-theme', cur || 'classic');
      setLcarsTheme('vision-glass');
    }
  }
  window.setLcarsTheme = setLcarsTheme;
  window.toggleVisionGlassTheme = toggleVisionGlassTheme;

  setLcarsTheme(lastUserTheme);
  updateAudioUI();

  // Schwellwert-Initialisierung im Config-Bereich
  let thresholdsInitialized = false;
  function initThresholdsConfig(alerts) {
    if (!alerts || !alerts.thresholds) return;
    if (thresholdsInitialized) return;
    thresholdsInitialized = true;
    const th = alerts.thresholds;
    if (th.cpu_threshold !== undefined) {
      const el = document.getElementById('cfgCpuThresh');
      if (el) { el.value = th.cpu_threshold; document.getElementById('cfgCpuThreshVal').textContent = th.cpu_threshold + '%'; }
    }
    if (th.ram_threshold !== undefined) {
      const el = document.getElementById('cfgRamThresh');
      if (el) { el.value = th.ram_threshold; document.getElementById('cfgRamThreshVal').textContent = th.ram_threshold + '%'; }
    }
    if (th.disk_threshold !== undefined) {
      const el = document.getElementById('cfgDiskThresh');
      if (el) { el.value = th.disk_threshold; document.getElementById('cfgDiskThreshVal').textContent = th.disk_threshold + '%'; }
    }
    if (th.temp_threshold !== undefined) {
      const el = document.getElementById('cfgTempThresh');
      if (el) { el.value = th.temp_threshold; document.getElementById('cfgTempThreshVal').textContent = th.temp_threshold + '°C'; }
    }
    if (th.duration_seconds !== undefined) {
      const el = document.getElementById('cfgDuration');
      if (el) { el.value = th.duration_seconds; document.getElementById('cfgDurationVal').textContent = th.duration_seconds + ' Sek'; }
    }
    if (th.gateway_check_interval_seconds !== undefined) {
      const minVal = Math.round(th.gateway_check_interval_seconds / 60) || 10;
      const el = document.getElementById('cfgGwInterval');
      if (el) { el.value = minVal; document.getElementById('cfgGwIntervalVal').textContent = minVal + ' Min'; }
    }
    if (th.gateway_url) {
      const el = document.getElementById('cfgGwUrl');
      if (el) el.value = th.gateway_url;
    }
    if (th.antigravity_ide_url) {
      const elCfg = document.getElementById('cfgIdeUrl');
      if (elCfg) elCfg.value = th.antigravity_ide_url;
      const elIde = document.getElementById('ideUrlInput');
      if (elIde && (!elIde.value || elIde.value.indexOf('antigravity.google.com') !== -1)) {
        elIde.value = th.antigravity_ide_url;
      }
      const launchBtn = document.getElementById('ideLaunchBtn');
      if (launchBtn) launchBtn.href = th.antigravity_ide_url;
    }
  }

  // Red Alert Status Handler
  function updateAlertUI(alerts) {
    if (!alerts) return;

    initThresholdsConfig(alerts);

    const banner = document.getElementById('redAlertBanner');
    const reasonsEl = document.getElementById('redAlertReasons');

    if (alerts.active) {
      if (!isCurrentlyRedAlert) {
        isCurrentlyRedAlert = true;
        const cur = document.documentElement.getAttribute('data-theme');
        if (cur && cur !== 'redalert') {
          lastUserTheme = cur;
        }
        document.documentElement.setAttribute('data-theme', 'redalert');
        playRedAlertKlaxon();
      }
      if (banner) banner.style.display = 'block';
      if (reasonsEl && alerts.reasons) reasonsEl.textContent = alerts.reasons.join(' // ');
    } else {
      if (isCurrentlyRedAlert) {
        isCurrentlyRedAlert = false;
        document.documentElement.setAttribute('data-theme', lastUserTheme || 'classic');
      }
      if (banner) banner.style.display = 'none';
    }

    if (alerts.gateway) {
      const gwBadge = document.getElementById('cfgGwBadge');
      const gwTime = document.getElementById('cfgGwTime');
      const gwErr = document.getElementById('cfgGwErr');
      if (gwBadge) {
        if (alerts.gateway.status === 'ok') {
          gwBadge.className = 'badge-status badge-online';
          gwBadge.textContent = 'ONLINE';
          if (gwErr) gwErr.textContent = '';
        } else {
          gwBadge.className = 'badge-status badge-offline';
          gwBadge.textContent = 'OFFLINE';
          if (gwErr) gwErr.textContent = alerts.gateway.error ? `(${alerts.gateway.error})` : '';
        }
      }
      if (gwTime && alerts.gateway.last_check) {
        gwTime.textContent = `Letzter Test: ${alerts.gateway.last_check}`;
      }
    }
  }

  async function saveThresholds(e) {
    if (e) e.preventDefault();
    playLcarsBeep(1100, 1800);
    const cpu = parseFloat(document.getElementById('cfgCpuThresh').value);
    const ram = parseFloat(document.getElementById('cfgRamThresh').value);
    const disk = parseFloat(document.getElementById('cfgDiskThresh').value);
    const temp = parseFloat(document.getElementById('cfgTempThresh').value);
    const duration = parseInt(document.getElementById('cfgDuration').value);
    const gwIntervalMin = parseInt(document.getElementById('cfgGwInterval').value);
    const gwUrl = document.getElementById('cfgGwUrl').value.trim();
    const ideUrl = (document.getElementById('cfgIdeUrl')?.value || '').trim();

    const payload = {
      cpu_threshold: cpu,
      ram_threshold: ram,
      disk_threshold: disk,
      temp_threshold: temp,
      duration_seconds: duration,
      gateway_check_interval_seconds: gwIntervalMin * 60,
      gateway_url: gwUrl
    };
    if (ideUrl) payload.antigravity_ide_url = ideUrl;

    const msgEl = document.getElementById('cfgSaveMsg');
    try {
      const resp = await fetch('/api/config/thresholds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await resp.json();
      if (msgEl) {
        msgEl.style.display = 'block';
        msgEl.style.color = 'var(--c-primary)';
        msgEl.textContent = '✓ SCHWELLWERTE ERFOLGREICH GESPEICHERT & AKTIVIERT';
        setTimeout(() => { msgEl.style.display = 'none'; }, 4000);
      }
      playLcarsBeep(1400, 2100);
      fetchLiveStats(true);
    } catch(err) {
      if (msgEl) {
        msgEl.style.display = 'block';
        msgEl.style.color = 'var(--c-red)';
        msgEl.textContent = '✗ FEHLER BEIM SPEICHERN: ' + err;
      }
      playLcarsBeep(440, 220);
    }
  }

  async function testGatewayNow() {
    playLcarsBeep(980, 1400);
    const btn = document.getElementById('btnTestGw');
    if (btn) btn.disabled = true;
    const badge = document.getElementById('cfgGwBadge');
    const timeEl = document.getElementById('cfgGwTime');
    const errEl = document.getElementById('cfgGwErr');
    if (badge) {
      badge.className = 'badge-status';
      badge.style.background = 'var(--c-gold)';
      badge.textContent = 'PRÜFE...';
    }

    try {
      const resp = await fetch('/api/gateway/test', { method: 'POST' });
      const data = await resp.json();
      if (badge) {
        if (data.status === 'ok') {
          badge.className = 'badge-status badge-online';
          badge.textContent = 'ONLINE';
          if (errEl) errEl.textContent = '';
          playLcarsBeep(1200, 2400);
        } else {
          badge.className = 'badge-status badge-offline';
          badge.textContent = 'OFFLINE';
          if (errEl) errEl.textContent = data.error ? `(${data.error})` : '(Fehler)';
          playLcarsBeep(440, 220);
        }
      }
      if (timeEl && data.time) {
        timeEl.textContent = `Letzter Test: ${data.time}`;
      }
    } catch(err) {
      if (badge) {
        badge.className = 'badge-status badge-offline';
        badge.textContent = 'FEHLER';
      }
      if (errEl) errEl.textContent = String(err);
      playLcarsBeep(440, 220);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function resetDefaultThresholds() {
    playLcarsBeep(880, 1320);
    document.getElementById('cfgCpuThresh').value = 90;
    document.getElementById('cfgCpuThreshVal').textContent = '90%';
    document.getElementById('cfgRamThresh').value = 90;
    document.getElementById('cfgRamThreshVal').textContent = '90%';
    document.getElementById('cfgDiskThresh').value = 90;
    document.getElementById('cfgDiskThreshVal').textContent = '90%';
    document.getElementById('cfgTempThresh').value = 80;
    document.getElementById('cfgTempThreshVal').textContent = '80°C';
    document.getElementById('cfgDuration').value = 60;
    document.getElementById('cfgDurationVal').textContent = '60 Sek';
    document.getElementById('cfgGwInterval').value = 10;
    document.getElementById('cfgGwIntervalVal').textContent = '10 Min';
    document.getElementById('cfgGwUrl').value = 'http://127.0.0.1:20128';
  }

  // Telemetrie Aktualisierung & Rendering
  function renderStats(data) {
    if (!data) return;

    // Schwellwerte für Live-Warnung ermitteln
    const cpuTh = (data.alerts?.thresholds?.cpu_threshold) ?? 90;
    const ramTh = (data.alerts?.thresholds?.ram_threshold) ?? 90;
    const diskTh = (data.alerts?.thresholds?.disk_threshold) ?? 90;
    const tempTh = (data.alerts?.thresholds?.temp_threshold) ?? 80;

    // CPU
    if (data.cpu) {
      document.getElementById('sysCpuVal').textContent = data.cpu.percent + '%';
      document.getElementById('sysCpuBar').style.width = data.cpu.percent + '%';
      document.getElementById('sysCpuCores').textContent = `Kerne: ${data.cpu.cores || 1}`;

      const topCpu = document.getElementById('topCpuVal');
      if (topCpu) topCpu.textContent = Math.round(data.cpu.percent) + '%';
      const itemCpu = document.getElementById('topVitalCpu');
      if (itemCpu) itemCpu.classList.toggle('vital-alert', data.cpu.percent >= cpuTh);
      const liveCpu = document.getElementById('curCpuLive');
      if (liveCpu) liveCpu.textContent = data.cpu.percent + '%';
    }

    // RAM
    if (data.ram) {
      document.getElementById('sysRamVal').textContent = data.ram.percent + '%';
      document.getElementById('sysRamBar').style.width = data.ram.percent + '%';
      document.getElementById('sysRamSub').textContent = `${data.ram.used_gb} GB / ${data.ram.total_gb} GB (${data.ram.available_gb} frei)`;

      const topRam = document.getElementById('topRamVal');
      if (topRam) topRam.textContent = Math.round(data.ram.percent) + '%';
      const itemRam = document.getElementById('topVitalRam');
      if (itemRam) itemRam.classList.toggle('vital-alert', data.ram.percent >= ramTh);
      const liveRam = document.getElementById('curRamLive');
      if (liveRam) liveRam.textContent = data.ram.percent + '%';
    }

    // Temp
    if (data.temperature) {
      document.getElementById('sysTempVal').textContent = data.temperature.display || '-- °C';
      if (data.temperature.value) {
        document.getElementById('sysTempBar').style.width = Math.min(100, (data.temperature.value / 85) * 100) + '%';
      }

      const topTemp = document.getElementById('topTempVal');
      if (topTemp) topTemp.textContent = Math.round(data.temperature.value || 0) + '°';
      const itemTemp = document.getElementById('topVitalTemp');
      if (itemTemp) itemTemp.classList.toggle('vital-alert', (data.temperature.value || 0) >= tempTh);
      const liveTemp = document.getElementById('curTempLive');
      if (liveTemp) liveTemp.textContent = data.temperature.display || '--';
    }

    // Throttled
    if (data.throttled) {
      const isThrottled = data.throttled.active;
      const el = document.getElementById('sysThrottledSub');
      if (el) {
        el.textContent = isThrottled ? 'WARNUNG: THROTTLED (0x1)' : `Normal (${data.throttled.raw || '0x0'})`;
        el.style.color = isThrottled ? 'var(--c-red)' : 'var(--c-gold)';
      }
    }

    function renderDiskOverview() {
      if (currentCategory !== 'system') return;
      const now = Date.now();
      if (window.__lcarsDiskFetchAt && now - window.__lcarsDiskFetchAt < 60000) return;
      window.__lcarsDiskFetchAt = now;
      fetch('/api/disks', { cache: 'no-store' })
        .then((resp) => resp.ok ? resp.json() : null)
        .then((payload) => {
          const list = document.getElementById('diskOverviewList');
          if (!list || !payload || !Array.isArray(payload.disks)) return;
          list.innerHTML = '';
          payload.disks.forEach((d) => {
            const pct = Math.max(0, Math.min(100, Number(d.percent) || 0));
            const color = pct >= 90 ? 'var(--c-red)' : (pct >= 75 ? 'var(--c-gold)' : 'var(--c-blue)');
            const card = document.createElement('div');
            card.className = 'lcars-card';
            card.style.cssText = 'margin-bottom:0; padding:0.5rem 0.65rem;';
            const head = document.createElement('div');
            head.style.cssText = 'display:flex; justify-content:space-between; gap:0.4rem; font-family:var(--mono-family); font-size:0.78rem; color:var(--c-text, #fff);';
            const label = document.createElement('span');
            label.textContent = d.mountpoint || d.device || '--';
            const value = document.createElement('span');
            value.textContent = pct.toFixed(1) + '%';
            value.style.color = color;
            head.appendChild(label);
            head.appendChild(value);
            const sub = document.createElement('div');
            sub.style.cssText = 'font-family:var(--mono-family); font-size:0.68rem; color:var(--c-gold); margin:0.2rem 0 0.35rem;';
            sub.textContent = `${d.used_gb} / ${d.total_gb} GB · ${d.free_gb} GB frei · ${d.fstype || ''}`;
            const track = document.createElement('div');
            track.className = 'lcars-bar-track';
            const fill = document.createElement('div');
            fill.className = 'lcars-bar-fill';
            fill.style.width = pct + '%';
            fill.style.backgroundColor = color;
            track.appendChild(fill);
            card.appendChild(head);
            card.appendChild(sub);
            card.appendChild(track);
            list.appendChild(card);
          });
        })
        .catch(() => {});
    }

    // Disk
    if (data.disk) {
      document.getElementById('sysDiskVal').textContent = data.disk.percent + '%';
      document.getElementById('sysDiskBar').style.width = data.disk.percent + '%';
      document.getElementById('sysDiskSub').textContent = `${data.disk.used_gb} GB von ${data.disk.total_gb} GB`;

      const topDisk = document.getElementById('topDiskVal');
      if (topDisk) topDisk.textContent = Math.round(data.disk.percent) + '%';
      const itemDisk = document.getElementById('topVitalDisk');
      if (itemDisk) itemDisk.classList.toggle('vital-alert', data.disk.percent >= diskTh);
      const liveDisk = document.getElementById('curDiskLive');
      if (liveDisk) liveDisk.textContent = data.disk.percent + '%';
      renderDiskOverview();
    }

    // Uptime
    if (data.uptime) {
      document.getElementById('sysUptimeVal').textContent = data.uptime.display || '--';
      if (data.uptime.boot_time) {
        document.getElementById('sysBootTimeSub').textContent = `Boot: ${data.uptime.boot_time}`;
      }
    }

    // Solar Balkonsolar (Akkustand & Hausverbrauch oben rechts)
    if (data.solar) {
      const topBat = document.getElementById('topBatVal');
      if (topBat && data.solar.battery_soc_str) {
        topBat.textContent = data.solar.battery_soc_str;
      }
      const itemBat = document.getElementById('topVitalBat');
      if (itemBat && data.solar.battery_soc !== null && data.solar.battery_soc !== undefined) {
        itemBat.classList.toggle('vital-alert', data.solar.battery_soc < 10);
      }

      const topHouse = document.getElementById('topHouseVal');
      if (topHouse && data.solar.house_power_str) {
        topHouse.textContent = data.solar.house_power_str;
      }
    }

    // Scanner Meta & Countdown
    if (data.scanner_meta) {
      document.getElementById('scanLastTime').textContent = data.scanner_meta.last_scan_time || '--';
      const sec = data.scanner_meta.next_scan_seconds || 0;
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      document.getElementById('scanCountdown').textContent = `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
    }
    if (data.discovered_servers) {
      latestDiscoveredServers = data.discovered_servers;
      const countEl = document.getElementById('scanFoundCount');
      if (countEl) countEl.textContent = data.discovered_servers.length;
      if (currentCategory === 'services' || !lastServicesFingerprint) {
        updateServicesCards(data.discovered_servers);
      }
    }

    // LAN IP
    if (data.lan_ip) {
      const el = document.getElementById('sysLanIp');
      if (el) el.textContent = data.lan_ip;
    }

    // 9Router Telemetrie Sync
    if (data.nine_router) {
      renderNineRouterStats(data.nine_router);
    }
    // 9Router Token-Herkunft (eigener Cache, eigener Endpoint)
    if (data.nine_router_origin) {
      renderNineRouterOrigin(data.nine_router_origin);
    }
    // RouteLLM-Routing + Token-Savings
    if (data.routellm) {
      renderRoutellmStats(data.routellm);
    }

    // Red Alert & Schwellwerte
    if (data.alerts) {
      updateAlertUI(data.alerts);
    }

    // Timestamp
    if (data.timestamp) {
      document.getElementById('footerTimestamp').textContent = data.timestamp;
    }

    // System & Hardware Label Sync
    if (data.system_label) {
      const el = document.getElementById('sysElbowLabel');
      if (el) el.textContent = data.system_label;
    }
    if (data.system_model) {
      const el = document.getElementById('sysHardwareModel');
      if (el) el.textContent = data.system_model;
    }
    if (data.hostname) {
      const el = document.getElementById('topTerminalHost');
      if (el) el.textContent = String(data.hostname).toUpperCase();
    }

    // Topologie Host-Knoten Sync
    const topoHostCpu = document.getElementById('topoHostCpu');
    if (topoHostCpu && data.cpu) topoHostCpu.textContent = data.cpu.percent + '%';
    const topoHostCpuBar = document.getElementById('topoHostCpuBar');
    if (topoHostCpuBar && data.cpu) topoHostCpuBar.style.width = Math.min(100, data.cpu.percent) + '%';
    const topoHostRam = document.getElementById('topoHostRam');
    if (topoHostRam && data.ram) topoHostRam.textContent = `${data.ram.percent}% (${data.ram.used_gb} / ${data.ram.total_gb} GB)`;
    const topoHostRamBar = document.getElementById('topoHostRamBar');
    if (topoHostRamBar && data.ram) topoHostRamBar.style.width = Math.min(100, data.ram.percent) + '%';
    const topoHostName = document.getElementById('topoHostName');
    if (topoHostName && data.hostname) topoHostName.textContent = String(data.hostname).toUpperCase();
  }

  // Responsive Diagnostic Cards für Services & Scanner rendern
  function updateServicesCards(servers) {
    if (!servers) return;
    const fp = servers.map(s => `${s.port}:${s.pid}:${s.cloudflared_url || ''}:${s.http_status || ''}:${s.cpu_percent || 0}:${s.memory_mb || 0}`).join('|');
    if (fp === lastServicesFingerprint) return;
    lastServicesFingerprint = fp;

    const grid = document.getElementById('servicesGrid');
    if (!grid) return;
    const lanIp = initialStats?.lan_ip || '192.168.31.210';
    let html = '';
    servers.forEach(s => {
      // Grundsatz: NIEMALS 127.0.0.1 anzeigen
      const cleanLanUrl = s.lan_url ? s.lan_url.replace("127.0.0.1", lanIp) : `http://${lanIp}:${s.port}`;
      const cleanTsUrl = s.tailscale_url ? s.tailscale_url.replace("127.0.0.1", lanIp) : '';

      const tailscaleBtn = cleanTsUrl
        ? `<a href="${cleanTsUrl}" target="_blank" class="url-chip-btn chip-ts"><span>🌐</span> <span>TS: ${cleanTsUrl}</span></a>`
        : '';

      const cfBtn = s.cloudflared_url
        ? `<a href="${s.cloudflared_url}" target="_blank" class="url-chip-btn chip-cf"><span>☁️</span> <span>CF: ${s.cloudflared_url}</span></a>`
        : `<span style="font-size:0.75rem; color:var(--c-gold); padding-left:0.2rem;">☁️ Kein Tunnel</span>`;

      const cpuVal = (typeof s.cpu_percent === 'number') ? s.cpu_percent : (parseFloat(s.cpu_percent) || 0);
      const memMb = (typeof s.memory_mb === 'number') ? s.memory_mb : (parseFloat(s.memory_mb) || 0);
      const memPct = (typeof s.memory_percent === 'number') ? s.memory_percent : (parseFloat(s.memory_percent) || 0);
      const cpuWidth = Math.min(100, Math.max(0, cpuVal));
      const memWidth = Math.min(100, Math.max(0, memPct));

      const resourcesHtml = `
        <div class="srv-resource-row">
          <div class="srv-resource-item">
            <div class="srv-resource-label">CPU: <span class="srv-res-val">${cpuVal}%</span></div>
            <div class="srv-res-bar"><div class="srv-res-fill" style="width:${cpuWidth}%;"></div></div>
          </div>
          <div class="srv-resource-item">
            <div class="srv-resource-label">RAM: <span class="srv-res-val">${memMb} MB</span> (${memPct}%)</div>
            <div class="srv-res-bar"><div class="srv-res-fill srv-res-fill-mem" style="width:${memWidth}%;"></div></div>
          </div>
        </div>
      `;

      const hostDisplay = (document.getElementById('topoHostName')?.textContent || initialStats?.hostname || 'HOMESERVER').toUpperCase();
      const assignDomainBtn = `<button class="btn-assign-domain" onclick="openAssignDomainModal(${s.port}, '${(s.cloudflared_url || '').replace(/'/g, "\\'")}', '${(s.title || 'Dienst').replace(/'/g, "\\'")}')">
        <span>🌐</span> <span>[CF DOMAIN]</span>
      </button>`;

      const stopActionHtml = (s.port === 5000)
        ? `<span class="system-kernel-badge">🔒 SYSTEM KERNEL</span>`
        : `<button class="btn-stop-service" onclick="stopService(${s.pid || 0}, ${s.port}, '${(s.title || 'Dienst').replace(/'/g, "\\'")}')">
             <span>🛑</span> <span>[TERMINATE]</span>
           </button>`;

      html += `
        <div class="lcars-card lcars-service-node srv-capsule">
          <div class="card-head">
            <span class="card-head-title">${s.title}</span>
            <span class="card-head-icon">${s.icon || '🌐'}</span>
          </div>
          <div class="srv-port-host-indicator">
            <span class="badge-status badge-online">
              PORT ${s.port} // ${s.http_status || 200} OK
            </span>
            <span class="srv-host-badge">HOST: ${hostDisplay}</span>
          </div>
          ${resourcesHtml}
          <div class="cmd-text-box" title="${s.cmdline || ''}">
            PID ${s.pid || 'N/A'} [${s.process_name || 'N/A'}] // ${s.cmdline || ''}
          </div>
          <div class="card-action-links">
            <a href="${cleanLanUrl}" target="_blank" class="url-chip-btn">
              <span>🏠</span> <span>LAN: ${cleanLanUrl}</span>
            </a>
            ${tailscaleBtn}
            ${cfBtn}
          </div>
          <div class="card-service-footer">
            ${assignDomainBtn}
            ${stopActionHtml}
          </div>
        </div>
      `;
    });
    grid.innerHTML = html;
  }

  // Modal & Domain-Zuweisung für Services
  function openAssignDomainModal(port, currentUrl = '', title = '') {
    playLcarsBeep(880, 440);
    const modal = document.getElementById('lcarsDomainModal');
    if (!modal) return;
    const portInput = document.getElementById('domainModalPort');
    if (portInput) portInput.value = port;
    const portDisp = document.getElementById('domainModalPortDisplay');
    if (portDisp) portDisp.textContent = port;
    const titleDisp = document.getElementById('domainModalTitleDisplay');
    if (titleDisp) titleDisp.textContent = title || ('PORT ' + port);

    let initialSub = '';
    let initialDomain = 'dragonhouse.space';
    if (currentUrl) {
      try {
        const parsed = new URL(currentUrl);
        const parts = parsed.hostname.split('.');
        if (parts.length >= 3) {
          initialSub = parts[0];
          initialDomain = parts.slice(1).join('.');
        }
      } catch (e) {}
    }

    const subInput = document.getElementById('domainModalSubdomain');
    if (subInput) subInput.value = initialSub;
    const domainSelect = document.getElementById('domainModalDomain');
    if (domainSelect) {
      if (initialDomain === 'pimmel.site') domainSelect.value = 'pimmel.site';
      else domainSelect.value = 'dragonhouse.space';
    }
    const statusEl = document.getElementById('domainModalStatus');
    if (statusEl) {
      statusEl.textContent = '';
      statusEl.style.display = 'none';
    }
    updateDomainModalPreview();
    modal.style.display = 'flex';
  }

  function closeAssignDomainModal() {
    const modal = document.getElementById('lcarsDomainModal');
    if (modal) modal.style.display = 'none';
  }

  function updateDomainModalPreview() {
    const subInput = document.getElementById('domainModalSubdomain');
    const domainSelect = document.getElementById('domainModalDomain');
    const preview = document.getElementById('domainModalPreview');
    const rawSub = (subInput ? subInput.value : '').trim().toLowerCase();
    const cleanSub = rawSub.replace(/[^a-z0-9-]/g, '');
    const domain = domainSelect ? domainSelect.value : 'dragonhouse.space';
    if (preview) {
      preview.textContent = cleanSub ? `https://${cleanSub}.${domain}` : `https://<subdomain>.${domain}`;
    }
  }

  async function submitAssignDomain() {
    const portVal = document.getElementById('domainModalPort')?.value;
    const port = parseInt(portVal, 10);
    const subInput = document.getElementById('domainModalSubdomain');
    const domainSelect = document.getElementById('domainModalDomain');
    const statusEl = document.getElementById('domainModalStatus');
    const btn = document.getElementById('btnDomainModalSubmit');

    const rawSub = (subInput ? subInput.value : '').trim();
    const cleanSub = rawSub.toLowerCase().replace(/[^a-z0-9-]/g, '');
    const domain = domainSelect ? domainSelect.value : 'dragonhouse.space';

    if (!port || !cleanSub) {
      if (statusEl) {
        statusEl.textContent = 'FEHLER: Port und Subdomain erforderlich.';
        statusEl.style.color = 'var(--c-red)';
        statusEl.style.display = 'block';
      }
      return;
    }

    playLcarsBeep(1200, 600);
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'ROUTEN...';
    }
    if (statusEl) {
      statusEl.textContent = 'PROVISIONIERE CLOUDFLARE DNS & INGRESS ROUTE...';
      statusEl.style.color = 'var(--c-gold)';
      statusEl.style.display = 'block';
    }

    try {
      const resp = await fetch('/api/services/assign-domain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ port: port, subdomain: cleanSub, domain: domain })
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        playLcarsBeep(1600, 800);
        if (statusEl) {
          statusEl.textContent = `ERFOLG: ${data.url} aktiv!`;
          statusEl.style.color = 'var(--c-secondary)';
        }
        setTimeout(() => {
          closeAssignDomainModal();
          triggerWebserverScan();
        }, 1200);
      } else {
        playLcarsBeep(300, 300);
        if (statusEl) {
          statusEl.textContent = 'FEHLER: ' + (data.error || 'Zuweisung fehlgeschlagen');
          statusEl.style.color = 'var(--c-red)';
        }
      }
    } catch (e) {
      playLcarsBeep(300, 300);
      if (statusEl) {
        statusEl.textContent = 'NETZWERKFEHLER: ' + e.message;
        statusEl.style.color = 'var(--c-red)';
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '⚡ ROUTEN & SPEICHERN';
      }
    }
  }

  window.openAssignDomainModal = openAssignDomainModal;
  window.closeAssignDomainModal = closeAssignDomainModal;
  window.updateDomainModalPreview = updateDomainModalPreview;
  window.submitAssignDomain = submitAssignDomain;

  // Dienst über API beenden
  async function stopService(pid, port, name) {
    if (!confirm(`Möchtest du den Dienst "${name}" (Port ${port}, PID ${pid}) wirklich beenden?`)) {
      return;
    }
    playLcarsBeep(440, 220);
    try {
      const resp = await fetch('/api/services/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pid: pid, port: port })
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        setTimeout(() => triggerWebserverScan(), 400);
      } else {
        alert("Fehler beim Beenden: " + (data.error || "Unbekannter Fehler"));
      }
    } catch (e) {
      alert("Netzwerkfehler beim Beenden: " + e.message);
    }
  }

  // Manueller Sofort-Scan Trigger
  async function triggerWebserverScan() {
    playLcarsBeep(1200, 2400);
    const btn = document.getElementById('btnScanTrigger');
    const label = document.getElementById('btnScanLabel');
    if (btn) btn.disabled = true;
    if (label) label.textContent = 'SCAN LÄUFT...';

    try {
      const resp = await fetch('/api/scan-webservers');
      if (resp.ok) {
        const data = await resp.json();
        if (data.discovered) updateServicesCards(data.discovered);
        fetchServicesTelemetry(true);
      }
    } catch (e) {
      console.warn("Scan Fehler:", e);
    } finally {
      if (btn) btn.disabled = false;
      if (label) label.textContent = 'JETZT SCANNEN';
    }
  }

  // Live Vitals Polling (leichtes /api/vitals < 2 KB statt 98 KB /api/stats)
  let refreshIntervalMs = 8000;
  let refreshTimer = null;
  let isFetchingStats = false;
  let lastAiTelemetryAt = 0;
  let isFetchingAiTelemetry = false;
  let lastServicesTelemetryAt = 0;
  let isFetchingServicesTelemetry = false;

  async function fetchLiveStats(playSound = false) {
    if (document.hidden) return;
    if (isFetchingStats) return;
    isFetchingStats = true;
    if (playSound) playLcarsBeep(1400, 900);
    try {
      const resp = await fetch('/api/vitals');
      if (resp.ok) {
        const data = await resp.json();
        renderStats(data);
      }
    } catch (e) {
      console.warn("Telemetrie Fetch Fehler:", e);
    } finally {
      isFetchingStats = false;
    }
  }

  async function fetchAiTelemetry(force = false) {
    if (document.hidden && !force) return;
    const now = Date.now();
    if (!force && (now - lastAiTelemetryAt < 60000)) return;
    if (isFetchingAiTelemetry) return;
    isFetchingAiTelemetry = true;
    try {
      const resp = await fetch('/api/telemetry/ai');
      if (resp.ok) {
        const data = await resp.json();
        lastAiTelemetryAt = Date.now();
        renderStats(data);
        if (data.nine_router) renderNineRouterStats(data.nine_router);
        if (data.nine_router_origin) {
          renderNineRouterOrigin(data.nine_router_origin);
          setupNineRouterOriginSorting();
        }
        if (data.routellm) renderRoutellmStats(data.routellm);
        ensureChart(() => {
          initNineRouterCharts();
          initHermesChart();
          initSysAiTimelineChart();
        });
      }
    } catch (e) {
      console.warn("KI-Telemetrie Fetch Fehler:", e);
    } finally {
      isFetchingAiTelemetry = false;
    }
  }

  async function fetchServicesTelemetry(force = false) {
    if (document.hidden && !force) return;
    const now = Date.now();
    if (!force && (now - lastServicesTelemetryAt < 30000)) return;
    if (isFetchingServicesTelemetry) return;
    isFetchingServicesTelemetry = true;
    try {
      const resp = await fetch('/api/services/discovered');
      if (resp.ok) {
        const data = await resp.json();
        lastServicesTelemetryAt = Date.now();
        renderStats(data);
      }
    } catch (e) {
      console.warn("Services-Telemetrie Fetch Fehler:", e);
    } finally {
      isFetchingServicesTelemetry = false;
    }
  }

  function setRefreshInterval(ms) {
    refreshIntervalMs = ms;
    const rateEl = document.getElementById('refreshRateDisplay');
    if (rateEl) rateEl.textContent = (ms / 1000) + ' SEKUNDEN';
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => fetchLiveStats(false), refreshIntervalMs);
  }
  refreshTimer = setInterval(() => fetchLiveStats(false), refreshIntervalMs);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      fetchLiveStats(false);
      if (currentCategory === 'services') fetchServicesTelemetry(false);
      if (['ai', 'ai-info', 'db', '9router', 'hermes', 'ide'].includes(currentCategory)) fetchAiTelemetry(false);
      if (currentCategory === 'fantasy' && typeof loadFantasyData === 'function') loadFantasyData(false);
      if (currentCategory === 'homeassistant' && typeof loadHomeAssistantData === 'function') loadHomeAssistantData(false);
      if (currentCategory === 'solar' && typeof loadSolarData === 'function') loadSolarData(false);
      if (currentCategory === 'house' && typeof loadHouseData === 'function') loadHouseData(false);
      if (currentCategory === 'devteam' && typeof fetchDevteamData === 'function') fetchDevteamData(false);
      if (currentCategory === 'knowledge' && typeof fetchKnowledgeData === 'function') fetchKnowledgeData(false);
      if (currentCategory === 'research' && typeof fetchResearchData === 'function') fetchResearchData(false);
    }
  });

  // ---------------------------------------------------------------------------
  // CHART ENGINE: DUAL CHART.JS + NATIVES LCARS CANVAS (100% GARANTIE)
  // ---------------------------------------------------------------------------
  function ensureChart(cb, attempts = 30) {
    if (typeof Chart !== 'undefined') {
      try { cb(); } catch (e) { console.error('Chart init exception:', e); }
      return;
    }
    if (attempts > 0) {
      setTimeout(() => ensureChart(cb, attempts - 1), 50);
    } else {
      console.warn('Chart.js nicht verfügbar - aktiviere nativen LCARS Canvas Renderer.');
      try { cb(); } catch (e) { console.error('Fallback exception:', e); }
    }
  }

  // 1. Systemverlauf (Line Chart)
  function initHistoryChart() {
    const canvas = document.getElementById('historyChart');
    if (!canvas) return;

    const samples = currentHistorySamples;
    const labels = samples.map(s => s.time || '');
    const temps = samples.map(s => s.temp);
    const cpus = samples.map(s => s.cpu);
    const throttles = samples.map(s => s.throttled ? s.temp : null);
    const rams = samples.map(s => s.ram);

    if (typeof Chart !== 'undefined') {
      try {
        if (historyChart) {
          historyChart.data.labels = labels;
          historyChart.data.datasets[0].data = temps;
          historyChart.data.datasets[1].data = cpus;
          historyChart.data.datasets[2].data = throttles;
          historyChart.data.datasets[3].data = rams;
          historyChart.update('none');
          return;
        }
        const existingChart = Chart.getChart(canvas);
        if (existingChart) {
          try { existingChart.destroy(); } catch (e) {}
        }
        historyChart = new Chart(canvas, {
          type: 'line',
          data: {
            labels: labels,
            datasets: [
              {
                label: 'Temperatur (°C)',
                data: temps,
                borderColor: '#eb943a',
                backgroundColor: 'rgba(235, 148, 58, 0.12)',
                borderWidth: 2,
                tension: 0.25,
                pointRadius: labels.length > 40 ? 2 : 4,
                pointHoverRadius: 6,
                pointBackgroundColor: '#eb943a',
                fill: false,
                yAxisID: 'yTemp'
              },
              {
                label: 'CPU-Auslastung (%)',
                data: cpus,
                borderColor: '#8899ff',
                backgroundColor: 'rgba(136, 153, 255, 0.12)',
                borderWidth: 2,
                tension: 0.25,
                pointRadius: labels.length > 40 ? 2 : 4,
                pointHoverRadius: 6,
                pointBackgroundColor: '#8899ff',
                fill: false,
                yAxisID: 'yPercent'
              },
              {
                label: 'Throttling Aktiv',
                data: throttles,
                borderColor: '#cf4f4f',
                backgroundColor: '#cf4f4f',
                showLine: false,
                pointRadius: 6,
                yAxisID: 'yTemp'
              },
              {
                label: 'RAM (%)',
                data: rams,
                borderColor: '#baa4e5',
                backgroundColor: 'rgba(186, 164, 229, 0.12)',
                borderWidth: 2,
                tension: 0.25,
                pointRadius: labels.length > 40 ? 2 : 4,
                pointHoverRadius: 6,
                pointBackgroundColor: '#baa4e5',
                fill: false,
                hidden: !visibleDatasets[3],
                yAxisID: 'yPercent'
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 350 },
            plugins: {
              legend: { display: false },
              tooltip: {
                backgroundColor: '#000',
                borderColor: '#eb943a',
                borderWidth: 1,
                titleFont: { family: 'Antonio', size: 14 },
                bodyFont: { family: 'Share Tech Mono', size: 13 }
              }
            },
            scales: {
              x: {
                grid: { color: 'rgba(255, 255, 255, 0.08)' },
                ticks: { color: '#aaa', font: { family: 'Share Tech Mono' }, maxRotation: 0 }
              },
              yPercent: {
                position: 'left',
                min: 0,
                max: 100,
                grid: { color: 'rgba(255, 255, 255, 0.08)' },
                ticks: { color: '#8899ff', font: { family: 'Share Tech Mono' }, callback: v => v + '%' }
              },
              yTemp: {
                position: 'right',
                min: 20,
                max: 85,
                grid: { drawOnChartArea: false },
                ticks: { color: '#eb943a', font: { family: 'Share Tech Mono' }, callback: v => v + '°C' }
              }
            }
          }
        });

        if (samples.length === 0) {
          fetchHistoryData(activeRange);
        }
        return;
      } catch (e) {
        console.error('Chart.js history init error:', e);
      }
    }

    // Nativer Canvas Fallback
    renderNativeHistoryChart(canvas, samples);
    if (samples.length === 0) {
      fetchHistoryData(activeRange);
    }
  }

  // Nativer HTML5 2D Canvas Fallback für History-Graph
  function renderNativeHistoryChart(canvas, samples) {
    if (!canvas) return;
    const parent = canvas.parentElement;
    const w = parent ? parent.clientWidth : 600;
    const h = parent ? parent.clientHeight : 320;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    if (!samples || samples.length === 0) {
      ctx.fillStyle = '#eb943a';
      ctx.font = '14px "Share Tech Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('ODN DATENBANK: LADEN...', w / 2, h / 2);
      return;
    }

    const padLeft = 45;
    const padRight = 50;
    const padTop = 20;
    const padBottom = 28;
    const plotW = Math.max(10, w - padLeft - padRight);
    const plotH = Math.max(10, h - padTop - padBottom);

    // Gitterlinien
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const y = padTop + (plotH / 4) * i;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();

      const pct = Math.round(100 - i * 25);
      ctx.fillStyle = '#8899ff';
      ctx.font = '11px "Share Tech Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(pct + '%', padLeft - 6, y + 4);

      const tempVal = Math.round(85 - i * (65 / 4));
      ctx.fillStyle = '#eb943a';
      ctx.textAlign = 'left';
      ctx.fillText(tempVal + '°C', padLeft + plotW + 6, y + 4);
    }

    const n = samples.length;
    const getX = (idx) => padLeft + (n > 1 ? (idx / (n - 1)) * plotW : plotW / 2);
    const getYPercent = (val) => padTop + plotH - ((val || 0) / 100) * plotH;
    const getYTemp = (val) => padTop + plotH - (((val || 20) - 20) / 65) * plotH;

    // Zeitstempel unten
    ctx.fillStyle = '#888';
    ctx.font = '10px "Share Tech Mono", monospace';
    ctx.textAlign = 'center';
    const step = Math.max(1, Math.floor(n / 6));
    for (let i = 0; i < n; i += step) {
      if (samples[i] && samples[i].time) {
        ctx.fillText(samples[i].time, getX(i), h - 8);
      }
    }

    // Dataset 0: Temperatur (Orange)
    if (visibleDatasets[0]) {
      ctx.beginPath();
      ctx.strokeStyle = '#eb943a';
      ctx.lineWidth = 2.5;
      samples.forEach((s, i) => {
        const x = getX(i);
        const y = getYTemp(s.temp);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.fillStyle = '#eb943a';
      samples.forEach((s, i) => {
        ctx.beginPath();
        ctx.arc(getX(i), getYTemp(s.temp), 2.5, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    // Dataset 1: CPU (Blau)
    if (visibleDatasets[1]) {
      ctx.beginPath();
      ctx.strokeStyle = '#8899ff';
      ctx.lineWidth = 2;
      samples.forEach((s, i) => {
        const x = getX(i);
        const y = getYPercent(s.cpu);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.fillStyle = '#8899ff';
      samples.forEach((s, i) => {
        ctx.beginPath();
        ctx.arc(getX(i), getYPercent(s.cpu), 2.5, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    // Dataset 2: Throttling (Rot)
    if (visibleDatasets[2]) {
      ctx.fillStyle = '#cf4f4f';
      samples.forEach((s, i) => {
        if (s.throttled) {
          ctx.beginPath();
          ctx.arc(getX(i), getYTemp(s.temp), 5, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    }

    // Dataset 3: RAM (Lila)
    if (visibleDatasets[3]) {
      ctx.beginPath();
      ctx.strokeStyle = '#baa4e5';
      ctx.lineWidth = 2;
      samples.forEach((s, i) => {
        const x = getX(i);
        const y = getYPercent(s.ram);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
  }

  async function fetchHistoryData(range) {
    try {
      const resp = await fetch(`/api/history?range=${range}`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (!data.samples) return;

      currentHistorySamples = data.samples;
      const labels = data.samples.map(s => s.time);
      const temps = data.samples.map(s => s.temp);
      const cpus = data.samples.map(s => s.cpu);
      const throttles = data.samples.map(s => s.throttled ? s.temp : null);
      const rams = data.samples.map(s => s.ram);

      if (historyChart) {
        historyChart.data.labels = labels;
        historyChart.data.datasets[0].data = temps;
        historyChart.data.datasets[1].data = cpus;
        historyChart.data.datasets[2].data = throttles;
        historyChart.data.datasets[3].data = rams;
        historyChart.update();
      } else {
        const canvas = document.getElementById('historyChart');
        if (canvas) renderNativeHistoryChart(canvas, data.samples);
      }
    } catch (e) {
      console.warn("History Fetch Fehler:", e);
    }
  }

  function setChartRange(range, btnElem) {
    playLcarsBeep(1100, 1600);
    activeRange = range;
    document.querySelectorAll('.range-btn').forEach(btn => btn.classList.remove('active-range'));
    if (btnElem) {
      btnElem.classList.add('active-range');
    }
    fetchHistoryData(range);
  }

  function toggleDataset(idx) {
    visibleDatasets[idx] = !visibleDatasets[idx];
    playLcarsBeep(880, 1320);

    const btn = document.getElementById('dsBtn' + idx);
    if (btn) {
      btn.style.opacity = visibleDatasets[idx] ? '1' : '0.35';
    }

    if (historyChart) {
      historyChart.setDatasetVisibility(idx, visibleDatasets[idx]);
      historyChart.update();
    } else {
      const canvas = document.getElementById('historyChart');
      if (canvas) renderNativeHistoryChart(canvas, currentHistorySamples);
    }
  }

  // ---------------------------------------------------------------------------
  // 9ROUTER TELEMETRIE, CHARTS & TABELLEN ENGINE
  // ---------------------------------------------------------------------------
  function renderNineRouterStats(nrData) {
    if (!nrData) return;
    currentNineRouterData = nrData;

    // Totals & Metriken
    const totals = nrData.totals || {};
    const reqEl = document.getElementById('nrTotalRequests');
    if (reqEl) reqEl.textContent = totals.requests || 0;

    const tokEl = document.getElementById('nrTotalTokens');
    if (tokEl) tokEl.textContent = totals.tokens_formatted || (totals.total_tokens ? Number(totals.total_tokens).toLocaleString() : '0');

    const promptComplEl = document.getElementById('nrPromptComplTokens');
    if (promptComplEl) {
      promptComplEl.textContent = `Prompt: ${totals.prompt_formatted || totals.prompt_tokens || '0'} | Compl: ${totals.completion_formatted || totals.completion_tokens || '0'}`;
    }

    const cachedEl = document.getElementById('nrCachedTokens');
    if (cachedEl) {
      const rateStr = totals.cache_hit_rate ? ` (${totals.cache_hit_rate}% Quote)` : '';
      cachedEl.textContent = `Cached: ${totals.cached_formatted || totals.cached_tokens || '0'}${rateStr}`;
    }

    const savingsRateEl = document.getElementById('nrSavingsRate');
    if (savingsRateEl) {
      savingsRateEl.textContent = totals.cache_hit_rate_formatted || (totals.cache_hit_rate ? `${totals.cache_hit_rate}%` : '0.0%');
    }

    const savedTokensEl = document.getElementById('nrSavedTokens');
    if (savedTokensEl) {
      savedTokensEl.textContent = `Tokens gespart: ${totals.saved_tokens_formatted || totals.saved_tokens || '0'}`;
    }

    const savedCostEl = document.getElementById('nrSavedCost');
    if (savedCostEl) {
      const pct = totals.saved_cost_pct ? ` (-${totals.saved_cost_pct}%)` : '';
      savedCostEl.textContent = `Kosten gespart: ~${totals.saved_cost_formatted || '$0.00'}${pct}`;
    }

    const costEl = document.getElementById('nrTotalCost');
    if (costEl) costEl.textContent = totals.cost_formatted || `$${Number(totals.cost || 0).toFixed(4)}`;

    const uncachedCostEl = document.getElementById('nrUncachedCost');
    if (uncachedCostEl) {
      uncachedCostEl.textContent = `Ohne Cache: ~${totals.uncached_cost_formatted || '$0.00'}`;
    }

    const costSavingsSubEl = document.getElementById('nrCostSavingsSub');
    if (costSavingsSubEl) {
      costSavingsSubEl.textContent = `Ersparnis: ~${totals.saved_cost_formatted || '$0.00'}`;
    }

    const connCountEl = document.getElementById('nrActiveConnCount');
    if (connCountEl) {
      connCountEl.textContent = `${(nrData.connections || []).length}`;
    }

    const provListEl = document.getElementById('nrConnProvidersList');
    if (provListEl && nrData.connections && nrData.connections.length > 0) {
      provListEl.textContent = nrData.connections.map(c => (c.provider ? c.provider.toUpperCase() : '')).join(' • ');
    }

    // Only do heavy DOM table/list updates and chart updates if 'ai-info', 'ai', '9router', 'hermes' or 'agents' is visible
    if (currentCategory !== 'ai-info' && currentCategory !== 'agents' && currentCategory !== '9router' && currentCategory !== 'hermes' && currentCategory !== 'ide' && currentCategory !== 'ai') {
      return;
    }

    // Instances / Verursacher Table Rendering with dirty-checking
    const instTbody = document.getElementById('nineRouterInstancesTableBody');
    if (instTbody && nrData.by_instance) {
      const instFp = nrData.by_instance.map(i => `${i.key_prefix}:${i.requests}:${i.total_tokens}:${i.cost}`).join('|');
      if (instFp !== lastNrInstancesFingerprint) {
        lastNrInstancesFingerprint = instFp;
        if (nrData.by_instance.length === 0) {
          instTbody.innerHTML = '<tr><td colspan="9" style="padding:1rem; text-align:center; color:#888;">Keine Instanzen-Daten erfasst.</td></tr>';
        } else {
          let iHtml = '';
          nrData.by_instance.forEach(inst => {
            const dotColor = inst.is_active ? '#00e676' : '#ff5252';
            iHtml += `
              <tr style="border-bottom:1px solid rgba(255,255,255,0.08); font-family:var(--mono-family);">
                <td style="padding:0.55rem 0.5rem; font-weight:700; color:var(--c-primary);">
                  <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${dotColor}; margin-right:6px;"></span>
                  ${escapeHtml(inst.name)}
                </td>
                <td style="padding:0.55rem 0.5rem; color:#aaa; font-size:0.8rem;" title="${escapeHtml(inst.key)}">${escapeHtml(inst.key_prefix)}</td>
                <td style="padding:0.55rem 0.5rem; text-align:right;">${Number(inst.requests || 0).toLocaleString()}</td>
                <td style="padding:0.55rem 0.5rem; text-align:right;">${escapeHtml(inst.prompt_formatted || '0')}</td>
                <td style="padding:0.55rem 0.5rem; text-align:right;">${escapeHtml(inst.completion_formatted || '0')}</td>
                <td style="padding:0.55rem 0.5rem; text-align:right; color:var(--c-blue);">${escapeHtml(inst.cached_formatted || '0')}</td>
                <td style="padding:0.55rem 0.5rem; text-align:right; font-weight:700; color:var(--c-primary);">${escapeHtml(inst.total_formatted || '0')}</td>
                <td style="padding:0.55rem 0.5rem; text-align:right; color:var(--c-gold);">${escapeHtml(inst.cost_formatted || '$0.00')}</td>
                <td style="padding:0.55rem 0.5rem; text-align:center;">
                  <div style="display:flex; align-items:center; gap:6px;">
                    <div style="flex:1; background:rgba(255,255,255,0.1); height:6px; border-radius:3px; overflow:hidden;">
                      <div style="width:${inst.percent || 0}%; background:var(--c-primary); height:100%;"></div>
                    </div>
                    <span style="font-size:0.75rem; min-width:38px; text-align:right;">${inst.percent_formatted || '0.0%'}</span>
                  </div>
                </td>
              </tr>
            `;
          });
          instTbody.innerHTML = iHtml;
        }
      }
    }

    // Provider Connections List Rendering with dirty-checking
    const connList = document.getElementById('nineRouterConnectionsList');
    if (connList && nrData.connections) {
      const connFp = nrData.connections.map(c => `${c.provider}:${c.is_active}:${c.priority}`).join('|');
      if (connFp !== lastNrConnFingerprint) {
        lastNrConnFingerprint = connFp;
        if (nrData.connections.length === 0) {
          connList.innerHTML = '<div style="color:#888; font-size:0.85rem; padding:0.5rem;">Keine Provider-Verbindungen konfiguriert.</div>';
        } else {
          let cHtml = '';
          nrData.connections.forEach(conn => {
            const badgeCls = conn.is_active ? 'badge-online' : 'badge-offline';
            const badgeTxt = conn.is_active ? 'AKTIV // VERBUNDEN' : 'INAKTIV';
            cHtml += `
              <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(0,0,0,0.5); padding:0.6rem 0.8rem; border-left:4px solid var(--c-primary); border-radius:6px; flex-wrap:wrap; gap:0.5rem;">
                <div>
                  <div style="font-weight:700; color:var(--c-primary); font-size:0.95rem;">${escapeHtml(conn.provider.toUpperCase())} // ${escapeHtml(conn.name || conn.provider)}</div>
                  <div style="font-family:var(--mono-family); font-size:0.78rem; color:#888;">Auth: ${escapeHtml((conn.auth_type || '').toUpperCase())} | Prio: ${conn.priority} ${conn.email ? '| ' + escapeHtml(conn.email) : ''}</div>
                </div>
                <div>
                  <span class="badge-status ${badgeCls}">${badgeTxt}</span>
                </div>
              </div>
            `;
          });
          connList.innerHTML = cHtml;
        }
      }
    }

    // Recent History Table Rendering with dirty-checking
    const tbody = document.getElementById('nineRouterHistoryTableBody');
    if (tbody && nrData.recent_history) {
      const histFp = (nrData.recent_history || []).map(r => `${r.id}:${r.status}:${r.total_tokens}`).join('|');
      if (histFp !== lastNrHistoryFingerprint) {
        lastNrHistoryFingerprint = histFp;
        if (nrData.recent_history.length === 0) {
          tbody.innerHTML = '<tr><td colspan="10" style="padding:0.8rem; text-align:center; color:#888;">Keine Transaktionen aufgezeichnet.</td></tr>';
        } else {
          let hHtml = '';
          nrData.recent_history.forEach(r => {
            const badgeClass = (r.status === 'ok') ? 'badge-online' : 'badge-offline';
            hHtml += `
              <tr style="border-bottom:1px solid rgba(255,255,255,0.08); font-family:var(--mono-family);">
                <td style="padding:0.45rem 0.4rem; color:var(--c-gold);">#${r.id}</td>
                <td style="padding:0.45rem 0.4rem; white-space:nowrap; color:#ccc;">${escapeHtml(r.time_display)}</td>
                <td style="padding:0.45rem 0.4rem;"><span style="color:var(--c-blue); font-weight:700;">${escapeHtml((r.provider || '').toUpperCase())}</span></td>
                <td style="padding:0.45rem 0.4rem; max-width:180px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(r.model)}">${escapeHtml(r.model)}</td>
                <td style="padding:0.45rem 0.4rem; white-space:nowrap;">${Number(r.prompt_tokens || 0).toLocaleString()}</td>
                <td style="padding:0.45rem 0.4rem; white-space:nowrap;">${Number(r.completion_tokens || 0).toLocaleString()}</td>
                <td style="padding:0.45rem 0.4rem; white-space:nowrap; color:var(--c-blue);">${Number(r.cached_tokens || 0).toLocaleString()}</td>
                <td style="padding:0.45rem 0.4rem; white-space:nowrap; font-weight:700; color:var(--c-primary);">${Number(r.total_tokens || 0).toLocaleString()}</td>
                <td style="padding:0.45rem 0.4rem; white-space:nowrap; color:var(--c-gold);">${escapeHtml(r.cost_formatted || ('$' + Number(r.cost || 0).toFixed(4)))}</td>
                <td style="padding:0.45rem 0.4rem;">
                  <span class="badge-status ${badgeClass}" style="padding:0.15rem 0.4rem; font-size:0.75rem;">
                    ${escapeHtml((r.status || 'OK').toUpperCase())}
                  </span>
                </td>
              </tr>
            `;
          });
          tbody.innerHTML = hHtml;
        }
      }
    }

    // Charts nur im aktiven Tab 'ai-info' aktualisieren
    if (currentCategory === 'ai-info' && (nineRouterModelChart || nineRouterTimelineChart)) {
      initNineRouterCharts(nrData);
    }
  }

  // --- Token-Herkunft (Kostenanalyse) -------------------------------------
  // Die Server-Renderung liefert dieselben Zahlen; dieses Rendering haelt
  // sie nach einem /api/stats-Reload aktuell, ohne die ganze Seite zu laden.
  function nrNum(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : -1;
  }

  function sortNineRouterOrigin(models) {
    const f = nrOriginSortField;
    const dir = nrOriginSortDir;
    return models.slice().sort((a, b) => {
      if (f === 'in_out_ratio') {
        return ((a.in_out_ratio ?? -1) - (b.in_out_ratio ?? -1)) * dir;
      }
      return (nrNum(a[f]) - nrNum(b[f])) * dir;
    });
  }

  function renderNineRouterOrigin(org) {
    if (!org) return;
    currentNineRouterOrigin = org;
    const tbody = document.getElementById('nrOriginModelsTableBody');
    if (!tbody) return;

    const models = sortNineRouterOrigin(org.by_model || []);
    if (!models.length) {
      tbody.innerHTML = '<tr><td colspan="9" style="padding:1rem; text-align:center; color:#888;">Keine Herkunfts-Daten erfasst.</td></tr>';
      return;
    }

    tbody.innerHTML = models.map(m => {
      const ratio = (m.in_out_ratio == null)
        ? '—'
        : `${m.in_out_ratio}:1`;
      const badge = m.is_free
        ? '<span class="badge-status badge-online" style="font-size:0.7rem; padding:0.15rem 0.4rem;">GRATIS</span>'
        : '<span class="badge-status badge-offline" style="font-size:0.7rem; padding:0.15rem 0.4rem;">BEZAHLT</span>';
      return `
        <tr style="border-bottom:1px solid rgba(255,255,255,0.08); font-family:var(--mono-family);">
          <td style="padding:0.55rem 0.5rem; color:var(--c-blue); font-weight:700;">${escapeHtml((m.provider || '').toUpperCase())}</td>
          <td style="padding:0.55rem 0.5rem; max-width:220px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(m.model)}">${escapeHtml(m.model)}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right;">${Number(m.requests || 0).toLocaleString()}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right;">${escapeHtml(m.prompt_formatted || '0')}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right;">${escapeHtml(m.completion_formatted || '0')}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right;">${escapeHtml(ratio)}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right; color:var(--c-gold); font-weight:700;">${escapeHtml(m.cost_formatted || '$0.00')}</td>
          <td style="padding:0.55rem 0.5rem; text-align:right;">${Number(m.cost_share_pct || 0)}%</td>
          <td style="padding:0.55rem 0.5rem; text-align:center;">${badge}</td>
        </tr>`;
    }).join('');

    const fs = org.free_share || {};
    const hr = (org.headroom || {}).live || {};
    const setText = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    setText('nrOriginPaidCost', fs.paid_cost_formatted || '$0.00');
    setText('nrOriginFreeCost', `davon gratis: ${fs.free_cost_formatted || '$0.00'}`);
    setText('nrOriginHrTokensSaved', hr.tokens_saved_formatted || '0');
    setText('nrOriginHrRequests', String(hr.requests || 0));
    setText('nrOriginHrCostSaved', hr.cost_saved_formatted || '$0.00');
    const hrStateEl = document.getElementById('nrOriginHeadroomState');
    if (hrStateEl) {
      if (org.headroom && org.headroom.enabled && hr.online) {
        hrStateEl.textContent = 'AKTIV';
        hrStateEl.style.color = 'var(--c-primary)';
      } else if (org.headroom && org.headroom.enabled) {
        hrStateEl.textContent = 'OFFLINE';
        hrStateEl.style.color = 'var(--c-gold)';
      } else {
        hrStateEl.textContent = 'INAKTIV';
        hrStateEl.style.color = 'var(--c-primary)';
      }
    }

    renderNineRouterDaily(org.daily || []);
  }

  function renderNineRouterDaily(daily) {
    const host = document.getElementById('nrOriginDaily');
    if (!host) return;
    if (!daily.length) {
      host.innerHTML = '<div style="color:#888; font-size:0.85rem; padding:0.5rem;">Keine Verlaufsdaten erfasst.</div>';
      return;
    }
    const max = Math.max(...daily.map(d => Number(d.cost || 0)), 0);
    host.innerHTML = daily.map(d => {
      const cost = Number(d.cost || 0);
      const h = max > 0 ? (cost / max * 130) : 0;
      const label = String(d.date || '');
      const tip = `${d.date}: ${d.requests} Requests, ${d.prompt_mio} Mio Input-Token, ${d.cost_formatted}`;
      return `
        <div style="flex:0 0 46px; display:flex; flex-direction:column; align-items:center; gap:0.25rem;" title="${escapeHtml(tip)}">
          <span style="font-size:0.65rem; color:var(--c-gold); font-family:var(--mono-family);">${escapeHtml(d.cost_formatted || '$0.00')}</span>
          <div style="width:100%; height:${h}px; min-height:2px; background:linear-gradient(180deg, var(--c-primary), var(--c-blue)); border-radius:3px 3px 0 0;"></div>
          <span style="font-size:0.6rem; color:#888; font-family:var(--mono-family);">${escapeHtml(label.slice(8))}.${escapeHtml(label.slice(5, 7))}</span>
        </div>`;
    }).join('');
  }

  function setupNineRouterOriginSorting() {
    document.querySelectorAll('th[data-nr-sort]').forEach(th => {
      if (th.dataset.nrSortBound) return;
      th.dataset.nrSortBound = '1';
      th.addEventListener('click', () => {
        const field = th.dataset.nrSort;
        if (nrOriginSortField === field) {
          nrOriginSortDir = -nrOriginSortDir;
        } else {
          nrOriginSortField = field;
          nrOriginSortDir = (field === 'cost' || field === 'requests' || field === 'prompt_tokens' || field === 'in_out_ratio') ? -1 : 1;
        }
        if (currentNineRouterOrigin) renderNineRouterOrigin(currentNineRouterOrigin);
      });
    });
  }

  async function fetchNineRouterTokenOrigin() {
    try {
      const resp = await fetch('/api/9router/token-origin');
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && data.status) renderNineRouterOrigin(data);
    } catch (e) {
      console.warn('9Router Token-Origin Fetch Fehler:', e);
    }
  }

  async function fetchNineRouterStats(playSound = false) {
    if (playSound) playLcarsBeep(1400, 900);
    try {
      const resp = await fetch('/api/9router/stats');
      if (resp.ok) {
        const data = await resp.json();
        renderNineRouterStats(data);
        initNineRouterCharts(data);
      }
    } catch (e) {
      console.warn("9Router Fetch Fehler:", e);
    }
  }

  // ---------------------------------------------------------------------------
  // ROUTELLM: Routing-Verteilung (Pie) + Token-Savings (Stacked Bar)
  // ---------------------------------------------------------------------------
  let routellmRoutingChart = null;

  function renderRoutellmStats(data) {
    if (!data) return;
    currentRoutellm = data;
    initRoutellmRoutingChart(data);
    renderRoutellmRoutingLegend(data);
    renderRoutellmSavings(data);
  }

  // Legende wird auch live neu geschrieben: sonst stehen nach einem
  // /api/system-stats-Refresh noch die Server-Werte, waehrend der Balken
  // schon aktualisiert ist.
  function renderRoutellmRoutingLegend(data) {
    const host = document.getElementById('routellmRoutingLegend');
    if (!host) return;
    const palette = ['#eb943a', '#8899ff', '#10b981', '#baa4e5', '#faad44'];
    const models = (data?.routing?.by_model || []).filter(m => (m.requests || 0) > 0);
    if (!models.length) return;

    host.innerHTML = models.map((m, i) => `
      <div style="display:flex; align-items:center; justify-content:space-between; gap:0.5rem; font-family:var(--mono-family); font-size:0.82rem;">
        <span style="display:flex; align-items:center; gap:0.4rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(m.model)}">
          <span style="width:10px; height:10px; border-radius:2px; background:${palette[i % palette.length]};"></span>
          <span style="color:#ddd;">${escapeHtml(m.model)}</span>
        </span>
        <span style="color:var(--c-gold); font-weight:700; white-space:nowrap;">${m.requests} // ${m.share_pct}%</span>
      </div>`).join('');
  }

  function initRoutellmRoutingChart(data) {
    const canvas = document.getElementById('routellmRoutingChart');
    if (!canvas) return;
    const models = (data?.routing?.by_model || []).filter(m => (m.requests || 0) > 0);
    const palette = ['#eb943a', '#8899ff', '#10b981', '#baa4e5', '#faad44'];

    if (!models.length) return;

    const labels = models.map(m => m.model);
    const values = models.map(m => m.requests || 0);
    const total = values.reduce((a, b) => a + b, 0) || 1;

    if (typeof Chart === 'undefined') {
      renderNativeRoutingPie(canvas, models, palette);
      return;
    }
    try {
      if (routellmRoutingChart) {
        routellmRoutingChart.data.labels = labels;
        routellmRoutingChart.data.datasets[0].data = values;
        routellmRoutingChart.data.datasets[0].backgroundColor = palette.slice(0, labels.length);
        routellmRoutingChart.update('none');
        return;
      }
      const existing = Chart.getChart(canvas);
      if (existing) { try { existing.destroy(); } catch (e) {} }
      routellmRoutingChart = new Chart(canvas, {
        type: 'pie',
        data: {
          labels: labels,
          datasets: [{
            data: values,
            backgroundColor: palette.slice(0, labels.length),
            borderColor: '#000000',
            borderWidth: 2
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 350 },
          plugins: {
            legend: { display: false },
            tooltip: {
              backgroundColor: '#000',
              borderColor: '#eb943a',
              borderWidth: 1,
              titleFont: { family: 'Antonio', size: 14 },
              bodyFont: { family: 'Share Tech Mono', size: 12 },
              callbacks: {
                label: (ctx) => {
                  const v = ctx.raw || 0;
                  return ` ${ctx.label}: ${v} (${(v / total * 100).toFixed(1)}%)`;
                }
              }
            }
          }
        }
      });
    } catch (e) {
      console.error('RouteLLM Pie error:', e);
      renderNativeRoutingPie(canvas, models, palette);
    }
  }

  // Chart.js nicht verfuegbar (CDN blockiert): gleiche Daten als Canvas-Pie.
  function renderNativeRoutingPie(canvas, models, palette) {
    const parent = canvas.parentElement;
    const size = Math.min(parent ? parent.clientWidth : 260, parent ? parent.clientHeight : 260) || 260;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2, cy = size / 2, r = size * 0.46;
    const total = models.reduce((a, m) => a + (m.requests || 0), 0) || 1;
    let a0 = -Math.PI / 2;
    models.forEach((m, i) => {
      const slice = ((m.requests || 0) / total) * Math.PI * 2;
      if (slice <= 0) return;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, a0, a0 + slice);
      ctx.closePath();
      ctx.fillStyle = palette[i % palette.length];
      ctx.fill();
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 2;
      ctx.stroke();
      a0 += slice;
    });

    ctx.fillStyle = '#fff';
    ctx.font = 'bold 15px "Antonio", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ROUTE', cx, cy - 8);
    ctx.fillStyle = '#eb943a';
    ctx.font = '12px "Share Tech Mono", monospace';
    ctx.fillText(String(models.length) + ' MODELLE', cx, cy + 10);
  }

  // Stacked Bar: Headroom-Ersparnis vs. Netto-Prompt.
  // ponytail: rein aus Payload berechnet. Sobald 9router Caveman-Token
  // persistiert, kommt das Segment hier dazu (Backend liefert es dann).
  function renderRoutellmSavings(data) {
    const host = document.getElementById('routellmSavingsBar');
    if (!host) return;
    const s = data?.savings;
    if (!s || !s.requests) return;

    const orig = Number(s.original_tokens) || 0;
    const head = Number(s.headroom_saved) || 0;
    const net = Number(s.net_tokens) || 0;
    if (!orig) return;

    // Auf 2 Stellen runden: sonst zeigt der Balken 1.1770419233113756 %,
    // waehrend die Beschriftung "1.19 %" sagt — die beiden duerfen nicht
    // um Bruchteile einer Zahl auseinanderlaufen.
    const headPct = Math.max(0, Math.min(100, Math.round(head / orig * 10000) / 100));
    const seg = (pct, color, label) =>
      `<div style="width:${pct}%; background:${color};" title="${escapeHtml(label)}"></div>`;

    host.innerHTML = seg(headPct, '#eb943a', `Headroom: ${head} Token`) +
                     seg(100 - headPct, '#10b981', `Netto: ${net} Token`);
  }

  async function fetchRoutellmStats(window) {
    try {
      const q = window ? `?window=${encodeURIComponent(window)}` : '';
      const resp = await fetch('/api/routellm/stats' + q);
      if (!resp.ok) return;
      const data = await resp.json();
      renderRoutellmStats(data);
    } catch (e) {
      console.warn('RouteLLM Stats Fetch Fehler:', e);
    }
  }

  function initNineRouterCharts(nrData) {
    if (nrData) currentNineRouterData = nrData;
    const data = currentNineRouterData || initialStats?.nine_router;
    if (!data) return;

    initNineRouterModelChart(data);
    initNineRouterTimelineChart(data);
    initSysAiTimelineChart(data);
  }

  function initNineRouterModelChart(data) {
    const canvas = document.getElementById('nineRouterModelChart');
    if (!canvas) return;

    const modelsObj = data?.by_model || {};
    let labels = Object.keys(modelsObj);
    let values = labels.map(k => (modelsObj[k].promptTokens || 0) + (modelsObj[k].completionTokens || 0));
    const palette = ['#eb943a', '#baa4e5', '#8899ff', '#faad44', '#10b981', '#cf4f4f', '#06b6d4'];

    if (!labels.length || values.every(v => v === 0)) {
      labels = ['Keine Daten'];
      values = [1];
    }

    if (typeof Chart !== 'undefined') {
      try {
        if (nineRouterModelChart) {
          nineRouterModelChart.data.labels = labels;
          nineRouterModelChart.data.datasets[0].data = values;
          nineRouterModelChart.data.datasets[0].backgroundColor = palette.slice(0, labels.length);
          nineRouterModelChart.update('none');
          return;
        }
        const existing = Chart.getChart(canvas);
        if (existing) {
          try { existing.destroy(); } catch (e) {}
        }
        nineRouterModelChart = new Chart(canvas, {
          type: 'doughnut',
          data: {
            labels: labels,
            datasets: [{
              data: values,
              backgroundColor: palette.slice(0, labels.length),
              borderColor: '#000000',
              borderWidth: 2
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '68%',
            animation: { duration: 350 },
            plugins: {
              legend: {
                display: true,
                position: 'bottom',
                labels: {
                  color: '#ccc',
                  font: { family: 'Share Tech Mono', size: 11 },
                  boxWidth: 12
                }
              },
              tooltip: {
                backgroundColor: '#000',
                borderColor: '#eb943a',
                borderWidth: 1,
                titleFont: { family: 'Antonio', size: 14 },
                bodyFont: { family: 'Share Tech Mono', size: 12 },
                callbacks: {
                  label: function(ctx) {
                    const val = ctx.raw || 0;
                    return ` ${ctx.label}: ${val.toLocaleString()} Tokens`;
                  }
                }
              }
            }
          }
        });
        return;
      } catch (e) {
        console.error('9Router Model Chart error:', e);
      }
    }
  }

  function initSysAiTimelineChart(nrData) {
    const canvas = document.getElementById('sysAiTimelineChart');
    if (!canvas) return;

    const data = nrData || currentNineRouterData || initialStats?.nine_router;
    const hourly = (data?.hourly_timeline_24h || []);

    let labels = [];
    let tokens = [];
    let costs = [];
    let sumTokens = 0;

    if (hourly.length > 0) {
      labels = hourly.map(h => h.label || (h.timestamp ? h.timestamp.substring(11, 16) : ''));
      tokens = hourly.map(h => h.tokens || 0);
      costs = hourly.map(h => h.cost || 0);
      sumTokens = tokens.reduce((a, b) => a + b, 0);
    } else {
      // Fallback: 24h Slots leer anzeigen
      labels = ['00:00', '04:00', '08:00', '12:00', '16:00', '20:00'];
      tokens = [0, 0, 0, 0, 0, 0];
      costs = [0, 0, 0, 0, 0, 0];
    }

    const totalEl = document.getElementById('sysAiChartTotal24h');
    if (totalEl) {
      const mTok = (sumTokens / 1_000_000).toFixed(2);
      totalEl.innerHTML = `24h: <strong style="color:var(--c-primary);">${mTok}M Tok</strong>`;
    }

    if (typeof Chart !== 'undefined') {
      try {
        if (sysAiTimelineChart) {
          sysAiTimelineChart.data.labels = labels;
          sysAiTimelineChart.data.datasets[0].data = tokens;
          sysAiTimelineChart.data.datasets[1].data = costs;
          sysAiTimelineChart.update('none');
          return;
        }
        const existing = Chart.getChart(canvas);
        if (existing) {
          try { existing.destroy(); } catch (e) {}
        }
        sysAiTimelineChart = new Chart(canvas, {
          type: 'bar',
          data: {
            labels: labels,
            datasets: [
              {
                label: 'Tokens (Std)',
                data: tokens,
                backgroundColor: 'rgba(235, 148, 58, 0.75)',
                borderColor: '#eb943a',
                borderWidth: 1,
                borderRadius: 2,
                yAxisID: 'y'
              },
              {
                label: 'Kosten ($)',
                type: 'line',
                data: costs,
                borderColor: '#faad44',
                backgroundColor: '#faad44',
                borderWidth: 1.5,
                pointRadius: 1.5,
                pointHoverRadius: 4,
                tension: 0.25,
                yAxisID: 'yCost'
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 250 },
            plugins: {
              legend: { display: false },
              tooltip: {
                backgroundColor: '#000',
                borderColor: '#eb943a',
                borderWidth: 1,
                titleFont: { family: 'Antonio', size: 12 },
                bodyFont: { family: 'Share Tech Mono', size: 11 },
                callbacks: {
                  label: function(ctx) {
                    if (ctx.dataset.yAxisID === 'yCost') {
                      return ` Kosten: $${Number(ctx.raw || 0).toFixed(4)}`;
                    }
                    return ` Tokens: ${Number(ctx.raw || 0).toLocaleString()}`;
                  }
                }
              }
            },
            scales: {
              x: {
                grid: { display: false },
                ticks: { color: '#888', font: { family: 'Share Tech Mono', size: 9 }, maxRotation: 0 }
              },
              y: {
                position: 'left',
                grid: { color: 'rgba(255, 255, 255, 0.05)' },
                ticks: {
                  color: '#888',
                  font: { family: 'Share Tech Mono', size: 9 },
                  callback: function(val) {
                    if (val >= 1000000) return (val / 1000000).toFixed(1) + 'M';
                    if (val >= 1000) return (val / 1000).toFixed(0) + 'k';
                    return val;
                  }
                }
              },
              yCost: {
                position: 'right',
                grid: { display: false },
                ticks: {
                  color: '#faad44',
                  font: { family: 'Share Tech Mono', size: 9 },
                  callback: function(val) {
                    return '$' + Number(val).toFixed(2);
                  }
                }
              }
            }
          }
        });
        return;
      } catch (e) {
        console.error('SysAiTimelineChart error:', e);
      }
    }
  }

  function initNineRouterTimelineChart(data) {
    const canvas = document.getElementById('nineRouterTimelineChart');
    if (!canvas) return;

    const history = (data?.recent_history || []).slice().reverse();
    const labels = history.map(r => {
      if (r.time_display) {
        const parts = r.time_display.split(' ');
        return parts.length > 1 ? parts[1] : parts[0];
      }
      return '#' + r.id;
    });

    const promptToks = history.map(r => r.prompt_tokens || 0);
    const cachedToks = history.map(r => r.cached_tokens || 0);
    const complToks = history.map(r => r.completion_tokens || 0);
    const costs = history.map(r => r.cost || 0);

    if (typeof Chart !== 'undefined') {
      try {
        if (nineRouterTimelineChart) {
          nineRouterTimelineChart.data.labels = labels.length ? labels : ['Keine Daten'];
          nineRouterTimelineChart.data.datasets[0].data = promptToks.length ? promptToks : [0];
          nineRouterTimelineChart.data.datasets[1].data = cachedToks.length ? cachedToks : [0];
          nineRouterTimelineChart.data.datasets[2].data = complToks.length ? complToks : [0];
          nineRouterTimelineChart.data.datasets[3].data = costs.length ? costs : [0];
          nineRouterTimelineChart.update('none');
          return;
        }
        const existing = Chart.getChart(canvas);
        if (existing) {
          try { existing.destroy(); } catch (e) {}
        }
        nineRouterTimelineChart = new Chart(canvas, {
          type: 'bar',
          data: {
            labels: labels.length ? labels : ['Keine Daten'],
            datasets: [
              {
                label: 'Prompt Tokens',
                data: promptToks.length ? promptToks : [0],
                backgroundColor: 'rgba(235, 148, 58, 0.8)',
                borderColor: '#eb943a',
                borderWidth: 1,
                stack: 'tokens',
                yAxisID: 'y'
              },
              {
                label: 'Cached Tokens',
                data: cachedToks.length ? cachedToks : [0],
                backgroundColor: 'rgba(16, 185, 129, 0.8)',
                borderColor: '#10b981',
                borderWidth: 1,
                stack: 'tokens',
                yAxisID: 'y'
              },
              {
                label: 'Completion Tokens',
                data: complToks.length ? complToks : [0],
                backgroundColor: 'rgba(136, 153, 255, 0.8)',
                borderColor: '#8899ff',
                borderWidth: 1,
                stack: 'tokens',
                yAxisID: 'y'
              },
              {
                label: 'Kosten ($)',
                type: 'line',
                data: costs.length ? costs : [0],
                borderColor: '#faad44',
                backgroundColor: '#faad44',
                borderWidth: 2,
                pointRadius: 3,
                pointHoverRadius: 6,
                tension: 0.2,
                yAxisID: 'yCost'
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: { duration: 350 },
            plugins: {
              legend: {
                display: true,
                position: 'top',
                labels: {
                  color: '#ccc',
                  font: { family: 'Share Tech Mono', size: 11 },
                  boxWidth: 12
                }
              },
              tooltip: {
                backgroundColor: '#000',
                borderColor: '#eb943a',
                borderWidth: 1,
                titleFont: { family: 'Antonio', size: 14 },
                bodyFont: { family: 'Share Tech Mono', size: 12 },
                callbacks: {
                  label: function(ctx) {
                    if (ctx.dataset.yAxisID === 'yCost') {
                      return ` Kosten: $${Number(ctx.raw || 0).toFixed(4)}`;
                    }
                    return ` ${ctx.dataset.label}: ${Number(ctx.raw || 0).toLocaleString()} Tokens`;
                  }
                }
              }
            },
            scales: {
              x: {
                stacked: true,
                grid: { color: 'rgba(255, 255, 255, 0.07)' },
                ticks: { color: '#aaa', font: { family: 'Share Tech Mono', size: 11 } }
              },
              y: {
                stacked: true,
                grid: { color: 'rgba(255, 255, 255, 0.07)' },
                ticks: {
                  color: '#aaa',
                  font: { family: 'Share Tech Mono', size: 11 },
                  callback: function(val) {
                    if (val >= 1000000) return (val / 1000000).toFixed(1) + 'M';
                    if (val >= 1000) return (val / 1000).toFixed(0) + 'k';
                    return val;
                  }
                }
              },
              yCost: {
                position: 'right',
                grid: { drawOnChartArea: false },
                ticks: {
                  color: '#faad44',
                  font: { family: 'Share Tech Mono', size: 11 },
                  callback: function(val) {
                    return '$' + Number(val).toFixed(4);
                  }
                }
              }
            }
          }
        });
        return;
      } catch (e) {
        console.error('9Router Timeline Chart error:', e);
      }
    }
  }

  // 2. Hermes Donut Chart (Modell Token-Verteilung)
  function initHermesChart() {
    const canvas = document.getElementById('hermesChart');
    if (!canvas) return;

    const models = initialStats?.hermes?.models || [];
    let labels = models.map(m => m.model);
    let data = models.map(m => m.total_tokens);
    const palette = ['#eb943a', '#baa4e5', '#8899ff', '#ea9c72', '#edb378', '#cf4f4f', '#10b981'];

    if (!data.length || data.every(v => v === 0)) {
      labels = ['Keine Daten'];
      data = [1];
    }

    if (typeof Chart !== 'undefined') {
      try {
        if (hermesChart) {
          hermesChart.data.labels = labels;
          hermesChart.data.datasets[0].data = data;
          hermesChart.data.datasets[0].backgroundColor = palette.slice(0, labels.length);
          hermesChart.update('none');
          return;
        }
        const existingChart = Chart.getChart(canvas);
        if (existingChart) {
          try { existingChart.destroy(); } catch (e) {}
        }
        hermesChart = new Chart(canvas, {
          type: 'doughnut',
          data: {
            labels: labels,
            datasets: [{
              data: data,
              backgroundColor: palette.slice(0, labels.length),
              borderColor: '#000000',
              borderWidth: 2
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '68%',
            animation: { duration: 350 },
            plugins: {
              legend: { display: false },
              tooltip: {
                backgroundColor: '#000',
                borderColor: '#baa4e5',
                borderWidth: 1,
                titleFont: { family: 'Antonio', size: 14 },
                bodyFont: { family: 'Share Tech Mono', size: 12 }
              }
            }
          }
        });
        return;
      } catch (e) {
        console.error('Hermes Chart.js error:', e);
      }
    }

    // Nativer Canvas Fallback
    renderNativeDonutChart(canvas, models);
  }

  function renderNativeDonutChart(canvas, models) {
    if (!canvas) return;
    const parent = canvas.parentElement;
    const size = Math.min(parent ? parent.clientWidth : 260, parent ? parent.clientHeight : 260) || 260;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const outerR = size * 0.46;
    const innerR = size * 0.32;

    const palette = ['#eb943a', '#baa4e5', '#8899ff', '#ea9c72', '#edb378', '#cf4f4f', '#10b981'];
    const total = (models || []).reduce((acc, m) => acc + (m.total_tokens || 0), 0) || 1;

    let startAngle = -Math.PI / 2;
    if (models && models.length > 0) {
      models.forEach((m, idx) => {
        const slice = ((m.total_tokens || 0) / total) * Math.PI * 2;
        if (slice <= 0) return;
        const endAngle = startAngle + slice;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, startAngle, endAngle);
        ctx.arc(cx, cy, innerR, endAngle, startAngle, true);
        ctx.closePath();
        ctx.fillStyle = palette[idx % palette.length];
        ctx.fill();
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 2;
        ctx.stroke();
        startAngle = endAngle;
      });
    } else {
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
      ctx.arc(cx, cy, innerR, Math.PI * 2, 0, true);
      ctx.closePath();
      ctx.fillStyle = '#333333';
      ctx.fill();
    }

    // Zentrierte Beschriftung
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 15px "Antonio", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('TOKENS', cx, cy - 8);

    ctx.fillStyle = '#eb943a';
    ctx.font = '12px "Share Tech Mono", monospace';
    const totalStr = total > 1000000 ? (total / 1000000).toFixed(1) + 'M' : (total / 1000).toFixed(0) + 'k';
    ctx.fillText(totalStr, cx, cy + 10);
  }

  // ---------------------------------------------------------------------------
  // LCARS KI-AGENTEN CHAT ENGINE
  // ---------------------------------------------------------------------------
  let chatHistory = [];
  let chatModels = ['ag/gemini-3-flash', 'openrouter/openrouter/free'];
  let currentChatModel = localStorage.getItem('lcars-chat-model') || 'ag/gemini-3-flash';
  let isChatGenerating = false;

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function formatTimeNow() {
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' +
           String(d.getMinutes()).padStart(2, '0') + ':' +
           String(d.getSeconds()).padStart(2, '0');
  }

  function formatMessageText(text) {
    if (!text) return '';
    const codeBlocks = [];
    let processed = text.replace(/```([a-zA-Z0-9_-]*)\\n?([\\s\\S]*?)```/g, (match, lang, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push(`<pre class="lcars-code-block"><code>${escapeHtml(code.trim())}</code></pre>`);
      return `###CODEBLOCK_${idx}###`;
    });

    processed = escapeHtml(processed);

    processed = processed.replace(/`([^`]+)`/g, (match, code) => {
      return `<code class="lcars-inline-code">${code}</code>`;
    });

    processed = processed.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');

    codeBlocks.forEach((block, idx) => {
      processed = processed.replace(`###CODEBLOCK_${idx}###`, block);
    });

    return processed;
  }

  function appendChatMessage(role, content, modelName = null, isError = false) {
    const log = document.getElementById('lcarsChatLog');
    if (!log) return;

    const msgDiv = document.createElement('div');
    const timeStr = formatTimeNow();

    let cssClass = 'lcars-msg ';
    let senderLabel = '';

    if (isError) {
      cssClass += 'lcars-msg-error';
      senderLabel = '⚠️ SYSTEM // WARNUNG';
    } else if (role === 'user') {
      cssClass += 'lcars-msg-user';
      senderLabel = '▶ USER // ODN-TERMINAL';
    } else {
      cssClass += 'lcars-msg-agent';
      senderLabel = `▶ AGENT // ${escapeHtml(modelName || currentChatModel)}`;
    }

    msgDiv.className = cssClass;
    msgDiv.innerHTML = `
      <div class="lcars-msg-header">
        <span class="lcars-msg-sender">${senderLabel}</span>
        <span class="lcars-msg-time">${timeStr}</span>
      </div>
      <div class="lcars-msg-body">${formatMessageText(content)}</div>
    `;

    log.appendChild(msgDiv);
    log.scrollTop = log.scrollHeight;
  }

  async function loadChatModels(playSound = false) {
    if (playSound) playLcarsBeep(1200, 1800);
    try {
      const resp = await fetch('/api/chat/models');
      if (resp.ok) {
        const data = await resp.json();
        let models = [];
        if (Array.isArray(data)) {
          models = data;
        } else if (Array.isArray(data.models)) {
          models = data.models;
        } else if (Array.isArray(data.data)) {
          models = data.data.map(m => typeof m === 'string' ? m : (m.id || m.name));
        }

        if (models && models.length > 0) {
          chatModels = models;
          const select = document.getElementById('chatModelSelect');
          if (select) {
            const saved = localStorage.getItem('lcars-chat-model') || currentChatModel;
            select.innerHTML = '';
            models.forEach(m => {
              const opt = document.createElement('option');
              opt.value = m;
              opt.textContent = m;
              if (m === saved) opt.selected = true;
              select.appendChild(opt);
            });
            if (select.value) {
              currentChatModel = select.value;
            }
          }
        }

        const badge = document.getElementById('chatProxyStatusBadge');
        const text = document.getElementById('chatProxyStatusText');
        if (badge && text) {
          if (data.status === 'online' || !data.status) {
            badge.className = 'badge-status badge-online';
            text.textContent = 'PROXY BEREIT';
          } else {
            badge.className = 'badge-status badge-warn';
            text.textContent = 'FALLBACK MODUS';
          }
        }
      }
    } catch (e) {
      console.warn("Konnte KI-Modelle nicht abrufen:", e);
      const badge = document.getElementById('chatProxyStatusBadge');
      const text = document.getElementById('chatProxyStatusText');
      if (badge && text) {
        badge.className = 'badge-status badge-offline';
        text.textContent = 'OFFLINE';
      }
    }
  }

  function onChatModelChange() {
    playLcarsBeep(980, 1400);
    const select = document.getElementById('chatModelSelect');
    if (select) {
      currentChatModel = select.value;
      localStorage.setItem('lcars-chat-model', currentChatModel);
      const meta = document.getElementById('chatMetaStatus');
      if (meta) meta.textContent = `MODELL GEWÄHLT: ${currentChatModel}`;
    }
  }

  function clearChatHistory() {
    playLcarsBeep(440, 220);
    chatHistory = [];
    const log = document.getElementById('lcarsChatLog');
    if (log) {
      const timeStr = formatTimeNow();
      log.innerHTML = `
        <div class="lcars-msg lcars-msg-agent">
          <div class="lcars-msg-header">
            <span class="lcars-msg-sender">▶ AGENT // SUBRAUM-COMM</span>
            <span class="lcars-msg-time">${timeStr}</span>
          </div>
          <div class="lcars-msg-body">Kanal zurückgesetzt. Neuer Dialog initialisiert. Bereit für neue Befehle.</div>
        </div>
      `;
    }
    const meta = document.getElementById('chatMetaStatus');
    if (meta) meta.textContent = 'DIALOG ZURÜCKGESETZT // BEREIT';
  }

  function sendQuickPrompt(promptText) {
    const input = document.getElementById('lcarsChatInput');
    if (input) {
      input.value = promptText;
      handleChatSubmit(null);
    }
  }

  async function handleChatSubmit(event) {
    if (event) event.preventDefault();
    if (isChatGenerating) return;

    const input = document.getElementById('lcarsChatInput');
    const sendBtn = document.getElementById('lcarsChatSendBtn');
    const sendLabel = document.getElementById('lcarsChatSendLabel');
    const loading = document.getElementById('lcarsChatLoading');
    const meta = document.getElementById('chatMetaStatus');

    if (!input) return;
    const messageText = input.value.trim();
    if (!messageText) return;

    playLcarsBeep(1200, 1600);

    chatHistory.push({ role: 'user', content: messageText });
    appendChatMessage('user', messageText);
    input.value = '';

    isChatGenerating = true;
    input.disabled = true;
    if (sendBtn) sendBtn.disabled = true;
    if (sendLabel) sendLabel.textContent = 'TRANSMITTING...';
    if (loading) loading.style.display = 'flex';
    if (meta) meta.textContent = `TRANSMISSION IN BEARBEITUNG (${currentChatModel})...`;

    let messagesToSend = [...chatHistory];

    try {
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: currentChatModel,
          messages: messagesToSend
        })
      });

      const data = await resp.json();

      if (resp.ok) {
        const assistantText = data.content ||
                              (data.message && data.message.content) ||
                              (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) ||
                              'Keine Antwort vom Agenten erhalten.';

        chatHistory.push({ role: 'assistant', content: assistantText });
        appendChatMessage('assistant', assistantText, data.model || currentChatModel);
        playLcarsAcknowledge();

        if (meta) {
          const toks = data.usage ? ` [Tokens: ${data.usage.total_tokens || 0}]` : '';
          meta.textContent = `TRANSMISSION EMPFANGEN // MODELL: ${data.model || currentChatModel}${toks}`;
        }
      } else {
        const errorMsg = data.error || (data.message && data.message.content) || 'Unbekannter Fehler bei Kommunikation mit KI-Proxy.';
        appendChatMessage('assistant', errorMsg, currentChatModel, true);
        playLcarsError();
        if (meta) meta.textContent = `TRANSMISSIONSFEHLER (${resp.status})`;
      }
    } catch (e) {
      appendChatMessage('assistant', `Netzwerkfehler: Verbindung zum Backend fehlgeschlagen (${e.message})`, currentChatModel, true);
      playLcarsError();
      if (meta) meta.textContent = 'NETZWERKFEHLER BEI TRANSMISSION';
    } finally {
      isChatGenerating = false;
      input.disabled = false;
      if (sendBtn) sendBtn.disabled = false;
      if (sendLabel) sendLabel.textContent = 'TRANSMIT';
      if (loading) loading.style.display = 'none';
      input.focus();
    }
  }

  // ==========================================================================
  // KI-AGENTEN SUBGRUPPEN & HERMES & ANTIGRAVITY IDE INTERFACE
  // ==========================================================================
  let activeAgentSubgroup = '9router';
  let hermesProfilesList = [];
  let currentHermesProfile = 'default';
  let isHermesGenerating = false;

  function switchAgentSubgroup(subgroup) {
    playLcarsBeep(1100, 1600);
    activeAgentSubgroup = subgroup;
    switchCategory(subgroup);
  }

  // --- HERMES AGENTEN VERWALTUNG & CHAT ---
  async function loadHermesProfiles(playSound = false) {
    if (playSound) playLcarsBeep(1200, 1800);
    try {
      const resp = await fetch('/api/hermes/profiles');
      if (resp.ok) {
        const data = await resp.json();
        hermesProfilesList = data.profiles || [];
        renderHermesProfiles(hermesProfilesList);
      }
    } catch (e) {
      console.warn("Fehler beim Laden der Hermes Profile:", e);
      const grid = document.getElementById('hermesProfilesGrid');
      if (grid) grid.innerHTML = `<div style="color:var(--c-red); font-family:var(--mono-family); padding:0.5rem;">Fehler beim Laden der Profile: ${e.message}</div>`;
    }
  }

  function renderHermesProfiles(profiles) {
    const grid = document.getElementById('hermesProfilesGrid');
    const select = document.getElementById('hermesProfileSelect');
    const cloneSelect = document.getElementById('newAgentCloneFrom');

    if (select) {
      const cur = select.value || currentHermesProfile;
      select.innerHTML = '';
      profiles.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.name;
        opt.textContent = `${p.name} (${p.display_name})`;
        if (p.name === cur) opt.selected = true;
        select.appendChild(opt);
      });
      if (select.value) currentHermesProfile = select.value;
    }

    if (cloneSelect) {
      cloneSelect.innerHTML = '';
      profiles.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.name;
        opt.textContent = p.name;
        cloneSelect.appendChild(opt);
      });
    }

    if (!grid) return;
    if (profiles.length === 0) {
      grid.innerHTML = '<div style="color:#888; font-family:var(--mono-family); padding:1rem;">Keine Profile in ~/.hermes gefunden.</div>';
      return;
    }

    grid.innerHTML = profiles.map(p => {
      const isGw = p.gateway_running;
      const statusBadge = isGw
        ? '<span class="badge-status badge-online" style="font-size:0.75rem;"><span class="lcars-status-dot"></span> GATEWAY AKTIV</span>'
        : '<span class="badge-status badge-offline" style="font-size:0.75rem;">BEREIT / STANDBY</span>';

      const isActive = p.name === currentHermesProfile;

      return `
        <div class="hermes-card ${isActive ? 'active-card' : ''}" id="hermes-card-${p.name}">
          <div>
            <div class="hermes-card-head">
              <div class="hermes-card-name">
                <span>🤖</span> <span>${p.name.toUpperCase()}</span>
                ${p.is_default ? '<span style="font-size:0.7rem; background:rgba(235,148,58,0.25); color:var(--c-primary); padding:1px 5px; border-radius:3px;">CORE</span>' : ''}
              </div>
              ${statusBadge}
            </div>
            <div style="font-size:0.84rem; color:var(--c-gold); margin:0.4rem 0;">${p.description || p.personality || 'Autonomer System-Agent'}</div>
            <div class="hermes-card-meta">
              <div class="hermes-meta-row">
                <span class="hermes-meta-lbl">MODELL:</span>
                <span class="hermes-meta-val">${p.model || 'ag/gemini-3-flash'}</span>
              </div>
              <div class="hermes-meta-row">
                <span class="hermes-meta-lbl">PROVIDER:</span>
                <span class="hermes-meta-val">${p.provider || 'custom'}</span>
              </div>
              <div class="hermes-meta-row">
                <span class="hermes-meta-lbl">PFAD:</span>
                <span class="hermes-meta-val" style="font-size:0.72rem; opacity:0.8;">${p.path}</span>
              </div>
            </div>
          </div>
          <div style="display:flex; justify-content:flex-end; gap:0.4rem; margin-top:0.4rem;">
            <button type="button" class="left-action-btn" onclick="selectHermesProfile('${p.name}')" style="padding:0.35rem 0.8rem; font-size:0.8rem; border-color:var(--c-secondary); color:var(--c-secondary); font-weight:700;">
              💬 MIT AGENT SPRECHEN
            </button>
          </div>
        </div>
      `;
    }).join('');
  }

  function selectHermesProfile(name) {
    playLcarsBeep(980, 1400);
    currentHermesProfile = name;
    const select = document.getElementById('hermesProfileSelect');
    if (select) select.value = name;
    const header = document.getElementById('hermesActiveProfileHeader');
    if (header) header.textContent = name.toUpperCase();

    document.querySelectorAll('.hermes-card').forEach(c => c.classList.remove('active-card'));
    const activeC = document.getElementById('hermes-card-' + name);
    if (activeC) activeC.classList.add('active-card');

    const inp = document.getElementById('hermesChatInput');
    if (inp) {
      inp.placeholder = `BEFEHL AN AGENT '${name.toUpperCase()}' SENDEN...`;
      inp.focus();
    }
  }

  function onHermesProfileChange() {
    const select = document.getElementById('hermesProfileSelect');
    if (select) {
      selectHermesProfile(select.value);
    }
  }

  function toggleHermesCreateForm(show) {
    playLcarsBeep(880, 1320);
    const card = document.getElementById('hermesCreateAgentCard');
    if (!card) return;
    if (show === undefined) {
      card.style.display = (card.style.display === 'none' || !card.style.display) ? 'block' : 'none';
    } else {
      card.style.display = show ? 'block' : 'none';
    }
    if (card.style.display === 'block') {
      const inp = document.getElementById('newAgentName');
      if (inp) inp.focus();
    }
  }

  async function handleCreateHermesAgent(e) {
    e.preventDefault();
    const btn = document.getElementById('btnSubmitCreateAgent');
    const status = document.getElementById('hermesCreateStatus');
    const nameInp = document.getElementById('newAgentName');
    const cloneInp = document.getElementById('newAgentCloneFrom');
    const modelInp = document.getElementById('newAgentModel');
    const descInp = document.getElementById('newAgentDesc');

    const name = nameInp ? nameInp.value.trim().toLowerCase() : '';
    if (!name) return;

    if (btn) btn.disabled = true;
    if (status) {
      status.style.display = 'block';
      status.style.color = 'var(--c-primary)';
      status.textContent = `INITIALISIERE HERMES PROFIL '${name}' (bitte kurz warten)...`;
    }

    try {
      const resp = await fetch('/api/hermes/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name,
          clone_from: cloneInp ? cloneInp.value : 'default',
          model: modelInp ? modelInp.value.trim() : 'ag/gemini-3-flash',
          description: descInp ? descInp.value.trim() : ''
        })
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        if (status) {
          status.style.color = '#10b981';
          status.textContent = `✓ Profil '${name}' erfolgreich angelegt!`;
        }
        playLcarsBeep(1200, 2400);
        await loadHermesProfiles();
        selectHermesProfile(name);
        setTimeout(() => {
          toggleHermesCreateForm(false);
          if (status) status.style.display = 'none';
        }, 1200);
      } else {
        if (status) {
          status.style.color = 'var(--c-red)';
          status.textContent = `Fehler: ${data.error || 'Profil konnte nicht erstellt werden'}`;
        }
        playLcarsBeep(440, 220);
      }
    } catch (err) {
      if (status) {
        status.style.color = 'var(--c-red)';
        status.textContent = `Netzwerkfehler: ${err.message}`;
      }
      playLcarsBeep(440, 220);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function appendHermesMessage(role, content, senderName, isError = false) {
    const log = document.getElementById('hermesChatLog');
    if (!log) return;

    const timeStr = formatTimeNow();
    const msgDiv = document.createElement('div');
    const cssClass = role === 'user'
      ? 'lcars-msg lcars-msg-user'
      : (isError ? 'lcars-msg lcars-msg-error' : 'lcars-msg lcars-msg-agent');

    const senderLabel = role === 'user' ? 'USER // ODN TERMINAL' : `HERMES // ${senderName.toUpperCase()}`;

    msgDiv.className = cssClass;
    if (role !== 'user' && !isError) {
      msgDiv.style.borderLeftColor = 'var(--c-secondary)';
      msgDiv.style.background = 'rgba(186, 164, 229, 0.08)';
    }

    msgDiv.innerHTML = `
      <div class="lcars-msg-header">
        <span class="lcars-msg-sender" style="${role !== 'user' ? 'color:var(--c-secondary);' : ''}">${senderLabel}</span>
        <span class="lcars-msg-time">${timeStr}</span>
      </div>
      <div class="lcars-msg-body">${formatMessageText(content)}</div>
    `;

    log.appendChild(msgDiv);
    log.scrollTop = log.scrollHeight;
  }

  async function handleHermesChatSubmit(e) {
    if (e) e.preventDefault();
    if (isHermesGenerating) return;

    const input = document.getElementById('hermesChatInput');
    const sendBtn = document.getElementById('hermesChatSendBtn');
    const sendLabel = document.getElementById('hermesChatSendLabel');
    const loading = document.getElementById('hermesChatLoading');
    const meta = document.getElementById('hermesMetaStatus');

    if (!input) return;
    const message = input.value.trim();
    if (!message) return;

    input.value = '';
    appendHermesMessage('user', message, currentHermesProfile);
    playLcarsBeep(880, 1320);

    isHermesGenerating = true;
    input.disabled = true;
    if (sendBtn) sendBtn.disabled = true;
    if (sendLabel) sendLabel.textContent = 'WAIT...';
    if (loading) loading.style.display = 'flex';
    if (meta) meta.textContent = `HERMES VERARBEITET ANFRAGE AN '${currentHermesProfile.toUpperCase()}'...`;

    try {
      const resp = await fetch('/api/hermes/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profile: currentHermesProfile,
          message: message
        })
      });

      const data = await resp.json();

      if (resp.ok && data.success) {
        appendHermesMessage('assistant', data.reply || 'Keine Antwort erhalten.', currentHermesProfile);
        playLcarsAcknowledge();
        if (meta) meta.textContent = `ANTWORT EMPFANGEN // AGENT: ${currentHermesProfile.toUpperCase()}`;
      } else {
        const err = data.error || data.reply || 'Fehler bei Hermes Ausführung.';
        appendHermesMessage('assistant', err, currentHermesProfile, true);
        playLcarsError();
        if (meta) meta.textContent = 'HERMES AUSFÜHRUNGSFEHLER';
      }
    } catch (err) {
      appendHermesMessage('assistant', `Verbindungsfehler zu Hermes: ${err.message}`, currentHermesProfile, true);
      playLcarsError();
      if (meta) meta.textContent = 'NETZWERKFEHLER';
    } finally {
      isHermesGenerating = false;
      input.disabled = false;
      if (sendBtn) sendBtn.disabled = false;
      if (sendLabel) sendLabel.textContent = 'SENDEN';
      if (loading) loading.style.display = 'none';
      input.focus();
    }
  }

  function sendHermesQuickPrompt(text) {
    const inp = document.getElementById('hermesChatInput');
    if (inp) {
      inp.value = text;
      handleHermesChatSubmit(null);
    }
  }

  function clearHermesChatHistory() {
    playLcarsBeep(600, 300);
    const log = document.getElementById('hermesChatLog');
    if (log) {
      log.innerHTML = `
        <div class="lcars-msg lcars-msg-agent" style="border-left-color: var(--c-secondary); background: rgba(186, 164, 229, 0.08);">
          <div class="lcars-msg-header">
            <span class="lcars-msg-sender" style="color: var(--c-secondary);">▶ HERMES // SYSTEM COMM-LINK</span>
            <span class="lcars-msg-time">${formatTimeNow()}</span>
          </div>
          <div class="lcars-msg-body">Chat-Verlauf zurückgesetzt. Neuer Dialog mit Agent '${currentHermesProfile.toUpperCase()}'.</div>
        </div>
      `;
    }
  }

  // --- ANTIGRAVITY IDE URL & KONFIGURATION ---
  const DEFAULT_ANTIGRAVITY_IDE_URL = 'https://antigravity.google.com/r/f9e18040-ab9a-4f0c-9d4a-2b4f5281af22-v2?p=c%2F3a633d37-def3-419b-ab1e-8498973ae694%3Fsection%3Dc15db4e2-c36e-442e-850b-0d28e944e2c6';

  function parseIdeUrlParams(url) {
    try {
      const u = new URL(url);
      const runnerMatch = u.pathname.match(new RegExp('/r/([^/?#]+)'));
      const runnerId = runnerMatch ? runnerMatch[1] : '--';

      const p = u.searchParams.get('p') || '';
      let convId = '--';
      let sectionId = '--';
      if (p) {
        const decodedP = decodeURIComponent(p);
        const convMatch = decodedP.match(new RegExp('c/([^/?#]+)'));
        if (convMatch) convId = convMatch[1];
        const secMatch = decodedP.match(new RegExp('section=([^/?#&]+)'));
        if (secMatch) sectionId = secMatch[1];
      }
      return { runnerId, convId, sectionId };
    } catch (e) {
      return { runnerId: '--', convId: '--', sectionId: '--' };
    }
  }

  function loadIdeConfig() {
    const inp = document.getElementById('ideUrlInput');
    const launchBtn = document.getElementById('ideLaunchBtn');
    const cfgInp = document.getElementById('cfgIdeUrl');

    let curUrl = DEFAULT_ANTIGRAVITY_IDE_URL;
    if (inp && inp.value) curUrl = inp.value;

    if (launchBtn) launchBtn.href = curUrl;
    if (cfgInp && !cfgInp.value) cfgInp.value = curUrl;

    const parsed = parseIdeUrlParams(curUrl);
    const rEl = document.getElementById('ideRunnerId');
    if (rEl) rEl.textContent = parsed.runnerId;
    const cEl = document.getElementById('ideConvId');
    if (cEl) cEl.textContent = parsed.convId;
    const sEl = document.getElementById('ideSectionId');
    if (sEl) sEl.textContent = parsed.sectionId;
  }

  async function saveIdeUrl() {
    playLcarsBeep(980, 1400);
    const inp = document.getElementById('ideUrlInput');
    const status = document.getElementById('ideSaveStatus');
    const cfgInp = document.getElementById('cfgIdeUrl');
    const launchBtn = document.getElementById('ideLaunchBtn');

    if (!inp) return;
    const url = inp.value.trim();
    if (!url) return;

    try {
      const resp = await fetch('/api/config/ide-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: url })
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        if (launchBtn) launchBtn.href = url;
        if (cfgInp) cfgInp.value = url;
        loadIdeConfig();
        if (status) {
          status.style.display = 'block';
          status.style.color = '#10b981';
          status.textContent = '✓ IDE-URL erfolgreich persistent gespeichert!';
          setTimeout(() => { status.style.display = 'none'; }, 3000);
        }
        playLcarsBeep(1200, 2400);
      } else {
        if (status) {
          status.style.display = 'block';
          status.style.color = 'var(--c-red)';
          status.textContent = 'Fehler beim Speichern der URL.';
        }
      }
    } catch (e) {
      if (status) {
        status.style.display = 'block';
        status.style.color = 'var(--c-red)';
        status.textContent = `Netzwerkfehler: ${e.message}`;
      }
    }
  }

  function copyIdeUrl() {
    playLcarsBeep(880, 1320);
    const inp = document.getElementById('ideUrlInput');
    const status = document.getElementById('ideSaveStatus');
    if (inp) {
      navigator.clipboard.writeText(inp.value).then(() => {
        if (status) {
          status.style.display = 'block';
          status.style.color = 'var(--c-gold)';
          status.textContent = '📋 URL in Zwischenablage kopiert!';
          setTimeout(() => { status.style.display = 'none'; }, 2500);
        }
      }).catch(err => {
        alert('Konnte Zwischenablage nicht öffnen: ' + err);
      });
    }
  }

  function resetIdeUrl() {
    playLcarsBeep(600, 400);
    const inp = document.getElementById('ideUrlInput');
    if (inp) {
      inp.value = DEFAULT_ANTIGRAVITY_IDE_URL;
      saveIdeUrl();
    }
  }

  // ==========================================================================
  // LCARS PERMISSIONS & COMMAND CODE CONTROLLER
  // ==========================================================================
  var currentLockedSections = ['cycle'];
  var pendingUnlockCategory = null;
  var currentAuthCode = sessionStorage.getItem('lcars_auth_code') || '';

  function isCategoryLocked(catId) {
    if (typeof isUserAllowedSection === 'function' && isUserAllowedSection(catId)) {
      return false;
    }
    return false;
  }

  async function fetchPermissionsStatus() {
    try {
      const resp = await fetch('/api/permissions/status');
      if (resp.ok) {
        const data = await resp.json();
        if (Array.isArray(data.locked_sections)) {
          currentLockedSections = data.locked_sections;
        }
      }
    } catch (e) {
      console.warn('Fehler beim Laden der Rechtekonfiguration:', e);
    }
    applyPermissionsVisibility();
  }

  function applyPermissionsVisibility() {
    const isUnlocked = (sessionStorage.getItem('lcars_auth_unlocked') === 'true');
    const isSuperAdmin = Boolean(currentLcarsUser && (currentLcarsUser.is_super_admin || currentLcarsUser.username === 'cb' || (currentLcarsUser.username && currentLcarsUser.username.toLowerCase() === 'cb')));

    function canAccess(secId) {
      if (typeof isUserAllowedSection === 'function') {
        return isUserAllowedSection(secId);
      }
      return !currentLockedSections.includes(secId) || isUnlocked;
    }

    // Top-level main sections
    const sysBtn = document.getElementById('btn-cat-system');
    if (sysBtn) sysBtn.style.display = canAccess('system') ? '' : 'none';

    const srvBtn = document.getElementById('btn-cat-services');
    if (srvBtn) srvBtn.style.display = canAccess('services') ? '' : 'none';

    const cfgBtn = document.getElementById('btn-cat-config');
    if (cfgBtn) cfgBtn.style.display = canAccess('config') ? '' : 'none';

    const pulsecastBtn = document.getElementById('btn-cat-pulsecast');
    if (pulsecastBtn) pulsecastBtn.style.display = canAccess('pulsecast') ? '' : 'none';

    const devteamBtn = document.getElementById('btn-cat-devteam');
    if (devteamBtn) devteamBtn.style.display = canAccess('devteam') ? '' : 'none';

    const knowledgeBtn = document.getElementById('btn-cat-knowledge');
    if (knowledgeBtn) knowledgeBtn.style.display = canAccess('knowledge') ? '' : 'none';

    const researchBtn = document.getElementById('btn-cat-research');
    if (researchBtn) researchBtn.style.display = canAccess('research') ? '' : 'none';

    // AI sub-sections
    const aiSubSections = ['ai-info', 'db'];
    let anyAiAllowed = canAccess('ai');
    aiSubSections.forEach(secId => {
      const btn = document.getElementById('btn-cat-' + secId);
      if (!btn) return;
      const allowed = canAccess(secId);
      if (allowed) anyAiAllowed = true;
      btn.style.display = allowed ? '' : 'none';
    });
    const aiGroup = document.getElementById('nav-ai-group');
    if (aiGroup) aiGroup.style.display = anyAiAllowed ? '' : 'none';

    // Personal sub-sections
    const personalSubSections = ['fantasy', 'solar', 'heating', 'house'];
    let anyPersonalAllowed = canAccess('personal');
    personalSubSections.forEach(secId => {
      const btn = document.getElementById('btn-cat-' + secId);
      if (!btn) return;
      const allowed = canAccess(secId);
      if (allowed) anyPersonalAllowed = true;
      if (secId === 'homeassistant' && allowed) {
        checkHomeAssistantConfig();
      } else {
        btn.style.display = allowed ? '' : 'none';
      }
    });
    const personalGroup = document.getElementById('nav-personal-group');
    if (personalGroup) personalGroup.style.display = anyPersonalAllowed ? '' : 'none';



    // Update Config Rechteverwaltung Card
    updateConfigPermUI(isUnlocked || isSuperAdmin);

    // If current category is not allowed, switch to first allowed category
    if (!canAccess(currentCategory)) {
      const priorityOrder = [
        'system', 'services', 'ai', '9router', 'hermes', 'ide', 'ai-info',
        'config', 'personal', 'fantasy', 'solar', 'heating', 'house', 'homeassistant', 'cycle', 'pulsecast', 'devteam'
      ];
      const fallback = priorityOrder.find(cat => canAccess(cat));
      if (fallback) {
        switchCategory(fallback, true);
      }
    }
  }

  function updateConfigPermUI(isUnlocked) {
    const unlockedView = document.getElementById('permUnlockedView');
    const badge = document.getElementById('permStatusBadge');
    const icon = document.getElementById('permHeadIcon');
    const isSuperAdmin = Boolean(currentLcarsUser && (currentLcarsUser.is_super_admin || currentLcarsUser.username === 'cb' || (currentLcarsUser.username && currentLcarsUser.username.toLowerCase() === 'cb')));

    if (unlockedView) unlockedView.style.display = 'block';
    if (badge) {
      badge.textContent = 'AKTIV // ZENTRALE AUTH';
      badge.style.backgroundColor = '#44dd88';
      badge.style.color = '#000000';
    }
    if (icon) icon.textContent = '🛡️';

    // Check the checkboxes for currentLockedSections
    const allSections = ['system', 'services', 'ai', '9router', 'hermes', 'ide', 'agents', 'ai-info', 'config', 'fantasy', 'personal', 'solar', 'homeassistant', 'cycle', 'pulsecast', 'devteam', 'knowledge', 'research'];
    allSections.forEach(secId => {
      const cb = document.getElementById('permLock_' + secId);
      if (cb) {
        cb.checked = currentLockedSections.includes(secId);
      }
    });
    if (isSuperAdmin) {
      loadLcarsUsers();
      loadLcarsAuditLog();
    }

    // Nur für Admins (cb / Super Admin) sichtbar
    const mgmtSec = document.getElementById('lcarsUserManagementSection');
    const mgmtNotice = document.getElementById('lcarsUserMgmtRestrictedNotice');
    if (mgmtSec) {
      if (isSuperAdmin) {
        mgmtSec.style.display = 'block';
        if (mgmtNotice) mgmtNotice.style.display = 'none';
      } else {
        mgmtSec.style.display = 'none';
        if (mgmtNotice) mgmtNotice.style.display = 'block';
      }
    }
  }

  function openAuthModal() {
    playLcarsBeep(880, 1400);
    const modal = document.getElementById('lcarsAuthModal');
    if (modal) {
      modal.style.display = 'flex';
      const inp = document.getElementById('modalPinInput');
      if (inp) {
        inp.value = '';
        inp.focus();
      }
      const err = document.getElementById('modalPinError');
      if (err) err.style.display = 'none';
    }
  }

  function closeAuthModal() {
    playLcarsBeep(440, 220);
    const modal = document.getElementById('lcarsAuthModal');
    if (modal) modal.style.display = 'none';
    pendingUnlockCategory = null;
  }

  function handleAuthModalBackdropClick(e) {
    if (e.target && e.target.id === 'lcarsAuthModal') {
      closeAuthModal();
    }
  }

  function toggleAuthModal() {
    const isUnlocked = (sessionStorage.getItem('lcars_auth_unlocked') === 'true');
    if (isUnlocked) {
      lockPermissionsSession();
    } else {
      openAuthModal();
    }
  }

  function appendModalPin(digit) {
    playLcarsBeep(1200, 1600);
    const inp = document.getElementById('modalPinInput');
    if (inp && inp.value.length < 10) {
      inp.value += digit;
    }
  }

  function clearModalPin() {
    playLcarsBeep(500, 300);
    const inp = document.getElementById('modalPinInput');
    if (inp) inp.value = '';
    const err = document.getElementById('modalPinError');
    if (err) err.style.display = 'none';
  }

  async function verifyModalPin() {
    const inp = document.getElementById('modalPinInput');
    const code = inp ? inp.value.trim() : '';
    if (!code) return;

    try {
      const resp = await fetch('/api/permissions/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code })
      });
      const res = await resp.json();
      if (res.valid) {
        sessionStorage.setItem('lcars_auth_unlocked', 'true');
        sessionStorage.setItem('lcars_auth_code', code);
        currentAuthCode = code;
        playLcarsAcknowledge();
        closeAuthModal();
        applyPermissionsVisibility();
        if (pendingUnlockCategory) {
          const target = pendingUnlockCategory;
          pendingUnlockCategory = null;
          switchCategory(target);
        }
      } else {
        playLcarsBeep(300, 150);
        const err = document.getElementById('modalPinError');
        if (err) err.style.display = 'block';
        if (inp) {
          inp.value = '';
          inp.focus();
        }
      }
    } catch (e) {
      alert('Fehler bei der Authentifizierung: ' + e);
    }
  }



  function lockPermissionsSession() {
    playLcarsBeep(440, 220);
    sessionStorage.removeItem('lcars_auth_unlocked');
    applyPermissionsVisibility();
  }

  async function savePermissionsConfig(e) {
    e.preventDefault();
    const btn = document.getElementById('btnSavePerm');
    const feedback = document.getElementById('permSaveFeedback');
    if (btn) btn.disabled = true;

    const checkedBoxes = document.querySelectorAll('.perm-lock-cb:checked');
    const lockedSections = Array.from(checkedBoxes).map(cb => cb.value);

    const newCodeInp = document.getElementById('permNewCode');
    const newCodeConfirmInp = document.getElementById('permNewCodeConfirm');
    const newCode = newCodeInp ? newCodeInp.value.trim() : '';
    const newCodeConfirm = newCodeConfirmInp ? newCodeConfirmInp.value.trim() : '';

    if (newCode) {
      if (newCode.length < 3) {
        alert('Der neue Command Code muss mindestens 3 Zeichen lang sein.');
        if (btn) btn.disabled = false;
        return;
      }
      if (newCode !== newCodeConfirm) {
        alert('Die eingegebenen Command Codes stimmen nicht überein.');
        if (btn) btn.disabled = false;
        return;
      }
    }

    const payload = {
      code: sessionStorage.getItem('lcars_auth_code') || currentAuthCode || '',
      locked_sections: lockedSections
    };
    if (newCode) {
      payload.new_code = newCode;
    }

    try {
      const resp = await fetch('/api/permissions/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const res = await resp.json();
      if (res.success) {
        playLcarsAcknowledge();
        if (newCode) {
          sessionStorage.setItem('lcars_auth_code', newCode);
          currentAuthCode = newCode;
          if (newCodeInp) newCodeInp.value = '';
          if (newCodeConfirmInp) newCodeConfirmInp.value = '';
        }
        currentLockedSections = res.locked_sections || lockedSections;
        applyPermissionsVisibility();

        if (feedback) {
          feedback.textContent = 'RECHTEKONFIGURATION ERFOLGREICH GESPEICHERT';
          feedback.style.display = 'block';
          setTimeout(() => { feedback.style.display = 'none'; }, 4000);
        }
      } else {
        alert('Fehler beim Speichern: ' + (res.error || 'Unbekannter Fehler'));
      }
    } catch (err) {
      alert('Netzwerkfehler beim Speichern: ' + err);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // ==========================================================================
  // LCARS CENTRAL USER & ACCESS MANAGEMENT CONTROLLER (*.DRAGONHOUSE.SPACE)
  // ==========================================================================
  var lcarsUsersList = [];
  var lcarsAvailableServices = [
    { key: 'telemetryvault', name: 'TelemetryVault', subdomain: 'tele' },
    { key: 'matter', name: 'Matter Server', subdomain: 'mat' },
    { key: 'headroom', name: 'Headroom AI', subdomain: 'head' },
    { key: 'cups', name: 'CUPS Drucker', subdomain: 'port' }
  ];
  var lcarsCategoriesList = [
    { key: 'system', name: 'System Status', group: 'main' },
    { key: 'services', name: 'Services Übersicht', group: 'main' },
    { key: 'ai', name: 'KI (Hauptbereich)', group: 'ai' },
    { key: '9router', name: '9Router', group: 'ai' },
    { key: 'hermes', name: 'Hermes Agent', group: 'ai' },
    { key: 'ide', name: 'Antigravity IDE', group: 'ai' },
    { key: 'ai-info', name: 'KI-Info', group: 'ai' },
    { key: 'config', name: 'Config & Benutzer', group: 'main' },
    { key: 'personal', name: 'Persönlich (Alle)', group: 'personal' },
    { key: 'fantasy', name: 'Fantasy Bundesliga', group: 'personal' },
    { key: 'solar', name: 'Solar Ertrag', group: 'personal' },
    { key: 'homeassistant', name: 'Home Assistant', group: 'personal' },
    { key: 'cycle', name: 'Zyklus-Tracker', group: 'personal' },
    { key: 'pulsecast', name: 'PulseCast Hub', group: 'main' },
    { key: 'devteam', name: 'Dev-Team Kanban', group: 'main' },
    { key: 'knowledge', name: 'Wissensdatenbank', group: 'main' },
    { key: 'research', name: 'Research-Rubrik', group: 'main' }
  ];

  function renderUserServicesCheckboxes(services, categories) {
    const grid = document.getElementById('userServicesGrid');
    if (!grid) return;
    if (Array.isArray(services) && services.length > 0) {
      lcarsAvailableServices = services;
    }
    if (Array.isArray(categories) && categories.length > 0) {
      lcarsCategoriesList = categories;
    }

    let html = '<div style="grid-column: 1 / -1; margin-bottom: 0.4rem;">' +
      '<label style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">' +
      '<input type="checkbox" id="userSvc_all" value="*" class="user-svc-cb" onchange="handleUserSvcAllToggle()">' +
      '<span style="font-family:var(--mono-family); font-size:0.85rem; color:var(--c-primary); font-weight:700;">★ ALLE KATEGORIEN & WEBSERVICES (*) [VOLLZUGRIFF]</span>' +
      '</label></div>';

    html += '<div style="grid-column: 1 / -1; font-size:0.75rem; font-weight:700; color:var(--c-secondary); margin-top:0.4rem; margin-bottom:0.25rem; border-bottom:1px solid rgba(255,255,255,0.1); padding-bottom:2px;">' +
      'DASHBOARD KATEGORIEN & SEKTIONEN</div>';

    lcarsCategoriesList.forEach(c => {
      html += '<label style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">' +
        '<input type="checkbox" id="userSvc_' + escapeHtml(c.key) + '" value="' + escapeHtml(c.key) + '" class="user-svc-cb">' +
        '<span style="font-family:var(--mono-family); font-size:0.82rem;">' + escapeHtml(c.name || c.key) + '</span>' +
        '</label>';
    });

    html += '<div style="grid-column: 1 / -1; font-size:0.75rem; font-weight:700; color:var(--c-gold); margin-top:0.6rem; margin-bottom:0.25rem; border-bottom:1px solid rgba(255,255,255,0.1); padding-bottom:2px;">' +
      'EXTERNE WEBSERVICES (*.DRAGONHOUSE.SPACE)</div>';

    lcarsAvailableServices.forEach(s => {
      const subLabel = s.subdomain ? ' (' + escapeHtml(s.subdomain) + ')' : '';
      html += '<label style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">' +
        '<input type="checkbox" id="userSvc_' + escapeHtml(s.key) + '" value="' + escapeHtml(s.key) + '" class="user-svc-cb">' +
        '<span style="font-family:var(--mono-family); font-size:0.82rem;">' + escapeHtml(s.name) + subLabel + '</span>' +
        '</label>';
    });

    grid.innerHTML = html;
  }

  function getLcarsAuthHeader() {
    return {
      'Content-Type': 'application/json'
    };
  }

  async function loadLcarsUsers() {
    const tbody = document.getElementById('lcarsUsersTableBody');
    if (!tbody) return;
    try {
      const resp = await fetch('/api/users', { headers: getLcarsAuthHeader() });
      if (resp.ok) {
        const data = await resp.json();
        lcarsUsersList = data.users || [];
        if (data.services || data.categories) {
          renderUserServicesCheckboxes(data.services, data.categories);
        }
        renderLcarsUsersTable(lcarsUsersList);
      } else if (resp.status === 403) {
        tbody.innerHTML = '<tr><td colspan="6" style="padding:1.5rem; text-align:center; color:var(--c-red); font-family:var(--mono-family);">AUTORISIERUNG FEHLGESCHLAGEN // KEINE ADMIN-BERECHTIGUNG</td></tr>';
      } else {
        tbody.innerHTML = '<tr><td colspan="6" style="padding:1.5rem; text-align:center; color:var(--c-red); font-family:var(--mono-family);">FEHLER BEIM LADEN DER BENUTZERDATEN</td></tr>';
      }
    } catch (e) {
      console.warn('loadLcarsUsers error:', e);
      tbody.innerHTML = '<tr><td colspan="6" style="padding:1.5rem; text-align:center; color:var(--c-red); font-family:var(--mono-family);">NETZWERKFEHLER BEIM LADEN</td></tr>';
    }
  }

  function copyLcarsApiKey(key) {
    if (!key) return;
    playLcarsBeep(880, 1400);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(key).then(() => {
        alert('Access-Key in Zwischenablage kopiert:\\n' + key);
      }).catch(() => {
        prompt('Access-Key:', key);
      });
    } else {
      prompt('Access-Key:', key);
    }
  }

  function generateFormUserApiKey() {
    playLcarsBeep(900, 1200);
    const key = 'lcars_' + Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('');
    const inp = document.getElementById('formUserApiKey');
    if (inp) inp.value = key;
  }

  function clearFormUserApiKey() {
    playLcarsBeep(440, 220);
    const inp = document.getElementById('formUserApiKey');
    if (inp) inp.value = '';
  }

  function renderLcarsUsersTable(users) {
    const tbody = document.getElementById('lcarsUsersTableBody');
    if (!tbody) return;
    if (!users || users.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" style="padding:2rem; text-align:center; color:#888; font-family:var(--mono-family);">KEINE BENUTZER ANGELEGT. KLICKEN SIE AUF "+ NEUER BENUTZER" UM DEN ERSTEN ZUGANG ZU ERSTELLEN.</td></tr>';
      return;
    }

    const serviceLabels = {
      '*': 'VOLLZUGRIFF (*)',
      'all': 'VOLLZUGRIFF (*)',
      'system': 'SYSTEM',
      'services': 'SERVICES',
      'ai': 'KI (ALLE)',
      '9router': '9ROUTER',
      'hermes': 'HERMES',
      'ide': 'IDE',
      'ai-info': 'KI-INFO',
      'config': 'CONFIG',
      'personal': 'PERSÖNLICH (ALLE)',
      'fantasy': 'FANTASY',
      'solar': 'SOLAR',
      'homeassistant': 'ASSISTANT',
      'cycle': 'ZYKLUS',
      'pulsecast': 'PULSECAST',
      'devteam': 'DEV-TEAM',
      'telemetryvault': 'TELEMETRY',
      'matter': 'MATTER',
      'headroom': 'HEADROOM',
      'cups': 'CUPS'
    };
    (lcarsAvailableServices || []).forEach(s => {
      serviceLabels[s.key] = (s.name || s.key).toUpperCase();
    });
    (lcarsCategoriesList || []).forEach(c => {
      serviceLabels[c.key] = (c.name || c.key).toUpperCase();
    });

    let html = '';
    users.forEach(u => {
      const isActive = u.is_active;
      const statusBadge = isActive
        ? '<span style="background:#44dd88; color:#000; padding:2px 8px; border-radius:4px; font-weight:700; font-family:var(--mono-family); font-size:0.75rem;">AKTIV</span>'
        : '<span style="background:var(--c-red); color:#fff; padding:2px 8px; border-radius:4px; font-weight:700; font-family:var(--mono-family); font-size:0.75rem;">GESPERRT</span>';

      let permsHtml = '';
      const sList = u.allowed_services || [];
      if (sList.includes('*') || sList.includes('all')) {
        permsHtml = '<span style="background:rgba(235,148,58,0.2); border:1px solid var(--c-primary); color:var(--c-primary); padding:1px 6px; border-radius:3px; font-family:var(--mono-family); font-size:0.75rem; font-weight:700;">★ ALLE KATEGORIEN & DIENSTE (*)</span>';
      } else if (sList.length === 0) {
        permsHtml = '<span style="color:#666; font-size:0.75rem; font-family:var(--mono-family);">KEINE</span>';
      } else {
        permsHtml = sList.map(s => {
          const lbl = serviceLabels[s] || s.toUpperCase();
          return '<span style="background:rgba(186,164,229,0.15); border:1px solid var(--c-secondary); color:var(--c-secondary); padding:1px 6px; border-radius:3px; font-family:var(--mono-family); font-size:0.72rem; margin-right:4px;">' + escapeHtml(lbl) + '</span>';
        }).join(' ');
      }

      const lastLogin = u.last_login_at ? escapeHtml(u.last_login_at) : '<span style="color:#666;">Noch nie</span>';
      const displayName = u.display_name ? '<strong>' + escapeHtml(u.display_name) + '</strong>' : '';
      const notes = u.notes ? '<div style="font-size:0.75rem; color:#888;">' + escapeHtml(u.notes) + '</div>' : '';

      const keySnippet = u.api_key
        ? '<div style="font-family:var(--mono-family); font-size:0.72rem; color:var(--c-gold); margin-top:2px;">' +
            '<span>🔑 </span><span style="cursor:pointer; text-decoration:underline;" data-key="' + escapeHtml(u.api_key) + '" onclick="copyLcarsApiKey(this.dataset.key)" title="Kopieren">' + escapeHtml(u.api_key.substring(0, 10)) + '... 📋</span>' +
          '</div>'
        : '<div style="font-family:var(--mono-family); font-size:0.7rem; color:#666; margin-top:2px;">KEIN KEY</div>';

      html += '<tr style="border-bottom:1px solid rgba(255,255,255,0.06);">' +
        '<td style="padding:0.6rem 0.75rem; vertical-align:middle;">' + statusBadge + '</td>' +
        '<td style="padding:0.6rem 0.75rem; vertical-align:middle;">' +
          '<div style="font-family:var(--mono-family); font-size:0.95rem; font-weight:700; color:var(--c-gold);">' + escapeHtml(u.username) + '</div>' +
          keySnippet +
        '</td>' +
        '<td style="padding:0.6rem 0.75rem; vertical-align:middle;">' + displayName + ' ' + notes + '</td>' +
        '<td style="padding:0.6rem 0.75rem; vertical-align:middle;">' + permsHtml + '</td>' +
        '<td style="padding:0.6rem 0.75rem; vertical-align:middle; font-family:var(--mono-family); font-size:0.8rem; color:#bbb;">' + lastLogin + '</td>' +
        '<td style="padding:0.6rem 0.75rem; vertical-align:middle; text-align:right; white-space:nowrap;">' +
          '<button type="button" class="left-action-btn" onclick="openEditUserModal(' + u.id + ')" style="padding:0.25rem 0.5rem; font-size:0.75rem; border-color:var(--c-primary); color:var(--c-primary);" title="Bearbeiten"><span>✏️</span></button> ' +
          '<button type="button" class="left-action-btn" onclick="openChangePasswordModal(' + u.id + ')" style="padding:0.25rem 0.5rem; font-size:0.75rem; border-color:var(--c-gold); color:var(--c-gold);" title="Passwort & Key verwalten"><span>🔑</span></button> ' +
          '<button type="button" class="left-action-btn" onclick="toggleUserActive(' + u.id + ', ' + (isActive ? 'true' : 'false') + ')" style="padding:0.25rem 0.5rem; font-size:0.75rem; border-color:' + (isActive ? 'var(--c-almond)' : '#44dd88') + '; color:' + (isActive ? 'var(--c-almond)' : '#44dd88') + ';" title="' + (isActive ? 'Sperren' : 'Aktivieren') + '"><span>' + (isActive ? '⛔' : '✓') + '</span></button> ' +
          '<button type="button" class="left-action-btn" onclick="deleteLcarsUser(' + u.id + ')" style="padding:0.25rem 0.5rem; font-size:0.75rem; border-color:var(--c-red); color:var(--c-red);" title="Löschen"><span>🗑️</span></button>' +
        '</td>' +
      '</tr>';
    });
    tbody.innerHTML = html;
  }

  function openNewUserModal() {
    playLcarsBeep(700, 900);
    const titleEl = document.getElementById('userFormModalTitle');
    if (titleEl) titleEl.textContent = 'NEUER LCARS BENUTZER ANLEGEN';
    document.getElementById('formUserId').value = '';
    const uInput = document.getElementById('formUserUsername');
    if (uInput) {
      uInput.value = '';
      uInput.disabled = false;
    }
    const pGroup = document.getElementById('formUserPasswordGroup');
    if (pGroup) pGroup.style.display = 'block';
    const pInput = document.getElementById('formUserPassword');
    if (pInput) {
      pInput.value = '';
      pInput.required = true;
    }
    const dInput = document.getElementById('formUserDisplayName');
    if (dInput) dInput.value = '';
    const kInput = document.getElementById('formUserApiKey');
    if (kInput) kInput.value = '';
    const nInput = document.getElementById('formUserNotes');
    if (nInput) nInput.value = '';
    const aInput = document.getElementById('formUserIsActive');
    if (aInput) aInput.checked = true;

    renderUserServicesCheckboxes(lcarsAvailableServices, lcarsCategoriesList);
    document.querySelectorAll('.user-svc-cb').forEach(cb => { cb.checked = false; });
    const allCb = document.getElementById('userSvc_all');
    if (allCb) allCb.checked = true;

    const modal = document.getElementById('userFormModal');
    if (modal) modal.style.display = 'flex';
    if (uInput) uInput.focus();
  }

  function openEditUserModal(userId) {
    const user = lcarsUsersList.find(u => u.id === userId);
    if (!user) return;
    playLcarsBeep(700, 900);
    const titleEl = document.getElementById('userFormModalTitle');
    if (titleEl) titleEl.textContent = 'BENUTZER BEARBEITEN: ' + user.username.toUpperCase();
    document.getElementById('formUserId').value = user.id;
    const uInput = document.getElementById('formUserUsername');
    if (uInput) {
      uInput.value = user.username;
      uInput.disabled = true;
    }

    const pGroup = document.getElementById('formUserPasswordGroup');
    if (pGroup) pGroup.style.display = 'none';
    const pInput = document.getElementById('formUserPassword');
    if (pInput) pInput.required = false;

    const dInput = document.getElementById('formUserDisplayName');
    if (dInput) dInput.value = user.display_name || '';
    const kInput = document.getElementById('formUserApiKey');
    if (kInput) kInput.value = user.api_key || '';
    const nInput = document.getElementById('formUserNotes');
    if (nInput) nInput.value = user.notes || '';
    const aInput = document.getElementById('formUserIsActive');
    if (aInput) aInput.checked = user.is_active;

    renderUserServicesCheckboxes(lcarsAvailableServices, lcarsCategoriesList);
    const svcs = user.allowed_services || [];
    const isAll = svcs.includes('*') || svcs.includes('all');
    const allCb = document.getElementById('userSvc_all');
    if (allCb) allCb.checked = isAll;
    document.querySelectorAll('.user-svc-cb').forEach(cb => {
      if (cb.id !== 'userSvc_all') {
        cb.checked = isAll || svcs.includes(cb.value);
      }
    });

    const modal = document.getElementById('userFormModal');
    if (modal) modal.style.display = 'flex';
  }

  function closeUserFormModal() {
    playLcarsBeep(440, 220);
    const modal = document.getElementById('userFormModal');
    if (modal) modal.style.display = 'none';
  }

  function handleUserSvcAllToggle() {
    const allCb = document.getElementById('userSvc_all');
    const shouldCheck = allCb && allCb.checked;
    document.querySelectorAll('.user-svc-cb').forEach(cb => {
      if (cb.id !== 'userSvc_all') cb.checked = shouldCheck;
    });
  }

  async function submitUserForm(event) {
    if (event) event.preventDefault();
    const userId = document.getElementById('formUserId').value;
    const isEdit = Boolean(userId);

    const username = document.getElementById('formUserUsername').value.trim();
    const displayName = document.getElementById('formUserDisplayName').value.trim();
    const apiKey = (document.getElementById('formUserApiKey')?.value || '').trim();
    const notes = document.getElementById('formUserNotes').value.trim();
    const isActive = document.getElementById('formUserIsActive').checked;

    let services = [];
    const allCb = document.getElementById('userSvc_all');
    if (allCb && allCb.checked) {
      services = ['*'];
    } else {
      document.querySelectorAll('.user-svc-cb').forEach(cb => {
        if (cb.id !== 'userSvc_all' && cb.checked) {
          services.push(cb.value);
        }
      });
    }

    try {
      if (isEdit) {
        const resp = await fetch('/api/users/' + userId, {
          method: 'PUT',
          headers: getLcarsAuthHeader(),
          body: JSON.stringify({
            display_name: displayName,
            is_active: isActive,
            allowed_services: services,
            api_key: apiKey,
            notes: notes
          })
        });
        const res = await resp.json();
        if (resp.ok && res.success) {
          playLcarsAcknowledge();
          closeUserFormModal();
          loadLcarsUsers();
          loadLcarsAuditLog();
        } else {
          alert('Fehler beim Aktualisieren: ' + (res.error || 'Unbekannt'));
        }
      } else {
        const password = document.getElementById('formUserPassword').value;
        const resp = await fetch('/api/users', {
          method: 'POST',
          headers: getLcarsAuthHeader(),
          body: JSON.stringify({
            username: username,
            password: password,
            display_name: displayName,
            allowed_services: services,
            api_key: apiKey,
            notes: notes
          })
        });
        const res = await resp.json();
        if (resp.ok && res.success) {
          playLcarsAcknowledge();
          closeUserFormModal();
          loadLcarsUsers();
          loadLcarsAuditLog();
        } else {
          alert('Fehler beim Erstellen: ' + (res.error || 'Unbekannt'));
        }
      }
    } catch (err) {
      alert('Netzwerkfehler: ' + err);
    }
  }

  async function toggleUserActive(userId, currentActive) {
    playLcarsBeep(600, 800);
    try {
      const resp = await fetch('/api/users/' + userId, {
        method: 'PUT',
        headers: getLcarsAuthHeader(),
        body: JSON.stringify({ is_active: !currentActive })
      });
      const res = await resp.json();
      if (resp.ok && res.success) {
        playLcarsAcknowledge();
        loadLcarsUsers();
        loadLcarsAuditLog();
      } else {
        alert('Fehler beim Ändern des Status: ' + (res.error || 'Unbekannt'));
      }
    } catch (err) {
      alert('Netzwerkfehler: ' + err);
    }
  }

  function openChangePasswordModal(userId) {
    const user = (typeof lcarsUsersList !== 'undefined' ? lcarsUsersList : []).find(u => u.id === userId);
    const username = user ? user.username : ('ID ' + userId);
    playLcarsBeep(700, 900);
    document.getElementById('pwdModalUserId').value = userId;
    const nameEl = document.getElementById('pwdModalUsername');
    if (nameEl) nameEl.textContent = username;
    const pInput = document.getElementById('pwdModalNewPassword');
    if (pInput) pInput.value = '';
    const kInput = document.getElementById('pwdModalApiKey');
    if (kInput) kInput.value = (user && user.api_key) ? user.api_key : '';
    const statEl = document.getElementById('pwdModalStatus');
    if (statEl) statEl.style.display = 'none';
    const modal = document.getElementById('userPasswordModal');
    if (modal) modal.style.display = 'flex';
    if (pInput) pInput.focus();
  }

  function closeChangePasswordModal() {
    playLcarsBeep(440, 220);
    const modal = document.getElementById('userPasswordModal');
    if (modal) modal.style.display = 'none';
  }

  function generatePwdModalKey() {
    playLcarsBeep(900, 1200);
    const key = 'lcars_' + Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('');
    const inp = document.getElementById('pwdModalApiKey');
    if (inp) inp.value = key;
  }

  async function saveUserApiKey() {
    const userId = document.getElementById('pwdModalUserId').value;
    const key = (document.getElementById('pwdModalApiKey')?.value || '').trim();
    const statEl = document.getElementById('pwdModalStatus');
    try {
      const resp = await fetch('/api/users/' + userId + '/key', {
        method: 'POST',
        headers: getLcarsAuthHeader(),
        body: JSON.stringify({ api_key: key })
      });
      const res = await resp.json();
      if (resp.ok && res.success) {
        playLcarsAcknowledge();
        if (statEl) {
          statEl.style.display = 'block';
          statEl.style.background = 'rgba(68,221,136,0.15)';
          statEl.style.border = '1px solid #44dd88';
          statEl.style.color = '#44dd88';
          statEl.textContent = '✓ ACCESS-KEY ERFOLGREICH GESPEICHERT';
        }
        loadLcarsUsers();
        loadLcarsAuditLog();
      } else {
        alert('Fehler beim Speichern des Keys: ' + (res.error || 'Unbekannt'));
      }
    } catch (err) {
      alert('Netzwerkfehler: ' + err);
    }
  }

  async function deleteUserApiKey() {
    const userId = document.getElementById('pwdModalUserId').value;
    const statEl = document.getElementById('pwdModalStatus');
    playLcarsBeep(300, 150);
    if (!confirm('Soll der Access-Key für diesen Benutzer wirklich gelöscht werden?')) return;
    try {
      const resp = await fetch('/api/users/' + userId + '/key', {
        method: 'DELETE',
        headers: getLcarsAuthHeader()
      });
      const res = await resp.json();
      if (resp.ok && res.success) {
        playLcarsAcknowledge();
        const inp = document.getElementById('pwdModalApiKey');
        if (inp) inp.value = '';
        if (statEl) {
          statEl.style.display = 'block';
          statEl.style.background = 'rgba(235,148,58,0.15)';
          statEl.style.border = '1px solid var(--c-primary)';
          statEl.style.color = 'var(--c-primary)';
          statEl.textContent = '✓ ACCESS-KEY GELÖSCHT';
        }
        loadLcarsUsers();
        loadLcarsAuditLog();
      } else {
        alert('Fehler beim Löschen des Keys: ' + (res.error || 'Unbekannt'));
      }
    } catch (err) {
      alert('Netzwerkfehler: ' + err);
    }
  }

  async function submitChangeUserPassword(event) {
    if (event) event.preventDefault();
    const userId = document.getElementById('pwdModalUserId').value;
    const newPwd = document.getElementById('pwdModalNewPassword').value;
    if (!newPwd || newPwd.length < 6) {
      alert('Passwort muss mindestens 6 Zeichen lang sein.');
      return;
    }
    try {
      const resp = await fetch('/api/users/' + userId + '/password', {
        method: 'POST',
        headers: getLcarsAuthHeader(),
        body: JSON.stringify({ new_password: newPwd })
      });
      const res = await resp.json();
      if (resp.ok && res.success) {
        playLcarsAcknowledge();
        const statEl = document.getElementById('pwdModalStatus');
        if (statEl) {
          statEl.style.display = 'block';
          statEl.style.background = 'rgba(68,221,136,0.15)';
          statEl.style.border = '1px solid #44dd88';
          statEl.style.color = '#44dd88';
          statEl.textContent = '✓ PASSWORT ERFOLGREICH AKTUALISIERT';
        }
        loadLcarsAuditLog();
        alert('Passwort für Benutzer erfolgreich aktualisiert!');
      } else {
        alert('Fehler beim Ändern des Passworts: ' + (res.error || 'Unbekannt'));
      }
    } catch (err) {
      alert('Netzwerkfehler: ' + err);
    }
  }

  async function deleteLcarsUser(userId) {
    const user = (typeof lcarsUsersList !== 'undefined' ? lcarsUsersList : []).find(u => u.id === userId);
    const username = user ? user.username : ('ID ' + userId);
    playLcarsBeep(300, 150);
    if (!confirm('LCARS SICHERHEITSABFRAGE:\\n\\nSoll der Benutzer "' + username + '" wirklich gelöscht werden?')) {
      return;
    }
    try {
      const resp = await fetch('/api/users/' + userId, {
        method: 'DELETE',
        headers: getLcarsAuthHeader()
      });
      const res = await resp.json();
      if (resp.ok && res.success) {
        playLcarsAcknowledge();
        loadLcarsUsers();
        loadLcarsAuditLog();
      } else {
        alert('Fehler beim Löschen: ' + (res.error || 'Unbekannt'));
      }
    } catch (err) {
      alert('Netzwerkfehler: ' + err);
    }
  }

  // ==========================================================================
  // LCARS IN-DASHBOARD LOGIN OVERLAY CONTROLLER
  // ==========================================================================
  let overlayAuthMode = 'credentials';

  function openLcarsLoginOverlay() {
    playLcarsBeep(700, 900);
    const modal = document.getElementById('lcarsLoginOverlay');
    const stat = document.getElementById('overlayStatusBox');
    if (stat) stat.style.display = 'none';
    const form = document.getElementById('lcarsOverlayLoginForm');
    if (form) form.reset();
    switchOverlayLoginMode('credentials');
    if (modal) modal.style.display = 'flex';
    const u = document.getElementById('overlayUsername');
    if (u) u.focus();
  }

  function closeLcarsLoginOverlay() {
    playLcarsBeep(440, 220);
    const modal = document.getElementById('lcarsLoginOverlay');
    if (modal) modal.style.display = 'none';
  }

  function switchOverlayLoginMode(mode) {
    overlayAuthMode = mode;
    playLcarsBeep(700, 900);
    const tabCred = document.getElementById('overlayTabCredentials');
    const tabKey = document.getElementById('overlayTabKey');
    const grpCred = document.getElementById('overlayCredentialsGroup');
    const grpKey = document.getElementById('overlayKeyGroup');
    const stat = document.getElementById('overlayStatusBox');
    if (stat) stat.style.display = 'none';

    if (mode === 'credentials') {
      if (tabCred) {
        tabCred.style.background = 'var(--c-primary)';
        tabCred.style.color = '#000';
        tabCred.style.borderColor = 'var(--c-primary)';
      }
      if (tabKey) {
        tabKey.style.background = 'transparent';
        tabKey.style.color = 'var(--c-gold)';
        tabKey.style.borderColor = 'var(--c-gold)';
      }
      if (grpCred) grpCred.style.display = 'block';
      if (grpKey) grpKey.style.display = 'none';
      const u = document.getElementById('overlayUsername');
      if (u) u.focus();
    } else {
      if (tabKey) {
        tabKey.style.background = 'var(--c-gold)';
        tabKey.style.color = '#000';
        tabKey.style.borderColor = 'var(--c-gold)';
      }
      if (tabCred) {
        tabCred.style.background = 'transparent';
        tabCred.style.color = 'var(--c-primary)';
        tabCred.style.borderColor = 'var(--c-primary)';
      }
      if (grpCred) grpCred.style.display = 'none';
      if (grpKey) grpKey.style.display = 'block';
      const k = document.getElementById('overlayApiKey');
      if (k) k.focus();
    }
  }

  async function submitLcarsLoginOverlay(event) {
    if (event) event.preventDefault();
    playLcarsBeep(880, 1100);

    const btn = document.getElementById('overlaySubmitBtn');
    const stat = document.getElementById('overlayStatusBox');
    const remember = document.getElementById('overlayRemember')?.checked || false;

    let payload = { remember: remember, return_to: '/' };

    if (overlayAuthMode === 'credentials') {
      const username = (document.getElementById('overlayUsername')?.value || '').trim();
      const password = document.getElementById('overlayPassword')?.value || '';
      if (!username || !password) {
        if (stat) {
          stat.style.display = 'block';
          stat.style.background = 'rgba(207,79,79,0.2)';
          stat.style.border = '1px solid var(--c-red)';
          stat.style.color = '#ff8888';
          stat.textContent = 'BENUTZERNAME UND PASSWORT ERFORDERLICH';
        }
        playLcarsBeep(300, 150);
        return;
      }
      payload.username = username;
      payload.password = password;
    } else {
      const apiKey = (document.getElementById('overlayApiKey')?.value || '').trim();
      if (!apiKey) {
        if (stat) {
          stat.style.display = 'block';
          stat.style.background = 'rgba(207,79,79,0.2)';
          stat.style.border = '1px solid var(--c-red)';
          stat.style.color = '#ff8888';
          stat.textContent = 'ACCESS-KEY ERFORDERLICH';
        }
        playLcarsBeep(300, 150);
        return;
      }
      payload.api_key = apiKey;
    }

    if (btn) btn.disabled = true;
    if (stat) {
      stat.style.display = 'block';
      stat.style.background = 'rgba(136,153,255,0.15)';
      stat.style.border = '1px solid var(--c-blue)';
      stat.style.color = 'var(--c-blue)';
      stat.textContent = 'AUTORISIERUNG WIRD GEPRÜFT...';
    }

    try {
      const resp = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await resp.json();

      if (resp.ok && data.success) {
        playLcarsAcknowledge();
        if (stat) {
          stat.style.display = 'block';
          stat.style.background = 'rgba(68,221,136,0.2)';
          stat.style.border = '1px solid #44dd88';
          stat.style.color = '#44dd88';
          stat.textContent = 'AUTORISIERUNG ERFOLGREICH // ANMELDUNG AKTIV';
        }
        setTimeout(() => {
          closeLcarsLoginOverlay();
          checkLcarsAuthUser();
          fetchPermissionsStatus();
          if (currentCategory === 'config') {
            loadLcarsUsers();
            loadLcarsAuditLog();
          }
        }, 500);
      } else {
        playLcarsBeep(300, 150);
        if (stat) {
          stat.style.display = 'block';
          stat.style.background = 'rgba(207,79,79,0.2)';
          stat.style.border = '1px solid var(--c-red)';
          stat.style.color = '#ff8888';
          stat.textContent = data.error || 'ZUGRIFF VERWEIGERT // UNGÜLTIGE ANMELDEDATEN';
        }
        if (btn) btn.disabled = false;
      }
    } catch (err) {
      playLcarsBeep(300, 150);
      if (stat) {
        stat.style.display = 'block';
        stat.style.background = 'rgba(207,79,79,0.2)';
        stat.style.border = '1px solid var(--c-red)';
        stat.style.color = '#ff8888';
        stat.textContent = 'NETZWERKFEHLER: ' + err;
      }
      if (btn) btn.disabled = false;
    }
  }

  async function loadLcarsAuditLog() {
    const box = document.getElementById('lcarsAuditLogList');
    if (!box) return;
    try {
      const resp = await fetch('/api/users/audit-log?limit=25', { headers: getLcarsAuthHeader() });
      if (resp.ok) {
        const data = await resp.json();
        const logs = data.audit_log || [];
        if (logs.length === 0) {
          box.innerHTML = '<div style="color:#666;">Keine Authentifizierungsereignisse protokolliert.</div>';
          return;
        }
        let html = '';
        logs.forEach(l => {
          let color = '#aaa';
          if (l.event.includes('SUCCESS') || l.event.includes('CREATED')) color = '#44dd88';
          else if (l.event.includes('FAILED') || l.event.includes('DENIED')) color = 'var(--c-red)';
          else if (l.event.includes('DELETED') || l.event.includes('UPDATED')) color = 'var(--c-primary)';

          const ipStr = l.ip ? ' [' + escapeHtml(l.ip) + ']' : '';
          const svcStr = l.target_service ? ' (' + escapeHtml(l.target_service) + ')' : '';
          const detailsStr = l.details ? ' - ' + escapeHtml(l.details) : '';

          html += '<div style="margin-bottom:2px;">' +
            '<span style="color:#666;">' + escapeHtml(l.timestamp) + '</span> ' +
            '<span style="color:' + color + '; font-weight:700;">' + escapeHtml(l.event) + '</span> ' +
            '<span style="color:var(--c-gold);">' + escapeHtml(l.username) + '</span>' + svcStr + ipStr +
            '<span style="color:#888;">' + detailsStr + '</span>' +
          '</div>';
        });
        box.innerHTML = html;
      }
    } catch (e) {
      console.warn('loadLcarsAuditLog error:', e);
    }
  }


  // ==========================================================================
  // LCARS PARTNERINNEN-ZYKLUS TRACKER CONTROLLER
  // ==========================================================================
  var cycleChart = null;
  var cyclePartners = [];
  var activePartnerId = null;

  const PARTNER_PALETTE = [
    { border: '#eb943a', bg: 'rgba(235, 148, 58, 0.12)', fill: 'rgba(235, 148, 58, 0.07)', name: 'LCARS Amber' },
    { border: '#baa4e5', bg: 'rgba(186, 164, 229, 0.12)', fill: 'rgba(186, 164, 229, 0.07)', name: 'LCARS Lilac' },
    { border: '#4cd964', bg: 'rgba(76, 217, 100, 0.12)', fill: 'rgba(76, 217, 100, 0.07)', name: 'LCARS Green' },
    { border: '#5ac8fa', bg: 'rgba(90, 200, 250, 0.12)', fill: 'rgba(90, 200, 250, 0.07)', name: 'LCARS Cyan' },
    { border: '#ff2d55', bg: 'rgba(255, 45, 85, 0.12)', fill: 'rgba(255, 45, 85, 0.07)', name: 'LCARS Rose' },
    { border: '#ffcc00', bg: 'rgba(255, 204, 0, 0.12)', fill: 'rgba(255, 204, 0, 0.07)', name: 'LCARS Gold' },
    { border: '#ff9500', bg: 'rgba(255, 149, 0, 0.12)', fill: 'rgba(255, 149, 0, 0.07)', name: 'LCARS Orange' },
    { border: '#af52de', bg: 'rgba(175, 82, 222, 0.12)', fill: 'rgba(175, 82, 222, 0.07)', name: 'LCARS Purple' }
  ];

  async function loadCycleData() {
    try {
      const resp = await fetch('/api/cycle/partners');
      if (resp.ok) {
        const data = await resp.json();
        cyclePartners = data.partners || [];
        renderCycleUI();
      }
    } catch (e) {
      console.warn('Fehler beim Laden der Zyklusdaten:', e);
    }
  }

  function renderCycleUI() {
    const emptyState = document.getElementById('cycleEmptyState');
    const activeContent = document.getElementById('cycleActiveContent');
    const pillsContainer = document.getElementById('cyclePartnerPills');
    const countBadge = document.getElementById('multiCycleCountBadge');

    if (!cyclePartners || cyclePartners.length === 0) {
      if (emptyState) emptyState.style.display = 'block';
      if (activeContent) activeContent.style.display = 'none';
      if (pillsContainer) pillsContainer.innerHTML = '';
      return;
    }

    if (emptyState) emptyState.style.display = 'none';
    if (activeContent) activeContent.style.display = 'block';

    if (countBadge) {
      countBadge.textContent = `${cyclePartners.length} PARTNERIN${cyclePartners.length > 1 ? 'NEN' : ''} ERFASST // VERGLEICHSGRAPH`;
    }

    // Determine active partner for detail inspect
    let activeP = cyclePartners.find(p => p.id === activePartnerId);
    if (!activeP) {
      activeP = cyclePartners[0];
      activePartnerId = activeP.id;
    }

    // 1. Render Multi-Partner Badges at the top
    renderMultiPartnerBadges();

    // 2. Render Combined Multi-Partner Chart (1-30 Days) directly at top
    renderCombinedCycleChart();

    // 3. Render Profile Switcher Pills
    if (pillsContainer) {
      pillsContainer.innerHTML = '';
      cyclePartners.forEach((p, idx) => {
        const pal = PARTNER_PALETTE[idx % PARTNER_PALETTE.length];
        const isActive = (p.id === activePartnerId);
        const pill = document.createElement('button');
        pill.className = 'left-action-btn' + (isActive ? ' active-range' : '');
        pill.style.padding = '0.35rem 0.85rem';
        pill.style.fontSize = '0.82rem';
        pill.style.borderColor = isActive ? pal.border : '#666';
        pill.style.color = isActive ? '#ffffff' : '#bbb';
        pill.innerHTML = `<span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${pal.border}; margin-right:4px;"></span> <strong>${escapeHtml(p.name)}</strong> <span style="font-size:0.75rem; color:${isActive ? 'var(--c-gold)' : '#888'};">★ Tag ${p.current_day}/${p.cycle_duration}</span>`;
        pill.onclick = () => {
          playLcarsBeep(880, 1320);
          activePartnerId = p.id;
          renderCycleUI();
        };
        pillsContainer.appendChild(pill);
      });
    }

    // 4. Render Active Partner Details (vitals, tape)
    renderActivePartner(activeP);

    // 5. Render Partners Overview Grid
    renderPartnersOverviewGrid();
  }

  function renderMultiPartnerBadges() {
    const container = document.getElementById('cycleMultiPartnerBadges');
    if (!container) return;
    container.innerHTML = '';

    cyclePartners.forEach((p, idx) => {
      const pal = PARTNER_PALETTE[idx % PARTNER_PALETTE.length];
      const isSelected = (p.id === activePartnerId);
      const badge = document.createElement('div');
      badge.style.background = isSelected ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.55)';
      badge.style.border = `1px solid ${pal.border}`;
      badge.style.borderLeft = `5px solid ${pal.border}`;
      badge.style.borderRadius = '5px';
      badge.style.padding = '0.35rem 0.75rem';
      badge.style.display = 'inline-flex';
      badge.style.alignItems = 'center';
      badge.style.gap = '0.5rem';
      badge.style.cursor = 'pointer';
      badge.style.transition = 'all 0.2s ease';
      badge.style.fontFamily = 'var(--mono-family)';
      badge.style.fontSize = '0.82rem';

      const phaseName = p.current_phase ? p.current_phase.name : '';
      badge.innerHTML = `
        <span style="display:inline-block; width:10px; height:10px; border-radius:50%; background:${pal.border}; box-shadow:0 0 6px ${pal.border};"></span>
        <strong style="color:#ffffff; font-family:var(--font-family); font-size:0.95rem;">${escapeHtml(p.name)}</strong>
        <span style="background:${pal.border}; color:#000000; font-weight:800; padding:0.12rem 0.45rem; border-radius:3px; font-size:0.75rem;">★ HEUTE: TAG ${p.current_day}/${p.cycle_duration}</span>
        <span style="color:#ddd; font-size:0.75rem;">${escapeHtml(phaseName)}</span>
      `;
      badge.onclick = () => {
        playLcarsBeep(880, 1320);
        activePartnerId = p.id;
        renderCycleUI();
        const activeSection = document.getElementById('activePartnerName');
        if (activeSection) {
          activeSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      };
      container.appendChild(badge);
    });
  }

  function renderActivePartner(p) {
    const nameEl = document.getElementById('activePartnerName');
    const subEl = document.getElementById('activePartnerSub');
    const tapePartnerEl = document.getElementById('tapePartnerName');
    const curDayEl = document.getElementById('dispCurrentDay');
    const cycleDurEl = document.getElementById('dispCycleDuration');
    const progressEl = document.getElementById('dispCycleProgress');
    const phaseBadgeEl = document.getElementById('dispPhaseBadge');
    const phaseDescEl = document.getElementById('dispPhaseDesc');
    const fertilityEl = document.getElementById('dispFertilityStatus');
    const daysUntilEl = document.getElementById('dispDaysUntilNext');
    const nextDateEl = document.getElementById('dispNextDate');

    if (nameEl) nameEl.textContent = p.name;
    if (subEl) subEl.textContent = `ZYKLUS: ${p.cycle_duration} TAGE // BLUTUNG: ${p.period_duration} TAGE // START: ${p.start_date_formatted || p.start_date}`;
    if (tapePartnerEl) tapePartnerEl.textContent = p.name.toUpperCase();
    if (curDayEl) curDayEl.textContent = `TAG ${p.current_day}`;
    if (cycleDurEl) cycleDurEl.textContent = `/ ${p.cycle_duration} TAGE`;
    if (progressEl) progressEl.style.width = `${p.progress_percent || 50}%`;

    if (phaseBadgeEl && p.current_phase) {
      phaseBadgeEl.textContent = p.current_phase.name || 'UNBEKANNT';
      phaseBadgeEl.style.backgroundColor = p.current_phase.color || '#baa4e5';
      phaseBadgeEl.style.color = (p.current_phase.key === 'menstruation' ? '#ffffff' : '#000000');
    }
    if (phaseDescEl && p.current_phase) {
      phaseDescEl.textContent = p.current_phase.desc || '';
    }

    if (fertilityEl && p.current_phase) {
      fertilityEl.textContent = (p.current_phase.fertility || 'Normal').toUpperCase();
    }
    if (daysUntilEl) daysUntilEl.textContent = p.days_until_next_period;
    if (nextDateEl) nextDateEl.textContent = p.next_period_date;

    // Render 30-Day Tape for Active Partner
    renderCycleTape(p.days_graph || [], p.current_day);
  }

  function renderCombinedCycleChart() {
    const canvas = document.getElementById('cycleChart');
    if (!canvas) return;

    const existing = Chart.getChart(canvas);
    if (existing) {
      try { existing.destroy(); } catch (e) {}
    }

    if (!cyclePartners || cyclePartners.length === 0) return;

    const labels = Array.from({ length: 30 }, (_, i) => 'Tag ' + (i + 1));
    const datasets = [];

    cyclePartners.forEach((p, idx) => {
      const pal = PARTNER_PALETTE[idx % PARTNER_PALETTE.length];
      const isSelected = (p.id === activePartnerId);
      const curDay = p.current_day;
      const days = p.days_graph || [];

      const values = [];
      const pointRadii = [];
      const pointHoverRadii = [];
      const pointBgColors = [];
      const pointBorderColors = [];
      const pointBorderWidths = [];

      for (let d = 1; d <= 30; d++) {
        const dayObj = days.find(x => x.day === d);
        values.push(dayObj ? dayObj.curve_value : 20);

        if (d === curDay) {
          pointRadii.push(isSelected ? 11 : 9);
          pointHoverRadii.push(isSelected ? 15 : 13);
          pointBgColors.push('#ffffff');
          pointBorderColors.push(pal.border);
          pointBorderWidths.push(3.5);
        } else {
          pointRadii.push(3);
          pointHoverRadii.push(6);
          pointBgColors.push(pal.border);
          pointBorderColors.push('#000000');
          pointBorderWidths.push(1);
        }
      }

      datasets.push({
        type: 'line',
        label: `${p.name} (★ Tag ${curDay}/${p.cycle_duration})`,
        data: values,
        borderColor: pal.border,
        backgroundColor: pal.fill,
        borderWidth: isSelected ? 3.5 : 2.2,
        tension: 0.35,
        fill: true,
        pointRadius: pointRadii,
        pointHoverRadius: pointHoverRadii,
        pointBackgroundColor: pointBgColors,
        pointBorderColor: pointBorderColors,
        pointBorderWidth: pointBorderWidths,
        order: isSelected ? 1 : 2
      });
    });

    // Custom Chart.js plugin to draw vertical highlight bands, indicator lines and name tags
    const multiHighlightPlugin = {
      id: 'multiHighlightPlugin',
      beforeDatasetsDraw(chart) {
        const { ctx, chartArea, scales: { x } } = chart;
        if (!chartArea || !x || !cyclePartners || cyclePartners.length === 0) return;

        cyclePartners.forEach((p, idx) => {
          const day = p.current_day;
          if (day >= 1 && day <= 30) {
            const xPos = x.getPixelForValue(day - 1);
            const pal = PARTNER_PALETTE[idx % PARTNER_PALETTE.length];
            const isSelected = (p.id === activePartnerId);

            ctx.save();
            // Vertical glow band around current day
            const bandWidth = Math.max(16, (chartArea.width / 30) * 0.75);
            ctx.fillStyle = isSelected ? pal.bg.replace('0.12', '0.24') : pal.bg.replace('0.12', '0.12');
            ctx.fillRect(xPos - bandWidth / 2, chartArea.top, bandWidth, chartArea.height);

            // Vertical dashed indicator line
            ctx.strokeStyle = pal.border;
            ctx.lineWidth = isSelected ? 2.2 : 1.2;
            ctx.setLineDash([4, 4]);
            ctx.beginPath();
            ctx.moveTo(xPos, chartArea.top);
            ctx.lineTo(xPos, chartArea.bottom);
            ctx.stroke();

            // Marker badge tag at top
            ctx.setLineDash([]);
            const tagText = `★ ${p.name} (T${day})`;
            ctx.font = `bold ${isSelected ? '11px' : '10px'} "Share Tech Mono", monospace`;
            const textMetrics = ctx.measureText(tagText);
            const tagW = textMetrics.width + 10;
            const tagH = 15;
            const tagY = chartArea.top - tagH - 4;

            ctx.fillStyle = pal.border;
            ctx.fillRect(xPos - tagW / 2, tagY, tagW, tagH);
            ctx.fillStyle = '#000000';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(tagText, xPos, tagY + tagH / 2 + 0.5);

            ctx.restore();
          }
        });
      }
    };

    cycleChart = new Chart(canvas, {
      data: {
        labels: labels,
        datasets: datasets
      },
      plugins: [multiHighlightPlugin],
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: {
          padding: {
            top: 24,
            right: 15,
            bottom: 5,
            left: 10
          }
        },
        animation: { duration: 350 },
        plugins: {
          legend: {
            display: true,
            position: 'top',
            labels: {
              color: '#ffffff',
              font: { family: 'Share Tech Mono', size: 12 },
              boxWidth: 14,
              padding: 14,
              usePointStyle: true,
              pointStyle: 'circle'
            }
          },
          tooltip: {
            backgroundColor: 'rgba(10, 10, 18, 0.95)',
            titleColor: '#eb943a',
            titleFont: { family: 'Antonio', size: 14 },
            bodyColor: '#ffffff',
            bodyFont: { family: 'Share Tech Mono', size: 12 },
            borderColor: 'rgba(235, 148, 58, 0.6)',
            borderWidth: 1,
            padding: 10,
            callbacks: {
              title: function(items) {
                if (!items || items.length === 0) return '';
                const dayNum = items[0].dataIndex + 1;
                const todayPartners = cyclePartners.filter(p => p.current_day === dayNum);
                let t = `TAG ${dayNum} // BIO-STATUS`;
                if (todayPartners.length > 0) {
                  t += ` ★ HEUTE: ` + todayPartners.map(p => p.name).join(', ');
                }
                return t;
              },
              label: function(item) {
                const pIdx = item.datasetIndex;
                const partner = cyclePartners[pIdx];
                if (!partner) return '';
                const dayNum = item.dataIndex + 1;
                const d = (partner.days_graph || []).find(x => x.day === dayNum);
                const isCur = (partner.current_day === dayNum);
                const phaseStr = d ? `${d.phase_name} (${d.fertility})` : '';
                return ` ${partner.name}: ${item.raw}% - ${phaseStr}${isCur ? ' ★ HEUTE!' : ''}`;
              }
            }
          }
        },
        scales: {
          x: {
            grid: {
              color: function(ctx) {
                const day = ctx.index + 1;
                const isToday = cyclePartners.some(p => p.current_day === day);
                return isToday ? 'rgba(255, 255, 255, 0.25)' : 'rgba(255, 255, 255, 0.05)';
              },
              lineWidth: function(ctx) {
                const day = ctx.index + 1;
                return cyclePartners.some(p => p.current_day === day) ? 2 : 1;
              }
            },
            ticks: {
              color: function(ctx) {
                const day = ctx.index + 1;
                const matching = cyclePartners.find(p => p.current_day === day);
                if (matching) {
                  const idx = cyclePartners.indexOf(matching);
                  return PARTNER_PALETTE[idx % PARTNER_PALETTE.length].border;
                }
                return '#888888';
              },
              font: function(ctx) {
                const day = ctx.index + 1;
                const isToday = cyclePartners.some(p => p.current_day === day);
                return {
                  family: 'Share Tech Mono',
                  size: isToday ? 12 : 10,
                  weight: isToday ? 'bold' : 'normal'
                };
              }
            }
          },
          y: {
            min: 0,
            max: 115,
            grid: { color: 'rgba(255, 255, 255, 0.05)' },
            ticks: {
              color: '#777777',
              font: { family: 'Share Tech Mono', size: 10 },
              callback: function(v) {
                if (v === 20) return 'Ruhe / Regel';
                if (v === 55) return 'Aktiv';
                if (v === 100) return 'Peak (Eisprung)';
                return '';
              }
            }
          }
        }
      }
    });
  }

  function renderCycleTape(daysGraph, currentDay) {
    const container = document.getElementById('cycleTapeContainer');
    if (!container) return;
    container.innerHTML = '';

    daysGraph.forEach(d => {
      const isCur = (d.day === currentDay);
      const cell = document.createElement('div');
      cell.className = 'cycle-tape-cell' + (isCur ? ' current-day' : '');
      cell.style.backgroundColor = isCur ? '#ffffff' : d.color;
      cell.style.color = (d.phase_key === 'menstruation' && !isCur) ? '#ffffff' : '#000000';
      cell.innerHTML = `<span>${isCur ? '★' : ''}${d.day}</span>`;
      cell.title = `Tag ${d.day}: ${d.phase_name} (${d.fertility})`;
      cell.onclick = () => {
        playLcarsBeep(700, 1050);
        inspectDay(d.day, d.phase_name, d.fertility, d.desc, isCur);
      };
      container.appendChild(cell);
    });

    // Default inspection: current day
    const curObj = daysGraph.find(d => d.day === currentDay) || daysGraph[0];
    if (curObj) {
      inspectDay(curObj.day, curObj.phase_name, curObj.fertility, curObj.desc, true);
    }
  }

  function inspectDay(day, phaseName, fertility, desc, isCur) {
    const dayLabel = document.getElementById('inspectDayLabel');
    const phaseLabel = document.getElementById('inspectPhaseLabel');
    const todayBadge = document.getElementById('inspectTodayBadge');
    const infoText = document.getElementById('inspectInfoText');

    if (dayLabel) dayLabel.textContent = `TAG ${day}`;
    if (phaseLabel) phaseLabel.textContent = `${phaseName.toUpperCase()} // FRUCHTBARKEIT: ${fertility.toUpperCase()}`;
    if (todayBadge) todayBadge.style.display = isCur ? 'inline' : 'none';
    if (infoText) infoText.textContent = desc || '';
  }

  function renderPartnersOverviewGrid() {
    const grid = document.getElementById('partnersGrid');
    if (!grid) return;
    grid.innerHTML = '';

    cyclePartners.forEach(p => {
      const isSelected = (p.id === activePartnerId);
      const card = document.createElement('div');
      card.style.background = isSelected ? 'rgba(186, 164, 229, 0.15)' : 'rgba(0,0,0,0.4)';
      card.style.border = `1px solid ${isSelected ? 'var(--c-secondary)' : 'rgba(255,255,255,0.1)'}`;
      card.style.borderRadius = '6px';
      card.style.padding = '0.85rem';
      card.style.cursor = 'pointer';
      card.style.transition = 'all 0.2s';
      card.onclick = () => {
        playLcarsBeep(880, 1320);
        activePartnerId = p.id;
        renderCycleUI();
      };

      card.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
          <strong style="font-size:1.1rem; color:#fff; font-family:var(--font-family);">${escapeHtml(p.name)}</strong>
          <span style="font-family:var(--mono-family); font-size:0.8rem; color:${p.current_phase ? p.current_phase.color : 'var(--c-secondary)'}; font-weight:700;">
            TAG ${p.current_day}/${p.cycle_duration}
          </span>
        </div>
        <div style="font-size:0.8rem; color:#bbb; font-family:var(--mono-family); margin-bottom:0.3rem;">
          Phase: <span style="color:#fff;">${p.current_phase ? p.current_phase.name : '--'}</span>
        </div>
        <div style="font-size:0.75rem; color:#888; font-family:var(--mono-family);">
          Nächste Periode in: <strong style="color:var(--c-gold);">${p.days_until_next_period} Tagen</strong> (${p.next_period_date})
        </div>
      `;
      grid.appendChild(card);
    });
  }

  function openAddPartnerModal() {
    playLcarsBeep(880, 1320);
    const modal = document.getElementById('partnerFormModal');
    const title = document.getElementById('partnerModalTitle');
    const idInp = document.getElementById('formPartnerId');
    const nameInp = document.getElementById('formPartnerName');
    const cycleInp = document.getElementById('formCycleDuration');
    const periodInp = document.getElementById('formPeriodDuration');
    const dateInp = document.getElementById('formStartDate');
    const notesInp = document.getElementById('formNotes');

    if (title) title.textContent = 'PARTNERIN ANLEGEN';
    if (idInp) idInp.value = '';
    if (nameInp) nameInp.value = '';
    if (cycleInp) cycleInp.value = '28';
    if (periodInp) periodInp.value = '5';
    if (dateInp) dateInp.value = new Date().toISOString().split('T')[0];
    if (notesInp) notesInp.value = '';

    if (modal) {
      modal.style.display = 'flex';
      if (nameInp) nameInp.focus();
    }
  }

  function openEditPartnerModal() {
    const p = cyclePartners.find(x => x.id === activePartnerId);
    if (!p) return;

    playLcarsBeep(880, 1320);
    const modal = document.getElementById('partnerFormModal');
    const title = document.getElementById('partnerModalTitle');
    const idInp = document.getElementById('formPartnerId');
    const nameInp = document.getElementById('formPartnerName');
    const cycleInp = document.getElementById('formCycleDuration');
    const periodInp = document.getElementById('formPeriodDuration');
    const dateInp = document.getElementById('formStartDate');
    const notesInp = document.getElementById('formNotes');

    if (title) title.textContent = `PARTNERIN BEARBEITEN // ${p.name.toUpperCase()}`;
    if (idInp) idInp.value = p.id;
    if (nameInp) nameInp.value = p.name;
    if (cycleInp) cycleInp.value = p.cycle_duration || 28;
    if (periodInp) periodInp.value = p.period_duration || 5;
    if (dateInp) dateInp.value = p.start_date || new Date().toISOString().split('T')[0];
    if (notesInp) notesInp.value = p.notes || '';

    if (modal) {
      modal.style.display = 'flex';
      if (nameInp) nameInp.focus();
    }
  }

  function closePartnerModal() {
    playLcarsBeep(440, 220);
    const modal = document.getElementById('partnerFormModal');
    if (modal) modal.style.display = 'none';
  }

  function handlePartnerModalBackdropClick(e) {
    if (e.target && e.target.id === 'partnerFormModal') {
      closePartnerModal();
    }
  }

  async function savePartnerData(e) {
    e.preventDefault();
    const idInp = document.getElementById('formPartnerId');
    const nameInp = document.getElementById('formPartnerName');
    const cycleInp = document.getElementById('formCycleDuration');
    const periodInp = document.getElementById('formPeriodDuration');
    const dateInp = document.getElementById('formStartDate');
    const notesInp = document.getElementById('formNotes');

    const partnerId = idInp ? idInp.value.trim() : '';
    const payload = {
      name: nameInp ? nameInp.value.trim() : '',
      cycle_duration: cycleInp ? parseInt(cycleInp.value) || 28 : 28,
      period_duration: periodInp ? parseInt(periodInp.value) || 5 : 5,
      start_date: dateInp ? dateInp.value : '',
      notes: notesInp ? notesInp.value.trim() : ''
    };

    try {
      let resp;
      if (partnerId) {
        resp = await fetch(`/api/cycle/partners/${partnerId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      } else {
        resp = await fetch('/api/cycle/partners', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }
      const res = await resp.json();
      if (res.success) {
        playLcarsAcknowledge();
        closePartnerModal();
        if (res.partner && res.partner.id) {
          activePartnerId = res.partner.id;
        }
        await loadCycleData();
      } else {
        alert('Fehler beim Speichern: ' + (res.error || 'Unbekannt'));
      }
    } catch (err) {
      alert('Netzwerkfehler: ' + err);
    }
  }

  async function confirmDeletePartner() {
    const p = cyclePartners.find(x => x.id === activePartnerId);
    if (!p) return;

    if (!confirm(`Möchten Sie den Zyklus-Eintrag für "${p.name}" wirklich löschen?`)) {
      return;
    }

    try {
      const resp = await fetch(`/api/cycle/partners/${p.id}`, { method: 'DELETE' });
      const res = await resp.json();
      if (res.success) {
        playLcarsBeep(600, 300);
        activePartnerId = null;
        await loadCycleData();
      } else {
        alert('Fehler beim Löschen: ' + (res.error || 'Unbekannt'));
      }
    } catch (err) {
      alert('Netzwerkfehler: ' + err);
    }
  }

  async function triggerNewCycleToday() {
    const p = cyclePartners.find(x => x.id === activePartnerId);
    if (!p) return;

    if (!confirm(`Neuen Zyklus für "${p.name}" mit heutigem Datum als Tag 1 starten?`)) {
      return;
    }

    try {
      const todayStr = new Date().toISOString().split('T')[0];
      const resp = await fetch(`/api/cycle/partners/${p.id}/start-cycle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start_date: todayStr })
      });
      const res = await resp.json();
      if (res.success) {
        playLcarsAcknowledge();
        await loadCycleData();
      } else {
        alert('Fehler beim Aktualisieren: ' + (res.error || 'Unbekannt'));
      }
    } catch (err) {
      alert('Netzwerkfehler: ' + err);
    }
  }

  // Window Resize Listener
  window.addEventListener('resize', () => {
    if (historyChart) historyChart.resize();
    if (sysAiTimelineChart) sysAiTimelineChart.resize();
    else {
      const c = document.getElementById('historyChart');
      if (c) renderNativeHistoryChart(c, currentHistorySamples);
    }
    if (hermesChart) hermesChart.resize();
    else {
      const c = document.getElementById('hermesChart');
      if (c) renderNativeDonutChart(c, initialStats?.hermes?.models || []);
    }
    if (nineRouterTimelineChart) nineRouterTimelineChart.resize();
    if (nineRouterModelChart) nineRouterModelChart.resize();
    if (cycleChart) cycleChart.resize();
  });

  // ==========================================================================
  // LCARS PULSECAST CONTROLLER (MEDIA & DOWNLOAD HUB)
  // ==========================================================================
  let pulsecastIsOnline = false;
  let pulsecastPollTimer = null;
  let pulsecastActiveSubtab = 'downloads';
  let pulsecastCatalogCategory = 'Filme';
  let pulsecastCatalogSubcategory = 'all';
  let pulsecastCatalogSearchQuery = '';
  let pulsecastCatalogPage = 1;
  let pulsecastCatalogTotalPages = 1;
  let pulsecastCurrentSeriesEpisodes = [];
  let pulsecastActiveSeries = null;
  let pulsecastDownloadsCache = [];
  let pulsecastXdccSource = 'xdcc';
  let currentPulsecastStreamUrl = '';
  let currentPulsecastFilename = '';
  let currentPulsecastDisplayTitle = '';
  let currentPulsecastAudioTranscode = false;
  let currentPulsecastNeedsTranscode = false;

  function escapeJsString(str) {
    if (!str) return '';
    return JSON.stringify(String(str)).slice(1, -1).replace(/'/g, "\\\\'");
  }

  function getPulsecastHeaders() {
    return {
      'Content-Type': 'application/json'
    };
  }

  async function checkPulsecastStatus() {
    try {
      const resp = await fetch('/api/pulsecast/status');
      if (resp.ok) {
        const data = await resp.json();
        pulsecastIsOnline = !!data.online;
      } else {
        pulsecastIsOnline = false;
      }
    } catch (e) {
      pulsecastIsOnline = false;
    }
    updatePulsecastStatusBadge();
    return pulsecastIsOnline;
  }

  // --- LCARS GPS MAP & TELEMETRIE ---
  let fitnessGpsMap = null;
  let fitnessGpsPolyline = null;
  let fitnessGpsMarkersLayer = null;
  let currentFitnessMapRange = 'day';

  function setFitnessMapRange(range) {
    currentFitnessMapRange = range;
    const btnDay = document.getElementById('btnFitnessMapDay');
    const btnWeek = document.getElementById('btnFitnessMapWeek');
    if (btnDay && btnWeek) {
      const isDay = range === 'day';
      btnDay.style.background = isDay ? 'var(--c-blue, #44aaff)' : 'transparent';
      btnDay.style.color = isDay ? '#000' : '#aaa';
      btnWeek.style.background = !isDay ? 'var(--c-blue, #44aaff)' : 'transparent';
      btnWeek.style.color = !isDay ? '#000' : '#aaa';
    }
    loadFitnessLocationTrack(range);
  }
  window.setFitnessMapRange = setFitnessMapRange;

  function initFitnessGpsMap() {
    const mapEl = document.getElementById('fitnessGpsMap');
    if (!mapEl) return false;
    if (fitnessGpsMap) return true;

    if (typeof L === 'undefined') {
      const fallback = document.getElementById('fitnessMapFallback');
      const msg = document.getElementById('fitnessMapFallbackMsg');
      if (fallback) fallback.style.display = 'flex';
      if (msg) msg.textContent = 'Leaflet.js nicht verfügbar (Offline-Modus).';
      return false;
    }

    try {
      fitnessGpsMap = L.map('fitnessGpsMap', {
        zoomControl: true,
        attributionControl: true
      }).setView([51.90, 8.38], 13);

      // Standard OpenStreetMap mit Dark-Invertierung via LCARS CSS (benötigt garantiert keinen API Key)
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" style="color:var(--c-gold)">OpenStreetMap</a>'
      }).addTo(fitnessGpsMap);

      fitnessGpsMarkersLayer = L.layerGroup().addTo(fitnessGpsMap);
      return true;
    } catch (e) {
      console.warn('initFitnessGpsMap failed:', e);
      return false;
    }
  }

  async function loadFitnessLocationTrack(range) {
    range = range || currentFitnessMapRange || 'day';
    const fallback = document.getElementById('fitnessMapFallback');
    try {
      const resp = await fetch(`/api/fitness/location-track?range=${encodeURIComponent(range)}`);
      if (!resp.ok) return;
      const data = await resp.json();
      if (!data || !data.success) return;

      // 1. Stats Badge
      const distEl = document.getElementById('fitnessMapDistanceText');
      if (distEl) distEl.textContent = `${(data.total_distance_km || 0).toFixed(2)} km`;
      const ptsEl = document.getElementById('fitnessMapPointsCountText');
      if (ptsEl) ptsEl.textContent = `${data.point_count || 0}`;
      const syncEl = document.getElementById('fitnessMapLastSyncText');
      if (syncEl) syncEl.textContent = data.sync_time || new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      const posEl = document.getElementById('fitnessMapCurrentPosText');
      if (posEl && data.last_location) {
        posEl.textContent = `${data.last_location.label || data.last_location.state || '--'} (${data.last_location.lat.toFixed(4)}°, ${data.last_location.lon.toFixed(4)}°)`;
      }

      // Update Location Table & Counter
      const points = data.points || [];
      const locTbody = document.getElementById('fitnessLocationTableBody');
      const locCountEl = document.getElementById('fitnessLocationCount');
      if (locCountEl) locCountEl.textContent = `${points.length} POSITIONEN`;
      if (locTbody && points.length > 0) {
        const displayPoints = [...points].reverse().slice(0, 50);
        locTbody.innerHTML = displayPoints.map(row => {
          const latLon = (row.lat != null && row.lon != null)
            ? `${row.lat.toFixed(4)}°, ${row.lon.toFixed(4)}°`
            : '--';
          const acc = row.accuracy != null ? `±${Math.round(row.accuracy)}m` : '--';
          const stBadge = row.state === 'home'
            ? '<span style="color:#44dd88; font-weight:700;">ZUHAUSE</span>'
            : '<span style="color:var(--c-blue); font-weight:700;">UNTERWEGS</span>';
          return `
            <tr style="border-bottom:1px solid rgba(255,255,255,0.06);">
              <td style="padding:0.6rem; color:#aaa;">${row.datetime_str || row.time_str || '--'}</td>
              <td style="padding:0.6rem;">${stBadge}</td>
              <td style="padding:0.6rem; color:var(--c-gold); font-weight:700;">${row.label || row.state}</td>
              <td style="padding:0.6rem; color:#88ccff;">${latLon}</td>
              <td style="padding:0.6rem; color:#888;">${acc}</td>
            </tr>
          `;
        }).join('');
      }

      // 2. Render on Map
      if (!initFitnessGpsMap()) {
        if (fallback) {
          fallback.style.display = 'flex';
          const msg = document.getElementById('fitnessMapFallbackMsg');
          if (msg) msg.textContent = `Standort-Telemetrie aktiv: ${data.point_count || 0} Wegpunkte, ${(data.total_distance_km || 0).toFixed(2)} km`;
        }
        return;
      }
      if (fallback) fallback.style.display = 'none';

      if (fitnessGpsPolyline) {
        fitnessGpsMap.removeLayer(fitnessGpsPolyline);
        fitnessGpsPolyline = null;
      }
      if (fitnessGpsMarkersLayer) {
        fitnessGpsMarkersLayer.clearLayers();
      }

      if (points.length === 0) return;

      const latLngs = points.map(p => [p.lat, p.lon]);

      // Route Polyline
      fitnessGpsPolyline = L.polyline(latLngs, {
        color: '#00ccff',
        weight: 4,
        opacity: 0.85,
        smoothFactor: 1
      }).addTo(fitnessGpsMap);

      // Start Marker
      const startP = points[0];
      const startIcon = L.divIcon({
        className: 'lcars-gps-start-marker-wrapper',
        html: '<div class="lcars-gps-start-marker" title="START"></div>',
        iconSize: [12, 12],
        iconAnchor: [6, 6]
      });
      L.marker([startP.lat, startP.lon], { icon: startIcon })
        .bindPopup(`
          <div style="font-family:var(--mono-family, monospace);">
            <div style="color:var(--c-gold, #ffaa00); font-weight:700; margin-bottom:2px;">[ STARTPUNKT ]</div>
            <div>Zeit: ${startP.datetime_str || startP.time_str || '--'}</div>
            <div>Ort: ${startP.label || startP.state}</div>
            <div>Koord: ${startP.lat.toFixed(5)}°, ${startP.lon.toFixed(5)}°</div>
          </div>
        `)
        .addTo(fitnessGpsMarkersLayer);

      // Intermediate Waypoints (sample max 25 markers to keep view crisp)
      const step = Math.max(1, Math.floor(points.length / 25));
      for (let i = 1; i < points.length - 1; i += step) {
        const wp = points[i];
        const isStop = wp.speed === 0 || wp.speed == null;
        L.circleMarker([wp.lat, wp.lon], {
          radius: isStop ? 4 : 3,
          fillColor: isStop ? '#ffaa00' : '#44aaff',
          color: '#000',
          weight: 1,
          fillOpacity: 0.85
        })
        .bindPopup(`
          <div style="font-family:var(--mono-family, monospace);">
            <div style="color:var(--c-blue, #44aaff); font-weight:700; margin-bottom:2px;">[ WEGPUNKT ${i + 1} ]</div>
            <div>Zeit: ${wp.datetime_str || wp.time_str || '--'}</div>
            <div>Ort: ${wp.label || wp.state}</div>
            <div>Koord: ${wp.lat.toFixed(5)}°, ${wp.lon.toFixed(5)}°</div>
            <div>Genauigkeit: ${wp.accuracy != null ? '±' + wp.accuracy + 'm' : '--'}</div>
          </div>
        `)
        .addTo(fitnessGpsMarkersLayer);
      }

      // Live / Current Position Marker (Pulsing)
      const lastP = points[points.length - 1];
      const liveIcon = L.divIcon({
        className: 'lcars-gps-live-marker-wrapper',
        html: '<div class="lcars-gps-live-marker" title="LIVE POSITION"></div>',
        iconSize: [14, 14],
        iconAnchor: [7, 7]
      });
      L.marker([lastP.lat, lastP.lon], { icon: liveIcon })
        .bindPopup(`
          <div style="font-family:var(--mono-family, monospace);">
            <div style="color:#44dd88; font-weight:700; margin-bottom:2px;">[ LIVE POSITION ]</div>
            <div>Zeit: ${lastP.datetime_str || lastP.time_str || '--'}</div>
            <div>Ort: ${lastP.label || lastP.state}</div>
            <div>Koord: ${lastP.lat.toFixed(5)}°, ${lastP.lon.toFixed(5)}°</div>
            <div>Genauigkeit: ${lastP.accuracy != null ? '±' + lastP.accuracy + 'm' : '--'}</div>
          </div>
        `)
        .addTo(fitnessGpsMarkersLayer);

      // Fit map bounds
      if (latLngs.length > 1) {
        fitnessGpsMap.fitBounds(fitnessGpsPolyline.getBounds(), { padding: [35, 35], maxZoom: 16 });
      } else {
        fitnessGpsMap.setView([lastP.lat, lastP.lon], 15);
      }
      setTimeout(() => {
        if (fitnessGpsMap) fitnessGpsMap.invalidateSize();
      }, 200);
    } catch (e) {
      console.warn('loadFitnessLocationTrack error:', e);
    }
  }
  window.loadFitnessLocationTrack = loadFitnessLocationTrack;

  // --- LCARS FITNESS & BIOMETRIE TELEMETRIE ---
  let fitnessHeartRateChartInstance = null;
  let fitnessSleepTrendChartInstance = null;
  let fitnessPulseTrendChartInstance = null;
  let fitnessStepsTrendChartInstance = null;
  let currentFitnessPeriod = '7d';

  function setFitnessPeriod(period) {
    currentFitnessPeriod = period;
    const btn7d = document.getElementById('btnFitnessPeriod7d');
    const btn4w = document.getElementById('btnFitnessPeriod4w');
    const btn3m = document.getElementById('btnFitnessPeriod3m');

    if (btn7d && btn4w && btn3m) {
      btn7d.style.background = period === '7d' ? 'var(--c-gold)' : 'transparent';
      btn7d.style.color = period === '7d' ? '#000' : '#aaa';
      btn4w.style.background = period === '4w' ? 'var(--c-gold)' : 'transparent';
      btn4w.style.color = period === '4w' ? '#000' : '#aaa';
      btn3m.style.background = period === '3m' ? 'var(--c-gold)' : 'transparent';
      btn3m.style.color = period === '3m' ? '#000' : '#aaa';
    }

    loadFitnessTrends(period);
  }

  async function loadFitnessTrends(period) {
    try {
      const resp = await fetch(`/api/fitness/trends?period=${period || currentFitnessPeriod}`);
      if (resp.ok) {
        const data = await resp.json();
        renderFitnessTrends(data);
      }
    } catch (e) {
      console.error('Fehler beim Laden der Fitness-Trends:', e);
    }
  }

  function renderFitnessTrends(data) {
    if (!data || !data.records) return;
    const records = data.records;
    const labels = records.map(r => {
      const parts = (r.day || '').split('-');
      return parts.length === 3 ? `${parts[2]}.${parts[1]}.` : (r.day || '');
    });

    const sleepHours = records.map(r => r.sleep_minutes ? +(r.sleep_minutes / 60).toFixed(1) : 0);
    const pulseAvg = records.map(r => r.avg_heart_rate != null ? Math.round(r.avg_heart_rate) : null);
    const pulseMin = records.map(r => r.min_heart_rate != null ? Math.round(r.min_heart_rate) : null);
    const pulseMax = records.map(r => r.max_heart_rate != null ? Math.round(r.max_heart_rate) : null);
    const stepsData = records.map(r => r.steps || 0);

    // Summary texts
    const avgSleepEl = document.getElementById('fitnessSleepTrendAvg');
    if (avgSleepEl && data.summary) avgSleepEl.textContent = `Ø ${data.summary.avg_sleep_str}`;
    const avgPulseEl = document.getElementById('fitnessPulseTrendAvg');
    if (avgPulseEl && data.summary && data.summary.avg_heart_rate) {
      avgPulseEl.textContent = `Ø ${Math.round(data.summary.avg_heart_rate)} BPM`;
    }
    const avgStepsEl = document.getElementById('fitnessStepsTrendAvg');
    if (avgStepsEl && data.summary) {
      avgStepsEl.textContent = `Ø ${(data.summary.avg_steps || 0).toLocaleString('de-DE')}`;
    }

    // 1. Sleep Chart
    const sleepCanvas = document.getElementById('fitnessSleepTrendChart');
    if (sleepCanvas && typeof Chart !== 'undefined') {
      if (fitnessSleepTrendChartInstance) {
        fitnessSleepTrendChartInstance.data.labels = labels;
        fitnessSleepTrendChartInstance.data.datasets[0].data = sleepHours;
        fitnessSleepTrendChartInstance.update('none');
      } else {
        fitnessSleepTrendChartInstance = new Chart(sleepCanvas, {
          type: 'line',
          data: {
            labels: labels,
            datasets: [{
              label: 'Schlaf (h)',
              data: sleepHours,
              borderColor: '#88aaff',
              backgroundColor: 'rgba(136, 170, 255, 0.2)',
              borderWidth: 2,
              pointRadius: records.length > 30 ? 1 : 3,
              fill: true,
              tension: 0.3
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: { display: false },
              tooltip: {
                callbacks: {
                  label: ctx => `Schlafdauer: ${ctx.parsed.y} Stunden`
                }
              }
            },
            scales: {
              x: { grid: { color: 'rgba(255, 255, 255, 0.05)' }, ticks: { color: '#888', maxTicksLimit: 10 } },
              y: { suggestedMin: 0, suggestedMax: 10, grid: { color: 'rgba(255, 255, 255, 0.08)' }, ticks: { color: '#88aaff' } }
            }
          }
        });
      }
    }

    // 2. Pulse Chart
    const pulseCanvas = document.getElementById('fitnessPulseTrendChart');
    if (pulseCanvas && typeof Chart !== 'undefined') {
      if (fitnessPulseTrendChartInstance) {
        fitnessPulseTrendChartInstance.data.labels = labels;
        fitnessPulseTrendChartInstance.data.datasets[0].data = pulseAvg;
        fitnessPulseTrendChartInstance.data.datasets[1].data = pulseMin;
        fitnessPulseTrendChartInstance.data.datasets[2].data = pulseMax;
        fitnessPulseTrendChartInstance.update('none');
      } else {
        fitnessPulseTrendChartInstance = new Chart(pulseCanvas, {
          type: 'line',
          data: {
            labels: labels,
            datasets: [
              {
                label: 'Schnitt',
                data: pulseAvg,
                borderColor: '#ff6688',
                backgroundColor: 'rgba(255, 102, 136, 0.15)',
                borderWidth: 2,
                pointRadius: records.length > 30 ? 1 : 3,
                tension: 0.2
              },
              {
                label: 'Min',
                data: pulseMin,
                borderColor: '#44aaff',
                borderDash: [4, 4],
                borderWidth: 1.5,
                pointRadius: 0,
                tension: 0.2
              },
              {
                label: 'Max',
                data: pulseMax,
                borderColor: '#ff4444',
                borderDash: [4, 4],
                borderWidth: 1.5,
                pointRadius: 0,
                tension: 0.2
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: { display: true, labels: { color: '#aaa', boxWidth: 12 } }
            },
            scales: {
              x: { grid: { color: 'rgba(255, 255, 255, 0.05)' }, ticks: { color: '#888', maxTicksLimit: 10 } },
              y: { suggestedMin: 45, suggestedMax: 120, grid: { color: 'rgba(255, 255, 255, 0.08)' }, ticks: { color: '#ff88aa' } }
            }
          }
        });
      }
    }

    // 3. Steps Chart
    const stepsCanvas = document.getElementById('fitnessStepsTrendChart');
    if (stepsCanvas && typeof Chart !== 'undefined') {
      if (fitnessStepsTrendChartInstance) {
        fitnessStepsTrendChartInstance.data.labels = labels;
        fitnessStepsTrendChartInstance.data.datasets[0].data = stepsData;
        fitnessStepsTrendChartInstance.update('none');
      } else {
        fitnessStepsTrendChartInstance = new Chart(stepsCanvas, {
          type: 'bar',
          data: {
            labels: labels,
            datasets: [{
              label: 'Schritte',
              data: stepsData,
              backgroundColor: 'rgba(255, 170, 0, 0.65)',
              borderColor: 'var(--c-gold)',
              borderWidth: 1
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: { display: false },
              tooltip: {
                callbacks: {
                  label: ctx => `Schritte: ${(ctx.parsed.y || 0).toLocaleString('de-DE')}`
                }
              }
            },
            scales: {
              x: { grid: { color: 'rgba(255, 255, 255, 0.05)' }, ticks: { color: '#888', maxTicksLimit: 10 } },
              y: { suggestedMin: 0, grid: { color: 'rgba(255, 255, 255, 0.08)' }, ticks: { color: 'var(--c-gold)' } }
            }
          }
        });
      }
    }
  }

  function renderFitnessHeartRateChart(hrHistory) {
    const canvas = document.getElementById('fitnessHeartRateChart');
    if (!canvas || typeof Chart === 'undefined') return;

    const countEl = document.getElementById('fitnessChartPointCount');
    if (countEl) countEl.textContent = `${(hrHistory || []).length} DATENPUNKTE`;

    if (!hrHistory || hrHistory.length === 0) {
      if (fitnessHeartRateChartInstance) {
        fitnessHeartRateChartInstance.destroy();
        fitnessHeartRateChartInstance = null;
      }
      return;
    }

    const labels = hrHistory.map(h => h.time_str || '');
    const dataPoints = hrHistory.map(h => h.bpm);

    if (fitnessHeartRateChartInstance) {
      fitnessHeartRateChartInstance.data.labels = labels;
      fitnessHeartRateChartInstance.data.datasets[0].data = dataPoints;
      fitnessHeartRateChartInstance.update('none');
      return;
    }

    fitnessHeartRateChartInstance = new Chart(canvas, {
      type: 'line',
      data: {
        labels: labels,
        datasets: [{
          label: 'Puls (BPM)',
          data: dataPoints,
          borderColor: '#ff4466',
          backgroundColor: 'rgba(255, 68, 102, 0.15)',
          borderWidth: 2,
          pointRadius: hrHistory.length > 30 ? 1 : 3,
          pointHoverRadius: 5,
          pointBackgroundColor: '#ff88aa',
          fill: true,
          tension: 0.25
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 300 },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: 'rgba(15, 5, 10, 0.95)',
            titleColor: '#ff88aa',
            bodyColor: '#ffffff',
            borderColor: '#ff4466',
            borderWidth: 1,
            callbacks: {
              label: ctx => `Puls: ${ctx.parsed.y} BPM`
            }
          }
        },
        scales: {
          x: {
            grid: { color: 'rgba(255, 255, 255, 0.05)' },
            ticks: {
              color: '#888888',
              font: { family: 'Share Tech Mono', size: 10 },
              maxTicksLimit: 12
            }
          },
          y: {
            suggestedMin: 45,
            suggestedMax: 120,
            grid: { color: 'rgba(255, 255, 255, 0.08)' },
            ticks: {
              color: '#ff88aa',
              font: { family: 'Share Tech Mono', size: 11 }
            }
          }
        }
      }
    });
  }

  async function loadFitnessData() {
    try {
      const resp = await fetch('/api/fitness/summary');
      if (resp.ok) {
        const data = await resp.json();
        updateFitnessUI(data);
      }
      loadFitnessTrends(currentFitnessPeriod);
      loadFitnessLocationTrack(currentFitnessMapRange);
    } catch (e) {
      console.error('Fehler beim Laden der Fitnessdaten:', e);
    }
  }

  function updateFitnessUI(data) {
    if (!data) return;
    const today = data.today || {};
    const sleepDetails = data.sleep_details || {};

    // Schlaf Detail Panel (Letzte Nacht)
    const sDurDetail = document.getElementById('fitnessSleepDurationDetail');
    if (sDurDetail) sDurDetail.textContent = sleepDetails.duration_str || '--';
    const sScoreDetail = document.getElementById('fitnessSleepScoreDetail');
    if (sScoreDetail) {
      sScoreDetail.textContent = sleepDetails.sleep_score != null ? `Score: ${sleepDetails.sleep_score} / 100` : 'Score: -- / 100';
    }
    const sBedtime = document.getElementById('fitnessSleepBedtime');
    if (sBedtime) sBedtime.textContent = sleepDetails.bedtime || '--:--';
    const sWakeup = document.getElementById('fitnessSleepWakeuptime');
    if (sWakeup) sWakeup.textContent = sleepDetails.wakeuptime || '--:--';
    const sQualityText = document.getElementById('fitnessSleepQualityText');
    if (sQualityText) sQualityText.textContent = sleepDetails.sleep_quality || 'OPTIMAL';
    const sQualityBadge = document.getElementById('fitnessSleepQualityBadge');
    if (sQualityBadge) sQualityBadge.textContent = `QUALITÄT: ${sleepDetails.sleep_quality || '--'}`;
    const stepsEl = document.getElementById('fitnessCardSteps');
    if (stepsEl) stepsEl.textContent = (today.steps || 0).toLocaleString('de-DE');

    const bpmEl = document.getElementById('fitnessCardHeart');
    if (bpmEl) {
      if (today.avg_heart_rate) {
        bpmEl.innerHTML = `${Math.round(today.avg_heart_rate)} <span style="font-size:1.1rem;">BPM</span>`;
      } else {
        bpmEl.innerHTML = `-- <span style="font-size:1.1rem;">BPM</span>`;
      }
    }

    const rangeEl = document.getElementById('fitnessCardHeartRange');
    if (rangeEl && today.min_heart_rate && today.max_heart_rate) {
      rangeEl.textContent = `Min: ${Math.round(today.min_heart_rate)} / Max: ${Math.round(today.max_heart_rate)} BPM`;
    }

    const calEl = document.getElementById('fitnessCardCalories');
    if (calEl) {
      if (today.calories_burned) {
        calEl.innerHTML = `${Math.round(today.calories_burned)} <span style="font-size:1.1rem;">KCAL</span>`;
      } else {
        calEl.innerHTML = `-- <span style="font-size:1.1rem;">KCAL</span>`;
      }
    }

    const sleepEl = document.getElementById('fitnessCardSleep');
    if (sleepEl) {
      if (today.sleep_minutes) {
        const h = Math.floor(today.sleep_minutes / 60);
        const m = today.sleep_minutes % 60;
        sleepEl.textContent = `${h}h ${m}m`;
      } else {
        sleepEl.textContent = `--`;
      }
    }

    // Personal overview card badges
    const pSteps = document.getElementById('personalFitnessSteps');
    if (pSteps) pSteps.textContent = (today.steps || 0).toLocaleString('de-DE');
    const pBpm = document.getElementById('personalFitnessBpm');
    if (pBpm) {
      pBpm.textContent = today.avg_heart_rate ? `${Math.round(today.avg_heart_rate)} bpm` : '-- bpm';
    }

    // Live Telemetry Integration
    const live = data.live || {};
    const liveBpm = live.heart_rate;
    const traffic = live.traffic_light || {};

    // 1. Personal Overview Telemetry Card
    const pLiveBpm = document.getElementById('personalLiveBpm');
    if (pLiveBpm) {
      pLiveBpm.textContent = liveBpm ? `${Math.round(liveBpm)} BPM` : '-- BPM';
    }
    const pTrafficBadge = document.getElementById('personalHeartRateTrafficBadge');
    if (pTrafficBadge) {
      pTrafficBadge.textContent = traffic.label || 'OPTIMAL';
      pTrafficBadge.style.background = traffic.color || '#44dd88';
      pTrafficBadge.style.color = (traffic.status === 'yellow' || traffic.status === 'green') ? '#000' : '#fff';
    }
    const pLocation = document.getElementById('personalLiveLocation');
    if (pLocation) {
      pLocation.textContent = live.location?.label || '--';
    }
    const pBattery = document.getElementById('personalLiveBattery');
    if (pBattery) {
      pBattery.textContent = live.battery_level != null ? `${live.battery_level} %` : '-- %';
    }
    const pBand = document.getElementById('personalLiveBandStatus');
    if (pBand) {
      pBand.textContent = live.band_connected ? 'VERBUNDEN' : 'GETRENNT';
      pBand.style.color = live.band_connected ? '#44dd88' : '#ff4444';
    }

    // 2. Fitness Section Live Pulse & Traffic Light
    const fLivePulse = document.getElementById('fitnessLivePulseValue');
    if (fLivePulse) {
      fLivePulse.textContent = liveBpm ? Math.round(liveBpm) : '--';
    }
    const fRestingPulse = document.getElementById('fitnessRestingPulseValue');
    if (fRestingPulse) {
      fRestingPulse.textContent = live.resting_heart_rate ? Math.round(live.resting_heart_rate) : '--';
    }
    const fBandInfo = document.getElementById('fitnessLiveBandInfo');
    if (fBandInfo) {
      fBandInfo.textContent = `MI BAND: ${live.band_connected ? (live.band_name || 'VERBUNDEN') : 'GETRENNT'}`;
    }
    const fBatteryInfo = document.getElementById('fitnessLiveBatteryInfo');
    if (fBatteryInfo) {
      fBatteryInfo.textContent = `AKKU: ${live.battery_level != null ? live.battery_level + '%' : '--%'}`;
    }
    const fTrafficText = document.getElementById('fitnessTrafficStatusText');
    if (fTrafficText) {
      fTrafficText.textContent = traffic.label || 'OPTIMAL';
      fTrafficText.style.color = traffic.color || '#44dd88';
    }

    // Update 3 Traffic Lamps
    const lampGreen = document.getElementById('trafficLightGreen');
    const lampYellow = document.getElementById('trafficLightYellow');
    const lampRed = document.getElementById('trafficLightRed');
    if (lampGreen && lampYellow && lampRed) {
      const status = traffic.status || 'unknown';
      lampGreen.style.opacity = (status === 'green' || status === 'blue') ? '1.0' : '0.25';
      lampGreen.style.boxShadow = (status === 'green' || status === 'blue') ? '0 0 10px #44dd88' : 'none';

      lampYellow.style.opacity = status === 'yellow' ? '1.0' : '0.25';
      lampYellow.style.boxShadow = status === 'yellow' ? '0 0 10px #ffcc00' : 'none';

      lampRed.style.opacity = status === 'red' ? '1.0' : '0.25';
      lampRed.style.boxShadow = status === 'red' ? '0 0 10px #ff4444' : 'none';
    }

    // 3. Render 24h Heart Rate Chart
    renderFitnessHeartRateChart(live.heart_rate_history || []);

    // 4. Render Location & Movement History Table
    const locHistory = live.location_history || [];
    const locCountEl = document.getElementById('fitnessLocationCount');
    if (locCountEl) locCountEl.textContent = `${locHistory.length} POSITIONEN`;
    const locTbody = document.getElementById('fitnessLocationTableBody');
    if (locTbody) {
      if (locHistory.length === 0) {
        locTbody.innerHTML = '<tr><td colspan="5" style="padding:1.5rem; text-align:center; color:#777;">Keine GPS-Standortdaten in den letzten 24h erfasst.</td></tr>';
      } else {
        locTbody.innerHTML = locHistory.map(row => {
          const latLon = (row.latitude != null && row.longitude != null)
            ? `${row.latitude.toFixed(4)}°, ${row.longitude.toFixed(4)}°`
            : '--';
          const acc = row.accuracy != null ? `±${Math.round(row.accuracy)}m` : '--';
          const stBadge = row.state === 'home'
            ? '<span style="color:#44dd88; font-weight:700;">ZUHAUSE</span>'
            : '<span style="color:var(--c-blue); font-weight:700;">UNTERWEGS</span>';
          return `
            <tr style="border-bottom:1px solid rgba(255,255,255,0.06);">
              <td style="padding:0.6rem; color:#aaa;">${row.time_str || '--'}</td>
              <td style="padding:0.6rem;">${stBadge}</td>
              <td style="padding:0.6rem; color:var(--c-gold); font-weight:700;">${row.label || row.state}</td>
              <td style="padding:0.6rem; color:#88ccff;">${latLon}</td>
              <td style="padding:0.6rem; color:#888;">${acc}</td>
            </tr>
          `;
        }).join('');
      }
    }

    // Render history table
    const history = data.history || [];
    const countEl = document.getElementById('fitnessHistoryCount');
    if (countEl) countEl.textContent = `${history.length} EINTRÄGE`;

    const tbody = document.getElementById('fitnessHistoryTableBody');
    if (tbody) {
      if (history.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" style="padding:1.5rem; text-align:center; color:#777;">Keine historischen Aufzeichnungen vorhanden.</td></tr>';
      } else {
        tbody.innerHTML = history.map(row => {
          const sMin = row.sleep_minutes ? `${Math.floor(row.sleep_minutes / 60)}h ${row.sleep_minutes % 60}m` : '--';
          const hrAvg = row.avg_heart_rate ? `${Math.round(row.avg_heart_rate)} bpm` : '--';
          const hrRange = (row.min_heart_rate && row.max_heart_rate) ? `${Math.round(row.min_heart_rate)} - ${Math.round(row.max_heart_rate)}` : '--';
          const cal = row.calories_burned ? `${Math.round(row.calories_burned)} kcal` : '--';
          return `
            <tr style="border-bottom:1px solid rgba(255,255,255,0.06);">
              <td style="padding:0.6rem; color:var(--c-gold); font-weight:700;">${row.day}</td>
              <td style="padding:0.6rem; font-weight:700;">${(row.steps || 0).toLocaleString('de-DE')}</td>
              <td style="padding:0.6rem; color:#ff6688;">${hrAvg}</td>
              <td style="padding:0.6rem; color:#888;">${hrRange}</td>
              <td style="padding:0.6rem; color:var(--c-butterscotch);">${cal}</td>
              <td style="padding:0.6rem; color:#88aaff;">${sMin}</td>
              <td style="padding:0.6rem;"><span style="color:#44dd88; font-size:0.75rem;">ERFASST</span></td>
            </tr>
          `;
        }).join('');
      }
    }

    // LCARS GPS Standort- & Pfad-Telemetrie
    loadFitnessLocationTrack(currentFitnessMapRange);
  }

  async function triggerFitnessSync() {
    const btn = document.getElementById('btnFitnessManualSync');
    if (btn) btn.textContent = '⟳ SYNCHRONISIERE...';
    try {
      const resp = await fetch('/api/fitness/sync', { method: 'POST' });
      const res = await resp.json();
      if (res.success) {
        if (typeof playLcarsAcknowledge === 'function') playLcarsAcknowledge();
        await loadFitnessData();
      } else {
        alert('Sync-Fehler: ' + (res.error || 'Unbekannt'));
      }
    } catch (e) {
      alert('Netzwerkfehler beim Fitness-Sync');
    } finally {
      if (btn) btn.textContent = '⟳ JETZT SYNCHRONISIEREN';
    }
  }

  function updatePulsecastStatusBadge() {
    const badge = document.getElementById('pulsecastOnlineBadge');
    if (!badge) return;
    if (pulsecastIsOnline) {
      badge.textContent = 'ONLINE // PORT 3000';
      badge.style.backgroundColor = '#44dd88';
      badge.style.color = '#000000';
    } else {
      badge.textContent = 'SUBRAUM-RELAY OFFLINE';
      badge.style.backgroundColor = 'var(--c-red)';
      badge.style.color = '#ffffff';
    }
  }

  async function initPulsecastSection() {
    const isLocked = isCategoryLocked('pulsecast');
    const gateView = document.getElementById('pulsecastGateView');
    const offlineNotice = document.getElementById('pulsecastOfflineNotice');
    const activeContent = document.getElementById('pulsecastActiveContent');

    if (isLocked) {
      if (gateView) gateView.style.display = 'block';
      if (offlineNotice) offlineNotice.style.display = 'none';
      if (activeContent) activeContent.style.display = 'none';
      stopPulsecastPolling();
      return;
    }

    if (gateView) gateView.style.display = 'none';

    await checkPulsecastStatus();
    if (!pulsecastIsOnline) {
      if (offlineNotice) offlineNotice.style.display = 'block';
      if (activeContent) activeContent.style.display = 'none';
      stopPulsecastPolling();
      return;
    }

    if (offlineNotice) offlineNotice.style.display = 'none';
    if (activeContent) activeContent.style.display = 'block';

    loadPulsecastLocalCounts();
    switchPulsecastSubtab(pulsecastActiveSubtab || 'downloads');
  }

  function refreshPulsecastData(force) {
    playLcarsBeep(1200, 1600);
    initPulsecastSection();
  }

  let pulsecastToastTimeout = null;

  function showPulsecastToast(message, isError = false, timeout = 3500) {
    let toast = document.getElementById('pulsecastToast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'pulsecastToast';
      document.body.appendChild(toast);
    }
    toast.style.cssText = 'position:fixed; bottom:24px; right:24px; z-index:10000; padding:0.65rem 1.2rem; font-family:var(--font-family); font-weight:700; font-size:0.9rem; letter-spacing:0.05em; border-radius:4px; box-shadow:0 4px 18px rgba(0,0,0,0.7); text-transform:uppercase; transition:opacity 0.25s ease; background:' + (isError ? 'var(--c-red)' : 'var(--c-butterscotch)') + '; color:#000; display:block; opacity:1;';
    toast.textContent = message;
    if (pulsecastToastTimeout) clearTimeout(pulsecastToastTimeout);
    pulsecastToastTimeout = setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => { toast.style.display = 'none'; }, 250);
    }, timeout);
  }

  async function triggerPulsecastSync() {
    playLcarsBeep(1200, 1600);
    const btn = document.getElementById('pulsecastSyncBtn');
    const spinner = document.getElementById('pulsecastSyncSpinner');

    if (btn) {
      btn.disabled = true;
      btn.style.opacity = '0.6';
    }
    if (spinner) spinner.style.display = 'inline-block';

    showPulsecastToast('Sync gestartet...');

    try {
      const resp = await fetch('/api/pulsecast/sync', {
        method: 'POST',
        headers: getPulsecastHeaders(),
        body: JSON.stringify({ xtreamSyncIntervalHours: 1 })
      });

      if (!resp.ok) {
        let errMsg = 'Sync fehlgeschlagen';
        try {
          const errData = await resp.json();
          if (errData && errData.error) errMsg = errData.error;
        } catch (_) {}
        showPulsecastToast(`Fehler: ${errMsg}`, true);
        return;
      }

      if (typeof loadPulsecastCatalog === 'function') {
        await loadPulsecastCatalog(pulsecastCatalogPage || 1);
      }
      if (typeof loadPulsecastLocalCounts === 'function') {
        loadPulsecastLocalCounts();
      }
      if (pulsecastActiveSubtab === 'local' && typeof loadPulsecastLocal === 'function') {
        loadPulsecastLocal(pulsecastLocalPage || 1);
      }
    } catch (e) {
      console.error('PulseCast sync error:', e);
      showPulsecastToast('Netzwerkfehler beim Sync', true);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.style.opacity = '1';
      }
      if (spinner) spinner.style.display = 'none';
    }
  }

  function openPulsecastNewReleasesTab() {
    switchPulsecastSubtab('catalog');
    setPulsecastCatalogCategory('Neu');
  }

  async function playInVlc(urlOrFilename, displayTitle) {
    if (!urlOrFilename) return;
    playLcarsBeep(1200, 1600);
    const cleanTitle = displayTitle || 'stream';
    const isServerLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname) && !navigator.userAgent.includes('Macintosh') && !navigator.userAgent.includes('iPhone') && !navigator.userAgent.includes('iPad');

    // 1. Serverseitig VLC starten nur wenn Browser direkt auf dem Homeserver-Desktop läuft
    if (isServerLocal) {
      try {
        const resp = await fetch('/api/pulsecast/open-vlc', {
          method: 'POST',
          headers: getPulsecastHeaders(),
          body: JSON.stringify({ url: urlOrFilename, title: cleanTitle })
        });
        const data = await resp.json().catch(() => ({}));
        if (data && data.launched) {
          showPulsecastToast(`VLC GESTARTET: ${cleanTitle}`);
          return;
        }
      } catch (e) {
        console.warn('Lokaler VLC Start fehlgeschlagen, nutze M3U Fallback:', e);
      }
    }

    // 2. Client-Streaming (Mac / Remote): .m3u generieren & vlc:// URL anstoßen
    let streamUrl = urlOrFilename;
    const code = sessionStorage.getItem('lcars_auth_code') || (typeof currentAuthCode !== 'undefined' ? currentAuthCode : '');
    if (!urlOrFilename.startsWith('http://') && !urlOrFilename.startsWith('https://')) {
      const cleanFn = urlOrFilename.replace(/^[/]+/, '');
      streamUrl = `${window.location.origin}/api/pulsecast/media/stream/${encodeURI(cleanFn)}${code ? `?code=${encodeURIComponent(code)}` : ''}`;
    }

    const safeTitle = cleanTitle.replace(/[^\w.-]+/g, '_') || 'stream';
    const m3u = `#EXTM3U\n#EXTINF:-1 tvg-name="${cleanTitle}",${cleanTitle}\n${streamUrl}\n`;
    const blob = new Blob([m3u], { type: 'application/x-mpegurl' });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = `${safeTitle}.m3u`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(blobUrl);

    setTimeout(() => {
      window.location.href = `vlc://${streamUrl}`;
    }, 350);

    showPulsecastToast(`IN VLC GEÖFFNET: ${cleanTitle}`);
  }

  function switchPulsecastSubtab(subtab) {
    playLcarsBeep(1100, 1400);
    pulsecastActiveSubtab = subtab;

    document.querySelectorAll('[id^="pulsecast-tab-btn-"]').forEach(btn => btn.classList.remove('active'));
    const activeBtn = document.getElementById('pulsecast-tab-btn-' + subtab);
    if (activeBtn) activeBtn.classList.add('active');

    document.querySelectorAll('.pulsecast-subview').forEach(view => view.style.display = 'none');
    const activeView = document.getElementById('pulsecast-subview-' + subtab);
    if (activeView) activeView.style.display = 'block';

    if (subtab === 'downloads') {
      loadPulsecastDownloads();
      startPulsecastPolling();
    } else {
      stopPulsecastPolling();
    }

    if (subtab === 'local') {
      loadPulsecastLocal(pulsecastLocalPage);
    }

    if (subtab === 'catalog') {
      loadPulsecastCatalog(pulsecastCatalogPage);
    }

    if (subtab === 'xdcc') {
      const inp = document.getElementById('pulsecastXdccInput');
      if (inp) inp.focus();
    }
  }

  function startPulsecastPolling() {
    stopPulsecastPolling();
    pulsecastPollTimer = setInterval(() => {
      if (currentCategory === 'pulsecast' && pulsecastActiveSubtab === 'downloads' && pulsecastIsOnline) {
        loadPulsecastDownloads(true);
      }
    }, 2500);
  }

  function stopPulsecastPolling() {
    if (pulsecastPollTimer) {
      clearInterval(pulsecastPollTimer);
      pulsecastPollTimer = null;
    }
  }

  function formatBytes(bytes, decimals = 1) {
    if (!bytes || bytes <= 0) return '0 B';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
  }

  function formatEta(seconds) {
    if (!seconds || seconds <= 0 || !isFinite(seconds)) return '--';
    const s = Math.round(seconds);
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    if (h > 0) return `${h}h ${m % 60}m`;
    if (m > 0) return `${m}m ${s % 60}s`;
    return `${s}s`;
  }

  async function loadPulsecastDownloads(isPoll = false) {
    try {
      const resp = await fetch('/api/pulsecast/downloads', {
        headers: getPulsecastHeaders()
      });
      if (resp.status === 403) {
        initPulsecastSection();
        return;
      }
      if (!resp.ok) {
        if (resp.status === 503) {
          pulsecastIsOnline = false;
          initPulsecastSection();
        }
        return;
      }
      const downloads = await resp.json();
      pulsecastDownloadsCache = Array.isArray(downloads) ? downloads : [];
      renderPulsecastDownloads(pulsecastDownloadsCache);
    } catch (e) {
      console.warn('Fehler beim Laden der PulseCast Downloads:', e);
    }
  }

  function renderPulsecastDownloads(list) {
    const container = document.getElementById('pulsecastDownloadsList');
    const emptyEl = document.getElementById('pulsecastDownloadsEmpty');
    const badgeEl = document.getElementById('pulsecastDownloadsCountBadge');
    const summaryEl = document.getElementById('pulsecastQueueSummary');
    const speedBadge = document.getElementById('pulsecastActiveSpeedBadge');

    let totalSpeed = 0;
    let activeCount = 0;

    list.forEach(d => {
      if (d.status === 'downloading' || d.status === 'dcc_downloading') {
        activeCount++;
        totalSpeed += (d.speed || 0);
      }
    });

    if (badgeEl) badgeEl.textContent = String(list.length);
    if (summaryEl) summaryEl.textContent = `${activeCount} AKTIV // ${list.length} GESAMT`;
    if (speedBadge) {
      const mbps = (totalSpeed / (1024 * 1024)).toFixed(2);
      speedBadge.textContent = `${mbps} MB/s`;
      speedBadge.style.color = (totalSpeed > 0) ? '#44dd88' : 'var(--c-butterscotch)';
    }

    if (!container) return;

    if (!list || list.length === 0) {
      container.innerHTML = '';
      if (emptyEl) emptyEl.style.display = 'block';
      return;
    }

    if (emptyEl) emptyEl.style.display = 'none';

    let html = '';
    list.forEach(item => {
      const id = item.id || '';
      const filename = item.filename || item.offeredFilename || 'Unbekannte Datei';
      const expectedSize = item.expectedSize || 0;
      const bytesReceived = item.bytesReceived || 0;
      const pct = (expectedSize > 0) ? Math.min(100, (bytesReceived / expectedSize * 100)).toFixed(1) : 0;
      const speedMb = ((item.speed || 0) / (1024 * 1024)).toFixed(2);
      const etaStr = formatEta(item.eta);
      const status = item.status || 'unknown';

      let statusBadge = '';
      let actionButtons = '';

      if (status === 'downloading' || status === 'dcc_downloading') {
        statusBadge = '<span class="badge-status" style="background:#44dd88; color:#000;">LÄUFT</span>';
        actionButtons = `
          <button type="button" class="left-action-btn" onclick="pausePulsecastDownload('${encodeURIComponent(id)}')" style="padding:0.3rem 0.75rem; font-size:0.78rem; border-color:var(--c-gold); color:var(--c-gold);" title="Pausieren">
            ⏸ PAUSE
          </button>
          <button type="button" class="left-action-btn" onclick="cancelPulsecastDownload('${encodeURIComponent(id)}')" style="padding:0.3rem 0.75rem; font-size:0.78rem; border-color:var(--c-red); color:var(--c-red);" title="Abbrechen">
            ✕ ABBRECHEN
          </button>
        `;
      } else if (status === 'paused') {
        statusBadge = '<span class="badge-status" style="background:var(--c-gold); color:#000;">PAUSIERT</span>';
        actionButtons = `
          <button type="button" class="left-action-btn" onclick="resumePulsecastDownload('${encodeURIComponent(id)}')" style="padding:0.3rem 0.75rem; font-size:0.78rem; border-color:#44dd88; color:#44dd88;" title="Fortsetzen">
            ▶ WEITER
          </button>
          <button type="button" class="left-action-btn" onclick="cancelPulsecastDownload('${encodeURIComponent(id)}')" style="padding:0.3rem 0.75rem; font-size:0.78rem; border-color:var(--c-red); color:var(--c-red);" title="Abbrechen">
            ✕ ABBRECHEN
          </button>
        `;
      } else if (status === 'queued' || status === 'connecting') {
        statusBadge = '<span class="badge-status" style="background:var(--c-blue); color:#000;">WARTESCHLANGE</span>';
        actionButtons = `
          <button type="button" class="left-action-btn" onclick="cancelPulsecastDownload('${encodeURIComponent(id)}')" style="padding:0.3rem 0.75rem; font-size:0.78rem; border-color:var(--c-red); color:var(--c-red);" title="Aus Warteschlange entfernen">
            ✕ ABBRECHEN
          </button>
        `;
      } else if (status === 'completed') {
        statusBadge = '<span class="badge-status" style="background:var(--c-secondary); color:#000;">FERTIG</span>';
        actionButtons = `
          <button type="button" class="left-action-btn" onclick="openPulsecastPlayerModal('${escapeJsString(filename)}', '${escapeJsString(filename)}')" style="padding:0.3rem 0.75rem; font-size:0.78rem; border-color:var(--c-butterscotch); color:var(--c-butterscotch); font-weight:700;" title="Im lokalen Media Player öffnen">
            ▶ IN PLAYER ÖFFNEN
          </button>
          <button type="button" class="left-action-btn" onclick="deletePulsecastDownload('${encodeURIComponent(id)}')" style="padding:0.3rem 0.75rem; font-size:0.78rem; border-color:#888; color:#aaa;" title="Aus Liste entfernen">
            🗑 ENTFERNEN
          </button>
        `;
      } else {
        statusBadge = `<span class="badge-status" style="background:var(--c-red); color:#fff;">${escapeHtml(status.toUpperCase())}</span>`;
        actionButtons = `
          <button type="button" class="left-action-btn" onclick="deletePulsecastDownload('${encodeURIComponent(id)}')" style="padding:0.3rem 0.75rem; font-size:0.78rem; border-color:#888; color:#aaa;" title="Entfernen">
            🗑 ENTFERNEN
          </button>
        `;
      }

      const icon = filename.match(/\\.(mkv|mp4|avi|webm)$/i) ? '🎬' : '📦';

      html += `
        <div style="background:rgba(0,0,0,0.4); border:1px solid rgba(255,255,255,0.08); border-radius:6px; padding:0.85rem; border-left:4px solid var(--c-butterscotch);">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.4rem;">
            <div style="display:flex; align-items:center; gap:0.5rem; min-width:0; flex:1;">
              <span style="font-size:1.15rem; flex-shrink:0;">${icon}</span>
              <span style="font-family:var(--font-family); font-weight:700; font-size:0.95rem; color:#fff; word-break:break-all;" title="${escapeHtml(filename)}">
                ${escapeHtml(filename)}
              </span>
            </div>
            <div style="display:flex; align-items:center; gap:0.5rem;">
              ${statusBadge}
              ${actionButtons}
            </div>
          </div>

          <!-- LCARS Progress Bar -->
          <div class="pulsecast-progress-container">
            <div class="pulsecast-progress-fill" style="width:${pct}%;"></div>
          </div>

          <!-- Progress Details -->
          <div style="display:flex; justify-content:space-between; align-items:center; font-family:var(--mono-family); font-size:0.8rem; color:#aaa; flex-wrap:wrap; gap:0.4rem; margin-top:0.35rem;">
            <span>${pct}% // ${formatBytes(bytesReceived)} von ${formatBytes(expectedSize)}</span>
            <div style="display:flex; gap:0.8rem; align-items:center;">
              ${(status === 'downloading' || status === 'dcc_downloading') ? `<span style="color:#44dd88;">⚡ ${speedMb} MB/s</span><span style="color:var(--c-gold);">⏳ ${etaStr}</span>` : ''}
              ${item.server ? `<span style="color:#666;">[${escapeHtml(item.server)}]</span>` : ''}
            </div>
          </div>
        </div>
      `;
    });

    container.innerHTML = html;
  }

  async function pausePulsecastDownload(encodedId) {
    playLcarsBeep(900, 1100);
    try {
      await fetch(`/api/pulsecast/download/${encodedId}/pause`, {
        method: 'POST',
        headers: getPulsecastHeaders()
      });
      loadPulsecastDownloads();
    } catch (e) {
      console.warn('Fehler bei Pause:', e);
    }
  }

  async function resumePulsecastDownload(encodedId) {
    playLcarsBeep(1100, 1400);
    try {
      await fetch(`/api/pulsecast/download/${encodedId}/resume`, {
        method: 'POST',
        headers: getPulsecastHeaders()
      });
      loadPulsecastDownloads();
    } catch (e) {
      console.warn('Fehler bei Resume:', e);
    }
  }

  async function cancelPulsecastDownload(encodedId) {
    playLcarsBeep(400, 200);
    try {
      await fetch(`/api/pulsecast/download/${encodedId}/cancel`, {
        method: 'POST',
        headers: getPulsecastHeaders()
      });
      loadPulsecastDownloads();
    } catch (e) {
      console.warn('Fehler bei Cancel:', e);
    }
  }

  async function deletePulsecastDownload(encodedId) {
    playLcarsBeep(500, 300);
    try {
      await fetch(`/api/pulsecast/download/${encodedId}`, {
        method: 'DELETE',
        headers: getPulsecastHeaders()
      });
      loadPulsecastDownloads();
    } catch (e) {
      console.warn('Fehler bei Delete:', e);
    }
  }

  // KATALOG CONTROLLER
  function setPulsecastCatalogCategory(cat) {
    playLcarsBeep(1000, 1300);
    pulsecastCatalogCategory = cat;
    pulsecastCatalogSubcategory = 'all';
    pulsecastCatalogPage = 1;

    ['Neu', 'Filme', 'Serien', 'all'].forEach(c => {
      const btn = document.getElementById('cat-pill-' + c);
      if (btn) {
        if (c === cat) {
          btn.classList.add('active');
          if (c === 'Neu') {
            btn.style.background = 'var(--c-gold)';
            btn.style.color = '#000';
          } else if (c === 'Serien') {
            btn.style.background = 'var(--c-secondary)';
            btn.style.color = '#000';
          } else {
            btn.style.background = 'var(--c-primary)';
            btn.style.color = '#000';
          }
          btn.style.fontWeight = '700';
        } else {
          btn.classList.remove('active');
          btn.style.background = 'rgba(0,0,0,0.5)';
          btn.style.color = (c === 'Neu') ? 'var(--c-gold)' : ((c === 'Serien') ? 'var(--c-secondary)' : (c === 'Filme' ? 'var(--c-primary)' : '#aaa'));
          btn.style.fontWeight = 'normal';
        }
      }
    });

    loadPulsecastCatalog(1);
  }

  function onPulsecastSubcatChanged() {
    const sel = document.getElementById('pulsecastSubcatSelect');
    if (sel) {
      pulsecastCatalogSubcategory = sel.value;
      pulsecastCatalogPage = 1;
      loadPulsecastCatalog(1);
    }
  }

  function pulsecastCatalogSearchTrigger() {
    const inp = document.getElementById('pulsecastCatalogSearchInput');
    pulsecastCatalogSearchQuery = inp ? inp.value.trim() : '';
    pulsecastCatalogPage = 1;
    loadPulsecastCatalog(1);
  }

  function pulsecastCatalogSearchClear() {
    const inp = document.getElementById('pulsecastCatalogSearchInput');
    if (inp) inp.value = '';
    pulsecastCatalogSearchQuery = '';
    pulsecastCatalogPage = 1;
    loadPulsecastCatalog(1);
  }

  function pulsecastChangePage(delta) {
    const target = pulsecastCatalogPage + delta;
    if (target >= 1 && target <= pulsecastCatalogTotalPages) {
      playLcarsBeep(1200, 1500);
      loadPulsecastCatalog(target);
    }
  }

  async function loadPulsecastCatalog(page = 1) {
    pulsecastCatalogPage = page;
    const grid = document.getElementById('pulsecastCatalogGrid');
    const loading = document.getElementById('pulsecastCatalogLoading');
    const emptyEl = document.getElementById('pulsecastCatalogEmpty');

    if (loading) loading.style.display = 'block';
    if (grid) grid.style.display = 'none';
    if (emptyEl) emptyEl.style.display = 'none';

    try {
      const params = new URLSearchParams({
        category: pulsecastCatalogCategory,
        subcategory: pulsecastCatalogSubcategory,
        search: pulsecastCatalogSearchQuery,
        page: String(page),
        limit: '40'
      });

      const resp = await fetch(`/api/pulsecast/media-library?${params.toString()}`, {
        headers: getPulsecastHeaders()
      });

      if (loading) loading.style.display = 'none';

      if (resp.status === 403) {
        initPulsecastSection();
        return;
      }

      if (!resp.ok) {
        if (resp.status === 503) {
          pulsecastIsOnline = false;
          initPulsecastSection();
        }
        return;
      }

      const data = await resp.json();
      const items = data.items || [];
      pulsecastCatalogTotalPages = data.totalPages || 1;

      // Update Subcategories dropdown dynamically
      if (Array.isArray(data.availableSubcategories)) {
        updatePulsecastSubcatDropdown(data.availableSubcategories);
      }

      // Update Counts
      if (data.counts) {
        const cNeu = document.getElementById('pulsecastCountNeu');
        const cSubnavNeu = document.getElementById('pulsecastSubnavCountNeu');
        const cFilme = document.getElementById('pulsecastCountFilme');
        const cSerien = document.getElementById('pulsecastCountSerien');
        const cLocal = document.getElementById('pulsecastLocalCountBadge');
        if (cNeu && data.counts.Neu !== undefined) cNeu.textContent = `(${data.counts.Neu})`;
        if (cSubnavNeu && data.counts.Neu !== undefined) cSubnavNeu.textContent = String(data.counts.Neu);
        if (cFilme && data.counts.Filme !== undefined) cFilme.textContent = `(${data.counts.Filme})`;
        if (cSerien && data.counts.Serien !== undefined) cSerien.textContent = `(${data.counts.Serien})`;
        if (cLocal && data.counts.Lokal !== undefined) cLocal.textContent = String(data.counts.Lokal);
      }

      // Update pagination UI
      updatePulsecastPaginationUI(data.currentPage || page, pulsecastCatalogTotalPages, data.totalItems || 0);

      if (items.length === 0) {
        if (grid) grid.style.display = 'none';
        if (emptyEl) emptyEl.style.display = 'block';
      } else {
        if (grid) {
          grid.style.display = 'grid';
          renderPulsecastCatalogGrid(items);
        }
      }
    } catch (e) {
      if (loading) loading.style.display = 'none';
      console.warn('Fehler beim Laden des Katalogs:', e);
    }
  }

  function updatePulsecastSubcatDropdown(subcats) {
    const sel = document.getElementById('pulsecastSubcatSelect');
    if (!sel) return;
    const currentVal = pulsecastCatalogSubcategory;
    let html = '<option value="all">ALLE KATEGORIEN</option>';
    subcats.forEach(sub => {
      if (sub === 'all') return;
      const isSel = (sub === currentVal) ? 'selected' : '';
      html += `<option value="${escapeHtml(sub)}" ${isSel}>${escapeHtml(sub)}</option>`;
    });
    sel.innerHTML = html;
  }

  function updatePulsecastPaginationUI(current, total, totalItems) {
    const indicator = document.getElementById('pulsecastPageIndicator');
    const prevBtn = document.getElementById('pulsecastPrevPageBtn');
    const nextBtn = document.getElementById('pulsecastNextPageBtn');

    if (indicator) {
      indicator.textContent = `SEITE ${current} VON ${total} (${totalItems} EINTRÄGE)`;
    }
    if (prevBtn) prevBtn.disabled = (current <= 1);
    if (nextBtn) nextBtn.disabled = (current >= total);
  }

  function renderPulsecastCatalogGrid(items) {
    const grid = document.getElementById('pulsecastCatalogGrid');
    if (!grid) return;

    let html = '';
    items.forEach(item => {
      const isSeries = !!item.isGroup || item.type === 'series' || item.category === 'Serien' || item.metadata?.type === 'series';
      const title = item.title || item.metadata?.title || item.filename || 'Ohne Titel';
      const year = item.year || item.metadata?.year || '';
      const poster = item.posterUrl || item.coverUrl || item.metadata?.posterUrl || item.metadata?.coverUrl || '';
      const subcat = item.subcategory || item.metadata?.subcategory || item.category || '';
      const seriesId = item.xtreamSeriesId || item.id || '';
      const isLocal = (item.isXtream === false || item.category === 'Lokal' || item.metadata?.category === 'Lokal') && !!item.filename;

      const safeTitle = escapeHtml(title);
      const safePoster = poster ? escapeHtml(poster) : '';
      const safeSubcat = escapeHtml(subcat);

      const isNew = item.mtime && (Date.now() - item.mtime < 7 * 24 * 60 * 60 * 1000);
      let dateBadge = '';
      if (isNew) {
        const daysAgo = Math.floor((Date.now() - item.mtime) / (24 * 60 * 60 * 1000));
        const dayLabel = daysAgo === 0 ? 'HEUTE' : (daysAgo === 1 ? 'GESTERN' : `VOR ${daysAgo} T.`);
        dateBadge = `<span style="position:absolute; top:6px; left:6px; background:var(--c-gold); color:#000; font-family:var(--font-family); font-weight:700; font-size:0.7rem; padding:2px 6px; border-radius:3px; z-index:2;">✨ ${dayLabel}</span>`;
      }

      html += `
        <div class="pulsecast-card">
          <div style="position:relative; width:100%; aspect-ratio:2/3; background:#111; overflow:hidden;">
            ${dateBadge}
            ${poster ? `<img src="${safePoster}" alt="${safeTitle}" class="pulsecast-card-poster" loading="lazy" onerror="this.onerror=null; this.style.display='none'; this.nextElementSibling.style.display='flex';">` : ''}
            <div style="position:absolute; inset:0; display:${poster ? 'none' : 'flex'}; align-items:center; justify-content:center; flex-direction:column; background:rgba(0,0,0,0.6); color:#777; font-size:2.5rem;">
              ${isSeries ? '📺' : '🎬'}
              <span style="font-size:0.75rem; font-family:var(--font-family); color:var(--c-gold); margin-top:0.4rem; padding:0 0.5rem; text-align:center;">${isSeries ? 'SERIE' : 'FILM'}</span>
            </div>
            ${year ? `<span style="position:absolute; top:6px; right:6px; background:rgba(0,0,0,0.75); border:1px solid rgba(255,255,255,0.2); color:var(--c-gold); font-family:var(--mono-family); font-size:0.75rem; padding:2px 6px; border-radius:4px;">${escapeHtml(String(year))}</span>` : ''}
          </div>
          <div class="pulsecast-card-body">
            <div>
              <div style="font-family:var(--font-family); font-size:0.9rem; font-weight:700; color:#fff; line-height:1.25; margin-bottom:0.3rem; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;" title="${safeTitle}">
                ${safeTitle}
              </div>
              ${subcat ? `<div style="font-size:0.72rem; color:var(--c-butterscotch); font-family:var(--mono-family); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-bottom:0.6rem;" title="${safeSubcat}">${safeSubcat}</div>` : ''}
            </div>

            <div style="margin-top:auto;">
              ${isSeries ? `
                <button type="button" class="left-action-btn" onclick="openPulsecastSeriesEpisodes('${escapeHtml(String(seriesId))}', '${safeTitle.replace(/'/g, "\\'")}', '${safePoster}')" style="width:100%; justify-content:center; padding:0.35rem 0.6rem; font-size:0.8rem; border-color:var(--c-secondary); color:var(--c-secondary); font-weight:700;">
                  <span>📋</span> <span>EPISODEN</span>
                </button>
              ` : `
                <div style="display:flex; gap:0.4rem;">
                  <button type="button" class="left-action-btn" onclick="playInVlc('${escapeJsString(item.streamUrl || item.filename)}', '${safeTitle.replace(/'/g, "\\'")}')" style="flex:1; justify-content:center; padding:0.35rem 0.35rem; font-size:0.78rem; border-color:var(--c-gold); color:var(--c-gold); font-weight:700;" title="Direkt in VLC öffnen">
                    <span>▶</span> <span>VLC</span>
                  </button>
                  <button type="button" class="left-action-btn" onclick="${isLocal ? `openPulsecastPlayerModal('${escapeJsString(item.filename)}', '${safeTitle.replace(/'/g, "\\'")}')` : `triggerPulsecastMovieDownload('${escapeHtml(String(item.streamUrl || item.filename))}', '${safeTitle.replace(/'/g, "\\'")}')`}" style="flex:1; justify-content:center; padding:0.35rem 0.35rem; font-size:0.78rem; border-color:var(--c-primary); color:var(--c-primary); font-weight:700;" title="${isLocal ? 'Web-Player' : 'Download'}">
                    <span>${isLocal ? '▶' : '⬇️'}</span> <span>${isLocal ? 'WEB' : 'LADEN'}</span>
                  </button>
                </div>
              `}
            </div>
          </div>
        </div>
      `;
    });

    grid.innerHTML = html;
  }

  async function triggerPulsecastMovieDownload(url, title) {
    if (!url || !title) return;
    playLcarsBeep(1200, 1600);
    try {
      const resp = await fetch('/api/pulsecast/download/media', {
        method: 'POST',
        headers: getPulsecastHeaders(),
        body: JSON.stringify({ url: url, title: title })
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        playLcarsAcknowledge();
        alert(`Download gestartet: ${title}`);
        switchPulsecastSubtab('downloads');
      } else {
        alert(`Download-Fehler: ${data.error || 'Unbekannter Fehler'}`);
      }
    } catch (e) {
      alert(`Download-Fehler: ${e}`);
    }
  }

  // ==========================================================================
  // LCARS PULSECAST: LOKALE MEDIEN (CONTROLLER & RENDERER)
  // ==========================================================================
  let pulsecastLocalCategory = 'Lokal';
  let pulsecastLocalViewMode = 'grid';
  let pulsecastLocalSearchQuery = '';
  let pulsecastLocalPage = 1;
  let pulsecastLocalTotalPages = 1;
  let pulsecastLocalItemsCache = [];

  async function loadPulsecastLocalCounts() {
    try {
      const resp = await fetch('/api/pulsecast/media-library?category=Lokal&limit=1', {
        headers: getPulsecastHeaders()
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.counts) {
          updatePulsecastLocalCounts(data.counts);
        }
      }
    } catch (_) {}
  }

  function setPulsecastLocalCategory(cat) {
    playLcarsBeep(1000, 1300);
    pulsecastLocalCategory = cat;

    const pills = [
      { id: 'local-pill-all', active: cat === 'Lokal', bg: 'var(--c-butterscotch)', color: '#000' },
      { id: 'local-pill-Filme', active: cat === 'Lokal_Filme', bg: 'var(--c-primary)', color: '#000' },
      { id: 'local-pill-Serien', active: cat === 'Lokal_Serien', bg: 'var(--c-secondary)', color: '#000' }
    ];
    pills.forEach(p => {
      const el = document.getElementById(p.id);
      if (el) {
        if (p.active) {
          el.classList.add('active');
          el.style.background = p.bg;
          el.style.color = p.color;
          el.style.fontWeight = '700';
        } else {
          el.classList.remove('active');
          el.style.background = 'rgba(0,0,0,0.5)';
          el.style.color = (p.id === 'local-pill-Filme') ? 'var(--c-primary)' : (p.id === 'local-pill-Serien' ? 'var(--c-secondary)' : '#aaa');
          el.style.fontWeight = 'normal';
        }
      }
    });

    pulsecastLocalPage = 1;
    loadPulsecastLocal(1);
  }

  function setPulsecastLocalViewMode(mode) {
    playLcarsBeep(1100, 1400);
    pulsecastLocalViewMode = mode;

    const gridBtn = document.getElementById('pulsecastLocalViewGridBtn');
    const listBtn = document.getElementById('pulsecastLocalViewListBtn');
    const gridContainer = document.getElementById('pulsecastLocalGrid');
    const listContainer = document.getElementById('pulsecastLocalListContainer');

    if (mode === 'grid') {
      if (gridBtn) {
        gridBtn.classList.add('active');
        gridBtn.style.background = 'var(--c-gold)';
        gridBtn.style.color = '#000';
        gridBtn.style.border = 'none';
      }
      if (listBtn) {
        listBtn.classList.remove('active');
        listBtn.style.background = 'rgba(0,0,0,0.5)';
        listBtn.style.color = '#aaa';
        listBtn.style.border = '1px solid rgba(255,255,255,0.2)';
      }
      if (gridContainer) gridContainer.style.display = (pulsecastLocalItemsCache.length > 0) ? 'grid' : 'none';
      if (listContainer) listContainer.style.display = 'none';
      renderPulsecastLocalGrid(pulsecastLocalItemsCache);
    } else {
      if (listBtn) {
        listBtn.classList.add('active');
        listBtn.style.background = 'var(--c-gold)';
        listBtn.style.color = '#000';
        listBtn.style.border = 'none';
      }
      if (gridBtn) {
        gridBtn.classList.remove('active');
        gridBtn.style.background = 'rgba(0,0,0,0.5)';
        gridBtn.style.color = '#aaa';
        gridBtn.style.border = '1px solid rgba(255,255,255,0.2)';
      }
      if (gridContainer) gridContainer.style.display = 'none';
      if (listContainer) listContainer.style.display = (pulsecastLocalItemsCache.length > 0) ? 'block' : 'none';
      renderPulsecastLocalList(pulsecastLocalItemsCache);
    }
  }

  function pulsecastLocalSearchTrigger() {
    const inp = document.getElementById('pulsecastLocalSearchInput');
    pulsecastLocalSearchQuery = inp ? inp.value.trim() : '';
    pulsecastLocalPage = 1;
    loadPulsecastLocal(1);
  }

  function pulsecastLocalSearchClear() {
    const inp = document.getElementById('pulsecastLocalSearchInput');
    if (inp) inp.value = '';
    pulsecastLocalSearchQuery = '';
    pulsecastLocalPage = 1;
    loadPulsecastLocal(1);
  }

  function pulsecastLocalChangePage(delta) {
    const target = pulsecastLocalPage + delta;
    if (target >= 1 && target <= pulsecastLocalTotalPages) {
      playLcarsBeep(1200, 1500);
      loadPulsecastLocal(target);
    }
  }

  async function loadPulsecastLocal(page = 1) {
    pulsecastLocalPage = page;
    const grid = document.getElementById('pulsecastLocalGrid');
    const listContainer = document.getElementById('pulsecastLocalListContainer');
    const loading = document.getElementById('pulsecastLocalLoading');
    const emptyEl = document.getElementById('pulsecastLocalEmpty');

    if (loading) loading.style.display = 'block';
    if (grid) grid.style.display = 'none';
    if (listContainer) listContainer.style.display = 'none';
    if (emptyEl) emptyEl.style.display = 'none';

    try {
      const params = new URLSearchParams({
        category: pulsecastLocalCategory,
        search: pulsecastLocalSearchQuery,
        page: String(page),
        limit: '40'
      });

      const resp = await fetch(`/api/pulsecast/media-library?${params.toString()}`, {
        headers: getPulsecastHeaders()
      });

      if (loading) loading.style.display = 'none';

      if (resp.status === 403) {
        initPulsecastSection();
        return;
      }

      if (!resp.ok) {
        if (resp.status === 503) {
          pulsecastIsOnline = false;
          initPulsecastSection();
        }
        return;
      }

      const data = await resp.json();
      const items = data.items || [];
      pulsecastLocalItemsCache = items;
      pulsecastLocalTotalPages = data.totalPages || 1;

      // Update Counts
      if (data.counts) {
        updatePulsecastLocalCounts(data.counts);
      }

      // Update pagination UI
      updatePulsecastLocalPaginationUI(data.currentPage || page, pulsecastLocalTotalPages, data.totalItems || 0);

      if (items.length === 0) {
        if (grid) grid.style.display = 'none';
        if (listContainer) listContainer.style.display = 'none';
        if (emptyEl) emptyEl.style.display = 'block';
      } else {
        if (pulsecastLocalViewMode === 'grid') {
          if (grid) {
            grid.style.display = 'grid';
            renderPulsecastLocalGrid(items);
          }
        } else {
          if (listContainer) {
            listContainer.style.display = 'block';
            renderPulsecastLocalList(items);
          }
        }
      }
    } catch (e) {
      if (loading) loading.style.display = 'none';
      console.warn('Fehler beim Laden der lokalen Medien:', e);
    }
  }

  function updatePulsecastLocalCounts(counts) {
    if (!counts) return;
    const badge = document.getElementById('pulsecastLocalCountBadge');
    const cAll = document.getElementById('pulsecastLocalCountAll');
    const cFilme = document.getElementById('pulsecastLocalCountFilme');
    const cSerien = document.getElementById('pulsecastLocalCountSerien');

    if (badge && counts.Lokal !== undefined) badge.textContent = String(counts.Lokal);
    if (cAll && counts.Lokal !== undefined) cAll.textContent = `(${counts.Lokal})`;
    if (cFilme && counts.Lokal_Filme !== undefined) cFilme.textContent = `(${counts.Lokal_Filme})`;
    if (cSerien && counts.Lokal_Serien !== undefined) cSerien.textContent = `(${counts.Lokal_Serien})`;
  }

  function updatePulsecastLocalPaginationUI(current, total, totalItems) {
    const indicator = document.getElementById('pulsecastLocalPageIndicator');
    const prevBtn = document.getElementById('pulsecastLocalPrevPageBtn');
    const nextBtn = document.getElementById('pulsecastLocalNextPageBtn');

    if (indicator) {
      indicator.textContent = `SEITE ${current} VON ${total} (${totalItems} EINTRÄGE)`;
    }
    if (prevBtn) prevBtn.disabled = (current <= 1);
    if (nextBtn) nextBtn.disabled = (current >= total);
  }

  function renderPulsecastLocalGrid(items) {
    const grid = document.getElementById('pulsecastLocalGrid');
    if (!grid) return;

    let html = '';
    items.forEach((item, idx) => {
      const isSeries = !!item.isGroup || item.category === 'Lokal_Serien' || item.subcategory === 'Serien' || item.metadata?.isSeries;
      const title = item.title || item.metadata?.title || item.filename || 'Ohne Titel';
      const year = item.year || item.metadata?.year || '';
      const poster = item.posterUrl || item.coverUrl || item.metadata?.posterUrl || item.metadata?.coverUrl || '';
      const safeTitle = escapeHtml(title);
      const safePoster = poster ? escapeHtml(poster) : '';

      let sizeInfo = '';
      if (item.sizeBytes) {
        sizeInfo = formatBytes(item.sizeBytes);
      } else if (item.files && item.files.length) {
        const totalSize = item.files.reduce((acc, f) => acc + (f.sizeBytes || 0), 0);
        sizeInfo = `${item.files.length} Folgen (${formatBytes(totalSize)})`;
      }

      html += `
        <div class="pulsecast-card" style="border-color:rgba(235,148,58,0.45);">
          <div style="position:relative; width:100%; aspect-ratio:2/3; background:#111; overflow:hidden;">
            ${poster ? `<img src="${safePoster}" alt="${safeTitle}" class="pulsecast-card-poster" loading="lazy" onerror="this.onerror=null; this.style.display='none'; this.nextElementSibling.style.display='flex';">` : ''}
            <div style="position:absolute; inset:0; display:${poster ? 'none' : 'flex'}; align-items:center; justify-content:center; flex-direction:column; background:rgba(0,0,0,0.6); color:#777; font-size:2.5rem;">
              ${isSeries ? '📺' : '🎬'}
              <span style="font-size:0.75rem; font-family:var(--font-family); color:var(--c-butterscotch); margin-top:0.4rem; padding:0 0.5rem; text-align:center;">${isSeries ? 'LOKALE SERIE' : 'LOKALER FILM'}</span>
            </div>
            ${year ? `<span style="position:absolute; top:6px; right:6px; background:rgba(0,0,0,0.75); border:1px solid rgba(255,255,255,0.2); color:var(--c-gold); font-family:var(--mono-family); font-size:0.75rem; padding:2px 6px; border-radius:4px;">${escapeHtml(String(year))}</span>` : ''}
          </div>
          <div class="pulsecast-card-body">
            <div>
              <div style="font-family:var(--font-family); font-size:0.9rem; font-weight:700; color:#fff; line-height:1.25; margin-bottom:0.3rem; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;" title="${safeTitle}">
                ${safeTitle}
              </div>
              <div style="font-size:0.72rem; color:var(--c-butterscotch); font-family:var(--mono-family); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-bottom:0.6rem;">
                ${sizeInfo ? `📁 ${escapeHtml(sizeInfo)}` : '📁 LOKALE DATEI'}
              </div>
            </div>

            <div style="margin-top:auto;">
              ${(isSeries && item.files && item.files.length) ? `
                <button type="button" class="left-action-btn" onclick="openPulsecastLocalGroupModal(${idx})" style="width:100%; justify-content:center; padding:0.35rem 0.6rem; font-size:0.8rem; border-color:var(--c-secondary); color:var(--c-secondary); font-weight:700;">
                  <span>📋</span> <span>EPISODEN (${item.files.length})</span>
                </button>
              ` : `
                <button type="button" class="left-action-btn" onclick="openPulsecastPlayerModal('${escapeJsString(item.filename)}', '${safeTitle.replace(/'/g, "\\'")}')" style="width:100%; justify-content:center; padding:0.35rem 0.6rem; font-size:0.8rem; border-color:var(--c-butterscotch); color:var(--c-butterscotch); font-weight:700;">
                  <span>▶</span> <span>IN PLAYER ÖFFNEN</span>
                </button>
              `}
            </div>
          </div>
        </div>
      `;
    });

    grid.innerHTML = html;
  }

  function renderPulsecastLocalList(items) {
    const tbody = document.getElementById('pulsecastLocalTableBody');
    if (!tbody) return;

    let html = '';
    items.forEach((item, idx) => {
      const isSeries = !!item.isGroup || item.category === 'Lokal_Serien' || item.subcategory === 'Serien' || item.metadata?.isSeries;
      const title = item.title || item.metadata?.title || item.filename || 'Ohne Titel';
      const filename = item.filename || '';
      const safeTitle = escapeHtml(title);
      const safeFilename = escapeHtml(filename);

      // Dateiendung / Format ermitteln
      let format = '--';
      if (filename) {
        const extIdx = filename.lastIndexOf('.');
        if (extIdx !== -1) format = filename.slice(extIdx + 1).toUpperCase();
      } else if (isSeries) {
        format = 'SERIE';
      }

      // Größe
      let sizeStr = '--';
      if (item.sizeBytes) {
        sizeStr = formatBytes(item.sizeBytes);
      } else if (item.files && item.files.length) {
        const totalBytes = item.files.reduce((acc, f) => acc + (f.sizeBytes || 0), 0);
        sizeStr = `${formatBytes(totalBytes)} (${item.files.length} F.)`;
      }

      // Datum
      let mtimeStr = '--';
      const mtime = item.mtime || (item.files && item.files[0] ? item.files[0].mtime : 0);
      if (mtime) {
        try {
          const d = new Date(mtime);
          mtimeStr = d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' ' +
                     d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
        } catch (_) {}
      }

      const typeIcon = isSeries ? '📺' : '🎬';
      const typeColor = isSeries ? 'var(--c-secondary)' : 'var(--c-primary)';

      html += `
        <tr>
          <td style="text-align:center; font-size:1.1rem;">${typeIcon}</td>
          <td>
            <div style="font-family:var(--font-family); font-weight:700; color:#fff; font-size:0.88rem; line-height:1.2;">
              ${safeTitle}
            </div>
            ${filename ? `<div style="font-family:var(--mono-family); font-size:0.75rem; color:#888; word-break:break-all; margin-top:2px;">${safeFilename}</div>` : ''}
          </td>
          <td style="font-family:var(--mono-family); font-size:0.8rem; color:${typeColor}; font-weight:700;">
            ${escapeHtml(format)}
          </td>
          <td style="font-family:var(--mono-family); font-size:0.82rem; color:#44dd88; white-space:nowrap;">
            ${escapeHtml(sizeStr)}
          </td>
          <td style="font-family:var(--mono-family); font-size:0.78rem; color:var(--c-gold); white-space:nowrap;">
            ${escapeHtml(mtimeStr)}
          </td>
          <td style="text-align:right; white-space:nowrap;">
            ${(isSeries && item.files && item.files.length) ? `
              <button type="button" class="left-action-btn" onclick="openPulsecastLocalGroupModal(${idx})" style="padding:0.3rem 0.7rem; font-size:0.78rem; border-color:var(--c-secondary); color:var(--c-secondary); font-weight:700;">
                <span>📋</span> <span>EPISODEN</span>
              </button>
            ` : `
              <button type="button" class="left-action-btn" onclick="openPulsecastPlayerModal('${escapeJsString(item.filename)}', '${safeTitle.replace(/'/g, "\\'")}')" style="padding:0.3rem 0.7rem; font-size:0.78rem; border-color:var(--c-butterscotch); color:var(--c-butterscotch); font-weight:700;">
                <span>▶</span> <span>ÖFFNEN</span>
              </button>
            `}
          </td>
        </tr>
      `;
    });

    tbody.innerHTML = html;
  }

  function openPulsecastLocalGroupModal(idx) {
    playLcarsBeep(980, 1300);
    const item = pulsecastLocalItemsCache[idx];
    if (!item || !item.files) return;

    pulsecastActiveSeries = { id: item.id || '', title: item.title, poster: item.posterUrl };
    const modal = document.getElementById('pulsecastSeriesModal');
    const modalTitle = document.getElementById('pulsecastModalSeriesTitle');
    const modalMeta = document.getElementById('pulsecastModalSeriesMeta');
    const loadingEl = document.getElementById('pulsecastEpisodesLoading');

    if (modalTitle) modalTitle.textContent = item.title;
    if (loadingEl) loadingEl.style.display = 'none';
    if (modalMeta) modalMeta.textContent = `LOKALES ARCHIV // ${item.files.length} EPISODEN VORHANDEN`;

    pulsecastCurrentSeriesEpisodes = item.files;
    populateSeasonFilter(item.files);
    renderEpisodesList(item.files);

    if (modal) modal.style.display = 'flex';
  }

  // SERIEN-EPISODEN MODAL
  async function openPulsecastSeriesEpisodes(seriesId, title, poster) {
    playLcarsBeep(980, 1300);
    pulsecastActiveSeries = { id: seriesId, title: title, poster: poster };
    const modal = document.getElementById('pulsecastSeriesModal');
    const modalTitle = document.getElementById('pulsecastModalSeriesTitle');
    const modalMeta = document.getElementById('pulsecastModalSeriesMeta');
    const listEl = document.getElementById('pulsecastEpisodesList');
    const loadingEl = document.getElementById('pulsecastEpisodesLoading');

    if (modalTitle) modalTitle.textContent = title;
    if (modalMeta) modalMeta.textContent = `SERIEN-ID: ${seriesId} // LADE EPISODEN...`;
    if (listEl) listEl.innerHTML = '';
    if (loadingEl) loadingEl.style.display = 'block';
    if (modal) modal.style.display = 'flex';

    try {
      const resp = await fetch(`/api/pulsecast/series-episodes?seriesId=${encodeURIComponent(seriesId)}`, {
        headers: getPulsecastHeaders()
      });
      if (loadingEl) loadingEl.style.display = 'none';

      if (!resp.ok) {
        const err = await resp.json();
        if (listEl) listEl.innerHTML = `<div style="color:var(--c-red); font-family:var(--mono-family); padding:1rem; text-align:center;">${escapeHtml(err.error || 'Episoden konnten nicht geladen werden')}</div>`;
        return;
      }

      const episodes = await resp.json();
      pulsecastCurrentSeriesEpisodes = Array.isArray(episodes) ? episodes : [];
      if (modalMeta) modalMeta.textContent = `${pulsecastCurrentSeriesEpisodes.length} EPISODEN VERFÜGBAR`;

      populateSeasonFilter(pulsecastCurrentSeriesEpisodes);
      renderEpisodesList(pulsecastCurrentSeriesEpisodes);
    } catch (e) {
      if (loadingEl) loadingEl.style.display = 'none';
      if (listEl) listEl.innerHTML = `<div style="color:var(--c-red); font-family:var(--mono-family); padding:1rem; text-align:center;">Fehler beim Laden: ${escapeHtml(String(e))}</div>`;
    }
  }

  function closePulsecastSeriesModal() {
    playLcarsBeep(500, 300);
    const modal = document.getElementById('pulsecastSeriesModal');
    if (modal) modal.style.display = 'none';
    pulsecastCurrentSeriesEpisodes = [];
    pulsecastActiveSeries = null;
  }

  function handlePulsecastSeriesModalBackdropClick(e) {
    if (e.target && e.target.id === 'pulsecastSeriesModal') {
      closePulsecastSeriesModal();
    }
  }

  function populateSeasonFilter(episodes) {
    const sel = document.getElementById('pulsecastSeasonFilterSelect');
    if (!sel) return;
    const seasons = new Set();
    episodes.forEach(ep => {
      const se = ep.metadata?.seasonEpisode || '';
      const m = se.match(/^S(\\d+)/i);
      if (m) seasons.add(parseInt(m[1], 10));
    });

    let html = '<option value="all">ALLE STAFFELN</option>';
    Array.from(seasons).sort((a, b) => a - b).forEach(s => {
      html += `<option value="S${s}">STAFFEL ${s}</option>`;
    });
    sel.innerHTML = html;
  }

  function filterPulsecastEpisodesBySeason() {
    const sel = document.getElementById('pulsecastSeasonFilterSelect');
    const season = sel ? sel.value : 'all';
    let filtered = pulsecastCurrentSeriesEpisodes;
    if (season !== 'all') {
      const seasonNum = parseInt(String(season).replace(/^S/i, ''), 10);
      filtered = pulsecastCurrentSeriesEpisodes.filter(ep => {
        const se = ep.metadata?.seasonEpisode || '';
        const m = se.match(/^S(\\d+)/i);
        return m ? parseInt(m[1], 10) === seasonNum : false;
      });
    }
    renderEpisodesList(filtered);
  }

  function renderEpisodesList(episodes) {
    const listEl = document.getElementById('pulsecastEpisodesList');
    if (!listEl) return;

    if (episodes.length === 0) {
      listEl.innerHTML = '<div style="text-align:center; padding:1.5rem; color:#888; font-family:var(--mono-family);">KEINE EPISODEN GEFUNDEN</div>';
      return;
    }

    let html = '';
    episodes.forEach((ep, idx) => {
      const title = ep.metadata?.title || ep.filename || `Episode ${idx + 1}`;
      const seasonEpisode = ep.metadata?.seasonEpisode || '';
      const duration = ep.metadata?.cast?.duration || '';
      const rawRating = parseFloat(ep.metadata?.cast?.rating);
      const rating = (!isNaN(rawRating) && rawRating > 0) ? `★ ${rawRating.toFixed(1)}` : '';
      const streamUrl = ep.filename || '';
      const safeTitle = escapeHtml(title);
      const safeUrl = escapeHtml(streamUrl);

      const isLocalEp = (ep.isXtream === false || (ep.filename && !ep.filename.startsWith('http://') && !ep.filename.startsWith('https://')));

      html += `
        <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(0,0,0,0.4); border:1px solid rgba(255,255,255,0.08); border-radius:4px; padding:0.6rem 0.8rem; gap:0.5rem; flex-wrap:wrap;">
          <div style="display:flex; align-items:center; gap:0.6rem; min-width:0; flex:1;">
            ${seasonEpisode ? `<span class="badge-status" style="background:var(--c-secondary); color:#000; font-size:0.75rem; flex-shrink:0;">${escapeHtml(seasonEpisode)}</span>` : ''}
            <div style="min-width:0;">
              <div style="font-family:var(--font-family); font-weight:700; font-size:0.9rem; color:#fff; word-break:break-all;">
                ${safeTitle}
              </div>
              <div style="font-family:var(--mono-family); font-size:0.75rem; color:#888; display:flex; gap:0.8rem;">
                ${duration ? `<span>⏱ ${escapeHtml(duration)}</span>` : ''}
                ${rating ? `<span style="color:var(--c-gold);">${rating}</span>` : ''}
              </div>
            </div>
          </div>
          <div style="display:flex; gap:0.4rem; align-items:center;">
            <button type="button" class="left-action-btn" onclick="playInVlc('${escapeJsString(streamUrl)}', '${safeTitle.replace(/'/g, "\\'")}')" style="padding:0.3rem 0.6rem; font-size:0.78rem; border-color:var(--c-gold); color:var(--c-gold); font-weight:700;" title="Direkt in VLC abspielen">
              <span>▶</span> <span>VLC</span>
            </button>
            ${isLocalEp ? `
              <button type="button" class="left-action-btn" onclick="openPulsecastPlayerModal('${escapeJsString(ep.filename)}', '${safeTitle.replace(/'/g, "\\'")}')" style="padding:0.3rem 0.6rem; font-size:0.78rem; border-color:var(--c-butterscotch); color:var(--c-butterscotch); font-weight:700;" title="Im lokalen Media Player öffnen">
                ▶ WEB
              </button>
            ` : ''}
            <button type="button" class="left-action-btn" onclick="downloadSingleEpisode('${safeUrl}', '${safeTitle.replace(/'/g, "\\'")}', '${seasonEpisode}')" style="padding:0.3rem 0.8rem; font-size:0.78rem; border-color:var(--c-primary); color:var(--c-primary); font-weight:700;">
              <span>⬇️</span> <span>DOWNLOAD</span>
            </button>
          </div>
        </div>
      `;
    });

    listEl.innerHTML = html;
  }

  async function downloadSingleEpisode(url, title, seasonEpisode) {
    if (!url) return;
    playLcarsBeep(1200, 1600);
    const seriesTitle = pulsecastActiveSeries ? pulsecastActiveSeries.title : '';
    const fullTitle = seasonEpisode ? `${seasonEpisode} - ${title}` : title;
    try {
      const resp = await fetch('/api/pulsecast/download/media', {
        method: 'POST',
        headers: getPulsecastHeaders(),
        body: JSON.stringify({ url: url, title: fullTitle, seriesTitle: seriesTitle })
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        playLcarsAcknowledge();
        alert(`Download gestartet: ${fullTitle}`);
      } else {
        alert(`Fehler: ${data.error || 'Download fehlgeschlagen'}`);
      }
    } catch (e) {
      alert(`Fehler beim Starten: ${e}`);
    }
  }

  async function playCurrentSeasonInVlc() {
    const sel = document.getElementById('pulsecastSeasonFilterSelect');
    const season = sel ? sel.value : 'all';
    let episodes = pulsecastCurrentSeriesEpisodes;
    if (season !== 'all') {
      const seasonNum = parseInt(String(season).replace(/^S/i, ''), 10);
      episodes = pulsecastCurrentSeriesEpisodes.filter(ep => {
        const se = ep.metadata?.seasonEpisode || '';
        const m = se.match(/^S(\d+)/i);
        return m ? parseInt(m[1], 10) === seasonNum : false;
      });
    }

    if (!episodes || episodes.length === 0) {
      alert('Keine Episoden zum Abspielen vorhanden.');
      return;
    }

    playLcarsBeep(1200, 1600);
    const seriesTitle = pulsecastActiveSeries ? pulsecastActiveSeries.title : 'Serie';
    const seasonLabel = season === 'all' ? 'Alle Staffeln' : `Staffel ${season}`;
    const playlistTitle = `${seriesTitle} - ${seasonLabel}`;

    let m3u = '#EXTM3U\n';
    const code = sessionStorage.getItem('lcars_auth_code') || (typeof currentAuthCode !== 'undefined' ? currentAuthCode : '');
    episodes.forEach((ep, idx) => {
      const t = ep.metadata?.title || ep.filename || `Episode ${idx + 1}`;
      const se = ep.metadata?.seasonEpisode || '';
      const fullTitle = se ? `${se} - ${t}` : t;
      let streamUrl = ep.filename || '';
      if (!streamUrl.startsWith('http://') && !streamUrl.startsWith('https://')) {
        const cleanFn = streamUrl.replace(/^[/]+/, '');
        streamUrl = `${window.location.origin}/api/pulsecast/media/stream/${encodeURI(cleanFn)}${code ? `?code=${encodeURIComponent(code)}` : ''}`;
      }
      m3u += `#EXTINF:-1 tvg-name="${fullTitle}",${fullTitle}\n${streamUrl}\n`;
    });

    const isServerLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname) && !navigator.userAgent.includes('Macintosh') && !navigator.userAgent.includes('iPhone') && !navigator.userAgent.includes('iPad');

    if (isServerLocal) {
      try {
        const firstEp = episodes[0];
        const resp = await fetch('/api/pulsecast/open-vlc', {
          method: 'POST',
          headers: getPulsecastHeaders(),
          body: JSON.stringify({ url: firstEp.filename || '', title: playlistTitle })
        });
        const data = await resp.json().catch(() => ({}));
        if (data && data.launched) {
          showPulsecastToast(`VLC GESTARTET: ${playlistTitle}`);
          if (episodes.length > 1) {
            const safeTitle = playlistTitle.replace(/[^\w.-]+/g, '_') || 'playlist';
            const blob = new Blob([m3u], { type: 'application/x-mpegurl' });
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = `${safeTitle}.m3u`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(blobUrl);
          }
          return;
        }
      } catch (e) {
        console.warn('Lokaler VLC Start fehlgeschlagen:', e);
      }
    }

    const safeTitle = playlistTitle.replace(/[^\w.-]+/g, '_') || 'playlist';
    const blob = new Blob([m3u], { type: 'application/x-mpegurl' });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = `${safeTitle}.m3u`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(blobUrl);

    showPulsecastToast(`STAFFEL-PLAYLIST HERUNTERGELADEN: ${playlistTitle}`);
  }

  async function downloadAllVisibleEpisodes() {
    const sel = document.getElementById('pulsecastSeasonFilterSelect');
    const season = sel ? sel.value : 'all';
    let episodes = pulsecastCurrentSeriesEpisodes;
    if (season !== 'all') {
      const seasonNum = parseInt(String(season).replace(/^S/i, ''), 10);
      episodes = pulsecastCurrentSeriesEpisodes.filter(ep => {
        const se = ep.metadata?.seasonEpisode || '';
        const m = se.match(/^S(\\d+)/i);
        return m ? parseInt(m[1], 10) === seasonNum : false;
      });
    }

    if (!episodes || episodes.length === 0) {
      alert('Keine Episoden zum Herunterladen vorhanden.');
      return;
    }

    if (!confirm(`${episodes.length} Episoden zur Download-Warteschlange hinzufügen?`)) {
      return;
    }

    playLcarsBeep(1300, 1800);
    const seriesTitle = pulsecastActiveSeries ? pulsecastActiveSeries.title : '';
    const items = episodes.map(ep => {
      const title = ep.metadata?.title || ep.filename;
      const se = ep.metadata?.seasonEpisode || '';
      return {
        url: ep.filename,
        title: se ? `${se} - ${title}` : title,
        seriesTitle: seriesTitle
      };
    });

    try {
      const resp = await fetch('/api/pulsecast/download/media', {
        method: 'POST',
        headers: getPulsecastHeaders(),
        body: JSON.stringify({ items: items })
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        playLcarsAcknowledge();
        alert(`${data.count || items.length} Episoden erfolgreich in die Download-Warteschlange eingereiht!`);
        closePulsecastSeriesModal();
        switchPulsecastSubtab('downloads');
      } else {
        alert(`Batch-Download Fehler: ${data.error || 'Fehlgeschlagen'}`);
      }
    } catch (e) {
      alert(`Batch-Download Fehler: ${e}`);
    }
  }

  // XDCC SUCHE CONTROLLER
  function pulsecastXdccChipSearch(q) {
    const inp = document.getElementById('pulsecastXdccInput');
    if (inp) inp.value = q;
    pulsecastXdccSearch();
  }

  function setPulsecastXdccSource(source) {
    playLcarsBeep(1000, 1300);
    pulsecastXdccSource = source;
    const btnXdcc = document.getElementById('pulsecast-source-pill-xdcc');
    const btnMg = document.getElementById('pulsecast-source-pill-moviegods');
    const topDlBox = document.getElementById('pulsecastMoviegodsTopDlContainer');
    const headerTitle = document.getElementById('pulsecastXdccHeaderTitle');

    if (source === 'moviegods') {
      if (btnXdcc) {
        btnXdcc.classList.remove('active');
        btnXdcc.style.background = 'rgba(0,0,0,0.5)';
        btnXdcc.style.color = 'var(--c-blue)';
        btnXdcc.style.border = '1px solid var(--c-blue)';
      }
      if (btnMg) {
        btnMg.classList.add('active');
        btnMg.style.background = 'var(--c-secondary)';
        btnMg.style.color = '#000';
        btnMg.style.border = 'none';
      }
      if (topDlBox) topDlBox.style.display = 'block';
      if (headerTitle) {
        headerTitle.textContent = 'MOVIE GODS IRC SCANNER & PACKS';
        headerTitle.style.color = 'var(--c-secondary)';
      }
    } else {
      if (btnXdcc) {
        btnXdcc.classList.add('active');
        btnXdcc.style.background = 'var(--c-blue)';
        btnXdcc.style.color = '#000';
        btnXdcc.style.border = 'none';
      }
      if (btnMg) {
        btnMg.classList.remove('active');
        btnMg.style.background = 'rgba(0,0,0,0.5)';
        btnMg.style.color = 'var(--c-secondary)';
        btnMg.style.border = '1px solid var(--c-secondary)';
      }
      if (topDlBox) topDlBox.style.display = 'none';
      if (headerTitle) {
        headerTitle.textContent = 'KLASSISCHE IRC & XDCC PAKET-SUCHE';
        headerTitle.style.color = 'var(--c-blue)';
      }
    }
  }

  async function loadPulsecastMoviegodsTopDl() {
    playLcarsBeep(1200, 1600);
    const statusEl = document.getElementById('pulsecastTopDlStatus');
    const tableContainer = document.getElementById('pulsecastTopDlTableContainer');
    const tbody = document.getElementById('pulsecastTopDlTbody');
    const btn = document.getElementById('pulsecastLoadTopDlBtn');

    if (btn) btn.disabled = true;
    if (statusEl) {
      statusEl.style.display = 'block';
      statusEl.textContent = 'FRAGE MOVIEGODS TOP-DOWNLOADS AB (!topdl auf #mg-chat)...';
      statusEl.style.color = 'var(--c-gold)';
    }
    if (tableContainer) tableContainer.style.display = 'none';

    try {
      const resp = await fetch('/api/pulsecast/search?q=!topdl&source=moviegods', {
        headers: getPulsecastHeaders()
      });

      if (btn) btn.disabled = false;

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        if (statusEl) {
          statusEl.textContent = `FEHLER BEIM LADEN DER TOP-DOWNLOADS: ${err.error || 'Serverfehler'}`;
          statusEl.style.color = 'var(--c-red)';
        }
        return;
      }

      const data = await resp.json();
      const results = data.results || (Array.isArray(data) ? data : []);

      if (results.length === 0) {
        if (statusEl) {
          statusEl.textContent = 'KEINE TOP-DOWNLOADS EMPFANGEN (IRC TIMEOUT ODER KEINE DATEN)';
          statusEl.style.color = 'var(--c-gold)';
        }
        return;
      }

      if (statusEl) {
        statusEl.textContent = `${results.length} TOP-DOWNLOADS EMPFANGEN // KLICK AUF EINTRAG STARTET PACK-SCAN:`;
        statusEl.style.color = '#44dd88';
      }

      let html = '';
      results.forEach(item => {
        const gets = item.gets || '';
        const filename = item.filename || '';
        const sizeStr = item.sizeStr || '';
        const safeFilename = escapeHtml(filename);

        html += `
          <tr style="cursor:pointer;" onclick="selectMoviegodsTopDl('${escapeJsString(filename)}')" title="Diesen Release sofort suchen">
            <td style="font-family:var(--mono-family); font-weight:700; color:var(--c-gold);">${escapeHtml(gets)}</td>
            <td style="font-family:var(--mono-family); font-size:0.82rem; word-break:break-all; color:#fff;">
              ${safeFilename}
            </td>
            <td style="font-family:var(--mono-family); color:#44dd88; white-space:nowrap;">${escapeHtml(sizeStr)}</td>
            <td style="text-align:right;">
              <button type="button" class="left-action-btn" onclick="event.stopPropagation(); selectMoviegodsTopDl('${escapeJsString(filename)}')" style="padding:0.25rem 0.6rem; font-size:0.75rem; border-color:var(--c-secondary); color:var(--c-secondary); font-weight:700;">
                <span>🔍</span> <span>SUCHEN</span>
              </button>
            </td>
          </tr>
        `;
      });

      if (tbody) tbody.innerHTML = html;
      if (tableContainer) tableContainer.style.display = 'block';

    } catch (e) {
      if (btn) btn.disabled = false;
      if (statusEl) {
        statusEl.textContent = `VERBINDUNGSFEHLER: ${e}`;
        statusEl.style.color = 'var(--c-red)';
      }
    }
  }

  function selectMoviegodsTopDl(filename) {
    if (!filename) return;
    playLcarsBeep(1400, 1800);
    const inp = document.getElementById('pulsecastXdccInput');
    if (inp) inp.value = filename;
    setPulsecastXdccSource('moviegods');
    pulsecastXdccSearch();
  }

  async function pulsecastXdccSearch() {
    const inp = document.getElementById('pulsecastXdccInput');
    const query = inp ? inp.value.trim() : '';
    if (!query) {
      alert('Bitte geben Sie einen Suchbegriff ein.');
      return;
    }

    playLcarsBeep(1200, 1500);
    const statusEl = document.getElementById('pulsecastXdccStatus');
    const tableEl = document.getElementById('pulsecastXdccTable');
    const emptyEl = document.getElementById('pulsecastXdccEmpty');
    const tbody = document.getElementById('pulsecastXdccTbody');

    const isMg = (pulsecastXdccSource === 'moviegods');
    const sourceLabel = isMg ? 'MOVIE GODS IRC (#mg-chat)' : 'XDCC-NETZWERKE';

    if (statusEl) {
      statusEl.style.display = 'block';
      statusEl.textContent = `SCANNE ${sourceLabel} NACH "${query.toUpperCase()}"...`;
      statusEl.style.color = isMg ? 'var(--c-secondary)' : 'var(--c-blue)';
    }
    if (tableEl) tableEl.style.display = 'none';
    if (emptyEl) emptyEl.style.display = 'none';

    try {
      const resp = await fetch(`/api/pulsecast/search?q=${encodeURIComponent(query)}&source=${encodeURIComponent(pulsecastXdccSource)}`, {
        headers: getPulsecastHeaders()
      });

      if (resp.status === 403) {
        initPulsecastSection();
        return;
      }

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        if (statusEl) {
          statusEl.textContent = `SUCHFEHLER: ${err.error || 'Fehler bei der Suche'}`;
          statusEl.style.color = 'var(--c-red)';
        }
        return;
      }

      const data = await resp.json();
      const results = data.results || (Array.isArray(data) ? data : []);

      if (statusEl) {
        statusEl.textContent = `${results.length} PAKET(E) GEFUNDEN [QUELLE: ${isMg ? 'MOVIE GODS' : 'XDCC.EU'}] // FILTER: "${query.toUpperCase()}"`;
        statusEl.style.color = 'var(--c-gold)';
      }

      if (results.length === 0) {
        if (tableEl) tableEl.style.display = 'none';
        if (emptyEl) {
          emptyEl.style.display = 'block';
          emptyEl.textContent = `KEINE PAKETE FÜR "${query.toUpperCase()}" AUF ${isMg ? 'MOVIE GODS' : 'XDCC.EU'} GEFUNDEN`;
        }
        return;
      }

      if (emptyEl) emptyEl.style.display = 'none';
      if (tableEl) tableEl.style.display = 'table';

      let html = '';
      results.forEach(res => {
        const bot = res.botName || 'Bot';
        const pack = res.packNumber || '';
        const file = res.filename || '';
        const sizeStr = res.sizeStr || (res.sizeBytes ? formatBytes(res.sizeBytes) : '--');
        const server = res.server || (isMg ? 'irc.abjects.net' : '');
        const channel = res.channel || (isMg ? '#moviegods' : '');
        const sizeBytes = res.sizeBytes || 0;

        const safeBot = escapeHtml(bot);
        const safePack = escapeHtml(pack);
        const safeFile = escapeHtml(file);
        const safeServer = escapeHtml(server);
        const safeChannel = escapeHtml(channel);

        const accentColor = isMg ? 'var(--c-secondary)' : 'var(--c-blue)';

        html += `
          <tr>
            <td style="font-family:var(--font-family); font-weight:700; color:${accentColor};">${safeBot}</td>
            <td style="font-family:var(--mono-family); font-weight:700; color:var(--c-gold);">#${safePack}</td>
            <td style="font-family:var(--mono-family); font-size:0.85rem; word-break:break-all; color:#fff;" title="${safeFile}">
              ${safeFile}
            </td>
            <td style="font-family:var(--mono-family); color:#44dd88; white-space:nowrap;">${escapeHtml(sizeStr)}</td>
            <td style="font-family:var(--mono-family); font-size:0.75rem; color:#888;">
              ${safeServer ? `<div>${safeServer}</div>` : ''}
              ${safeChannel ? `<div style="color:var(--c-secondary); font-weight:700;">${safeChannel}</div>` : ''}
            </td>
            <td style="text-align:right;">
              <button type="button" class="left-action-btn" onclick="triggerPulsecastXdccDownload('${safeServer}', '${safeChannel}', '${safeBot.replace(/'/g, "\\'")}', '${safePack}', '${safeFile.replace(/'/g, "\\'")}', ${sizeBytes})" style="padding:0.3rem 0.8rem; font-size:0.8rem; border-color:${accentColor}; color:${accentColor}; font-weight:700;">
                <span>⬇️</span> <span>LADEN</span>
              </button>
            </td>
          </tr>
        `;
      });

      if (tbody) tbody.innerHTML = html;
    } catch (e) {
      if (statusEl) {
        statusEl.textContent = `VERBINDUNGSFEHLER: ${e}`;
        statusEl.style.color = 'var(--c-red)';
      }
    }
  }

  async function triggerPulsecastXdccDownload(server, channel, botName, packNumber, filename, expectedSize) {
    playLcarsBeep(1200, 1600);
    const targetChannel = channel || (pulsecastXdccSource === 'moviegods' ? '#moviegods' : '');
    const targetServer = server || (pulsecastXdccSource === 'moviegods' ? 'irc.abjects.net' : '');

    try {
      const resp = await fetch('/api/pulsecast/download/xdcc', {
        method: 'POST',
        headers: getPulsecastHeaders(),
        body: JSON.stringify({
          server: targetServer,
          channel: targetChannel,
          botName: botName,
          packNumber: packNumber,
          filename: filename,
          expectedSize: expectedSize
        })
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        playLcarsAcknowledge();
        alert(`XDCC Download angefordert:\nBot: ${botName}\nPack: #${packNumber}\nChannel: ${targetChannel}\nDatei: ${filename}`);
        switchPulsecastSubtab('downloads');
      } else {
        alert(`XDCC Fehler: ${data.error || 'Fehlgeschlagen'}`);
      }
    } catch (e) {
      alert(`XDCC Fehler: ${e}`);
    }
  }

  // LCARS PLAYER MODAL CONTROLLER
  function openPulsecastPlayerModal(filename, displayTitle) {
    if (!filename) return;
    playLcarsBeep(1200, 1600);
    const modal = document.getElementById('pulsecastPlayerModal');
    const titleEl = document.getElementById('pulsecastPlayerModalTitle');
    const metaEl = document.getElementById('pulsecastPlayerModalMeta');
    const inputEl = document.getElementById('pulsecastPlayerStreamUrlInput');
    const webPlayerContainer = document.getElementById('pulsecastWebPlayerContainer');
    const videoEl = document.getElementById('pulsecastWebPlayerVideo');
    const m3uBtn = document.getElementById('pulsecastM3uDownloadBtn');

    const cleanTitle = displayTitle || filename;
    currentPulsecastFilename = filename;
    currentPulsecastDisplayTitle = cleanTitle;
    currentPulsecastAudioTranscode = false;
    currentPulsecastNeedsTranscode = false;

    if (titleEl) titleEl.textContent = cleanTitle;
    if (metaEl) metaEl.textContent = `DATEI: ${filename} // HTTP RANGE NATIVE STREAM`;

    const code = sessionStorage.getItem('lcars_auth_code') || (typeof currentAuthCode !== 'undefined' ? currentAuthCode : '');
    const cleanFn = (filename || '').replace(/^[/]+/, '');
    const streamUrl = `${window.location.origin}/api/pulsecast/media/stream/${encodeURI(cleanFn)}${code ? `?code=${encodeURIComponent(code)}` : ''}`;
    currentPulsecastStreamUrl = streamUrl;

    if (inputEl) inputEl.value = streamUrl;

    // 1-Click M3U playlist download URL
    const safeTitle = cleanTitle.replace(/[^\\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'stream';
    const m3uUrl = `${window.location.origin}/api/pulsecast/media/stream.m3u?filename=${encodeURIComponent(cleanFn)}${code ? `&code=${encodeURIComponent(code)}` : ''}&title=${encodeURIComponent(cleanTitle)}`;
    if (m3uBtn) {
      m3uBtn.href = m3uUrl;
      m3uBtn.download = `${safeTitle}.m3u`;
    }

    // Direct app protocol schemes
    const vlcBtn = document.getElementById('playerBtnVlc');
    if (vlcBtn) vlcBtn.href = `vlc://${streamUrl}`;

    const potBtn = document.getElementById('playerBtnPotPlayer');
    if (potBtn) potBtn.href = `potplayer://${streamUrl}`;

    const iinaBtn = document.getElementById('playerBtnIina');
    if (iinaBtn) iinaBtn.href = `iina://weblink?url=${encodeURIComponent(streamUrl)}`;

    const nplayerBtn = document.getElementById('playerBtnNplayer');
    if (nplayerBtn) nplayerBtn.href = `nplayer-${streamUrl}`;

    // Reset web player container
    if (webPlayerContainer) webPlayerContainer.style.display = 'none';
    if (videoEl) {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
    }

    if (modal) modal.style.display = 'flex';
  }

  function closePulsecastPlayerModal() {
    playLcarsBeep(500, 300);
    const modal = document.getElementById('pulsecastPlayerModal');
    const videoEl = document.getElementById('pulsecastWebPlayerVideo');
    if (videoEl) {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
    }
    currentPulsecastAudioTranscode = false;
    currentPulsecastNeedsTranscode = false;
    if (modal) modal.style.display = 'none';
  }

  function handlePulsecastPlayerModalBackdropClick(e) {
    if (e.target && e.target.id === 'pulsecastPlayerModal') {
      closePulsecastPlayerModal();
    }
  }

  async function togglePulsecastWebPlayer(show) {
    const container = document.getElementById('pulsecastWebPlayerContainer');
    const videoEl = document.getElementById('pulsecastWebPlayerVideo');
    if (!container || !videoEl) return;
    if (show) {
      playLcarsBeep(1100, 1400);
      container.style.display = 'flex';

      const code = sessionStorage.getItem('lcars_auth_code') || (typeof currentAuthCode !== 'undefined' ? currentAuthCode : '');
      const cleanFn = (currentPulsecastFilename || '').replace(/^[/]+/, '');

      updatePulsecastAudioUI(true, '🔍 Analysiere Audio-Codecs via PulseCast Probe...');

      let needsTranscode = false;
      try {
        const probeUrl = `/api/pulsecast/media/probe/${encodeURI(cleanFn)}${code ? `?code=${encodeURIComponent(code)}` : ''}`;
        const res = await fetch(probeUrl, {
          headers: getPulsecastHeaders()
        });
        if (res.ok) {
          const data = await res.json();
          needsTranscode = !!data.needsAudioTranscode;
        }
      } catch (err) {
        console.warn('PulseCast Probe fehlgeschlagen, nutze Standard:', err);
      }

      currentPulsecastNeedsTranscode = needsTranscode;
      currentPulsecastAudioTranscode = needsTranscode;
      loadPulsecastVideoSource(false);
    } else {
      playLcarsBeep(700, 400);
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
      container.style.display = 'none';
    }
  }

  function loadPulsecastVideoSource(preserveTime = false) {
    const videoEl = document.getElementById('pulsecastWebPlayerVideo');
    if (!videoEl || !currentPulsecastFilename) return;

    const code = sessionStorage.getItem('lcars_auth_code') || (typeof currentAuthCode !== 'undefined' ? currentAuthCode : '');
    const cleanFn = (currentPulsecastFilename || '').replace(/^[/]+/, '');

    let targetSrc = '';
    if (currentPulsecastAudioTranscode) {
      targetSrc = `${window.location.origin}/api/pulsecast/media/transcode/${encodeURI(cleanFn)}${code ? `?code=${encodeURIComponent(code)}` : ''}`;
    } else {
      targetSrc = `${window.location.origin}/api/pulsecast/media/stream/${encodeURI(cleanFn)}${code ? `?code=${encodeURIComponent(code)}` : ''}`;
    }

    const prevTime = preserveTime ? (videoEl.currentTime || 0) : 0;
    videoEl.src = targetSrc;
    if (prevTime > 0) {
      videoEl.onloadedmetadata = () => {
        try { videoEl.currentTime = prevTime; } catch (_) {}
        videoEl.onloadedmetadata = null;
      };
    }
    videoEl.play().catch(e => console.log('Autoplay info:', e));
    updatePulsecastAudioUI();
  }

  function togglePulsecastAudioMode() {
    playLcarsBeep(1200, 1500);
    currentPulsecastAudioTranscode = !currentPulsecastAudioTranscode;
    loadPulsecastVideoSource(true);
  }

  function updatePulsecastAudioUI(probing = false, probingText = '') {
    const toggleBtn = document.getElementById('pulsecastAudioModeToggle');
    const hintEl = document.getElementById('pulsecastAudioStatusHint');

    if (probing) {
      if (hintEl) {
        hintEl.innerHTML = probingText || '🔍 Audio-Codecs werden geprüft...';
        hintEl.style.color = 'var(--c-gold)';
      }
      return;
    }

    if (toggleBtn) {
      if (currentPulsecastAudioTranscode) {
        toggleBtn.innerHTML = '🔊 TON: AAC (KOMPATIBEL)';
        toggleBtn.style.background = 'rgba(68,221,136,0.18)';
        toggleBtn.style.color = '#44dd88';
        toggleBtn.style.borderColor = '#44dd88';
      } else {
        toggleBtn.innerHTML = '🎬 TON: ORIGINAL (NATIV)';
        toggleBtn.style.background = 'rgba(255,153,0,0.18)';
        toggleBtn.style.color = 'var(--c-butterscotch)';
        toggleBtn.style.borderColor = 'var(--c-butterscotch)';
      }
    }

    if (hintEl) {
      if (currentPulsecastAudioTranscode) {
        hintEl.innerHTML = '🔊 Audio-Transcoding aktiv (AAC Stereo/5.1 für ruckelfreien Browser-Ton)';
        hintEl.style.color = '#44dd88';
      } else {
        if (currentPulsecastNeedsTranscode) {
          hintEl.innerHTML = '🎬 Nativer Originalstream aktiv ⚠️ (Achtung: Diese Datei enthält AC3/DTS und bleibt im Browser ohne Transcoding vermutlich stumm!)';
          hintEl.style.color = 'var(--c-primary)';
        } else {
          hintEl.innerHTML = '🎬 Nativer Originalstream aktiv (Browser-kompatibler Ton)';
          hintEl.style.color = '#888';
        }
      }
    }
  }

  function copyPulsecastStreamUrl() {
    playLcarsBeep(1300, 1700);
    if (!currentPulsecastStreamUrl) return;
    navigator.clipboard.writeText(currentPulsecastStreamUrl).then(() => {
      const badge = document.getElementById('pulsecastCopySuccessBadge');
      if (badge) {
        badge.style.display = 'inline';
        setTimeout(() => { badge.style.display = 'none'; }, 3000);
      }
    }).catch(err => {
      const inp = document.getElementById('pulsecastPlayerStreamUrlInput');
      if (inp) {
        inp.select();
        document.execCommand('copy');
        const badge = document.getElementById('pulsecastCopySuccessBadge');
        if (badge) {
          badge.style.display = 'inline';
          setTimeout(() => { badge.style.display = 'none'; }, 3000);
        }
      }
    });
  }

  function openPulsecastStreamInTab() {
    playLcarsBeep(1200, 1500);
    if (currentPulsecastStreamUrl) {
      window.open(currentPulsecastStreamUrl, '_blank');
    }
  }

  // ==========================================================================
  // DEV-TEAM KANBAN WORKFLOW CONTROLLER
  // ==========================================================================
  // DEV-TEAM CONTROLLER (HERMES KANBAN INTEGRATION)
  // ==========================================================================
  var lastDevteamTasksFingerprint = '';
  var lastDevteamStatsFingerprint = '';
  var devteamRefreshInterval = null;
  var isDevteamDispatching = false;
  var isDevteamCreatingTask = false;
  var currentDevteamBoardFilter = 'all'; // 'all', 'dev-team', 'dev-team-free', 'solarexplorer', etc.
  var devteamAvailableBoards = [];

  function setDevteamBoardFilter(filter) {
    currentDevteamBoardFilter = filter;
    playLcarsBeep(750, 1100);

    const container = document.getElementById('devteamBoardFilterContainer');
    if (container) {
      const buttons = container.querySelectorAll('button[data-board]');
      buttons.forEach(btn => {
        const b = btn.getAttribute('data-board');
        const isActive = (b === filter);
        const isFree = (b === 'dev-team-free' || b === 'solarexplorer' || btn.getAttribute('data-is-free') === 'true');
        if (isActive) {
          if (b === 'all') {
            btn.style.background = 'var(--c-butterscotch)';
            btn.style.color = '#000';
          } else if (isFree) {
            btn.style.background = '#00e5ff';
            btn.style.color = '#000';
          } else {
            btn.style.background = 'var(--c-gold)';
            btn.style.color = '#000';
          }
        } else {
          btn.style.background = 'transparent';
          btn.style.color = isFree ? '#00e5ff' : '#aaa';
        }
      });
    }

    lastDevteamTasksFingerprint = '';
    lastDevteamStatsFingerprint = '';
    fetchDevteamData(true);
  }

  async function loadDevteamBoards() {
    try {
      const resp = await fetch('/api/devteam/boards');
      if (!resp.ok) return;
      const boards = await resp.json();
      if (!Array.isArray(boards)) return;
      devteamAvailableBoards = boards;

      const container = document.getElementById('devteamBoardFilterContainer');
      if (container) {
        let html = `
          <button type="button" id="devteamFilterAll" data-board="all" onclick="setDevteamBoardFilter('all')" class="left-action-btn"
                  style="border-radius:14px; border:none; padding:0.25rem 0.75rem; font-size:0.78rem; font-weight:700; ${currentDevteamBoardFilter === 'all' ? 'background:var(--c-butterscotch); color:#000;' : 'background:transparent; color:#aaa;'} cursor:pointer;">
            ALLE
          </button>
        `;
        boards.forEach(b => {
          const isActive = (currentDevteamBoardFilter === b.key);
          const isFree = !!b.is_free;
          let label = escapeHtml(b.name ? b.name.toUpperCase() : b.key.toUpperCase());
          if (b.key === 'dev-team') label = 'DEV-TEAM';
          else if (b.key === 'dev-team-free') label = '⚡ FREE-DEV';
          else if (b.key === 'solarexplorer') label = '🚀 SOLAR EXPLORER';
          else if (isFree) label = '⚡ ' + label;

          let bg = 'transparent';
          let color = isFree ? '#00e5ff' : '#aaa';
          if (isActive) {
            bg = isFree ? '#00e5ff' : 'var(--c-gold)';
            color = '#000';
          }

          html += `
            <button type="button" id="devteamFilter_${escapeHtml(b.key)}" data-board="${escapeHtml(b.key)}" data-is-free="${isFree ? 'true' : 'false'}" onclick="setDevteamBoardFilter('${escapeHtml(b.key)}')" class="left-action-btn"
                    style="border-radius:14px; border:none; padding:0.25rem 0.75rem; font-size:0.78rem; font-weight:700; background:${bg}; color:${color}; cursor:pointer;">
              ${label}
            </button>
          `;
        });
        container.innerHTML = html;
      }

      // Synchronize modal board selector
      const modalSelect = document.getElementById('devteamFormBoard');
      if (modalSelect) {
        const curVal = modalSelect.value;
        let selectHtml = '';
        boards.forEach(b => {
          const isFree = !!b.is_free;
          let label = escapeHtml(b.name) + ` (${escapeHtml(b.key)})`;
          if (b.key === 'dev-team-free') label = 'Free-Dev-Team (dev-team-free)';
          else if (b.key === 'solarexplorer') label = 'Solar Explorer (solarexplorer)';
          else if (b.key === 'dev-team') label = 'Standard (dev-team)';

          selectHtml += `<option value="${escapeHtml(b.key)}" ${isFree ? 'style="color:#00e5ff;"' : ''}>${label}</option>`;
        });
        modalSelect.innerHTML = selectHtml;
        if (curVal && boards.some(b => b.key === curVal)) {
          modalSelect.value = curVal;
        }
      }
    } catch (e) {
      console.warn('Fehler beim Laden der Devteam Boards:', e);
    }
  }

  function onDevteamModalBoardChange(boardVal) {
    const assigneeEl = document.getElementById('devteamFormAssignee');
    if (!assigneeEl) return;
    const isFree = (boardVal === 'dev-team-free' || boardVal === 'solarexplorer' || (boardVal && boardVal.includes('free')) || devteamAvailableBoards.some(b => b.key === boardVal && b.is_free));
    if (isFree) {
      assigneeEl.value = 'free-coder';
    } else if (assigneeEl.value.startsWith('free-')) {
      assigneeEl.value = 'coder';
    }
  }

  function getDevteamAssigneeColor(assignee) {
    if (!assignee) return 'var(--c-primary)';
    const a = String(assignee).toLowerCase();
    if (a.startsWith('free-')) return '#00e5ff';
    if (a === 'jennifer') return '#d47aff';
    if (a === 'coder') return 'var(--c-blue)';
    if (a === 'qa') return 'var(--c-gold)';
    if (a === 'reviewer') return 'var(--c-red)';
    if (a === 'devops') return '#ff9900';
    return 'var(--c-secondary)';
  }

  function getDevteamAssigneeBg(assignee) {
    if (!assignee) return 'rgba(235, 148, 58, 0.15)';
    const a = String(assignee).toLowerCase();
    if (a.startsWith('free-')) return 'rgba(0, 229, 255, 0.18)';
    if (a === 'jennifer') return 'rgba(212, 122, 255, 0.2)';
    if (a === 'coder') return 'rgba(136, 153, 255, 0.18)';
    if (a === 'qa') return 'rgba(255, 204, 102, 0.18)';
    if (a === 'reviewer') return 'rgba(207, 79, 79, 0.18)';
    if (a === 'devops') return 'rgba(255, 153, 0, 0.2)';
    return 'rgba(186, 164, 229, 0.18)';
  }

  function getDevteamStatusDotColor(status) {
    if (!status) return '#888888';
    const s = String(status).toLowerCase();
    if (s === 'done' || s === 'completed') return '#00e676';
    if (s === 'running') return '#00d2ff';
    if (s === 'blocked') return '#ff5252';
    if (s === 'ready') return '#ea9c72';
    if (s === 'triage') return '#baa4e5';
    return '#888888';
  }

  function formatDevteamTimestamp(ts) {
    if (!ts) return '--';
    try {
      const d = new Date(Number(ts) * 1000);
      if (isNaN(d.getTime())) return String(ts);
      return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) + ' ' +
             d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (e) {
      return String(ts);
    }
  }

  async function fetchDevteamData(force) {
    try {
      if (force || devteamAvailableBoards.length === 0) {
        await loadDevteamBoards();
      }
      const q = encodeURIComponent(currentDevteamBoardFilter);
      const [tasksRes, statsRes] = await Promise.all([
        fetch(`/api/devteam/tasks?board=${q}`),
        fetch(`/api/devteam/stats?board=${q}`)
      ]);

      if (statsRes.ok) {
        const stats = await statsRes.json();
        const statsFp = `${stats.total}:${stats.running}:${stats.blocked}:${stats.done}:${currentDevteamBoardFilter}`;
        if (statsFp !== lastDevteamStatsFingerprint || force) {
          lastDevteamStatsFingerprint = statsFp;
          renderDevteamStats(stats);
        }
      }

      if (tasksRes.ok) {
        const tasks = await tasksRes.json();
        const tasksFp = Array.isArray(tasks) ? tasks.map(t => `${t.id}:${t.status}:${t.assignee}:${t.title}:${t.started_at || ''}:${t.completed_at || ''}:${t.board || ''}`).join('|') : '';
        if (tasksFp !== lastDevteamTasksFingerprint || force) {
          lastDevteamTasksFingerprint = tasksFp;
          renderDevteamBoard(Array.isArray(tasks) ? tasks : []);
        }
      }

      const syncEl = document.getElementById('devteamLastSyncText');
      if (syncEl) {
        const now = new Date();
        syncEl.textContent = 'SYNC: ' + now.toLocaleTimeString('de-DE');
      }
    } catch (e) {
      console.warn('Fehler beim Laden der DEV-TEAM Daten:', e);
    }
  }

  function renderDevteamStats(stats) {
    const totalEl = document.getElementById('devteamStatTotal');
    const runningEl = document.getElementById('devteamStatRunning');
    const blockedEl = document.getElementById('devteamStatBlocked');
    const doneEl = document.getElementById('devteamStatDone');
    const blockedBadge = document.getElementById('devteamStatBlockedBadge');

    if (totalEl) totalEl.textContent = stats.total ?? 0;
    if (runningEl) runningEl.textContent = stats.running ?? 0;
    if (blockedEl) blockedEl.textContent = stats.blocked ?? 0;
    if (doneEl) doneEl.textContent = stats.done ?? 0;

    if (blockedBadge) {
      if ((stats.blocked || 0) > 0) {
        blockedBadge.textContent = '⚠️ ' + stats.blocked + ' BLOCKIERT';
        blockedBadge.style.background = 'var(--c-red)';
        blockedBadge.style.color = '#ffffff';
      } else {
        blockedBadge.textContent = 'KEINE BLOCKER';
        blockedBadge.style.background = 'rgba(255,255,255,0.08)';
        blockedBadge.style.color = '#aaaaaa';
      }
    }
  }

  window.toggleDevteamCardDetails = function(taskId) {
    const el = document.getElementById('devteamCardDetails-' + taskId);
    const icon = document.getElementById('devteamExpandIcon-' + taskId);
    if (!el) return;
    if (el.style.display === 'none' || !el.style.display) {
      el.style.display = 'block';
      if (icon) icon.textContent = '▼';
    } else {
      el.style.display = 'none';
      if (icon) icon.textContent = '▶';
    }
  };

  function renderDevteamBoard(tasks) {
    const columns = {
      'ready': document.getElementById('devteamCol-ready'),
      'running': document.getElementById('devteamCol-running'),
      'blocked': document.getElementById('devteamCol-blocked'),
      'done': document.getElementById('devteamCol-done'),
      'triage': document.getElementById('devteamCol-triage')
    };

    const counts = { 'ready': 0, 'running': 0, 'blocked': 0, 'done': 0, 'triage': 0 };
    const htmls = { 'ready': '', 'running': '', 'blocked': '', 'done': '' };

    tasks.forEach(task => {
      let rawStatus = (task.status || '').toLowerCase();
      let colKey = 'ready';
      if (rawStatus === 'running' || rawStatus === 'in_progress' || rawStatus === 'active') {
        colKey = 'running';
      } else if (rawStatus === 'blocked' || rawStatus === 'failed' || rawStatus === 'crashed') {
        colKey = 'blocked';
      } else if (rawStatus === 'done' || rawStatus === 'completed') {
        colKey = 'done';
      } else {
        colKey = 'ready';
      }

      counts[colKey] = (counts[colKey] || 0) + 1;

      const bName = String(task.board || '').toLowerCase();
      const aName = String(task.assignee || '').toLowerCase();
      const isSolar = (bName === 'solarexplorer');
      const isFreeDev = (bName === 'dev-team-free');
      const isFreeAssignee = aName.startsWith('free-');
      const isCyan = (isSolar || isFreeDev || isFreeAssignee);

      const aColor = getDevteamAssigneeColor(task.assignee);
      const aBg = getDevteamAssigneeBg(task.assignee);
      const dotColor = getDevteamStatusDotColor(task.status);
      const isRunning = (colKey === 'running');

      const borderLeft = isCyan ? '5px solid #00e5ff' : `5px solid ${aColor}`;
      const borderBox = isCyan ? 'border: 1px solid rgba(0, 229, 255, 0.45);' : 'border: 1px solid rgba(255, 255, 255, 0.08);';
      const boxShadow = isCyan ? 'box-shadow: 0 0 10px rgba(0, 229, 255, 0.18);' : '';

      let badgeHtml = '';
      if (isSolar) {
        badgeHtml = `<span style="display:inline-block; font-size:0.68rem; font-weight:800; font-family:var(--mono-family); padding:0.1rem 0.4rem; border-radius:3px; background:rgba(0, 229, 255, 0.2); color:#00e5ff; border:1px solid #00e5ff88; letter-spacing:0.04em;">🚀 SOLAR EXPLORER</span>`;
      } else if (isFreeDev || isFreeAssignee) {
        badgeHtml = `<span style="display:inline-block; font-size:0.68rem; font-weight:800; font-family:var(--mono-family); padding:0.1rem 0.4rem; border-radius:3px; background:rgba(0, 229, 255, 0.2); color:#00e5ff; border:1px solid #00e5ff88; letter-spacing:0.04em;">⚡ FREE DEV</span>`;
      } else if (task.board && bName !== 'dev-team') {
        badgeHtml = `<span style="display:inline-block; font-size:0.68rem; font-weight:800; font-family:var(--mono-family); padding:0.1rem 0.4rem; border-radius:3px; background:rgba(255, 204, 102, 0.15); color:var(--c-butterscotch); border:1px solid rgba(255, 204, 102, 0.3); letter-spacing:0.04em;">${escapeHtml(task.board.toUpperCase())}</span>`;
      }

      // Laufzeit & Turns
      const turns = (typeof task.turns === 'number') ? task.turns : (task.heartbeat_count || (colKey === 'done' ? (task.run_count || 1) : (isRunning ? 1 : 0)));
      const maxTurns = task.goal_max_turns || (task.goal_mode ? 40 : 20);
      let runtimeStr = '';
      if (task.started_at) {
        const end = task.completed_at ? Number(task.completed_at) : (isRunning ? Math.floor(Date.now() / 1000) : null);
        if (end && end >= Number(task.started_at)) {
          const diff = end - Number(task.started_at);
          const m = Math.floor(diff / 60);
          const s = diff % 60;
          runtimeStr = `${m}m ${s}s`;
        }
      }

      const summaryText = task.result || task.body || 'Keine Beschreibung hinterlegt.';

      htmls[colKey] += `
        <div class="devteam-task-card" onclick="openDevteamTaskModal('${escapeHtml(task.id)}', '${escapeHtml(task.board || '')}')"
             style="background:#1a1a2e; ${borderBox} border-left:${borderLeft}; border-radius:0 8px 8px 0; padding:0.75rem; cursor:pointer; transition:transform 0.15s, border-color 0.15s; display:flex; flex-direction:column; gap:0.4rem; ${boxShadow}">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <div style="display:flex; align-items:center; gap:0.4rem;">
              <span class="devteam-task-id" style="font-family:var(--mono-family); font-size:0.78rem; color:var(--c-butterscotch); font-weight:800; letter-spacing:0.04em;">#${escapeHtml(task.id)}</span>
              ${badgeHtml}
            </div>
            <div class="devteam-status-badge ${isRunning ? 'pulse' : ''}" style="display:inline-flex; align-items:center; gap:5px; background:rgba(0,0,0,0.55); padding:0.18rem 0.55rem; border-radius:12px; border:1px solid ${dotColor}66;">
              <span style="display:inline-block; width:7px; height:7px; border-radius:50%; background:${dotColor}; box-shadow:0 0 6px ${dotColor}; ${isRunning ? 'animation:lcarsPulse 1.2s infinite ease-in-out;' : ''}"></span>
              <span style="font-size:0.7rem; font-family:var(--mono-family); font-weight:700; color:${dotColor}; text-transform:uppercase; letter-spacing:0.04em;">${escapeHtml(task.status)}</span>
            </div>
          </div>
          <div style="font-weight:700; font-size:0.88rem; color:#fff; line-height:1.3; overflow:hidden; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;">
            ${escapeHtml(task.title)}
          </div>
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.35rem; margin-top:0.25rem;">
            <span class="devteam-agent-badge" style="display:inline-flex; align-items:center; font-size:0.72rem; font-weight:800; font-family:var(--mono-family); text-transform:uppercase; padding:0.18rem 0.55rem; border-radius:10px 4px 4px 10px; background:${aBg}; color:${aColor}; border:1px solid ${aColor}55; letter-spacing:0.04em;">
              AGENT // ${escapeHtml(task.assignee || 'UNASSIGNED')}
            </span>
            <span class="devteam-turns-badge" style="display:inline-flex; align-items:center; gap:4px; font-size:0.7rem; font-family:var(--mono-family); font-weight:700; padding:0.18rem 0.5rem; border-radius:4px; background:rgba(255,255,255,0.06); color:var(--c-butterscotch); border:1px solid rgba(255,204,102,0.25);">
              <span>🔄</span> <span>Turns: ${turns}/${maxTurns}</span>
              ${runtimeStr ? `<span style="color:#aaa; margin-left:3px;">⏱️ ${runtimeStr}</span>` : ''}
            </span>
          </div>
          <!-- Aufklappbare Details / Summary -->
          <div style="display:flex; justify-content:space-between; align-items:center; margin-top:0.35rem; padding-top:0.35rem; border-top:1px solid rgba(255,255,255,0.07);">
            <button type="button" class="devteam-expand-btn" onclick="event.stopPropagation(); window.toggleDevteamCardDetails('${escapeHtml(task.id)}')"
                    style="background:none; border:none; color:var(--c-blue); font-family:var(--mono-family); font-size:0.72rem; font-weight:700; cursor:pointer; padding:2px 4px; display:inline-flex; align-items:center; gap:4px;">
              <span id="devteamExpandIcon-${escapeHtml(task.id)}">▶</span> <span>DETAILS / SUMMARY</span>
            </button>
            <button type="button" onclick="event.stopPropagation(); openDevteamTaskModal('${escapeHtml(task.id)}', '${escapeHtml(task.board || '')}')"
                    style="background:none; border:none; color:#888; font-family:var(--mono-family); font-size:0.7rem; cursor:pointer; padding:2px 4px;">
              INSPEKTOR ↗
            </button>
          </div>
          <div id="devteamCardDetails-${escapeHtml(task.id)}" class="devteam-card-details" style="display:none; margin-top:0.4rem; padding:0.5rem; background:rgba(0,0,0,0.5); border-radius:6px; border:1px solid rgba(255,255,255,0.08); font-size:0.73rem; font-family:var(--mono-family); color:#ccc; line-height:1.4;">
            <div style="color:var(--c-gold); font-weight:700; margin-bottom:0.25rem;">SUMMARY / PROTOKOLL:</div>
            <div style="white-space:pre-wrap; word-break:break-word; max-height:130px; overflow-y:auto; color:#ddd; font-size:0.72rem; padding:0.3rem 0.45rem; background:rgba(255,255,255,0.03); border-radius:4px; margin-bottom:0.35rem; border:1px solid rgba(255,255,255,0.05);">${escapeHtml(summaryText)}</div>
            ${task.workspace ? `<div style="font-size:0.7rem; color:#888; word-break:break-all; margin-bottom:0.2rem;">📁 <strong>Workspace:</strong> ${escapeHtml(task.workspace)}</div>` : ''}
            <div style="font-size:0.68rem; color:#777;">Erstellt: ${formatDevteamTimestamp(task.created_at)}${task.completed_at ? ' // Abgeschlossen: ' + formatDevteamTimestamp(task.completed_at) : ''}</div>
          </div>
        </div>
      `;
    });

    ['ready', 'running', 'blocked', 'done'].forEach(key => {
      const colEl = columns[key];
      const countEl = document.getElementById('devteamColCount-' + key);
      if (countEl) countEl.textContent = counts[key] || 0;
      if (colEl) {
        if (counts[key] === 0) {
          colEl.innerHTML = '<div style="text-align:center; padding:1.5rem 0.5rem; color:#666; font-size:0.8rem; font-style:italic;">Keine Tasks</div>';
        } else {
          colEl.innerHTML = htmls[key];
        }
      }
    });
    if (columns['triage']) columns['triage'].innerHTML = '';
    const triageCountEl = document.getElementById('devteamColCount-triage');
    if (triageCountEl) triageCountEl.textContent = '0';
  }

  async function openDevteamTaskModal(taskId, boardName) {
    playLcarsBeep(880, 1400);
    const modal = document.getElementById('devteamDetailModal');
    const modalTitle = document.getElementById('devteamDetailModalTitle');
    const modalBody = document.getElementById('devteamDetailModalBody');
    if (!modal || !modalBody) return;

    if (modalTitle) modalTitle.textContent = 'TASK DETAIL // #' + taskId;
    modalBody.innerHTML = '<div style="padding:2rem; text-align:center; color:#aaa; font-family:var(--mono-family);">Lade Task Details...</div>';
    modal.style.display = 'flex';

    try {
      const bParam = boardName ? `?board=${encodeURIComponent(boardName)}` : '';
      const resp = await fetch('/api/devteam/task/' + encodeURIComponent(taskId) + bParam);
      if (!resp.ok) {
        modalBody.innerHTML = '<div style="padding:2rem; color:var(--c-red); font-family:var(--mono-family);">Fehler beim Laden des Tasks (Status ' + resp.status + ')</div>';
        return;
      }
      const t = await resp.json();
      const aColor = getDevteamAssigneeColor(t.assignee);
      const aBg = getDevteamAssigneeBg(t.assignee);
      const dotColor = getDevteamStatusDotColor(t.status);
      const bName = String(t.board || '').toLowerCase();
      const aName = String(t.assignee || '').toLowerCase();
      const isSolar = (bName === 'solarexplorer');
      const isFreeDev = (bName === 'dev-team-free');
      const isFreeAssignee = aName.startsWith('free-');

      let boardBadge = '';
      if (isSolar) {
        boardBadge = `<span style="display:inline-block; font-size:0.75rem; font-weight:800; font-family:var(--mono-family); padding:0.2rem 0.6rem; border-radius:4px; background:rgba(0, 229, 255, 0.2); color:#00e5ff; border:1px solid #00e5ff88;">🚀 SOLAR EXPLORER</span>`;
      } else if (isFreeDev) {
        boardBadge = `<span style="display:inline-block; font-size:0.75rem; font-weight:800; font-family:var(--mono-family); padding:0.2rem 0.6rem; border-radius:4px; background:rgba(0, 229, 255, 0.2); color:#00e5ff; border:1px solid #00e5ff88;">⚡ FREE DEV</span>`;
      } else if (isFreeAssignee) {
        boardBadge = `<span style="display:inline-block; font-size:0.75rem; font-weight:800; font-family:var(--mono-family); padding:0.2rem 0.6rem; border-radius:4px; background:rgba(0, 229, 255, 0.2); color:#00e5ff; border:1px solid #00e5ff88;">⚡ FREE DEV (${escapeHtml((t.board || '').toUpperCase())})</span>`;
      } else {
        boardBadge = `<span style="display:inline-block; font-size:0.75rem; font-weight:700; font-family:var(--mono-family); padding:0.2rem 0.6rem; border-radius:4px; background:rgba(255, 204, 102, 0.15); color:var(--c-butterscotch); border:1px solid rgba(255, 204, 102, 0.3);">${escapeHtml((t.board || 'DEV-TEAM').toUpperCase())}</span>`;
      }

      let eventsHtml = '<div style="color:#777; font-size:0.8rem; font-style:italic;">Keine Events vorhanden</div>';
      if (Array.isArray(t.events) && t.events.length > 0) {
        eventsHtml = '<div style="display:flex; flex-direction:column; gap:0.4rem;">';
        t.events.forEach(ev => {
          let payloadStr = '';
          if (ev.payload) {
            try {
              const p = typeof ev.payload === 'string' ? JSON.parse(ev.payload) : ev.payload;
              if (p.summary) payloadStr = p.summary;
              else if (p.error) payloadStr = 'Fehler: ' + p.error;
              else payloadStr = JSON.stringify(p);
            } catch (e) {
              payloadStr = String(ev.payload);
            }
          }
          eventsHtml += `
            <div style="background:rgba(255,255,255,0.03); border-left:3px solid var(--c-primary); border-radius:0 4px 4px 0; padding:0.4rem 0.6rem; font-family:var(--mono-family); font-size:0.78rem;">
              <div style="display:flex; justify-content:space-between; color:#aaa; margin-bottom:2px;">
                <span style="font-weight:700; color:var(--c-gold); text-transform:uppercase;">${escapeHtml(ev.kind || 'EVENT')}</span>
                <span>${formatDevteamTimestamp(ev.created_at)}</span>
              </div>
              ${payloadStr ? `<div style="color:#e0e0e0; word-break:break-word;">${escapeHtml(payloadStr)}</div>` : ''}
            </div>
          `;
        });
        eventsHtml += '</div>';
      }

      let commentsHtml = '<div style="color:#777; font-size:0.8rem; font-style:italic;">Keine Kommentare vorhanden</div>';
      if (Array.isArray(t.comments) && t.comments.length > 0) {
        commentsHtml = '<div style="display:flex; flex-direction:column; gap:0.5rem;">';
        t.comments.forEach(cm => {
          commentsHtml += `
            <div style="background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.08); border-radius:4px; padding:0.6rem;">
              <div style="display:flex; justify-content:space-between; margin-bottom:0.3rem; font-family:var(--mono-family); font-size:0.78rem; color:var(--c-blue);">
                <span style="font-weight:700;">${escapeHtml(cm.author || 'ANONYM')}</span>
                <span style="color:#888;">${formatDevteamTimestamp(cm.created_at)}</span>
              </div>
              <div style="font-size:0.85rem; color:#e0e0e0; white-space:pre-wrap; word-break:break-word;">${escapeHtml(cm.body || '')}</div>
            </div>
          `;
        });
        commentsHtml += '</div>';
      }

      modalBody.innerHTML = `
        <div style="margin-bottom:1.25rem;">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.75rem;">
            <div style="display:flex; align-items:center; gap:0.5rem; flex-wrap:wrap;">
              ${boardBadge}
              <span style="display:inline-block; font-size:0.8rem; font-weight:700; font-family:var(--mono-family); text-transform:uppercase; padding:0.2rem 0.6rem; border-radius:4px; background:${aBg}; color:${aColor}; border:1px solid ${aColor}44;">
                ${escapeHtml(t.assignee || 'UNASSIGNED')}
              </span>
              <span style="display:inline-flex; align-items:center; gap:6px; font-size:0.8rem; font-family:var(--mono-family); text-transform:uppercase; padding:0.2rem 0.6rem; border-radius:4px; background:rgba(255,255,255,0.06); color:#fff;">
                <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${dotColor};"></span>
                ${escapeHtml(t.status)}
              </span>
              <span style="font-size:0.8rem; font-family:var(--mono-family); color:#888;">PRIO: ${t.priority ?? 0}</span>
            </div>
            <span style="font-family:var(--mono-family); font-size:0.8rem; color:#888;">ID: #${escapeHtml(t.id)}</span>
          </div>

          <h3 style="color:#fff; font-size:1.25rem; font-weight:700; margin:0.5rem 0 1rem 0; line-height:1.35;">
            ${escapeHtml(t.title)}
          </h3>

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(200px, 1fr)); gap:0.6rem; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.08); border-radius:6px; padding:0.75rem; margin-bottom:1.25rem; font-family:var(--mono-family); font-size:0.78rem;">
            <div><span style="color:#888;">Erstellt:</span> <span style="color:#ddd;">${formatDevteamTimestamp(t.created_at)}</span></div>
            <div><span style="color:#888;">Gestartet:</span> <span style="color:#ddd;">${formatDevteamTimestamp(t.started_at)}</span></div>
            <div><span style="color:#888;">Beendet:</span> <span style="color:#ddd;">${formatDevteamTimestamp(t.completed_at)}</span></div>
            <div style="grid-column:1 / -1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(t.workspace || '')}">
              <span style="color:#888;">Workspace:</span> <span style="color:var(--c-blue);">${escapeHtml(t.workspace || '--')}</span>
            </div>
          </div>

          <div style="margin-bottom:1.25rem;">
            <div style="font-size:0.85rem; font-weight:700; color:var(--c-secondary); margin-bottom:0.4rem; letter-spacing:0.05em;">BESCHREIBUNG</div>
            <div style="background:#07070b; border:1px solid rgba(255,255,255,0.1); border-radius:6px; padding:0.85rem; font-family:var(--mono-family); font-size:0.82rem; line-height:1.55; white-space:pre-wrap; word-break:break-word; color:#e0e0e0; max-height:220px; overflow-y:auto;">
              ${escapeHtml(t.body || 'Keine Beschreibung vorhanden.')}
            </div>
          </div>

          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(300px, 1fr)); gap:1rem;">
            <div>
              <div style="font-size:0.85rem; font-weight:700; color:var(--c-gold); margin-bottom:0.4rem; letter-spacing:0.05em;">TIMELINE // EVENTS (LETZTE 10)</div>
              <div style="max-height:240px; overflow-y:auto; padding-right:4px;">
                ${eventsHtml}
              </div>
            </div>
            <div>
              <div style="font-size:0.85rem; font-weight:700; color:var(--c-blue); margin-bottom:0.4rem; letter-spacing:0.05em;">KOMMENTARE</div>
              <div style="max-height:240px; overflow-y:auto; padding-right:4px;">
                ${commentsHtml}
              </div>
            </div>
          </div>
        </div>
      `;
    } catch (e) {
      modalBody.innerHTML = '<div style="padding:2rem; color:var(--c-red); font-family:var(--mono-family);">Fehler beim Laden: ' + escapeHtml(String(e)) + '</div>';
    }
  }

  function closeDevteamDetailModal() {
    playLcarsBeep(660, 440);
    const modal = document.getElementById('devteamDetailModal');
    if (modal) modal.style.display = 'none';
  }

  function handleDevteamDetailModalBackdrop(e) {
    if (e.target && e.target.id === 'devteamDetailModal') {
      closeDevteamDetailModal();
    }
  }

  function openDevteamNewTaskModal() {
    playLcarsBeep(880, 1400);
    const form = document.getElementById('devteamNewTaskForm');
    if (form) form.reset();
    const boardSelect = document.getElementById('devteamFormBoard');
    if (boardSelect) {
      if (currentDevteamBoardFilter && currentDevteamBoardFilter !== 'all' && currentDevteamBoardFilter !== 'free') {
        boardSelect.value = currentDevteamBoardFilter;
      } else {
        boardSelect.value = 'dev-team';
      }
      onDevteamModalBoardChange(boardSelect.value);
    }
    const modal = document.getElementById('devteamNewTaskModal');
    if (modal) modal.style.display = 'flex';
    const titleInput = document.getElementById('devteamFormTitle');
    if (titleInput) titleInput.focus();
  }

  function closeDevteamNewTaskModal() {
    playLcarsBeep(660, 440);
    const modal = document.getElementById('devteamNewTaskModal');
    if (modal) modal.style.display = 'none';
  }

  function handleDevteamNewTaskModalBackdrop(e) {
    if (e.target && e.target.id === 'devteamNewTaskModal') {
      closeDevteamNewTaskModal();
    }
  }

  async function submitDevteamNewTask(e) {
    if (e) e.preventDefault();
    if (isDevteamCreatingTask) return;

    const boardEl = document.getElementById('devteamFormBoard');
    const titleEl = document.getElementById('devteamFormTitle');
    const bodyEl = document.getElementById('devteamFormBody');
    const assigneeEl = document.getElementById('devteamFormAssignee');
    const submitBtn = document.getElementById('btnDevteamSubmitTask');
    const spinner = document.getElementById('devteamSubmitTaskSpinner');

    const board = boardEl ? boardEl.value.trim() : 'dev-team';
    const title = titleEl ? titleEl.value.trim() : '';
    if (!title) {
      alert('Bitte geben Sie einen Task-Titel ein.');
      return;
    }
    const body = bodyEl ? bodyEl.value.trim() : '';
    const assignee = assigneeEl ? assigneeEl.value.trim() : (board === 'dev-team-free' ? 'free-coder' : 'coder');

    isDevteamCreatingTask = true;
    if (submitBtn) submitBtn.disabled = true;
    if (spinner) spinner.style.display = 'inline-block';

    try {
      const resp = await fetch('/api/devteam/task', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, body, assignee, board })
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        playLcarsBeep(1200, 1600);
        closeDevteamNewTaskModal();
        await fetchDevteamData(true);
      } else {
        alert('Fehler beim Erstellen des Tasks: ' + (data.error || 'Unbekannter Fehler'));
      }
    } catch (err) {
      alert('Netzwerkfehler beim Erstellen: ' + err);
    } finally {
      isDevteamCreatingTask = false;
      if (submitBtn) submitBtn.disabled = false;
      if (spinner) spinner.style.display = 'none';
    }
  }

  async function triggerDevteamDispatch() {
    if (isDevteamDispatching) return;
    playLcarsBeep(980, 1400);

    const btn = document.getElementById('btnDevteamDispatch');
    const spinner = document.getElementById('devteamDispatchSpinner');
    const icon = document.getElementById('devteamDispatchIcon');
    const text = document.getElementById('devteamDispatchText');

    isDevteamDispatching = true;
    if (btn) btn.disabled = true;
    if (spinner) spinner.style.display = 'inline-block';
    if (icon) icon.style.display = 'none';
    if (text) text.textContent = 'DISPATCHING...';

    const dispatchBoard = (currentDevteamBoardFilter && currentDevteamBoardFilter !== 'all' && currentDevteamBoardFilter !== 'free')
      ? currentDevteamBoardFilter
      : 'dev-team';

    try {
      const resp = await fetch('/api/devteam/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ board: dispatchBoard })
      });
      const data = await resp.json();
      if (resp.ok && data.success) {
        playLcarsBeep(1200, 1600);
      } else {
        alert('Dispatch Fehler: ' + (data.error || 'Unbekannter Fehler'));
      }
      await fetchDevteamData(true);
    } catch (e) {
      alert('Fehler beim Dispatch: ' + e);
    } finally {
      isDevteamDispatching = false;
      if (btn) btn.disabled = false;
      if (spinner) spinner.style.display = 'none';
      if (icon) icon.style.display = 'inline-block';
      if (text) text.textContent = 'DISPATCH';
    }
  }

  function startDevteamAutoRefresh() {
    if (devteamRefreshInterval) return;
    devteamRefreshInterval = setInterval(() => {
      if (!document.hidden && currentCategory === 'devteam') {
        fetchDevteamData(false);
      }
    }, 30000);
  }

  // -------------------------------------------------------------------------
  // KNOWLEDGE BASE (WISSEN) CONTROLLER & MARKDOWN RENDERER
  // -------------------------------------------------------------------------
  let currentKnowledgeCategory = 'all';
  let currentKnowledgeSearch = '';
  let activeKnowledgeArticles = [];
  let currentKnowledgeArticleId = null;
  let knowledgeSearchTimeout = null;
  let knowledgeRefreshInterval = null;

  function renderLcarsMarkdown(md) {
    if (!md) return '';
    let text = String(md);

    // Escape raw HTML first
    text = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

    // Code blocks: ```lang ... ```
    text = text.replace(/```([a-zA-Z0-9_-]*)\\n?([\\s\\S]*?)```/g, function(match, lang, code) {
      return '<pre style="background:#0a0a14; border:1px solid rgba(255,255,255,0.15); border-left:4px solid var(--c-secondary); border-radius:4px; padding:0.8rem; overflow-x:auto; font-family:var(--mono-family); font-size:0.85rem; color:#44dd88; margin:0.8rem 0;"><code>' + code.trim() + '</code></pre>';
    });

    // Inline code: `...`
    text = text.replace(/`([^`]+)`/g, '<code style="background:rgba(255,255,255,0.08); padding:0.15rem 0.35rem; border-radius:3px; font-family:var(--mono-family); color:#ffcc66; font-size:0.88em;">$1</code>');

    // Headings
    text = text.replace(/^### (.*$)/gim, '<h4 style="color:var(--c-gold); font-size:1rem; margin:1rem 0 0.4rem 0; font-family:var(--font-family); text-transform:uppercase;">$1</h4>');
    text = text.replace(/^## (.*$)/gim, '<h3 style="color:var(--c-primary); font-size:1.15rem; margin:1.2rem 0 0.5rem 0; font-family:var(--font-family); text-transform:uppercase; border-bottom:1px solid rgba(255,255,255,0.1); padding-bottom:0.3rem;">$1</h3>');
    text = text.replace(/^# (.*$)/gim, '<h2 style="color:var(--c-secondary); font-size:1.35rem; margin:1.2rem 0 0.6rem 0; font-family:var(--font-family); text-transform:uppercase; border-bottom:2px solid var(--c-secondary); padding-bottom:0.4rem;">$1</h2>');

    // Bold & Italic
    text = text.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong style="color:#fff; font-weight:700;">$1</strong>');
    text = text.replace(/\\*([^*]+)\\*/g, '<em style="color:#ddd;">$1</em>');

    // Blockquotes
    text = text.replace(/^> (.*$)/gim, '<blockquote style="border-left:3px solid var(--c-gold); margin:0.6rem 0; padding:0.4rem 0.8rem; background:rgba(255,255,255,0.02); color:#bbb; font-style:italic;">$1</blockquote>');

    // Horizontal Rule
    text = text.replace(/^---$/gim, '<hr style="border:none; border-top:1px solid rgba(255,255,255,0.15); margin:1rem 0;">');

    // Unordered lists (- or *)
    text = text.replace(/^\\s*[-*]\\s+(.*$)/gim, '<li style="margin-left:1.4rem; list-style-type:square; color:#ddd; margin-bottom:0.25rem;">$1</li>');

    // Ordered lists (1. )
    text = text.replace(/^\\s*\\d+\\.\\s+(.*$)/gim, '<li style="margin-left:1.4rem; list-style-type:decimal; color:#ddd; margin-bottom:0.25rem;">$1</li>');

    // Paragraph linebreaks (convert double newlines to p, single to br when not inside lists/blocks)
    const lines = text.split(String.fromCharCode(10));
    let inList = false;
    let html = '';
    for (let i = 0; i < lines.length; i++) {
      let l = lines[i];
      if (l.startsWith('<li')) {
        if (!inList) { html += '<ul style="margin:0.5rem 0; padding:0;">'; inList = true; }
        html += l;
      } else {
        if (inList) { html += '</ul>'; inList = false; }
        if (l.trim() === '') {
          html += '<div style="height:0.6rem;"></div>';
        } else if (l.startsWith('<h') || l.startsWith('<pre') || l.startsWith('<blockquote') || l.startsWith('<hr')) {
          html += l;
        } else {
          html += '<p style="margin:0 0 0.4rem 0; line-height:1.5; color:#ccc;">' + l + '</p>';
        }
      }
    }
    if (inList) html += '</ul>';

    return html;
  }

  function getKnowledgeCategoryBadge(cat) {
    const c = (cat || 'allgemein').toLowerCase();
    switch (c) {
      case 'qa':
        return { label: 'QA-REPORT', bg: '#0099ff', color: '#fff' };
      case 'review':
        return { label: 'CODE-REVIEW', bg: 'var(--c-butterscotch)', color: '#000' };
      case 'architecture':
      case 'adr':
        return { label: 'ADR', bg: '#44dd88', color: '#000' };
      case 'runbook':
        return { label: 'RUNBOOK', bg: 'var(--c-gold)', color: '#000' };
      default:
        return { label: c.toUpperCase(), bg: 'var(--c-secondary)', color: '#000' };
    }
  }

  async function fetchKnowledgeData(force = false) {
    try {
      let url = '/api/knowledge?limit=100';
      if (currentKnowledgeCategory && currentKnowledgeCategory !== 'all') {
        url += '&category=' + encodeURIComponent(currentKnowledgeCategory);
      }
      if (currentKnowledgeSearch) {
        url += '&q=' + encodeURIComponent(currentKnowledgeSearch);
      }

      const [listRes, statsRes] = await Promise.all([
        fetch(url),
        fetch('/api/knowledge/stats')
      ]);

      if (statsRes.ok) {
        const stats = await statsRes.json();
        renderKnowledgeStats(stats);
      }

      if (listRes.ok) {
        const articles = await listRes.json();
        activeKnowledgeArticles = Array.isArray(articles) ? articles : [];
        renderKnowledgeArticles(activeKnowledgeArticles);
      }

      const syncEl = document.getElementById('knowledgeLastSyncText');
      if (syncEl) {
        const now = new Date();
        syncEl.textContent = 'SYNC: ' + now.toLocaleTimeString('de-DE');
      }
    } catch (e) {
      console.warn('Fehler beim Laden der Knowledge-Base Daten:', e);
    }
  }

  function renderKnowledgeStats(stats) {
    const totEl = document.getElementById('knowledgeStatTotal');
    const qaEl = document.getElementById('knowledgeStatQa');
    const revEl = document.getElementById('knowledgeStatReview');
    const adrEl = document.getElementById('knowledgeStatAdr');

    const byCat = stats?.by_category || {};
    if (totEl) totEl.textContent = stats?.total ?? 0;
    if (qaEl) qaEl.textContent = byCat['qa'] || 0;
    if (revEl) revEl.textContent = byCat['review'] || 0;
    if (adrEl) adrEl.textContent = (byCat['architecture'] || 0) + (byCat['adr'] || 0);
  }

  function renderKnowledgeArticles(articles) {
    const listEl = document.getElementById('knowledgeArticleList');
    if (!listEl) return;

    if (!articles || articles.length === 0) {
      listEl.innerHTML = '<div style="text-align:center; padding:3rem 1rem; color:#777; font-family:var(--mono-family); font-style:italic;">Keine Wissensartikel gefunden. Erstellen Sie einen Eintrag oder senden Sie Testberichte via API.</div>';
      return;
    }

    let html = '';
    articles.forEach(art => {
      const badge = getKnowledgeCategoryBadge(art.category);
      const tags = Array.isArray(art.tags) ? art.tags : [];
      const tagsHtml = tags.map(t => `<span style="background:rgba(255,255,255,0.06); color:#aaa; padding:0.1rem 0.4rem; border-radius:3px; font-size:0.7rem; font-family:var(--mono-family);">#${escapeHtml(t)}</span>`).join(' ');
      const dateStr = art.updated_at ? new Date(art.updated_at * 1000).toLocaleString('de-DE') : '--';
      const summaryText = art.summary || art.snippet || '';

      html += `
        <div class="devteam-task-card" onclick="openKnowledgeArticleDetail('${escapeHtml(art.id)}')"
             style="background:#141424; border:1px solid rgba(255,255,255,0.08); border-left:5px solid ${badge.bg}; border-radius:0 8px 8px 0; padding:1rem; cursor:pointer; transition:transform 0.15s, border-color 0.15s; display:flex; flex-direction:column; gap:0.5rem;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
            <div style="display:flex; align-items:center; gap:0.6rem;">
              <span style="display:inline-block; font-size:0.72rem; font-weight:700; font-family:var(--mono-family); text-transform:uppercase; padding:0.15rem 0.55rem; border-radius:4px; background:${badge.bg}; color:${badge.color};">
                ${badge.label}
              </span>
              <span style="font-family:var(--mono-family); font-size:0.75rem; color:#888;">ID: ${escapeHtml(art.id)}</span>
            </div>
            <div style="font-size:0.75rem; font-family:var(--mono-family); color:#aaa;">
              <span>👤 ${escapeHtml(art.author || 'system')}</span> &bull; <span>🕒 ${dateStr}</span>
            </div>
          </div>
          <div style="font-weight:700; font-size:1.05rem; color:#fff; font-family:var(--font-family); letter-spacing:0.02em;">
            ${escapeHtml(art.title)}
          </div>
          ${summaryText ? `<div style="font-size:0.85rem; color:#bbb; line-height:1.4; max-height:2.8rem; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(summaryText)}</div>` : ''}
          ${tagsHtml ? `<div style="display:flex; gap:0.4rem; flex-wrap:wrap; margin-top:0.2rem;">${tagsHtml}</div>` : ''}
        </div>
      `;
    });

    listEl.innerHTML = html;
  }

  function filterKnowledgeCategory(cat) {
    currentKnowledgeCategory = cat;
    document.querySelectorAll('.kb-filter-btn').forEach(btn => {
      if (btn.getAttribute('data-cat') === cat) {
        btn.classList.add('active');
        btn.style.borderColor = 'var(--c-secondary)';
        btn.style.color = 'var(--c-secondary)';
        btn.style.fontWeight = '700';
      } else {
        btn.classList.remove('active');
        btn.style.borderColor = 'rgba(255,255,255,0.2)';
        btn.style.color = '#bbb';
        btn.style.fontWeight = 'normal';
      }
    });
    fetchKnowledgeData(false);
  }

  function handleKnowledgeSearchInput() {
    if (knowledgeSearchTimeout) clearTimeout(knowledgeSearchTimeout);
    knowledgeSearchTimeout = setTimeout(() => {
      const inp = document.getElementById('knowledgeSearchInput');
      currentKnowledgeSearch = (inp?.value || '').trim();
      fetchKnowledgeData(false);
    }, 250);
  }

  function clearKnowledgeSearch() {
    const inp = document.getElementById('knowledgeSearchInput');
    if (inp) inp.value = '';
    currentKnowledgeSearch = '';
    fetchKnowledgeData(false);
  }

  async function openKnowledgeArticleDetail(articleId) {
    playLcarsBeep(880, 1400);
    currentKnowledgeArticleId = articleId;
    const modal = document.getElementById('knowledgeDetailModal');
    const modalTitle = document.getElementById('knowledgeDetailModalTitle');
    const modalMeta = document.getElementById('knowledgeDetailModalMeta');
    const modalBody = document.getElementById('knowledgeDetailModalBody');
    if (!modal || !modalBody) return;

    if (modalTitle) modalTitle.textContent = 'LADE ARTIKEL...';
    modalBody.innerHTML = '<div style="padding:2rem; text-align:center; color:#aaa; font-family:var(--mono-family);">Lade Inhalt aus ODN Archiv...</div>';
    modal.style.display = 'flex';

    try {
      const resp = await fetch('/api/knowledge/' + encodeURIComponent(articleId));
      if (!resp.ok) {
        modalBody.innerHTML = '<div style="padding:2rem; color:var(--c-red); font-family:var(--mono-family);">Fehler beim Laden des Artikels (Status ' + resp.status + ')</div>';
        return;
      }
      const art = await resp.json();
      if (modalTitle) modalTitle.textContent = art.title || 'WISSENSARTIKEL';

      const badge = getKnowledgeCategoryBadge(art.category);
      const tags = Array.isArray(art.tags) ? art.tags : [];
      const tagsHtml = tags.map(t => `<span style="background:rgba(255,255,255,0.1); color:#fff; padding:0.15rem 0.45rem; border-radius:3px; font-size:0.75rem; font-family:var(--mono-family);">#${escapeHtml(t)}</span>`).join(' ');
      const dateStr = art.updated_at ? new Date(art.updated_at * 1000).toLocaleString('de-DE') : '--';

      if (modalMeta) {
        modalMeta.textContent = `KATEGORIE: ${badge.label} // AUTOR: ${art.author || 'system'} // STAND: ${dateStr}`;
      }

      let contentHtml = renderLcarsMarkdown(art.content || '*Kein Inhalt hinterlegt.*');

      let metaSection = '';
      if (art.metadata && Object.keys(art.metadata).length > 0) {
        metaSection = `
          <div style="margin-top:1.5rem; padding:0.8rem; background:rgba(0,0,0,0.3); border:1px solid rgba(255,255,255,0.08); border-radius:4px;">
            <div style="font-size:0.78rem; font-family:var(--mono-family); color:var(--c-gold); font-weight:700; text-transform:uppercase; margin-bottom:0.4rem;">METADATEN / SYSTEM-ATTRIBUTES</div>
            <pre style="margin:0; font-family:var(--mono-family); font-size:0.75rem; color:#aaa; overflow-x:auto;">${escapeHtml(JSON.stringify(art.metadata, null, 2))}</pre>
          </div>
        `;
      }

      modalBody.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:1.2rem; border-bottom:1px solid rgba(255,255,255,0.1); padding-bottom:0.75rem;">
          <div style="display:flex; align-items:center; gap:0.6rem;">
            <span style="display:inline-block; font-size:0.75rem; font-weight:700; font-family:var(--mono-family); text-transform:uppercase; padding:0.2rem 0.6rem; border-radius:4px; background:${badge.bg}; color:${badge.color};">
              ${badge.label}
            </span>
            <span style="font-family:var(--mono-family); font-size:0.78rem; color:#888;">ID: ${escapeHtml(art.id)}</span>
          </div>
          <div>${tagsHtml}</div>
        </div>
        <div style="line-height:1.6; font-size:0.95rem; color:#e0e0e0;">
          ${contentHtml}
        </div>
        ${metaSection}
      `;
    } catch (e) {
      modalBody.innerHTML = '<div style="padding:2rem; color:var(--c-red); font-family:var(--mono-family);">Fehler: ' + escapeHtml(String(e)) + '</div>';
    }
  }

  function closeKnowledgeDetailModal() {
    playLcarsBeep(600, 100);
    const modal = document.getElementById('knowledgeDetailModal');
    if (modal) modal.style.display = 'none';
    currentKnowledgeArticleId = null;
  }

  function handleKnowledgeDetailModalBackdrop(event) {
    if (event.target && event.target.id === 'knowledgeDetailModal') {
      closeKnowledgeDetailModal();
    }
  }

  async function deleteCurrentKnowledgeArticle() {
    if (!currentKnowledgeArticleId) return;
    if (!confirm('Diesen Wissensartikel wirklich unwiderruflich aus dem Archiv löschen?')) return;
    try {
      const resp = await fetch('/api/knowledge/' + encodeURIComponent(currentKnowledgeArticleId), { method: 'DELETE' });
      if (resp.ok) {
        closeKnowledgeDetailModal();
        fetchKnowledgeData(true);
      } else {
        const d = await resp.json();
        alert('Fehler beim Löschen: ' + (d.error || 'Serverfehler'));
      }
    } catch (e) {
      alert('Fehler: ' + e);
    }
  }

  function openKnowledgeNewModal() {
    playLcarsBeep(980, 1400);
    const form = document.getElementById('knowledgeNewForm');
    if (form) form.reset();
    const modal = document.getElementById('knowledgeNewModal');
    if (modal) modal.style.display = 'flex';
  }

  function closeKnowledgeNewModal() {
    playLcarsBeep(600, 100);
    const modal = document.getElementById('knowledgeNewModal');
    if (modal) modal.style.display = 'none';
  }

  function handleKnowledgeNewModalBackdrop(event) {
    if (event.target && event.target.id === 'knowledgeNewModal') {
      closeKnowledgeNewModal();
    }
  }

  async function submitKnowledgeNewArticle(event) {
    event.preventDefault();
    const title = (document.getElementById('knowledgeFormTitle')?.value || '').trim();
    const category = document.getElementById('knowledgeFormCategory')?.value || 'allgemein';
    const tagsStr = document.getElementById('knowledgeFormTags')?.value || '';
    const summary = (document.getElementById('knowledgeFormSummary')?.value || '').trim();
    const content = (document.getElementById('knowledgeFormContent')?.value || '').trim();

    if (!title || !content) {
      alert('Titel und Inhalt sind Pflichtfelder.');
      return;
    }

    const tags = tagsStr.split(',').map(s => s.trim()).filter(Boolean);
    const spinner = document.getElementById('knowledgeSubmitSpinner');
    const btn = document.getElementById('btnKnowledgeSubmitArticle');
    if (spinner) spinner.style.display = 'inline-block';
    if (btn) btn.disabled = true;

    try {
      const resp = await fetch('/api/knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title,
          category: category,
          tags: tags,
          summary: summary,
          content: content,
          metadata: { created_via: 'lcars_ui' }
        })
      });

      if (resp.ok) {
        closeKnowledgeNewModal();
        await fetchKnowledgeData(true);
      } else {
        const d = await resp.json();
        alert('Fehler beim Speichern: ' + (d.error || 'Serverfehler'));
      }
    } catch (e) {
      alert('Fehler: ' + e);
    } finally {
      if (spinner) spinner.style.display = 'none';
      if (btn) btn.disabled = false;
    }
  }

  function startKnowledgeAutoRefresh() {
    if (knowledgeRefreshInterval) return;
    knowledgeRefreshInterval = setInterval(() => {
      if (!document.hidden && currentCategory === 'knowledge') {
        fetchKnowledgeData(false);
      }
    }, 30000);
  }

  // -------------------------------------------------------------------------
  // RESEARCH RUBRIK CONTROLLER & TAB MANAGER
  // -------------------------------------------------------------------------
  let currentResearchStatus = 'all';
  let currentResearchSearch = '';
  let activeResearchReports = [];
  let currentResearchReportId = null;
  let currentResearchReportData = null;
  let activeResearchDetailTab = 'summary';
  let researchSearchTimeout = null;
  let researchRefreshInterval = null;

  function getResearchStatusBadge(status) {
    const s = (status || 'completed').toLowerCase();
    switch (s) {
      case 'running':
      case 'laufend':
        return { label: 'LAUFEND', bg: 'var(--c-butterscotch)', color: '#000' };
      case 'planned':
      case 'geplant':
        return { label: 'GEPLANT', bg: 'var(--c-secondary)', color: '#000' };
      case 'completed':
      case 'abgeschlossen':
      default:
        return { label: 'ABGESCHLOSSEN', bg: '#44dd88', color: '#000' };
    }
  }

  async function fetchResearchData(force = false) {
    try {
      let url = '/api/research?limit=100';
      if (currentResearchStatus && currentResearchStatus !== 'all') {
        url += '&status=' + encodeURIComponent(currentResearchStatus);
      }
      if (currentResearchSearch) {
        url += '&q=' + encodeURIComponent(currentResearchSearch);
      }

      const [listRes, statsRes] = await Promise.all([
        fetch(url),
        fetch('/api/research/stats')
      ]);

      if (statsRes.ok) {
        const stats = await statsRes.json();
        renderResearchStats(stats);
      }

      if (listRes.ok) {
        const reports = await listRes.json();
        activeResearchReports = Array.isArray(reports) ? reports : [];
        renderResearchReports(activeResearchReports);
      }

      const syncEl = document.getElementById('researchLastSyncText');
      if (syncEl) {
        const now = new Date();
        syncEl.textContent = 'SYNC: ' + now.toLocaleTimeString('de-DE');
      }
    } catch (e) {
      console.warn('Fehler beim Laden der Research-Daten:', e);
    }
  }

  function renderResearchStats(stats) {
    const totEl = document.getElementById('researchStatTotal');
    const compEl = document.getElementById('researchStatCompleted');
    const runEl = document.getElementById('researchStatRunning');
    const planEl = document.getElementById('researchStatPlanned');

    const byStatus = stats?.by_status || {};
    if (totEl) totEl.textContent = stats?.total ?? 0;
    if (compEl) compEl.textContent = byStatus['completed'] || byStatus['abgeschlossen'] || 0;
    if (runEl) runEl.textContent = byStatus['running'] || byStatus['laufend'] || 0;
    if (planEl) planEl.textContent = byStatus['planned'] || byStatus['geplant'] || 0;
  }

  function renderResearchReports(reports) {
    const listEl = document.getElementById('researchReportList');
    if (!listEl) return;

    if (!reports || reports.length === 0) {
      listEl.innerHTML = '<div style="text-align:center; padding:3rem 1rem; color:#777; font-family:var(--mono-family); font-style:italic;">Keine Recherche-Berichte vorhanden. Starten Sie eine neue Recherche über "+ RECHERCHE STARTEN" oder lassen Sie den Bot Ergebnisse pushen.</div>';
      return;
    }

    let html = '';
    reports.forEach(rep => {
      const badge = getResearchStatusBadge(rep.status);
      const tags = Array.isArray(rep.tags) ? rep.tags : [];
      const tagsHtml = tags.map(t => `<span style="background:rgba(255,255,255,0.06); color:#aaa; padding:0.1rem 0.4rem; border-radius:3px; font-size:0.7rem; font-family:var(--mono-family);">#${escapeHtml(t)}</span>`).join(' ');
      const dateStr = rep.updated_at ? new Date(rep.updated_at * 1000).toLocaleString('de-DE') : '--';
      const summaryText = rep.summary || rep.snippet || rep.topic || '';
      const takeawaysCount = Array.isArray(rep.key_takeaways) ? rep.key_takeaways.length : 0;
      const sourcesCount = Array.isArray(rep.sources) ? rep.sources.length : 0;

      html += `
        <div class="devteam-task-card" onclick="openResearchReportDetail('${escapeHtml(rep.id)}')"
             style="background:#141424; border:1px solid rgba(255,255,255,0.08); border-left:5px solid ${badge.bg}; border-radius:0 8px 8px 0; padding:1rem; cursor:pointer; transition:transform 0.15s, border-color 0.15s; display:flex; flex-direction:column; gap:0.5rem;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
            <div style="display:flex; align-items:center; gap:0.6rem;">
              <span style="display:inline-block; font-size:0.72rem; font-weight:700; font-family:var(--mono-family); text-transform:uppercase; padding:0.15rem 0.55rem; border-radius:4px; background:${badge.bg}; color:${badge.color};">
                ${badge.label}
              </span>
              <span style="font-family:var(--mono-family); font-size:0.75rem; color:#888;">ID: ${escapeHtml(rep.id)}</span>
            </div>
            <div style="font-size:0.75rem; font-family:var(--mono-family); color:#aaa;">
              <span>🤖 ${escapeHtml(rep.author || 'researcher')}</span> &bull; <span>🕒 ${dateStr}</span>
            </div>
          </div>
          <div style="font-weight:700; font-size:1.05rem; color:#fff; font-family:var(--font-family); letter-spacing:0.02em;">
            ${escapeHtml(rep.title)}
          </div>
          ${summaryText ? `<div style="font-size:0.85rem; color:#bbb; line-height:1.4; max-height:2.8rem; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(summaryText)}</div>` : ''}
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-top:0.2rem;">
            ${tagsHtml ? `<div style="display:flex; gap:0.4rem; flex-wrap:wrap;">${tagsHtml}</div>` : '<div></div>'}
            <div style="display:flex; gap:0.8rem; font-size:0.75rem; font-family:var(--mono-family); color:#88bbcc;">
              <span>💡 ${takeawaysCount} Takeaways</span>
              <span>🔗 ${sourcesCount} Quellen</span>
            </div>
          </div>
        </div>
      `;
    });

    listEl.innerHTML = html;
  }

  function filterResearchStatus(status) {
    currentResearchStatus = status;
    document.querySelectorAll('.res-filter-btn').forEach(btn => {
      if (btn.getAttribute('data-status') === status) {
        btn.classList.add('active');
        btn.style.borderColor = '#33bbcc';
        btn.style.color = '#33bbcc';
        btn.style.fontWeight = '700';
      } else {
        btn.classList.remove('active');
        btn.style.borderColor = 'rgba(255,255,255,0.2)';
        btn.style.color = '#bbb';
        btn.style.fontWeight = 'normal';
      }
    });
    fetchResearchData(false);
  }

  function handleResearchSearchInput() {
    if (researchSearchTimeout) clearTimeout(researchSearchTimeout);
    researchSearchTimeout = setTimeout(() => {
      const inp = document.getElementById('researchSearchInput');
      currentResearchSearch = (inp?.value || '').trim();
      fetchResearchData(false);
    }, 250);
  }

  function clearResearchSearch() {
    const inp = document.getElementById('researchSearchInput');
    if (inp) inp.value = '';
    currentResearchSearch = '';
    fetchResearchData(false);
  }

  async function openResearchReportDetail(reportId) {
    playLcarsBeep(880, 1400);
    currentResearchReportId = reportId;
    activeResearchDetailTab = 'summary';
    const modal = document.getElementById('researchDetailModal');
    const modalTitle = document.getElementById('researchDetailModalTitle');
    const modalMeta = document.getElementById('researchDetailModalMeta');
    const modalBody = document.getElementById('researchDetailModalBody');
    if (!modal || !modalBody) return;

    if (modalTitle) modalTitle.textContent = 'LADE BERICHT...';
    modalBody.innerHTML = '<div style="padding:2rem; text-align:center; color:#aaa; font-family:var(--mono-family);">Lade Recherche-Bericht aus ODN Archiv...</div>';
    modal.style.display = 'flex';

    try {
      const resp = await fetch('/api/research/' + encodeURIComponent(reportId));
      if (!resp.ok) {
        modalBody.innerHTML = '<div style="padding:2rem; color:var(--c-red); font-family:var(--mono-family);">Fehler beim Laden des Berichts (Status ' + resp.status + ')</div>';
        return;
      }
      currentResearchReportData = await resp.json();
      if (modalTitle) modalTitle.textContent = currentResearchReportData.title || 'RECHERCHE-BERICHT';
      if (modalMeta) {
        const badge = getResearchStatusBadge(currentResearchReportData.status);
        const dt = currentResearchReportData.updated_at ? new Date(currentResearchReportData.updated_at * 1000).toLocaleString('de-DE') : '--';
        modalMeta.innerHTML = `<span style="color:${badge.bg}; font-weight:700;">[${badge.label}]</span> &bull; <span>AUTOR: ${escapeHtml(currentResearchReportData.author || 'researcher')}</span> &bull; <span>STAND: ${dt}</span> &bull; <span>ID: ${escapeHtml(currentResearchReportData.id)}</span>`;
      }
      switchResearchDetailTab('summary');
    } catch (e) {
      modalBody.innerHTML = '<div style="padding:2rem; color:var(--c-red); font-family:var(--mono-family);">Netzwerkfehler: ' + escapeHtml(String(e)) + '</div>';
    }
  }

  function switchResearchDetailTab(tabName) {
    activeResearchDetailTab = tabName;
    document.querySelectorAll('.res-detail-tab-btn').forEach(btn => {
      if (btn.getAttribute('data-tab') === tabName) {
        btn.classList.add('active');
        btn.style.borderColor = '#33bbcc';
        btn.style.color = '#33bbcc';
        btn.style.fontWeight = '700';
      } else {
        btn.classList.remove('active');
        btn.style.borderColor = 'rgba(255,255,255,0.2)';
        btn.style.color = '#bbb';
        btn.style.fontWeight = 'normal';
      }
    });
    renderResearchDetailTabContent();
  }

  function renderResearchDetailTabContent() {
    const modalBody = document.getElementById('researchDetailModalBody');
    if (!modalBody || !currentResearchReportData) return;
    const rep = currentResearchReportData;

    if (activeResearchDetailTab === 'summary') {
      const takeaways = Array.isArray(rep.key_takeaways) ? rep.key_takeaways : [];
      let takeawaysHtml = '';
      if (takeaways.length > 0) {
        takeawaysHtml = `
          <div style="margin-top:1.2rem; background:rgba(51, 187, 204, 0.08); border-left:4px solid #33bbcc; border-radius:4px; padding:1rem;">
            <div style="font-weight:700; color:#33bbcc; font-size:0.95rem; margin-bottom:0.6rem; font-family:var(--font-family); text-transform:uppercase;">
              💡 KEY TAKEAWAYS & KERNPUNKTE
            </div>
            <ul style="margin:0; padding-left:1.2rem; color:#ddd; line-height:1.5;">
              ${takeaways.map(t => `<li style="margin-bottom:0.4rem;">${escapeHtml(t)}</li>`).join('')}
            </ul>
          </div>
        `;
      }
      modalBody.innerHTML = `
        <div style="line-height:1.6; color:#ccc;">
          <div style="font-size:1.1rem; color:#fff; font-weight:700; margin-bottom:0.8rem;">
            ${escapeHtml(rep.title)}
          </div>
          <div style="font-size:0.95rem; color:#eee; background:rgba(0,0,0,0.3); padding:1rem; border-radius:6px; border:1px solid rgba(255,255,255,0.08);">
            ${rep.summary ? escapeHtml(rep.summary).replace(/\\n/g, '<br>') : '<em>Keine Kurzzusammenfassung angegeben.</em>'}
          </div>
          ${takeawaysHtml}
        </div>
      `;
    } else if (activeResearchDetailTab === 'details') {
      modalBody.innerHTML = `
        <div class="knowledge-content" style="line-height:1.6; color:#ddd; font-size:0.92rem;">
          ${renderLcarsMarkdown(rep.content || '*Kein ausführlicher Inhalt hinterlegt.*')}
        </div>
      `;
    } else if (activeResearchDetailTab === 'sources') {
      const sources = Array.isArray(rep.sources) ? rep.sources : [];
      if (sources.length === 0) {
        modalBody.innerHTML = '<div style="padding:2rem; text-align:center; color:#777; font-family:var(--mono-family);">Keine Quellen für diesen Bericht hinterlegt.</div>';
        return;
      }
      let html = '<div style="display:flex; flex-direction:column; gap:0.6rem;">';
      sources.forEach((src, idx) => {
        const isUrl = typeof src === 'string' && (src.startsWith('http://') || src.startsWith('https://'));
        html += `
          <div style="background:#141424; border:1px solid rgba(255,255,255,0.08); border-left:4px solid var(--c-gold); padding:0.8rem 1rem; border-radius:4px; display:flex; align-items:center; gap:0.75rem;">
            <span style="font-family:var(--mono-family); color:var(--c-gold); font-size:0.85rem; font-weight:700;">[${idx + 1}]</span>
            <div style="flex:1; min-width:0; font-family:var(--mono-family); font-size:0.88rem; overflow:hidden; text-overflow:ellipsis;">
              ${isUrl ? `<a href="${escapeHtml(src)}" target="_blank" rel="noopener noreferrer" style="color:#66ccff; text-decoration:none;">${escapeHtml(src)} ↗</a>` : `<span style="color:#eee;">${escapeHtml(String(src))}</span>`}
            </div>
          </div>
        `;
      });
      html += '</div>';
      modalBody.innerHTML = html;
    } else if (activeResearchDetailTab === 'raw') {
      const rawObj = {
        id: rep.id,
        title: rep.title,
        status: rep.status,
        topic: rep.topic,
        tags: rep.tags,
        author: rep.author,
        summary: rep.summary,
        key_takeaways: rep.key_takeaways,
        sources: rep.sources,
        structured_data: rep.structured_data,
        created_at: rep.created_at,
        updated_at: rep.updated_at
      };
      modalBody.innerHTML = `
        <div style="margin-bottom:0.75rem; font-size:0.8rem; color:#888; font-family:var(--mono-family);">
          JSON STRUKTURDATEN // LCARS EXPORT
        </div>
        <pre style="background:#0a0a14; border:1px solid rgba(255,255,255,0.12); border-left:4px solid #33bbcc; border-radius:4px; padding:1rem; overflow-x:auto; font-family:var(--mono-family); font-size:0.82rem; color:#44dd88;">${escapeHtml(JSON.stringify(rawObj, null, 2))}</pre>
      `;
    }
  }

  function closeResearchDetailModal() {
    playLcarsBeep(600, 100);
    const modal = document.getElementById('researchDetailModal');
    if (modal) modal.style.display = 'none';
    currentResearchReportId = null;
    currentResearchReportData = null;
  }

  function handleResearchDetailModalBackdrop(event) {
    if (event.target && event.target.id === 'researchDetailModal') {
      closeResearchDetailModal();
    }
  }

  async function deleteCurrentResearchReport() {
    if (!currentResearchReportId) return;
    if (!confirm('Diesen Recherche-Bericht wirklich unwiderruflich aus dem Archiv löschen?')) return;
    try {
      const resp = await fetch('/api/research/' + encodeURIComponent(currentResearchReportId), { method: 'DELETE' });
      if (resp.ok) {
        closeResearchDetailModal();
        fetchResearchData(true);
      } else {
        const d = await resp.json();
        alert('Fehler beim Löschen: ' + (d.error || 'Serverfehler'));
      }
    } catch (e) {
      alert('Fehler: ' + e);
    }
  }

  function openResearchTriggerModal() {
    playLcarsBeep(980, 1400);
    const form = document.getElementById('researchTriggerForm');
    if (form) form.reset();
    const modal = document.getElementById('researchTriggerModal');
    if (modal) modal.style.display = 'flex';
  }

  function closeResearchTriggerModal() {
    playLcarsBeep(600, 100);
    const modal = document.getElementById('researchTriggerModal');
    if (modal) modal.style.display = 'none';
  }

  function handleResearchTriggerModalBackdrop(event) {
    if (event.target && event.target.id === 'researchTriggerModal') {
      closeResearchTriggerModal();
    }
  }

  async function submitResearchTrigger(event) {
    event.preventDefault();
    const title = (document.getElementById('researchFormTitle')?.value || '').trim();
    const topic = (document.getElementById('researchFormTopic')?.value || '').trim();
    const tagsStr = document.getElementById('researchFormTags')?.value || '';
    const notes = (document.getElementById('researchFormNotes')?.value || '').trim();

    if (!title) {
      alert('Titel der Recherche ist ein Pflichtfeld.');
      return;
    }

    const tags = tagsStr.split(',').map(s => s.trim()).filter(Boolean);
    const spinner = document.getElementById('researchSubmitSpinner');
    const btn = document.getElementById('btnResearchSubmitTrigger');
    if (spinner) spinner.style.display = 'inline-block';
    if (btn) btn.disabled = true;

    try {
      const resp = await fetch('/api/research', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title,
          topic: topic,
          tags: tags,
          notes: notes,
          action: 'trigger'
        })
      });

      if (resp.ok) {
        closeResearchTriggerModal();
        await fetchResearchData(true);
      } else {
        const d = await resp.json();
        alert('Fehler beim Starten der Recherche: ' + (d.error || 'Serverfehler'));
      }
    } catch (e) {
      alert('Fehler: ' + e);
    } finally {
      if (spinner) spinner.style.display = 'none';
      if (btn) btn.disabled = false;
    }
  }

  function startResearchAutoRefresh() {
    if (researchRefreshInterval) return;
    researchRefreshInterval = setInterval(() => {
      if (!document.hidden && currentCategory === 'research') {
        fetchResearchData(false);
      }
    }, 30000);
  }

  // ── HEIZUNG (KASA / MATTER THERMOSTATE — DREHREGLER & EINZELGRAPHEN) ─────
  var currentHeatingHours = 24;
  var heatingEntitySignature = '';
  var heatingThermostatTimer = null;
  var heatingHistoryTimer = null;
  var heatingToastTimer = null;
  var heatingUndoTimer = null;
  var heatingUndoData = null;
  var heatingDialState = {};
  var lastHeatingHistoryData = null;

  var HEATING_DIAL_MIN = 14;
  var HEATING_DIAL_MAX = 26;
  var HEATING_DIAL_STEP = 0.5;
  var HEATING_DIAL_START_DEG = -135;
  var HEATING_DIAL_END_DEG = 135;
  var HEATING_DIAL_SPAN_DEG = 270;
  var HEATING_DIAL_CX = 100;
  var HEATING_DIAL_CY = 100;
  var HEATING_DIAL_RADIUS = 78;
  var HEATING_SVG_NS = 'http://www.w3.org/2000/svg';

  function showHeatingToast(message, isError = false) {
    let toast = document.getElementById('heatingToast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'heatingToast';
      document.body.appendChild(toast);
    }
    toast.style.cssText = 'position:fixed; bottom:24px; right:24px; z-index:10000; padding:0.65rem 1.2rem; font-family:var(--font-family); font-weight:700; font-size:0.9rem; letter-spacing:0.05em; border-radius:4px; box-shadow:0 4px 18px rgba(0,0,0,0.7); text-transform:uppercase; transition:opacity 0.25s ease; background:' + (isError ? 'var(--c-red)' : 'var(--c-gold)') + '; color:#000; display:block; opacity:1;';
    toast.textContent = message;
    if (heatingToastTimer) clearTimeout(heatingToastTimer);
    heatingToastTimer = setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => { toast.style.display = 'none'; }, 250);
    }, isError ? 4500 : 2800);
  }

  function hideHeatingUndoToast() {
    if (heatingUndoTimer) {
      clearTimeout(heatingUndoTimer);
      heatingUndoTimer = null;
    }
    heatingUndoData = null;
    const toast = document.getElementById('heatingUndoToast');
    if (toast) {
      toast.style.display = 'none';
    }
  }

  function showHeatingUndoToast(entityId, roomLabel, newValue, prevValue) {
    // Vorherigen Rückgängig-Banner und alte Daten verwerfen
    hideHeatingUndoToast();

    let toast = document.getElementById('heatingUndoToast');
    let textEl = document.getElementById('heatingUndoText');
    let btn = document.getElementById('heatingUndoBtn');

    if (!toast) {
      const section = document.getElementById('section-heating') || document.body;
      toast = document.createElement('div');
      toast.id = 'heatingUndoToast';
      toast.className = 'heating-undo-toast';
      toast.setAttribute('role', 'status');
      toast.setAttribute('aria-live', 'polite');

      textEl = document.createElement('span');
      textEl.id = 'heatingUndoText';
      textEl.className = 'heating-undo-text';

      btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'heatingUndoBtn';
      btn.className = 'heating-undo-btn';
      btn.textContent = 'RÜCKGÄNGIG';

      toast.appendChild(textEl);
      toast.appendChild(btn);
      section.appendChild(toast);
    }

    heatingUndoData = {
      entityId: entityId,
      prevValue: prevValue,
      roomLabel: roomLabel
    };

    if (textEl) {
      textEl.textContent = roomLabel + ' auf ' + _formatHeatingTempDE(newValue) + ' °C gesetzt';
    }
    if (btn) {
      btn.onclick = function() {
        const undo = heatingUndoData;
        hideHeatingUndoToast();
        if (undo && undo.prevValue !== null && undo.prevValue !== undefined) {
          setHeatingTarget(undo.entityId, undo.prevValue, { isUndo: true });
        }
      };
    }

    toast.style.display = 'flex';
    heatingUndoTimer = setTimeout(function() {
      hideHeatingUndoToast();
    }, 12000);
  }

  function startHeatingPolling() {
    if (currentCategory !== 'heating') return;
    if (!heatingThermostatTimer) {
      heatingThermostatTimer = setInterval(() => {
        if (!document.hidden && currentCategory === 'heating') {
          loadHeatingThermostats();
        }
      }, 30000);
    }
    if (!heatingHistoryTimer) {
      heatingHistoryTimer = setInterval(() => {
        if (!document.hidden && currentCategory === 'heating') {
          loadHeatingHistory(currentHeatingHours || 24);
        }
      }, 300000);
    }
  }

  function stopHeatingPolling() {
    if (heatingThermostatTimer) {
      clearInterval(heatingThermostatTimer);
      heatingThermostatTimer = null;
    }
    if (heatingHistoryTimer) {
      clearInterval(heatingHistoryTimer);
      heatingHistoryTimer = null;
    }
  }

  function _formatHeatingTempDE(val) {
    if (val === null || val === undefined || Number.isNaN(Number(val))) {
      return '--';
    }
    return Number(val).toFixed(1).replace('.', ',');
  }

  function _clampHeatingDialVal(val) {
    const num = Number(val);
    if (Number.isNaN(num)) return 20;
    const snapped = Math.round(num / HEATING_DIAL_STEP) * HEATING_DIAL_STEP;
    return Math.max(HEATING_DIAL_MIN, Math.min(HEATING_DIAL_MAX, snapped));
  }

  function _heatingTempToDeg(val) {
    const num = Number(val);
    const clamped = Number.isNaN(num)
      ? 20
      : Math.max(HEATING_DIAL_MIN, Math.min(HEATING_DIAL_MAX, num));
    return HEATING_DIAL_START_DEG + ((clamped - HEATING_DIAL_MIN) / (HEATING_DIAL_MAX - HEATING_DIAL_MIN)) * HEATING_DIAL_SPAN_DEG;
  }

  function _heatingPolarToXY(cx, cy, r, deg) {
    const rad = (deg - 90) * Math.PI / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad)
    };
  }

  function _heatingDescribeArc(cx, cy, r, startDeg, endDeg) {
    if (endDeg - startDeg <= 0.1) return '';
    const start = _heatingPolarToXY(cx, cy, r, startDeg);
    const end = _heatingPolarToXY(cx, cy, r, endDeg);
    const largeArcFlag = (endDeg - startDeg) > 180 ? 1 : 0;
    return 'M ' + start.x.toFixed(2) + ' ' + start.y.toFixed(2) +
           ' A ' + r + ' ' + r + ' 0 ' + largeArcFlag + ' 1 ' +
           end.x.toFixed(2) + ' ' + end.y.toFixed(2);
  }

  function _heatingSvgEl(tag, attrs) {
    const el = document.createElementNS(HEATING_SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(k => el.setAttribute(k, String(attrs[k])));
    }
    return el;
  }

  function _heatingPointerAngleDeg(dialEl, clientX, clientY) {
    const rect = dialEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = clientX - cx;
    const dy = clientY - cy;
    return {
      angle: Math.atan2(dy, dx) * (180 / Math.PI),
      dist: Math.hypot(dx, dy)
    };
  }

  function _heatingNormalizeAngleDelta(delta) {
    // Normalisiert Winkeldifferenz sauber auf den Bereich -180..180 Grad
    return ((delta + 180) % 360 + 360) % 360 - 180;
  }

  function _updateHeatingDialCurrentDot(state, currentTemp) {
    if (!state || !state.currentDotEl) return;
    if (currentTemp === null || currentTemp === undefined || Number.isNaN(Number(currentTemp))) {
      state.currentDotEl.setAttribute('visibility', 'hidden');
      return;
    }
    state.currentTemp = Number(currentTemp);
    const pos = _heatingPolarToXY(HEATING_DIAL_CX, HEATING_DIAL_CY, HEATING_DIAL_RADIUS, _heatingTempToDeg(state.currentTemp));
    state.currentDotEl.setAttribute('cx', pos.x.toFixed(2));
    state.currentDotEl.setAttribute('cy', pos.y.toFixed(2));
    state.currentDotEl.setAttribute('visibility', 'visible');
  }

  function _updateHeatingDialVisual(state, value, currentTemp) {
    if (!state) return;
    const numVal = Number(value);
    const displayVal = Number.isNaN(numVal) ? 20 : numVal;
    state.currentValue = displayVal;

    const deg = _heatingTempToDeg(displayVal);
    if (state.arcEl) {
      const arcPath = _heatingDescribeArc(HEATING_DIAL_CX, HEATING_DIAL_CY, HEATING_DIAL_RADIUS, HEATING_DIAL_START_DEG, deg);
      state.arcEl.setAttribute('d', arcPath);
      state.arcEl.setAttribute('visibility', arcPath ? 'visible' : 'hidden');
    }
    if (state.pointerEl) {
      state.pointerEl.setAttribute('transform', 'rotate(' + deg.toFixed(2) + ' ' + HEATING_DIAL_CX + ' ' + HEATING_DIAL_CY + ')');
    }
    if (state.valueNumEl) {
      state.valueNumEl.textContent = _formatHeatingTempDE(displayVal);
    }
    if (state.dialEl) {
      state.dialEl.setAttribute('aria-valuenow', Number(displayVal).toFixed(1));
      state.dialEl.setAttribute('aria-valuetext', _formatHeatingTempDE(displayVal) + ' °C');
    }
    if (currentTemp !== undefined) {
      _updateHeatingDialCurrentDot(state, currentTemp);
    }
  }

  function _initHeatingDial(dialEl, entityId, roomName) {
    if (!dialEl) return null;
    const existing = heatingDialState[entityId];
    if (existing && existing.dialEl === dialEl && dialEl.dataset.dialReady === '1') {
      if (roomName) {
        existing.roomName = roomName;
        dialEl.setAttribute('aria-label', roomName + ' Solltemperatur');
      }
      return existing;
    }

    let svg = dialEl.querySelector('svg.heating-dial-svg');
    if (!svg) {
      svg = _heatingSvgEl('svg', {
        class: 'heating-dial-svg',
        viewBox: '0 0 200 200',
        width: '200',
        height: '200',
        'aria-hidden': 'true'
      });
      dialEl.innerHTML = '';
      dialEl.appendChild(svg);
    } else {
      svg.setAttribute('viewBox', '0 0 200 200');
      svg.setAttribute('width', '200');
      svg.setAttribute('height', '200');
      svg.innerHTML = '';
    }

    const cx = HEATING_DIAL_CX;
    const cy = HEATING_DIAL_CY;
    const r = HEATING_DIAL_RADIUS;
    const monoFont = "'Share Tech Mono', monospace";

    // 13 Hauptmarken (14..26, Schritt 1, Länge 8); jede zweite Marke beschriftet (14,16,…,26)
    for (let temp = HEATING_DIAL_MIN; temp <= HEATING_DIAL_MAX; temp += 1) {
      const deg = _heatingTempToDeg(temp);
      const pIn = _heatingPolarToXY(cx, cy, 88, deg);
      const pOut = _heatingPolarToXY(cx, cy, 96, deg);

      svg.appendChild(_heatingSvgEl('line', {
        x1: pIn.x.toFixed(2),
        y1: pIn.y.toFixed(2),
        x2: pOut.x.toFixed(2),
        y2: pOut.y.toFixed(2),
        stroke: '#9fb0c7',
        'stroke-width': '2',
        'stroke-linecap': 'round',
        class: 'heating-dial-tick'
      }));

      if (temp % 2 === 0) {
        const pLbl = _heatingPolarToXY(cx, cy, 56, deg);
        const txt = _heatingSvgEl('text', {
          x: pLbl.x.toFixed(2),
          y: pLbl.y.toFixed(2),
          fill: '#e8eef7',
          'font-family': monoFont,
          'font-size': '13',
          'font-weight': '600',
          'text-anchor': 'middle',
          'dominant-baseline': 'central',
          class: 'heating-dial-scale-num'
        });
        txt.textContent = String(temp);
        svg.appendChild(txt);
      }
    }

    // Deckender Hintergrund-Track (270°, r=78, Ringstärke 16)
    svg.appendChild(_heatingSvgEl('path', {
      d: _heatingDescribeArc(cx, cy, r, HEATING_DIAL_START_DEG, HEATING_DIAL_END_DEG),
      fill: 'none',
      stroke: '#2b3446',
      'stroke-width': '16',
      'stroke-linecap': 'round',
      class: 'heating-dial-track'
    }));

    // Fortschrittsbogen bis Sollwert
    const arcEl = _heatingSvgEl('path', {
      d: '',
      fill: 'none',
      stroke: '#ffcc66',
      'stroke-width': '16',
      'stroke-linecap': 'round',
      class: 'heating-dial-arc'
    });
    svg.appendChild(arcEl);

    // Dezenter Ist-Temperatur-Punkt auf dem Track
    const currentDotEl = _heatingSvgEl('circle', {
      cx: String(cx),
      cy: String(cy - r),
      r: '3.5',
      fill: '#60a5fa',
      stroke: '#0b0f14',
      'stroke-width': '1.5',
      class: 'heating-dial-current-dot',
      visibility: 'hidden'
    });
    svg.appendChild(currentDotEl);

    // Zentrale Anzeige: Label "SOLL" (11px), Wert (34px), Einheit "°C" (14px)
    const subText = _heatingSvgEl('text', {
      x: String(cx),
      y: '72',
      fill: '#9fb0c7',
      'font-family': monoFont,
      'font-size': '11',
      'font-weight': '600',
      'letter-spacing': '1.2',
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      class: 'heating-dial-sub'
    });
    subText.textContent = 'SOLL';
    svg.appendChild(subText);

    const valueNumEl = _heatingSvgEl('text', {
      x: String(cx),
      y: '103',
      fill: '#ffd88a',
      'font-family': monoFont,
      'font-size': '34',
      'font-weight': '700',
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      class: 'heating-dial-value'
    });
    valueNumEl.textContent = '20,0';
    svg.appendChild(valueNumEl);

    const valueUnitEl = _heatingSvgEl('text', {
      x: String(cx),
      y: '129',
      fill: '#c9d3e3',
      'font-family': monoFont,
      'font-size': '14',
      'font-weight': '600',
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      class: 'heating-dial-unit'
    });
    valueUnitEl.textContent = '°C';
    svg.appendChild(valueUnitEl);

    // Greifbarer Knopf am aktuellen Sollwert (r=10, #ffb45c, Kontur #0b0f14)
    const pointerEl = _heatingSvgEl('g', {
      class: 'heating-dial-pointer',
      transform: 'rotate(0 ' + cx + ' ' + cy + ')'
    });
    pointerEl.appendChild(_heatingSvgEl('circle', {
      cx: String(cx),
      cy: String(cy - r),
      r: '10',
      fill: '#ffb45c',
      stroke: '#0b0f14',
      'stroke-width': '2',
      class: 'heating-dial-knob'
    }));
    svg.appendChild(pointerEl);

    const state = {
      entityId: entityId,
      roomName: roomName || entityId,
      committedValue: 20,
      currentValue: 20,
      currentTemp: null,
      available: true,
      isDragging: false,
      isSaving: false,
      hasKeyboardEdit: false,
      startAngle: 0,
      lastAngle: 0,
      dragDelta: 0,
      startValue: 20,
      wheelTimer: null,
      dialEl: dialEl,
      arcEl: arcEl,
      pointerEl: pointerEl,
      valueNumEl: valueNumEl,
      currentDotEl: currentDotEl
    };
    heatingDialState[entityId] = state;

    dialEl.setAttribute('tabindex', '0');
    dialEl.setAttribute('role', 'slider');
    dialEl.setAttribute('aria-valuemin', String(HEATING_DIAL_MIN));
    dialEl.setAttribute('aria-valuemax', String(HEATING_DIAL_MAX));
    dialEl.setAttribute('aria-label', state.roomName + ' Solltemperatur');
    dialEl.dataset.dialReady = '1';

    _updateHeatingDialVisual(state, 20);

    // Relative Maus-/Pointer-Bedienung (kein Sprung beim Greifen)
    dialEl.addEventListener('pointerdown', (ev) => {
      if (!state.available || state.isSaving) return;
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;

      ev.preventDefault();
      dialEl.focus({ preventScroll: true });
      try {
        dialEl.setPointerCapture(ev.pointerId);
      } catch (e) {}

      if (state.wheelTimer) {
        clearTimeout(state.wheelTimer);
        state.wheelTimer = null;
      }

      const ptr = _heatingPointerAngleDeg(dialEl, ev.clientX, ev.clientY);
      state.startAngle = ptr.angle;
      state.lastAngle = ptr.angle;
      state.dragDelta = 0;
      state.startValue = state.currentValue;
      state.isDragging = true;
      state.hasKeyboardEdit = false;
      dialEl.classList.add('is-dragging');
    });

    dialEl.addEventListener('pointermove', (ev) => {
      if (!state.isDragging) return;
      ev.preventDefault();

      const ptr = _heatingPointerAngleDeg(dialEl, ev.clientX, ev.clientY);
      // Zu nah am Mittelpunkt ignorieren, um Winkelsprünge zu vermeiden
      if (ptr.dist < 6) return;

      const stepDelta = _heatingNormalizeAngleDelta(ptr.angle - state.lastAngle);
      state.lastAngle = ptr.angle;
      state.dragDelta += stepDelta;

      // Winkel-Delta auf den gültigen 14..26 °C Bereich begrenzen, damit Umkehren sofort reagiert
      const minDelta = ((HEATING_DIAL_MIN - state.startValue) / (HEATING_DIAL_MAX - HEATING_DIAL_MIN)) * HEATING_DIAL_SPAN_DEG;
      const maxDelta = ((HEATING_DIAL_MAX - state.startValue) / (HEATING_DIAL_MAX - HEATING_DIAL_MIN)) * HEATING_DIAL_SPAN_DEG;
      state.dragDelta = Math.max(minDelta, Math.min(maxDelta, state.dragDelta));

      const rawVal = state.startValue + (state.dragDelta / HEATING_DIAL_SPAN_DEG) * (HEATING_DIAL_MAX - HEATING_DIAL_MIN);
      const nextVal = _clampHeatingDialVal(rawVal);
      if (nextVal !== state.currentValue) {
        _updateHeatingDialVisual(state, nextVal);
      }
    });

    const finishDrag = (ev, cancelled) => {
      if (!state.isDragging) return;
      state.isDragging = false;
      dialEl.classList.remove('is-dragging');
      try {
        if (dialEl.hasPointerCapture && dialEl.hasPointerCapture(ev.pointerId)) {
          dialEl.releasePointerCapture(ev.pointerId);
        }
      } catch (e) {}

      if (cancelled) {
        _updateHeatingDialVisual(state, state.startValue);
        return;
      }

      // Nur senden, wenn sich der Wert gegenüber dem Startwert geändert hat
      if (Math.abs(state.currentValue - state.startValue) >= 0.01) {
        setHeatingTarget(entityId, state.currentValue);
      }
    };

    dialEl.addEventListener('pointerup', (ev) => finishDrag(ev, false));
    dialEl.addEventListener('pointercancel', (ev) => finishDrag(ev, true));

    // Mausrad über dem Dial: je Raste ±0,5 °C (nur wenn Sektion aktiv)
    dialEl.addEventListener('wheel', (ev) => {
      if (currentCategory !== 'heating') return;
      if (!state.available || state.isSaving || state.isDragging) return;

      ev.preventDefault();
      const dir = ev.deltaY < 0 ? 1 : (ev.deltaY > 0 ? -1 : 0);
      if (dir === 0) return;

      const nextVal = _clampHeatingDialVal(state.currentValue + dir * HEATING_DIAL_STEP);
      if (nextVal !== state.currentValue) {
        state.hasKeyboardEdit = false;
        _updateHeatingDialVisual(state, nextVal);
      }

      // Entprellt senden, damit mehrere Mausrad-Rasten in einem POST gebündelt werden
      if (state.wheelTimer) clearTimeout(state.wheelTimer);
      state.wheelTimer = setTimeout(() => {
        state.wheelTimer = null;
        if (!state.isDragging && !state.isSaving && Math.abs(state.currentValue - state.committedValue) >= 0.01) {
          setHeatingTarget(entityId, state.currentValue);
        }
      }, 450);
    }, { passive: false });

    // Tastatur-Bedienung: Pfeile ±0,5, Home=14, End=26, Enter sendet
    dialEl.addEventListener('keydown', (ev) => {
      if (!state.available || state.isSaving || state.isDragging) return;

      if (ev.key === 'ArrowUp' || ev.key === 'ArrowRight') {
        ev.preventDefault();
        state.hasKeyboardEdit = true;
        _updateHeatingDialVisual(state, _clampHeatingDialVal(state.currentValue + HEATING_DIAL_STEP));
      } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft') {
        ev.preventDefault();
        state.hasKeyboardEdit = true;
        _updateHeatingDialVisual(state, _clampHeatingDialVal(state.currentValue - HEATING_DIAL_STEP));
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        state.hasKeyboardEdit = true;
        _updateHeatingDialVisual(state, HEATING_DIAL_MIN);
      } else if (ev.key === 'End') {
        ev.preventDefault();
        state.hasKeyboardEdit = true;
        _updateHeatingDialVisual(state, HEATING_DIAL_MAX);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        state.hasKeyboardEdit = false;
        _updateHeatingDialVisual(state, state.committedValue);
      } else if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        state.hasKeyboardEdit = false;
        if (Math.abs(state.currentValue - state.committedValue) >= 0.01) {
          setHeatingTarget(entityId, state.currentValue);
        }
      }
    });

    dialEl.addEventListener('blur', () => {
      if (!state.isDragging && !state.isSaving && state.hasKeyboardEdit) {
        state.hasKeyboardEdit = false;
        _updateHeatingDialVisual(state, state.committedValue);
      }
    });

    return state;
  }

  function _hydrateExistingHeatingDials() {
    const grid = document.getElementById('heatingGrid');
    if (!grid) return;
    const dials = grid.querySelectorAll('.heating-dial[data-entity-id]');
    dials.forEach(dialEl => {
      const eid = dialEl.dataset.entityId;
      const roomName = dialEl.dataset.roomName || eid;
      if (eid) {
        _initHeatingDial(dialEl, eid, roomName);
      }
    });
  }

  function _getExistingHeatingSignature(grid) {
    if (!grid) return '';
    const cards = grid.querySelectorAll('.heating-card[data-entity-id]');
    if (!cards.length) return '';
    return Array.from(cards).map(c => c.dataset.entityId).join('|');
  }

  function _destroyAllHeatingCharts(grid) {
    if (!grid || typeof Chart === 'undefined') return;
    grid.querySelectorAll('canvas[id^="heatingChart-"]').forEach(canvas => {
      const existing = Chart.getChart(canvas);
      if (existing) {
        try { existing.destroy(); } catch (e) {}
      }
    });
  }

  function _buildHeatingCard(t) {
    const eid = t.entity_id;
    const roomName = t.name || eid;

    const card = document.createElement('article');
    card.className = 'heating-card' + (t.available ? '' : ' heating-unavailable');
    card.id = 'heatingCard-' + eid;
    card.dataset.entityId = eid;
    card.dataset.roomName = roomName;

    // Kopfzeile: Raumname + Status + Ist-Temperatur groß
    const head = document.createElement('div');
    head.className = 'heating-card-head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'heating-card-title-wrap';

    const nameEl = document.createElement('span');
    nameEl.className = 'heating-card-name';
    nameEl.textContent = roomName;

    const stateEl = document.createElement('span');
    stateEl.className = 'heating-card-state';
    stateEl.id = 'heatingState-' + eid;
    stateEl.textContent = t.available ? String(t.state || 'IDLE').toUpperCase() : 'NICHT VERFÜGBAR';

    titleWrap.appendChild(nameEl);
    titleWrap.appendChild(stateEl);

    const curHead = document.createElement('div');
    curHead.className = 'heating-card-current-head';

    const curLabel = document.createElement('span');
    curLabel.className = 'heating-current-label';
    curLabel.textContent = 'IST';

    const curVal = document.createElement('span');
    curVal.className = 'heating-current-val';
    curVal.id = 'heatingCurrent-' + eid;
    curVal.textContent = (t.current_temperature !== null && t.current_temperature !== undefined)
      ? _formatHeatingTempDE(t.current_temperature) + ' °C'
      : '-- °C';

    curHead.appendChild(curLabel);
    curHead.appendChild(curVal);

    head.appendChild(titleWrap);
    head.appendChild(curHead);

    // Inneres 2-Spalten-Raster: links Drehregler (~220px), rechts Einzelgraph
    const body = document.createElement('div');
    body.className = 'heating-card-body';

    const dialCol = document.createElement('div');
    dialCol.className = 'heating-dial-col';

    const dialIst = document.createElement('div');
    dialIst.className = 'heating-dial-ist';

    const dialIstLbl = document.createElement('span');
    dialIstLbl.className = 'heating-current-label';
    dialIstLbl.textContent = 'IST-TEMP';

    const dialIstVal = document.createElement('span');
    dialIstVal.className = 'heating-dial-ist-val';
    dialIstVal.id = 'heatingDialCurrent-' + eid;
    dialIstVal.textContent = curVal.textContent;

    dialIst.appendChild(dialIstLbl);
    dialIst.appendChild(dialIstVal);

    const dialEl = document.createElement('div');
    dialEl.className = 'heating-dial';
    dialEl.id = 'heatingDial-' + eid;
    dialEl.dataset.entityId = eid;
    dialEl.dataset.roomName = roomName;

    const hintEl = document.createElement('div');
    hintEl.className = 'heating-dial-hint';
    hintEl.textContent = 'ZIEHEN ODER MAUSRAD · 14–26 °C';

    dialCol.appendChild(dialIst);
    dialCol.appendChild(dialEl);
    dialCol.appendChild(hintEl);

    const chartCol = document.createElement('div');
    chartCol.className = 'heating-chart-col';

    const chartPanel = document.createElement('div');
    chartPanel.className = 'heating-chart-panel';

    const canvas = document.createElement('canvas');
    canvas.id = 'heatingChart-' + eid;

    const overlay = document.createElement('div');
    overlay.className = 'heating-chart-overlay';
    overlay.id = 'heatingOverlay-' + eid;
    overlay.style.display = 'none';

    chartPanel.appendChild(canvas);
    chartPanel.appendChild(overlay);
    chartCol.appendChild(chartPanel);

    body.appendChild(dialCol);
    body.appendChild(chartCol);

    card.appendChild(head);
    card.appendChild(body);

    _initHeatingDial(dialEl, eid, roomName);
    return card;
  }

  async function loadHeatingThermostats() {
    const statusEl = document.getElementById('heatingLastUpdate');
    const grid = document.getElementById('heatingGrid');
    if (!grid) return;

    try {
      const resp = await fetch('/api/heating/thermostats');
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.error || ('HTTP ' + resp.status));
      }
      const data = await resp.json();
      const thermostats = Array.isArray(data.thermostats) ? data.thermostats : [];

      if (thermostats.length === 0) {
        _destroyAllHeatingCharts(grid);
        heatingDialState = {};
        heatingEntitySignature = '__empty__';
        grid.innerHTML = '<div class="lcars-card" style="color:var(--c-text-muted); font-family:var(--mono-family); font-size:0.85rem;">KEINE THERMOSTATE GEFUNDEN.</div>';
        if (statusEl) statusEl.textContent = 'SYNC: ' + new Date().toLocaleTimeString('de-DE') + ' (0 GERÄTE)';
        return;
      }

      const signature = thermostats.map(t => t.entity_id).join('|');
      const domSig = _getExistingHeatingSignature(grid);
      let rebuilt = false;

      if (signature !== domSig) {
        _destroyAllHeatingCharts(grid);
        heatingDialState = {};
        grid.innerHTML = '';
        thermostats.forEach(t => {
          grid.appendChild(_buildHeatingCard(t));
        });
        rebuilt = true;
      }
      heatingEntitySignature = signature;

      // Karten aktualisieren ohne gerade gezogene Drehregler zurückzusetzen
      thermostats.forEach(t => {
        const eid = t.entity_id;
        const roomName = t.name || eid;
        const card = document.getElementById('heatingCard-' + eid);
        const stateEl = document.getElementById('heatingState-' + eid);
        const curEl = document.getElementById('heatingCurrent-' + eid);
        const dialCurEl = document.getElementById('heatingDialCurrent-' + eid);
        const dialEl = document.getElementById('heatingDial-' + eid);

        if (card) {
          card.classList.toggle('heating-unavailable', !t.available);
          const nameNode = card.querySelector('.heating-card-name');
          if (nameNode) nameNode.textContent = roomName;
        }
        if (stateEl) {
          const stateText = t.available ? String(t.state || 'IDLE').toUpperCase() : 'NICHT VERFÜGBAR';
          stateEl.textContent = stateText;
          stateEl.classList.toggle('state-heat', Boolean(t.available && stateText === 'HEAT'));
          stateEl.classList.toggle('state-idle', Boolean(t.available && stateText !== 'HEAT'));
        }

        const formattedIst = (t.current_temperature !== null && t.current_temperature !== undefined)
          ? _formatHeatingTempDE(t.current_temperature) + ' °C'
          : '-- °C';
        if (curEl) curEl.textContent = formattedIst;
        if (dialCurEl) dialCurEl.textContent = formattedIst;

        const dialState = _initHeatingDial(dialEl, eid, roomName);
        if (dialState) {
          dialState.available = Boolean(t.available);
          const serverTarget = (t.target_temperature !== null && t.target_temperature !== undefined)
            ? Number(t.target_temperature)
            : dialState.committedValue;
          dialState.committedValue = serverTarget;

          // Flag isDragging (sowie aktiver POST / Mausrad / Tastatur-Edit) schützt den Regler vor Rücksprüngen
          if (!dialState.isDragging && !dialState.isSaving && !dialState.hasKeyboardEdit && !dialState.wheelTimer) {
            _updateHeatingDialVisual(dialState, serverTarget, t.current_temperature);
          } else {
            _updateHeatingDialCurrentDot(dialState, t.current_temperature);
          }
        }
      });

      if (rebuilt && lastHeatingHistoryData) {
        if (typeof ensureChart === 'function') {
          ensureChart(() => renderHeatingHistoryCharts(lastHeatingHistoryData));
        } else {
          renderHeatingHistoryCharts(lastHeatingHistoryData);
        }
      }

      if (statusEl) {
        statusEl.textContent = 'SYNC: ' + new Date().toLocaleTimeString('de-DE') + ' (' + thermostats.length + ' THERMOSTATE)';
      }
    } catch (err) {
      console.warn('loadHeatingThermostats error:', err);
      if (statusEl) statusEl.textContent = 'SYNC FEHLER: ' + err.message;
    }
  }

  function renderHeatingHistoryCharts(data) {
    if (!data || typeof Chart === 'undefined') return;

    const labels = Array.isArray(data.labels) ? data.labels : [];
    const seriesList = Array.isArray(data.series) ? data.series : [];

    const isVisionGlass = document.documentElement.getAttribute('data-theme') === 'vision-glass';
    const gridColor = isVisionGlass ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.12)';
    const tickColor = isVisionGlass ? '#475569' : '#aeb9cb';
    const textColor = isVisionGlass ? '#151c22' : '#e8eef7';
    const istColor = isVisionGlass ? '#c2410c' : '#ffcc66';
    const sollColor = isVisionGlass ? '#0369a1' : '#7aa2ff';

    seriesList.forEach(s => {
      const canvas = document.getElementById('heatingChart-' + s.entity_id);
      if (!canvas) return;

      // Vorhandene Chart-Instanz dieses Canvas sauber entfernen
      const existing = Chart.getChart(canvas);
      if (existing) {
        existing.destroy();
      }

      const currentArr = Array.isArray(s.current) ? s.current : [];
      const targetArr = Array.isArray(s.target) ? s.target : [];

      // Gültige Ist-Datenpunkte zählen
      const validIstIndices = [];
      currentArr.forEach((v, idx) => {
        if (v !== null && v !== undefined && !Number.isNaN(Number(v))) {
          validIstIndices.push(idx);
        }
      });

      const hasSparseHistory = validIstIndices.length < 3;

      // Overlay-Hinweis bei weniger als 3 Ist-Punkten ein-/ausblenden
      const overlayEl = document.getElementById('heatingOverlay-' + s.entity_id);
      if (overlayEl) {
        if (hasSparseHistory) {
          const sinceTime = (validIstIndices.length > 0 && labels[validIstIndices[0]])
            ? labels[validIstIndices[0]]
            : new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
          overlayEl.textContent = 'VERLAUF WIRD AUFGEBAUT — DATEN SEIT ' + sinceTime;
          overlayEl.style.display = 'flex';
        } else {
          overlayEl.style.display = 'none';
        }
      }

      const datasets = [
        {
          label: 'Ist',
          data: currentArr,
          borderColor: istColor,
          backgroundColor: istColor,
          borderWidth: 2,
          pointRadius: 2,
          pointHoverRadius: 4,
          fill: false,
          tension: 0.25,
          spanGaps: false
        },
        {
          label: 'Soll',
          data: targetArr,
          borderColor: sollColor,
          backgroundColor: sollColor,
          borderWidth: 2,
          borderDash: [6, 4],
          pointRadius: 2,
          pointHoverRadius: 4,
          fill: false,
          tension: 0.15,
          spanGaps: false
        }
      ];

      // Bei weniger als 3 Punkten: durchgezogene dünne gestrichelte Sollwert-Referenz über den gesamten Zeitraum
      if (hasSparseHistory && labels.length > 0) {
        let refTarget = null;
        for (let i = targetArr.length - 1; i >= 0; i--) {
          if (targetArr[i] !== null && targetArr[i] !== undefined && !Number.isNaN(Number(targetArr[i]))) {
            refTarget = Number(targetArr[i]);
            break;
          }
        }
        if (refTarget === null && heatingDialState[s.entity_id]) {
          const ds = heatingDialState[s.entity_id];
          if (ds.committedValue !== null && ds.committedValue !== undefined && !Number.isNaN(Number(ds.committedValue))) {
            refTarget = Number(ds.committedValue);
          }
        }
        if (refTarget !== null) {
          datasets.push({
            label: 'Soll-Referenz',
            data: labels.map(() => refTarget),
            borderColor: sollColor,
            backgroundColor: sollColor,
            borderWidth: 1.5,
            borderDash: [5, 5],
            pointRadius: 0,
            pointHoverRadius: 0,
            fill: false,
            tension: 0
          });
        }
      }

      new Chart(canvas, {
        type: 'line',
        data: {
          labels: labels,
          datasets: datasets
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          animation: { duration: 180 },
          interaction: {
            mode: 'index',
            intersect: false
          },
          plugins: {
            legend: {
              display: true,
              position: 'top',
              align: 'end',
              labels: {
                color: textColor,
                boxWidth: 16,
                padding: 8,
                filter: function(item) {
                  return item.text !== 'Soll-Referenz';
                },
                font: {
                  family: 'Share Tech Mono, monospace',
                  size: 11
                }
              }
            },
            tooltip: {
              callbacks: {
                label: function(ctx) {
                  const val = ctx.parsed && ctx.parsed.y;
                  if (val === null || val === undefined || Number.isNaN(val)) {
                    return ctx.dataset.label + ': -- °C';
                  }
                  return ctx.dataset.label + ': ' + _formatHeatingTempDE(val) + ' °C';
                }
              }
            }
          },
          scales: {
            x: {
              ticks: {
                color: tickColor,
                autoSkip: true,
                maxTicksLimit: 8,
                font: { family: 'Share Tech Mono, monospace', size: 10 }
              },
              grid: {
                color: gridColor
              }
            },
            y: {
              min: 14,
              max: 26,
              ticks: {
                stepSize: 2,
                color: tickColor,
                font: { family: 'Share Tech Mono, monospace', size: 10 },
                callback: function(value) { return value + ' °C'; }
              },
              grid: {
                color: gridColor
              }
            }
          }
        }
      });
    });
  }

  async function loadHeatingHistory(hours) {
    const h = parseInt(hours || currentHeatingHours || 24, 10);
    currentHeatingHours = Number.isNaN(h) ? 24 : Math.max(1, Math.min(72, h));

    [24, 12, 6].forEach(opt => {
      const btn = document.getElementById('heatingRange-' + opt);
      if (btn) {
        btn.classList.toggle('active-range', opt === currentHeatingHours);
      }
    });

    try {
      // Ein einziger Request versorgt alle sechs Einzelgraphen
      const resp = await fetch('/api/heating/history?hours=' + encodeURIComponent(currentHeatingHours));
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.error || ('HTTP ' + resp.status));
      }
      const data = await resp.json();
      lastHeatingHistoryData = data;
      if (typeof ensureChart === 'function') {
        ensureChart(() => renderHeatingHistoryCharts(data));
      } else {
        renderHeatingHistoryCharts(data);
      }
    } catch (err) {
      console.warn('loadHeatingHistory error:', err);
      const statusEl = document.getElementById('heatingLastUpdate');
      if (statusEl) statusEl.textContent = 'VERLAUF FEHLER: ' + err.message;
    }
  }

  async function setHeatingTarget(entityId, targetTemp, opts) {
    const options = opts || {};
    const statusEl = document.getElementById('heatingLastUpdate');
    const state = heatingDialState[entityId];
    // Vorherigen bestätigten Wert für Rückgängig und Fehler-Rollback merken
    const prevValue = state ? state.committedValue : null;

    // Ein neuer Setzvorgang verwirft einen ggf. offenen Rückgängig-Banner
    hideHeatingUndoToast();

    const temp = _clampHeatingDialVal(targetTemp);
    if (Number.isNaN(Number(targetTemp))) {
      const msg = 'Ungültiger Sollwert für ' + entityId;
      showHeatingToast(msg, true);
      if (statusEl) statusEl.textContent = 'FEHLER: ' + msg;
      if (state && prevValue !== null) {
        _updateHeatingDialVisual(state, prevValue);
      }
      return;
    }

    if (state) {
      state.isSaving = true;
      if (state.dialEl) state.dialEl.classList.add('is-saving');
    }

    try {
      const resp = await fetch('/api/heating/setpoint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entity_id: entityId, temperature: temp })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.success) {
        throw new Error(data.error || ('HTTP ' + resp.status));
      }

      const confirmedVal = (data.target_temperature !== null && data.target_temperature !== undefined)
        ? Number(data.target_temperature)
        : temp;

      if (state) {
        state.committedValue = confirmedVal;
        _updateHeatingDialVisual(state, confirmedVal);
      }

      if (typeof playLcarsBeep === 'function') playLcarsBeep(880, 1320);

      const roomLabel = (state && state.roomName) ? state.roomName : entityId;
      const okMsg = roomLabel + ' auf ' + _formatHeatingTempDE(confirmedVal) + ' °C gesetzt';
      if (!options.isUndo && prevValue !== null && prevValue !== undefined) {
        showHeatingUndoToast(entityId, roomLabel, confirmedVal, prevValue);
      } else {
        showHeatingToast(okMsg, false);
      }
      if (statusEl) statusEl.textContent = 'OK: ' + okMsg;

      await loadHeatingThermostats();
      await loadHeatingHistory(currentHeatingHours || 24);
    } catch (err) {
      // Bei Fehler Drehregler auf alten bestätigten Wert zurücksetzen
      if (state && prevValue !== null) {
        _updateHeatingDialVisual(state, prevValue);
      }
      if (typeof playLcarsBeep === 'function') playLcarsBeep(300, 150);
      const errMsg = 'Sollwert-Fehler: ' + err.message;
      showHeatingToast(errMsg, true);
      if (statusEl) statusEl.textContent = 'FEHLER: ' + err.message;
    } finally {
      if (state) {
        state.isSaving = false;
        if (state.dialEl) state.dialEl.classList.remove('is-saving');
      }
    }
  }

  // Vorgerenderte Drehregler sofort mit SVG-Skala und Events versehen
  _hydrateExistingHeatingDials();

  // =========================================================================
  // HAUS // 2D-GRUNDRISSKARTE, GERÄTE & RAUM-ZUORDNUNG
  // =========================================================================
  var housePlan = null, houseDevices = [], houseCounts = {}, houseLevel = 'eg',
      houseEditMode = false, houseSelectedDevice = null, houseSelectedRoom = null,
      housePollTimer = null, housePoller = null, houseLastFingerprint = '',
      houseDragging = null, houseLastSyncText = 'SYNC: BEREIT',
      houseListenersBound = false;
  var houseView = '2d';
  var house3d = {
    renderer: null,
    scene: null,
    camera: null,
    controls: null,
    root: null,
    markerRoot: null,
    labels: null,
    raf: 0,
    three: null,
    OrbitControls: null,
    GLTFLoader: null,
    glbRoot: null,
    glbLoading: null,
    resizeBound: false,
    tipEl: null,
    hovered: null,
    selectedMesh: null,
    lastSignature: '',
    lastLevel: '',
    lastCamKey: '',
    pointerBound: false,
    raycaster: null,
    pointerNdc: null,
    resizeRetryRaf: 0
  };

  function _houseEscapeHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function _houseFormatArea(area) {
    if (area === null || area === undefined || Number.isNaN(Number(area))) return '';
    return Number(area).toFixed(2).replace('.', ',') + ' m²';
  }

  function _houseShortLabel(name, maxLen) {
    const s = String(name || '').trim();
    if (s.length <= maxLen) return s;
    return s.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
  }

  function _houseGetCurrentLevelObj() {
    if (!housePlan || !Array.isArray(housePlan.levels)) return null;
    return housePlan.levels.find(l => l.id === houseLevel) || housePlan.levels[0] || null;
  }

  function _houseGetRoomById(roomId) {
    if (!housePlan || !Array.isArray(housePlan.levels) || !roomId) return null;
    for (let i = 0; i < housePlan.levels.length; i++) {
      const lvl = housePlan.levels[i];
      const rooms = lvl.rooms || [];
      for (let j = 0; j < rooms.length; j++) {
        if (rooms[j].id === roomId) {
          return Object.assign({}, rooms[j], { level: lvl.id, levelName: lvl.name, levelShort: lvl.short });
        }
      }
    }
    return null;
  }

  function _houseSetStatus(text) {
    const el = document.getElementById('houseStatus');
    if (el) el.textContent = text;
  }

  function _houseFormatTimeNow() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function _houseComputeFingerprint(devices) {
    if (!Array.isArray(devices)) return '';
    return JSON.stringify(devices.map(d => ({
      id: d.id,
      room: d.room,
      level: d.level,
      x: d.x,
      y: d.y,
      active: d.active,
      state_text: d.state_text,
      values: d.values
    })));
  }

  function _houseEnsureLevelTabs() {
    const tabsEl = document.getElementById('houseLevelTabs');
    if (!tabsEl || !housePlan || !Array.isArray(housePlan.levels)) return;
    if (tabsEl.dataset.built === '1') {
      tabsEl.querySelectorAll('button[data-level]').forEach(btn => {
        btn.classList.toggle('active-range', btn.dataset.level === houseLevel);
      });
      return;
    }
    tabsEl.innerHTML = housePlan.levels.map(lvl => {
      const activeCls = lvl.id === houseLevel ? ' active-range' : '';
      const label = (lvl.short || lvl.id.toUpperCase()) + ' · ' + (lvl.name || lvl.id);
      return '<button type="button" class="left-action-btn' + activeCls + '" data-level="' +
        _houseEscapeHtml(lvl.id) + '" role="tab">' + _houseEscapeHtml(label) + '</button>';
    }).join('');
    tabsEl.dataset.built = '1';
    tabsEl.addEventListener('click', function (evt) {
      const btn = evt.target.closest('button[data-level]');
      if (!btn) return;
      selectHouseLevel(btn.dataset.level);
    });
  }

  function _houseEnsureListeners() {
    if (houseListenersBound) return;
    const sec = document.getElementById('section-house');
    if (!sec) return;
    houseListenersBound = true;

    const editBtn = document.getElementById('houseEditToggle');
    if (editBtn) {
      editBtn.addEventListener('click', function () {
        setHouseEditMode(!houseEditMode);
      });
    }

    const searchInp = document.getElementById('houseDeviceSearch');
    if (searchInp) {
      searchInp.addEventListener('input', function () {
        renderHouseList();
      });
    }

    const svg = document.getElementById('houseSvg2d');
    if (svg) {
      svg.addEventListener('pointerdown', _houseOnSvgPointerDown);
    }

    const onListChange = function (evt) {
      const sel = evt.target.closest('select.house-assign-select');
      if (!sel) return;
      const devId = sel.dataset.device;
      if (!devId) return;
      handleHouseAssign(devId, sel.value);
    };
    const onListClick = function (evt) {
      if (evt.target.closest('select, option, button')) return;
      const row = evt.target.closest('.house-device-row');
      if (!row) return;
      const devId = row.dataset.device;
      if (!devId) return;
      _houseSelectDevice(devId, false);
    };

    const devList = document.getElementById('houseDeviceList');
    const unList = document.getElementById('houseUnassignedList');
    if (devList) {
      devList.addEventListener('change', onListChange);
      devList.addEventListener('click', onListClick);
    }
    if (unList) {
      unList.addEventListener('change', onListChange);
      unList.addEventListener('click', onListClick);
    }
  }

  function startHousePolling() {
    if (housePollTimer) return;
    housePollTimer = setInterval(function () {
      if (currentCategory !== 'house') return;
      if (document.hidden) return;
      if (houseDragging) return;
      const searchEl = document.querySelector('#houseDeviceSearch');
      if (searchEl && searchEl.matches(':focus')) return;
      loadHouseData(false);
    }, 30000);
    housePoller = housePollTimer;
  }

  function stopHousePolling() {
    if (housePollTimer) {
      clearInterval(housePollTimer);
      housePollTimer = null;
      housePoller = null;
    }
  }

  async function loadHouseData(force = false) {
    const sec = document.getElementById('section-house');
    const svg = document.getElementById('houseSvg2d');
    if (!sec || !svg) return;

    _houseEnsureListeners();

    try {
      let planResp = null;
      let devResp = null;

      if (!housePlan) {
        const res = await Promise.all([
          fetch('/api/house/plan', { credentials: 'same-origin' }),
          fetch('/api/house/devices', { credentials: 'same-origin' })
        ]);
        planResp = res[0];
        devResp = res[1];
      } else {
        devResp = await fetch('/api/house/devices', { credentials: 'same-origin' });
      }

      if ((planResp && planResp.status === 403) || (devResp && devResp.status === 403)) {
        _houseSetStatus('KEIN ZUGRIFF');
        return;
      }
      if ((planResp && planResp.status === 502) || (devResp && devResp.status === 502)) {
        _houseSetStatus('HA FEHLER');
        return;
      }
      if (planResp && !planResp.ok) {
        _houseSetStatus('PLAN FEHLER (' + planResp.status + ')');
        return;
      }
      if (!devResp || !devResp.ok) {
        _houseSetStatus('FEHLER (' + (devResp ? devResp.status : 'NET') + ')');
        return;
      }

      let isFirstRender = false;
      if (planResp) {
        housePlan = await planResp.json();
        isFirstRender = true;
        if (housePlan && Array.isArray(housePlan.levels) && !housePlan.levels.some(l => l.id === houseLevel)) {
          houseLevel = housePlan.levels[0] ? housePlan.levels[0].id : 'eg';
        }
        _houseEnsureLevelTabs();
      }

      const devData = await devResp.json();
      const nextDevices = Array.isArray(devData.devices) ? devData.devices : [];
      const nextCounts = devData.counts || {
        total: nextDevices.length,
        assigned: nextDevices.filter(d => d.has_room).length,
        unassigned: nextDevices.filter(d => !d.has_room).length
      };
      const fp = _houseComputeFingerprint(nextDevices);

      houseDevices = nextDevices;
      houseCounts = nextCounts;
      houseLastSyncText = 'SYNC: ' + _houseFormatTimeNow();
      if (!houseEditMode && houseView !== '3d') {
        _houseSetStatus(houseLastSyncText);
      }

      if (force || isFirstRender || fp !== houseLastFingerprint) {
        houseLastFingerprint = fp;
        renderHouseSvg();
        renderHouseList();
        renderHouseRoomInfo();
        if (houseView === '3d' && typeof renderHouse3D === 'function') {
          renderHouse3D();
        }
      }
    } catch (err) {
      console.warn('loadHouseData error:', err);
      _houseSetStatus('HA FEHLER');
    }
  }

  function selectHouseLevel(level) {
    if (!level) return;
    houseLevel = level;
    houseSelectedRoom = null;
    _houseEnsureLevelTabs();
    if (houseView === '3d' && typeof renderHouse3D === 'function') {
      renderHouse3D();
    } else {
      renderHouseSvg();
    }
    renderHouseList();
    renderHouseRoomInfo();
  }

  function setHouseEditMode(enabled) {
    if (enabled === true && houseView === '3d' && typeof setHouseView === 'function') {
      setHouseView('2d');
    }
    houseEditMode = Boolean(enabled);
    const btn = document.getElementById('houseEditToggle');
    const svg = document.getElementById('houseSvg2d');
    if (btn) {
      btn.classList.toggle('is-on', houseEditMode);
      btn.textContent = houseEditMode ? '✎ EDIT-MODUS · AN' : '✎ EDIT-MODUS';
    }
    if (svg) {
      svg.classList.toggle('edit-mode', houseEditMode);
    }
    _houseSetStatus(houseEditMode ? 'EDIT: GERÄTE ZIEHEN' : houseLastSyncText);
  }

  function renderHouseRoomInfo() {
    const box = document.getElementById('houseRoomInfo');
    if (!box) return;

    if (!houseSelectedRoom) {
      const lvl = _houseGetCurrentLevelObj();
      const lvlName = lvl ? (lvl.short + ' · ' + lvl.name) : '';
      const countLvl = houseDevices.filter(d => d.level === houseLevel).length;
      box.innerHTML =
        '<div class="house-room-info-title">' + _houseEscapeHtml(lvlName || 'RAUM AUSWÄHLEN') + '</div>' +
        '<div class="house-room-info-meta">' +
          '<span>Geräte auf Ebene: <strong>' + countLvl + '</strong></span>' +
          '<span>Klick auf Raum zeigt Details</span>' +
        '</div>';
      return;
    }

    const room = _houseGetRoomById(houseSelectedRoom);
    if (!room) {
      houseSelectedRoom = null;
      renderHouseRoomInfo();
      return;
    }

    const devsInRoom = houseDevices.filter(d => d.room === room.id);
    const areaStr = room.area !== null && room.area !== undefined ? _houseFormatArea(room.area) : '—';
    const noteStr = room.area_note ? ' (' + room.area_note + ')' : '';
    const assignTag = room.assignable ? 'ZUWEISBAR' : 'NICHT ZUWEISBAR';

    box.innerHTML =
      '<div class="house-room-info-title">' + _houseEscapeHtml(room.name) + '</div>' +
      '<div class="house-room-info-meta">' +
        '<span>Fläche: <strong>' + _houseEscapeHtml(areaStr + noteStr) + '</strong></span>' +
        '<span>Geräte: <strong>' + devsInRoom.length + '</strong></span>' +
        '<span>' + _houseEscapeHtml(assignTag) + '</span>' +
      '</div>';
  }

  function _houseRoomPolygon(r) {
    if (r && Array.isArray(r.polygon) && r.polygon.length >= 3) return r.polygon;
    if (r && Array.isArray(r.rect) && r.rect.length === 4) {
      const rx = Number(r.rect[0]) || 0, ry = Number(r.rect[1]) || 0,
            rw = Number(r.rect[2]) || 1, rh = Number(r.rect[3]) || 1;
      return [[rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]];
    }
    return [[0, 0], [1, 0], [1, 1], [0, 1]];
  }

  function _housePolyBbox(poly) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < poly.length; i++) {
      const x = Number(poly[i][0]), y = Number(poly[i][1]);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (!Number.isFinite(minX)) return [0, 0, 1, 1];
    return [minX, minY, maxX - minX, maxY - minY];
  }

  function _housePolyArea(poly) {
    let a = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const p1 = poly[i], p2 = poly[(i + 1) % n];
      a += Number(p1[0]) * Number(p2[1]) - Number(p2[0]) * Number(p1[1]);
    }
    return Math.abs(a) * 0.5;
  }

  function _houseDistPtSeg(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    if (l2 <= 1e-12) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  function _houseDistPtPolyEdges(px, py, poly) {
    let best = Infinity;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const p1 = poly[i], p2 = poly[(i + 1) % n];
      const d = _houseDistPtSeg(px, py, Number(p1[0]), Number(p1[1]), Number(p2[0]), Number(p2[1]));
      if (d < best) best = d;
    }
    return best;
  }

  function _housePointInPoly(px, py, poly, eps = 1e-6) {
    if (!Array.isArray(poly) || poly.length < 3) return false;
    if (_houseDistPtPolyEdges(px, py, poly) <= eps) return true;
    let inside = false;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const x1 = Number(poly[i][0]), y1 = Number(poly[i][1]);
      const x2 = Number(poly[(i + 1) % n][0]), y2 = Number(poly[(i + 1) % n][1]);
      if ((y1 > py) !== (y2 > py)) {
        const xInt = x1 + (py - y1) * (x2 - x1) / (y2 - y1);
        if (px < xInt) inside = !inside;
      }
    }
    return inside;
  }

  function _housePolyCentroid(poly, bbox) {
    const n = poly.length;
    if (n < 3) {
      const bb = bbox || _housePolyBbox(poly);
      return { x: bb[0] + bb[2] * 0.5, y: bb[1] + bb[3] * 0.5 };
    }
    let a2 = 0, cx = 0, cy = 0;
    for (let i = 0; i < n; i++) {
      const x1 = Number(poly[i][0]), y1 = Number(poly[i][1]);
      const x2 = Number(poly[(i + 1) % n][0]), y2 = Number(poly[(i + 1) % n][1]);
      const cr = x1 * y2 - x2 * y1;
      a2 += cr;
      cx += (x1 + x2) * cr;
      cy += (y1 + y2) * cr;
    }
    if (Math.abs(a2) > 1e-9) {
      cx /= 3 * a2;
      cy /= 3 * a2;
    } else {
      cx = poly.reduce((s, p) => s + Number(p[0]), 0) / n;
      cy = poly.reduce((s, p) => s + Number(p[1]), 0) / n;
    }
    if (_housePointInPoly(cx, cy, poly)) {
      return { x: cx, y: cy };
    }
    const bb = bbox || _housePolyBbox(poly);
    let best = { x: bb[0] + bb[2] * 0.5, y: bb[1] + bb[3] * 0.5 };
    let bestD = -1;
    for (let ix = 1; ix <= 9; ix++) {
      for (let iy = 1; iy <= 9; iy++) {
        const sx = bb[0] + bb[2] * (ix / 10);
        const sy = bb[1] + bb[3] * (iy / 10);
        if (_housePointInPoly(sx, sy, poly)) {
          const d = _houseDistPtPolyEdges(sx, sy, poly);
          if (d > bestD) { bestD = d; best = { x: sx, y: sy }; }
        }
      }
    }
    return best;
  }

  function _housePullIntoPoly(px, py, poly, bbox, margin = 0.10) {
    const c = _housePolyCentroid(poly, bbox);
    const cDist = _houseDistPtPolyEdges(c.x, c.y, poly);
    const effMargin = Math.min(margin, Math.max(0.01, cDist * 0.5));
    const isOk = (tx, ty) => _housePointInPoly(tx, ty, poly) && _houseDistPtPolyEdges(tx, ty, poly) >= effMargin;
    if (isOk(px, py)) return { x: px, y: py };
    let lo = 0, hi = 1;
    for (let k = 0; k < 26; k++) {
      const mid = (lo + hi) * 0.5;
      const tx = c.x + (px - c.x) * mid;
      const ty = c.y + (py - c.y) * mid;
      if (isOk(tx, ty)) lo = mid; else hi = mid;
    }
    return { x: c.x + (px - c.x) * lo, y: c.y + (py - c.y) * lo };
  }

  function _housePolyToPointsAttr(poly) {
    return poly.map(p => Number(p[0]).toFixed(3) + ',' + Number(p[1]).toFixed(3)).join(' ');
  }

  function _housePolyToPathD(poly) {
    if (!poly || !poly.length) return '';
    return 'M ' + poly.map(p => Number(p[0]).toFixed(3) + ' ' + Number(p[1]).toFixed(3)).join(' L ') + ' Z';
  }

  function _houseInsetOutlinePath(outline, halfW) {
    if (!outline || outline.length < 3) return '';
    const bb = _housePolyBbox(outline);
    // Wenn outline achsenparalleles Rechteck ist, exakt um halfW nach innen versetzen
    if (outline.length === 4) {
      const x0 = bb[0] + halfW, y0 = bb[1] + halfW;
      const x1 = bb[0] + bb[2] - halfW, y1 = bb[1] + bb[3] - halfW;
      if (x1 > x0 && y1 > y0) {
        return _housePolyToPathD([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
      }
    }
    return _housePolyToPathD(outline);
  }

  function renderHouseSvg() {
    const svg = document.getElementById('houseSvg2d');
    if (!svg || !housePlan) return;

    const lvl = _houseGetCurrentLevelObj();
    if (!lvl) return;

    const fp = housePlan.footprint || { width: 4.67, depth: 11.06 };
    const wallsCfg = housePlan.walls || { outer: 0.22, inner: 0.10 };
    const wOuter = Number(wallsCfg.outer) || 0.22;
    const wInner = Number(wallsCfg.inner) || 0.10;

    const outline = (Array.isArray(lvl.outline) && lvl.outline.length >= 3)
      ? lvl.outline
      : [[0, 0], [Number(fp.width) || 4.67, 0], [Number(fp.width) || 4.67, Number(fp.depth) || 11.06], [0, Number(fp.depth) || 11.06]];
    const ob = _housePolyBbox(outline);
    const W = ob[2] || Number(fp.width) || 4.67;
    const D = ob[3] || Number(fp.depth) || 11.06;

    const doors = Array.isArray(lvl.doors) ? lvl.doors : [];
    const windows = Array.isArray(lvl.windows) ? lvl.windows : [];
    const stairs = Array.isArray(lvl.stairs) ? lvl.stairs : [];
    const rooms = Array.isArray(lvl.rooms) ? lvl.rooms : [];

    const entranceDoor = doors.find(d => d.kind === 'entrance');
    const bottomExtra = entranceDoor ? 0.52 : 0.18;
    const vbMinX = ob[0] - 0.14;
    const vbMinY = ob[1] - 0.78;
    const vbW = W + 0.28;
    const vbH = D + 0.78 + bottomExtra;

    svg.setAttribute('viewBox', vbMinX.toFixed(2) + ' ' + vbMinY.toFixed(2) + ' ' + vbW.toFixed(2) + ' ' + vbH.toFixed(2));
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    svg.classList.toggle('edit-mode', houseEditMode);

    const roomsById = {};
    for (let i = 0; i < rooms.length; i++) {
      roomsById[rooms[i].id] = rooms[i];
    }

    let parts = [];

    // 0. Kompass oben rechts über dem Plan (Plan-oben = SSW 202,5°)
    const orient = housePlan.orientation || {};
    const arrowDir = orient.arrow_at_top || 'SSW';
    const bearingVal = orient.bearing_deg !== undefined ? Number(orient.bearing_deg).toFixed(1).replace('.', ',') + '°' : '202,5°';
    const compX = ob[0] + W - 0.22;
    const compY = ob[1] - 0.15;
    parts.push(
      '<g id="houseCompass" transform="translate(' + compX.toFixed(2) + ',' + compY.toFixed(2) + ')">' +
        '<line class="house-compass-arrow" x1="0" y1="0.02" x2="0" y2="-0.46" stroke-width="0.045" />' +
        '<polygon class="house-compass-arrow" points="0,-0.55 -0.09,-0.38 0.09,-0.38" />' +
        '<text class="house-compass-text" x="-0.16" y="-0.32" font-size="0.20" text-anchor="end">' + _houseEscapeHtml(arrowDir) + '</text>' +
        '<text class="house-compass-text" x="-0.16" y="-0.10" font-size="0.15" text-anchor="end" opacity="0.82">' + _houseEscapeHtml(bearingVal) + '</text>' +
      '</g>'
    );

    // 1. Wandlinien & Wandkörper (unter den Raumflächen)
    let wallParts = ['<g class="house-walls" pointer-events="none">'];
    // Even-Odd Wandfüllung zwischen outline und allen Raum-Polygonen (bildet 10/15/22/24 cm Wände & Schächte exakt ab)
    let wallFillD = _housePolyToPathD(outline);
    for (let i = 0; i < rooms.length; i++) {
      wallFillD += ' ' + _housePolyToPathD(_houseRoomPolygon(rooms[i]));
    }
    wallParts.push('<path class="house-wall-fill" d="' + wallFillD + '" fill-rule="evenodd" />');
    // Außenkontur-Pfad mit stroke-width = walls.outer
    wallParts.push(
      '<path class="house-wall-outline" d="' + _houseInsetOutlinePath(outline, wOuter * 0.5) +
      '" fill="none" stroke-width="' + wOuter.toFixed(3) + '" stroke-linejoin="miter" />'
    );
    // Alle Raumkanten mit stroke-width = walls.inner unter den Raumfarben
    for (let i = 0; i < rooms.length; i++) {
      const poly = _houseRoomPolygon(rooms[i]);
      wallParts.push(
        '<polygon class="house-wall-inner" points="' + _housePolyToPointsAttr(poly) +
        '" fill="none" stroke-width="' + wInner.toFixed(3) + '" stroke-linejoin="miter" />'
      );
    }
    // Opake Raum-Grundflächen, damit Innenwand-Striche nicht unter halbtransparenten Raumfarben durchscheinen
    for (let i = 0; i < rooms.length; i++) {
      const poly = _houseRoomPolygon(rooms[i]);
      wallParts.push('<polygon class="house-room-underlay" points="' + _housePolyToPointsAttr(poly) + '" />');
    }
    wallParts.push('</g>');
    parts.push(wallParts.join(''));

    // 2. Raumflächen als <polygon>
    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i];
      const poly = _houseRoomPolygon(r);
      const color = r.color || '#6B7A90';
      const rkind = r.kind || 'room';
      const isSel = houseSelectedRoom === r.id;

      let fillOp = '0.16';
      let dashAttr = '';
      if (rkind === 'outdoor') {
        fillOp = '0.10';
        dashAttr = ' stroke-dasharray="0.14 0.08"';
      } else if (rkind === 'tech') {
        fillOp = '0.06';
      }

      parts.push(
        '<g class="house-room' + (isSel ? ' is-selected' : '') + '" data-room="' +
          _houseEscapeHtml(r.id) + '" data-kind="' + _houseEscapeHtml(rkind) + '">' +
          '<polygon class="house-room-poly" points="' + _housePolyToPointsAttr(poly) +
            '" fill="' + _houseEscapeHtml(color) + '" fill-opacity="' + fillOp +
            '" stroke="' + _houseEscapeHtml(color) + '" stroke-width="0.03"' + dashAttr + ' />' +
        '</g>'
      );
    }

    // 3. Treppen (polygon + treads + Richtungspfeil + AUF/AB)
    if (stairs.length) {
      let stParts = ['<g class="house-stairs" pointer-events="none">'];
      for (let i = 0; i < stairs.length; i++) {
        const st = stairs[i];
        const spoly = Array.isArray(st.polygon) ? st.polygon : [];
        if (spoly.length < 3) continue;
        stParts.push(
          '<polygon class="house-stair-poly" points="' + _housePolyToPointsAttr(spoly) +
          '" fill="#9fb3cc" fill-opacity="0.06" stroke="#9fb3cc" stroke-width="0.025" />'
        );
        const treads = Array.isArray(st.treads) ? st.treads : [];
        for (let t = 0; t < treads.length; t++) {
          const seg = treads[t];
          if (!Array.isArray(seg) || seg.length !== 2) continue;
          stParts.push(
            '<line class="house-stair-tread" x1="' + Number(seg[0][0]).toFixed(3) + '" y1="' + Number(seg[0][1]).toFixed(3) +
            '" x2="' + Number(seg[1][0]).toFixed(3) + '" y2="' + Number(seg[1][1]).toFixed(3) +
            '" stroke-width="0.025" />'
          );
        }
        // Richtungspfeil vom ersten zum letzten Tritt in Laufrichtung
        if (treads.length >= 2) {
          const first = treads[0];
          const last = treads[treads.length - 1];
          const sx1 = (Number(first[0][0]) + Number(first[1][0])) * 0.5;
          const sy1 = (Number(first[0][1]) + Number(first[1][1])) * 0.5;
          const sx2 = (Number(last[0][0]) + Number(last[1][0])) * 0.5;
          const sy2 = (Number(last[0][1]) + Number(last[1][1])) * 0.5;
          const dx = sx2 - sx1, dy = sy2 - sy1;
          const len = Math.hypot(dx, dy);
          if (len > 0.05) {
            const ux = dx / len, uy = dy / len;
            const nx = -uy, ny = ux;
            const tipX = sx2, tipY = sy2;
            const headLen = 0.14, headHalfW = 0.075;
            const baseX = tipX - ux * headLen, baseY = tipY - uy * headLen;
            const p1x = baseX + nx * headHalfW, p1y = baseY + ny * headHalfW;
            const p2x = baseX - nx * headHalfW, p2y = baseY - ny * headHalfW;
            stParts.push(
              '<line class="house-stair-arrow" x1="' + sx1.toFixed(3) + '" y1="' + sy1.toFixed(3) +
              '" x2="' + baseX.toFixed(3) + '" y2="' + baseY.toFixed(3) + '" stroke-width="0.03" />' +
              '<polygon class="house-stair-arrow" points="' +
                tipX.toFixed(3) + ',' + tipY.toFixed(3) + ' ' +
                p1x.toFixed(3) + ',' + p1y.toFixed(3) + ' ' +
                p2x.toFixed(3) + ',' + p2y.toFixed(3) + '" />'
            );
            const dirLabel = st.direction === 'up' ? 'AUF' : (st.direction === 'down' ? 'AB' : '');
            if (dirLabel) {
              const mx = (sx1 + sx2) * 0.5;
              const my = (sy1 + sy2) * 0.5;
              stParts.push(
                '<text class="house-stair-label" x="' + mx.toFixed(3) + '" y="' + (my + 0.04).toFixed(3) +
                '" font-size="0.12" text-anchor="middle">' + dirLabel + '</text>'
              );
            }
          }
        }
      }
      stParts.push('</g>');
      parts.push(stParts.join(''));
    }

    // 4. Raum-Labels am Polygon-Flächenschwerpunkt
    let labelParts = ['<g class="house-room-labels" pointer-events="none">'];
    for (let i = 0; i < rooms.length; i++) {
      const r = rooms[i];
      const poly = _houseRoomPolygon(r);
      const bb = Array.isArray(r.bbox) && r.bbox.length === 4 ? r.bbox.map(Number) : _housePolyBbox(poly);
      let c = _housePolyCentroid(poly, bb);

      // Falls Schwerpunkt direkt auf einer Treppe liegt (z.B. OG Flur), leicht in den freien Bereich schieben
      for (let s = 0; s < stairs.length; s++) {
        const st = stairs[s];
        if (st.room === r.id && Array.isArray(st.polygon) && _housePointInPoly(c.x, c.y, st.polygon)) {
          const sbb = _housePolyBbox(st.polygon);
          const candRight = { x: (sbb[0] + sbb[2] + bb[0] + bb[2]) * 0.5, y: c.y };
          if (_housePointInPoly(candRight.x, candRight.y, poly) && !_housePointInPoly(candRight.x, candRight.y, st.polygon)) {
            c = candRight;
          }
        }
      }

      const planLabel = r.plan_label || r.name || r.id;
      const areaText = r.area_note ? String(r.area_note) : (r.area !== null && r.area !== undefined ? _houseFormatArea(r.area) : '');
      const hasArea = Boolean(areaText);
      const isNarrowVertical = bb[2] < 0.65 && bb[3] > 1.0 && planLabel.length > 6;

      if (isNarrowVertical) {
        const fs = Math.min(0.16, Math.max(0.11, (bb[3] * 0.72) / Math.max(4, planLabel.length * 0.62)));
        labelParts.push(
          '<text class="house-room-label" x="' + c.x.toFixed(3) + '" y="' + c.y.toFixed(3) +
          '" font-size="' + fs.toFixed(3) + '" text-anchor="middle" dominant-baseline="central" ' +
          'transform="rotate(-90 ' + c.x.toFixed(3) + ' ' + c.y.toFixed(3) + ')">' +
          _houseEscapeHtml(planLabel) + '</text>'
        );
      } else {
        const maxWidth = Math.max(0.45, bb[2] - 0.14);
        const baseFs = 0.24;
        const estW = planLabel.length * baseFs * 0.62;
        const lblFs = estW > maxWidth ? Math.max(0.11, baseFs * (maxWidth / estW)) : baseFs;
        const areaFs = Math.min(0.16, lblFs * 0.72);
        const lblY = hasArea ? c.y - 0.04 : c.y + lblFs * 0.35;

        labelParts.push(
          '<text class="house-room-label" x="' + c.x.toFixed(3) + '" y="' + lblY.toFixed(3) +
          '" font-size="' + lblFs.toFixed(3) + '" text-anchor="middle">' + _houseEscapeHtml(planLabel) + '</text>'
        );
        if (hasArea) {
          const estAreaW = areaText.length * areaFs * 0.58;
          const fitAreaFs = estAreaW > maxWidth ? Math.max(0.095, areaFs * (maxWidth / estAreaW)) : areaFs;
          labelParts.push(
            '<text class="house-room-area" x="' + c.x.toFixed(3) + '" y="' + (c.y + Math.max(0.18, lblFs * 0.85)).toFixed(3) +
            '" font-size="' + fitAreaFs.toFixed(3) + '" text-anchor="middle">' + _houseEscapeHtml(areaText) + '</text>'
          );
        }
      }
    }
    labelParts.push('</g>');
    parts.push(labelParts.join(''));

    // 5. Türen (Wand-Lücke + Türblatt + Viertelkreis-Schwenkbogen)
    if (doors.length) {
      let doorParts = ['<g class="house-doors" pointer-events="none">'];
      for (let i = 0; i < doors.length; i++) {
        const d = doors[i];
        if (!Array.isArray(d.a) || !Array.isArray(d.b)) continue;
        const ax = Number(d.a[0]), ay = Number(d.a[1]);
        const bx = Number(d.b[0]), by = Number(d.b[1]);
        const dx = bx - ax, dy = by - ay;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 0.05) continue;
        const width = Number(d.width) || segLen;
        const mx = (ax + bx) * 0.5, my = (ay + by) * 0.5;

        const isHeavy = d.kind === 'entrance' || d.kind === 'terrace';
        const gapWidth = (isHeavy || (Array.isArray(d.rooms) && d.rooms.includes('outside')))
          ? (wOuter + 0.08)
          : (Math.max(wInner, 0.24) + 0.04);

        // Normale in Zielraum (swing === 'out' -> rooms[1], sonst rooms[0])
        const n1x = -dy / segLen, n1y = dx / segLen;
        const n2x = dy / segLen, n2y = -dx / segLen;
        const dRooms = Array.isArray(d.rooms) ? d.rooms : [];
        const targetRoomId = d.swing === 'out' ? dRooms[1] : dRooms[0];
        let nx = n1x, ny = n1y;
        const probe = 0.30;

        if (targetRoomId === 'outside') {
          const in1 = _housePointInPoly(mx + n1x * probe, my + n1y * probe, outline);
          const in2 = _housePointInPoly(mx + n2x * probe, my + n2y * probe, outline);
          if (in1 && !in2) { nx = n2x; ny = n2y; }
        } else if (targetRoomId && roomsById[targetRoomId]) {
          const tPoly = _houseRoomPolygon(roomsById[targetRoomId]);
          const in1 = _housePointInPoly(mx + n1x * probe, my + n1y * probe, tPoly);
          const in2 = _housePointInPoly(mx + n2x * probe, my + n2y * probe, tPoly);
          if (!in1 && in2) {
            nx = n2x; ny = n2y;
          } else if (!in1 && !in2) {
            const tc = _housePolyCentroid(tPoly, roomsById[targetRoomId].bbox);
            const dot1 = (tc.x - mx) * n1x + (tc.y - my) * n1y;
            if (dot1 < 0) { nx = n2x; ny = n2y; }
          }
        }

        const isHingeB = d.hinge === 'b';
        const hx = isHingeB ? bx : ax;
        const hy = isHingeB ? by : ay;
        const px = isHingeB ? ax : bx;
        const py = isHingeB ? ay : by;
        const tx = hx + nx * width;
        const ty = hy + ny * width;

        // Sweep-Flag im SVG-Koordinatensystem (y nach unten) für den 90°-Viertelkreis
        const cross = (tx - hx) * (py - hy) - (ty - hy) * (px - hx);
        const sweepFlag = cross > 0 ? 1 : 0;
        const leafSW = isHeavy ? '0.04' : '0.03';
        const arcSW = isHeavy ? '0.04' : '0.025';

        doorParts.push(
          '<g class="house-door" data-door="' + _houseEscapeHtml(d.id || '') + '" data-kind="' + _houseEscapeHtml(d.kind || 'interior') + '">' +
            '<line class="house-door-gap" x1="' + ax.toFixed(3) + '" y1="' + ay.toFixed(3) +
              '" x2="' + bx.toFixed(3) + '" y2="' + by.toFixed(3) +
              '" stroke-width="' + gapWidth.toFixed(3) + '" stroke-linecap="butt" />' +
            '<line class="house-door-leaf" x1="' + hx.toFixed(3) + '" y1="' + hy.toFixed(3) +
              '" x2="' + tx.toFixed(3) + '" y2="' + ty.toFixed(3) +
              '" stroke-width="' + leafSW + '" stroke-linecap="round" />' +
            '<path class="house-door-arc" d="M ' + tx.toFixed(3) + ' ' + ty.toFixed(3) +
              ' A ' + width.toFixed(3) + ' ' + width.toFixed(3) + ' 0 0 ' + sweepFlag + ' ' +
              px.toFixed(3) + ' ' + py.toFixed(3) +
              '" fill="none" stroke-width="' + arcSW + '" stroke-dasharray="0.06 0.04" />' +
          '</g>'
        );

        if (d.kind === 'entrance') {
          const ex = mx;
          const ey = ob[1] + D;
          doorParts.push(
            '<g class="house-entrance">' +
              '<polygon points="' + ex.toFixed(3) + ',' + (ey + 0.04).toFixed(3) + ' ' +
                (ex - 0.10).toFixed(3) + ',' + (ey + 0.18).toFixed(3) + ' ' +
                (ex + 0.10).toFixed(3) + ',' + (ey + 0.18).toFixed(3) + '" fill="var(--c-gold, #edb378)" />' +
              '<text class="house-entrance-label" x="' + ex.toFixed(3) + '" y="' + (ey + 0.39).toFixed(3) +
                '" font-size="0.17" text-anchor="middle">▸ EINGANG</text>' +
            '</g>'
          );
        }
      }
      doorParts.push('</g>');
      parts.push(doorParts.join(''));
    }

    // 6. Fenster (Wand-Lücke + zwei parallele cyanfarbene Linien im Abstand 0.05 m + Endkappen)
    if (windows.length) {
      let winParts = ['<g class="house-windows" pointer-events="none">'];
      const halfSep = 0.025; // Gesamtabstand 0.05 m
      for (let i = 0; i < windows.length; i++) {
        const w = windows[i];
        if (!Array.isArray(w.a) || !Array.isArray(w.b)) continue;
        const ax = Number(w.a[0]), ay = Number(w.a[1]);
        const bx = Number(w.b[0]), by = Number(w.b[1]);
        const dx = bx - ax, dy = by - ay;
        const len = Math.hypot(dx, dy);
        if (len < 0.05) continue;
        const nx = (-dy / len) * halfSep;
        const ny = (dx / len) * halfSep;
        const gapSW = (wOuter + 0.08).toFixed(3);

        winParts.push(
          '<g class="house-window" data-window="' + _houseEscapeHtml(w.id || '') + '">' +
            '<line class="house-window-gap" x1="' + ax.toFixed(3) + '" y1="' + ay.toFixed(3) +
              '" x2="' + bx.toFixed(3) + '" y2="' + by.toFixed(3) +
              '" stroke-width="' + gapSW + '" stroke-linecap="butt" />' +
            '<line class="house-window-glass" x1="' + (ax + nx).toFixed(3) + '" y1="' + (ay + ny).toFixed(3) +
              '" x2="' + (bx + nx).toFixed(3) + '" y2="' + (by + ny).toFixed(3) + '" stroke-width="0.02" />' +
            '<line class="house-window-glass" x1="' + (ax - nx).toFixed(3) + '" y1="' + (ay - ny).toFixed(3) +
              '" x2="' + (bx - nx).toFixed(3) + '" y2="' + (by - ny).toFixed(3) + '" stroke-width="0.02" />' +
            '<line class="house-window-glass" x1="' + (ax - nx).toFixed(3) + '" y1="' + (ay - ny).toFixed(3) +
              '" x2="' + (ax + nx).toFixed(3) + '" y2="' + (ay + ny).toFixed(3) + '" stroke-width="0.02" />' +
            '<line class="house-window-glass" x1="' + (bx - nx).toFixed(3) + '" y1="' + (by - ny).toFixed(3) +
              '" x2="' + (bx + nx).toFixed(3) + '" y2="' + (by + ny).toFixed(3) + '" stroke-width="0.02" />' +
          '</g>'
        );
      }
      winParts.push('</g>');
      parts.push(winParts.join(''));
    }

    // 7. Geräte-Marker dieser Ebene (inkl. Leuchten-Indikator .house-lamp für kind === 'light')
    const levelDevs = houseDevices.filter(d => d.level === lvl.id && d.x !== null && d.y !== null);
    for (let i = 0; i < levelDevs.length; i++) {
      const d = levelDevs[i];
      const cls = 'house-marker' + (d.active ? ' is-active' : '') + (houseSelectedDevice === d.id ? ' is-selected' : '');
      const shortName = _houseShortLabel(d.name || d.id, 14);
      let lampSvg = '';
      if (d.kind === 'light') {
        lampSvg =
          '<g class="house-lamp' + (d.active ? ' is-on' : '') + '" pointer-events="none">' +
            '<circle cx="0" cy="-0.18" r="0.035" />' +
            '<line x1="-0.06" y1="-0.20" x2="-0.11" y2="-0.23" stroke-width="0.02" stroke-linecap="round" />' +
            '<line x1="0.06" y1="-0.20" x2="0.11" y2="-0.23" stroke-width="0.02" stroke-linecap="round" />' +
          '</g>';
      }
      parts.push(
        '<g class="' + cls + '" data-device="' + _houseEscapeHtml(d.id) + '" data-kind="' + _houseEscapeHtml(d.kind || 'default') +
          '" transform="translate(' + Number(d.x).toFixed(2) + ',' + Number(d.y).toFixed(2) + ')">' +
          '<circle class="house-marker-sel-ring" cx="0" cy="0" r="0.225" fill="none" />' +
          '<circle class="house-marker-circle" cx="0" cy="0" r="0.175" />' +
          lampSvg +
          '<text class="house-marker-icon" x="0" y="0" font-size="0.20" text-anchor="middle" dominant-baseline="central" pointer-events="none">' +
            _houseEscapeHtml(d.icon || '⚙️') + '</text>' +
          '<text class="house-marker-handle" x="0.16" y="-0.15" font-size="0.13" text-anchor="middle" dominant-baseline="central" pointer-events="none">✥</text>' +
          '<text class="house-marker-label" x="0" y="0.31" font-size="0.13" text-anchor="middle" pointer-events="none">' +
            _houseEscapeHtml(shortName) + '</text>' +
        '</g>'
      );
    }

    svg.innerHTML = parts.join('');
  }

  function _houseBuildAssignSelectOptions(selectedRoom, placeholderText) {
    let html = '<option value="">' + _houseEscapeHtml(placeholderText) + '</option>';
    if (!housePlan || !Array.isArray(housePlan.levels)) return html;
    for (let i = 0; i < housePlan.levels.length; i++) {
      const lvl = housePlan.levels[i];
      const assignableRooms = (lvl.rooms || []).filter(r => r.assignable);
      if (!assignableRooms.length) continue;
      html += '<optgroup label="' + _houseEscapeHtml((lvl.short || lvl.id.toUpperCase()) + ' · ' + (lvl.name || lvl.id)) + '">';
      for (let j = 0; j < assignableRooms.length; j++) {
        const r = assignableRooms[j];
        const selAttr = selectedRoom === r.id ? ' selected' : '';
        html += '<option value="' + _houseEscapeHtml(r.id) + '"' + selAttr + '>' + _houseEscapeHtml(r.name) + '</option>';
      }
      html += '</optgroup>';
    }
    return html;
  }

  function _houseRenderDeviceRow(dev, isUnassigned) {
    const roomObj = dev.room ? _houseGetRoomById(dev.room) : null;
    const roomLabel = roomObj ? roomObj.name : '';
    const isSel = houseSelectedDevice === dev.id;

    let chipsHtml = '';
    const vals = Array.isArray(dev.values) ? dev.values : [];
    for (let i = 0; i < vals.length; i++) {
      const v = vals[i];
      const txt = [v.label, v.value, v.unit].filter(Boolean).join(' ');
      chipsHtml += '<span class="house-chip' + (v.active ? ' is-active' : '') + '">' + _houseEscapeHtml(txt) + '</span>';
    }
    // Batterie-Chip ergänzen, falls battery != null und noch kein BATTERIE-Chip vorhanden
    if (dev.battery !== null && dev.battery !== undefined && !vals.some(v => v.label === 'BATTERIE')) {
      chipsHtml += '<span class="house-chip">BATTERIE ' + _houseEscapeHtml(dev.battery) + ' %</span>';
    }

    const selectPlaceholder = isUnassigned ? 'Raum wählen…' : '— kein Raum —';
    const optionsHtml = _houseBuildAssignSelectOptions(dev.room || '', selectPlaceholder);

    return (
      '<div class="house-device-row' + (isSel ? ' is-selected' : '') + '" data-device="' + _houseEscapeHtml(dev.id) +
        '" data-kind="' + _houseEscapeHtml(dev.kind || 'default') + '">' +
        '<div class="house-row-head">' +
          '<span class="house-row-icon">' + _houseEscapeHtml(dev.icon || '⚙️') + '</span>' +
          '<span class="house-row-name" title="' + _houseEscapeHtml(dev.name || dev.id) + '">' + _houseEscapeHtml(dev.name || dev.id) + '</span>' +
          '<span class="house-row-state">' + _houseEscapeHtml(dev.state_text || '') + '</span>' +
        '</div>' +
        (chipsHtml ? '<div class="house-row-chips">' + chipsHtml + '</div>' : '') +
        '<div class="house-row-controls">' +
          (roomLabel ? '<span class="house-row-room">' + _houseEscapeHtml(roomLabel) + '</span>' : '') +
          '<select class="house-assign-select lcars-select" data-device="' + _houseEscapeHtml(dev.id) + '" aria-label="Raum für ' + _houseEscapeHtml(dev.name || dev.id) + '">' +
            optionsHtml +
          '</select>' +
        '</div>' +
      '</div>'
    );
  }

  function renderHouseList() {
    const devListEl = document.getElementById('houseDeviceList');
    const unListEl = document.getElementById('houseUnassignedList');
    const unCountEl = document.getElementById('houseUnassignedCount');
    if (!devListEl || !unListEl) return;

    const searchEl = document.getElementById('houseDeviceSearch');
    const query = searchEl ? searchEl.value.trim().toLowerCase() : '';

    const matchesSearch = function (dev) {
      if (!query) return true;
      const hay = ((dev.name || '') + ' ' + (dev.id || '')).toLowerCase();
      return hay.includes(query);
    };

    const assignedOnLevel = houseDevices.filter(d => d.has_room && d.level === houseLevel && matchesSearch(d));
    const allUnassigned = houseDevices.filter(d => !d.has_room);
    const filteredUnassigned = allUnassigned.filter(matchesSearch);

    if (unCountEl) {
      const cnt = typeof houseCounts.unassigned === 'number' ? houseCounts.unassigned : allUnassigned.length;
      unCountEl.textContent = String(cnt);
    }

    if (assignedOnLevel.length) {
      devListEl.innerHTML = assignedOnLevel.map(d => _houseRenderDeviceRow(d, false)).join('');
    } else {
      devListEl.innerHTML = '<div class="house-empty">' +
        (query ? 'Keine Treffer auf dieser Ebene.' : 'Keine Geräte auf dieser Ebene zugewiesen.') +
      '</div>';
    }

    if (filteredUnassigned.length) {
      unListEl.innerHTML = filteredUnassigned.map(d => _houseRenderDeviceRow(d, true)).join('');
    } else if (!allUnassigned.length) {
      unListEl.innerHTML = '<div class="house-empty">Alle Geräte sind zugeordnet.</div>';
    } else {
      unListEl.innerHTML = '<div class="house-empty">Keine Treffer bei nicht zugewiesenen Geräten.</div>';
    }
  }

  async function handleHouseAssign(deviceId, room) {
    if (!deviceId) return;
    const roomPayload = room ? room : null;
    try {
      const resp = await fetch('/api/house/assign', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: deviceId, room: roomPayload })
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        _houseSetStatus(data.error || ('ZUORDNUNG FEHLER (' + resp.status + ')'));
        await loadHouseData(true);
        return;
      }
      await loadHouseData(true);
    } catch (err) {
      console.warn('handleHouseAssign error:', err);
      _houseSetStatus('ZUORDNUNG FEHLER');
      await loadHouseData(true);
    }
  }

  function _houseClientToSvgMeters(svg, clientX, clientY) {
    try {
      const ctm = svg.getScreenCTM();
      if (ctm && typeof svg.createSVGPoint === 'function') {
        const pt = svg.createSVGPoint();
        pt.x = clientX;
        pt.y = clientY;
        const local = pt.matrixTransform(ctm.inverse());
        if (!Number.isNaN(local.x) && !Number.isNaN(local.y)) {
          return { x: local.x, y: local.y };
        }
      }
    } catch (_) {}
    const rect = svg.getBoundingClientRect();
    const vb = (svg.getAttribute('viewBox') || '0 -0.75 4.67 10.85').split(/\s+/).map(Number);
    const vx = vb[0] || 0, vy = vb[1] || -0.75, vw = vb[2] || 4.67, vh = vb[3] || 10.85;
    const rx = rect.width ? (clientX - rect.left) / rect.width : 0;
    const ry = rect.height ? (clientY - rect.top) / rect.height : 0;
    return { x: vx + rx * vw, y: vy + ry * vh };
  }

  function _houseSnap005(val) {
    return Math.round(val * 20) / 20;
  }

  function _houseFindRoomAtPoint(levelObj, mx, my) {
    if (!levelObj || !Array.isArray(levelObj.rooms)) return null;
    let best = null;
    let bestArea = Infinity;
    for (let i = 0; i < levelObj.rooms.length; i++) {
      const r = levelObj.rooms[i];
      if (!r.assignable) continue;
      const poly = _houseRoomPolygon(r);
      if (_housePointInPoly(mx, my, poly)) {
        const pArea = _housePolyArea(poly);
        if (pArea <= bestArea) {
          bestArea = pArea;
          best = r;
        }
      }
    }
    return best;
  }

  function _houseClampToRoom(roomObj, mx, my) {
    if (!roomObj) {
      return { x: _houseSnap005(mx), y: _houseSnap005(my) };
    }
    const poly = _houseRoomPolygon(roomObj);
    const bb = Array.isArray(roomObj.bbox) && roomObj.bbox.length === 4
      ? roomObj.bbox.map(Number)
      : _housePolyBbox(poly);
    const cx = Math.max(bb[0], Math.min(bb[0] + bb[2], mx));
    const cy = Math.max(bb[1], Math.min(bb[1] + bb[3], my));
    let fx = _houseSnap005(cx);
    let fy = _houseSnap005(cy);
    if (!_housePointInPoly(fx, fy, poly)) {
      const pulled = _housePullIntoPoly(fx, fy, poly, bb, 0.10);
      fx = _houseSnap005(pulled.x);
      fy = _houseSnap005(pulled.y);
      if (!_housePointInPoly(fx, fy, poly)) {
        const cen = _housePolyCentroid(poly, bb);
        for (let step = 1; step <= 20; step++) {
          const t = 1 - step / 20;
          const candX = _houseSnap005(cen.x + (pulled.x - cen.x) * t);
          const candY = _houseSnap005(cen.y + (pulled.y - cen.y) * t);
          if (_housePointInPoly(candX, candY, poly)) {
            fx = candX;
            fy = candY;
            break;
          }
        }
      }
    }
    return { x: fx, y: fy };
  }

  function _houseSelectDevice(deviceId, scrollIntoView) {
    houseSelectedDevice = deviceId;
    const dev = houseDevices.find(d => d.id === deviceId);
    if (dev && dev.room) {
      houseSelectedRoom = dev.room;
    }
    renderHouseSvg();
    renderHouseRoomInfo();

    document.querySelectorAll('#section-house .house-device-row').forEach(row => {
      row.classList.toggle('is-selected', row.dataset.device === deviceId);
    });

    if (scrollIntoView) {
      const row = document.querySelector('#section-house .house-device-row[data-device="' + CSS.escape(deviceId) + '"]');
      if (row && typeof row.scrollIntoView === 'function') {
        row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }

  function _houseOnSvgPointerDown(evt) {
    const svg = document.getElementById('houseSvg2d');
    if (!svg) return;

    const markerEl = evt.target.closest('.house-marker');
    if (markerEl) {
      const deviceId = markerEl.dataset.device;
      if (!deviceId) return;

      if (!houseEditMode) {
        _houseSelectDevice(deviceId, true);
        return;
      }

      evt.preventDefault();
      const dev = houseDevices.find(d => d.id === deviceId);
      if (!dev) return;

      const startPt = _houseClientToSvgMeters(svg, evt.clientX, evt.clientY);
      const origX = Number(dev.x) || startPt.x;
      const origY = Number(dev.y) || startPt.y;
      const offsetX = origX - startPt.x;
      const offsetY = origY - startPt.y;

      markerEl.classList.add('is-dragging');
      houseDragging = {
        deviceId: deviceId,
        markerEl: markerEl,
        origX: origX,
        origY: origY,
        curX: origX,
        curY: origY,
        moved: false
      };

      const onMove = function (moveEvt) {
        if (!houseDragging) return;
        const pt = _houseClientToSvgMeters(svg, moveEvt.clientX, moveEvt.clientY);
        const nx = pt.x + offsetX;
        const ny = pt.y + offsetY;
        const dist = Math.hypot(nx - houseDragging.origX, ny - houseDragging.origY);
        if (dist >= 0.05) {
          houseDragging.moved = true;
        }
        houseDragging.curX = nx;
        houseDragging.curY = ny;
        markerEl.setAttribute('transform', 'translate(' + nx.toFixed(2) + ',' + ny.toFixed(2) + ')');
      };

      const cleanup = function () {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        markerEl.classList.remove('is-dragging');
      };

      const onCancel = function () {
        cleanup();
        houseDragging = null;
        renderHouseSvg();
      };

      const onUp = async function () {
        const drag = houseDragging;
        cleanup();
        houseDragging = null;
        if (!drag) return;

        if (!drag.moved) {
          _houseSelectDevice(drag.deviceId, true);
          return;
        }

        const snappedX = _houseSnap005(drag.curX);
        const snappedY = _houseSnap005(drag.curY);
        const levelObj = _houseGetCurrentLevelObj();
        const foundRoom = _houseFindRoomAtPoint(levelObj, snappedX, snappedY);
        const currentRoomObj = _houseGetRoomById(dev.room);
        const targetRoomObj = foundRoom || currentRoomObj;
        const targetRoomId = targetRoomObj ? targetRoomObj.id : dev.room;
        const clamped = _houseClampToRoom(targetRoomObj, snappedX, snappedY);

        try {
          if (targetRoomId && targetRoomId !== dev.room) {
            const assignResp = await fetch('/api/house/assign', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ device_id: drag.deviceId, room: targetRoomId })
            });
            if (!assignResp.ok) {
              const errData = await assignResp.json().catch(() => ({}));
              _houseSetStatus(errData.error || 'RAUMWECHSEL FEHLER');
              await loadHouseData(true);
              return;
            }
          }

          const posResp = await fetch('/api/house/position', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ device_id: drag.deviceId, x: clamped.x, y: clamped.y })
          });
          if (!posResp.ok) {
            const errData = await posResp.json().catch(() => ({}));
            _houseSetStatus(errData.error || 'POSITION FEHLER');
          }
        } catch (err) {
          console.warn('house drag save error:', err);
          _houseSetStatus('SPEICHERFEHLER');
        }
        await loadHouseData(true);
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      return;
    }

    const roomEl = evt.target.closest('.house-room');
    if (roomEl) {
      const roomId = roomEl.dataset.room;
      if (!roomId) return;
      houseSelectedRoom = roomId;
      renderHouseSvg();
      renderHouseRoomInfo();
    }
  }

  // =========================================================================
  // HAUS // 3D-ANSICHT (THREE.JS + ORBITCONTROLS + GLTF)
  // =========================================================================
  function _house3dKindColor(kind) {
    switch (kind) {
      case 'climate': return 0xeb9432;
      case 'light':
      case 'switch': return 0xf2c14e;
      case 'sensor': return 0x4dd0e1;
      case 'binary_sensor': return 0x9b7ede;
      case 'media_player': return 0xe86fa0;
      case 'vacuum': return 0x7bd389;
      case 'solar': return 0xffb300;
      default: return 0x9fb3cc;
    }
  }

  function _house3dMakeLabelSprite(THREE, text, widthPx, heightPx, fontSpec, scaleX, scaleY) {
    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, widthPx, heightPx);
      ctx.font = fontSpec;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(4, Math.round(heightPx * 0.1));
      ctx.strokeStyle = 'rgba(6, 10, 18, 0.92)';
      const labelStr = String(text || '').trim();
      ctx.strokeText(labelStr, widthPx / 2, heightPx / 2, widthPx - 12);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(labelStr, widthPx / 2, heightPx / 2, widthPx - 12);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.set(scaleX, scaleY, 1);
    return sprite;
  }

  function _house3dHideTip() {
    const tip = house3d.tipEl || document.getElementById('house3dTip');
    if (tip) {
      tip.style.display = 'none';
    }
    house3d.hovered = null;
  }

  function _house3dShowTip(dev, clientX, clientY) {
    const tip = house3d.tipEl || document.getElementById('house3dTip');
    const pane = document.getElementById('houseMapPane');
    if (!tip || !pane || !dev) return;
    house3d.tipEl = tip;

    tip.textContent = '';

    const titleEl = document.createElement('strong');
    titleEl.textContent = (dev.icon ? dev.icon + ' ' : '') + (dev.name || dev.id);
    tip.appendChild(titleEl);

    if (dev.state_text) {
      const stateEl = document.createElement('div');
      stateEl.textContent = String(dev.state_text);
      tip.appendChild(stateEl);
    }

    const vals = Array.isArray(dev.values) ? dev.values : [];
    const hasBatChip = vals.some(v => v && v.label === 'BATTERIE');
    if (vals.length || (dev.battery !== null && dev.battery !== undefined && !hasBatChip)) {
      const chipsWrap = document.createElement('div');
      for (let i = 0; i < vals.length; i++) {
        const v = vals[i];
        if (!v) continue;
        const chip = document.createElement('span');
        chip.className = 'house-chip' + (v.active ? ' is-active' : '');
        chip.textContent = [v.label, v.value, v.unit].filter(Boolean).join(' ');
        chipsWrap.appendChild(chip);
      }
      if (dev.battery !== null && dev.battery !== undefined && !hasBatChip) {
        const batChip = document.createElement('span');
        batChip.className = 'house-chip';
        batChip.textContent = 'BATTERIE ' + String(dev.battery) + ' %';
        chipsWrap.appendChild(batChip);
      }
      tip.appendChild(chipsWrap);
    }

    tip.style.display = 'block';
    const paneRect = pane.getBoundingClientRect();
    const relX = clientX - paneRect.left + 14;
    const relY = clientY - paneRect.top + 14;
    const maxX = Math.max(8, pane.clientWidth - tip.offsetWidth - 8);
    const maxY = Math.max(8, pane.clientHeight - tip.offsetHeight - 8);
    const clampedX = Math.max(8, Math.min(maxX, relX));
    const clampedY = Math.max(8, Math.min(maxY, relY));
    tip.style.left = Math.round(clampedX) + 'px';
    tip.style.top = Math.round(clampedY) + 'px';
  }

  function _houseRenderDeviceInfo(dev) {
    const box = document.getElementById('houseRoomInfo');
    if (!box || !dev) return;

    const roomObj = dev.room ? _houseGetRoomById(dev.room) : null;
    const roomLabel = roomObj ? roomObj.name : 'Nicht zugewiesen';
    const vals = Array.isArray(dev.values) ? dev.values : [];
    const hasBatChip = vals.some(v => v && v.label === 'BATTERIE');

    box.textContent = '';

    const titleEl = document.createElement('div');
    titleEl.className = 'house-room-info-title';
    titleEl.textContent = (dev.icon ? dev.icon + ' ' : '') + (dev.name || dev.id);
    box.appendChild(titleEl);

    const metaEl = document.createElement('div');
    metaEl.className = 'house-room-info-meta';

    const roomSpan = document.createElement('span');
    roomSpan.textContent = 'Raum: ';
    const roomStrong = document.createElement('strong');
    roomStrong.textContent = roomLabel;
    roomSpan.appendChild(roomStrong);
    metaEl.appendChild(roomSpan);

    if (dev.state_text) {
      const stSpan = document.createElement('span');
      stSpan.textContent = 'Status: ';
      const stStrong = document.createElement('strong');
      stStrong.textContent = String(dev.state_text);
      stSpan.appendChild(stStrong);
      metaEl.appendChild(stSpan);
    }
    box.appendChild(metaEl);

    if (vals.length || (dev.battery !== null && dev.battery !== undefined && !hasBatChip)) {
      const chipsDiv = document.createElement('div');
      chipsDiv.className = 'house-row-chips';
      chipsDiv.style.marginTop = '0.35rem';
      for (let i = 0; i < vals.length; i++) {
        const v = vals[i];
        if (!v) continue;
        const chip = document.createElement('span');
        chip.className = 'house-chip' + (v.active ? ' is-active' : '');
        chip.textContent = [v.label, v.value, v.unit].filter(Boolean).join(' ');
        chipsDiv.appendChild(chip);
      }
      if (dev.battery !== null && dev.battery !== undefined && !hasBatChip) {
        const batChip = document.createElement('span');
        batChip.className = 'house-chip';
        batChip.textContent = 'BATTERIE ' + String(dev.battery) + ' %';
        chipsDiv.appendChild(batChip);
      }
      box.appendChild(chipsDiv);
    }
  }

  function _house3dResize() {
    const container = document.getElementById('houseView3d');
    if (!container || !house3d.renderer || !house3d.camera) return false;
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w <= 0 || h <= 0) return false;
    house3d.renderer.setSize(w, h);
    house3d.camera.aspect = w / h;
    house3d.camera.updateProjectionMatrix();
    return true;
  }

  function _house3dRevertUnavailable() {
    const view3d = document.getElementById('houseView3d');
    const svg2d = document.getElementById('houseSvg2d');
    const btn3d = document.getElementById('houseBtn3d');
    const btn2d = document.getElementById('houseBtn2d');
    houseView = '2d';
    stopHouse3DRender();
    _house3dHideTip();
    if (view3d) view3d.style.display = 'none';
    if (svg2d) svg2d.style.display = 'block';
    if (btn3d) btn3d.classList.remove('active-range');
    if (btn2d) btn2d.classList.add('active-range');
    _houseSetStatus('3D NICHT VERFÜGBAR');
  }

  function _house3dPickDevice(clientX, clientY) {
    const pickRoot = house3d.markerRoot || house3d.root;
    if (!house3d.renderer || !house3d.camera || !pickRoot || !house3d.raycaster || !house3d.pointerNdc) {
      return null;
    }
    const rect = house3d.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    house3d.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    house3d.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    house3d.raycaster.setFromCamera(house3d.pointerNdc, house3d.camera);
    const hits = house3d.raycaster.intersectObjects(pickRoot.children, true);
    for (let i = 0; i < hits.length; i++) {
      let obj = hits[i].object;
      while (obj) {
        if (obj.userData && obj.userData.deviceId) {
          return { deviceId: obj.userData.deviceId, object: obj };
        }
        obj = obj.parent;
      }
    }
    return null;
  }

  function _house3dBindPointer() {
    if (house3d.pointerBound || !house3d.renderer || !house3d.renderer.domElement) return;
    house3d.pointerBound = true;
    const dom = house3d.renderer.domElement;
    let downX = 0;
    let downY = 0;

    dom.addEventListener('pointerdown', function (evt) {
      downX = evt.clientX;
      downY = evt.clientY;
    });

    dom.addEventListener('pointermove', function (evt) {
      if (houseView !== '3d' || currentCategory !== 'house') return;
      const hit = _house3dPickDevice(evt.clientX, evt.clientY);
      if (hit) {
        const dev = houseDevices.find(d => d.id === hit.deviceId);
        if (dev) {
          house3d.hovered = hit.deviceId;
          dom.style.cursor = 'pointer';
          _house3dShowTip(dev, evt.clientX, evt.clientY);
          return;
        }
      }
      dom.style.cursor = 'grab';
      _house3dHideTip();
    });

    dom.addEventListener('pointerleave', function () {
      dom.style.cursor = 'default';
      _house3dHideTip();
    });

    dom.addEventListener('click', function (evt) {
      if (houseView !== '3d' || currentCategory !== 'house') return;
      if (Math.hypot(evt.clientX - downX, evt.clientY - downY) > 6) return;
      const hit = _house3dPickDevice(evt.clientX, evt.clientY);
      if (!hit) return;
      const dev = houseDevices.find(d => d.id === hit.deviceId);
      if (!dev) return;

      houseSelectedDevice = dev.id;
      house3d.selectedMesh = hit.object;
      if (dev.room) {
        houseSelectedRoom = dev.room;
      }
      renderHouseList();
      _houseRenderDeviceInfo(dev);

      const selector = '#section-house .house-device-row[data-device="' +
        (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(dev.id) : dev.id) + '"]';
      const row = document.querySelector(selector);
      if (row && typeof row.scrollIntoView === 'function') {
        row.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  async function loadHouseThree() {
    if (house3d.three && house3d.OrbitControls && house3d.GLTFLoader) return true;
    try {
      const mod = await import('three');
      const oc = await import('three/addons/controls/OrbitControls.js');
      const gl = await import('three/addons/loaders/GLTFLoader.js');
      house3d.three = mod;
      house3d.OrbitControls = oc.OrbitControls || oc.default || oc;
      house3d.GLTFLoader = gl.GLTFLoader || gl.default || gl;
      return Boolean(house3d.three && house3d.OrbitControls && house3d.GLTFLoader);
    } catch (err) {
      console.warn('loadHouseThree error:', err);
      return false;
    }
  }

  async function _house3dLoadGLB() {
    if (house3d.glbRoot) return house3d.glbRoot;
    if (!house3d.GLTFLoader) return null;
    if (house3d.glbLoading) return house3d.glbLoading;

    const loader = new house3d.GLTFLoader();
    house3d.glbLoading = loader.loadAsync('/static/models/house.glb')
      .then(function (gltf) {
        house3d.glbRoot = gltf && gltf.scene ? gltf.scene : null;
        house3d.glbLoading = null;
        if (!house3d.glbRoot) {
          _houseSetStatus('3D-MODELL FEHLT');
        }
        return house3d.glbRoot;
      })
      .catch(function (err) {
        console.warn('_house3dLoadGLB error:', err);
        house3d.glbLoading = null;
        _houseSetStatus('3D-MODELL FEHLT');
        return null;
      });
    return house3d.glbLoading;
  }

  function _house3dApplyLevelVisibility(glb, levelId) {
    if (!glb) return;
    const prefix = String(levelId || houseLevel || 'eg').toUpperCase() + '_';
    glb.visible = true;
    glb.traverse(function (o) {
      if (o === glb) {
        o.visible = true;
        return;
      }
      if (o.name && /^(EG|OG|DG)_/.test(o.name)) {
        o.visible = o.name.indexOf(prefix) === 0;
      } else if (o.isMesh) {
        o.visible = Boolean(o.name && o.name.indexOf(prefix) === 0);
      } else {
        // Container/Parent-Gruppen sichtbar lassen, damit Kinder nicht verschwinden
        o.visible = true;
      }
    });
    glb.updateMatrixWorld(true);
  }

  function stopHouse3DRender() {
    if (house3d.raf) {
      cancelAnimationFrame(house3d.raf);
      house3d.raf = 0;
    }
    if (house3d.resizeRetryRaf) {
      cancelAnimationFrame(house3d.resizeRetryRaf);
      house3d.resizeRetryRaf = 0;
    }
  }

  function _house3dDisposeOverlays() {
    if (!house3d.root) return;
    const geometries = new Set();
    const materials = new Set();
    const textures = new Set();
    house3d.root.traverse(function (obj) {
      if (obj.geometry) geometries.add(obj.geometry);
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (!m) continue;
          materials.add(m);
          if (m.map) textures.add(m.map);
        }
      }
    });
    textures.forEach(t => { if (typeof t.dispose === 'function') t.dispose(); });
    materials.forEach(m => { if (typeof m.dispose === 'function') m.dispose(); });
    geometries.forEach(g => { if (typeof g.dispose === 'function') g.dispose(); });
    if (house3d.scene) {
      house3d.scene.remove(house3d.root);
    }
    house3d.root = null;
    house3d.markerRoot = null;
    house3d.labels = null;
    house3d.hovered = null;
    house3d.selectedMesh = null;
  }

  function disposeHouse3D() {
    stopHouse3DRender();
    _house3dDisposeOverlays();
    // GLB-Root im Cache behalten, nur aus der Szene lösen
    if (house3d.glbRoot && house3d.scene) {
      house3d.scene.remove(house3d.glbRoot);
    }
    house3d.lastSignature = '';
  }

  function house3dSignature() {
    const lvl = _houseGetCurrentLevelObj();
    const wallH = lvl && lvl.wall_height ? Number(lvl.wall_height).toFixed(2) : '2.60';
    const rooms = lvl && Array.isArray(lvl.rooms) ? lvl.rooms : [];
    const theme = document.documentElement ? (document.documentElement.getAttribute('data-theme') || '') : '';
    const roomPart = rooms.map(r => [r.id, r.kind || 'room', r.plan_label || r.name || ''].join(':')).join('|');
    const devPart = houseDevices
      .filter(d => d.level === houseLevel && d.x !== null && d.x !== undefined && d.y !== null && d.y !== undefined)
      .map(d => [d.id, d.kind || '', Number(d.x).toFixed(2), Number(d.y).toFixed(2), Boolean(d.active), d.name || ''].join(':'))
      .join('|');
    return houseLevel + '||' + wallH + '||' + theme + '||' + roomPart + '||' + devPart;
  }

  async function setHouseView(mode) {
    const view3d = document.getElementById('houseView3d');
    const btn3d = document.getElementById('houseBtn3d');
    const svg2d = document.getElementById('houseSvg2d');
    const btn2d = document.getElementById('houseBtn2d');
    if (!view3d || !btn3d) return;

    const nextMode = mode === '3d' ? '3d' : '2d';
    houseView = nextMode;
    const wsEl = document.querySelector('.house-workspace');
    if (wsEl) wsEl.classList.toggle('is-3d', nextMode === '3d');
    house3d.lastCamKey = '';
    view3d.style.display = nextMode === '3d' ? 'block' : 'none';
    if (svg2d) svg2d.style.display = nextMode === '3d' ? 'none' : 'block';
    btn3d.classList.toggle('active-range', nextMode === '3d');
    if (btn2d) btn2d.classList.toggle('active-range', nextMode === '2d');
    _house3dHideTip();

    if (nextMode === '3d') {
      if (typeof setHouseEditMode === 'function' && houseEditMode) {
        setHouseEditMode(false);
      }
      const loaded = await loadHouseThree();
      if (!loaded) {
        _house3dRevertUnavailable();
        return;
      }
      const rendered = await renderHouse3D();
      if (rendered !== false && houseView === '3d') {
        _houseSetStatus('3D: ANSICHT · ZIEHEN IN 2D');
      }
    } else {
      stopHouse3DRender();
      _houseSetStatus(houseEditMode ? 'EDIT: GERÄTE ZIEHEN' : houseLastSyncText);
      if (housePlan) renderHouseSvg();
    }
  }

  async function renderHouse3D(retryAttempt = 0) {
    const container = document.getElementById('houseView3d');
    const btn3d = document.getElementById('houseBtn3d');
    if (!container || !btn3d) return false;
    if (houseView !== '3d') return false;
    if (!housePlan) return false;

    const loaded = await loadHouseThree();
    if (!loaded) {
      _house3dRevertUnavailable();
      return false;
    }

    const w = container.clientWidth;
    const h = container.clientHeight;
    if (w <= 0 || h <= 0) {
      if (retryAttempt < 20) {
        if (house3d.resizeRetryRaf) cancelAnimationFrame(house3d.resizeRetryRaf);
        house3d.resizeRetryRaf = requestAnimationFrame(function () {
          house3d.resizeRetryRaf = 0;
          renderHouse3D(retryAttempt + 1);
        });
        return true;
      }
      return false;
    }

    const THREE = house3d.three;
    const OrbitControls = house3d.OrbitControls;
    const lvl = _houseGetCurrentLevelObj();
    if (!lvl) return false;

    if (!house3d.renderer) {
      try {
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(w, h);
        renderer.setClearColor(0x000000, 0);
        container.innerHTML = '';
        container.appendChild(renderer.domElement);
        house3d.renderer = renderer;
        house3d.scene = new THREE.Scene();
        house3d.camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 100);

        const hemi = new THREE.HemisphereLight(0xcfe0ff, 0x2a3446, 1.6);
        house3d.scene.add(hemi);
        const amb = new THREE.AmbientLight(0xffffff, 0.28);
        house3d.scene.add(amb);
        const dir = new THREE.DirectionalLight(0xffffff, 2.0);
        dir.position.set(6, 12, -4);
        house3d.scene.add(dir);
        const fill = new THREE.DirectionalLight(0xbcd2ff, 0.65);
        fill.position.set(-7, 8, 7);
        house3d.scene.add(fill);

        house3d.raycaster = new THREE.Raycaster();
        house3d.pointerNdc = new THREE.Vector2();
      } catch (err) {
        console.warn('renderHouse3D WebGL init failed:', err);
        _house3dRevertUnavailable();
        return false;
      }
    }

    if (!house3d.resizeBound) {
      house3d.resizeBound = true;
      window.addEventListener('resize', function () {
        if (houseView === '3d' && currentCategory === 'house') {
          _house3dResize();
        }
      });
    }
    _house3dBindPointer();

    const glb = await _house3dLoadGLB();
    if (!glb) {
      _houseSetStatus('3D-MODELL FEHLT');
      return false;
    }
    if (houseView !== '3d') return false;

    if (glb.parent !== house3d.scene) {
      house3d.scene.add(glb);
    }

    // Sichtbarkeit der aktiven Ebene setzen und Bounding-Box nur aus sichtbaren Meshes bilden
    _house3dApplyLevelVisibility(glb, houseLevel);
    const box = new THREE.Box3();
    glb.traverse(function (o) {
      if (o.visible && o.isMesh && o.geometry) {
        box.expandByObject(o);
      }
    });
    if (box.isEmpty()) {
      box.setFromObject(glb);
    }

    // GLB-Bodenplatte hat Dicke 0.06 (min.y = z_off - 0.06); Oberkante Boden = levelBaseY
    const levelBaseY = box.min.y + 0.06;
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(1.0, size.length() / 2);

    _house3dResize();

    const aspect = (house3d.renderer.domElement && house3d.renderer.domElement.clientHeight > 0)
      ? (house3d.renderer.domElement.clientWidth / house3d.renderer.domElement.clientHeight)
      : 1;
    const fovRad = THREE.MathUtils.degToRad((house3d.camera.fov || 45) / 2);
    let dist = (radius / Math.sin(fovRad)) * 1.25;
    if (aspect < 1) {
      dist *= Math.max(1, (1 / aspect) * 0.85);
    }
    const camDir = new THREE.Vector3(0.12, 0.55, -0.83).normalize();
    const camKey = houseLevel + ':' + Math.round(radius * 100) + ':' + aspect.toFixed(2);

    if (!house3d.controls) {
      const controls = new OrbitControls(house3d.camera, house3d.renderer.domElement);
      controls.enableDamping = false;
      controls.maxPolarAngle = Math.PI * 0.48;
      house3d.controls = controls;
    }
    if (house3d.lastCamKey !== camKey) {
      house3d.camera.position.copy(center).addScaledVector(camDir, dist);
      house3d.controls.target.copy(center);
      house3d.controls.minDistance = radius * 0.35;
      house3d.controls.maxDistance = radius * 6;
      house3d.controls.update();
      // Auto-Fit: projizierte Ausdehnung der Bounding-Box in NDC messen, Distanz nachziehen
      try {
        const cam = house3d.camera;
        cam.updateMatrixWorld(true);
        const probe = new THREE.Vector3();
        let maxN = 0;
        for (let cx = 0; cx < 2; cx++) {
          for (let cy = 0; cy < 2; cy++) {
            for (let cz = 0; cz < 2; cz++) {
              probe.set(cx ? box.max.x : box.min.x, cy ? box.max.y : box.min.y, cz ? box.max.z : box.min.z).project(cam);
              maxN = Math.max(maxN, Math.abs(probe.x), Math.abs(probe.y));
            }
          }
        }
        if (maxN > 0.02) {
          const fitFactor = Math.max(0.45, Math.min(3.0, maxN / 0.80));
          const dirToCam = cam.position.clone().sub(center);
          cam.position.copy(center).addScaledVector(dirToCam, fitFactor);
          house3d.controls.update();
        }
      } catch (eFit) { }
      house3d.lastCamKey = camKey;
      house3d.lastLevel = houseLevel;
    }

    const sig = house3dSignature();
    if (!house3d.root || sig !== house3d.lastSignature) {
      _house3dDisposeOverlays();

      const root = new THREE.Group();
      const markerGroup = new THREE.Group();
      const labelsGroup = new THREE.Group();
      const lightsGroup = new THREE.Group();

      const wallHeight = Number(lvl.wall_height) || 2.6;
      const rooms = Array.isArray(lvl.rooms) ? lvl.rooms : [];

      // Raum-Labels über den Flächenschwerpunkten
      for (let i = 0; i < rooms.length; i++) {
        const r = rooms[i];
        const poly = _houseRoomPolygon(r);
        const centroid = _housePolyCentroid(poly, r.bbox);
        const labelText = r.plan_label || r.name || r.id;
        const roomSprite = _house3dMakeLabelSprite(THREE, labelText, 256, 64, 'bold 28px monospace', 1.35, 0.34);
        const labelY = levelBaseY + (r.kind === 'outdoor' ? 0.85 + 0.22 : wallHeight + 0.22);
        roomSprite.position.set(centroid.x, labelY, centroid.y);
        labelsGroup.add(roomSprite);
      }

      // Geräte-Marker, Solar-Anlage und Deckenleuchten dieser Ebene
      let stemGeo = null;
      let stemMat = null;
      let sphereGeo = null;
      let ringGeo = null;
      let ringMat = null;
      let lampGeo = null;
      let activePointLights = 0;

      const levelDevs = houseDevices.filter(d => d.level === houseLevel && d.x !== null && d.x !== undefined && d.y !== null && d.y !== undefined);
      for (let i = 0; i < levelDevs.length; i++) {
        const d = levelDevs[i];
        const dx = Number(d.x);
        const dy = Number(d.y);

        if (d.kind === 'light') {
          if (!lampGeo) {
            lampGeo = new THREE.CylinderGeometry(0.14, 0.14, 0.04, 16);
          }
          const isLit = d.active === true;
          const lampMat = new THREE.MeshStandardMaterial({
            color: 0xd9b26a,
            emissive: 0xffd28a,
            emissiveIntensity: isLit ? 1.6 : 0.12,
            roughness: 0.35
          });
          const lampY = levelBaseY + wallHeight - 0.06;
          const lampMesh = new THREE.Mesh(lampGeo, lampMat);
          lampMesh.position.set(dx, lampY, dy);
          lightsGroup.add(lampMesh);

          if (isLit && activePointLights < 4) {
            const pLight = new THREE.PointLight(0xffd08a, 5.0, 5.5, 2.0);
            pLight.position.set(dx, lampY, dy);
            lightsGroup.add(pLight);
            activePointLights++;
          }
        }

        if (d.kind === 'solar') {
          const solarGroup = new THREE.Group();
          solarGroup.position.set(dx, levelBaseY, dy);
          solarGroup.userData.deviceId = d.id || 'solar';

          const baseMesh = new THREE.Mesh(
            new THREE.CylinderGeometry(0.22, 0.28, 0.12, 12),
            new THREE.MeshStandardMaterial({ color: 0x6f7c8e, roughness: 0.7 })
          );
          baseMesh.position.set(0, 0.06, 0);
          solarGroup.add(baseMesh);

          const mastMesh = new THREE.Mesh(
            new THREE.CylinderGeometry(0.04, 0.05, 0.44, 8),
            new THREE.MeshStandardMaterial({ color: 0x6f7c8e, roughness: 0.7 })
          );
          mastMesh.position.set(0, 0.32, 0);
          solarGroup.add(mastMesh);

          const panelsGroup = new THREE.Group();
          panelsGroup.position.set(0, 0.55, 0);
          panelsGroup.rotation.x = -0.45;
          panelsGroup.rotation.y = 0.08;

          const panelGeo = new THREE.BoxGeometry(0.95, 0.05, 0.62);
          const panelMat = new THREE.MeshStandardMaterial({ color: 0x1c3a70, metalness: 0.3, roughness: 0.35 });
          const frameGeo = new THREE.BoxGeometry(1.01, 0.035, 0.68);
          const frameMat = new THREE.MeshStandardMaterial({
            color: 0xffb300,
            emissive: 0xffb300,
            emissiveIntensity: d.active ? 0.35 : 0.12,
            roughness: 0.4
          });

          const offsets = [-0.52, 0.52];
          for (let p = 0; p < offsets.length; p++) {
            const pMesh = new THREE.Mesh(panelGeo, panelMat);
            pMesh.position.set(offsets[p], 0.01, 0);
            panelsGroup.add(pMesh);

            const fMesh = new THREE.Mesh(frameGeo, frameMat);
            fMesh.position.set(offsets[p], -0.012, 0);
            panelsGroup.add(fMesh);
          }

          solarGroup.add(panelsGroup);

          const solarSprite = _house3dMakeLabelSprite(THREE, 'SOLAR · SSW', 256, 48, 'bold 22px monospace', 1.15, 0.22);
          solarSprite.position.set(0, 1.15, 0);
          solarGroup.add(solarSprite);

          markerGroup.add(solarGroup);
        } else {
          if (!stemGeo) {
            stemGeo = new THREE.CylinderGeometry(0.035, 0.035, 0.32, 8);
            stemMat = new THREE.MeshStandardMaterial({ color: 0x7d8a9c, roughness: 0.7 });
            sphereGeo = new THREE.SphereGeometry(0.15, 16, 12);
          }
          const devGroup = new THREE.Group();
          devGroup.position.set(dx, levelBaseY, dy);
          devGroup.userData.deviceId = d.id;

          const stemMesh = new THREE.Mesh(stemGeo, stemMat);
          stemMesh.position.set(0, 0.16, 0);
          devGroup.add(stemMesh);

          const col = _house3dKindColor(d.kind);
          const sphereMat = new THREE.MeshStandardMaterial({
            color: col,
            emissive: col,
            emissiveIntensity: d.active ? 0.55 : 0.12,
            roughness: 0.4
          });
          const sphereMesh = new THREE.Mesh(sphereGeo, sphereMat);
          sphereMesh.position.set(0, 0.40, 0);
          sphereMesh.userData.deviceId = d.id;
          devGroup.add(sphereMesh);

          if (d.active) {
            if (!ringGeo) {
              ringGeo = new THREE.TorusGeometry(0.21, 0.02, 8, 24);
              ringMat = new THREE.MeshStandardMaterial({ color: 0xf2c14e, emissive: 0xf2c14e, emissiveIntensity: 0.45, roughness: 0.3 });
            }
            const ringMesh = new THREE.Mesh(ringGeo, ringMat);
            ringMesh.position.set(0, 0.40, 0);
            ringMesh.rotation.x = Math.PI / 2;
            devGroup.add(ringMesh);
          }

          const iconPrefix = d.kind === 'light' ? '💡 ' : '';
          const devLabel = iconPrefix + _houseShortLabel(d.name || d.id, 18);
          const devSprite = _house3dMakeLabelSprite(THREE, devLabel, 256, 48, 'bold 22px monospace', 1.05, 0.20);
          devSprite.position.set(0, 0.72, 0);
          devGroup.add(devSprite);

          markerGroup.add(devGroup);
        }
      }

      root.add(markerGroup);
      root.add(lightsGroup);
      root.add(labelsGroup);
      house3d.scene.add(root);
      house3d.root = root;
      house3d.markerRoot = markerGroup;
      house3d.labels = labelsGroup;
      house3d.lastSignature = sig;
    }

    if (!house3d.raf) {
      const frame = function () {
        if (houseView !== '3d' || currentCategory !== 'house' || !house3d.renderer || !house3d.scene || !house3d.camera) {
          house3d.raf = 0;
          return;
        }
        house3d.raf = requestAnimationFrame(frame);
        if (house3d.controls) house3d.controls.update();
        house3d.renderer.render(house3d.scene, house3d.camera);
      };
      house3d.raf = requestAnimationFrame(frame);
    }

    return true;
  }

  // Initialer Boot-Ablauf (schlank: nur aktiver System-Tab, keine Page-Load-Init-Welle)
  function bootDashboard() {
    renderStats(initialStats);
    const initialTimeEl = document.getElementById('chatInitialTime');
    if (initialTimeEl) initialTimeEl.textContent = formatTimeNow();
    ensureChart(() => {
      initHistoryChart();
    });
    fetchPermissionsStatus();
    checkLcarsAuthUser();
  }

  async function checkLcarsAuthUser() {
    try {
      const resp = await fetch('/api/auth/me');
      if (resp.ok) {
        const data = await resp.json();
        if (data.authenticated && data.user) {
          currentLcarsUser = data.user;
          const uname = (data.user.display_name || data.user.username || 'CB').toUpperCase();
          const el = document.getElementById('topUserDisplay');
          if (el) el.textContent = uname;
          const pfx = document.getElementById('topUserPrefix');
          if (pfx) pfx.textContent = 'ANGEMELDET ALS:';
          const logoutBtn = document.getElementById('topLogoutBtn');
          if (logoutBtn) {
            logoutBtn.style.display = 'inline-block';
            logoutBtn.style.backgroundColor = '#9f1239';
            logoutBtn.style.color = '#ffffff';
            logoutBtn.textContent = '⏻ LOGOUT';
            logoutBtn.onclick = lcarsLogout;
          }
          applyPermissionsVisibility();
        } else {
          currentLcarsUser = null;
          const el = document.getElementById('topUserDisplay');
          if (el) el.textContent = 'GAST';
          const pfx = document.getElementById('topUserPrefix');
          if (pfx) pfx.textContent = 'STATUS:';
          const logoutBtn = document.getElementById('topLogoutBtn');
          if (logoutBtn) {
            logoutBtn.style.display = 'inline-block';
            logoutBtn.style.backgroundColor = 'var(--c-primary)';
            logoutBtn.style.color = '#000000';
            logoutBtn.textContent = '🔓 LOGIN';
            logoutBtn.onclick = openLcarsLoginOverlay;
          }
          applyPermissionsVisibility();
        }
      }
    } catch (_) {}
  }

  async function lcarsLogout() {
    playLcarsBeep(600, 300);
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch (_) {}
    window.location.href = '/login';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootDashboard);
  } else {
    bootDashboard();
  }

// ── MOTION ALARM ─────────────────────────────────────────────────────────
  var _alarmEnabled = localStorage.getItem('haMotionAlarmEnabled') === 'true';

  function _syncAlarmUI() {
    var statusEl = document.getElementById('alarmStatus');
    var badgeEl  = document.getElementById('topVitalAlarm');
    var toggle   = document.getElementById('alarmToggle');
    if (statusEl) {
      statusEl.textContent = _alarmEnabled ? 'ON' : 'OFF';
      statusEl.style.color = _alarmEnabled ? '#0f0' : '';
    }
    if (badgeEl) {
      badgeEl.style.opacity = _alarmEnabled ? '1' : '0.45';
      if (_alarmEnabled) {
        badgeEl.classList.add('vital-alert');
      } else {
        badgeEl.classList.remove('vital-alert');
      }
    }
    if (toggle) toggle.checked = _alarmEnabled;
  }

  function toggleMotionAlarm() {
    _alarmEnabled = !_alarmEnabled;
    localStorage.setItem('haMotionAlarmEnabled', _alarmEnabled.toString());
    _syncAlarmUI();
    if (typeof playLcarsBeep === 'function') playLcarsBeep(_alarmEnabled ? 880 : 440, _alarmEnabled ? 1760 : 880);
    if (typeof onAlarmToggleChanged === 'function') {
      onAlarmToggleChanged(_alarmEnabled);
    }
  }

  // Initialize alarm state on load
  document.addEventListener('DOMContentLoaded', function() {
    _syncAlarmUI();
  });

  // ── DEVTEAM REPORT MODAL ─────────────────────────────────────────────────
  function openDevteamReportModal() {
    var modal = document.getElementById('devteamReportModal');
    if (!modal) return;
    // Reset fields
    var t = document.getElementById('reportTitle');
    var d = document.getElementById('reportDescription');
    var c = document.getElementById('reportComponent');
    var u = document.getElementById('reportUrgency');
    var f = document.getElementById('reportFeedback');
    if (t) t.value = '';
    if (d) d.value = '';
    if (c) c.value = 'agydashboard';
    if (u) u.value = 'medium';
    if (f) { f.style.display = 'none'; f.textContent = ''; }
    modal.style.display = 'flex';
    if (typeof playLcarsBeep === 'function') playLcarsBeep(880, 1760);
    setTimeout(function() { var t2 = document.getElementById('reportTitle'); if(t2) t2.focus(); }, 100);
  }

  function closeDevteamReportModal() {
    var modal = document.getElementById('devteamReportModal');
    if (modal) modal.style.display = 'none';
  }

  async function submitDevteamReport() {
    var title       = (document.getElementById('reportTitle')?.value || '').trim();
    var description = (document.getElementById('reportDescription')?.value || '').trim();
    var component   = document.getElementById('reportComponent')?.value || 'general';
    var urgency     = document.getElementById('reportUrgency')?.value || 'medium';
    var feedback    = document.getElementById('reportFeedback');

    if (!title) {
      if (feedback) {
        feedback.style.display = 'block';
        feedback.style.background = 'rgba(255,0,0,0.15)';
        feedback.style.color = 'var(--c-red)';
        feedback.textContent = '⚠ TITEL ist ein Pflichtfeld.';
      }
      document.getElementById('reportTitle')?.focus();
      return;
    }
    if (!description) {
      if (feedback) {
        feedback.style.display = 'block';
        feedback.style.background = 'rgba(255,0,0,0.15)';
        feedback.style.color = 'var(--c-red)';
        feedback.textContent = '⚠ BESCHREIBUNG ist ein Pflichtfeld.';
      }
      document.getElementById('reportDescription')?.focus();
      return;
    }

    if (feedback) {
      feedback.style.display = 'block';
      feedback.style.background = 'rgba(255,200,0,0.1)';
      feedback.style.color = 'var(--c-gold)';
      feedback.textContent = '⏳ Wird gesendet…';
    }

    try {
      var resp = await fetch('/api/devteam/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title, body: description, component: component, urgency: urgency })
      });
      if (resp.ok) {
        if (feedback) {
          feedback.style.background = 'rgba(0,255,0,0.1)';
          feedback.style.color = '#0f0';
          feedback.textContent = '✅ Report erfolgreich gesendet!';
        }
        setTimeout(function() { closeDevteamReportModal(); }, 1500);
      } else {
        var errText = await resp.text().catch(function() { return resp.status; });
        if (feedback) {
          feedback.style.background = 'rgba(255,0,0,0.15)';
          feedback.style.color = 'var(--c-red)';
          feedback.textContent = '❌ Fehler: ' + errText;
        }
      }
    } catch (err) {
      if (feedback) {
        feedback.style.background = 'rgba(255,0,0,0.15)';
        feedback.style.color = 'var(--c-red)';
        feedback.textContent = '❌ Netzwerkfehler: ' + err.message;
      }
    }
  }
