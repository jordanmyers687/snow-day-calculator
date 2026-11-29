# Snow Day Calculator

Type your town, see the odds school gets cancelled on the next school day.

Live at **https://snow-day-calculator-gamma.vercel.app**

## How it decides

The number comes from the hours that actually matter — 6pm the evening
before through 10am — not the whole day's forecast. Snow that starts at
2pm doesn't cancel anything.

Snowfall in that window runs through an S-curve whose midpoint moves with
the location. The midpoint starts from how much snow the town normally
gets in a season (pulled from five years of history) and shifts with
population: places under 10,000 close a little easier, because rural bus
routes sit on the roads that get plowed last, while metros over a million
are famously reluctant. A town averaging 8" a season is a coin flip at
about 2.4". One averaging 90" needs about 8".

Three things cancel school on their own, so they act as floors rather
than nudges: freezing rain, a morning wind chill at or below −20°F, and
heavy drifting. Snow that arrives after 9am gets cut hard, and snow that
ends before 2am gets a smaller cut, since plows get a head start.

Nothing is ever below 1% or above 99%.

The constants are reasoned rather than fitted against real closure
records.

## Running it

It's a static site with no build step. Open `index.html` through any
static server, or just deploy the folder.

```
npm test        # the scoring logic, via node --test
```

`js/score.js` is pure — no network, no DOM — which is why it can be
tested on its own. `js/api.js` wraps Open-Meteo. `js/ui.js` renders.

Add `#demo` to the URL to see a worked example with no network calls.

## Making up a storm

Settings opens a panel where you can invent a storm instead of using the
forecast: inches of snow, when it falls, morning wind chill, gusts, and
hours of freezing rain. The town still matters, because its usual
snowfall and population set the bar the storm has to clear. Useful for
seeing how the model behaves when nothing is actually forecast.

## Deploying

Vercel, as a static project: no build command, no output directory.

Weather data from Open-Meteo.
