import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildMobileHubJoinUrl,
  formatMobileHubAccessBadge,
  generateMobileHubPin,
  normalizeMobileHubName,
  sanitizeMobileHubPin,
} from '../src/utils/mobileHub.ts';
import {
  hasAndroidRelayStatusChanged,
  type AndroidRelayServerStatus,
} from '../src/utils/localOnlyHotspot.ts';

test('normalizeMobileHubName cleans whitespace, newlines, enforces 48 chars, and falls back', () => {
  assert.equal(normalizeMobileHubName(''), 'Hub Mobile ClassMesh');
  assert.equal(normalizeMobileHubName('   \n  '), 'Hub Mobile ClassMesh');
  assert.equal(normalizeMobileHubName('  Salle\nInfo 204  '), 'Salle Info 204');
  assert.equal(normalizeMobileHubName('A'.repeat(60)).length, 48);
});

test('sanitizeMobileHubPin and generateMobileHubPin produce valid numeric PINs', () => {
  assert.equal(sanitizeMobileHubPin(null), null);
  assert.equal(sanitizeMobileHubPin('123'), null);
  assert.equal(sanitizeMobileHubPin('48 29 10'), '482910');
  assert.equal(sanitizeMobileHubPin('987654321'), '987654');

  for (let i = 0; i < 10; i += 1) {
    const pin = generateMobileHubPin();
    assert.match(pin, /^\d{6}$/);
  }
});

test('buildMobileHubJoinUrl embeds optional PIN and Wi-Fi credentials cleanly', () => {
  assert.equal(buildMobileHubJoinUrl(''), '');
  assert.equal(
    buildMobileHubJoinUrl('http://192.168.43.1:33455'),
    'http://192.168.43.1:33455'
  );
  const withPin = new URL(
    buildMobileHubJoinUrl('http://192.168.1.42:33455', { pin: '482910' })
  );
  assert.equal(withPin.origin, 'http://192.168.1.42:33455');
  assert.equal(withPin.searchParams.get('pin'), '482910');

  const withWifiAndPin = new URL(
    buildMobileHubJoinUrl('http://192.168.43.1:33455', {
      ssid: 'DIRECT-CM-TEL',
      password: 'secret',
      pin: '123456',
    })
  );
  assert.equal(withWifiAndPin.searchParams.get('pin'), '123456');
  assert.equal(withWifiAndPin.searchParams.get('ssid'), 'DIRECT-CM-TEL');
  assert.equal(withWifiAndPin.searchParams.get('pass'), 'secret');

  assert.equal(formatMobileHubAccessBadge(null), 'Accès libre (sans PIN)');
  assert.equal(formatMobileHubAccessBadge('482910'), 'PIN requis : 482910');
});

test('hasAndroidRelayStatusChanged detects Mobile Hub metadata and download counter updates', () => {
  const base: AndroidRelayServerStatus & { urlQrDataUrl?: string | null } = {
    running: true,
    hubName: 'Salle 204',
    pinRequired: false,
    ip: '192.168.1.50',
    port: 33455,
    url: 'http://192.168.1.50:33455',
    filesCount: 1,
    connectedClientsCount: 2,
    totalDownloads: 1,
    totalBytesServed: 1024,
    urlQrDataUrl: 'data:image/png;base64,abc',
    files: [{ id: 'f1', name: 'Cours.pdf', size: 1024, sha256: 'abc', downloadsCount: 1 }],
  };

  assert.equal(hasAndroidRelayStatusChanged(base, { ...base, files: [{ ...base.files[0] }] }), false);
  assert.equal(hasAndroidRelayStatusChanged(base, { ...base, hubName: 'Labo Chimie' }), true);
  assert.equal(hasAndroidRelayStatusChanged(base, { ...base, pinRequired: true }), true);
  assert.equal(hasAndroidRelayStatusChanged(base, { ...base, connectedClientsCount: 3 }), true);
  assert.equal(hasAndroidRelayStatusChanged(base, { ...base, totalDownloads: 2 }), true);
  assert.equal(hasAndroidRelayStatusChanged(base, { ...base, totalBytesServed: 2048 }), true);
  assert.equal(
    hasAndroidRelayStatusChanged(base, {
      ...base,
      files: [{ ...base.files[0], downloadsCount: 2 }],
    }),
    true
  );
});
