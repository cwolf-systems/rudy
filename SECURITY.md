# Security

rudy reads AI agent transcripts, which hold code, architecture and business context. It is
built so that none of that leaves the machine it runs on.

## What rudy does

- **Reads** the transcript folder you point it at (by default `~/.claude/projects`), and nothing
  else of yours.
- **Prints** totals and file names only, never transcript content, as text or JSON.
- **Writes** only under `$RUDY_HOME/work/` (default `~/.rudy/work/`), one private folder per run
  (mode 0700), removed when the run ends. It removes only folders it made and recorded as its own.
- **Sends nothing.** Every command locks the network in-process before it starts (see
  [DESIGN.md](DESIGN.md#local-security) for exactly what is blocked and what is not: native code
  loaded before the lock is out of its reach, and the OS sandbox is not built yet).
- Has **no runtime dependencies**.

## Reporting a vulnerability

Please report privately, through GitHub's private vulnerability reporting on this repository
(the Security tab, "Report a vulnerability"), rather than in a public issue. Include the version
(`rudy --version`), your platform and the steps to reproduce. Do not attach real transcripts;
a hand-made record that shows the problem is enough.

Especially in scope: any way rudy sends data off the machine despite the lock, prints
transcript content, or deletes or writes files outside its own work folders.

Only the latest commit on `main` is supported while rudy is at v0.x.
