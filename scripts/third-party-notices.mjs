import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { BUNDLE_META_REL_DIR, ESBUILD_TARGETS, extractEsbuildBundleMeta } from './bundle-meta.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const NOTICES_MD_REL = 'THIRD_PARTY_NOTICES.md';
export const LICENSES_TXT_REL = 'THIRD_PARTY_LICENSES.txt';
export const OVERRIDES_REL = 'scripts/third-party-notices.overrides.json';
export const REQUIRED_BUNDLE_TARGETS = Object.freeze(['renderer', 'main', 'preload', 'cli']);

export const GENERATED_PACKAGES_START = '<!-- BEGIN GENERATED: BUNDLED_PACKAGES -->';
export const GENERATED_PACKAGES_END = '<!-- END GENERATED: BUNDLED_PACKAGES -->';
export const GENERATED_ASSETS_START = '<!-- BEGIN GENERATED: BUNDLED_ASSETS -->';
export const GENERATED_ASSETS_END = '<!-- END GENERATED: BUNDLED_ASSETS -->';

export const ALLOWED_PERMISSIVE_LICENSES = Object.freeze(
  new Set([
    '0BSD',
    'Apache-2.0',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'BSL-1.0',
    'BlueOak-1.0.0',
    'CC0-1.0',
    'ISC',
    'MIT',
    'MIT-0',
    'Unlicense',
    'Zlib',
  ]),
);

const COPYLEFT_ID_RE =
  /(?:^|-)(?:A?L?GPL|MPL|EPL|CDDL|EUPL|CPAL|OSL|SSPL|CC-BY-SA|CPL|QPL|RPL|SISSL|SPL|Sleepycat|Watcom)/i;

const LICENSE_FILE_RE = /^(?:licen[cs]e|copying|unlicense)(?:[-._].*)?$/i;
const NOTICE_FILE_RE = /^(?:notice|copyright|third[-_ ]?party[-_ ]?notices?)(?:[-._].*)?$/i;
const CODE_EXTENSION_RE = /\.(?:[cm]?[jt]sx?|json|map|d\.ts|wasm|node|dylib|so|dll)$/i;

const WATCHED_ASSET_EXTENSION_RE = /\.(?:json|svg|woff2?|ttf|otf|wasm|onnx|gguf|ggml|bin|node|dylib|so|dll)$/i;
const NATIVE_OR_RESOURCE_EXTENSION_RE = /\.(?:node|dylib|dll|wasm|onnx|gguf|ggml|ttf|otf|woff2?)$|\.so(?:\.\d+)*$/i;

const asciiCompare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const toPosix = (value) => value.split(path.sep).join('/');
const normalizeLf = (text) => text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
const readTextField = (value) => {
  if (typeof value === 'string') return normalizeLf(value).trim();
  if (Array.isArray(value) && value.every((line) => typeof line === 'string')) {
    return normalizeLf(value.join('\n')).trim();
  }
  return '';
};

const sha256Buffer = (buffer) => createHash('sha256').update(buffer).digest('hex');

const tokenizeSpdx = (raw) => {
  const tokens = [];
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ kind: ch, value: ch });
      i += 1;
      continue;
    }
    const rest = raw.slice(i);
    const match = /^[A-Za-z0-9.+_-]+/.exec(rest);
    if (match === null) return null;
    const word = match[0];
    if (word === 'AND' || word === 'OR' || word === 'WITH') {
      tokens.push({ kind: word, value: word });
    } else {
      tokens.push({ kind: 'ID', value: word });
    }
    i += word.length;
  }
  return tokens;
};

export const parseSpdxExpression = (raw) => {
  if (typeof raw !== 'string') return { kind: 'missing' };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { kind: 'missing' };
  if (/^UNLICENSED$/i.test(trimmed)) return { kind: 'unlicensed', raw: trimmed };
  const seeMatch = /^SEE\s+LICENSE\s+IN\s+(.+)$/i.exec(trimmed);
  if (seeMatch !== null) return { kind: 'see-license', file: seeMatch[1].trim(), raw: trimmed };

  const tokens = tokenizeSpdx(trimmed);
  if (tokens === null || tokens.length === 0) return { kind: 'invalid', raw: trimmed };

  let pos = 0;
  const peek = () => tokens[pos] ?? null;

  const parseAtom = () => {
    const token = peek();
    if (token === null) return null;
    if (token.kind === '(') {
      pos += 1;
      const inner = parseOr();
      if (inner === null || peek()?.kind !== ')') return null;
      pos += 1;
      return inner;
    }
    if (token.kind !== 'ID') return null;
    pos += 1;
    if (peek()?.kind === 'WITH') {
      pos += 1;
      const exc = peek();
      if (exc === null || exc.kind !== 'ID') return null;
      pos += 1;
      return { kind: 'with', id: token.value, exception: exc.value };
    }
    return { kind: 'id', id: token.value };
  };

  const parseAnd = () => {
    let left = parseAtom();
    if (left === null) return null;
    const items = [left];
    while (peek()?.kind === 'AND') {
      pos += 1;
      const right = parseAtom();
      if (right === null) return null;
      items.push(right);
    }
    return items.length === 1 ? left : { kind: 'and', items };
  };

  const parseOr = () => {
    let left = parseAnd();
    if (left === null) return null;
    const items = [left];
    while (peek()?.kind === 'OR') {
      pos += 1;
      const right = parseAnd();
      if (right === null) return null;
      items.push(right);
    }
    return items.length === 1 ? left : { kind: 'or', items };
  };

  const ast = parseOr();
  if (ast === null || pos !== tokens.length) return { kind: 'invalid', raw: trimmed };
  return ast;
};

const formatSpdxAst = (ast) => {
  if (ast.kind === 'id') return ast.id;
  if (ast.kind === 'with') return `${ast.id} WITH ${ast.exception}`;
  if (ast.kind === 'and') return ast.items.map(formatSpdxAst).join(' AND ');
  if (ast.kind === 'or') return ast.items.map(formatSpdxAst).join(' OR ');
  return '';
};

const collectOrBranches = (ast) => {
  if (ast.kind === 'or') return ast.items.flatMap(collectOrBranches);
  return [formatSpdxAst(ast)];
};

export const isCopyleftSpdxId = (id) => COPYLEFT_ID_RE.test(id);

const validateSpdxNodePermissive = (node, pkgKey) => {
  if (node.kind === 'id') {
    if (isCopyleftSpdxId(node.id)) {
      return {
        ok: false,
        category: 'copyleft',
        reason: `${pkgKey}: copyleft licence "${node.id}" requires an explicit reviewed override with reason`,
      };
    }
    if (!ALLOWED_PERMISSIVE_LICENSES.has(node.id)) {
      return {
        ok: false,
        category: 'unknown',
        reason: `${pkgKey}: unknown or non-allowed licence "${node.id}" requires an explicit reviewed override with reason`,
      };
    }
    return { ok: true };
  }
  if (node.kind === 'with') {
    return {
      ok: false,
      category: isCopyleftSpdxId(node.id) ? 'copyleft' : 'unknown',
      reason: `${pkgKey}: licence expression with exception "${node.id} WITH ${node.exception}" requires an explicit reviewed override with reason`,
    };
  }
  if (node.kind === 'or') {
    return {
      ok: false,
      category: 'dual-unselected',
      reason: `${pkgKey}: dual licence "${formatSpdxAst(node)}" requires an explicit chosenLicense override with reason`,
    };
  }
  if (node.kind === 'and') {
    for (const child of node.items) {
      const check = validateSpdxNodePermissive(child, pkgKey);
      if (!check.ok) return check;
    }
    return { ok: true };
  }
  return {
    ok: false,
    category: 'unknown',
    reason: `${pkgKey}: unparseable licence expression requires an explicit reviewed override with reason`,
  };
};

