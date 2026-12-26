import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/i18n.js';
import { decodeCapture } from '../src/pcap/decode.js';
import { dissectPacket } from '../src/pcap/dissect.js';
import { toCsv, toPcap } from '../src/pcap/encode.js';

// Los mensajes que se comparan abajo son los del idioma por defecto.
setLanguage('en');

function ethernet(destination, source, etherType) {
  const header = Buffer.alloc(14);
  Buffer.from(destination).copy(header, 0);
  Buffer.from(source).copy(header, 6);
  header.writeUInt16BE(etherType, 12);
  return header;
}

function ipv4(protocol, source, destination, payload) {
  const header = Buffer.alloc(20);
  header[0] = 0x45;
  header.writeUInt16BE(20 + payload.length, 2);
  header[8] = 64;
  header[9] = protocol;
  Buffer.from(source.split('.').map(Number)).copy(header, 12);
  Buffer.from(destination.split('.').map(Number)).copy(header, 16);
  return Buffer.concat([header, payload]);
}

function buildCapture(frames, linkType = 1) {
  const header = Buffer.alloc(24);
  header.writeUInt32LE(0xa1b2c3d4, 0);
  header.writeUInt16LE(2, 4);
  header.writeUInt16LE(4, 6);
  header.writeUInt32LE(65535, 16);
  header.writeUInt32LE(linkType, 20);

  const parts = [header];
  frames.forEach((frame, index) => {
    const record = Buffer.alloc(16);
    record.writeUInt32LE(1700000000 + index, 0);
    record.writeUInt32LE(index * 250000, 4);
    record.writeUInt32LE(frame.length, 8);
    record.writeUInt32LE(frame.length, 12);
    parts.push(record, frame);
  });
  return new Uint8Array(Buffer.concat(parts));
}

// Bloque pcapng: tipo, largo, cuerpo alineado a 4 y el largo otra vez.
function block(type, body) {
  const padding = (4 - (body.length % 4)) % 4;
  const total = 12 + body.length + padding;
  const head = Buffer.alloc(8);
  head.writeUInt32LE(type, 0);
  head.writeUInt32LE(total, 4);

  const tail = Buffer.alloc(4);
  tail.writeUInt32LE(total, 0);
  return Buffer.concat([head, body, Buffer.alloc(padding), tail]);
}

function sectionHeader() {
  const body = Buffer.alloc(16);
  body.writeUInt32LE(0x1a2b3c4d, 0);
  body.writeUInt16LE(1, 4);
  body.writeBigInt64LE(-1n, 8);
  return block(0x0a0d0d0a, body);
}

function interfaceDescription(linkType) {
  const body = Buffer.alloc(8);
  body.writeUInt16LE(linkType, 0);
  body.writeUInt32LE(65535, 4);
  return block(0x00000001, body);
}

function enhancedPacket(interfaceId, frame) {
  const head = Buffer.alloc(20);
  head.writeUInt32LE(interfaceId, 0);
  head.writeUInt32LE(frame.length, 12);
  head.writeUInt32LE(frame.length, 16);
  return block(0x00000006, Buffer.concat([head, frame]));
}

const MAC_CLIENT = [0x00, 0x01, 0x02, 0x03, 0x04, 0x05];
const MAC_ROUTER = [0x00, 0xaa, 0xbb, 0xcc, 0xdd, 0xee];

function dissectIPv6(nextHeader, payload) {
  const header = Buffer.alloc(40);
  header[0] = 0x60;
  header.writeUInt16BE(payload.length, 4);
  header[6] = nextHeader;
  header[7] = 64;
  Buffer.from('20010db8000000000001000000000000', 'hex').copy(header, 8);
  Buffer.from('fe800000000000000000000000000001', 'hex').copy(header, 24);
  const frame = Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, 0x86dd), header, payload]);
  return dissectPacket(decodeCapture(buildCapture([frame])).packets[0]);
}

const dissectFrame = (etherType, payload) => dissectPacket(decodeCapture(buildCapture([
  Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, etherType), payload]),
])).packets[0]);

// El protocolo de un segmento TCP (6) o un datagrama UDP (17) entre esos puertos.
function service(transport, source, destination) {
  const header = Buffer.alloc(20);
  header.writeUInt16BE(source, 0);
  header.writeUInt16BE(destination, 2);
  return dissectFrame(0x0800, ipv4(transport, '10.0.0.1', '10.0.0.2', header)).protocol;
}

