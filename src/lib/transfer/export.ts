import type { StyleSpecification } from 'maplibre-gl';

/** How a style.json is written out: readable, or as small as it goes. */
export type JsonFormat = 'pretty' | 'minified';

/**
 * A style as JSON.
 *
 * `'minified'` is what a style actually served to a browser should be — a pretty-printed style is
 * roughly a third larger for indentation nobody reads. `'pretty'` is for reading it here, and for
 * putting it under version control.
 */
export function styleJson(style: StyleSpecification, format: JsonFormat = 'pretty'): string {
	return format === 'minified' ? JSON.stringify(style) : JSON.stringify(style, null, 2);
}

/** Bytes as `1.2 kB` / `340 kB` / `1.1 MB`, for telling someone how big the download is. */
export function formatSize(bytes: number): string {
	if (bytes < 1000) return `${bytes} B`;
	if (bytes < 1000 * 1000) return `${(bytes / 1000).toFixed(1)} kB`;
	return `${(bytes / 1000 / 1000).toFixed(1)} MB`;
}

/** The byte length of `text` as UTF-8 — what the file will actually weigh, not its character count. */
export function byteLength(text: string): number {
	return new TextEncoder().encode(text).length;
}

/**
 * Offers `text` as a file download.
 *
 * Through a Blob URL rather than a `data:` URL: a style.json runs to hundreds of kilobytes, and
 * `encodeURIComponent` of that is both slow and up to triple the size, which some browsers refuse.
 */
export function downloadText(text: string, filename: string, type = 'application/json'): void {
	const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
	const a = document.createElement('a');
	a.setAttribute('href', url);
	a.setAttribute('download', filename);
	document.body.appendChild(a);
	a.click();
	a.remove();
	// The object URL holds the blob in memory until it is released; the click has already read it.
	URL.revokeObjectURL(url);
}

/**
 * The file name a style.json downloads under: named after the basemap the styler is bound to
 * (`US West` → `us-west-style.json`), `style.json` otherwise. The SeaVektra app's form is the plain
 * name; the form for any MapLibre page gets `-web`.
 */
export function styleFileName(audience: 'web' | 'app', basemapName?: string): string {
	const slug = (basemapName ?? '')
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	if (!slug) return audience === 'app' ? 'app-style.json' : 'style.json';
	return audience === 'app' ? `${slug}-style.json` : `${slug}-web-style.json`;
}

export function downloadStyle(
	style: StyleSpecification,
	format: JsonFormat = 'pretty',
	filename = 'style.json'
): void {
	downloadText(styleJson(style, format), filename);
}

/** Copies `text` to the clipboard. Says nothing itself — the caller reports it. */
export async function copyText(text: string): Promise<void> {
	await navigator.clipboard.writeText(text);
}