export const evaluateLicensePolicy = ({ pkgKey, declaredLicense, override = null }) => {
  const normalizedDeclared = typeof declaredLicense === 'string' && declaredLicense.trim().length > 0
    ? declaredLicense.trim()
    : null;
  const parsed = parseSpdxExpression(normalizedDeclared);

  if (override !== null) {
    if (typeof override.reason !== 'string' || override.reason.trim().length === 0) {
      return { ok: false, category: 'invalid-override', reason: `${pkgKey}: override must include a non-empty reason` };
    }
    if (typeof override.source !== 'string' || override.source.trim().length === 0) {
      return { ok: false, category: 'invalid-override', reason: `${pkgKey}: override must include a non-empty source` };
    }
    if (override.declaredLicense !== undefined && override.declaredLicense !== normalizedDeclared) {
      return {
        ok: false,
        category: 'stale-override',
        reason: `${pkgKey}: override declaredLicense "${String(override.declaredLicense)}" does not match package.json license "${String(normalizedDeclared)}"`,
      };
    }

    if (typeof override.chosenLicense === 'string' && override.chosenLicense.trim().length > 0) {
      const chosen = override.chosenLicense.trim();
      const chosenAst = parseSpdxExpression(chosen);
      if (parsed.kind === 'or') {
        const branches = collectOrBranches(parsed);
        if (!branches.includes(chosen)) {
          return {
            ok: false,
            category: 'invalid-override',
            reason: `${pkgKey}: override chosenLicense "${chosen}" is not one of the declared dual-licence options (${branches.join(', ')})`,
          };
        }
      }
      const chosenCheck = validateSpdxNodePermissive(chosenAst, pkgKey);
      if (!chosenCheck.ok && override.allowNonPermissive !== true) {
        return {
          ok: false,
          category: chosenCheck.category,
          reason: `${pkgKey}: override chosenLicense "${chosen}" is not in the permissive allowlist (${chosenCheck.reason})`,
        };
      }
      return {
        ok: true,
        effectiveLicense: chosen,
        declaredLicense: normalizedDeclared ?? chosen,
        isDualChoice: parsed.kind === 'or',
        overrideApplied: true,
      };
    }
  }

  if (parsed.kind === 'missing') {
    return {
      ok: false,
      category: 'missing',
      reason: `${pkgKey}: missing package.json license field requires an explicit reviewed override with reason`,
    };
  }
  if (parsed.kind === 'unlicensed') {
    return {
      ok: false,
      category: 'unlicensed',
      reason: `${pkgKey}: UNLICENSED package is refused without an explicit reviewed override with reason`,
    };
  }
  if (parsed.kind === 'see-license') {
    return {
      ok: false,
      category: 'see-license',
      reason: `${pkgKey}: "${parsed.raw}" requires an explicit reviewed override with reason`,
    };
  }
  if (parsed.kind === 'invalid') {
    return {
      ok: false,
      category: 'unknown',
      reason: `${pkgKey}: invalid or unrecognized SPDX licence "${parsed.raw}" requires an explicit reviewed override with reason`,
    };
  }

  const check = validateSpdxNodePermissive(parsed, pkgKey);
  if (!check.ok) return check;

  return {
    ok: true,
    effectiveLicense: formatSpdxAst(parsed),
    declaredLicense: normalizedDeclared,
    isDualChoice: false,
    overrideApplied: override !== null,
  };
};

export const resolvePackageFromInputPath = (relInputPath, repoRoot = REPO_ROOT, cache = null) => {
  const posixInput = toPosix(relInputPath);
  if (!posixInput.split('/').includes('node_modules')) return null;

  const canonicalRoot = cache?.canonicalRoot ?? realpathSync(repoRoot);
  const absFile = path.resolve(canonicalRoot, posixInput);
  const rawDir = path.dirname(absFile);
  if (cache?.dirCache.has(rawDir)) return cache.dirCache.get(rawDir);

  const resolvedFile = existsSync(absFile) ? realpathSync(absFile) : absFile;
  let dir = path.dirname(resolvedFile);
  let prevDir = '';
  const visitedDirs = [rawDir];
  let found = null;

  while (dir !== prevDir) {
    if (cache?.dirCache.has(dir)) {
      found = cache.dirCache.get(dir);
      break;
    }
    visitedDirs.push(dir);
    prevDir = dir;
    const relDir = toPosix(path.relative(canonicalRoot, dir));
    if (relDir.length === 0 || relDir.startsWith('..') || path.isAbsolute(relDir)) break;
    if (!relDir.split('/').includes('node_modules')) break;

    const pkgJsonPath = path.join(dir, 'package.json');
    if (existsSync(pkgJsonPath)) {
      try {
        const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
        if (
          typeof parsed.name === 'string' &&
          parsed.name.trim().length > 0 &&
          typeof parsed.version === 'string' &&
          parsed.version.trim().length > 0
        ) {
          found = {
            name: parsed.name.trim(),
            version: parsed.version.trim(),
            relDir,
          };
          break;
        }
      } catch {
        break;
      }
    }

    dir = path.dirname(dir);
  }

  if (cache !== null) {
    for (const d of visitedDirs) cache.dirCache.set(d, found);
  }
  return found;
};

