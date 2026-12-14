import { useEffect, useRef } from 'react';
import { Card } from '@/components/kit/instrument';
import { TopBar } from '@/components/kit/page-frame';
import { Btn, Icon } from '@/components/kit/signal';
import { useConnectors } from '@/components/settings/connector-parts';
import { displayName, usePlugins } from '@/components/settings/skills';
import type { SetupView } from '@/lib/api/settings';
import { connectorItems } from '@/lib/connectors';
import { ArrowLeft, ArrowRight, Check, Pencil, Sparkles } from '@/lib/icons';
import { openSettings } from '@/lib/settings-modal';
import { cn } from '@/lib/utils';
import { isReady } from '../setup-card';
import { GoalArt } from './goal-art';
import { ModelStep, providerNames } from './model';
import { goals, steps, type Goal, type Progress, type Step } from './progress';
import { ConnectorStep, SkillStep } from './tools';

const tracks = {
	build: {
		title: 'Build features', detail: 'Write code, fix bugs, and prepare pull requests.',
		prompt: 'Help me plan the first version of a time tracking app.',
	},
	design: {
		title: 'Design interfaces', detail: 'Prototype layouts, refine visuals, and review UI.',
		prompt: 'Sketch a dashboard for a small team tracking project deadlines.',
	},
	plan: {
		title: 'Plan projects', detail: 'Organize tasks, map workflows, and write specs.',
		prompt: 'Turn a product idea into a one-week plan. Ask me about the idea first.',
	},
};

const copy = {
	goal: ['What do you want to do first?', 'Pick a starting point. We’ll suggest connectors and skills to match.'],
	model: ['Choose a model provider', 'Use a subscription or an API key to power Anton’s replies.'],
	connectors: ['Connect your tools', 'Give Anton access to apps you use. This is optional and you can change it later.'],
	skills: ['Pick your skills', 'Skills teach Anton how to handle specific tasks. Install any you like, or continue without them.'],
	review: ['Ready for your first chat', 'Review your setup. You can change it anytime in Settings.'],
};

function GoalPicker({ value, onPick }: { value: Goal | null; onPick: (goal: Goal) => void }) {
	return (
		<fieldset className="grid min-w-0 gap-3 @2xl/studio:grid-cols-3 @2xl/studio:gap-4">
			<legend className="sr-only">Starting point</legend>
			{goals.map((goal) => (
				<label key={goal} className="group relative flex min-w-0 cursor-pointer items-center overflow-hidden rounded-dialog border border-(--line-strong) bg-(--bg-surface) shadow-(--sh-1) transition-colors duration-(--t) hover:bg-(--bg-raised) has-checked:border-(--accent-hover) has-checked:bg-(--accent-soft) has-focus-visible:shadow-(--focus) @2xl/studio:flex-col">
					<input className="sr-only" type="radio" name="goal" checked={value === goal} onChange={() => onPick(goal)} />
					<span className="w-1/4 shrink-0 @2xl/studio:w-full"><GoalArt goal={goal} /></span>
					<span className="flex min-w-0 flex-col gap-1.5 py-4 pr-10 pl-3 @2xl/studio:w-full @2xl/studio:px-5 @2xl/studio:pb-6">
						<span className="text-h3 leading-6 font-semibold tracking-tight @4xl/studio:text-h2">{tracks[goal].title}</span>
						<span className="text-body leading-5 text-pretty text-(--text-2) @4xl/studio:text-body-lg">{tracks[goal].detail}</span>
					</span>
					<span className={cn('absolute top-4 right-4 grid size-5 place-items-center rounded-full border', value === goal ? 'border-(--accent-hover) bg-(--accent) text-(--accent-fg)' : 'border-(--line-control) bg-(--bg-panel)')}>
						{value === goal && <Icon icon={Check} size="sm" />}
					</span>
				</label>
			))}
		</fieldset>
	);
}

function GoalPreview({ goal, onEdit }: { goal: Goal; onEdit: () => void }) {
	return (
		<aside className="flex min-w-0 items-center gap-3 @3xl/studio:w-3/10 @3xl/studio:flex-col @3xl/studio:text-center">
			<div className="w-16 shrink-0 @3xl/studio:w-full"><GoalArt goal={goal} /></div>
			<div className="min-w-0 flex-1">
				<h2 className="text-h3 leading-6 font-semibold tracking-tight @3xl/studio:text-h2">{tracks[goal].title}</h2>
				<div className="mt-1 flex items-center gap-1.5 text-small text-(--text-2) @3xl/studio:mt-6 @3xl/studio:justify-center @3xl/studio:border-t @3xl/studio:border-(--line-strong) @3xl/studio:pt-6">
					<Icon icon={Sparkles} size="sm" />Your first prompt
				</div>
				<p className="mt-1 text-small leading-5 text-balance @3xl/studio:mt-2 @3xl/studio:text-body-lg">{tracks[goal].prompt}</p>
			</div>
			<Btn variant="ghost" size="sm" icon={Pencil} aria-label="Change goal" onClick={onEdit}><span className="hidden @md/studio:inline">Change goal</span></Btn>
		</aside>
	);
}

