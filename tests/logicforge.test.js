import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { Board } from '../board.js';
import { allowedFor, levels, packageSelection } from '../circuits.js';
import { compile, Simulator, UNKNOWN, verify } from '../engine.js';
import { prepareImport } from '../storage.js';

function circuit(components, connections) {
  return {
    nodes: components.map(([id, type]) => ({ id, type, label: id })),
    wires: connections.map(([from, to]) => ({ from, to })),
  };
}

function wireBoard(graph) {
  const board = Object.assign(Object.create(Board.prototype), {
    zoom: 1, selection: new Set(), invalidate() {},
  });
  board.setGraph(graph, {});
  return board;
}

test('named open wires survive import and move with either of their attached pins', () => {
  const graph = {
    nodes: [
      { id: 'A', type: 'INPUT', label: 'A', x: 0, y: 0 },
      { id: 'Y', type: 'OUTPUT', label: 'Y', x: 300, y: 100 },
    ],
    wires: [
      { from: 'A.out', axis: 'x', waypoints: [[105, 0]], end: [105, 55], label: 'Source stub' },
      { to: 'Y.in0', axis: 'x', waypoints: [], end: [160, 100], label: 'Sink stub' },
    ],
  };
  const imported = prepareImport({ graph }, {}).graph;
  assert.deepEqual(imported.wires, graph.wires);
  const model = compile(imported);
  assert.equal(model.diagnostics.floating, 1);
  assert.equal(new Simulator(model).read(model.outputs.Y), UNKNOWN);

  const board = wireBoard(imported);
  assert.equal(board.hit({ x: 105, y: 55 }, true).tip.index, 0);
  assert.equal(board.hit({ x: 160, y: 100 }, true).tip.index, 1);
  const moved = board.reposition(imported, new Set(['A', 'Y']), node => ({ ...node, x: node.x + 20, y: node.y + 15 }), { x: 20, y: 15 });
  assert.deepEqual(moved.wires.map(wire => wire.end), [[125, 70], [180, 115]]);
  assert.deepEqual(moved.wires[0].waypoints, [[125, 15]]);
  assert.deepEqual(moved.wires.map(wire => wire.label), ['Source stub', 'Sink stub']);
});

test('splitting a named wire carries the same signal to both sinks with zero added delay', () => {
  const graph = {
    nodes: [
      { id: 'A', type: 'INPUT', label: 'A', x: 0, y: 0 },
      { id: 'Y', type: 'OUTPUT', label: 'Y', x: 300, y: 0 },
      { id: 'Z', type: 'OUTPUT', label: 'Z', x: 300, y: 100 },
    ],
    wires: [{ from: 'A.out', to: 'Y.in0', axis: 'x', waypoints: [], label: 'Shared clock' }],
  };
  const board = wireBoard(graph);
  const point = { x: 145, y: 3 };
  const split = board.splitWire(board.hit(point, true).wire, point, 'joint');
  assert.deepEqual(split.node, { id: 'joint', type: 'JUNCTION', x: 145, y: 0 });
  assert.deepEqual(split.wires, [
    { from: 'A.out', to: 'joint.in0', axis: 'x', waypoints: [], label: 'Shared clock' },
    { from: 'joint.out', to: 'Y.in0', axis: 'x', waypoints: [] },
  ]);

  const branched = {
    nodes: [...graph.nodes, split.node],
    wires: [...split.wires, { from: 'joint.out', to: 'Z.in0', axis: 'y', waypoints: [[145, 100]] }],
  };
  const imported = prepareImport({ graph: branched }, {}).graph;
  const result = verify(imported, {}, {
    inputs: ['A'],
    outputs: ['Y', 'Z'],
    allowed: ['INPUT', 'OUTPUT'],
    vectors: [
      { in: { A: 0 }, out: { Y: 0, Z: 0 } },
      { in: { A: 1 }, out: { Y: 1, Z: 1 } },
    ],
  });
  assert.equal(result.passed, true);
  assert.equal(result.propagationDelayTicks, 0);
  assert.equal(result.gateCount, 0);
});

