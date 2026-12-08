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
import { collectSecondaryRelayUrls } from '../src/utils/localOnlyHotspot.ts';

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

test('buildAndroidRelaySmartUrl appends ephemeral Wi-Fi credentials to relay URL', () => {
  const url = buildAndroidRelaySmartUrl(
    'http://192.168.43.1:8088',
    'AndroidShare_912',
    'xy78ab90'
  );
  assert.equal(url, 'http://192.168.43.1:8088/?ssid=AndroidShare_912&pass=xy78ab90');
});

test('getInitialNativeHubOriginInput never defaults to fake 192.168.1.1:3000 and preserves explicit relay port 8088', () => {
  assert.equal(getInitialNativeHubOriginInput(''), '');
  assert.equal(getInitialNativeHubOriginInput('   '), '');
  assert.equal(getInitialNativeHubOriginInput('192.168.43.1:8088'), 'http://192.168.43.1:8088');
  assert.equal(normalizeHubOriginInput('192.168.137.1'), 'http://192.168.137.1:3000');
});

test('collectSecondaryRelayUrls excludes primary URL and deduplicates alternative IPs', () => {
  assert.deepEqual(
    collectSecondaryRelayUrls('http://192.168.43.1:8088/', [
      'http://192.168.43.1:8088',
      'http://192.168.1.24:8088',
      'http://192.168.1.24:8088/',
      'http://192.168.49.1:8088',
    ]),
    ['http://192.168.1.24:8088', 'http://192.168.49.1:8088']
  );
  assert.deepEqual(collectSecondaryRelayUrls('http://192.168.43.1:8088', undefined), []);
});

