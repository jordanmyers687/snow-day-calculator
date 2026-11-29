import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queryVariants, placeLabel, tidyLocality } from '../js/api.js';

test('a trailing state abbreviation gets a comma variant', () => {
  assert.deepEqual(queryVariants('Buffalo NY'), ['Buffalo NY', 'Buffalo, NY']);
  assert.deepEqual(queryVariants('Salt Lake City UT'), ['Salt Lake City UT', 'Salt Lake City, UT']);
});

test('a query that already has a comma is left alone', () => {
  assert.deepEqual(queryVariants('Holton, MI'), ['Holton, MI']);
});

test('single words and ZIPs get no variant', () => {
  assert.deepEqual(queryVariants('Miami'), ['Miami']);
  assert.deepEqual(queryVariants('46204'), ['46204']);
});

test('a long last word is not mistaken for a state code', () => {
  assert.deepEqual(queryVariants('New York City'), ['New York City']);
});

test('blank input produces no queries at all', () => {
  assert.deepEqual(queryVariants('   '), []);
});

test('US places are labelled by state, others by country', () => {
  assert.equal(placeLabel({ name: 'Holton', admin1: 'Michigan', country: 'United States', countryCode: 'US' }), 'Holton, Michigan');
  assert.equal(placeLabel({ name: 'Paris', admin1: 'Île-de-France', country: 'France', countryCode: 'FR' }), 'Paris, France');
  assert.equal(placeLabel({ name: 'Nowhere', admin1: null, country: null, countryCode: 'US' }), 'Nowhere');
});

test('township-style locality names are turned the right way round', () => {
  assert.equal(tidyLocality('Township of Washington'), 'Washington Township');
  assert.equal(tidyLocality('Township of Center'), 'Center Township');
  assert.equal(tidyLocality('City of Chicago'), 'Chicago');
  assert.equal(tidyLocality('Indianapolis'), 'Indianapolis');
  assert.equal(tidyLocality(''), '');
});
