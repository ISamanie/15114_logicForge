import { clamp, compile, MAX_CLOCK_CYCLES, part, parts, splitEndpoint, uid } from './engine.js';
import { allowedFor, levels, moduleFor, packageSelection, starter, tiers } from './circuits.js';
import { Board, translateWire, wireAxisAt } from './board.js';
import { icon, partIcon } from './icons.js';
import { dependencies, download, downloadFile, loadState, prepareImport, saveState } from './storage.js';
import { waveCsvTemplate, waveTraceCsv } from './waveform-csv.js';

const $ = selector => document.querySelector(selector);
const escape = (value = '') => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const empty = () => ({ nodes: [], wires: [] });
const keyFor = () => chipEdit?.key ?? (mode === 'campaign' ? level.id : 'sandbox');
const symbol = value => value === -2 ? '!' : value == null || value < 0 ? '–' : value;
const action = (id, name, image, className = 'secondary', disabled = false) => `<button class="${className}" id="${id}" ${disabled ? 'disabled' : ''}>${image ? icon(image, 16) : ''}${name}</button>`;
const section = (title, image, html) => `<section class="inspector-block"><h3 class="section-title">${icon(image)}${title}</h3>${html}</section>`;
const pill = items => `<div class="pin-list">${items.map(label => `<span class="pin-pill">${escape(label)}</span>`).join('')}</div>`;
const statusLight = warning => `<span class="status-light${warning ? ' warning' : ''}"></span>`;

for (const element of document.querySelectorAll('[data-icon]')) element.innerHTML = icon(element.dataset.icon);

const stage = $('#stage');
const board = new Board(stage, zoom => { $('#zoom-readout').textContent = `${Math.round(zoom * 100)}%`; });
const worker = new Worker(new URL('./simulator.worker.js', import.meta.url), { type: 'module' });
const dialog = $('#dialog');
const overrides = Object.create(null);
const catalogs = new Map();
const histories = new Map();
const hints = new Map();
const expanded = new Map();
let catalogError;
const catalog = fetch('./blueprints/catalog.json').then(response => {
  if (!response.ok) throw new Error('The blueprint catalog could not be loaded.');
  return response.json();
}).catch(error => { catalogError = error.message; return []; });

const save = await loadState();
let graphs = save.graphs || {};
let earned = save.earned || {};
let custom = save.custom || {};
let progress = save.progress || {};
const clockPrograms = Object.assign(Object.create(null), save.clockPrograms);
let mode = location.hash === '#sandbox' || (location.hash !== '#campaign' && save.mode === 'sandbox') ? 'sandbox' : 'campaign';
let level = levels.find(item => item.id === save.level) || levels[0];
let frequency = clamp(save.frequency || 1, 1, 10_000_000);
let graph;
let chipEdit;
let revision = 0;
let request = 0;
let pending = 0;
let latestTest;
let latestState;
let running = true;
let tool = 'select';
let placing;
let gesture;
const inputClicks = new Map();
let clipboard;
let space = false;
let saveRevision = 0;
let toastTimer;
let dialogKind;
let waveform;
const waveLeft = 112;
const waveRight = 16;

const allModules = () => ({ ...overrides, ...earned, ...custom });
const missionRules = () => allowedFor(level, earned, custom);

async function blueprint(id) {
  if (catalogs.has(id)) return catalogs.get(id);
  const response = await fetch(`./blueprints/${id}.json`);
  if (!response.ok) throw new Error('This blueprint could not be loaded.');
  const data = await response.json();
  catalogs.set(id, data);
  return data;
}

async function loadAlu() {
  if (level.instructionSet && !overrides.alu) overrides.alu = await blueprint('alu');
}

function toast(message) {
  const target = $('#toast');
  target.textContent = message;
  target.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { target.hidden = true; }, 3800);
}

function persist() {
  if (chipEdit) return;
  const revision = ++saveRevision;
  $('#save-status').innerHTML = `${icon('clock', 13)} Saving locally`;
  saveState({ version: 1, graphs, progress, earned, custom, mode, level: level.id, frequency, clockPrograms }).then(() => {
    if (revision === saveRevision) $('#save-status').innerHTML = `${icon('check-circle', 13)} Saved locally`;
  }).catch(() => {
    if (revision === saveRevision) $('#save-status').innerHTML = `${icon('warning', 13)} Local save unavailable`;
  });
}

const history = () => {
  const key = keyFor();
  if (!histories.has(key)) histories.set(key, { undo: [], redo: [] });
  return histories.get(key);
};

function storeUndo(before) {
  const queue = history();
  queue.undo.push(before);
  if (queue.undo.length > 70) queue.undo.shift();
  queue.redo.length = 0;
}

function rememberGraph() {
  if (!chipEdit) graphs[keyFor()] = graph;
}

function setGraph(next, { undo = true, fit = false, selectedWire } = {}) {
  if (undo) storeUndo(graph);
  graph = next;
  rememberGraph();
  board.selection = new Set([...board.selection].filter(id => graph.nodes.some(node => node.id === id)));
  board.wiresSelected.clear();
  if (selectedWire !== undefined) {
    board.selection.clear();
    board.wiresSelected.add(selectedWire);
  }
  board.draft = null;
  board.setGraph(graph, allModules());
  if (fit) board.fit(1.18);
  sendGraph();
  persist();
  renderToolbar();
}

function sendGraph() {
  revision++;
  latestTest = null;
  pending = 0;
  latestState = null;
  board.signals = {};
  board.timing = null;
  worker.postMessage({ type: 'load', revision, graph, modules: allModules(), running, frequency });
  renderMetrics();
  updateInspector();
}

function post(type, extra = {}) { worker.postMessage({ type, revision, ...extra }); }

function restore(direction) {
  const queue = history();
  if (!queue[direction].length) return;
  const next = queue[direction].pop();
  queue[direction === 'undo' ? 'redo' : 'undo'].push(graph);
  setGraph(next, { undo: false });
}

function unlocked(index) { return index === 0 || Boolean(progress[levels[index - 1]?.id]) || Boolean(progress[levels[index]?.id]); }

async function enter(nextMode, nextLevel = level) {
  if (chipEdit) {
    toast('Save or cancel your chip edit before switching workspaces.');
    return;
  }
  mode = nextMode;
  level = nextLevel;
  historyReplace();
  await loadAlu().catch(error => toast(error.message));
  expanded.set(level.tier, true);
  board.selection.clear();
  board.wiresSelected.clear();
  selectTool('select');
  graph = graphs[keyFor()] || (mode === 'campaign' ? starter(level) : empty());
  rememberGraph();
  board.setGraph(graph, allModules());
  board.fit(1.18);
  $('#journey-drawer').open = false;
  renderShell();
  sendGraph();
  persist();
}

function historyReplace() {
  window.history.replaceState({}, '', mode === 'sandbox' ? '#sandbox' : '#campaign');
}

function selectTool(next, type) {
  tool = next;
  placing = type;
  board.draft = null;
  board.ghost = null;
  syncTools();
}

function syncTools() {
  stage.style.cursor = space ? 'grab' : tool === 'wire' || tool === 'box' || placing || board.draft ? 'crosshair' : '';
  $('#select-tool').classList.toggle('selected', tool === 'select');
  $('#wire-tool').classList.toggle('selected', tool === 'wire' || Boolean(board.draft));
  $('#box-tool').classList.toggle('selected', tool === 'box');
  $('#select-tool').setAttribute('aria-pressed', String(tool === 'select'));
  $('#wire-tool').setAttribute('aria-pressed', String(tool === 'wire'));
  $('#box-tool').setAttribute('aria-pressed', String(tool === 'box'));
  let message = '';
  if (placing) message = `Click the grid to place ${part(placing, allModules()).name}.`;
  else if (board.draft) message = 'Click a pin to connect, the grid to turn, or press Enter to leave the end open.';
  else if (tool === 'wire') message = 'Click a pin to start, a wire to branch, or an open end to continue.';
  else if (tool === 'box') message = 'Drag a box around blocks, then drag any selected block to move the group.';
  $('#tool-message').textContent = message;
  $('#tool-message').hidden = !$('#tool-message').textContent;
  for (const item of document.querySelectorAll('[data-part]')) item.setAttribute('aria-pressed', String(item.dataset.part === placing));
  board.invalidate();
}

