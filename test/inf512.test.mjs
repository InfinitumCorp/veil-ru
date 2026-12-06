// inf512-v1 tests for veil-ru: known-answer vectors from the frozen shared vector file, round-trip
// through the exact CLI invocation the nightly unit makes, tamper / wrong-key / wrong-info failures,
// legacy-plaintext migration on read, no-key plaintext fallback, Node-vs-WebCrypto parity, and
// guards that setup.sh/deploy.sh really wire backups and the master key through inf512.
// Run: node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync as spawnFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SEALER = join(ROOT, 'server', 'inf512-file.mjs');
const VECTORS = JSON.parse(
  readFileSync(join(ROOT, 'third_party', 'inf512-v1', 'vectors', 'inf512-v1.json'), 'utf8'));
const { sealGcm, openGcm, webSealGcm } = await import(
  pathToFileURL(join(ROOT, 'third_party', 'inf512-v1', 'dist', 'index.js')).href
    .replace('index.js', 'index.js')); // node path via index.js
const web = await import(pathToFileURL(join(ROOT, 'third_party', 'inf512-v1', 'dist', 'web.js')).href);
const atrest = await import(pathToFileURL(SEALER).href);

const hex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));
const hx = (u) => Buffer.from(u).toString('hex');

function runCli(args, env = {}) {
  return spawnFileSync(process.execPath, [SEALER, ...args], {
    env: { ...process.env, ...env },
    encoding: 'buffer',
  });
}

test('KAT: sha512, hmacSha512, hkdfSha512 from vectors/inf512-v1.json', async () => {
  const lib = await import(pathToFileURL(join(ROOT, 'third_party', 'inf512-v1', 'dist', 'index.js')).href);
  for (const v of VECTORS.sha512) {
    assert.equal(hx(await lib.sha512(hex(v.input))), v.digest);
  }
  for (const v of VECTORS.hmacSha512) {
    assert.equal(hx(await lib.hmacSha512(hex(v.key), hex(v.data))), v.mac);
  }
  for (const v of VECTORS.hkdfSha512) {
    assert.equal(hx(lib.hkdfSha512(hex(v.master), hex(v.salt), v.info, v.length)), v.okm);
  }
});

test('KAT: GCM envelopes reproduce the frozen vectors byte-for-byte', async () => {
  for (const v of VECTORS.gcm) {
    const env = sealGcm(hex(v.master), v.info, hex(v.plaintext),
      { salt: hex(v.salt), nonce: hex(v.nonce) });
    assert.equal(hx(env), v.envelope);
    assert.deepEqual(openGcm(hex(v.master), v.info, hex(v.envelope)), hex(v.plaintext));
  }
});

test('KAT: XTS raw vectors (XTS path of the reference stays exact even though the sealer uses GCM)', async () => {
  const lib = await import(pathToFileURL(join(ROOT, 'third_party', 'inf512-v1', 'dist', 'index.js')).href);
  for (const v of VECTORS.xtsRaw) {
    const key = hex(v.key);
    assert.equal(hx(lib.xtsRaw(key, hex(v.tweak), hex(v.plaintext), true)), v.ciphertext);
    assert.equal(hx(lib.xtsRaw(key, hex(v.tweak), hex(v.ciphertext), false)), v.plaintext);
  }
});

test('negative vectors fail as specified', async () => {
  const lib = await import(pathToFileURL(join(ROOT, 'third_party', 'inf512-v1', 'dist', 'index.js')).href);
  // Equal XTS halves must be rejected (vectors carry the canonical equal-halves key).
  const eq = hex(VECTORS.negative.xtsEqualHalvesKey);
  assert.throws(() => lib.xtsRaw(eq, new Uint8Array(16), new Uint8Array(16).fill(7), true),
    /halves are equal/);
  // One flipped byte in a frozen GCM envelope must fail authentication.
  const v = VECTORS.gcm[0];
  const env = hex(v.envelope);
  env[env.length - 3] ^= 0x80;
  assert.throws(() => openGcm(hex(v.master), v.info, env), /authentication failed/);
});