export const findPackageLicenseFiles = (pkgDir) => {
  const entries = readdirSync(pkgDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort(asciiCompare);

  const licenseFiles = [];
  const noticeFiles = [];
  for (const name of entries) {
    if (CODE_EXTENSION_RE.test(name)) continue;
    if (LICENSE_FILE_RE.test(name)) licenseFiles.push(name);
    else if (NOTICE_FILE_RE.test(name)) noticeFiles.push(name);
  }
  return { licenseFiles, noticeFiles };
};

export const extractCopyrightLines = (text) => {
  const seen = new Set();
  const out = [];
  for (const rawLine of normalizeLf(text).split('\n')) {
    const line = rawLine.trim().replace(/^[*#\s]+/, '').trim();
    if (line.length === 0 || line.length > 220) continue;
    if (!/^(?:Copyright\b|COPYRIGHT\b|©)/.test(line)) continue;
    if (/\[yyyy\]|<year>|name of copyright owner/i.test(line)) {
      continue;
    }
    if (!seen.has(line)) {
      seen.add(line);
      out.push(line);
    }
  }
  return out;
};

export const loadOverridesConfig = (overridesPath) => {
  if (!existsSync(overridesPath)) {
    return {
      schemaVersion: 1,
      packageOverrides: {},
      externalNoticePackages: {},
      nonNpmAssets: [],
      firstPartyAssets: [],
    };
  }
  const parsed = JSON.parse(readFileSync(overridesPath, 'utf8'));
  return {
    schemaVersion: parsed.schemaVersion ?? 1,
    packageOverrides: parsed.packageOverrides ?? {},
    externalNoticePackages: parsed.externalNoticePackages ?? {},
    nonNpmAssets: Array.isArray(parsed.nonNpmAssets) ? parsed.nonNpmAssets : [],
    firstPartyAssets: Array.isArray(parsed.firstPartyAssets) ? parsed.firstPartyAssets : [],
  };
};

export const discoverConfigCopiedNodeModules = (repoRoot = REPO_ROOT) => {
  const configPath = path.join(repoRoot, 'electron-builder.config.js');
  if (!existsSync(configPath)) return [];
  const source = readFileSync(configPath, 'utf8');
  const filesMatch = /\bfiles\s*:\s*\[([\s\S]*?)\]/.exec(source);
  if (filesMatch === null) return [];
  const found = new Set();
  for (const match of filesMatch[1].matchAll(/['"]([^'"]+)['"]/g)) {
    const entry = match[1];
    if (entry.startsWith('!')) continue;
    const pkgMatch = /^node_modules\/(@[^/]+\/[^/]+|[^/]+)(?:\/|$)/.exec(entry);
    if (pkgMatch !== null) found.add(pkgMatch[1]);
  }
  return [...found].sort(asciiCompare);
};

export const resolveDirectNodeModulePackage = (pkgName, repoRoot = REPO_ROOT) => {
  const canonicalRoot = realpathSync(repoRoot);
  const readCandidate = (candidateDir) => {
    if (!existsSync(candidateDir)) return null;
    const realDir = realpathSync(candidateDir);
    const pkgJsonPath = path.join(realDir, 'package.json');
    if (!existsSync(pkgJsonPath)) return null;
    const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    if (parsed.name !== pkgName || typeof parsed.version !== 'string') return null;
    return { name: parsed.name, version: parsed.version, relDir: toPosix(path.relative(canonicalRoot, realDir)) };
  };

  const direct = readCandidate(path.join(canonicalRoot, 'node_modules', ...pkgName.split('/')));
  if (direct !== null) return direct;

  const pnpmDir = path.join(canonicalRoot, 'node_modules', '.pnpm');
  if (!existsSync(pnpmDir)) return null;
  const prefix = `${pkgName.replace(/\//g, '+')}@`;
  const entries = readdirSync(pnpmDir).filter((name) => name.startsWith(prefix)).sort(asciiCompare);
  for (const entry of entries) {
    const found = readCandidate(path.join(pnpmDir, entry, 'node_modules', ...pkgName.split('/')));
    if (found !== null) return found;
  }
  return null;
};

export const readBundleMetaFiles = ({
  repoRoot = REPO_ROOT,
  metaDir = path.join(repoRoot, BUNDLE_META_REL_DIR),
  targets = REQUIRED_BUNDLE_TARGETS,
} = {}) => {
  const metas = new Map();
  const problems = [];
  for (const target of targets) {
    const filePath = path.join(metaDir, `${target}.json`);
    if (!existsSync(filePath)) {
      problems.push(`missing bundler metadata file ${toPosix(path.relative(repoRoot, filePath))} — run: pnpm run electron:build`);
      continue;
    }
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      if (parsed.schemaVersion !== 1 || parsed.target !== target || !Array.isArray(parsed.inputs) || !Array.isArray(parsed.outputs)) {
        problems.push(`invalid bundler metadata schema in ${toPosix(path.relative(repoRoot, filePath))}`);
        continue;
      }
      metas.set(target, parsed);
    } catch (error) {
      problems.push(`cannot parse bundler metadata ${toPosix(path.relative(repoRoot, filePath))}: ${error.message}`);
    }
  }
  return { metas, problems };
};

export const computeInMemoryEsbuildMetas = async (repoRoot = REPO_ROOT) => {
  const { build } = await import('esbuild');
  const entries = await Promise.all(
    Object.entries(ESBUILD_TARGETS).map(async ([target, options]) => {
      const result = await build({
        ...options,
        absWorkingDir: repoRoot,
        metafile: true,
        write: false,
      });
      return [target, extractEsbuildBundleMeta({ target, metafile: result.metafile, repoRoot, includeOutputs: false })];
    }),
  );
  return new Map(entries);
};

export const collectShippedInventory = ({
  repoRoot = REPO_ROOT,
  metaDir = path.join(repoRoot, BUNDLE_META_REL_DIR),
  overridesPath = path.join(repoRoot, OVERRIDES_REL),
  targets = REQUIRED_BUNDLE_TARGETS,
  preloadedMetas = null,
  copiedNodeModulePackages = null,
} = {}) => {
  const problems = [];
  const overrides = loadOverridesConfig(overridesPath);
  const missingTargets = preloadedMetas === null ? targets : targets.filter((target) => !preloadedMetas.has(target));
  const { metas: diskMetas, problems: metaProblems } = readBundleMetaFiles({
    repoRoot,
    metaDir,
    targets: missingTargets,
  });
  problems.push(...metaProblems);
  const metas = new Map(diskMetas);
  if (preloadedMetas !== null) {
    for (const [target, meta] of preloadedMetas) metas.set(target, meta);
  }

  const packageEntries = new Map();
  const repoInputs = new Set();
  const emittedOutputs = new Map();
  const externalsByTarget = new Map();

  const recordPackage = (pkg, targetLabel) => {
    const key = `${pkg.name}@${pkg.version}`;
    const existing = packageEntries.get(key);
    if (existing === undefined) {
      packageEntries.set(key, {
        key,
        name: pkg.name,
        version: pkg.version,
        relDir: pkg.relDir,
        targets: new Set([targetLabel]),
      });
    } else {
      existing.targets.add(targetLabel);
    }
  };

  const canonicalRoot = realpathSync(repoRoot);
  const resolveCache = { canonicalRoot, dirCache: new Map() };

  for (const [target, meta] of metas) {
    externalsByTarget.set(target, [...(meta.externals ?? [])].sort(asciiCompare));
    for (const out of meta.outputs) {
      emittedOutputs.set(out.file, { ...out, target });
    }
    for (const relInput of meta.inputs) {
      const pkg = resolvePackageFromInputPath(relInput, repoRoot, resolveCache);
      if (pkg !== null) {
        recordPackage(pkg, target);
      } else if (toPosix(relInput).split('/').includes('node_modules')) {
        problems.push(`unresolved package input in ${target}: ${relInput}`);
      } else {
        repoInputs.add(toPosix(relInput));
      }
    }
  }

  const copiedList = copiedNodeModulePackages ?? discoverConfigCopiedNodeModules(repoRoot);
  const copiedSet = new Set(copiedList);
  for (const pkgName of copiedList) {
    const resolved = resolveDirectNodeModulePackage(pkgName, repoRoot);
    if (resolved === null) {
      problems.push(`copied runtime package "${pkgName}" is missing from node_modules`);
      continue;
    }
    recordPackage(resolved, 'node_modules');
  }

  for (const [target, externals] of externalsByTarget) {
    for (const specifier of externals) {
      const pkgName = specifier.startsWith('@')
        ? specifier.split('/').slice(0, 2).join('/')
        : specifier.split('/')[0];
      if (pkgName === 'electron') continue;
      if (!copiedSet.has(pkgName)) {
        problems.push(`unaccounted external dependency "${specifier}" in ${target} bundle`);
      }
    }
  }

  const usedOverrideKeys = new Set();
  const components = [];

  const sortedEntries = [...packageEntries.values()].sort(
    (left, right) => asciiCompare(left.name, right.name) || asciiCompare(left.version, right.version),
  );

  for (const entry of sortedEntries) {
    const pkgDir = path.resolve(canonicalRoot, entry.relDir);
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!existsSync(pkgJsonPath)) {
      problems.push(`${entry.key}: installed package.json missing at ${entry.relDir}`);
      continue;
    }
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    if (pkgJson.name !== entry.name || pkgJson.version !== entry.version) {
      problems.push(
        `${entry.key}: installed package metadata mismatch (got ${String(pkgJson.name)}@${String(pkgJson.version)})`,
      );
      continue;
    }

    const override = Object.prototype.hasOwnProperty.call(overrides.packageOverrides, entry.key)
      ? overrides.packageOverrides[entry.key]
      : null;
    if (override !== null) usedOverrideKeys.add(entry.key);

    const policy = evaluateLicensePolicy({
      pkgKey: entry.key,
      declaredLicense: pkgJson.license,
      override,
    });
    if (!policy.ok) {
      problems.push(policy.reason);
      continue;
    }

    const { licenseFiles, noticeFiles } = findPackageLicenseFiles(pkgDir);
    const externalNoticeSpec = overrides.externalNoticePackages[entry.name] ?? null;
    const excludedNoticeFiles = new Set(externalNoticeSpec?.excludedNoticeFiles ?? []);
    const includedNoticeFiles = noticeFiles.filter((file) => !excludedNoticeFiles.has(file));

    let chosenLicenseFiles = licenseFiles;
    if (override !== null && typeof override.licenseFile === 'string' && override.licenseFile.trim().length > 0) {
      const targetFile = override.licenseFile.trim();
      if (!existsSync(path.join(pkgDir, targetFile))) {
        problems.push(`${entry.key}: override licenseFile "${targetFile}" does not exist in ${entry.relDir}`);
        continue;
      }
      chosenLicenseFiles = [targetFile];
    }

    let licenseTexts = [];
    let licenseSources = [];
    const overrideLicenseText = override === null ? '' : readTextField(override.licenseText);
    const overrideLicenseFile =
      override !== null && typeof override.repoLicenseFile === 'string' && override.repoLicenseFile.trim().length > 0
        ? override.repoLicenseFile.trim()
        : null;
    if (chosenLicenseFiles.length > 0) {
      for (const file of chosenLicenseFiles) {
        const text = normalizeLf(readFileSync(path.join(pkgDir, file), 'utf8')).trim();
        if (text.length === 0) {
          problems.push(`${entry.key}: licence file "${file}" is empty`);
          continue;
        }
        licenseTexts.push({ file, text });
        licenseSources.push(file);
      }
    } else if (overrideLicenseFile !== null) {
      const absOverrideFile = path.resolve(canonicalRoot, overrideLicenseFile);
      if (!existsSync(absOverrideFile)) {
        problems.push(`${entry.key}: override repoLicenseFile "${overrideLicenseFile}" is missing`);
        continue;
      }
      const rawBytes = readFileSync(absOverrideFile);
      if (typeof override.repoLicenseFileSha256 === 'string' && sha256Buffer(rawBytes) !== override.repoLicenseFileSha256) {
        problems.push(`${entry.key}: override repoLicenseFile "${overrideLicenseFile}" SHA-256 mismatch`);
        continue;
      }
      const text = normalizeLf(rawBytes.toString('utf8')).trim();
      if (text.length === 0) {
        problems.push(`${entry.key}: override repoLicenseFile "${overrideLicenseFile}" is empty`);
        continue;
      }
      licenseTexts.push({ file: override.source, text });
      licenseSources.push(`override (${overrideLicenseFile})`);
    } else if (overrideLicenseText.length > 0) {
      licenseTexts.push({ file: override.source, text: overrideLicenseText });
      licenseSources.push(`override (${override.source})`);
    } else {
      problems.push(`${entry.key}: no licence file found in installed package (${entry.relDir}); add an explicit reviewed override with source and reason`);
      continue;
    }

    const noticeTexts = [];
    for (const file of includedNoticeFiles) {
      const text = normalizeLf(readFileSync(path.join(pkgDir, file), 'utf8')).trim();
      if (text.length > 0) noticeTexts.push({ file, text });
    }
    const overrideNoticeText = override === null ? '' : readTextField(override.noticeText);
    if (overrideNoticeText.length > 0) {
      noticeTexts.push({ file: override.source, text: overrideNoticeText });
    }

    const copyrights = [
      ...new Set([
        ...licenseTexts.flatMap((item) => extractCopyrightLines(item.text)),
        ...noticeTexts.flatMap((item) => extractCopyrightLines(item.text)),
      ]),
    ];

    components.push({
      key: entry.key,
      name: entry.name,
      version: entry.version,
      relDir: entry.relDir,
      targets: [...entry.targets].sort(asciiCompare),
      declaredLicense: policy.declaredLicense,
      effectiveLicense: policy.effectiveLicense,
      isDualChoice: policy.isDualChoice,
      override: override === null ? null : { reason: override.reason, source: override.source },
      licenseSources,
      licenseTexts,
      noticeTexts,
      externalNoticePointers: externalNoticeSpec?.bundledPointers ?? [],
      copyrights,
    });
  }

  for (const key of Object.keys(overrides.packageOverrides).sort(asciiCompare)) {
    if (!usedOverrideKeys.has(key)) {
      problems.push(`stale override entry "${key}" in ${OVERRIDES_REL} does not match any shipped package`);
    }
  }

  for (const [pkgName, spec] of Object.entries(overrides.externalNoticePackages).sort(([a], [b]) => asciiCompare(a, b))) {
    const resolved = resolveDirectNodeModulePackage(pkgName, repoRoot);
    if (resolved === null) {
      problems.push(`external notice package "${pkgName}" is not installed in node_modules`);
      continue;
    }
    if (typeof spec.version === 'string' && spec.version !== resolved.version) {
      problems.push(
        `external notice package "${pkgName}" version mismatch: override pins "${spec.version}", installed is "${resolved.version}"`,
      );
      continue;
    }
    const pkgDir = path.resolve(canonicalRoot, resolved.relDir);
    for (const pair of spec.packagedFiles ?? []) {
      const sourcePath = pair.fromRepo !== undefined
        ? path.resolve(canonicalRoot, pair.fromRepo)
        : path.join(pkgDir, pair.from);
      const sourceLabel = pair.fromRepo ?? `${pkgName}/${pair.from}`;
      if (!existsSync(sourcePath)) {
        problems.push(`missing upstream notice source ${sourceLabel}`);
        continue;
      }
      const sourceBytes = readFileSync(sourcePath);
      if (sourceBytes.length === 0) {
        problems.push(`upstream notice source ${sourceLabel} is empty`);
        continue;
      }
      if (typeof pair.sha256 === 'string' && sha256Buffer(sourceBytes) !== pair.sha256) {
        problems.push(`upstream notice source ${sourceLabel} SHA-256 mismatch`);
      }
    }
  }

  const resolvedAssets = [];
  const declaredAssetPaths = new Set();
  for (const asset of [...overrides.nonNpmAssets].sort((left, right) => asciiCompare(left.id, right.id))) {
    if (typeof asset.repoAssetPath !== 'string' || !repoInputs.has(asset.repoAssetPath)) {
      problems.push(`declared non-npm asset "${String(asset.id)}" (${String(asset.repoAssetPath)}) was not found in bundle inputs`);
      continue;
    }
    declaredAssetPaths.add(asset.repoAssetPath);

    let licenseText = readTextField(asset.licenseText);
    let licenseSource = asset.source;
    let version = asset.version;
    if (typeof asset.sourcePackage === 'string' && asset.sourcePackage.trim().length > 0) {
      const pkg = resolveDirectNodeModulePackage(asset.sourcePackage.trim(), repoRoot);
      if (pkg === null) {
        problems.push(`non-npm asset "${asset.id}": sourcePackage "${asset.sourcePackage}" is not installed in node_modules`);
        continue;
      }
      if (pkg.version !== asset.version) {
        problems.push(
          `non-npm asset "${asset.id}": version mismatch (override has "${asset.version}", installed "${asset.sourcePackage}" is "${pkg.version}")`,
        );
        continue;
      }
      const pkgDir = path.resolve(canonicalRoot, pkg.relDir);
      const { licenseFiles } = findPackageLicenseFiles(pkgDir);
      if (licenseFiles.length === 0) {
        problems.push(`non-npm asset "${asset.id}": sourcePackage "${asset.sourcePackage}" has no licence file`);
        continue;
      }
      licenseText = licenseFiles
        .map((file) => normalizeLf(readFileSync(path.join(pkgDir, file), 'utf8')).trim())
        .join('\n\n');
      licenseSource = `${asset.sourcePackage}@${pkg.version} (${licenseFiles.join(', ')})`;
      version = pkg.version;
    } else if (typeof asset.repoLicenseFile === 'string' && asset.repoLicenseFile.trim().length > 0) {
      const relLicenseFile = asset.repoLicenseFile.trim();
      const absLicenseFile = path.resolve(canonicalRoot, relLicenseFile);
      if (!existsSync(absLicenseFile)) {
        problems.push(`non-npm asset "${asset.id}": repoLicenseFile "${relLicenseFile}" is missing`);
        continue;
      }
      const rawBytes = readFileSync(absLicenseFile);
      if (typeof asset.repoLicenseFileSha256 === 'string' && sha256Buffer(rawBytes) !== asset.repoLicenseFileSha256) {
        problems.push(`non-npm asset "${asset.id}": repoLicenseFile "${relLicenseFile}" SHA-256 mismatch`);
        continue;
      }
      licenseText = normalizeLf(rawBytes.toString('utf8')).trim();
      licenseSource = `repo file (${relLicenseFile})`;
    }
    if (licenseText.length === 0) {
      problems.push(`non-npm asset "${asset.id}": missing licence text`);
      continue;
    }

    resolvedAssets.push({
      id: asset.id,
      name: asset.name,
      version,
      license: asset.license,
      repoAssetPath: asset.repoAssetPath,
      source: asset.source,
      reason: asset.reason,
      licenseSource,
      licenseText,
      noticeText: readTextField(asset.noticeText),
    });
  }

  const firstPartyPaths = new Set(overrides.firstPartyAssets.map((item) => item.path));
  for (const relInput of [...repoInputs].sort(asciiCompare)) {
    if (!WATCHED_ASSET_EXTENSION_RE.test(relInput)) continue;
    if (declaredAssetPaths.has(relInput) || firstPartyPaths.has(relInput)) continue;
    problems.push(`unclassified bundled asset "${relInput}" — classify it in ${OVERRIDES_REL} under nonNpmAssets or firstPartyAssets`);
  }
  for (const outFile of [...emittedOutputs.keys()].sort(asciiCompare)) {
    if (!outFile.startsWith('dist/web/')) continue;
    if (!WATCHED_ASSET_EXTENSION_RE.test(outFile)) continue;
    const publicRel = `apps/web/public/${outFile.slice('dist/web/'.length)}`;
    if (declaredAssetPaths.has(outFile) || firstPartyPaths.has(outFile) || declaredAssetPaths.has(publicRel) || firstPartyPaths.has(publicRel)) {
      continue;
    }
    problems.push(`unclassified emitted web asset "${outFile}" — classify it in ${OVERRIDES_REL} under nonNpmAssets or firstPartyAssets`);
  }

  return {
    ok: problems.length === 0,
    problems,
    components,
    nonNpmAssets: resolvedAssets,
    emittedOutputs,
    externalsByTarget,
    repoInputs: [...repoInputs].sort(asciiCompare),
    overrides,
  };
};

const escapeMarkdownCell = (value) => value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

export const renderBundledPackagesMarkdown = (components) => {
  const lines = [
    `The table below lists all ${String(components.length)} third-party JavaScript and runtime packages bundled into the renderer (\`dist/web\`), desktop main/preload (\`dist-electron\`), packaged CLI (\`Contents/Resources/cli/index.js\`), or copied into packaged \`node_modules\`, derived directly from bundler module graphs and packaging inputs. Full verbatim licence texts and copyright notices for every entry are in [\`${LICENSES_TXT_REL}\`](${LICENSES_TXT_REL}) (packaged at \`Contents/Resources/${LICENSES_TXT_REL}\`).`,
    '',
    '| Package | Version | Licence | Shipped in | Copyright / Notice |',
    '| --- | --- | --- | --- | --- |',
  ];

  for (const comp of components) {
    const licenceCell = comp.isDualChoice
      ? `\`${comp.effectiveLicense}\` (chosen from \`${comp.declaredLicense}\`)`
      : `\`${comp.effectiveLicense}\``;
    const copyrightSummary = comp.copyrights.length > 0
      ? escapeMarkdownCell(comp.copyrights[0])
      : `See \`${LICENSES_TXT_REL}\``;
    lines.push(
      `| \`${comp.name}\` | \`${comp.version}\` | ${licenceCell} | ${comp.targets.map((t) => `\`${t}\``).join(', ')} | ${copyrightSummary} |`,
    );
  }
  return lines.join('\n');
};

export const renderBundledAssetsMarkdown = (nonNpmAssets) => {
  if (nonNpmAssets.length === 0) return 'No non-npm third-party data, font, icon, or model assets are bundled.';
  const lines = [
    '| Asset | Version | Licence | Bundled source | Attribution / Source |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const asset of nonNpmAssets) {
    lines.push(
      `| ${escapeMarkdownCell(asset.name)} | \`${asset.version}\` | \`${asset.license}\` | \`${asset.repoAssetPath}\` | ${escapeMarkdownCell(asset.source)} |`,
    );
  }
  return lines.join('\n');
};

