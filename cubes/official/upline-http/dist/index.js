/**
 * HTTP 上線（`marketplace.registry` v1.0 ＋ `marketplace.application` v1.0）——
 * 平台靠這顆從「另一台」拿貨，也靠它**向那台申請**。
 *
 * 平台不認識 HTTP：`upline` 插槽只要求一顆會「列清單＋給檔案」的 Cube，傳輸方式
 * 全在這裡。所以同一顆插槽可以換成 FTP、大量目錄、雲端硬碟、USB 隨身碟——平台
 * 一行都不用改（使用者 2026-11-28：「上線不一定要走 HTTP，或許也可以有走 FTP 的
 * 上線 cube，或其他……無限擴充，這才是 cube 的威力」）。
 *
 * ## 設定的網址是「根網址」，路徑由這顆 Cube 自己接（v1.1）
 *
 * 使用者只要填 `https://upstream.example.com`。這顆 Cube 會先問那台的自我介紹：
 *
 *   GET <baseUrl>/.well-known/aicubes
 *     → { service, marketplace: { endpoint, indexUrl }, downstream: { apply, status },
 *         signingKey: { alg, kid, pem } }
 *
 * 然後：
 *
 *   GET  <baseUrl>/api/marketplace/index.json   （`marketplace.endpoint` 說的）
 *   GET  <baseUrl>/api/marketplace/<file>       條目的套件
 *   GET  <baseUrl>/api/marketplace/<icon>       條目的圖示
 *   POST <baseUrl>/api/downline/apply           申請（帶自己的 RSA 公鑰）
 *   GET  <baseUrl>/api/downline/status?id=…     查申請狀態
 *
 * 自我介紹問不到（404／不是 JSON／沒有那些欄位）時**退回 v1.0 的行為**：
 * 把 `baseUrl` 當成「放 index.json 的那個目錄」。所以一台純靜態目錄（nginx、
 * GitHub Pages、USB）照樣可以當上線 —— 只是不能申請，憑據要請對方管理員直接發。
 *
 * ## 它跟誰說話（上線那一端只要會做的事）
 *
 * 一個靜態目錄就夠了，不需要任何伺服器程式：
 *
 *   GET <baseUrl>/index.json
 *     → 市集清單，陣列。欄位與「我的貨架」的 index.json 完全相同（同一套契約）：
 *       [{ id, name, nameEn?, version, type, kind?, description?, icon?,
 *          entitlement?, file, versions?: [{ version, file, sizeBytes?, checksum? }] }]
 *       `file` 是相對路徑（可以指向子目錄，例如 archive/official.x@0.9.0.zip）；
 *       `version`／`file` 指目前版本，`versions` 是含目前的歷史版本（新→舊）。
 *   GET <baseUrl>/<file>       → 條目的套件（cube 是 zip；skill／assistant／slot 是
 *                                裡面只有 entry.json 的 zip，或舊市集的純 JSON）
 *   GET <baseUrl>/<entry.icon> → 條目自己的圖示（PNG），選填
 *
 * 認證是可選的：`UPLINE_TOKEN` 有值（且 `sendToken` 沒關）就帶
 * `Authorization: Bearer <token>`。上線是被信任的另一台機器人，這顆 Cube
 * **不做**任何簽章驗證 —— 驗證是上線那一端的事；平台這邊照樣走 `installCubeFromZip`
 * 的 manifest 驗證與資源 schema。
 *
 * ## 為什麼要擋路徑
 *
 * `index.json` 是**上線給的資料**，不是本地設定：`file: "../../etc/passwd"` 或
 * `http://evil/x.zip` 都是它隨口可以寫的。這顆 Cube 只認 `<baseUrl>` 底下的相對
 * 路徑，其餘一律丟錯（連同 `..`、絕對路徑、帶 scheme 的字串）。
 */

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** 與平台一致：128×128 的 PNG 約 10–20KB，64KB 已經很寬。 */
const MAX_ICON_BYTES = 64 * 1024;

