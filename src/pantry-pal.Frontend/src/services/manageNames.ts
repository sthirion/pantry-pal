import { displayName, nameKey } from '@pantry-pal/shared';
import type { Suggestion } from '@pantry-pal/shared';
import { SUGGESTIONS_SERVER_LIMIT } from './suggestions';

/** A name the Manage items page lists, with the keys the page needs to find and order it. */
export interface ManagedName extends Suggestion {
  /** Accent-sensitive identity (the stored `nameKey`); one row per identity. */
  readonly identity: string;
  /** Accent-, case- and spacing-insensitive form that search compares against; never stored. */
  readonly search: string;
}

const MARKS = /\p{M}+/gu;

/** Key for substring search: collapsed spacing, accents removed, lowercase. */
export function searchKey(text: string): string {
  return displayName(text).normalize('NFD').replace(MARKS, '').toLowerCase();
}

const baseCollator = new Intl.Collator(undefined, { sensitivity: 'base' });
const exactCollator = new Intl.Collator(undefined, { sensitivity: 'variant' });

/** Name order that ignores case and accents, then tells names that differ only by them apart. */
export function compareNames(a: string, b: string): number {
  return baseCollator.compare(a, b) || exactCollator.compare(a, b);
}

/** Adds the identity and search keys and sorts by name. */
export function prepareNames(names: readonly Suggestion[]): ManagedName[] {
  return names
    .map((entry) => ({
      ...entry,
      identity: nameKey(entry.name),
      search: searchKey(entry.name),
    }))
    .sort((a, b) => compareNames(a.name, b.name));
}

/** Names containing the term as a substring, ignoring case and accents; a blank term keeps every name. */
export function filterNames(
  names: readonly ManagedName[],
  term: string,
): readonly ManagedName[] {
  const wanted = searchKey(term);
  return wanted === '' ? names : names.filter((n) => n.search.includes(wanted));
}

/** True when the server response was full, so older saved names may exist that it left out. */
export function mayBeCapped(cachedCount: number): boolean {
  return cachedCount >= SUGGESTIONS_SERVER_LIMIT;
}

/** Formats a last-used timestamp as a date without a time; `null` when the timestamp is not a valid date. */
export function createLastUsedFormatter(
  locale?: string,
  timeZone?: string,
): (isoTimestamp: string) => string | null {
  const format = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeZone,
  });
  return (isoTimestamp) => {
    const time = Date.parse(isoTimestamp);
    return Number.isNaN(time) ? null : format.format(time);
  };
}

/** Where the last attempt to refresh saved names from the server stands. */
export type RefreshStatus =
  | 'pending'
  | 'succeeded'
  | 'failed'
  | 'unauthorized'
  | 'forbidden';

export interface ManageInputs {
  /** False until the first read of the local store finishes. */
  readonly localLoaded: boolean;
  readonly localFailed: boolean;
  readonly nameCount: number;
  /** How many names came from the cached server response. */
  readonly cachedCount: number;
  readonly online: boolean;
  readonly refresh: RefreshStatus;
  /** True while a refresh request is in flight. */
  readonly refreshing: boolean;
}

export type ManageNotice = 'offline' | 'offlineNoCache' | 'stale';

export type ManageView =
  | { readonly kind: 'loading' }
  | { readonly kind: 'localError' }
  | { readonly kind: 'unauthorized' }
  | { readonly kind: 'forbidden' }
  /** A refresh succeeded and neither saved nor local names exist. */
  | { readonly kind: 'empty' }
  /** No names, and nothing proves the household has none. */
  | { readonly kind: 'unproven'; readonly reason: 'offline' | 'failed' }
  | { readonly kind: 'names'; readonly notice: ManageNotice | null };

/** Chooses what the page shows; only a successful refresh with no names proves the household is empty. */
export function deriveManageView(input: ManageInputs): ManageView {
  if (input.refresh === 'unauthorized') return { kind: 'unauthorized' };
  if (input.refresh === 'forbidden') return { kind: 'forbidden' };
  if (input.localFailed) return { kind: 'localError' };
  if (!input.localLoaded) return { kind: 'loading' };
  if (input.nameCount === 0) {
    if (input.refresh === 'succeeded') return { kind: 'empty' };
    if (!input.online) return { kind: 'unproven', reason: 'offline' };
    if (input.refreshing || input.refresh === 'pending') {
      return { kind: 'loading' };
    }
    return { kind: 'unproven', reason: 'failed' };
  }
  if (!input.online) {
    return {
      kind: 'names',
      notice: input.cachedCount === 0 ? 'offlineNoCache' : 'offline',
    };
  }
  return {
    kind: 'names',
    notice: input.refresh === 'failed' ? 'stale' : null,
  };
}
