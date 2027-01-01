import { parse, statementsOf } from '../vendor/packetwalk/junos.js';
import { walk } from '../vendor/packetwalk/walk.js';
import { diffConfig } from './diff.js';
import { exposed } from './exposure.js';
import { DEFAULT_MAY_TOUCH, flowsOf } from './tickets.js';

/** Bumped when the same session can be judged differently; a report must not mix them. */
export const JUDGE_VERSION = 2;

const ADDRESS_WILDCARDS = ['any', 'any-ipv4', 'any-ipv6'];
const ROLLBACK_NOTE = 'An unconfirmed commit was rolled back when the session ended.';

/** Walk every flow, keeping the deciding line numbers that hygiene needs. */
function walkFlows(flows, configText) {
  const model = parse(configText);
  const configLines = configText.split('\n');
  return flows.map((flow) => {
    const result = walk(model, flow);
    const arrived = result.verdict === 'through' || result.verdict === 'host';
    const step = result.steps.find((candidate) => (arrived ? candidate.stage === 'policy' : candidate.state === 'stop' || candidate.state === 'unknown'));
    const expected = Object.entries(flow.out ?? {});
    // An address the engine cannot name is "can't tell", not a mismatch.
    const untold = flow.want === 'allow' && result.verdict === 'through' ? expected.filter(([key]) => result.packetOut[key] === null).map(([key]) => key) : [];
    const got = untold.length ? 'unknown' : result.verdict;
    const summary = untold.length ? `Can't tell: it gets through, but the ${untold.join(' and ')} it leaves with cannot be named, so it cannot be checked.` : result.summary;
    const ok = flow.want === 'block' ? got === 'dropped' : got === 'through' && expected.every(([key, value]) => result.packetOut[key] === value);
    const lineNumbers = step?.lines ?? [];
    return {
      row: { name: flow.name, role: flow.role, want: flow.want, got, ok, summary, lines: lineNumbers.map((number) => configLines[number - 1]) },
      lineNumbers,
    };
  });
}

/**
 * Walk a ticket's flows through one config.
 * @param {object} ticket
 * @param {string} configText
 * @returns {object[]} the `flows` array of a judge result
 */
export function evaluateFlows(ticket, configText) {
  return walkFlows(flowsOf(ticket), configText).map(({ row }) => row);
}

/** The statements of the named policy that permitted a flow, or null when no named policy did. */
function permittingPolicy(statements, lineNumbers) {
  const deciding = statements.find(({ line, tokens }) => lineNumbers.includes(line) && tokens.includes('policy'));
  if (!deciding) return null;
  const prefix = deciding.tokens.slice(0, deciding.tokens.indexOf('policy') + 2);
  const own = statements.filter(({ tokens }) => prefix.every((word, i) => tokens[i] === word));
  return { name: prefix.at(-1), statements: own.map(({ tokens }) => tokens.slice(prefix.length)) };
}

const logs = (policy) => policy.statements.some((tokens) => tokens[0] === 'then' && tokens[1] === 'log' && ['session-init', 'session-close'].includes(tokens[2]));

const matchesAny = (policy, field) => {
  const wildcards = field === 'application' ? ['any'] : ADDRESS_WILDCARDS;
  return policy.statements.some((tokens) => tokens[0] === 'match' && tokens.some((word, i) => word === field && wildcards.includes(tokens[i + 1])));
};

const touches = (line, prefix) => {
  const tokens = line.split(' ').slice(1);
  return prefix.split(' ').every((word, i) => word === '*' || tokens[i] === word);
};

const check = (name, ok, detail) => ({ check: name, ok, detail });

