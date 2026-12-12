// In-process replacement for src/database/redis.ts: it opens no connection, so the suite never contacts a Redis.

// ───── STORE ──────────────────────────────

type TStoredValue = { value: string; expiresAt: number | null };

// What the idempotency middleware writes when it claims a key: its sentinel value, and its TTL in seconds.
const CLAIM_SENTINEL = 'PENDING';
const CLAIM_TTL_SECONDS = 86_400;

const store = new Map<string, TStoredValue>();

// ───── SWITCHES ──────────────────────────────

// A live binding, as in src/database/redis.ts: every importer reads the current value each time.
export let isRedisConnected = true;

let isAvailable = true;

// The two switches are independent on purpose: the middleware checks the flag before its try, so a fake that
// only drops the flag never reaches its catch.

// ───── COMMANDS ──────────────────────────────

// Each command answers what ioredis answers.
type TFakeRedisClient = {
  set(key: string, value: string, ...options: unknown[]): Promise<'OK' | null>;
  get(key: string): Promise<string | null>;
  setex(key: string, seconds: number, value: string): Promise<'OK'>;
  del(...keys: string[]): Promise<number>;
};

const refused = (command: string): Error =>
  new Error(`redisFake refused "${command}": setAvailable(false) is in effect.`);

const unsupported = (command: string) => (): never => {
  throw new Error(
    `redisFake does not implement "${command}". Add it to src/test/fakes/redis.ts when a test needs it.`,
  );
};

const readSetOptions = (
  options: readonly unknown[],
): { expiresAt: number | null; onlyIfAbsent: boolean } => {
  const [keyword, seconds, flag] = options;

  if (options.length === 0) {
    return { expiresAt: null, onlyIfAbsent: false };
  }

  if (keyword !== 'EX' || typeof seconds !== 'number' || flag !== 'NX') {
    throw new Error(
      `redisFake implements "set(key, value)" and "set(key, value, 'EX', seconds, 'NX')" only; it received the options ${options.map(String).join(', ')}.`,
    );
  }

  return { expiresAt: Date.now() + seconds * 1000, onlyIfAbsent: true };
};

const read = (key: string): string | null => {
  const stored = store.get(key);

  if (stored === undefined) {
    return null;
  }

  if (stored.expiresAt !== null && stored.expiresAt <= Date.now()) {
    store.delete(key);
    return null;
  }

  return stored.value;
};

const commands = {
  set(key: string, value: string, ...options: unknown[]): Promise<'OK' | null> {
    if (!isAvailable) {
      return Promise.reject(refused('set'));
    }

    const { expiresAt, onlyIfAbsent } = readSetOptions(options);

    if (onlyIfAbsent && read(key) !== null) {
      return Promise.resolve(null);
    }

    store.set(key, { value, expiresAt });

    return Promise.resolve('OK');
  },

  get(key: string): Promise<string | null> {
    if (!isAvailable) {
      return Promise.reject(refused('get'));
    }

    return Promise.resolve(read(key));
  },

  setex(key: string, seconds: number, value: string): Promise<'OK'> {
    if (!isAvailable) {
      return Promise.reject(refused('setex'));
    }

    store.set(key, { value, expiresAt: Date.now() + seconds * 1000 });

    return Promise.resolve('OK');
  },

  del(...keys: string[]): Promise<number> {
    if (!isAvailable) {
      return Promise.reject(refused('del'));
    }

    return Promise.resolve(keys.filter((key) => store.delete(key)).length);
  },
};

// The names the language and the test tools look up on any object. A throwing stub under either goes off
// inside the message of a failed assertion that prints the client, and hides the failure that printed it.
const NOT_A_COMMAND: readonly string[] = ['then', 'toJSON'];

const fakeClient: TFakeRedisClient = new Proxy({} as TFakeRedisClient, {
  get: (target, property) => {
    // A symbol or an inherited member is never a command: it keeps the behaviour of an ordinary object.
    if (typeof property !== 'string' || property in target || NOT_A_COMMAND.includes(property)) {
      return Reflect.get(target, property);
    }

    if (Object.hasOwn(commands, property)) {
      return commands[property as keyof typeof commands];
    }

    return unsupported(property);
  },
});

// ───── CONTROLS ──────────────────────────────

export const redisFake = {
  reset(): void {
    store.clear();
    isRedisConnected = true;
    isAvailable = true;
  },

  setConnected(connected: boolean): void {
    isRedisConnected = connected;
  },

  setAvailable(available: boolean): void {
    isAvailable = available;
  },

  // Holds a key as a claim already taken, which produces the 409 case without timing.
  holdKey(key: string): void {
    store.set(key, {
      value: CLAIM_SENTINEL,
      expiresAt: Date.now() + CLAIM_TTL_SECONDS * 1000,
    });
  },

  // Only the keys that have not expired, in the order they were stored.
  entries(): readonly string[] {
    return [...store.keys()].filter((key) => read(key) !== null);
  },

  idempotencyKey(args: { userId: string; method: string; routePath: string; key: string }): string {
    return `idem:${args.userId}:${args.method}:${args.routePath}:${args.key}`;
  },
};

export default fakeClient;
