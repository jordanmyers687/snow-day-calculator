import {
  geocode, fetchForecast, fetchSeasonalSnow, localNow, placeLabel,
  placeFromCoords, currentPosition,
} from './api.js';
import {
  seasonalMidpoint, extractWindow, scoreDay, pickTargetDays,
  manualWindow, townSlug, slugToQuery, likelyOutOfSchool,
} from './score.js';

const FALLBACK_MIDPOINT = 3.5; // used when the climate archive is unreachable
const DAYS_AHEAD = 4;
const REMEMBERED = 'snowday.town';
const isDemo = location.hash === '#demo';

/** Browser storage is per-viewer and can throw; never let it break a render. */
const remember = (slug) => {
  try { localStorage.setItem(REMEMBERED, slug); } catch { /* private mode */ }
};
const recall = () => {
  try { return localStorage.getItem(REMEMBERED); } catch { return null; }
};

const form = document.getElementById('search');
const input = document.getElementById('town');
const button = form.querySelector('button');
const stage = document.getElementById('stage');
const settings = document.getElementById('settings');
const settingsToggle = document.getElementById('settings-toggle');
const manualOn = document.getElementById('manual-on');
const manualFields = document.getElementById('manual-fields');
const locate = document.getElementById('locate');
const template = document.getElementById('tpl-result');

/** Kind-keyed marks, so you can see at a glance that ice is involved. */
const MARKS = {
  snow: '<path d="M8 1v14M1 8h14M3 3l10 10M13 3L3 13"/>',
  timing: '<circle cx="8" cy="8" r="6.6"/><path d="M8 4.3V8l2.6 1.7"/>',
  ice: '<path d="M8 1.5S3 7.6 3 10.4a5 5 0 0 0 10 0C13 7.6 8 1.5 8 1.5Z"/>',
  cold: '<path d="M6.4 9.3V3a1.6 1.6 0 0 1 3.2 0v6.3a3.1 3.1 0 1 1-3.2 0Z"/>',
  wind: '<path d="M1 5.2h8.4a2.1 2.1 0 1 0-2.1-2.1M1 8.8h11a2.1 2.1 0 1 1-2.1 2.1M1 12.3h6"/>',
  climate: '<path d="M1 13.5h14M3 13.5V9M7 13.5V5.5M11 13.5V7.5M15 13.5V3"/>',
};

const verdictFor = (p) => {
  if (p >= 0.8) return "Sleep in. This one's happening.";
  if (p >= 0.55) return 'Start thinking about the sled.';
  if (p >= 0.3) return 'Genuinely could go either way.';
  if (p >= 0.1) return "Don't get your hopes up.";
  return "Go to bed, it's happening tomorrow.";
};

const asPercent = (p) => Math.round(p * 100);

const longDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
};

const shortDay = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    weekday: 'short',
    timeZone: 'UTC',
  });
};

function showNotice(headline, detail = '') {
  stage.replaceChildren();
  const p = document.createElement('p');
  p.className = 'notice';
  const strong = document.createElement('strong');
  strong.textContent = headline;
  p.append(strong, detail);
  stage.append(p);
}

