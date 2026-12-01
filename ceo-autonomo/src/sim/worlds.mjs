/**
 * Mondi del collaudo: ogni parametro si estrae dall'intervallo dichiarato in
 * ranges.json, con un generatore legato al seed del mondo. Il CEO non vede
 * né il seed né i parametri: osserva solo ciò che `observe` restituisce.
 *
 * Mappatura dichiarata (ipotesi del modello, non fonti):
 * - `ctrToLead.search` = tasso di conversione search × 2, perché qui il
 *   "contatto" precede la scelta fra noi e i concorrenti (quota ~0,5);
 * - social e display in proporzione al search secondo i rapporti dichiarati;
 * - la conversione e-commerce scala il fattore del modello rispetto al 2,66%
 *   (media globale citata);
 * - la quota di rimborsi di SaaS e servizi è metà di quella e-commerce.
 */

import { readFileSync } from 'node:fs'

import { rng, round2 } from '../util.mjs'
import { defaultWorld } from './market.mjs'

const RANGES = JSON.parse(readFileSync(new URL('./ranges.json', import.meta.url), 'utf8')).params

export function drawWorld(seed, model) {
  const r = rng(`${seed}:mondo:${model}`)
  const draw = name => RANGES[name].min + r.next() * (RANGES[name].max - RANGES[name].min)
  const searchLead = draw('searchClickToLead') * 2
  const base = defaultWorld(model)
  return {
    ...base,
    cpc: { search: round2(draw('searchCpc')), social: round2(draw('socialCpc')), display: round2(draw('displayCpc')) },
    ctrToLead: { search: searchLead, social: searchLead * draw('socialToSearchLeadRatio'), display: searchLead * draw('displayToSearchLeadRatio') },
    conversionMult: model === 'ecommerce' ? draw('ecommerceConversion') / 0.0266 : 1,
    monthlyChurn: model === 'saas' ? draw('saasMonthlyChurn') : null,
    refundRate: draw('ecommerceRefundRate') * (model === 'ecommerce' ? 1 : 0.5),
    paymentFee: draw('paymentFee'),
    elasticity: draw('priceElasticity'),
    sizeFactor: draw('marketSizeFactor'),
    fixedFactor: draw('fixedCostFactor'),
  }
}
