import type { CellMetrics, ImageFrame, ImageRun, NeovimGrid } from './grid.js';

export interface WorkspaceImage {
	path: string;
	url: string;
	sourceUrl: string;
	alt: string;
	width: number;
	height: number;
}
interface ImageLayout {
	asset: WorkspaceImage;
	caption?: string;
	link?: string;
	width: number;
	height: number;
}
interface FrameImage {
	slot: number;
	row: number;
	column: number;
	runs: ImageRun[];
}
interface Layer {
	slot: number;
	row: number;
	column: number;
	element: HTMLImageElement;
}
interface ImageSession {
	call(method: string, params: unknown[]): Promise<unknown>;
}
export interface ImageView {
	notify(method: string, params: unknown[]): void;
	dispose(): void;
}

// The external line grid already contains the composited result of floats,
// folds, splits and scrolling. Paint only the fragments Neovim left visible.
function clip(runs: ImageRun[], layout: ImageLayout, cell: CellMetrics): string {
	if (runs.length === layout.height && runs.every((r) => r.x === 0 && r.width === layout.width))
		return '';
	const paths: string[] = [];
	for (let i = 0; i < runs.length; i++) {
		const start = runs[i];
		let end = start;
		while (
			runs[i + 1]?.x === start.x &&
			runs[i + 1].width === start.width &&
			runs[i + 1].y === end.y + 1
		)
			end = runs[++i];
		paths.push(
			`M${start.x * cell.width} ${start.y * cell.height}H${(start.x + start.width) * cell.width}V${(end.y + 1) * cell.height}H${start.x * cell.width}Z`,
		);
	}
	return 'path("' + paths.join(' ') + '")';
}

export async function attachImages({
	session,
	grid,
	images,
	channel,
}: {
	session: ImageSession;
	grid: NeovimGrid;
	images: WorkspaceImage[];
	channel: number;
}): Promise<ImageView> {
	const assets = new Map(images.map((asset) => [asset.path, asset]));
	const layouts = new Map<number, ImageLayout>();
	const decoded = new Map<string, HTMLImageElement>();
	let layers: Layer[] = [];
	let lastFrame: ImageFrame = [];
	let cell = grid.metrics();

	function element(asset: WorkspaceImage): HTMLImageElement | undefined {
		const url = new URL(asset.url, location.href);
		if (url.origin !== location.origin) return;
		let image = decoded.get(url.href);
		if (!image) {
			image = new Image();
			image.className = 'nvim-image';
			image.draggable = false;
			image.alt = asset.alt;
			image.decoding = 'async';
			image.src = url.href;
			// Keep recently viewed originals decoded for scrolling back and picker close.
			void image.decode().catch(() => {});
			if (decoded.size >= 12) decoded.delete(decoded.keys().next().value!);
		}
		decoded.delete(url.href);
		decoded.set(url.href, image);
		return image.isConnected ? (image.cloneNode() as HTMLImageElement) : image;
	}
	function paint(frame: ImageFrame) {
		lastFrame = frame;
		const nextCell = grid.metrics();
		if (cell.width !== nextCell.width || cell.height !== nextCell.height) {
			cell = nextCell;
			void session
				.call('nvim_exec_lua', ["require('blog.images').resize(...)", [cell]])
				.catch(() => {});
		}
		const placements = new Map<string, FrameImage>();
		for (const row of frame) {
			if (!row) continue;
			for (const run of row) {
				if (!layouts.has(run.slot)) continue;
				const row = run.row - run.y,
					column = run.column - run.x;
				const key = run.slot + '/' + row + '/' + column;
				let image = placements.get(key);
				if (!image) {
					image = { slot: run.slot, row, column, runs: [] };
					placements.set(key, image);
				}
				image.runs.push(run);
			}
		}
		const old = new Set(layers);
		layers = [];
		for (const placement of placements.values()) {
			const layout = layouts.get(placement.slot)!;
			const candidates = [...old].filter((layer) => layer.slot === placement.slot);
			const previous =
				candidates.find(
					(layer) => layer.row === placement.row && layer.column === placement.column,
				) ?? candidates[0];
			const img = previous?.element ?? element(layout.asset);
			if (!img) continue;
			if (previous) old.delete(previous);
			const alt = layout.caption ?? layout.asset.alt;
			if (img.alt !== alt) img.alt = alt;
			const link =
				layout.caption === undefined ? '' : layout.link || layout.asset.sourceUrl + '?raw=1';
			if (img.title !== link) {
				img.classList.toggle('nvim-link', !!link);
				if (link) img.title = link;
				else img.removeAttribute('title');
			}
			Object.assign(img.style, {
				left: placement.column * cell.width + 'px',
				top: placement.row * cell.height + 'px',
				width: layout.width * cell.width + 'px',
				height: layout.height * cell.height + 'px',
				clipPath: clip(placement.runs, layout, cell),
			});
			if (!img.isConnected) grid.screen.append(img);
			layers.push({
				slot: placement.slot,
				row: placement.row,
				column: placement.column,
				element: img,
			});
		}
		for (const layer of old) layer.element.remove();
	}
	await session.call('nvim_exec_lua', [
		"require('blog.images').setup(...)",
		[channel, images, cell],
	]);
	const stop = grid.observeImages(paint);
	return {
		notify(method, params) {
			if (method !== 'workspace_image_layout') return;
			const [slot, path, width, height, caption, link] = params;
			if (typeof slot !== 'number') return;
			const asset = typeof path === 'string' ? assets.get(path) : undefined;
			if (asset && typeof width === 'number' && typeof height === 'number')
				layouts.set(slot, {
					asset,
					width,
					height,
					caption: typeof caption === 'string' ? caption : undefined,
					link: typeof link === 'string' ? link : undefined,
				});
			else layouts.delete(slot);
			paint(lastFrame);
		},
		dispose() {
			stop();
			for (const { element } of layers) element.remove();
			decoded.clear();
			layouts.clear();
		},
	};
}
