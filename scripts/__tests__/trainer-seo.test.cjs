'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { trainerSeoErrors } = require('../lib/trainer-seo.cjs');

const headingHtml = '<strong>Имя&nbsp;Фамилия</strong>';
const meta = { title: 'Имя Фамилия — тренер ZvenFit', description: 'Инструктор по йоге ZvenFit' };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-seo-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const dist = path.join(root, 'dist');
  const contentDir = path.join(root, 'content');
  const trainersDir = path.join(contentDir, 'trainers');
  fs.mkdirSync(trainersDir, { recursive: true });

  return {
    addPage(slug, { trainer = { headingHtml, meta }, html } = {}) {
      fs.writeFileSync(path.join(trainersDir, `${slug}.json`), JSON.stringify(trainer));
      if (html !== null) {
        const route = path.join(dist, 'trenery', slug);
        fs.mkdirSync(route, { recursive: true });
        fs.writeFileSync(path.join(route, 'index.html'), html ?? page(trainer));
      }
    },
    errors: () => trainerSeoErrors(dist, contentDir),
  };
}

function page(trainer = { headingHtml, meta }) {
  return `<html><head><title>${trainer.meta.title}</title><meta name="description" content="${trainer.meta.description}"></head><body><h1 class="heading-page">${trainer.headingHtml}</h1></body></html>`;
}

test('trainer SEO accepts the collection heading including nested markup and entities', t => {
  const site = fixture(t);
  site.addPage('trener-one', { html: page().replace('&nbsp;', '&#160;') });
  assert.deepEqual(site.errors(), []);
});

test('trainer SEO rejects an h2, a hidden heading, and an extra h1', async t => {
  for (const html of [
    page().replaceAll('h1', 'h2'),
    page().replace('<body>', '<body hidden>'),
    page().replace('</body>', '<h1>Another heading</h1></body>'),
  ]) {
    await t.test('rejects invalid headings', subtest => {
      const site = fixture(subtest);
      site.addPage('trener-one', { html });
      assert.deepEqual(site.errors(), ['trenery/trener-one/index.html must have exactly one visible, nonempty h1']);
    });
  }
});

test('trainer SEO rejects different heading markup, a mismatched title, and a blank description', t => {
  const site = fixture(t);
  const html = page().replace('Имя&nbsp;Фамилия', 'Другое имя').replace(meta.title, 'Другой тренер').replace(meta.description, ' ');
  site.addPage('trener-one', { html });
  assert.deepEqual(site.errors(), [
    "trenery/trener-one/index.html h1 does not render the trainer's headingHtml with class heading-page",
    "trenery/trener-one/index.html title does not match the trainer's meta.title",
    'trenery/trener-one/index.html must have exactly one nonempty description',
  ]);
});

test('trainer SEO rejects duplicate descriptions across distinct pages even if spacing or case differ', t => {
  const site = fixture(t);
  site.addPage('trener-one');
  site.addPage('trener-two', { trainer: {
    headingHtml: 'Другое имя',
    meta: { title: 'Другое имя — тренер ZvenFit', description: ' инструктор  по йоге ZVENFIT ' },
  } });
  assert.deepEqual(site.errors(), ['trenery/trener-two/index.html duplicates the description of trenery/trener-one/index.html']);
});

test('trainer SEO reports a collection entry without a built page', t => {
  const site = fixture(t);
  site.addPage('trener-one', { html: null });
  assert.deepEqual(site.errors(), ['trenery/trener-one/index.html is missing from dist']);
});
