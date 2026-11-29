import { geocode, fetchForecast, fetchSeasonalSnow, localNow, placeLabel } from './api.js';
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

export function render({ days, place, alternates }) {
  const [today, ...rest] = days;
  const view = template.content.cloneNode(true);

  view.querySelector('.when').textContent = likelyOutOfSchool(today.date)
    ? `${longDate(today.date)} — most districts are already out`
    : longDate(today.date);
  view.querySelector('.verdict').textContent = verdictFor(today.probability);

  const list = view.querySelector('.factors');
  for (const factor of today.factors) {
    const li = document.createElement('li');
    li.dataset.kind = factor.kind;
    li.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true">${MARKS[factor.kind] ?? ''}</svg>`;
    li.append(Object.assign(document.createElement('span'), { textContent: factor.text }));
    list.append(li);
  }

  const strip = view.querySelector('.strip');
  for (const day of rest) {
    const cell = document.createElement('div');
    const dt = Object.assign(document.createElement('dt'), { textContent: shortDay(day.date) });
    const dd = Object.assign(document.createElement('dd'), {
      textContent: `${asPercent(day.probability)}%`,
    });
    cell.append(dt, dd);
    strip.append(cell);
  }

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

  if (!isDemo) {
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

  const days = targets.map((date) => ({
    date,
    ...scoreDay({ window: windowFor(date), midpointIn, climate }),
  }));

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

/** Everything that triggers a lookup goes through here, so the loading
 *  state and the error path are the same wherever it was started from. */
async function attempt(place, alternates = []) {
  button.disabled = true;
  showNotice('Checking the forecast…', '');
  try {
    await run(place, alternates);
  } catch {
    showNotice("Couldn't reach the forecast.", 'Check your connection and try again.');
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
  } catch {
    showNotice("Couldn't reach the forecast.", 'Check your connection and try again.');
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
  const days = [target, '2026-12-02', '2026-12-03', '2026-12-04'].map((date, i) => ({
    date,
    ...scoreDay({
      window: i === 0 ? extractWindow(hourly, target) : extractWindow(hourly, date),
      midpointIn,
      climate,
    }),
  }));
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
