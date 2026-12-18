'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { promisify } = require('node:util');
const { execFile, execFileSync, spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { planCleanup, deployment, options, selectCandidates } = require('../cleanup-bucket-assets.cjs');

const { configDigest } = require('../lib/deployed-site-config.cjs');
const runtime = Object.fromEntries(
  ['lead', 'schedule', 'traffic'].map(name => [
    'js/' + name + '-config.js',
    `window.ZVENFIT_${name.toUpperCase()}_API = 'https://deployed.invalid/${name}';\n`,
  ]),
);
runtime['js/maps-config.js'] = 'window.ZVENFIT_MAPS = {"apiKey":"deployed-key"};\n';
const digest = configDigest(key => runtime[key]);
const release = { sha: 'a'.repeat(40), version: '175', digest };
const now = Date.parse('2026-11-27T12:00:00Z');
const old = '2026-11-20T10:00:00Z';
const cutoff = '2026-11-25T12:00:00Z';
const html = '<link href="/_astro/live.css?x=1"><script src="/_astro/app.js"></script>';
const object = (Key, LastModified = old, Size = 128) => ({ Key, LastModified, Size });

function fixture(t, extra = []) {
  const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-fixture-'));
  t.after(() => fs.rmSync(runnerTemp, { recursive: true, force: true }));
  const root = path.join(runnerTemp, 'deployed');
  fs.mkdirSync(root);
  const dist = path.join(root, 'dist');
  fs.mkdirSync(dist);
  fs.mkdirSync(path.join(dist, '_astro'));
  fs.mkdirSync(path.join(dist, 'js'), { recursive: true });
  for (const [key, source] of Object.entries(runtime)) fs.writeFileSync(path.join(dist, key), source);
  for (const key of ['live.css', 'app.js', 'font.woff2']) fs.writeFileSync(path.join(dist, '_astro', key), '');
  fs.writeFileSync(path.join(dist, 'index.html'), html);
  fs.writeFileSync(path.join(dist, '404.html'), '<script src="/_astro/app.js"></script>');
  const objects = ['index.html', '404.html', '_astro/live.css', '_astro/app.js', '_astro/font.woff2'].map(key =>
    object(key),
  );
  objects.push(...Object.keys(runtime).map(key => object(key)), ...extra);
  const removed = [];
  const reports = [];
  const client = {
    deployment: () => release,
    list: () => objects,
    readHtml: key => ({ release, html: fs.readFileSync(path.join(dist, key)) }),
    contentType: () => 'application/octet-stream',
    readAsset: key => fs.readFileSync(path.join(dist, key)),
    remove: key => removed.push(key),
  };
  const run = (execute = false, environment = 'staging') =>
    planCleanup({
      client,
      config: { ...options({ CLEANUP_ENVIRONMENT: environment }), execute },
      sha: release.sha,
      dist,
      now,
      report: message => reports.push(message),
    });
  return { root, run, client, objects, removed, reports };
}

test('an empty listing yields no candidates', () => {
  assert.deepEqual(selectCandidates([], new Set(), '_astro/', Date.parse(cutoff)), []);
});

test('the execute plan contains exactly the old unbuilt assets inside the allowed prefix', t => {
  const candidate = object('_astro/old.css', old, 6144);
  const box = fixture(t, [
    candidate,
    object('_astro/new.js', '2026-11-26T15:00:00Z'),
    object('_astro/boundary.css', cutoff),
    ...[
      'js/old.js',
      'css/old.css',
      'images/old.jpg',
      'images/coaches/a.jpg',
      'documents/cv.pdf',
      'v2/_astro/old.css',
      '_astro-backup/old.css',
      '_astro/../documents/cv.pdf',
      '_astro/',
    ].map(key => object(key)),
  ]);
  assert.deepEqual(box.run(true), [candidate]); // also protects the old, indirectly used font in dist
  assert.deepEqual(box.removed, []);
  assert.equal(box.reports.length, 1);
});

test('dry-run with candidates issues zero delete calls and reports the evidence', t => {
  const box = fixture(t, [object('_astro/old.css', old, 6144), object('_astro/old.js', old, 2048)]);
  assert.equal(box.run().length, 2);
  assert.deepEqual(box.removed, []);
  const [summary] = box.reports;
  for (const value of [
    'dry-run',
    'staging',
    release.sha,
    'Candidates: **2**',
    'Total bytes: **8192**',
    '2 days',
    '2026-11-25T12:00:00.000Z',
    '_astro/old.css',
    '_astro/old.js',
    '6144',
    '2048',
  ]) {
    assert.ok(summary.includes(value), value);
  }
});

test('embedded iframe documents stop planning even for a relative asset without a leading slash', t => {
  const stale = object('_astro/old.png');
  const box = fixture(t, [stale]);
  const file = path.join(box.root, 'dist/index.html');
  fs.writeFileSync(file, html + `<iframe srcdoc="<img src='_astro/old.png'>"></iframe>`);
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), /Cannot verify iframe\[srcdoc\] in index.html/);
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.removed, []);
  fs.writeFileSync(file, html + '<iframe srcdoc=""></iframe>');
  assert.deepEqual(box.run(), [stale]);
});

test('embedded data documents and meta refresh stop before reporting any candidate', t => {
  const box = fixture(t, [object('_astro/old.png')]);
  const file = path.join(box.root, 'dist/index.html');
  const url = 'data:text/html,' + encodeURIComponent('<img src="https://zvenfit.ru/_astro/old.png">');
  for (const [tag, error] of [
    ['<iframe src="' + url + '"></iframe>', /embedded data URL/],
    ['<object data="' + url + '"></object>', /embedded data URL/],
    ['<embed src="' + url + '">', /embedded data URL/],
    ['<meta http-equiv="Refresh" content="0; url=_astro/old.png">', /meta refresh/],
  ]) {
    fs.writeFileSync(file, html + tag);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), error);
  }
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.removed, []);
});

test('local embedded documents stop planning before an SVG dependency can become a candidate', t => {
  const old = object('_astro/used.png');
  const box = fixture(t, [old, object('images/poster.svg')]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.join(dist, 'images'));
  fs.writeFileSync(
    path.join(dist, 'images/poster.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg"><image href="/_astro/used.png"/></svg>',
  );
  for (const tag of [
    '<object type="image/svg+xml" data="/images/poster.svg"></object>',
    '<iframe src="images/poster.svg"></iframe>',
    '<embed src="https://storage.yandexcloud.net/zvenfit-frontend-staging/images/poster.svg">',
  ]) {
    fs.writeFileSync(path.join(dist, 'index.html'), html + tag);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /local embedded document/);
  }
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.removed, []);
  fs.writeFileSync(path.join(dist, 'index.html'), html + '<iframe src="https://other.invalid/form"></iframe>');
  assert.deepEqual(box.run(), [old]);
});

test('DOM script and stylesheet loads verify live bytes and their transitive dependencies', t => {
  const used = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  for (const [key, type, load, source] of [
    [
      'js/campaign.js',
      'text/javascript',
      'const el=document.createElement("script");el.src="/js/campaign.js";document.head.appendChild(el)',
      'new Image().src="/_astro/old.png"',
    ],
    [
      'theme',
      'text/css',
      'const el=document.createElement("link"); el.rel="stylesheet";el.setAttribute("href","/theme");document.head.append(el)',
      'body{background:url(/_astro/old.png)}',
    ],
  ]) {
    const box = fixture(t, [used, unused, object(key)]);
    const dist = path.join(box.root, 'dist');
    const original = box.client.readAsset;
    box.client.readAsset = k => (k === key ? Buffer.from(source) : original(k));
    box.client.contentType = k => (k === key ? type : 'application/octet-stream');
    fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + load + '</script>');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + key });
    fs.writeFileSync(path.join(dist, key), '');
    assert.throws(() => box.run(true), /Live .* differs from dist/);
    fs.writeFileSync(path.join(dist, key), source);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
    assert.deepEqual(box.reports, []);
    fs.writeFileSync(path.join(dist, used.Key), '');
    assert.deepEqual(box.run(true), [unused]);
    assert.deepEqual(box.run(true, 'production'), [unused]);
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      html +
        '<script>const el=document.createElement("link");el.rel="stylesheet";el.href="https://outside.invalid/theme.css";document.head.append(el)</script>',
    );
    assert.deepEqual(box.run(), [unused]);
    assert.deepEqual(box.removed, []);
  }
});

test('script and stylesheet URLs set through DOM lookups and conditional attributes reach live dependencies', t => {
  const old = object('_astro/old.png');
  const entry = object('campaign');
  const box = fixture(t, [old, entry]);
  const dist = path.join(box.root, 'dist');
  const read = box.client.readAsset;
  const css = 'body{background:url(/_astro/old.png)}';
  box.client.contentType = key => (key === entry.Key ? 'text/css' : 'application/octet-stream');
  box.client.readAsset = key => (key === entry.Key ? Buffer.from(css) : read(key));
  const page = script =>
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      html + '<link id="theme" rel="stylesheet"><script>' + script + '</script>',
    );
  for (const script of [
    'document.getElementById("theme").href="/campaign"',
    'const l=document.createElement("link");l.rel="stylesheet";l.setAttribute(window.test?"href":"title","/campaign");document.head.append(l)',
    'const spec={href:"/campaign",rel:"stylesheet"};document.head.append(Object.assign(document.createElement("link"),spec))',
  ]) {
    page(script);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + entry.Key });
  }
  fs.writeFileSync(path.join(dist, entry.Key), css);
  assert.throws(() => box.run(true), { message: 'Incomplete dist: missing referenced asset ' + old.Key });
  fs.writeFileSync(path.join(dist, old.Key), '');
  assert.deepEqual(box.run(true), []);
  assert.deepEqual(box.removed, []);
});

test('Object.assign applies CSS properties from literals, named sources and spreads', t => {
  const old = object('_astro/old.png');
  const other = object('_astro/unused.png');
  const box = fixture(t, [old, other]);
  const dist = path.join(box.root, 'dist');
  const page = source => fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + source + '</script>');
  for (const source of [
    'Object.assign(document.body.style,{backgroundImage:"url(/_astro/old.png)"})',
    'const style=document.body.style;const source={backgroundImage:"url(/_astro/old.png)"};Object.assign(style,source)',
    'const source={backgroundImage:"url(/_astro/old.png)"};Object.assign(document.body.style,{...source,color:"black"})',
    'const backgroundImage="url(/_astro/old.png)";Object.assign(document.body.style,{backgroundImage})',
    'Object.assign(document.body.style,{cssText:"background-image:url(/_astro/old.png)"})',
  ]) {
    page(source);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + old.Key });
  }
  fs.writeFileSync(path.join(dist, old.Key), '');
  assert.deepEqual(box.run(true), [other]);
  page('Object.assign(document.body.style,window.styles)');
  assert.throws(() => box.run(true), /Object.assign/);
  page('Object.assign({},window.unrelated)');
  assert.deepEqual(box.run(true), [other]);
});

test('DOM helper arguments and clones verify the loaded bytes and dependencies', t => {
  const used = object('_astro/helper.png');
  const unused = object('_astro/unused.png');
  for (const [tag, attr, key, type, content] of [
    ['script', 'src', 'js/widget.js', 'text/javascript', 'new Image().src="/_astro/helper.png"'],
    ['link', 'href', 'theme', 'text/css', 'body{background:url(/_astro/helper.png)}'],
  ]) {
    const box = fixture(t, [used, unused, object(key)]);
    const dist = path.join(box.root, 'dist');
    const read = box.client.readAsset;
    box.client.contentType = k => (k === key ? type : 'application/octet-stream');
    box.client.readAsset = k => (k === key ? Buffer.from(content) : read(k));
    const element = 'document.createElement("' + tag + '")';
    for (const load of [
      'function load(el){el.' + attr + '="/' + key + '"} const widget=' + element + ';load(widget)',
      'function load(el,url){el.' + attr + '=url} const widget=' + element + ';load(widget,"/' + key + '")',
      'const widget=' + element + '.cloneNode();widget.' + attr + '="/' + key + '"',
      'const widget=' + element + ';Reflect.set(widget,"' + attr + '","/' + key + '")',
      'const load=(el,url)=>{el.' + attr + '=url};const widget=' + element + ';load(widget,"/' + key + '")',
    ]) {
      fs.writeFileSync(
        path.join(dist, 'index.html'),
        html + '<script>' + load + ';widget.rel="stylesheet";document.head.append(widget)</script>',
      );
      for (const execute of [false, true]) {
        assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + key });
        fs.writeFileSync(path.join(dist, key), '');
        assert.throws(() => box.run(execute), /Live code differs from dist/);
        fs.writeFileSync(path.join(dist, key), content);
        assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
        fs.writeFileSync(path.join(dist, used.Key), '');
        assert.deepEqual(box.run(execute), [unused]);
        fs.unlinkSync(path.join(dist, used.Key));
        fs.unlinkSync(path.join(dist, key));
      }
    }
    assert.deepEqual(box.removed, []);
  }
});

test('inline style set through a DOM property bag or a possible style attribute protects the background', t => {
  const used = object('_astro/paint.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const value = '"background-image:url(/_astro/paint.png)"';
  for (const source of [
    'Object.assign(document.body,{style:' + value + '})',
    'Reflect.set(document.body,"style",' + value + ')',
    'const options={style:' + value + '};Object.assign(document.createElement("div"),options)',
    'document.body.setAttributeNS(null,"style",' + value + ')',
    'document.body.setAttribute(window.flag?"style":"title",' + value + ')',
  ]) {
    fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + source + '</script>');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
    fs.writeFileSync(path.join(dist, used.Key), '');
    assert.deepEqual(box.run(true), [unused]);
    fs.unlinkSync(path.join(dist, used.Key));
  }
});

test('a CSS module import follows the stylesheet media type for extensionless module URLs', t => {
  const used = object('_astro/module.png');
  const unused = object('_astro/unused.png');
  const entry = 'theme';
  const box = fixture(t, [used, unused, object(entry)]);
  const dist = path.join(box.root, 'dist');
  box.client.contentType = k => (k === entry ? 'text/css; charset=utf-8' : 'application/octet-stream');
  fs.writeFileSync(path.join(dist, entry), 'body{background:url(/_astro/module.png)}');
  for (const load of [
    'import sheet from "/theme" with {type:"css"};document.adoptedStyleSheets=[sheet]',
    'import("/theme",{with:{type:"css"}}).then(m=>document.adoptedStyleSheets=[m.default])',
  ]) {
    fs.writeFileSync(path.join(dist, 'index.html'), html + '<script type="module">' + load + '</script>');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
    fs.writeFileSync(path.join(dist, used.Key), '');
    assert.deepEqual(box.run(true), [unused]);
    fs.unlinkSync(path.join(dist, used.Key));
  }
});

test('lazy image data URLs resolve relative to the document at the time of the DOM write', t => {
  const used = object('_astro/lazy.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const page = (value, base = '') =>
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      html +
        '<img data-src="' +
        value +
        '">' +
        base +
        '<script>const img=document.querySelector("img");img.src=img.dataset.src</script>',
    );
  for (const [value, base] of [['_astro/lazy.png'], ['./_astro/lazy.png'], ['lazy.png', '<base href="/_astro/">']]) {
    page(value, base);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  page('https://external.invalid/_astro/unused.png');
  assert.deepEqual(box.run(true), [unused]);
});

test('lazy responsive images protect each candidate before and after a base change', t => {
  const one = object('_astro/hero.png');
  const two = object('_astro/hero,large.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [one, two, unused]);
  const dist = path.join(box.root, 'dist');
  const page = (list, base = '') =>
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      html +
        '<img data-srcset="' +
        list +
        '">' +
        base +
        '<script>const i=document.querySelector("img");i.srcset=i.dataset.srcset</script>',
    );
  for (const [list, base] of [
    ['_astro/hero.png 1x,  _astro/hero,large.png 2x'],
    ['/_astro/hero.png, /_astro/hero,large.png 2x'],
    ['hero.png 400w, hero,large.png 800w', '<base href="/_astro/">'],
  ]) {
    page(list, base);
    for (const key of [one.Key, two.Key]) {
      for (const execute of [false, true])
        assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + key });
      fs.writeFileSync(path.join(dist, key), '');
    }
    assert.deepEqual(box.run(true), [unused]);
    for (const key of [one.Key, two.Key]) fs.unlinkSync(path.join(dist, key));
  }
  page('https://outside.invalid/_astro/hero.png 1x, https://outside.invalid/_astro/hero,large.png 2x');
  assert.deepEqual(
    box.run(),
    [one, two, unused].sort((a, b) => a.Key.localeCompare(b.Key, 'en')),
  );
  assert.deepEqual(box.removed, []);
});

