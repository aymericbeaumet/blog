import type { ShellFileSystem, WorkspaceEntry } from './filesystem.ts';
// A worker that the page asked to download and compile the runtime. It may
// have been running since before this module loaded.
export interface PreparedWorker {
	worker: Worker;
	// A script that fails to load can report it before a session is listening.
	failure?: Error;
}
export type MountedFile = WorkspaceEntry | { path: string; data: Uint8Array; generated: true };
export type Session = ReturnType<typeof createSession>;
import { encode } from '@msgpack/msgpack';

// The WASI worker reads MessagePack-RPC from stdin and decodes stdout for us.
export function createSession(
	prepared: PreparedWorker,
	files: MountedFile[],
	onNotify: (name: string, params: any[]) => void,
	onExit: (error?: Error) => void,
	onSnapshot: (entries: WorkspaceEntry[]) => void,
) {
	const { worker } = prepared;
	const pending = new Map<
		number,
		{
			timer: ReturnType<typeof setTimeout>;
			resolve: (result: unknown) => void;
			reject: (error: Error) => void;
		}
	>();
	let sequence = 0;
	let closed = false;
	let lastStderr = '';

	// The idle editor checks for work less often while nobody can see it.
	const reportVisibility = () =>
		worker.postMessage({ type: 'visibility', hidden: document.hidden });
	document.addEventListener('visibilitychange', reportVisibility);
	reportVisibility();

	function dispose(error = new Error('Neovim closed')) {
		if (closed) return;
		closed = true;
		document.removeEventListener('visibilitychange', reportVisibility);
		worker.terminate();
		for (const request of pending.values()) {
			clearTimeout(request.timer);
			request.reject(error);
		}
		pending.clear();
	}
	function send(packet: unknown[]) {
		const chunk = encode(packet);
		worker.postMessage({ type: 'stdin', chunk }, [chunk.buffer]);
	}
	function end(error?: Error) {
		if (closed) return;
		dispose(error);
		onExit(error);
	}
	worker.onerror = (event) => end(new Error(event.message || 'Could not load Neovim'));
	worker.onmessageerror = () => end(new Error('Could not read Neovim response'));
	worker.onmessage = ({ data }) => {
		switch (data.type) {
			case 'rpc-notify':
				onNotify(data.method, data.params);
				break;
			case 'rpc-response': {
				const request = pending.get(data.msgid);
				if (!request) return;
				pending.delete(data.msgid);
				clearTimeout(request.timer);
				if (data.error)
					request.reject(
						new Error(String(Array.isArray(data.error) ? data.error.at(-1) : data.error)),
					);
				else request.resolve(data.result);
				break;
			}
			case 'stderr':
				// Neovim explains a failed start or a crash here before it exits.
				lastStderr = String(data.message).trim().split('\n').at(-1) || lastStderr;
				break;
			case 'start-error':
				end(new Error(data.message));
				break;
			case 'exit':
				if (data.files) onSnapshot(data.files);
				end(data.code ? new Error(lastStderr || 'Neovim exited unexpectedly') : undefined);
				break;
		}
	};
	worker.postMessage({ type: 'start', cols: 80, rows: 24, files });
	// Requests made in this turn are rejected with the reason the script gave.
	if (prepared.failure) queueMicrotask(() => end(prepared.failure));
	function request<T>(description: string, sendRequest: (id: number) => void): Promise<T> {
		if (closed) return Promise.reject(new Error('Neovim closed'));
		return new Promise((resolve, reject) => {
			const id = ++sequence;
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error('Neovim timed out during ' + description));
			}, 60000);
			pending.set(id, { resolve: (result) => resolve(result as T), reject, timer });
			sendRequest(id);
		});
	}
	function fsRequest<T>(method: keyof ShellFileSystem | 'snapshot', ...args: unknown[]) {
		return request<T>(method, (msgid) =>
			worker.postMessage({ type: 'filesystem', msgid, method, args }),
		);
	}
	const filesystem: ShellFileSystem = {
		directory: (path) => fsRequest('directory', path),
		read: (path) => fsRequest('read', path),
		write: (path, text, append) => fsRequest('write', path, text, append),
		mkdir: (path, parents) => fsRequest('mkdir', path, parents),
	};
	return {
		dispose,
		filesystem,
		snapshot: () => fsRequest<WorkspaceEntry[]>('snapshot'),
		call<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
			return request(method, (id) => send([0, id, method, params]));
		},
		notify(method: string, params: unknown[] = []) {
			if (!closed) send([2, method, params]);
		},
	};
}
