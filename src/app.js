import { countOf, getLanguage, getLocale, setLanguage, t, translateDocument } from './i18n.js';
import { decodePacketTracerFile } from './pkt/decode.js';
import { compareNetworks, differenceCount } from './pkt/compare.js';
import { buildNetworkModel } from './pkt/model.js';
import { inSubnet, macDigits, parseQuery, vlanMembers } from './pkt/query.js';
import { reviewNetwork } from './pkt/review.js';
import { decodeCapture } from './pcap/decode.js';
import { dissectPacket } from './pcap/dissect.js';
import { TopologyView } from './view/topology.js';
import { byKindAndName, cablePath, labelFontsReady, selectVisible } from './view/graph.js';
import {
  categoryIcon, createButton, createElement, isShortcut, markScrollable, renderDeviceInspector, renderNetworkSummary, spokenGap,
} from './view/inspector.js';
import {
  PacketTableView, captureBreakdown, conversationKey, fitHexDumps, renderPacketInspector, renderCaptureSummary,
} from './view/packets.js';
import { bodyOf, readSourceFromLocation } from './share.js';
import { nextPaint, wireExportDialog } from './view/export-dialog.js';
import { download } from './download.js';
import { recall, recallObject, remember } from './storage.js';
import { currentTheme, paintBrowserBar, toggleTheme } from './theme.js';
import { weave } from './logo.js';

const elements = {
  stage: document.querySelector('[data-stage]'),
  rail: document.querySelector('[data-rail]'),
  railGrip: document.querySelector('[data-rail-grip]'),
  panelGrip: document.querySelector('[data-panel-grip]'),
  panel: document.querySelector('[data-panel]'),
  peek: document.querySelector('[data-peek]'),
  peekText: document.querySelector('[data-peek-text]'),
  legendSlot: document.querySelector('[data-legend-slot]'),
  status: document.querySelector('[data-status]'),
  fileName: document.querySelector('[data-file-name]'),
  fileInput: document.querySelector('[data-file-input]'),
  reset: document.querySelector('[data-reset]'),
  home: document.querySelector('[data-home]'),
  open: document.querySelector('[data-open]'),
  openCopy: document.querySelector('[data-open-copy]'),
  themeToggle: document.querySelector('[data-theme-toggle]'),
  introTitle: document.querySelector('.intro__title'),
  sizeField: document.querySelector('[data-size-field]'),
  sizeLabel: document.querySelector('[data-size-label]'),
  scopeField: document.querySelector('[data-scope-field]'),
  languageField: document.querySelector('[data-language-field]'),
  themeField: document.querySelector('[data-theme-field]'),
  language: document.querySelector('[data-language]'),
  export: document.querySelector('[data-export]'),
  exportDialog: document.querySelector('[data-export-dialog]'),
  exportForm: document.querySelector('[data-export-form]'),
  exportCancel: document.querySelector('[data-export-cancel]'),
  exportCopy: document.querySelector('[data-export-copy]'),
  exportNote: document.querySelector('[data-export-note]'),
  transparentField: document.querySelector('[data-transparent-field]'),
  guideField: document.querySelector('[data-guide-field]'),
  previewPanel: document.querySelector('[data-preview-panel]'),
  previewFrame: document.querySelector('[data-preview-frame]'),
  previewNote: document.querySelector('[data-preview-note]'),
  previewLens: document.querySelector('[data-preview-lens]'),
  previewLensCanvas: document.querySelector('[data-preview-lens-canvas]'),
};

const EXAMPLES = {
  network: '/showcase/red-supermercado.pkt',
  capture: '/showcase/captura-ejemplo.pcap',
};

// Pages devuelve el index para cualquier ruta, así que /demo llega acá y abre el ejemplo.
// Cualquier otra ruta se muestra como "/", conservando ?src=.
const DEMO_PATH = /^\/demo\/?$/;

const canonical = document.querySelector('link[rel="canonical"]');

// La dirección sigue a lo abierto, y la canónica a la dirección: /demo es una página propia.
function go(path) {
  history.replaceState(null, '', path);
  canonical.href = new URL(location.pathname, canonical.href).href;
}

const state = {
  file: null,
  // El archivo abierto es uno de los ejemplos.
  example: false,
  kind: null,
  status: { key: 'status.idle', values: null, tone: 'info' },

  model: null,
  variant: null,
  devicesById: new Map(),
  // Los equipos en el orden de la lista, que se calcula una vez por archivo.
  ordered: [],
  vlanMembers: new Map(),
  review: [],
  comparison: null,
  topology: null,
  selectedDeviceId: null,
  pathTarget: null,
  // Los equipos de un aviso que "Ver en el diagrama" dejó a la vista.
  finding: null,
  showInfrastructure: false,
  // El tipo elegido en la guía del resumen; se traduce si cambia el idioma.
  categoryFilter: null,
  // En un teléfono la lista de equipos va plegada hasta que se la pide.
  listOpen: false,
  announcer: null,

  capture: null,
  packets: [],
  packetTable: null,
  packetSelection: [],
};

// Los valores { key } se traducen al pintar, para que el mensaje siga al cambio de idioma.
function resolveValues(values) {
  if (!values) return values;
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [
      name,
      value && typeof value === 'object' && value.key ? t(value.key, value.values) : value,
    ]),
  );
}

function setStatus(key, values = null, tone = 'info') {
  state.status = { key, values, tone };
  elements.status.textContent = t(key, resolveValues(values));
  elements.status.dataset.tone = tone;
}

// Leer un archivo grande traba la página, así que la barra de espera se pinta antes. Uno chico
// abre antes de que la barra asome (400 ms) y esperar el cuadro sólo lo demoraría.
async function showReading(bytes) {
  setStatus('status.reading', null, 'busy');
  if (bytes.length > 256 * 1024) await nextPaint();
}

