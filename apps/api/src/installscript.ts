// The one-line install (OP #513): `curl -fsSL <url>/runner/install.sh | sh -s -- <pairing code>`. Downloads the agent
// from this OpenPocket (one file, no packages), pairs it and sets it to start by itself. Needs only Node 22+.
export const installScript = (url: string): string => `#!/bin/sh
set -e
CODE="$1"
[ -n "$CODE" ] || { echo "Usage: curl -fsSL ${url}/runner/install.sh | sh -s -- <pairing code>"; exit 1; }
command -v node >/dev/null 2>&1 || { echo "OpenPocket's agent needs Node.js 22 or newer: https://nodejs.org"; exit 1; }
DIR="$HOME/.openpocket"
mkdir -p "$DIR"
curl -fsSL "${url}/runner/agent.mjs" -o "$DIR/agent.mjs"
exec node "$DIR/agent.mjs" pair --url "${url}" --code "$CODE"
`;
