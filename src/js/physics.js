/**
 * Deterministic educational fire, smoke, oxygen, and flow-path physics engine.
 * Designed for clarity and UL FSRI alignment (Close Before You Doze, Flow Paths,
 * and Fire Triangle / Oxygen depletion).
 */

import { AMBIENT, OPENINGS, OPENING_IDS, PRESETS, ROOMS, ROOM_IDS } from './config.js';

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Creates a fresh simulation state from a preset or defaults.
 */
export function createInitialState(presetId = 'nighttime_open') {
  const preset = PRESETS.find((p) => p.id === presetId) || PRESETS[0];
  const rooms = {};
  for (const id of ROOM_IDS) {
    rooms[id] = {
      temp: AMBIENT.temp,
      smoke: AMBIENT.smoke,
      oxygen: AMBIENT.oxygen,
      fireIntensity: id === preset.fireRoom ? 0.22 : 0,
    };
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
    playerRoom: preset.playerRoom,
    playerOriginRoom: preset.playerRoom,
    playerMovedThroughDoor: null,
    playerEscaped: false,
    playerEscapeMethod: null,
    playerStayLow: false,
    escapeChallenge: Boolean(preset.escapeChallenge),
    realisticLeak: false, // false = 0% closed-door smoke (KidzMash clarity), true = 2-5% wispy leak
    rooms,
    openings,
    flowPaths: [],
    ventedToOutside: false,
    oxygenStarved: false,
    bannerText: preset.description,
    bannerTone: 'info', // 'info' | 'safe' | 'warn' | 'danger'
    doorChecked: false,
    lastDoorCheckHot: null,
  };

  state.flowPaths = computeFlowPaths(state);
  state.ventedToOutside = state.flowPaths.length > 0;
  return state;
}

/**
 * Returns the list of open neighboring connections for a given room or 'outside'.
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
 * Finds all simple shortest/active flow paths from the fire room to open exterior vents.
 * Uses BFS over open doors/windows so every active open exterior vent connected to the
 * fire gets a clean path with room & opening waypoints.
 *
 * Also determines role ('intake', 'exhaust', or 'bidirectional') for clear cyan/amber arrows:
 * - Single open vent connected to fire -> 'bidirectional' (cool air flows low in, hot smoke high out)
 * - Multiple open vents -> closest/lowest-hop vents act as strong intake + bidirectional,
 *   while farther vents (e.g., open bedroom window across the house) act as strong exhaust
 *   pulling hot smoke straight through the intermediate room!
 */
export function computeFlowPaths(state) {
  const { fireRoom, openings } = state;
  if (!fireRoom || !ROOMS[fireRoom]) return [];

  // BFS from fireRoom through interior open edges to find shortest distance to every reachable room
  const dist = { [fireRoom]: 0 };
  const parent = { [fireRoom]: null };
  const queue = [fireRoom];

  while (queue.length > 0) {
    const current = queue.shift();
    for (const { edge, neighbor } of getAdjacentOpenEdges(openings, current)) {
      if (neighbor === 'outside') continue;
      if (dist[neighbor] === undefined) {
        dist[neighbor] = dist[current] + 1;
        parent[neighbor] = { room: current, edgeId: edge.id };
        queue.push(neighbor);
      }
    }
  }

  // Collect every open exterior door/window attached to any reachable room
  const rawPaths = [];
  for (const edgeId of OPENING_IDS) {
    const edge = OPENINGS[edgeId];
    if (!edge.exterior || !openings[edgeId]) continue;
    const roomId = edge.from;
    if (dist[roomId] === undefined) continue;

    // Reconstruct room chain from fireRoom -> ... -> roomId -> outside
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

    // Build visual waypoints from fire position -> doors -> room centers -> exterior vent -> outsidePoint
    const points = [];
    for (let i = 0; i < roomsChain.length; i++) {
      const rId = roomsChain[i];
      if (i === 0) {
        points.push({ ...ROOMS[rId].firePos });
      } else {
        points.push({ ...ROOMS[rId].center });
      }
      const nextEdge = OPENINGS[edgeIds[i]];
      if (nextEdge) {
        points.push({ x: nextEdge.x, y: nextEdge.y });
      }
    }
    if (edge.outsidePoint) {
      points.push({ ...edge.outsidePoint });
    }

    rawPaths.push({
      ventId: edgeId,
      ventKind: edge.kind,
      hops: dist[roomId],
      rooms: roomsChain,
      edgeIds,
      points,
      role: 'bidirectional',
    });
  }

  if (rawPaths.length === 0) return [];

  if (rawPaths.length === 1) {
    rawPaths[0].role = 'bidirectional';
    return rawPaths;
  }

  // Multiple open vents: assign intake vs exhaust so kids see the classic cross-vent flow path!
  // Doors (especially Front Door) or lowest-hop openings act as fresh-air INTAKE;
  // higher-hop vents or windows act as hot-smoke EXHAUST pulling smoke across rooms.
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
      if (p.hops === minHops) {
        p.role = 'intake';
      } else {
        p.role = 'exhaust';
      }
    } else {
      // Equal hops: first vent (preferring door) is intake, others exhaust
      p.role = i === 0 ? 'intake' : 'exhaust';
    }
  }

  return rawPaths;
}

