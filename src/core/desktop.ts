import { createHash } from 'node:crypto';
import { lookEnv, writeLook } from './desktop-look.ts';

// Shell only, so it runs the same in every provider's machine.

/** The Modal image has them; an older machine installs them on first use. */
export const DESKTOP_PACKAGES = [
	'tigervnc-standalone-server',
	'websockify',
	'openbox',
	'xdotool',
	'imagemagick',
	'x11-utils',
	'x11-xserver-utils',
	'xterm',
	'fonts-dejavu-core',
	'tint2',
	'pcmanfm',
	'lxterminal',
	// Mousepad warns in red across every window when run as root, as the sandbox does.
	'l3afpad',
	'papirus-icon-theme',
	// Adwaita's dark theme for GTK 2 apps (GTK 3 has it built in).
	'gnome-themes-extra',
	'librsvg2-common',
	'librsvg2-bin',
	'fonts-inter',
	'at-spi2-core',
];

export const DESKTOP_TOOLS = ['Xvnc', 'websockify', 'openbox', 'xdotool', 'import', 'xdpyinfo', 'xsetroot', 'tint2', 'pcmanfm', 'lxterminal', 'l3afpad', 'rsvg-convert'];

export const SELKIES_VERSION = '2.3.2';

/** Best-effort Selkies 2.3.2 .deb install for Linux sandboxes; machines without it fall back to openbox + xdotool. */
export const selkiesInstallCommand = () =>
	`arch=$(dpkg --print-architecture) && curl -fsSL "https://github.com/selkies-project/selkies/releases/download/${SELKIES_VERSION}/selkies-${SELKIES_VERSION}-\${arch}.deb" -o /tmp/selkies.deb && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /tmp/selkies.deb && rm -rf /tmp/selkies.deb /var/lib/apt/lists/* || true`;

export const SCREEN = { width: 1280, height: 800 } as const;

export type DesktopLayout = {
	display: string;
	/** Reached only from inside the machine. */
	vncPort: number;
	socketPort: number;
	/** 8000 + n — kept clear of browserLivePort (socketPort + 1000 = 7000 + n). */
	selkiesPort: number;
	files: string;
	home: string;
	root: string;
};

/** Named by the machine, as local machines share this computer's displays and ports. */
export function desktopLayout(root: string): DesktopLayout {
	const n = 10 + (createHash('sha256').update(root).digest().readUInt32BE(0) % 400);
	return { display: `:${n}`, vncPort: 5900 + n, socketPort: 6000 + n, selkiesPort: 8000 + n, files: `/tmp/anton-desktop-${n}`, home: `/tmp/anton-desktop-${n}.d`, root };
}

/** The desktop's processes must outlive the command that started them: Anton stops a command's processes by the tag in their environment. */
const detach = (command: string, log: string) => `env -u ANTON_EXEC setsid nohup ${command} > ${log} 2>&1 < /dev/null &`;

/** Installs what is missing when it can (root with apt), else exits 3 saying what is needed. */
export const ENSURE_DESKTOP = `
need=""
for tool in ${DESKTOP_TOOLS.join(' ')}; do command -v $tool >/dev/null || need=1; done
[ -z "$need" ] && exit 0
if [ "$(id -u)" = 0 ] && command -v apt-get >/dev/null; then
	(apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ${DESKTOP_PACKAGES.join(' ')}) > /tmp/anton-desktop-install.log 2>&1 && exit 0
	tail -n 20 /tmp/anton-desktop-install.log >&2
fi
echo "The computer needs ${DESKTOP_PACKAGES.join(', ')} in the sandbox." >&2
exit 3
`;

export const desktopEnv = (layout: DesktopLayout) => `DISPLAY=${layout.display} ${lookEnv(layout)}`;

export const desktopRunning = ({ display, socketPort }: DesktopLayout) =>
	`DISPLAY=${display} xdpyinfo >/dev/null 2>&1 && (exec 3<>/dev/tcp/127.0.0.1/${socketPort}) 2>/dev/null`;

export const selkiesRunning = ({ files, selkiesPort }: DesktopLayout) =>
	`[ -f ${files}-selkies.pid ] && kill -0 "$(cat ${files}-selkies.pid)" 2>/dev/null && (exec 3<>/dev/tcp/127.0.0.1/${selkiesPort}) 2>/dev/null`;

