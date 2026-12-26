import { countOf, getLocale, t } from '../i18n.js';
import { CATEGORY_GLYPHS, CATEGORY_ORDER, CATEGORY_THREADS, selectVisible } from './graph.js';
import { renderRichText } from './rich-text.js';
import { differenceCount } from '../pkt/compare.js';
import { accessVlans, gatewaysOf, networkOf, subnetsOf } from '../pkt/query.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function createElement(tag, className, textContent) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (textContent !== undefined) node.textContent = textContent;
  return node;
}

export function createButton(className, label, onClick) {
  const button = createElement('button', className, label);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

// Con Alt, Ctrl o Cmd, una flecha es un atajo del navegador: Alt+izquierda vuelve a la página anterior.
export const isShortcut = (event) => event.altKey || event.ctrlKey || event.metaKey;

// El mismo símbolo y el mismo color que el equipo tiene en el diagrama.
export function categoryIcon(category) {
  const icon = document.createElementNS(SVG_NS, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('class', 'glyph');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('focusable', 'false');
  icon.style.setProperty('stroke', `var(--${CATEGORY_THREADS[category][0]})`);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', CATEGORY_GLYPHS[category]);
  icon.append(path);
  return icon;
}

export function definitionList(entries, valueClass = null) {
  const list = createElement('dl', 'facts');
  for (const [term, value] of entries) {
    list.append(createElement('dt', null, term), createElement('dd', valueClass, value));
  }
  return list;
}

export function panelHead(kind, title) {
  const header = createElement('header', 'panel-head');
  header.append(kind, createElement('h2', 'panel-head__title', title));
  return header;
}

// Una fila que filtra al apretarla, y otra vez lo deshace. `data` es el nombre y el valor del
// atributo con que se la vuelve a encontrar.
export function pickRow([data, value], pressed, onPick, ...content) {
  const button = createButton('pick-list__pick', undefined, onPick);
  button.dataset[data] = value;
  button.setAttribute('aria-pressed', String(pressed));
  button.append(...content);
  const item = createElement('li');
  item.append(button);
  return item;
}

// Una tabla que no entra se desplaza en su recuadro en vez de ensanchar el panel.
function scrollable(table) {
  const wrapper = createElement('div', 'table-scroller');
  wrapper.append(table);
  return wrapper;
}

// GigabitEthernet0/0.10 y una IPv6 entera no tienen dónde cortar: se corta antes del número del puerto o
// después de un ":", nunca en la palabra.
function withBreaks(text) {
  const parts = text.match(text.includes(':') ? /[^]*?:(?=[^:])|[^]+/g : /[^]*?[a-z]{3}(?=[0-9])|[^]+/gi) ?? [];
  return parts.flatMap((part, index) => (index === 0 ? [part] : [document.createElement('wbr'), part]));
}

// Entre 2 textos que se ven separados: sin esto el lector los pega ("192.168.1.15255.255.255.0").
// Va un espacio duro porque uno común se pierde al armar el texto que se lee.
export function spokenGap(text = ',\u00a0') {
  return createElement('span', 'visually-hidden', text);
}

// El renglón de abajo de una celda.
function subLine(text) {
  const fragment = document.createDocumentFragment();
  fragment.append(spokenGap(), createElement('span', 'table__sub', text));
  return fragment;
}

function dataTable(headings, rows) {
  const table = createElement('table', 'table');
  const headRow = createElement('tr');
  for (const key of headings) headRow.append(createElement('th', null, t(key)));

  const head = createElement('thead');
  head.append(headRow);

  const body = createElement('tbody');
  for (const cells of rows) {
    const row = createElement('tr');
    for (const { text, sub, mono, wrap, lines } of cells) {
      const className = [mono && 'table__mono', wrap && 'table__wrap', lines && 'table__lines']
        .filter(Boolean).join(' ');
      const cell = createElement('td', className || null);
      if (wrap) cell.append(...withBreaks(text));
      else cell.textContent = text;
      if (sub) cell.append(subLine(sub));
      row.append(cell);
    }
    body.append(row);
  }

  table.append(head, body);
  return scrollable(table);
}

// La máscara va debajo de la dirección y más tenue: en una columna aparte la tabla no entra en
// el panel, y para quien sólo quiere saber la dirección es un dato secundario. Igual la descripción o la MAC.
function interfaceTable(interfaces) {
  return dataTable(['table.interface', 'table.address', 'table.state'], interfaces.flatMap((entry) => {
    const addresses = entry.addresses.length > 0 ? entry.addresses : [{ address: '-' }];
    // Sin nombre en el archivo vale la clase de puerto.
    const label = entry.name || entry.kind || entry.mac || '-';
    const about = entry.description || (entry.mac !== label && entry.mac);
    return addresses.map(({ address, mask, dhcp, virtual }, index) => [
      { text: label, mono: true, wrap: true, sub: index === 0 && about },
      { text: address, mono: true, wrap: true, sub: [mask, dhcp && 'DHCP', virtual && 'HSRP'].filter(Boolean).join(' · ') },
      { text: t(entry.enabled ? 'table.up' : 'table.down') },
    ]);
  }));
}

// Las abreviaturas de `show vlan brief`: con los nombres enteros la tabla no entra en el panel.
const PORT_ABBREVIATIONS = [
  [/^TenGigabitEthernet/i, 'Te'], [/^GigabitEthernet/i, 'Gi'], [/^FastEthernet/i, 'Fa'],
  [/^Ethernet/i, 'Et'], [/^Serial/i, 'Se'], [/^Port-channel/i, 'Po'],
];

function shortPort(name) {
  for (const [long, short] of PORT_ABBREVIATIONS) if (long.test(name)) return name.replace(long, short);
  return name;
}

// Agrupada por VLAN: por puerto, un switch de 24 bocas serían 24 renglones.
function vlanTable(vlans) {
  // Las columnas de voz y de subinterfaces sólo aparecen si algún puerto las usa.
  const voice = vlans.some((vlan) => vlan.voice.length > 0);
  const routed = vlans.some((vlan) => vlan.routed.length > 0);
  const headings = ['table.vlan', 'table.accessPorts'];
  if (voice) headings.push('table.voicePorts');
  headings.push('table.trunkPorts');
  if (routed) headings.push('table.routedPorts');
  const list = (names) => names.map(shortPort).join(', ') || '-';
  const trunk = (vlan, name) => (vlan.native.includes(name) ? `${name} (${t('table.native')})` : name);

  return dataTable(headings, vlans.map((vlan) => {
    const cells = [
      { text: vlan.id, sub: vlan.name, mono: true },
      { text: list(vlan.ports), mono: true, wrap: true },
    ];
    if (voice) cells.push({ text: list(vlan.voice), mono: true, wrap: true });
    cells.push({ text: list(vlan.trunks.map((name) => trunk(vlan, name))), mono: true, wrap: true });
    if (routed) cells.push({ text: list(vlan.routed), mono: true, wrap: true });
    return cells;
  }));
}

function routeTable(routes) {
  return dataTable(
    ['table.destination', 'table.mask', 'table.via'],
    routes.map((route) => [
      { text: route.destination, mono: true },
      { text: route.mask || '-', mono: true },
      { text: route.via, mono: true, wrap: true, sub: route.distance && t('table.distance', { distance: route.distance }) },
    ]),
  );
}

// Las direcciones que reparte por DHCP.
function poolTable(pools) {
  return dataTable(['table.pool', 'table.network', 'panel.gateway'], pools.map((pool) => [
    { text: pool.name, mono: true, wrap: true },
    { text: networkOf({ address: pool.network, mask: pool.mask })?.cidr ?? (pool.network || '-'), mono: true, sub: pool.range },
    { text: pool.gateway || '-', mono: true, sub: pool.dns && `DNS ${pool.dns}` },
  ]));
}

// "RIP v2", "OSPF 1", "EIGRP 100"
function protocolLabel(entry) {
  const version = entry.version ? `v${entry.version}` : '';
  return [entry.protocol, entry.id, version].filter(Boolean).join(' ');
}

function routingTable(routing) {
  const passive = routing.some((entry) => entry.passive.length > 0);
  const headings = ['table.protocol', 'table.networks'];
  if (passive) headings.push('table.passive');

  return dataTable(headings, routing.map((entry) => {
    const label = [protocolLabel(entry), entry.routerId && `router-id ${entry.routerId}`].filter(Boolean);
    const cells = [
      { text: label.join('\n'), lines: true },
      { text: entry.networks.join('\n') || '-', mono: true, lines: true, wrap: true },
    ];
    if (passive) cells.push({ text: entry.passive.join('\n') || '-', mono: true, lines: true, wrap: true });
    return cells;
  }));
}

function accessListTable(lists) {
  const applied = (entry) => [
    ...entry.inbound.map((name) => `${name} in`),
    ...entry.outbound.map((name) => `${name} out`),
  ];

  return dataTable(
    ['table.accessList', 'table.aclRules', 'table.aclApplied'],
    lists.map((entry) => [
      { text: entry.id, mono: true },
      { text: entry.rules.join('\n') || '-', mono: true, lines: true, wrap: true },
      { text: applied(entry).join('\n') || '-', mono: true, lines: true, wrap: true },
    ]),
  );
}

// El lector de pantalla dice "conectado a" en vez de nombrar la flecha.
function arrow() {
  const node = createElement('span', 'connections__arrow');
  const glyph = createElement('span', null, '↔');
  glyph.setAttribute('aria-hidden', 'true');
  node.append(glyph, spokenGap(`\u00a0${t('panel.connectedTo')}\u00a0`));
  return node;
}

// El vecino es un botón que lo elige: así se recorre la red cable por cable desde el panel.
function peerName(peer, { onPick, canPick }) {
  if (!peer || !canPick(peer)) return createElement('span', 'connections__peer', peer?.name ?? t('panel.unknownPeer'));
  return createButton('connections__peer connections__peer--pick', peer.name, () => onPick(peer.id));
}

// El resultado cambia en su lugar: rehacer el panel le sacaría el foco al selector.
function pathSection(device, devicesById, picking) {
  const { targets, chosen, pathTo, onChoose } = picking.path;
  const wrapper = createElement('div', 'path');
  const label = createElement('label', 'field');
  label.append(createElement('span', 'panel-text', t('panel.pathAbout')));
  const select = createElement('select', 'field__input');
  select.append(new Option(t('panel.pathPick'), ''));
  for (const target of targets) if (target.id !== device.id) select.append(new Option(target.name, target.id));
  select.value = chosen ?? '';
  label.append(select);

  const result = createElement('div', 'path__result');
  result.setAttribute('aria-live', 'polite');
  // Fuera de la región que se anuncia: si no, el lector leería el botón como parte del camino.
  const clear = createButton('button button--quiet button--small', t('panel.pathClear'), () => {
    select.value = '';
    onChoose(null);
    show(null);
    select.focus();
  });
  const show = (targetId) => {
    result.replaceChildren();
    clear.hidden = !targetId;
    if (!targetId) return;
    const steps = pathTo(targetId);
    if (!steps) {
      result.append(createElement('p', 'panel-text', t('panel.pathNone')));
      return;
    }
    const list = createElement('ol', 'path__steps');
    for (const step of steps) {
      const item = createElement('li', 'path__step');
      const ports = [step.in && t('panel.pathIn', { port: step.in }), step.out && t('panel.pathOut', { port: step.out })];
      item.append(
        step.id === device.id ? createElement('span', 'connections__peer', device.name) : peerName(devicesById.get(step.id), picking),
        spokenGap(),
        createElement('span', 'path__ports', ports.filter(Boolean).join(' · ')),
      );
      list.append(item);
    }
    result.append(createElement('p', 'panel-text', t('panel.pathFound', { links: countOf('links', steps.length - 1) })), list);
  };

  select.addEventListener('change', () => {
    onChoose(select.value || null);
    show(select.value);
  });
  show(chosen);
  wrapper.append(label, result, clear);
  return wrapper;
}

function connectionList(device, devicesById, picking) {
  const meters = new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 1 });
  const list = createElement('ul', 'connections');
  // Por puerto y con los números como números: Fa0/2 va antes que Fa0/10.
  const byPort = new Intl.Collator(undefined, { numeric: true });
  for (const connection of [...device.links].sort((first, second) => byPort.compare(first.port, second.port))) {
    const item = createElement('li', 'connections__item');
    item.append(
      createElement('span', 'connections__port', connection.port || t('panel.unnamedPort')),
      arrow(),
      peerName(devicesById.get(connection.peerId), picking),
    );
    if (connection.peerPort) item.append(spokenGap());
    item.append(createElement('span', 'connections__peer-port', connection.peerPort || ''));
    if (connection.length > 0) {
      const length = t('panel.cableLength', { length: meters.format(connection.length) });
      item.append(spokenGap(), createElement('span', 'connections__length', length));
    }
    list.append(item);
  }
  return list;
}

