import { createServer } from 'vite';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    url: string;
  }
}

/** One dev server for all browser tests. */
export default async function setup(project: TestProject) {
  // No hot reload: editing a source file must not reload a page under test.
  const server = await createServer({
    logLevel: 'error',
    server: { port: 0, hmr: false, watch: null },
  });
  await server.listen();
  project.provide('url', server.resolvedUrls!.local[0]!);
  return () => server.close();
}
