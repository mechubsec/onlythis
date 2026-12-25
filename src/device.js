// A simulated SRX CLI. Config is an ordered list of set lines (deactivate lines last);
// anything not understood is kept and then rejected by commit, never silently accepted.

import { diffConfig } from './diff.js';
import { parse, statementsOf } from '../vendor/packetwalk/junos.js';
import { walk } from '../vendor/packetwalk/walk.js';
import { PREDEFINED_APPS } from '../vendor/packetwalk/apps.js';

const UNKNOWN = 'error: unknown command (simulator). Type help for the commands it understands.';
const NO_MATCH_POLICIES = 'error: not simulated. Use: test packet from <source-ip> to <destination-ip> <tcp|udp> port <n>';
const NO_HIERARCHY = 'error: not simulated. Give full paths from the top, for example: set security policies …';
const NOT_FOUND = 'error: statement not found';
const NOT_CONFIGURATION = 'error: not simulated. In configuration mode use: show, show | compare, or run show configuration';
const CHANGED = 'The configuration has been changed but not committed';
const CONFIG_WORDS = ['set', 'delete', 'insert', 'commit', 'rollback', 'deactivate', 'activate'];
const MATCH_KEYS = ['source-address', 'destination-address', 'application', 'source-identity', 'dynamic-application', 'from-zone', 'to-zone'];
const APP_KEYS = ['protocol', 'destination-port', 'source-port', 'inactivity-timeout', 'icmp-type', 'icmp-code'];
const ACTIONS = ['permit', 'deny', 'reject'];

const OPERATIONAL_HELP = `configure | edit
show configuration [path] [| display set] [| match TEXT] [| count] [| no-more]
show system commit
test packet from <ip> to <ip> <tcp|udp> port <n> [source-port <n>] [ingress <interface>]
test packet from <ip> to <ip> icmp [ingress <interface>]
help | ?
exit | quit`;

const CONFIGURATION_HELP = `set <path>
delete <path>
insert <path> before|after <keyword> <name>
deactivate <path> | activate <path>
show [path] [| compare] [| display set] [| match TEXT] [| count]
commit check
commit [confirmed [minutes]] [comment "TEXT"] [and-quit]
rollback [n]
run <operational command>
top
help | ?
exit | quit | exit configuration-mode`;

const done = (output = '') => ({ output, ok: true });
const failed = (output) => ({ output, ok: false });

const tokenise = (line) => line.match(/"(?:[^"\\\n]|\\.)*"|[[\]|]|[^\s[\]"|]+|"/g) ?? [];
const pathOf = (line) => tokenise(line).slice(1);
const startsWith = (tokens, prefix) => prefix.every((word, i) => tokens[i] === word);
const linesOf = (text) => text.split('\n').filter(Boolean);

/** Deactivate lines always follow the set lines. */
function toText(lines) {
  const ordered = [...lines.filter((line) => line.startsWith('set ')), ...lines.filter((line) => line.startsWith('deactivate '))];
  return ordered.map((line) => `${line}\n`).join('');
}

function normaliseBase(config) {
  const lines = String(config)
    .split('\n')
    .map((line) => line.replace(/"(?:[^"\\]|\\.)*"|\s+/g, (part) => (part.startsWith('"') ? part : ' ')).trim())
    .filter((line) => line && !line.startsWith('#'));
  const stray = lines.find((line) => !/^(set|deactivate) /.test(line));
  if (stray) throw new Error(`Base config line is neither set nor deactivate: ${stray}`);
  return toText(lines);
}

/** `[ a b ]` at `tokens[at]`, or a single value: returns [values, next index], or null when unreadable. */
function valuesAt(tokens, at) {
  if (at >= tokens.length || tokens[at] === ']') return null;
  if (tokens[at] !== '[') return [[tokens[at]], at + 1];
  const close = tokens.indexOf(']', at);
  const values = tokens.slice(at + 1, close);
  return close < 0 || !values.length || values.includes('[') ? null : [values, close + 1];
}

