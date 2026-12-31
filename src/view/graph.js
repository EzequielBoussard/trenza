import { t } from '../i18n.js';

// Símbolos de la convención de diagramas de red: 4 flechas para el router, 2 opuestas para
// el switch.
export const CATEGORY_GLYPHS = {
  router: 'M3 12h18M12 3v18M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3',
  switch: 'M4 9h16M20 9l-3-3M20 9l-3 3M20 15H4M4 15l3-3M4 15l3 3',
  wireless: 'M12 18h.01M8.5 14.5a5 5 0 0 1 7 0M5.5 11.5a9 9 0 0 1 13 0',
  server: 'M4 6h16v5H4zM4 13h16v5H4zM7.5 8.5h.01M7.5 15.5h.01',
  endpoint: 'M4 6h16v9H4zM9 19h6M12 15v4',
  cloud: 'M7 17a4 4 0 0 1 .5-8 5 5 0 0 1 9.5 1.5 3.5 3.5 0 0 1-.5 6.5z',
  security: 'M12 4l7 3v5c0 4-3 6.5-7 8-4-1.5-7-4-7-8V7z',
  iot: 'M8 8h8v8H8zM10 5v3M14 5v3M10 16v3M14 16v3M5 10h3M5 14h3M16 10h3M16 14h3',
  infrastructure: 'M6 4h12v16H6zM9 8h6M9 12h6M9 16h6',
  other: 'M5 5h14v14H5z',
};

// De la puerta hacia adentro: así se lee la red, desde la salida a Internet hasta los equipos.
export const CATEGORY_ORDER = [
  'cloud', 'router', 'security', 'switch', 'wireless', 'server', 'endpoint', 'iot', 'other', 'infrastructure',
];

// Por tipo y por nombre, con los números como números: PC2 antes que PC10.
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const byKindAndName = (a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category)
  || names.compare(a.name, b.name);

// Una local del enlace (FE80, 169.254) no dice en qué red está el equipo: va sólo si no hay otra.
export function firstAddress(device) {
  const known = device.interfaces.flatMap((entry) => entry.addresses).filter((own) => !own.pending);
  const shown = known.find((own) => !/^(fe[89ab]|169\.254\.)/i.test(own.address)) ?? known[0];
  return shown?.address.split(' ')[0] ?? '';
}

// Primero lo que se ve escrito, para que quien maneja por voz pueda nombrarlo.
export function spokenName(device) {
  return [device.name, firstAddress(device), t(`category.${device.category}`)].filter(Boolean).join(', ');
}

// Colores del código T568B: el pleno para el contorno y el pálido para el símbolo.
export const CATEGORY_THREADS = {
  router: ['orange', 'orange-pale'],
  switch: ['blue', 'blue-pale'],
  wireless: ['green', 'green-pale'],
  server: ['brown', 'brown-pale'],
  endpoint: ['blue-pale', 'blue-pale'],
  cloud: ['brown-pale', 'brown-pale'],
  security: ['orange-pale', 'orange-pale'],
  iot: ['green-pale', 'green-pale'],
  infrastructure: ['neutral', 'neutral-pale'],
  other: ['neutral', 'neutral-pale'],
};

const WIRING_THREADS = {
  eStraightThrough: 'orange',
  eCrossOver: 'green',
  eFiber: 'blue',
  eSerial: 'brown',
  eConsole: 'neutral',
  eCoaxial: 'brown',
  ePhone: 'neutral',
};

const MEDIA_THREADS = {
  eCopper: 'orange',
  eFiber: 'blue',
  eSerial: 'brown',
  eWireless: 'neutral',
  eCoaxial: 'brown',
  ePhone: 'neutral',
};

export const LEGEND_ENTRIES = [
  { thread: 'orange', key: 'legend.straight' },
  { thread: 'green', key: 'legend.crossover' },
  { thread: 'blue', key: 'legend.fiber' },
  { thread: 'brown', key: 'legend.serial' },
  { thread: 'neutral', key: 'legend.other' },
];

export function threadFor(link) {
  return WIRING_THREADS[link.wiring] || MEDIA_THREADS[link.media] || 'neutral';
}

// Un enlace se dibuja como un par de hilos, corridos en perpendicular a cada lado de su recta.
const STRAND_OFFSET = 1.6;

