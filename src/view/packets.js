import { linkTypeName, toHexDump } from '../pcap/dissect.js';
import { parseConversation } from '../pkt/query.js';
import { createButton, createElement, definitionList, isShortcut, panelHead, pickRow, section, spokenGap } from './inspector.js';
import { countOf, getLocale, t } from '../i18n.js';

// Las primeras filas se rehacen con cada tecla del filtro; las demás se suman al desplazarse.
const FIRST_ROWS = 100;
const MORE_ROWS = 300;
const dumpBytes = new WeakMap();

const ROW_STEPS = {
  ArrowDown: 1,
  ArrowUp: -1,
  PageDown: 20,
  PageUp: -20,
  Home: -Infinity,
  End: Infinity,
};

// `text`: se ordena como texto; el resto, como número.
const COLUMNS = [
  { key: 'table.number', of: (packet) => packet.index },
  { key: 'table.time', of: (packet) => packet.timestamp },
  { key: 'table.source', of: (packet) => packet.source, text: true },
  { key: 'table.destination', of: (packet) => packet.destination, text: true },
  { key: 'table.protocol', of: (packet) => packet.protocol, text: true },
  { key: 'table.length', of: (packet) => packet.originalLength },
  { key: 'table.detail', of: (packet) => packet.summary, text: true },
];

// numeric: true, para que 192.168.1.2 vaya antes que 192.168.1.10.
const collator = () => new Intl.Collator(getLocale(), { numeric: true, sensitivity: 'base' });

// Se buscan campo por campo: concatenados, "icmp 192" coincide entre 2 columnas y la fila
// aparece sin nada resaltado.
const SEARCHED = ['protocol', 'source', 'destination', 'summary'];

// Campos en minúscula, armados al primer filtrado. Un solo arreglo plano (4 por paquete):
// 100k arreglos chicos cuestan más que las cadenas.
function haystacksFor(packets) {
  const haystacks = new Array(packets.length * SEARCHED.length);

  for (let i = 0; i < packets.length; i++) {
    const packet = packets[i];
    const at = i * SEARCHED.length;
    for (let field = 0; field < SEARCHED.length; field++) {
      haystacks[at + field] = String(packet[SEARCHED[field]] ?? '').toLowerCase();
    }
  }

  return haystacks;
}

function highlighted(text, needle) {
  const value = String(text ?? '');
  if (!needle) return document.createTextNode(value);

  const fragment = document.createDocumentFragment();
  const lower = value.toLowerCase();
  let cursor = 0;

  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, cursor)) {
    fragment.append(value.slice(cursor, at));
    const mark = document.createElement('mark');
    mark.textContent = value.slice(at, at + needle.length);
    fragment.append(mark);
    cursor = at + needle.length;
  }

  fragment.append(value.slice(cursor));
  return fragment;
}

function cell(className, text, needle) {
  const node = createElement('td', className);
  node.append(highlighted(text, needle));
  return node;
}

// En una tabla angosta cada fila se dibuja como grilla (styles.css) y ahí Safari deja de ver una tabla:
// cada parte dice qué es.
function inGrid(role, node) {
  node.setAttribute('role', role);
  return node;
}

function formatTime(seconds, origin) {
  return Number.isFinite(seconds) ? (seconds - origin).toFixed(6) : '-';
}

export class PacketTableView {
  constructor(container, { onSelect }) {
    this.container = container;
    this.onSelect = onSelect;
    this.packets = [];
    this.filter = '';
    this.rendered = 0;
    this.selected = new Set();
    this.anchor = null;
    this.sort = null;
    this.rowPackets = new WeakMap();
    this.haystacks = null;
    this.matching = null;
  }

  getSelection() {
    return this.packets.filter((packet) => this.selected.has(packet.index));
  }

  // Como en una planilla: Mayúsculas toma el tramo, Ctrl/Cmd suma o quita uno.
  choose(packet, event) {
    const position = this.visible.indexOf(packet);

    if (event.shiftKey && this.anchor !== null) {
      const from = Math.min(this.anchor, position);
      const to = Math.max(this.anchor, position);
      this.selected = new Set(this.visible.slice(from, to + 1).map((entry) => entry.index));
    } else if (event.ctrlKey || event.metaKey) {
      if (this.selected.has(packet.index)) this.selected.delete(packet.index);
      else this.selected.add(packet.index);
      this.anchor = position;
    } else {
      this.selected = new Set([packet.index]);
      this.anchor = position;
    }

    this.paintSelection();
    this.onSelect(this.getSelection(), packet);
  }