test('lee una captura pcap y disecta TCP sobre IPv4', () => {
  const tcp = Buffer.alloc(20);
  tcp.writeUInt16BE(51000, 0);
  tcp.writeUInt16BE(443, 2);
  tcp[12] = 0x50;
  tcp[13] = 0x02;

  const capture = decodeCapture(buildCapture([
    Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, 0x0800), ipv4(6, '192.168.1.10', '93.184.216.34', tcp)]),
  ]));

  assert.equal(capture.container, 'pcap');
  assert.equal(capture.packets.length, 1);

  const packet = dissectPacket(capture.packets[0]);
  assert.equal(packet.source, '192.168.1.10');
  assert.equal(packet.destination, '93.184.216.34');
  assert.equal(packet.protocol, 'HTTPS');
  assert.deepEqual(packet.layers.map((layer) => layer.name), ['Ethernet', 'IPv4', 'TCP']);
  assert.match(packet.summary, /SYN/);
});

test('las direcciones IPv6 se escriben como pide el RFC 5952: el tramo de ceros más largo es "::"', () => {
  const packet = dissectIPv6(59, Buffer.alloc(0));
  assert.equal(packet.source, '2001:db8:0:0:1::');
  assert.equal(packet.destination, 'fe80::1');
});

test('en IPv6 el protocolo es el del mensaje, detrás de los encabezados de extensión', () => {
  // Así sale todo informe de multidifusión: el aviso para routers va entre IPv6 e ICMPv6.
  const routerAlert = Buffer.from([58, 0, 5, 2, 0, 0, 1, 0]);
  const report = dissectIPv6(0, Buffer.concat([routerAlert, Buffer.from([143, 0, 0, 0, 0, 0, 0, 0])]));
  assert.equal(report.protocol, 'ICMPv6');
  assert.deepEqual(report.layers.map((layer) => layer.name), ['Ethernet', 'IPv6', 'ICMPv6']);
  assert.equal(new Map(report.layers[1].fields()).get('Next header'), '0 (HOPOPT)');

  const udp = Buffer.alloc(16);
  udp.writeUInt16BE(53, 0);
  udp.writeUInt16BE(16, 4);
  const fragment = (from, next) => Buffer.from([next, 0, from >> 8, from & 0xff, 0, 0, 0, 1]);
  assert.equal(dissectIPv6(44, Buffer.concat([fragment(0, 17), udp])).protocol, 'DNS');

  // Lo que sigue a un fragmento del medio son datos, aunque diga que viene otra extensión.
  const middle = dissectIPv6(44, Buffer.concat([fragment(1448, 60), Buffer.alloc(40, 'a')]));
  assert.equal(middle.summary, 'Fragment of a larger packet: 40 bytes from byte 1448');

  const cut = dissectIPv6(0, routerAlert.subarray(0, 4));
  assert.match(cut.summary, /^Truncated packet/);
  assert.equal(cut.source, '2001:db8:0:0:1::');
});

test('los mensajes de ICMPv6 que usa cualquier red llevan nombre', () => {
  const names = [2, 3, 4, 130, 131, 132, 133, 134, 137, 143].map((type) => dissectIPv6(58, Buffer.from([type, 0, 0, 0])).summary);
  assert.deepEqual(names, ['Packet too big', 'Hop limit exceeded', 'Parameter problem', 'Multicast listener query',
    'Multicast listener report', 'Multicast listener done', 'Router solicitation', 'Router advertisement', 'Redirect',
    'Multicast listener report']);
});

test('un destino inalcanzable dice por qué: el código 13 es el de una lista de acceso', () => {
  const reason = (code) => {
    const icmp = dissectFrame(0x0800, ipv4(1, '10.0.0.1', '10.0.0.2', Buffer.from([3, code, 0, 0])));
    return [icmp.summary, new Map(icmp.layers.at(-1).fields()).get('Code')];
  };
  assert.deepEqual(reason(3), ['Destination unreachable (port)', '3 (port)']);
  assert.deepEqual(reason(13), ['Destination unreachable (blocked by a filter)', '13 (blocked by a filter)']);
  assert.deepEqual(reason(9), ['Destination unreachable', 9]);
  // ICMPv6 numera distinto los mismos motivos.
  assert.equal(dissectIPv6(58, Buffer.from([1, 4, 0, 0])).summary, 'Destination unreachable (port)');
});

