import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { resolve, join, relative, dirname, basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';

const MAX_BYTES = 10 * 1024 * 1024;
const LOCK_TIMEOUT_MS = 10_000;
const CLAIM = /^([1-9][0-9]*)-([0-9a-f-]{36})$/;
type Snapshot<T> = { revision: number; data: T };

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException)?.code;
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return code(error) !== 'ESRCH'; }
}

/** Local-filesystem JSON persistence. All participants must use this store's lock protocol. */
export class JsonStore<T> {
  private readonly directory: string;

  constructor(dataDir: string, private readonly validate: (value: unknown) => T,
    private readonly initial: () => T, private readonly previousDirectory?: string) {
    this.directory = resolve(dataDir);
    if (previousDirectory && !relative(this.directory, previousDirectory)) throw new Error('Distinct state directories required');
  }

  async read(): Promise<Snapshot<T>> {
    return this.locked(() => this.load());
  }

  async transact(expectedRevision: number | undefined, fn: (data: T) => T | Promise<T>): Promise<Snapshot<T>> {
    if (expectedRevision !== undefined && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
      throw new Error('Invalid expected revision');
    }
    return this.locked(async () => {
      const current = await this.load();
      if (expectedRevision !== undefined && current.revision !== expectedRevision) {
        throw new Error('Revision conflict');
      }
      if (current.revision === Number.MAX_SAFE_INTEGER) throw new Error('Revision exhausted');
      const next = { revision: current.revision + 1, data: this.validate(await fn(current.data)) };
      await this.save(next);
      return next;
    });
  }

