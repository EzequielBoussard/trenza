import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { decodePacketTracerFile } from '../src/pkt/decode.js';
import { decodeCapture } from '../src/pcap/decode.js';
import { dissectPacket } from '../src/pcap/dissect.js';

const showcase = (name) => new Uint8Array(readFileSync(new URL(`../showcase/${name}`, import.meta.url)));

// Es el único archivo real cifrado de las pruebas: el resto usa el formato heredado.
test('descifra la red de ejemplo', async () => {
  const { xml, variant } = await decodePacketTracerFile(showcase('red-supermercado.pkt'));
  const text = new TextDecoder().decode(xml);

  assert.equal(variant, 'modern');
  assert.match(text, /<VERSION>7\.3\.1/);
  // 71 equipos y una regleta, que el visor esconde como infraestructura.
  assert.equal(text.match(/<DEVICE>/g).length, 72);
});

test('la captura de ejemplo se lee entera', () => {
  const capture = decodeCapture(showcase('captura-ejemplo.pcap'));
  const protocols = new Set(capture.packets.map((packet) => dissectPacket(packet).protocol));

  assert.equal(capture.truncated, 0);
  assert.equal(capture.packets.length, 30);
  assert.deepEqual([...protocols].sort(), ['ARP', 'DHCP', 'DNS', 'HTTP', 'ICMP', 'NTP']);
});

test('cada mensaje de la captura de ejemplo dice qué pide y qué recibe la notebook', () => {
  const { packets } = decodeCapture(showcase('captura-ejemplo.pcap'));
  const messages = packets.map((packet) => dissectPacket(packet).summary.split(' · ')).filter((parts) => parts.length > 1);
  assert.deepEqual(messages.map(([message]) => message), [
    'Discover: looks for a DHCP server', 'Offer: proposes 192.0.2.23', 'Request: asks for 192.0.2.23', 'ACK: assigns 192.0.2.23',
    'Asks for example.com (A)', 'Asks for example.com (AAAA)', 'example.com (A): 203.0.113.10', 'example.com (AAAA): 2001:db8::10',
    'GET / HTTP/1.1', 'HTTP/1.1 200 OK',
  ]);
});

// El guion de la cabecera arma la misma lista que la imagen; si se desfasan, la precarga
// baja un archivo que la imagen no usa.
test('la precarga de la portada pide lo mismo que la imagen', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const script = html.split('<script>')[1].split('</script>')[0];

  for (const theme of ['dark', 'light']) {
    const image = html.match(new RegExp(`<img class="intro__image intro__image--${theme}"[^>]*>`))[0];
    const srcset = new Function('b', `return ${script.match(/p\.imageSrcset=([^;]*);/)[1]}`)(`/showcase/preview-${theme}`);
    assert.equal(srcset, image.match(/srcset="([^"]*)"/)[1]);
    assert.ok(script.includes(`p.imageSizes='${image.match(/sizes="([^"]*)"/)[1]}'`));
  }
});

// La política de seguridad sólo deja correr el guion en línea con este hash: si se toca el guion
// y no el hash, el sitio arranca sin tema, sin idioma y sin abrir /demo.
test('el hash del guion en línea coincide con el de la política de seguridad', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const headers = readFileSync(new URL('../_headers', import.meta.url), 'utf8');
  const script = html.split('<script>')[1].split('</script>')[0];
  const hash = createHash('sha256').update(script, 'utf8').digest('base64');
  assert.ok(headers.includes(`'sha256-${hash}'`));
});

test('Pages no repite los modulepreload en una cabecera Link', () => {
  const headers = readFileSync(new URL('../_headers', import.meta.url), 'utf8');
  assert.match(headers, /^\/\*\n(?: {2}.+\n)* {2}! Link$/m);
});

test('el ejemplo que pide la cabecera en /demo es el mismo que abre el visor', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const worker = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const path = html.match(/fetch\('([^']+\.pkt)'\)/)[1];
  assert.ok(app.includes(`network: '${path}'`));
  assert.ok(worker.includes(`'${path}'`));
  assert.ok(readFileSync(new URL(`..${path}`, import.meta.url)).length > 0);
});

// Pages contesta con el index a una ruta que no existe, así que un archivo mal nombrado no da ningún error.
test('cada archivo que nombran la página, el estilo, el manifiesto y la caché existe', () => {
  for (const file of ['index.html', 'src/styles.css', 'site.webmanifest', 'sw.js']) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    const paths = [...text.matchAll(/["' ](?:https:\/\/trenza\.pages\.dev)?(\/[\w/.-]+\.\w+)/g)].map((match) => match[1]);
    assert.ok(paths.length > 0, file);
    assert.deepEqual(paths.filter((path) => !existsSync(new URL(`..${path}`, import.meta.url))), [], file);
  }
});

// Sin conexión el visor sale de la lista de sw.js: un módulo que falte deja la página en blanco.
test('la caché sin conexión y las precargas nombran todos los módulos', () => {
  const worker = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const shell = [...worker.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);

  const modules = readdirSync(new URL('../src', import.meta.url), { recursive: true })
    .filter((file) => file.endsWith('.js'))
    .map((file) => `/src/${file.split(sep).join('/')}`);
  for (const module of modules) {
    assert.ok(shell.includes(module), `${module} falta en sw.js`);
    if (module !== '/src/app.js') assert.ok(html.includes(`<link rel="modulepreload" href="${module}">`), `${module} falta en index.html`);
  }
});
