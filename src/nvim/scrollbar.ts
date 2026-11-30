import type { NeovimGrid } from './grid.ts';

interface Viewport {
	top: number;
	height: number;
	lines: number;
	fraction: number;
	visible: number;
	thumbRows: number;
	endColumn: number;
	columns: number;
	fade?: { column: number; width: number; rows: number };
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

export function createScrollbar(
	host: HTMLElement,
	grid: NeovimGrid,
	seek: (fraction: number) => Promise<unknown>,
	signal: AbortSignal,
) {
	const track = document.createElement('div');
	track.className = 'nvim-scrollbar';
	track.hidden = true;
	track.tabIndex = 0;
	track.setAttribute('role', 'scrollbar');
	track.setAttribute('aria-label', 'Document scroll position');
	track.setAttribute('aria-orientation', 'vertical');
	track.setAttribute('aria-valuemin', '0');
	track.setAttribute('aria-valuemax', '100');
	grid.screen.id ||= 'nvim-grid';
	track.setAttribute('aria-controls', grid.screen.id);
	const fade = document.createElement('div');
	fade.className = 'nvim-scroll-fade';
	fade.setAttribute('aria-hidden', 'true');
	fade.hidden = true;
	host.append(fade, track);

	let thumbRows = 0,
		trackRows = 0,
		value = 0,
		pageStep = 0,
		lineStep = 0;
	let queued: number,
		frame = 0,
		sending = false;
	let drag: { pointer: number; origin: number; travel: number };

	function setValue(next: number) {
		value = clamp(next);
		const percent = value * 100;
		track.setAttribute('aria-valuenow', String(Math.floor(percent)));
	}
	function schedule() {
		if (sending || frame || queued === undefined || signal.aborted) return;
		frame = requestAnimationFrame(async () => {
			frame = 0;
			const next = queued;
			queued = undefined;
			sending = true;
			try {
				await seek(next);
			} catch (error) {
				if (!signal.aborted) console.error(error);
			} finally {
				sending = false;
				schedule();
			}
		});
	}
	function move(next: number) {
		setValue(next);
		queued = value;
		schedule();
	}
	function moveToPointer(y: number) {
		if (drag.travel > 0) move((y - drag.origin) / drag.travel);
	}
	track.addEventListener(
		'pointerdown',
		(event) => {
			if (event.button !== 0 || drag) return;
			event.preventDefault();
			grid.input.focus({ preventScroll: true });
			track.setPointerCapture(event.pointerId);
			const bounds = track.getBoundingClientRect();
			const cell = bounds.height / trackRows;
			const height = thumbRows * cell;
			const top = bounds.top + Math.round((trackRows - thumbRows) * value) * cell;
			const onThumb = event.clientY >= top && event.clientY < top + height;
			drag = {
				pointer: event.pointerId,
				origin: bounds.top + (onThumb ? event.clientY - top : height / 2),
				travel: bounds.height - height,
			};
			if (!onThumb) moveToPointer(event.clientY);
		},
		{ signal },
	);
	track.addEventListener(
		'pointermove',
		(event) => {
			if (event.pointerId === drag?.pointer) moveToPointer(event.clientY);
		},
		{ signal },
	);
	track.addEventListener(
		'lostpointercapture',
		() => {
			drag = undefined;
		},
		{ signal },
	);
	track.addEventListener(
		'keydown',
		(event) => {
			if (event.metaKey || event.ctrlKey || event.altKey) return;
			switch (event.key) {
				case 'Home':
					move(0);
					break;
				case 'End':
					move(1);
					break;
				case 'ArrowUp':
					move(value - lineStep);
					break;
				case 'ArrowDown':
					move(value + lineStep);
					break;
				case 'PageUp':
					move(value - pageStep);
					break;
				case 'PageDown':
					move(value + pageStep);
					break;
				case ' ':
					move(value + (event.shiftKey ? -pageStep : pageStep));
					break;
				case 'Escape':
					grid.input.focus({ preventScroll: true });
					break;
				default:
					return;
			}
			event.preventDefault();
		},
		{ signal },
	);
	track.addEventListener(
		'wheel',
		(event) => {
			if (event.ctrlKey || !event.deltaY) return;
			event.preventDefault();
			const units =
				event.deltaMode === WheelEvent.DOM_DELTA_PAGE
					? pageStep
					: event.deltaMode === WheelEvent.DOM_DELTA_LINE
						? lineStep
						: lineStep / grid.metrics().height;
			move(value + event.deltaY * units);
		},
		{ signal, passive: false },
	);
	signal.addEventListener(
		'abort',
		() => {
			cancelAnimationFrame(frame);
			track.remove();
			fade.remove();
		},
		{ once: true },
	);

	return {
		update(view: Viewport) {
			const { top, height, lines, fraction, visible, endColumn, columns } = view;
			fade.hidden = !view.fade;
			if (view.fade) {
				fade.style.top = (top / lines) * 100 + '%';
				fade.style.height = (view.fade.rows / lines) * 100 + '%';
				fade.style.left = `calc(${view.fade.column} * var(--grid-cell-width))`;
				fade.style.width = `calc(${view.fade.width} * var(--grid-cell-width))`;
			}
			track.hidden = view.thumbRows === 0;
			if (track.hidden) {
				cancelAnimationFrame(frame);
				frame = 0;
				queued = undefined;
				if (drag && track.hasPointerCapture(drag.pointer))
					track.releasePointerCapture(drag.pointer);
				return;
			}
			track.style.top = (top / lines) * 100 + '%';
			track.style.height = (height / lines) * 100 + '%';
			track.style.right =
				endColumn === columns ? '0' : `calc(100% - ${endColumn} * var(--grid-cell-width))`;
			thumbRows = view.thumbRows;
			trackRows = height;
			pageStep = visible / (1 - visible);
			lineStep = pageStep / height;
			if (!drag && queued === undefined) setValue(fraction);
		},
	};
}