  private async prepare(): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true });
    for (const path of [this.directory, join(this.directory, '.locks')]) {
      await fs.mkdir(path, { recursive: true });
      const stat = await fs.lstat(path);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe store directory');
    }
  }

  private async boundedRead(path: string): Promise<string> {
    const stat = await fs.lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw new Error('Invalid store file');
    const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const result = await handle.read(buffer, size, buffer.length - size, null);
        if (!result.bytesRead) break;
        size += result.bytesRead;
      }
      if (size > MAX_BYTES) throw new Error('Store size limit exceeded');
      return buffer.subarray(0, size).toString('utf8');
    } finally { await handle.close(); }
  }

  private digest(snapshot: Snapshot<unknown>): string {
    return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  }

  private async load(): Promise<Snapshot<T>> {
    let raw: string;
    try { raw = await this.boundedRead(join(this.directory, 'state.json')); }
    catch (error) {
      if (code(error) !== 'ENOENT') throw error;
      const snapshot = await this.previousSnapshot() ?? { revision: 0, data: this.validate(this.initial()) };
      await this.save(snapshot);
      return snapshot;
    }
    return this.decode(raw);
  }

  /** Seed once under the new ledger's lock. The older store publishes immutable snapshots by rename. */
  private async previousSnapshot(): Promise<Snapshot<T> | undefined> {
    if (!this.previousDirectory) return;
    try {
      const directory = await fs.lstat(this.previousDirectory);
      const physicalParent = await fs.realpath(dirname(this.previousDirectory));
      if (!directory.isDirectory() || directory.isSymbolicLink() ||
          relative(join(physicalParent,basename(this.previousDirectory)), await fs.realpath(this.previousDirectory))) {
        throw new Error('Unsafe previous store directory');
      }
      return this.decode(await this.boundedRead(join(this.previousDirectory, 'state.json')));
    } catch (error) {
      if (code(error) !== 'ENOENT') throw error;
    }
  }

  private decode(raw: string): Snapshot<T> {
    try {
      const value: unknown = JSON.parse(raw);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      const envelope = value as Record<string, unknown>;
      if (Object.keys(envelope).sort().join(',') !== 'data,digest,format,revision' || envelope.format !== 1 ||
        !Number.isSafeInteger(envelope.revision) || (envelope.revision as number) < 0 ||
        typeof envelope.digest !== 'string' || !/^[0-9a-f]{64}$/.test(envelope.digest)) throw new Error();
      const snapshot = { revision: envelope.revision as number, data: envelope.data };
      if (!timingSafeEqual(Buffer.from(envelope.digest, 'hex'), Buffer.from(this.digest(snapshot), 'hex'))) throw new Error();
      return { revision: snapshot.revision, data: this.validate(snapshot.data) };
    } catch { throw new Error('Store corruption or invalid data'); }
  }

  private async save(snapshot: Snapshot<T>): Promise<void> {
    const payload = JSON.stringify({ format: 1, ...snapshot, digest: this.digest(snapshot) });
    if (Buffer.byteLength(payload) > MAX_BYTES) throw new Error('Store size limit exceeded');
    // Reject lossy JSON conversion (undefined, NaN, Dates, custom prototypes, etc.).
    const parsed = JSON.parse(payload) as { data: unknown };
    if (!Object.hasOwn(parsed, 'data') || !isDeepStrictEqual(parsed.data, snapshot.data)) {
      throw new Error('Store data must be JSON serializable');
    }
    this.validate(parsed.data);
    const temporary = join(this.directory, `.state-${process.pid}-${randomUUID()}.tmp`);
    try {
      const handle = await fs.open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(payload, 'utf8');
        await handle.sync();
      } finally { await handle.close(); }
      await fs.rename(temporary, join(this.directory, 'state.json'));
      // Directory fsync makes rename durable where supported; Windows does not support it.
      let directoryHandle;
      try { directoryHandle = await fs.open(this.directory, 'r'); await directoryHandle.sync(); }
      catch (error) { if (!['EPERM', 'EINVAL', 'EISDIR', 'ENOTSUP', 'EACCES'].includes(code(error) ?? '')) throw error; }
      finally { await directoryHandle?.close(); }
    } finally { await fs.unlink(temporary).catch(error => { if (code(error) !== 'ENOENT') throw error; }); }
  }

  private async locked<R>(fn: () => Promise<R>): Promise<R> {
    await this.prepare();
    const root = join(this.directory, '.locks');
    const id = `${process.pid}-${randomUUID()}`;
    const mine = join(root, id);
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    await fs.mkdir(mine, { mode: 0o700 });
    try {
      // Lamport's bakery protocol: directory existence announces "choosing"; an
      // atomically published ticket ends that phase. A unique nonce path is never reused.
      let ticket = 1;
      for (const entry of await this.claims(root)) {
        if (entry.id === id) continue;
        const other = await this.ticket(entry.path);
        if (other !== undefined) ticket = Math.max(ticket, other + 1);
      }
      if (!Number.isSafeInteger(ticket)) throw new Error('Lock ticket exhausted');
      await fs.writeFile(join(mine, 'ticket.tmp'), String(ticket), { flag: 'wx', mode: 0o600 });
      await fs.rename(join(mine, 'ticket.tmp'), join(mine, 'ticket'));
      for (;;) {
        let blocked = false;
        for (const entry of await this.claims(root)) {
          if (entry.id === id) continue;
          const other = await this.ticket(entry.path);
          if (other === undefined || other < ticket || (other === ticket && entry.id < id)) { blocked = true; break; }
        }
        if (!blocked) break;
        if (Date.now() >= deadline) throw new Error('Store lock timeout');
        await delay(15 + Math.floor(Math.random() * 15));
      }
      await this.cleanAbandonedWrites();
      return await fn();
    } finally {
      // Only remove this invocation's nonce, never a shared name or a live owner's claim.
      await fs.rm(mine, { recursive: true, force: true });
    }
  }

  private async cleanAbandonedWrites(): Promise<void> {
    for (const name of await fs.readdir(this.directory)) {
      const match = /^\.state-([1-9][0-9]*)-[0-9a-f-]{36}\.tmp$/.exec(name);
      if (!match || alive(Number(match[1]))) continue;
      const path = join(this.directory, name);
      const stat = await fs.lstat(path);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Invalid abandoned store file');
      await fs.unlink(path);
    }
  }

  private async claims(root: string): Promise<Array<{ id: string; path: string }>> {
    const result: Array<{ id: string; path: string }> = [];
    for (const id of await fs.readdir(root)) {
      const match = CLAIM.exec(id);
      if (!match) throw new Error('Invalid store lock');
      const path = join(root, id);
      let stat;
      try { stat = await fs.lstat(path); } catch (error) { if (code(error) === 'ENOENT') continue; throw error; }
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Invalid store lock');
      if (!alive(Number(match[1]))) { await fs.rm(path, { recursive: true, force: true }); continue; }
      result.push({ id, path });
    }
    return result;
  }

  private async ticket(path: string): Promise<number | undefined> {
    const ticketPath = join(path, 'ticket');
    for (let attempt=0;;attempt++) {
      try {
        const stat = await fs.lstat(ticketPath);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16) throw new Error('Invalid store lock ticket');
        const value = await fs.readFile(ticketPath, 'utf8');
        if (!/^[1-9][0-9]{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid store lock ticket');
        return Number(value);
      } catch (error) {
        if (code(error) === 'ENOENT') return undefined;
        // Windows may report delete-pending tickets as EPERM. Retry; never treat an
        // inaccessible live ticket as zero when choosing our Lamport ticket.
        if (process.platform!=='win32' || !['EPERM','EACCES'].includes(code(error)??'') || attempt>=4) throw error;
        await delay(15*(attempt+1));
      }
    }
  }
}
