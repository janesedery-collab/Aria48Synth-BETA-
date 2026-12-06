/**
 * windowsExeBuilder.ts
 * Spec-compliant 64-bit Windows 10 & Windows 11 PE32+ Standalone Offline Executable (.exe) Compiler:
 * - Native x86-64 GUI subsystem binary (no console window, no Node/Python/PowerShell runtime required)
 * - Embeds the Aria48 app icon in .rsrc (RT_ICON + RT_GROUP_ICON using PNG-in-ICO Vista/Win10/11 format)
 * - Serves the full production Aria48 Studio bundle directly from memory over 127.0.0.1 (WS2_32.dll)
 *   with gzip Content-Encoding and proper MIME headers
 * - Launches Microsoft Edge (--app= standalone desktop window) with Chrome and ShellExecuteW fallbacks
 * - Automatically exits when the desktop app window closes via lightweight heartbeat + bye watchdog
 */

import {
  ARIA48_APP_VERSION,
  ARIA48_VERSION_CODE,
  resolveUpdateOrigins,
} from './appVersion';
import {
  getOtaServiceWorkerBytes,
  preparePackagedIndexHtml,
} from './packageAutoUpdater';

export interface WinExeBundleAsset {
  path: string;
  data: Uint8Array;
}

export interface WinExeBuildInput {
  offlineFiles: WinExeBundleAsset[];
  iconPngBytes: Uint8Array;
  appName?: string;
  versionName?: string;
  versionCode?: number;
  buildId?: string;
  updateOrigins?: string[];
}

const WIN_EXE_MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

// Minimal valid 1x1 transparent PNG fallback in case no PNG icon bytes are provided
const FALLBACK_1X1_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

function getMimeForAssetPath(relPath: string): string {
  const lower = relPath.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx >= 0) {
    const ext = lower.slice(dotIdx);
    if (WIN_EXE_MIME_BY_EXT[ext]) return WIN_EXE_MIME_BY_EXT[ext];
  }
  return 'application/octet-stream';
}

function alignUp(val: number, align: number): number {
  return (val + align - 1) & ~(align - 1);
}

function encodeUtf16LeNull(str: string): Uint8Array {
  const buf = new Uint8Array((str.length + 1) * 2);
  const dv = new DataView(buf.buffer);
  for (let i = 0; i < str.length; i++) {
    dv.setUint16(i * 2, str.charCodeAt(i), true);
  }
  dv.setUint16(str.length * 2, 0, true);
  return buf;
}

function encodeAsciiNull(str: string): Uint8Array {
  const enc = new TextEncoder().encode(str);
  const out = new Uint8Array(enc.length + 1);
  out.set(enc, 0);
  out[enc.length] = 0;
  return out;
}

async function gzipCompress(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(data.length);
    copy.set(data);
    void writer.write(copy);
    void writer.close();
    const ab = await new Response(cs.readable).arrayBuffer();
    return new Uint8Array(ab);
  } catch {
    return null;
  }
}

