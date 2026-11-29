# Snow Day Calculator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A static web page where someone types a town and sees the odds school is cancelled on the next school day, with the factors that drove the number.

**Architecture:** Vanilla ES modules, no build step. `score.js` holds pure scoring functions with no network or DOM access, so it is fully unit-testable under `node --test`. `api.js` wraps three keyless Open-Meteo endpoints. `ui.js` wires them to the page. Vercel serves the directory as static files.

**Tech Stack:** HTML, CSS, vanilla JavaScript (ES modules), `node --test` for tests, Open-Meteo APIs, GitHub, Vercel.

**Spec:** `docs/superpowers/specs/2026-11-29-snow-day-calculator-design.md`

## Global Constraints

- No build step, no framework, no bundler. Browser loads ES modules directly.
- No API keys, no accounts, no server-side code.
- The page displays the plain text `Weather data from Open-Meteo`. Not a hyperlink. Required by CC BY 4.0.
- No disclaimer text about accuracy anywhere on the page. Explicitly removed by request.
- All Open-Meteo requests use `temperature_unit=fahrenheit`, `precipitation_unit=inch`, `wind_speed_unit=mph`. No unit conversion in our code.
- Probability is always clamped to the range 0.01–0.99 before display, except non-school days, which return exactly 0.
- `score.js` imports nothing and touches neither `fetch` nor `document`.

## Review Focus

1. **Nulls inside Open-Meteo hourly arrays.** The API returns `null` for an unavailable hour. Any `null` reaching arithmetic yields `NaN` and the page shows `NaN%`. Covered in Task 2.
2. **A search that matches no town.** Open-Meteo geocoding omits the `results` key entirely rather than returning an empty array. Reading `.results.length` throws. Covered in Task 6.
3. **A location with no snow in the forecast at all.** Must land on 1% with a sensible explanation, never a bare `0%` or an empty factor list. Covered in Task 4.
4. **A search run on Friday evening or over the weekend.** The target must be Monday, not Saturday. Covered in Task 5.
5. **The archive call failing or returning all nulls.** The midpoint must fall back to 3.5 and the climate line must be omitted, not rendered as `undefined`. Covered in Task 6.

---

### Task 1: Repository scaffold and the midpoint calculation

**Files:**
- Create: `package.json`, `.gitignore`, `js/score.js`, `test/score.test.js`
- Create: `docs/superpowers/specs/2026-11-29-snow-day-calculator-design.md` (move the approved design here)
- Create: `docs/superpowers/plans/2026-11-29-snow-day-calculator.md` (move this plan here)

**Interfaces:**
- Consumes: nothing.
- Produces: `seasonalMidpoint({ avgSeasonalSnowIn, population }) -> number`

`package.json` is `{ "name": "snow-day-calculator", "private": true, "type": "module", "scripts": { "test": "node --test test/" } }`.

- [ ] **Step 1: `git init`, create `package.json` and `.gitignore` (ignoring `node_modules`), and move both documents into `docs/superpowers/`**

- [ ] **Step 2: Write the failing tests in `test/score.test.js`**

```js
test('midpoint rises with seasonal snowfall', () => {
  assert.ok(Math.abs(seasonalMidpoint({ avgSeasonalSnowIn: 8, population: 50_000 }) - 2.36) < 0.01);
  assert.ok(Math.abs(seasonalMidpoint({ avgSeasonalSnowIn: 61, population: 50_000 }) - 6.07) < 0.01);
});

test('small towns close easier, big cities harder', () => {
  assert.ok(Math.abs(seasonalMidpoint({ avgSeasonalSnowIn: 90, population: 5_000 }) - 7.5) < 0.01);
  assert.ok(Math.abs(seasonalMidpoint({ avgSeasonalSnowIn: 20, population: 4_000_000 }) - 4.0) < 0.01);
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
```

- [ ] **Step 3: Run `npm test` to verify the tests fail**

Expected: FAIL, `seasonalMidpoint is not a function`.

- [ ] **Step 4: Implement `seasonalMidpoint({ avgSeasonalSnowIn, population }) -> number` in `js/score.js`**

Base is `Math.min(1.8 + 0.07 * avgSeasonalSnowIn, 10)`. Population shift: below 10,000 is `-0.6`; 10,000 up to 100,000 is `0`; 100,000 up to 1,000,000 is `+0.3`; 1,000,000 and above is `+0.8`; `null` or `undefined` is `0`. Clamp the sum to 1.2–10.8.

