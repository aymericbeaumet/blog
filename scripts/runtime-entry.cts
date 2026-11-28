// The WASI runtime needs source files and directories, never archive links or devices.
module.exports = function runtimeEntry(name: string, entry: { type: string }) {
	return (
		(entry.type === 'File' || entry.type === 'Directory') &&
		!name.startsWith('/') &&
		!name.includes('\\') &&
		!name.includes(':') &&
		!name.split('/').includes('..')
	);
};
