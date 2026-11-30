const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { applyPatch, parsePatch } = require('diff');
const { extractSync } = require('tar');
const runtimeEntry = require('./runtime-entry.cts');
interface PinnedPlugin {
	name: string;
	repo: string;
	commit: string;
	sha256: string;
}
const plugins: PinnedPlugin[] = require('./nvim-plugins.json');

// Plugin manuals stay upstream. :help needs a tags file that the archives omit.
const runtimeDirs = new Set([
	'after',
	'autoload',
	'data',
	'ftdetect',
	'ftplugin',
	'indent',
	'lua',
	'plugin',
	'syntax',
]);
const isLicense = (name: string) => ['LICENSE', 'LICENSES', 'REUSE.toml'].includes(name);
// Telescope's demonstration picker draws these planets.
const isDemo = (name: string) => name.includes('/data/memes/');
const cache = '.cache/nvim-plugins';
const notices = 'static/licenses/plugins';

// A changed pin leaves its previous archive and notices behind.
function forget(dir: string, stale: (name: string) => boolean) {
	for (const name of fs.readdirSync(dir).filter(stale)) {
		fs.rmSync(path.join(dir, name), { recursive: true, force: true });
	}
}

async function sourceArchive({ name, repo, commit, sha256 }: PinnedPlugin) {
	if (
		!/^[a-z\d][a-z\d.-]*$/.test(name) ||
		!/^[\w-]+\/[\w-][\w.-]*$/.test(repo) ||
		!/^[\da-f]{40}$/.test(commit) ||
		!/^[\da-f]{64}$/.test(sha256)
	) {
		throw new Error('Invalid plugin source pin: ' + name);
	}
	fs.mkdirSync(cache, { recursive: true });
	const archive = path.join(cache, commit + '.tar.gz');
	const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
	if (fs.existsSync(archive) && digest(fs.readFileSync(archive)) === sha256) return archive;
	const url = `https://codeload.github.com/${repo}/tar.gz/${commit}`;
	const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
	if (!response.ok) throw new Error(`Cannot download ${repo}: HTTP ${response.status}`);
	const bytes = Buffer.from(await response.arrayBuffer());
	if (digest(bytes) !== sha256) throw new Error('Archive integrity mismatch for ' + repo);
	const temp = archive + '.' + randomUUID();
	fs.writeFileSync(temp, bytes);
	fs.renameSync(temp, archive);
	return archive;
}

function patchPlugin(dir: string, filename: string) {
	const patch = fs.readFileSync(path.join(__dirname, filename), 'utf8');
	for (const change of parsePatch(patch)) {
		const file = path.join(dir, change.oldFileName);
		const result = applyPatch(fs.readFileSync(file, 'utf8'), change);
		if (result === false) throw new Error('Cannot apply ' + filename + ' to ' + file);
		fs.writeFileSync(file, result);
	}
}

module.exports = async function packPlugins(root: string) {
	await Promise.all(
		plugins.map(async (plugin) => {
			const archive = await sourceArchive(plugin);
			const dir = path.join(root, 'plugins', plugin.name);
			fs.mkdirSync(dir, { recursive: true });
			extractSync({
				file: archive,
				cwd: dir,
				strict: true,
				preserveOwner: false,
				strip: 1,
				filter: (name, entry) => {
					const group = name.split('/')[1];
					return (
						runtimeEntry(name, entry) &&
						!isDemo(name) &&
						(runtimeDirs.has(group) || isLicense(group))
					);
				},
			});
			// Serve the upstream notices as ordinary files as well as in :help's runtime.
			const published = path.join(notices, plugin.name);
			fs.mkdirSync(published, { recursive: true });
			for (const name of fs.readdirSync(dir).filter(isLicense)) {
				fs.cpSync(path.join(dir, name), path.join(published, name), { recursive: true });
			}
			if (plugin.name === 'image') patchPlugin(dir, 'image-nvim-browser.patch');
			if (plugin.name === 'telescope') patchPlugin(dir, 'telescope-preview.patch');
			if (plugin.name === 'vim-markdown') {
				patchPlugin(dir, 'vim-markdown-fences.patch');
				patchPlugin(dir, 'vim-markdown-inline.patch');
			}
		}),
	);
	const archives = new Set(plugins.map((plugin) => plugin.commit + '.tar.gz'));
	forget(cache, (name) => /^[\da-f]{40}\.tar\.gz$/.test(name) && !archives.has(name));
	forget(notices, (name) => !plugins.some((plugin) => plugin.name === name));
};