test('the live program inventory protects files loaded through jQuery and other loaders', t => {
  const used = object('_astro/campaign.png');
  const unused = object('_astro/unused.png');
  const distKey = 'js/campaign.js';
  const box = fixture(t, [used, unused, object(distKey), object('js/unreferenced.js')]);
  const dist = path.join(box.root, 'dist');
  const live = 'new Image().src="/_astro/campaign.png"';
  const read = box.client.readAsset;
  box.client.readAsset = key => (key === distKey ? Buffer.from(live) : read(key));
  for (const loader of ['jQuery.getScript("/js/campaign.js")', 'loadCampaign("/js/campaign.js")']) {
    fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + loader + '</script>');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + distKey });
    fs.writeFileSync(path.join(dist, distKey), '');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), /Live code differs from dist: js\/campaign\.js/);
    fs.writeFileSync(path.join(dist, distKey), live);
    assert.throws(() => box.run(), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
    fs.writeFileSync(path.join(dist, used.Key), '');
    assert.deepEqual(box.run(true), [unused]);
    fs.unlinkSync(path.join(dist, distKey));
    fs.unlinkSync(path.join(dist, used.Key));
  }
  assert.deepEqual(box.removed, []);
});

test('explicit JavaScript loaders verify an extensionless response even with a generic media type', t => {
  const used = object('_astro/loaded.png');
  const box = fixture(t, [used, object('campaign')]);
  const dist = path.join(box.root, 'dist');
  fs.writeFileSync(path.join(dist, 'campaign'), 'new Image().src="/_astro/loaded.png"');
  for (const load of [
    'jQuery.getScript("/campaign")',
    '$.ajax({url:"/campaign",dataType:"script"})',
    '$.ajax("/campaign",{dataType:"script"})',
    '$.get("/campaign",()=>{},"script")',
  ]) {
    fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + load + '</script>');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
    fs.writeFileSync(path.join(dist, used.Key), '');
    assert.deepEqual(box.run(true), []);
    fs.unlinkSync(path.join(dist, used.Key));
  }
});

test('production import maps resolve at each public site and bucket document origin', t => {
  const used = object('_astro/mirror.mjs');
  const box = fixture(t, [used]);
  const dist = path.join(box.root, 'dist');
  for (const base of [
    'https://www.zvenfit.ru/',
    'https://zvenfit-frontend.storage.yandexcloud.net/',
    'http://zvenfit-frontend.website.yandexcloud.net/',
    'https://website.yandexcloud.net/zvenfit-frontend/',
  ]) {
    const url = new URL(used.Key, base).href;
    const map = { imports: { widget: '/_astro/app.js' }, scopes: { [base]: { widget: url } } };
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      html +
        '<script type="importmap">' +
        JSON.stringify(map) +
        '</script><script type="module">import "widget"</script>',
    );
    for (const execute of [false, true])
      assert.throws(() => box.run(execute, 'production'), {
        message: 'Incomplete dist: missing referenced asset ' + used.Key,
      });
    fs.writeFileSync(path.join(dist, used.Key), '');
    assert.deepEqual(box.run(true, 'production'), []);
    fs.unlinkSync(path.join(dist, used.Key));
  }
});

test('CSS properties in keyframes protect URLs independently of the animation API', t => {
  const used = object('_astro/motion.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const value = '"url(/_astro/motion.png)"';
  for (const js of [
    'document.body.animate([{backgroundImage:' + value + '}],1000)',
    'const frames={backgroundImage:["none",' + value + ']};new KeyframeEffect(document.body,frames,1000)',
    'const frame={maskImage:' + value + '};playCustomAnimation([frame])',
  ]) {
    fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + js + '</script>');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
    fs.writeFileSync(path.join(dist, used.Key), '');
    assert.deepEqual(box.run(true), [unused]);
    fs.unlinkSync(path.join(dist, used.Key));
  }
  assert.deepEqual(box.removed, []);
});

test('a dynamic SVG image is verified by the standalone XML dependency check', t => {
  const used = object('_astro/part.png');
  const unused = object('_astro/unused.png');
  const key = 'logo.svg';
  const box = fixture(t, [used, unused, object(key)]);
  const dist = path.join(box.root, 'dist');
  box.client.contentType = k => (k === key ? 'image/svg+xml' : 'application/octet-stream');
  const svg = body =>
    fs.writeFileSync(path.join(dist, key), '<svg xmlns="http://www.w3.org/2000/svg">' + body + '</svg>');
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    html + '<img id="hero"><script>document.getElementById("hero").src="/logo.svg"</script>',
  );
  svg('<path d="M0 0"/>');
  for (const execute of [false, true]) assert.deepEqual(box.run(execute), [used, unused]);
  svg('<image href="/_astro/part.png"/>');
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  svg('<script/>');
  assert.throws(() => box.run(true), /Cannot verify XML document/);
  assert.deepEqual(box.removed, []);
});

test('FontFace parses its CSS source list including local names and URL fallbacks', t => {
  const used = object('_astro/brand.woff2');
  const unused = object('_astro/unused.woff2');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const page = expr =>
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      html + '<script>const face=new FontFace("Brand",' + expr + ');document.fonts.add(face);face.load()</script>',
    );
  page('"local(Brand), url(_astro/brand.woff2) format(woff2)"');
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  page('"url(https://external.invalid/_astro/unused.woff2)"');
  assert.deepEqual(box.run(), [unused]);
  page('new Uint8Array(16)');
  assert.deepEqual(box.run(), [unused]);
  page('window.fontSource');
  for (const execute of [false, true]) assert.throws(() => box.run(execute), /computed FontFace source/);
});

test('a raster image assigned via getElementById allows planning for unrelated stale assets', t => {
  const unused = object('_astro/unused.png');
  const key = 'images/hero.png';
  const box = fixture(t, [unused, object(key)]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.join(dist, 'images'));
  fs.writeFileSync(path.join(dist, key), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  box.client.contentType = k => (k === key ? 'image/png' : 'application/octet-stream');
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    html + '<img id="hero"><script>document.getElementById("hero").src="/images/hero.png"</script>',
  );
  for (const execute of [false, true]) assert.deepEqual(box.run(execute), [unused]);
  assert.deepEqual(box.removed, []);
});

test('bound setProperty verifies the CSS at each use of the bound setter', t => {
  const used = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const page = source =>
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      html + '<script>const s=document.body.style;' + source + '</script>',
    );
  for (const source of [
    'const put=s.setProperty.bind(s);put("background-image","url(/_astro/old.png)")',
    'const put=s.setProperty.bind(s,"background-image");const alias=put;alias("url(/_astro/old.png)")',
    'const {setProperty:set}=s;const put=set.bind(s);put("background-image","url(/_astro/old.png)")',
    's.setProperty.call(s,"background-image","url(/_astro/old.png)")',
    's.setProperty.apply(s,["background-image","url(/_astro/old.png)"])',
  ]) {
    page(source);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  page('const put=s.setProperty.bind(s);put("color","red")');
  fs.unlinkSync(path.join(dist, used.Key));
  assert.deepEqual(box.run(), [used, unused]);
  page('const put=s.setProperty.bind(s);window.register(put)');
  assert.throws(() => box.run(true), /indirect CSSOM setter/);
});

test('inline SVG animation protects relative href and paint references', t => {
  const used = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const page = body =>
    fs.writeFileSync(path.join(dist, 'index.html'), html + '<svg width="40" height="40">' + body + '</svg>');
  for (const svg of [
    '<image width="40" height="40"><set attributeName="href" to="_astro/old.png" begin="0s"/></image>',
    '<image width="40" height="40"><animate attributeName="xlink:href" values="_astro/old.png;https://example.invalid/a.png"/></image>',
    '<rect><set attributeName="fill" to="url(_astro/old.png#ink)"/></rect>',
  ]) {
    page(svg);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  page(
    '<image><set attributeName="href" to="https://outside.invalid/_astro/unused.png"/></image><rect><set attributeName="fill" to="url(#local)"/></rect>',
  );
  assert.deepEqual(box.run(), [unused]);
});

test('cloned template contents resolve resources with the base active at insertion', t => {
  const used = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    '<head><template id="tile"><img src="old.png"></template><base href="/_astro/">' +
      html +
      '</head><body><script>document.body.append(document.getElementById("tile").content.cloneNode(true))</script></body>',
  );
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  assert.deepEqual(box.run(true, 'production'), [unused]);
  fs.writeFileSync(path.join(dist, 'index.html'), html + '<template><base href="/_astro/"></template>');
  assert.throws(() => box.run(true), /base URL inserted from a template/);
});

test('computed CSS appended to style elements stops both plans before reporting a referenced asset', t => {
  const stale = object('_astro/old.png');
  const box = fixture(t, [stale]);
  const page = path.join(box.root, 'dist/index.html');
  const write = source => fs.writeFileSync(page, html + '<style id="theme"></style><script>' + source + '</script>');
  for (const insert of [
    "document.querySelector('style').append(css)",
    "document.getElementById('theme').append(document.createTextNode(css))",
    "const node=document.createTextNode(css);document.querySelector('style').appendChild(node)",
    "document.getElementById('theme').append('body{color:', window.color, ';background:url(/_astro/old.png)}')",
  ]) {
    write("const css='body{color:'+window.color+';background:url(/_astro/old.png)}';" + insert);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /computed CSS stylesheet/);
  }
  assert.deepEqual(box.reports, []);
  write("document.querySelector('style').append('body{color:red}')");
  assert.deepEqual(box.run(true), [stale]);
  assert.deepEqual(box.removed, []);
});

test('CSSOM method defaults preserve used assets for object and array destructuring', t => {
  const used = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const page = source => fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + source + '</script>');
  for (const binding of [
    'const {fn="setProperty"}={}',
    'const {method:fn="setProperty"}={method:void 0}',
    'const [fn="setProperty"]=[,]',
    'const [fn="setProperty"]= [undefined]',
    'const {fn="unused"}={fn:"setProperty"}',
  ]) {
    page(binding + '; document.body.style[fn]("background-image", "url(/_astro/old.png)")');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  fs.unlinkSync(path.join(dist, used.Key));
  page(
    '{const undefined="getPropertyValue"; const {fn="setProperty"}={fn:undefined}; document.body.style[fn]("background", "url(/_astro/old.png)")}',
  );
  assert.deepEqual(box.run(true), [used, unused]);
  page('const {fn="setProperty"}=window.settings; document.body.style[fn]("background-image","url(/_astro/old.png)")');
  assert.throws(() => box.run(true), /computed CSSOM method/);
});

test('browser-sniffable or malformed content types on bucket-only documents stop planning', t => {
  const old = object('_astro/old.png');
  const box = fixture(t, [old, object('campaign')]);
  const read = box.client.readAsset;
  box.client.readAsset = key =>
    key === 'campaign' ? Buffer.from('<!doctype html><img src="/_astro/old.png">') : read(key);
  for (const type of [
    'application/unknown',
    ' UNKNOWN/unknown ; charset=utf-8',
    '*/*',
    'missing-subtype',
    'text/html, image/png',
    'text/plain; charset=utf-8, text/html',
  ]) {
    box.client.contentType = key => (key === 'campaign' ? type : 'application/octet-stream');
    for (const execute of [false, true]) assert.throws(() => box.run(execute, 'production'), /document.*campaign/);
  }
  assert.deepEqual(box.reports, []);
  box.client.contentType = () => 'application/octet-stream; note="one,two"';
  assert.deepEqual(box.run(true, 'production'), [old]);
  assert.deepEqual(box.removed, []);
});

test('fragment references inside standalone SVG styles do not retain the drawing itself', t => {
  const drawing = object('_astro/old.svg');
  const paint = object('_astro/paint.svg');
  const box = fixture(t, [drawing, paint]);
  const read = box.client.readAsset;
  let fill = '#ink';
  box.client.contentType = key => (key === drawing.Key ? 'image/svg+xml' : 'application/octet-stream');
  box.client.readAsset = key =>
    key === drawing.Key
      ? Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="ink"/></defs>' +
            '<style>.line{--ink:url(#ink);stroke:var(--ink)}</style><rect class="line" style="fill:url(' +
            fill +
            ')"/></svg>',
        )
      : read(key);
  for (const execute of [false, true]) assert.deepEqual(box.run(execute), [drawing, paint]);
  fill = 'paint.svg#ink';
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + paint.Key });
  fs.writeFileSync(path.join(box.root, 'dist', paint.Key), '');
  assert.deepEqual(box.run(true), [drawing]);
  fs.appendFileSync(path.join(box.root, 'dist/index.html'), '<img src="/_astro/old.svg"/>');
  assert.throws(() => box.run(true), { message: 'Incomplete dist: missing referenced asset ' + drawing.Key });
  assert.deepEqual(box.removed, []);
});

test('symlinks in the build stop both plans before an uploaded key can be listed as stale', t => {
  const old = object('_astro/old.png');
  const box = fixture(t, [old]);
  const dist = path.join(box.root, 'dist');
  for (const [key, target, type] of [
    [old.Key, 'app.js', 'file'],
    ['_astro/assets', '../js', 'dir'],
    ['_astro/missing', 'missing-target', 'file'],
  ]) {
    const link = path.join(dist, key);
    fs.symlinkSync(target, link, type);
    for (const execute of [false, true])
      assert.throws(
        () => box.run(execute),
        error => /symlink/i.test(error.message) && error.message.includes(key),
      );
    fs.unlinkSync(link);
  }
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.run(true), [old]);
  assert.deepEqual(box.removed, []);
});

test('directly accessible HTML objects outside the release page set stop both plans', t => {
  const used = object('_astro/old.png');
  for (const [key, type] of [
    ['campaign.htm', 'Text/HTML; charset=utf-8'],
    ['campaign', 'text/html'],
    ['campaign.HTML', 'text/html'],
    ['_astro/campaign.png', 'text/html'],
    ['legacy', 'application/xhtml+xml'],
  ]) {
    const box = fixture(t, [used, object(key)]);
    box.client.contentType = name => (name === key ? type : 'application/octet-stream');
    // Even a matching local file can be opened directly without any incoming link.
    if (key === 'campaign') fs.writeFileSync(path.join(box.root, 'dist', key), '<img src="/_astro/old.png">');
    for (const execute of [false, true])
      assert.throws(
        () => box.run(execute),
        error => error.message.includes(key) && /document|HTML/.test(error.message),
      );
    assert.deepEqual(box.reports, []);
    assert.deepEqual(box.removed, []);
  }
  const box = fixture(t, [used, object('campaign')]);
  box.client.contentType = key => (key === 'campaign' ? undefined : 'application/octet-stream');
  assert.throws(() => box.run(), /campaign/);
  box.client.contentType = () => 'image/png';
  assert.deepEqual(box.run(true), [used]);
});

test('navigating to a same-site SVG stops before its dependent image can become a candidate', t => {
  const used = object('_astro/poster.png');
  const box = fixture(t, [used, object('images/poster.svg'), object('poster')]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.join(dist, 'images'));
  const poster = '<svg xmlns="http://www.w3.org/2000/svg"><image href="/_astro/poster.png"/></svg>';
  fs.writeFileSync(path.join(dist, 'images/poster.svg'), poster);
  fs.writeFileSync(path.join(dist, 'poster'), poster);
  const requested = [];
  box.client.contentType = key => {
    requested.push(key);
    return key === 'poster' || key === 'images/poster.svg'
      ? 'image/svg+xml; charset=UTF-8'
      : 'application/octet-stream';
  };
  const index = path.join(dist, 'index.html');
  for (const tag of [
    '<a href="/images/poster.svg?download=1#photo">View</a>',
    '<area href="images/poster%2Esvg">',
    '<svg><a xlink:href="https://website.yandexcloud.net/zvenfit-frontend-staging/images/poster.svg">View</a></svg>',
    '<a href="poster.svg">View</a><base href="/images/">',
    '<form action="/poster"></form>',
  ]) {
    fs.writeFileSync(index, html + tag);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify .*document/);
  }
  assert.ok(requested.includes('poster'));
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.removed, []);
  fs.writeFileSync(index, html + '<img src="/images/poster.svg"><a href="https://outside.invalid/poster.svg">View</a>');
  for (const execute of [false, true]) assert.throws(() => box.run(execute), /missing referenced asset/);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), []);
});

test('an unlinked standalone SVG protects resources reached from its direct object URL', t => {
  const used = object('_astro/nested/old.png');
  const unused = object('_astro/unrelated.png');
  for (const [key, type] of [
    ['images/archive.svg', 'image/svg+xml'],
    ['archive', 'application/xml'],
  ]) {
    const box = fixture(t, [used, unused, object(key)]);
    const original = box.client.readAsset;
    const href = '../_astro/nested/old.png';
    const drawing = body => '<svg xmlns="http://www.w3.org/2000/svg">' + body + '</svg>';
    let source = drawing('<image href="' + href + '"/>');
    box.client.contentType = k => (k === key ? type : 'application/octet-stream');
    box.client.readAsset = k => (k === key ? Buffer.from(source) : original(k));
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), /missing referenced asset _astro\/nested\/old.png/);
    assert.deepEqual(box.reports, []);
    fs.mkdirSync(path.join(box.root, 'dist/_astro/nested'));
    fs.writeFileSync(path.join(box.root, 'dist', used.Key), '');
    assert.deepEqual(box.run(true), [unused]);
    source = drawing('<script>load()</script>');
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify.*document/);
    source = drawing('<path d="M0 0L1 1" fill="#fff"/>');
    assert.deepEqual(box.run(), [unused]);
    assert.deepEqual(box.removed, []);
  }
});

