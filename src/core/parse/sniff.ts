/** 文件魔数识别：ZIP（xlsx）与 OLE CFB（xls / 加密 OOXML 容器）。 */

export type ContainerKind = 'zip' | 'ole' | 'unknown';

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function matches(bytes: Uint8Array, magic: number[]): boolean {
  if (bytes.length < magic.length) return false;
  for (let i = 0; i < magic.length; i += 1) {
    if (bytes[i] !== magic[i]) return false;
  }
  return true;
}

export function sniffContainer(bytes: Uint8Array): ContainerKind {
  if (matches(bytes, ZIP_MAGIC)) return 'zip';
  if (matches(bytes, OLE_MAGIC)) return 'ole';
  return 'unknown';
}

export function isZipMagic(bytes: Uint8Array): boolean {
  return matches(bytes, ZIP_MAGIC);
}

export function isOleMagic(bytes: Uint8Array): boolean {
  return matches(bytes, OLE_MAGIC);
}
