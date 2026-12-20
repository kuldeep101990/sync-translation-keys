'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  splitNestedKey,
  resolveWritableKeyPath,
  parseTargetMessageCodes,
  extractMessageCodeFromPath,
  compileFilePattern,
  getDuplicateKeysInAnyObject,
  toGeneratedLabelFromLeafKey,
  parseCliOptions,
  collectCandidateTranslationKeys,
  applyToJsonFiles,
  getFallbackSearchFiles,
} = require('../src/index');

const BIN_PATH = path.resolve(__dirname, '..', 'bin', 'sync-translation-keys.js');

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'sync-translation-keys-'));
}

test('splitNestedKey splits valid dotted keys and rejects shallow keys', () => {
  assert.deepEqual(splitNestedKey('common.buttons.save'), {
    path: ['common', 'buttons', 'save'],
    parentPath: ['common', 'buttons'],
    leaf: 'save',
  });
  assert.equal(splitNestedKey('singleKey'), null);
});

test('resolveWritableKeyPath redirects object collisions to _text leaf', () => {
  const data = {
    common: {
      status: {
        active: 'Active',
      },
    },
  };
  const result = resolveWritableKeyPath(data, ['common', 'status']);
  assert.equal(result.collided, true);
  assert.deepEqual(result.keyPath, ['common', 'status_text']);
});

test('parseTargetMessageCodes normalizes codes and handles ALL', () => {
  assert.deepEqual(parseTargetMessageCodes('us, CA, us'), ['US', 'CA']);
  assert.deepEqual(parseTargetMessageCodes('ALL'), []);
  assert.deepEqual(parseTargetMessageCodes(''), []);
});

test('extractMessageCodeFromPath supports default and custom patterns', () => {
  assert.equal(extractMessageCodeFromPath('/a/b/messages_en_us.json'), 'US');
  assert.equal(extractMessageCodeFromPath('/a/b/other.json'), null);

  const custom = compileFilePattern('^i18n_([a-z]{2})\\.json$');
  assert.equal(extractMessageCodeFromPath('/a/b/i18n_fr.json', custom), 'FR');
});

test('getDuplicateKeysInAnyObject detects duplicate keys in nested scopes and BOM', () => {
  const withDupes = '\uFEFF{"a": {"x": 1, "x": 2}, "b": {"y": 1}}';
  assert.deepEqual(getDuplicateKeysInAnyObject(withDupes), ['x']);

  const clean = '{"a": {"x": 1}, "b": {"x": 2}}';
  assert.deepEqual(getDuplicateKeysInAnyObject(clean), []);
});

test('toGeneratedLabelFromLeafKey generates readable labels', () => {
  assert.equal(toGeneratedLabelFromLeafKey('owningConsultant_text'), 'Owning consultant');
  assert.equal(toGeneratedLabelFromLeafKey('calls_to_candidate_2months'), 'Calls to candidate 2 months');
  assert.equal(toGeneratedLabelFromLeafKey('first_name'), 'First name');
});

test('parseCliOptions handles space and equals syntax and boolean flags', () => {
  const parsed = parseCliOptions([
    '--folder', 'region-a',
    '--targets=US,CA',
    '--priority', 'base,default',
    '--messages-dir=locales',
    '--dry-run',
    '--include-all-ts',
  ]);
  assert.equal(parsed.folder, 'region-a');
  assert.equal(parsed.targets, 'US,CA');
  assert.deepEqual(parsed.priority, ['base', 'default']);
  assert.equal(parsed.messagesDir, 'locales');
  assert.equal(parsed.dryRun, true);
  assert.deepEqual(parsed.excludeTs, []);
});

