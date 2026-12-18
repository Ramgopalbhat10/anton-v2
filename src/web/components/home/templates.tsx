import { useRef } from 'react';
import { ArrowRight, ArrowUpRight } from '@/lib/icons';
import { Icon, Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/kit/signal';
import { Heading, MORE } from './parts';
import { ChecksArt, MapArt, NotesArt, PerformanceArt, ReviewArt, WebAppArt } from './template-art';

const templates = {
	app: {
		title: 'Build a web app', description: 'Turn an idea into a working prototype.',
		prompt: 'Build a responsive dashboard for API traffic with a trend chart, date filters and a table of slow endpoints. Use sample data for the prototype.',
		art: WebAppArt, tint: 'bg-(--accent-soft)',
	},
	notes: {
		title: 'Release notes', description: 'Summarize what shipped.',
		prompt: 'Draft release notes for everything merged since the last tag. Group changes by user impact and link the relevant pull requests.',
		general: 'Turn the changes below into release notes grouped by user impact.\n\n',
		art: NotesArt, tint: 'bg-(--warn-soft)',
	},
	map: {
		title: 'Map a codebase', description: 'Trace how the pieces fit.',
		prompt: 'Trace a request from the UI to the database. Draw a dependency diagram and link the key files.',
		general: 'Draw a dependency diagram showing how a request moves through the system described below.\n\n',
		art: MapArt, tint: 'bg-(--info-soft)',
	},
	review: {
		title: 'Review a PR', description: 'Catch bugs before merging.',
		prompt: 'Review my open pull requests. Identify risky changes with file and line references and tell me which are ready to merge.',
		general: 'Review the following diff for bugs and missing test coverage. Include file and line references.\n\n',
		art: ReviewArt, tint: 'bg-(--merged-soft)',
	},
	checks: {
		title: 'Fix failing checks', description: 'Get CI passing again.',
		prompt: 'Find the failing checks on my latest pull request, reproduce them locally, fix the cause and rerun the tests.',
		general: 'Identify the root cause of these CI failures and suggest a fix and a way to verify it.\n\n',
		art: ChecksArt, tint: 'bg-(--ok-soft)',
	},
	profile: {
		title: 'Profile an API', description: 'Find slow requests.',
		prompt: 'Analyze endpoint timings, chart the slowest requests and recommend a fix for the biggest bottleneck.',
		general: 'Analyze the following request timings. Chart the slowest endpoints and suggest optimizations.\n\n',
		art: PerformanceArt, tint: 'bg-(--ok-soft)',
	},
};

export type TemplateProps = { chat: boolean; onPick: (prompt: string) => void };
type Template = keyof typeof templates;

function promptFor(item: typeof templates[Template], chat: boolean) {
	return chat && 'general' in item ? item.general : item.prompt;
}

export function TemplateMenu({ chat, onPick }: TemplateProps) {
	const selected = useRef<string | null>(null);
	const trigger = useRef<HTMLButtonElement>(null);
	return (
		<Menu>
			<MenuTrigger ref={trigger} className={MORE}>All templates <Icon icon={ArrowRight} size={14} /></MenuTrigger>
			<MenuContent align="end" className="max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto" onCloseAutoFocus={(event) => {
				// Closing the menu would otherwise steal focus back from the editor or the draft dialog.
				if (!selected.current) return;
				event.preventDefault();
				trigger.current?.focus();
				onPick(selected.current);
				selected.current = null;
			}}>
				{Object.values(templates).map((item) => (
					<MenuItem key={item.title} onSelect={() => { selected.current = promptFor(item, chat); }}>{item.title}</MenuItem>
				))}
			</MenuContent>
		</Menu>
	);
}

export function TemplateCard({ name, chat, onPick, feature = false }: TemplateProps & { name: Template; feature?: boolean }) {
	const item = templates[name];
	const Art = item.art;
	return (
		<button type="button" onClick={() => onPick(promptFor(item, chat))}
			className={`in-card @container group relative min-w-0 justify-center overflow-hidden text-left outline-none focus-visible:shadow-(--focus) ${item.tint} ${feature ? 'min-h-52 p-4 @min-[560px]:col-span-2 @min-[560px]:p-7 @min-[780px]:col-span-1 @min-[780px]:row-span-2' : 'min-h-28 p-4'}`}>
			<span className={`relative z-10 flex flex-col items-start ${feature ? 'w-[46%] gap-2' : 'w-[56%] gap-1'}`}>
				<span className={`font-semibold ${feature ? 'text-h3 tracking-tight @min-[460px]:text-h2' : 'text-body @min-[320px]:text-body-lg'}`}>{item.title}</span>
				<span className="text-small leading-4 text-pretty text-(--text-2)">{item.description}</span>
				{feature && <span className="sg-btn sg-btn--secondary mt-3">Use template <Icon icon={ArrowUpRight} size={14} /></span>}
			</span>
			<span aria-hidden className={`pointer-events-none absolute inset-y-0 right-0 origin-left motion-safe:transition-transform motion-safe:duration-(--t-slow) motion-safe:ease-(--ease) motion-safe:group-hover:-translate-y-1 ${feature ? 'w-[48%] @max-[460px]:scale-75 @min-[500px]:w-[54%]' : 'w-[44%] @max-[360px]:scale-75'}`}>
				<Art large={feature} />
			</span>
		</button>
	);
}

export function TemplateRow({ names, ...props }: TemplateProps & { names: Template[] }) {
	return (
		<div className="@container">
			<div className="grid grid-cols-1 gap-3 @min-[696px]:grid-cols-3">
				{names.map((name) => <TemplateCard key={name} name={name} {...props} />)}
			</div>
		</div>
	);
}

export function FeaturedTemplates({ onExplore, ...props }: TemplateProps & { onExplore: () => void }) {
	return (
		<section>
			<Heading title="Start with a template">
				<button type="button" className={MORE} onClick={onExplore}>Explore all <Icon icon={ArrowRight} size={14} /></button>
			</Heading>
			<TemplateRow names={['app', 'notes', 'profile']} {...props} />
		</section>
	);
}
