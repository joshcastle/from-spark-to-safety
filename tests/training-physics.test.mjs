import assert from 'node:assert/strict';
import test from 'node:test';

import { ENGINE_LABEL } from '../src/training/js/config.js';
import {
  createTrainingState,
  getCrewTenability,
  getVictimTenability,
  stepTrainingSimulation,
  updateWaterReach,
} from '../src/training/js/physics.js';

function advance(state, seconds, dt = 0.125) {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    stepTrainingSimulation(state, dt);
  }
  return state;
}

test('Apparatus designation is Engine 51', () => {
  assert.equal(ENGINE_LABEL, 'ENGINE 51');
});

test('Preset 1 (Ignition to Flashover): starts at 70°F ambient and grows naturally through smoke spread to high heat', () => {
  const state = createTrainingState('ignition_growth');
  assert.equal(state.startFromIgnition, true);
  assert.equal(state.rooms.kitchen.temp, 70);
  assert.equal(state.rooms.kitchen.smoke, 0);
  assert.equal(state.rooms.living.temp, 70);
  assert.equal(state.rooms.bedroomA.temp, 70);

  advance(state, 22);
  assert.ok(state.rooms.kitchen.temp > 750, `Expected fire to grow >750°F from 70°F ignition, got ${state.rooms.kitchen.temp}`);
  assert.ok(state.rooms.living.temp > 300, `Expected heat to spread into Living Room, got ${state.rooms.living.temp}`);
  assert.ok(state.rooms.bedroomA.smoke > 45, `Expected smoke to spread into open Bedroom A, got ${state.rooms.bedroomA.smoke}`);
});

test('Start at 70°F (Ignition) override works on any preset for clean Reset from ambient', () => {
  const state = createTrainingState('interior_trans_vs_direct', { startFromIgnition: true });
  assert.equal(state.rooms.kitchen.temp, 70);
  assert.equal(state.rooms.living.temp, 70);
  assert.equal(state.rooms.bedroomB.temp, 70);
});

test('Preset 2 (Exterior Transitional): Straight Stream cools fire room & victim bedroom with SAFE exterior crew', () => {
  const withWater = createTrainingState('transitional_straight');
  const noWater = createTrainingState('transitional_straight');
  const startKitchen = withWater.rooms.kitchen.temp;
  const startBedA = withWater.rooms.bedroomA.temp;

  withWater.waterFlowing = true;
  advance(withWater, 6);
  advance(noWater, 6);

  assert.ok(withWater.rooms.kitchen.temp < startKitchen - 450, `Expected rapid fire room knockdown, got ${withWater.rooms.kitchen.temp}`);
  assert.ok(withWater.rooms.bedroomA.temp < startBedA - 50, `Expected exterior water to cool Bedroom A too, got ${withWater.rooms.bedroomA.temp}`);
  assert.ok(withWater.rooms.bedroomA.temp < noWater.rooms.bedroomA.temp - 100);
  assert.equal(getCrewTenability(withWater).level, 'safe');
  assert.equal(getCrewTenability(withWater).isInterior, false);
  assert.notEqual(getVictimTenability(withWater).level, 'danger');
});

test('Straight vs. Fog Stream: Fog produces higher steam disruption into open adjacent rooms', () => {
  const straightState = createTrainingState('transitional_straight');
  straightState.streamPattern = 'straight';
  straightState.waterFlowing = true;

  const fogState = createTrainingState('transitional_straight');
  fogState.streamPattern = 'fog';
  fogState.waterFlowing = true;

  advance(straightState, 4);
  advance(fogState, 4);

  assert.ok(fogState.rooms.kitchen.steam > straightState.rooms.kitchen.steam * 1.3);
  assert.ok(fogState.rooms.living.steam > straightState.rooms.living.steam * 1.5);
  assert.ok(straightState.rooms.kitchen.fuelHeat < fogState.rooms.kitchen.fuelHeat);
});