export function strandsOf(from, to) {
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const x = ((from.y - to.y) / length) * STRAND_OFFSET;
  const y = ((to.x - from.x) / length) * STRAND_OFFSET;
  return [
    { x1: from.x + x, y1: from.y + y, x2: to.x + x, y2: to.y + y },
    { x1: from.x - x, y1: from.y - y, x2: to.x - x, y2: to.y - y },
  ];
}

// Variables CSS que se leen para exportar con los mismos colores que la pantalla.
const PALETTE_NAMES = [
  'orange', 'orange-pale', 'green', 'green-pale', 'blue', 'blue-pale',
  'brown', 'brown-pale', 'neutral', 'neutral-pale',
  'ground', 'surface', 'raised', 'line', 'text', 'text-muted', 'text-faint',
];

// Para leer los colores de otro tema se cambia el atributo del elemento raíz y se restaura
// en el mismo turno, sin que el navegador llegue a repintar.
export function readPalette(theme) {
  const root = document.documentElement;
  const previous = root.getAttribute('data-theme');
  const borrowed = theme !== undefined && theme !== previous;
  if (borrowed) root.setAttribute('data-theme', theme);

  try {
    const styles = getComputedStyle(root);
    return Object.fromEntries(PALETTE_NAMES.map((name) => [name, styles.getPropertyValue(`--${name}`).trim()]));
  } finally {
    if (borrowed) {
      if (previous === null) root.removeAttribute('data-theme');
      else root.setAttribute('data-theme', previous);
    }
  }
}

export function selectVisible(model, showInfrastructure) {
  const devices = showInfrastructure
    ? model.devices
    : model.devices.filter((device) => device.category !== 'infrastructure');
  const present = new Set(devices.map((device) => device.id));
  const links = model.links.filter((link) => present.has(link.from) && present.has(link.to));
  return { devices, links };
}

// El recorrido con menos cables entre 2 equipos, con el puerto por el que entra y sale de cada
// uno. Sigue los cables: si el tráfico pasa o no depende de cómo esté configurado cada router.
export function cablePath(devicesById, fromId, toId) {
  if (!devicesById.has(fromId) || !devicesById.has(toId)) return null;
  const reachedBy = new Map([[fromId, null]]);
  const queue = [fromId];
  for (let at = 0; at < queue.length && !reachedBy.has(toId); at++) {
    for (const link of devicesById.get(queue[at]).links) {
      if (reachedBy.has(link.peerId) || !devicesById.has(link.peerId)) continue;
      reachedBy.set(link.peerId, { from: queue[at], out: link.port, in: link.peerPort });
      queue.push(link.peerId);
    }
  }
  if (!reachedBy.has(toId)) return null;

  const steps = [{ id: toId, in: '', out: '' }];
  for (let step = reachedBy.get(toId); step; step = reachedBy.get(steps[0].id)) {
    steps[0].in = step.in;
    steps.unshift({ id: step.from, in: '', out: step.out });
  }
  return steps;
}

const TRAY_SLOT = 160;
const TRAY_ROW_HEIGHT = 96;
const TRAY_HEADING = 26;

// A menos de STACKED unidades los iconos se tapan también en Packet Tracer, y separar las
// etiquetas pediría un lienzo varias veces más grande. Se apartan hasta APART sobre su recta.
const STACKED = 24;
const APART = 48;

