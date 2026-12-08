import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyActiveHotspotDiagnostic,
  buildNetworkDiagnosticSummary,
  classifyInterface,
  isPrivateIPv4,
  isVirtualInterfaceName,
  resolveShareableBaseUrl,
} from '../server/networkDiagnostic.ts';

test('isPrivateIPv4 distinguishes LAN addresses from loopback and public IPs', () => {
  assert.equal(isPrivateIPv4('192.168.1.42'), true);
  assert.equal(isPrivateIPv4('10.42.0.1'), true);
  assert.equal(isPrivateIPv4('172.20.10.1'), true);
  assert.equal(isPrivateIPv4('127.0.0.1'), false);
  assert.equal(isPrivateIPv4('169.254.8.1'), false);
  assert.equal(isPrivateIPv4('8.8.8.8'), false);
});

test('isVirtualInterfaceName excludes Docker, VPN, AWDL, and VM adapters', () => {
  assert.equal(isVirtualInterfaceName('docker0'), true);
  assert.equal(isVirtualInterfaceName('utun3'), true);
  assert.equal(isVirtualInterfaceName('awdl0'), true);
  assert.equal(isVirtualInterfaceName('vboxnet0'), true);
  assert.equal(isVirtualInterfaceName('vEthernet (WSL)'), true);
  assert.equal(isVirtualInterfaceName('en0'), false);
  assert.equal(isVirtualInterfaceName('wlan0'), false);
  assert.equal(isVirtualInterfaceName('bridge100'), false);
});

test('buildNetworkDiagnosticSummary detects 5 GHz optimal mode vs 2.4 GHz P2P reinforced mode', () => {
  const diag5g = buildNetworkDiagnosticSummary(
    [
      {
        name: 'wlan0',
        address: '192.168.137.1',
        mac: 'aa:bb:cc:dd:ee:01',
        internal: false,
        family: 'IPv4',
        isWireless: true,
        linkSpeedMbps: 866,
      },
    ],
    3000,
    'prof-laptop',
    'win32'
  );
  assert.equal(diag5g.hasReachableLan, true);
  assert.equal(diag5g.band, '5ghz');
  assert.equal(diag5g.p2pReinforced, false);
  assert.match(diag5g.headline, /5 GHz/);
  assert.equal(diag5g.hubUrl, 'http://192.168.137.1:3000');

  const diag24g = buildNetworkDiagnosticSummary(
    [
      {
        name: 'wlp2s0',
        address: '192.168.1.18',
        mac: 'aa:bb:cc:dd:ee:02',
        internal: false,
        family: 'IPv4',
        isWireless: true,
        linkSpeedMbps: 144,
      },
    ],
    3000,
    'old-pc',
    'linux'
  );
  assert.equal(diag24g.hasReachableLan, true);
  assert.equal(diag24g.band, '2.4ghz');
  assert.equal(diag24g.p2pReinforced, true);
  assert.match(diag24g.headline, /2,4 GHz/);
  assert.match(diag24g.headline, /P2P renforcé/);
});

test('buildNetworkDiagnosticSummary flags hasReachableLan=false when offline with only loopback/virtual/APIPA', () => {
  const diagOffline = buildNetworkDiagnosticSummary(
    [
      {
        name: 'lo0',
        address: '127.0.0.1',
        mac: '00:00:00:00:00:00',
        internal: true,
        family: 'IPv4',
      },
      {
        name: 'docker0',
        address: '172.17.0.1',
        mac: '02:42:ac:11:00:01',
        internal: false,
        family: 'IPv4',
      },
      {
        name: 'utun2',
        address: '10.8.0.2',
        mac: '00:00:00:00:00:00',
        internal: false,
        family: 'IPv4',
      },
      {
        name: 'en0',
        address: '169.254.12.34',
        mac: 'aa:bb:cc:dd:ee:03',
        internal: false,
        family: 'IPv4',
      },
    ],
    3000,
    'macbook-offline',
    'darwin'
  );
  assert.equal(diagOffline.hasReachableLan, false);
  assert.match(diagOffline.headline, /Aucun réseau Wi-Fi/);
});

test('resolveShareableBaseUrl NEVER encodes localhost when a real LAN IP is available', () => {
  const diag = buildNetworkDiagnosticSummary(
    [
      {
        name: 'en0',
        address: '192.168.1.42',
        mac: 'aa:bb:cc:dd:ee:04',
        internal: false,
        family: 'IPv4',
      },
      {
        name: 'bridge100',
        address: '192.168.2.1',
        mac: 'aa:bb:cc:dd:ee:05',
        internal: false,
        family: 'IPv4',
      },
    ],
    3000,
    'macbook',
    'darwin'
  );

  // Hotspot bridge100 ranks above en0 Wi-Fi
  assert.equal(diag.primaryIp, '192.168.2.1');
  // Host opened http://localhost:3000 -> QR MUST use LAN/Hotspot IP, NEVER localhost!
  assert.equal(resolveShareableBaseUrl(diag, 'http://localhost:3000'), 'http://192.168.2.1:3000');
  assert.equal(resolveShareableBaseUrl(diag, 'http://127.0.0.1:3000'), 'http://192.168.2.1:3000');
  // Host explicitly picks en0 IP -> QR switches to 192.168.1.42
  assert.equal(
    resolveShareableBaseUrl(diag, 'http://localhost:3000', '192.168.1.42'),
    'http://192.168.1.42:3000'
  );
  // Cloud preview HTTPS origin is preserved when not localhost
  assert.equal(
    resolveShareableBaseUrl(diag, 'https://example-preview.run.app'),
    'https://example-preview.run.app'
  );
});

