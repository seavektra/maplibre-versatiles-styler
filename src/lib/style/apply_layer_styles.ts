import type { LayerGroupMap } from '@versatiles/style';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { isEmptyLayerStyles, resolveLayerStyle, type LayerStyles } from './layer_styles';
import { propertySpec, shiftZoomCurve } from './zoom_curves';

/**
 * The style with the Layers panel's styles applied to its layers: each layer's zoom range, and its
 * zoom curves moved with its min zoom. It runs before `splitByZoom`, so that the online, fallback and
 * overlap copies of a layer inherit the result.
 */
export function applyLayerStyles(
	style: StyleSpecification,
	styles: LayerStyles,
	groups: LayerGroupMap
): StyleSpecification {
	if (isEmptyLayerStyles(styles)) return style;
	return {
		...style,
		layers: style.layers.map((layer) => applyToLayer(layer, styles, groups)),
	};
}

function applyToLayer(
	layer: LayerSpecification,
	styles: LayerStyles,
	groups: LayerGroupMap
): LayerSpecification {
	const { style } = resolveLayerStyle(styles, groups, layer.id);
	if (style.minzoom === undefined && style.maxzoom === undefined) return layer;
	let result = {
		...layer,
		...(style.minzoom !== undefined ? { minzoom: style.minzoom } : {}),
		...(style.maxzoom !== undefined ? { maxzoom: style.maxzoom } : {}),
	} as LayerSpecification;
	if (style.minzoom !== undefined && style.ramp !== 'keep') {
		// A layer with no start of its own (no min zoom, no fade-in) keeps its curves.
		const start = ownStart(layer);
		const delta = start === undefined ? 0 : style.minzoom - start;
		if (delta !== 0) result = shiftLayer(result, delta);
	}
	return result;
}

/**
 * Where a layer starts as the theme drew it: its `minzoom`, or else the lowest zoom its opacities
 * start fading in from 0 at, or else nothing.
 */
function ownStart(layer: LayerSpecification): number | undefined {
	if (layer.minzoom !== undefined) return layer.minzoom;
	const paint = ('paint' in layer ? layer.paint : undefined) as Record<string, unknown> | undefined;
	const starts = Object.entries(paint ?? {})
		.filter(([key]) => key.endsWith('-opacity'))
		.map(([, value]) => fadeInStart(value))
		.filter((start): start is number => start !== undefined);
	return starts.length > 0 ? Math.min(...starts) : undefined;
}

/** The first stop zoom of a `["interpolate", …, ["zoom"], z0, 0, …]`. */
function fadeInStart(value: unknown): number | undefined {
	if (!Array.isArray(value) || value[0] !== 'interpolate') return undefined;
	const input = value[2];
	if (!Array.isArray(input) || input[0] !== 'zoom') return undefined;
	const [z0, v0] = value.slice(3);
	return typeof z0 === 'number' && v0 === 0 ? z0 : undefined;
}

/**
 * The layer with its zoom curves moved by `delta` zooms: every curve of its paint and layout, except
 * an opacity that does not fade in from 0. Such an opacity is tied to the layer's max zoom (a label
 * that fades out before it is hidden), which a min zoom does not move.
 */
function shiftLayer(layer: LayerSpecification, delta: number): LayerSpecification {
	const shifted: Record<string, unknown> = { ...layer };
	for (const kind of ['paint', 'layout'] as const) {
		const values = (layer as Record<string, unknown>)[kind] as Record<string, unknown> | undefined;
		if (!values) continue;
		shifted[kind] = Object.fromEntries(
			Object.entries(values).map(([key, value]) => [
				key,
				key.endsWith('-opacity') && fadeInStart(value) === undefined
					? value
					: shiftZoomCurve(value, delta, propertySpec(layer.type, kind, key)),
			])
		);
	}
	return shifted as unknown as LayerSpecification;
}
