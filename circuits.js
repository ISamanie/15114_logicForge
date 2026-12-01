import { compile, part, ports, splitEndpoint } from './engine.js';

export const bits = (prefix, count) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);
const word = (prefix, count, value) => Object.fromEntries(bits(prefix, count).map((name, i) => [name, (value >> i) & 1]));
const number = (values, prefix, count) => bits(prefix, count).reduce((sum, name, i) => sum + (values[name] << i), 0);

class Builder {
  constructor(inputs) {
    this.nodes = [];
    this.wires = [];
    this.sources = Object.fromEntries(inputs.map(label => [label, this.add('INPUT', 0, label)]));
  }

  add(type, rank, label) {
    const id = `n${this.nodes.length + 1}`;
    this.nodes.push({ id, type, rank, ...(label ? { label } : {}) });
    return `${id}.out`;
  }

  link(from, to, pin) { this.wires.push({ from, to: `${to.split('.')[0]}.${pin}`, waypoints: [] }); }

  gate(type, ...inputs) {
    const rank = 1 + Math.max(0, ...inputs.map(input => this.nodes[Number(input.split('.')[0].slice(1)) - 1].rank));
    const output = this.add(type, rank);
    inputs.forEach((input, index) => this.link(input, output, `in${index}`));
    return output;
  }

  mux(a, b, select) {
    return this.gate('OR', this.gate('AND', a, this.gate('NOT', select)), this.gate('AND', b, select));
  }

  latch(set, reset) {
    const rank = 1 + Math.max(...[set, reset].map(input => this.nodes[Number(input.split('.')[0].slice(1)) - 1].rank));
    const q = this.add('NOR', rank);
    const nq = this.add('NOR', rank);
    this.link(reset, q, 'in0');
    this.link(nq, q, 'in1');
    this.link(set, nq, 'in0');
    this.link(q, nq, 'in1');
    return [q, nq];
  }

  clockPhases(clock) {
    const delayed = this.gate('BUF', this.gate('BUF', clock));
    return [this.gate('NOR', clock, delayed), this.gate('AND', clock, delayed)];
  }

  flipFlop(data, [master, slave]) {
    const gateLatch = (d, enable) => this.latch(this.gate('AND', d, enable), this.gate('AND', this.gate('NOT', d), enable))[0];
    return gateLatch(gateLatch(data, master), slave);
  }

  feedbackRegister(count, phases, compute) {
    const sockets = Array.from({ length: count }, () => this.add('BUF', 3));
    const q = sockets.map(socket => this.flipFlop(socket, phases));
    compute(q).forEach((source, i) => this.link(source, sockets[i], 'in0'));
    return q;
  }

  finish(signals, moduleId, name, category, tags, summary) {
    const outputRank = Math.max(0, ...this.nodes.map(node => node.rank)) + 1;
    for (const [label, signal] of Object.entries(signals)) this.link(signal, this.add('OUTPUT', outputRank, label), 'in0');
    const columns = Map.groupBy(this.nodes, node => node.rank);
    const nodes = this.nodes.map(({ rank, ...node }) => {
      const column = columns.get(rank);
      const spacing = column.length > 12 ? 87 : 100;
      return { ...node, x: (rank - outputRank / 2) * 207, y: (column.indexOf(this.nodes[Number(node.id.slice(1)) - 1]) - (column.length - 1) / 2) * spacing };
    });
    const graph = { nodes, wires: this.wires };
    const analysis = compile(graph);
    return {
      moduleId, name, category, tags, summary, ...ports(graph), ...graph,
      metrics: { gateCount: analysis.gateCount, propagationDelayTicks: analysis.diagnostics.feedback ? null : analysis.propagationDelayTicks },
    };
  }
}

