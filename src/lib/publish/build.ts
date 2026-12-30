import type { Palette } from '@versatiles/style';
import type { addProtocol, StyleSpecification } from 'maplibre-gl';
import {
	allGroupsShown,
	basemapWarnings,
	libraryConfigState,
	newGroupValues,
	parseBoundSourcesParam,
	prepareBasemapMapping,
	withNewGroups,
	withNewGroupValues,
	type BasemapMapping,
} from '../style/basemap';
import {
	DEFAULT_STYLE_KEY,
	buildVectorStyle,
	inspectSources,
	minimalConfig,
	satelliteDefaults,
	toStyleKey,
	vectorDefaults,
	vectorStateFromConfig,
	type StyleSources,
	type VectorState,
} from '../style/config';
import { layerIcons } from '../style/layer_icons';
import { parseLayerMapping } from '../style/layer_mapping';
import { offlineLayerId } from '../style/online';
import { buildStylerVectorStyle, vectorExportStyle, type StylerSettings } from '../style/pipeline';
import type { RoleWarning } from '../style/roles';
import { PMTiles } from 'pmtiles';
import { fetchTileJSON, type TileJSONSpecification } from '@versatiles/style';
import { archiveUrl, loadArchiveTileJSON, pmtilesUrl, registerPMTiles } from '../style/pmtiles';
import {
	archiveSources,
	vectorSchema,
	versatilesSources,
	type LoadedTileJSON,
	type SourceConfig,
	type VectorSchema,
} from '../style/sources';
import { appStyle } from '../transfer/app_style';
import { basemapHash, decodeConfig, hashParams, parseBasemapState } from '../transfer/hash';
import {
	chartFromParam,
	newGroupsFromParam,
	paintFromParam,
	reliefFromParam,
	shadeFromParam,
	stylesFromParam,
} from '../transfer/layer_params';
import type { BasemapFile } from '../types';

export interface BuildBasemapStyleOptions {
	/** The basemap's saved styler state, `{ version: 1, params }`, as the bound styler's `onsave` gave it. */
	state: unknown;
	/** The basemap's layer mapping (version 1). */
	mapping: unknown;
	/** The vector tiles: a PMTiles archive the page can fetch (with range requests). */
	tileset: Pick<BasemapFile, 'url'> & Partial<BasemapFile>;
	/** Elevation tiles in Terrarium encoding, a PMTiles archive too. */
	elevation?: Pick<BasemapFile, 'url'> & Partial<BasemapFile>;
	/** The VersaTiles server of the fonts, the sprites and the online tiles, as the styler's `origin`. */
	origin: string;
	/** The basemap's name, recorded in the style's metadata as an export from the styler does. */
	name: string;
	/** Tilesets the server has under other names, as the styler's `sources`: the online tiles are its `vector`. */
	sources?: { vector?: string };
	/**
	 * The names of the images in the icon library. When given, each image a layer's `icon-image` names
	 * that is not among them is warned of.
	 */
	icons?: string[];
	/**
	 * MapLibre's `addProtocol`, to register `pmtiles://` for maps on the same page. The build itself
	 * needs none: it reads the archives' headers and metadata directly.
	 */
	addProtocol?: typeof addProtocol;
}

export interface BuiltBasemapStyle {
	/** The style in the SeaVektra app's form (`{BASE_MAP_URL}`, `{ELEVATION_URL}`). */
	style: StyleSpecification;
	/** What the mapping and the tiles warn of, and tiles that could not be read. */
	warnings: string[];
}

/** The TileJSONs a basemap's style is built from; `null` for one that is not there or not readable. */
export interface BasemapTiles {
	vector: LoadedTileJSON;
	elevation: LoadedTileJSON;
	online: LoadedTileJSON;
}

/** A basemap's state read the way the bound styler reads it, through the hash it keeps. */
export interface BasemapSettings {
	styleKey: Palette;
	config: Record<string, unknown> | null;
	schema?: VectorSchema;
	/** The zoom the online tiles take over from, when the state switches to them. */
	onlineFrom?: number;
	settings: StylerSettings;
	newGroups: ReturnType<typeof newGroupsFromParam>;
}

