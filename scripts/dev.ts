import { dirname, join } from "node:path";

const root = join(dirname(import.meta.path), "..");
const env: Record<string, string | undefined> = { ...process.env };
const useMock = env.CUBEFORGE_MOCK_AI !== "0";

if (useMock && !env.OPENAI_BASE_URL) {
  env.OPENAI_BASE_URL = "http://127.0.0.1:8790/v1";
  env.OPENAI_MODEL = env.OPENAI_MODEL || "mock-1";
}

const children: ReturnType<typeof Bun.spawn>[] = [];

function start(label: string, args: string[]): void {
  const child = Bun.spawn(args, {
    cwd: root,
    env,
    stdout: "inherit",
    stderr: "inherit",
  });
  children.push(child);
  child.exited.then((code) => {
    console.log(`[dev] ${label} exited with code ${code}`);
  });
}

function shutdown(): void {
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

if (useMock) {
  start("mock-openai", ["bun", "run", "scripts/mock-openai.ts"]);
}
start("agent", ["bun", "--hot", "apps/agent/src/index.ts"]);
start("assistant", ["bun", "--hot", "apps/assistant/src/index.ts"]);

console.log("[dev] assistant http://localhost:8787");
console.log("[dev] agent     http://127.0.0.1:8788");
if (useMock) console.log("[dev] mock AI   http://127.0.0.1:8790/v1");
