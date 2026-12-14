import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TileJSONSpecification } from '@versatiles/style';
import { PMTiles } from 'pmtiles';
import { basemapState, encodeConfig } from '../transfer/hash';
import {
	basemapSourceConfig,
	buildBasemapStyleFrom,
	readBasemapState,
	type BasemapTiles,
} from './build';
import { archive, serve } from './test_archive';
import { traceBasemapStyle, traceBasemapStyleFrom, type BasemapStyleTrace } from './trace';

const TILE_LAYERS = [
	'addresses',
	'aerialways',
	'boundaries',
	'boundary_labels',
	'bridges',
	'buildings',
	'dam_lines',
	'dam_polygons',
	'ferries',
	'land',
	'ocean',
	'pier_lines',
	'pier_polygons',
	'place_labels',
	'pois',
	'public_transport',
	'sites',
	'street_labels',
	'street_polygons',
	'streets',
	'water_lines',
	'water_polygons',
];

const VECTOR_LAYERS = TILE_LAYERS.map((id) => ({
	id,
	fields:
		id === 'boundaries'
			? { admin_level: 'Number', maritime: 'Boolean', disputed: 'Boolean' }
			: { kind: 'String' },
	minzoom: 0,
	maxzoom: 14,
}));

const VECTOR = {
	tilejson: '3.0.0',
	tiles: ['pmtiles://https://tiles.test/basemap.pmtiles/{z}/{x}/{y}'],
	minzoom: 0,
	maxzoom: 14,
	vector_layers: VECTOR_LAYERS,
} as TileJSONSpecification;

const ELEVATION = {
	tilejson: '3.0.0',
	tiles: ['pmtiles://https://tiles.test/elevation.pmtiles/{z}/{x}/{y}'],
	minzoom: 0,
	maxzoom: 12,
} as TileJSONSpecification;

const ONLINE = {
	...VECTOR,
	tiles: ['https://tiles.test/tiles/osm-vector/{z}/{x}/{y}'],
} as TileJSONSpecification;

const ORIGIN = 'https://tiles.test';

/** Moves a layer to a new group, merges a group into another, replaces a filter, adds a layer. */
const MAPPING = {
	version: 1,
	groups: [{ path: 'boundaries.maritime', label: 'Maritime', after: 'country' }],
	moves: { 'boundary-country-maritime': 'boundaries.maritime' },
	merges: { 'land.sand': 'land.rock' },
	labels: { 'boundaries.country': 'Land borders' },
	groupFilters: { 'boundaries.country': ['!=', ['get', 'maritime'], true] },
	filters: { 'boundary-state': ['==', ['get', 'admin_level'], 4] },
	newLayers: [
		{
			id: 'maritime-eez',
			group: 'boundaries.maritime',
			type: 'line',
			tileLayer: 'boundaries',
			filter: ['==', ['get', 'maritime'], true],
		},
	],
};

/** A saved state as the bound styler writes it: the hash parameters it keeps. */
function savedState(params: Record<string, Record<string, unknown> | string>) {
	const hash = Object.entries(params)
		.map(([key, value]) => `${key}=${typeof value === 'string' ? value : encodeConfig(value)}`)
		.join('&');
	return basemapState('#' + hash);
}

/**
 * Two adjacent outlines set to merge, one of another colour; a layer set to merge with no neighbour to merge with;
 * a hidden layer; the rivers from z8; the maritime group from z4; the land from the online tiles
 * from z10.
 */
const STATE = savedState({
	sources: { from: 10 },
	styles: {
		groups: {
			'boundaries.maritime': { minzoom: 4 },
			'water.rivers': { minzoom: 8 },
			land: { role: 'online' },
		},
		layers: {
			'boundary-country:outline': { merge: true },
			'boundary-country-disputed:outline': { merge: true, color: '#ff0000' },
			'boundary-state': { merge: true },
			'water-stream': { hidden: true },
		},
	},
});

function trace(
	state: unknown,
	tiles: BasemapTiles,
	elevation?: string,
	mapping: unknown = MAPPING
): BasemapStyleTrace {
	const read = readBasemapState(state);
	const sourceConfig = basemapSourceConfig(
		{
			tileset: { url: 'https://tiles.test/basemap.pmtiles' },
			...(elevation ? { elevation: { url: elevation } } : {}),
			origin: ORIGIN,
		},
		read
	);
	return traceBasemapStyleFrom(read, mapping, sourceConfig, tiles, 'North Sea');
}

const withOnline: BasemapTiles = { vector: VECTOR, elevation: null, online: ONLINE };

