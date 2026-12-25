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
  const names = [1, 2, 3, 130, 131, 132, 133, 134, 137, 143].map((type) => dissectIPv6(58, Buffer.from([type, 0, 0, 0])).summary);
  assert.deepEqual(names, ['Destination unreachable', 'Packet too big', 'Hop limit exceeded', 'Multicast listener query',
    'Multicast listener report', 'Multicast listener done', 'Router solicitation', 'Router advertisement', 'Redirect',
    'Multicast listener report']);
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
