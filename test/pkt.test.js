import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage } from '../src/i18n.js';
import { decodePacketTracerFile } from '../src/pkt/decode.js';
import { locationOf, printable, withoutIndentation, withoutUnread } from '../src/pkt/model.js';
import { unstyled } from '../src/view/rich-text.js';
import { buildLegacyFile, buildPackage } from './support/files.js';

// Los mensajes que se comparan abajo son los del idioma por defecto.
setLanguage('en');

test('lee un archivo con el formato heredado', async () => {
  const xml = '<PACKETTRACER5><VERSION>5.3.3</VERSION></PACKETTRACER5>';
  const decoded = await decodePacketTracerFile(buildLegacyFile(xml));

  assert.equal(decoded.variant, 'legacy');
  assert.equal(new TextDecoder().decode(decoded.xml), xml);
});

test('abre un paquete .pkz', async () => {
  const xml = '<PACKETTRACER5><VERSION>8.1.0</VERSION></PACKETTRACER5>';
  const decoded = await decodePacketTracerFile(buildPackage('red.pkt', buildLegacyFile(xml)));
  assert.equal(new TextDecoder().decode(decoded.xml), xml);
});

test('un .pkz sin .pkt adentro lo dice', async () => {
  await assert.rejects(decodePacketTracerFile(buildPackage('foto.png', new Uint8Array(40))), /does not contain/);
});

test('abre un .pkz en ZIP64', async () => {
  // La posición de red.pkt entra en 32 bits. red.pka tiene todo en 64 y otro campo extra adelante, y el
  // cierre común no dice dónde empieza el directorio.
  const archive = Buffer.from('UEsDBC0AAAAIAAAAIQACboN7//////////8HABQAcmVkLnBrdAEAEAAcAAAAAAAAAB4AAAAAAAAAk5GW4k'
    + 'zoXiqTkv4kXZaNvb6ilt367gZWVsVPbJEAUEsDBC0AAAAIAAAAIQDRGg7+//////////8HABQAcmVkLnBrYQEAEAAlAAAAAAAAACgAAAAAAAAAU1'
    + 'VRto7cs0Y8N+NtjoigXEpikpzCnPRqhj8MP9ga7mxgZY2YxaoKAFBLAQItAC0AAAAIAAAAIQACboN7//////////8HABQAAAAAAAAAAAAAAAAAAA'
    + 'ByZWQucGt0AQAQABwAAAAAAAAAHgAAAAAAAABQSwECLQAtAAAACAAAACEA0RoO/v//////////BwAlAAAAAAAAAAAAAAD/////cmVkLnBrYVVUBQ'
    + 'ABAAAAAAEAGAAlAAAAAAAAACgAAAAAAAAAVwAAAAAAAABQSwYGLAAAAAAAAAAtAC0AAAAAAAAAAAACAAAAAAAAAAIAAAAAAAAAowAAAAAAAAC4AA'
    + 'AAAAAAAFBLBgcAAAAAWwEAAAAAAAABAAAAUEsFBgAAAAD///////////////8AAA==', 'base64');
  const read = async () => new TextDecoder().decode((await decodePacketTracerFile(new Uint8Array(archive))).xml);
  assert.equal(await read(), '<PACKETTRACER5/>');

  archive.write('red.txt', archive.lastIndexOf('red.pkt'));
  assert.equal(await read(), '<PACKETTRACER5_ACTIVITY/>');
});

test('un .pkz dañado, con posiciones que caen fuera del archivo, da el mismo aviso', async () => {
  const whole = buildPackage('red.pkt', buildLegacyFile('<PACKETTRACER5/>'));
  // Desde el final: dónde empieza el directorio y, en su única entrada, dónde están los datos.
  for (const field of [22 - 16, 22 + 'red.pkt'.length + 46 - 42]) {
    const damaged = whole.slice();
    new DataView(damaged.buffer).setUint32(damaged.length - field, 0x7fffffff, true);
    await assert.rejects(decodePacketTracerFile(damaged), /does not contain .* or it is damaged/);
  }
  await assert.rejects(decodePacketTracerFile(whole.subarray(0, whole.length - 30)), /or it is damaged/);
});

test('rechaza un archivo que no es de Packet Tracer', async () => {
  const noise = new Uint8Array(512).map((_, index) => (index * 37) % 256);
  await assert.rejects(decodePacketTracerFile(noise), /not a Packet Tracer/);
});

test('detecta un archivo truncado', async () => {
  const truncated = buildLegacyFile('<PACKETTRACER5/>').subarray(0, 3);
  await assert.rejects(decodePacketTracerFile(truncated), /not a Packet Tracer/);
});

test('la ubicación física nombra lo que hay entre Intercity y el equipo', () => {
  const places = new Map([
    ['{a}', { type: '0', name: 'Intercity' }],
    ['{b}', { type: '1', name: 'Montevideo' }],
    ['{c}', { type: '2', name: 'Sede' }],
    ['{d}', { type: '4', name: 'Rack' }],
    ['{e}', { type: '6', name: 'R1' }],
  ]);
  assert.deepEqual(locationOf('{a},{b},{c},{d},{e}', places), ['Montevideo', 'Sede', 'Rack']);
  assert.deepEqual(locationOf('', places), []);
});

