/** Deterministic CPU work V8 cannot optimise away (a linear congruential generator). */
export function burn(iterations: number): number {
  let x = 1;
  for (let i = 0; i < iterations; i++) x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
  return x;
}