function add(builder, a, b, carry, architecture = 'ripple') {
  const combine = (high, low) => [
    builder.gate('OR', high[0], builder.gate('AND', high[1], low[0])),
    builder.gate('AND', high[1], low[1]),
  ];
  const p = a.map((signal, i) => builder.gate('XOR', signal, b[i]));
  const g = a.map((signal, i) => builder.gate('AND', signal, b[i]));
  let prefixes = g.map((generate, i) => [generate, p[i]]);
  if (carry) prefixes[0] = [builder.gate('OR', g[0], builder.gate('AND', p[0], carry)), p[0]];
  if (architecture === 'kogge-stone') {
    for (let span = 1; span < p.length; span *= 2) {
      prefixes = prefixes.map((item, i, prior) => i < span ? item : combine(item, prior[i - span]));
    }
  } else if (architecture === 'brent-kung') {
    for (let span = 1; span < p.length; span *= 2) {
      for (let i = 2 * span - 1; i < p.length; i += 2 * span) prefixes[i] = combine(prefixes[i], prefixes[i - span]);
    }
    for (let span = 2 ** (Math.ceil(Math.log2(p.length)) - 2); span >= 1; span /= 2) {
      for (let i = 3 * span - 1; i < p.length; i += 2 * span) prefixes[i] = combine(prefixes[i], prefixes[i - span]);
    }
  } else if (architecture === 'lookahead') {
    prefixes = g.map((_, i) => {
      const terms = g.slice(0, i + 1).map((generate, j) => p.slice(j + 1, i + 1).reduce((term, prop) => builder.gate('AND', term, prop), generate));
      if (carry) terms.unshift(p.slice(0, i + 1).reduce((term, prop) => builder.gate('AND', term, prop), carry));
      const reduce = values => {
        if (values.length === 1) return values[0];
        const midpoint = Math.ceil(values.length / 2);
        return builder.gate('OR', reduce(values.slice(0, midpoint)), reduce(values.slice(midpoint)));
      };
      return [reduce(terms), p[i]];
    });
  } else {
    let rippleCarry;
    prefixes = prefixes.map(([generate, prop], i) => {
      rippleCarry = i ? builder.gate('OR', generate, builder.gate('AND', prop, rippleCarry)) : generate;
      return [rippleCarry, prop];
    });
  }
  const sum = p.map((propagate, i) => {
    const input = i ? prefixes[i - 1][0] : carry;
    return input ? builder.gate('XOR', propagate, input) : propagate;
  });
  return [...sum, prefixes.at(-1)[0]];
}

const mapped = (prefix, signals) => Object.fromEntries(signals.map((signal, i) => [`${prefix}${i}`, signal]));
const operand = (b, prefix, width) => bits(prefix, width).map(pin => b.sources[pin]);
const selectWord = (b, left, right, select) => left.map((signal, i) => b.mux(signal, right[i], select));
const muxInputs = count => [...bits('I', count), ...bits('S', Math.log2(count))];
const arithmeticInputs = width => [...bits('A', width), ...bits('B', width)];
const adderOutputs = width => [...bits('S', width), 'Cout'];

function makeMux(count) {
  const builder = new Builder(muxInputs(count));
  let bank = operand(builder, 'I', count);
  for (let level = 0; bank.length > 1; level++) {
    bank = bank.flatMap((_, i) => i % 2 ? [] : [builder.mux(bank[i], bank[i + 1], builder.sources[`S${level}`])]);
  }
  return builder.finish({ Y: bank[0] }, `mux${count}`, `${count}:1 Multiplexer`, 'Data routing', ['MUX', 'selector', 'routing'], 'Select one data input using a binary address.');
}

function makeAdder(architecture, name, summary) {
  const builder = new Builder(arithmeticInputs(4));
  const sum = add(builder, operand(builder, 'A', 4), operand(builder, 'B', 4), null, architecture);
  return builder.finish({ ...mapped('S', sum.slice(0, 4)), Cout: sum[4] }, architecture, name, 'Adders', ['4-bit', 'carry', architecture], summary);
}

function makeMultiplier(booth) {
  const builder = new Builder(arithmeticInputs(4));
  const zero = builder.add('CONST0', 0);
  const a = operand(builder, 'A', 4);
  const b = operand(builder, 'B', 4);
  const columns = Array.from({ length: 8 }, () => []);
  let result;
  if (booth) {
    result = Array(8).fill(zero);
    for (let i = 0; i < 4; i++) {
      const previous = b[i - 1] || zero;
      const nonzero = builder.gate('XOR', b[i], previous);
      const negative = builder.gate('AND', b[i], builder.gate('NOT', previous));
      const partial = Array.from({ length: 8 }, (_, j) => {
        if (j < i) return zero;
        const extended = a[Math.min(j - i, 3)];
        return builder.gate('XOR', builder.gate('AND', extended, nonzero), negative);
      });
      const correction = Array(8).fill(zero);
      correction[i] = negative;
      const encoded = add(builder, partial, correction).slice(0, 8);
      result = add(builder, result, encoded).slice(0, 8);
    }
  } else {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) columns[i + j].push(builder.gate('AND', a[i], b[j]));
    result = columns.map((column, i) => {
      while (column.length > 1) {
        const left = column.shift();
        const right = column.shift();
        const carry = column.shift();
        const propagate = builder.gate('XOR', left, right);
        const generate = builder.gate('AND', left, right);
        column.push(carry ? builder.gate('XOR', propagate, carry) : propagate);
        if (i < 7) columns[i + 1].push(carry ? builder.gate('OR', generate, builder.gate('AND', propagate, carry)) : generate);
      }
      return column[0] || zero;
    });
  }
  return builder.finish(mapped('P', result), booth ? 'booth' : 'multiplier', booth ? '4-Bit Booth Multiplier' : '4-Bit Array Multiplier', 'Arithmetic', ['4-bit', 'multiply', booth ? 'signed' : 'unsigned'], booth ? 'Signed two’s-complement multiplication using radix-2 Booth recoding.' : 'Reduce rows of partial products into a full eight-bit product.');
}

