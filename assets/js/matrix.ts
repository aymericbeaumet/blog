import { between } from './terminal.ts';

type Color = [number, number, number];
interface Ink {
	glyph: string;
	x: number;
	y: number;
	color: Color;
	// Milliseconds into the dissolve.
	tint: number;
	drop: number;
	life: number;
	// Pixels per second squared.
	pull: number;
}
interface Stream {
	phase: number;
	speed: number;
	length: number;
	gap: number;
	seed: number;
	layer: 0 | 1 | 2;
}

const glyphs = 'ｦｧｨｩｪｫｬｭｮｯｰｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789:;<>=+*{}[]|';
const night: Color = [7, 16, 12];
const deep: Color = [18, 92, 48];
const tail: Color = [64, 188, 108];
const lead: Color = [185, 255, 205];
// The transcript melts into the rain over this many milliseconds. The sign-off
// message starts to appear once most of it has gone.
const dissolve = 2800;
const panelAt = 1500;

const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const css = (color: Color) => 'rgb(' + color.map(Math.round).join(' ') + ')';
const mix = (from: Color, to: Color, amount: number) =>
	from.map((value, i) => value + (to[i] - value) * amount) as Color;
function rgb(color: string): Color {
	const [red, green, blue] = color.match(/[\d.]+/g).map(Number);
	return [red, green, blue];
}
function pickGlyph(seed: number, row: number, step: number) {
	// Mix coordinates so adjacent columns never repeat diagonal patterns.
	let hash = Math.imul(seed ^ Math.imul(row + 17, 0x45d9f3b), 0x27d4eb2d);
	hash = Math.imul(hash ^ (hash >>> 15) ^ Math.imul(step + 3, 0x165667b1), 0x2c1b3c6d);
	hash ^= hash >>> 16;
	return glyphs[(hash >>> 0) % glyphs.length];
}

// The characters on screen, where the browser painted them. Each column of
// text lets go at its own moment, from the top down.
function readInk(shell: HTMLElement) {
	const ink: Ink[] = [];
	const height = shell.clientHeight;
	const colors = new Map<Element, Color>();
	const columns = new Map<number, number>();
	const range = document.createRange();
	// A canvas places text by its baseline, and a browser rounds font metrics
	// to the pixels of the screen. Read the baseline from an empty inline block,
	// which sits on it.
	const probe = document.createElement('span');
	probe.style.cssText = 'position:absolute;visibility:hidden';
	const foot = document.createElement('span');
	foot.style.display = 'inline-block';
	probe.append('M', foot);
	shell.append(probe);
	range.selectNodeContents(probe.firstChild);
	const ascent = foot.getBoundingClientRect().bottom - range.getBoundingClientRect().top;
	probe.remove();
	const walker = document.createTreeWalker(shell, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const text = node as Text;
		range.selectNodeContents(text);
		const box = range.getBoundingClientRect();
		if (!box.height || box.bottom <= 0 || box.top >= height) continue;
		const parent = text.parentElement;
		if (!colors.has(parent)) colors.set(parent, rgb(getComputedStyle(parent).color));
		let offset = 0;
		for (const glyph of text.data) {
			const end = offset + glyph.length;
			if (glyph.trim()) {
				range.setStart(text, offset);
				range.setEnd(text, end);
				const { left, top, bottom } = range.getBoundingClientRect();
				if (bottom > 0 && top < height) {
					const column = Math.round(left);
					if (!columns.has(column)) columns.set(column, between(0, 800));
					const tint = columns.get(column) * 0.6 + between(0, 250);
					ink.push({
						glyph,
						x: left,
						y: top + ascent,
						color: colors.get(parent),
						tint,
						drop: tint + 500 + (top / height) * 450 + between(0, 200),
						life: between(600, 900),
						pull: between(700, 1500),
					});
				}
			}
			offset = end;
		}
	}
	return ink;
}

export function visitMatrix() {
	if (!document.querySelector('.shell-exit-code')) showMatrix();
}

export function matrixSignOff(shell: HTMLElement) {
	return showMatrix(shell);
}

