/**
 * Finds the feature fields a style layer reads, so that a tile layer's fields can be traced to the
 * style layers that use them.
 *
 * A field is read by `["get", f]`, `["has", f]` and `["!has", f]` with a literal string `f` and no
 * object argument, and by legacy filters: the comparisons `==`, `!=`, `<`, `<=`, `>` and `>=` with a
 * string field first, `["in", f, …]`, `["!in", f, …]`, `["has", f]` and `["!has", f]`, nested in
 * `all`, `any` and `none`. A legacy comparison has a bare string as its first operand; in an
 * expression that operand is an array (`["==", ["get", "kind"], "primary"]`). `$type`, `$id` and
 * `["geometry-type"]` are not fields. The contents of `["literal", …]` and the labels of a `match`
 * are values, not expressions, and are not read.
 */

import type { FilterSpecification, StyleSpecification } from 'maplibre-gl';

type Layer = StyleSpecification['layers'][number];
type AnyLayer = Layer & {
	filter?: unknown;
	layout?: Record<string, unknown>;
	paint?: Record<string, unknown>;
};

const LEGACY_COMPARISONS = new Set(['==', '!=', '<', '<=', '>', '>=']);

/** The sorted, distinct fields read by a layer's filter, paint and layout values. */
export function fieldsRead(layer: Layer): string[] {
	const { filter, layout, paint } = layer as AnyLayer;
	const fields = new Set<string>();
	collect(filter, fields);
	for (const value of Object.values(layout ?? {})) collect(value, fields);
	for (const value of Object.values(paint ?? {})) collect(value, fields);
	return [...fields].sort();
}

/** The sorted, distinct fields read by a filter alone, such as a group filter. */
export function filterFields(filter: FilterSpecification | null | undefined): string[] {
	const fields = new Set<string>();
	collect(filter, fields);
	return [...fields].sort();
}

function isField(name: unknown): name is string {
	return typeof name === 'string' && !name.startsWith('$');
}

function collect(node: unknown, fields: Set<string>): void {
	if (!Array.isArray(node) || node.length === 0) return;
	const [op, first] = node;
	if (op === 'literal') return;

	if (op === 'get' || op === 'has' || op === '!has') {
		if (typeof first === 'string') {
			// With an object argument the field is read from that object, not from the feature.
			if (node.length === 2 && isField(first)) fields.add(first);
			for (const child of node.slice(2)) collect(child, fields);
			return;
		}
	} else if (typeof first === 'string') {
		// A bare string first operand makes these legacy filters; their other operands are values.
		const legacyIn =
			(op === 'in' || op === '!in') && !(node.length === 3 && Array.isArray(node[2]));
		if (legacyIn || LEGACY_COMPARISONS.has(op)) {
			if (legacyIn || node.length === 3) {
				if (isField(first)) fields.add(first);
				return;
			}
		}
	}

	if (op === 'match') {
		// ["match", input, label, output, …, fallback]: labels are literals.
		collect(node[1], fields);
		for (let i = 3; i < node.length - 1; i += 2) collect(node[i], fields);
		collect(node[node.length - 1], fields);
		return;
	}

	for (const child of node.slice(1)) collect(child, fields);
}
