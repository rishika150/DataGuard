import { Client } from 'pg';
import { hashPassword } from '../auth/password';
import { required, runMain, secret } from './setup-env';

/** Changes one account's password. The SEED_* values only apply when an account is first created. */
runMain(async () => {
  const email = required('ACCOUNT_EMAIL').toLowerCase();
  const hash = await hashPassword(secret('ACCOUNT_PASSWORD'));
  const client = new Client({ connectionString: required('CONTROL_ADMIN_DATABASE_URL') });
  await client.connect();
  try {
    // '!' marks the demo viewer, which must never accept a password.
    const { rowCount } = await client.query(`UPDATE users SET password_hash = $2 WHERE email = $1 AND password_hash <> '!'`, [email, hash]);
    if (rowCount !== 1) throw new Error('No account with a password has this email');
    console.log('password changed');
  } finally {
    await client.end();
  }
});
