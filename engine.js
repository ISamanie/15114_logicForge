export const UNKNOWN = -1;
export const CONFLICT = -2;
export const MAX_CLOCK_CYCLES = 32;
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const uid = () => crypto.randomUUID();

const unary = ['in0'];
const binary = ['in0', 'in1'];
const out = ['out'];
const gate = (name, inputs, color = '#b6a0ff') => ({ name, inputs, outputs: out, color, delay: 1 });

export const parts = {
  INPUT: { name: 'Input switch', inputs: [], outputs: out, color: '#4ee3ae' },
  OUTPUT: { name: 'Output LED', inputs: unary, outputs: [], color: '#ffca79' },
  JUNCTION: { name: 'Junction', inputs: unary, outputs: out, junction: true },
  NAND: gate('NAND', binary), NOR: gate('NOR', binary),
  NOT: gate('NOT', unary), AND: gate('AND', binary), OR: gate('OR', binary),
  XOR: gate('XOR', binary), XNOR: gate('XNOR', binary), BUF: gate('Buffer', unary),
  CONST0: { name: 'Logic 0', inputs: [], outputs: out, color: '#8da6cb' },
  CONST1: { name: 'Logic 1', inputs: [], outputs: out, color: '#8da6cb' },
  CLOCK: { name: 'Clock', inputs: [], outputs: out, color: '#76bffa' },
  HEX: { name: 'Hex display', inputs: ['in0', 'in1', 'in2', 'in3'], outputs: [], color: '#ffca79' },
  ANALYZER: { name: 'Logic probe', inputs: unary, outputs: [], color: '#76bffa' },
};

export function part(type, modules = {}) {
  if (Object.hasOwn(parts, type)) return parts[type];
  const module = Object.hasOwn(modules, type) && modules[type];
  if (!module) return undefined;
  return {
    name: module.name, color: module.color || '#78bdfa', chip: true,
    inputs: module.inputs.map(pin => pin.id), outputs: module.outputs.map(pin => pin.id),
    pinLabels: Object.fromEntries([...module.inputs, ...module.outputs].map(pin => [pin.id, pin.label])),
  };
}

export function splitEndpoint(endpoint = '') {
  const dot = endpoint.lastIndexOf('.');
  return dot < 0 ? [endpoint, ''] : [endpoint.slice(0, dot), endpoint.slice(dot + 1)];
}

export function ports(graph) {
  const get = type => graph.nodes.filter(node => node.type === type)
    .map(node => ({ id: node.id, label: node.label || node.id, bitWidth: 1 }));
  return { inputs: get('INPUT'), outputs: get('OUTPUT') };
}

