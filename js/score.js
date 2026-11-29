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