  select(indices) {
    this.selected = new Set(indices);
    this.anchor = null;
    this.paintSelection();
  }

  paintSelection() {
    if (!this.body) return;
    for (const row of this.body.children) {
      const chosen = this.selected.has(Number(row.dataset.index));
      row.classList.toggle('is-selected', chosen);
      row.setAttribute('aria-selected', String(chosen));
    }
  }

  load(packets, { filter = '', sort = null } = {}) {
    this.packets = packets;
    this.origin = packets.length > 0 ? packets[0].timestamp : 0;
    // Más larga que una MAC, sólo una IPv6.
    this.hasIpv6 = packets.some(({ source, destination }) => source?.length > 17 || destination?.length > 17);
    this.collator = collator();
    this.filter = filter.trim().toLowerCase();
    this.sort = sort;
    this.selected = new Set();
    // Los resúmenes están traducidos: con otro idioma hay que rearmar los campos.
    this.haystacks = null;
    this.matching = null;
    this.refresh();
  }

  setFilter(text) {
    this.filter = text.trim().toLowerCase();
    // Filtrar limpia la selección: si no, se podrían exportar paquetes que no están a la vista.
    this.selected = new Set();
    this.refresh();
    this.onSelect([], null);
  }

  count() {
    return { shown: this.visible.length, total: this.packets.length };
  }

  // Ascendente, descendente y de vuelta al orden de la captura.
  sortByColumn(index) {
    const same = this.sort && this.sort.column === index;
    this.sort = same && this.sort.descending ? null : { column: index, descending: Boolean(same) };

    // draw() rehace los encabezados, así que el foco se devuelve al botón nuevo.
    const focused = this.container.contains(document.activeElement);
    this.refresh();
    if (focused) this.container.querySelectorAll('thead button')[index].focus();
  }

  // Si el texto nuevo contiene al anterior, se filtra sobre el resultado anterior. Una conversación
  // se compara entera, así que no parte de ninguno ni sirve de partida.
  filtered() {
    const needle = this.filter;
    const pair = this.conversation;
    const previous = !pair && this.matching && needle.includes(this.searched) ? this.matching : null;
    this.matching = null;
    if (!needle) return this.packets;

    this.haystacks ??= haystacksFor(this.packets);
    const haystacks = this.haystacks;
    const matching = [];
    const test = (index) => {
      const at = index * SEARCHED.length;
      if (pair) {
        const source = haystacks[at + 1];
        const destination = haystacks[at + 2];
        if ((source === pair[0] && destination === pair[1]) || (source === pair[1] && destination === pair[0])) matching.push(index);
        return;
      }
      for (let field = 0; field < SEARCHED.length; field++) {
        if (haystacks[at + field].includes(needle)) {
          matching.push(index);
          return;
        }
      }
    };
    if (previous) previous.forEach(test);
    else for (let index = 0; index < this.packets.length; index++) test(index);

    if (!pair) {
      this.matching = matching;
      this.searched = needle;
    }
    return matching.map((index) => this.packets[index]);
  }

  // Filtrar y ordenar van siempre juntos; por separado, uno deshace al otro.
  refresh() {
    this.conversation = parseConversation(this.filter);
    const filtered = this.filtered();

    this.visible = this.sort ? this.sorted(filtered) : filtered;
    this.rendered = 0;
    this.anchor = null;
    this.draw();
  }

  // En una conversación se marcan las 2 direcciones enteras y nada más.
  needleFor(address) {
    if (!this.conversation) return this.filter;
    return address ? this.conversation.find((end) => end === address.toLowerCase()) ?? '' : '';
  }

