/** Trims and collapses every run of whitespace to one space. Case and accents are kept. */
export function displayName(name: string): string {
  return name.replace(/\s+/g, ' ').trim();
}

function upperFirst(word: string): string {
  const first = String.fromCodePoint(word.codePointAt(0) as number);
  const upper = first.toUpperCase();
  // Only a one-character upper case that lower-cases back keeps the length and the name key unchanged.
  const safe = [...upper].length === 1 && upper.toLowerCase() === first;
  return safe ? upper + word.slice(first.length) : word;
}

/**
 * Display name with the first letter of every space-separated word upper-cased; other characters are kept.
 * Never changes `nameKey`: a letter is only changed when its upper case lower-cases back to it.
 */
export function titleCaseName(name: string): string {
  return displayName(name)
    .split(' ')
    .map((word) => (word === '' ? word : upperFirst(word)))
    .join(' ');
}

/**
 * Whether typed text renames a stored name: it must differ from it as typed and once title-cased. Re-sending the
 * stored name (or its title-case form) is not a rename, whatever case the stored legacy name is in.
 */
export function isNameChange(storedName: string, typed: string): boolean {
  return typed !== storedName && titleCaseName(typed) !== storedName;
}

/** Normalized comparison key: Unicode NFC, trimmed, collapsed, lowercased. */
export function nameKey(name: string): string {
  return displayName(name.normalize('NFC')).toLowerCase();
}
