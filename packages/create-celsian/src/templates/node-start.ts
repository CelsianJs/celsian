// npm start and the production container load the same mode before application imports.
export const START_ARGS = ["node", "--require", "./start-mode.cjs", "dist/index.js"];
export const START_MODE = `if (process.env.NODE_ENV !== 'development') process.env.NODE_ENV = 'production';
`;
