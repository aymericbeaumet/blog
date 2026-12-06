export type GridPosition = [row: number, column: number];
export interface CellMetrics {
	width: number;
	height: number;
}
export interface ImageRun {
	slot: number;
	row: number;
	column: number;
	x: number;
	y: number;
	width: number;
}
export type ImageFrame = ReadonlyArray<ReadonlyArray<ImageRun>>;
type Cell = [string, number] | null;
type Highlight = {
	url?: string;
	foreground?: number;
	background?: number;
	reverse?: boolean;
	bold?: boolean;
	italic?: boolean;
	underline?: boolean;
	undercurl?: boolean;
};
// The image backend names each cell of a picture with a private-use character.
const imageStride = 128,
	imageHeight = 48;
const interactions = new Map([
	['BlogHomePath', 'nvim-action'],
	['BlogArticleTitle', 'nvim-article-title'],
	['BlogPickerEntry', 'nvim-action'],
	['WinSeparator', 'nvim-divider'],
]);
function interactionClass(url: string, groups: { ui_name?: string; hi_name?: string }[]) {
	if (url.startsWith('~aymeric/')) return 'nvim-tree-entry';
	if (url.startsWith('telescope:')) return 'nvim-action nvim-picker-entry';
	for (let i = groups.length - 1; i >= 0; i--) {
		const group = groups[i];
		const tag = group.hi_name?.match(/^BlogTag(\d+)$/);
		if (tag) return (url ? 'nvim-link ' : '') + 'nvim-tag tag-' + tag[1];
		const name = interactions.get(group.hi_name ?? '') || interactions.get(group.ui_name ?? '');
		if (name) return name;
	}
	if (url) return 'nvim-link';
	return '';
}
interface GridCalls {
	grid_resize: [number, number, number];
	grid_clear: [number];
	grid_line: [number, number, number, [string, number?, number?][]];
	grid_cursor_goto: [number, number, number];
	grid_scroll: [number, number, number, number, number, number, number];
	hl_attr_define: [number, Highlight, Highlight, { ui_name?: string; hi_name?: string }[]];
	mode_change: [string, number];
	suspend: [];
	flush: [];
}
type GridEvent = { [K in keyof GridCalls]: [K, GridCalls[K]] }[keyof GridCalls];
export type RedrawBatch = { [K in keyof GridCalls]: [K, ...GridCalls[K][]] }[keyof GridCalls];
export type NeovimGrid = ReturnType<typeof createGrid>;

