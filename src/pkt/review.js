// Errores de configuración que se ven en el archivo sin simular la red. No depende del DOM, así se
// prueba con node.
import { networkOf, parseAddress } from './query.js';

const KINDS = [
  'duplicate', 'subnets', 'vlan', 'shutdown', 'gateway', 'mask', 'pool', 'gatewayMissing', 'route', 'accessList', 'automatic',
];
const AUTOMATIC = { width: 32, shift: 16n, prefix: 0xa9fen };

const bare = (address) => String(address).trim().split(/[\s/]/)[0];
const isAutomatic = (parsed) => parsed.width === AUTOMATIC.width && parsed.value >> AUTOMATIC.shift === AUTOMATIC.prefix;
const isLinkLocal = (parsed) => parsed.width === 128 && parsed.value >> 118n === 0x3fan;

function contains(network, address) {
  const parsed = parseAddress(address);
  if (!parsed || parsed.width !== network?.width) return false;
  const shift = BigInt(network.width - network.length);
  return parsed.value >> shift === network.value >> shift;
}

const portOf = (device, name) => {
  const wanted = String(name).toLowerCase();
  return device.interfaces.find((entry) => entry.name && entry.name.toLowerCase() === wanted);
};

// Las redes IPv4 de una interfaz, con la dirección que la define: "10.0.0.1/30".
const ipv4Of = (entry) => (entry?.addresses ?? [])
  .map((address) => ({ address, network: networkOf(address) }))
  .filter(({ network }) => network?.width === 32);

// Grupos de cosas unidas: join une 2 y find dice a qué grupo pertenece una.
function groups() {
  const parent = new Map();
  const find = (node) => {
    if (!parent.has(node)) parent.set(node, node);
    let root = node;
    while (parent.get(root) !== root) root = parent.get(root);
    parent.set(node, root);
    return root;
  };
  return { find, join: (a, b) => parent.set(find(a), find(b)) };
}

// Un switch, un hub o un access point sólo pasan la trama: todos sus puertos son el mismo segmento. En un
// router hogareño lo son los de su red interna; el de Internet va aparte.
const FORWARDS = new Set(['switch', 'wireless', 'cloud']);

function endOf(device, port) {
  const name = String(port).toLowerCase().replace(/\.\d+$/, '');
  if (device.interfaces.some((entry) => entry.name === 'LAN')) {
    return `${device.id}|${/^(internet|backbone)/.test(name) ? name : 'lan'}`;
  }
  return FORWARDS.has(device.category) ? device.id : `${device.id}|${name}`;
}

// Los segmentos de la red: lo que queda unido por cables sin un router ni un equipo final en el medio.
function segmentsOf(devices, byId) {
  const segments = groups();
  for (const device of devices) {
    for (const link of device.links) {
      const peer = byId.get(link.peerId);
      if (peer) segments.join(endOf(device, link.port), endOf(peer, link.peerPort));
    }
  }
  return segments;
}

// Dónde está enchufada una interfaz. Sin nombre no se sabe cuál de los cables es: valen todos.
function endsOf(device, entry) {
  const ends = device.links.map((link) => endOf(device, link.port));
  return entry.name ? ends.filter((end) => end === endOf(device, entry.name)) : ends;
}

// La tienen varios a propósito, o le falta la parte que distingue a cada uno.
const isShared = ({ address, virtual }) => virtual || /\seui-64$/i.test(address);

// La misma dirección en 2 equipos choca si comparten segmento: repetida en redes separadas del
// mismo archivo, o a cada lado de un router, no molesta a nadie.
function duplicates(devices, byId) {
  const segments = segmentsOf(devices, byId);
  const owners = new Map();
  for (const device of devices) {
    for (const entry of device.interfaces) {
      for (const own of entry.addresses) {
        const parsed = parseAddress(own.address);
        if (!parsed || parsed.value === 0n || isShared(own) || isAutomatic(parsed) || isLinkLocal(parsed)) continue;
        for (const end of endsOf(device, entry)) {
          const key = `${parsed.width}:${parsed.value}@${segments.find(end)}`;
          if (!owners.has(key)) owners.set(key, { address: bare(own.address), ids: new Set() });
          owners.get(key).ids.add(device.id);
        }
      }
    }
  }
  // Un equipo con 2 cables puede caer en 2 segmentos con el mismo choque: se cuenta una vez.
  const found = new Map();
  for (const { address, ids } of owners.values()) {
    if (ids.size > 1) found.set(`${address}|${[...ids].join()}`, { kind: 'duplicate', devices: [...ids], address });
  }
  return [...found.values()];
}

