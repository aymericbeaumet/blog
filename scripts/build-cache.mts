import { readdir, readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { assetView } from '../src/nvim/workspace.ts';

// Hugo's fingerprint names contain the SHA-256 of the response body.
const paths = await readdir('public', { recursive: true });
const assets = paths
	.filter((path) => /\.[a-f\d]{64}\.(?:css|js|json|woff2|webp|gz)$/.test(path))
	.sort();
const integrity = Object.fromEntries(
	assets.map((path) => {
		const hash = path.split('.').at(-2);
		return [path, 'sha256-' + Buffer.from(hash, 'hex').toString('base64')];
	}),
);
const home = await readFile('public/index.html', 'utf8');
const catalog = home.match(/\bdata-catalog=["']?(\/workspace\/catalog\.[a-f\d]+\.json)/)?.[1];
if (!catalog) throw new Error('Missing workspace catalog on the homepage');
const records = JSON.parse(await readFile(join('public', catalog), 'utf8'));
const previews = records
	.flatMap((record) => record.assets ?? [])
	.filter((asset) => assetView(asset) !== 'external')
	.map((asset) => asset.url);
const source = await readFile(new URL('./immutable-cache.ts', import.meta.url), 'utf8');
const worker = stripTypeScriptTypes(source);
await writeFile(
	join('public', 'sw.js'),
	'const files = ' +
		JSON.stringify(integrity) +
		';\nconst previews = ' +
		JSON.stringify(previews) +
		';\n' +
		worker,
);
