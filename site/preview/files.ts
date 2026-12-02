export function pathKey(...parts: string[]) {
  const segments: string[] = [];
  for (const segment of parts.join('/').split('/')) {
    if (segment === '..') segments.pop();
    else if (segment && segment !== '.') segments.push(segment);
  }
  return segments.join('/');
}

type Entry = { blob: Blob | null; date: string };

export class DemoFiles {
  private entries = new Map<string, Entry>([['', { blob: null, date: new Date().toISOString() }]]);

  write(path: string, blob: Blob | null, exclusive = false) {
    const key = pathKey(path);
    if (!key || (exclusive && this.entries.has(key))) throw Error('EEXIST');
    const parts = key.split('/');
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      const entry = this.entries.get(dir);
      if (!entry) this.entries.set(dir, { blob: null, date: new Date().toISOString() });
      else if (entry.blob) throw Error('ENOTDIR');
    }
    const previous = this.entries.get(key);
    if (previous && (previous.blob === null) !== (blob === null)) throw Error('EISDIR');
    this.entries.set(key, { blob, date: new Date().toISOString() });
  }

  file(path: string): Blob {
    const entry = this.entries.get(pathKey(path));
    if (!entry) throw Error('ENOENT');
    if (!entry.blob) throw Error('EISDIR');
    return entry.blob;
  }

  list(path: string) {
    const dir = pathKey(path);
    if (!this.entries.has(dir)) throw Error('ENOENT');
    if (this.entries.get(dir)!.blob) throw Error('ENOTDIR');
    const prefix = dir ? dir + '/' : '';
    return Array.from(this.entries)
      .flatMap(([key, entry]) => {
        const name = key.slice(prefix.length);
        if (!key.startsWith(prefix) || !name || name.includes('/')) return [];
        return [
          { name, type: entry.blob ? 'file' : 'dir', size: entry.blob?.size ?? 0, modTime: entry.date },
        ];
      })
      .sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  }

  remove(path: string) {
    const key = pathKey(path);
    if (!key || !this.entries.has(key)) throw Error('ENOENT');
    for (const item of this.entries.keys())
      if (item === key || item.startsWith(key + '/')) this.entries.delete(item);
  }

  copy(from: string, to: string, move = false) {
    const src = pathKey(from),
      dst = pathKey(to);
    if (!src || !this.entries.has(src)) throw Error('ENOENT');
    if (!dst || dst.startsWith(src + '/') || this.entries.has(dst)) throw Error('EEXIST');
    for (const [key, entry] of Array.from(this.entries)) {
      if (key === src || key.startsWith(src + '/')) this.write(dst + key.slice(src.length), entry.blob);
    }
    if (move) this.remove(src);
  }
}

export async function encodeBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function decodeBlob(data: string) {
  return new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))]);
}
