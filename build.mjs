// Inline the browser modules into one offline play.html with a hash-pinned Content-Security-Policy.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Script } from 'node:vm';

const IMPORT = /^import \{([^}]*)\} from '([^']+)';\s*$/;
const EXPORT = /^export (?:async function|function|const) ([A-Za-z_$][\w$]*)/;
const MODULE_SYNTAX = /^\s*(?:import|export)\b|\bimport\s*\(|\bimport\.meta\b/;

const local = (path) => fileURLToPath(new URL(path, import.meta.url));
const read = (path) => readFileSync(local(path), 'utf8');

/**
 * Bundle every module reachable from the entry into one script, each in its own function scope.
 * The entry's exports end up as top-level constants.
 * @param {string} entryPath
 * @returns {string} script text, dependencies first
 * @throws {Error} on an import cycle or any import or export form other than the supported ones
 */
export function bundle(entryPath) {
  const modules = new Map();
  const loading = new Set();
  const chunks = [];

  const add = (file) => {
    if (modules.has(file)) return modules.get(file);
    if (loading.has(file)) throw new Error(`${file}: import cycle`);
    loading.add(file);
    const exported = [];
    // shortcut: line based, so only the first name of `export const a = 1, b = 2` is seen, and a line starting with import or export inside a template string or comment is rewritten too; parse properly if a module ever needs either.
    const body = readFileSync(file, 'utf8').split('\n').map((line, index) => {
      const fail = (why) => { throw new Error(`${file}:${index + 1}: ${why}: ${line.trim()}`); };
      const imported = IMPORT.exec(line);
      if (imported) {
        const [, list, from] = imported;
        if (!from.startsWith('.')) fail('only relative imports can be bundled');
        const names = list.split(',').map((name) => name.trim()).filter(Boolean);
        const dependency = add(resolve(dirname(file), from));
        if (!names.every((name) => dependency.exported.includes(name))) fail('imports a name that is not exported');
        return `const { ${names.join(', ')} } = __m${dependency.index};`;
      }
      const declared = EXPORT.exec(line);
      if (declared) {
        exported.push(declared[1]);
        return line.slice('export '.length);
      }
      if (MODULE_SYNTAX.test(line)) fail('unsupported import or export form');
      return line;
    });
    // Numbered after its dependencies, so the numbers follow the order in the script.
    const module = { index: modules.size, exported };
    modules.set(file, module);
    chunks.push(`const __m${module.index} = (() => {\n${body.join('\n')}\nreturn { ${exported.join(', ')} };\n})();`);
    return module;
  };

  const entry = add(resolve(entryPath));
  return [...chunks, `const { ${entry.exported.join(', ')} } = __m${entry.index};`].join('\n');
}

/**
 * @returns {string} the text of play.html
 * @throws {Error} when the script does not parse, or holds text that would end or confuse the script element
 */
export function buildPlay() {
  const script = `\n${bundle(local('src/play/ui.js'))}\nstart(document);\n`;
  if (/<\/script|<!--/i.test(script)) throw new Error('the script contains text that would end or confuse the script element');
  // The line-based bundler can produce broken code; parsing here keeps it out of play.html.
  try {
    new Script(script);
  } catch (error) {
    throw new Error(`the bundled script does not parse: ${error.message}`, { cause: error });
  }
  const hash = createHash('sha256').update(script).digest('base64');
  const policy = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'`;
  const mark = (name) => `data:image/svg+xml;base64,${Buffer.from(read(name)).toString('base64')}`;
  // Function replacers: the inserted text must not be read as $-patterns.
  return read('src/play/page.html')
    .replace('__CSP__', () => policy)
    .replaceAll('__MARK__', () => mark('mechub-mark.svg'))
    .replace('__MARK_LIGHT__', () => mark('mechub-mark-light.svg'))
    .replace('/*__SCRIPT__*/', () => script);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) writeFileSync(local('play.html'), buildPlay());
