// ============================================================
// 《百万富翁》问答游戏 —— 核心逻辑
// 规则：
//   - 15 题难度递增，答对第 15 题赢得百万大奖
//   - 安全线：第 5 题（¥1,000）、第 10 题（¥32,000），
//     通过后即使答错也带走该安全线奖金
//   - 三个锦囊各限一次：50:50 / 问观众(AI) / 问亲友(AI)
//   - 随时可"不答"，带走当前奖金
// ============================================================

const $ = (id) => document.getElementById(id);
const LETTERS = ["A", "B", "C", "D"];
const PICK_COUNT = 15; // 每局题目数
const AI_MIX_COUNT = 10; // 勾选"AI 实时出题混合"时，由 AI 现场生成的题目数

let TOTAL = PICK_COUNT; // 当前题库题目数
let state = null;
let bank = null;        // 当前题库 { name, questions }

// ---------- 题库 ----------
const BANKS = {
  general: { name: "通用知识", load: () => sampleTiered(GENERAL_QUESTIONS, PICK_COUNT) },
  primary: { name: "小学语文", load: () => sampleTiered(PRIMARY_QUESTIONS, PICK_COUNT) },
};

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// 打乱选项顺序并修正答案下标（题库源码中答案固定在 A，乱序后位置随机）
function shuffledOptions(item) {
  const idx = shuffle([0, 1, 2, 3]);
  return Object.assign({}, item, {
    options: idx.map((k) => item.options[k]),
    answer: idx.indexOf(item.answer),
  });
}

// 从题库（150 题）中分层随机抽 n 题：易(难度≤2) 6 题、中(难度3) 4 题、难(难度≥4) 5 题，
// 再按难度升序排列，保证每局难度递增且题目不重样；
// 同一局内避免出现题干相同的两道题（题库中同题干不同选项的题有多道）
function sampleTiered(pool, n) {
  const tiers = [[], [], []];
  pool.forEach((item, i) => {
    const d = item.diff || 3;
    tiers[d <= 2 ? 0 : d === 3 ? 1 : 2].push(i);
  });
  shuffle(tiers[0]);
  shuffle(tiers[1]);
  shuffle(tiers[2]);
  const quota = [6, 4, 5];
  const picked = [];
  const usedStems = new Set();
  const take = (item) => {
    if (usedStems.has(item.q)) return false;
    usedStems.add(item.q);
    picked.push(item);
    return true;
  };
  for (let t = 0; t < 3; t++) {
    let taken = 0;
    for (const i of tiers[t]) {
      if (taken >= quota[t]) break;
      if (take(pool[i])) taken++;
    }
  }
  // 某一层不足时从其余题目补足
  if (picked.length < n) {
    for (const item of shuffle(pool.slice())) {
      if (picked.length >= n) break;
      take(item);
    }
  }
  picked.sort((a, b) => (a.diff || 3) - (b.diff || 3));
  return picked.slice(0, n).map(shuffledOptions);
}

function fmt(n) {
  return "¥" + n.toLocaleString("zh-CN");
}

function newState() {
  return {
    qi: 0,                       // 当前题目下标（也等于已答对题数）
    used: { fifty: false, audience: false, phone: false },
    eliminated: new Set(),       // 被 50:50 去掉的选项
    selected: null,              // 已选中待确认的选项
    locked: false,               // 揭示答案 / AI 调用期间锁定操作
    over: false,
    aiSlots: new Set(),          // 本局由 AI 实时生成的题目槽位
    aiGenerated: new Set(),      // 已完成 AI 生成（或已回退）的槽位，避免重复生成
  };
}

// ---------- 屏幕切换 ----------
function showScreen(id) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  $(id).classList.add("active");
  // 换屏后旧的遥控器光标所在的元素已经不可见了，清掉
  if (window.__dpadReset) window.__dpadReset();
}

