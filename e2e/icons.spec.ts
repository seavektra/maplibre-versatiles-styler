import { crc32, deflateSync } from 'node:zlib';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { byteRange, pmtilesArchive } from './pmtiles-archive';
import { getMapStyle } from './helpers';

/** A basemap styler with an icon library, on a page of its own with everything it loads stubbed. */
const PAGE = 'http://localhost:5173/icons-e2e.html';
const SPRITE = 'http://localhost:5173/icons-e2e/sprite';
const ARCHIVE = 'http://localhost:5173/icons-e2e/basemap.pmtiles';

const HTML = `<!doctype html>
<style>body { margin: 0 } #map { position: absolute; inset: 0 }</style>
<div id="map"></div>
<script type="module">
	import * as maplibregl from '/node_modules/maplibre-gl/dist/maplibre-gl.mjs';
	import Styler from '/src/index.ts';
	const map = (window._map = new maplibregl.Map({ container: 'map', zoom: 2 }));
	const saved = localStorage.getItem('saved');
	map.addControl(new Styler({
		origin: 'https://tiles.versatiles.org',
		addProtocol: maplibregl.addProtocol,
		open: true,
		icons: {
			sprite: '/icons-e2e/sprite',
			list: [
				{ name: 'base:icon-bus', recolorable: true, source: 'versatiles' },
				{ name: 'ferry-stop', recolorable: true, source: 'library' },
				{ name: 'red-buoy', recolorable: false, source: 'library' },
				{ name: 'red-buoy.night', recolorable: false, source: 'library' },
			],
		},
		basemap: {
			name: 'Test',
			tileset: { name: 'basemap.pmtiles', url: '${ARCHIVE}' },
			mapping: { version: 1 },
			state: saved ? JSON.parse(saved) : null,
			onsave: async (state) => localStorage.setItem('saved', JSON.stringify(state)),
		},
	}), 'top-left');
</script>`;

/** A PNG of one colour, `size` pixels square. */
function png(size: number): Buffer {
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type), data]);
		const length = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		const check = Buffer.alloc(4);
		check.writeUInt32BE(crc32(body));
		return Buffer.concat([length, body, check]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(size, 0);
	header.writeUInt32BE(size, 4);
	header.set([8, 6], 8);
	const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 4, 255)]);
	const pixels = deflateSync(Buffer.concat(Array.from({ length: size }, () => row)));
	return Buffer.concat([
		Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
		chunk('IHDR', header),
		chunk('IDAT', pixels),
		chunk('IEND', Buffer.alloc(0)),
	]);
}

async function stub(page: Page) {
	const archive = pmtilesArchive({
		vector_layers: ['public_transport', 'pois', 'streets', 'water_polygons'].map((id) => ({
			id,
			fields: { kind: 'String' },
		})),
	});
	await page.route('https://tiles.versatiles.org/**', (route) => route.fulfill({ status: 204 }));
	await page.route(PAGE, (route) => route.fulfill({ contentType: 'text/html', body: HTML }));
	await page.route(ARCHIVE, (route) => {
		const { body, contentRange } = byteRange(archive, route.request().headers().range);
		return route.fulfill({
			status: 206,
			body: Buffer.from(body),
			headers: { 'Content-Range': contentRange },
		});
	});
	const image = { x: 0, y: 0, width: 16, height: 16, pixelRatio: 1 };
	const index = {
		'base:icon-bus': { ...image, sdf: true },
		'ferry-stop': { ...image, sdf: true },
		'red-buoy': image,
	};
	await page.route(`${SPRITE}*.json`, (route) => route.fulfill({ json: index }));
	await page.route(`${SPRITE}*.png`, (route) =>
		route.fulfill({ contentType: 'image/png', body: png(16) })
	);
}

function row(scope: Locator, label: string): Locator {
	return scope.locator('.entry', { has: scope.page().locator(`label:text-is("${label}")`) });
}

/** Opens the form of the bus stops layer: Layers › Transit › Stops › symbol-transit-bus. */
async function openBusStops(page: Page): Promise<Locator> {
	const layers = page.locator(
		'.maplibregl-versatiles-styler details:has(summary:has-text("Layers"))'
	);
	await layers.locator('summary').click();
	await row(layers, 'Transit').locator('button.expander').click();
	await row(layers, 'Stops').locator('button.expander').click();
	await row(layers, 'symbol-transit-bus').locator('button.expander').click();
	return row(layers, 'symbol-transit-bus').locator(
		'xpath=following-sibling::div[contains(@class, "nested")][1]'
	);
}

async function busLayer(page: Page) {
	const style = await getMapStyle(page);
	return {
		sprite: (style as unknown as { sprite: unknown }).sprite,
		layer: style.layers.find((layer) => layer.id === 'symbol-transit-bus'),
	};
}

test('picks an icon for the bus stops, saves it and reopens with it', async ({ page }) => {
	await stub(page);
	await page.goto(PAGE);
	let form = await openBusStops(page);
	await expect(row(form, 'Text colour')).toHaveCount(1);
	await expect
		.poll(async () => (await busLayer(page)).layer?.layout?.['icon-image'])
		.toBe('base:icon-bus');
	expect((await busLayer(page)).sprite).toBe(SPRITE);

	await row(form, 'Icon').getByRole('button', { name: 'Icon: base:icon-bus' }).click();
	const picker = page.getByRole('dialog', { name: 'Icon: pick an icon' });
	await expect(picker.locator('h5')).toHaveText(['Our icons', 'VersaTiles']);
	await expect(picker.getByRole('button', { name: 'red-buoy.night' })).toHaveCount(0);
	// The thumbnail is drawn from the sheet.
	await expect(
		picker.getByRole('button', { name: 'ferry-stop' }).locator('canvas')
	).toHaveAttribute('width', '16');

	// A full-colour icon takes no colour.
	await picker.getByRole('searchbox').fill('buoy');
	await expect(picker.locator('button.icon-tile')).toHaveCount(1);
	await picker.getByRole('button', { name: 'red-buoy' }).click();
	await expect(picker).toHaveCount(0);
	await expect(row(form, 'Icon colour').locator('input.color-text')).toBeDisabled();

	await row(form, 'Icon').getByRole('button', { name: 'Icon: red-buoy' }).click();
	await picker.getByRole('button', { name: 'ferry-stop' }).click();
	await row(form, 'Icon colour').locator('input.color-text').fill('#1d4e89');
	await row(form, 'Icon colour').locator('input.color-text').press('Enter');
	await expect
		.poll(async () => (await busLayer(page)).layer)
		.toMatchObject({
			layout: { 'icon-image': 'ferry-stop' },
			paint: { 'icon-color': '#1D4E89' },
		});

	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Saved');
	await page.reload();
	form = await openBusStops(page);
	await expect(row(form, 'Icon').getByRole('button', { name: 'Icon: ferry-stop' })).toBeVisible();
	await expect
		.poll(async () => (await busLayer(page)).layer?.layout?.['icon-image'])
		.toBe('ferry-stop');

	// Reset returns to the theme's icon.
	await row(form, 'Icon').locator('button.reset').click();
	await expect
		.poll(async () => (await busLayer(page)).layer?.layout?.['icon-image'])
		.toBe('base:icon-bus');
});