function increment(b, current, enable, reset) {
  let carry = enable;
  const active = b.gate('NOT', reset);
  return current.map(q => {
    const next = b.gate('AND', active, b.gate('XOR', q, carry));
    carry = b.gate('AND', q, carry);
    return next;
  });
}

function aluSignals(b, left, right, op0, op1) {
  const sum = add(b, left, right).slice(0, left.length);
  const xor = left.map((signal, i) => b.gate('XOR', signal, right[i]));
  return selectWord(b, selectWord(b, right, sum, op0), selectWord(b, xor, left, op0), op1);
}

export function makeBlueprints() {
  const catalog = [];
  let b = new Builder(['A', 'B']);
  catalog.push(b.finish({ S: b.gate('XOR', b.sources.A, b.sources.B), C: b.gate('AND', b.sources.A, b.sources.B) }, 'half-adder', 'Half Adder', 'Adders', ['1-bit', 'sum', 'carry'], 'Add two bits and expose the sum and carry separately.'));
  b = new Builder(['A', 'B', 'Cin']);
  const [sum, carry] = add(b, [b.sources.A], [b.sources.B], b.sources.Cin);
  catalog.push(b.finish({ S: sum, Cout: carry }, 'full-adder', 'Full Adder', 'Adders', ['1-bit', 'sum', 'carry'], 'Add two bits and an incoming carry.'));
  catalog.push(makeAdder('ripple', '4-Bit Ripple-Carry Adder', 'Pass the carry forward through each bit position.'));
  catalog.push(makeAdder('lookahead', '4-Bit Carry-Lookahead Adder', 'Expand the carry equations so groups can compute in parallel.'));
  catalog.push(makeAdder('kogge-stone', '4-Bit Kogge–Stone Adder', 'Compute carries in a dense parallel-prefix network.'));
  catalog.push(makeAdder('brent-kung', '4-Bit Brent–Kung Adder', 'Use a sparse prefix tree to reduce the number of carry cells.'));
  catalog.push(...[2, 4, 8].map(makeMux));
  b = new Builder(['D', 'S']);
  catalog.push(b.finish({ Y0: b.gate('AND', b.sources.D, b.gate('NOT', b.sources.S)), Y1: b.gate('AND', b.sources.D, b.sources.S) }, 'demux', '1:2 Demultiplexer', 'Data routing', ['DEMUX', 'routing'], 'Steer one data bit onto either of two outputs.'));
  b = new Builder(bits('I', 4));
  const [i0, i1, i2, i3] = operand(b, 'I', 4);
  catalog.push(b.finish({ Y0: b.gate('OR', i3, b.gate('AND', i1, b.gate('NOT', i2))), Y1: b.gate('OR', i2, i3), Valid: b.gate('OR', b.gate('OR', i0, i1), b.gate('OR', i2, i3)) }, 'encoder', '4:2 Priority Encoder', 'Data routing', ['encoder', 'priority'], 'Encode the highest asserted input and flag when any input is active.'));
  b = new Builder(['A0', 'A1']);
  const [a0, a1] = operand(b, 'A', 2);
  const low = b.gate('NOT', a0);
  const high = b.gate('NOT', a1);
  catalog.push(b.finish(mapped('Y', [b.gate('AND', low, high), b.gate('AND', a0, high), b.gate('AND', low, a1), b.gate('AND', a0, a1)]), 'decoder', '2:4 Decoder', 'Data routing', ['decoder', 'one-hot'], 'Translate a two-bit address into one active output.'));
  catalog.push(makeMultiplier(false), makeMultiplier(true));
  b = new Builder(arithmeticInputs(4));
  let equal = b.add('CONST1', 0);
  let greater = b.add('CONST0', 0);
  for (let i = 0; i < 4; i++) {
    const left = b.sources[`A${i}`];
    const right = b.sources[`B${i}`];
    const same = b.gate('XNOR', left, right);
    greater = b.gate('OR', b.gate('AND', left, b.gate('NOT', right)), b.gate('AND', same, greater));
    equal = b.gate('AND', equal, same);
  }
  catalog.push(b.finish({ EQ: equal, GT: greater, LT: b.gate('NOR', equal, greater) }, 'comparator', '4-Bit Comparator', 'Arithmetic', ['compare', 'magnitude'], 'Compare unsigned words with equal, greater-than, and less-than outputs.'));
  b = new Builder([...arithmeticInputs(4), 'Op0', 'Op1']);
  const alu = aluSignals(b, operand(b, 'A', 4), operand(b, 'B', 4), b.sources.Op0, b.sources.Op1);
  catalog.push(b.finish(mapped('Y', alu), 'alu', '4-Bit ALU', 'Arithmetic', ['ALU', 'add', 'XOR'], 'Opcodes 00 load B, 01 add, 10 XOR, and 11 pass A.'));
  b = new Builder(['S', 'R']);
  const [q, nq] = b.latch(b.sources.S, b.sources.R);
  catalog.push(b.finish({ Q: q, NQ: nq }, 'sr-latch', 'SR Latch', 'Sequential', ['NOR', 'latch', 'memory'], 'Cross-coupled NOR gates store one bit until set or reset.'));
  b = new Builder(['D', 'CLK']);
  catalog.push(b.finish({ Q: b.flipFlop(b.sources.D, b.clockPhases(b.sources.CLK)) }, 'dff', 'D Flip-Flop', 'Sequential', ['edge', 'storage', 'clock'], 'A master–slave circuit captures data on the rising edge.'));
  b = new Builder([...bits('D', 4), 'CLK']);
  let phases = b.clockPhases(b.sources.CLK);
  catalog.push(b.finish(mapped('Q', operand(b, 'D', 4).map(data => b.flipFlop(data, phases))), 'register', '4-Bit Register', 'Sequential', ['register', 'memory', 'parallel'], 'Capture four data bits simultaneously on a rising edge.'));
  b = new Builder(['D', 'CLK']);
  phases = b.clockPhases(b.sources.CLK);
  let data = b.sources.D;
  const shift = Array.from({ length: 4 }, () => { data = b.flipFlop(data, phases); return data; });
  catalog.push(b.finish(mapped('Q', shift), 'shift-register', '4-Bit Shift Register', 'Sequential', ['shift', 'serial', 'register'], 'Shift an incoming bit through four edge-triggered storage cells.'));
  b = new Builder(['En', 'Rst', 'CLK']);
  phases = b.clockPhases(b.sources.CLK);
  const count = b.feedbackRegister(4, phases, current => increment(b, current, b.sources.En, b.sources.Rst));
  catalog.push(b.finish(mapped('Q', count), 'counter', '4-Bit Program Counter', 'Sequential', ['counter', 'program counter', 'wrap'], 'Reset or increment a four-bit address on the rising clock edge.'));
  b = new Builder([...bits('D', 4), 'Op0', 'Op1', 'Rst', 'CLK']);
  phases = b.clockPhases(b.sources.CLK);
  const active = b.gate('NOT', b.sources.Rst);
  const write = b.gate('OR', b.sources.Rst, b.gate('NAND', b.sources.Op0, b.sources.Op1));
  const accumulator = b.feedbackRegister(4, phases, current => {
    const calculated = aluSignals(b, current, operand(b, 'D', 4), b.sources.Op0, b.sources.Op1);
    const next = calculated.map(signal => b.gate('AND', signal, active));
    return selectWord(b, current, next, write);
  });
  const pc = b.feedbackRegister(4, phases, current => increment(b, current, active, b.sources.Rst));
  const isZero = b.gate('NOR', b.gate('OR', accumulator[0], accumulator[1]), b.gate('OR', accumulator[2], accumulator[3]));
  catalog.push(b.finish({ ...mapped('A', accumulator), ...mapped('PC', pc), Z: isZero }, 'cpu', '4-Bit Microprocessor', 'Sequential', ['CPU', 'ALU', 'program counter'], 'An accumulator CPU with external instruction/data inputs, reset, a program counter, and a zero flag.'));
  return catalog;
}