/**
 * Classifies a room's safety status for badges and floor tinting.
 */
export function getRoomStatus(roomState) {
  if (roomState.temp >= 300 || roomState.smoke >= 65) {
    return { level: 'danger', label: 'DANGER' };
  }
  if (roomState.temp >= 130 || roomState.smoke >= 20) {
    return { level: 'caution', label: roomState.smoke >= 20 ? 'SMOKE' : 'HOT' };
  }
  return { level: 'safe', label: 'SAFE' };
}

/**
 * Advances the simulation deterministically by dt seconds (typical step: 0.1s to 0.25s).
 * Mutates and returns state for high performance, keeping math pure wrt inputs.
 */
export function stepSimulation(state, dtSeconds) {
  const dt = clamp(dtSeconds, 0.01, 0.5);
  state.elapsed += dt;

  // 1. Recompute active flow paths & reachable connectivity from fire room
  const flowPaths = computeFlowPaths(state);
  state.flowPaths = flowPaths;
  const hasExteriorVent = flowPaths.length > 0;
  state.ventedToOutside = hasExteriorVent;

  // Identify rooms that lie along an active exhaust / bidirectional flow path
  const flowBoostRooms = new Set();
  let hasCrossFlow = false;
  for (const fp of flowPaths) {
    if (fp.role === 'exhaust') hasCrossFlow = true;
    for (const rId of fp.rooms) {
      if (rId !== state.fireRoom && (fp.role === 'exhaust' || fp.role === 'bidirectional')) {
        flowBoostRooms.add(rId);
      }
    }
  }

  // Count how many indoor rooms are connected via open interior doors to fireRoom
  const reachableRooms = new Set([state.fireRoom]);
  const bfsQ = [state.fireRoom];
  while (bfsQ.length > 0) {
    const cur = bfsQ.shift();
    for (const { neighbor } of getAdjacentOpenEdges(state.openings, cur)) {
      if (neighbor !== 'outside' && !reachableRooms.has(neighbor)) {
        reachableRooms.add(neighbor);
        bfsQ.push(neighbor);
      }
    }
  }

  // 2. Snapshot current room values so transfers are symmetric and order-independent
  const prev = {};
  for (const id of ROOM_IDS) {
    prev[id] = { ...state.rooms[id] };
  }

  const next = {};
  for (const id of ROOM_IDS) {
    next[id] = { ...prev[id] };
  }

  // 3. Fire origin combustion & oxygen dynamics (Fire Triangle / Smother Cup)
  const fireId = state.fireRoom;
  if (fireId && prev[fireId]) {
    const fPrev = prev[fireId];
    const fNext = next[fireId];

    // Oxygen consumption by fire
    let o2BurnRate = 5.4 * (0.28 + 0.72 * fPrev.fireIntensity);
    if (hasExteriorVent) {
      // Fresh outdoor air feeds the fire! Stronger with cross-flow intake+exhaust
      const o2Supply = hasCrossFlow ? 14.0 : 9.5;
      fNext.oxygen += (o2Supply - o2BurnRate * 0.45) * dt;
    } else if (reachableRooms.size > 1) {
      // Connected interior rooms act as a larger enclosed air volume (depletes slowly)
      const volumeFactor = 1 / (0.65 + 0.6 * reachableRooms.size);
      fNext.oxygen -= o2BurnRate * volumeFactor * dt;
    } else {
      // Completely sealed fire room! Classic Smother Cup demo: rapid O2 drop
      fNext.oxygen -= o2BurnRate * 1.15 * dt;
    }
    fNext.oxygen = clamp(fNext.oxygen, 15, 100);

    // Fire intensity tracks oxygen availability
    // Above 50% O2 -> roars toward full intensity (boosted by exterior flow path)
    // Below 42% O2 -> throttles down / smothers
    let targetIntensity;
    if (fNext.oxygen <= 22) {
      targetIntensity = 0.08;
    } else if (fNext.oxygen < 48) {
      targetIntensity = 0.12 + ((fNext.oxygen - 22) / 26) * 0.62;
    } else {
      targetIntensity = hasCrossFlow ? 1.0 : hasExteriorVent ? 0.96 : 0.88;
    }

    const rampRate = targetIntensity > fPrev.fireIntensity ? 0.24 : 0.32;
    fNext.fireIntensity += (targetIntensity - fPrev.fireIntensity) * clamp(rampRate * dt * 2.4, 0, 1);
    fNext.fireIntensity = clamp(fNext.fireIntensity, 0.05, 1.0);

    state.oxygenStarved = !hasExteriorVent && fNext.oxygen < 42;

    // Heat generation toward ceiling based on intensity and ventilation
    const maxFireTemp = hasCrossFlow
      ? 1180
      : hasExteriorVent
        ? 1120
        : reachableRooms.size > 1
          ? 1040
          : 560; // sealed room peaks lower before oxygen starves

    const targetFireTemp = AMBIENT.temp + (maxFireTemp - AMBIENT.temp) * fNext.fireIntensity;
    const heatRate = targetFireTemp > fPrev.temp ? 0.145 : 0.045;
    fNext.temp += (targetFireTemp - fPrev.temp) * heatRate * dt;

    // Smoke generation in fire room
    const smokeGen = (16 + 26 * fNext.fireIntensity) * dt;
    fNext.smoke = clamp(fNext.smoke + smokeGen, 0, 100);
  }

  // 4. Pairwise edge transfers (interior doors & exterior openings)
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
      const dO2 = aP.oxygen - bP.oxygen;

      if (isOpen) {
        // Check if this open door lies on an active exhaust flow path!
        const onBoostPath =
          flowPaths.some(
            (fp) =>
              (fp.role === 'exhaust' || fp.role === 'bidirectional') &&
              fp.edgeIds.includes(edgeId)
          );

        const kTemp = onBoostPath ? 0.29 : 0.175;
        const kSmoke = onBoostPath ? 0.38 : 0.24;
        const kO2 = onBoostPath ? 0.34 : 0.22;

        // Asymmetric push when on an active flow path from fire -> vent
        const tempTransfer = dTemp * kTemp * dt;
        const smokeTransfer = dSmoke * kSmoke * dt;
        const o2Transfer = dO2 * kO2 * dt;

        // Don't cool the active fire room too aggressively when pushing heat outward
        next[aId].temp -= aId === fireId ? tempTransfer * 0.18 : tempTransfer * 0.55;
        next[bId].temp += bId === fireId ? tempTransfer * 0.18 : tempTransfer * 0.85;

        // Symmetric when neither is fire room; directional push from hotter/smokier room
        if (aId !== fireId && bId !== fireId) {
          next[aId].temp = prev[aId].temp + (next[aId].temp - prev[aId].temp) - dTemp * kTemp * 0.15 * dt;
        }

        // Clean, intuitive smoke push from higher smoke to lower smoke
        if (dSmoke > 0) {
          next[bId].smoke += smokeTransfer * (onBoostPath ? 1.25 : 1.0);
          if (aId !== fireId) next[aId].smoke -= smokeTransfer * 0.25;
        } else if (dSmoke < 0) {
          next[aId].smoke += -smokeTransfer * (onBoostPath ? 1.25 : 1.0);
          if (bId !== fireId) next[bId].smoke -= -smokeTransfer * 0.25;
        }

        next[aId].oxygen -= o2Transfer * 0.5;
        next[bId].oxygen += o2Transfer * 0.5;
      } else {
        // CLOSED DOOR SHIELD ("Close Before You Doze" — UL FSRI ~100°F vs 1,000°F)
        // Tiny thermal conduction through closed door, heavily throttled
        const kTempClosed = 0.0042;
        const tLeak = dTemp * kTempClosed * dt;
        if (dTemp > 0) {
          next[bId].temp += tLeak;
        } else {
          next[aId].temp += -tLeak;
        }

        // Closed-door smoke: 0% by default (KidzMash clarity), or capped 2-5% wispy leak if toggled
        if (state.realisticLeak) {
          const maxLeakSmoke = 4.5;
          if (dSmoke > 15 && bP.smoke < maxLeakSmoke) {
            next[bId].smoke = Math.min(maxLeakSmoke, next[bId].smoke + 0.16 * dt);
          } else if (dSmoke < -15 && aP.smoke < maxLeakSmoke) {
            next[aId].smoke = Math.min(maxLeakSmoke, next[aId].smoke + 0.16 * dt);
          }
        }
      }
    } else if (isOpen) {
      // Open exterior door or window!
      const rId = edge.from;
      const rP = prev[rId];
      const isFlowExhaustRoom = flowBoostRooms.has(rId);

      if (rId === fireId) {
        // Fresh air feeds O2 into fire room; small amount of smoke vents out
        next[rId].oxygen += (AMBIENT.oxygen - rP.oxygen) * 0.25 * dt;
        next[rId].smoke -= rP.smoke * 0.03 * dt;
      } else if (isFlowExhaustRoom) {
        // Flow Path Trap! While connected to fire room via open door, hot smoke is being
        // sucked THROUGH this room toward this open window, so smoke & heat stay elevated!
        next[rId].oxygen += (AMBIENT.oxygen - rP.oxygen) * 0.08 * dt;
        next[rId].smoke -= rP.smoke * 0.04 * dt;
        next[rId].temp -= (rP.temp - AMBIENT.temp) * 0.025 * dt;
      } else {
        // Isolated room (door CLOSED to fire!) with an open window:
        // Fresh cool outdoor air rapidly clears smoke and cools the room!
        next[rId].oxygen += (AMBIENT.oxygen - rP.oxygen) * 0.45 * dt;
        next[rId].smoke -= rP.smoke * 0.32 * dt;
        next[rId].temp -= (rP.temp - AMBIENT.temp) * 0.22 * dt;
      }
    }
  }

  // 5. Passive ambient cooling / wall losses & clamping
  for (const id of ROOM_IDS) {
    const isConnectedToFire = reachableRooms.has(id);
    // Closed non-fire rooms dissipate tiny leaked heat so they plateau around ~95-115°F
    const passiveCool = id === fireId ? 0.004 : isConnectedToFire ? 0.012 : 0.032;
    next[id].temp -= (next[id].temp - AMBIENT.temp) * passiveCool * dt;

    // Gentle smoke settling when cut off from fire
    if (id !== fireId && !isConnectedToFire && !state.realisticLeak) {
      next[id].smoke -= next[id].smoke * 0.03 * dt;
    }

    // Clamp closed-door non-fire rooms cleanly when completely isolated so UL FSRI message holds
    if (id !== fireId && !isConnectedToFire) {
      next[id].temp = Math.min(next[id].temp, 118);
    }

    next[id].temp = clamp(next[id].temp, AMBIENT.temp, 1200);
    next[id].smoke = clamp(next[id].smoke, 0, 100);
    next[id].oxygen = clamp(next[id].oxygen, 15, 100);
    if (id !== fireId) {
      next[id].fireIntensity = 0;
    }
  }

  state.rooms = next;

  // Auto-trigger "Stay Low" visual cue for the player if smoke enters their room
  if (!state.playerEscaped && state.playerRoom && state.rooms[state.playerRoom]) {
    const pRoom = state.rooms[state.playerRoom];
    if (pRoom.smoke >= 12) {
      state.playerStayLow = true;
    }
  }

  return state;
}

