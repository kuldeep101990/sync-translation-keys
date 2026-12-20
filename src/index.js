'use strict';

/* eslint-disable no-console */
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const TRANSLATE_REGEX = /['"]([^'"\n]*\.[^'"\n]*)['"]\s*\|\s*translate\b/g;
const COLUMN_REGEX = /column\s*:\s*['"]([^'"\n]*\.[^'"\n]*)['"]/g;

const DEFAULT_MESSAGES_DIR = path.join('src', 'assets', 'messages');
const DEFAULT_FILE_PATTERN = '^messages_en_([^\\.]+)\\.json$';
const DEFAULT_EXCLUDED_TS_SUFFIXES = ['.component.ts', '.service.ts'];
const EXCLUDED_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', '.angular']);

function walkFiles(dir, predicate, result = []) {
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    return result;
  }

  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) {
        walkFiles(fullPath, predicate, result);
      }
      continue;
    }

    if (predicate(fullPath)) {
      result.push(fullPath);
    }
  }

  return result;
}

function extractKeysFromFile(filePath, regex) {
  const content = fs.readFileSync(filePath, 'utf8');
  const keys = [];
  let match;

  regex.lastIndex = 0;
  while ((match = regex.exec(content)) !== null) {
    const key = (match[1] || '').trim();
    if (key && key.includes('.')) {
      keys.push(key);
    }
  }

  return keys;
}

function splitNestedKey(key) {
  const parts = String(key)
    .split('.')
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length < 2) {
    return null;
  }

  return {
    path: parts,
    parentPath: parts.slice(0, -1),
    leaf: parts[parts.length - 1],
  };
}

function getNested(obj, keyPath) {
  return keyPath.reduce((acc, part) => {
    if (acc && typeof acc === 'object' && Object.prototype.hasOwnProperty.call(acc, part)) {
      return acc[part];
    }
    return undefined;
  }, obj);
}

function setNested(obj, keyPath, value) {
  let current = obj;
  for (let i = 0; i < keyPath.length - 1; i += 1) {
    const part = keyPath[i];
    if (!current[part] || typeof current[part] !== 'object' || Array.isArray(current[part])) {
      current[part] = {};
    }
    current = current[part];
  }
  current[keyPath[keyPath.length - 1]] = value;
}

function resolveWritableKeyPath(data, keyPath) {
  if (!Array.isArray(keyPath) || keyPath.length === 0) {
    return { keyPath, collided: false, reason: '' };
  }

  const currentValue = getNested(data, keyPath);
  if (currentValue && typeof currentValue === 'object' && !Array.isArray(currentValue)) {
    const adjusted = [...keyPath];
    const leaf = adjusted[adjusted.length - 1];
    if (!String(leaf).endsWith('_text')) {
      adjusted[adjusted.length - 1] = `${leaf}_text`;
      return {
        keyPath: adjusted,
        collided: true,
        reason: 'Object node exists at target path; redirected to _text leaf',
      };
    }
  }

  return { keyPath, collided: false, reason: '' };
}

function normalizeCode(code) {
  return String(code || '').trim().toUpperCase();
}

function parseListOption(input) {
  const normalized = String(input || '').trim();
  if (!normalized) {
    return [];
  }

  return [...new Set(
    normalized
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  )];
}

function parseTargetMessageCodes(input) {
  const normalized = String(input || '').trim();
  if (!normalized || normalized.toLowerCase() === 'all') {
    return [];
  }

  return [...new Set(
    normalized
      .split(',')
      .map((part) => normalizeCode(part))
      .filter(Boolean),
  )];
}

function compileFilePattern(pattern) {
  const source = pattern || DEFAULT_FILE_PATTERN;
  return new RegExp(source, 'i');
}

function extractMessageCodeFromPath(filePath, filePatternRegex = compileFilePattern()) {
  const fileName = path.basename(filePath);
  const match = filePatternRegex.exec(fileName);
  if (!match || !match[1]) {
    return null;
  }

  return normalizeCode(match[1]);
}