/** Runs the number up once, as the one bit of suspense the page gets. */
function countUp(el, target) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = String(target);
    return;
  }
  const started = performance.now();
  const tick = (now) => {
    const progress = Math.min((now - started) / 600, 1);
    const eased = 1 - (1 - progress) ** 3;
    el.textContent = String(Math.round(target * eased));
    if (progress < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * A column per hour of the decision window, so you can see the shape of
 * the night rather than just its total. Drawn only when there is snow to
 * show; a flat row of nothing says less than no chart at all.
 */
function drawChart(figure, hours) {
  const peak = Math.max(...hours.map((h) => h.snow), 0);
  if (!hours.length || peak < 0.05) return;

  const svg = figure.querySelector('svg');
  const [width, height] = [340, 74];
  const slot = width / hours.length;
  const barWidth = Math.max(slot - 2, 1);

  const line = document.createElementNS(SVG_NS, 'line');
  line.setAttribute('class', 'baseline');
  line.setAttribute('x1', 0);
  line.setAttribute('x2', width);
  line.setAttribute('y1', height);
  line.setAttribute('y2', height);
  svg.append(line);

  hours.forEach((h, i) => {
    const tall = Math.max((h.snow / peak) * (height - 4), h.snow > 0 ? 1.5 : 0);
    if (!tall) return;
    const bar = document.createElementNS(SVG_NS, 'rect');
    bar.setAttribute('class', 'bar');
    bar.setAttribute('x', i * slot + 1);
    bar.setAttribute('y', height - tall);
    bar.setAttribute('width', barWidth);
    bar.setAttribute('height', tall);
    svg.append(bar);
  });

  // Midnight is six hours into a seventeen-hour window, not halfway, so
  // the label is placed where it actually falls.
  const caption = figure.querySelector('figcaption');
  const midnight = hours.findIndex((h) => h.hour === 0);
  const place = (text, fraction) => {
    const span = document.createElement('span');
    span.textContent = text;
    span.style.left = `${fraction * 100}%`;
    caption.append(span);
  };
  place('6 PM', 0);
  if (midnight > 0) place('Midnight', (midnight + 0.5) / hours.length);
  place('10 AM', 1);
  figure.hidden = false;
}

function render({ days, place, alternates, selected = 0 }) {
  const today = days[selected];
  const view = template.content.cloneNode(true);

  view.querySelector('.when').textContent = likelyOutOfSchool(today.date)
    ? `${longDate(today.date)} — most districts are already out`
    : longDate(today.date);
  view.querySelector('.verdict').textContent = verdictFor(today.probability);

  drawChart(view.querySelector('.chart'), today.hours ?? []);

  const list = view.querySelector('.factors');
  for (const factor of today.factors) {
    const li = document.createElement('li');
    li.dataset.kind = factor.kind;
    li.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${MARKS[factor.kind] ?? ''}</svg>`;
    li.append(Object.assign(document.createElement('span'), { textContent: factor.text }));
    list.append(li);
  }

  // Every day in the strip is clickable, so the chart and the reasons
  // are available for Thursday too, not only for tomorrow.
  const strip = view.querySelector('.strip');
  days.forEach((day, i) => {
    const cell = document.createElement('div');
    const dt = Object.assign(document.createElement('dt'), { textContent: shortDay(day.date) });
    const dd = document.createElement('dd');
    const pick = Object.assign(document.createElement('button'), {
      type: 'button',
      textContent: `${asPercent(day.probability)}%`,
    });
    if (i === selected) pick.setAttribute('aria-current', 'true');
    pick.addEventListener('click', () => render({ days, place, alternates, selected: i }));
    dd.append(pick);
    cell.append(dt, dd);
    strip.append(cell);
  });

  if (alternates.length) {
    const box = view.querySelector('.alternates');
    box.append(`Showing ${placeLabel(place)}. Did you mean `);
    alternates.forEach((other, i) => {
      const link = Object.assign(document.createElement('button'), {
        type: 'button',
        textContent: placeLabel(other),
      });
      link.addEventListener('click', () => attempt(other));
      box.append(link, i === alternates.length - 1 ? '?' : ' or ');
    });
  }

  stage.replaceChildren(view);
  countUp(stage.querySelector('.odds-number'), asPercent(today.probability));

  if (!isDemo && !place.ephemeral) {
    const slug = townSlug(placeLabel(place));
    remember(slug);
    if (location.hash.slice(1) !== slug) history.replaceState(null, '', `#${slug}`);
  }
}

async function run(place, alternates = []) {
  const invented = manualOn.checked;
  const now = localNow(place.timezone);
  const targets = pickTargetDays(now, invented ? 1 : DAYS_AHEAD);

  // An invented storm needs no forecast, but the town's climate still
  // decides how much snow it takes to close anything.
  const [hourly, avgSeasonalSnowIn] = await Promise.all([
    invented ? null : fetchForecast(place),
    fetchSeasonalSnow(place),
  ]);

  const midpointIn =
    avgSeasonalSnowIn === null
      ? FALLBACK_MIDPOINT
      : seasonalMidpoint({ avgSeasonalSnowIn, population: place.population });

  const climate =
    avgSeasonalSnowIn === null ? null : { avgSeasonalSnowIn, placeName: place.name };

  const windowFor = (date) =>
    invented ? manualWindow(storedStorm()) : extractWindow(hourly, date);

  const days = targets.map((date) => {
    const window = windowFor(date);
    return { date, hours: window.hours, ...scoreDay({ window, midpointIn, climate }) };
  });

  render({ days, place, alternates });
}

settingsToggle.addEventListener('click', () => {
  const open = settings.hasAttribute('hidden');
  settings.toggleAttribute('hidden', !open);
  settingsToggle.setAttribute('aria-expanded', String(open));
});

const syncManualFields = () => {
  manualFields.dataset.off = String(!manualOn.checked);
};
manualOn.addEventListener('change', syncManualFields);
syncManualFields();

const numberFrom = (id, fallback) => {
  const value = Number(document.getElementById(id).value);
  return Number.isFinite(value) ? value : fallback;
};

/** The storm the person typed in, read off the settings panel. */
const storedStorm = () => ({
  snowIn: numberFrom('m-snow', 0),
  chillF: numberFrom('m-chill', 28),
  gustMph: numberFrom('m-gust', 8),
  iceHours: numberFrom('m-ice', 0),
  timing: document.getElementById('m-timing').value,
});

/**
 * Open-Meteo returns 503s when it is busy, and that is not the visitor's
 * connection. Say so, rather than sending them to check their wifi.
 */
const forecastTrouble = (error) =>
  error?.status >= 500 || error?.name === 'AbortError'
    ? ['The weather service is busy.', 'Give it a few seconds and press Check again.']
    : ["Couldn't reach the forecast.", 'Check your connection and try again.'];

/** Everything that triggers a lookup goes through here, so the loading
 *  state and the error path are the same wherever it was started from. */
async function attempt(place, alternates = []) {
  button.disabled = true;
  showNotice('Checking the forecast…', '');
  try {
    await run(place, alternates);
  } catch (error) {
    showNotice(...forecastTrouble(error));
  } finally {
    button.disabled = false;
  }
}

async function lookUp(query) {
  if (!query) {
    showNotice('Type where you live.', '');
    return;
  }
  input.value = query;

  button.disabled = true;
  showNotice('Checking the forecast…', '');

  let places;
  try {
    places = await geocode(query);
  } catch (error) {
    showNotice(...forecastTrouble(error));
    button.disabled = false;
    return;
  }

  button.disabled = false;
  if (!places.length) {
    showNotice('No town by that name.', 'Try adding the state, like Holton, MI.');
    return;
  }
  await attempt(places[0], places.slice(1, 3));
}

/** Say which step actually failed, so a retry is an informed one. */
function whyLocationFailed(error) {
  if (error?.message === 'unsupported') return "This browser can't share a location.";
  switch (error?.code) {
    case 1: return 'Location is switched off for this site.';
    case 2: return "Your device couldn't work out where it is.";
    case 3: return 'Finding you took too long.';
    default: return "Couldn't reach the forecast for your location.";
  }
}

locate.addEventListener('click', async () => {
  locate.disabled = true;
  showNotice('Finding you…', '');
  try {
    const { latitude, longitude } = await currentPosition();
    const place = await placeFromCoords(latitude, longitude);
    input.value = placeLabel(place);
    await attempt(place);
  } catch (error) {
    showNotice(whyLocationFailed(error), 'Type your town instead.');
  } finally {
    locate.disabled = false;
  }
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  lookUp(input.value.trim());
});

// A shared link wins over the town this browser last looked at.
const opening = location.hash.slice(1);
if (opening && opening !== 'demo') {
  lookUp(slugToQuery(opening));
} else if (!opening) {
  const last = recall();
  if (last) lookUp(slugToQuery(last));
}

/**
 * A no-network view of a real storm, for checking the design and for
 * debugging the layout without burning API calls. Reachable at #demo.
 */
function renderDemo() {
  const target = '2026-12-01';
  const time = [];
  for (const day of ['2026-11-30', target]) {
    for (let h = 0; h < 24; h++) time.push(`${day}T${String(h).padStart(2, '0')}:00`);
  }
  const hourly = {
    time,
    snowfall: time.map((t) => (/2026-12-01T0[1-6]/.test(t) ? 0.7 : 0)),
    weather_code: time.map(() => 73),
    apparent_temperature: time.map(() => 14),
    wind_gusts_10m: time.map((t) => (/2026-12-01T0/.test(t) ? 38 : 12)),
  };
  const climate = { avgSeasonalSnowIn: 61, placeName: 'Holton' };
  const midpointIn = seasonalMidpoint({ avgSeasonalSnowIn: 61, population: 2400 });
  const days = [target, '2026-12-02', '2026-12-03', '2026-12-04'].map((date) => {
    const window = extractWindow(hourly, date);
    return { date, hours: window.hours, ...scoreDay({ window, midpointIn, climate }) };
  });
  days[1].probability = 0.12;
  days[2].probability = 0.04;
  days[3].probability = 0.31;
  render({
    days,
    place: { name: 'Holton', admin1: 'Michigan', countryCode: 'US', country: 'United States' },
    alternates: [{ name: 'Holton', admin1: 'Kansas', countryCode: 'US', country: 'United States' }],
  });
}

if (location.hash === '#demo') renderDemo();