test('XML references also resolve from a direct path-style storage URL', t => {
  const old = object('_astro/old.png');
  const box = fixture(t, [old, object('images/poster.svg'), object('sitemap.xml')]);
  const read = box.client.readAsset;
  let href = '/zvenfit-frontend/_astro/old.png';
  let loc = 'https://zvenfit.ru/';
  box.client.readAsset = key => {
    if (key === 'images/poster.svg')
      return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><image href="' + href + '"/></svg>');
    if (key === 'sitemap.xml')
      return Buffer.from(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>' + loc + '</loc></url></urlset>',
      );
    return read(key);
  };
  box.client.contentType = key =>
    key.endsWith('.svg') ? 'image/svg+xml' : key.endsWith('.xml') ? 'application/xml' : 'application/octet-stream';
  for (const execute of [false, true])
    assert.throws(() => box.run(execute, 'production'), /missing referenced asset _astro\/old.png/);
  href = 'https://other.invalid/_astro/old.png';
  assert.deepEqual(box.run(true, 'production'), [old]);
  loc = 'https://zvenfit.ru/_astro/old.png';
  for (const execute of [false, true])
    assert.throws(() => box.run(execute, 'production'), /missing referenced asset _astro\/old.png/);
  assert.deepEqual(box.removed, []);
});

test('SVG presentation attributes resolve paint, filter and marker URLs against the document base', t => {
  const paint = object('_astro/used.svg');
  const stale = object('_astro/unused.svg');
  const box = fixture(t, [paint, stale]);
  const dist = path.join(box.root, 'dist');
  const index = path.join(dist, 'index.html');
  for (const [base, attrs] of [
    ['', 'fill="url(_astro/used.svg#brand)"'],
    ['<base href="/_astro/">', 'stroke="URL(&quot;used.svg#ink&quot;) red"'],
    ['', 'filter="var(--effect, url(_astro/used.svg#blur))"'],
    ['', 'marker-end="url(_astro/used.svg#end)"'],
    ['', String.raw`fill="u\72l('_astro/used.svg#brand')"`],
  ]) {
    fs.writeFileSync(index, base + html + '<svg><path ' + attrs + '></path></svg>');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), /missing referenced asset _astro\/used.svg/);
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, paint.Key), '');
  assert.deepEqual(box.run(true), [stale]);
  fs.unlinkSync(path.join(dist, paint.Key));
  fs.writeFileSync(
    index,
    '<base href="/_astro/">' +
      html +
      '<svg><path fill="url(#local)" stroke="url(https://outside.invalid/used.svg#color)"/></svg>',
  );
  assert.deepEqual(box.run(true), [stale, paint]);
  assert.deepEqual(box.removed, []);
});

test('active data imports in CSS and JavaScript stop both plans, including transitive imports', t => {
  const used = object('_astro/poster.png');
  const box = fixture(t, [used, object('js/entry.js'), object('css/theme.css')]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.join(dist, 'css'));
  const css =
    'data:text/css;base64,' +
    Buffer.from('g{background:url(https://staging.zvenfit.ru/_astro/poster.png)}').toString('base64');
  const js = 'data:text/javascript,' + encodeURIComponent('fetch("https://staging.zvenfit.ru/_astro/poster.png")');
  for (const [tag, stylesheet = '', module = ''] of [
    [`<style>@import url("${css}");</style>`],
    [`<script type="module">import "${js}"</script>`],
    ['<link rel="stylesheet" href="/css/theme.css">', `@import "${css}";`],
    ['<script type="module" src="/js/entry.js"></script>', '', `import("${js}");`],
  ]) {
    fs.writeFileSync(path.join(dist, 'css/theme.css'), stylesheet);
    fs.writeFileSync(path.join(dist, 'js/entry.js'), module);
    fs.writeFileSync(path.join(dist, 'index.html'), html + tag);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify data: .*dependency/);
  }
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.removed, []);
  fs.writeFileSync(path.join(dist, 'js/entry.js'), '');
  fs.writeFileSync(path.join(dist, 'css/theme.css'), 'g {background:url(data:image/png;base64,iVBORw0KGgo=)}');
  fs.writeFileSync(path.join(dist, 'index.html'), html + '<link rel="stylesheet" href="/css/theme.css">');
  assert.deepEqual(box.run(true), [used]);
});

test('javascript navigation URLs stop both plans even with HTML entities and mixed case', t => {
  const box = fixture(t, [object('_astro/used.png')]);
  for (const tag of [
    `<a href="javascript:void fetch('/_astro/used.png')">Open</a>`,
    `<a href="JaVa&#9;ScRiPt:void fetch('/_astro/used.png')">Open</a>`,
    `<svg><a xlink:href="javascript:void fetch('/_astro/used.png')"></a></svg>`,
  ]) {
    fs.writeFileSync(path.join(box.root, 'dist/index.html'), html + tag);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /javascript: URL/);
  }
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.removed, []);
});

test('active document URL schemes stop planning while an inline image stays usable', t => {
  const stale = object('_astro/used.png');
  const box = fixture(t, [stale]);
  const file = path.join(box.root, 'dist/index.html');
  for (const [tag, error] of [
    ['<a href="data:text/html,document">Open</a>', /data: URL/],
    ['<a href="vbscript:example">Open</a>', /vbscript: URL/],
    ['<base href="vbscript:example">', /document base/],
    ['<base href="data:text/html,document">', /document base/],
  ]) {
    fs.writeFileSync(file, tag + html);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), error);
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(file, html + '<img src="data:image/png;base64,iVBORw0KGgo=">');
  assert.deepEqual(box.run(true), [stale]);
  assert.deepEqual(box.removed, []);
});

test('staging verifies relative dependencies on the slashless and directory routes of each index', t => {
  const used = object('_astro/used.png');
  const stale = object('_astro/stale.png');
  const key = 'contacts/platforms/index.html';
  const box = fixture(t, [used, stale, object(key)]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.dirname(path.join(dist, key)), { recursive: true });
  fs.writeFileSync(path.join(dist, key), '<img src="../_astro/used.png">');
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), /missing referenced asset _astro\/used.png/);
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [stale]);
  assert.deepEqual(box.removed, []);
});

test('404 dependencies must be independent of the arbitrary missing URL, including scripts and styles', t => {
  const used = object('_astro/nested/used.png');
  const box = fixture(t, [used]);
  const dist = path.join(box.root, 'dist');
  const file = path.join(dist, '404.html');
  for (const fragment of [
    '<img src="used.png">',
    '<style>.error { background: url(../../../used.png) }</style>',
    '<base href="./nested/"><img src="used.png">',
    '<script type="module">import "./entry.js";</script>',
    '<script>fetch("used.png")</script>',
    '<script type="importmap">{"imports":{"widget":"./entry.js"}}</script>',
    '<script type="importmap">{"scopes":{"/offer/":{"widget":"/_astro/used.js"}}}</script>',
    '<base href="https:#top"><img src="used.png">',
    '<img src="used.png"><base href="/">',
  ]) {
    fs.writeFileSync(file, fragment);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /404/);
  }
  fs.writeFileSync(path.join(dist, '_astro/app.js'), 'fetch("../nested/used.png")');
  fs.writeFileSync(file, '<script src="/_astro/app.js"></script>');
  assert.throws(() => box.run(true), /404/);
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, '_astro/app.js'), '');
  fs.writeFileSync(file, '<base href="/images/"><img src="used.png"><a href="#top">Top</a>');
  assert.deepEqual(box.run(true), [used]);
  assert.deepEqual(box.removed, []);
});

test('production HTTP links use the CDN redirect for the same host and default port', t => {
  const stale = object('_astro/old.pdf');
  const box = fixture(t, [stale]);
  const file = path.join(box.root, 'dist/index.html');
  fs.writeFileSync(file, html + '<a href="http://zvenfit.ru:80/_astro/old.pdf">Schedule</a>');
  for (const execute of [false, true]) {
    assert.throws(() => box.run(execute, 'production'), /missing referenced asset _astro\/old.pdf/);
  }
  assert.deepEqual(box.run(false, 'staging'), [stale]);
  fs.writeFileSync(file, html + '<a href="http://zvenfit.ru:8000/_astro/old.pdf">Other origin</a>');
  assert.deepEqual(box.run(false, 'production'), [stale]);
});

test('a live-only reference on another HTML page stops execute before any delete', t => {
  const box = fixture(t, [object('_astro/old.js')]);
  box.client.readHtml = key => ({
    release,
    html: Buffer.from(key === '404.html' ? '<img srcset="/_astro/app.js, &#47;_astro/old.js">' : html),
  });
  assert.throws(() => box.run(true), /Live HTML differs from dist: 404\.html/);
  assert.deepEqual(box.removed, []);
});

test('live-only relative CSS on the home page stops planning and deletion', t => {
  const box = fixture(t, [object('_astro/hero-old.png')]);
  const read = box.client.readHtml;
  box.client.readHtml = key =>
    key === 'index.html'
      ? { release, html: Buffer.from(html + '<style>.hero{background:url(_astro/hero-old.png)}</style>') }
      : read(key);
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), /Live HTML differs from dist: index\.html/);
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.removed, []);
});

test('identical pages resolve inline CSS against the document base and protect the whole key', t => {
  const box = fixture(t, [object('_astro/(old),file.png')]);
  const file = path.join(box.root, 'dist/index.html');
  for (const use of [
    '<style>.hero{background:url("(old),file.png")}</style>',
    `<div style='background:url("(old),file.png")'></div>`,
    '<script src="(old),file.png"></script>',
  ]) {
    fs.writeFileSync(file, '<head><base href="/_astro/"></head>' + html + use);
    assert.throws(() => box.run(true), /Incomplete dist: missing referenced asset _astro\/\(old\),file\.png/);
  }
  assert.deepEqual(box.removed, []);
});

test('quoted CSS imports and image-set URLs must exist in the rebuilt site', t => {
  const box = fixture(t, [object('_astro/old.css')]);
  for (const rule of ['@import "_astro/old.css" screen;', '.hero{background-image:image-set("_astro/old.css" 1x)}']) {
    fs.writeFileSync(path.join(box.root, 'dist/index.html'), html + '<style>' + rule + '</style>');
    for (const execute of [false, true]) {
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset _astro/old.css' });
    }
  }
  assert.deepEqual(box.reports, []);
});

test('opaque CSS conditionals with resource tokens stop both plans for ordinary properties', t => {
  const stale = object('_astro/old.png');
  const box = fixture(t, [stale]);
  const css = path.join(box.root, 'dist/_astro/live.css');
  for (const image of ['url(old.png)', 'url("old.png")', 'image-set("old.png" 1x)']) {
    fs.writeFileSync(css, 'body{background:if(supports(display:grid):' + image + '; else:none)}');
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify CSS/);
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(css, 'body{color:if(supports(display:grid):red;else:blue)}');
  assert.deepEqual(box.run(true), [stale]);
});

test('CSSOM setProperty values protect URLs in inline and linked scripts', t => {
  const used = object('_astro/old.png');
  const stale = object('_astro/unused.png');
  const box = fixture(t, [used, stale]);
  const dist = path.join(box.root, 'dist');
  const css = path.join(dist, '_astro/live.css');
  const script = path.join(dist, '_astro/app.js');
  const page = path.join(dist, 'index.html');
  for (const [source, style] of [
    ['document.body.style.setProperty("background-image", "url(/_astro/old.png)")', ''],
    [`document.body.style.setProperty("background-image", 'url("/_astro/old.png")')`, ''],
    ['document.body.style.backgroundImage = "url(/_astro/old.png)"', ''],
    ['document.body.style.cssText = "color:red;background:url(/_astro/old.png)"', ''],
    ['document.body.setAttribute("style", "background:url(/_astro/old.png)")', ''],
    ['document.body.style.setProperty("--hero", "url(old.png)")', 'body{background:var(--hero)}'],
    [
      `const value='"old.png"'; document.body.style.setProperty("--hero",value)`,
      'body{background:image-set(var(--hero) 1x)}',
    ],
  ]) {
    fs.writeFileSync(css, style);
    for (const inline of [true, false]) {
      fs.writeFileSync(script, inline ? '' : source);
      fs.writeFileSync(page, html + (inline ? '<script>' + source + '</script>' : ''));
      for (const execute of [false, true])
        assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
    }
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  for (const execute of [false, true]) assert.deepEqual(box.run(execute), [stale]);
  fs.writeFileSync(
    script,
    'document.body.style.setProperty("background","url(https://external.invalid/_astro/unused.png)")',
  );
  assert.deepEqual(box.run(true), [stale]);
  fs.writeFileSync(script, 'document.body.style.setProperty("background", dark ? "url(/_astro/unused.png)" : "none")');
  for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify a computed CSSOM resource/);
});

test('direct inline style assignments and inserted rules preserve their asset URLs', t => {
  const used = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const index = path.join(dist, 'index.html');
  for (const source of [
    'document.body.style = "background-image:url(/_astro/old.png)"',
    'const style = "background:url(/_astro/old.png)"; document.body["style"] = style',
    'document.styleSheets[0].insertRule("body {background:url(old.png)}")',
    'const rule = "body {--hero:url(old.png); background:var(--hero)}"; document.styleSheets[0].insertRule(rule, 0)',
  ]) {
    fs.writeFileSync(index, html + '<link rel="stylesheet" href="/_astro/live.css"><script>' + source + '</script>');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  fs.writeFileSync(index, html + '<script>document.styleSheets[0].insertRule(window.rule)</script>');
  for (const execute of [false, true]) assert.throws(() => box.run(execute), /computed CSSOM/);
  assert.deepEqual(box.removed, []);
});

test('appending to cssText checks the appended declarations before planning', t => {
  const used = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const page = source => fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + source + '</script>');
  page('document.body.style.cssText += ";background:url(/_astro/old.png)"');
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  page('document.body.style.cssText += window.declarations');
  for (const execute of [false, true]) assert.throws(() => box.run(execute), /computed CSSOM/);
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  page('const extra="background:url(/_astro/old.png)"; document.body.style.cssText += extra');
  assert.deepEqual(box.run(true), [unused]);
});

test('HTML inserted by scripts resolves resource attributes against the document base', t => {
  const used = object('_astro/old.png');
  const unused = object('_astro/unrelated.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const page = path.join(dist, 'index.html');
  fs.writeFileSync(path.join(dist, '404.html'), '<link href="/_astro/live.css">');
  for (const source of [
    `document.body.innerHTML = '<img src="/_astro/old.png">'`,
    `document.body.innerHTML = '<img alt="2 < 3" src="/_astro/old.png">'`,
    `const key="src"; const html='<img '+key+'="old&#46;png">'; document.body.insertAdjacentHTML("beforeend",html)`,
    `document.body.innerHTML = '<img alt="' + title + '" src="old.png">'`,
    `document.body.innerHTML = '<img src="old.png" alt="' + title + '">'`,
    `document.body.innerHTML = dark ? '<img srcset="old.png 2x">' : "<b>ok</b>"`,
  ]) {
    fs.writeFileSync(page, '<base href="/_astro/">' + html);
    fs.writeFileSync(path.join(dist, '_astro/app.js'), source);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  fs.writeFileSync(
    path.join(dist, '_astro/app.js'),
    `document.body.innerHTML='<img src="https://outside.invalid/_astro/unrelated.png">' `,
  );
  assert.deepEqual(box.run(), [unused]);
  assert.deepEqual(box.removed, []);
});

test('HTML assembled by joining an array retains complete resource attributes', t => {
  const old = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [old, unused]);
  const dist = path.join(box.root, 'dist');
  const cases = [
    `document.body.innerHTML=['<img src="/_astro/old.png"', 'alt="Poster">'].join(' ')`,
    `document.body.innerHTML='<im'.concat('g src="/_as','tro/old.png">')`,
    `const parts=['<im','g src="','/_as','tro/old.png">']; document.body.insertAdjacentHTML("beforeend",parts.join(''))`,
  ];
  for (const source of cases) {
    fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + source + '</script>');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + old.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, old.Key), '');
  assert.deepEqual(box.run(true), [unused]);
});

test('joined HTML retains a fixed src when a separate attribute is dynamic', t => {
  const old = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [old, unused]);
  const dist = path.join(box.root, 'dist');
  for (const expr of [
    `['<img src="/_astro/old.png"', 'alt="'+document.title+'">'].join(' ')`,
    `['<img src="/_as','tro/old.png" alt="',window.label,'">'].join('')`,
    `'<img alt="'.concat(window.label,'" src="/_as','tro/old.png">')`,
  ]) {
    fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>document.body.innerHTML=' + expr + '</script>');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + old.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, old.Key), '');
  assert.deepEqual(box.run(true), [unused]);
});

