'use strict';

// Use the deployed checkout's fresh dist/. The control script comes from main.
// See knowledge-base/staging-runbook.md for the rollback window and recovery.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { MIMEType } = require('node:util');

const { parse, parseFragment } = require('parse5');
const { checkXmlDocument } = require('./lib/cleanup-xml.cjs');
const importMaps = require('@import-maps/resolve');
const css = require('css-tree');
const ts = require('typescript');
const { parse: parseImports } = require('es-module-lexer');
const { PRODUCTION, STAGING } = require('./validate-deployment-config.cjs');

const { configDigest, deployedInputs } = require('./lib/deployed-site-config.cjs');

const { routeToUrl } = require('./check-routes.cjs');
const { gatewayPaths } = require('./generate-staging-gateway-spec.cjs');

// A noncharacter marks runtime interpolations while the HTML parser reads complete static attributes.
const MARKUP_SLOT = '\uFDD0';
const DAY = 86_400_000;
// Leave space within GitHub's 1 MiB step limit for the execute progress line.
const PLAN_SUMMARY_BYTES = 1024 * 1024 - 1024;
const MIN_AGE_DAYS = 2; // Derivation in knowledge-base/cdn-runbook.md.
const SITES = new Map([
  ['staging', STAGING],
  ['production', PRODUCTION],
]);
const WORKFLOW_REF = 'zvenfit/zvenfit-frontend/.github/workflows/cleanup-assets.yml@refs/heads/main';

// https://mimesniff.spec.whatwg.org/#javascript-mime-type
const classicScriptTypes = new Set([
  'application/ecmascript',
  'application/javascript',
  'application/x-ecmascript',
  'application/x-javascript',
  'text/ecmascript',
  'text/javascript',
  'text/javascript1.0',
  'text/javascript1.1',
  'text/javascript1.2',
  'text/javascript1.3',
  'text/javascript1.4',
  'text/javascript1.5',
  'text/jscript',
  'text/livescript',
  'text/x-ecmascript',
  'text/x-javascript',
]);
const rasterTypes = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
]);

function options(env) {
  const environment = env.CLEANUP_ENVIRONMENT;
  const bucket = SITES.get(environment)?.s3Bucket;
  if (!bucket) throw new Error('Select staging or production');
  const execute = env.CLEANUP_EXECUTE ?? 'false';
  if (!['true', 'false'].includes(execute)) throw new Error('execute must be true or false');
  const prefix = env.CLEANUP_PREFIXES ?? '_astro/';
  if (prefix !== '_astro/') throw new Error('Only the _astro/ prefix is enabled before release B');
  const days = env.CLEANUP_MIN_AGE_DAYS ?? String(MIN_AGE_DAYS);
  if (!/^\d+$/.test(days) || !Number.isSafeInteger(Number(days) * DAY) || Number(days) < MIN_AGE_DAYS) {
    throw new Error(`min_age_days must be a whole number of at least ${MIN_AGE_DAYS}`);
  }
  return { environment, bucket, prefix, execute: execute === 'true', days: Number(days) };
}

function deployment(metadata) {
  const fields = { 'deployed-sha': undefined, 'asset-version': undefined, 'runtime-config-sha256': undefined };
  for (const [key, value] of Object.entries(metadata ?? {})) {
    const name = key.toLowerCase();
    if (!Object.hasOwn(fields, name)) continue;
    if (fields[name] !== undefined && fields[name] !== value) throw new Error(`Conflicting release metadata: ${name}`);
    fields[name] = value;
  }
  const { 'deployed-sha': sha, 'asset-version': version, 'runtime-config-sha256': digest } = fields;
  if (!/^[0-9a-f]{40}$/.test(sha ?? '') || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(version ?? '')) {
    throw new Error('Missing or invalid release metadata on live HTML. Check the last site deployment.');
  }
  if (digest !== undefined && !/^[0-9a-f]{64}$/.test(digest)) throw new Error('Invalid runtime config digest');
  return { sha, version, digest };
}

function bucketClient(bucket, tempDir) {
  function aws(operation, ...args) {
    return execFileSync(
      'aws',
      [
        's3api',
        operation,
        '--bucket',
        bucket,
        '--endpoint-url',
        'https://storage.yandexcloud.net',
        '--region',
        'ru-central1',
        '--output',
        'json',
        '--no-cli-pager',
        ...args,
      ],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
    );
  }
  function readObject(key) {
    // The temporary file name never comes from an object key.
    const file = path.join(tempDir, 'object');
    const result = JSON.parse(aws('get-object', '--key', key, file));
    return { metadata: result.Metadata, body: fs.readFileSync(file) };
  }
  return {
    deployment() {
      return deployment(JSON.parse(aws('head-object', '--key', 'index.html')).Metadata);
    },
    list() {
      // aws paginates list-objects-v2 by default and combines Contents across pages.
      const result = JSON.parse(aws('list-objects-v2'));
      if (result.IsTruncated || result.NextContinuationToken || result.NextToken) {
        throw new Error('Incomplete bucket listing');
      }
      return result.Contents ?? [];
    },
    contentType(key) {
      return JSON.parse(aws('head-object', '--key', key)).ContentType;
    },
    readHtml(key) {
      const { metadata, body } = readObject(key);
      return { release: deployment(metadata), html: body };
    },
    readAsset(key) {
      return readObject(key).body;
    },
  };
}

// A 404 is served at the missing request URL, which may be anywhere in the site.
class ErrorPageUrl extends URL {
  constructor(root, deployedKeys, files) {
    super('404.html', root);
    this.assetSuffixes = new Map();
    for (const key of deployedKeys) {
      if (!key.startsWith('_astro/') || files.has(key)) continue;
      for (let start = 0; start < key.length; ) {
        this.assetSuffixes.set(key.slice(start), key);
        const slash = key.indexOf('/', start);
        if (slash < 0) break;
        start = slash + 1;
      }
    }
  }

  referenceKind(value) {
    // For special URLs the browser accepts backslashes and same-scheme relative paths.
    const reference = String(value)
      .replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '')
      .replace(/[\t\r\n]/g, '');
    const scheme = reference.match(/^[a-z][a-z0-9+.-]*:/i)?.[0] ?? '';
    if (scheme && scheme.toLowerCase() !== this.protocol) return 'fixed';
    const rest = reference.slice(scheme.length);
    if (rest === '' || /^[?#]/.test(rest)) return 'same-document';
    return /^[/\\]/.test(rest) ? 'fixed' : 'relative';
  }

  requireFixedPath(value) {
    if (this.referenceKind(value) === 'relative')
      throw new Error('Cannot verify a path-relative URL on 404.html: ' + value);
  }
}

const storageHosts = new Set(['storage.yandexcloud.net', 'website.yandexcloud.net']);

// Staging serves documents through its private gateway. Production also exposes
// the public bucket by object URL and website route, in both storage URL formats.
function documentRoots(site) {
  const roots = site.allowedOrigins.map(origin => ({ base: new URL(origin), routes: true }));
  if (site === PRODUCTION) {
    for (const host of storageHosts) {
      const routes = host === 'website.yandexcloud.net';
      for (const scheme of ['https:', 'http:']) {
        roots.push(
          { base: new URL(`${scheme}//${site.s3Bucket}.${host}/`), routes },
          { base: new URL(`${scheme}//${host}/${site.s3Bucket}/`), routes },
        );
      }
    }
  }
  return roots;
}

function objectPath(key) {
  return '/' + key.split('/').map(encodeURIComponent).join('/');
}

function storageDocumentUrl(key, site) {
  return new URL('/' + site.s3Bucket + objectPath(key), 'https://storage.yandexcloud.net');
}

function siteKey(value, base, site) {
  if (!URL.canParse(value, base)) return;
  const url = new URL(value, base);
  if (!['https:', 'http:'].includes(url.protocol)) return;
  // The production CDN redirects requests on the default HTTP port to HTTPS.
  if (
    site === PRODUCTION &&
    url.protocol === 'http:' &&
    !url.port &&
    site.allowedOrigins.includes('https://' + url.host)
  ) {
    url.protocol = 'https:';
  }
  let key;
  if (
    site.allowedOrigins.includes(url.origin) ||
    url.host === `${site.s3Bucket}.storage.yandexcloud.net` ||
    url.host === `${site.s3Bucket}.website.yandexcloud.net`
  ) {
    key = url.pathname.slice(1);
  } else if (storageHosts.has(url.host) && url.pathname.startsWith(`/${site.s3Bucket}/`)) {
    key = url.pathname.slice(site.s3Bucket.length + 2);
  }
  if (key !== undefined) {
    return decodeURIComponent(key.replace(/%(?![0-9a-f]{2})/gi, '%25'));
  }
}

function assetKey(value, base, site) {
  const key = siteKey(value, base, site);
  if (key?.startsWith('_astro/')) return key;
}

function addAssetUrl(refs, value, base, site) {
  if (base instanceof ErrorPageUrl) base.requireFixedPath(value);
  const key = assetKey(value, base, site);
  if (key) refs.add(key);
}

// Arbitrary CSS strings and data-* attributes can be text or asset URLs.
function addPossibleAsset(refs, value, base, site, deployedKeys) {
  const key =
    base instanceof ErrorPageUrl && base.referenceKind(value) === 'relative'
      ? base.assetSuffixes.get(siteKey(value, base, site))
      : assetKey(value, base, site);
  if (deployedKeys.has(key)) refs.add(key);
}

const cssImageFunctions = new Set(['url', 'image-set', '-webkit-image-set', 'image', 'src']);

function hasCssResourceToken(text, includeStrings) {
  let found = false;
  css.tokenize(text, (type, start, end) => {
    const fn = type === css.tokenTypes.Function && css.ident.decode(text.slice(start, end - 1)).toLowerCase();
    if (
      fn === 'var' ||
      cssImageFunctions.has(fn) ||
      type === css.tokenTypes.Url ||
      type === css.tokenTypes.BadUrl ||
      (includeStrings && type === css.tokenTypes.String)
    )
      found = true;
  });
  return found;
}

// Unregistered custom properties keep their tokens until substitution. Resolve possible URLs
// at each var() use, after all stylesheets have been visited, including chains of aliases.
function cssAssetReferences(refs, site, deployedKeys) {
  const scriptStyles = { declarationList: new Set(), stylesheet: new Set() };
  const styleBases = new Map();
  const literals = new Map();
  const aliases = new Map();
  const consumers = new Map();

  function record(map, key, item) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(item);
  }

  function addPossibleUrl(value, base) {
    addPossibleAsset(refs, value, base, site, deployedKeys);
  }