function Review({ setup, go }: { setup: SetupView; go: (step: Step) => void }) {
	const connectors = useConnectors();
	const plugins = usePlugins();
	const missing = setup.slots.filter((slot) => slot.required && !isReady(slot, setup));
	const apps = connectors.data && connectorItems(connectors.data).filter((item) => item.state === 'on').map((item) => item.name);
	const skills = plugins.data?.plugins.flatMap((plugin) => plugin.skills.filter((skill) => skill.active).map((skill) => displayName(skill.name)));
	function summary(names: string[] | undefined, error: boolean) {
		if (!names) return error ? 'Unavailable' : 'Loading…';
		if (names.length > 2) return `${names.length} active`;
		return names.join(', ') || 'None active';
	}
	const rows = [
		{ step: 'model', label: 'Model provider', value: providerNames(setup).join(', ') || 'Connected' },
		{ step: 'connectors', label: 'Connectors', value: summary(apps, connectors.isError) },
		{ step: 'skills', label: 'Skills', value: summary(skills, plugins.isError) },
	] as const;
	return (
		<div className="grid gap-4">
			<Card label="Your setup" className="divide-y divide-(--line)">
				{rows.map(({ step, label, value }) => (
					<button key={step} type="button" onClick={() => go(step)} className="flex w-full items-center gap-3 p-4 text-left text-body outline-none hover:bg-(--bg-hover) focus-visible:shadow-(--focus-inset)">
						<span className="shrink-0 text-(--text-2)">{label}</span>
						<span className="line-clamp-2 min-w-0 flex-1 text-right wrap-anywhere" title={value}>{value}</span>
						<Icon icon={Pencil} size="sm" className="text-(--text-3)" />
					</button>
				))}
			</Card>
			{missing.length > 0 && (
				<div className="flex flex-wrap items-center gap-2 text-small leading-5 text-(--text-2)">
					<span className="min-w-0 flex-1 basis-52">For repository tasks, finish setting up {missing.map((slot) => slot.name).join(', ')}.</span>
					<Btn size="sm" onClick={() => openSettings('/settings/connections')}>Open Connections</Btn>
				</div>
			)}
		</div>
	);
}

export function Studio({ setup, progress, onChange, onFinish }: {
	setup: SetupView; progress: Progress; onChange: (progress: Progress) => void; onFinish: (starter?: string) => void;
}) {
	// Losing a credential in Settings must never leave a path to a chat without a provider.
	const { goal } = progress;
	const step = setup.canRunTasks || progress.step === 'goal' ? progress.step : 'model';
	const index = steps.indexOf(step);
	const [title, detail] = copy[step];
	const go = (next: Step) => onChange({ goal, step: next });
	const heading = useRef<HTMLHeadingElement>(null);
	const scroll = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (scroll.current) scroll.current.scrollTop = 0;
		heading.current?.focus({ preventScroll: true });
	}, [step]);
	return (
		<>
			<TopBar crumbs={['Set up Anton']}>
				<Btn variant="ghost" size="sm" onClick={() => onFinish()}>Skip setup</Btn>
			</TopBar>
			<div ref={scroll} data-settings-focus-scope className="@container/studio flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 md:px-8 md:py-10">
				<div className="mx-auto my-auto flex w-full max-w-240 shrink-0 flex-col gap-4 @3xl/studio:flex-row @3xl/studio:items-center @3xl/studio:gap-12">
					{goal && step !== 'goal' && <GoalPreview goal={goal} onEdit={() => go('goal')} />}
					<section key={step} className={cn('in-enter @container mx-auto flex w-full min-w-0 flex-col gap-4 @md/studio:gap-6 @3xl/studio:flex-1', step !== 'goal' && 'max-w-160')}>
						<div className="flex items-center justify-between gap-4 text-small text-(--text-2)">
							<span className="in-num tracking-wide uppercase">Step 0{index + 1} <span className="text-(--text-3)">/ 0{steps.length}</span></span>
							<div aria-hidden className="flex gap-1">{steps.map((item, i) => <span key={item} className={cn('h-1 w-7 rounded-full', i <= index ? 'bg-(--accent)' : 'bg-(--track)')} />)}</div>
						</div>
						<div className="grid gap-2">
							<h1 tabIndex={-1} ref={heading} className="text-h1 leading-tight font-semibold tracking-tight outline-none @lg:text-display">{title}</h1>
							<p className={cn('text-body-lg leading-6 text-pretty text-(--text-2)', step === 'goal' && '@lg:text-h3')}>{detail}</p>
						</div>
						{step === 'goal' && <GoalPicker value={goal} onPick={(next) => onChange({ step, goal: next })} />}
						{step === 'model' && <ModelStep setup={setup} />}
						{step === 'connectors' && <ConnectorStep goal={goal} />}
						{step === 'skills' && <SkillStep goal={goal} />}
						{step === 'review' && <Review setup={setup} go={go} />}
						<footer className="flex flex-wrap items-center justify-between gap-2">
							{step === 'goal' ? (
								<Btn variant="ghost" className="-ml-2" onClick={() => onChange({ step: 'model', goal: null })}>Skip personalization</Btn>
							) : <Btn variant="ghost" icon={ArrowLeft} onClick={() => go(steps[index - 1])}>Back</Btn>}
							<Btn size="lg" variant="primary" disabled={step === 'model' && !setup.canRunTasks}
								onClick={() => step === 'review' ? onFinish(goal ? tracks[goal].prompt : '') : go(steps[index + 1])}>
								{step === 'review' ? 'Start a chat' : 'Continue'} <Icon icon={ArrowRight} />
							</Btn>
						</footer>
					</section>
				</div>
			</div>
		</>
	);
}
