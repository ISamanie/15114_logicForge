import { clamp, part, splitEndpoint } from './engine.js';
import { gateKind, gateSymbols } from './icons.js';

const intersects = (a, b) => a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
const contains = (a, b) => a.left <= b.left && a.right >= b.right && a.top <= b.top && a.bottom >= b.bottom;
const box = (x, y, w, h = w) => ({ left: x - w / 2, top: y - h / 2, right: x + w / 2, bottom: y + h / 2 });
const bounds = (x1, y1, x2, y2, pad = 0) => ({ left: Math.min(x1, x2) - pad, right: Math.max(x1, x2) + pad, top: Math.min(y1, y2) - pad, bottom: Math.max(y1, y2) + pad });
const colors = { 0: '#82906a', 1: '#d8ff83', '-1': '#dcb279', '-2': '#ff7761' };
const pixel = '"Press Start 2P", "Cascadia Mono", Consolas, monospace';
const scopeInk = (node, def) => {
  if (gateKind(node.type)) return '#e4f0be';
  if (node.type === 'INPUT') return '#f0bc71';
  if (node.type === 'OUTPUT' || node.type === 'HEX') return '#e6da9b';
  return def.chip ? def.color : '#a8d188';
};

class Quadtree {
  constructor(items, region, depth = 0) {
    this.region = region;
    this.items = items;
    if (items.length < 12 || depth >= 20) return;
    const { left, right, top, bottom } = region;
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    const cells = [bounds(left, top, x, y), bounds(x, top, right, y), bounds(left, y, x, bottom), bounds(x, y, right, bottom)];
    const groups = cells.map(() => []);
    this.items = [];
    for (const item of items) {
      const index = cells.findIndex(cell => contains(cell, item));
      if (index < 0) this.items.push(item);
      else groups[index].push(item);
    }
    this.children = cells.flatMap((cell, i) => groups[i].length ? [new Quadtree(groups[i], cell, depth + 1)] : []);
  }

  query(region, found = []) {
    if (!intersects(this.region, region)) return found;
    for (const item of this.items) if (intersects(item, region)) found.push(item);
    for (const child of this.children || []) child.query(region, found);
    return found;
  }
}

function extent(items) {
  return items.reduce((region, item) => ({ left: Math.min(region.left, item.left), top: Math.min(region.top, item.top), right: Math.max(region.right, item.right), bottom: Math.max(region.bottom, item.bottom) }), box(0, 0, 2));
}

const nodeVertex = `#version 300 es
in vec2 corner;
in vec4 rect;
in vec4 style;
uniform vec4 view;
uniform float zoom;
out vec2 local;
flat out vec2 size;
flat out vec4 paint;
void main(){
  size = rect.zw; local = corner * size * .5; paint = style;
  float angle = floor(style.a / 4.) * 1.570796327;
  mat2 rotation = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
  vec2 px = (rect.xy + rotation * local) * zoom + view.xy;
  gl_Position = vec4(px.x / view.z * 2. - 1., 1. - px.y / view.w * 2., 0., 1.);
}`;
const nodeFragment = `#version 300 es
precision highp float;
in vec2 local;
flat in vec2 size;
flat in vec4 paint;
out vec4 color;
void main(){
  vec2 q = abs(local) - size * .5 + vec2(10.);
  float shape = length(max(q, 0.)) + min(max(q.x,q.y), 0.) - 9.3;
  float aa = max(.65, fwidth(shape) * .65);
  float selected = step(1.5, mod(paint.a, 4.));
  float active = mod(paint.a, 2.);
  vec3 fill = mix(vec3(.064,.121,.065), vec3(.11,.194,.10), .5 - local.y / size.y);
  fill = mix(fill, paint.rgb, .032 + selected * .08 + active * .045);
  vec3 border = mix(vec3(.24,.33,.16), paint.rgb, .30);
  border = mix(border, vec3(.98,.71,.36), selected);
  color = vec4(mix(border, fill, 1. - smoothstep(-1.85,-.45,shape)), 1. - smoothstep(-aa,aa,shape));
}`;
const wireVertex = `#version 300 es
in vec2 corner;
in vec4 line;
in vec4 style;
uniform vec4 view;
uniform float zoom;
out vec2 coord;
flat out vec4 paint;
void main(){
  vec2 delta = line.zw - line.xy;
  vec2 normal = normalize(vec2(-delta.y, delta.x));
  float t = corner.x * .5 + .5;
  vec2 px = (mix(line.xy, line.zw, t) + normal * corner.y * 4.6) * zoom + view.xy;
  coord = vec2(style.z + length(delta) * t, corner.y * 4.6);
  paint = style;
  gl_Position = vec4(px.x / view.z * 2. - 1., 1. - px.y / view.w * 2., 0., 1.);
}`;
const wireFragment = `#version 300 es
precision highp float;
uniform float time;
in vec2 coord;
flat in vec4 paint;
out vec4 color;
void main(){
  float phase = mod(coord.x - time * 58., 35.);
  float pulse = smoothstep(3., 6., phase) * (1. - smoothstep(12., 16., phase));
  float high = float(paint.x == 1.);
  vec3 ink = vec3(.54,.60,.44);
  if (paint.x == 1.) ink = mix(vec3(.66,.96,.30), vec3(.90,1.,.66), pulse * .92);
  if (paint.x == -1.) ink = vec3(.64,.60,.42);
  if (paint.x == -2.) ink = vec3(1.,.45,.35);
  if (paint.y == 1.) ink = mix(ink, vec3(.95,.79,.43), .8);
  float dash = paint.x == -1. ? step(mod(coord.x, 10.), 6.) : 1.;
  float width = 1.3 + paint.y * .5 + (high * .57);
  float aa = max(.4, fwidth(coord.y) * .5);
  float line = 1. - smoothstep(width-aa,width+aa,abs(coord.y));
  float glow = high * .39 * (1. - smoothstep(1.5,4.55,abs(coord.y)));
  color = vec4(ink, max(line * dash, glow) * paint.w);
}`;

