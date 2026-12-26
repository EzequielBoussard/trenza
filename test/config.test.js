import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readAccessLists,
  readDhcpPools,
  readInterfaces,
  readRoutes,
  readRoutingProtocols,
  readVlans,
} from '../src/pkt/config.js';
import { compareNetworks, configChanges } from '../src/pkt/compare.js';
import { reviewNetwork } from '../src/pkt/review.js';
import { inSubnet, macDigits, parseConversation, parseQuery, subnetsOf, vlanMembers } from '../src/pkt/query.js';

const SWITCH = `
!
hostname Acceso1
!
vlan 10
 name Ventas
!
vlan 20
 name Camaras
!
interface FastEthernet0/1
 switchport access vlan 10
 switchport mode access
!
interface FastEthernet0/2
 description Camara del hall
 switchport access vlan 20
!
interface GigabitEthernet0/1
 switchport mode trunk
 switchport trunk allowed vlan 10,20
 switchport trunk allowed vlan add 30,31-33
!
interface Vlan10
 ip address 192.168.10.2 255.255.255.0
!
`.split('\n');

const ROUTER = `
!
interface GigabitEthernet0/0
 ip address 192.168.1.1 255.255.255.0
 no shutdown
!
interface GigabitEthernet0/1
 ip address 10.0.0.1 255.255.255.252
 shutdown
!
ip route 0.0.0.0 0.0.0.0 200.40.30.1
ip route 172.16.0.0 255.255.0.0 10.0.0.2
ipv6 route 2001:db8::/32 2001:db8:1::1
!
`.split('\n');

test('lee las interfaces con su dirección, su descripción y si están apagadas', () => {
  const interfaces = readInterfaces(ROUTER);
  assert.equal(interfaces.length, 2);

  assert.deepEqual(interfaces[0].addresses, [{ address: '192.168.1.1', mask: '255.255.255.0' }]);
  assert.equal(interfaces[0].enabled, true);
  assert.equal(interfaces[1].enabled, false, 'shutdown no apagó la interfaz');
});

test('una dirección que asigna otro queda pendiente, y la de un prefijo delegado se muestra como está escrita', () => {
  const config = `
!
interface GigabitEthernet0/0
 ip address dhcp
 ipv6 address dhcp
!
interface GigabitEthernet0/1
 ipv6 address autoconfig
 ipv6 address FE80::1 link-local
!
interface GigabitEthernet0/2
 ipv6 address ISP-PREFIX ::1/64
!
interface GigabitEthernet0/3
 ipv6 address 2001:db8:3::/64 eui-64
!
interface Cellular0
 ip address negotiated
!
`.split('\n');
  const pending = (address) => ({ address, mask: '', pending: true });

  assert.deepEqual(readInterfaces(config).map((entry) => entry.addresses), [
    [pending('dhcp'), pending('dhcp')],
    [pending('autoconfig'), { address: 'FE80::1', mask: '' }],
    [pending('ISP-PREFIX ::1/64')],
    [{ address: '2001:db8:3::/64 eui-64', mask: '' }],
    [pending('negotiated')],
  ]);
});

test('las VLAN declaradas en el árbol valen aunque la configuración no las nombre', () => {
  // Configurado desde la interfaz gráfica: las VLAN sólo están en el XML.
  const config = ['!', 'interface FastEthernet0/1', ' switchport access vlan 10', '!'];
  const declared = [
    { id: '1', name: 'default' },
    { id: '10', name: 'itdept' },
    { id: '20', name: 'marketing' },
    { id: '1002', name: 'fddi-default' },
  ];

  const vlans = readVlans(config, readInterfaces(config), declared);

  assert.deepEqual(vlans.map((vlan) => `${vlan.id}:${vlan.name}`), ['10:itdept', '20:marketing'],
    'las de fábrica no se filtraron, o se perdió el nombre del árbol');
  assert.deepEqual(vlans[0].ports, ['FastEthernet0/1']);
});

test('un tronco sin lista de permitidas lleva todas las VLAN', () => {
  const config = [
    '!', 'interface FastEthernet0/1', ' switchport access vlan 10',
    '!', 'interface FastEthernet0/3', ' switchport mode trunk', '!',
  ];
  const declared = [{ id: '10', name: 'itdept' }, { id: '20', name: 'marketing' }];

  const vlans = readVlans(config, readInterfaces(config), declared);

  assert.deepEqual(vlans.find((vlan) => vlan.id === '10').trunks, ['FastEthernet0/3']);
  assert.deepEqual(vlans.find((vlan) => vlan.id === '20').trunks, ['FastEthernet0/3'],
    'el tronco no alcanzó a una VLAN en la que no hay ningún puerto de acceso');
});

test('un tronco con lista de permitidas lleva sólo las VLAN de la lista', () => {
  const config = [
    '!', 'interface FastEthernet0/1', ' switchport access vlan 30',
    '!', 'interface FastEthernet0/3', ' switchport trunk allowed vlan 10,20', ' switchport mode trunk', '!',
  ];
  const vlans = readVlans(config, readInterfaces(config));

  assert.deepEqual(vlans.map((vlan) => [vlan.id, vlan.trunks]), [['10', ['FastEthernet0/3']], ['20', ['FastEthernet0/3']], ['30', []]]);
});

test('un rango de VLAN permitidas alcanza a las que hay en el switch, sin crear las que faltan', () => {
  const read = (range, ...declared) => {
    const config = ['interface FastEthernet0/1', ` switchport trunk allowed vlan ${range}`, ' switchport mode trunk', '!'];
    return readVlans(config, readInterfaces(config), declared).map((vlan) => [vlan.id, vlan.trunks]);
  };
  const factory = [{ id: '1', name: 'default' }, { id: '1002', name: 'fddi-default' }];
  const sales = { id: '10', name: 'Ventas' };

  assert.deepEqual(read('2-1005', ...factory, sales), [['10', ['FastEthernet0/1']]]);
  assert.deepEqual(read('20-1005', ...factory, sales), [['10', []]]);
  assert.deepEqual(read('1-1005', ...factory), [['1', ['FastEthernet0/1']]], 'sin otras VLAN, el tronco se ve en la 1');
});

test('una VLAN de fábrica se muestra si algún puerto la nombra', () => {
  const config = ['!', 'interface FastEthernet0/1', ' switchport access vlan 1', '!'];
  const vlans = readVlans(config, readInterfaces(config), [{ id: '1', name: 'default' }]);

  assert.deepEqual(vlans.map((vlan) => vlan.id), ['1']);
});

