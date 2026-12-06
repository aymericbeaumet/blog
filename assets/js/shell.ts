import { connectSsh, guestHost, sshDestination, wait } from './terminal.ts';
import { matrixSignOff } from './matrix.ts';
export { visitMatrix } from './matrix.ts';
import type { ShellFileSystem } from '../../src/nvim/filesystem.ts';

export interface ShellHost {
	local: ShellFileSystem;
	workspace: ShellFileSystem;
	edit(path?: string, invocation?: string): Promise<void>;
	disconnect(): Promise<void>;
}

const home = '/home/aymeric';
type ShellScope = 'local' | 'remote';
const sharedCommands = {
	cat: ['FILE...', 'Print the contents of a text file.'],
	cd: ['[DIR]', 'Change directory. Use cd - to go back.'],
	clear: ['', 'Clear the terminal screen.'],
	echo: ['[TEXT...]', 'Print text. Use > FILE to write or >> FILE to append.'],
	env: ['', 'List the shell environment.'],
	help: ['[COMMAND]', 'Show commands or help for one command.'],
	history: ['', 'Show commands entered in this shell.'],
	ls: ['[PATH]', 'List a file or directory.'],
	mkdir: ['[-p] DIR...', 'Create directories. Use -p to create missing parents.'],
	pwd: ['', 'Print the current directory.'],
	touch: ['FILE...', 'Create an empty file or keep its existing contents.'],
	whoami: ['', 'Print the current username.'],
};
const remoteCommands = {
	...sharedCommands,
	exit: ['', 'Log out and close the SSH connection.'],
	fg: ['[%1]', 'Resume the stopped Neovim session.'],
	jobs: ['', 'List stopped jobs.'],
	neovim: ['[PATH]', 'Alias for nvim.'],
	nvim: ['[PATH]', 'Open a file or directory in Neovim.'],
	v: ['[PATH]', 'Alias for nvim.'],
	vim: ['[PATH]', 'Alias for nvim.'],
};
const localCommands = {
	...sharedCommands,
	exit: ['', 'End this terminal session.'],
	ssh: [sshDestination, 'Reconnect to the workspace.'],
};
const commands = { local: localCommands, remote: remoteCommands };

function commandHistory(scope: ShellScope) {
	const key = 'ab.shell.history.' + scope;
	const limit = 500;
	let entries: string[] = [];
	try {
		const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]');
		if (Array.isArray(stored)) entries = stored.slice(-limit).filter((s) => typeof s === 'string');
	} catch {
		/* Keep an in-memory history when storage is unavailable. */
	}
	return {
		entries,
		record(line: string) {
			if (!line.trim() || line === entries.at(-1)) return;
			entries.push(line);
			if (entries.length > limit) entries.shift();
			try {
				sessionStorage.setItem(key, JSON.stringify(entries));
			} catch {
				/* The current session can still recall this command. */
			}
		},
	};
}
function helpLines(entries: Record<string, string[]>, name?: string) {
	const lines = Object.entries(entries)
		.sort(([a], [b]) => a.localeCompare(b))
		.filter(([cmd]) => !name || name === cmd)
		.map(([cmd, [args, description]]) => [[cmd, args].filter(Boolean).join(' '), description]);
	if (!lines.length) throw new Error('help: unknown command: ' + name);
	const width = Math.max(...lines.map(([usage]) => usage.length));
	return lines.map(([usage, text]) => usage.padEnd(width) + '  ' + text).join('\n');
}

function resolve(root: string, cwd: string, value: string) {
	let parts = cwd.split('/').filter(Boolean);
	if (/^~(?:aymeric)?(?:\/|$)/.test(value)) value = value.replace(/^~(?:aymeric)?/, root);
	if (value.startsWith('/')) {
		if (root !== '/' && value !== root && !value.startsWith(root + '/'))
			throw new Error(value + ': outside workspace');
		parts = [];
		value = value.slice(root.length);
	}
	for (const part of value.split('/')) {
		if (part === '..') parts.pop();
		else if (part && part !== '.') parts.push(part);
	}
	return parts.join('/');
}