function renderShell() {
  document.title = `LogicForge · ${mode === 'campaign' ? 'Circuit Lab' : 'Sandbox'}`;
  for (const button of document.querySelectorAll('[data-mode]')) {
    if (button.dataset.mode === mode) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  renderHeading();
  renderPalette();
  renderJourney();
  renderToolbar();
  renderRunning();
  renderInspector();
}

function renderHeading() {
  if (chipEdit) {
    $('#page-title').textContent = 'Edit chip';
    $('#breadcrumbs').innerHTML = `Sandbox ${icon('chevron', 13)} <strong>${escape(chipEdit.original.name)}</strong>`;
    $('#heading-actions').innerHTML = '';
    return;
  }
  $('#page-title').textContent = mode === 'campaign' ? 'Circuit Lab' : 'Sandbox';
  $('#breadcrumbs').innerHTML = mode === 'campaign' ? `Campaign ${icon('chevron', 13)} <strong>${escape(tiers[level.tier - 1])}</strong>` : 'Workspace <span aria-hidden="true">/</span> <strong>Sandbox</strong>';
  const count = Object.keys(progress).length;
  $('#heading-actions').innerHTML = mode === 'campaign' ? `<div class="overall-progress" aria-label="${count} of ${levels.length} missions completed"><span>Progress</span><strong>${count}/${levels.length}</strong><span class="progress-track"><i style="width:${count / levels.length * 100}%"></i></span></div>` : `${action('import', 'Import', 'upload')}${action('export', 'Export', 'download')}`;
}

function renderPalette() {
  const terms = $('#component-search').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const modules = allModules();
  const available = mode === 'campaign' ? missionRules().allowed : ['INPUT', 'OUTPUT', 'NAND', 'NOR', ...['NOT', 'AND', 'OR', 'XOR', 'XNOR'].filter(type => earned[`earned-${type.toLowerCase()}`]), 'BUF', 'CLOCK', 'CONST0', 'CONST1', 'HEX', 'ANALYZER', ...Object.keys(earned), ...Object.keys(custom)];
  const groups = [
    ['Input / output', available.filter(type => ['INPUT', 'OUTPUT'].includes(type))],
    ['Logic gates', available.filter(type => parts[type]?.delay)],
    ['Signals & debug', available.filter(type => parts[type] && !parts[type].delay && !['INPUT', 'OUTPUT'].includes(type))],
    ['IC modules', available.filter(type => !parts[type] && part(type, modules))],
  ];
  const matches = groups.map(([name, types]) => [name, types.filter(type => {
    const def = part(type, modules);
    const kind = def.delay ? 'gate' : def.chip ? 'chip module' : '';
    const searchable = [def.name, type, kind].join(' ').toLowerCase();
    return type !== chipEdit?.original.moduleId && terms.every(term => searchable.includes(term));
  })]);
  $('#palette').innerHTML = matches.filter(([, types]) => types.length).map(([name, types]) => `<div class="palette-group"><div class="palette-label">${name}</div>${types.map(type => {
    const def = part(type, modules);
    const meta = type === 'INPUT' ? 'Signal source' : type === 'OUTPUT' ? 'Signal sink' : def.delay ? `${def.inputs.length} in · 1 out` : `${def.inputs.length} in · ${def.outputs.length} out`;
    return `<button class="palette-item" data-part="${escape(type)}" draggable="true" aria-pressed="${type === placing}" style="--part-color:${def.color}" title="Place ${escape(def.name)}"><span class="part-icon">${icon(partIcon(type), 18)}</span><span class="part-copy"><span class="part-name">${escape(def.name)}</span><span class="part-meta">${meta}</span></span><span class="part-add">${icon('plus', 14)}</span></button>`;
  }).join('')}</div>`).join('') || '<p class="palette-empty" role="status">No matching components.</p>';
}

function renderJourney() {
  const customMode = mode === 'sandbox';
  $('#journey-toggle').innerHTML = `${icon(customMode ? 'layers' : 'flag', 16)} <span>${customMode ? 'Custom chips' : 'Campaign map'}</span>${icon('down', 16)}`;
  if (mode === 'sandbox') {
    const modules = Object.values(custom);
    $('#journey').innerHTML = `<div class="mission-list">${modules.length ? modules.map(module => `<button class="mission-link" data-pinout="${escape(module.moduleId)}">${icon('chip')}${escape(module.name)}</button>`).join('') : '<p class="serve-note">Choose <strong>Make chip</strong> to save a circuit as a reusable component.</p>'}</div>`;
    return;
  }
  $('#journey').innerHTML = `<div class="mission-list">${tiers.map((name, index) => {
    const tier = index + 1;
    const opened = expanded.get(tier);
    const missions = levels.filter(item => item.tier === tier);
    return `<div class="mission-tier"><button class="tier-toggle" data-tier="${tier}" aria-expanded="${Boolean(opened)}"><span>${escape(name)}</span>${icon(opened ? 'down' : 'chevron')}</button>${opened ? missions.map(item => {
      const available = unlocked(levels.indexOf(item));
      return `<button class="mission-link" data-level="${item.id}" ${item === level ? 'aria-current="step"' : ''} ${available ? '' : 'disabled'}>${progress[item.id] ? `<span class="done">${icon('check-circle')}</span>` : icon(available ? 'target' : 'lock')}${escape(item.title.replace(/^Build (an? )?/, '').replace(/^([a-z])/, letter => letter.toUpperCase()))}</button>`;
    }).join('') : ''}</div>`;
  }).join('')}</div>`;
}

function renderToolbar() {
  if (!graph) return;
  $('#undo').disabled = !history().undo.length;
  $('#redo').disabled = !history().redo.length;
  $('#rotate').disabled = !board.selection.size;
  $('#copy').disabled = !board.selection.size;
  $('#paste').disabled = !clipboard;
  const selected = graph.nodes.some(node => !node.fixed && board.selection.has(node.id)) || board.wiresSelected.size > 0;
  $('#delete').disabled = !selected;
  const componentSelected = board.selection.size === 1
    && graph.nodes.some(node => node.type !== 'JUNCTION' && board.selection.has(node.id));
  const rename = action('label-node', 'Rename', null, 'secondary', !componentSelected);
  const packageAction = chipEdit
    ? action('package', 'Save changes', 'check', 'primary', !graph.nodes.length) + action('cancel-chip-edit', 'Cancel')
    : action('package', 'Make chip', 'chip', 'secondary', !graph.nodes.length);
  $('#board-actions').innerHTML = mode === 'sandbox'
    ? rename + packageAction + action('reset', '', 'reset')
    : action('reset', 'Reset', 'reset');
  $('#reset').title = mode === 'campaign' ? 'Reset this mission' : chipEdit ? 'Clear chip canvas (undoable)' : 'Clear workspace (undoable)';
  $('#reset').setAttribute('aria-label', $('#reset').title);
  syncTools();
}

function renderRunning() {
  $('#running').innerHTML = `${icon(running ? 'pause' : 'play', 15)} ${running ? 'Pause' : 'Run'}`;
  $('#running').setAttribute('aria-label', running ? 'Pause simulation' : 'Run simulation');
}

function renderMetrics() {
  const result = latestTest || latestState;
  const delay = latestTest?.propagationDelayTicks ?? latestState?.delay;
  $('#editor-metrics').innerHTML = `<span><strong>${result?.gateCount ?? '–'}</strong> ${result?.gateCount === 1 ? 'gate' : 'gates'}</span><span class="delay-metric"><strong>${delay ?? '–'}</strong> ${delay === 1 ? 'tick' : 'ticks'} delay</span><span class="tick-metric">t=<strong>${latestState?.tick?.toLocaleString() ?? '0'}</strong></span>`;
  const warning = Boolean(latestState?.unstable || latestState?.diagnostics.shorts);
  const name = latestState?.unstable ? 'Oscillation detected' : latestState?.diagnostics.shorts ? 'Conflicting drivers' : running ? 'Simulation live' : 'Simulation paused';
  $('#runtime-status').innerHTML = `${statusLight(warning)} ${name}`;
}

function levelRows(live = true) {
  if (latestTest) return latestTest.rows;
  const liveInputs = level.inputs.map(label => graph.nodes.find(node => node.type === 'INPUT' && node.label === label)?.value || 0);
  const liveOutputs = level.outputs.map(label => {
    const node = graph.nodes.find(node => node.type === 'OUTPUT' && node.label === label);
    return latestState?.pins[`${node?.id}.in0`];
  });
  return level.vectors.filter(vector => vector.out).map(vector => {
    const input = level.inputs.map(name => vector.in[name]);
    const actual = live && !level.sequential && input.every((value, i) => value === liveInputs[i]) ? liveOutputs : [];
    return { input, actual, expected: level.outputs.map(name => vector.out[name]), label: vector.label };
  });
}

function truthTable(rows, condensed = false) {
  const group = names => names.join(' ');
  const inputs = condensed ? [group(level.inputs)] : level.inputs;
  const single = level.outputs.length === 1;
  const expectedName = single ? `Expected ${level.outputs[0]}` : 'Expected';
  const actualName = single ? `Your ${level.outputs[0]}` : 'Yours';
  return `<table class="truth"><thead><tr>${level.sequential ? '<th scope="col">Step</th>' : ''}${inputs.map(label => `<th scope="col">${escape(label)}</th>`).join('')}<th scope="col" title="${escape(group(level.outputs))}">${escape(expectedName)}</th><th scope="col" title="${escape(group(level.outputs))}">${escape(actualName)}</th></tr></thead><tbody>${rows.map(row => {
    const value = row.actual.length ? row.actual.map(symbol).join(' ') : '–';
    const valid = row.actual.length && row.actual.every(bit => bit >= 0);
    const style = row.passed === true ? 'match' : row.passed === false ? 'mismatch' : !valid ? 'unmeasured' : row.actual.every((bit, i) => bit === row.expected[i]) ? 'match' : 'mismatch';
    return `<tr>${level.sequential ? `<td>${escape(row.label)}</td>` : ''}${(condensed ? [group(row.input)] : row.input).map(bit => `<td>${bit}</td>`).join('')}<td>${group(row.expected)}</td><td class="${style}">${value}</td></tr>`;
  }).join('')}</tbody></table>`;
}

function renderInspector() {
  const panel = $('#inspector');
  if (mode === 'sandbox') {
    panel.innerHTML = `<div class="inspector-scroll"><div class="mission-intro"><div class="mission-kicker">${icon('layers')} Sandbox</div><h2>Workspace tools</h2><p>Inspect live signals, save reusable chips, and share your circuits.</p></div>${section('Circuit metrics', 'pulse', '<div class="sandbox-metrics" id="sandbox-metrics"></div>')}${section('Clock frequency', 'clock', `<div class="clock-config"><input class="input" id="clock-hz" type="number" value="${frequency}" min="1" max="10000000" step="1" aria-label="Clock frequency in hertz"><span class="inspector-copy">Hz</span></div><div class="truth-meta">1 Hz to 10 MHz</div>`)}${section('Logic analyzer', 'pulse', '<p class="inspector-copy">Place a logic probe and wire it to a signal. Open Waveforms to inspect its history.</p>')}${section('Bit’s diagnostics', 'bulb', '<div id="bit-content"></div>')}</div>`;
  } else {
    const objective = level.budget ? `<div class="pin-list"><span class="pin-pill">Budget ≤ ${level.budget} ticks</span></div>` : '';
    panel.innerHTML = `<div class="inspector-scroll">
      <div class="mission-intro"><div class="mission-kicker">${icon('target')} Mission ${String(levels.indexOf(level) + 1).padStart(2, '0')}</div><h2>${escape(level.title)}</h2><p>${escape(level.summary)}</p>${objective}</div>
      ${section(level.sequential ? 'Test sequence' : 'Truth table', 'table', '<div id="truth-preview"></div>')}
      <div class="verification-footer" id="verification"></div>
      <section class="inspector-block bit-section" aria-label="Bit’s guidance"><div id="bit-content"></div></section>
      ${level.instructionSet ? section('Instruction set', 'chip', '<p class="inspector-copy"><code>00</code> Load D · <code>01</code> Add D<br><code>10</code> XOR D · <code>11</code> Hold</p>') : ''}
    </div>`;
  }
  updateInspector();
}

function bitMessage() {
  const { diagnostics, unstable } = latestState || {};
  if (diagnostics?.shorts) return `${diagnostics.shorts} input ${diagnostics.shorts === 1 ? 'pin has' : 'pins have'} multiple drivers. Remove the extra wires.`;
  if (unstable) return 'The signals keep changing. Check the feedback path for an oscillation.';
  if (diagnostics?.feedback && mode === 'campaign' && !level.sequential) return 'This circuit contains a feedback loop. Check for a wire returning to an earlier gate.';
  if (mode === 'campaign') {
    const hint = hints.get(level.id);
    if (hint != null) return level.hints[hint];
    if (latestTest?.passed) return 'Every test passed. Your design is ready to use as a chip.';
    if (level.id === 'not') return diagnostics?.floating === 1 ? 'One NAND input is floating. Can you use the same signal to drive both pins?' : 'Change the input switch to see how the NAND output responds.';
    if (diagnostics?.floating) return `${diagnostics.floating} ${diagnostics.floating === 1 ? 'input is' : 'inputs are'} floating. Connect the open pins before testing.`;
    return 'Try a few input combinations on the board, then run the full test bench.';
  }
  if (diagnostics?.floating) return `${diagnostics.floating} ${diagnostics.floating === 1 ? 'input is' : 'inputs are'} floating.`;
  if (diagnostics?.feedback) return 'This circuit has a feedback path. Check its state in Waveforms.';
  return graph?.nodes.length ? 'The circuit is ready to inspect.' : 'Start with an input, a gate, and an output LED.';
}

function setContent(id, content) {
  const element = $(`#${id}`);
  if (element && element.dataset.rendered !== content) {
    element.innerHTML = content;
    element.dataset.rendered = content;
  }
}

function updateInspector() {
  if (!graph || !$('#bit-content')) return;
  setContent('bit-content', `<div class="bit-panel"><span class="bit-mascot" aria-hidden="true"><span class="bit-face"><i class="bit-mouth"></i></span></span><div><div class="bit-label">Bit</div><p>${escape(bitMessage())}</p>${mode === 'campaign' ? action('hint', hints.get(level.id) == null ? 'Get a hint' : hints.get(level.id) >= level.hints.length - 1 ? 'Start hints over' : 'Next hint', 'bulb', 'text-button') : ''}</div></div>`);
  if (mode === 'sandbox') {
    setContent('sandbox-metrics', `<div class="metric-box">Gate count<strong>${latestState?.gateCount ?? 0}</strong></div><div class="metric-box">Critical path<strong>${latestState?.delay == null ? '–' : `${latestState.delay} ${latestState.delay === 1 ? 'tick' : 'ticks'}`}</strong></div>`);
    return;
  }
  const rows = levelRows();
  const showAll = rows.length > 4;
  setContent('truth-preview', `${truthTable(rows.slice(0, 4), level.inputs.length > 3)}<div class="truth-meta"><span>${rows.length} ${level.sequential ? 'checkpoints' : 'input combinations'}</span>${showAll ? action('truth-full', 'View all', null, 'text-button') : ''}</div>`);
  const next = levels[levels.indexOf(level) + 1];
  const result = latestTest;
  const message = result ? result.passed ? `Verified · IC unlocked · ${result.gateCount} ${result.gateCount === 1 ? 'gate' : 'gates'} · ${result.propagationDelayTicks} ${result.propagationDelayTicks === 1 ? 'tick' : 'ticks'}` : failure(result) : progress[level.id] ? 'Mission complete · IC unlocked' : '';
  setContent('verification', `${message ? `<p class="verification-result ${result?.passed || !result ? 'success' : 'failure'}" role="status">${escape(message)}</p>` : ''}${action('verify', pending ? 'Running tests…' : 'Run tests', 'flask', 'primary verify-button', Boolean(pending))}${(result?.passed || progress[level.id]) && next ? action('next-level', 'Next mission', null) : ''}`);
}

function failure(result) {
  if (!result.allowed) return 'Use only the components available for this mission.';
  if (!result.interfaces) return 'Match the required input and output pin labels.';
  if (result.diagnostics.shorts) return 'Resolve the conflicting wires, then test again.';
  if (result.diagnostics.floating) return `Wire ${result.diagnostics.floating} floating ${result.diagnostics.floating === 1 ? 'pin' : 'pins'} to finish.`;
  if (result.unsettled || (result.diagnostics.feedback && !level.sequential)) return 'Check feedback and unstable signals.';
  if (result.overBudget) return `${result.propagationDelayTicks} ticks exceeds the ${level.budget}-tick limit.`;
  return `${result.passedCount} of ${result.rows.length} tests passed. Check the highlighted outputs.`;
}

function runTests() {
  if (pending || mode !== 'campaign') return;
  latestTest = null;
  pending = ++request;
  post('verify', { request: pending, level: missionRules(), graph, modules: allModules() });
  updateInspector();
}

worker.onmessage = ({ data }) => {
  if (data.revision !== revision) return;
  if (data.type === 'capture' || data.type === 'capture-error') {
    if (dialogKind !== 'wave' || waveform.pending?.id !== data.request) return;
    waveform.pending = null;
    waveform.error = data.message;
    if (data.trace) {
      waveform.capture = data.trace;
      if (data.trace.csv) waveform.changed = false;
      waveform.frozen = null;
      waveform.zoom = 1;
      waveform.cursor = 1;
      $('#wave-zoom').value = '1';
    }
    drawWave();
    return;
  }
  if (data.type === 'state') {
    latestState = data;
    board.signals = data.pins;
    if (data.timing) board.timing = data.timing;
    board.invalidate();
    renderMetrics();
    updateInspector();
    if (dialogKind === 'wave' && !waveform.frozen && !waveform.capture && !waveform.pending) drawWave();
    if (dialogKind === 'truth') refreshTruth();
  }
  if (data.type === 'error') {
    pending = 0;
    $('#runtime-status').innerHTML = `${statusLight(true)} Circuit needs attention`;
    toast(data.message);
    updateInspector();
  }
  if (data.type !== 'verification' || data.request !== pending) return;
  pending = 0;
  latestTest = data.result;
  if (latestTest.passed) {
    const best = progress[level.id];
    const { gateCount, propagationDelayTicks } = latestTest;
    if (!best || gateCount < best.gateCount || (gateCount === best.gateCount && propagationDelayTicks < best.propagationDelayTicks)) progress[level.id] = { gateCount, propagationDelayTicks };
    const module = moduleFor(level, structuredClone(graph), latestTest);
    if (!earned[module.moduleId]) {
      earned[module.moduleId] = module;
      toast(`${module.name} unlocked for later missions and Sandbox`);
    }
    renderHeading(); renderPalette(); renderJourney(); persist();
  }
  renderMetrics(); updateInspector();
  if (dialogKind === 'truth') refreshTruth();
};
worker.onerror = () => toast('The simulation worker could not start. Reload the game over HTTP to retry.');

function addComponent(type, point, repeat = false) {
  const id = uid();
  const label = uniqueLabel(type);
  const node = { id, type, label, x: Math.round(point.x / 5) * 5, y: Math.round(point.y / 5) * 5 };
  if (type === 'INPUT') node.value = 0;
  board.selection = new Set([id]);
  setGraph({ ...graph, nodes: [...graph.nodes, node] });
  if (!repeat) selectTool('select');
}

function uniqueLabel(type, nodes = graph.nodes) {
  const used = new Set(nodes.filter(node => node.type === type).map(node => node.label));
  if (type === 'INPUT') {
    const label = [...'ABCDEFGHIJKLMNOPQRSTUVWX'].find(letter => !used.has(letter));
    if (label) return label;
  }
  if (type === 'OUTPUT' && !used.has('Y')) return 'Y';
  const prefix = ({ INPUT: 'In', OUTPUT: 'Y', CLOCK: 'CLK', ANALYZER: 'Probe' })[type];
  if (!prefix) return undefined;
  let serial = 1;
  while (used.has(`${prefix}${serial}`)) serial++;
  return `${prefix}${serial}`;
}

function toggleInput(node) {
  const value = node.value ? 0 : 1;
  graph = { ...graph, nodes: graph.nodes.map(item => item.id === node.id ? { ...item, value } : item) };
  rememberGraph();
  board.setGraph(graph, allModules());
  post('input', { id: node.id, value });
  persist();
}

function cancelInputClick(id) {
  clearTimeout(inputClicks.get(id));
  inputClicks.delete(id);
}

function clickInput(node) {
  if (inputClicks.has(node.id)) {
    cancelInputClick(node.id);
    return;
  }
  const clickedRevision = revision;
  inputClicks.set(node.id, setTimeout(() => {
    inputClicks.delete(node.id);
    if (revision !== clickedRevision) return;
    const current = graph.nodes.find(item => item.id === node.id);
    if (current) toggleInput(current);
  }, 325));
}

function startWire(pin) {
  board.draft = { endpoint: pin.endpoint, waypoints: [] };
  board.pointer = pin;
  board.hover = null;
  syncTools();
}

function startBranch(branch) {
  const { node } = branch;
  const start = { x: node.x, y: node.y, endpoint: `${node.id}.out`, side: 'out', dx: 0, dy: 0 };
  board.draft = { endpoint: start.endpoint, start, waypoints: [], branch };
  board.pointer = start;
  board.hover = null;
  syncTools();
}

function resumeWire(index) {
  const wire = graph.wires[index];
  const endpoint = wire.from ?? wire.to;
  const forward = Boolean(wire.from);
  const waypoints = forward ? [...wire.waypoints] : [...wire.waypoints].reverse();
  const axis = forward ? wire.axis : wireAxisAt(wire.axis, waypoints.length);
  board.draft = { endpoint, waypoints, axis, wireIndex: index };
  board.pointer = { x: wire.end[0], y: wire.end[1] };
  board.hover = null;
  syncTools();
}

function addCorner(point) {
  const segment = board.previewWire(point);
  if (!segment || Math.abs(segment.end[segment.axis] - segment.anchor[segment.axis]) * board.zoom < 3) return;
  board.draft.axis ||= segment.axis;
  board.draft.waypoints.push([segment.end.x, segment.end.y]);
}

function commitWire(segment, target) {
  const start = board.wireStart;
  const { wireIndex, branch } = board.draft;
  const forward = start.side === 'out';
  const from = forward ? start.endpoint : target?.endpoint;
  const to = forward ? target?.endpoint : start.endpoint;
  if (target && graph.wires.some(wire => wire.from === from && wire.to === to)) {
    board.draft = null;
    toast('Those pins are already connected.');
    syncTools();
    return;
  }
  const waypoints = segment.corners.map(({ x, y }) => [x, y]);
  if (!forward) waypoints.reverse();
  const firstAxis = board.draft.axis || segment.axis;
  const axis = forward ? firstAxis : wireAxisAt(firstAxis, waypoints.length);
  const label = graph.wires[wireIndex]?.label;
  const route = {
    ...(from && { from }),
    ...(to && { to }),
    waypoints,
    axis,
    ...(!target && { end: [segment.end.x, segment.end.y] }),
    ...(label && { label }),
  };
  const wires = graph.wires.flatMap((wire, index) => {
    if (branch?.index === index) return branch.wires;
    return wireIndex === index ? [] : [wire];
  });
  const nodes = branch ? [...graph.nodes, branch.node] : graph.nodes;
  setGraph({ ...graph, nodes, wires: [...wires, route] }, { selectedWire: wires.length });
}

function connectWire(pin) {
  const start = board.wireStart;
  if (!start) { startWire(pin); return; }
  if (pin.endpoint === start.endpoint) { board.draft = null; syncTools(); return; }
  if (pin.side === start.side) { toast(`Choose an ${start.side === 'out' ? 'input' : 'output'} pin.`); return; }
  commitWire(board.previewWire(pin, pin), pin);
}

function leaveWireOpen() {
  let segment = board.previewWire(board.pointer);
  if (!segment) return;
  if (Math.hypot(segment.end.x - segment.anchor.x, segment.end.y - segment.anchor.y) * board.zoom < 3) {
    if (!segment.corners.length) {
      toast('Move the pointer away from the pin to place an open end.');
      return;
    }
    segment = { ...segment, end: segment.corners.at(-1), corners: segment.corners.slice(0, -1) };
  }
  commitWire(segment);
}

function deleteSelection() {
  const remove = new Set(graph.nodes.filter(node => !node.fixed && board.selection.has(node.id)).map(node => node.id));
  if (!remove.size && !board.wiresSelected.size) return;
  const wires = graph.wires.filter((wire, index) => !board.wiresSelected.has(index)
    && !remove.has(splitEndpoint(wire.from)[0]) && !remove.has(splitEndpoint(wire.to)[0]));
  const connected = new Set(wires.flatMap(wire => [splitEndpoint(wire.from)[0], splitEndpoint(wire.to)[0]]));
  const nodes = graph.nodes.filter(node => !remove.has(node.id) && (node.type !== 'JUNCTION' || connected.has(node.id)));
  setGraph({ nodes, wires });
}

function rotateSelection() {
  if (!board.selection.size) return;
  const next = board.reposition(graph, board.selection, node => ({ ...node, rotation: ((node.rotation || 0) + 1) % 4 }));
  if (!next) { toast('This rotation would bend a straight wire. Redraw that wire with a corner first.'); return; }
  storeUndo(graph);
  graph = next;
  rememberGraph();
  board.draft = null;
  board.setGraph(graph, allModules());
  renderToolbar();
  persist();
}

function copySelection() {
  if (!board.selection.size) return;
  const inside = endpoint => board.selection.has(splitEndpoint(endpoint)[0]);
  clipboard = structuredClone({
    nodes: graph.nodes.filter(node => board.selection.has(node.id)),
    wires: graph.wires.filter(wire => (!wire.from || inside(wire.from)) && (!wire.to || inside(wire.to))),
    pastes: 0,
  });
  renderToolbar();
  toast(`Copied ${clipboard.nodes.length} ${clipboard.nodes.length === 1 ? 'block' : 'blocks'}.`);
}

function relocateWires(wires, ids, shift) {
  const endpoint = reference => {
    const [id, pin] = splitEndpoint(reference);
    return pin ? `${ids.get(id)}.${pin}` : ids.get(id);
  };
  return wires.map(wire => ({
    ...translateWire(wire, shift),
    ...(wire.from && { from: endpoint(wire.from) }),
    ...(wire.to && { to: endpoint(wire.to) }),
  }));
}

function pasteSelection() {
  if (!clipboard) return;
  const allowed = mode === 'campaign' ? new Set(missionRules().allowed) : null;
  const library = allModules();
  if (clipboard.nodes.some(node => !part(node.type, library) || (allowed && node.type !== 'JUNCTION' && !allowed.has(node.type)))) {
    toast('Some copied components are unavailable in this workspace.');
    return;
  }
  const limits = clipboard.nodes.reduce((box, node) => ({ left: Math.min(box.left, node.x), right: Math.max(box.right, node.x), top: Math.min(box.top, node.y), bottom: Math.max(box.bottom, node.y) }), { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity });
  const center = { x: (limits.left + limits.right) / 2, y: (limits.top + limits.bottom) / 2 };
  const viewCenter = board.world({ x: board.width / 2, y: board.height / 2 });
  const offset = (24 * ++clipboard.pastes) / board.zoom;
  const nearView = Math.abs(center.x + offset - viewCenter.x) < board.width / board.zoom * .42 && Math.abs(center.y + offset - viewCenter.y) < board.height / board.zoom * .42;
  const shift = nearView ? { x: offset, y: offset } : { x: viewCenter.x - center.x, y: viewCenter.y - center.y };
  const ids = new Map();
  const nodes = [...graph.nodes];
  for (const node of clipboard.nodes) {
    const id = uid();
    ids.set(node.id, id);
    const taken = nodes.some(other => other.type === node.type && other.label === node.label);
    const label = taken ? uniqueLabel(node.type, nodes) ?? node.label : node.label;
    nodes.push({ ...node, id, label, x: node.x + shift.x, y: node.y + shift.y, fixed: false });
  }
  const wires = relocateWires(clipboard.wires, ids, shift);
  board.selection = new Set(ids.values());
  selectTool('select');
  setGraph({ nodes, wires: [...graph.wires, ...wires] });
}

function selectHit(hit, extend) {
  if (hit.node) {
    const id = hit.node.node.id;
    if (!extend && !board.selection.has(id)) board.selection = new Set([id]);
    else if (extend && board.selection.has(id)) board.selection.delete(id);
    else if (extend) board.selection.add(id);
    if (!extend) board.wiresSelected.clear();
  } else if (hit.wire) {
    if (!extend) { board.selection.clear(); board.wiresSelected.clear(); }
    if (board.wiresSelected.has(hit.wire.index)) board.wiresSelected.delete(hit.wire.index);
    else board.wiresSelected.add(hit.wire.index);
  } else if (!extend) { board.selection.clear(); board.wiresSelected.clear(); }
  renderToolbar();
}

stage.addEventListener('pointerdown', event => {
  if (!graph || event.target.closest('button') || (event.button !== 0 && event.button !== 1 && event.button !== 2)) return;
  if (gesture) return;
  event.preventDefault();
  stage.focus({ preventScroll: true });
  stage.setPointerCapture(event.pointerId);
  const screen = board.fromEvent(event);
  const point = board.world(screen);
  const hit = board.hit(point, tool === 'wire');
  const forcedPan = space || event.button !== 0;
  gesture = { id: event.pointerId, screen, point, hit, pan: { ...board.pan }, kind: 'pan', moved: false, before: graph };
  if (forcedPan) return;
  if (placing) { gesture.kind = 'place'; return; }
  if (tool === 'box' || (event.shiftKey && tool === 'select' && !hit.node && !hit.pin && !board.draft)) {
    gesture.kind = 'marquee';
    gesture.extend = event.shiftKey;
    if (!gesture.extend) { board.selection.clear(); board.wiresSelected.clear(); }
    board.marquee = { a: point, b: point, selected: new Set() };
    board.invalidate();
    return;
  }
  if (hit.tip) {
    gesture.kind = 'wire-start';
    resumeWire(hit.tip.index);
    return;
  }
  if (hit.pin) {
    gesture.kind = 'pin';
    gesture.wasDraft = Boolean(board.draft);
    if (!board.draft) startWire(hit.pin);
    return;
  }
  if (board.draft) { gesture.kind = 'route'; return; }
  if (tool === 'wire' && hit.wire && !hit.node) {
    const branch = board.splitWire(hit.wire, point, uid());
    if (branch) {
      gesture.kind = 'wire-start';
      startBranch(branch);
      return;
    }
  }
  selectHit(hit, event.shiftKey);
  if (hit.node && tool === 'select' && board.selection.has(hit.node.node.id)) {
    gesture.kind = 'node';
    gesture.locked = board.dragAxes(graph, board.selection);
  }
  else if (hit.wire) gesture.kind = 'pick';
});

stage.addEventListener('pointermove', event => {
  const screen = board.fromEvent(event);
  const point = board.world(screen);
  board.pointer = point;
  board.hover = board.hit(point, tool === 'wire');
  if (placing) board.ghost = { type: placing, point };
  if (gesture?.id === event.pointerId) {
    const dx = screen.x - gesture.screen.x;
    const dy = screen.y - gesture.screen.y;
    gesture.moved ||= Math.hypot(dx, dy) >= 4;
    if (gesture.kind === 'pan' && gesture.moved) {
      board.pan = { x: gesture.pan.x + dx, y: gesture.pan.y + dy };
      board.viewChanged();
    } else if (gesture.kind === 'node' && gesture.moved) {
      const shift = { x: gesture.locked.has('x') ? 0 : dx / board.zoom, y: gesture.locked.has('y') ? 0 : dy / board.zoom };
      if ((gesture.locked.has('x') && Math.abs(dx) > 7) || (gesture.locked.has('y') && Math.abs(dy) > 7)) gesture.blocked = true;
      const next = shift.x || shift.y ? board.reposition(gesture.before, board.selection, node => ({ ...node, x: node.x + shift.x, y: node.y + shift.y }), shift) : gesture.before;
      if (next && next !== graph) { graph = next; board.setGraph(graph, allModules()); }
    } else if (gesture.kind === 'marquee') {
      board.marquee.b = point;
      board.marquee.selected = board.within(gesture.point, point);
    }
  } else if (!placing && !board.draft && !space && tool === 'select') stage.style.cursor = board.hover.pin ? 'crosshair' : board.hover.node?.node.type === 'INPUT' ? 'pointer' : board.hover.node ? 'move' : '';
  board.invalidate();
});

stage.addEventListener('pointerup', event => {
  if (gesture?.id !== event.pointerId) return;
  const finished = gesture;
  gesture = null;
  const point = board.world(board.fromEvent(event));
  const hit = board.hit(point, tool === 'wire');
  if (finished.kind === 'place') addComponent(placing, point, event.shiftKey);
  if (finished.kind === 'pin' && hit.pin && (finished.wasDraft || hit.pin.endpoint !== finished.hit.pin.endpoint)) connectWire(hit.pin);
  if (finished.kind === 'wire-start' && finished.moved && hit.pin) connectWire(hit.pin);
  if (finished.kind === 'route' && !finished.moved) {
    const branch = hit.wire && !hit.pin && board.wireStart?.side === 'in' ? board.splitWire(hit.wire, point, uid()) : null;
    if (hit.pin) connectWire(hit.pin);
    else if (branch) {
      board.draft.branch = branch;
      const { id, x, y } = branch.node;
      connectWire({ x, y, endpoint: `${id}.out`, side: 'out', dx: 0, dy: 0 });
    } else addCorner(point);
  }
  if (finished.kind === 'node') {
    if (finished.moved) {
      if (graph !== finished.before) {
        storeUndo(finished.before);
        rememberGraph();
        persist(); renderToolbar();
      }
      if (finished.blocked) toast('Select both ends of a straight wire to move it off its axis.');
    } else if (finished.hit.node.node.type === 'INPUT' && !event.shiftKey) clickInput(finished.hit.node.node);
  }
  if (finished.kind === 'marquee') {
    if (finished.moved) for (const id of board.within(finished.point, point)) board.selection.add(id);
    board.marquee = null;
    selectTool('select');
    renderToolbar();
  }
  board.invalidate();
});

stage.addEventListener('dblclick', event => {
  if (tool !== 'select' || board.draft || event.shiftKey || event.target.closest('button')) return;
  const hit = board.hit(board.world(board.fromEvent(event)));
  const node = hit.node?.node;
  if (hit.pin) return;
  if (['INPUT', 'OUTPUT'].includes(node?.type)) {
    event.preventDefault();
    cancelInputClick(node.id);
    renameComponent(node);
  } else if (!node && hit.wire) {
    event.preventDefault();
    renameWire(hit.wire.index);
  }
});

stage.addEventListener('pointercancel', () => {
  if (gesture?.kind === 'node' && gesture.moved) {
    graph = gesture.before;
    board.setGraph(graph, allModules());
  }
  gesture = null;
  board.marquee = null;
  board.invalidate();
});
stage.addEventListener('pointerleave', () => { board.ghost = null; board.hover = null; board.invalidate(); });
stage.addEventListener('contextmenu', event => event.preventDefault());
stage.addEventListener('wheel', event => { event.preventDefault(); board.zoomAt(board.zoom * Math.exp(-event.deltaY * .0013), board.fromEvent(event)); }, { passive: false });

$('#palette').addEventListener('dragstart', event => {
  const item = event.target.closest('[data-part]');
  if (!item) return;
  event.dataTransfer.setData('application/x-logicforge-component', item.dataset.part);
  event.dataTransfer.effectAllowed = 'copy';
});
stage.addEventListener('dragover', event => {
  if (event.dataTransfer.types.includes('application/x-logicforge-component')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; }
});
stage.addEventListener('drop', event => {
  const type = event.dataTransfer.getData('application/x-logicforge-component');
  if (!type || ![...document.querySelectorAll('[data-part]')].some(item => item.dataset.part === type)) return;
  event.preventDefault();
  addComponent(type, board.world(board.fromEvent(event)));
});

function dialogOpen(kind, title, contents) {
  dialogKind = kind;
  dialog.innerHTML = `<div class="dialog-header"><h2 id="dialog-title">${escape(title)}</h2><button id="dialog-close" class="icon-button" aria-label="Close dialog">${icon('close')}</button></div><div class="dialog-main">${contents}</div>`;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}

dialog.addEventListener('close', () => { dialogKind = null; });
dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });

