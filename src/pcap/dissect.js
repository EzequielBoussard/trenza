import { t } from '../i18n.js';
import { formatIPv4, formatIPv6, formatMac, hex2, requireBytes, uint16 } from './bytes.js';
import { readMessage } from './messages.js';

const ETHERTYPES = {
  0x0800: 'IPv4',
  0x0806: 'ARP',
  0x8035: 'RARP',
  0x86dd: 'IPv6',
  0x8100: '802.1Q',
  0x88a8: '802.1ad',
  0x8847: 'MPLS',
  0x8863: 'PPPoE Discovery',
  0x8864: 'PPPoE Session',
  0x888e: '802.1X',
  0x88cc: 'LLDP',
  0x9000: 'LOOP',
  // Los de Cisco: van detrás de un encabezado SNAP o en un enlace HDLC.
  0x0104: 'PAgP',
  0x010b: 'STP',
  0x0111: 'UDLD',
  0x2000: 'CDP',
  0x2003: 'VTP',
  0x2004: 'DTP',
};

const PPP_PROTOCOLS = {
  0x0021: 'IPv4',
  0x0057: 'IPv6',
  0x0207: 'CDP',
  0x8021: 'IPCP',
  0x8057: 'IPv6CP',
  0x8207: 'CDPCP',
  0xc021: 'LCP',
  0xc023: 'PAP',
  0xc223: 'CHAP',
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
  51: 'AH',
  58: 'ICMPv6',
  60: 'IPv6-Opts',
  88: 'EIGRP',
  89: 'OSPF',
  103: 'PIM',
  112: 'VRRP',
  132: 'SCTP',
};

const IPV6_EXTENSIONS = new Set([0, 43, 44, 60]);

const WELL_KNOWN_PORTS = {
  20: 'FTP-DATA',
  21: 'FTP',
  22: 'SSH',
  23: 'Telnet',
  25: 'SMTP',
  49: 'TACACS+',
  53: 'DNS',
  67: 'DHCP',
  68: 'DHCP',
  69: 'TFTP',
  80: 'HTTP',
  88: 'Kerberos',
  110: 'POP3',
  123: 'NTP',
  137: 'NetBIOS',
  138: 'NetBIOS',
  139: 'NetBIOS',
  143: 'IMAP',
  161: 'SNMP',
  162: 'SNMP',
  179: 'BGP',
  389: 'LDAP',
  443: 'HTTPS',
  445: 'SMB',
  500: 'IPsec',
  514: 'Syslog',
  520: 'RIP',
  521: 'RIPng',
  546: 'DHCPv6',
  547: 'DHCPv6',
  587: 'SMTP',
  993: 'IMAPS',
  995: 'POP3S',
  1645: 'RADIUS',
  1646: 'RADIUS',
  1812: 'RADIUS',
  1813: 'RADIUS',
  1883: 'MQTT',
  1900: 'SSDP',
  1985: 'HSRP',
  2000: 'SCCP',
  3222: 'GLBP',
  3389: 'RDP',
  4500: 'IPsec',
  5060: 'SIP',
  5246: 'CAPWAP',
  5247: 'CAPWAP',
  5353: 'mDNS',
  5355: 'LLMNR',
  8080: 'HTTP',
};

// Los que sobre UDP son otra cosa.
const UDP_PORTS = { ...WELL_KNOWN_PORTS, 443: 'QUIC' };

const ICMPV4_TYPES = {
  0: 'icmp.echoReply',
  3: 'icmp.unreachable',
  5: 'icmp.redirect',
  8: 'icmp.echoRequest',
  9: 'icmp.routerAdvertisement',
  10: 'icmp.routerSolicitation',
  11: 'icmp.ttlExceeded',
  12: 'icmp.parameterProblem',
};

