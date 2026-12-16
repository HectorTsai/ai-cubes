/**
 * 對話回覆的 Markdown → HTML（瀏覽器端；由 `views/layout.ts` 的 `ALPINE_BOOT` 內嵌）。
 *
 * **為什麼要自己寫一個**：模型回的是 Markdown（`**粗體**`、清單、表格、程式碼圍籬），
 * 面板以前用 `x-text` 原樣印出來 —— 使用者看到的是滿畫面的星號、井號與 `|---|`。
 * 專案沒有前端打包、也沒有 Markdown 相依；為了一段回覆拉一顆套件（還要另外處理它的
 * sanitizer）不划算，需要的子集很小：標題、粗體／斜體／刪除線、行內程式碼、程式碼
 * 圍籬、清單、引用、分隔線、連結、表格。
 *
 * **安全**：先把整段文字跳脫（`& < > " '`）再組標籤，回覆裡的 HTML 一律當文字顯示；
 * 組出來的標籤只可能來自這支函式自己寫的字串。連結只認 `http(s)://`、`/` 與 `#` 開頭，
 * `javascript:` 這類留在原地當純文字（不給 href）。**這是 `x-html`，改動前先想一次
 * 「模型能不能讓這裡吐出 `<script>`」—— 答案必須是不能。**
 *
 * **串流**：每一個 delta 都重跑一次，所以未收尾的 `**`、還沒關的圍籬都要能安全度過
 * （未收尾的圍籬就當「後面全是程式碼」，收尾到了的那一次 delta 自然補上）。
 *
 * **這是字串不是 module**：整段原樣貼進 `<script>`，所以裡面不能有 TS 語法、不能
 * import 任何東西。寫進 Template Literal 時反斜線要寫兩次（`\\s` 出去才是 `\s`）、
 * 反引號要寫成 ``\` ``。測試（`chat-markdown.test.ts`）用 `new Function` 把這一段
 * 真的跑起來 —— 驗行為，不是比字串。
 */