/** Repeated `<keyword> <value>` pairs from `start`, one line each; null when the tokens do not fit. */
function splitPairs(tokens, start, keys, lists) {
  const lines = [];
  let at = start;
  while (at < tokens.length) {
    const key = tokens[at];
    const found = keys.includes(key) && valuesAt(tokens, at + 1);
    if (!found || (!lists && tokens[at + 1] === '[')) return null;
    lines.push(...found[0].map((value) => [...tokens.slice(0, start), key, value]));
    at = found[1];
  }
  return lines.length ? lines : null;
}

/** Where `policy <name>` ends in a security policy path, or 0 when this is not one. */
function policyEnd(tokens) {
  if (tokens[0] !== 'security' || tokens[1] !== 'policies') return 0;
  if (tokens[2] === 'global' && tokens[3] === 'policy') return 5;
  return tokens[2] === 'from-zone' && tokens[4] === 'to-zone' && tokens[6] === 'policy' ? 8 : 0;
}

const applicationFields = (tokens) => (tokens[3] === 'term' ? 5 : 3);

const destinationPool = (tokens) => tokens.slice(0, 4).join(' ') === 'security nat destination pool' && tokens[5] === 'address';

/** One typed set path to the canonical paths it stores. */
function expand(tokens) {
  const end = policyEnd(tokens);
  const split = (end && tokens[end] === 'match' && splitPairs(tokens, end + 1, MATCH_KEYS, true))
    || (tokens[0] === 'applications' && tokens[1] === 'application' && splitPairs(tokens, applicationFields(tokens), APP_KEYS, false));
  if (split) return split;
  // Junos stores a pool's address and port as two statements; one line would lose the port on the next address.
  if (destinationPool(tokens) && tokens.length === 9 && tokens[7] === 'port') return [tokens.slice(0, 7), [...tokens.slice(0, 6), 'port', tokens[8]]];
  const open = tokens.indexOf('[');
  const found = open > 0 && valuesAt(tokens, open);
  if (!found || found[1] !== tokens.length) return [tokens];
  return found[0].map((value) => [...tokens.slice(0, open), value]);
}

/** Which existing paths a new single-valued statement replaces; null when it is additive. */
function replaces(tokens) {
  const under = (length) => (old) => startsWith(old, tokens.slice(0, length));
  const end = policyEnd(tokens);
  if (end && tokens[end] === 'then' && ACTIONS.includes(tokens[end + 1])) {
    return (old) => under(end + 1)(old) && ACTIONS.includes(old[end + 1]) && old[end + 1] !== tokens[end + 1];
  }
  const [top, second, third] = tokens;
  if (top === 'security' && second === 'policies' && third === 'default-policy') return under(3);
  const keyword = second === 'address-book' ? 3 : second === 'zones' && tokens[4] === 'address-book' ? 5 : 0;
  if (top === 'security' && keyword && tokens[keyword] === 'address' && tokens.length > keyword + 2 && tokens[keyword + 2] !== 'description') {
    return (old) => under(keyword + 2)(old) && old[keyword + 2] !== 'description';
  }
  if (tokens.at(-2) === 'description') return under(tokens.length - 1);
  if (top === 'applications' && second === 'application') {
    const field = applicationFields(tokens);
    return APP_KEYS.includes(tokens[field]) && tokens.length === field + 2 ? under(field + 1) : null;
  }
  if (top !== 'security') return null;
  if (second === 'nat') {
    if (tokens[3] === 'rule-set' && tokens[5] === 'rule' && tokens[7] === 'then' && /^(source|destination|static)-nat$/.test(tokens[8])) return under(9);
    if (!destinationPool(tokens)) return null;
    // Address and port are separate settings of one pool.
    return (old) => under(6)(old) && (old[6] === 'port') === (tokens[6] === 'port');
  }
  return second === 'zones' && tokens[4] === 'screen' && tokens.length === 6 ? under(5) : null;
}

/** Add one canonical path after the line it is most closely related to. */
function place(lines, tokens) {
  const added = `set ${tokens.join(' ')}`;
  const replaced = replaces(tokens);
  const kept = lines.filter((line) => line === added || !line.startsWith('set ') || !replaced?.(pathOf(line)));
  if (kept.includes(added)) return kept;
  let best = 0;
  let after = -1;
  kept.forEach((line, index) => {
    if (!line.startsWith('set ')) return;
    const old = pathOf(line);
    let shared = 0;
    while (shared < tokens.length && old[shared] === tokens[shared]) shared++;
    if (!shared || shared < best) return;
    best = shared;
    after = index;
  });
  kept.splice(after < 0 ? kept.length : after + 1, 0, added);
  return kept;
}