- [ ] **Step 5: Run `npm test` to verify the tests pass**

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "feat: seasonal midpoint calculation with repo scaffold"
```

---

### Task 2: Extract the decision window from hourly data

**Files:**
- Modify: `js/score.js`
- Modify: `test/score.test.js`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: `extractWindow(hourly, targetDate) -> WindowData`

`hourly` is Open-Meteo's shape with local-time strings: `{ time: string[], snowfall: number[], weather_code: number[], apparent_temperature: number[], wind_gusts_10m: number[] }`, where each `time` entry looks like `"2026-12-01T06:00"`. `targetDate` is `"YYYY-MM-DD"`.

`WindowData` is `{ snowIn, lateFraction, freezingRainHours, minMorningApparentF, maxGustMph, lastSnowHour, peakStartHour, peakEndHour }`.

The window runs 18:00 on the day before `targetDate` through 10:00 on `targetDate` inclusive. `lateFraction` is snow falling 10:00–23:00 on `targetDate` divided by total snow across window plus that remainder; it is `0` when no snow falls at all. `minMorningApparentF` is the minimum apparent temperature over 06:00–09:00 on `targetDate`. `lastSnowHour` is the hour-of-day of the final window hour with snowfall above 0.05", or `null` if none. `peakStartHour` and `peakEndHour` bound the contiguous run of hours holding the largest share of window snow, or `null` when there is no snow.

- [ ] **Step 1: Write the failing tests**

```js
test('sums snowfall only inside the 6pm-10am window', () => { /* 1" at 20:00 prior day, 2" at 03:00, 5" at 14:00 target; expect snowIn === 3 */ });
test('nulls in hourly arrays are treated as zero, never NaN', () => { /* snowfall [null, 1, null]; expect Number.isFinite(snowIn) && snowIn === 1 */ });
test('counts freezing rain hours from weather codes 56, 57, 66, 67', () => {});
test('lateFraction is high when the storm lands in the afternoon', () => { /* 0.5" in window, 6" at 13:00; expect lateFraction > 0.6 */ });
test('lateFraction is 0 when there is no snow anywhere', () => {});
test('minMorningApparentF covers only 6am to 9am on the target day', () => {});
```

- [ ] **Step 2: Run `npm test` to verify the tests fail**

- [ ] **Step 3: Implement `extractWindow(hourly, targetDate) -> WindowData` in `js/score.js`**

Parse each `time` string by splitting on `T`, not with `new Date`, so no timezone is applied twice. Coerce every numeric reading with a helper that maps `null` and `undefined` to `0` before any arithmetic.

- [ ] **Step 4: Run `npm test` to verify the tests pass**

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: extract the decision window from hourly forecast data"
```

---

### Task 3: Base probability curve

**Files:**
- Modify: `js/score.js`
- Modify: `test/score.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: `baseProbability(snowIn, midpointIn) -> number` in the range 0–1.

The curve is a logistic rebased so that zero snow gives exactly zero:
`raw = 1 / (1 + Math.exp(-0.8 * (snowIn - midpointIn)))`, `zero = 1 / (1 + Math.exp(0.8 * midpointIn))`, result `(raw - zero) / (1 - zero)`.

- [ ] **Step 1: Write the failing tests**

```js
test('zero snow gives exactly zero', () => {
  assert.equal(baseProbability(0, 3.5), 0);
});

test('snow at the midpoint lands near a coin flip', () => {
  const p = baseProbability(3.5, 3.5);
  assert.ok(p > 0.45 && p < 0.52);
});

test('a snow-hardened town needs more snow for the same odds', () => {
  assert.ok(baseProbability(4, 7.5) < baseProbability(4, 2.4));
});

test('a foot of snow is near certain and never exceeds 1', () => {
  const p = baseProbability(12, 3.5);
  assert.ok(p > 0.95 && p <= 1);
});

test('the curve rises monotonically', () => { /* loop 0..15 in 0.5 steps, each >= previous */ });
```

- [ ] **Step 2: Run `npm test` to verify the tests fail**

- [ ] **Step 3: Implement `baseProbability(snowIn, midpointIn) -> number` in `js/score.js`**

- [ ] **Step 4: Run `npm test` to verify the tests pass**

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: base probability curve"
```

---

### Task 4: Modifiers and the composed score

**Files:**
- Modify: `js/score.js`
- Modify: `test/score.test.js`

