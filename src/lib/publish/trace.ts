/**
 * The lineage of a basemap's style: where each layer of the style Publish writes comes from and what
 * changes it on the way. It runs the same preparation as {@link buildBasemapStyle} and reads each
 * step's result: the theme's layers, the mapping, the Layers panel's styles, the merge of layers, the
 * switch to online tiles and the terrain.
 *
 * Vocabulary, as in `layer_mapping.ts`: a *style group* is a Layers-panel entry by its path, a *style
 * layer* a MapLibre layer as the theme and the mapping define it, a *tile layer* a `source-layer`. A
 * *map layer* is a layer of the published style.json: a merged run draws several style layers as one,
 * and a style layer drawn from online tiles above a zoom has an online copy besides its own.
 */

import type { FilterSpecification, StyleSpecification } from 'maplibre-gl';
import { layerNodes, type LayerNode } from '../options/layers';
import { filterFields, fieldsRead } from '../style/fields_read';
import { groupOfLayer, isGroupHidden, type NewStyleLayer } from '../style/layer_mapping';
import { resolveLayerStyle } from '../style/layer_styles';
import { offlineLayerId, onlineSplit, type OnlineSplit } from '../style/online';
import { baseMapSourceId } from '../style/base_map_source';
import { layerIdsOfGroup, MAX_ZOOM, MIN_ZOOM } from '../style/zooms';
import {
	exportBasemapStyle,
	loadBasemap,
	prepareBasemapStyle,
	type BasemapSettings,
	type BasemapTiles,
	type BuildBasemapStyleOptions,
	type PreparedBasemapStyle,
} from './build';
import type { SourceConfig } from '../style/sources';

/** A zoom range; a bound the layer leaves open is MapLibre's default, 0 or 24. */
export interface TraceZoomRange {
	min: number;
	max: number;
}

/** A style group of the Layers panel, after the mapping. */
export interface TraceGroup {
	/** Dot-separated (`boundaries.country`). */
	path: string;
	/** The name the Layers panel shows: the mapping's, else the styler's own. */
	label: string;
	/** The parent group's path; `null` for a top-level group. */
	parent: string | null;
	/** Whether the mapping added the group. */
	isNew: boolean;
	/** The groups the mapping merged into this one, which the panel no longer lists. */
	mergedFrom: string[];
	/** The mapping's filter ANDed onto every layer of the group. */
	groupFilter?: FilterSpecification;
}

/**
 * Where a style layer's features come from: the archive, the online tiles (from the switch zoom on),
 * both (`switch`: the archive below the switch zoom, the online tiles above), the elevation tiles, or
 * another source.
 */
export type TraceStyleLayerSource = 'offline' | 'online' | 'switch' | 'elevation' | 'other';

/** Where a map layer's features come from. */
export type TraceMapLayerSource = 'offline' | 'online' | 'elevation' | 'other';

/** What the mapping and the Layers panel changed of a style layer, in the order they apply. */
export type TraceChange =
	| { kind: 'new-layer' }
	/** The mapping moved the layer here from its theme group. */
	| { kind: 'moved-from'; from: string }
	/** The mapping merged the layer's theme group into this one. */
	| { kind: 'group-merged'; from: string }
	| { kind: 'filter-replaced' }
	| { kind: 'zoom-changed'; before: TraceZoomRange; after: TraceZoomRange }
	| { kind: 'hidden' }
	/** The merge of layers draws it as part of the map layer `mapLayer`. */
	| { kind: 'merged-into'; mapLayer: string };

/** A style layer, with the Layers panel's styles applied, before the merge. */
export interface TraceStyleLayer {
	id: string;
	/** The path of its style group, after the mapping. */
	group?: string;
	type: string;
	/** The tile layer it reads; none for a raster or hillshade layer. */
	tileLayer?: string;
	sourceRole: TraceStyleLayerSource;
	/**
	 * The theme's own filter, before the mapping: from the `DEFAULT_STYLE_KEY` theme with every
	 * group shown, the style the mapping is applied to.
	 */
	themeFilter?: FilterSpecification;
	/** The filter the mapping gives it: the one that replaces the theme's, or a new layer's. */
	mappingFilter?: FilterSpecification;
	/** As the theme and the mapping define it. */
	zoomsBefore: TraceZoomRange;
	/** With the Layers panel's zooms. */
	zooms: TraceZoomRange;
	/** Hidden in the Layers panel: in the style with `visibility: "none"`, not drawn. */
	hidden: boolean;
	/**
	 * Set to merge in the Layers panel and not hidden there: a layer the merge may take into a run. A
	 * hidden layer never merges.
	 */
	merge: boolean;
	changes: TraceChange[];
	/** The tile layer's fields it reads: its filter (with the group filters), paint and layout. */
	fieldsRead: string[];
}