function truth(inputs, compute) {
  return Array.from({ length: 2 ** inputs.length }, (_, row) => {
    const values = Object.fromEntries(inputs.map((pin, i) => [pin, (row >> (inputs.length - i - 1)) & 1]));
    return { in: values, out: compute(values) };
  });
}

const foundation = ['INPUT', 'OUTPUT', 'NAND', 'NOR'];
const combinational = [...foundation, 'NOT', 'AND', 'OR'];
const arithmetic = [...combinational, 'XOR', 'XNOR', 'BUF', 'CONST0', 'CONST1'];
const sequential = [...arithmetic, 'CLOCK'];
const base = (id, tier, title, inputs, outputs, summary, hints, allowed, vectors, extra = {}) => ({ id, tier, title, inputs, outputs, summary, hints, allowed, vectors, ...extra });
const basic = (id, tier, title, inputs, outputs, summary, hints, allowed, compute, extra) => base(id, tier, title, inputs, outputs, summary, hints, allowed, truth(inputs, compute), extra);

function clockTests(actions, expected, idle = {}) {
  return actions.flatMap(([values, label], index) => {
    const pins = { ...idle, ...values };
    const out = expected(pins, index);
    return [{ in: { ...pins, CLK: 0 }, label: 'Set up' }, { in: { ...pins, CLK: 1 }, out, label }];
  });
}

