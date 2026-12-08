import { CELSIAN_VERSION } from "../versions.js";
import { agentsMd, CLAUDE_MD } from "./agents.js";

export const bunTemplate = {
  "package.json": JSON.stringify(
    {
      name: "{{name}}",
      private: true,
      type: "module",
      scripts: {
        dev: "bun --watch src/index.js",
        start: "bun src/index.js",
        test: "bun test",
      },
      dependencies: {
        "@celsian/core": CELSIAN_VERSION,
        "@celsian/adapter-bun": CELSIAN_VERSION,
      },
    },
    null,
    2,
  ),
  "src/index.js": `import { createApp } from '@celsian/core';
import { createBunServeOptions } from '@celsian/adapter-bun';

export const app = createApp();
app.get('/health', () => ({ status: 'ok' }));

if (import.meta.main) {
  await app.ready();
  const server = Bun.serve(createBunServeOptions(app, { hostname: Bun.env.HOST ?? '127.0.0.1' }));
  console.log('Listening on ' + server.url.href);
}
`,
  "test/app.test.js": `import { expect, test } from 'bun:test';
import { app } from '../src/index.js';

test('GET /health', async () => {
  const response = await app.inject({ url: '/health' });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: 'ok' });
});
`,
  ".gitignore": "node_modules/\n.env\n",
  "AGENTS.md": agentsMd("bun"),
  "CLAUDE.md": CLAUDE_MD,
  "README.md": `# {{name}}

Install dependencies with \`bun install\`, then run \`bun run dev\`.
Visit http://127.0.0.1:3000/health. Set HOST and PORT to change the listening address.
Run \`bun test\` to test the route and \`bun start\` to serve without file watching.
`,
};
