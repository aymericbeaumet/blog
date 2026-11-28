const fs = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { create, extract } = require('tar');
const packPlugins = require('./pack-plugins.cts');
const runtimeEntry = require('./runtime-entry.cts');

// Canonical runtime syntax names and the Markdown info strings that select them.
const fenceLanguages: Record<string, string[]> = {
	c: [],
	cpp: ['c++', 'cxx'],
	cs: ['c#', 'csharp'],
	css: [],
	dart: [],
	diff: ['patch'],
	dockerfile: ['docker'],
	dosini: ['ini'],
	go: ['golang'],
	html: ['htm'],
	java: [],
	javascript: ['js', 'node'],
	json: [],
	kotlin: ['kt'],
	lua: [],
	make: ['makefile'],
	php: [],
	ps1: ['powershell', 'pwsh'],
	python: ['py', 'python3'],
	r: [],
	ruby: ['rb'],
	rust: ['rs'],
	sh: ['shell', 'bash'],
	sqloracle: ['sql'],
	swift: [],
	toml: [],
	typescript: ['ts'],
	typescriptreact: ['jsx', 'tsx'],
	vim: ['viml', 'vimscript'],
	xml: [],
	yaml: ['yml'],
	zsh: [],
};
const syntax = new Set([
	...Object.keys(fenceLanguages),
	...'syntax synload nosyntax manual markdown dtd vb help autodoc sql'.split(' '),
]);
const manuals = new Set(
	'help helphelp intro quickref index nvim starting editing options motion insert change undo repeat visual windows cmdline map pattern fold tagsrch various tabpage recover syntax filetype usr_toc uganda'.split(
		' ',
	),
);

// Ship only what this Neovim can load. It starts with --noplugin, so plugin/
// and the menus stay unused. Its WASI build cannot expand the patterns that
// the runtime uses to find ftplugin/ and indent/ scripts. Core itself calls
// the clipboard provider, the one autoload script left within reach.
const autoload = new Set([
	'runtime/autoload/provider.vim',
	'runtime/autoload/provider/clipboard.vim',
]);
const menus = /^runtime\/(?:del|make|syn)?menu\.vim$/;

function needed(name: string) {
	if (name === 'nvim_version.lua') return true;
	const [top, group, file] = name.split('/');
	if (top !== 'runtime') return false;
	if (!file) return /\.(vim|lua)$/.test(group || '') && !menus.test(name);
	if (group === 'lua') return !name.includes('/_meta/') && !name.endsWith('/_meta.lua');
	if (group === 'autoload') return autoload.has(name);
	if (group === 'syntax') {
		if (name === 'runtime/syntax/shared/typescriptcommon.vim') return true;
		return syntax.has(file.split('.')[0]);
	}
	if (group === 'doc')
		return manuals.has(file.replace(/\.txt$/, '')) || /^usr_(0[1-9]|1[0-2])\.txt$/.test(file);
	return false;
}

function writeHelpTags(dir: string) {
	const tags = new Map<string, string>([['help-tags', 'tags']]);
	for (const file of fs.readdirSync(dir).sort()) {
		for (const match of fs
			.readFileSync(path.join(dir, file), 'utf8')
			.matchAll(/(?:^|\s)\*([^*\s]+)\*(?=\s|$)/gm)) {
			if (!tags.has(match[1])) tags.set(match[1], file);
		}
	}
	const lines = [...tags.keys()]
		.sort()
		.map(
			(tag) =>
				`${tag}\t${tags.get(tag)}\t/*${tag.replaceAll('\\', '\\\\').replaceAll('/', '\\/')}*`,
		);
	fs.writeFileSync(path.join(dir, 'tags'), lines.join('\n') + '\n');
}

module.exports = async function packRuntime() {
	const engine = path.dirname(require.resolve('@monaco-neovim-wasm/wasm-async'));
	const source = path.join(engine, 'nvim-runtime.tar.gz');
	const destination = 'assets/nvim/runtime.tar.gz';
	const staging = destination + '.' + randomUUID();
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'blog-nvim-'));
	try {
		extract({
			cwd,
			file: source,
			sync: true,
			strict: true,
			preserveOwner: false,
			filter: (name, entry) => runtimeEntry(name, entry) && needed(name),
		});
		writeHelpTags(path.join(cwd, 'runtime/doc'));
		const fences = Object.entries(fenceLanguages).flatMap(([ft, aliases]) => [
			ft,
			...aliases.map((alias) => alias + '=' + ft),
		]);
		fs.writeFileSync(path.join(cwd, 'runtime/fence-languages'), fences.join('\n') + '\n');
		await packPlugins(cwd);
		for (const [source, name] of [
			['config.lua', 'blog_workspace.lua'],
			['markdown.lua', 'blog/markdown.lua'],
			['viewport.lua', 'blog/viewport.lua'],
			['image-browser.lua', 'blog/images.lua'],
		]) {
			const projectFile = path.join('src/nvim', source);
			const target = path.join(cwd, 'runtime/lua', name);
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.copyFileSync(projectFile, target);
		}
		create({ cwd, file: staging, sync: true, portable: true, noMtime: true, gzip: { level: 9 } }, [
			'runtime',
			'plugins',
			'nvim_version.lua',
		]);
		fs.renameSync(staging, destination);
	} finally {
		fs.rmSync(staging, { force: true });
		fs.rmSync(cwd, { recursive: true, force: true });
	}
};
