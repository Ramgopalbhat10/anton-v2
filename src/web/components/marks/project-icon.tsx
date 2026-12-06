import {
	Activity,
	Anchor,
	Atom,
	BookOpen,
	Bot,
	Box,
	Boxes,
	Brain,
	Briefcase,
	Bug,
	Building2,
	Calendar,
	Camera,
	ChartColumn,
	Cloud,
	Code,
	Compass,
	Cpu,
	CreditCard,
	Database,
	FileText,
	Flag,
	FlaskConical,
	Flame,
	Folder,
	Gamepad2,
	Gauge,
	GitBranch,
	Globe,
	GraduationCap,
	Hammer,
	HeartPulse,
	Image,
	KeyRound,
	Languages,
	Layers,
	LayoutDashboard,
	Leaf,
	Lightbulb,
	Lock,
	type IconComponent,
	Mail,
	Map as MapIcon,
	Megaphone,
	MessageSquare,
	Monitor,
	Package,
	Palette,
	PenTool,
	Plug,
	Puzzle,
	Radar,
	Receipt,
	Rocket,
	Scale,
	Server,
	Shield,
	ShoppingCart,
	Smartphone,
	Sparkles,
	Store,
	Target,
	Telescope,
	Terminal,
	Trophy,
	Truck,
	Users,
	Wallet,
	Webhook,
	Workflow,
	Wrench,
	Zap,
} from '@/lib/icons';
import { cn } from '@/lib/utils';

/* Saved as "<icon>" or "<icon>:<tint>" ("rocket:violet"); anything else (an old emoji, a removed icon) draws the project's initial. */

export type ProjectIconEntry = { key: string; icon: IconComponent; label: string; words: string };

export const PROJECT_ICONS: ProjectIconEntry[] = [
	{ key: 'folder', icon: Folder, label: 'Folder', words: 'general misc files' },
	{ key: 'rocket', icon: Rocket, label: 'Rocket', words: 'launch release ship deploy' },
	{ key: 'flag', icon: Flag, label: 'Flag', words: 'milestone goal release' },
	{ key: 'target', icon: Target, label: 'Target', words: 'goal okr focus' },
	{ key: 'compass', icon: Compass, label: 'Compass', words: 'onboarding explore discovery' },
	{ key: 'map', icon: MapIcon, label: 'Map', words: 'roadmap plan route' },
	{ key: 'workflow', icon: Workflow, label: 'Workflow', words: 'automation pipeline process ci' },
	{ key: 'layers', icon: Layers, label: 'Layers', words: 'platform stack architecture' },
	{ key: 'boxes', icon: Boxes, label: 'Boxes', words: 'monorepo packages modules' },
	{ key: 'package', icon: Package, label: 'Package', words: 'library sdk npm dependency' },
	{ key: 'box', icon: Box, label: 'Box', words: 'service component' },
	{ key: 'puzzle', icon: Puzzle, label: 'Puzzle', words: 'plugin extension integration' },
	{ key: 'plug', icon: Plug, label: 'Plug', words: 'integration connector api' },
	{ key: 'webhook', icon: Webhook, label: 'Webhook', words: 'events api hooks' },
	{ key: 'code', icon: Code, label: 'Code', words: 'refactor cleanup engineering' },
	{ key: 'terminal', icon: Terminal, label: 'Terminal', words: 'cli tooling scripts' },
	{ key: 'git-branch', icon: GitBranch, label: 'Branch', words: 'git migration upgrade' },
	{ key: 'bug', icon: Bug, label: 'Bug', words: 'fix bugs triage issues' },
	{ key: 'wrench', icon: Wrench, label: 'Wrench', words: 'maintenance chores fix' },
	{ key: 'hammer', icon: Hammer, label: 'Hammer', words: 'build construct' },
	{ key: 'flask', icon: FlaskConical, label: 'Flask', words: 'experiment test research lab' },
	{ key: 'gauge', icon: Gauge, label: 'Gauge', words: 'performance speed metrics' },
	{ key: 'zap', icon: Zap, label: 'Zap', words: 'fast performance energy' },
	{ key: 'activity', icon: Activity, label: 'Activity', words: 'monitoring observability health' },
	{ key: 'chart', icon: ChartColumn, label: 'Chart', words: 'analytics data reports' },
	{ key: 'dashboard', icon: LayoutDashboard, label: 'Dashboard', words: 'admin console panel' },
	{ key: 'database', icon: Database, label: 'Database', words: 'data schema storage sql' },
	{ key: 'server', icon: Server, label: 'Server', words: 'backend infra hosting' },
	{ key: 'cloud', icon: Cloud, label: 'Cloud', words: 'infra aws hosting deploy' },
	{ key: 'cpu', icon: Cpu, label: 'Chip', words: 'compute hardware ml' },
	{ key: 'globe', icon: Globe, label: 'Globe', words: 'web website site i18n' },
	{ key: 'monitor', icon: Monitor, label: 'Monitor', words: 'desktop frontend ui' },
	{ key: 'smartphone', icon: Smartphone, label: 'Phone', words: 'mobile ios android app' },
	{ key: 'palette', icon: Palette, label: 'Palette', words: 'design theme ui brand' },
	{ key: 'pen-tool', icon: PenTool, label: 'Pen', words: 'design illustration' },
	{ key: 'image', icon: Image, label: 'Image', words: 'media assets photos' },
	{ key: 'camera', icon: Camera, label: 'Camera', words: 'media video capture' },
	{ key: 'book-open', icon: BookOpen, label: 'Book', words: 'docs documentation guide readme' },
	{ key: 'file-text', icon: FileText, label: 'Document', words: 'docs spec content writing' },
	{ key: 'languages', icon: Languages, label: 'Languages', words: 'i18n translation localization' },
	{ key: 'shield', icon: Shield, label: 'Shield', words: 'security compliance audit' },
	{ key: 'lock', icon: Lock, label: 'Lock', words: 'auth security privacy' },
	{ key: 'key', icon: KeyRound, label: 'Key', words: 'auth login sso credentials' },
	{ key: 'scale', icon: Scale, label: 'Scale', words: 'legal compliance policy' },
	{ key: 'credit-card', icon: CreditCard, label: 'Card', words: 'billing payments stripe' },
	{ key: 'wallet', icon: Wallet, label: 'Wallet', words: 'finance billing money' },
	{ key: 'receipt', icon: Receipt, label: 'Receipt', words: 'invoices billing orders' },
	{ key: 'shopping-cart', icon: ShoppingCart, label: 'Cart', words: 'shop ecommerce checkout' },
	{ key: 'store', icon: Store, label: 'Store', words: 'shop marketplace commerce' },
	{ key: 'truck', icon: Truck, label: 'Truck', words: 'shipping delivery logistics' },
	{ key: 'users', icon: Users, label: 'People', words: 'team accounts customers community' },
	{ key: 'message', icon: MessageSquare, label: 'Message', words: 'chat support feedback' },
	{ key: 'mail', icon: Mail, label: 'Mail', words: 'email newsletter notifications' },
	{ key: 'megaphone', icon: Megaphone, label: 'Megaphone', words: 'marketing announcement growth' },
	{ key: 'calendar', icon: Calendar, label: 'Calendar', words: 'schedule planning sprint' },
	{ key: 'briefcase', icon: Briefcase, label: 'Briefcase', words: 'business client work' },
	{ key: 'building', icon: Building2, label: 'Building', words: 'company enterprise org' },
	{ key: 'graduation', icon: GraduationCap, label: 'Cap', words: 'learning education course' },
	{ key: 'bot', icon: Bot, label: 'Bot', words: 'ai agent automation llm' },
	{ key: 'brain', icon: Brain, label: 'Brain', words: 'ai ml model research' },
	{ key: 'sparkles', icon: Sparkles, label: 'Sparkles', words: 'ai new feature magic' },
	{ key: 'lightbulb', icon: Lightbulb, label: 'Idea', words: 'ideas prototype brainstorm' },
	{ key: 'atom', icon: Atom, label: 'Atom', words: 'react science core' },
	{ key: 'radar', icon: Radar, label: 'Radar', words: 'scanning detection tracking' },
	{ key: 'telescope', icon: Telescope, label: 'Telescope', words: 'research explore spike' },
	{ key: 'heart-pulse', icon: HeartPulse, label: 'Pulse', words: 'health uptime reliability' },
	{ key: 'flame', icon: Flame, label: 'Flame', words: 'hotfix incident urgent' },
	{ key: 'leaf', icon: Leaf, label: 'Leaf', words: 'green sustainability cleanup' },
	{ key: 'anchor', icon: Anchor, label: 'Anchor', words: 'stable core foundation' },
	{ key: 'trophy', icon: Trophy, label: 'Trophy', words: 'win achievement goals' },
	{ key: 'gamepad', icon: Gamepad2, label: 'Game', words: 'games fun play' },
];

