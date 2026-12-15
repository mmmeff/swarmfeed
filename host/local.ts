import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

export function provision(cwd: string, env: NodeJS.ProcessEnv) {
  function issue(name: string) {
    const key = crypto.randomUUID();

    execFileSync(resolve("node_modules/.bin/convex"), ["env", "set", name], {
      cwd,
      env,
      input: key,
      stdio: ["pipe", "ignore", "inherit"],
    });

    return key;
  }

  return { token: issue("SWARMFEED_OPERATOR"), host: issue("SWARMFEED_HOST") };
}