function parseCommand(line: string, env: Record<string, string>) {
	const args: string[] = [];
	let redirect: { append: boolean; path?: string };
	let word = '',
		quote = '',
		escaped = false,
		started = false;
	function finishWord() {
		if (!started) return;
		if (redirect && redirect.path === undefined) redirect.path = word;
		else args.push(word);
		word = '';
		started = false;
	}
	for (let i = 0; i < line.length; i++) {
		const char = line[i];
		if (escaped) {
			word += char;
			escaped = false;
		} else if (char === '\\' && quote !== "'") {
			escaped = true;
		} else if (char === '$' && quote !== "'") {
			const match = line
				.slice(i)
				.match(/^\$(?:\{([a-zA-Z_][a-zA-Z_0-9]*)\}|([a-zA-Z_][a-zA-Z_0-9]*))/);
			if (match) {
				const name = match[1] || match[2];
				if (Object.hasOwn(env, name)) word += env[name];
				i += match[0].length - 1;
			} else word += char;
		} else if (quote) {
			if (char === quote) quote = '';
			else word += char;
		} else if (char === "'" || char === '"') quote = char;
		else if (char === '>') {
			finishWord();
			if (redirect) throw new Error('Expected one output file');
			redirect = { append: line[i + 1] === '>' };
			if (redirect.append) i++;
			continue;
		} else if (/\s/.test(char)) {
			finishWord();
			continue;
		} else word += char;
		started = true;
	}
	if (quote || escaped) throw new Error('unfinished quote or escape');
	finishWord();
	if (redirect && !redirect.path) throw new Error('Missing output filename');
	return { args, redirect };
}

