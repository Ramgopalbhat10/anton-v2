import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Btn, Spinner, Switch } from '@/components/kit/signal';
import { api } from '@/lib/api';
import { Block, PageHeading, SaveState, SettingRow } from './parts';

const key = ['advanced-settings'];

export function AdvancedPage() {
	const client = useQueryClient();
	const settings = useQuery({ queryKey: key, queryFn: api.advancedSettings });
	const current = settings.data;
	const save = useMutation({
		mutationFn: api.saveAdvancedSettings,
		onMutate: () => client.cancelQueries({ queryKey: key }),
		onSuccess: (saved) => client.setQueryData(key, saved),
	});
	return (
		<>
			<PageHeading title="Advanced">Changes apply to all tasks, including those already running.</PageHeading>
			<Block title="Beta features">
				{current ? (
					<SettingRow
						title="Search with bgrep"
						help="Use bgrep to find files and text in active workspaces. If it’s unavailable, Anton uses the usual search tools."
						info="On Linux, Anton downloads bgrep on the first search if needed. This doesn’t change terminal commands or searches before a workspace starts."
					>
						<Switch
							className="min-h-8"
							checked={save.isPending ? save.variables.bgrep : current.bgrep}
							disabled={save.isPending}
							onChange={(bgrep) => save.mutate({ ...current, bgrep })}
							label={<span className="sr-only">Search with bgrep</span>}
						/>
					</SettingRow>
				) : settings.error ? (
					<SettingRow title="Couldn’t load beta features" help={settings.error.message}>
						<Btn onClick={() => void settings.refetch()}>Retry</Btn>
					</SettingRow>
				) : <Spinner size={12} />}
			</Block>
			<div aria-live="polite"><SaveState pending={save.isPending} success={save.isSuccess} error={save.error} /></div>
		</>
	);
}