test('Preset 3 (Interior Transitional vs Direct): Hallway transitional keeps crew safe & cools fire; premature Direct entry triggers CRITICAL crew tenability', () => {
  // 1. Interior Transitional from non-involved Hallway into Kitchen
  const trans = createTrainingState('interior_trans_vs_direct');
  assert.equal(updateWaterReach(trans), 'interior_transitional');
  assert.equal(trans.crewRoom, 'living');
  assert.equal(getCrewTenability(trans).level, 'safe');

  trans.waterFlowing = true;
  advance(trans, 5);
  assert.ok(trans.rooms.kitchen.temp < 380, `Interior transitional should cool Kitchen fast, got ${trans.rooms.kitchen.temp}`);
  assert.equal(getCrewTenability(trans).level, 'safe', 'Crew staying in uninvolved Hallway should remain SAFE');

  // Now advance Direct AFTER transitional cooling to finish 100% overhaul safely!
  trans.attackPosition = 'int_direct';
  assert.equal(updateWaterReach(trans), 'direct');
  assert.equal(trans.crewRoom, 'kitchen');
  advance(trans, 5);
  assert.equal(trans.extinguished, true, 'Direct advance after transitional should finish 100% extinguishment');

  // 2. Contrast: Advancing Direct into 980°F Kitchen BEFORE cooling -> immediate CRITICAL crew tenability!
  const directUnCooled = createTrainingState('interior_trans_vs_direct');
  directUnCooled.attackPosition = 'int_direct';
  directUnCooled.waterFlowing = false;
  updateWaterReach(directUnCooled);
  assert.equal(directUnCooled.crewRoom, 'kitchen');

  let sawCrewCritical = false;
  for (let i = 0; i < 16; i++) {
    stepTrainingSimulation(directUnCooled, 0.125);
    if (directUnCooled.crewCriticalAlert) sawCrewCritical = true;
  }
  assert.equal(sawCrewCritical, true, 'Entering 980°F fire room without cooling should trigger crewCriticalAlert');
  assert.equal(getCrewTenability(directUnCooled).level, 'danger');
  assert.ok(directUnCooled.crewThermalDose > 25, 'PPE thermal dose should climb rapidly in 980°F fire room');
});

test('Interior Transitional Fog causes steam blowback into crew hallway vs Straight Stream', () => {
  const straightHall = createTrainingState('interior_trans_vs_direct');
  straightHall.streamPattern = 'straight';
  straightHall.waterFlowing = true;

  const fogHall = createTrainingState('interior_trans_vs_direct');
  fogHall.streamPattern = 'fog';
  fogHall.waterFlowing = true;

  advance(straightHall, 3.5);
  advance(fogHall, 3.5);

  assert.ok(
    fogHall.rooms.living.steam > straightHall.rooms.living.steam + 25,
    `Expected fog blowback steam in Hallway (${fogHall.rooms.living.steam}%) >> straight (${straightHall.rooms.living.steam}%)`
  );
});

test('Preset 4 (Vent-Before-Water Trap): Venting without water drives Ventilation-Induced Flashover (>=1,100°F)', () => {
  const state = createTrainingState('vent_flashover');
  state.openings.door_front = true;
  state.openings.win_living = true;
  state.waterFlowing = false;

  advance(state, 12);
  assert.ok(state.rooms.living.temp >= 1100, `Expected flashover >=1100°F, got ${state.rooms.living.temp}`);
  assert.equal(state.flashoverActive, true);
});

test('Door Control chokes Side A Entry intake airflow and reduces fire intensity/temp', () => {
  const openEntry = createTrainingState('interior_trans_vs_direct');
  openEntry.doorControl = false;
  openEntry.openings.win_kitchen = false;

  const controlled = createTrainingState('interior_trans_vs_direct');
  controlled.doorControl = true;
  controlled.openings.win_kitchen = false;

  advance(openEntry, 12);
  advance(controlled, 12);

  assert.ok(
    controlled.rooms.kitchen.temp < openEntry.rooms.kitchen.temp - 80,
    `Expected Door Control (${controlled.rooms.kitchen.temp}°F) cooler than uncontrolled (${openEntry.rooms.kitchen.temp}°F)`
  );
});

test('Preset 5 (Re-Flash & GPM Drill): 250 GPM extinguishes faster than 125 GPM, and early shutoff triggers re-flash', () => {
  const reflashState = createTrainingState('reflash_overhaul');
  reflashState.gpm = 125;
  reflashState.waterFlowing = true;
  advance(reflashState, 3.0);
  assert.ok(reflashState.rooms.living.fuelHeat > 30);

  reflashState.waterFlowing = false;
  const tempAtShutoff = reflashState.rooms.living.temp;
  let sawReflash = false;
  for (let i = 0; i < 64; i++) {
    stepTrainingSimulation(reflashState, 0.125);
    if (reflashState.reflashAlert) sawReflash = true;
  }
  assert.equal(sawReflash, true, 'Stopping water early should trigger reflashAlert');
  assert.ok(reflashState.rooms.living.temp > tempAtShutoff + 120);

  const lowGpm = createTrainingState('reflash_overhaul');
  lowGpm.gpm = 125;
  lowGpm.waterFlowing = true;

  const highGpm = createTrainingState('reflash_overhaul');
  highGpm.gpm = 250;
  highGpm.waterFlowing = true;

  advance(lowGpm, 5);
  advance(highGpm, 5);

  assert.ok(highGpm.rooms.living.fuelHeat < lowGpm.rooms.living.fuelHeat - 25);
  assert.equal(highGpm.extinguished, true);
});
