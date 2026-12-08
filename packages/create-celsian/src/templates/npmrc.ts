// npm 10.9.9 (bundled with Node 22) can crash while resolving Vitest's optional
// Vite peers. The templates list their required framework peers explicitly.
export const NPMRC = `# Work around an npm 10 crash resolving Vitest's optional peer dependencies.
# This project lists the dependencies it needs. Safe to delete on npm 11+.
legacy-peer-deps=true
`;
