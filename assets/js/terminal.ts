export const guestHost = 'aymericbeaumet.com';
export const sshDestination = 'guest@' + guestHost;

export const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
export const between = (min: number, max: number) => min + Math.random() * (max - min);
const launchTime = () => between(184, 216);
export const pauseAtPrompt = () => wait(between(210, 255));

// Familiar letter sequences come in bursts. Moving to Tab, or starting a new
// word, takes a full beat at the typist's current pace (five strokes per word).
export function typingOffsets(keys: string[], budget: number) {
	let elapsed = 0;
	let beat = 0;
	const times = keys.map((key, i) => {
		const boundary = !i || /[\s/@.-]$/.test(keys[i - 1]);
		if (boundary || Math.random() < 0.22) beat = 60_000 / (5 * between(45, 60));
		let interval;
		if (!i) interval = between(0.08, 0.16);
		else if (boundary || key.length > 1) interval = between(0.68, 1.22);
		else if (Math.random() < 0.22) interval = between(0.62, 0.96);
		else interval = between(0.12, 0.4);
		elapsed += beat * interval;
		return elapsed;
	});
	const scale = Math.min(1, budget / elapsed);
	return times.map((time) => time * scale);
}

function lastLogin() {
	const now = new Date();
	let previous = now;
	try {
		const key = 'ab.workspace.last-login';
		const stored = new Date(localStorage.getItem(key) || '');
		if (Number.isFinite(stored.getTime()) && stored <= now) previous = stored;
		localStorage.setItem(key, now.toISOString());
	} catch {
		/* The terminal also works with storage disabled. */
	}
	const [weekday, month, day, year, time] = previous.toString().split(' ');
	return `Last login: ${weekday} ${month} ${day} ${time} ${year} on pts/0`;
}

export async function connectSsh(
	args: string[],
	print: (line: string) => void,
	workspaceReady?: Promise<void>,
	signal?: AbortSignal,
) {
	if (args.length !== 1 || ![guestHost, sshDestination].includes(args[0]))
		throw new Error('usage: ssh ' + sshDestination);
	await Promise.all([wait(2.5 * launchTime()), workspaceReady]);
	if (signal?.aborted) return;
	print(lastLogin());
	await pauseAtPrompt();
}

export async function startEditor<T>(start: () => Promise<T>) {
	const [editor] = await Promise.all([start(), wait(launchTime())]);
	return editor;
}