export default {
  async create(ctx) {
    // v1.0 的使用者填的是「放 index.json 的目錄」，而平台自己的市集端點就在
    // `/api/marketplace`。把尾巴剝掉還原成根網址，兩代設定都接得住。
    const rawBase = String(ctx.config.baseUrl ?? "").trim().replace(/\/+$/, "");
    if (!rawBase) {
      throw new Error("上線位址是空的：請到「上線插槽」的設定填上線的根網址（baseUrl），例如 https://upstream.example.com");
    }
    const root = rawBase.replace(/\/api\/marketplace$/, "");
    const timeoutMs = Math.min(
      60_000,
      Math.max(1_000, Number(ctx.config.timeoutMs) || 15_000),
    );
    // `ctx.fetch` 是宿主給的（worker 執行時會檢查 net:https 白名單）；
    // 在 same-process 載入時沒有它，就用全域 fetch —— 兩條路行為一樣。
    const http = typeof ctx.fetch === "function" ? ctx.fetch : fetch;
    const token = typeof ctx.secrets?.UPLINE_TOKEN === "string" ? ctx.secrets.UPLINE_TOKEN : "";
    const sendToken = ctx.config.sendToken !== false && token.length > 0;

    /** 上線給的相對路徑 → 完整位址；不合法就丟錯（不讓它逃出 baseUrl）。 */
    function resolveRelative(base, value, what) {
      const raw = String(value ?? "").trim();
      if (!raw) throw new Error(`上線的 index.json 少了${what}`);
      if (raw.startsWith("/") || raw.includes("://") || raw.split("/").includes("..")) {
        throw new Error(`上線的${what}不是 ${base} 底下的相對路徑：${raw}`);
      }
      return `${base}/${raw}`;
    }

    async function request(url, accept, init = {}) {
      const headers = { accept, ...(init.headers ?? {}) };
      if (sendToken) headers.authorization = `Bearer ${token}`;
      let res;
      try {
        res = await http(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
      } catch (error) {
        throw new Error(`連不上上線 ${root}（${error.message}）`);
      }
      if (!res.ok) {
        const hint =
          res.status === 401 || res.status === 403
            ? "（上線拒絕了這台機器人：金鑰不對，或它還沒同意這台下線）"
            : res.status === 404
              ? "（上線沒有這個路徑；baseUrl 要填根網址，或指到放 index.json 的那個目錄）"
              : "";
        throw new Error(`上線回 HTTP ${res.status}${hint}：${url}`);
      }
      return res;
    }

    /**
     * 自我介紹（`/.well-known/aicubes`）。問不到就回 `null`，退回 v1.0 的行為。
     *
     * 只有一次請求，而且實例內快取：同一次呼叫裡 list → fetch 不會多問一趟。
     * 失敗不黏住（下次重新問）—— 對方重開機後不該永遠是「純靜態目錄」。
     */
    let discoveryPromise = null;
    function discover() {
      discoveryPromise ??= (async () => {
        const url = `${root}/.well-known/aicubes`;
        try {
          const res = await http(url, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) return null;
          const doc = await res.json();
          if (!doc || typeof doc !== "object" || doc.service !== "ai-cubes") return null;
          const marketEndpoint =
            typeof doc.marketplace?.endpoint === "string" ? doc.marketplace.endpoint : "/api/marketplace";
          return {
            marketBase: `${root}${marketEndpoint.replace(/\/+$/, "")}`,
            applyUrl:
              typeof doc.downstream?.apply === "string" ? `${root}${doc.downstream.apply}` : null,
            statusUrl:
              typeof doc.downstream?.status === "string" ? `${root}${doc.downstream.status}` : null,
            // 申請的對方要拿它驗上線推過來的結論（JWT）。公開資料。
            signingKey: typeof doc.signingKey?.pem === "string" ? doc.signingKey : null,
            upline: doc.upline ?? null,
          };
        } catch {
          return null;
        }
      })();
      discoveryPromise.catch(() => {
        discoveryPromise = null;
      });
      return discoveryPromise;
    }

    /** 貨在哪：問到自我介紹就照它說的，問不到就把 baseUrl 當目錄。 */
    async function marketBase() {
      const found = await discover();
      return found ? found.marketBase : rawBase;
    }

    /** 清單只抓一次：同一個實例內，list→fetch 不會把 index.json 拉兩趟。 */
    let indexPromise = null;
    function readIndex() {
      indexPromise ??= (async () => {
        const base = await marketBase();
        const res = await request(resolveRelative(base, "index.json", "清單路徑"), "application/json");
        let parsed;
        try {
          parsed = JSON.parse(await res.text());
        } catch (error) {
          throw new Error(`上線的 index.json 不是合法 JSON：${error.message}`);
        }
        if (!Array.isArray(parsed)) throw new Error("上線的 index.json 必須是陣列（市集條目清單）");
        const entries = parsed.filter(
          (entry) => entry && typeof entry === "object" && typeof entry.id === "string",
        );
        if (entries.length !== parsed.length) {
          ctx.log(`上線清單有 ${parsed.length - entries.length} 筆沒有 id，已略過`);
        }
        return entries;
      })();
      // 失敗不要黏住：下一次呼叫重新試一次（上線重開機後不該永遠是壞的）。
      indexPromise.catch(() => {
        indexPromise = null;
      });
      return indexPromise;
    }

    async function entries() {
      return readIndex();
    }

    function fileOf(entry, version) {
      const versions = Array.isArray(entry.versions) ? entry.versions : [];
      if (version === entry.version || version === undefined) {
        const current = versions.find((item) => item && item.version === entry.version);
        return entry.file ?? current?.file;
      }
      const match = versions.find((item) => item && item.version === version);
      return match?.file;
    }

    async function download(entry, version) {
      const file = fileOf(entry, version);
      if (!file) {
        throw new Error(
          `上線沒有 ${entry.id} v${version ?? entry.version} 的檔案（index.json 的 versions 沒列到這一版）`,
        );
      }
      const base = await marketBase();
      const res = await request(
        resolveRelative(base, file, "套件路徑"),
        "application/zip, application/octet-stream",
      );
      return new Uint8Array(await res.arrayBuffer());
    }

    return {
      async listCubes() {
        return entries();
      },

      async fetchCube(id) {
        const entry = (await entries()).find((candidate) => candidate.id === id);
        if (!entry) throw new Error(`上線沒有這個項目：${id}`);
        return download(entry, entry.version);
      },

      async fetchCubeVersion(id, version) {
        const entry = (await entries()).find((candidate) => candidate.id === id);
        if (!entry) throw new Error(`上線沒有這個項目：${id}`);
        return download(entry, version);
      },

      async fetchIcon(id) {
        const entry = (await entries()).find((candidate) => candidate.id === id);
        if (!entry || !entry.icon) return null;
        const base = await marketBase();
        const res = await request(resolveRelative(base, entry.icon, "圖示路徑"), "image/png");
        const bytes = new Uint8Array(await res.arrayBuffer());
        const isPng =
          bytes.byteLength > 0 &&
          bytes.byteLength <= MAX_ICON_BYTES &&
          PNG_MAGIC.every((byte, index) => bytes[index] === byte);
        if (!isPng) {
          ctx.log(`${id} 的圖示不是合法 PNG（或超過 64KB），平台會退回類型圖`);
          return null;
        }
        return bytes;
      },

      /**
       * 這台上線開放了什麼（給平台的「申請」面板用，不必先按申請）。
       *
       * 問不到（純靜態目錄）就回 `{ apply: false }`：那不是錯誤，是「這台上線
       * 不支援申請，請它的管理員直接發一支憑據給你」。
       */
      async describe() {
        const found = await discover();
        return {
          root,
          marketBase: found ? found.marketBase : rawBase,
          apply: Boolean(found && found.applyUrl),
          status: Boolean(found && found.statusUrl),
          upline: found?.upline ?? null,
          signingKey: found?.signingKey ?? null,
        };
      },

      /**
       * 送出申請（規格 §4〈申請制〉）。
       *
       * 平台把「這台是誰」與**這台自己的 RSA 公鑰**交進來；私鑰留在平台那一側
       * （加密存放），從頭到尾沒有離開過。這顆 Cube 只負責把 JSON POST 過去。
       */
      async apply(input = {}) {
        const found = await discover();
        if (!found || !found.applyUrl) {
          throw new Error(
            `這台上線沒有申請端點（${root}）：它可能不是 Ai-Cubes 節點，或版本太舊 —— 請它的管理員在「下線」頁直接發一支憑據給你`,
          );
        }
        let res;
        try {
          res = await http(found.applyUrl, {
            method: "POST",
            headers: { accept: "application/json", "content-type": "application/json" },
            body: JSON.stringify({
              id: String(input.id ?? ""),
              label: String(input.label ?? ""),
              note: String(input.note ?? ""),
              source: String(input.source ?? ""),
              publicKey: String(input.publicKey ?? ""),
            }),
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          throw new Error(`連不上上線 ${root} 的申請端點（${error.message}）`);
        }
        if (!res.ok) {
          // 上線的錯誤碼要原樣帶回平台（`downstream.closed` / `downline.quota` …），
          // 畫面才講得出「是它沒開門」還是「這裡填錯」。
          let message = `上線的申請端點回 HTTP ${res.status}`;
          let code = "";
          try {
            const body = await res.json();
            if (body?.error?.message) message = String(body.error.message);
            if (body?.error?.code) code = String(body.error.code);
          } catch {
            // 不是 JSON 就用上面的預設句子。
          }
          const error = new Error(message);
          error.code = code || "upline.apply_failed";
          throw error;
        }
        const body = await res.json();
        return {
          applicationId: String(body.applicationId ?? input.id ?? ""),
          status: String(body.status ?? "pending"),
          upline: body.upline ?? null,
          statusUrl: body.statusUrl ?? null,
          // 簽章公鑰：平台要把它**釘住**，之後才驗得動上線推過來的結論 JWT。
          signingKey: found.signingKey,
        };
      },

      /** 查申請狀態。回 `{ status, sealed? }`；`sealed` 只有同意之後才有。 */
      async checkApplication(input = {}) {
        const found = await discover();
        if (!found || !found.statusUrl) {
          throw new Error(
            `這台上線沒有查詢端點（${root}）：它不支援申請，憑據請它的管理員直接發`,
          );
        }
        const id = encodeURIComponent(String(input.id ?? ""));
        let res;
        try {
          res = await http(`${found.statusUrl}?id=${id}`, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (error) {
          throw new Error(`連不上上線 ${root} 的查詢端點（${error.message}）`);
        }
        if (res.status === 404) return { status: "unknown" };
        if (!res.ok) throw new Error(`上線的查詢端點回 HTTP ${res.status}`);
        const body = await res.json();
        return {
          status: String(body.status ?? "unknown"),
          ...(typeof body.sealed === "string" ? { sealed: body.sealed } : {}),
          ...(typeof body.decidedAt === "number" ? { decidedAt: body.decidedAt } : {}),
        };
      },
    };
  },
};