function resolveTargetJsonFiles(jsonRootDir, targetCodes, filePatternRegex = compileFilePattern()) {
  const allJsonFiles = walkFiles(jsonRootDir, isJson);
  if (targetCodes.length === 0) {
    return {
      jsonFiles: allJsonFiles,
      unmatchedCodes: [],
    };
  }

  const codeSet = new Set(targetCodes.map((code) => normalizeCode(code)));
  const matchedCodes = new Set();

  const jsonFiles = allJsonFiles.filter((filePath) => {
    const code = extractMessageCodeFromPath(filePath, filePatternRegex);
    if (!code) {
      return false;
    }

    const isMatch = codeSet.has(code);
    if (isMatch) {
      matchedCodes.add(code);
    }

    return isMatch;
  });

  const unmatchedCodes = [...codeSet].filter((code) => !matchedCodes.has(code));
  return {
    jsonFiles,
    unmatchedCodes,
  };
}

function findValueByLeafKey(node, leafKey) {
  if (!node || typeof node !== 'object') {
    return undefined;
  }

  const stack = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== 'object') {
      continue;
    }

    const entries = Object.entries(current);
    for (const [key, value] of entries) {
      if (
        key === leafKey
        && typeof value !== 'undefined'
        && value !== null
        && typeof value !== 'object'
      ) {
        return value;
      }

      if (value && typeof value === 'object') {
        stack.push(value);
      }
    }
  }

  return undefined;
}

function loadJsonFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const sanitized = raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
  try {
    return { data: JSON.parse(sanitized), raw };
  } catch (error) {
    console.warn(`[WARN] Skipping invalid JSON: ${filePath}`);
    return null;
  }
}

function saveJsonFile(filePath, data) {
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function getDuplicateKeysInAnyObject(rawJson) {
  const text = rawJson && rawJson.charCodeAt(0) === 0xFEFF ? rawJson.slice(1) : String(rawJson || '');
  const keyCountsByObject = new Map();
  const objectStack = [];
  let objectCounter = 0;

  let inString = false;
  let escaped = false;
  let stringStart = -1;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }

      if (ch === '\\') {
        escaped = true;
        continue;
      }

      if (ch === '"') {
        inString = false;

        if (objectStack.length > 0) {
          let j = i + 1;
          while (j < text.length && /\s/.test(text[j])) {
            j += 1;
          }

          if (text[j] === ':') {
            const rawKey = text.slice(stringStart + 1, i);
            let key = rawKey;
            if (rawKey.includes('\\')) {
              try {
                key = JSON.parse(`"${rawKey}"`);
              } catch (error) {
                key = rawKey;
              }
            }

            const objectId = objectStack[objectStack.length - 1];
            const keyCounts = keyCountsByObject.get(objectId) || new Map();
            keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
            keyCountsByObject.set(objectId, keyCounts);
          }
        }
      }

      continue;
    }

    if (ch === '"') {
      inString = true;
      escaped = false;
      stringStart = i;
      continue;
    }

    if (ch === '{') {
      objectCounter += 1;
      const objectId = objectCounter;
      objectStack.push(objectId);
      keyCountsByObject.set(objectId, new Map());
    } else if (ch === '}') {
      objectStack.pop();
    }
  }

  const duplicateKeys = new Set();
  for (const keyCounts of keyCountsByObject.values()) {
    for (const [key, count] of keyCounts.entries()) {
      if (count > 1) {
        duplicateKeys.add(key);
      }
    }
  }

  return [...duplicateKeys].sort((a, b) => a.localeCompare(b));
}

function isHtml(filePath) {
  return filePath.endsWith('.html');
}

function createEligibleTsPredicate(excludedSuffixes = DEFAULT_EXCLUDED_TS_SUFFIXES) {
  const normalizedSuffixes = excludedSuffixes.map((suffix) => String(suffix).toLowerCase());
  return function isEligibleTs(filePath) {
    if (!filePath.endsWith('.ts')) {
      return false;
    }

    const lower = filePath.toLowerCase();
    return !normalizedSuffixes.some((suffix) => lower.endsWith(suffix));
  };
}

function isJson(filePath) {
  return filePath.endsWith('.json');
}

