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
 * The inverse of the UPC-E expansion: the 8-digit UPC-E form of a UPC-A number given as 12 digits, or as 13 with a
 * leading `0`. `null` when the number is invalid or has no UPC-E form.
 */
export function compressToUpcE(input: unknown): string | null {
  const canonical = normalizeBarcode(input);
  if (canonical?.length !== EAN13_LENGTH || !canonical.startsWith('0')) {
    return null;
  }
  const upcA = canonical.slice(1);
  const system = upcA[0]!;
  if (system !== '0' && system !== '1') return null;
  const [m1, m2, m3, m4, m5] = upcA.slice(1, 6);
  const [, , p3, p4, p5] = upcA.slice(6, 11);
  // One candidate per expansion pattern, in the order the GS1 zero suppression rules apply them. Only a candidate
  // that expands back to the same data digits is a UPC-E form of this number.
  const middles = [
    `${m1}${m2}${p3}${p4}${p5}${m3}`,
    `${m1}${m2}${m3}${p4}${p5}3`,
    `${m1}${m2}${m3}${m4}${p5}4`,
    `${m1}${m2}${m3}${m4}${m5}${p5}`,
  ];
  const data = upcA.slice(0, -1);
  const middle = middles.find(
    (candidate) => expandUpcE(`${system}${candidate}`) === data,
  );
  return middle === undefined ? null : `${system}${middle}${upcA.at(-1)}`;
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
