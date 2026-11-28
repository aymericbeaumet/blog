// Adapted from MuNeNiCK/nvim-wasm examples/demo-asyncify/nvim-worker.js
// at 19e393b62e280a9abfa24f51ed6a21359408cb1a. See static/licenses/nvim-wasm.txt.
import {
	WASI,
	wasi,
	WASIProcExit,
	Directory,
	File,
	PreopenDirectory,
	Fd,
} from '@bjorn3/browser_wasi_shim';
import type { MountedFile } from './session.ts';
import { createMemoryFileSystem } from './filesystem.ts';
import { decodeMultiStream, encode } from '@msgpack/msgpack';

let activeWasi = null;
let stdinFd = null;
let wasmExports = null;
let stdinWaitPromise = null;
let asyncifyDataPtr = 0;
let asyncifyStackStart = 0;
let asyncifyStackEnd = 0;
let pendingAsync = null;
let pendingPollOneoff = null;
const homePath = '/home/aymeric';
let workspace: ReturnType<typeof createMemoryFileSystem>;

async function shellRequest({ msgid, method, args }) {
	try {
		let result;
		switch (method) {
			case 'directory':
				result = await workspace.directory(args[0]);
				break;
			case 'read':
				result = await workspace.read(args[0]);
				break;
			case 'write':
				result = await workspace.write(args[0], args[1], args[2]);
				break;
			case 'mkdir':
				result = await workspace.mkdir(args[0], args[1]);
				break;
			case 'snapshot':
				result = await workspace.snapshot();
				break;
			default:
				throw new Error('Unknown filesystem operation');
		}
		postMessage({ type: 'rpc-response', msgid, result });
	} catch (error) {
		postMessage({ type: 'rpc-response', msgid, error: String(error.message || error) });
	}
}

self.onmessage = ({ data }) => {
	if (data.type === 'prepare') {
		prepare(data);
	} else if (data.type === 'start') {
		startNvim(data).catch((error) => postMessage({ type: 'start-error', message: String(error) }));
	} else if (data.type === 'filesystem') {
		void shellRequest(data);
	} else if (data.type === 'stdin') {
		stdinFd.push(data.chunk);
	} else if (data.type === 'stop') {
		stdinFd.close();
	} else if (data.type === 'visibility') {
		pageHidden = data.hidden;
		if (!pageHidden) wakeNap?.();
	}
};

// Neovim's WASI event loop idles by sleeping a millisecond at a time, which
// wakes this thread some two hundred times a second. This build also counts
// those sleeps to time its own waits, such as the second it keeps a message
// on screen, so a longer sleep stretches them. Lengthen it only once input has
// been quiet for longer than any such wait, and further on a hidden page.
// Input ends a nap at once.
const idleAfterMs = 15_000;
let pageHidden = false;
let wakeNap: (() => void) | undefined;
function nap(requestedMs: number, wakesOnInput: boolean) {
	const idle = wakesOnInput && performance.now() - stdinFd.lastData > idleAfterMs;
	const ms = idle ? (pageHidden ? 1000 : 50) : Math.min(requestedMs, 50);
	return new Promise<void>((resolve) => {
		wakeNap = resolve;
		setTimeout(resolve, ms);
	});
}

class MessageInputFd extends Fd {
	chunks: Uint8Array[] = [];
	total = 0;
	lastData = performance.now();
	waiters: Array<() => void> = [];
	closed = false;

