import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAndroidRelaySmartUrl,
  buildSmartJoinUrl,
  parseSmartJoinPayload,
} from '../src/utils/smartJoin.ts';
import {
  getInitialNativeHubOriginInput,
  normalizeHubOriginInput,
} from '../src/utils/hubOrigin.ts';
import {
  DEFAULT_ANDROID_RELAY_PORT,
  collectSecondaryRelayUrls,
  formatAndroidRelayUrlOrPending,
  hasAndroidRelayStatusChanged,
  shouldPollAndroidRelayIp,
} from '../src/utils/localOnlyHotspot.ts';
import {
  buildRelayHubName,
  requiresHotspotCreationForRelay,
} from '../src/utils/cascadeRelay.ts';

test('buildSmartJoinUrl embeds Wi-Fi SSID & pass in smartUrl while keeping displayUrl clean', () => {
  const result = buildSmartJoinUrl({
    baseUrl: 'http://192.168.137.1:3000',
    openAccess: true,
    ssid: 'DIRECT-CM-4821',
    password: 'ClassMesh99',
  });

  assert.equal(result.displayUrl, 'http://192.168.137.1:3000/?join=auto');
  assert.equal(
    result.smartUrl,
    'http://192.168.137.1:3000/?join=auto&ssid=DIRECT-CM-4821&pass=ClassMesh99'
  );
});

test('buildSmartJoinUrl includes PIN when openAccess is disabled', () => {
  const result = buildSmartJoinUrl({
    baseUrl: 'http://192.168.1.40:3000/',
    openAccess: false,
    classPin: '482910',
    ssid: 'ClassMesh-Salle',
    password: '',
  });

  assert.equal(result.displayUrl, 'http://192.168.1.40:3000/?join=1&pin=482910');
  assert.equal(
    result.smartUrl,
    'http://192.168.1.40:3000/?join=1&pin=482910&ssid=ClassMesh-Salle'
  );
});

test('parseSmartJoinPayload extracts hybrid Hub URL with openAccess + Wi-Fi credentials', () => {
  const parsed = parseSmartJoinPayload(
    'http://192.168.137.1:3000/?join=auto&ssid=DIRECT-CM-1234&pass=Secret%2199'
  );

  assert.ok(parsed);
  assert.equal(parsed.kind, 'hub_url');
  if (parsed.kind === 'hub_url') {
    assert.equal(parsed.hubOrigin, 'http://192.168.137.1:3000');
    assert.equal(parsed.joinMode, 'auto');
    assert.equal(parsed.pin, null);
    assert.equal(parsed.ssid, 'DIRECT-CM-1234');
    assert.equal(parsed.password, 'Secret!99');
    assert.equal(parsed.cleanUrl, 'http://192.168.137.1:3000/?join=auto');
  }
});

test('parseSmartJoinPayload handles bare IP:port typed manually by a client', () => {
  const parsed = parseSmartJoinPayload('192.168.137.1:3000');
  assert.ok(parsed);
  assert.equal(parsed.kind, 'hub_url');
  if (parsed.kind === 'hub_url') {
    assert.equal(parsed.hubOrigin, 'http://192.168.137.1:3000');
    assert.equal(parsed.joinMode, 'direct');
    assert.equal(parsed.ssid, null);
    assert.equal(parsed.password, null);
  }
});

test('parseSmartJoinPayload parses standard escaped WIFI QR payload', () => {
  const parsed = parseSmartJoinPayload('WIFI:T:WPA;S:Salle\\;204;P:Pass\\:1234;;');
  assert.ok(parsed);
  assert.equal(parsed.kind, 'wifi_only');
  if (parsed.kind === 'wifi_only') {
    assert.equal(parsed.ssid, 'Salle;204');
    assert.equal(parsed.password, 'Pass:1234');
  }
});

test('parseSmartJoinPayload rejects invalid random text and truncated 3-octet IPs', () => {
  assert.equal(parseSmartJoinPayload('bonjour'), null);
  assert.equal(parseSmartJoinPayload(''), null);
  assert.equal(parseSmartJoinPayload('http://10.20.191:3000/?join=auto'), null);
  assert.equal(parseSmartJoinPayload('10.20.191:3000'), null);
});