// Por data-i18n, para que el cambio de idioma lo vuelva a traducir.
function labelExport(key) {
  const text = elements.export.querySelector('[data-i18n]');
  text.dataset.i18n = key;
  text.textContent = t(key);
}

// Abrir, cerrar y comparar toman turno, y lo que termina con otro turno en curso se descarta: si no, un
// ejemplo que todavía baja taparía el archivo recién elegido.
let turn = 0;

function takeTurn() {
  const own = ++turn;
  return () => own !== turn;
}

// Una carpeta, o un archivo que se movió, falla con un error distinto en cada navegador.
function readFile(file) {
  return file.arrayBuffer().catch(() => { throw new Error(t('error.unreadable')); });
}

function looksLikeCapture(name, bytes) {
  if (/\.(pcap|pcapng|cap)$/i.test(name)) return true;
  if (bytes.length < 4) return false;
  const magic = (bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3];
  return [0x0a0d0d0a, 0xa1b2c3d4, 0xd4c3b2a1, 0xa1b23c4d, 0x4d3cb2a1].includes(magic >>> 0);
}

function searchBox(key, value) {
  const search = createElement('input', 'rail__search');
  search.type = 'search';
  search.placeholder = t(key);
  search.setAttribute('aria-keyshortcuts', '/');
  search.value = value;
  return search;
}

// El predicado de lo escrito en el buscador de equipos, o null si no filtra nada.
function deviceFilter(term) {
  const query = parseQuery(term);
  if (query.kind === 'vlan') return (device) => Boolean(state.vlanMembers.get(query.id)?.has(device.id));
  const addressesOf = (device) => device.interfaces.flatMap((entry) => entry.addresses.map((own) => own.address));
  if (query.kind === 'subnet') return (device) => addressesOf(device).some((address) => inSubnet(address, query));
  if (query.needle === '') return null;

  const digits = macDigits(query.needle);
  return (device) => {
    if (digits && device.macs.some((mac) => mac.includes(digits))) return true;
    const leased = device.interfaces.some((entry) => entry.addresses.some((own) => own.dhcp)) ? 'dhcp' : '';
    const text = [device.name, t(`category.${device.category}`), device.type, ...addressesOf(device), leased, device.wifi].join(' ');
    return text.toLowerCase().includes(query.needle);
  };
}

function renderDeviceList(term = '') {
  elements.rail.replaceChildren();

  labelGrip('action.resizeList');
  const heading = createElement('div', 'rail__head');
  heading.append(railTitle('rail.devices'));

  const toggle = createElement('label', 'toggle');
  const checkbox = createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = state.showInfrastructure;
  // Sólo se redibuja la lista: rehacer la columna perdería la búsqueda y el foco de la casilla.
  checkbox.addEventListener('change', () => {
    state.showInfrastructure = checkbox.checked;
    const selected = state.devicesById.get(state.selectedDeviceId);
    if (selected && !canPick(selected)) clearSelection();
    state.topology.render(state.model, { showInfrastructure: state.showInfrastructure });
    if (state.comparison) compareWith(state.comparison.before, state.comparison, true);
    state.review = reviewNetwork(selectVisible(state.model, state.showInfrastructure).devices);
    state.topology.markFindings(flaggedIds());
    draw(search.value);
    // En la guía del resumen la infraestructura se puede elegir sólo si está a la vista.
    if (!state.selectedDeviceId) showNetworkSummary();
  });
  toggle.append(checkbox, createElement('span', null, t('rail.infrastructure')));
  heading.append(toggle);
  elements.rail.append(heading);

  const search = searchBox('rail.searchDevices', term);
  elements.rail.append(search);

  // En un teléfono la lista va plegada y sin desplazamiento propio: con él, el dedo queda
  // atrapado entre la lista y el diagrama. Al buscar se muestra sola (`is-searching`).
  const list = createElement('ul', 'device-list');
  list.id = 'device-list';
  const expander = createButton('button rail__expand', t('rail.list'), () => {
    state.listOpen = !state.listOpen;
    markExpander();
  });
  expander.setAttribute('aria-controls', list.id);
  // Para el lector, "Lista" sola no dice de qué.
  expander.setAttribute('aria-label', t('rail.listName'));
  const markExpander = () => {
    expander.setAttribute('aria-expanded', String(state.listOpen));
    elements.rail.classList.toggle('is-open', state.listOpen);
    elements.rail.classList.toggle('is-searching', search.value.trim() !== '');
  };
  markExpander();
  elements.rail.append(expander, list);

  // Cada ficha escucha su clic, todas con la misma función: con la escucha en la lista, el lector
  // la anuncia como "clickable".
  const choose = (event) => chooseDevice(event.currentTarget.dataset.id);
  const draw = (term) => {
    list.replaceChildren();
    const filter = deviceFilter(term);
    const visible = state.ordered.filter(canPick);
    const matches = filter ? visible.filter(filter) : visible;
    state.topology.markMatches(filter ? new Set(matches.map((device) => device.id)) : null);

    for (const device of matches) {
      const item = createElement('li');
      const button = createButton(`device-chip device-chip--${device.category}`, undefined, choose);
      button.dataset.id = device.id;
      button.append(
        categoryIcon(device.category),
        createElement('span', 'device-chip__name', device.name),
        spokenGap(),
        createElement('span', 'device-chip__meta', t(`category.${device.category}`)),
      );
      item.append(button);
      list.append(item);
    }

    if (matches.length === 0) {
      list.append(createElement('li', 'empty-note', t('rail.noMatches')));
    }
    markChips(state.selectedDeviceId);
    return { shown: matches.length, total: visible.length };
  };

  // Como el diagrama: 70 equipos no se recorren de a uno con el tabulador.
  walkWithArrows(list, '.device-chip');

  const announcer = filterAnnouncer();
  state.announcer = announcer;
  elements.rail.append(announcer.region);
  search.addEventListener('input', () => {
    const { shown, total } = draw(search.value);
    markExpander();
    markFilters(search.value);
    announcer.say(shown === 0 ? t('rail.noMatches') : t('rail.matches', { shown, total: countOf('devices', total) }));
  });
  draw(term);
}

