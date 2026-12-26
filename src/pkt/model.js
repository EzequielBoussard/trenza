import { t } from '../i18n.js';
import { readAccessLists, readDhcpPools, readInterfaces, readRoutes, readRoutingProtocols, readVlans } from './config.js';

const DEVICE_CATEGORIES = [
  { match: /router/i, category: 'router' },
  { match: /switch|bridge|\bhub/i, category: 'switch' },
  { match: /access\s*point|wireless|wrt|wrs|repeater|home\s*gateway/i, category: 'wireless' },
  { match: /server/i, category: 'server' },
  { match: /laptop|tablet|pda|smartphone|phone/i, category: 'endpoint' },
  { match: /\bpc\b|desktop|printer|tv|thin\s*client/i, category: 'endpoint' },
  { match: /cloud|wan|dsl|cable\s*modem|modem|cell\s*tower/i, category: 'cloud' },
  { match: /firewall|asa|security\s*appliance/i, category: 'security' },
  { match: /\bmcu|\bsbc|\biot|\bplc\b|\bhmi\b|sensor|actuator|smart/i, category: 'iot' },
];

// Con \b, para que "TabletPC" no caiga en infraestructura por "table".
const INFRASTRUCTURE = /power distribution|coaxial\s*splitter|\b(rack|shelf|table)\b/i;

function childNamed(parent, tagName) {
  for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
    if (child.tagName === tagName) return child;
  }
  return null;
}

const childText = (parent, tagName) => childNamed(parent, tagName)?.textContent.trim() ?? '';

function childrenNamed(parent, tagName) {
  const found = [];
  for (let child = parent.firstElementChild; child; child = child.nextElementSibling) {
    if (child.tagName === tagName) found.push(child);
  }
  return found;
}

function classify(typeText, modelText) {
  const subject = `${typeText} ${modelText}`;
  if (INFRASTRUCTURE.test(subject)) return 'infrastructure';
  for (const rule of DEVICE_CATEGORIES) {
    if (rule.match.test(subject)) return rule.category;
  }
  return 'other';
}

// Si el switch se configuró desde la interfaz gráfica, las VLAN sólo están en el XML: la
// running-config no las nombra.
function vlansFromEngine(engine) {
  const declared = childNamed(engine, 'VLANS');
  if (!declared) return [];

  return childrenNamed(declared, 'VLAN')
    .map((vlan) => ({ id: vlan.getAttribute('number') || '', name: vlan.getAttribute('name') || '' }))
    .filter((vlan) => vlan.id);
}

// La clase de puerto, del TYPE del XML: eCopperFastEthernet, eSmartSerial, eHostWirelessN...
function portKind(port) {
  const type = childText(port, 'TYPE');
  const ethernet = type.match(/(?:Gigabit|Fast)?Ethernet$/);
  if (ethernet) return ethernet[0];
  if (/Serial$/.test(type)) return 'Serial';
  if (/Wireless\w*$/.test(type)) return 'Wi-Fi';
  if (/Bluetooth$/.test(type)) return 'Bluetooth';
  if (/Coaxial$/.test(type)) return 'Coaxial';
  // El puerto celular viene sin tipo: lo dice el modelo de su módulo (PT-TABLETPC-NM-3G).
  if (!type && /3G/.test(childText(port.parentNode, 'MODEL'))) return '3G/4G';
  return '';
}

// 0.0.0.0 es un campo sin completar.
function givenAddress(parent, tagName) {
  const address = childText(parent, tagName);
  return address === '0.0.0.0' ? '' : address;
}

