import { createHash } from 'node:crypto';
import { desktopLayout, SCREEN } from '../../core/desktop.ts';
import { browserCommand } from '../../core/desktop-look.ts';
import { writeMachineFile } from '../../core/machine-fs.ts';
import type { DesktopControl, DesktopDriver, DesktopState, DesktopStepInput, DesktopWindow, Machine } from '../../core/ports.ts';
import { quote, run } from '../../core/shell.ts';

const MAX_CHANNELS = 32;
const MAX_SERVERS = 64;
const MAX_PREPARED = 64;

const WHEEL: Record<string, string> = { up: '4', down: '5', left: '6', right: '7' };

const AT_SPI_SCRIPT = `
import json, sys
MAX_DEPTH = 12
MAX_CONTROLS = 120
SW, SH = int(sys.argv[1]), int(sys.argv[2])
INTERACTIVE = {
  'push button': 'button',
  'toggle button': 'button',
  'menu item': 'menuitem',
  'check menu item': 'menuitemcheckbox',
  'radio menu item': 'menuitemradio',
  'check box': 'checkbox',
  'radio button': 'radio',
  'combo box': 'combobox',
  'page tab': 'tab',
  'text': 'textbox',
  'entry': 'textbox',
  'password text': 'textbox',
  'slider': 'slider',
  'spin button': 'spinbutton',
  'list item': 'listitem',
  'tree item': 'treeitem',
  'link': 'link',
}
def clamp(v, lo, hi):
  return max(lo, min(hi, int(round(v))))
def collect_gi():
  import gi
  gi.require_version('Atspi', '2.0')
  from gi.repository import Atspi
  desktop = Atspi.get_desktop(0)
  out = []
  def walk(node, depth):
    if depth > MAX_DEPTH or len(out) >= MAX_CONTROLS or node is None:
      return
    try:
      role_raw = node.get_role_name()
    except Exception:
      return
    role = INTERACTIVE.get(role_raw)
    if role:
      try:
        states_set = node.get_state_set()
        states = []
        showing = states_set.contains(Atspi.StateType.SHOWING)
        visible = states_set.contains(Atspi.StateType.VISIBLE)
        if showing and visible:
          if states_set.contains(Atspi.StateType.FOCUSED): states.append('focused')
          if states_set.contains(Atspi.StateType.CHECKED): states.append('checked')
          if not states_set.contains(Atspi.StateType.ENABLED): states.append('disabled')
          if states_set.contains(Atspi.StateType.SELECTED): states.append('selected')
          comp = node.get_component_iface()
          if comp is not None:
            ext = comp.get_extents(Atspi.CoordType.SCREEN)
            if ext.width > 0 and ext.height > 0:
              cx = clamp(ext.x + ext.width / 2, 0, SW - 1)
              cy = clamp(ext.y + ext.height / 2, 0, SH - 1)
              name = (node.get_name() or '').strip()
              val = ''
              if role_raw == 'password text':
                val = '[password]'
              elif role == 'textbox':
                ti = node.get_text_iface()
                if ti is not None:
                  n = min(ti.get_character_count(), 120)
                  if n > 0:
                    val = ti.get_text(0, n)
              if name or val or role in ('textbox', 'combobox', 'slider', 'spinbutton'):
                out.append({
                  'role': role,
                  'name': name[:120],
                  'x': cx,
                  'y': cy,
                  'width': int(ext.width),
                  'height': int(ext.height),
                  'states': states,
                  'value': val,
                })
      except Exception:
        pass
    try:
      count = node.get_child_count()
    except Exception:
      return
    for i in range(min(count, 80)):
      if len(out) >= MAX_CONTROLS:
        break
      try:
        walk(node.get_child_at_index(i), depth + 1)
      except Exception:
        continue
  active_app = None
  for i in range(desktop.get_child_count()):
    try:
      app = desktop.get_child_at_index(i)
      if app is None:
        continue
      for j in range(app.get_child_count()):
        win = app.get_child_at_index(j)
        if win and win.get_state_set().contains(Atspi.StateType.ACTIVE):
          active_app = win
          break
      if active_app is not None:
        break
    except Exception:
      continue
  if active_app is not None:
    walk(active_app, 0)
  return out
def collect_pyatspi():
  import pyatspi
  desktop = pyatspi.Registry.getDesktop(0)
  out = []
  def walk(node, depth):
    if depth > MAX_DEPTH or len(out) >= MAX_CONTROLS or node is None:
      return
    try:
      role_raw = node.getRoleName()
    except Exception:
      return
    role = INTERACTIVE.get(role_raw)
    if role:
      try:
        ss = node.getState()
        if ss.contains(pyatspi.STATE_SHOWING) and ss.contains(pyatspi.STATE_VISIBLE):
          states = []
          if ss.contains(pyatspi.STATE_FOCUSED): states.append('focused')
          if ss.contains(pyatspi.STATE_CHECKED): states.append('checked')
          if not ss.contains(pyatspi.STATE_ENABLED): states.append('disabled')
          if ss.contains(pyatspi.STATE_SELECTED): states.append('selected')
          comp = node.queryComponent()
          ext = comp.getExtents(pyatspi.DESKTOP_COORDS)
          if ext.width > 0 and ext.height > 0:
            cx = clamp(ext.x + ext.width / 2, 0, SW - 1)
            cy = clamp(ext.y + ext.height / 2, 0, SH - 1)
            name = (node.name or '').strip()
            val = ''
            if role_raw == 'password text':
              val = '[password]'
            elif role == 'textbox':
              try:
                ti = node.queryText()
                n = min(ti.characterCount, 120)
                if n > 0:
                  val = ti.getText(0, n)
              except Exception:
                pass
            if name or val or role in ('textbox', 'combobox', 'slider', 'spinbutton'):
              out.append({
                'role': role,
                'name': name[:120],
                'x': cx,
                'y': cy,
                'width': int(ext.width),
                'height': int(ext.height),
                'states': states,
                'value': val,
              })
      except Exception:
        pass
    try:
      count = node.childCount
    except Exception:
      return
    for i in range(min(count, 80)):
      if len(out) >= MAX_CONTROLS:
        break
      try:
        walk(node[i], depth + 1)
      except Exception:
        continue
  active_app = None
  for app in desktop:
    if app is None:
      continue
    try:
      for win in app:
        if win and win.getState().contains(pyatspi.STATE_ACTIVE):
          active_app = win
          break
      if active_app is not None:
        break
    except Exception:
      continue
  if active_app is not None:
    walk(active_app, 0)
  return out
try:
  print(json.dumps(collect_gi()))
except Exception:
  try:
    print(json.dumps(collect_pyatspi()))
  except Exception:
    print('[]')
`;