test('los protocolos de un laboratorio y de una red hogareña llevan nombre', () => {
  const named = (etherType, ...payload) => dissectFrame(etherType, Buffer.from(payload)).protocol;
  assert.deepEqual([0x88cc, 0x888e, 0x9000, 0x8035].map((type) => named(type, 0, 0)), ['LLDP', '802.1X', 'LOOP', 'RARP']);
  // En 0x8809 van LACP y otros: lo dice el primer byte.
  assert.deepEqual([named(0x8809, 1, 1), named(0x8809, 3, 0)], ['LACP', '0x8809']);
  assert.deepEqual([0x0104, 0x0111].map((type) => named(8, 0xaa, 0xaa, 0x03, 0, 0, 0x0c, type >> 8, type & 0xff)), ['PAgP', 'UDLD']);
  assert.deepEqual([51, 88, 112].map((number) => dissectFrame(0x0800, ipv4(number, '10.0.0.1', '224.0.0.10', Buffer.alloc(20))).protocol),
    ['AH', 'EIGRP', 'VRRP']);
  assert.deepEqual([546, 1812, 1900, 1985, 5353].map((port) => service(17, 50000, port)), ['DHCPv6', 'RADIUS', 'SSDP', 'HSRP', 'mDNS']);
  assert.deepEqual([service(6, 50000, 443), service(17, 50000, 443)], ['HTTPS', 'QUIC']);
});

test('el servicio es el mismo en los 2 sentidos: lo dice el puerto más bajo', () => {
  assert.deepEqual([service(6, 5060, 443), service(6, 443, 5060)], ['HTTPS', 'HTTPS']);
  assert.deepEqual([service(6, 1025, 8080), service(6, 8080, 1025)], ['HTTP', 'HTTP']);
});

const u16 = (...values) => Buffer.from(values.flatMap((value) => [value >> 8, value & 0xff]));

// Un mensaje sobre UDP (17) o TCP (6), entre esos puertos.
function carry(transport, source, destination, payload) {
  const header = Buffer.alloc(transport === 17 ? 8 : 20);
  u16(source, destination, transport === 17 ? 8 + payload.length : 0).copy(header);
  if (transport === 6) header[12] = 0x50;
  return dissectFrame(0x0800, ipv4(transport, '10.0.0.1', '10.0.0.2', Buffer.concat([header, payload])));
}

const labels = (name) => Buffer.concat([
  ...name.split('.').flatMap((label) => [Buffer.from([Buffer.byteLength(label)]), Buffer.from(label)]), Buffer.from([0]),
]);
const question = (name, type) => Buffer.concat([labels(name), u16(type, 1)]);
// `name` ya codificado: suele ser un puntero al nombre de la pregunta, que empieza en el byte 12.
const record = (name, type, data) => Buffer.concat([name, u16(type, 1, 0, 300, data.length), data]);
const SAME_NAME = u16(0xc00c);
const dns = (flags, asked, answered, ...parts) => Buffer.concat([u16(7, flags, asked, answered, 0, 0), ...parts]);
const summaryOf = (packet) => packet.summary.split(' · ');

test('un DNS dice qué nombre se pregunta y qué dirección se respondió, aunque la respuesta pase por otro nombre', () => {
  assert.deepEqual(summaryOf(carry(17, 50000, 53, dns(0x0100, 1, 0, question('www.example.com', 1)))),
    ['Asks for www.example.com (A)', 'UDP 50000 > 53 len=33']);

  const alias = record(SAME_NAME, 5, labels('example.net'));
  const answer = carry(17, 53, 50000, dns(0x8180, 1, 3, question('www.example.com', 1), alias,
    record(labels('example.net'), 1, Buffer.from([203, 0, 113, 10])), record(labels('example.net'), 1, Buffer.from([203, 0, 113, 11]))));
  assert.equal(answer.protocol, 'DNS');
  assert.equal(summaryOf(answer)[0], 'www.example.com (A): 203.0.113.10, 203.0.113.11');
  assert.deepEqual(answer.layers.at(-1).fields(), [
    ['Request', 'www.example.com (A)'],
    ['Reply', 'www.example.com (CNAME): example.net'],
    ['Reply', 'example.net (A): 203.0.113.10'],
    ['Reply', 'example.net (A): 203.0.113.11'],
  ]);

  const told = (flags, type) => summaryOf(carry(17, 53, 50000, dns(flags, 1, 0, question('nada.example', type))))[0];
  assert.deepEqual([told(0x8183, 1), told(0x8180, 28), told(0x8182, 1), told(0x8185, 1), told(0x8184, 731)], [
    'nada.example (A): no such name', 'nada.example (AAAA): no records', 'nada.example (A): the server could not answer',
    'nada.example (A): the server refused to answer', 'nada.example (TYPE731): error 4',
  ]);
});