export function section(title, content, action) {
  const wrapper = createElement('section', 'panel-section');
  const heading = createElement('h3', 'panel-section__title', title);
  if (action) {
    const head = createElement('div', 'panel-section__head');
    head.append(heading, action);
    wrapper.append(head, content);
  } else {
    wrapper.append(heading, content);
  }
  return wrapper;
}

// Seleccionar a mano una configuración larga en un teléfono es casi imposible.
function copyButton(text) {
  if (!navigator.clipboard) return null;
  const wrapper = createElement('span');
  const said = createElement('span', 'visually-hidden');
  said.setAttribute('role', 'status');
  const button = createButton('button button--quiet button--small', t('panel.copy'), async () => {
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = t('panel.copied');
      said.textContent = t('panel.copiedConfig');
    } catch {
      // Sin permiso para el portapapeles el botón queda como estaba.
    }
  });
  button.setAttribute('aria-label', t('panel.copyConfig'));
  wrapper.append(button, said);
  return wrapper;
}

export function renderDeviceInspector(container, device, devicesById, picking) {
  container.replaceChildren();

  const kind = createElement('p', 'panel-head__kind panel-head__kind--typed');
  kind.append(categoryIcon(device.category), t(`category.${device.category}`));
  const header = panelHead(kind, device.name);
  header.append(createElement('p', 'panel-head__about', t(`category.${device.category}.about`)));
  container.append(header);

  const gateway = gatewaysOf(device);
  const identity = [
    [t('panel.model'), device.model || '-'],
    [t('panel.links'), device.links.length],
  ];
  if (gateway) identity.push([t('panel.gateway'), gateway]);
  if (device.wifi) identity.push([t('panel.wifi'), device.wifi]);
  for (const vlan of accessVlans(device, devicesById)) {
    identity.push([t(vlan.voice ? 'panel.voiceVlan' : 'panel.vlan'), t('panel.vlanVia', {
      vlan: vlan.name ? `${vlan.id} ${vlan.name}` : vlan.id,
      port: vlan.port,
      device: vlan.switchName,
    })]);
  }
  if (device.location.length > 0) identity.push([t('panel.location'), device.location.join(' › ')]);

  if (picking.review.length > 0) {
    container.append(section(t('panel.review'), reviewList(picking.review, devicesById, picking, device.id)));
  }
  if (picking.change) container.append(section(t('panel.changes'), changeSection(picking.change)));
  container.append(section(t('panel.identity'), definitionList(identity)));

  if (device.interfaces.length > 0) {
    container.append(section(t('panel.interfaces'), interfaceTable(device.interfaces)));
  }

  if (device.pools.length > 0) {
    container.append(section('DHCP', poolTable(device.pools)));
  }

  if (device.vlans.length > 0) {
    container.append(section(t('panel.vlans'), vlanTable(device.vlans)));
  }

  if (device.routes.length > 0) {
    container.append(section(t('panel.routes'), routeTable(device.routes)));
  }

  if (device.routing.length > 0) {
    container.append(section(t('panel.routing'), routingTable(device.routing)));
  }

  if (device.accessLists.length > 0) {
    container.append(section(t('panel.accessLists'), accessListTable(device.accessLists)));
  }

  if (device.links.length > 0) {
    container.append(section(t('panel.links'), connectionList(device, devicesById, picking)));
    container.append(section(t('panel.path'), pathSection(device, devicesById, picking)));
  }

  if (device.runningConfig.length > 0) {
    const text = device.runningConfig.join('\n');
    const code = createElement('pre', 'code-block');
    code.textContent = text;
    container.append(section('running-config', code, copyButton(text)));
  }
  markScrollable(container);
}

