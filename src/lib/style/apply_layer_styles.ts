import type { LayerGroupMap } from '@versatiles/style';
import type { LayerSpecification, StyleSpecification } from 'maplibre-gl';
import { fadeLayerOver, opacityProperties } from './fade';
import {
	isEmptyLayerStyles,
	resolveLayerStyle,
	type FadeSpec,
	type LayerStyle,
	type LayerStyles,
} from './layer_styles';
import { replaceIcons } from './layer_icons';
import { propertySpec, scaleZoomCurve, shiftZoomCurve } from './zoom_curves';

/**
 * The style with the Layers panel's styles applied to its layers: each layer's zoom range, its zoom
 * curves moved with its min zoom, and its fade-in and fade-out. It runs before `splitByZoom`, so that
 * the online, fallback and overlap copies of a layer inherit the result, and a layer fades in only
 * where it first appears. A layer's own colour, opacity, line width, dash pattern, icons and hiding come last,
 * after the fades. A hidden layer stays in the style with `visibility: "none"`, which every copy
 * `splitByZoom` makes keeps, so that the Layers panel still lists it. `unfaded` lists the layers with
 * a fade set that could not be faded, as their opacity depends on feature data; they are left as
 * they are.
 */
export function applyLayerStyles(
	style: StyleSpecification,
	styles: LayerStyles,
	groups: LayerGroupMap
): { style: StyleSpecification; unfaded: string[] } {
	if (isEmptyLayerStyles(styles)) return { style, unfaded: [] };
	const unfaded: string[] = [];
	const layers: LayerSpecification[] = [];
	for (const layer of style.layers) {
		const result = applyToLayer(layer, styles, groups);
		if (!result.faded) unfaded.push(layer.id);
		layers.push(styles.layers[layer.id]?.hidden ? hide(result.layer) : result.layer);
	}
	return { style: { ...style, layers }, unfaded };
}

function applyToLayer(
	layer: LayerSpecification,
	styles: LayerStyles,
	groups: LayerGroupMap
): { layer: LayerSpecification; faded: boolean } {
	const { style } = resolveLayerStyle(styles, groups, layer.id);
	let result = layer;
	if (style.minzoom !== undefined || style.maxzoom !== undefined) {
		result = {
			...layer,
			...(style.minzoom !== undefined ? { minzoom: style.minzoom } : {}),
			...(style.maxzoom !== undefined ? { maxzoom: style.maxzoom } : {}),
		} as LayerSpecification;
	}
	if (style.minzoom !== undefined && style.ramp !== 'keep') {
		// A layer with no start of its own (no min zoom, no fade-in) keeps its curves.
		const start = ownStart(layer);
		const delta = start === undefined ? 0 : style.minzoom - start;
		if (delta !== 0) result = shiftLayer(result, delta);
	}
	if (style.maxzoom !== undefined && layer.maxzoom !== undefined) {
		result = moveFadeOuts(result, layer.maxzoom, style.maxzoom);
	}
	const faded = applyFades(result, style.fadeIn, style.fadeOut);
	// Paint is the layer's own: a group has none, so only an entry for the layer itself counts.
	const own = styles.layers[layer.id];
	return own ? { ...faded, layer: applyIcons(applyPaint(faded.layer, own), own) } : faded;
}

/** The paint property that sets the colour of each layer type that has one. */
export const COLOR_PROPERTY: Record<string, string> = {
	fill: 'fill-color',
	line: 'line-color',
	circle: 'circle-color',
	'fill-extrusion': 'fill-extrusion-color',
	symbol: 'text-color',
};

/**
 * A symbol layer with its own icon replacements, icon colour and icon halo applied; any other layer,
 * or one without an `icon-image`, as it is.
 */
function applyIcons(layer: LayerSpecification, own: LayerStyle): LayerSpecification {
	if (layer.type !== 'symbol' || layer.layout?.['icon-image'] === undefined) return layer;
	const paint = {
		...(own.iconColor !== undefined ? { 'icon-color': own.iconColor } : {}),
		...(own.iconHaloColor !== undefined ? { 'icon-halo-color': own.iconHaloColor } : {}),
		...(own.iconHaloWidth !== undefined ? { 'icon-halo-width': own.iconHaloWidth } : {}),
	};
	const painted = Object.keys(paint).length > 0;
	if (!painted && own.icons === undefined) return layer;
	return {
		...layer,
		...(own.icons !== undefined
			? {
					layout: {
						...layer.layout,
						'icon-image': replaceIcons(layer.layout['icon-image'], own.icons),
					},
				}
			: {}),
		...(painted ? { paint: { ...layer.paint, ...paint } } : {}),
	} as LayerSpecification;
}