export const replaceManagedBlock = (markdown, startMarker, endMarker, body) => {
  const startIdx = markdown.indexOf(startMarker);
  const endIdx = markdown.indexOf(endMarker);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(`THIRD_PARTY_NOTICES.md is missing managed markers ${startMarker} ... ${endMarker}`);
  }
  const before = markdown.slice(0, startIdx + startMarker.length);
  const after = markdown.slice(endIdx);
  return normalizeLf(`${before}\n\n${body}\n\n${after}`);
};

export const renderNoticesMarkdown = (templateMarkdown, { components, nonNpmAssets }) => {
  const withPackages = replaceManagedBlock(
    templateMarkdown,
    GENERATED_PACKAGES_START,
    GENERATED_PACKAGES_END,
    renderBundledPackagesMarkdown(components),
  );
  const withAssets = replaceManagedBlock(
    withPackages,
    GENERATED_ASSETS_START,
    GENERATED_ASSETS_END,
    renderBundledAssetsMarkdown(nonNpmAssets),
  );
  return `${normalizeLf(withAssets).trimEnd()}\n`;
};

export const renderFullLicensesText = ({ components, nonNpmAssets }) => {
  const lines = [
    'AI Video Cataloger — Third-Party Licence Texts and Copyright Notices',
    '====================================================================',
    '',
    'This file contains verbatim licence texts and copyright notices for all',
    'third-party JavaScript packages, copied runtime node_modules packages, and',
    'bundled third-party data/icon assets redistributed inside the application.',
    '',
    'Additional verbatim notices packaged separately inside the macOS bundle:',
    '- Electron and Chromium/Node.js: Contents/Resources/electron-licenses/LICENSE',
    '  and Contents/Resources/electron-licenses/LICENSES.chromium.html',
    '- ONNX Runtime native sub-components: Contents/Resources/onnxruntime-licenses/LICENSE',
    '  and Contents/Resources/onnxruntime-licenses/ThirdPartyNotices.txt',
    '- FFmpeg and dav1d: Contents/Resources/ffmpeg/licenses/',
    '',
  ];

  for (const comp of components) {
    lines.push('====================================================================');
    lines.push(`Component: ${comp.name}`);
    lines.push(`Version: ${comp.version}`);
    lines.push(`Licence: ${comp.effectiveLicense}`);
    if (comp.declaredLicense !== null && comp.declaredLicense !== comp.effectiveLicense) {
      lines.push(`Declared licence: ${comp.declaredLicense}`);
    }
    if (comp.isDualChoice) {
      lines.push(`Dual-licence selection: ${comp.effectiveLicense}`);
    }
    lines.push(`Shipped via: ${comp.targets.join(', ')}`);
    lines.push(`Licence source: ${comp.licenseSources.join(', ')}`);
    if (comp.override !== null) {
      lines.push(`Override source: ${comp.override.source}`);
      lines.push(`Override reason: ${comp.override.reason}`);
    }
    for (const pointer of comp.externalNoticePointers) {
      lines.push(`Additional notices packaged at: ${pointer}`);
    }
    lines.push('--------------------------------------------------------------------');
    for (let i = 0; i < comp.licenseTexts.length; i += 1) {
      const item = comp.licenseTexts[i];
      if (comp.licenseTexts.length > 1) lines.push(`[${item.file}]`);
      lines.push(item.text);
      if (i + 1 < comp.licenseTexts.length) lines.push('');
    }
    for (const notice of comp.noticeTexts) {
      lines.push('');
      lines.push(`[NOTICE: ${notice.file}]`);
      lines.push(notice.text);
    }
    lines.push('');
  }

  for (const asset of nonNpmAssets) {
    lines.push('====================================================================');
    lines.push(`Asset: ${asset.name}`);
    lines.push(`Version: ${asset.version}`);
    lines.push(`Licence: ${asset.license}`);
    lines.push(`Bundled file: ${asset.repoAssetPath}`);
    lines.push(`Source: ${asset.source}`);
    lines.push(`Licence source: ${asset.licenseSource}`);
    lines.push(`Note: ${asset.reason}`);
    lines.push('--------------------------------------------------------------------');
    lines.push(asset.licenseText);
    if (asset.noticeText.length > 0) {
      lines.push('');
      lines.push(asset.noticeText);
    }
    lines.push('');
  }

  return `${normalizeLf(lines.join('\n')).trimEnd()}\n`;
};

