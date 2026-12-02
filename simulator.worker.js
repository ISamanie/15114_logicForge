import { compile, MAX_CLOCK_CYCLES, parts, Simulator, verify } from './engine.js';
import { parseWaveCsv } from './waveform-csv.js';

let model;
let simulator;
let revision;
let labels = [];
let running = true;
let frequency = 1;
let halfPhase = 0;
let nextEdge = 0;
let phaseTicks = 64;
let lastTime = performance.now();
let owedEdges = 0;
let unstable = false;

function state(timing) {
  if (!simulator) return;
  postMessage({ type: 'state', revision, pins: simulator.snapshot(), tick: simulator.tick, labels,
    history: simulator.history, unstable, diagnostics: model.diagnostics, gateCount: model.gateCount,
    delay: model.diagnostics.feedback ? null : model.propagationDelayTicks, ...(timing && { timing }) });
}

function measureChipOutputs(graph, modules) {
  const chips = Object.create(null);
  for (const { type } of graph.nodes) {
    if (Object.hasOwn(parts, type) || !Object.hasOwn(modules, type) || Object.hasOwn(chips, type)) continue;
    // Compile each chip on its own so upstream wiring cannot affect its labels.
    chips[type] = compile(modules[type], modules).outputDelayTicks;
  }
  return chips;
}

function traceSignals(graph, model, exclude) {
  return graph.nodes
    .filter(node => node.id !== exclude && ['ANALYZER', 'CLOCK', 'INPUT', 'OUTPUT'].includes(node.type))
    .sort((a, b) => Number(b.type === 'ANALYZER') - Number(a.type === 'ANALYZER'))
    .slice(0, 24)
    .map((node, i) => {
      const pin = node.type === 'CLOCK' || node.type === 'INPUT' ? 'out' : 'in0';
      return {
        index: model.pins[`${node.id}.${pin}`],
        label: node.displayLabel || node.label || `${node.type === 'ANALYZER' ? 'Probe' : 'Clock'} ${i + 1}`,
      };
    });
}

const clockHalfPeriod = model => Math.max(64, model.propagationDelayTicks + 4);

function captureClockProgram(graph, modules, { clock, cycles, rows }) {
  if (!Number.isInteger(cycles) || cycles < 1 || cycles > MAX_CLOCK_CYCLES) {
    throw new Error(`Choose between 1 and ${MAX_CLOCK_CYCLES} clock cycles.`);
  }
  const captureModel = compile(graph, modules);
  const inputs = new Map(graph.nodes.filter(node => node.type === 'INPUT').map(node => [node.id, node]));
  const clockNode = clock ? inputs.get(clock) : graph.nodes.find(node => node.type === 'CLOCK');
  if (clock && !clockNode) throw new Error('Choose an input switch that is still in the circuit.');

  let clockIndex = clockNode ? captureModel.pins[`${clockNode.id}.out`] : captureModel.clocks[0];
  const clockLabel = clockNode?.displayLabel || clockNode?.label || (clockIndex === undefined ? 'Reference clock' : 'Clock');
  const referenceClock = clockIndex === undefined;
  if (referenceClock) {
    // A reference clock provides a time base even when the graph has no clock wiring.
    clockIndex = captureModel.elements.length;
    captureModel.elements.push({ type: 'CLOCK', initial: 0, delay: 0 });
    captureModel.dependents.push([]);
  }
  const clocks = new Set([...captureModel.clocks, clockIndex]);
  const traces = [{ label: clockLabel, index: clockIndex }, ...traceSignals(graph, captureModel, clockNode?.id).slice(0, 23)];
  const capture = new Simulator(captureModel, traces.map(trace => trace.index), 4096);
  const halfPeriod = clockHalfPeriod(captureModel);
  for (let edgeNumber = 0; edgeNumber <= cycles * 2; edgeNumber++) {
    capture.advance(edgeNumber * halfPeriod);
    const changes = [];
    for (const [id, value] of Object.entries(rows?.[edgeNumber] || {})) {
      if (id !== clock && inputs.has(id) && (value === 0 || value === 1)) {
        changes.push({ index: captureModel.pins[`${id}.out`], value });
      }
    }
    for (const index of clocks) changes.push({ index, value: edgeNumber % 2 });
    capture.apply(changes);
  }
  capture.advance((cycles * 2 + 1) * halfPeriod - 1);
  return {
    cycles,
    halfPeriod,
    tick: capture.tick,
    referenceClock,
    labels: traces.map(trace => trace.label),
    history: capture.history,
    truncated: capture.history[0]?.tick > 0,
  };
}