// La lista cambia sin mover el foco del buscador: el lector oye cuántos quedan al dejar de tipear.
function filterAnnouncer() {
  const region = createElement('p', 'visually-hidden');
  region.setAttribute('role', 'status');
  let pending = 0;
  return {
    region,
    // Con el mismo texto la región no cambia y el lector calla: un espacio duro lo hace distinto.
    say(text) {
      clearTimeout(pending);
      pending = setTimeout(() => { region.textContent = region.textContent === text ? `${text}\u00a0` : text; }, 500);
    },
  };
}

function railTitle(key) {
  const title = createElement('h2', 'rail__title', t(key));
  title.id = 'rail-title';
  return title;
}

function labelGrip(key) {
  elements.railGrip.dataset.i18nLabel = key;
  elements.railGrip.setAttribute('aria-label', t(key));
}

// Una sola parada del tabulador para la lista entera: se recorre con las flechas, Inicio y Fin.
function walkWithArrows(list, selector) {
  list.addEventListener('keydown', (event) => {
    const items = [...list.querySelectorAll(selector)];
    const from = items.indexOf(document.activeElement);
    const to = { ArrowDown: from + 1, ArrowUp: from - 1, Home: 0, End: items.length - 1 }[event.key];
    if (from < 0 || !items[to] || isShortcut(event)) return;
    event.preventDefault();
    for (const item of items) item.tabIndex = item === items[to] ? 0 : -1;
    items[to].focus();
  });
}

function markChips(id) {
  const chips = [...elements.rail.querySelectorAll('.device-chip')];
  const stop = chips.find((chip) => chip.dataset.id === id) ?? chips[0];
  for (const chip of chips) {
    const own = chip.dataset.id === id;
    chip.classList.toggle('is-selected', own);
    if (own) chip.setAttribute('aria-current', 'true');
    else chip.removeAttribute('aria-current');
    chip.tabIndex = chip === stop ? 0 : -1;
  }
}

function selectDevice(id) {
  const device = state.devicesById.get(id);
  if (!device) return;
  if (id !== state.selectedDeviceId) choosePath(null);
  state.selectedDeviceId = id;
  state.topology.focus(id);
  renderDeviceInspector(elements.panel, device, state.devicesById, {
    onPick: pickPeer,
    canPick,
    change: changeOf(id),
    review: state.review.filter((finding) => finding.devices.includes(id)),
    path: {
      targets: state.ordered.filter(canPick),
      chosen: state.pathTarget,
      pathTo: (target) => cablePath(state.devicesById, id, target),
      onChoose: choosePath,
    },
  });
  elements.panel.scrollTop = 0;
  markChips(id);
  linkDevice(device.name);
  elements.peekText.textContent = t('panel.peek', { name: device.name });
  elements.peek.title = elements.peekText.textContent;
  elements.peek.hidden = false;
}

// Elegido desde la lista o el diagrama. TalkBack no avisa cuando cambia aria-current: se dice.
function chooseDevice(id) {
  selectDevice(id);
  state.announcer.say(t('rail.selected', { name: state.devicesById.get(id).name }));
}

// Apiladas, el panel queda debajo del diagrama, fuera de la pantalla: el botón lleva a su título.
function goToPanel() {
  if (!panelOpen()) setPanelOpen(true);
  const title = elements.panel.querySelector('.panel-head__title');
  title.tabIndex = -1;
  title.focus();
}

const WIDE_KEY = 'trenza.wide';
const panelOpen = () => !('wide' in document.documentElement.dataset);

// Plegado, el panel le deja su ancho al diagrama. Se recuerda de una visita a otra.
function setPanelOpen(open) {
  if (open) delete document.documentElement.dataset.wide;
  else document.documentElement.dataset.wide = '';
  remember(WIDE_KEY, open ? null : '1');
  state.topology?.paintPanel();
  if (!open) return;
  readGrips();
  fitPanel();
}

// Desde las conexiones del panel: el botón pulsado desaparece con el panel viejo, así que el
// foco pasa al título del equipo nuevo.
function pickPeer(id) {
  selectDevice(id);
  goToPanel();
}

// El camino sale del equipo elegido; cambiar de equipo o soltarlo lo borra.
function choosePath(target) {
  state.pathTarget = target;
  const steps = target ? cablePath(state.devicesById, state.selectedDeviceId, target) : null;
  state.topology?.showPath(steps ? steps.map((step) => step.id) : null);
}

// Los equipos de un aviso, con el resto apagado. Apiladas, el diagrama queda arriba del panel.
function showFinding(ids) {
  state.finding = ids;
  state.topology.showPath(ids);
  elements.stage.scrollIntoView({ block: 'nearest' });
  const names = new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(ids.map((id) => state.devicesById.get(id).name));
  state.announcer.say(t('panel.reviewShown', { names }));
}

const flaggedIds = () => new Set(state.review.flatMap((finding) => finding.devices));

function clearSelection() {
  if (state.kind !== 'network') return;
  choosePath(null);
  state.finding = null;
  state.selectedDeviceId = null;
  state.topology.clearSelection();
  markChips(null);
  showNetworkSummary();
  linkDevice(null);
  elements.peek.hidden = true;
}

// Con /demo o ?src= la dirección se puede compartir, y el # nombra el equipo elegido:
// /demo#Router%20Principal abre el ejemplo con el router marcado.
function shareable() {
  return DEMO_PATH.test(location.pathname) || new URLSearchParams(location.search).has('src');
}