const walkFilesSync = (rootDir) => {
  const out = [];
  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else out.push(full);
    }
  };
  visit(rootDir);
  return out.sort(asciiCompare);
};

export const verifyNoticesDocumentsContainComponents = ({ noticesMarkdown, licensesText, components, nonNpmAssets }) => {
  const problems = [];
  if (noticesMarkdown.includes('\r')) problems.push('THIRD_PARTY_NOTICES.md contains CR line endings (expected LF)');
  if (licensesText.includes('\r')) problems.push('THIRD_PARTY_LICENSES.txt contains CR line endings (expected LF)');

  for (const comp of components) {
    const mdNeedle = `| \`${comp.name}\` | \`${comp.version}\` |`;
    if (!noticesMarkdown.includes(mdNeedle)) {
      problems.push(`THIRD_PARTY_NOTICES.md is missing table entry for ${comp.key}`);
    }
    const txtHeader = `Component: ${comp.name}\nVersion: ${comp.version}\n`;
    if (!licensesText.includes(txtHeader)) {
      problems.push(`THIRD_PARTY_LICENSES.txt is missing licence section for ${comp.key}`);
    }
  }

  for (const asset of nonNpmAssets) {
    if (!noticesMarkdown.includes(`\`${asset.repoAssetPath}\``)) {
      problems.push(`THIRD_PARTY_NOTICES.md is missing asset entry for ${asset.repoAssetPath}`);
    }
    if (!licensesText.includes(`Bundled file: ${asset.repoAssetPath}\n`)) {
      problems.push(`THIRD_PARTY_LICENSES.txt is missing asset section for ${asset.repoAssetPath}`);
    }
  }

  return { ok: problems.length === 0, problems };
};