  sorted(packets) {
    const { of, text } = COLUMNS[this.sort.column];
    const direction = this.sort.descending ? -1 : 1;
    let keys = packets.map(of);
    if (text) {
      // Comparar texto según el idioma es caro y los valores se repiten: se ordena 1 de cada uno.
      const ranks = new Map([...new Set(keys)].sort(this.collator.compare).map((value, rank) => [value, rank]));
      keys = keys.map((value) => ranks.get(value));
    }
    return packets.map((_, index) => index)
      .sort((a, b) => (keys[a] - keys[b]) * direction)
      .map((index) => packets[index]);
  }

  draw() {
    this.container.replaceChildren();

    const table = createElement('table', 'table table--packets');
    // grid: en una tabla común aria-selected no aplica a las filas.
    table.setAttribute('role', 'grid');
    table.setAttribute('aria-multiselectable', 'true');
    table.setAttribute('aria-label', t('panel.packets'));
    table.style.setProperty('--digits', String(this.packets.length).length);
    const head = inGrid('rowgroup', createElement('thead'));
    const headRow = inGrid('row', createElement('tr'));

    COLUMNS.forEach((column, index) => {
      const label = t(column.key);
      const heading = inGrid('columnheader', createElement('th'));
      const sorting = this.sort && this.sort.column === index;

      const button = createButton('sortable', label, () => this.sortByColumn(index));
      // Se llega con la flecha arriba desde la primera fila: la rejilla entera es una parada.
      button.tabIndex = -1;
      button.setAttribute('aria-label', t('table.sortBy', { column: label }));
      // El span va siempre, aunque esté vacío, para que ordenar no mueva los títulos.
      button.append(createElement('span', 'sortable__mark', sorting ? (this.sort.descending ? '▾' : '▴') : ''));

      heading.setAttribute('aria-sort', sorting ? (this.sort.descending ? 'descending' : 'ascending') : 'none');
      heading.append(button);
      headRow.append(heading);
    });
    head.append(headRow);
    headRow.addEventListener('keydown', (event) => this.navigateHead(event));
    this.body = inGrid('rowgroup', createElement('tbody'));
    this.body.addEventListener('keydown', (event) => this.navigate(event));
    table.append(head, this.body);

    this.scroller = createElement('div', 'packet-scroller');
    this.scroller.classList.toggle('has-ipv6', this.hasIpv6);
    this.scroller.append(table);
    this.container.append(this.scroller);

    if (this.visible.length === 0) {
      // Sin filas la parada queda en los encabezados.
      headRow.querySelector('button').tabIndex = 0;
      this.container.append(createElement('p', 'empty-note', t('table.noPackets')));
      return;
    }

    this.appendRows();
    this.fill();
    this.scroller.addEventListener('scroll', () => this.fill());
  }

  // Con una vista entera por delante, un deslizamiento rápido no topa con el final.
  fill() {
    const { scrollTop, clientHeight, scrollHeight } = this.scroller;
    if (scrollTop + clientHeight * 2 > scrollHeight) this.appendRows();
  }

  appendRows() {
    const slice = this.visible.slice(this.rendered, this.rendered + (this.rendered === 0 ? FIRST_ROWS : MORE_ROWS));
    if (slice.length === 0) return;

    const fragment = document.createDocumentFragment();
    for (const packet of slice) {
      const row = inGrid('row', createElement('tr', 'packet-row'));
      row.dataset.index = String(packet.index);
      // Tabindex móvil: una sola parada para toda la tabla.
      row.tabIndex = -1;
      row.classList.toggle('is-selected', this.selected.has(packet.index));
      row.setAttribute('aria-selected', String(this.selected.has(packet.index)));
      this.rowPackets.set(row, packet);
      row.append(
        createElement('td', 'table__mono', String(packet.index)),
        createElement('td', 'table__mono', formatTime(packet.timestamp, this.origin)),
        cell('table__mono', packet.source || '-', this.needleFor(packet.source)),
        cell('table__mono', packet.destination || '-', this.needleFor(packet.destination)),
        cell(null, packet.protocol, this.needleFor()),
        createElement('td', 'table__mono', String(packet.originalLength)),
        cell('table__detail', packet.summary, this.needleFor()),
      );
      for (const own of row.cells) inGrid('gridcell', own);
      // Cortado con puntos, el detalle entero se lee al apuntarlo.
      row.lastElementChild.title = packet.summary;
      // Shift+clic selecciona texto por defecto.
      row.addEventListener('mousedown', (event) => {
        if (event.shiftKey) event.preventDefault();
      });
      row.addEventListener('click', (event) => {
        this.moveStop(row);
        this.choose(packet, event);
      });
      fragment.append(row);
    }

    this.body.append(fragment);
    this.rendered += slice.length;
    if (!this.body.querySelector('[tabindex="0"]')) this.body.firstElementChild.tabIndex = 0;
  }

