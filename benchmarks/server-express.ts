// benchmarks/server-express.ts - Express benchmark target

import type { AddressInfo } from "node:net";
import type { NextFunction, Request, Response } from "express";
import express from "express";
import type { StartedServer } from "./frameworks.js";

export async function startExpressServer(port: number): Promise<StartedServer> {
  const app = express();

  // Express is the only fixture that computes a weak ETag (a SHA-1 of every
  // body) and adds X-Powered-By by default. No other fixture does either, so
  // both are off to keep the per-response work and bytes like-for-like.
  // run.ts rejects any response header outside the shared contract.
  app.disable("etag");
  app.disable("x-powered-by");

  app.use(express.json());

  // Scenario 1: JSON hello
  app.get("/json", (_req: Request, res: Response) => {
    res.json({ message: "Hello, World!" });
  });

  // Scenario 2: Params
  app.get("/user/:id", (req: Request, res: Response) => {
    res.json({ id: req.params.id, name: `User ${req.params.id}`, email: `user${req.params.id}@test.com` });
  });

  // Scenario 3: Middleware chain (5 layers)
  const mw1 = (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("x-mw-1", "true");
    next();
  };
  const mw2 = (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("x-mw-2", "true");
    next();
  };
  const mw3 = (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("x-mw-3", "true");
    next();
  };
  const mw4 = (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("x-mw-4", "true");
    next();
  };
  const mw5 = (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("x-mw-5", "true");
    next();
  };

  app.get("/middleware", mw1, mw2, mw3, mw4, mw5, (_req: Request, res: Response) => {
    res.json({ middleware: "ok" });
  });

  // Scenario 4: Body parse (POST /echo)
  app.post("/echo", (req: Request, res: Response) => {
    res.json(req.body);
  });

  // Scenario 5: Error handling
  app.get("/error", (_req: Request, _res: Response) => {
    throw new Error("Intentional benchmark error");
  });

  // Error handler middleware
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    res.status(500).json({ error: err.message });
  });

  return new Promise<StartedServer>((resolve, reject) => {
    // Express 5 passes a bind error (EADDRINUSE) to the listen callback
    // instead of throwing, so the callback must not treat itself as success.
    const server = app.listen(port, "127.0.0.1", (err?: Error) => {
      if (err) {
        reject(err);
        return;
      }
      resolve({
        port: (server.address() as AddressInfo).port,
        close: async () => {
          await new Promise<void>((res, rej) => server.close((e) => (e ? rej(e) : res())));
        },
      });
    });
  });
}
