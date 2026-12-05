import { createPropertyExpression, isExpression, latest } from '@maplibre/maplibre-gl-style-spec';
import type { StylePropertySpecification } from '@maplibre/maplibre-gl-style-spec';
import type { LayerSpecification } from 'maplibre-gl';
import { interpolate, isNumberCurve, legacyToExpression, zoomCurve } from './zoom_curves';

/** Which way a layer fades across the switch zoom: `out` goes 1 to 0, `in` goes 0 to 1. */
export type FadeDirection = 'out' | 'in';

/** An opacity value as it stands in a style: a number, an expression, a legacy function, or unset. */
type OpacityValue = unknown;

/** The paint properties that set a layer type's opacity; other layer types have none. */
export function opacityProperties(type: string): string[] {
	switch (type) {
		case 'fill':
			return ['fill-opacity'];
		case 'line':
			return ['line-opacity'];
		case 'symbol':
			return ['text-opacity', 'icon-opacity'];
		case 'circle':
			return ['circle-opacity'];
		case 'fill-extrusion':
			return ['fill-extrusion-opacity'];
		case 'raster':
			return ['raster-opacity'];
		default:
			return [];
	}
}

/** All the opacity properties are plain numbers that may depend on zoom, so one spec serves them all. */
const opacitySpec = latest.paint_line['line-opacity'] as StylePropertySpecification;

/** How far before a step's zoom the previous value ends, so that a jump survives linear interpolation. */
const JUMP = 0.001;

/** Whether `value` is a constant number, so a stop output the fade can scale. */
const isNumber = (value: unknown): value is number => typeof value === 'number';

/** The number an expression without zoom or feature input always gives, or `undefined`. */
function constantValue(expression: unknown): number | undefined {
	const parsed = createPropertyExpression(expression, 'paint', opacitySpec);
	if (parsed.result !== 'success' || parsed.value.kind !== 'constant') return undefined;
	const result: unknown = parsed.value.evaluate({ zoom: 0 });
	return isNumber(result) ? result : undefined;
}

/**
 * The opacity ramp from `from` to `from + length`, multiplied into the original opacity. Without
 * `interpolation`, the ramp moves with the original curve's own, or else linearly. With one, the ramp
 * moves with it, and so does the whole curve when the original is constant outside the ramp; when it
 * is not, the curve keeps its own interpolation, so that its shape outside the ramp stays, and the
 * ramp follows `interpolation` through sampled points. A length of 0 is a hard cut: no ramp, the
 * original's value on the visible side of `from` (a constant stays a plain number). `undefined` means
 * the original cannot be faded: it reads feature data or is not a zoom curve.
 */