	fd_fdstat_get() {
		const fdstat = new wasi.Fdstat(wasi.FILETYPE_REGULAR_FILE, 0);
		fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_READ | wasi.RIGHTS_FD_WRITE);
		return { ret: wasi.ERRNO_SUCCESS, fdstat };
	}

	fd_close() {
		this.close();
		return wasi.ERRNO_SUCCESS;
	}

	close() {
		if (this.closed) return;
		this.closed = true;
		const waiters = this.waiters;
		this.waiters = [];
		for (const w of waiters) w();
	}

	push(chunk: Uint8Array) {
		if (this.closed) return;
		const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk || []);
		if (!bytes.byteLength) return;
		this.chunks.push(bytes);
		this.total += bytes.byteLength;
		this.lastData = performance.now();
		const waiters = this.waiters;
		this.waiters = [];
		for (const w of waiters) w();
	}

	waitForData() {
		if (this.closed || this.total > 0) return Promise.resolve();
		return new Promise<void>((resolve) => this.waiters.push(resolve));
	}

	fd_read(size) {
		if (this.closed && this.total === 0) return { ret: wasi.ERRNO_SUCCESS, data: new Uint8Array() };
		const max = Math.min(Number(size) || 0, this.total);
		if (max <= 0) return { ret: wasi.ERRNO_AGAIN, data: new Uint8Array() };
		const out = new Uint8Array(max);
		let written = 0;
		while (written < max && this.chunks.length) {
			const first = this.chunks[0];
			const take = Math.min(first.byteLength, max - written);
			out.set(first.subarray(0, take), written);
			written += take;
			if (take === first.byteLength) {
				this.chunks.shift();
			} else {
				this.chunks[0] = first.subarray(take);
			}
		}
		this.total -= written;
		return { ret: wasi.ERRNO_SUCCESS, data: out };
	}

	fd_write() {
		return { ret: wasi.ERRNO_BADF, nwritten: 0 };
	}
	fd_seek() {
		return { ret: wasi.ERRNO_BADF, offset: 0n };
	}
	fd_tell() {
		return { ret: wasi.ERRNO_BADF, offset: 0n };
	}
	fd_pread() {
		return { ret: wasi.ERRNO_BADF, data: new Uint8Array() };
	}
	fd_pwrite() {
		return { ret: wasi.ERRNO_BADF, nwritten: 0 };
	}
}

class SinkFd extends Fd {
	onWrite: (chunk: Uint8Array) => void;
	constructor(onWrite) {
		super();
		this.onWrite = onWrite;
	}

	fd_fdstat_get() {
		const fdstat = new wasi.Fdstat(wasi.FILETYPE_REGULAR_FILE, 0);
		fdstat.fs_rights_base = BigInt(wasi.RIGHTS_FD_WRITE);
		return { ret: wasi.ERRNO_SUCCESS, fdstat };
	}

	fd_write(data) {
		this.onWrite(new Uint8Array(data));
		return { ret: wasi.ERRNO_SUCCESS, nwritten: data.byteLength };
	}

	fd_close() {
		return wasi.ERRNO_SUCCESS;
	}
}

function workspaceEntries(root, pathname) {
	const path = pathname || '.';
	const parts = (path.startsWith('/') ? path : homePath + '/' + path).split('/').filter(Boolean);
	let node = root;
	const resolved = [];
	for (const part of parts) {
		if (part === '..') resolved.pop();
		else if (part !== '.') resolved.push(part);
	}
	for (const name of resolved) node = node?.contents?.get(name);
	if (!(node instanceof Directory)) return [];
	return [...node.contents.keys()]
		.sort()
		.map((name) => [name, node.contents.get(name) instanceof Directory ? 'directory' : 'file']);
}

// Msgpack objects can span multiple writes or share one WASI stdout write.
async function readRpc(stream, root) {
	for await (const packet of decodeMultiStream(stream)) {
		if (!Array.isArray(packet)) throw new Error('Malformed Neovim RPC message');
		const [type, ...message] = packet;
		if (type === 0) {
			const [msgid, method, params] = message;
			const packet =
				method === 'workspace_readdir'
					? [1, msgid, null, workspaceEntries(root, params[0])]
					: [1, msgid, 'Unknown workspace request: ' + method, null];
			stdinFd.push(encode(packet));
		} else if (type === 1) {
			const [msgid, error, result] = message;
			postMessage({ type: 'rpc-response', msgid, error, result });
		} else if (type === 2) {
			const [method, params] = message;
			if (method === 'workspace_write') {
				const path = params[0];
				try {
					const text = await workspace.read(path);
					if (text !== null) postMessage({ type: 'rpc-notify', method, params: [path, text] });
				} catch {
					postMessage({
						type: 'rpc-notify',
						method: 'workspace_message',
						params: ['Saved in this session. Browser storage only keeps text files.'],
					});
				}
			} else postMessage({ type: 'rpc-notify', method, params });
		}
	}
}

