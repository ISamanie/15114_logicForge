import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { packageSelection } from '../circuits.js';
import { compile, Simulator, UNKNOWN, verify } from '../engine.js';

function circuit(components, connections) {
  return {
    nodes: components.map(([id, type]) => ({ id, type, label: id })),
    wires: connections.map(([from, to]) => ({ from, to })),
  };
}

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

test('a packaged full adder exposes all five pins and computes sum and carry', () => {
  const blueprint = JSON.parse(readFileSync(new URL('../blueprints/full-adder.json', import.meta.url), 'utf8'));
  const selected = new Set(blueprint.nodes.map(node => node.id));
  const chip = packageSelection(blueprint, selected, {});
  assert.deepEqual(chip.inputs.map(pin => pin.label), ['A', 'B', 'Cin']);
  assert.deepEqual(chip.outputs.map(pin => pin.label), ['S', 'Cout']);

  const graph = circuit(
    [...chip.inputs.map(pin => [pin.label, 'INPUT']),
      ['adder', 'custom-adder'],
      ...chip.outputs.map(pin => [pin.label, 'OUTPUT'])],
    [...chip.inputs.map(pin => [`${pin.label}.out`, `adder.${pin.id}`]),
      ...chip.outputs.map(pin => [`adder.${pin.id}`, `${pin.label}.in0`])],
  );
  const model = compile(graph, { 'custom-adder': chip });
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
});

test('the waveform worker reports rising and falling transitions at the expected ticks', { timeout: 5000 }, async t => {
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
  async function send(data) {
    const response = once(worker, 'message');
    worker.postMessage({ ...data, revision });
    const [state] = await response;
    assert.equal(state.type, 'state', state.message);
    assert.equal(state.revision, revision);
    return state;
  }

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