test('CLI round-trip matches openGcm and the exact systemd invocation shape', () => {
  const dir = mkdtempSync(join(tmpdir(), 'veil-inf512-'));
  try {
    const master = Buffer.from(atrest.parseMasterKey(process.env.INF512_MASTER_KEY || 'aa'.repeat(64)));
    writeFileSync(join(dir, 'db'), Buffer.from('sqlite plaintext dump '.repeat(40)));
    const r = runCli(['seal', join(dir, 'db'), join(dir, 'enc'),
      'veil-ru', 'db-backup', '20261206'], { INF512_MASTER_KEY: master.toString('hex') });
    assert.equal(r.status, 0, String(r.stderr));
    const enc = readFileSync(join(dir, 'enc'));
    assert.equal(enc.subarray(0, 4).toString(), 'INF5');
    // Independent check with the library directly, same info string the unit binds:
    const pt = openGcm(new Uint8Array(master),
      atrest.infoFor('veil-ru', 'db-backup', '20261206'), new Uint8Array(enc));
    assert.equal(Buffer.from(pt).toString().trim(), 'sqlite plaintext dump '.repeat(40).trim());
    // Open back through the CLI:
    const o = runCli(['open', join(dir, 'enc'), join(dir, 'dec'),
      'veil-ru', 'db-backup', '20261206'], { INF512_MASTER_KEY: master.toString('hex') });
    assert.equal(o.status, 0);
    assert.deepEqual(readFileSync(join(dir, 'dec')), readFileSync(join(dir, 'db')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tamper: one flipped ciphertext byte fails authentication', () => {
  const dir = mkdtempSync(join(tmpdir(), 'veil-tamper-'));
  try {
    const master = 'bb'.repeat(64);
    writeFileSync(join(dir, 'in'), Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    assert.equal(runCli(['seal', join(dir, 'in'), join(dir, 'enc'), 'veil-ru', 'db-backup', 'd1'],
      { INF512_MASTER_KEY: master }).status, 0);
    const enc = readFileSync(join(dir, 'enc'));
    enc[enc.length - 20] ^= 0x01; // flip one byte inside ciphertext/tag region
    writeFileSync(join(dir, 'enc2'), enc);
    const o = runCli(['open', join(dir, 'enc2'), join(dir, 'out'), 'veil-ru', 'db-backup', 'd1'],
      { INF512_MASTER_KEY: master });
    assert.notEqual(o.status, 0, 'tampered envelope must not open');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wrong key fails; wrong info (date/id) fails — envelopes are bound to their record', () => {
  const dir = mkdtempSync(join(tmpdir(), 'veil-wrong-'));
  try {
    const m1 = 'cc'.repeat(64), m2 = 'dd'.repeat(64);
    writeFileSync(join(dir, 'in'), Buffer.from('payload'));
    runCli(['seal', join(dir, 'in'), join(dir, 'enc'), 'veil-ru', 'db-backup', '20261206'],
      { INF512_MASTER_KEY: m1 });
    assert.notEqual(runCli(['open', join(dir, 'enc'), join(dir, 'o1'), 'veil-ru', 'db-backup', '20261206'],
      { INF512_MASTER_KEY: m2 }).status, 0, 'wrong key must fail');
    assert.notEqual(runCli(['open', join(dir, 'enc'), join(dir, 'o2'), 'veil-ru', 'db-backup', '20261205'],
      { INF512_MASTER_KEY: m1 }).status, 0, 'wrong info/date must fail');
    assert.notEqual(runCli(['open', join(dir, 'enc'), join(dir, 'o3'), 'other-product', 'db-backup', '20261206'],
      { INF512_MASTER_KEY: m1 }).status, 0, 'wrong product must fail');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy plaintext passes through open (migration on read)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'veil-legacy-'));
  try {
    const legacy = Buffer.from('pre-inf512 sqlite backup bytes'.repeat(10));
    writeFileSync(join(dir, 'old.db'), legacy);
    const r = runCli(['open', join(dir, 'old.db'), join(dir, 'new.db'), 'veil-ru', 'db-backup', '20260101'],
      { INF512_MASTER_KEY: 'ab'.repeat(64) });
    assert.equal(r.status, 0);
    assert.deepEqual(readFileSync(join(dir, 'new.db')), legacy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no master key: byte-identical plaintext fallback with exactly one warning', () => {
  const dir = mkdtempSync(join(tmpdir(), 'veil-nokey-'));
  try {
    const clear = { ...process.env };
    delete clear.INF512_MASTER_KEY;
    const data = Buffer.from('falls back to plaintext');
    writeFileSync(join(dir, 'in'), data);
    const r = spawnFileSync(process.execPath, [SEALER, 'seal',
      join(dir, 'in'), join(dir, 'out'), 'veil-ru', 'db-backup', '20261206'],
      { env: clear, encoding: 'buffer' });
    assert.equal(r.status, 0);
    assert.deepEqual(readFileSync(join(dir, 'out')), data, 'output must be unchanged bytes');
    const warnings = String(r.stderr).split('\n').filter(l =>
      l.includes('INF512_MASTER_KEY is not set'));
    assert.equal(warnings.length, 1, `exactly one warning, got ${warnings.length}`);
    // isenv says NOT an envelope in fallback mode
    const c = runCli(['isenv', join(dir, 'out')], { INF512_MASTER_KEY: '' });
    assert.equal(c.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('malformed master key is a hard error, never silent plaintext', () => {
  const dir = mkdtempSync(join(tmpdir(), 'veil-badkey-'));
  try {
    writeFileSync(join(dir, 'in'), Buffer.from('x'));
    for (const bad of ['tooshort', 'zz'.repeat(64), 'aa'.repeat(63)]) {
      const r = runCli(['seal', join(dir, 'in'), join(dir, 'out'), 'veil-ru', 'db-backup', 'd'],
        { INF512_MASTER_KEY: bad });
      assert.equal(r.status, 1, `${bad} must be a hard error`);
      let wrote = false;
      try { readFileSync(join(dir, 'out')); wrote = true; } catch { /* not written: correct */ }
      assert.equal(wrote, false, 'no output written on bad key');
      rmSync(join(dir, 'out'), { force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parity: vendored node.ts and web.ts produce identical GCM envelopes (WebCrypto)', async () => {
  const master = hex('00'.repeat(64));
  const salt = hex(VECTORS.gcm[0].salt), nonce = hex(VECTORS.gcm[0].nonce);
  const pt = new TextEncoder().encode('parity between implementations');
  const a = sealGcm(master, atrest.infoFor('veil-ru', 'parity', 'p1'), pt, { salt, nonce });
  const b = await web.sealGcm(master, atrest.infoFor('veil-ru', 'parity', 'p1'), pt, { salt, nonce });
  assert.deepEqual(b, a, 'web.ts must be byte-identical to node.ts');
  assert.deepEqual(await web.openGcm(master, atrest.infoFor('veil-ru', 'parity', 'p1'), b), pt);
});

test('parseMasterKey accepts hex/base64/base64url exactly like veil-vpn control/atrest.js', () => {
  const hexKey = '11'.repeat(64);
  assert.deepEqual(Buffer.from(atrest.parseMasterKey(hexKey)),
    Buffer.from(atrest.parseMasterKey(Buffer.from(hexKey, 'hex').toString('base64'))));
  assert.deepEqual(Buffer.from(atrest.parseMasterKey(Buffer.from(hexKey, 'hex').toString('base64url'))),
    Buffer.from(hexKey, 'hex'));
  assert.equal(atrest.parseMasterKey(''), null);
  assert.equal(atrest.parseMasterKey(undefined), null);
  assert.throws(() => atrest.parseMasterKey('short'), /64 bytes/);
  assert.throws(() => atrest.parseMasterKey('gg'.repeat(64)), /64 bytes/);
});

test('wiring: setup.sh provisions the key, seals nightly backups, deploy.sh ships the sealer', () => {
  const setupSh = readFileSync(join(ROOT, 'scripts', 'setup.sh'), 'utf8');
  assert.match(setupSh, /INF512_MASTER_KEY=\$\(openssl rand -hex 64\)/,
    'setup.sh must generate a 64-byte master key into the secrets file');
  assert.match(setupSh, /inf512-file\.mjs seal "(\$f[.\w]*)"/,
    'the nightly backup must go through the sealer');
  assert.match(setupSh, /inf512-file\.mjs seal "\$f\.raw" "\$f" veil-ru db-backup "\$\(date -u \+%%Y%%m%%d\)"/,
    'info string must bind the UTC date (%% escaped for systemd)');
  assert.match(setupSh, /\. \/etc\/veil-control\/secrets/,
    'key comes from the root-only secrets file');
  assert.match(setupSh, /else mv "\$f\.raw" "\$f"/,
    'no-key path must still produce the plaintext backup (fallback)');
  const deploySh = readFileSync(join(ROOT, 'scripts', 'deploy.sh'), 'utf8');
  assert.match(deploySh, /cp server\/inf512-file\.mjs/,
    'deploy.sh must ship the sealer in the app package');
  assert.match(deploySh, /third_party\/inf512-v1\/dist/,
    'and the vendored reference it imports');
  const runMjs = readFileSync(join(ROOT, 'server', 'run.mjs'), 'utf8');
  assert.doesNotMatch(runMjs, /INF512/, 'run.mjs needs no change: secrets file flows via EnvironmentFile');
});