test('en la red local un DNS trae varios nombres juntos, en UTF-8, y la respuesta va sin la pregunta', () => {
  const query = carry(17, 5353, 5353, dns(0, 4, 0, ...['a', 'b', 'c', 'd'].map((name) => question(`${name}.local`, 12))));
  assert.deepEqual([query.protocol, summaryOf(query)[0]], ['mDNS', 'Asks for a.local (PTR), b.local (PTR), c.local (PTR) +1']);
  const printer = carry(17, 5353, 5353, dns(0x8400, 0, 1, record(labels('_ipp._tcp.local'), 12, labels('Impresión 2.local'))));
  assert.equal(summaryOf(printer)[0], '_ipp._tcp.local (PTR): Impresión 2.local');
  // Un carácter de control no llega a la pantalla.
  assert.equal(summaryOf(carry(17, 50000, 53, dns(0, 1, 0, question('a\nb', 1))))[0], 'Asks for a\ufffdb (A)');
});

test('un DNS por TCP se lee si el mensaje viene entero en el segmento', () => {
  const message = dns(0x0100, 1, 0, question('example.com', 252));
  const whole = Buffer.concat([u16(message.length), message]);
  assert.equal(summaryOf(carry(6, 50000, 53, whole))[0], 'Asks for example.com (TYPE252)');
  assert.deepEqual(summaryOf(carry(6, 50000, 53, whole.subarray(0, 20))), ['TCP 50000 > 53 [] len=20']);
});

test('de un DNS cortado o roto queda lo que dice el transporte', () => {
  const answer = dns(0x8180, 1, 1, question('example.com', 1), record(SAME_NAME, 1, Buffer.from([203, 0, 113, 10])));
  for (let length = 0; length < answer.length; length++) {
    assert.deepEqual(summaryOf(carry(17, 53, 50000, answer.subarray(0, length))), [`UDP 53 > 50000 len=${length}`]);
  }
  // Un nombre que se señala a sí mismo no termina nunca.
  const circular = dns(0x0100, 1, 0, SAME_NAME, u16(1, 1));
  assert.deepEqual(summaryOf(carry(17, 50000, 53, circular)), ['UDP 50000 > 53 len=18']);
});

test('un DHCP dice qué hace cada mensaje y qué reparte el servidor', () => {
  const option = (code, ...value) => Buffer.from([code, value.length, ...value]);
  const dhcp = (type, { ciaddr = [0, 0, 0, 0], yiaddr = [0, 0, 0, 0] }, ...options) => {
    const fixed = Buffer.alloc(236);
    Buffer.from([1, 1, 6]).copy(fixed);
    Buffer.from([...ciaddr, ...yiaddr]).copy(fixed, 12);
    Buffer.from(MAC_CLIENT).copy(fixed, 28);
    return carry(17, 68, 67, Buffer.concat([fixed, Buffer.from([0x63, 0x82, 0x53, 0x63]), option(53, type), ...options, Buffer.from([255])]));
  };
  const own = [192, 0, 2, 23];
  const told = (...message) => summaryOf(dhcp(...message))[0];
  assert.deepEqual([
    told(1, {}), told(2, { yiaddr: own }), told(3, {}, option(50, ...own)), told(3, { ciaddr: own }), told(4, {}, option(50, ...own)),
    told(5, { yiaddr: own }), told(5, { ciaddr: own }), told(6, {}), told(7, { ciaddr: own }), told(8, { ciaddr: own }),
  ], [
    'Discover: looks for a DHCP server', 'Offer: proposes 192.0.2.23', 'Request: asks for 192.0.2.23', 'Request: asks for 192.0.2.23',
    'Decline: 192.0.2.23 is already in use', 'ACK: assigns 192.0.2.23', 'ACK: sends the settings', 'NAK: rejects the request',
    'Release: gives back 192.0.2.23', 'Inform: asks for the settings, it already has an address',
  ]);

  const lease = dhcp(5, { yiaddr: own }, Buffer.from([0]), option(1, 255, 255, 255, 0), option(3, 192, 0, 2, 1),
    option(6, 198, 51, 100, 53, 198, 51, 100, 54), option(51, 0, 1, 0x51, 0x80), option(54, 192, 0, 2, 1), option(12, ...Buffer.from('nb-07')));
  assert.deepEqual(lease.layers.at(-1).fields(), [
    ['Type', '5 (ACK)'], ['Client MAC', '00:01:02:03:04:05'], ['Host name', 'nb-07'], ['Client address', '192.0.2.23'],
    ['Mask', '255.255.255.0'], ['Gateway', '192.0.2.1'], ['DNS', '198.51.100.53, 198.51.100.54'], ['Lease', '24 h'], ['Server', '192.0.2.1'],
  ]);
  assert.deepEqual(summaryOf(carry(17, 68, 67, Buffer.alloc(240))), ['UDP 68 > 67 len=240']);
});

