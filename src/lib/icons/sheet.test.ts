import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawIcon, loadSheet, parseSheetIndex, tintSdf, type Sheet } from './sheet';

const INDEX = {
	'base:icon-bus': { x: 1, y: 2, width: 34, height: 34, pixelRatio: 2, sdf: true },
	flag: { x: 40, y: 0, width: 10, height: 12 },
	broken: { x: 1 },
};

describe('parseSheetIndex', () => {
	it('reads the images and leaves out broken entries', () => {
		expect(parseSheetIndex(INDEX)).toEqual({
			'base:icon-bus': { x: 1, y: 2, width: 34, height: 34, pixelRatio: 2, sdf: true },
			flag: { x: 40, y: 0, width: 10, height: 12, pixelRatio: 1, sdf: false },
		});
		expect(parseSheetIndex(null)).toEqual({});
	});
});

describe('loadSheet', () => {
	afterEach(() => vi.unstubAllGlobals());

	const stubFetch = (ok: boolean) => {
		const fetch = vi.fn(async () => ({ ok, status: 404, json: async () => INDEX }));
		vi.stubGlobal('fetch', fetch);
		return fetch;
	};
	const image = {} as CanvasImageSource;

	it('loads the 1x or the 2x files', async () => {
		const fetch = stubFetch(true);
		const load = vi.fn(async () => image);
		const sheet = await loadSheet('/sheet/sprite', 1, load);
		expect(fetch).toHaveBeenLastCalledWith('/sheet/sprite.json');
		expect(load).toHaveBeenLastCalledWith('/sheet/sprite.png');
		expect(sheet.png).toBe(image);
		expect(sheet.images.flag.width).toBe(10);
		await loadSheet('/sheet/sprite', 2, load);
		expect(fetch).toHaveBeenLastCalledWith('/sheet/sprite@2x.json');
		expect(load).toHaveBeenLastCalledWith('/sheet/sprite@2x.png');
	});

	it('rejects when the index is missing', async () => {
		stubFetch(false);
		await expect(loadSheet('/sheet/sprite', 1, async () => image)).rejects.toThrow('404');
	});
});

describe('tintSdf', () => {
	it('fills inside the edge, clears outside it, in the colour', () => {
		const pixels = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 191]);
		tintSdf(pixels, [10, 20, 30]);
		expect([...pixels.slice(0, 4)]).toEqual([10, 20, 30, 255]);
		expect(pixels[7]).toBe(0);
		expect(pixels[11]).toBeGreaterThan(110);
		expect(pixels[11]).toBeLessThan(140);
	});
});

describe('drawIcon', () => {
	const sheet: Sheet = { images: parseSheetIndex(INDEX), png: {} as CanvasImageSource };

	const canvasWith = () => {
		const data = new Uint8ClampedArray([0, 0, 0, 255]);
		const context = {
			drawImage: vi.fn(),
			getImageData: vi.fn(() => ({ data })),
			putImageData: vi.fn(),
		};
		const canvas = document.createElement('canvas');
		canvas.getContext = (() => context) as unknown as HTMLCanvasElement['getContext'];
		return { canvas, context, data };
	};

	it('crops the image at its size on the map, and tints a one-colour one', () => {
		const { canvas, context, data } = canvasWith();
		drawIcon(canvas, sheet, 'base:icon-bus', [1, 2, 3]);
		expect([canvas.width, canvas.style.width]).toEqual([34, '17px']);
		expect(context.drawImage).toHaveBeenCalledWith(sheet.png, 1, 2, 34, 34, 0, 0, 34, 34);
		expect([...data]).toEqual([1, 2, 3, 255]);
	});

	it('draws a full-colour image as it is, and nothing for an unknown name', () => {
		const { canvas, context } = canvasWith();
		drawIcon(canvas, sheet, 'flag', [1, 2, 3]);
		expect(context.getImageData).not.toHaveBeenCalled();
		drawIcon(canvas, sheet, 'nope', [1, 2, 3]);
		expect(canvas.width).toBe(0);
		expect(context.drawImage).toHaveBeenCalledTimes(1);
	});
});