export function unstack(devices) {
  const moved = new Map();
  const at = (device) => moved.get(device.id) ?? device;
  for (let pass = 0; pass < 4; pass++) {
    const cells = new Map();
    for (const device of devices) {
      const { x, y } = at(device);
      const key = `${Math.floor(x / APART)},${Math.floor(y / APART)}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(device);
    }

    let changed = false;
    for (const a of devices) {
      const p = at(a);
      const column = Math.floor(p.x / APART);
      const row = Math.floor(p.y / APART);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          for (const b of cells.get(`${column + dx},${row + dy}`) ?? []) {
            if (b.id <= a.id) continue;
            const q = at(b);
            const distance = Math.hypot(q.x - p.x, q.y - p.y);
            if (distance >= STACKED) continue;
            const [ux, uy] = distance > 0 ? [(q.x - p.x) / distance, (q.y - p.y) / distance] : [0, 1];
            const push = (APART - distance) / 2;
            moved.set(a.id, { x: p.x - ux * push, y: p.y - uy * push });
            moved.set(b.id, { x: q.x + ux * push, y: q.y + uy * push });
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }
  if (moved.size === 0) return devices;
  return devices.map((device) => (moved.has(device.id) ? { ...device, ...moved.get(device.id) } : device));
}

// Aparta los equipos sin enlaces que quedaron fuera del rectángulo de la red: uno solo a
// 3900 unidades achicaría todo el resto.
export function partitionDevices(devices, links) {
  const connected = new Set(links.flatMap((link) => [link.from, link.to]));
  const wired = devices.filter((device) => connected.has(device.id));
  if (wired.length < 2) return { placed: unstack(devices), stray: [] };

  const { minX, minY, spanX, spanY } = measureBounds(wired);
  const slackX = spanX * 0.15;
  const slackY = spanY * 0.15;

  const placed = [];
  const stray = [];
  for (const device of devices) {
    const apart = !connected.has(device.id)
      && (device.x < minX - slackX || device.x > minX + spanX + slackX
        || device.y < minY - slackY || device.y > minY + spanY + slackY);
    (apart ? stray : placed).push(device);
  }
  return { placed: unstack(placed), stray };
}

export function trayPlan(stray, availableWidth) {
  if (stray.length === 0) return { columns: 0, rows: 0, height: 0 };
  const columns = Math.max(1, Math.min(stray.length, Math.floor(availableWidth / TRAY_SLOT)));
  const rows = Math.ceil(stray.length / columns);
  return { columns, rows, height: rows * TRAY_ROW_HEIGHT + TRAY_HEADING };
}

export function trayPositions(stray, plan, { x, y, width }) {
  const positions = new Map();
  stray.forEach((device, index) => {
    const row = Math.floor(index / plan.columns);
    const column = index % plan.columns;
    const inRow = Math.min(plan.columns, stray.length - row * plan.columns);
    const left = x + (width - inRow * TRAY_SLOT) / 2 + TRAY_SLOT / 2;
    positions.set(device.id, {
      x: left + column * TRAY_SLOT,
      y: y + TRAY_HEADING + row * TRAY_ROW_HEIGHT + 30,
    });
  });
  return positions;
}

// Sin Math.min(...xs): se llama una vez por ancho probado y el spread arma arreglos.
export function measureBounds(devices) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const device of devices) {
    if (device.x < minX) minX = device.x;
    if (device.x > maxX) maxX = device.x;
    if (device.y < minY) minY = device.y;
    if (device.y > maxY) maxY = device.y;
  }

  return { minX, minY, maxX, maxY, spanX: maxX - minX || 1, spanY: maxY - minY || 1 };
}

// Cuánto puede estirarse un eje respecto del otro para llenar el marco sin franjas vacías.
export const LAYOUT_STRETCH = 1.75;

// Con stretch = 1 se conserva la proporción de la red; por encima de 1 se estira hasta
// llenar el rectángulo.
export function projectIntoRect(devices, rect, { stretch = 1 } = {}) {
  const { minX, minY, spanX, spanY } = measureBounds(devices);
  const fit = Math.min(rect.width / spanX, rect.height / spanY);
  const scaleX = Math.min(rect.width / spanX, fit * stretch);
  const scaleY = Math.min(rect.height / spanY, fit * stretch);
  const offsetX = rect.x + (rect.width - spanX * scaleX) / 2;
  const offsetY = rect.y + (rect.height - spanY * scaleY) / 2;

  return new Map(
    devices.map((device) => [
      device.id,
      { x: (device.x - minX) * scaleX + offsetX, y: (device.y - minY) * scaleY + offsetY },
    ]),
  );
}

// Medidas desde el centro del equipo. discRadius tiene que ser el del halo dibujado,
// y nameTop no puede ser menor que discRadius.
const LABEL_GEOMETRY = {
  discRadius: 26,
  nameTop: 26,
  nameBottom: 46,
  addressTop: 47,
  addressBottom: 59,
  gap: 5,
};

// Tipografía de las etiquetas, compartida por visor y exporte. La dirección es la caja más
// ancha y fija la separación entre equipos: por eso va en condensada.
export const LABEL_TYPE = {
  nameSize: 20,
  addressSize: 11,
  nameBaseline: 41,
  addressBaseline: 57,
};

// Tienen que coincidir con las de styles.css, alternativas incluidas.
const CONDENSED = "'IBM Plex Sans Condensed', 'Arial Narrow', system-ui, sans-serif";
const LABEL_FONT = `600 ${LABEL_TYPE.nameSize}px ${CONDENSED}`;
export const ADDRESS_FONT = `500 ${LABEL_TYPE.addressSize}px ${CONDENSED}`;

// Los equipos que arman la red llevan el nombre más grande, como las ciudades de un mapa: con la
// red entera a la vista se lee la estructura sin acercarse. La dirección baja lo que crece el nombre.
const HUB_CATEGORIES = new Set(['cloud', 'router', 'security', 'switch', 'wireless', 'server']);
const HUB_NAME_SIZE = 34;
const HUB_GROWTH = HUB_NAME_SIZE - LABEL_TYPE.nameSize;
const HUB_FONT = `600 ${HUB_NAME_SIZE}px ${CONDENSED}`;

// Se destacan si son pocos: con casi todos centrales, agrandarlos a todos sólo agranda el dibujo.
const HUB_SHARE = 0.25;

export function hubsStandOut(devices) {
  const hubs = devices.filter((device) => HUB_CATEGORIES.has(device.category)).length;
  return hubs <= devices.length * HUB_SHARE;
}

export function labelLinesOf(device, hubs) {
  const grow = hubs && HUB_CATEGORIES.has(device.category) ? HUB_GROWTH : 0;
  return {
    grow,
    font: grow ? HUB_FONT : LABEL_FONT,
    nameBaseline: LABEL_TYPE.nameBaseline + Math.round(grow * 0.75),
    addressBaseline: LABEL_TYPE.addressBaseline + grow,
  };
}

// document.fonts.ready no carga una familia que nadie pidió todavía, así que se piden por
// nombre. Sin esto un exporte hecho antes del primer dibujado mide con la alternativa.
export async function labelFontsReady() {
  if (!document.fonts) return;
  try {
    await Promise.all([document.fonts.load(LABEL_FONT), document.fonts.load(ADDRESS_FONT)]);
  } catch {
    // Si no cargan se dibuja con la alternativa, y se mide con ella.
  }
}

// Cada texto se mide una vez: la búsqueda del ancho reparte la red decenas de veces. Uno por vista
// o por exporte, con su `hubs`: en el módulo se quedaría con medidas de antes de las fuentes.
export function labelMeasurer({ hubs = false } = {}) {
  const context = document.createElement('canvas').getContext('2d');
  const measured = (font) => {
    const widths = new Map();
    return (text) => {
      if (!widths.has(text)) {
        context.font = font;
        widths.set(text, context.measureText(text).width);
      }
      return widths.get(text);
    };
  };
  return {
    context, hubs, nameWidth: measured(LABEL_FONT), hubWidth: measured(HUB_FONT), addressWidth: measured(ADDRESS_FONT),
  };
}

// Nombre y dirección se mueven juntos. Si su lugar está ocupado, el bloque baja un renglón.
const BLOCK_STEP = 36;
const BLOCK_SLOTS = [0, BLOCK_STEP, BLOCK_STEP * 2];

export const LABEL_REACH_BELOW = LABEL_GEOMETRY.addressBottom + HUB_GROWTH + BLOCK_SLOTS[BLOCK_SLOTS.length - 1];

// Lo que necesitan 2 equipos, uno sobre el otro, para que la etiqueta de arriba no toque al de abajo.
const VERTICAL_GAP = 76;
const MAX_SPREAD = 3.5;

// Escala mínima para que ningún par se pise. Alcanza con separarlos en un eje, así que de
// cada par se toma el más barato y del conjunto, el peor caso.
export function spreadScaleFor(devices, halfWidthOf, hubs) {
  let required = 0;

  // Por altura: un par con más separación vertical que la mayor posible / required ya no puede
  // subir el máximo, y a partir de ahí tampoco los que siguen.
  const widest = VERTICAL_GAP + HUB_GROWTH;
  const sorted = [...devices].sort((a, b) => a.y - b.y);
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const a = sorted[i];
      const b = sorted[j];
      const dx = Math.abs(a.x - b.x);
      const dy = b.y - a.y;
      if (required > 0 && dy >= widest / required) break;
      if (dx === 0 && dy === 0) continue;

      const byX = dx > 0 ? (halfWidthOf(a) + halfWidthOf(b) + LABEL_GEOMETRY.gap * 2) / dx : Infinity;
      const byY = dy > 0 ? (VERTICAL_GAP + labelLinesOf(a, hubs).grow) / dy : Infinity;
      required = Math.max(required, Math.min(byX, byY));
    }
  }

  return Math.min(MAX_SPREAD, required);
}

// Se guarda en el medidor, igual que los anchos, por la misma razón.
function labelBox(device, measure) {
  measure.boxes ??= new WeakMap();
  let box = measure.boxes.get(device);
  if (box) return box;

  const address = firstAddress(device);
  const { grow } = labelLinesOf(device, measure.hubs);
  const nameWidth = grow ? measure.hubWidth : measure.nameWidth;
  box = {
    half: Math.max(nameWidth(device.name), address ? measure.addressWidth(address) : 0) / 2,
    bottom: (address ? LABEL_GEOMETRY.addressBottom : LABEL_GEOMETRY.nameBottom) + grow,
  };
  measure.boxes.set(device, box);
  return box;
}

export function halfLabelWidth(device, measure) {
  return labelBox(device, measure).half;
}

// Más allá de esta distancia vertical 2 equipos no pueden chocar.
const NEIGHBOURHOOD = LABEL_REACH_BELOW + LABEL_GEOMETRY.discRadius;

// Una etiqueta encimada pesa 1000 y una bajada de renglón, 1.
const CROWDED_WEIGHT = 1000;
const weightOf = ({ offset, crowded }) => (crowded ? CROWDED_WEIGHT : 0) + (offset > 0 ? 1 : 0);

export function untidiness(plan) {
  let total = 0;
  for (const spot of plan.values()) total += weightOf(spot);
  return total;
}

// Si aun con el ancho mayor queda encimada más de 1 etiqueta de cada 10, afinar el ancho de a un
// paso no se nota, y con miles de equipos son segundos: se prueba 1 ancho de cada 4.
const CROWDED_SHARE = 0.1;
const COARSE_STRIDE = 4;

// El ancho más chico con todas las etiquetas en su renglón; si no hay, el de menor desorden.
// La primera pasada corta cada intento en la primera etiqueta corrida, que suele estar arriba.
export function tidiestWidth(widths, attempt, labelCount) {
  for (const width of widths) {
    const tidy = attempt(width, 1);
    if (tidy) return tidy;
  }
  // Ninguno prolijo: del más ancho al más angosto, donde el mejor aparece pronto y poda más. Con
  // el límite en empate + 1, entre empatados gana el más angosto.
  const descending = [...widths].reverse();
  let best = attempt(descending[0], Infinity);
  const crowded = Math.floor(best.untidiness / CROWDED_WEIGHT);
  const stride = crowded > labelCount * CROWDED_SHARE ? COARSE_STRIDE : 1;
  for (let at = stride; at < descending.length; at += stride) {
    best = attempt(descending[at], best.untidiness + 1) ?? best;
  }
  return best;
}

// Un renglón por bloque; sin renglón libre queda en el suyo como `crowded`. El offset 0 vale:
// comparar contra null. Con `limit` devuelve null apenas el desorden lo alcanza.
export function planLabels(devices, positions, measure, limit = Infinity) {
  const order = devices
    .map((device) => ({ device, disc: positions.get(device.id) }))
    .sort((a, b) => a.disc.y - b.disc.y || a.disc.x - b.disc.x);
  const ordered = order.map((entry) => entry.device);
  const discs = order.map((entry) => entry.disc);

  const count = ordered.length;
  const reserved = new Array(count);
  const plan = new Map();
  let penalty = 0;

  // Celdas del ancho del choque más largo posible: cada bloque se prueba sólo contra las 9
  // vecinas. Sin ellas, una fila de 100 equipos a la misma altura se prueba entera con cada uno.
  let reach = 0;
  for (const device of ordered) reach = Math.max(reach, labelBox(device, measure).half);
  const cellWidth = 2 * (reach + LABEL_GEOMETRY.gap) + LABEL_GEOMETRY.discRadius;
  const columns = discs.map(({ x }) => Math.floor(x / cellWidth));
  const rows = discs.map(({ y }) => Math.floor(y / NEIGHBOURHOOD));

  // Clave numérica, con una celda de margen para las vecinas del borde: armar una cadena por
  // vecina cuesta más que probar los choques.
  let firstColumn = Infinity;
  let lastColumn = -Infinity;
  let firstRow = Infinity;
  for (let i = 0; i < count; i++) {
    firstColumn = Math.min(firstColumn, columns[i] - 1);
    lastColumn = Math.max(lastColumn, columns[i] + 1);
    firstRow = Math.min(firstRow, rows[i] - 1);
  }
  const span = lastColumn - firstColumn + 1;
  const keyOf = (column, row) => (row - firstRow) * span + column - firstColumn;
  const cells = new Map();
  for (let i = 0; i < count; i++) {
    const key = keyOf(columns[i], rows[i]);
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(i);
  }

  const radius = LABEL_GEOMETRY.discRadius ** 2;
  // Contra el círculo, porque su cuadrado sobra en las esquinas; y contra los bloques ya puestos.
  const collides = (x1, x2, y1, y2, around, i) => {
    for (const cell of around) {
      for (const j of cell) {
        const disc = discs[j];
        const dx = disc.x - Math.max(x1, Math.min(disc.x, x2));
        const dy = disc.y - Math.max(y1, Math.min(disc.y, y2));
        if (dx * dx + dy * dy < radius) return true;
        const other = reserved[j];
        if (j < i && x1 < other.x2 && x2 > other.x1 && y1 < other.y2 && y2 > other.y1) return true;
      }
    }
    return false;
  };

  for (let i = 0; i < count; i++) {
    const device = ordered[i];
    const { x, y } = discs[i];
    const box = labelBox(device, measure);
    const half = box.half + LABEL_GEOMETRY.gap;

    const around = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const cell = cells.get(keyOf(columns[i] + dx, rows[i] + dy));
        if (cell) around.push(cell);
      }
    }

    const x1 = x - half;
    const x2 = x + half;
    const free = BLOCK_SLOTS.find((offset) =>
      !collides(x1, x2, y + LABEL_GEOMETRY.nameTop + offset, y + box.bottom + offset, around, i));
    const offset = free ?? 0;

    // Se reserva aunque haya quedado encimada: se dibuja igual.
    reserved[i] = { x1, x2, y1: y + LABEL_GEOMETRY.nameTop + offset, y2: y + box.bottom + offset };
    const spot = { offset, crowded: free === undefined };
    plan.set(device.id, spot);

    penalty += weightOf(spot);
    if (penalty >= limit) return null;
  }

  return plan;
}

// Cada borde se corre hasta que la etiqueta de más afuera llegue a [from, to]: hacia afuera si la
// etiqueta más ancha está en el medio, hacia adentro si algo tapa ese costado (los controles del visor).
export function roomForLabels(placed, positions, rect, halfWidthOf, from, to) {
  let first = Infinity;
  let last = -Infinity;
  for (const device of placed) {
    const { x } = positions.get(device.id);
    const half = halfWidthOf(device);
    first = Math.min(first, x - half);
    last = Math.max(last, x + half);
  }
  const left = first - from;
  const right = to - last;
  return { ...rect, x: rect.x - left, width: Math.max(0, rect.width + left + right) };
}

// Lo que sobresalen las etiquetas a cada costado del dibujo con la escala dada.
export function labelOverhang(placed, halfWidthOf, scale) {
  const { minX, maxX } = measureBounds(placed);
  let left = 0;
  let right = 0;
  for (const device of placed) {
    const half = halfWidthOf(device);
    left = Math.max(left, half - (device.x - minX) * scale);
    right = Math.max(right, half - (maxX - device.x) * scale);
  }
  return { left: Math.ceil(left), right: Math.ceil(right) };
}

export function frameForNetwork(devices, insets, scale) {
  const { spanX, spanY } = measureBounds(devices);
  const contentWidth = Math.round(spanX * scale);
  const contentHeight = Math.round(spanY * scale);

  return {
    width: contentWidth + insets.left + insets.right,
    height: contentHeight + insets.top + insets.bottom,
    content: { x: insets.left, y: insets.top, width: contentWidth, height: contentHeight },
  };
}
