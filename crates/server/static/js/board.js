// 棋盘：九格按钮的骨架、指针视差、方向键导航，以及三个只读判断。
//
// 注意这里的 WIN_LINES / winningCells 是**纯装饰**：它们只决定终局给哪三格加高亮，
// 不参与判胜。胜负只有一个权威来源 —— Rust 的 nine-grid-core，
// 页面拿到的 view.state 已经是服务端算好的结果。别在这里加规则。

export const WIN_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

export const isOver = (value) => ["o_won", "x_won", "draw"].includes(value);

/** 没有昵称时用 id 前四位当显示名 */
export function shortId(id) {
  return id ? id.slice(0, 4).toUpperCase() : "—";
}

/** 终局高亮用的三格下标；非终局返回空数组 */
export function winningCells(view) {
  if (view.state !== "o_won" && view.state !== "x_won") return [];
  const mark = view.state === "o_won" ? "O" : "X";
  return (
    WIN_LINES.find(
      ([a, b, c]) => view.board[a] === mark && view.board[b] === mark && view.board[c] === mark,
    ) ?? []
  );
}

/** 这一格现在能不能下：轮到你、局未终、格未占、上一次请求还没回来 */
export function canPlay(view, index, busy) {
  return Boolean(
    view &&
      !busy &&
      view.state === "in_progress" &&
      view.you &&
      view.turn === view.you &&
      !view.board[index],
  );
}

/** 建九格按钮骨架；点击回调由调用方决定（它才知道当前局面） */
export function buildBoard(boardEl, onPick) {
  boardEl.innerHTML = "";
  for (let index = 0; index < 9; index += 1) {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "cell";
    cell.dataset.index = String(index);
    cell.addEventListener("click", () => onPick(index));
    boardEl.appendChild(cell);
  }
}

// 指针移动改变透视角度：棋盘像放在桌上，看的人稍微挪一下身子。
// 纯装饰，所以用 rAF 节流，且不阻断页面滚动（.stage 设了 touch-action: pan-y）。
export function bindParallax(stageEl, boardEl) {
  const baseTilt =
    Number.parseFloat(getComputedStyle(boardEl).getPropertyValue("--tilt-x")) || 15;
  let frame = 0;

  const apply = (nx, ny) => {
    boardEl.style.setProperty("--tilt-x", `${(baseTilt - ny * 7).toFixed(2)}deg`);
    boardEl.style.setProperty("--tilt-z", `${(nx * 4).toFixed(2)}deg`);
    boardEl.style.setProperty("--shift-x", `${(nx * 5).toFixed(2)}px`);
  };

  stageEl.addEventListener("pointermove", (event) => {
    const box = stageEl.getBoundingClientRect();
    const nx = (event.clientX - box.left) / box.width - 0.5;
    const ny = (event.clientY - box.top) / box.height - 0.5;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => apply(nx, ny));
  });

  const rest = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => apply(0, 0));
  };
  stageEl.addEventListener("pointerleave", rest);
  stageEl.addEventListener("pointercancel", rest);
}

// 方向键在九格间移动焦点，回车/空格由按钮本身负责落子。
// 行、列都循环，所以从右下按右键会回到左下，不用记边界。
export function bindBoardKeys(boardEl) {
  const moves = {
    ArrowUp: [-1, 0],
    ArrowDown: [1, 0],
    ArrowLeft: [0, -1],
    ArrowRight: [0, 1],
  };

  boardEl.addEventListener("keydown", (event) => {
    const cells = Array.from(boardEl.children);
    const current = cells.indexOf(document.activeElement);
    if (current < 0) return;

    let row = Math.floor(current / 3);
    let col = current % 3;

    if (event.key === "Home") {
      row = 0;
      col = 0;
    } else if (event.key === "End") {
      row = 2;
      col = 2;
    } else if (moves[event.key]) {
      const [dRow, dCol] = moves[event.key];
      row = (row + dRow + 3) % 3;
      col = (col + dCol + 3) % 3;
    } else {
      return;
    }

    event.preventDefault();
    cells[row * 3 + col].focus();
  });
}