/**
 * The layer with its own colour, opacity factor, line width scale and dash pattern applied: the colour
 * as a constant, the opacities multiplied (an unset one counts as 1), the line width multiplied (an
 * unset one counts as 1), the dash pattern set or, for a solid line, removed. A type without the
 * property is left as it is.
 */
function applyPaint(layer: LayerSpecification, own: LayerStyle): LayerSpecification {
	const sets = [own.color, own.opacity, own.widthScale, own.dash];
	if (sets.every((value) => value === undefined)) return layer;
	const paint: Record<string, unknown> = {
		...(layer.paint as Record<string, unknown> | undefined),
	};
	const colorProperty = COLOR_PROPERTY[layer.type];
	if (own.color !== undefined && colorProperty) paint[colorProperty] = own.color;
	if (own.opacity !== undefined) {
		for (const property of opacityProperties(layer.type)) {
			paint[property] = scaleZoomCurve(
				paint[property] ?? 1,
				own.opacity,
				propertySpec(layer.type, 'paint', property)
			);
		}
	}
	if (layer.type === 'line') {
		if (own.widthScale !== undefined) {
			paint['line-width'] = scaleZoomCurve(
				paint['line-width'] ?? 1,
				own.widthScale,
				propertySpec('line', 'paint', 'line-width')
			);
		}
		if (own.dash === false) delete paint['line-dasharray'];
		else if (own.dash !== undefined) paint['line-dasharray'] = own.dash;
	}
	if (!layer.paint && Object.keys(paint).length === 0) return layer;
	return { ...layer, paint } as LayerSpecification;
}

/**
 * The layer with its fade-in from its start and its fade-out up to its max zoom, after the ramp shift,
 * so that a fade starts at the new min zoom. The start is the layer's min zoom, or else where its
 * opacity fades in from 0. Each fade replaces the theme's own; one of 0 zooms is a hard cut. When the
 * two fades are longer than the layer's zoom range, both are shortened alike so that they meet, and a
 * fade-out never starts below the start. A fade with no zoom to start or end at, or on a layer type
 * without opacity, is left out. When an opacity cannot be faded, the layer comes back as it was with
 * `faded: false`.
 */