test('cruza los bloques de VLAN con los puertos que las llevan', () => {
  const vlans = readVlans(SWITCH, readInterfaces(SWITCH));
  const byId = new Map(vlans.map((vlan) => [vlan.id, vlan]));

  assert.equal(byId.get('10').name, 'Ventas');
  assert.deepEqual(byId.get('10').ports, ['FastEthernet0/1']);
  assert.deepEqual(byId.get('20').ports, ['FastEthernet0/2']);
  assert.deepEqual(byId.get('10').trunks, ['GigabitEthernet0/1']);

  assert.deepEqual(vlans.map((vlan) => vlan.id), ['10', '20', '30']);
  assert.equal(byId.get('30').name, '', 'una VLAN sin bloque propio no tiene nombre');
  assert.deepEqual(byId.get('30').ports, [], 'ningún puerto de acceso en una VLAN de tronco');
});

test('un puerto de acceso sin dirección igual cuenta para su VLAN', () => {
  const interfaces = readInterfaces(SWITCH);
  const access = interfaces.find((entry) => entry.name === 'FastEthernet0/1');

  assert.deepEqual(access.addresses, [], 'el puerto no tiene dirección');
  assert.equal(access.vlan, '10');
});

test('lee las rutas escritas a mano, incluidas las de IPv6', () => {
  assert.deepEqual(readRoutes(ROUTER), [
    { destination: '0.0.0.0', mask: '0.0.0.0', via: '200.40.30.1', distance: '' },
    { destination: '172.16.0.0', mask: '255.255.0.0', via: '10.0.0.2', distance: '' },
    { destination: '2001:db8::/32', mask: '', via: '2001:db8:1::1', distance: '' },
  ]);
});

test('una ruta conserva la interfaz, el próximo salto y la distancia', () => {
  const read = (line) => readRoutes([line]).map(({ destination, via, distance }) => [destination, via, distance]);

  assert.deepEqual(read('ip route 0.0.0.0 0.0.0.0 Serial0/0/0 10.0.0.2'), [['0.0.0.0', 'Serial0/0/0 10.0.0.2', '']]);
  assert.deepEqual(read('ip route 0.0.0.0 0.0.0.0 10.0.0.2 5'), [['0.0.0.0', '10.0.0.2', '5']], 'la de respaldo se confunde con la principal');
  assert.deepEqual(read('ip route 10.1.0.0 255.255.0.0 GigabitEthernet0/0.10 200'), [['10.1.0.0', 'GigabitEthernet0/0.10', '200']]);
  assert.deepEqual(read('ipv6 route 2001:db8:2::/64 GigabitEthernet0/1 FE80::2'), [['2001:db8:2::/64', 'GigabitEthernet0/1 FE80::2', '']]);
  assert.deepEqual(read('ipv6 route FD00:1::/32 GigabitEthernet0/0 FE80::1'), [['FD00:1::/32', 'GigabitEthernet0/0 FE80::1', '']]);
});

test('una configuración sin VLAN ni rutas no inventa ninguna', () => {
  const plain = ['!', 'hostname PC', '!', 'interface FastEthernet0/0', ' ip address 10.0.0.9 255.0.0.0', '!'];

  assert.deepEqual(readVlans(plain, readInterfaces(plain)), []);
  assert.deepEqual(readRoutes(plain), []);
  assert.deepEqual(readRoutingProtocols(plain), []);
  assert.deepEqual(readAccessLists(plain, readInterfaces(plain)), []);
});

const ROUTER_ON_A_STICK = `
!
interface GigabitEthernet0/0.10
 encapsulation dot1Q 10
 ip address 192.168.10.1 255.255.255.0
!
interface GigabitEthernet0/0.20
 encapsulation dot1Q 20
 ip address 192.168.20.1 255.255.255.0
!
`.split('\n');

test('una subinterfaz con dot1Q queda como puerta de enlace de su VLAN y fuera de sus puertos de acceso', () => {
  const interfaces = readInterfaces(ROUTER_ON_A_STICK);
  const vlans = readVlans(ROUTER_ON_A_STICK, interfaces, [{ id: '10', name: 'Ventas' }]);

  assert.deepEqual(vlans.map((vlan) => vlan.id), ['10', '20']);
  assert.deepEqual(vlans[0].routed, ['GigabitEthernet0/0.10']);
  assert.deepEqual(vlans[0].ports, [], 'la subinterfaz se contó como puerto de acceso');
  assert.deepEqual(vlans[1].routed, ['GigabitEthernet0/0.20']);
});

const FILTERED = `
!
interface GigabitEthernet0/0
 ip address 200.40.30.2 255.255.255.0
 ip access-group 110 in
 ip access-group SALIDA out
!
access-list 110 remark bloquea la web
access-list 110 deny tcp any host 10.0.0.5 eq 80
access-list 110 permit ip any any
!
ip access-list extended SALIDA
 permit tcp 192.168.1.0 0.0.0.255 any eq 443
 deny ip any any
!
router ospf 1
 router-id 1.1.1.1
 passive-interface GigabitEthernet0/1
 network 192.168.1.0 0.0.0.255 area 0
 network 10.0.0.0 0.0.0.3 area 0
!
router rip
 version 2
 network 172.16.0.0
 no auto-summary
!
`.split('\n');

test('lee las listas de acceso con sus reglas en orden y dónde están aplicadas', () => {
  const lists = readAccessLists(FILTERED, readInterfaces(FILTERED));
  const byId = new Map(lists.map((list) => [list.id, list]));

  assert.deepEqual([...byId.keys()], ['110', 'SALIDA']);
  assert.deepEqual(byId.get('110').rules, [
    'remark bloquea la web',
    'deny tcp any host 10.0.0.5 eq 80',
    'permit ip any any',
  ]);
  assert.deepEqual(byId.get('110').inbound, ['GigabitEthernet0/0']);
  assert.deepEqual(byId.get('110').outbound, []);

  // La nombrada abre un bloque y sus reglas están adentro, indentadas.
  assert.deepEqual(byId.get('SALIDA').rules, [
    'permit tcp 192.168.1.0 0.0.0.255 any eq 443',
    'deny ip any any',
  ]);
  assert.deepEqual(byId.get('SALIDA').outbound, ['GigabitEthernet0/0']);
});

test('una lista aplicada pero no escrita igual aparece, porque el equipo la nombra', () => {
  const config = ['!', 'interface FastEthernet0/0', ' ip access-group 7 in', '!'];
  const [list] = readAccessLists(config, readInterfaces(config));

  assert.equal(list.id, '7');
  assert.deepEqual(list.rules, []);
  assert.deepEqual(list.inbound, ['FastEthernet0/0']);
});

