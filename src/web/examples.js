import { readFile } from "node:fs/promises";

export const examples = [
  {
    id: "sum-third-column",
    title: "CSV の3列目を合計する",
    problem: "sample.csv の3列目を合計して出力してください。",
    expectedOutput: "123",
    files: [{
      name: "sample.csv",
      content: await readFile(new URL("../../examples/inputs/sample.csv", import.meta.url), "utf8")
    }]
  },
  {
    id: "odd-numbers",
    title: "奇数を1行ずつ出力する",
    problem: "1から10までの奇数を小さい順に1行ずつ出力してください。",
    expectedOutput: "1\n3\n5\n7\n9",
    files: []
  }
];