function getAllDirectoriesRecursive(rootDir, result = []) {
  if (!fs.existsSync(rootDir) || !fs.statSync(rootDir).isDirectory()) {
    return result;
  }

  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    if (EXCLUDED_DIRS.has(entry.name)) {
      continue;
    }

    const fullPath = path.join(rootDir, entry.name);
    result.push(fullPath);
    getAllDirectoriesRecursive(fullPath, result);
  }

  return result;
}

function hasAnyJsonInTree(dirPath) {
  return walkFiles(dirPath, isJson).length > 0;
}

function getMessagesRootDir(rootDir, messagesDir = DEFAULT_MESSAGES_DIR) {
  return path.isAbsolute(messagesDir)
    ? messagesDir
    : path.join(rootDir, messagesDir);
}

function getFallbackSearchFiles(jsonRootDir, messagesRoot, priorityFolders = []) {
  const folders = [];
  const seen = new Set();

  const addFolder = (folderPath) => {
    if (!folderPath || !fs.existsSync(folderPath) || !fs.statSync(folderPath).isDirectory()) {
      return;
    }

    const normalized = path.resolve(folderPath);
    if (seen.has(normalized)) {
      return;
    }

    const jsonFiles = walkFiles(normalized, isJson);
    if (jsonFiles.length === 0) {
      return;
    }

    seen.add(normalized);
    folders.push({
      folderPath: normalized,
      jsonFiles,
    });
  };

  // 1) Current selected folder first
  addFolder(jsonRootDir);

  // 2) Optional user-specified priority folders under messages root
  const topLevelEntries = fs.existsSync(messagesRoot) && fs.statSync(messagesRoot).isDirectory()
    ? fs.readdirSync(messagesRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !EXCLUDED_DIRS.has(entry.name))
    : [];

  const topLevelMap = new Map(
    topLevelEntries.map((entry) => [entry.name.toUpperCase(), path.join(messagesRoot, entry.name)]),
  );

  for (const code of priorityFolders) {
    addFolder(topLevelMap.get(normalizeCode(code)));
  }

  // 3) Remaining folders under messages root
  for (const entry of topLevelEntries) {
    addFolder(path.join(messagesRoot, entry.name));
  }

  return folders.flatMap((item) => item.jsonFiles);
}

function findFallbackFromFiles(fallbackFiles, keyPath, leafKey) {
  // Phase 1: strict match by exact nested key path across all fallback files
  for (const filePath of fallbackFiles) {
    const loaded = loadJsonFile(filePath);
    if (!loaded) {
      continue;
    }

    const fromSamePath = getNested(loaded.data, keyPath);
    if (
      typeof fromSamePath !== 'undefined'
      && fromSamePath !== null
      && typeof fromSamePath !== 'object'
    ) {
      return fromSamePath;
    }
  }

  // Phase 2: relaxed match by leaf key only if exact path was not found anywhere
  for (const filePath of fallbackFiles) {
    const loaded = loadJsonFile(filePath);
    if (!loaded) {
      continue;
    }

    const byLeaf = findValueByLeafKey(loaded.data, leafKey);
    if (typeof byLeaf !== 'undefined') {
      return byLeaf;
    }
  }

  return undefined;
}

function toGeneratedLabelFromLeafKey(leafKey) {
  // 1) remove trailing _text
  let label = String(leafKey || '').replace(/_text$/i, '');

  // 2) replace underscores with spaces
  label = label.replace(/_/g, ' ');

  // 3) split camelCase transitions and uppercase first letter only
  label = label
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();

  if (!label) {
    return '';
  }

  label = label.charAt(0).toUpperCase() + label.slice(1);

  // Normalize remaining capitals so personal.owningConsultant_text -> Owning consultant
  label = label
    .split(' ')
    .map((word, index) => {
      if (index === 0) {
        return word;
      }
      return /^[0-9]+$/.test(word) ? word : word.toLowerCase();
    })
    .join(' ');

  // 4) ensure exactly one space around number boundaries
  // calls_to_candidate_2months -> Calls to candidate 2 months
  label = label
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([A-Za-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();

  return label;
}

function askQuestion(question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve((answer || '').trim());
    });
  });
}