test('una página sin cifrar dice qué se pide y qué se responde, en cualquier puerto', () => {
  const request = Buffer.from('GET /inicio?x=1 HTTP/1.1\r\nHost: example.com\r\nAccept: */*\r\n\r\ncuerpo: no');
  const page = carry(6, 50000, 8000, request);
  assert.deepEqual([page.protocol, summaryOf(page)[0]], ['HTTP', 'GET /inicio?x=1 HTTP/1.1']);
  assert.match(summaryOf(page)[1], /^TCP 50000 > 8000 /);
  assert.deepEqual(page.layers.at(-1).fields(), [['Request', 'GET /inicio?x=1 HTTP/1.1'], ['Host', 'example.com'], ['Accept', '*/*']]);

  const reply = carry(6, 80, 50000, Buffer.from('HTTP/1.1 404 Not Found\r\nServer: ngi'));
  assert.deepEqual(reply.layers.at(-1).fields(), [['Reply', 'HTTP/1.1 404 Not Found'], ['Server', 'ngi']]);
  const announce = carry(17, 50000, 1900, Buffer.from('M-SEARCH * HTTP/1.1\r\nST: ssdp:all\r\n\r\n'));
  assert.deepEqual([announce.protocol, summaryOf(announce)[0]], ['SSDP', 'M-SEARCH * HTTP/1.1']);

  // El medio de una descarga puede empezar con las mismas letras.
  const middle = carry(6, 50000, 8000, Buffer.from('GET ready for the summer\r\n'));
  assert.deepEqual([middle.protocol, middle.summary], ['TCP', '50000 > 8000 [] len=26']);
});

test('al abrir una conexión cifrada se lee el nombre del sitio, que viaja sin cifrar', () => {
  const name = Buffer.from('example.com');
  const sized = (...parts) => { const body = Buffer.concat(parts); return Buffer.concat([u16(body.length), body]); };
  const extensions = sized(u16(0x000a), sized(u16(29)), u16(0), sized(sized(Buffer.from([0]), sized(name))));
  const hello = Buffer.concat([Buffer.from([0x16, 3, 1]), u16(200), Buffer.from([1, 0, 0, 196]), u16(0x0303), Buffer.alloc(32),
    Buffer.from([0]), sized(u16(0x1301)), Buffer.from([1, 0]), extensions]);

  const open = carry(6, 50000, 443, hello);
  assert.deepEqual([open.protocol, summaryOf(open)[0]], ['HTTPS', 'Opens an encrypted connection to example.com']);
  assert.deepEqual(open.layers.at(-1).fields(), [['Type', 'Client Hello'], ['Server', 'example.com']]);
  assert.equal(carry(6, 50000, 8443, hello).protocol, 'TLS');
  // El nombre puede quedar en el segmento siguiente.
  assert.equal(summaryOf(carry(6, 50000, 443, hello.subarray(0, -4)))[0], 'Opens an encrypted connection');
});

test('marca el tiempo relativo entre paquetes', () => {
  const frame = Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, 0x0800), ipv4(1, '10.0.0.1', '10.0.0.2', Buffer.alloc(8))]);
  const capture = decodeCapture(buildCapture([frame, frame]));

  const delta = capture.packets[1].timestamp - capture.packets[0].timestamp;
  assert.ok(Math.abs(delta - 1.25) < 1e-6, `diferencia inesperada: ${delta}`);
});

test('no acepta archivos con otra firma', () => {
  assert.throws(() => decodeCapture(new Uint8Array(64)), /neither pcap nor pcapng/);
});

test('los campos de cada capa se arman recién cuando se piden', () => {
  const tcp = Buffer.alloc(20);
  tcp[12] = 0x50;
  const capture = decodeCapture(buildCapture([
    Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, 0x0800), ipv4(6, '10.0.0.1', '10.0.0.2', tcp)]),
  ]));

  const [ethernetLayer] = dissectPacket(capture.packets[0]).layers;
  assert.equal(typeof ethernetLayer.fields, 'function', 'los campos se armaron de entrada');

  // Las MAC se formatean recién al pedir los campos.
  const fields = new Map(ethernetLayer.fields());
  assert.equal(fields.get('Source MAC'), '00:01:02:03:04:05');
  assert.equal(fields.get('Destination MAC'), '00:aa:bb:cc:dd:ee');
});

