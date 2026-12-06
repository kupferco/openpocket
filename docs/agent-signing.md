# Signed agent updates (OP #724)

The agent on a machine updates itself from OpenPocket (`<url>/agent.tgz`). It installs an update only when the agent file carries an
Ed25519 signature from a key listed in `TRUSTED_KEYS` in `apps/agent/openpocket-agent.mjs`. The private key stays on your own computer,
never on the server, GitHub or CI, so a compromised OpenPocket can serve a file but cannot sign one: machines refuse it.
The signature covers the version and the SHA-256 of `openpocket-agent.mjs`. It protects the agent software's own updates, not tasks.
The first install (`npx -y <url>/agent.tgz pair`) is still trusted from the address you copied it from.

An agent with no key in `TRUSTED_KEYS` refuses every update (it logs why). Agents older than 1.12.0 do not check signatures; reinstall them.

## One-time setup

1. `node scripts/agent-sign.mjs keygen ~/keys/openpocket-agent.pem`. Back the file up somewhere safe, offline.
2. Paste the printed public key into `TRUSTED_KEYS`, bump `VERSION` (agent file and `package.json`), then sign (below). Machines on 1.12.0 without a key
   cannot take this release: reinstall them once with the install command from the Machines page.

## Each release

1. Change the agent, bump the version in `openpocket-agent.mjs` and `package.json`.
2. `node scripts/agent-sign.mjs sign ~/keys/openpocket-agent.pem` writes `apps/agent/signature.json`. Commit it with the agent file.
3. `node scripts/agent-sign.mjs verify` checks it. The build warns when the signature does not match the file; the agent refuses such an update.
   Any edit to the agent file (even by a coding session) needs signing again before it reaches machines.

## Rotating the key

1. `keygen` a new key. Release N: `TRUSTED_KEYS = [old, new]`, signed with the OLD key. Wait until your machines have updated (Machines page shows versions).
2. Release N+1: `TRUSTED_KEYS = [new]`, signed with the new key. Destroy the old private key.
3. Lost or leaked private key: machines cannot be updated remotely by a key they still trust. Generate a new key and reinstall each machine
   with the install command (the pairing code gives a fresh agent with the new key list).
