'use strict';
const { getParser } = require('./babel');
const { resolveImport, packageName, isRelative } = require('./resolve');

const TEST_PATH = /(^|\/)__tests__\//;
const TEST_NAME = /\.(test|spec)\.[^/]*$/;

function isTestPath(path) {
  return TEST_PATH.test(path) || TEST_NAME.test(path);
}

function pluginsFor(path) {
  const lower = path.toLowerCase();
  const base = ['decorators-legacy', 'classProperties', 'dynamicImport', 'importAttributes'];
  if (/\.tsx$/.test(lower)) return ['typescript', 'jsx', ...base];
  if (/\.(ts|mts|cts)$/.test(lower)) return ['typescript', ...base];
  return ['jsx', ...base];
}

function countLines(source) {
  return source === '' ? 0 : source.split('\n').length;
}

function emptyNode(path, source, error) {
  const node = { path, imports: [], externals: [], symbols: [], loc: countLines(source), isTest: isTestPath(path) };
  if (error) node.error = error;
  return node;
}

function parseAst(path, source) {
  const parser = getParser();
  const base = { sourceType: 'unambiguous', errorRecovery: true };
  try {
    return parser.parse(source, { ...base, plugins: pluginsFor(path) });
  } catch (e) {
    // An older parser can refuse a plugin name. Try again without the optional plugins.
    if (/plugin/i.test(String(e && e.message))) {
      const plugins = pluginsFor(path).filter((p) => p === 'jsx' || p === 'typescript');
      return parser.parse(source, { ...base, plugins });
    }
    throw e;
  }
}

function stringValue(node) {
  if (!node) return null;
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0].value.cooked;
  }
  return null;
}

/** Collect all import specs: static imports, export-from, require("x"), import("x"). */
function collectSpecs(ast) {
  const specs = new Set();
  const stack = [ast.program];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n.type !== 'string') continue;
    switch (n.type) {
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
      case 'ExportNamedDeclaration':
        if (n.source) {
          const s = stringValue(n.source);
          if (s !== null) specs.add(s);
        }
        break;
      case 'TSImportEqualsDeclaration':
        if (n.moduleReference && n.moduleReference.type === 'TSExternalModuleReference') {
          const s = stringValue(n.moduleReference.expression);
          if (s !== null) specs.add(s);
        }
        break;
      case 'CallExpression': {
        const callee = n.callee;
        const isRequire = callee.type === 'Identifier' && callee.name === 'require';
        const isDynamic = callee.type === 'Import';
        if ((isRequire || isDynamic) && n.arguments.length >= 1) {
          const s = stringValue(n.arguments[0]);
          if (s !== null) specs.add(s);
        }
        break;
      }
      case 'ImportExpression': {
        const s = stringValue(n.source);
        if (s !== null) specs.add(s);
        break;
      }
      default:
    }
    for (const key of Object.keys(n)) {
      if (key === 'loc' || key === 'extra' || key === 'leadingComments' || key === 'trailingComments') continue;
      const v = n[key];
      if (Array.isArray(v)) {
        for (const c of v) if (c && typeof c.type === 'string') stack.push(c);
      } else if (v && typeof v.type === 'string') {
        stack.push(v);
      }
    }
  }
  return specs;
}

function patternNames(id, out) {
  if (!id) return;
  if (id.type === 'Identifier') out.push(id.name);
  else if (id.type === 'ObjectPattern') {
    for (const p of id.properties) patternNames(p.type === 'RestElement' ? p.argument : p.value, out);
  } else if (id.type === 'ArrayPattern') {
    for (const e of id.elements) patternNames(e, out);
  } else if (id.type === 'AssignmentPattern') patternNames(id.left, out);
  else if (id.type === 'RestElement') patternNames(id.argument, out);
}

function declSymbols(decl) {
  if (!decl) return [];
  switch (decl.type) {
    case 'FunctionDeclaration':
    case 'TSDeclareFunction':
      return decl.id ? [{ name: decl.id.name, kind: 'function' }] : [];
    case 'ClassDeclaration':
      return decl.id ? [{ name: decl.id.name, kind: 'class' }] : [];
    case 'VariableDeclaration': {
      const out = [];
      for (const d of decl.declarations) {
        const names = [];
        patternNames(d.id, names);
        const isFn = d.init && (d.init.type === 'ArrowFunctionExpression' || d.init.type === 'FunctionExpression');
        for (const name of names) out.push({ name, kind: isFn ? 'function' : 'variable' });
      }
      return out;
    }
    case 'TSTypeAliasDeclaration':
    case 'TSInterfaceDeclaration':
    case 'TSEnumDeclaration':
      return [{ name: decl.id.name, kind: 'type' }];
    case 'TSModuleDeclaration':
      return decl.id && decl.id.name ? [{ name: decl.id.name, kind: 'other' }] : [];
    default:
      return [];
  }
}

