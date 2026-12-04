import { describe, expect, it } from 'vitest';
import { isValidBarcode, normalizeBarcode } from './barcode.js';
import { barcodeParamsSchema, putBarcodeBodySchema } from './schemas.js';

describe('normalizeBarcode', () => {
  it.each([
    ['4006381333931', '4006381333931'],
    ['036000291452', '0036000291452'],
    ['0036000291452', '0036000291452'],
    ['96385074', '96385074'],
    ['01234565', '01234565'],
  ])('accepts %s as %s', (input, canonical) => {
    expect(normalizeBarcode(input)).toBe(canonical);
  });

  it('treats UPC-A and its EAN-13 form as the same code', () => {
    expect(normalizeBarcode('036000291452')).toBe(
      normalizeBarcode('0036000291452'),
    );
  });

  it.each([
    ['length 7', '1234567'],
    ['length 11', '03600029145'],
    ['length 14', '40063813339310'],
    ['empty', ''],
    ['bad EAN-13 check', '4006381333932'],
    ['bad UPC-A check', '036000291453'],
    ['bad EAN-8 check, never UPC-E', '96385075'],
    ['8 digits failing both checks', '01234567'],
    ['non-digit', '4006381A33931'],
    ['non-ASCII digits', '٩٦٣٨٥٠٧٤'],
    ['leading space', ' 96385074'],
    ['trailing space', '96385074 '],
    ['dashes', '4006-3813-3393'],
    ['plus sign', '+96385074'],
  ])('rejects %s', (_reason, input) => {
    expect(normalizeBarcode(input)).toBeNull();
  });

  it.each([42, null, undefined, {}, ['96385074']])(
    'rejects the non-string %j',
    (input) => {
      expect(normalizeBarcode(input)).toBeNull();
    },
  );

  // These are valid UPC-E by the GS1 expansion but fail the EAN-8 check, one per expansion branch.
  it.each([
    ['last middle digit 0-2', '01234505'],
    ['last middle digit 3', '01234531'],
    ['last middle digit 4', '01234543'],
    ['number system 1', '11234538'],
  ])('accepts a UPC-E code with %s and keeps its 8 digits', (_branch, code) => {
    expect(normalizeBarcode(code)).toBe(code);
  });

  it.each([
    ['01234506', 'UPC-E with a wrong check digit'],
    ['01234532', 'UPC-E with a wrong check digit'],
    ['21234535', 'number system 2 is not UPC-E'],
  ])('rejects %s (%s)', (code) => {
    expect(normalizeBarcode(code)).toBeNull();
  });
});

describe('barcodeParamsSchema', () => {
  it('canonicalizes a UPC-A param to its EAN-13 form', () => {
    expect(barcodeParamsSchema.parse({ barcode: '036000291452' })).toEqual({
      barcode: '0036000291452',
    });
  });

  it('reports an invalid barcode at the barcode path', () => {
    const result = barcodeParamsSchema.safeParse({ barcode: '4006381333932' });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['barcode']);
  });

  it('rejects an unknown param key', () => {
    expect(
      barcodeParamsSchema.safeParse({ barcode: '96385074', extra: 'x' })
        .success,
    ).toBe(false);
  });
});

describe('putBarcodeBodySchema', () => {
  it('trims, collapses whitespace and keeps case', () => {
    expect(putBarcodeBodySchema.parse({ name: '  Tomato   Sauce ' })).toEqual({
      name: 'Tomato Sauce',
    });
  });

  it('accepts 200 characters and rejects 201', () => {
    expect(
      putBarcodeBodySchema.safeParse({ name: 'a'.repeat(200) }).success,
    ).toBe(true);
    expect(
      putBarcodeBodySchema.safeParse({ name: 'a'.repeat(201) }).success,
    ).toBe(false);
  });

  it.each([{}, { name: '   ' }, { name: 42 }, { name: 'Milk', extra: true }])(
    'rejects %j',
    (body) => {
      expect(putBarcodeBodySchema.safeParse(body).success).toBe(false);
    },
  );
});

describe('isValidBarcode', () => {
  it('is true for a valid code and false for an invalid one', () => {
    expect(isValidBarcode('96385074')).toBe(true);
    expect(isValidBarcode('96385075')).toBe(false);
  });
});