// Lo que se desplaza tiene que poder recorrerse con el teclado: sólo eso es una parada del
// tabulador, con el nombre de su sección. Hay que volver a medir si el panel cambia de ancho.
export function markScrollable(container) {
  for (const box of container.querySelectorAll('.table-scroller, .code-block')) {
    const scrolls = box.scrollWidth > box.clientWidth + 1 || box.scrollHeight > box.clientHeight + 1;
    if (scrolls === box.hasAttribute('tabindex')) continue;
    if (scrolls) {
      box.tabIndex = 0;
      box.setAttribute('role', 'region');
      box.setAttribute('aria-label', box.closest('section')?.querySelector('h3')?.textContent ?? '');
    } else {
      for (const name of ['tabindex', 'role', 'aria-label']) box.removeAttribute(name);
    }
  }
}

// Qué tipos de equipo hay, con su símbolo y para qué sirven. Elegir uno deja a la vista sólo
// esos; los que están ocultos (la infraestructura, por omisión) quedan como texto.
function categoryKey(devices, { onFilter, filtering, hidden }) {
  const counts = new Map();
  for (const device of devices) counts.set(device.category, (counts.get(device.category) ?? 0) + 1);

  const list = createElement('ul', 'key');
  for (const category of CATEGORY_ORDER.filter((entry) => counts.has(entry))) {
    const item = createElement('li', 'key__item');
    const about = createElement('p', 'key__about', t(`category.${category}.about`));
    about.id = `key-about-${category}`;

    const pickable = !hidden(category);
    const row = pickable ? createButton('key__row', undefined, () => onFilter(category)) : createElement('div', 'key__row');
    row.append(
      categoryIcon(category),
      createElement('span', 'key__name', t(`category.${category}`)),
      spokenGap(),
      createElement('span', 'key__count', String(counts.get(category))),
    );
    if (pickable) {
      row.dataset.category = category;
      row.setAttribute('aria-pressed', String(category === filtering));
      row.setAttribute('aria-describedby', about.id);
    }
    item.append(row, about);
    list.append(item);
  }
  return list;
}

