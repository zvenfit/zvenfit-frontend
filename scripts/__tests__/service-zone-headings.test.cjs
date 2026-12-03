'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { serviceZoneHeadingErrors } = require('../lib/service-zone-headings.cjs');

const route = 'trenazhernyj-zal/index.html';
const zone = '<h3 class="heading-2">Зона силовых тренажёров</h3>';

function slider(...titles) {
  const slides = titles.map(title => `<div class="slide w-slide">${title}</div>`).join('');
  return `<section><h2>Зоны для твоего комфорта</h2><div class="slider-2 w-slider"><div class="w-slider-mask">${slides}</div></div></section>`;
}

test('service zone slides can have any number of h3 headings, one per slide', () => {
  assert.deepEqual(serviceZoneHeadingErrors(route, slider(zone, zone)), []);
});

test('service zone check catches a single h4 even after an h3', () => {
  const h4 = zone.replaceAll('h3', 'h4');
  assert.deepEqual(serviceZoneHeadingErrors(route, slider(zone, h4)), [
    'trenazhernyj-zal/index.html zone slide 2 must have one h3.heading-2',
  ]);
});

test('service zone check catches a missing slider and a slide without a title', () => {
  assert.deepEqual(serviceZoneHeadingErrors(route, slider()), [
    'trenazhernyj-zal/index.html is missing the service zone slides',
  ]);
  assert.deepEqual(serviceZoneHeadingErrors(route, slider('<p>Описание зоны</p>')), [
    'trenazhernyj-zal/index.html zone slide 1 must have one h3.heading-2',
  ]);
  assert.deepEqual(serviceZoneHeadingErrors('index.html', slider()), []);
});
