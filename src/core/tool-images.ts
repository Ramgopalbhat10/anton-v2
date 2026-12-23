/** Raster image MIME types that tool step previews render inline (SVG is intentionally excluded). */
export const TOOL_IMAGE_MIME = /^image\/(png|jpeg|gif|webp)$/;

/** Extracts the file path label from the text block immediately before a tool-result image block. */
export function imageLabelPath(text: string): string {
	// Single reads end with `<path>, an image:`; multi-reads head each entry with `==> path <==`.
	const single = text.match(/(?:^|\n)([^\n]+?), an image:\s*$/);
	if (single) return single[1].trim();
	const headings = [...text.matchAll(/^==> (.+?) <==$/gm)];
	return headings.length ? headings[headings.length - 1][1].trim() : '';
}
