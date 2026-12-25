# Security policy

## Supported versions

This project is pre-1.0. Only the latest commit on the default branch is supported.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use your hosting provider's private vulnerability reporting for this repository if it is enabled, or contact the maintainers privately through the address listed on the repository profile. Include:

- what you found and where (file and line if you can),
- how to reproduce it,
- the impact you think it has.

Expect an acknowledgement within a week. There is no bug bounty.

## Threat model in short

- The cockpit is a localhost tool. It binds to `127.0.0.1`, rejects cross-site browser writes and foreign Host headers, and has no authentication. Anything able to reach `127.0.0.1:8444` can run agents, change the permission mode and restart the service, so shared hosts are unsafe. Exposing it to an untrusted network is out of scope and unsafe.
- Agents run with the permissions you give them in `cockpit/config/agent-permissions.json`. That file is deny-by-default for outward actions, spend, secret reads and cross-repo writes, but arg matching on shell commands is imperfect. Treat it as defense in depth, not a sandbox.
- Hooks are guards, not walls. They fail open on error by design.
- The memory writer confines writes to configured memory folders and snapshots a file before an update. A poisoned proposal pointing outside those folders is refused.
- Secrets live in `config/keys.env`, which is gitignored. The cockpit config API masks secret-looking keys when it lists them.

See `docs/SAFETY-MODEL.md` for the full design.

## If you find a leaked secret in the history

Rotate the credential first, then report it. Do not rely on deleting the file.
