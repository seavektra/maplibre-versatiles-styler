/**
 * Merges runs of adjacent line or fill layers into one layer each, so that the exported style has far
 * fewer layers for MapLibre Native to draw.
 *
 * A run is a sequence of adjacent layers, in draw order, that are all eligible (the caller says which
 * by id; a hidden layer, a layer with a sort key of its own and any layer that is not a line or fill
 * layer of a tile layer never is, whatever the caller says) and that
 *   - share the source, the tile layer, the layout and every paint property MapLibre Native iOS cannot
 *     vary per feature (line-dasharray, fill-antialias, the translate properties …);
 *   - have filters that provably match no feature in common, since a feature matched by two layers is
 *     drawn twice but, merged, once;
 *   - give the same `key` (the source role, whether the layer draws over the chart).
 * A layer that is not eligible always ends a run. A run becomes one layer with the first layer's id and
 * `seavektra:mergedFrom` in its metadata. Its filter matches what any member matched within the
 * member's zoom range; each paint property that differs is a `case` on the members' filters, inside a
 * zoom curve where a member's value changes with zoom; `line-sort-key` / `fill-sort-key` keeps the
 * members' order where their features overlap. Every layer the caller calls eligible ends up in a run
 * of two or more or in `keptApart` with the reason it stayed as it was.
 *
 * A merged fill whose colour or opacity becomes per feature leaves MapLibre's opaque pass: it is drawn
 * translucent, so its antialiased edges are no longer clipped by the fills above it. That is a known
 * trade-off for fewer draw calls, visible as thin edges where kinds overlap. Merged curves become
 * zoom-and-data expressions, which MapLibre evaluates at the tile's whole zoom, so a tilted map draws
 * its distant lower-zoom tiles accordingly.
 *
 * Only the first member's metadata is kept. The conditions of the `case` expressions leave out the
 * members' zoom clauses (`["zoom"]` is not allowed there); the merged filter keeps them, and on a
 * tilted map a filter reads the tile's zoom, not the camera's.
 *
 * chartmanager/scripts/basemap-layers/merge-layers.mjs is an earlier JavaScript version used to preview
 * merges on exported styles; this file is the reference.
 */

import { Color, convertFilter } from '@maplibre/maplibre-gl-style-spec';
import type { StylePropertySpecification } from '@maplibre/maplibre-gl-style-spec';
import type { FilterSpecification, StyleSpecification } from 'maplibre-gl';
import { legacyToExpression, propertySpec, readStops, zoomCurve } from './zoom_curves';
import type { ZoomCurve } from './zoom_curves';

type Layer = StyleSpecification['layers'][number];
type AnyLayer = Layer & {
	source?: string;
	'source-layer'?: string;
	filter?: unknown;
	layout?: Record<string, unknown>;
	paint?: Record<string, unknown>;
	minzoom?: number;
	maxzoom?: number;
};

/**
 * The paint and layout properties of line and fill layers that MapLibre Native iOS evaluates per
 * feature: the style spec's `sdk-support` "data-driven styling" for iOS (spec v26.6). Every other
 * paint property (line-dasharray, line-pattern, fill-antialias, fill-pattern, the translate
 * properties) and the whole layout (line-cap, line-join …) must be the same in all layers of a run.
 */
const PER_FEATURE = new Set([
	'line-opacity',
	'line-color',
	'line-width',
	'line-gap-width',
	'line-offset',
	'line-blur',
	'fill-opacity',
	'fill-color',
	'fill-outline-color',
]);

const SORT_KEY: Record<string, string> = { line: 'line-sort-key', fill: 'fill-sort-key' };

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const isZoomInput = (e: unknown) => Array.isArray(e) && e.length === 1 && e[0] === 'zoom';

/** Whether `["zoom"]` occurs anywhere in a value. */
function mentionsZoom(value: unknown): boolean {
	return Array.isArray(value) && (isZoomInput(value) || value.some(mentionsZoom));
}

// ── Filters ─────────────────────────────────────────────────────────────────────────────────────