async function decompress(url: string, integrity: string) {
	const response = await fetch(url, { mode: 'same-origin', redirect: 'error', integrity });
	if (!response.ok) throw new Error(`Cannot load ${url} (${response.status})`);
	return response.body.pipeThrough(new DecompressionStream('gzip'));
}

let prepared: { compiled: Promise<WebAssembly.Module>; runtimeDir: Promise<Directory> } | undefined;

// Download, verify and compile the editor before its files are known. The
// page asks for this as soon as it has chosen Neovim.
function prepare({
	wasmPath,
	wasmIntegrity,
	runtimePath,
	runtimeIntegrity,
}: {
	wasmPath: string;
	wasmIntegrity: string;
	runtimePath: string;
	runtimeIntegrity: string;
}) {
	const compiled = decompress(wasmPath, wasmIntegrity).then((stream) =>
		WebAssembly.compileStreaming(
			new Response(stream, { headers: { 'Content-Type': 'application/wasm' } }),
		),
	);
	const runtimeDir = decompress(runtimePath, runtimeIntegrity)
		.then((stream) => new Response(stream).arrayBuffer())
		.then((archive) => buildFs(untar(new Uint8Array(archive))));
	// The start message reports a failed download. It may not have arrived yet.
	compiled.catch(() => {});
	runtimeDir.catch(() => {});
	prepared = { compiled, runtimeDir };
}