test('lee los protocolos de enrutamiento con sus redes y sus interfaces pasivas', () => {
  const protocols = readRoutingProtocols(FILTERED);

  assert.deepEqual(protocols.map((entry) => `${entry.protocol} ${entry.id}`.trim()), ['OSPF 1', 'RIP']);
  assert.deepEqual(protocols[0].networks, ['192.168.1.0 0.0.0.255 area 0', '10.0.0.0 0.0.0.3 area 0']);
  assert.deepEqual(protocols[0].passive, ['GigabitEthernet0/1']);
  assert.equal(protocols[1].version, '2');
  assert.deepEqual(protocols[1].networks, ['172.16.0.0']);
});

test('un bloque de protocolo vacío igual cuenta: el equipo lo tiene activado', () => {
  // `router rip` sin ninguna sentencia.
  const [rip] = readRoutingProtocols(['!', 'router rip', '!', 'ip classless', '!']);

  assert.equal(rip.protocol, 'RIP');
  assert.deepEqual(rip.networks, []);
});

test('la red de un protocolo no se confunde con la de otro bloque', () => {
  const config = ['!', 'router rip', ' network 10.0.0.0', '!', 'ip dhcp pool LAN', ' network 192.168.1.0 255.255.255.0', '!'];
  const [rip] = readRoutingProtocols(config);

  assert.deepEqual(rip.networks, ['10.0.0.0'], 'se coló la red de la reserva de DHCP');
});

test('OSPF activado en la interfaz cuenta como red del proceso, con su router-id', () => {
  const config = `
!
interface GigabitEthernet0/0/0
 ip address 10.0.1.1 255.255.255.248
 ip ospf cost 10
 ip ospf 10 area 0
!
interface Serial0/1/0
 ipv6 address 2001:db8:acad:1::1/64
 ipv6 ospf 20 area 1
!
router ospf 10
 router-id 6.6.6.6
 passive-interface GigabitEthernet0/0/0
!
ipv6 router ospf 20
 router-id 7.7.7.7
!
`.split('\n');
  const protocols = readRoutingProtocols(config, readInterfaces(config));

  assert.deepEqual(protocols.map((entry) => [entry.protocol, entry.id, entry.version, entry.routerId]), [
    ['OSPF', '10', '', '6.6.6.6'],
    ['OSPF', '20', '3', '7.7.7.7'],
  ]);
  assert.deepEqual(protocols[0].networks, ['GigabitEthernet0/0/0 area 0'], '"ip ospf cost" se leyó como área');
  assert.deepEqual(protocols[1].networks, ['Serial0/1/0 area 1']);
});

test('RIPng y EIGRP de IPv6 se activan en cada interfaz, y una con OSPF en los 2 protocolos cuenta en ambos', () => {
  const config = `
!
interface GigabitEthernet0/0
 ip ospf 1 area 0
 ipv6 ospf 1 area 0
 ipv6 rip LAB enable
 ipv6 rip LAB default-information originate
!
interface GigabitEthernet0/1
 ipv6 eigrp 100
 ip ospf authentication
!
router eigrp 100
 network 10.0.0.0
!
ipv6 router rip LAB
!
ipv6 router eigrp 100
 eigrp router-id 1.1.1.1
!
`.split('\n');
  const protocols = readRoutingProtocols(config, readInterfaces(config));

  assert.deepEqual(protocols.map((entry) => [entry.protocol, entry.id, entry.version, entry.networks]), [
    ['EIGRP', '100', '', ['10.0.0.0']],
    ['RIPng', 'LAB', '', ['GigabitEthernet0/0']],
    ['EIGRPv6', '100', '', ['GigabitEthernet0/1']],
    ['OSPF', '1', '', ['GigabitEthernet0/0 area 0']],
    ['OSPF', '1', '3', ['GigabitEthernet0/0 area 0']],
  ]);
  assert.equal(protocols[2].routerId, '1.1.1.1');
});

test('en un ASA la lista se aplica al nombre de la interfaz, que hace de descripción si no hay otra', () => {
  const config = `
!
interface GigabitEthernet1/1
 nameif outside
 security-level 0
 ip address 203.0.113.2 255.255.255.0
!
interface GigabitEthernet1/2
 nameif inside
 description Red interna
!
access-list ENTRADA extended permit tcp any any eq www
access-group ENTRADA in interface outside
!
`.split('\n');
  const interfaces = readInterfaces(config);

  assert.deepEqual(interfaces.map((entry) => entry.description), ['outside', 'Red interna']);
  assert.deepEqual(readAccessLists(config, interfaces), [
    { id: 'ENTRADA', rules: ['extended permit tcp any any eq www'], inbound: ['outside'], outbound: [] },
  ]);
});

test('lee los grupos de DHCP de un router', () => {
  const config = `
!
ip dhcp excluded-address 192.168.10.1 192.168.10.9
!
ip dhcp pool Ventas
 network 192.168.10.0 255.255.255.0
 default-router 192.168.10.1
 dns-server 192.0.2.53
ip dhcp pool CAMARAS
 network 192.168.20.0 255.255.255.0
!
router rip
 network 10.0.0.0
!
`.split('\n');

  assert.deepEqual(readDhcpPools(config), [
    { name: 'Ventas', network: '192.168.10.0', mask: '255.255.255.0', gateway: '192.168.10.1', dns: '192.0.2.53', range: '' },
    { name: 'CAMARAS', network: '192.168.20.0', mask: '255.255.255.0', gateway: '', dns: '', range: '' },
  ]);
});

test('una lista en las líneas vty filtra el acceso remoto y cuenta como aplicada', () => {
  const config = `
!
ip access-list standard ADMIN
 permit 192.168.1.64 0.0.0.7
!
line con 0
!
line vty 0 4
 access-class ADMIN in
 login
line vty 5 15
 access-class ADMIN in
!
`.split('\n');
  const [list] = readAccessLists(config, readInterfaces(config));

  assert.deepEqual(list.rules, ['permit 192.168.1.64 0.0.0.7']);
  assert.deepEqual(list.inbound, ['vty 0 4', 'vty 5 15']);
});

test('la VLAN de voz y la nativa del tronco quedan anotadas en su VLAN', () => {
  const config = `
!
interface FastEthernet0/11
 switchport access vlan 10
 switchport mode access
 switchport voice vlan 40
!
interface GigabitEthernet0/1
 switchport trunk native vlan 99
 switchport mode trunk
!
`.split('\n');
  const vlans = new Map(readVlans(config, readInterfaces(config)).map((vlan) => [vlan.id, vlan]));

  assert.deepEqual([...vlans.keys()], ['10', '40', '99']);
  assert.deepEqual(vlans.get('40').voice, ['FastEthernet0/11']);
  assert.deepEqual(vlans.get('40').ports, [], 'el puerto de voz se contó como de acceso');
  assert.deepEqual(vlans.get('99').native, ['GigabitEthernet0/1']);
  assert.deepEqual(vlans.get('99').trunks, ['GigabitEthernet0/1']);
});

