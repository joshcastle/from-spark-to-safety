import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeFlowPaths,
  createInitialState,
  evaluateEscapeExit,
  evaluateFeelDoor,
  evaluateMoveToHallway,
  evaluateTogglePlayerDoor,
  getRoomStatus,
  stepSimulation,
} from '../src/js/physics.js';

function advanceSeconds(state, totalSeconds, dt = 0.125) {
  const steps = Math.round(totalSeconds / dt);
  for (let i = 0; i < steps; i++) {
    stepSimulation(state, dt);
  }
  return state;
}

test('Preset 1 (Nighttime Fire, Doors Open) rapidly spreads heat and smoke into Bedroom A', () => {
  const state = createInitialState('nighttime_open');
  advanceSeconds(state, 25);

  assert.ok(state.rooms.kitchen.temp > 750, `Expected hot kitchen, got ${state.rooms.kitchen.temp}`);
  assert.ok(state.rooms.living.temp > 400, `Expected hot living room, got ${state.rooms.living.temp}`);
  assert.ok(state.rooms.bedroomA.temp > 250, `Expected dangerous Bedroom A, got ${state.rooms.bedroomA.temp}`);
  assert.ok(state.rooms.bedroomA.smoke > 60, `Expected heavy Bedroom A smoke, got ${state.rooms.bedroomA.smoke}`);
  assert.equal(getRoomStatus(state.rooms.bedroomA).level, 'danger');
});

test('Preset 2 (Close Before You Doze!) keeps Bedroom A cool and 0% smoke in KidzMash clarity mode', () => {
  const state = createInitialState('close_before_doze');
  assert.equal(state.realisticLeak, false);
  advanceSeconds(state, 30);

  assert.ok(state.rooms.kitchen.temp > 800, `Expected roaring kitchen fire, got ${state.rooms.kitchen.temp}`);
  assert.ok(state.rooms.bedroomB.temp > 280, `Expected open Bedroom B to get dangerous, got ${state.rooms.bedroomB.temp}`);
  assert.ok(
    state.rooms.bedroomA.temp >= 75 && state.rooms.bedroomA.temp <= 120,
    `Expected closed Bedroom A ~90-120°F, got ${state.rooms.bedroomA.temp}`
  );
  assert.equal(state.rooms.bedroomA.smoke, 0, 'Closed door should block 100% smoke by default');
  assert.equal(getRoomStatus(state.rooms.bedroomA).level, 'safe');
});

test('Realistic leak toggle allows capped 2-5% wispy smoke leak behind closed doors', () => {
  const state = createInitialState('close_before_doze');
  state.realisticLeak = true;
  advanceSeconds(state, 35);

  assert.ok(
    state.rooms.bedroomA.smoke >= 2 && state.rooms.bedroomA.smoke <= 5,
    `Expected 2-5% wispy smoke leak, got ${state.rooms.bedroomA.smoke}`
  );
  assert.equal(getRoomStatus(state.rooms.bedroomA).level, 'safe');
});

test('Preset 3 (Flow Path Trap) creates intake->exhaust flow path pulling smoke straight through Bedroom A', () => {
  const state = createInitialState('flow_path_trap');
  const paths = computeFlowPaths(state);

  assert.equal(paths.length, 2, 'Should find Front Door intake and Bedroom A Window exhaust');
  const intake = paths.find((p) => p.ventId === 'door_front');
  const exhaust = paths.find((p) => p.ventId === 'win_bedA');
  assert.equal(intake?.role, 'intake');
  assert.equal(exhaust?.role, 'exhaust');
  assert.deepEqual(exhaust?.rooms, ['living', 'bedroomA']);

  advanceSeconds(state, 18);
  assert.ok(state.rooms.living.temp > 900, `Ventilated fire should surge, got ${state.rooms.living.temp}`);
  assert.ok(state.rooms.bedroomA.temp > 420, `Flow path should pull extreme heat into Bed A, got ${state.rooms.bedroomA.temp}`);
  assert.ok(state.rooms.bedroomA.smoke > 80, `Flow path should pull heavy smoke into Bed A, got ${state.rooms.bedroomA.smoke}`);

  // Closing Bedroom A's door mid-sim snaps off the flow path through Bedroom A and lets fresh air clear it!
  const tempBeforeClose = state.rooms.bedroomA.temp;
  const smokeBeforeClose = state.rooms.bedroomA.smoke;
  state.openings.door_bedA = false;
  advanceSeconds(state, 12);

  assert.ok(state.rooms.bedroomA.smoke < smokeBeforeClose * 0.35, 'Fresh window air should clear isolated Bedroom A smoke');
  assert.ok(state.rooms.bedroomA.temp < tempBeforeClose * 0.65, 'Isolated Bedroom A should cool rapidly');
});