  function collect(ast, base, visitCode, finalBase = base, svgValue = false) {
    css.walk(ast, function (node) {
      let property = this.declaration && css.ident.decode(this.declaration.property);
      if (
        property?.toLowerCase() === 'initial-value' &&
        css.ident.decode(this.atrule?.name ?? '').toLowerCase() === 'property'
      ) {
        const registered = this.atrule.prelude?.children?.first;
        if (registered?.type === 'Identifier') property = css.ident.decode(registered.name);
      }
      const custom = property?.startsWith('--');
      if (node.type === 'Raw') {
        // New CSS syntax may be retained as opaque text. Do not overlook a hidden URL or var().
        if (hasCssResourceToken(node.value, custom))
          throw new Error(
            'Cannot verify CSS ' + (custom ? 'custom property' : 'resource') + ' expression at ' + base.pathname,
          );
      } else if (node.type === 'Function' && css.ident.decode(node.name).toLowerCase() === 'var') {
        const name = node.children.first;
        if (name?.type !== 'Identifier') throw new Error('Cannot verify CSS var()');
        const dependency = css.ident.decode(name.name);
        if (custom) record(aliases, property, dependency);
        else {
          record(consumers, base, dependency);
          if (base !== finalBase) record(consumers, finalBase, dependency);
        }
      } else if (custom && (node.type === 'Url' || node.type === 'String')) {
        // An image-set() may receive its quoted URL from a custom property.
        record(literals, property, node.value);
        // Keep the declaration base too: a registered URL property can compute its value there.
        addPossibleUrl(node.value, base);
      } else if (
        node.type === 'String' &&
        this.function &&
        css.ident.decode(this.function.name).toLowerCase() === 'var'
      ) {
        addPossibleUrl(node.value, base);
        if (base !== finalBase) addPossibleUrl(node.value, finalBase);
      } else if (node.type === 'Atrule' && css.ident.decode(node.name).toLowerCase() === 'import') {
        let target = node.prelude?.children?.first;
        if (target?.type === 'Function' && css.ident.decode(target.name).toLowerCase() === 'url')
          target = target.children.first;
        if (!visitCode || !target || !['String', 'Url'].includes(target.type))
          throw new Error('Cannot verify CSS @import');
        addAssetUrl(refs, target.value, base, site);
        visitCode(new URL(target.value, base), 'css');
      } else if (
        node.type === 'Url' ||
        (node.type === 'String' &&
          this.function &&
          cssImageFunctions.has(css.ident.decode(this.function.name).toLowerCase()))
      ) {
        // Script-written styles have several possible bases. Only an existing bucket key is at risk.
        if (!visitCode) addPossibleUrl(node.value, base);
        else if (!svgValue || !node.value.startsWith('#')) addAssetUrl(refs, node.value, base, site);
      }
    });
  }

  function scan(value, context, base, visitCode, finalBase = base) {
    if (context === 'stylesheet') styleBases.set(base.href, base);
    collect(css.parse(value, { context, parseCustomProperty: true }), base, visitCode, finalBase, context === 'value');
  }

  function resolve(documentBases = []) {
    // A CSSOM write may target an element's inline style or a rule in a linked stylesheet.
    for (const [href, base] of documentBases) styleBases.set(href, base);
    for (const [context, sources] of Object.entries(scriptStyles)) {
      for (const source of sources) {
        const ast = css.parse(source, { context, parseCustomProperty: true });
        for (const base of styleBases.values()) collect(ast, base);
      }
    }
    for (const [base, names] of consumers) {
      // Set iteration includes newly added aliases and visits each name once even in a cycle.
      for (const name of names) {
        for (const alias of aliases.get(name) ?? []) names.add(alias);
        for (const value of literals.get(name) ?? []) addPossibleUrl(value, base);
      }
    }
  }
  return { scan, resolve, scriptStyles };
}

function addModuleReferences(source, base, importMap, visitCode) {
  const [imports] = parseImports(source);
  for (const { type, specifier, glob } of imports) {
    if (type === 'import-meta') continue;
    if (!specifier || glob) throw new Error(`Cannot verify a computed module import in ${base.pathname}`);
    if (base instanceof ErrorPageUrl && /^(?:\.\.?[/\\]|https:)/i.test(specifier)) base.requireFixedPath(specifier);
    const { resolvedImport } = importMaps.resolve(specifier, importMap, base);
    if (resolvedImport) visitCode(resolvedImport, 'module');
  }
}

// A classic script can load a site asset through Image, fetch, a worker, etc.
function addScriptLiterals(
  refs,
  script,
  bases,
  scriptUrl,
  site,
  deployedKeys,
  queueMarkup,
  visitProgramLiteral,
  inspectNode,
) {
  const errorBase = [...bases].find(base => base instanceof ErrorPageUrl);
  const assetBases = [...bases].filter(base => assetKey('.', base, site));
  const { origin } = script;
  function visit(node) {
    if (inspectNode) inspectNode(node);
    const dynamic = ts.isTemplateExpression(node);
    const addition = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
    const argument = enclosingArgument(node);
    const parent = argument.parent;
    const urlArgs = urlConstructorArguments(parent);
    // Constructing a base does not fetch its path (which may be just a directory).
    if (
      urlConstructorArguments(node) &&
      (urlArgs?.[1] === argument ||
        (ts.isVariableDeclaration(parent) && parent.initializer === argument && script.onlyUsedAsUrlBase(parent))) &&
      script.address(node, origin).fixed
    )
      return;
    const method = ts.isCallExpression(node) && memberName(node.expression);
    if (
      dynamic ||
      addition ||
      method === 'join' ||
      method === 'concat' ||
      ts.isStringLiteralLike(node) ||
      urlArgs?.[0] === argument
    ) {
      if (urlArgs?.[1] === argument) return; // A base URL need not itself identify a file.
      const { text: value, fixed } = script.address(node, origin);
      const markup = fixed ? value : script.markupPattern(node);
      if (/<[a-z][\w:-]*(?=[\s/>])/i.test(markup) && !urlArgs) {
        for (const base of bases) {
          queueMarkup(markup, base, !fixed);
          // A key may itself contain markup-like characters.
          const key = assetKey(value, base, site);
          if (fixed && deployedKeys.has(key)) refs.add(key);
        }
        if (!fixed) ts.forEachChild(node, visit);
        return;
      }
      // Module specifiers resolve against the module URL and are handled by addModuleReferences.
      if (
        parent.moduleSpecifier === argument ||
        (ts.isCallExpression(parent) && parent.expression.kind === ts.SyntaxKind.ImportKeyword)
      )
        return;
      let knownBase;
      const baseArg = urlArgs?.[1];
      if (baseArg && urlArgs[0] === argument) {
        const base = script.address(baseArg, origin);
        if (base.fixed && URL.canParse(base.text)) knownBase = base.text;
        if (
          ts.isPropertyAccessExpression(baseArg) &&
          baseArg.name.text === 'url' &&
          ts.isMetaProperty(baseArg.expression)
        )
          knownBase = scriptUrl;
        if (!knownBase && rootedAtLocation(value, baseArg)) knownBase = origin;
        if (!knownBase && fixed && !URL.canParse(value))
          throw new Error('Cannot verify the explicit URL base for ' + value);
      }
      const pathHint = value.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      // Ordinary relative URLs use the document base. Check all possible pages of a shared script.
      const explicit = knownBase || pathHint.includes('_astro/');
      // Workers resolve fetch()/importScripts() against their own URL. A shared script can
      // run in either context; retain any actual bucket key that its literal could address.
      const fixedPath = fixed || /[?#]/.test(value);
      if (visitProgramLiteral && fixedPath && value) {
        for (const base of knownBase ? [knownBase] : bases) visitProgramLiteral(value, base);
      }
      if (
        !fixedPath &&
        pathHint.endsWith('/_astro') &&
        (knownBase ? [knownBase] : [...bases]).some(base => assetKey(value + '/', base, site))
      )
        throw new Error('Cannot verify a computed asset URL: ' + value);
      if (
        !fixedPath &&
        dynamic &&
        node.templateSpans.some(span => /(?:_|%5f)astro(?:\/|%2f)/i.test(span.literal.text))
      ) {
        if (!externalOrigin(value, scriptUrl, site))
          throw new Error('Cannot verify a computed asset URL in ' + scriptUrl.href);
      }
      if (
        errorBase &&
        (!knownBase || knownBase instanceof ErrorPageUrl) &&
        errorBase.referenceKind(value) === 'relative'
      ) {
        // Relative string literals may be DOM data or requests. At an unknown URL a
        // normalized suffix can address any matching old key, including in a subdirectory.
        const suffix = siteKey(value, errorBase, site);
        const missing = errorBase.assetSuffixes.get(suffix);
        if (fixedPath && missing)
          throw new Error('Incomplete dist: missing referenced asset ' + missing + ' (404.html)');
        if (!fixedPath && explicit) throw new Error('Cannot verify a path-relative asset URL on 404.html: ' + value);
      }
      if (fixedPath && !knownBase) {
        const workerKey = assetKey(value, scriptUrl, site);
        if (deployedKeys.has(workerKey)) refs.add(workerKey);
      }
      // Numeric arithmetic and other unknown additions need their operands inspected.
      const targets = knownBase ? [knownBase] : explicit ? bases : addition && !fixed ? [] : assetBases;
      for (const base of targets) {
        const key = assetKey(value, base, site);
        if (!key) continue;
        if (!fixedPath) throw new Error('Cannot verify a computed asset URL: ' + value);
        // A named directory or path fragment may be combined at its use site.
        if (
          ts.isVariableDeclaration(parent) &&
          parent.initializer === argument &&
          parent.parent.flags & ts.NodeFlags.Const &&
          !deployedKeys.has(key) &&
          script.onlyUsedInComposition(parent)
        )
          continue;
        // Under an asset base ordinary strings can be event names or actual object keys.
        if (explicit || deployedKeys.has(key)) refs.add(key);
      }
      // Constant operands form one URL; a substring can name a different, stale object.
      if (addition && fixed) return;
    }
    ts.forEachChild(node, visit);
  }
  ts.forEachChild(script.tree, visit);
}

function constantInitializer(declaration) {
  if (
    declaration &&
    ts.isVariableDeclaration(declaration) &&
    ts.isIdentifier(declaration.name) &&
    declaration.parent.flags & ts.NodeFlags.Const
  )
    return declaration.initializer;
}

// Destructuring a fresh literal copies its property into the lexical const binding.
function destructuredInitializer(binding, bindingOf) {
  if (!binding || !ts.isBindingElement(binding) || binding.dotDotDotToken) return;
  const pattern = binding.parent;
  const declaration = pattern.parent;
  if (!ts.isVariableDeclaration(declaration) || !(declaration.parent.flags & ts.NodeFlags.Const)) return;
  const source = declaration.initializer;
  if (!source) return;
  let value;
  if (ts.isArrayBindingPattern(pattern) && ts.isArrayLiteralExpression(source)) {
    if (source.elements.some(ts.isSpreadElement)) return;
    value = source.elements[pattern.elements.indexOf(binding)];
  } else {
    const name = (binding.propertyName ?? binding.name).text;
    if (
      !name ||
      !ts.isObjectBindingPattern(pattern) ||
      !ts.isObjectLiteralExpression(source) ||
      !source.properties.every(prop => ts.isPropertyAssignment(prop) && !ts.isComputedPropertyName(prop.name))
    )
      return;
    value = source.properties.findLast(prop => prop.name.text === name)?.initializer;
    // An inherited property can prevent a missing own property from taking the default.
    if (
      !value &&
      (Object.hasOwn(Object.prototype, name) || source.properties.some(prop => prop.name.text === '__proto__'))
    )
      return;
  }
  while (value && ts.isParenthesizedExpression(value)) value = value.expression;
  if (
    !value ||
    ts.isOmittedExpression(value) ||
    ts.isVoidExpression(value) ||
    (ts.isIdentifier(value) && value.text === 'undefined' && !bindingOf(value))
  )
    return binding.initializer;
  return value;
}

// Root-relative paths need only the page's origin, even when its pathname is unknown.
function rootedAtLocation(value, base) {
  return /^[\/\\]/.test(value) && /^(?:(?:window|self|globalThis)\.)?location\.href$/.test(base.getText());
}

// Return the fixed portion of a request before its first runtime substitution.
function scriptAddressResolver(bindingOf, onlyUsedAsUrlBase, stringParts) {
  const constants = new Map();
  const unknown = { text: '', fixed: false };
  function address(node, origin) {
    if (ts.isIdentifier(node)) {
      const declaration = bindingOf(node);
      let init = constantInitializer(declaration) ?? destructuredInitializer(declaration, bindingOf);
      if (!init) return unknown;
      while (ts.isParenthesizedExpression(init)) init = init.expression;
      // const keeps the binding stable, but a URL object can be changed by any alias.
      if (urlConstructorArguments(init) && !onlyUsedAsUrlBase(declaration)) return unknown;
      if (!constants.has(origin)) constants.set(origin, new Map());
      const values = constants.get(origin);
      if (!values.has(declaration)) {
        // Stop cycles, and share results for aliases referenced more than once.
        values.set(declaration, unknown);
        values.set(declaration, address(init, origin));
      }
      return values.get(declaration);
    }
    const assembly = stringParts(node);
    if (assembly) {
      const pieces = assembly.parts.map(part => address(part, origin));
      const separator = assembly.separator ? address(assembly.separator, origin) : { text: assembly.glue, fixed: true };
      if (pieces.every(part => part.fixed) && separator.fixed)
        return { text: pieces.map(part => part.text).join(separator.text), fixed: true };
    }
    const args = urlConstructorArguments(node);
    if (args?.length) {
      const input = address(args[0], origin);
      if (!input.fixed) return unknown;
      let base;
      if (args[1]) {
        const relativeTo = address(args[1], origin);
        if (relativeTo.fixed) base = relativeTo.text;
        else if (rootedAtLocation(input.text, args[1])) base = origin;
        else return unknown;
      }
      const url = URL.parse(input.text, base);
      return url ? { text: url.href, fixed: true } : unknown;
    }
    if (ts.isStringLiteralLike(node)) return { text: node.text, fixed: true };
    if (
      ts.isPropertyAccessExpression(node) &&
      /^(?:(?:window|self|globalThis)\.)?location\.origin$/.test(node.getText())
    ) {
      return { text: origin, fixed: true };
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text;
      for (const span of node.templateSpans) {
        const part = address(span.expression, origin);
        text += part.text;
        if (!part.fixed) return { text, fixed: false };
        text += span.literal.text;
      }
      return { text, fixed: true };
    }
    if (ts.isParenthesizedExpression(node)) return address(node.expression, origin);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const left = address(node.left, origin);
      if (!left.fixed) return left;
      const right = address(node.right, origin);
      return { text: left.text + right.text, fixed: right.fixed };
    }
    return unknown;
  }
  return address;
}

