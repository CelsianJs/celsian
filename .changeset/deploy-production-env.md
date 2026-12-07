---
"@celsian/cli": patch
---

`celsian deploy` output runs the app in production and reachable. The generated Dockerfile (docker, fly, railway) sets `NODE_ENV=production` and `HOST=0.0.0.0`; before, the container listened on 127.0.0.1 only, which `docker run -p` cannot reach, and sent error stacks. The Lambda `template.yaml` and Cloudflare `wrangler.toml` set `NODE_ENV=production`. Railway now builds the generated Dockerfile instead of Nixpacks, and its Procfile sets the same variables.