  // Enter con Shift o Ctrl se comporta como el clic: choose() lee las teclas del evento.
  navigate(event) {
    const row = event.target.closest('.packet-row');
    if (!row) return;

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const packet = this.rowPackets.get(row);
      if (packet) this.choose(packet, event);
      return;
    }

    const step = ROW_STEPS[event.key];
    if (step === undefined || isShortcut(event)) return;
    event.preventDefault();
    if (event.key === 'ArrowUp' && row.sectionRowIndex === 0) {
      const buttons = this.headButtons();
      (buttons.find((button) => button.parentElement.getAttribute('aria-sort') !== 'none') ?? buttons[0]).focus();
      return;
    }
    this.moveRow(row, step);
  }

  // Los que se ven: una tabla angosta esconde columnas.
  headButtons() {
    return [...this.container.querySelectorAll('thead button')].filter((button) => button.getClientRects().length > 0);
  }

  // Izquierda y derecha entre columnas, abajo vuelve a la fila que tiene la parada.
  navigateHead(event) {
    const buttons = this.headButtons();
    const at = buttons.indexOf(event.target);
    if (at < 0 || isShortcut(event)) return;
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      buttons[Math.max(0, Math.min(to, buttons.length - 1))].focus();
      return;
    }
    if (event.key === 'ArrowDown' && this.body.firstElementChild) {
      event.preventDefault();
      const row = this.body.querySelector('[tabindex="0"]') ?? this.body.firstElementChild;
      row.focus();
      row.scrollIntoView({ block: 'nearest' });
    }
  }

  moveRow(row, step) {
    const rows = this.body.children;
    let to = step === Infinity ? rows.length - 1
      : step === -Infinity ? 0
      : row.sectionRowIndex + step;

    // Las filas se dibujan por tandas: End va a la última dibujada.
    if (to >= rows.length) {
      this.appendRows();
      to = Math.min(to, rows.length - 1);
    }

    const next = rows[Math.max(0, to)];
    if (!next || next === row) return;
    this.moveStop(next);
    next.focus();
    next.scrollIntoView({ block: 'nearest' });
  }

  moveStop(row) {
    const current = this.body.querySelector('[tabindex="0"]');
    if (current) current.tabIndex = -1;
    row.tabIndex = 0;
  }
}

export function renderPacketInspector(container, packet, { onConversation, origin }) {
  const kind = createElement('p', 'panel-head__kind', t('panel.packet', { index: packet.index }));
  // Tiempo y largo también acá: en pantallas angostas la tabla no muestra esas columnas.
  const meta = t('panel.packetMeta', { time: formatTime(packet.timestamp, origin), length: packet.originalLength });
  kind.append(createElement('span', 'panel-head__meta', ` · ${meta}`));
  const header = panelHead(kind, packet.protocol);
  // Qué hace el protocolo, en una línea, si es uno de los comunes.
  const key = `protocol.${packet.protocol}`;
  if (t(key) !== key) header.append(createElement('p', 'panel-head__about', t(key)));
  if (packet.source && packet.destination) {
    const ends = [packet.source, packet.destination];
    const button = createButton('button button--quiet button--small panel-head__action', t('panel.onlyConversation'),
      () => onConversation(ends, packet));
    button.dataset.conversation = ends.join(' ');
    header.append(button);
  }

  // Los bytes los escribe fitHexDumps, que sabe cuántos entran por renglón.
  const block = createElement('pre', 'code-block code-block--bytes');
  dumpBytes.set(block, packet.bytes);
  container.replaceChildren(
    header,
    ...packet.layers.map((layer) => section(layer.name, definitionList(layer.fields(), 'facts__mono'))),
    section(t('panel.bytes'), block),
  );
}

