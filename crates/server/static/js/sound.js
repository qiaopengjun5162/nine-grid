// 声音：全部由 WebAudio 现场合成，不下载任何音频文件。
//
// 木质叩击 = 一段快速衰减的噪声（木头表面的摩擦）+ 一个下滑的低频（木块落定的闷响）。
// 浏览器要求音频必须由用户手势触发，所以 AudioContext 是懒创建的，
// 第一次真正落子时才建；建好之后一直复用。

const SOUND_KEY = "nine-grid-sound";

function storedOn() {
  try {
    return localStorage.getItem(SOUND_KEY) !== "off";
  } catch {
    return true;
  }
}

export const sound = {
  on: storedOn(),
  ctx: null,
};

export function audioContext() {
  if (!sound.on) return null;
  if (!sound.ctx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    sound.ctx = new Ctx();
  }
  if (sound.ctx.state === "suspended") sound.ctx.resume();
  return sound.ctx;
}

export function clack(scale = 1) {
  const ctx = audioContext();
  if (!ctx) return;
  const now = ctx.currentTime;
  const length = Math.floor(ctx.sampleRate * 0.12);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const channel = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    channel[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 8);
  }

  const noise = ctx.createBufferSource();
  noise.buffer = buffer;
  const band = ctx.createBiquadFilter();
  band.type = "bandpass";
  band.frequency.value = 760;
  band.Q.value = 1.1;
  const noiseGain = ctx.createGain();
  noiseGain.gain.value = 0.3 * scale;
  noise.connect(band).connect(noiseGain).connect(ctx.destination);
  noise.start(now);

  const thud = ctx.createOscillator();
  thud.type = "triangle";
  thud.frequency.setValueAtTime(190, now);
  thud.frequency.exponentialRampToValueAtTime(70, now + 0.13);
  const thudGain = ctx.createGain();
  thudGain.gain.setValueAtTime(0.15 * scale, now);
  thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
  thud.connect(thudGain).connect(ctx.destination);
  thud.start(now);
  thud.stop(now + 0.2);
}

/** 三连：三个上行泛音，像木槌轻敲三下 */
export function chime() {
  const ctx = audioContext();
  if (!ctx) return;
  const start = ctx.currentTime;
  [523.25, 659.25, 783.99].forEach((frequency, index) => {
    const at = start + index * 0.11;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = frequency;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.12, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.75);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.8);
  });
}

/** 平局：两声下沉 */
export function sigh() {
  const ctx = audioContext();
  if (!ctx) return;
  const start = ctx.currentTime;
  [392, 294].forEach((frequency, index) => {
    const at = start + index * 0.16;
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.value = frequency;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.1, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.65);
  });
}

/** 切换开关，写回 localStorage，返回新状态 */
export function toggleSound() {
  sound.on = !sound.on;
  try {
    localStorage.setItem(SOUND_KEY, sound.on ? "on" : "off");
  } catch {
    // 隐私模式：这一局有效，刷新后回默认（开）
  }
  return sound.on;
}

export function syncSoundButton(button) {
  if (!button) return;
  button.textContent = sound.on ? "声响 · 开" : "声响 · 关";
  button.setAttribute("aria-pressed", String(sound.on));
}