function externalOrigin(prefix, base, site) {
  if (!/^(?:https?:)?\/\/[^/]+\//i.test(prefix)) return false;
  const url = new URL(prefix, base);
  return !storageHosts.has(url.host) && siteKey(url, base, site) === undefined;
}

function workerAddress(node, base, scriptUrl, site, resolve) {
  if (ts.isNewExpression(node) && node.expression.text === 'Request' && node.arguments?.length) {
    return workerAddress(node.arguments[0], base, scriptUrl, site, resolve);
  }
  if (ts.isNewExpression(node) && node.expression.text === 'URL' && node.arguments?.length === 2) {
    const [address, relativeTo] = node.arguments;
    if (relativeTo.getText() === 'import.meta.url') return workerAddress(address, scriptUrl, scriptUrl, site, resolve);
    const prefix = resolve(relativeTo, base.origin);
    if (prefix.fixed) return workerAddress(address, new URL(prefix.text), scriptUrl, site, resolve);
  }
  const { text, fixed } = resolve(node, base.origin);
  if (fixed || /[?#]/.test(text)) {
    if (base instanceof ErrorPageUrl) base.requireFixedPath(text);
    return new URL(text, base);
  }
  // Only a complete external origin is independent of the runtime filename.
  // Locally imported worker code can use an asset regardless of its own directory.
  if (externalOrigin(text, base, site)) return;
  throw new Error('Cannot verify a computed asset URL in ' + scriptUrl.href);
}

// Let TypeScript resolve container aliases and destructuring against the DOM library.
// The same symbols identify lexical const bindings. The program never emits or follows imports.
function scriptChecker(sourceFile) {
  const options = {
    allowJs: true,
    noResolve: true,
    strictBindCallApply: true,
    strictNullChecks: true,
    noEmit: true,
    types: [],
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    target: ts.ScriptTarget.ES2022,
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) => (name === sourceFile.fileName ? sourceFile : getSourceFile(name, ...args));
  return ts.createProgram([sourceFile.fileName], options, host).getTypeChecker();
}

function memberName(node, resolve) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) {
    if (ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
    const name = resolve?.(node.argumentExpression);
    if (name?.fixed) return name.text;
  }
}

function urlConstructorArguments(node) {
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL')
    return node.arguments;
}

function enclosingArgument(node) {
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent;
  return node;
}

function isWorkerMethod(declaration) {
  return declaration?.name?.text === 'register' && declaration.parent.name?.text === 'ServiceWorkerContainer';
}

// Inspect the registration method where it is obtained. After a callable escapes
// into another script, inspecting the eventual call cannot establish its identity.
function registrationTarget(node, getChecker, address) {
  const binding = ts.isBindingElement(node) && (node.propertyName ?? node.name).text === 'register';
  let name = memberName(node);
  if (!binding && ts.isElementAccessExpression(node) && name === undefined) {
    const key = address(node.argumentExpression, '');
    if (key.fixed) name = key.text;
    else if (ts.isNumericLiteral(node.argumentExpression)) return;
    else {
      const checker = getChecker();
      const keyType = checker.getTypeAtLocation(node.argumentExpression);
      const possibilities = keyType.isUnion() ? keyType.types : [keyType];
      if (possibilities.every(part => part.isLiteral())) {
        if (!possibilities.some(part => part.value === 'register')) return;
        name = 'register';
      } else {
        const receiver = checker.getTypeAtLocation(node.expression);
        const receivers = receiver.isUnion() ? receiver.types : [receiver];
        if (receivers.some(part => part.getProperty('register')?.declarations?.some(isWorkerMethod))) {
          throw new Error('Cannot verify a computed service worker property');
        }
        return;
      }
    }
  }
  if (!binding && name !== 'register') return;
  const type = getChecker().getTypeAtLocation(binding ? node.name : node);
  const possibleWorker = (type.isUnion() ? type.types : [type]).some(
    part =>
      part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ||
      part.getCallSignatures().some(sig => isWorkerMethod(sig.declaration)),
  );
  if (!possibleWorker) return;
  const ref = enclosingArgument(node);
  const use = ref.parent;
  if (
    ts.isTypeOfExpression(use) ||
    ts.isIfStatement(use) ||
    (ts.isPrefixUnaryExpression(use) && use.operator === ts.SyntaxKind.ExclamationToken)
  )
    return;
  if (
    ts.isBinaryExpression(use) &&
    use.left === ref &&
    [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(use.operatorToken.kind)
  )
    return;
  if (ts.isCallExpression(use) && use.expression === ref) return use.arguments[0];
  if (use.expression === ref) {
    const adapter = memberName(use);
    const method = enclosingArgument(use);
    const call = method.parent;
    if (ts.isCallExpression(call) && call.expression === method) {
      if (adapter === 'call') return call.arguments[1];
      if (adapter === 'apply' && call.arguments[1] && ts.isArrayLiteralExpression(call.arguments[1]))
        return call.arguments[1].elements[0];
      if (adapter === 'bind') {
        if (call.arguments[1]) return call.arguments[1];
        const bound = enclosingArgument(call);
        if (ts.isCallExpression(bound.parent) && bound.parent.expression === bound) return bound.parent.arguments[0];
      }
    }
  }
  throw new Error('Cannot verify an indirect service worker registration without a script URL');
}

// A shared script can run under many document bases. Parse and type-check its
// registrations once; resolve the returned argument nodes in each loading context.
function scriptCache(origin, scriptStyles, syntax) {
  const scripts = new Map();
  return source => {
    if (!scripts.has(source)) {
      if (!syntax.has(source)) {
        const tree = ts.createSourceFile('asset.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
        let checker;
        syntax.set(source, { tree, getChecker: () => (checker ??= scriptChecker(tree)) });
      }
      const { tree, getChecker } = syntax.get(source);
      const bindingOf = node => {
        const checker = getChecker();
        const symbol =
          ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
            ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : checker.getSymbolAtLocation(node);
        return symbol?.valueDeclaration;
      };
      const urlBaseBindings = new Map();
      // Use the same string operands for exact URLs and for markup with runtime substitutions.
      function stringParts(node) {
        if (!ts.isCallExpression(node)) return;
        const method = memberName(node.expression);
        const receiver = node.expression.expression;
        if (method === 'concat') return { parts: [receiver, ...node.arguments], glue: '' };
        if (method !== 'join' || node.arguments.length > 1) return;
        let array = receiver;
        if (ts.isIdentifier(array)) {
          const declaration = bindingOf(array);
          if (
            !declaration ||
            !everyUse(declaration, ref => {
              const member = ref.parent;
              return (
                memberName(member) === 'join' &&
                member.expression === ref &&
                ts.isCallExpression(member.parent) &&
                member.parent.expression === member
              );
            })
          )
            return;
          array = constantInitializer(declaration);
        }
        if (array && ts.isArrayLiteralExpression(array))
          return { parts: array.elements, separator: node.arguments[0], glue: ',' };
      }
      const address = scriptAddressResolver(bindingOf, onlyUsedAsUrlBase, stringParts);
      const patterns = new Map();
      function markupPattern(node) {
        if (!patterns.has(node)) {
          patterns.set(node, MARKUP_SLOT); // also bounds cyclic const initializers
          const value = address(node, origin);
          let text = MARKUP_SLOT;
          if (value.fixed) text = value.text;
          else if (ts.isIdentifier(node)) {
            const declaration = bindingOf(node);
            const init = constantInitializer(declaration) ?? destructuredInitializer(declaration, bindingOf);
            if (init) text = markupPattern(init);
          } else if (ts.isParenthesizedExpression(node)) text = markupPattern(node.expression);
          else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
            text = markupPattern(node.left) + markupPattern(node.right);
          else if (ts.isTemplateExpression(node))
            text =
              node.head.text +
              node.templateSpans.map(span => markupPattern(span.expression) + span.literal.text).join('');
          else {
            const assembly = stringParts(node);
            if (assembly)
              text = assembly.parts
                .map(markupPattern)
                .join(assembly.separator ? markupPattern(assembly.separator) : assembly.glue);
          }
          patterns.set(node, text);
        }
        return patterns.get(node);
      }
      function everyUse(declaration, accepts) {
        let used = false;
        let valid = true;
        function inspect(node) {
          if (!valid) return;
          if (ts.isIdentifier(node) && node !== declaration.name && node.text === declaration.name.text) {
            if (bindingOf(node) === declaration) {
              used = true;
              valid = accepts(enclosingArgument(node));
            }
          }
          if (valid) ts.forEachChild(node, inspect);
        }
        inspect(tree);
        return used && valid;
      }

      function onlyUsedAsUrlBase(declaration) {
        if (!urlBaseBindings.has(declaration)) {
          urlBaseBindings.set(
            declaration,
            Boolean(constantInitializer(declaration)) &&
              everyUse(declaration, ref => urlConstructorArguments(ref.parent)?.[1] === ref),
          );
        }
        return urlBaseBindings.get(declaration);
      }

      // A DOM style and an ordinary object can both have inferred type {}. Exclude
      // only a block-local empty object when all its uses are plain property writes.
      const localData = new Map();
      function isLocalDataObject(node) {
        if (!ts.isIdentifier(node)) return false;
        const declaration = bindingOf(node);
        if (
          !declaration ||
          !ts.isVariableDeclaration(declaration) ||
          !declaration.initializer ||
          !ts.isObjectLiteralExpression(declaration.initializer) ||
          declaration.initializer.properties.length ||
          !(declaration.parent.flags & ts.NodeFlags.BlockScoped) ||
          !ts.isBlock(declaration.parent.parent.parent)
        )
          return false;
        if (!localData.has(declaration)) {
          localData.set(
            declaration,
            everyUse(declaration, ref => {
              const member = ref.parent;
              return (
                (ts.isPropertyAccessExpression(member) || ts.isElementAccessExpression(member)) &&
                member.expression === ref &&
                ts.isBinaryExpression(member.parent) &&
                member.parent.left === member &&
                member.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
              );
            }),
          );
        }
        return localData.get(declaration);
      }

      function addStyleValue(property, valueNode) {
        const value = address(valueNode, origin);
        if (property && value.fixed)
          scriptStyles.declarationList.add(
            property === 'cssText' ? value.text : css.ident.encode(property) + ':' + value.text,
          );
        else {
          // An unresolved conditional or interpolation can still contain a literal resource.
          function check(text) {
            if (hasCssResourceToken(text, true)) throw new Error('Cannot verify a computed CSSOM resource');
          }
          const seen = new Set();
          function inspect(part) {
            if (!part || seen.has(part)) return;
            seen.add(part);
            if (ts.isConditionalExpression(part)) {
              inspect(part.whenTrue);
              inspect(part.whenFalse);
              return;
            }
            const possible = address(part, origin);
            check(possible.text);
            if (possible.fixed) return;
            if (ts.isIdentifier(part)) inspect(constantInitializer(bindingOf(part)));
            else if (ts.isTemplateLiteralToken(part)) check(part.text);
            else ts.forEachChild(part, inspect);
          }
          inspect(valueNode);
        }
      }
      const resolvedMember = node => memberName(node, key => address(key, origin));
      function hasDomType(node, names) {
        const checker = getChecker();
        const type = checker.getTypeAtLocation(node);
        return (type.isUnion() ? type.types : [type]).some(part =>
          names.includes(checker.getApparentType(part).symbol?.name),
        );
      }
      // A bound setter can fix the property or its value before the eventual call.
      // Follow lexical aliases; stop if the callable escapes to an unknown consumer.
      function checkSetterUse(node, bound = []) {
        const ref = enclosingArgument(node);
        const use = ref.parent;
        if (ts.isVariableDeclaration(use) && use.initializer === ref && constantInitializer(use)) {
          checkSetterBinding(use, bound);
          return;
        }
        if (ts.isTypeOfExpression(use) || ts.isExpressionStatement(use)) return;
        let args;
        if (ts.isCallExpression(use) && use.expression === ref) {
          args = [...bound, ...use.arguments];
        } else if (use.expression === ref) {
          const adapter = resolvedMember(use);
          const member = enclosingArgument(use);
          const call = member.parent;
          if (ts.isCallExpression(call) && call.expression === member) {
            if (adapter === 'bind') return checkSetterUse(call, [...bound, ...call.arguments.slice(1)]);
            if (adapter === 'call') args = [...bound, ...call.arguments.slice(1)];
            if (adapter === 'apply' && call.arguments[1] && ts.isArrayLiteralExpression(call.arguments[1]))
              args = [...bound, ...call.arguments[1].elements];
          }
        }
        if (!args || args.some(ts.isSpreadElement)) throw new Error('Cannot verify an indirect CSSOM setter');
        if (args.length >= 2) {
          const property = address(args[0], origin);
          addStyleValue(property.fixed && property.text, args[1]);
        }
      }
      function checkSetterBinding(binding, bound) {
        if (!ts.isIdentifier(binding.name)) throw new Error('Cannot verify an indirect CSSOM setter');
        everyUse(binding, alias => {
          checkSetterUse(alias, bound);
          return true;
        });
      }
      const domLoads = [];
      const fontSources = new Set();
      function createdTag(node, seen = new Set()) {
        if (seen.has(node)) return;
        seen.add(node);
        if (ts.isParenthesizedExpression(node)) return createdTag(node.expression, seen);
        if (ts.isIdentifier(node)) {
          const declaration = bindingOf(node);
          if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer)
            return createdTag(declaration.initializer, seen);
        }
        if (ts.isCallExpression(node)) {
          const method = resolvedMember(node.expression);
          if (method === 'cloneNode') return createdTag(node.expression.expression, seen);
          const tag =
            method === 'createElement' ? node.arguments[0] : method === 'createElementNS' && node.arguments[1];
          if (tag) {
            const value = address(tag, origin);
            if (value.fixed) return value.text.toLowerCase();
          }
        }
      }
      function domRole(receiver) {
        const tag = createdTag(receiver);
        if (tag === 'script' || hasDomType(receiver, ['HTMLScriptElement', 'SVGScriptElement'])) return 'js';
        if (tag === 'link' || hasDomType(receiver, ['HTMLLinkElement'])) return 'link';
        // getElementById() and arbitrary selectors can return an existing link or script.
        if (!tag && hasDomType(receiver, ['HTMLElement', 'Element', 'SVGElement', 'Node'])) return 'element';
      }
      function parameterOf(node, seen = new Set()) {
        if (ts.isParenthesizedExpression(node)) return parameterOf(node.expression, seen);
        if (!ts.isIdentifier(node)) return;
        const binding = bindingOf(node);
        if (!binding || seen.has(binding)) return;
        if (ts.isParameter(binding)) return binding;
        seen.add(binding);
        const init = constantInitializer(binding);
        if (init) return parameterOf(init, seen);
      }
      // Substitute receiver and URL together so calls to a helper keep their original pairing.
      function forDomArguments(args, check, visited = new Set()) {
        const params = args.map(node => parameterOf(node));
        const fn = params.find(Boolean)?.parent;
        if (!fn) return check(...args);
        if (visited.has(fn)) throw new Error('Cannot verify a recursive DOM helper');
        const next = new Set([...visited, fn]);
        for (const param of params.filter(p => p?.parent === fn)) {
          if (param.dotDotDotToken || !everyUse(param, ref => !ts.isAssignmentTarget(ref)))
            throw new Error('Cannot verify a reassigned DOM helper argument');
        }
        function visitCall(call) {
          if (call.arguments.some(ts.isSpreadElement)) throw new Error('Cannot verify spread DOM helper arguments');
          const actual = args.map((arg, i) => {
            const param = params[i];
            if (param?.parent !== fn) return arg;
            const value = call.arguments[fn.parameters.indexOf(param)];
            if (param.initializer && !value) return param.initializer;
            if (
              !value ||
              (param.initializer &&
                getChecker().isTypeAssignableTo(getChecker().getUndefinedType(), getChecker().getTypeAtLocation(value)))
            )
              throw new Error('Cannot verify optional DOM helper argument');
            return value;
          });
          forDomArguments(actual, check, next);
        }
        const ref = enclosingArgument(fn);
        if (ts.isCallExpression(ref.parent) && ref.parent.expression === ref) return visitCall(ref.parent);
        const binding = ts.isFunctionDeclaration(fn) ? fn : ref.parent;
        if (
          (!ts.isFunctionDeclaration(binding) && !constantInitializer(binding)) ||
          !binding.name ||
          !everyUse(binding, use => {
            if (!ts.isCallExpression(use.parent) || use.parent.expression !== use) return false;
            visitCall(use.parent);
            return true;
          })
        )
          throw new Error('Cannot verify calls to a DOM helper');
      }
      function recordDomLoad(receiver, name, target) {
        if (name !== undefined && !['src', 'href', 'xlink:href'].includes(name)) return;
        const param = parameterOf(receiver);
        if (!domRole(receiver) && (!param || name === undefined)) return;
        // A reassigned receiver can still be an element. Verify its target using the stored MIME type.
        if (param && !everyUse(param, ref => !ts.isAssignmentTarget(ref))) {
          forDomArguments([target], url => domLoads.push({ target: url, kind: 'element' }));
          return;
        }
        forDomArguments([receiver, target], (element, url) => {
          const kind = domRole(element);
          if (kind && !(name === 'src' && kind === 'link')) domLoads.push({ target: url, kind });
        });
      }
      function domPropertyWriter(receiver) {
        const style =
          resolvedMember(receiver) === 'style' || hasDomType(receiver, ['CSSStyleDeclaration', 'CSSStyleProperties']);
        // Specialized elements such as HTMLBodyElement also forward .style to cssText.
        const type = getChecker().getTypeAtLocation(receiver);
        const inlineStyle = getChecker()
          .getNonNullableType(type)
          .getProperty('style')
          ?.declarations?.some(d => d.parent.name?.text === 'ElementCSSInlineStyle');
        if (!style && !inlineStyle && !domRole(receiver)) return;
        return (name, value) => {
          if (style) {
            const property = name === 'cssText' ? name : name.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
            addStyleValue(property, value);
          } else if (name === 'style') addStyleValue('cssText', value);
          else recordDomLoad(receiver, name, value);
        };
      }
      function checkAssignedProperties(receiver, sources) {
        const checkProperty = domPropertyWriter(receiver);
        if (!checkProperty) return;
        const seen = new Set();
        function inspect(source) {
          if (seen.has(source)) return;
          seen.add(source);
          if (ts.isParenthesizedExpression(source)) return inspect(source.expression);
          if (ts.isIdentifier(source)) {
            const declaration = bindingOf(source);
            const init = constantInitializer(declaration);
            // Include direct writes to the source and reject mutations through unknown aliases.
            if (
              init &&
              everyUse(declaration, ref => {
                const use = ref.parent;
                if (ts.isSpreadAssignment(use)) return true;
                if (ts.isCallExpression(use))
                  return (
                    use.expression.getText() === 'Object.assign' &&
                    use.arguments.includes(ref) &&
                    use.arguments[0] !== ref
                  );
                if (use.expression !== ref) return false;
                const name = resolvedMember(use);
                const assignment = use.parent;
                if (
                  name === undefined ||
                  !ts.isBinaryExpression(assignment) ||
                  assignment.left !== use ||
                  assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken
                )
                  return false;
                checkProperty(name, assignment.right);
                return true;
              })
            )
              return inspect(init);
          }
          if (!ts.isObjectLiteralExpression(source))
            throw new Error('Cannot verify Object.assign source for DOM properties');
          for (const prop of source.properties) {
            if (ts.isSpreadAssignment(prop)) {
              inspect(prop.expression);
              continue;
            }
            if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop))
              throw new Error('Cannot verify Object.assign property for DOM element');
            const key = ts.isComputedPropertyName(prop.name)
              ? address(prop.name.expression, origin)
              : { text: prop.name.text, fixed: true };
            if (!key.fixed) throw new Error('Cannot verify computed Object.assign property for DOM element');
            checkProperty(key.text, prop.initializer ?? prop.name);
          }
        }
        for (const source of sources) inspect(source);
      }
      // DOM insertion methods concatenate their text arguments. A Text node contributes
      // the string passed to createTextNode(), including when held in a lexical const.
      function insertedText(node, seen = new Set()) {
        if (seen.has(node)) return MARKUP_SLOT;
        seen.add(node);
        if (ts.isParenthesizedExpression(node)) return insertedText(node.expression, seen);
        if (ts.isIdentifier(node)) {
          const declaration = bindingOf(node);
          const init = constantInitializer(declaration) ?? destructuredInitializer(declaration, bindingOf);
          if (init) return insertedText(init, seen);
        }
        if (ts.isCallExpression(node) && resolvedMember(node.expression) === 'createTextNode' && node.arguments.length)
          return markupPattern(node.arguments[0]);
        return markupPattern(node);
      }

      function recordStyleText(pattern, receiver, includeStrings) {
        const looksLikeRule =
          !/^\s*</.test(pattern) &&
          /[{@]/.test(pattern) &&
          (hasCssResourceToken(pattern, includeStrings) || /^\s*@import\b/i.test(pattern));
        if (!looksLikeRule && !hasDomType(receiver, ['HTMLStyleElement', 'SVGStyleElement'])) return;
        if (pattern.includes(MARKUP_SLOT)) throw new Error('Cannot verify computed CSS stylesheet text');
        scriptStyles.stylesheet.add(pattern);
      }
      function collectDeclarations(node) {
        // Web Animations and other consumers accept ordinary JS objects of CSS declarations.
        // The object may hold a single frame or a property-indexed list of frame values.
        if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
          const key = ts.isComputedPropertyName(node.name)
            ? address(node.name.expression, origin).text
            : node.name.text;
          const property = key?.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
          if (property && (property.startsWith('--') || css.lexer.getProperty(property))) {
            const value = node.initializer ?? node.name;
            for (const entry of ts.isArrayLiteralExpression(value) ? value.elements : [value])
              addStyleValue(property, entry);
          }
        }
        const call = ts.isCallExpression(node);
        let method = call && resolvedMember(node.expression);
        // jQuery converts explicit script responses even when the stored object has
        // a generic MIME type and no filename extension.
        if (method === 'getScript' && node.arguments.length) domLoads.push({ target: node.arguments[0], kind: 'js' });
        if (method === 'ajax' && node.arguments.length) {
          const optionsArg = node.arguments.at(-1);
          const options = (ts.isIdentifier(optionsArg) && constantInitializer(bindingOf(optionsArg))) || optionsArg;
          if (ts.isObjectLiteralExpression(options)) {
            const values = new Map(
              options.properties
                .filter(p => ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p))
                .map(p => [p.name.text, p.initializer ?? p.name]),
            );
            const dataType = values.get('dataType');
            if (dataType && address(dataType, origin).text.toLowerCase().split(/\s+/).includes('script')) {
              const target = values.get('url') ?? (node.arguments.length > 1 && node.arguments[0]);
              if (!target) throw new Error('Cannot verify the script response URL');
              domLoads.push({ target, kind: 'js' });
            }
          }
        }
        if (
          (method === 'get' || method === 'post') &&
          node.arguments.length > 1 &&
          address(node.arguments.at(-1), origin).text.toLowerCase() === 'script'
        )
          domLoads.push({ target: node.arguments[0], kind: 'js' });
        if (
          ts.isBindingElement(node) &&
          ts.isObjectBindingPattern(node.parent) &&
          (node.propertyName ?? node.name).text === 'setProperty'
        )
          checkSetterBinding(node);

        if (
          (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
          resolvedMember(node) === 'setProperty'
        )
          checkSetterUse(node);
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left))
        )
          recordDomLoad(node.left.expression, resolvedMember(node.left), node.right);
        if ((method === 'setAttribute' || method === 'setAttributeNS') && node.arguments.length >= 2) {
          const index = method === 'setAttributeNS' ? 1 : 0;
          const attribute = node.arguments[index];
          const target = node.arguments[index + 1];
          if (target) {
            const name = address(attribute, origin);
            const type = getChecker().getTypeAtLocation(attribute);
            const types = type.isUnion() ? type.types : [type];
            const names = name.fixed
              ? [name.text.toLowerCase()]
              : types.every(t => t.isStringLiteral())
                ? types.map(t => t.value.toLowerCase())
                : [undefined];
            for (const possible of names) {
              if (possible === undefined || possible === 'style') {
                const ns = index && address(node.arguments[0], origin);
                if (!ns || !ns.fixed || !ns.text) addStyleValue('cssText', target);
              }
              recordDomLoad(node.expression.expression, possible, target);
            }
          }
        }
        if (method === 'assign' && node.expression.expression.getText() === 'Object' && node.arguments.length > 1)
          forDomArguments([node.arguments[0]], receiver => checkAssignedProperties(receiver, node.arguments.slice(1)));
        if (method === 'set' && node.expression.expression.getText() === 'Reflect' && node.arguments.length >= 3) {
          const [object, key, value, receiver = object] = node.arguments;
          forDomArguments([receiver], element => {
            const write = domPropertyWriter(element);
            if (!write) return;
            const name = address(key, origin);
            if (!name.fixed) throw new Error('Cannot verify a computed DOM property in Reflect.set');
            write(name.text, value);
          });
        }
        if (call && method === undefined && ts.isElementAccessExpression(node.expression)) {
          const type = getChecker().getTypeAtLocation(node.expression.argumentExpression);
          const possibleTypes = type.isUnion() ? type.types : [type];
          const names = possibleTypes.filter(part => part.isStringLiteral()).map(part => part.value);
          const allNamed = names.length === possibleTypes.length;
          if (allNamed && names.every(name => ['replace', 'replaceSync', 'insertRule'].includes(name)))
            method = 'insertRule'; // each can consume a complete CSS rule
          else if (
            names.some(name => ['setProperty', 'insertRule', 'replaceSync'].includes(name)) ||
            (!allNamed && hasDomType(node.expression.expression, ['CSSStyleDeclaration', 'CSSStyleSheet']))
          )
            throw new Error('Cannot verify a computed CSSOM method');
        }
        // Complete stylesheet strings can reach <style> or a constructed sheet through
        // an alias, a DOM query, a text node, or a choice of CSSOM methods.
        if (
          ts.isStringLiteralLike(node) ||
          ts.isTemplateExpression(node) ||
          (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) ||
          method === 'join' ||
          method === 'concat'
        ) {
          const value = address(node, origin);
          if (
            value.fixed &&
            /[{@]/.test(value.text) &&
            !/^\s*</.test(value.text) &&
            (hasCssResourceToken(value.text, false) || /^\s*@import\b/i.test(value.text))
          )
            scriptStyles.stylesheet.add(value.text);
        }
        if (
          call &&
          ['append', 'prepend', 'replaceChildren', 'appendChild', 'insertBefore', 'replaceChild'].includes(method)
        ) {
          // insertBefore() and replaceChild() take a sibling as their second argument.
          const args = ['insertBefore', 'replaceChild'].includes(method) ? node.arguments.slice(0, 1) : node.arguments;
          if (args.length)
            recordStyleText(args.map(arg => insertedText(arg)).join(''), node.expression.expression, false);
        }
        if (
          ts.isNewExpression(node) &&
          node.arguments?.length >= 2 &&
          (node.expression.text === 'FontFace' || hasDomType(node, ['FontFace']))
        ) {
          const fontSource = node.arguments[1];
          const value = address(fontSource, origin);
          if (value.fixed) fontSources.add(value.text);
          else {
            // The DOM signature accepts a CSS string or binary bytes; only binary inputs need no scan.
            const checker = getChecker();
            const parameter = checker.getResolvedSignature(node)?.declaration?.parameters?.[1];
            const accepted = parameter?.type && checker.getTypeFromTypeNode(parameter.type);
            const binary = accepted?.isUnion() && accepted.types.filter(t => !(t.flags & ts.TypeFlags.StringLike));
            const source = checker.getTypeAtLocation(fontSource);
            if (
              !binary ||
              !(source.isUnion() ? source.types : [source]).every(
                part =>
                  !(part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) &&
                  binary.some(t => checker.isTypeAssignableTo(part, t)),
              )
            )
              throw new Error('Cannot verify a computed FontFace source');
          }
        }
        if (
          ts.isNewExpression(node) &&
          node.arguments?.length &&
          (node.expression.text === 'CSSStyleSheet' || hasDomType(node, ['CSSStyleSheet']))
        ) {
          // A constructed sheet can override the document base for every relative CSS URL.
          const options = node.arguments[0];
          if (
            !ts.isObjectLiteralExpression(options) ||
            options.properties.some(
              prop => !ts.isPropertyAssignment(prop) || !['disabled', 'media'].includes(prop.name.text),
            )
          )
            throw new Error('Cannot verify constructed stylesheet base');
        }
        if (
          node.arguments?.length &&
          (method === 'insertRule' ||
            method === 'replaceSync' ||
            (method === 'replace' &&
              (hasDomType(node.expression.expression, ['CSSStyleSheet']) ||
                (node.arguments.length === 1 && !hasDomType(node.expression.expression, ['String'])))))
        ) {
          const rule = address(node.arguments[0], origin);
          if (!rule.fixed) throw new Error('Cannot verify a computed CSSOM rule');
          scriptStyles.stylesheet.add(rule.text);
        } else if (
          ts.isBinaryExpression(node) &&
          (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) &&
          [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.PlusEqualsToken].includes(node.operatorToken.kind)
        ) {
          const member = resolvedMember(node.left);
          const property =
            member === 'cssText' ? member : member?.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
          const receiver = node.left.expression;
          // A write to a CSS property can target a style object regardless of its inferred type.
          if (member === 'textContent' || member === 'innerText' || member === 'innerHTML') {
            recordStyleText(markupPattern(node.right), receiver, member !== 'innerHTML');
          } else if (
            (member === 'style' ||
              (member === 'cssText' && node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken)) &&
            !isLocalDataObject(receiver)
          ) {
            // A direct .style write forwards to cssText. Appending to serialized cssText adds declarations.
            const value = address(node.right, origin);
            if (!value.fixed) throw new Error('Cannot verify a computed CSSOM style');
            scriptStyles.declarationList.add(value.text);
          } else if (
            resolvedMember(receiver) === 'style' ||
            ((!property || property === 'cssText' || css.lexer.getProperty(property)) && !isLocalDataObject(receiver))
          )
            addStyleValue(property, node.right);
        }
        ts.forEachChild(node, collectDeclarations);
      }
      collectDeclarations(tree);
      const fragments = new Map();
      function onlyUsedInComposition(declaration) {
        if (!fragments.has(declaration)) {
          fragments.set(
            declaration,
            everyUse(declaration, ref => {
              const parent = ref.parent;
              return (
                (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.PlusToken) ||
                ts.isTemplateSpan(parent) ||
                urlConstructorArguments(parent)?.includes(ref)
              );
            }),
          );
        }
        return fragments.get(declaration);
      }
      let targets;
      scripts.set(source, {
        tree,
        origin,
        domLoads,
        fontSources,
        address,
        onlyUsedInComposition,
        onlyUsedAsUrlBase,
        markupPattern,
        registrations() {
          if (targets) return targets;
          targets = new Map();
          function visit(node) {
            const target = registrationTarget(node, getChecker, address);
            if (target) targets.set(node, target);
            ts.forEachChild(node, visit);
          }
          visit(tree);
          return targets;
        },
      });
    }
    return scripts.get(source);
  };
}

