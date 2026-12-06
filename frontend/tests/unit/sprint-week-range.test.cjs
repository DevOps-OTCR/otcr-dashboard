const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const exportsForModule = {};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(
  __dirname + '/../../lib/sprint-deadlines.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText, { exports: exportsForModule });
const { formatSprintWeekRange } = exportsForModule;

test('formats UTC calendar-day labels without a one-day local shift', () => {
  assert.equal(
    formatSprintWeekRange('2026-12-07T00:00:00.000Z', '2026-12-13T00:00:00.000Z', 'en-US'),
    '12/7/2026 - 12/13/2026',
  );
});

test('formats a range across a year boundary', () => {
  assert.equal(
    formatSprintWeekRange('2026-12-28T00:00:00.000Z', '2027-01-03T00:00:00.000Z', 'en-US'),
    '12/28/2026 - 1/3/2027',
  );
});
