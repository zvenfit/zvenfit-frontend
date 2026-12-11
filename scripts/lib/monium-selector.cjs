'use strict';

// Strict parser for Monium label selectors `{label <op> value, ...}`
// (https://yandex.cloud/ru/docs/monium/logs/query#operators). Conditions inside one selector are combined
// with AND, so a second condition on a label can only narrow or contradict the first one: resource_id="A"
// with resource_id>0 (a non-numeric ID is never > 0) or meta.service="X" with meta.service!="X" match
// nothing. Anything the parser does not recognise is an error, not a skipped condition.

// Longest operators first: `!==` before `!=`, `!=*` before `!=`, `>=` before `>`.
const OPERATORS = ['!==', '!=*', '==', '!=', '=~', '!~', '=*', '>=', '<=', '=', '>', '<'];
const LABEL = /^[A-Za-z_][\w.-]*/;
const BARE_VALUE = /^[^\s,{}"'()]+/;

function parseSelector(text) {
  const source = String(text);
  let position = 0;
  const fail = reason => {
    throw new Error(`monium selector: ${reason} at ${position} in ${source}`);
  };
  const skipSpaces = () => {
    while (position < source.length && /\s/.test(source[position])) position += 1;
  };

  skipSpaces();
  if (source[position] !== '{') fail('expected {');
  position += 1;
  const conditions = [];
  skipSpaces();
  if (source[position] === '}') fail('empty selector');
  for (;;) {
    skipSpaces();
    const label = LABEL.exec(source.slice(position))?.[0];
    if (!label) fail('expected a label');
    position += label.length;
    skipSpaces();
    const operator = OPERATORS.find(item => source.startsWith(item, position));
    if (!operator) fail(`expected an operator after ${label}`);
    position += operator.length;
    skipSpaces();
    let value;
    let quoted = false;
    const quote = source[position];
    if (quote === '"' || quote === "'") {
      const end = source.indexOf(quote, position + 1);
      if (end === -1) fail('unterminated string');
      value = source.slice(position + 1, end);
      if (value.includes('\\')) fail('escaped strings are not supported');
      quoted = true;
      position = end + 1;
    } else {
      value = BARE_VALUE.exec(source.slice(position))?.[0];
      if (!value) fail(`expected a value for ${label}`);
      position += value.length;
    }
    conditions.push({ label, operator, value, quoted });
    skipSpaces();
    if (source[position] === ',') {
      position += 1;
      continue;
    }
    if (source[position] === '}') {
      position += 1;
      break;
    }
    fail('expected , or }');
  }
  skipSpaces();
  if (position !== source.length) fail('text after }');
  return conditions;
}

// Every `{...}` selector of a chart or alert query: `{...}`, `series_sum({...})`,
// `histogram_percentile(95, {...})`, `edge.requests{...}`. Braces do not nest in these queries.
function querySelectors(query) {
  const source = String(query);
  const selectors = [];
  let start = source.indexOf('{');
  if (start === -1) throw new Error(`monium selector: no {...} in ${source}`);
  while (start !== -1) {
    const end = source.indexOf('}', start);
    if (end === -1) throw new Error(`monium selector: unterminated { in ${source}`);
    selectors.push(parseSelector(source.slice(start, end + 1)));
    start = source.indexOf('{', end + 1);
  }
  return selectors;
}

// A label with more than one condition. The current configs filter each label once; a repeat is either
// redundant or a contradiction, and telling them apart needs Monium's matching rules, so any repeat fails.
function repeatedLabels(conditions) {
  const counts = new Map();
  for (const { label } of conditions) counts.set(label, (counts.get(label) || 0) + 1);
  return [...counts].filter(([, count]) => count > 1).map(([label, count]) => `${label}: ${count} conditions`);
}

// The single exact value of a label: exactly one condition, `=` without glob characters (`*`, `?`, `|`,
// and `-` meaning "label absent") or `==`, quoted. Otherwise an error describing the conditions found.
function exactLabelValue(conditions, label) {
  const matches = conditions.filter(item => item.label === label);
  if (matches.length !== 1) return { error: `${label}: ${matches.length} conditions, expected exactly one` };
  const [{ operator, value, quoted }] = matches;
  if (operator === '==' && quoted) return { value };
  if (operator === '=' && quoted && value !== '-' && !/[*?|]/.test(value)) return { value };
  return { error: `${label}${operator}${quoted ? `"${value}"` : value}: expected ${label}="<exact value>"` };
}

module.exports = { parseSelector, querySelectors, repeatedLabels, exactLabelValue, OPERATORS };