export function compile(graph, modules = {}) {
  const links = new Map();
  const signals = new Map();
  const elements = [];
  const sinkPaths = [];
  const drivers = new Map();
  const diagnostics = { floating: 0, shorts: 0, feedback: false };

  function connect(to, from) {
    const list = links.get(to) || [];
    links.set(to, [...list, from]);
  }

  function visit(circuit, prefix, stack) {
    const nodes = new Map(circuit.nodes.map(node => [node.id, node]));
    for (const node of circuit.nodes) {
      if (elements.length + sinkPaths.length > 150000) throw new Error('The expanded circuit is too large.');
      const path = `${prefix}${node.id}`;
      const def = part(node.type, modules);
      if (!def) throw new Error(`Unknown component “${node.type}”.`);
      if (def.chip) {
        if (stack.includes(node.type) || stack.length >= 32) throw new Error('Module definitions contain a dependency loop or exceed 32 levels.');
        const child = modules[node.type];
        visit(child, `${path}/`, [...stack, node.type]);
        for (const pin of def.inputs) {
          sinkPaths.push(`${path}.${pin}`);
          connect(`${path}/${pin}.out`, `${path}.${pin}`);
        }
        for (const pin of def.outputs) connect(`${path}.${pin}`, `${path}/${pin}.in0`);
        continue;
      }
      if (def.junction) {
        sinkPaths.push(`${path}.in0`);
        connect(`${path}.out`, `${path}.in0`);
        continue;
      }
      const inputPaths = def.inputs.map(pin => `${path}.${pin}`);
      if (node.type !== 'ANALYZER') sinkPaths.push(...inputPaths);
      if (!def.outputs.length || (prefix && node.type === 'INPUT')) continue;
      signals.set(`${path}.out`, elements.length);
      elements.push({ path, type: node.type, delay: def.delay || 0, inputPaths, initial: node.value ? 1 : 0 });
    }
    function wirePin(reference, direction) {
      if (reference == null) return null;
      const [id, pin] = splitEndpoint(reference);
      const node = nodes.get(id);
      const names = node && part(node.type, modules)[direction];
      const name = pin || names?.[0];
      if (!names?.includes(name)) throw new Error('A wire refers to a missing component or pin.');
      return `${prefix}${id}.${name}`;
    }
    for (const wire of circuit.wires) {
      const fromPath = wirePin(wire.from, 'outputs');
      const toPath = wirePin(wire.to, 'inputs');
      if (wire.end && Boolean(fromPath) !== Boolean(toPath)) continue;
      if (!fromPath || !toPath) throw new Error('A wire refers to a missing component or pin.');
      drivers.set(toPath, (drivers.get(toPath) || 0) + 1);
      connect(toPath, fromPath);
    }
  }

  visit(graph, '', []);
  const resolved = new Map();

  function resolve(path) {
    const visited = new Set();
    let cursor = path;
    let value;
    while (value === undefined) {
      value = signals.get(cursor) ?? resolved.get(cursor);
      if (value !== undefined) break;
      if (visited.has(cursor)) { diagnostics.feedback = true; value = UNKNOWN; break; }
      visited.add(cursor);
      const refs = links.get(cursor);
      if (refs?.length === 1) cursor = refs[0];
      else value = refs?.length > 1 ? CONFLICT : UNKNOWN;
    }
    for (const key of visited) resolved.set(key, value);
    return value;
  }

  const dependents = elements.map(() => []);
  let gateCount = 0;
  const indegree = new Uint32Array(elements.length);
  for (const [index, element] of elements.entries()) {
    const inputs = element.inputPaths.map(resolve);
    element.inputs = inputs;
    if (element.delay) gateCount++;
    for (const source of new Set(inputs.filter(value => value >= 0))) {
      dependents[source].push(index);
      indegree[index]++;
    }
  }
  for (const path of sinkPaths) if (!links.has(path)) diagnostics.floating++;
  diagnostics.shorts = [...drivers.values()].filter(count => count > 1).length;

  const order = elements.flatMap((_, index) => indegree[index] === 0 ? [index] : []);
  const depth = new Uint32Array(elements.length);
  for (let index = 0; index < order.length; index++) {
    const source = order[index];
    for (const next of dependents[source]) {
      depth[next] = Math.max(depth[next], depth[source] + elements[next].delay);
      if (--indegree[next] === 0) order.push(next);
    }
  }
  diagnostics.feedback ||= order.length < elements.length;

  const pins = Object.create(null);
  const inputs = Object.create(null);
  const outputs = Object.create(null);
  const outputDelayTicks = Object.create(null);
  const clocks = [];
  for (const node of graph.nodes) {
    const def = part(node.type, modules);
    for (const pin of [...def.inputs, ...def.outputs]) {
      const endpoint = `${node.id}.${pin}`;
      pins[endpoint] = resolve(endpoint);
    }
    if (node.type === 'INPUT') inputs[node.label || node.id] = pins[`${node.id}.out`];
    if (node.type === 'OUTPUT') {
      const source = pins[`${node.id}.in0`];
      outputs[node.label || node.id] = source;
      outputDelayTicks[node.id] = source >= 0 && indegree[source] === 0 ? depth[source] : null;
    }
  }
  for (const [index, element] of elements.entries()) if (element.type === 'CLOCK') clocks.push(index);
  const propagationDelayTicks = Object.values(outputs).reduce((delay, index) => Math.max(delay, depth[index] || 0), 0);
  return { elements, dependents, pins, inputs, outputs, outputDelayTicks, clocks, diagnostics, gateCount, propagationDelayTicks };
}