/**
 * Evaluates the "Feel Door (Back of Hand)" action in Escape Challenge mode.
 */
export function evaluateFeelDoor(state) {
  if (state.playerEscaped) {
    return {
      tone: 'safe',
      hot: false,
      text: 'You are already safe outside at the Family Meeting Spot!',
    };
  }

  const roomMeta = ROOMS[state.playerRoom];
  const doorId = roomMeta.primaryDoor;
  const door = OPENINGS[doorId];
  const isOpen = state.openings[doorId];

  // Determine the room on the other side of the player's primary door
  const otherSide = door.from === state.playerRoom ? door.to : door.from;

  if (otherSide === 'outside') {
    const playerRoomState = state.rooms[state.playerRoom];
    if (playerRoomState.temp >= 200 || playerRoomState.smoke >= 40) {
      return {
        tone: 'safe',
        hot: false,
        text: '❄️ The Front Door leads straight outside! Stay low and get out to the Meeting Spot!',
      };
    }
    return {
      tone: 'safe',
      hot: false,
      text: '❄️ Front Door feels COOL — fresh air is right outside!',
    };
  }

  const adjState = state.rooms[otherSide];
  const isHotOrSmoky = adjState.temp >= 130 || adjState.smoke >= 25 || state.fireRoom === otherSide;

  state.doorChecked = true;
  state.lastDoorCheckHot = isHotOrSmoky;
  state.playerStayLow = true;

  if (isOpen) {
    if (isHotOrSmoky) {
      return {
        tone: 'danger',
        hot: true,
        text: `🔥 The ${door.label} is OPEN and ${ROOMS[otherSide].shortName} is ${Math.round(adjState.temp)}°F! Close that door FAST!`,
      };
    }
    return {
      tone: 'safe',
      hot: false,
      text: `❄️ ${ROOMS[otherSide].shortName} is clear (${Math.round(adjState.temp)}°F). Stay low and head for the exit!`,
    };
  }

  if (isHotOrSmoky) {
    return {
      tone: 'danger',
      hot: true,
      text: `🔥 HOT DOOR! Back of hand felt heat (${Math.round(adjState.temp)}°F outside). Do NOT open — use your second way out!`,
    };
  }

  return {
    tone: 'safe',
    hot: false,
    text: `❄️ COOL DOOR (${Math.round(adjState.temp)}°F in ${ROOMS[otherSide].shortName}). Open the door, stay low, and move to the hallway!`,
  };
}

