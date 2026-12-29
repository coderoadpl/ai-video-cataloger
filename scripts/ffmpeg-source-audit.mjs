import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

const BUILD_GENERATED_FILES = new Set([
  'config.h',
  'config_components.h',
  'libavcodec/bsf_list.c',
  'libavcodec/codec_list.c',
  'libavcodec/parser_list.c',
  'libavdevice/indev_list.c',
  'libavdevice/outdev_list.c',
  'libavfilter/filter_list.c',
  'libavformat/demuxer_list.c',
  'libavformat/muxer_list.c',
  'libavformat/protocol_list.c',
  'libavutil/avconfig.h',
  'libavutil/ffversion.h',
  'include/vcs_version.h',
]);

// Compiled object files produced without a Makefile .d dependency file (e.g. bin2c assets).
// Any other .o without a .d fails the audit so new unmonitored inputs cannot slip in silently.
export const EXPLICIT_NON_DEP_OBJECTS = Object.freeze({
  'fftools/resources/graph.css.o': Object.freeze({
    sourceRelPath: 'fftools/resources/graph.css',
    reason: 'embedded CSS stylesheet compiled via ffbuild/bin2c without a .d file',
  }),
  'fftools/resources/graph.html.o': Object.freeze({
    sourceRelPath: 'fftools/resources/graph.html',
    reason: 'embedded HTML template compiled via ffbuild/bin2c without a .d file',
  }),
});

export const ALLOWED_SPDX_IDENTIFIERS = Object.freeze(
  new Set([
    'LGPL-2.1-or-later',
    'LGPL-2.1+',
    'LGPL-2.1-only',
    'LGPL-2.0-or-later',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'MIT',
    'ISC',
    'Zlib',
    'BSL-1.0',
    'IJG',
  ]),
);

const SHORT_GPL_RE = /(?<![A-Za-z])A?GPL(?:v[23]\+?|[- ]?[23](?:\.0)?\+?)?\b/i;

