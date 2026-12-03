import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
const root = resolve(import.meta.dirname, "..");
const files = readdirSync(resolve(root, "tests"), { recursive: true })
  .filter((file) => file.endsWith(".test.mjs"))
  .sort()
  .map((file) => resolve(root, "tests", file));
const result = spawnSync(
  process.execPath,
  ["--test", "--test-concurrency=2", ...files],
  {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      TZ: "America/Cuiaba",
      PGLITE_PACKAGE: resolve(root, "node_modules/@electric-sql/pglite"),
    },
  },
);
process.exit(result.status ?? 1);
