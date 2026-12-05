import { convertFunction, createExpression, latest } from '@maplibre/maplibre-gl-style-spec';
import type { StylePropertySpecification } from '@maplibre/maplibre-gl-style-spec';
import type { ExpressionSpecification } from 'maplibre-gl';

/**
 * Reading, shifting and scaling the zoom curves of a style's paint and layout: a top-level
 * `["interpolate", type, ["zoom"], z, v, ...]` or `["step", ["zoom"], base, z, v, ...]`, the only
 * places MapLibre allows `["zoom"]` in.
 */

/** A constant stop output a curve can be read with: a number, or a colour as a string. */
export type StopOutput = number | string;

/** A zoom-only curve: its stops, how it moves between them, and a way to read it at any zoom. */
export interface ZoomCurve<T extends StopOutput = StopOutput> {
	kind: 'interpolate' | 'step';
	/** The interpolation type of an `interpolate` curve, copied as is (`["linear"]`, `["exponential", 2]`, ...). */
	interpolation: unknown;
	/** The value of a `step` curve below its first stop; 0 for an `interpolate` curve. */
	base: T;
	stops: [number, T][];
	/** The value at a zoom, as MapLibre evaluates it (a colour comes back as a MapLibre `Color`). */
	at: (zoom: number) => unknown;
}

/** The operators of a zoom curve that interpolates between its stops. */
const INTERPOLATE_OPERATORS = ['interpolate', 'interpolate-hcl', 'interpolate-lab'];

const isNumber = (value: unknown): value is number => typeof value === 'number';

const isOutput = (value: unknown): value is StopOutput =>
	typeof value === 'number' || typeof value === 'string';

/** Whether every output of a curve is a number. */
export function isNumberCurve(curve: ZoomCurve): curve is ZoomCurve<number> {
	return isNumber(curve.base) && curve.stops.every(([, v]) => isNumber(v));
}

/** The `[zoom, output]` pairs at `expression[start]` onward, or `undefined` when one is not a constant. */
export function readStops(
	expression: unknown[],
	start: number
): [number, StopOutput][] | undefined {
	const stops: [number, StopOutput][] = [];
	for (let i = start; i + 1 < expression.length; i += 2) {
		const z = expression[i];
		const v = expression[i + 1];
		if (!isNumber(z) || !isOutput(v)) return undefined;
		stops.push([z, v]);
	}
	return stops;
}

/**
 * Reads a top-level `interpolate` or `step` on `["zoom"]` with constant outputs, checked against the
 * property's spec; anything else (feature data, feature state, other inputs, computed outputs,
 * cubic-bezier curves) gives `undefined`.
 */
export function zoomCurve(
	expression: unknown,
	spec: StylePropertySpecification
): ZoomCurve | undefined {
	if (!Array.isArray(expression)) return undefined;
	const items = expression as unknown[];
	const kind = items[0];
	if (kind !== 'interpolate' && kind !== 'step') return undefined;
	// interpolate: [op, type, input, z, v, ...]; step: [op, input, base, z, v, ...]
	const input = kind === 'interpolate' ? items[2] : items[1];
	if (!isZoomInput(input)) return undefined;
	// A cubic-bezier curve cut at the ramp would change shape outside it, so it is not faded.
	if (kind === 'interpolate' && Array.isArray(items[1]) && items[1][0] === 'cubic-bezier') {
		return undefined;
	}
	const base = kind === 'step' ? items[2] : 0;
	if (!isOutput(base)) return undefined;
	const stops = readStops(items, 3);
	if (!stops) return undefined;
	const parsed = createExpression(expression, 'paint', spec);
	if (parsed.result !== 'success') return undefined;
	const compiled = parsed.value;
	return {
		kind,
		interpolation: kind === 'interpolate' ? items[1] : undefined,
		base,
		stops,
		at: (zoom) => compiled.evaluate({ zoom }),
	};
}

/** A legacy function (`{ stops: [...] }`) without a property reads zoom only; it becomes an expression. */
export function legacyToExpression(value: object, spec: StylePropertySpecification): unknown {
	const fn = value as { stops?: unknown; property?: unknown };
	if (!Array.isArray(fn.stops) || fn.property !== undefined) return undefined;
	try {
		return convertFunction(value, spec);
	} catch {
		return undefined;
	}
}

