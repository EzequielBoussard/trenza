import { t } from '../i18n.js';
import { ipv6Text } from '../pkt/query.js';

const ETHERTYPES = {
  0x0800: 'IPv4',
  0x0806: 'ARP',
  0x86dd: 'IPv6',
  0x8100: '802.1Q',
  0x88a8: '802.1ad',
  0x8847: 'MPLS',
  0x8863: 'PPPoE Discovery',
  0x8864: 'PPPoE Session',
  // Los de Cisco: van detrás de un encabezado SNAP o en un enlace HDLC.
  0x010b: 'STP',
  0x2000: 'CDP',
  0x2003: 'VTP',
  0x2004: 'DTP',
};

const IP_PROTOCOLS = {
  0: 'HOPOPT',
  1: 'ICMP',
  2: 'IGMP',
  6: 'TCP',
  17: 'UDP',
  41: 'IPv6',
  43: 'IPv6-Route',
  44: 'IPv6-Frag',
  47: 'GRE',
  50: 'ESP',
  58: 'ICMPv6',
  60: 'IPv6-Opts',
  89: 'OSPF',
  103: 'PIM',
  132: 'SCTP',
};

const IPV6_EXTENSIONS = new Set([0, 43, 44, 60]);

const WELL_KNOWN_PORTS = {
  20: 'FTP-DATA',
  21: 'FTP',
  22: 'SSH',
  23: 'Telnet',
  25: 'SMTP',
  53: 'DNS',
  67: 'DHCP',
  68: 'DHCP',
  69: 'TFTP',
  80: 'HTTP',
  110: 'POP3',
  123: 'NTP',
  143: 'IMAP',
  161: 'SNMP',
  179: 'BGP',
  443: 'HTTPS',
  445: 'SMB',
  514: 'Syslog',
  520: 'RIP',
  3389: 'RDP',
  8080: 'HTTP',
};

const ICMPV4_TYPES = {
  0: 'icmp.echoReply',
  3: 'icmp.unreachable',
  5: 'icmp.redirect',
  8: 'icmp.echoRequest',
  11: 'icmp.ttlExceeded',
};

const ICMPV6_TYPES = {
  1: 'icmp.unreachable',
  2: 'icmp.packetTooBig',
  3: 'icmp.hopLimitExceeded',
  128: 'icmp.echoRequest',
  129: 'icmp.echoReply',
  130: 'icmp.multicastQuery',
  131: 'icmp.multicastReport',
  132: 'icmp.multicastDone',
  133: 'icmp.routerSolicitation',
  134: 'icmp.routerAdvertisement',
  135: 'icmp.neighborSolicitation',
  136: 'icmp.neighborAdvertisement',
  137: 'icmp.redirect',
  143: 'icmp.multicastReport',
};

const TCP_FLAG_NAMES = ['FIN', 'SYN', 'RST', 'PSH', 'ACK', 'URG', 'ECE', 'CWR'];

// Tipos de enlace soportados (LINKTYPE_* de tcpdump.org).
const LINK_TYPES = {
  0: 'Loopback',
  1: 'Ethernet',
  9: 'PPP',
  101: 'Raw IP',
  104: 'Cisco HDLC',
  113: 'Linux cooked',
  228: 'Raw IPv4',
  229: 'Raw IPv6',
  276: 'Linux cooked v2',
};

const hex2 = (value) => value.toString(16).padStart(2, '0');
const hex4 = (value) => `0x${value.toString(16).padStart(4, '0')}`;

// Sin DataView en el camino caliente: con 100k paquetes serían 100k objetos para leer unos
// pocos enteros.
const uint16 = (bytes, offset) => (bytes[offset] << 8) | bytes[offset + 1];

// Leer fuera del arreglo da undefined: un encabezado cortado mostraría direcciones y puertos inventados.
function requireBytes(bytes, end) {
  if (end > bytes.length) throw new RangeError('encabezado cortado');
}

// Texto de las flags TCP precalculado para las 256 combinaciones.
const TCP_FLAG_TEXT = [];

function tcpFlags(bits) {
  let text = TCP_FLAG_TEXT[bits];
  if (text === undefined) {
    text = TCP_FLAG_NAMES.filter((_, bit) => bits & (1 << bit)).join(', ');
    TCP_FLAG_TEXT[bits] = text;
  }
  return text;
}

function formatMac(bytes, offset) {
  return Array.from(bytes.subarray(offset, offset + 6)).map(hex2).join(':');
}

function formatIPv4(bytes, offset) {
  return `${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`;
}