/**
 * Evaluates moving from a side room (Bedroom A, Bedroom B, or Kitchen) through its
 * open interior door into Living Room / Hallway so the player can escape out the Front Door.
 * Blocks entry if the hallway is dangerously hot or smoky.
 */
export function evaluateMoveToHallway(state) {
  if (state.playerEscaped) {
    return {
      tone: 'safe',
      moved: false,
      blocked: false,
      text: 'You are already safe outside at the Family Meeting Spot!',
    };
  }

  if (state.playerRoom === 'living') {
    return {
      tone: 'info',
      moved: false,
      blocked: false,
      text: 'You are already in Living Room / Hall — head out the Front Door to the Meeting Spot!',
    };
  }

  const roomMeta = ROOMS[state.playerRoom];
  const doorId = roomMeta.primaryDoor;
  const door = OPENINGS[doorId];

  if (!state.openings[doorId]) {
    return {
      tone: 'warn',
      moved: false,
      blocked: true,
      text: `🚪 ${door.label} is closed! Feel the door first, then open it to enter the hallway.`,
    };
  }

  const hallState = state.rooms.living;
  const hallDangerous =
    hallState.temp >= 200 ||
    hallState.smoke >= 45 ||
    (state.fireRoom === 'living' && (hallState.temp >= 130 || hallState.smoke >= 25));

  if (hallDangerous) {
    return {
      tone: 'danger',
      moved: false,
      blocked: true,
      text: `🚫 TOO DANGEROUS! Living / Hall is ${Math.round(hallState.temp)}°F with ${Math.round(hallState.smoke)}% smoke — shut your door and use your Window!`,
    };
  }

  // Safe to enter hallway!
  if (!state.playerOriginRoom) {
    state.playerOriginRoom = state.playerRoom;
  }
  state.playerMovedThroughDoor = doorId;
  state.playerRoom = 'living';
  state.playerStayLow = true;

  return {
    tone: 'safe',
    moved: true,
    blocked: false,
    text: `🏃 Stay low! You moved into Living / Hall (${Math.round(hallState.temp)}°F) — now exit out the Front Door to the Meeting Spot!`,
  };
}

