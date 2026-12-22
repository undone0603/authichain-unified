// Drop-in Bayesian + Shannon Entropy 21Q Engine (Zero Dependencies)
export type Answer = "yes" | "prob_yes" | "unknown" | "prob_no" | "no";

export function entropy(probs: number[]): number {
  let h = 0;
  for (const p of probs) if (p > 1e-12) h -= p * Math.log2(p);
  return h;
}

export function likelihood(pAttr: number, ans: Answer, eps = 0.08): number {
  if (ans === "unknown") return 1;
  const weights: Record<Exclude<Answer, "unknown">, number> = {
    yes: 1 - eps,
    prob_yes: 0.72,
    prob_no: 0.28,
    no: eps,
  };
  const w = weights[ans];
  return pAttr * w + (1 - pAttr) * (1 - w);
}

export function selectBestQuestion(
  probs: number[],
  items: { a: Record<string, number> }[],
  unaskedIds: string[],
  eps = 0.08
) {
  const baseH = entropy(probs);
  let best = { id: unaskedIds[0], gain: -1 };
  const answers: Answer[] = ["yes", "prob_yes", "prob_no", "no"];

  for (const qId of unaskedIds) {
    let expectedH = 0;
    for (const ans of answers) {
      let mass = 0;
      const post = probs.map((p, i) => {
        const w = p * likelihood(items[i].a[qId] ?? 0.05, ans, eps);
        mass += w;
        return w;
      });
      if (mass > 1e-12) {
        expectedH += mass * entropy(post.map(v => v / mass));
      }
    }
    const gain = baseH - expectedH;
    if (gain > best.gain) best = { id: qId, gain };
  }
  return best;
}