export function createShell(host: ShellHost) {
	const shell = document.querySelector<HTMLElement>('#shell');
	const output = document.querySelector<HTMLElement>('#shell-output');
	const prompt = document.querySelector<HTMLElement>('#shell-prompt');
	const input = document.querySelector<HTMLInputElement>('#shell-input');
	const histories = { local: commandHistory('local'), remote: commandHistory('remote') };
	const mounts = {
		local: { fs: host.local, root: '/', cwd: '', previous: '' },
		remote: { fs: host.workspace, root: home, cwd: '', previous: '' },
	};
	let scope: ShellScope = 'remote';
	let job: string | undefined;
	let firstPrompt = true;
	let session = 0;
	let dismissMatrix: (() => void) | undefined;
	const commandLine = input.closest<HTMLElement>('.shell-line');
	let draft = '',
		historyIndex = 0;
	const absolute = (relative: string) =>
		relative ? mounts[scope].root.replace(/\/$/, '') + '/' + relative : mounts[scope].root;
	const pathOf = (value: string) => resolve(mounts[scope].root, mounts[scope].cwd, value);
	function environment(): Record<string, string> {
		return {
			...(scope === 'remote' ? { EDITOR: 'nvim', VISUAL: 'nvim' } : {}),
			HOME: mounts[scope].root,
			HOSTNAME: scope === 'remote' ? 'aymericbeaumet' : 'localhost',
			LOGNAME: 'guest',
			OLDPWD: absolute(mounts[scope].previous),
			PATH: '/usr/bin:/bin',
			PWD: absolute(mounts[scope].cwd),
			USER: 'guest',
		};
	}
	function updatePrompt() {
		prompt.textContent =
			scope === 'remote' ? 'guest@aymericbeaumet:' + absolute(mounts.remote.cwd) + '$' : '$';
	}
	function print(text: string, tone?: 'muted' | 'error') {
		const line = document.createElement('span');
		if (tone) line.className = 'shell-' + tone;
		line.textContent = text.endsWith('\n') ? text : text + '\n';
		output.append(line);
		if (output.childElementCount > 500) output.firstElementChild.remove();
	}
	function printCommand(leader: string, text: string) {
		const line = document.createElement('span');
		const badge = document.createElement('em');
		badge.className = 'shell-prompt';
		badge.textContent = leader;
		line.append(badge, document.createTextNode(' ' + text + '\n'));
		output.append(line);
		if (output.childElementCount > 500) output.firstElementChild.remove();
	}
	function printEntries(entries: [string, 'file' | 'directory'][]) {
		const line = document.createElement('span');
		entries.forEach(([name, kind], i) => {
			if (i) line.append(document.createTextNode('  '));
			if (kind === 'directory') {
				const dir = document.createElement('em');
				dir.className = 'shell-dir';
				dir.textContent = name + '/';
				line.append(dir);
			} else line.append(document.createTextNode(name));
		});
		line.append(document.createTextNode('\n'));
		output.append(line);
		if (output.childElementCount > 500) output.firstElementChild.remove();
	}
	async function endLocalSession() {
		input.disabled = true;
		print('Session ended. You can close this tab.');
		shell.scrollTop = shell.scrollHeight;
		const ending = session;
		if (!matchMedia('(prefers-reduced-motion: reduce)').matches) await wait(5000);
		if (session === ending && !shell.hidden) dismissMatrix = matrixSignOff(shell);
	}
	function focus() {
		input.focus({ preventScroll: true });
		shell.scrollTop = shell.scrollHeight;
	}
	async function complete() {
		const line = input.value;
		const match = line.match(/(?:^|\s)((?:\\.|[^\s'"])*)$/);
		if (!match || input.selectionEnd !== line.length) return;
		const token = match[1].replace(/\\(.)/g, '$1');
		const slash = token.lastIndexOf('/') + 1;
		const folder = token.slice(0, slash);
		const prefix = token.slice(slash);
		let choices: string[];
		if (line === match[1])
			choices = Object.keys(commands[scope])
				.sort()
				.filter((name) => name.startsWith(token));
		else if (scope === 'local' && line.startsWith('ssh '))
			choices = [sshDestination].filter((name) => name.startsWith(token));
		else {
			const entries = await mounts[scope].fs.directory(pathOf(folder || '.'));
			choices = (entries ?? [])
				.filter(([name]) => name.startsWith(prefix))
				.map(([name, kind]) => folder + name + (kind === 'directory' ? '/' : ''));
		}
		if (!choices.length || input.value !== line || shell.hidden) return;
		const common = choices.reduce((a, b) => {
			let i = 0;
			while (i < a.length && a[i] === b[i]) i++;
			return a.slice(0, i);
		});
		input.value =
			line.slice(0, line.length - match[1].length) +
			common.replace(/([\s'"\\])/g, '\\$1') +
			(choices.length === 1 && !common.endsWith('/') ? ' ' : '');
		if (choices.length > 1 && common === token) print(choices.join('  '));
		focus();
	}
	async function execute(line: string) {
		const env = environment();
		const { args: words, redirect } = parseCommand(line, env);
		const [cmd, ...args] = words;
		const mount = mounts[scope];
		const { fs } = mount;
		const outputFile = redirect && pathOf(redirect.path);
		if (redirect) await fs.write(outputFile, '', redirect.append);
		let contents = '';
		function stdout(text: string, raw = false) {
			if (!redirect) print(text);
			else contents += text + (raw ? '' : '\n');
		}
		const arg = args[0];
		const one = () => {
			if (args.length > 1) throw new Error(cmd + ': too many arguments');
		};
		if (cmd && !Object.hasOwn(commands[scope], cmd)) throw new Error(cmd + ': command not found');
		switch (cmd) {
			case undefined:
				break;
			case 'help':
				one();
				stdout(helpLines(commands[scope], arg));
				break;
			case 'env':
				if (args.length) throw new Error('usage: env');
				stdout(
					Object.entries(env)
						.map(([name, value]) => name + '=' + value)
						.join('\n'),
				);
				break;
			case 'pwd':
				stdout(env.PWD);
				break;
			case 'whoami':
				stdout(env.USER);
				break;
			case 'echo':
				stdout(args.join(' '));
				break;
			case 'clear':
				output.replaceChildren();
				break;
			case 'history':
				stdout(histories[scope].entries.map((entry, i) => i + 1 + '  ' + entry).join('\n'));
				break;
			case 'jobs':
				if (job) stdout('[1]+  Stopped   ' + job);
				break;
			case 'fg':
				one();
				if (!job) throw new Error('fg: no current job');
				if (arg && !['%1', '1', '%+', '%%'].includes(arg))
					throw new Error('fg: ' + arg + ': no such job');
				print(job);
				await host.edit();
				break;
			case 'cd': {
				one();
				const next = arg === '-' ? mount.previous : pathOf(arg ?? mount.root);
				if (!(await fs.directory(next))) throw new Error('cd: ' + arg + ': no such directory');
				mount.previous = mount.cwd;
				mount.cwd = next;
				if (arg === '-') stdout(absolute(next));
				updatePrompt();
				break;
			}
			case 'ls': {
				one();
				const path = pathOf(arg ?? '.');
				const entries = await fs.directory(path);
				if (entries) {
					if (entries.length) {
						if (redirect)
							stdout(
								entries.map(([name, kind]) => name + (kind === 'directory' ? '/' : '')).join('  '),
							);
						else printEntries(entries);
					}
				} else {
					const parts = path.split('/');
					const name = parts.pop();
					const parent = await fs.directory(parts.join('/'));
					if (!parent?.some(([entry]) => entry === name))
						throw new Error('ls: ' + arg + ': no such file or directory');
					stdout(arg);
				}
				break;
			}
			case 'cat':
				if (!args.length) throw new Error('usage: cat FILE...');
				for (const file of args) {
					const text = await fs.read(pathOf(file));
					if (text === null) throw new Error('cat: ' + file + ': no such file or directory');
					stdout(text, true);
				}
				break;
			case 'mkdir': {
				const parents = arg === '-p';
				const dirs = parents ? args.slice(1) : args;
				if (!dirs.length) throw new Error('usage: mkdir [-p] DIR...');
				for (const dir of dirs) await fs.mkdir(pathOf(dir), parents);
				break;
			}
			case 'touch':
				if (!args.length) throw new Error('usage: touch FILE...');
				for (const file of args) await fs.write(pathOf(file), '', true);
				break;
			case 'v':
			case 'vim':
			case 'neovim':
			case 'nvim': {
				one();
				if (!arg && job) {
					await host.edit(undefined, line.trim());
					break;
				}
				const path = pathOf(arg ?? '.');
				const dir = await fs.directory(path);
				await host.edit(dir ? (path ? path + '/' : 'README.md') : path, line.trim());
				break;
			}
			case 'exit':
				if (scope === 'remote') {
					await host.disconnect();
					job = undefined;
					scope = 'local';
					mount.cwd = mount.previous = '';
					historyIndex = histories.local.entries.length;
					print('Connection to ' + guestHost + ' closed.', 'muted');
					updatePrompt();
				} else await endLocalSession();
				break;
			case 'ssh':
				await connectSsh(args, (text) => print(text, 'muted'));
				scope = 'remote';
				historyIndex = histories.remote.entries.length;
				updatePrompt();
				break;
			default:
				throw new Error(cmd + ': command not found');
		}
		if (redirect && contents) await fs.write(outputFile, contents, true);
	}
	async function submit(eof = false) {
		if (input.readOnly) return;
		const line = input.value;
		input.value = '';
		input.readOnly = true;
		commandLine.hidden = true;
		printCommand(prompt.textContent, line);
		if (!eof) histories[scope].record(line);
		historyIndex = histories[scope].entries.length;
		draft = '';
		try {
			await execute(eof ? 'exit' : line);
		} catch (error) {
			print(error instanceof Error ? error.message : String(error), 'error');
		} finally {
			input.readOnly = false;
			if (!shell.hidden && !input.disabled) {
				commandLine.hidden = false;
				focus();
			}
		}
	}
	input.addEventListener('keydown', (event) => {
		if (event.isComposing || input.readOnly) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			void submit();
			return;
		}
		if (event.key === 'Tab' && !event.shiftKey && input.value) {
			event.preventDefault();
			void complete().catch((error) => print(error.message, 'error'));
			return;
		}
		if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
			event.preventDefault();
			const history = histories[scope].entries;
			if (historyIndex === history.length) draft = input.value;
			historyIndex = Math.max(
				0,
				Math.min(history.length, historyIndex + (event.key === 'ArrowUp' ? -1 : 1)),
			);
			input.value = history[historyIndex] ?? draft;
			input.setSelectionRange(input.value.length, input.value.length);
		} else if (event.ctrlKey && !event.metaKey) {
			switch (event.key.toLowerCase()) {
				case 'c':
					if (input.selectionStart !== input.selectionEnd) return;
					printCommand(prompt.textContent, input.value + '^C');
					input.value = '';
					historyIndex = histories[scope].entries.length;
					break;
				case 'l':
					output.replaceChildren();
					break;
				case 'd':
					if (input.value) return;
					void submit(true);
					break;
				default:
					return;
			}
			event.preventDefault();
		}
	});
	return {
		show(launchCommand: string, stopped: boolean) {
			session++;
			dismissMatrix?.();
			dismissMatrix = undefined;
			if (firstPrompt || scope === 'local') {
				scope = 'remote';
				firstPrompt = false;
				input.disabled = false;
				input.value = draft = '';
				if (!histories.local.entries.length) histories.local.record('ssh ' + sshDestination);
				histories.remote.record(launchCommand);
				historyIndex = histories.remote.entries.length;
				const ssh = document.querySelector('#ssh-command')?.textContent;
				const login = document.querySelector('#last-login')?.textContent;
				if (ssh && login) {
					printCommand('$', ssh);
					print(login, 'muted');
				}
				printCommand('guest@aymericbeaumet:' + home + '$', launchCommand);
			}
			job = stopped ? launchCommand : undefined;
			if (job) print('[1]+  Stopped   ' + job, 'muted');
			updatePrompt();
			shell.hidden = false;
			commandLine.hidden = false;
			focus();
		},
	};
}