// Un módem, un access point o un router sin configuración ni una dirección a la vista: con uno en la red
// no se puede decir que a la puerta de enlace no la tenga nadie.
const OPAQUE = new Set(['router', 'wireless', 'cloud', 'security', 'other']);
const hasAddress = (device) => device.interfaces.some((entry) => entry.addresses.some(({ address }) => parseAddress(address)));

function unknowableFor(devices, byId) {
  const networks = groups();
  for (const device of devices) {
    for (const link of device.links) if (byId.has(link.peerId)) networks.join(device.id, link.peerId);
  }
  const opaque = new Set(devices
    .filter((device) => OPAQUE.has(device.category) && !device.runningConfig?.length && !hasAddress(device))
    .map((device) => networks.find(device.id)));
  return (device) => device.links.length === 0 || opaque.has(networks.find(device.id));
}

// Sólo con máscara: sin ella no se sabe cuál es la red del equipo. Una puerta de enlace en la red
// que ningún equipo tiene, o con otra máscara, suele ser un solo error: van juntos los que lo comparten.
function gateways(devices, byId) {
  const findings = [];
  const owners = new Map();
  for (const device of devices) {
    for (const own of device.interfaces.flatMap((entry) => entry.addresses)) {
      const parsed = parseAddress(own.address);
      if (!parsed) continue;
      const key = `${parsed.width}:${parsed.value}`;
      if (!owners.has(key)) owners.set(key, []);
      owners.get(key).push({ id: device.id, mask: own.mask, length: networkOf(own)?.length });
    }
  }
  const unknowable = unknowableFor(devices, byId);
  const grouped = new Map();
  const group = (key, finding, id) => {
    if (!grouped.has(key)) grouped.set(key, finding);
    grouped.get(key).devices.push(id);
  };
  for (const device of devices) {
    const gateway = device.interfaces.map((entry) => entry.gateway).find(Boolean);
    const parsed = gateway && parseAddress(gateway);
    if (!parsed || parsed.width !== 32 || parsed.value === 0n) continue;
    const networks = device.interfaces.flatMap(ipv4Of).filter(({ network }) => !isAutomatic(network));
    if (networks.length === 0) continue;
    const own = networks.find(({ network }) => contains(network, gateway));
    const at = owners.get(`32:${parsed.value}`);
    if (!own) {
      findings.push({ kind: 'gateway', devices: [device.id], gateway: bare(gateway), network: networks[0].network.cidr });
    } else if (!at) {
      if (!unknowable(device)) group(bare(gateway), { kind: 'gatewayMissing', devices: [], gateway: bare(gateway) }, device.id);
    } else if (at.every(({ length }) => length !== undefined && length !== own.network.length)) {
      const [{ id, mask: gatewayMask }] = at;
      group(`${bare(gateway)}/${own.network.length}`, { kind: 'mask', devices: [id], mask: own.address.mask, gatewayMask }, device.id);
    }
  }
  return [...findings, ...grouped.values()];
}

// La VLAN de lo que sale sin etiqueta de un switch: en un tronco la nativa, y si no la de acceso. Un puerto
// con dirección no es de ninguna.
function untaggedVlan(device, port) {
  if (device.category !== 'switch' || !device.runningConfig?.length || portOf(device, port)?.addresses.length) return null;
  const name = String(port).toLowerCase();
  const holds = (ports) => ports.some((own) => own.toLowerCase() === name);
  const trunk = device.vlans.some((vlan) => holds(vlan.trunks));
  return { trunk, id: device.vlans.find((vlan) => holds(trunk ? vlan.native : vlan.ports))?.id ?? '1' };
}

