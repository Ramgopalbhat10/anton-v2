import { useEffect, useState } from 'react';
import { Icon } from '@/components/kit/signal';
import { Check, Copy } from '@/lib/icons';

export function SkillCommand({ name, inactive }: { name: string; inactive?: string }) {
	const [result, setResult] = useState('');
	useEffect(() => {
		if (!result) return;
		const timer = setTimeout(() => setResult(''), 1600);
		return () => clearTimeout(timer);
	}, [result]);
	const command = `/${name}`;
	async function copy() {
		try {
			await navigator.clipboard.writeText(command);
			setResult('Copied');
		} catch {
			setResult('Copy failed');
		}
	}
	return (
		<button type="button" onClick={copy} disabled={!!inactive} title={inactive ?? `Copy ${command}`} aria-label={`Copy ${command}`}
			className="relative inline-flex h-6 min-w-0 max-w-full items-center gap-1 rounded-control border border-(--line-strong) bg-(--bg-hover) px-2 font-mono text-micro text-(--text-2) focus-visible:outline-hidden enabled:hover:bg-(--accent-soft) enabled:hover:text-(--accent-text) focus-visible:shadow-(--focus) disabled:text-(--text-3) disabled:line-through">
			<span className="truncate" aria-live="polite">{result || command}</span>
			{!inactive && <Icon icon={result === 'Copied' ? Check : Copy} size={11} />}
		</button>
	);
}