function formatIPv6(bytes, offset) {
  return ipv6Text(Array.from({ length: 8 }, (_, index) => uint16(bytes, offset + index * 2)));
}

function serviceName(port) {
  return WELL_KNOWN_PORTS[port] || '';
}

function describePort(port) {
  const service = serviceName(port);
  return service ? `${port} (${service})` : String(port);
}

function describeProtocol(number) {
  return IP_PROTOCOLS[number] ? `${number} (${IP_PROTOCOLS[number]})` : String(number);
}

function dissectTcp(bytes, offset, length) {
  requireBytes(bytes, offset + 20);
  const source = uint16(bytes, offset);
  const destination = uint16(bytes, offset + 2);
  const dataOffset = (bytes[offset + 12] >> 4) * 4;
  const flags = tcpFlags(bytes[offset + 13]);

  return {
    name: 'TCP',
    fields: () => {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return [
        [t('field.sourcePort'), describePort(source)],
        [t('field.destinationPort'), describePort(destination)],
        [t('field.sequence'), view.getUint32(offset + 4, false)],
        [t('field.acknowledgement'), view.getUint32(offset + 8, false)],
        [t('field.flags'), flags || t('field.noFlags')],
        [t('field.window'), uint16(bytes, offset + 14)],
      ];
    },
    service: serviceName(destination) || serviceName(source),
    summary: t('packet.tcp', {
      source,
      destination,
      flags,
      length: Math.max(0, length - dataOffset),
    }),
  };
}

function dissectUdp(bytes, offset) {
  requireBytes(bytes, offset + 8);
  const source = uint16(bytes, offset);
  const destination = uint16(bytes, offset + 2);
  const length = uint16(bytes, offset + 4);

  return {
    name: 'UDP',
    fields: () => [
      [t('field.sourcePort'), describePort(source)],
      [t('field.destinationPort'), describePort(destination)],
      [t('field.length'), length],
    ],
    service: serviceName(destination) || serviceName(source),
    summary: t('packet.lengths', { source, destination, length: Math.max(0, length - 8) }),
  };
}

function dissectIcmp(bytes, offset, version) {
  requireBytes(bytes, offset + 2);
  const type = bytes[offset];
  const code = bytes[offset + 1];
  const key = version === 6 ? ICMPV6_TYPES[type] : ICMPV4_TYPES[type];
  const name = key ? t(key) : '';

  return {
    name: version === 6 ? 'ICMPv6' : 'ICMP',
    fields: () => [
      [t('field.type'), name ? `${type} (${name})` : String(type)],
      [t('field.code'), code],
    ],
    summary: name || t('packet.icmpGeneric', { type, code }),
  };
}

function dissectArp(bytes, offset) {
  requireBytes(bytes, offset + 28);
  const operation = uint16(bytes, offset + 6);
  const senderMac = formatMac(bytes, offset + 8);
  const senderIp = formatIPv4(bytes, offset + 14);
  const targetIp = formatIPv4(bytes, offset + 24);

  return {
    name: 'ARP',
    fields: () => [
      [t('field.operation'), `${operation} (${t(operation === 1 ? 'field.request' : 'field.reply')})`],
      [t('field.sourceMac'), senderMac],
      [t('field.sourceIp'), senderIp],
      [t('field.destinationMac'), formatMac(bytes, offset + 18)],
      [t('field.destinationIp'), targetIp],
    ],
    source: senderIp,
    destination: targetIp,
    summary: operation === 1
      ? t('packet.arpRequest', { target: targetIp, sender: senderIp })
      : t('packet.arpReply', { sender: senderIp, mac: senderMac }),
  };
}

function dissectIPv4(bytes, offset) {
  requireBytes(bytes, offset + 20);
  const headerLength = (bytes[offset] & 0x0f) * 4;
  const totalLength = uint16(bytes, offset + 2);
  const protocol = bytes[offset + 9];
  const source = formatIPv4(bytes, offset + 12);
  const destination = formatIPv4(bytes, offset + 16);

  return {
    layer: {
      name: 'IPv4',
      fields: () => [
        [t('field.source'), source],
        [t('field.destination'), destination],
        [t('field.protocol'), describeProtocol(protocol)],
        [t('field.ttl'), bytes[offset + 8]],
        [t('field.totalLength'), totalLength],
      ],
      source,
      destination,
    },
    protocol,
    next: offset + headerLength,
    payloadLength: totalLength - headerLength,
    // Dónde va dentro del mensaje entero, en bytes; el encabezado lo cuenta de a 8.
    from: (uint16(bytes, offset + 6) & 0x1fff) * 8,
  };
}