function linkDevice(name) {
  if (!shareable()) return;
  const hash = name ? `#${encodeURIComponent(name)}` : '';
  if (location.hash !== hash) history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
}

function selectFromHash() {
  if (state.kind !== 'network' || !location.hash) return;
  let name;
  try {
    name = decodeURIComponent(location.hash.slice(1));
  } catch {
    return;
  }
  const device = state.model.devices.find((entry) => entry.name === name);
  if (device && canPick(device)) selectDevice(device.id);
}

// La infraestructura se elige sólo si está a la vista.
const canPick = (device) => device.category !== 'infrastructure' || state.showInfrastructure;

const searchTerm = () => elements.rail.querySelector('.rail__search')?.value ?? '';

// Como si se escribiera en el buscador de la columna, que es lo que filtra lista y diagrama.
function searchFor(term) {
  const search = elements.rail.querySelector('.rail__search');
  if (!search) return;
  search.value = term;
  search.dispatchEvent(new Event('input'));
}

// Desde el resumen. El mismo tipo o la misma red otra vez lo borra.
function filterCategory(category) {
  searchFor(state.categoryFilter === category ? '' : t(`category.${category}`));
}

function filterSubnet(cidr) {
  searchFor(searchTerm().trim().toLowerCase() === cidr ? '' : cidr);
}

// Escribir a mano el nombre de un tipo o una red también la marca en el resumen.
function markFilters(term) {
  const needle = term.trim().toLowerCase();
  for (const button of elements.panel.querySelectorAll('[data-subnet]')) {
    button.setAttribute('aria-pressed', String(button.dataset.subnet === needle));
  }
  const categories = new Set(state.model.devices.map((device) => device.category));
  state.categoryFilter = [...categories].find((category) => needle && t(`category.${category}`).toLowerCase() === needle) ?? null;
  for (const button of elements.panel.querySelectorAll('[data-category]')) {
    button.setAttribute('aria-pressed', String(button.dataset.category === state.categoryFilter));
  }
}

function showNetworkSummary() {
  renderNetworkSummary(elements.panel, state.model, {
    fileName: state.file.name,
    variant: state.variant,
    onDownload: () => download(new Blob([state.file.bytes]), state.file.name),
    onFilter: filterCategory,
    filtering: state.categoryFilter,
    onSubnet: filterSubnet,
    subnetFilter: searchTerm().trim().toLowerCase(),
    hidden: (category) => category === 'infrastructure' && !state.showInfrastructure,
    review: {
      findings: state.review,
      example: state.example,
      onShow: showFinding,
      onPick: pickPeer,
      canPick,
    },
    compare: {
      result: state.comparison?.result,
      label: state.comparison && (state.comparison.file ?? t('panel.initialNetwork')),
      onCompareFile: () => elements.compareInput.click(),
      onCompareInitial: () => compareWith(state.model.initial, { file: null }),
      onStop: stopComparing,
      onPick: pickPeer,
      canPick,
    },
  });
}

// El archivo abierto es el de después, con los mismos equipos a la vista que el diagrama. `file`
// en null es la red inicial de la actividad, que se nombra en el idioma de la interfaz.
function compareWith(before, { file }, quiet = false) {
  const result = compareNetworks(selectVisible(before, state.showInfrastructure), selectVisible(state.model, state.showInfrastructure));
  state.comparison = { file, before, result };
  state.topology.markChanges({ changed: new Set(result.changed.keys()), added: new Set(result.added.map((device) => device.id)) });
  if (quiet) return;
  setStatus('status.compared', {
    name: file ?? { key: 'panel.initialNetwork' },
    differences: { key: 'unit.differences', values: { count: differenceCount(result) } },
  }, 'ok');
  refreshPanel();
  // El botón pulsado ya no está: el foco va al título de la sección, que sigue con el resultado.
  const heading = elements.panel.querySelector('.compare')?.closest('section')?.querySelector('h3');
  if (heading) {
    heading.tabIndex = -1;
    heading.focus();
  }
}

function stopComparing() {
  state.comparison = null;
  state.topology.markChanges(null);
  refreshPanel();
  elements.panel.querySelector('.compare button')?.focus();
}

function refreshPanel() {
  if (state.selectedDeviceId) selectDevice(state.selectedDeviceId);
  else showNetworkSummary();
}

function changeOf(id) {
  const result = state.comparison?.result;
  if (!result) return null;
  if (result.added.some((device) => device.id === id)) return { added: true, renamed: '', config: [], addresses: [] };
  return result.changed.get(id) ?? null;
}

async function compareFile(file) {
  const late = takeTurn();
  try {
    const bytes = new Uint8Array(await readFile(file));
    if (late()) return;
    if (looksLikeCapture(file.name, bytes)) {
      setStatus('error.compareCapture', null, 'error');
      return;
    }
    await showReading(bytes);
    const decoded = await decodePacketTracerFile(bytes);
    if (late()) return;
    compareWith(buildNetworkModel(new TextDecoder().decode(decoded.xml)), { file: file.name });
  } catch (error) {
    if (!late()) setStatus('status.compareFailed', { reason: error.message }, 'error');
  }
}

// La vista de topología se destruye antes: si no, su ResizeObserver vuelve a dibujar encima.
function clearStage() {
  if (state.topology) state.topology.destroy();
  state.topology = null;
  elements.stage.replaceChildren();
}

function paintNetwork() {
  clearStage();
  const canvas = createElement('div', 'stage__canvas');
  elements.stage.append(canvas);

  state.topology = new TopologyView(canvas, {
    onSelect: chooseDevice,
    onClear: clearSelection,
    legendHost: elements.legendSlot,
    panel: { open: panelOpen, toggle: () => setPanelOpen(!panelOpen()) },
  });
  state.topology.render(state.model, { showInfrastructure: state.showInfrastructure });
  state.topology.markFindings(flaggedIds());
  renderDeviceList();
  showNetworkSummary();
}

