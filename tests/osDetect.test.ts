import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectClientOS,
  inferCategoryFromFilename,
  inferTargetOSFromFilename,
  isFileRecommendedForOS,
} from '../src/utils/osDetect.ts';

test('detectClientOS identifies Windows, macOS, Linux, Android, and iOS user agents', () => {
  assert.equal(detectClientOS('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32'), 'windows');
  assert.equal(detectClientOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)', 'MacIntel'), 'macos');
  assert.equal(detectClientOS('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64'), 'linux');
  assert.equal(detectClientOS('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 'Linux armv81'), 'android');
  assert.equal(detectClientOS('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)', 'iPhone'), 'ios');
});

test('inferTargetOSFromFilename and inferCategoryFromFilename detect installers vs courses', () => {
  assert.equal(inferTargetOSFromFilename('VSCodeSetup-x64.exe'), 'windows');
  assert.equal(inferTargetOSFromFilename('Python-3.12.dmg'), 'macos');
  assert.equal(inferTargetOSFromFilename('docker-desktop.deb'), 'linux');
  assert.equal(inferTargetOSFromFilename('ClassLab.apk'), 'android');
  assert.equal(inferTargetOSFromFilename('Cours_Reseau.pdf'), 'all');

  assert.equal(inferCategoryFromFilename('Python-3.12.dmg'), 'software');
  assert.equal(inferCategoryFromFilename('TP_Sources.zip'), 'archive');
  assert.equal(inferCategoryFromFilename('Cours_Reseau.pdf'), 'course');
});

test('isFileRecommendedForOS highlights matching OS packages', () => {
  assert.equal(isFileRecommendedForOS({ targetOs: 'windows', category: 'software' }, 'windows'), true);
  assert.equal(isFileRecommendedForOS({ targetOs: 'macos', category: 'software' }, 'windows'), false);
});