export const checkRepoNotices = ({
  repoRoot = REPO_ROOT,
  metaDir = path.join(repoRoot, BUNDLE_META_REL_DIR),
  overridesPath = path.join(repoRoot, OVERRIDES_REL),
  noticesPath = path.join(repoRoot, NOTICES_MD_REL),
  licensesPath = path.join(repoRoot, LICENSES_TXT_REL),
  preloadedMetas = null,
  write = false,
} = {}) => {
  const inventory = collectShippedInventory({ repoRoot, metaDir, overridesPath, preloadedMetas });
  if (!inventory.ok) {
    return { ok: false, problems: inventory.problems, inventory };
  }

  if (!existsSync(noticesPath)) {
    return { ok: false, problems: [`missing ${NOTICES_MD_REL}`], inventory };
  }
  const currentNotices = readFileSync(noticesPath, 'utf8');
  let expectedNotices;
  try {
    expectedNotices = renderNoticesMarkdown(currentNotices, inventory);
  } catch (error) {
    return { ok: false, problems: [error.message], inventory };
  }
  const expectedLicenses = renderFullLicensesText(inventory);

  if (write) {
    writeFileSync(noticesPath, expectedNotices, 'utf8');
    writeFileSync(licensesPath, expectedLicenses, 'utf8');
    return { ok: true, problems: [], inventory, expectedNotices, expectedLicenses };
  }

  const problems = [];
  if (!existsSync(licensesPath)) {
    problems.push(`missing ${LICENSES_TXT_REL} — run: pnpm run notices:generate`);
  } else {
    const currentLicenses = readFileSync(licensesPath, 'utf8');
    const coverage = verifyNoticesDocumentsContainComponents({
      noticesMarkdown: currentNotices,
      licensesText: currentLicenses,
      components: inventory.components,
      nonNpmAssets: inventory.nonNpmAssets,
    });
    problems.push(...coverage.problems);
    if (currentNotices !== expectedNotices) {
      problems.push(`${NOTICES_MD_REL} is out of date with bundled components — run: pnpm run notices:generate`);
    }
    if (currentLicenses !== expectedLicenses) {
      problems.push(`${LICENSES_TXT_REL} is out of date with installed package licence texts — run: pnpm run notices:generate`);
    }
  }

  return { ok: problems.length === 0, problems, inventory, expectedNotices, expectedLicenses };
};

const loadAsar = () => {
  const require = createRequire(import.meta.url);
  const builderRequire = createRequire(require.resolve('electron-builder'));
  const appBuilderRequire = createRequire(builderRequire.resolve('app-builder-lib'));
  return appBuilderRequire('@electron/asar');
};

