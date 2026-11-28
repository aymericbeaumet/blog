const fs = require('node:fs');
const path = require('node:path');
const packRuntime = require('./pack-runtime.cts');
const checkPublishTree = require('./check-publish-tree.cts');
const { gzipSync } = require('node:zlib');

checkPublishTree('~aymeric');
checkPublishTree('static');

function copy(src: string, dest: string) {
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.copyFileSync(src, dest);
}

const fontDir = path.dirname(require.resolve('@fontsource/ibm-plex-mono/index.css'));
for (const weight of [400, 600]) {
	const name = `ibm-plex-mono-latin-${weight}-normal.woff2`;
	copy(path.join(fontDir, 'files', name), path.join('assets/fonts', name));
}
copy(path.join(fontDir, 'LICENSE'), 'static/licenses/ibm-plex-mono.txt');
copy('node_modules/@msgpack/msgpack/LICENSE', 'static/licenses/msgpack.txt');
copy('node_modules/@bjorn3/browser_wasi_shim/LICENSE-MIT', 'static/licenses/browser-wasi-shim.txt');

// Only the original Neovim binary and runtime archive are needed from this package.
// Git ignores both copies, so a fresh checkout has no folder for them.
const engineDir = path.dirname(require.resolve('@monaco-neovim-wasm/wasm-async'));
fs.mkdirSync('assets/nvim', { recursive: true });
fs.writeFileSync(
	'assets/nvim/nvim.wasm.gz',
	gzipSync(fs.readFileSync(path.join(engineDir, 'nvim-asyncify.wasm')), { level: 9 }),
);

packRuntime().catch((error) => {
	console.error(error);
	process.exitCode = 1;
});