/**
 * Reads a basemap's saved state as the bound styler does: written as the hash it keeps and read back
 * parameter by parameter. A satellite style is refused: a basemap draws its vector tiles.
 */
export function readBasemapState(value: unknown): BasemapSettings {
	const params = hashParams(basemapHash(parseBasemapState(value)));
	const styleKey = toStyleKey(params.get('style')) ?? DEFAULT_STYLE_KEY;
	if (styleKey === 'satellite')
		throw new Error('A basemap cannot be published as a satellite style');
	const config = params.has('config') ? decodeConfig(params.get('config')!) : null;
	const sources = params.get('sources');
	const kept = parseBoundSourcesParam(sources ? decodeConfig(sources) : null);
	return {
		styleKey: styleKey as Palette,
		config,
		...(kept.schema ? { schema: kept.schema } : {}),
		...(kept.from !== undefined ? { onlineFrom: kept.from } : {}),
		settings: {
			layerStyles: stylesFromParam(params.get('styles'), params.get('zooms'), params.get('roles')),
			overChart: chartFromParam(params.get('chart')),
			colorRelief: reliefFromParam(params.get('relief')),
			hillshadeZooms: shadeFromParam(params.get('shade')),
			layerPaint: paintFromParam(params.get('paint')),
		},
		newGroups: newGroupsFromParam(params.get('groups')),
	};
}

/** The sources of a bound styler with this state: the basemap's archives and the online tiles above. */
export function basemapSourceConfig(
	options: Pick<BuildBasemapStyleOptions, 'tileset' | 'elevation' | 'origin' | 'sources'>,
	read: Pick<BasemapSettings, 'schema' | 'onlineFrom'>
): SourceConfig {
	const assets = versatilesSources(options.origin).assets;
	const online =
		read.onlineFrom !== undefined
			? versatilesSources(options.origin, options.sources ?? {}).vector
			: undefined;
	return {
		...archiveSources(options.tileset.url, assets, options.elevation?.url),
		...(read.schema ? { schema: read.schema } : {}),
		...(online !== undefined && read.onlineFrom !== undefined
			? { online: { vector: online, from: read.onlineFrom } }
			: {}),
	};
}

/**
 * A basemap's style before its export: the mapping applied to the theme, the state the style is built
 * from, what the styler's pipeline built, and the warnings so far. The build for Publish and its
 * trace both start from here, so that what the trace shows is what Publish writes.
 */
export interface PreparedBasemapStyle {
	schema: VectorSchema;
	mapping: BasemapMapping;
	/** The library's options, with the mapping's new groups and their settings. */
	state: VectorState;
	/**
	 * The `DEFAULT_STYLE_KEY` theme's style with every group shown, before the mapping, as the mapping
	 * uses it: its layers' own filters and their order, whatever theme the state chose.
	 */
	themeStyle: StyleSpecification;
	/** What `buildStylerVectorStyle` built. */
	built: ReturnType<typeof buildStylerVectorStyle>;
	warnings: string[];
}

/**
 * Builds a basemap's style from loaded tiles through the styler's pipeline, as the bound styler does
 * for the same state and mapping, short of its export. Throws when the tileset could not be read.
 */