// ---------- 奖金阶梯 ----------
function renderLadder() {
  const el = $("ladder");
  el.innerHTML = "";
  for (let i = TOTAL - 1; i >= 0; i--) {
    const row = document.createElement("div");
    row.className = "ladder-row";
    if (SAFE_QUESTIONS.includes(i)) row.classList.add("safe");
    if (i === state.qi && !state.over) row.classList.add("current");
    if (i < state.qi) row.classList.add("done");
    const shield = SAFE_QUESTIONS.includes(i) ? "🛡 " : "";
    row.innerHTML = `<span>${shield}第 ${i + 1} 题</span><span class="amt">${fmt(AMOUNTS[i])}</span>`;
    el.appendChild(row);
  }

  // 让当前题号那一行始终落在阶梯的可视范围内。
  // 阶梯自己是滚动容器，这里直接调 scrollTop，不会牵动整页。
  const cur = el.querySelector(".ladder-row.current");
  if (cur) {
    el.scrollTop = Math.max(0, cur.offsetTop - el.clientHeight / 2 + cur.offsetHeight / 2);
  }
}

// ---------- 渲染题目 ----------
function renderQuestion() {
  // 新题目重置 50:50 的消除效果（锦囊本身是否已用由 state.used 控制）
  state.eliminated.clear();

  // AI 实时出题：本槽位需要 AI 生成且尚未处理时，先现场生成（失败自动回退题库原题）
  if (state.aiSlots.has(state.qi) && !state.aiGenerated.has(state.qi)) {
    state.aiGenerated.add(state.qi);
    // prepareAIQuestion 内部已兜住所有异常，这里接上渲染即可
    return prepareAIQuestion(state.qi).then(renderBody);
  }
  return renderBody();
}

function renderBody() {
  const item = bank.questions[state.qi];
  $("status-question").textContent =
    `第 ${state.qi + 1} / ${TOTAL} 题 · ${bank.name}${item.ai ? " · ✨AI 生成" : ""}`;
  $("status-prize").textContent = `当前奖金 ${fmt(state.qi > 0 ? AMOUNTS[state.qi - 1] : 0)}`;
  $("question-text").textContent = item.q;

  const box = $("options");
  box.innerHTML = "";
  item.options.forEach((text, i) => {
    const btn = document.createElement("button");
    btn.className = "option";
    if (state.eliminated.has(i)) {
      btn.classList.add("eliminated");
      btn.disabled = true;
    }
    // text 可能来自 AI 出题，必须转义后再进 innerHTML：
    // 不转义的话，AI 响应里塞一段 <img onerror=…> 就能在 WebView 里执行脚本，
    // 进而通过 AndroidBridge.getConfig() 读走 API Key。
    // （题干走 textContent、亲友锦囊走 escapeHtml，都是同样的道理。）
    btn.innerHTML = `<span class="letter">${LETTERS[i]}:</span><span>${escapeHtml(text)}</span>`;
    btn.addEventListener("click", () => selectOption(i));
    box.appendChild(btn);
  });

  state.selected = null;
  $("confirm-bar").classList.add("hidden");
  $("result-bar").classList.add("hidden");
  updateLifelineButtons();
  renderLadder();
  playTense(); // 新题出现：播放 2 秒紧张气氛音乐
}

function optionButtons() {
  return Array.from($("options").children);
}

// ---------- 选择与确认 ----------
function selectOption(i) {
  if (state.locked || state.over || state.eliminated.has(i)) return;
  state.selected = i;
  optionButtons().forEach((btn, idx) => btn.classList.toggle("selected", idx === i));
  $("confirm-bar").classList.remove("hidden");
}

function cancelSelect() {
  if (state.locked) return;
  state.selected = null;
  optionButtons().forEach((btn) => btn.classList.remove("selected"));
  $("confirm-bar").classList.add("hidden");
}

function confirmAnswer() {
  if (state.locked || state.selected === null) return;
  state.locked = true;
  $("confirm-bar").classList.add("hidden");

  const item = bank.questions[state.qi];
  const chosen = state.selected;
  const correct = chosen === item.answer;

  optionButtons().forEach((btn, idx) => {
    btn.disabled = true;
    if (idx === item.answer) btn.classList.add("correct");
    if (idx === chosen && !correct) btn.classList.add("wrong");
  });
  updateLifelineButtons();

  const bar = $("result-bar");
  bar.classList.remove("hidden", "correct", "wrong");

  if (correct) {
    playCorrect(); // 答对音效（约 1 秒）
    bar.classList.add("correct");
    bar.textContent = `回答正确！本题奖金 ${fmt(AMOUNTS[state.qi])}`;
    setTimeout(() => {
      if (state.qi === TOTAL - 1) {
        endGame("win");
      } else {
        state.qi++;
        state.locked = false;
        renderQuestion();
      }
    }, 2000);
  } else {
    playWrong(); // 答错音效（约 1 秒）
    bar.classList.add("wrong");
    bar.textContent = `回答错误！正确答案是 ${LETTERS[item.answer]}: ${item.options[item.answer]}`;
    setTimeout(() => endGame("wrong"), 2600);
  }
}