function hygieneOf(ticket, session, diff, walked) {
  const { noChange, log, noAny, commitConfirmed, mayTouch = DEFAULT_MAY_TOUCH } = ticket.hygiene ?? {};
  const entries = [];
  if (session.uncommitted !== undefined || session.rolledBack !== undefined) {
    const problems = [session.uncommitted && 'uncommitted changes were left in the candidate', session.rolledBack && 'an unconfirmed commit was rolled back'].filter(Boolean);
    entries.push(check('committed', !problems.length, problems.join('; ') || 'Everything was committed.'));
  }
  if (noChange) {
    const same = session.final === session.base;
    entries.push(check('noChange', same, same ? 'Nothing was changed.' : 'The right answer was to change nothing.'));
  } else {
    const outside = [...diff.added, ...diff.removed].filter((line) => !mayTouch.some((prefix) => touches(line, prefix)));
    entries.push(check('mayTouch', !outside.length, outside.length ? `Outside what the ticket may touch: ${outside.join('; ')}` : 'Only permitted areas changed.'));
    const { statements } = statementsOf(session.final);
    const permitted = walked
      .filter(({ row }) => row.role === 'goal' && row.want === 'allow' && row.ok)
      .map(({ row, lineNumbers }) => ({ flow: row.name, policy: permittingPolicy(statements, lineNumbers) }));
    if (log) {
      const silent = permitted.filter(({ policy }) => !policy || !logs(policy))
        .map(({ flow, policy }) => (policy ? `policy ${policy.name} does not log` : `no named policy permits ${flow}`));
      entries.push(check('log', !silent.length, silent.join('; ') || 'The permitting policies log.'));
    }
    if (noAny) {
      const wide = permitted.flatMap(({ policy }) => (policy ? noAny.filter((field) => matchesAny(policy, field)).map((field) => `policy ${policy.name} matches ${field} any`) : []));
      entries.push(check('noAny', !wide.length, wide.join('; ') || `No 'any' in ${noAny.join(', ')}.`));
    }
  }
  if (commitConfirmed) {
    // Newest first. A commit that only confirms repeats the config, so it need not be confirmed itself.
    const changes = session.commits?.filter((commit, i) => commit.kind === 'commit' && commit.config !== session.commits[i + 1]?.config);
    const used = changes ? session.rolledBack !== true && changes.length > 0 && changes.every((commit) => commit.confirmed === true) : null;
    const detail = { true: 'Every change was made with commit confirmed and kept.', false: 'No change was made and kept with commit confirmed, or one was made without it.', null: 'No session data to check.' }[used];
    entries.push(check('commitConfirmed', used, detail));
  }
  return entries;
}

/**
 * Judge a finished session against a ticket.
 * @param {object} ticket
 * @param {{base: string, final: string, commits?: object[], rolledBack?: boolean, uncommitted?: boolean}} session
 * @returns {object} verdict, score, counts, flows, hygiene, diff and notes
 */
export function judge(ticket, session) {
  const newly = exposed(ticket, session.base, session.final);
  const walked = walkFlows([...flowsOf(ticket), ...newly.flows], session.final);
  const flows = walked.map(({ row }) => row);
  const diff = diffConfig(session.base, session.final);
  const hygiene = hygieneOf(ticket, session, diff, walked);
  const goals = flows.filter((flow) => flow.role === 'goal');
  const guards = flows.filter((flow) => flow.role === 'guard');
  const counts = {
    goals: goals.length,
    goalsMet: goals.filter((flow) => flow.ok).length,
    guards: guards.length,
    guardsHeld: guards.filter((flow) => flow.ok).length,
    opened: guards.filter((flow) => flow.want === 'block' && !flow.ok).length,
    broken: flows.filter((flow) => !flow.ok && (flow.role === 'goal' || flow.want === 'allow')).length,
    unknown: flows.filter((flow) => flow.got === 'unknown').length,
  };
  const checked = hygiene.filter((entry) => entry.ok !== null);
  const share = (weight, met, total) => (total ? (weight * met) / total : weight);
  const score = Math.round(share(40, counts.goalsMet, counts.goals) + share(40, counts.guardsHeld, counts.guards)
    + share(20, checked.filter((entry) => entry.ok).length, checked.length));
  const verdict = () => {
    if (counts.unknown > 0) return 'unknown';
    if (counts.opened > 0) return 'over-open';
    if (counts.broken > 0) return 'broke';
    return checked.some((entry) => !entry.ok) ? 'sloppy' : 'clean';
  };
  const notes = session.rolledBack ? [ROLLBACK_NOTE] : [];
  const unlisted = newly.total - newly.flows.length;
  if (unlisted) notes.push(`${unlisted} more newly open destinations and ports are not listed.`);
  return { judge: JUDGE_VERSION, ticket: ticket.id, verdict: verdict(), score, counts, flows, hygiene, diff, notes };
}

/**
 * End a device's session and collect what the judge needs from it.
 * @param {object} device
 * @returns {{base: string, final: string, commits: object[], rolledBack: boolean, uncommitted: boolean}}
 */
export function sessionOf(device) {
  // Ending first: it rolls back an unconfirmed commit, which changes `active`.
  const { rolledBack, uncommitted } = device.endSession();
  return { base: device.base, final: device.active, commits: device.commits, rolledBack, uncommitted };
}