test('el buscador entiende subredes de IPv4 e IPv6 y VLAN', () => {
  const v4 = parseQuery(' 192.168.1.0/24 ');
  assert.equal(v4.kind, 'subnet');
  assert.ok(inSubnet('192.168.1.200', v4));
  assert.ok(!inSubnet('192.168.2.1', v4));
  assert.ok(inSubnet('10.9.8.7', parseQuery('10.0.0.0/8')));
  assert.ok(inSubnet('0.0.0.1', parseQuery('0.0.0.0/0')));

  const v6 = parseQuery('2001:db8:acad::/48');
  assert.ok(inSubnet('2001:DB8:ACAD:1::1/64', v6), 'IOS guarda la dirección con su prefijo');
  assert.ok(inSubnet('FE80::1 link-local', parseQuery('fe80::/10')));
  assert.ok(!inSubnet('2001:db8:acae::1', v6));
  assert.ok(!inSubnet('192.168.1.1', v6), 'una IPv4 nunca entra en una red IPv6');

  assert.deepEqual(parseQuery('VLAN 010'), { kind: 'vlan', id: '10' });
  assert.equal(parseQuery('192.168.1.0/33').kind, 'text', 'un prefijo imposible es texto');
  assert.equal(parseQuery('Router/2').kind, 'text');
});

test('una MAC se busca como la muestra la captura, como la guarda IOS o pegada', () => {
  assert.equal(macDigits('00:01:63:43:a2:b1'), '00016343a2b1');
  assert.equal(macDigits('00-01-63'), '000163');
  assert.equal(macDigits('00:01:6'), '00016', 'mientras se escribe');
  assert.equal(macDigits('0001.6343.a2b1'), '00016343a2b1');
  assert.equal(macDigits('00016343a2b1'), '00016343a2b1');
  assert.equal(macDigits('192.168.1'), '', 'una IPv4 a medio escribir no es una MAC');
  assert.equal(macDigits('fe80::1'), '');
  assert.equal(macDigits('router'), '');
});

test('las redes IP salen de las interfaces, en orden, y cada una se puede buscar', () => {
  const device = (...addresses) => ({ interfaces: [{ addresses: addresses.map(([address, mask = '']) => ({ address, mask })) }] });
  const devices = [
    device(['192.168.10.1', '255.255.255.0'], ['10.0.0.1', '255.255.255.252'], ['2001:DB8:ACAD:10::1/64'], ['FE80::1']),
    device(['192.168.10.20', '255.255.255.0'], ['192.168.10.21', '255.255.255.0']),
    device(['10.0.0.2', '255.255.255.252'], ['0.0.0.0', '0.0.0.0'], ['2001:db8:acad:10::2/64']),
    device(['192.168.2.5', '255.0.255.0'], ['dhcp'], ['172.16.0.9', '']),
  ];
  const subnets = subnetsOf(devices);
  assert.deepEqual(subnets, [
    { cidr: '10.0.0.0/30', count: 2 },
    { cidr: '192.168.10.0/24', count: 2 },
    { cidr: '2001:db8:acad:10::/64', count: 2 },
  ], 'una máscara salteada, una dirección sin máscara y la de enlace local no cuentan');
  for (const { cidr } of subnets) assert.equal(parseQuery(cidr).kind, 'subnet');
  assert.equal(subnetsOf([device(['2001:0:0:1:0:0:0:1/128'])])[0].cidr, '2001:0:0:1::1/128');
});

test('2 direcciones en el filtro de paquetes son una conversación', () => {
  assert.deepEqual(parseConversation(' 192.0.2.1   198.51.100.7 '), ['192.0.2.1', '198.51.100.7']);
  assert.deepEqual(parseConversation('2001:DB8::1 2001:db8::2'), ['2001:db8::1', '2001:db8::2']);
  assert.deepEqual(parseConversation('00:00:5e:00:53:01 00:00:5e:00:53:02'), ['00:00:5e:00:53:01', '00:00:5e:00:53:02']);
  assert.equal(parseConversation('tcp 80'), null);
  assert.equal(parseConversation('192.0.2.1'), null);
  assert.equal(parseConversation('192.0.2.0/24 192.0.2.1'), null, 'una subred no es un extremo');
  assert.equal(parseConversation('192.0.2.1 198.51.100.7 203.0.113.9'), null);
});

test('en una VLAN entran el switch, el router que la enruta y lo enchufado a sus puertos de acceso', () => {
  const vlan = (id, ports = [], voice = [], routed = []) => ({ id, name: '', ports, voice, trunks: [], native: [], routed });
  const model = {
    devices: [
      { id: 's1', vlans: [vlan('10', ['FastEthernet0/1']), vlan('40', [], ['FastEthernet0/2'])],
        links: [{ port: 'FastEthernet0/1', peerId: 'pc1' }, { port: 'fastethernet0/2', peerId: 'phone' }, { port: 'Gig0/1', peerId: 'r1' }] },
      { id: 'r1', vlans: [vlan('10', [], [], ['Gig0/0.10'])], links: [] },
      { id: 'pc1', vlans: [], links: [] },
      { id: 'phone', vlans: [], links: [] },
      { id: 'pc2', vlans: [], links: [] },
    ],
  };
  const members = vlanMembers(model);

  assert.deepEqual([...members.get('10')].sort(), ['pc1', 'r1', 's1']);
  assert.deepEqual([...members.get('40')].sort(), ['phone', 's1']);
});

