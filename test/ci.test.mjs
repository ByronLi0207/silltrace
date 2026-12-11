import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('CI discovers all Python test suites', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.ok(
    /^ +run: .+ -m unittest discover -s test -p '\*_test\.py'(?: |\r?$)/m.test(workflow),
    'CI must use unittest discovery for every test/*_test.py suite.',
  );
});
