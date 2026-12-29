// Work families (brief 5.4) and a deterministic keyword classifier for past commits.
// The classifier is the statistical prior's labeller, so it must be cheap and reproducible; a repo can
// refine it later (an LLM labeller would be a separate, cached step). First matching rule wins.

export const FAMILIES = [
  "extend-entity",
  "new-consumer",
  "rule-change",
  "query-variant",
  "cross-cutting",
  "scale-perf",
  "bugfix-class",
  "refactor",
  "other",
] as const;
export type Family = (typeof FAMILIES)[number];

const CONVENTIONAL: Record<string, Family> = {
  fix: "bugfix-class",
  bugfix: "bugfix-class",
  hotfix: "bugfix-class",
  refactor: "refactor",
  perf: "scale-perf",
  chore: "other",
  docs: "other",
  doc: "other",
  test: "other",
  tests: "other",
  ci: "other",
  build: "other",
  style: "other",
  revert: "other",
};

const RULES: [Family, RegExp][] = [
  ["refactor", /\b(refactor\w*|restructur\w*|tidy|clean ?up|rename[sd]?|extract(s|ed)?|move .+ (out of|into)|reorgani[sz]\w*)\b/],
  ["scale-perf", /\b(perf|performance|speed(s|ed)? up|faster|slow(er|ness)?|latency|cach(e|es|ed|ing)|scal(e|es|ing|ability)|throughput|memory usage|n\+1|optimi[sz]\w*)\b/],
  ["cross-cutting", /\b(utc|time ?zones?|timezone|tz|i18n|l10n|locales?|locali[sz]\w*|translat\w*|internationali[sz]\w*|permissions?|authori[sz]\w*|auth|audit\w*|tenan\w*|multi-tenant|accessib\w*|a11y|security|gdpr|rbac|roles?)\b/],
  ["bugfix-class", /\b(fix(es|ed)?|bugs?|crash(es|ed)?|broken|regression|wrong|incorrect|not 500|off-by-one)\b/],
  ["query-variant", /\b(filter\w*|sort\w*|search\w*|quer(y|ies)|paginat\w*|pagination|offset|order by|group by|reports?)\b/],
  ["rule-change", /\b(validat\w*|reject\w*|must( not)?|at most|at least|requir(e|es|ed)|only allow|longer than|shorter than|trim\w*|not accept|forbid\w*|disallow\w*|rules?|polic(y|ies)|limit (to|of))\b/],
  ["new-consumer", /\b(client|integrations?|webhooks?|sdk|cli|screens?|pages?|ui|front ?end|mobile|exports?|imports?|notifications?|emails?|slack|feeds?|scripts?|dashboards?)\b/],
  ["extend-entity", /\b(add(s|ed)?|record(s|ed)?|new field|fields?|columns?|attributes?|propert(y|ies)|support for)\b/],
];

const TICKET_PREFIX = /^\s*(?:\[?[A-Z][A-Z0-9]*-\d+\]?:?\s*)+/;

export function classifyFamily(subject: string, body = ""): Family {
  let s = subject.replace(TICKET_PREFIX, "");
  const conv = /^\s*(\w+)(\([^)]*\))?!?:\s*/.exec(s);
  if (conv) {
    const fam = CONVENTIONAL[conv[1]!.toLowerCase()];
    if (fam) return fam;
    s = s.slice(conv[0].length); // feat:, etc.
  }
  const text = s.toLowerCase();
  for (const [fam, re] of RULES) if (re.test(text)) return fam;
  if (body) {
    const b = body.toLowerCase();
    for (const [fam, re] of RULES) if (fam === "cross-cutting" && re.test(b)) return fam;
  }
  return "other";
}
