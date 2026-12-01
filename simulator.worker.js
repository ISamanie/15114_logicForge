import { compile, parts, Simulator, verify } from './engine.js';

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
    let timing;
    if (data.type === 'load') {
      revision = data.revision;
      const modules = data.modules ?? {};
      const nextModel = compile(data.graph, modules);
      timing = { terminals: nextModel.outputDelayTicks, chips: measureChipOutputs(data.graph, modules) };
      const watched = [];
      labels = [];
      for (const node of data.graph.nodes.filter(item => ['ANALYZER', 'CLOCK', 'INPUT', 'OUTPUT'].includes(item.type)).sort((a, b) => Number(b.type === 'ANALYZER') - Number(a.type === 'ANALYZER')).slice(0, 24)) {
        const pin = ['INPUT', 'CLOCK'].includes(node.type) ? 'out' : 'in0';
        watched.push(nextModel.pins[`${node.id}.${pin}`]);
        labels.push(node.label || `${node.type === 'ANALYZER' ? 'Probe' : 'Clock'} ${labels.length + 1}`);
      }
      model = nextModel;
      simulator = new Simulator(model, watched);
      running = data.running;
      frequency = data.frequency;
      owedEdges = 0;
      halfPhase = 0;
      lastTime = performance.now();
      unstable = running && !simulator.settle().stable;
      phaseTicks = Math.max(64, model.propagationDelayTicks + 4);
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
    postMessage({ type: 'error', revision: data.revision, request: data.request, message: error.message });
  }
};