/** A layer of the published style that draws features. */
export interface TraceMapLayer {
	id: string;
	/**
	 * The style layers it draws: the members of a merged run, else the style layer it is or is a copy
	 * of; none for a layer no style layer stands for (colour by height, the online tiles' preload).
	 */
	members: string[];
	tileLayer?: string;
	source: TraceMapLayerSource;
	minzoom: number;
	maxzoom: number;
	/**
	 * In the style with `visibility: "none"`: not drawn. The app style leaves hidden layers out, so a
	 * published style has none; kept for a style built otherwise.
	 */
	hidden: boolean;
	/** The paint and layout keys whose values differ between the members of a merged run. */
	variesPerFeature: string[];
	/** Each member's value of those keys, by member id; a key a member does not set is left out. */
	memberValues: Record<string, Record<string, unknown>>;
}

/** A style layer set to merge that stayed as it was, with why. */
export interface TraceKeptApart {
	id: string;
	kind: string;
	reason: string;
}

/**
 * Why a style layer is not drawn by the published style: hidden in the Layers panel (`hidden`, left
 * out of the app style, so reduce keeps no data for it either), its group or a group above it switched off there (`group-hidden`, not
 * built at all), drawn from online tiles only and ending at or below the switch zoom
 * (`ends-below-online`), read from a source the app style leaves out (`source-left-out`), or not
 * built for another reason (`not-built`: a land cover layer with the land cover switched off, a layer
 * of the default theme that the chosen theme does not have, or a new layer of the mapping in a style
 * with no base map source to read).
 */
export type TraceLeftOutReason =
	'hidden' | 'group-hidden' | 'ends-below-online' | 'source-left-out' | 'not-built';

export interface TraceLeftOut {
	id: string;
	group?: string;
	reason: TraceLeftOutReason;
}

/** A basemap's style, step by step, as {@link traceBasemapStyle} reads it. */
export interface BasemapStyleTrace {
	/** The style groups after the mapping, in the Layers panel's order, a parent before its children. */
	groups: TraceGroup[];
	/** The style layers in draw order. */
	styleLayers: TraceStyleLayer[];
	/** The layers of the published style that read a source, in draw order. */
	mapLayers: TraceMapLayer[];
	keptApart: TraceKeptApart[];
	leftOut: TraceLeftOut[];
	/** The zoom the online tiles take over from, when the published style draws them. */
	onlineFrom?: number;
	/** The warnings {@link buildBasemapStyle} gives for the same basemap. */
	warnings: string[];
}

type Layer = StyleSpecification['layers'][number];

/** The sources of the built style by what they hold: the archive, the online tiles, the elevation. */
interface SourceIds {
	split?: OnlineSplit;
	/** The archive's source, which the online copies are made from. */
	base: string | undefined;
	elevation: ReadonlySet<string>;
}

/** What a style layer is looked up in, by layer id. */
interface Lookups {
	/** The merged run a layer is a member of, by the run's id. */
	runOf: ReadonlyMap<string, string>;
	/** The theme's layers with every group shown, before the mapping. */
	theme: ReadonlyMap<string, AnyLayer>;
	/** The layers as the state and the mapping built them, before the Layers panel's styles. */
	themeLayers: ReadonlyMap<string, AnyLayer>;
	newLayers: ReadonlyMap<string, NewStyleLayer>;
}
type AnyLayer = Layer & {
	source?: string;
	'source-layer'?: string;
	filter?: FilterSpecification;
	layout?: Record<string, unknown>;
	paint?: Record<string, unknown>;
	metadata?: unknown;
};

/**
 * Traces a basemap's style for Publish, with no map and no page: loads the tiles as
 * {@link buildBasemapStyle} does, builds the style through the same steps, and gives what each step
 * did. Throws where the build throws.
 */
export async function traceBasemapStyle(
	options: BuildBasemapStyleOptions
): Promise<BasemapStyleTrace> {
	const { read, sourceConfig, tiles } = await loadBasemap(options);
	return traceBasemapStyleFrom(read, options.mapping, sourceConfig, tiles, options.name);
}