export const CHAT_MARKDOWN_BOOT = `
  function chatMarkdown(raw) {
    if (typeof raw !== 'string' || raw === '') return '';
    // 先跳脫整段：回覆裡的 HTML 一律當文字（模型偶爾會吐 <script> 或 <img onerror>）。
    // 跳脫之後才開始認 Markdown —— 後面組出來的標籤只可能來自這個函式自己。
    var text = raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
      .replace(/\\r\\n?/g, '\\n');

    // 行內程式碼裡的星號、直線、角括號都是「內容」不是 markup：先換成佔位符，最後再放回。
    // 佔位符用 Unicode 私用區（U+E000／U+E001）：不會跟正常文字撞，也不會被 HTML 解析吃掉。
    var open = String.fromCharCode(0xe000);
    var close = String.fromCharCode(0xe001);
    var codes = [];

    function inline(source) {
      var out = source.replace(/\`([^\`]+)\`/g, function (whole, code) {
        codes.push(code);
        return open + (codes.length - 1) + close;
      });
      out = out.replace(/\\[([^\\]]+)\\]\\(([^)\\s]+)\\)/g, function (whole, label, href) {
        // 只放行 http(s)、站內路徑與錨點；javascript:、data: 這種留在原地當純文字。
        var url = href.replace(/&amp;/g, '&');
        if (!/^(https?:\\/\\/|\\/|#)/i.test(url)) return whole;
        var external = /^https?:\\/\\//i.test(url);
        return '<a href="' + href + '"' + (external ? ' target="_blank" rel="noreferrer noopener"' : '') + '>' + label + '</a>';
      });
      out = out.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
      out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
      out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
      out = out.replace(/(^|[^*])\\*([^*\\n]+)\\*/g, '$1<em>$2</em>');
      return out;
    }

    var lines = text.split('\\n');
    var blocks = [];
    var paragraph = [];

    function flush() {
      if (!paragraph.length) return;
      // 段落裡的單一換行照原樣斷行：模型很常一行一句，靠空白行分段在對話裡太寬。
      blocks.push('<p>' + paragraph.map(function (line) { return inline(line); }).join('<br>') + '</p>');
      paragraph = [];
    }

    function cells(row) {
      var trimmed = row.trim();
      if (trimmed.charAt(0) === '|') trimmed = trimmed.slice(1);
      if (trimmed.charAt(trimmed.length - 1) === '|') trimmed = trimmed.slice(0, -1);
      return trimmed.split('|').map(function (cell) { return cell.trim(); });
    }

    var i = 0;
    while (i < lines.length) {
      var line = lines[i];

      if (/^\\s*$/.test(line)) {
        flush();
        i += 1;
        continue;
      }

      // 程式碼圍籬：串流中途還沒有收尾的那一行就當「後面全是程式碼」，收尾到了自然補上。
      if (/^\\s*(\`\`\`|~~~)/.test(line)) {
        flush();
        i += 1;
        var code = [];
        while (i < lines.length && !/^\\s*(\`\`\`|~~~)\\s*$/.test(lines[i])) {
          code.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        blocks.push('<pre><code>' + code.join('\\n') + '</code></pre>');
        continue;
      }

      var heading = line.match(/^\\s{0,3}(#{1,6})\\s+(.*)$/);
      if (heading) {
        flush();
        // 面板是頁面裡的區塊，不是文件大綱：# 從 h3 起算，字級才不會比頁面標題還大。
        var level = Math.min(heading[1].length + 2, 6);
        blocks.push('<h' + level + '>' + inline(heading[2]) + '</h' + level + '>');
        i += 1;
        continue;
      }

      if (/^\\s*(---|\\*\\*\\*|___)\\s*$/.test(line)) {
        flush();
        blocks.push('<hr>');
        i += 1;
        continue;
      }

      // 表格：上一行有直線、下一行是分隔列（--- 或 :---:）才算，段落裡剛好有直線不會中。
      if (
        line.indexOf('|') >= 0 &&
        i + 1 < lines.length &&
        /^\\s*\\|?\\s*:?-+:?\\s*(\\|\\s*:?-+:?\\s*)*\\|?\\s*$/.test(lines[i + 1])
      ) {
        flush();
        var head = cells(line);
        i += 2;
        var rows = [];
        while (i < lines.length && lines[i].indexOf('|') >= 0 && !/^\\s*$/.test(lines[i])) {
          rows.push(cells(lines[i]));
          i += 1;
        }
        // 表格在 20rem 的面板裡放不下就自己橫向捲，不要把整頁撐開。
        var table = '<div class="chat-md-tablewrap"><table><thead><tr>';
        table += head.map(function (cell) { return '<th>' + inline(cell) + '</th>'; }).join('');
        table += '</tr></thead><tbody>';
        table += rows
          .map(function (row) {
            return '<tr>' + row.map(function (cell) { return '<td>' + inline(cell) + '</td>'; }).join('') + '</tr>';
          })
          .join('');
        blocks.push(table + '</tbody></table></div>');
        continue;
      }

      // 引用：> 已經被跳脫成 &gt;。
      if (/^\\s*&gt;\\s?/.test(line)) {
        flush();
        var quoted = [];
        while (i < lines.length && /^\\s*&gt;\\s?/.test(lines[i])) {
          quoted.push(lines[i].replace(/^\\s*&gt;\\s?/, ''));
          i += 1;
        }
        blocks.push('<blockquote>' + quoted.map(function (quote) { return inline(quote); }).join('<br>') + '</blockquote>');
        continue;
      }

      // 清單：只有一種標記會一路吃下去（- 換成 1. 就開新的一份），縮排不支援巢狀。
      var bullet = /^\\s*[-*+]\\s+(.*)$/.test(line) ? /^\\s*[-*+]\\s+(.*)$/ : null;
      var ordered = !bullet && /^\\s*\\d{1,3}[.)]\\s+(.*)$/.test(line) ? /^\\s*\\d{1,3}[.)]\\s+(.*)$/ : null;
      if (bullet || ordered) {
        flush();
        var pattern = bullet || ordered;
        var items = [];
        while (i < lines.length) {
          var item = lines[i].match(pattern);
          if (!item) break;
          items.push('<li>' + inline(item[1]) + '</li>');
          i += 1;
        }
        blocks.push('<' + (bullet ? 'ul' : 'ol') + '>' + items.join('') + '</' + (bullet ? 'ul' : 'ol') + '>');
        continue;
      }

      paragraph.push(line.trim());
      i += 1;
    }
    flush();

    return blocks.join('').replace(new RegExp(open + '(\\\\d+)' + close, 'g'), function (whole, index) {
      return '<code>' + codes[Number(index)] + '</code>';
    });
  }
`;