export const verifyPackagedAppNotices = ({
  appPath,
  repoRoot = REPO_ROOT,
  metaDir = path.join(repoRoot, BUNDLE_META_REL_DIR),
  overridesPath = path.join(repoRoot, OVERRIDES_REL),
  asarApi = null,
  beforeSigning = false,
} = {}) => {
  const problems = [];
  const inventory = collectShippedInventory({ repoRoot, metaDir, overridesPath });
  if (!inventory.ok) {
    return { ok: false, problems: inventory.problems, discoveredBundlePackages: [] };
  }

  const resourcesDir = path.join(appPath, 'Contents', 'Resources');
  const bundledNoticesPath = path.join(resourcesDir, NOTICES_MD_REL);
  const bundledLicensesPath = path.join(resourcesDir, LICENSES_TXT_REL);

  const checkRegular = (filePath, label) => {
    let info;
    try {
      info = lstatSync(filePath);
    } catch {
      problems.push(`packaged app is missing ${label} (expected ${filePath})`);
      return null;
    }
    if (info.isSymbolicLink() || !info.isFile() || info.size === 0) {
      problems.push(`packaged ${label} must be a non-empty regular file (${filePath})`);
      return null;
    }
    return readFileSync(filePath, 'utf8');
  };

  const bundledNotices = checkRegular(bundledNoticesPath, NOTICES_MD_REL);
  const bundledLicenses = checkRegular(bundledLicensesPath, LICENSES_TXT_REL);

  const asarPath = path.join(resourcesDir, 'app.asar');
  const asar = asarApi ?? loadAsar();
  let asarEntries = [];
  try {
    asarEntries = asar.listPackage(asarPath).map((entry) => entry.replace(/^\/+/, ''));
  } catch (error) {
    problems.push(`cannot inspect app.asar for third-party notice verification: ${error.message}`);
    return { ok: false, problems, discoveredBundlePackages: [] };
  }

  const auditedByKey = new Map(inventory.components.map((comp) => [comp.key, comp]));
  const auditedByName = new Set(inventory.components.map((comp) => comp.name));
  const discoveredBundlePackages = new Set();

  const PACKAGE_ROOT_JSON_RE = /(?:^|\/)node_modules\/(?:@[^/]+\/[^/]+|[^/@][^/]*)\/package\.json$/;
  const TOP_LEVEL_NODE_MODULE_RE = /(?:^|\/)node_modules\/(@[^/]+\/[^/]+|[^/@][^/]*)(?:\/|$)/;

  const checkNodeModuleDir = (relPath, location) => {
    const match = TOP_LEVEL_NODE_MODULE_RE.exec(relPath);
    if (match === null) return;
    const pkgName = match[1];
    if (pkgName === '.bin' || pkgName === '.pnpm') return;
    if (!auditedByName.has(pkgName)) {
      problems.push(`unaccounted node_modules package "${pkgName}" in bundle (${location})`);
    }
  };

  const checkPackageJsonBuffer = (buffer, location) => {
    try {
      const parsed = JSON.parse(buffer.toString('utf8'));
      const isRoot = PACKAGE_ROOT_JSON_RE.test(location);
      if (typeof parsed.name !== 'string' || typeof parsed.version !== 'string') {
        if (isRoot) problems.push(`invalid package.json missing name/version in bundle (${location})`);
        return;
      }
      const key = `${parsed.name}@${parsed.version}`;
      discoveredBundlePackages.add(key);
      if (!auditedByKey.has(key)) {
        problems.push(`extra package in bundle without licence notice: ${key} (${location})`);
      }
    } catch (error) {
      problems.push(`unreadable package.json in bundle (${location}): ${error.message}`);
    }
  };

  const runtimeFiles = new Map();
  for (const component of inventory.components) {
    if (!component.targets.includes('node_modules')) continue;
    const dir = path.join(repoRoot, component.relDir);
    const files = [path.join(dir, 'package.json')];
    const trees = component.name === 'onnxruntime-node' ? ['dist', 'bin/napi-v6/darwin/arm64'] : ['dist'];
    for (const tree of trees) {
      const shipped = walkFilesSync(path.join(dir, tree)).filter((file) => !file.endsWith('.d.ts'));
      if (shipped.length === 0) problems.push(`missing installed runtime files: ${component.name}/${tree}`);
      files.push(...shipped);
    }
    for (const file of files) {
      const rel = `node_modules/${component.name}/${toPosix(path.relative(dir, file))}`;
      runtimeFiles.set(rel, file);
    }
  }
  if (runtimeFiles.has('node_modules/onnxruntime-node/package.json')) {
    const link = path.join(resourcesDir, 'cli', 'node_modules');
    if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() !== true ||
        readlinkSync(link) !== '../app.asar.unpacked/node_modules') {
      problems.push('invalid or missing packaged CLI runtime link');
    }
  }
  const checkRuntimeFile = (entry, readBytes) => {
    const source = runtimeFiles.get(entry);
    if (source === undefined) {
      problems.push(`unexpected runtime file: ${entry}`);
      return;
    }
    // Signing changes Mach-O bytes, so compare those before signing and verify the signature afterwards.
    if (!beforeSigning && /\.(?:node|dylib)$/.test(entry)) return;
    const expected = readFileSync(source);
    const actual = readBytes();
    if (expected.equals(actual)) return;
    if (entry.endsWith('/package.json')) {
      // electron-builder strips scripts and keywords from dependency manifests.
      const manifest = JSON.parse(expected.toString('utf8'));
      delete manifest.scripts;
      delete manifest.keywords;
      try {
        if (isDeepStrictEqual(manifest, JSON.parse(actual.toString('utf8')))) return;
      } catch {
        problems.push(`unreadable runtime manifest: ${entry}`);
      }
    }
    problems.push(`runtime file differs from installed package: ${entry}`);
  };

  const asarEntrySet = new Set(asarEntries);
  const directories = new Set(asarEntries.map((entry) => path.posix.dirname(entry)));
  for (const entry of runtimeFiles.keys()) {
    if (!asarEntrySet.has(entry)) {
      problems.push(`missing runtime file in app.asar: ${entry}`);
    }
  }
  const unpackedEntries = new Set();
  const seenAsarNodeModuleNames = new Set();
  for (const entry of asarEntries) {
    if (entry.includes('/node_modules/')) problems.push(`unexpected nested package in app.asar: ${entry}`);
    if (entry.startsWith('node_modules/')) {
      if (directories.has(entry)) continue;
      if (asar.statFile(asarPath, entry).unpacked === true) {
        unpackedEntries.add(entry);
        continue;
      }
      if (/^node_modules\/onnxruntime-(?:node|common)\//.test(entry)) {
        problems.push(`runtime file unavailable to packaged CLI: ${entry}`);
      }
      checkRuntimeFile(entry, () => asar.extractFile(asarPath, entry));
      if (path.basename(entry) === 'package.json') {
        checkPackageJsonBuffer(asar.extractFile(asarPath, entry), `app.asar/${entry}`);
      } else {
        const match = TOP_LEVEL_NODE_MODULE_RE.exec(entry);
        if (match !== null && !seenAsarNodeModuleNames.has(match[1])) {
          seenAsarNodeModuleNames.add(match[1]);
          checkNodeModuleDir(entry, `app.asar/${entry}`);
        }
      }
    }
    if (NATIVE_OR_RESOURCE_EXTENSION_RE.test(entry)) {
      const allowedOnnx = /^node_modules\/onnxruntime-node\/bin\/napi-v6\/darwin\/arm64\/(?:onnxruntime_binding\.node|libonnxruntime(?:\.\d+)*\.dylib)$/.test(entry);
      if (!allowedOnnx) {
        problems.push(`unexpected native/model/font asset in app.asar: ${entry}`);
      }
    }
  }

  for (const [outFile, expected] of inventory.emittedOutputs) {
    if (outFile.startsWith('dist/web/') || outFile.startsWith('dist-electron/')) {
      if (!asarEntrySet.has(outFile)) {
        problems.push(`expected built bundle file missing from app.asar: ${outFile}`);
        continue;
      }
      const bytes = asar.extractFile(asarPath, outFile);
      const actualSha = sha256Buffer(bytes);
      if (actualSha !== expected.sha256) {
        problems.push(`bundled file ${outFile} inside app.asar does not match audited bundler metadata SHA-256`);
      }
    } else if (outFile.startsWith('dist/cli/')) {
      const cliRel = outFile.slice('dist/cli/'.length);
      const cliAbs = path.join(resourcesDir, 'cli', cliRel);
      if (!existsSync(cliAbs)) {
        problems.push(`expected packaged CLI bundle file missing: Contents/Resources/cli/${cliRel}`);
        continue;
      }
      const actualSha = sha256Buffer(readFileSync(cliAbs));
      if (actualSha !== expected.sha256) {
        problems.push(`packaged CLI file Contents/Resources/cli/${cliRel} does not match audited bundler metadata SHA-256`);
      }
    }
  }

  for (const entry of asarEntries) {
    if ((entry.startsWith('dist-electron/') || entry.startsWith('dist/web/')) && !entry.endsWith('/')) {
      const isDirEntry = asarEntries.some((other) => other.startsWith(`${entry}/`));
      if (!isDirEntry && !inventory.emittedOutputs.has(entry)) {
        problems.push(`unexpected extra file in app.asar bundle output: ${entry}`);
      }
    }
  }

  const allAppFiles = walkFilesSync(appPath);
  const seenUnpackedNodeModuleNames = new Set();
  for (const absFile of allAppFiles) {
    const relFromApp = toPosix(path.relative(appPath, absFile));
    if (relFromApp.startsWith('Contents/Frameworks/')) continue;
    if (relFromApp.startsWith('Contents/Resources/ffmpeg/')) continue;

    const statInfo = lstatSync(absFile);
    if (relFromApp.startsWith('Contents/Resources/app.asar.unpacked/node_modules/') && statInfo.isSymbolicLink()) {
      problems.push(`unexpected symlink inside app.asar.unpacked/node_modules: ${relFromApp}`);
      continue;
    }

    if (relFromApp.startsWith('Contents/Resources/cli/')) {
      const cliSub = relFromApp.slice('Contents/Resources/cli/'.length);
      if (cliSub !== 'node_modules' && cliSub !== 'package.json' && !cliSub.startsWith('node_modules/')) {
        const expectedCliOut = `dist/cli/${cliSub}`;
        if (!inventory.emittedOutputs.has(expectedCliOut)) {
          problems.push(`unexpected extra file in packaged CLI output: ${relFromApp}`);
        }
      }
    }

    if (relFromApp.includes('/node_modules/')) {
      const entry = relFromApp.slice('Contents/Resources/app.asar.unpacked/'.length);
      if (!relFromApp.startsWith('Contents/Resources/app.asar.unpacked/') || !unpackedEntries.delete(entry)) {
        problems.push(`unexpected runtime file outside app.asar inventory: ${relFromApp}`);
      } else {
        checkRuntimeFile(entry, () => readFileSync(absFile));
      }
      if (path.basename(relFromApp) === 'package.json') {
        if (!statInfo.isSymbolicLink() && statInfo.isFile()) {
          checkPackageJsonBuffer(readFileSync(absFile), relFromApp);
        }
      } else {
        const match = TOP_LEVEL_NODE_MODULE_RE.exec(relFromApp);
        if (match !== null && !seenUnpackedNodeModuleNames.has(match[1])) {
          seenUnpackedNodeModuleNames.add(match[1]);
          checkNodeModuleDir(relFromApp, relFromApp);
        }
      }
    }

    if (NATIVE_OR_RESOURCE_EXTENSION_RE.test(relFromApp)) {
      const allowedOnnxUnpacked =
        /^Contents\/Resources\/app\.asar\.unpacked\/node_modules\/onnxruntime-node\/bin\/napi-v6\/darwin\/arm64\/(?:onnxruntime_binding\.node|libonnxruntime(?:\.\d+)*\.dylib)$/.test(
          relFromApp,
        );
      if (!allowedOnnxUnpacked) {
        problems.push(`unexpected native/model/font asset in packaged app: ${relFromApp}`);
      }
    }
  }

  for (const entry of unpackedEntries) problems.push(`missing runtime file in app.asar.unpacked: ${entry}`);

  for (const [pkgName, spec] of Object.entries(inventory.overrides.externalNoticePackages)) {
    const resolved = resolveDirectNodeModulePackage(pkgName, repoRoot);
    if (resolved === null) continue;
    if (typeof spec.version === 'string' && spec.version !== resolved.version) {
      problems.push(
        `external notice package "${pkgName}" version mismatch: override pins "${spec.version}", installed is "${resolved.version}"`,
      );
      continue;
    }
    const pkgDir = path.resolve(realpathSync(repoRoot), resolved.relDir);
    for (const pair of spec.packagedFiles ?? []) {
      const sourcePath = pair.fromRepo !== undefined
        ? path.resolve(realpathSync(repoRoot), pair.fromRepo)
        : path.join(pkgDir, pair.from);
      const sourceLabel = pair.fromRepo ?? `${pkgName}/${pair.from}`;
      const destPath = path.join(resourcesDir, pair.to);
      if (!existsSync(sourcePath)) {
        problems.push(`missing upstream notice source ${sourceLabel}`);
        continue;
      }
      const sourceBytes = readFileSync(sourcePath);
      if (typeof pair.sha256 === 'string' && sha256Buffer(sourceBytes) !== pair.sha256) {
        problems.push(`upstream notice source ${sourceLabel} SHA-256 mismatch`);
        continue;
      }
      let destInfo;
      try {
        destInfo = lstatSync(destPath);
      } catch {
        problems.push(`packaged app is missing Contents/Resources/${pair.to}`);
        continue;
      }
      if (destInfo.isSymbolicLink() || !destInfo.isFile() || destInfo.size === 0) {
        problems.push(`packaged Contents/Resources/${pair.to} must be a non-empty regular file`);
        continue;
      }
      if (!sourceBytes.equals(readFileSync(destPath))) {
        problems.push(`packaged Contents/Resources/${pair.to} does not match ${sourceLabel}`);
      }
    }
  }

  if (bundledNotices !== null && bundledLicenses !== null) {
    const docCoverage = verifyNoticesDocumentsContainComponents({
      noticesMarkdown: bundledNotices,
      licensesText: bundledLicenses,
      components: inventory.components,
      nonNpmAssets: inventory.nonNpmAssets,
    });
    problems.push(...docCoverage.problems);

    const expectedNotices = renderNoticesMarkdown(readFileSync(path.join(repoRoot, NOTICES_MD_REL), 'utf8'), inventory);
    const expectedLicenses = renderFullLicensesText(inventory);
    if (bundledNotices !== expectedNotices) {
      problems.push(`packaged Contents/Resources/${NOTICES_MD_REL} does not match expected generated notices`);
    }
    if (bundledLicenses !== expectedLicenses) {
      problems.push(`packaged Contents/Resources/${LICENSES_TXT_REL} does not match expected generated licence texts`);
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    discoveredBundlePackages: [...discoveredBundlePackages].sort(asciiCompare),
    componentCount: inventory.components.length,
    assetCount: inventory.nonNpmAssets.length,
  };
};

