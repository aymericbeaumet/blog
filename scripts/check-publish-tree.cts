const { lstatSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

// Both Hugo and the Pages artifact archiver can follow links while copying.
module.exports = function checkPublishTree(root: string) {
	if (!lstatSync(root).isDirectory()) throw new Error('Expected a real directory: ' + root);
	for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
		if (!entry.isDirectory() && !entry.isFile()) {
			throw new Error(
				'Only regular files and directories can be published: ' +
					join(entry.parentPath, entry.name),
			);
		}
	}
};