const delayCircuit = circuit(
  [
    ['Source', 'INPUT'],
    ['Direct', 'OUTPUT'],
    ['short', 'BUF'],
    ['Fast', 'OUTPUT'],
    ['first', 'BUF'],
    ['second', 'BUF'],
    ['Delayed', 'OUTPUT'],
    ['Midpoint', 'ANALYZER'],
  ],
  [
    ['Source.out', 'Direct.in0'],
    ['Source.out', 'short.in0'],
    ['short.out', 'Fast.in0'],
    ['Source.out', 'first.in0'],
    ['first.out', 'second.in0'],
    ['second.out', 'Delayed.in0'],
    ['first.out', 'Midpoint.in0'],
  ],
);

test('propagation delay is the longest output path and counts toward the mission budget', () => {
  const model = compile(delayCircuit);
  assert.equal(model.gateCount, 3);
  assert.equal(model.propagationDelayTicks, 2);
  assert.deepEqual({ ...model.outputDelayTicks }, { Direct: 0, Fast: 1, Delayed: 2 });

  const level = {
    inputs: ['Source'],
    outputs: ['Direct', 'Fast', 'Delayed'],
    allowed: ['INPUT', 'OUTPUT', 'BUF', 'ANALYZER'],
    vectors: [
      { in: { Source: 0 }, out: { Direct: 0, Fast: 0, Delayed: 0 } },
      { in: { Source: 1 }, out: { Direct: 1, Fast: 1, Delayed: 1 } },
    ],
  };
  const withinBudget = verify(delayCircuit, {}, { ...level, budget: 2 });
  assert.equal(withinBudget.passed, true);
  assert.equal(withinBudget.overBudget, false);

  const overBudget = verify(delayCircuit, {}, { ...level, budget: 1 });
  assert.equal(overBudget.passedCount, 2);
  assert.equal(overBudget.passed, false);
  assert.equal(overBudget.overBudget, true);
});

test('feedback and an unwired terminal leave independent output timing available', () => {
  const graph = circuit(
    [
      ['A', 'INPUT'],
      ['Direct', 'OUTPUT'],
      ['loop', 'NOT'],
      ['State', 'OUTPUT'],
      ['Open', 'OUTPUT'],
    ],
    [
      ['A.out', 'Direct.in0'],
      ['loop.out', 'loop.in0'],
      ['loop.out', 'State.in0'],
    ],
  );
  const model = compile(graph);
  assert.equal(model.diagnostics.feedback, true);
  assert.deepEqual({ ...model.outputDelayTicks }, { Direct: 0, State: null, Open: null });
});

test('a switching input reaches outputs after zero, one, or two simulated ticks', () => {
  const model = compile(delayCircuit);
  const simulator = new Simulator(model);
  assert.deepEqual(simulator.settle(), { stable: true, elapsed: 2 });
  simulator.advance(10);
  simulator.setInputs({ Source: 1 });

  const outputNames = ['Direct', 'Fast', 'Delayed'];
  const expected = [
    [10, [1, 0, 0]],
    [11, [1, 1, 0]],
    [12, [1, 1, 1]],
  ];
  for (const [tick, values] of expected) {
    simulator.advance(tick);
    assert.deepEqual(outputNames.map(name => simulator.read(model.outputs[name])), values, `tick ${tick}`);
  }
});

test('built-in logic blocks match their truth tables', () => {
  // Expected outputs are listed in input order 00, 01, 10, 11.
  const expected = {
    NAND: [1, 1, 1, 0],
    NOR: [1, 0, 0, 0],
    AND: [0, 0, 0, 1],
    OR: [0, 1, 1, 1],
    XOR: [0, 1, 1, 0],
    XNOR: [1, 0, 0, 1],
    NOT: [1, 1, 0, 0],
    BUF: [0, 0, 1, 1],
  };
  const gates = Object.keys(expected);
  const graph = circuit(
    [['A', 'INPUT'], ['B', 'INPUT'], ...gates.flatMap(type => [
      [`gate-${type}`, type],
      [type, 'OUTPUT'],
    ])],
    gates.flatMap(type => {
      const connections = [
        ['A.out', `gate-${type}.in0`],
        [`gate-${type}.out`, `${type}.in0`],
      ];
      if (type !== 'NOT' && type !== 'BUF') connections.push(['B.out', `gate-${type}.in1`]);
      return connections;
    }),
  );
  const model = compile(graph);
  const simulator = new Simulator(model);
  const inputs = [[0, 0], [0, 1], [1, 0], [1, 1]];
  for (const [row, [A, B]] of inputs.entries()) {
    simulator.setInputs({ A, B });
    assert.equal(simulator.settle().stable, true);
    for (const type of gates) {
      assert.equal(simulator.read(model.outputs[type]), expected[type][row], `${type} with A=${A}, B=${B}`);
    }
  }
});

