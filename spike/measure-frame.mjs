
// Frame cost at 200x60 with CJK + SGR content. Run: node spike/measure-frame.mjs
import { Screen } from "../src/ui/screen.mjs";

const chunks = [];
const stream = { columns: 200, rows: 60, write(s) { chunks.push(s); }, on() {}, off() {} };
const screen = new Screen(stream);
const cjk = "这是一段中文说明文字，用来测试宽字符排版与边框对齐。";

const transcript = (lastSuffix = "") => {
  const lines = [];
  for (let i = 0; i < 400; i += 1) {
    if (i % 7 === 0) lines.push("\u001b[38;2;137;180;250m\u258e\u001b[0m " + cjk + " line " + i);
    else if (i % 5 === 0) lines.push("\u001b[2m\u2699 run_code · 完成 (0.42s)\u001b[0m");
    else lines.push("普通一行输出 " + i + " " + "x".repeat(40));
  }
  if (lastSuffix) lines[lines.length - 1] += lastSuffix;
  return lines;
};

const paint = (label, lines, input = "测试输入") => {
  chunks.length = 0;
  const t0 = process.hrtime.bigint();
  screen.draw(lines, { input, prompt: "❯ ", status: "dsh-trail · 会话 abc123", outerBorder: true });
  const t1 = process.hrtime.bigint();
  const bytes = chunks.reduce((n, c) => n + Buffer.byteLength(c, "utf8"), 0);
  return { label, bytes, ms: +(Number(t1 - t0) / 1e6).toFixed(2) };
};

const out = [];
const base = transcript();
{
  const freshChunks = [];
  const freshStream = { columns: 200, rows: 60, write(s) { freshChunks.push(s); }, on() {}, off() {} };
  const freshScreen = new Screen(freshStream);
  const t0 = process.hrtime.bigint();
  freshScreen.draw(base, { input: "测试输入", prompt: "❯ ", status: "dsh-trail · 会话 abc123", outerBorder: true });
  const t1 = process.hrtime.bigint();
  out.push({
    label: "full paint (fresh screen / rescroll)",
    bytes: freshChunks.reduce((n, c) => n + Buffer.byteLength(c, "utf8"), 0),
    ms: +(Number(t1 - t0) / 1e6).toFixed(2),
  });
}
paint("warm", base);
out.push(paint("identical frame", base));
out.push(paint("token appended to the last line", transcript(" 还有更多")));
out.push(paint("one keystroke", base, "测试输入x"));
console.log(JSON.stringify(out, null, 1));
