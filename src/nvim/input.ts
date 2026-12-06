import type { NeovimGrid, GridPosition } from './grid.ts';
import type { Session } from './session.ts';
import { createScroll } from './scroll.ts';

const namedKeys: Record<string, string> = {
	Escape: 'Esc',
	Tab: 'Tab',
	Backspace: 'BS',
	Enter: 'CR',
	Delete: 'Del',
	ArrowLeft: 'Left',
	ArrowRight: 'Right',
	ArrowUp: 'Up',
	ArrowDown: 'Down',
	Home: 'Home',
	End: 'End',
	PageUp: 'PageUp',
	PageDown: 'PageDown',
	Insert: 'Insert',
	' ': 'Space',
};

// macOS composes characters with Option. Most non-US layouts need it for
// brackets, braces, the pipe and the backslash.
const optionComposes = /^(?:Mac|iP)/.test(navigator.platform);

function keyNotation(event: KeyboardEvent) {
	const { key, ctrlKey, shiftKey, metaKey } = event;
	if (metaKey || event.isComposing || event.getModifierState('AltGraph')) return null;
	if (ctrlKey && shiftKey && ['C', 'V'].includes(key.toUpperCase())) return null;
	const name = namedKeys[key] ?? (/^F\d+$/.test(key) ? key : null);
	if (!name && key.length !== 1) return null;
	// The key already carries the composed character. Named keys keep their chord.
	const altKey = event.altKey && (Boolean(name) || ctrlKey || !optionComposes);
	if (!ctrlKey && !altKey && !name) return key === '<' ? '<lt>' : key;
	const modifiers = (ctrlKey ? 'C-' : '') + (altKey ? 'A-' : '') + (shiftKey && name ? 'S-' : '');
	return '<' + modifiers + (name || (key === '<' ? 'lt' : key)) + '>';
}

// Both answer for an open picker only. A press reports whether the picker took
// it. One press acts there, so the picker drops the rest of a double click.
export interface PickerPointer {
	readonly active: boolean;
	press(row: number, col: number, clicks: number, entry?: number): boolean;
	hover(row: number, col: number): Promise<unknown> | undefined;
}