const BY_KEY = new Map(PROJECT_ICONS.map((entry) => [entry.key, entry]));

export const ICON_TINTS = [
	{ key: 'cyan', label: 'Cyan', color: '#3fb6d8' },
	{ key: 'violet', label: 'Violet', color: '#a78bfa' },
	{ key: 'amber', label: 'Amber', color: '#e3a63f' },
	{ key: 'green', label: 'Green', color: '#35c88a' },
	{ key: 'pink', label: 'Pink', color: '#f472b6' },
	{ key: 'gray', label: 'Gray', color: 'var(--text-2)' },
] as const;

export type IconTint = (typeof ICON_TINTS)[number]['key'];

export const tintColor = (tint: string) => ICON_TINTS.find((item) => item.key === tint)?.color ?? ICON_TINTS[0].color;

/** The colour a project's mark is drawn in, for tinting what belongs to it; the accent when it has no icon. */
export function iconTint(value: string | null | undefined): string {
	const parsed = parseIcon(value);
	return parsed ? tintColor(parsed.tint) : 'var(--accent)';
}

export function parseIcon(value: string | null | undefined): { entry: ProjectIconEntry; tint: IconTint } | null {
	const [key, tint] = (value ?? '').split(':');
	const entry = key ? BY_KEY.get(key) : undefined;
	if (!entry) return null;
	return { entry, tint: ICON_TINTS.some((item) => item.key === tint) ? (tint as IconTint) : 'cyan' };
}

export const iconValue = (key: string, tint: IconTint) => (tint === 'cyan' ? key : `${key}:${tint}`);

export function ProjectIcon({ value, name, size = 24, className }: { value: string | null | undefined; name: string; size?: number; className?: string }) {
	const parsed = parseIcon(value);
	if (!parsed) {
		return (
			<span
				aria-hidden
				className={cn('inline-flex shrink-0 items-center justify-center font-medium leading-none text-(--accent-text)', className)}
				style={{ width: size, height: size, fontSize: Math.round(size * 0.6) }}
			>
				{name.trim().charAt(0).toUpperCase() || 'P'}
			</span>
		);
	}
	return (
		<parsed.entry.icon
			aria-hidden
			data-icon={parsed.entry.key}
			size={size}
			strokeWidth={1.5}
			className={cn('shrink-0', className)}
			style={{ color: tintColor(parsed.tint) }}
		/>
	);
}