function dissectIPv6(bytes, offset) {
  requireBytes(bytes, offset + 40);
  const payloadLength = uint16(bytes, offset + 4);
  const protocol = bytes[offset + 6];
  const source = formatIPv6(bytes, offset + 8);
  const destination = formatIPv6(bytes, offset + 24);

  return {
    layer: {
      name: 'IPv6',
      fields: () => [
        [t('field.source'), source],
        [t('field.destination'), destination],
        [t('field.nextHeader'), describeProtocol(protocol)],
        [t('field.hopLimit'), bytes[offset + 7]],
      ],
      source,
      destination,
    },
    protocol,
    next: offset + 40,
    payloadLength,
  };
}

// Hasta el último encabezado de extensión, que es el que dice el protocolo del mensaje. En un fragmento
// del medio no hay más encabezados, sólo datos.
function skipExtensions(bytes, network) {
  while (IPV6_EXTENSIONS.has(network.protocol) && !network.from) {
    const { protocol, next } = network;
    requireBytes(bytes, next + 8);
    if (protocol === 44) network.from = uint16(bytes, next + 2) & 0xfff8;
    const length = protocol === 44 ? 8 : (bytes[next + 1] + 1) * 8;
    network.protocol = bytes[next];
    network.next += length;
    network.payloadLength -= length;
  }
}

export function linkTypeName(linkType) {
  return LINK_TYPES[linkType] || t('packet.linkType', { type: linkType });
}

// IPv4 o IPv6 según el nibble de versión.
function ipEtherType(bytes, offset) {
  const version = bytes[offset] >> 4;
  if (version === 4) return 0x0800;
  if (version === 6) return 0x86dd;
  return null;
}

function etherTypeLabel(value) {
  return ETHERTYPES[value] ? `${hex4(value)} (${ETHERTYPES[value]})` : hex4(value);
}

// Por debajo de 0x0600 el campo del tipo es el largo de una trama 802.3, y el protocolo va en el
// encabezado LLC: el de STP, o SNAP (0xaa) con el tipo más adelante.
const isLength = (etherType) => etherType < 0x0600;

function llcProtocol(bytes, offset) {
  if (bytes[offset] === 0x42) return 'STP';
  return (bytes[offset] === 0xaa && ETHERTYPES[uint16(bytes, offset + 6)]) || 'LLC';
}

// El tipo de enlace lo fija la captura entera.
function dissectLink(linkType, bytes) {
  const layers = [];
  const named = (fields) => layers.push({ name: LINK_TYPES[linkType], fields });

  if (linkType === 1) {
    if (bytes.length < 14) return { layers, offset: 0, etherType: null, macs: false };

    const carried = uint16(bytes, 12);
    layers.push({
      name: 'Ethernet',
      fields: () => [
        [t('field.sourceMac'), formatMac(bytes, 6)],
        [t('field.destinationMac'), formatMac(bytes, 0)],
        isLength(carried) ? [t('field.length'), carried] : [t('field.etherType'), etherTypeLabel(carried)],
      ],
    });

    let etherType = carried;
    let offset = 14;
    while (etherType === 0x8100 || etherType === 0x88a8) {
      const vlanId = uint16(bytes, offset) & 0x0fff;
      etherType = uint16(bytes, offset + 2);
      layers.push({ name: 'VLAN 802.1Q', fields: () => [[t('field.vlan'), vlanId]] });
      offset += 4;
    }

    return { layers, offset, etherType, macs: true };
  }

  // Raw IP: sin encabezado de enlace.
  if (linkType === 101 || linkType === 228 || linkType === 229) {
    return { layers, offset: 0, etherType: ipEtherType(bytes, 0), macs: false };
  }

  // Loopback BSD: la familia de direcciones cambia según el sistema, así que se mira la
  // versión del paquete IP.
  if (linkType === 0) {
    const etherType = ipEtherType(bytes, 4);
    named(() => [[t('field.protocol'), etherType ? ETHERTYPES[etherType] : t('field.unknown')]]);
    return { layers, offset: 4, etherType, macs: false };
  }

  if (linkType === 9) {
    const start = bytes[0] === 0xff && bytes[1] === 0x03 ? 2 : 0;
    const carried = uint16(bytes, start);
    const etherType = carried === 0x0021 ? 0x0800 : carried === 0x0057 ? 0x86dd : null;
    named(() => [[t('field.protocol'), hex4(carried)]]);
    return { layers, offset: start + 2, etherType, macs: false };
  }

  // Cisco HDLC: dirección, control y EtherType.
  if (linkType === 104) {
    const etherType = uint16(bytes, 2);
    named(() => [
      [t('field.address'), `0x${hex2(bytes[0])}`],
      [t('field.etherType'), etherTypeLabel(etherType)],
    ]);
    return { layers, offset: 4, etherType, macs: false };
  }

  // Linux cooked v1 (113) y v2 (276): el EtherType está al final o al principio.
  if (linkType === 113 || linkType === 276) {
    const at = linkType === 113 ? 14 : 0;
    const etherType = uint16(bytes, at);
    named(() => [[t('field.etherType'), etherTypeLabel(etherType)]]);
    return { layers, offset: linkType === 113 ? 16 : 20, etherType, macs: false };
  }

  return { layers, offset: 0, etherType: null, macs: false };
}

