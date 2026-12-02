
import { Screen } from "../src/ui/screen.mjs";
const chunks = [];
const stream = { columns: 160, rows: 50, write(s) { chunks.push(s); }, on(){}, off(){} };
const screen = new Screen(stream);
const mkLines = (n) => Array.from({ length: n }, (_, i) => "行 " + i + " " + "这是一段中文内容".repeat(3) + " tail");
const run = (n) => {
  const lines = mkLines(n);
  const times = [];
  for (let k = 0; k < 30; k += 1) {
    const t0 = process.hrtime.bigint();
    screen.draw(lines, { input: "x", status: "S" });
    times.push(Number(process.hrtime.bigint() - t0) / 1e6);
  }
  times.sort((a, b) => a - b);
  return { lines: n, p50: +times[15].toFixed(2), p95: +times[28].toFixed(2) };
};
console.log(JSON.stringify([run(200), run(1000), run(3000), run(6000)]));