function collectSymbols(ast) {
  const map = new Map();
  const add = (name, kind, exported) => {
    const prev = map.get(name);
    if (prev) {
      if (exported) prev.exported = true;
    } else {
      map.set(name, { name, kind, exported: !!exported });
    }
  };
  for (const stmt of ast.program.body) {
    if (stmt.type === 'ExportNamedDeclaration') {
      if (stmt.declaration) {
        for (const s of declSymbols(stmt.declaration)) add(s.name, s.kind, true);
      } else if (!stmt.source) {
        for (const sp of stmt.specifiers || []) {
          const exportedName = sp.exported && (sp.exported.name || sp.exported.value);
          const local = sp.local && sp.local.name;
          if (local && map.has(local) && exportedName === local) map.get(local).exported = true;
          else if (exportedName) add(exportedName, 'other', true);
        }
      }
    } else if (stmt.type === 'ExportDefaultDeclaration') {
      const d = stmt.declaration;
      let kind = 'other';
      if (d.type === 'FunctionDeclaration' || d.type === 'FunctionExpression' || d.type === 'ArrowFunctionExpression') kind = 'function';
      else if (d.type === 'ClassDeclaration' || d.type === 'ClassExpression') kind = 'class';
      else if (d.type === 'TSInterfaceDeclaration') kind = 'type';
      add('default', kind, true);
    } else if (stmt.type === 'ExpressionStatement' && stmt.expression.type === 'AssignmentExpression') {
      // CommonJS: module.exports = ... and exports.name = ... / module.exports.name = ...
      const left = stmt.expression.left;
      if (left.type === 'MemberExpression' && !left.computed) {
        const obj = left.object;
        const prop = left.property.name;
        if (obj.type === 'Identifier' && obj.name === 'module' && prop === 'exports') add('default', 'other', true);
        else if (obj.type === 'Identifier' && obj.name === 'exports' && prop) add(prop, 'other', true);
        else if (
          obj.type === 'MemberExpression' && obj.object.type === 'Identifier' && obj.object.name === 'module' &&
          obj.property.name === 'exports' && prop
        ) add(prop, 'other', true);
      }
    } else {
      for (const s of declSymbols(stmt)) add(s.name, s.kind, false);
    }
  }
  return Array.from(map.values());
}

/**
 * Parse one file. Never throws.
 * `imports` holds relative specs. If pathSet is given, they become resolved repository paths
 * (unresolved specs are dropped). If pathSet is not given, `imports` keeps the raw specs.
 * `externals` holds package names.
 */
function parseFile(path, source, pathSet) {
  const text = typeof source === 'string' ? source : String(source == null ? '' : source);
  let ast;
  try {
    ast = parseAst(path, text);
  } catch (e) {
    return emptyNode(path, text, String((e && e.message) || e));
  }
  if (ast.errors && ast.errors.length > 0) {
    // errorRecovery keeps the tree. A recoverable error does not fail the file.
    // A tree with no statements and an error means the parse failed.
    if (ast.program.body.length === 0 && text.trim() !== '') {
      return emptyNode(path, text, String(ast.errors[0].message || ast.errors[0]));
    }
  }
  const imports = new Set();
  const externals = new Set();
  for (const spec of collectSpecs(ast)) {
    if (isRelative(spec)) {
      if (pathSet) {
        const r = resolveImport(path, spec, pathSet);
        if (r && r !== path) imports.add(r);
      } else imports.add(spec);
    } else {
      const pkg = packageName(spec);
      if (pkg) externals.add(pkg);
    }
  }
  return {
    path,
    imports: Array.from(imports),
    externals: Array.from(externals).sort(),
    symbols: collectSymbols(ast),
    loc: countLines(text),
    isTest: isTestPath(path),
  };
}

module.exports = { parseFile, isTestPath };