test('classifyInterface identifies macOS en0 as Wi-Fi and eth0 as Ethernet', () => {
  const macWifi = classifyInterface(
    {
      name: 'en0',
      address: '192.168.1.20',
      mac: '00:11:22:33:44:55',
      internal: false,
      family: 'IPv4',
    },
    'darwin'
  );
  assert.equal(macWifi.kind, 'wifi');
  assert.equal(macWifi.band, '5ghz');

  const eth = classifyInterface(
    {
      name: 'eth0',
      address: '192.168.0.10',
      mac: '00:11:22:33:44:55',
      internal: false,
      family: 'IPv4',
      linkSpeedMbps: 1000,
    },
    'linux'
  );
  assert.equal(eth.kind, 'ethernet');
  assert.equal(eth.band, 'ethernet');
  assert.equal(eth.estimatedMbps, 1000);

  const frWinSoftAp = classifyInterface(
    {
      name: 'Connexion au réseau local* 12',
      address: '192.168.137.1',
      mac: '00:11:22:33:44:66',
      internal: false,
      family: 'IPv4',
    },
    'win32'
  );
  assert.equal(frWinSoftAp.kind, 'hotspot');
});

test('applyActiveHotspotDiagnostic advertises 192.168.137.1 immediately when Windows Wi-Fi Direct AP is pending, then switches to real adapter', () => {
  const baseDiag = buildNetworkDiagnosticSummary(
    [
      {
        name: 'Wi-Fi',
        address: '192.168.1.45',
        mac: 'aa:bb:cc:dd:ee:10',
        internal: false,
        family: 'IPv4',
      },
    ],
    3000,
    'prof-win11',
    'win32'
  );

  const hotspotState = {
    status: 'hotspot_active' as const,
    mode: 'wifi_direct_ap' as const,
    ssid: 'DIRECT-CM-ABCD',
    password: 'PASS12345678',
    bandHint: '5 GHz',
    message: 'Actif',
    canAutoToggle: true,
    canOpenOsSettings: true,
    startedByApp: true,
    ephemeral: true,
    firewallReady: false,
    wifiQrDataUrl: null,
    platform: 'win32',
    updatedAt: new Date().toISOString(),
  };

  // Before Windows brings up Connexion au réseau local*, primaryIp MUST NOT stay on unreachable home Wi-Fi 192.168.1.45
  const pendingDiag = applyActiveHotspotDiagnostic(baseDiag, hotspotState);
  assert.equal(pendingDiag.primaryIp, '192.168.137.1');
  assert.equal(pendingDiag.hubUrl, 'http://192.168.137.1:3000');
  assert.equal(pendingDiag.hotspotIpPending, true);
  assert.equal(pendingDiag.interfaces.length, 2);

  // Once Windows assigns the real SoftAP adapter IP, hotspotIpPending flips to false
  const withRealAdapter = buildNetworkDiagnosticSummary(
    [
      {
        name: 'Wi-Fi',
        address: '192.168.1.45',
        mac: 'aa:bb:cc:dd:ee:10',
        internal: false,
        family: 'IPv4',
      },
      {
        name: 'Connexion au réseau local* 12',
        address: '192.168.137.1',
        mac: 'aa:bb:cc:dd:ee:11',
        internal: false,
        family: 'IPv4',
      },
    ],
    3000,
    'prof-win11',
    'win32'
  );
  const resolvedDiag = applyActiveHotspotDiagnostic(withRealAdapter, hotspotState);
  assert.equal(resolvedDiag.primaryIp, '192.168.137.1');
  assert.equal(resolvedDiag.hotspotIpPending, false);
  assert.equal(resolvedDiag.apIsolationRisk, false);
});

test('buildNetworkDiagnosticSummary filters VPN/tunnel/Bluetooth NICs, prefers Wi-Fi over secondary Ethernet, and flags apIsolationRisk on 10.20.x.x', () => {
  assert.equal(isVirtualInterfaceName('CloudflareWARP'), true);
  assert.equal(isVirtualInterfaceName('Connexion réseau Bluetooth'), true);
  assert.equal(isVirtualInterfaceName('OpenVPN Wintun'), true);

  const diagWifiVsTunnel = buildNetworkDiagnosticSummary(
    [
      {
        name: 'OpenVPN Wintun',
        address: '10.20.0.191',
        mac: '00:11:22:33:44:70',
        internal: false,
        family: 'IPv4',
      },
      {
        name: 'Ethernet 2',
        address: '10.20.5.191',
        mac: '00:11:22:33:44:71',
        internal: false,
        family: 'IPv4',
      },
      {
        name: 'Wi-Fi',
        address: '192.168.1.50',
        mac: '00:11:22:33:44:72',
        internal: false,
        family: 'IPv4',
      },
    ],
    3000,
    'host-win11',
    'win32'
  );

  // Tunnel excluded and Wi-Fi preferred over secondary Ethernet
  assert.equal(diagWifiVsTunnel.primaryIp, '192.168.1.50');
  assert.equal(diagWifiVsTunnel.apIsolationRisk, false);

  const diagCampus = buildNetworkDiagnosticSummary(
    [
      {
        name: 'Wi-Fi',
        address: '10.20.12.191',
        mac: '00:11:22:33:44:73',
        internal: false,
        family: 'IPv4',
      },
    ],
    3000,
    'host-campus',
    'win32'
  );
  assert.equal(diagCampus.primaryIp, '10.20.12.191');
  assert.equal(diagCampus.apIsolationRisk, true);
});