**Interfaces:**
- Consumes: `extractWindow` output from Task 2, `baseProbability` from Task 3, `seasonalMidpoint` from Task 1.
- Produces: `scoreDay({ window, midpointIn }) -> { probability, factors }`

`probability` is a number from 0.01 to 0.99. `factors` is an array of `{ kind, text }`, where `kind` is one of `snow`, `timing`, `ice`, `cold`, `wind`, `climate`, and `text` is a display string such as `4.2" of snow expected overnight`. The array is ordered by how much each factor moved the number, largest first, and is never empty.

Applied in this order: base from snow, then multipliers (gusts above 35 mph with at least 1" of snow, ×1.15; `lateFraction` above 0.6, ×0.45; `lastSnowHour` before 2 with snow present, ×0.8), then floors (any freezing rain hour, at least 0.55; three or more freezing rain hours, at least 0.85; `minMorningApparentF` at or below −20, at least 0.60; at or below −30, at least 0.85), then clamp to 0.01–0.99.

- [ ] **Step 1: Write the failing tests**

```js
test('freezing rain sets a floor even with no snow', () => { /* 0" snow, 1 freezing-rain hour; expect probability >= 0.55 */ });
test('three hours of freezing rain raises the floor to 0.85', () => {});
test('a -25F morning wind chill sets a 0.60 floor with no snow', () => {});
test('an afternoon storm is cut hard', () => { /* same snow, lateFraction 0.8 vs 0.1; expect roughly 0.45x */ });
test('high gusts amplify only when snow is already falling', () => { /* 40mph gusts with 0.2" must not amplify */ });
test('a clear forecast floors at 0.01 and still explains itself', () => {
  const { probability, factors } = scoreDay({ window: clearWindow, midpointIn: 3.5 });
  assert.equal(probability, 0.01);
  assert.ok(factors.length > 0);
});
test('probability never exceeds 0.99', () => { /* 30" snow plus ice plus extreme cold */ });
```

- [ ] **Step 2: Run `npm test` to verify the tests fail**

- [ ] **Step 3: Implement `scoreDay({ window, midpointIn }) -> { probability, factors }` in `js/score.js`**

Build the `factors` array as each rule fires, recording the absolute change each one made to the running probability, then sort by that magnitude. A clear forecast still emits one `snow` factor stating no snow is expected. When `peakStartHour` and `peakEndHour` are non-null, emit a `timing` factor reading `Heaviest between <start> and <end>` with hours formatted in 12-hour form.

- [ ] **Step 4: Run `npm test` to verify the tests pass**

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: scoring modifiers and composed day score"
```

---

### Task 5: Target day selection

**Files:**
- Modify: `js/score.js`
- Modify: `test/score.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces: `pickTargetDays(nowLocal, count) -> string[]`

`nowLocal` is a `{ date: "YYYY-MM-DD", hour: number }` pair already converted to the town's timezone by the caller, which keeps this function pure. Returns `count` dates in `YYYY-MM-DD` form, weekends excluded. The first entry is today when `hour < 10`, otherwise the next weekday.

- [ ] **Step 1: Write the failing tests**

```js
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
  assert.deepEqual(
    pickTargetDays({ date: '2026-12-03', hour: 7 }, 4),
    ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08']
  );
});
test('month and year boundaries roll over correctly', () => {
  assert.equal(pickTargetDays({ date: '2026-12-31', hour: 12 }, 1)[0], '2027-01-01');
});
```

- [ ] **Step 2: Run `npm test` to verify the tests fail**

- [ ] **Step 3: Implement `pickTargetDays(nowLocal, count) -> string[]` in `js/score.js`**

Use `Date.UTC` for the day arithmetic and read `getUTCDay()`, so no local timezone can shift a date across midnight.

- [ ] **Step 4: Run `npm test` to verify the tests pass**

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: target school day selection"
```

---

### Task 6: Open-Meteo client

**Files:**
- Create: `js/api.js`

**Interfaces:**
- Consumes: nothing from `score.js`.
- Produces:
  - `geocode(query) -> Promise<Place[]>` where `Place` is `{ name, admin1, country, countryCode, latitude, longitude, timezone, population }`. Returns `[]` when nothing matches.
  - `fetchForecast(place) -> Promise<Hourly>` returning the raw hourly object in the shape Task 2 consumes.
  - `fetchSeasonalSnow(place) -> Promise<number|null>` returning average inches per season, or `null` on any failure.
  - `localNow(timezone) -> { date, hour }` for Task 5, via `Intl.DateTimeFormat` with that `timeZone`.

Endpoints, all keyless:
- `https://geocoding-api.open-meteo.com/v1/search?name=<q>&count=5&language=en&format=json`
- `https://api.open-meteo.com/v1/forecast` with `hourly=snowfall,weather_code,apparent_temperature,wind_gusts_10m`, `forecast_days=7`, `timezone=<place timezone>`, plus the three unit parameters from Global Constraints.
- `https://archive-api.open-meteo.com/v1/archive` with `daily=snowfall_sum`, `timezone=<place timezone>`, the unit parameters, `start_date` five years and seven days before today, `end_date` seven days before today.

`fetchSeasonalSnow` sums `snowfall_sum` for days in November through March and divides by 5.

- [ ] **Step 1: Implement the four functions in `js/api.js`**

Build URLs with `URLSearchParams`. Treat a non-OK HTTP status as a thrown error. In `geocode`, read `body.results ?? []`, since Open-Meteo omits the key entirely for no matches. In `fetchSeasonalSnow`, catch every error and return `null`, and also return `null` when every value in the response is `null`.

- [ ] **Step 2: Verify against real locations from the command line**

Run a short throwaway script with `node --input-type=module` that calls `geocode` for `Holton, MI`, `Buffalo NY`, `Miami`, `46204`, and `zzzzqqqq`, printing the resolved place and the seasonal snow average for each.

Expected: Buffalo's seasonal average is far above Miami's; Miami's is at or near zero; `zzzzqqqq` returns `[]` rather than throwing; the ZIP resolves to an Indianapolis-area place.

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "feat: Open-Meteo geocoding, forecast and archive client"
```

---

### Task 7: The page

**Files:**
- Create: `index.html`, `style.css`, `js/ui.js`

**Interfaces:**
- Consumes: every export from `js/score.js` and `js/api.js`.
- Produces: a working page. `index.html` loads `js/ui.js` with `<script type="module">`.

The layout follows the sketch in the spec's "The page" section: title, a single search field with a button, the percentage as the dominant element, the dated verdict line beneath it, the factor list, then a strip of the next few school days. Footer is the plain text `Weather data from Open-Meteo`, not a link.

Verdict wording by band, exact copy: below 10% `Go to bed, it's happening tomorrow.`; 10–29% `Don't get your hopes up.`; 30–54% `Genuinely could go either way.`; 55–79% `Start thinking about the sled.`; 80% and above `Sleep in. This one's happening.`

Before writing CSS, load the `anthropic-skills:frontend-design` skill for visual direction. Dark winter palette, one accent colour, oversized numerals for the percentage, a restrained CSS-only snowfall effect behind the content. No external fonts or libraries.

- [ ] **Step 1: Build `index.html` and `style.css` with the result area in a hardcoded example state**

- [ ] **Step 2: Open the page and confirm it matches the sketch's layout at both desktop and phone widths**

- [ ] **Step 3: Implement `js/ui.js`: on submit, geocode, then resolve the place, then fetch forecast and seasonal snow in parallel, score each target day, and render**

When `geocode` returns more than one match, render the list and let the user pick before fetching anything else. Show a loading state while requests are in flight. On a thrown error, show a short retry message rather than a blank result. Omit the `climate` factor line entirely when `fetchSeasonalSnow` returned `null`.

- [ ] **Step 4: Verify each state by hand in the browser**

Check: an empty submit, a clear-weather town, a snowy town, a town name matching several places, a nonsense search, and a narrow phone viewport. Confirm no `NaN`, `undefined`, or `null` appears anywhere on screen.

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat: snow day calculator page"
```

---

### Task 8: Ship it

**Files:**
- Create: `README.md`

- [ ] **Step 1: Write `README.md`** covering what it does, how the model works in a short paragraph, how to run the tests, and the Open-Meteo credit.

- [ ] **Step 2: Run `npm test` one final time and confirm every test passes**

- [ ] **Step 3: Create the GitHub repository `snow-day-calculator` and push `main`**

- [ ] **Step 4: Connect the repository to Vercel as a static project with no build command and no output directory, and deploy**

- [ ] **Step 5: Load the deployed URL and run one real search end to end**

Expected: a percentage, a verdict, factor lines, and the day strip all render on the live site.