// En una red de miles de equipos copiados, un aviso puede nombrar a 100 y haber cientos de avisos.
const REVIEW_SHOWN = 20;
const NAMES_SHOWN = 5;

// Cada {nombre} de la plantilla es un texto o un equipo, que va como botón para elegirlo. El equipo
// cuyo panel está abierto va sin botón, y varios se unen como los escribiría una persona.
function reviewList(findings, devicesById, picking, currentId) {
  const name = (id) => (id === currentId
    ? createElement('span', 'connections__peer', devicesById.get(id)?.name ?? '')
    : peerName(devicesById.get(id), picking));
  const joined = (ids) => {
    const shown = ids.length > NAMES_SHOWN + 1 ? ids.slice(0, NAMES_SHOWN) : ids;
    const items = shown.map(name);
    if (shown.length < ids.length) items.push(t('panel.reviewOthers', { count: ids.length - shown.length }));
    const fragment = document.createDocumentFragment();
    const parts = new Intl.ListFormat(getLocale(), { type: 'conjunction' }).formatToParts(items.map((_, index) => String(index)));
    for (const part of parts) fragment.append(part.type === 'element' ? items[Number(part.value)] : part.value);
    return fragment;
  };

  const list = createElement('ul', 'review');
  for (const finding of findings.slice(0, REVIEW_SHOWN)) {
    const [first, second] = finding.devices;
    const values = {
      device: () => name(first),
      peer: () => name(second),
      devices: () => joined(finding.devices),
      address: () => finding.address ?? finding.addresses[0],
      peerAddress: () => finding.addresses[1],
      port: () => finding.port ?? finding.ports[0],
      peerPort: () => finding.ports[1],
      gateway: () => finding.gateway,
      network: () => finding.network,
    };
    const item = createElement('li', 'review__item');
    t(`review.${finding.kind}`).split(/\{(\w+)\}/).forEach((piece, index) => {
      item.append(index % 2 === 0 ? piece : values[piece]());
    });
    item.append(spokenGap('\u00a0'), createElement('span', 'review__fix', t(`review.fix.${finding.kind}`)));
    if (picking.onShow) {
      item.append(createButton('button button--quiet button--small review__show', t('panel.reviewShow'),
        () => picking.onShow(finding.devices)));
    }
    list.append(item);
  }
  if (findings.length > REVIEW_SHOWN) {
    list.append(createElement('li', 'review__item review__more', t('panel.reviewMore', { count: findings.length - REVIEW_SHOWN })));
  }
  return list;
}