describe('the trace of a basemap style', () => {
	const result = trace(STATE, withOnline);
	const styleLayer = (id: string) => result.styleLayers.find((layer) => layer.id === id)!;
	const mapLayer = (id: string) => result.mapLayers.find((layer) => layer.id === id)!;

	it('lists the groups after the mapping, with new, merged and filtered ones', () => {
		const group = (path: string) => result.groups.find((g) => g.path === path);
		expect(group('boundaries.maritime')).toEqual({
			path: 'boundaries.maritime',
			label: 'Maritime',
			parent: 'boundaries',
			isNew: true,
			mergedFrom: [],
		});
		expect(group('boundaries.country')).toMatchObject({
			label: 'Land borders',
			isNew: false,
			groupFilter: ['!=', ['get', 'maritime'], true],
		});
		expect(group('land.rock')).toMatchObject({ mergedFrom: ['land.sand'] });
		expect(group('land.sand')).toBeUndefined();
		expect(group('boundaries')).toMatchObject({ parent: null, label: 'Boundaries' });
		// A parent comes before its children.
		const paths = result.groups.map((g) => g.path);
		expect(paths.indexOf('boundaries')).toBeLessThan(paths.indexOf('boundaries.maritime'));
	});

	it('tells what the mapping changed of a style layer', () => {
		expect(styleLayer('boundary-country-maritime')).toMatchObject({
			group: 'boundaries.maritime',
			tileLayer: 'boundaries',
			changes: [{ kind: 'moved-from', from: 'boundaries.country' }],
		});
		expect(styleLayer('land-sand')).toMatchObject({
			group: 'land.rock',
			changes: [{ kind: 'group-merged', from: 'land.sand' }],
		});
		const state = styleLayer('boundary-state');
		expect(state.changes).toEqual([{ kind: 'filter-replaced' }]);
		expect(state.mappingFilter).toEqual(['==', ['get', 'admin_level'], 4]);
		expect(JSON.stringify(state.themeFilter)).toContain('disputed');
		expect(state.fieldsRead).toEqual(['admin_level']);
	});

	it('marks a new style layer, with the Layers panel’s zooms', () => {
		const eez = styleLayer('maritime-eez');
		expect(eez).toMatchObject({
			type: 'line',
			group: 'boundaries.maritime',
			sourceRole: 'offline',
			mappingFilter: ['==', ['get', 'maritime'], true],
			zoomsBefore: { min: 0, max: 24 },
			zooms: { min: 4, max: 24 },
			fieldsRead: ['maritime'],
		});
		expect(eez.themeFilter).toBeUndefined();
		expect(eez.changes).toEqual([
			{ kind: 'new-layer' },
			{ kind: 'zoom-changed', before: { min: 0, max: 24 }, after: { min: 4, max: 24 } },
		]);
	});

	it('counts the group filter’s fields once, and lists a layer’s fields sorted', () => {
		// Its own filter and the group filter ANDed onto it both read `maritime`.
		const country = styleLayer('boundary-country');
		expect(country.fieldsRead).toEqual(['admin_level', 'disputed', 'maritime']);
	});

	it('marks hidden layers and leaves them out, with zoom changes from the panel', () => {
		const stream = styleLayer('water-stream');
		expect(stream.hidden).toBe(true);
		expect(stream.changes).toContainEqual({ kind: 'hidden' });
		expect(result.mapLayers.some((layer) => layer.id === 'water-stream')).toBe(false);
		expect(result.leftOut).toEqual([
			{ id: 'water-stream', group: 'water.rivers', reason: 'hidden' },
		]);
		expect(styleLayer('water-river').changes).toContainEqual({
			kind: 'zoom-changed',
			before: { min: 9, max: 24 },
			after: { min: 8, max: 24 },
		});
	});

	it('merges the two outlines into one map layer, with what varies per feature', () => {
		const merged = mapLayer('boundary-country:outline');
		expect(merged.members).toEqual([
			'boundary-country:outline',
			'boundary-country-disputed:outline',
		]);
		expect(merged).toMatchObject({ tileLayer: 'boundaries', source: 'offline' });
		expect(merged.variesPerFeature).toEqual(['line-color']);
		expect(merged.memberValues).toEqual({
			'boundary-country:outline': { 'line-color': 'rgb(248,244,240)' },
			'boundary-country-disputed:outline': { 'line-color': '#ff0000' },
		});
		expect(result.mapLayers.some((l) => l.id === 'boundary-country-disputed:outline')).toBe(false);
		for (const id of merged.members) {
			expect(styleLayer(id).merge).toBe(true);
			expect(styleLayer(id).changes).toContainEqual({
				kind: 'merged-into',
				mapLayer: 'boundary-country:outline',
			});
		}
		expect(mapLayer('boundary-country').variesPerFeature).toEqual([]);
	});

	it('gives the layers set to merge that stayed apart, with why', () => {
		expect(result.keptApart).toEqual([
			{ id: 'boundary-state', kind: 'alone', reason: 'nothing next to it to merge with' },
		]);
		expect(styleLayer('boundary-state').merge).toBe(true);
	});

	it('draws the land from the online tiles above the switch zoom', () => {
		expect(result.onlineFrom).toBe(10);
		expect(styleLayer('land-sand').sourceRole).toBe('online');
		expect(styleLayer('water-river').sourceRole).toBe('offline');
		const online = mapLayer('land-sand-online');
		expect(online).toMatchObject({ members: ['land-sand'], source: 'online', minzoom: 10 });
		expect(result.mapLayers.some((l) => l.id === 'land-sand')).toBe(false);
	});

	it('lists every map layer of the published style that reads a source, and its warnings', () => {
		const built = buildBasemapStyleFrom(
			readBasemapState(STATE),
			MAPPING,
			basemapSourceConfig(
				{ tileset: { url: 'https://tiles.test/basemap.pmtiles' }, origin: ORIGIN },
				readBasemapState(STATE)
			),
			withOnline,
			'North Sea'
		);
		expect(result.mapLayers.map((layer) => layer.id)).toEqual(
			built.style.layers.filter((layer) => 'source' in layer).map((layer) => layer.id)
		);
		expect(result.warnings).toEqual(built.warnings);
	});
});

