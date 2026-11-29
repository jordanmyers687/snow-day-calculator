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