// En otro idioma el diagrama sale igual: la vista, la búsqueda y el filtro de cables siguen.
function translateNetwork() {
  const term = state.categoryFilter ? t(`category.${state.categoryFilter}`) : searchTerm();
  state.topology.render(state.model, { showInfrastructure: state.showInfrastructure, keepView: true });
  renderDeviceList(term);
  refreshPanel();
}

async function showNetwork(bytes, late) {
  // El reparto mide los nombres: con la tipografía todavía en camino habría que repartir 2 veces.
  const fonts = labelFontsReady();
  const decoded = await decodePacketTracerFile(bytes);
  if (late()) return;
  const model = buildNetworkModel(new TextDecoder().decode(decoded.xml));
  await fonts;
  if (late()) return;

  state.kind = 'network';
  document.body.dataset.view = 'network';
  labelExport('action.export');
  state.model = model;
  state.variant = decoded.variant;
  state.devicesById = new Map(model.devices.map((device) => [device.id, device]));
  state.ordered = [...model.devices].sort(byKindAndName);
  state.vlanMembers = vlanMembers(model);
  state.review = reviewNetwork(selectVisible(model, state.showInfrastructure).devices);
  state.listOpen = false;

  paintNetwork();
  // Los equipos de red: una regleta o un rack no cuentan, igual que en el diagrama.
  const network = selectVisible(model, false);
  setStatus('status.network', {
    devices: { key: 'unit.devices', values: { count: network.devices.length } },
    links: { key: 'unit.links', values: { count: network.links.length } },
  }, 'ok');
}

// `keep`: al cambiar de idioma los resúmenes se traducen, pero el filtro y el orden siguen.
function paintCapture(keep = false) {
  const filter = keep ? searchTerm() : '';
  const sort = keep ? state.packetTable.sort : null;
  state.packets = state.capture.packets.map(dissectPacket);

  clearStage();
  const table = createElement('div', 'stage__table');
  elements.stage.append(table);

  const announcer = filterAnnouncer();
  state.packetTable = new PacketTableView(table, {
    // TalkBack tampoco avisa cuando cambia aria-selected.
    onSelect: (selection, last) => {
      showPacketSelection(selection, last);
      if (selection.length > 0) announcer.say(t('table.selected', { count: selection.length, index: selection[0].index }));
    },
  });
  state.packetTable.load(state.packets, { filter, sort });
  if (state.packetSelection.length > 0) state.packetTable.select(state.packetSelection);

  elements.rail.replaceChildren();
  labelGrip('action.resizeFilter');
  const heading = createElement('div', 'rail__head');
  heading.append(railTitle('rail.filter'));
  elements.rail.append(heading);

  const search = searchBox('rail.searchPackets', filter);
  search.addEventListener('input', () => {
    state.packetTable.setFilter(search.value);
    const { shown, total } = state.packetTable.count();
    announcer.say(shown === 0 ? t('table.noPackets') : t('rail.matches', { shown, total: countOf('packets', total) }));
  });
  elements.rail.append(
    search,
    createElement('p', 'rail__hint', t('rail.filterHint')),
    createElement('p', 'rail__hint rail__hint--keys', t('rail.multiselect')),
    announcer.region,
  );
  // De toda la captura: sigue a la vista con un paquete elegido. Va entre el filtro y la tabla,
  // así que las conversaciones son una sola parada del tabulador.
  const summary = createElement('div', 'rail__summary');
  summary.append(...captureBreakdown(state.packets, { onConversation: (ends) => showConversation(ends, null, elements.rail) }));
  walkWithArrows(summary, '[data-conversation]');
  elements.rail.append(summary);

  showPacketSelection(state.packetTable.getSelection(), null);
}

function showPacketSelection(selection, last) {
  state.packetSelection = selection.map((packet) => packet.index);
  const pair = state.packetTable.conversation;
  const active = pair ? conversationKey(pair) : null;
  const conversation = { onConversation: showConversation, activeConversation: active };
  // En su lugar: el botón de la columna que se acaba de pulsar conserva el foco.
  const picks = [...elements.rail.querySelectorAll('[data-conversation]')];
  const pressed = picks.find((button) => conversationKey(button.dataset.conversation.split(' ')) === active);
  const stop = pressed ?? picks.find((button) => button === document.activeElement) ?? picks[0];
  for (const button of picks) {
    button.setAttribute('aria-pressed', String(button === pressed));
    button.tabIndex = button === stop ? 0 : -1;
  }

  if (selection.length === 1 || (last && selection.length === 0)) {
    renderPacketInspector(elements.panel, last ?? selection[0], { ...conversation, origin: state.packets[0]?.timestamp });
  } else if (selection.length > 1) {
    renderCaptureSummary(elements.panel, state.capture, selection, { title: t('panel.selection'), ...conversation });
  } else {
    renderCaptureSummary(elements.panel, state.capture, state.packets, { ...conversation, stacked: true });
  }
  fitPanel();
}

// Los bytes antes: con 8 por renglón el bloque puede dejar de desplazarse.
function fitPanel() {
  fitHexDumps(elements.panel);
  markScrollable(elements.panel);
}

// Como si se hubiera escrito el par; la misma del resumen otra vez lo borra. El panel se rehace:
// el foco vuelve al mismo botón y, desde un paquete, ese paquete sigue elegido.
function showConversation(ends, packet, scope = elements.panel) {
  const pair = state.packetTable.conversation;
  const again = !packet && pair && conversationKey(pair) === conversationKey(ends);
  searchFor(again ? '' : ends.join(' '));
  if (packet) {
    state.packetTable.select([packet.index]);
    showPacketSelection([packet], packet);
  }
  const key = ends.join(' ');
  [...scope.querySelectorAll('[data-conversation]')].find((button) => button.dataset.conversation === key)?.focus();
}