// ---------- 收手走人 ----------
function walkAway() {
  if (state.locked || state.over) return;
  const current = state.qi > 0 ? AMOUNTS[state.qi - 1] : 0;
  const msg = current === 0
    ? "你还没答对任何题目，现在离开将带走 ¥0。确定吗？"
    : `你当前奖金为 ${fmt(current)}，确定不答、直接带走这笔钱吗？`;
  askConfirm("请确认", msg).then(function (ok) {
    if (ok) endGame("walk");
  });
}

// ---------- 结算 ----------
function endGame(type) {
  state.over = true;
  state.locked = true;

  // 答错时：带走已通过的最近一条安全线奖金
  function safeBank() {
    let bank = 0;
    for (const s of SAFE_QUESTIONS) {
      if (s < state.qi) bank = Math.max(bank, AMOUNTS[s]);
    }
    return bank;
  }

  let emoji = "🏆", title = "", titleCls = "", detail = "", amount = 0, note = "";

  if (type === "win") {
    amount = AMOUNTS[TOTAL - 1];
    emoji = "👑";
    title = "恭喜！你答对了第 15 题！";
    titleCls = "win";
    detail = "你征服了全部 15 道题目，成为真正的百万富翁！";
  } else if (type === "wrong") {
    amount = safeBank();
    emoji = "💔";
    title = "很遗憾，答错了！";
    titleCls = "lose";
    const risked = AMOUNTS[state.qi];
    if (amount > 0) {
      detail = `你在第 ${state.qi + 1} 题（价值 ${fmt(risked)}）上失误出局，<br>但安全线保护生效，你保住了 ${fmt(amount)} 的奖金。`;
    } else {
      detail = `你在第 ${state.qi + 1} 题（价值 ${fmt(risked)}）上失误出局，<br>由于尚未通过任何安全线，本局奖金清零。`;
    }
  } else {
    amount = state.qi > 0 ? AMOUNTS[state.qi - 1] : 0;
    emoji = "🚪";
    title = "你选择见好就收";
    titleCls = "walk";
    detail = state.qi > 0
      ? `你在第 ${state.qi + 1} 题前选择不答，带着已有奖金光荣离场。`
      : "你还没开始答题就离场了……";
  }

  const item = bank.questions[state.qi];
  note = `💡 ${item.note}`;

  $("end-emoji").textContent = emoji;
  const t = $("end-title");
  t.textContent = title;
  t.className = titleCls;
  $("end-detail").innerHTML = detail;
  $("end-amount").textContent = fmt(amount);
  $("end-note").textContent = note;
  showScreen("screen-end");
}

// ---------- 锦囊 ----------
function updateLifelineButtons() {
  const disabledAny = state.locked || state.over;
  $("ll-fifty").disabled = disabledAny || state.used.fifty;
  $("ll-audience").disabled = disabledAny || state.used.audience;
  $("ll-phone").disabled = disabledAny || state.used.phone;
  $("btn-walk").disabled = disabledAny;
  optionButtons().forEach((btn, idx) => {
    if (!state.locked && !state.over && !state.eliminated.has(idx)) btn.disabled = false;
  });
}

function useFifty() {
  if (state.used.fifty || state.locked) return;
  const item = bank.questions[state.qi];
  const wrongIdx = [0, 1, 2, 3].filter(
    (i) => i !== item.answer && !state.eliminated.has(i)
  );
  // 随机去掉两个错误选项
  for (let i = wrongIdx.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [wrongIdx[i], wrongIdx[j]] = [wrongIdx[j], wrongIdx[i]];
  }
  wrongIdx.slice(0, 2).forEach((i) => state.eliminated.add(i));
  state.used.fifty = true;
  playFifty(); // 剔除错误选项音效
  if (state.eliminated.has(state.selected)) cancelSelect();
  state.eliminated.forEach((i) => {
    const btn = optionButtons()[i];
    btn.classList.add("eliminated");
    btn.classList.remove("selected");
    btn.disabled = true;
  });
  updateLifelineButtons();
}