function refreshTruth() { setContent('truth-full-body', truthTable(levelRows(), level.inputs.length > 6)); }

function showTruth() {
  if (mode !== 'campaign') return showGuide('logic');
  dialogOpen('truth', level.sequential ? 'Test sequence' : 'Live truth table', `<p>${escape(level.title)}. Inputs and outputs are shown in pin order.</p><p><strong>Inputs</strong> ${escape(level.inputs.join(', '))} · <strong>Outputs</strong> ${escape(level.outputs.join(', '))}</p><div class="truth-scroll" id="truth-full-body"></div><div class="dialog-buttons">${action('verify', 'Run tests', 'flask', 'primary')}</div>`);
  refreshTruth();
}

function showGuide(tab = 'logic') {
  const tabs = [['logic', 'Boolean logic'], ['truth', 'Truth tables'], ['wave', 'Timing'], ['pins', 'IC pinouts']];
  const buttons = `<div class="dialog-tabs" role="tablist">${tabs.map(([id, label]) => `<button class="secondary" role="tab" aria-selected="${tab === id}" data-guide="${id}">${label}</button>`).join('')}</div>`;
  const rule = (title, equation, copy) => `<article class="guide-card"><h3>${title}</h3><code>${equation}</code><p>${copy}</p></article>`;
  let contents;
  if (tab === 'logic') contents = `<div class="guide-grid">${rule('De Morgan · NAND', '¬(A ∧ B) = ¬A ∨ ¬B', 'A NAND outputs LOW only when both inputs are HIGH.')}${rule('De Morgan · NOR', '¬(A ∨ B) = ¬A ∧ ¬B', 'A NOR outputs HIGH only when both inputs are LOW.')}${rule('Identity & complement', 'A ∧ 1 = A<br>A ∨ 0 = A<br>A ∧ ¬A = 0<br>A ∨ ¬A = 1', 'A neutral input leaves the other bit unchanged.')}${rule('Inversion', 'A NAND A = ¬A<br>A NOR A = ¬A', 'Tie both inputs to the same signal to build an inverter.')}</div><p><kbd>W</kbd> Wire mode. Click a pin to start, a wire to branch, or an open tip to resume. Click the grid to set a corner. Press <kbd>Enter</kbd> to leave the tip open.</p><p>In Select mode, double-click a wire, input switch, or output LED to rename it.</p><p><kbd>B</kbd> or <kbd>Shift</kbd> + drag to box select. Drag a selected block to move the group. <kbd>Ctrl+C</kbd> copies it and <kbd>Ctrl+V</kbd> pastes it.</p><p><kbd>V</kbd> Select · <kbd>R</kbd> Rotate · <kbd>Space</kbd> + drag to pan · <kbd>Delete</kbd> Delete selection.</p>`;
  if (tab === 'truth') contents = mode === 'campaign' ? `<div class="truth-scroll">${truthTable(levelRows(), level.inputs.length > 6)}</div><div class="dialog-buttons">${action('truth-full', 'Open live table', 'table')}</div>` : '<p>Open a campaign mission to compare a circuit against its complete truth table.</p>';
  if (tab === 'wave') contents = `${rule('Propagation delay', 'Input ─┐   ┌──<br>Output ──┐   ┌', 'Each primitive gate takes one simulated tick. A chip output shows its longest internal path in ticks. An output LED shows the longest path to that LED. A dash indicates that no static delay is available.')}<div class="dialog-buttons">${action('waveform', 'Open waveform viewer', 'pulse')}</div>`;
  if (tab === 'pins') {
    const modules = Object.values(allModules());
    contents = modules.length ? `<div class="guide-grid">${modules.map(module => `<article class="guide-card"><h3>${escape(module.name)}</h3><p>${module.inputs.length} inputs · ${module.outputs.length} outputs</p><button class="secondary" data-pinout="${escape(module.moduleId)}">View pinout</button></article>`).join('')}</div>` : '<p>Verify a mission to unlock its circuit. Its input and output pinout will appear here.</p>';
  }
  dialogOpen('guide', 'Cheatsheet', buttons + contents);
}

