import { reportServerReachable } from './connectivity';
import { InvalidResponseError } from './invalidResponse';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    /** Parsed JSON body of the failed response, when it had one. */
    public readonly body?: unknown,
  ) {
    super(`Request failed with status ${status}`);
    this.name = 'ApiError';
  }
}

async function readErrorBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

async function fetchFromServer(
  path: string,
  init: RequestInit,
): Promise<Response> {
  try {
    const response = await fetch(path, init);
    reportServerReachable(true);
    return response;
  } catch (error) {
    if (error instanceof TypeError) reportServerReachable(false);
    throw error;
  }
}

/**
 * Sends a same-origin JSON request; throws `ApiError` for any non-2xx response. A `FormData` body is sent as
 * multipart. Resolves `undefined` for a `204` only; any other 2xx that is empty or not JSON throws
 * `InvalidResponseError`, unless the caller ignores the body.
 */
export async function apiRequest<T>(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    ignoreBody?: boolean;
  } = {},
): Promise<T> {
  const hasBody = init.body !== undefined;
  const form = init.body instanceof FormData ? init.body : undefined;
  const response = await fetchFromServer(path, {
    method: init.method ?? 'GET',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      // The browser sets the multipart boundary itself.
      ...(hasBody && !form ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
    body: form ?? (hasBody ? JSON.stringify(init.body) : undefined),
  });
  if (!response.ok) {
    throw new ApiError(response.status, await readErrorBody(response));
  }
  if (init.ignoreBody || response.status === 204) return undefined as T;
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    // The parser's message quotes the body, so it is not kept.
    throw new InvalidResponseError();
  }
}

/** Fetches a same-origin binary resource; throws `ApiError` for any non-2xx response. */
export async function apiBytesRequest(
  path: string,
): Promise<{ data: ArrayBuffer; contentType: string }> {
  const response = await fetchFromServer(path, {
    method: 'GET',
    credentials: 'same-origin',
  });
  if (!response.ok) {
    throw new ApiError(response.status, await readErrorBody(response));
  }
  return {
    data: await response.arrayBuffer(),
    contentType: response.headers.get('Content-Type') ?? '',
  };
}
