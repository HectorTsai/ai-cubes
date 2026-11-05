/* LinguaLoop 前端交互：闪卡记忆、语法/听力测验、口语跟读 */
(function () {
  "use strict";

  const study = document.getElementById("study");
  if (!study) return;

  const kind = study.dataset.kind;
  const dataEl = document.getElementById("study-data");
  const data = dataEl ? JSON.parse(dataEl.textContent) : {};
  const lessonId = study.dataset.lessonId ? Number(study.dataset.lessonId) : null;
  const lessonXp = Number(study.dataset.xp || 0) || 0;
  const minutes = Number(study.dataset.minutes || 8) || 8;
  const lang = study.dataset.lang || "en";
  const speech = study.dataset.speech || "en-US";
  const accent = study.dataset.accent || "#5b6cff";

  const progressFill = document.querySelector(".study-top .progress-fill");
  const countEl = document.getElementById("study-count");

  function setProgress(done, total) {
    const pct = total ? (done / total) * 100 : 0;
    if (progressFill) {
      progressFill.style.width = pct + "%";
      progressFill.style.background = accent;
    }
    if (countEl) countEl.textContent = done + " / " + total;
  }

  async function api(url, body) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      return null;
    }
  }

  function updateHeader(xp) {
    const num = document.querySelector(".xp-num");
    if (num && typeof xp === "number") num.textContent = xp + " XP";
  }

  function toastAchievements(list) {
    if (!list || !list.length) return;
    let box = document.querySelector(".achv-toast");
    if (!box) {
      box = document.createElement("div");
      box.className = "achv-toast";
      document.body.appendChild(box);
    }
    list.forEach(function (a) {
      const item = document.createElement("div");
      item.className = "item";
      item.innerHTML = '<span style="font-size:26px">' + a.icon + "</span><div><b>解锁成就： " + a.title + "</b><div class='small muted'>" + a.description + "</div></div>";
      box.appendChild(item);
      setTimeout(function () {
        item.style.transition = "opacity .4s";
        item.style.opacity = "0";
        setTimeout(function () { item.remove(); }, 400);
      }, 4200);
    });
  }

  function finishModal(opts) {
    const mask = document.createElement("div");
    mask.className = "modal-mask";
    const earned = opts.earned && opts.earned.length
      ? '<div class="row" style="justify-content:center;gap:8px;margin-top:12px;flex-wrap:wrap">' +
        opts.earned.map(function (a) { return '<span class="badge">' + a.icon + " " + a.title + "</span>"; }).join("") +
        "</div>"
      : "";
    mask.innerHTML =
      '<div class="modal">' +
      '<div class="modal-emoji">' + (opts.emoji || "🎉") + "</div>" +
      "<h2>" + (opts.title || "练习完成！") + "</h2>" +
      (opts.scoreHtml ? '<div style="margin:10px 0">' + opts.scoreHtml + "</div>" : "") +
      '<div class="row" style="justify-content:center;gap:16px;margin-top:10px">' +
      (typeof opts.xp === "number" ? '<span class="badge">⭐ +' + opts.xp + " XP</span>" : "") +
      (typeof opts.streak === "number" && opts.streak > 0 ? '<span class="badge">🔥 连续 ' + opts.streak + " 天</span>" : "") +
      "</div>" +
      earned +
      '<div class="row" style="justify-content:center;gap:10px;margin-top:22px">' +
      '<a class="btn btn-ghost" href="/learn">返回学习中心</a>' +
      '<a class="btn btn-primary" href="' + (opts.next || "/learn") + '">继续学习 →</a>' +
      "</div></div>";
    document.body.appendChild(mask);
  }

  function speak(text) {
    if (!("speechSynthesis" in window)) {
      alert("当前浏览器不支持语音合成，请使用 Chrome / Edge。");
      return;
    }
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = speech;
    u.rate = kind === "listening" ? 0.92 : 1;
    window.speechSynthesis.speak(u);
    return u;
  }

  /* ---------------- 单词记忆（SRS 闪卡） ---------------- */
  if (kind === "vocab") {
    const words = data.words || [];
    const card = document.getElementById("flashcard");
    const termEl = document.getElementById("fc-term");
    const readEl = document.getElementById("fc-reading");
    const meanEl = document.getElementById("fc-meaning");
    const exEl = document.getElementById("fc-example");
    const posEl = document.getElementById("fc-pos");
    const gradeRow = document.getElementById("grade-row");

    let idx = 0;
    let sessionXp = 0;

    function render() {
      const w = words[idx];
      if (!w) return complete();
      card.classList.remove("flipped");
      termEl.textContent = w.term;
      readEl.textContent = w.reading || "";
      meanEl.textContent = w.meaning;
      exEl.textContent = w.example ? w.example + (w.exampleMeaning ? " —— " + w.exampleMeaning : "") : "";
      posEl.textContent = w.pos || "";
      setProgress(idx, words.length);
    }

    card.addEventListener("click", function () {
      card.classList.toggle("flipped");
    });

    gradeRow.querySelectorAll(".grade-btn").forEach(function (btn) {
      btn.addEventListener("click", async function () {
        const w = words[idx];
        if (!w) return;
        const grade = Number(btn.dataset.g);
        btn.disabled = true;
        const r = await api("/api/review", { vocabId: w.id, grade: grade, lang: lang });
        btn.disabled = false;
        if (r) {
          sessionXp += grade >= 2 ? 2 : 1;
          updateHeader(r.xp);
          toastAchievements(r.earned);
        }
        idx++;
        if (idx >= words.length) complete();
        else render();
      });
    });

    function complete() {
      setProgress(words.length, words.length);
      finishModal({
        emoji: "🃏",
        title: "本轮单词复习完成！",
        scoreHtml: '<div class="score-pill" style="color:' + accent + '">' + words.length + " <span style='font-size:16px'>个单词</span></div>",
        xp: sessionXp,
      });
    }

    render();
    return;
  }

  /* ---------------- 语法 / 听力（测验） ---------------- */
  if (kind === "grammar" || kind === "listening") {
    const isListening = kind === "listening";
    const steps = isListening
      ? (data.items || []).map(function (i) {
          return {
            audio: i.text,
            translation: i.translation,
            hint: i.hint,
            q: i.q,
            options: i.options,
            answer: i.answer,
            explain: "原文：" + i.text + "（" + i.translation + "）",
          };
        })
      : (data.questions || []).map(function (q) {
          return { q: q.q, options: q.options, answer: q.answer, explain: q.explain };
        });

    const idxEl = document.getElementById("quiz-idx");
    const scoreEl = document.getElementById("quiz-score");
    const qEl = document.getElementById("quiz-q");
    const optEl = document.getElementById("quiz-options");
    const expEl = document.getElementById("quiz-explain");
    const nextBtn = document.getElementById("quiz-next");
    const playBtn = document.getElementById("play-btn");
    const revealBtn = document.getElementById("reveal-btn");
    const transcriptEl = document.getElementById("audio-transcript");

    let idx = 0;
    let correct = 0;
    let answered = false;

    function render() {
      const s = steps[idx];
      if (!s) return complete();
      answered = false;
      idxEl.textContent = "第 " + (idx + 1) + " / " + steps.length + " 题";
      scoreEl.textContent = "答对 " + correct;
      qEl.textContent = s.q;
      expEl.classList.add("hidden");
      nextBtn.classList.add("hidden");
      optEl.innerHTML = "";
      if (revealBtn) revealBtn.classList.remove("hidden");
      if (transcriptEl) {
        transcriptEl.classList.add("hidden");
        transcriptEl.firstElementChild.textContent = s.translation || "";
      }
      s.options.forEach(function (opt, i) {
        const b = document.createElement("button");
        b.className = "quiz-option";
        b.textContent = opt;
        b.addEventListener("click", function () { choose(i, b); });
        optEl.appendChild(b);
      });
      setProgress(idx, steps.length);
    }

    function choose(i, btn) {
      if (answered) return;
      answered = true;
      const s = steps[idx];
      const buttons = Array.from(optEl.querySelectorAll(".quiz-option"));
      buttons.forEach(function (b, bi) {
        if (bi === s.answer) b.classList.add("correct");
      });
      if (i !== s.answer) btn.classList.add("wrong");
      else correct++;
      scoreEl.textContent = "答对 " + correct;
      expEl.textContent = (i === s.answer ? "✅ 回答正确！" : "❌ 正确答案是：" + s.options[s.answer] + "。") + " " + (s.explain || "");
      expEl.classList.remove("hidden");
      if (revealBtn) revealBtn.classList.add("hidden");
      nextBtn.classList.remove("hidden");
      nextBtn.textContent = idx + 1 >= steps.length ? "查看结果 →" : "下一题 →";
    }

    nextBtn.addEventListener("click", function () {
      idx++;
      if (idx >= steps.length) complete();
      else render();
    });

    if (playBtn) {
      playBtn.addEventListener("click", function () {
        const s = steps[idx];
        if (!s) return;
        playBtn.classList.add("playing");
        const u = speak(s.audio);
        if (u) u.onend = function () { playBtn.classList.remove("playing"); };
        setTimeout(function () { playBtn.classList.remove("playing"); }, 4000);
      });
    }
    if (revealBtn) {
      revealBtn.addEventListener("click", function () {
        const s = steps[idx];
        if (!s) return;
        transcriptEl.firstElementChild.textContent = s.audio + "\n" + (s.translation || "");
        transcriptEl.classList.remove("hidden");
        revealBtn.classList.add("hidden");
      });
    }

    async function complete() {
      optEl.innerHTML = "";
      setProgress(steps.length, steps.length);
      const r = await api("/api/complete", {
        lessonId: lessonId,
        skill: kind,
        correct: correct,
        total: steps.length,
        minutes: minutes,
        xp: lessonXp,
        lang: lang,
      });
      if (r) updateHeader(r.xp);
      toastAchievements(r && r.earned);
      const pct = Math.round((correct / steps.length) * 100);
      const emoji = pct >= 90 ? "🏆" : pct >= 60 ? "👍" : "💪";
      finishModal({
        emoji: emoji,
        title: pct >= 90 ? "表现出色！" : pct >= 60 ? "完成练习！" : "再接再厉！",
        scoreHtml: '<div class="score-pill" style="color:' + accent + '">' + correct + " / " + steps.length + " <span style='font-size:16px'>正确</span></div>",
        xp: lessonXp,
        streak: r && r.streak,
        earned: r && r.earned,
      });
    }

    render();
    return;
  }

  /* ---------------- 口语跟读 ---------------- */
  if (kind === "speaking") {
    const items = data.items || [];
    const idxEl = document.getElementById("quiz-idx");
    const scoreEl = document.getElementById("quiz-score");
    const targetEl = document.getElementById("speak-target");
    const readingEl = document.getElementById("speak-reading");
    const transEl = document.getElementById("speak-translation");
    const listenBtn = document.getElementById("listen-btn");
    const micBtn = document.getElementById("mic-btn");
    const hintEl = document.getElementById("mic-hint");
    const transcriptEl = document.getElementById("transcript");
    const resultEl = document.getElementById("speak-result");
    const nextBtn = document.getElementById("quiz-next");

    let idx = 0;
    let passed = 0;
    let recording = false;

    function normalize(s) {
      return (s || "")
        .toLowerCase()
        .replace(/[.,!?¿¡。、！？，；：""''·\-\s]/g, "");
    }

    function similarity(a, b) {
      const s1 = normalize(a);
      const s2 = normalize(b);
      if (!s1 || !s2) return 0;
      const n = s1.length;
      const m = s2.length;
      const dp = new Array(m + 1).fill(0);
      for (let i = 1; i <= n; i++) {
        let prev = 0;
        for (let j = 1; j <= m; j++) {
          const tmp = dp[j];
          dp[j] = s1[i - 1] === s2[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]);
          prev = tmp;
        }
      }
      return dp[m] / Math.max(n, m);
    }

    function render() {
      const it = items[idx];
      if (!it) return complete();
      idxEl.textContent = "第 " + (idx + 1) + " / " + items.length + " 句";
      scoreEl.textContent = "已完成 " + passed;
      targetEl.textContent = it.text;
      readingEl.textContent = it.reading || "";
      transEl.textContent = it.translation || "";
      transcriptEl.textContent = "";
      transcriptEl.classList.remove("hidden");
      hintEl.textContent = "点击麦克风，跟着示范朗读这句话";
      resultEl.innerHTML = "";
      nextBtn.classList.add("hidden");
      setProgress(idx, items.length);
    }

    listenBtn.addEventListener("click", function () {
      const it = items[idx];
      if (it) speak(it.text);
    });

    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      hintEl.textContent = "⚠️ 当前浏览器不支持语音识别，建议使用 Chrome / Edge。你也可以先听示范自行跟读。";
      micBtn.disabled = true;
      micBtn.style.opacity = "0.5";
      micBtn.addEventListener("click", function () {
        nextBtn.classList.remove("hidden");
      });
    } else {
      micBtn.addEventListener("click", function () {
        const it = items[idx];
        if (!it) return;
        const rec = new Recognition();
        rec.lang = speech;
        rec.interimResults = true;
        rec.continuous = false;
        rec.maxAlternatives = 1;
        recording = true;
        micBtn.classList.add("recording");
        hintEl.textContent = "🎙 正在聆听……请朗读上面的句子";
        transcriptEl.textContent = "";
        let finalText = "";
        rec.onresult = function (e) {
          let interim = "";
          for (let i = e.resultIndex; i < e.results.length; i++) {
            if (e.results[i].isFinal) finalText += e.results[i][0].transcript;
            else interim += e.results[i][0].transcript;
          }
          transcriptEl.textContent = finalText || interim;
        };
        rec.onerror = function () {
          recording = false;
          micBtn.classList.remove("recording");
          hintEl.textContent = "识别失败，请检查麦克风权限后重试。";
        };
        rec.onend = async function () {
          recording = false;
          micBtn.classList.remove("recording");
          const sim = similarity(finalText, it.text);
          const pct = Math.round(sim * 100);
          const ok = sim >= 0.6;
          if (ok) passed++;
          scoreEl.textContent = "已完成 " + passed;
          const cls = sim >= 0.85 ? "great" : sim >= 0.6 ? "ok" : "bad";
          const msg = sim >= 0.85 ? "发音标准，太棒了！" : sim >= 0.6 ? "不错，再清晰一点会更好。" : "再听一次示范，放慢语速试试。";
          resultEl.innerHTML =
            '<div class="result-banner ' + cls + '"><div class="score-pill">' + pct + '%</div>' + msg +
            '<div class="small muted" style="margin-top:6px">识别到：' + (finalText || "（没有识别到语音）") + "</div></div>";
          hintEl.textContent = "可以多跟读几遍，直到发音标准。";
          nextBtn.classList.remove("hidden");
        };
        try {
          rec.start();
        } catch (e) {
          micBtn.classList.remove("recording");
        }
      });
    }

    nextBtn.addEventListener("click", async function () {
      idx++;
      if (idx >= items.length) complete();
      else render();
    });

    async function complete() {
      setProgress(items.length, items.length);
      const r = await api("/api/complete", {
        lessonId: lessonId,
        skill: "speaking",
        correct: passed,
        total: items.length,
        minutes: minutes,
        xp: lessonXp,
        lang: lang,
      });
      if (r) updateHeader(r.xp);
      toastAchievements(r && r.earned);
      const pct = items.length ? Math.round((passed / items.length) * 100) : 0;
      finishModal({
        emoji: "🎤",
        title: "跟读练习完成！",
        scoreHtml: '<div class="score-pill" style="color:' + accent + '">' + pct + "% <span style='font-size:16px'>达标率</span></div>",
        xp: lessonXp,
        streak: r && r.streak,
        earned: r && r.earned,
      });
    }

    render();
    return;
  }
})();