// Encendido, con DHCP y sin dirección, el servidor todavía no contestó.
function addressesOf(port, enabled) {
  const dhcp = childText(port, 'PORT_DHCP_ENABLE') === 'true';
  const ip = childText(port, 'IP');
  const addresses = [];
  if (ip) addresses.push({ address: ip, mask: childText(port, 'SUBNET'), ...(dhcp && { dhcp }) });
  else if (dhcp && enabled) addresses.push({ address: 'dhcp', mask: '', pending: true });

  const ipv6 = childNamed(port, 'IPV6_ADDRESSES');
  for (const own of ipv6 ? childrenNamed(ipv6, 'IPV6_ADDRESS') : []) {
    addresses.push({ address: `${childText(own, 'ADDRESS')}/${childText(own, 'PREFIX')}`, mask: '' });
  }
  return addresses;
}

// El XML guarda el nombre de un puerto sólo en los controladores de Wi-Fi, y su orden no es el de la
// configuración: de los demás sale qué clase de puerto es.
function interfacesFromPorts(engine) {
  // Hasta 5.x hay una sola puerta de enlace para todo el equipo.
  const deviceGateway = childText(engine, 'GATEWAY');
  const interfaces = [];
  for (const port of engine.getElementsByTagName('PORT')) {
    const enabled = childText(port, 'POWER') !== 'false';
    const addresses = addressesOf(port, enabled);
    const mac = childText(port, 'MACADDRESS');
    if (addresses.length === 0 && !mac) continue;
    // Una tablet guarda acá una puerta de enlace IPv4, que no usa.
    const gateway6 = childText(port, 'IPV6_PORT_GATEWAY');
    interfaces.push({
      name: childText(port, 'NAME'),
      kind: portKind(port),
      addresses,
      mac,
      gateway: childText(port, 'PORT_GATEWAY') || deviceGateway,
      ...(gateway6.includes(':') && { gateway6 }),
      description: '',
      enabled,
    });
  }

  // Un router hogareño guarda aparte la dirección de su red interna. Si sólo hace de access point, no tiene.
  const lan = givenAddress(engine, 'LAN_IP_ADDRESS');
  if (lan) {
    const addresses = [{ address: lan, mask: childText(engine, 'LAN_SUBNET_MASK') }];
    interfaces.push({ name: 'LAN', addresses, mac: '', gateway: '', description: '', enabled: true });
  }
  return interfaces;
}

// Lo que reparte un servidor o un router hogareño. El grupo de fábrica, sin puerta de enlace ni lugares,
// no reparte nada.
function poolsFromEngine(engine) {
  const pools = [];
  for (const root of [childNamed(engine, 'DHCP_SERVER'), childNamed(engine, 'DHCP_SERVERS')]) {
    for (const pool of root?.getElementsByTagName('POOL') ?? []) {
      if (childText(pool.parentNode.parentNode, 'ENABLED') !== '1') continue;
      const gateway = givenAddress(pool, 'DEFAULT_ROUTER');
      if (!gateway && !Number(childText(pool, 'MAX_USERS'))) continue;
      const [start, end] = [childText(pool, 'START_IP'), childText(pool, 'END_IP')];
      pools.push({
        name: childText(pool, 'NAME'),
        network: childText(pool, 'NETWORK'),
        mask: childText(pool, 'MASK'),
        gateway,
        dns: givenAddress(pool, 'DNS_SERVER'),
        range: end === '255.255.255.255' ? start : `${start} - ${end}`,
      });
    }
  }
  return pools;
}

// De la configuración se listan las interfaces con dirección o descripción y los puertos apagados.
// Un Vlan1 sin dirección viene apagado de fábrica: no dice nada.
const worthListing = (entry) => entry.addresses.length > 0 || Boolean(entry.description)
  || (!entry.enabled && /ethernet|serial/i.test(entry.name) && !entry.name.includes('.'));

function interfacesOf(engine, configured) {
  const listed = configured.filter(worthListing);
  const addressed = (entries) => entries.some((entry) => entry.addresses.some((own) => !own.pending));
  if (addressed(listed)) return listed;
  // Sin IOS vale lo que traiga cada PORT; con IOS, sólo si la dirección está nada más que ahí (DHCP).
  const ports = interfacesFromPorts(engine);
  return configured.length === 0 || addressed(ports) ? ports : listed;
}

