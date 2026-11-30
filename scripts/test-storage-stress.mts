import assert from 'node:assert/strict';
import { createGuestFileSystem } from '../src/nvim/workspace.ts';
import { createMemoryFileSystem } from '../src/nvim/filesystem.ts';
import { stressRandom } from './stress-random.mts';

const current = 'aymeric.nvim.file.v1/';
const legacy = 'tmax.nvim.file.v1/';

// Storage keys are enumerable. Restrict failures to writes so an exhausted
// browser can still read its files, then retry the migration after freeing space.
async function withStorage(run: (control: { writesLeft: number }) => Promise<void>) {
	const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
	const control = { writesLeft: Infinity };
	const storage = Object.create({
		getItem(key: string) {
			return Object.hasOwn(this, key) ? this[key] : null;
		},
		setItem(key: string, value: string) {
			if (control.writesLeft === 0) throw new DOMException('Storage full', 'QuotaExceededError');
			control.writesLeft--;
			this[key] = value;
		},
		removeItem(key: string) {
			delete this[key];
		},
	});
	Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
	try {
		await run(control);
	} finally {
		if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
		else Reflect.deleteProperty(globalThis, 'localStorage');
	}
}

async function exerciseWrites(seed: number) {
	const random = stressRandom(seed);
	const names = ['café', 'cafe\u0301', '日記 🗓️', '.draft', 'README.md'];
	const paths = ['notes', '私のメモ'].flatMap((dir) => names.map((name) => dir + '/' + name));
	const originals = { [paths[0]]: 'first edition', [paths.at(-1)!]: 'published' };
	const model = new Map(Object.entries(originals));
	const fragments = ['', '🌳', '\ufefftitle', 'نص', '\r\n', 'e\u0301', '\t日記'];
	const open = () => createGuestFileSystem(originals, [], {}, () => {});
	let guest = open();
	for (let batch = 0; batch < 24; batch++) {
		const label = 'seed ' + seed + ', batch ' + batch;
		const writes: Promise<void>[] = [];
		for (let step = 0; step < 24; step++) {
			const path = paths[random(paths.length)];
			const append = random(3) !== 0;
			const text = fragments[random(fragments.length)];
			if (step === 11) {
				writes.push(assert.rejects(guest.write(path, 'invalid\0text'), /binary/, label));
			} else {
				writes.push(guest.write(path, text, append));
				model.set(path, (append ? model.get(path) || '' : '') + text);
			}
		}
		await Promise.all(writes);
		// Exercise both directions of the handoff between the shell and Neovim.
		const snapshot = await guest.mount();
		const native = createMemoryFileSystem(snapshot);
		guest.attach(native, async () => {});
		for (const [path, value] of model)
			assert.equal(await guest.read(path), value, label + ': ' + path);
		const edited = paths[random(paths.length)];
		const original = originals[edited] ?? 'after handoff #' + batch;
		await guest.write(edited, original);
		model.set(edited, original);
		guest.detach(await native.snapshot());
		assert.equal(await guest.read(edited), original, label);
		guest = open();
		for (const [path, value] of model)
			assert.equal(await guest.read(path), value, label + ': reopened ' + path);
		if (Object.hasOwn(originals, edited))
			assert.equal(localStorage.getItem(current + edited), null, label);
	}
}

async function exerciseMigration(writesLeft: number, reverse: boolean, canonicalExists: boolean) {
	await withStorage(async (control) => {
		const path = 'notes/café.md';
		const aliases = { 'posts/one': path, 'posts/two': path, 'posts/three': path };
		const records = [
			[legacy + 'posts/one', 'oldest edit'],
			[current + 'posts/two', 'another edit'],
			[legacy + 'posts/three', 'third edit'],
			[current + 'recovered/' + path, 'previous recovery'],
		];
		if (canonicalExists) records.push([current + path, 'current edit']);
		if (reverse) records.reverse();
		for (const [key, value] of records) localStorage.setItem(key, value);
		const expected = records.map(([, value]) => value).sort();
		const label = JSON.stringify({ writesLeft, reverse, canonicalExists });
		control.writesLeft = writesLeft;
		// Reopen twice under the same quota and twice after storage recovers.
		for (let boot = 0; boot < 4; boot++) {
			if (boot === 2) control.writesLeft = Infinity;
			const guest = createGuestFileSystem({ [path]: 'published edition' }, [], aliases, () => {});
			const files = (await guest.mount()).filter((entry) => 'data' in entry);
			const actual = files.map((file) => new TextDecoder().decode(file.data)).sort();
			assert.deepEqual(actual, expected, label + ', boot ' + boot);
			if (canonicalExists) assert.equal(await guest.read(path), 'current edit', label);
			assert.equal(await guest.read('recovered/' + path), 'previous recovery', label);
		}
		for (const [key] of records.filter(([key]) => key.includes('/posts/'))) {
			assert.equal(localStorage.getItem(key), null, label + ': obsolete key ' + key);
		}
	});
}

async function exerciseCatalogChanges() {
	await withStorage(async (control) => {
		const oldCatalog = { 'notes/archive': 'index', 'projects/tool/readme': 'guide' };
		const nextCatalog = { 'notes/archive/2023': 'new index', 'projects/tool': 'new guide' };
		const open = (files: Record<string, string>) => createGuestFileSystem(files, [], {}, () => {});
		let guest = open(oldCatalog);
		await guest.write('notes/archive', 'my index');
		await guest.write('projects/tool/readme', 'my guide');
		await guest.write('projects/drafts.md', 'my draft');
		guest = open(nextCatalog);
		assert.deepEqual(await guest.directory('notes/archive'), [['2023', 'file']]);
		assert.equal(await guest.read('projects/tool'), 'new guide');
		assert.equal(await guest.read('projects/drafts.md'), 'my draft');
		// A site rollback makes files hidden by the new catalog accessible again.
		guest = open(oldCatalog);
		assert.equal(await guest.read('notes/archive'), 'my index');
		assert.equal(await guest.read('projects/tool/readme'), 'my guide');
		control.writesLeft = 0;
		await guest.write('projects/drafts.md', ' session change', true);
		assert.equal(await guest.read('projects/drafts.md'), 'my draft session change');
		assert.equal(await open(oldCatalog).read('projects/drafts.md'), 'my draft');
		control.writesLeft = Infinity;
		await guest.write('projects/drafts.md', ' saved again', true);
		assert.equal(
			await open(oldCatalog).read('projects/drafts.md'),
			'my draft session change saved again',
		);
	});
}

export async function testStorageStress() {
	await exerciseCatalogChanges();
	for (const seed of [13, 7331, 912811]) await withStorage(() => exerciseWrites(seed));
	for (const writesLeft of [0, 1, 2, 3]) {
		for (const reverse of [false, true]) {
			for (const exists of [false, true]) await exerciseMigration(writesLeft, reverse, exists);
		}
	}
}
