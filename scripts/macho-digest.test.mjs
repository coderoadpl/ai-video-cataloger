import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { computeMachoArm64ContentDigest } from './macho-digest.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MH_MAGIC_64 = 0xfeedfacf;
const CPU_TYPE_ARM64 = 0x0100000c;
const CPU_TYPE_X86_64 = 0x01000007;
const MH_EXECUTE = 2;
const MH_DYLIB = 6;
const LC_SEGMENT_64 = 0x19;
const LC_SYMTAB = 0x02;
const LC_LOAD_DYLIB = 0x0c;
const LC_CODE_SIGNATURE = 0x1d;

const tempDirs = [];
const makeTempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'avc-macho-test-'));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

const makeSegmentCmd = (name, { vmaddr, vmsize, fileoff, filesize, maxprot = 1, initprot = 1, flags = 0 }) => {
  const cmd = Buffer.alloc(72);
  cmd.writeUInt32LE(LC_SEGMENT_64, 0);
  cmd.writeUInt32LE(72, 4);
  cmd.write(name, 8, Math.min(name.length, 16), 'ascii');
  cmd.writeBigUInt64LE(BigInt(vmaddr), 24);
  cmd.writeBigUInt64LE(BigInt(vmsize), 32);
  cmd.writeBigUInt64LE(BigInt(fileoff), 40);
  cmd.writeBigUInt64LE(BigInt(filesize), 48);
  cmd.writeUInt32LE(maxprot, 56);
  cmd.writeUInt32LE(initprot, 60);
  cmd.writeUInt32LE(flags, 68);
  return cmd;
};

const makeDylibCmd = (dylibPath) => {
  const strLen = Buffer.byteLength(dylibPath, 'utf8') + 1;
  const cmdsize = Math.ceil((24 + strLen) / 8) * 8;
  const cmd = Buffer.alloc(cmdsize);
  cmd.writeUInt32LE(LC_LOAD_DYLIB, 0);
  cmd.writeUInt32LE(cmdsize, 4);
  cmd.writeUInt32LE(24, 8);
  cmd.write(dylibPath, 24, 'utf8');
  return cmd;
};

const makeSymtabCmd = ({ symoff, nsyms, stroff, strsize }) => {
  const cmd = Buffer.alloc(24);
  cmd.writeUInt32LE(LC_SYMTAB, 0);
  cmd.writeUInt32LE(24, 4);
  cmd.writeUInt32LE(symoff, 8);
  cmd.writeUInt32LE(nsyms, 12);
  cmd.writeUInt32LE(stroff, 16);
  cmd.writeUInt32LE(strsize, 20);
  return cmd;
};

const makeCodeSigCmd = (dataoff, datasize) => {
  const cmd = Buffer.alloc(16);
  cmd.writeUInt32LE(LC_CODE_SIGNATURE, 0);
  cmd.writeUInt32LE(16, 4);
  cmd.writeUInt32LE(dataoff, 8);
  cmd.writeUInt32LE(datasize, 12);
  return cmd;
};