function fade(
	value: OpacityValue,
	direction: FadeDirection,
	from: number,
	length = 1,
	interpolation?: unknown
): unknown {
	const to = from + length;
	const [a, b] = direction === 'out' ? [1, 0] : [0, 1];

	if (length === 0 && (value === undefined || value === null)) return 1;
	if (length === 0 && isNumber(value)) return value;
	if (value === undefined || value === null)
		return interpolate(
			[
				[from, a],
				[to, b],
			],
			interpolation
		);
	if (isNumber(value))
		return interpolate(
			[
				[from, value * a],
				[to, value * b],
			],
			interpolation
		);

	let expression: unknown = value;
	if (!Array.isArray(value) && typeof value === 'object') {
		expression = legacyToExpression(value, opacitySpec);
	} else if (!isExpression(value)) {
		return undefined;
	}
	const constant = constantValue(expression);
	if (constant !== undefined) return fade(constant, direction, from, length, interpolation);
	const curve = zoomCurve(expression, opacitySpec);
	if (!curve || !isNumberCurve(curve)) return undefined;
	const at = (zoom: number) => curve.at(zoom) as number;

	// Keep the original's stops outside the ramp. A step curve keeps its jumps: the previous value
	// runs up to just before each step, and the base is the value below the first stop.
	const points: [number, number][] = [];
	const outside = (z: number) => (direction === 'out' ? z < from : z > to);
	if (curve.kind === 'step') {
		let previous = curve.base;
		for (const [z, v] of curve.stops) {
			if (outside(z)) {
				points.push([z - JUMP, previous], [z, v]);
			}
			previous = v;
		}
		if (direction === 'out') points.push([from - JUMP, at(from - JUMP)]);
	} else {
		points.push(...curve.stops.filter(([z]) => outside(z)));
	}
	if (interpolation === undefined) {
		points.push([from, at(from) * a], [to, at(to) * b]);
		return interpolate(points, curve.interpolation);
	}

	// The ramp's end next to the kept stops: the curve's value there carries on into them.
	const edge: [number, number] = direction === 'out' ? [from, at(from)] : [to, at(to)];
	const flat = [...points, edge].every(([, v]) => v === edge[1]);
	const own = curve.interpolation ?? ['linear'];
	if (length === 0) {
		points.push([from, at(from)]);
		return interpolate(points, own);
	}
	const [start, end] = [at(from) * a, at(to) * b];
	points.push([from, start], [to, end]);
	if (flat || JSON.stringify(own) === JSON.stringify(interpolation)) {
		return interpolate(points, interpolation);
	}
	points.push(...rampPoints(from, length, start, end, interpolation));
	return interpolate(points, own);
}

/** How many points stand for a ramp drawn with another interpolation than its curve's. */
const RAMP_POINTS = 8;

/**
 * Points between `from` and `from + length` on the ramp from `start` to `end` that moves with
 * `interpolation`: linear, or exponential with its base, as MapLibre interpolates.
 */
function rampPoints(
	from: number,
	length: number,
	start: number,
	end: number,
	interpolation: unknown
): [number, number][] {
	const base =
		Array.isArray(interpolation) &&
		interpolation[0] === 'exponential' &&
		isNumber(interpolation[1]) &&
		interpolation[1] !== 1
			? interpolation[1]
			: undefined;
	const share = (dz: number) =>
		base === undefined ? dz / length : (base ** dz - 1) / (base ** length - 1);
	return Array.from({ length: RAMP_POINTS }, (_, i) => {
		const dz = (length * (i + 1)) / (RAMP_POINTS + 1);
		return [from + dz, start + (end - start) * share(dz)];
	});
}

/** How close two zooms are to count as the same: a fade's end may be a sum of fractions. */
const SAME_ZOOM = 1e-9;

/** How far from the edge a theme's stepped fade may lie, in zooms, to count as its own fade. */
const FADE_WINDOW = 1;

/**
 * The opacity without the theme's own fade-in at `edge` (the layer's min zoom), or fade-out at `edge`
 * (its max zoom), for a fade set in the Layers panel to replace it. A zoom `interpolate` that rises
 * from 0 at `edge` starts at the top of its rise instead; one that falls to 0 at `edge` ends at the top
 * of its fall. A zoom `step` from 0 that first steps at `edge` or up to one zoom above starts at that
 * step's value; one whose last step to 0 is at `edge` or up to one zoom below ends before it. Anything
 * else comes back as it is.
 */
