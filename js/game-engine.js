/* ==========================================================
   Game engine — drives game.html
   URL usage: game.html?id=g22-revaluation-desk
   Loads games/manifest.json -> games/<id>.json and runs a
   step-by-step accounting simulation. Each correct answer posts
   its effects to the firm's books (the live Balance Sheet panel).
   Scores go to the same Firestore leaderboard as the quizzes,
   under the id  "game-<gameId>".
   ========================================================== */

(async function () {
  QuizApp.renderTopbar();
  const esc = QuizApp.escapeHtml;
  const params = new URLSearchParams(location.search);
  const gameId = params.get("id");
  const root = document.getElementById("gameRoot");

  if (!gameId) {
    root.innerHTML = `<div class="empty-note">No game selected. <a href="index.html">Go back to the game list</a>.</div>`;
    return;
  }

  let manifest, entry, base;
  try {
    manifest = await (await fetch("games/manifest.json")).json();
    entry = manifest.find((g) => g.id === gameId);
    if (!entry) throw new Error("Game not found in manifest");
    base = await (await fetch(entry.file)).json();
  } catch (e) {
    root.innerHTML = `<div class="empty-note">Couldn't load this game (${esc(e.message)}). <a href="index.html">Go back</a>.</div>`;
    return;
  }

  document.title = base.title + " — Simulation";

  /* ---------------- helpers ---------------- */
  const fmt = (n) => {
    const r = Math.round(n);
    const s = Math.abs(r).toLocaleString("en-IN");
    return r < 0 ? "(" + s + ")" : s;
  };
  const fmtSigned = (n) => (n > 0 ? "+" : "\u2212") + Math.abs(Math.round(n)).toLocaleString("en-IN");
  const parseNum = (s) => {
    const t = String(s).replace(/[,\s\u20B9]|Rs\.?/gi, "");
    if (t === "" || !/^-?\d+(\.\d+)?$/.test(t)) return NaN;
    return parseFloat(t);
  };
  const para = (s) => esc(s).replace(/\n/g, "<br>");
  const TYPE_LABEL = {
    choice: "Decision", multi: "Decision", number: "Calculation", ratio: "Ratio desk",
    grid: "Workings", journal: "Journal entry"
  };
  const MULT = [1, 0.6, 0.3];

  function boot(learnerName) {
    const maxPoints = base.steps.reduce((a, s) => a + s.points, 0);
    const labelOf = {};
    base.board.lines.forEach((l) => (labelOf[l.id] = l.label));
    const idx = manifest.findIndex((g) => g.id === gameId);
    const nextEntry = idx >= 0 ? manifest[idx + 1] : null;

    let state, stepIdx, score, streak, bestStreak, log, attempts, hintUsed, stepDone, lastDelta;
    let questionOpen = false;

    root.innerHTML = `
      <div class="quiz-header game-head">
        <span class="tag">${esc(entry.moduleTitle)}</span>
        <span class="tag tag-diff">${esc(base.difficulty)}</span>
        <h1>${esc(base.title)}</h1>
        <p style="color:var(--ink-soft);margin:0;">${esc(base.subtitle)}</p>
        <div class="game-hud">
          <span class="pill" id="hudStep">Briefing</span>
          <span class="pill pill-gold" id="hudScore">Score 0</span>
          <span class="pill pill-fire" id="hudStreak" hidden></span>
        </div>
        <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
      </div>
      <div class="game-layout">
        <section class="game-main" id="gameMain" aria-live="polite"></section>
        <aside class="sim-board">
          <details id="boardDetails">
            <summary><span id="boardTitle">Opening Balance Sheet</span><span class="board-total" id="boardTotal"></span></summary>
            <div class="board-body" id="boardBody"></div>
          </details>
        </aside>
      </div>`;

    const $ = (id) => document.getElementById(id);
    const mainEl = $("gameMain");
    const details = $("boardDetails");
    details.open = !window.matchMedia("(max-width: 900px)").matches;

    /* ---------------- HUD ---------------- */
    function renderHud() {
      const n = base.steps.length;
      $("hudStep").textContent = stepIdx < 0 ? "Briefing" : stepIdx >= n ? "Complete" : `Step ${stepIdx + 1} of ${n}`;
      $("hudScore").textContent = `Score ${score}`;
      const s = $("hudStreak");
      if (streak >= 2) { s.hidden = false; s.textContent = `\uD83D\uDD25 Streak \u00D7${streak}`; } else s.hidden = true;
      const done = stepIdx < 0 ? 0 : Math.min(stepIdx + (stepDone ? 1 : 0), n);
      $("progressFill").style.width = Math.round((done / n) * 100) + "%";
    }

    /* ---------------- Books panel ---------------- */
    function renderBoard(delta) {
      delta = delta || {};
      const part = (side) => {
        const ls = base.board.lines.filter((l) => l.side === side && (!l.hide0 || state[l.id] !== 0));
        const total = base.board.lines.filter((l) => l.side === side).reduce((a, l) => a + state[l.id], 0);
        const rows = ls.map((l) => {
          const d = delta[l.id];
          return `<div class="b-row${d ? " changed" : ""}"><span class="b-label">${esc(l.label)}</span>` +
            `<span class="b-amt${state[l.id] < 0 ? " neg" : ""}">${fmt(state[l.id])}` +
            (d ? `<small class="b-delta ${d > 0 ? "up" : "down"}">${fmtSigned(d)}</small>` : "") + `</span></div>`;
        }).join("");
        return { rows, total };
      };
      const L = part("L"), A = part("A");
      const ok = L.total === A.total;
      $("boardBody").innerHTML = `
        <div class="b-col"><div class="b-head">Liabilities</div>${L.rows}<div class="b-tot"><span>Total</span><b>${fmt(L.total)}</b></div></div>
        <div class="b-col"><div class="b-head">Assets</div>${A.rows}<div class="b-tot"><span>Total</span><b>${fmt(A.total)}</b></div></div>
        <div class="b-status ${ok ? "ok" : "bad"}" id="boardStatus">${ok ? "\u2714 The books balance" : "\u2716 Out of balance by " + fmt(Math.abs(L.total - A.total))}</div>`;
      $("boardTotal").textContent = "Rs. " + fmt(L.total);
      $("boardTitle").textContent = stepIdx < 0 ? "Opening Balance Sheet" : stepIdx >= base.steps.length ? "Balance Sheet of the new firm" : "The firm's books \u2014 live";
    }

    function applyEffects(effects) {
      const delta = {};
      Object.keys(effects || {}).forEach((k) => {
        state[k] += effects[k];
        delta[k] = effects[k];
      });
      lastDelta = delta;
      renderBoard(delta);
    }

    /* ---------------- The question (expandable on every step) ---------------- */
    function openingSheet() {
      const side = (s) => {
        const ls = base.board.lines.filter((l) => l.side === s && l.amount !== 0);
        const total = ls.reduce((a, l) => a + l.amount, 0);
        return `<div class="oq-col"><div class="b-head">${s === "L" ? "Liabilities" : "Assets"}</div>` +
          ls.map((l) => `<div class="b-row"><span class="b-label">${esc(l.label)}</span><span class="b-amt${l.amount < 0 ? " neg" : ""}">${fmt(l.amount)}</span></div>`).join("") +
          `<div class="b-tot"><span>Total</span><b>${fmt(total)}</b></div></div>`;
      };
      return `<div class="oq-grid">${side("L")}${side("A")}</div>`;
    }

    function questionPanel() {
      return `<details class="g-question" id="qPanel"${questionOpen ? " open" : ""}>
        <summary>View the question and adjustments</summary>
        <div class="g-q-body">
          <p class="g-story">${para(base.scenario)}</p>
          <h4 class="g-sub">Terms of admission</h4>
          <ul class="g-terms">${base.terms.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
          <h4 class="g-sub">Balance Sheet before admission</h4>
          ${openingSheet()}
        </div>
      </details>`;
    }

    function bindQuestionPanel() {
      const p = $("qPanel");
      if (p) p.addEventListener("toggle", () => { questionOpen = p.open; });
    }

    /* ---------------- Briefing ---------------- */
    function renderBriefing() {
      mainEl.innerHTML = `
        <div class="g-card">
          <div class="g-eyebrow">Mission briefing</div>
          <h2>${esc(base.title)}</h2>
          <p class="g-story">${para(base.scenario)}</p>
          <h4 class="g-sub">Terms of admission</h4>
          <ul class="g-terms">${base.terms.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
          <div class="g-how">
            <strong>How it works.</strong> The panel shows the firm's Balance Sheet. Answer each step correctly and your entries are posted to the books automatically.
            Full marks for a first-time answer; points reduce with each retry or hint. Finish with the books balanced.
          </div>
          <div class="g-actions"><button class="btn btn-primary" id="startBtn">Start simulation &rarr;</button></div>
          <p class="g-source">${base.steps.length} steps &middot; ${maxPoints} points</p>
        </div>`;
      $("startBtn").addEventListener("click", () => { stepIdx = 0; renderStep(); });
    }

    /* ---------------- Step widgets ---------------- */
    function widget(step) {
      if (step.type === "choice") {
        return step.options.map((o, i) => `<label class="opt"><input type="radio" name="opt" value="${i}"><span>${esc(o)}</span></label>`).join("");
      }
      if (step.type === "multi") {
        return `<p class="g-note">Select all that apply.</p>` +
          step.options.map((o, i) => `<label class="opt"><input type="checkbox" name="opt" value="${i}"><span>${esc(o)}</span></label>`).join("");
      }
      if (step.type === "number") {
        return `<div class="g-inputrow"><span class="g-unit">Rs.</span><input class="g-in" data-i="0" type="text" inputmode="decimal" autocomplete="off" placeholder="Enter amount"></div>`;
      }
      if (step.type === "ratio") {
        return `<div class="g-ratio">` + step.labels.map((l, i) =>
          `<div class="g-ratio-cell"><label>${esc(l)}</label><input class="g-in" data-i="${i}" type="text" inputmode="numeric" autocomplete="off" placeholder="?"></div>`
        ).join('<span class="g-colon">:</span>') + `</div>`;
      }
      if (step.type === "grid") {
        return step.rows.map((r, i) =>
          `<div class="g-grid-row"><label>${esc(r.label)}</label><div class="g-inputrow"><span class="g-unit">${esc(step.col)}</span>` +
          `<input class="g-in" data-i="${i}" type="text" inputmode="decimal" autocomplete="off" placeholder="0"></div></div>`
        ).join("");
      }
      if (step.type === "journal") {
        const opts = `<option value="">\u2014 choose account \u2014</option>` + base.accounts.map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join("");
        const rows = step.lines.map((_, i) =>
          `<div class="jr-row" data-i="${i}"><select class="jr-acct">${opts}</select>` +
          `<input class="jr-dr g-in" type="text" inputmode="decimal" autocomplete="off" placeholder="Dr">` +
          `<input class="jr-cr g-in" type="text" inputmode="decimal" autocomplete="off" placeholder="Cr"></div>`
        ).join("");
        return `<div class="jr-head"><span>Account</span><span>Dr (Rs.)</span><span>Cr (Rs.)</span></div>${rows}` +
          `<p class="jr-narr">( ${esc(step.narration)} )</p>` +
          `<p class="g-note">Enter each amount in ONE column only \u2014 Dr or Cr.</p>`;
      }
      return "";
    }

    /* ---------------- Grading ---------------- */
    const ins = () => Array.from(mainEl.querySelectorAll("#stepBody input.g-in"));
    const mark = (el, ok) => { el.classList.remove("ok", "bad"); el.classList.add(ok ? "ok" : "bad"); };
    const unmark = () => mainEl.querySelectorAll("#stepBody .ok, #stepBody .bad").forEach((e) => e.classList.remove("ok", "bad"));

    function ratioMatch(vals, ans) {
      if (vals.some((v) => isNaN(v) || v <= 0)) return false;
      return vals.every((v, i) => Math.abs(v * ans[0] - ans[i] * vals[0]) < 1e-9);
    }

    function grade(step) {
      unmark();
      if (step.type === "choice") {
        const c = mainEl.querySelector('input[name="opt"]:checked');
        if (!c) return { empty: true };
        const ok = +c.value === step.answer;
        c.closest(".opt").classList.add(ok ? "review-correct" : "review-wrong");
        return { ok };
      }
      if (step.type === "multi") {
        const picked = Array.from(mainEl.querySelectorAll('input[name="opt"]:checked')).map((c) => +c.value).sort();
        if (!picked.length) return { empty: true };
        const ok = picked.length === step.answer.length && picked.every((v, i) => v === step.answer[i]);
        const right = picked.filter((v) => step.answer.includes(v)).length;
        return { ok, info: ok ? "" : `${right} of your ${picked.length} pick${picked.length > 1 ? "s are" : " is"} right, and ${step.answer.length} item${step.answer.length > 1 ? "s" : ""} should be selected.` };
      }
      if (step.type === "number") {
        const el = ins()[0], v = parseNum(el.value);
        if (isNaN(v)) return { empty: true };
        const ok = Math.abs(v - step.answer) <= (step.tol || 0);
        mark(el, ok);
        return { ok };
      }
      if (step.type === "ratio") {
        const els = ins(), vals = els.map((e) => parseNum(e.value));
        if (vals.some((v) => isNaN(v))) return { empty: true };
        const ok = ratioMatch(vals, step.answer);
        els.forEach((e) => mark(e, ok));
        return { ok, info: ok ? "" : "Remember: a ratio can be written in any equivalent form, but all parts must be in proportion." };
      }
      if (step.type === "grid") {
        const els = ins(), vals = els.map((e) => parseNum(e.value));
        if (vals.some((v) => isNaN(v))) return { empty: true };
        let right = 0;
        vals.forEach((v, i) => {
          const ok = Math.abs(v - step.rows[i].a) <= (step.tol || 0);
          if (ok) right++;
          mark(els[i], ok);
        });
        return { ok: right === vals.length, info: right === vals.length ? "" : `${right} of ${vals.length} figures are right.` };
      }
      if (step.type === "journal") {
        const tol = step.tol || 0;
        const exp = step.lines.map((l) => ({ acct: l.acct, side: l.dr != null ? "dr" : "cr", amt: l.dr != null ? l.dr : l.cr, used: false }));
        const rows = Array.from(mainEl.querySelectorAll("#stepBody .jr-row"));
        let empty = true, right = 0, allOk = true;
        rows.forEach((row) => {
          const acct = row.querySelector(".jr-acct").value;
          const dr = parseNum(row.querySelector(".jr-dr").value), cr = parseNum(row.querySelector(".jr-cr").value);
          const drv = isNaN(dr) ? 0 : dr, crv = isNaN(cr) ? 0 : cr;
          if (acct || drv || crv) empty = false;
          let ok = false;
          if (acct && (drv > 0) !== (crv > 0)) {
            const side = drv > 0 ? "dr" : "cr", amt = drv > 0 ? drv : crv;
            const k = exp.findIndex((e) => !e.used && e.acct === acct && e.side === side && Math.abs(e.amt - amt) <= tol);
            if (k >= 0) { exp[k].used = true; ok = true; }
          }
          row.classList.remove("ok", "bad");
          row.classList.add(ok ? "ok" : "bad");
          if (ok) right++; else allOk = false;
        });
        if (empty) { rows.forEach((r) => r.classList.remove("ok", "bad")); return { empty: true }; }
        return { ok: allOk, info: allOk ? "" : `${right} of ${rows.length} lines are right. Check the account, the amount and whether it belongs in Dr or Cr.` };
      }
      return { ok: false };
    }

    function reveal(step) {
      unmark();
      if (step.type === "choice") {
        const c = mainEl.querySelector(`input[name="opt"][value="${step.answer}"]`);
        c.checked = true; c.closest(".opt").classList.add("review-correct");
      } else if (step.type === "multi") {
        mainEl.querySelectorAll('input[name="opt"]').forEach((c) => {
          c.checked = step.answer.includes(+c.value);
          if (c.checked) c.closest(".opt").classList.add("review-correct");
        });
      } else if (step.type === "number") {
        const el = ins()[0]; el.value = step.answer; mark(el, true);
      } else if (step.type === "ratio") {
        ins().forEach((e, i) => { e.value = step.answer[i]; mark(e, true); });
      } else if (step.type === "grid") {
        ins().forEach((e, i) => { e.value = step.rows[i].a; mark(e, true); });
      } else if (step.type === "journal") {
        Array.from(mainEl.querySelectorAll("#stepBody .jr-row")).forEach((row, i) => {
          const l = step.lines[i];
          row.querySelector(".jr-acct").value = l.acct;
          row.querySelector(".jr-dr").value = l.dr != null ? l.dr : "";
          row.querySelector(".jr-cr").value = l.cr != null ? l.cr : "";
          row.classList.remove("bad"); row.classList.add("ok");
        });
      }
    }

    function lockStep() {
      mainEl.querySelectorAll("#stepBody input, #stepBody select").forEach((e) => (e.disabled = true));
    }

    /* ---------------- Step flow ---------------- */
    function effectChips(step) {
      const keys = Object.keys(step.effects || {});
      if (!keys.length) return "";
      return `<div class="g-chips"><span class="g-chips-label">Books updated:</span>` +
        keys.map((k) => `<span class="chip ${step.effects[k] > 0 ? "up" : "down"}">${esc(labelOf[k])} ${fmtSigned(step.effects[k])}</span>`).join("") + `</div>`;
    }

    function renderLog() {
      if (!log.length) return "";
      return `<div class="g-log"><div class="g-log-head">Completed steps</div>` +
        log.slice().reverse().map((l) => `<div class="g-log-row"><span>\u2714 ${esc(l.title)}</span><b>${l.revealed ? "answer shown" : "+" + l.pts}</b></div>`).join("") + `</div>`;
    }

    function renderStep() {
      const step = base.steps[stepIdx];
      attempts = 0; hintUsed = false; stepDone = false;
      renderHud();
      mainEl.innerHTML = questionPanel() + `
        <div class="g-card step-card">
          <div class="g-eyebrow">Step ${stepIdx + 1} of ${base.steps.length} &middot; ${TYPE_LABEL[step.type]} &middot; ${step.points} pts</div>
          <h2>${esc(step.title)}</h2>
          <p class="g-prompt">${para(step.prompt)}</p>
          <div id="stepBody">${widget(step)}</div>
          <div id="feedback"></div>
          <div class="g-actions" id="actions">
            <button class="btn btn-primary" id="checkBtn">Check answer</button>
            <button class="btn btn-ghost" id="hintBtn">\uD83D\uDCA1 Hint (\u221225%)</button>
            <button class="btn btn-ghost" id="revealBtn" hidden>Show the answer</button>
          </div>
        </div>${renderLog()}`;
      bindQuestionPanel();
      $("checkBtn").addEventListener("click", onCheck);
      $("hintBtn").addEventListener("click", onHint);
      $("revealBtn").addEventListener("click", onReveal);
      mainEl.querySelectorAll("#stepBody input.g-in").forEach((el) =>
        el.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); onCheck(); } }));
      renderBoard({});
    }

    function setFeedback(cls, html) {
      $("feedback").innerHTML = `<div class="fb ${cls}">${html}</div>`;
    }

    function onHint() {
      const step = base.steps[stepIdx];
      if (hintUsed) return;
      hintUsed = true;
      $("hintBtn").disabled = true;
      $("hintBtn").textContent = "\uD83D\uDCA1 Hint used";
      const prev = $("feedback").innerHTML;
      $("feedback").innerHTML = prev + `<div class="fb hint">\uD83D\uDCA1 ${esc(step.hint)}</div>`;
    }

    function finishStep(pts, revealed, explainHtml) {
      const step = base.steps[stepIdx];
      stepDone = true;
      score += pts;
      log.push({ title: step.title, pts, revealed });
      lockStep();
      applyEffects(step.effects);
      renderHud();
      const last = stepIdx === base.steps.length - 1;
      $("actions").innerHTML = `<button class="btn btn-primary" id="nextBtn">${last ? "Close the books \u2192" : "Next step \u2192"}</button>`;
      $("nextBtn").addEventListener("click", () => {
        stepIdx++;
        if (stepIdx >= base.steps.length) renderFinal(); else renderStep();
        window.scrollTo({ top: Math.max(0, document.querySelector(".game-head").offsetTop - 10), behavior: "smooth" });
      });
      $("feedback").innerHTML = explainHtml;
    }

    function onCheck() {
      if (stepDone) return;
      const step = base.steps[stepIdx];
      const res = grade(step);
      if (res.empty) {
        setFeedback("warn", step.type === "journal" ? "Fill in the journal lines first." : step.type === "choice" || step.type === "multi" ? "Choose an answer first." : "Fill in every box first (numbers only).");
        return;
      }
      if (res.ok) {
        const pts = Math.round(step.points * MULT[Math.min(attempts, 2)] * (hintUsed ? 0.75 : 1));
        streak = attempts === 0 && !hintUsed ? streak + 1 : 0;
        bestStreak = Math.max(bestStreak, streak);
        const praise = attempts === 0 && !hintUsed ? "Correct first time!" : "Correct!";
        finishStep(pts, false,
          `<div class="fb ok"><b>\u2714 ${praise} +${pts} pts</b><p>${esc(step.explain)}</p>${effectChips(step)}</div>`);
      } else {
        attempts++;
        streak = 0;
        renderHud();
        const left = attempts >= 3;
        setFeedback("bad", `<b>\u2716 Not quite.</b> ${esc(res.info || "Have another look and try again.")}` +
          (hintUsed ? "" : " Stuck? Use the hint.") + (left ? " Or reveal the answer to move on (0 points)." : ""));
        if (hintUsed) $("feedback").insertAdjacentHTML("beforeend", `<div class="fb hint">\uD83D\uDCA1 ${esc(step.hint)}</div>`);
        if (left) $("revealBtn").hidden = false;
      }
    }

    function onReveal() {
      if (stepDone) return;
      const step = base.steps[stepIdx];
      reveal(step);
      streak = 0;
      finishStep(0, true,
        `<div class="fb reveal"><b>Here is the answer.</b><p>${esc(step.explain)}</p>${effectChips(step)}</div>`);
    }

    /* ---------------- Final screen ---------------- */
    function rankFor(p) {
      if (p >= 90) return { name: "Chief Accountant", stars: 3 };
      if (p >= 70) return { name: "Senior Accountant", stars: 2 };
      if (p >= 40) return { name: "Junior Accountant", stars: 1 };
      return { name: "Trainee", stars: 0 };
    }

    async function renderFinal() {
      renderHud();
      renderBoard({});
      $("progressFill").style.width = "100%";
      const pct = Math.round((score / maxPoints) * 100);
      const r = rankFor(pct);
      const stars = "\u2605".repeat(r.stars) + "\u2606".repeat(3 - r.stars);
      const bestKey = "pa_game_best_" + base.id;
      let prev = null;
      try { prev = JSON.parse(localStorage.getItem(bestKey) || "null"); } catch (e) { /* ignore */ }
      const isBest = !prev || score > prev.score;
      try { if (isBest) localStorage.setItem(bestKey, JSON.stringify({ score, total: maxPoints })); } catch (e) { /* ignore */ }

      mainEl.innerHTML = `
        <div class="score-panel">
          <div class="g-stars">${stars}</div>
          <div class="big">${score} / ${maxPoints}</div>
          <div class="sub">${esc(r.name)} &middot; ${pct}%${bestStreak >= 2 ? ` &middot; best streak \u00D7${bestStreak}` : ""}</div>
          ${isBest && prev ? `<div class="sub" style="color:var(--brass);margin-top:6px;">New personal best!</div>` : ""}
        </div>
        <div class="g-card">
          <div class="g-eyebrow">Books closed</div>
          <h2>${esc(base.finalNote)}</h2>
          <p class="g-story">Check the Balance Sheet panel \u2014 every entry you posted is reflected in the final figures.</p>
          <p class="g-saved" id="savedNote">Saving your score\u2026</p>
          <div class="g-actions g-actions-wrap">
            <button class="btn btn-primary" id="againBtn">Play again</button>
            <a class="btn btn-ghost" href="leaderboard.html?id=${encodeURIComponent("game-" + base.id)}">Leaderboard</a>
            ${nextEntry ? `<a class="btn btn-ghost" href="game.html?id=${encodeURIComponent(nextEntry.id)}">Next: ${esc(nextEntry.title)} &rarr;</a>` : ""}
            <a class="btn btn-ghost" href="index.html#games">All games</a>
          </div>
        </div>${renderLog()}`;
      $("againBtn").addEventListener("click", reset);
      try {
        await QuizApp.submitScore({
          quizId: "game-" + base.id,
          quizTitle: "Simulation \u2014 " + base.title,
          name: learnerName, score: score, total: maxPoints
        });
        $("savedNote").textContent = QuizApp.isFallback()
          ? "Score saved in this browser (local demo mode)."
          : "Score saved to the leaderboard as " + learnerName + ".";
      } catch (e) {
        $("savedNote").textContent = "Couldn't save your score to the leaderboard \u2014 check your connection.";
      }
    }

    /* ---------------- reset / start ---------------- */
    function reset() {
      state = {};
      base.board.lines.forEach((l) => (state[l.id] = l.amount));
      stepIdx = -1; score = 0; streak = 0; bestStreak = 0; log = []; attempts = 0; hintUsed = false; stepDone = false; lastDelta = {};
      renderHud();
      renderBoard({});
      renderBriefing();
    }
    reset();
  }

  // Gate on name last, so every helper above is defined before boot() can run.
  const loginZone = document.createElement("div");
  root.appendChild(loginZone);
  QuizApp.requireName(loginZone, (name) => {
    loginZone.remove();
    boot(name);
  });
})();