// Each document has its own import map. Follow its modules and CSS imports with
// their actual URLs, including when the same script runs under different maps.
function programKind(key, mediaType) {
  if (mediaType === 'text/css') return 'css';
  if (classicScriptTypes.has(mediaType)) return 'js';
  if (/\.css$/i.test(key)) return 'css';
  if (/\.m?js$/i.test(key)) return 'js';
}

function codeGraph(
  refs,
  site,
  readVerifiedText,
  importedFiles,
  documentBase,
  deployedKeys,
  scriptFor,
  scanCss,
  queueMarkup,
  mediaTypes,
) {
  const seen = new Set();
  let importMap = {};
  const entries = [];
  let parsingBase = documentBase;
  function inspectScript(source, scriptUrl, workerBase) {
    const bases = workerBase ? [workerBase] : [...new Set([parsingBase, documentBase])];
    const script = scriptFor(source);
    const registrations = script.registrations();
    for (const value of script.fontSources) for (const base of bases) scanCss(value, 'value', base, visitCode);
    for (const { target, kind } of script.domLoads) {
      for (const base of bases) {
        const url = workerAddress(target, base, scriptUrl, site, node => script.address(node, script.origin));
        if (url) visitCode(url, kind);
      }
    }
    addScriptLiterals(refs, script, bases, scriptUrl, site, deployedKeys, queueMarkup, visitProgramLiteral, node => {
      const registration = registrations.get(node);
      const call = ts.isCallExpression(node) || ts.isNewExpression(node);
      const api = call && (memberName(node.expression) ?? node.expression.text);
      const entryArgument =
        registration || (ts.isNewExpression(node) && ['Worker', 'SharedWorker'].includes(api) && node.arguments?.[0]);
      if (entryArgument) {
        for (const base of bases) {
          const entry = workerAddress(entryArgument, base, scriptUrl, site, script.address);
          if (entry) visitCode(entry, 'js', entry);
        }
      } else if (workerBase && call && node.arguments?.length) {
        const [first, second] = node.arguments;
        let requests;
        if (api === 'importScripts') requests = node.arguments;
        else if (['fetch', 'Request', 'EventSource'].includes(api)) requests = [first];
        else if (api === 'open' && second) {
          // XHR.open takes the method first. IndexedDB.open takes a database name and version.
          const receiver = node.expression.expression;
          if (receiver?.getText().split('.').at(-1) === 'indexedDB') return;
          requests = [second];
        } else return;
        for (const argument of requests) {
          const address = workerAddress(argument, workerBase, scriptUrl, site, script.address);
          if (!address) continue;
          if (api === 'importScripts') visitCode(address, 'js', workerBase);
          else addAssetUrl(refs, address, workerBase, site);
        }
      }
    });
  }
  // An ordinary string can be handed to jQuery or any other script loader.
  // Only an actual program in the selected bucket becomes a graph edge.
  function visitProgramLiteral(value, base) {
    const url = URL.parse(value, base);
    if (!url) return;
    let key;
    try {
      key = siteKey(url, url, site);
    } catch (error) {
      if (error instanceof URIError) return; // Ordinary JS strings need not be URL-encoded text.
      throw error;
    }
    if (!deployedKeys.has(key)) return;
    const kind = programKind(key, mediaTypes.get(key));
    if (kind) visitCode(url, kind);
  }
  function visitCode(url, kind, workerBase) {
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw new Error('Cannot verify ' + url.protocol + ' ' + kind + ' dependency');
    }
    const key = siteKey(url, url, site);
    if (key === undefined) return;
    if (key.startsWith('_astro/')) refs.add(key);
    const identity = JSON.stringify([kind, url.href, parsingBase.href, workerBase?.href]);
    if (seen.has(identity)) return;
    seen.add(identity);
    const source = readVerifiedText(key);
    const mediaType = mediaTypes.get(key);
    if (kind === 'link' || kind === 'element') {
      if (mediaType === 'text/css') kind = 'css';
      else if (classicScriptTypes.has(mediaType)) kind = 'js';
      // Standalone SVG contents are checked in the XML pass before any plan is reported.
      else if (kind === 'element' && (rasterTypes.has(mediaType) || mediaType === 'image/svg+xml')) return;
      else throw new Error('Cannot verify a dynamic link with media type ' + mediaType + ': ' + key);
    }
    if (
      kind === 'css' ||
      (kind === 'module' && (mediaType === 'text/css' || (!classicScriptTypes.has(mediaType) && /\.css$/i.test(key))))
    ) {
      scanCss(source, 'stylesheet', url, visitCode);
    } else {
      importedFiles.add(key);
      addModuleReferences(source, url, workerBase ? {} : importMap, (target, type) =>
        visitCode(target, type, workerBase),
      );
      inspectScript(source, url, workerBase);
    }
  }
  function runEntries() {
    for (const entry of entries) {
      parsingBase = entry.base;
      if (entry.url) visitCode(entry.url, entry.kind);
      else {
        addModuleReferences(entry.source, parsingBase, importMap, visitCode);
        inspectScript(entry.source, parsingBase);
      }
    }
  }
  return {
    visitCode,
    entries,
    runEntries,
    addMap(source, base) {
      // Earlier code may run before registration, or import later after it.
      runEntries();
      seen.clear();
      if (base instanceof ErrorPageUrl) {
        const map = JSON.parse(source);
        // Even an absolute scope can match some missing request paths but not others.
        if (Object.keys(map.scopes ?? {}).length) throw new Error('Cannot verify scoped import map on 404.html');
        for (const [specifier, target] of Object.entries(map.imports ?? {})) {
          if (/^(?:\.\.?[/\\]|https:)/i.test(specifier)) base.requireFixedPath(specifier);
          if (typeof target === 'string') base.requireFixedPath(target);
        }
      }
      const next = importMaps.parseFromString(source, base);
      const merge = (earlier, later) =>
        Object.fromEntries(Object.entries({ ...later, ...earlier }).sort(([a], [b]) => (a < b ? 1 : -1)));
      const scopes = merge(importMap.scopes, next.scopes);
      for (const key of Object.keys(scopes)) scopes[key] = merge(importMap.scopes?.[key], next.scopes?.[key]);
      importMap = { imports: merge(importMap.imports, next.imports), scopes };
    },
  };
}

