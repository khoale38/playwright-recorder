// Builds the zip for the Chrome Web Store. It does not upload anything.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const staging = await mkdtemp(path.join(tmpdir(), 'pw-package-'));
await cp(path.join(root, 'extension'), staging, { recursive: true });
const manifestPath = path.join(staging, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
// Only the unpacked auto-reload uses alarms, so the store build must not ask for it.
manifest.permissions = manifest.permissions.filter((p) => p !== 'alarms');
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
const out = path.join(root, 'dist', `recorder-${manifest.version}.zip`);
await mkdir(path.dirname(out), { recursive: true });
await rm(out, { force: true });
execFileSync('zip', ['-rqX', out, '.', '-x', '*.DS_Store'], { cwd: staging });
await rm(staging, { recursive: true });
console.log(out);