const LEGACY = new Set([
	'==',
	'!=',
	'<',
	'<=',
	'>',
	'>=',
	'in',
	'!in',
	'all',
	'any',
	'none',
	'has',
	'!has',
]);

function expressionFilter(filter: unknown): unknown {
	if (filter === undefined) return true;
	if (!Array.isArray(filter) || !LEGACY.has(filter[0] as string)) return filter;
	const combining = filter[0] === 'all' || filter[0] === 'any' || filter[0] === 'none';
	const legacy = combining
		? filter.slice(1).some((f) => Array.isArray(f) && typeof f[1] === 'string')
		: typeof filter[1] === 'string';
	return legacy ? convertFilter(filter as FilterSpecification) : filter;
}

interface Constraint {
	allowed?: Set<string>;
	excluded: Set<string>;
	has: boolean;
	absent: boolean;
}

/** The comparisons of an `all` filter, as constraints per feature property. */
function constraints(filter: unknown): Map<string, Constraint> {
	const byKey = new Map<string, Constraint>();
	const of = (k: string) => {
		let c = byKey.get(k);
		if (!c) byKey.set(k, (c = { excluded: new Set(), has: false, absent: false }));
		return c;
	};
	const allow = (c: Constraint, values: unknown[]) => {
		const set = new Set(values.map((v) => JSON.stringify(v)));
		c.allowed = c.allowed ? new Set([...c.allowed].filter((v) => set.has(v))) : set;
	};
	const getKey = (e: unknown) =>
		Array.isArray(e) && e[0] === 'get' && typeof e[1] === 'string' && e.length === 2
			? (e[1] as string)
			: undefined;
	const literal = (e: unknown) => (Array.isArray(e) && e[0] === 'literal' ? e[1] : e);
	const visit = (e: unknown, negated: boolean): void => {
		if (!Array.isArray(e)) return;
		const [op, a, b] = e;
		if (op === 'all' && !negated) return e.slice(1).forEach((x) => visit(x, false));
		// A clause that reads the zoom proves nothing: the case conditions leave it out.
		if (mentionsZoom(e)) return;
		if (op === '!') return visit(a, !negated);
		if (op === 'has' && typeof a === 'string') {
			if (negated) of(a).absent = true;
			else of(a).has = true;
			return;
		}
		const k = getKey(a);
		if (k === undefined) return;
		const v = literal(b);
		if (op === '==' || op === '!=') {
			// A third argument is a collator: a case-insensitive comparison is not plain equality.
			if (e.length !== 3) return;
			if (typeof v === 'object' && v !== null) return;
			if ((op === '==') !== negated) allow(of(k), [v]);
			else of(k).excluded.add(JSON.stringify(v));
		} else if (op === 'in' && Array.isArray(v)) {
			if (negated) v.forEach((x) => of(k).excluded.add(JSON.stringify(x)));
			else allow(of(k), v);
		}
	};
	visit(filter, false);
	return byKey;
}

/**
 * The filter without the clauses that read the zoom, for a `case` condition (`["zoom"]` is not allowed
 * there). Only the clauses of a top-level `all` are looked at, as in `constraints`, so what proves two
 * filters disjoint is never left out.
 */
function withoutZoom(filter: unknown): unknown {
	if (!mentionsZoom(filter)) return filter;
	if (!Array.isArray(filter) || filter[0] !== 'all') return true;
	const kept = filter
		.slice(1)
		.map(withoutZoom)
		.filter((c) => c !== true);
	return kept.length === 0 ? true : kept.length === 1 ? kept[0] : ['all', ...kept];
}