function applyFades(
	layer: LayerSpecification,
	fadeIn: FadeSpec | undefined,
	fadeOut: FadeSpec | undefined
): { layer: LayerSpecification; faded: boolean } {
	if (opacityProperties(layer.type).length === 0) return { layer, faded: true };
	const start = ownStart(layer);
	const end = layer.maxzoom;
	const fadingIn = fadeIn && start !== undefined ? { ...fadeIn, from: start } : undefined;
	const fadingOut = fadeOut && end !== undefined ? { ...fadeOut, to: end } : undefined;
	if (fadingIn && fadingOut) {
		const span = Math.max(fadingOut.to - fadingIn.from, 0);
		const total = fadingIn.zooms + fadingOut.zooms;
		if (total > span) {
			fadingIn.zooms = (fadingIn.zooms * span) / total;
			fadingOut.zooms = (fadingOut.zooms * span) / total;
		}
	}
	let result = layer;
	if (fadingIn) {
		const { from, zooms, curve } = fadingIn;
		const faded = fadeLayerOver(result, 'in', from, zooms, curve);
		if (!faded.faded) return { layer, faded: false };
		result = faded.layer;
	}
	if (fadingOut) {
		const { to, zooms, curve } = fadingOut;
		const from = start === undefined ? to - zooms : Math.min(Math.max(to - zooms, start), to);
		const faded = fadeLayerOver(result, 'out', from, to - from, curve);
		if (!faded.faded) return { layer, faded: false };
		result = faded.layer;
	}
	return { layer: result, faded: true };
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
 * the opacities. An opacity moves only its fade-in from 0 (its stops up to the top of the rise); the
 * rest of it, a fade-out to 0 above all, is tied to the layer's max zoom, which a min zoom does not
 * move.
 */
function shiftLayer(layer: LayerSpecification, delta: number): LayerSpecification {
	const shifted: Record<string, unknown> = { ...layer };
	for (const kind of ['paint', 'layout'] as const) {
		const values = (layer as Record<string, unknown>)[kind] as Record<string, unknown> | undefined;
		if (!values) continue;
		shifted[kind] = Object.fromEntries(
			Object.entries(values).map(([key, value]) => [
				key,
				key.endsWith('-opacity')
					? moveEnds(value, delta, 0)
					: shiftZoomCurve(value, delta, propertySpec(layer.type, kind, key)),
			])
		);
	}
	return shifted as unknown as LayerSpecification;
}

/**
 * The layer with each opacity's fade-out to 0 at its own max zoom `from` moved to end at `to`, the
 * stops before it where they are, so that the layer still fades out where it now ends.
 */
function moveFadeOuts(layer: LayerSpecification, from: number, to: number): LayerSpecification {
	if (from === to || !('paint' in layer) || !layer.paint) return layer;
	const paint = Object.fromEntries(
		Object.entries(layer.paint as Record<string, unknown>).map(([key, value]) => {
			const stops = interpolateStops(value);
			const last = stops?.[stops.length - 1]?.[0];
			const endsAtMax = last !== undefined && Math.abs(last - from) < SAME_ZOOM;
			return [key, key.endsWith('-opacity') && endsAtMax ? moveEnds(value, 0, to - from) : value];
		})
	);
	return { ...layer, paint } as LayerSpecification;
}

/** How close two zooms are to count as the same. */
const SAME_ZOOM = 1e-9;

/** The `[zoom, output]` stops of a top-level `["interpolate", …, ["zoom"], …]`, or `undefined`. */
function interpolateStops(value: unknown): [number, unknown][] | undefined {
	if (!Array.isArray(value) || !String(value[0]).startsWith('interpolate')) return undefined;
	const input: unknown = value[2];
	if (!Array.isArray(input) || input.length !== 1 || input[0] !== 'zoom') return undefined;
	const stops: [number, unknown][] = [];
	for (let i = 3; i + 1 < value.length; i += 2) {
		const zoom: unknown = value[i];
		if (typeof zoom !== 'number') return undefined;
		stops.push([zoom, value[i + 1]]);
	}
	return stops;
}

/**
 * The opacity of a curve that fades in from 0 with every stop up to its fade-out moved by `startDelta`
 * zooms, and its fade-out to 0 (the last stop, at 0, back to the top of the fall before it) by
 * `endDelta`. A curve that does not fade in from 0 keeps all but its fade-out where they are. Stops the moved ends pass over are
 * dropped, the fade-in winning over the fade-out. Anything but a zoom `interpolate` comes back as it is.
 */
function moveEnds(value: unknown, startDelta: number, endDelta: number): unknown {
	const stops = interpolateStops(value);
	if (!stops || stops.length < 2 || (startDelta === 0 && endDelta === 0)) return value;
	// The sign of the change from stop `i` to the next: 1 rising, -1 falling, 0 flat or not numbers.
	const change = (i: number) => {
		const [a, b] = [stops[i][1], stops[i + 1][1]];
		return typeof a === 'number' && typeof b === 'number' ? Math.sign(b - a) : 0;
	};
	const n = stops.length - 1;
	let top = -1;
	if (stops[0][1] === 0) {
		top = 0;
		while (top < n && change(top) > 0) top++;
	}
	let fall = n + 1;
	if (stops[n][1] === 0) {
		fall = n;
		while (fall > 0 && change(fall - 1) < 0) fall--;
	}
	const move =
		(delta: number) =>
		([z, v]: [number, unknown]): [number, unknown] => [z + delta, v];
	// A curve that fades in from 0 moves with its start up to its fade-out; one that does not stays.
	const leadEnd = top < 0 ? -1 : Math.max(top, fall - 1);
	const lead = stops.slice(0, leadEnd + 1).map(move(startDelta));
	const tail = stops.slice(Math.max(fall, leadEnd + 1)).map(move(endDelta));
	const after = lead.length > 0 ? lead[lead.length - 1][0] : -Infinity;
	const before = tail.length > 0 ? tail[0][0] : Infinity;
	const middle = stops.slice(leadEnd + 1, fall).filter(([z]) => z > after && z < before);
	const moved = [...lead, ...middle, ...tail.filter(([z]) => z > after)];
	return [...(value as unknown[]).slice(0, 3), ...moved.flat()];
}

/** The layer with `visibility: "none"`: MapLibre neither draws it nor loads tiles for it. */
function hide(layer: LayerSpecification): LayerSpecification {
	const layout = { ...(layer as { layout?: Record<string, unknown> }).layout, visibility: 'none' };
	return { ...layer, layout } as LayerSpecification;
}
