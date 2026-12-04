import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../services/apiClient';
import { signInFailureFor } from './useSignIn';

describe('signInFailureFor', () => {
  it.each([
    [401, 'invalidCredentials'],
    [429, 'tooManyAttempts'],
    [400, 'generic'],
    [500, 'generic'],
    [503, 'generic'],
  ])('maps an API %i to %s', (status, expected) => {
    expect(signInFailureFor(new ApiError(status))).toBe(expected);
  });

  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['a non-error value', 'boom'],
    ['undefined', undefined],
    ['a malformed response body', new SyntaxError('Unexpected token <')],
  ])('treats %s as generic', (_label, error) => {
    expect(signInFailureFor(error)).toBe('generic');
  });

  it('treats a network failure as offline', () => {
    expect(signInFailureFor(new TypeError('Failed to fetch'))).toBe('offline');
  });

  it('treats any failure while the browser reports offline as offline', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

    expect(signInFailureFor(new ApiError(503))).toBe('offline');
  });

  it.each([
    [401, 'invalidCredentials'],
    [429, 'tooManyAttempts'],
  ])(
    'keeps %i mapped to %s even when the browser reports offline',
    (status, expected) => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);

      expect(signInFailureFor(new ApiError(status))).toBe(expected);
    },
  );
});
