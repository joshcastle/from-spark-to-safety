/**
 * Deterministic Fire Department Training Physics Engine (UL FSRI / NFPA 1700 aligned).
 *
 * Models:
 * - Room-temperature (70°F) incipient ignition growth OR pre-developed fire presets
 * - Vent-limited vs. ventilation-induced flashover (>= 1,100°F)
 * - Door Control (choking Side A Entry Door intake airflow by ~75% during interior advance)
 * - Exterior Transitional Attack, Interior Transitional Attack (non-involved room -> involved room),
 *   and Direct Fire Room Attack (maximum overhaul penetration vs. firefighter thermal exposure)
 * - Straight Stream vs. Fog Pattern (air entrainment, steam expansion, hallway steam blowback)
 * - Selectable GPM (125 / 185 / 250 GPM) scaling cooling power & deep-seated fuel knockdown
 * - Live Steam Conversion & Re-Flash if water stops before deep-seated fuel is suppressed
 * - Interior Firefighter PPE / SCBA Tenability & Optional Trapped-Victim Tenability
 */

import {
  AMBIENT,
  ATTACK_POSITIONS,
  GPM_OPTIONS,
  OPENINGS,
  OPENING_IDS,
  ROOMS,
  ROOM_IDS,
  TRAINING_PRESETS,
} from './config.js';

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function getGpmPower(gpm) {
  const found = GPM_OPTIONS.find((o) => o.value === gpm);
  return found ? found.power : 1.0;
}

/**
 * Creates a fresh tactical simulation state from a training preset.
 * Passing { startFromIgnition: true } starts every room at 70°F / 0% smoke with an incipient fire.
 */
export function createTrainingState(presetId = 'ignition_growth', options = {}) {
  const preset = TRAINING_PRESETS.find((p) => p.id === presetId) || TRAINING_PRESETS[0];
  const fromIgnition =
    options.startFromIgnition !== undefined
      ? Boolean(options.startFromIgnition)
      : Boolean(preset.startFromIgnition);

  const rooms = {};
  for (const id of ROOM_IDS) {
    if (fromIgnition) {
      rooms[id] = {
        temp: AMBIENT.temp,
        smoke: AMBIENT.smoke,
        oxygen: AMBIENT.oxygen,
        steam: 0,
        fireIntensity: id === preset.fireRoom ? 0.16 : 0,
        fuelHeat: id === preset.fireRoom ? 26 : 0,
      };
    } else if (id === preset.fireRoom && preset.initialFireState) {
      rooms[id] = {
        temp: preset.initialFireState.temp,
        smoke: preset.initialFireState.smoke,
        oxygen: preset.initialFireState.oxygen,
        steam: 0,
        fireIntensity: preset.initialFireState.fireIntensity,
        fuelHeat: preset.initialFireState.fuelHeat,
      };
    } else if (preset.initialAdjacentState && preset.initialAdjacentState[id]) {
      const adj = preset.initialAdjacentState[id];
      rooms[id] = {
        temp: adj.temp,
        smoke: adj.smoke,
        oxygen: adj.oxygen,
        steam: 0,
        fireIntensity: 0,
        fuelHeat: 0,
      };
    } else {
      rooms[id] = {
        temp: AMBIENT.temp,
        smoke: AMBIENT.smoke,
        oxygen: AMBIENT.oxygen,
        steam: 0,
        fireIntensity: id === preset.fireRoom ? 0.16 : 0,
        fuelHeat: id === preset.fireRoom ? 26 : 0,
      };
    }
  }

  const openings = {};
  for (const id of OPENING_IDS) {
    openings[id] = Boolean(preset.openings[id]);
  }

  const state = {
    presetId: preset.id,
    startFromIgnition: fromIgnition,
    elapsed: 0,
    running: false,
    speed: 1,
    fireRoom: preset.fireRoom,
    victimEnabled: Boolean(preset.victimEnabled),
    victimRoom: preset.victimRoom || 'bedroomA',
    victimExposure: 0,
    attackPosition: preset.attackPosition,
    crewRoom: 'outside',
    crewPos: { x: 900, y: 156 },
    crewHoseRoute: [],
    crewThermalDose: 0, // 0..100 structural PPE / SCBA cumulative heat load
    crewCriticalAlert: false,
    crewCriticalAnnounced: false,
    streamPattern: preset.streamPattern || 'straight',
    gpm: preset.gpm || 185,
    waterFlowing: false,
    waterReachStatus: 'idle', // 'idle' | 'blocked' | 'direct' | 'interior_transitional' | 'exterior_transitional' | 'cooling_nonfire'
    waterBlockedReason: null,
    waterTargetRoom: null,
    waterStreamPoints: [],
    totalGallons: 0,
    doorControl: Boolean(preset.doorControl),
    extinguished: false,
    flashoverActive: false,
    flashoverTriggered: false,
    reflashAlert: false,
    reflashAnnouncedForStop: false,
    wasCooledPreviously: false,
    timeSinceWaterStopped: 0,
    ventLimited: false,
    rooms,
    openings,
    flowPaths: [],
    bannerText: fromIgnition && !preset.startFromIgnition
      ? `Starting from 70°F incipient ignition in ${ROOMS[preset.fireRoom].name} (${preset.shortTitle}). Press Start to watch fire growth from 00:00!`
      : preset.description,
    bannerTone: 'info',
  };

  state.flowPaths = computeFlowPaths(state);
  updateWaterReach(state);
  return state;
}

