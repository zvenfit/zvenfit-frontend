'use strict';

const { parse } = require('parse5');

const SERVICE_ZONE_ROUTES = new Set([
  'gruppovye-trenirovki/index.html',
  'parnye-trenirovki/index.html',
  'personalnye-trenirovki/index.html',
  'pilates-na-reformere/index.html',
  'pilates-na-reformere/gruppovye/index.html',
  'pilates-na-reformere/individualnyy/index.html',
  'trenazhernyj-zal/index.html',
  'trenazhernyj-zal/mini-gruppy/index.html',
]);

function hasClass(node, name) {
  return node.attrs?.find(attribute => attribute.name === 'class')?.value.split(/\s+/).includes(name);
}

function findElements(node, matches) {
  const elements = matches(node) ? [node] : [];
  return elements.concat((node.childNodes ?? []).flatMap(child => findElements(child, matches)));
}

function serviceZoneHeadingErrors(route, html) {
  if (!SERVICE_ZONE_ROUTES.has(route)) {
    return [];
  }
  const sliders = findElements(parse(html), node => hasClass(node, 'slider-2') && hasClass(node, 'w-slider'));
  const slides = sliders.flatMap(slider => findElements(slider, node => hasClass(node, 'w-slide')));
  if (slides.length === 0) {
    return [`${route} is missing the service zone slides`];
  }

  return slides.flatMap((slide, index) => {
    const titles = (slide.childNodes ?? []).filter(node => hasClass(node, 'heading-2'));
    if (titles.length !== 1 || titles[0].tagName !== 'h3') {
      return [`${route} zone slide ${index + 1} must have one h3.heading-2`];
    }
    return [];
  });
}

module.exports = { serviceZoneHeadingErrors };