describe('the trace of other basemaps', () => {
	it('leaves out the layers of a group switched off, and draws no online tiles without them', () => {
		const result = trace(
			savedState({ groups: { 'boundaries.maritime': false } }),
			{ vector: VECTOR, elevation: null, online: null },
			undefined
		);
		expect(result.leftOut).toEqual([
			{ id: 'boundary-country-maritime', group: 'boundaries.maritime', reason: 'group-hidden' },
			{ id: 'maritime-eez', group: 'boundaries.maritime', reason: 'group-hidden' },
		]);
		expect(result.styleLayers.some((layer) => layer.id === 'maritime-eez')).toBe(false);
		expect(result.onlineFrom).toBeUndefined();
		expect(result.mapLayers.every((layer) => layer.source === 'offline')).toBe(true);
	});

	it('tells a layer not built with its group shown from one in a group switched off', () => {
		// Land cover in the vector tiles, which the theme the mapping reads draws, switched off.
		const vector = {
			...VECTOR,
			vector_layers: [...VECTOR_LAYERS, { id: 'landcover', fields: { kind: 'String' } }],
		} as TileJSONSpecification;
		const result = trace(savedState({ config: { features: { landcover: false } } }), {
			vector,
			elevation: null,
			online: null,
		});
		expect(result.leftOut.length).toBeGreaterThan(0);
		for (const layer of result.leftOut) {
			expect(layer.id).toMatch(/^landcover-/);
			expect(layer.reason).toBe('not-built');
		}
	});

	it('does not count a hidden layer set to merge as one to merge', () => {
		const result = trace(
			savedState({ styles: { layers: { 'water-stream': { merge: true, hidden: true } } } }),
			{ vector: VECTOR, elevation: null, online: null }
		);
		expect(result.styleLayers.find((layer) => layer.id === 'water-stream')).toMatchObject({
			hidden: true,
			merge: false,
		});
	});

	it('reads hillshade and colour by height from the elevation', () => {
		const result = trace(
			savedState({ config: { features: { hillshade: true } }, relief: { opacity: 0.5 } }),
			{ vector: VECTOR, elevation: ELEVATION, online: null },
			'https://tiles.test/elevation.pmtiles'
		);
		const shade = result.styleLayers.filter((layer) => layer.type === 'hillshade');
		expect(shade.length).toBeGreaterThan(0);
		for (const layer of shade) {
			expect(layer.sourceRole).toBe('elevation');
			expect(layer.tileLayer).toBeUndefined();
		}
		const relief = result.mapLayers.find((layer) => layer.id === 'seavektra-color-relief');
		expect(relief).toMatchObject({ source: 'elevation', members: [] });
		expect(result.mapLayers.filter((layer) => layer.source === 'elevation').length).toBe(
			shade.length + 1
		);
	});
});