const AUTOMATIC_IPV4 = '169.254.0.0/16';

function subnetList(subnets, { onSubnet, subnetFilter }) {
  const list = createElement('ul', 'pick-list');
  for (const { cidr, count } of subnets) {
    // La que el equipo se pone solo cuando el DHCP no le contesta: casi siempre es un error.
    const note = cidr === AUTOMATIC_IPV4 ? [spokenGap(), createElement('span', 'pick-list__note', t('panel.subnetAutomatic'))] : [];
    list.append(pickRow(['subnet', cidr], cidr === subnetFilter, () => onSubnet(cidr),
      createElement('span', 'pick-list__text', cidr),
      ...note,
      spokenGap(),
      createElement('span', 'pick-list__count', countOf('devices', count))));
  }
  return list;
}

// Las marcas + y - van escritas, además del color. NVDA no lee el guion, así que lo agregado y lo
// quitado van en ins y del, que sí anuncia.
const MARKS = { added: '+ ', removed: '- ', context: '  ' };
const DIFF_TAGS = { added: 'ins', removed: 'del', context: 'span' };
const diffLine = (type, text) => createElement(DIFF_TAGS[type], `diff__${type}`, MARKS[type] + text);

function changeSection(change) {
  const wrapper = createElement('div', 'change');
  if (change.added) wrapper.append(createElement('p', 'panel-text', t('panel.changeNew')));
  if (change.renamed) wrapper.append(createElement('p', 'panel-text', t('panel.renamed', { name: change.renamed })));

  if (change.addresses.length > 0) {
    const list = createElement('ul', 'change__addresses');
    for (const entry of change.addresses) {
      const key = ['gateway', 'wifi'].find((name) => entry[name]);
      const text = key ? `${t(`panel.${key}`)}: ${entry[key]}` : [entry.port, entry.address, entry.mask].filter(Boolean).join(' ');
      const item = createElement('li');
      item.append(diffLine(entry.type, text));
      list.append(item);
    }
    wrapper.append(list);
  }

  if (change.config.length > 0) {
    const code = createElement('pre', 'code-block diff');
    code.append(...change.config.map((entry) => diffLine(entry.type, `${entry.text}\n`)));
    wrapper.append(code);
  }
  return wrapper;
}

