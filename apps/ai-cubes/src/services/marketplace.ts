import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cubeDirFor } from "@aicubes/cube-loader";
import { getInstallation, getPlatformBinding } from "@aicubes/kernel";
import type { InstallationView } from "@aicubes/kernel";
import type { MarketplaceCubeContract } from "@aicubes/shared";
import type { Deps } from "../config";

interface MarketplaceCubeCtx {
  id: string;
  config: Record<string, unknown>;
  log: (...args: unknown[]) => void;
}

const cache = new Map<string, MarketplaceCubeContract>();

function isMarketplaceCube(cube: unknown): cube is MarketplaceCubeContract {
  if (!cube || typeof cube !== "object") return false;
  const candidate = cube as Record<string, unknown>;
  return typeof candidate.listCubes === "function" && typeof candidate.fetchCube === "function";
}

export interface LoadedMarketplace {
  installation: InstallationView;
  cube: MarketplaceCubeContract;
}

function buildCtx(installation: InstallationView): MarketplaceCubeCtx {
  return {
    id: installation.version.cubeId,
    config: { ...(installation.version.manifest.defaultConfig ?? {}), ...installation.config },
    log: (...args: unknown[]) => console.log("[marketplace]", ...args),
  };
}

/**
 * 載入平台 marketplace 插槽綁定的 Cube。
 * 契約只提供 listCubes / fetchCube；解壓與寫入 System DB 由 Kernel 負責。
 */
export async function loadMarketplace(deps: Deps): Promise<LoadedMarketplace | null> {
  const binding = getPlatformBinding(deps.store, "marketplace");
  if (!binding?.installation_id) return null;
  const installation = getInstallation(deps.store, binding.installation_id);
  if (!installation || installation.status !== "active") return null;

  const key = `${installation.id}@${installation.version.version}`;
  const cached = cache.get(key);
  if (cached) return { installation, cube: cached };

  const entry = installation.version.manifest.entry;
  if (!entry) return null;
  const dir = cubeDirFor(deps.config.paths, installation.version.cubeId, installation.version.version);
  const entryPath = join(dir, entry);
  if (!existsSync(entryPath)) return null;

  const mod = await import(pathToFileURL(entryPath).href);
  const factory = mod.default ?? mod;
  if (typeof factory.create !== "function") return null;
  const cube = await factory.create(buildCtx(installation));
  if (!isMarketplaceCube(cube)) return null;
  cache.set(key, cube);
  return { installation, cube };
}
