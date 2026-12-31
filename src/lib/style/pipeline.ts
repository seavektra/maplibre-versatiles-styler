import type { LayerGroupMap, Palette, TileJSONSpecification } from '@versatiles/style';
import type { StyleSpecification } from 'maplibre-gl';
import {
	buildMappedStyle,
	withBasemapMetadata,
	type BasemapMapping,
	type LayerPaint,
} from './basemap';
import { overChartIds, withChartAnchor } from './chart_anchor';
import { METADATA_RELIEF_KEY, withColorRelief, type ColorRelief } from './color_relief';
import {
	buildVectorStyle,
	probeVectorState,
	styleForExport,
	type StyleSources,
	type VectorState,
	withSprite,
} from './config';
import type { NewGroupValue } from './basemap';
import { splitByZoom } from './online';
import { baseMapSourceId } from './base_map_source';
import { roleStatus, type RoleStatus } from './role_status';
import { effectiveRole, fadeWarnings, rolesByLayer, type RoleWarning } from './roles';
import { mergeStyleLayers, type MergeReport } from './merge_layers';
import { applyLayerStyles } from './apply_layer_styles';
import {
	isEmptyLayerStyles,
	METADATA_LAYER_STYLES_KEY,
	resolveLayerStyle,
	type LayerStyles,
} from './layer_styles';
import type { ChosenSources, VectorSchema } from './sources';
import { METADATA_HILLSHADE_KEY, isEmptyRamp, withHillshadeRamp, type ZoomRamp } from './zoom_ramp';

/**
 * How a vector style is built from the styler's settings: the library's style, the layer mapping, the
 * zoom ranges, the switch to online tiles, the chart anchor, the colour by height and the hillshade's
 * zooms. The styler's preview and the headless build for Publish both build through here, so that
 * what is published is what the styler shows.
 */

/** The settings of the styler that go into a vector style, besides the library's options. */
export interface StylerSettings {
	/** The styles set in the Layers panel, for groups and single layers. */
	layerStyles: LayerStyles;
	overChart: string[];
	colorRelief: ColorRelief;
	hillshadeZooms: ZoomRamp;
	/** The paint of the mapping's new style layers, by layer id. */
	layerPaint: LayerPaint;
}

export interface VectorStyleInputs {
	styleKey: Palette;
	/** The library's options, with the new groups of the mapping in them. */
	state: VectorState;
	/** The server of the fonts and sprites. */
	assets: string;
	/** The loaded TileJSONs the style draws, with the schema of the vector tiles. */
	sources: StyleSources;
	/** The vector style's group map: the theme's, or the mapping's when there is one. */
	groups: LayerGroupMap;
	/** A basemap's layer mapping, applied to the theme's groups. */
	mapping?: BasemapMapping;
	/** Vector tiles of the same schema drawn from zoom `from` on. */
	online?: { tileJSON: TileJSONSpecification; from: number };
	settings: StylerSettings;
	/** A sprite sheet of its own, in place of the theme's: the preview with an icon library. */
	sprite?: string;
	/** The colours of the inspector's probes, which ask for no source roles. */
	probeColors?: Record<string, string>;
}

/**
 * The vector style, what the source roles come to when it draws online tiles above, and the warnings
 * of the Layers panel's styles, which stand with or without online tiles: the fades not applied. With
 * them the theme's layers: the style as built and mapped, before the Layers panel's styles and the
 * switch to online tiles, which the panel's fields show where nothing is set.
 */
