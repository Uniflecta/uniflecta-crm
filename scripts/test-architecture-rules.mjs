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
  const objectsRoot = path.join(serviceRoot, "src", "modules", "objects");
  const objectsInternalRoot = path.join(objectsRoot, "internal");
  const objectConsumerRoot = path.join(serviceRoot, "src", "modules", "consumer");
  await mkdir(objectsInternalRoot, { recursive: true });
  await mkdir(objectConsumerRoot, { recursive: true });
  const objectsPublic = path.join(objectsRoot, "index.ts");
  const objectsRepository = path.join(objectsInternalRoot, "repository.ts");
  const objectConsumer = path.join(objectConsumerRoot, "consumer.ts");
  const schemasRoot = path.join(serviceRoot, "src", "modules", "schemas");
  const schemasInternalRoot = path.join(schemasRoot, "internal");
  const schemaConsumerRoot = path.join(serviceRoot, "src", "modules", "schema-consumer");
  await mkdir(schemasInternalRoot, { recursive: true });
  await mkdir(schemaConsumerRoot, { recursive: true });
  const schemasPublic = path.join(schemasRoot, "index.ts");
  const schemasRepository = path.join(schemasInternalRoot, "repository.ts");
  const schemaConsumer = path.join(schemaConsumerRoot, "consumer.ts");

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

  await writeFile(objectsPublic, "export const publicContract = true;\n");
  await writeFile(objectsRepository, "export const privateRepository = true;\n");
  await writeFile(schemasPublic, "export const publicContract = true;\n");
  await writeFile(schemasRepository, "export const privateRepository = true;\n");
  await writeFile(objectConsumer, 'import "../objects/internal/repository.js";\n');
  const privateImport = spawnSync(
    "pnpm",
    ["exec", "depcruise", "--config", path.join(workspaceRoot, ".dependency-cruiser.cjs"), fixtureRoot],
    { cwd: workspaceRoot, encoding: "utf8" },
  );
  assert.notEqual(privateImport.status, 0, "consumer-to-M04-persistence import should be rejected");
  assert.match(privateImport.stdout + privateImport.stderr, /m04-persistence-is-private/);

  await writeFile(objectConsumer, 'import "../objects/index.js";\n');
  const publicImport = spawnSync(
    "pnpm",
    ["exec", "depcruise", "--config", path.join(workspaceRoot, ".dependency-cruiser.cjs"), fixtureRoot],
    { cwd: workspaceRoot, encoding: "utf8" },
  );
  assert.equal(publicImport.status, 0, `M04 public contract should be importable:\n${publicImport.stdout}\n${publicImport.stderr}`);

  await writeFile(schemaConsumer, 'import "../schemas/internal/repository.js";\n');
  const privateM05Import = spawnSync(
    "pnpm",
    ["exec", "depcruise", "--config", path.join(workspaceRoot, ".dependency-cruiser.cjs"), fixtureRoot],
    { cwd: workspaceRoot, encoding: "utf8" },
  );
  assert.notEqual(privateM05Import.status, 0, "consumer-to-M05-persistence import should be rejected");
  assert.match(privateM05Import.stdout + privateM05Import.stderr, /m05-persistence-is-private/);

  await writeFile(schemaConsumer, 'import "../schemas/index.js";\n');
  const publicM05Import = spawnSync(
    "pnpm",
    ["exec", "depcruise", "--config", path.join(workspaceRoot, ".dependency-cruiser.cjs"), fixtureRoot],
    { cwd: workspaceRoot, encoding: "utf8" },
  );
  assert.equal(publicM05Import.status, 0, `M05 public contract should be importable:\n${publicM05Import.stdout}\n${publicM05Import.stderr}`);

  console.log("Architecture rule fixtures passed (app boundaries and M04/M05 persistence privacy enforced).");
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
