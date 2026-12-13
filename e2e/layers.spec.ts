import { test, expect, type Page, type Locator } from '@playwright/test';
import { getMapStyle } from './helpers';

function section(page: Page, title: string): Locator {
	return page.locator(`.maplibregl-versatiles-styler details:has(summary:has-text("${title}"))`);
}

function row(scope: Locator, label: string): Locator {
	return scope.locator('.entry', { has: scope.page().locator(`label:text-is("${label}")`) });
}

async function layer(page: Page, id: string) {
	const style = await getMapStyle(page);
	return style.layers.find((l) => l.id === id);
}

async function hashConfig(page: Page): Promise<unknown> {
	const match = page.url().match(/config=([^&]+)/);
	if (!match) return {};
	return JSON.parse(atob(match[1].replace(/-/g, '+').replace(/_/g, '/')));
}

async function setRange(range: Locator, value: number) {
	await range.fill(String(value));
	await range.dispatchEvent('change');
}

/** Opens the Layers section and Roads › Streets › Residential, a leaf group with line layers. */
async function openResidential(page: Page): Promise<Locator> {
	const layers = section(page, 'Layers');
	await layers.locator('summary').click();
	for (const group of ['Roads', 'Streets', 'Residential']) {
		await row(layers, group).locator('button.expander').click();
	}
	return layers;
}

/** The fields of an expanded group, which come right after its row. */
function groupBody(scope: Locator, label: string): Locator {
	return row(scope, label).locator(
		'xpath=following-sibling::div[contains(@class, "group-body")][1]'
	);
}

/** The form of an expanded style layer, which comes right after its row. */
function layerForm(scope: Locator, id: string): Locator {
	return row(scope, id).locator('xpath=following-sibling::div[contains(@class, "nested")][1]');
}

test.beforeEach(async ({ page }) => {
	await page.goto('/#panel=open');
	await page.waitForSelector('.maplibregl-versatiles-styler', { state: 'attached' });
});

