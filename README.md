# sync-translation-keys

[![npm version](https://img.shields.io/npm/v/sync-translation-keys.svg)](https://www.npmjs.com/package/sync-translation-keys)
[![npm downloads](https://img.shields.io/npm/dm/sync-translation-keys.svg)](https://www.npmjs.com/package/sync-translation-keys)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/kuldeep101990/sync-translation-keys/blob/main/LICENSE)

Zero-dependency CLI tool that scans HTML templates (`'section.key' | translate`) and TypeScript files (`column: 'section.key'`) for nested translation keys, then adds missing keys into your JSON translation files using fallback lookup or auto-generated human-readable labels.

**Links:** [npm](https://www.npmjs.com/package/sync-translation-keys) · [GitHub](https://github.com/kuldeep101990/sync-translation-keys) · [Issues](https://github.com/kuldeep101990/sync-translation-keys/issues)

## Features

- Scans `.html` files for `'path.to.key' | translate` and `.ts` files for `column: 'path.to.key'`.
- Preserves JSON safety: skips files with duplicate keys in the same object scope and handles UTF-8 BOM.
- Avoids overwriting object nodes by redirecting colliding leaf keys to `<leaf>_text`.
- Resolves missing values using a clear fallback chain:
  1. Same leaf key in the target parent object
  2. Same leaf key elsewhere in the same JSON file
  3. Exact nested key path across fallback JSON files (current folder, optional `--priority` folders, then other folders under `--messages-dir`)
  4. Same leaf key across fallback JSON files
  5. Human-readable label generated from the leaf key (e.g. `owningConsultant_text` → `Owning consultant`)
- Only adds keys whose parent object already exists in the target file.
- Supports interactive prompts or non-interactive CLI flags, plus `--dry-run`.

## Installation

Run directly with `npx`:

```bash
npx sync-translation-keys --folder locales --targets ALL --dry-run
```

Or install globally / as a dev dependency:

```bash
npm install --save-dev sync-translation-keys
```

## Usage

### Interactive mode

```bash
npx sync-translation-keys
```

### Non-interactive mode

```bash
npx sync-translation-keys --folder en --targets US,CA
npx sync-translation-keys --folder en --targets ALL --dry-run
npx sync-translation-keys --folder en --targets US,CA --messages-dir src/assets/i18n --priority en,default
```

### Options

| Flag | Description | Default |
| --- | --- | --- |
| `--folder <path>` | Folder containing JSON translation files (relative to messages dir or cwd) | Interactive prompt |
| `--targets <codes\|ALL>` | Comma-separated file codes to update or `ALL` | Interactive prompt |
| `--messages-dir <path>` | Base directory for translation files | `src/assets/messages` |
| `--priority <folders>` | Comma-separated priority fallback folders under `--messages-dir` | None |
| `--file-pattern <regex>` | Case-insensitive regex with capture group 1 for the file code | `^messages_en_([^\.]+)\.json$` |
| `--exclude-ts <suffixes>` | Comma-separated TypeScript filename suffixes to skip | `.component.ts,.service.ts` |
| `--include-all-ts` | Scan all `.ts` files without suffix exclusions | `false` |
| `--cwd <path>` | Project root directory to scan | `process.cwd()` |
| `--dry-run` | Preview changes without writing JSON files | `false` |
| `-v, --version` | Print package version | — |
| `-h, --help` | Show help message | — |

Both `--flag value` and `--flag=value` syntax are supported.

## Ignored directories

`node_modules`, `.git`, `dist`, `coverage`, and `.angular` are automatically skipped.

## Programmatic API

```js
const {
  collectCandidateTranslationKeys,
  applyToJsonFiles,
  getDuplicateKeysInAnyObject,
  toGeneratedLabelFromLeafKey,
} = require('sync-translation-keys');
```

## License

MIT