function useAudience() {
  if (state.used.audience || state.locked) return;
  if (!requireAiConfigured()) return;
  const item = bank.questions[state.qi];
  showLoading("现场观众举手投票中…");
  playAudience(); // 人群嗡嗡声渐起（AI 思考期间播放）

  const optText = item.options
    .map((t, i) => `${LETTERS[i]}. ${t}`)
    .join("\n");

  callAI(
    [
      {
        role: "system",
        content:
          "你是一档名为《百万富翁》的电视问答节目的现场观众，正在参加“问观众”环节。你只输出 JSON，不输出任何其他文字。",
      },
      {
        role: "user",
        content:
          `题目：${item.q}\n选项：\n${optText}\n\n` +
          "请根据常识给出你认为各选项的得票率（整数百分比，四项之和必须等于 100）。" +
          "观众水平参差不齐，题目越难观众越容易出错，允许有明显错误倾向。\n" +
          '只输出如下 JSON 格式：{"A": 0, "B": 0, "C": 0, "D": 0}',
      },
    ],
    0.9,
    AI_TIMEOUT_MS
  )
    .then(function (reply) {
      const votes = parseVotes(reply);
      state.used.audience = true;
      showAudienceResult(votes);
    })
    .catch(function (e) {
      toast("问观众失败：" + e.message);
    })
    .then(function () {
      // 相当于 finally：成功、失败都要收起加载层
      hideLoading();
      updateLifelineButtons();
    });
}

function usePhone() {
  if (state.used.phone || state.locked) return;
  if (!requireAiConfigured()) return;
  const item = bank.questions[state.qi];
  showLoading("正在接通亲友的电话…");
  playPhone(); // 电话拨号"嘟嘟嘟"音效（AI 思考期间播放）

  const optText = item.options
    .map((t, i) => `${LETTERS[i]}. ${t}`)
    .join("\n");

  callAI(
    [
      {
        role: "system",
        content:
          "你是玩家的老同学“小福”，正在参加《百万富翁》电视问答节目，选手打电话向你求助。你用真名实姓之外的自然口吻说话，像真人朋友一样。",
      },
      {
        role: "user",
        content:
          `题目：${item.q}\n选项：\n${optText}\n\n` +
          "请以朋友口吻给出简短建议（120 字以内）：说明你最倾向于哪个选项、为什么，" +
          "可以表达不确定（比如“我记得不太清了”“好像是……吧”）。不要输出 JSON，直接说人话。",
      },
    ],
    0.8,
    AI_TIMEOUT_MS
  )
    .then(function (reply) {
      state.used.phone = true;
      showModal("📞 亲友来电", `<p style="text-align:left">${escapeHtml(reply)}</p>`, true);
    })
    .catch(function (e) {
      toast("打电话失败：" + e.message);
    })
    .then(function () {
      // 相当于 finally：成功、失败都要收起加载层
      hideLoading();
      updateLifelineButtons();
    });
}

// ---------- AI 调用（经由原生桥接，实现在 bridge.js） ----------
// 网页版这里原本是 fetch("/api/chat") 交给本地 server.py 转发；
// 打包成安卓应用后改由原生 AiBridge 代发，接口地址与密钥在应用内配置。
/**
 * 所有 AI 调用的超时（毫秒）：出题、审校、问观众、问亲友、连接测试。
 * 模型迟迟不出结果就干脆报错回退，不让游戏干等几分钟。
 * 要放宽只改这一个数。
 */
const AI_TIMEOUT_MS = 10000;

function callAI(messages, temperature, timeoutMs) {
  return window.AiBridge.chat(messages, temperature, timeoutMs);
}

// AI 相关操作前的前置检查：未配置接口时直接提示，不浪费一次锦囊
function requireAiConfigured() {
  if (window.AiBridge.isConfigured()) return true;
  toast("请先点击 ⚙ 配置 AI 接口地址与模型名称");
  return false;
}

// 从回复中提取 {"A":..,"B":..,"C":..,"D":..}
function parseVotes(text) {
  const m = text.match(/\{[\s\S]*?\}/);
  if (!m) throw new Error("无法解析观众投票结果");
  const obj = JSON.parse(m[0]);
  const votes = {};
  let sum = 0;
  for (const L of LETTERS) {
    const v = Number(obj[L]);
    votes[L] = Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
    sum += votes[L];
  }
  if (sum === 0) throw new Error("观众投票结果无效");
  // 归一化到 100
  return LETTERS.map((L) => Math.round((votes[L] / sum) * 100));
}