export function logic(type, a, b) {
  if (a === CONFLICT || b === CONFLICT) return CONFLICT;
  if (type === 'BUF') return a;
  if (type === 'NOT') return a < 0 ? a : 1 - a;
  if (type === 'AND' || type === 'NAND') {
    const value = a === 0 || b === 0 ? 0 : a === 1 && b === 1 ? 1 : UNKNOWN;
    return value >= 0 && type === 'NAND' ? 1 - value : value;
  }
  if (type === 'OR' || type === 'NOR') {
    const value = a === 1 || b === 1 ? 1 : a === 0 && b === 0 ? 0 : UNKNOWN;
    return value >= 0 && type === 'NOR' ? 1 - value : value;
  }
  return a < 0 || b < 0 ? UNKNOWN : a ^ b ^ (type === 'XNOR' ? 1 : 0);
}

export class Simulator {
  constructor(model, watched = [], historyLimit = 256) {
    this.model = model;
    this.values = new Int8Array(model.elements.length).fill(UNKNOWN);
    this.pending = new Map();
    this.desired = new Int8Array(model.elements.length).fill(UNKNOWN);
    this.version = new Uint32Array(model.elements.length);
    this.watched = watched;
    this.historyLimit = historyLimit;
    this.history = [];
    this.tick = 0;
    for (const [index, element] of model.elements.entries()) {
      if (element.delay) continue;
      this.values[index] = element.type === 'CONST1' ? 1 : element.initial;
      this.desired[index] = this.values[index];
    }
    for (const [index, element] of model.elements.entries()) if (element.delay) this.evaluate(index);
    this.capture(true);
  }

  // Reads value in values[index]
  read(index) { return index >= 0 ? this.values[index] : (index ?? UNKNOWN); }

  // Captures result if values have changed, only captures the changes to watched signals for waveform viewer.
  capture(force = false) {
    if (!this.watched.length) return;
    const values = this.watched.map(index => this.read(index));
    const last = this.history.at(-1);   // last recorded history, last contains {tick, values}
    // only returns if every index,value matches between last and current, meaning we only log 
    // when signals change, reduces the memory used by the program
    if (!force && last && values.every((value, index) => value === last.values[index])) return; 
    if (last?.tick === this.tick) last.values = values;   // if they share the same tick, replace last values
    else this.history.push({ tick: this.tick, values });  // else add the current values as a new elem in histories
    if (this.history.length > this.historyLimit) this.history.shift(); // gets rid of older history if it exceeds the max history depth
  }

  // Evaluates basic logic blocks XOR. XNOR, NOR, OR, NAND, AND, NOT, custom ics are expanded into
  // their basic logic blocks and then simulated. 
  // Desired is a list of the last calculated value for that signal, if the results differ we add this
  // signal to the list of pending changes that must be applied.
  evaluate(index) {
    const { type, inputs, delay } = this.model.elements[index];
    const value = logic(type, this.read(inputs[0]), inputs.length > 1 ? this.read(inputs[1]) : UNKNOWN);
    if (value === this.desired[index]) return;
    this.desired[index] = value;
    const version = ++this.version[index];
    if (value === this.values[index]) return;
    const tick = this.tick + delay;
    if (!this.pending.has(tick)) this.pending.set(tick, []);
    this.pending.get(tick).push({ index, value, version });
  }

  // Looks at 
  apply(changes) {
    const dirty = new Set();
    let changed = false;
    for (const { index, value } of changes) {
      if (this.values[index] === value) continue;
      this.values[index] = value;
      changed = true;
      // model.dependents contains the indexs of logic blocks that depend on the result of the
      // current index, when we detect that the current logic block output changes we must check
      // its dependents to evaluate whether or not its output must also be updated. 
      for (const next of this.model.dependents[index]) dirty.add(next); 
    }
    // For each changed/dirty signal we must evaluate again, meaning we traverse the data dependency
    // graph and add any new signals that may change as a result of the current dirty data. Eval computes
    // the output and schedules future signal changes in pending
    for (const index of dirty) this.evaluate(index);
    if (changed) this.capture();
    return changed;
  }

