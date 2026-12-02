import { compile, part, ports, splitEndpoint, uid } from './engine.js';

const KEY = 'logicforge-save-v1';
let connection;

function open() {
  if (connection) return connection;
  connection = new Promise((resolve, reject) => {
    const request = indexedDB.open('LogicForge', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('player');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return connection;
}

export async function loadState() {
  try {
    const db = await open();
    const state = await new Promise((resolve, reject) => {
      const request = db.transaction('player').objectStore('player').get('state');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (state?.version === 1) return state;
  } catch { /* Try the browser-local fallback. */ }
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; }
  catch { return {}; }
}

export async function saveState(state) {
  try {
    localStorage.setItem(`${KEY}-progress`, JSON.stringify({ mode: state.mode, level: state.level, progress: state.progress }));
  } catch { /* IndexedDB can still be available. */ }
  try {
    const db = await open();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('player', 'readwrite');
      transaction.objectStore('player').put(state, 'state');
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } catch { localStorage.setItem(KEY, JSON.stringify(state)); }
}

const validId = id => typeof id === 'string' && /^[\w-]{1,100}$/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id);
const coord = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 10_000_000;
const label = (value, fallback) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 50) : fallback;

function normalizeGraph(raw, modules, mapping = {}) {
  if (!Array.isArray(raw?.nodes) || !Array.isArray(raw?.wires) || raw.nodes.length > 20000 || raw.wires.length > 80000) throw new Error('The file must contain a supported circuit netlist.');
  const seen = new Map();
  const nodes = raw.nodes.map(node => {
    if (!node || !validId(node.id) || !validId(node.type) || seen.has(node.id) || !coord(node.x) || !coord(node.y)) throw new Error('The file contains an invalid or duplicate component.');
    const type = Object.hasOwn(mapping, node.type) ? mapping[node.type] : node.type;
    if (!part(type, modules)) throw new Error(`The file is missing the module “${type}”.`);
    const clean = { id: node.id, type, x: node.x, y: node.y, label: label(node.label), ...(type === 'INPUT' ? { value: Number(node.value === 1) } : {}), ...([1, 2, 3].includes(node.rotation) ? { rotation: node.rotation } : {}) };
    const displayLabel = label(node.displayLabel);
    if (displayLabel) clean.displayLabel = displayLabel;
    seen.set(node.id, clean);
    return clean;
  });
  const wires = raw.wires.map(wire => {
    if (!wire) throw new Error('The file contains an invalid wire.');
    const hasSource = typeof wire.from === 'string';
    const hasSink = typeof wire.to === 'string';
    const open = hasSource !== hasSink;
    const axis = ['x', 'y'].includes(wire.axis) ? wire.axis : undefined;
    if ((!hasSource && wire.from != null) || (!hasSink && wire.to != null)
      || (!hasSource && !hasSink) || (!open && wire.end != null)
      || (open && (!axis || !Array.isArray(wire.end) || wire.end.length !== 2 || !wire.end.every(coord)))) {
      throw new Error('The file contains an invalid wire.');
    }
    const endpoint = (reference, direction) => {
      const [id, pin] = splitEndpoint(reference);
      const def = part(seen.get(id)?.type, modules);
      const name = pin || def?.[direction][0];
      if (!def?.[direction].includes(name)) throw new Error('A wire points to a missing component or pin.');
      return `${id}.${name}`;
    };
    const waypoints = wire.waypoints || [];
    if (!Array.isArray(waypoints) || waypoints.length > 1000 || waypoints.some(point => !Array.isArray(point) || point.length !== 2 || !point.every(coord))) throw new Error('The file contains invalid wire waypoints.');
    const name = label(wire.label);
    return {
      ...(hasSource && { from: endpoint(wire.from, 'outputs') }),
      ...(hasSink && { to: endpoint(wire.to, 'inputs') }),
      waypoints,
      ...(axis && { axis }),
      ...(open && { end: wire.end }),
      ...(name && { label: name }),
    };
  });
  return { nodes, wires };
}

export function prepareImport(raw, existing, saveAsModule = false) {
  if (!raw || typeof raw !== 'object') throw new Error('Choose a LogicForge JSON file.');
  const direct = Array.isArray(raw.nodes) && Array.isArray(raw.wires);
  const graph = direct ? raw : raw.graph;
  const supplied = [...(Array.isArray(raw.modules) ? raw.modules : []), ...(saveAsModule && direct && raw.moduleId ? [raw] : [])];
  if (supplied.length > 400) throw new Error('The file contains too many module definitions.');
  const mapping = Object.create(null);
  const imported = Object.create(null);
  const library = Object.assign(Object.create(null), existing);
  for (const definition of supplied) {
    if (!validId(definition?.moduleId) || Object.hasOwn(mapping, definition.moduleId)) throw new Error('The file contains an invalid or duplicate module identifier.');
    const id = part(definition.moduleId, library) ? `module-${uid()}` : definition.moduleId;
    mapping[definition.moduleId] = id;
    const sanitizePins = pins => {
      const ids = new Set();
      if (!Array.isArray(pins) || pins.length > 128) throw new Error('Each chip needs a valid pin layout.');
      return pins.map(pin => {
        if (!validId(pin?.id) || pin.bitWidth !== 1 || ids.has(pin.id)) throw new Error('Module pins need unique one-bit identifiers.');
        ids.add(pin.id);
        return { id: pin.id, label: label(pin.label, pin.id), bitWidth: 1 };
      });
    };
    const module = { moduleId: id, name: label(definition.name, id), category: 'Custom', color: /^#[\da-f]{6}$/i.test(definition.color) ? definition.color : '#78bdfa',
      inputs: sanitizePins(definition.inputs), outputs: sanitizePins(definition.outputs) };
    imported[id] = module;
    library[id] = module;
  }
  for (const definition of supplied) {
    const module = imported[mapping[definition.moduleId]];
    const circuit = normalizeGraph(definition, library, mapping);
    const actual = ports(circuit);
    for (const direction of ['inputs', 'outputs']) {
      if (actual[direction].length !== module[direction].length || module[direction].some(pin => !actual[direction].some(item => item.id === pin.id))) throw new Error('The module pin layout does not match its circuit.');
    }
    Object.assign(module, circuit);
  }
  for (const module of Object.values(imported)) {
    const model = compile(module, library);
    module.metrics = { gateCount: model.gateCount, propagationDelayTicks: model.diagnostics.feedback ? null : model.propagationDelayTicks };
  }
  const result = graph && normalizeGraph(graph, library, mapping);
  if (result) compile(result, library);
  if (!result && !supplied.length) throw new Error('There is no circuit or chip in this file.');
  return { graph: result, modules: imported };
}

export function dependencies(graph, modules) {
  const found = new Map();
  function visit(circuit) {
    for (const node of circuit.nodes) {
      if (!Object.hasOwn(modules, node.type) || found.has(node.type)) continue;
      found.set(node.type, modules[node.type]);
      visit(modules[node.type]);
    }
  }
  visit(graph);
  return [...found.values()];
}

export function download(data, name) {
  const filename = `${name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'logicforge'}.json`;
  downloadFile(JSON.stringify(data, null, 2), filename, 'application/json');
}

export function downloadFile(contents, filename, type) {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
