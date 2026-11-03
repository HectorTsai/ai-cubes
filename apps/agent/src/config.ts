import { join } from "node:path";
import { resolvePaths, type Paths } from "@cubeforge/kernel";

export interface AgentConfig {
  port: number;
  issuer: string;
  audience: string;
  nodeId: string;
  paths: Paths;
  masterKeyFile: string;
}

export function loadAgentConfig(): AgentConfig {
  const paths = resolvePaths();
  return {
    port: Number(process.env.CUBEFORGE_AGENT_PORT || 8788),
    issuer: process.env.CUBEFORGE_PUBLIC_URL || "http://localhost:8787",
    audience: `agent:${process.env.CUBEFORGE_AGENT_NODE_ID || "node-01"}`,
    nodeId: process.env.CUBEFORGE_AGENT_NODE_ID || "node-01",
    paths,
    masterKeyFile: join(paths.dataDir, "master.key"),
  };
}
