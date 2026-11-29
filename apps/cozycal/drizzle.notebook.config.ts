import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'sqlite',
  driver: 'durable-sqlite',
  schema: './src/worker/notebookSchema.ts',
  out: './migrations/notebook',
});