// Cada cable se mira una vez, desde el equipo con el identificador menor.
function cables(devices, byId) {
  const findings = [];
  for (const device of devices) {
    for (const link of device.links) {
      const peer = byId.get(link.peerId);
      if (!peer) continue;
      const own = portOf(device, link.port);
      if (own && !own.enabled) {
        findings.push({ kind: 'shutdown', devices: [device.id, peer.id], port: own.name });
      }
      if (device.id > peer.id) continue;
      const ends = { devices: [device.id, peer.id], port: link.port, peerPort: link.peerPort };
      const vlan = untaggedVlan(device, link.port);
      const peerVlan = untaggedVlan(peer, link.peerPort);
      // Con una sola punta en tronco, la otra puede terminar siéndolo.
      if (vlan && peerVlan && vlan.trunk === peerVlan.trunk && vlan.id !== peerVlan.id) {
        findings.push({ kind: 'vlan', ...ends, vlan: vlan.id, peerVlan: peerVlan.id });
      }
      const near = ipv4Of(own);
      const far = ipv4Of(portOf(peer, link.peerPort));
      if (near.length === 0 || far.length === 0) continue;
      const shared = near.some((a) => far.some((b) => a.network.cidr === b.network.cidr));
      if (shared) continue;
      const shown = ({ address, network }) => `${bare(address.address)}/${network.length}`;
      findings.push({ kind: 'subnets', ...ends, address: shown(near[0]), peerAddress: shown(far[0]) });
    }
  }
  return findings;
}

// Lo que se ve en la configuración de un solo equipo.
function ownConfig(device) {
  const findings = [];
  const note = (kind, values) => findings.push({ kind, devices: [device.id], ...values });

  for (const pool of device.pools ?? []) {
    const network = networkOf({ address: pool.network, mask: pool.mask });
    if (network && pool.gateway && !contains(network, pool.gateway)) note('pool', { gateway: pool.gateway, network: network.cidr });
  }

  for (const { id, rules, inbound, outbound } of device.accessLists ?? []) {
    const [port] = [...inbound, ...outbound];
    if (port && rules.length === 0) note('accessList', { list: id, port });
  }

  // Al salto se llega por una red del equipo o por otra ruta. Lo que se aprende por OSPF o llega por DHCP no
  // está en el archivo: ahí no se puede decir nada.
  const addresses = device.interfaces.flatMap((entry) => entry.addresses);
  if (device.routing?.length > 0 || addresses.some((own) => own.pending)) return findings;
  const routes = (device.routes ?? [])
    .map((route) => ({ ...route, network: networkOf({ address: route.destination, mask: route.mask }) }));
  for (const { via, destination, mask, network } of routes) {
    if (parseAddress(via)?.width !== 32 || addresses.some((own) => contains(networkOf(own), via))) continue;
    if (routes.some((other) => other.network !== network && (other.destination === '0.0.0.0' || contains(other.network, via)))) continue;
    note('route', { network: network?.cidr ?? `${destination} ${mask}`, address: via });
  }
  return findings;
}

// Sólo si es lo único que tiene: una tablet anda por Wi-Fi y deja una 169.254 en la interfaz que no usa.
function automatic(devices) {
  const findings = [];
  for (const device of devices) {
    const ipv4 = device.interfaces.flatMap((entry) => entry.addresses)
      .map(({ address }) => ({ address, parsed: parseAddress(address) }))
      .filter((entry) => entry.parsed?.width === 32 && entry.parsed.value !== 0n);
    const fallback = ipv4.find((entry) => isAutomatic(entry.parsed));
    if (fallback && ipv4.every((entry) => isAutomatic(entry.parsed))) {
      findings.push({ kind: 'automatic', devices: [device.id], address: bare(fallback.address) });
    }
  }
  return findings;
}

// Lo de un mismo tipo junto, y en el orden en que conviene arreglarlo.
export function reviewNetwork(devices) {
  const byId = new Map(devices.map((device) => [device.id, device]));
  return [
    ...duplicates(devices, byId), ...cables(devices, byId), ...gateways(devices, byId), ...automatic(devices),
    ...devices.flatMap(ownConfig),
  ].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
}