// Todas, también las de puertos sin dirección, y sólo los dígitos: se buscan en cualquier formato.
function macsOf(engine) {
  const macs = new Set();
  for (const port of engine.getElementsByTagName('PORT')) {
    const mac = childText(port, 'MACADDRESS').replace(/[^0-9a-f]/gi, '').toLowerCase();
    if (mac) macs.add(mac);
  }
  return [...macs];
}

// Las redes Wi-Fi que emite el equipo o la que usa su placa. Sin una radio encendida el nombre no dice
// nada: toda computadora trae el de fábrica.
function wifiOf(engine, interfaces) {
  if (!interfaces.some((entry) => entry.kind === 'Wi-Fi' && entry.enabled)) return '';
  const names = [...engine.getElementsByTagName('SSID')].map((node) => node.textContent.trim());
  return [...new Set(names)].filter(Boolean).join(', ');
}

const PLACE_ROOT = '0';
const PLACE_DEVICE = '6';

// Cada nodo de la vista física por su UUID: ciudad, edificio, armario, rack, mesa, equipo.
function readPlaces(root) {
  const places = new Map();
  const workspace = root.getElementsByTagName('PHYSICALWORKSPACE')[0];
  if (!workspace) return places;
  for (const node of workspace.getElementsByTagName('NODE')) {
    const uuid = childText(node, 'UUID_STR');
    if (uuid) places.set(uuid, { type: childText(node, 'TYPE'), name: childText(node, 'NAME') });
  }
  return places;
}

// El equipo guarda la ruta de UUID desde Intercity hasta sí mismo; se nombra lo del medio.
export function locationOf(path, places) {
  return path.split(',')
    .map((uuid) => places.get(uuid.trim()))
    .filter((place) => place && place.type !== PLACE_ROOT && place.type !== PLACE_DEVICE)
    .map((place) => place.name);
}

// Los archivos hasta 7.1, y algunos posteriores, no traen SAVE_REF_ID: sus enlaces nombran a cada equipo
// por su posición en la lista.
function readDevice(deviceNode, index, places) {
  const engine = childNamed(deviceNode, 'ENGINE');
  if (!engine) return null;

  const id = childText(engine, 'SAVE_REF_ID') || String(index);

  const typeNode = childNamed(engine, 'TYPE');
  const typeText = typeNode ? typeNode.textContent.trim() : '';
  const modelText = typeNode ? typeNode.getAttribute('model') || '' : '';
  const category = classify(typeText, modelText);

  const configNode = childNamed(engine, 'RUNNINGCONFIG');
  const configLines = configNode
    ? childrenNamed(configNode, 'LINE').map((line) => line.textContent.replace(/\r/g, ''))
    : [];

  // Todas, también las que no tienen IP: un puerto de acceso dice a qué VLAN pertenece.
  const configured = readInterfaces(configLines);
  const interfaces = interfacesOf(engine, configured);
  const workspace = childNamed(deviceNode, 'WORKSPACE');
  const logical = workspace ? childNamed(workspace, 'LOGICAL') : null;

  return {
    id,
    name: childText(engine, 'NAME') || childText(engine, 'SYS_NAME') || t('device.unnamed'),
    type: typeText,
    model: modelText,
    category,
    x: logical ? Number(childText(logical, 'X')) || 0 : 0,
    y: logical ? Number(childText(logical, 'Y')) || 0 : 0,
    location: workspace ? locationOf(childText(workspace, 'PHYSICAL'), places) : [],
    interfaces,
    wifi: wifiOf(engine, interfaces),
    macs: macsOf(engine),
    vlans: readVlans(configLines, configured, vlansFromEngine(engine)),
    routes: readRoutes(configLines),
    routing: readRoutingProtocols(configLines, configured),
    accessLists: readAccessLists(configLines, configured),
    pools: [...readDhcpPools(configLines), ...poolsFromEngine(engine)],
    runningConfig: configLines,
    links: [],
  };
}