test('sin capa de red, el origen y el destino son las MAC', () => {
  const capture = decodeCapture(buildCapture([
    Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, 0x8899), Buffer.alloc(4)]),
  ]));

  const packet = dissectPacket(capture.packets[0]);
  assert.equal(packet.source, '00:01:02:03:04:05');
  assert.equal(packet.destination, '00:aa:bb:cc:dd:ee');
  assert.equal(packet.protocol, '0x8899');
  assert.match(packet.summary, /not dissected/);
});

test('en una trama 802.3 el campo del tipo es el largo, y el protocolo sale del encabezado LLC', () => {
  const read = (...payload) => {
    const frame = Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, payload.length), Buffer.from(payload)]);
    const { protocol, layers } = dissectPacket(decodeCapture(buildCapture([frame])).packets[0]);
    return [protocol, layers[0].fields().at(-1)];
  };
  assert.deepEqual(read(0x42, 0x42, 0x03, 0, 0), ['STP', ['Length', 5]]);
  assert.deepEqual(read(0xaa, 0xaa, 0x03, 0, 0, 0x0c, 0x20, 0x00), ['CDP', ['Length', 8]]);
  assert.deepEqual(read(0xfe, 0xfe, 0x03), ['LLC', ['Length', 3]]);
});

test('una captura entera no se declara cortada, y una cortada sí', () => {
  const frame = Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, 0x0800), ipv4(1, '10.0.0.1', '10.0.0.2', Buffer.alloc(8))]);
  const whole = buildCapture([frame, frame]);

  assert.equal(decodeCapture(whole).truncated, 0);

  const cut = decodeCapture(whole.slice(0, whole.length - 12));
  assert.equal(cut.packets.length, 1, 'el paquete entero se pierde');
  assert.ok(cut.truncated > 0, 'el corte no se detectó');
});

test('el tipo de enlace de un pcap son sus 16 bits de abajo: arriba va el largo del control de errores', () => {
  const frame = Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, 0x0800), ipv4(1, '10.0.0.1', '10.0.0.2', Buffer.alloc(8))]);
  const capture = decodeCapture(buildCapture([frame], 0x24000001));
  assert.equal(capture.linkType, 1);
  assert.equal(dissectPacket(capture.packets[0]).protocol, 'ICMP');
});

test('con el largo total en 0, que completa la placa de red, el de los datos sale de la trama', () => {
  const tcp = Buffer.alloc(120);
  tcp[12] = 0x50;
  const packet = ipv4(6, '10.0.0.1', '10.0.0.2', tcp);
  packet.writeUInt16BE(0, 2);
  assert.match(dissectFrame(0x0800, packet).summary, /len=100$/);
});

test('un largo total menor que el encabezado no da un tamaño negativo', () => {
  const packet = ipv4(89, '10.0.0.1', '224.0.0.5', Buffer.alloc(20));
  packet.writeUInt16BE(10, 2);
  assert.equal(dissectFrame(0x0800, packet).summary, 'OSPF 0 bytes');
});

test('un encabezado IPv4 que dice medir menos de 20 bytes está roto y no se le leen puertos', () => {
  const packet = ipv4(6, '10.0.0.1', '10.0.0.2', Buffer.alloc(20));
  packet[0] = 0x42;
  const { protocol, layers, summary } = dissectFrame(0x0800, packet);
  assert.deepEqual([protocol, layers.length], ['IPv4', 1]);
  assert.match(summary, /^Truncated packet/);
});

test('sobrevive a un paquete truncado', () => {
  const capture = decodeCapture(buildCapture([Buffer.from([0x00, 0x01, 0x02])]));
  const packet = dissectPacket(capture.packets[0]);
  assert.equal(packet.layers.length, 0);
});

