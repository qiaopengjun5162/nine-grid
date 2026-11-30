//! 编译期 golden fixture：锁定全部 19683 个棋盘的判胜结果。
//!
//! 和 `lib.rs` 里的 `winner_matches_reference_on_all_19683_boards` 分工不同：
//! - 那个用**独立写的** `reference_lines` 交叉验证，回答"算法对不对"；
//! - 这个用 `include_str!` 在编译期嵌入已知正确的输出，回答"结果有没有被改坏"。
//!
//! 用 `include_str!` 而不是运行期读文件：避免 cwd 依赖，且 core 改动会让测试立即失败，
//! 不必等 CI 的 lean job 跑交叉比对。fixture 由 `cargo run --example dump_winner` 生成，
//! 与 Lean 的 `Dump.lean` 输出格式一致（`verification/lean/compare.sh` 也比对它）。

use nine_grid_core::{Board, Mark};

const GOLDEN: &str = include_str!("../fixtures/winner_golden.txt");

#[test]
fn all_19683_boards_match_golden_fixture() {
    let lines: Vec<&str> = GOLDEN.lines().collect();
    assert_eq!(lines.len(), 19683, "fixture 必须覆盖全部 3^9 个棋盘");

    for (n, line) in lines.iter().enumerate() {
        let (expected_n, expected_winner) = line
            .split_once(',')
            .unwrap_or_else(|| panic!("fixture 第 {n} 行格式错误: {line}"));
        assert_eq!(
            expected_n.parse::<usize>().unwrap(),
            n,
            "fixture 第 {n} 行编号不连续"
        );

        let mut codes = [0u8; 9];
        let mut rest = n as u32;
        for code in codes.iter_mut() {
            *code = (rest % 3) as u8;
            rest /= 3;
        }
        let board = Board::from_codes(&codes).expect("三进制铺出的棋盘一定合法");
        let actual = match board.winner() {
            None => 0,
            Some(Mark::O) => 1,
            Some(Mark::X) => 2,
        };
        let expected: u8 = expected_winner.parse().expect("winner 编码必须是数字");
        assert_eq!(
            actual, expected,
            "棋盘 {n}（编码 {codes:?}）的判胜结果与 golden 不一致"
        );
    }
}