export function buildStylerVectorStyle(inputs: VectorStyleInputs): {
	style: StyleSpecification;
	themeLayers: StyleSpecification['layers'];
	/**
	 * The layers with the Layers panel's styles applied, before the merge: what the warnings about
	 * layers' filters and roles read, as a merged layer's filter hides its members'.
	 */
	unmergedLayers: StyleSpecification['layers'];
	roles?: RoleStatus;
	warnings: RoleWarning[];
	/** What the merge of layers did; left out when no layer is set to merge, and with colour probes. */
	merge?: MergeReport;
} {
	const { styleKey, state, assets, sources, groups, mapping, online, settings, probeColors } =
		inputs;
	const build = (options: VectorState) =>
		buildVectorStyle(
			styleKey,
			probeColors ? probeVectorState(options, probeColors) : options,
			assets,
			sources
		);
	const themed = mapping
		? buildMappedStyle(build, state, mapping, settings.layerPaint)
		: build(state);
	// `applyLayerStyles` and the steps after it copy the layers they change, so these stay as built.
	const themeLayers = themed.layers;
	const { style: styled, unfaded } = applyLayerStyles(themed, settings.layerStyles, groups);
	const layerRoles = rolesByLayer(settings.layerStyles, groups);
	const baseSource = baseMapSourceId(styled);
	const roleOf = (layer: StyleSpecification['layers'][number]) =>
		online ? effectiveRole(layer, layerRoles.get(layer.id), online.from) : 'offline';
	// Merge runs of line and fill layers that differ only in data-driven paint, so the app draws fewer
	// layers. A run shares its source role and whether it draws over the chart; switch layers stay
	// apart, as their online copy fades in by opacity. Layers of another source than the base map's
	// have no role to split by. The inspector's colour probes tell layers apart by colour, so they get
	// the layers unmerged.
	const eligibleById = new Map<string, boolean>();
	const eligible = (id: string) => {
		let result = eligibleById.get(id);
		if (result === undefined) {
			const resolved = resolveLayerStyle(settings.layerStyles, groups, id).style;
			result = resolved.merge === true && resolved.hidden !== true;
			eligibleById.set(id, result);
		}
		return result;
	};
	let zoomed = styled;
	let merge: MergeReport | undefined;
	if (!probeColors && styled.layers.some((layer) => eligible(layer.id))) {
		const overIds = overChartIds(styled.layers, settings.overChart, groups);
		const mergeRole = (layer: StyleSpecification['layers'][number]) =>
			'source' in layer && layer.source === baseSource ? roleOf(layer) : 'other';
		const merged = mergeStyleLayers(styled, eligible, (layer) => {
			const role = mergeRole(layer);
			return role === 'switch' ? `switch ${layer.id}` : `${role} ${overIds.has(layer.id)}`;
		});
		zoomed = merged.style;
		merge = { runs: merged.runs, keptApart: merged.keptApart };
		// A merged layer keeps its first layer's id and may start at a lower zoom than that layer did,
		// so its role is pinned. The members share an effective role by the key, so this changes
		// nothing for them; it is a safeguard that does not depend on the merged layer's minzoom.
		const byId = new Map(styled.layers.map((layer) => [layer.id, layer]));
		for (const run of merged.runs) {
			const first = byId.get(run.id);
			if (first && mergeRole(first) !== 'other') layerRoles.set(run.id, roleOf(first));
		}
	}
	let style = zoomed;
	let roles: RoleStatus | undefined;
	if (online) {
		style = splitByZoom(zoomed, online.tileJSON, online.from, layerRoles);
		// The colour probes of the inspector ask for none of it.
		if (!probeColors) {
			// The unmerged layers, so that an explicit role's warning stays with its own layer.
			roles = roleStatus(
				styled,
				style,
				settings.layerStyles,
				groups,
				online.from,
				sources.vector?.maxzoom ?? online.from - 1
			);
		}
	}
	// The anchor is there with or without online tiles, so that every export marks where the chart goes.
	style = withChartAnchor(style, settings.overChart, groups);
	style = withColorRelief(style, settings.colorRelief, sources.elevation);
	style = withHillshadeRamp(style, settings.hillshadeZooms);
	style = withSprite(style, inputs.sprite);
	const warnings = probeColors ? [] : fadeWarnings(unfaded, settings.layerStyles, groups);
	return {
		style,
		themeLayers,
		unmergedLayers: styled.layers,
		...(roles ? { roles } : {}),
		warnings,
		...(merge ? { merge } : {}),
	};
}

/** What an exported vector style records besides the style: what importing it again restores. */
export interface ExportRecord {
	styleKey: Palette;
	/** The minimal options, as the URL hash carries them. */
	minimal: Record<string, unknown>;
	schema: VectorSchema;
	sources: ChosenSources;
	settings: StylerSettings;
	/** The basemap the styler is bound to, with its applied mapping and new groups' settings. */
	basemap?: {
		name: string;
		mapping: unknown;
		applied: BasemapMapping['applied'];
		newGroups: Record<string, NewGroupValue>;
	};
}

/**
 * The vector style as it is exported: as built, with the options, the sources, the styler's settings
 * and the basemap recorded in its `metadata`.
 */
export function vectorExportStyle(
	style: StyleSpecification,
	record: ExportRecord
): StyleSpecification {
	const exported = styleForExport(
		style,
		record.styleKey,
		record.minimal,
		record.schema,
		record.sources
	);
	// The layer styles are in the layers already, and the over-chart groups in the chart anchor's
	// record; the records let Import restore the fields that set them.
	const { layerStyles, colorRelief: relief, hillshadeZooms: shade } = record.settings;
	const recorded = {
		...exported,
		metadata: {
			...(exported.metadata as object),
			...(isEmptyLayerStyles(layerStyles) ? {} : { [METADATA_LAYER_STYLES_KEY]: layerStyles }),
			...(relief ? { [METADATA_RELIEF_KEY]: relief } : {}),
			...(isEmptyRamp(shade) ? {} : { [METADATA_HILLSHADE_KEY]: shade }),
		},
	} as StyleSpecification;
	if (!record.basemap) return recorded;
	return withBasemapMetadata(recorded, {
		name: record.basemap.name,
		mapping: record.basemap.mapping,
		mappingApplied: record.basemap.applied,
		paint: record.settings.layerPaint,
		newGroups: record.basemap.newGroups,
	});
}