describe('the trace of online tiles', () => {
	/** The country and disputed outlines merged, both drawn from the online tiles from z10. */
	const outlines = {
		'boundary-country:outline': { merge: true },
		'boundary-country-disputed:outline': { merge: true, color: '#ff0000' },
	};

	it('draws a switch group from both tiles, with its copies and the preload', () => {
		const result = trace(
			savedState({
				sources: { from: 10 },
				styles: { groups: { 'water.rivers': { role: 'switch' } } },
			}),
			withOnline
		);
		const river = result.styleLayers.find((layer) => layer.id === 'water-river')!;
		expect(river).toMatchObject({ sourceRole: 'switch', zooms: { min: 9, max: 24 } });
		const copies = result.mapLayers.filter((layer) => layer.members.includes('water-river'));
		expect(
			copies.map(({ id, source, minzoom, maxzoom, members }) => ({
				id,
				source,
				minzoom,
				maxzoom,
				members,
			}))
		).toEqual([
			{ id: 'water-river', source: 'offline', minzoom: 9, maxzoom: 10, members: ['water-river'] },
			{
				id: 'water-river-overlap',
				source: 'offline',
				minzoom: 10,
				maxzoom: 11,
				members: ['water-river'],
			},
			{
				id: 'water-river-online',
				source: 'online',
				minzoom: 10,
				maxzoom: 24,
				members: ['water-river'],
			},
			{
				id: 'water-river-fallback',
				source: 'offline',
				minzoom: 10,
				maxzoom: 24,
				members: ['water-river'],
			},
		]);
		const preload = result.mapLayers.filter((layer) => layer.id.endsWith('-preload'));
		expect(preload).toEqual([
			expect.objectContaining({ members: [], source: 'online', minzoom: 9, maxzoom: 10 }),
		]);
		expect(result.onlineFrom).toBe(10);
		expect(result.leftOut).toEqual([]);
	});

	it('draws a merged run from the online tiles as one map layer', () => {
		const result = trace(
			savedState({
				sources: { from: 10 },
				styles: {
					groups: {
						'boundaries.country': { role: 'online' },
						'boundaries.disputed': { role: 'online' },
					},
					layers: outlines,
				},
			}),
			withOnline
		);
		const merged = result.mapLayers.find((layer) => layer.id === 'boundary-country:outline-online');
		expect(merged).toMatchObject({
			members: ['boundary-country:outline', 'boundary-country-disputed:outline'],
			source: 'online',
			minzoom: 10,
			variesPerFeature: ['line-color'],
		});
		for (const id of Object.keys(outlines)) {
			expect(result.styleLayers.find((layer) => layer.id === id)?.sourceRole).toBe('online');
		}
		expect(result.leftOut).toEqual([]);
	});

	it('leaves out every member of an online run ending at the switch zoom', () => {
		const result = trace(
			savedState({
				sources: { from: 10 },
				styles: {
					groups: {
						'boundaries.country': { role: 'online', maxzoom: 10 },
						'boundaries.disputed': { role: 'online', maxzoom: 10 },
					},
					layers: outlines,
				},
			}),
			withOnline
		);
		expect(
			result.styleLayers.find((layer) => layer.id === 'boundary-country:outline')?.changes
		).toContainEqual({ kind: 'merged-into', mapLayer: 'boundary-country:outline' });
		const members = result.mapLayers.flatMap((layer) => layer.members);
		for (const id of Object.keys(outlines)) expect(members).not.toContain(id);
		expect(result.leftOut).toEqual(
			expect.arrayContaining([
				{
					id: 'boundary-country:outline',
					group: 'boundaries.country',
					reason: 'ends-below-online',
				},
				{
					id: 'boundary-country-disputed:outline',
					group: 'boundaries.disputed',
					reason: 'ends-below-online',
				},
			])
		);
		expect(result.leftOut.every((layer) => layer.reason === 'ends-below-online')).toBe(true);
	});
});

describe('traceBasemapStyle', () => {
	afterEach(() => vi.unstubAllGlobals());

	it('loads the tiles as the build does, and traces what they give', async () => {
		const url = 'https://files.test/basemap.pmtiles';
		const online = new TextEncoder().encode(JSON.stringify(ONLINE));
		serve({
			[url]: archive({ vector_layers: VECTOR_LAYERS }, 1),
			'https://tiles.test/tiles/osm-vector/tiles.json': online,
		});
		const options = {
			state: STATE,
			mapping: MAPPING,
			tileset: { url },
			origin: ORIGIN,
			name: 'North Sea',
		};
		const traced = await traceBasemapStyle(options);
		const vector = JSON.parse(
			JSON.stringify(await new PMTiles(url).getTileJson('pmtiles://' + url))
		) as TileJSONSpecification;
		const read = readBasemapState(STATE);
		const loaded = traceBasemapStyleFrom(
			read,
			MAPPING,
			basemapSourceConfig(options, read),
			{ vector, elevation: null, online: ONLINE },
			'North Sea'
		);
		expect(traced).toEqual(loaded);
		expect(traced.onlineFrom).toBe(10);
	});

	it('throws where the build throws', async () => {
		serve({});
		await expect(
			traceBasemapStyle({
				state: STATE,
				mapping: MAPPING,
				tileset: { url: 'https://files.test/none.pmtiles' },
				origin: ORIGIN,
				name: 'North Sea',
			})
		).rejects.toThrow(/could not be read/);
	});
});
