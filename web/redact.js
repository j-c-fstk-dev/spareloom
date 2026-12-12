// Hides personal data in the browser before a prompt leaves the device.
// Values are replaced by stable placeholders such as [EMAIL_1]; the mapping
// stays on this device and is used to show the real values back to the user.

const digits = (s) => s.replace(/\D/g, "");

function cpfValid(value) {
  const d = digits(value);
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  for (const size of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += Number(d[i]) * (size + 1 - i);
    if (((sum * 10) % 11) % 10 !== Number(d[size])) return false;
  }
  return true;
}
function cnpjValid(value) {
  const d = digits(value);
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  for (const size of [12, 13]) {
    let sum = 0;
    for (let i = 0; i < size; i++) sum += Number(d[i]) * ((size - i - 1) % 8 + 2);
    const check = sum % 11 < 2 ? 0 : 11 - (sum % 11);
    if (check !== Number(d[size])) return false;
  }
  return true;
}
function luhn(value) {
  const d = digits(value);
  if (d.length < 13 || d.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
}
const formatted = (value) => /[.\-/]/.test(value);

// Order matters: specific patterns run before broader ones.
export const RULES = [
  { type: "PRIVATE", pattern: /\[\[([\s\S]+?)\]\]/g, value: (m) => m[1] },
  { type: "EMAIL", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g },
  { type: "CNPJ", pattern: /(?<![\d.])\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?![\d])/g, test: (v) => formatted(v) || cnpjValid(v) },
  { type: "CPF", pattern: /(?<![\d.])\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?![\d])/g, test: (v) => formatted(v) || cpfValid(v) },
  { type: "CARD", pattern: /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, test: luhn },
  { type: "IP", pattern: /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g },
  { type: "PHONE", pattern: /(?<![\w+])\+\d[\d\s().-]{6,18}\d(?!\d)/g, test: (v) => { const n = digits(v).length; return n >= 8 && n <= 15; } },
  { type: "PHONE", pattern: /(?<![\w+])(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,3}\)|\d{2,3})?[\s.-]?\d{4,5}[\s.-]?\d{4}(?!\d)/g, test: (v) => { const n = digits(v).length; return (n >= 10 && n <= 13) || (n >= 8 && /\d-\d/.test(v)); } },
  { type: "CEP", pattern: /(?<!\d)\d{5}-\d{3}(?!\d)/g },
];
const TOKEN = /\[(PRIVATE|EMAIL|CNPJ|CPF|CARD|IP|PHONE|CEP)_(\d+)\]/g;

export function emptyMap() {
  return { tokens: {}, counts: {} };
}

// Returns the redacted text and the types hidden in it. Repeated values reuse
// their placeholder so the model sees a consistent conversation.
export function redact(text, map = emptyMap()) {
  const known = new Map(Object.entries(map.tokens).map(([token, value]) => [value, token]));
  const hidden = [];
  let out = text;
  for (const rule of RULES) {
    out = out.replace(rule.pattern, (...args) => {
      const match = args[0];
      const groups = args.slice(1, -2);
      const value = (rule.value ? rule.value([match, ...groups]) : match).trim();
      if (!value || (rule.test && !rule.test(value))) return match;
      let token = known.get(value);
      if (!token) {
        map.counts[rule.type] = (map.counts[rule.type] || 0) + 1;
        token = `[${rule.type}_${map.counts[rule.type]}]`;
        map.tokens[token] = value;
        known.set(value, token);
      }
      hidden.push(rule.type);
      return token;
    });
  }
  return { text: out, hidden };
}

export function restore(text, map) {
  if (!text || !map) return text;
  return text.replace(TOKEN, (token) => map.tokens[token] ?? token);
}

export function summary(hidden) {
  const counts = {};
  for (const type of hidden) counts[type] = (counts[type] || 0) + 1;
  return Object.entries(counts).map(([type, n]) => `${n} ${LABELS[type]}${n > 1 ? "s" : ""}`).join(", ");
}
const LABELS = {
  PRIVATE: "marked text", EMAIL: "email", CNPJ: "CNPJ", CPF: "CPF", CARD: "card number",
  IP: "IP address", PHONE: "phone number", CEP: "CEP",
};
