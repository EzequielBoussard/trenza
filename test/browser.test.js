import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBrowser, launch, serve } from './support/browser.js';
import { activityXml, buildLegacyFile, deviceXml, linkXml, networkXml } from './support/files.js';
import { toPcap } from '../src/pcap/encode.js';

// Lo que depende del DOM se prueba en Chrome o Edge. Sin ninguno instalado se salta, salvo en CI:
// ahí saltarse en silencio dejaría de probar la mitad del sitio sin que nadie lo note.
const executable = findBrowser();
if (!executable && process.env.CI) throw new Error('no hay Chrome ni Edge en CI (CHROME_PATH lo indica a mano)');
const skip = executable ? false : 'no hay Chrome ni Edge (CHROME_PATH lo indica a mano)';

let site;
let browser;
let folder;
let nextDownload;

before(async () => {
  if (skip) return;
  site = await serve(fileURLToPath(new URL('..', import.meta.url)));
  browser = await launch(executable);
  folder = mkdtempSync(join(tmpdir(), 'trenza-archivos-'));
  nextDownload = await browser.downloads(folder);
}, { timeout: 60000 });

after(async () => {
  if (skip) return;
  await browser?.close();
  site?.close();
  if (folder) rmSync(folder, { recursive: true, force: true });
});

// Una pestaña que se presenta como teléfono: medidas de móvil y dedos en vez de mouse.
async function phone(width, height) {
  const tab = await browser.tab({ width, height });
  await tab.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
  await tab.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  return tab;
}

function saveFile(name, bytes) {
  const path = join(folder, name);
  writeFileSync(path, bytes);
  return path;
}

async function openFile(tab, name, bytes) {
  await tab.open(`${site.url}/`);
  await tab.chooseFile('[data-file-input]', saveFile(name, bytes));
  // Si no abre, que la falla diga qué mostró la página.
  await tab.waitFor("document.querySelector('svg.topology .node')").catch(async (error) => {
    throw new Error(`${error.message}; ${await tab.evaluate("location.href + ' | ' + document.querySelector('[role=status]')?.textContent")}`);
  });
}

// El texto de cada celda de una tabla del panel, con el renglón secundario entre paréntesis.
const tableOf = (title) => `(() => {
  const section = [...document.querySelectorAll('.panel section')].find((s) => s.querySelector('h3').textContent === '${title}');
  if (!section) return null;
  return [...section.querySelectorAll('tbody tr')].map((row) => [...row.cells].map((cell) => {
    const sub = cell.querySelector('.table__sub')?.textContent ?? '';
    const copy = cell.cloneNode(true);
    for (const node of copy.querySelectorAll('.table__sub, .visually-hidden')) node.remove();
    const main = copy.textContent;
    return sub ? main + ' (' + sub + ')' : main;
  }));
})()`;

// Los datos de la primera sección del panel: { Model: 'PC-PT', Connections: '1' }.
const FACTS = "Object.fromEntries([...document.querySelectorAll('.facts dt')].map((term) => [term.textContent, term.nextSibling.textContent]))";

// Cuántos equipos del diagrama tapa lo que flota encima.
const nodesUnder = (selector) => `(() => {
  const box = document.querySelector('${selector}').getBoundingClientRect();
  return [...document.querySelectorAll('svg.topology .node')].map((node) => node.getBoundingClientRect())
    .filter((b) => b.left < box.right && b.right > box.left && b.top < box.bottom && b.bottom > box.top).length;
})()`;

const BANNER = `banner motd ${String.fromCharCode(3)}Solo personal autorizado. Toda conexión queda registrada y se revisa cada semana.${String.fromCharCode(3)}`;

const LAB = networkXml([
  deviceXml({
    id: 'save-ref-id:1', name: 'S1', type: 'Switch', model: '2960-24TT', x: 300, y: 200,
    config: [
      'hostname S1', BANNER, 'vlan 10', ' name Ventas', 'vlan 40', ' name Voz', '!',
      'interface FastEthernet0/1', ' switchport access vlan 10', ' switchport voice vlan 40', '!',
      'interface GigabitEthernet0/1', ' switchport trunk native vlan 99', ' switchport mode trunk', '!',
    ],
  }),
  deviceXml({
    id: 'save-ref-id:2', name: 'R1', type: 'Router', model: 'ISR4331', x: 300, y: 60,
    config: [
      'hostname R1', 'interface GigabitEthernet0/0/0', ' ip address 192.0.2.1 255.255.255.0', ' ip ospf 1 area 0', '!',
      'router ospf 1', ' router-id 1.1.1.1', '!',
      'ip access-list standard ADMIN', ' permit 192.0.2.0 0.0.0.255', '!',
      'line vty 0 4', ' access-class ADMIN in', '!',
    ],
  }),
  deviceXml({ id: 'save-ref-id:3', name: 'PC1', type: 'Pc', model: 'PC-PT', x: 150, y: 340, ports: [{ ip: '192.0.2.10', mask: '255.255.255.0', mac: '0001.6343.A2B1' }] }),
], [
  linkXml('save-ref-id:2', 'GigabitEthernet0/0/0', 'save-ref-id:1', 'GigabitEthernet0/1'),
  linkXml('save-ref-id:1', 'FastEthernet0/1', 'save-ref-id:3', 'FastEthernet0'),
]);

// Como lo exporta Word, con lo que no tiene que llegar a la página.
const INSTRUCTIONS = `<html><head><title>Configurar VLAN y OSPF</title><style>p { color: red }</style></head>
<body lang=ES-UY><p class=MsoTitle>Configurar VLAN y OSPF</p>
<h1>Tabla de direcciones</h1>
<table><tr><td><p class=TableHeading>Equipo</p></td><td><p class=TableHeading>Dirección</p></td></tr>
<tr><td rowspan=2><p>R1</p></td><td><p>192.0.2.1</p></td></tr><tr><td><p>192.0.2.2</p></td></tr></table>
<p class=ConfigWindow>Open configuration window</p>
<p class=Bulletlevel1><span style='font-family:Symbol'>·<span>&nbsp;&nbsp;&nbsp;</span></span>Crear la VLAN 10.</p>
<p class=Bulletlevel1><span style='font-family:Symbol'>·<span>&nbsp;&nbsp;&nbsp;</span></span>Asignar el puerto de PC1.</p>
<p class=CMD>S1(config)# vlan 10</p><p class=CMD>S1(config-vlan)# name Ventas</p>
<script>window.injected = 1</script><img src=x onerror="window.injected = 2">
<p style="color:red" onclick="window.injected = 3">Ver <a href="javascript:window.injected = 4">la guía</a>.</p>
</body></html>`;

test('la red de ejemplo abre en /demo sin errores ni bloqueos de la política', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  await tab.open(`${site.url}/demo`);
  await tab.waitFor("document.querySelectorAll('svg.topology .node').length === 71");

  assert.equal(await tab.evaluate("document.querySelector('[role=status]').textContent"), '71 devices and 68 connections');
  assert.equal(await tab.evaluate("new URL(document.querySelector('link[rel=canonical]').href).pathname"), '/demo');
  // La red de ejemplo tiene 2 errores de verdad; las 2 tablets con una 169.254 andan por Wi-Fi.
  assert.deepEqual(await tab.evaluate("[...document.querySelectorAll('.review__item')].map((item) => item.textContent.split(' ')[0])"),
    ['IoT20', 'IoT022']);
  // El aviso y su arreglo van en renglones distintos, pero el lector los arma en un solo texto.
  assert.equal(await tab.evaluate("[...document.querySelectorAll('.review__fix')].every((fix) => /\\s$/.test(fix.previousSibling.textContent))"), true);
  assert.equal(await tab.evaluate("document.querySelectorAll('.node .node__flag').length"), 3, 'IoT20, IoT21 e IoT022 llevan la marca');
  assert.ok(await tab.evaluate("document.querySelector('.panel').textContent.includes('Example network from a 2021 course, unedited. The warnings')"));
  assert.equal(await tab.evaluate("document.querySelectorAll('.review__item .review__fix').length"), 2);
  await tab.evaluate("document.querySelector('.review__show').click()");
  assert.deepEqual(await tab.evaluate("[...document.querySelectorAll('.node.is-path')].map((node) => node.getAttribute('aria-label').split(',')[0]).sort()"),
    ['IoT20', 'IoT21'], 'ver en el diagrama deja a la vista los 2 equipos con la dirección repetida');
  await tab.waitFor("document.querySelector('.rail [role=status]').textContent === 'On the diagram: IoT20 and IoT21'");
  // Escape borra la marca, lo dice y deja el foco en el mismo botón aunque el panel se rehaga.
  await tab.evaluate("(() => { const show = document.querySelector('.review__show'); show.focus(); show.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); })()");
  await tab.waitFor("document.querySelector('.rail [role=status]').textContent === 'The diagram shows every device again'");
  assert.equal(await tab.evaluate("document.querySelectorAll('.node.is-path').length"), 0);
  assert.equal(await tab.evaluate("document.activeElement === document.querySelector('.review__show')"), true);

  // En el archivo real: una tablet dice qué es cada puerto, y un switch sin configurar no lista sus MAC.
  const pick = async (name) => {
    await tab.evaluate(`[...document.querySelectorAll('.rail button')].find((b) => b.textContent.startsWith('${name}')).click()`);
    await tab.waitFor(`document.querySelector('.panel-head__title')?.textContent === '${name}'`);
  };
  await pick('Pos Inalambrico');
  assert.deepEqual((await tab.evaluate(tableOf('Interfaces'))).map(([port, , state]) => `${port.split(' ')[0]} ${state}`),
    ['Wi-Fi Up', '3G/4G Up', 'Bluetooth Down']);
  assert.equal((await tab.evaluate(FACTS))['Wi-Fi network'], 'Super Uruguayo WiFi', 'no tiene cables: es lo que la une a la red');
  await pick('Switch 1 Camaras IP');
  assert.equal(await tab.evaluate(tableOf('Interfaces')), null);
  const cabled = await tab.evaluate("[...document.querySelectorAll('.connections__port')].map((port) => port.textContent)");
  assert.equal(cabled.length, 22);
  assert.deepEqual(cabled.slice(0, 3), ['FastEthernet0/1', 'FastEthernet0/2', 'FastEthernet0/3']);
  // Lo que lee un lector de pantalla: puerto, vecino, su puerto y el cable, cada uno separado.
  const spoken = await tab.evaluate(`(() => {
    const item = document.querySelector('.connections__item').cloneNode(true);
    item.querySelector('[aria-hidden]').remove();
    return item.textContent;
  })()`);
  assert.match(spoken, /^FastEthernet0\/1\u00a0connected to\u00a0.+,\u00a0.+,\u00a0[\d.]+\u00a0m cable$/);

  // El diagrama es una sola parada: las flechas van de equipo en equipo y Enter elige.
  const keys = await tab.evaluate(`(() => {
    const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    const first = document.querySelector('svg.topology .node[tabindex="0"]');
    first.focus();
    press('ArrowRight');
    const next = document.activeElement;
    press('Enter');
    return [next !== first && next.matches('.node'), document.querySelector('.panel-head__title').textContent === next.getAttribute('aria-label').split(',')[0]];
  })()`);
  assert.deepEqual(keys, [true, true]);
  // El foco se ve también sobre el equipo elegido: el halo cambia al recibirlo.
  const halo = await tab.evaluate(`(() => {
    const node = document.activeElement;
    const stroke = () => getComputedStyle(node.querySelector('.node__halo')).stroke;
    const focused = stroke();
    node.blur();
    return [node.matches('.is-selected'), focused !== stroke()];
  })()`);
  assert.deepEqual(halo, [true, true]);

  // Un aviso marcado no pasa al archivo siguiente: ahí Escape no tiene nada que decir.
  await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), document.querySelector('.review__show').click()");
  await tab.chooseFile('[data-file-input]', saveFile('red.pkt', buildLegacyFile(LAB)));
  await tab.waitFor("document.querySelector('[data-file-name]').textContent === 'red.pkt' && document.querySelector('svg.topology .node')");
  await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await new Promise((resolve) => setTimeout(resolve, 800));
  assert.equal(await tab.evaluate("document.querySelector('.rail [role=status]').textContent"), '');
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('en /demo las letras del diagrama se piden sin esperar al archivo', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  // El .pkt llega 1 s tarde, como en una red lenta.
  tab.connection.handlers.push(({ method, params, sessionId }) => {
    if (method !== 'Fetch.requestPaused' || sessionId !== tab.sessionId) return;
    setTimeout(() => tab.send('Fetch.continueRequest', { requestId: params.requestId }), 1000);
  });
  await tab.send('Fetch.enable', { patterns: [{ urlPattern: '*red-supermercado.pkt' }] });
  await tab.open(`${site.url}/demo`);
  await tab.waitFor("document.querySelectorAll('svg.topology .node').length === 71");
  const [font, file] = await tab.evaluate("['condensed-500', 'red-supermercado.pkt'].map((name) => performance.getEntriesByType('resource').find((entry) => entry.name.includes(name)).toJSON())");
  assert.ok(font.startTime < file.responseEnd, `la tipografía se pidió a ${Math.round(font.startTime)} ms y el archivo llegó a ${Math.round(file.responseEnd)}`);
  await tab.close();
});