test('end-to-end CLI syncs missing keys with fallbacks, collision handling, and dry-run', () => {
  const tmp = createTempDir();
  try {
    const messagesRoot = path.join(tmp, 'src', 'assets', 'messages');
    const targetDir = path.join(messagesRoot, 'regionA');
    const priorityDir = path.join(messagesRoot, 'default');
    const appDir = path.join(tmp, 'src', 'app');

    fs.mkdirSync(targetDir, { recursive: true });
    fs.mkdirSync(priorityDir, { recursive: true });
    fs.mkdirSync(appDir, { recursive: true });

    const usFile = path.join(targetDir, 'messages_en_US.json');
    const duplicateFile = path.join(targetDir, 'messages_en_DUP.json');
    const fallbackFile = path.join(priorityDir, 'messages_en_BASE.json');

    fs.writeFileSync(
      usFile,
      `${JSON.stringify({
        common: {
          title: 'Home',
          nested: { child: 'Child' },
        },
      }, null, 2)}\n`,
    );
    fs.writeFileSync(duplicateFile, '{"common": {"a": "1", "a": "2"}}');
    fs.writeFileSync(
      fallbackFile,
      `${JSON.stringify({
        common: {
          fromFallback: 'Fallback Value',
        },
      }, null, 2)}\n`,
    );

    fs.writeFileSync(
      path.join(appDir, 'view.html'),
      `<div>{{ 'common.fromFallback' | translate }} {{ 'common.nested' | translate }} {{ 'common.owningConsultant_text' | translate }} {{ 'missingParent.skipMe' | translate }}</div>`,
    );
    fs.writeFileSync(
      path.join(appDir, 'grid.config.ts'),
      `export const cols = [{ column: 'common.tableHeader' }];`,
    );
    fs.writeFileSync(
      path.join(appDir, 'ignored.component.ts'),
      `export const cols = [{ column: 'common.ignoredInComponent' }];`,
    );

    // Dry-run should not modify file
    const dryRunOut = execFileSync(
      process.execPath,
      [BIN_PATH, '--cwd', tmp, '--folder', 'regionA', '--targets', 'ALL', '--priority', 'default', '--dry-run'],
      { encoding: 'utf8' },
    );
    assert.match(dryRunOut, /Dry Run/);
    const afterDryRun = JSON.parse(fs.readFileSync(usFile, 'utf8'));
    assert.equal(afterDryRun.common.fromFallback, undefined);

    // Real run updates US file and skips DUP file
    const realOut = execFileSync(
      process.execPath,
      [BIN_PATH, '--cwd', tmp, '--folder', 'regionA', '--targets', 'ALL', '--priority', 'default'],
      { encoding: 'utf8' },
    );
    assert.match(realOut, /Files skipped due to duplicate keys in object scope: 1/);

    const updated = JSON.parse(fs.readFileSync(usFile, 'utf8'));
    assert.equal(updated.common.fromFallback, 'Fallback Value');
    assert.equal(updated.common.nested_text, 'Nested');
    assert.equal(updated.common.owningConsultant_text, 'Owning consultant');
    assert.equal(updated.common.tableHeader, 'Table header');
    assert.equal(updated.common.ignoredInComponent, undefined);
    assert.equal(updated.missingParent, undefined);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('collectCandidateTranslationKeys respects excluded TS suffixes and getFallbackSearchFiles honors priority', () => {
  const tmp = createTempDir();
  try {
    const messagesRoot = path.join(tmp, 'src', 'assets', 'messages');
    const aDir = path.join(messagesRoot, 'alpha');
    const pDir = path.join(messagesRoot, 'primary');
    fs.mkdirSync(aDir, { recursive: true });
    fs.mkdirSync(pDir, { recursive: true });
    fs.writeFileSync(path.join(aDir, 'messages_en_A.json'), '{}');
    fs.writeFileSync(path.join(pDir, 'messages_en_P.json'), '{}');

    const fallbackOrder = getFallbackSearchFiles(aDir, messagesRoot, ['primary']);
    assert.equal(path.basename(fallbackOrder[0]), 'messages_en_A.json');
    assert.equal(path.basename(fallbackOrder[1]), 'messages_en_P.json');

    fs.writeFileSync(path.join(tmp, 'sample.service.ts'), `const x = { column: 'sec.svcKey' };`);
    const withDefaultExclude = collectCandidateTranslationKeys(tmp);
    assert.equal(withDefaultExclude.parsedKeys.length, 0);

    const withAll = collectCandidateTranslationKeys(tmp, []);
    assert.equal(withAll.parsedKeys.length, 1);

    const summary = applyToJsonFiles(
      [path.join(aDir, 'messages_en_A.json')],
      withAll.parsedKeys,
      fallbackOrder,
      { rootDir: tmp, dryRun: true },
    );
    assert.equal(summary.updatedJsonFiles, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
