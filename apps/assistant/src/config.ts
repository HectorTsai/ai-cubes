import type { Store, Paths } from "@cubeforge/kernel";
import { deriveSubkey, ensureDirs, getMasterKey, resolvePaths } from "@cubeforge/kernel";

export interface AssistantConfig {
  port: number;
  hostname: string;
  publicUrl: string;
  agentUrl: string;
  nodeId: string;
  paths: Paths;
  masterKey: Buffer;
  apiKeyPepper: Buffer;
  defaultOpenAiBaseUrl: string;
  defaultOpenAiModel: string;
}

export interface Deps {
  store: Store;
  config: AssistantConfig;
}

export function loadAssistantConfig(): AssistantConfig {
  const paths = resolvePaths();
  ensureDirs(paths);
  const masterKey = getMasterKey(paths.masterKeyFile);
  return {
    port: Number(process.env.CUBEFORGE_ASSISTANT_PORT || 8787),
    hostname: process.env.CUBEFORGE_ASSISTANT_HOST || "0.0.0.0",
    publicUrl: process.env.CUBEFORGE_PUBLIC_URL || "http://localhost:8787",
    agentUrl: process.env.CUBEFORGE_AGENT_URL || "http://127.0.0.1:8788",
    nodeId: process.env.CUBEFORGE_AGENT_NODE_ID || "node-01",
    paths,
    masterKey,
    apiKeyPepper: deriveSubkey(masterKey, "api-key-pepper"),
    defaultOpenAiBaseUrl: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
    defaultOpenAiModel: process.env.OPENAI_MODEL || "gpt-4.1-mini",
  };
}