/** Whether no feature can match both filters; `false` when that cannot be shown. */
export function provablyDisjoint(f1: unknown, f2: unknown): boolean {
	const a = constraints(expressionFilter(f1));
	const b = constraints(expressionFilter(f2));
	for (const k of new Set([...a.keys(), ...b.keys()])) {
		const x = a.get(k);
		const y = b.get(k);
		const allowed =
			x?.allowed && y?.allowed
				? new Set([...x.allowed].filter((v) => y.allowed!.has(v)))
				: (x?.allowed ?? y?.allowed);
		const excluded = new Set([...(x?.excluded ?? []), ...(y?.excluded ?? [])]);
		const absent = Boolean(x?.absent || y?.absent);
		if (allowed && [...allowed].every((v) => excluded.has(v))) return true;
		if ((x?.has || y?.has) && absent) return true;
		if (absent && allowed && ![...allowed].includes('null')) return true;
	}
	return false;
}

// ── Values ──────────────────────────────────────────────────────────────────────────────────────

/** How a property value depends on zoom: not at all, through a readable curve, or in a way to refuse. */
type Shape = { curve?: ZoomCurve } | { reason: string };

function shapeOf(key: string, value: unknown, spec: StylePropertySpecification): Shape {
	if (!Array.isArray(value)) return {};
	const curve = zoomCurve(value, spec);
	if (curve) return { curve };
	if (!mentionsZoom(value)) return {};
	const [op, second] = value as unknown[];
	const onZoom =
		(op === 'interpolate' && isZoomInput(value[2])) || (op === 'step' && isZoomInput(second));
	if (onZoom) {
		if (op === 'interpolate' && Array.isArray(second) && second[0] === 'cubic-bezier')
			return { reason: `${key}: cubic-bezier curves cannot be split exactly` };
		if (readStops(value, 3) === undefined || (op === 'step' && typeof value[2] === 'object'))
			return { reason: `${key} has a zoom curve whose values read feature data` };
	}
	return { reason: `${key} has a zoom expression this pass cannot read` };
}

const isWhole = (z: number) => Number.isInteger(z);

/** The value of a curve at a zoom as a plain value for an expression output. */
function curveAt(curve: ZoomCurve, zoom: number): unknown {
	const v = curve.at(zoom);
	return v instanceof Color ? v.toString() : v;
}

/** A dash pattern or other array literal must be wrapped to stand as an expression output. */
const wrap = (v: unknown) => (Array.isArray(v) && typeof v[0] !== 'string' ? ['literal', v] : v);

function caseOf(conditions: unknown[], values: unknown[]): unknown {
	if (values.every((v) => equal(v, values[0]))) return values[0];
	const out: unknown[] = ['case'];
	conditions.slice(0, -1).forEach((c, i) => out.push(c, wrap(values[i])));
	out.push(wrap(values[values.length - 1]));
	return out;
}

function mergeProperty(
	conditions: unknown[],
	key: string,
	spec: StylePropertySpecification | undefined,
	rawValues: unknown[]
): { value: unknown } | { reason: string } {
	if (rawValues.every((v) => equal(v, rawValues[0]))) return { value: rawValues[0] };
	if (!PER_FEATURE.has(key) || !spec)
		return { reason: `${key} differs and MapLibre Native iOS cannot vary it per feature` };
	const values: unknown[] = [];
	for (const v of rawValues) {
		if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
			const converted = legacyToExpression(v, spec);
			if (converted === undefined) return { reason: `${key} is a legacy function` };
			values.push(converted);
		} else values.push(v);
	}
	const shapes = values.map((v) => shapeOf(key, v, spec));
	for (const s of shapes) if ('reason' in s) return s;
	const curves = shapes.map((s) => ('curve' in s ? s.curve : undefined));
	const curved = curves.filter((c): c is ZoomCurve => c !== undefined);
	if (curved.length === 0) return { value: caseOf(conditions, values) };
	if (new Set(curved.map((c) => c.kind)).size > 1)
		return { reason: `${key} mixes interpolate and step zoom curves` };
	const first = curved[0];
	if (
		first.kind === 'interpolate' &&
		!curved.every((c) => equal(c.interpolation, first.interpolation))
	)
		return { reason: `${key}: the layers interpolate differently` };
	// MapLibre evaluates an expression of both zoom and feature data at whole zooms only and blends
	// between them, so a stop between two zooms (a fade) would draw differently.
	if (curved.some((c) => c.stops.some(([z]) => !isWhole(z))))
		return { reason: `${key} changes between whole zooms (a fade)` };
	const zooms = [...new Set(curved.flatMap((c) => c.stops.map(([z]) => z)))].sort((a, b) => a - b);
	const at = (z: number) =>
		caseOf(
			conditions,
			values.map((v, i) => (curves[i] ? curveAt(curves[i], z) : v))
		);
	if (first.kind === 'interpolate') {
		const out: unknown[] = ['interpolate', first.interpolation, ['zoom']];
		for (const z of zooms) out.push(z, at(z));
		return { value: out };
	}
	const out: unknown[] = ['step', ['zoom'], at(zooms[0] - 1)];
	for (const z of zooms) out.push(z, at(z));
	return { value: out };
}

