// inf512-v1 file sealing for VEIL</> VPN Russia (512-bit key material: AES-256-GCM envelopes,
// HKDF-SHA-512 subkeys). See SECURITY-ENCRYPTION.md. Uses the vendored reference implementation
// (third_party/inf512-v1) — primitives are never hand-rolled here.
//
// CLI (the only interface the shell scripts use):
//   node inf512-file.mjs seal   <in> <out> <product> <purpose> <id>   # INF5 GCM envelope out
//   node inf512-file.mjs open   <in> <out> <product> <purpose> <id>   # plaintext out; passes
//                                                                     # legacy plaintext through
//   node inf512-file.mjs isenv  <file>                                # exit 0 if it is an INF5 file
//
// Key source: INF512_MASTER_KEY, 64 bytes as hex (128 chars) or base64/base64url — the same
// variable and formats veil-vpn's control/atrest.js uses, provisioned by scripts/setup.sh in
// /etc/veil-control/secrets next to TOKEN_SECRET etc.
//
// Behaviour without a master key: exit 0 with the input copied to the output UNCHANGED
// (plaintext fallback, per the work definition) plus exactly one warning on stderr. A present
// but malformed key is a hard error (exit 1): a silently ignored misconfiguration would look
// like encryption while writing plaintext.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// The sealer runs from two layouts: this repo's server/ (reference in ../third_party) and the
// deployed app package where both sit side by side under app/ (./third_party). Try both.
const here = dirname(fileURLToPath(import.meta.url));
const refIndex = (() => {
  for (const rel of ['../third_party/inf512-v1/dist/index.js', './third_party/inf512-v1/dist/index.js']) {
    try { return createRequire(import.meta.url).resolve(join(here, rel)); } catch { /* next */ }
  }
  throw new Error('vendored inf512-v1 reference not found next to inf512-file.mjs');
})();
const { sealGcm, openGcm } = await import(String(pathToFileURL(refIndex).href));

export function parseMasterKey(raw) {
  if (raw == null || raw === '') return null;
  let k;
  if (/^[0-9a-fA-F]{128}$/.test(raw)) {
    k = Buffer.from(raw, 'hex');
  } else {
    const norm = raw.replace(/-/g, '+').replace(/_/g, '/');
    k = /^[A-Za-z0-9+/]+={0,2}$/.test(norm) ? Buffer.from(norm, 'base64') : null;
  }
  if (!k || k.length !== 64) {
    throw new Error('INF512_MASTER_KEY must be 64 bytes as hex (128 chars) or base64');
  }
  return new Uint8Array(k);
}

/** Exact info string every envelope gets; product|purpose|id must not contain '|'. */
export function infoFor(product, purpose, id) {
  for (const p of [product, purpose, id]) {
    if (!p || p.includes('|')) throw new Error(`bad info component: ${JSON.stringify(p)}`);
  }
  return `inf512-v1|${product}|${purpose}|${id}`;
}

const MAGIC = Buffer.from([0x49, 0x4e, 0x46, 0x35]); // "INF5"

export function isEnvelope(buf) {
  return buf.length >= 8 && MAGIC.equals(buf.subarray(0, 4));
}

function warnOnce(written) {
  if (written) return;
  process.stderr.write(
    'INF512_MASTER_KEY is not set: writing plaintext (inf512-v1 disabled)\n');
}

async function main(argv) {
  const fs = await import('node:fs/promises');
  const [cmd, inFile, outFile] = argv;
  if ((cmd === 'seal' || cmd === 'open') && argv.length === 6) {
    const [product, purpose, id] = argv.slice(3);
    const info = infoFor(product, purpose, id);
    let master;
    try {
      master = parseMasterKey(process.env.INF512_MASTER_KEY);
    } catch (e) {
      process.stderr.write(`inf512-file.mjs: ${e.message}\n`);
      return 1;
    }
    if (!master) warnOnce(false);
    const pt = await fs.readFile(inFile);
    let out;
    if (!master) {
      out = pt; // no-key fallback: unchanged bytes (one warning already emitted)
    } else if (cmd === 'seal') {
      // Idempotent: never double-wrap an existing envelope.
      out = isEnvelope(pt) ? pt : Buffer.from(sealGcm(master, info, new Uint8Array(pt)));
    } else {
      // Legacy/plaintext input passes through so pre-inf512 backups still restore.
      out = isEnvelope(pt)
        ? Buffer.from(openGcm(master, info, new Uint8Array(pt)))
        : pt;
    }
    await fs.writeFile(outFile, out);
    return 0;
  }
  if (cmd === 'isenv' && argv.length === 2) {
    const buf = await fs.readFile(inFile);
    process.exitCode = isEnvelope(buf) ? 0 : 1;
    return undefined;
  }
  process.stderr.write(`usage:
  inf512-file.mjs seal  <in> <out> <product> <purpose> <id>
  inf512-file.mjs open  <in> <out> <product> <purpose> <id>
  inf512-file.mjs isenv <file>
key: INF512_MASTER_KEY env var (64-byte hex or base64)\n`);
  return 2;
}

// Run directly (not when imported by tests): path-to-self check, Windows and POSIX safe.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await main(process.argv.slice(2));
  if (code !== undefined) process.exit(code);
}