function dffTests(width) {
  return [0, (2 ** width) - 1, 2, 5].flatMap((value, i) => {
    const bitsIn = word('D', width, value);
    const bitsOut = word('Q', width, value);
    return [
      { in: { ...bitsIn, CLK: 0 }, label: 'Set up' },
      { in: { ...bitsIn, CLK: 1 }, out: width === 1 ? { Q: value & 1 } : bitsOut, label: `Capture ${value % (2 ** width)}` },
      { in: { ...word('D', width, ~value), CLK: 1 }, out: width === 1 ? { Q: value & 1 } : bitsOut, label: 'Hold high' },
      { in: { ...word('D', width, ~value), CLK: 0 }, out: width === 1 ? { Q: value & 1 } : bitsOut, label: i ? 'Hold low' : 'Falling edge' },
    ];
  }).map(vector => {
    if (width === 1) { vector.in.D = vector.in.D0; delete vector.in.D0; }
    return vector;
  });
}

let counterState = 0;
const counterActions = [[{ Rst: 1, En: 0 }, 'Reset'], [{ Rst: 0, En: 0 }, 'Hold'], ...Array.from({ length: 17 }, (_, i) => [{ Rst: 0, En: 1 }, i === 15 ? 'Wrap to 0' : `Count ${i + 1}`])];
const counterTests = clockTests(counterActions, ({ Rst, En }) => {
  counterState = Rst ? 0 : (counterState + En) & 15;
  return word('Q', 4, counterState);
});

let cpuState = 0;
let address = 0;
const cpuActions = [[0, 0, 1, 'Reset'], [0, 7, 0, 'Load 7'], [1, 10, 0, 'Add 10'], [2, 1, 0, 'XOR 1'], [3, 15, 0, 'Hold'], [0, 15, 0, 'Load 15'], [1, 1, 0, 'Arithmetic wrap'], ...Array.from({ length: 11 }, () => [3, 0, 0, 'Advance PC'])];
const cpuTests = clockTests(cpuActions.map(([op, data, reset, label]) => [{ ...word('D', 4, data), Op0: op & 1, Op1: op >> 1, Rst: reset }, label]), values => {
  const d = number(values, 'D', 4);
  const op = values.Op0 + 2 * values.Op1;
  cpuState = values.Rst ? 0 : [d, (cpuState + d) & 15, cpuState ^ d, cpuState][op];
  address = values.Rst ? 0 : (address + 1) & 15;
  return { ...word('A', 4, cpuState), ...word('PC', 4, address), Z: Number(cpuState === 0) };
});

const adderTruth = values => {
  const sum = number(values, 'A', 4) + number(values, 'B', 4);
  return { ...word('S', 4, sum), Cout: sum >> 4 };
};