/** A linear ramp expression through the points, with the given interpolation type. */
export function interpolate(
	points: Iterable<[number, number]>,
	interpolation: unknown = ['linear']
) {
	const sorted = [...new Map(points)].sort((x, y) => x[0] - y[0]);
	return ['interpolate', interpolation, ['zoom'], ...sorted.flat()] as ExpressionSpecification;
}

/** The spec of a layer type's paint or layout property, or `undefined` for one the style spec lacks. */
export function propertySpec(
	type: string,
	kind: 'paint' | 'layout',
	property: string
): StylePropertySpecification | undefined {
	const group = (latest as unknown as Record<string, Record<string, unknown> | undefined>)[
		`${kind}_${type}`
	];
	return group?.[property] as StylePropertySpecification | undefined;
}

/**
 * The value with every stop zoom of its top-level zoom `interpolate` or `step` moved by `delta`, the
 * outputs as they are. A legacy `{ stops }` function is converted to an expression first, when the
 * property's `spec` is given. A value with no zoom curve comes back unchanged.
 */
export function shiftZoomCurve(
	value: unknown,
	delta: number,
	spec?: StylePropertySpecification
): unknown {
	const expression = expressionOf(value, spec);
	const start = curveStart(expression);
	if (start === undefined || delta === 0) return value;
	const items = expression as unknown[];
	if (!items.slice(start).every((v, i) => i % 2 === 1 || isNumber(v))) return value;
	return items.map((v, i) => (i >= start && (i - start) % 2 === 0 ? (v as number) + delta : v));
}

/**
 * The number-valued property value with every output multiplied by `factor`: a number is multiplied,
 * and an output that is an expression becomes `["*", factor, output]`. In a top-level zoom curve each
 * stop's output (and a step's base) is scaled, as `["zoom"]` may not go inside a `*`. A legacy
 * `{ stops }` function is converted first, when the property's `spec` is given. A value that cannot be
 * scaled comes back as it is: `undefined`, a string (a colour), an expression with `["zoom"]` anywhere
 * but at the top of a curve, or a curve with a string output.
 */
export function scaleZoomCurve(
	value: unknown,
	factor: number,
	spec?: StylePropertySpecification
): unknown {
	if (value === undefined || value === null) return value;
	const expression = expressionOf(value, spec);
	const scale = (output: unknown) => (isNumber(output) ? output * factor : ['*', factor, output]);
	if (isNumber(expression)) return scale(expression);
	if (!Array.isArray(expression)) return value;
	const start = curveStart(expression);
	if (start === undefined) return usesZoom(expression) ? value : scale(expression);
	const items = expression as unknown[];
	const isOutputAt = (i: number) =>
		(i >= start && (i - start) % 2 === 1) || (items[0] === 'step' && i === 2);
	const outputs = items.filter((_, i) => isOutputAt(i));
	if (outputs.some((output) => typeof output === 'string' || usesZoom(output))) return value;
	return items.map((v, i) => (isOutputAt(i) ? scale(v) : v));
}

/** Whether `["zoom"]` occurs anywhere in an expression. */
function usesZoom(value: unknown): boolean {
	return (
		Array.isArray(value) &&
		((value.length === 1 && value[0] === 'zoom') || value.some((item) => usesZoom(item)))
	);
}

/** The value as an expression: a legacy function converted with `spec`, anything else as it is. */
function expressionOf(value: unknown, spec: StylePropertySpecification | undefined): unknown {
	if (spec && value !== null && typeof value === 'object' && !Array.isArray(value)) {
		return legacyToExpression(value, spec) ?? value;
	}
	return value;
}

/** Where the stops of a top-level zoom curve start, or `undefined` when the value is not one. */
function curveStart(value: unknown): number | undefined {
	if (!Array.isArray(value)) return undefined;
	if (INTERPOLATE_OPERATORS.includes(value[0]) && isZoomInput(value[2])) return 3;
	if (value[0] === 'step' && isZoomInput(value[1])) return 3;
	return undefined;
}

function isZoomInput(input: unknown): boolean {
	return Array.isArray(input) && input.length === 1 && input[0] === 'zoom';
}
