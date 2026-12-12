// An in-process replacement for src/database/redis.ts. It opens no connection, so the suite never contacts

// ───── THE STORE ──────────────────────────────

type TStoredValue = { value: string; expiresAt: number | null };

const CLAIM_SENTINEL = 'PENDING';

const CLAIM_TTL_SECONDS = 86_400;

const store = new Map<string, TStoredValue>();

// ───── THE TWO INDEPENDENT SWITCHES ──────────────────────────────

export let isRedisConnected = true;

let isAvailable = true;

// ───── THE COMMANDS ──────────────────────────────

/** The commands the suite needs, each answering what ioredis answers. */
type TFakeRedisClient = {
  set(key: string, value: string, ...options: unknown[]): Promise<'OK' | null>;
  get(key: string): Promise<string | null>;
  setex(key: string, seconds: number, value: string): Promise<'OK'>;
  del(...keys: string[]): Promise<number>;
};

/** Build the error a command fails with while the fake is set unavailable. */
const refused = (command: string): Error =>
  new Error(`redisFake refused "${command}": setAvailable(false) is in effect.`);

/** Answer any command that is not implemented by throwing, so an unexpected caller fails by name. */
const unsupported = (command: string) => (): never => {
  throw new Error(
    `redisFake does not implement "${command}". Add it to src/test/fakes/redis.ts when a test needs it.`,
  );
};

/** Read the expiry and the NX flag of a SET call, and refuse any other form, naming it. */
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

/** Read a stored value that has not expired yet, and forget one that has. */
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

/**
 * The two names that the language and the test tools look up on any object, whatever it is: `then` to await
 * it, `toJSON` to serialize it. They are no Redis command and the real client has neither, so the fake answers
 * undefined: a throwing stub would go off inside the message of a failed assertion that prints the client, and
 * would hide the failure that printed it.
 */
const NOT_A_COMMAND: readonly string[] = ['then', 'toJSON'];

const fakeClient: TFakeRedisClient = new Proxy({} as TFakeRedisClient, {
  get: (target, property) => {
    // A symbol, and a member that every object inherits, keep the behaviour of the target. No command is either.
    if (typeof property !== 'string' || property in target || NOT_A_COMMAND.includes(property)) {
      return Reflect.get(target, property);
    }

    if (Object.hasOwn(commands, property)) {
      return commands[property as keyof typeof commands];
    }

    return unsupported(property);
  },
});

// ───── THE CONTROLS A TEST HAS ──────────────────────────────

/** The controls a test has over the fake. The setup file calls `reset()` before every test. */
export const redisFake = {
  /** Empty the store and restore both switches. */
  reset(): void {
    store.clear();
    isRedisConnected = true;
    isAvailable = true;
  },

  /** Raise or drop the connection flag; nothing else changes. */
  setConnected(connected: boolean): void {
    isRedisConnected = connected;
  },

  /** Make every command answer or reject; the connection flag does not change. */
  setAvailable(available: boolean): void {
    isAvailable = available;
  },

  /** Hold a key as a claim already taken, which is how the 409 case is produced without timing. */
  holdKey(key: string): void {
    store.set(key, {
      value: CLAIM_SENTINEL,
      expiresAt: Date.now() + CLAIM_TTL_SECONDS * 1000,
    });
  },

  /** List the keys that are held and have not expired, in the order they were stored. */
  entries(): readonly string[] {
    return [...store.keys()].filter((key) => read(key) !== null);
  },

  /**
   * Build the key the idempotency middleware uses for one request.
   */
  idempotencyKey(args: { userId: string; method: string; routePath: string; key: string }): string {
    return `idem:${args.userId}:${args.method}:${args.routePath}:${args.key}`;
  },
};

export default fakeClient;