/** Persistent Node.js daemon inside the sandbox: runs xdotool/xprop/import without login shells and caches AT-SPI2 refs. */
const DAEMON_SERVER = `
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const [socketPath, display, portArg, version, homeDir, rootDir, browserCmd] = process.argv.slice(2);
const SCREEN_W = ${SCREEN.width};
const SCREEN_H = ${SCREEN.height};
const IDLE_MS = 15 * 60 * 1000;
const AT_SPI_SCRIPT = ${JSON.stringify(AT_SPI_SCRIPT)};
const WHEEL = ${JSON.stringify(WHEEL)};
const commandToken = crypto.randomBytes(24).toString('hex');
const tokenFile = socketPath.replace(/\\.sock$/, '.token');
try { fs.writeFileSync(tokenFile, commandToken, { mode: 0o600 }); } catch {}

let quit = null;
const idle = () => {
	clearTimeout(quit);
	quit = setTimeout(() => process.exit(0), IDLE_MS);
};
process.on('SIGTERM', () => {
	try { fs.rmSync(socketPath, { force: true }); } catch {}
	process.exit(0);
});

const env = { ...process.env, DISPLAY: display };
const refMap = new Map();
let lastFrameHash = null;

function execBin(bin, args, opts = {}) {
	return new Promise((resolve) => {
		execFile(bin, args, { env, encoding: opts.encoding ?? 'buffer', maxBuffer: 20 * 1024 * 1024, timeout: opts.timeout ?? 15000 }, (error, stdout, stderr) => {
			resolve({ error, stdout: stdout ?? (opts.encoding === 'utf8' ? '' : Buffer.alloc(0)), stderr: stderr ? String(stderr) : '' });
		});
	});
}

const within = (value, max) => Math.min(max - 1, Math.max(0, Math.round(Number(value) || 0)));

function resolvePoint(step) {
	if (step.ref && refMap.has(step.ref)) {
		const c = refMap.get(step.ref);
		return { x: within(c.x, SCREEN_W), y: within(c.y, SCREEN_H) };
	}
	if (typeof step.x === 'number' && typeof step.y === 'number') {
		return { x: within(step.x, SCREEN_W), y: within(step.y, SCREEN_H) };
	}
	return null;
}

async function xdotool(args) {
	const res = await execBin('xdotool', args, { encoding: 'utf8', timeout: 30000 });
	if (res.error) throw new Error(res.stderr.trim() || res.error.message);
	return res.stdout;
}

async function captureFrame(format) {
	const args = format === 'jpeg'
		? ['-silent', '-window', 'root', '-display', display, '-quality', '75', 'jpeg:-']
		: ['-silent', '-window', 'root', '-display', display, 'png:-'];
	const res = await execBin('import', args, { timeout: 15000 });
	if (res.error || !res.stdout || res.stdout.length === 0) {
		throw new Error('Could not capture the screen: ' + (res.stderr.trim() || (res.error && res.error.message) || 'empty image'));
	}
	const buf = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout);
	const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
	return { buffer: buf, hash };
}

async function runStep(step) {
	switch (step.action) {
		case 'look':
			return;
		case 'wait': {
			const ms = Math.min(Math.max(Number(step.ms) || 1000, 0), 15000);
			if (ms > 0) await new Promise((r) => setTimeout(r, ms));
			return;
		}
		case 'move': {
			const p = resolvePoint(step);
			if (!p) throw new Error('move needs a position or ref');
			await xdotool(['mousemove', String(p.x), String(p.y)]);
			return;
		}
		case 'click': {
			const p = resolvePoint(step);
			if (!p) throw new Error('click needs a position or ref');
			await xdotool(['mousemove', String(p.x), String(p.y), 'click', '1']);
			return;
		}
		case 'double_click': {
			const p = resolvePoint(step);
			if (!p) throw new Error('double_click needs a position or ref');
			await xdotool(['mousemove', String(p.x), String(p.y), 'click', '--repeat', '2', '--delay', '80', '1']);
			return;
		}
		case 'right_click': {
			const p = resolvePoint(step);
			if (!p) throw new Error('right_click needs a position or ref');
			await xdotool(['mousemove', String(p.x), String(p.y), 'click', '3']);
			return;
		}
		case 'drag': {
			const p = resolvePoint(step);
			if (!p || typeof step.toX !== 'number' || typeof step.toY !== 'number') throw new Error('drag needs start and end positions');
			await xdotool([
				'mousemove', String(p.x), String(p.y),
				'mousedown', '1',
				'sleep', '0.15',
				'mousemove', String(within(step.toX, SCREEN_W)), String(within(step.toY, SCREEN_H)),
				'sleep', '0.15',
				'mouseup', '1',
			]);
			return;
		}
		case 'type': {
			if (!step.text) throw new Error('type needs text');
			await xdotool(['type', '--delay', '12', '--', String(step.text)]);
			return;
		}
		case 'key': {
			const keys = String(step.keys || '').trim();
			if (!keys) throw new Error('key needs keys');
			await xdotool(['key', '--', ...keys.split(/\\s+/)]);
			return;
		}
		case 'scroll': {
			const clicks = Math.min(25, Math.max(1, Math.round(step.amount ?? 5)));
			const btn = WHEEL[step.direction || 'down'] || '5';
			const p = resolvePoint(step);
			const args = p ? ['mousemove', String(p.x), String(p.y)] : [];
			args.push('click', '--repeat', String(clicks), '--delay', '25', btn);
			await xdotool(args);
			return;
		}
		case 'open': {
			if (!step.url) throw new Error('open needs a url');
			const childEnv = { ...env, XDG_CONFIG_HOME: homeDir + '/config', XDG_DATA_HOME: homeDir + '/data', GTK_THEME: 'Adwaita:dark', GTK2_RC_FILES: homeDir + '/gtkrc-2.0', SHELL: homeDir + '/bin/anton-shell' };
			delete childEnv.ANTON_EXEC;
			const child = spawn(browserCmd, [String(step.url)], { cwd: rootDir, env: childEnv, detached: true, stdio: 'ignore' });
			child.unref();
			return;
		}
		case 'launch': {
			if (!step.command) throw new Error('launch needs a command');
			const childEnv = { ...env, XDG_CONFIG_HOME: homeDir + '/config', XDG_DATA_HOME: homeDir + '/data', GTK_THEME: 'Adwaita:dark', GTK2_RC_FILES: homeDir + '/gtkrc-2.0', SHELL: homeDir + '/bin/anton-shell' };
			delete childEnv.ANTON_EXEC;
			const child = spawn('bash', ['-lc', String(step.command)], { cwd: rootDir, env: childEnv, detached: true, stdio: 'ignore' });
			child.unref();
			return;
		}
		default:
			throw new Error('Unknown desktop action: ' + String(step.action));
	}
}

async function listWindows() {
	const activeRes = await execBin('xdotool', ['getactivewindow'], { encoding: 'utf8', timeout: 2000 });
	const activeId = activeRes.error ? '' : activeRes.stdout.trim();
	const activeTitleRes = activeId ? await execBin('xdotool', ['getwindowname', activeId], { encoding: 'utf8', timeout: 2000 }) : { error: true, stdout: '' };
	const activeTitle = activeTitleRes.error ? null : (activeTitleRes.stdout.trim() || null);
	const propRes = await execBin('xprop', ['-root', '_NET_CLIENT_LIST'], { encoding: 'utf8', timeout: 2000 });
	const ids = [];
	if (!propRes.error) {
		const m = propRes.stdout.match(/#\\s*(.+)$/);
		if (m) {
			for (const raw of m[1].split(',')) {
				const hex = raw.trim();
				if (/^0x[0-9a-fA-F]+$/.test(hex)) ids.push(String(parseInt(hex, 16)));
			}
		}
	}
	const windows = [];
	for (const id of ids.slice(0, 24)) {
		const [nameRes, geoRes] = await Promise.all([
			execBin('xdotool', ['getwindowname', id], { encoding: 'utf8', timeout: 1000 }),
			execBin('xdotool', ['getwindowgeometry', '--shell', id], { encoding: 'utf8', timeout: 1000 }),
		]);
		const title = nameRes.error ? '' : nameRes.stdout.trim();
		const geo = {};
		if (!geoRes.error) {
			for (const line of geoRes.stdout.split('\\n')) {
				const eq = line.indexOf('=');
				if (eq > 0) geo[line.slice(0, eq)] = Number(line.slice(eq + 1));
			}
		}
		windows.push({
			id,
			title,
			active: id === activeId,
			x: Number.isFinite(geo.X) ? geo.X : 0,
			y: Number.isFinite(geo.Y) ? geo.Y : 0,
			width: Number.isFinite(geo.WIDTH) ? geo.WIDTH : 0,
			height: Number.isFinite(geo.HEIGHT) ? geo.HEIGHT : 0,
		});
	}
	return { window: activeTitle, windows };
}

async function readAtSpi() {
	if (process.env.ANTON_DESKTOP_AT_SPI === '0') return [];
	const res = await execBin('python3', ['-c', AT_SPI_SCRIPT, String(SCREEN_W), String(SCREEN_H)], { encoding: 'utf8', timeout: 600 });
	if (res.error || !res.stdout.trim()) return [];
	try {
		const parsed = JSON.parse(res.stdout.trim());
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

async function inspectDesktop() {
	const [{ window, windows }, rawControls] = await Promise.all([listWindows(), readAtSpi()]);
	refMap.clear();
	const controls = rawControls.slice(0, 120).map((item, idx) => {
		const ref = 'c' + (idx + 1);
		const control = {
			ref,
			role: String(item.role || 'control'),
			name: String(item.name || ''),
			x: within(item.x, SCREEN_W),
			y: within(item.y, SCREEN_H),
			width: Math.max(0, Math.round(Number(item.width) || 0)),
			height: Math.max(0, Math.round(Number(item.height) || 0)),
			...(Array.isArray(item.states) && item.states.length ? { states: item.states.map(String) } : {}),
			...(item.value ? { value: String(item.value) } : {}),
		};
		refMap.set(ref, control);
		return control;
	});
	const lines = [];
	lines.push('Window: ' + (window || 'none'));
	if (windows.length) {
		lines.push('Windows: ' + windows.map((w) => (w.title || '(untitled)') + (w.active ? ' [active]' : '')).join(', '));
	}
	for (const c of controls) {
		const label = c.name ? ' "' + c.name.replace(/"/g, '\\\\"') + '"' : '';
		const states = c.states && c.states.length ? ' [' + c.states.join(', ') + ']' : '';
		const val = c.value ? ': ' + JSON.stringify(c.value) : '';
		lines.push('- ' + c.role + label + ' [ref=' + c.ref + '] (' + c.x + ', ' + c.y + ')' + states + val);
	}
	return { window, windows, controls, outline: lines.join('\\n') };
}

function defaultWaitMs(steps) {
	if (!steps.length) return 0;
	let max = 0;
	for (const s of steps) {
		if (s.action === 'open' || s.action === 'launch') max = Math.max(max, 1800);
		else if (s.action === 'click' || s.action === 'double_click' || s.action === 'right_click' || s.action === 'key' || s.action === 'drag' || s.action === 'scroll') max = Math.max(max, 450);
		else if (s.action === 'type') max = Math.max(max, 250);
	}
	return max;
}

let queue = Promise.resolve();
function handle(command) {
	const done = queue.then(async () => {
		idle();
		if (command.action === 'version') return { version, token: commandToken };
		if (command.action === 'screenshot') {
			const format = command.format === 'jpeg' ? 'jpeg' : 'png';
			const frame = await captureFrame(format);
			lastFrameHash = frame.hash;
			return { format, data: frame.buffer.toString('base64'), frameHash: frame.hash };
		}
		if (command.action === 'inspect') {
			return await inspectDesktop();
		}
		if (command.action === 'batch') {
			const steps = Array.isArray(command.steps) ? command.steps : [];
			const capture = command.capture || 'jpeg';
			const doInspect = command.inspect !== false;
			const waitMs = typeof command.waitForChangeMs === 'number' ? Math.max(0, Math.min(command.waitForChangeMs, 10000)) : defaultWaitMs(steps);
			const mutating = steps.some((s) => s.action !== 'look' && s.action !== 'wait');
			let beforeHash = lastFrameHash;
			if (mutating && !beforeHash && waitMs > 0) {
				try { beforeHash = (await captureFrame('jpeg')).hash; } catch {}
			}
			for (const step of steps) await runStep(step);
			let changed = false;
			let finalFrame = null;
			if (mutating && waitMs > 0) {
				const deadline = Date.now() + waitMs;
				while (Date.now() < deadline) {
					await new Promise((r) => setTimeout(r, 70));
					try {
						const probe = await captureFrame('jpeg');
						if (beforeHash && probe.hash !== beforeHash) {
							changed = true;
							// Wait one short settle interval after change is detected so quick animations finish.
							await new Promise((r) => setTimeout(r, 120));
							finalFrame = await captureFrame('jpeg');
							lastFrameHash = finalFrame.hash;
							break;
						}
						finalFrame = probe;
						lastFrameHash = probe.hash;
					} catch {
						break;
					}
				}
			}
			let pngBase64;
			let jpegBase64;
			if (capture === 'png') {
				const frame = await captureFrame('png');
				pngBase64 = frame.buffer.toString('base64');
				lastFrameHash = frame.hash;
				if (beforeHash && frame.hash !== beforeHash) changed = true;
			} else if (capture === 'jpeg') {
				const frame = finalFrame || (await captureFrame('jpeg'));
				jpegBase64 = frame.buffer.toString('base64');
				lastFrameHash = frame.hash;
				if (beforeHash && frame.hash !== beforeHash) changed = true;
			}
			const info = doInspect ? await inspectDesktop() : { window: null, windows: [], controls: [], outline: '' };
			return {
				...info,
				changed,
				frameHash: lastFrameHash,
				...(pngBase64 ? { pngBase64 } : {}),
				...(jpegBase64 ? { jpegBase64 } : {}),
			};
		}
		throw new Error('Unknown daemon command: ' + String(command.action));
	}).catch((error) => ({ problem: String((error && error.message) || error) }));
	queue = done.then(() => undefined, () => undefined);
	return done;
}

function wsFrame(opcode, payload) {
	const length = payload.length;
	let head;
	if (length < 126) head = Buffer.from([0x80 | opcode, length]);
	else if (length < 65536) head = Buffer.from([0x80 | opcode, 126, length >> 8, length & 255]);
	else {
		head = Buffer.alloc(10);
		head[0] = 0x80 | opcode;
		head[1] = 127;
		head.writeBigUInt64BE(BigInt(length), 2);
	}
	return Buffer.concat([head, payload]);
}

function listenCommandPort(port) {
	const srv = http.createServer((_req, res) => {
		res.statusCode = 426;
		res.end();
	});
	srv.on('upgrade', (request, socket) => {
		const key = request.headers['sec-websocket-key'];
		if (!key) return socket.destroy();
		const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
		socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
		socket.setNoDelay(true);
		let pending = Buffer.alloc(0);
		socket.on('data', (chunk) => {
			pending = Buffer.concat([pending, chunk]);
			while (pending.length >= 2) {
				const opcode = pending[0] & 15;
				const masked = (pending[1] & 128) !== 0;
				let length = pending[1] & 127;
				let at = 2;
				if (length === 126) {
					if (pending.length < 4) return;
					length = pending.readUInt16BE(2);
					at = 4;
				} else if (length === 127) {
					if (pending.length < 10) return;
					length = Number(pending.readBigUInt64BE(2));
					at = 10;
				}
				if (pending.length < at + (masked ? 4 : 0) + length) return;
				const mask = masked ? pending.subarray(at, at + 4) : null;
				if (masked) at += 4;
				const body = Buffer.from(pending.subarray(at, at + length));
				pending = pending.subarray(at + length);
				if (mask) for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
				if (opcode === 8) return socket.end(wsFrame(8, Buffer.alloc(0)));
				if (opcode === 9) {
					if (!socket.destroyed) socket.write(wsFrame(10, body));
					continue;
				}
				if (opcode !== 1) continue;
				let message;
				try { message = JSON.parse(body.toString('utf8')); } catch { continue; }
				if (!message || message.type !== 'command' || message.token !== commandToken) continue;
				idle();
				handle(message.body).then((result) => {
					if (!socket.destroyed) socket.write(wsFrame(1, Buffer.from(JSON.stringify({ type: 'result', id: message.id, body: result }))));
				});
			}
		});
		socket.on('error', () => {});
	});
	srv.on('error', (err) => console.error('Desktop daemon WS: ' + err.message));
	srv.listen(port, process.env.ANTON_SCREEN_BIND || '0.0.0.0');
}

fs.rmSync(socketPath, { force: true });
http.createServer((request, response) => {
	idle();
	let body = '';
	request.on('data', (chunk) => (body += chunk));
	request.on('end', () => {
		let command;
		try { command = JSON.parse(body); } catch { return response.end(JSON.stringify({ problem: 'Invalid JSON command' })); }
		handle(command).then((result) => response.end(JSON.stringify(result)));
	});
}).listen(socketPath, idle);
if (portArg) listenCommandPort(Number(portArg));
`;