test('partially computed stylesheets written to a queried element stop before listing candidates', t => {
  const old = object('_astro/old.png');
  const box = fixture(t, [old]);
  const page = path.join(box.root, 'dist/index.html');
  for (const property of ['textContent', 'innerHTML', 'innerText']) {
    for (const rules of [
      '`body{background:url(/_astro/old.png);color:${window.color}}`',
      '`body{color:${window.color};background:url(/_astro/old.png)}`',
    ]) {
      fs.writeFileSync(
        page,
        html +
          '<style id="theme"></style><script>document.getElementById("theme").' +
          property +
          '=' +
          rules +
          '</script>',
      );
      for (const execute of [false, true]) assert.throws(() => box.run(execute), /computed CSS stylesheet/);
    }
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(page, html + '<script>document.body.textContent=`Color: ${window.color}`</script>');
  assert.deepEqual(box.run(), [old]);
});

test('production HTML protects assets addressed from its public path-style storage URL', t => {
  const old = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [old, unused]);
  const dist = path.join(box.root, 'dist');
  for (const ref of ['/zvenfit-frontend/_astro/old.png', '../zvenfit-frontend/_astro/old.png']) {
    fs.writeFileSync(path.join(dist, 'index.html'), html + '<img src="' + ref + '">');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute, 'production'), {
        message: 'Incomplete dist: missing referenced asset ' + old.Key,
      });
  }
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    html + '<script>fetch(new URL("/zvenfit-frontend/_astro/old.png", location.origin))</script>',
  );
  for (const execute of [false, true])
    assert.throws(() => box.run(execute, 'production'), {
      message: 'Incomplete dist: missing referenced asset ' + old.Key,
    });
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, old.Key), '');
  assert.deepEqual(box.run(true, 'production'), [unused]);
});

test('an unresolved filename in a generated HTML asset URL stops both plans', t => {
  const used = object('_astro/old.png');
  const box = fixture(t, [used]);
  fs.writeFileSync(
    path.join(box.root, 'dist/index.html'),
    html + '<script>document.body.innerHTML = `<img src="/_astro/\${which}">`</script>',
  );
  for (const execute of [false, true]) assert.throws(() => box.run(execute), /computed asset URL/);
  assert.deepEqual(box.reports, []);
  const page = path.join(box.root, 'dist/index.html');
  fs.writeFileSync(
    page,
    html + '<script>document.body.innerHTML = `<img src="/_astro/old.png?v=\${version}">`</script>',
  );
  assert.throws(() => box.run(true), /missing referenced asset _astro\/old.png/);
  fs.writeFileSync(
    page,
    html + '<script>document.body.innerHTML = `<img src="https://outside.invalid/_astro/\${name}">`</script>',
  );
  assert.deepEqual(box.run(true), [used]);
  assert.deepEqual(box.removed, []);
});

test('constructed and DOM stylesheets retain images loaded from their CSS text', t => {
  const used = object('_astro/old.png');
  const unused = object('_astro/unrelated.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const page = source =>
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      '<base href="/_astro/">' + html + '<script>' + source + '</script>',
    );
  for (const source of [
    'const sheet=new CSSStyleSheet(); sheet.replaceSync(css); document.adoptedStyleSheets=[sheet]',
    'const sheet=new CSSStyleSheet(); sheet.replace(css).then(() => document.adoptedStyleSheets=[sheet])',
    'const el=document.createElement("style"); el.textContent=css; document.head.append(el)',
  ]) {
    page('const css="body{background:url(old.png)}";' + source);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  page('const el=document.createElement("style"); el.textContent=window.rules; document.head.append(el)');
  assert.throws(() => box.run(), /computed CSS/);
  page('const value="ordinary".replace("a", "o").replace(window.pattern); document.title=value');
  assert.deepEqual(box.run(true), [unused]);
  assert.deepEqual(box.removed, []);
});

test('stylesheet text is recognized with an ambiguous DOM receiver or stylesheet method', t => {
  const old = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [old, unused]);
  const dist = path.join(box.root, 'dist');
  const cases = [
    'document.getElementById("theme").innerHTML=rules',
    'const {how}={how:"replaceSync"}; const sheet=new CSSStyleSheet(); sheet[how](rules); document.adoptedStyleSheets=[sheet]',
    'const el=document.createElement("style"); el.append(rules); document.head.append(el)',
    'const how=window.asyncCSS?"replace":"replaceSync"; const sheet=new CSSStyleSheet(); sheet[how](rules); document.adoptedStyleSheets=[sheet]',
  ];
  for (const source of cases) {
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      html +
        '<style id="theme"></style><script>const rules="body{background:url(/_astro/old.png)}";' +
        source +
        '</script>',
    );
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + old.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, old.Key), '');
  assert.deepEqual(box.run(true), [unused]);
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    html +
      '<script>const method=flag?"replaceSync":"insertRule"; const s=new CSSStyleSheet(); s[method](unknownRules)</script>',
  );
  assert.throws(() => box.run(true), /computed CSSOM/);
});

test('CSSOM looks up computed member names in their lexical scope', t => {
  const used = object('_astro/old.png');
  const unrelated = object('_astro/unrelated.png');
  const box = fixture(t, [used, unrelated]);
  const dist = path.join(box.root, 'dist');
  const page = source => fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + source + '</script>');
  for (const source of [
    'const key="css"+"Text"; document.body.style[key] += ";background:url(/_astro/old.png)"',
    'const method="insertRule"; document.styleSheets[0][method]("body{background:url(/_astro/old.png)}")',
    'const {fn:method}={fn:"setProperty"}; document.body.style[method]("background","url(/_astro/old.png)")',
    'const key="unused"; {const key="setProperty"; document.body.style[key]("background", "url(/_astro/old.png)")}',
  ]) {
    page(source);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [unrelated]);
  assert.deepEqual(box.removed, []);
});

test('unresolved CSSOM choices check resources in named constant branches', t => {
  const used = object('_astro/old.png');
  const box = fixture(t, [used]);
  const script = path.join(box.root, 'dist/_astro/app.js');
  for (const definition of [
    'const hero="url(/_astro/old.png)"',
    'const path="/_astro/old.png"; const css="url("+path+")"; const hero=css',
  ]) {
    fs.writeFileSync(
      script,
      definition + '; document.body.style.setProperty("background-image", wide ? hero : "none")',
    );
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), /Cannot verify a computed CSSOM resource/);
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(script, 'const hero="red"; document.body.style.setProperty("color", wide ? hero : "blue")');
  assert.deepEqual(box.run(true), [used]);
});

test('style writes through lexical aliases preserve the same assets as direct assignments', t => {
  const used = object('_astro/old.png');
  const stale = object('_astro/unused.png');
  const box = fixture(t, [used, stale]);
  const dist = path.join(box.root, 'dist');
  const script = path.join(dist, '_astro/app.js');
  for (const source of [
    'const style=document.body.style; style.backgroundImage="url(/_astro/old.png)"',
    'const style=document.body.style; const alias=style; alias["cssText"]="color:red;background:url(/_astro/old.png)"',
    'const {style: inline}=document.body; inline.backgroundImage="url(/_astro/old.png)"',
  ]) {
    fs.writeFileSync(script, source);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [stale]);
  fs.writeFileSync(
    script,
    'const style=document.body.style; {const style={}; style.backgroundImage="url(/_astro/unused.png)"}',
  );
  assert.deepEqual(box.run(true), [stale]);
});

test('DOM style receivers protect static image URLs after mutable or conditional selection', t => {
  const used = object('_astro/old.png');
  const stale = object('_astro/unused.png');
  const box = fixture(t, [used, stale]);
  const dist = path.join(box.root, 'dist');
  const script = path.join(dist, '_astro/app.js');
  for (const init of [
    'let style=document.body.style',
    'const style=wide ? document.body.style : document.documentElement.style',
    'let style; if(wide) style=document.body.style; else style={}',
    'const style=getStyleFromOtherScript()',
  ]) {
    fs.writeFileSync(script, init + '; style.backgroundImage="url(/_astro/old.png)"');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [stale]);
  fs.writeFileSync(script, '{let model={}; model.backgroundImage="url(/_astro/unused.png)"}');
  assert.deepEqual(box.run(true), [stale]);
});

test('a plain-object fallback cannot hide a DOM style receiver', t => {
  const used = object('_astro/old.png');
  const stale = object('_astro/unused.png');
  const box = fixture(t, [used, stale]);
  const dist = path.join(box.root, 'dist');
  const page = path.join(dist, 'index.html');
  // The element exists. The browser takes the style branch even if TypeScript infers {}.
  for (const expression of ['el?.style ?? {}', 'el.style || {}', 'el ? el.style : {}']) {
    fs.writeFileSync(
      page,
      html +
        '<body id="hero"><script>const el=document.getElementById("hero"); const style=' +
        expression +
        '; style.backgroundImage="url(/_astro/old.png)"</script></body>',
    );
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  fs.writeFileSync(
    page,
    html +
      '<script>{const data={}; data.backgroundImage="url(/_astro/old.png)"; Object.assign(document.body.style, data); data.color="red"}</script>',
  );
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [stale]);
});

test('CSS custom property URLs follow the stylesheet consuming var(), including strings and aliases', t => {
  const used = object('_astro/old.png');
  const stale = object('_astro/unused.png');
  const box = fixture(t, [used, stale, object('css/vars.css')]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.join(dist, 'css'));
  // The consuming stylesheet is visited first. Definitions may come from a later sheet.
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    html + '<link rel="stylesheet" href="/_astro/live.css"><link rel="stylesheet" href="/css/vars.css">',
  );
  for (const [declarations, use] of [
    ['--cover: url(old.png)', 'var(--cover)'],
    ['--source: "old.png"; --cover: var(--source)', 'image-set(var(--cover) 1x)'],
    ['--cover: var(--unset, url(old.png))', 'var(--cover)'],
  ]) {
    fs.writeFileSync(path.join(dist, 'css/vars.css'), ':root{' + declarations + '; --unused:url(unused.png)}');
    fs.writeFileSync(path.join(dist, '_astro/live.css'), 'body{background-image:' + use + '}');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  fs.writeFileSync(
    path.join(dist, 'css/vars.css'),
    '@property --cover{syntax:"*";inherits:false;initial-value:"old.png"}',
  );
  fs.writeFileSync(path.join(dist, '_astro/live.css'), 'body{background:image-set(var(--cover) 1x)}');
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  for (const execute of [false, true]) assert.deepEqual(box.run(execute), [stale]);

  fs.writeFileSync(path.join(dist, 'css/vars.css'), ':root{--cover: if(style(--flag: 1): "unused.png"; else: none)}');
  for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify CSS custom property/);
});

test('inline var() uses the document base while an earlier CSS import keeps its own URL', t => {
  const used = object('_astro/old.png');
  const box = fixture(t, [used, object('vars.css')]);
  const dist = path.join(box.root, 'dist');
  fs.writeFileSync(path.join(dist, 'vars.css'), ':root{--cover: url(old.png)}');
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    html + '<style>@import "vars.css";</style><div style="background: var(--cover)"></div><base href="/_astro/">',
  );
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), []);
});

test('HTML background attributes protect relative images on body and table elements', t => {
  const used = object('_astro/old.png');
  const stale = object('_astro/unused.png');
  const box = fixture(t, [used, stale]);
  const dist = path.join(box.root, 'dist');
  const missing = { message: 'Incomplete dist: missing referenced asset ' + used.Key };
  const rows = '<tr><td></td><th></th></tr>';
  const table = '<table><thead>' + rows + '</thead><tbody>' + rows + '</tbody><tfoot>' + rows + '</tfoot></table>';
  for (const tag of ['body', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']) {
    const markup = ('<body>' + table).replace('<' + tag + '>', '<' + tag + ' background="_astro/old.png">');
    fs.writeFileSync(path.join(dist, 'index.html'), html + markup);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), missing);
  }
  fs.writeFileSync(path.join(dist, 'index.html'), html + '<table background="old.png"></table><base href="/_astro/">');
  for (const execute of [false, true]) assert.throws(() => box.run(execute), missing);
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(path.join(dist, used.Key), '');
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    html + '<body background="_astro/old.png"><div background="_astro/unused.png"></div>',
  );
  for (const execute of [false, true]) assert.deepEqual(box.run(execute), [stale]);
});

test('absolute storage URLs protect only the selected site bucket', t => {
  const candidate = object('_astro/old.css');
  const box = fixture(t, [candidate]);
  const file = path.join(box.root, 'dist/index.html');
  const filename = '_astro/old.css';
  for (const base of [
    'https://storage.yandexcloud.net/zvenfit-frontend-staging/',
    'https://zvenfit-frontend-staging.storage.yandexcloud.net/',
    'https://zvenfit-frontend-staging.website.yandexcloud.net/',
  ]) {
    fs.writeFileSync(file, html + `<link href="${base}${filename}">`);
    assert.throws(() => box.run(true), { message: 'Incomplete dist: missing referenced asset ' + filename });
  }
  fs.writeFileSync(file, html + `<img src="https://storage.yandexcloud.net/another-site/${filename}">`);
  assert.deepEqual(box.run(true), [candidate]);
});

test('both website endpoints protect production assets over HTTP and HTTPS', t => {
  const used = object('_astro/used.png');
  const box = fixture(t, [used]);
  const file = path.join(box.root, 'dist/index.html');
  for (const protocol of ['http:', 'https:']) {
    for (const hostAndPath of [
      'zvenfit-frontend.website.yandexcloud.net/',
      'website.yandexcloud.net/zvenfit-frontend/',
    ]) {
      fs.writeFileSync(file, html + `<a href="${protocol}//${hostAndPath}${used.Key}">Image</a>`);
      for (const execute of [false, true]) {
        assert.throws(() => box.run(execute, 'production'), /missing referenced asset _astro\/used.png/);
      }
    }
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(file, html + '<a href="https://website.yandexcloud.net/another-bucket/_astro/used.png">Image</a>');
  assert.deepEqual(box.run(true, 'production'), [used]);
  assert.deepEqual(box.removed, []);
});

test('emitted CSS resolves relative dependencies against the stylesheet directory', t => {
  const image = object('_astro/nested/old.png');
  const css = object('_astro/nested/nested.css');
  const stale = object('_astro/unused.js');
  const box = fixture(t, [image, css, stale]);
  const assets = path.join(box.root, 'dist/_astro');
  fs.mkdirSync(path.join(assets, 'nested'));
  fs.writeFileSync(path.join(assets, 'live.css'), '@import "nested/nested.css";');
  fs.writeFileSync(path.join(assets, 'nested/nested.css'), '.hero{background:url(old.png)}');
  for (const execute of [false, true]) {
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + image.Key });
  }
  fs.writeFileSync(path.join(assets, 'nested/old.png'), '');
  assert.deepEqual(box.run(true), [stale]);
});

test('metadata and inline JSON preserve the origin and bucket of an asset URL', t => {
  const candidate = object('_astro/share.png');
  const box = fixture(t, [candidate]);
  const file = path.join(box.root, 'dist/index.html');
  const documents = url => [
    `<meta property="og:image" content="${url}">`,
    `<script type="application/ld+json">{"image":"${url}"}</script>`,
  ];
  for (const markup of documents('https://storage.yandexcloud.net/zvenfit/v2/_astro/share.png')) {
    fs.writeFileSync(file, html + markup);
    assert.deepEqual(box.run(true), [candidate]);
  }
  for (const markup of documents('https://storage.yandexcloud.net/zvenfit-frontend-staging/_astro/share.png')) {
    fs.writeFileSync(file, html + markup);
    assert.throws(() => box.run(true), { message: 'Incomplete dist: missing referenced asset ' + candidate.Key });
  }
});

test('classic JavaScript asset URLs must exist in the build before cleanup can proceed', t => {
  const used = object('_astro/archived-picture.png');
  const stale = object('_astro/unused.png');
  const box = fixture(t, [used, stale]);
  const dist = path.join(box.root, 'dist');
  const source = path.join(dist, '_astro/app.js');
  const src = 'new Image().src = "/_astro/archived-picture.png";';
  for (const js of [
    src,
    'fetch(`/_astro/archived-picture.png?v=2`)',
    String.raw`fetch("\x2f_astro/archived-picture.png")`,
  ]) {
    fs.writeFileSync(source, js);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  fs.writeFileSync(
    source,
    '/* "/_astro/archived-picture.png" */ fetch("https://another.invalid/_astro/archived-picture.png")',
  );
  assert.deepEqual(box.run(true), [used, stale]);
  fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + src + '</script>');
  assert.throws(() => box.run(true), /Incomplete dist: missing referenced asset/);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), [stale]);
  fs.writeFileSync(source, 'fetch(`/_astro/${name}.png`)');
  assert.throws(() => box.run(true), /Cannot verify a computed asset URL/);
});