/** A paint property as the layer draws it: its own value, else the spec's default. */
function paintValue(layer: AnyLayer, key: string): unknown {
	const paint = layer.paint ?? {};
	if (key in paint) return paint[key];
	return propertySpec(layer.type, 'paint', key)?.default;
}

// ── Runs ────────────────────────────────────────────────────────────────────────────────────────

/**
 * The layout, or the paint that MapLibre Native iOS cannot vary per feature, with the values that are
 * the spec's default left out and the keys sorted, so that two layers that draw alike compare equal.
 */
function normalised(layer: AnyLayer, part: 'layout' | 'paint'): Record<string, unknown> {
	const props = layer[part] ?? {};
	const out: Record<string, unknown> = {};
	for (const k of Object.keys(props).sort()) {
		if (part === 'paint' && PER_FEATURE.has(k)) continue;
		if (equal(props[k], propertySpec(layer.type, part, k)?.default)) continue;
		out[k] = props[k];
	}
	return out;
}

/** The first key in which the normalised layout or fixed paint of two layers differ. */
function differing(a: AnyLayer, b: AnyLayer, part: 'layout' | 'paint'): string | undefined {
	const x = normalised(a, part);
	const y = normalised(b, part);
	return [...new Set([...Object.keys(x), ...Object.keys(y)])]
		.sort()
		.find((k) => !equal(x[k], y[k]));
}

/**
 * Whether a fill sets `fill-outline-color`: a fixed property of the layer (it decides the outline's
 * depth sublayer and program in MapLibre), irrelevant when `fill-antialias` is false.
 */
function setsOutline(layer: AnyLayer): boolean {
	return (
		layer.type === 'fill' &&
		layer.paint?.['fill-antialias'] !== false &&
		layer.paint?.['fill-outline-color'] !== undefined
	);
}

function fixedPart(layer: AnyLayer): string {
	return JSON.stringify([
		setsOutline(layer),
		layer.type,
		layer.source,
		layer['source-layer'],
		normalised(layer, 'layout'),
		normalised(layer, 'paint'),
	]);
}

export interface MergedRun {
	id: string;
	members: string[];
}

/**
 * Why a layer stayed as it was: 'dashed' (a dash pattern cannot vary per feature), 'layout' or 'paint'
 * (a property that cannot vary per feature differs from a neighbour's; `key` names it), 'role' (the
 * source role or chart side differs), 'overlap' (it may draw the same features as a neighbour),
 * 'outline' (fill-outline-color set on one only), 'alone' (nothing to merge with), 'unmergeable' (a
 * layer that can never merge) and 'run' (a run of neighbours that could not be built).
 */
export type KeptApartKind =
	'dashed' | 'layout' | 'role' | 'overlap' | 'outline' | 'paint' | 'alone' | 'unmergeable' | 'run';

export interface KeptApart {
	id: string;
	/** The reason in words. */
	reason: string;
	kind: KeptApartKind;
	/** The layout or paint key that differs, for 'layout' and 'paint'. */
	key?: string;
}

/** Why a layer stayed apart, without the layer. */
type Why = Omit<KeptApart, 'id'>;

/** What a merge did, apart from the style. */
export interface MergeReport {
	/** The runs of two or more layers that became one layer each, under the first member's id. */
	runs: MergedRun[];
	/** The eligible layers that stayed as they were, with why. */
	keptApart: KeptApart[];
}