export function prepareBasemapStyle(
	read: BasemapSettings,
	mappingValue: unknown,
	sourceConfig: SourceConfig,
	tiles: BasemapTiles
): PreparedBasemapStyle {
	const warnings: string[] = [];
	const vector = tiles.vector;
	if (!vector)
		throw new Error(`The tileset ${archiveUrl(sourceConfig.vector ?? '')} could not be read`);
	const schema = sourceConfig.schema ?? vectorSchema(vector) ?? 'shortbread';
	const assets = sourceConfig.assets;

	// The mapping, applied to the theme's groups by the theme's layers in draw order.
	const themeDefaults = vectorDefaults(DEFAULT_STYLE_KEY as Palette);
	const themeStyle = buildVectorStyle(
		DEFAULT_STYLE_KEY as Palette,
		{ ...themeDefaults, layers: allGroupsShown(themeDefaults.layers) },
		assets,
		{ schema, vector }
	);
	const themeGroups = inspectSources(DEFAULT_STYLE_KEY, schema);
	const mapping: BasemapMapping = prepareBasemapMapping(
		mappingValue,
		themeGroups.layerGroups,
		themeDefaults.layers,
		themeStyle.layers.map((layer) => layer.id)
	);

	const state: VectorState = withNewGroupValues(
		withNewGroups(vectorStateFromConfig(read.styleKey, read.config), mapping),
		mapping.applied,
		read.newGroups
	);

	// The sources the state reads, as the styler's `styleSources` takes them.
	const sources: StyleSources = { schema, vector };
	const relief = read.settings.colorRelief;
	const needsElevation =
		relief !== false || state.features.terrain !== false || state.features.hillshade !== false;
	if (needsElevation && tiles.elevation) sources.elevation = tiles.elevation;
	if (needsElevation && !sourceConfig.elevation) {
		warnings.push(
			'The style draws hillshade, terrain or colour by height, but the basemap has no elevation tileset'
		);
	} else if (needsElevation && !tiles.elevation) {
		warnings.push(
			`The elevation tileset ${archiveUrl(sourceConfig.elevation!)} could not be read: the style has no hillshade, terrain or colour by height`
		);
	}
	if (sourceConfig.online && !tiles.online) {
		warnings.push('The online tiles could not be read: the style draws the archive at every zoom');
	}

	const built = buildStylerVectorStyle({
		styleKey: read.styleKey,
		state,
		assets,
		sources,
		groups: mapping.groups,
		mapping,
		...(sourceConfig.online && tiles.online
			? { online: { tileJSON: tiles.online, from: sourceConfig.online.from } }
			: {}),
		settings: read.settings,
	});
	// The warnings read the layers before the merge, whose filters the merged layers lose.
	warnings.push(
		...basemapWarnings(mapping, { ...built.style, layers: built.unmergedLayers }, vector)
	);
	warnings.push(...warningMessages([...(built.roles?.warnings ?? []), ...built.warnings]));
	return { schema, mapping, state, themeStyle, built, warnings: [...new Set(warnings)] };
}

/** A prepared style exported as its Export dialog does for the app, in the SeaVektra app's form. */
export function exportBasemapStyle(
	prepared: PreparedBasemapStyle,
	read: BasemapSettings,
	mappingValue: unknown,
	sourceConfig: SourceConfig,
	name: string
): StyleSpecification {
	const { schema, mapping, state, built } = prepared;
	const parsed = parseLayerMapping(mappingValue).mapping;
	const minimal = minimalConfig(
		read.styleKey,
		libraryConfigState(state, parsed, mapping.applied, vectorDefaults(read.styleKey)),
		satelliteDefaults()
	);
	const exported = vectorExportStyle(built.style, {
		styleKey: read.styleKey,
		minimal,
		schema,
		sources: { provider: 'archive', config: sourceConfig },
		settings: read.settings,
		basemap: {
			name,
			mapping: mappingValue,
			applied: mapping.applied,
			// As the styler records them: the new leaf groups' settings that are not the default.
			newGroups: newGroupValues(state, mapping.applied),
		},
	});
	return appStyle(exported);
}

/**
 * The app style of a basemap from loaded tiles: what the bound styler shows for the same state,
 * built through the same pipeline, exported as its Export dialog does for the app.
 */
export function buildBasemapStyleFrom(
	read: BasemapSettings,
	mappingValue: unknown,
	sourceConfig: SourceConfig,
	tiles: BasemapTiles,
	name: string,
	icons?: readonly string[]
): BuiltBasemapStyle {
	const prepared = prepareBasemapStyle(read, mappingValue, sourceConfig, tiles);
	const style = exportBasemapStyle(prepared, read, mappingValue, sourceConfig, name);
	const missing = icons ? iconWarnings(style, icons) : [];
	return { style, warnings: [...prepared.warnings, ...missing] };
}

/** A warning for each layer and image its `icon-image` names that the library does not have. */
function iconWarnings(style: StyleSpecification, icons: readonly string[]): string[] {
	const known = new Set(icons);
	const messages = new Set<string>();
	for (const layer of style.layers) {
		if (layer.type !== 'symbol') continue;
		for (const { name } of layerIcons(layer.layout?.['icon-image'])) {
			if (known.has(name)) continue;
			// The online and fallback copies of a layer are warned of as the layer.
			messages.add(
				`Layer ${offlineLayerId(layer.id)} uses icon ${name}, which is not in the icon library.`
			);
		}
	}
	return [...messages];
}

