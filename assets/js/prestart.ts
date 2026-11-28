import type { PreparedWorker } from '../../src/nvim/session.ts';

export type EditorAssets = DOMStringMap & {
	worker: string;
	wasm: string;
	wasmIntegrity: string;
	runtime: string;
	runtimeIntegrity: string;
	module: string;
	moduleIntegrity: string;
	shell: string;
	shellIntegrity: string;
	fontRegular: string;
	fontBold: string;
};
export interface Prestart {
	runtime: PreparedWorker;
	catalog: Promise<Response>;
}

// The entry script and the workbench are separate bundles, each with its own
// module state. Work begun by the first reaches the second through this slot.
const slot = Symbol.for('aymeric.workspace.prestart');
type Shared = typeof globalThis & { [slot]?: Prestart };

export const editorAssets = () =>
	document.querySelector<HTMLElement>('#nvim-assets').dataset as EditorAssets;

// import() cannot carry a digest. The browser checks one while it preloads a
// module, and import() then takes that module from the document's module map.
const verified = new Map<string, Promise<void>>();
export function preloadModule(url: string, integrity: string) {
	let pending = verified.get(url);
	if (!pending) {
		pending = new Promise<void>((resolve, reject) => {
			const link = document.createElement('link');
			if (!link.relList.supports('modulepreload')) return resolve();
			link.rel = 'modulepreload';
			link.href = url;
			link.integrity = integrity;
			link.addEventListener('load', () => resolve(), { once: true });
			link.addEventListener('error', () => reject(new Error('Could not verify ' + url)), {
				once: true,
			});
			document.head.append(link);
		});
		// A later attempt may succeed once the network returns.
		pending.catch(() => verified.delete(url));
		verified.set(url, pending);
	}
	return pending;
}

// Wait for the verified copy. A failed preload would otherwise leave import()
// free to fetch the module again without a digest.
export function importModule<T>(url: string, integrity: string): Promise<T> {
	return preloadModule(url, integrity).then(() => import(url));
}

export function fetchCatalog() {
	return fetch(document.body.dataset.catalog, { mode: 'same-origin', redirect: 'error' });
}

// The worker downloads, verifies and compiles the runtime on its own, so it
// can overlap the catalog and module requests.
export function prepareWorker(assets: EditorAssets): PreparedWorker {
	const absolute = (url: string) => new URL(url, document.baseURI).href;
	const worker = new Worker(absolute(assets.worker), { type: 'module' });
	const prepared: PreparedWorker = { worker };
	worker.addEventListener(
		'error',
		(event) => {
			prepared.failure = new Error(event.message || 'Could not load Neovim');
		},
		{ once: true },
	);
	worker.postMessage({
		type: 'prepare',
		wasmPath: absolute(assets.wasm),
		wasmIntegrity: assets.wasmIntegrity,
		runtimePath: absolute(assets.runtime),
		runtimeIntegrity: assets.runtimeIntegrity,
	});
	return prepared;
}

// Once the page has chosen Neovim, request everything the editor needs at
// once instead of discovering it one script at a time.
export function prestart() {
	const assets = editorAssets();
	preloadModule(assets.module, assets.moduleIntegrity);
	for (const font of [assets.fontRegular, assets.fontBold]) {
		const link = document.createElement('link');
		link.rel = 'preload';
		link.as = 'font';
		link.type = 'font/woff2';
		link.crossOrigin = 'anonymous';
		link.href = font;
		document.head.append(link);
	}
	const catalog = fetchCatalog();
	// The workbench reports a failed request when it reads the catalog.
	catalog.catch(() => {});
	(globalThis as Shared)[slot] = { runtime: prepareWorker(assets), catalog };
}

export function takePrestart() {
	const shared = globalThis as Shared;
	const early = shared[slot];
	delete shared[slot];
	return early;
}
