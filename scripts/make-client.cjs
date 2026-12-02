/**
 * Create one household portal account on whatever database DATABASE_URL names, and
 * print a sign-in link for it.
 *
 * WHY THIS IS NOT `db:seed`. The seed writes referrals, and a referral needs a
 * disclosure and a disclosure needs a timeline entry — the statutory record the console
 * exists to produce. Counsel has not cleared the § 1812.533(b)(4) residence disclosure
 * or the § 1812.5095(d) notice, so a deployment must not contain fabricated ones. This
 * writes a household, a user, a membership and an invite: no case, no referral, no
 * disclosure, nothing that claims a legal act took place.
 */
const fs = require('fs');
const crypto = require('crypto');
const { Client } = require('pg');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set. This would otherwise write to a local PGlite.');
  process.exit(1);
}
const email = process.argv[2] || 'client@ccn.demo';
const origin = (process.argv[3] || 'https://ccn-external.vercel.app').replace(/\/+$/, '');
const token = 'client-' + crypto.randomBytes(9).toString('base64url');
const hash = crypto.createHash('sha256').update(token).digest('hex');

(async () => {
  const c = new Client({ connectionString: url });
  await c.connect();
  await c.query('BEGIN');
  try {
    const h = await c.query(
      `INSERT INTO public.households (display_name, dm_name, dm_relationship, cr_area, notes)
       VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      ['Demo household — Century City', 'Pat Alvarez', 'child', 'century_city',
        'Created so the client portal has an account to sign in to. No case, no referral, '
        + 'no disclosure: nothing here claims a legal act took place.']);
    const u = await c.query(
      `INSERT INTO public.users (email, display_name, role) VALUES ($1,$2,$3)
       ON CONFLICT (email) DO UPDATE SET role = EXCLUDED.role RETURNING id`,
      [email, 'Pat Alvarez', 'household']);
    await c.query(
      `INSERT INTO public.household_users (user_id, household_id, relationship)
       VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [u.rows[0].id, h.rows[0].id, 'child']);
    await c.query(
      `INSERT INTO public.portal_invites
         (email, role, household_id, token_hash, issued_by, expires_at)
       VALUES ($1,$2,$3,$4,$5, now() + interval '14 days')`,
      [email, 'household', h.rows[0].id, hash, 'stand-up']);
    await c.query('COMMIT');
    console.log('\nClient sign-in link for ' + email + ', usable once, good for 14 days:\n');
    console.log('  ' + origin + '/invite/' + token + '\n');
  } catch (e) {
    await c.query('ROLLBACK');
    console.error('failed: ' + e.message);
    process.exitCode = 1;
  }
  await c.end();
})();
