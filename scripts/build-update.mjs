// Costruisce il pacchetto di aggiornamento (JSON gzippato) e il manifest, da distribuire.
// Uso:  node scripts/build-update.mjs [--note "testo"]
// Produce:  dist/zen-store-<version>.json.gz  e  dist/manifest.json
import { readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { costruisciPacchetto, currentVersion } from '../src/updater.js';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
// Cartelle/file da NON includere nel pacchetto (dati locali, dipendenze, artefatti, note interne).
const ESCLUSI = new Set(['data', 'node_modules', '.git', '.claude', 'dist', '.DS_Store', 'CLAUDE.md']);
// Estensioni testuali ammesse (il pacchetto è UTF-8: niente binari come immagini).
const OK_EXT = /\.(js|mjs|cjs|json|css|html|md|txt|bat|command|sh)$/i;

function elenca(dir, base = APP, out = []) {
  for (const n of readdirSync(dir)) {
    if (ESCLUSI.has(n)) continue;
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) elenca(p, base, out);
    else if (OK_EXT.test(n) || n === 'LICENSE') out.push(relative(base, p).replace(/\\/g, '/'));
  }
  return out;
}

const args = process.argv.slice(2);
const noteIdx = args.indexOf('--note');
const note = noteIdx >= 0 ? (args[noteIdx + 1] || '') : '';
const version = currentVersion(APP);
const pubblicato = new Date().toISOString().slice(0, 10);

const relativi = elenca(APP);
const gz = costruisciPacchetto(APP, relativi, { version, note, pubblicato });

const distDir = join(APP, 'dist');
mkdirSync(distDir, { recursive: true });
const nomePkg = `zen-store-${version}.json.gz`;
writeFileSync(join(distDir, nomePkg), gz);
writeFileSync(join(distDir, 'manifest.json'), JSON.stringify({ version, note, pubblicato, url: nomePkg }, null, 2));

console.log(`Pacchetto: dist/${nomePkg} (${relativi.length} file, ${(gz.length / 1024).toFixed(1)} KB)`);
console.log('Manifest:  dist/manifest.json');
console.log('\nPubblica i due file NELLA STESSA cartella su un URL raggiungibile e imposta l\'URL del');
console.log('manifest in Impostazioni → Aggiornamento software. L\'"url" del pacchetto nel manifest');
console.log('è relativo al manifest: va bene così se i due file stanno insieme (oppure mettine uno assoluto).');