// ---------- AI 出题历史（localStorage，跨局去重） ----------
const AI_HISTORY_KEY = "mw_ai_question_history";
const AI_HISTORY_MAX = 300;   // 最多保留最近 300 条题干
const AI_HISTORY_AVOID = 60;  // 出题提示词中最多附带最近 60 条

function loadAiHistory() {
  try {
    const arr = JSON.parse(localStorage.getItem(AI_HISTORY_KEY) || "[]");
    return Array.isArray(arr) ? arr.filter((s) => typeof s === "string" && s) : [];
  } catch (e) {
    return [];
  }
}

function saveAiQuestion(q) {
  try {
    const hist = [q, ...loadAiHistory()];
    const seen = new Set();
    const trimmed = [];
    for (const s of hist) {
      if (!seen.has(s)) { seen.add(s); trimmed.push(s); }
    }
    localStorage.setItem(AI_HISTORY_KEY, JSON.stringify(trimmed.slice(0, AI_HISTORY_MAX)));
  } catch (e) {
    /* 隐私模式等场景下静默忽略，不影响游戏 */
  }
}

// ---------- AI 实时出题 ----------
// 为槽位 qi 现场生成一道题；失败时保留题库原题（回退），游戏不受影响
function prepareAIQuestion(qi) {
  const fallback = bank.questions[qi];
  const diff = fallback.diff || 3;
  showLoading(`AI 正在生成第 ${qi + 1} 题（难度 ${diff}）…`);
  // 本局已出现的题干，要求 AI 避开，防止重复
  const usedStems = bank.questions
    .map((q, i) => (i === qi ? "" : q.q))
    .filter(Boolean);

  return generateAIQuestion(bank.key, diff, usedStems)
    .then(function (item) {
      bank.questions[qi] = shuffledOptions(
        Object.assign({}, item, { diff: diff, ai: true })
      );
      saveAiQuestion(bank.questions[qi].q); // 记入历史，供以后各局避让
    })
    .catch(function (e) {
      toast("AI 出题失败（" + e.message + "），已回退为题库原题");
    })
    .then(function () {
      // 相当于 finally：出题成功或失败都要收起加载层
      hideLoading();
    });
}

// 调用 AI 生成一道指定难度、指定题库风格的题目（含重试与合规校验）
function generateAIQuestion(bankKey, diff, usedStems) {
  const topic =
    bankKey === "primary"
      ? "小学语文（小升初风格）题目，知识范围：拼音、字形、成语、古诗文、文学常识、文化常识、词语，面向小学六年级学生"
      : "通用百科知识题目，知识范围：地理、历史、科学技术、文学、艺术、体育、生活常识、数学逻辑、文化常识，面向普通成年人";
  const levelDesc = diff <= 2 ? "基础（简单）" : diff === 3 ? "中等" : "较高（困难）";
  const history = loadAiHistory().slice(0, AI_HISTORY_AVOID);
  let avoid = "";
  if (usedStems.length) {
    avoid += "\n本局已出现以下题目，严禁出与其重复或高度相似的题：\n" +
      usedStems.map((s) => "- " + s).join("\n");
  }
  if (history.length) {
    avoid += "\n以下题目在此前各局中也已出现过，同样严禁重复或高度相似，请换一个全新的知识点：\n" +
      history.map((s) => "- " + s).join("\n");
  }
  const messages = [
    {
      role: "system",
      content:
        "你是一名严谨的出题老师，出一题选择题。你只输出一个 JSON 对象，不输出任何其他文字，不使用 Markdown 代码块。",
    },
    {
      role: "user",
      content:
        `请出一道具体的${topic}，整体难度等级 ${diff}（1~5，本难度为：${levelDesc}）。\n` +
        "要求：恰好 4 个选项；有且只有一个正确答案；选项之间不得重复或同义；题干表述清晰、无歧义、不超纲；" +
        "事实内容与答案必须绝对准确，优先选择你有把握的知识点；若某知识点存在多种合理说法或你不十分确定，请换一题；" +
        "note 为一句话解析。\n" +
        avoid +
        '\n严格按以下 JSON 格式输出：{"q":"题干","options":["选项1","选项2","选项3","选项4"],"answer":正确选项下标0到3,"note":"解析"}',
    },
  ];

  // 出题一次：调用 AI → 查重 → 审校。不合格时 reject，交给 attempt 重试。
  function once() {
    return callAI(messages, 1.0, AI_TIMEOUT_MS).then(function (reply) {
      const item = parseGeneratedQuestion(reply);
      // 题干与本局题目或历史 AI 题重复 → 视为不合格，触发重试
      if (usedStems.includes(item.q) || history.includes(item.q)) {
        throw new Error("AI 出的题与已有题目重复");
      }
      // AI 二次审校：让模型自查事实性错误，审校不通过且无法修正时重试出题
      return auditQuestion(item).then(
        function (audit) {
          if (audit.ok) return item;
          if (audit.fixed) return audit.fixed; // 审校给出的修正版（已通过同等校验）
          throw new Error("AI 审校未通过");
        },
        function () {
          return item; // 审校调用本身失败（网络等）→ 尽力放行，不阻塞游戏
        }
      );
    });
  }

  // 最多试 2 次；注意只在这一层重试，once 内部的失败不会再被重复计入
  function attempt(n) {
    return once().catch(function (e) {
      lastErr = e;
      if (n + 1 < 2) return attempt(n + 1);
      throw lastErr || new Error("AI 出题失败");
    });
  }

  let lastErr = null;
  return attempt(0);
}

