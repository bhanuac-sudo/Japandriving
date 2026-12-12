// compare.js — "home country" rule comparisons. Pure data lookup (data/compare.json): rule id ->
// { same, note, pitfall, confidence, cities }. Adding a country = adding data, no code.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class Compare {
  constructor() { this.data = null; this.home = { country: '', city: '' }; }

  async load(url = './data/compare.json') {
    try { this.data = await (await fetch(url)).json(); } catch (e) { this.data = { countries: {}, rules: {} }; }
  }
  setHome(home) { this.home = { country: (home && home.country) || '', city: (home && home.city) || '' }; }
  countries() { return Object.entries(this.data.countries).map(([code, c]) => ({ code, name: c.name, cities: Object.entries(c.cities || {}).map(([k, v]) => ({ code: k, ...v })) })); }
  signature() { return this.home.country + '/' + this.home.city; }
  get active() { return !!(this.data && this.home.country && this.data.countries[this.home.country]); }

  /** Entry for a rule, with any city override merged in. */
  entry(ruleId) {
    if (!this.active) return null;
    const e = this.data.rules[ruleId] && this.data.rules[ruleId][this.home.country];
    if (!e) return null;
    const city = e.cities && e.cities[this.home.city];
    const cityInfo = this.data.countries[this.home.country].cities[this.home.city];
    return { ...e, ...(city || {}), cityName: city && cityInfo ? cityInfo.name : '' };
  }

  /** A short HTML callout, or '' if there is nothing to say for this rule/home. */
  html(ruleId) {
    const e = this.entry(ruleId);
    if (!e) return '';
    const name = this.data.countries[this.home.country].name;
    const chk = e.confidence === 'check' ? ' <span class="mute small">(worth double-checking locally)</span>' : '';
    const where = e.cityName ? `<b>${esc(e.cityName)}:</b> ` : '';
    if (e.same) return `<div class="gp-cmp same">✓ <b>Same as ${esc(name)}.</b> ${where}${esc(e.note)}${chk}</div>`;
    return `<div class="gp-cmp diff">⚠ <b>Different from ${esc(name)}:</b> ${where}${esc(e.note)}${e.pitfall ? ` <b>Pitfall:</b> ${esc(e.pitfall)}` : ''}${chk}</div>`;
  }

  /** Map a violation's rule id to the comparison rule id. */
  static forViolation(rule, key = '') {
    if (rule === 'right-of-way' && /^(yield|rt-)/.test(key)) return 'right-turn';
    if (rule === 'stop-sign') return 'stop-sign';
    return rule;
  }
}