const ICMPV6_TYPES = {
  1: 'icmp.unreachable',
  2: 'icmp.packetTooBig',
  3: 'icmp.hopLimitExceeded',
  4: 'icmp.parameterProblem',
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

// Por qué no llegó a destino, según el código.
const UNREACHABLE = {
  4: { 0: 'icmp.network', 1: 'icmp.host', 3: 'icmp.port', 4: 'icmp.fragmentation', 13: 'icmp.filtered' },
  6: { 0: 'icmp.network', 1: 'icmp.filtered', 3: 'icmp.host', 4: 'icmp.port' },
};

const TCP_FLAG_NAMES = ['FIN', 'SYN', 'RST', 'PSH', 'ACK', 'URG', 'ECE', 'CWR'];

// Tipos de enlace soportados (LINKTYPE_* de tcpdump.org).
const LINK_TYPES = {
  0: 'Loopback',
  1: 'Ethernet',
  9: 'PPP',
  50: 'PPP',
  101: 'Raw IP',
  104: 'Cisco HDLC',
  113: 'Linux cooked',
  228: 'Raw IPv4',
  229: 'Raw IPv6',
  276: 'Linux cooked v2',
};

const hex4 = (value) => `0x${value.toString(16).padStart(4, '0')}`;

// El texto de cada combinación de flags, que se arma la primera vez que aparece.
const TCP_FLAG_TEXT = [];

function tcpFlags(bits) {
  let text = TCP_FLAG_TEXT[bits];
  if (text === undefined) {
    text = TCP_FLAG_NAMES.filter((_, bit) => bits & (1 << bit)).join(', ');
    TCP_FLAG_TEXT[bits] = text;
  }
  return text;
}

// El del puerto más bajo: el otro es el que abrió el cliente, y puede caer justo en uno conocido.
function serviceName(names, a, b) {
  return names[Math.min(a, b)] || names[Math.max(a, b)] || '';
}

// Un número con su nombre, si lo tiene: "88 (EIGRP)".
const labelled = (names, number, text = String(number)) => (names[number] ? `${text} (${names[number]})` : text);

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
        [t('field.sourcePort'), labelled(WELL_KNOWN_PORTS, source)],
        [t('field.destinationPort'), labelled(WELL_KNOWN_PORTS, destination)],
        [t('field.sequence'), view.getUint32(offset + 4, false)],
        [t('field.acknowledgement'), view.getUint32(offset + 8, false)],
        [t('field.flags'), flags || t('field.noFlags')],
        [t('field.window'), uint16(bytes, offset + 14)],
      ];
    },
    service: serviceName(WELL_KNOWN_PORTS, source, destination),
    data: offset + dataOffset,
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
      [t('field.sourcePort'), labelled(UDP_PORTS, source)],
      [t('field.destinationPort'), labelled(UDP_PORTS, destination)],
      [t('field.length'), length],
    ],
    service: serviceName(UDP_PORTS, source, destination),
    data: offset + 8,
    summary: t('packet.lengths', { source, destination, length: Math.max(0, length - 8) }),
  };
}