/**
 * Returns open neighboring connections for a room or 'outside'.
 */
export function getAdjacentOpenEdges(openings, nodeId) {
  const result = [];
  for (const id of OPENING_IDS) {
    if (!openings[id]) continue;
    const edge = OPENINGS[id];
    if (edge.from === nodeId) {
      result.push({ edge, neighbor: edge.to });
    } else if (edge.to === nodeId) {
      result.push({ edge, neighbor: edge.from });
    }
  }
  return result;
}

/**
 * BFS flow-path solver from fireRoom to all open exterior vents.
 * Accounts for Door Control choking Side A Entry Door airflow.
 */
export function computeFlowPaths(state) {
  const { fireRoom, openings } = state;
  if (!fireRoom || !ROOMS[fireRoom]) return [];

  const dist = { [fireRoom]: 0 };
  const parent = { [fireRoom]: null };
  const queue = [fireRoom];

  while (queue.length > 0) {
    const cur = queue.shift();
    for (const { edge, neighbor } of getAdjacentOpenEdges(openings, cur)) {
      if (neighbor === 'outside') continue;
      if (dist[neighbor] === undefined) {
        dist[neighbor] = dist[cur] + 1;
        parent[neighbor] = { room: cur, edgeId: edge.id };
        queue.push(neighbor);
      }
    }
  }

  const rawPaths = [];
  for (const edgeId of OPENING_IDS) {
    const edge = OPENINGS[edgeId];
    if (!edge.exterior || !openings[edgeId]) continue;
    const roomId = edge.from;
    if (dist[roomId] === undefined) continue;

    const roomsChain = [];
    const edgeIds = [];
    let cur = roomId;
    while (cur !== null) {
      roomsChain.unshift(cur);
      const p = parent[cur];
      if (p) {
        edgeIds.unshift(p.edgeId);
        cur = p.room;
      } else {
        cur = null;
      }
    }
    edgeIds.push(edgeId);

    const points = [];
    for (let i = 0; i < roomsChain.length; i++) {
      const rId = roomsChain[i];
      points.push(i === 0 ? { ...ROOMS[rId].firePos } : { ...ROOMS[rId].center });
      const nextEdge = OPENINGS[edgeIds[i]];
      if (nextEdge) {
        points.push({ x: nextEdge.x, y: nextEdge.y });
      }
    }
    if (edge.outsidePoint) {
      points.push({ ...edge.outsidePoint });
    }

    const choked = edgeId === 'door_front' && Boolean(state.doorControl);

    rawPaths.push({
      ventId: edgeId,
      ventKind: edge.kind,
      hops: dist[roomId],
      rooms: roomsChain,
      edgeIds,
      points,
      role: 'bidirectional',
      choked,
    });
  }

  if (rawPaths.length === 0) return [];
  if (rawPaths.length === 1) {
    rawPaths[0].role = 'bidirectional';
    return rawPaths;
  }

  rawPaths.sort((a, b) => {
    if (a.hops !== b.hops) return a.hops - b.hops;
    if (a.ventKind !== b.ventKind) return a.ventKind === 'door' ? -1 : 1;
    return a.ventId.localeCompare(b.ventId);
  });

  const minHops = rawPaths[0].hops;
  const maxHops = rawPaths[rawPaths.length - 1].hops;

  for (let i = 0; i < rawPaths.length; i++) {
    const p = rawPaths[i];
    if (maxHops > minHops) {
      p.role = p.hops === minHops ? 'intake' : 'exhaust';
    } else {
      p.role = i === 0 ? 'intake' : 'exhaust';
    }
  }

  return rawPaths;
}

/**
 * Resolves exact crew position, dynamic hoseline route from Engine 51, crew room exposure,
 * and stream reach/attack type (Exterior Transitional, Interior Transitional, or Direct).
 */
