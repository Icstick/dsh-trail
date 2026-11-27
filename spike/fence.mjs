const FENCE = /^\s*\u0060{3,}\s*([A-Za-z0-9_+-]*)\s*$/
const samples = ['\u0060\u0060\u0060js', '\u0060\u0060\u0060', '\u0060\u0060\u0060typescript']
for (const s of samples) {
  const m = s.match(FENCE)
  console.log(JSON.stringify(s), '->', m ? JSON.stringify(m[1]) : 'no match', '| fence[1] =', m?.[1])
}
