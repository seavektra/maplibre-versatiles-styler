<script lang="ts">
	import type { LayerGroupMap, ResolvedLayerGroups } from '@versatiles/style';
	import {
		dashMode,
		dashOfMode,
		formatDashPattern,
		layerModified,
		layerNodes,
		layerValue,
		lineStyle,
		parseDashPattern,
		resetLayer,
		sameDash,
		setLayerValue,
		type DashMode,
		type LayerNode,
	} from '../../options/layers';
	import InputCheckbox from '../inputs/InputCheckbox.svelte';
	import InputNumber from '../inputs/InputNumber.svelte';
	import InputSegmented from '../inputs/InputSegmented.svelte';
	import InputText from '../inputs/InputText.svelte';
	import InputVisibility from '../inputs/InputVisibility.svelte';
	import LayerStyleFields, { DASH_MODES } from './LayerStyleFields.svelte';
	import {
		groupLayerSummaries,
		layerIdsOfGroup,
		type LayerZooms,
		type ZoomSpan,
	} from '../../style/zooms';
	import type { StyleSpecification } from 'maplibre-gl';
	import type { RoleWarning } from '../../style/roles';
	import type { MergeReport } from '../../style/merge_layers';
	import { groupRowSummaries, mergeIndex, mergeOfGroup } from '../../style/merge_report';
	import {
		resolveGroupStyle,
		resolveLayerStyle,
		type LayerStyle,
		type LayerStyles,
		type ResolvedStyle,
	} from '../../style/layer_styles';
	import { groupWarnings, type RoleStatus } from '../../style/role_status';
	import { offlineLayerId } from '../../style/online';
	import { belowChartAnchor, DEFAULT_OVER_CHART } from '../../style/chart_anchor';
	import {
		DEFAULT_LABEL_FONT,
		DEFAULT_LABEL_SIZE,
		DEFAULT_NEW_LAYER_PAINT,
		type NewStyleLayer,
	} from '../../style/layer_mapping';
	import {
		LABEL_FONTS,
		type LabelFont,
		parseLayerPaint,
		type LayerPaint,
		type NewLayerStyle,
	} from '../../style/basemap';

	let {
		layers = $bindable(),
		defaults,
		layerGroups,
		styles = $bindable(),
		zoomDefaults = {},
		tileZooms = {},
		styleLayers,
		themeLayers,
		rolesShown = false,
		roleState,
		styleWarnings = [],
		mergeReport,
		unmergedLayers,
		overChart = $bindable(),
		labels,
		newLayers = [],
		layerPaint = $bindable(),
		disabled = false,
	}: {
		layers: ResolvedLayerGroups;
		defaults: ResolvedLayerGroups;
		/** `osm.layerGroups` / `satellite.layerGroups`: which groups exist. */
		layerGroups: LayerGroupMap;
		/** The styles set for groups, by path; left out, the groups have no style fields. */
		styles?: LayerStyles;
		/** The zoom range each group has in the style as built, by path. */
		zoomDefaults?: LayerZooms;
		/** The zooms each tile layer is in the tiles at, by its name. */
		tileZooms?: Record<string, ZoomSpan>;
		/** The layers of the style on the map, for what each group's ⓘ lists. */
		styleLayers?: StyleSpecification['layers'];
		/**
		 * The layers of the style as built, before the styles set here and the switch to online tiles: the
		 * values the fields show where nothing is set. Left out, the layers on the map stand in.
		 */
		themeLayers?: StyleSpecification['layers'];
		/** Whether the groups show their source role: only while the map draws online tiles above. */
		rolesShown?: boolean;
		/** What the source roles of the style on the map come to: each layer's role, the warnings. */
		roleState?: RoleStatus;
		/** The warnings of the styles set here (the fades not applied), with or without online tiles. */
		styleWarnings?: RoleWarning[];
		/** What the merge of layers did to the style on the map; left out while no layer is set to merge. */
		mergeReport?: MergeReport;
		/**
		 * The layers before the merge: a group's ⓘ and its layer rows list these, as the style on the map
		 * has no layer for a style layer merged into another.
		 */
		unmergedLayers?: StyleSpecification['layers'];
		/** The groups drawn over the chart; left out, the groups have no Over chart checkbox. */
		overChart?: string[];
		/** Names of groups by path, over the styler's own: a basemap's layer mapping sets them. */
		labels?: Record<string, string>;
		/** The style layers a basemap's layer mapping adds: their layer form edits their paint. */
		newLayers?: NewStyleLayer[];
		/** The paint of those layers, by id; left out, there is nothing to edit. */
		layerPaint?: LayerPaint;
		disabled?: boolean;
	} = $props();

	/** Whether `path` is the group `id` or one under it. */
	const under = (path: string, id: string) => path === id || path.startsWith(id + '.');

	/**
	 * Back to the style's own zooms, Auto and the default over-chart groups, for a group, those under it
	 * and their style layers.
	 */
	function resetGroupSettings(id: string) {
		if (styles) {
			for (const path of Object.keys(styles.groups))
				if (under(path, id)) delete styles.groups[path];
			for (const layerId of layerIdsOfGroup(layerGroups, id)) delete styles.layers[layerId];
		}
		if (layerPaint) for (const layer of newLayersOf(id)) delete layerPaint[layer.id];
		if (overChart)
			overChart = [
				...overChart.filter((path) => !under(path, id)),
				...DEFAULT_OVER_CHART.filter((path) => under(path, id)),
			];
	}

	/** Whether a group, one under it or one of their style layers has a style or paint of its own set. */
	function groupSettingsModified(id: string): boolean {
		const set = (style: object | undefined) =>
			style !== undefined && Object.keys(style).some((key) => rolesShown || key !== 'role');
		if (styles && Object.entries(styles.groups).some(([path, g]) => under(path, id) && set(g))) {
			return true;
		}
		const ids = layerIdsOfGroup(layerGroups, id);
		if (styles && ids.some((layerId) => set(styles?.layers[layerId]))) return true;
		return layerPaint !== undefined && ids.some((layerId) => layerPaint?.[layerId] !== undefined);
	}

	let nodes = $derived(layerNodes(layerGroups, defaults, labels));

	/** The new style layers of the group at `id` and the groups under it. */
	function newLayersOf(id: string): NewStyleLayer[] {
		const ids = new Set(layerIdsOfGroup(layerGroups, id));
		return newLayers.filter((layer) => ids.has(layer.id));
	}

	/** What a new layer is drawn with where its paint sets nothing: its type's default. */
	function defaultPaint(layer: NewStyleLayer): Required<Omit<NewLayerStyle, 'dash'>> {
		const paint = DEFAULT_NEW_LAYER_PAINT[layer.type];
		const prefix = layer.type === 'symbol' ? 'text' : layer.type;
		const font = Object.entries(LABEL_FONTS).find(([, name]) => name === DEFAULT_LABEL_FONT);
		return {
			color: paint[`${prefix}-color`] as string,
			opacity: (paint[`${prefix}-opacity`] as number | undefined) ?? 1,
			width: (paint['line-width'] as number | undefined) ?? 1,
			radius: (paint['circle-radius'] as number | undefined) ?? 3,
			font: (font?.[0] ?? 'regular') as LabelFont,
			size: DEFAULT_LABEL_SIZE,
			haloColor: (paint['text-halo-color'] as string | undefined) ?? '#ffffff',
			haloWidth: (paint['text-halo-width'] as number | undefined) ?? 0,
		};
	}

	/** Sets one field of a new layer's paint; `undefined` takes it back to the default. */
	function setPaint<K extends keyof NewLayerStyle>(
		id: string,
		field: K,
		value: NewLayerStyle[K] | undefined
	) {
		if (!layerPaint) return;
		const style = { ...layerPaint[id] };
		if (value === undefined) delete style[field];
		else style[field] = value;
		// Read back as stored paint is: a width or radius not below 0, an opacity within 0–1.
		const sound = parseLayerPaint({ [id]: style })[id];
		if (sound === undefined) delete layerPaint[id];
		else layerPaint[id] = sound;
	}

	/** Groups and style layers by their expander: a group by its path, a layer by `layer:` and its ID. */
	let expanded = $state<Record<string, boolean>>({});

	const NOTHING_INHERITED: ResolvedStyle<LayerStyle> = { style: {}, origin: {} };

	/** What a group gets where it sets nothing: its parents' styles. */
	function inheritedOfGroup(id: string): ResolvedStyle<LayerStyle> {
		const parent = id.split('.').slice(0, -1).join('.');
		return styles && parent !== '' ? resolveGroupStyle(styles, parent) : NOTHING_INHERITED;
	}

	/** What a style layer gets where it sets nothing: the styles of the groups that hold it. */
	function inheritedOfLayer(layerId: string): ResolvedStyle<LayerStyle> {
		return styles
			? resolveLayerStyle({ groups: styles.groups, layers: {} }, layerGroups, layerId)
			: NOTHING_INHERITED;
	}

	/** The names of a group path as the menu shows them: `roads.streets` is "Roads › Streets". */
	function originLabel(path: string): string {
		const names: string[] = [];
		let list = nodes;
		for (const key of path.split('.')) {
			const node = list.find((candidate) => candidate.key === key);
			names.push(node?.label ?? key);
			list = node?.children ?? [];
		}
		return names.join(' › ');
	}

	/** Stores what a group sets, written through `styles` so that the change is saved; nothing removes it. */
	function setGroupStyle(id: string, style: LayerStyle) {
		if (!styles) return;
		if (Object.keys(style).length === 0) delete styles.groups[id];
		else styles.groups[id] = style;
	}

	function setLayerStyle(layerId: string, style: LayerStyle) {
		if (!styles) return;
		if (Object.keys(style).length === 0) delete styles.layers[layerId];
		else styles.layers[layerId] = style;
	}

	/** Hides a style layer, or shows it again, which removes the setting. */
	function setHidden(layerId: string, hidden: boolean) {
		const style: LayerStyle = { ...styles?.layers[layerId] };
		if (hidden) style.hidden = true;
		else delete style.hidden;
		setLayerStyle(layerId, style);
	}

	const hasLayer = (byId: object, id: string) => Object.prototype.hasOwnProperty.call(byId, id);

	/** Each style layer of the map by its ID; for a layer split into copies, the offline one. */
	let layersById = $derived.by(() => {
		const byId: Record<string, StyleSpecification['layers'][number]> = {};
		for (const layer of (mergeReport && unmergedLayers) || styleLayers || []) {
			const id = offlineLayerId(layer.id);
			if (layer.id === id || !hasLayer(byId, id)) byId[id] = layer;
		}
		return byId;
	});

	/** Each layer of the style as built by its ID, for the values its form shows where nothing is set. */
	let themeById = $derived.by(() => {
		if (!themeLayers) return layersById;
		const byId: Record<string, StyleSpecification['layers'][number]> = {};
		for (const layer of themeLayers) byId[layer.id] = layer;
		return byId;
	});

	/** Whether a style layer has a style of its own, or, for one a basemap adds, paint of its own. */
	const layerSet = (layerId: string) =>
		styles?.layers[layerId] !== undefined || layerPaint?.[layerId] !== undefined;

	/** The run each merged style layer is in, and why each eligible layer that is not merged is not. */
	let mergeIdx = $derived(mergeIndex(mergeReport));

	/** What the merge did to a group's style layers, worked out once per group. */
	let mergeByGroup = $derived.by(() => {
		const index = mergeIdx;
		const groups = layerGroups;
		// A cache of this derived value, rebuilt with it: nothing reads it reactively.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity
		const cache = new Map<string, ReturnType<typeof mergeOfGroup>>();
		return (id: string) => {
			let result = cache.get(id);
			if (!result) {
				result = mergeOfGroup(index, layerIdsOfGroup(groups, id));
				cache.set(id, result);
			}
			return result;
		};
	});

	/**
	 * The style layers of a leaf group, from the group map rather than the style alone: a hidden layer
	 * keeps its row. A layer the theme does not draw, and has no style of its own, is left out.
	 */
	function styleLayerIds(id: string): string[] {
		return layerIdsOfGroup(layerGroups, id).filter(
			(layerId) =>
				!styleLayers || hasLayer(layersById, layerId) || styles?.layers[layerId] !== undefined
		);
	}
