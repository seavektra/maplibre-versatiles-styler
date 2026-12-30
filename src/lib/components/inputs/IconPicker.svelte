<script lang="ts">
	import { iconLabel, iconSections, useIconPickerState } from '../state/icon_picker.svelte';
	import IconThumbnail from './IconThumbnail.svelte';
	import { placeBesidePane, portalToMap, type PopoverPosition } from './popover';

	let {
		title,
		value,
		anchor,
		onpick,
		onclose,
	}: {
		/** What the icon is for, e.g. "Icon". */
		title: string;
		/** The image picked now. */
		value: string;
		/** The button that opened the picker. */
		anchor: HTMLElement;
		onpick: (name: string) => void;
		onclose: () => void;
	} = $props();

	const icons = useIconPickerState();
	let search = $state('');
	let sections = $derived(iconSections(icons?.config.list ?? [], search));
	let position = $state<PopoverPosition>({
		left: 0,
		top: 0,
		maxHeight: 520,
		pointer: 0,
		beside: true,
	});
</script>

<div class="maplibregl-versatiles-styler icon-picker-layer" {@attach portalToMap(anchor)}>
	{#if position.beside}
		<span
			class="popover-arrow"
			style:left="{position.left - 6}px"
			style:top="{position.top + position.pointer - 6}px"
		></span>
	{/if}
	<div
		class="icon-picker"
		role="dialog"
		aria-label="{title}: pick an icon"
		style:left="{position.left}px"
		style:top="{position.top}px"
		style:max-height="{position.maxHeight}px"
		{@attach placeBesidePane({
			anchor,
			onplace: (next) => (position = next),
			onclose,
			onready: (popup) => popup.querySelector<HTMLInputElement>('input')?.focus(),
		})}
	>
		<input
			class="icon-search"
			type="search"
			placeholder="Search icons"
			aria-label="Search icons"
			autocomplete="off"
			spellcheck="false"
			bind:value={search}
		/>
		<div class="icon-sections">
			{#each sections as section (section.source)}
				<h5>{section.title}</h5>
				<div class="icon-grid">
					{#each section.icons as icon (icon.name)}
						<button
							type="button"
							class="icon-tile"
							title={icon.name}
							aria-label={icon.name}
							aria-pressed={icon.name === value}
							onclick={() => onpick(icon.name)}
						>
							<IconThumbnail name={icon.name} />
							<span class="icon-name">{iconLabel(icon.name)}</span>
						</button>
					{/each}
				</div>
			{:else}
				<p class="icon-none">No icon matches.</p>
			{/each}
		</div>
	</div>
</div>
