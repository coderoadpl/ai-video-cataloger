import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';

const MH_MAGIC_64 = 0xfeedfacf;
const CPU_TYPE_ARM64 = 0x0100000c;
const MH_EXECUTE = 2;
const ARM64_PAGE_SIZE = 0x4000;

const LC_SEGMENT_64 = 0x19;
const LC_SYMTAB = 0x02;
const LC_DYSYMTAB = 0x0b;
const LC_CODE_SIGNATURE = 0x1d;
const LC_FUNCTION_STARTS = 0x26;
const LC_DATA_IN_CODE = 0x29;
const LC_DYLD_INFO = 0x22;
const LC_DYLD_INFO_ONLY = 0x80000022;
const LC_DYLD_EXPORTS_TRIE = 0x80000033;
const LC_DYLD_CHAINED_FIXUPS = 0x80000034;

export const computeMachoArm64ContentDigest = (filePath) => {
  let stats;
  try {
    stats = lstatSync(filePath);
  } catch {
    return { ok: false, reason: 'binary is missing' };
  }
  if (stats.isSymbolicLink()) {
    return { ok: false, reason: 'binary must be a regular file, not a symlink' };
  }
  if (!stats.isFile()) {
    return { ok: false, reason: 'path is not a regular file' };
  }

  let buf;
  try {
    buf = readFileSync(filePath);
  } catch (error) {
    return { ok: false, reason: `failed to read binary: ${error.message}` };
  }

  if (buf.length < 32) {
    return { ok: false, reason: 'file is too small to be a Mach-O arm64 executable' };
  }

  const magic = buf.readUInt32LE(0);
  const cputype = buf.readUInt32LE(4);
  const filetype = buf.readUInt32LE(12);
  const ncmds = buf.readUInt32LE(16);
  const sizeofcmds = buf.readUInt32LE(20);

  if (magic !== MH_MAGIC_64) {
    return { ok: false, reason: `file is not a 64-bit Mach-O binary (magic 0x${magic.toString(16)})` };
  }
  if (cputype !== CPU_TYPE_ARM64) {
    return { ok: false, reason: `Mach-O binary is not arm64 (cputype 0x${cputype.toString(16)})` };
  }
  if (filetype !== MH_EXECUTE) {
    return { ok: false, reason: `Mach-O binary is not an executable (filetype ${String(filetype)})` };
  }

  const cmdsEnd = 32 + sizeofcmds;
  if (cmdsEnd > buf.length) {
    return { ok: false, reason: 'Mach-O load commands extend past end of file' };
  }

  const headerCopy = Buffer.from(buf.subarray(0, cmdsEnd));
  let offset = 32;
  let nonSigCmds = 0;
  let nonSigSize = 0;
  let sigDataOff = null;
  let sigDataSize = null;
  let linkedit = null;
  let contentEnd = cmdsEnd;

  const noteEnd = (off, size) => {
    if (size === 0) return true;
    const end = off + size;
    if (end > buf.length) return false;
    if (end > contentEnd) contentEnd = end;
    return true;
  };

  for (let i = 0; i < ncmds; i += 1) {
    if (offset + 8 > cmdsEnd) {
      return { ok: false, reason: 'Mach-O load command header out of bounds' };
    }
    const cmd = buf.readUInt32LE(offset);
    const cmdsize = buf.readUInt32LE(offset + 4);
    if (cmdsize < 8 || offset + cmdsize > cmdsEnd) {
      return { ok: false, reason: 'Mach-O load command size out of bounds' };
    }

    if (cmd === LC_CODE_SIGNATURE) {
      if (sigDataOff !== null) {
        return { ok: false, reason: 'Mach-O contains duplicate LC_CODE_SIGNATURE load commands' };
      }
      if (offset + cmdsize !== cmdsEnd) {
        return { ok: false, reason: 'LC_CODE_SIGNATURE must be the final Mach-O load command' };
      }
      if (cmdsize !== 16) {
        return { ok: false, reason: `LC_CODE_SIGNATURE must be 16 bytes (got ${String(cmdsize)})` };
      }
      sigDataOff = buf.readUInt32LE(offset + 8);
      sigDataSize = buf.readUInt32LE(offset + 12);
      if (sigDataSize === 0) {
        return { ok: false, reason: 'LC_CODE_SIGNATURE datasize must be positive' };
      }
      // Zero only the 16-byte LC_CODE_SIGNATURE command slot so signed and stripped headers hash identically.
      headerCopy.fill(0, offset, offset + cmdsize);
    } else {
      nonSigCmds += 1;
      nonSigSize += cmdsize;
      if (cmd === LC_SEGMENT_64) {
        if (cmdsize < 72) return { ok: false, reason: 'LC_SEGMENT_64 load command is truncated' };
        const segname = buf.subarray(offset + 8, offset + 24).toString('ascii').replace(/\0.*$/, '');
        const vmsize = Number(buf.readBigUInt64LE(offset + 32));
        const fileoff = Number(buf.readBigUInt64LE(offset + 40));
        const filesize = Number(buf.readBigUInt64LE(offset + 48));
        const nsects = buf.readUInt32LE(offset + 64);
        if (segname === '__LINKEDIT') {
          if (linkedit !== null) {
            return { ok: false, reason: 'Mach-O contains duplicate __LINKEDIT segments' };
          }
          if (nsects !== 0) {
            return { ok: false, reason: '__LINKEDIT segment must not contain sections' };
          }
          linkedit = { fileoff, filesize, vmsize };
          // codesign updates only __LINKEDIT.vmsize and filesize when rewriting the trailing signature.
          headerCopy.writeBigUInt64LE(0n, offset + 32);
          headerCopy.writeBigUInt64LE(0n, offset + 48);
        } else if (!noteEnd(fileoff, filesize)) {
          return { ok: false, reason: `segment ${segname} extends past end of file` };
        }
      } else if (cmd === LC_SYMTAB) {
        if (cmdsize < 24) return { ok: false, reason: 'LC_SYMTAB load command is truncated' };
        const symoff = buf.readUInt32LE(offset + 8);
        const nsyms = buf.readUInt32LE(offset + 12);
        const stroff = buf.readUInt32LE(offset + 16);
        const strsize = buf.readUInt32LE(offset + 20);
        if (!noteEnd(symoff, nsyms * 16) || !noteEnd(stroff, strsize)) {
          return { ok: false, reason: 'LC_SYMTAB extends past end of file' };
        }
      } else if (cmd === LC_DYSYMTAB) {
        if (cmdsize < 80) return { ok: false, reason: 'LC_DYSYMTAB load command is truncated' };
        const ranges = [
          [buf.readUInt32LE(offset + 32), buf.readUInt32LE(offset + 36) * 8],
          [buf.readUInt32LE(offset + 40), buf.readUInt32LE(offset + 44) * 56],
          [buf.readUInt32LE(offset + 48), buf.readUInt32LE(offset + 52) * 4],
          [buf.readUInt32LE(offset + 56), buf.readUInt32LE(offset + 60) * 4],
          [buf.readUInt32LE(offset + 64), buf.readUInt32LE(offset + 68) * 8],
          [buf.readUInt32LE(offset + 72), buf.readUInt32LE(offset + 76) * 8],
        ];
        for (const [off, size] of ranges) {
          if (!noteEnd(off, size)) return { ok: false, reason: 'LC_DYSYMTAB extends past end of file' };
        }
      } else if (
        cmd === LC_FUNCTION_STARTS ||
        cmd === LC_DATA_IN_CODE ||
        cmd === LC_DYLD_EXPORTS_TRIE ||
        cmd === LC_DYLD_CHAINED_FIXUPS
      ) {
        if (cmdsize < 16) return { ok: false, reason: 'linkedit data load command is truncated' };
        if (!noteEnd(buf.readUInt32LE(offset + 8), buf.readUInt32LE(offset + 12))) {
          return { ok: false, reason: 'linkedit data load command extends past end of file' };
        }
      } else if (cmd === LC_DYLD_INFO || cmd === LC_DYLD_INFO_ONLY) {
        if (cmdsize < 48) return { ok: false, reason: 'LC_DYLD_INFO load command is truncated' };
        for (const fieldOffset of [8, 16, 24, 32, 40]) {
          if (!noteEnd(buf.readUInt32LE(offset + fieldOffset), buf.readUInt32LE(offset + fieldOffset + 4))) {
            return { ok: false, reason: 'LC_DYLD_INFO extends past end of file' };
          }
        }
      }
    }

    offset += cmdsize;
  }

  if (offset !== cmdsEnd) {
    return { ok: false, reason: 'Mach-O load commands do not match sizeofcmds' };
  }
  if (linkedit === null) {
    return { ok: false, reason: 'Mach-O is missing __LINKEDIT segment' };
  }
  if (linkedit.filesize === 0) {
    return { ok: false, reason: '__LINKEDIT filesize must be positive' };
  }
  if (linkedit.fileoff + linkedit.filesize !== buf.length) {
    return { ok: false, reason: '__LINKEDIT does not end at end of file' };
  }
  // Both Apple ld64 and codesign set __LINKEDIT.vmsize to filesize rounded up to the 16 KiB arm64 page size.
  const expectedLinkeditVmSize = Math.ceil(linkedit.filesize / ARM64_PAGE_SIZE) * ARM64_PAGE_SIZE;
  if (linkedit.vmsize !== expectedLinkeditVmSize) {
    return {
      ok: false,
      reason: `__LINKEDIT vmsize (0x${linkedit.vmsize.toString(16)}) does not match page-aligned filesize (0x${expectedLinkeditVmSize.toString(16)})`,
    };
  }
  if (contentEnd < linkedit.fileoff || contentEnd > buf.length) {
    return { ok: false, reason: 'Mach-O non-signature content bounds are inconsistent with __LINKEDIT' };
  }

  headerCopy.writeUInt32LE(nonSigCmds, 16);
  headerCopy.writeUInt32LE(nonSigSize, 20);

  if (sigDataOff !== null) {
    if (sigDataOff < linkedit.fileoff || sigDataOff < contentEnd) {
      return { ok: false, reason: 'LC_CODE_SIGNATURE overlaps non-signature content' };
    }
    if (sigDataOff - contentEnd >= 16) {
      return { ok: false, reason: `unexpected gap (${String(sigDataOff - contentEnd)} bytes) before LC_CODE_SIGNATURE` };
    }
    for (let pos = contentEnd; pos < sigDataOff; pos += 1) {
      if (buf[pos] !== 0) {
        return { ok: false, reason: 'non-zero padding found before LC_CODE_SIGNATURE' };
      }
    }
    if (sigDataOff + sigDataSize !== buf.length) {
      return { ok: false, reason: 'trailing bytes found after LC_CODE_SIGNATURE' };
    }
  } else if (contentEnd !== buf.length) {
    return { ok: false, reason: `unexpected trailing bytes after Mach-O content (${String(buf.length - contentEnd)} bytes)` };
  }

  const digest = createHash('sha256')
    .update(headerCopy)
    .update(buf.subarray(cmdsEnd, contentEnd))
    .digest('hex');

  return {
    ok: true,
    digest,
    fileSha256: createHash('sha256').update(buf).digest('hex'),
    size: buf.length,
    contentEnd,
    signed: sigDataOff !== null,
  };
};