  setInputs(values) {
    return this.apply(Object.entries(values).flatMap(([label, value]) => {
      const index = this.model.inputs[label];
      return index !== undefined ? [{ index, value: value ? 1 : 0 }] : [];
    }));
  }

  // advances the current tick as long as pending[tick] signals is not empty, 
  // calls apply on the pending signals and 
  // repeats until pendingptick is exhausted, each call to apply can also add more pending events
  advance(target) {
    let lastChange = this.tick;
    while (this.pending.size) {
      const next = Math.min(...this.pending.keys());
      if (next > target) break;
      this.tick = next;
      const changes = this.pending.get(next);
      this.pending.delete(next);
      if (this.apply(changes.filter(change => change.version === this.version[change.index]))) lastChange = next;
    }
    this.tick = target;
    return lastChange;
  }

  // Settle calls advance with the current tick to be processed, advance then reads pending to 
  // grab all the appropriate changes (ie events due on the current tick) and applies the change, 
  // evaluates/schedules the logical gate output update as a new event in pending, and then returns to 
  // settle so that the current tick can increment, next in this case.
  settle(limit = 512) {
    const start = this.tick;
    const end = start + limit;
    let lastChange = start;
    while (this.pending.size) {
      const next = Math.min(...this.pending.keys());
      if (next > end) break;
      lastChange = Math.max(lastChange, this.advance(next));
    }
    return { stable: this.pending.size === 0, elapsed: lastChange - start };
  }

  snapshot() {
    return Object.fromEntries(Object.entries(this.model.pins).map(([pin, index]) => [pin, this.read(index)]));
  }
}

export function verify(graph, modules, level) {
  const model = compile(graph, modules);
  let allowed = true;
  const allowedTypes = new Set(level.allowed);
  for (const node of graph.nodes) if (node.type !== 'JUNCTION' && !allowedTypes.has(node.type)) allowed = false;
  const pinMatch = (actual, expected) => Object.keys(actual).length === expected.length && expected.every(label => Object.hasOwn(actual, label));
  const interfaces = pinMatch(model.inputs, level.inputs) && pinMatch(model.outputs, level.outputs)
    && graph.nodes.filter(node => node.type === 'INPUT').length === level.inputs.length
    && graph.nodes.filter(node => node.type === 'OUTPUT').length === level.outputs.length;
  let sim;
  let unsettled = false;
  let propagationDelayTicks = model.propagationDelayTicks;
  let passedCount = 0;
  const rows = [];
  for (const vector of level.vectors) {
    if (!sim || !level.sequential || vector.reset) sim = new Simulator(model);
    sim.advance(sim.tick + 1);
    sim.setInputs(vector.in);
    const { stable, elapsed } = sim.settle();
    if (level.sequential) propagationDelayTicks = Math.max(propagationDelayTicks, elapsed);
    if (!stable) unsettled = true;
    if (!vector.out) continue;
    const actual = level.outputs.map(label => sim.read(model.outputs[label]));
    const expected = level.outputs.map(label => vector.out[label]);
    const passed = stable && actual.every((value, index) => value === expected[index]);
    if (passed) passedCount++;
    rows.push({ input: level.inputs.map(label => vector.in[label]), actual, expected, passed, label: vector.label });
  }
  const overBudget = level.budget && propagationDelayTicks > level.budget;
  const valid = allowed && interfaces && !unsettled && !model.diagnostics.floating && !model.diagnostics.shorts && (level.sequential || !model.diagnostics.feedback);
  return {
    rows, passedCount, passed: passedCount === rows.length && valid && !overBudget,
    gateCount: model.gateCount, propagationDelayTicks, allowed, interfaces, unsettled, overBudget,
    diagnostics: model.diagnostics,
  };
}
