const andBody = 'M-14 -13 H0 A17 13 0 0 1 0 13 H-14 Z M-27 -7 H-14 M-27 7 H-14';
const orBody = 'M-16 -13 C-1 -14 11 -10 18 0 C11 10 -1 14 -16 13 Q-6 0 -16 -13 Z';
const orInputs = 'M-27 -7 H-12.5 M-27 7 H-12.5';
const xorInputs = 'M-27 -7 H-18.5 M-27 7 H-18.5 M-22 -13 Q-12 0 -22 13';
const triangle = 'M-13 -13 L16 0 L-13 13 Z M-27 0 H-13';
const bubble = center => `M${center - 3} 0 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0 Z M${center + 3} 0 H27`;

export const gateSymbols = {
  AND: `${andBody} M17 0 H27`, NAND: `${andBody} ${bubble(20)}`,
  OR: `${orBody} ${orInputs} M18 0 H27`, NOR: `${orBody} ${orInputs} ${bubble(21)}`,
  XOR: `${orBody} ${xorInputs} M18 0 H27`, XNOR: `${orBody} ${xorInputs} ${bubble(21)}`,
  NOT: `${triangle} ${bubble(19)}`, BUF: `${triangle} M16 0 H27`,
};

export function gateKind(type) {
  if (Object.hasOwn(gateSymbols, type)) return type;
  return /^earned-(and|or|not|xor|xnor)$/.exec(type)?.[1].toUpperCase();
}

const paths = {
  brand: '<path d="M3 12h5l3-7 4 14 3-7h3"/>',
  chip: '<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/><rect x="9.5" y="9.5" width="5" height="5" rx=".7"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  book: '<path d="M12 6a7 7 0 0 0-9-1v13a8 8 0 0 1 9 1m0-13a7 7 0 0 1 9-1v13a8 8 0 0 0-9 1m0-13v13"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.6 2.6 0 1 1 4 2.2c-1.1.6-1.5 1.2-1.5 2.3m0 3h.01"/>',
  component: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M17 14v6m-3-3h6"/>',
  cursor: '<path d="m5 3 14 9-7 1.4L9 20 5 3Z"/>',
  marquee: '<rect x="4" y="5" width="16" height="14" rx="1.5" stroke-dasharray="3 2.5"/>',
  wire: '<path d="M7 6h8a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h8"/><circle cx="5" cy="6" r="2"/><circle cx="19" cy="18" r="2"/>',
  undo: '<path d="M8 5 3 10l5 5m-5-5h12a5 5 0 0 1 5 5v3"/>',
  redo: '<path d="m16 5 5 5-5 5m5-5H9a5 5 0 0 0-5 5v3"/>',
  trash: '<path d="M4 7h16m-14 0 1 13h10l1-13M9 7V4h6v3m-5 3v6m4-6v6"/>',
  minus: '<path d="M5 12h14"/>', plus: '<path d="M5 12h14m-7-7v14"/>',
  fit: '<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
  pause: '<path d="M9 5v14m6-14v14"/>', play: '<path d="m8 5 11 7-11 7Z"/>',
  step: '<path d="m5 6 9 6-9 6V6Zm13 0v12"/>',
  pulse: '<path d="M3 14h4V7h5v10h5v-5h4"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  grid: '<path d="M6 6h.01M12 6h.01M18 6h.01M6 12h.01M12 12h.01M18 12h.01M6 18h.01M12 18h.01M18 18h.01" stroke-width="2.8"/>',
  flag: '<path d="M5 21V4m0 1c5-5 10 4 15 0v10c-5 4-10-5-15 0"/>',
  lock: '<rect x="6" y="10" width="12" height="10" rx="2"/><path d="M9 10V7a3 3 0 0 1 6 0v3"/>',
  pin: '<path d="M3 12h5m8 0h5"/><circle cx="12" cy="12" r="4"/>',
  switch: '<rect x="2.5" y="7" width="19" height="10" rx="5"/><circle cx="16" cy="12" r="2.5" fill="currentColor" stroke="none"/>',
  led: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  close: '<path d="m6 6 12 12m0-12L6 18"/>',
  search: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="m15 15 4 4"/>',
  bulb: '<path d="M8 17v-2a6 6 0 1 1 8 0v2m-8 0h8m-7 4h6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><path d="M12 12h.01"/>',
  flask: '<path d="M9 3h6m-5 0v7L5 19a1 1 0 0 0 1 2h12a1 1 0 0 0 1-2l-5-9V3M8 15h8"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/>',
  warning: '<path d="M11 4 3 18a1 1 0 0 0 1 2h16a1 1 0 0 0 1-2L13 4a1 1 0 0 0-2 0Zm1 5v4m0 3h.01"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 16v4h16v-4"/>',
  download: '<path d="M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4"/>',
  reset: '<path d="M5 9a8 8 0 1 1 1 9M5 4v5h5"/>',
  rotate: '<path d="M19 10a7 7 0 0 0-13-3m13-3v6h-6"/><rect x="6.5" y="10.5" width="10" height="10" rx="2" transform="rotate(22 11.5 15.5)"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  paste: '<rect x="8" y="3" width="8" height="5" rx="1.5"/><path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M8 13h8m-8 4h6"/>',
  mouse: '<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 6v4"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14.5h18M9 9v11m6-11v11"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};

export function icon(name, size = 18) {
  const gate = gateSymbols[name.toUpperCase()];
  if (gate) return `<svg width="${size}" height="${size}" viewBox="-30 -17 60 34" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${gate}"/></svg>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.chip}</svg>`;
}

export function partIcon(type) {
  return gateKind(type)?.toLowerCase() || ({ INPUT: 'switch', OUTPUT: 'led', CLOCK: 'clock', ANALYZER: 'pulse', HEX: 'grid', CONST0: 'pin', CONST1: 'pin' })[type] || 'chip';
}