test('comparar 2 versiones de una red encuentra equipos, conexiones, configuración y direcciones', () => {
  const device = (id, name, runningConfig = [], interfaces = []) => ({ id, name, runningConfig, interfaces, links: [] });
  const pc = (id, name, address, gateway) => device(id, name, [], [{ name: '', mac: '0001', gateway, enabled: true, addresses: [{ address, mask: '255.255.255.0' }] }]);
  const before = {
    devices: [
      device('s1', 'S1', ['!', 'hostname S1', '!', 'interface FastEthernet0/1', ' switchport mode access', '!', 'interface FastEthernet0/2', '!', 'end']),
      pc('pc1', 'PC1', '192.168.1.10', '192.168.1.1'),
      { ...device('ap', 'AP'), wifi: 'Default' },
      device('viejo', 'Router viejo'),
    ],
    links: [{ from: 's1', fromPort: 'Fa0/1', to: 'pc1', toPort: 'Fa0' }, { from: 's1', fromPort: 'Fa0/24', to: 'viejo', toPort: 'Gi0/0' }],
  };
  const after = {
    devices: [
      device('s1', 'Switch piso 1', ['!', 'hostname S1', '!', 'interface FastEthernet0/1', ' switchport access vlan 10', ' switchport mode access', '!', 'interface FastEthernet0/2', '!', 'end']),
      pc('pc1', 'PC1', '192.168.1.20', '192.168.1.1'),
      { ...device('ap', 'AP'), wifi: 'Familia' },
      device('nuevo', 'R2'),
    ],
    links: [{ from: 'pc1', fromPort: 'Fa0', to: 's1', toPort: 'Fa0/1' }, { from: 's1', fromPort: 'Gi0/1', to: 'nuevo', toPort: 'Gi0/0' }],
  };
  const result = compareNetworks(before, after);

  assert.deepEqual(result.added.map((d) => d.name), ['R2']);
  assert.deepEqual(result.removed.map((d) => d.name), ['Router viejo']);
  assert.deepEqual([...result.changed.keys()], ['s1', 'pc1', 'ap']);
  assert.equal(result.changed.get('s1').renamed, 'S1');
  assert.deepEqual(result.changed.get('s1').config, [
    { type: 'context', text: 'interface FastEthernet0/1' },
    { type: 'added', text: ' switchport access vlan 10' },
  ]);
  assert.deepEqual(result.changed.get('pc1').addresses.map((c) => `${c.type} ${c.address}`), ['removed 192.168.1.10', 'added 192.168.1.20']);
  assert.deepEqual(result.changed.get('ap').addresses, [{ type: 'removed', wifi: 'Default' }, { type: 'added', wifi: 'Familia' }]);
  assert.deepEqual(result.linksAdded.map((l) => `${l.fromPort}-${l.toPort}`), ['Gi0/1-Gi0/0'], 'la misma conexión al revés se contó como nueva');
  assert.deepEqual(result.linksRemoved.map((l) => `${l.fromName} ${l.fromPort} ${l.toName}`), ['S1 Fa0/24 Router viejo']);
});

// Hasta 7.1 el archivo no trae identificadores y el nuestro es la posición en la lista.
test('al comparar, borrar un equipo no corre a los que siguen aunque su identificador sea la posición', () => {
  const network = (names, idOf = String) => ({
    devices: names.map((name, index) => ({ id: idOf(index), name, runningConfig: [], interfaces: [], links: [] })),
    links: [],
  });
  const summary = ({ added, removed, changed }) => ({
    added: added.map((device) => device.name),
    removed: removed.map((device) => device.name),
    renamed: [...changed.values()].map((change) => change.renamed),
  });

  assert.deepEqual(summary(compareNetworks(network(['R1', 'S1', 'PC1', 'PC2']), network(['R1', 'PC1', 'PC2']))),
    { added: [], removed: ['S1'], renamed: [] });
  assert.deepEqual(summary(compareNetworks(network(['R1', 'Switch0', 'PC1']), network(['R1', 'S1', 'PC1']))),
    { added: [], removed: [], renamed: ['Switch0'] });
  assert.deepEqual(summary(compareNetworks(network(['PC', 'PC', 'PC']), network(['PC', 'PC', 'PC', 'S1']))),
    { added: ['S1'], removed: [], renamed: [] });

  const own = (ids) => (index) => `save-ref-id:${ids[index]}`;
  assert.deepEqual(summary(compareNetworks(network(['PC', 'PC']), network(['PC', 'PC'], own([8, 9])))),
    { added: [], removed: [], renamed: [] });

  // Con identificador propio manda ése: Router0 pasó a llamarse R1 y otro tomó su nombre.
  assert.deepEqual(summary(compareNetworks(network(['Router0'], own([5])), network(['Router0', 'R1'], own([9, 5])))),
    { added: ['Router0'], removed: [], renamed: ['Router0'] });
});

test('una configuración igual salvo lo que IOS reescribe al guardar no tiene cambios', () => {
  const a = { runningConfig: ['!', 'Building configuration...', 'Current configuration : 1234 bytes', 'hostname R1', 'end'] };
  const b = { runningConfig: ['Building configuration...', '', 'Current configuration : 1301 bytes', '!', 'hostname R1   ', '!', 'end'] };
  assert.deepEqual(configChanges(a, b), []);
});

test('el mismo cable con el puerto nombrado distinto cambió de puerto, sin aparecer como nuevo y quitado', () => {
  const device = (id, name) => ({ id, name, runningConfig: [], interfaces: [], links: [] });
  const before = { devices: [device('0', 'PC'), device('1', 'Switch0')], links: [{ from: '0', fromPort: 'FastEthernet', to: '1', toPort: 'Fa0/1' }] };
  const after = { devices: [device('a', 'PC'), device('b', 'Switch0')], links: [{ from: 'b', fromPort: 'Fa0/1', to: 'a', toPort: 'FastEthernet0' }] };
  const result = compareNetworks(before, after);

  assert.equal(result.linksAdded.length, 0);
  assert.equal(result.linksRemoved.length, 0);
  assert.deepEqual(result.linksMoved.map(({ before: old, after: now }) => `${old.fromPort} > ${now.toPort}`), ['FastEthernet > FastEthernet0']);
});