class Renderer {
  constructor(gl) {
    this.gl = gl;
    this.corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), gl.STATIC_DRAW);
    this.indices = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
    this.node = this.pipeline(nodeVertex, nodeFragment, 'rect');
    this.wire = this.pipeline(wireVertex, wireFragment, 'line');
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  pipeline(vertex, fragment, attribute) {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indices);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
    const corner = gl.getAttribLocation(program, 'corner');
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (const [i, name] of [attribute, 'style'].entries()) {
      const loc = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 32, i * 16);
      gl.vertexAttribDivisor(loc, 1);
    }
    return { program, buffer, vao, view: gl.getUniformLocation(program, 'view'), zoom: gl.getUniformLocation(program, 'zoom'), time: gl.getUniformLocation(program, 'time') };
  }

  batch(pipeline, data, board, time) {
    const { gl } = this;
    if (data) {
      pipeline.count = data.length / 8;
      gl.bindBuffer(gl.ARRAY_BUFFER, pipeline.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW);
    }
    if (!pipeline.count) return;
    gl.useProgram(pipeline.program);
    gl.bindVertexArray(pipeline.vao);
    gl.uniform4f(pipeline.view, board.originX, board.originY, board.width, board.height);
    gl.uniform1f(pipeline.zoom, board.zoom);
    if (pipeline.time) gl.uniform1f(pipeline.time, time);
    gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, pipeline.count);
  }

  draw(board, nodes, segments, time) {
    const { gl } = this;
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.batch(this.wire, segments, board, time);
    this.batch(this.node, nodes, board, time);
  }
}

function chipGeometry(node, def) {
  if (def.junction) {
    const pins = new Map(['out', 'in0'].map(name => {
      const endpoint = `${node.id}.${name}`;
      return [endpoint, { endpoint, node, name, side: name === 'out' ? 'out' : 'in', x: node.x, y: node.y, dx: 0, dy: 0 }];
    }));
    return { kind: 'node', node, def, pins, visualW: 10, visualH: 10, ...box(node.x, node.y, 28) };
  }
  const io = ['INPUT', 'OUTPUT', 'CLOCK', 'CONST0', 'CONST1', 'HEX', 'ANALYZER'].includes(node.type);
  const w = def.chip ? 150 : io ? 106 : 120;
  const pinCount = Math.max(def.inputs.length, def.outputs.length);
  const h = Math.max(io ? 69 : 83, pinCount * 20 + 23);
  const rotation = node.rotation || 0;
  const [cos, sin] = [[1, 0], [0, 1], [-1, 0], [0, -1]][rotation];
  const visualW = rotation % 2 ? h : w;
  const visualH = rotation % 2 ? w : h;
  const pins = new Map();
  for (const [side, names] of [['in', def.inputs], ['out', def.outputs]]) {
    const direction = side === 'in' ? -1 : 1;
    const px = (w / 2 + 9) * direction;
    names.forEach((name, i) => {
      const center = (names.length - 1) / 2;
      const py = (i - center) * (names.length === 2 && !def.chip ? 45 : 20);
      const endpoint = `${node.id}.${name}`;
      pins.set(endpoint, { side, name, endpoint, px, py, x: node.x + cos * px - sin * py, y: node.y + sin * px + cos * py, dx: cos * direction, dy: sin * direction, node });
    });
  }
  return { kind: 'node', node, def, w, h, visualW, visualH, pins, rotation, ...box(node.x, node.y, visualW + 28, visualH + 28) };
}

export const perpendicular = axis => axis === 'x' ? 'y' : 'x';
export const wireAxisAt = (first, turns) => turns % 2 ? perpendicular(first) : first;
const sameLine = (a, b, axis) => Math.abs(a[perpendicular(axis)] - b[perpendicular(axis)]) < 1e-6;
const waypoint = ([x, y]) => ({ x, y });
const coordinates = ({ x, y }) => [x, y];

