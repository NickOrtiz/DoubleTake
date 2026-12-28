import { createHash } from "node:crypto";
import { PNG } from "pngjs";
import type { Image } from "../core/align.ts";

export function decode(png: Buffer): Image {
  const { width, height, data } = PNG.sync.read(png);
  return { width, height, data: new Uint32Array(new Uint8Array(data).buffer) };
}
export function encode(img: Image): Buffer {
  const png = new PNG({ width: img.width, height: img.height });
  png.data = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  return PNG.sync.write(png);
}
export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
