import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { detectAppInstalledAsync, isAppInstalledSync } from '../src/utils/appRuntime.ts';
import {
  buildStoreZipBlob,
  computeCrc32Bytes,
  extractFolderSummary,
  sanitizeZipPath,
} from '../src/utils/folderArchive.ts';

test('isAppInstalledSync and detectAppInstalledAsync distinguish standard browsers from installed apps', async () => {
  // Standard desktop/mobile browser -> NOT installed -> show download button
  const plainBrowser = {
    isElectronBridge: false,
    isCapacitorNative: false,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0',
    displayModeStandalone: false,
    iosStandalone: false,
    getInstalledRelatedApps: async () => [],
  };
  assert.equal(isAppInstalledSync(plainBrowser), false);
  assert.equal(await detectAppInstalledAsync(plainBrowser), false);

  // Installed Electron Windows/Desktop app -> installed -> hide download button
  assert.equal(isAppInstalledSync({ ...plainBrowser, isElectronBridge: true }), true);
  assert.equal(
    isAppInstalledSync({
      ...plainBrowser,
      userAgent: 'Mozilla/5.0 ClassMesh Electron/45.5.0 Chrome/134.0.0.0',
    }),
    true
  );

  // Installed Capacitor Android app -> installed -> hide download button
  assert.equal(isAppInstalledSync({ ...plainBrowser, isCapacitorNative: true }), true);

  // Installed standalone PWA -> installed -> hide download button
  assert.equal(isAppInstalledSync({ ...plainBrowser, displayModeStandalone: true }), true);
  assert.equal(isAppInstalledSync({ ...plainBrowser, iosStandalone: true }), true);

  // Chrome detecting installed Android APK via getInstalledRelatedApps()
  assert.equal(
    await detectAppInstalledAsync({
      ...plainBrowser,
      getInstalledRelatedApps: async () => [{ platform: 'play', id: 'org.classmesh.p2p' }],
    }),
    true
  );
});

test('sanitizeZipPath and extractFolderSummary normalize paths and block traversal', () => {
  assert.equal(sanitizeZipPath('..\\..\\secret\\file.txt'), 'secret/file.txt');
  assert.equal(sanitizeZipPath('C:\\Users\\Prof\\TP/main.py'), 'Users/Prof/TP/main.py');

  const summary = extractFolderSummary([
    { relativePath: 'TP_Reseaux/cours.pdf', blob: new Blob(['abc']) },
    { relativePath: 'TP_Reseaux/src/main.py', blob: new Blob(['print(1)']) },
  ]);
  assert.equal(summary.folderName, 'TP_Reseaux');
  assert.equal(summary.archiveName, 'TP_Reseaux.zip');
  assert.equal(summary.fileCount, 2);
  assert.equal(summary.totalBytes, 11);
});

test('buildStoreZipBlob creates a valid UTF-8 ZIP preserving nested subfolders verified by standard zipfile reader', async () => {
  // Known standard IEEE 802.3 CRC32 test vector: CRC32("123456789") === 0xcbf43926
  assert.equal(computeCrc32Bytes(new TextEncoder().encode('123456789')), 0xcbf43926);

  const entries = [
    {
      relativePath: 'TP_Réseaux/docs/résumé.txt',
      blob: new Blob(['Cours complet sur le réseau local hors-ligne.'], { type: 'text/plain' }),
      lastModified: Date.UTC(2026, 4, 10, 9, 30, 0),
    },
    {
      relativePath: 'TP_Réseaux/src/main.py',
      blob: new Blob(['def hello():\n    return "ClassMesh P2P"\n'], { type: 'text/x-python' }),
      lastModified: Date.UTC(2026, 4, 10, 9, 31, 0),
    },
    {
      relativePath: 'TP_Réseaux/empty.txt',
      blob: new Blob([]),
      lastModified: Date.UTC(2026, 4, 10, 9, 32, 0),
    },
  ];

  const progressSteps: number[] = [];
  const zipBlob = await buildStoreZipBlob(entries, {
    onProgress: (processed) => progressSteps.push(processed),
  });
  assert.deepEqual(progressSteps, [1, 2, 3]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'classmesh-zip-test-'));
  const zipPath = path.join(tmpDir, 'TP_Réseaux.zip');
  try {
    const buf = Buffer.from(await zipBlob.arrayBuffer());
    fs.writeFileSync(zipPath, buf);

    const verifiedJson = execFileSync(
      'python3',
      [
        '-c',
        `
import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'r') as zf:
    bad = zf.testzip()
    assert bad is None, f"CRC mismatch on {bad}"
    out = {name: zf.read(name).decode('utf-8') for name in zf.namelist()}
    print(json.dumps(out, ensure_ascii=False))
`,
        zipPath,
      ],
      { encoding: 'utf8' }
    );

    const extracted = JSON.parse(verifiedJson) as Record<string, string>;
    assert.deepEqual(Object.keys(extracted).sort(), [
      'TP_Réseaux/docs/résumé.txt',
      'TP_Réseaux/empty.txt',
      'TP_Réseaux/src/main.py',
    ]);
    assert.equal(
      extracted['TP_Réseaux/docs/résumé.txt'],
      'Cours complet sur le réseau local hors-ligne.'
    );
    assert.equal(extracted['TP_Réseaux/src/main.py'], 'def hello():\n    return "ClassMesh P2P"\n');
    assert.equal(extracted['TP_Réseaux/empty.txt'], '');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
