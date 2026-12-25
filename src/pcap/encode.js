import { csvBlob } from '../download.js';
import { t } from '../i18n.js';

const PCAP_MAGIC = 0xa1b2c3d4;
const SNAPLEN = 65535;

export function toCsv(packets, { origin }) {
  const headers = ['table.number', 'table.time', 'csv.timestamp', 'table.source', 'table.destination',
    'table.protocol', 'table.length', 'table.detail'].map((key) => t(key));

  const rows = packets.map((packet) => [
    packet.index,
    (packet.timestamp - origin).toFixed(6),
    // toISOString tira una excepción con una hora imposible; toJSON da null y la celda queda vacía.
    new Date(packet.timestamp * 1000).toJSON(),
    packet.source,
    packet.destination,
    packet.protocol,
    packet.originalLength,
    packet.summary,
  ]);

  return csvBlob([headers, ...rows]);
}

// Pcap clásico: alcanza con un tipo de enlace por paquete.
export function toPcap(packets) {
  const linkType = packets.length > 0 ? packets[0].linkType : 1;
  const usable = packets.filter((packet) => packet.linkType === linkType);

  const total = 24 + usable.reduce((sum, packet) => sum + 16 + packet.bytes.length, 0);
  const buffer = new ArrayBuffer(total);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  view.setUint32(0, PCAP_MAGIC, true);
  view.setUint16(4, 2, true);
  view.setUint16(6, 4, true);
  view.setUint32(16, SNAPLEN, true);
  view.setUint32(20, linkType, true);

  let offset = 24;
  for (const packet of usable) {
    // Redondear sólo la fracción puede dar 1000000, un segundo que no se suma.
    const micros = Math.round(packet.timestamp * 1e6);
    view.setUint32(offset, Math.floor(micros / 1e6), true);
    view.setUint32(offset + 4, micros % 1e6, true);
    view.setUint32(offset + 8, packet.bytes.length, true);
    view.setUint32(offset + 12, packet.originalLength, true);
    bytes.set(packet.bytes, offset + 16);
    offset += 16 + packet.bytes.length;
  }

  return { blob: new Blob([buffer], { type: 'application/vnd.tcpdump.pcap' }), written: usable.length };
}
