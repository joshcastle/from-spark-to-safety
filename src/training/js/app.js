/**
 * Tactical Command Controller for Fireground Water & Flow Path Trainer.
 * Coordinates UL FSRI presets, exterior/interior nozzle positioning, Straight vs. Fog
 * stream application, GPM flow rate, Door Control, Flashover/Re-flash alerts, and audio.
 */

import { TacticalSoundEngine } from './audio.js';
import {
  ATTACK_POSITIONS,
  ATTACK_POSITION_IDS,
  OPENINGS,
  ROOMS,
  ROOM_IDS,
  TRAINING_PRESETS,
} from './config.js';
import {
  computeFlowPaths,
  createTrainingState,
  getTacticalRoomStatus,
  getVictimTenability,
  stepTrainingSimulation,
  updateWaterReach,
} from './physics.js';
import { TacticalFloorPlanRenderer } from './renderer.js';

function formatTime(seconds) {
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function initTrainingApp() {
  let state = createTrainingState('transitional_straight');
  const sound = new TacticalSoundEngine();
  let announcedExtinguished = false;
  let announcedFlashover = false;

  // DOM References
  const elPlayPause = document.getElementById('btn-play-pause');
  const elPlayIcon = document.getElementById('play-icon');
  const elPlayLabel = document.getElementById('play-label');
  const elReset = document.getElementById('btn-reset');
  const elSpeed1x = document.getElementById('btn-speed-1x');
  const elSpeed2x = document.getElementById('btn-speed-2x');
  const elElapsed = document.getElementById('elapsed-time');
  const elAudioToggle = document.getElementById('btn-audio-toggle');
  const elAudioIcon = document.getElementById('audio-icon');
  const elAudioLabel = document.getElementById('audio-label');

  const elStageBanner = document.getElementById('stage-banner');
  const elBannerText = document.getElementById('banner-text');

  const elBtnWater = document.getElementById('btn-water-toggle');
  const elWaterIcon = document.getElementById('water-btn-icon');
  const elWaterLabel = document.getElementById('water-btn-label');
  const elPatternStraight = document.getElementById('btn-pattern-straight');
  const elPatternFog = document.getElementById('btn-pattern-fog');
  const elGpmBtns = [
    document.getElementById('btn-gpm-125'),
    document.getElementById('btn-gpm-185'),
    document.getElementById('btn-gpm-250'),
  ];
  const elBtnDoorControl = document.getElementById('btn-door-control');
  const elDoorCtrlLabel = document.getElementById('door-ctrl-label');

  const elTeleFireCard = document.getElementById('tele-fire-card');
  const elTeleFireName = document.getElementById('tele-fire-name');
  const elTeleFireTemp = document.getElementById('tele-fire-temp');
  const elTeleFireSub = document.getElementById('tele-fire-sub');
  const elTeleSecondCard = document.getElementById('tele-second-card');
  const elTeleSecondLabel = document.getElementById('tele-second-label');
  const elTeleSecondVal = document.getElementById('tele-second-val');
  const elTeleSecondSub = document.getElementById('tele-second-sub');

  const elPresetList = document.getElementById('preset-list');
  const elAttackPosGrid = document.getElementById('attack-pos-grid');
  const elFireOriginGrid = document.getElementById('fire-origin-grid');
  const elOriginLockBadge = document.getElementById('origin-lock-badge');

  const elChkVictim = document.getElementById('chk-victim');
  const elBtnVictimBedA = document.getElementById('btn-victim-bedA');
  const elBtnVictimBedB = document.getElementById('btn-victim-bedB');

  const renderer = new TacticalFloorPlanRenderer({
    svgBase: document.getElementById('svg-base'),
    canvasFx: document.getElementById('canvas-fx'),
    svgHud: document.getElementById('svg-hud'),
    onToggleOpening: handleToggleOpening,
    onRoomClick: handleRoomClick,
  });

  function isOriginLocked() {
    return state.running || state.elapsed > 0;
  }

  function setBanner(text, tone = 'info') {
    state.bannerText = text;
    state.bannerTone = tone;
    elBannerText.textContent = text;
    elStageBanner.className = `stage-banner tone-${tone}`;
  }

  function handleToggleOpening(openingId) {
    const opening = OPENINGS[openingId];
    if (!opening) return;

    const wasVentLimited = state.ventLimited;
    state.openings[openingId] = !state.openings[openingId];
    state.flowPaths = computeFlowPaths(state);
    updateWaterReach(state);
    sound.playDoorToggle(state.openings[openingId]);

    if (openingId === 'door_front' && !state.openings.door_front && state.doorControl) {
      state.doorControl = false;
    }

    if (wasVentLimited && state.openings[openingId] && !state.waterFlowing && !state.extinguished) {
      setBanner(
        `⚠️ ${opening.label} VENTED WITHOUT WATER! Fresh O₂ rushing into vent-limited fire — high flashover risk!`,
        'danger'
      );
    } else if (!state.openings[openingId] && opening.kind === 'door') {
      setBanner(`🛡️ ${opening.label} CLOSED — isolating flow path & containing heat/smoke.`, 'safe');
    } else {
      setBanner(`${opening.label} ${state.openings[openingId] ? 'OPENED' : 'CLOSED'}.`, 'info');
    }

    syncUI();
  }

  function handleRoomClick(roomId) {
    if (isOriginLocked()) return;
    setFireOrigin(roomId);
  }

  function setFireOrigin(roomId) {
    if (isOriginLocked() || !ROOMS[roomId]) return;
    state.fireRoom = roomId;
    for (const id of ROOM_IDS) {
      if (id === roomId) {
        state.rooms[id].temp = Math.max(state.rooms[id].temp, 920);
        state.rooms[id].smoke = Math.max(state.rooms[id].smoke, 90);
        state.rooms[id].fireIntensity = 0.9;
        state.rooms[id].fuelHeat = 90;
      } else {
        state.rooms[id].fireIntensity = 0;
        state.rooms[id].fuelHeat = 0;
      }
    }
    state.extinguished = false;
    state.flowPaths = computeFlowPaths(state);
    updateWaterReach(state);
    sound.playClick();
    setBanner(`🔥 Fire origin set to ${ROOMS[roomId].name}. Stage your crew and press Start.`, 'warn');
    syncUI();
  }

  function setAttackPosition(posId) {
    if (!ATTACK_POSITIONS[posId]) return;
    state.attackPosition = posId;
    const posMeta = ATTACK_POSITIONS[posId];

    // If transitioning to Interior Hallway Advance while Side A Entry is closed, remind or note entry!
    updateWaterReach(state);
    sound.playClick();

    if (posMeta.mode === 'interior' && !state.openings.door_front) {
      setBanner(
        `🚒 Crew staged at ${posMeta.label}. Open Side A Entry Door (and consider Door Control) to advance & flow water.`,
        'info'
      );
    } else if (posMeta.mode === 'exterior' && !state.openings[posMeta.throughOpening]) {
      setBanner(
        `🚒 Crew staged at ${posMeta.label}. Open ${OPENINGS[posMeta.throughOpening].label} on the map to flow exterior water.`,
        'info'
      );
    } else {
      setBanner(`🚒 Attack crew positioned at ${posMeta.label}. Ready to flow ${state.gpm} GPM!`, 'info');
    }

    syncUI();
  }

  function toggleWater() {
    if (!state.waterFlowing) {
      const reach = updateWaterReach(state);
      const posMeta = ATTACK_POSITIONS[state.attackPosition];
      if (reach === 'blocked') {
        sound.playHazardAlert();
        const blocker = OPENINGS[posMeta.throughOpening].label;
        setBanner(
          `🚫 Stream blocked! Open ${blocker} on the map first before flowing water from ${posMeta.label}.`,
          'warn'
        );
        syncUI();
        return;
      }

      // Auto-start simulation if officer presses Apply Water from paused t=0
      if (!state.running) {
        state.running = true;
      }
      state.waterFlowing = true;
      sound.setWaterFlowSound(true, state.streamPattern === 'fog');

      if (state.streamPattern === 'fog' && posMeta.mode === 'exterior') {
        setBanner(
          `💧 Flowing ${state.gpm} GPM FOG PATTERN from ${posMeta.label} — watch air entrainment & steam expansion push into open rooms!`,
          'warn'
        );
      } else if (state.streamPattern === 'straight' && posMeta.mode === 'exterior') {
        setBanner(
          `💧 Flowing ${state.gpm} GPM STRAIGHT STREAM (Transitional Attack) — rapid cooling with minimal thermal-layer disruption!`,
          'safe'
        );
      } else {
        setBanner(
          `💧 Flowing ${state.gpm} GPM ${state.streamPattern === 'straight' ? 'STRAIGHT STREAM' : 'FOG PATTERN'} from ${posMeta.label}!`,
          'safe'
        );
      }
    } else {
      state.waterFlowing = false;
      sound.setWaterFlowSound(false);
      sound.playClick();
      if (!state.extinguished && state.rooms[state.fireRoom].fuelHeat > 22) {
        const kd = Math.round(100 - state.rooms[state.fireRoom].fuelHeat);
        setBanner(
          `🛑 Line shut down at ${kd}% knockdown — watch closely for RE-FLASH from remaining deep-seated fuel heat!`,
          'warn'
        );
      } else {
        setBanner('🛑 Hoseline shut down.', 'info');
      }
    }
    syncUI();
  }

  function setStreamPattern(pattern) {
    state.streamPattern = pattern;
    updateWaterReach(state);
    sound.playClick();
    if (state.waterFlowing) {
      sound.setWaterFlowSound(true, pattern === 'fog');
    }
    setBanner(
      pattern === 'straight'
        ? '🎯 Straight Stream selected: deep reach, minimal air entrainment, preserves thermal balance.'
        : '🌫️ Fog Pattern selected: wide cone entrains outside air, increases steam expansion & disrupts thermal layer.',
      pattern === 'straight' ? 'safe' : 'warn'
    );
    syncUI();
  }

  function setGpm(gpm) {
    state.gpm = gpm;
    sound.playClick();
    setBanner(`🔧 Nozzle flow rate set to ${gpm} GPM.`, 'info');
    syncUI();
  }

  function toggleDoorControl() {
    state.doorControl = !state.doorControl;
    if (state.doorControl && !state.openings.door_front) {
      state.openings.door_front = true;
    }
    state.flowPaths = computeFlowPaths(state);
    updateWaterReach(state);
    sound.playDoorToggle(!state.doorControl);

    setBanner(
      state.doorControl
        ? '🛡️ DOOR CONTROL ON: Side A Entry Door choked around hoseline — cuts intake airflow by ~75%!'
        : '🚪 DOOR CONTROL OFF: Side A Entry Door unrestricted — full fresh-air intake feeds the flow path.',
      state.doorControl ? 'safe' : 'warn'
    );
    syncUI();
  }

  function loadPreset(presetId) {
    const prevSpeed = state.speed;
    state = createTrainingState(presetId);
    state.speed = prevSpeed;
    announcedExtinguished = false;
    announcedFlashover = false;
    sound.setWaterFlowSound(false);
    sound.playClick();
    syncUI();
  }

  function togglePlayPause() {
    state.running = !state.running;
    sound.playClick();
    if (!state.running) {
      sound.setWaterFlowSound(false);
    } else if (state.waterFlowing) {
      sound.setWaterFlowSound(true, state.streamPattern === 'fog');
    }
    syncUI();
  }

  function buildStaticButtons() {
    // 5 UL FSRI Training Presets
    elPresetList.innerHTML = '';
    for (const preset of TRAINING_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-btn';
      btn.id = `preset-btn-${preset.id}`;
      btn.dataset.presetId = preset.id;
      btn.innerHTML = `
        <span class="preset-main">
          <span class="preset-num">${preset.number}</span>
          <span class="preset-title">${preset.shortTitle}</span>
        </span>
        <span class="preset-tag">${preset.tag}</span>
      `;
      btn.addEventListener('click', () => loadPreset(preset.id));
      elPresetList.appendChild(btn);
    }

    // Attack Crew Positions
    elAttackPosGrid.innerHTML = '';
    for (const id of ATTACK_POSITION_IDS) {
      const pos = ATTACK_POSITIONS[id];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tac-pill';
      btn.id = `attack-pos-${id}`;
      btn.dataset.posId = id;
      btn.textContent = pos.label;
      btn.addEventListener('click', () => setAttackPosition(id));
      elAttackPosGrid.appendChild(btn);
    }

    // Fire Origin Buttons
    elFireOriginGrid.innerHTML = '';
    for (const id of ROOM_IDS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tac-pill';
      btn.id = `fire-origin-${id}`;
      btn.dataset.roomId = id;
      btn.textContent = ROOMS[id].shortName.replace(' / Hall', '');
      btn.addEventListener('click', () => setFireOrigin(id));
      elFireOriginGrid.appendChild(btn);
    }
  }

  function syncUI() {
    // Header controls
    elPlayIcon.textContent = state.running ? '⏸' : '▶';
    elPlayLabel.textContent = state.running ? 'Pause' : state.elapsed > 0 ? 'Resume' : 'Start';
    elPlayPause.classList.toggle('is-running', state.running);
    elSpeed1x.classList.toggle('active', state.speed === 1);
    elSpeed2x.classList.toggle('active', state.speed === 2);
    elElapsed.textContent = formatTime(state.elapsed);

    elAudioToggle.setAttribute('aria-pressed', String(sound.enabled));
    elAudioIcon.textContent = sound.enabled ? '🔊' : '🔇';
    elAudioLabel.textContent = sound.enabled ? 'Audio On' : 'Muted';

    // Banner
    elBannerText.textContent = state.bannerText;
    elStageBanner.className = `stage-banner tone-${state.bannerTone}`;

    // Nozzle Deck
    elBtnWater.setAttribute('aria-pressed', String(state.waterFlowing));
    elBtnWater.classList.toggle('flowing', state.waterFlowing);
    elWaterIcon.textContent = state.waterFlowing ? '🛑' : '💧';
    elWaterLabel.textContent = state.waterFlowing ? 'SHUT DOWN LINE' : 'APPLY WATER';

    elPatternStraight.classList.toggle('active', state.streamPattern === 'straight');
    elPatternFog.classList.toggle('active', state.streamPattern === 'fog');

    for (const b of elGpmBtns) {
      b.classList.toggle('active', Number(b.dataset.gpm) === state.gpm);
    }

    elBtnDoorControl.setAttribute('aria-pressed', String(state.doorControl));
    elDoorCtrlLabel.textContent = state.doorControl ? '🛡️ Door Control: ON' : '🛡️ Door Control: OFF';

    // Presets & Attack Position highlights
    for (const btn of elPresetList.querySelectorAll('.preset-btn')) {
      btn.classList.toggle('active', btn.dataset.presetId === state.presetId);
    }
    for (const btn of elAttackPosGrid.querySelectorAll('.tac-pill')) {
      btn.classList.toggle('active-crew', btn.dataset.posId === state.attackPosition);
    }

    // Fire origin lock state
    const locked = isOriginLocked();
    elOriginLockBadge.classList.toggle('hidden', !locked);
    for (const btn of elFireOriginGrid.querySelectorAll('.tac-pill')) {
      btn.classList.toggle('active-fire', btn.dataset.roomId === state.fireRoom);
      btn.disabled = locked;
    }

    // Victim toggle & room choice
    elChkVictim.checked = state.victimEnabled;
    elBtnVictimBedA.classList.toggle('active', state.victimRoom === 'bedroomA');
    elBtnVictimBedB.classList.toggle('active', state.victimRoom === 'bedroomB');
    elBtnVictimBedA.disabled = !state.victimEnabled;
    elBtnVictimBedB.disabled = !state.victimEnabled;

    // Telemetry Strip
    const fState = state.rooms[state.fireRoom];
    const kd = state.extinguished ? 100 : Math.round(100 - fState.fuelHeat);
    elTeleFireName.textContent = ROOMS[state.fireRoom].shortName;
    elTeleFireTemp.textContent = `${Math.round(fState.temp)}°F`;
    elTeleFireSub.textContent = state.extinguished
      ? `EXTINGUISHED • ${Math.round(state.totalGallons)} gal`
      : `KD ${kd}% • ${Math.round(state.totalGallons)} gal`;
    elTeleFireCard.classList.toggle('extinguished', state.extinguished);

    if (state.victimEnabled && state.rooms[state.victimRoom]) {
      const vr = state.rooms[state.victimRoom];
      const ten = getVictimTenability(state);
      elTeleSecondLabel.textContent = `👤 Victim • ${ROOMS[state.victimRoom].shortName}`;
      elTeleSecondVal.textContent = `${Math.round(vr.temp)}°F`;
      elTeleSecondSub.textContent = `${ten.label} • Steam ${Math.round(vr.steam)}%`;
      elTeleSecondCard.className = `tele-card tele-second status-${ten.level}`;
    } else {
      const fStatus = getTacticalRoomStatus(fState, true, state.extinguished);
      const tone = fStatus.level === 'flashover' || fStatus.level === 'danger' ? 'danger' : fStatus.level;
      elTeleSecondLabel.textContent = '⚡ Flashover / Air';
      elTeleSecondVal.textContent = fStatus.label;
      elTeleSecondSub.textContent = `O₂ ${Math.round(fState.oxygen)}% • Steam ${Math.round(fState.steam)}%`;
      elTeleSecondCard.className = `tele-card tele-second status-${tone}`;
    }

    renderer.updateSvg(state);
  }

  // Event Listeners
  elPlayPause.addEventListener('click', togglePlayPause);
  elReset.addEventListener('click', () => loadPreset(state.presetId));
  elSpeed1x.addEventListener('click', () => {
    state.speed = 1;
    sound.playClick();
    syncUI();
  });
  elSpeed2x.addEventListener('click', () => {
    state.speed = 2;
    sound.playClick();
    syncUI();
  });
  elAudioToggle.addEventListener('click', () => {
    sound.setEnabled(!sound.enabled);
    if (sound.enabled && state.waterFlowing && state.running) {
      sound.setWaterFlowSound(true, state.streamPattern === 'fog');
    }
    syncUI();
  });

  elBtnWater.addEventListener('click', toggleWater);
  elPatternStraight.addEventListener('click', () => setStreamPattern('straight'));
  elPatternFog.addEventListener('click', () => setStreamPattern('fog'));
  for (const b of elGpmBtns) {
    b.addEventListener('click', () => setGpm(Number(b.dataset.gpm)));
  }
  elBtnDoorControl.addEventListener('click', toggleDoorControl);

  elChkVictim.addEventListener('change', () => {
    state.victimEnabled = elChkVictim.checked;
    sound.playClick();
    syncUI();
  });
  elBtnVictimBedA.addEventListener('click', () => {
    state.victimRoom = 'bedroomA';
    state.victimExposure = 0;
    sound.playClick();
    syncUI();
  });
  elBtnVictimBedB.addEventListener('click', () => {
    state.victimRoom = 'bedroomB';
    state.victimExposure = 0;
    sound.playClick();
    syncUI();
  });

  // Training Officer Keyboard Shortcuts
  window.addEventListener('keydown', (evt) => {
    if (evt.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(evt.target.tagName)) return;
    if (evt.metaKey || evt.ctrlKey || evt.altKey) return;

    if (evt.code === 'Space') {
      evt.preventDefault();
      togglePlayPause();
    } else if (evt.key === 'w' || evt.key === 'W') {
      toggleWater();
    } else if (evt.key === 'f' || evt.key === 'F') {
      setStreamPattern(state.streamPattern === 'straight' ? 'fog' : 'straight');
    } else if (evt.key === 'd' || evt.key === 'D') {
      toggleDoorControl();
    } else if (evt.key === 'r' || evt.key === 'R') {
      loadPreset(state.presetId);
    } else if (evt.key === 'm' || evt.key === 'M') {
      elAudioToggle.click();
    } else if (['1', '2', '3', '4', '5'].includes(evt.key)) {
      const idx = Number(evt.key) - 1;
      if (TRAINING_PRESETS[idx]) loadPreset(TRAINING_PRESETS[idx].id);
    }
  });

  window.addEventListener('resize', () => renderer.resizeCanvas());

  // Main Fixed-Step Simulation & 60fps Canvas Render Loop
  let lastFrameTs = performance.now();
  let simAcc = 0;
  const FIXED_STEP = 0.125;

  function tickLoop(now) {
    const rawDt = Math.min((now - lastFrameTs) / 1000, 0.1);
    lastFrameTs = now;

    if (state.running) {
      simAcc += rawDt * state.speed;
      let stepped = false;
      while (simAcc >= FIXED_STEP) {
        stepTrainingSimulation(state, FIXED_STEP);
        simAcc -= FIXED_STEP;
        stepped = true;
      }

      if (stepped) {
        // Automatic tactical event announcements!
        if (state.extinguished && !announcedExtinguished) {
          announcedExtinguished = true;
          sound.playKnockdownConfirm();
          setBanner(
            `✓ FIRE EXTINGUISHED! 100% knockdown achieved using ${Math.round(state.totalGallons)} gallons — zero re-flash risk.`,
            'safe'
          );
        } else if (state.reflashAlert) {
          sound.playHazardAlert();
          setBanner(
            `⚠️ RE-FLASH! Deep-seated fuel (${Math.round(state.rooms[state.fireRoom].fuelHeat)}% heat remaining) re-ignited after water stopped too early!`,
            'danger'
          );
        } else if (state.flashoverActive && !announcedFlashover) {
          announcedFlashover = true;
          sound.playHazardAlert();
          setBanner(
            `⚡ FLASHOVER IN ${ROOMS[state.fireRoom].name.toUpperCase()} (${Math.round(state.rooms[state.fireRoom].temp)}°F)! Uncontrolled ventilation drove full room involvement!`,
            'danger'
          );
        }

        // Stop water sound if stream got blocked mid-flow
        if (state.waterFlowing && state.waterReachStatus === 'blocked') {
          state.waterFlowing = false;
          sound.setWaterFlowSound(false);
          setBanner('🚫 Opening closed in front of nozzle — hoseline flow halted.', 'warn');
        }

        syncUI();
      }
    }

    renderer.renderCanvas(state, rawDt);
    requestAnimationFrame(tickLoop);
  }

  buildStaticButtons();
  syncUI();
  requestAnimationFrame(tickLoop);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initTrainingApp);
  } else {
    initTrainingApp();
  }
}