test('a packaged full adder preserves its pins, output values, and per-pin delays', { timeout: 5000 }, async t => {
  const blueprint = JSON.parse(readFileSync(new URL('../blueprints/full-adder.json', import.meta.url), 'utf8'));
  const selected = new Set(blueprint.nodes.map(node => node.id));
  const chip = packageSelection(blueprint, selected, {});
  assert.deepEqual(chip.inputs.map(pin => pin.label), ['A', 'B', 'Cin']);
  assert.deepEqual(chip.outputs.map(pin => pin.label), ['S', 'Cout']);

  const graph = circuit(
    [...chip.inputs.map(pin => [pin.label, 'INPUT']),
      ['upstream', 'BUF'],
      ['adder', 'custom-adder'],
      ...chip.outputs.map(pin => [pin.label, 'OUTPUT'])],
    [['A.out', 'upstream.in0'],
      ...chip.inputs.map(pin => [pin.label === 'A' ? 'upstream.out' : `${pin.label}.out`, `adder.${pin.id}`]),
      ...chip.outputs.map(pin => [`adder.${pin.id}`, `${pin.label}.in0`])],
  );
  const modules = { 'custom-adder': chip };
  const model = compile(graph, modules);
  const simulator = new Simulator(model);
  for (let row = 0; row < 8; row++) {
    const A = (row >> 2) & 1;
    const B = (row >> 1) & 1;
    const Cin = row & 1;
    const total = A + B + Cin;
    simulator.setInputs({ A, B, Cin });
    assert.equal(simulator.settle().stable, true);
    assert.equal(simulator.read(model.outputs.S), total % 2, `sum for ${A}+${B}+${Cin}`);
    assert.equal(simulator.read(model.outputs.Cout), Math.floor(total / 2), `carry for ${A}+${B}+${Cin}`);
  }

  const mission = levels.find(level => level.id === 'full-adder');
  const result = verify(graph, modules, allowedFor(mission, {}, modules));
  assert.equal(result.passed, true);
  assert.equal(result.passedCount, 8);
  assert.equal(result.propagationDelayTicks, 4);

  const send = connectToSimulator(t);
  const state = await send({ type: 'load', graph, modules, running: true, frequency: 1 });
  const [sum, carry] = chip.outputs;
  assert.deepEqual(state.timing, {
    terminals: { S: 3, Cout: 4 },
    chips: { 'custom-adder': { [sum.id]: 2, [carry.id]: 3 } },
  });
});