const buildSyntheticMacho = ({
  cputype = CPU_TYPE_ARM64,
  filetype = MH_EXECUTE,
  textByte = 0x11,
  dataByte = 0x22,
  linkeditByte = 0x33,
  extraDylib = null,
  signatureBytes = null,
  linkeditVmDelta = 0,
  linkeditFileSizeDelta = 0,
  linkeditVmAddrDelta = 0,
  linkeditFileOffDelta = 0,
  linkeditMaxProt = 1,
  linkeditInitProt = 1,
  linkeditFlags = 0,
  trailingBytes = 0,
  nonZeroPreSigPad = false,
} = {}) => {
  const textOff = 0;
  const textSize = 0x4000;
  const dataOff = 0x4000;
  const dataSize = 0x4000;
  const linkeditOff = 0x8000;
  const symoff = linkeditOff;
  const nsyms = 2;
  const stroff = symoff + nsyms * 16;
  const strsize = 20;
  const contentEnd = stroff + strsize;
  const sigPad = signatureBytes ? (16 - (contentEnd % 16)) % 16 : 0;
  const sigOff = contentEnd + sigPad;
  const sigSize = signatureBytes ? signatureBytes.length : 0;
  const linkeditFileSize = contentEnd - linkeditOff + sigPad + sigSize;
  const linkeditVmSize = Math.ceil(linkeditFileSize / 0x4000) * 0x4000 + linkeditVmDelta;
  const totalSize = linkeditOff + linkeditFileSize + trailingBytes;

  const cmds = [
    makeSegmentCmd('__TEXT', { vmaddr: 0x100000000, vmsize: textSize, fileoff: textOff, filesize: textSize }),
    makeSegmentCmd('__DATA', { vmaddr: 0x100004000, vmsize: dataSize, fileoff: dataOff, filesize: dataSize }),
    makeSegmentCmd('__LINKEDIT', {
      vmaddr: 0x100008000 + linkeditVmAddrDelta,
      vmsize: linkeditVmSize,
      fileoff: linkeditOff + linkeditFileOffDelta,
      filesize: linkeditFileSize + linkeditFileSizeDelta,
      maxprot: linkeditMaxProt,
      initprot: linkeditInitProt,
      flags: linkeditFlags,
    }),
    makeDylibCmd('/usr/lib/libSystem.B.dylib'),
    ...(extraDylib ? [makeDylibCmd(extraDylib)] : []),
    makeSymtabCmd({ symoff, nsyms, stroff, strsize }),
    ...(signatureBytes ? [makeCodeSigCmd(sigOff, sigSize)] : []),
  ];

  const cmdsBuf = Buffer.concat(cmds);
  const buf = Buffer.alloc(totalSize);
  buf.writeUInt32LE(MH_MAGIC_64, 0);
  buf.writeUInt32LE(cputype, 4);
  buf.writeUInt32LE(filetype, 12);
  buf.writeUInt32LE(cmds.length, 16);
  buf.writeUInt32LE(cmdsBuf.length, 20);
  cmdsBuf.copy(buf, 32);

  buf[0x1000] = textByte;
  buf[dataOff + 0x10] = dataByte;
  buf[stroff + 4] = linkeditByte;
  if (nonZeroPreSigPad && sigPad > 0) buf[contentEnd] = 0xff;
  if (signatureBytes) signatureBytes.copy(buf, sigOff);
  return buf;
};

const findLinkeditOffset = (buf) => {
  const ncmds = buf.readUInt32LE(16);
  let offset = 32;
  for (let i = 0; i < ncmds; i += 1) {
    const cmd = buf.readUInt32LE(offset);
    const cmdsize = buf.readUInt32LE(offset + 4);
    if (cmd === LC_SEGMENT_64) {
      const name = buf.subarray(offset + 8, offset + 24).toString('ascii').replace(/\0.*$/, '');
      if (name === '__LINKEDIT') return offset;
    }
    offset += cmdsize;
  }
  return -1;
};

