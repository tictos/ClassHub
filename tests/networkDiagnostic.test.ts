import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNetworkDiagnosticSummary,
  classifyInterface,
  isPrivateIPv4,
} from '../server/networkDiagnostic.ts';

test('isPrivateIPv4 distinguishes LAN addresses from loopback and public IPs', () => {
  assert.equal(isPrivateIPv4('192.168.1.42'), true);
  assert.equal(isPrivateIPv4('10.42.0.1'), true);
  assert.equal(isPrivateIPv4('172.20.10.1'), true);
  assert.equal(isPrivateIPv4('127.0.0.1'), false);
  assert.equal(isPrivateIPv4('8.8.8.8'), false);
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
  assert.equal(diag24g.band, '2.4ghz');
  assert.equal(diag24g.p2pReinforced, true);
  assert.match(diag24g.headline, /2,4 GHz/);
  assert.match(diag24g.headline, /P2P renforcé/);
});

test('classifyInterface identifies Ethernet interfaces accurately', () => {
  const eth = classifyInterface({
    name: 'eth0',
    address: '192.168.0.10',
    mac: '00:11:22:33:44:55',
    internal: false,
    family: 'IPv4',
    linkSpeedMbps: 1000,
  });
  assert.equal(eth.kind, 'ethernet');
  assert.equal(eth.band, 'ethernet');
  assert.equal(eth.estimatedMbps, 1000);
});
