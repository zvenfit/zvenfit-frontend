'use strict';

const sax = require('sax');

const SVG = 'http://www.w3.org/2000/svg';
const SITEMAP = 'http://www.sitemaps.org/schemas/sitemap/0.9';
const XLINK = 'http://www.w3.org/1999/xlink';
const drawingElements = new Set(
  'svg g defs title desc path rect circle ellipse line polyline polygon image use symbol clipPath mask linearGradient radialGradient stop pattern text tspan style'.split(
    ' ',
  ),
);

// Standalone SVG is an active XML document even when no HTML page links to it.
// Read the actual object, including bucket-only keys. Unsupported active content stops the plan.
function checkXmlDocument(bytes, contentType, key, { reference, style }) {
  function fail(detail) {
    throw new Error('Cannot verify XML document ' + key + ': ' + detail);
  }
  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1];
  if (charset && !/^utf-?8$/i.test(charset)) fail('unsupported encoding');
  let source;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail('invalid UTF-8 or compressed content');
  }
  const parser = sax.parser(true, { xmlns: true, strictEntities: true });
  let namespace;
  let css;
  let location;
  parser.onerror = () => fail('invalid XML');
  parser.ondoctype = () => fail('DOCTYPE');
  parser.onprocessinginstruction = ({ name, body }) => {
    if (name !== 'xml' || /encoding\s*=\s*["'](?!utf-?8["'])/i.test(body)) fail('processing instruction');
  };
  parser.onopentag = tag => {
    if (!namespace) {
      namespace = tag.uri;
      if (namespace === SVG ? tag.local !== 'svg' : namespace !== SITEMAP || tag.local !== 'urlset')
        fail('unsupported document element');
    }
    if (tag.uri !== namespace) fail('foreign element');
    if (namespace === SITEMAP) {
      if (location !== undefined) fail('nested sitemap location');
      if (tag.local === 'loc') location = '';
      if (!['urlset', 'url', 'loc', 'lastmod', 'changefreq', 'priority'].includes(tag.local)) fail(tag.name);
    } else {
      if (!drawingElements.has(tag.local) || css !== undefined) fail(tag.name);
      if (tag.local === 'style') css = '';
    }
    for (const attr of Object.values(tag.attributes)) {
      if (attr.uri === 'http://www.w3.org/2000/xmlns/') continue;
      if (namespace === SITEMAP) fail(attr.name);
      if (attr.local === 'href' && (!attr.uri || attr.uri === XLINK)) {
        if (!attr.value.startsWith('#')) reference(attr.value);
      } else if (attr.uri || /^on/i.test(attr.name)) {
        fail(attr.name);
      } else if (attr.name === 'style') {
        style(attr.value, 'declarationList');
      } else if (/[("\\']/.test(attr.value)) {
        // Presentation attributes can contain CSS url(), image functions or var().
        style(attr.value, 'value');
      }
    }
  };
  parser.oncdata = parser.ontext = text => {
    if (css !== undefined) css += text;
    if (location !== undefined) location += text;
  };
  parser.onclosetag = () => {
    if (location !== undefined) {
      reference(location.trim());
      location = undefined;
    }
    if (css !== undefined) {
      style(css, 'stylesheet');
      css = undefined;
    }
  };
  parser.write(source).close();
  if (!namespace) fail('missing document element');
}

module.exports = { checkXmlDocument };
