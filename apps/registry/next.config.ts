import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  typescript: { ignoreBuildErrors: false },
  /**
   * Both database drivers load native or WASM assets at runtime and must not be bundled:
   * webpack's browser `fs` shim is what they get otherwise, and PGlite then fails to open
   * its data directory.
   */
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
  /**
   * Documents are filed through a server action, and the default body limit for one is
   * 1 MB. The database's own ceiling is 10 MB (migration 0015), and the two disagreeing
   * would mean a scanned agreement failing with a framework error rather than with the
   * message `fileDocument` writes.
   */
  experimental: { serverActions: { bodySizeLimit: '11mb' } },
  // @h-hallows/core ships TypeScript source with no build step (architecture spec § 2.2), so
  // Next has to compile it rather than treat it as a prebuilt dependency.
  transpilePackages: ['@h-hallows/core'],
  /**
   * The migration SQL files are read at runtime by lib/db/migrate.ts, which /api/health
   * uses to report which migrations are pending. Next traces imports, not readdir calls,
   * so without this the directory is simply absent from the deployed bundle and the
   * health route throws before it can report anything.
   */
  outputFileTracingIncludes: {
    // core is a git dependency now, not a workspace package. The old
    // ../../packages/core path has not existed since the split, so a deployed build
    // could not read its own migration list and /api/health reported schema
    // 'unknown' — the one thing that route exists to get right.
    /*
     * Both paths, for the reason the certificate below needs both: this app is built
     * from the repository root, so `./node_modules` is not where the Next app directory
     * says it is. With only the first path the route could read `_migrations` from the
     * database and not the files to compare it against, and reported `schema:
     * "unknown"` — "connected, but this build cannot read its own migration list" —
     * which is the one thing this route exists to get right.
     */
    '/api/health': [
      './node_modules/@h-hallows/core/migrations/**/*.sql',
      '../../node_modules/@h-hallows/core/migrations/**/*.sql',
    ],
    /*
     * SUPABASE RUNS ITS OWN CERTIFICATE AUTHORITY, AND NODE HAS NEVER HEARD OF IT.
     *
     * The pooler presents `*.pooler.supabase.com` signed by `Supabase Intermediate 2021
     * CA`, signed by a self-signed `Supabase Root 2021 CA`. `pg` verifies against Node's
     * built-in roots and nothing else, so every query from a deployment failed with
     * SELF_SIGNED_CERT_IN_CHAIN — and failed invisibly: the pool is created lazily, so
     * /api/health reported `database: "ok"` and then `schema: "absent"` against a
     * database with forty tables in it.
     *
     * The certificate is a public trust anchor, not a secret. It ships with the bundle
     * and `NODE_EXTRA_CA_CERTS` points Node at it, which keeps verification ON — the
     * alternative going around is `sslmode=no-verify`, and a registry holding household
     * health records is the wrong place to stop checking who you are talking to.
     *
     * `/**` and not one route: every surface here reads the database.
     */
    /*
     * BOTH PATHS, because this app is built from the repository root — vercel.json sets
     * `buildCommand: npm run build --workspace=@h-hallows/registry` and
     * `outputDirectory: apps/registry/.next` — so the function's working directory is
     * not the Next app directory, and which of the two `NODE_EXTRA_CA_CERTS` resolves
     * against is not something to find out by watching /api/health stay wrong. The
     * external site has no workspace and needed only the first.
     */
    '/**': ['./supabase-root-ca.crt', '../../supabase-root-ca.crt'],
  },
  // The data here is health-adjacent information about private individuals.
  // No public surface in V1 (§ 9), so nothing is indexable and nothing is cached.
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Cache-Control', value: 'no-store, max-age=0' },
        ],
      },
    ];
  },
};

export default nextConfig;
