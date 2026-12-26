// Parsers de la running-config (texto IOS). No dependen del DOM, así se prueban con node.

// Los que se activan en la interfaz, sin `network` bajo `router`: el protocolo y su versión.
const PER_INTERFACE = [
  [/^ip ospf\s+(\d+)\s+(area\s+\S+)/i, 'OSPF', ''],
  [/^ipv6 ospf\s+(\d+)\s+(area\s+\S+)/i, 'OSPF', '3'],
  [/^ipv6 rip\s+(\S+)\s+enable$/i, 'RIPng', ''],
  [/^ipv6 eigrp\s+(\d+)$/i, 'EIGRPv6', ''],
];

// El XML guarda las direcciones de los puertos pero no sus nombres; los nombres salen de acá.
export function readInterfaces(configLines) {
  const interfaces = [];
  let current = null;

  for (const raw of configLines) {
    const line = raw.trim();
    const opened = line.match(/^interface\s+(\S+)/i);
    if (opened) {
      current = { name: opened[1], addresses: [], description: '', enabled: true, accessGroups: [], routing: [] };
      interfaces.push(current);
      continue;
    }
    if (!current) continue;
    if (line === '!' || /^(line|router|ip route)\b/i.test(line)) {
      current = null;
      continue;
    }

    const ipv4 = line.match(/^ip address\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)/i);
    if (ipv4) current.addresses.push({ address: ipv4[1], mask: ipv4[2] });

    // Con eui-64 termina con la MAC de la interfaz.
    const ipv6 = line.match(/^ipv6 address\s+([^\s:]*:\S*(?:\s+eui-64)?)/i);
    if (ipv6) current.addresses.push({ address: ipv6[1], mask: '' });

    // La asigna otro, entera o el comienzo ("ISP-PREFIX ::1/64"): la configuración no dice cuál es.
    const pending = line.match(/^ip(?:v6)? address\s+(dhcp|autoconfig|negotiated|[^\s:]+\s+\S*:\S*)/i);
    if (pending) current.addresses.push({ address: pending[1], mask: '', pending: true });

    // La comparten 2 routers: es la puerta de enlace de los equipos y la atiende el que esté activo.
    const standby = line.match(/^standby\s+(?:\d+\s+)?ip\s+(\d+\.\d+\.\d+\.\d+)/i);
    if (standby) current.addresses.push({ address: standby[1], mask: '', virtual: true });

    const description = line.match(/^description\s+(.+)/i);
    if (description) current.description = description[1];

    // En un ASA, el nombre con que las rutas y las listas de acceso llaman a la interfaz.
    const nameif = line.match(/^nameif\s+(\S+)/i);
    if (nameif && !current.description) current.description = nameif[1];

    const access = line.match(/^switchport access vlan\s+(\d+)/i);
    if (access) current.vlan = access[1];

    const voice = line.match(/^switchport voice vlan\s+(\d+)/i);
    if (voice) current.voice = voice[1];

    const native = line.match(/^switchport trunk native vlan\s+(\d+)/i);
    if (native) current.native = native[1];

    for (const [pattern, protocol, version] of PER_INTERFACE) {
      const enabled = line.match(pattern);
      if (enabled) current.routing.push({ protocol, version, id: enabled[1], area: enabled[2] ?? '' });
    }

    // Router-on-a-stick: la VLAN sale de la encapsulación, diga lo que diga el nombre de la subinterfaz.
    const tagged = line.match(/^encapsulation\s+dot1q\s+(\d+)/i);
    if (tagged) current.dot1q = tagged[1];

    const group = line.match(/^(?:ip access-group|ipv6 traffic-filter)\s+(\S+)\s+(in|out)\b/i);
    if (group) current.accessGroups.push({ id: group[1], direction: group[2] });

    // Un trunk sin "allowed vlan" las lleva todas.
    if (/^switchport mode trunk$/i.test(line)) current.trunkAll = true;

    const trunk = line.match(/^switchport trunk allowed vlan\s+(?:add\s+)?(\S+)/i);
    if (trunk) current.trunk = current.trunk ? `${current.trunk},${trunk[1]}` : trunk[1];

    if (/^shutdown$/i.test(line)) current.enabled = false;
  }

  return interfaces;
}

// Existen en todo switch; sólo se muestran si algún puerto las usa.
const DEFAULT_VLANS = new Set(['1', '1002', '1003', '1004', '1005']);