export const tiers = ['Universal gates', 'Combinational logic', 'Arithmetic circuits', 'Sequential logic', 'Microprocessor'];
export const levels = [
  basic('not', 1, 'Build a NOT gate', ['A'], ['Y'], 'Use a universal gate to invert a single input. When A is HIGH, Y should be LOW, and vice versa.', ['A NAND gate only outputs 0 when both of its inputs are 1.', 'Try connecting the same switch to both inputs of the NAND gate.', 'Connect A to the open lower NAND input, then run the tests.'], foundation, ({ A }) => ({ Y: 1 - A })),
  basic('and', 1, 'Build an AND gate', ['A', 'B'], ['Y'], 'Make Y HIGH only when both input switches are HIGH.', ['AND is the complement of NAND.', 'Use a NAND gate as an inverter by tying both inputs together.', 'Feed A and B into one NAND and invert its output with a second NAND.'], foundation, ({ A, B }) => ({ Y: A & B })),
  basic('or', 1, 'Build an OR gate', ['A', 'B'], ['Y'], 'Make Y HIGH when either input is HIGH.', ['OR is the complement of NOR.', 'Tying a NOR gate’s inputs together makes an inverter.', 'Feed A and B into NOR and invert its output with a second NOR.'], foundation, ({ A, B }) => ({ Y: A | B })),
  basic('xor', 2, 'Build an XOR gate', ['A', 'B'], ['Y'], 'Detect when exactly one of the two switches is HIGH.', ['XOR is HIGH when its inputs differ.', 'Treat A AND NOT B and NOT A AND B as separate cases.', 'OR the outputs of those two cases.'], combinational, ({ A, B }) => ({ Y: A ^ B })),
  basic('xnor', 2, 'Build an XNOR gate', ['A', 'B'], ['Y'], 'Detect when the two input bits match.', ['Think of XNOR as an equality check.', 'XOR detects a difference.', 'Invert your earned XOR module’s output.'], combinational, ({ A, B }) => ({ Y: 1 ^ A ^ B })),
  ...[2, 4].map(count => basic(`mux${count}`, 2, `Build a ${count}:1 multiplexer`, muxInputs(count), ['Y'], 'Route a data input to Y using the binary select pins. S0 is the least significant select bit.', ['Each select value chooses one input.', 'Use the low select bit to choose between adjacent inputs.', count === 2 ? 'OR the terms I0 AND NOT S0 and I1 AND S0.' : 'Use two 2:1 muxes with S0, then a third mux with S1.'], combinational, values => ({ Y: values[`I${number(values, 'S', Math.log2(count))}`] }))),
  basic('half-adder', 2, 'Build a half adder', ['A', 'B'], ['S', 'C'], 'Add two one-bit numbers and return the sum bit S and carry bit C.', ['01 and 10 both produce a sum of 1.', '11 is the only input that generates a carry.', 'Use XOR for S and AND for C.'], [...combinational, 'XOR'], ({ A, B }) => ({ S: A ^ B, C: A & B })),
  basic('full-adder', 3, 'Build a full adder', ['A', 'B', 'Cin'], ['S', 'Cout'], 'Add A, B, and the incoming carry. Output one sum bit and a carry to the next stage.', ['A half adder adds two of the three inputs.', 'Add Cin to the first sum with a second half adder.', 'OR the two carry outputs.'], arithmetic, ({ A, B, Cin }) => ({ S: (A + B + Cin) & 1, Cout: (A + B + Cin) >> 1 })),
  basic('ripple', 3, 'Build a ripple-carry adder', arithmeticInputs(4), adderOutputs(4), 'Add two four-bit unsigned words. Route each stage’s carry to the next higher bit.', ['Start with a half adder at bit 0.', 'Use your full adder module for the next three bits.', 'The carry out of bit 3 becomes Cout.'], arithmetic, adderTruth),
  basic('prefix', 3, 'Build a parallel-prefix adder', arithmeticInputs(4), adderOutputs(4), 'Add two four-bit words within six gate ticks using a Brent–Kung or Kogge–Stone carry network.', ['Compute generate G = A AND B and propagate P = A XOR B for each bit.', 'Merge a lower-bit group with the higher-bit group next to it. The merged generate signal G = Ghigh OR (Phigh AND Glow) means the high group makes its own carry or passes a carry from the low group. The merged propagate signal P = Phigh AND Plow means both groups can pass an incoming carry. Feed the merged G and P into the next prefix stage. For any group that starts at bit 0, G is the carry into the next sum bit, or Cout if it covers all four bits.', 'Compute carry groups in parallel. Each sum bit is its propagate bit XOR the previous carry.'], arithmetic, adderTruth, { budget: 6 }),
  basic('multiplier', 3, 'Build an array multiplier', arithmeticInputs(4), bits('P', 8), 'Multiply two unsigned four-bit words. P0 is the least significant bit of the eight-bit product.', ['An AND gate computes each one-bit partial product.', 'A partial product Aᵢ AND Bⱼ belongs in bit column i + j.', 'Use half and full adders to reduce each column. Send its carry to the next column.'], arithmetic, values => word('P', 8, number(values, 'A', 4) * number(values, 'B', 4))),
  base('sr-latch', 4, 'Build an SR latch', ['S', 'R'], ['Q', 'NQ'], 'Store a bit with set and reset. When both inputs are LOW, retain the previous state.', ['Feedback is intentional in memory circuits.', 'Use two NOR gates and cross-connect the outputs to the other gate’s input.', 'R controls the gate that outputs Q. S controls the gate that outputs NQ.'], sequential, [[0, 1, 0, 'Reset'], [0, 0, 0, 'Hold 0'], [1, 0, 1, 'Set'], [0, 0, 1, 'Hold 1'], [0, 1, 0, 'Reset again']].map(([S, R, Q, label]) => ({ in: { S, R }, out: { Q, NQ: 1 - Q }, label })), { sequential: true }),
  base('dff', 4, 'Build a D flip-flop', ['D', 'CLK'], ['Q'], 'Capture D on a rising CLK edge. Changes to D between edges must leave Q unchanged.', ['Build two gated latches in series.', 'The master accepts D while CLK is LOW. The slave copies the master while CLK is HIGH.', 'Delay the opening of each latch by gating the clock with a copy delayed through two buffers.'], sequential, dffTests(1), { sequential: true }),
  base('register', 4, 'Build a 4-bit register', [...bits('D', 4), 'CLK'], bits('Q', 4), 'Capture a four-bit word on a rising edge and retain it until the next edge.', ['A D flip-flop stores one bit.', 'Use four D flip-flop modules with a shared clock.', 'Connect each D and Q to the corresponding flip-flop.'], sequential, dffTests(4), { sequential: true }),
  base('counter', 4, 'Build a program counter', ['En', 'Rst', 'CLK'], bits('Q', 4), 'Increment a four-bit address on the rising edge when En is HIGH. Rst takes priority and clears the address on the next edge.', ['Feed the next address back to a register.', 'To add 1, toggle bit i when all lower bits are HIGH.', 'Use En as the carry into bit 0 and use Rst to force the next word to 0.'], sequential, counterTests, { sequential: true }),
  base('cpu', 5, 'Build a 4-bit CPU', [...bits('D', 4), 'Op0', 'Op1', 'Rst', 'CLK'], [...bits('A', 4), ...bits('PC', 4), 'Z'], 'Build an accumulator CPU. Each rising edge executes an opcode and advances PC. Reset clears both registers. Z is HIGH when A is zero.', ['Use the supplied ALU and the register and counter you earned.', 'Feed accumulator A and operand D to the ALU. Opcodes 00, 01, 10, 11 select load, add, XOR, and hold.', 'Mask the ALU output with NOT Rst before writing the accumulator. Use a NOR tree for Z.'], [...sequential, 'alu'], cpuTests, { sequential: true, instructionSet: true }),
];

