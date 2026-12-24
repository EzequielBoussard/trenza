import { t } from '../i18n.js';
import { readAccessLists, readInterfaces, readRoutes, readRoutingProtocols, readVlans } from './config.js';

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

// El XML no guarda el nombre de cada puerto, y su orden no es el de la configuración: de un PORT
// sale qué clase de puerto es, su MAC, su dirección y si está encendido.
function interfacesFromPorts(engine) {
  // Hasta 5.x hay una sola puerta de enlace para todo el equipo.
  const deviceGateway = childText(engine, 'GATEWAY');
  const interfaces = [];
  for (const port of engine.getElementsByTagName('PORT')) {
    const ip = childText(port, 'IP');
    const mac = childText(port, 'MACADDRESS');
    if (!ip && !mac) continue;
    interfaces.push({
      name: '',
      kind: portKind(port),
      addresses: ip ? [{ address: ip, mask: childText(port, 'SUBNET') }] : [],
      mac,
      gateway: childText(port, 'PORT_GATEWAY') || deviceGateway,
      description: '',
      enabled: childText(port, 'POWER') !== 'false',
    });
  }
  return interfaces;
}

// De la configuración se listan las interfaces con dirección o descripción y los puertos apagados.
// Un Vlan1 sin dirección viene apagado de fábrica: no dice nada.
const worthListing = (entry) => entry.addresses.length > 0 || Boolean(entry.description)
  || (!entry.enabled && /ethernet|serial/i.test(entry.name) && !entry.name.includes('.'));

function interfacesOf(engine, configured) {
  const listed = configured.filter(worthListing);
  const addressed = (entries) => entries.some((entry) => entry.addresses.length > 0);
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
    interfaces: interfacesOf(engine, configured),
    macs: macsOf(engine),
    vlans: readVlans(configLines, configured, vlansFromEngine(engine)),
    routes: readRoutes(configLines),
    routing: readRoutingProtocols(configLines, configured),
    accessLists: readAccessLists(configLines, configured),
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
  // De cada PORT se leen TYPE, IP, SUBNET, MACADDRESS, PORT_GATEWAY y POWER.
  'PINS', 'BANDWIDTH', 'FULLDUPLEX', 'AUTONEGOTIATEBANDWIDTH', 'AUTONEGOTIATEDUPLEX', 'AUTONEGOTIATESPEED',
  'SPEED', 'BIA', 'CLOCKRATE', 'CLOCKRATEFLAG', 'CHANNEL', 'CHANNEL5GHZ', 'COVERAGERANGE', 'MEDIATYPE',
  'SAVED_FULLDUPLEX', 'UP_METHOD', 'TIMEOUT', 'PORT_DNS', 'PORT_DHCP_ENABLE', 'DHCP_SERVER_IP', 'PC_FIREWALL',
  'PC_IPV6_FIREWALL', 'ND_SUPPRESSED', 'IP_UNNUMBERED', 'FIBERMULTIMODE', 'IPV6_ENABLED', 'IPV6_ADDRESSES',
  'IPV6_ADDRESS_AUTOCONFIG', 'IPV6_LINK_LOCAL', 'IPV6_DEFAULT_LINK_LOCAL', 'IPV6_PORT_GATEWAY', 'IPV6_PORT_DNS',
  'IPV6_PORT_DHCP_ENABLED',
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
      open = name;
    }
    if (name !== open) continue;
    depth += closing ? -1 : 1;
    if (depth === 0) from = end;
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
