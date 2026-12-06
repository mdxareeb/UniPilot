/**
 * WSL invocation helpers for the dev-environment orchestrator.
 *
 * Docker and the Supabase CLI live inside a WSL2 distro on this project's
 * Windows dev host. The distro is configurable (`UNIPILOT_WSL_DISTRO`, default
 * `kali-linux`), but the commands are always executed as root because the
 * distro's docker socket is root-only — the same reason `backend/package.json`
 * runs its `db:*` scripts through `wsl -d kali-linux -u root`.
 */

/** `wsl.exe` argument list: `-d <distro> [-u root] -e <command...>`. */
export function wslExecArgs({ distro, root = true, command }) {
  return [
    "-d",
    distro,
    ...(root ? ["-u", "root"] : []),
    "-e",
    ...command,
  ];
}
