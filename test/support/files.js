import { deflateRawSync, deflateSync } from 'node:zlib';

// El formato heredado no lleva Twofish: se puede generar acá, y el visor lo abre igual.
export function buildLegacyFile(xml) {
  const payload = deflateSync(Buffer.from(xml, 'utf8'));
  const withHeader = Buffer.alloc(4 + payload.length);
  withHeader.writeUInt32BE(Buffer.byteLength(xml, 'utf8'), 0);
  payload.copy(withHeader, 4);

  const output = new Uint8Array(withHeader.length);
  for (let i = 0; i < withHeader.length; i++) {
    output[i] = withHeader[i] ^ ((withHeader.length - i) & 0xff);
  }
  return output;
}

// Un ZIP mínimo con una sola entrada comprimida, como el .pkz que guarda Packet Tracer.
export function buildPackage(name, content) {
  const data = deflateRawSync(content);
  const fileName = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(content.length, 22);
  local.writeUInt16LE(fileName.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(content.length, 24);
  central.writeUInt16LE(fileName.length, 28);
  const directoryStart = local.length + fileName.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + fileName.length, 12);
  end.writeUInt32LE(directoryStart, 16);
  return new Uint8Array(Buffer.concat([local, fileName, data, central, fileName, end]));
}

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// `engine` y el `xml` de cada puerto van tal cual: lo que guarda sólo algún tipo de equipo.
export function deviceXml({ id, name, type, model, x, y, config = [], ports = [], engine = '' }) {
  const lines = config.map((line) => `<LINE>${escape(line)}</LINE>`).join('');
  const portXml = ports.map((port) => `<PORT>${port.type ? `<TYPE>${port.type}</TYPE>` : ''}`
    + `${port.power === false ? '<POWER>false</POWER>' : ''}<IP>${port.ip ?? ''}</IP><SUBNET>${port.mask ?? ''}</SUBNET>`
    + `${port.mac ? `<MACADDRESS>${port.mac}</MACADDRESS>` : ''}${port.xml ?? ''}</PORT>`).join('');
  return `<DEVICE><ENGINE><TYPE model="${model}">${type}</TYPE><NAME>${escape(name)}</NAME>`
    + `<SAVE_REF_ID>${id}</SAVE_REF_ID><MODULE>${portXml}</MODULE>`
    + `<RUNNINGCONFIG>${lines}</RUNNINGCONFIG>${engine}</ENGINE>`
    + `<WORKSPACE><LOGICAL><X>${x}</X><Y>${y}</Y></LOGICAL></WORKSPACE></DEVICE>`;
}

export function linkXml(from, fromPort, to, toPort) {
  return `<LINK><TYPE>eCopper</TYPE><CABLE><FUNCTIONAL>true</FUNCTIONAL><FROM>${from}</FROM><PORT>${fromPort}</PORT>`
    + `<TO>${to}</TO><PORT>${toPort}</PORT><TYPE>eStraightThrough</TYPE></CABLE></LINK>`;
}

export function networkXml(devices, links = []) {
  return `<PACKETTRACER5><VERSION>8.2.1</VERSION><NETWORK><DEVICES>${devices.join('')}</DEVICES>`
    + `<LINKS>${links.join('')}</LINKS></NETWORK></PACKETTRACER5>`;
}

// Una actividad como las que arma Packet Tracer: la red guardada, la inicial y la de respuesta,
// y las instrucciones en HTML dentro de un CDATA.
export function activityXml(network, instructions, start = network) {
  const control = String.fromCharCode(1, 17, 2);
  return `<PACKETTRACER5_ACTIVITY><VERSION>8.2.1</VERSION>${network}${start}${network}`
    + `<ACTIVITY ENABLED="no" VALUE="${control}"><INSTRUCTIONS><PAGE translate="true"><![CDATA[${instructions}]]></PAGE>`
    + '</INSTRUCTIONS></ACTIVITY></PACKETTRACER5_ACTIVITY>';
}
