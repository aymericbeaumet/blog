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

const glyphs = '01:;<>=+*{}[]|';
const night: Color = [7, 16, 12];
const tail: Color = [64, 168, 102];
const lead: Color = [164, 222, 180];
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
	const columns: { phase: number; speed: number; length: number }[] = [];
	const reveal = between(800, 950);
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

	const start = performance.now() - (shell ? 0 : dissolve + reveal);
	let frame = 0;
	let lastDraw = -Infinity;
	let shown = -1;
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
			ctx.fillStyle = css(mix(paper, night, ease(elapsed / 1500)));
			ctx.fillRect(0, 0, width, height);
			ctx.font = cell + 'px ' + font.fontFamily;
			const arriving = ease((elapsed - 250) / 1700);
			const rows = Math.ceil(height / cell);
			for (let col = 0; col * cell < width; col++) {
				const stream = (columns[col] ??= {
					phase: Math.random(),
					speed: between(9, 23),
					length: Math.floor(between(7, 18)),
				});
				const cycle = rows + stream.length;
				const head = Math.floor(stream.phase * cycle + (elapsed * stream.speed) / 1000) % cycle;
				for (let behind = 0; behind < stream.length; behind++) {
					const row = head - behind;
					if (row < 0 || row >= rows) continue;
					ctx.globalAlpha = arriving * (1 - behind / stream.length);
					ctx.fillStyle = css(behind === 0 ? lead : tail);
					ctx.fillText(
						glyphs[(col * 7 + row * 3 + head) % glyphs.length],
						col * cell,
						(row + 1) * cell,
					);
				}
			}
			// The page rasterized its text in the screen's own pixels. Do the same,
			// so that the first frame is the transcript itself.
			ctx.setTransform(1, 0, 0, 1, 0, 0);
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
					fallen > 140 ? glyphs[(index + Math.floor(fallen / 90)) % glyphs.length] : mark.glyph,
					mark.x * scale,
					y * scale,
				);
			}
		}
		const visible = ease((elapsed - panelAt) / 900);
		if (visible !== shown) {
			shown = visible;
			panel.style.opacity = String(visible);
			// An invisible button must not catch a click meant for the transcript.
			panel.style.pointerEvents = visible < 1 ? 'none' : '';
		}
		if (caption.textContent !== message) {
			const decoded = Math.max(0, Math.floor(((elapsed - panelAt) / reveal) * message.length));
			caption.textContent = Array.from(message, (char, i) =>
				char === ' ' || i < decoded ? char : glyphs[(i * 5 + decoded) % glyphs.length],
			).join('');
		}
	}
	function tick(time: number) {
		// Every frame while the transcript dissolves, then at the pace of the rain.
		if (time - lastDraw >= (time - start < dissolve ? 0 : 50)) {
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
		document.removeEventListener('visibilitychange', refresh);
		motion.removeEventListener('change', refresh);
		if (screen instanceof HTMLDialogElement) screen.close();
		screen.remove();
	}
	return dismiss;
}
