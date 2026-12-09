/**
 * Types for `scripts/console-env.mjs`, which is plain JavaScript on purpose.
 *
 * The operator scripts run as a bare `node` process with no build step — that is the
 * point of them, since the one that mints a sign-in link has to work on a laptop when
 * nothing else does. So the module is `.mjs` and TypeScript has nothing to read.
 *
 * `tests/connectionChoice.test.ts` imports it, because the rule it holds —
 * once a connection is chosen, no other connection is visible to this process or any
 * child of it — is a rule about that module and cannot be tested through a copy of it.
 * This declaration is the narrow way to let the test see it without turning the script
 * into something that needs compiling.
 */
declare module '*/console-env.mjs' {
  /** Every environment variable a connection string may arrive in, in precedence order. */
  export const CANDIDATES: string[];

  /** Hosts that mean "a database on this machine". */
  export const LOCAL: RegExp;

  export function loadEnvFile(name: string): void;
  export function loadEnvironment(destinationIsLocal: boolean): void;
  export function useSupabaseRootCa(): void;

  export function chooseConnection(
    destinationIsLocal: boolean,
    destinationLabel: string,
    options?: { forDdl?: boolean },
  ): {
    ok: boolean;
    message?: string;
    key?: string;
    value?: string;
    host?: string | null;
    pooled?: boolean;
    local?: boolean | null;
  };

  export function describeConnection(chosen: { value?: string; key?: string }): string;
  export const REPO: string;
}
