/**
 * What a merge of layers did, read for the Layers panel and the inspector: which run a style layer is
 * in, why a layer stayed apart, and how a group's layers add up.
 */

import type { StyleSpecification } from 'maplibre-gl';
import { offlineLayerId } from './online';
import type { KeptApart, MergedRun, MergeReport } from './merge_layers';
import { summarizeLayer, type LayerSummary } from './zooms';

type StyleLayer = StyleSpecification['layers'][number];

export interface MergeIndex {
	/** The run each merged style layer is in. */
	runOf: Map<string, MergedRun>;
	/** Why each eligible style layer that is not merged stayed as it was. */
	apart: Map<string, KeptApart>;
}

export function mergeIndex(report: MergeReport | undefined): MergeIndex {
	const runOf = new Map<string, MergedRun>();
	for (const run of report?.runs ?? []) for (const member of run.members) runOf.set(member, run);
	const apart = new Map((report?.keptApart ?? []).map((k) => [k.id, k]));
	return { runOf, apart };
}

/**
 * The map layer that draws a style layer: the one of its run when it is merged into one, else its own.
 * The suffix of an online or fallback copy is kept.
 */
export function mapLayerId(index: MergeIndex, id: string): string {
	const offline = offlineLayerId(id);
	const run = index.runOf.get(offline);
	return run ? run.id + id.slice(offline.length) : id;
}

/**
 * The kept-apart reason a person can change, as the line a group shows for it; `undefined` for a
 * layer that stays as it was for another reason.
 */
export function changeableNote(kept: KeptApart): string | undefined {
	switch (kept.kind) {
		case 'dashed':
			return "dashed line (a dash pattern can't change per feature on iOS)";
		case 'layout':
		case 'paint':
			return `${kept.key} differs`;
		case 'role':
			return 'source role or chart side differs';
		default:
			return undefined;
	}
}

export interface MergeOfGroup {
	/** How many of the group's style layers the merge looked at. */
	layers: number;
	/** How many map layers they come to. */
	drawn: number;
	/** How many of them were kept apart. */
	kept: number;
	/** The changeable reasons, each with the layers it keeps apart. */
	notes: [string, string[]][];
	/** Whether a layer of the group is merged into a run. */
	merging: boolean;
}

/** What the merge did to some style layers (a group's), each counted once. */
export function mergeOfGroup(index: MergeIndex, layerIds: Iterable<string>): MergeOfGroup {
	const runs = new Set<MergedRun>();
	const kept: string[] = [];
	const notes = new Map<string, string[]>();
	let layers = 0;
	for (const layerId of new Set(layerIds)) {
		const run = index.runOf.get(layerId);
		const apart = index.apart.get(layerId);
		if (run) {
			layers++;
			runs.add(run);
		} else if (apart !== undefined) {
			layers++;
			kept.push(layerId);
			const note = changeableNote(apart);
			if (note) notes.set(note, [...(notes.get(note) ?? []), layerId]);
		}
	}
	return {
		layers,
		drawn: runs.size + kept.length,
		kept: kept.length,
		notes: [...notes],
		merging: runs.size > 0,
	};
}

/**
 * The rows of a group's ⓘ: the same as without a merge, one per map layer of the group, plus one per
 * style layer merged into a run, in the run's place. A merged layer is listed under its own id (with
 * the suffix of the run's copy) and its own zooms, narrowed to the zooms of that copy, which an online
 * split may have cut short. `mapLayers` is the style on the map, `unmerged` the layers before the
 * merge, `ids` the group's style layers.
 */
export function groupRowSummaries(
	mapLayers: readonly StyleLayer[],
	unmerged: readonly StyleLayer[],
	ids: ReadonlySet<string>,
	index: MergeIndex
): LayerSummary[] {
	const byId = new Map(unmerged.map((layer) => [layer.id, layer]));
	const rows: LayerSummary[] = [];
	for (const copy of mapLayers) {
		const offline = offlineLayerId(copy.id);
		const run = index.runOf.get(offline);
		if (!run) {
			if (ids.has(offline)) rows.push(summarizeLayer(copy));
			continue;
		}
		const suffix = copy.id.slice(offline.length);
		const copySummary = summarizeLayer(copy);
		for (const memberId of run.members) {
			const member = byId.get(memberId);
			if (!member || !ids.has(memberId)) continue;
			const own = summarizeLayer(member);
			const row: LayerSummary = { ...own, id: memberId + suffix };
			const min = Math.max(own.min ?? 0, copySummary.min ?? 0);
			const max = Math.min(own.max ?? Infinity, copySummary.max ?? Infinity);
			if (min > 0) row.min = min;
			else delete row.min;
			if (max < Infinity) row.max = max;
			else delete row.max;
			rows.push(row);
		}
	}
	return rows;
}
