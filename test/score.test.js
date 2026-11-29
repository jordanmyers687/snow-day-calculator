import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seasonalMidpoint, extractWindow, baseProbability, scoreDay, pickTargetDays, manualWindow, townSlug, slugToQuery, likelyOutOfSchool } from '../js/score.js';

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

// -------------------------------------------------------------- baseProbability

test('zero snow gives exactly zero', () => {
  assert.equal(baseProbability(0, 3.5), 0);
});

test('snow at the midpoint lands near a coin flip', () => {
  const p = baseProbability(3.5, 3.5);
  assert.ok(p > 0.45 && p < 0.52, `midpoint probability was ${p}`);
});

test('a snow-hardened town needs more snow for the same odds', () => {
  assert.ok(baseProbability(4, 7.5) < baseProbability(4, 2.4));
});

test('a foot of snow is near certain and never exceeds 1', () => {
  const p = baseProbability(12, 3.5);
  assert.ok(p > 0.95 && p <= 1, `a foot of snow gave ${p}`);
});

test('the curve rises monotonically', () => {
  let previous = -1;
  for (let snow = 0; snow <= 15; snow += 0.5) {
    const p = baseProbability(snow, 3.5);
    assert.ok(p >= previous, `curve dipped at ${snow}"`);
    previous = p;
  }
});

// --------------------------------------------------------------------- scoreDay

const makeWindow = (over = {}) => ({
  snowIn: 0,
  lateFraction: 0,
  freezingRainHours: 0,
  minMorningApparentF: 30,
  maxGustMph: 5,
  lastSnowHour: null,
  peakStartHour: null,
  peakEndHour: null,
  ...over,
});

test('freezing rain sets a floor even with no snow', () => {
  const { probability } = scoreDay({ window: makeWindow({ freezingRainHours: 1 }), midpointIn: 3.5 });
  assert.ok(probability >= 0.55, `got ${probability}`);
});

test('three hours of freezing rain raises the floor to 0.85', () => {
  const { probability } = scoreDay({ window: makeWindow({ freezingRainHours: 3 }), midpointIn: 3.5 });
  assert.ok(probability >= 0.85, `got ${probability}`);
});

test('a -25F morning wind chill sets a 0.60 floor with no snow', () => {
  const { probability } = scoreDay({
    window: makeWindow({ minMorningApparentF: -25 }),
    midpointIn: 3.5,
  });
  assert.ok(probability >= 0.6, `got ${probability}`);
});

test('an afternoon storm is cut hard', () => {
  const overnight = scoreDay({ window: makeWindow({ snowIn: 4, lateFraction: 0.1 }), midpointIn: 3.5 });
  const afternoon = scoreDay({ window: makeWindow({ snowIn: 4, lateFraction: 0.8 }), midpointIn: 3.5 });
  near(afternoon.probability / overnight.probability, 0.45, 0.02);
});

test('high gusts amplify only when snow is already falling', () => {
  const calm = scoreDay({ window: makeWindow({ snowIn: 0.2, maxGustMph: 5 }), midpointIn: 3.5 });
  const gusty = scoreDay({ window: makeWindow({ snowIn: 0.2, maxGustMph: 40 }), midpointIn: 3.5 });
  assert.equal(gusty.probability, calm.probability);
});

test('high gusts do amplify once there is real snow', () => {
  const calm = scoreDay({ window: makeWindow({ snowIn: 3, maxGustMph: 5 }), midpointIn: 3.5 });
  const gusty = scoreDay({ window: makeWindow({ snowIn: 3, maxGustMph: 40 }), midpointIn: 3.5 });
  near(gusty.probability / calm.probability, 1.15, 0.01);
});

test('a clear forecast floors at 0.01 and still explains itself', () => {
  const { probability, factors } = scoreDay({ window: makeWindow(), midpointIn: 3.5 });
  assert.equal(probability, 0.01);
  assert.ok(factors.length > 0, 'a clear day still needs an explanation');
  assert.equal(factors[0].kind, 'snow');
});

test('probability never exceeds 0.99', () => {
  const { probability } = scoreDay({
    window: makeWindow({ snowIn: 30, freezingRainHours: 5, minMorningApparentF: -40, maxGustMph: 60 }),
    midpointIn: 3.5,
  });
  assert.equal(probability, 0.99);
});

test('every factor carries a kind and non-empty text, and snow leads', () => {
  const { factors } = scoreDay({
    window: makeWindow({ snowIn: 4.2, maxGustMph: 38, peakStartHour: 1, peakEndHour: 6 }),
    midpointIn: 6.07,
    climate: { avgSeasonalSnowIn: 61, placeName: 'Holton' },
  });
  assert.equal(factors[0].kind, 'snow');
  for (const f of factors) {
    assert.ok(f.kind && typeof f.text === 'string' && f.text.length > 0);
    assert.ok(!/NaN|undefined|null/.test(f.text), `bad text: ${f.text}`);
  }
  assert.ok(factors.some((f) => f.kind === 'climate' && f.text.includes('Holton')));
  assert.ok(factors.some((f) => f.kind === 'timing' && /1 AM.*6 AM/.test(f.text)));
});