// 16 bytes por renglón si entran y si no 8: en el panel angosto no hay que desplazarse de costado.
export function fitHexDumps(container) {
  for (const block of container.querySelectorAll('.code-block--bytes')) {
    const bytes = dumpBytes.get(block);
    const wide = toHexDump(bytes, 16);
    if (block.textContent !== wide) block.textContent = wide;
    if (block.scrollWidth > block.clientWidth + 1) block.textContent = toHexDump(bytes, 8);
  }
}

// `stacked`: con las columnas a la vista, protocolos y conversaciones van en la de la izquierda (app.js).
export function renderCaptureSummary(container, capture, packets, { title = t('panel.capture'), stacked = false, ...picks }) {
  const { bytes } = statsOf(packets);

  const span = packets.length > 1 ? packets[packets.length - 1].timestamp - packets[0].timestamp : 0;
  const seconds = new Intl.NumberFormat(getLocale(), { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const entries = [
    [t('panel.format'), capture.container],
    [t('panel.linkLayer'), linkTypeName(capture.linkType)],
    [t('panel.packets'), packets.length.toLocaleString(getLocale())],
    [t('panel.totalBytes'), bytes.toLocaleString(getLocale())],
    [t('panel.duration'), span > 0 ? `${seconds.format(span)} s` : '-'],
  ];

  if (capture.truncated > 0) {
    entries.push([t('panel.truncated'), t('panel.truncatedValue', { bytes: capture.truncated })]);
  }

  const breakdown = captureBreakdown(packets, picks);
  if (stacked) for (const part of breakdown) part.classList.add('panel-section--stacked');
  container.replaceChildren(
    panelHead(createElement('p', 'panel-head__kind', t('panel.summary')), title),
    section(t('panel.file'), definitionList(entries)),
    ...breakdown,
  );
}

// Los protocolos y las 10 conversaciones mayores; cada conversación filtra la captura.
export function captureBreakdown(packets, { onConversation, activeConversation }) {
  const { protocols, conversations } = statsOf(packets);
  const ranked = [...protocols.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const protocolSection = section(t('panel.protocols'), definitionList(ranked));
  if (conversations.length === 0) return [protocolSection];

  const list = createElement('ul', 'pick-list');
  for (const { ends, count } of conversations) {
    list.append(pickRow(['conversation', ends.join(' ')], conversationKey(ends) === activeConversation, () => onConversation(ends),
      createElement('span', 'pick-list__text', ends[0]),
      spokenGap(`\u00a0${t('panel.conversationAnd')}\u00a0`),
      createElement('span', 'pick-list__text', ends[1]),
      spokenGap(),
      createElement('span', 'pick-list__count', countOf('packets', count))));
  }
  return [protocolSection, section(t('panel.conversations'), list)];
}

// El mismo par escrito en cualquier orden o con mayúsculas.
export const conversationKey = (ends) => ends.map((end) => end.toLowerCase()).sort().join(' ');

// Se guarda por arreglo: el resumen de la captura entera se dibuja otra vez con cada tecla del filtro.
const statsCache = new WeakMap();

// Las conversaciones van por par de direcciones, sin importar el sentido, y quedan las 10 mayores.
function statsOf(packets) {
  if (statsCache.has(packets)) return statsCache.get(packets);
  const protocols = new Map();
  const pairs = new Map();
  let bytes = 0;
  for (const packet of packets) {
    protocols.set(packet.protocol, (protocols.get(packet.protocol) || 0) + 1);
    bytes += packet.originalLength;
    if (!packet.source || !packet.destination) continue;
    const ends = packet.source < packet.destination ? [packet.source, packet.destination] : [packet.destination, packet.source];
    const key = `${ends[0]} ${ends[1]}`;
    const pair = pairs.get(key);
    if (pair) pair.count++;
    else pairs.set(key, { ends, count: 1 });
  }
  const conversations = [...pairs.values()].sort((a, b) => b.count - a.count).slice(0, 10);
  const stats = { protocols, bytes, conversations };
  statsCache.set(packets, stats);
  return stats;
}