export function bindInput(
	grid: NeovimGrid,
	session: Session,
	signal: AbortSignal,
	picker: PickerPointer,
	explorerAction: (
		row: number,
		col: number,
		action: 'menu' | 'tab',
		link?: string,
	) => Promise<unknown>,
) {
	const { screen, input, position } = grid;
	const scroll = createScroll(grid, session, signal);
	const listen = <K extends keyof HTMLElementEventMap>(
		node: HTMLElement,
		type: K,
		handler: (event: HTMLElementEventMap[K]) => void,
		options?: AddEventListenerOptions,
	) => node.addEventListener(type, handler, { signal, ...options });
	function newPrompt() {
		let finish: (ready: boolean) => void;
		const ready = new Promise<boolean>((resolve) => {
			finish = resolve;
		});
		return { ready, finish, buffer: 0 };
	}
	let pending: ReturnType<typeof newPrompt> | undefined;
	function release(ready: boolean) {
		const previous = pending;
		pending = undefined;
		previous?.finish(ready);
	}
	// Merge consecutive hovers while the worker is busy. A key between two
	// movements acts on the result the pointer had reached when it was pressed.
	let hoverCell = '';
	type InputMethod = 'nvim_input' | 'nvim_paste';
	const backlog: ({ point: GridPosition } | { method: InputMethod; args: unknown[] })[] = [];
	let hovering = false;
	function drain() {
		while (!hovering && backlog.length && !signal.aborted) {
			const event = backlog.shift()!;
			if ('method' in event) session.notify(event.method, event.args);
			else {
				const request = picker.hover(...event.point);
				if (!request) continue;
				hovering = true;
				request.catch(console.error).finally(() => {
					hovering = false;
					drain();
				});
			}
		}
	}
	function hover(point: GridPosition) {
		const last = backlog.at(-1);
		if (last && 'point' in last) last.point = point;
		else backlog.push({ point });
		drain();
	}
	function send(method: InputMethod, args: unknown[]) {
		if (pending) {
			pending.ready.then((ready) => {
				if (ready) send(method, args);
			});
		}
		// Neovim takes input ahead of a request that it has yet to answer. Let
		// the pointer's row be selected before the key that follows it.
		else if (hovering) backlog.push({ method, args });
		else session.notify(method, args);
	}
	// Directory reads can yield while the previous document still owns input.
	// Preserve browser event order across searches, including Escape then Cmd+K.
	async function openPicker(request: () => Promise<unknown>, keepInputIfSkipped = false) {
		while (pending) await pending.ready;
		const next = (pending = newPrompt());
		try {
			if (!(await request()) && pending === next) release(keepInputIfSkipped);
		} catch (error) {
			if (pending === next) release(false);
			throw error;
		}
	}
	function pickerStatus(state: 'opening' | 'ready' | 'closed', buffer: number) {
		if (state === 'opening') {
			hoverCell = '';
			pending ??= newPrompt();
			pending.buffer = buffer;
		} else if (pending?.buffer === buffer) release(state === 'ready');
	}
	signal.addEventListener('abort', () => release(false), { once: true });
	const keys = (text: string) => send('nvim_input', [text]);
	const mouse = (button, action, point, modifiers = '') =>
		session.notify('nvim_input_mouse', [button, action, modifiers, 0, ...point]);

	const leftArgs = (action: 'press' | 'release' | 'drag', point: GridPosition, clicks = 1) => [
		"require('blog_workspace').left_mouse(...)",
		[action, ...point, clicks],
	];
	const left = (action: 'press' | 'release' | 'drag', point: GridPosition, clicks = 1) =>
		session.notify('nvim_exec_lua', leftArgs(action, point, clicks));

	let dragInFlight = false;
	let pendingDrag: GridPosition;
	function moveSelection(point: GridPosition) {
		if (dragInFlight) {
			pendingDrag = point;
			return;
		}
		dragInFlight = true;
		session
			.call('nvim_exec_lua', leftArgs('drag', point))
			.catch(console.error)
			.finally(() => {
				dragInFlight = false;
				const next = pendingDrag;
				pendingDrag = undefined;
				if (next && !signal.aborted) moveSelection(next);
			});
	}
	// Keep the final position ordered before release, wheel input or a key.
	function flushSelection() {
		if (pendingDrag) left('drag', pendingDrag);
		pendingDrag = undefined;
	}

	// An IME or dead key edits the control until it commits. Chrome and Safari
	// report that final change as still composing, so no later event sends it.
	let composing = false;
	function flushText() {
		if (input.value) keys(input.value.replaceAll('<', '<lt>'));
		input.value = '';
	}
	// Yank through Neovim so the selection reaches TextYankPost and the clipboard.
	// Visual and Select modes share a cursor shape, so Neovim tells them apart.
	function copySelection() {
		if (!screen.dataset.mode?.startsWith('visual')) return false;
		session.notify('nvim_exec_lua', ["require('blog_workspace').copy_selection()", []]);
		return true;
	}

	function handleKey(event: KeyboardEvent) {
		flushSelection();
		if (event.key === 'Escape' && event.shiftKey && !event.ctrlKey && !event.metaKey) {
			event.preventDefault();
			keys('<Esc>');
			document.querySelector<HTMLAnchorElement>('a.skip')?.focus({ preventScroll: true });
			return;
		}
		scroll.finish();
		// Keep committed text ahead of the key that follows it.
		if (!composing && !event.isComposing) flushText();
		const terminalCopy =
			event.ctrlKey &&
			event.shiftKey &&
			!event.altKey &&
			!event.metaKey &&
			event.key.toUpperCase() === 'C';
		if (terminalCopy && copySelection()) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		const notation = keyNotation(event);
		if (notation === null) return;
		event.preventDefault();
		event.stopPropagation();
		keys(notation);
	}
	listen(input, 'keydown', handleKey);
	// Returning from browser chrome or a popup can leave focus on the page body.
	// Resume the same native command line without stealing focus from a real control.
	document.addEventListener(
		'keydown',
		(event) => {
			if (
				(event.target === document.body || event.target === document.documentElement) &&
				document.body.classList.contains('editing') &&
				!document.querySelector('dialog[open]') &&
				event.key !== 'Tab'
			) {
				input.focus({ preventScroll: true });
				handleKey(event);
			}
		},
		{ signal },
	);
	listen(input, 'input', (event) => {
		if (!(event as InputEvent).isComposing) flushText();
	});
	listen(input, 'compositionstart', () => {
		composing = true;
	});
	listen(input, 'compositionend', () => {
		composing = false;
		// Some IMEs update the control after this event. Read it once they have,
		// unless the next syllable has already started another composition.
		setTimeout(() => {
			if (!composing && !signal.aborted) flushText();
		}, 0);
	});
	// The browser's copy command (⌘C or the Edit menu) carries no Neovim key.
	listen(input, 'copy', (event) => {
		flushSelection();
		if (copySelection()) event.preventDefault();
	});
	listen(input, 'paste', (event) => {
		const text = event.clipboardData?.getData('text/plain');
		if (text == null) return;
		event.preventDefault();
		send('nvim_paste', [text, true, -1]);
	});

	let pointer, touchY, touchOrigin, moved, handledPointer;
	let lastTap = 0,
		lastTapCell = '';
	let dragCell: GridPosition;
	let tagId = 0;
	let linkTarget = '';
	let pickerEntry: number | undefined;
	let dividerSize: number | undefined;
	let dividerAxis: 'column' | 'row';
	const dividerCoordinate = (point: GridPosition) => point[dividerAxis === 'column' ? 1 : 0];
	let sentSize: number;
	let resizing = false;
	const resizeArgs = (size: number) => [
		"require('blog_workspace').resize_tree(...)",
		[dividerAxis, size],
	];
	function moveDivider() {
		if (resizing || dividerSize === undefined || dividerSize === sentSize) return;
		// Keep one resize in flight while dragging. The next redraw uses the
		// latest pointer position even if rendering took more than one frame.
		resizing = true;
		sentSize = dividerSize;
		session
			.call('nvim_exec_lua', resizeArgs(sentSize))
			.catch(console.error)
			.finally(() => {
				resizing = false;
				if (!signal.aborted) moveDivider();
			});
	}
	// A press on a result opens it and closes the picker. The rest of a double
	// click or tap went to that picker, not to the page that it uncovered.
	let pickerPress = false;
	function press(point: GridPosition, clicks = 1) {
		pickerPress = picker.press(...point, clicks, pickerEntry) || (clicks > 1 && pickerPress);
		handledPointer = pickerPress;
		if (handledPointer) return;
		handledPointer = tagId > 0;
		if (tagId) {
			const id = tagId;
			openPicker(
				() =>
					session.call('nvim_exec_lua', ["return require('blog_workspace').open_tag(...)", [id]]),
				true,
			).catch(console.error);
		} else if (!linkTarget) left('press', point, clicks);
	}
	// Neovim resolved a link's address when it painted the label.
	const linkAt = (target: EventTarget | null) =>
		target instanceof Element && screen.dataset.mode?.startsWith('normal')
			? target.closest<HTMLElement>('.nvim-link')?.title || ''
			: '';
	listen(screen, 'pointerdown', (event) => {
		// As on any page, a modifier or the middle button asks for another tab.
		const middle = event.button === 1;
		if (pointer != null || (event.button !== 0 && !middle)) return;
		if (middle || event.shiftKey || event.metaKey || event.ctrlKey) {
			event.preventDefault();
			input.focus({ preventScroll: true });
			const point = position(event.clientX, event.clientY);
			const link = linkAt(event.target);
			if (link) {
				session.notify('nvim_exec_lua', [
					"require('blog_workspace').follow_link(...)",
					[link, true],
				]);
				return;
			}
			explorerAction(...point, 'tab')
				.then((handled) => {
					if (!handled && !middle) {
						mouse('left', 'press', point);
						mouse('left', 'release', point);
					}
				})
				.catch(console.error);
			return;
		}
		pointer = event.pointerId;
		scroll.finish();
		touchOrigin = position(event.clientX, event.clientY);
		// Touch events can target neighboring text. Use the cell under the fingertip.
		const target =
			event.pointerType === 'touch'
				? document.elementFromPoint(event.clientX, event.clientY)
				: event.target;
		pickerEntry =
			target instanceof HTMLElement ? Number(target.dataset.entry) || undefined : undefined;
		// The link's row can move between this frame and the native processing
		// of the release.
		linkTarget = linkAt(target);
		const tag =
			!linkTarget &&
			target instanceof Element &&
			screen.dataset.mode?.startsWith('normal') &&
			target.closest('.nvim-tag');
		tagId = tag ? Number(tag.className.match(/\btag-(\d+)\b/)?.[1]) || 0 : 0;
		dragCell = touchOrigin;
		touchY = event.clientY;
		moved = false;
		const handle = target instanceof Element && target.closest('.nvim-divider, .nvim-row-divider');
		if (handle) {
			dividerAxis = handle.classList.contains('nvim-row-divider') ? 'row' : 'column';
			screen.dataset.resizing = dividerAxis;
			event.preventDefault();
			dividerSize = sentSize = dividerCoordinate(touchOrigin);
			input.focus({ preventScroll: true });
		}
		screen.setPointerCapture(pointer);
	});
	// MouseEvent.detail is the platform's click count. PointerEvent.detail is
	// always zero, even for the second press of a double-click.
	listen(screen, 'mousedown', (event) => {
		if (pointer == null || event.button !== 0 || dividerSize !== undefined) return;
		event.preventDefault();
		input.focus({ preventScroll: true });
		const point = position(event.clientX, event.clientY);
		press(point, event.detail);
	});
	listen(screen, 'pointermove', (event) => {
		if (pointer == null && event.pointerType === 'mouse') {
			if (!picker.active) return;
			const point = position(event.clientX, event.clientY);
			const cell = point.join();
			if (cell === hoverCell) return;
			hoverCell = cell;
			hover(point);
			return;
		}
		if (event.pointerId !== pointer || handledPointer) return;
		const point = position(event.clientX, event.clientY);
		if (dividerSize !== undefined) {
			dividerSize = dividerCoordinate(point);
			moveDivider();
			return;
		}
		if (event.pointerType === 'touch') {
			const delta = touchY - event.clientY;
			if (!moved && Math.abs(delta) < 6) return;
			moved = true;
			touchY = event.clientY;
			scroll.add(0, delta, 0, touchOrigin);
		} else if (point[0] !== dragCell[0] || point[1] !== dragCell[1]) {
			if (linkTarget) {
				linkTarget = '';
				left('press', touchOrigin);
			}
			dragCell = point;
			moveSelection(point);
		}
	});
	listen(screen, 'pointerup', (event) => {
		if (event.pointerId !== pointer) return;
		flushSelection();
		const point = position(event.clientX, event.clientY);
		if (dividerSize !== undefined) {
			const size = dividerCoordinate(point);
			if (sentSize !== size) session.notify('nvim_exec_lua', resizeArgs(size));
			dividerSize = undefined;
			pointer = null;
			return;
		}
		if (event.pointerType === 'touch' && !moved) {
			input.focus({ preventScroll: true });
			// A touch carries no click count. Two taps on a cell make a double tap.
			const cell = point.join();
			const again = event.timeStamp - lastTap < 400 && cell === lastTapCell;
			lastTap = again ? 0 : event.timeStamp;
			lastTapCell = cell;
			press(point, again ? 2 : 1);
		}
		if (!handledPointer && (event.pointerType !== 'touch' || !moved)) {
			if (linkTarget)
				session.notify('nvim_exec_lua', [
					"require('blog_workspace').follow_link(...)",
					[linkTarget],
				]);
			else left('release', point);
		}
		pointer = null;
		handledPointer = false;
	});
	listen(screen, 'contextmenu', (event) => {
		flushSelection();
		event.preventDefault();
		input.focus({ preventScroll: true });
		const point = position(event.clientX, event.clientY);
		if (!picker.active && !pending) {
			const link = linkAt(event.target);
			// Some targets have no menu, for example text being edited in Insert mode.
			openPicker(() => explorerAction(...point, 'menu', link), true).catch(console.error);
		}
	});
	listen(screen, 'lostpointercapture', () => {
		delete screen.dataset.resizing;
		flushSelection();
		dividerSize = undefined;
		pointer = null;
		handledPointer = false;
	});
	listen(
		screen,
		'wheel',
		(event) => {
			const { deltaMode, deltaX, deltaY } = event;
			if (event.ctrlKey || (!deltaX && !deltaY)) return;
			event.preventDefault();
			flushSelection();
			scroll.add(deltaX, deltaY, deltaMode, position(event.clientX, event.clientY));
		},
		{ passive: false },
	);
	return { openPicker, pickerStatus };
}