test('the climate factor is omitted when there is no climate data', () => {
  const { factors } = scoreDay({ window: makeWindow({ snowIn: 4 }), midpointIn: 3.5, climate: null });
  assert.ok(!factors.some((f) => f.kind === 'climate'));
});

// --------------------------------------------------------------- pickTargetDays

test('before 10am on a weekday, today is the target', () => {
  assert.equal(pickTargetDays({ date: '2026-12-01', hour: 7 }, 1)[0], '2026-12-01');
});

test('after 10am, the target rolls to tomorrow', () => {
  assert.equal(pickTargetDays({ date: '2026-12-01', hour: 12 }, 1)[0], '2026-12-02');
});

test('Friday afternoon targets Monday', () => {
  assert.equal(pickTargetDays({ date: '2026-12-04', hour: 15 }, 1)[0], '2026-12-07');
});

test('Saturday targets Monday', () => {
  assert.equal(pickTargetDays({ date: '2026-12-05', hour: 7 }, 1)[0], '2026-12-07');
});

test('returns the requested number of school days, skipping weekends', () => {
  assert.deepEqual(pickTargetDays({ date: '2026-12-03', hour: 7 }, 4), [
    '2026-12-03',
    '2026-12-04',
    '2026-12-07',
    '2026-12-08',
  ]);
});

test('month and year boundaries roll over correctly', () => {
  assert.equal(pickTargetDays({ date: '2026-12-31', hour: 12 }, 1)[0], '2027-01-01');
});

// ----------------------------------------------------------- manualWindow

test('a manual window has the same shape extractWindow produces', () => {
  const real = Object.keys(extractWindow(buildHourly(TARGET), TARGET)).sort();
  const manual = Object.keys(manualWindow({ snowIn: 3 })).sort();
  assert.deepEqual(manual, real);
});

test('the same snow scores lower in the afternoon than overnight', () => {
  const night = scoreDay({ window: manualWindow({ snowIn: 6, timing: 'overnight' }), midpointIn: 3.5 });
  const noon = scoreDay({ window: manualWindow({ snowIn: 6, timing: 'afternoon' }), midpointIn: 3.5 });
  assert.ok(noon.probability < night.probability);
});

test('manual ice and cold reach the scorer', () => {
  const icy = scoreDay({ window: manualWindow({ snowIn: 0, iceHours: 3 }), midpointIn: 3.5 });
  assert.ok(icy.probability >= 0.85);
  const frigid = scoreDay({ window: manualWindow({ snowIn: 0, chillF: -35 }), midpointIn: 3.5 });
  assert.ok(frigid.probability >= 0.85);
});

test('manual defaults are a calm, snowless night', () => {
  const { probability } = scoreDay({ window: manualWindow({}), midpointIn: 3.5 });
  assert.equal(probability, 0.01);
});

// ------------------------------------------------- slugs and school breaks

test('a place label round-trips through a URL-safe slug', () => {
  assert.equal(townSlug('Buffalo, New York'), 'buffalo--new-york');
  assert.equal(townSlug('Holton, MI'), 'holton--mi');
  assert.equal(townSlug("Coeur d'Alene, Idaho"), 'coeur-d-alene--idaho');
  assert.equal(slugToQuery('buffalo--new-york'), 'buffalo, new york');
  assert.equal(slugToQuery(townSlug('Syracuse, New York')), 'syracuse, new york');
});

test('slugs carry only characters a URL hash allows', () => {
  for (const label of ['Ürümqi, China', 'St. Louis, Missouri', '46204']) {
    assert.match(townSlug(label), /^[a-z0-9-]+$/);
  }
});

test('the days around Christmas and New Year are flagged as likely breaks', () => {
  assert.equal(likelyOutOfSchool('2026-12-25'), true);
  assert.equal(likelyOutOfSchool('2026-12-29'), true);
  assert.equal(likelyOutOfSchool('2027-01-01'), true);
});

test('ordinary winter school days are not flagged', () => {
  assert.equal(likelyOutOfSchool('2026-12-15'), false);
  assert.equal(likelyOutOfSchool('2027-01-06'), false);
  assert.equal(likelyOutOfSchool('2026-11-30'), false);
});

// ------------------------------------------------- the window's hourly series

test('the window carries its hour-by-hour snowfall for charting', () => {
  const hourly = buildHourly(TARGET, {
    snowfall: { '2026-11-30T20:00': 1, '2026-12-01T03:00': 2, '2026-12-01T14:00': 5 },
  });
  const { hours } = extractWindow(hourly, TARGET);

  assert.equal(hours.length, 17, '6pm through 10am inclusive');
  assert.equal(hours[0].hour, 18);
  assert.equal(hours.at(-1).hour, 10);
  assert.equal(hours.find((h) => h.hour === 20).snow, 1);
  assert.equal(hours.find((h) => h.hour === 3).snow, 2);
  assert.ok(hours.every((h) => Number.isFinite(h.snow)), 'no nulls leak into the series');
});
