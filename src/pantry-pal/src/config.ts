import { createECDH, createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** One VAPID key pair; `id` is the stable `applicationServerKeyId` browsers store with their subscription. */
export interface VapidKeyPair {
  id: string;
  publicKey: string;
  privateKey: string;
}

export interface VapidConfig {
  /** `mailto:` or `https:` contact the push services may use. */
  subject: string;
  active: VapidKeyPair;
  /** The retired pair kept during a key rotation overlap. */
  previous?: VapidKeyPair;
}

export interface Config {
  port: number;
  host: string;
  dbPath: string;
  staticDir: string | undefined;
  publicOrigin: string;
  /** Better Auth signing secret; required in production. */
  authSecret: string;
  /** Better Auth base URL; defaults to publicOrigin. */
  authUrl: string;
  isProduction: boolean;
  /** Web Push credentials; absent until `VAPID_*` is configured, which leaves push notifications off. */
  vapid?: VapidConfig;
}

const DEFAULT_PORT = 3100;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PUBLIC_ORIGIN = 'http://localhost:3100';
const DEV_AUTH_SECRET = 'dev-only-better-auth-secret-not-for-production';
const MIN_SECRET_LENGTH = 32;

/** API package root (parent of `src/` or `dist/`), independent of the working directory. */
export const apiRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

function parsePort(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_PORT;
  const port = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `Invalid PORT "${raw}": must be an integer from 1 to 65535.`,
    );
  }
  return port;
}

function parseOrigin(name: string, value: string): string {
  const invalid = new Error(
    `Invalid ${name} "${value}": must be an http(s) origin without a path.`,
  );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid;
  }
  const isOriginOnly =
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === '' &&
    url.username === '' &&
    url.password === '';
  if (!isOriginOnly) throw invalid;
  return url.origin;
}

function parseAuthSecret(
  raw: string | undefined,
  isProduction: boolean,
): string {
  if (!raw) {
    if (isProduction) {
      throw new Error('BETTER_AUTH_SECRET is required in production.');
    }
    return DEV_AUTH_SECRET;
  }
  if (isProduction && raw.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `BETTER_AUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters in production.`,
    );
  }
  return raw;
}

const VAPID_PUBLIC_KEY_BYTES = 65;
const VAPID_PRIVATE_KEY_BYTES = 32;
const VAPID_KEY_ID_LENGTH = 16;

function decodeBase64Url(raw: string): Buffer | undefined {
  return /^[A-Za-z0-9_-]+$/.test(raw)
    ? Buffer.from(raw, 'base64url')
    : undefined;
}

/** Validates a pair without echoing either key in the error. */
function parseVapidPair(
  publicName: string,
  publicKey: string,
  privateName: string,
  privateKey: string,
): VapidKeyPair {
  const publicBytes = decodeBase64Url(publicKey);
  if (publicBytes?.length !== VAPID_PUBLIC_KEY_BYTES) {
    throw new Error(
      `Invalid ${publicName}: must be a base64url-encoded 65-byte P-256 public key.`,
    );
  }
  const privateBytes = decodeBase64Url(privateKey);
  if (privateBytes?.length !== VAPID_PRIVATE_KEY_BYTES) {
    throw new Error(
      `Invalid ${privateName}: must be a base64url-encoded 32-byte P-256 private key.`,
    );
  }
  const ecdh = createECDH('prime256v1');
  try {
    ecdh.setPrivateKey(privateBytes);
  } catch {
    throw new Error(`Invalid ${privateName}: not a valid P-256 private key.`);
  }
  if (!ecdh.getPublicKey().equals(publicBytes)) {
    throw new Error(`${privateName} does not match ${publicName}.`);
  }
  return {
    id: createHash('sha256')
      .update(publicKey)
      .digest('base64url')
      .slice(0, VAPID_KEY_ID_LENGTH),
    publicKey,
    privateKey,
  };
}

function parseVapidSubject(raw: string): string {
  const valid =
    /^mailto:[^\s@]+@[^\s@]+$/.test(raw) ||
    (URL.canParse(raw) && new URL(raw).protocol === 'https:');
  if (!valid) {
    throw new Error('Invalid VAPID_SUBJECT: must be a mailto: or https: URL.');
  }
  return raw;
}

/** Push is off when no `VAPID_*` is set; a partial or invalid setup fails startup instead of silently disabling it. */
function parseVapid(env: NodeJS.ProcessEnv): VapidConfig | undefined {
  const subject = env.VAPID_SUBJECT;
  const publicKey = env.VAPID_PUBLIC_KEY;
  const privateKey = env.VAPID_PRIVATE_KEY;
  const previousPublic = env.VAPID_PREVIOUS_PUBLIC_KEY;
  const previousPrivate = env.VAPID_PREVIOUS_PRIVATE_KEY;
  if (!subject && !publicKey && !privateKey) {
    if (previousPublic || previousPrivate) {
      throw new Error(
        'VAPID_PREVIOUS_* requires VAPID_SUBJECT, VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.',
      );
    }
    return undefined;
  }
  if (!subject || !publicKey || !privateKey) {
    throw new Error(
      'VAPID_SUBJECT, VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together.',
    );
  }
  if (Boolean(previousPublic) !== Boolean(previousPrivate)) {
    throw new Error(
      'VAPID_PREVIOUS_PUBLIC_KEY and VAPID_PREVIOUS_PRIVATE_KEY must be set together.',
    );
  }
  const active = parseVapidPair(
    'VAPID_PUBLIC_KEY',
    publicKey,
    'VAPID_PRIVATE_KEY',
    privateKey,
  );
  const previous =
    previousPublic && previousPrivate
      ? parseVapidPair(
          'VAPID_PREVIOUS_PUBLIC_KEY',
          previousPublic,
          'VAPID_PREVIOUS_PRIVATE_KEY',
          previousPrivate,
        )
      : undefined;
  if (previous?.id === active.id) {
    throw new Error(
      'VAPID_PREVIOUS_PUBLIC_KEY must differ from VAPID_PUBLIC_KEY.',
    );
  }
  return {
    subject: parseVapidSubject(subject),
    active,
    ...(previous && { previous }),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const isProduction = env.NODE_ENV === 'production';
  if (isProduction && env.HOST !== undefined && env.HOST !== DEFAULT_HOST) {
    throw new Error(
      `Invalid HOST "${env.HOST}": production must bind ${DEFAULT_HOST}.`,
    );
  }
  const publicOrigin = parseOrigin(
    'PUBLIC_ORIGIN',
    env.PUBLIC_ORIGIN ?? DEFAULT_PUBLIC_ORIGIN,
  );
  const authUrl = env.BETTER_AUTH_URL
    ? parseOrigin('BETTER_AUTH_URL', env.BETTER_AUTH_URL)
    : publicOrigin;
  if (authUrl !== publicOrigin) {
    throw new Error(
      'BETTER_AUTH_URL must match PUBLIC_ORIGIN (they name the same site).',
    );
  }
  return {
    port: parsePort(env.PORT),
    host: isProduction ? DEFAULT_HOST : env.HOST || DEFAULT_HOST,
    dbPath: env.DB_PATH
      ? path.resolve(env.DB_PATH)
      : path.join(apiRoot, 'data', 'pantry.db'),
    staticDir: env.STATIC_DIR ? env.STATIC_DIR : undefined,
    publicOrigin,
    authSecret: parseAuthSecret(env.BETTER_AUTH_SECRET, isProduction),
    authUrl,
    isProduction,
    vapid: parseVapid(env),
  };
}
