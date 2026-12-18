/**
 * Environment variables that a sandbox or a shared resource may not set. Factory starts their containers with
 * the host's `docker` CLI, and that process gets their variables too (`-e NAME` reads the value from it), so
 * these names would change the Docker client or the process itself: which daemon, which credentials, which
 * proxy.
 */
const RESERVED =
  /^(?:DOCKER_|BUILDKIT_|COMPOSE_|LD_|DYLD_)|^(?:PATH|HOME|TMPDIR|USER|SHELL|SSH_AUTH_SOCK|HTTPS?_PROXY|NO_PROXY|ALL_PROXY)$/iu;

export const isReservedEnv = (name: string) => RESERVED.test(name);

export const RESERVED_ENV_MESSAGE =
  "This name is for the host: DOCKER_*, BUILDKIT_*, COMPOSE_*, LD_*, DYLD_*, PATH, HOME, TMPDIR, USER, SHELL, SSH_AUTH_SOCK and the proxy variables cannot be set.";
