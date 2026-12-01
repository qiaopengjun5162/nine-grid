// 本地身份：玩家 id、昵称、座位凭证。
//
// 这三样都只是浏览器里的一串字符，不是账号体系：
//   · player_id 决定"你是不是这一局的某个座位"，换设备就等于换了个人
//   · 昵称只用于战绩榜显示，改名字不换座位、也不继承别人的战绩
//   · 座位凭证由服务端在入座时签发，只保护"这一个座位"
//
// 隐私模式下 localStorage 会抛异常。这里的约定是：写不进去也不报错，
// 这一局照常能下完，只是刷新之后要重来 —— 比弹一个红框有用。

const PLAYER_KEY = "nine-grid-player-id";
const HANDLE_KEY = "nine-grid-handle";
const SEEN_KEY = "nine-grid-welcomed";

/** 昵称长度上限，和服务端展示宽度对齐 */
export const HANDLE_MAX = 12;

function fallbackId() {
  return "p-" + Math.random().toString(16).slice(2) + Date.now().toString(16);
}

export function ensurePlayerId() {
  let id = null;
  try {
    id = localStorage.getItem(PLAYER_KEY);
  } catch {
    // 隐私模式：读不到就当没有，下面现造一个，本次会话内仍然可用
  }
  if (id) return id;

  id = crypto.randomUUID ? crypto.randomUUID() : fallbackId();
  try {
    localStorage.setItem(PLAYER_KEY, id);
  } catch {
    // 同上：记不住就记不住
  }
  return id;
}

export function getHandle() {
  try {
    return (localStorage.getItem(HANDLE_KEY) || "").trim().slice(0, HANDLE_MAX);
  } catch {
    return "";
  }
}

/** 写入昵称，返回清洗后的值；传空等于清除。 */
export function setHandle(name) {
  const clean = (name || "").trim().slice(0, HANDLE_MAX);
  try {
    if (clean) localStorage.setItem(HANDLE_KEY, clean);
    else localStorage.removeItem(HANDLE_KEY);
  } catch {
    // 隐私模式：这一局照常能下，只是名字记不住
  }
  return clean;
}

export function hasSeenWelcome() {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function markWelcomeSeen() {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // 记不住也没关系，下次再看一遍引导
  }
}

const seatKey = (code) => `ninegrid-seat-${code}`;

export function rememberSeat(code, token) {
  if (!code || !token) return;
  try {
    localStorage.setItem(seatKey(code), token);
  } catch {
    // 隐私模式下写不进去就算了，这一局还能下完，只是刷新后要重开
  }
}

export function seatToken(code) {
  try {
    return localStorage.getItem(seatKey(code)) ?? undefined;
  } catch {
    return undefined;
  }
}