function showPinout(id) {
  const module = allModules()[id];
  if (!module) return;
  const list = (title, pins) => `<section class="guide-card"><h3>${title}</h3>${pins.length ? pill(pins.map(pin => pin.label)) : '<p>None</p>'}</section>`;
  const manage = !chipEdit && Object.hasOwn(custom, id);
  const controls = manage
    ? `<button class="secondary" data-edit-chip="${escape(id)}">Edit circuit</button><button class="secondary chip-danger" data-delete-chip="${escape(id)}">Delete chip</button>`
    : '';
  dialogOpen('pinout', module.name, `<div class="package-pins">${list('Inputs · top to bottom', module.inputs)}${list('Outputs · top to bottom', module.outputs)}</div><p>${module.metrics?.gateCount ?? '–'} gates · ${module.metrics?.propagationDelayTicks == null ? 'Stateful circuit' : `${module.metrics.propagationDelayTicks} ticks delay`}</p><div class="dialog-buttons chip-dialog-actions"><button class="secondary" data-export-chip="${escape(id)}">${icon('download', 16)} Export chip</button>${controls}</div>`);
}

function savedChipCircuits(id) {
  return [...Object.values(graphs), ...Object.values(earned), ...Object.values(custom).filter(chip => chip.moduleId !== id)];
}