function connectToSimulator(t) {
  // Adapt browser worker messaging to Node so the test can run without a browser.
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    globalThis.self = globalThis;
    globalThis.postMessage = message => parentPort.postMessage(message);
    import(workerData).then(() => {
      parentPort.on('message', data => self.onmessage({ data }));
    });
  `, { eval: true, workerData: new URL('../simulator.worker.js', import.meta.url).href });
  t.after(() => worker.terminate());

  const revision = 42;
  return async (data, expectedType = 'state') => {
    const response = once(worker, 'message');
    worker.postMessage({ ...data, revision });
    const [state] = await response;
    assert.equal(state.type, expectedType, state.message);
    assert.equal(state.revision, revision);
    return state;
  };
}

test('clock capture alternates edges and applies input changes on their exact ticks', { timeout: 5000 }, async t => {
  const graph = circuit(
    [['CLK', 'CLOCK'], ['D', 'INPUT'], ['and', 'AND'], ['Q', 'OUTPUT']],
    [['D.out', 'and.in0'], ['CLK.out', 'and.in1'], ['and.out', 'Q.in0']],
  );
  const send = connectToSimulator(t);
  const initial = await send({ type: 'load', graph, modules: {}, running: false, frequency: 1 });
  const program = { clock: '', cycles: 2, rows: { 0: { D: 1 }, 2: { D: 0 }, 3: { D: 1 }, 4: { D: 0 } } };
  const { trace } = await send({ type: 'capture', graph, modules: {}, program }, 'capture');
  assert.deepEqual(trace.labels, ['CLK', 'D', 'Q']);
  assert.equal(trace.halfPeriod, 64);
  assert.deepEqual(trace.history, [
    { tick: 0, values: [0, 1, UNKNOWN] },
    { tick: 1, values: [0, 1, 0] },
    { tick: 64, values: [1, 1, 0] },
    { tick: 65, values: [1, 1, 1] },
    { tick: 128, values: [0, 0, 1] },
    { tick: 129, values: [0, 0, 0] },
    { tick: 192, values: [1, 1, 0] },
    { tick: 193, values: [1, 1, 1] },
    { tick: 256, values: [0, 0, 1] },
    { tick: 257, values: [0, 0, 0] },
  ]);
  const live = await send({ type: 'step' });
  assert.equal(live.tick, initial.tick + 1);
  assert.equal(live.pins['D.out'], 0);
  assert.equal(live.pins['CLK.out'], 0);

  const reference = await send({
    type: 'capture', graph: delayCircuit, modules: {}, program: { clock: '', cycles: 1, rows: {} },
  }, 'capture');
  assert.equal(reference.trace.referenceClock, true);
  assert.equal(reference.trace.labels[0], 'Reference clock');
  assert.deepEqual(reference.trace.history.slice(-2).map(sample => [sample.tick, sample.values[0]]), [[64, 1], [128, 0]]);
});

test('a clocked input switch drives the flip-flop blueprint through programmed cycles', { timeout: 5000 }, async t => {
  const graph = JSON.parse(readFileSync(new URL('../blueprints/dff.json', import.meta.url), 'utf8'));
  const dataId = graph.inputs.find(pin => pin.label === 'D').id;
  const clockId = graph.inputs.find(pin => pin.label === 'CLK').id;
  const send = connectToSimulator(t);
  const program = {
    clock: clockId,
    cycles: 3,
    rows: { 0: { [dataId]: 1 }, 2: { [dataId]: 0 }, 4: { [dataId]: 1 } },
  };
  const { trace } = await send({ type: 'capture', graph, modules: {}, program }, 'capture');
  assert.deepEqual(trace.labels, ['CLK', 'D', 'Q']);
  const atHalfCycle = edge => trace.history.findLast(sample => sample.tick < (edge + 1) * trace.halfPeriod).values;
  assert.deepEqual([1, 2, 3, 4, 5].map(atHalfCycle), [
    [1, 1, 1],
    [0, 0, 1],
    [1, 0, 0],
    [0, 1, 0],
    [1, 1, 1],
  ]);
});

test('the waveform worker reports rising and falling transitions at the expected ticks', { timeout: 5000 }, async t => {
  const send = connectToSimulator(t);
  const initial = await send({ type: 'load', graph: delayCircuit, modules: {}, running: true, frequency: 1 });
  assert.deepEqual(initial.labels, ['Midpoint', 'Source', 'Direct', 'Fast', 'Delayed']);
  assert.deepEqual(initial.history, [
    { tick: 0, values: [UNKNOWN, 0, 0, UNKNOWN, UNKNOWN] },
    { tick: 1, values: [0, 0, 0, 0, UNKNOWN] },
    { tick: 2, values: [0, 0, 0, 0, 0] },
  ]);

  const rising = await send({ type: 'input', id: 'Source', value: 1 });
  assert.deepEqual(rising.history, [...initial.history,
    { tick: 3, values: [0, 1, 1, 0, 0] },
    { tick: 4, values: [1, 1, 1, 1, 0] },
    { tick: 5, values: [1, 1, 1, 1, 1] },
  ]);

  const falling = await send({ type: 'input', id: 'Source', value: 0 });
  assert.deepEqual(falling.history, [...rising.history,
    { tick: 6, values: [1, 0, 0, 1, 1] },
    { tick: 7, values: [0, 0, 0, 0, 1] },
    { tick: 8, values: [0, 0, 0, 0, 0] },
  ]);

  const idle = await send({ type: 'step' });
  assert.equal(idle.tick, 9);
  assert.deepEqual(idle.history, falling.history);
});