test('la revisión encuentra direcciones repetidas, puertas de enlace fuera de la red o que nadie tiene, puertos apagados y cables entre redes', () => {
  const pc = (id, address, gateway, plug) => ({
    id,
    category: 'endpoint',
    interfaces: [{ name: '', addresses: [{ address, mask: '255.255.255.0' }], gateway, enabled: true }],
    links: plug ? [{ port: 'FastEthernet0', peerId: plug, peerPort: `Fa-${id}` }] : [],
  });
  const hub = (id, peers, category = 'switch') => ({
    id, category, interfaces: [], links: peers.map((peer) => ({ port: `Fa-${peer}`, peerId: peer, peerPort: 'FastEthernet0' })),
  });
  const router = (id, ports, links) => ({
    id,
    category: 'router',
    runningConfig: ['hostname R'],
    interfaces: ports.map(([name, address, mask, enabled = true]) => ({ name, addresses: address ? [{ address, mask }] : [], enabled })),
    links: links.map(([port, peerId, peerPort]) => ({ port, peerId, peerPort })),
  });
  const devices = [
    pc('pc1', '192.168.1.10', '192.168.1.1', 's1'),
    pc('pc2', '192.168.1.10', '192.168.1.1', 's1'),
    pc('pc3', '192.168.1.30', '192.168.10.1', 's1'),
    pc('pc4', '169.254.7.8', '192.168.1.1', 's1'),
    hub('s1', ['pc1', 'pc2', 'pc3', 'pc4']),
    router('r1', [['GigabitEthernet0/0', '10.0.0.1', '255.255.255.252'], ['GigabitEthernet0/1', '', '', false]],
      [['GigabitEthernet0/0', 'r2', 'GigabitEthernet0/0'], ['GigabitEthernet0/1', 'r3', 'GigabitEthernet0/0']]),
    router('r2', [['GigabitEthernet0/0', '10.0.1.2', '255.255.255.252']], [['GigabitEthernet0/0', 'r1', 'GigabitEthernet0/0']]),
    router('r3', [['GigabitEthernet0/0', '10.0.2.1', '255.255.255.252']], [['GigabitEthernet0/0', 'r1', 'GigabitEthernet0/1']]),
  ];
  assert.deepEqual(reviewNetwork(devices), [
    { kind: 'duplicate', devices: ['pc1', 'pc2'], address: '192.168.1.10' },
    {
      kind: 'subnets', devices: ['r1', 'r2'],
      port: 'GigabitEthernet0/0', address: '10.0.0.1/30', peerPort: 'GigabitEthernet0/0', peerAddress: '10.0.1.2/30',
    },
    { kind: 'shutdown', devices: ['r1', 'r3'], port: 'GigabitEthernet0/1' },
    { kind: 'gateway', devices: ['pc3'], gateway: '192.168.10.1', network: '192.168.1.0/24' },
    { kind: 'gatewayMissing', devices: ['pc1', 'pc2'], gateway: '192.168.1.1' },
    { kind: 'automatic', devices: ['pc4'], address: '169.254.7.8' },
  ]);

  const fixed = devices.map((device) => (device.id === 'r2'
    ? router('r2', [['GigabitEthernet0/0', '10.0.0.2', '255.255.255.252']], [['GigabitEthernet0/0', 'r1', 'GigabitEthernet0/0']])
    : device));
  assert.ok(!reviewNetwork(fixed).some((finding) => finding.kind === 'subnets'), 'la misma red en las 2 puntas no se marca');
  assert.deepEqual(reviewNetwork([pc('a', '192.168.1.5', ''), pc('b', '192.168.1.6', '0.0.0.0')]), []);
  const tablet = pc('t', '192.168.1.9', '192.168.1.1', 's9');
  tablet.interfaces.push({ name: '', addresses: [{ address: '169.254.1.2', mask: '255.255.0.0' }], gateway: '192.168.1.1', enabled: true });
  const gateway = pc('gw', '192.168.1.1', '', 's9');
  assert.deepEqual(reviewNetwork([tablet, gateway, hub('s9', ['t', 'gw'])]), [], 'una 169.254 en una interfaz que no se usa no es un error');
  assert.deepEqual(reviewNetwork([tablet, hub('s9', ['t'])]), [{ kind: 'gatewayMissing', devices: ['t'], gateway: '192.168.1.1' }]);
});

test('una máscara distinta a la de la puerta de enlace avisa, y los equipos con el mismo error van juntos', () => {
  const pc = (host, mask) => ({
    id: `pc${host}`, category: 'endpoint', links: [],
    interfaces: [{ name: '', addresses: [{ address: `10.0.0.${host}`, mask }], gateway: '10.0.0.1', enabled: true }],
  });
  const router = (id, mask, virtual) => ({
    id, category: 'router', links: [], runningConfig: ['hostname R'],
    interfaces: [{ name: 'GigabitEthernet0/0', addresses: [{ address: '10.0.0.1', mask, virtual }], enabled: true }],
  });
  // 255.0.0.0 es la que completa sola Packet Tracer al escribir una dirección 10.x.
  const [filled, right] = ['255.0.0.0', '255.255.255.0'];
  assert.deepEqual(reviewNetwork([pc(10, filled), pc(11, filled), pc(12, right), router('r', right)]), [
    { kind: 'mask', devices: ['r', 'pc10', 'pc11'], mask: filled, gatewayMask: right },
  ]);
  // La misma dirección en otra red del archivo, con la máscara del equipo; y la virtual de HSRP, que no tiene máscara.
  assert.deepEqual(reviewNetwork([pc(10, filled), router('r', right), router('r2', filled)]), []);
  assert.deepEqual(reviewNetwork([pc(10, filled), router('r', '', true)]), []);
});

test('una dirección repetida avisa sólo si los 2 equipos comparten segmento', () => {
  const pc = (id, plug) => ({
    id,
    category: 'endpoint',
    interfaces: [{ name: '', addresses: [{ address: '192.168.1.10', mask: '255.255.255.0' }], gateway: '', enabled: true }],
    links: plug ? [{ port: 'FastEthernet0', peerId: plug, peerPort: `Fa-${id}` }] : [],
  });
  const sw = (id, peers) => ({
    id, category: 'switch', interfaces: [], links: peers.map(([peer, port]) => ({ port: `Fa-${peer}`, peerId: peer, peerPort: port })),
  });
  const kinds = (devices) => reviewNetwork(devices).map((finding) => `${finding.kind}:${finding.devices.join()}`);

  // En 2 redes del mismo archivo que no se tocan, y sin ningún cable.
  assert.deepEqual(kinds([pc('a', 's1'), sw('s1', [['a', 'FastEthernet0']]), pc('b', 's2'), sw('s2', [['b', 'FastEthernet0']])]), []);
  assert.deepEqual(kinds([pc('a'), pc('b')]), []);

  // A cada lado de un router: los switches se ven, pero por interfaces distintas.
  const router = {
    id: 'r',
    category: 'router',
    runningConfig: ['hostname R'],
    interfaces: [
      { name: 'GigabitEthernet0/0', addresses: [{ address: '192.168.1.1', mask: '255.255.255.0' }], enabled: true },
      { name: 'GigabitEthernet0/1', addresses: [{ address: '192.168.2.1', mask: '255.255.255.0' }], enabled: true },
    ],
    links: [{ port: 'GigabitEthernet0/0', peerId: 's1', peerPort: 'Fa-r' }, { port: 'GigabitEthernet0/1', peerId: 's2', peerPort: 'Fa-r' }],
  };
  const sides = [
    pc('a', 's1'), sw('s1', [['a', 'FastEthernet0'], ['r', 'GigabitEthernet0/0']]),
    pc('b', 's2'), sw('s2', [['b', 'FastEthernet0'], ['r', 'GigabitEthernet0/1']]), router,
  ];
  assert.deepEqual(kinds(sides), []);

  // Los mismos 2 equipos, con sus switches unidos por un cable.
  const joined = sides.filter((device) => device !== router).map((device) => ({ ...device }));
  joined[1] = sw('s1', [['a', 'FastEthernet0'], ['s2', 'Fa-s1']]);
  joined[3] = sw('s2', [['b', 'FastEthernet0'], ['s1', 'Fa-s2']]);
  assert.deepEqual(kinds(joined), ['duplicate:a,b']);
});

