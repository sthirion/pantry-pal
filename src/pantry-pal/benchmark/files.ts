import fs from 'node:fs';
import path from 'node:path';

const SQLITE_SUFFIXES = ['', '-wal', '-shm'];
const REMOVE_OPTIONS = {
  recursive: true,
  force: true,
  maxRetries: 10,
  retryDelay: 100,
} as const;

export function removeDirectory(directory: string): void {
  fs.rmSync(directory, REMOVE_OPTIONS);
}

/** Copies the database with its `-wal` and `-shm` files. Call only while no process has it open. */
export function snapshotDatabase(dbPath: string, snapshotDir: string): void {
  if (!fs.existsSync(dbPath)) throw new Error('No database to snapshot.');
  removeDirectory(snapshotDir);
  fs.mkdirSync(snapshotDir, { recursive: true });
  for (const suffix of SQLITE_SUFFIXES) {
    if (fs.existsSync(dbPath + suffix)) {
      fs.copyFileSync(
        dbPath + suffix,
        path.join(snapshotDir, path.basename(dbPath) + suffix),
      );
    }
  }
}

/** Puts the three files back exactly as they were, removing any that did not exist then. */
export function restoreDatabase(snapshotDir: string, dbPath: string): void {
  const saved = path.join(snapshotDir, path.basename(dbPath));
  if (!fs.existsSync(saved)) throw new Error('Snapshot cannot be restored.');
  for (const suffix of SQLITE_SUFFIXES) {
    fs.rmSync(dbPath + suffix, REMOVE_OPTIONS);
    if (fs.existsSync(saved + suffix)) {
      fs.copyFileSync(saved + suffix, dbPath + suffix);
    }
  }
}

/** Whole-directory snapshot, for a browser profile. Call only while the browser is closed. */
export function snapshotDirectory(source: string, snapshotDir: string): void {
  if (!fs.existsSync(source)) throw new Error('No directory to snapshot.');
  removeDirectory(snapshotDir);
  fs.cpSync(source, snapshotDir, { recursive: true });
}

export function restoreDirectory(snapshotDir: string, target: string): void {
  if (!fs.existsSync(snapshotDir)) {
    throw new Error('Snapshot cannot be restored.');
  }
  removeDirectory(target);
  fs.cpSync(snapshotDir, target, { recursive: true });
}