export function updateWaterReach(state) {
  const posMeta = ATTACK_POSITIONS[state.attackPosition];
  state.waterBlockedReason = null;

  if (!posMeta) {
    state.crewRoom = 'outside';
    state.waterReachStatus = 'idle';
    state.waterTargetRoom = null;
    state.waterStreamPoints = [];
    return state.waterReachStatus;
  }

  // 1. Exterior Transitional Positions
  if (posMeta.mode === 'exterior') {
    state.crewRoom = 'outside';
    state.crewPos = { ...posMeta.pos };
    state.crewHoseRoute = posMeta.hoseRoute.map((p) => ({ ...p }));

    const winId = posMeta.throughOpening;
    if (!state.openings[winId]) {
      state.waterReachStatus = 'blocked';
      state.waterBlockedReason = OPENINGS[winId].label;
      state.waterTargetRoom = null;
      state.waterStreamPoints = [];
      return 'blocked';
    }

    const targetRoom = posMeta.targetRoom;
    const winEdge = OPENINGS[winId];
    const targetPoint =
      targetRoom === state.fireRoom ? ROOMS[targetRoom].firePos : ROOMS[targetRoom].center;

    state.waterTargetRoom = targetRoom;
    state.waterStreamPoints = [
      { ...posMeta.pos },
      { x: winEdge.x, y: winEdge.y },
      { ...targetPoint },
    ];
    state.waterReachStatus = targetRoom === state.fireRoom ? 'exterior_transitional' : 'cooling_nonfire';
    return state.waterReachStatus;
  }

  // 2. Interior Positions require Side A Entry Door open
  if (!state.openings.door_front) {
    state.crewRoom = 'outside';
    state.crewPos = { x: 290, y: 552 };
    state.crewHoseRoute = [
      { x: 168, y: 584 },
      { x: 290, y: 584 },
      { x: 290, y: 552 },
    ];
    state.waterReachStatus = 'blocked';
    state.waterBlockedReason = OPENINGS.door_front.label;
    state.waterTargetRoom = null;
    state.waterStreamPoints = [];
    return 'blocked';
  }

  // 2A. Interior Transitional from non-involved Living Room / Hallway
  if (posMeta.id === 'int_hall') {
    state.crewRoom = 'living';
    state.crewPos = { ...posMeta.pos };
    state.crewHoseRoute = posMeta.hoseRoute.map((p) => ({ ...p }));

    if (state.fireRoom === 'living') {
      // Fire is in Living Room itself -> direct application!
      state.waterTargetRoom = 'living';
      state.waterStreamPoints = [{ ...posMeta.pos }, { ...ROOMS.living.firePos }];
      state.waterReachStatus = 'direct';
      return 'direct';
    }

    const fireDoorId = ROOMS[state.fireRoom].primaryDoor;
    if (fireDoorId && state.openings[fireDoorId]) {
      const doorEdge = OPENINGS[fireDoorId];
      state.waterTargetRoom = state.fireRoom;
      state.waterStreamPoints =
        state.streamPattern === 'straight'
          ? [{ ...posMeta.pos }, { x: doorEdge.x, y: doorEdge.y }, { ...ROOMS[state.fireRoom].firePos }]
          : [{ ...posMeta.pos }, { x: doorEdge.x, y: doorEdge.y }];
      state.waterReachStatus = 'interior_transitional';
      return 'interior_transitional';
    }

    state.waterTargetRoom = 'living';
    state.waterStreamPoints = [{ ...posMeta.pos }, { ...ROOMS.living.center }];
    state.waterReachStatus = 'cooling_nonfire';
    return 'cooling_nonfire';
  }

  // 2B. Interior Direct Fire Room Advance (advances right inside state.fireRoom!)
  const fMeta = ROOMS[state.fireRoom];
  if (state.fireRoom === 'living') {
    state.crewRoom = 'living';
    state.crewPos = { ...fMeta.directCrewPos };
    state.crewHoseRoute = [
      { x: 168, y: 584 },
      { x: 290, y: 584 },
      { x: 290, y: 506 },
      { ...fMeta.directCrewPos },
    ];
    state.waterTargetRoom = 'living';
    state.waterStreamPoints = [{ ...fMeta.directCrewPos }, { ...fMeta.firePos }];
    state.waterReachStatus = 'direct';
    return 'direct';
  }

  const fireDoorId = fMeta.primaryDoor;
  if (!state.openings[fireDoorId]) {
    // Crew is staged in Living Room hallway waiting for the fire room door to open
    state.crewRoom = 'living';
    state.crewPos = { x: 290, y: 446 };
    state.crewHoseRoute = [
      { x: 168, y: 584 },
      { x: 290, y: 584 },
      { x: 290, y: 506 },
      { x: 290, y: 446 },
    ];
    state.waterReachStatus = 'blocked';
    state.waterBlockedReason = OPENINGS[fireDoorId].label;
    state.waterTargetRoom = null;
    state.waterStreamPoints = [];
    return 'blocked';
  }

  const doorEdge = OPENINGS[fireDoorId];
  state.crewRoom = state.fireRoom;
  state.crewPos = { ...fMeta.directCrewPos };
  state.crewHoseRoute = [
    { x: 168, y: 584 },
    { x: 290, y: 584 },
    { x: 290, y: 506 },
    { x: 290, y: 432 },
    { x: doorEdge.x, y: doorEdge.y },
    { ...fMeta.directCrewPos },
  ];
  state.waterTargetRoom = state.fireRoom;
  state.waterStreamPoints = [{ ...fMeta.directCrewPos }, { ...fMeta.firePos }];
  state.waterReachStatus = 'direct';
  return 'direct';
}