/** Exits 4 when no desktop daemon is running. */
const DAEMON_CLIENT = `
const http = require('http');
const [socket, command] = process.argv.slice(2);
const request = http.request({ socketPath: socket, method: 'POST' }, (response) => {
	let body = '';
	response.on('data', (chunk) => (body += chunk));
	response.on('end', () => console.log(body));
});
request.on('error', (error) => {
	console.error(error.message);
	process.exit(error.code === 'ECONNREFUSED' || error.code === 'ENOENT' ? 4 : 1);
});
request.end(command);
`;

const SERVER_VERSION = createHash('sha256').update(DAEMON_SERVER).digest('hex').slice(0, 12);

function daemonFiles(machine: Machine) {
	const layout = desktopLayout(machine.root);
	return {
		layout,
		socket: `${layout.files}-daemon.sock`,
		pid: `${layout.files}-daemon.pid`,
		log: `${layout.files}-daemon.log`,
		token: `${layout.files}-daemon.token`,
		server: `${layout.files}-daemon-server.cjs`,
		client: `${layout.files}-daemon-client.cjs`,
	};
}

type Channel = { request: (body: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>; close: () => void };
class NotSent extends Error {}

function lruSet<K, V>(map: Map<K, V>, key: K, value: V, max: number, onEvict?: (k: K, v: V) => void) {
	map.delete(key);
	map.set(key, value);
	while (map.size > max) {
		const oldest = map.keys().next().value;
		if (oldest === undefined) break;
		const evicted = map.get(oldest)!;
		map.delete(oldest);
		onEvict?.(oldest, evicted);
	}
}

function lruAdd(set: Set<string>, key: string, max: number) {
	set.delete(key);
	set.add(key);
	while (set.size > max) {
		const oldest = set.values().next().value;
		if (oldest === undefined) break;
		set.delete(oldest);
	}
}

const prepared = new Set<string>();
const servers = new Map<string, string>();
const channels = new Map<string, Promise<Channel | null>>();
const machineKey = (machine: Machine) => `${machine.id}:${machine.root}`;

function dropChannel(key: string) {
	const open = channels.get(key);
	channels.delete(key);
	void open?.then((channel) => channel?.close()).catch(() => undefined);
}

export function dropDesktopDaemonState(key: string): void {
	prepared.delete(key);
	servers.delete(key);
	dropChannel(key);
}

export async function closeDesktopDaemon(machine: Machine): Promise<void> {
	const key = machineKey(machine);
	dropDesktopDaemonState(key);
	const { pid, socket, token } = daemonFiles(machine);
	await machine.exec(`
if [ -f ${pid} ]; then
  p=$(cat ${pid})
  kill "$p" 2>/dev/null || true
  for i in $(seq 1 20); do kill -0 "$p" 2>/dev/null || break; sleep 0.05; done
  kill -KILL "$p" 2>/dev/null || true
  rm -f ${pid}
fi
rm -f ${socket} ${token}`).catch(() => undefined);
}

async function connectChannel(machine: Machine, token: string): Promise<Channel | null> {
	const { layout } = daemonFiles(machine);
	const base = await machine.socketUrl?.(layout.daemonPort).catch(() => null);
	if (!base) return null;
	const url = new URL(base);
	url.searchParams.set('anton', 'command');
	const socket = new WebSocket(url.toString());
	const opened = await new Promise<boolean>((resolve) => {
		const timer = setTimeout(() => resolve(false), 4_000);
		socket.addEventListener('open', () => (clearTimeout(timer), resolve(true)), { once: true });
		socket.addEventListener('error', () => (clearTimeout(timer), resolve(false)), { once: true });
	});
	if (!opened) {
		socket.close();
		return null;
	}
	const waiting = new Map<number, { resolve: (body: unknown) => void; reject: (error: Error) => void }>();
	let next = 0;
	socket.addEventListener('message', (event) => {
		if (typeof event.data !== 'string') return;
		let message: { type?: string; id?: number; body?: unknown };
		try {
			message = JSON.parse(event.data);
		} catch {
			return;
		}
		if (message.type !== 'result' || typeof message.id !== 'number') return;
		waiting.get(message.id)?.resolve(message.body);
		waiting.delete(message.id);
	});
	socket.addEventListener('close', () => {
		for (const { reject } of waiting.values()) reject(new Error('The connection to the desktop daemon dropped during the step.'));
		waiting.clear();
	});
	return {
		request(body, signal) {
			if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new NotSent('not connected'));
			const id = ++next;
			return new Promise((resolve, reject) => {
				const timer = setTimeout(() => {
					waiting.delete(id);
					reject(new Error('The desktop daemon did not answer within 60 seconds.'));
				}, 60_000);
				const abort = () => {
					waiting.delete(id);
					reject(signal?.reason ?? new Error('The step was stopped.'));
				};
				signal?.addEventListener('abort', abort, { once: true });
				waiting.set(id, {
					resolve: (value) => (clearTimeout(timer), signal?.removeEventListener('abort', abort), resolve(value)),
					reject: (error) => (clearTimeout(timer), signal?.removeEventListener('abort', abort), reject(error)),
				});
				socket.send(JSON.stringify({ type: 'command', token, id, body }));
			});
		},
		close: () => socket.close(),
	};
}