const NOTICE_HINT_RE =
  /\b(?:GNU\s+(?:Affero\s+|Lesser\s+|Library\s+)?(?:General\s+)?Public\s+License\b|Boost\s+Software\s+License\b|Redistribution\s+and\s+use\s+in\s+source\s+and\s+binary\s+forms\b|Permission\s+is\s+hereby\s+granted,\s+free\s+of\s+charge\b|Permission\s+to\s+use,\s+copy,\s+modify,\s+and(?:\/or)?\s+distribute\s+this\s+software\b|Independent\s+JPEG\s+Group\b|This\s+software\s+is\s+provided\s+['"]as-is['"]|Apache\s+License\b|Mozilla\s+Public\s+License\b|SPDX-License-Identifier\b|LicenseRef-|non-?commercial\s+use\b|not\s+for\s+commercial\b|proprietary\s+and\s+confidential\b)|(?<![A-Za-z])A?GPL(?:v[23]\+?|[- ]?[23](?:\.0)?\+?)?\b/i;

const asciiCompare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const toDirPrefix = (dirPath) => (dirPath.endsWith(path.sep) ? dirPath : `${dirPath}${path.sep}`);

export const resolveAllowedSystemHeaderPrefixes = ({
  sdkPath = null,
  developerDir = null,
  clangPath = null,
  cltPath = '/Library/Developer/CommandLineTools',
} = {}) => {
  const prefixes = new Set(['/usr/include/', '/System/Library/Frameworks/']);
  const addDir = (candidate) => {
    if (typeof candidate !== 'string' || candidate.trim().length === 0) return;
    const normalized = path.resolve(candidate.trim());
    prefixes.add(toDirPrefix(normalized));
    if (existsSync(normalized)) {
      prefixes.add(toDirPrefix(realpathSync(normalized)));
    }
  };

  addDir(cltPath);
  addDir(sdkPath);
  addDir(developerDir);
  if (typeof clangPath === 'string' && clangPath.trim().length > 0) {
    const resolvedClang = path.resolve(clangPath.trim());
    addDir(path.resolve(path.dirname(resolvedClang), '..'));
    if (existsSync(resolvedClang)) {
      addDir(path.resolve(path.dirname(realpathSync(resolvedClang)), '..'));
    }
  }
  return [...prefixes].sort(asciiCompare);
};

const captureTrimmed = (cmd, args) => {
  const res = spawnSync(cmd, args, { encoding: 'utf8' });
  if (res.error || res.status !== 0) return null;
  const out = res.stdout.trim();
  return out.length > 0 ? out : null;
};

export const detectAllowedSystemHeaderPrefixes = () =>
  resolveAllowedSystemHeaderPrefixes({
    sdkPath: captureTrimmed('/usr/bin/xcrun', ['--show-sdk-path']),
    developerDir: captureTrimmed('/usr/bin/xcode-select', ['-p']),
    clangPath: captureTrimmed('/usr/bin/xcrun', ['--find', 'clang']),
  });

// Tokenize C/assembly comments while skipping string and char literals so runtime text tables (like fftools/opt_common.c) are ignored.
const extractCommentBlocks = (source, { allowSemicolon = false } = {}) => {
  const blocks = [];
  const len = source.length;
  let i = 0;
  let seenCode = false;

  const skipString = (quote) => {
    i += 1;
    while (i < len) {
      if (source[i] === '\\') {
        i += 2;
        continue;
      }
      if (source[i] === quote) {
        i += 1;
        return;
      }
      if (source[i] === '\n') return;
      i += 1;
    }
  };

  while (i < len) {
    const ch = source[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if (ch === '/' && source[i + 1] === '*') {
      const start = i;
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        i += 1;
      }
      if (i < len) i += 2;
      blocks.push({ text: source.slice(start, i), leading: !seenCode });
      continue;
    }

    if (ch === '/' && source[i + 1] === '/') {
      const start = i;
      while (i < len) {
        while (i < len && source[i] !== '\n') i += 1;
        let next = i;
        if (source[next] === '\n') next += 1;
        while (next < len && (source[next] === ' ' || source[next] === '\t')) next += 1;
        if (source[next] === '/' && source[next + 1] === '/') {
          i = next;
          continue;
        }
        break;
      }
      blocks.push({ text: source.slice(start, i), leading: !seenCode });
      continue;
    }

    if (allowSemicolon && ch === ';') {
      const start = i;
      while (i < len) {
        while (i < len && source[i] !== '\n') i += 1;
        let next = i;
        if (source[next] === '\n') next += 1;
        while (next < len && (source[next] === ' ' || source[next] === '\t')) next += 1;
        if (source[next] === ';') {
          i = next;
          continue;
        }
        break;
      }
      blocks.push({ text: source.slice(start, i), leading: !seenCode });
      continue;
    }

    seenCode = true;
    if (ch === '"' || ch === "'") {
      skipString(ch);
      continue;
    }
    i += 1;
  }

  return blocks;
};

const stripCommentPrefix = (line) =>
  line.replace(/^\s*(?:\/\*+|\*+\/|\*+|\/\/+|;+|#+)\s?/, '').replace(/\*+\/\s*$/, '');

const normalizeCommentText = (block) =>
  block.split(/\r?\n/).map(stripCommentPrefix).join(' ').replace(/\s+/g, ' ').trim();

const spdxTagClass = (expr) => {
  if (expr.startsWith('LGPL-2')) return 'lgpl-2.1-plus';
  if (expr.startsWith('BSD-')) return 'bsd';
  if (expr === 'MIT') return 'mit';
  if (expr === 'ISC') return 'isc';
  if (expr === 'Zlib') return 'zlib';
  if (expr === 'BSL-1.0') return 'bsl-1.0';
  if (expr === 'IJG') return 'ijg';
  return null;
};

// Classify a single comment block on its own so a later disallowed block cannot hide behind an earlier LGPL header.
const classifyNoticeBlock = (blockText) => {
  const spdxTags = [];
  for (const rawLine of blockText.split(/\r?\n/)) {
    const cleanLine = stripCommentPrefix(rawLine).trim();
    const match = /\bSPDX-License-Identifier:\s*(.+)$/i.exec(cleanLine);
    if (match === null) continue;
    const expr = match[1].trim();
    if (!ALLOWED_SPDX_IDENTIFIERS.has(expr)) {
      return {
        allowed: false,
        licenseClass: 'spdx-disallowed',
        reason: `disallowed or unknown SPDX-License-Identifier "${expr}"`,
        tags: [],
      };
    }
    const mapped = spdxTagClass(expr);
    if (mapped !== null) spdxTags.push(mapped);
  }

  const normalized = normalizeCommentText(blockText);
  const hasAgpl =
    /\bGNU\s+Affero\s+(?:General\s+)?Public\s+License\b/i.test(normalized) ||
    /(?<![A-Za-z])AGPL(?:v?3|[- ]?3(?:\.0)?)?\b/i.test(normalized);
  if (hasAgpl) {
    return { allowed: false, licenseClass: 'agpl', reason: 'AGPL notice is not permitted in an LGPL-2.1+ build', tags: [] };
  }

  const hasGpl =
    /\bGNU\s+(?:General\s+)?Public\s+License\b/i.test(normalized) || SHORT_GPL_RE.test(normalized);
  if (hasGpl) {
    return {
      allowed: false,
      licenseClass: 'gpl',
      reason: 'GPL (non-Lesser) notice is not permitted in an LGPL-2.1+ build',
      tags: [],
    };
  }

  const hasNonfree =
    /\b(?:non-?commercial\s+use|not\s+for\s+commercial|proprietary\s+and\s+confidential|LicenseRef-)\b/i.test(normalized);
  if (hasNonfree) {
    return {
      allowed: false,
      licenseClass: 'nonfree',
      reason: 'nonfree or commercial-restriction notice is not permitted in an LGPL-2.1+ build',
      tags: [],
    };
  }

  if (/\bApache\s+License\b/i.test(normalized)) {
    return {
      allowed: false,
      licenseClass: 'apache',
      reason: 'Apache licence is not compatible with LGPL-2.1 without version 3',
      tags: [],
    };
  }
  if (/\bMozilla\s+Public\s+License\b/i.test(normalized)) {
    return {
      allowed: false,
      licenseClass: 'mpl',
      reason: 'MPL notice is not expected in this LGPL-2.1+ build',
      tags: [],
    };
  }

  const hasLgplText =
    /\bGNU\s+(?:Lesser|Library)\s+(?:General\s+)?Public\s+License\b/i.test(normalized) ||
    /\bLGPL(?:v?[23](?:\.[01])?|[- ]?[23](?:\.[01])?)\b/i.test(normalized);
  const hasLgpl21Or2 =
    hasLgplText &&
    (/\bversion\s+2(?:\.1)?\b/i.test(normalized) ||
      /\bLGPL(?:v?2(?:\.1)?|[- ]?2(?:\.[01])?)(?:\+|(?:-or-later)|(?:-only))?\b/i.test(normalized));
  const hasLgpl3Only =
    hasLgplText &&
    !hasLgpl21Or2 &&
    (/\bversion\s+3\b/i.test(normalized) || /\bLGPL(?:v?3|[- ]?3(?:\.0)?)\b/i.test(normalized));

  if (hasLgpl3Only) {
    return {
      allowed: false,
      licenseClass: 'lgpl-3.0',
      reason: 'LGPL v3-only notice is not permitted in an LGPL-2.1+ build',
      tags: [],
    };
  }
  if (hasLgplText && !hasLgpl21Or2) {
    return {
      allowed: false,
      licenseClass: 'unknown',
      reason: 'LGPL notice without a recognized version (2 or 2.1)',
      tags: [],
    };
  }

  const tags = new Set(spdxTags);
  if (hasLgpl21Or2) tags.add('lgpl-2.1-plus');
  if (/\bIndependent\s+JPEG\s+Group\b/i.test(normalized)) tags.add('ijg');
  const hasBsl10 = /\bBoost\s+Software\s+License\b/i.test(normalized);
  if (hasBsl10) tags.add('bsl-1.0');
  if (/\bThis\s+software\s+is\s+provided\s+['"]as-is['"],\s+without\s+any\s+express\s+or\s+implied\s+warranty\b/i.test(normalized)) {
    tags.add('zlib');
  }
  if (/\bRedistribution\s+and\s+use\s+in\s+source\s+and\s+binary\s+forms\b/i.test(normalized)) tags.add('bsd');
  if (!hasBsl10 && /\bPermission\s+is\s+hereby\s+granted,\s+free\s+of\s+charge\b/i.test(normalized)) tags.add('mit');
  if (/\bPermission\s+to\s+use,\s+copy,\s+modify,\s+and(?:\/or)?\s+distribute\s+this\s+software\b/i.test(normalized)) {
    tags.add('isc');
  }

  if (tags.size === 0) {
    return { allowed: false, licenseClass: 'unknown', reason: 'unrecognized licence notice', tags: [] };
  }
  return { allowed: true, licenseClass: null, reason: null, tags: [...tags] };
};

export const classifySourceNotice = (source, { component = 'ffmpeg', relPath = '' } = {}) => {
  const allowSemicolon = /\.(?:[sS]|asm|inc)$/.test(relPath);
  const blocks = extractCommentBlocks(source, { allowSemicolon });
  const leadingBlocks = blocks.filter((block) => block.leading);
  const postCodeNoticeBlocks = blocks.filter(
    (block) => !block.leading && NOTICE_HINT_RE.test(normalizeCommentText(block.text)),
  );

  if (leadingBlocks.length === 0) {
    return {
      licenseClass: 'no-notice',
      allowed: false,
      includeInNotices: false,
      reason: 'source file has no licence notice',
      noticeText: '',
    };
  }

  // Classify every leading block that carries a licence hint plus every post-code notice block independently.
  const leadingHintBlocks = leadingBlocks.filter((block) => NOTICE_HINT_RE.test(normalizeCommentText(block.text)));
  const blocksToEvaluate =
    leadingHintBlocks.length > 0 ? [...leadingHintBlocks, ...postCodeNoticeBlocks] : [...leadingBlocks, ...postCodeNoticeBlocks];

  const allTags = new Set();
  let leadingHasRecognizedNotice = false;
  for (const block of blocksToEvaluate) {
    const verdict = classifyNoticeBlock(block.text);
    if (!verdict.allowed) {
      return {
        licenseClass: verdict.licenseClass,
        allowed: false,
        includeInNotices: false,
        reason: verdict.reason,
        noticeText: block.text.trim(),
      };
    }
    if (block.leading) leadingHasRecognizedNotice = true;
    for (const tag of verdict.tags) allTags.add(tag);
  }

  if (!leadingHasRecognizedNotice || allTags.size === 0) {
    return {
      licenseClass: 'unknown',
      allowed: false,
      includeInNotices: false,
      reason: 'leading header carries no recognized licence notice',
      noticeText: leadingBlocks.map((block) => block.text.trim()).join('\n\n'),
    };
  }

  const orderedPermissive = ['ijg', 'bsd', 'mit', 'isc', 'zlib', 'bsl-1.0'].filter((tag) => allTags.has(tag));
  const hasLgpl = allTags.has('lgpl-2.1-plus');
  const licenseClass = hasLgpl
    ? orderedPermissive.length === 0
      ? 'lgpl-2.1-plus'
      : `lgpl-2.1-plus+${orderedPermissive.join('+')}`
    : orderedPermissive.join('+');

  // Include every compiled dav1d header (BSD-2-Clause condition 2 requires all copyright holders)
  // and every compiled FFmpeg file whose notice is not plain LGPL-2.1+.
  const includeInNotices = component === 'dav1d' || licenseClass !== 'lgpl-2.1-plus';
  const noticeBlocks = [...leadingHintBlocks, ...postCodeNoticeBlocks];
  const noticeText = noticeBlocks.map((block) => block.text.trim()).join('\n\n').trim();

  return {
    licenseClass,
    allowed: true,
    includeInNotices,
    reason: null,
    noticeText,
  };
};

const isAllowedExternalPath = (realPath, allowedExternalPrefixes) =>
  allowedExternalPrefixes.some((prefix) => realPath.startsWith(prefix));

const splitMakeTokens = (rhs) => {
  const tokens = [];
  let current = '';
  for (let i = 0; i < rhs.length; i += 1) {
    const ch = rhs[i];
    if (ch === '\\' && rhs[i + 1] === ' ') {
      current += ' ';
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
};

export const parseMakeDepFile = (depFilePath, content) => {
  const unwrapped = content.replace(/\\\r?\n/g, ' ').trim();
  if (unwrapped.length === 0) {
    throw new Error(`Dependency file is empty: ${depFilePath}`);
  }
  const colon = unwrapped.indexOf(':');
  if (colon === -1) {
    throw new Error(`Dependency file cannot be parsed (missing ':'): ${depFilePath}`);
  }
  const deps = splitMakeTokens(unwrapped.slice(colon + 1));
  if (deps.length === 0) {
    throw new Error(`Dependency file lists no dependencies: ${depFilePath}`);
  }
  return deps;
};

const walkFiles = (rootDir) => {
  const results = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(fullPath);
      else results.push(fullPath);
    }
  };
  visit(rootDir);
  return results.sort(asciiCompare);
};

export const collectFfmpegCompiledFiles = (
  ffmpegSrcDir,
  ffmpegBuildDir,
  { allowedExternalDirs = [], systemHeaderPrefixes = detectAllowedSystemHeaderPrefixes() } = {},
) => {
  const realSrc = realpathSync(ffmpegSrcDir);
  const realBuild = realpathSync(ffmpegBuildDir);
  const allowedExternalPrefixes = [
    ...systemHeaderPrefixes,
    ...allowedExternalDirs.filter((dir) => existsSync(dir)).map((dir) => toDirPrefix(realpathSync(dir))),
  ];

  const allBuildFiles = walkFiles(realBuild);
  const depFiles = allBuildFiles.filter((filePath) => filePath.endsWith('.d'));
  const objFiles = allBuildFiles.filter((filePath) => filePath.endsWith('.o'));
  if (depFiles.length === 0) {
    throw new Error(`No Makefile .d dependency files found under ${realBuild}`);
  }

  const depSet = new Set(depFiles);
  const nonDepResources = [];
  for (const objPath of objFiles) {
    const expectedDep = `${objPath.slice(0, -2)}.d`;
    if (depSet.has(expectedDep)) continue;
    const relObj = path.relative(realBuild, objPath);
    const known = EXPLICIT_NON_DEP_OBJECTS[relObj];
    if (known === undefined) {
      throw new Error(`Compiled object file has no .d dependency file and is not in EXPLICIT_NON_DEP_OBJECTS: ${relObj}`);
    }
    const resourcePath = path.join(realSrc, known.sourceRelPath);
    if (!existsSync(resourcePath)) {
      throw new Error(`Expected non-dep resource source file is missing: ${known.sourceRelPath}`);
    }
    nonDepResources.push({ objRelPath: relObj, sourceRelPath: known.sourceRelPath });
  }

  const srcFiles = new Set();
  const buildGenFiles = new Set();
  for (const depFile of depFiles) {
    const deps = parseMakeDepFile(depFile, readFileSync(depFile, 'utf8'));
    for (const token of deps) {
      const resolved = path.resolve(realBuild, token);
      if (!existsSync(resolved)) {
        throw new Error(`Missing dependency "${token}" referenced by ${path.relative(realBuild, depFile)}`);
      }
      const real = realpathSync(resolved);
      if (real.startsWith(`${realSrc}${path.sep}`)) {
        srcFiles.add(path.relative(realSrc, real));
      } else if (real.startsWith(`${realBuild}${path.sep}`)) {
        buildGenFiles.add(path.relative(realBuild, real));
      } else if (!isAllowedExternalPath(real, allowedExternalPrefixes)) {
        throw new Error(
          `Unexpected external dependency "${real}" referenced by ${path.relative(realBuild, depFile)}`,
        );
      }
    }
  }

  return {
    depFileCount: depFiles.length,
    sourceFiles: [...srcFiles].sort(asciiCompare),
    buildGeneratedFiles: [...buildGenFiles].sort(asciiCompare),
    nonDepResources: nonDepResources.sort((a, b) => asciiCompare(a.sourceRelPath, b.sourceRelPath)),
  };
};

const collectDav1dCompiledFiles = (
  dav1dSrcDir,
  dav1dBuildDir,
  ninjaBin,
  { systemHeaderPrefixes = detectAllowedSystemHeaderPrefixes() } = {},
) => {
  const realSrc = realpathSync(dav1dSrcDir);
  const realBuild = realpathSync(dav1dBuildDir);
  const depsResult = spawnSync(ninjaBin, ['-C', realBuild, '-t', 'deps'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (depsResult.error) throw depsResult.error;
  if (depsResult.status !== 0) {
    throw new Error(`ninja -t deps failed (exit ${String(depsResult.status)}): ${depsResult.stderr ?? ''}`);
  }

  const inputsResult = spawnSync(ninjaBin, ['-C', realBuild, '-t', 'inputs', 'src/libdav1d.a'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (inputsResult.error) throw inputsResult.error;
  if (inputsResult.status !== 0) {
    throw new Error(`ninja -t inputs failed (exit ${String(inputsResult.status)}): ${inputsResult.stderr ?? ''}`);
  }

  const lines = depsResult.stdout.split(/\r?\n/);
  const recordedTargets = new Set();
  const srcFiles = new Set();
  const buildGenFiles = new Set();
  let currentTarget = null;
  let expectedDeps = 0;
  let seenDeps = 0;

  const finishTarget = () => {
    if (currentTarget !== null && seenDeps !== expectedDeps) {
      throw new Error(
        `ninja -t deps entry for ${currentTarget} listed ${String(seenDeps)} dep(s), expected ${String(expectedDeps)}`,
      );
    }
    currentTarget = null;
    expectedDeps = 0;
    seenDeps = 0;
  };

  for (const line of lines) {
    if (line.trim() === '') {
      finishTarget();
      continue;
    }
    if (line.startsWith('    ')) {
      if (currentTarget === null) {
        throw new Error(`Malformed ninja -t deps output (dependency without target): ${line}`);
      }
      seenDeps += 1;
      const raw = line.trim();
      const resolved = path.resolve(realBuild, raw);
      if (!existsSync(resolved)) {
        throw new Error(`Missing dav1d dependency "${raw}" referenced by ${currentTarget}`);
      }
      const real = realpathSync(resolved);
      if (real.startsWith(`${realSrc}${path.sep}`)) {
        srcFiles.add(path.relative(realSrc, real));
      } else if (real.startsWith(`${realBuild}${path.sep}`)) {
        buildGenFiles.add(path.relative(realBuild, real));
      } else if (!isAllowedExternalPath(real, systemHeaderPrefixes)) {
        throw new Error(`Unexpected external dav1d dependency "${real}" referenced by ${currentTarget}`);
      }
      continue;
    }

    finishTarget();
    const match = /^(.+): #deps (\d+), deps mtime \d+ \((VALID|STALE|MISSING)\)$/.exec(line);
    if (match === null) {
      throw new Error(`Unparseable ninja -t deps header line: ${line}`);
    }
    const [, target, countText, state] = match;
    if (state !== 'VALID') {
      throw new Error(`ninja -t deps entry for ${target} is ${state}, expected VALID`);
    }
    currentTarget = target;
    expectedDeps = Number.parseInt(countText, 10);
    seenDeps = 0;
    recordedTargets.add(target);
  }
  finishTarget();

  for (const input of inputsResult.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
    if (input.endsWith('.o') && !recordedTargets.has(input)) {
      throw new Error(`Compiled dav1d object ${input} has no VALID entry in ninja -t deps`);
    }
  }

  if (srcFiles.size === 0) {
    throw new Error(`No compiled dav1d source files found from ninja -t deps under ${realBuild}`);
  }

  return {
    sourceFiles: [...srcFiles].sort(asciiCompare),
    buildGeneratedFiles: [...buildGenFiles].sort(asciiCompare),
  };
};

const incrementCount = (counts, key) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

const sortObjectKeys = (record) => {
  const sorted = {};
  for (const key of Object.keys(record).sort(asciiCompare)) {
    sorted[key] = record[key];
  }
  return sorted;
};

const canonicalNoticeText = (text) => text.replace(/\r\n/g, '\n').trim();

export const extractCopyrightLines = (source) => {
  const lines = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const clean = stripCommentPrefix(rawLine).replace(/\s+/g, ' ').trim();
    if (/^copyright\b/i.test(clean)) lines.push(clean);
  }
  return lines;
};

export const verifyCopyrightCoverage = (coveredSources, additionalNoticesText) => {
  const normalizedOutput = new Set(
    additionalNoticesText
      .split(/\r?\n/)
      .map((line) => stripCommentPrefix(line).replace(/\s+/g, ' ').trim())
      .filter((line) => /^copyright\b/i.test(line)),
  );
  const missing = [];
  for (const { label, source } of coveredSources) {
    for (const line of extractCopyrightLines(source)) {
      if (!normalizedOutput.has(line)) {
        missing.push(`${label}: missing copyright line "${line}"`);
      }
    }
  }
  return { ok: missing.length === 0, missing };
};

export const formatAdditionalNotices = (entries, { ffmpegVersion, dav1dVersion }) => {
  const header = [
    'Additional Third-Party Notices for Bundled FFmpeg and dav1d',
    '===========================================================',
    '',
    'Generated deterministically at build time from compiled source and header',
    `dependency files for FFmpeg ${ffmpegVersion} (LGPL-2.1-or-later) and dav1d ${dav1dVersion} (BSD-2-Clause).`,
    '',
    'This software is based in part on the work of the Independent JPEG Group.',
    '',
    'This file reproduces every distinct copyright and licence header from all',
    'compiled dav1d files (BSD-2-Clause condition 2) and from every compiled',
    'FFmpeg file whose notice is not the plain FFmpeg LGPL-2.1-or-later header.',
    'Identical notices are printed once with the sorted list of files they cover.',
    '',
  ].join('\n');

  const grouped = new Map();
  for (const entry of entries) {
    const noticeText = canonicalNoticeText(entry.noticeText);
    const key = `${entry.component}\0${entry.licenseClass}\0${noticeText}`;
    let group = grouped.get(key);
    if (group === undefined) {
      group = { component: entry.component, licenseClass: entry.licenseClass, noticeText, files: [] };
      grouped.set(key, group);
    }
    group.files.push(`${entry.component}/${entry.relPath}`);
  }

  const groups = [...grouped.values()]
    .map((group) => ({ ...group, files: [...new Set(group.files)].sort(asciiCompare) }))
    .sort((left, right) => {
      const byComponent = asciiCompare(left.component, right.component);
      return byComponent !== 0 ? byComponent : asciiCompare(left.files[0], right.files[0]);
    });

  const sections = groups.map((group) =>
    [
      '--------------------------------------------------------------------------------',
      `[${group.component} | ${group.licenseClass}] (${String(group.files.length)} file${group.files.length === 1 ? '' : 's'}):`,
      ...group.files.map((file) => `  - ${file}`),
      '--------------------------------------------------------------------------------',
      group.noticeText,
      '',
    ].join('\n'),
  );

  return `${header}${sections.join('\n')}`;
};

export const auditCompiledSources = ({
  ffmpegSrcDir,
  ffmpegBuildDir,
  ffmpegVersion,
  dav1dSrcDir,
  dav1dBuildDir,
  dav1dStageDir,
  dav1dVersion,
  ninjaBin,
}) => {
  const systemHeaderPrefixes = detectAllowedSystemHeaderPrefixes();
  const ffmpegDeps = collectFfmpegCompiledFiles(ffmpegSrcDir, ffmpegBuildDir, {
    allowedExternalDirs: dav1dStageDir ? [dav1dStageDir] : [],
    systemHeaderPrefixes,
  });
  const dav1dDeps = collectDav1dCompiledFiles(dav1dSrcDir, dav1dBuildDir, ninjaBin, {
    systemHeaderPrefixes,
  });

  const violations = [];
  const additionalNotices = [];
  const coveredSources = [];

  const auditComponent = (component, srcDir, sourceFiles, buildGeneratedFiles, nonDepResources = []) => {
    const classCounts = {};
    for (const relPath of sourceFiles) {
      const content = readFileSync(path.join(srcDir, relPath), 'utf8');
      const result = classifySourceNotice(content, { component, relPath });
      incrementCount(classCounts, result.licenseClass);
      if (!result.allowed) {
        violations.push(`${component}/${relPath} [${result.licenseClass}]: ${result.reason}`);
      } else if (result.includeInNotices) {
        additionalNotices.push({
          component,
          relPath,
          licenseClass: result.licenseClass,
          noticeText: result.noticeText,
        });
        coveredSources.push({ label: `${component}/${relPath}`, source: content });
      }
    }

    for (const genPath of buildGeneratedFiles) {
      if (BUILD_GENERATED_FILES.has(genPath)) {
        incrementCount(classCounts, 'build-generated');
      } else {
        incrementCount(classCounts, 'unknown-generated');
        violations.push(`${component}/${genPath} [unknown-generated]: unexpected build-generated file`);
      }
    }

    for (const resource of nonDepResources) {
      const content = readFileSync(path.join(srcDir, resource.sourceRelPath), 'utf8');
      if (/\bGNU\s+(?:Affero\s+)?(?:General\s+)?Public\s+License\b/i.test(content) || SHORT_GPL_RE.test(content)) {
        violations.push(`${component}/${resource.sourceRelPath} [gpl]: GPL mention in non-dep resource`);
      } else {
        incrementCount(classCounts, 'bin2c-resource');
      }
    }

    return {
      sourceFileCount: sourceFiles.length,
      buildGeneratedFileCount: buildGeneratedFiles.length,
      nonDepResourceCount: nonDepResources.length,
      countsByClass: sortObjectKeys(classCounts),
    };
  };

  const ffmpegAudit = auditComponent(
    'ffmpeg',
    ffmpegSrcDir,
    ffmpegDeps.sourceFiles,
    ffmpegDeps.buildGeneratedFiles,
    ffmpegDeps.nonDepResources,
  );
  const dav1dAudit = auditComponent('dav1d', dav1dSrcDir, dav1dDeps.sourceFiles, dav1dDeps.buildGeneratedFiles);

  if (violations.length > 0) {
    throw new Error(
      `Compiled-source licence audit FAILED (${String(violations.length)} violation(s)):\n` +
        violations.map((line) => `  - ${line}`).join('\n'),
    );
  }

  const hasIjg = additionalNotices.some(
    (entry) => entry.component === 'ffmpeg' && entry.licenseClass.includes('ijg'),
  );
  if (!hasIjg) {
    throw new Error('Compiled-source licence audit did not find expected Independent JPEG Group notices');
  }

  const additionalNoticesText = formatAdditionalNotices(additionalNotices, {
    ffmpegVersion,
    dav1dVersion,
  });

  const copyrightCheck = verifyCopyrightCoverage(coveredSources, additionalNoticesText);
  if (!copyrightCheck.ok) {
    throw new Error(
      `Additional notices failed independent Copyright coverage check:\n  - ${copyrightCheck.missing.join('\n  - ')}`,
    );
  }

  return {
    summary: {
      ffmpeg: {
        depFileCount: ffmpegDeps.depFileCount,
        ...ffmpegAudit,
      },
      dav1d: dav1dAudit,
      additionalNoticeFileCount: additionalNotices.length,
    },
    additionalNoticesText,
  };
};