test('inline classic scripts use the JavaScript MIME essence list', t => {
  const used = object('_astro/old.png');
  const box = fixture(t, [used]);
  const index = path.join(box.root, 'dist/index.html');
  const page = type => html + '<script type="' + type + '">fetch("_astro/old.png")</script>';
  for (const type of ['text/jscript', 'TEXT/LIVESCRIPT', 'application/x-ecmascript', 'text/javascript1.5']) {
    fs.writeFileSync(index, page(type));
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(index, page('application/javascript-data'));
  assert.deepEqual(box.run(true), [used]);
  assert.deepEqual(box.removed, []);
});

test('new URL resolves named filenames against the explicit base at the call site', t => {
  const used = object('_astro/old.png');
  const box = fixture(t, [used]);
  const index = path.join(box.root, 'dist/index.html');
  const page = source => fs.writeFileSync(index, html + '<script>' + source + '</script>');
  for (const [environment, origin] of [
    ['staging', 'https://staging.zvenfit.ru'],
    ['production', 'https://zvenfit.ru'],
  ]) {
    for (const base of ['"' + origin + '/_astro/"', 'base']) {
      const declareBase = base === 'base' ? 'const base=' + JSON.stringify(origin + '/_astro/') + ';' : '';
      page(declareBase + 'const file="old.png"; new Image().src=new URL((file),' + base + ').href');
      for (const execute of [false, true])
        assert.throws(() => box.run(execute, environment), {
          message: 'Incomplete dist: missing referenced asset ' + used.Key,
        });
    }
  }
  assert.deepEqual(box.reports, []);
  page('const file="old.png"; new Image().src=new URL(file,"https://outside.invalid/_astro/").href');
  assert.deepEqual(box.run(true), [used]);
  assert.deepEqual(box.removed, []);
});

test('a URL object used as the constructor base resolves its filename at the consuming call', t => {
  const used = object('_astro/old.png');
  const unused = object('_astro/unused.png');
  const box = fixture(t, [used, unused]);
  const dist = path.join(box.root, 'dist');
  const page = source => fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>' + source + '</script>');
  for (const base of [
    'new URL("/_astro/app.js",location.href)',
    'new URL("/_astro/",window.location.origin)',
    'new URL("https://staging.zvenfit.ru/_astro/")',
  ]) {
    for (const source of [
      'const file="old.png"; new Image().src=new URL(file,' + base + ').href',
      'const dir=' + base + '; const file="old.png"; new Image().src=new URL(file,dir).href',
    ]) {
      page(source);
      for (const execute of [false, true])
        assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
      fs.writeFileSync(path.join(dist, used.Key), '');
      assert.deepEqual(box.run(true), [unused]);
      fs.unlinkSync(path.join(dist, used.Key));
    }
  }
  page('const file="old.png"; new Image().src=new URL(file,new URL("https://external.invalid/_astro/")).href');
  assert.deepEqual(box.run(true), [used, unused]);
  for (const source of [
    'const file="old.png"; new Image().src=new URL(file,chooseBase()).href',
    'const file="/zvenfit-frontend-staging/_astro/old.png"; new Image().src=new URL(file,chooseBase()).href',
    'const dir=(new URL("https://external.invalid/")); configure(dir); new Image().src=new URL("old.png",dir).href',
  ]) {
    page(source);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify.*base/);
  }
  assert.deepEqual(box.removed, []);
});

test('inline and emitted templates resolve location.origin before checking the asset path', t => {
  const used = object('_astro/old.png');
  const box = fixture(t, [used]);
  const dist = path.join(box.root, 'dist');
  const script = path.join(dist, '_astro/app.js');
  const index = path.join(dist, 'index.html');
  for (const js of [
    'fetch(`${location.origin}/_astro/old.png`)',
    'fetch(`${window.location.origin}/_astro/old.png?v=${v}`)',
  ]) {
    for (const inline of [false, true]) {
      fs.writeFileSync(index, html + (inline ? '<script>' + js + '</script>' : ''));
      fs.writeFileSync(script, inline ? '' : js);
      for (const execute of [false, true])
        assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
    }
  }
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), []);
  fs.writeFileSync(index, html + '<script>fetch(`${originFromConfig}/_astro/old.png`)</script>');
  assert.throws(() => box.run(), /Cannot verify a computed asset URL/);
  fs.unlinkSync(path.join(dist, used.Key));
  fs.writeFileSync(index, html + '<script>fetch(`https://another.invalid/${version}/_astro/old.png`)</script>');
  assert.deepEqual(box.run(), [used]);
});

test('constant concatenations protect the complete key without treating pieces as object names', t => {
  const used = object('_astro/old.png');
  const stale = object('_astro/old');
  const box = fixture(t, [used, stale]);
  const dist = path.join(box.root, 'dist');
  const inline = path.join(dist, 'index.html');
  const emitted = path.join(dist, '_astro/app.js');
  for (const source of ['fetch("/" + "_astro" + "/old.png")', 'fetch(("/_astro/old" + (".p" + "ng")))']) {
    for (const inHtml of [false, true]) {
      fs.writeFileSync(inline, html + (inHtml ? '<script>' + source + '</script>' : ''));
      fs.writeFileSync(emitted, inHtml ? '' : source);
      for (const execute of [false, true])
        assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
      fs.writeFileSync(path.join(dist, used.Key), '');
      assert.deepEqual(box.run(), [stale]);
      fs.unlinkSync(path.join(dist, used.Key));
    }
  }
  fs.writeFileSync(inline, html + '<script>fetch("https://outside.invalid" + "/_astro/old.png")</script>');
  assert.deepEqual(box.run(true), [stale, used]);
});

test('named string constants use lexical scope to resolve complete asset URLs', t => {
  const used = object('_astro/old.png');
  const stale = object('_astro/unused.png');
  const box = fixture(t, [used, stale]);
  const dist = path.join(box.root, 'dist');
  const index = path.join(dist, 'index.html');
  const js = path.join(dist, '_astro/app.js');
  // The resource loads on the home page; a 404 has a separate unknown-path guard.
  fs.writeFileSync(path.join(dist, '404.html'), '<link href="/_astro/live.css">');
  for (const source of [
    'const dir="/_astro"; const file="/old.png"; new Image().src=dir+file',
    'const dir="/_astro/"; const file="old.png"; const path=dir+file; fetch(path)',
    'const dir="/external"; { const dir="/_astro"; const file="/old.png"; fetch(`${dir}${file}`) }',
  ]) {
    for (const inline of [true, false]) {
      fs.writeFileSync(index, html + (inline ? '<script>' + source + '</script>' : ''));
      fs.writeFileSync(js, inline ? '' : source);
      for (const execute of [false, true])
        assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
      fs.writeFileSync(path.join(dist, used.Key), '');
      assert.deepEqual(box.run(true), [stale]);
      fs.unlinkSync(path.join(dist, used.Key));
    }
  }
  fs.writeFileSync(
    js,
    'const dir="/_astro"; { const dir="https://external.invalid/_astro"; const file="/old.png"; fetch(dir+file) }',
  );
  assert.deepEqual(box.run(true), [used, stale]);
  fs.writeFileSync(js, 'const file="/_astro/missing.png"; fetch(file); fetch(file+"?v=1")');
  assert.throws(() => box.run(), /missing referenced asset _astro\/missing\.png/);
  for (const source of [
    'const dir="/_astro"; fetch(dir+window.file)',
    'const path=`/_astro/${name}.png`; fetch(path)',
  ]) {
    fs.writeFileSync(js, source);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify a computed asset URL/);
  }
});

test('service worker container aliases verify the entry and stop unresolved local requests', t => {
  const image = object('_astro/sw-image.png');
  const box = fixture(t, [image, object('worker.js')]);
  const dist = path.join(box.root, 'dist');
  const code = path.join(dist, 'index.html');
  const worker = path.join(dist, 'worker.js');
  for (const source of [
    'const sw = navigator.serviceWorker; sw.register("/worker.js")',
    'const sw = navigator.serviceWorker; const method = "register"; sw[method]("/worker.js")',
    'const sw = navigator.serviceWorker; sw["reg" + "ister"].call(sw,"/worker.js")',
    'const {serviceWorker: sw} = navigator; const alias = sw; alias.register("/worker.js")',
    'function start(container) { container.register("/worker.js") } start(navigator.serviceWorker)',
    'const sw = navigator.serviceWorker; const start = sw.register.bind(sw, "/worker.js"); start()',
    'const sw = navigator.serviceWorker; if (typeof sw.register === "function") sw.register.call(sw, "/worker.js")',
    'const sw = navigator.serviceWorker; sw.register.apply(sw, ["/worker.js"])',
    'const sw = navigator.serviceWorker; sw.register.bind(sw)("/worker.js")',
  ]) {
    fs.writeFileSync(code, html + '<script>' + source + '</script>');
    fs.writeFileSync(worker, 'self.onmessage = e => fetch("/" + e.data)');
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify a computed asset URL/);
    fs.writeFileSync(worker, 'fetch("/_astro/sw-image.png")');
    assert.throws(() => box.run(), { message: 'Incomplete dist: missing referenced asset ' + image.Key });
    fs.writeFileSync(worker, '');
    assert.deepEqual(box.run(true), [image]);
  }
  fs.writeFileSync(code, html + '<script>const sw = navigator.serviceWorker; sw[window.method]("/worker.js")</script>');
  assert.throws(() => box.run(), /Cannot verify a computed service worker property/);
  fs.writeFileSync(code, html + '<script>const sw = navigator.serviceWorker; sw.register(window.workerPath)</script>');
  assert.throws(() => box.run(), /Cannot verify a computed asset URL/);
  fs.writeFileSync(
    code,
    html + '<script>const registry = {register(label) {}}; registry.register("local label")</script>',
  );
  assert.deepEqual(box.run(), [image]);
});

test('registration methods that escape without a known URL stop both plans across script tags', t => {
  const used = object('_astro/sw-image.png');
  const box = fixture(t, [used, object('worker.js')]);
  const dist = path.join(box.root, 'dist');
  const worker = 'self.onmessage = e => fetch("/" + e.data)';
  fs.writeFileSync(path.join(dist, 'worker.js'), worker);
  for (const capture of [
    'window.start = navigator.serviceWorker.register.bind(navigator.serviceWorker)',
    'const start = navigator.serviceWorker.register.bind(navigator.serviceWorker)',
    'const {register:start} = navigator.serviceWorker',
  ]) {
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      html + '<script>' + capture + '</script><script>start("/worker.js")</script>',
    );
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), /Cannot verify an indirect service worker registration/);
  }
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    html +
      '<script>const sw = navigator.serviceWorker; window.start = sw.register.bind(sw, "/worker.js")</script><script>window.start()</script>',
  );
  assert.throws(() => box.run(), /Cannot verify a computed asset URL/);
  fs.writeFileSync(path.join(dist, 'worker.js'), '');
  assert.deepEqual(box.run(true), [used]);
});

test('parser-loaded code uses the base in force at each tag', t => {
  const old = object('_astro/old.png');
  const box = fixture(t, [old, ...['early.js', 'later/early.js', 'later/after.css'].map(k => object(k))]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.join(dist, 'later'));
  for (const k of ['early.js', 'later/early.js', 'later/after.css']) fs.writeFileSync(path.join(dist, k), '');
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    '<head><script src="early.js"></script><base href="/later/"><link rel="stylesheet" href="after.css"></head>' + html,
  );
  const read = box.client.readAsset;
  const seen = new Set();
  box.client.readAsset = key => {
    seen.add(key);
    return key === 'early.js' ? Buffer.from('fetch("/_astro/old.png")') : read(key);
  };
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), { message: 'Live code differs from dist: early.js' });
  fs.writeFileSync(path.join(dist, 'early.js'), 'fetch("/_astro/old.png")');
  assert.throws(() => box.run(), { message: 'Incomplete dist: missing referenced asset ' + old.Key });
  fs.writeFileSync(path.join(dist, old.Key), '');
  assert.deepEqual(box.run(true), []);
  assert.ok(seen.has('early.js') && seen.has('later/after.css'));
  // The unlinked file is also verified by the release inventory, after the parser-loaded entries.
  assert.ok([...seen].indexOf('later/early.js') > [...seen].indexOf('later/after.css'));
});
test('navigation before a late base also protects the destination after parsing', t => {
  const used = object('_astro/document.pdf');
  const box = fixture(t, [used]);
  fs.writeFileSync(
    path.join(box.root, 'dist/index.html'),
    html + '<a href="document.pdf">Open</a><base href="/_astro/">',
  );
  assert.throws(() => box.run(), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  fs.writeFileSync(path.join(box.root, 'dist', used.Key), '');
  assert.deepEqual(box.run(true), []);
});

test('submit overrides and inline event handlers use the effective document base', t => {
  const used = object('_astro/old.png');
  const box = fixture(t, [used]);
  const dist = path.join(box.root, 'dist');
  for (const tag of [
    '<form><button formaction="old.png">Open</button></form>',
    '<form><input type="submit" formaction="old.png"></form>',
    '<button onclick="location.href=&#39;old.png&#39;">Open</button>',
  ]) {
    for (const tags of [tag + '<base href="/_astro/">', '<base href="/_astro/">' + tag]) {
      fs.writeFileSync(path.join(dist, 'index.html'), html + tags);
      for (const execute of [false, true])
        assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
      fs.writeFileSync(path.join(dist, used.Key), '');
      assert.deepEqual(box.run(true), []);
      fs.unlinkSync(path.join(dist, used.Key));
    }
  }
});

test('a relative script URL under an asset base and a stylesheet outside _astro protect live images', t => {
  const image = object('_astro/old.png');
  const box = fixture(t, [image]);
  const dist = path.join(box.root, 'dist');
  fs.writeFileSync(path.join(dist, 'index.html'), '<head><base href="/_astro/"></head>' + html);
  const app = path.join(dist, '_astro/app.js');
  fs.writeFileSync(app, 'addEventListener("click", () => fetch("old.png"));');
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), /missing referenced asset _astro\/old\.png/);
  fs.writeFileSync(app, 'addEventListener("click", () => {});');
  assert.deepEqual(box.run(true), [image]);
  fs.writeFileSync(path.join(dist, 'index.html'), html + '<link href="/css/live.css" rel="stylesheet">');
  fs.mkdirSync(path.join(dist, 'css'));
  fs.writeFileSync(path.join(dist, 'css/live.css'), 'body { background-image: url(../_astro/old.png); }');
  box.objects.push(object('css/live.css'));
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), /missing referenced asset _astro\/old\.png/);
  fs.writeFileSync(path.join(dist, image.Key), '');
  assert.deepEqual(box.run(true), []);
});

test('checks literals in scripts outside _astro and resolves import.meta.url against the module', t => {
  const used = object('_astro/old.png');
  const box = fixture(t, [used]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.join(dist, 'js'), { recursive: true });
  const config = path.join(dist, 'js/runtime.js');
  fs.writeFileSync(path.join(dist, 'index.html'), html + '<script src="/js/runtime.js"></script>');
  box.objects.push(object('js/runtime.js'));
  fs.writeFileSync(config, 'window.picture="/%5Fastro/old.png";');
  assert.throws(() => box.run(true), /missing referenced asset _astro\/old\.png/);
  fs.writeFileSync(config, 'fetch(new URL("old.png", "https://staging.zvenfit.ru/_astro/"));');
  assert.throws(() => box.run(true), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
  fs.writeFileSync(config, 'fetch(new URL("/_astro/old.png", "https://other.invalid/"));');
  assert.deepEqual(box.run(true), [used]);
  fs.writeFileSync(config, '');
  fs.writeFileSync(path.join(dist, '_astro/app.js'), 'const picture = new URL("./old.png", import.meta.url);');
  assert.throws(() => box.run(true), /missing referenced asset _astro\/old\.png/);
  fs.writeFileSync(path.join(dist, used.Key), '');
  assert.deepEqual(box.run(true), []);
});

test('literal resources used relative to a worker URL remain protected', t => {
  const image = object('_astro/worker/old.png');
  const library = object('_astro/worker/old.js');
  const box = fixture(t, [image, library, object('_astro/worker/live.js')]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.join(dist, '_astro/worker'));
  fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>new Worker("/_astro/worker/live.js")</script>');
  const worker = path.join(dist, '_astro/worker/live.js');
  for (const [asset, sources] of [
    [image, ['fetch("./old.png");', 'fetch(`./old.png?v=${Date.now()}`);']],
    [library, ['importScripts("./old.js");', 'importScripts(`./old.js#${version}`);']],
  ]) {
    for (const source of sources) {
      fs.writeFileSync(worker, source);
      for (const execute of [false, true])
        assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + asset.Key });
    }
    fs.writeFileSync(path.join(dist, asset.Key), '');
  }
  assert.deepEqual(box.run(true), []);
});

