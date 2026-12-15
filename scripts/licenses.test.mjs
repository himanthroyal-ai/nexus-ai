import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPermissive, licenseProblems } from './licenses.mjs';

test('reads SPDX expressions: a choice of OR, every part of AND, grouped', () => {
  assert.equal(isPermissive('MIT'), true);
  assert.equal(isPermissive('(MIT OR GPL-3.0-or-later)'), true);
  assert.equal(isPermissive('(MIT AND Zlib)'), true);
  assert.equal(isPermissive('Apache-2.0 AND LGPL-3.0-or-later'), false);
  assert.equal(isPermissive('GPL-3.0-only'), false);
  assert.equal(isPermissive('AGPL-3.0-or-later'), false);
  assert.equal(isPermissive('SSPL-1.0'), false);
  assert.equal(isPermissive('(GPL-2.0 OR (MIT AND ISC))'), true);
  assert.equal(isPermissive('(GPL-2.0 OR (MIT AND LGPL-2.1))'), false);
  assert.equal(isPermissive('Unknown'), false);
  assert.equal(isPermissive(''), false);
  assert.equal(isPermissive('(MIT'), false);
  assert.equal(isPermissive('MIT OR'), false);
});

test('names each package that fails, and lets the pinned exceptions through', () => {
  const listing = {
    MIT: [{ name: 'left-pad', versions: ['1.0.0'] }],
    'GPL-3.0': [{ name: 'copyleft', versions: ['2.0.0', '2.1.0'] }],
    'Apache-2.0 AND LGPL-3.0-or-later': [
      { name: '@img/sharp-win32-x64', versions: ['0.34.0'] },
      { name: 'other-native', versions: ['1.0.0'] },
    ],
  };
  assert.deepEqual(licenseProblems(listing), [
    'copyleft@2.0.0, 2.1.0: GPL-3.0',
    'other-native@1.0.0: Apache-2.0 AND LGPL-3.0-or-later',
  ]);
});
