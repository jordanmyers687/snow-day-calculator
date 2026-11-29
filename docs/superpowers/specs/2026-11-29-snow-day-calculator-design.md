# Snow Day Calculator — Design

**Date:** 2026-11-29
**Status:** Awaiting approval

## Intent

A web page where someone types their town and immediately sees the odds that
school gets cancelled tomorrow. The appeal is the hope: a kid (or a teacher)
checks it the night before a storm and gets a number plus a reason. It should
feel fast, a little fun, and credible enough that the number isn't obviously
made up.

Hosted on Vercel, source on GitHub.

## Goals

- One input (town name or ZIP), one clear answer, no sign-up.
- The result explains itself: the factors that drove the number are shown.
- Adjusts automatically to the location's snow climate and how built-up it is,
  without asking the user anything beyond where they live.
- Loads and answers in a couple of seconds.
- Free to run forever.

## Non-goals

- School district lookup, district policies, or "snow days used so far."
- Accounts, saved locations, notifications, history.
- A backend, a database, or a build step.
- Countries outside the US for v1 (the model is tuned to US school closures,
  though the APIs are global and it will still return something anywhere).

## Anti-goals

- A number with no explanation. If it says 70% and shows nothing else, it reads
  as a random number generator.
- Anything that needs an API key, an account, or a credit card.

## Constraints

- Static site only: HTML, CSS, and vanilla JavaScript. No framework, no build.
- Open-Meteo for all data. Free for non-commercial use, no key, and
  attribution is required under CC BY 4.0. This appears as plain text on the
  page reading "Weather data from Open-Meteo" — no hyperlink, by request.
- All three API calls happen from the browser.

## Approaches considered

**A. Static site, browser calls the API directly.** *(chosen)*
No build step, no server, no keys. Deploys to Vercel as-is. The code stays small
enough to read end to end. Trade-off: growing into saved locations or a paid API
later means restructuring.

**B. Next.js with a serverless function.** The standard Vercel setup, with the
lookup and scoring server-side. Room to grow. Trade-off: a build step and many
more files for what is genuinely one page with one input.

**C. Static site plus a serverless function just for scoring.** Hides the model
and allows caching. Rejected: hiding the scoring works against the goal of
showing your work, and nothing here needs a secret.

A was chosen because the usual reason to run a server — hiding an API key —
doesn't apply to Open-Meteo.

## Data sources

All from Open-Meteo, all keyless.

1. **Geocoding** — `geocoding-api.open-meteo.com/v1/search?name=<query>`
   Turns "Holton, MI" or a ZIP into latitude, longitude, state, timezone, and
   **population**. Population is the urban/rural signal.

2. **Forecast** — `api.open-meteo.com/v1/forecast`
   Hourly `snowfall`, `precipitation`, `weather_code`, `temperature_2m`,
   `apparent_temperature`, `wind_gusts_10m`, for the next few days.
   Requested in Fahrenheit, inches, and mph so there is no unit conversion in
   our code.

3. **Archive** — `archive-api.open-meteo.com/v1/archive`
   Daily `snowfall_sum` for the past five years at that location. Winter months
   are summed and divided by five to get **average snow per season**, which is
   the "how used to snow are they" signal.

## The model

**Decision window:** 6 PM the evening before through 10 AM on the target day.
Snow that falls at 2 PM doesn't cancel anything, so only this window counts.

**Base probability** is a logistic curve on inches of snow in the window. The
curve's midpoint — the snowfall at which it's a coin flip — moves based on the
location:

- Starts at `1.8 + 0.07 × (average inches per season)`, capped at 10 inches.
  A town averaging 8"/season flips at about 2.4". One averaging 90"/season needs
  about 8".
- Then shifted by population: under 10,000 moves it down 0.6" (long rural bus
  routes on unplowed roads close early); 100k–1M moves it up 0.3"; over 1M moves
  it up 0.8" (big districts are famously reluctant).

**Overrides, applied as floors** — these cancel school on their own:

- Freezing rain in the window: at least 55%, rising to 85% for three hours or
  more. Ice closes schools when snow wouldn't.
- Morning wind chill at or below −20°F: at least 60%. At or below −30°F: 85%.

**Multipliers:**

- Wind gusts over 35 mph with at least an inch of snow: ×1.15 for drifting.
- Most of the snow arriving after 9 AM: ×0.45, since everyone is already there.
- Snow ending before 2 AM: ×0.8, since plows get a head start.

**Floors and caps:** never below 1%, never above 99%.

**Not a school day:** weekends return 0% with a plain note rather than a
probability. Same for a date with no snow in any forecast window.

**Which day gets scored:** the next school day whose decision window hasn't
closed. Checking at 7 AM on a Monday scores that same Monday; checking at noon
scores Tuesday; checking on a Saturday scores Monday. All of this uses the
town's own timezone, which geocoding returns, not the visitor's.

**Missing data:** if geocoding returns no population for a place, it's treated
as the neutral band (no shift). If the archive call fails, the midpoint falls
back to 3.5" and the local-climate line is left off the explanation rather than
guessed at.

## The page

Single screen, no scrolling needed for the answer.

```
          ❄  SNOW DAY CALCULATOR  ❄

        ┌──────────────────────────────┐
        │  Holton, MI            [Go]  │
        └──────────────────────────────┘

               ┌───────────┐
               │    73%    │
               └───────────┘
            Monday, December 1

        Start thinking about the sled.

        ▸ 4.2" of snow expected overnight
        ▸ Heaviest between 1 AM and 6 AM
        ▸ Wind gusts to 38 mph — drifting
        ▸ Holton averages 61" a season,
          so it takes more than most

        Tue  12%     Wed  4%     Thu  31%

         Weather data from Open-Meteo
```

The percentage is the hero. Underneath it, a one-line verdict whose wording
changes with the odds, then the three or four factors that actually moved the
number — including the local-climate line, so the automatic adjustment is
visible rather than hidden. A small strip shows the next few days.

**Look:** dark winter palette, one accent colour, large type for the number, a
restrained snowfall animation in the background. Specific visual direction is a
build-time decision; this is the layout, not the final styling.

**States to handle:** nothing typed, town not found, several towns matched
(show a short list to pick from), API down, and off-season.

## Structure

```
snow-day-calculator/
├── index.html
├── style.css
├── js/
│   ├── api.js      fetch + parse the three endpoints
│   ├── score.js    pure functions, no network, no DOM
│   └── ui.js       rendering and events
├── test/
│   └── score.test.js
├── docs/superpowers/specs/
│   └── 2026-11-29-snow-day-calculator-design.md
└── README.md
```

`score.js` is pure and takes plain data in, so it can be tested without a
browser or network. Tests run with `node --test`. The API and UI layers are not
unit-tested in v1; they get checked by hand against real towns.

## Left to the builder

- Exact wording of the verdict lines at each probability band.
- Colour values, type choices, and the snowfall animation.
- How many forecast days to show in the strip (three or four).
- Debounce and loading behaviour on the search box.
- Precise winter-month boundaries used for the seasonal average.

## Open risks

- The model's constants are reasoned, not fitted to real closure data. It will
  be plausible, not validated. No disclaimer on the page by request; the only
  footer text is the plain-text Open-Meteo credit the licence requires.
- The archive call adds latency. If it proves slow, fall back to a default
  midpoint and fill in the climate adjustment when the call returns.
- Open-Meteo's free tier is 10,000 calls a day, and each lookup uses three. That
  is roughly 3,300 searches a day before anything needs to change.
