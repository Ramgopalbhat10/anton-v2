import { announce } from '../../core/changes.ts';
import { InvalidInputError, NotFoundError } from '../../core/errors.ts';
import { deletedOutputs, ensurePageRow, getPageBySlug, listPages, updatePageMeta, type PageRow } from '../../db/pages.ts';
import { getSessionRecord } from '../../db/sessions.ts';
import { ADDED_FILES } from '../artifacts/added-files.ts';
import { listArtifacts, type Artifact } from '../artifacts/artifacts.ts';
import { readOutputFile } from '../artifacts/files.ts';
import { isRenderPath, pageTitle } from '../artifacts/renders.ts';

export type AppToolSummary = {
	name: string;
	title?: string;
	description: string;
	readOnly?: boolean;
	consequential?: boolean;
};

export type AppSummary = {
	slug: string;
	sessionId: string;
	path: string;
	title: string;
	revision: number;
	pinned: boolean;
	size: number;
	mtimeMs: number;
	tools: AppToolSummary[];
	task: { title: string; spaceId: string | null; chat: boolean };
	added?: boolean;
};

function parseTools(raw: string | null): AppToolSummary[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string'))
			.map((item) => ({
				name: String(item.name),
				...(typeof item.title === 'string' && item.title ? { title: item.title } : {}),
				description: typeof item.description === 'string' ? item.description : '',
				...(typeof item.readOnly === 'boolean' ? { readOnly: item.readOnly } : {}),
				...(typeof item.consequential === 'boolean' ? { consequential: item.consequential } : {}),
			}));
	} catch {
		return [];
	}
}

function toAppSummary(artifact: Artifact, page: PageRow): AppSummary {
	return {
		slug: page.slug!,
		sessionId: artifact.sessionId,
		path: artifact.path,
		title: page.title || artifact.title,
		revision: page.revision,
		pinned: page.pinned,
		size: artifact.size,
		mtimeMs: Math.max(artifact.mtimeMs, Date.parse(page.updatedAt) || 0),
		tools: parseTools(page.toolsJson),
		task: artifact.task,
		...(artifact.added ? { added: true } : {}),
	};
}

export async function listApps(): Promise<AppSummary[]> {
	const [artifacts, pages] = await Promise.all([listArtifacts(), listPages()]);
	const byKey = new Map(pages.map((page) => [`${page.sessionId}\n${page.path}`, page]));
	const htmlArtifacts = artifacts.filter((artifact) => isRenderPath(artifact.path));
	const apps: AppSummary[] = [];
	for (const artifact of htmlArtifacts) {
		let page = byKey.get(`${artifact.sessionId}\n${artifact.path}`);
		if (!page?.slug) {
			page = await ensurePageRow(artifact.sessionId, artifact.path, artifact.title || pageTitle(artifact.path));
			byKey.set(`${artifact.sessionId}\n${artifact.path}`, page);
		}
		apps.push(toAppSummary(artifact, page));
	}
	return apps.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.mtimeMs - a.mtimeMs);
}

export async function getApp(slug: string): Promise<AppSummary> {
	const page = await getPageBySlug(slug);
	if (!page || !page.slug) throw new NotFoundError('App not found');
	const deleted = await deletedOutputs(page.sessionId);
	if (deleted.includes(page.path)) throw new NotFoundError('This app was deleted');
	const added = page.sessionId === ADDED_FILES;
	const [artifacts, session] = await Promise.all([
		listArtifacts(),
		added ? null : getSessionRecord(page.sessionId),
	]);
	const artifact = artifacts.find((item) => item.sessionId === page.sessionId && item.path === page.path);
	if (artifact) return toAppSummary(artifact, page);
	const bytes = await readOutputFile(page.sessionId, page.path);
	if (!bytes) throw new NotFoundError('App file not found');
	return {
		slug: page.slug,
		sessionId: page.sessionId,
		path: page.path,
		title: page.title || pageTitle(page.path),
		revision: page.revision,
		pinned: page.pinned,
		size: bytes.byteLength,
		mtimeMs: Date.parse(page.updatedAt) || Date.now(),
		tools: parseTools(page.toolsJson),
		task: added
			? { title: 'Added by you', spaceId: null, chat: true }
			: { title: session?.title ?? 'Task', spaceId: session?.spaceId ?? null, chat: !session?.projectId },
		...(added ? { added: true } : {}),
	};
}

export async function resolveApp(sessionId: string, path: string): Promise<{ slug: string }> {
	if (!isRenderPath(path)) throw new InvalidInputError('Not an HTML app');
	const deleted = await deletedOutputs(sessionId);
	if (deleted.includes(path)) throw new NotFoundError('This app was deleted');
	const bytes = await readOutputFile(sessionId, path);
	if (!bytes) throw new NotFoundError('App not found');
	const page = await ensurePageRow(sessionId, path, pageTitle(path));
	return { slug: page.slug! };
}

export async function editApp(slug: string, patch: { title?: string; pinned?: boolean }): Promise<AppSummary> {
	const updated = await updatePageMeta(slug, patch);
	if (!updated) throw new NotFoundError('App not found');
	announce({ kind: 'apps' });
	return getApp(slug);
}
