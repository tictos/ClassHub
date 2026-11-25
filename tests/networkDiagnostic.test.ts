import test from 'node:test';
import assert from 'node:assert/strict';
import {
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
});
