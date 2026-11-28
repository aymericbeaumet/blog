import assert from 'node:assert/strict';
import { createMemoryFileSystem } from '../src/nvim/filesystem.ts';

export async function testFileSystem() {
	const fs = createMemoryFileSystem();
	assert.deepEqual(await fs.directory(''), []);
	await assert.rejects(fs.write('notes/today', 'one'));
	await fs.mkdir('notes/empty/subdir', true);
	await fs.write('notes/today', 'first');
	await Promise.all([fs.write('notes/today', ' line', true), fs.write('notes/today', '\n', true)]);
	assert.equal(await fs.read('notes/today'), 'first line\n');
	await fs.write('notes/today', '', true);
	assert.equal(await fs.read('notes/today'), 'first line\n');
	await fs.write('notes/today', 'second');
	await assert.rejects(fs.mkdir('notes'));
	await fs.mkdir('notes', true);
	await assert.rejects(fs.write('notes', 'file'));
	await assert.rejects(fs.write('../outside', 'file'));
	await assert.rejects(fs.mkdir('notes/today/child', true));
	assert.deepEqual(await fs.directory('notes/empty'), [['subdir', 'directory']]);
	assert.equal(await fs.read('missing'), null);
	const restored = createMemoryFileSystem(await fs.snapshot());
	assert.equal(await restored.read('notes/today'), 'second');
	assert.deepEqual(await restored.directory('notes/empty/subdir'), []);
	const binary = createMemoryFileSystem([{ path: 'binary', data: new Uint8Array([0, 101]) }]);
	await assert.rejects(binary.read('binary'), /binary/);
	await assert.rejects(binary.write('binary', 'rewrite'), /binary/);
}