describe('computeMachoArm64ContentDigest', () => {
  it('produces identical digests across unsigned and differently signed variants while changing on any content mutation', () => {
    const dir = makeTempDir();
    const write = (name, buf) => {
      const target = path.join(dir, name);
      writeFileSync(target, buf);
      return target;
    };

    const unsigned = computeMachoArm64ContentDigest(write('unsigned', buildSyntheticMacho()));
    const signedA = computeMachoArm64ContentDigest(
      write('signed-a', buildSyntheticMacho({ signatureBytes: Buffer.alloc(128, 0xaa) })),
    );
    const signedB = computeMachoArm64ContentDigest(
      write('signed-b', buildSyntheticMacho({ signatureBytes: Buffer.alloc(0x5000, 0xbb) })),
    );

    expect(unsigned.ok).toBe(true);
    expect(signedA.ok).toBe(true);
    expect(signedB.ok).toBe(true);
    expect(signedA.digest).toBe(unsigned.digest);
    expect(signedB.digest).toBe(unsigned.digest);
    expect(signedA.fileSha256).not.toBe(unsigned.fileSha256);

    for (const mutated of [
      computeMachoArm64ContentDigest(write('text', buildSyntheticMacho({ textByte: 0x99 }))),
      computeMachoArm64ContentDigest(write('data', buildSyntheticMacho({ dataByte: 0x99 }))),
      computeMachoArm64ContentDigest(write('dylib', buildSyntheticMacho({ extraDylib: '/usr/lib/libz.1.dylib' }))),
      computeMachoArm64ContentDigest(write('linkedit', buildSyntheticMacho({ linkeditByte: 0x99 }))),
    ]) {
      expect(mutated.ok).toBe(true);
      expect(mutated.digest).not.toBe(unsigned.digest);
    }
  });

  it('refuses or changes digest when any __LINKEDIT segment field (vmsize, filesize, vmaddr, fileoff, maxprot, initprot, flags) is mutated', () => {
    const dir = makeTempDir();
    const write = (name, buf) => {
      const target = path.join(dir, name);
      writeFileSync(target, buf);
      return target;
    };

    const baseline = computeMachoArm64ContentDigest(
      write('base', buildSyntheticMacho({ signatureBytes: Buffer.alloc(128, 0xaa) })),
    );
    expect(baseline.ok).toBe(true);

    // vmsize, filesize, and fileoff violations are refused outright.
    expect(
      computeMachoArm64ContentDigest(
        write('vmsize', buildSyntheticMacho({ signatureBytes: Buffer.alloc(128, 0xaa), linkeditVmDelta: 0x4000 })),
      ),
    ).toMatchObject({ ok: false, reason: expect.stringContaining('vmsize') });

    expect(
      computeMachoArm64ContentDigest(
        write('filesize', buildSyntheticMacho({ signatureBytes: Buffer.alloc(128, 0xaa), linkeditFileSizeDelta: -16 })),
      ),
    ).toMatchObject({ ok: false });

    expect(
      computeMachoArm64ContentDigest(
        write('fileoff', buildSyntheticMacho({ signatureBytes: Buffer.alloc(128, 0xaa), linkeditFileOffDelta: 0x10 })),
      ),
    ).toMatchObject({ ok: false });

    // vmaddr, maxprot, initprot, and flags stay inside the hash and change the digest.
    for (const [label, opts] of [
      ['vmaddr', { linkeditVmAddrDelta: 0x4000 }],
      ['maxprot', { linkeditMaxProt: 3 }],
      ['initprot', { linkeditInitProt: 3 }],
      ['flags', { linkeditFlags: 1 }],
    ]) {
      const mutated = computeMachoArm64ContentDigest(
        write(label, buildSyntheticMacho({ signatureBytes: Buffer.alloc(128, 0xaa), ...opts })),
      );
      expect(mutated.ok).toBe(true);
      expect(mutated.digest).not.toBe(baseline.digest);
    }
  });

  it('rejects symlinks, shell scripts, wrong architectures, non-executables, non-zero pre-signature padding, and trailing bytes', () => {
    const dir = makeTempDir();
    const validPath = path.join(dir, 'valid');
    writeFileSync(validPath, buildSyntheticMacho());
    const linkPath = path.join(dir, 'link');
    symlinkSync(validPath, linkPath);
    expect(computeMachoArm64ContentDigest(linkPath)).toMatchObject({ ok: false });

    const scriptPath = path.join(dir, 'script.sh');
    writeFileSync(scriptPath, '#!/bin/sh\necho hi\n');
    expect(computeMachoArm64ContentDigest(scriptPath)).toMatchObject({ ok: false });

    const x86Path = path.join(dir, 'x86');
    writeFileSync(x86Path, buildSyntheticMacho({ cputype: CPU_TYPE_X86_64 }));
    expect(computeMachoArm64ContentDigest(x86Path)).toMatchObject({ ok: false });

    const dylibPath = path.join(dir, 'dylib');
    writeFileSync(dylibPath, buildSyntheticMacho({ filetype: MH_DYLIB }));
    expect(computeMachoArm64ContentDigest(dylibPath)).toMatchObject({ ok: false });

    const badPadPath = path.join(dir, 'bad-pad');
    writeFileSync(badPadPath, buildSyntheticMacho({ signatureBytes: Buffer.alloc(64, 0xcc), nonZeroPreSigPad: true }));
    expect(computeMachoArm64ContentDigest(badPadPath)).toMatchObject({ ok: false });

    const trailingPath = path.join(dir, 'trailing');
    writeFileSync(trailingPath, buildSyntheticMacho({ signatureBytes: Buffer.alloc(64, 0xcc), trailingBytes: 16 }));
    expect(computeMachoArm64ContentDigest(trailingPath)).toMatchObject({ ok: false });
  });

  it.skipIf(process.platform !== 'darwin' || process.arch !== 'arm64')(
    'is stable across real hardened-runtime ad-hoc codesign and refuses tampered __LINKEDIT.vmsize on a real binary',
    () => {
      const dir = makeTempDir();
      const basePath = path.join(dir, 'sample-arm64');
      const vendoredFfprobe = path.join(REPO_ROOT, 'vendor', 'ffmpeg', 'darwin-arm64', 'ffprobe');
      if (existsSync(vendoredFfprobe)) {
        copyFileSync(vendoredFfprobe, basePath);
      } else {
        execFileSync('/usr/bin/lipo', ['-thin', 'arm64', '/usr/bin/true', '-output', basePath]);
      }

      const resignedPath = path.join(dir, 'resigned');
      copyFileSync(basePath, resignedPath);
      execFileSync('/usr/bin/codesign', [
        '--force',
        '--sign',
        '-',
        '--options',
        'runtime',
        '--entitlements',
        path.join(REPO_ROOT, 'build', 'entitlements.mac.plist'),
        resignedPath,
      ]);

      const baseDigest = computeMachoArm64ContentDigest(basePath);
      const resignedDigest = computeMachoArm64ContentDigest(resignedPath);
      expect(baseDigest.ok).toBe(true);
      expect(resignedDigest.ok).toBe(true);
      expect(resignedDigest.digest).toBe(baseDigest.digest);

      // Tampering __LINKEDIT.vmsize by +0x4000 on a real binary must be refused.
      const vmsizeBuf = Buffer.from(readFileSync(resignedPath));
      const leOff = findLinkeditOffset(vmsizeBuf);
      expect(leOff).toBeGreaterThan(0);
      vmsizeBuf.writeBigUInt64LE(vmsizeBuf.readBigUInt64LE(leOff + 32) + 0x4000n, leOff + 32);
      const tamperedVmPath = path.join(dir, 'tampered-vmsize');
      writeFileSync(tamperedVmPath, vmsizeBuf);
      expect(computeMachoArm64ContentDigest(tamperedVmPath)).toMatchObject({
        ok: false,
        reason: expect.stringContaining('vmsize'),
      });

      // Flipping a byte in __TEXT on a real binary must change the digest.
      const textBuf = Buffer.from(readFileSync(resignedPath));
      textBuf[0x2000] ^= 0x01;
      const tamperedTextPath = path.join(dir, 'tampered-text');
      writeFileSync(tamperedTextPath, textBuf);
      const textDigest = computeMachoArm64ContentDigest(tamperedTextPath);
      expect(textDigest.ok).toBe(true);
      expect(textDigest.digest).not.toBe(baseDigest.digest);
    },
  );
});