/**
 * Evaluates toggling the player's primary door in Escape Challenge mode.
 */
export function evaluateTogglePlayerDoor(state) {
  if (state.playerEscaped) {
    return {
      tone: 'safe',
      action: 'none',
      text: 'You are already safe outside! Hit Reset to play another round.',
    };
  }

  const roomMeta = ROOMS[state.playerRoom];
  const doorId = roomMeta.primaryDoor;
  const door = OPENINGS[doorId];
  const otherSide = door.from === state.playerRoom ? door.to : door.from;
  const currentlyOpen = state.openings[doorId];
  const newOpen = !currentlyOpen;
  state.openings[doorId] = newOpen;
  state.flowPaths = computeFlowPaths(state);
  state.ventedToOutside = state.flowPaths.length > 0;

  const myTemp = Math.round(state.rooms[state.playerRoom].temp);
  const otherHot =
    otherSide !== 'outside' &&
    (state.rooms[otherSide].temp >= 130 || state.rooms[otherSide].smoke >= 25 || state.fireRoom === otherSide);

  if (!newOpen) {
    // Player CLOSED the door
    if (otherHot) {
      return {
        tone: 'safe',
        action: 'closed_shield',
        text: `🛡️ NICE! You shut the ${door.label} and stayed at ${myTemp}°F — your door shield worked!`,
      };
    }
    return {
      tone: 'info',
      action: 'closed',
      text: `🚪 ${door.label} closed! Keeping doors shut slows smoke and heat.`,
    };
  }

  // Player OPENED the door
  if (otherSide === 'outside') {
    return {
      tone: 'safe',
      action: 'opened_exit',
      text: '🚪 Front Door is OPEN! Click "Exit Front Door" to get outside to the Meeting Spot!',
    };
  }

  if (otherHot) {
    return {
      tone: 'danger',
      action: 'opened_hot',
      text: `⚠️ WHOA! That door was hot — opening it let smoke and ${Math.round(state.rooms[otherSide].temp)}°F heat rush in! Slam it shut!`,
    };
  }

  return {
    tone: 'safe',
    action: 'opened_cool',
    text: `🚪 ${door.label} opened! ${ROOMS[otherSide].shortName} is clear — click "Move to Hallway" to head for the Front Door!`,
  };
}

