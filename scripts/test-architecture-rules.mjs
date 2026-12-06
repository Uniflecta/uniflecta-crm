import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const workspaceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "uniflecta-architecture-"));
const fixtureRoot = path.join(temporaryRoot, "apps");
const webRoot = path.join(fixtureRoot, "web");
const serviceRoot = path.join(fixtureRoot, "service");

try {
  await mkdir(webRoot, { recursive: true });
  await mkdir(serviceRoot, { recursive: true });

  const webEntry = path.join(webRoot, "index.ts");
  const serviceEntry = path.join(serviceRoot, "index.ts");
  const serviceModule = path.join(serviceRoot, "module.ts");
  const webModule = path.join(webRoot, "module.ts");

  await writeFile(webEntry, 'import "../service/module.js";\n');
  await writeFile(serviceEntry, 'import "./module.js";\n');
  await writeFile(serviceModule, "export const serviceModule = true;\n");
  await writeFile(webModule, "export const webModule = true;\n");

  const forbidden = spawnSync(
    "pnpm",
    ["exec", "depcruise", "--config", path.join(workspaceRoot, ".dependency-cruiser.cjs"), fixtureRoot],
    { cwd: workspaceRoot, encoding: "utf8" },
  );
  assert.notEqual(forbidden.status, 0, "web-to-service import should be rejected");
  assert.match(forbidden.stdout + forbidden.stderr, /no-web-to-service-imports/);

  await writeFile(webEntry, 'import "./module.js";\n');
  const allowed = spawnSync(
    "pnpm",
    ["exec", "depcruise", "--config", path.join(workspaceRoot, ".dependency-cruiser.cjs"), fixtureRoot],
    { cwd: workspaceRoot, encoding: "utf8" },
  );
  assert.equal(allowed.status, 0, `allowed fixture should pass:\n${allowed.stdout}\n${allowed.stderr}`);
  assert.match(allowed.stdout + allowed.stderr, /no dependency violations found/);

  console.log("Architecture rule fixtures passed (forbidden edge rejected; allowed edge accepted).");
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