export interface MergeResult extends MergeReport {
	style: StyleSpecification;
}

/** Why `layer` cannot join `neighbour`, a layer next to it on the same source, tile layer and type. */
function reasonAgainst(
	layer: AnyLayer,
	neighbour: AnyLayer,
	key: (l: Layer) => string
): Why | undefined {
	const id = neighbour.id;
	const layout = differing(layer, neighbour, 'layout');
	if (layout !== undefined)
		return { kind: 'layout', key: layout, reason: `${layout} differs from ${id}` };
	const paint = differing(layer, neighbour, 'paint');
	if (paint === 'line-dasharray') return { kind: 'dashed', reason: 'dashed line' };
	if (key(layer) !== key(neighbour))
		return { kind: 'role', reason: `different source role or chart side from ${id}` };
	if (!provablyDisjoint(layer.filter, neighbour.filter))
		return { kind: 'overlap', reason: `may draw the same features as ${id}` };
	if (setsOutline(layer) !== setsOutline(neighbour)) {
		const [set, unset] = setsOutline(layer) ? [layer, neighbour] : [neighbour, layer];
		return {
			kind: 'outline',
			reason: `fill-outline-color is set on ${set.id} but not on ${unset.id}`,
		};
	}
	if (paint !== undefined)
		return {
			kind: 'paint',
			key: paint,
			reason: `${paint} differs and MapLibre Native iOS cannot vary it per feature`,
		};
	return undefined;
}

/** Why a layer can never join a run, whatever its neighbours are; `undefined` when it can. */
function unmergeable(l: AnyLayer): string | undefined {
	if (l.type !== 'line' && l.type !== 'fill') return 'not a line or fill layer';
	if (l['source-layer'] === undefined) return 'not on a tile layer';
	if (l.layout?.visibility === 'none') return 'hidden';
	if (SORT_KEY[l.type] in (l.layout ?? {})) return `has its own ${SORT_KEY[l.type]}`;
	return undefined;
}

/**
 * The style with each run of adjacent eligible line or fill layers merged into one layer with the first
 * layer's id; see the top of the file. `eligible` says which layers may merge (by id), `key` splits runs
 * by anything else that must not mix (the source role, whether it draws over the chart).
 */
export function mergeStyleLayers(
	style: StyleSpecification,
	eligible: (layerId: string) => boolean,
	key: (layer: Layer) => string = () => ''
): MergeResult {
	const all = style.layers as AnyLayer[];
	const canMerge = (l: AnyLayer | undefined): l is AnyLayer =>
		l !== undefined && eligible(l.id) && unmergeable(l) === undefined;
	const runs: AnyLayer[][] = [];
	const conflicts = new Map<string, string>();
	let run: AnyLayer[] = [];
	const flush = () => {
		if (run.length > 0) runs.push(run);
		run = [];
	};
	for (const layer of all) {
		if (!canMerge(layer)) {
			flush();
			runs.push([layer]);
			continue;
		}
		const first = run[0];
		if (first !== undefined) {
			const conflict = run.find((m) => !provablyDisjoint(m.filter, layer.filter));
			const fits = fixedPart(layer) === fixedPart(first) && key(layer) === key(first) && !conflict;
			if (!fits) {
				if (conflict) conflicts.set(layer.id, conflict.id);
				flush();
			}
		}
		run.push(layer);
	}
	flush();

	const keptApart: KeptApart[] = [];
	const keepApart = (layer: AnyLayer, why: Why) => keptApart.push({ id: layer.id, ...why });
	const sameTiles = (a: AnyLayer, b: AnyLayer | undefined): b is AnyLayer =>
		canMerge(b) &&
		b.type === a.type &&
		b.source === a.source &&
		b['source-layer'] === a['source-layer'];

	const layers: Layer[] = [];
	const merged: MergedRun[] = [];
	for (const r of runs) {
		if (r.length < 2) {
			layers.push(...r);
			const [layer] = r;
			if (!eligible(layer.id)) continue;
			const fixed = unmergeable(layer);
			if (fixed !== undefined) {
				keepApart(layer, { kind: 'unmergeable', reason: fixed });
				continue;
			}
			const i = all.indexOf(layer);
			const neighbours = [all[i - 1], all[i + 1]].filter((n) => sameTiles(layer, n)) as AnyLayer[];
			const against = neighbours
				.map((n) => reasonAgainst(layer, n, key))
				.find((x) => x !== undefined);
			const why: Why =
				neighbours.length === 0
					? { kind: 'alone', reason: 'nothing next to it to merge with' }
					: (against ??
						(conflicts.has(layer.id)
							? {
									kind: 'overlap',
									reason: `may draw the same features as ${conflicts.get(layer.id)}`,
								}
							: { kind: 'alone', reason: `cannot merge with ${neighbours[0].id}` }));
			keepApart(layer, why);
			continue;
		}
		const result = mergeRun(r);
		if ('layer' in result) {
			layers.push(result.layer);
			merged.push({ id: result.layer.id, members: r.map((l) => l.id) });
		} else {
			layers.push(...r);
			for (const l of r) keepApart(l, { kind: 'run', reason: result.reason });
		}
	}
	return { style: { ...style, layers }, runs: merged, keptApart };
}

