import { createModem } from './modem.ts';
import {
	between,
	connectSsh,
	pauseAtPrompt,
	sshDestination,
	startEditor,
	typingOffsets,
} from './terminal.ts';

export function shellPath(file: string) {
	const path = file.endsWith('/')
		? './' + file.slice(0, -1)
		: file.startsWith('-')
			? './' + file
			: file;
	return /^[a-zA-Z0-9_./-]+$/.test(path) ? path : "'" + path.replaceAll("'", "'\\''") + "'";
}

// The login transcript shares its connection milestone with the actual Neovim worker.
export function showBoot({
	file,
	onSkip,
	onClose,
}: {
	file: string;
	onSkip(): void;
	onClose(): void;
}) {
	const screen = document.querySelector<HTMLDialogElement>('#boot-screen');
	// Count from navigation, including the time spent fetching this script.
	const deadline = 2850;
	if (!screen?.showModal || performance.now() > deadline - 600) return;
	const state = screen.querySelector('#boot-state');
	const local = screen.querySelector('#ssh-command');
	const remote = screen.querySelector('#nvim-command');
	const session = screen.querySelector<HTMLElement>('#ssh-session');
	const login = screen.querySelector('#last-login');
	const modem = createModem();
	const events = new AbortController();
	const options = { signal: events.signal };
	const ssh = 'ssh ' + sshDestination;
	const remoteLine = remote.closest<HTMLElement>('.command-line');
	let paths: Iterable<string> = [];
	let markReady: () => void;
	const engineReady = new Promise<void>((resolve) => {
		markReady = resolve;
	});
	let timer: number, cutoff: number;
	function phase(
		name:
			| 'local-prompt'
			| 'typing-ssh'
			| 'connecting'
			| 'login-wait'
			| 'typing-nvim'
			| 'launching'
			| 'failed',
	) {
		screen.dataset.phase = name;
	}
	function close() {
		if (!screen.open) return;
		clearTimeout(timer);
		clearTimeout(cutoff);
		events.abort();
		markReady();
		modem.stop();
		screen.close();
		onClose();
	}

	// A completed hostname or filename arrives on a single Tab keystroke.
	// Give long paths a realistic pace without making the intro longer.
	function editorKeys() {
		const path = shellPath(file);
		const keys = ['n', 'v', 'im ']; // nv<Tab> is unambiguous in the guest shell.
		if (path !== file) return [...keys, path];
		let parent = '';
		const names = Array.from(paths);
		for (const component of path.match(/[^/]+\/?/g) || []) {
			const siblings = names
				.filter((name) => name.startsWith(parent))
				.map((name) => name.slice(parent.length).match(/^[^/]+\/?/)?.[0])
				.filter((name) => name && name !== component);
			let n = 1;
			while (
				n < component.length &&
				siblings.some((name) => name.startsWith(component.slice(0, n)))
			)
				n++;
			keys.push(...component.slice(0, n));
			if (n < component.length) keys.push(component.slice(n));
			parent += component;
		}
		return keys;
	}

	function type(keys: string[], target: Element, budget: number, enter: () => void) {
		const times = typingOffsets(keys, budget);
		const start = performance.now();
		let index = 0;
		function schedule() {
			timer = window.setTimeout(
				() => {
					target.textContent += keys[index++];
					modem.key();
					if (index < keys.length) schedule();
					else
						timer = window.setTimeout(
							() => {
								modem.key(true);
								target.classList.remove('typing');
								enter();
							},
							between(215, 260),
						);
				},
				Math.max(0, start + times[index] - performance.now()),
			);
		}
		target.classList.add('typing');
		schedule();
	}

	async function submitSsh() {
		phase('connecting');
		modem.connect();
		await connectSsh(
			[sshDestination],
			(line) => {
				phase('login-wait');
				login.textContent = line;
				session.hidden = false;
				state.textContent = 'Connected. Opening ' + file + '.';
			},
			engineReady,
			events.signal,
		);
		if (!screen.open || screen.dataset.phase !== 'login-wait') return;
		phase('typing-nvim');
		remoteLine.hidden = false;
		const remaining = Math.max(160, deadline - performance.now() - 490);
		type(editorKeys(), remote, Math.min(remaining, between(535, 630)), async () => {
			phase('launching');
			await startEditor(() => engineReady);
			if (!screen.open || screen.dataset.phase !== 'launching') return;
			state.textContent = 'Neovim ready.';
			close();
		});
	}

	async function unlockSound() {
		if (!screen.open || screen.dataset.phase === 'failed') return;
		const playing = await modem.enable();
		if (playing && screen.open && screen.dataset.phase === 'connecting') {
			modem.connect();
		}
	}

	remoteLine.hidden = true;
	screen.showModal();
	cutoff = window.setTimeout(close, Math.max(0, deadline - performance.now()));
	document.addEventListener(
		'visibilitychange',
		() => {
			if (performance.now() >= deadline) close();
		},
		options,
	);
	screen.focus({ preventScroll: true });
	phase('local-prompt');
	requestAnimationFrame(async () => {
		await pauseAtPrompt();
		if (!screen.open || screen.dataset.phase !== 'local-prompt') return;
		phase('typing-ssh');
		type([...'ssh g', ssh.slice('ssh g'.length)], local, between(500, 565), submitSsh);
	});
	function skip() {
		onSkip();
		close();
	}
	for (const event of ['pointerdown', 'pointerup', 'keydown']) {
		screen.addEventListener(event, unlockSound, options);
	}
	screen.addEventListener(
		'cancel',
		(event) => {
			event.preventDefault();
			skip();
		},
		options,
	);
	window.addEventListener('pagehide', close, options);
	void unlockSound();

	return {
		ready(workspacePaths: Iterable<string>) {
			paths = workspacePaths;
			markReady();
		},
		failed() {
			if (!screen.open) return;
			phase('failed');
			clearTimeout(timer);
			modem.stop();
			local.classList.remove('typing');
			remote.classList.remove('typing');
			state.classList.remove('sr-only');
			state.textContent = 'Could not start Neovim. Opening the reader…';
			timer = window.setTimeout(close, between(600, 700));
		},
	};
}
