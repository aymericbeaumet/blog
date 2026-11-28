import type { NeovimGrid, GridPosition } from './grid.ts';
import type { Session } from './session.ts';

export function createScroll(grid: NeovimGrid, session: Session, signal: AbortSignal) {
	let horizontal = 0;
	let vertical = 0;
	let point: GridPosition;
	let frame: number | undefined;

	function reset() {
		if (frame !== undefined) cancelAnimationFrame(frame);
		frame = undefined;
		point = undefined;
		horizontal = vertical = 0;
	}

	function dispatch() {
		const dx = Math.trunc(horizontal),
			dy = Math.trunc(vertical);
		if (!dx && !dy) return;
		horizontal -= dx;
		vertical -= dy;
		session.notify('nvim_exec_lua', ["require('blog_workspace').scroll(...)", [...point, dx, dy]]);
	}

	function tick() {
		frame = undefined;
		if (Math.abs(horizontal) >= 1 || Math.abs(vertical) >= 1) {
			dispatch();
			frame = requestAnimationFrame(tick);
		}
	}

	function accumulate(previous: number, delta: number, limit: number) {
		if (previous * delta < 0 && Math.abs(previous) >= 1) previous = 0;
		const value = Math.max(-limit, Math.min(limit, previous + delta));
		// Browser wheel events and scaled DOM rectangles round at different precisions.
		const nearest = Math.round(value);
		return Math.abs(nearest - value) < 0.00001 ? nearest : value;
	}

	function add(dx: number, dy: number, mode: number, target: GridPosition) {
		grid.setNormalCursor(false);
		if (point && (point[0] !== target[0] || point[1] !== target[1])) {
			// Deliver whole rows to their original pane. Sub-cell motion still
			// accumulates when the pointer drifts across cells during a gesture.
			dispatch();
		}
		point = target;
		const cell = grid.metrics();
		const columns = Math.max(1, Math.floor(grid.screen.clientWidth / cell.width));
		const lines = Math.max(1, Math.round(grid.screen.clientHeight / cell.height) - 1);
		if (mode === 0) {
			dx /= cell.width;
			dy /= cell.height;
		} else if (mode === 2) {
			dx *= columns;
			dy *= lines;
		}
		// A brief burst may queue up to a screenful. Reversing the gesture or
		// pressing a key takes effect without draining a long animation first.
		horizontal = accumulate(horizontal, dx, columns);
		vertical = accumulate(vertical, dy, lines);
		// Browser wheel and touch streams already include the device's momentum.
		// Send the leading movement immediately and coalesce the rest of each frame.
		if (frame === undefined && (Math.abs(horizontal) >= 1 || Math.abs(vertical) >= 1)) {
			dispatch();
			frame = requestAnimationFrame(tick);
		}
	}

	signal.addEventListener('abort', reset, { once: true });
	return {
		add,
		finish() {
			// Preserve wheel events received before a key or pointer press.
			if (point) dispatch();
			reset();
		},
	};
}