function mergeRun(members: AnyLayer[]): { layer: Layer } | { reason: string } {
	const type = members[0].type;
	const min = Math.min(...members.map((m) => m.minzoom ?? 0));
	const max = Math.max(...members.map((m) => m.maxzoom ?? 24));
	for (const m of members) {
		for (const z of [m.minzoom, m.maxzoom]) {
			// A zoom in a filter is read at whole zooms (the tile's zoom).
			if (z !== undefined && z !== min && z !== max && !Number.isInteger(z))
				return { reason: `${m.id} starts or ends at a fractional zoom (${z})` };
		}
	}
	// The members' own conditions, zoom clauses included, for the merged filter; without them for the
	// `case` expressions, where the members stay disjoint since only other clauses proved that.
	const conditions = members.map((m) => expressionFilter(m.filter));
	const caseConditions = conditions.map(withoutZoom);
	const filters = members.map((m, i) => {
		const clauses: unknown[] = [];
		if (conditions[i] !== true) clauses.push(conditions[i]);
		if ((m.minzoom ?? 0) > min) clauses.push(['>=', ['zoom'], m.minzoom]);
		if ((m.maxzoom ?? 24) < max) clauses.push(['<', ['zoom'], m.maxzoom]);
		return clauses.length === 0 ? true : clauses.length === 1 ? clauses[0] : ['all', ...clauses];
	});
	const paint: Record<string, unknown> = {};
	for (const k of new Set(members.flatMap((m) => Object.keys(m.paint ?? {})))) {
		// Whether it is set is the same in all members; with fill-antialias false it is not drawn at all.
		if (k === 'fill-outline-color' && !setsOutline(members[0])) continue;
		const r = mergeProperty(
			caseConditions,
			k,
			propertySpec(type, 'paint', k),
			members.map((m) => paintValue(m, k))
		);
		if ('reason' in r) return r;
		if (r.value !== undefined) paint[k] = r.value;
	}
	const layout: Record<string, unknown> = { ...(members[0].layout ?? {}) };
	const sortKey: unknown[] = ['case'];
	caseConditions.slice(0, -1).forEach((c, i) => sortKey.push(c, i));
	sortKey.push(members.length - 1);
	layout[SORT_KEY[type]] = sortKey;
	const layer: AnyLayer = {
		...members[0],
		filter: ['any', ...filters],
		layout,
		paint,
		metadata: {
			...(members[0].metadata as object | undefined),
			'seavektra:mergedFrom': members.map((m) => m.id),
		},
	} as AnyLayer;
	if (min > 0) layer.minzoom = min;
	else delete layer.minzoom;
	if (max < 24) layer.maxzoom = max;
	else delete layer.maxzoom;
	return { layer: layer as Layer };
}