function resolveRegionBasePath(regionInput, rootDir, messagesRoot) {
  const normalized = regionInput.replace(/[\\/]+/g, path.sep).trim();
  const normalizedLower = normalized.toLowerCase();

  // 1) Direct paths first
  const candidatePaths = [
    path.isAbsolute(normalized) ? normalized : null,
    path.join(messagesRoot, normalized),
    path.join(rootDir, normalized),
  ].filter(Boolean);

  for (const candidatePath of candidatePaths) {
    if (
      fs.existsSync(candidatePath)
      && fs.statSync(candidatePath).isDirectory()
      && hasAnyJsonInTree(candidatePath)
    ) {
      return candidatePath;
    }
  }

  // 1b) Match normalized suffix under messages root
  const allDirs = getAllDirectoriesRecursive(messagesRoot);
  const suffixMatches = allDirs
    .filter((dirPath) => {
      const rel = path.relative(messagesRoot, dirPath).toLowerCase();
      return rel.endsWith(normalizedLower);
    })
    .filter((dirPath) => hasAnyJsonInTree(dirPath));

  if (suffixMatches.length === 1) {
    return suffixMatches[0];
  }

  if (suffixMatches.length > 1) {
    suffixMatches.sort((a, b) => a.localeCompare(b));
    console.log('[INFO] Multiple suffix matches found; using the first one with JSON files:');
    suffixMatches.slice(0, 10).forEach((m) => console.log(`  - ${path.relative(rootDir, m)}`));
    if (suffixMatches.length > 10) {
      console.log(`  ...and ${suffixMatches.length - 10} more`);
    }
    return suffixMatches[0];
  }

  // 2) Find folder name anywhere under messages root
  const folderNameOnly = normalized.includes(path.sep)
    ? normalized.split(path.sep).filter(Boolean).pop()
    : normalized;

  const matches = allDirs
    .filter((dirPath) => path.basename(dirPath).toLowerCase() === String(folderNameOnly).toLowerCase())
    .filter((dirPath) => hasAnyJsonInTree(dirPath));

  if (matches.length === 1) {
    return matches[0];
  }

  if (matches.length > 1) {
    console.log('[INFO] Multiple matching folders found; using the first one with JSON files:');
    matches.slice(0, 10).forEach((m) => console.log(`  - ${path.relative(rootDir, m)}`));
    if (matches.length > 10) {
      console.log(`  ...and ${matches.length - 10} more`);
    }
    return matches[0];
  }

  return null;
}

function parseCliOptions(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const options = {
    folder: '',
    targets: '',
    messagesDir: DEFAULT_MESSAGES_DIR,
    priority: [],
    filePattern: DEFAULT_FILE_PATTERN,
    excludeTs: DEFAULT_EXCLUDED_TS_SUFFIXES,
    cwd: process.cwd(),
    dryRun: false,
    help: false,
    version: false,
  };

  const readFlagValue = (token, index) => {
    const eqIndex = token.indexOf('=');
    if (eqIndex !== -1) {
      return { value: token.slice(eqIndex + 1).trim(), consumed: 0 };
    }
    if (index + 1 < args.length) {
      return { value: String(args[index + 1] || '').trim(), consumed: 1 };
    }
    return { value: '', consumed: 0 };
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i] || '');
    const flag = token.includes('=') ? token.slice(0, token.indexOf('=')) : token;

    if (flag === '--help' || flag === '-h') {
      options.help = true;
      continue;
    }

    if (flag === '--version' || flag === '-v') {
      options.version = true;
      continue;
    }

    if (flag === '--dry-run') {
      options.dryRun = true;
      continue;
    }

    if (flag === '--include-all-ts') {
      options.excludeTs = [];
      continue;
    }

    if (flag === '--folder') {
      const parsed = readFlagValue(token, i);
      options.folder = parsed.value;
      i += parsed.consumed;
      continue;
    }

    if (flag === '--targets') {
      const parsed = readFlagValue(token, i);
      options.targets = parsed.value;
      i += parsed.consumed;
      continue;
    }

    if (flag === '--messages-dir') {
      const parsed = readFlagValue(token, i);
      if (parsed.value) {
        options.messagesDir = parsed.value;
      }
      i += parsed.consumed;
      continue;
    }

    if (flag === '--priority') {
      const parsed = readFlagValue(token, i);
      options.priority = parseListOption(parsed.value);
      i += parsed.consumed;
      continue;
    }

    if (flag === '--file-pattern') {
      const parsed = readFlagValue(token, i);
      if (parsed.value) {
        options.filePattern = parsed.value;
      }
      i += parsed.consumed;
      continue;
    }

    if (flag === '--exclude-ts') {
      const parsed = readFlagValue(token, i);
      options.excludeTs = parseListOption(parsed.value);
      i += parsed.consumed;
      continue;
    }

    if (flag === '--cwd') {
      const parsed = readFlagValue(token, i);
      if (parsed.value) {
        options.cwd = path.resolve(parsed.value);
      }
      i += parsed.consumed;
    }
  }

  return options;
}