export function translateWire(wire, { x, y }) {
  const move = ([px, py]) => [px + x, py + y];
  return { ...wire, waypoints: (wire.waypoints || []).map(move), ...(wire.end && { end: move(wire.end) }) };
}
const outputTarget = pin => pin.side === 'out' || pin.node.type === 'OUTPUT';

function referenceWirePoints(from, to, waypoints = []) {
  const normal = (from.dx ?? 1) === 1 && (to.dx ?? -1) === -1;
  const lead = (pin, distance, dx) => ({ x: pin.x + distance * (pin.dx ?? dx), y: pin.y + distance * (pin.dy ?? 0) });
  if (!waypoints.length && normal && sameLine(from, to, 'x') && to.x >= from.x) return [from, to];
  if (!waypoints.length && normal && to.x >= from.x + 20) {
    const mid = (from.x + to.x) / 2;
    return [from, { x: mid, y: from.y }, { x: mid, y: to.y }, to];
  }
  if (!waypoints.length && normal) {
    const a = from.x + 25;
    const b = to.x - 25;
    const y = Math.min(from.node?.y ?? from.y, to.node?.y ?? to.y) - 65;
    return [from, { x: a, y: from.y }, { x: a, y }, { x: b, y }, { x: b, y: to.y }, to];
  }
  const approach = lead(to, 18, -1);
  const result = [from, lead(from, 18, 1)];
  for (const [x, y] of waypoints) {
    result.push({ x, y: result.at(-1).y }, { x, y });
  }
  result.push({ x: approach.x, y: result.at(-1).y }, approach, to);
  return result;
}

function wirePoints(from, to, wire) {
  if (wire.axis) {
    const route = [from, ...wire.waypoints.map(waypoint), to];
    if (route.slice(1).every((point, i) => sameLine(route[i], point, wireAxisAt(wire.axis, i)))) return route;
  }
  return referenceWirePoints(from, to, wire.waypoints);
}

export function draftSegment(start, draft, pointer, pin, tolerance = 0) {
  const corners = draft.waypoints.map(waypoint);
  const last = corners.at(-1);
  const anchor = last || start;
  const target = pin?.side !== start.side ? pin : undefined;
  let axis = draft.axis && wireAxisAt(draft.axis, draft.waypoints.length);
  if (!axis) {
    axis = Math.abs(pointer.x - anchor.x) >= Math.abs(pointer.y - anchor.y) ? 'x' : 'y';
    if (target && !sameLine(anchor, target, 'x') && !sameLine(anchor, target, 'y')) {
      const face = target.dx ? 'x' : 'y';
      if ((anchor[face] - target[face]) * (target.dx || target.dy) > 0) axis = perpendicular(face);
    }
  }
  if (!target) return { axis, anchor, corners, end: { x: anchor.x, y: anchor.y, [axis]: pointer[axis] } };

  const cross = perpendicular(axis);
  if (last && sameLine(anchor, target, cross)) {
    corners.pop();
  } else if (last && Math.abs(target[cross] - anchor[cross]) <= tolerance) {
    last[cross] = target[cross];
  } else if (!sameLine(anchor, target, axis)) {
    corners.push({ x: anchor.x, y: anchor.y, [axis]: target[axis] });
  }
  return { axis, anchor, corners, target, end: target };
}

function splitRoute(points, from, to, label) {
  const corners = [];
  for (const point of points) {
    const last = corners.at(-1);
    if (last && sameLine(last, point, 'x') && sameLine(last, point, 'y')) continue;
    const prior = corners.at(-2);
    if (prior && ['x', 'y'].some(axis => sameLine(prior, last, axis) && sameLine(last, point, axis))) corners.pop();
    corners.push(point);
  }
  const axis = sameLine(corners[0], corners[1], 'x') ? 'x' : 'y';
  return {
    ...(from && { from }),
    ...(to && { to }),
    waypoints: corners.slice(1, -1).map(coordinates),
    axis,
    ...((!from || !to) && { end: coordinates(from ? corners.at(-1) : corners[0]) }),
    ...(label && { label }),
  };
}

function segments(points, wire, index) {
  let offset = 0;
  return points.slice(1).flatMap((b, i) => {
    const a = points[i];
    const length = Math.hypot(a.x - b.x, a.y - b.y);
    if (length < .001) return [];
    const segment = { a, b, wire, index, leg: i, offset, length, kind: 'wire', ...bounds(a.x, a.y, b.x, b.y, 5) };
    offset += length;
    return [segment];
  });
}

const rgb = color => [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16) / 255);
function closestPoint(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy), 0, 1);
  return { x: a.x + t * dx, y: a.y + t * dy };
}

function distanceTo(p, a, b) {
  const point = closestPoint(p, a, b);
  return Math.hypot(p.x - point.x, p.y - point.y);
}

