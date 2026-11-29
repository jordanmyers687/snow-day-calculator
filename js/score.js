// Pure scoring logic for the snow day calculator.
// No network, no DOM. Everything here is testable under `node --test`.

const MIDPOINT_FLOOR = 1.2;
const MIDPOINT_CEILING = 10.8;

const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

/**
 * How much snow it takes for this particular place to be a coin flip.
 *
 * Starts from how much snow the town normally gets in a season, then shifts
 * for how built-up it is: tiny places have long rural bus routes on roads
 * that get plowed last, big metros are famously reluctant to close.
 *
 * @param {{avgSeasonalSnowIn: number, population: ?number}} place
 * @returns {number} inches of snow at which the odds are even
 */
export function seasonalMidpoint({ avgSeasonalSnowIn, population }) {
  const fromClimate = Math.min(1.8 + 0.07 * avgSeasonalSnowIn, 10);
  return clamp(fromClimate + populationShift(population), MIDPOINT_FLOOR, MIDPOINT_CEILING);
}

function populationShift(population) {
  if (population == null) return 0;
  if (population < 10_000) return -0.6;
  if (population < 100_000) return 0;
  if (population < 1_000_000) return 0.3;
  return 0.8;
}

const FREEZING_RAIN_CODES = new Set([56, 57, 66, 67]);
const SNOWY_HOUR_IN = 0.05;

/** Open-Meteo sends null for an hour it has no reading for. */
const num = (value) => (Number.isFinite(value) ? value : 0);

const shiftDay = (iso, days) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};

/**
 * Reduce a week of hourly forecast down to the hours that actually decide
 * whether school is cancelled: 6pm the evening before through 10am.
 *
 * @param {{time: string[], snowfall: number[], weather_code: number[],
 *          apparent_temperature: number[], wind_gusts_10m: number[]}} hourly
 * @param {string} targetDate YYYY-MM-DD
 */
export function extractWindow(hourly, targetDate) {
  const eve = shiftDay(targetDate, -1);

  const hours = hourly.time.map((stamp, i) => {
    const [day, clock] = stamp.split('T');
    return {
      day,
      hour: Number(clock.slice(0, 2)),
      snow: num(hourly.snowfall?.[i]),
      code: hourly.weather_code?.[i],
      apparent: hourly.apparent_temperature?.[i],
      gust: num(hourly.wind_gusts_10m?.[i]),
    };
  });

  const inWindow = hours.filter(
    (h) => (h.day === eve && h.hour >= 18) || (h.day === targetDate && h.hour <= 10)
  );
  const afterWindow = hours.filter((h) => h.day === targetDate && h.hour > 10);

  const snowIn = sum(inWindow.map((h) => h.snow));
  const snowAfter = sum(afterWindow.map((h) => h.snow));
  const totalSnow = snowIn + snowAfter;

  const morning = hours.filter(
    (h) => h.day === targetDate && h.hour >= 6 && h.hour <= 9
  );

  const snowyHours = inWindow.filter((h) => h.snow > SNOWY_HOUR_IN);
  const peak = heaviestStretch(inWindow);

  return {
    snowIn,
    hours: inWindow.map((h) => ({ hour: h.hour, snow: h.snow })),
    lateFraction: totalSnow === 0 ? 0 : snowAfter / totalSnow,
    freezingRainHours: inWindow.filter((h) => FREEZING_RAIN_CODES.has(h.code)).length,
    minMorningApparentF: morning.length ? Math.min(...morning.map((h) => num(h.apparent))) : null,
    maxGustMph: inWindow.length ? Math.max(...inWindow.map((h) => h.gust)) : 0,
    lastSnowHour: snowyHours.length ? snowyHours[snowyHours.length - 1].hour : null,
    peakStartHour: peak?.startHour ?? null,
    peakEndHour: peak?.endHour ?? null,
  };
}

const sum = (values) => values.reduce((total, v) => total + v, 0);

