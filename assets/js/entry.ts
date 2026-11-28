import { opensEditor } from './mode.ts';
import { prestart } from './prestart.ts';
import { selectAssetPreview } from './reader.ts';

const body = document.body;
// The head script is moving a landing visit to README.md.
if (!document.documentElement.classList.contains('leaving')) {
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
	}
}
