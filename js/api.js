// Open-Meteo client. Every endpoint here is keyless and free for
// non-commercial use. Weather data from Open-Meteo.

const GEOCODING = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST = 'https://api.open-meteo.com/v1/forecast';
const ARCHIVE = 'https://archive-api.open-meteo.com/v1/archive';

// Requested straight from the API so nothing in our code converts units.
const US_UNITS = {
  temperature_unit: 'fahrenheit',
  precipitation_unit: 'inch',
  wind_speed_unit: 'mph',
};

const WINTER_MONTHS = new Set([11, 12, 1, 2, 3]);
const CLIMATE_YEARS = 5;
const ARCHIVE_LAG_DAYS = 7; // ERA5 runs a few days behind

const REQUEST_TIMEOUT_MS = 12_000;

/**
 * A request that gives up rather than hanging, and tries once more before
 * it does. A stalled fetch has no deadline of its own, so without this a
 * single slow response leaves the page on "Checking the forecast…" for good.
 */
async function getJson(base, params, { timeoutMs = REQUEST_TIMEOUT_MS, retries = 1 } = {}) {
  const url = `${base}?${new URLSearchParams(params)}`;

  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`${base} responded ${response.status}`);
      return await response.json();
    } catch (error) {
      if (attempt >= retries) throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Open-Meteo's geocoder wants "Buffalo, NY" and finds nothing for
 * "Buffalo NY". People type it without the comma, so when the last word
 * looks like a state abbreviation we try the punctuated form too.
 *
 * @param {string} raw
 * @returns {string[]} queries to try, in order
 */
export function queryVariants(raw) {
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed || trimmed.includes(',')) return trimmed ? [trimmed] : [];

  const words = trimmed.split(' ');
  if (words.length >= 2 && /^[A-Za-z]{2}$/.test(words[words.length - 1])) {
    return [trimmed, `${words.slice(0, -1).join(' ')}, ${words[words.length - 1]}`];
  }
  return [trimmed];
}

/**
 * Resolve a town name, "Town, ST", or a US ZIP into candidate places.
 * Returns [] when nothing matches — Open-Meteo omits `results` entirely
 * rather than sending an empty array.
 *
 * @param {string} query
 * @returns {Promise<Array<{name, admin1, country, countryCode, latitude, longitude, timezone, population}>>}
 */
export async function geocode(query) {
  let found = [];
  for (const name of queryVariants(query)) {
    const body = await getJson(GEOCODING, { name, count: 5, language: 'en', format: 'json' });
    found = body.results ?? [];
    if (found.length) break;
  }

  return found.map((r) => ({
    name: r.name,
    admin1: r.admin1 ?? null,
    country: r.country ?? null,
    countryCode: r.country_code ?? null,
    latitude: r.latitude,
    longitude: r.longitude,
    timezone: r.timezone,
    population: r.population ?? null,
  }));
}

/**
 * Hourly forecast in the shape extractWindow consumes.
 * @param {{latitude: number, longitude: number, timezone: string}} place
 */
export async function fetchForecast(place) {
  const body = await getJson(FORECAST, {
    latitude: place.latitude,
    longitude: place.longitude,
    hourly: 'snowfall,weather_code,apparent_temperature,wind_gusts_10m',
    forecast_days: 7,
    timezone: place.timezone,
    ...US_UNITS,
  });
  return body.hourly;
}

/**
 * Average inches of snow this place gets across a winter, from five years
 * of history. Returns null rather than throwing, so a slow or broken
 * archive degrades the explanation instead of the page.
 *
 * @param {{latitude: number, longitude: number, timezone: string}} place
 * @returns {Promise<number|null>}
 */
export async function fetchSeasonalSnow(place) {
  try {
    const end = new Date(Date.now() - ARCHIVE_LAG_DAYS * 86_400_000);
    const start = new Date(end);
    start.setUTCFullYear(start.getUTCFullYear() - CLIMATE_YEARS);

    const body = await getJson(ARCHIVE, {
      latitude: place.latitude,
      longitude: place.longitude,
      daily: 'snowfall_sum',
      timezone: place.timezone,
      start_date: start.toISOString().slice(0, 10),
      end_date: end.toISOString().slice(0, 10),
      ...US_UNITS,
    }, { timeoutMs: 8_000, retries: 0 });

    const days = body?.daily?.time ?? [];
    const totals = body?.daily?.snowfall_sum ?? [];
    if (!days.length || totals.every((v) => v == null)) return null;

    let winterTotal = 0;
    days.forEach((day, i) => {
      const month = Number(day.slice(5, 7));
      if (WINTER_MONTHS.has(month) && Number.isFinite(totals[i])) winterTotal += totals[i];
    });
    return winterTotal / CLIMATE_YEARS;
  } catch {
    return null;
  }
}

/**
 * Today's date and hour in some other place's timezone, for pickTargetDays.
 * @param {string} timezone IANA name
 * @returns {{date: string, hour: number}}
 */
export function localNow(timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date());

  const get = (type) => parts.find((p) => p.type === type).value;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')) % 24,
  };
}

/** A place's display name: "Holton, MI" or "Paris, France". */
export function placeLabel(place) {
  const region = place.countryCode === 'US' ? place.admin1 : place.country;
  return region ? `${place.name}, ${region}` : place.name;
}

const REVERSE = 'https://api.bigdatacloud.net/data/reverse-geocode-client';

/** "Township of Washington" is how the data says "Washington Township". */
export function tidyLocality(name) {
  if (!name) return '';
  const township = name.match(/^Township of (.+)$/i);
  if (township) return `${township[1]} Township`;
  return name.replace(/^(City|Town|Village|Borough) of /i, '');
}

/**
 * Build a place from the browser's coordinates.
 *
 * Reverse geocoding often names a spot something no forward geocoder
 * knows — "Township of Washington" rather than a town. So when the named
 * town does resolve nearby we use that place outright, and otherwise we
 * keep the raw coordinates and carry on without it. Either way the
 * forecast never depends on a name being searchable.
 *
 * @returns {Promise<object>} a place; `ephemeral` means it has no
 *   searchable name, so it should not go in the URL.
 */
export async function placeFromCoords(latitude, longitude) {
  let named = null;
  try {
    named = await getJson(REVERSE, { latitude, longitude, localityLanguage: 'en' });
  } catch { /* fall through to coordinates only */ }

  const region = named?.principalSubdivision ?? null;
  // The township form can arrive in either field, so tidy whichever we take.
  const town = tidyLocality(named?.city || named?.locality || '');

  if (town) {
    const nearby = await geocode(region ? `${town}, ${region}` : town).catch(() => []);
    const match = nearby.find(
      (p) => Math.abs(p.latitude - latitude) < 0.6 && Math.abs(p.longitude - longitude) < 0.6
    );
    if (match) return match;
  }

  return {
    name: town || 'Your location',
    admin1: region,
    country: named?.countryName ?? null,
    countryCode: named?.countryCode ?? null,
    latitude,
    longitude,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    population: null,
    ephemeral: true,
  };
}

/** The browser's own position, as a promise. Rejects if refused or unavailable. */
export function currentPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('unsupported'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      (error) => reject(error),
      { timeout: 20_000, maximumAge: 900_000 }
    );
  });
}
