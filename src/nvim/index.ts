import type { WorkspaceImage, ImageView } from './images.ts';
import type { MountedFile, PreparedWorker, Session } from './session.ts';
export interface WorkspaceAsset {
	path: string;
	url: string;
	size: number;
	mediaType: string;
	previewUrl?: string;
	width?: number;
	height?: number;
}
export interface ArticleInfo {
	kind?: string;
	words: number;
	minutes: number;
	watchMinutes?: number;
	projectUrl?: string;
}
export interface StartOptions {
	host: HTMLElement;
	workspace?: ReturnType<typeof createGuestFileSystem>;
	runtime: PreparedWorker;
	files: Record<string, string>;
	initialPath?: string;
	pages?: Record<string, string>;
	articles?: Record<string, ArticleInfo>;
	media?: WorkspaceAsset[];
	legacyPaths?: Record<string, string>;
	images?: WorkspaceImage[];
	onLink?(url: string, newTab: boolean): void;
	onLinkCopy?(url: string): void;
	onPage?(path: string, target: string, newTab: boolean): void;
	onFileTab?(path: string, directory: boolean): void;
	onSource?(path: string, directory: boolean): void;
	onDownload?(path: string): void;
	onCopy?(path: string, directory: boolean, kind: string): void;
	onYank?(text: string): void;
	onReader?(directory: boolean): void;
	onBack?(): void;
	onOpen?(path: string, reselected: boolean): void;
	onMode?(mode: string): void;
	onSuspend?(): void;
	onExit?(error?: Error): void;
	onMessage?(message: string): void;
}
import { createGrid } from './grid.ts';
import { bindInput } from './input.ts';
import { createScrollbar } from './scrollbar.ts';
import { createSession } from './session.ts';
import { assetView, isHomePath, createGuestFileSystem } from './workspace.ts';

export { assetView, createGuestFileSystem };
export { createMemoryFileSystem, isHomePath } from './filesystem.ts';

