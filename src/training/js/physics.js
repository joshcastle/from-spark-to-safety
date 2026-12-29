/**
 * Deterministic Fire Department Training Physics Engine (UL FSRI / NFPA 1700 aligned).
 *
 * Models:
 * - Vent-limited vs. ventilation-induced flashover (>= 1,100°F)
 * - Door Control (choking Side A Entry Door intake airflow by ~75% during interior advance)
 * - Exterior Transitional Attack & Interior Advance water application
 * - Straight Stream (deep reach, minimal air entrainment, preserves thermal layer) vs.
 *   Fog Pattern (entrains air, steam expansion/disruption, hydraulic ventilation when exhausting)
 * - Selectable GPM (125 / 185 / 250 GPM) scaling cooling power & deep-seated fuel knockdown
 * - Live Steam Conversion (water hitting superheated gas/fuel)
 * - Re-flash / Re-ignition if water stops while deep-seated fuel heat remains high
 * - Optional Trapped-Victim Tenability / Survivability metric in adjacent rooms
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
 */
export function createTrainingState(presetId = 'transitional_straight') {
  const preset = TRAINING_PRESETS.find((p) => p.id === presetId) || TRAINING_PRESETS[0];

  const rooms = {};
  for (const id of ROOM_IDS) {
    if (id === preset.fireRoom && preset.initialFireState) {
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
        fireIntensity: id === preset.fireRoom ? 0.35 : 0,
        fuelHeat: id === preset.fireRoom ? 85 : 0,
      };
    }
  }

  const openings = {};
  for (const id of OPENING_IDS) {
    openings[id] = Boolean(preset.openings[id]);
  }

  const state = {
    presetId: preset.id,
    elapsed: 0,
    running: false,
    speed: 1,
    fireRoom: preset.fireRoom,
    victimEnabled: Boolean(preset.victimEnabled),
    victimRoom: preset.victimRoom || 'bedroomA',
    victimExposure: 0, // 0..100 cumulative thermal/smoke stress
    attackPosition: preset.attackPosition,
    streamPattern: preset.streamPattern || 'straight', // 'straight' | 'fog'
    gpm: preset.gpm || 185,
    waterFlowing: false,
    waterReachStatus: 'idle', // 'idle' | 'blocked' | 'direct' | 'indirect' | 'cooling_nonfire'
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
    bannerText: preset.description,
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
 * Resolves where the active hoseline stream reaches and builds visual stream waypoints.
 * - Exterior positions require their exterior window to be OPEN.
 * - Interior Hallway Advance requires Side A Entry Door to be OPEN (or Door Control active);
 *   from Living/Hall, Straight Stream reaches straight through any open interior door onto
 *   an adjacent fire room, while Fog cools the Living Room & doorway boundary.
 */
export function updateWaterReach(state) {
  const posMeta = ATTACK_POSITIONS[state.attackPosition];
  if (!posMeta) {
    state.waterReachStatus = 'idle';
    state.waterTargetRoom = null;
    state.waterStreamPoints = [];
    return state.waterReachStatus;
  }

  if (posMeta.mode === 'exterior') {
    const winId = posMeta.throughOpening;
    if (!state.openings[winId]) {
      state.waterReachStatus = 'blocked';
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
    state.waterReachStatus = targetRoom === state.fireRoom ? 'direct' : 'cooling_nonfire';
    return state.waterReachStatus;
  }

  // Interior Hallway Advance
  if (!state.openings.door_front) {
    state.waterReachStatus = 'blocked';
    state.waterTargetRoom = null;
    state.waterStreamPoints = [];
    return 'blocked';
  }

  // Direct hit if fire is in Living Room
  if (state.fireRoom === 'living') {
    state.waterTargetRoom = 'living';
    state.waterStreamPoints = [{ ...posMeta.pos }, { ...ROOMS.living.firePos }];
    state.waterReachStatus = 'direct';
    return 'direct';
  }

  // Check if fire is in an adjacent room whose interior door is OPEN!
  const fireDoorId = ROOMS[state.fireRoom].primaryDoor;
  if (fireDoorId && state.openings[fireDoorId]) {
    const doorEdge = OPENINGS[fireDoorId];
    if (state.streamPattern === 'straight') {
      // Straight stream punches directly through the open interior doorway onto the seat of the fire!
      state.waterTargetRoom = state.fireRoom;
      state.waterStreamPoints = [
        { ...posMeta.pos },
        { x: doorEdge.x, y: doorEdge.y },
        { ...ROOMS[state.fireRoom].firePos },
      ];
      state.waterReachStatus = 'direct';
      return 'direct';
    }
    // Fog pattern from hallway reaches doorway threshold (indirect gas cooling, less seat penetration)
    state.waterTargetRoom = state.fireRoom;
    state.waterStreamPoints = [
      { ...posMeta.pos },
      { x: doorEdge.x, y: doorEdge.y },
    ];
    state.waterReachStatus = 'indirect';
    return 'indirect';
  }

  // Fire room door is closed -> crew can cool Living Room gases, but cannot hit seat of fire
  state.waterTargetRoom = 'living';
  state.waterStreamPoints = [{ ...posMeta.pos }, { ...ROOMS.living.center }];
  state.waterReachStatus = 'cooling_nonfire';
  return 'cooling_nonfire';
}

/**
 * Classifies tactical room hazard level (TENABLE, HOT/SMOKE, PRE-FLASHOVER, FLASHOVER, EXTINGUISHED).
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

  // Interior connected rooms (for air volume)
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

  // Snapshot previous state
  const prev = {};
  const next = {};
  for (const id of ROOM_IDS) {
    prev[id] = { ...state.rooms[id] };
    next[id] = { ...prev[id] };
  }

  // 1. Fire combustion, oxygen, flashover, water knockdown & re-flash dynamics
  const fireId = state.fireRoom;
  if (fireId && prev[fireId]) {
    const fP = prev[fireId];
    const fN = next[fireId];

    // Check if water is hitting the fire room directly or indirectly
    const hittingFireDirect = activeWater && state.waterTargetRoom === fireId && reachStatus === 'direct';
    const hittingFireIndirect = activeWater && state.waterTargetRoom === fireId && reachStatus === 'indirect';
    const hittingFire = hittingFireDirect || hittingFireIndirect;

    if (!state.extinguished) {
      // Oxygen balance
      const o2Burn = 5.6 * (0.25 + 0.75 * fP.fireIntensity);
      if (ventStrength > 0) {
        // Door Control dramatically reduces incoming O2!
        const o2Supply = (hasCrossFlow ? 16.5 : 11.0) * Math.min(1.4, ventStrength);
        fN.oxygen += (o2Supply - o2Burn * 0.45) * dt;
      } else if (reachableRooms.size > 1) {
        const volFactor = 1 / (0.7 + 0.55 * reachableRooms.size);
        fN.oxygen -= o2Burn * volFactor * dt;
      } else {
        fN.oxygen -= o2Burn * 1.15 * dt;
      }

      // Fog pattern applied into an exterior opening entrains outside air!
      if (hittingFire && state.streamPattern === 'fog') {
        fN.oxygen += 7.5 * dt;
      }
      fN.oxygen = clamp(fN.oxygen, 14, 100);

      // Vent-limited detection
      state.ventLimited = ventStrength < 0.35 && fN.oxygen < 45;

      // Target fire intensity from oxygen + remaining deep-seated fuelHeat
      const fuelFactor = clamp(fP.fuelHeat / 100, 0, 1);
      let o2Factor;
      if (fN.oxygen <= 22) {
        o2Factor = 0.1;
      } else if (fN.oxygen < 46) {
        o2Factor = 0.14 + ((fN.oxygen - 22) / 24) * 0.62;
      } else {
        o2Factor = ventStrength >= 1.2 ? 1.0 : ventStrength >= 0.7 ? 0.94 : 0.76;
      }

      let targetIntensity = fuelFactor * o2Factor;

      if (hittingFire) {
        // Water application suppresses active flame intensity fast!
        const patternPenetration =
          state.streamPattern === 'straight'
            ? hittingFireDirect
              ? 1.0
              : 0.72
            : hittingFireDirect
              ? 0.74
              : 0.55;

        // Gas temperature knockdown (fast!)
        const coolingRate = 290 * gpmPower * patternPenetration;
        const tempAboveAmbient = Math.max(0, fP.temp - 115);
        const tempDrop = Math.min(tempAboveAmbient, coolingRate * (0.35 + 0.65 * (tempAboveAmbient / 900)) * dt);
        fN.temp -= tempDrop;

        // Steam conversion! Water hitting hot gas/fuel produces volumetric steam
        if (fP.temp > 212) {
          const heatFactor = clamp((fP.temp - 200) / 800, 0.1, 1);
          // Fog pattern produces much heavier thermal-disrupting steam expansion than Straight Stream
          const steamMult = state.streamPattern === 'fog' ? 1.85 : 0.85;
          fN.steam = clamp(fN.steam + 42 * heatFactor * gpmPower * steamMult * dt, 0, 100);
        }

        // Deep-seated fuel heat knockdown (slower than gas cooling — teaches not to shut down too early!)
        const fuelKnockdown = 12.5 * gpmPower * patternPenetration * dt;
        fN.fuelHeat = clamp(fP.fuelHeat - fuelKnockdown, 0, 100);

        // Suppress visible flame while water flows
        fN.fireIntensity = clamp(fP.fireIntensity - 0.55 * gpmPower * patternPenetration * dt, 0.04, 1);

        // Smoke scrubbing during water flow
        fN.smoke = clamp(fN.smoke - 10 * gpmPower * dt, 0, 100);

        if (fN.temp < 480) {
          state.wasCooledPreviously = true;
        }
        state.reflashAnnouncedForStop = false;

        // Full extinguishment once deep-seated fuelHeat <= 8% and temp < 230°F
        if (fN.fuelHeat <= 8 && fN.temp < 240) {
          fN.fuelHeat = 0;
          fN.fireIntensity = 0;
          state.extinguished = true;
        }
      } else {
        // No water hitting fire room -> combustion grows / possible ventilation-induced flashover OR re-flash!
        const rampSpeed = ventStrength >= 0.85 && fN.oxygen >= 50 ? 0.48 : 0.24;
        fN.fireIntensity += (targetIntensity - fP.fireIntensity) * clamp(rampSpeed * dt * 2.5, 0, 1);
        fN.fireIntensity = clamp(fN.fireIntensity, 0.06, 1.0);

        // Max ceiling temperature:
        // Unchoked ventilation drives Ventilation-Induced Flashover (1,180 - 1,280°F)!
        // Door Control caps intake so fire stays below flashover (~880°F)!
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
        const heatRate = targetTemp > fP.temp ? (ventStrength >= 0.8 ? 0.27 : 0.14) : 0.04;
        fN.temp += (targetTemp - fP.temp) * heatRate * dt;

        // Detect RE-FLASH (water stopped early while deep-seated fuelHeat > 22% and O2 > 38%)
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

        // Smoke generation
        fN.smoke = clamp(fN.smoke + (15 + 24 * fN.fireIntensity) * dt, 0, 100);
      }
    } else {
      // Extinguished! Fire room cools steadily toward ambient
      fN.fireIntensity = 0;
      fN.temp -= (fP.temp - AMBIENT.temp) * (activeWater ? 0.32 : 0.11) * dt;
      fN.smoke -= fP.smoke * (ventStrength > 0 ? 0.16 : 0.06) * dt;
      fN.oxygen += (AMBIENT.oxygen - fP.oxygen) * (ventStrength > 0 ? 0.25 : 0.08) * dt;
    }

    // Track flashover state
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
    // Hydraulic ventilation if fog pattern in a room with an open exterior vent
    if (state.streamPattern === 'fog') {
      tN.smoke = clamp(tN.smoke - 28 * gpmPower * dt, 0, 100);
    } else {
      tN.smoke = clamp(tN.smoke - 12 * gpmPower * dt, 0, 100);
    }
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

        // Fog pattern from exterior pushes extra steam & disturbed hot gases into adjacent open rooms!
        const fogPush =
          activeWater &&
          state.streamPattern === 'fog' &&
          ATTACK_POSITIONS[state.attackPosition].mode === 'exterior' &&
          (aId === state.waterTargetRoom || bId === state.waterTargetRoom);

        const kTemp = onBoostPath ? 0.28 : 0.17;
        const kSmoke = onBoostPath ? 0.36 : 0.22;
        const kSteam = fogPush ? 0.65 : 0.22;
        const kO2 = onBoostPath ? 0.32 : 0.2;

        // Heat transfer across open door (including rapid cooling propagation during Transitional Attack!)
        // When fire room drops sharply below adjacent room or cools down, adjacent rooms cool too!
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

        // Extra UL FSRI Transitional Attack cooling benefit: Straight Stream rapidly cools hot gases
        // pulling thermal energy down across open connected rooms too!
        if (activeWater && state.streamPattern === 'straight' && state.waterTargetRoom === fireId) {
          if (aId === fireId && bP.temp > 100) {
            next[bId].temp -= (bP.temp - 95) * 0.18 * gpmPower * dt;
          } else if (bId === fireId && aP.temp > 100) {
            next[aId].temp -= (aP.temp - 95) * 0.18 * gpmPower * dt;
          }
        }

        // Smoke transfer
        if (dSmoke > 0) {
          next[bId].smoke += dSmoke * kSmoke * dt;
          if (aId !== fireId) next[aId].smoke -= dSmoke * kSmoke * 0.25 * dt;
        } else if (dSmoke < 0) {
          next[aId].smoke += -dSmoke * kSmoke * dt;
          if (bId !== fireId) next[bId].smoke -= -dSmoke * kSmoke * 0.25 * dt;
        }

        // Steam transfer (significantly stronger if Fog Pattern pushes steam through interior doors!)
        if (dSteam > 0) {
          next[bId].steam += dSteam * kSteam * dt;
        } else if (dSteam < 0) {
          next[aId].steam += -dSteam * kSteam * dt;
        }

        next[aId].oxygen -= dO2 * kO2 * 0.5 * dt;
        next[bId].oxygen += dO2 * kO2 * 0.5 * dt;
      } else {
        // Closed interior door: UL FSRI protective barrier!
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

  // 4. Passive cooling, steam condensation/dissipation, and clamping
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

    // Steam naturally condenses & dissipates once water stops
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

  // 5. Update optional Trapped-Victim Tenability exposure
  if (state.victimEnabled && state.victimRoom && state.rooms[state.victimRoom]) {
    const vr = state.rooms[state.victimRoom];
    if (vr.temp >= 280) {
      state.victimExposure += 9.5 * dt;
    } else if (vr.temp >= 180 || vr.steam >= 55) {
      state.victimExposure += 3.8 * dt;
    } else if (vr.temp >= 135 || vr.smoke >= 45) {
      state.victimExposure += 1.4 * dt;
    } else if (vr.temp < 115 && vr.smoke < 25 && vr.steam < 20) {
      // Conditions stabilized/improved -> slow recovery of reversible stress indicator
      state.victimExposure -= 1.8 * dt;
    }
    state.victimExposure = clamp(state.victimExposure, 0, 100);
  }

  return state;
}