function compareSection(model, compare) {
  const wrapper = createElement('div', 'compare');
  const button = (label, action) => createButton('button button--quiet', label, action);

  if (!compare.result) {
    const actions = createElement('div', 'compare__actions');
    actions.append(button(t('panel.compareFile'), compare.onCompareFile));
    if (model.initial) actions.append(button(t('panel.compareInitial'), compare.onCompareInitial));
    wrapper.append(createElement('p', 'panel-text', t('panel.compareAbout')), actions);
    return section(t('panel.compare'), wrapper);
  }

  const { result } = compare;
  wrapper.append(createElement('p', 'panel-text', t('panel.comparedWith', { name: compare.label })));
  wrapper.append(definitionList([
    [t('panel.changedDevices'), result.changed.size],
    [t('panel.addedDevices'), result.added.length],
    [t('panel.removedDevices'), result.removed.length],
    [t('panel.addedLinks'), result.linksAdded.length],
    [t('panel.removedLinks'), result.linksRemoved.length],
    ...(result.linksMoved.length > 0 ? [[t('panel.movedLinks'), result.linksMoved.length]] : []),
  ]));

  if (differenceCount(result) === 0) {
    wrapper.append(createElement('p', 'panel-text', t('panel.noChanges')));
  } else {
    wrapper.append(createElement('p', 'panel-text', t('panel.compareLegend')));
    const list = createElement('ul', 'compare__list');
    const entry = (name, tag) => {
      const item = createElement('li');
      item.append(name, spokenGap(), createElement('span', 'compare__tag', t(tag)));
      return item;
    };
    const changed = model.devices.filter((device) => result.changed.has(device.id));
    list.append(
      ...changed.map((device) => entry(peerName(device, compare), 'panel.tagChanged')),
      ...result.added.map((device) => entry(peerName(device, compare), 'panel.tagNew')),
      ...result.removed.map((device) => entry(createElement('span', 'connections__peer', device.name), 'panel.tagRemoved')),
    );
    wrapper.append(list);
  }
  wrapper.append(button(t('panel.stopComparing'), compare.onStop));
  return section(t('panel.compare'), wrapper);
}

