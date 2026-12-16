const { randomBytes, scryptSync } = require('node:crypto');
const { readFileSync } = require('node:fs');

const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
if (password.length < 12 || password.length > 256) {
  console.error('Password must contain 12–256 characters.');
  process.exit(1);
}

const salt = randomBytes(32);
console.log(`${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`);