// Cruza las VLAN del XML (`declared`: número y nombre) con la running-config, que dice qué
// puerto pertenece a cuál.
export function readVlans(configLines, interfaces, declared = []) {
  const vlans = new Map();
  const named = new Set();
  const define = (id) => {
    if (!vlans.has(id)) vlans.set(id, { id, name: '', ports: [], voice: [], trunks: [], native: [], routed: [] });
    return vlans.get(id);
  };

  for (const vlan of declared) define(vlan.id).name = vlan.name;

  let open = null;
  for (const raw of configLines) {
    const line = raw.trim();
    const header = line.match(/^vlan\s+(\d+)$/i);
    if (header) {
      open = define(header[1]);
      continue;
    }
    if (!open) continue;

    const label = line.match(/^name\s+(.+)$/i);
    if (label) open.name = label[1];
    else open = null;
  }

  for (const entry of interfaces) {
    if (entry.vlan) {
      define(entry.vlan).ports.push(entry.name);
      named.add(entry.vlan);
    }
    if (entry.voice) {
      define(entry.voice).voice.push(entry.name);
      named.add(entry.voice);
    }
    if (entry.native) {
      define(entry.native).native.push(entry.name);
      named.add(entry.native);
    }
    if (entry.dot1q) {
      define(entry.dot1q).routed.push(entry.name);
      named.add(entry.dot1q);
    }
    for (const id of entry.trunk?.split(',') ?? []) {
      if (/^\d+$/.test(id)) named.add(define(id).id);
    }
  }

  // Al final, cuando ya se conocen todas las VLAN: un trunk sin lista las lleva todas, y uno con un rango
  // como 2-1005, sólo las que existen.
  const factory = define('1');
  for (const entry of interfaces) {
    if (!entry.trunk && !entry.trunkAll) continue;
    const allowed = entry.trunk?.split(',').map((part) => part.split('-').map(Number));
    for (const vlan of vlans.values()) {
      const id = Number(vlan.id);
      if (!allowed || allowed.some(([first, last = first]) => id >= first && id <= last)) vlan.trunks.push(entry.name);
    }
  }

  const shown = [...vlans.values()]
    .filter((vlan) => !DEFAULT_VLANS.has(vlan.id) || named.has(vlan.id))
    .sort((a, b) => Number(a.id) - Number(b.id));
  // Un tronco en un switch sin más VLAN que las de fábrica lleva la 1: sin ella no se vería que es tronco.
  return shown.length === 0 && factory.trunks.length > 0 ? [factory] : shown;
}

// "Serial0/0/0 10.0.0.2 5": por dónde sale y, si no es 1, la distancia administrativa, que separa la ruta
// principal de la de respaldo.
function nextHop(text) {
  const [, via, distance = ''] = text.trim().match(/^(\S+(?:\s+\S*[.:]\S*)?)(?:\s+(\d+))?/);
  return { via, distance: distance === '1' ? '' : distance };
}

// Sólo rutas estáticas: las aprendidas no están en la configuración.
export function readRoutes(configLines) {
  const routes = [];

  for (const raw of configLines) {
    const line = raw.trim();

    const ipv4 = line.match(/^ip route\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+(\S.*)/i);
    if (ipv4) routes.push({ destination: ipv4[1], mask: ipv4[2], ...nextHop(ipv4[3]) });

    // Un ASA nombra primero la interfaz: "route outside 0.0.0.0 0.0.0.0 203.0.113.1".
    const asa = line.match(/^route\s+\S+\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+(\S.*)/i);
    if (asa) routes.push({ destination: asa[1], mask: asa[2], ...nextHop(asa[3]) });

    // La interfaz de un ASA, sin ":" ni "/": un prefijo como FD00:1::/32 también empieza con letra.
    const ipv6 = line.match(/^ipv6 route\s+(?:[a-z][^\s:/]*\s+)?(\S+\/\d+)\s+(\S.*)/i);
    if (ipv6) routes.push({ destination: ipv6[1], mask: '', ...nextHop(ipv6[2]) });
  }

  return routes;
}