function pruneChipUndo(matches) {
  for (const queue of histories.values()) {
    queue.undo = queue.undo.filter(circuit => !matches(circuit));
    queue.redo = queue.redo.filter(circuit => !matches(circuit));
  }
  if (clipboard && matches(clipboard)) clipboard = null;
}

function usesChip(circuit, id) {
  return circuit.nodes.some(node => node.type === id);
}

function editChip(id) {
  if (chipEdit || mode !== 'sandbox' || !Object.hasOwn(custom, id)) return;
  const original = custom[id];
  const initial = structuredClone({ nodes: original.nodes, wires: original.wires });
  chipEdit = { original, initial, key: Symbol(id), zoom: board.zoom, pan: { ...board.pan } };
  dialog.close();
  board.selection.clear();
  selectTool('select');
  setGraph(initial, { undo: false, fit: true });
  renderShell();
}

async function finishChipEdit() {
  const { key, zoom, pan } = chipEdit;
  chipEdit = null;
  histories.delete(key);
  delete clockPrograms[key];
  await enter('sandbox');
  board.zoom = zoom;
  board.pan = pan;
  board.viewChanged();
}

function cancelChipEdit() {
  if (graph === chipEdit.initial) {
    finishChipEdit();
    return;
  }
  dialogOpen('discard-chip', 'Discard chip changes?', '<div class="dialog-buttons">' + action('dialog-close-alt', 'Keep editing') + action('discard-chip', 'Discard changes', null, 'primary') + '</div>');
}

function saveChipEdit(original, updated) {
  const id = original.moduleId;
  const retained = new Set([...updated.inputs, ...updated.outputs].map(pin => pin.id));
  const removed = new Set([...original.inputs, ...original.outputs].filter(pin => !retained.has(pin.id)).map(pin => pin.id));
  const usesRemovedPin = circuit => {
    if (!removed.size) return false;
    const instances = new Set(circuit.nodes.filter(node => node.type === id).map(node => node.id));
    return circuit.wires.some(wire => {
      const [from, output] = splitEndpoint(wire.from);
      const [to, input] = splitEndpoint(wire.to);
      return (instances.has(from) && removed.has(output || original.outputs[0]?.id))
        || (instances.has(to) && removed.has(input || original.inputs[0]?.id));
    });
  };
  if (savedChipCircuits(id).some(usesRemovedPin)) throw new Error('Disconnect the pins in use before removing them from this chip.');

  const library = { ...allModules(), [id]: updated };
  const updatedCustom = { ...custom };
  const updatedEarned = { ...earned };
  const dependents = [...Object.values(custom), ...Object.values(earned)]
    .filter(chip => chip !== original && dependencies(chip, library).some(module => module.moduleId === id));
  for (const chip of [updated, ...dependents]) {
    const model = compile(chip, library);
    const destination = Object.hasOwn(earned, chip.moduleId) ? updatedEarned : updatedCustom;
    destination[chip.moduleId] = {
      ...chip,
      metrics: { gateCount: model.gateCount, propagationDelayTicks: model.diagnostics.feedback ? null : model.propagationDelayTicks },
    };
  }
  custom = updatedCustom;
  earned = updatedEarned;
  pruneChipUndo(usesRemovedPin);
}