function concatAll(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

// ---------- WIN32 PACKAGE HTML INSTRUMENTATION ----------

// ---------- X86-64 ASSEMBLER FOR WIN64 ABI ----------
const enum Reg64 {
  RAX = 0,
  RCX = 1,
  RDX = 2,
  RBX = 3,
  RSP = 4,
  RBP = 5,
  RSI = 6,
  RDI = 7,
  R8 = 8,
  R9 = 9,
  R10 = 10,
  R11 = 11,
  R12 = 12,
  R13 = 13,
  R14 = 14,
  R15 = 15,
}

class X64Builder {
  public bytes: number[] = [];
  private labels = new Map<string, number>();
  private rel32Fixups: Array<{
    patchPos: number;
    nextInsnPos: number;
    targetKind: 'label' | 'rva';
    label?: string;
    targetRva?: number;
  }> = [];

  public get pos(): number {
    return this.bytes.length;
  }

  public label(name: string): void {
    this.labels.set(name, this.bytes.length);
  }

  public emit(...vals: number[]): void {
    for (const v of vals) this.bytes.push(v & 0xff);
  }

  public emitU16(v: number): void {
    this.bytes.push(v & 0xff, (v >>> 8) & 0xff);
  }

  public emitU32(v: number): void {
    this.bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  }

  public emitI32(v: number): void {
    this.emitU32(v | 0);
  }

  public emitU64(v: bigint): void {
    const lo = Number(v & 0xffffffffn);
    const hi = Number((v >> 32n) & 0xffffffffn);
    this.emitU32(lo);
    this.emitU32(hi);
  }

  private rex(w: boolean, reg: number, rm: number): number {
    return 0x40 | (w ? 8 : 0) | (reg >= 8 ? 4 : 0) | (rm >= 8 ? 1 : 0);
  }

  public push(r: Reg64): void {
    if (r >= 8) this.emit(0x41);
    this.emit(0x50 + (r & 7));
  }

  public pop(r: Reg64): void {
    if (r >= 8) this.emit(0x41);
    this.emit(0x58 + (r & 7));
  }

  public ret(): void {
    this.emit(0xc3);
  }

  public subRspImm(imm: number): void {
    if (imm >= -128 && imm <= 127) {
      this.emit(0x48, 0x83, 0xec, imm & 0xff);
    } else {
      this.emit(0x48, 0x81, 0xec);
      this.emitI32(imm);
    }
  }

  public addRspImm(imm: number): void {
    if (imm >= -128 && imm <= 127) {
      this.emit(0x48, 0x83, 0xc4, imm & 0xff);
    } else {
      this.emit(0x48, 0x81, 0xc4);
      this.emitI32(imm);
    }
  }

  public mov64(dst: Reg64, src: Reg64): void {
    this.emit(this.rex(true, src, dst), 0x89, 0xc0 | ((src & 7) << 3) | (dst & 7));
  }

  public mov32(dst: Reg64, src: Reg64): void {
    const rx = this.rex(false, src, dst);
    if (rx !== 0x40) this.emit(rx);
    this.emit(0x89, 0xc0 | ((src & 7) << 3) | (dst & 7));
  }

  public movImm32(dst: Reg64, imm: number): void {
    if (imm === 0) {
      this.xor32(dst, dst);
      return;
    }
    if (dst >= 8) this.emit(0x41);
    this.emit(0xb8 + (dst & 7));
    this.emitU32(imm);
  }

  public movImm64(dst: Reg64, imm: bigint): void {
    this.emit(dst >= 8 ? 0x49 : 0x48, 0xb8 + (dst & 7));
    this.emitU64(imm);
  }

  public xor32(dst: Reg64, src: Reg64): void {
    const rx = this.rex(false, src, dst);
    if (rx !== 0x40) this.emit(rx);
    this.emit(0x31, 0xc0 | ((src & 7) << 3) | (dst & 7));
  }

  public add64(dst: Reg64, src: Reg64): void {
    this.emit(this.rex(true, src, dst), 0x01, 0xc0 | ((src & 7) << 3) | (dst & 7));
  }

  public sub64(dst: Reg64, src: Reg64): void {
    this.emit(this.rex(true, src, dst), 0x29, 0xc0 | ((src & 7) << 3) | (dst & 7));
  }

  public add64Imm(dst: Reg64, imm: number): void {
    this.emit(dst >= 8 ? 0x49 : 0x48);
    if (imm >= -128 && imm <= 127) {
      this.emit(0x83, 0xc0 + (dst & 7), imm & 0xff);
    } else {
      this.emit(0x81, 0xc0 + (dst & 7));
      this.emitI32(imm);
    }
  }

  public sub32(dst: Reg64, src: Reg64): void {
    const rx = this.rex(false, src, dst);
    if (rx !== 0x40) this.emit(rx);
    this.emit(0x29, 0xc0 | ((src & 7) << 3) | (dst & 7));
  }

  public inc64(dst: Reg64): void {
    this.emit(dst >= 8 ? 0x49 : 0x48, 0xff, 0xc0 + (dst & 7));
  }

  public dec32(r: Reg64): void {
    if (r >= 8) this.emit(0x41);
    this.emit(0xff, 0xc8 + (r & 7));
  }

  public test32(a: Reg64, b: Reg64): void {
    const rx = this.rex(false, b, a);
    if (rx !== 0x40) this.emit(rx);
    this.emit(0x85, 0xc0 | ((b & 7) << 3) | (a & 7));
  }

  public test64(a: Reg64, b: Reg64): void {
    this.emit(this.rex(true, b, a), 0x85, 0xc0 | ((b & 7) << 3) | (a & 7));
  }

  public cmp64(a: Reg64, b: Reg64): void {
    this.emit(this.rex(true, b, a), 0x39, 0xc0 | ((b & 7) << 3) | (a & 7));
  }

  public cmp64Imm(r: Reg64, imm: number): void {
    this.emit(r >= 8 ? 0x49 : 0x48);
    if (imm >= -128 && imm <= 127) {
      this.emit(0x83, 0xf8 + (r & 7), imm & 0xff);
    } else {
      this.emit(0x81, 0xf8 + (r & 7));
      this.emitI32(imm);
    }
  }

  public cmp32(a: Reg64, b: Reg64): void {
    const rx = this.rex(false, b, a);
    if (rx !== 0x40) this.emit(rx);
    this.emit(0x39, 0xc0 | ((b & 7) << 3) | (a & 7));
  }

  public cmp32Imm(r: Reg64, imm: number): void {
    if (r >= 8) this.emit(0x41);
    if (imm >= -128 && imm <= 127) {
      this.emit(0x83, 0xf8 + (r & 7), imm & 0xff);
    } else {
      this.emit(0x81, 0xf8 + (r & 7));
      this.emitI32(imm);
    }
  }

  // Stack-relative [RSP + disp] (disp >= 0)
  public movToRsp64(disp: number, src: Reg64): void {
    this.emit(this.rex(true, src, Reg64.RSP));
    if (disp >= -128 && disp <= 127) {
      this.emit(0x89, 0x44 | ((src & 7) << 3), 0x24, disp & 0xff);
    } else {
      this.emit(0x89, 0x84 | ((src & 7) << 3), 0x24);
      this.emitI32(disp);
    }
  }

  public movToRsp32(disp: number, src: Reg64): void {
    if (src >= 8) this.emit(0x44);
    if (disp >= -128 && disp <= 127) {
      this.emit(0x89, 0x44 | ((src & 7) << 3), 0x24, disp & 0xff);
    } else {
      this.emit(0x89, 0x84 | ((src & 7) << 3), 0x24);
      this.emitI32(disp);
    }
  }

  public movImm32ToRsp(disp: number, imm: number): void {
    if (disp >= -128 && disp <= 127) {
      this.emit(0xc7, 0x44, 0x24, disp & 0xff);
    } else {
      this.emit(0xc7, 0x84, 0x24);
      this.emitI32(disp);
    }
    this.emitU32(imm);
  }

  public movImm64ToRspZero(disp: number): void {
    if (disp >= -128 && disp <= 127) {
      this.emit(0x48, 0xc7, 0x44, 0x24, disp & 0xff, 0, 0, 0, 0);
    } else {
      this.emit(0x48, 0xc7, 0x84, 0x24);
      this.emitI32(disp);
      this.emitU32(0);
    }
  }

  // [base + disp] memory load/store (base cannot be RSP/R12)
  public movFromBase64(dst: Reg64, base: Reg64, disp = 0): void {
    this.emit(this.rex(true, dst, base), 0x8b);
    if (disp === 0 && (base & 7) !== 5) {
      this.emit(((dst & 7) << 3) | (base & 7));
    } else if (disp >= -128 && disp <= 127) {
      this.emit(0x40 | ((dst & 7) << 3) | (base & 7), disp & 0xff);
    } else {
      this.emit(0x80 | ((dst & 7) << 3) | (base & 7));
      this.emitI32(disp);
    }
  }

  public movFromBase32(dst: Reg64, base: Reg64, disp = 0): void {
    const rx = this.rex(false, dst, base);
    if (rx !== 0x40) this.emit(rx);
    this.emit(0x8b);
    if (disp === 0 && (base & 7) !== 5) {
      this.emit(((dst & 7) << 3) | (base & 7));
    } else if (disp >= -128 && disp <= 127) {
      this.emit(0x40 | ((dst & 7) << 3) | (base & 7), disp & 0xff);
    } else {
      this.emit(0x80 | ((dst & 7) << 3) | (base & 7));
      this.emitI32(disp);
    }
  }

  public movZeroExtByte(dst: Reg64, base: Reg64, disp = 0): void {
    const rx = this.rex(false, dst, base);
    if (rx !== 0x40) this.emit(rx);
    this.emit(0x0f, 0xb6);
    if (disp === 0 && (base & 7) !== 5) {
      this.emit(((dst & 7) << 3) | (base & 7));
    } else if (disp >= -128 && disp <= 127) {
      this.emit(0x40 | ((dst & 7) << 3) | (base & 7), disp & 0xff);
    } else {
      this.emit(0x80 | ((dst & 7) << 3) | (base & 7));
      this.emitI32(disp);
    }
  }

  public storeByteBase(base: Reg64, disp: number, imm8: number): void {
    if (base >= 8) this.emit(0x41);
    if (disp === 0 && (base & 7) !== 5) {
      this.emit(0xc6, base & 7, imm8 & 0xff);
    } else if (disp >= -128 && disp <= 127) {
      this.emit(0xc6, 0x40 | (base & 7), disp & 0xff, imm8 & 0xff);
    } else {
      this.emit(0xc6, 0x80 | (base & 7));
      this.emitI32(disp);
      this.emit(imm8 & 0xff);
    }
  }

  public storeU16Base(base: Reg64, disp: number, imm16: number): void {
    this.emit(0x66);
    if (base >= 8) this.emit(0x41);
    if (disp === 0 && (base & 7) !== 5) {
      this.emit(0xc7, base & 7);
    } else if (disp >= -128 && disp <= 127) {
      this.emit(0xc7, 0x40 | (base & 7), disp & 0xff);
    } else {
      this.emit(0xc7, 0x80 | (base & 7));
      this.emitI32(disp);
    }
    this.emitU16(imm16);
  }

  public storeU32Base(base: Reg64, disp: number, imm32: number): void {
    if (base >= 8) this.emit(0x41);
    if (disp === 0 && (base & 7) !== 5) {
      this.emit(0xc7, base & 7);
    } else if (disp >= -128 && disp <= 127) {
      this.emit(0xc7, 0x40 | (base & 7), disp & 0xff);
    } else {
      this.emit(0xc7, 0x80 | (base & 7));
      this.emitI32(disp);
    }
    this.emitU32(imm32);
  }

  // RIP-relative operations targeting an RVA or local label
  public leaRva(dst: Reg64, targetRva: number): void {
    this.emit(this.rex(true, dst, 0), 0x8d, 0x05 | ((dst & 7) << 3));
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'rva',
      targetRva,
    });
  }

  public leaLabel(dst: Reg64, labelName: string): void {
    this.emit(this.rex(true, dst, 0), 0x8d, 0x05 | ((dst & 7) << 3));
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'label',
      label: labelName,
    });
  }

  public movLoadRva64(dst: Reg64, targetRva: number): void {
    this.emit(this.rex(true, dst, 0), 0x8b, 0x05 | ((dst & 7) << 3));
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'rva',
      targetRva,
    });
  }

  public movStoreRva64(targetRva: number, src: Reg64): void {
    this.emit(this.rex(true, src, 0), 0x89, 0x05 | ((src & 7) << 3));
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'rva',
      targetRva,
    });
  }

  public movLoadRva32(dst: Reg64, targetRva: number): void {
    if (dst >= 8) this.emit(0x44);
    this.emit(0x8b, 0x05 | ((dst & 7) << 3));
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'rva',
      targetRva,
    });
  }

  public movStoreRva32(targetRva: number, src: Reg64): void {
    if (src >= 8) this.emit(0x44);
    this.emit(0x89, 0x05 | ((src & 7) << 3));
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'rva',
      targetRva,
    });
  }

  public movLoadRva16(dst: Reg64, targetRva: number): void {
    if (dst >= 8) this.emit(0x44);
    this.emit(0x0f, 0xb7, 0x05 | ((dst & 7) << 3));
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'rva',
      targetRva,
    });
  }

  public callIat(iatSlotRva: number): void {
    this.emit(0xff, 0x15);
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'rva',
      targetRva: iatSlotRva,
    });
  }

  public callLabel(labelName: string): void {
    this.emit(0xe8);
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'label',
      label: labelName,
    });
  }

  public jmp(labelName: string): void {
    this.emit(0xe9);
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'label',
      label: labelName,
    });
  }

  public leaRsp(dst: Reg64, disp: number): void {
    this.emit(this.rex(true, dst, Reg64.RSP), 0x8d);
    if (disp >= -128 && disp <= 127) {
      this.emit(0x44 | ((dst & 7) << 3), 0x24, disp & 0xff);
    } else {
      this.emit(0x84 | ((dst & 7) << 3), 0x24);
      this.emitI32(disp);
    }
  }

  public jcc(cc: 'jz' | 'jnz' | 'ja' | 'jae' | 'jb' | 'jbe' | 'jl' | 'jle' | 'jg' | 'jge', labelName: string): void {
    const map: Record<string, number> = {
      jz: 0x84,
      jnz: 0x85,
      jb: 0x82,
      jae: 0x83,
      jbe: 0x86,
      ja: 0x87,
      jl: 0x8c,
      jge: 0x8d,
      jle: 0x8e,
      jg: 0x8f,
    };
    this.emit(0x0f, map[cc]);
    const patchPos = this.bytes.length;
    this.emitU32(0);
    this.rel32Fixups.push({
      patchPos,
      nextInsnPos: this.bytes.length,
      targetKind: 'label',
      label: labelName,
    });
  }

  public finalize(textBaseRva: number): Uint8Array {
    const out = new Uint8Array(this.bytes);
    const dv = new DataView(out.buffer);
    for (const fx of this.rel32Fixups) {
      let targetRva = fx.targetRva || 0;
      if (fx.targetKind === 'label') {
        const off = this.labels.get(fx.label!);
        if (off === undefined) {
          throw new Error(`Missing x64 label: ${fx.label}`);
        }
        targetRva = textBaseRva + off;
      }
      const nextRva = textBaseRva + fx.nextInsnPos;
      dv.setInt32(fx.patchPos, (targetRva - nextRva) | 0, true);
    }
    return out;
  }
}

