# Trenza

[![Pruebas](https://github.com/EzequielBoussard/trenza/actions/workflows/pruebas.yml/badge.svg)](https://github.com/EzequielBoussard/trenza/actions/workflows/pruebas.yml)

Visor web de sólo lectura para archivos `.pkt`, `.pka` y `.pkz` de Cisco Packet Tracer y capturas `.pcap` y `.pcapng`. Descifra el archivo y dibuja la topología en el navegador; el archivo no se sube a ningún servidor.

**Demo:** [trenza.pages.dev/demo](https://trenza.pages.dev/demo) abre una red de ejemplo de 71 equipos.

![Parte de la red de ejemplo en Trenza: el módem, el servidor, el router, 2 switches y los equipos IoT conectados a uno de ellos, con sus nombres y direcciones](showcase/preview-dark.webp)

## Qué hace

Con un `.pkt`, `.pka` o `.pkz`:

- Dibuja la topología lógica con las posiciones guardadas en el archivo.
- Explica en una frase qué es cada tipo de equipo, con el mismo símbolo que en el diagrama. Elegir un tipo deja a la vista sólo esos equipos.
- Muestra de cada equipo las interfaces y direcciones (también IPv6 y las que asignó un DHCP), la red Wi-Fi, las VLAN, las rutas estáticas, RIP, OSPF y EIGRP, las listas de acceso y dónde están aplicadas, las redes que reparte por DHCP y su ubicación en la vista física. La `running-config` se puede copiar.
- De las VLAN muestra también la de voz y la nativa de cada tronco, y en una computadora, la del puerto del switch donde está enchufada.
- Cada cable dice qué equipos y puertos une, de qué tipo es y cuánto mide. En el panel, el equipo del otro lado de cada conexión se elige con un clic.
- Busca equipos por nombre, tipo, dirección, subred (`192.168.1.0/24`), VLAN (`vlan 10`), red Wi-Fi o MAC (en el formato de una captura o en el de IOS), y apaga en el diagrama los que no coinciden. En una VLAN entran también los equipos enchufados a sus puertos de acceso.
- Señala errores frecuentes de configuración, sin simular la red, y dice cómo se suelen arreglar. Los equipos de cada aviso quedan marcados en el diagrama.
  - Direcciones repetidas, máscaras y puertas de enlace equivocadas, y equipos sin respuesta del DHCP.
  - Puertos apagados con un cable conectado, y cables entre redes o VLAN distintas.
  - Rutas con un salto que no se alcanza y listas de acceso sin reglas.
- Lista las redes IP con cuántos equipos tiene cada una, y elegir una deja a la vista sólo esos.
- Muestra el camino por cables entre 2 equipos, con el puerto por el que entra y sale en cada uno.
- Compara la red con otra versión guardada en otro archivo, o con la red inicial de una actividad: equipos nuevos, quitados y con cambios, conexiones nuevas, quitadas o que cambiaron de puerto, y las líneas de configuración que cambiaron en cada equipo.
- Exporta el diagrama como PNG, JPG, SVG o PDF, en inglés o español y con tema claro u oscuro, o lo copia como imagen. En el SVG ninguna etiqueta queda encimada, aun con miles de equipos.
- Exporta el inventario en CSV: una fila por dirección de cada equipo, con interfaz, máscara, puerta de enlace, estado y ubicación.
- En una actividad (`.pka`) muestra además sus instrucciones, con la tabla de direcciones y los comandos, y la red tal como se guardó. La red de respuesta no se muestra: en Packet Tracer la protege la contraseña de la actividad.

Con un `.pcap` o `.pcapng`:

- Lista los paquetes con tiempo, direcciones y protocolo, con filtro y orden por columna.
- Resume las conversaciones (los pares de direcciones con más paquetes). Elegir una, o un paquete de ella, deja en la tabla sólo esa conversación.
- Desglosa cada paquete por capas y muestra el volcado hexadecimal. Los protocolos comunes (DHCP, DNS, ARP, ping y otros) traen una línea que dice para qué sirven.
- Lee los mensajes que viajan sin cifrar: qué nombre pregunta un DNS y qué le contestan, qué dirección ofrece un DHCP, qué página pide un HTTP y con qué servidor se abre una conexión HTTPS.
- Exporta la captura, o los paquetes seleccionados, como CSV o pcap.

Es sólo un visor: para editar o simular sigue haciendo falta Packet Tracer.

## Uso

- Abrir un archivo con el botón o arrastrándolo a la página.
- `?src=<url>` abre un archivo publicado en otro sitio, si ese servidor permite CORS (por ejemplo `raw.githubusercontent.com`). Sólo se aceptan direcciones `https`.
- `/demo` abre la red de ejemplo de `showcase/`. La portada también ofrece una captura de ejemplo.
- El nombre de un equipo después de `#` lo deja elegido al abrir: [`/demo#Router Principal`](https://trenza.pages.dev/demo#Router%20Principal). Sirve también con `?src=`.
- Teclado: `/` va al buscador, las flechas recorren la lista, el diagrama y la tabla de paquetes (desde la primera fila, arriba lleva a los encabezados para ordenar), y Escape quita la selección.
- Junto a los botones de zoom, uno pliega el panel de detalles para darle su ancho al diagrama.
- En un teléfono, 1 dedo desplaza la página aunque esté sobre el diagrama, y 2 lo mueven y lo acercan. La lista de equipos va plegada y se muestra al buscar, y el detalle de cada paquete va debajo de su fila.
- Funciona sin conexión después de la primera visita, y en Chrome, Edge o un teléfono se puede instalar como aplicación.

## Cómo se lee un `.pkt`

El formato no está documentado. Packet Tracer comprime el XML interno, lo enmascara, lo cifra y lo vuelve a ofuscar. El visor deshace esas capas en este orden:

1. Ofuscación exterior: el archivo invertido y cada byte con XOR contra un valor que depende de la posición y del largo.
2. Twofish en modo EAX, con clave y nonce fijos: 16 bytes `0x89` y 16 bytes `0x10`.
3. Ofuscación interior: otra máscara por posición sobre el texto descifrado.
4. zlib, con el tamaño descomprimido en los primeros 4 bytes.

Los archivos de la versión 5.0 usan un formato más viejo, sin los pasos 1 y 2; desde 5.3.3 ya vienen cifrados. Un `.pkz` es un ZIP con el `.pkt` adentro. Hasta la versión 7.1 los equipos casi nunca traen identificador, y entonces los enlaces los nombran por su posición en la lista. El formato lo documentaron antes [pka2xml](https://github.com/mircodz/pka2xml) y [ptexplorer](https://github.com/axcheron/ptexplorer); Trenza reimplementa la lectura en JavaScript para que corra en el navegador. Twofish está escrito a mano porque WebCrypto no lo incluye, y se prueba contra los vectores del paper original.

El resto de los datos sale del XML y de la `running-config` de cada equipo. Las VLAN, por ejemplo, hay que cruzarlas: el XML guarda número y nombre, y la configuración dice qué puerto pertenece a cuál.

## Desarrollo

Son módulos ES servidos tal cual, sin dependencias ni paso de compilación.

```bash
npm test
```

Las pruebas usan `node:test`. Las que necesitan una página abren Chrome o Edge sin ventana y lo manejan por el protocolo de DevTools; si no hay ninguno instalado se saltan (en CI fallan), y `CHROME_PATH` indica otro. Las de `test/engines.test.js` repiten lo principal en Firefox o Safari por WebDriver: `WEBDRIVER=firefox` usa geckodriver y `WEBDRIVER=safari`, safaridriver. GitHub Actions corre todo en cada push, en Chrome, Firefox y Safari. Para mirar un cambio alcanza con servir la carpeta con cualquier servidor estático: abriendo `index.html` desde el disco los módulos no cargan.

```
src/
  app.js        estado de la aplicación y conexión entre vistas
  i18n.js       textos en inglés y español
  pkt/          descifrado (twofish, eax, decode), modelo de red (model, config), búsqueda, comparación y revisión
  pcap/         lectura de capturas, disección por capas y exportación
  view/         diagrama, reparto de etiquetas, exportación, inspector, tabla de paquetes
sw.js           caché para uso sin conexión
scripts/        generador de la captura de ejemplo
test/           pruebas con node:test
```

Se despliega en Cloudflare Pages sin comando de compilación. `_headers` define la política de seguridad de contenido: todo tiene que venir del mismo origen y el script en línea del `<head>` va con hash, así que si se modifica hay que recalcular el `sha256` en `_headers`.

## Compatibilidad

Safari 16.4, Chrome 86 y Firefox 113 en adelante. En Safari y Firefox el límite lo pone `DecompressionStream`, que es lo que descomprime el `.pkt`; en Chrome, `replaceChildren`. Para abrir un `.pkz` hace falta Chrome 103, por `deflate-raw`.

Está probado con archivos reales de Packet Tracer 5.0, 5.3.3, 7.2.1, 7.2.2, 7.3.0, 7.3.1, 8.1.0, 8.2.1 y 9.0.1, de entre 2 y 71 equipos, en `.pkt`, `.pka` y `.pkz`. Además abre sin errores otras 299 redes de las versiones 5.2 a 9.0, y en sus 598 equipos con IOS las rutas, listas de acceso, protocolos, puertos de acceso y troncos leídos coinciden con la configuración. Con redes más grandes, armadas copiando la de ejemplo, una de 1000 equipos abre en menos de 1 segundo, una de 4000 en 3 y una de 16000 en 12, sin etiquetas encimadas.

## Contribuir

Si un archivo no abre o se ve mal, abrí un issue con la versión de Packet Tracer con la que se guardó. Cómo reportar problemas y proponer cambios está en [CONTRIBUTING.md](CONTRIBUTING.md); las vulnerabilidades se reportan en privado, como dice [SECURITY.md](SECURITY.md).

## Licencia

El código es MIT (ver `LICENSE`).

La tipografía de `fonts/` es IBM Plex, bajo la SIL Open Font License 1.1 (`fonts/LICENSE.txt`). La red de `showcase/` es un trabajo de un curso de redes, hecho con un compañero. La captura de ejemplo es sintética: la arma `scripts/captura-ejemplo.mjs` con direcciones reservadas para documentación, así que no sale de ninguna red real.

Trenza es un proyecto independiente, sin relación con Cisco ni respaldo de su parte. Cisco y Packet Tracer son marcas registradas de Cisco Systems, Inc. El proyecto no incluye software, iconos ni contenido de Cisco: los símbolos del diagrama son propios.