test('plegar el panel de detalles agranda el diagrama, y "Show details" lo vuelve a abrir', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab({ width: 1366, height: 700 });
  await tab.open(`${site.url}/demo`);
  await tab.waitFor("document.querySelectorAll('svg.topology .node').length === 71");
  // Lo que mide en pantalla el nombre de un equipo.
  const nameSize = `(() => {
    const svg = document.querySelector('svg.topology');
    const box = svg.getBoundingClientRect();
    const scale = Math.min(box.width / svg.viewBox.baseVal.width, box.height / svg.viewBox.baseVal.height);
    return parseFloat(getComputedStyle(svg.querySelector('.node text')).fontSize) * scale;
  })()`;
  const before = await tab.evaluate(nameSize);

  await tab.evaluate("(() => { const button = document.querySelector('[data-control=panel]'); button.focus(); button.click(); })()");
  await tab.waitFor(`${nameSize} > ${before * 1.3}`);
  assert.deepEqual(await tab.evaluate(`(() => {
    const button = document.querySelector('[data-control=panel]');
    return [getComputedStyle(document.querySelector('.panel')).display, button.getAttribute('aria-expanded'), document.activeElement === button, localStorage.getItem('trenza.wide')];
  })()`), ['none', 'false', true, '1'], 'el reparto nuevo rehace el botón: el foco tiene que seguir en él');

  // Con el panel plegado, elegir un equipo ofrece sus detalles en la franja de los controles.
  await tab.evaluate("[...document.querySelectorAll('.rail button')].find((b) => b.textContent.startsWith('Router Principal')).click()");
  await tab.waitFor("getComputedStyle(document.querySelector('[data-peek]')).display === 'block'");
  assert.equal(await tab.evaluate(nodesUnder('[data-peek]')), 0, '"Ver detalles" tapa equipos');
  await tab.evaluate("document.querySelector('[data-peek]').click()");
  assert.deepEqual(await tab.evaluate(`(() => [
    getComputedStyle(document.querySelector('.panel')).display,
    document.querySelector('[data-control=panel]').getAttribute('aria-expanded'),
    document.activeElement.textContent,
    localStorage.getItem('trenza.wide'),
  ])()`), ['block', 'true', 'Router Principal', null]);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('al abrir ningún equipo queda bajo los controles, y apilado el diagrama mide lo que ocupa la red', { skip, timeout: 60000 }, async () => {
  for (const [width, height, touch] of [[1366, 768, false], [390, 844, true], [844, 390, true]]) {
    const tab = touch ? await phone(width, height) : await browser.tab({ width, height });
    await tab.open(`${site.url}/demo`);
    await tab.waitFor("document.querySelectorAll('svg.topology .node').length === 71");
    const { under, filled, gap, drawn, measured } = await tab.evaluate(`(async () => {
      const stage = document.querySelector('.stage').getBoundingClientRect();
      const boxes = [...document.querySelectorAll('svg.topology .node')].map((node) => node.getBoundingClientRect());
      // Lo que mide el nombre grande dibujado contra lo que contó el reparto.
      const { labelMeasurer } = await import('/src/view/graph.js');
      const hub = document.querySelector('.node--hub .node__label');
      return {
        under: ${nodesUnder('.zoom')},
        filled: (Math.max(...boxes.map((b) => b.bottom)) - Math.min(...boxes.map((b) => b.top))) / stage.height,
        gap: Math.round(document.querySelector('.legend-slot').getBoundingClientRect().top - stage.bottom),
        drawn: hub.getComputedTextLength(),
        measured: labelMeasurer({ hubs: true }).hubWidth(hub.textContent),
      };
    })()`);
    assert.equal(under, 0, `${width}x${height}: ${under} equipos bajo los controles`);
    assert.equal(gap, 0, `${width}x${height}: la leyenda no va pegada debajo del diagrama`);
    assert.ok(Math.abs(drawn - measured) < 1, `el nombre grande mide ${drawn} y el reparto contó ${measured}`);
    if (touch) {
      assert.ok(filled > 0.65, `${width}x${height}: la red ocupa el ${Math.round(filled * 100)} % del alto`);
      // Con un equipo elegido, "Ver detalles" aparece sólo si el panel no asoma debajo, y sin tapar equipos.
      await tab.evaluate("location.hash = '#Switch%202%20Camaras%20IP'");
      await tab.waitFor(`document.querySelector('.panel-head__title')?.textContent === 'Switch 2 Camaras IP'
        && getComputedStyle(document.querySelector('[data-peek]')).display === '${height > width ? 'none' : 'block'}'`);
      if (width > height) assert.equal(await tab.evaluate(nodesUnder('[data-peek]')), 0, `${width}x${height}: "Ver detalles" tapa equipos`);
    }
    assert.deepEqual(tab.problems, []);
    await tab.close();
  }
});

// Un contenedor que escucha clics pasa a ser "clickable" para el lector, y NVDA lo anuncia.
test('cada equipo de la lista y del diagrama escucha su propio clic', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab({ width: 1366, height: 768 });
  await tab.open(`${site.url}/demo`);
  await tab.waitFor("document.querySelectorAll('svg.topology .node').length === 71");
  const clicksOn = async (selector) => {
    const { result } = await tab.send('Runtime.evaluate', { expression: `document.querySelector('${selector}')` });
    const { listeners } = await tab.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
    return listeners.map((listener) => listener.type).filter((type) => /click|mouse|pointer/.test(type));
  };
  assert.deepEqual(await clicksOn('.device-list'), []);
  assert.deepEqual(await clicksOn('.topology__nodes'), []);

  // Un clic sobre el dibujo de un equipo, o sobre su ficha, lo sigue eligiendo.
  await tab.evaluate("document.querySelector('svg.topology .node[data-id] .node__disc').dispatchEvent(new MouseEvent('click', { bubbles: true }))");
  await tab.waitFor("document.querySelector('.panel-head__title')?.textContent === document.querySelector('svg.topology .node').getAttribute('aria-label').split(',')[0]");
  await tab.evaluate("[...document.querySelectorAll('.device-chip')].find((b) => b.textContent.startsWith('PC16')).click()");
  await tab.waitFor("document.querySelector('.panel-head__title')?.textContent === 'PC16'");
  assert.equal(await tab.evaluate("document.querySelector('.rail__expand').getAttribute('aria-label')"), 'List of devices');
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('la tabla de paquetes entra en una notebook sin desplazarse de costado', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab({ width: 1366, height: 700 });
  await tab.open(`${site.url}/`);
  await tab.evaluate("document.querySelector('[data-example=capture]').click()");
  await tab.waitFor("document.querySelectorAll('.packet-row').length === 30");
  const [scroll, client, cut, title] = await tab.evaluate(`(() => {
    const box = document.querySelector('.packet-scroller');
    const detail = document.querySelectorAll('.packet-row')[4].lastElementChild;
    return [box.scrollWidth, box.clientWidth, detail.scrollWidth > detail.clientWidth, detail.title];
  })()`);
  assert.equal(scroll, client, 'la tabla es más ancha que su recuadro');
  assert.ok(cut, 'el detalle largo se corta con puntos');
  assert.match(title, /192\.0\.2\.23$/, 'cortado, el detalle entero queda en el título');
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('donde la tabla de paquetes no entra, el detalle se lee entero debajo de su fila', { skip, timeout: 60000 }, async () => {
  const few = ['#', 'Source', 'Destination', 'Protocol'];
  const most = ['#', 'Time', 'Source', 'Destination', 'Protocol', 'Bytes'];
  for (const [width, height, touch, columns] of [[390, 844, true, few], [360, 800, true, few], [667, 375, true, most], [1280, 720, false, most]]) {
    const tab = touch ? await phone(width, height) : await browser.tab({ width, height });
    await tab.open(`${site.url}/?src=/showcase/captura-ejemplo.pcap`);
    await tab.waitFor("document.querySelectorAll('.packet-row').length === 30");
    const seen = await tab.evaluate(`(() => {
      const box = document.querySelector('.packet-scroller');
      const shown = (cell) => cell.getClientRects().length > 0;
      const textOf = (node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getClientRects(); };
      const heads = [...document.querySelectorAll('[role=grid] th')];
      const wrong = [];
      for (const row of document.querySelectorAll('.packet-row')) {
        const detail = row.lastElementChild;
        const own = detail.getBoundingClientRect();
        const say = (what) => wrong.push(row.dataset.index + ': ' + what);
        if (own.top < row.cells[2].getBoundingClientRect().bottom - 0.5) say('el detalle no va debajo');
        if (own.right > box.getBoundingClientRect().right || detail.scrollWidth > detail.clientWidth || detail.scrollHeight > detail.clientHeight + 1) say('el detalle se corta');
        for (const cell of [...row.cells].slice(0, -1).filter(shown)) {
          const [text, ...more] = textOf(cell);
          const head = textOf(heads[cell.cellIndex].querySelector('button').firstChild)[0];
          if (more.length > 0) say(cell.textContent + ' sigue en otro renglón');
          if (Math.abs(text.left - head.left) > 1) say(cell.textContent + ' no queda debajo de su encabezado');
        }
        // Safari deja de ver una tabla si sus filas se dibujan de otra forma: cada parte dice qué es.
        if (row.getAttribute('role') !== 'row' || [...row.cells].some((cell) => cell.getAttribute('role') !== 'gridcell')) say('faltan los roles');
      }
      document.querySelector('.packet-row').focus();
      const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      press('ArrowUp');
      const walked = [document.activeElement.textContent];
      for (let step = 0; step < heads.length; step++) {
        press('ArrowRight');
        if (walked.at(-1) !== document.activeElement.textContent) walked.push(document.activeElement.textContent);
      }
      return { overflow: box.scrollWidth - box.clientWidth, wrong, walked };
    })()`);
    assert.deepEqual(seen, { overflow: 0, wrong: [], walked: columns }, `${width}x${height}`);
    assert.deepEqual(tab.problems, []);
    await tab.close();
  }
});

test('con direcciones IPv6 y más de 9999 paquetes el detalle se sigue leyendo, y las columnas coinciden', { skip, timeout: 60000 }, async () => {
  const frame = (type, rest = '') => Uint8Array.from(Buffer.from(`020000000001020000000002${type}${rest}`, 'hex'));
  const ipv6 = frame('86dd', '6000000000003b40' + '20010db885a3111122223a2e03707334' + '20010db8ffff11112222ff00a0428329');
  const packets = Array.from({ length: 10001 }, (_, n) => {
    const bytes = n < 9999 ? frame('88b5') : ipv6;
    return { bytes, originalLength: bytes.length, linkType: 1, timestamp: n / 1000 };
  });
  const file = saveFile('muchos.pcap', Buffer.from(await toPcap(packets).blob.arrayBuffer()));

  for (const [width, height, touch, stacked] of [[390, 844, true, true], [1366, 768, false, true], [1920, 1080, false, false]]) {
    const tab = touch ? await phone(width, height) : await browser.tab({ width, height });
    await tab.open(`${site.url}/`);
    await tab.chooseFile('[data-file-input]', file);
    await tab.waitFor("document.querySelectorAll('.packet-row').length > 0");
    // Del último al primero: los números pasan de 5 cifras a 4.
    await tab.evaluate("document.querySelector('.sortable').click(), document.querySelector('.sortable').click(), true");
    const seen = await tab.evaluate(`(() => {
      const box = document.querySelector('.packet-scroller');
      const leftOf = (node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect().left; };
      const head = leftOf(document.querySelectorAll('.sortable')[2].firstChild);
      const rows = [...document.querySelectorAll('.packet-row')].slice(0, 5);
      const [last] = rows;
      return {
        numbers: rows.map((row) => row.cells[0].textContent).join(' '),
        overflow: box.scrollWidth - box.clientWidth,
        stacked: last.lastElementChild.getBoundingClientRect().top >= last.cells[2].getBoundingClientRect().bottom,
        shifted: rows.filter((row) => Math.abs(leftOf(row.cells[2]) - head) > 1).map((row) => row.dataset.index),
      };
    })()`);
    assert.deepEqual(seen, { numbers: '10001 10000 9999 9998 9997', overflow: 0, stacked, shifted: [] }, `${width}x${height}`);
    assert.deepEqual(tab.problems, []);
    await tab.close();
  }
});

test('la fila a la que llevan las flechas se ve entera, con su anillo de foco', { skip, timeout: 60000 }, async () => {
  // De a una: en una pestaña que quedó atrás el foco no se dibuja.
  for (const openTab of [() => browser.tab({ width: 1366, height: 700 }), () => phone(390, 844)]) {
    const tab = await openTab();
    await tab.open(`${site.url}/?src=/showcase/captura-ejemplo.pcap`);
    await tab.waitFor("document.querySelectorAll('.packet-row').length === 30");
    const hidden = await tab.evaluate(`(() => {
      const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      const box = document.querySelector('.packet-scroller').getBoundingClientRect();
      const hidden = [];
      const look = () => {
        const row = document.activeElement;
        const own = row.getBoundingClientRect();
        const style = getComputedStyle(row);
        const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        if (own.top - ring < document.querySelector('[role=grid] th').getBoundingClientRect().bottom - 1) hidden.push(row.dataset.index + ' arriba');
        if (own.bottom + ring > box.bottom + 1) hidden.push(row.dataset.index + ' abajo');
        if (own.left - ring < box.left) hidden.push(row.dataset.index + ' a los costados');
      };
      document.querySelector('.packet-row').focus();
      for (const key of ['ArrowDown', 'ArrowUp']) {
        for (let step = 0; step < 29; step++) {
          press(key);
          look();
        }
      }
      return hidden;
    })()`);
    assert.deepEqual(hidden, []);
    assert.deepEqual(tab.problems, []);
    await tab.close();
  }
});

test('la tabla de paquetes dibuja las filas a medida que hacen falta', { skip, timeout: 60000 }, async () => {
  const packets = Array.from({ length: 2000 }, (_, n) => ({ bytes: new Uint8Array(60), originalLength: 60, linkType: 1, timestamp: n / 1000 }));
  const tab = await browser.tab({ width: 1366, height: 768 });
  await tab.open(`${site.url}/`);
  await tab.chooseFile('[data-file-input]', saveFile('dosmil.pcap', Buffer.from(await toPcap(packets).blob.arrayBuffer())));
  const rows = "document.querySelectorAll('.packet-row').length";
  const box = "document.querySelector('.packet-scroller')";
  const scrolls = `${box}.scrollHeight > ${box}.clientHeight`;
  const redraw = "document.querySelector('.sortable').click(), true";
  await tab.waitFor(`${rows} > 0`);
  // Se rehacen con cada tecla del filtro: de entrada, pocas.
  assert.equal(await tab.evaluate(rows), 100);
  await tab.evaluate(`${box}.scrollTop = 1e6`);
  await tab.waitFor(`${rows} === 400`);

  // Si no llenan la ventana no hay barra que pida las que siguen.
  await tab.evaluate(redraw);
  await tab.send('Emulation.setDeviceMetricsOverride', { width: 1366, height: 5000, deviceScaleFactor: 1, mobile: false });
  await tab.waitFor(scrolls);
  assert.equal(await tab.evaluate(`${redraw} && ${scrolls}`), true);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('en un teléfono el buscador y la ayuda de la captura no van pegados a los bordes, y el nombre del archivo se ve entero', { skip, timeout: 60000 }, async () => {
  const tab = await phone(390, 844);
  await tab.open(`${site.url}/?src=/showcase/captura-ejemplo.pcap`);
  await tab.waitFor("document.querySelectorAll('.packet-row').length === 30");
  const { left, right, under, cut } = await tab.evaluate(`(() => {
    const search = document.querySelector('.rail__search').getBoundingClientRect();
    const hint = document.querySelector('.rail__hint').firstChild;
    const range = document.createRange();
    range.selectNodeContents(hint);
    const file = document.querySelector('[data-file-name]');
    return {
      left: search.left,
      right: innerWidth - search.right,
      under: document.querySelector('.stage').getBoundingClientRect().top - range.getBoundingClientRect().bottom,
      cut: file.scrollHeight - file.clientHeight,
    };
  })()`);
  assert.equal(right, left, 'el buscador deja el mismo margen de los 2 lados');
  assert.ok(under >= 8, `la ayuda termina a ${under} px de la tabla`);
  assert.ok(cut <= 0, `al nombre del archivo le faltan ${cut} px de alto`);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('los equipos sin cables van a una bandeja aparte, sin que una etiqueta de la red la pise', { skip, timeout: 60000 }, async () => {
  const pc = (n, x, y) => deviceXml({ id: `save-ref-id:${n}`, name: `PC${n}`, type: 'Pc', model: 'PC-PT', x, y, ports: [{ ip: `192.0.2.${n}`, mask: '255.255.255.0' }] });
  const network = networkXml([
    deviceXml({ id: 'save-ref-id:9', name: 'S1', type: 'Switch', model: '2960-24TT', x: 300, y: 100 }),
    pc(1, 250, 1100), pc(2, 350, 1100),
    deviceXml({ id: 'save-ref-id:7', name: 'R7', type: 'Router', model: '2911', x: 300, y: 3400 }),
  ], [linkXml('save-ref-id:9', 'Fa0/1', 'save-ref-id:1', 'FastEthernet0'), linkXml('save-ref-id:9', 'Fa0/2', 'save-ref-id:2', 'FastEthernet0')]);
  const tab = await browser.tab({ width: 1366, height: 700 });
  await openFile(tab, 'bandeja.pkt', buildLegacyFile(network));
  // Las etiquetas de la red terminan arriba de la línea de la bandeja.
  const below = await tab.evaluate(`(() => {
    const rule = document.querySelector('.tray__rule').getBoundingClientRect().top;
    return [...document.querySelectorAll('.node:not([data-id="save-ref-id:7"]) text')]
      .filter((text) => text.getBoundingClientRect().bottom > rule).map((text) => text.textContent);
  })()`);
  assert.deepEqual(below, []);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

// Como lo guarda Packet Tracer en un servidor (`gateway` en 0.0.0.0 es el grupo de fábrica).
const poolXml = ({ enabled = 1, name, network, gateway, range: [start, end], users, dns }) => `<DHCP_SERVER><ENABLED>${enabled}</ENABLED><POOLS><POOL>`
  + `<NAME>${name}</NAME><NETWORK>${network}</NETWORK><MASK>255.255.255.0</MASK><DEFAULT_ROUTER>${gateway}</DEFAULT_ROUTER>`
  + `<START_IP>${start}</START_IP><END_IP>${end}</END_IP><DNS_SERVER>${dns}</DNS_SERVER><MAX_USERS>${users}</MAX_USERS></POOL></POOLS></DHCP_SERVER>`;

const wifiXml = (name) => `<WIRELESS_COMMON><NETWORK_MODE>7</NETWORK_MODE><SSID>${name}</SSID></WIRELESS_COMMON>`;

test('un equipo sin IOS muestra IPv6, puertas de enlace, Wi-Fi y DHCP, y un router hogareño su red interna', { skip, timeout: 60000 }, async () => {
  const home = { name: 'linksysPool', network: '192.168.0.0', gateway: '192.168.0.1', range: ['192.168.0.100', '192.168.0.149'], users: 50, dns: '0.0.0.0' };
  const factory = { name: 'serverPool', network: '1.0.0.0', gateway: '0.0.0.0', range: ['1.0.0.0', '255.255.255.255'], users: 0, dns: '0.0.0.0' };
  const server = [factory, { ...factory, name: 'Ventas', network: '192.168.10.0', gateway: '192.168.10.1', dns: '192.0.2.53', range: ['192.168.10.2', '255.255.255.255'] },
    { ...home, enabled: 0, name: 'Apagado' }];
  const network = networkXml([
    deviceXml({
      id: 'save-ref-id:1', name: 'Casa', type: 'WirelessRouter', model: 'Linksys-WRT300N', x: 300, y: 60,
      ports: [{ type: 'eCopperEthernet', mac: '0001.6343.A201' }, { type: 'eAccessPointWirelessN', mac: '0001.6343.A202' }],
      engine: `<LAN_IP_ADDRESS>192.168.0.1</LAN_IP_ADDRESS><LAN_SUBNET_MASK>255.255.255.0</LAN_SUBNET_MASK>${poolXml(home)}`
        + `<WIRELESS_SERVERS>${['Familia', 'Visitas', 'Familia'].map((name) => `<WIRELESS_SERVER>${wifiXml(name)}</WIRELESS_SERVER>`).join('')}</WIRELESS_SERVERS>`,
    }),
    deviceXml({
      id: 'save-ref-id:2', name: 'PC1', type: 'Pc', model: 'PC-PT', x: 150, y: 340, ports: [{
        type: 'eCopperFastEthernet', ip: '192.168.0.100', mask: '255.255.255.0',
        xml: '<PORT_GATEWAY>192.168.0.1</PORT_GATEWAY><PORT_DHCP_ENABLE>true</PORT_DHCP_ENABLE><IPV6_PORT_GATEWAY>FE80::1</IPV6_PORT_GATEWAY>'
          + '<IPV6_ADDRESSES><IPV6_ADDRESS><ADDRESS>2001:DB8:1::10</ADDRESS><PREFIX>64</PREFIX><TYPE>0</TYPE></IPV6_ADDRESS></IPV6_ADDRESSES>',
      }],
      // Toda computadora trae el nombre de fábrica, tenga o no placa Wi-Fi.
      engine: `<WIRELESS_CLIENT>${wifiXml('Default')}</WIRELESS_CLIENT>`,
    }),
    // Sin respuesta del DHCP, y con una IPv4 en el campo de la puerta de enlace IPv6, como las tablets.
    deviceXml({
      id: 'save-ref-id:3', name: 'Tablet', type: 'TabletPC', model: 'TabletPC-PT', x: 450, y: 340,
      engine: `<WIRELESS_CLIENT>${wifiXml('Familia')}</WIRELESS_CLIENT>`,
      ports: [
        { type: 'eHostWirelessN', mac: '0001.6343.A203', xml: '<PORT_DHCP_ENABLE>true</PORT_DHCP_ENABLE><IPV6_PORT_GATEWAY>172.16.1.1</IPV6_PORT_GATEWAY>' },
        // Apagado no pide dirección, aunque esté configurado para eso.
        { type: 'eBluetooth', mac: '0001.6343.A204', xml: '<POWER>false</POWER><PORT_DHCP_ENABLE>true</PORT_DHCP_ENABLE>' },
        // Las interfaces de un controlador de Wi-Fi son las únicas con nombre propio.
        { type: 'eWlcInterface', mac: '0001.6343.A205', ip: '10.0.0.2', mask: '255.0.0.0', xml: '<NAME>management</NAME>' },
      ],
    }),
    deviceXml({
      id: 'save-ref-id:4', name: 'Servidor', type: 'Server', model: 'Server-PT', x: 600, y: 60,
      engine: `<DHCP_SERVERS><ASSOCIATED_PORTS>${server.map((pool) => `<ASSOCIATED_PORT>${poolXml(pool)}</ASSOCIATED_PORT>`).join('')}</ASSOCIATED_PORTS></DHCP_SERVERS>`,
    }),
  ], [linkXml('save-ref-id:1', 'Ethernet 1', 'save-ref-id:2', 'FastEthernet0')]);
  const tab = await browser.tab({ width: 1366, height: 768 });
  await openFile(tab, 'casa.pkt', buildLegacyFile(network));
  const pick = async (name) => {
    await tab.evaluate(`[...document.querySelectorAll('.device-chip')].find((chip) => chip.textContent.startsWith('${name}')).click()`);
    await tab.waitFor(`document.querySelector('.panel-head__title')?.textContent === '${name}'`);
  };

  await pick('PC1');
  assert.deepEqual(await tab.evaluate(tableOf('Interfaces')), [
    ['FastEthernet', '192.168.0.100 (255.255.255.0 · DHCP)', 'Up'], ['FastEthernet', '2001:DB8:1::10/64', 'Up'],
  ]);
  const wired = await tab.evaluate(FACTS);
  assert.deepEqual([wired.Gateway, wired['Wi-Fi network']], ['192.168.0.1, FE80::1', undefined]);
  assert.equal(await tab.evaluate(tableOf('DHCP')), null);

  await pick('Tablet');
  assert.deepEqual(await tab.evaluate(tableOf('Interfaces')), [
    ['Wi-Fi (0001.6343.A203)', 'dhcp', 'Up'], ['Bluetooth (0001.6343.A204)', '-', 'Down'], ['management (0001.6343.A205)', '10.0.0.2 (255.0.0.0)', 'Up'],
  ]);
  const wireless = await tab.evaluate(FACTS);
  assert.deepEqual([wireless.Gateway, wireless['Wi-Fi network']], [undefined, 'Familia']);

  await pick('Casa');
  assert.deepEqual(await tab.evaluate(tableOf('Interfaces')), [
    ['Ethernet (0001.6343.A201)', '-', 'Up'], ['Wi-Fi (0001.6343.A202)', '-', 'Up'], ['LAN', '192.168.0.1 (255.255.255.0)', 'Up'],
  ]);
  assert.equal((await tab.evaluate(FACTS))['Wi-Fi network'], 'Familia, Visitas');
  assert.deepEqual(await tab.evaluate(tableOf('DHCP')), [['linksysPool', '192.168.0.0/24 (192.168.0.100 - 192.168.0.149)', '192.168.0.1']]);

  await pick('Servidor');
  assert.deepEqual(await tab.evaluate(tableOf('DHCP')), [['Ventas', '192.168.10.0/24 (192.168.10.2)', '192.168.10.1 (DNS 192.0.2.53)']]);

  // En el diagrama va la primera dirección que se conoce, y el buscador encuentra también la IPv6.
  assert.deepEqual(await tab.evaluate("[...document.querySelectorAll('svg.topology .node')].map((node) => node.getAttribute('aria-label')).sort()"), [
    'Casa, 192.168.0.1, Router', 'PC1, 192.168.0.100, User device', 'Servidor, Server', 'Tablet, 10.0.0.2, User device',
  ]);
  const found = (text) => tab.evaluate(`(() => {
    const search = document.querySelector('.rail input[type=search]');
    search.value = '${text}';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    return [...document.querySelectorAll('.device-chip')].filter((chip) => chip.offsetParent).map((chip) => chip.textContent.split(/[\\s,]/)[0]);
  })()`);
  assert.deepEqual(await found('2001:db8:1::/64'), ['PC1']);
  assert.deepEqual(await found('familia'), ['Casa', 'Tablet'], 'por el nombre de la red Wi-Fi');
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('un archivo que no abre vuelve a la portada con el aviso', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  await tab.open(`${site.url}/`);
  // Oculta pero presente: si la región apareciera junto con el aviso, el lector no lo diría.
  assert.deepEqual(await tab.evaluate(`(() => {
    const status = getComputedStyle(document.querySelector('[role=status]'));
    return [status.display === 'none', status.visibility, document.querySelector('[role=status]').getBoundingClientRect().height <= 1];
  })()`), [false, 'visible', true]);
  await tab.chooseFile('[data-file-input]', saveFile('foto.pkt', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])));
  await tab.waitFor("document.querySelector('[role=status]').dataset.tone === 'error'");
  assert.equal(await tab.evaluate("document.documentElement.hasAttribute('data-loaded')"), false);
  assert.match(await tab.evaluate("document.querySelector('[role=status]').textContent"), /^foto.pkt: .*Packet Tracer/);
  // El error se tiene que ver: letra de lectura y una franja de otro color que el fondo.
  const [size, band, ground] = await tab.evaluate(`(() => {
    const style = getComputedStyle(document.querySelector('[role=status]'));
    return [parseFloat(style.fontSize), style.backgroundColor, getComputedStyle(document.body).backgroundColor];
  })()`);
  assert.ok(size >= 14, `el aviso mide ${size} px`);
  assert.notEqual(band, ground);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

// Con la red lenta el ejemplo llega cuando ya se eligió otra cosa. `arrive` y `fail` lo hacen llegar.
const HOLD_FETCH = `(() => {
  const real = window.fetch;
  window.fetch = (...request) => new Promise((resolve, reject) => {
    window.arrive = () => real(...request).then(resolve);
    window.fail = () => reject(new TypeError('Failed to fetch'));
  });
})()`;

test('un ejemplo que llega tarde no tapa ni cierra el archivo abierto después, y si se cerró no abre nada', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  const own = saveFile('propio.pkt', buildLegacyFile(LAB));
  const shown = "[document.querySelector('[data-file-name]').textContent, document.querySelectorAll('svg.topology .node').length, location.pathname].join(' ')";
  const askForExample = async () => {
    await tab.open(`${site.url}/`);
    await tab.evaluate(HOLD_FETCH);
    await tab.evaluate("document.querySelector('button[data-example=network]').click()");
  };

  for (const outcome of ['arrive', 'fail']) {
    await askForExample();
    await tab.chooseFile('[data-file-input]', own);
    await tab.waitFor("document.querySelector('[role=status]').dataset.tone === 'ok'");
    const before = await tab.evaluate(shown);
    assert.match(before, /^propio\.pkt \d+ \/$/);
    await tab.evaluate(`window.${outcome}(); new Promise((done) => setTimeout(done, 700))`);
    assert.equal(await tab.evaluate(shown), before, outcome);
  }

  await askForExample();
  await tab.evaluate("document.querySelector('[data-home]').click()");
  await tab.evaluate('window.arrive(); new Promise((done) => setTimeout(done, 700))');
  assert.equal(await tab.evaluate(shown), ' 0 /');
  assert.equal(await tab.evaluate("document.documentElement.hasAttribute('data-loaded')"), false);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('una descarga que falla o se corta a mitad lo dice en el idioma de la interfaz', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab({ storage: { 'trenza.language': 'es' } });
  const status = "document.querySelector('[role=status]').textContent";
  const failed = "document.querySelector('[role=status]').dataset.tone === 'error'";
  await tab.open(`${site.url}/`);
  await tab.evaluate(HOLD_FETCH);
  await tab.evaluate("document.querySelector('button[data-example=network]').click(); window.fail()");
  await tab.waitFor(failed);
  assert.equal(await tab.evaluate(status), 'red-supermercado.pkt: Se cortó la conexión antes de terminar la descarga');

  await tab.send('Page.addScriptToEvaluateOnNewDocument', {
    source: "Response.prototype.arrayBuffer = () => Promise.reject(new TypeError('Failed to fetch'))",
  });
  await tab.open(`${site.url}/?src=/showcase/red-supermercado.pkt`);
  await tab.waitFor(failed);
  assert.equal(await tab.evaluate(status), 'No se pudo abrir el archivo del enlace: Se cortó la conexión antes de terminar la descarga');
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('una carpeta o un archivo que ya no está se avisa: el navegador no lo puede leer', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  await tab.open(`${site.url}/`);
  await tab.evaluate("File.prototype.arrayBuffer = () => Promise.reject(new DOMException('gone', 'NotFoundError'))");
  await tab.chooseFile('[data-file-input]', saveFile('lab.pkt', buildLegacyFile(LAB)));
  await tab.waitFor("document.querySelector('[role=status]').dataset.tone === 'error'");
  assert.match(await tab.evaluate("document.querySelector('[role=status]').textContent"), /^lab\.pkt: The browser could not read the file/);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('el botón del tema cambia lo que se ve, aunque otra pestaña haya guardado otro o no se pueda guardar', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab({ storage: { 'trenza.theme': 'dark' } });
  await tab.open(`${site.url}/`);
  const press = async (expected) => {
    await tab.evaluate("document.querySelector('[data-theme-toggle]').click()");
    await tab.waitFor(`document.documentElement.dataset.theme === '${expected}'`, 3000);
    await tab.waitFor("!document.documentElement.classList.contains('is-revealing')");
  };
  await tab.evaluate("localStorage.setItem('trenza.theme', 'light')");
  await press('light');
  assert.equal(await tab.evaluate("document.querySelector('[data-theme-toggle]').getAttribute('aria-pressed')"), 'true');
  await tab.evaluate("localStorage.removeItem('trenza.theme'); Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError'); } }); true");
  await press('dark');
  await press('light');
  await press('dark');
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('las 4 notas de la portada van en filas parejas a cualquier ancho', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  await tab.open(`${site.url}/`);
  for (const width of [360, 600, 900, 1000, 1100, 1440]) {
    await tab.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    const rows = await tab.evaluate(`(() => {
      const tops = [...document.querySelectorAll('.intro__notes > *')].map((note) => Math.round(note.getBoundingClientRect().top));
      return [...new Set(tops)].map((top) => tops.filter((other) => other === top).length);
    })()`);
    assert.ok(rows.every((count) => count === rows[0]), `a ${width} px las filas tienen ${rows.join(' y ')} notas`);
  }
  await tab.close();
});

test('una actividad muestra sus instrucciones limpias y la configuración de IOS', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  await openFile(tab, 'actividad.pka', buildLegacyFile(activityXml(LAB, INSTRUCTIONS)));

  assert.equal(await tab.evaluate("document.querySelector('.activity__title').textContent"), 'Configurar VLAN y OSPF');
  await tab.evaluate("document.querySelector('.activity__toggle > summary').click()");
  const text = await tab.evaluate(`(() => {
    const content = document.querySelector('.rich-text');
    const attributes = [...content.querySelectorAll('*')].flatMap((node) => [...node.attributes].map((a) => a.name));
    return {
      lang: content.lang,
      headings: [...content.querySelectorAll('h4')].map((h) => h.textContent),
      bullets: [...content.querySelectorAll('li')].map((li) => li.textContent),
      code: content.querySelector('pre').textContent,
      rowspan: content.querySelector('td[rowspan]')?.getAttribute('rowspan'),
      unwanted: content.querySelectorAll('script, img, a, style').length,
      attributes: [...new Set(attributes)].sort(),
      hidden: content.textContent.includes('configuration window'),
      injected: window.injected ?? null,
    };
  })()`);
  assert.deepEqual(text, {
    lang: 'ES-UY',
    headings: ['Tabla de direcciones'],
    bullets: ['Crear la VLAN 10.', 'Asignar el puerto de PC1.'],
    code: 'S1(config)# vlan 10\nS1(config-vlan)# name Ventas',
    rowspan: '2',
    unwanted: 0,
    attributes: ['class', 'rowspan'],
    hidden: false,
    injected: null,
  });

  await tab.evaluate("[...document.querySelectorAll('.rail button')].find((b) => b.textContent.startsWith('S1')).click()");
  await tab.waitFor("document.querySelector('.panel-head__title')?.textContent === 'S1'");
  const vlans = await tab.evaluate(`[...document.querySelectorAll('.panel section')].find((s) => s.querySelector('h3').textContent === 'VLANs').querySelector('table').innerText`);
  assert.match(vlans, /voice ports/i);
  assert.match(vlans, /40\s+,?\s*Voz\s+-\s+Fa0\/1/);
  assert.match(vlans, /Gi0\/1 \(native\)/);
  assert.match(await tab.evaluate("document.querySelector('.panel pre.code-block').textContent"), /banner motd \^CSolo personal/);

  await tab.evaluate("[...document.querySelectorAll('.rail button')].find((b) => b.textContent.startsWith('R1')).click()");
  await tab.waitFor("document.querySelector('.panel-head__title')?.textContent === 'R1'");
  const router = await tab.evaluate("document.querySelector('.panel').innerText");
  assert.match(router, /router-id 1\.1\.1\.1/);
  assert.match(router, /GigabitEthernet0\/0\/0 area 0/);
  assert.match(router, /vty 0 4 in/);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('la tabla de interfaces nombra cada puerto y los cables van por orden de puerto', { skip, timeout: 60000 }, async () => {
  const fast = (mac, extra = {}) => ({ mac, type: 'eCopperFastEthernet', ...extra });
  const network = networkXml([
    deviceXml({
      id: 'save-ref-id:1', name: 'S1', type: 'Switch', model: '2950-24', x: 300, y: 200,
      config: [
        'hostname S1', 'interface FastEthernet0/1', '!', 'interface FastEthernet0/2', ' description Sala 2', ' shutdown', '!',
        'interface FastEthernet0/10', '!', 'interface Vlan1', ' no ip address', ' shutdown', '!',
      ],
      ports: [fast('0001.0000.0001'), fast('0001.0000.0002'), fast('0001.0000.0003')],
    }),
    deviceXml({
      id: 'save-ref-id:2', name: 'PC1', type: 'Pc', model: 'PC-PT', x: 150, y: 340,
      ports: [fast('0001.6343.A2B1', { ip: '192.0.2.10', mask: '255.255.255.0' }), { mac: '000C.8560.58E7', type: 'eBluetooth', power: false }],
    }),
    deviceXml({
      id: 'save-ref-id:3', name: 'PC2', type: 'Laptop', model: 'Laptop-PT', x: 450, y: 340,
      ports: [{ mac: '0001.6343.A2B2', type: 'eHostWirelessN', ip: '192.0.2.11', mask: '255.255.255.0' }, { mac: '0001.6343.A2B3' }],
    }),
  ], [
    linkXml('save-ref-id:1', 'FastEthernet0/10', 'save-ref-id:2', 'FastEthernet0'),
    linkXml('save-ref-id:1', 'FastEthernet0/2', 'save-ref-id:3', 'FastEthernet0'),
  ]);
  const tab = await browser.tab();
  await openFile(tab, 'puertos.pkt', buildLegacyFile(network));
  const pick = async (name) => {
    await tab.evaluate(`[...document.querySelectorAll('.rail button')].find((b) => b.textContent.startsWith('${name}')).click()`);
    await tab.waitFor(`document.querySelector('.panel-head__title')?.textContent === '${name}'`);
  };

  // Un puerto apagado con un cable se avisa aunque no tenga dirección.
  const findings = await tab.evaluate("[...document.querySelectorAll('.review__item')].map((item) => item.textContent)");
  assert.equal(findings.length, 1);
  assert.match(findings[0], /^S1 has FastEthernet0\/2 shut down, but a cable connects it to PC2\./);

  // Del switch, sólo lo que dice algo: ni las MAC de sus puertos ni el Vlan1 apagado de fábrica.
  await pick('S1');
  assert.deepEqual(await tab.evaluate(tableOf('Interfaces')), [['FastEthernet0/2 (Sala 2)', '-', 'Down']]);
  assert.deepEqual(await tab.evaluate("[...document.querySelectorAll('.connections__port')].map((port) => port.textContent)"),
    ['FastEthernet0/2', 'FastEthernet0/10']);

  await pick('PC1');
  // Lo que lee un lector de pantalla: los 2 renglones de la celda, separados.
  assert.equal(await tab.evaluate("document.querySelector('.panel tbody td').textContent"), 'FastEthernet,\u00a00001.6343.A2B1');
  assert.deepEqual(await tab.evaluate(tableOf('Interfaces')), [
    ['FastEthernet (0001.6343.A2B1)', '192.0.2.10 (255.255.255.0)', 'Up'],
    ['Bluetooth (000C.8560.58E7)', '-', 'Down'],
  ]);

  // Sin tipo en el archivo, la MAC sigue siendo el nombre del renglón.
  await pick('PC2');
  assert.deepEqual(await tab.evaluate(tableOf('Interfaces')), [
    ['Wi-Fi (0001.6343.A2B2)', '192.0.2.11 (255.255.255.0)', 'Up'],
    ['0001.6343.A2B3', '-', 'Up'],
  ]);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('cada aviso de la revisión dice qué equipos, puertos y direcciones son', { skip, timeout: 60000 }, async () => {
  const at = (id, name, type, x, config) => deviceXml({ id: `save-ref-id:${id}`, name, type, x, y: id > 2 ? 300 : 100, config });
  const network = networkXml([
    at(1, 'S1', 'Switch', 100, ['interface FastEthernet0/1', ' switchport trunk native vlan 99', ' switchport mode trunk', '!']),
    at(2, 'S2', 'Switch', 300, ['interface FastEthernet0/1', ' switchport mode trunk', '!']),
    at(3, 'R1', 'Router', 100, [
      'interface GigabitEthernet0/0', ' ip address 192.0.2.1 255.255.255.0', ' ip access-group 101 in', '!',
      'ip dhcp pool LAN', ' network 192.0.2.0 255.255.255.0', ' default-router 198.51.100.1', '!',
      'ip route 203.0.113.0 255.255.255.0 198.51.100.9',
    ]),
    at(4, 'R2', 'Router', 300, ['interface GigabitEthernet0/0', ' ip address 198.51.100.2 255.255.255.0', '!']),
    deviceXml({
      id: 'save-ref-id:5', name: 'PC1', type: 'Pc', x: 500, y: 300,
      ports: [{ ip: '192.0.2.9', mask: '255.0.0.0', xml: '<PORT_GATEWAY>192.0.2.1</PORT_GATEWAY>' }],
    }),
  ], [
    linkXml('save-ref-id:1', 'FastEthernet0/1', 'save-ref-id:2', 'FastEthernet0/1'),
    linkXml('save-ref-id:3', 'GigabitEthernet0/0', 'save-ref-id:4', 'GigabitEthernet0/0'),
  ]);
  const tab = await browser.tab();
  await openFile(tab, 'avisos.pkt', buildLegacyFile(network));

  // Lo que sigue al espacio duro es cómo se arregla.
  assert.deepEqual(await tab.evaluate("[...document.querySelectorAll('.review__item')].map((item) => item.textContent.split('\\u00a0')[0])"), [
    'R1 (GigabitEthernet0/0, 192.0.2.1/24) and R2 (GigabitEthernet0/0, 198.51.100.2/24) share a cable but not a network.',
    'S1 (FastEthernet0/1) and S2 (FastEthernet0/1) share a cable but use different VLANs: 99 and 1.',
    'Different masks: 255.0.0.0 on PC1, and 255.255.255.0 on their gateway, R1.',
    'R1 hands out the gateway 198.51.100.1 over DHCP, outside the network 192.0.2.0/24.',
    'R1 has a route to 203.0.113.0/24 through 198.51.100.9, which is in none of its networks.',
    'R1 applies access list 101 on GigabitEthernet0/0, but the list has no rules.',
  ]);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('una tabla o un bloque que se desplaza es una parada del tabulador con nombre', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab({ storage: { 'trenza.panel': JSON.stringify({ width: 280 }) } });
  await openFile(tab, 'red.pkt', buildLegacyFile(LAB));
  await tab.evaluate("[...document.querySelectorAll('.rail button')].find((b) => b.textContent.startsWith('S1')).click()");
  await tab.waitFor("document.querySelector('.panel-head__title')?.textContent === 'S1'");

  const config = await tab.evaluate(`(() => {
    const box = document.querySelector('.panel pre.code-block');
    return [box.tabIndex, box.getAttribute('role'), box.getAttribute('aria-label')];
  })()`);
  assert.deepEqual(config, [0, 'region', 'running-config']);
  assert.equal(await tab.evaluate("[...document.querySelectorAll('.panel .table-scroller')].filter((box) => box.scrollWidth <= box.clientWidth && box.hasAttribute('tabindex')).length"), 0);

  // Los bytes de un paquete también, de a 8 por renglón en el panel angosto.
  await tab.open(`${site.url}/`);
  await tab.evaluate("document.querySelector('[data-example=capture]').click()");
  await tab.waitFor("document.querySelectorAll('.packet-row').length === 30");
  await tab.evaluate("document.querySelectorAll('.packet-row')[3].click()");
  const bytes = await tab.evaluate("(() => { const box = document.querySelector('.panel pre.code-block'); return [box.tabIndex, box.getAttribute('role'), box.getAttribute('aria-label'), box.textContent.split('\\n')[0].length]; })()");
  assert.deepEqual(bytes, [0, 'region', 'Bytes', 39]);
  assert.equal(await tab.evaluate("document.querySelector('.panel-head__kind').textContent"), 'Packet 4 · 0.005740 s · 342 bytes');

  // La rejilla de paquetes es una sola parada, que sigue al clic; a los encabezados se llega con las flechas.
  const grid = await tab.evaluate(`(() => {
    const rows = document.querySelectorAll('.packet-row');
    const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    rows[0].focus();
    press('ArrowUp');
    const up = document.activeElement.textContent;
    press('ArrowRight');
    const right = document.activeElement.textContent;
    press('ArrowDown');
    const stops = document.querySelectorAll('[role=grid] [tabindex="0"], [role=grid] button:not([tabindex="-1"])').length;
    return [stops, up, right, document.activeElement === rows[3]];
  })()`);
  assert.deepEqual(grid, [1, '#', 'Time', true]);

  // Elegir se dice por la región del filtro: TalkBack calla cuando cambia aria-selected.
  await tab.waitFor("document.querySelector('.rail [role=status]').textContent === 'Packet 4 selected'");
  await tab.evaluate("document.querySelectorAll('.packet-row')[5].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))");
  await tab.waitFor("document.querySelector('.rail [role=status]').textContent === '2 packets selected'");
  await tab.close();
});

test('el zoom con la rueda deja quieto lo que está bajo el puntero', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  await openFile(tab, 'red.pkt', buildLegacyFile(LAB));
  const where = "(() => { const r = document.querySelector('.node[data-id=\"save-ref-id:1\"] .node__disc').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, size: r.width }; })()";
  const before = await tab.evaluate(where);

  for (let notch = 0; notch < 3; notch++) await tab.wheel(before.x + 12, before.y + 12, -100);
  await tab.waitFor(`${where}.size > ${before.size * 1.5}`);
  const after = await tab.evaluate(where);
  const grown = after.size / before.size;

  assert.ok(Math.abs(after.x - (before.x + 12 - 12 * grown)) < 1.5, `se corrió a lo ancho: ${after.x}`);
  assert.ok(Math.abs(after.y - (before.y + 12 - 12 * grown)) < 1.5, `se corrió a lo alto: ${after.y}`);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('lo que es del navegador sigue siendo suyo: soltar texto, el botón derecho y las flechas con Alt, Ctrl o Cmd', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  // dispatchEvent devuelve false si alguien frenó el evento.
  const press = `(selector, key, modifier) => {
    const target = document.querySelector(selector);
    target.focus();
    const free = target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, [modifier]: true }));
    return free && document.activeElement === target;
  }`;
  await openFile(tab, 'red.pkt', buildLegacyFile(LAB));
  assert.deepEqual(await tab.evaluate(`(() => {
    const press = ${press};
    const data = new DataTransfer();
    data.setData('text/plain', 'PC1');
    const drop = new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true });
    return [
      document.querySelector('.rail__search').dispatchEvent(drop),
      press('.node[tabindex="0"]', 'ArrowRight', 'altKey'),
      press('.device-chip[tabindex="0"]', 'End', 'ctrlKey'),
      press('[data-panel-grip]', 'ArrowLeft', 'altKey'),
    ];
  })()`), [true, true, true, true]);

  const empty = await tab.evaluate(`(() => {
    const box = document.querySelector('.topology-viewport').getBoundingClientRect();
    for (let y = box.top + 90; y < box.bottom; y += 15) {
      for (let x = box.left + 15; x < box.right; x += 15) {
        if (!document.elementFromPoint(x, y).closest('.node, .link, .zoom')) return { x, y };
      }
    }
  })()`);
  const mouse = (type, button, buttons, shift = 0) => tab.send('Input.dispatchMouseEvent',
    { type, x: empty.x + shift, y: empty.y + shift, button, buttons, clickCount: 1 });
  const chosen = "document.querySelector('.node.is-selected')?.dataset.id ?? null";
  const view = "getComputedStyle(document.querySelector('svg.topology')).transform";

  await tab.evaluate("document.querySelector('.device-chip').click()");
  const selected = await tab.evaluate(chosen);
  await mouse('mousePressed', 'right', 2);
  await mouse('mouseReleased', 'right', 0);
  assert.equal(await tab.evaluate(chosen), selected, 'el botón derecho no suelta el equipo elegido');

  // Un menú del sistema se puede tragar el aviso de que se soltó el botón.
  const before = await tab.evaluate(view);
  await mouse('mousePressed', 'left', 1);
  await mouse('mouseMoved', 'none', 0, 40);
  assert.equal(await tab.evaluate(view), before, 'sin botón apretado el diagrama no se mueve');
  await mouse('mouseReleased', 'left', 0, 40);
  await mouse('mousePressed', 'left', 1);
  await mouse('mouseMoved', 'left', 1, 40);
  assert.notEqual(await tab.evaluate(view), before, 'con el botón apretado, sí');
  await mouse('mouseReleased', 'left', 0, 40);

  await tab.open(`${site.url}/`);
  await tab.evaluate("document.querySelector('[data-example=capture]').click()");
  await tab.waitFor("document.querySelectorAll('.packet-row').length === 30");
  assert.deepEqual(await tab.evaluate(`(() => {
    const press = ${press};
    return [press('.packet-row', 'ArrowDown', 'metaKey'), press('[role=grid] th:nth-child(3) button', 'ArrowLeft', 'altKey'),
      press('.rail [data-conversation]', 'End', 'ctrlKey')];
  })()`), [true, true, true]);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

// Los dedos van por DevTools, el mismo camino que un toque de verdad: el navegador decide si desplaza.
async function touchDrag(tab, fingers, steps = 12) {
  const at = (i) => fingers.map((finger, id) => ({
    id,
    x: finger.from.x + ((finger.to.x - finger.from.x) * i) / steps,
    y: finger.from.y + ((finger.to.y - finger.from.y) * i) / steps,
  }));
  await tab.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) });
  for (let i = 1; i <= steps; i++) await tab.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(i) });
  await tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await new Promise((resolve) => setTimeout(resolve, 300));
}

// El desplazamiento sigue por inercia después de soltar: en una máquina lenta, más allá de los 300 ms.
async function stillPage(tab) {
  let last = null;
  for (let calm = 0; calm < 3; await new Promise((resolve) => setTimeout(resolve, 100))) {
    const now = await tab.evaluate('scrollY');
    calm = now === last ? calm + 1 : 0;
    last = now;
  }
}

test('en un teléfono un dedo desplaza la página aunque esté sobre el diagrama, y 2 lo mueven', { skip, timeout: 60000 }, async () => {
  const tab = await phone(390, 844);
  await tab.open(`${site.url}/demo`);
  await tab.waitFor("document.querySelectorAll('svg.topology .node').length === 71");
  const state = "({ scroll: Math.round(scrollY), view: getComputedStyle(document.querySelector('svg.topology')).transform, scale: new DOMMatrix(getComputedStyle(document.querySelector('svg.topology')).transform).a, list: getComputedStyle(document.querySelector('.device-list')).display })";
  const center = await tab.evaluate("(() => { const b = document.querySelector('.topology-viewport').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()");

  const start = await tab.evaluate(state);
  assert.equal(start.list, 'none', 'la lista empieza plegada');
  await touchDrag(tab, [{ from: center, to: { x: center.x, y: center.y - 200 } }]);
  await stillPage(tab);
  const scrolled = await tab.evaluate(state);
  assert.ok(scrolled.scroll > 100, `un dedo no desplazó la página: ${scrolled.scroll}`);
  assert.equal(scrolled.view, start.view, 'un dedo no mueve el diagrama');

  await tab.evaluate('scrollTo(0, 0)');
  await stillPage(tab);
  assert.equal(await tab.evaluate('scrollY'), 0);
  await touchDrag(tab, [
    { from: { x: center.x - 30, y: center.y }, to: { x: center.x - 110, y: center.y } },
    { from: { x: center.x + 30, y: center.y }, to: { x: center.x + 110, y: center.y } },
  ], 14);
  const pinched = await tab.evaluate(state);
  assert.equal(pinched.scroll, 0, '2 dedos no desplazan la página');
  assert.ok(pinched.scale > 2, `2 dedos no acercaron el diagrama: ${pinched.view}`);

  await tab.evaluate("document.querySelector('.rail__expand').click()");
  assert.equal(await tab.evaluate("getComputedStyle(document.querySelector('.device-list')).display"), 'block');

  // Tocar 2 veces una fila la suelta, y el fondo se va con ella aunque el dedo haya quedado encima.
  const look = "(() => { const own = document.querySelector('[data-category=switch]'); return [own.getAttribute('aria-pressed'), getComputedStyle(own).backgroundColor === 'rgba(0, 0, 0, 0)']; })()";
  for (const expected of [['true', false], ['false', true]]) {
    const at = await tab.evaluate("(() => { const own = document.querySelector('[data-category=switch]'); own.scrollIntoView({ block: 'center' }); const b = own.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()");
    await stillPage(tab);
    await tab.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await tab.waitFor(`document.querySelector('[data-category=switch]').getAttribute('aria-pressed') === '${expected[0]}'`);
    assert.deepEqual(await tab.evaluate(look), expected);
  }

  // Sin mouse no se ofrece arrastrar, y exportar no levanta el teclado con el nombre.
  assert.equal(await tab.evaluate("getComputedStyle(document.querySelector('.intro__hint')).display"), 'none');
  await tab.evaluate("document.querySelector('[data-export]').click()");
  assert.equal(await tab.evaluate('document.activeElement.name'), 'format');
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('con más de 500 equipos las etiquetas esperan a leerse y el zoom llega a leerlas', { skip, timeout: 60000 }, async () => {
  const devices = [];
  for (let i = 0; i < 600; i++) {
    devices.push(deviceXml({
      id: `save-ref-id:${i + 1}`, name: `PC${i + 1}`, type: 'Pc', model: 'PC-PT',
      x: (i % 100) * 40, y: Math.floor(i / 100) * 80, ports: [{ ip: `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`, mask: '255.255.0.0' }],
    }));
  }
  const tab = await browser.tab();
  await openFile(tab, 'grande.pkt', buildLegacyFile(networkXml(devices)));

  assert.equal(await tab.evaluate("document.querySelector('svg.topology').classList.contains('is-far')"), true);
  const box = await tab.evaluate("(() => { const r = document.querySelector('.topology-viewport').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
  for (let turn = 0; turn < 40; turn++) await tab.wheel(box.x, box.y, -100);
  await tab.waitFor("!document.querySelector('svg.topology').classList.contains('is-far')");
  const scale = await tab.evaluate("new DOMMatrix(getComputedStyle(document.querySelector('svg.topology')).transform).a");
  const name = await tab.evaluate("document.querySelector('.node__label').getBoundingClientRect().height");

  assert.ok(scale > 6, `el zoom se quedó en ${scale}`);
  assert.ok(name >= 20, `el nombre mide ${name} px`);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('el diálogo de exportar entra directo al nombre y entrega PNG, inventario e imagen copiada', { skip, timeout: 60000 }, async () => {
  await browser.grant(site.url, ['clipboardReadWrite', 'clipboardSanitizedWrite']);
  const tab = await browser.tab();
  await openFile(tab, 'red.pkt', buildLegacyFile(LAB));

  // El foco entra una sola vez, directo al nombre.
  const focused = await tab.evaluate(`(() => {
    const seen = [];
    const dialog = document.querySelector('[data-export-dialog]');
    dialog.addEventListener('focusin', (event) => seen.push(event.target.tagName));
    dialog.addEventListener('focus', () => seen.push('DIALOG'));
    document.querySelector('[data-export]').click();
    return seen.concat(document.activeElement.name);
  })()`);
  assert.deepEqual(focused, ['INPUT', 'name']);

  let download = nextDownload();
  await tab.evaluate(`(() => {
    const form = document.querySelector('[data-export-form]');
    form.elements.name.value = '  Mi diagrama.png ';
    form.querySelector('input[name=format][value=png]').click();
    form.requestSubmit();
  })()`);
  let file = await download;
  const png = readFileSync(file.path);
  assert.equal(file.name, 'Mi diagrama.png');
  assert.deepEqual([...png.subarray(1, 4)].map((code) => String.fromCharCode(code)).join(''), 'PNG');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1920, 1080]);
  await tab.waitFor("document.querySelector('[role=status]').textContent.startsWith('Mi diagrama.png · 1920×1080 px')");

  download = nextDownload();
  await tab.evaluate(`(() => {
    document.querySelector('[data-export]').click();
    const form = document.querySelector('[data-export-form]');
    form.querySelector('[data-for=network] input[value=csv]').click();
    form.dispatchEvent(new Event('change'));
    if (!document.querySelector('[data-preview-panel]').hidden) throw new Error('el inventario muestra la vista previa');
    form.requestSubmit();
  })()`);
  file = await download;
  const rows = readFileSync(file.path, 'utf8').replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(file.name, 'red.csv');
  assert.equal(rows.length, 4);
  assert.match(rows[1], /^"R1","Router","ISR4331","GigabitEthernet0\/0\/0","","192\.0\.2\.1","255\.255\.255\.0"/);
  assert.match(rows[3], /^"PC1","User device","PC-PT","","0001\.6343\.A2B1","192\.0\.2\.10"/);

  await tab.evaluate(`(() => {
    document.querySelector('[data-export]').click();
    document.querySelector('[data-export-form] input[name=format][value=png]').click();
    document.querySelector('[data-export-form]').dispatchEvent(new Event('change'));
    document.querySelector('[data-export-copy]').click();
  })()`);
  await tab.waitFor("document.querySelector('[role=status]').textContent.startsWith('Image copied')");
  const copied = await tab.evaluate(`(async () => {
    const [item] = await navigator.clipboard.read();
    const bitmap = await createImageBitmap(await item.getType('image/png'));
    return [document.querySelector('[role=status]').textContent, bitmap.width, bitmap.height];
  })()`);
  assert.deepEqual(copied, ['Image copied (1920×1080 px)', 1920, 1080]);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('el buscador encuentra por subred y por VLAN, y el camino entre 2 equipos se marca entero', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  await openFile(tab, 'red.pkt', buildLegacyFile(LAB));
  const search = async (text) => tab.evaluate(`(() => {
    const input = document.querySelector('.rail__search');
    input.value = ${JSON.stringify(text)};
    input.dispatchEvent(new Event('input'));
    return [...document.querySelectorAll('.device-chip .device-chip__name')].map((name) => name.textContent).sort();
  })()`);

  assert.deepEqual(await search('192.0.2.0/24'), ['PC1', 'R1']);
  assert.deepEqual(await search('vlan 10'), ['PC1', 'S1']);
  assert.deepEqual(await search('10.0.0.0/8'), []);
  assert.deepEqual(await search('00:01:63:43:a2:b1'), ['PC1'], 'la MAC como la muestra una captura');
  assert.deepEqual(await search('6343.a2'), ['PC1']);
  await search('');

  // Las redes IP del resumen filtran con el mismo buscador, y la misma otra vez lo borra.
  const subnet = await tab.evaluate(`(() => {
    const rows = [...document.querySelectorAll('[data-subnet]')];
    rows[0].click();
    return {
      rows: rows.map((row) => row.textContent),
      search: document.querySelector('.rail__search').value,
      pressed: rows[0].getAttribute('aria-pressed'),
      chips: [...document.querySelectorAll('.device-chip__name')].map((name) => name.textContent).sort(),
    };
  })()`);
  assert.deepEqual(subnet, { rows: ['192.0.2.0/24,\u00a02 devices'], search: '192.0.2.0/24', pressed: 'true', chips: ['PC1', 'R1'] });
  assert.equal(await tab.evaluate("document.querySelector('[data-subnet]').click(), document.querySelector('.rail__search').value"), '');

  await tab.evaluate("[...document.querySelectorAll('.rail button')].find((b) => b.textContent.startsWith('PC1')).click()");
  await tab.waitFor("document.querySelector('.path select')");
  await tab.waitFor("document.querySelector('.rail [role=status]').textContent === 'PC1 selected'");
  const path = await tab.evaluate(`(() => {
    const select = document.querySelector('.path select');
    select.value = [...select.options].find((option) => option.text === 'R1').value;
    select.dispatchEvent(new Event('change'));
    return {
      steps: [...document.querySelectorAll('.path__step')].map((step) => step.firstChild.textContent),
      spoken: document.querySelector('.path__step').textContent.includes(',\\u00a0'),
      clearOutside: !document.querySelector('.path__result .button') && Boolean(document.querySelector('.path > .button:not([hidden])')),
      nodes: document.querySelectorAll('.node.is-path').length,
      links: document.querySelectorAll('.link.is-path').length,
    };
  })()`);
  assert.deepEqual(path, { steps: ['PC1', 'S1', 'R1'], spoken: true, clearOutside: true, nodes: 3, links: 2 });

  // La VLAN de una computadora sale del puerto del switch donde está enchufada.
  const vlans = await tab.evaluate("[...document.querySelectorAll('.panel dt')].filter((dt) => dt.textContent.includes('VLAN')).map((dt) => `${dt.textContent}: ${dt.nextElementSibling.textContent}`)");
  assert.deepEqual(vlans, ['VLAN: 10 Ventas, through FastEthernet0/1 on S1', 'Voice VLAN: 40 Voz, through FastEthernet0/1 on S1']);
  await tab.evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await tab.waitFor("document.querySelector('.rail [role=status]').textContent === 'PC1 is no longer selected'");
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('comparar una actividad con su red inicial y con otro archivo marca lo que cambió', { skip, timeout: 60000 }, async () => {
  const start = networkXml([
    deviceXml({ id: 'save-ref-id:1', name: 'S1', type: 'Switch', model: '2960-24TT', x: 300, y: 200, config: ['hostname S1', '!', 'interface FastEthernet0/1', '!'] }),
    deviceXml({ id: 'save-ref-id:3', name: 'PC1', type: 'Pc', model: 'PC-PT', x: 150, y: 340, ports: [{ ip: '192.0.2.99', mask: '255.255.255.0' }] }),
    deviceXml({ id: 'save-ref-id:9', name: 'PC9', type: 'Pc', model: 'PC-PT', x: 450, y: 340 }),
  ], [linkXml('save-ref-id:1', 'FastEthernet0/1', 'save-ref-id:3', 'FastEthernet0')]);
  const tab = await browser.tab();
  await openFile(tab, 'actividad.pka', buildLegacyFile(activityXml(LAB, '<html><body><p>Hola</p></body></html>', start)));

  await tab.evaluate("[...document.querySelectorAll('.compare button')].find((b) => b.textContent === 'Compare with the starting network').click()");
  await tab.waitFor("document.querySelector('.compare dl')");
  const summary = await tab.evaluate(`(() => ({
    counts: [...document.querySelectorAll('.compare dd')].map((dd) => dd.textContent),
    tags: [...document.querySelectorAll('.compare__list li')].map((li) => li.textContent),
    changed: [...document.querySelectorAll('.node.is-changed')].map((node) => node.dataset.id).sort(),
    added: [...document.querySelectorAll('.node.is-added')].map((node) => node.dataset.id),
    status: document.querySelector('[role=status]').textContent,
  }))()`);
  assert.deepEqual(summary.counts, ['2', '1', '1', '1', '0']);
  assert.deepEqual(summary.changed, ['save-ref-id:1', 'save-ref-id:3']);
  assert.deepEqual(summary.added, ['save-ref-id:2']);
  assert.match(summary.status, /^Compared with the starting network of the activity: 5 differences$/);
  assert.deepEqual(summary.tags, ['S1,\u00a0changed', 'PC1,\u00a0changed', 'R1,\u00a0new', 'PC9,\u00a0removed']);
  assert.equal(await tab.evaluate("document.activeElement.tagName + ' ' + document.activeElement.textContent"), 'H3 Compare', 'el foco no se pierde con el botón');

  await tab.evaluate("[...document.querySelectorAll('.compare__list button')].find((b) => b.textContent === 'S1').click()");
  await tab.waitFor("document.querySelector('.panel-head__title')?.textContent === 'S1'");
  const diff = await tab.evaluate("document.querySelector('.code-block.diff').textContent");
  assert.match(diff, /^\+ banner motd/m);
  assert.equal(await tab.evaluate("document.querySelector('.code-block.diff ins').textContent.slice(0, 2)"), '+ ', 'lo agregado va en ins, que el lector anuncia');
  assert.match(diff, /^ {2}interface FastEthernet0\/1\n\+ {2}switchport access vlan 10/m);

  // Contra otro archivo, desde el selector propio de comparar.
  await tab.evaluate("document.querySelector('.panel-head__title')?.blur(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
  await tab.waitFor("document.querySelector('.compare')");
  await tab.evaluate("[...document.querySelectorAll('.compare button')].find((b) => b.textContent === 'Stop comparing').click()");
  assert.equal(await tab.evaluate("document.querySelectorAll('.node.is-changed, .node.is-added').length"), 0);
  await tab.chooseFile('[data-compare-input]', saveFile('otra.pkt', buildLegacyFile(LAB)));
  await tab.waitFor("document.querySelector('[role=status]').textContent.startsWith('Compared with otra.pkt')");
  assert.equal(await tab.evaluate("document.querySelector('.compare .panel-text').textContent"), 'Compared with otra.pkt.');
  assert.match(await tab.evaluate("document.querySelector('.compare').textContent"), /There are no differences/);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('una conversación filtra la captura a ese par, desde el resumen o desde un paquete', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  await tab.open(`${site.url}/`);
  await tab.evaluate("document.querySelector('[data-example=capture]').click()");
  await tab.waitFor("document.querySelector('.packet-row') && document.querySelector('.pick-list__pick[data-conversation]')");
  // Las de la columna quedan entre el filtro y la tabla: una sola parada, y se recorren con flechas.
  const stops = await tab.evaluate("[...document.querySelectorAll('.rail [data-conversation]')].map((pick) => pick.tabIndex)");
  assert.deepEqual(stops, [0, ...stops.slice(1).fill(-1)]);
  assert.deepEqual(await tab.evaluate(`(() => {
    const picks = [...document.querySelectorAll('.rail [data-conversation]')];
    picks[0].focus();
    picks[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    const moved = picks.indexOf(document.activeElement);
    picks[1].click();
    picks[1].click();
    return [moved, picks.filter((pick) => pick.tabIndex === 0).map((pick) => picks.indexOf(pick))];
  })()`), [1, [1]], 'apretarla y soltarla deja la parada en ella');
  const shown = (ends) => `(() => {
    const rows = [...document.querySelectorAll('.packet-row')];
    const ends = ${JSON.stringify(ends)};
    return {
      filter: document.querySelector('.rail__search').value,
      rows: rows.length,
      inPair: rows.every((row) => ends.includes(row.cells[2].textContent) && ends.includes(row.cells[3].textContent)),
      marked: rows.every((row) => row.cells[2].querySelector('mark') && row.cells[3].querySelector('mark')),
      focused: document.activeElement.dataset.conversation,
    };
  })()`;

  const first = await tab.evaluate(`(() => {
    const pick = document.querySelector('.pick-list__pick[data-conversation]');
    pick.click();
    return { ends: pick.dataset.conversation.split(' '), count: parseInt(pick.querySelector('.pick-list__count').textContent, 10) };
  })()`);
  assert.deepEqual(await tab.evaluate(shown(first.ends)), {
    filter: first.ends.join(' '), rows: first.count, inPair: true, marked: true, focused: first.ends.join(' '),
  });
  assert.deepEqual(await tab.evaluate(`(() => {
    const pressed = document.activeElement.getAttribute('aria-pressed');
    document.activeElement.click();
    return [pressed, document.querySelector('.rail__search').value, document.activeElement.getAttribute('aria-pressed')];
  })()`), ['true', '', 'false'], 'la misma conversación otra vez borra el filtro');

  await tab.evaluate("(() => { const search = document.querySelector('.rail__search'); search.value = ''; search.dispatchEvent(new Event('input')); })()");
  const packet = await tab.evaluate(`(() => {
    const row = document.querySelectorAll('.packet-row')[3];
    row.click();
    document.querySelector('.panel-head__action').click();
    return { index: row.dataset.index, ends: [row.cells[2].textContent, row.cells[3].textContent] };
  })()`);
  const after = await tab.evaluate(shown(packet.ends));
  assert.equal(after.filter, packet.ends.join(' '));
  assert.ok(after.rows > 0 && after.inPair && after.marked);
  assert.equal(after.focused, packet.ends.join(' '));
  assert.equal(await tab.evaluate("document.querySelector('.packet-row.is-selected')?.dataset.index"), packet.index, 'el paquete sigue elegido');
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('cerrar el diálogo de exportar frena la vista previa, y un exporte que falla lo avisa', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  await openFile(tab, 'red.pkt', buildLegacyFile(LAB));
  const drawn = "document.querySelectorAll('[data-preview-frame] > canvas').length";
  await tab.evaluate("document.querySelector('[data-export]').click(); document.querySelector('[data-export-cancel]').click()");
  await tab.evaluate('new Promise((done) => setTimeout(done, 600))');
  assert.equal(await tab.evaluate(drawn), 0);
  await tab.evaluate("document.querySelector('[data-export]').click()");
  await tab.waitFor(`${drawn} === 1`);

  await tab.open(`${site.url}/`);
  await tab.evaluate("document.querySelector('[data-example=capture]').click()");
  await tab.waitFor("document.querySelectorAll('.packet-row').length === 30");
  await tab.evaluate(`(() => {
    window.Blob = class { constructor() { throw new RangeError('Invalid string length'); } };
    document.querySelector('[data-export]').click();
    document.querySelector('[data-export-form]').requestSubmit();
  })()`);
  await tab.waitFor("document.querySelector('[role=status]').textContent === 'Export failed: Invalid string length'", 3000);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('abrir otro archivo cierra el diálogo de exportar, que muestra el anterior', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab();
  await openFile(tab, 'red.pkt', buildLegacyFile(LAB));
  await tab.evaluate("document.querySelector('[data-export]').click()");
  assert.equal(await tab.evaluate("document.querySelector('[data-export-dialog]').open"), true);
  // Soltar un archivo sobre la página anda también con el diálogo abierto.
  const capture = readFileSync(new URL('../showcase/captura-ejemplo.pcap', import.meta.url));
  await tab.chooseFile('[data-file-input]', saveFile('captura.pcap', capture));
  await tab.waitFor("document.querySelectorAll('.packet-row').length === 30");
  assert.equal(await tab.evaluate("document.querySelector('[data-export-dialog]').open"), false);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('la vista previa de un SVG muestra lo que sale en el archivo: la medida, sin tope, y el fondo', { skip, timeout: 60000 }, async () => {
  // 2 equipos muy juntos y el resto lejos: para separar las etiquetas el dibujo mide unas 10000 unidades de lado.
  const at = (n, type, x, y) => deviceXml({ id: `save-ref-id:${n}`, name: `Equipo ${n}`, type, model: 'PT', x, y });
  const network = networkXml([at(1, 'Pc', 0, 0), at(2, 'Pc', 26, 0), at(3, 'Switch', 3000, 3000)],
    [linkXml('save-ref-id:1', 'FastEthernet0', 'save-ref-id:3', 'Fa0/1'), linkXml('save-ref-id:2', 'FastEthernet0', 'save-ref-id:3', 'Fa0/2')]);
  const tab = await browser.tab();
  await openFile(tab, 'lejos.pkt', buildLegacyFile(network));
  await tab.evaluate(`document.querySelector('[data-export]').click();
    for (const field of ['[value=svg]', '[name=transparent]']) document.querySelector('[data-export-form] input' + field).click()`);
  await tab.waitFor("document.querySelector('[data-preview-frame] > canvas')");
  const shown = await tab.evaluate(`({
    size: document.querySelector('[data-preview-note]').textContent.match(/\\d+ × \\d+/)[0],
    background: document.querySelector('[data-preview-frame] > canvas').getContext('2d').getImageData(0, 0, 1, 1).data[3],
  })`);

  const download = nextDownload();
  await tab.evaluate("document.querySelector('[data-export-form]').requestSubmit()");
  const svg = readFileSync((await download).path, 'utf8');
  const [, width, height] = svg.match(/ width="(\d+)" height="(\d+)"/);
  assert.ok(width * height > 16.7e6, `el dibujo entra en un lienzo: ${width} × ${height}`);
  assert.doesNotMatch(svg, /<rect/);
  assert.deepEqual(shown, { size: `${width} × ${height}`, background: 0 });
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

test('el diálogo de exportar arranca con el formato y la medida de la última vez', { skip, timeout: 60000 }, async () => {
  const tab = await browser.tab({ storage: { 'trenza.export': JSON.stringify({ network: { format: 'jpg', size: 'qhd', guide: false, transparent: false } }) } });
  await openFile(tab, 'red.pkt', buildLegacyFile(LAB));
  const opened = await tab.evaluate(`(() => {
    document.querySelector('[data-export]').click();
    const form = document.querySelector('[data-export-form]');
    return [form.elements.format.value, form.elements.size.value, form.elements.guide.checked];
  })()`);
  assert.deepEqual(opened, ['jpg', 'qhd', false]);
  assert.deepEqual(tab.problems, []);
  await tab.close();
});

// Con un servidor propio, que la prueba apaga: el trabajador queda registrado sólo para ese origen.
test('sin conexión el visor sale de la caché: la portada, la captura y /demo con su equipo', { skip, timeout: 60000 }, async (t) => {
  const own = await serve(fileURLToPath(new URL('..', import.meta.url)));
  // Un servidor abierto deja a Node esperando aunque la prueba falle.
  t.after(() => own.close());
  const tab = await browser.tab();
  // Lo que pudo dejar una versión anterior: al activarse, el trabajador lo borra.
  await tab.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `if (navigator.serviceWorker && !navigator.serviceWorker.controller) caches.open('trenza').then((cache) => {
      for (const old of ['/demo', '/?src=https://example.com/red.pkt', '/src/viejo.js']) cache.put(old, new Response('viejo'));
    });`,
  });
  // Sin ventana el registro falla de vez en cuando: la visita siguiente lo vuelve a intentar, como
  // pasa de verdad. Con tope, que un trabajador que no se instala colgaría la prueba.
  const working = 'Promise.race([navigator.serviceWorker.ready.then(() => true), new Promise((done) => setTimeout(done, 500, false))])';
  let ready = false;
  for (let visit = 0; visit < 3 && !ready; visit++) {
    await tab.open(`${own.url}/demo`);
    await tab.waitFor("document.querySelectorAll('svg.topology .node').length === 71");
    ready = await tab.waitFor(working, 5000).catch(() => false);
  }
  const state = await tab.evaluate("navigator.serviceWorker.getRegistration().then((r) => r ? ['installing', 'waiting', 'active'].map((k) => `${k}=${r[k]?.state}`).join(' ') : 'sin registro')");
  assert.ok(ready, `el trabajador no quedó listo: ${state}; ${tab.problems.join(' / ')}`);

  // Toda dirección devuelve el mismo index: se guarda 1 copia, al día, y no una por cada ?src=.
  await tab.evaluate("caches.open('trenza').then((cache) => cache.delete('/'))");
  await tab.open(`${own.url}/?src=/showcase/red-supermercado.pkt`);
  await tab.waitFor("document.querySelectorAll('svg.topology .node').length === 71");
  const pages = `caches.open('trenza').then((cache) => cache.keys()).then((saved) => saved.map(({ url }) => url.slice(location.origin.length))
    .filter((path) => path.includes('?') || !path.includes('.') || path === '/src/viejo.js').join(' '))`;
  await tab.waitFor(`${pages}.then((found) => found === '/')`, 5000).catch(async (error) => {
    throw new Error(`${error.message}; ${await tab.evaluate(pages)}`);
  });
  own.close();

  // Sólo se visitó /demo, así que la imagen de la portada no quedó guardada: sin recuadro roto.
  await tab.open(`${own.url}/`);
  await tab.waitFor("document.querySelector('.intro__shot').hidden").catch(async (error) => {
    const images = await tab.evaluate("[...document.querySelectorAll('.intro__image')].map((i) => `${i.complete} ${i.naturalWidth} ${i.currentSrc}`).join(' / ')");
    throw new Error(`${error.message}; ${images}`);
  });
  await tab.evaluate("document.querySelector('[data-example=capture]').click()");
  await tab.waitFor("document.querySelectorAll('.packet-row').length === 30");

  await tab.open(`${own.url}/demo#Router%20Principal`);
  await tab.waitFor("document.querySelector('svg.topology .node.is-selected')");
  assert.match(await tab.evaluate("document.querySelector('.node.is-selected').getAttribute('aria-label')"), /^Router Principal,/);
  assert.deepEqual(tab.problems.filter((problem) => !problem.includes('net::ERR_FAILED')), []);
  await tab.close();
});