// 二次审校：请模型检查题目是否存在事实错误/歧义/多解，可输出修正版
function auditQuestion(item) {
  return callAI(
    [
      {
        role: "system",
        content:
          "你是一名严谨的试题审校老师，只输出一个 JSON 对象，不输出任何其他文字。" +
          "审校时逐一独立核对每个选项涉及的知识事实，不轻信题目的原有答案与解析。",
      },
      {
        role: "user",
        content:
          "审校这道选择题。步骤：先不看 answer，逐一写出每个选项本身涉及的知识点事实" +
          "（如诗句出自哪篇作品、写的是什么时节/事件、人名地名年代是否正确），" +
          "再判断是否恰好一个选项完全正确且与 answer 一致。" +
          "特别注意：搭配类题目中每个搭配都要单独核对；若发现原 answer 或某个选项的事实有误，必须给出修正。\n" +
          "题目：" + JSON.stringify(item) + "\n" +
          '若题目完全合格，输出 {"ok":true}；' +
          '若存在问题但你能给出修正后的正确版本（四个选项中恰好一个正确），输出 {"ok":false,"question":{"q":"题干","options":["选项1","选项2","选项3","选项4"],"answer":下标0到3,"note":"解析"}}；' +
          "若无法修正，输出 {\"ok\":false}。",
      },
    ],
    0.2,
    AI_TIMEOUT_MS
  ).then(function (reply) {
    const m = reply.match(/\{[\s\S]*\}/);
    if (!m) return { ok: true }; // 审校回复无法解析 → 尽力放行
    let obj;
    try {
      obj = JSON.parse(m[0]);
    } catch (e) {
      return { ok: true };
    }
    if (!obj || obj.ok === true) return { ok: true };
    if (obj.question) {
      try {
        return { ok: false, fixed: validateQuestionObj(obj.question) };
      } catch (e) {
        /* 修正版不合格 → 视为无法修正 */
      }
    }
    return { ok: false };
  });
}

// 解析并校验 AI 返回的题目 JSON
function parseGeneratedQuestion(text) {
  const m = text.match(/\{[\s\S]*\}/); // 取首个 { 到最后一个 }，容忍前后多余文字
  if (!m) throw new Error("未返回 JSON");
  let obj;
  try {
    obj = JSON.parse(m[0]);
  } catch (e) {
    throw new Error("JSON 格式不正确");
  }
  return validateQuestionObj(obj);
}

// 校验题目对象的结构与内容合法性，不合法则抛错
function validateQuestionObj(obj) {
  const q = typeof obj.q === "string" ? obj.q.trim() : "";
  if (!q) throw new Error("缺少题干");
  const options = Array.isArray(obj.options)
    ? obj.options.map((o) => String(o).trim())
    : [];
  if (options.length !== 4 || options.some((o) => !o) || new Set(options).size !== 4) {
    throw new Error("选项不合格");
  }
  const answer = Number(obj.answer);
  if (!Number.isInteger(answer) || answer < 0 || answer > 3) {
    throw new Error("答案下标不合格");
  }
  const note =
    typeof obj.note === "string" && obj.note.trim() ? obj.note.trim() : "AI 生成的题目。";
  return { q, options, answer, note };
}