test('linked same-bucket scripts and styles must match dist before planning', t => {
  const stale = object('_astro/retained.png');
  const box = fixture(t, [stale, object('css/live.css'), object('js/module')]);
  const dist = path.join(box.root, 'dist');
  const read = box.client.readAsset;
  for (const [key, tag, live] of [
    [
      'css/live.css',
      '<link rel="alternate stylesheet" href="/css/live.css">',
      'a { background: url(/_astro/retained.png) }',
    ],
    [
      'js/module',
      '<script src="https://storage.yandexcloud.net/zvenfit-frontend-staging/js/module"></script>',
      'fetch("/_astro/retained.png")',
    ],
  ]) {
    fs.writeFileSync(path.join(dist, 'index.html'), html + tag);
    fs.mkdirSync(path.dirname(path.join(dist, key)), { recursive: true });
    box.client.readAsset = name => (name === key ? Buffer.from(live) : read(name));
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + key });
    fs.writeFileSync(path.join(dist, key), '');
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Live code differs from dist: ' + key });
    fs.writeFileSync(path.join(dist, key), live);
    assert.throws(() => box.run(), /missing referenced asset _astro\/retained.png/);
    fs.writeFileSync(path.join(dist, key), '');
    box.client.readAsset = read;
    assert.deepEqual(box.run(), [stale]);
  }
  assert.deepEqual(box.removed, []);
});

test('SVG script href and xlink:href verify the live script and its dependencies before reporting candidates', t => {
  const used = object('_astro/used.png');
  const stale = object('_astro/stale.png');
  const key = 'js/paint';
  const box = fixture(t, [used, stale, object(key)]);
  const dist = path.join(box.root, 'dist');
  const script = path.join(dist, key);
  const source = 'fetch("/_astro/used.png")';
  const read = box.client.readAsset;
  box.client.readAsset = name => (name === key ? Buffer.from(source) : read(name));
  for (const attribute of ['href', 'xlink:href']) {
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      html + `<svg><script ${attribute}="https://staging.zvenfit.ru/js/paint"></script></svg>`,
    );
    for (const execute of [false, true]) {
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + key });
      fs.writeFileSync(script, '');
      assert.throws(() => box.run(execute), { message: 'Live code differs from dist: ' + key });
      fs.writeFileSync(script, source);
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
      fs.unlinkSync(script);
    }
  }
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(script, source);
  fs.writeFileSync(path.join(dist, used.Key), '');
  for (const attrs of [
    'href="paint" xlink:href="/_astro/shadowed.js"',
    'xlink:href="/_astro/shadowed.js" href="paint"',
  ]) {
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      '<base href="/js/">' + html + '<svg><script ' + attrs + '></script></svg>',
    );
    assert.deepEqual(box.run(), [stale]);
  }
  assert.deepEqual(box.removed, []);
});

test('web manifests must match storage, and their image URLs resolve relative to the manifest', t => {
  const icon = object('_astro/install.png');
  const stale = object('_astro/stale.png');
  const key = 'pwa/site.webmanifest';
  const box = fixture(t, [icon, stale, object(key)]);
  const dist = path.join(box.root, 'dist');
  const manifest = path.join(dist, key);
  const index = path.join(dist, 'index.html');
  const read = box.client.readAsset;
  const image = { src: '../_astro/install.png?v=4#light', sizes: '192x192', type: 'image/png' };
  fs.mkdirSync(path.dirname(manifest));
  fs.writeFileSync(index, html + '<base href="/pwa/"><link rel="ALTERNATE Manifest" href="site.webmanifest">');
  for (const execute of [false, true]) {
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + key });
    fs.writeFileSync(manifest, '{}');
    box.client.readAsset = name => (name === key ? Buffer.from(JSON.stringify({ icons: [image] })) : read(name));
    assert.throws(() => box.run(execute), /Live manifest differs from dist: pwa\/site.webmanifest/);
    box.client.readAsset = read;
    for (const settings of [
      { icons: [image] },
      { shortcuts: [{ name: 'Visit', url: '/', icons: [image] }] },
      { screenshots: [image] },
    ]) {
      fs.writeFileSync(manifest, '\uFEFF' + JSON.stringify(settings));
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + icon.Key });
    }
    fs.unlinkSync(manifest);
  }
  fs.writeFileSync(manifest, '{}');
  const list = box.client.list;
  box.client.list = () => list().filter(item => item.Key !== key);
  assert.throws(() => box.run(true), { message: 'Incomplete deployment: missing bucket object ' + key });
  box.client.list = list;
  assert.deepEqual(box.reports, []);
  fs.writeFileSync(
    manifest,
    JSON.stringify({ icons: [image, { src: 'https://external.invalid/_astro/external.png' }] }),
  );
  fs.writeFileSync(path.join(dist, icon.Key), '');
  assert.deepEqual(box.run(), [stale]);
  assert.deepEqual(box.removed, []);
});

test('unreadable web manifests stop planning, including a link resolved under a later base', t => {
  const used = object('_astro/old.png');
  const first = 'site.webmanifest';
  const later = 'release/site.webmanifest';
  const box = fixture(t, [used, object(first), object(later)]);
  const dist = path.join(box.root, 'dist');
  const index = path.join(dist, 'index.html');
  fs.writeFileSync(path.join(dist, first), '{}');
  fs.mkdirSync(path.join(dist, 'release'));
  fs.writeFileSync(index, html + '<link rel="manifest" href="site.webmanifest"><base href="/release/">');
  for (const value of ['{', 'null', '[]']) {
    fs.writeFileSync(path.join(dist, later), value);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), /Invalid web manifest: release\/site.webmanifest/);
  }
  fs.writeFileSync(index, html + '<link rel="manifest" href="https://remote.invalid/site.webmanifest">');
  for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify external web manifest/);
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.removed, []);
});

test('preloaded styles and scripts must match their live bytes before cleanup', t => {
  const image = object('_astro/preload.png');
  const box = fixture(t, [image, object('theme.css'), object('extra.js')]);
  const dist = path.join(box.root, 'dist');
  const read = box.client.readAsset;
  for (const [destination, key, source] of [
    ['style', 'theme.css', 'body { background: url(/_astro/preload.png) }'],
    ['script', 'extra.js', 'fetch("/_astro/preload.png")'],
  ]) {
    const onload = destination === 'style' ? ` onload="this.rel='stylesheet'"` : '';
    const preload = `<link rel="preload" as="${destination}" href="/${key}"${onload}>`;
    fs.writeFileSync(path.join(dist, 'index.html'), html + preload);
    fs.writeFileSync(path.join(dist, key), '');
    box.client.readAsset = name => (name === key ? Buffer.from(source) : read(name));
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Live code differs from dist: ' + key });
    fs.writeFileSync(path.join(dist, key), source);
    assert.throws(() => box.run(), { message: 'Incomplete dist: missing referenced asset ' + image.Key });
    fs.writeFileSync(path.join(dist, key), '');
    box.client.readAsset = read;
    assert.deepEqual(box.run(), [image]);
  }
});

test('import map exact, scoped and package URLs resolve per page through external modules', t => {
  const used = object('_astro/lib/widget.js');
  const stale = object('_astro/lib/retired.js');
  const box = fixture(t, [used, stale, object('js/entry.mjs')]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.join(dist, 'js'), { recursive: true });
  fs.mkdirSync(path.join(dist, '_astro/lib'));
  const entry = path.join(dist, 'js/entry.mjs');
  const map = imports => '<script type="importmap">' + JSON.stringify(imports) + '</script>';
  for (const [mapping, code] of [
    [{ imports: { widget: './lib/widget.js' } }, 'import "widget"'],
    [{ imports: { 'widgets/': './lib/' } }, 'import "widgets/widget.js"'],
    [
      { imports: { widget: 'https://external.invalid/widget.js' }, scopes: { '/js/': { widget: './lib/widget.js' } } },
      'import("widget")',
    ],
  ]) {
    fs.writeFileSync(entry, code);
    fs.writeFileSync(
      path.join(dist, 'index.html'),
      '<base href="/_astro/">' + map(mapping) + html + '<script type="module" src="/js/entry.mjs"></script>',
    );
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + used.Key });
    fs.writeFileSync(path.join(dist, used.Key), '');
    assert.deepEqual(box.run(true), [stale]);
    fs.unlinkSync(path.join(dist, used.Key));
  }
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    '<base href="/_astro/">' +
      map({ imports: { widget: './lib/widget.js' } }) +
      html +
      '<script type="module">import "widget"</script>',
  );
  assert.throws(() => box.run(), /missing referenced asset _astro\/lib\/widget.js/);
  assert.deepEqual(box.removed, []);
});

test('a shared module uses each importing page’s own maps and the first definition of each name', t => {
  const other = object('_astro/other.js');
  const box = fixture(t, [other]);
  const dist = path.join(box.root, 'dist');
  const tag = (alias, file) =>
    '<script type="importmap">' + JSON.stringify({ imports: { [alias]: file } }) + '</script>';
  const entry = '<script type="module" src="/_astro/app.js"></script>';
  fs.writeFileSync(path.join(dist, '_astro/app.js'), 'import "widget/extra.js"');
  fs.writeFileSync(path.join(dist, 'index.html'), tag('widget/', 'https://outside.invalid/') + entry);
  fs.writeFileSync(
    path.join(dist, '404.html'),
    tag('widget/extra.js', '/_astro/other.js') + tag('widget/extra.js', 'https://outside.invalid/other.js') + entry,
  );
  assert.throws(() => box.run(), { message: 'Incomplete dist: missing referenced asset ' + other.Key });
  fs.writeFileSync(path.join(dist, other.Key), '');
  assert.deepEqual(box.run(true), []);
});

test('an unknown worker-relative request filename stops both plans', t => {
  const image = object('_astro/worker/old.png');
  const box = fixture(t, [image, object('_astro/worker/app.js')]);
  const dist = path.join(box.root, 'dist');
  fs.mkdirSync(path.join(dist, '_astro/worker'));
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    html + '<script>new Worker("/_astro/worker/app.js").postMessage("old")</script>',
  );
  const worker = path.join(dist, '_astro/worker/app.js');
  for (const request of [
    'fetch(`./${e.data}.png`)',
    'self.importScripts(`${e.data}.js`)',
    'fetch("./" + e.data + ".png")',
    'fetch(e.data)',
    'new XMLHttpRequest().open("GET", e.data)',
  ]) {
    fs.writeFileSync(worker, 'self.onmessage = e => ' + request);
    for (const execute of [false, true]) assert.throws(() => box.run(execute), /Cannot verify a computed asset URL/);
  }
  fs.writeFileSync(worker, 'const xhr = new XMLHttpRequest(); xhr.open("GET","./old.png"); xhr.send()');
  assert.throws(() => box.run(), { message: 'Incomplete dist: missing referenced asset ' + image.Key });
  fs.writeFileSync(worker, 'self.indexedDB.open("cache", 2); fetch(new Request("https://another.invalid/a"))');
  assert.deepEqual(box.run(), [image]);
  const shared = 'js/shared.js';
  fs.mkdirSync(path.join(dist, 'js'), { recursive: true });
  fs.writeFileSync(path.join(dist, shared), 'self.onmessage = e => fetch("./old.png")');
  box.objects.push(object(shared));
  fs.writeFileSync(worker, 'importScripts("/js/shared.js")');
  assert.throws(() => box.run(true), { message: 'Incomplete dist: missing referenced asset ' + image.Key });
  fs.writeFileSync(worker, 'self.onmessage = e => fetch(`https://static.example/img/${e.data}.png`)');
  assert.deepEqual(box.run(true), [image]);
  assert.deepEqual(box.removed, []);
});

test('module imports in emitted JS and inline modules protect old chunks', t => {
  const chunk = object('_astro/old.js');
  const stale = object('_astro/stale.js');
  const box = fixture(t, [chunk, stale]);
  const dist = path.join(box.root, 'dist');
  const app = path.join(dist, '_astro/app.js');
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    '<link href="/_astro/live.css"><script type="module" src="/_astro/app.js"></script>',
  );
  for (const source of ['import "./old.js";', 'export * from "./old.js";', 'import("./old.js")']) {
    fs.writeFileSync(app, source);
    for (const execute of [false, true])
      assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + chunk.Key });
  }
  fs.writeFileSync(app, 'import("./" + location.hash.slice(1))');
  assert.throws(() => box.run(true), /Cannot verify a computed module import/);
  fs.writeFileSync(app, '');
  fs.writeFileSync(path.join(dist, 'index.html'), html + '<script type="module">import "./_astro/old.js";</script>');
  assert.throws(() => box.run(true), { message: 'Incomplete dist: missing referenced asset ' + chunk.Key });
  fs.writeFileSync(path.join(dist, 'index.html'), html + '<script>import("/_astro/old.js")</script>');
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), { message: 'Incomplete dist: missing referenced asset ' + chunk.Key });
  fs.writeFileSync(path.join(dist, chunk.Key), '');
  assert.deepEqual(box.run(true), [stale]);
});

test('a missing live reference also stops execute', t => {
  const box = fixture(t, [object('_astro/old.js')]);
  box.client.readHtml = () => ({ release, html: Buffer.from('<link href="/_astro/live.css">') });
  assert.throws(() => box.run(true), /Live HTML differs from dist: index\.html/);
  assert.deepEqual(box.removed, []);
});

test('a missing direct or indirect deployed asset blocks dry-run and execute', t => {
  const box = fixture(t, [object('_astro/stale.js')]);
  for (const key of ['_astro/app.js', '_astro/font.woff2']) {
    box.client.list = () => box.objects.filter(object => object.Key !== key);
    for (const execute of [false, true]) {
      assert.throws(() => box.run(execute), { message: `Incomplete deployment: missing bucket object ${key}` });
    }
  }
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.removed, []);
});

test('an empty bucket cannot pass the live HTML guard', t => {
  const box = fixture(t);
  box.client.list = () => [];
  assert.throws(() => box.run(true), /Live HTML differs.*pages/);
  assert.deepEqual(box.removed, []);
});

test('S3 release metadata accepts case-insensitive field names and preserves their values', () => {
  const metadata = { 'Deployed-Sha': release.sha, 'Asset-Version': 'Release-176', 'Runtime-Config-Sha256': digest };
  assert.deepEqual(deployment(metadata), { ...release, version: 'Release-176' });
  assert.deepEqual(deployment({ 'DEPLOYED-SHA': release.sha, 'asset-VERSION': '176' }), {
    sha: release.sha,
    version: '176',
    digest: undefined,
  });
  assert.throws(() => deployment({ ...metadata, 'Runtime-Config-Sha256': 'invalid' }), /Invalid runtime config digest/);
  assert.throws(() => deployment({ ...metadata, 'deployed-sha': 'b'.repeat(40) }), /Conflicting release metadata/);
});

test('unknown release, different checkout and mixed HTML deployments fail closed', t => {
  assert.throws(() => deployment({}), /release metadata/);
  const box = fixture(t, [object('_astro/old.js')]);
  box.client.deployment = () => ({ ...release, sha: 'b'.repeat(40) });
  assert.throws(() => box.run(true), /checkout SHA/);
  box.client.deployment = () => release;
  box.client.readHtml = () => ({ release: { ...release, version: '176' }, html });
  assert.throws(() => box.run(true), /Mixed deployment/);
  assert.deepEqual(box.removed, []);
});

test('a recent HTML upload blocks execution even when the unused asset itself is old', t => {
  const box = fixture(t, [object('_astro/old.css')]);
  box.objects.find(o => o.Key === '404.html').LastModified = '2026-11-26T12:00:00Z';
  assert.equal(box.run().length, 1);
  assert.throws(() => box.run(true), /Rollback window is still open/);
  assert.deepEqual(box.removed, []);
});

test('the CLI accepts only the site buckets, current prefix, boolean mode and justified retention', () => {
  const env = { CLEANUP_ENVIRONMENT: 'production' };
  assert.deepEqual(options(env), {
    environment: 'production',
    bucket: 'zvenfit-frontend',
    prefix: '_astro/',
    execute: false,
    days: 2,
  });
  for (const prefix of ['', '_astro', '_astro/,js/', '/', '*', 'v2/', 'css/', 'images/', 'documents/']) {
    assert.throws(() => options({ ...env, CLEANUP_PREFIXES: prefix }), /prefix/);
  }
  for (const days of ['-1', '0', '1', '1.5', 'NaN', '']) {
    assert.throws(() => options({ ...env, CLEANUP_MIN_AGE_DAYS: days }), /min_age_days/);
  }
  assert.throws(() => options({ ...env, CLEANUP_EXECUTE: 'yes' }), /execute/);
  assert.throws(() => options({ CLEANUP_ENVIRONMENT: 'zvenfit/v2' }), /staging or production/);
});