async function prepare(machine: Machine, signal?: AbortSignal): Promise<boolean> {
	const key = machineKey(machine);
	if (prepared.has(key)) return true;
	const check = await machine.exec('command -v node >/dev/null && command -v xdotool >/dev/null && command -v import >/dev/null', { signal, plain: true });
	if (check.exitCode !== 0) return false;
	const files = daemonFiles(machine);
	await writeMachineFile(machine, files.client, new TextEncoder().encode(DAEMON_CLIENT));
	lruAdd(prepared, key, MAX_PREPARED);
	return true;
}

async function startDaemon(machine: Machine, signal?: AbortSignal): Promise<void> {
	const files = daemonFiles(machine);
	await writeMachineFile(machine, files.server, new TextEncoder().encode(DAEMON_SERVER));
	signal?.throwIfAborted();
	const cmd = [
		'env -u ANTON_EXEC setsid nohup node',
		quote(files.server),
		quote(files.socket),
		quote(files.layout.display),
		String(files.layout.daemonPort),
		quote(SERVER_VERSION),
		quote(files.layout.home),
		quote(files.layout.root),
		quote(browserCommand(files.layout)),
		`< /dev/null > ${quote(files.log)} 2>&1 & echo $! > ${quote(files.pid)};`,
		`for i in $(seq 1 40); do [ -S ${quote(files.socket)} ] && exit 0; sleep 0.1; done; cat ${quote(files.log)} >&2; exit 1`,
	].join(' ');
	await run(machine, cmd, { timeoutMs: 15_000, signal });
}