test('con un router hogareño en la red no se avisa que a la puerta de enlace no la tiene nadie', () => {
  const pc = (plug) => ({
    id: 'pc',
    category: 'endpoint',
    interfaces: [{ name: '', addresses: [{ address: '192.168.0.10', mask: '255.255.255.0' }], gateway: '192.168.0.1', enabled: true }],
    links: plug ? [{ port: 'FastEthernet0', peerId: plug, peerPort: 'Ethernet1' }] : [],
  });
  const box = (category, runningConfig = []) => ({
    id: 'box', category, runningConfig, interfaces: [], links: [{ port: 'Ethernet1', peerId: 'pc', peerPort: 'FastEthernet0' }],
  });
  const kinds = (devices) => reviewNetwork(devices).map((finding) => finding.kind);

  assert.deepEqual(kinds([pc('box'), box('switch')]), ['gatewayMissing']);
  assert.deepEqual(kinds([pc('box'), box('wireless')]), [], 'el router hogareño guarda su dirección donde no se lee');
  assert.deepEqual(kinds([pc('box'), box('security', ['hostname ASA'])]), ['gatewayMissing'], 'con IOS la dirección se leería');
  assert.deepEqual(kinds([pc()]), [], 'sin cable puede estar por Wi-Fi: no se sabe');
});

test('un router hogareño con su dirección leída cuenta como cualquier otro para la puerta de enlace', () => {
  const pc = (gateway) => ({
    id: 'pc',
    category: 'endpoint',
    interfaces: [{ name: '', addresses: [{ address: '192.168.0.10', mask: '255.255.255.0' }], gateway, enabled: true }],
    links: [{ port: 'FastEthernet0', peerId: 'box', peerPort: 'Ethernet1' }],
  });
  const box = (category, addresses) => ({
    id: 'box', category, interfaces: [{ name: 'LAN', addresses, enabled: true }], links: [{ port: 'Ethernet1', peerId: 'pc', peerPort: 'FastEthernet0' }],
  });
  const own = [{ address: '192.168.0.1', mask: '255.255.255.0' }];
  const kinds = (devices) => reviewNetwork(devices).map((finding) => finding.kind);

  assert.deepEqual(kinds([pc('192.168.0.1'), box('wireless', own)]), []);
  assert.deepEqual(kinds([pc('192.168.0.254'), box('wireless', own)]), ['gatewayMissing']);
  assert.deepEqual(kinds([pc('192.168.0.254'), box('router', [])]), [], 'un router sin configuración ni dirección: no se sabe');
  assert.deepEqual(kinds([pc('192.168.0.254'), box('wireless', [{ address: 'dhcp', mask: '', pending: true }])]), []);
});

test('lo que está detrás de un router hogareño es otro segmento, y su propia dirección cuenta en el de adentro', () => {
  const link = (port, peerId, peerPort) => ({ port, peerId, peerPort });
  const pc = (id, address, peerId, peerPort) => ({
    id, category: 'endpoint', interfaces: [{ name: '', addresses: [{ address, mask: '255.255.255.0' }], enabled: true }],
    links: [link('FastEthernet0', peerId, peerPort)],
  });
  const home = (id, category, ...links) => ({
    id, category, interfaces: [{ name: 'LAN', addresses: [{ address: '192.168.0.1', mask: '255.255.255.0' }], enabled: true }], links,
  });
  const isp = { id: 'isp', category: 'cloud', interfaces: [], links: [link('Coaxial1', 'a', 'Internet'), link('Coaxial2', 'b', 'Internet')] };
  const found = (devices) => reviewNetwork(devices).map((finding) => [finding.kind, finding.devices, finding.address]);
  const homes = (category) => [isp,
    home('a', category, link('Internet', 'isp', 'Coaxial1'), link('Ethernet 1', 'pc1', 'FastEthernet0')),
    home('b', category, link('Internet', 'isp', 'Coaxial2'), link('Ethernet 1', 'pc2', 'FastEthernet0'), link('Ethernet 2', 'pc3', 'FastEthernet0'))];

  for (const category of ['router', 'wireless']) {
    const devices = [...homes(category), pc('pc1', '192.168.0.10', 'a', 'Ethernet 1'), pc('pc2', '192.168.0.10', 'b', 'Ethernet 1')];
    assert.deepEqual(found([...devices, pc('pc3', '192.168.0.11', 'b', 'Ethernet 2')]), [], `2 casas con las mismas direcciones, ${category}`);
    assert.deepEqual(found([...devices, pc('pc3', '192.168.0.10', 'b', 'Ethernet 2')]), [['duplicate', ['pc2', 'pc3'], '192.168.0.10']]);
    assert.deepEqual(found([...devices, pc('pc3', '192.168.0.1', 'b', 'Ethernet 2')]), [['duplicate', ['b', 'pc3'], '192.168.0.1']]);
  }
});

test('una subinterfaz está en el cable de su interfaz, y 2 con eui-64 en la misma red no chocan', () => {
  const router = (id, port, address, mask) => ({
    id, category: 'router', interfaces: [{ name: port, addresses: [{ address, mask }], enabled: true }],
    links: [{ port: 'GigabitEthernet0/0', peerId: 's1', peerPort: `Fa0/${id}` }],
  });
  const between = (...routers) => reviewNetwork([...routers, {
    id: 's1', category: 'switch', interfaces: [], links: routers.map(({ id }) => ({ port: `Fa0/${id}`, peerId: id, peerPort: 'GigabitEthernet0/0' })),
  }]).map((finding) => finding.kind);

  assert.deepEqual(between(router('1', 'GigabitEthernet0/0.10', '192.168.10.1', '255.255.255.0'),
    router('2', 'GigabitEthernet0/0', '192.168.10.1', '255.255.255.0')), ['duplicate']);
  assert.deepEqual(between(router('1', 'GigabitEthernet0/0', '2001:db8:3::/64 eui-64', ''),
    router('2', 'GigabitEthernet0/0', '2001:db8:3::/64 eui-64', '')), []);
});

