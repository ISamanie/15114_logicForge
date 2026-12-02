import { CONFLICT, parts, UNKNOWN } from './engine.js';

const maxTick = 100_000;
const formulaHeading = /^'*\s*[=+@-]/u;

function inputColumns(inputs) {
  const names = inputs.map(node => (node.displayLabel || node.label || parts.INPUT.name).replace(/\r\n?/g, '\n'));
  const counts = new Map();
  for (const name of names) counts.set(name, (counts.get(name) || 0) + 1);
  const reserved = new Set(names);
  return new Map(inputs.map(({ id }, index) => {
    const name = names[index];
    if (counts.get(name) === 1 && !name.startsWith('id:')) return [name, id];
    const suffix = ` (id:${id})`;
    let heading = name + suffix;
    while (reserved.has(heading)) heading += suffix;
    reserved.add(heading);
    return [heading, id];
  }));
}

function* csvRows(source) {
  const text = source.replace(/^\uFEFF/u, '').replace(/\r\n?/g, '\n');
  const field = /[ \t]*"((?:[^"]|"")*)"[ \t]*(?=,|\n|$)|([^",\n]*)(?=,|\n|$)/y;
  let offset = 0;
  let line = 1;
  let firstLine = line;
  let cells = [];
  while (offset < text.length) {
    field.lastIndex = offset;
    const match = field.exec(text);
    if (!match) throw new Error(`Line ${line} has an invalid CSV field.`);
    cells.push(match[1] === undefined ? match[2].trim() : match[1].replaceAll('""', '"'));
    line += match[0].split('\n').length - 1;
    offset = field.lastIndex;
    const separator = text[offset++];
    if (separator === ',' && offset < text.length) continue;
    if (separator === ',') cells.push('');
    if (cells.length > 1 || cells[0]) yield { cells, line: firstLine };
    cells = [];
    firstLine = ++line;
  }
}

export function parseWaveCsv(source, inputs) {
  const records = csvRows(source);
  const header = records.next().value;
  if (header?.cells[0].trim().toLowerCase() !== 'tick') {
    throw new Error('Start the CSV with a tick column followed by input names.');
  }

  const names = inputColumns(inputs);
  // Accept older templates that used IDs for duplicate or missing labels.
  for (const { id, displayLabel, label } of inputs) {
    names.set(`id:${id}`, id);
    if (!displayLabel && !label && !names.has(id)) names.set(id, id);
  }
  const used = new Set();
  const ids = header.cells.slice(1).map(cell => {
    const name = cell.startsWith("'") && formulaHeading.test(cell) ? cell.slice(1) : cell;
    const id = names.get(name);
    if (id === undefined) throw new Error(`No unique input matches “${name}”. Use the CSV template to see the input names.`);
    if (used.has(id)) throw new Error(`Input “${name}” appears more than once in the header.`);
    used.add(id);
    return id;
  });

  const rows = [];
  let previousTick = -1;
  for (const { cells, line } of records) {
    const tickText = cells[0].trim();
    const tick = Number(tickText);
    if (!/^\d+$/u.test(tickText) || tick > maxTick || tick <= previousTick) {
      throw new Error(`Line ${line} must have an increasing whole-number tick from 0 to ${maxTick}.`);
    }
    if (cells.length > header.cells.length) throw new Error(`Line ${line} has more columns than the header.`);
    const changes = [];
    for (let column = 1; column < cells.length; column++) {
      const value = cells[column].trim();
      if (value === '') continue;
      if (value !== '0' && value !== '1') {
        throw new Error(`Line ${line}, column ${column + 1} must be 0, 1, or blank.`);
      }
      changes.push({ id: ids[column - 1], value: Number(value) });
    }
    rows.push({ tick, changes });
    previousTick = tick;
  }
  if (!rows.length) throw new Error('Add at least one tick row below the header.');
  return rows;
}

function csvHeader(names) {
  return ['tick', ...names.map(name => {
    const cell = formulaHeading.test(name) ? `'${name}` : name;
    return /[",\r\n]|^\s|\s$/u.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  })].join(',');
}

export function waveCsvTemplate(inputs) {
  const names = [...inputColumns(inputs).keys()];
  return `${csvHeader(names)}\r\n0${','.repeat(names.length)}\r\n`;
}

export function waveTraceCsv({ tick, labels, history }) {
  const rows = [csvHeader(labels)];
  function addSample(time, values) {
    rows.push([time, ...values.map(value => value === UNKNOWN ? 'X' : value === CONFLICT ? '!' : value)].join(','));
  }
  for (const sample of history) addSample(sample.tick, sample.values);
  const last = history.at(-1);
  if (last && tick > last.tick) addSample(tick, last.values);
  return `${rows.join('\r\n')}\r\n`;
}
