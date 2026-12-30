/** Reading a MapLibre sprite sheet, to draw thumbnails of its images. */

/** Where an image is in the sheet's PNG, as `sprite.json` says. */
export interface SheetImage {
	x: number;
	y: number;
	width: number;
	height: number;
	/** Pixels of the sheet per pixel on the map. */
	pixelRatio: number;
	/** A one-colour image stored as a signed distance field, to be drawn in any colour. */
	sdf: boolean;
}

export interface Sheet {
	images: Record<string, SheetImage>;
	png: CanvasImageSource;
}

/**
 * The sheet at `sprite` (the address without extension), at 2x for a `ratio` above 1. Rejects when
 * either file cannot be loaded.
 */
export async function loadSheet(
	sprite: string,
	ratio = 1,
	loadImage: (url: string) => Promise<CanvasImageSource> = loadPng
): Promise<Sheet> {
	const base = `${sprite}${ratio > 1 ? '@2x' : ''}`;
	const [response, png] = await Promise.all([fetch(`${base}.json`), loadImage(`${base}.png`)]);
	if (!response.ok) throw new Error(`${base}.json: ${response.status}`);
	return { images: parseSheetIndex(await response.json()), png };
}

/** The images of a `sprite.json`; entries without a sound position and size are left out. */
export function parseSheetIndex(value: unknown): Record<string, SheetImage> {
	const images: Record<string, SheetImage> = {};
	if (value === null || typeof value !== 'object') return images;
	for (const [name, entry] of Object.entries(value)) {
		if (name === '__proto__' || entry === null || typeof entry !== 'object') continue;
		const { x, y, width, height, pixelRatio, sdf } = entry as Record<string, unknown>;
		if (![x, y, width, height].every((n) => typeof n === 'number' && n >= 0)) continue;
		images[name] = {
			x: x as number,
			y: y as number,
			width: width as number,
			height: height as number,
			pixelRatio: typeof pixelRatio === 'number' && pixelRatio > 0 ? pixelRatio : 1,
			sdf: sdf === true,
		};
	}
	return images;
}

/**
 * Turns the pixels of a signed distance field into the shape in one colour, in place. As MapLibre
 * reads it, the edge is at three quarters of full alpha, and one pixel is an eighth of it.
 */
export function tintSdf(pixels: Uint8ClampedArray, [r, g, b]: readonly number[]): void {
	for (let i = 0; i < pixels.length; i += 4) {
		const coverage = Math.min(1, Math.max(0, (pixels[i + 3] / 255 - 0.75) * 8 + 0.5));
		pixels[i] = r;
		pixels[i + 1] = g;
		pixels[i + 2] = b;
		pixels[i + 3] = Math.round(coverage * 255);
	}
}

/**
 * Draws one image of the sheet into the canvas, sized to it, a one-colour image in `color`. The
 * canvas is left empty for a name the sheet does not have.
 */
export function drawIcon(
	canvas: HTMLCanvasElement,
	sheet: Sheet,
	name: string,
	color: readonly number[]
): void {
	const image = Object.prototype.hasOwnProperty.call(sheet.images, name)
		? sheet.images[name]
		: undefined;
	canvas.width = image?.width ?? 0;
	canvas.height = image?.height ?? 0;
	canvas.style.width = image ? `${image.width / image.pixelRatio}px` : '';
	canvas.style.height = image ? `${image.height / image.pixelRatio}px` : '';
	const context = image ? canvas.getContext('2d') : null;
	if (!image || !context) return;
	const { x, y, width, height } = image;
	context.drawImage(sheet.png, x, y, width, height, 0, 0, width, height);
	if (!image.sdf) return;
	const data = context.getImageData(0, 0, width, height);
	tintSdf(data.data, color);
	context.putImageData(data, 0, 0);
}

function loadPng(url: string): Promise<CanvasImageSource> {
	return new Promise((resolve, reject) => {
		const image = new Image();
		// A sheet of another origin would otherwise leave the canvas unreadable.
		image.crossOrigin = 'anonymous';
		image.onload = () => resolve(image);
		image.onerror = () => reject(new Error(`${url} could not be loaded`));
		image.src = url;
	});
}
