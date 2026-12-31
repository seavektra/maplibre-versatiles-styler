<script lang="ts">
	import { iconLabel } from '../state/icon_picker.svelte';
	import IconPicker from './IconPicker.svelte';
	import IconThumbnail from './IconThumbnail.svelte';
	import InputRow from './InputRow.svelte';

	let {
		label,
		name,
		note,
		disabled = false,
		value,
		modified,
		onpick,
		onReset,
	}: {
		label: string;
		/** The tooltip of the label, e.g. every kind that uses the icon. */
		name?: string;
		note?: string;
		disabled?: boolean;
		/** The image the layer draws. */
		value: string;
		modified: boolean;
		onpick: (name: string) => void;
		onReset: () => void;
	} = $props();

	let open = $state(false);
	let button = $state<HTMLButtonElement>();

	function close() {
		open = false;
		button?.focus();
	}
</script>

<InputRow
	{label}
	{name}
	{note}
	{disabled}
	containerClass="icon-container"
	isModified={modified}
	{onReset}
>
	{#snippet children(uid)}
		<button
			id={uid}
			type="button"
			class="icon-value"
			title={value}
			{disabled}
			aria-label="{label}: {value}"
			aria-haspopup="dialog"
			aria-expanded={open}
			bind:this={button}
			onclick={() => (open = !open)}
		>
			<IconThumbnail name={value} />
			<span class="icon-name">{iconLabel(value)}</span>
		</button>
		{#if open && button}
			<IconPicker
				title={label}
				{value}
				anchor={button}
				onpick={(picked) => {
					onpick(picked);
					close();
				}}
				onclose={close}
			/>
		{/if}
	{/snippet}
</InputRow>