type DaemonAnswer = {
	problem?: string;
	version?: string;
	token?: string;
	window?: string | null;
	windows?: DesktopWindow[];
	outline?: string;
	controls?: DesktopControl[];
	changed?: boolean;
	frameHash?: string;
	pngBase64?: string;
	jpegBase64?: string;
	data?: string;
};

async function sendDaemon(machine: Machine, body: Record<string, unknown>, signal?: AbortSignal): Promise<DaemonAnswer> {
	const ok = await prepare(machine, signal);
	if (!ok) throw new Error('Desktop daemon unavailable');
	const key = machineKey(machine);
	const files = daemonFiles(machine);
	const sendOnce = (payload: Record<string, unknown>) =>
		machine.exec(`node ${quote(files.client)} ${quote(files.socket)} ${quote(JSON.stringify(payload))}`, { timeoutMs: 60_000, signal });

	const viaExec = async (payload: Record<string, unknown>): Promise<DaemonAnswer> => {
		let result = await sendOnce(payload);
		signal?.throwIfAborted();
		if (result.exitCode !== 0 && result.exitCode !== 4 && /Cannot find module/.test(result.stderr)) {
			prepared.delete(key);
			if (!(await prepare(machine, signal))) throw new Error('Desktop daemon unavailable');
			result = await sendOnce(payload);
		}
		if (result.exitCode === 4) {
			servers.delete(key);
			dropChannel(key);
			await startDaemon(machine, signal);
			result = await sendOnce(payload);
		}
		if (result.exitCode !== 0) throw new Error(`Desktop daemon failed: ${result.stderr.trim() || `exit ${result.exitCode}`}`);
		return JSON.parse(new TextDecoder().decode(result.stdout).trim()) as DaemonAnswer;
	};

	if (!servers.has(key)) {
		let running = await viaExec({ action: 'version' });
		if (running.version !== SERVER_VERSION) {
			await closeDesktopDaemon(machine);
			signal?.throwIfAborted();
			running = await viaExec({ action: 'version' });
		}
		lruSet(servers, key, running.version === SERVER_VERSION ? (running.token ?? '') : '', MAX_SERVERS);
	}

	const token = servers.get(key);
	if (token) {
		if (!channels.has(key)) {
			lruSet(channels, key, connectChannel(machine, token).catch(() => null), MAX_CHANNELS, (_k, evicted) => {
				void evicted.then((ch) => ch?.close()).catch(() => undefined);
			});
		}
		const channel = await channels.get(key);
		if (channel) {
			try {
				return (await channel.request(body, signal)) as DaemonAnswer;
			} catch (error) {
				dropChannel(key);
				if (!(error instanceof NotSent)) throw error;
			}
		}
	}
	return viaExec(body);
}

