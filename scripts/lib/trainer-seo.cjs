'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parse, parseFragment, serialize } = require('parse5');

function* elements(node) {
  if (node.tagName) {
    yield node;
  }
  for (const child of node.childNodes ?? []) {
    yield* elements(child);
  }
}

function attribute(element, name) {
  return element.attrs?.find(attr => attr.name === name)?.value;
}

function text(node) {
  return node.nodeName === '#text' ? node.value : (node.childNodes ?? []).map(text).join('');
}

function hiddenInMarkup(element) {
  for (let node = element; node; node = node.parentNode) {
    if (attribute(node, 'hidden') !== undefined || attribute(node, 'aria-hidden') === 'true') {
      return true;
    }
    const style = attribute(node, 'style') ?? '';
    if (/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\s*(?:!important\s*)?(?:;|$)/i.test(style)) {
      return true;
    }
  }
  return false;
}

function trainerSeoErrors(dist, contentDir) {
  const trainersDir = path.join(contentDir, 'trainers');
  if (!fs.existsSync(trainersDir)) {
    return [];
  }
  const errors = [];
  const seenTitles = new Map();
  const seenDescriptions = new Map();

  for (const filename of fs.readdirSync(trainersDir).filter(name => name.endsWith('.json')).sort()) {
    const route = `trenery/${path.basename(filename, '.json')}/index.html`;
    const builtPage = path.join(dist, route);
    if (!fs.existsSync(builtPage)) {
      errors.push(`${route} is missing from dist`);
      continue;
    }

    const trainer = JSON.parse(fs.readFileSync(path.join(trainersDir, filename), 'utf8'));
    const document = parse(fs.readFileSync(builtPage, 'utf8'));
    const headings = [...elements(document)].filter(node => node.tagName === 'h1');
    const [heading] = headings;
    if (headings.length !== 1 || hiddenInMarkup(heading) || !text(heading).trim()) {
      errors.push(`${route} must have exactly one visible, nonempty h1`);
    } else if (!attribute(heading, 'class')?.split(/\s+/).includes('heading-page') ||
      serialize(heading) !== serialize(parseFragment(trainer.headingHtml))) {
      errors.push(`${route} h1 does not render the trainer's headingHtml with class heading-page`);
    }

    const head = [...elements(document)].find(node => node.tagName === 'head');
    const headElements = [...elements(head)];
    const titles = headElements.filter(node => node.tagName === 'title').map(text);
    const descriptions = headElements
      .filter(node => node.tagName === 'meta' && attribute(node, 'name')?.toLowerCase() === 'description')
      .map(node => attribute(node, 'content'));

    for (const [label, values, expected, seen] of [
      ['title', titles, trainer.meta.title, seenTitles],
      ['description', descriptions, trainer.meta.description, seenDescriptions],
    ]) {
      const [value] = values;
      if (values.length !== 1 || !value?.trim()) {
        errors.push(`${route} must have exactly one nonempty ${label}`);
        continue;
      }
      if (value !== expected) {
        errors.push(`${route} ${label} does not match the trainer's meta.${label}`);
      }
      const key = value.trim().replace(/\s+/g, ' ').toLowerCase();
      if (seen.has(key)) {
        errors.push(`${route} duplicates the ${label} of ${seen.get(key)}`);
      } else {
        seen.set(key, route);
      }
    }
  }

  return errors;
}

module.exports = { trainerSeoErrors };