function deleteChip(id, confirmed = false) {
  if (chipEdit || mode !== 'sandbox' || !Object.hasOwn(custom, id)) return;
  const module = custom[id];
  const inUse = circuit => usesChip(circuit, id);
  if (savedChipCircuits(id).some(inUse)) {
    toast('This chip is in use. Remove its instances from your circuits before deleting it.');
    return;
  }
  if (!confirmed) {
    dialogOpen('delete-chip', 'Delete custom chip?', `<p>Delete <strong>${escape(module.name)}</strong> from Custom chips?</p><div class="dialog-buttons">${action('dialog-close-alt', 'Cancel')}<button class="primary" data-confirm-delete-chip="${escape(id)}">Delete chip</button></div>`);
    return;
  }
  delete custom[id];
  if (placing === id) selectTool('select');
  pruneChipUndo(inUse);
  renderPalette();
  renderJourney();
  renderToolbar();
  persist();
  dialog.close();
  toast(`${module.name} deleted`);
}

function showWaveform() {
  const inputs = graph.nodes.filter(node => node.type === 'INPUT');
  const stored = clockPrograms[keyFor()];
  const namedClock = !graph.nodes.some(node => node.type === 'CLOCK')
    && inputs.find(node => /^(clk|clock)\d*$/i.test(node.label));
  const preferred = stored?.clock ?? namedClock?.id;
  const program = {
    clock: inputs.some(node => node.id === preferred) ? preferred : '',
    cycles: clamp(Math.round(stored?.cycles) || 4, 1, MAX_CLOCK_CYCLES),
    rows: structuredClone(stored?.rows || {}),
  };
  waveform = { zoom: 1, cursor: 1, frozen: null, capture: null, pending: null, edge: 0, inputs, program };
  const clocks = inputs.map(node => `<option value="${escape(node.id)}">${escape(node.displayLabel || node.label || node.id)}</option>`).join('');
  dialogOpen('wave', 'Signal waveforms', `
    <div class="wave-controls">
      <label>Clock source <select class="input" id="wave-clock"><option value="">Clock blocks / reference</option>${clocks}</select></label>
      <label>Cycles <input class="input" id="wave-cycles" type="number" min="1" max="${MAX_CLOCK_CYCLES}" value="${program.cycles}" step="1"></label>
      ${action('wave-run', 'Run capture', 'play', 'primary')}
    </div>
    <details class="wave-program">
      <summary>Program inputs</summary>
      <div class="wave-controls"><label>Change on <select class="input" id="wave-edge"></select></label></div>
      <div id="wave-input-values" class="wave-input-values"></div>
      <p>Hold keeps the last value. For a rising-edge flip-flop, set up data on the preceding falling edge or in Initial values.</p>
    </details>
    <div class="wave-csv">
      <div class="wave-controls">
        ${action('wave-import', 'Import CSV', 'upload')}
        ${action('wave-template', 'Download template')}
        ${action('wave-export', 'Download CSV', 'download')}
        <input id="wave-file" type="file" accept=".csv,text/csv,.txt,text/plain" hidden>
      </div>
      <p>Use <code>tick</code> followed by input names. Blank cells hold their values. Use an input switch for a CSV-driven clock.</p>
    </div>
    <div class="wave-controls">
      <label>Zoom <input class="input" id="wave-zoom" type="range" min="1" max="16" value="1" step="1"></label>
      ${action('wave-freeze', 'Freeze')}${action('wave-live', 'Back to live')}
      <output id="wave-cursor" class="pin-pill"></output>
    </div>
    <div class="wave-wrap"><canvas id="wave-canvas" aria-label="Signal timing diagram"></canvas></div>
    <p id="wave-note" role="status"></p>`);
  $('#wave-clock').value = program.clock;
  $('#wave-file').addEventListener('change', importWaveCsv);
  renderWaveEdges();
  const canvas = $('#wave-canvas');
  canvas.addEventListener('pointermove', event => {
    const rect = canvas.getBoundingClientRect();
    waveform.cursor = clamp((event.clientX - rect.left - waveLeft) / Math.max(1, rect.width - waveLeft - waveRight), 0, 1);
    drawWave();
  });
  drawWave();
}

function renderWaveEdges() {
  const edgeCount = waveform.program.cycles * 2;
  waveform.edge = Math.min(waveform.edge, edgeCount);
  const options = ['<option value="0">Initial values</option>'];
  for (let edge = 1; edge <= edgeCount; edge++) {
    const phase = edge % 2 ? 'rising ↑' : 'falling ↓';
    options.push(`<option value="${edge}">Cycle ${Math.ceil(edge / 2)} · ${phase}</option>`);
  }
  const select = $('#wave-edge');
  select.innerHTML = options.join('');
  select.value = String(waveform.edge);
  renderWaveInputs();
}

function renderWaveInputs() {
  const { edge, inputs, program } = waveform;
  const values = program.rows[edge] || {};
  const inputsHtml = inputs.filter(node => node.id !== program.clock).map(node => {
    const value = values[node.id];
    return `<label class="field">${escape(node.displayLabel || node.label || node.id)}
      <select class="input" data-wave-input="${escape(node.id)}">
        <option value="" ${value == null ? 'selected' : ''}>Hold</option>
        <option value="0" ${value === 0 ? 'selected' : ''}>0 · Low</option>
        <option value="1" ${value === 1 ? 'selected' : ''}>1 · High</option>
      </select></label>`;
  });
  $('#wave-input-values').innerHTML = inputsHtml.join('') || '<p>Add an input switch to program a signal.</p>';
}

function changeWaveProgram(target) {
  const { program } = waveform;
  if (target.id === 'wave-edge') {
    waveform.edge = Number(target.value);
    renderWaveInputs();
    return;
  }
  if (target.id === 'wave-clock') {
    program.clock = target.value;
    renderWaveInputs();
  } else if (target.id === 'wave-cycles') {
    const cycles = clamp(Math.round(Number(target.value)) || program.cycles, 1, MAX_CLOCK_CYCLES);
    target.value = cycles;
    if (cycles === program.cycles) return;
    program.cycles = cycles;
    renderWaveEdges();
  } else if (target.dataset.waveInput) {
    const id = target.dataset.waveInput;
    const row = program.rows[waveform.edge] ??= {};
    if (target.value === '') delete row[id];
    else row[id] = Number(target.value);
  } else return;
  clockPrograms[keyFor()] = program;
  waveform.changed = waveform.pending?.mode === 'clock' || Boolean(waveform.capture && !waveform.capture.csv);
  waveform.error = '';
  persist();
  drawWave();
}

function runWaveCapture() {
  changeWaveProgram($('#wave-cycles'));
  waveform.changed = false;
  const pending = startWaveCapture('clock');
  post('capture', { request: pending.id, graph, modules: allModules(), program: waveform.program });
}

function startWaveCapture(mode) {
  const pending = { id: ++request, mode };
  waveform.pending = pending;
  waveform.error = '';
  drawWave();
  return pending;
}

async function importWaveCsv({ target }) {
  const file = target.files[0];
  target.value = '';
  if (!file || waveform.pending) return;
  const pending = startWaveCapture('csv');
  try {
    if (file.size > 1_000_000) throw new Error('Choose a CSV file of 1 MB or less.');
    const csv = await file.text();
    if (dialogKind !== 'wave' || waveform.pending !== pending) return;
    post('capture', { request: pending.id, graph, modules: allModules(), program: { csv } });
  } catch (error) {
    if (dialogKind !== 'wave' || waveform.pending !== pending) return;
    waveform.pending = null;
    waveform.error = error.message;
    drawWave();
  }
}

