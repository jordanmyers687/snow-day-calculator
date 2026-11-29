import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seasonalMidpoint, extractWindow } from '../js/score.js';

const near = (a, b, tol = 0.01) =>
  assert.ok(Math.abs(a - b) < tol, `expected ${a} to be within ${tol} of ${b}`);

test('midpoint rises with seasonal snowfall', () => {
  near(seasonalMidpoint({ avgSeasonalSnowIn: 8, population: 50_000 }), 2.36);
  near(seasonalMidpoint({ avgSeasonalSnowIn: 61, population: 50_000 }), 6.07);
});

test('small towns close easier, big cities harder', () => {
  near(seasonalMidpoint({ avgSeasonalSnowIn: 90, population: 5_000 }), 7.5);
  near(seasonalMidpoint({ avgSeasonalSnowIn: 20, population: 4_000_000 }), 4.0);
});

test('missing population applies no shift', () => {
  assert.equal(
    seasonalMidpoint({ avgSeasonalSnowIn: 30, population: null }),
    seasonalMidpoint({ avgSeasonalSnowIn: 30, population: 50_000 })
  );
});

test('midpoint is capped at both ends', () => {
  assert.equal(seasonalMidpoint({ avgSeasonalSnowIn: 400, population: 4_000_000 }), 10.8);
  assert.ok(seasonalMidpoint({ avgSeasonalSnowIn: 0, population: 1_000 }) >= 1.2);
});

// ---------------------------------------------------------------- extractWindow

const shiftDay = (iso, days) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/** Two full days of flat, boring weather, with specific hours overridden. */
function buildHourly(targetDate, overrides = {}) {
  const time = [];
  for (const day of [shiftDay(targetDate, -1), targetDate]) {
    for (let h = 0; h < 24; h++) time.push(`${day}T${String(h).padStart(2, '0')}:00`);
  }
  const hourly = {
    time,
    snowfall: Array(time.length).fill(0),
    weather_code: Array(time.length).fill(0),
    apparent_temperature: Array(time.length).fill(30),
    wind_gusts_10m: Array(time.length).fill(5),
  };
  for (const [field, hours] of Object.entries(overrides)) {
    for (const [stamp, value] of Object.entries(hours)) {
      const i = time.indexOf(stamp);
      assert.notEqual(i, -1, `fixture has no hour ${stamp}`);
      hourly[field][i] = value;
    }
  }
  return hourly;
}

const TARGET = '2026-12-01';

test('sums snowfall only inside the 6pm-10am window', () => {
  const hourly = buildHourly(TARGET, {
    snowfall: { '2026-11-30T20:00': 1, '2026-12-01T03:00': 2, '2026-12-01T14:00': 5 },
  });
  near(extractWindow(hourly, TARGET).snowIn, 3);
});

test('snowfall before 6pm the previous evening is outside the window', () => {
  const hourly = buildHourly(TARGET, { snowfall: { '2026-11-30T09:00': 8 } });
  near(extractWindow(hourly, TARGET).snowIn, 0);
});

test('nulls in hourly arrays are treated as zero, never NaN', () => {
  const hourly = buildHourly(TARGET, {
    snowfall: { '2026-11-30T19:00': null, '2026-11-30T20:00': 1, '2026-11-30T21:00': null },
    wind_gusts_10m: { '2026-12-01T02:00': null },
    apparent_temperature: { '2026-12-01T07:00': null },
  });
  const w = extractWindow(hourly, TARGET);
  assert.ok(Number.isFinite(w.snowIn), 'snowIn must be finite');
  assert.ok(Number.isFinite(w.maxGustMph), 'maxGustMph must be finite');
  assert.ok(Number.isFinite(w.minMorningApparentF), 'minMorningApparentF must be finite');
  near(w.snowIn, 1);
});

test('counts freezing rain hours from weather codes 56, 57, 66 and 67', () => {
  const hourly = buildHourly(TARGET, {
    weather_code: {
      '2026-11-30T23:00': 56,
      '2026-12-01T01:00': 66,
      '2026-12-01T02:00': 67,
      '2026-12-01T15:00': 57, // outside the window, must not count
      '2026-12-01T04:00': 71, // plain snow, must not count
    },
  });
  assert.equal(extractWindow(hourly, TARGET).freezingRainHours, 3);
});

test('lateFraction is high when the storm lands in the afternoon', () => {
  const hourly = buildHourly(TARGET, {
    snowfall: { '2026-12-01T08:00': 0.5, '2026-12-01T13:00': 6 },
  });
  assert.ok(extractWindow(hourly, TARGET).lateFraction > 0.6);
});

test('lateFraction is zero when there is no snow anywhere', () => {
  assert.equal(extractWindow(buildHourly(TARGET), TARGET).lateFraction, 0);
});

test('minMorningApparentF covers only 6am to 9am on the target day', () => {
  const hourly = buildHourly(TARGET, {
    apparent_temperature: { '2026-12-01T07:00': -5, '2026-12-01T12:00': -40, '2026-11-30T23:00': -60 },
  });
  assert.equal(extractWindow(hourly, TARGET).minMorningApparentF, -5);
});

test('reports the last snowy hour and the heaviest stretch', () => {
  const hourly = buildHourly(TARGET, {
    snowfall: {
      '2026-11-30T19:00': 0.2,
      '2026-12-01T01:00': 1.5,
      '2026-12-01T02:00': 1.8,
      '2026-12-01T03:00': 1.2,
    },
  });
  const w = extractWindow(hourly, TARGET);
  assert.equal(w.lastSnowHour, 3);
  assert.equal(w.peakStartHour, 1);
  assert.equal(w.peakEndHour, 3);
});

test('a snowless window reports no peak and no last snow hour', () => {
  const w = extractWindow(buildHourly(TARGET), TARGET);
  assert.equal(w.lastSnowHour, null);
  assert.equal(w.peakStartHour, null);
});
