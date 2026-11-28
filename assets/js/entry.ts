import { prestart } from './prestart.ts';
import { selectAssetPreview } from './reader.ts';

const body = document.body;
// Static hosts serve a directory's index.html as HTML regardless of its name.
// Expose the workspace filename after the host's directory redirect.
if (body.dataset.file?.endsWith('.md') && location.pathname.endsWith('.md/')) {
	const url = new URL(location.href);
	url.pathname = url.pathname.slice(0, -1);
	history.replaceState(history.state, '', url);
}

if (body.dataset.file === 'assets/')
	selectAssetPreview(document.querySelector<HTMLElement>('#reader'));

const supportsEditor =
	window.top === window.self &&
	typeof globalThis.WebAssembly?.compileStreaming === 'function' &&
	typeof Worker === 'function' &&
	typeof DecompressionStream === 'function' &&
	typeof ResizeObserver === 'function';
const connection = (
	navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }
).connection;
const limitedData = connection?.saveData || /2g/.test(connection?.effectiveType || '');
const mode = new URL(location.href).searchParams.get('mode');
const touchFirst = matchMedia('(pointer: coarse) and (hover: none)').matches;
const file = new URLSearchParams(location.hash.slice(1)).get('file');
// Private workspace bookmarks have no published HTML. Public asset previews do.
const workspaceFile = file && !document.getElementById('file=' + file);
if (
	supportsEditor &&
	mode !== 'apache' &&
	(mode === 'neovim' || workspaceFile || (!touchFirst && !limitedData))
) {
	const entry = document.querySelector<HTMLScriptElement>('#workspace-entry');
	const script = document.createElement('script');
	script.type = 'module';
	script.src = entry.dataset.workbench;
	script.integrity = entry.dataset.integrity;
	document.head.append(script);
	// The mode is settled, so the editor's own downloads can overlap this one.
	prestart();
}