</script>

<!--
	What a group sets for its layers (zooms, zoom ramp, fades, source), whether it is drawn over the
	chart, and the warnings of its layers.
-->
{#snippet groupFields(id: string)}
	{#if styles}
		<LayerStyleFields
			kind="group"
			bind:style={() => styles?.groups[id] ?? {}, (style) => setGroupStyle(id, style)}
			inherited={inheritedOfGroup(id)}
			{originLabel}
			themeZooms={zoomDefaults[id]}
			{rolesShown}
			{disabled}
		/>
	{/if}
	{#if overChart && (overChart.includes(id) || (styleLayers && belowChartAnchor(styleLayers, layerGroups, id)))}
		<InputCheckbox
			label="Over chart"
			hint="Draw this group over the nautical chart rather than under it. The exported style marks where the chart goes; the preview draws no chart."
			{disabled}
			bind:value={
				() => overChart?.includes(id) ?? false,
				(on) => {
					if (!overChart) return;
					overChart = on ? [...overChart, id] : overChart.filter((path) => path !== id);
				}
			}
			defaultValue={DEFAULT_OVER_CHART.includes(id)}
		/>
	{/if}
	{@const merged = mergeReport ? mergeByGroup(id) : undefined}
	{#if merged && merged.layers > 0}
		<div class="entry">
			<p class="merge-summary">
				Draws <strong>{merged.layers}</strong> style layers as
				<strong>{merged.drawn}</strong>.{merged.kept > 0
					? ` ${merged.kept} kept apart, see ⓘ.`
					: ''}
			</p>
		</div>
		{#each merged.notes as [note, ids] (note)}
			<div class="entry">
				<p class="warning" role="note">ⓘ Kept apart, {note}: {ids.join(', ')}</p>
			</div>
		{/each}
	{/if}
	{@const warnings = [...(rolesShown && roleState ? roleState.warnings : []), ...styleWarnings]}
	{#if warnings.length > 0}
		{#each groupWarnings(warnings, id) as warning (warning.message)}
			<div class="entry">
				<p class="warning" role="note">⚠ {warning.message}: {warning.layerIds.join(', ')}</p>
			</div>
		{/each}
	{/if}
{/snippet}

<!-- What a border or a path has beyond its opacity: its dash and its width. -->
{#snippet line(node: LayerNode)}
	{@const style = lineStyle(layers, node)}
	{@const usual = lineStyle(defaults, node)}
	{#if style && usual}
		<InputSegmented
			label="Line"
			hint="━━ solid, ╍╍ the style's own dash pattern for this line, ✎ a pattern of your own."
			{disabled}
			options={DASH_MODES}
			bind:value={
				() => dashMode(style.dashed),
				(mode) => (style.dashed = dashOfMode(mode as DashMode, usual.dashed))
			}
			defaultValue={dashMode(usual.dashed)}
			modified={!sameDash(style.dashed, usual.dashed)}
		/>
		{#if Array.isArray(style.dashed)}
			<InputText
				label="Pattern"
				hint="Lengths of dashes and gaps in turn, in multiples of the line width: 3 1 is a long dash and a short gap."
				{disabled}
				placeholder="e.g. 3 1"
				bind:value={
					() => formatDashPattern(style.dashed as number[]),
					(text) => {
						const pattern = text === undefined ? undefined : parseDashPattern(text);
						if (pattern) style.dashed = pattern;
					}
				}
				defaultValue={Array.isArray(usual.dashed) ? formatDashPattern(usual.dashed) : undefined}
				modified={Array.isArray(usual.dashed) && !sameDash(style.dashed, usual.dashed)}
			/>
		{/if}
		<InputNumber
			label="Width"
			hint="Multiplies the line's width at every zoom. 1× is as the style draws it."
			{disabled}
			bind:value={
				() => style.width,
				(width) => {
					if (width !== undefined) style.width = width;
				}
			}
			defaultValue={usual.width}
			min={0.25}
			max={4}
			step={0.05}
			logarithmic
			unit="×"
		/>
	{/if}
{/snippet}

<!--
	A leaf group's style layers: each with an eye to hide it, and behind its expander its own form, which
	for a layer the basemap adds also edits its paint.
-->
{#snippet styleLayerRows(id: string)}
	{@const ids = styles ? styleLayerIds(id) : []}
	{#if styles && ids.length > 0}
		<p class="style-layers-caption">Style layers</p>
		{#each ids as layerId (layerId)}
			{@const key = `layer:${layerId}`}
			{@const own = styles.layers[layerId]}
			{@const group = inheritedOfLayer(layerId)}
			{@const newLayer = layerPaint ? newLayers.find((layer) => layer.id === layerId) : undefined}
			<InputVisibility
				label={layerId}
				name={layerId}
				{disabled}
				slider={false}
				containerClass="visibility-container style-layer"
				value={!own?.hidden}
				modified={own !== undefined ||
					(newLayer !== undefined && layerPaint?.[layerId] !== undefined)}
				onchange={(value) => setHidden(layerId, value === false)}
				onReset={() => {
					if (styles) delete styles.layers[layerId];
					if (newLayer && layerPaint) delete layerPaint[layerId];
				}}
				expanded={expanded[key] ?? false}
				onToggle={() => (expanded[key] = !(expanded[key] ?? false))}
			/>
			{#if expanded[key]}
				<div class="nested">
					<LayerStyleFields
						kind="layer"
						bind:style={
							() => styles?.layers[layerId] ?? {}, (style) => setLayerStyle(layerId, style)
						}
						inherited={inheritedOfLayer(layerId)}
						{originLabel}
						themeLayer={hasLayer(themeById, layerId) ? themeById[layerId] : undefined}
						{newLayer}
						paint={layerPaint?.[layerId] ?? {}}
						paintDefaults={newLayer ? defaultPaint(newLayer) : undefined}
						setPaint={(field, value) => setPaint(layerId, field, value)}
						{rolesShown}
						{disabled}
					/>
					{#if own?.merge === false && group.style.merge === true}
						{@const siblingsMerge = ids.some(
							(other) => other !== layerId && mergeIdx.runOf.has(other)
						)}
						<div class="entry">
							<p class="merge-summary">
								Drawn on its own.{siblingsMerge
									? ` The other ${originLabel(id).split(' › ').pop()} layers still merge`
									: ''} (Merge layers from {group.origin.merge?.from === 'group'
									? originLabel(group.origin.merge.path)
									: 'its group'}).
							</p>
						</div>
					{/if}
				</div>
			{/if}
		{/each}
	{/if}
{/snippet}

<!-- What a group holds: each of its map layers, what it draws, its zooms and its fade. -->
{#snippet groupInfo(id: string)}
	<!--
		With a merge, a layer merged into another keeps its row (with the -online and -fallback copies the
		run has), next to the rows of the layers that were not merged.
	-->
	{@const summaries = styleLayers
		? mergeReport && unmergedLayers
			? groupRowSummaries(
					styleLayers,
					unmergedLayers,
					new Set(layerIdsOfGroup(layerGroups, id)),
					mergeIdx
				)
			: groupLayerSummaries({ layers: styleLayers }, layerGroups, id, offlineLayerId)
		: []}
	{@const merged = mergeReport ? mergeByGroup(id) : undefined}
	{@const mergeOrigin = styles ? resolveGroupStyle(styles, id) : undefined}
	{@const into = merged && merged.layers > 0 ? mergeIdx : undefined}
	{@const sources = rolesShown ? roleState?.roles : undefined}
	{@const all = layerPaint ? newLayersOf(id) : []}
	{#if summaries.length === 0 && all.length === 0}
		<span>No layers of this group are in the style.</span>
	{:else if summaries.length === 0}
		<span>No layers of this group are drawn.</span>
	{:else}
		{#if merged && into}
			<p class="group-info-caption">
				Merge layers is on{mergeOrigin?.style.merge && mergeOrigin.origin.merge?.from === 'group'
					? ` (from ${originLabel(mergeOrigin.origin.merge.path)})`
					: ' for some layers'}: <strong>{merged.layers}</strong> style layers are drawn as
				<strong>{merged.drawn}</strong> map layers.
			</p>
		{/if}
		<table class="group-info">
			<thead
				><tr
					><th>Style layer</th><th>Tile layer: kinds</th><th>Zoom</th><th>Fade</th><th>Tiles</th
					>{#if into}<th>Merged into</th>{/if}{#if sources}<th>Source</th>{/if}<th
						title="Has a style or paint of its own">Set</th
					></tr
				></thead
			>
			<tbody>
				{#each summaries as layer (layer.id)}
					{@const tiles = layer.sourceLayer ? tileZooms[layer.sourceLayer] : undefined}
					<tr>
						<td>{layer.id}</td>
						<td>{layer.sourceLayer ?? ''}{layer.kinds ? `: ${layer.kinds.join(', ')}` : ''}</td>
						<td>{layer.min ?? 0}–{layer.max ?? '∞'}</td>
						<td>{layer.fade ? `${layer.fade[0]}→${layer.fade[1]}` : '—'}</td>
						<td>{tiles ? `${tiles.min}–${tiles.max}` : '—'}</td>
						{#if into}
							{@const offline = offlineLayerId(layer.id)}
							{@const run = into.runOf.get(offline)}
							{@const apart = into.apart.get(offline)}
							<td class={apart !== undefined ? 'kept-apart' : 'merged-into'}
								>{run
									? run.id === offline
										? 'first of its run'
										: run.id + layer.id.slice(offline.length)
									: apart !== undefined
										? `kept apart: ${apart.reason}`
										: ''}</td
							>
						{/if}
						{#if sources}
							<!-- A layer merged into a run is drawn from the run's source. -->
							<td
								>{sources[
									into?.runOf.get(offlineLayerId(layer.id))?.id ?? offlineLayerId(layer.id)
								] ?? '—'}</td
							>
						{/if}
						<td>{layerSet(offlineLayerId(layer.id)) ? '●' : ''}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
{/snippet}

{#snippet tree(list: LayerNode[])}
	{#each list as node (node.key)}
		{@const id = node.path.join('.')}
		{@const hasChildren = node.children.length > 0}
		{@const expandable = hasChildren || node.line || styles !== undefined}
		{#snippet info()}{@render groupInfo(id)}{/snippet}
		<InputVisibility
			label={node.label}
			hint={styleLayers ? info : undefined}
			name={id}
			{disabled}
			value={layerValue(layers, node)}
			modified={layerModified(layers, defaults, node) || groupSettingsModified(id)}
			onchange={(value) => setLayerValue(layers, node, value)}
			onReset={() => {
				resetLayer(layers, defaults, node);
				resetGroupSettings(id);
			}}
			expanded={expanded[id] ?? false}
			onToggle={expandable ? () => (expanded[id] = !(expanded[id] ?? false)) : undefined}
		/>
		{#if expandable && expanded[id]}
			<div class="nested group-body">
				{@render groupFields(id)}
				{#if hasChildren}
					{@render tree(node.children)}
				{:else}
					{#if node.line}{@render line(node)}{/if}
					{@render styleLayerRows(id)}
				{/if}
			</div>
		{/if}
	{/each}
{/snippet}

{@render tree(nodes)}