function drawWave() {
  const { capture, frozen, pending } = waveform;
  const state = capture || frozen || latestState;
  const canvas = $('#wave-canvas');
  if (!canvas) return;
  const labels = state?.labels || [];
  const history = state?.history || [];
  $('#wave-run').disabled = Boolean(pending);
  $('#wave-import').disabled = Boolean(pending);
  $('#wave-export').disabled = Boolean(pending) || !history.length;
  $('#wave-live').disabled = !capture && !pending;
  const freeze = $('#wave-freeze');
  freeze.disabled = Boolean(capture || pending);
  freeze.textContent = frozen ? 'Resume' : 'Freeze';
  let message = labels.length ? 'Live history. Move across the diagram to inspect a tick.' : 'Add a signal to the circuit or run a clock capture.';
  if (capture) {
    message = capture.csv ? `CSV capture through tick ${capture.tick}`
      : `${capture.cycles} captured ${capture.cycles === 1 ? 'cycle' : 'cycles'} · ${capture.halfPeriod} ticks per half-cycle`;
    if (capture.referenceClock) message += ' · Reference clock only';
    if (capture.truncated) message += ' · Showing the most recent transitions';
  }
  if (waveform.changed) message = 'Program changed. Run a new capture to update the trace.';
  const note = $('#wave-note');
  const status = waveform.error || (pending ? (pending.mode === 'csv' ? 'Capturing CSV inputs…' : 'Capturing clock cycles…') : message);
  if (note.textContent !== status) note.textContent = status;
  const width = canvas.clientWidth;
  const height = Math.max(120, 30 + labels.length * 35);
  const dpr = devicePixelRatio || 1;
  canvas.width = width * dpr; canvas.height = height * dpr;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr);
  ctx.font = '12px Consolas, monospace';
  if (!history.length) { $('#wave-cursor').textContent = 'No samples'; return; }
  const end = capture?.csv ? capture.tick : Math.max((state?.tick || 0) + 1, 6);
  const start = Math.max(history[0].tick, end - Math.max(6, Math.ceil((end - history[0].tick) / waveform.zoom)));
  const plot = Math.max(1, width - waveLeft - waveRight);
  const xAt = tick => waveLeft + (tick - start) / Math.max(1, end - start) * plot;
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = '#45673a';
  ctx.fillStyle = '#b4c29b';
  const divisions = Math.min(5, end - start);
  const step = (end - start) / Math.max(1, divisions);
  for (let i = 0; i <= divisions; i++) {
    const tick = start + Math.round(i * step);
    const x = xAt(tick);
    ctx.beginPath();
    ctx.moveTo(x, 24);
    ctx.lineTo(x, height);
    ctx.stroke();
    ctx.textAlign = i === 0 ? 'left' : i === divisions ? 'right' : 'center';
    ctx.fillText(String(tick), x, 13);
  }
  const sample = Math.round(start + (end - start) * waveform.cursor);
  const cursorX = xAt(sample);
  const atCursor = history.findLast(item => item.tick <= sample) || history[0];
  const first = history.findLast(item => item.tick <= start) || history[0];
  const transitions = history.filter(entry => entry.tick > start);
  for (const [i, label] of labels.entries()) {
    const y = 40 + i * 35;
    ctx.fillStyle = '#c4d4a7'; ctx.textAlign = 'left'; ctx.fillText(`${label} ${symbol(atCursor.values[i])}`, 8, y + 3, waveLeft - 14);
    const yAt = value => y + (value === 1 ? -6 : value === 0 ? 9 : 1);
    let previous = first.values[i];
    ctx.strokeStyle = '#d3f789'; ctx.lineWidth = 1.65;
    ctx.beginPath(); ctx.moveTo(waveLeft, yAt(previous));
    for (const point of transitions) {
      if (point.values[i] === previous) continue;
      ctx.lineTo(xAt(point.tick), yAt(previous));
      previous = point.values[i];
      ctx.lineTo(xAt(point.tick), yAt(previous));
    }
    ctx.lineTo(waveLeft + plot, yAt(previous)); ctx.stroke();
  }
  ctx.strokeStyle = '#ebba78'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(cursorX, 23); ctx.lineTo(cursorX, height); ctx.stroke();
  const clockCapture = capture && !capture.csv;
  const edge = clockCapture && Math.min(capture.cycles * 2, Math.floor(sample / capture.halfPeriod));
  const phase = edge ? ` · Cycle ${Math.ceil(edge / 2)} ${edge % 2 ? '↑' : '↓'}` : clockCapture ? ' · Initial' : '';
  $('#wave-cursor').textContent = `Tick ${sample}${phase}`;
}

async function showBlueprints() {
  dialogOpen('blueprints', 'Blueprint library', `<label class="search-field">${icon('search')}<input id="blueprint-search" type="search" placeholder="Search circuits, tags, or categories" aria-label="Search blueprints"></label><div class="filters" id="blueprint-filters"></div><div class="blueprint-results" id="blueprint-results"><p>Loading blueprints…</p></div>`);
  const list = await catalog;
  if (dialogKind !== 'blueprints') return;
  if (catalogError) { $('#blueprint-results').textContent = catalogError; return; }
  const search = $('#blueprint-search');
  const filters = ['All', ...new Set(list.map(item => item.category))];
  let filter = 'All';
  const refresh = () => {
    const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matching = list.filter(item => (filter === 'All' || item.category === filter) && terms.every(term => [item.name, item.category, ...item.tags, item.summary].join(' ').toLowerCase().includes(term)));
    $('#blueprint-results').innerHTML = matching.map(item => `<article class="blueprint-card"><h3>${escape(item.name)}</h3><p>${escape(item.summary)}</p><div class="pin-list"><span class="tag">${item.metrics.gateCount} gates</span><span class="tag">${item.metrics.propagationDelayTicks == null ? 'Stateful' : `${item.metrics.propagationDelayTicks} ticks`}</span>${item.tags.slice(0, 1).map(tag => `<span class="tag">${escape(tag)}</span>`).join('')}</div><button class="secondary" data-blueprint="${item.moduleId}">${icon('plus', 15)} Place in Sandbox</button></article>`).join('') || '<p>No matching blueprints.</p>';
    for (const button of document.querySelectorAll('[data-category]')) button.setAttribute('aria-pressed', String(button.dataset.category === filter));
  };
  $('#blueprint-filters').innerHTML = filters.map(name => `<button class="secondary" data-category="${escape(name)}">${escape(name)}</button>`).join('');
  $('#blueprint-filters').addEventListener('click', event => {
    const button = event.target.closest('[data-category]');
    if (button) { filter = button.dataset.category; refresh(); }
  });
  search.addEventListener('input', refresh);
  refresh();
  search.focus();
}

async function spawnBlueprint(id) {
  try {
    const reference = await blueprint(id);
    if (mode !== 'sandbox') await enter('sandbox');
    const old = graph;
    const right = old.nodes.reduce((max, node) => Math.max(max, node.x), -Infinity);
    const left = reference.nodes.reduce((min, node) => Math.min(min, node.x), Infinity);
    const offset = old.nodes.length ? right + 245 - left : 0;
    const ids = new Map(reference.nodes.map(node => [node.id, uid()]));
    const nodes = reference.nodes.map(node => ({ ...node, id: ids.get(node.id), x: node.x + offset }));
    const wires = relocateWires(reference.wires, ids, { x: offset, y: 0 });
    board.selection.clear();
    setGraph({ nodes: [...old.nodes, ...nodes], wires: [...old.wires, ...wires] }, { fit: true });
    dialog.close();
    toast(`${reference.name} placed in Sandbox`);
  } catch (error) { toast(error.message); }
}

function makeChip() {
  if (!graph.nodes.length || mode !== 'sandbox') return;
  try {
    const circuit = new Set(graph.nodes.map(node => node.id));
    const selected = new Set(board.selection);
    const modules = allModules();
    const original = chipEdit?.original;
    const reservedPins = [...(original?.inputs || []), ...(original?.outputs || [])].map(pin => pin.id);
    const orderPins = (pins, previous = []) => {
      const positions = new Map(previous.map((pin, index) => [pin.id, index]));
      return pins.map(pin => ({ ...pin })).sort((a, b) => (positions.get(a.id) ?? previous.length) - (positions.get(b.id) ?? previous.length));
    };
    const drafts = new Map();
    const draftFor = nodes => {
      if (!drafts.has(nodes)) {
        const chip = packageSelection(graph, nodes, modules, reservedPins);
        const editable = {
          inputs: orderPins(chip.inputs, original?.inputs),
          outputs: orderPins(chip.outputs, original?.outputs),
        };
        drafts.set(nodes, { chip, editable });
      }
      return drafts.get(nodes);
    };
    let draft = draftFor(circuit);
    const scopeControl = !original && selected.size > 0 && selected.size < circuit.size
      ? '<label class="field package-scope">Package<select class="input" id="chip-scope"><option value="circuit">Entire circuit</option><option value="selected">Selected blocks</option></select></label>'
      : '';
    dialogOpen('package', original ? 'Save chip changes' : 'Make a chip', `<form id="chip-form">
      <div class="package-fields">
        <label class="field">Chip label<input class="input" id="chip-name" required maxlength="50" value="${escape(original?.name || 'Custom chip')}"></label>
        <label class="field">Color<input id="chip-color" class="input" type="color" value="${escape(original?.color || '#78bdfa')}"></label>
      </div>
      ${scopeControl}
      <p class="serve-note">Rename pins and use the controls to set their top-to-bottom layout.</p>
      <div id="pin-editor" class="package-pins"></div>
      <div class="dialog-buttons" style="margin-top:14px"><button class="primary" type="submit">${original ? 'Save changes' : 'Save chip'}</button></div>
    </form>`);
    const editor = $('#pin-editor');
    const render = () => {
      editor.innerHTML = Object.entries(draft.editable).map(([side, pins]) => `<section><h3>${side === 'inputs' ? 'Left · inputs' : 'Right · outputs'}</h3>${pins.map((pin, i) => `<div class="pin-edit"><input class="input" data-pin-side="${side}" data-pin-index="${i}" aria-label="${side} pin ${i + 1}" required maxlength="50" value="${escape(pin.label)}"><button type="button" class="icon-button" title="Move pin up" aria-label="Move pin up" data-move="-1" data-side="${side}" data-index="${i}" ${i ? '' : 'disabled'}><span style="rotate:180deg">${icon('down', 15)}</span></button><button type="button" class="icon-button" title="Move pin down" aria-label="Move pin down" data-move="1" data-side="${side}" data-index="${i}" ${i === pins.length - 1 ? 'disabled' : ''}>${icon('down', 15)}</button></div>`).join('') || '<p>None</p>'}</section>`).join('');
    };
    const scope = $('#chip-scope');
    scope?.addEventListener('change', () => {
      try {
        draft = draftFor(scope.value === 'selected' ? selected : circuit);
        render();
      } catch (error) {
        scope.value = draft === drafts.get(selected) ? 'selected' : 'circuit';
        toast(error.message);
      }
    });
    editor.addEventListener('input', ({ target }) => {
      const { pinSide, pinIndex } = target.dataset;
      if (pinSide) draft.editable[pinSide][Number(pinIndex)].label = target.value;
    });
    editor.addEventListener('click', event => {
      const control = event.target.closest('[data-move]');
      if (!control) return;
      const stack = draft.editable[control.dataset.side];
      const index = Number(control.dataset.index);
      const destination = index + Number(control.dataset.move);
      [stack[index], stack[destination]] = [stack[destination], stack[index]];
      render();
      editor.querySelector(`[data-pin-side="${control.dataset.side}"][data-pin-index="${destination}"]`).focus();
    });
    $('#chip-form').addEventListener('submit', event => {
      event.preventDefault();
      const name = $('#chip-name').value.trim();
      const { chip, editable } = draft;
      if (!name || [...editable.inputs, ...editable.outputs].some(pin => !pin.label.trim())) { toast('Enter a chip label and a name for each pin.'); return; }
      const moduleId = original?.moduleId ?? `custom-${uid()}`;
      const inputs = editable.inputs.map(pin => ({ ...pin, label: pin.label.trim() }));
      const outputs = editable.outputs.map(pin => ({ ...pin, label: pin.label.trim() }));
      const labels = new Map([...inputs, ...outputs].map(pin => [pin.id, pin.label]));
      const nodes = chip.nodes.map(node => labels.has(node.id) ? { ...node, label: labels.get(node.id) } : node);
      const updated = { ...chip, inputs, outputs, nodes, moduleId, name, color: $('#chip-color').value, category: 'Custom' };
      if (original) {
        try {
          saveChipEdit(original, updated);
        } catch (error) {
          toast(error.message);
          return;
        }
        dialog.close();
        finishChipEdit();
        toast(`${name} updated`);
        return;
      }
      custom[moduleId] = updated;
      renderPalette(); renderJourney(); persist();
      dialog.close();
      toast(`${name} saved in Custom chips`);
    });
    render();
    $('#chip-name').select();
  } catch (error) { toast(error.message); }
}