test('cleanup is manual, uses the release lock and rebuilds the revision stamped on deployed HTML', () => {
  const workflow = name => fs.readFileSync(path.join(__dirname, '../../.github/workflows', name + '.yml'), 'utf8');
  const lock = /\nconcurrency:\n  group: deploy\n  cancel-in-progress: false\n  queue: max\n/;
  for (const name of ['main', 'staging', 'cleanup-assets']) assert.match(workflow(name), lock);
  const checklist = fs.readFileSync(path.join(__dirname, '../../docs/launch-checklist.md'), 'utf8');
  for (const name of ['main', 'staging', 'cleanup-assets']) {
    assert.ok(checklist.includes('**' + workflow(name).match(/^name: (.+)$/m)[1] + '**'));
  }
  assert.match(checklist, /очередь `deploy` с `queue: max`/);
  assert.match(checklist, /до 100 ожидающих/);
  assert.match(checklist, /отменяет вновь поступивший запуск/);
  assert.match(checklist, /более поздний успешный релиз этот коммит/);
  assert.match(checklist, /новый\s+ручной запуск \*\*Release\*\* для текущего `main` через staging и E2E/);
  const cleanupWorkflow = workflow('cleanup-assets');
  assert.deepEqual(
    [
      ...cleanupWorkflow
        .split('\non:\n')[1]
        .split('\nconcurrency:')[0]
        .matchAll(/^  (\w+):$/gm),
    ].map(m => m[1]),
    ['workflow_dispatch'],
  );
  assert.match(cleanupWorkflow, /execute:\n(?: {8}.*\n)*? {8}default: false/);
  assert.match(cleanupWorkflow, /prefixes:\n(?: {8}.*\n)*? {8}default: '_astro\/'/);
  assert.match(cleanupWorkflow, /min_age_days:\n(?: {8}.*\n)*? {8}default: 2\n/);
  assert.match(cleanupWorkflow, /timeout-minutes: (?:[1-9]|1\d|20)\n/);
  assert.match(
    cleanupWorkflow,
    /\n    environment:\n      name: \$\{\{ inputs.environment \}\}\n      deployment: false\n/,
  );
  assert.match(cleanupWorkflow, /CLEANUP_EXECUTE: \$\{\{ inputs.execute \}\}\n        run: \|/);
  assert.ok(
    cleanupWorkflow.includes(
      'CLEANUP_JOB_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}/job/${{ job.check_run_id }}',
    ),
  );
  assert.match(cleanupWorkflow, /id-token: write/);
  assert.match(cleanupWorkflow, /steps.live.outputs.sha/);
  assert.match(cleanupWorkflow, /git worktree add --detach "\$RUNNER_TEMP\/deployed" "\$DEPLOYED_SHA"/);
  assert.match(
    workflow('_deploy-environment'),
    /--metadata "deployed-sha=\$\{GITHUB_SHA\},asset-version=\$\{GITHUB_RUN_NUMBER\},runtime-config-sha256=\$\{config_digest\}"/,
  );
});

function cleanupStep(name) {
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/cleanup-assets.yml'), 'utf8');
  return workflow
    .split(`      - name: ${name}\n`)[1]
    .split('\n      - ')[0]
    .split('        run: |\n')[1]
    .replace(/^          /gm, '');
}

test('re-running an older dispatch can rebuild a newer deployed SHA on main', t => {
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/cleanup-assets.yml'), 'utf8');
  const checkout = workflow.split('      - uses: actions/checkout@')[1].split('      - uses:')[0];
  assert.match(checkout, /^          ref: \$\{\{ github\.sha \}\}$/m);
  assert.match(checkout, /^          fetch-depth: 0$/m);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-rerun-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  const commit = title => {
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '--quiet',
      '--allow-empty',
      '--no-gpg-sign',
      '-m',
      title,
    );
    return git('rev-parse', 'HEAD');
  };
  const dispatchSha = commit('dispatch');
  const liveSha = commit('deployed later');
  git('update-ref', 'refs/remotes/origin/main', liveSha);
  git('checkout', '--quiet', '--detach', dispatchSha);
  const unrelated = commit('outside main');
  git('checkout', '--quiet', '--detach', dispatchSha);
  assert.match(workflow, /- name: Require current main for execution\n        if: inputs.execute\n/);
  assert.ok(workflow.indexOf('Require current main') < workflow.indexOf('Authenticate with the selected'));
  const preflight = sha =>
    spawnSync('bash', ['-ec', cleanupStep('Require current main for execution')], {
      cwd: dir,
      env: { PATH: process.env.PATH, GITHUB_SHA: sha },
      encoding: 'utf8',
    });
  assert.equal(preflight(dispatchSha).status, 1);
  assert.equal(preflight(liveSha).status, 0);
  const prepare = sha =>
    spawnSync('bash', ['-e', '-o', 'pipefail', '-c', cleanupStep('Prepare the deployed checkout')], {
      cwd: dir,
      env: { PATH: dir + path.delimiter + process.env.PATH, RUNNER_TEMP: dir, DEPLOYED_SHA: sha },
      encoding: 'utf8',
    });
  assert.equal(prepare(unrelated).status, 1);
  const result = prepare(liveSha);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git('rev-parse', 'HEAD'), dispatchSha);
  assert.equal(git('-C', path.join(dir, 'deployed'), 'rev-parse', 'HEAD'), liveSha);
});

test('historical npm and build guards receive only archived source, public settings and a dist mount', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', dir, ...args]);
  git('init', '--quiet');
  fs.writeFileSync(path.join(dir, 'tracked'), 'committed');
  git('add', 'tracked');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '--quiet',
    '--no-gpg-sign',
    '-m',
    'fixture',
  );
  fs.writeFileSync(path.join(dir, 'runner-only'), 'private fixture');
  // Capture exactly what crosses the Docker boundary, including the archive on stdin.
  fs.writeFileSync(
    path.join(dir, 'docker'),
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "fs.writeFileSync('argv', JSON.stringify(process.argv.slice(2)));",
      "fs.writeFileSync('source.tar', fs.readFileSync(0));",
    ].join('\n'),
    { mode: 0o755 },
  );
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/cleanup-assets.yml'), 'utf8');
  const rebuild = cleanupStep('Rebuild and check the deployed site');
  assert.match(rebuild, /node scripts\/cleanup-bucket-assets\.cjs --rebuild "\$RUNNER_TEMP\/deployed"/);
  assert.doesNotMatch(workflow, /working-directory:.*deployed|cd "\$RUNNER_TEMP\/deployed"/);
  assert.deepEqual(
    workflow.match(/^\s*(?:run: )?npm .+$/gm).map(line => line.trim()),
    ['run: npm ci --ignore-scripts'],
  );
  execFileSync('bash', [path.join(__dirname, '../rebuild-cleanup-site.sh'), dir], {
    cwd: dir,
    env: {
      PATH: dir + path.delimiter + process.env.PATH,
      NODE_ENV: 'staging',
      YC_IAM_TOKEN: 'fixture',
      AWS_SESSION_TOKEN: 'fixture',
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fixture',
    },
  });
  assert.equal(execFileSync('tar', ['-tf', 'source.tar'], { cwd: dir, encoding: 'utf8' }).trim(), 'tracked');
  const argv = JSON.parse(fs.readFileSync(path.join(dir, 'argv')));
  const image = argv.findIndex(arg => /^ubuntu:24\.04@sha256:[0-9a-f]{64}$/.test(arg));
  assert.ok(image > 0);
  const options = argv.slice(0, image);
  assert.deepEqual(options, [
    'run',
    '--rm',
    '-i',
    '--user',
    process.getuid() + ':' + process.getgid(),
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--mount',
    'type=bind,source=' + path.resolve(process.execPath, '../..') + ',target=/opt/node,readonly',
    '--mount',
    'type=bind,source=' + dir + '/dist,target=/output',
    '--env',
    'HOME=/tmp',
    '--env',
    'PATH=/opt/node/bin:/usr/local/bin:/usr/bin:/bin',
    '--env',
    'BUILD_MODE=staging',
    '--env',
    'ASSET_VERSION',
    '--env',
    'Y_MAPS_API_KEY',
    '--env',
    'YANDEX_METRIKA_ID',
    '--env',
    'LEAD_API_URL',
    '--env',
    'SCHEDULE_API_URL',
    '--env',
    'TRAFFIC_API_URL',
  ]);
  assert.deepEqual(argv.slice(image + 1, -1), ['bash', '-euo', 'pipefail', '-c']);
  assert.match(argv.at(-1), /npm ci [^\n]+\n\s+export NODE_ENV="\$BUILD_MODE"\n\s+npm run build/);
  for (const check of ['routes', 'build', 'staging-build'])
    assert.ok(argv.at(-1).includes('node scripts/check-' + check + '.cjs'));
});

test('recovery selects a build containing the exact deleted key before choosing the environment workflow', t => {
  const root = path.join(__dirname, '../..');
  const runbook = fs.readFileSync(path.join(root, 'knowledge-base/staging-runbook.md'), 'utf8');
  const recovery = runbook.split('**Recovery.**')[1].split('\n## ')[0];
  const current = fixture(t);
  const previous = fixture(t);
  const key = '_astro/older file.png';
  fs.writeFileSync(path.join(previous.root, 'dist', key), '');
  const check = recovery.split('```bash\n')[1].split('\n```')[0];
  const containsKey = build => spawnSync('bash', ['-eu', '-c', check], { env: { build, key } }).status;
  assert.equal(containsKey(current.root), 1);
  assert.equal(containsKey(previous.root), 0);
  assert.match(recovery, /exact object\s+key from the confirmed deletion log/);
  const [staging, production] = recovery.split('- **Staging only.**')[1].split('- **Production.**');
  const workflowName = file =>
    fs.readFileSync(path.join(root, '.github/workflows', file), 'utf8').match(/^name: (.+)$/m)[1];
  assert.ok(staging.includes(`**${workflowName('staging.yml')}**`));
  assert.doesNotMatch(staging, /\*\*Release\*\*/);
  assert.match(staging, /older SHA[\s\S]*exact SHA/);
  assert.ok(production.includes(`**${workflowName('main.yml')}**`));
  assert.match(production, /skip_staging` unchecked/);
});

test('historical staging recovery coordinates an idle deploy group before rerunning and checks release status afterwards', () => {
  const runbook = fs.readFileSync(path.join(__dirname, '../../knowledge-base/staging-runbook.md'), 'utf8');
  const staging = runbook.split('**Recovery.**')[1].split('- **Staging only.**')[1].split('- **Production.**')[0];
  const [before, after] = staging.split('**Re-run all jobs**');
  assert.match(before, /queue: max/);
  assert.match(before, /single/);
  assert.match(before, /owner/);
  assert.match(before, /no active or (?:queued|pending)/);
  for (const workflow of ['Release', 'Deploy to Staging', 'Clean up stale site assets'])
    assert.ok(before.includes(workflow));
  assert.match(after, /check .*Release.*cancel/i);
});

test('production recovery checks the actual candidate against the historical key and bytes', t => {
  const runbook = fs.readFileSync(path.join(__dirname, '../../knowledge-base/staging-runbook.md'), 'utf8');
  const procedure = runbook.split('**Recovery.**')[1].split('- **Production.**')[1].split('Both workflows')[0];
  const check = procedure
    .split('```bash\n')[1]
    .split(/\n\s*```/)[0]
    .trim();
  const build = fixture(t).root;
  const candidate = fixture(t).root;
  const { builtSiteStylesheets, minifyBuiltSiteCss } = require('../lib/site-css.cjs');
  const key = '_astro/zvenfit.webflow.previous.css';
  const other = '_astro/zvenfit.webflow.later.css';
  const original = '.hero { color: green }';
  function emit(checkout, filename, css) {
    const sourcePath = path.join(checkout, 'zvenfit.webflow.css');
    const assetsDir = path.join(checkout, 'dist/_astro');
    fs.writeFileSync(sourcePath, css);
    for (const previous of builtSiteStylesheets(assetsDir)) fs.unlinkSync(path.join(assetsDir, previous));
    fs.writeFileSync(path.join(checkout, 'dist', filename), css);
    minifyBuiltSiteCss({ assetsDir, sourcePath });
  }
  emit(build, key, original);
  emit(candidate, other, '.hero { color: blue }');
  const compare = () => spawnSync('bash', ['-eu', '-c', check], { env: { build, candidate, key } }).status;
  assert.notEqual(compare(), 0);
  fs.copyFileSync(path.join(build, 'dist', key), path.join(candidate, 'dist', key));
  minifyBuiltSiteCss({
    assetsDir: path.join(candidate, 'dist/_astro'),
    sourcePath: path.join(candidate, 'zvenfit.webflow.css'),
  });
  assert.notEqual(compare(), 0); // the build hook rewrites an extra copy using current source bytes
  emit(candidate, key, original);
  assert.equal(builtSiteStylesheets(path.join(candidate, 'dist/_astro')).length, 1);
  assert.equal(compare(), 0);
});

function dispatchFixture(t, extra = [object('_astro/stale.js')]) {
  const { root, objects } = fixture(t, extra);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '--allow-empty',
    '--no-gpg-sign',
    '--quiet',
    '-m',
    'fixture',
  );
  const sha = git('rev-parse', 'HEAD');
  fs.writeFileSync(
    path.join(root, 'listing'),
    JSON.stringify({ Contents: objects.map(o => ({ ...o, LastModified: '2000-01-01T00:00:00Z' })) }),
  );
  fs.writeFileSync(
    path.join(root, 'metadata'),
    JSON.stringify({
      ContentType: 'application/octet-stream',
      // Yandex Object Storage returns this casing to AWS CLI for HeadObject and GetObject.
      Metadata: { 'Deployed-Sha': sha, 'Asset-Version': '175', 'Runtime-Config-Sha256': digest },
    }),
  );
  fs.writeFileSync(
    path.join(root, 'aws'),
    `#!/usr/bin/env bash
set -eu
echo "$2" >> calls
[[ "$1" == s3api && "$3" == --bucket && "$4" == "\${STUB_BUCKET:-zvenfit-frontend-staging}" ]]
case "$2" in
  head-object)
    while [[ "$1" != --key ]]; do shift; done
    if [[ "$2" == "\${STUB_HTML_KEY:-}" ]]; then
      echo '{"ContentType":"text/html; charset=utf-8"}'
    else
      cat metadata
    fi ;;
  list-objects-v2)
    node -e 'const fs = require("node:fs"); const data = JSON.parse(fs.readFileSync("listing"));
      const removed = fs.existsSync("removed") ? fs.readFileSync("removed", "utf8").split("\\n") : [];
      console.log(JSON.stringify({Contents: data.Contents.filter(o => !removed.includes(o.Key))}));' ;;
  get-object)
    while [[ "$1" != --key ]]; do shift; done
    cp "dist/$2" "$3"
    cat metadata ;;
  delete-object)
    while [[ "$1" != --key ]]; do shift; done
    if [[ "$2" == "\${STUB_CANCEL_ON:-}" ]]; then kill -TERM "$PPID"; exit 1; fi
    echo "$2" >> removed ;;
  *) exit 64 ;;
esac
`,
    { mode: 0o755 },
  );
  fs.writeFileSync(
    path.join(root, 'gh'),
    `#!/usr/bin/env bash
