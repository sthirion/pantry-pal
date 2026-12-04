const DIGITS_ONLY = /^[0-9]+$/;
const EAN13_LENGTH = 13;
const UPC_A_LENGTH = 12;
const EIGHT_DIGIT_LENGTH = 8;

/** GS1 check digit of the data digits (all but the last): weight 3 for the rightmost, then 1, 3, 1... */
function checkDigit(data: string): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 1) {
    const fromRight = data.length - 1 - i;
    sum += Number(data[i]) * (fromRight % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

function hasValidCheckDigit(code: string): boolean {
  return checkDigit(code.slice(0, -1)) === Number(code.at(-1));
}

/** Expands the 6 middle digits of a UPC-E code (number system `0` or `1`) to the 11 data digits of UPC-A. */
function expandUpcE(code: string): string {
  const system = code[0]!;
  const [d1, d2, d3, d4, d5, d6] = code.slice(1, 7);
  const last = Number(d6);
  if (last <= 2) return `${system}${d1}${d2}${d6}0000${d3}${d4}${d5}`;
  if (last === 3) return `${system}${d1}${d2}${d3}00000${d4}${d5}`;
  if (last === 4) return `${system}${d1}${d2}${d3}${d4}00000${d5}`;
  return `${system}${d1}${d2}${d3}${d4}${d5}0000${d6}`;
}

function isValidUpcE(code: string): boolean {
  if (code[0] !== '0' && code[0] !== '1') return false;
  return checkDigit(expandUpcE(code)) === Number(code[7]);
}

/**
 * Validates an EAN-13, EAN-8, UPC-A or UPC-E barcode and returns its canonical form, or `null` when it is
 * invalid. EAN-13 and UPC-A are 13 digits (UPC-A gets a leading `0`); EAN-8 and UPC-E stay 8 digits as given.
 * Only ASCII digits are accepted: nothing is trimmed.
 */
export function normalizeBarcode(input: unknown): string | null {
  if (typeof input !== 'string' || !DIGITS_ONLY.test(input)) return null;
  switch (input.length) {
    case EAN13_LENGTH:
      return hasValidCheckDigit(input) ? input : null;
    case UPC_A_LENGTH:
      return hasValidCheckDigit(input) ? `0${input}` : null;
    case EIGHT_DIGIT_LENGTH:
      return hasValidCheckDigit(input) || isValidUpcE(input) ? input : null;
    default:
      return null;
  }
}

export function isValidBarcode(input: unknown): boolean {
  return normalizeBarcode(input) !== null;
}