/** The unbroken run of snowy hours carrying the most snow. */
function heaviestStretch(windowHours) {
  let best = null;
  let run = null;

  for (const h of windowHours) {
    if (h.snow > SNOWY_HOUR_IN) {
      run ??= { startHour: h.hour, endHour: h.hour, total: 0 };
      run.endHour = h.hour;
      run.total += h.snow;
    } else if (run) {
      if (!best || run.total > best.total) best = run;
      run = null;
    }
  }
  if (run && (!best || run.total > best.total)) best = run;
  return best;
}

const CURVE_STEEPNESS = 0.8;

/**
 * Odds of closure from snowfall alone, as an S-curve through the town's
 * midpoint. Rebased so that no snow is exactly zero rather than the ~6%
 * a raw logistic would leave sitting there.
 *
 * @param {number} snowIn inches in the decision window
 * @param {number} midpointIn inches at which this town is a coin flip
 * @returns {number} 0 to 1
 */
export function baseProbability(snowIn, midpointIn) {
  const logistic = (x) => 1 / (1 + Math.exp(-CURVE_STEEPNESS * (x - midpointIn)));
  const atZero = logistic(0);
  return (logistic(snowIn) - atZero) / (1 - atZero);
}

const DEFAULT_MIDPOINT = 3.5;
const FLOOR = 0.01;
const CEILING = 0.99;

// Snow leads the explanation, and the stretch it falls in reads as part of
// that same thought. Everything after sorts by how much it moved the number.
const RANK_SNOW = 1000;
const RANK_PEAK = 999;

const hour12 = (h) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`;

/**
 * Turn one day's decision window into a probability and the handful of
 * reasons behind it.
 *
 * @param {object} args
 * @param {object} args.window output of extractWindow
 * @param {number} args.midpointIn output of seasonalMidpoint
 * @param {?{avgSeasonalSnowIn: number, placeName: string}} [args.climate]
 * @returns {{probability: number, factors: {kind: string, text: string}[]}}
 */
export function scoreDay({ window: w, midpointIn, climate = null }) {
  const found = [];
  const add = (kind, text, weight) => found.push({ kind, text, weight });

  let p = baseProbability(w.snowIn, midpointIn);

  add(
    'snow',
    w.snowIn >= 0.1
      ? `${w.snowIn.toFixed(1)}" of snow expected overnight`
      : 'No snow in the overnight forecast',
    RANK_SNOW
  );

  if (w.peakStartHour !== null && w.peakEndHour !== null) {
    add('timing', `Heaviest between ${hour12(w.peakStartHour)} and ${hour12(w.peakEndHour)}`, RANK_PEAK);
  }

  if (climate?.avgSeasonalSnowIn != null) {
    const neutral = baseProbability(w.snowIn, DEFAULT_MIDPOINT);
    const harder = midpointIn > DEFAULT_MIDPOINT;
    add(
      'climate',
      `${climate.placeName} averages ${Math.round(climate.avgSeasonalSnowIn)}" a season, ` +
        (harder ? 'so it takes more than most' : 'so a little goes a long way'),
      Math.abs(p - neutral)
    );
  }

  const scaleBy = (factor, kind, text) => {
    const before = p;
    p *= factor;
    add(kind, text, Math.abs(p - before));
  };

  if (w.maxGustMph > 35 && w.snowIn >= 1) {
    scaleBy(1.15, 'wind', `Wind gusts to ${Math.round(w.maxGustMph)} mph — drifting`);
  }
  if (w.lateFraction > 0.6) {
    scaleBy(0.45, 'timing', 'Most of it arrives after school has already started');
  }
  if (w.lastSnowHour !== null && w.lastSnowHour < 2) {
    scaleBy(0.8, 'timing', 'Snow ends early — plows get a head start');
  }

  const floorAt = (minimum, kind, text) => {
    p = Math.max(p, minimum);
    add(kind, text, 0.6);
  };

  if (w.freezingRainHours >= 3) {
    floorAt(0.85, 'ice', 'Hours of freezing rain — ice is worse than snow');
  } else if (w.freezingRainHours >= 1) {
    floorAt(0.55, 'ice', 'Freezing rain in the forecast');
  }

  const chill = w.minMorningApparentF;
  if (chill !== null && chill <= -30) {
    floorAt(0.85, 'cold', `Dangerous wind chill, around ${Math.round(chill)}°F at the bus stop`);
  } else if (chill !== null && chill <= -20) {
    floorAt(0.6, 'cold', `Wind chill around ${Math.round(chill)}°F at the bus stop`);
  }

  return {
    probability: clamp(p, FLOOR, CEILING),
    factors: found
      .sort((a, b) => b.weight - a.weight)
      .map(({ kind, text }) => ({ kind, text })),
  };
}