export async function startNeovim({
	host,
	runtime,
	files,
	initialPath = 'README.md',
	pages = {},
	articles = {},
	media = [],
	legacyPaths = {},
	images = [],
	onLink = () => {},
	onLinkCopy = () => {},
	onPage = () => {},
	onFileTab = () => {},
	onSource = () => {},
	onDownload = () => {},
	onCopy = () => {},
	onYank = () => {},
	onReader = () => {},
	onBack = () => {},
	onOpen = () => {},
	onMode = () => {},
	onSuspend = () => {},
	onExit = () => {},
	onMessage = () => {},
	workspace = createGuestFileSystem(files, media, legacyPaths, onMessage),
}: StartOptions) {
	const grid = createGrid(host, onMode, onSuspend);
	const controller = new AbortController();
	const scrollbar = createScrollbar(
		host,
		grid,
		(fraction) => lua('seek', fraction),
		controller.signal,
	);
	const fenceBuffers = new Set<number>();
	let imageView: ImageView;
	let observer: ResizeObserver;
	let session: Session;
	let input: ReturnType<typeof bindInput>;
	let requested: [number, number];
	let sent: [number, number];
	let resizing = false;
	let started = false,
		picking = false;
	function dispose() {
		controller.abort();
		host.classList.remove('picker-open');
		imageView?.dispose();
		observer?.disconnect();
		session?.dispose();
		grid.dispose();
	}
	function lua(method: string, ...args: unknown[]) {
		return session.call('nvim_exec_lua', [`return require('blog_workspace').${method}(...)`, args]);
	}
	function queueFences(buf: number) {
		const pending = fenceBuffers.size > 0;
		fenceBuffers.add(buf);
		if (pending) return;
		// Give the first Markdown frame a chance to paint. Coalesce edits to
		// fence markers before compiling the native buffer's syntax.
		requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				for (const buffer of fenceBuffers)
					session.notify('nvim_exec_lua', [
						"require('blog_workspace').highlight_fences(...)",
						[buffer],
					]);
				fenceBuffers.clear();
			}),
		);
	}
	async function resize() {
		requested = grid.size();
		if (resizing || (sent[0] === requested[0] && sent[1] === requested[1])) return;
		resizing = true;
		// A busy WASI worker only needs the latest dimensions. Preserve the
		// current screen while the outstanding request catches up.
		try {
			while (!controller.signal.aborted && (sent[0] !== requested[0] || sent[1] !== requested[1])) {
				sent = requested;
				await session.call('nvim_ui_try_resize', sent);
			}
		} catch (error) {
			if (!controller.signal.aborted) onMessage(String(error));
		} finally {
			resizing = false;
		}
	}
	function open(path: string, preserveView = false) {
		if (path !== '/' && !isHomePath(path.replace(/\/$/, '')))
			return Promise.reject(new Error('Expected a file path inside ~aymeric/'));
		return lua('open', path, preserveView);
	}
	try {
		const mounted: MountedFile[] = await workspace.mount();
		// Only warm published text already mounted in memory. Count actual bytes,
		// including any locally saved edits to the published file.
		const recentArticles = mounted
			.filter(
				(file) =>
					'data' in file &&
					file.data.byteLength <= 32 * 1024 &&
					Object.hasOwn(files, file.path) &&
					file.path !== initialPath &&
					/^(notes|talks)\/\d{4}-\d{2}-\d{2}-.+\.md$/.test(file.path),
			)
			.map((file) => file.path)
			.sort((a, b) => b.split('/')[1].localeCompare(a.split('/')[1]))
			.slice(0, 8);
		const encoder = new TextEncoder();
		for (const [path, text] of Object.entries(pages))
			mounted.push({ path, data: encoder.encode(text), generated: true });
		const attachments: Record<string, string> = {};
		for (const asset of media) {
			const view = assetView(asset);
			if (view === 'external') attachments[asset.path] = asset.url;
		}
		session = createSession(
			runtime,
			mounted,
			(method, params) => {
				if (method === 'redraw') grid.redraw(params);
				else if (method === 'workspace_viewport') scrollbar.update(params[0]);
				else if (method === 'workspace_open') onOpen(params[0], params[1] === true);
				else if (method === 'workspace_picker') {
					picking = params[0] !== 'closed';
					host.classList.toggle('picker-open', picking);
					input?.pickerStatus(params[0], params[1]);
				} else if (method === 'workspace_fences') queueFences(params[0]);
				else if (method === 'workspace_page') onPage(params[0], params[1], params[2] === true);
				else if (method === 'workspace_file_tab') onFileTab(params[0], params[1]);
				else if (method === 'workspace_source') onSource(params[0], params[1]);
				else if (method === 'workspace_download') onDownload(params[0]);
				else if (method === 'workspace_file_copy') onCopy(params[0], params[1], params[2]);
				else if (method === 'workspace_yank') onYank(params[0]);
				else if (method === 'workspace_back') onBack();
				else if (method === 'workspace_reader') onReader(params[0] === true);
				else if (method === 'workspace_link') onLink(params[0], params[1] === true);
				else if (method === 'workspace_link_copy') onLinkCopy(params[0]);
				else if (method === 'workspace_message') onMessage(params[0]);
				else if (method.startsWith('workspace_image_')) imageView?.notify(method, params);
				else if (method === 'workspace_write') workspace.persist(params[0], params[1]);
			},
			(error) => {
				workspace.detach();
				dispose();
				if (started) {
					if (error) onMessage(error.message);
					onExit(error);
				}
			},
			(entries) => workspace.detach(entries),
		);
		const [channel] = await session.call<[number, unknown]>('nvim_get_api_info');
		sent = grid.size();
		await session.call('nvim_ui_attach', [
			...sent,
			{ ext_linegrid: true, ext_hlstate: true, rgb: true },
		]);
		await lua(
			'setup',
			channel,
			attachments,
			[...Object.keys(files), ...media.map((asset) => asset.path)],
			articles,
		);
		if (images.length) {
			const { attachImages } = await import('./images.ts');
			imageView = await attachImages({ session, grid, images, channel });
		}
		await open(initialPath, true);
		await lua('layout', true);
		// Deliver the composed tree and document to the grid before exposing the editor.
		await session.call('nvim_command', ['redraw!']);
		input = bindInput(
			grid,
			session,
			controller.signal,
			{
				get active() {
					return picking;
				},
				press(row, col, clicks, entry) {
					if (!picking) return false;
					// A picker acts on one press. The rest of a double click may have
					// opened it, and is not meant for what it shows.
					if (clicks === 1)
						session.notify('nvim_exec_lua', [
							"require('blog_workspace').picker_press(...)",
							entry ? [row, col, entry] : [row, col],
						]);
					return true;
				},
				hover: (row, col) => (picking ? lua('picker_hover', row, col) : undefined),
			},
			(row, col, action, link) => lua('explorer_action', row, col, action, link ?? ''),
		);

		observer = grid.observeSize(resize);
		for (const event of ['focus', 'blur']) {
			grid.input.addEventListener(
				event,
				() => session.notify('nvim_ui_set_focus', [event === 'focus']),
				{ signal: controller.signal },
			);
		}
		document.fonts?.ready.then(() => {
			if (!controller.signal.aborted) resize();
		});
		workspace.attach(session.filesystem, (path) => lua('shell_changed', path));
		started = true;
		return {
			async warmExplorer(loginOpen: () => boolean) {
				// One file at a time so skipping the login never queues extra work.
				for (const path of recentArticles) {
					if (!loginOpen() || controller.signal.aborted || document.hidden) break;
					try {
						await lua('prepare_document', path);
					} catch {
						// An optional warm-up must not interrupt a working editor session.
						break;
					}
				}
			},
			open,
			async close() {
				try {
					workspace.detach(await session.snapshot());
				} catch (error) {
					workspace.detach();
					throw error;
				} finally {
					dispose();
				}
			},
			async jumpToHeading(fragment: string) {
				const target = await lua('jump_to_heading', fragment);
				if (typeof target !== 'string') return false;
				grid.flashSection(fragment, target);
				return true;
			},
			revealDirectory(path: string) {
				const directory = path.replace(/\/$/, '');
				if (path !== '' && !isHomePath(directory)) return Promise.resolve(false);
				return lua('reveal_directory', directory);
			},
			findFiles: () => input.openPicker(() => lua('find_files')),
			echo: (message) => lua('echo', message),
			resize,
			focus: () => grid.input.focus({ preventScroll: true }),
		};
	} catch (error) {
		// A failure before the session exists leaves the worker unowned.
		if (!session) runtime.worker.terminate();
		dispose();
		throw error;
	}
}
