import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { root, environment } from './local.mjs';

const destination = join(root, 'licenses', 'dependencies');
await mkdir(destination, { recursive: true });
const inventory = [];
async function record(path, kind, name, version, license) {
  const files = (await readdir(path)).filter(file => /^(licen[cs]e|copying|notice|copyright)([._-].*)?$/i.test(file));
  const folder = `${kind}/${name.replaceAll('/', '__')}-${version}`;
  for (const file of files) {
    await mkdir(join(destination, folder), { recursive: true });
    await cp(join(path, file), join(destination, folder, file), { recursive: true });
  }
  inventory.push({ kind, name, version, license, notices: files.map(file => `${folder}/${file}`) });
}
const npmLock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
for (const [path, detail] of Object.entries(npmLock.packages)) {
  if (!path || !detail.version) continue;
  try {
    const packageJson = JSON.parse(await readFile(join(root, path, 'package.json'), 'utf8'));
    await record(join(root, path), 'npm', packageJson.name, detail.version, packageJson.license ?? detail.license ?? 'See upstream');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
const cargo = environment().CARGO_HOME;
if (cargo) {
  const expected = new Set();
  for (const file of ['companion/Cargo.lock', 'spacetimedb/Cargo.lock']) {
    const lock = await readFile(join(root, file), 'utf8');
    for (const match of lock.matchAll(/\[\[package\]\]\s+name = "([^"]+)"\s+version = "([^"]+)"/g)) expected.add(`${match[1]}-${match[2]}`);
  }
  for (const registry of await readdir(join(cargo, 'registry', 'src'))) {
    const source = join(cargo, 'registry', 'src', registry);
    for (const folder of await readdir(source)) {
      if (!expected.has(folder)) continue;
      const path = join(source, folder);
      const metadata = await readFile(join(path, 'Cargo.toml'), 'utf8');
      const split = folder.lastIndexOf('-');
      await record(path, 'cargo', folder.slice(0, split), folder.slice(split + 1), metadata.match(/^license\s*=\s*"(.*)"/m)?.[1] ?? 'See upstream');
    }
  }
}
await writeFile(join(destination, 'inventory.json'), JSON.stringify(inventory, null, 2) + '\n');
console.log(`Collected license metadata and available notice files for ${inventory.length} installed dependencies in ${relative(root, destination)}.`);
