export class RequestBodyTooLarge extends Error {}

export async function readRequestBytes(req: Request, maxBytes = 64 * 1024): Promise<Uint8Array> {
  const length = Number(req.headers.get('content-length'));
  if (Number.isFinite(length) && length > maxBytes) throw new RequestBodyTooLarge('Request body is too large');
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new RequestBodyTooLarge('Request body is too large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function readRequestText(req: Request, maxBytes = 64 * 1024): Promise<string> {
  return new TextDecoder().decode(await readRequestBytes(req, maxBytes));
}

export async function readJsonRequest(req: Request, maxBytes = 64 * 1024): Promise<unknown | null> {
  const text = await readRequestText(req, maxBytes);
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

export async function readFormRequest(req: Request, maxBytes = 64 * 1024): Promise<Record<string, string> | null> {
  const bytes = await readRequestBytes(req, maxBytes);
  if (!bytes.byteLength) return null;
  if (req.headers.get('content-type')?.includes('multipart/form-data')) {
    const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const form = await new Request(req.url, { method: 'POST', headers: req.headers, body }).formData();
    return Object.fromEntries([...form.entries()].filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  }
  return Object.fromEntries(new URLSearchParams(new TextDecoder().decode(bytes)));
}
