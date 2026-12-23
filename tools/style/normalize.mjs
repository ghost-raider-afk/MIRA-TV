import { parse } from 'acorn';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Formatting is deliberately limited to safe whitespace changes. JavaScript
// is reparsed after every edit; token and comment text must remain identical.
export function formatJavaScript(source, acorn) {
  function analyze(code) {
    for (const sourceType of ["module", "script"]) {
      const tokens = [], comments = [];
      try {
        const ast = acorn.parse(code, { ecmaVersion: "latest", sourceType, allowHashBang: true, onToken: tokens, onComment: comments });
        return { ast, tokens: tokens.filter(t => t.type.label !== "eof"), comments, sourceType };
      } catch (error) {
        if (sourceType === "script")throw error;
      }
    }
  }
  const original = analyze(source), { ast, tokens } = original;
  const raw = tokens.map(t => source.slice(t.start, t.end));
  const edits = new Map(), templateIntervals = [], blocks = [];
  const starts = new Map(tokens.map((t, i) => [t.start, i]));
  const ends = new Map(tokens.map((t, i) => [t.end, i]));
  const operatorPositions = new Set();
  function findOperator(from, to, op) {
    let lo = 0, hi = tokens.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (tokens[m].start < from)lo = m + 1; else hi = m;
    }
    for (let i = lo; i < tokens.length && tokens[i].end <= to; i++)if (raw[i] === op) {
      operatorPositions.add(i);
      return;
    }
  }
  function visit(n) {
    if (!n || typeof n !== "object")return;
    if (n.type === "TemplateLiteral") {
      templateIntervals.push([n.start, n.end]);
      return;
    }
    if (["BinaryExpression", "LogicalExpression", "AssignmentExpression", "AssignmentPattern"].includes(n.type))findOperator(n.left.end, n.right.start, n.operator || "=");
    if (n.type === "VariableDeclarator" && n.init)findOperator(n.id.end, n.init.start, "=");
    if (n.type === "PropertyDefinition" && n.value)findOperator(n.key.end, n.value.start, "=");
    if (n.type === "ConditionalExpression") {
      findOperator(n.test.end, n.consequent.start, "?");
      findOperator(n.consequent.end, n.alternate.start, ":");
    }
    if (n.type === "BlockStatement" && n.body.length > 1)blocks.push(n);
    for (const [k, v] of Object.entries(n)) {
      if (k === "start" || k === "end" || k === "raw" || k === "value" && n.type === "Literal")continue;
      if (Array.isArray(v)) { for (const x of v)if (x?.type)visit(x); }
      else if (v?.type)visit(v);
    }
  }
  visit(ast);
  templateIntervals.sort((a, b) => a[0] - b[0]);
  let ti = 0;
  const gaps = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    const a = tokens[i], b = tokens[i + 1], gap = source.slice(a.end, b.start);
    while (ti < templateIntervals.length && templateIntervals[ti][1] <= a.end)ti++;
    const interval = templateIntervals[ti];
    const protectedGap = interval && a.end > interval[0] && b.start < interval[1];
    if (protectedGap || !/^[ \t\r\n]*$/.test(gap))continue;
    gaps[i] = { gap, start: a.end, end: b.start };
    if (/[\r\n]/.test(gap)) {
      const clean = gap.replace(/[ \t]+(?=\r?\n)/g, "").replace(/\t/g, "  ");
      if (clean !== gap)edits.set(i, clean);
      continue;
    }
    const l = raw[i], r = raw[i + 1], lt = a.type.label, rt = b.type.label;
    let desired = null;
    if (operatorPositions.has(i) || operatorPositions.has(i + 1) || l === "=>" || r === "=>")desired = " ";
    else if (r === "," || r === ";" || r === ":")desired = "";
    else if (l === "," || l === ";" || l === ":")desired = [",", ";", ")", "]"].includes(r) ? "" : " ";
    else if (l === "{" && lt === "{" && rt !== "}")desired = " ";
    else if (r === "}" && rt === "}" && lt !== "{")desired = " ";
    else if (l === "{" && r === "}")desired = "";
    else if (r === "(" && ["if", "for", "while", "switch", "catch", "with"].includes(l))desired = " ";
    else if (r === "{" && [")", "try", "else", "finally", "do"].includes(l))desired = " ";
    else if (l === "}" && ["else", "catch", "finally"].includes(r))desired = " ";
    if (desired !== null && desired !== gap)edits.set(i, desired);
  }
  // Expand genuinely compact multi-statement blocks, without moving comments
  // or splitting literal text. One-line guards remain untouched.
  for (const n of blocks) {
    if (source.slice(n.start, n.end).includes("\n"))continue;
    const lineStart = source.lastIndexOf("\n", n.start - 1) + 1;
    const indent = source.slice(lineStart, n.start).match(/^[ \t]*/)[0].replace(/\t/g, "  ");
    const inside = indent + "  ";
    const pairs = [[starts.get(n.start), "\n" + inside]];
    for (let j = 0; j < n.body.length - 1; j++)pairs.push([ends.get(n.body[j].end), "\n" + inside]);
    pairs.push([ends.get(n.body.at(-1).end), "\n" + indent]);
    if (pairs.every(([i]) => i !== undefined && gaps[i]))for (const [i, s] of pairs)edits.set(i, s);
  }
  let result = source;
  for (const [i, s] of [...edits].sort((a, b) => b[0] - a[0])) {
    const g = gaps[i]; result = result.slice(0, g.start) + s + result.slice(g.end);
  }
  if (result === source)return { content: source, edits: 0, tokens: tokens.length };
  const verified = analyze(result);
  const normalize = x => JSON.stringify(x, (k, v) => ["start", "end", "loc", "range"].includes(k) ? undefined : typeof v === "bigint" ? String(v) + "n" : v);
  if (normalize(ast) !== normalize(verified.ast))throw Error("AST changed");
  if (JSON.stringify(raw) !== JSON.stringify(verified.tokens.map(t => result.slice(t.start, t.end))))throw Error("Token text changed");
  if (JSON.stringify(original.comments.map(c => source.slice(c.start, c.end))) !== JSON.stringify(verified.comments.map(c => result.slice(c.start, c.end))))throw Error("Comment text changed");
  return { content: result, edits: edits.size, tokens: tokens.length };
}