/** The trace of a basemap's style from loaded tiles, as `buildBasemapStyleFrom` builds it. */
export function traceBasemapStyleFrom(
	read: BasemapSettings,
	mappingValue: unknown,
	sourceConfig: SourceConfig,
	tiles: BasemapTiles,
	name: string
): BasemapStyleTrace {
	const prepared = prepareBasemapStyle(read, mappingValue, sourceConfig, tiles);
	const published = exportBasemapStyle(prepared, read, mappingValue, sourceConfig, name);
	return traceOf(prepared, read, published);
}

function traceOf(
	prepared: PreparedBasemapStyle,
	read: BasemapSettings,
	published: StyleSpecification
): BasemapStyleTrace {
	const { built } = prepared;
	const split = onlineSplit(built.style);
	const sources: SourceIds = {
		...(split ? { split } : {}),
		base: split?.offline ?? baseMapSourceId(built.style),
		elevation: new Set(
			Object.entries(built.style.sources)
				.filter(([, source]) => source.type === 'raster-dem')
				.map(([id]) => id)
		),
	};
	const runOf = new Map<string, string>();
	for (const run of built.merge?.runs ?? []) {
		for (const member of run.members) runOf.set(member, run.id);
	}
	const lookups: Lookups = {
		runOf,
		theme: byId(prepared.themeStyle.layers as AnyLayer[]),
		themeLayers: byId(built.themeLayers as AnyLayer[]),
		newLayers: byId(prepared.mapping.applied.newLayers),
	};
	const unmerged = built.unmergedLayers as AnyLayer[];
	const unmergedById = byId(unmerged);
	const mapLayers = (published.layers as AnyLayer[])
		.filter((layer) => layer.source !== undefined)
		.map((layer) => mapLayerOf(layer, unmergedById, sources));
	const drawn = new Set(mapLayers.filter((layer) => !layer.hidden).flatMap((l) => l.members));
	const onlineDrawn = mapLayers.some((layer) => layer.source === 'online');
	return {
		groups: groupsOf(prepared),
		styleLayers: unmerged.map((layer) => styleLayerOf(layer, prepared, read, lookups, sources)),
		mapLayers,
		keptApart: (built.merge?.keptApart ?? []).map(({ id, kind, reason }) => ({
			id,
			kind,
			reason,
		})),
		leftOut: leftOutOf(prepared, unmerged, drawn, split, runOf),
		...(split && onlineDrawn ? { onlineFrom: split.from } : {}),
		warnings: prepared.warnings,
	};
}

// ── Groups ─────────────────────────────────────────────────────────────────────

/** The style groups as the Layers panel lists them, with what the mapping did to each. */
function groupsOf({ mapping }: PreparedBasemapStyle): TraceGroup[] {
	const { applied } = mapping;
	const created = new Set(applied.groups.map((group) => group.path));
	const groups: TraceGroup[] = [];
	const visit = (nodes: readonly LayerNode[], parent: string | null) => {
		for (const node of nodes) {
			const path = node.path.join('.');
			const filter = ownValue(applied.groupFilters, path);
			groups.push({
				path,
				label: node.label,
				parent,
				isNew: created.has(path),
				mergedFrom: Object.entries(applied.merges)
					.filter(([, target]) => target === path)
					.map(([source]) => source)
					.sort(),
				...(filter !== undefined ? { groupFilter: filter } : {}),
			});
			visit(node.children, path);
		}
	};
	visit(layerNodes(mapping.groups, mapping.defaults, mapping.labels), null);
	return groups;
}

// ── Style layers ───────────────────────────────────────────────────────────────