function showCapture(bytes) {
  state.kind = 'capture';
  document.body.dataset.view = 'capture';
  labelExport('action.exportCapture');
  state.capture = decodeCapture(bytes);
  state.packetSelection = [];

  paintCapture();

  // Una captura truncada se muestra igual, pero con aviso.
  const { packets, container, truncated } = state.capture;
  const values = { packets: { key: 'unit.packets', values: { count: packets.length } }, container };

  if (truncated > 0) {
    setStatus(packets.length > 0 ? 'status.captureCut' : 'status.captureCutEmpty',
      { ...values, bytes: truncated }, 'warn');
    return;
  }

  setStatus('status.capture', values, 'ok');
}

// `source` es el contenido o la promesa de tenerlo: un archivo que se lee, un ejemplo que baja.
async function open(name, source, { example = false } = {}) {
  const late = takeTurn();
  try {
    const bytes = new Uint8Array(await source);
    if (late()) return;
    const trigger = document.activeElement;
    state.file = { name, bytes };
    state.example = example;
    forgetFile();
    elements.fileName.textContent = name;
    refreshTitle();
    document.documentElement.dataset.loaded = 'true';
    rescueFocus(trigger, elements.fileName);
    await showReading(bytes);
    if (late()) return;

    if (looksLikeCapture(name, bytes)) {
      showCapture(bytes);
    } else {
      // Sólo el .pkt necesita DecompressionStream; las capturas abren igual.
      if (typeof DecompressionStream !== 'function') throw new Error(t('error.oldBrowser'));
      await showNetwork(bytes, late);
    }
  } catch (error) {
    if (late()) return;
    // El nombre va en el aviso: la portada no lo muestra en la cabecera.
    showFailure(`${name}: ${error.message}`);
  }
  readGrips();
}

// El botón que abrió o cerró el archivo puede haber desaparecido y el foco caería en cualquier
// lado. Al cargar la página no hay foco que perder.
function rescueFocus(trigger, target) {
  if (!trigger || trigger === document.body) return;
  const focused = document.activeElement;
  if (focused && focused !== document.body && focused.getClientRects().length > 0) return;
  target.focus();
}

// Vuelve a la portada con el aviso: un visor vacío ofrecería exportar nada.
function showFailure(message) {
  closeFile();
  state.status = { key: null, tone: 'error' };
  elements.status.textContent = message;
  elements.status.dataset.tone = 'error';
}

// Un archivo propio no tiene dirección: si quedara /demo, recargar abriría el ejemplo.
async function openFile(file) {
  go('/');
  await open(file.name, readFile(file));
}

// Un selector aparte: el de abrir reemplazaría la red que se está mirando.
function wireCompareInput() {
  const input = document.createElement('input');
  input.type = 'file';
  input.hidden = true;
  input.dataset.compareInput = '';
  input.accept = elements.fileInput.getAttribute('accept') ?? '';
  input.addEventListener('change', () => {
    const [file] = input.files;
    input.value = '';
    if (file && state.kind === 'network') compareFile(file);
  });
  document.body.append(input);
  elements.compareInput = input;
}

function wireFileInput() {
  // iPhone y iPad no conocen .pkt ni .pcap y pueden dejarlos en gris en el selector; igual se
  // revisa el contenido al abrir. Un iPad se presenta como Macintosh, pero con pantalla táctil.
  if (/iPhone|iPad|Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) {
    elements.fileInput.removeAttribute('accept');
  }

  elements.fileInput.addEventListener('change', () => {
    const [file] = elements.fileInput.files;
    // Si no se vacía, elegir el mismo archivo otra vez no dispara `change`.
    elements.fileInput.value = '';
    if (file) openFile(file);
  });

  // Sólo lo que trae archivos: arrastrar texto de la propia página no tiene que abrir nada.
  const carriesFiles = (event) => Boolean(event.dataTransfer?.types.includes('Files'));
  let dragDepth = 0;
  window.addEventListener('dragenter', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    document.body.dataset.dragging = 'true';
  });
  window.addEventListener('dragover', (event) => {
    if (carriesFiles(event)) event.preventDefault();
  });
  window.addEventListener('dragleave', (event) => {
    if (!carriesFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) delete document.body.dataset.dragging;
  });
  window.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    delete document.body.dataset.dragging;
    const [file] = event.dataTransfer.files;
    if (file) openFile(file);
  });

  const chooseFile = () => elements.fileInput.click();
  elements.open.addEventListener('click', chooseFile);
  elements.openCopy.addEventListener('click', chooseFile);

  // La imagen de la portada es un enlace a /demo (sirve para abrir en otra pestaña); el
  // clic común abre el ejemplo sin recargar.
  for (const trigger of document.querySelectorAll('[data-example]')) {
    trigger.addEventListener('click', (event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
      event.preventDefault();
      openExample(trigger.dataset.example);
    });
  }

  // Sin conexión la imagen puede no estar guardada (si sólo se visitó /demo): mejor sin recuadro roto.
  const shot = document.querySelector('.intro__shot');
  for (const image of shot.querySelectorAll('img')) {
    image.addEventListener('error', () => { shot.hidden = true; });
    if (image.complete && image.currentSrc && image.naturalWidth === 0) shot.hidden = true;
  }
}