set -eu
echo main >> gh-calls
[[ "$*" == 'api repos/zvenfit/zvenfit-frontend/git/ref/heads/main --jq .object.sha' ]]
[[ "$STUB_MAIN_SHA" != unavailable ]]
echo "$STUB_MAIN_SHA"
`,
    { mode: 0o755 },
  );
  const summary = path.join(root, 'summary');
  const script = path.join(__dirname, '../cleanup-bucket-assets.cjs');
  const local = {
    PATH: root + path.delimiter + process.env.PATH,
    CLEANUP_ENVIRONMENT: 'staging',
    CLEANUP_JOB_URL: 'https://github.com/zvenfit/zvenfit-frontend/actions/runs/123/job/789',
    GITHUB_STEP_SUMMARY: summary,
  };
  const dispatch = {
    ...local,
    CLEANUP_EXECUTE: 'true',
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'zvenfit/zvenfit-frontend',
    GITHUB_SHA: sha,
    STUB_MAIN_SHA: sha,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_WORKFLOW_REF: 'zvenfit/zvenfit-frontend/.github/workflows/cleanup-assets.yml@refs/heads/main',
    GITHUB_JOB: 'cleanup',
    RUNNER_TEMP: path.dirname(root),
  };
  fs.symlinkSync(path.resolve(__dirname, '..'), path.join(root, 'scripts'), 'dir');
  const shell = ['-e', '-o', 'pipefail', '-c', cleanupStep('Verify live HTML and process candidates')];
  return { root, sha, summary, script, local, dispatch, shell };
}

test('the rebuild reads the deployed build inputs after rotation', t => {
  const { root, script, local } = dispatchFixture(t);
  const metadata = path.join(root, 'metadata');
  const checkout = path.join(path.dirname(root), 'source');
  execFileSync('git', ['clone', '--quiet', root, checkout]);
  const expected = {
    LEAD_API_URL: 'https://deployed.invalid/lead',
    SCHEDULE_API_URL: 'https://deployed.invalid/schedule',
    TRAFFIC_API_URL: 'https://deployed.invalid/traffic',
    Y_MAPS_API_KEY: 'deployed-key',
    YANDEX_METRIKA_ID: '',
  };
  const observed = path.join(root, 'fixture-inputs.json');
  fs.writeFileSync(
    path.join(root, 'docker'),
    [
      '#!/usr/bin/env node',
      'const fs = require("node:fs"); fs.readFileSync(0);',
      'const names = ' + JSON.stringify(Object.keys(expected)) + ';',
      'fs.writeFileSync(process.env.FIXTURE_INPUTS, JSON.stringify(Object.fromEntries(names.map(k => [k,process.env[k]]))));',
    ].join('\n'),
    { mode: 0o755 },
  );
  const rebuild = (overrides = {}) => {
    const output = execFileSync(process.execPath, [script, '--rebuild', checkout], {
      cwd: root,
      env: {
        ...local,
        FIXTURE_INPUTS: observed,
        Y_MAPS_API_KEY: 'new-value',
        LEAD_API_URL: 'https://current.invalid',
        YANDEX_METRIKA_ID: '654321',
        ...overrides,
      },
      encoding: 'utf8',
      stdio: 'pipe',
    });
    assert.equal(output, '');
    fs.rmdirSync(path.join(checkout, 'dist')); // the inert Docker command leaves an empty mount point
    return JSON.parse(fs.readFileSync(observed));
  };
  assert.deepEqual(rebuild(), expected);
  fs.appendFileSync(path.join(root, 'dist/index.html'), `<script>const sdk = 'https://mc.yandex.ru/metrika/tag.js?id=123456';</script>`);
  assert.deepEqual(rebuild({ CLEANUP_ENVIRONMENT: 'production', STUB_BUCKET: 'zvenfit-frontend' }), {
    ...expected,
    YANDEX_METRIKA_ID: '123456',
  });
  const workflow = fs.readFileSync(path.join(__dirname, '../../.github/workflows/cleanup-assets.yml'), 'utf8');
  assert.doesNotMatch(
    workflow,
    /vars\.Y_MAPS_API_KEY|yc serverless function get|https:\/\/staging\.zvenfit\.ru\/api\//,
  );

  const map = path.join(root, 'dist/js/maps-config.js');
  fs.writeFileSync(map, 'window.ZVENFIT_MAPS = {"apiKey":""};\n');
  assert.throws(rebuild, /configs differ from the release metadata/);
  // Old SHA/version-only stamps can still reconstruct a dry-run, including an empty maps key.
  const stamp = JSON.parse(fs.readFileSync(metadata));
  delete stamp.Metadata['Runtime-Config-Sha256'];
  fs.writeFileSync(metadata, JSON.stringify(stamp));
  assert.deepEqual(rebuild(), { ...expected, Y_MAPS_API_KEY: '' });
  fs.writeFileSync(path.join(root, 'dist/js/traffic-config.js'), 'window.ZVENFIT_TRAFFIC_API = getUrl();\n');
  assert.throws(rebuild, /Invalid public runtime config: js\/traffic-config.js/);
  assert.ok(!fs.existsSync(path.join(root, 'removed')));
});

test('planning verifies rebuilt configs and matching stamps on every page, preserving legacy dry-run', t => {
  const stale = object('_astro/stale.png');
  const box = fixture(t, [stale]);
  const legacy = { sha: release.sha, version: release.version };
  const read = box.client.readHtml;
  box.client.readHtml = key => ({ ...read(key), release: key === '404.html' ? legacy : release });
  for (const execute of [false, true]) assert.throws(() => box.run(execute), /Mixed deployment on 404.html/);
  box.client.readHtml = read;
  fs.writeFileSync(path.join(box.root, 'dist/js/maps-config.js'), 'window.ZVENFIT_MAPS = {"apiKey":"new"};\n');
  for (const execute of [false, true])
    assert.throws(() => box.run(execute), /configs differ from the release metadata/);
  box.client.deployment = () => legacy;
  box.client.readHtml = key => ({ ...read(key), release: legacy });
  assert.throws(() => box.run(true), /Missing runtime config digest/);
  assert.deepEqual(box.reports, []);
  assert.deepEqual(box.run(), [stale]);
  assert.deepEqual(box.removed, []);
});

test('the CLI only reads and the dispatch step deletes exactly the verified candidates on execute', t => {
  const { root, sha, summary, script, local, dispatch, shell } = dispatchFixture(t);
  function refused(target, env, error) {
    const result = spawnSync(process.execPath, [script, target], { cwd: root, env, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
  }
  // Even a shell with a copy of the job environment cannot pass a local dist for execute.
  refused(root, { ...local, CLEANUP_EXECUTE: 'true' }, /Local cleanup is dry-run only/);
  refused(root, dispatch, /Local cleanup is dry-run only/);
  refused('--workflow', { ...local, CLEANUP_EXECUTE: 'true' }, /requires the manual cleanup job/);
  refused('--workflow', dispatch, /requires the manual cleanup job/);
  assert.equal(fs.existsSync(path.join(root, 'calls')), false);

  const cli = (...args) =>
    execFileSync(process.execPath, [script, ...args], { cwd: root, env: local, encoding: 'utf8' });
  assert.equal(cli('--deployment'), `sha=${sha}\nversion=175\n`);
  cli(root);
  assert.deepEqual(fs.readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n'), [
    'head-object',
    'head-object',
    'list-objects-v2',
    ...['_astro/live.css', '_astro/app.js', '_astro/font.woff2', '_astro/stale.js', ...Object.keys(runtime)].map(
      () => 'head-object',
    ),
    ...Object.keys(runtime).map(() => 'get-object'),
    ...['404.html', 'index.html', '_astro/app.js', '_astro/live.css'].map(() => 'get-object'),
  ]);
  assert.match(fs.readFileSync(summary, 'utf8'), /<code>_astro\/stale\.js<\/code>/);

  // Importing the planner with the dispatch environment still only computes keys.
  const readOnly = execFileSync(
    process.execPath,
    ['-e', 'const plan = require(process.argv[1]).planForWorkflow(); console.log(JSON.stringify(plan));', script],
    { cwd: root, env: dispatch, encoding: 'utf8' },
  );
  assert.deepEqual(JSON.parse(readOnly.trim().split('\n').at(-1)), {
    bucket: 'zvenfit-frontend-staging',
    execute: true,
    keys: ['_astro/stale.js'],
  });
  assert.equal(fs.existsSync(path.join(root, 'removed')), false);

  for (const change of [
    { GITHUB_EVENT_NAME: 'push' },
    { GITHUB_JOB: 'quality' },
    { GITHUB_WORKFLOW_REF: dispatch.GITHUB_WORKFLOW_REF.replace('main', 'other') },
    { RUNNER_TEMP: '' },
  ]) {
    const rejected = spawnSync('bash', shell, { cwd: root, env: { ...dispatch, ...change }, encoding: 'utf8' });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /requires the manual cleanup job/);
  }
  execFileSync('bash', shell, { cwd: root, env: { ...dispatch, CLEANUP_EXECUTE: 'false' } });
  assert.equal(fs.existsSync(path.join(root, 'removed')), false);
  execFileSync('bash', shell, { cwd: root, env: dispatch });
  assert.deepEqual(fs.readFileSync(path.join(root, 'removed'), 'utf8').trim().split('\n'), ['_astro/stale.js']);
  assert.match(fs.readFileSync(summary, 'utf8'), /Confirmed deletions: 1 of 1/);
});

test('the dispatch stops before reporting candidates or deleting when a directly served HTML key is found', t => {
  const { root, dispatch, shell, summary } = dispatchFixture(t, [object('_astro/stale.js'), object('campaign')]);
  for (const execute of ['false', 'true']) {
    const result = spawnSync('bash', shell, {
      cwd: root,
      env: { ...dispatch, CLEANUP_EXECUTE: execute, STUB_HTML_KEY: 'campaign' },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /document outside the release page set: campaign/);
    assert.ok(!result.stdout.includes('Candidates:'));
    assert.equal(fs.existsSync(summary), false);
    assert.equal(fs.existsSync(path.join(root, 'removed')), false);
  }
});

test('the workflow shell refuses a fragment-referenced candidate before its deletion loop', t => {
  const { root, dispatch, shell, summary } = dispatchFixture(t);
  fs.appendFileSync(
    path.join(root, 'dist/index.html'),
    `<script>document.body.innerHTML='<img src="/_astro/stale.js">'</script>`,
  );
  for (const execute of ['false', 'true']) {
    const result = spawnSync('bash', shell, {
      cwd: root,
      env: { ...dispatch, CLEANUP_EXECUTE: execute },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing referenced asset _astro\/stale.js/);
    assert.equal(fs.existsSync(summary), false);
    assert.equal(fs.existsSync(path.join(root, 'removed')), false);
    assert.ok(!fs.readFileSync(path.join(root, 'calls'), 'utf8').includes('delete-object'));
  }
});

test('a stale dispatch can repeat a dry-run but only the current main policy can delete', t => {
  const { root, dispatch, shell, summary } = dispatchFixture(t);
  const futureMain = 'b'.repeat(40);
  const run = overrides =>
    spawnSync('bash', shell, { cwd: root, env: { ...dispatch, ...overrides }, encoding: 'utf8' });
  const dry = run({ STUB_MAIN_SHA: 'unavailable', CLEANUP_EXECUTE: 'false' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(fs.readFileSync(summary, 'utf8'), /_astro\/stale\.js/);
  assert.ok(!fs.existsSync(path.join(root, 'gh-calls')));
  for (const head of [futureMain, 'unavailable', 'invalid']) {
    const result = run({ STUB_MAIN_SHA: head });
    assert.notEqual(result.status, 0);
    assert.ok(!fs.existsSync(path.join(root, 'removed')));
  }
  assert.equal(fs.readFileSync(path.join(root, 'gh-calls'), 'utf8'), 'main\nmain\nmain\n');
  // The current policy may clean a site which is still serving the previous release.
  const current = run({ GITHUB_SHA: futureMain, STUB_MAIN_SHA: futureMain });
  assert.equal(current.status, 0, current.stderr);
  assert.equal(fs.readFileSync(path.join(root, 'removed'), 'utf8'), '_astro/stale.js\n');
});

test('an interrupted execute preserves the last confirmed count and key before starting the next delete', t => {
  const keys = ['_astro/first.js', '_astro/second.js', '_astro/third.js'];
  const { root, dispatch, shell, summary } = dispatchFixture(
    t,
    keys.map(key => object(key)),
  );
  const interrupted = spawnSync('bash', shell, {
    cwd: root,
    env: { ...dispatch, STUB_CANCEL_ON: keys[1] },
    encoding: 'utf8',
  });
  assert.ok(interrupted.signal === 'SIGTERM' || interrupted.status === 143, interrupted.stderr);
  assert.equal(fs.readFileSync(path.join(root, 'removed'), 'utf8'), keys[0] + '\n');
  assert.match(interrupted.stdout, /Confirmed deletion 1\/3: "_astro\/first.js"/);
  assert.doesNotMatch(interrupted.stdout, /Confirmed deletion 2\/3/);
  assert.deepEqual(fs.readFileSync(summary, 'utf8').match(/Confirmed deletions: .*/g), [
    'Confirmed deletions: 1 of 3.',
  ]);
  const remaining = execFileSync('bash', shell, {
    cwd: root,
    env: { ...dispatch, CLEANUP_EXECUTE: 'false' },
    encoding: 'utf8',
  });
  assert.match(remaining, /Candidates: \*\*2\*\*/);
  assert.ok(!remaining.includes(keys[0]));
  assert.ok(remaining.includes(keys[1]) && remaining.includes(keys[2]));
});

// Long legal keys exercise Markdown escaping and the UTF-8 byte limit with a small inventory.
function largeCandidateTable(extension) {
  return Array.from({ length: 330 }, (_, i) =>
    object('_astro/' + '&'.repeat(570) + 'я'.repeat(200) + String(i).padStart(3, '0') + extension, old, 2),
  );
}

test('a candidate table over the UTF-8 summary limit remains complete in the linked attempt log', t => {
  const objects = largeCandidateTable('.css');
  const { root, dispatch, shell, summary } = dispatchFixture(t, objects);
  const output = execFileSync('bash', shell, {
    cwd: root,
    env: { ...dispatch, CLEANUP_EXECUTE: 'false' },
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  assert.ok(output.length < 1024 * 1024 && Buffer.byteLength(output) > 1024 * 1024);
  const listed = [...output.matchAll(/<code>([^<]+)<\/code>/g)].map(m => m[1].replaceAll('&#38;', '&'));
  assert.deepEqual(
    listed,
    objects.map(o => o.Key),
  );
  const compact = fs.readFileSync(summary, 'utf8');
  assert.ok(Buffer.byteLength(compact) < 1024 * 1024 - 128);
  assert.match(compact, /Candidates: \*\*330\*\* · Total bytes: \*\*660\*\*/);
  assert.match(compact, /LastModified strictly before/);
  assert.ok(compact.includes('[job log](' + dispatch.CLEANUP_JOB_URL + ')'));
  assert.equal(fs.existsSync(path.join(root, 'removed')), false);
});

test('early execute failures flush every candidate row to the linked log before any deletion', t => {
  const objects = largeCandidateTable('.png');
  const { root, dispatch, shell, summary } = dispatchFixture(t, objects);
  const listingPath = path.join(root, 'listing');
  const listing = JSON.parse(fs.readFileSync(listingPath, 'utf8'));
  for (const [head, uploaded, reason] of [
    [dispatch.GITHUB_SHA, new Date().toISOString(), /Rollback window is still open/],
    ['b'.repeat(40), '2000-01-01T00:00:00Z', /requires the current main revision/],
  ]) {
    listing.Contents.find(o => o.Key === 'index.html').LastModified = uploaded;
    fs.writeFileSync(listingPath, JSON.stringify(listing));
    fs.writeFileSync(summary, '');
    const result = spawnSync('bash', shell, {
      cwd: root,
      env: { ...dispatch, STUB_MAIN_SHA: head },
      encoding: 'utf8',
      maxBuffer: 4 * 1024 * 1024,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, reason);
    const keys = [...result.stdout.matchAll(/<code>([^<]+)<\/code>/g)].map(match => match[1].replaceAll('&#38;', '&'));
    assert.equal(keys.length, objects.length);
    assert.deepEqual(
      keys,
      objects.map(o => o.Key),
    );
    assert.ok(fs.readFileSync(summary, 'utf8').includes('[job log](' + dispatch.CLEANUP_JOB_URL + ')'));
    assert.ok(!fs.readFileSync(path.join(root, 'calls'), 'utf8').includes('delete-object'));
  }
});

test('concurrent ephemeral sessions use a bucket prefix for reads and grant delete only for execute', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-session-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(dir, 'curl'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const argument = name => process.argv[process.argv.indexOf(name) + 1];
const request = JSON.parse(fs.readFileSync(argument('--data-binary').slice(1), 'utf8'));
fs.writeFileSync(process.env.POLICY_CAPTURE, request.policy);
fs.writeFileSync(argument('--output'), JSON.stringify({accessKeyId:'fixture',secret:'fixture',sessionToken:'fixture'}));
process.stdout.write('200');`,
    { mode: 0o755 },
  );
  const sessions = [
    ['cleanup-plan', 'zvenfit-frontend'],
    ['cleanup-execute', 'zvenfit-frontend-staging'],
  ];
  await Promise.all(
    sessions.map(async ([mode, bucket]) => {
      const capture = path.join(dir, mode + '.json');
      await promisify(execFile)('bash', [path.join(__dirname, '../issue-ephemeral-storage-key.sh')], {
        cwd: dir,
        env: {
          PATH: dir + path.delimiter + process.env.PATH,
          YC_IAM_TOKEN: 'fixture',
          YC_DEPLOY_SERVICE_ACCOUNT_ID: 'fixture',
          STORAGE_SESSION_MODE: mode,
          OBJECT_STORAGE_BUCKET: bucket,
          TMPDIR: dir,
          GITHUB_ENV: path.join(dir, mode + '.env'),
          POLICY_CAPTURE: capture,
        },
      });
      const { Statement } = JSON.parse(fs.readFileSync(capture, 'utf8'));
      const arn = 'arn:aws:s3:::' + bucket;
      const grant = (action, resource) => ({ Effect: 'Allow', Principal: '*', Action: [action], Resource: [resource] });
      const expected = [grant('s3:ListBucket', arn), grant('s3:GetObject', arn + '/*')];
      if (mode === 'cleanup-execute') expected.push(grant('s3:DeleteObject', arn + '/_astro/*'));
      assert.deepEqual(Statement, expected);
    }),
  );
});