test.describe('layers', () => {
	test('lists the layer groups, with sub-groups behind expanders', async ({ page }) => {
		const layers = section(page, 'Layers');
		await layers.locator('summary').click();
		for (const label of ['Land', 'Water', 'Roads', 'Buildings', 'POIs', 'Labels']) {
			await expect(row(layers, label)).toHaveCount(1);
		}
		await expect(row(layers, 'Motorways')).toHaveCount(0);
		await row(layers, 'Roads').locator('button.expander').click();
		await expect(row(layers, 'Motorways')).toHaveCount(1);
		await row(layers, 'Streets').locator('button.expander').click();
		await expect(row(layers, 'Residential')).toHaveCount(1);
	});

	test('hiding a group removes its layers and stores it compactly', async ({ page }) => {
		const layers = section(page, 'Layers');
		await layers.locator('summary').click();
		expect(await layer(page, 'label-place-city')).toBeDefined();

		await layers.getByRole('checkbox', { name: 'Show Labels' }).uncheck();
		await expect.poll(() => layer(page, 'label-place-city')).toBeUndefined();
		expect(await layer(page, 'street-motorway')).toBeDefined();
		await expect.poll(() => hashConfig(page)).toEqual({ layers: { labels: false } });
	});

	test('fading a group bakes the opacity into its layers', async ({ page }) => {
		const layers = section(page, 'Layers');
		await layers.locator('summary').click();
		const before = JSON.stringify((await layer(page, 'street-motorway'))?.paint);

		await setRange(row(layers, 'Roads').locator('input[type="range"]'), 50);
		await expect
			.poll(async () => JSON.stringify((await layer(page, 'street-motorway'))?.paint))
			.not.toEqual(before);
		await expect(row(layers, 'Roads').locator('.value')).toHaveText('50%');
		await expect.poll(() => hashConfig(page)).toEqual({ layers: { roads: 0.5 } });
	});

	test('a changed sub-group makes its parent mixed; reset restores it', async ({ page }) => {
		const layers = section(page, 'Layers');
		await layers.locator('summary').click();
		const roads = row(layers, 'Roads');
		await roads.locator('button.expander').click();
		await layers.getByRole('checkbox', { name: 'Show Motorways' }).uncheck();
		await expect(row(layers, 'Motorways').locator('label')).toHaveCSS(
			'text-decoration-line',
			'line-through'
		);

		const roadsCheckbox = layers.getByRole('checkbox', { name: 'Show Roads' });
		await expect(roadsCheckbox).toBeChecked({ indeterminate: true });
		await expect(roads.locator('.value')).toHaveText('—');
		await expect.poll(() => layer(page, 'street-motorway')).toBeUndefined();

		await roads.locator('button.reset').click();
		await expect.poll(() => layer(page, 'street-motorway')).toBeDefined();
		await expect(roadsCheckbox).toBeChecked();
		await expect.poll(() => hashConfig(page)).toEqual({});
	});

	test('a border has a dash and a width behind its expander', async ({ page }) => {
		const layers = section(page, 'Layers');
		await layers.locator('summary').click();
		await row(layers, 'Boundaries').locator('button.expander').click();
		await expect(row(layers, 'Disputed')).toHaveCount(1);
		const dash = async () => (await layer(page, 'boundary-state'))?.paint?.['line-dasharray'];
		const usual = JSON.stringify(await dash());
		expect(usual).toBeDefined();

		const states = row(layers, 'States');
		await states.locator('button.expander').click();
		const line = row(layers, 'Line');
		await expect(line.getByRole('radio', { name: 'Dashed' })).toBeChecked();
		await expect(row(layers, 'Pattern')).toHaveCount(0);

		await line.getByRole('radio', { name: 'Solid' }).click();
		await expect.poll(dash).toBeUndefined();
		await expect
			.poll(() => hashConfig(page))
			.toEqual({ layers: { boundaries: { state: { dashed: false } } } });

		await line.getByRole('radio', { name: 'Custom' }).click();
		const pattern = row(layers, 'Pattern').locator('input[type="text"]');
		await pattern.fill('4 2');
		await pattern.press('Enter');
		await expect.poll(dash).toEqual([4, 2]);

		// The opacity of the group and of its parent leave the line style alone.
		await setRange(row(layers, 'Boundaries').locator('input[type="range"]'), 50);
		await setRange(row(layers, 'Width').locator('input[type="range"]'), 42);
		await expect(row(layers, 'Width').locator('.value')).toHaveText('2×');
		await expect
			.poll(() => hashConfig(page))
			.toEqual({
				layers: {
					boundaries: {
						country: 0.5,
						state: { opacity: 0.5, dashed: [4, 2], width: 2 },
						disputed: 0.5,
					},
				},
			});

		// The reset of the row takes back the whole line: its opacity, its dash and its width.
		await states.locator('button.reset').click();
		await expect.poll(async () => JSON.stringify(await dash())).toBe(usual);
		await expect(line.getByRole('radio', { name: 'Dashed' })).toBeChecked();
		await expect
			.poll(() => hashConfig(page))
			.toEqual({ layers: { boundaries: { country: 0.5, disputed: 0.5 } } });
	});

	test('a min zoom equal to the group’s placeholder is kept and survives a reload', async ({
		page,
	}) => {
		const layers = section(page, 'Layers');
		await layers.locator('summary').click();
		await row(layers, 'Boundaries').locator('button.expander').click();
		// The group's own fields come right after its row, in the group body that follows it.
		const minZoom = () =>
			row(section(page, 'Layers'), 'Boundaries')
				.locator('xpath=following-sibling::div[contains(@class, "group-body")][1]')
				.locator('.entry', { has: page.locator('label:text-is("Min zoom")') })
				.first();
		const value = minZoom().locator('button.value');
		// The theme's zooms come once the tiles' TileJSON is in: until then the field says "no limit".
		await expect(value).toHaveText(/^\d+$/);
		const placeholder = (await value.textContent())!.trim();
		await expect(minZoom()).not.toHaveClass(/modified/);

		await value.click();
		await minZoom().locator('input.value-input').fill(placeholder);
		await minZoom().locator('input.value-input').press('Enter');
		await expect.poll(() => page.url()).toContain('styles=');
		expect(page.url()).not.toMatch(/[&#]zooms=/);
		await expect(minZoom()).toHaveClass(/modified/);

		await page.reload();
		await page.waitForSelector('.maplibregl-versatiles-styler', { state: 'attached' });
		await section(page, 'Layers').locator('summary').click();
		await row(section(page, 'Layers'), 'Boundaries').locator('button.expander').click();
		await expect(minZoom().locator('button.value')).toHaveText(placeholder);
		await expect(minZoom()).toHaveClass(/modified/);
		expect(page.url()).toContain('styles=');
	});

	test('a style layer gets its own colour, and the group’s other layers keep theirs', async ({
		page,
	}) => {
		const layers = await openResidential(page);
		const color = async (id: string) => (await layer(page, id))?.paint?.['line-color'];
		const others = JSON.stringify([
			await color('street-livingstreet'),
			await color('street-minor:outline'),
		]);

		await row(layers, 'street-minor').locator('button.expander').click();
		const colour = row(layerForm(layers, 'street-minor'), 'Colour').locator('input.color-text');
		await colour.fill('#ff0000');
		await colour.press('Enter');

		await expect.poll(() => color('street-minor')).toMatch(/^#ff0000$/i);
		expect(
			JSON.stringify([await color('street-livingstreet'), await color('street-minor:outline')])
		).toBe(others);
		await expect(row(layers, 'street-minor')).toHaveClass(/modified/);
	});

	test('a style layer shows the fade its group sets, and where it comes from', async ({ page }) => {
		const layers = await openResidential(page);
		// The group's own Fade in comes first in its body, before the rows of its style layers.
		const fadeIn = groupBody(layers, 'Residential')
			.locator('.entry', { has: page.locator('label:text-is("Fade in")') })
			.first();
		await fadeIn.locator('button.value').click();
		await fadeIn.locator('input.value-input').fill('2');
		await fadeIn.locator('input.value-input').press('Enter');
		await expect(fadeIn).toHaveClass(/modified/);

		await row(layers, 'street-minor').locator('button.expander').click();
		const layerFade = row(layerForm(layers, 'street-minor'), 'Fade in');
		await expect(layerFade.locator('button.value')).toHaveText('2 zooms');
		await expect(layerFade.locator('.note')).toHaveText('from Roads › Streets › Residential');
		await expect(layerFade).not.toHaveClass(/modified/);
	});

	test('the reset of a group clears the styles of its layers', async ({ page }) => {
		const layers = await openResidential(page);
		const color = async () => (await layer(page, 'street-minor'))?.paint?.['line-color'];
		const usual = JSON.stringify(await color());

		await row(layers, 'street-minor').locator('button.expander').click();
		const colour = row(layerForm(layers, 'street-minor'), 'Colour').locator('input.color-text');
		await colour.fill('#ff0000');
		await colour.press('Enter');
		await expect.poll(color).toMatch(/^#ff0000$/i);
		await expect.poll(() => page.url()).toContain('styles=');

		await row(layers, 'Residential').locator('button.reset').click();
		await expect.poll(async () => JSON.stringify(await color())).toBe(usual);
		await expect(row(layers, 'street-minor')).not.toHaveClass(/modified/);
		await expect.poll(() => page.url()).not.toContain('styles=');
	});

	test('Merge layers draws a group as fewer map layers and says how many', async ({ page }) => {
		const layers = await openResidential(page);
		const count = async () => (await getMapStyle(page)).layers.length;
		const before = await count();
		/** Whether the layer is drawn on its own: there, and not the first layer of a run. */
		const drawnOnItsOwn = async (id: string) => {
			const found = await layer(page, id);
			return found !== undefined && found.metadata?.['seavektra:mergedFrom'] === undefined;
		};
		expect(await drawnOnItsOwn('street-minor')).toBe(true);

		// Residential is a leaf group: the box on its own form merges only its own style layers.
		const merge = row(groupBody(layers, 'Residential'), 'Merge layers').first();
		await merge.locator('input[type="checkbox"]').check();
		await expect(merge).toHaveClass(/modified/);
		await expect(merge.locator('button.reset')).toBeEnabled();
		await expect.poll(count).toBeLessThan(before);
		// Merged away (no layer of its own) or the first of its run (it carries its members).
		await expect.poll(() => drawnOnItsOwn('street-minor')).toBe(false);
		await expect(groupBody(layers, 'Residential').locator('.merge-summary').first()).toContainText(
			/Draws \d+ style layers as \d+\./
		);

		// The group's ⓘ lists every style layer, with the run each is merged into.
		await layers.getByRole('button', { name: 'About Residential' }).click();
		const tip = page.getByRole('tooltip');
		await expect(tip.locator('.group-info-caption')).toContainText('Merge layers is on');
		await expect(tip.locator('th', { hasText: 'Merged into' })).toBeVisible();
		await expect(tip.locator('td.merged-into').first()).not.toHaveText('');
		await page.keyboard.press('Escape');
		await expect(tip).toHaveCount(0);

		// A layer opts out: its form says it is drawn on its own.
		await row(layers, 'street-minor').locator('button.expander').click();
		const own = row(layerForm(layers, 'street-minor'), 'Merge layers');
		await expect(own.locator('.note')).toHaveText('from Roads › Streets › Residential');
		await own.locator('input[type="checkbox"]').uncheck();
		await expect(layerForm(layers, 'street-minor').locator('.merge-summary')).toContainText(
			'Drawn on its own. The other Residential layers still merge'
		);
		// Not stored as a value equal to the group's, but as its own: it can be reset.
		await expect(own).toHaveClass(/modified/);
		await expect(own.locator('button.reset')).toBeEnabled();
		await expect.poll(() => drawnOnItsOwn('street-minor')).toBe(true);
	});

	test('3D buildings extrude the buildings', async ({ page }) => {
		const layers = section(page, 'Layers');
		await layers.locator('summary').click();
		expect(await layer(page, 'building-3d')).toBeUndefined();

		await row(layers, '3D buildings').locator('input[type="checkbox"]').check();
		await expect.poll(async () => (await layer(page, 'building-3d'))?.type).toBe('fill-extrusion');
		await expect.poll(() => hashConfig(page)).toEqual({ features: { buildings: 'extruded' } });
	});
});

test.describe('label style', () => {
	test('spacing and tilt of line labels', async ({ page }) => {
		const labels = section(page, 'Labels');
		await labels.locator('summary').click();

		await setRange(row(labels, 'Spacing').locator('input[type="range"]'), 200);
		await expect
			.poll(async () => (await layer(page, 'label-street-residential'))?.layout?.['symbol-spacing'])
			.toBe(500);

		await row(labels, 'Tilted line labels').getByRole('radio', { name: 'Upright' }).click();
		await expect
			.poll(
				async () =>
					(await layer(page, 'label-street-residential'))?.layout?.['text-pitch-alignment']
			)
			.toBe('viewport');
		await expect
			.poll(() => hashConfig(page))
			.toEqual({ text: { spacing: 2, pitchAlignment: 'viewport' } });
	});
});

test.describe('terrain & hillshade', () => {
	test('terrain exaggeration', async ({ page }) => {
		const elevation = section(page, 'Terrain & hillshade');
		await elevation.locator('summary').click();
		await expect(row(elevation, 'Exaggeration')).toHaveCount(0);

		await row(elevation, 'Terrain').locator('input[type="checkbox"]').check();
		await setRange(row(elevation, 'Exaggeration').locator('input[type="range"]'), 200);
		await expect
			.poll(async () => (await getMapStyle(page)) as unknown as { terrain?: unknown })
			.toMatchObject({ terrain: { exaggeration: 2 } });
		await expect
			.poll(() => hashConfig(page))
			.toEqual({ features: { terrain: { exaggeration: 2 } } });
	});

	test('hillshade details', async ({ page }) => {
		const elevation = section(page, 'Terrain & hillshade');
		await elevation.locator('summary').click();

		await row(elevation, 'Hillshade').locator('input[type="checkbox"]').check();
		await expect.poll(() => hashConfig(page)).toEqual({ features: { hillshade: true } });

		const shadow = row(elevation, 'Shadow Color').locator('input.color-text');
		await shadow.fill('#ff0000');
		await shadow.press('Enter');

		await expect
			.poll(async () => (await layer(page, 'hillshade'))?.paint)
			.toMatchObject({ 'hillshade-shadow-color': 'rgb(255,0,0)' });
		await expect
			.poll(() => hashConfig(page))
			.toEqual({ features: { hillshade: { shadowColor: '#FF0000' } } });
	});
});