/**
 * Evaluates using the window / exit in Escape Challenge mode.
 */
export function evaluateEscapeExit(state) {
  if (state.playerEscaped) {
    return {
      tone: 'safe',
      escaped: true,
      text: '🎉 Already safe at the Family Meeting Spot!',
    };
  }

  const roomMeta = ROOMS[state.playerRoom];
  const primaryDoorId = roomMeta.primaryDoor;
  const primaryDoor = OPENINGS[primaryDoorId];
  const myRoomState = state.rooms[state.playerRoom];
  const myTemp = Math.round(myRoomState.temp);

  state.playerStayLow = true;

  // In Living Room: escape out Front Door (or Living Window if Living Room itself is extreme heat)
  if (state.playerRoom === 'living') {
    if (state.fireRoom === 'living' && myRoomState.temp >= 400) {
      state.openings.win_living = true;
      state.playerEscapeMethod = 'window';
      state.playerEscaped = true;
      state.flowPaths = computeFlowPaths(state);
      return {
        tone: 'safe',
        escaped: true,
        text: '🎉 SAFE AT THE MEETING SPOT! You stayed low and used the Living Room Window to get outside fast!',
      };
    }

    state.openings.door_front = true;
    state.playerEscapeMethod = 'front_door';
    state.playerEscaped = true;
    state.flowPaths = computeFlowPaths(state);
    return {
      tone: 'safe',
      escaped: true,
      text: state.playerMovedThroughDoor
        ? '🎉 SAFE AT THE MEETING SPOT! You felt the door, saw the hallway was clear, stayed low, and escaped out the Front Door!'
        : '🎉 SAFE AT THE MEETING SPOT! You stayed low and got out the Front Door fast — never go back inside!',
    };
  }

  // In Bedroom A, Bedroom B, or Kitchen -> open the room's escape window!
  const ventId = roomMeta.escapeVent;
  state.openings[ventId] = true;
  state.playerEscaped = true;
  state.playerEscapeMethod = 'window';
  state.flowPaths = computeFlowPaths(state);
  state.ventedToOutside = state.flowPaths.length > 0;

  const doorWasOpen = Boolean(state.openings[primaryDoorId]);
  const otherSide = primaryDoor.from === state.playerRoom ? primaryDoor.to : primaryDoor.from;
  const otherHot =
    otherSide !== 'outside' &&
    (state.rooms[otherSide].temp >= 130 || state.rooms[otherSide].smoke >= 25 || state.fireRoom === otherSide);

  if (doorWasOpen && otherHot) {
    return {
      tone: 'warn',
      escaped: true,
      text: `🏃 You escaped out the ${OPENINGS[ventId].label} to the Meeting Spot! Pro tip: close your bedroom door first so smoke doesn’t chase you!`,
    };
  }

  return {
    tone: 'safe',
    escaped: true,
    text: `🎉 SAFE AT THE MEETING SPOT! Your closed door kept you at ${myTemp}°F while you stayed low and used your second way out!`,
  };
}