async function startNvim({
	cols,
	rows,
	files = [],
}: {
	cols: number;
	rows: number;
	files: MountedFile[];
}) {
	if (!prepared) throw new Error('The runtime was not prepared');
	stdinFd = new MessageInputFd();
	const [compiled, runtimeDir] = await Promise.all([prepared.compiled, prepared.runtimeDir]);
	const tmp = ensureDir(runtimeDir, 'tmp');
	const fsRoot = new Directory(
		new Map([
			['nvim', runtimeDir],
			['tmp', tmp],
		]),
	);
	workspace = createMemoryFileSystem(files.filter((f) => !('generated' in f)));
	const home = workspace.root;
	ensureDir(fsRoot, 'home').contents.set('aymeric', home);
	for (const path of ['config', 'share', 'state', 'pages']) ensureDir(runtimeDir, path);
	const generatedPages = ensureDir(runtimeDir, 'pages');
	for (const file of files) {
		if (!('generated' in file)) continue;
		const parts = file.path.split('/');
		if (parts.some((part) => !part || part === '.' || part === '..'))
			throw new Error('Invalid generated path');
		const leaf = parts.pop();
		ensureDir(generatedPages, parts.join('/')).contents.set(
			leaf,
			new File(file.data, { readonly: true }),
		);
	}
	let stdoutFd, stdout: ReadableStreamDefaultController;
	const stream = new ReadableStream({
		start(controller) {
			stdout = controller;
			stdoutFd = new SinkFd((chunk) => controller.enqueue(chunk));
		},
	});
	const drained = readRpc(stream, fsRoot).catch((error) =>
		postMessage({ type: 'start-error', message: String(error) }),
	);
	const stderrFd = new SinkFd((chunk) =>
		postMessage({ type: 'stderr', message: new TextDecoder().decode(chunk) }),
	);
	const preopen = new RootedPreopenDirectory('nvim', runtimeDir.contents);
	const preopenTmp = new RootedPreopenDirectory('tmp', tmp.contents);

	// scripts/pack-runtime.cts leaves out the startup plugins that --noplugin skips.
	const args = ['nvim', '--headless', '--embed', '-u', 'NORC', '--noplugin', '-i', 'NONE', '-n'];
	const env = [
		'VIMRUNTIME=/nvim/runtime',
		'LUA_PATH=/nvim/runtime/lua/?.lua;/nvim/runtime/lua/?/init.lua',
		'LUA_CPATH=',
		'USER=guest',
		'LOGNAME=guest',
		'HOME=' + homePath,
		'PWD=' + homePath,
		'XDG_CONFIG_HOME=/nvim/config',
		'XDG_DATA_HOME=/nvim/share',
		'XDG_STATE_HOME=/nvim/state',
		'PATH=/usr/bin:/bin',
		'TMPDIR=/nvim/tmp',
		`COLUMNS=${cols || 80}`,
		`LINES=${rows || 24}`,
	];

	// WASI libc resolves relative paths through the dot preopen.
	const rootAlias = new RootedPreopenDirectory('/', fsRoot.contents);
	const cwdAlias = new RootedPreopenDirectory('.', home.contents);
	const homeAlias = new RootedPreopenDirectory(homePath.slice(1), home.contents);
	// The WASI build has no passwd database for native ~user lookups.
	const namedHome = new RootedPreopenDirectory('~aymeric', home.contents);
	activeWasi = new WASI(
		args,
		env,
		[stdinFd, stdoutFd, stderrFd, preopen, preopenTmp, rootAlias, cwdAlias, homeAlias, namedHome],
		{ debug: false },
	);
	const envImports = makeEnv(() => activeWasi.wasiImport.proc_exit(1));
	const wasiImports = { ...activeWasi.wasiImport };
	// Keep fd_read non-blocking (ERRNO_AGAIN) so Neovim can keep running its
	// event loop and process queued work; we only asyncify poll_oneoff.
	wasiImports.fd_read = activeWasi.wasiImport.fd_read;

	wasiImports.poll_oneoff = (in_ptr, out_ptr, nsubscriptions, nevents_ptr) => {
		if (!wasmExports?.memory) return wasi.ERRNO_FAULT;
		const ns = Number(nsubscriptions) >>> 0;
		if (ns === 0) return wasi.ERRNO_INVAL;

		const state = wasmExports?.asyncify_get_state?.() ?? 0;
		if (state === 0 && pendingPollOneoff) pendingPollOneoff = null;
		const buffer = new DataView(wasmExports.memory.buffer);
		const subSize = 48;
		const eventSize = 32;

		const nowNs = () => BigInt(Math.round(performance.now() * 1e6));
		const nowRealNs = () => BigInt(Date.now()) * 1000000n;

		let needStdin = false;
		let nextDeltaNs = null;
		const ready = [];
		const clockDeadlines = new Array(ns).fill(null);
		const usePending =
			state === 2 &&
			pendingPollOneoff &&
			pendingPollOneoff.in_ptr === in_ptr >>> 0 &&
			pendingPollOneoff.nsubscriptions === ns;

		for (let i = 0; i < ns; i += 1) {
			const base = (in_ptr + i * subSize) >>> 0;
			const userdata = buffer.getBigUint64(base, true);
			const eventtype = buffer.getUint8(base + 8);

			if (eventtype === wasi.EVENTTYPE_FD_READ || eventtype === wasi.EVENTTYPE_FD_WRITE) {
				const fd = buffer.getUint32(base + 16, true);

				if (eventtype === wasi.EVENTTYPE_FD_WRITE) {
					ready.push({ userdata, eventtype });
					continue;
				}

				if (fd === 0) {
					const stdinReady = Boolean(stdinFd && (stdinFd.total > 0 || stdinFd.closed));
					if (stdinReady) {
						ready.push({ userdata, eventtype });
					} else {
						needStdin = true;
					}
					continue;
				}

				// For non-stdin fds, assume readability. Neovim+libuv uses poll_oneoff
				// for various internal handles; returning NOTSUP can stall the loop.
				ready.push({ userdata, eventtype });
				continue;
			}

			if (eventtype === wasi.EVENTTYPE_CLOCK) {
				const clockid = buffer.getUint32(base + 16, true);
				const timeout = buffer.getBigUint64(base + 24, true);
				const flags = buffer.getUint16(base + 36, true);
				const getNow =
					clockid === wasi.CLOCKID_MONOTONIC
						? nowNs
						: clockid === wasi.CLOCKID_REALTIME
							? nowRealNs
							: null;
				if (!getNow) return wasi.ERRNO_INVAL;

				const now = getNow();
				const isAbs = (flags & wasi.SUBCLOCKFLAGS_SUBSCRIPTION_CLOCK_ABSTIME) !== 0;
				const endTime =
					usePending &&
					pendingPollOneoff?.clockDeadlines?.[i] !== null &&
					pendingPollOneoff?.clockDeadlines?.[i] !== undefined
						? BigInt(pendingPollOneoff.clockDeadlines[i])
						: isAbs
							? timeout
							: now + timeout;
				clockDeadlines[i] = endTime;
				if (endTime <= now) {
					ready.push({ userdata, eventtype });
				} else {
					const delta = endTime - now;
					if (nextDeltaNs === null || delta < nextDeltaNs) nextDeltaNs = delta;
				}
				continue;
			}

			return wasi.ERRNO_NOTSUP;
		}

		if (ready.length > 0) {
			if (state === 2) stopRewindIfNeeded();
			pendingPollOneoff = null;
			const out = new DataView(wasmExports.memory.buffer);
			const count = Math.min(ready.length, ns);
			for (let i = 0; i < count; i += 1) {
				const ev = ready[i];
				const event = new wasi.Event(ev.userdata, wasi.ERRNO_SUCCESS, ev.eventtype);
				event.write_bytes(out, (out_ptr + i * eventSize) >>> 0);
			}
			if (typeof nevents_ptr === 'number') out.setUint32(nevents_ptr, count, true);
			return wasi.ERRNO_SUCCESS;
		}

		// No events ready; sleep until the next clock tick or stdin data arrives.
		const waits = [];
		const canWakeOnStdin = Boolean(stdinFd && !stdinFd.closed && stdinFd.total === 0);
		if ((needStdin || canWakeOnStdin) && stdinFd && !stdinFd.closed)
			waits.push(getStdinWaitPromise());
		if (nextDeltaNs !== null) {
			const raw = Number(nextDeltaNs / 1000000n);
			const ms = Number.isFinite(raw) && raw > 0 ? raw : 0;
			waits.push(nap(ms, canWakeOnStdin));
		}

		if (waits.length === 0) {
			if (typeof nevents_ptr === 'number') buffer.setUint32(nevents_ptr, 0, true);
			return wasi.ERRNO_SUCCESS;
		}

		if (state === 2) stopRewindIfNeeded();
		if (state === 0 || state === 2) {
			pendingPollOneoff = {
				in_ptr: in_ptr >>> 0,
				nsubscriptions: ns,
				clockDeadlines,
			};
			startUnwind(waits.length === 1 ? waits[0] : Promise.race(waits));
			if (typeof nevents_ptr === 'number')
				new DataView(wasmExports.memory.buffer).setUint32(nevents_ptr, 0, true);
			return wasi.ERRNO_SUCCESS;
		}

		// Should not happen: poll_oneoff is our only asyncified import.
		if (typeof nevents_ptr === 'number') buffer.setUint32(nevents_ptr, 0, true);
		return wasi.ERRNO_SUCCESS;
	};

	let exitCode = 0;
	try {
		const instance = await WebAssembly.instantiate(compiled, {
			wasi_snapshot_preview1: wasiImports,
			// TypeScript’s WebAssembly import union predates exception tags.
			env: envImports as unknown as WebAssembly.ModuleImports,
		});
		wasmExports = instance.exports;
		asyncifyDataPtr = initAsyncify(wasmExports);
		activeWasi.inst = instance;

		postMessage({ type: 'ready' });
		// The quiet period starts with the process, not with a slow download.
		stdinFd.lastData = performance.now();
		exitCode = await runAsyncifiedStart(wasmExports);
	} catch (err) {
		if (err instanceof WASIProcExit) {
			exitCode = err.code;
		} else if (typeof err?.code === 'number') {
			exitCode = err.code;
		} else {
			postMessage({ type: 'start-error', message: err?.stack || err?.message || String(err) });
			exitCode = 1;
		}
	}

	// A :wq can emit its final save notification in the same turn as process exit.
	stdout.close();
	await drained;
	postMessage({ type: 'exit', code: exitCode, files: await workspace.snapshot() });
}