function getHelpText() {
  return [
    'Usage: sync-translation-keys [options]',
    '',
    'Scan HTML templates and TypeScript files for missing nested translation keys',
    'and sync them into JSON translation files using fallback lookup or label generation.',
    '',
    'Options:',
    '  --folder <path>            Folder containing JSON translation files (relative to messages dir or cwd)',
    '  --targets <codes|ALL>      Comma-separated file codes to update (e.g., US,CA) or ALL',
    '  --messages-dir <path>      Base directory for translation files (default: src/assets/messages)',
    '  --priority <folders>       Comma-separated priority fallback folders under messages dir',
    '  --file-pattern <regex>     Regex with capture group 1 for file code (default: ^messages_en_([^\\.]+)\\.json$)',
    '  --exclude-ts <suffixes>    Comma-separated TS suffixes to exclude (default: .component.ts,.service.ts)',
    '  --include-all-ts           Scan all TypeScript files without suffix exclusions',
    '  --cwd <path>               Project root directory to scan (default: current working directory)',
    '  --dry-run                  Preview changes without modifying JSON files',
    '  -v, --version              Print package version',
    '  -h, --help                 Show this help message',
    '',
    'Examples:',
    '  npx sync-translation-keys --folder locales --targets ALL --dry-run',
    '  npx sync-translation-keys --folder en --targets US,CA --messages-dir src/assets/i18n --priority en,default',
    '',
  ].join('\n');
}

function collectCandidateTranslationKeys(rootDir, excludedTsSuffixes = DEFAULT_EXCLUDED_TS_SUFFIXES) {
  const htmlFiles = walkFiles(rootDir, isHtml);
  const tsFiles = walkFiles(rootDir, createEligibleTsPredicate(excludedTsSuffixes));

  const keySet = new Set();

  for (const htmlFile of htmlFiles) {
    const keys = extractKeysFromFile(htmlFile, TRANSLATE_REGEX);
    for (const key of keys) keySet.add(key);
  }

  for (const tsFile of tsFiles) {
    const keys = extractKeysFromFile(tsFile, COLUMN_REGEX);
    for (const key of keys) keySet.add(key);
  }

  const parsedKeys = [];
  for (const key of keySet) {
    const split = splitNestedKey(key);
    if (split) {
      parsedKeys.push({
        full: key,
        path: split.path,
        parentPath: split.parentPath,
        leaf: split.leaf,
      });
    }
  }

  return {
    htmlFilesCount: htmlFiles.length,
    tsFilesCount: tsFiles.length,
    parsedKeys,
  };
}