function readLink(linkNode) {
  const cable = childNamed(linkNode, 'CABLE');
  if (!cable) return null;

  const ports = childrenNamed(cable, 'PORT');
  return {
    from: childText(cable, 'FROM'),
    to: childText(cable, 'TO'),
    fromPort: ports[0] ? ports[0].textContent.trim() : '',
    toPort: ports[1] ? ports[1].textContent.trim() : '',
    media: childText(linkNode, 'TYPE'),
    wiring: childText(cable, 'TYPE'),
    functional: childText(cable, 'FUNCTIONAL') !== 'false',
    // En metros; hasta 5.x viene en 0.
    length: Number(childText(cable, 'LENGTH')) || 0,
  };
}

// Nada de esto se lee, y pesa más de la mitad del XML: sobre todo el ambiente de la vista física y,
// en una actividad, la corrección y los bloqueos.
const UNREAD = [
  'ENVIRONMENT', 'FILE_MANAGER', 'THING_MODEL', 'PIXMAPBANK',
  'WIRELESS_CLIENT', 'CELLULAR_CLIENT', 'BLUETOOTH_MANAGER', 'ALGORITHM_SETTINGS', 'EMAIL_CLIENT',
  'PHYSICAL_CPUR', 'COORD_SETTINGS', 'USER_APPS', 'EXT_ATTRIBUTES', 'IOE_CLIENT', 'NDV6',
  'DHCPV6_MAIN', 'PARENT_PATH',
  'COMPARISONS', 'INITIALSETUP', 'LOCKINGTREE',
  'OPTIONS', 'SCRIPT_MODULE', 'COMMAND_LOGS', 'GEOVIEW_GRAPHICSITEMS', 'NOTES', 'LICENSE_MANAGER', 'SECURITY',
  'VTP', 'STARTUPCONFIG', 'DNS_CLIENT', 'DHCP_CLIENT', 'TERMINAL_SETTINGS', 'SIG_IPSPROCESS', 'LOCK_SETTINGS',
  // De cada PORT se leen NAME, TYPE, POWER, MACADDRESS, las direcciones, las puertas de enlace y si va por DHCP.
  'PINS', 'BANDWIDTH', 'FULLDUPLEX', 'AUTONEGOTIATEBANDWIDTH', 'AUTONEGOTIATEDUPLEX', 'AUTONEGOTIATESPEED',
  'SPEED', 'BIA', 'CLOCKRATE', 'CLOCKRATEFLAG', 'CHANNEL', 'CHANNEL5GHZ', 'COVERAGERANGE', 'MEDIATYPE',
  'SAVED_FULLDUPLEX', 'UP_METHOD', 'TIMEOUT', 'PORT_DNS', 'DHCP_SERVER_IP', 'PC_FIREWALL',
  'PC_IPV6_FIREWALL', 'ND_SUPPRESSED', 'IP_UNNUMBERED', 'FIBERMULTIMODE', 'IPV6_ENABLED', 'IPV6_ADDRESS_AUTOCONFIG',
  'IPV6_LINK_LOCAL', 'IPV6_DEFAULT_LINK_LOCAL', 'IPV6_PORT_DNS', 'IPV6_PORT_DHCP_ENABLED',
];