function initAsyncify(exports) {
	if (!exports?.memory) throw new Error('asyncify: missing exported memory');
	if (typeof exports.asyncify_start_unwind !== 'function')
		throw new Error('asyncify: missing exports');

	// Prefer a reserved region compiled into the wasm binary so it cannot be
	// overwritten by the program heap.
	if (
		typeof exports.nvim_asyncify_get_data_ptr === 'function' &&
		typeof exports.nvim_asyncify_get_stack_start === 'function' &&
		typeof exports.nvim_asyncify_get_stack_end === 'function'
	) {
		asyncifyDataPtr = exports.nvim_asyncify_get_data_ptr() >>> 0;
		asyncifyStackStart = exports.nvim_asyncify_get_stack_start() >>> 0;
		asyncifyStackEnd = exports.nvim_asyncify_get_stack_end() >>> 0;
		resetAsyncifyData();
		return asyncifyDataPtr;
	}

	// Fallback: allocate at the end of grown memory. This is less robust because
	// the C heap can grow into it; kept only for older wasm artifacts.
	const stackSize = 64 * 1024 * 1024;
	const pageSize = 65536;
	const extra = stackSize + 64;
	const pages = Math.ceil(extra / pageSize);
	exports.memory.grow(pages);

	const end = exports.memory.buffer.byteLength >>> 0;
	asyncifyStackEnd = end;
	const rawStackStart = (end - stackSize) >>> 0;
	asyncifyDataPtr = ((rawStackStart - 8) & ~0x7) >>> 0;
	asyncifyStackStart = (asyncifyDataPtr + 8) >>> 0;
	resetAsyncifyData();
	return asyncifyDataPtr;
}

