// 011 T004: Copy pdf.js static assets into client/static/pdfjs/{version}/ so the viewer
// never depends on an external CDN (AC12, C12, C17). Output is gitignored.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgRoot = join(root, 'node_modules', 'pdfjs-dist');
const pkgJson = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8'));
const version = pkgJson.version;

if (!version) {
	throw new Error('Could not read pdfjs-dist version from node_modules/pdfjs-dist/package.json');
}

const destRoot = join(root, 'static', 'pdfjs', version);
const dirs = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];
const workerSrc = join(pkgRoot, 'legacy', 'build', 'pdf.worker.min.mjs');
const workerDest = join(destRoot, 'pdf.worker.min.mjs');

rmSync(destRoot, { recursive: true, force: true });
mkdirSync(destRoot, { recursive: true });

for (const name of dirs) {
	const src = join(pkgRoot, name);
	if (!existsSync(src)) {
		throw new Error(`Missing pdfjs-dist asset directory: ${src}`);
	}
	cpSync(src, join(destRoot, name), { recursive: true });
}

if (!existsSync(workerSrc)) {
	throw new Error(`Missing pdfjs-dist legacy worker: ${workerSrc}`);
}
cpSync(workerSrc, workerDest);

console.log(`Copied pdfjs-dist ${version} assets to static/pdfjs/${version}/`);
