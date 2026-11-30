import { opensEditor } from './mode.ts';
import { editorAssets, importModule, prestart } from './prestart.ts';
import { enableOutlineFeedback, selectAssetPreview } from './reader.ts';

const body = document.body;
// The head script is moving a landing visit to README.md.
if (!document.documentElement.classList.contains('leaving')) {
	const konami = 'UUDDLRLRBA';
	const keys: Record<string, string> = {
		ArrowUp: 'U',
		ArrowDown: 'D',
		ArrowLeft: 'L',
		ArrowRight: 'R',
		b: 'B',
		a: 'A',
	};
	let sequence = '';
	window.addEventListener(
		'keydown',
		(event) => {
			const key =
				event.isComposing ||
				event.repeat ||
				event.metaKey ||
				event.ctrlKey ||
				event.altKey ||
				event.shiftKey
					? undefined
					: keys[event.key];
			sequence = key ? (sequence + key).slice(-konami.length) : '';
			// Arrows still navigate. Once the directions match, keep B and A out of the buffer.
			if (!sequence.endsWith(konami.slice(0, -1)) && sequence !== konami) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			if (sequence === konami) {
				sequence = '';
				const assets = editorAssets();
				void importModule<typeof import('./shell.ts')>(assets.shell, assets.shellIntegrity)
					.then(({ visitMatrix }) => visitMatrix())
					.catch((error) => console.error('Unable to open the Matrix', error));
			}
		},
		true,
	);

	// Static hosts serve a directory's index.html as HTML regardless of its name.
	// Expose the workspace filename after the host's directory redirect.
	if (body.dataset.file?.endsWith('.md') && location.pathname.endsWith('.md/')) {
		const url = new URL(location.href);
		url.pathname = url.pathname.slice(0, -1);
		history.replaceState(history.state, '', url);
	}

	if (body.dataset.file === 'assets/')
		selectAssetPreview(document.querySelector<HTMLElement>('#reader'));

	const file = new URLSearchParams(location.hash.slice(1)).get('file');
	// Private workspace bookmarks have no published HTML. Public asset previews do.
	const workspaceFile = Boolean(file) && !document.getElementById('file=' + file);
	if (opensEditor(workspaceFile)) {
		const entry = document.querySelector<HTMLScriptElement>('#workspace-entry');
		const script = document.createElement('script');
		script.type = 'module';
		script.src = entry.dataset.workbench;
		script.integrity = entry.dataset.integrity;
		document.head.append(script);
		// The mode is settled, so the editor's own downloads can overlap this one.
		prestart();
	} else {
		enableOutlineFeedback();
	}
}