/**
 * Classifies tactical room hazard level.
 */
export function getTacticalRoomStatus(roomState, isFireRoom = false, extinguished = false) {
  if (isFireRoom && extinguished) {
    return { level: 'safe', label: 'EXTINGUISHED' };
  }
  if (roomState.temp >= 1100) {
    return { level: 'flashover', label: 'FLASHOVER!' };
  }
  if (roomState.temp >= 800) {
    return { level: 'danger', label: 'PRE-FLASH' };
  }
  if (roomState.temp >= 350 || roomState.smoke >= 65) {
    return { level: 'danger', label: 'HIGH HEAT' };
  }
  if (roomState.temp >= 140 || roomState.smoke >= 22 || roomState.steam >= 45) {
    return {
      level: 'caution',
      label: roomState.steam >= 45 && roomState.temp < 250 ? 'STEAM' : 'ELEVATED',
    };
  }
  return { level: 'safe', label: 'TENABLE' };
}

/**
 * Classifies interior firefighter PPE / SCBA tenability in the crew's current room.
 * Reflects NFPA 1971 / UL FSRI structural turnout gear thermal limits:
 *   - Exterior: 70°F SAFE
 *   - Interior < 300°F & low steam: SAFE (within PPE/SCBA operating envelope)
 *   - Interior 300-499°F or high steam + heat: PPE STRESS (rapid thermal soak / steam burn risk)
 *   - Interior >= 500°F, flashover, or PPE thermal load >= 75%: CRITICAL — WITHDRAW!
 */
export function getCrewTenability(state) {
  if (!state.crewRoom || state.crewRoom === 'outside' || !state.rooms[state.crewRoom]) {
    return {
      level: 'safe',
      label: 'SAFE (EXT)',
      temp: AMBIENT.temp,
      roomName: 'Exterior',
      isInterior: false,
      dose: Math.round(state.crewThermalDose),
    };
  }

  const r = state.rooms[state.crewRoom];
  const roomName = ROOMS[state.crewRoom].shortName;
  const temp = Math.round(r.temp);
  const dose = Math.round(state.crewThermalDose);

  if (
    r.temp >= 500 ||
    (state.flashoverActive && state.crewRoom === state.fireRoom) ||
    state.crewThermalDose >= 75
  ) {
    return {
      level: 'danger',
      label: 'CRITICAL!',
      temp,
      roomName,
      isInterior: true,
      dose,
    };
  }

  if (r.temp >= 300 || (r.steam >= 52 && r.temp >= 180) || state.crewThermalDose >= 38) {
    return {
      level: 'caution',
      label: r.steam >= 52 ? 'STEAM RISK' : 'PPE STRESS',
      temp,
      roomName,
      isInterior: true,
      dose,
    };
  }

  return {
    level: 'safe',
    label: 'SAFE (PPE)',
    temp,
    roomName,
    isInterior: true,
    dose,
  };
}

/**
 * Classifies trapped-victim survivability / tenability in their room.
 */
export function getVictimTenability(state) {
  if (!state.victimEnabled || !state.victimRoom || !state.rooms[state.victimRoom]) {
    return { level: 'safe', label: 'N/A', detail: 'Disabled' };
  }
  const r = state.rooms[state.victimRoom];
  if (r.temp >= 300 || state.victimExposure >= 75) {
    return { level: 'danger', label: 'CRITICAL', detail: `${Math.round(r.temp)}°F • Untenable` };
  }
  if (r.temp >= 150 || r.smoke >= 45 || r.steam >= 55 || state.victimExposure >= 35) {
    return {
      level: 'caution',
      label: 'DEGRADING',
      detail: r.steam >= 55 ? `${Math.round(r.temp)}°F • Steam Risk` : `${Math.round(r.temp)}°F • Caution`,
    };
  }
  return { level: 'safe', label: 'TENABLE', detail: `${Math.round(r.temp)}°F • Survivable` };
}