export const parseLockfileProdClosure = (lockfileText) => {
  const lines = normalizeLf(lockfileText).split('\n');
  let section = '';
  let inDeps = false;
  let curPkg = null;
  const prodRoots = [];

  for (const line of lines) {
    if (/^[a-zA-Z]/.test(line)) {
      section = line.split(':')[0];
      inDeps = false;
    }
    if (section === 'importers') {
      if (/^ {4}dependencies:$/.test(line)) {
        inDeps = true;
        continue;
      }
      if (/^ {4}devDependencies:$/.test(line)) {
        inDeps = false;
        continue;
      }
      if (inDeps) {
        const pkgMatch = /^ {6}(.+):$/.exec(line);
        if (pkgMatch !== null) curPkg = pkgMatch[1].replace(/^'|'$/g, '');
        const verMatch = /^ {8}version:\s+(.+)$/.exec(line);
        if (verMatch !== null && curPkg !== null) prodRoots.push(`${curPkg}@${verMatch[1].trim()}`);
      }
    }
  }

  const snapDeps = new Map();
  let curSnap = null;
  let inSnapSub = false;
  for (const line of lines) {
    if (/^[a-zA-Z]/.test(line)) {
      section = line.split(':')[0];
      curSnap = null;
      inSnapSub = false;
    }
    if (section === 'snapshots') {
      const snapMatch = /^ {2}([^ ].+):$/.exec(line);
      if (snapMatch !== null) {
        curSnap = snapMatch[1].replace(/^'|'$/g, '');
        snapDeps.set(curSnap, []);
        inSnapSub = false;
        continue;
      }
      if (/^ {4}(?:dependencies|optionalDependencies):$/.test(line)) {
        inSnapSub = true;
        continue;
      }
      if (/^ {4}[a-zA-Z]/.test(line)) {
        inSnapSub = false;
        continue;
      }
      if (inSnapSub && curSnap !== null) {
        const depMatch = /^ {6}([^:]+):\s+(.+)$/.exec(line);
        if (depMatch !== null) {
          const dn = depMatch[1].replace(/^'|'$/g, '');
          const dv = depMatch[2].trim().replace(/^'|'$/g, '');
          snapDeps.get(curSnap).push(`${dn}@${dv}`);
        }
      }
    }
  }

  const visited = new Set();
  const queue = [...prodRoots];
  while (queue.length > 0) {
    const key = queue.shift();
    if (visited.has(key)) continue;
    visited.add(key);
    for (const dep of snapDeps.get(key) ?? []) {
      if (!visited.has(dep)) queue.push(dep);
    }
  }

  const closure = new Set();
  for (const entry of visited) {
    closure.add(entry.replace(/\(.*$/, ''));
  }
  return [...closure].sort(asciiCompare);
};

const isDirect =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirect) {
  const args = process.argv.slice(2);
  const writeMode = args.includes('--write') || args.includes('--generate');
  const reportDiff = args.includes('--report-diff');
  const freshEsbuild = args.includes('--fresh-esbuild');
  const preloadedMetas = freshEsbuild ? await computeInMemoryEsbuildMetas(REPO_ROOT) : null;

  if (reportDiff) {
    const inventory = collectShippedInventory({ repoRoot: REPO_ROOT, preloadedMetas });
    const lockClosure = parseLockfileProdClosure(readFileSync(path.join(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8'));
    const shippedKeys = new Set(inventory.components.map((comp) => comp.key));
    const lockSet = new Set(lockClosure);
    const inLockNotShipped = lockClosure.filter((key) => !shippedKeys.has(key));
    const shippedNotInLock = [...shippedKeys].filter((key) => !lockSet.has(key)).sort(asciiCompare);
    const byLicense = new Map();
    for (const comp of inventory.components) {
      byLicense.set(comp.effectiveLicense, (byLicense.get(comp.effectiveLicense) ?? 0) + 1);
    }
    process.stdout.write(
      JSON.stringify(
        {
          shippedCount: inventory.components.length,
          lockfileProdClosureCount: lockClosure.length,
          inLockNotShippedCount: inLockNotShipped.length,
          shippedNotInLockCount: shippedNotInLock.length,
          byLicense: Object.fromEntries([...byLicense.entries()].sort((a, b) => asciiCompare(a[0], b[0]))),
          problems: inventory.problems,
          shipped: inventory.components.map((c) => ({
            key: c.key,
            license: c.effectiveLicense,
            declared: c.declaredLicense,
            targets: c.targets,
            licenseSources: c.licenseSources,
          })),
          inLockNotShipped,
          shippedNotInLock,
        },
        null,
        2,
      ) + '\n',
    );
    process.exit(inventory.ok ? 0 : 1);
  }

  const result = checkRepoNotices({ repoRoot: REPO_ROOT, preloadedMetas, write: writeMode });
  if (!result.ok) {
    process.stderr.write(`third-party-notices: FAIL\n  - ${result.problems.join('\n  - ')}\n`);
    process.exit(1);
  }
  const verb = writeMode ? 'generated' : 'verified';
  process.stdout.write(
    `third-party-notices: OK (${verb}) — ${String(result.inventory.components.length)} packages and ${String(result.inventory.nonNpmAssets.length)} non-npm asset(s)\n`,
  );
}
