import { createMemoryFileSystem, isHomePath } from './filesystem.ts';
import type { ShellFileSystem, WorkspaceEntry } from './filesystem.ts';

export { isHomePath };
export function assetView(asset: { mediaType: string; previewUrl?: string }) {
	if (asset.previewUrl) return 'image';
	if (
		/^(?:text\/|application\/(?:json|xml|javascript|toml|yaml|[^/;]+\+(?:json|xml))(?:;|$))/i.test(
			asset.mediaType,
		)
	)
		return 'text';
	return 'external';
}

const prefix = 'aymeric.nvim.file.v1/';
const oldPrefix = 'tmax.nvim.file.v1/';

function loadWorkspace(
	files: Record<string, string>,
	onMessage: (message: string) => void,
	legacyPaths: Record<string, string> = {},
) {
	const contents = new Map(Object.entries(files));
	try {
		const pendingMoves = new Map<string, string>();
		const savedAt = (path: string) => pendingMoves.get(path) ?? localStorage.getItem(prefix + path);
		for (const key of Object.keys(localStorage)) {
			const from = key.startsWith(oldPrefix) ? oldPrefix : key.startsWith(prefix) ? prefix : null;
			if (!from) continue;
			const path = key.slice(from.length);
			let relative = Object.hasOwn(legacyPaths, path) ? legacyPaths[path] : path;
			if (!isHomePath(relative)) continue;
			const value = localStorage.getItem(key);
			if (value === null) continue;
			const canonical = prefix + relative;
			// Retain both personal copies if a visitor has edited the old and new names.
			const saved = savedAt(relative);
			if (canonical !== key && saved !== null && saved !== value) {
				let n = 1;
				const previous = relative;
				let occupied: string | null;
				do {
					relative = (n === 1 ? 'recovered' : 'recovered-' + n) + '/' + previous;
					occupied = savedAt(relative);
					n++;
				} while (occupied !== null && occupied !== value);
			}
			contents.set(relative, value);
			if (prefix + relative !== key) {
				// A quota error must not remove the old copy or prevent mounting it.
				try {
					localStorage.setItem(prefix + relative, value);
					localStorage.removeItem(key);
				} catch {
					pendingMoves.set(relative, value);
					onMessage('Loaded your saved file. Browser storage could not update its location.');
				}
			}
		}
	} catch {
		onMessage('Browser storage is unavailable. Files will last for this session.');
	}
	const encoder = new TextEncoder();
	return [...contents]
		.filter(([path]) => isHomePath(path))
		.map(([path, text]) => ({
			path,
			data: encoder.encode(text),
		}));
}

function persistFile(
	path: string,
	contents: string,
	originals: Record<string, string>,
	onMessage: (message: string) => void,
) {
	if (!isHomePath(path)) return;
	try {
		if (Object.hasOwn(originals, path) && contents === originals[path]) {
			localStorage.removeItem(prefix + path);
		} else {
			localStorage.setItem(prefix + path, contents);
		}
		onMessage('Saved ~aymeric/' + path + ' in this browser.');
		return true;
	} catch {
		onMessage('Saved for this session only. Browser storage is full or unavailable.');
		return false;
	}
}

export function createGuestFileSystem(
	files: Record<string, string>,
	media: { path: string; url: string; mediaType: string; previewUrl?: string; size: number }[],
	legacyPaths: Record<string, string>,
	onMessage: (message: string) => void,
) {
	const opaque = new Set(
		media.filter((asset) => assetView(asset) !== 'text').map((asset) => asset.path),
	);
	let idle: ReturnType<typeof createMemoryFileSystem>;
	let native: ShellFileSystem;
	let notifyChange: (path: string) => Promise<unknown>;
	function offline() {
		if (idle) return idle;
		const loaded = loadWorkspace(files, onMessage, legacyPaths);
		const published = new Set([...Object.keys(files), ...media.map((asset) => asset.path)]);
		const ancestors = (path: string) =>
			[...path.matchAll(/\//g)].map((slash) => path.slice(0, slash.index));
		const dirs = new Set([...published, ...loaded.map((file) => file.path)].flatMap(ancestors));
		const entries: WorkspaceEntry[] = loaded.filter(({ path }) => {
			if (opaque.has(path)) return false;
			if (
				published.has(path) ||
				(!dirs.has(path) && !ancestors(path).some((p) => published.has(p)))
			)
				return true;
			// An older private filename can become a published directory in a later release.
			// Keep its stored copy intact and allow the rest of the workspace to load.
			onMessage('Saved file conflicts with the workspace and was left in browser storage: ' + path);
			return false;
		});
		const mounted = new Set(entries.map((file) => file.path));
		for (const asset of media) {
			if (mounted.has(asset.path)) continue;
			entries.push({
				path: asset.path,
				sourceUrl: new URL(asset.url, document.baseURI).href,
				size: asset.size,
				editable: !opaque.has(asset.path),
			});
		}
		return (idle = createMemoryFileSystem(entries));
	}
	function persist(path: string, text: string) {
		if (!opaque.has(path)) return persistFile(path, text, files, onMessage);
	}
	return {
		directory: (path: string) => (native || offline()).directory(path),
		read: (path: string) => (native || offline()).read(path),
		async write(path: string, text: string, append = false) {
			const fs = native || offline();
			await fs.write(path, text, append);
			persist(path, append ? await fs.read(path) : text);
			if (native) await notifyChange(path);
		},
		async mkdir(path: string, parents = false) {
			await (native || offline()).mkdir(path, parents);
			if (native) await notifyChange(path);
		},
		mount: () => offline().snapshot(),
		attach(filesystem: ShellFileSystem, changed: (path: string) => Promise<unknown>) {
			native = filesystem;
			notifyChange = changed;
			idle = undefined;
		},
		detach(entries?: WorkspaceEntry[]) {
			if (entries) idle = createMemoryFileSystem(entries);
			native = notifyChange = undefined;
		},
		persist,
	};
}