/**
 * Deterministic simulation tick (0.125s fixed step).
 */
export function stepTrainingSimulation(state, dtSeconds) {
  const dt = clamp(dtSeconds, 0.01, 0.5);
  state.elapsed += dt;
  state.reflashAlert = false;
  state.crewCriticalAlert = false;

  const flowPaths = computeFlowPaths(state);
  state.flowPaths = flowPaths;
  const reachStatus = updateWaterReach(state);

  const activeWater = state.waterFlowing && reachStatus !== 'blocked';
  const gpmPower = getGpmPower(state.gpm);

  if (activeWater) {
    state.totalGallons += (state.gpm / 60) * dt;
    state.timeSinceWaterStopped = 0;
  } else {
    state.timeSinceWaterStopped += dt;
  }

  // Evaluate ventilation supply (respecting Door Control choking!)
  let ventStrength = 0;
  let hasCrossFlow = false;
  const flowBoostRooms = new Set();

  for (const fp of flowPaths) {
    const edgeWeight = fp.choked ? 0.25 : 1.0;
    ventStrength += edgeWeight;
    if (fp.role === 'exhaust' && !fp.choked) hasCrossFlow = true;
    for (const rId of fp.rooms) {
      if (rId !== state.fireRoom && (fp.role === 'exhaust' || fp.role === 'bidirectional')) {
        flowBoostRooms.add(rId);
      }
    }
  }

  // Interior connected rooms
  const reachableRooms = new Set([state.fireRoom]);
  const q = [state.fireRoom];
  while (q.length > 0) {
    const cur = q.shift();
    for (const { neighbor } of getAdjacentOpenEdges(state.openings, cur)) {
      if (neighbor !== 'outside' && !reachableRooms.has(neighbor)) {
        reachableRooms.add(neighbor);
        q.push(neighbor);
      }
    }
  }

  const prev = {};
  const next = {};
  for (const id of ROOM_IDS) {
    prev[id] = { ...state.rooms[id] };
    next[id] = { ...prev[id] };
  }

  // 1. Fire combustion, natural growth from ignition, flashover, water knockdown & re-flash
  const fireId = state.fireRoom;
  if (fireId && prev[fireId]) {
    const fP = prev[fireId];
    const fN = next[fireId];

    const hittingFire =
      activeWater &&
      state.waterTargetRoom === fireId &&
      ['direct', 'exterior_transitional', 'interior_transitional'].includes(reachStatus);

    if (!state.extinguished) {
      // Oxygen balance
      const o2Burn = 5.6 * (0.22 + 0.78 * fP.fireIntensity);
      if (ventStrength > 0) {
        const o2Supply = (hasCrossFlow ? 16.5 : 11.0) * Math.min(1.4, ventStrength);
        fN.oxygen += (o2Supply - o2Burn * 0.45) * dt;
      } else if (reachableRooms.size > 1) {
        const volFactor = 1 / (0.7 + 0.55 * reachableRooms.size);
        fN.oxygen -= o2Burn * volFactor * dt;
      } else {
        fN.oxygen -= o2Burn * 1.15 * dt;
      }

      if (hittingFire && state.streamPattern === 'fog') {
        fN.oxygen += 7.5 * dt;
      }
      fN.oxygen = clamp(fN.oxygen, 14, 100);

      state.ventLimited = ventStrength < 0.35 && fN.oxygen < 45;

      let o2Factor;
      if (fN.oxygen <= 22) {
        o2Factor = 0.1;
      } else if (fN.oxygen < 46) {
        o2Factor = 0.14 + ((fN.oxygen - 22) / 24) * 0.62;
      } else {
        o2Factor = ventStrength >= 1.2 ? 1.0 : ventStrength >= 0.7 ? 0.94 : 0.78;
      }

      if (hittingFire) {
        // Differentiate cooling & deep-seated fuel knockdown between:
        // - Direct Attack (inside fire room): fastest deep-seated overhaul & seat knockdown
        // - Exterior Transitional (window): rapid gas cooling & solid knockdown
        // - Interior Transitional (from non-involved hallway through doorway): strong gas reset
        //   while keeping crew out of fire room, slower on shielded corner fuel until direct advance!
        let coolingMult;
        let fuelMult;

        if (reachStatus === 'direct') {
          coolingMult = state.streamPattern === 'straight' ? 1.22 : 0.92;
          fuelMult = state.streamPattern === 'straight' ? 1.32 : 0.95;
        } else if (reachStatus === 'exterior_transitional') {
          coolingMult = state.streamPattern === 'straight' ? 1.0 : 0.74;
          fuelMult = state.streamPattern === 'straight' ? 0.96 : 0.68;
        } else {
          // interior_transitional (from non-involved room through doorway into involved room)
          coolingMult = state.streamPattern === 'straight' ? 0.88 : 0.56;
          fuelMult = state.streamPattern === 'straight' ? 0.58 : 0.38;
        }

        const coolingRate = 290 * gpmPower * coolingMult;
        const tempAboveAmbient = Math.max(0, fP.temp - 115);
        const tempDrop = Math.min(tempAboveAmbient, coolingRate * (0.35 + 0.65 * (tempAboveAmbient / 900)) * dt);
        fN.temp -= tempDrop;

        // Steam conversion!
        if (fP.temp > 212) {
          const heatFactor = clamp((fP.temp - 200) / 800, 0.1, 1);
          const steamMult = state.streamPattern === 'fog' ? 1.85 : 0.85;
          fN.steam = clamp(fN.steam + 42 * heatFactor * gpmPower * steamMult * dt, 0, 100);

          // Fog pattern during Interior Transitional pushes steam straight back into the crew's hallway!
          if (reachStatus === 'interior_transitional' && state.streamPattern === 'fog') {
            next.living.steam = clamp(next.living.steam + 38 * heatFactor * gpmPower * dt, 0, 100);
          }
        }

        // Deep-seated fuel heat knockdown
        const fuelKnockdown = 12.5 * gpmPower * fuelMult * dt;
        // Interior transitional reaches ~82% knockdown on exposed surfaces; direct advance finishes overhaul fastest
        const minFuelFloor = reachStatus === 'interior_transitional' ? 14 : 0;
        fN.fuelHeat = clamp(Math.max(minFuelFloor, fP.fuelHeat - fuelKnockdown), 0, 100);

        fN.fireIntensity = clamp(fP.fireIntensity - 0.55 * gpmPower * coolingMult * dt, 0.04, 1);
        fN.smoke = clamp(fN.smoke - 10 * gpmPower * dt, 0, 100);

        if (fN.temp < 480) {
          state.wasCooledPreviously = true;
        }
        state.reflashAnnouncedForStop = false;

        if (fN.fuelHeat <= 8 && fN.temp < 240) {
          fN.fuelHeat = 0;
          fN.fireIntensity = 0;
          state.extinguished = true;
        }
      } else {
        // No water hitting fire room -> fire grows naturally from incipient ignition toward full involvement!
        if (fP.fuelHeat < 96 && fN.oxygen > 26) {
          const growthRate = (ventStrength >= 0.7 ? 5.2 : 3.6) * o2Factor;
          fN.fuelHeat = clamp(fP.fuelHeat + growthRate * dt, 0, 96);
        }

        const fuelFactor = clamp(fN.fuelHeat / 100, 0.14, 1);
        const targetIntensity = fuelFactor * o2Factor;

        const rampSpeed = ventStrength >= 0.85 && fN.oxygen >= 50 ? 0.48 : 0.24;
        fN.fireIntensity += (targetIntensity - fP.fireIntensity) * clamp(rampSpeed * dt * 2.5, 0, 1);
        fN.fireIntensity = clamp(fN.fireIntensity, 0.06, 1.0);

        const maxTemp =
          ventStrength >= 1.1
            ? 1280
            : ventStrength >= 0.7
              ? 1180
              : ventStrength > 0.1
                ? 880
                : reachableRooms.size > 1
                  ? 840
                  : 640;

        const targetTemp = AMBIENT.temp + (maxTemp - AMBIENT.temp) * fN.fireIntensity;
        const heatRate = targetTemp > fP.temp ? (ventStrength >= 0.8 ? 0.27 : 0.15) : 0.04;
        fN.temp += (targetTemp - fP.temp) * heatRate * dt;

        // Detect RE-FLASH when water stops early while deep-seated fuelHeat > 22%
        if (
          state.wasCooledPreviously &&
          !state.reflashAnnouncedForStop &&
          state.timeSinceWaterStopped >= 1.2 &&
          fN.fuelHeat > 22 &&
          fN.oxygen > 38 &&
          fN.temp > fP.temp + 2
        ) {
          state.reflashAlert = true;
          state.reflashAnnouncedForStop = true;
        }

        fN.smoke = clamp(fN.smoke + (13 + 24 * fN.fireIntensity) * dt, 0, 100);
      }
    } else {
      fN.fireIntensity = 0;
      fN.temp -= (fP.temp - AMBIENT.temp) * (activeWater ? 0.32 : 0.11) * dt;
      fN.smoke -= fP.smoke * (ventStrength > 0 ? 0.16 : 0.06) * dt;
      fN.oxygen += (AMBIENT.oxygen - fP.oxygen) * (ventStrength > 0 ? 0.25 : 0.08) * dt;
    }

    state.flashoverActive = fN.temp >= 1100 && !state.extinguished;
    if (state.flashoverActive) {
      state.flashoverTriggered = true;
    }
  }

  // 2. Water applied to a NON-fire room (gas cooling / hydraulic ventilation)
  if (activeWater && state.waterTargetRoom && state.waterTargetRoom !== fireId) {
    const tId = state.waterTargetRoom;
    const tP = prev[tId];
    const tN = next[tId];
    const cool = Math.min(Math.max(0, tP.temp - 90), 210 * gpmPower * dt);
    tN.temp -= cool;
    if (tP.temp > 212) {
      tN.steam = clamp(tN.steam + 26 * gpmPower * dt, 0, 100);
    }
    tN.smoke = clamp(tN.smoke - (state.streamPattern === 'fog' ? 28 : 12) * gpmPower * dt, 0, 100);
  }

  // 3. Pairwise edge transfers (interior doors & exterior vents)
  for (const edgeId of OPENING_IDS) {
    const edge = OPENINGS[edgeId];
    const isOpen = Boolean(state.openings[edgeId]);

    if (!edge.exterior) {
      const aId = edge.from;
      const bId = edge.to;
      const aP = prev[aId];
      const bP = prev[bId];

      const dTemp = aP.temp - bP.temp;
      const dSmoke = aP.smoke - bP.smoke;
      const dSteam = aP.steam - bP.steam;
      const dO2 = aP.oxygen - bP.oxygen;

      if (isOpen) {
        const onBoostPath = flowPaths.some(
          (fp) => !fp.choked && (fp.role === 'exhaust' || fp.role === 'bidirectional') && fp.edgeIds.includes(edgeId)
        );

        const fogPush =
          activeWater &&
          state.streamPattern === 'fog' &&
          (reachStatus === 'exterior_transitional' || reachStatus === 'interior_transitional') &&
          (aId === state.waterTargetRoom || bId === state.waterTargetRoom);

        const kTemp = onBoostPath ? 0.28 : 0.17;
        const kSmoke = onBoostPath ? 0.36 : 0.22;
        const kSteam = fogPush ? 0.65 : 0.22;
        const kO2 = onBoostPath ? 0.32 : 0.2;

        const tempShift = dTemp * kTemp * dt;
        if (aId === fireId) {
          next[aId].temp -= tempShift * 0.15;
          next[bId].temp += tempShift * 0.82;
        } else if (bId === fireId) {
          next[bId].temp += tempShift * 0.15;
          next[aId].temp -= tempShift * 0.82;
        } else {
          next[aId].temp -= tempShift * 0.45;
          next[bId].temp += tempShift * 0.45;
        }

        // Straight-stream transitional attack (exterior or interior) cools hot gases across open doors too
        if (activeWater && state.streamPattern === 'straight' && state.waterTargetRoom === fireId) {
          if (aId === fireId && bP.temp > 100) {
            next[bId].temp -= (bP.temp - 95) * 0.18 * gpmPower * dt;
          } else if (bId === fireId && aP.temp > 100) {
            next[aId].temp -= (aP.temp - 95) * 0.18 * gpmPower * dt;
          }
        }

        if (dSmoke > 0) {
          next[bId].smoke += dSmoke * kSmoke * dt;
          if (aId !== fireId) next[aId].smoke -= dSmoke * kSmoke * 0.25 * dt;
        } else if (dSmoke < 0) {
          next[aId].smoke += -dSmoke * kSmoke * dt;
          if (bId !== fireId) next[bId].smoke -= -dSmoke * kSmoke * 0.25 * dt;
        }

        if (dSteam > 0) {
          next[bId].steam += dSteam * kSteam * dt;
        } else if (dSteam < 0) {
          next[aId].steam += -dSteam * kSteam * dt;
        }

        next[aId].oxygen -= dO2 * kO2 * 0.5 * dt;
        next[bId].oxygen += dO2 * kO2 * 0.5 * dt;
      } else {
        const tLeak = dTemp * 0.004 * dt;
        if (dTemp > 0) {
          next[bId].temp += tLeak;
        } else {
          next[aId].temp += -tLeak;
        }
      }
    } else if (isOpen) {
      const rId = edge.from;
      const rP = prev[rId];
      const choked = edgeId === 'door_front' && state.doorControl;
      const ventMult = choked ? 0.25 : 1.0;
      const isExhaust = flowBoostRooms.has(rId);

      if (rId === fireId) {
        next[rId].oxygen += (AMBIENT.oxygen - rP.oxygen) * 0.24 * ventMult * dt;
        next[rId].smoke -= rP.smoke * 0.035 * ventMult * dt;
        next[rId].steam -= rP.steam * 0.22 * ventMult * dt;
      } else if (isExhaust) {
        next[rId].oxygen += (AMBIENT.oxygen - rP.oxygen) * 0.09 * ventMult * dt;
        next[rId].smoke -= rP.smoke * 0.045 * ventMult * dt;
        next[rId].steam -= rP.steam * 0.24 * ventMult * dt;
        next[rId].temp -= (rP.temp - AMBIENT.temp) * 0.03 * ventMult * dt;
      } else {
        next[rId].oxygen += (AMBIENT.oxygen - rP.oxygen) * 0.42 * ventMult * dt;
        next[rId].smoke -= rP.smoke * 0.28 * ventMult * dt;
        next[rId].steam -= rP.steam * 0.35 * ventMult * dt;
        next[rId].temp -= (rP.temp - AMBIENT.temp) * 0.2 * ventMult * dt;
      }
    }
  }

  // 4. Passive cooling, steam dissipation, and clamping
  for (const id of ROOM_IDS) {
    const isConnected = reachableRooms.has(id);
    const passiveCool =
      id === fireId
        ? state.extinguished
          ? 0.08
          : 0.004
        : isConnected
          ? activeWater && state.streamPattern === 'straight'
            ? 0.16
            : 0.025
          : 0.035;

    next[id].temp -= (next[id].temp - AMBIENT.temp) * passiveCool * dt;

    const steamDecay = activeWater && state.waterTargetRoom === id ? 0.14 : 0.34;
    next[id].steam -= next[id].steam * steamDecay * dt;
    if (next[id].steam < 0.4) next[id].steam = 0;

    if (id !== fireId && !isConnected) {
      next[id].temp = Math.min(next[id].temp, 122);
      next[id].smoke -= next[id].smoke * 0.04 * dt;
    }

    next[id].temp = clamp(next[id].temp, AMBIENT.temp, 1350);
    next[id].smoke = clamp(next[id].smoke, 0, 100);
    next[id].steam = clamp(next[id].steam, 0, 100);
    next[id].oxygen = clamp(next[id].oxygen, 14, 100);
    if (id !== fireId) {
      next[id].fireIntensity = 0;
      next[id].fuelHeat = 0;
    }
  }

  state.rooms = next;

  // 5. Update Interior Firefighter PPE / SCBA Tenability & Thermal Load
  if (!state.crewRoom || state.crewRoom === 'outside' || !state.rooms[state.crewRoom]) {
    state.crewThermalDose = clamp(state.crewThermalDose - 12 * dt, 0, 100);
    state.crewCriticalAnnounced = false;
  } else {
    const cr = state.rooms[state.crewRoom];
    if (state.flashoverActive && state.crewRoom === state.fireRoom) {
      state.crewThermalDose += 35 * dt;
    } else if (cr.temp >= 500) {
      state.crewThermalDose += 18 * dt;
    } else if (cr.temp >= 300 || (cr.steam >= 52 && cr.temp >= 180)) {
      state.crewThermalDose += 6.5 * dt;
    } else if (cr.temp < 250 && cr.steam < 45) {
      state.crewThermalDose -= 4.5 * dt;
    }
    state.crewThermalDose = clamp(state.crewThermalDose, 0, 100);

    const crewTen = getCrewTenability(state);
    if (crewTen.level === 'danger' && !state.crewCriticalAnnounced) {
      state.crewCriticalAlert = true;
      state.crewCriticalAnnounced = true;
    } else if (crewTen.level !== 'danger') {
      state.crewCriticalAnnounced = false;
    }
  }

  // 6. Update Optional Trapped-Victim Tenability exposure
  if (state.victimEnabled && state.victimRoom && state.rooms[state.victimRoom]) {
    const vr = state.rooms[state.victimRoom];
    if (vr.temp >= 280) {
      state.victimExposure += 9.5 * dt;
    } else if (vr.temp >= 180 || vr.steam >= 55) {
      state.victimExposure += 3.8 * dt;
    } else if (vr.temp >= 135 || vr.smoke >= 45) {
      state.victimExposure += 1.4 * dt;
    } else if (vr.temp < 115 && vr.smoke < 25 && vr.steam < 20) {
      state.victimExposure -= 1.8 * dt;
    }
    state.victimExposure = clamp(state.victimExposure, 0, 100);
  }

  return state;
}