function showAudienceResult(pct) {
  const item = bank.questions[state.qi];
  let html = "";
  LETTERS.forEach((L, i) => {
    const cls = state.eliminated.has(i) ? "vote-row eliminated" : "vote-row";
    html +=
      `<div class="${cls}"><span class="v-letter">${L}</span>` +
      `<div class="v-track"><div class="v-bar" style="width:${pct[i]}%"></div></div>` +
      `<span class="v-pct">${pct[i]}%</span></div>`;
  });
  html += `<p style="font-size:13px;color:#9fb0ff;margin-top:6px">（现场观众的意见仅供参考）</p>`;
  showModal("👥 现场观众投票结果", html, true);
}

// ---------- 弹层 / Toast / Loading ----------
function showModal(title, bodyHtml, closable) {
  $("modal-title").textContent = title;
  $("modal-body").innerHTML = bodyHtml;
  $("modal-close").classList.toggle("hidden", !closable);
  $("modal").classList.remove("hidden");
}

function closeModal() {
  $("modal").classList.add("hidden");
}

let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 4000);
}

function showLoading(text) {
  $("loading-text").textContent = text;
  $("loading").classList.remove("hidden");
  // 设置页里测试连接时 state 还是 null，故加判空
  if (state) {
    state.locked = true;
    updateLifelineButtons();
  }
}

function hideLoading() {
  $("loading").classList.add("hidden");
  if (state) state.locked = false;
}

// ---------- 页面内确认框 ----------
// WebView 默认不响应 window.confirm（会直接返回 false），
// 因此这里用页面内的模态框代替。
function askConfirm(title, message) {
  return new Promise((resolve) => {
    const yes = $("confirm-yes");
    const no = $("confirm-no");
    $("confirm-title").textContent = title;
    $("confirm-body").textContent = message;
    $("confirm-modal").classList.remove("hidden");

    const finish = (value) => {
      $("confirm-modal").classList.add("hidden");
      yes.removeEventListener("click", onYes);
      no.removeEventListener("click", onNo);
      resolve(value);
    };
    const onYes = () => finish(true);
    const onNo = () => finish(false);

    yes.addEventListener("click", onYes);
    no.addEventListener("click", onNo);
  });
}

function escapeHtml(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br>");
}

// ============================================================
// AI 接口设置
// ============================================================

/** 接口地址的默认值：设备本机的 OpenAI 兼容服务 */
const DEFAULT_AI_URL = "http://127.0.0.1:8080/v1/chat/completions";

function refreshAiUi() {
  const ok = window.AiBridge.isConfigured();
  const box = $("ai-mix");
  const badge = $("ai-badge");

  if (box) {
    // 未配置接口时 AI 出题不可用，禁用并取消勾选
    box.disabled = !ok;
    if (!ok) box.checked = false;
  }
  if (badge) {
    badge.textContent = ok ? "● AI 已配置" : "○ AI 未配置";
    badge.className = "ai-badge " + (ok ? "on" : "off");
  }
}

function openSettings() {
  const cfg = window.AiBridge.getConfig();
  // 从没填过时直接给出默认地址，省得对着空框猜格式
  $("set-url").value = cfg.url || DEFAULT_AI_URL;
  $("set-key").value = cfg.apiKey || "";
  $("set-model").value = cfg.model || "";
  $("set-thinking").checked = cfg.enableThinking === true;
  $("set-extra").value = cfg.extraBody || "";
  setSettingsStatus("", "");
  showScreen("screen-settings");
}

function readSettingsForm() {
  return {
    url: $("set-url").value.trim(),
    apiKey: $("set-key").value.trim(),
    model: $("set-model").value.trim(),
    enableThinking: $("set-thinking").checked,
    extraBody: $("set-extra").value.trim(),
  };
}

function setSettingsStatus(text, kind) {
  const el = $("set-status");
  el.textContent = text;
  el.className = "set-status" + (kind ? " " + kind : "");
}

function saveSettings() {
  const res = window.AiBridge.saveConfig(readSettingsForm());
  if (res.ok) {
    setSettingsStatus("已保存", "ok");
    refreshAiUi();
    return true;
  }
  setSettingsStatus(res.error, "err");
  return false;
}

