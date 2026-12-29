/**
 * Main interactive controller for From Spark to Safety 2.0.
 * Wires presets, floor-plan clicks, Escape Challenge mode, Web Audio cues,
 * keyboard shortcuts, and 60fps rendering + fixed-step simulation ticks.
 */

import { SoundEngine } from './audio.js';
import { OPENINGS, PRESETS, ROOMS, ROOM_IDS } from './config.js';
import {
  computeFlowPaths,
  createInitialState,
  evaluateEscapeExit,
  evaluateFeelDoor,
  evaluateMoveToHallway,
  evaluateTogglePlayerDoor,
  getRoomStatus,
  stepSimulation,
} from './physics.js';
import { FloorPlanRenderer } from './renderer.js';

function formatTime(seconds) {
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function initApp() {
  let state = createInitialState('nighttime_open');
  let mapClickMode = 'fire'; // 'fire' | 'player'
  const sound = new SoundEngine();

  // DOM References
  const elPlayPause = document.getElementById('btn-play-pause');
  const elPlayIcon = document.getElementById('play-icon');
  const elPlayLabel = document.getElementById('play-label');
  const elReset = document.getElementById('btn-reset');
  const elSpeed1x = document.getElementById('btn-speed-1x');
  const elSpeed2x = document.getElementById('btn-speed-2x');
  const elElapsed = document.getElementById('elapsed-time');
  const elEscapeToggle = document.getElementById('btn-escape-toggle');
  const elAudioToggle = document.getElementById('btn-audio-toggle');
  const elAudioIcon = document.getElementById('audio-icon');
  const elAudioLabel = document.getElementById('audio-label');

  const elStageBanner = document.getElementById('stage-banner');
  const elBannerText = document.getElementById('banner-text');

  const elEscapeBar = document.getElementById('escape-bar');
  const elEscapeActions = document.getElementById('escape-actions');
  const elEscapeHint = document.getElementById('escape-room-hint');
  const elBtnFeelDoor = document.getElementById('btn-feel-door');
  const elBtnToggleMyDoor = document.getElementById('btn-toggle-my-door');
  const elLabelToggleMyDoor = document.getElementById('label-toggle-my-door');
  const elBtnMoveHallway = document.getElementById('btn-move-hallway');
  const elLabelMoveHallway = document.getElementById('label-move-hallway');
  const elBtnUseExit = document.getElementById('btn-use-exit');
  const elLabelUseExit = document.getElementById('label-use-exit');

  const elPresetList = document.getElementById('preset-list');
  const elFireRoomButtons = document.getElementById('fire-room-buttons');
  const elPlayerRoomButtons = document.getElementById('player-room-buttons');
  const elPlacementLockBadge = document.getElementById('placement-lock-badge');
  const elMapClickModeGroup = document.getElementById('map-click-mode-group');
  const elBtnClickFire = document.getElementById('btn-click-fire');
  const elBtnClickYou = document.getElementById('btn-click-you');

  const elBtnOpenAllDoors = document.getElementById('btn-open-all-doors');
  const elBtnCloseBedrooms = document.getElementById('btn-close-bedrooms');
  const elBtnSealFire = document.getElementById('btn-seal-fire');
  const elChkRealisticLeak = document.getElementById('chk-realistic-leak');
  const elLeakModeDesc = document.getElementById('leak-mode-desc');

  const elCmpFireName = document.getElementById('cmp-fire-name');
  const elCmpFireTemp = document.getElementById('cmp-fire-temp');
  const elCmpFireSub = document.getElementById('cmp-fire-sub');
  const elCmpYouCard = document.getElementById('cmp-you-card');
  const elCmpYouName = document.getElementById('cmp-you-name');
  const elCmpYouTemp = document.getElementById('cmp-you-temp');
  const elCmpYouSub = document.getElementById('cmp-you-sub');

  // Instantiate Hybrid SVG + Canvas Renderer
  const renderer = new FloorPlanRenderer({
    svgBase: document.getElementById('svg-base'),
    canvasFx: document.getElementById('canvas-fx'),
    svgHud: document.getElementById('svg-hud'),
    onToggleOpening: handleToggleOpening,
    onRoomClick: handleRoomClick,
  });

  function setBanner(text, tone = 'info') {
    state.bannerText = text;
    state.bannerTone = tone;
    elBannerText.textContent = text;
    elStageBanner.className = `stage-banner tone-${tone}`;
  }

  function handleToggleOpening(openingId) {
    const opening = OPENINGS[openingId];
    if (!opening) return;
    state.openings[openingId] = !state.openings[openingId];
    state.flowPaths = computeFlowPaths(state);
    state.ventedToOutside = state.flowPaths.length > 0;
    sound.playDoorToggle(state.openings[openingId]);

    const statusWord = state.openings[openingId] ? 'OPENED' : 'CLOSED';
    if (opening.kind === 'door' && !state.openings[openingId]) {
      setBanner(`🛡️ ${opening.label} CLOSED — acting as a protective heat & smoke shield!`, 'safe');
    } else if (state.flowPaths.length > 0 && state.openings[openingId]) {
      setBanner(`💨 ${opening.label} ${statusWord} — active flow path connected to the fire!`, 'warn');
    } else {
      setBanner(`${opening.label} ${statusWord}.`, 'info');
    }

    syncUI();
  }

  function isPlacementLocked() {
    return state.running || state.elapsed > 0;
  }

  function handleRoomClick(roomId) {
    if (isPlacementLocked()) return;
    if (mapClickMode === 'fire') {
      setFireOrigin(roomId);
    } else {
      setPlayerRoom(roomId);
    }
  }

  function setFireOrigin(roomId) {
    if (isPlacementLocked() || !ROOMS[roomId]) return;
    state.fireRoom = roomId;
    for (const id of ROOM_IDS) {
      state.rooms[id].fireIntensity = id === roomId ? Math.max(0.28, state.rooms[id].fireIntensity) : 0;
    }
    state.flowPaths = computeFlowPaths(state);
    state.ventedToOutside = state.flowPaths.length > 0;
    sound.playClick();
    setBanner(`🔥 Fire origin moved to ${ROOMS[roomId].name}.`, 'warn');
    syncUI();
  }

  function setPlayerRoom(roomId) {
    if (isPlacementLocked() || !ROOMS[roomId]) return;
    state.playerRoom = roomId;
    state.playerOriginRoom = roomId;
    state.playerMovedThroughDoor = null;
    state.playerEscaped = false;
    state.playerEscapeMethod = null;
    state.playerStayLow = state.rooms[roomId].smoke >= 12;
    state.doorChecked = false;
    sound.playClick();
    setBanner(`🧒 Player ("You") placed in ${ROOMS[roomId].name}.`, 'info');
    syncUI();
  }

  function loadPreset(presetId, { autoStart = false } = {}) {
    const prevLeak = state.realisticLeak;
    const prevSpeed = state.speed;
    state = createInitialState(presetId);
    state.realisticLeak = prevLeak;
    state.speed = prevSpeed;
    state.running = autoStart;
    sound.playClick();
    syncUI();
  }

  function togglePlayPause() {
    state.running = !state.running;
    sound.playClick();
    if (state.running && state.elapsed === 0) {
      const preset = PRESETS.find((p) => p.id === state.presetId);
      if (preset) setBanner(preset.description, state.escapeChallenge ? 'warn' : 'info');
    }
    syncUI();
  }

  function resetCurrentPreset() {
    loadPreset(state.presetId, { autoStart: false });
  }

  // Build Static Right-Panel Preset & Room Buttons
  function buildControlButtons() {
    elPresetList.innerHTML = '';
    for (const preset of PRESETS) {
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
      btn.addEventListener('click', () => loadPreset(preset.id, { autoStart: false }));
      elPresetList.appendChild(btn);
    }

    elFireRoomButtons.innerHTML = '';
    elPlayerRoomButtons.innerHTML = '';
    for (const id of ROOM_IDS) {
      const meta = ROOMS[id];

      const fBtn = document.createElement('button');
      fBtn.type = 'button';
      fBtn.className = 'room-pill';
      fBtn.id = `fire-room-${id}`;
      fBtn.dataset.roomId = id;
      fBtn.textContent = meta.shortName;
      fBtn.addEventListener('click', () => setFireOrigin(id));
      elFireRoomButtons.appendChild(fBtn);

      const pBtn = document.createElement('button');
      pBtn.type = 'button';
      pBtn.className = 'room-pill';
      pBtn.id = `player-room-${id}`;
      pBtn.dataset.roomId = id;
      pBtn.textContent = meta.shortName;
      pBtn.addEventListener('click', () => setPlayerRoom(id));
      elPlayerRoomButtons.appendChild(pBtn);
    }
  }

  /**
   * Synchronizes all DOM controls, labels, comparison stats, and SVG floor plan with state.
   */
  function syncUI() {
    // Play / Pause button
    elPlayIcon.textContent = state.running ? '⏸' : '▶';
    elPlayLabel.textContent = state.running ? 'Pause' : state.elapsed > 0 ? 'Resume' : 'Start';
    elPlayPause.classList.toggle('is-running', state.running);

    // Speed toggle
    elSpeed1x.classList.toggle('active', state.speed === 1);
    elSpeed2x.classList.toggle('active', state.speed === 2);

    // Timer
    elElapsed.textContent = formatTime(state.elapsed);

    // Escape Challenge toggle & bar
    elEscapeToggle.setAttribute('aria-pressed', String(state.escapeChallenge));
    elEscapeBar.classList.toggle('hidden', !state.escapeChallenge);

    if (state.escapeChallenge) {
      const myMeta = ROOMS[state.playerRoom];
      const primaryDoor = OPENINGS[myMeta.primaryDoor];
      const doorIsOpen = Boolean(state.openings[myMeta.primaryDoor]);
      const showMoveHallway = !state.playerEscaped && state.playerRoom !== 'living';

      elBtnMoveHallway.classList.toggle('hidden', !showMoveHallway);
      elEscapeActions.classList.toggle('has-4', showMoveHallway);

      if (state.playerEscaped) {
        elEscapeHint.textContent = '🎉 Safe outside at the Family Meeting Spot! Hit Reset to play again.';
        elLabelToggleMyDoor.textContent = 'Already Escaped!';
        elLabelUseExit.textContent = 'At Meeting Spot ✓';
      } else if (state.playerRoom === 'living') {
        elEscapeHint.textContent = 'You are in Living Room / Hall — head out the Front Door!';
        elLabelToggleMyDoor.textContent = doorIsOpen ? 'Close Front Door' : 'Open Front Door';
        elLabelUseExit.textContent = 'Exit Front Door';
      } else {
        elEscapeHint.textContent = `You are in ${myMeta.name} — vote on your next move!`;
        elLabelToggleMyDoor.textContent = doorIsOpen
          ? `Close ${primaryDoor.label}`
          : `Open ${primaryDoor.label}`;
        elBtnMoveHallway.disabled = !doorIsOpen;
        elLabelMoveHallway.textContent = doorIsOpen ? 'Move to Hallway' : 'Move to Hallway';
        elBtnMoveHallway.title = doorIsOpen
          ? 'Stay low and move into Living Room / Hall toward the Front Door'
          : `Open ${primaryDoor.label} first to enter the hallway`;
        elLabelUseExit.textContent = `Use ${OPENINGS[myMeta.escapeVent].label}`;
      }
    }

    // Audio toggle
    elAudioToggle.setAttribute('aria-pressed', String(sound.enabled));
    elAudioIcon.textContent = sound.enabled ? '🔊' : '🔇';
    elAudioLabel.textContent = sound.enabled ? 'SFX On' : 'Muted';

    // Banner
    elBannerText.textContent = state.bannerText;
    elStageBanner.className = `stage-banner tone-${state.bannerTone}`;

    // Active preset highlight
    for (const btn of elPresetList.querySelectorAll('.preset-btn')) {
      btn.classList.toggle('active', btn.dataset.presetId === state.presetId);
    }

    // Fire & Player room highlights + lock once simulation has started
    const locked = isPlacementLocked();
    elPlacementLockBadge.classList.toggle('hidden', !locked);
    elMapClickModeGroup.classList.toggle('hidden', locked);

    for (const btn of elFireRoomButtons.querySelectorAll('.room-pill')) {
      btn.classList.toggle('active-fire', btn.dataset.roomId === state.fireRoom);
      btn.disabled = locked;
    }
    for (const btn of elPlayerRoomButtons.querySelectorAll('.room-pill')) {
      btn.classList.toggle('active-player', !state.playerEscaped && btn.dataset.roomId === state.playerRoom);
      btn.disabled = locked;
    }

    // Map click mode buttons
    elBtnClickFire.classList.toggle('active', mapClickMode === 'fire');
    elBtnClickYou.classList.toggle('active', mapClickMode === 'player');
    elBtnClickFire.disabled = locked;
    elBtnClickYou.disabled = locked;

    // Realistic leak checkbox
    elChkRealisticLeak.checked = state.realisticLeak;
    elLeakModeDesc.textContent = state.realisticLeak
      ? 'On: Closed doors allow a realistic 2–5% wispy smoke leak'
      : 'Off: 0% smoke behind closed doors for KidzMash clarity';

    // Live Comparison Strip (Fire Room vs Your Room)
    const fState = state.rooms[state.fireRoom];
    elCmpFireName.textContent = ROOMS[state.fireRoom].shortName;
    elCmpFireTemp.textContent = `${Math.round(fState.temp)}°F`;
    elCmpFireSub.textContent = `Smoke ${Math.round(fState.smoke)}% • O₂ ${Math.round(fState.oxygen)}%`;

    if (state.playerEscaped) {
      elCmpYouName.textContent = 'Outside';
      elCmpYouTemp.textContent = '70°F';
      elCmpYouSub.textContent = 'MEETING SPOT ✓';
      elCmpYouCard.className = 'compare-card compare-you status-safe';
    } else {
      const yState = state.rooms[state.playerRoom];
      const yStatus = getRoomStatus(yState);
      elCmpYouName.textContent = ROOMS[state.playerRoom].shortName;
      elCmpYouTemp.textContent = `${Math.round(yState.temp)}°F`;
      elCmpYouSub.textContent = `${yStatus.label} • Smoke ${Math.round(yState.smoke)}%`;
      elCmpYouCard.className = `compare-card compare-you status-${yStatus.level}`;
    }

    // Sync SVG Floor Plan
    renderer.updateSvg(state);
  }

  // Wire Controls
  elPlayPause.addEventListener('click', togglePlayPause);
  elReset.addEventListener('click', resetCurrentPreset);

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

  elEscapeToggle.addEventListener('click', () => {
    state.escapeChallenge = !state.escapeChallenge;
    sound.playClick();
    if (state.escapeChallenge) {
      setBanner('🎮 Escape Challenge ON! Start the fire and vote: Feel Door, Close/Open Door, or Use Window!', 'info');
    } else {
      const preset = PRESETS.find((p) => p.id === state.presetId);
      setBanner(preset ? preset.description : 'Sandbox mode active.', 'info');
    }
    syncUI();
  });

  elAudioToggle.addEventListener('click', () => {
    sound.setEnabled(!sound.enabled);
    syncUI();
  });

  elBtnClickFire.addEventListener('click', () => {
    mapClickMode = 'fire';
    syncUI();
  });
  elBtnClickYou.addEventListener('click', () => {
    mapClickMode = 'player';
    syncUI();
  });

  // Escape Challenge Buttons
  elBtnFeelDoor.addEventListener('click', () => {
    if (!state.running && state.elapsed === 0) {
      state.running = true;
    }
    const res = evaluateFeelDoor(state);
    if (res.hot) {
      sound.playHotWarning();
    } else {
      sound.playClick();
    }
    setBanner(res.text, res.tone);
    syncUI();
  });

  elBtnToggleMyDoor.addEventListener('click', () => {
    if (!state.running && state.elapsed === 0) {
      state.running = true;
    }
    const res = evaluateTogglePlayerDoor(state);
    if (res.action === 'opened_hot') {
      sound.playHotWarning();
    } else if (res.action === 'closed_shield' || res.action === 'closed') {
      sound.playDoorToggle(false);
    } else {
      sound.playDoorToggle(true);
    }
    setBanner(res.text, res.tone);
    syncUI();
  });

  elBtnMoveHallway.addEventListener('click', () => {
    if (!state.running && state.elapsed === 0) {
      state.running = true;
    }
    const res = evaluateMoveToHallway(state);
    if (res.blocked) {
      sound.playHotWarning();
    } else {
      sound.playClick();
    }
    setBanner(res.text, res.tone);
    syncUI();
  });

  elBtnUseExit.addEventListener('click', () => {
    const res = evaluateEscapeExit(state);
    if (res.escaped) {
      sound.playVictoryChime();
    }
    setBanner(res.text, res.tone);
    syncUI();
  });

  // Quick Helper Chips
  elBtnOpenAllDoors.addEventListener('click', () => {
    state.openings.door_bedA = true;
    state.openings.door_kitchen = true;
    state.openings.door_bedB = true;
    state.flowPaths = computeFlowPaths(state);
    state.ventedToOutside = state.flowPaths.length > 0;
    sound.playDoorToggle(true);
    setBanner('All interior doors OPEN — smoke & heat can travel freely through the house!', 'warn');
    syncUI();
  });

  elBtnCloseBedrooms.addEventListener('click', () => {
    state.openings.door_bedA = false;
    state.openings.door_bedB = false;
    state.flowPaths = computeFlowPaths(state);
    state.ventedToOutside = state.flowPaths.length > 0;
    sound.playDoorToggle(false);
    setBanner('🛡️ Both bedroom doors CLOSED — Close Before You Doze shields active!', 'safe');
    syncUI();
  });

  elBtnSealFire.addEventListener('click', () => {
    // Close every door & window attached to the fire room (Smother Cup / Fire Triangle demo!)
    const fId = state.fireRoom;
    for (const [oId, edge] of Object.entries(OPENINGS)) {
      if (edge.from === fId || edge.to === fId) {
        state.openings[oId] = false;
      }
    }
    state.flowPaths = computeFlowPaths(state);
    state.ventedToOutside = false;
    sound.playDoorToggle(false);
    setBanner(
      `🫙 ${ROOMS[fId].name} sealed tight! Watch Oxygen (O₂) drop — just like the Smother Cup & Fire Triangle!`,
      'info'
    );
    syncUI();
  });

  elChkRealisticLeak.addEventListener('change', () => {
    state.realisticLeak = elChkRealisticLeak.checked;
    sound.playClick();
    syncUI();
  });

  // Presenter Keyboard Shortcuts
  window.addEventListener('keydown', (evt) => {
    if (evt.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(evt.target.tagName)) return;
    if (evt.metaKey || evt.ctrlKey || evt.altKey) return;

    if (evt.code === 'Space') {
      evt.preventDefault();
      togglePlayPause();
    } else if (evt.key === 'r' || evt.key === 'R') {
      resetCurrentPreset();
    } else if (evt.key === 'e' || evt.key === 'E') {
      elEscapeToggle.click();
    } else if (evt.key === 'm' || evt.key === 'M') {
      elAudioToggle.click();
    } else if (['1', '2', '3', '4'].includes(evt.key)) {
      const idx = Number(evt.key) - 1;
      if (PRESETS[idx]) loadPreset(PRESETS[idx].id);
    }
  });

  window.addEventListener('resize', () => renderer.resizeCanvas());

  // Main Animation & Fixed-Step Simulation Loop (125ms physics ticks, 60fps canvas animation)
  let lastFrameTs = performance.now();
  let simAccumulator = 0;
  const FIXED_STEP = 0.125; // 125ms deterministic simulation tick

  function tickLoop(now) {
    const rawDt = Math.min((now - lastFrameTs) / 1000, 0.1);
    lastFrameTs = now;

    if (state.running) {
      simAccumulator += rawDt * state.speed;
      let stepped = false;
      while (simAccumulator >= FIXED_STEP) {
        stepSimulation(state, FIXED_STEP);
        simAccumulator -= FIXED_STEP;
        stepped = true;
      }
      if (stepped) {
        // Trigger subtle smoke alarm chirp if smoke hits >= 30% in hallway or player room
        if (
          sound.enabled &&
          (state.rooms.living.smoke >= 30 ||
            (!state.playerEscaped && state.rooms[state.playerRoom].smoke >= 25))
        ) {
          sound.playSmokeAlarm();
        }
        syncUI();
      }
    }

    renderer.renderCanvas(state, rawDt);
    requestAnimationFrame(tickLoop);
  }

  buildControlButtons();
  syncUI();
  requestAnimationFrame(tickLoop);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
}