export function starter(level, assisted = true) {
  const separation = Math.max(level.inputs.length, level.outputs.length) > 4 ? (level.tier >= 3 ? 535 : 290) : level.tier > 1 ? 245 : 178;
  const pinNodes = (names, type, x, prefix) => names.map((label, i) => ({
    id: `${prefix}${i}`, label, type, x, y: (i - (names.length - 1) / 2) * 96, fixed: true,
    ...(type === 'INPUT' ? { value: assisted && level.id === 'not' ? 1 : 0 } : {}),
  }));
  const graph = { nodes: [...pinNodes(level.inputs, 'INPUT', -separation, 'input'), ...pinNodes(level.outputs, 'OUTPUT', separation, 'output')], wires: [] };
  if (assisted && level.id === 'not') {
    graph.nodes[0].y = -22.5;
    graph.nodes[1].y = 0;
    graph.nodes.push({ id: 'starter-nand', type: 'NAND', x: 0, y: 0 });
    graph.wires.push({ from: 'input0.out', to: 'starter-nand.in0', waypoints: [], axis: 'x' }, { from: 'starter-nand.out', to: 'output0.in0', waypoints: [], axis: 'x' });
  }
  return graph;
}

export function moduleFor(level, graph, result) {
  return {
    moduleId: `earned-${level.id}`, name: { not: 'NOT', and: 'AND', or: 'OR', xor: 'XOR', xnor: 'XNOR' }[level.id] || level.title.replace(/^Build (an? )?/, ''),
    category: 'Campaign', color: '#a991f5', ...ports(graph), nodes: graph.nodes, wires: graph.wires,
    metrics: { gateCount: result.gateCount, propagationDelayTicks: result.propagationDelayTicks },
  };
}