// Puede ser texto o HTML de Qt, que vacío igual trae su marcado.
function descriptionOf(text) {
  if (!text.trim()) return null;
  if (!/^\s*<(!doctype|html)/i.test(text)) return createElement('p', 'panel-text panel-text--lines', text);
  const { content } = renderRichText([text]);
  return content.textContent.trim() ? content : null;
}

// Cerradas de entrada: son varias pantallas de texto.
function activitySection(pages) {
  const { title, content } = renderRichText(pages);
  const wrapper = createElement('div');
  if (title) {
    const heading = createElement('p', 'activity__title', title);
    if (content.lang) heading.lang = content.lang;
    wrapper.append(heading);
  }
  const toggle = createElement('details', 'activity__toggle');
  toggle.append(createElement('summary', null, t('panel.readInstructions')), content);
  toggle.addEventListener('toggle', () => markScrollable(toggle));
  wrapper.append(toggle);
  return section(t('panel.activity'), wrapper);
}

export function renderNetworkSummary(container, model, { fileName, variant, onDownload, compare, review, ...filter }) {
  container.replaceChildren(panelHead(createElement('p', 'panel-head__kind', t('panel.summary')), t('panel.topology')));
  if (model.instructions.length > 0) container.append(activitySection(model.instructions));
  if (review.findings.length > 0) {
    const devicesById = new Map(model.devices.map((device) => [device.id, device]));
    const wrapper = createElement('div');
    wrapper.append(createElement('p', 'panel-text', t('panel.reviewAbout')));
    if (review.example) wrapper.append(createElement('p', 'panel-text review__example', t('panel.reviewExample')));
    wrapper.append(reviewList(review.findings, devicesById, review));
    container.append(section(t('panel.review'), wrapper));
  }
  container.append(
    compareSection(model, compare),
    section(t('panel.inventory'), categoryKey(model.devices, filter)),
  );
  const subnets = subnetsOf(model.devices.filter((device) => !filter.hidden(device.category)));
  if (subnets.length > 0) container.append(section(t('panel.subnets'), subnetList(subnets, filter)));

  const description = descriptionOf(model.description);
  if (description) container.append(section(t('panel.description'), description));
  container.append(section(t('panel.howTo'), createElement('p', 'panel-text', t('panel.howToText'))));

  const network = selectVisible(model, false);
  const button = createButton('button button--wide', t('panel.downloadFile'), onDownload);
  button.title = fileName;
  const file = createElement('div');
  file.append(definitionList([
    [t('panel.version'), model.version],
    [t('panel.variant'), t(`variant.${variant}`)],
    [t('panel.devices'), network.devices.length],
    [t('panel.links'), network.links.length],
  ]), button);

  container.append(section(t('panel.file'), file));
  markScrollable(container);
}