// ---------- WIN32 .RSRC PNG ICON + WIN10/11 MANIFEST DIRECTORY ----------
function buildIconAndManifestResourceSection(
  rsrcBaseRva: number,
  iconPngBytes: Uint8Array,
  versionName = ARIA48_APP_VERSION
): {
  bytes: Uint8Array;
  size: number;
} {
  // Windows Vista/10/11 supports raw PNG payload directly inside RT_ICON!
  const grpIconData = new Uint8Array(6 + 14);
  {
    const dv = new DataView(grpIconData.buffer);
    dv.setUint16(0, 0, true); // reserved
    dv.setUint16(2, 1, true); // type = 1 (icon)
    dv.setUint16(4, 1, true); // count = 1
    // GRPICONDIRENTRY (14 bytes)
    dv.setUint8(6, 0); // width 0 => 256/png
    dv.setUint8(7, 0); // height 0 => 256/png
    dv.setUint8(8, 0); // color count
    dv.setUint8(9, 0); // reserved
    dv.setUint16(10, 1, true); // planes
    dv.setUint16(12, 32, true); // bit count
    dv.setUint32(14, iconPngBytes.length, true); // bytes in res
    dv.setUint16(18, 1, true); // icon resource ID = 1
  }

  const verParts = String(versionName)
    .replace(/^v/i, '')
    .split(/[-+]/)[0]
    .split('.')
    .map((n) => Math.max(0, Math.min(65535, parseInt(n, 10) || 0)));
  const winAsmVersion = `${verParts[0] ?? 2}.${verParts[1] ?? 7}.${verParts[2] ?? 0}.0`;

  const manifestBytes = new TextEncoder().encode(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n` +
      `<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">\r\n` +
      `  <assemblyIdentity version="${winAsmVersion}" processorArchitecture="amd64" name="Aria48.Tracker.Offline" type="win32"/>\r\n` +
      `  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">\r\n` +
      `    <security>\r\n` +
      `      <requestedPrivileges>\r\n` +
      `        <requestedExecutionLevel level="asInvoker" uiAccess="false"/>\r\n` +
      `      </requestedPrivileges>\r\n` +
      `    </security>\r\n` +
      `  </trustInfo>\r\n` +
      `  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">\r\n` +
      `    <application>\r\n` +
      `      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>\r\n` +
      `      <supportedOS Id="{1f676c76-80e1-4239-95bb-83d0f6d0da78}"/>\r\n` +
      `      <supportedOS Id="{4a2f28e3-53b9-4441-ba9c-d69d4a4a6e38}"/>\r\n` +
      `      <supportedOS Id="{35138b9a-5d96-4fbd-8e2d-a2440225f93a}"/>\r\n` +
      `    </application>\r\n` +
      `  </compatibility>\r\n` +
      `  <application xmlns="urn:schemas-microsoft-com:asm.v3">\r\n` +
      `    <windowsSettings>\r\n` +
      `      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>\r\n` +
      `      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>\r\n` +
      `    </windowsSettings>\r\n` +
      `  </application>\r\n` +
      `</assembly>\r\n`
  );

  // Directory + DataEntry table layout (232 bytes):
  //   0..39   : Root (3 entries: 3, 14, 24)
  //   40..63  : Type 3  (RT_ICON) -> ID 1
  //   64..87  : ID 1    -> Lang 0x0409 -> DataEntry 0 @ 184
  //   88..111 : Type 14 (RT_GROUP_ICON) -> ID 101
  //   112..135: ID 101  -> Lang 0x0409 -> DataEntry 1 @ 200
  //   136..159: Type 24 (RT_MANIFEST) -> ID 1
  //   160..183: ID 1    -> Lang 0x0409 -> DataEntry 2 @ 216
  //   184..231: 3 IMAGE_RESOURCE_DATA_ENTRY structs (16 bytes each)
  const treeHeaderLen = 232;
  const grpOff = treeHeaderLen;
  const manifestOff = alignUp(grpOff + grpIconData.length, 4);
  const pngOff = alignUp(manifestOff + manifestBytes.length, 4);
  const totalLen = pngOff + iconPngBytes.length;

  const buf = new Uint8Array(totalLen);
  const dv = new DataView(buf.buffer);

  const writeDir = (off: number, idEntries: Array<[number, number]>) => {
    dv.setUint16(off + 12, 0, true); // NumberOfNamedEntries
    dv.setUint16(off + 14, idEntries.length, true);
    idEntries.forEach(([id, childOff], idx) => {
      const eOff = off + 16 + idx * 8;
      dv.setUint32(eOff + 0, id, true);
      dv.setUint32(eOff + 4, childOff, true);
    });
  };

  // Root (off 0): ID entries sorted ascending (3, 14, 24), bit 31 = subdir
  writeDir(0, [
    [3, 0x80000000 | 40],
    [14, 0x80000000 | 88],
    [24, 0x80000000 | 136],
  ]);
  writeDir(40, [[1, 0x80000000 | 64]]);
  writeDir(64, [[0x0409, 184]]);
  writeDir(88, [[101, 0x80000000 | 112]]);
  writeDir(112, [[0x0409, 200]]);
  writeDir(136, [[1, 0x80000000 | 160]]);
  writeDir(160, [[0x0409, 216]]);

  // DataEntry 0 (RT_ICON)
  dv.setUint32(184 + 0, rsrcBaseRva + pngOff, true);
  dv.setUint32(184 + 4, iconPngBytes.length, true);
  // DataEntry 1 (RT_GROUP_ICON)
  dv.setUint32(200 + 0, rsrcBaseRva + grpOff, true);
  dv.setUint32(200 + 4, grpIconData.length, true);
  // DataEntry 2 (RT_MANIFEST)
  dv.setUint32(216 + 0, rsrcBaseRva + manifestOff, true);
  dv.setUint32(216 + 4, manifestBytes.length, true);

  buf.set(grpIconData, grpOff);
  buf.set(manifestBytes, manifestOff);
  buf.set(iconPngBytes, pngOff);
  return { bytes: buf, size: buf.length };
}

function wrapPngAsIco(pngBytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(22 + pngBytes.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0, true); // reserved
  dv.setUint16(2, 1, true); // ICO type
  dv.setUint16(4, 1, true); // image count
  dv.setUint8(6, 0); // width (256/png)
  dv.setUint8(7, 0); // height (256/png)
  dv.setUint8(8, 0);
  dv.setUint8(9, 0);
  dv.setUint16(10, 1, true); // planes
  dv.setUint16(12, 32, true); // bpp
  dv.setUint32(14, pngBytes.length, true);
  dv.setUint32(18, 22, true);
  out.set(pngBytes, 22);
  return out;
}

