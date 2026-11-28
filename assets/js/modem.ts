// Telephone-band PCM keeps the complete handshake small enough to synthesize on demand.
function handshake(context: AudioContext) {
	const rate = 12000;
	const buffer = context.createBuffer(1, rate * 3.25, rate);
	const samples = buffer.getChannelData(0);
	const sine = (cycles) => Math.sin(2 * Math.PI * cycles);
	function burst(start: number, duration: number, wave: (t: number) => number) {
		const first = Math.round(start * rate);
		const count = Math.round(duration * rate);
		for (let i = 0; i < count; i++) {
			const time = i / rate;
			const envelope = Math.min(1, time / 0.006, (duration - time) / 0.012);
			samples[first + i] += 0.07 * envelope * wave(time);
		}
	}

	burst(0, 0.34, (t) => (sine(350 * t) + sine(440 * t)) / 2);
	// DTMF for the fictional local number 555-0133.
	const keypad = [
		[770, 1336],
		[770, 1336],
		[770, 1336],
		[941, 1336],
		[697, 1209],
		[697, 1477],
		[697, 1477],
	];
	keypad.forEach(([row, column], i) => {
		burst(0.37 + i * 0.105, 0.077, (t) => (sine(row * t) + sine(column * t)) / 2);
	});

	// ANSam answer tone, including 15 Hz amplitude modulation and phase reversal.
	burst(
		1.2,
		0.72,
		(t) => 0.68 * (1 + 0.2 * sine(15 * t)) * sine(2100 * t + Math.floor(t / 0.45) / 2),
	);
	burst(1.97, 0.39, (t) => {
		const bit = Math.floor(t * 80) % 7;
		return (sine((bit < 3 ? 980 : 1180) * t) + sine((bit % 2 ? 1650 : 1850) * t)) / 2;
	});
	let lastNoise = 0;
	burst(2.39, 0.85, (t) => {
		const noise = Math.random() * 2 - 1;
		const hiss = (noise - lastNoise) * 0.18;
		lastNoise = noise;
		const sweep = 840 * t + 1040 * t * t;
		const phase = (Math.floor(t * 70) % 4) / 4;
		return hiss + 0.36 * sine(sweep + phase) + 0.22 * sine(1800 * t + phase);
	});
	return buffer;
}

// A short impact and a quieter rebound give each key its mechanical click.
function keySound(context: AudioContext, enter: boolean) {
	const rate = 16000;
	const buffer = context.createBuffer(1, Math.round(rate * 0.065), rate);
	const samples = buffer.getChannelData(0);
	for (let i = 0; i < samples.length; i++) {
		const t = i / rate;
		const noise = Math.random() * 2 - 1;
		const body = Math.sin(2 * Math.PI * (enter ? 172 : 280) * t);
		const rebound = t < 0.021 ? 0 : Math.exp(-(t - 0.021) * 340);
		samples[i] = 0.045 * (body * Math.exp(-t * 98) + noise * (Math.exp(-t * 620) + 0.35 * rebound));
	}
	return buffer;
}

export function createModem() {
	let context: AudioContext, handshakeSource: AudioBufferSourceNode, clicks: AudioBuffer[];

	function stop() {
		handshakeSource = clicks = undefined;
		if (context && context.state !== 'closed') context.close().catch(() => {});
		context = undefined;
	}

	async function enable() {
		const Audio =
			window.AudioContext ||
			(window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!Audio) return false;
		try {
			context ??= new Audio();
			const active = context;
			// resume() can remain pending until a trusted gesture. Keep the same
			// context, and let subsequent gestures retry without delaying startup.
			if (active.state !== 'running') await active.resume();
			if (context !== active || active.state !== 'running') return false;
			clicks ??= [keySound(active, false), keySound(active, true)];
			return true;
		} catch {
			return false;
		}
	}

	function play(buffer: AudioBuffer, rate = 1) {
		const source = context.createBufferSource();
		source.buffer = buffer;
		source.playbackRate.value = rate;
		source.connect(context.destination);
		source.onended = () => source.disconnect();
		source.start();
		return source;
	}

	return {
		enable,
		stop,
		key(enter = false) {
			if (clicks && context?.state === 'running') {
				play(clicks[Number(enter)], 0.88 + Math.random() * 0.24);
			}
		},
		connect() {
			if (context?.state !== 'running' || handshakeSource) return 0;
			handshakeSource = play(handshake(context));
			return handshakeSource.buffer.duration * 1000;
		},
	};
}