function captureCsvProgram(graph, modules, csv) {
  const rows = parseWaveCsv(csv, graph.nodes.filter(node => node.type === 'INPUT'));
  const captureModel = compile(graph, modules);
  const traces = traceSignals(graph, captureModel);
  const capture = new Simulator(captureModel, traces.map(trace => trace.index), 4096);
  for (const { tick, changes } of rows) {
    capture.advance(tick);
    capture.apply(changes.map(({ id, value }) => ({ index: captureModel.pins[`${id}.out`], value })));
  }
  const lastTick = capture.tick;
  const { stable, elapsed } = capture.settle(clockHalfPeriod(captureModel) - 1);
  return {
    csv: true,
    tick: stable ? lastTick + elapsed : capture.tick,
    labels: traces.map(trace => trace.label),
    history: capture.history,
    truncated: capture.history[0]?.tick > 0,
  };
}

function edge() {
  simulator.advance(nextEdge);
  halfPhase ^= 1;
  simulator.apply(model.clocks.map(index => ({ index, value: halfPhase })));
  nextEdge += phaseTicks;
}

function runClocks(requested) {
  let completed = 0;
  const seen = new Map();
  const deadline = performance.now() + 20;
  while (completed < requested && performance.now() < deadline) {
    edge();
    completed++;
    const settled = simulator.settle(phaseTicks - 1);
    unstable = !settled.stable;
    if (requested < 12 || !settled.stable) continue;
    const key = `${halfPhase}:${simulator.values.join('')}`;
    const prior = seen.get(key);
    if (prior !== undefined) {
      const cycle = completed - prior;
      const skip = Math.max(0, Math.floor((requested - completed - 8) / cycle)) * cycle;
      if (skip > 0) {
        simulator.tick += skip * phaseTicks;
        simulator.capture(true);
        nextEdge += skip * phaseTicks;
        completed += skip;
      }
    } else seen.set(key, completed);
  }
  return completed;
}

setInterval(() => {
  const now = performance.now();
  if (running && model?.clocks.length) {
    owedEdges += (now - lastTime) * frequency / 500;
    if (owedEdges >= 1) {
      const completed = runClocks(Math.floor(owedEdges));
      owedEdges -= completed;
      if (completed) state();
    }
  }
  lastTime = now;
}, 30);

self.onmessage = ({ data }) => {
  try {
    if (data.type === 'verify') {
      postMessage({ type: 'verification', revision: data.revision, request: data.request, result: verify(data.graph, data.modules, data.level) });
      return;
    }
    if (data.type === 'capture') {
      const modules = data.modules ?? {};
      const trace = typeof data.program.csv === 'string'
        ? captureCsvProgram(data.graph, modules, data.program.csv)
        : captureClockProgram(data.graph, modules, data.program);
      postMessage({ type: 'capture', revision: data.revision, request: data.request, trace });
      return;
    }
    let timing;
    if (data.type === 'load') {
      revision = data.revision;
      const modules = data.modules ?? {};
      const nextModel = compile(data.graph, modules);
      timing = { terminals: nextModel.outputDelayTicks, chips: measureChipOutputs(data.graph, modules) };
      const traces = traceSignals(data.graph, nextModel);
      labels = traces.map(trace => trace.label);
      model = nextModel;
      simulator = new Simulator(model, traces.map(trace => trace.index));
      running = data.running;
      frequency = data.frequency;
      owedEdges = 0;
      halfPhase = 0;
      lastTime = performance.now();
      unstable = running && !simulator.settle().stable;
      phaseTicks = clockHalfPeriod(model);
      nextEdge = simulator.tick + phaseTicks;
    } else if (!simulator || revision !== data.revision) return;
    else if (data.type === 'input') {
      const index = model.pins[`${data.id}.out`];
      if (running && (!model.clocks.length || simulator.tick + 1 < nextEdge)) simulator.advance(simulator.tick + 1);
      if (index >= 0) simulator.apply([{ index, value: data.value }]);
      if (running) {
        unstable = !simulator.settle(model.clocks.length ? Math.max(0, nextEdge - simulator.tick - 1) : 512).stable;
      }
    } else if (data.type === 'step') {
      running = false;
      if (model.clocks.length && simulator.tick + 1 === nextEdge) edge();
      else simulator.advance(simulator.tick + 1);
      unstable = false;
    } else if (data.type === 'running') {
      running = data.value;
      lastTime = performance.now();
      if (running) unstable = !simulator.settle(model.clocks.length ? Math.max(0, nextEdge - simulator.tick - 1) : 512).stable;
    } else if (data.type === 'frequency') {
      frequency = data.value;
      owedEdges = 0;
      lastTime = performance.now();
      return;
    }
    state(timing);
  } catch (error) {
    if (data.type === 'load') { model = undefined; simulator = undefined; }
    postMessage({ type: data.type === 'capture' ? 'capture-error' : 'error', revision: data.revision, request: data.request, message: error.message });
  }
};