function styleLayerOf(
	layer: AnyLayer,
	prepared: PreparedBasemapStyle,
	read: BasemapSettings,
	lookups: Lookups,
	sources: SourceIds
): TraceStyleLayer {
	const { mapping } = prepared;
	const { applied } = mapping;
	const id = layer.id;
	const group = groupOfLayer(mapping.groups, id);
	const theme = lookups.theme.get(id);
	const newLayer = lookups.newLayers.get(id);
	const before = lookups.themeLayers.get(id);
	const zoomsBefore = zoomRange(before ?? layer);
	const zooms = zoomRange(layer);
	const hidden = layer.layout?.visibility === 'none';
	const replaced = ownValue(applied.filters, id);
	const mappingFilter = replaced ?? newLayer?.filter;

	const changes: TraceChange[] = [];
	if (newLayer) changes.push({ kind: 'new-layer' });
	const themeGroup = groupOfLayer(mapping.themeGroups, id);
	if (ownValue(applied.moves, id) !== undefined) {
		if (themeGroup !== undefined) changes.push({ kind: 'moved-from', from: themeGroup });
	} else if (themeGroup !== undefined) {
		const merged = mergedSource(applied.merges, themeGroup);
		if (merged !== undefined) changes.push({ kind: 'group-merged', from: merged });
	}
	if (replaced !== undefined) changes.push({ kind: 'filter-replaced' });
	if (zoomsBefore.min !== zooms.min || zoomsBefore.max !== zooms.max) {
		changes.push({ kind: 'zoom-changed', before: zoomsBefore, after: zooms });
	}
	if (hidden) changes.push({ kind: 'hidden' });
	const run = lookups.runOf.get(id);
	if (run !== undefined) changes.push({ kind: 'merged-into', mapLayer: run });

	// The group filters' fields are added on their own, in case the layer's filter no longer holds a
	// group filter as it was written (once the merge of layers has combined the filters).
	const fields = new Set(fieldsRead(layer));
	if (layer['source-layer'] !== undefined) {
		for (const [path, filter] of Object.entries(applied.groupFilters)) {
			if (layerIdsOfGroup(mapping.groups, path).includes(id)) {
				for (const field of filterFields(filter)) fields.add(field);
			}
		}
	}

	return {
		id,
		...(group !== undefined ? { group } : {}),
		type: layer.type,
		...(layer['source-layer'] !== undefined ? { tileLayer: layer['source-layer'] } : {}),
		sourceRole: styleLayerSource(layer, run, sources),
		...(theme?.filter !== undefined ? { themeFilter: theme.filter } : {}),
		...(mappingFilter !== undefined ? { mappingFilter } : {}),
		zoomsBefore,
		zooms,
		hidden,
		merge: mergeSet(resolveLayerStyle(read.settings.layerStyles, mapping.groups, id).style),
		changes,
		fieldsRead: [...fields].sort(),
	};
}

function styleLayerSource(
	layer: AnyLayer,
	run: string | undefined,
	{ split, base, elevation }: SourceIds
): TraceStyleLayerSource {
	if (layer.source === undefined) return 'other';
	if (elevation.has(layer.source)) return 'elevation';
	if (layer.source !== base) return 'other';
	if (!split) return 'offline';
	return roleOf(split, layer.id, run) ?? 'offline';
}

/**
 * The role the split drew a style layer with. A merged run's role is recorded under the run's id (its
 * first member's), which the merged layer keeps, so a member's own id finds none.
 */
function roleOf(split: OnlineSplit, id: string, run: string | undefined) {
	return split.roles[id] ?? (run !== undefined ? split.roles[run] : undefined);
}

/** Whether the merge may take a layer into a run, as the pipeline decides: set to merge, not hidden. */
function mergeSet(style: { merge?: boolean; hidden?: boolean }): boolean {
	return style.merge === true && style.hidden !== true;
}

/** The merged-away group that a theme group is, or is inside of; the deepest when there are two. */
function mergedSource(merges: Record<string, string>, themeGroup: string): string | undefined {
	return Object.keys(merges)
		.filter((source) => themeGroup === source || themeGroup.startsWith(source + '.'))
		.sort((a, b) => b.length - a.length)[0];
}

// ── Map layers ─────────────────────────────────────────────────────────────────

function mapLayerOf(
	layer: AnyLayer,
	unmerged: ReadonlyMap<string, AnyLayer>,
	sources: SourceIds
): TraceMapLayer {
	const mergedFrom = (layer.metadata as Record<string, unknown> | undefined)?.[
		'seavektra:mergedFrom'
	];
	const offline = offlineLayerId(layer.id);
	const members = Array.isArray(mergedFrom)
		? mergedFrom.filter((id): id is string => typeof id === 'string')
		: unmerged.has(offline)
			? [offline]
			: [];
	const { variesPerFeature, memberValues } = differences(members, unmerged);
	const zooms = zoomRange(layer);
	return {
		id: layer.id,
		members,
		...(layer['source-layer'] !== undefined ? { tileLayer: layer['source-layer'] } : {}),
		source: mapLayerSource(layer, sources),
		minzoom: zooms.min,
		maxzoom: zooms.max,
		hidden: layer.layout?.visibility === 'none',
		variesPerFeature,
		memberValues,
	};
}

