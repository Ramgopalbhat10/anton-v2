import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { memo } from 'react';
import { ArrowRight } from '@/lib/icons';
import { Icon } from '@/components/kit/signal';
import { Heading, MORE } from '@/components/home/parts';
import { api } from '@/lib/api';
import { creditText } from '@/lib/format';

const SHOWN = 5;
const DAYS = 30;

/** The skills that wrote the most of what merged this month, as bars; hidden until a merged pull request credits one. */
export const TopSkills = memo(function TopSkills() {
	const insights = useQuery({ queryKey: ['skill-insights', DAYS], queryFn: () => api.skillInsights(DAYS), staleTime: 60_000 });
	const rows = (insights.data?.skills ?? []).filter((row) => row.credit > 0).slice(0, SHOWN);
	if (!rows.length) return null;
	const top = Math.max(...rows.map((row) => row.credit));
	return (
		<section aria-labelledby="top-skills">
			<Heading title="Skills that shipped" id="top-skills" aside={<span className="text-small text-(--text-3)">{DAYS} days</span>}>
				<Link to="/settings/$section" params={{ section: 'skills' }} search={{ tab: 'usage' }} className={MORE}>
					All skills <Icon icon={ArrowRight} size={12} />
				</Link>
			</Heading>
			<ol className="in-card m-0 flex list-none flex-col gap-2.5 px-4 py-3.5" aria-label="Build credit by skill, in merged pull requests' worth">
				{rows.map((row) => (
					<li key={row.skill} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-3 text-small">
						<span className="truncate text-(--text)">{row.skill}</span>
						<span aria-hidden className="h-2 rounded-full bg-(--bg-active)">
							<span className="block h-full rounded-full bg-(--accent)" style={{ width: `${Math.max(4, (100 * row.credit) / top)}%` }} />
						</span>
						<span className="in-num text-(--text-2)" title={`${row.mergedShaped} merged pull ${row.mergedShaped === 1 ? 'request' : 'requests'}, ${row.linesMerged} surviving lines`}>
							{creditText(row.credit)} PRs
						</span>
					</li>
				))}
			</ol>
		</section>
	);
});