function resetAsyncifyData() {
	if (!wasmExports?.memory) return;
	if (!asyncifyDataPtr || !asyncifyStackStart || !asyncifyStackEnd) return;
	const view = new DataView(wasmExports.memory.buffer);
	view.setInt32(asyncifyDataPtr, asyncifyStackStart, true);
	view.setInt32(asyncifyDataPtr + 4, asyncifyStackEnd, true);
}

function startUnwind(promise) {
	if (!wasmExports || !asyncifyDataPtr) throw new Error('asyncify: not initialized');
	if (pendingAsync) throw new Error('asyncify: overlapping async operation');
	resetAsyncifyData();
	pendingAsync = promise;
	wasmExports.asyncify_start_unwind(asyncifyDataPtr);
}

function stopRewindIfNeeded() {
	if (!wasmExports?.asyncify_get_state || !wasmExports?.asyncify_stop_rewind) return;
	if (wasmExports.asyncify_get_state() === 2) {
		wasmExports.asyncify_stop_rewind();
		resetAsyncifyData();
	}
}

async function runAsyncifiedStart(exports) {
	while (true) {
		try {
			exports._start();
		} catch (err) {
			if (err instanceof WASIProcExit) return err.code;
			throw err;
		}

		const state = exports.asyncify_get_state();
		if (state === 0) return 0;
		if (state === 2) {
			// Rewinding must normally be stopped by the asyncified import at the
			// resume point; if we get here, treat it as a logic error but recover.
			exports.asyncify_stop_rewind();
			resetAsyncifyData();
			continue;
		}
		if (state !== 1) throw new Error(`asyncify: unexpected state ${state}`);

		exports.asyncify_stop_unwind();
		const wait = pendingAsync;
		pendingAsync = null;
		if (!wait) throw new Error('asyncify: missing pending promise');
		await wait;
		exports.asyncify_start_rewind(asyncifyDataPtr);
	}
}

function getStdinWaitPromise() {
	if (!stdinFd || stdinFd.closed || stdinFd.total > 0) return Promise.resolve();
	if (!stdinWaitPromise) {
		stdinWaitPromise = stdinFd.waitForData().finally(() => {
			stdinWaitPromise = null;
		});
	}
	return stdinWaitPromise;
}

function untar(bytes) {
	const files = [];
	const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	let offset = 0;
	const decoder = new TextDecoder();

	while (offset + 512 <= data.length) {
		const name = decodeTarString(decoder, data, offset, 100);
		const sizeText = decodeTarString(decoder, data, offset + 124, 12);
		const typeflag = data[offset + 156];
		const prefix = decodeTarString(decoder, data, offset + 345, 155);
		if (!name && !prefix) break;
		if (!/^[0-7]+$/.test(sizeText) || ![0, 48, 53].includes(typeflag))
			throw new Error('Invalid runtime archive header');
		const size = parseInt(sizeText, 8);
		const fullName = prefix ? `${prefix}/${name}` : name;
		const bodyStart = offset + 512;
		const bodyEnd = bodyStart + size;
		if (bodyEnd > data.length) throw new Error('Incomplete runtime archive entry');
		const payload = data.subarray(bodyStart, bodyEnd);
		files.push({ name: fullName, type: typeflag === 53 ? 'dir' : 'file', data: payload });
		const blocks = Math.ceil(size / 512);
		offset = bodyStart + blocks * 512;
	}
	return files;
}

