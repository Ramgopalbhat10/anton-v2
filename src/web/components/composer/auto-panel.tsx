import { ArrowRight, Check, Sparkles } from '@/lib/icons';
import { Btn, Icon } from '@/components/kit/signal';
import { ModelLogo, ModelMark } from '@/components/marks/model-marks';
import type { AutoView, ModelInfo } from '@/lib/api/plans';
import { shortName } from '@/lib/model-catalog';
import { parseRouted } from '../../../core/model-route';

/** What the picker needs to offer Auto: its roles, whether the value is on Auto, and how to pick it. */
export type AutoOffer = { view: AutoView | undefined; chosen: boolean; picked: boolean; onPick: () => void };

type Role = { key: 'everyday' | 'strong' | 'advisor'; label: string; does: string };
const ROLES: Role[] = [
	{ key: 'everyday', label: 'Everyday', does: 'Easy, contained tasks' },
	{ key: 'strong', label: 'Strong', does: 'Risky tasks; takes over a stuck one' },
	{ key: 'advisor', label: 'Advisor', does: 'Answers the writer’s questions' },
];

function RoleModel({ catalog, id, size = 16 }: { catalog: ModelInfo[]; id: string; size?: number }) {
	const bare = parseRouted(id).model;
	const found = catalog.find((model) => model.id === bare);
	return (
		<span className="flex min-w-0 items-center gap-1.5">
			{found ? <ModelMark model={found} size={size} bare /> : <ModelLogo model={bare} size={size} bare />}
			<span className="truncate">{found ? shortName(found) : bare.replace(/^openrouter\//, '')}</span>
		</span>
	);
}

const SETUP = 'Turn on an everyday and a strong writer under Auto in Settings › General.';

/** Auto's page in the picker: each role with its model, and the one button that picks Auto. */
export function AutoPage({ offer, catalog }: { offer: AutoOffer; catalog: ModelInfo[] }) {
	const { view, chosen, onPick } = offer;
	const ready = Boolean(view?.ready);
	const roles = ROLES.filter((role) => view?.[role.key]);
	return (
		<section aria-label="Auto" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-3 py-3">
			<div className="flex items-start gap-2.5">
				<span className="inline-flex size-8 shrink-0 items-center justify-center rounded-card bg-(--accent-soft) text-(--accent-text)">
					<Icon icon={Sparkles} size={16} />
				</span>
				<div className="flex min-w-0 flex-col">
					<span className="text-body font-medium">Auto</span>
					<span className="text-small text-(--text-3)">Anton picks the writer for each task from the roles you set.</span>
				</div>
			</div>
			{ready && roles.length ? (
				<dl className="m-0 flex flex-col rounded-card bg-(--bg-raised) px-2.5 shadow-[inset_0_0_0_1px_var(--line)]">
					{roles.map((role) => (
						<div key={role.key} className="grid h-[34px] grid-cols-[64px_minmax(0,auto)_minmax(0,1fr)] items-center gap-2 border-(--line) text-small not-first:border-t">
							<dt className="text-(--text-3)">{role.label}</dt>
							<dd className="m-0 min-w-0 font-medium">
								<RoleModel catalog={catalog} id={view![role.key]!} />
							</dd>
							<dd className="m-0 truncate text-right text-micro text-(--text-3)">{role.does}</dd>
						</div>
					))}
				</dl>
			) : (
				<p className="m-0 text-small text-(--text-3)">{SETUP}</p>
			)}
			<div className="flex items-center justify-between gap-3">
				<span className="min-w-0 text-micro text-(--text-3)">{ready ? 'Change the roles in Settings › General.' : null}</span>
				<Btn size="sm" variant={chosen ? 'secondary' : 'primary'} icon={chosen ? Check : undefined} disabled={!ready} onClick={onPick}>
					{chosen ? 'Using Auto' : 'Use Auto'}
				</Btn>
			</div>
		</section>
	);
}

/** The footer's line while Auto is the choice: its everyday writer, then its strong one. */
export function AutoSummary({ view, catalog }: { view: AutoView | undefined; catalog: ModelInfo[] }) {
	const ready = Boolean(view?.ready && view.everyday && view.strong);
	return (
		<div className="flex min-w-0 items-center gap-1.5 px-3 py-2" title={ready ? undefined : SETUP}>
			<Icon icon={Sparkles} size={14} className="shrink-0 text-(--accent-text)" />
			<span className="shrink-0 text-small font-medium">Auto</span>
			{ready ? (
				<span className="ml-auto flex min-w-0 items-center gap-1.5 text-micro text-(--text-2)">
					<RoleModel catalog={catalog} id={view!.everyday!} size={14} />
					<Icon icon={ArrowRight} size={11} className="shrink-0 text-(--text-3)" />
					<RoleModel catalog={catalog} id={view!.strong!} size={14} />
				</span>
			) : (
				<span className="ml-auto text-micro text-(--text-3)">Not set up</span>
			)}
		</div>
	);
}
