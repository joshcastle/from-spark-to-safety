import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createTrainingState,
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

test('Preset 1 (Transitional Attack, Straight Stream) cools both fire room and adjacent victim bedroom', () => {
  const withWater = createTrainingState('transitional_straight');
  const noWater = createTrainingState('transitional_straight');
  const startKitchen = withWater.rooms.kitchen.temp;
  const startBedA = withWater.rooms.bedroomA.temp;

  withWater.waterFlowing = true;
  advance(withWater, 6);
  advance(noWater, 6);

  assert.ok(withWater.rooms.kitchen.temp < startKitchen - 450, `Expected rapid fire room knockdown, got ${withWater.rooms.kitchen.temp}`);
  assert.ok(withWater.rooms.bedroomA.temp < startBedA - 50, `Expected exterior water to cool Bedroom A too, got ${withWater.rooms.bedroomA.temp}`);
  assert.ok(withWater.rooms.bedroomA.temp < noWater.rooms.bedroomA.temp - 100, 'Transitional attack should dramatically lower adjacent victim room temp vs no water');
  assert.ok(withWater.totalGallons > 15, `Expected gallons tracked, got ${withWater.totalGallons}`);
  assert.ok(withWater.rooms.kitchen.steam > 5, 'Expected steam conversion when hitting superheated fire room');
  assert.notEqual(getVictimTenability(withWater).level, 'danger', 'Victim room should not reach critical danger under transitional attack');
});

test('Preset 2 (Straight vs. Fog Stream): Fog produces higher steam disruption into open adjacent rooms', () => {
  const straightState = createTrainingState('fog_vs_straight');
  straightState.streamPattern = 'straight';
  straightState.waterFlowing = true;

  const fogState = createTrainingState('fog_vs_straight');
  fogState.streamPattern = 'fog';
  fogState.waterFlowing = true;

  advance(straightState, 4);
  advance(fogState, 4);

  assert.ok(
    fogState.rooms.kitchen.steam > straightState.rooms.kitchen.steam * 1.3,
    `Expected heavier fog steam (${fogState.rooms.kitchen.steam}) than straight (${straightState.rooms.kitchen.steam})`
  );
  assert.ok(
    fogState.rooms.living.steam > straightState.rooms.living.steam * 1.5,
    `Expected fog steam push into Living Room (${fogState.rooms.living.steam}) > straight (${straightState.rooms.living.steam})`
  );
  assert.ok(
    straightState.rooms.kitchen.fuelHeat < fogState.rooms.kitchen.fuelHeat,
    'Straight stream should penetrate deeper for faster fuel knockdown'
  );
});

test('Preset 3 (Vent-Before-Water Trap): Venting without water drives Ventilation-Induced Flashover (>=1,100°F)', () => {
  const state = createTrainingState('vent_flashover');
  // Vent Side A Front Door + Side B Living Window WITHOUT applying water!
  state.openings.door_front = true;
  state.openings.win_living = true;
  state.waterFlowing = false;

  advance(state, 12);
  assert.ok(state.rooms.living.temp >= 1100, `Expected flashover >=1100°F, got ${state.rooms.living.temp}`);
  assert.equal(state.flashoverActive, true);
});

test('Preset 4 (Interior & Door Control): Door Control chokes intake airflow and reduces fire intensity/temp', () => {
  const openEntry = createTrainingState('interior_door_control');
  openEntry.doorControl = false;
  openEntry.openings.win_kitchen = false; // isolate Side A Entry intake effect

  const controlled = createTrainingState('interior_door_control');
  controlled.doorControl = true;
  controlled.openings.win_kitchen = false;

  advance(openEntry, 12);
  advance(controlled, 12);

  assert.ok(
    controlled.rooms.kitchen.temp < openEntry.rooms.kitchen.temp - 80,
    `Expected Door Control (${controlled.rooms.kitchen.temp}°F) to keep fire cooler than uncontrolled entry (${openEntry.rooms.kitchen.temp}°F)`
  );

  // Verify interior Straight Stream reaches Kitchen directly through open Kitchen door!
  assert.equal(updateWaterReach(controlled), 'direct');
  assert.equal(controlled.waterTargetRoom, 'kitchen');
});

test('Preset 5 (Re-Flash & GPM Drill): 250 GPM extinguishes faster than 125 GPM, and early shutoff triggers re-flash', () => {
  // 1. Early shutoff -> RE-FLASH!
  const reflashState = createTrainingState('reflash_overhaul');
  reflashState.gpm = 125;
  reflashState.waterFlowing = true;
  advance(reflashState, 3.5); // drops gas temp fast, but fuelHeat is still high!
  assert.ok(reflashState.rooms.living.fuelHeat > 35, `Fuel should still be hot: ${reflashState.rooms.living.fuelHeat}`);

  reflashState.waterFlowing = false;
  const tempAtShutoff = reflashState.rooms.living.temp;
  let sawReflash = false;
  for (let i = 0; i < 64; i++) {
    stepTrainingSimulation(reflashState, 0.125);
    if (reflashState.reflashAlert) sawReflash = true;
  }
  assert.equal(sawReflash, true, 'Stopping water early should trigger reflashAlert');
  assert.ok(reflashState.rooms.living.temp > tempAtShutoff + 120, 'Temp should rebound sharply on re-flash');

  // 2. 250 GPM vs 125 GPM knockdown speed & full extinguishment
  const lowGpm = createTrainingState('reflash_overhaul');
  lowGpm.gpm = 125;
  lowGpm.waterFlowing = true;

  const highGpm = createTrainingState('reflash_overhaul');
  highGpm.gpm = 250;
  highGpm.waterFlowing = true;

  advance(lowGpm, 6);
  advance(highGpm, 6);

  assert.ok(highGpm.rooms.living.fuelHeat < lowGpm.rooms.living.fuelHeat - 25, '250 GPM should knock down fuel much faster than 125 GPM');
  assert.equal(highGpm.extinguished, true, '250 GPM sustained attack should achieve full extinguishment');
});

test('Blocked exterior stream when window is closed prevents water delivery', () => {
  const state = createTrainingState('transitional_straight');
  state.openings.win_kitchen = false;
  assert.equal(updateWaterReach(state), 'blocked');
});
