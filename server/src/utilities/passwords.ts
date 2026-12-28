import bcrypt from 'bcryptjs';
import config from '../configs/config.js';

const checkPassword = (userPassword: string, dbPassword: string) => {
  return bcrypt.compareSync(userPassword + config.pepper, dbPassword);
};

const hashPassword = (password: string) => {
  return bcrypt.hashSync(password + config.pepper, config.salt);
};

let dummyHash: string | null = null;

/**
 * A hash of a password nobody holds, for a login whose email nobody registered: checked against, that login
 * costs the same bcrypt work as a real one. Hashed on the real path, so it stays cost-matched, and hashed once.
 */
const getDummyHash = (): string => {
  if (dummyHash === null) {
    dummyHash = hashPassword('__dummy_timing_equalizer__');
  }
  return dummyHash;
};

export default {
  checkPassword,
  hashPassword,
  getDummyHash,
};
