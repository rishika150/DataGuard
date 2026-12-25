import { MongoClient } from 'mongodb';
import { Client } from 'pg';
import { prepareMongo, preparePostgres, seedGolden } from './seed-sources';
import { required, retry, runMain, secret } from './setup-env';

/** Prepares the demo source systems with admin credentials the running application never receives. */
runMain(async () => {
  const pgUrl = required('SOURCE_POSTGRES_ADMIN_URL');
  const mongoUrl = required('SOURCE_MONGODB_ADMIN_URL');
  const database = process.env.SOURCE_MONGODB_DATABASE ?? 'ops';
  await Promise.all([
    retry('Source PostgreSQL', async () => {
      const c = new Client({ connectionString: pgUrl });
      try {
        await c.connect();
      } finally {
        await c.end().catch(() => undefined);
      }
    }),
    retry('Source MongoDB', async () => {
      const c = await MongoClient.connect(mongoUrl, { serverSelectionTimeoutMS: 1000 });
      await c.close();
    }),
  ]);
  await preparePostgres(pgUrl, secret('SOURCE_POSTGRES_READER_PASSWORD'));
  await prepareMongo(mongoUrl, database, secret('SOURCE_MONGODB_READER_PASSWORD'));
  for (const line of await seedGolden(pgUrl, mongoUrl, database)) console.log(line);
});