test('un encabezado cortado se dice, sin direcciones ni puertos inventados, y las capas leídas se pueden abrir', () => {
  const tcp = Buffer.alloc(20);
  tcp.writeUInt16BE(80, 0);
  tcp[12] = 0x50;
  const frame = Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, 0x0800), ipv4(6, '10.0.0.1', '10.0.0.2', tcp)]);
  const cutAt = (length) => {
    const packet = dissectPacket(decodeCapture(buildCapture([frame.subarray(0, length)])).packets[0]);
    for (const layer of packet.layers) layer.fields();
    return [packet.source, packet.protocol, packet.layers.map((layer) => layer.name).join(), packet.summary.split(':')[0]];
  };

  assert.deepEqual(cutAt(14 + 12), ['00:01:02:03:04:05', 'IPv4', 'Ethernet', 'Truncated packet']);
  assert.deepEqual(cutAt(14 + 20 + 10), ['10.0.0.1', 'TCP', 'Ethernet,IPv4', 'Truncated packet']);
  assert.deepEqual(cutAt(14 + 20 + 20), ['10.0.0.1', 'HTTP', 'Ethernet,IPv4,TCP', 'TCP 80 > 0 [] len=0']);
});

test('un fragmento que no es el primero lleva datos del medio: no se leen como puertos ni como tipo de ICMP', () => {
  const fragment = ipv4(1, '10.0.0.1', '10.0.0.2', Buffer.alloc(40, 'a'));
  // El desplazamiento va en unidades de 8 bytes.
  fragment.writeUInt16BE(1480 / 8, 6);
  const capture = decodeCapture(buildCapture([Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, 0x0800), fragment])]));

  const packet = dissectPacket(capture.packets[0]);
  assert.equal(packet.protocol, 'ICMP');
  assert.deepEqual(packet.layers.map((layer) => layer.name), ['Ethernet', 'IPv4']);
  assert.equal(packet.summary, 'Fragment of a larger packet: 40 bytes from byte 1480');
});

test('al exportar, una hora que redondea al segundo siguiente pasa entera a ese segundo', async () => {
  const { blob } = toPcap([{ timestamp: 1700000000.9999997, linkType: 1, originalLength: 4, bytes: new Uint8Array(4) }]);
  const view = new DataView(await blob.arrayBuffer());
  assert.deepEqual([view.getUint32(24, true), view.getUint32(28, true)], [1700000001, 0]);
});

test('una hora imposible deja su celda vacía en el CSV y no corta el exporte', async () => {
  const packet = { index: 1, timestamp: 1e15, source: '', destination: '', protocol: 'TCP', originalLength: 4, summary: '' };
  const blob = toCsv([packet, { ...packet, index: 2, timestamp: 1700000000 }], { origin: 1700000000 });
  const [, impossible, valid] = (await blob.text()).split('\r\n');
  assert.equal(impossible, '"1","999998300000000.000000","","","","TCP","4",""');
  assert.equal(valid, '"2","0.000000","2023-11-14T22:13:20.000Z","","","TCP","4",""');
});

test('un bloque de pcapng más corto que lo que dice llevar corta la lectura ahí', () => {
  const frame = Buffer.concat([ethernet(MAC_ROUTER, MAC_CLIENT, 0x0800), ipv4(1, '10.0.0.1', '10.0.0.2', Buffer.alloc(8))]);
  const overrun = enhancedPacket(0, frame);
  overrun.writeUInt32LE(frame.length + 40, 20);

  const empty = [0x0a0d0d0a, 0x00000001, 0x00000003, 0x00000006].map((type) => block(type, Buffer.alloc(0)));
  for (const damaged of [...empty, overrun]) {
    const rest = Buffer.concat([damaged, enhancedPacket(0, frame)]);
    for (const tail of [damaged, rest]) {
      const { packets, truncated } = decodeCapture(new Uint8Array(Buffer.concat([
        sectionHeader(), interfaceDescription(1), enhancedPacket(0, frame), tail,
      ])));
      assert.deepEqual([packets.length, truncated], [1, tail.length]);
    }
  }
});

test('cada sección de un pcapng trae sus propias interfaces', () => {
  // La segunda sección numera sus interfaces desde cero y con otro tipo de enlace.
  const ethernetFrame = Buffer.concat([
    ethernet(MAC_ROUTER, MAC_CLIENT, 0x0800),
    ipv4(1, '10.0.0.1', '10.0.0.2', Buffer.alloc(8)),
  ]);
  const rawFrame = ipv4(1, '172.16.0.1', '172.16.0.2', Buffer.alloc(8));

  const capture = decodeCapture(new Uint8Array(Buffer.concat([
    sectionHeader(), interfaceDescription(1), enhancedPacket(0, ethernetFrame),
    sectionHeader(), interfaceDescription(101), enhancedPacket(0, rawFrame),
  ])));

  assert.equal(capture.container, 'pcapng');
  assert.equal(capture.truncated, 0);
  assert.deepEqual(capture.packets.map((packet) => packet.linkType), [1, 101]);

  const [first, second] = capture.packets.map(dissectPacket);
  assert.deepEqual(first.layers.map((layer) => layer.name), ['Ethernet', 'IPv4', 'ICMP']);
  assert.deepEqual(second.layers.map((layer) => layer.name), ['IPv4', 'ICMP']);
  assert.equal(second.source, '172.16.0.1');
});

