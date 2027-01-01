# Trenza

[![Pruebas](https://github.com/EzequielBoussard/trenza/actions/workflows/pruebas.yml/badge.svg)](https://github.com/EzequielBoussard/trenza/actions/workflows/pruebas.yml)

Visor web de sólo lectura para archivos `.pkt`, `.pka` y `.pkz` de Cisco Packet Tracer y capturas `.pcap` y `.pcapng`. Descifra el archivo y dibuja la topología en el navegador; el archivo no se sube a ningún servidor.

**Demo:** [trenza.pages.dev/demo](https://trenza.pages.dev/demo) abre una red de ejemplo de 71 equipos.

![Parte de la red de ejemplo en Trenza: el módem, el servidor, el router, 2 switches y los equipos IoT conectados a uno de ellos, con sus nombres y direcciones](showcase/preview-dark.webp)

## Qué hace

Con un `.pkt`, `.pka` o `.pkz`:

- Dibuja la topología con las posiciones guardadas en el archivo y explica en una frase qué es cada tipo de equipo.
- Muestra de cada equipo las interfaces y direcciones, la red Wi-Fi, las VLAN, las rutas estáticas, RIP, OSPF y EIGRP, las listas de acceso, las redes que reparte por DHCP y la `running-config`.
- Busca por nombre, tipo, dirección, subred (`192.168.1.0/24`), VLAN (`vlan 10`), red Wi-Fi o MAC, y apaga en el diagrama lo que no coincide.
- Señala errores frecuentes de configuración, sin simular la red, y dice cómo se suelen arreglar: direcciones repetidas, puertas de enlace o máscaras equivocadas, puertos apagados con un cable, VLAN distintas en cada punta, rutas con un salto que no se alcanza.
- Muestra el camino por cables entre 2 equipos.
- Compara la red con otra versión guardada en otro archivo: equipos, conexiones y líneas de configuración que cambiaron.
- Exporta el diagrama como PNG, JPG, SVG o PDF, y el inventario de equipos en CSV.
- En una actividad (`.pka`) muestra las instrucciones y la red tal como se guardó. La red de respuesta no se muestra: en Packet Tracer la protege la contraseña de la actividad.

Con un `.pcap` o `.pcapng`:

- Lista los paquetes, con filtro y orden por columna, y resume las conversaciones.
- Desglosa cada paquete por capas, con el volcado hexadecimal y una línea que dice para qué sirve el protocolo.
- Lee los mensajes que viajan sin cifrar: qué nombre pregunta un DNS, qué dirección ofrece un DHCP, qué página pide un HTTP y con qué servidor se abre una conexión HTTPS.
- Exporta la captura, o los paquetes seleccionados, como CSV o pcap.

Es sólo un visor: para editar o simular sigue haciendo falta Packet Tracer.

## Uso

- Abrir un archivo con el botón o arrastrándolo a la página.
- `?src=<url>` abre un archivo publicado en otro sitio, si ese servidor permite CORS (por ejemplo `raw.githubusercontent.com`). Sólo se aceptan direcciones `https`.
- `/demo` abre la red de ejemplo, y el nombre de un equipo después de `#` lo deja elegido: [`/demo#Router Principal`](https://trenza.pages.dev/demo#Router%20Principal). Sirve también con `?src=`.
- Teclado: `/` va al buscador, las flechas recorren la lista, el diagrama y la tabla de paquetes, y Escape quita la selección.
- En un teléfono, 1 dedo desplaza la página y 2 mueven el diagrama.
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

Las pruebas usan `node:test`. Las que necesitan una página abren el Chrome o el Edge instalado, sin ventana. GitHub Actions corre todo en cada push y repite lo principal en Firefox y Safari. Para mirar un cambio alcanza con servir la carpeta con cualquier servidor estático: abriendo `index.html` desde el disco los módulos no cargan.

```
src/
  app.js        estado de la aplicación y conexión entre vistas
  i18n.js       textos en inglés y español
  styles.css    estilos, con los temas claro y oscuro
  pkt/          descifrado (twofish, eax, decode), modelo de red (model, config), búsqueda, comparación y revisión
  pcap/         lectura de capturas, disección por capas y exportación
  view/         diagrama, reparto de etiquetas, exportación, inspector, tabla de paquetes
sw.js           caché para uso sin conexión
showcase/       red y captura de ejemplo, e imágenes de la portada
scripts/        generador de la captura de ejemplo
test/           pruebas con node:test
```

Se despliega en Cloudflare Pages sin comando de compilación. `_headers` define la política de seguridad de contenido: todo tiene que venir del mismo origen y el script en línea del `<head>` va con hash, así que si se modifica hay que recalcular el `sha256` en `_headers`.

## Compatibilidad

Safari 16.4, Chrome 86 y Firefox 113 en adelante. En Safari y Firefox el límite lo pone `DecompressionStream`, que es lo que descomprime el `.pkt`; en Chrome, `replaceChildren`. Para abrir un `.pkz` hace falta Chrome 103, por `deflate-raw`.

Está probado con archivos reales de Packet Tracer 5.0 a 9.0.1. Una red de 1000 equipos abre en menos de 1 segundo y una de 4000 en 3.

## Contribuir

Si un archivo no abre o se ve mal, abrí un issue con la versión de Packet Tracer con la que se guardó. Cómo reportar problemas y proponer cambios está en [CONTRIBUTING.md](.github/CONTRIBUTING.md); las vulnerabilidades se reportan en privado, como dice [SECURITY.md](.github/SECURITY.md).

## Licencia

El código es MIT (ver `LICENSE`).

La tipografía de `fonts/` es IBM Plex, bajo la SIL Open Font License 1.1 (`fonts/LICENSE.txt`). La red de `showcase/` es un trabajo de un curso de redes, hecho con un compañero. La captura de ejemplo es sintética: la arma `scripts/captura-ejemplo.mjs` con direcciones reservadas para documentación, así que no sale de ninguna red real.

Trenza es un proyecto independiente, sin relación con Cisco ni respaldo de su parte. Cisco y Packet Tracer son marcas registradas de Cisco Systems, Inc. El proyecto no incluye software, iconos ni contenido de Cisco: los símbolos del diagrama son propios.
