import { Segmented, SegmentedItem } from '@/components/kit/instrument';
import type { AutoModelChoice, AutoModels, AutoOverride } from '@/lib/api/settings';
import { HelperModel, SettingRow } from './parts';

const ADVISOR_CALLS = [0, 1, 2, 3, 4, 5];
const ESCALATE_AFTER = [1, 2, 3, 4];

type Role = 'everyday' | 'strong' | 'advisor';

const ROLES: Array<{ role: Role; title: string; help: string; info: string }> = [
	{
		role: 'everyday',
		title: 'Everyday writer',
		help: 'Writes most tasks.',
		info: 'Easy and contained requests start here. A cheap model that is good at tool calls fits: it does the reading and the edits, and asks the advisor when it is unsure.',
	},
	{
		role: 'strong',
		title: 'Strong writer',
		help: 'Writes risky tasks, and takes over a stuck one.',
		info: "A request classed as risky (a migration, security, a change across many files) starts here. A task on the everyday writer moves here, in the same conversation, when the advisor says to hand over or its checks send it back too often. Nothing it has read is read again.",
	},
	{
		role: 'advisor',
		title: 'Advisor',
		help: 'Answers the writer’s questions; never edits.',
		info: "The writer can ask it for a plan, a correction or to stop, a few times a reply. It reads a copy of the writer's conversation, so it opens no files of its own; one call costs about one turn of the advisor's model. Off, the strong writer's model answers.",
	},
];

function Count({ label, values, value, inherited, onChange }: { label: string; values: number[]; value: number | null; inherited?: boolean; onChange: (value: number | null) => void }) {
	return (
		<Segmented label={label} role="radiogroup">
			{inherited ? (
				<SegmentedItem role="radio" size="sm" on={value === null} onClick={() => onChange(null)}>
					Default
				</SegmentedItem>
			) : null}
			{values.map((count) => (
				<SegmentedItem key={count} role="radio" size="sm" on={value === count} onClick={() => onChange(count)}>
					{String(count)}
				</SegmentedItem>
			))}
		</Segmented>
	);
}

/**
 * Auto's roles and limits. In Settings › General every role has its own value; in a project (`inherit` set) a role left
 * off follows Settings › General, whose choice `inherit` names.
 */
export function AutoRoles({
	value,
	onChange,
	fallback,
	disabled,
	inherit,
}: {
	value: AutoModels | AutoOverride;
	onChange: (value: AutoModels | AutoOverride) => void;
	/** The model a role starts on when switched on. */
	fallback: string;
	disabled: boolean;
	inherit?: { labelOf: (role: Role) => string; advisorCalls: number; escalateAfter: number };
}) {
	const set = (patch: Partial<Record<Role, AutoModelChoice | null>> | { advisorCalls?: number | null; escalateAfter?: number | null }) => onChange({ ...value, ...patch });
	return (
		<>
			{ROLES.map((row) => (
				<HelperModel
					key={row.role}
					title={row.title}
					help={row.help}
					info={row.info}
					value={value[row.role] ?? null}
					fallback={fallback}
					fallbackLabel={inherit ? inherit.labelOf(row.role) : row.role === 'advisor' ? "Strong writer's model" : 'Not set'}
					disabled={disabled}
					onChange={(choice) => set({ [row.role]: choice })}
				/>
			))}
			<SettingRow
				title="Advisor calls"
				help="Questions a reply may ask the advisor."
				info={`0 leaves the advisor out. Each call costs about one turn of the advisor's model.${inherit ? ` Default follows Settings › General (${inherit.advisorCalls}).` : ''}`}
			>
				<Count label="Advisor calls" values={ADVISOR_CALLS} value={value.advisorCalls ?? null} inherited={Boolean(inherit)} onChange={(advisorCalls) => set({ advisorCalls })} />
			</SettingRow>
			<SettingRow
				title="Hand over after"
				help="Send-backs before the strong writer takes over."
				info={`Each time a failing check or unfinished work sends the everyday writer back counts once, across the task.${inherit ? ` Default follows Settings › General (${inherit.escalateAfter}).` : ''}`}
			>
				<Count label="Hand over after" values={ESCALATE_AFTER} value={value.escalateAfter ?? null} inherited={Boolean(inherit)} onChange={(escalateAfter) => set({ escalateAfter })} />
			</SettingRow>
		</>
	);
}