function mapLayerSource(
	layer: AnyLayer,
	{ split, base, elevation }: SourceIds
): TraceMapLayerSource {
	if (layer.source === undefined) return 'other';
	if (elevation.has(layer.source)) return 'elevation';
	if (split && layer.source === split.online) return 'online';
	return layer.source === base ? 'offline' : 'other';
}

/** The paint and layout keys whose values differ between the members, and each member's values. */
function differences(
	members: readonly string[],
	unmerged: ReadonlyMap<string, AnyLayer>
): Pick<TraceMapLayer, 'variesPerFeature' | 'memberValues'> {
	const layers = members
		.map((id) => unmerged.get(id))
		.filter((layer): layer is AnyLayer => layer !== undefined);
	if (layers.length < 2) return { variesPerFeature: [], memberValues: {} };
	const valuesOf = (layer: AnyLayer): Record<string, unknown> => ({
		...layer.layout,
		...layer.paint,
	});
	const keys = new Set(layers.flatMap((layer) => Object.keys(valuesOf(layer))));
	const varies = [...keys]
		.filter((key) => {
			const first = JSON.stringify(valuesOf(layers[0])[key]);
			return layers.some((layer) => JSON.stringify(valuesOf(layer)[key]) !== first);
		})
		.sort();
	const memberValues: Record<string, Record<string, unknown>> = {};
	for (const layer of layers) {
		const values = valuesOf(layer);
		memberValues[layer.id] = Object.fromEntries(
			varies.filter((key) => values[key] !== undefined).map((key) => [key, values[key]])
		);
	}
	return { variesPerFeature: varies, memberValues };
}

// ── Left out ───────────────────────────────────────────────────────────────────

/**
 * The style layers the published style does not draw: those in it with `visibility: "none"` or not
 * reaching it, and the layers of the theme's order (`themeOrder`, from the `DEFAULT_STYLE_KEY` theme
 * with every group shown, as the mapping uses) and the mapping's new layers that the state did not
 * build: as their group is switched off, or for a reason the trace does not tell apart.
 */
function leftOutOf(
	{ mapping, state }: PreparedBasemapStyle,
	unmerged: readonly AnyLayer[],
	drawn: ReadonlySet<string>,
	split: OnlineSplit | undefined,
	runOf: ReadonlyMap<string, string>
): TraceLeftOut[] {
	const leftOut: TraceLeftOut[] = [];
	const add = (id: string, reason: TraceLeftOutReason) => {
		const group = groupOfLayer(mapping.groups, id);
		leftOut.push({ id, ...(group !== undefined ? { group } : {}), reason });
	};
	for (const layer of unmerged) {
		// A layer of no source (the background, the slots) draws no features to trace.
		if (layer.source === undefined || drawn.has(layer.id)) continue;
		if (layer.layout?.visibility === 'none') add(layer.id, 'hidden');
		else if (split && roleOf(split, layer.id, runOf.get(layer.id)) === 'online') {
			add(layer.id, 'ends-below-online');
		} else add(layer.id, 'source-left-out');
	}
	const built = new Set(unmerged.map((layer) => layer.id));
	const ids = [
		...mapping.applied.themeOrder,
		...mapping.applied.newLayers.map((layer) => layer.id),
	];
	for (const id of new Set(ids)) {
		if (built.has(id)) continue;
		const group = groupOfLayer(mapping.groups, id);
		const off =
			group !== undefined &&
			pathAndAncestors(group).some((path) => isGroupHidden(state.layers, path));
		add(id, off ? 'group-hidden' : 'not-built');
	}
	return leftOut;
}

/** `a.b.c`, `a.b` and `a`. */
function pathAndAncestors(path: string): string[] {
	const keys = path.split('.');
	return keys.map((_, i) => keys.slice(0, keys.length - i).join('.'));
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function zoomRange(layer: Layer): TraceZoomRange {
	return { min: layer.minzoom ?? MIN_ZOOM, max: layer.maxzoom ?? MAX_ZOOM };
}

function byId<T extends { id: string }>(items: readonly T[]): Map<string, T> {
	return new Map(items.map((item) => [item.id, item]));
}

function ownValue<T>(record: Record<string, T>, key: string): T | undefined {
	return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}
