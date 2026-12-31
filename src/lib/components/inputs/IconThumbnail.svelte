<script lang="ts">
	import { Color } from '@maplibre/maplibre-gl-style-spec';
	import { drawIcon } from '../../icons/sheet';
	import { useIconPickerState } from '../state/icon_picker.svelte';

	let { name }: { name: string } = $props();

	const icons = useIconPickerState();

	/** Draws the icon once the sheet is in, a one-colour one in the text's colour. */
	function draw(canvas: HTMLCanvasElement) {
		icons?.load();
		const sheet = icons?.sheet;
		if (!sheet) return;
		const color = Color.parse(getComputedStyle(canvas).color);
		drawIcon(
			canvas,
			sheet,
			name,
			color ? [color.r, color.g, color.b].map((c) => c * 255) : [0, 0, 0]
		);
	}
</script>

<span class="icon-thumbnail" aria-hidden="true"
	><canvas width="0" height="0" {@attach draw}></canvas></span
>
