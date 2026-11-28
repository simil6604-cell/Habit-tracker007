/**
 * Stands in for the `server-only` package under vitest.
 *
 * The real package has two entry points: one that does nothing, picked by
 * Next for a server build, and one that throws, picked for a client build.
 * Vitest is neither, gets the throwing one, and a module that guards itself
 * becomes untestable. The guard is a build-time check, so there is nothing
 * to reproduce here — only something to get out of the way.
 */
export {};
