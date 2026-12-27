// ============================================================
// 音效模块 —— 用 Web Audio API 实时合成，无需任何音频文件
//   playTense()   出题时的紧张气氛音乐（约 2 秒）
//   playCorrect() 答对音效（约 1 秒）
//   playWrong()   答错音效（约 1 秒）
//   playFifty()   50:50 锦囊剔除选项音效（约 0.6 秒）
//   playAudience() 问观众锦囊音效：人群嗡嗡声渐起（约 1.8 秒）
//   playPhone()    问亲友锦囊音效：电话拨号"嘟嘟嘟"（约 0.9 秒）
// ============================================================

let audioCtx = null;

function ensureAudio() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audioCtx = new AC();
  }
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
}

// 播放一个带包络的振荡器音符
// opts: type 波形, gain 峰值音量, freqEnd 目标频率(滑音), attack 起音时间
function tone(freq, startOffset, dur, opts = {}) {
  const ctx = ensureAudio();
  if (!ctx) return;
  const { type = "sine", gain = 0.2, freqEnd = null, attack = 0.015 } = opts;
  const t0 = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (freqEnd) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(freqEnd, 1), t0 + dur);
  }
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  g.connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
}

// ------------------------------------------------------------
// 出题音乐：心跳鼓点逐渐加速 + 黑暗铺底音渐强，共约 2 秒
// ------------------------------------------------------------
function playTense() {
  try {
    const ctx = ensureAudio();
    if (!ctx) return;

    // 1) 节奏脉冲贝斯线：E 小调琶音（紧张的小调色彩），上行再下行，
    //    8 个断奏音符逐个加速，像"时间越来越不够用"
    const seq = [164.81, 196.0, 246.94, 329.63, 246.94, 196.0, 174.61, 164.81];
    let t = 0.0;
    let step = 0.28;
    seq.forEach((f, i) => {
      const accent = i === 0 || i === 4; // 重音
      tone(f, t, 0.13, { type: "sawtooth", gain: accent ? 0.2 : 0.13 });
      tone(f / 2, t, 0.13, { type: "sine", gain: accent ? 0.3 : 0.2 }); // 低八度增厚
      t += step;
      step = Math.max(step * 0.93, 0.18);
    });

    // 2) "时间流逝"上升滑音（280→880Hz），悬在半空的紧张感
    tone(280, 0.1, 1.65, { type: "sine", gain: 0.07, freqEnd: 880, attack: 0.3 });

    // 3) 收尾重锤：音乐落定，提示"请作答"
    tone(85, t + 0.02, 0.35, { type: "sine", gain: 0.38, freqEnd: 50 });
    tone(170, t + 0.02, 0.15, { type: "triangle", gain: 0.14 });
  } catch (e) {
    /* 音频失败不影响游戏 */
  }
}

// ------------------------------------------------------------
// 答对音效：上行大调琶音（C5-E5-G5-C6），清亮铃音，约 1 秒
// ------------------------------------------------------------
function playCorrect() {
  try {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      const isLast = i === notes.length - 1;
      tone(f, i * 0.13, isLast ? 0.7 : 0.35, {
        type: "triangle",
        gain: 0.28,
      });
    });
  } catch (e) {
    /* ignore */
  }
}

// ------------------------------------------------------------
// 50:50 音效：两道错开的下滑"唰——"声，对应被剔除的两个选项，约 0.6 秒
// ------------------------------------------------------------
function playFifty() {
  try {
    [0, 0.16].forEach((off, i) => {
      // 主体：锯齿波快速下滑（唰——）
      tone(1200 - i * 200, off, 0.28, { type: "sawtooth", gain: 0.16, freqEnd: 170 });
      // 高频"锋利"泛音，增加剔除的干脆感
      tone(2400 - i * 400, off, 0.10, { type: "sine", gain: 0.09, freqEnd: 600 });
    });
  } catch (e) {
    /* ignore */
  }
}

// ------------------------------------------------------------
// 问观众音效：白噪声经带通滤波模拟人群"嗡嗡"议论声，
// 音量渐强 + 颤音起伏，约 1.8 秒（在 AI 思考加载期间播放）
// ------------------------------------------------------------
function playAudience() {
  try {
    const ctx = ensureAudio();
    if (!ctx) return;
    const t0 = ctx.currentTime;
    const dur = 1.8;

    // 白噪声缓冲区
    const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;

    // 带通滤波：中心频率从 600Hz 扫到 1400Hz，像人群声由远及近
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.setValueAtTime(600, t0);
    bp.frequency.linearRampToValueAtTime(1400, t0 + dur);
    bp.Q.value = 0.8;

    // 音量包络：渐强后收住
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.14, t0 + 0.7);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    // 6Hz 颤音调制，模拟人群议论的起伏感
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 6;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 0.03;
    lfo.connect(lfoGain);
    lfoGain.connect(g.gain);

    src.connect(bp);
    bp.connect(g);
    g.connect(ctx.destination);
    src.start(t0);
    src.stop(t0 + dur);
    lfo.start(t0);
    lfo.stop(t0 + dur);
  } catch (e) {
    /* ignore */
  }
}

// ------------------------------------------------------------
// 问亲友音效：电话拨号音"嘟-嘟-嘟"三声
// （450Hz 是中国电话拨号音的标准频率，叠加少量八度谐波让音色更饱满）
// ------------------------------------------------------------
function playPhone() {
  try {
    for (let i = 0; i < 3; i++) {
      const off = i * 0.28;
      tone(450, off, 0.14, { type: "sine", gain: 0.22 });
      tone(900, off, 0.14, { type: "sine", gain: 0.05 });
    }
  } catch (e) {
    /* ignore */
  }
}

// ------------------------------------------------------------
// 答错音效：下行蜂鸣（经典"错误的回答"），约 1 秒
// ------------------------------------------------------------
function playWrong() {
  try {
    // 两个轻微失谐的方波同时下滑，产生粗糙刺耳的蜂鸣感
    [150, 155].forEach((f) => {
      tone(f, 0, 0.85, { type: "square", gain: 0.14, freqEnd: 52 });
    });
    // 底部一记重锤收尾
    tone(90, 0.05, 0.5, { type: "sine", gain: 0.4, freqEnd: 45 });
  } catch (e) {
    /* ignore */
  }
}