// Collect the URL token first: commas inside it are legal (including data URLs).
// Descriptors end at the next comma outside parentheses. The browser chooses a
// candidate at runtime, so retain each URL irrespective of its width or density.
function* srcsetUrls(value) {
  let i = 0;
  const space = /[\t\n\f\r ]/;
  while (i < value.length) {
    while (i < value.length && (space.test(value[i]) || value[i] === ',')) i++;
    const start = i;
    while (i < value.length && !space.test(value[i])) i++;
    if (start === i) break;
    const token = value.slice(start, i);
    yield token.replace(/,+$/, '');
    if (token.endsWith(',')) continue;
    let inParens = false;
    while (i < value.length) {
      const ch = value[i++];
      if (ch === ',' && !inParens) break;
      if (ch === '(') inParens = true;
      if (ch === ')') inParens = false;
    }
  }
}

function addReferences(
  refs,
  document,
  pageUrl,
  {
    site,
    deployedKeys,
    readVerifiedText,
    importedFiles,
    scriptFor,
    checkNavigation,
    checkManifest,
    scanCss,
    queueMarkup,
    mediaTypes,
  },
  fragment = false,
  partial = false,
) {
  const route = pageUrl.pathname.slice(1) || '/';
  function firstBase(node) {
    if (
      node.tagName === 'base' &&
      node.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
      node.attrs.some(attr => attr.name === 'href')
    )
      return node;
    if (node.tagName === 'noscript') return;
    for (const child of node.childNodes ?? []) {
      const found = firstBase(child);
      if (found) return found;
    }
  }
  const baseTag = firstBase(document);
  if (fragment && baseTag) throw new Error('Cannot verify a base URL inserted by JavaScript');
  const href = baseTag?.attrs.find(attr => attr.name === 'href')?.value;
  if (pageUrl instanceof ErrorPageUrl && href) pageUrl.requireFixedPath(href);
  const sameDocument = pageUrl instanceof ErrorPageUrl && pageUrl.referenceKind(href ?? '') === 'same-document';
  const finalBase = href && !sameDocument && URL.canParse(href, pageUrl) ? new URL(href, pageUrl) : pageUrl;
  const graph = codeGraph(
    refs,
    site,
    readVerifiedText,
    importedFiles,
    finalBase,
    deployedKeys,
    source => scriptFor(source, pageUrl.origin),
    scanCss,
    queueMarkup,
    mediaTypes,
  );
  if (!['https:', 'http:'].includes(finalBase.protocol)) throw new Error('Cannot verify document base in ' + route);
  const baseOffset = baseTag?.sourceCodeLocation?.startOffset ?? Infinity;
  // URL attributes can contain spaces, parentheses, commas and HTML entities.
  function scan(value, addUrl) {
    for (const match of value.matchAll(/\/_astro\//g)) {
      // Preserve an absolute origin or a path prefix in metadata, JSON and inline code.
      const prefix = value.slice(0, match.index).match(/[^\s"'`<>()=]*$/)[0];
      const start = match.index - prefix.length;
      const tail = value.slice(start);
      const quote = value[start - 1];
      if (['"', "'", '`'].includes(quote)) {
        addUrl(tail.split(quote, 1)[0]);
      } else if (/url\(\s*$/i.test(value.slice(0, match.index))) {
        addUrl(tail.split(')', 1)[0]);
      } else {
        addUrl(tail.split(/[\s"'<>`]/, 1)[0]);
      }
    }
  }
  function visit(node, templateBase) {
    // A cloned template starts loading in the destination document, possibly after a later <base>.
    const base = templateBase ?? (node.sourceCodeLocation?.startOffset >= baseOffset ? finalBase : pageUrl);
    const addUrl = value => {
      if (partial && value.includes(MARKUP_SLOT)) {
        const prefix = value.split(MARKUP_SLOT, 1)[0];
        if (/[?#]/.test(prefix)) return addAssetUrl(refs, prefix, base, site);
        if (
          !externalOrigin(prefix, base, site) &&
          (assetKey(prefix, base, site) || /(?:_|%5f)astro(?:\/|%2f)/i.test(value))
        )
          throw new Error('Cannot verify a computed asset URL in generated HTML');
        return;
      }
      addAssetUrl(refs, value, base, site);
    };
    const attributes = node.attrs ?? [];
    const attrs = Object.fromEntries(
      attributes.map(({ prefix, name, value }) => [prefix ? prefix + ':' + name : name, value]),
    );
    // srcdoc creates another document with its own base and script context.
    if (node.tagName === 'iframe' && Object.hasOwn(attrs, 'srcdoc') && attrs.srcdoc.trim()) {
      throw new Error('Cannot verify iframe[srcdoc] in ' + route);
    }
    const embedded =
      node.tagName === 'object' ? attrs.data : ['iframe', 'embed', 'frame'].includes(node.tagName) && attrs.src;
    if (embedded && URL.canParse(embedded, base)) {
      if (new URL(embedded, base).protocol === 'data:') throw new Error('Cannot verify embedded data URL in ' + route);
      // The content type can select an active document even for an extensionless URL.
      if (siteKey(embedded, base, site) !== undefined || siteKey(embedded, finalBase, site) !== undefined) {
        throw new Error('Cannot verify local embedded document in ' + route);
      }
    }
    if (node.tagName === 'meta' && attrs['http-equiv']?.trim().toLowerCase() === 'refresh' && attrs.content?.trim()) {
      throw new Error('Cannot verify meta refresh in ' + route);
    }
    const html = node.namespaceURI === 'http://www.w3.org/1999/xhtml';
    const svg = node.namespaceURI === 'http://www.w3.org/2000/svg';
    if (templateBase && html && node.tagName === 'base' && Object.hasOwn(attrs, 'href'))
      throw new Error('Cannot verify a base URL inserted from a template');
    if (svg && ['set', 'animate'].includes(node.tagName)) {
      const name = (attrs.attributeName || '').toLowerCase();
      const values = [attrs.from, attrs.to, attrs.by, ...(attrs.values || '').split(';')].filter(Boolean);
      for (const value of values) {
        if (name === 'href' || name.endsWith(':href')) {
          if (attrs.href || attrs['xlink:href'] || !['image', 'feImage', 'use'].includes(node.parentNode?.tagName))
            throw new Error('Cannot verify animated SVG href target in ' + route);
          for (const targetBase of new Set([base, finalBase])) {
            const scheme = URL.parse(value, targetBase)?.protocol;
            if (scheme !== 'http:' && scheme !== 'https:')
              throw new Error('Cannot verify animated SVG URL in ' + route);
            addAssetUrl(refs, value, targetBase, site);
          }
        } else if (name === 'style' || css.lexer.getProperty(name)) {
          for (const targetBase of new Set([base, finalBase]))
            scanCss(value, name === 'style' ? 'declarationList' : 'value', targetBase, graph.visitCode);
        } else if (name === 'xml:base' || name === 'src' || name.startsWith('on')) {
          throw new Error('Cannot verify animated SVG attribute ' + name);
        }
      }
    }
    const rel = (attrs.rel || '').toLowerCase().split(/\s+/);
    if (node.tagName === 'script') {
      if (fragment) throw new Error('Cannot verify a script in generated HTML');
      const source = svg ? (attrs.href ?? attrs['xlink:href']) : attrs.src;
      if (source) graph.entries.push({ url: new URL(source, base), kind: 'js', base });
    }
    if (node.tagName === 'link' && attrs.href) {
      if (rel.includes('manifest')) {
        checkManifest(attrs.href, base);
        if (base !== finalBase) checkManifest(attrs.href, finalBase);
      }
      const preload = rel.includes('preload') && attrs.as?.toLowerCase();
      const style = rel.includes('stylesheet') || preload === 'style';
      if (style || rel.includes('modulepreload') || preload === 'script') {
        graph.entries.push({ url: new URL(attrs.href, base), kind: style ? 'css' : 'js', base });
      }
    }
    for (const { name, value, prefix } of attributes) {
      // SVG 2 gives the unqualified href precedence, independent of attribute order.
      if (svg && prefix === 'xlink' && name === 'href' && attrs.href !== undefined) continue;
      if (node.tagName === 'base' && name === 'href') continue;
      if (name === 'style') {
        scanCss(value, 'declarationList', base, graph.visitCode, finalBase);
      } else if (
        name === 'background' &&
        html &&
        ['body', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th'].includes(node.tagName)
      ) {
        addUrl(value);
        if (base !== finalBase) addAssetUrl(refs, value, finalBase, site);
      } else if (name.startsWith('on') && value.trim()) {
        graph.entries.push({ source: value, base });
        if (base !== finalBase) graph.entries.push({ source: value, base: finalBase });
      } else if (['href', 'src', 'poster', 'data', 'action', 'formaction'].includes(name)) {
        const scheme = URL.parse(value, base)?.protocol;
        if (['data:', 'javascript:', 'vbscript:'].includes(scheme)) {
          // An img decodes a data URL as an image, without creating a document or running a script.
          const inlineImage = scheme === 'data:' && node.tagName === 'img' && name === 'src';
          if (!inlineImage) throw new Error('Cannot verify ' + scheme + ' URL in ' + route);
        }
        addUrl(value);
        // A visitor can navigate after a later base takes effect.
        if (['action', 'formaction'].includes(name) || (name === 'href' && ['a', 'area'].includes(node.tagName))) {
          checkNavigation(siteKey(value, base, site));
          if (base !== finalBase) {
            addAssetUrl(refs, value, finalBase, site);
            checkNavigation(siteKey(value, finalBase, site));
          }
        }
      } else if (svg && /[(\\]/.test(value) && (name === 'color-profile' || css.lexer.getProperty(name))) {
        scanCss(value, 'value', base, graph.visitCode);
        if (base !== finalBase) scanCss(value, 'value', finalBase, graph.visitCode);
      } else if (name === 'srcset' || name === 'imagesrcset') {
        for (const url of srcsetUrls(value)) addUrl(url);
      } else if (name.startsWith('data-')) {
        const possible = url => {
          if (partial && url.includes(MARKUP_SLOT)) return addUrl(url);
          addPossibleAsset(refs, url, base, site, deployedKeys);
          if (base !== finalBase) addPossibleAsset(refs, url, finalBase, site, deployedKeys);
        };
        possible(value);
        for (const url of srcsetUrls(value)) if (url !== value) possible(url);
        if (!name.endsWith('srcset')) scan(value, possible);
      } else scan(value, addUrl);
    }
    if (node.nodeName === '#text') {
      if (node.parentNode?.tagName === 'style') {
        scanCss(node.value, 'stylesheet', base, graph.visitCode, finalBase);
      } else if (node.parentNode?.tagName === 'script') {
        const type =
          node.parentNode.attrs
            .find(attr => attr.name === 'type')
            ?.value.trim()
            .toLowerCase() || '';
        if (!type || type === 'module' || classicScriptTypes.has(type)) {
          // Dynamic import() is also valid in classic scripts.
          graph.entries.push({ source: node.value, base });
        } else if (type === 'importmap') graph.addMap(node.value, base);
        else scan(node.value, addUrl);
      } else scan(node.value, addUrl);
    }
    for (const child of node.childNodes ?? []) visit(child, templateBase);
    if (node.content) {
      visit(node.content, base);
      if (base !== finalBase) visit(node.content, finalBase);
    }
  }
  visit(document);
  graph.runEntries();
  return finalBase;
}

function sameSet(expected, actual, label) {
  const missing = [...expected].filter(key => !actual.has(key));
  const extra = [...actual].filter(key => !expected.has(key));
  if (missing.length || extra.length) {
    throw new Error(
      `Live HTML differs from dist (${label}). Missing in bucket: ${JSON.stringify(missing)}. Extra in bucket: ${JSON.stringify(extra)}`,
    );
  }
}

function modified(object) {
  const timestamp = Date.parse(object.LastModified);
  if (!Number.isFinite(timestamp)) throw new Error(`Invalid LastModified for ${object.Key}`);
  return timestamp;
}

function selectCandidates(objects, files, prefix, cutoff) {
  return objects
    .filter(object => {
      const { Key: key, Size: size } = object;
      if (!key.startsWith(prefix) || files.has(key)) return false;
      // Skip directory markers and ambiguous path segments even inside the prefix.
      if (key.split('/').some(part => !part || part === '.' || part === '..')) return false;
      if (!Number.isSafeInteger(size) || size < 0) throw new Error(`Invalid Size for ${key}`);
      return modified(object) < cutoff;
    })
    .sort((a, b) => a.Key.localeCompare(b.Key, 'en'));
}

// Encode object keys for a Markdown table, including unusual S3 key characters.
function displayKey(key) {
  return '<code>' + key.replace(/[&<>|\x00-\x1f]/g, char => `&#${char.charCodeAt(0)};`) + '</code>';
}

function planCleanup({ config, client, dist, sha, now = Date.now(), report }) {
  const release = client.deployment();
  if (sha !== release.sha) throw new Error('The checkout SHA differs from the deployed SHA');
  // The uploader follows symlinks. Do not plan from a partial inventory or follow a link outside dist.
  if (fs.lstatSync(dist).isSymbolicLink()) throw new Error('Cannot verify symlink at dist');
  const files = new Set();
  for (const entry of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
    const key = path.relative(dist, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
    if (entry.isSymbolicLink()) throw new Error('Cannot verify symlink in dist: ' + key);
    if (entry.isFile()) files.add(key);
  }
  const pages = new Set([...files].filter(key => key.endsWith('.html')));
  if (!pages.has('index.html')) throw new Error('Incomplete dist: missing index.html');

  const objects = client.list();
  const deployedKeys = new Set(objects.map(object => object.Key));
  const htmlObjects = objects.filter(object => object.Key.endsWith('.html'));
  sameSet(pages, new Set(htmlObjects.map(object => object.Key)), 'pages');
  // ListObjectsV2 omits Content-Type. A directly opened HTML object needs no inbound link.
  // The release stamps only its lowercase .html pages, so any other HTML document is unverified.
  const mediaTypes = new Map();
  const xmlDocuments = new Map();
  for (const { Key: key } of objects) {
    if (pages.has(key)) continue;
    const contentType = client.contentType(key);
    let type;
    try {
      // Fetch splits unquoted commas before parsing. A combined header is not one stored media type.
      if (contentType && !contentType.replace(/"(?:[^"\\]|\\.)*"/g, '').includes(','))
        type = new MIMEType(contentType).essence;
    } catch {
      // A browser can sniff an absent or invalid Content-Type as HTML.
    }
    if (!type || ['unknown/unknown', 'application/unknown', '*/*', 'text/html', 'application/xhtml+xml'].includes(type))
      throw new Error('Cannot verify bucket document outside the release page set: ' + key);
    if (type.endsWith('/xml') || type.endsWith('+xml')) xmlDocuments.set(key, contentType);
    mediaTypes.set(key, type);
  }
  const builtRefs = new Set();
  const documentBases = new Map();
  const site = SITES.get(config.environment);
  const verifiedText = new Map();
  const importedFiles = new Set();
  const styles = cssAssetReferences(builtRefs, site, deployedKeys);
  const siteOrigin = new URL(site.siteUrl).origin;
  const roots = documentRoots(site);
  const syntax = new Map();
  const scriptCaches = new Map();
  function scriptFor(source, origin = siteOrigin) {
    if (!scriptCaches.has(origin)) scriptCaches.set(origin, scriptCache(origin, styles.scriptStyles, syntax));
    return scriptCaches.get(origin)(source);
  }
  const checkedNavigations = new Set();
  function checkNavigation(key) {
    if (!deployedKeys.has(key) || pages.has(key) || checkedNavigations.has(key)) return;
    // SVG opened by a link is a document. Extensionless objects can have the same media type.
    if (/\.svgz?$/i.test(key)) throw new Error('Cannot verify navigable SVG document: ' + key);
    const type = mediaTypes.get(key);
    if (type.endsWith('/xml') || type.endsWith('+xml')) {
      throw new Error('Cannot verify navigable document: ' + key);
    }
    checkedNavigations.add(key);
  }
  function readVerifiedText(key, kind = 'code') {
    if (!files.has(key)) throw new Error(`Incomplete dist: missing referenced asset ${key}`);
    if (!deployedKeys.has(key)) throw new Error(`Incomplete deployment: missing bucket object ${key}`);
    if (!verifiedText.has(key)) {
      const built = fs.readFileSync(path.join(dist, key));
      if (!built.equals(client.readAsset(key))) throw new Error(`Live ${kind} differs from dist: ${key}`);
      verifiedText.set(key, built.toString('utf8'));
    }
    return verifiedText.get(key);
  }
  const checkedManifests = new Set();
  function checkManifest(href, base) {
    if (base instanceof ErrorPageUrl) base.requireFixedPath(href);
    const url = new URL(href, base);
    if (checkedManifests.has(url.href)) return;
    const key = siteKey(url, url, site);
    if (key === undefined) throw new Error('Cannot verify external web manifest on ' + base.pathname);
    const source = readVerifiedText(key, 'manifest');
    let manifest;
    try {
      manifest = JSON.parse(source.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('Invalid web manifest: ' + key);
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))
      throw new Error('Invalid web manifest: ' + key);
    function visit(object) {
      for (const [member, value] of Object.entries(object)) {
        if (value && typeof value === 'object') visit(value);
        else if (typeof value === 'string' && ['src', 'url', 'start_url', 'action'].includes(member)) {
          // Image resources can also occur in shortcuts, screenshots and localized lists.
          addAssetUrl(builtRefs, value, url, site);
          if (member !== 'src') checkNavigation(siteKey(value, url, site));
        }
      }
    }
    visit(manifest);
    checkedManifests.add(url.href);
  }
  if (release.digest !== undefined) {
    if (configDigest(readVerifiedText) !== release.digest)
      throw new Error('Public runtime configs differ from the release metadata');
  } else if (config.execute) {
    throw new Error('Missing runtime config digest. Deploy the site with release metadata before executing cleanup.');
  }
  const scanCss = styles.scan;
  const seenMarkup = new Map();
  const pendingMarkup = [];
  function queueMarkup(value, base, partial) {
    const context = JSON.stringify([base.href, partial]);
    if (!seenMarkup.has(context)) seenMarkup.set(context, new Set());
    const seen = seenMarkup.get(context);
    if (!seen.has(value)) {
      seen.add(value);
      pendingMarkup.push({ value, base, partial });
    }
  }
  const review = {
    queueMarkup,
    site,
    deployedKeys,
    readVerifiedText,
    importedFiles,
    scriptFor,
    checkNavigation,
    checkManifest,
    scanCss,
    mediaTypes,
  };
  let lastHtml = 0;
  for (const object of htmlObjects) {
    const page = client.readHtml(object.Key);
    if (
      page.release.sha !== sha ||
      page.release.version !== release.version ||
      page.release.digest !== release.digest
    ) {
      throw new Error(`Mixed deployment on ${object.Key}. Check the last site deployment.`);
    }
    lastHtml = Math.max(lastHtml, modified(object));
    // Byte equality proves even references embedded in inline code match the build.
    const builtHtml = fs.readFileSync(path.join(dist, object.Key));
    if (!builtHtml.equals(page.html)) throw new Error(`Live HTML differs from dist: ${object.Key}`);
    const route = routeToUrl('', object.Key);
    const paths = site === STAGING ? gatewayPaths(route) : [route];
    const pageUrls = roots.flatMap(({ base, routes }) => {
      if (routes && object.Key === '404.html') return [new ErrorPageUrl(base, deployedKeys, files)];
      const addresses = new Set([objectPath(object.Key), ...(routes ? paths : [])]);
      return [...addresses].map(pathname => new URL(pathname.slice(1), base));
    });
    const document = parse(builtHtml.toString('utf8'), { scriptingEnabled: false, sourceCodeLocationInfo: true });
    for (const pageUrl of pageUrls) {
      const base = addReferences(builtRefs, document, pageUrl, review);
      documentBases.set(base.href, base);
    }
  }
  if (!builtRefs.size) throw new Error('No /_astro/ references in dist');
  const fallback = codeGraph(
    builtRefs,
    site,
    readVerifiedText,
    importedFiles,
    new URL(site.siteUrl),
    deployedKeys,
    scriptFor,
    scanCss,
    queueMarkup,
    mediaTypes,
  );
  const pageUrls = [...documentBases.keys()];
  const origins = new Set(roots.map(({ base }) => base.origin));
  for (const key of files) {
    if (key.startsWith(config.prefix) && !deployedKeys.has(key))
      throw new Error(`Incomplete deployment: missing bucket object ${key}`);
    const fileUrl = new URL(key, site.siteUrl);
    const kind = programKind(key, mediaTypes.get(key));
    if (kind === 'js') {
      const source = readVerifiedText(key);
      if (!importedFiles.has(key)) addModuleReferences(source, fileUrl, {}, fallback.visitCode);
      // The graph already recorded the actual document bases of loaded scripts.
      for (const origin of origins) {
        addScriptLiterals(
          builtRefs,
          scriptFor(source, origin),
          pageUrls,
          fileUrl,
          site,
          deployedKeys,
          (value, href, partial) => {
            if (!importedFiles.has(key)) queueMarkup(value, documentBases.get(href), partial);
          },
        );
      }
    } else if (kind === 'css') {
      scanCss(readVerifiedText(key), 'stylesheet', fileUrl, fallback.visitCode);
    }
  }
  for (const { value, base, partial } of pendingMarkup) {
    const fragment = parseFragment(value, { scriptingEnabled: false, sourceCodeLocationInfo: true });
    addReferences(builtRefs, fragment, base, review, true, partial);
  }
  for (const [key, contentType] of xmlDocuments) {
    const bases = roots.map(({ base }) => new URL(objectPath(key).slice(1), base));
    if (site === STAGING) bases.push(storageDocumentUrl(key, site));
    // A standalone drawing has its own stylesheet cascade. A reference back to the
    // drawing (e.g. url(#gradient)) is not a dependency on a second object.
    const references = new Set();
    const documentStyles = cssAssetReferences(references, site, deployedKeys);
    checkXmlDocument(client.readAsset(key), contentType, key, {
      reference(value) {
        for (const base of bases) {
          if (!['http:', 'https:'].includes(new URL(value, base).protocol))
            throw new Error('Cannot verify XML document ' + key + ': embedded URL');
          addAssetUrl(references, value, base, site);
        }
      },
      style(value, context) {
        for (const base of bases)
          documentStyles.scan(value, context, base, () => {
            throw new Error('Cannot verify XML document ' + key + ': CSS import');
          });
      },
    });
    documentStyles.resolve();
    for (const target of references) {
      if (target !== key) builtRefs.add(target);
    }
  }
  styles.resolve(documentBases);
  for (const key of builtRefs) {
    if (!files.has(key)) throw new Error(`Incomplete dist: missing referenced asset ${key}`);
  }

  const cutoff = now - config.days * DAY;
  const candidates = selectCandidates(objects, files, config.prefix, cutoff);
  const bytes = candidates.reduce((sum, object) => sum + object.Size, 0);
  const windowEnds = lastHtml + MIN_AGE_DAYS * DAY;
  const overview = [
    '### Bucket asset cleanup',
    '',
    `Mode: **${config.execute ? 'execute' : 'dry-run'}** · ${config.environment} · \`${config.bucket}\``,
    `Deployed SHA: \`${sha}\` · asset version ${release.version}`,
    `Verified HTML pages: ${pages.size}. Distinct /_astro/ references: ${builtRefs.size}.`,
    `Candidates: **${candidates.length}** · Total bytes: **${bytes}**. Under \`${config.prefix}\`, absent from dist, LastModified strictly before ${new Date(cutoff).toISOString()} (${config.days} days).`,
    `Rollback window from latest HTML upload ends at ${new Date(windowEnds).toISOString()}.`,
    '',
  ].join('\n');
  const summary = [
    overview,
    '| Key | LastModified (UTC) | Bytes |',
    '| --- | --- | ---: |',
    ...candidates.map(o => `| ${displayKey(o.Key)} | ${new Date(modified(o)).toISOString()} | ${o.Size} |`),
    '',
  ].join('\n');
  report(summary, overview);
  if (config.execute && now < windowEnds) throw new Error('Rollback window is still open');
  return candidates;
}

function run(argv, env, workflowEntry = false) {
  const config = options(env);
  const target = argv[0];
  if (argv.length !== (target === '--rebuild' ? 2 : 1)) {
    throw new Error('Usage: cleanup-bucket-assets.cjs --deployment | --rebuild <fresh checkout> | <built checkout>');
  }
  const workflow = target === '--workflow';
  if (workflow) {
    if (
      !workflowEntry ||
      env.GITHUB_ACTIONS !== 'true' ||
      env.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
      env.GITHUB_WORKFLOW_REF !== WORKFLOW_REF ||
      env.GITHUB_JOB !== 'cleanup' ||
      !env.RUNNER_TEMP ||
      !path.isAbsolute(env.RUNNER_TEMP)
    ) {
      throw new Error('The workflow entry point requires the manual cleanup job on main');
    }
  } else if (config.execute) {
    throw new Error('Local cleanup is dry-run only. Use the manual cleanup workflow to execute.');
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-cleanup-'));
  try {
    const client = bucketClient(config.bucket, temp);
    if (target === '--deployment') {
      const { sha, version } = client.deployment();
      console.log(`sha=${sha}\nversion=${version}`);
      return;
    }
    if (target === '--rebuild') {
      const root = path.resolve(argv[1]);
      const { sha, version, digest } = client.deployment();
      if (execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== sha) {
        throw new Error('The checkout SHA differs from the deployed SHA');
      }
      const inputs = deployedInputs(client.readAsset, digest);
      // Rebuild from the published counter ID so a variable rotation cannot change historical HTML.
      let metrikaCounterId = '';
      if (config.environment === 'production') {
        const index = client.readAsset('index.html').toString('utf8');
        metrikaCounterId = /https:\/\/mc\.yandex\.ru\/metrika\/tag\.js\?id=([1-9]\d{0,11})'/.exec(index)?.[1] ?? '';
      }
      execFileSync('bash', [path.join(__dirname, 'rebuild-cleanup-site.sh'), root], {
        env: { ...env, ...inputs, YANDEX_METRIKA_ID: metrikaCounterId, ASSET_VERSION: version, NODE_ENV: config.environment },
        stdio: 'inherit',
      });
      return;
    }
    const root = workflow ? path.join(env.RUNNER_TEMP, 'deployed') : path.resolve(target);
    const sha = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const candidates = planCleanup({
      config,
      client,
      dist: path.join(root, 'dist'),
      sha,
      report: (fullReport, overview) => {
        console.log(fullReport);
        if (!env.GITHUB_STEP_SUMMARY) return;
        let summary = fullReport;
        if (Buffer.byteLength(fullReport) > PLAN_SUMMARY_BYTES) {
          const log = env.CLEANUP_JOB_URL ? `[job log](${env.CLEANUP_JOB_URL})` : 'step log';
          summary = `${overview}\nThe complete candidate table is in the ${log}, under **Verify live HTML and process candidates**.\n`;
        }
        fs.appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n');
      },
    });
    return { bucket: config.bucket, execute: config.execute, keys: candidates.map(item => item.Key) };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

// Both entry points only read storage. The workflow owns the deletion loop.
function planForWorkflow() {
  return run(['--workflow'], process.env, true);
}

module.exports = { planCleanup, options, selectCandidates, deployment, planForWorkflow };

if (require.main === module) {
  try {
    run(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
