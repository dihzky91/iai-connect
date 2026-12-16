const { randomBytes, scryptSync } = require('node:crypto');
const { readFileSync } = require('node:fs');

const minimumLength = process.argv.includes('--test-only') ? 6 : 12;
const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
if (password.length < minimumLength || password.length > 256) {
  console.error(`Password must contain ${minimumLength}–256 characters.`);
  process.exit(1);
}

const salt = randomBytes(32);
console.log(`${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`);