test('lee el encabezado que pone Linux al capturar de todas las interfaces', () => {
  const cooked = Buffer.alloc(16);
  cooked.writeUInt16BE(0x0800, 14);
  const capture = decodeCapture(buildCapture([
    Buffer.concat([cooked, ipv4(1, '10.1.1.1', '10.1.1.2', Buffer.alloc(8))]),
  ], 113));

  const packet = dissectPacket(capture.packets[0]);
  assert.deepEqual(packet.layers.map((layer) => layer.name), ['Linux cooked', 'IPv4', 'ICMP']);
  assert.equal(packet.source, '10.1.1.1');
});

test('lee un enlace serie con encapsulado Cisco HDLC', () => {
  const hdlc = Buffer.from([0x0f, 0x00, 0x08, 0x00]);
  const capture = decodeCapture(buildCapture([
    Buffer.concat([hdlc, ipv4(1, '192.168.3.1', '192.168.3.2', Buffer.alloc(8))]),
  ], 104));

  const packet = dissectPacket(capture.packets[0]);
  assert.deepEqual(packet.layers.map((layer) => layer.name), ['Cisco HDLC', 'IPv4', 'ICMP']);
  assert.equal(packet.destination, '192.168.3.2');
});

test('un keepalive de un enlace serie Cisco lleva su nombre', () => {
  const capture = decodeCapture(buildCapture([Buffer.from([0x8f, 0x00, 0x80, 0x35, 0, 0, 0, 2])], 104));
  assert.equal(dissectPacket(capture.packets[0]).protocol, 'SLARP');
});

test('PPP dice qué negocia y lleva IP adentro, solo, en un enlace serie o dentro de Ethernet (PPPoE)', () => {
  const ip = ipv4(1, '10.0.0.1', '10.0.0.2', Buffer.alloc(8));
  const read = (linkType, ...parts) => {
    const { protocol, layers, source } = dissectPacket(decodeCapture(buildCapture([Buffer.concat(parts)], linkType)).packets[0]);
    return [protocol, layers.map((layer) => layer.name).join(), source];
  };
  assert.deepEqual(read(9, Buffer.from([0x00, 0x21]), ip), ['ICMP', 'PPP,IPv4,ICMP', '10.0.0.1']);
  assert.deepEqual(read(50, Buffer.from([0xff, 0x03, 0xc2, 0x23, 1, 1])), ['CHAP', 'PPP', '']);

  const session = Buffer.from([0x11, 0x00, 0x00, 0x07, 0x00, ip.length + 2, 0x00, 0x21]);
  assert.deepEqual(read(1, ethernet(MAC_ROUTER, MAC_CLIENT, 0x8864), session, ip), ['ICMP', 'Ethernet,PPPoE,PPP,IPv4,ICMP', '10.0.0.1']);
  const login = Buffer.from([0x11, 0x00, 0x00, 0x07, 0x00, 0x06, 0xc0, 0x21, 1, 1, 0, 4]);
  assert.deepEqual(read(1, ethernet(MAC_ROUTER, MAC_CLIENT, 0x8864), login), ['LCP', 'Ethernet,PPPoE,PPP', '00:01:02:03:04:05']);
});

test('el bucle local de BSD se resuelve por la versión de IP del paquete, sea cual sea la familia', () => {
  const capture = decodeCapture(buildCapture([
    Buffer.concat([Buffer.from([2, 0, 0, 0]), ipv4(1, '127.0.0.1', '127.0.0.1', Buffer.alloc(8))]),
  ], 0));

  const packet = dissectPacket(capture.packets[0]);
  assert.deepEqual(packet.layers.map((layer) => layer.name), ['Loopback', 'IPv4', 'ICMP']);
});

test('un enlace que el visor no sabe leer se nombra en vez de quedar en blanco', () => {
  const capture = decodeCapture(buildCapture([Buffer.alloc(32)], 195));
  const packet = dissectPacket(capture.packets[0]);

  assert.equal(packet.layers.length, 0);
  assert.equal(packet.protocol, 'Link type 195');
  assert.match(packet.summary, /not dissected/);
});
