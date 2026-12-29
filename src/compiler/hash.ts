/** MurmurHash2 (32-bit, seed 1) in base 36: short, stable names derived from content alone. */
export function hash(text: string): string {
	const M = 0x5b_d1_e9_95
	let left = text.length
	let h = 1 ^ left
	let i = 0
	while (left >= 4) {
		let k =
			(text.charCodeAt(i) & 255) |
			((text.charCodeAt(i + 1) & 255) << 8) |
			((text.charCodeAt(i + 2) & 255) << 16) |
			((text.charCodeAt(i + 3) & 255) << 24)
		k = Math.imul(k, M)
		k ^= k >>> 24
		h = Math.imul(h, M) ^ Math.imul(k, M)
		left -= 4
		i += 4
	}
	if (left === 3) h ^= (text.charCodeAt(i + 2) & 255) << 16
	if (left >= 2) h ^= (text.charCodeAt(i + 1) & 255) << 8
	if (left >= 1) h = Math.imul(h ^ (text.charCodeAt(i) & 255), M)
	h ^= h >>> 13
	h = Math.imul(h, M)
	h ^= h >>> 15
	return (h >>> 0).toString(36)
}