// La red de ejemplo vive en /demo, así recargar o compartir la dirección la vuelve a abrir.
async function openExample(kind = 'network') {
  const path = EXAMPLES[kind];
  const there = kind === 'network' ? DEMO_PATH.test(location.pathname) : location.pathname === '/';
  if (!there) go(kind === 'network' ? '/demo' : '/');
  setStatus('status.reading', null, 'busy');
  // En la portada la barra de estado no se ve: la espera se marca en el botón del ejemplo.
  const button = document.querySelector(`button[data-example="${kind}"]`);
  button.dataset.busy = '';
  // En /demo el guion de la cabecera ya pidió la red, en paralelo con los módulos.
  const early = kind === 'network' ? window.pendingExample : null;
  window.pendingExample = null;
  const bytes = (early ?? fetch(path)).then(bodyOf, () => { throw new Error(t('error.interrupted')); });
  await open(path.split('/').pop(), bytes, { example: true });
  delete button.dataset.busy;
}

// El idioma cambia con un fundido corto; el tema nuevo se abre en círculo desde `origin`. Sin
// View Transitions, o con movimiento reducido, el cambio es inmediato.
function crossfade(change, origin) {
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    change();
    return;
  }
  const root = document.documentElement;
  root.classList.toggle('is-revealing', Boolean(origin));
  const transition = document.startViewTransition(change);
  const done = () => root.classList.remove('is-revealing');
  transition.finished.then(done, done);
  if (!origin) return;

  transition.ready.then(() => {
    const box = origin.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const { width, height } = revealArea();
    const radius = Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
    root.animate(
      { clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { duration: REVEAL_MS, easing: 'cubic-bezier(0.65, 0, 0.35, 1)', pseudoElement: '::view-transition-new(root)' },
    );
  }).catch(() => {});
}

// En un teléfono el círculo cruza unos 900 px: con menos tiempo se ve como un salto.
const REVEAL_MS = 700;

// La imagen de la transición cubre también lo que tapan las barras del navegador (100lvh en un
// iPhone): medido con innerHeight, el círculo no llega a las esquinas de abajo.
function revealArea() {
  const probe = document.createElement('div');
  const box = { position: 'fixed', top: '0', left: '0', width: '100lvw', height: '100lvh', visibility: 'hidden' };
  for (const [name, value] of Object.entries(box)) probe.style.setProperty(name, value);
  document.body.append(probe);
  const { width, height } = probe.getBoundingClientRect();
  probe.remove();
  return { width: Math.max(width, innerWidth), height: Math.max(height, innerHeight) };
}

// "Tema claro, presionado": el lector dice cuál está puesto, cosa que el icono sólo muestra.
function markTheme() {
  elements.themeToggle.setAttribute('aria-pressed', String(currentTheme() === 'light'));
}

function wireTheme() {
  paintBrowserBar();
  markTheme();
  // El diagrama toma los colores de variables CSS: cambiar el tema no lo rehace ni pierde la vista.
  elements.themeToggle.addEventListener('click', () => crossfade(() => {
    toggleTheme();
    markTheme();
  }, elements.themeToggle));
}

// Un separador que recibe foco tiene que decir su medida desde el principio. Se mide al abrir y
// al cambiar la ventana: un ResizeObserver sobre las columnas choca en Safari con el del diagrama.
const gripReaders = [];

function readGrips() {
  requestAnimationFrame(() => gripReaders.forEach((read) => read()));
}

// Columnas que se estiran desde su borde (la lista, a lo alto si van apiladas); doble clic vuelve
// a la medida de fábrica. `sign` es 1 con el borde a la derecha de la columna y -1 a la izquierda.
function wireGrip(grip, pane, name, sign, widths) {
  const key = `trenza.${name}`;
  const stacked = matchMedia('(max-width: 1180px)');
  const axis = () => (stacked.matches ? 'height' : 'width');
  const limits = (dimension) => (dimension === 'width' ? widths : [120, Math.round(innerHeight * 0.7)]);
  const sizes = recallObject(key);

  const show = () => {
    const dimension = axis();
    const [low, high] = limits(dimension);
    grip.setAttribute('aria-orientation', dimension === 'width' ? 'vertical' : 'horizontal');
    grip.setAttribute('aria-valuemin', low);
    grip.setAttribute('aria-valuemax', high);
    grip.setAttribute('aria-valuenow', Math.round(pane.getBoundingClientRect()[dimension]));
  };
  gripReaders.push(show);
  const resize = (dimension, value) => {
    const [low, high] = limits(dimension);
    if (value === null) delete sizes[dimension];
    else sizes[dimension] = Math.round(Math.min(high, Math.max(low, value)));
    if (sizes[dimension]) document.documentElement.style.setProperty(`--${name}-${dimension}`, `${sizes[dimension]}px`);
    else document.documentElement.style.removeProperty(`--${name}-${dimension}`);
    show();
    fitPanel();
  };
  const save = () => remember(key, JSON.stringify(sizes));

  for (const dimension of ['width', 'height']) if (sizes[dimension]) resize(dimension, sizes[dimension]);
  stacked.addEventListener('change', show);
  grip.addEventListener('focus', show);

  grip.addEventListener('pointerdown', (event) => {
    const dimension = axis();
    const start = pane.getBoundingClientRect()[dimension];
    const from = dimension === 'width' ? event.clientX : event.clientY;
    const move = (moved) => resize(dimension, start + sign * ((dimension === 'width' ? moved.clientX : moved.clientY) - from));
    grip.setPointerCapture(event.pointerId);
    grip.classList.add('is-dragging');
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', () => {
      grip.removeEventListener('pointermove', move);
      grip.classList.remove('is-dragging');
      save();
    }, { once: true });
  });

  grip.addEventListener('keydown', (event) => {
    const dimension = axis();
    const step = { ArrowRight: 16, ArrowDown: 16, ArrowLeft: -16, ArrowUp: -16 }[event.key];
    if (!step || isShortcut(event)) return;
    event.preventDefault();
    resize(dimension, pane.getBoundingClientRect()[dimension] + sign * step);
    save();
  });

  grip.addEventListener('dblclick', () => {
    resize(axis(), null);
    save();
  });
}

// Se llama después de translateDocument, que pisa el título.
function refreshTitle() {
  document.title = state.file ? `${state.file.name} · Trenza` : t('app.title');
}

