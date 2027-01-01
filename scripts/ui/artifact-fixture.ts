const image = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="2200" viewBox="0 0 1600 2200"><rect width="1600" height="2200" fill="#17252f"/><circle cx="800" cy="800" r="480" fill="#6197ac"/><text x="800" y="1500" text-anchor="middle" fill="white" font-size="80">Artifact layout fixture</text></svg>';
const text = '# Artifact report\n\n' + Array.from({ length: 100 }, (_, i) => `## Section ${i + 1}\n\nA long report to check independent scrolling in the artifact viewer.\n\n`).join('');
const code = '// Verify that wide lines scroll without wrapping.\n\n' + Array.from({ length: 120 }, (_, i) => `const row${i + 1} = { index: ${i + 1}, description: "${'This line extends past the preview. '.repeat(5)}End of line" };\n`).join('');
const stream = 'BT /F1 24 Tf 72 720 Td (Artifact viewer PDF fixture) Tj ET';
const objects = [
	'<< /Type /Catalog /Pages 2 0 R >>',
	'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
	'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
	'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
	`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
];
let pdf = '%PDF-1.4\n';
const offsets = [0];
for (const [index, object] of objects.entries()) {
	offsets.push(pdf.length);
	pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
}
const xref = pdf.length;
pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

export const viewerPdfPath = 'reports/resume-final-expanded.pdf';
export const viewerVideoPaths = ['videos/ui-playback.webm', 'videos/ui-playback.mp4', 'videos/ui-playback.avi'];
export const viewerModulePath = 'scripts/build.mts';
export const viewerModuleSource = 'export const run = 1;';

export const viewerArtifacts = new Map([
	['screenshots/progress-preview.svg', { type: 'image/svg+xml', body: image }],
	[`images/${'long-filename-'.repeat(12)}preview.svg`, { type: 'image/svg+xml', body: image }],
	[viewerPdfPath, { type: 'application/pdf', body: pdf }],
	['reports/layout-report.md', { type: 'text/markdown', body: text }],
	['scripts/layout-fixture.js', { type: 'text/javascript', body: code }],
	[viewerModulePath, { type: 'application/octet-stream', body: viewerModuleSource }],
]);

/** With `?page`, the thread's save_page cards; the mocked frame address serves this page for their thumbnails and the viewer. */
export const pageFixturePath = 'renders/chart-workspace-a1b2c3.html';
const bars = [62, 48, 80, 35, 71, 90, 54, 66].map((height, index) => `<rect x="${index * 52 + 12}" y="${200 - height * 2}" width="34" height="${height * 2}" rx="4" fill="${index % 3 ? 'var(--data-2)' : 'var(--data-1)'}"/>`).join('');
export const pageFixtureHtml = `<!doctype html><html><head><style>:root{color-scheme:dark;--data-1:#6e72f7;--data-2:#3a3d55}body{margin:0;background:#0b0b0c;color:#ededef;font:14px/1.5 Inter,system-ui,sans-serif}main{max-width:1100px;margin:0 auto;padding:32px}h1{font-size:30px;margin:0 0 4px}p{color:#a1a1aa;margin:0 0 24px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-bottom:18px}.stat{border:1px solid #27272a;border-radius:10px;padding:14px}.stat b{display:block;font-size:22px}.chart{border:1px solid #27272a;border-radius:10px;padding:16px}</style></head><body><main><h1>Chart workspace</h1><p>NSE intraday · 5 min candles</p><div class="grid"><div class="stat">INDIGO<b>₹5,656.00</b></div><div class="stat">SHRIRAMFIN<b>₹915.70</b></div><div class="stat">VWAP<b>₹5,662.64</b></div></div><div class="chart"><svg viewBox="0 0 430 210" width="100%">${bars}</svg></div></main></body></html>`;