test('antes de armar el árbol se sacan las partes que el visor no lee', () => {
  const xml = '<PACKETTRACER5><NETWORK><DEVICE><ENGINE><NAME>R1</NAME>'
    + '<FILE_MANAGER><FILE><FILE_MANAGER>anidado</FILE_MANAGER></FILE></FILE_MANAGER>'
    + '<THING_MODEL/><PORT><IP>10.0.0.1</IP></PORT></ENGINE></DEVICE></NETWORK>'
    + '<PHYSICALWORKSPACE><ENVIRONMENT id="1"><THING_MODEL>x</THING_MODEL></ENVIRONMENT>'
    + '<ENVIRONMENT_OPTIONS>sigue</ENVIRONMENT_OPTIONS></PHYSICALWORKSPACE></PACKETTRACER5>';

  assert.equal(withoutUnread(xml), '<PACKETTRACER5><NETWORK><DEVICE><ENGINE><NAME>R1</NAME>'
    + '<THING_MODEL/><PORT><IP>10.0.0.1</IP></PORT></ENGINE></DEVICE></NETWORK>'
    + '<PHYSICALWORKSPACE><ENVIRONMENT_OPTIONS>sigue</ENVIRONMENT_OPTIONS></PHYSICALWORKSPACE></PACKETTRACER5>');

  // Si algo no cierra, el texto vuelve entero para que el parser dé el error.
  const broken = '<A><FILE_MANAGER><FILE_MANAGER></FILE_MANAGER></A>';
  assert.equal(withoutUnread(broken), broken);
});

test('el recorte deja todo lo que se lee y, de cada puerto, sólo eso', () => {
  const read = '<PACKETTRACER5><VERSION>8.1.0</VERSION><NETWORK><DESCRIPTION/><DEVICES><DEVICE><ENGINE>'
    + '<TYPE model="2911">Router</TYPE><NAME>R1</NAME><SYS_NAME>R1</SYS_NAME><SAVE_REF_ID>1</SAVE_REF_ID>'
    + '<GATEWAY>10.0.0.254</GATEWAY><RUNNINGCONFIG><LINE>hostname R1</LINE></RUNNINGCONFIG>'
    + '<VLANS><VLAN number="1" name="default"/></VLANS><MODULE><MODEL>HWIC-2T</MODEL><PORT><TYPE>eSerial</TYPE>'
    + '<POWER>true</POWER><MACADDRESS>0001.437B.ED10</MACADDRESS><IP>10.0.0.1</IP><SUBNET>255.0.0.0</SUBNET>'
    + '<PORT_GATEWAY>10.0.0.254</PORT_GATEWAY></PORT></MODULE></ENGINE><WORKSPACE><LOGICAL><X>1</X><Y>2</Y>'
    + '</LOGICAL><PHYSICAL>{a}</PHYSICAL></WORKSPACE></DEVICE></DEVICES><LINKS><LINK><TYPE>eCopper</TYPE><CABLE>'
    + '<FROM>1</FROM><TO>2</TO><PORT>Serial0/0/0</PORT><TYPE>eStraightThrough</TYPE><FUNCTIONAL>true</FUNCTIONAL>'
    + '<LENGTH>1</LENGTH></CABLE></LINK></LINKS></NETWORK><PHYSICALWORKSPACE><NODE><UUID_STR>{a}</UUID_STR>'
    + '<TYPE>2</TYPE><NAME>Sede</NAME></NODE></PHYSICALWORKSPACE>'
    + '<ACTIVITY><INSTRUCTIONS><PAGE>Paso 1</PAGE></INSTRUCTIONS></ACTIVITY></PACKETTRACER5>';
  assert.equal(withoutUnread(read), read);

  const full = read.replace('<POWER>', '<BANDWIDTH>100000</BANDWIDTH><IPV6_ENABLED>false</IPV6_ENABLED><POWER>');
  assert.equal(withoutUnread(full), read);
});

test('la sangría entre etiquetas se saca; un CDATA y los espacios de un renglón de IOS quedan igual', () => {
  const xml = '<PACKETTRACER5>\n <NETWORK>\n  <RUNNINGCONFIG>\n   <LINE> ip address 10.0.0.1</LINE>\n   <LINE> </LINE>\n'
    + '  </RUNNINGCONFIG>\n </NETWORK>\n <PAGE><![CDATA[<b>Paso</b>\n<i>1</i>]]></PAGE>\n</PACKETTRACER5>';
  assert.equal(withoutIndentation(xml), '<PACKETTRACER5><NETWORK><RUNNINGCONFIG><LINE> ip address 10.0.0.1</LINE>'
    + '<LINE> </LINE></RUNNINGCONFIG></NETWORK><PAGE><![CDATA[<b>Paso</b>\n<i>1</i>]]></PAGE></PACKETTRACER5>');
});

test('los caracteres de control que guarda IOS se escriben como los muestra IOS', () => {
  const banner = `<LINE>banner motd ${String.fromCharCode(3)}Solo personal autorizado${String.fromCharCode(3)}</LINE>`;

  assert.equal(printable(banner), '<LINE>banner motd ^CSolo personal autorizado^C</LINE>');
  assert.equal(printable('a\tb\r\nc'), 'a\tb\r\nc', 'tocó un espacio en blanco que XML sí admite');
});

test('las instrucciones pierden estilos y atributos on..., también los que se arman al sacar otros', () => {
  assert.equal(unstyled('<p class=x o onx="1"nclick="y">a</p><sty<style></style>le>p{}</style>'), '<p class=x>a</p>');
});