/** Drop deactivate lines whose target is gone; commit would reject them. */
function prune(lines) {
  const sets = lines.filter((line) => line.startsWith('set ')).map(pathOf);
  return lines.filter((line) => !line.startsWith('deactivate ') || sets.some((path) => startsWith(path, pathOf(line))));
}

/** Move every line of one named element before or after a sibling; null when the command cannot apply. */
function insert(lines, tokens) {
  const [position, keyword, name] = tokens.slice(-3);
  const moving = tokens.slice(0, -3);
  if (!['before', 'after'].includes(position) || moving.at(-2) !== keyword) return null;
  const target = [...moving.slice(0, -1), name];
  const under = (path) => (line) => line.startsWith('set ') && startsWith(pathOf(line), path);
  const moved = lines.filter(under(moving));
  if (!moved.length || !lines.some(under(target))) return null;
  if (name === moving.at(-1)) return lines;
  const rest = lines.filter((line) => !under(moving)(line));
  const at = position === 'before' ? rest.findIndex(under(target)) : rest.findLastIndex(under(target)) + 1;
  return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

function missingStatements(rule, where) {
  const present = {
    'source-address': rule.match['source-address'],
    'destination-address': rule.match['destination-address'],
    application: rule.match.application ?? rule.match['dynamic-application'],
    then: rule.then.action,
  };
  return Object.keys(present)
    .filter((name) => !present[name])
    .map((name) => `error: Missing mandatory statement: '${name}' in policy ${rule.name} (${where})`);
}

function undefinedReferences(model, rule, from, to) {
  const errors = [];
  const books = (zone) => [
    model.books.global,
    ...Object.values(model.books).filter((book) => book.attach.includes(zone)),
    model.zones[zone]?.book,
  ].filter(Boolean);
  for (const [field, zone] of [['source-address', from], ['destination-address', to]]) {
    for (const name of rule.match[field] ?? []) {
      if (['any', 'any-ipv4', 'any-ipv6'].includes(name)) continue;
      if (books(zone).some((book) => name in book.addresses || name in book.sets)) continue;
      errors.push(`error: address '${name}' is not defined (policy ${rule.name})`);
    }
  }
  for (const name of rule.match.application ?? []) {
    if (name === 'any' || Object.hasOwn(PREDEFINED_APPS, name) || name in model.applications || name in model.applicationSets) continue;
    errors.push(`error: application '${name}' ${unknownApplication(name)} (policy ${rule.name})`);
  }
  return errors;
}

const unknownApplication = (name) => (name.startsWith('junos-') ? 'is not a predefined application this simulator knows' : 'is not defined');

/** Set members that name nothing; the engine cannot decide a flow through such a set. */
function undefinedMembers(model, configText) {
  const errors = [];
  const zoneBooks = Object.values(model.zones).map((zone) => zone.book);
  for (const book of [...Object.values(model.books), ...zoneBooks]) {
    for (const [setName, { members }] of Object.entries(book.sets)) {
      for (const { type, name } of members) {
        const table = type === 'address' ? 'addresses' : 'sets';
        if ([book, model.books.global].some((known) => known && name in known[table])) continue;
        errors.push(`error: ${type} '${name}' is not defined (address-set ${setName})`);
      }
    }
  }
  // The model forgets whether an application-set member is an application or a set.
  for (const { tokens: [top, kind, setName, type, name] } of statementsOf(configText).statements) {
    if (top !== 'applications' || kind !== 'application-set' || !name) continue;
    if (type === 'application' && !Object.hasOwn(PREDEFINED_APPS, name) && !(name in model.applications)) {
      errors.push(`error: application '${name}' ${unknownApplication(name)} (application-set ${setName})`);
    }
    if (type === 'application-set' && !(name in model.applicationSets)) {
      errors.push(`error: application-set '${name}' is not defined (application-set ${setName})`);
    }
  }
  return errors;
}

/**
 * Validation used by commit.
 * @param {string} configText candidate, display-set form
 * @param {string} baseConfigText starting config; what it already had is not an error
 * @returns {string[]} error lines; empty means the config commits
 */
export function checkConfig(configText, baseConfigText) {
  const model = parse(configText);
  if (model.unsupported) return [`error: ${model.unsupported}`];
  const inherited = new Set(parse(baseConfigText).notUnderstood.map((entry) => entry.text));
  const unread = new Set(model.notUnderstood.map((entry) => entry.text).filter((text) => !inherited.has(text)));
  const policies = [
    ...Object.entries(model.policies.pairs).flatMap(([pair, rules]) => {
      const [from, to] = pair.split(' ');
      return rules.map((rule) => ({ rule, from, to, where: `from-zone ${from} to-zone ${to}` }));
    }),
    ...model.policies.global.map((rule) => ({ rule, where: 'global' })),
  ];
  const pools = Object.values(model.nat).flatMap((nat) => Object.values(nat.ruleSets)
    .flatMap((ruleSet) => ruleSet.rules)
    .filter((rule) => rule.then.pool && !(rule.then.pool in nat.pools))
    .map((rule) => `error: pool '${rule.then.pool}' is not defined (rule ${rule.name})`));
  // The engine skips both, so the judged config would be narrower than what Junos runs.
  const grouped = model.applyGroups.length || linesOf(configText).some((line) => line.startsWith('set groups '));
  return [
    ...[...unread].map((text) => `error: syntax error or statement not simulated: ${text}`),
    ...(grouped ? ['error: groups and apply-groups are not simulated'] : []),
    ...(policies.some(({ rule }) => rule.then.tunnel) ? ['error: permit tunnel is not simulated'] : []),
    ...policies.flatMap(({ rule, where }) => missingStatements(rule, where)),
    ...policies.flatMap(({ rule, from, to }) => undefinedReferences(model, rule, from, to)),
    ...pools,
    ...undefinedMembers(model, configText),
  ];
}

/** `test packet from A to B …` against one config. */
function testPacket(config, words) {
  const [from, sourceIp, to, destIp, protocol, ...options] = words;
  if (from !== 'from' || to !== 'to' || !protocol || options.length % 2) return failed(UNKNOWN);
  const fields = { port: 'destPort', 'source-port': 'sourcePort', ingress: 'ingress' };
  const input = { sourceIp, destIp, protocol };
  for (let i = 0; i < options.length; i += 2) {
    if (!Object.hasOwn(fields, options[i]) || (protocol === 'icmp' && options[i] !== 'ingress')) return failed(UNKNOWN);
    input[fields[options[i]]] = options[i + 1];
  }
  try {
    const result = walk(parse(config), input);
    return done([
      result.summary,
      ...result.steps.map((step) => `  ${step.stage.padEnd(8)}${step.state.padEnd(8)}${step.text}`),
      ...result.caveats.map((caveat) => `note: ${caveat}`),
      '(simulator-only command; real Junos has no "test packet")',
    ].join('\n'));
  } catch (error) {
    // walk() marks a bad packet with .field; anything else is our bug.
    if (!error.field) throw error;
    return failed(`error: ${error.message}`);
  }
}

/** Apply `| match`, `| count` and friends; `allowed` names what this command supports besides them. */
function applyPipes(result, pipes, allowed) {
  if (!result.ok) return result;
  let { output } = result;
  for (const [name, ...args] of pipes) {
    if (name === 'match' && args.length) {
      const needle = args.join(' ').replaceAll('"', '');
      output = output.split('\n').filter((line) => line.includes(needle)).join('\n');
    } else if (name === 'count' && !args.length) {
      output = `Count: ${linesOf(output).length} lines`;
    } else if (!(name === 'no-more' && !args.length) && !allowed.includes([name, ...args].join(' '))) {
      return failed(`error: pipe not simulated: ${name ?? ''}`);
    }
  }
  return { ...result, output };
}

/** Split tokens at each `|`: the command, then one word list per pipe. */
function splitPipes(tokens) {
  const parts = [[]];
  for (const token of tokens) {
    if (token === '|') parts.push([]);
    else parts.at(-1).push(token);
  }
  return parts;
}

/**
 * Create a simulated SRX whose active config is `baseConfig`.
 * @param {string} baseConfig display-set text
 * @param {{hostname?: string}} [options]
 * @returns {object} the device: exec, execAll, endSession and read-only state
 * @throws {Error} when a base line is neither set nor deactivate
 */
export function createDevice(baseConfig, { hostname = 'fw' } = {}) {
  const base = normaliseBase(baseConfig);
  let mode = 'operational';
  let active = base;
  let candidate = base;
  let restorePoint = null;
  let ending = null;
  const history = [];
  const commits = [{ config: base, confirmed: false, comment: null, kind: 'base' }];

  const changed = () => candidate !== active;

  const enterConfiguration = () => {
    mode = 'configuration';
    return done(changed() ? `Entering configuration mode\n${CHANGED}` : 'Entering configuration mode');
  };

  const show = (config, path, pipes) => {
    const under = (text) => toText(linesOf(text).filter((line) => startsWith(pathOf(line), path))).trimEnd();
    if (!pipes.some(([name]) => name === 'compare')) return applyPipes(done(under(config)), pipes, ['display set']);
    const { added, removed } = diffConfig(under(active), under(config));
    const difference = [...removed.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`)].join('\n');
    return applyPipes(done(difference), pipes, ['display set', 'compare']);
  };

  const operational = (words, pipes) => {
    const [first, second, third, ...rest] = words;
    const command = words.join(' ');
    if (first === 'show' && second === 'configuration') {
      // compare belongs to configuration mode only
      if (pipes.some(([name]) => name === 'compare')) return failed('error: pipe not simulated: compare');
      return show(active, words.slice(2), pipes);
    }
    if (first === 'show' && second === 'security' && third === 'match-policies') return failed(NO_MATCH_POLICIES);
    if (command === 'show system commit') {
      const entries = commits.map((entry, index) => [index, entry.kind, entry.confirmed && 'confirmed', entry.comment !== null && `"${entry.comment}"`]
        .filter((part) => part !== false).join(' '));
      return applyPipes(done(entries.join('\n')), pipes, []);
    }
    if (first === 'test' && second === 'packet') return applyPipes(testPacket(active, [third, ...rest]), pipes, []);
    if (command === 'help' || command === '?') return applyPipes(done(OPERATIONAL_HELP), pipes, []);
    if (CONFIG_WORDS.includes(first)) return failed(`error: '${first}' is a configuration-mode command. Enter configuration mode first: configure`);
    if (pipes.length) return failed(`error: pipe not simulated: ${pipes[0][0] ?? ''}`);
    if (['configure', 'configure private', 'configure exclusive', 'edit'].includes(command)) return enterConfiguration();
    if (command === 'exit' || command === 'quit') return done();
    return failed(UNKNOWN);
  };

  const commit = (options) => {
    const checkOnly = options.length === 1 && options[0] === 'check';
    let minutes = null;
    let comment = null;
    let quit = false;
    for (let i = 0; !checkOnly && i < options.length; i++) {
      if (options[i] === 'confirmed') {
        minutes = /^[1-9]\d*$/.test(options[i + 1]) ? Number(options[++i]) : 10;
      } else if (options[i] === 'comment' && options[i + 1] !== undefined) {
        comment = options[++i].replace(/^"|"$/g, '');
      } else if (options[i] === 'and-quit') {
        quit = true;
      } else return failed(UNKNOWN);
    }
    const errors = checkConfig(candidate, base);
    if (errors.length) return failed([...errors, 'error: configuration check-out failed'].join('\n'));
    if (checkOnly) {
      restorePoint = null;
      return done('configuration check succeeds');
    }
    restorePoint = minutes === null ? null : restorePoint ?? active;
    active = candidate;
    commits.unshift({ config: active, confirmed: minutes !== null, comment, kind: 'commit' });
    const output = minutes === null ? [] : [`commit confirmed will be automatically rolled back in ${minutes} minutes unless confirmed`];
    output.push('commit complete');
    if (quit) {
      mode = 'operational';
      output.push('Exiting configuration mode');
    }
    return done(output.join('\n'));
  };

  const edit = (verb, path) => {
    const lines = linesOf(candidate);
    if (verb === 'set') {
      if (!path.length) return failed(UNKNOWN);
      const next = expand(path).reduce(place, lines);
      candidate = toText(lines.every((line) => next.includes(line)) ? next : prune(next));
      return done();
    }
    if (verb === 'delete') {
      if (!path.length) return failed('error: not simulated. Name the statement to delete.');
      const targets = expand(path);
      const kept = lines.filter((line) => !targets.some((target) => startsWith(pathOf(line), target)));
      if (kept.length === lines.length) return done('warning: statement not found');
      candidate = toText(prune(kept));
      return done();
    }
    if (verb === 'insert') {
      const moved = insert(lines, path);
      if (!moved) return failed(NOT_FOUND);
      candidate = toText(moved);
      return done();
    }
    const found = path.length ? expand(path).filter((target) => lines.some((line) => line.startsWith('set ') && startsWith(pathOf(line), target))) : [];
    if (!found.length) return failed(NOT_FOUND);
    const offs = found.map((target) => `deactivate ${target.join(' ')}`);
    const others = lines.filter((line) => !offs.includes(line));
    candidate = toText(verb === 'deactivate' ? [...others, ...offs] : others);
    return done();
  };

  const configuration = (words, pipes) => {
    const [first, ...rest] = words;
    const command = words.join(' ');
    if (first === 'run') {
      // Only commands that stay in operational mode make sense under run.
      return ['configure', 'edit'].includes(rest[0]) ? failed(UNKNOWN) : operational(rest, pipes);
    }
    if (first === 'show') {
      // Read as a path it would list nothing, which looks like "no changes".
      if (rest[0] === 'configuration') return failed(NOT_CONFIGURATION);
      // An empty listing here would read as "nothing matches the policy question".
      if (rest[0] === 'security' && rest[1] === 'match-policies') return failed(NO_MATCH_POLICIES);
      return show(candidate, rest, pipes);
    }
    if (command === 'help' || command === '?') return applyPipes(done(CONFIGURATION_HELP), pipes, []);
    if (pipes.length) return failed(`error: pipe not simulated: ${pipes[0][0] ?? ''}`);
    if (['set', 'delete', 'insert', 'deactivate', 'activate'].includes(first)) return edit(first, rest);
    if (first === 'commit') return commit(rest);
    if (first === 'rollback' && rest.length <= 1 && /^\d+$/.test(rest[0] ?? '0')) {
      const index = Number(rest[0] ?? 0);
      if (!commits[index]) return failed(`error: rollback ${index} does not exist`);
      candidate = commits[index].config;
      return done('load complete');
    }
    if (['exit', 'quit', 'exit configuration-mode'].includes(command)) {
      mode = 'operational';
      return done(changed() ? `${CHANGED}\nExiting configuration mode` : 'Exiting configuration mode');
    }
    if (command === 'top') return done();
    if (first === 'up' || first === 'edit') return failed(NO_HIERARCHY);
    return failed(UNKNOWN);
  };

  const exec = (line) => {
    const [words, ...pipes] = splitPipes(tokenise(String(line)));
    const run = mode === 'operational' ? operational : configuration;
    const result = words.length || pipes.length ? run(words, pipes) : done();
    history.push({ command: String(line), ...result });
    return result;
  };

  return {
    exec,
    execAll: (text) => String(text)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((command) => ({ command, ...exec(command) })),
    endSession() {
      if (ending) return ending;
      ending = { rolledBack: restorePoint !== null, uncommitted: changed() };
      if (restorePoint === null) return ending;
      active = restorePoint;
      candidate = restorePoint;
      restorePoint = null;
      commits.unshift({ config: active, confirmed: false, comment: null, kind: 'rollback' });
      return ending;
    },
    get mode() { return mode; },
    get prompt() { return `admin@${hostname}${mode === 'operational' ? '>' : '#'} `; },
    get active() { return active; },
    get candidate() { return candidate; },
    get base() { return base; },
    get history() { return history; },
    get commits() { return commits; },
    get pendingConfirm() { return restorePoint !== null; },
  };
}