// Las reglas conservan su orden (gana la primera que coincide) y cada lista sabe en qué
// interfaces está aplicada.
export function readAccessLists(configLines, interfaces = []) {
  const lists = new Map();
  const define = (id) => {
    if (!lists.has(id)) lists.set(id, { id, rules: [], inbound: [], outbound: [] });
    return lists.get(id);
  };
  const apply = (id, direction, where) => define(id)[direction.toLowerCase() === 'in' ? 'inbound' : 'outbound'].push(where);

  let open = null;
  let terminal = null;
  for (const raw of configLines) {
    const line = raw.trim();

    // `access-class` filtra quién entra por Telnet o SSH, así que queda aplicada en las líneas vty.
    const header = line.match(/^line\s+(.+)$/i);
    if (header) terminal = header[1].replace(/\s+/g, ' ');
    const restricted = line.match(/^(?:ipv6 )?access-class\s+(\S+)\s+(in|out)\b/i);
    if (restricted && terminal) apply(restricted[1], restricted[2], terminal);

    // Un ASA la aplica desde afuera de la interfaz, por su nameif.
    const global = line.match(/^access-group\s+(\S+)\s+(in|out)\s+interface\s+(\S+)/i);
    if (global) apply(global[1], global[2], global[3]);

    // Numeradas: una regla por línea. Nombradas: un bloque que termina en la primera línea
    // que no es regla.
    const numbered = line.match(/^access-list\s+(\S+)\s+(.+)$/i);
    if (numbered) {
      define(numbered[1]).rules.push(numbered[2].trim());
      open = null;
      continue;
    }

    const named = line.match(/^ip(?:v6)? access-list\s+(?:(?:standard|extended)\s+)?(\S+)/i);
    if (named) {
      open = define(named[1]);
      continue;
    }

    if (!open) continue;
    // IOS XE las numera: "10 permit ...", y en IPv6 "sequence 10 permit ...".
    if (/^(?:(?:sequence )?\d+ )?(?:permit|deny|remark)\b/i.test(line)) open.rules.push(line);
    else open = null;
  }

  for (const entry of interfaces) {
    for (const { id, direction } of entry.accessGroups) apply(id, direction, entry.name);
  }

  return [...lists.values()];
}

// Los grupos de direcciones que reparte el propio equipo. Cada uno termina donde termina la sangría.
export function readDhcpPools(configLines) {
  const pools = [];
  let open = null;

  for (const raw of configLines) {
    const header = raw.match(/^ip dhcp pool\s+(.+)$/i);
    if (header) {
      open = { name: header[1].trim(), network: '', mask: '', gateway: '', dns: '', range: '' };
      pools.push(open);
      continue;
    }
    if (!/^\s/.test(raw)) open = null;
    if (!open) continue;
    const line = raw.trim();

    const network = line.match(/^network\s+(\S+)\s+(\S+)/i);
    if (network) [, open.network, open.mask] = network;

    const router = line.match(/^default-router\s+(\S+)/i);
    if (router) open.gateway = router[1];

    const dns = line.match(/^dns-server\s+(\S+)/i);
    if (dns) open.dns = dns[1];
  }
  return pools;
}

const IPV6_NAMES = { RIP: 'RIPng', EIGRP: 'EIGRPv6' };

// Las sentencias `network` quedan como texto: cada protocolo tiene su propia sintaxis.
export function readRoutingProtocols(configLines, interfaces = []) {
  const protocols = [];
  const start = (protocol, id, version) => {
    const entry = { protocol, id, version, routerId: '', networks: [], passive: [] };
    protocols.push(entry);
    return entry;
  };
  let open = null;

  for (const raw of configLines) {
    const line = raw.trim();

    const header = line.match(/^(ipv6 )?router\s+([a-z0-9]+)\s*(\S*)/i);
    if (header) {
      const ipv6 = Boolean(header[1]);
      const protocol = header[2].toUpperCase();
      open = start((ipv6 && IPV6_NAMES[protocol]) || protocol, header[3], ipv6 && protocol === 'OSPF' ? '3' : '');
      continue;
    }
    if (!open) continue;
    if (line === '!' || /^(interface|line|ip route|access-list)\b/i.test(line)) {
      open = null;
      continue;
    }

    const version = line.match(/^version\s+(\S+)/i);
    if (version) open.version = version[1];

    const network = line.match(/^network\s+(.+)$/i);
    if (network) open.networks.push(network[1].trim().replace(/\s+/g, ' '));

    const passive = line.match(/^passive-interface\s+(\S+)/i);
    if (passive) open.passive.push(passive[1]);

    const routerId = line.match(/^(?:eigrp )?router-id\s+(\S+)/i);
    if (routerId) open.routerId = routerId[1];
  }

  for (const entry of interfaces) {
    for (const { protocol, id, version, area } of entry.routing) {
      const owner = protocols.find((item) => item.protocol === protocol && item.id === id && item.version === version);
      (owner ?? start(protocol, id, version)).networks.push([entry.name, area].filter(Boolean).join(' '));
    }
  }

  return protocols;
}