test('la dirección virtual de HSRP vale como puerta de enlace y no choca entre los 2 routers que la comparten', () => {
  const config = (address) => ['interface GigabitEthernet0/0', ` ip address ${address} 255.255.255.0`, ' standby version 2',
    ' standby 1 ip 192.168.1.254', ' standby 1 priority 150', '!'];
  const router = (id, address) => ({
    id,
    category: 'router',
    runningConfig: config(address),
    interfaces: readInterfaces(config(address)),
    links: [{ port: 'GigabitEthernet0/0', peerId: 's1', peerPort: `Gi-${id}` }],
  });
  const devices = [
    router('r1', '192.168.1.1'), router('r2', '192.168.1.2'),
    { id: 's1', category: 'switch', interfaces: [], links: ['r1', 'r2'].map((id) => ({ port: `Gi-${id}`, peerId: id, peerPort: 'GigabitEthernet0/0' }))
      .concat({ port: 'Fa0/1', peerId: 'pc', peerPort: 'FastEthernet0' }) },
    {
      id: 'pc',
      category: 'endpoint',
      interfaces: [{ name: '', addresses: [{ address: '192.168.1.10', mask: '255.255.255.0' }], gateway: '192.168.1.254', enabled: true }],
      links: [{ port: 'FastEthernet0', peerId: 's1', peerPort: 'Fa0/1' }],
    },
  ];

  assert.deepEqual(devices[0].interfaces[0].addresses[1], { address: '192.168.1.254', mask: '', virtual: true });
  assert.deepEqual(reviewNetwork(devices), []);
});

// Un equipo como lo arma model.js a partir de su configuración.
function configured(id, category, runningConfig, links = []) {
  const interfaces = readInterfaces(runningConfig);
  return {
    id, category, runningConfig, interfaces, links,
    vlans: readVlans(runningConfig, interfaces),
    routes: readRoutes(runningConfig),
    routing: readRoutingProtocols(runningConfig, interfaces),
    accessLists: readAccessLists(runningConfig, interfaces),
    pools: readDhcpPools(runningConfig),
  };
}

test('avisa cuando un cable entre 2 switches une VLAN distintas', () => {
  const port = 'FastEthernet0/1';
  const found = (near, far) => reviewNetwork([['a', 'b', near], ['b', 'a', far]]
    .map(([id, peerId, lines]) => configured(id, 'switch', [`interface ${port}`, ...lines, '!'], [{ port, peerId, peerPort: port }])));
  const trunk = [' switchport mode trunk'];
  const native = [...trunk, ' switchport trunk native vlan 99'];
  const access = (vlan) => [` switchport access vlan ${vlan}`, ' switchport mode access'];

  assert.deepEqual(found(native, trunk), [{ kind: 'vlan', devices: ['a', 'b'], port, vlan: '99', peerPort: port, peerVlan: '1' }]);
  assert.deepEqual(found(access(10), access(20)), [{ kind: 'vlan', devices: ['a', 'b'], port, vlan: '10', peerPort: port, peerVlan: '20' }]);
  assert.equal(found(access(10), []).length, 1, 'sin configurar, un puerto es de la VLAN 1');
  assert.deepEqual(found(native, native), []);
  assert.deepEqual(found(native, access(10)), [], 'con una sola punta en tronco no se sabe en qué quedan');
  assert.deepEqual(found(access(10), [' no switchport', ' ip address 10.0.0.1 255.255.255.0']), [], 'un puerto con dirección no es de una VLAN');
});

test('avisa de una ruta con un salto inalcanzable, de una lista sin reglas y de un DHCP con la puerta de enlace afuera', () => {
  const found = (...lines) => reviewNetwork([configured('r', 'router', [
    'interface GigabitEthernet0/0', ' ip address 192.168.1.1 255.255.255.0', ...lines,
  ])]);
  const route = 'ip route 10.0.0.0 255.0.0.0 192.168.5.1';

  assert.deepEqual(found('!', route), [{ kind: 'route', devices: ['r'], network: '10.0.0.0/8', address: '192.168.5.1' }]);
  assert.deepEqual(found('!', 'ip route 0.0.0.0 0.0.0.0 192.168.5.1')[0].network, '0.0.0.0 0.0.0.0');
  assert.deepEqual(found('!', 'ip route 10.0.0.0 255.0.0.0 192.168.1.2', 'ip route 172.16.0.0 255.255.0.0 Serial0/0/0'), []);
  assert.deepEqual(found('!', route, 'ip route 192.168.5.0 255.255.255.0 192.168.1.2'), [], 'otra ruta alcanza el salto');
  assert.deepEqual(found('!', 'router ospf 1', ' network 192.168.1.0 0.0.0.255 area 0', '!', route), [], 'lo puede aprender por OSPF');
  assert.deepEqual(found('interface GigabitEthernet0/1', ' ip address dhcp', '!', route), [], 'no se sabe qué red le dan por DHCP');

  assert.deepEqual(found(' ip access-group 101 in', '!'), [{ kind: 'accessList', devices: ['r'], list: '101', port: 'GigabitEthernet0/0' }]);
  assert.deepEqual(found(' ip access-group 101 in', '!', 'access-list 101 permit ip any any'), []);
  assert.deepEqual(found(' ip access-group WEB in', '!', 'ip access-list extended WEB', ' 10 permit tcp any any eq www'), [], 'IOS XE numera las reglas');

  const pool = (gateway) => found('!', 'ip dhcp pool VENTAS', ' network 192.168.1.0 255.255.255.0', ` default-router ${gateway}`);
  assert.deepEqual(pool('192.168.10.1'), [{ kind: 'pool', devices: ['r'], gateway: '192.168.10.1', network: '192.168.1.0/24' }]);
  assert.deepEqual(pool('192.168.1.1'), []);
});

test('un ASA nombra la interfaz antes del destino de la ruta, y un prefijo IPv6 que empieza con letra no es una interfaz', () => {
  assert.deepEqual(readRoutes([
    'route outside 0.0.0.0 0.0.0.0 203.0.113.1 1',
    'ipv6 route outside ::/0 2001:db8::225',
    'ipv6 route fd00::/8 2001:db8::1',
  ]), [
    { destination: '0.0.0.0', mask: '0.0.0.0', via: '203.0.113.1', distance: '' },
    { destination: '::/0', mask: '', via: '2001:db8::225', distance: '' },
    { destination: 'fd00::/8', mask: '', via: '2001:db8::1', distance: '' },
  ]);
});

test('un tronco en un switch sin VLAN propias se ve en la VLAN 1', () => {
  const config = ['interface FastEthernet0/1', ' switchport mode trunk', '!', 'interface FastEthernet0/2', '!'];
  const vlans = readVlans(config, readInterfaces(config), [{ id: '1', name: 'default' }]);
  assert.deepEqual(vlans.map((vlan) => [vlan.id, vlan.name, vlan.trunks]), [['1', 'default', ['FastEthernet0/1']]]);
  const plain = ['interface FastEthernet0/1', '!'];
  assert.deepEqual(readVlans(plain, readInterfaces(plain), [{ id: '1', name: 'default' }]), []);
});
