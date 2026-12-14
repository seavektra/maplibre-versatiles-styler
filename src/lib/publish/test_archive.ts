/**
 * PMTiles archives for the tests of the headless build, served over a stubbed `fetch` with range
 * requests, as a page reads them.
 */

import { vi } from 'vitest';

function varint(n: number): number[] {
	const bytes: number[] = [];
	while (n >= 0x80) {
		bytes.push((n & 0x7f) | 0x80);
		n = Math.floor(n / 128);
	}
	bytes.push(n);
	return bytes;
}

/** A PMTiles v3 archive of one uncompressed tile at zoom 0, with this metadata. */
export function archive(metadata: object, tileType: number): Uint8Array {
	const tile = new Uint8Array([0x1a, 0]);
	const meta = new TextEncoder().encode(JSON.stringify(metadata));
	const dir = new Uint8Array([
		...varint(1),
		...varint(0),
		...varint(1),
		...varint(tile.length),
		...varint(1),
	]);
	const header = new DataView(new ArrayBuffer(127));
	new Uint8Array(header.buffer).set(new TextEncoder().encode('PMTiles'), 0);
	header.setUint8(7, 3);
	let pos = 127;
	const u64 = (at: number, value: number) => header.setBigUint64(at, BigInt(value), true);
	u64(8, pos);
	u64(16, dir.length);
	pos += dir.length;
	u64(24, pos);
	u64(32, meta.length);
	pos += meta.length;
	u64(40, pos);
	u64(48, 0);
	u64(56, pos);
	u64(64, tile.length);
	u64(72, 1);
	u64(80, 1);
	u64(88, 1);
	header.setUint8(96, 1);
	header.setUint8(97, 1);
	header.setUint8(98, 1);
	header.setUint8(99, tileType);
	header.setUint8(100, 0);
	header.setUint8(101, 14);
	header.setInt32(102, -10e7, true);
	header.setInt32(106, -10e7, true);
	header.setInt32(110, 10e7, true);
	header.setInt32(114, 10e7, true);
	const bytes = new Uint8Array(pos + tile.length);
	bytes.set(new Uint8Array(header.buffer), 0);
	bytes.set(dir, 127);
	bytes.set(meta, 127 + dir.length);
	bytes.set(tile, pos);
	return bytes;
}

/**
 * Serves the files with range requests over a stubbed `fetch`, and lists what was fetched. The test
 * undoes the stub with `vi.unstubAllGlobals()`.
 */
export function serve(files: Record<string, Uint8Array>): string[] {
	const fetched: string[] = [];
	vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		fetched.push(url);
		const file = files[url];
		if (!file) return new Response('', { status: 404 });
		const range = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {})).get(
			'range'
		);
		const [, a, b] = /bytes=(\d+)-(\d*)/.exec(range ?? 'bytes=0-') ?? [];
		const start = Number(a);
		const end = Math.min(b ? Number(b) : file.length - 1, file.length - 1);
		return new Response(file.slice(start, end + 1), {
			status: 206,
			headers: { 'content-range': `bytes ${start}-${end}/${file.length}`, etag: '"1"' },
		});
	});
	return fetched;
}