// Neovim's ext_linegrid protocol sends sparse changes and a flush after each frame.
export function createGrid(
	host: HTMLElement,
	onMode: (mode: string) => void,
	onSuspend: () => void,
) {
	const screen = document.createElement('div');
	screen.className = 'nvim-grid';
	screen.dataset.mode = 'normal';
	screen.style.cssText =
		'position:relative;width:100%;height:100%;white-space:pre;overflow:hidden;font-variant-ligatures:none;letter-spacing:0;user-select:none;touch-action:none;';
	const input = document.createElement('textarea');
	input.setAttribute(
		'aria-label',
		'Neovim editor. Press Escape for normal mode. Shift+Escape leaves the editor.',
	);
	input.autocapitalize = 'off';
	input.autocomplete = 'off';
	input.spellcheck = false;
	input.style.cssText =
		'position:absolute;opacity:0;width:1px;height:1em;min-height:0;padding:0;border:0;resize:none;font:inherit;';
	const titleMeasure = document.createElement('canvas').getContext('2d');
	if (titleMeasure) titleMeasure.font = '100px Georgia, serif';
	const probe = document.createElement('span');
	probe.style.cssText = 'display:inline-block;position:absolute;visibility:hidden;font:inherit;';
	probe.textContent = '0'.repeat(64);
	const rows = document.createElement('div');
	rows.setAttribute('aria-hidden', 'true');
	rows.style.display = 'grid';
	screen.append(probe, rows, input);
	host.append(screen);

	const highlights = new Map<
		number,
		{ css: string; url: string; interaction: string; section: string; preview: boolean }
	>();
	type RenderedSpan = {
		element: HTMLSpanElement;
		text: Text;
		css: string;
		url: string;
		section: string;
	};
	const rendered: RenderedSpan[][] = [];
	const flashDuration = 650;
	let flashedSections = new Set<string>();
	let flashedAt = 0;
	function updateSectionFlash(element: HTMLElement, section: string) {
		element
			.getAnimations()
			.find((animation) => animation.id === 'section-flash')
			?.cancel();
		const elapsed = performance.now() - flashedAt;
		if (!flashedSections.has(section) || elapsed >= flashDuration) return;
		const accent = { color: '#fff', backgroundColor: '#39424d' };
		const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
		const frames = reducedMotion ? [accent, accent] : [accent, { ...accent, offset: 0.4 }, {}];
		const animation = element.animate(frames, { duration: flashDuration, easing: 'ease-out' });
		animation.id = 'section-flash';
		animation.currentTime = elapsed;
	}
	const imageSlots = new Map<number, number>();
	const nonText = new Set<number>();
	const imageRows: ImageRun[][] = [];
	let onImages: ((rows: ImageFrame) => void) | undefined;
	let imagesChanged = false;
	const dirty = new Set<number>();
	let grid: Cell[][] = [],
		width = 80,
		height = 24;
	let cursorRow = 0,
		cursorCol = 0,
		mode = 'normal';
	let cellWidth = 9,
		cellHeight = 22;
	let waitingForLines = false;
	let geometry:
		| {
				columns: number;
				count: number;
				naturalWidth: number;
				fontSize: string;
				pixelWidth: number;
				pixelHeight: number;
		  }
		| undefined;
	let appliedGeometry: typeof geometry;
	function applyGeometry() {
		if (
			geometry === appliedGeometry ||
			!geometry ||
			geometry.columns !== width ||
			geometry.count !== height
		)
			return;
		appliedGeometry = geometry;
		const { columns, count, naturalWidth, fontSize, pixelWidth, pixelHeight } = geometry;
		// A transform resamples every glyph as the visitor drags the window.
		// Keep its native advance and extend the last cell's paint to the edge.
		cellWidth = naturalWidth;
		cellHeight = pixelHeight / count;
		host.style.setProperty('--grid-cell-width', cellWidth + 'px');
		host.style.setProperty(
			'--grid-remainder',
			Math.max(0, pixelWidth - columns * cellWidth) + 'px',
		);
		rows.style.width = pixelWidth + 'px';
		rows.style.gridTemplateColumns = columns * cellWidth + 'px';
		rows.style.gridTemplateRows = `repeat(${count}, minmax(0, 1fr))`;
		rows.style.height = pixelHeight + 'px';
		rows.style.setProperty('--terminal-size', fontSize);
		rows.style.fontSize = fontSize;
		placeInput();
	}
	function size(): [columns: number, rows: number] {
		const rect = probe.getBoundingClientRect();
		if (!host.clientWidth || !host.clientHeight || !rect.width || !rect.height)
			return [width, height];
		const naturalWidth = rect.width / 64;
		const columns = Math.max(12, Math.floor(host.clientWidth / naturalWidth));
		const count = Math.max(3, Math.floor(host.clientHeight / rect.height));
		geometry = {
			columns,
			count,
			naturalWidth,
			fontSize: getComputedStyle(probe).fontSize,
			pixelWidth: host.clientWidth,
			pixelHeight: host.clientHeight,
		};
		if (!waitingForLines) applyGeometry();
		return [columns, count];
	}
	function position(x: number, y: number): GridPosition {
		const rect = screen.getBoundingClientRect();
		return [
			Math.max(0, Math.min(height - 1, Math.floor((y - rect.top) / cellHeight))),
			Math.max(0, Math.min(width - 1, Math.floor((x - rect.left) / cellWidth))),
		];
	}
	function emptyRow(): Cell[] {
		return Array(width).fill(null);
	}
	function clear() {
		imageRows.length = 0;
		imagesChanged = true;
		grid = Array.from({ length: height }, (_, row) => {
			dirty.add(row);
			return emptyRow();
		});
	}
	function scroll(
		top: number,
		bottom: number,
		left: number,
		right: number,
		amount: number,
		across: number,
	) {
		// Read each source row before overwriting it. copyWithin handles overlap
		// horizontally when Neovim scrolls a region within a single line.
		const fromLeft = Math.max(left, left - across);
		const until = Math.min(right, right - across);
		for (let index = 0; index < bottom - top; index++) {
			const row = amount < 0 ? bottom - 1 - index : top + index;
			const from = row + amount;
			const target = grid[row];
			if (from < top || from >= bottom || fromLeft >= until) target.fill(null, left, right);
			else {
				if (from === row) target.copyWithin(fromLeft, fromLeft + across, until + across);
				else for (let col = fromLeft; col < until; col++) target[col] = grid[from][col + across];
				target.fill(null, left, fromLeft);
				target.fill(null, until, right);
			}
			dirty.add(row);
		}
	}
	function draw(row: number) {
		const node = rows.children[row];
		if (!node || !grid[row]) return;
		const spans = (rendered[row] ??= []);
		const runs: ImageRun[] = [];
		let index = 0,
			runStart = 0,
			previousId = 0,
			previousCursor = false,
			textRun = '';
		let treePath = '';
		let pickerEntry = '';
		function writeSpan(
			id: number,
			cursor: boolean,
			text: string,
			start: number,
			end: number,
			wrapPadding = false,
		) {
			let attrs = highlights.get(id);
			const next =
				start === 0 && !attrs?.interaction && !text.trim()
					? highlights.get(grid[row][end]?.[1])
					: undefined;
			const inset = next?.interaction === 'nvim-tree-entry';
			if (inset) attrs = next;
			// Separate the explorer's vertical divider from adjacent blank WinSeparator cells.
			if (!wrapPadding && attrs?.interaction === 'nvim-divider' && text !== '▏') {
				const bar = text.indexOf('▏');
				if (bar >= 0) {
					if (bar > 0) writeSpan(id, cursor, text.slice(0, bar), start, start + bar, true);
					writeSpan(id, cursor, '▏', start + bar, start + bar + 1);
					if (bar + 1 < text.length)
						writeSpan(id, cursor, text.slice(bar + 1), start + bar + 1, end, true);
					return;
				}
			}
			// Neovim stretches a breakable space to the window edge. Keep those
			// cells outside the link's hit area and the heading's highlight.
			if (
				!wrapPadding &&
				(attrs?.interaction === 'nvim-link' || attrs?.section) &&
				text.endsWith('  ')
			) {
				const label = text.replace(/ +$/, '');
				const paddingStart = end - (text.length - label.length);
				if (label) writeSpan(id, cursor, label, start, paddingStart);
				writeSpan(id, cursor, text.slice(label.length), paddingStart, end, true);
				return;
			}
			// Glyph advances can differ from terminal cell widths, particularly for box drawing.
			let css =
				(attrs?.css ?? '') +
				`;left:${(100 * start) / width}%;--run-width:${(100 * (end - start)) / width}%`;
			if (attrs?.interaction === 'nvim-article-title' && titleMeasure) {
				const advance = titleMeasure.measureText(text.trimEnd()).width;
				if (advance) css += `;--title-fit:${(100 * (end - start)) / advance}ch`;
			}
			if (wrapPadding) css += ';text-decoration:none';
			if (cursor)
				css += mode.startsWith('insert')
					? ';box-shadow:inset 2px 0 #f5b96c'
					: ';background-color:#f5b96c;color:#181a1b';
			let url = wrapPadding ? '' : (attrs?.url ?? '');
			let interaction = inset ? 'nvim-tree-space' : wrapPadding ? '' : (attrs?.interaction ?? '');
			// nvim-tree activates the full row, including the inset and space after the name.
			if (treePath && !interaction && !text.trim()) {
				url = treePath;
				interaction = 'nvim-tree-space';
			}
			treePath = interaction === 'nvim-tree-entry' || interaction === 'nvim-tree-space' ? url : '';
			// Telescope activates each result across its full row up to the right frame.
			if (pickerEntry && !interaction && !text.trim()) {
				url = pickerEntry;
				interaction = 'nvim-action nvim-picker-entry';
			}
			pickerEntry = url.startsWith('telescope:') ? url : '';
			if (interaction === 'nvim-divider' && text !== '▏') {
				interaction = /^▔+$/.test(text) ? 'nvim-row-divider' : '';
			}
			const className = attrs?.preview
				? interaction
					? interaction + ' nvim-picker-preview'
					: 'nvim-picker-preview'
				: interaction;
			// Keep interactive spans tied to their DOM node when earlier runs on the row
			// appear or disappear, so hover, tooltips, flashes, and clicks never drift.
			let span = spans[index];
			if (!span || span.url !== url || span.element.className !== className) {
				const match = spans.findIndex(
					(candidate, candidateIndex) =>
						candidateIndex >= index &&
						candidate.url === url &&
						candidate.element.className === className,
				);
				if (match >= 0) {
					[span] = spans.splice(match, 1);
					spans.splice(index, 0, span);
					node.insertBefore(span.element, spans[index + 1]?.element ?? null);
				} else {
					const element = document.createElement('span');
					const textNode = document.createTextNode('');
					element.append(textNode);
					node.insertBefore(element, span?.element ?? null);
					span = { element, text: textNode, css: '', url: '', section: '' };
					spans.splice(index, 0, span);
				}
			}
			index++;
			if (span.css !== css) {
				span.element.style.cssText = css;
				span.css = css;
			}
			if (span.element.className !== className) span.element.className = className;
			const section = wrapPadding ? '' : (attrs?.section ?? '');
			if (span.section !== section) {
				if (flashedSections.has(section) || flashedSections.has(span.section))
					updateSectionFlash(span.element, section);
				span.section = section;
			}
			if (span.url !== url) {
				if (url.startsWith('telescope:')) {
					span.element.dataset.entry = url.slice('telescope:'.length);
					span.element.removeAttribute('title');
				} else {
					delete span.element.dataset.entry;
					if (url) span.element.title = url;
					else span.element.removeAttribute('title');
				}
				span.url = url;
			}
			if (span.text.data !== text) span.text.data = text;
		}
		const paintCursor = row === cursorRow && !mode.startsWith('normal');
		for (let col = 0; col < width; col++) {
			const cell = grid[row][col];
			const text = cell?.[0] ?? ' ';
			const id = cell?.[1] ?? 0;
			// The image backend encodes source-cell coordinates in its virtual lines.
			// A float or scroll removes exactly the cells covered in this frame.
			const offset = text.charCodeAt(0) - 0xe000;
			const slot =
				offset >= 0 && offset < imageStride * imageHeight ? imageSlots.get(id) : undefined;
			if (slot !== undefined) {
				const x = offset % imageStride,
					y = Math.floor(offset / imageStride);
				const last = runs[runs.length - 1];
				if (
					last &&
					last.slot === slot &&
					last.y === y &&
					last.column + last.width === col &&
					last.x + last.width === x
				)
					last.width++;
				else runs.push({ slot, row, column: col, x, y, width: 1 });
			}
			const cursor = paintCursor && col === cursorCol;
			if (col > 0 && (id !== previousId || cursor !== previousCursor)) {
				writeSpan(previousId, previousCursor, textRun, runStart, col);
				runStart = col;
				textRun = '';
			}
			previousId = id;
			previousCursor = cursor;
			// Smooth scrolling uses NonText chevrons in the gutter of a clipped line.
			textRun += slot !== undefined || (text === '<' && nonText.has(id)) ? ' ' : text;
		}
		writeSpan(previousId, previousCursor, textRun, runStart, width);
		while (spans.length > index) spans.pop()!.element.remove();
		if (runs.length || imageRows[row]?.length) {
			imageRows[row] = runs;
			imagesChanged = true;
		}
	}
	function flush() {
		// Continue consuming every protocol delta, but keep superseded resizes
		// off screen. Dirty rows accumulate until the requested frame arrives.
		if (waitingForLines || (geometry && (width !== geometry.columns || height !== geometry.count)))
			return;
		applyGeometry();
		while (rows.children.length > height) rows.lastChild?.remove();
		if (rendered.length > height) rendered.length = height;
		while (rows.children.length < height) rows.append(document.createElement('div'));
		for (const row of dirty) draw(row);
		dirty.clear();
		placeInput();
		if (imagesChanged) onImages?.(imageRows);
		imagesChanged = false;
	}
	function placeInput() {
		input.style.left = cursorCol * cellWidth + 'px';
		input.style.top = cursorRow * cellHeight + 'px';
	}
	function highlight(attrs: Highlight) {
		const color = (value: number | undefined, fallback: string) =>
			typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffff
				? '#' + value.toString(16).padStart(6, '0')
				: fallback;
		const fg = color(attrs.foreground, 'var(--nvim-fg)');
		const bg = color(attrs.background, 'var(--nvim-bg)');
		return [
			attrs.foreground != null || attrs.reverse ? 'color:' + (attrs.reverse ? bg : fg) : '',
			attrs.background != null || attrs.reverse ? 'background:' + (attrs.reverse ? fg : bg) : '',
			attrs.bold ? 'font-weight:bold' : '',
			attrs.italic ? 'font-style:italic' : '',
			attrs.underline || attrs.undercurl ? 'text-decoration:underline' : '',
		].join(';');
	}
	function redraw(batches: unknown[]) {
		// At the RPC boundary, Neovim groups calls with the same method into a batch.
		for (const [name, ...calls] of batches as RedrawBatch[]) {
			for (const call of calls) {
				const [event, args] = [name, call] as GridEvent;
				switch (event) {
					case 'grid_resize':
						// Neovim flushes the new dimensions before sending any text.
						waitingForLines = true;
						[, width, height] = args;
						clear();
						break;
					case 'grid_clear':
						clear();
						break;
					case 'grid_line': {
						waitingForLines = false;
						const [, row, start, cells] = args;
						let col = start,
							attr = 0;
						for (const [text, id, repeat = 1] of cells) {
							attr = id ?? attr;
							const end = col + repeat;
							grid[row].fill([text, attr], col, end);
							col = end;
						}
						dirty.add(row);
						break;
					}
					case 'grid_cursor_goto':
						dirty.add(cursorRow);
						[, cursorRow, cursorCol] = args;
						dirty.add(cursorRow);
						break;
					case 'grid_scroll':
						scroll(args[1], args[2], args[3], args[4], args[5], args[6]);
						break;
					case 'hl_attr_define': {
						if (args[3]?.some((group) => group.ui_name === 'NonText')) nonText.add(args[0]);
						else nonText.delete(args[0]);
						if (args[1].foreground !== undefined && args[1].foreground >>> 16 === 0x5d)
							imageSlots.set(args[0], args[1].foreground & 0xffff);
						else imageSlots.delete(args[0]);
						const url = args[1].url ?? '';
						const groups = args[3] ?? [];
						const interaction = interactionClass(url, groups);
						const preview = groups.some((group) => group.hi_name === 'BlogPickerPreview');
						const target = groups.find((group) => group.hi_name?.startsWith('BlogSectionTarget'));
						const section = target?.hi_name ?? (url.startsWith('#') ? url : '');
						highlights.set(args[0], {
							css: highlight(args[1]),
							url,
							interaction,
							section,
							preview,
						});
						break;
					}
					case 'mode_change':
						mode = args[0];
						screen.dataset.mode = mode;
						onMode(mode);
						dirty.add(cursorRow);
						break;
					case 'suspend':
						onSuspend();
						break;
					case 'flush':
						flush();
						break;
				}
			}
		}
	}
	return {
		screen,
		input,
		flashSection(fragment: string, target: string) {
			const previous = flashedSections;
			flashedSections = new Set(['#' + fragment, target]);
			flashedAt = performance.now();
			for (const spans of rendered) {
				for (const { element, section } of spans) {
					if (flashedSections.has(section) || previous.has(section))
						updateSectionFlash(element, section);
				}
			}
		},
		size,
		observeSize(callback: () => void) {
			const observer = new ResizeObserver(callback);
			observer.observe(host);
			observer.observe(probe);
			return observer;
		},
		position,
		metrics: (): CellMetrics => ({ width: cellWidth, height: cellHeight }),
		observeImages(observer: (rows: ImageFrame) => void) {
			onImages = observer;
			observer(imageRows);
			return () => {
				onImages = undefined;
			};
		},
		redraw,
		dispose: () => screen.remove(),
	};
}