export function stopDesktop({ display, files }: DesktopLayout): string {
	return `
for name in selkies socket panel icons wm x; do [ -f ${files}-$name.pid ] && kill "$(cat ${files}-$name.pid)" 2>/dev/null; rm -f ${files}-$name.pid; done
rm -f ${files}-selkies.token
for i in $(seq 1 50); do DISPLAY=${display} xdpyinfo >/dev/null 2>&1 || exit 0; sleep 0.1; done
`;
}

/** The socket listens on ANTON_SCREEN_BIND when set (a local machine), else on every address, where only the provider's authenticated way in reaches it. */
export function startDesktop(layout: DesktopLayout): string {
	const { display, vncPort, socketPort, selkiesPort, files, root } = layout;
	const n = display.slice(1);
	const { width, height } = SCREEN;
	const env = desktopEnv(layout);
	return `
${desktopRunning(layout)} && exit 0
for name in selkies x wm panel icons socket; do [ -f ${files}-$name.pid ] && kill "$(cat ${files}-$name.pid)" 2>/dev/null; done
rm -f ${files}-selkies.token
rm -f /tmp/.X${n}-lock /tmp/.X11-unix/X${n}
${writeLook(layout, SCREEN)}
cd '${root}' 2>/dev/null || cd /
${detach(`Xvnc ${display} -geometry ${width}x${height} -depth 24 -SecurityTypes None -localhost -rfbport ${vncPort} -AlwaysShared -AcceptSetDesktopSize=0`, `${files}-x.log`)}
echo $! > ${files}-x.pid
for i in $(seq 1 100); do DISPLAY=${display} xdpyinfo >/dev/null 2>&1 && break; sleep 0.1; done
DISPLAY=${display} xdpyinfo >/dev/null 2>&1 || { tail -n 20 ${files}-x.log >&2; exit 1; }
DISPLAY=${display} xsetroot -solid '#0A0A0B' 2>/dev/null
if command -v selkies >/dev/null 2>&1; then
	if [ ! -s ${files}-selkies.token ]; then
		umask 077
		(openssl rand -hex 24 2>/dev/null || od -An -tx1 -N24 /dev/urandom | tr -d ' \n') > ${files}-selkies.token
		chmod 600 ${files}-selkies.token
	fi
	selkies_token=$(cat ${files}-selkies.token)
	# Selkies refuses to start if both --addr and --public are passed.
	if [ -n "\${ANTON_SCREEN_BIND:-}" ]; then selkies_bind="--addr=\${ANTON_SCREEN_BIND}"; else selkies_bind="--public"; fi
	${env} SELKIES_COMPUTER_USE_TOKEN="$selkies_token" ${detach(`selkies --mode=websockets --port=${selkiesPort} $selkies_bind --enable-basic-auth=false --enable-https=false --use-cpu --auto-gpu=false --audio-enabled=false --manual-resolution --manual-width=${width} --manual-height=${height} --enable-resize=false --ui-show-sidebar=false --frame-ancestors=* --allowed-origins=* --wm --pelorus`, `${files}-selkies.log`)}
	echo $! > ${files}-selkies.pid
	for i in $(seq 1 50); do (exec 3<>/dev/tcp/127.0.0.1/${selkiesPort}) 2>/dev/null && break; sleep 0.1; done
fi
if [ ! -f ${files}-selkies.pid ] || ! kill -0 "$(cat ${files}-selkies.pid)" 2>/dev/null; then
	rm -f ${files}-selkies.pid ${files}-selkies.token
	${env} ${detach('openbox', `${files}-wm.log`)}
	echo $! > ${files}-wm.pid
fi
${env} ${detach('pcmanfm --desktop --profile anton', `${files}-icons.log`)}
echo $! > ${files}-icons.pid
${env} ${detach('tint2', `${files}-panel.log`)}
echo $! > ${files}-panel.pid
${detach(`websockify "\${ANTON_SCREEN_BIND:-0.0.0.0}:${socketPort}" 127.0.0.1:${vncPort}`, `${files}-socket.log`)}
echo $! > ${files}-socket.pid
for i in $(seq 1 100); do (exec 3<>/dev/tcp/127.0.0.1/${socketPort}) 2>/dev/null && exit 0; sleep 0.1; done
tail -n 20 ${files}-socket.log >&2
exit 1
`;
}