function dissectIcmp(bytes, offset, version) {
  requireBytes(bytes, offset + 2);
  const type = bytes[offset];
  const code = bytes[offset + 1];
  const key = version === 6 ? ICMPV6_TYPES[type] : ICMPV4_TYPES[type];
  const name = key ? t(key) : '';
  const reasonKey = key === 'icmp.unreachable' && UNREACHABLE[version][code];
  const reason = reasonKey ? ` (${t(reasonKey)})` : '';

  return {
    name: version === 6 ? 'ICMPv6' : 'ICMP',
    fields: () => [
      [t('field.type'), name ? `${type} (${name})` : String(type)],
      [t('field.code'), reason ? code + reason : code],
    ],
    summary: name ? name + reason : t('packet.icmpGeneric', { type, code }),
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

// Con el largo total en 0 (lo completa la placa de red al cortar un envío grande) vale el de la trama.
function dissectIPv4(bytes, offset, frameLength) {
  requireBytes(bytes, offset + 20);
  const headerLength = (bytes[offset] & 0x0f) * 4;
  if (headerLength < 20) throw new RangeError('encabezado imposible');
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
        [t('field.protocol'), labelled(IP_PROTOCOLS, protocol)],
        [t('field.ttl'), bytes[offset + 8]],
        [t('field.totalLength'), totalLength],
      ],
      source,
      destination,
    },
    protocol,
    next: offset + headerLength,
    payloadLength: (totalLength || frameLength - offset) - headerLength,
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
        [t('field.nextHeader'), labelled(IP_PROTOCOLS, protocol)],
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

const etherTypeLabel = (value) => labelled(ETHERTYPES, value, hex4(value));

// Por debajo de 0x0600 el campo del tipo es el largo de una trama 802.3, y el protocolo va en el
// encabezado LLC: el de STP, o SNAP (0xaa) con el tipo más adelante.
const isLength = (etherType) => etherType < 0x0600;

function protocolOf(etherType, bytes, offset) {
  // 0x8809 lo comparten LACP y otros: lo dice el primer byte.
  if (etherType === 0x8809 && bytes[offset] === 1) return 'LACP';
  if (!isLength(etherType)) return ETHERTYPES[etherType] || hex4(etherType);
  if (bytes[offset] === 0x42) return 'STP';
  return (bytes[offset] === 0xaa && ETHERTYPES[uint16(bytes, offset + 6)]) || 'LLC';
}

// PPP numera a su manera lo que lleva: IP sigue como si viniera de Ethernet, y del resto queda el nombre.
function dissectPpp(bytes, offset, layers) {
  const carried = uint16(bytes, offset);
  layers.push({ name: 'PPP', fields: () => [[t('field.protocol'), labelled(PPP_PROTOCOLS, carried, hex4(carried))]] });
  const etherType = carried === 0x0021 ? 0x0800 : carried === 0x0057 ? 0x86dd : null;
  return { offset: offset + 2, etherType, protocol: PPP_PROTOCOLS[carried] };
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

    if (etherType === 0x8864) {
      const session = uint16(bytes, offset + 2);
      layers.push({ name: 'PPPoE', fields: () => [[t('field.session'), session]] });
      return { layers, macs: true, ...dissectPpp(bytes, offset + 6, layers) };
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

  if (linkType === 9 || linkType === 50) {
    const start = bytes[0] === 0xff && bytes[1] === 0x03 ? 2 : 0;
    return { layers, macs: false, ...dissectPpp(bytes, start, layers) };
  }

  // Cisco HDLC: dirección, control y EtherType. Ahí 0x8035 es el aviso de que el enlace anda.
  if (linkType === 104) {
    const etherType = uint16(bytes, 2);
    const protocol = etherType === 0x8035 ? 'SLARP' : undefined;
    named(() => [
      [t('field.address'), `0x${hex2(bytes[0])}`],
      [t('field.etherType'), protocol ? `0x8035 (${protocol})` : etherTypeLabel(etherType)],
    ]);
    return { layers, offset: 4, etherType, protocol, macs: false };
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
    if (link.protocol) protocol = link.protocol;
    else if (etherType !== null) protocol = protocolOf(etherType, bytes, offset);

    if (etherType === 0x0806) {
      const arp = dissectArp(bytes, offset);
      layers.push(arp);
      source = arp.source;
      destination = arp.destination;
      protocol = 'ARP';
      summary = arp.summary;
    } else if (etherType === 0x0800 || etherType === 0x86dd) {
      const network = etherType === 0x0800 ? dissectIPv4(bytes, offset, packet.originalLength) : dissectIPv6(bytes, offset);
      layers.push(network.layer);
      source = network.layer.source;
      destination = network.layer.destination;
      if (etherType === 0x86dd) skipExtensions(bytes, network);
      protocol = IP_PROTOCOLS[network.protocol] || `IP/${network.protocol}`;
      const size = Math.max(0, network.payloadLength);

      // El resumen de la capa de red va en la última rama para no armarlo y pisarlo.
      if (network.from > 0) {
        // Datos del medio del mensaje: los puertos y el tipo de ICMP van sólo en el primer fragmento.
        summary = t('packet.fragment', { bytes: size, from: network.from });
      } else if (network.protocol === 6 || network.protocol === 17) {
        const segment = network.protocol === 6 ? dissectTcp(bytes, network.next, size) : dissectUdp(bytes, network.next);
        // Hasta donde dice el paquete: detrás puede haber relleno de la trama.
        const message = readMessage(segment, bytes, Math.min(bytes.length, network.next + size));
        layers.push(segment);
        if (message) layers.push(message);
        protocol = segment.service || message?.name || segment.name;
        // Si la columna no dice el transporte, va en el resumen: así "tcp" lo encuentra.
        summary = protocol === segment.name ? segment.summary : `${segment.name} ${segment.summary}`;
        if (message) summary = `${message.summary} · ${summary}`;
      } else if (network.protocol === 1 || network.protocol === 58) {
        const icmp = dissectIcmp(bytes, network.next, network.protocol === 58 ? 6 : 4);
        layers.push(icmp);
        protocol = icmp.name;
        summary = icmp.summary;
      } else {
        summary = t('packet.ipSummary', { protocol, bytes: size });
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
    summary: summary || t('packet.undissected', { bytes: bytes.length }),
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