export function allowedFor(level, earned, custom = {}) {
  const index = levels.indexOf(level);
  const prior = levels.slice(0, index).filter(item => earned[`earned-${item.id}`]);
  const basicParts = level.allowed.filter(type => !['NOT', 'AND', 'OR', 'XOR', 'XNOR'].includes(type) || earned[`earned-${type.toLowerCase()}`]);
  return { ...level, allowed: [...basicParts, ...prior.map(item => `earned-${item.id}`), ...Object.keys(custom)] };
}

export function packageSelection(graph, selected, modules, reservedPins = []) {
  const internal = new Set(graph.nodes.filter(node => selected.has(node.id)).map(node => node.id));
  const nodes = graph.nodes.filter(node => internal.has(node.id)).map(node => ({ ...node, fixed: false }));
  if (!nodes.length) throw new Error('Select at least one component to create a chip.');
  const wires = [];
  const inPins = new Map();
  const outPins = new Map();
  const used = new Set([...reservedPins, ...nodes.map(node => node.id)]);
  const left = Math.min(...nodes.map(node => node.x)) - 160;
  const right = Math.max(...nodes.map(node => node.x)) + 160;
  const top = Math.min(...nodes.map(node => node.y));
  const serialId = (type, index) => {
    let id = `${type}${index}`;
    while (used.has(id)) id = `_${id}`;
    used.add(id);
    return id;
  };
  const addPort = (type, map, key, label, x) => {
    if (map.has(key)) return map.get(key);
    const pin = { id: serialId(type.toLowerCase(), map.size), label, type, x, y: top + map.size * 91 };
    map.set(key, pin);
    nodes.push(pin);
    return pin;
  };
  const connectedInputs = new Set();
  const connectedOutputs = new Set();
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const pinLabel = endpoint => {
    const [id, pin] = endpoint.split('.');
    const node = byId.get(id);
    const def = part(node.type, modules);
    return node.label || def.pinLabels?.[pin] || pin;
  };
  for (const wire of graph.wires) {
    const from = internal.has(splitEndpoint(wire.from)[0]);
    const to = internal.has(splitEndpoint(wire.to)[0]);
    if (!from && !to) continue;
    if (wire.end) {
      wires.push(wire);
      continue;
    }
    if (to) {
      connectedInputs.add(wire.to);
      const source = from ? wire.from : `${addPort('INPUT', inPins, wire.from, pinLabel(wire.from), left).id}.out`;
      wires.push(from ? wire : { from: source, to: wire.to, waypoints: [], ...(wire.label && { label: wire.label }) });
    }
    if (from) {
      connectedOutputs.add(wire.from);
      if (!to) addPort('OUTPUT', outPins, wire.from, pinLabel(wire.from), right);
    }
  }
  for (const node of nodes.slice().filter(node => internal.has(node.id))) {
    const def = part(node.type, modules);
    if (def.junction) continue;
    for (const pin of def.inputs) {
      const endpoint = `${node.id}.${pin}`;
      if (connectedInputs.has(endpoint)) continue;
      const input = addPort('INPUT', inPins, endpoint, def.pinLabels?.[pin] || `In ${inPins.size + 1}`, left);
      wires.push({ from: `${input.id}.out`, to: endpoint, waypoints: [] });
    }
    for (const pin of def.outputs) {
      const endpoint = `${node.id}.${pin}`;
      if (node.type !== 'INPUT' && !connectedOutputs.has(endpoint)) addPort('OUTPUT', outPins, endpoint, def.pinLabels?.[pin] || `Out ${outPins.size + 1}`, right);
    }
  }
  for (const [from, pin] of outPins) wires.push({ from, to: `${pin.id}.in0`, waypoints: [] });
  const circuit = { nodes, wires };
  const info = compile(circuit, modules);
  return { ...ports(circuit), ...circuit, metrics: { gateCount: info.gateCount, propagationDelayTicks: info.diagnostics.feedback ? null : info.propagationDelayTicks } };
}
