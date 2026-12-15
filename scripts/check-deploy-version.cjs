const { execFileSync } = require('node:child_process');
const current = require('../package.json').version;
const lock = require('../package-lock.json');

function compareVersions(left, right) {
  const parse = value => {
    if (typeof value !== 'string' || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value)) {
      throw new Error('Production requires a stable MAJOR.MINOR.PATCH version.');
    }
    return value.split('.').map(BigInt);
  };
  const a = parse(left);
  const b = parse(right);
  const index = a.findIndex((part, position) => part !== b[position]);
  return index === -1 ? 0 : a[index] > b[index] ? 1 : -1;
}

function verifyVersion(baseSha) {
  if (!/^[a-f0-9]{40}$/.test(baseSha || '') || /^0+$/.test(baseSha)) {
    throw new Error('Expected the previous master commit SHA.');
  }
  const base = JSON.parse(execFileSync('git', ['show', `${baseSha}:package.json`], { encoding: 'utf8' }));
  if (compareVersions(current, base.version) <= 0) {
    throw new Error(`Bump the login version before deployment. Current: ${current}. Previous: ${base.version}.`);
  }
  if (lock.version !== current || lock.packages[''].version !== current) {
    throw new Error('Align package-lock.json with package.json before deploying.');
  }
  console.log(`Login version: ${base.version} → ${current}`);
}

if (require.main === module) {
  try { verifyVersion(process.argv[2]); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { compareVersions };
