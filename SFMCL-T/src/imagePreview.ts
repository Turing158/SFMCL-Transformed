export const backgroundLimit = 2560;
export const iconLimit = 160;

// Read dimensions before asking the browser for pixels. In particular, a
// highly compressed PNG can be small on disk but very large when decoded.
export function imageSize(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47)
    return { width: view.getUint32(16), height: view.getUint32(20) };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return;
  let offset = 2;
  while (offset + 9 <= bytes.length && bytes[offset++] === 0xff) {
    const marker = bytes[offset++];
    if (marker === 0xff) {
      offset--;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) return;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker) &&
      length >= 7
    )
      return {
        width: view.getUint16(offset + 5),
        height: view.getUint16(offset + 3),
      };
    offset += length;
  }
}

export function previewSize(width: number, height: number, limit: number) {
  const scale = Math.min(1, limit / Math.max(width, height));
  return {
    resizeWidth: Math.max(1, Math.round(width * scale)),
    resizeHeight: Math.max(1, Math.round(height * scale)),
  };
}

// A fast scroll can mount a whole screen of large icons at once. Keep the
// temporary bitmap and canvas allocations bounded until encoding finishes.
const waiting: Array<() => void> = [];
let available = 2;

function decodeBytes(base64: string) {
  const data = atob(base64);
  const bytes = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
  return bytes;
}

export async function imagePreview(
  source: string,
  limit: number,
): Promise<string | Blob> {
  const header = /^data:(image\/(?:png|jpeg));base64,/i.exec(source);
  if (!header || !limit) return source;
  if (available) available--;
  else await new Promise<void>((resume) => waiting.push(resume));
  try {
    const base64 = source.slice(header[0].length);
    // PNG dimensions fit in the first 32 base64 characters. Most icons can
    // go straight to the image tag without materializing the remaining bytes.
    const png = header[1].toLowerCase() === "image/png";
    const bytes = decodeBytes(png ? base64.slice(0, 32) : base64);
    const size = imageSize(bytes);
    const resize = size && Math.max(size.width, size.height) > limit;
    if (!resize && source.length < 128 * 1024) return source;
    const blob = new Blob([png ? decodeBytes(base64) : bytes], {
      type: header[1],
    });
    if (!resize || !size || typeof createImageBitmap !== "function")
      return blob;
    const bitmap = await createImageBitmap(blob, {
      ...previewSize(size.width, size.height, limit),
      resizeQuality: "high",
    });
    const canvas = document.createElement("canvas");
    try {
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext("2d");
      if (!context) return blob;
      context.drawImage(bitmap, 0, 0);
      const preview = await new Promise<Blob | null>((done) =>
        canvas.toBlob(
          done,
          limit === iconLimit ? "image/png" : "image/webp",
          0.92,
        ),
      );
      return preview ?? blob;
    } finally {
      bitmap.close();
      canvas.width = canvas.height = 0;
    }
  } catch {
    // Older WebViews can still render the original through a normal image tag.
    return source;
  } finally {
    const resume = waiting.shift();
    if (resume) resume();
    else available++;
  }
}
