// Same loop as src/burn.ts, for calibrating iterations per millisecond on this machine.
export function burn(iterations) {
  let x = 1;
  for (let i = 0; i < iterations; i++) x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  return x;
}