export function formatCss(source) {
  function scan(s, callback) {
    let quote = "", comment = false, paren = 0, bracket = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s[i], n = s[i + 1];
      if (comment) {
        if (c === "*" && n === "/") {
        comment = false;
        i++;
      }
        continue;
      }
      if (quote) {
        if (c === "\\") {
        i++;
        continue;
      }
        if (c === quote)quote = "";
        continue;
      }
      if (c === "/" && n === "*") {
        comment = true;
        i++;
        continue;
      }
      if (c === '"' || c === "'") {
        quote = c;
        continue;
      }
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === "(") {
        paren++;
        continue;
      }
      if (c === ")") {
        paren--;
        if (paren < 0)throw Error("Unbalanced parentheses");
        continue;
      }
      if (c === "[") {
        bracket++;
        continue;
      }
      if (c === "]") {
        bracket--;
        if (bracket < 0)throw Error("Unbalanced bracket");
        continue;
      }
      if (!paren && !bracket)callback(c, i);
    }
    if (quote || comment || paren || bracket)throw Error("Unbalanced CSS token");
  }
  function leafRules(s) {
    const stack = [], rules = [];
    scan(s, (c, i) => {
      if (c === "{") {
        if (stack.length)stack.at(-1).nested = true;
        stack.push({ start: i, nested: false });
      }
      else if (c === "}") {
        const r = stack.pop();
        if (!r)throw Error("Unexpected closing brace");
        if (!r.nested)rules.push({ ...r, end: i });
      }
    });
    if (stack.length)throw Error("Unclosed CSS block");
    return rules;
  }
  function declarations(body) {
    if (!body.trim() || /\/\*|\\/.test(body))return null;
    const split = []; let start = 0;
    scan(body, (c, i) => { if (c === ";") {
      split.push(body.slice(start, i));
      start = i + 1;
    } });
    if (body.slice(start).trim())split.push(body.slice(start));
    if (!split.length)return null;
    const result = [];
    for (const segment of split) {
      if (!segment.trim())return null;
      const m = segment.match(/^\s*(-?[a-zA-Z][a-zA-Z0-9_-]*)[ \t]*:\s*([\s\S]*?)\s*$/);
      if (!m || m[1].startsWith("--") || !m[2])return null;
      result.push([m[1], m[2]]);
    }
    return result;
  }
  const edits = [];
  for (const rule of leafRules(source)) {
    const body = source.slice(rule.start + 1, rule.end);
    const parsed = declarations(body); if (!parsed)continue;
    const lineStart = source.lastIndexOf("\n", rule.start - 1) + 1;
    const line = source.slice(lineStart, rule.start);
    if (/[{}]/.test(line))continue;
    const indent = line.match(/^[ \t]*/)[0].replace(/\t/g, "  ");
    const formatted = "\n" + parsed.map(([name, value]) => indent + "  " + name + ": " + value + ";").join("\n") + "\n" + indent;
    if (formatted === body)continue;
    if (JSON.stringify(parsed) !== JSON.stringify(declarations(formatted)))throw Error("CSS declaration changed");
    edits.push({ start: rule.start + 1, end: rule.end, value: formatted });
  }
  let content = source;
  for (const e of edits.sort((a, b) => b.start - a.start))content = content.slice(0, e.start) + e.value + content.slice(e.end);
  const old = leafRules(source), next = leafRules(content);
  if (old.length !== next.length)throw Error("CSS block structure changed");
  // Check all text outside leaf declaration bodies is exactly preserved.
  const signature = s => {
    const rules = leafRules(s).sort((a, b) => a.start - b.start);
    let out = [], p = 0;
    for (const r of rules) {
    out.push(s.slice(p, r.start + 1), declarations(s.slice(r.start + 1, r.end)) ?? s.slice(r.start + 1, r.end));
    p = r.end;
  }
    out.push(s.slice(p));
    return JSON.stringify(out);
  };
  if (signature(source) !== signature(content))throw Error("CSS source structure changed");
  return { content, edits: edits.length };
}