function applyToJsonFiles(jsonFiles, keysToEnsure, fallbackFiles, options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const dryRun = Boolean(options.dryRun);
  const prefix = dryRun ? '[DRY-RUN]' : '';

  const summary = {
    scannedJsonFiles: jsonFiles.length,
    updatedJsonFiles: 0,
    createdKeys: 0,
    generatedKeys: 0,
    collisionsHandled: 0,
    skippedDuplicateKeyFiles: 0,
    unresolvedKeys: [],
  };

  for (const jsonFile of jsonFiles) {
    const loaded = loadJsonFile(jsonFile);
    if (!loaded) continue;

    const duplicateKeysInScope = getDuplicateKeysInAnyObject(loaded.raw);
    if (duplicateKeysInScope.length > 0) {
      summary.skippedDuplicateKeyFiles += 1;
      console.warn(
        `[WARN] Skipping file with duplicate keys in object scope to avoid key-shape corruption: ${path.relative(rootDir, jsonFile)} (${duplicateKeysInScope.join(', ')})`,
      );
      continue;
    }

    const data = loaded.data;
    let changed = false;

    for (const key of keysToEnsure) {
      const parentNode = getNested(data, key.parentPath);
      if (!parentNode || typeof parentNode !== 'object' || Array.isArray(parentNode)) {
        continue;
      }

      const writable = resolveWritableKeyPath(data, key.path);
      const effectivePath = writable.keyPath;
      const effectiveFullKey = effectivePath.join('.');

      if (writable.collided) {
        summary.collisionsHandled += 1;
        console.log(`${prefix}[COLLISION] ${path.relative(rootDir, jsonFile)} -> ${key.full} | ${writable.reason} | using ${effectiveFullKey}`);
      }

      const existing = getNested(data, effectivePath);
      if (typeof existing !== 'undefined') {
        continue;
      }

      const fallback = findValueByLeafKey(parentNode, key.leaf)
        ?? findValueByLeafKey(data, key.leaf)
        ?? findFallbackFromFiles(fallbackFiles, key.path, key.leaf);
      if (typeof fallback !== 'undefined') {
        setNested(data, effectivePath, fallback);
        summary.createdKeys += 1;
        changed = true;
        console.log(`${prefix}[ADD] ${path.relative(rootDir, jsonFile)} -> ${effectiveFullKey}`);
        continue;
      }

      const generatedValue = toGeneratedLabelFromLeafKey(key.leaf);
      if (generatedValue) {
        setNested(data, effectivePath, generatedValue);
        summary.generatedKeys += 1;
        changed = true;
        console.log(`${prefix}[GEN] ${path.relative(rootDir, jsonFile)} -> ${effectiveFullKey} = "${generatedValue}"`);
        continue;
      }

      summary.unresolvedKeys.push({ file: jsonFile, key: key.full });
    }

    if (changed) {
      if (!dryRun) {
        saveJsonFile(jsonFile, data);
      }
      summary.updatedJsonFiles += 1;
    }
  }

  return summary;
}

function dedupeUnresolved(unresolvedList) {
  const seen = new Set();
  const output = [];
  for (const item of unresolvedList) {
    const token = `${item.file}::${item.key}`;
    if (!seen.has(token)) {
      seen.add(token);
      output.push(item);
    }
  }
  return output;
}