export class Board {
  constructor(stage, onView) {
    this.stage = stage;
    this.gpu = stage.querySelector('#gpu');
    this.overlay = stage.querySelector('#overlay');
    this.ctx = this.overlay.getContext('2d');
    this.zoom = 1;
    this.pan = { x: 0, y: 0 };
    this.onscreen = true;
    this.motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.selection = new Set();
    this.wiresSelected = new Set();
    this.signals = {};
    this.nodes = new Map();
    this.tree = new Quadtree([], box(0, 0, 2));
    this.symbols = Object.fromEntries(Object.entries(gateSymbols).map(([type, path]) => [type, new Path2D(path)]));
    this.onView = onView;
    try {
      const gl = this.gpu.getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: true, depth: false });
      if (gl) this.renderer = new Renderer(gl);
    } catch (error) { console.warn('WebGL renderer unavailable', error); }
    this.gpu.addEventListener('webglcontextlost', event => { event.preventDefault(); this.renderer = null; this.invalidate(); });
    this.gpu.addEventListener('webglcontextrestored', () => { this.renderer = new Renderer(this.gpu.getContext('webgl2')); this.invalidate(); });
    this.resize();
    document.fonts.ready.then(() => this.invalidate());
    new ResizeObserver(() => this.resize()).observe(stage);
    new IntersectionObserver(([entry]) => { this.onscreen = entry.isIntersecting; this.invalidate(); }).observe(stage);
  }

  get originX() { return this.width / 2 + this.pan.x; }
  get originY() { return this.height / 2 + this.pan.y; }

  resize() {
    this.width = this.stage.clientWidth || 1;
    this.height = this.stage.clientHeight || 1;
    this.dpr = Math.min(2, devicePixelRatio || 1);
    for (const canvas of [this.gpu, this.overlay]) {
      canvas.width = Math.round(this.width * this.dpr);
      canvas.height = Math.round(this.height * this.dpr);
    }
    this.viewChanged();
  }

  viewChanged() {
    const spacing = 34 * Math.max(.58, this.zoom);
    this.stage.style.setProperty('--grid-step', `${spacing}px`);
    this.stage.style.setProperty('--grid-x', `${this.originX}px`);
    this.stage.style.setProperty('--grid-y', `${this.originY}px`);
    this.stage.style.setProperty('--scope-x', `${this.originX}px`);
    this.stage.style.setProperty('--scope-y', `${this.originY}px`);
    this.onView?.(this.zoom);
    this.invalidate();
  }

  fromEvent(event) {
    const rect = this.stage.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  world({ x, y }) { return { x: (x - this.originX) / this.zoom, y: (y - this.originY) / this.zoom }; }

  zoomAt(next, anchor = { x: this.width / 2, y: this.height / 2 }) {
    const world = this.world(anchor);
    this.zoom = clamp(next, .09, 3.5);
    this.pan = { x: anchor.x - this.width / 2 - world.x * this.zoom, y: anchor.y - this.height / 2 - world.y * this.zoom };
    this.viewChanged();
  }

  fit(maxZoom = 1.12) {
    const { left, top, right, bottom } = this.tree.region;
    this.zoom = clamp(Math.min((this.width - 72) / (right - left), (this.height - 100) / (bottom - top)), .09, maxZoom);
    this.pan = { x: -(left + right) / 2 * this.zoom, y: -(top + bottom) / 2 * this.zoom };
    this.viewChanged();
  }

  setGraph(graph, modules) {
    this.graph = graph;
    this.modules = modules;
    const items = graph.nodes.map(node => chipGeometry(node, part(node.type, modules)));
    this.nodes = new Map(items.map(item => [item.node.id, item]));
    this.pins = new Map(items.flatMap(item => [...item.pins]));
    this.wireRoutes = graph.wires.map((wire, index) => {
      const from = wire.from ? this.pins.get(wire.from) : wire.end && waypoint(wire.end);
      const to = wire.to ? this.pins.get(wire.to) : wire.end && waypoint(wire.end);
      if (!from || !to) return [];
      const route = wirePoints(from, to, wire);
      if (wire.end) {
        const tip = wire.from ? to : from;
        items.push({ kind: 'tip', index, point: tip, ...box(tip.x, tip.y, 12) });
      }
      const pieces = segments(route, wire, index);
      if (wire.label && pieces.length) {
        const longest = pieces.reduce((best, piece) => piece.length > best.length ? piece : best);
        longest.label = wire.label;
      }
      items.push(...pieces);
      return route;
    });
    this.tree = new Quadtree(items, extent(items));
    this.invalidate();
  }

  get wireStart() {
    return this.draft && (this.draft.start || this.pins.get(this.draft.endpoint));
  }

  splitWire(segment, pointer, id) {
    const { wire, index, leg, a, b } = segment;
    const route = this.wireRoutes[index];
    const point = closestPoint(pointer, a, b);
    if ([route[0], route.at(-1)].some(end => Math.hypot(end.x - point.x, end.y - point.y) * this.zoom < 3)) return null;
    const node = { ...point, id, type: 'JUNCTION' };
    const wires = [
      splitRoute([...route.slice(0, leg + 1), point], wire.from, `${id}.in0`, wire.label),
      splitRoute([point, ...route.slice(leg + 1)], `${id}.out`, wire.to),
    ];
    return { index, node, wires };
  }

  hit(point, wireTool = false) {
    const radius = clamp(9 / this.zoom, 6, 38);
    const capture = clamp(21 / this.zoom, radius, 84);
    const candidates = this.tree.query(box(point.x, point.y, capture * 2));
    const nodes = candidates.filter(item => item.kind === 'node');
    const bodies = nodes.reverse().filter(item => !item.def.junction && Math.abs(item.node.x - point.x) <= item.visualW / 2 && Math.abs(item.node.y - point.y) <= item.visualH / 2);
    const node = bodies.find(item => this.selection.has(item.node.id)) || bodies[0];
    const wire = candidates.filter(item => item.kind === 'wire' && item.index !== this.draft?.wireIndex).map(item => [item, distanceTo(point, item.a, item.b)]).filter(([, distance]) => distance <= radius * .7).sort((a, b) => a[1] - b[1])[0]?.[0];
    const tip = wireTool && !this.draft && candidates.find(item => item.kind === 'tip' && Math.hypot(point.x - item.point.x, point.y - item.point.y) <= radius);
    const start = this.wireStart;
    const canExpand = start || wireTool || (!node && !wire);
    const pins = [];
    for (const item of nodes) {
      const ledBody = (start || wireTool) && item === node && item.node.type === 'OUTPUT';
      for (const pin of item.pins.values()) {
        if (item.def.junction && pin.side !== (start?.side === 'out' ? 'in' : 'out')) continue;
        const distance = Math.hypot(point.x - pin.x, point.y - pin.y);
        const targetRadius = outputTarget(pin) && canExpand ? capture : radius;
        if (ledBody || distance <= targetRadius) pins.push({ pin, distance });
      }
    }
    pins.sort((a, b) => a.distance - b.distance);
    const precise = pins[0]?.distance <= radius * .65 && pins[0];
    const snap = start && !precise && pins.find(({ pin }) => pin.side !== start.side);
    const pin = (precise || snap || pins[0])?.pin;
    return { pin, node, wire, tip };
  }

  within(a, b) {
    const region = bounds(a.x, a.y, b.x, b.y);
    return new Set(this.tree.query(region).filter(item => item.kind === 'node' && intersects(region, box(item.node.x, item.node.y, item.visualW, item.visualH))).map(item => item.node.id));
  }

  snapTolerance(pin) {
    return pin && outputTarget(pin) ? clamp(13 / this.zoom, 1, 62) : 0;
  }

  previewWire(pointer, pin) {
    const start = this.wireStart;
    if (!start) return;
    const segment = draftSegment(start, this.draft, pin || pointer, pin, this.snapTolerance(pin));
    if (segment.target) return segment;
    const { axis, end } = segment;
    const tolerance = clamp(19 / this.zoom, 1, 84);
    const inputTolerance = 8 / this.zoom;
    const min = this.world({ x: 0, y: 0 });
    const max = this.world({ x: this.width, y: this.height });
    min[axis] = end[axis] - tolerance;
    max[axis] = end[axis] + tolerance;
    let best;
    let minDistance = Infinity;
    for (const item of this.tree.query(bounds(min.x, min.y, max.x, max.y))) {
      if (item.kind !== 'node') continue;
      for (const candidate of item.pins.values()) {
        const distance = Math.abs(candidate[axis] - end[axis]);
        if (candidate.side === start.side || distance > (outputTarget(candidate) ? tolerance : inputTolerance)) continue;
        const score = distance + Math.abs(candidate[perpendicular(axis)] - pointer[perpendicular(axis)]) * .01;
        if (score < minDistance) { minDistance = score; best = candidate; }
      }
    }
    if (best) end[axis] = best[axis];
    return segment;
  }

  dragAxes(graph, selection) {
    const locked = new Set();
    for (const wire of graph.wires) {
      if (wire.end || !wire.axis || wire.waypoints.length) continue;
      if (selection.has(splitEndpoint(wire.from)[0]) !== selection.has(splitEndpoint(wire.to)[0])) locked.add(perpendicular(wire.axis));
    }
    return locked;
  }

  reposition(graph, selection, transform, translation) {
    const changed = new Map();
    const nodes = graph.nodes.map(node => {
      if (!selection.has(node.id)) return node;
      const next = transform(node);
      for (const [key, pin] of chipGeometry(next, part(next.type, this.modules)).pins) changed.set(key, pin);
      return next;
    });
    const wires = [];
    for (const wire of graph.wires) {
      const from = changed.get(wire.from);
      const to = changed.get(wire.to);
      if (!from && !to) { wires.push(wire); continue; }
      if (wire.end) {
        const pin = from || to;
        const before = this.pins.get(wire.from ?? wire.to);
        wires.push(translateWire(wire, { x: pin.x - before.x, y: pin.y - before.y }));
        continue;
      }
      if (from && to && translation) {
        wires.push(translateWire(wire, translation));
        continue;
      }
      if (!wire.axis) { wires.push(wire); continue; }
      const count = wire.waypoints.length;
      if (!count) {
        if (!sameLine(from || this.pins.get(wire.from), to || this.pins.get(wire.to), wire.axis)) return null;
        wires.push(wire);
        continue;
      }
      const points = wire.waypoints.map(waypoint);
      if (from) {
        const cross = perpendicular(wire.axis);
        points[0][cross] = from[cross];
      }
      if (to) {
        const cross = perpendicular(wireAxisAt(wire.axis, count));
        points[count - 1][cross] = to[cross];
      }
      wires.push({ ...wire, waypoints: points.map(({ x, y }) => [x, y]) });
    }
    return { ...graph, nodes, wires };
  }

  placement(type, point) { return chipGeometry({ ...point, id: 'preview', type }, part(type, this.modules)); }

  invalidate() {
    this.dirty = true;
    this.schedule();
  }

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(time => {
      this.frame = 0;
      const seconds = this.motion ? time / 1000 : 0;
      if (this.dirty) { this.dirty = false; this.draw(seconds); }
      else this.renderer?.draw(this, null, null, seconds);
      if (this.animate && this.onscreen && this.renderer) this.schedule();
    });
  }

  draw(time) {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    const min = this.world({ x: -8, y: -8 });
    const max = this.world({ x: this.width + 8, y: this.height + 8 });
    const visible = this.tree.query(bounds(min.x, min.y, max.x, max.y));
    const selected = item => this.selection.has(item.node.id) || this.marquee?.selected.has(item.node.id);
    const foreground = [];
    const nodes = [];
    for (const item of visible) {
      if (item.kind === 'node') (selected(item) ? foreground : nodes).push(item);
    }
    const wires = visible.filter(item => item.kind === 'wire' && item.index !== this.draft?.wireIndex);
    const draft = this.wireStart;
    let preview;
    if (draft && this.pointer) {
      preview = this.previewWire(this.pointer, this.hover?.pin);
      wires.push(...segments([draft, ...preview.corners, preview.end], null, -1));
    }
    const ghosts = this.ghost?.point ? [this.placement(this.ghost.type, this.ghost.point)] : [];
    let animation = false;
    const nodeData = [];
    const wireData = [];
    ctx.translate(this.originX, this.originY);
    ctx.scale(this.zoom, this.zoom);
    for (const item of wires) {
      const signal = item.wire ? (this.signals[item.wire.to] === -2 ? -2 : this.signals[item.wire.from] ?? -1) : -1;
      const selected = !item.wire || this.wiresSelected.has(item.index) || this.hover?.wire === item;
      if (signal === 1) animation = true;
      if (this.renderer) wireData.push(item.a.x, item.a.y, item.b.x, item.b.y, item.wire ? signal : 0, Number(selected), item.offset, item.wire ? 1 : .85);
      else {
        ctx.strokeStyle = selected ? '#eccc86' : colors[signal];
        ctx.lineWidth = 2.5;
        ctx.shadowBlur = signal === 1 ? 5 : 0;
        ctx.shadowColor = colors[1];
        ctx.setLineDash(signal === -1 ? [5, 5] : []);
        ctx.beginPath(); ctx.moveTo(item.a.x, item.a.y); ctx.lineTo(item.b.x, item.b.y); ctx.stroke();
      }
    }
    ctx.shadowBlur = 0;
    ctx.setLineDash([]);
    for (const item of [...nodes, ...foreground, ...ghosts]) {
      const { node, def, w, h, rotation } = item;
      const highlighted = selected(item);
      if (def.junction) {
        const signal = this.signals[`${node.id}.out`] ?? -1;
        ctx.fillStyle = highlighted ? '#eccc86' : colors[signal];
        ctx.beginPath(); ctx.arc(node.x, node.y, Math.max(3.3 / this.zoom, 4.1), 0, Math.PI * 2); ctx.fill();
        continue;
      }
      const active = [...item.pins.keys()].some(endpoint => this.signals[endpoint] === 1);
      if (this.renderer) nodeData.push(node.x, node.y, w, h, ...rgb(scopeInk(node, def)), rotation * 4 + Number(highlighted || node.id === 'preview') * 2 + Number(active));
      else {
        ctx.save(); ctx.translate(node.x, node.y); ctx.rotate(rotation * Math.PI / 2);
        ctx.fillStyle = '#172b15'; ctx.strokeStyle = highlighted ? '#ecc47c' : '#566846'; ctx.lineWidth = 1.35;
        ctx.beginPath(); ctx.roundRect(-w / 2, -h / 2, w, h, 9); ctx.fill(); ctx.stroke(); ctx.restore();
      }
      this.drawChip(item, preview?.target?.endpoint);
    }
    this.renderer?.draw(this, nodeData, wireData, time);
    for (const { index, point } of visible.filter(item => item.kind === 'tip' && item.index !== this.draft?.wireIndex)) {
      ctx.fillStyle = '#152211';
      ctx.strokeStyle = this.wiresSelected.has(index) || this.hover?.tip?.index === index ? '#fff2bd' : '#dcb279';
      ctx.lineWidth = 1.4 / this.zoom;
      ctx.beginPath(); ctx.arc(point.x, point.y, 4.2 / this.zoom, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    if (this.zoom >= .4) {
      ctx.font = `${Math.max(12, 9 / this.zoom)}px Consolas, monospace`;
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3 / this.zoom;
      ctx.strokeStyle = '#152211';
      for (const { a, b, label, index } of wires) {
        if (!label) continue;
        const vertical = sameLine(a, b, 'y');
        const x = (a.x + b.x) / 2 + (vertical ? 5 / this.zoom : 0);
        const y = (a.y + b.y) / 2 - (vertical ? 0 : 4 / this.zoom);
        ctx.textAlign = vertical ? 'left' : 'center';
        ctx.fillStyle = this.wiresSelected.has(index) ? '#fff2bd' : '#deebbf';
        ctx.strokeText(label, x, y);
        ctx.fillText(label, x, y);
      }
    }
    if (preview) {
      for (const point of preview.corners) {
        ctx.fillStyle = '#ecca86';
        ctx.beginPath(); ctx.arc(point.x, point.y, 3.4 / this.zoom, 0, Math.PI * 2); ctx.fill();
      }
      if (preview.target) {
        const { x, y } = preview.end;
        ctx.strokeStyle = '#dcf793'; ctx.lineWidth = 1.6 / this.zoom;
        ctx.beginPath(); ctx.arc(x, y, Math.max(9 / this.zoom, 8), 0, Math.PI * 2); ctx.stroke();
      } else {
        ctx.fillStyle = '#ecca86';
        ctx.beginPath(); ctx.arc(preview.end.x, preview.end.y, 3.4 / this.zoom, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (this.marquee) {
      const { left, top, right, bottom } = bounds(this.marquee.a.x, this.marquee.a.y, this.marquee.b.x, this.marquee.b.y);
      ctx.fillStyle = '#e6bf762b'; ctx.strokeStyle = '#f5d28f'; ctx.lineWidth = 1 / this.zoom;
      ctx.fillRect(left, top, right - left, bottom - top); ctx.strokeRect(left, top, right - left, bottom - top);
    }
    this.animate = animation && this.motion;
  }

  drawChip(item, snappedEndpoint) {
    const { ctx, zoom } = this;
    const { node, def, w, h, pins, rotation } = item;
    const { x, y, type } = node;
    const io = !def.delay && !def.chip;
    const ink = scopeInk(node, def);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rotation * Math.PI / 2);
    if (node.id === 'preview') ctx.globalAlpha = .65;
    if (zoom > .37) {
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `${io ? 12 : 10}px ${pixel}`;
      ctx.fillStyle = ink;
      const label = node.displayLabel || node.label || def.name;
      const symbol = this.symbols[gateKind(type)];
      ctx.fillText(label, 0, -h / 2 + 14, w - 17);
      ctx.fillStyle = `${ink}28`;
      ctx.fillRect(-w / 2 + 12, -h / 2 + 25, w - 24, 1);
      if (type === 'INPUT') {
        const value = this.signals[`${node.id}.out`] ?? node.value ?? 0;
        const fill = ctx.createLinearGradient(0, -4, 0, 25);
        fill.addColorStop(0, value ? '#e68137' : '#454938');
        fill.addColorStop(1, value ? '#aa390e' : '#262c22');
        ctx.fillStyle = '#272a1a'; ctx.strokeStyle = '#a89a69';
        ctx.beginPath(); ctx.roundRect(-27, -7, 54, 33, 7); ctx.fill(); ctx.stroke();
        ctx.fillStyle = fill; ctx.strokeStyle = value ? '#f7b36c' : '#747761';
        ctx.beginPath(); ctx.roundRect(-22, -3, 44, 25, 4); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#f9e8c1'; ctx.font = `13px ${pixel}`;
        ctx.fillText(String(value), 0, 10);
      } else if (type === 'OUTPUT') {
        const value = this.signals[`${node.id}.in0`] ?? -1;
        const lamp = ctx.createRadialGradient(-13, 6, 1, -10, 10, 10);
        lamp.addColorStop(0, value === 1 ? '#f5ffc9' : '#939681');
        lamp.addColorStop(.45, value === 1 ? '#beef66' : '#505844');
        lamp.addColorStop(1, value === 1 ? '#506c21' : '#20281e');
        ctx.fillStyle = '#171e14'; ctx.strokeStyle = '#6d7552';
        ctx.beginPath(); ctx.roundRect(-25, -3, 50, 26, 8); ctx.fill(); ctx.stroke();
        ctx.fillStyle = lamp; ctx.strokeStyle = colors[value];
        ctx.beginPath(); ctx.arc(-10, 10, 8.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = colors[value]; ctx.font = `10px ${pixel}`;
        ctx.fillText(value >= 0 ? String(value) : value === -2 ? '!' : '–', 11, 10);
      } else if (type === 'HEX') this.drawDigit(item);
      else if (type === 'CLOCK' || type === 'ANALYZER') {
        ctx.strokeStyle = ink; ctx.lineWidth = 1.7;
        ctx.beginPath(); ctx.moveTo(-21, 14); ctx.lineTo(-13, 14); ctx.lineTo(-13, 2); ctx.lineTo(0, 2); ctx.lineTo(0, 17); ctx.lineTo(12, 17); ctx.lineTo(12, 8); ctx.lineTo(21, 8); ctx.stroke();
      } else if (type === 'CONST0' || type === 'CONST1') {
        ctx.fillStyle = ink; ctx.font = `15px ${pixel}`; ctx.fillText(type.at(-1), 0, 11);
      } else if (symbol) {
        ctx.save(); ctx.translate(0, 8); ctx.scale(1.23, 1.23);
        ctx.strokeStyle = ink; ctx.lineWidth = 1.85; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        ctx.shadowColor = '#9acf5f66'; ctx.shadowBlur = 4;
        ctx.stroke(symbol);
        ctx.restore();
      } else if (def.chip) {
        ctx.fillStyle = `${ink}33`; ctx.strokeStyle = ink;
        ctx.beginPath(); ctx.roundRect(-10, 1, 20, 17, 3); ctx.fill(); ctx.stroke();
      }
      if (def.chip && zoom > .7) {
        ctx.fillStyle = '#c6d5aa'; ctx.font = `8px ${pixel}`;
        for (const pin of pins.values()) {
          ctx.textAlign = pin.side === 'in' ? 'left' : 'right';
          ctx.fillText(def.pinLabels[pin.name], (pin.side === 'in' ? -1 : 1) * (w / 2 - 6), pin.py, w / 2 - 18);
        }
      }
    }
    for (const pin of zoom >= .24 ? pins.values() : []) {
      const value = this.signals[pin.endpoint] ?? -1;
      const hover = this.hover?.pin?.endpoint === pin.endpoint || this.draft?.endpoint === pin.endpoint;
      const edge = (pin.side === 'in' ? -1 : 1) * w / 2;
      const { px, py } = pin;
      ctx.strokeStyle = pin.endpoint === snappedEndpoint ? '#dcf793' : hover ? '#fff2bd' : colors[value];
      ctx.lineWidth = hover ? 2.2 : 1.5;
      ctx.beginPath(); ctx.moveTo(edge, py); ctx.lineTo(px, py); ctx.stroke();
      ctx.fillStyle = value === 1 ? '#a5dc4d' : '#142012';
      ctx.beginPath(); ctx.arc(px, py, hover ? 6 : 4.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (zoom >= .55) this.drawPinDelay(pin, def);
    }
    ctx.restore();
  }

  drawPinDelay(pin, def) {
    const { ctx, zoom, timing } = this;
    const { side, name, node: { id, type }, px, py } = pin;
    if (side !== 'out' && type !== 'OUTPUT') return;

    let delay = def.delay ?? 0;
    if (type === 'OUTPUT') delay = timing?.terminals[id];
    else if (def.chip) delay = timing?.chips[type]?.[name];
    if (delay === undefined) return;

    const label = delay === null ? '–' : `${delay}t`;
    const x = px + (side === 'out' ? 7 : -7);
    ctx.textAlign = side === 'out' ? 'left' : 'right';
    ctx.textBaseline = 'bottom';
    ctx.font = `${Math.max(11, 8 / zoom)}px Consolas, monospace`;
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#152211';
    ctx.strokeText(label, x, py - 2);
    ctx.fillStyle = '#deebbf';
    ctx.fillText(label, x, py - 2);
  }

  drawDigit({ node }) {
    const { ctx } = this;
    const states = [0, 1, 2, 3].map(i => this.signals[`${node.id}.in${i}`] ?? -1);
    const value = states.some(bit => bit < 0) ? -1 : states.reduce((sum, bit, i) => sum + (bit << i), 0);
    const digits = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f, 0x77, 0x7c, 0x39, 0x5e, 0x79, 0x71];
    const lines = [[-7, -1, 7, -1], [9, 2, 9, 12], [9, 16, 9, 26], [-7, 29, 7, 29], [-9, 16, -9, 26], [-9, 2, -9, 12], [-7, 14, 7, 14]];
    for (const [i, [a, b, c, d]] of lines.entries()) {
      ctx.strokeStyle = (value < 0 ? 0x40 : digits[value]) & (1 << i) ? '#ffc87b' : '#594c45';
      ctx.lineWidth = 2.3; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(a, b); ctx.lineTo(c, d); ctx.stroke();
    }
  }
}