function withoutOwnFade(value: OpacityValue, direction: FadeDirection, edge: number): unknown {
	const expression =
		value !== null && typeof value === 'object' && !Array.isArray(value)
			? legacyToExpression(value, opacitySpec)
			: value;
	const curve = zoomCurve(expression, opacitySpec);
	if (!curve || !isNumberCurve(curve)) return value;
	const { stops } = curve;
	const atEdge = (z: number) => Math.abs(z - edge) < SAME_ZOOM;
	const step = (base: number, rest: [number, number][]) =>
		rest.length === 0 ? base : ['step', ['zoom'], base, ...rest.flat()];
	if (curve.kind === 'step') {
		// Only a step within one zoom of the edge is the theme's fade; one further in is part of the
		// curve, and removing it would show the layer where the theme hides it.
		const nearEdge = (z: number) => Math.abs(z - edge) <= FADE_WINDOW + SAME_ZOOM;
		if (direction === 'in') {
			const first = stops[0];
			if (curve.base !== 0 || !first || first[0] < edge - SAME_ZOOM || !nearEdge(first[0]))
				return value;
			return step(first[1], stops.slice(1));
		}
		const last = stops[stops.length - 1];
		if (!last || last[1] !== 0 || last[0] > edge + SAME_ZOOM || !nearEdge(last[0])) return value;
		return step(curve.base, stops.slice(0, -1));
	}
	if (stops.length < 2) return value;
	let kept: [number, number][];
	if (direction === 'in') {
		if (!atEdge(stops[0][0]) || stops[0][1] !== 0) return value;
		let top = 0;
		while (top + 1 < stops.length && stops[top + 1][1] > stops[top][1]) top++;
		kept = stops.slice(top);
	} else {
		const n = stops.length - 1;
		if (!atEdge(stops[n][0]) || stops[n][1] !== 0) return value;
		let top = n;
		while (top > 0 && stops[top - 1][1] > stops[top][1]) top--;
		kept = stops.slice(0, top + 1);
	}
	return kept.length === 1 ? kept[0][1] : interpolate(kept, curve.interpolation);
}

/** The opacity that fades `value` from visible to hidden between zoom `from` and `from + 1`, or `undefined` if it cannot. */
export function fadeOut(value: OpacityValue, from: number): unknown {
	return fade(value, 'out', from);
}

/** The opacity that fades `value` from hidden to visible between zoom `from` and `from + 1`, or `undefined` if it cannot. */
export function fadeIn(value: OpacityValue, from: number): unknown {
	return fade(value, 'in', from);
}

/**
 * Fades every opacity property of a layer. When any property cannot be faded (its value depends on
 * feature data), or the layer type has no opacity property, the layer comes back unchanged with
 * `faded: false`, and the caller keeps a hard cut and warns.
 */
export function fadeLayer(
	layer: LayerSpecification,
	direction: FadeDirection,
	from: number
): { layer: LayerSpecification; faded: boolean } {
	return fadeOpacities(layer, (value) => fade(value, direction, from));
}

/**
 * Fades every opacity property of a layer from zoom `from` to `from + length`, along `curve`: linear,
 * or exponential with `curve` as its base. The fade replaces the theme's own: a fade-in first drops
 * the opacity's own fade-in from 0 at `from` (the min zoom), a fade-out its own fade-out to 0 at
 * `from + length` (the max zoom). A layer that cannot be faded comes back unchanged with
 * `faded: false`, as with `fadeLayer`.
 */
export function fadeLayerOver(
	layer: LayerSpecification,
	direction: FadeDirection,
	from: number,
	length: number,
	curve: 'linear' | number | undefined
): { layer: LayerSpecification; faded: boolean } {
	const interpolation = typeof curve === 'number' ? ['exponential', curve] : ['linear'];
	const edge = direction === 'in' ? from : from + length;
	return fadeOpacities(layer, (value) =>
		fade(withoutOwnFade(value, direction, edge), direction, from, length, interpolation)
	);
}

function fadeOpacities(
	layer: LayerSpecification,
	fadeValue: (value: OpacityValue) => unknown
): { layer: LayerSpecification; faded: boolean } {
	const properties = opacityProperties(layer.type);
	if (properties.length === 0) return { layer, faded: false };
	const paint: Record<string, unknown> = {
		...(layer.paint as Record<string, unknown> | undefined),
	};
	for (const property of properties) {
		const value = fadeValue(paint[property]);
		if (value === undefined) return { layer, faded: false };
		paint[property] = value;
	}
	return { layer: { ...layer, paint } as LayerSpecification, faded: true };
}
