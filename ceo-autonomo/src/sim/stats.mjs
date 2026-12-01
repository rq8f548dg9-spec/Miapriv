/**
 * Statistica per confronti onesti: media, quantili, intervalli bootstrap,
 * test del segno esatto sui confronti appaiati, correzione di Holm.
 *
 * Perché bootstrap e test del segno: le metriche delle simulazioni non sono
 * normali e i campioni sono piccoli; due metodi senza ipotesi di forma sono
 * più difendibili di un t-test applicato per abitudine.
 */

export function mean(xs) {
  if (xs.length === 0) return Number.NaN

  return xs.reduce((sum, x) => sum + x, 0) / xs.length
}

export function variance(xs) {
  if (xs.length < 2) return 0
  const m = mean(xs)

  return xs.reduce((sum, x) => sum + (x - m) ** 2, 0) / (xs.length - 1)
}

export function sd(xs) {
  return Math.sqrt(variance(xs))
}

/** Quantile con interpolazione lineare (tipo 7, quello di R e NumPy). */
export function quantile(xs, q) {
  if (xs.length === 0) return Number.NaN
  const sorted = xs.slice().sort((a, b) => a - b)
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)

  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

export function summary(xs) {
  return {
    n: xs.length,
    mean: mean(xs),
    sd: sd(xs),
    min: xs.length ? Math.min(...xs) : Number.NaN,
    p50: quantile(xs, 0.5),
    max: xs.length ? Math.max(...xs) : Number.NaN,
  }
}

/** Intervallo bootstrap percentile della media. `rng` è obbligatorio: niente Math.random. */
export function bootstrapCI(xs, { rng, iterations = 2000, alpha = 0.05, stat = mean } = {}) {
  if (!rng) throw new Error('bootstrapCI richiede un rng con seed')
  if (xs.length === 0) return { estimate: Number.NaN, lo: Number.NaN, hi: Number.NaN }
  const boots = new Array(iterations)
  const sample = new Array(xs.length)
  for (let i = 0; i < iterations; i += 1) {
    for (let j = 0; j < xs.length; j += 1) sample[j] = xs[Math.floor(rng.next() * xs.length)]
    boots[i] = stat(sample)
  }

  return { estimate: stat(xs), lo: quantile(boots, alpha / 2), hi: quantile(boots, 1 - alpha / 2) }
}

function logFactorial(n) {
  let sum = 0
  for (let i = 2; i <= n; i += 1) sum += Math.log(i)

  return sum
}

function binomPmf(k, n) {
  return Math.exp(logFactorial(n) - logFactorial(k) - logFactorial(n - k) - n * Math.LN2)
}

/** Test del segno esatto, bilaterale. I pareggi si escludono (convenzione standard). */
export function signTest(diffs) {
  const nonZero = diffs.filter(d => d !== 0)
  const n = nonZero.length
  if (n === 0) return { n: 0, positives: 0, p: 1 }
  const positives = nonZero.filter(d => d > 0).length
  const k = Math.min(positives, n - positives)
  let tail = 0
  for (let i = 0; i <= k; i += 1) tail += binomPmf(i, n)

  return { n, positives, p: Math.min(1, 2 * tail) }
}

/**
 * Confronto appaiato candidato contro baseline sugli stessi scenari.
 * `higherIsBetter` decide il segno: il risultato è sempre "miglioramento > 0".
 */
export function pairedComparison(candidate, baseline, { rng, higherIsBetter = true, iterations = 2000, alpha = 0.05 } = {}) {
  if (candidate.length !== baseline.length) throw new Error('campioni non appaiati')
  const diffs = candidate.map((c, i) => (higherIsBetter ? c - baseline[i] : baseline[i] - c))
  const ci = bootstrapCI(diffs, { rng, iterations, alpha })
  const sign = signTest(diffs)
  const s = sd(diffs)

  return {
    n: diffs.length,
    meanImprovement: ci.estimate,
    ci: [ci.lo, ci.hi],
    signTest: sign,
    // d di Cohen per dati appaiati; con varianza nulla l'effetto non è definito.
    effectSize: s > 0 ? ci.estimate / s : null,
    wins: diffs.filter(d => d > 0).length,
    losses: diffs.filter(d => d < 0).length,
    ties: diffs.filter(d => d === 0).length,
    diffs,
  }
}

/** Correzione di Holm–Bonferroni: p corretti nello stesso ordine dell'input. */
export function holm(pvalues) {
  const order = pvalues.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0])
  const adjusted = new Array(pvalues.length)
  let running = 0
  order.forEach(([p, i], rank) => {
    running = Math.max(running, Math.min(1, (pvalues.length - rank) * p))
    adjusted[i] = running
  })

  return adjusted
}