// Un paquete truncado devuelve las capas que se pudieron leer. Los campos de cada capa se
// arman al pedirlos: con 100k paquetes armarlos de entrada cuesta 1,4 s.
export function dissectPacket(packet) {
  const bytes = packet.bytes;
  const layers = [];
  let source = '';
  let destination = '';
  let protocol = linkTypeName(packet.linkType);
  let summary = '';
  let ethernet = false;

  try {
    const link = dissectLink(packet.linkType, bytes);
    const offset = link.offset;
    const etherType = link.etherType;
    requireBytes(bytes, offset);
    layers.push(...link.layers);
    ethernet = link.macs;
    if (etherType !== null) protocol = isLength(etherType) ? llcProtocol(bytes, offset) : ETHERTYPES[etherType] || hex4(etherType);

    if (etherType === 0x0806) {
      const arp = dissectArp(bytes, offset);
      layers.push(arp);
      source = arp.source;
      destination = arp.destination;
      protocol = 'ARP';
      summary = arp.summary;
    } else if (etherType === 0x0800 || etherType === 0x86dd) {
      const network = etherType === 0x0800 ? dissectIPv4(bytes, offset) : dissectIPv6(bytes, offset);
      layers.push(network.layer);
      source = network.layer.source;
      destination = network.layer.destination;
      if (etherType === 0x86dd) skipExtensions(bytes, network);
      protocol = IP_PROTOCOLS[network.protocol] || `IP/${network.protocol}`;

      // El resumen de la capa de red va en la última rama para no armarlo y pisarlo. Cuando
      // la columna muestra el servicio, el transporte va al resumen para que "tcp" lo filtre.
      if (network.from > 0) {
        // Datos del medio del mensaje: los puertos y el tipo de ICMP van sólo en el primer fragmento.
        summary = t('packet.fragment', { bytes: network.payloadLength, from: network.from });
      } else if (network.protocol === 6) {
        const tcp = dissectTcp(bytes, network.next, network.payloadLength);
        layers.push(tcp);
        protocol = tcp.service || 'TCP';
        summary = tcp.service ? `TCP ${tcp.summary}` : tcp.summary;
      } else if (network.protocol === 17) {
        const udp = dissectUdp(bytes, network.next);
        layers.push(udp);
        protocol = udp.service || 'UDP';
        summary = udp.service ? `UDP ${udp.summary}` : udp.summary;
      } else if (network.protocol === 1 || network.protocol === 58) {
        const icmp = dissectIcmp(bytes, network.next, network.protocol === 58 ? 6 : 4);
        layers.push(icmp);
        protocol = icmp.name;
        summary = icmp.summary;
      } else {
        summary = t('packet.ipSummary', { protocol, bytes: network.payloadLength });
      }
    }
  } catch {
    summary = t('packet.truncated');
  }

  // Las MAC sólo se formatean si no hubo direcciones IP: es 30 veces más caro.
  if (!source && ethernet) {
    source = formatMac(bytes, 6);
    destination = formatMac(bytes, 0);
  }

  return {
    ...packet,
    layers,
    source,
    destination,
    protocol,
    summary: summary || t('packet.undissected', { bytes: packet.capturedLength }),
  };
}

export function toHexDump(bytes, width = 16) {
  const lines = [];
  for (let offset = 0; offset < bytes.length; offset += width) {
    const slice = bytes.subarray(offset, offset + width);
    const hex = Array.from(slice).map(hex2).join(' ').padEnd(width * 3 - 1, ' ');
    const ascii = Array.from(slice)
      .map((byte) => (byte >= 0x20 && byte < 0x7f ? String.fromCharCode(byte) : '.'))
      .join('');
    lines.push(`${offset.toString(16).padStart(4, '0')}  ${hex}  ${ascii}`);
  }
  return lines.join('\n');
}