/** A basemap's saved state read, its sources, and the TileJSONs of its tiles loaded. */
export interface LoadedBasemap {
	read: BasemapSettings;
	sourceConfig: SourceConfig;
	tiles: BasemapTiles;
}

/**
 * Reads a basemap's saved state and loads the TileJSONs of its tiles, with no map and no page. Throws
 * when the state is a satellite style or the tileset cannot be read; an elevation or online tileset
 * that cannot be read is left out, which the build warns of.
 */
export async function loadBasemap(options: BuildBasemapStyleOptions): Promise<LoadedBasemap> {
	if (options.addProtocol) registerPMTiles(options.addProtocol);
	const read = readBasemapState(options.state);
	const sourceConfig = basemapSourceConfig(options, read);
	// A page that registers the protocol shares the archives it opens with its maps; otherwise each
	// build reads them afresh.
	const readArchive = options.addProtocol ? loadArchiveTileJSON : freshArchiveTileJSON;
	const vectorUrl = archiveUrl(sourceConfig.vector!);
	const [vector, elevation, online] = await Promise.all([
		readArchive(vectorUrl).then(
			(tileJSON) => {
				if (!('vector_layers' in tileJSON) || !Array.isArray(tileJSON.vector_layers)) {
					throw new Error(`The tileset ${vectorUrl} holds no vector tiles`);
				}
				return tileJSON;
			},
			(error: unknown) => {
				const cause = error instanceof Error ? error.message : String(error);
				throw new Error(`The tileset ${vectorUrl} could not be read: ${cause}`);
			}
		),
		sourceConfig.elevation
			? readArchive(archiveUrl(sourceConfig.elevation)).then(
					(tileJSON) => ('vector_layers' in tileJSON ? null : tileJSON),
					() => null
				)
			: Promise.resolve(null),
		sourceConfig.online
			? fetchTileJSON(sourceConfig.online.vector).then(
					(tileJSON) => ('vector_layers' in tileJSON ? tileJSON : null),
					() => null
				)
			: Promise.resolve(null),
	]);
	return { read, sourceConfig, tiles: { vector, elevation, online } };
}

/**
 * Builds a basemap's style for Publish, with no map and no page: loads the tiles' TileJSONs, builds
 * the style from the saved state and the mapping as the bound styler does, and gives it in the
 * SeaVektra app's form. Throws when the state is a satellite style or the tileset cannot be read.
 */
export async function buildBasemapStyle(
	options: BuildBasemapStyleOptions
): Promise<BuiltBasemapStyle> {
	const { read, sourceConfig, tiles } = await loadBasemap(options);
	return buildBasemapStyleFrom(
		read,
		options.mapping,
		sourceConfig,
		tiles,
		options.name,
		options.icons
	);
}

/** The TileJSON of an archive, read through a PMTiles instance of its own. */
async function freshArchiveTileJSON(url: string): Promise<TileJSONSpecification> {
	const address = archiveUrl(url);
	const tileJSON = await new PMTiles(address).getTileJson(pmtilesUrl(address));
	// An archive of raster tiles has no layers, and the key is left out rather than `undefined`.
	return JSON.parse(JSON.stringify(tileJSON)) as TileJSONSpecification;
}

/** The messages of role and fade warnings; a fade warning names its layers, one message for all of them. */
function warningMessages(list: readonly RoleWarning[]): string[] {
	const fadeLayers = new Map<string, string[]>();
	const messages: string[] = [];
	for (const warning of list) {
		if (warning.kind !== 'fade') {
			messages.push(warning.message);
			continue;
		}
		const ids = fadeLayers.get(warning.message);
		if (ids) ids.push(warning.layerId);
		else {
			fadeLayers.set(warning.message, [warning.layerId]);
			messages.push(warning.message);
		}
	}
	return messages.map((message) => {
		const ids = fadeLayers.get(message);
		return ids ? `${message}: ${[...new Set(ids)].join(', ')}` : message;
	});
}
