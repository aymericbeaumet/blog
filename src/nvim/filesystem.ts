import { Directory, File, OpenFile, wasi } from '@bjorn3/browser_wasi_shim';

export type Entry = [name: string, kind: 'file' | 'directory'];
export interface ShellFileSystem {
	directory(path: string): Promise<Entry[] | null>;
	read(path: string): Promise<string | null>;
	write(path: string, text: string, append?: boolean): Promise<void>;
	mkdir(path: string, parents?: boolean): Promise<void>;
}
export type WorkspaceEntry =
	| { path: string; directory: true }
	| { path: string; data: Uint8Array }
	| { path: string; sourceUrl: string; size: number; editable?: boolean };

export function isHomePath(path: unknown): path is string {
	return (
		typeof path === 'string' &&
		!/[\0\r\n]/.test(path) &&
		path.split('/').every((part) => part && part !== '.' && part !== '..')
	);
}

// WASI requires synchronous reads. The shell can fetch the same text files
// asynchronously when the editor is closed. Listing always uses metadata.
class PublishedFile extends File {
	url: string;
	length: number;
	loaded = false;
	constructor(url: string, length: number, editable: boolean) {
		super([], { readonly: !editable });
		const source = new URL(url, self.location.href);
		if (source.origin !== self.location.origin) throw new Error('Expected a same-origin file');
		this.url = source.href;
		this.length = length;
	}
	async loadText() {
		if (this.loaded) return;
		const response = await fetch(this.url, { mode: 'same-origin', redirect: 'error' });
		if (!response.ok) throw new Error('Could not read published file');
		const data = new Uint8Array(await response.arrayBuffer());
		if (data.length !== this.length) throw new Error('Incomplete published file');
		this.data = data;
		this.loaded = true;
	}
	get size() {
		return this.loaded ? super.size : BigInt(this.length);
	}
	load() {
		if (this.loaded) return true;
		try {
			const request = new XMLHttpRequest();
			request.open('GET', this.url, false);
			request.responseType = 'arraybuffer';
			request.send();
			if (
				request.status !== 200 ||
				new URL(request.responseURL).origin !== self.location.origin ||
				!(request.response instanceof ArrayBuffer) ||
				request.response.byteLength !== this.length
			)
				return false;
			this.data = new Uint8Array(request.response);
			this.loaded = true;
			return true;
		} catch {
			return false;
		}
	}
	path_open(flags: number, rights: bigint, fdFlags: number) {
		// A text file may be opened for append or truncation as well as reading.
		if (!this.readonly) {
			if (!this.load()) return { ret: wasi.ERRNO_IO, fd_obj: null };
			return super.path_open(flags, rights, fdFlags);
		}
		const opened = super.path_open(flags, rights, fdFlags);
		if (opened.ret === wasi.ERRNO_SUCCESS) opened.fd_obj = new PublishedFileHandle(this);
		return opened;
	}
}

class PublishedFileHandle extends OpenFile {
	declare file: PublishedFile;
	fd_read(size: number) {
		return this.file.load() ? super.fd_read(size) : { ret: wasi.ERRNO_IO, data: new Uint8Array() };
	}
	fd_pread(size: number, offset: bigint) {
		return this.file.load()
			? super.fd_pread(size, offset)
			: { ret: wasi.ERRNO_IO, data: new Uint8Array() };
	}
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function createMemoryFileSystem(entries: WorkspaceEntry[] = []) {
	const root = new Directory(new Map());
	function parts(path: string) {
		if (!isHomePath(path)) throw new Error('Invalid workspace path');
		return path.split('/');
	}
	function locate(names: string[]) {
		let node: Directory | File = root;
		for (const name of names) {
			if (!(node instanceof Directory)) return null;
			const child = node.contents.get(name);
			if (!(child instanceof Directory || child instanceof File)) return null;
			node = child;
		}
		return node;
	}
	function directoryNode(names: string[], create: boolean) {
		let dir = root;
		for (const name of names) {
			const existing = dir.contents.get(name);
			if (existing instanceof Directory) dir = existing;
			else {
				if (existing) throw new Error(name + ': not a directory');
				if (!create) throw new Error(name + ': no such directory');
				const child = new Directory(new Map());
				dir.contents.set(name, child);
				dir = child;
			}
		}
		return dir;
	}
	for (const file of entries) {
		const names = parts(file.path);
		if ('directory' in file) directoryNode(names, true);
		else {
			const name = names.pop()!;
			const dir = directoryNode(names, true);
			if (dir.contents.has(name)) throw new Error(file.path + ': conflicting workspace entries');
			dir.contents.set(
				name,
				'data' in file
					? new File(file.data)
					: new PublishedFile(file.sourceUrl, file.size, !!file.editable),
			);
		}
	}
	async function snapshot() {
		await pending;
		const files: WorkspaceEntry[] = [];
		function visit(dir: Directory, prefix: string) {
			for (const [name, node] of dir.contents) {
				const path = prefix + name;
				if (node instanceof Directory) {
					files.push({ path, directory: true });
					visit(node, path + '/');
				} else if (node instanceof PublishedFile && (!node.loaded || node.readonly)) {
					files.push({ path, sourceUrl: node.url, size: node.length, editable: !node.readonly });
				} else if (node instanceof File) files.push({ path, data: node.data });
			}
		}
		visit(root, '');
		return files;
	}
	async function textOf(node: File, path: string) {
		if (!node.readonly) {
			if (node instanceof PublishedFile) await node.loadText();
			try {
				const text = decoder.decode(node.data);
				if (!text.includes('\0')) return text;
			} catch {
				// A native private file can contain arbitrary bytes.
			}
		}
		throw new Error(path + ': binary file');
	}
	let pending = Promise.resolve();
	function mutate(operation: () => void | Promise<void>) {
		const result = pending.then(operation);
		pending = result.catch(() => {});
		return result;
	}
	const filesystem = {
		root,
		snapshot,
		async directory(path: string): Promise<Entry[] | null> {
			await pending;
			const dir = path === '' ? root : locate(parts(path));
			if (!(dir instanceof Directory)) return null;
			return [...dir.contents.keys()]
				.sort()
				.map((name) => [name, dir.contents.get(name) instanceof Directory ? 'directory' : 'file']);
		},
		async read(path: string) {
			await pending;
			const node = path === '' ? root : locate(parts(path));
			if (!(node instanceof File)) return null;
			return textOf(node, path);
		},
		write(path: string, text: string, append = false) {
			return mutate(async () => {
				if (text.includes('\0')) throw new Error(path + ': binary file');
				const names = parts(path);
				const name = names.pop()!;
				const dir = directoryNode(names, false);
				const node = dir.contents.get(name);
				if (node && !(node instanceof File)) throw new Error(path + ': is a directory');
				const current = node instanceof File ? await textOf(node, path) : '';
				const data = encoder.encode(append ? current + text : text);
				if (node instanceof File) node.data = data;
				else dir.contents.set(name, new File(data));
			});
		},
		mkdir(path: string, parents = false) {
			return mutate(() => {
				if (!path && parents) return;
				const names = parts(path);
				const name = names.pop()!;
				const dir = directoryNode(names, parents);
				const existing = dir.contents.get(name);
				if (!existing) dir.contents.set(name, new Directory(new Map()));
				else if (!parents || !(existing instanceof Directory))
					throw new Error(path + ': file exists');
			});
		},
	} satisfies ShellFileSystem & { root: Directory; snapshot: () => Promise<WorkspaceEntry[]> };
	return filesystem;
}
