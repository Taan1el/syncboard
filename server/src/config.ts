/** Settings read from the environment. A bad value stops the server at start with a message that names it. */
export interface ServerConfig {
  port: number;
  /** Number of reverse proxies in front of the server, or false for none. */
  trustProxy: number | false;
  /** Exact origins allowed to call the API from another site. Empty means CORS is off. */
  corsOrigins: string[];
  rateWindowMs: number;
  /** Requests per window and client for GET routes. */
  readLimit: number;
  /** Requests per window and client for routes that write. */
  writeLimit: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

type Env = Record<string, string | undefined>;

function whole(env: Env, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d{1,9}$/.test(raw) || Number(raw) < min || Number(raw) > max) {
    throw new ConfigError(`${key} must be a whole number from ${min} to ${max}`);
  }
  return Number(raw);
}

function origins(raw: string | undefined): string[] {
  if (!raw || raw.trim() === '') return [];
  return raw.split(',').map((entry) => {
    const value = entry.trim();
    let parsed: URL | undefined;
    try {
      parsed = new URL(value);
    } catch {
      parsed = undefined;
    }
    if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.origin !== value) {
      throw new ConfigError('SYNCBOARD_CORS_ORIGINS must be a comma separated list of origins such as https://app.example.com');
    }
    return value;
  });
}

export function loadConfig(env: Env = process.env): ServerConfig {
  const hops = whole(env, 'SYNCBOARD_TRUST_PROXY', 0, 0, 10);
  return {
    port: whole(env, 'PORT', 4000, 1, 65535),
    trustProxy: hops === 0 ? false : hops,
    corsOrigins: origins(env.SYNCBOARD_CORS_ORIGINS),
    rateWindowMs: whole(env, 'SYNCBOARD_RATE_WINDOW_SECONDS', 60, 1, 3600) * 1000,
    readLimit: whole(env, 'SYNCBOARD_RATE_READS', 600, 1, 1_000_000),
    writeLimit: whole(env, 'SYNCBOARD_RATE_WRITES', 60, 1, 1_000_000),
  };
}