function ownFiles(directory, extension) {
  const paths = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!['vendor', 'migrations', 'migration'].includes(entry.name)) paths.push(...ownFiles(path, extension));
    } else if (entry.isFile() && extension.test(entry.name) && !/\.min\.(?:js|css)$/.test(entry.name)) {
      paths.push(path);
    }
  }
  return paths;
}

function main() {
  const mode = process.argv[2] || '--check';
  if (!['--check', '--write'].includes(mode)) throw new Error('Use --check or --write');
  const jsPaths = [
    ...ownFiles('src', /\.js$/),
    ...ownFiles('tests', /\.js$/),
    ...ownFiles('.github/scripts', /\.mjs$/),
    ...ownFiles('tools/style', /\.mjs$/),
    'playwright.config.js'
  ];
  const cssPaths = ownFiles('src', /\.css$/);
  let changed = 0;
  let errors = 0;
  for (const path of [...jsPaths, ...cssPaths].sort()) {
    try {
      const input = readFileSync(path, 'utf8');
      const format = path.endsWith('.css') ? formatCss : source => formatJavaScript(source, { parse });
      const result = format(input);
      if (result.content === input) continue;
      if (format(result.content).content !== result.content) throw new Error('Normalization is not idempotent');
      changed++;
      console.log(path);
      if (mode === '--write') writeFileSync(path, result.content, 'utf8');
    } catch (error) {
      errors++;
      console.error(path + ': ' + error.message);
    }
  }
  console.log('Checked ' + (jsPaths.length + cssPaths.length) + ' source files; ' + changed + ' need normalization; ' + errors + ' errors.');
  if (errors || (mode === '--check' && changed)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