function wireLanguage() {
  elements.language.value = getLanguage();
  elements.language.addEventListener('change', () => crossfade(() => {
    setLanguage(elements.language.value);
    translateDocument();
    refreshTitle();

    if (state.status.key) setStatus(state.status.key, state.status.values, state.status.tone);
    if (state.kind === 'network') translateNetwork();
    if (state.kind === 'capture') paintCapture(true);
  }));
}

// Lo del archivo anterior que no tiene que pasar al siguiente.
function forgetFile() {
  state.kind = null;
  state.model = null;
  state.capture = null;
  state.comparison = null;
  state.selectedDeviceId = null;
  state.finding = null;
  state.categoryFilter = null;
  delete document.body.dataset.view;
  elements.peek.hidden = true;
  elements.exportDialog.close();
}

function closeFile() {
  takeTurn();
  const trigger = document.activeElement;
  state.file = null;
  forgetFile();
  delete document.documentElement.dataset.loaded;
  elements.fileName.textContent = '';
  clearStage();
  elements.rail.replaceChildren();
  elements.panel.replaceChildren();
  elements.fileInput.value = '';
  // A la raíz: si quedara /demo, recargar volvería a abrir el ejemplo.
  go('/');
  refreshTitle();
  setStatus('status.idle');
  rescueFocus(trigger, elements.introTitle);
}

function wireActions() {
  elements.reset.addEventListener('click', closeFile);
  elements.peek.addEventListener('click', goToPanel);
  // Apiladas, "Ver detalles" sobra si el panel ya asoma en la pantalla. Va en state: sin
  // referencia, el observador se puede recolectar.
  state.panelWatcher = new IntersectionObserver(([entry]) => {
    elements.peek.classList.toggle('is-redundant', entry.isIntersecting);
  }, { rootMargin: '0px 0px -40px 0px' });
  state.panelWatcher.observe(elements.panel);

  // El logo es un enlace a / para que funcione sin JavaScript y en otra pestaña.
  elements.home.addEventListener('click', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    weave(elements.home);
    closeFile();
  });

  document.addEventListener('keydown', (event) => {
    // Soltar el equipo no mueve el foco, así que el lector no diría nada sin el aviso.
    if (event.key === 'Escape' && !elements.exportDialog.open) {
      const released = state.kind === 'network' && state.devicesById.get(state.selectedDeviceId);
      const marked = state.kind === 'network' && state.finding;
      const from = document.activeElement;
      const inPanel = elements.panel.contains(from);
      const shown = [...elements.panel.querySelectorAll('.review__show')].indexOf(from);
      clearSelection();
      if (released) state.announcer?.say(t('rail.released', { name: released.name }));
      else if (marked) state.announcer?.say(t('panel.reviewCleared'));
      // El panel se rehace entero: el foco vuelve al mismo botón o, si ya no está, al título.
      if (inPanel && !from.isConnected) {
        const same = elements.panel.querySelectorAll('.review__show')[shown];
        if (same) same.focus(); else goToPanel();
      }
    }

    // "/" lleva al buscador de la columna, salvo mientras se escribe en otro campo.
    const typing = event.target.closest?.('input, select, textarea, [contenteditable]');
    const search = elements.rail.querySelector('.rail__search');
    if (event.key === '/' && search && !typing && !isShortcut(event) && !elements.exportDialog.open) {
      event.preventDefault();
      search.focus();
    }
  });
}

async function start() {
  if (recall(WIDE_KEY)) document.documentElement.dataset.wide = '';
  translateDocument();
  wireLanguage();
  wireTheme();
  wireFileInput();
  wireCompareInput();
  wireActions();
  wireGrip(elements.railGrip, elements.rail, 'rail', 1, [200, 480]);
  wireGrip(elements.panelGrip, elements.panel, 'panel', -1, [280, 600]);
  window.addEventListener('resize', readGrips);
  window.addEventListener('resize', fitPanel);
  window.addEventListener('resize', () => state.packetTable?.fill());
  wireExportDialog({ elements, state, setStatus });
  setStatus('status.idle');

  go(`${DEMO_PATH.test(location.pathname) ? '/demo' : '/'}${location.search}${location.hash}`);

  // Con /demo o ?src= las letras del diagrama bajan junto con el archivo y no después.
  if (document.documentElement.dataset.loaded) labelFontsReady();
  const late = takeTurn();
  try {
    // Con /demo o ?src= el archivo todavía está bajando: sin esto la barra diría "Ningún archivo abierto".
    if (document.documentElement.dataset.loaded) setStatus('status.reading', null, 'busy');
    const source = await readSourceFromLocation();
    if (source && !late()) await open(source.name, source.bytes);
    if (!source && DEMO_PATH.test(location.pathname)) await openExample();
    selectFromHash();
  } catch (error) {
    if (!late()) setStatus('status.linkFailed', { reason: error.message }, 'error');
  }
  // El guion de la cabecera ya mostró el visor; si no se abrió nada, vuelve la portada.
  if (!state.file) {
    delete document.documentElement.dataset.loaded;
    if (state.status.tone === 'busy') setStatus('status.idle');
  }
  window.addEventListener('hashchange', selectFromHash);

  acceptLaunchedFiles();
  keepOffline();
}

// Instalado como PWA, abrir un .pkt desde el sistema lo manda por launchQueue
// (file_handlers en el manifiesto). Sólo Chromium de escritorio lo soporta.
function acceptLaunchedFiles() {
  if (!('launchQueue' in window)) return;
  window.launchQueue.setConsumer(async ({ files }) => {
    const [handle] = files ?? [];
    if (handle) await openFile(await handle.getFile());
  });
}

// Se registra al final para que la descarga del shell no compita con la carga inicial.
function keepOffline() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

start();