function decodeTarString(decoder, data, start, length) {
	let end = start;
	const max = start + length;
	while (end < max && data[end] !== 0) end += 1;
	return decoder.decode(data.subarray(start, end)).trim();
}

function buildFs(entries) {
	const root = new Directory(new Map());
	for (const entry of entries) {
		const clean = entry.name.replace(/^\.\//, '').replace(/\/$/, '');
		if (clean === '.' || !clean) continue;
		const parts = clean.split('/');
		if (/[\\:]/.test(clean) || parts.some((part) => !part || part === '.' || part === '..'))
			throw new Error('Invalid runtime archive path');

		let dir = root;
		for (let i = 0; i < parts.length - 1; i += 1) {
			const part = parts[i];
			if (!dir.contents.has(part)) dir.contents.set(part, new Directory(new Map()));
			const child = dir.contents.get(part);
			if (!(child instanceof Directory)) throw new Error('Invalid runtime directory: ' + part);
			dir = child;
		}

		const leaf = parts[parts.length - 1];
		if (entry.type === 'dir') {
			if (!dir.contents.has(leaf)) dir.contents.set(leaf, new Directory(new Map()));
		} else {
			dir.contents.set(leaf, new File(entry.data, { readonly: true }));
		}
	}

	return root;
}

function ensureDir(root, path) {
	const parts = path.split('/').filter(Boolean);
	let node = root;
	for (const p of parts) {
		if (!node.contents.has(p)) node.contents.set(p, new Directory(new Map()));
		node = node.contents.get(p);
	}
	return node;
}

// The runtime uses the WebAssembly exception-handling extension for Lua longjmp.
function makeEnv(procExit: (code: number) => void) {
	const cLongjmp = new WebAssembly.Tag({ parameters: ['i32'] });
	return {
		flock: () => 0,
		getpid: () => 1,
		uv_random: () => -38,
		uv_wtf8_to_utf16: () => {},
		uv_utf16_length_as_wtf8: () => 0,
		uv_utf16_to_wtf8: () => -38,
		uv_wtf8_length_as_utf16: () => 0,
		__wasm_longjmp: (ptr) => {
			if (procExit) procExit(1);
			throw new WebAssembly.Exception(cLongjmp, [ptr ?? 0]);
		},
		__wasm_setjmp: () => 0,
		__wasm_setjmp_test: () => 0,
		tmpfile: () => 0,
		clock: () => 0n,
		system: () => -1,
		tmpnam: () => 0,
		__c_longjmp: cLongjmp,
	};
}

class RootedPreopenDirectory extends PreopenDirectory {
	fd_fdstat_get() {
		const result = super.fd_fdstat_get();
		// libc's faccessat checks inherited rights before opening existing workspace files.
		result.fdstat.fs_rights_inherited |= BigInt(
			wasi.RIGHTS_FD_READ | wasi.RIGHTS_FD_WRITE | wasi.RIGHTS_FD_READDIR,
		);
		return result;
	}

	#strip(path) {
		return path.replace(/^\/+/, '');
	}
	path_open(dirflags: number, path_str: string, ...rest: [number, bigint, bigint, number]) {
		return super.path_open(dirflags, this.#strip(path_str), ...rest);
	}
	path_filestat_get(flags, path_str) {
		return super.path_filestat_get(flags, this.#strip(path_str));
	}
	path_create_directory(path_str) {
		return super.path_create_directory(this.#strip(path_str));
	}
	path_unlink_file(path_str) {
		return super.path_unlink_file(this.#strip(path_str));
	}
	path_remove_directory(path_str) {
		return super.path_remove_directory(this.#strip(path_str));
	}
	path_link(path_str, inode, allow_dir) {
		return super.path_link(this.#strip(path_str), inode, allow_dir);
	}
	path_readlink(path_str) {
		return super.path_readlink(this.#strip(path_str));
	}
}
