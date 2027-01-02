// Attached files reach the agent as `<attachment>` blocks after the typed text, the same for every model and runtime,
// since a runtime takes only images as attachments of its own. Shared by the server and the page.

/** `text` is null when Anton cannot read it as text; `cut` is its full length when `text` was cut. */
export type AttachedFile = { name: string; path: string; size: number; kind: string; text: string | null; cut: number | null };

/** Images and other files together, for one message. */
export const MAX_ATTACHMENTS = 10;
/** All of a message's pictures together: as base64 they stay under the 32 MB Anthropic takes in a request. Images past it go as files. */
export const MAX_PICTURES_BYTES = 20 * 1024 * 1024;
export const PICTURES_NOTE = 'up to 20 MB of images per message';
/** What base64 of this length holds. */
export const base64Bytes = (length: number) => (length * 3) / 4;

export type AttachmentPlace = 'task' | 'project';

const OPEN = /<attachment name="([^"]*)" path="([^"]*)" kind="([^"]*)" size="(\d+)"(?: library="project")?>\n?/;
const CLOSE = '</attachment>';

const attr = (value: string) => value.replace(/["<>\n]/g, '_');

/** A closing tag inside the file's text is escaped, so the block ends where it says. */
export function attachmentBlock(file: AttachedFile, place: AttachmentPlace): string {
	const head = `<attachment name="${attr(file.name)}" path="${attr(file.path)}" kind="${attr(file.kind)}" size="${file.size}"${place === 'project' ? ' library="project"' : ''}>`;
	const read = place === 'project' ? 'read_project_file' : 'read_attachment';
	const body =
		file.text === null
			? / image$/.test(file.kind)
				? 'An image: given with this message as a picture, or described after it for a model that cannot see. With neither there, open it at its path.'
				: 'Not read as text (an archive or a format Anton does not convert): open the original at its path.'
			: `${file.text.replaceAll(CLOSE, '<\\/attachment>')}${file.cut ? `\n[Cut at ${file.text.length.toLocaleString('en-US')} of ${file.cut.toLocaleString('en-US')} characters: read the rest with ${read} from offset ${file.text.length}.]` : ''}`;
	return `${head}\n${body}\n${CLOSE}`;
}

export function attachmentsOnly(count: number): string {
	return count === 1 ? 'Look at the attached file.' : 'Look at the attached files.';
}

export function withAttachments(text: string, files: AttachedFile[], place: AttachmentPlace): string {
	if (!files.length) return text;
	return [text.trim() || attachmentsOnly(files.length), ...files.map((file) => attachmentBlock(file, place))].join('\n\n');
}

const FOR_AGENT = /\n*<for-agent>\n[\s\S]*\n<\/for-agent>\s*$/;

/** Words for the agent only, such as an approved call's result, after a message's text: the thread shows the text alone. */
export function withAgentNote(text: string, note: string): string {
	return `${text}\n\n<for-agent>\n${note.replaceAll('</for-agent>', '<\\/for-agent>')}\n</for-agent>`;
}

export const withoutAgentNote = (text: string): string => text.replace(FOR_AGENT, '');

/** Tells the agent which secrets this chat has, by name. It goes with each message, so it holds after a compaction and once one is added or removed. */
export function withSecretNames(message: string, names: string[]): string {
	if (!names.length || !message) return message;
	return withAgentNote(
		message,
		`The user gave this chat its own secrets, set as environment variables for the commands you run in the workspace: ${names.join(', ')}. Use them there by name ("$${names[0]}"), not through http_request. Never print their values or write them to a file.`,
	);
}

export type AttachmentRef = { name: string; path: string; kind: string; size: number; place: AttachmentPlace };

export function splitAttachments(whole: string): { text: string; files: AttachmentRef[] } {
	const message = withoutAgentNote(whole);
	const files: AttachmentRef[] = [];
	let first = -1;
	// One block after another: a tag in a file's own text is inside its block, so it is skipped with it.
	const open = new RegExp(OPEN.source, 'g');
	for (let match = open.exec(message); match; match = open.exec(message)) {
		const end = message.indexOf(CLOSE, open.lastIndex);
		if (end === -1) break;
		if (first === -1) first = match.index;
		files.push({ name: match[1], path: match[2], kind: match[3], size: Number(match[4]), place: match[0].includes('library="project"') ? 'project' : 'task' });
		open.lastIndex = end + CLOSE.length;
	}
	if (first === -1) return { text: message, files };
	const text = message.slice(0, first).trim();
	return { text: text === attachmentsOnly(files.length) ? '' : text, files };
}
