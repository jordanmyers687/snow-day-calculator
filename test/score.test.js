import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seasonalMidpoint } from '../js/score.js';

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