function editLabel(title, current, save, required = true, help = '') {
  dialogOpen('rename', title, `<form id="rename-form"><label class="field">Label<input class="input" id="new-label" value="${escape(current)}" maxlength="50" ${required ? 'required' : ''}></label>${help ? `<p>${help}</p>` : ''}<div class="dialog-buttons" style="margin-top:14px"><button class="primary" type="submit">Save label</button></div></form>`);
  $('#rename-form').addEventListener('submit', event => {
    event.preventDefault();
    const label = $('#new-label').value.trim();
    if (required && !label) return;
    save(label);
    dialog.close();
  });
  $('#new-label').select();
}

function renameComponent(node) {
  const displayOnly = mode === 'campaign' && node.fixed;
  const current = node.displayLabel || node.label || part(node.type, allModules()).name;
  editLabel('Rename component', current, label => {
    const nodes = graph.nodes.map(item => {
      if (item.id !== node.id) return item;
      if (displayOnly) return { ...item, displayLabel: label };
      return { ...item, label, displayLabel: undefined };
    });
    setGraph({ ...graph, nodes });
  }, true, displayOnly ? `Mission tests use the pin name ${escape(node.label)}.` : '');
}

function renameWire(index) {
  const wire = graph.wires[index];
  editLabel('Rename wire', wire.label || '', label => {
    const wires = graph.wires.map((item, i) => i === index ? { ...item, label: label || undefined } : item);
    setGraph({ ...graph, wires }, { selectedWire: index });
  }, false);
}

function renameSelection() {
  const node = graph.nodes.find(item => board.selection.has(item.id));
  if (mode === 'sandbox' && board.selection.size === 1 && node && node.type !== 'JUNCTION') renameComponent(node);
}

function exportWorkspace() {
  const library = allModules();
  const modules = new Map([...dependencies(graph, library), ...Object.values(custom), ...Object.values(custom).flatMap(module => dependencies(module, library))].map(item => [item.moduleId, item]));
  download({ version: 1, kind: 'workspace', graph, modules: [...modules.values()] }, 'logicforge-sandbox');
  toast('Workspace exported as JSON');
}

$('#import-file').addEventListener('change', async ({ target }) => {
  const file = target.files[0];
  target.value = '';
  if (!file) return;
  try {
    if (file.size > 20_000_000) throw new Error('Choose a netlist smaller than 20 MB.');
    const raw = JSON.parse(await file.text());
    const result = prepareImport(raw, allModules(), mode === 'sandbox');
    if (mode !== 'sandbox') await enter('sandbox');
    custom = { ...custom, ...result.modules };
    if (result.graph) setGraph(result.graph, { fit: true });
    renderPalette(); renderJourney(); persist();
    toast(result.graph ? 'Circuit imported into Sandbox' : 'Chip added to Custom chips');
  } catch (error) { toast(`Import failed. ${error.message}`); }
});

function confirmReset() {
  dialogOpen('reset', mode === 'campaign' ? 'Reset this mission?' : chipEdit ? 'Clear chip canvas?' : 'Clear Sandbox?', `<p>You can undo this from the editor toolbar.</p><div class="dialog-buttons">${action('dialog-close-alt', 'Cancel')}${action('confirm-reset', mode === 'campaign' ? 'Reset mission' : 'Clear workspace', 'reset', 'primary')}</div>`);
}

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || button.disabled || !graph) return;
  const { mode: nextMode, part: type, level: stageId, tier, guide, pinout, blueprint: blueprintId, exportChip, editChip: editId, deleteChip: deleteId, confirmDeleteChip: confirmDeleteId } = button.dataset;
  if (nextMode) { if (mode !== nextMode) enter(nextMode); return; }
  if (type) { selectTool(placing === type ? 'select' : 'place', placing === type ? undefined : type); return; }
  if (stageId) { const index = levels.findIndex(item => item.id === stageId); if (unlocked(index)) enter('campaign', levels[index]); return; }
  if (tier) { const number = Number(tier); expanded.set(number, !expanded.get(number)); renderJourney(); return; }
  if (guide) { showGuide(guide); return; }
  if (pinout) { showPinout(pinout); return; }
  if (editId) { editChip(editId); return; }
  if (deleteId || confirmDeleteId) { deleteChip(deleteId || confirmDeleteId, Boolean(confirmDeleteId)); return; }
  if (blueprintId) { button.disabled = true; spawnBlueprint(blueprintId).finally(() => { button.disabled = false; }); return; }
  if (exportChip) {
    const library = allModules();
    const module = library[exportChip];
    download({ ...module, modules: dependencies(module, library) }, module.name);
    return;
  }
  switch (button.id) {
    case 'select-tool': selectTool('select'); break;
    case 'box-tool': selectTool(tool === 'box' ? 'select' : 'box'); break;
    case 'wire-tool': selectTool(tool === 'wire' ? 'select' : 'wire'); break;
    case 'undo': restore('undo'); break;
    case 'redo': restore('redo'); break;
    case 'rotate': rotateSelection(); break;
    case 'copy': copySelection(); break;
    case 'paste': pasteSelection(); break;
    case 'delete': deleteSelection(); break;
    case 'zoom-out': board.zoomAt(board.zoom / 1.2); break;
    case 'zoom-in': board.zoomAt(board.zoom * 1.2); break;
    case 'zoom-readout': board.zoomAt(1); break;
    case 'fit': board.fit(); break;
    case 'running': running = !running; post('running', { value: running }); renderRunning(); break;
    case 'step': running = false; post('step'); renderRunning(); break;
    case 'waveform': showWaveform(); break;
    case 'guide': showGuide(); break;
    case 'truth-full': showTruth(); break;
    case 'verify': runTests(); break;
    case 'hint': hints.set(level.id, ((hints.get(level.id) ?? -1) + 1) % level.hints.length); updateInspector(); $('#hint').focus(); break;
    case 'next-level': enter('campaign', levels[levels.indexOf(level) + 1]); break;
    case 'blueprints-nav': showBlueprints(); break;
    case 'import': $('#import-file').click(); break;
    case 'export': exportWorkspace(); break;
    case 'label-node': renameSelection(); break;
    case 'package': makeChip(); break;
    case 'cancel-chip-edit': cancelChipEdit(); break;
    case 'discard-chip': dialog.close(); finishChipEdit(); break;
    case 'reset': confirmReset(); break;
    case 'confirm-reset': board.selection.clear(); setGraph(mode === 'campaign' ? starter(level, level.id === 'not') : empty(), { fit: true }); dialog.close(); break;
    case 'dialog-close': case 'dialog-close-alt': dialog.close(); break;
    case 'wave-freeze': waveform.frozen = waveform.frozen ? null : latestState; drawWave(); break;
    case 'wave-run': runWaveCapture(); break;
    case 'wave-import': $('#wave-file').click(); break;
    case 'wave-template': {
      const inputs = graph.nodes.filter(node => node.type === 'INPUT');
      downloadFile(waveCsvTemplate(inputs), 'logicforge-inputs.csv', 'text/csv;charset=utf-8');
      break;
    }
    case 'wave-export': downloadFile(waveTraceCsv(waveform.capture || waveform.frozen || latestState), 'logicforge-waveforms.csv', 'text/csv;charset=utf-8'); break;
    case 'wave-live':
      Object.assign(waveform, { capture: null, frozen: null, pending: null, changed: false, error: '' });
      drawWave();
      break;
    default: break;
  }
});

document.addEventListener('change', ({ target }) => {
  if (dialogKind === 'wave') changeWaveProgram(target);
  if (target.id !== 'clock-hz') return;
  frequency = clamp(Math.round(Number(target.value) || 1), 1, 10_000_000);
  target.value = frequency;
  post('frequency', { value: frequency });
  persist();
});

document.addEventListener('input', ({ target }) => {
  if (dialogKind === 'wave' && target.id === 'wave-cycles' && target.value && target.validity.valid) changeWaveProgram(target);
  if (target.id === 'component-search') {
    renderPalette();
    $('#palette').scrollLeft = 0;
  }
  if (target.id === 'wave-zoom') { waveform.zoom = Number(target.value); drawWave(); }
});

$('.brand').addEventListener('click', event => { event.preventDefault(); if (mode !== 'campaign') enter('campaign'); });

document.addEventListener('keydown', event => {
  const key = event.key.toLowerCase();
  const editing = event.target.closest('input,textarea,select,[contenteditable="true"]');
  if (!graph || editing) return;
  if ((key === 'h' && !event.ctrlKey && !event.metaKey) || (key === 'tab' && (event.target === stage || event.target === document.body) && !event.shiftKey && !dialog.open)) {
    event.preventDefault();
    if (dialog.open) dialog.close(); else showGuide();
    return;
  }
  if (dialog.open) return;
  const command = event.ctrlKey || event.metaKey;
  if (command && key === 'z') { event.preventDefault(); restore(event.shiftKey ? 'redo' : 'undo'); }
  else if (command && key === 'y') { event.preventDefault(); restore('redo'); }
  else if (command && key === 'a' && event.target === stage) { event.preventDefault(); board.selection = new Set(graph.nodes.map(node => node.id)); renderToolbar(); }
  else if (command && key === 'c' && board.selection.size && window.getSelection()?.isCollapsed) { event.preventDefault(); copySelection(); }
  else if (command && key === 'v' && clipboard) { event.preventDefault(); pasteSelection(); }
  else if (!command && key === 'v') selectTool('select');
  else if (!command && key === 'b') selectTool('box');
  else if (!command && key === 'w') selectTool('wire');
  else if (!command && key === 'r') rotateSelection();
  else if (!command && key === 'enter' && board.draft && !gesture) { event.preventDefault(); leaveWireOpen(); }
  else if (key === 'escape') selectTool('select');
  else if (key === 'delete' || key === 'backspace') { event.preventDefault(); deleteSelection(); }
  else if (key === ' ' && event.target === stage) { event.preventDefault(); space = true; syncTools(); }
});
document.addEventListener('keyup', event => { if (event.key === ' ' && space) { space = false; syncTools(); } });
window.addEventListener('blur', () => { if (space) { space = false; syncTools(); } });

await enter(mode);
if (navigator.serviceWorker) navigator.serviceWorker.register('./sw.js').catch(error => console.warn('Offline cache unavailable', error));