async function main(argv = process.argv.slice(2)) {
  const cli = parseCliOptions(argv);

  if (cli.help) {
    console.log(getHelpText());
    return;
  }

  if (cli.version) {
    const pkg = require('../package.json');
    console.log(pkg.version);
    return;
  }

  const rootDir = cli.cwd;
  const messagesRoot = getMessagesRootDir(rootDir, cli.messagesDir);
  const filePatternRegex = compileFilePattern(cli.filePattern);

  const regionInput = cli.folder || await askQuestion('Enter folder to scan JSON files (e.g., en, locales, src/assets/messages/en): ');
  if (!regionInput) {
    console.error('[ERROR] Folder name is required. Exiting without changes.');
    process.exit(1);
  }

  const jsonRootDir = resolveRegionBasePath(regionInput, rootDir, messagesRoot);
  if (!jsonRootDir) {
    console.error(`[ERROR] Folder not found for input: ${regionInput}`);
    console.error(`[ERROR] Tried under ${cli.messagesDir}/<folder> and project root relative path.`);
    process.exit(1);
  }

  const targetInput = typeof cli.targets === 'string' && cli.targets.length > 0
    ? cli.targets
    : await askQuestion('Enter target messages file codes (comma-separated, e.g., US, CA) or type ALL: ');
  const targetCodes = parseTargetMessageCodes(targetInput);

  console.log(`[INFO] JSON scan folder: ${path.relative(rootDir, jsonRootDir)}`);

  const targetResolved = resolveTargetJsonFiles(jsonRootDir, targetCodes, filePatternRegex);
  const targetLabel = targetCodes.length > 0 ? targetCodes.join(', ') : 'ALL';
  console.log(`[INFO] Target messages file codes: ${targetLabel}`);
  console.log(`[INFO] JSON files selected by target: ${targetResolved.jsonFiles.length}`);

  const fallbackFiles = getFallbackSearchFiles(jsonRootDir, messagesRoot, cli.priority);
  console.log(`[INFO] Fallback search JSON files: ${fallbackFiles.length}`);

  if (targetResolved.unmatchedCodes.length > 0) {
    console.log(`[WARN] No files found for codes: ${targetResolved.unmatchedCodes.join(', ')}`);
  }

  if (targetResolved.jsonFiles.length === 0) {
    console.error('[ERROR] No JSON files matched the selected target option. Exiting without changes.');
    process.exit(1);
  }

  if (cli.dryRun) {
    console.log('[INFO] Running in dry-run mode. No files will be modified.');
  }

  console.log('[INFO] Scanning HTML and TS files for translation keys...');

  const collected = collectCandidateTranslationKeys(rootDir, cli.excludeTs);
  console.log(`[INFO] HTML scanned: ${collected.htmlFilesCount}`);
  if (cli.excludeTs.length > 0) {
    console.log(`[INFO] TS scanned (excluding ${cli.excludeTs.map((s) => `*${s}`).join(', ')}): ${collected.tsFilesCount}`);
  } else {
    console.log(`[INFO] TS scanned (all .ts files): ${collected.tsFilesCount}`);
  }
  console.log(`[INFO] Unique candidate keys found: ${collected.parsedKeys.length}`);

  console.log('[INFO] Applying translation key sync to JSON translation files...');
  const result = applyToJsonFiles(targetResolved.jsonFiles, collected.parsedKeys, fallbackFiles, {
    rootDir,
    dryRun: cli.dryRun,
  });
  result.unresolvedKeys = dedupeUnresolved(result.unresolvedKeys);

  console.log('');
  console.log(`===== Translation Sync Summary${cli.dryRun ? ' (Dry Run)' : ''} =====`);
  console.log(`JSON files scanned: ${result.scannedJsonFiles}`);
  console.log(`JSON files ${cli.dryRun ? 'that would be updated' : 'updated'}: ${result.updatedJsonFiles}`);
  console.log(`Missing keys created: ${result.createdKeys}`);
  console.log(`Generated values for unresolved keys: ${result.generatedKeys}`);
  console.log(`Collisions handled (_text redirected): ${result.collisionsHandled}`);
  console.log(`Files skipped due to duplicate keys in object scope: ${result.skippedDuplicateKeyFiles}`);
  console.log(`Unresolved keys: ${result.unresolvedKeys.length}`);

  if (result.unresolvedKeys.length > 0) {
    console.log('');
    console.log('Unresolved (no fallback value found):');
    for (const item of result.unresolvedKeys.slice(0, 50)) {
      console.log(`- ${path.relative(rootDir, item.file)} :: ${item.key}`);
    }
    if (result.unresolvedKeys.length > 50) {
      console.log(`...and ${result.unresolvedKeys.length - 50} more`);
    }
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`[ERROR] ${error && error.message ? error.message : String(error)}`);
    process.exit(1);
  });
}

module.exports = {
  TRANSLATE_REGEX,
  COLUMN_REGEX,
  DEFAULT_MESSAGES_DIR,
  DEFAULT_FILE_PATTERN,
  DEFAULT_EXCLUDED_TS_SUFFIXES,
  EXCLUDED_DIRS,
  walkFiles,
  extractKeysFromFile,
  splitNestedKey,
  getNested,
  setNested,
  resolveWritableKeyPath,
  parseTargetMessageCodes,
  compileFilePattern,
  extractMessageCodeFromPath,
  resolveTargetJsonFiles,
  findValueByLeafKey,
  loadJsonFile,
  saveJsonFile,
  getDuplicateKeysInAnyObject,
  getFallbackSearchFiles,
  findFallbackFromFiles,
  toGeneratedLabelFromLeafKey,
  resolveRegionBasePath,
  parseCliOptions,
  getHelpText,
  collectCandidateTranslationKeys,
  applyToJsonFiles,
  dedupeUnresolved,
  main,
};