const DECISION_HOUR = 10; // after this, today's call has already been made

const isWeekend = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 || day === 6;
};

/**
 * The next school days worth scoring, in the town's own local time.
 *
 * @param {{date: string, hour: number}} nowLocal already converted by the caller
 * @param {number} count how many school days to return
 * @returns {string[]} YYYY-MM-DD, weekends excluded
 */
export function pickTargetDays(nowLocal, count) {
  let cursor = nowLocal.hour < DECISION_HOUR ? nowLocal.date : shiftDay(nowLocal.date, 1);
  const days = [];
  while (days.length < count) {
    if (!isWeekend(cursor)) days.push(cursor);
    cursor = shiftDay(cursor, 1);
  }
  return days;
}

/** How much of a storm's snow lands after school has already started. */
const TIMING = {
  overnight: { lateFraction: 0, lastSnowHour: 5 },
  morning: { lateFraction: 0.15, lastSnowHour: 9 },
  afternoon: { lateFraction: 0.8, lastSnowHour: null },
};

/**
 * Build a decision window by hand instead of from a forecast, so someone
 * can ask "what if we got eight inches?" The shape matches extractWindow,
 * so the scorer cannot tell the difference.
 *
 * @param {{snowIn?: number, chillF?: number, gustMph?: number,
 *          iceHours?: number, timing?: 'overnight'|'morning'|'afternoon'}} storm
 */
export function manualWindow({
  snowIn = 0,
  chillF = 28,
  gustMph = 8,
  iceHours = 0,
  timing = 'overnight',
} = {}) {
  const shape = TIMING[timing] ?? TIMING.overnight;
  return {
    snowIn,
    hours: [], // an invented storm has no hour-by-hour shape to chart

    lateFraction: snowIn > 0 ? shape.lateFraction : 0,
    freezingRainHours: iceHours,
    minMorningApparentF: chillF,
    maxGustMph: gustMph,
    lastSnowHour: snowIn > 0 ? shape.lastSnowHour : null,
    peakStartHour: null,
    peakEndHour: null,
  };
}

/**
 * A place label as something that can live in a URL hash, so a result
 * can be bookmarked or sent to someone.
 */
export function townSlug(label) {
  return label
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s*,\s*/g, '~')        // the comma matters to the geocoder
    .replace(/[^a-z0-9~]+/g, '-')
    .replace(/~/g, '--')             // so it survives as a double hyphen
    .replace(/^-+|-+$/g, '');
}

/**
 * The search query a slug came from. "Syracuse, New York" has to come back
 * with its comma: the geocoder finds nothing for "syracuse new york".
 */
export const slugToQuery = (slug) => slug.replace(/--/g, ', ').replace(/-/g, ' ');

/**
 * Whether a date falls in the stretch almost every US district takes off.
 * Districts differ, so this only covers the days virtually none of them
 * hold class, and it annotates the answer rather than replacing it.
 */
export function likelyOutOfSchool(iso) {
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  return (month === 12 && day >= 24) || (month === 1 && day === 1);
}