// Se saca del texto antes de armar el árbol, que es lo que más tarda al abrir. Si algo no
// cierra, el texto vuelve entero y el error lo da el parser.
export function withoutUnread(text) {
  const tags = new RegExp(`<(/?)(${UNREAD.join('|')})[\\s/>]`, 'g');
  const kept = [];
  let from = 0;
  let open = null;
  let depth = 0;
  for (const match of text.matchAll(tags)) {
    const [, closing, name] = match;
    const end = text.indexOf('>', match.index) + 1;
    if (!closing && text[end - 2] === '/') continue;
    if (!closing && depth === 0) {
      kept.push(text.slice(from, match.index));
      from = match.index;
      open = name;
    }
    if (name !== open) continue;
    depth += closing ? -1 : 1;
    if (depth !== 0) continue;
    // De la placa Wi-Fi se lee el nombre de su red, que va antes que los perfiles guardados.
    if (name === 'WIRELESS_CLIENT') kept.push(text.slice(from, end).match(/<SSID(?:\/>|>[^<]*<\/SSID>)/)?.[0] ?? '');
    from = end;
  }
  if (depth !== 0) return text;
  kept.push(text.slice(from));
  return kept.join('');
}

// Cada renglón de sangría es un nodo de texto, y hay más de esos que etiquetas. En un CDATA (el HTML
// de las instrucciones) un salto entre etiquetas puede valer un espacio: ahí no se toca.
export function withoutIndentation(text) {
  return text.split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map((part, index) => (index % 2 ? part : part.replace(/>\n\s*</g, '><')))
    .join('');
}

// XML no admite caracteres de control, y IOS los guarda: `banner motd` va entre 2 Ctrl+C. Se
// escriben como los muestra IOS, ^C.
export function printable(text) {
  return text.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, (char) => `^${String.fromCharCode(char.charCodeAt(0) + 64)}`);
}

// Una actividad (.pka) guarda la red en el estado en que se guardó, la inicial y la de respuesta;
// se muestra la primera, que es la que abre Packet Tracer. Las instrucciones son páginas HTML.
function readInstructions(root) {
  const activity = childNamed(root, 'ACTIVITY');
  const instructions = activity ? childNamed(activity, 'INSTRUCTIONS') : null;
  if (!instructions) return [];
  return childrenNamed(instructions, 'PAGE').map((page) => page.textContent).filter((page) => page.trim());
}

export function buildNetworkModel(xmlText) {
  const lean = withoutIndentation(withoutUnread(xmlText));
  const document = new DOMParser().parseFromString(printable(lean), 'application/xml');
  if (document.querySelector('parsererror')) {
    throw new Error(t('error.xml'));
  }

  const root = document.documentElement;
  const network = root.getElementsByTagName('NETWORK')[0];
  if (!network) throw new Error(t('error.noTopology'));
  const { devices, links } = readNetwork(network, readPlaces(root));

  // Una actividad guarda también la red con la que arranca el alumno; la de respuesta no se lee.
  const start = root.tagName === 'PACKETTRACER5_ACTIVITY' ? childrenNamed(root, 'PACKETTRACER5')[1] : null;
  const startNetwork = start?.getElementsByTagName('NETWORK')[0];

  return {
    version: childText(root, 'VERSION') || t('panel.unknownVersion'),
    description: childText(network, 'DESCRIPTION'),
    instructions: readInstructions(root),
    devices,
    links,
    initial: startNetwork ? readNetwork(startNetwork, readPlaces(start)) : null,
  };
}

function readNetwork(network, places) {
  const devicesNode = childNamed(network, 'DEVICES');
  const linksNode = childNamed(network, 'LINKS');
  const devices = devicesNode
    ? childrenNamed(devicesNode, 'DEVICE').map((node, index) => readDevice(node, index, places)).filter(Boolean)
    : [];
  const links = linksNode ? childrenNamed(linksNode, 'LINK').map(readLink).filter(Boolean) : [];

  const byId = new Map(devices.map((device) => [device.id, device]));
  const connected = links.filter((link) => byId.has(link.from) && byId.has(link.to));

  for (const link of connected) {
    const { length } = link;
    byId.get(link.from).links.push({ port: link.fromPort, peerId: link.to, peerPort: link.toPort, length });
    byId.get(link.to).links.push({ port: link.toPort, peerId: link.from, peerPort: link.fromPort, length });
  }

  return { devices, links: connected };
}
