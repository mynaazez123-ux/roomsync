import test from 'node:test'; import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs';
const load = l => JSON.parse(readFileSync(new URL(`../src/i18n/${l}.json`, import.meta.url), 'utf8'));
test('en and es have identical keys', () => assert.deepEqual(Object.keys(load('en')).sort(), Object.keys(load('es')).sort()));
