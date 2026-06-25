import fs from 'fs';
import path from 'path';

const fsp = fs.promises;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class JsonStateStore {
  constructor(filePath) {
    if (!filePath) throw new Error('JsonStateStore requires a state file path');

    this.filePath = path.resolve(String(filePath));
    this.data = {};
    this.dirty = false;
  }

  async load() {
    try {
      const raw = await fsp.readFile(this.filePath, 'utf8');
      const trimmed = raw.trim();

      if (!trimmed) {
        this.data = {};
        this.markDirty();
        return this.data;
      }

      const parsed = JSON.parse(trimmed);
      this.data = isPlainObject(parsed) ? parsed : {};
      this.dirty = false;
      return this.data;
    } catch (e) {
      if (e?.code === 'ENOENT') {
        this.data = {};
        this.markDirty();
        return this.data;
      }
      throw e;
    }
  }

  ns(parts) {
    const keys = Array.isArray(parts) ? parts : [parts];
    let cur = this.data;

    if (!isPlainObject(cur)) {
      this.data = {};
      cur = this.data;
      this.markDirty();
    }

    for (const rawKey of keys) {
      const key = String(rawKey);
      if (!isPlainObject(cur[key])) {
        cur[key] = {};
        this.markDirty();
      }
      cur = cur[key];
    }

    return cur;
  }

  markDirty() {
    this.dirty = true;
  }

  async save({ force = false } = {}) {
    if (!force && !this.dirty && fs.existsSync(this.filePath)) {
      return false;
    }

    await fsp.mkdir(path.dirname(this.filePath), { recursive: true });

    const tmpPath = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    const json = `${JSON.stringify(this.data ?? {}, null, 2)}\n`;

    await fsp.writeFile(tmpPath, json, 'utf8');
    await fsp.rename(tmpPath, this.filePath);

    this.dirty = false;
    return true;
  }
}

export default JsonStateStore;