import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { cubeDirFor, installCubeFromZip } from "@aicubes/cube-loader";
import {
  createAssistant,
  createSkill,
  getAssistantBySlug,
  getCubeVersionByRef,
  getInstallation,
  getPlatformBinding,
  getSkillBySlug,
  listCubeVersions,
  updateAssistant,
  updateSkill,
} from "@aicubes/kernel";
import type { InstallationView } from "@aicubes/kernel";
import {
  assistantSchema,
  skillSchema,
} from "@aicubes/shared";
import type {
  MarketplaceCubeContract,
  MarketplaceCubeEntry,
  MarketplaceResourceKind,
} from "@aicubes/shared";
import type { Deps } from "../config";
import { assertQuota } from "./storage";

interface MarketplaceCubeCtx {
  id: string;
  config: Record<string, unknown>;
  log: (...args: unknown[]) => void;
}

const cache = new Map<string, MarketplaceCubeContract>();

/** 隨安裝附帶的官方市集 Cube：setup 階段還沒綁定任何插槽時，用它作為來源。 */
export const OFFICIAL_MARKETPLACE_ID = "official.marketplace.local";

function isMarketplaceCube(cube: unknown): cube is MarketplaceCubeContract {
  if (!cube || typeof cube !== "object") return false;
  const candidate = cube as Record<string, unknown>;
  return typeof candidate.listCubes === "function" && typeof candidate.fetchCube === "function";
}

export interface LoadedMarketplace {
  /** 綁定來源才有 installation；內建來源為 null。 */
  installation: InstallationView | null;
  cube: MarketplaceCubeContract;
  /** `binding` = 管理員綁定的市集插槽；`bundled` = 隨程式附帶的官方市集。 */
  source: "binding" | "bundled";
}

function buildCtx(installation: InstallationView): MarketplaceCubeCtx {
  return {
    id: installation.version.cubeId,
    config: { ...(installation.version.manifest.defaultConfig ?? {}), ...installation.config },
    log: (...args: unknown[]) => console.log("[marketplace]", ...args),
  };
}

async function createCube(
  cacheKey: string,
  entryPath: string,
  ctx: MarketplaceCubeCtx,
): Promise<MarketplaceCubeContract | null> {
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const mod = await import(pathToFileURL(entryPath).href);
  const factory = mod.default ?? mod;
  if (typeof factory.create !== "function") return null;
  const cube = await factory.create(ctx);
  if (!isMarketplaceCube(cube)) return null;
  cache.set(cacheKey, cube);
  return cube;
}

/** 載入平台 marketplace 插槽綁定的 Cube（契約只有 listCubes / fetchCube）。 */
async function loadBoundMarketplace(deps: Deps): Promise<LoadedMarketplace | null> {
  const binding = getPlatformBinding(deps.store, "marketplace");
  if (!binding?.installation_id) return null;
  const installation = getInstallation(deps.store, binding.installation_id);
  if (!installation || installation.status !== "active") return null;

  const entry = installation.version.manifest.entry;
  if (!entry) return null;
  const dir = cubeDirFor(deps.config.paths, installation.version.cubeId, installation.version.version);
  const entryPath = join(dir, entry);
  if (!existsSync(entryPath)) return null;

  const cube = await createCube(
    `${installation.id}@${installation.version.version}`,
    entryPath,
    buildCtx(installation),
  );
  return cube ? { installation, cube, source: "binding" } : null;
}

/**
 * 內建來源：直接載入「資源庫中已安裝」的官方市集 Cube。
 *
 * 這是 setup 階段能從市集取得官方 Assistant / Skill 的關鍵——
 * 市集 Cube 已隨安裝匯入，但依 §7.3 尚未綁定，所以不能走 binding 路徑。
 */
async function loadBundledMarketplace(deps: Deps): Promise<LoadedMarketplace | null> {
  const version = listCubeVersions(deps.store, { status: "published" }).find(
    (candidate) => candidate.cubeId === OFFICIAL_MARKETPLACE_ID,
  );
  if (!version?.manifest.entry) return null;
  const dir = cubeDirFor(deps.config.paths, version.cubeId, version.version);
  const entryPath = join(dir, version.manifest.entry);
  if (!existsSync(entryPath)) return null;

  const cube = await createCube(`bundled:${version.id}`, entryPath, {
    id: version.cubeId,
    config: { ...(version.manifest.defaultConfig ?? {}) },
    log: (...args: unknown[]) => console.log("[marketplace:bundled]", ...args),
  });
  return cube ? { installation: null, cube, source: "bundled" } : null;
}

export async function loadMarketplace(deps: Deps): Promise<LoadedMarketplace | null> {
  return (await loadBoundMarketplace(deps)) ?? (await loadBundledMarketplace(deps));
}

export interface DownloadResult {
  ref: string;
  kind: MarketplaceResourceKind;
  /** false 代表版本 / 資源已存在，只做更新或跳過。 */
  created: boolean;
}

/**
 * 依條目的 `kind` 分流：
 * - `cube`：檢查配額後解壓、驗證 manifest、寫入 `sys_cube_versions`；
 * - `skill` / `assistant`：市集封套的 `payload` 寫入 `sys_skills` / `sys_assistants`（不是 Cube）。
 */
export async function downloadMarketplaceEntry(
  deps: Deps,
  loaded: LoadedMarketplace,
  entry: MarketplaceCubeEntry,
): Promise<DownloadResult> {
  const kind = entry.kind ?? "cube";
  const bytes = new Uint8Array(await loaded.cube.fetchCube(entry.id));

  if (kind === "cube") {
    const existing = getCubeVersionByRef(deps.store, entry.id, entry.version);
    if (existing) return { ref: `${entry.id}@${entry.version}`, kind, created: false };
    assertQuota(deps.store, bytes.byteLength);
    const version = installCubeFromZip(deps.store, deps.config.paths, bytes, { status: "published" });
    return { ref: `${version.cubeId}@${version.version}`, kind, created: true };
  }

  let envelope: { kind?: string; payload?: unknown };
  try {
    envelope = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("資源檔不是合法 JSON");
  }
  if (envelope.kind && envelope.kind !== kind) {
    throw new Error(`資源種類不一致：市集條目 ${kind}，檔案 ${envelope.kind}`);
  }

  if (kind === "skill") {
    const parsed = skillSchema.safeParse(envelope.payload);
    if (!parsed.success) throw new Error("Skill 內容格式不正確");
    const existing = getSkillBySlug(deps.store, parsed.data.slug);
    if (existing) {
      updateSkill(deps.store, existing.id, parsed.data);
      return { ref: `skill.${parsed.data.slug}`, kind, created: false };
    }
    createSkill(deps.store, parsed.data, null);
    return { ref: `skill.${parsed.data.slug}`, kind, created: true };
  }

  const parsed = assistantSchema.safeParse(envelope.payload);
  if (!parsed.success) throw new Error("Assistant 內容格式不正確");
  const existing = getAssistantBySlug(deps.store, parsed.data.slug);
  if (existing) {
    updateAssistant(deps.store, existing.id, parsed.data);
    return { ref: `assistant.${parsed.data.slug}`, kind, created: false };
  }
  createAssistant(deps.store, parsed.data, null);
  return { ref: `assistant.${parsed.data.slug}`, kind, created: true };
}