function showMatrix(shell?: HTMLElement) {
	const message = shell ? 'Session ended. Thanks for stopping by!' : 'Follow the white rabbit.';
	const screen = shell ? document.createElement('section') : document.createElement('dialog');
	screen.className = 'shell-exit-code';
	screen.setAttribute('aria-label', shell ? 'Session ended' : 'The Matrix');
	const rain = document.createElement('canvas');
	rain.setAttribute('aria-hidden', 'true');
	const panel = document.createElement('div');
	panel.className = 'shell-exit-panel';
	const caption = document.createElement('span');
	caption.className = 'shell-exit-message';
	caption.setAttribute('aria-hidden', 'true');
	const restart = document.createElement('button');
	restart.type = 'button';
	restart.className = 'shell-restart';
	restart.textContent = shell ? 'Start a new session' : 'Return';
	restart.setAttribute('aria-description', message);
	restart.addEventListener('click', shell ? () => location.reload() : dismiss, { once: true });
	panel.append(caption, restart);
	screen.append(rain, panel);

	const ctx = rain.getContext('2d');
	const columns: Stream[] = [];
	const reveal = shell ? between(800, 950) : between(620, 760);
	const panelDelay = shell ? panelAt : 260;
	const panelFade = shell ? 900 : 520;
	const motion = matchMedia('(prefers-reduced-motion: reduce)');
	const ink = shell && ctx && !motion.matches ? readInk(shell) : [];
	(shell ?? document.body).append(screen);
	if (screen instanceof HTMLDialogElement) {
		screen.showModal();
		screen.addEventListener('cancel', (event) => {
			event.preventDefault();
			dismiss();
		});
	}
	const font = getComputedStyle(shell ?? screen);
	const paper = shell ? rgb(font.backgroundColor) : night;
	const cell = Math.max(14, Math.round(parseFloat(font.fontSize)));
	restart.focus({ preventScroll: true });

	// Moving the pointer through the rain gently brightens and mutates nearby glyphs.
	let pointerX = -9999,
		pointerY = -9999,
		pointerAt = -Infinity;
	function disturb(event: PointerEvent) {
		if (motion.matches) return;
		const rect = screen.getBoundingClientRect();
		pointerX = event.clientX - rect.left;
		pointerY = event.clientY - rect.top;
		pointerAt = performance.now();
	}
	screen.addEventListener('pointermove', disturb);
	screen.addEventListener('pointerdown', disturb);

	const start = performance.now();
	let frame = 0;
	let lastDraw = -Infinity;
	let shown = -1;
	const layerSpecs = [
		{ scale: 0.8, alpha: 0.34, minSpeed: 5, maxSpeed: 10, minLen: 8, maxLen: 18, glow: false },
		{ scale: 1.0, alpha: 0.8, minSpeed: 9, maxSpeed: 18, minLen: 11, maxLen: 24, glow: false },
		{ scale: 1.12, alpha: 1.0, minSpeed: 14, maxSpeed: 26, minLen: 14, maxLen: 28, glow: true },
	] as const;

	function makeStream(col: number): Stream {
		const roll = Math.random();
		const layer: 0 | 1 | 2 = roll < 0.28 ? 0 : roll < 0.72 ? 1 : 2;
		const spec = layerSpecs[layer];
		return {
			phase: Math.random(),
			speed: between(spec.minSpeed, spec.maxSpeed),
			length: Math.floor(between(spec.minLen, spec.maxLen)),
			gap: Math.floor(between(2, 11)),
			seed: ((col + 1) * 2654435761 + Math.floor(Math.random() * 1e9)) >>> 0,
			layer,
		};
	}

	function draw(time: number) {
		// Without motion, or a canvas to dissolve on, show where it ends.
		const elapsed = motion.matches || !ctx ? dissolve + reveal : time - start;
		if (elapsed >= dissolve) ink.length = 0;
		const width = screen.clientWidth,
			height = screen.clientHeight;
		if (ctx) {
			// As sharp as the text it replaces.
			const scale = window.devicePixelRatio || 1;
			const w = Math.round(width * scale),
				h = Math.round(height * scale);
			if (rain.width !== w || rain.height !== h) {
				rain.width = w;
				rain.height = h;
			}
			ctx.setTransform(scale, 0, 0, scale, 0, 0);
			ctx.globalAlpha = 1;
			ctx.shadowBlur = 0;
			ctx.fillStyle = css(mix(paper, night, shell ? ease(elapsed / 1500) : 1));
			ctx.fillRect(0, 0, width, height);

			const arriving = shell ? ease((elapsed - 250) / 1700) : ease(elapsed / 700);
			if (arriving > 0) {
				const ripple = Math.max(0, 1 - (time - pointerAt) / 500);
				const rippleRadius = 115;
				const colCount = Math.ceil(width / cell);
				for (let col = 0; col < colCount; col++) columns[col] ??= makeStream(col);

				// Draw back to front so bright foreground streams layer cleanly over dim distant rain.
				for (let layer = 0 as 0 | 1 | 2; layer < 3; layer++) {
					const spec = layerSpecs[layer];
					const stepSize = Math.round(cell * spec.scale);
					const rows = Math.ceil(height / stepSize);
					ctx.font = stepSize + 'px ' + font.fontFamily;
					for (let col = 0; col < colCount; col++) {
						const stream = columns[col];
						if (stream.layer !== layer) continue;
						const x = col * cell;
						const cycle = rows + stream.length + stream.gap;
						const progress = stream.phase * cycle + (elapsed * stream.speed) / 1000;
						const cycleIndex = Math.floor(progress / cycle);
						const head = Math.floor(progress) % cycle;
						const dx = x + stepSize * 0.5 - pointerX;
						const nearColumn = ripple > 0 && Math.abs(dx) < rippleRadius;
						for (let behind = 0; behind < stream.length; behind++) {
							const row = head - behind;
							if (row < 0 || row >= rows) continue;
							const y = (row + 1) * stepSize;
							const ratio = behind / stream.length;
							const fade = Math.pow(1 - ratio, 1.35);
							let boost = 0;
							if (nearColumn) {
								const dy = y - stepSize * 0.5 - pointerY;
								const dist = Math.hypot(dx, dy);
								if (dist < rippleRadius) boost = (1 - dist / rippleRadius) * ripple;
							}
							// Subtle live shimmering on a subset of cells in each trail.
							const shimmerBucket =
								behind === 0 || boost > 0.25
									? Math.floor(elapsed / 70)
									: (stream.seed + row) % 7 === 0
										? Math.floor(elapsed / 260)
										: 0;
							const glyph = pickGlyph(stream.seed + cycleIndex * 97, row, shimmerBucket);
							ctx.globalAlpha = Math.min(1, arriving * (spec.alpha * fade + boost * 0.45));
							const isHead = behind === 0;
							if (isHead) {
								ctx.fillStyle = css(layer === 0 ? tail : lead);
								if (spec.glow) {
									ctx.shadowColor = 'rgb(88 240 142 / 72%)';
									ctx.shadowBlur = 10;
								}
							} else {
								const base = behind <= 2 ? mix(lead, tail, 0.55) : mix(tail, deep, ratio);
								ctx.fillStyle = css(boost > 0 ? mix(base, lead, boost * 0.7) : base);
								if (ctx.shadowBlur) ctx.shadowBlur = 0;
							}
							ctx.fillText(glyph, x, y);
						}
					}
					if (ctx.shadowBlur) ctx.shadowBlur = 0;
				}
			}

			// The page rasterized its text in the screen's own pixels. Do the same,
			// so that the first frame is the transcript itself.
			if (ink.length) {
				ctx.setTransform(1, 0, 0, 1, 0, 0);
				ctx.shadowBlur = 0;
				ctx.font = `${font.fontStyle} ${font.fontWeight} ${parseFloat(font.fontSize) * scale}px ${font.fontFamily}`;
				for (let index = 0; index < ink.length; index++) {
					const mark = ink[index];
					const fallen = elapsed - mark.drop;
					const fade = 1 - ease(fallen / mark.life);
					if (fade <= 0) continue;
					const y = fallen > 0 ? mark.y + (mark.pull * fallen * fallen) / 2e6 : mark.y;
					if (y - cell > height) continue;
					// A character flares like the head of a stream as it lets go.
					const flare = fallen < 0 ? ease(1 + fallen / 160) : Math.max(0, 1 - fallen / 300);
					ctx.globalAlpha = fade;
					const green = mix(mark.color, tail, ease((elapsed - mark.tint) / 500));
					ctx.fillStyle = css(mix(green, lead, flare));
					ctx.fillText(
						fallen > 140 ? pickGlyph(index + 1, Math.floor(fallen / 80), 0) : mark.glyph,
						mark.x * scale,
						y * scale,
					);
				}
			}
		}
		const visible = ease((elapsed - panelDelay) / panelFade);
		if (visible !== shown) {
			shown = visible;
			panel.style.opacity = String(visible);
			// An invisible button must not catch a click meant for the transcript.
			panel.style.pointerEvents = visible < (shell ? 1 : 0.35) ? 'none' : '';
		}
		if (caption.textContent !== message) {
			const decoded = Math.max(0, Math.floor(((elapsed - panelDelay) / reveal) * message.length));
			const scrambleTick = Math.floor(elapsed / 60);
			caption.textContent = Array.from(message, (char, i) =>
				char === ' ' || i < decoded ? char : pickGlyph(i + 13, decoded, scrambleTick),
			).join('');
		}
	}
	function tick(time: number) {
		// Smooth 60fps during dissolve/entrance and active pointer ripples, calmer 30fps at rest.
		const active =
			(shell && time - start < dissolve) ||
			(!shell && time - start < panelDelay + reveal + 200) ||
			time - pointerAt < 550;
		if (time - lastDraw >= (active ? 0 : 33)) {
			draw(time);
			lastDraw = time;
		}
		frame = requestAnimationFrame(tick);
	}
	function refresh() {
		cancelAnimationFrame(frame);
		if (!screen.clientWidth || document.hidden) return;
		lastDraw = performance.now();
		draw(lastDraw);
		if (!motion.matches) frame = requestAnimationFrame(tick);
	}
	const size = new ResizeObserver(refresh);
	size.observe(screen);
	document.addEventListener('visibilitychange', refresh);
	motion.addEventListener('change', refresh);
	refresh();
	function dismiss() {
		cancelAnimationFrame(frame);
		size.disconnect();
		screen.removeEventListener('pointermove', disturb);
		screen.removeEventListener('pointerdown', disturb);
		document.removeEventListener('visibilitychange', refresh);
		motion.removeEventListener('change', refresh);
		if (screen instanceof HTMLDialogElement) screen.close();
		screen.remove();
	}
	return dismiss;
}
