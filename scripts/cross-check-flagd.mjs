import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "..");
const readJson = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));

const RELEASES = {
  "0.18.2": {
    Darwin_arm64: "01d13c516f866d68564316de568f4fba3a24cfa0a5e9062cf9738a459c119ec2",
    Darwin_x86_64: "03de02ffcce989a3905d97cd244cee438c5407655f3919416018ce59e5499b44",
    Linux_arm64: "3b202d0c3be857e2b0215778085d8b233b59cfb7c52dbb6392464dfc16a18cb7",
    Linux_x86_64: "855658f4863dff09e436cbbc6153a5e3798b9a40379a1e13917b9c847a2bfaea",
  },
  "0.19.0": {
    Darwin_arm64: "e120b081addefad8920477fdb7786cdbd3734b407d36cc56baedb0606809e790",
    Darwin_x86_64: "77d862b8c490885eaa39059d280f68d27aed19aabf5b356c269264b86a5902c4",
    Linux_arm64: "cdb0afdcd3f8fe0dc37861bc6a14509933af7c33ab859c26ee670c7fd76e7e88",
    Linux_x86_64: "63a8a6c7adcb026b76e11f76fdd5c2b9bae74a4df30cbee81c82dac02061df8c",
  },
  "0.20.0": {
    Darwin_arm64: "26454c4c4d1fa10816bc0cbedfee092d4492c629d4c15e2b7592ce6ce90d3074",
    Darwin_x86_64: "c8d92f1bf180561d2e11fa9685b5bb6caf3d677c267f5dd2ace71e4b44306bd5",
    Linux_arm64: "9407d8ba62d843a7b6cd9eb734b4e167d4745433ad6dcee045a36dab83edd1bd",
    Linux_x86_64: "ed262d9c7da6bd9dc712e34c1480a5d67fc011c905e25410b951c1d626aa5914",
  },
};

// SPEC.md, "Plain flagd on the same file": under "is one of", flagd's rule matches these numbers and Satee's does not.
const NUMERIC_DIFFERENCES = [
  "valid/targeting.json targeted is-one-of-zero",
  "valid/targeting.json rollout-4 number-attribute-outside-rollout",
  "valid/targeting-values.json is-one-of number-0",
  "valid/targeting-values.json is-one-of number-1",
  "valid/targeting-values.json is-one-of number-7",
  "valid/targeting-key.json key-is-one-of number-5",
  "valid/targeting-key.json key-is-one-of number-7",
  "valid/targeting-key.json key-is-one-of number-0",
  "valid/targeting-key.json rollout-5 number-5",
  "valid/targeting-key.json rollout-5 number-0",
];
const FLAGD_MATCH = { value: true, variant: "on", reason: "TARGETING_MATCH" };

const ports = process.argv.slice(2).map(Number);
if (ports.length !== 4 || new Set(ports).size !== 4 || !ports.every((port) => Number.isInteger(port) && port > 0 && port < 65536)) {
  console.error("usage: node scripts/cross-check-flagd.mjs <port> <port> <port> <port>");
  process.exit(2);
}
const [evaluationPort, managementPort, syncPort, ofrepPort] = ports;

const system = { darwin: "Darwin", linux: "Linux" }[process.platform];
const machine = { arm64: "arm64", x64: "x86_64" }[process.arch];
if (!system || !machine) {
  console.error(`no pinned flagd for ${process.platform} ${process.arch}`);
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), "conformance-flagd-"));
let running;
process.on("exit", () => {
  running?.kill("SIGKILL");
  rmSync(work, { recursive: true, force: true });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

async function download(version) {
  const name = `flagd_${version}_${system}_${machine}.tar.gz`;
  const response = await fetch(`https://github.com/open-feature/flagd/releases/download/flagd/v${version}/${name}`);
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  const digest = createHash("sha256").update(archive).digest("hex");
  if (digest !== RELEASES[version][`${system}_${machine}`]) throw new Error(`${name}: SHA-256 is ${digest}, not the pinned one`);
  const dir = mkdtempSync(join(work, "release-"));
  const path = join(work, name);
  writeFileSync(path, archive);
  execFileSync("tar", ["-xzf", path, "-C", dir]);
  const binary = readdirSync(dir).find((file) => file.startsWith("flagd_"));
  if (!binary) throw new Error(`${name} holds no flagd binary`);
  return join(dir, binary);
}

// Without this, an answer could come from another process that already listens on the port. macOS lets one process listen
// on every address while another holds 127.0.0.1, so both are tried.
async function failUnlessFree(port) {
  for (const host of [undefined, "127.0.0.1"]) {
    const server = createServer().listen(port, host);
    await once(server, "listening");
    server.close();
    await once(server, "close");
  }
}

async function start(binary, fixture) {
  for (const port of ports) await failUnlessFree(port);
  const args = ["start", "--port", evaluationPort, "--management-port", managementPort, "--sync-port", syncPort];
  args.push("--ofrep-port", ofrepPort, "--uri", `file:${join(root, "fixtures/flag-files", fixture)}`);
  const child = spawn(binary, args.map(String), { stdio: ["ignore", "ignore", "pipe"] });
  running = child;
  let output = "";
  child.stderr.on("data", (data) => (output += data));
  for (let attempt = 0; attempt < 300; attempt++) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`flagd stopped by itself:\n${output}`);
    const ready = await fetch(`http://127.0.0.1:${managementPort}/readyz`).then((r) => r.ok, () => false);
    if (ready) return child;
    await sleep(100);
  }
  throw new Error(`flagd was not ready after 30 s:\n${output}`);
}

async function stop(child) {
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
  await exited;
  clearTimeout(timer);
  running = undefined;
}

async function evaluate(flag, context) {
  const response = await fetch(`http://127.0.0.1:${ofrepPort}/ofrep/v1/evaluate/flags/${flag}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ context }),
  });
  const { value, variant, reason, errorCode } = await response.json();
  return { value, variant, reason, errorCode };
}

const same = (a, b) => ["value", "variant", "reason", "errorCode"].every((name) => a[name] === b[name]);

async function crossCheck(binary, version) {
  const { flags } = readJson("vectors/targeting.json");
  const unexplained = [];
  const differed = new Set();
  let evaluations = 0;
  for (const fixture of new Set(flags.map((entry) => entry.fixture))) {
    const flagd = await start(binary, fixture);
    for (const { flag, vectors } of flags.filter((entry) => entry.fixture === fixture)) {
      for (const { id, context, expect } of vectors) {
        const name = `${fixture} ${flag} ${id}`;
        const actual = await evaluate(flag, context);
        evaluations++;
        if (same(actual, expect)) continue;
        if (NUMERIC_DIFFERENCES.includes(name) && same(actual, FLAGD_MATCH)) differed.add(name);
        else unexplained.push(`flagd ${version}: ${name}: gives ${JSON.stringify(actual)}, the data says ${JSON.stringify(expect)}`);
      }
    }
    await stop(flagd);
  }
  for (const name of NUMERIC_DIFFERENCES) {
    if (!differed.has(name)) unexplained.push(`flagd ${version}: ${name}: the expected numeric difference did not show`);
  }
  console.log(`flagd ${version}: ${evaluations} evaluations, ${differed.size} numeric differences expected, ${unexplained.length} not explained`);
  return unexplained;
}

const unexplained = [];
for (const version of Object.keys(RELEASES)) unexplained.push(...(await crossCheck(await download(version), version)));
if (unexplained.length > 0) {
  console.error(unexplained.join("\n"));
  process.exit(1);
}