const sharedDriver: DesktopDriver = {
	name: 'desktop-daemon',
	async available(machine, signal) {
		try {
			return await prepare(machine, signal);
		} catch {
			return false;
		}
	},
	async act(machine, steps: DesktopStepInput[], options = {}): Promise<DesktopState> {
		const answer = await sendDaemon(
			machine,
			{
				action: 'batch',
				steps,
				capture: options.capture ?? 'jpeg',
				inspect: options.inspect ?? true,
				...(options.waitForChangeMs !== undefined ? { waitForChangeMs: options.waitForChangeMs } : {}),
			},
			options.signal,
		);
		if (answer.problem) throw new Error(answer.problem);
		return {
			window: answer.window ?? null,
			windows: answer.windows ?? [],
			outline: answer.outline ?? '',
			controls: answer.controls ?? [],
			changed: Boolean(answer.changed),
			frameHash: answer.frameHash,
			...(answer.pngBase64 ? { png: new Uint8Array(Buffer.from(answer.pngBase64, 'base64')) } : {}),
			...(answer.jpegBase64 ? { jpeg: new Uint8Array(Buffer.from(answer.jpegBase64, 'base64')) } : {}),
		};
	},
	async screenshot(machine, format, signal) {
		const answer = await sendDaemon(machine, { action: 'screenshot', format }, signal);
		if (answer.problem || !answer.data) throw new Error(answer.problem || 'Screenshot failed');
		return new Uint8Array(Buffer.from(answer.data, 'base64'));
	},
	close: (machine) => closeDesktopDaemon(machine),
};

export function desktopDaemonDriver(): DesktopDriver {
	return sharedDriver;
}