test('Smother Cup / Fire Triangle: sealing fire room drops oxygen and smothers fire', () => {
  const state = createInitialState('nighttime_open');
  state.openings.door_kitchen = false;
  state.openings.win_kitchen = false;

  advanceSeconds(state, 22);
  assert.ok(state.rooms.kitchen.oxygen < 35, `Expected low O2 when sealed, got ${state.rooms.kitchen.oxygen}`);
  assert.equal(state.oxygenStarved, true);
  assert.ok(state.rooms.kitchen.temp < 600, `Oxygen-starved fire should stay below 600°F, got ${state.rooms.kitchen.temp}`);
});

test('Preset 4 (Safe Escape Path) Escape Challenge evaluates hot door, shield, and safe window exit', () => {
  const state = createInitialState('safe_escape');
  assert.equal(state.escapeChallenge, true);
  advanceSeconds(state, 15);

  // 1. Feel closed door -> HOT!
  const feelRes = evaluateFeelDoor(state);
  assert.equal(feelRes.hot, true);
  assert.equal(feelRes.tone, 'danger');
  assert.equal(state.playerStayLow, true);

  // 2. Accidentally open hot door -> danger warning; then slam shut -> shield praise!
  const openRes = evaluateTogglePlayerDoor(state);
  assert.equal(openRes.action, 'opened_hot');
  assert.equal(state.openings.door_bedA, true);

  const closeRes = evaluateTogglePlayerDoor(state);
  assert.equal(closeRes.action, 'closed_shield');
  assert.equal(state.openings.door_bedA, false);

  // 3. Escape out second way out (Bedroom A Window) to Meeting Spot
  const exitRes = evaluateEscapeExit(state);
  assert.equal(exitRes.escaped, true);
  assert.equal(exitRes.tone, 'safe');
  assert.equal(state.playerEscaped, true);
  assert.equal(state.openings.win_bedA, true);
});

test('Same-bedroom fire: cool door allows moving to clear hallway and escaping out the Front Door', () => {
  const state = createInitialState('safe_escape');
  state.fireRoom = 'bedroomA';
  state.playerRoom = 'bedroomA';
  state.playerOriginRoom = 'bedroomA';
  state.openings.door_bedA = false;
  state.openings.door_front = false;

  advanceSeconds(state, 6);

  // Moving to hallway while door is closed should be blocked
  const closedMove = evaluateMoveToHallway(state);
  assert.equal(closedMove.moved, false);
  assert.equal(closedMove.blocked, true);

  // Feel door -> Living Room is still cool!
  const feelRes = evaluateFeelDoor(state);
  assert.equal(feelRes.hot, false);
  assert.equal(feelRes.tone, 'safe');

  // Open Bed A Door -> Move to Hallway succeeds!
  const openRes = evaluateTogglePlayerDoor(state);
  assert.equal(openRes.action, 'opened_cool');
  const moveRes = evaluateMoveToHallway(state);
  assert.equal(moveRes.moved, true);
  assert.equal(state.playerRoom, 'living');
  assert.equal(state.playerMovedThroughDoor, 'door_bedA');
  assert.equal(state.playerStayLow, true);

  // Now exit out Front Door to the Family Meeting Spot!
  const exitRes = evaluateEscapeExit(state);
  assert.equal(exitRes.escaped, true);
  assert.equal(state.playerEscaped, true);
  assert.equal(state.playerEscapeMethod, 'front_door');
  assert.equal(state.openings.door_front, true);
});

test('Dangerous hallway blocks Move to Hallway and coaches kids to shut door and use Window', () => {
  const state = createInitialState('safe_escape'); // fire in Living Room
  advanceSeconds(state, 15);

  // Open Bedroom A door into hot/smoky Living Room
  state.openings.door_bedA = true;
  const moveRes = evaluateMoveToHallway(state);

  assert.equal(moveRes.moved, false);
  assert.equal(moveRes.blocked, true);
  assert.equal(moveRes.tone, 'danger');
  assert.equal(state.playerRoom, 'bedroomA');
});