function computePeCheckSum(exeBytes: Uint8Array, checksumFieldByteOffset: number): number {
  let sum = 0;
  const skipW0 = checksumFieldByteOffset >>> 1;
  const skipW1 = skipW0 + 1;
  const len = exeBytes.length;
  const fullWords = len >>> 1;

  for (let w = 0; w < fullWords; w++) {
    if (w === skipW0 || w === skipW1) continue;
    const val = exeBytes[w * 2] | (exeBytes[w * 2 + 1] << 8);
    sum += val;
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  if ((len & 1) !== 0) {
    sum += exeBytes[len - 1];
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  sum = (sum & 0xffff) + (sum >>> 16);
  return (sum + len) >>> 0;
}

/**
 * Compiles a 100% self-contained, 64-bit Windows 10 & Windows 11 PE32+ executable (.exe)
 * bundling all offline Aria48 Tracker web/WASM/AudioWorklet files in memory.
 */
export async function buildWindowsOfflineExe(input: WinExeBuildInput): Promise<{
  exeBytes: Uint8Array;
  fileName: string;
  bundledFilesCount: number;
}> {
  if (!input.offlineFiles || input.offlineFiles.length === 0) {
    throw new Error('Offline asset bundle is empty; cannot compile standalone Windows EXE');
  }

  const versionName = input.versionName || ARIA48_APP_VERSION;
  const versionCode = input.versionCode || ARIA48_VERSION_CODE;
  const buildId = input.buildId || `win-${versionName}-${Date.now()}`;
  const updateOrigins =
    input.updateOrigins && input.updateOrigins.length > 0
      ? input.updateOrigins
      : resolveUpdateOrigins(typeof window !== 'undefined' ? window.location.origin : undefined);
  const appName = input.appName || 'Aria48 Tracker';

  const SECTION_ALIGN = 0x1000;
  const FILE_ALIGN = 0x200;
  const TEXT_RVA = 0x1000;
  const RDATA_RVA = 0x2000;

  // ---------- 1. BUILD .RDATA (IMPORTS + STATIC STRINGS) ----------
  const dllImports: Array<{ dll: string; funcs: string[] }> = [
    {
      dll: 'KERNEL32.dll',
      funcs: [
        'CloseHandle',
        'CreateFileW',
        'CreateProcessW',
        'CreateThread',
        'ExitProcess',
        'ExpandEnvironmentStringsW',
        'GetFileAttributesW',
        'GetFileSizeEx',
        'GetModuleFileNameW',
        'GetTickCount64',
        'ReadFile',
        'Sleep',
        'VirtualAlloc',
        'VirtualFree',
      ],
    },
    {
      dll: 'USER32.dll',
      funcs: ['MessageBoxW', 'wsprintfW'],
    },
    {
      dll: 'WS2_32.dll',
      funcs: [
        'WSAStartup',
        'accept',
        'bind',
        'closesocket',
        'getsockname',
        'listen',
        'recv',
        'send',
        'setsockopt',
        'shutdown',
        'socket',
      ],
    },
    {
      dll: 'SHELL32.dll',
      funcs: ['ShellExecuteW'],
    },
  ];

  // Layout inside .rdata:
  // 0x0000: Import Descriptors ((dllImports.length + 1) * 20 bytes)
  // 0x0080: IAT (sum(funcs + 1) * 8 bytes)
  // 0x0240: ILT (mirror of IAT)
  // 0x0400: Hint/Name table + DLL ASCII names
  // 0x0A00+: Static UTF-16 & ASCII strings
  const rdataBytes = new Uint8Array(0x2800);
  const rdv = new DataView(rdataBytes.buffer);
  const iatSlotRva = new Map<string, number>();

  const IDT_OFF = 0x0000;
  const IAT_OFF = 0x0080;
  const ILT_OFF = 0x0240;
  let hnCursor = 0x0400;

  const writeAsciiAt = (off: number, str: string): number => {
    const enc = new TextEncoder().encode(str);
    rdataBytes.set(enc, off);
    rdataBytes[off + enc.length] = 0;
    return off + enc.length + 1;
  };

  let thunkIndex = 0;
  dllImports.forEach((entry, dllIdx) => {
    const descOff = IDT_OFF + dllIdx * 20;
    const iltEntryOff = ILT_OFF + thunkIndex * 8;
    const iatEntryOff = IAT_OFF + thunkIndex * 8;
    const dllNameOff = hnCursor;
    hnCursor = writeAsciiAt(hnCursor, entry.dll);
    hnCursor = alignUp(hnCursor, 2);

    rdv.setUint32(descOff + 0, RDATA_RVA + iltEntryOff, true); // OriginalFirstThunk (ILT)
    rdv.setUint32(descOff + 4, 0, true);
    rdv.setUint32(descOff + 8, 0, true);
    rdv.setUint32(descOff + 12, RDATA_RVA + dllNameOff, true); // Name
    rdv.setUint32(descOff + 16, RDATA_RVA + iatEntryOff, true); // FirstThunk (IAT)

    for (const fn of entry.funcs) {
      const hintOff = hnCursor;
      rdv.setUint16(hintOff, 0, true); // Hint = 0
      hnCursor = writeAsciiAt(hintOff + 2, fn);
      hnCursor = alignUp(hnCursor, 2);

      const lookupRva = BigInt(RDATA_RVA + hintOff);
      const tOff = thunkIndex * 8;
      rdv.setUint32(ILT_OFF + tOff, Number(lookupRva & 0xffffffffn), true);
      rdv.setUint32(ILT_OFF + tOff + 4, 0, true);
      rdv.setUint32(IAT_OFF + tOff, Number(lookupRva & 0xffffffffn), true);
      rdv.setUint32(IAT_OFF + tOff + 4, 0, true);

      iatSlotRva.set(fn, RDATA_RVA + IAT_OFF + tOff);
      thunkIndex++;
    }
    // Null terminator thunk
    thunkIndex++;
  });

  const iatTotalBytes = thunkIndex * 8;
  let strCursor = 0x0a00;
  const addRdataBytes = (data: Uint8Array, align = 2): { rva: number; len: number } => {
    strCursor = alignUp(strCursor, align);
    const rva = RDATA_RVA + strCursor;
    rdataBytes.set(data, strCursor);
    strCursor += data.length;
    return { rva, len: data.length };
  };

  const strIndexHtml = addRdataBytes(encodeAsciiNull('/index.html'), 1).rva;
  const strPingPath = addRdataBytes(encodeAsciiNull('/__aria48_ping'), 1).rva;
  const strByePath = addRdataBytes(encodeAsciiNull('/__aria48_bye'), 1).rva;
  const resp204 = addRdataBytes(
    new TextEncoder().encode('HTTP/1.1 204 No Content\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n'),
    1
  );
  const resp404 = addRdataBytes(
    new TextEncoder().encode(
      'HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot Found'
    ),
    1
  );

  const wCandEdge1 = addRdataBytes(encodeUtf16LeNull('%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe')).rva;
  const wCandEdge2 = addRdataBytes(encodeUtf16LeNull('%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe')).rva;
  const wCandEdge3 = addRdataBytes(encodeUtf16LeNull('%LocalAppData%\\Microsoft\\Edge\\Application\\msedge.exe')).rva;
  const wCandChrome1 = addRdataBytes(encodeUtf16LeNull('%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe')).rva;
  const wCandChrome2 = addRdataBytes(encodeUtf16LeNull('%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe')).rva;
  const wCandChrome3 = addRdataBytes(encodeUtf16LeNull('%LocalAppData%\\Google\\Chrome\\Application\\chrome.exe')).rva;
  const wCandList = [wCandEdge1, wCandEdge2, wCandEdge3, wCandChrome1, wCandChrome2, wCandChrome3];

  const wProfileTmpl = addRdataBytes(encodeUtf16LeNull('%LocalAppData%\\Aria48TrackerWin')).rva;
  const wCmdFmt = addRdataBytes(
    encodeUtf16LeNull(
      '"%s" --app=http://127.0.0.1:%u/index.html --user-data-dir="%s" --no-first-run --no-default-browser-check --class=Aria48Tracker'
    )
  ).rva;
  const wUrlFmt = addRdataBytes(encodeUtf16LeNull('http://127.0.0.1:%u/index.html')).rva;
  const wOpenVerb = addRdataBytes(encodeUtf16LeNull('open')).rva;
  const wErrTitle = addRdataBytes(encodeUtf16LeNull(`${appName} Offline Launch Error`)).rva;
  const wErrMsg = addRdataBytes(
    encodeUtf16LeNull('Could not locate embedded Aria48 Tracker offline payload inside this executable.')
  ).rva;

  const rdataVirtualSize = strCursor;
  const trimmedRdata = rdataBytes.subarray(0, alignUp(rdataVirtualSize, FILE_ALIGN));
  const DATA_RVA = RDATA_RVA + alignUp(rdataVirtualSize, SECTION_ALIGN);

  // ---------- 2. LAYOUT .DATA GLOBALS ----------
  const G_FILE_BUF = DATA_RVA + 0x0000; // QWORD
  const G_ASSET_TABLE = DATA_RVA + 0x0008; // QWORD
  const G_ASSET_COUNT = DATA_RVA + 0x0010; // DWORD
  const G_LAST_PING = DATA_RVA + 0x0018; // QWORD
  const G_BYE_TICK = DATA_RVA + 0x0020; // QWORD
  const G_PORT = DATA_RVA + 0x0028; // DWORD
  const G_FILE_SIZE = DATA_RVA + 0x0030; // QWORD
  const G_BYTES_READ = DATA_RVA + 0x0038; // DWORD
  const G_SOCKADDR_LEN = DATA_RVA + 0x003c; // DWORD
  const G_SOCKADDR = DATA_RVA + 0x0040; // 16 bytes
  const G_STARTUP_INFO = DATA_RVA + 0x0050; // 104 bytes
  const G_PROC_INFO = DATA_RVA + 0x00c0; // 24 bytes
  const G_WSA_DATA = DATA_RVA + 0x0100; // 512 bytes
  const G_EXE_PATH_W = DATA_RVA + 0x0300; // 600 bytes
  const G_BROWSER_PATH_W = DATA_RVA + 0x0560; // 600 bytes
  const G_PROFILE_DIR_W = DATA_RVA + 0x07c0; // 600 bytes
  const G_CMD_BUF_W = DATA_RVA + 0x0a20; // 2048 bytes
  const DATA_VIRTUAL_SIZE = 0x1240;
  const RSRC_RVA = DATA_RVA + alignUp(DATA_VIRTUAL_SIZE, SECTION_ALIGN);

  // ---------- 3. ASSEMBLE X86-64 CODE IN .TEXT ----------
  const asm = new X64Builder();
  const iat = (name: string): number => {
    const r = iatSlotRva.get(name);
    if (r === undefined) throw new Error(`Missing Win32 IAT import: ${name}`);
    return r;
  };

  // --- entryPoint ---
  // RSP at entry = 16k+8; 7 pushes -> 16m; sub rsp, 0x70 -> 16n (aligned before every call!)
  asm.label('entry');
  asm.push(Reg64.RBX);
  asm.push(Reg64.RBP);
  asm.push(Reg64.RSI);
  asm.push(Reg64.RDI);
  asm.push(Reg64.R12);
  asm.push(Reg64.R13);
  asm.push(Reg64.R14);
  asm.subRspImm(0x70);

  // 1) Load our own .exe into RAM
  asm.xor32(Reg64.RCX, Reg64.RCX);
  asm.leaRva(Reg64.RDX, G_EXE_PATH_W);
  asm.movImm32(Reg64.R8, 280);
  asm.callIat(iat('GetModuleFileNameW'));

  // CreateFileW(path, GENERIC_READ=0x80000000, FILE_SHARE_READ|WRITE|DELETE=7, NULL, OPEN_EXISTING=3, FILE_ATTR_NORMAL=0x80, NULL)
  asm.leaRva(Reg64.RCX, G_EXE_PATH_W);
  asm.movImm32(Reg64.RDX, 0x80000000);
  asm.movImm32(Reg64.R8, 7);
  asm.xor32(Reg64.R9, Reg64.R9);
  asm.movImm32ToRsp(0x20, 3);
  asm.movImm32ToRsp(0x28, 0x80);
  asm.movImm64ToRspZero(0x30);
  asm.callIat(iat('CreateFileW'));
  asm.mov64(Reg64.RBX, Reg64.RAX); // rbx = hFile
  asm.cmp64Imm(Reg64.RBX, -1);
  asm.jcc('jz', 'fatal_err');

  asm.mov64(Reg64.RCX, Reg64.RBX);
  asm.leaRva(Reg64.RDX, G_FILE_SIZE);
  asm.callIat(iat('GetFileSizeEx'));
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jz', 'fatal_err');

  asm.movLoadRva64(Reg64.R12, G_FILE_SIZE); // r12 = fileSize
  asm.cmp64Imm(Reg64.R12, 32);
  asm.jcc('jl', 'fatal_err');

  // VirtualAlloc(0, fileSize, MEM_COMMIT|MEM_RESERVE=0x3000, PAGE_READWRITE=4)
  asm.xor32(Reg64.RCX, Reg64.RCX);
  asm.mov64(Reg64.RDX, Reg64.R12);
  asm.movImm32(Reg64.R8, 0x3000);
  asm.movImm32(Reg64.R9, 4);
  asm.callIat(iat('VirtualAlloc'));
  asm.mov64(Reg64.RBP, Reg64.RAX); // rbp = fileBuf
  asm.test64(Reg64.RBP, Reg64.RBP);
  asm.jcc('jz', 'fatal_err');
  asm.movStoreRva64(G_FILE_BUF, Reg64.RBP);

  // Read full file (looping until totalRead >= fileSize)
  asm.xor32(Reg64.RSI, Reg64.RSI); // rsi = totalRead
  asm.label('read_loop');
  asm.cmp64(Reg64.RSI, Reg64.R12);
  asm.jcc('jae', 'read_done');
  asm.mov64(Reg64.R8, Reg64.R12);
  asm.sub64(Reg64.R8, Reg64.RSI); // remaining bytes
  asm.mov64(Reg64.RCX, Reg64.RBX);
  asm.mov64(Reg64.RDX, Reg64.RBP);
  asm.add64(Reg64.RDX, Reg64.RSI);
  asm.leaRva(Reg64.R9, G_BYTES_READ);
  asm.movImm64ToRspZero(0x20);
  asm.callIat(iat('ReadFile'));
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jz', 'fatal_err');
  asm.movLoadRva32(Reg64.RAX, G_BYTES_READ);
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jz', 'read_done');
  asm.add64(Reg64.RSI, Reg64.RAX);
  asm.jmp('read_loop');

  asm.label('read_done');
  asm.mov64(Reg64.RCX, Reg64.RBX);
  asm.callIat(iat('CloseHandle'));

  // Verify 24-byte trailer at [rbp + r12 - 24]: magic "ARIA48W1" (0x3157383441495241n)
  asm.mov64(Reg64.RSI, Reg64.RBP);
  asm.add64(Reg64.RSI, Reg64.R12);
  asm.add64Imm(Reg64.RSI, -24);
  asm.movFromBase64(Reg64.RAX, Reg64.RSI, 0);
  asm.movImm64(Reg64.RCX, 0x3157383441495241n);
  asm.sub64(Reg64.RAX, Reg64.RCX);
  asm.jcc('jnz', 'fatal_err');

  // g_assetTable = rbp + [rsi + 8]; g_assetCount = dword [rsi + 16]
  asm.movFromBase64(Reg64.RAX, Reg64.RSI, 8);
  asm.add64(Reg64.RAX, Reg64.RBP);
  asm.movStoreRva64(G_ASSET_TABLE, Reg64.RAX);
  asm.movFromBase32(Reg64.RAX, Reg64.RSI, 16);
  asm.movStoreRva32(G_ASSET_COUNT, Reg64.RAX);

  // 2) Initialize Winsock2 loopback server on 127.0.0.1
  asm.movImm32(Reg64.RCX, 0x0202);
  asm.leaRva(Reg64.RDX, G_WSA_DATA);
  asm.callIat(iat('WSAStartup'));
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jnz', 'fatal_err');

  asm.movImm32(Reg64.RCX, 2); // AF_INET
  asm.movImm32(Reg64.RDX, 1); // SOCK_STREAM
  asm.movImm32(Reg64.R8, 6); // IPPROTO_TCP
  asm.callIat(iat('socket'));
  asm.mov64(Reg64.R12, Reg64.RAX); // r12 = listenSock
  asm.cmp64Imm(Reg64.R12, -1);
  asm.jcc('jz', 'fatal_err');

  // Enable SO_REUSEADDR so rapid restarts keep deterministic loopback port 48125
  asm.movImm32ToRsp(0x50, 1);
  asm.mov64(Reg64.RCX, Reg64.R12);
  asm.movImm32(Reg64.RDX, 0xffff); // SOL_SOCKET
  asm.movImm32(Reg64.R8, 0x0004); // SO_REUSEADDR
  asm.leaRsp(Reg64.R9, 0x50);
  asm.movImm32ToRsp(0x20, 4);
  asm.callIat(iat('setsockopt'));

  // Try fixed persistent port 48125 (0xBBFD -> network byte order uint16 0xFDBB) so localStorage persists
  asm.leaRva(Reg64.RBX, G_SOCKADDR);
  asm.storeU16Base(Reg64.RBX, 0, 2); // AF_INET
  asm.storeU16Base(Reg64.RBX, 2, 0xfdbb); // htons(48125)
  asm.storeU32Base(Reg64.RBX, 4, 0x0100007f); // 127.0.0.1
  asm.storeU32Base(Reg64.RBX, 8, 0);
  asm.storeU32Base(Reg64.RBX, 12, 0);

  asm.mov64(Reg64.RCX, Reg64.R12);
  asm.mov64(Reg64.RDX, Reg64.RBX);
  asm.movImm32(Reg64.R8, 16);
  asm.callIat(iat('bind'));
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jz', 'bind_ok');

  // Port 48125 busy -> bind ephemeral port 0
  asm.storeU16Base(Reg64.RBX, 2, 0);
  asm.mov64(Reg64.RCX, Reg64.R12);
  asm.mov64(Reg64.RDX, Reg64.RBX);
  asm.movImm32(Reg64.R8, 16);
  asm.callIat(iat('bind'));
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jnz', 'fatal_err');

  asm.label('bind_ok');
  asm.mov64(Reg64.RCX, Reg64.R12);
  asm.movImm32(Reg64.RDX, 64);
  asm.callIat(iat('listen'));

  // Query assigned port via getsockname
  asm.leaRva(Reg64.RAX, G_SOCKADDR_LEN);
  asm.storeU32Base(Reg64.RAX, 0, 16);
  asm.mov64(Reg64.RCX, Reg64.R12);
  asm.leaRva(Reg64.RDX, G_SOCKADDR);
  asm.leaRva(Reg64.R8, G_SOCKADDR_LEN);
  asm.callIat(iat('getsockname'));

  // Convert big-endian uint16 [G_SOCKADDR + 2] to host port in eax
  asm.movLoadRva16(Reg64.RAX, G_SOCKADDR + 2);
  asm.emit(0x86, 0xc4); // xchg al, ah
  asm.movStoreRva32(G_PORT, Reg64.RAX);

  // 3) Init heartbeat timestamps and launch watchdog thread
  asm.callIat(iat('GetTickCount64'));
  asm.movStoreRva64(G_LAST_PING, Reg64.RAX);
  asm.xor32(Reg64.RAX, Reg64.RAX);
  asm.movStoreRva64(G_BYE_TICK, Reg64.RAX);

  asm.xor32(Reg64.RCX, Reg64.RCX);
  asm.xor32(Reg64.RDX, Reg64.RDX);
  asm.leaLabel(Reg64.R8, 'watchdog_thread');
  asm.xor32(Reg64.R9, Reg64.R9);
  asm.movImm64ToRspZero(0x20);
  asm.movImm64ToRspZero(0x28);
  asm.callIat(iat('CreateThread'));
  asm.test64(Reg64.RAX, Reg64.RAX);
  asm.jcc('jz', 'launch_browser');
  asm.mov64(Reg64.RCX, Reg64.RAX);
  asm.callIat(iat('CloseHandle'));

  // 4) Find Edge / Chrome and open http://127.0.0.1:%u/index.html as standalone app window
  asm.label('launch_browser');
  asm.leaRva(Reg64.RCX, wProfileTmpl);
  asm.leaRva(Reg64.RDX, G_PROFILE_DIR_W);
  asm.movImm32(Reg64.R8, 280);
  asm.callIat(iat('ExpandEnvironmentStringsW'));

  for (let c = 0; c < wCandList.length; c++) {
    const nextCand = `try_cand_${c + 1}`;
    asm.leaRva(Reg64.RCX, wCandList[c]);
    asm.leaRva(Reg64.RDX, G_BROWSER_PATH_W);
    asm.movImm32(Reg64.R8, 280);
    asm.callIat(iat('ExpandEnvironmentStringsW'));

    asm.leaRva(Reg64.RCX, G_BROWSER_PATH_W);
    asm.callIat(iat('GetFileAttributesW'));
    asm.cmp32Imm(Reg64.RAX, -1);
    asm.jcc('jz', nextCand);

    // wsprintfW(G_CMD_BUF_W, wCmdFmt, G_BROWSER_PATH_W, g_port, G_PROFILE_DIR_W)
    asm.leaRva(Reg64.RCX, G_CMD_BUF_W);
    asm.leaRva(Reg64.RDX, wCmdFmt);
    asm.leaRva(Reg64.R8, G_BROWSER_PATH_W);
    asm.movLoadRva32(Reg64.R9, G_PORT);
    asm.leaRva(Reg64.RAX, G_PROFILE_DIR_W);
    asm.movToRsp64(0x20, Reg64.RAX);
    asm.callIat(iat('wsprintfW'));

    // Set STARTUPINFOW.cb = 104
    asm.leaRva(Reg64.RAX, G_STARTUP_INFO);
    asm.storeU32Base(Reg64.RAX, 0, 104);

    // CreateProcessW(0, G_CMD_BUF_W, 0, 0, 0, 0, 0, 0, G_STARTUP_INFO, G_PROC_INFO)
    asm.xor32(Reg64.RCX, Reg64.RCX);
    asm.leaRva(Reg64.RDX, G_CMD_BUF_W);
    asm.xor32(Reg64.R8, Reg64.R8);
    asm.xor32(Reg64.R9, Reg64.R9);
    asm.movImm64ToRspZero(0x20);
    asm.movImm64ToRspZero(0x28);
    asm.movImm64ToRspZero(0x30);
    asm.movImm64ToRspZero(0x38);
    asm.leaRva(Reg64.RAX, G_STARTUP_INFO);
    asm.movToRsp64(0x40, Reg64.RAX);
    asm.leaRva(Reg64.RAX, G_PROC_INFO);
    asm.movToRsp64(0x48, Reg64.RAX);
    asm.callIat(iat('CreateProcessW'));
    asm.test32(Reg64.RAX, Reg64.RAX);
    asm.jcc('jz', nextCand);

    asm.movLoadRva64(Reg64.RCX, G_PROC_INFO);
    asm.test64(Reg64.RCX, Reg64.RCX);
    asm.jcc('jz', `skip_hp_${c}`);
    asm.callIat(iat('CloseHandle'));
    asm.label(`skip_hp_${c}`);
    asm.movLoadRva64(Reg64.RCX, G_PROC_INFO + 8);
    asm.test64(Reg64.RCX, Reg64.RCX);
    asm.jcc('jz', 'accept_loop');
    asm.callIat(iat('CloseHandle'));
    asm.jmp('accept_loop');

    asm.label(nextCand);
  }

  // Fallback: open URL in default system browser via ShellExecuteW
  asm.leaRva(Reg64.RCX, G_CMD_BUF_W);
  asm.leaRva(Reg64.RDX, wUrlFmt);
  asm.movLoadRva32(Reg64.R8, G_PORT);
  asm.callIat(iat('wsprintfW'));

  asm.xor32(Reg64.RCX, Reg64.RCX);
  asm.leaRva(Reg64.RDX, wOpenVerb);
  asm.leaRva(Reg64.R8, G_CMD_BUF_W);
  asm.xor32(Reg64.R9, Reg64.R9);
  asm.movImm64ToRspZero(0x20);
  asm.movImm32ToRsp(0x28, 1); // SW_SHOWNORMAL
  asm.callIat(iat('ShellExecuteW'));

  // 5) Main concurrent HTTP accept loop (r12 = listenSock)
  asm.label('accept_loop');
  asm.mov64(Reg64.RCX, Reg64.R12);
  asm.xor32(Reg64.RDX, Reg64.RDX);
  asm.xor32(Reg64.R8, Reg64.R8);
  asm.callIat(iat('accept'));
  asm.mov64(Reg64.RDI, Reg64.RAX); // rdi = clientSock
  asm.cmp64Imm(Reg64.RDI, -1);
  asm.jcc('jnz', 'spawn_client');
  asm.movImm32(Reg64.RCX, 15);
  asm.callIat(iat('Sleep'));
  asm.jmp('accept_loop');

  asm.label('spawn_client');
  asm.xor32(Reg64.RCX, Reg64.RCX);
  asm.xor32(Reg64.RDX, Reg64.RDX);
  asm.leaLabel(Reg64.R8, 'client_thread');
  asm.mov64(Reg64.R9, Reg64.RDI); // lpParameter = (LPVOID)clientSock
  asm.movImm64ToRspZero(0x20);
  asm.movImm64ToRspZero(0x28);
  asm.callIat(iat('CreateThread'));
  asm.test64(Reg64.RAX, Reg64.RAX);
  asm.jcc('jz', 'spawn_fail');
  asm.mov64(Reg64.RCX, Reg64.RAX);
  asm.callIat(iat('CloseHandle'));
  asm.jmp('accept_loop');

  asm.label('spawn_fail');
  asm.mov64(Reg64.RCX, Reg64.RDI);
  asm.callIat(iat('closesocket'));
  asm.jmp('accept_loop');

  asm.label('fatal_err');
  asm.xor32(Reg64.RCX, Reg64.RCX);
  asm.leaRva(Reg64.RDX, wErrMsg);
  asm.leaRva(Reg64.R8, wErrTitle);
  asm.movImm32(Reg64.R9, 0x10); // MB_ICONERROR
  asm.callIat(iat('MessageBoxW'));
  asm.movImm32(Reg64.RCX, 1);
  asm.callIat(iat('ExitProcess'));

  // --- client_thread(RCX=clientSock) ---
  // RSP on entry = 16k+8; 8 pushes -> 16m+8; sub rsp, 0x48 -> 16n aligned
  asm.label('client_thread');
  asm.push(Reg64.RBX);
  asm.push(Reg64.RBP);
  asm.push(Reg64.RSI);
  asm.push(Reg64.RDI);
  asm.push(Reg64.R12);
  asm.push(Reg64.R13);
  asm.push(Reg64.R14);
  asm.push(Reg64.R15);
  asm.subRspImm(0x48);

  asm.mov64(Reg64.RDI, Reg64.RCX); // rdi = clientSock
  asm.movLoadRva64(Reg64.R12, G_FILE_BUF); // r12 = fileBuf

  // Set SO_RCVTIMEO = 5000ms so idle browser preconnect sockets time out cleanly
  asm.movImm32ToRsp(0x40, 5000);
  asm.mov64(Reg64.RCX, Reg64.RDI);
  asm.movImm32(Reg64.RDX, 0xffff); // SOL_SOCKET
  asm.movImm32(Reg64.R8, 0x1006); // SO_RCVTIMEO
  asm.leaRsp(Reg64.R9, 0x40);
  asm.movImm32ToRsp(0x20, 4);
  asm.callIat(iat('setsockopt'));

  // Allocate per-thread 4096-byte HTTP request buffer
  asm.xor32(Reg64.RCX, Reg64.RCX);
  asm.movImm32(Reg64.RDX, 4096);
  asm.movImm32(Reg64.R8, 0x3000);
  asm.movImm32(Reg64.R9, 4);
  asm.callIat(iat('VirtualAlloc'));
  asm.mov64(Reg64.RBP, Reg64.RAX); // rbp = reqBuf
  asm.test64(Reg64.RBP, Reg64.RBP);
  asm.jcc('jz', 'ct_close_sock');

  // recv(clientSock, reqBuf, 4094, 0)
  asm.mov64(Reg64.RCX, Reg64.RDI);
  asm.mov64(Reg64.RDX, Reg64.RBP);
  asm.movImm32(Reg64.R8, 4094);
  asm.xor32(Reg64.R9, Reg64.R9);
  asm.callIat(iat('recv'));
  asm.cmp32Imm(Reg64.RAX, 0);
  asm.jcc('jle', 'ct_free_buf');

  // Null-terminate received HTTP request buffer
  asm.mov32(Reg64.RAX, Reg64.RAX);
  asm.mov64(Reg64.RBX, Reg64.RBP);
  asm.add64(Reg64.RBX, Reg64.RAX);
  asm.storeByteBase(Reg64.RBX, 0, 0);

  // Detect HEAD ('H') vs GET/POST so HEAD omits body
  asm.xor32(Reg64.R15, Reg64.R15);
  asm.movZeroExtByte(Reg64.RAX, Reg64.RBP, 0);
  asm.cmp32Imm(Reg64.RAX, 0x48); // 'H'
  asm.jcc('jnz', 'ct_not_head');
  asm.movImm32(Reg64.R15, 1);
  asm.label('ct_not_head');

  // Parse request URL path: find first ' ' -> pathStart (rsi), scan until ' ', '?', '\r', '\n', or 0 -> terminate with 0
  asm.mov64(Reg64.RSI, Reg64.RBP);
  asm.label('ct_find_sp');
  asm.movZeroExtByte(Reg64.RAX, Reg64.RSI, 0);
  asm.cmp32Imm(Reg64.RAX, 0);
  asm.jcc('jz', 'ct_send_404');
  asm.cmp32Imm(Reg64.RAX, 0x20); // ' '
  asm.jcc('jz', 'ct_found_sp');
  asm.inc64(Reg64.RSI);
  asm.jmp('ct_find_sp');

  asm.label('ct_found_sp');
  asm.inc64(Reg64.RSI); // rsi = start of path (e.g. "/index.html")
  asm.mov64(Reg64.RBX, Reg64.RSI);
  asm.label('ct_find_end');
  asm.movZeroExtByte(Reg64.RAX, Reg64.RBX, 0);
  asm.cmp32Imm(Reg64.RAX, 0);
  asm.jcc('jz', 'ct_term_path');
  asm.cmp32Imm(Reg64.RAX, 0x20); // ' '
  asm.jcc('jz', 'ct_term_path');
  asm.cmp32Imm(Reg64.RAX, 0x3f); // '?'
  asm.jcc('jz', 'ct_term_path');
  asm.cmp32Imm(Reg64.RAX, 0x0d); // '\r'
  asm.jcc('jz', 'ct_term_path');
  asm.cmp32Imm(Reg64.RAX, 0x0a); // '\n'
  asm.jcc('jz', 'ct_term_path');
  asm.inc64(Reg64.RBX);
  asm.jmp('ct_find_end');

  asm.label('ct_term_path');
  asm.storeByteBase(Reg64.RBX, 0, 0);

  // If path == "/", remap rsi to "/index.html"
  asm.movZeroExtByte(Reg64.RAX, Reg64.RSI, 0);
  asm.cmp32Imm(Reg64.RAX, 0x2f); // '/'
  asm.jcc('jnz', 'ct_check_ping');
  asm.movZeroExtByte(Reg64.RAX, Reg64.RSI, 1);
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jnz', 'ct_check_ping');
  asm.leaRva(Reg64.RSI, strIndexHtml);

  // Check "/__aria48_ping"
  asm.label('ct_check_ping');
  asm.mov64(Reg64.RCX, Reg64.RSI);
  asm.leaRva(Reg64.RDX, strPingPath);
  asm.callLabel('str_eq');
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jz', 'ct_check_bye');

  asm.callIat(iat('GetTickCount64'));
  asm.movStoreRva64(G_LAST_PING, Reg64.RAX);
  asm.xor32(Reg64.RAX, Reg64.RAX);
  asm.movStoreRva64(G_BYE_TICK, Reg64.RAX);
  asm.mov64(Reg64.RCX, Reg64.RDI);
  asm.leaRva(Reg64.RDX, resp204.rva);
  asm.movImm32(Reg64.R8, resp204.len);
  asm.callLabel('send_all');
  asm.jmp('ct_shutdown');

  // Check "/__aria48_bye"
  asm.label('ct_check_bye');
  asm.mov64(Reg64.RCX, Reg64.RSI);
  asm.leaRva(Reg64.RDX, strByePath);
  asm.callLabel('str_eq');
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jz', 'ct_lookup_asset');

  asm.callIat(iat('GetTickCount64'));
  asm.movStoreRva64(G_BYE_TICK, Reg64.RAX);
  asm.mov64(Reg64.RCX, Reg64.RDI);
  asm.leaRva(Reg64.RDX, resp204.rva);
  asm.movImm32(Reg64.R8, resp204.len);
  asm.callLabel('send_all');
  asm.jmp('ct_shutdown');

  // Lookup requested path across asset table (entry = 32 bytes each)
  asm.label('ct_lookup_asset');
  asm.movLoadRva64(Reg64.R13, G_ASSET_TABLE); // r13 = current AssetEntry ptr
  asm.movLoadRva32(Reg64.R14, G_ASSET_COUNT); // r14d = remaining count
  asm.test32(Reg64.R14, Reg64.R14);
  asm.jcc('jz', 'ct_send_404');

  asm.label('ct_asset_loop');
  asm.mov64(Reg64.RCX, Reg64.RSI);
  asm.movFromBase32(Reg64.RDX, Reg64.R13, 0); // pathOff
  asm.add64(Reg64.RDX, Reg64.R12);
  asm.callLabel('str_eq');
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jnz', 'ct_asset_found');

  asm.add64Imm(Reg64.R13, 32);
  asm.dec32(Reg64.R14);
  asm.jcc('jnz', 'ct_asset_loop');
  asm.jmp('ct_send_404');

  asm.label('ct_asset_found');
  // Refresh ping tick and cancel any reload-induced bye countdown on real asset traffic
  asm.callIat(iat('GetTickCount64'));
  asm.movStoreRva64(G_LAST_PING, Reg64.RAX);
  asm.xor32(Reg64.RAX, Reg64.RAX);
  asm.movStoreRva64(G_BYE_TICK, Reg64.RAX);

  // Send prebuilt HTTP headers ([r13 + 8] offset, [r13 + 12] length)
  asm.mov64(Reg64.RCX, Reg64.RDI);
  asm.movFromBase32(Reg64.RDX, Reg64.R13, 8);
  asm.add64(Reg64.RDX, Reg64.R12);
  asm.movFromBase32(Reg64.R8, Reg64.R13, 12);
  asm.callLabel('send_all');
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jz', 'ct_shutdown');

  // Skip body if HEAD request
  asm.test32(Reg64.R15, Reg64.R15);
  asm.jcc('jnz', 'ct_shutdown');

  // Send asset payload ([r13 + 16] offset, [r13 + 20] length)
  asm.movFromBase32(Reg64.R8, Reg64.R13, 20);
  asm.test32(Reg64.R8, Reg64.R8);
  asm.jcc('jz', 'ct_shutdown');
  asm.mov64(Reg64.RCX, Reg64.RDI);
  asm.movFromBase32(Reg64.RDX, Reg64.R13, 16);
  asm.add64(Reg64.RDX, Reg64.R12);
  asm.callLabel('send_all');
  asm.jmp('ct_shutdown');

  asm.label('ct_send_404');
  asm.mov64(Reg64.RCX, Reg64.RDI);
  asm.leaRva(Reg64.RDX, resp404.rva);
  asm.movImm32(Reg64.R8, resp404.len);
  asm.callLabel('send_all');

  asm.label('ct_shutdown');
  asm.mov64(Reg64.RCX, Reg64.RDI);
  asm.movImm32(Reg64.RDX, 1); // SD_SEND
  asm.callIat(iat('shutdown'));

  asm.label('ct_free_buf');
  asm.mov64(Reg64.RCX, Reg64.RBP);
  asm.xor32(Reg64.RDX, Reg64.RDX);
  asm.movImm32(Reg64.R8, 0x8000); // MEM_RELEASE
  asm.callIat(iat('VirtualFree'));

  asm.label('ct_close_sock');
  asm.mov64(Reg64.RCX, Reg64.RDI);
  asm.callIat(iat('closesocket'));
  asm.xor32(Reg64.RAX, Reg64.RAX);
  asm.addRspImm(0x48);
  asm.pop(Reg64.R15);
  asm.pop(Reg64.R14);
  asm.pop(Reg64.R13);
  asm.pop(Reg64.R12);
  asm.pop(Reg64.RDI);
  asm.pop(Reg64.RSI);
  asm.pop(Reg64.RBP);
  asm.pop(Reg64.RBX);
  asm.ret();

  // --- watchdog_thread(lpParam) ---
  // RSP on entry = 16k+8; 1 push + sub rsp, 0x20 -> 16n aligned
  asm.label('watchdog_thread');
  asm.push(Reg64.RBX);
  asm.subRspImm(0x20);
  asm.label('wd_loop');
  asm.movImm32(Reg64.RCX, 2000);
  asm.callIat(iat('Sleep'));
  asm.callIat(iat('GetTickCount64')); // rax = now
  asm.movLoadRva64(Reg64.RCX, G_BYE_TICK);
  asm.test64(Reg64.RCX, Reg64.RCX);
  asm.jcc('jz', 'wd_check_idle');
  asm.mov64(Reg64.RDX, Reg64.RAX);
  asm.sub64(Reg64.RDX, Reg64.RCX);
  asm.cmp64Imm(Reg64.RDX, 15000); // 15s grace window after pagehide in case of OTA reload
  asm.jcc('ja', 'wd_exit');
  asm.label('wd_check_idle');
  asm.movLoadRva64(Reg64.RCX, G_LAST_PING);
  asm.mov64(Reg64.RDX, Reg64.RAX);
  asm.sub64(Reg64.RDX, Reg64.RCX);
  asm.cmp64Imm(Reg64.RDX, 180000); // 3m timeout if browser closed or unresponsive
  asm.jcc('jbe', 'wd_loop');
  asm.label('wd_exit');
  asm.xor32(Reg64.RCX, Reg64.RCX);
  asm.callIat(iat('ExitProcess'));

  // --- send_all(RCX=sock, RDX=buf, R8D=len) -> EAX=1 ok, 0 err ---
  // RSP on entry = 16k+8; 3 pushes + sub rsp, 0x20 -> 16n aligned
  asm.label('send_all');
  asm.push(Reg64.RBX);
  asm.push(Reg64.RSI);
  asm.push(Reg64.RDI);
  asm.subRspImm(0x20);
  asm.mov64(Reg64.RBX, Reg64.RCX);
  asm.mov64(Reg64.RSI, Reg64.RDX);
  asm.mov32(Reg64.RDI, Reg64.R8);
  asm.label('send_loop');
  asm.test32(Reg64.RDI, Reg64.RDI);
  asm.jcc('jle', 'send_ok');
  asm.mov64(Reg64.RCX, Reg64.RBX);
  asm.mov64(Reg64.RDX, Reg64.RSI);
  asm.mov32(Reg64.R8, Reg64.RDI);
  asm.xor32(Reg64.R9, Reg64.R9);
  asm.callIat(iat('send'));
  asm.cmp32Imm(Reg64.RAX, 0);
  asm.jcc('jle', 'send_err');
  asm.mov32(Reg64.RAX, Reg64.RAX); // zero-extend positive sent byte count
  asm.add64(Reg64.RSI, Reg64.RAX);
  asm.sub32(Reg64.RDI, Reg64.RAX);
  asm.jmp('send_loop');
  asm.label('send_ok');
  asm.movImm32(Reg64.RAX, 1);
  asm.addRspImm(0x20);
  asm.pop(Reg64.RDI);
  asm.pop(Reg64.RSI);
  asm.pop(Reg64.RBX);
  asm.ret();
  asm.label('send_err');
  asm.xor32(Reg64.RAX, Reg64.RAX);
  asm.addRspImm(0x20);
  asm.pop(Reg64.RDI);
  asm.pop(Reg64.RSI);
  asm.pop(Reg64.RBX);
  asm.ret();

  // --- str_eq(RCX=s1, RDX=s2) -> EAX=1 equal, 0 not equal ---
  asm.label('str_eq');
  asm.label('str_eq_loop');
  asm.movZeroExtByte(Reg64.RAX, Reg64.RCX, 0);
  asm.movZeroExtByte(Reg64.R8, Reg64.RDX, 0);
  asm.cmp32(Reg64.RAX, Reg64.R8);
  asm.jcc('jnz', 'str_eq_no');
  asm.test32(Reg64.RAX, Reg64.RAX);
  asm.jcc('jz', 'str_eq_yes');
  asm.inc64(Reg64.RCX);
  asm.inc64(Reg64.RDX);
  asm.jmp('str_eq_loop');
  asm.label('str_eq_yes');
  asm.movImm32(Reg64.RAX, 1);
  asm.ret();
  asm.label('str_eq_no');
  asm.xor32(Reg64.RAX, Reg64.RAX);
  asm.ret();

  const textMachineCode = asm.finalize(TEXT_RVA);
  if (textMachineCode.length > SECTION_ALIGN) {
    throw new Error(`.text code size (${textMachineCode.length}) exceeded single 4KB page budget`);
  }

  // ---------- 4. BUILD .RSRC ICON + MANIFEST & .RELOC ASLR SECTION ----------
  const effectiveIconPng = input.iconPngBytes && input.iconPngBytes.length >= 24 ? input.iconPngBytes : FALLBACK_1X1_PNG;
  const rsrcSection = buildIconAndManifestResourceSection(RSRC_RVA, effectiveIconPng, versionName);
  const RELOC_RVA = RSRC_RVA + alignUp(rsrcSection.size, SECTION_ALIGN);
  // Minimal valid Base Relocation block (PageRVA = TEXT_RVA, BlockSize = 8, 0 entries) for Win11 Mandatory ASLR
  const relocBytes = new Uint8Array(8);
  {
    const rdvReloc = new DataView(relocBytes.buffer);
    rdvReloc.setUint32(0, TEXT_RVA, true);
    rdvReloc.setUint32(4, 8, true);
  }

  // ---------- 5. ASSEMBLE PE32+ HEADERS & SECTIONS ----------
  const textRawLen = alignUp(textMachineCode.length, FILE_ALIGN);
  const rdataRawLen = alignUp(trimmedRdata.length, FILE_ALIGN);
  const dataRawLen = alignUp(DATA_VIRTUAL_SIZE, FILE_ALIGN);
  const rsrcRawLen = alignUp(rsrcSection.size, FILE_ALIGN);
  const relocRawLen = FILE_ALIGN;

  const HEADER_SIZE = 0x400;
  const textFileOff = HEADER_SIZE;
  const rdataFileOff = textFileOff + textRawLen;
  const dataFileOff = rdataFileOff + rdataRawLen;
  const rsrcFileOff = dataFileOff + dataRawLen;
  const relocFileOff = rsrcFileOff + rsrcRawLen;
  const peTotalSize = relocFileOff + relocRawLen;

  const peBuf = new Uint8Array(peTotalSize);
  const pdv = new DataView(peBuf.buffer);

  // DOS Header
  pdv.setUint16(0x00, 0x5a4d, true); // 'MZ'
  pdv.setUint16(0x02, 0x0090, true);
  pdv.setUint16(0x04, 0x0003, true);
  pdv.setUint16(0x08, 0x0004, true);
  pdv.setUint16(0x0c, 0xffff, true);
  pdv.setUint16(0x10, 0x00b8, true);
  pdv.setUint16(0x18, 0x0040, true);
  pdv.setUint32(0x3c, 0x0080, true); // e_lfanew

  // PE Signature
  pdv.setUint32(0x80, 0x00004550, true); // 'PE\0\0'

  // COFF File Header (20 bytes @ 0x84)
  pdv.setUint16(0x84, 0x8664, true); // IMAGE_FILE_MACHINE_AMD64
  pdv.setUint16(0x86, 5, true); // NumberOfSections (.text, .rdata, .data, .rsrc, .reloc)
  pdv.setUint32(0x88, Math.floor(Date.now() / 1000) >>> 0, true);
  pdv.setUint32(0x8c, 0, true);
  pdv.setUint32(0x90, 0, true);
  pdv.setUint16(0x94, 0x00f0, true); // SizeOfOptionalHeader (240 bytes)
  pdv.setUint16(0x96, 0x0022, true); // EXECUTABLE_IMAGE | LARGE_ADDRESS_AWARE

  // Optional Header PE32+ (240 bytes @ 0x98..0x188)
  const OPT = 0x98;
  const sizeOfImage = RELOC_RVA + SECTION_ALIGN;
  pdv.setUint16(OPT + 0, 0x020b, true); // PE32+
  pdv.setUint8(OPT + 2, 14); // MajorLinkerVersion
  pdv.setUint8(OPT + 3, 0);
  pdv.setUint32(OPT + 4, textRawLen, true); // SizeOfCode
  pdv.setUint32(OPT + 8, rdataRawLen + dataRawLen + rsrcRawLen + relocRawLen, true); // SizeOfInitializedData
  pdv.setUint32(OPT + 12, 0, true); // SizeOfUninitializedData
  pdv.setUint32(OPT + 16, TEXT_RVA, true); // AddressOfEntryPoint
  pdv.setUint32(OPT + 20, TEXT_RVA, true); // BaseOfCode
  pdv.setBigUint64(OPT + 24, 0x0000000140000000n, true); // ImageBase
  pdv.setUint32(OPT + 32, SECTION_ALIGN, true);
  pdv.setUint32(OPT + 36, FILE_ALIGN, true);
  pdv.setUint16(OPT + 40, 6, true); // MajorOSVersion (Vista/Win10/11)
  pdv.setUint16(OPT + 42, 0, true);
  pdv.setUint16(OPT + 44, 2, true); // MajorImageVersion
  pdv.setUint16(OPT + 46, 5, true); // MinorImageVersion
  pdv.setUint16(OPT + 48, 6, true); // MajorSubsystemVersion
  pdv.setUint16(OPT + 50, 0, true);
  pdv.setUint32(OPT + 52, 0, true); // Win32VersionValue
  pdv.setUint32(OPT + 56, sizeOfImage, true); // SizeOfImage
  pdv.setUint32(OPT + 60, HEADER_SIZE, true); // SizeOfHeaders
  pdv.setUint32(OPT + 64, 0, true); // CheckSum (computed below)
  pdv.setUint16(OPT + 68, 2, true); // Subsystem = IMAGE_SUBSYSTEM_WINDOWS_GUI
  // DYNAMIC_BASE (0x40) | HIGH_ENTROPY_VA (0x20) | NX_COMPAT (0x100) | TERMINAL_SERVER_AWARE (0x8000)
  pdv.setUint16(OPT + 70, 0x8160, true);
  pdv.setBigUint64(OPT + 72, 0x100000n, true); // SizeOfStackReserve
  pdv.setBigUint64(OPT + 80, 0x1000n, true); // SizeOfStackCommit
  pdv.setBigUint64(OPT + 88, 0x100000n, true); // SizeOfHeapReserve
  pdv.setBigUint64(OPT + 96, 0x1000n, true); // SizeOfHeapCommit
  pdv.setUint32(OPT + 104, 0, true); // LoaderFlags
  pdv.setUint32(OPT + 108, 16, true); // NumberOfRvaAndSizes

  // Data Directories (starting at OPT + 112 = 0x108)
  const DIR = OPT + 112;
  // [1] Import Table
  pdv.setUint32(DIR + 1 * 8 + 0, RDATA_RVA + IDT_OFF, true);
  pdv.setUint32(DIR + 1 * 8 + 4, (dllImports.length + 1) * 20, true);
  // [2] Resource Table
  pdv.setUint32(DIR + 2 * 8 + 0, RSRC_RVA, true);
  pdv.setUint32(DIR + 2 * 8 + 4, rsrcSection.size, true);
  // [5] Base Relocation Table (required for Win10/11 Mandatory ASLR)
  pdv.setUint32(DIR + 5 * 8 + 0, RELOC_RVA, true);
  pdv.setUint32(DIR + 5 * 8 + 4, relocBytes.length, true);
  // [12] IAT
  pdv.setUint32(DIR + 12 * 8 + 0, RDATA_RVA + IAT_OFF, true);
  pdv.setUint32(DIR + 12 * 8 + 4, iatTotalBytes, true);

  // Section Headers (@ 0x188, 40 bytes each)
  const writeSectionHeader = (
    idx: number,
    name: string,
    virtualSize: number,
    virtualAddr: number,
    rawSize: number,
    rawPtr: number,
    characteristics: number
  ) => {
    const off = 0x188 + idx * 40;
    for (let i = 0; i < Math.min(8, name.length); i++) {
      peBuf[off + i] = name.charCodeAt(i);
    }
    pdv.setUint32(off + 8, virtualSize, true);
    pdv.setUint32(off + 12, virtualAddr, true);
    pdv.setUint32(off + 16, rawSize, true);
    pdv.setUint32(off + 20, rawPtr, true);
    pdv.setUint32(off + 36, characteristics, true);
  };

  writeSectionHeader(0, '.text', textMachineCode.length, TEXT_RVA, textRawLen, textFileOff, 0x60000020);
  writeSectionHeader(1, '.rdata', rdataVirtualSize, RDATA_RVA, rdataRawLen, rdataFileOff, 0x40000040);
  writeSectionHeader(2, '.data', DATA_VIRTUAL_SIZE, DATA_RVA, dataRawLen, dataFileOff, 0xc0000040);
  writeSectionHeader(3, '.rsrc', rsrcSection.size, RSRC_RVA, rsrcRawLen, rsrcFileOff, 0x40000040);
  writeSectionHeader(4, '.reloc', relocBytes.length, RELOC_RVA, relocRawLen, relocFileOff, 0x42000040);

  // Copy section raw bytes
  peBuf.set(textMachineCode, textFileOff);
  peBuf.set(trimmedRdata, rdataFileOff);
  // .data stays zeroed on disk
  peBuf.set(rsrcSection.bytes, rsrcFileOff);
  peBuf.set(relocBytes, relocFileOff);

  // ---------- 6. PACK ASSETS INTO APPENDED IN-MEMORY BUNDLE OVERLAY ----------
  const overlayParts: Uint8Array[] = [];
  let overlayCursor = 0;
  const entries: Array<{
    pathOff: number;
    pathLen: number;
    hdrOff: number;
    hdrLen: number;
    dataOff: number;
    dataLen: number;
  }> = [];

  const appendAlignedOverlay = (bytes: Uint8Array): number => {
    const pad = (4 - (overlayCursor & 3)) & 3;
    if (pad > 0) {
      overlayParts.push(new Uint8Array(pad));
      overlayCursor += pad;
    }
    const fileOffset = peTotalSize + overlayCursor;
    overlayParts.push(bytes);
    overlayCursor += bytes.length;
    return fileOffset;
  };

  const bundleFiles = [...input.offlineFiles];
  if (!bundleFiles.some((f) => f.path.replace(/^\/+/, '').toLowerCase() === 'favicon.ico')) {
    bundleFiles.push({
      path: 'favicon.ico',
      data: wrapPngAsIco(effectiveIconPng),
    });
  }
  if (!bundleFiles.some((f) => f.path.replace(/^\/+/, '').toLowerCase() === 'ota-sw.js')) {
    bundleFiles.push({
      path: 'ota-sw.js',
      data: getOtaServiceWorkerBytes(),
    });
  }

  let bundledCount = 0;
  for (const file of bundleFiles) {
    const cleanRel = file.path.replace(/^\/+/, '');
    const httpPath = `/${cleanRel}`;
    let rawData = file.data;

    if (cleanRel.toLowerCase() === 'index.html') {
      rawData = preparePackagedIndexHtml(rawData, {
        platform: 'windows-exe',
        version: versionName,
        versionCode,
        buildId,
        packagedAt: new Date().toISOString(),
        updateOrigins,
      });
    }

    const mime = getMimeForAssetPath(cleanRel);
    let payload = rawData;
    let isGzipped = false;

    // Pre-compress text/js/wasm assets when smaller for rapid startup + compact .exe size
    const compressed = rawData.length >= 64 ? await gzipCompress(rawData) : null;
    if (compressed && compressed.length < rawData.length) {
      payload = compressed;
      isGzipped = true;
    }

    const headerStr =
      `HTTP/1.1 200 OK\r\n` +
      `Content-Type: ${mime}\r\n` +
      `Content-Length: ${payload.length}\r\n` +
      (isGzipped ? `Content-Encoding: gzip\r\n` : '') +
      `Cache-Control: no-store\r\n` +
      `Connection: close\r\n\r\n`;

    const pathBytes = encodeAsciiNull(httpPath);
    const hdrBytes = new TextEncoder().encode(headerStr);

    const pathOff = appendAlignedOverlay(pathBytes);
    const hdrOff = appendAlignedOverlay(hdrBytes);
    const dataOff = appendAlignedOverlay(payload);

    entries.push({
      pathOff,
      pathLen: pathBytes.length - 1,
      hdrOff,
      hdrLen: hdrBytes.length,
      dataOff,
      dataLen: payload.length,
    });
    bundledCount++;
  }

  // Write AssetEntry[] table (32 bytes each)
  const tableBytes = new Uint8Array(entries.length * 32);
  const tdv = new DataView(tableBytes.buffer);
  entries.forEach((e, idx) => {
    const off = idx * 32;
    tdv.setUint32(off + 0, e.pathOff, true);
    tdv.setUint32(off + 4, e.pathLen, true);
    tdv.setUint32(off + 8, e.hdrOff, true);
    tdv.setUint32(off + 12, e.hdrLen, true);
    tdv.setUint32(off + 16, e.dataOff, true);
    tdv.setUint32(off + 20, e.dataLen, true);
    tdv.setUint32(off + 24, 0, true);
    tdv.setUint32(off + 28, 0, true);
  });
  const assetTableFileOffset = appendAlignedOverlay(tableBytes);

  // Write 24-byte EOF trailer: "ARIA48W1" + uint64 assetTableFileOffset + uint32 assetCount + uint32 0
  const trailer = new Uint8Array(24);
  const trdv = new DataView(trailer.buffer);
  trdv.setBigUint64(0, 0x3157383441495241n, true);
  trdv.setBigUint64(8, BigInt(assetTableFileOffset), true);
  trdv.setUint32(16, entries.length, true);
  trdv.setUint32(20, 0, true);
  overlayParts.push(trailer);

  const exeBytes = concatAll([peBuf, ...overlayParts]);
  const checksum = computePeCheckSum(exeBytes, OPT + 64);
  new DataView(exeBytes.buffer).setUint32(OPT + 64, checksum, true);

  return {
    exeBytes,
    fileName: `Aria48Tracker-v${versionName}-win-x64-offline.exe`,
    bundledFilesCount: bundledCount,
  };
}