// 测试连接会先把表单内容存下来，确保测的就是即将生效的配置
function testSettings() {
  if (!saveSettings()) return;
  showLoading("正在测试连接…");
  callAI(
    [
      { role: "system", content: "你是一个连通性测试助手，无论收到什么，都只回复四个字：连接成功" },
      { role: "user", content: "ping" },
    ],
    0,
    AI_TIMEOUT_MS
  )
    .then(function (reply) {
      setSettingsStatus("连接成功，模型回复：" + reply.slice(0, 60).replace(/\s+/g, " "), "ok");
    })
    .catch(function (e) {
      setSettingsStatus("连接失败：" + e.message, "err");
    })
    .then(function () {
      // 相当于 finally：无论成败都要收起加载层
      hideLoading();
    });
}

// ============================================================
// 安卓返回键
// ============================================================
window.__androidBack = function () {
  const cur = document.querySelector(".screen.active");

  // 光标停在输入框里时（电视上用遥控器打字），返回键先收起输入焦点，
  // 再按正常逻辑返回，避免一按就把整页退掉
  const a = document.activeElement;
  if (a && (a.tagName === "TEXTAREA" ||
            (a.tagName === "INPUT" && a.type !== "checkbox" && a.type !== "radio"))) {
    a.blur();
    if (window.__dpadReset) window.__dpadReset();
    return;
  }

  // 弹层 / 加载层打开时，返回键优先关闭它们
  if (!$("loading").classList.contains("hidden")) return;
  if (!$("modal").classList.contains("hidden")) return closeModal();
  if (!$("confirm-modal").classList.contains("hidden")) {
    $("confirm-modal").classList.add("hidden");
    return;
  }

  if (!cur) return exitApp();

  if (cur.id === "screen-settings" || cur.id === "screen-end") {
    showScreen("screen-start");
    refreshAiUi();
    return;
  }

  if (cur.id === "screen-game") {
    askConfirm("返回", "游戏尚未结束，确定返回开始页吗？本局进度会丢失。").then(function (ok) {
      if (ok) {
        state = null;
        showScreen("screen-start");
        refreshAiUi();
      }
    });
    return;
  }

  exitApp();
};

function exitApp() {
  if (window.AndroidBridge && window.AndroidBridge.exitApp) {
    window.AndroidBridge.exitApp();
  }
}

// ============================================================
// 启动
// ============================================================
let lastBankKey = "general";

function startGame(bankKey) {
  const def = BANKS[bankKey] || BANKS.general;
  const key = BANKS[bankKey] ? bankKey : "general";
  lastBankKey = key;
  bank = { key, name: def.name, questions: def.load() };
  TOTAL = bank.questions.length;
  state = newState();

  // AI 实时出题混合模式：随机指定 AI_MIX_COUNT 个槽位，到达时现场生成
  const mixBox = $("ai-mix");
  if (mixBox && mixBox.checked && !mixBox.disabled) {
    shuffle([...Array(TOTAL).keys()])
      .slice(0, AI_MIX_COUNT)
      .forEach((s) => state.aiSlots.add(s));
  }

  ensureAudio(); // 在题库按钮的点击手势中初始化 AudioContext（WebView 自动播放策略要求）
  showScreen("screen-game");
  renderQuestion();
}

window.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll(".bank-card").forEach((btn) => {
    btn.addEventListener("click", () => startGame(btn.dataset.bank));
  });
  $("btn-restart").addEventListener("click", () => startGame(lastBankKey));
  $("btn-confirm").addEventListener("click", confirmAnswer);
  $("btn-cancel").addEventListener("click", cancelSelect);
  $("btn-walk").addEventListener("click", walkAway);
  $("ll-fifty").addEventListener("click", useFifty);
  $("ll-audience").addEventListener("click", useAudience);
  $("ll-phone").addEventListener("click", usePhone);
  $("modal-close").addEventListener("click", closeModal);
  $("modal").addEventListener("click", (e) => {
    if (e.target === $("modal")) closeModal();
  });

  // 设置页
  $("btn-settings").addEventListener("click", openSettings);
  $("btn-set-save").addEventListener("click", saveSettings);
  $("btn-set-test").addEventListener("click", testSettings);
  $("btn-set-back").addEventListener("click", () => {
    showScreen("screen-start");
    refreshAiUi();
  });

  refreshAiUi();
});