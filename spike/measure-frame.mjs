
import { Screen } from "../src/ui/screen.mjs";
const chunks = [];
const stream = { columns: 200, rows: 60, write(s) { chunks.push(s); }, on(){}, off(){} };
const screen = new Screen(stream);
const cjk = "这是一段中文说明文字，用来测试宽字符排版与边框对齐。";
const mk = (n) => {
  const lines = [];
  for (let i = 0; i < 400; i += 1) {
    if (i % 7 === 0) lines.push("\u001b[38;2;137;180;250m\u258e\u001b[0m " + cjk + " line " + (i + n));
    else if (i % 5 === 0) lines.push("\u001b[2m\u2699 run_code \u00b7 完成 (0.42s)\u001b[0m");
    else lines.push("普通一行输出 " + (i + n) + " " + "x".repeat(40));
  }
  return lines;
};
const times = [];
let bytes = 0;
for (let k = 0; k < 60; k += 1) {
  chunks.length = 0;
  const t0 = process.hrtime.bigint();
  screen.draw(mk(k), { input: "测试输入" + k, prompt: "\u276f ", status: "dsh-trail · 会话 abc123", outerBorder: true });
  const t1 = process.hrtime.bigint();
  times.push(Number(t1 - t0) / 1e6);
  bytes += chunks.reduce((n, c) => n + Buffer.byteLength(c, "utf8"), 0);
}
times.sort((a,b)=>a-b);
const mean = times.reduce((a,b)=>a+b,0)/times.length;
console.log(JSON.stringify({
  frames: 60,
  meanMs: +mean.toFixed(2),
  p50: +times[30].toFixed(2),
  p95: +times[57].toFixed(2),
  max: +times[59].toFixed(2),
  avgBytes: Math.round(bytes / 60),
}));
