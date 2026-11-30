// Mulberry32 gives each fixture its own reproducible sequence, independent of test order.
export function stressRandom(seed: number) {
	return (exclusiveMax: number) => {
		seed = (seed + 0x6d2b79f5) | 0;
		let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
		return Math.floor((((value ^ (value >>> 14)) >>> 0) / 2 ** 32) * exclusiveMax);
	};
}
