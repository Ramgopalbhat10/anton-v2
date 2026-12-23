import type { Machine } from '../../core/ports.ts';
import { quote, text } from '../../core/shell.ts';

// Pinned anoma.ly release archives. Never add a shim to the user's PATH or write into the checkout.
const version = '0.1.9';
const prepare = `set -eu
if command -v bgrep >/dev/null; then echo system; exit 0; fi
if test -x "$dest"; then exit 0; fi
case "$(uname -sm)" in
  'Linux x86_64')
    if grep -qw avx2 /proc/cpuinfo; then
      target=x64; sha=329abdc0d96467cb97d56cbfdc4f8c64dff051c97ae284deccbf1e81ac6d37fb
    else
      target=x64-baseline; sha=5978cab207bc2549862cc77b6cad35e3d65152338894b054bedbbc08f52f4802
    fi ;;
  'Linux aarch64') target=arm64; sha=ed2705dd278fcbf027e82de9860c0a25935fba0586cabb504ddf240d2f95bea4 ;;
  *) exit 1 ;;
esac
tmp=$(mktemp -d "$dest.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
url="https://anoma.ly/release/bgrep/files/$sha/bgrep-${version}-linux-$target.tar.gz"
if command -v curl >/dev/null; then
  curl -qfsSL --max-time 10 "$url" -o archive
else
  python3 -I -c 'import sys, urllib.request; urllib.request.urlretrieve(sys.argv[1], "archive")' "$url"
fi
echo "$sha  archive" | sha256sum -c --status
tar -xzf archive bgrep
chmod 755 bgrep
mv -f bgrep "$dest"`;

const installations = new WeakMap<Machine, Promise<string | null>>();

function binary(machine: Machine) {
	const existing = installations.get(machine);
	if (existing) return existing;
	const dest = `${machine.root}/.anton-bgrep-${version}`;
	const pending = machine.exec(`dest=${quote(dest)}\n${prepare}`, { plain: true, timeoutMs: 15_000 }).catch(() => null).then((result) => {
		if (result?.exitCode === 0) return text(result.stdout).trim() === 'system' ? 'bgrep' : dest;
		installations.delete(machine);
		return null;
	});
	installations.set(machine, pending);
	return pending;
}

export async function tryBgrep(machine: Machine, cwd: string, command: string, timeoutMs: number) {
	const executable = await binary(machine);
	if (!executable) return null;
	// A failed beta search must not look like an empty result just because head succeeded.
	const result = await machine.exec(`set -o pipefail\n${command}`, { cwd, plain: true, timeoutMs, env: { ANTON_BGREP: executable } }).catch(() => null);
	return result?.exitCode === 0 && !result.stderr ? result : null;
}