test('Android relay defaults to port 33455, supports per-device dynamic IPs, and never fakes 192.168.43.1 while pending', () => {
  assert.equal(DEFAULT_ANDROID_RELAY_PORT, 33455);

  const pendingStatus = {
    running: true,
    ip: '',
    ipPending: true,
    port: DEFAULT_ANDROID_RELAY_PORT,
    url: '',
    filesCount: 0,
    files: [],
  };
  assert.equal(shouldPollAndroidRelayIp(pendingStatus), true);
  assert.equal(
    formatAndroidRelayUrlOrPending(pendingStatus),
    'Détection de l’adresse locale… (port 33455)'
  );

  // Two phones get different dynamic IPs while keeping fixed port 33455
  const phoneA = {
    running: true,
    ip: '192.168.174.12',
    ipPending: false,
    port: DEFAULT_ANDROID_RELAY_PORT,
    url: 'http://192.168.174.12:33455',
    filesCount: 0,
    files: [],
  };
  const phoneB = {
    running: true,
    ip: '10.92.41.5',
    ipPending: false,
    port: DEFAULT_ANDROID_RELAY_PORT,
    url: 'http://10.92.41.5:33455',
    filesCount: 0,
    files: [],
  };

  assert.equal(shouldPollAndroidRelayIp(phoneA), false);
  assert.equal(hasAndroidRelayStatusChanged(pendingStatus, phoneA), true);
  assert.equal(hasAndroidRelayStatusChanged(phoneA, phoneB), true);
  assert.equal(hasAndroidRelayStatusChanged(phoneA, { ...phoneA }), false);

  const smartUrl = buildAndroidRelaySmartUrl(
    phoneA.url,
    'AndroidShare_912',
    'xy78ab90'
  );
  assert.equal(smartUrl, 'http://192.168.174.12:33455/?ssid=AndroidShare_912&pass=xy78ab90');
});

test('getInitialNativeHubOriginInput never defaults to fake 192.168.1.1:3000 and preserves explicit relay port 33455', () => {
  assert.equal(getInitialNativeHubOriginInput(''), '');
  assert.equal(getInitialNativeHubOriginInput('   '), '');
  assert.equal(getInitialNativeHubOriginInput('192.168.174.12:33455'), 'http://192.168.174.12:33455');
  assert.equal(normalizeHubOriginInput('192.168.137.1'), 'http://192.168.137.1:3000');
});


test('collectSecondaryRelayUrls excludes primary URL and deduplicates alternative IPs', () => {
  assert.deepEqual(
    collectSecondaryRelayUrls('http://192.168.174.12:33455/', [
      'http://192.168.174.12:33455',
      'http://192.168.1.24:33455',
      'http://192.168.1.24:33455/',
      'http://192.168.49.1:33455',
    ]),
    ['http://192.168.1.24:33455', 'http://192.168.49.1:33455']
  );
  assert.deepEqual(collectSecondaryRelayUrls('http://192.168.174.12:33455', undefined), []);
});

test('Same-Wi-Fi relay mode skips hotspot creation and avoids embedding forced Wi-Fi credentials in QR URLs', () => {
  assert.equal(requiresHotspotCreationForRelay('same_wifi'), false);
  assert.equal(requiresHotspotCreationForRelay('ephemeral_wifi'), true);
  assert.equal(buildRelayHubName('Nadia', 2), 'Relais Vague 2 — Nadia');

  // Same-Wi-Fi relay: QR encodes plain http://<ip>:33455 without ssid/pass parameters
  assert.equal(
    buildAndroidRelaySmartUrl('http://192.168.1.42:33455/'),
    'http://192.168.1.42:33455'
  );
  assert.equal(
    buildAndroidRelaySmartUrl('http://192.168.1.42:33455', null, null),
    'http://192.168.1.42:33455'
  );
});


