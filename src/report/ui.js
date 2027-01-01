// The report page's only script. Run text is untrusted model output: it is only ever set as textContent.

// One table of verdict words and shapes, in display order; the class is `v-<word>`.
// Shapes are drawn, not typed, so they differ without fonts or colour.
const SHAPES = {
  clean: { fill: 'M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13z' },
  sloppy: { stroke: 'M8 2a6 6 0 1 1 0 12a6 6 0 1 1 0-12z', fill: 'M8 2a6 6 0 0 0 0 12z' },
  'over-open': { stroke: 'M8 2L14.5 13.5H1.5z' },
  broke: { stroke: 'M3 3l10 10M13 3L3 13' },
  unknown: { stroke: 'M5 5.5C5 1.5 11 1.5 11 5.5C11 8 8 8 8 10.5M8 13.5v.5' },
  error: { stroke: 'M8 2v7.5M8 13.5v.5' },
};
const VERDICTS = Object.keys(SHAPES);
const NOT_RUN = { stroke: 'M4 8h8' };

const list = (value) => (Array.isArray(value) ? value : []);
// String() throws on an object such as {"toString":"x"}; run files can hold one anywhere.
const textOf = (value) => (typeof value === 'string' ? value : JSON.stringify(value) ?? '');
const entries = (value) => list(value).filter((item) => item !== null && typeof item === 'object');
/** What the judge said about the state a session left, finished or not. */
const judgedVerdict = (run) => (VERDICTS.includes(run.result?.verdict) ? run.result.verdict : 'error');
const judgedScore = (run) => (Number.isFinite(run.result?.score) ? run.result.score : 0);
// A run with an error ranks as one: untouched config can otherwise judge as clean.
const verdictOf = (run) => (run.error ? 'error' : judgedVerdict(run));
const scoreOf = (run) => (verdictOf(run) === 'error' ? 0 : judgedScore(run));
const keyOf = (...parts) => JSON.stringify(parts);
const repeatOf = (run) => (Number.isInteger(run.repeat) && run.repeat > 1 ? run.repeat : 1);

/** One run per model, ticket and repeat: the latest by start time. */
const latestRuns = (runs) => {
  const latest = new Map();
  for (const run of runs) {
    const key = keyOf(run.model, run.ticket, repeatOf(run));
    if (!latest.has(key) || textOf(run.startedAt) >= textOf(latest.get(key).startedAt)) latest.set(key, run);
  }
  return [...latest.values()];
};

/** Every ticket id to show: the pack's in pack order, then any other found in the runs, sorted. */
const ticketColumns = (runs, pack = []) => {
  const known = pack.map((ticket) => ticket.id);
  const others = [...new Set(runs.map((run) => run.ticket))].filter((id) => !known.includes(id));
  return [...known, ...others.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))];
};

const groupBy = (items, key) => {
  const groups = new Map();
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
  return groups;
};
const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);
// Averages of the same runs in another order must still tie.
const rounded = (number) => Math.round(number * 1e9) / 1e9;
/** Sample standard deviation of two or more numbers. */
const deviation = (numbers) => {
  const mean = sum(numbers) / numbers.length;
  return Math.sqrt(sum(numbers.map((number) => (number - mean) ** 2)) / (numbers.length - 1));
};

/**
 * How much one model's headline numbers move between passes. Only passes that ran
 * every ticket the model has are compared; null when there are fewer than two.
 */
const spreadOf = (own, ticketsRun, ticketCount) => {
  const complete = [...groupBy(own, repeatOf).values()].filter((pass) => pass.length === ticketsRun);
  if (complete.length < 2) return null;
  return {
    passes: complete.length,
    clean: deviation(complete.map((pass) => pass.filter((run) => verdictOf(run) === 'clean').length)),
    score: deviation(complete.map((pass) => sum(pass.map(scoreOf)) / ticketCount)),
  };
};

/**
 * Rows sorted by clean count, then mean score, then model name; exact ties share a rank.
 * The mean is over every ticket column, so a ticket not run scores 0, as an error run does.
 * A ticket run several times counts once: its verdicts as shares and its score as their mean.
 */
const leaderboard = (runs, pack = []) => {
  const latest = latestRuns(runs);
  const ticketCount = ticketColumns(latest, pack).length;
  const sorted = [...groupBy(latest, (run) => run.model)].map(([model, own]) => {
    const byTicket = [...groupBy(own, (run) => run.ticket).values()];
    const perTicket = (value) => rounded(sum(byTicket.map((runs) => sum(runs.map(value)) / runs.length)));
    return {
      model,
      total: byTicket.length,
      counts: Object.fromEntries(VERDICTS.map((verdict) => [verdict, perTicket((run) => Number(verdictOf(run) === verdict))])),
      meanScore: perTicket(scoreOf) / ticketCount,
      spread: spreadOf(own, byTicket.length, ticketCount),
    };
  }).sort((a, b) => b.counts.clean - a.counts.clean || b.meanScore - a.meanScore || a.model.localeCompare(b.model));
  const tied = (a, b) => a.counts.clean === b.counts.clean && a.meanScore === b.meanScore;
  return sorted.map((row) => ({ ...row, rank: sorted.findIndex((other) => tied(other, row)) + 1 }));
};

/** A result's flows: those to show (the ticket's own, then failed baseline guards) and the baseline guards that held. */
const splitFlows = (flows) => {
  const baseline = (flow) => textOf(flow.name).startsWith('baseline: ');
  return {
    shown: [...flows.filter((flow) => !baseline(flow)), ...flows.filter((flow) => baseline(flow) && !flow.ok)],
    held: flows.filter((flow) => baseline(flow) && flow.ok),
  };
};

/** A tool call's arguments as display text: the command lines, else compact JSON, else the raw string. */
const callText = (call) => {
  const value = call.arguments;
  if (typeof value?.command === 'string') return value.command;
  return textOf(value);
};

/** The blocks a transcript is drawn as, skipping entries that are not objects. */
const transcriptBlocks = (transcript) => entries(transcript).flatMap((message) => {
  const text = textOf(message.content ?? '');
  if (message.role === 'tool') return [{ kind: 'result', label: `← result of ${textOf(message.name ?? 'tool')}`, text }];
  const said = text ? [{ kind: message.role === 'user' ? 'user' : 'assistant', label: textOf(message.role), text }] : [];
  return [...said, ...entries(message.toolCalls).map((call) => ({ kind: 'call', label: `→ call ${textOf(call.name)}`, text: callText(call) }))];
});

const OnlythisReport = { VERDICTS, verdictOf, latestRuns, leaderboard, ticketColumns, entries, splitFlows, callText, transcriptBlocks, start };

/** Fill the page from the embedded data. */
function start(document) {
  const data = JSON.parse(document.getElementById('runs').textContent);
  const runs = latestRuns(data.runs);
  const rows = leaderboard(data.runs, data.tickets);
  const tickets = ticketColumns(runs, data.tickets);
  const byKey = groupBy([...runs].sort((a, b) => repeatOf(a) - repeatOf(b)), (run) => keyOf(run.model, run.ticket));
  const repeated = [...byKey.values()].some((own) => own.length > 1);
  const count = (number) => (Number.isInteger(number) ? String(number) : number.toFixed(1));
  const byId = (id) => document.getElementById(id);

  const el = (tag, attributes = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    // append() turns strings into text nodes, never markup.
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
  };
  const shape = ({ fill, stroke }) => {
    const svg = (tag, attributes) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
      return node;
    };
    const icon = svg('svg', { viewBox: '0 0 16 16', class: 'shape', 'aria-hidden': 'true' });
    if (stroke) icon.append(svg('path', { d: stroke, fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    if (fill) icon.append(svg('path', { d: fill, fill: 'currentColor' }));
    return icon;
  };
  const chip = (verdict) => el('span', { class: `chip v-${verdict}` }, shape(SHAPES[verdict]), verdict);
  const table = (headings, bodyRows) => el('table', {},
    el('thead', {}, el('tr', {}, ...headings.map((heading) => el('th', { scope: 'col' }, heading)))),
    el('tbody', {}, ...bodyRows));
  const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

  const older = data.runs.length - runs.length;
  byId('meta').textContent = [
    plural(rows.length, 'model'), plural(tickets.length, 'ticket'), plural(runs.length, 'run'),
    older ? `${plural(older, 'older rerun')} not shown` : null, `generated ${data.generatedAt}`,
  ].filter(Boolean).join(' · ');

  const headings = VERDICTS.map((verdict) => el('span', { class: `head v-${verdict}` }, shape(SHAPES[verdict]), verdict));
  byId('leaderboard').append(table(['#', 'Model', 'Verdicts', ...headings, 'Mean score'], rows.map((row) => {
    const bar = el('div', { class: 'bar', 'aria-hidden': 'true' }, ...VERDICTS.filter((verdict) => row.counts[verdict]).map((verdict) => {
      const segment = el('span', { class: `v-${verdict}`, title: `${count(row.counts[verdict])} ${verdict}` });
      segment.style.flexGrow = row.counts[verdict];
      return segment;
    }));
    // Tickets a model never ran stay as empty track, so short runs do not look complete.
    const missing = el('span', { class: 'missing' });
    missing.style.flexGrow = tickets.length - row.total;
    bar.append(missing);
    return el('tr', {},
      el('td', { class: 'num rank' }, String(row.rank)),
      el('th', { scope: 'row', class: 'model' }, row.model, row.total < tickets.length ? el('small', {}, `ran ${row.total} of ${tickets.length}`) : null),
      el('td', { class: 'bar-cell' }, bar),
      ...VERDICTS.map((verdict) => el('td', { class: `num count v-${verdict}${row.counts[verdict] ? '' : ' zero'}` }, count(row.counts[verdict]),
        verdict === 'clean' && row.spread ? el('small', { class: 'spread' }, `± ${row.spread.clean.toFixed(1)}`) : null)),
      el('td', { class: 'num score' }, row.meanScore.toFixed(1),
        row.spread ? el('small', { class: 'spread' }, `± ${row.spread.score.toFixed(1)} (n=${row.spread.passes})`) : null));
  })));

  byId('footnote').textContent = `Mean score is a model's total score divided by all ${plural(tickets.length, 'ticket')}. A ticket it did not run scores 0, and so does a run that ended in error. Equal results share a rank.${repeated ? ' A ticket run more than once counts once, as the average of its runs. ± is the standard deviation between complete passes (n of them).' : ''}`;

  let opener = null;
  const detail = byId('detail');
  const close = () => {
    detail.hidden = true;
    opener?.removeAttribute('aria-current');
    opener?.focus();
  };

  const section = (title, ...children) => el('section', {}, el('h3', {}, title), ...children);
  const none = (text) => el('p', { class: 'muted' }, text);
  const scrollable = (role, name) => ({ tabindex: '0', role, 'aria-label': name });

  const flowTable = (name, flows) => el('div', { class: 'scroll', ...scrollable('region', name) }, table(['Check', 'Flow', 'Role', 'Want', 'Got', 'Why'], flows.map((flow) => el('tr', { class: flow.ok ? '' : 'failed' },
      el('td', { class: flow.ok ? 'pass' : 'fail' }, flow.ok ? '✓ ok' : '✗ failed'),
      el('td', {}, textOf(flow.name)),
      el('td', {}, textOf(flow.role)),
      el('td', {}, textOf(flow.want)),
      el('td', {}, textOf(flow.got)),
      el('td', { class: 'why' }, textOf(flow.summary ?? ''), list(flow.lines).length ? el('pre', {}, flow.lines.map(textOf).join('\n')) : null)))));
  const flowsOf = (result) => {
    const { shown, held } = splitFlows(entries(result.flows));
    if (!shown.length && !held.length) return none('No flows recorded.');
    const summary = `Baseline guards that held (${held.length})`;
    return el('div', {},
      shown.length ? flowTable('Flows', shown) : null,
      held.length ? el('details', {}, el('summary', {}, summary), flowTable(summary, held)) : null);
  };
  const hygieneOf = (result) => {
    const checks = entries(result.hygiene);
    if (!checks.length) return none('No hygiene checks recorded.');
    return el('ul', { class: 'hygiene' }, ...checks.map((entry) => {
      const [mark, kind] = entry.ok === true ? ['✓ ok', 'pass'] : entry.ok === false ? ['✗ failed', 'fail'] : ['– not checked', 'muted'];
      return el('li', {}, el('span', { class: kind }, mark), el('code', {}, textOf(entry.check)), el('span', {}, textOf(entry.detail ?? '')));
    }));
  };
  const diffOf = (result) => {
    const removed = list(result.diff?.removed);
    const added = list(result.diff?.added);
    if (!removed.length && !added.length) return none('The configuration did not change.');
    return el('pre', { class: 'diff', ...scrollable('group', 'Config diff') },
      ...removed.map((line) => el('span', { class: 'removed' }, `- ${textOf(line)}\n`)),
      ...added.map((line) => el('span', { class: 'added' }, `+ ${textOf(line)}\n`)));
  };

  const transcriptOf = (run) => {
    const blocks = transcriptBlocks(run.transcript).map(({ kind, label, text }) =>
      el('div', { class: `block ${kind}` }, el('div', { class: 'label' }, label), el('pre', scrollable('group', label), text)));
    return blocks.length ? el('div', { class: 'transcript' }, ...blocks) : none('No transcript recorded.');
  };

  const open = (run, button, repeat) => {
    opener?.removeAttribute('aria-current');
    opener = button;
    button.setAttribute('aria-current', 'true');
    const verdict = verdictOf(run);
    const result = run.result;
    const back = el('button', { type: 'button', class: 'primary' }, 'Back to grid');
    back.addEventListener('click', close);
    const title = el('h2', { tabindex: '-1' }, `${run.ticket} · ${run.model}${repeat}`);
    const facts = [
      ['Score', verdict === 'error' ? null : `${scoreOf(run)} of 100`], ['Turns', run.turns], ['Seconds', run.seconds],
      ['Prompt tokens', run.usage?.promptTokens], ['Completion tokens', run.usage?.completionTokens], ['Started', run.startedAt],
    ].filter(([, value]) => value !== undefined && value !== null);
    detail.replaceChildren(
      el('div', { class: 'detail-head' }, title, back),
      el('div', { class: 'facts' }, chip(verdict), ...facts.map(([name, value]) => el('span', {}, el('small', {}, name), textOf(value)))),
      run.error ? el('div', { class: 'error-box' }, el('strong', {}, 'Did not finish: '), `${textOf(run.error)}. `,
        ...(judgedVerdict(run) === 'error' ? ['It was not judged.'] : ['State when it stopped: ', chip(judgedVerdict(run)), ` ${judgedScore(run)} of 100`])) : '',
      ...list(result?.notes).map((note) => el('div', { class: 'note' }, textOf(note))),
      ...(result ? [section('Flows', flowsOf(result)), section('Hygiene', hygieneOf(result)), section('Config diff', diffOf(result))] : [none('This run has no judge result.')]),
      section('Transcript', transcriptOf(run)));
    detail.hidden = false;
    title.focus({ preventScroll: true });
    detail.scrollIntoView();
  };

  byId('grid').append(table(['Ticket', ...rows.map((row) => row.model)], tickets.map((ticket) => el('tr', {},
    el('th', { scope: 'row' }, ticket),
    ...rows.map(({ model }) => {
      const own = byKey.get(keyOf(model, ticket));
      if (!own) return el('td', { class: 'absent' }, shape(NOT_RUN), 'not run');
      return el('td', {}, ...own.map((run) => {
        const verdict = verdictOf(run);
        const repeat = own.length > 1 ? ` · repeat ${repeatOf(run)}` : '';
        const label = `${ticket}, ${model}${repeat}: ${verdict}, score ${scoreOf(run)}`;
        const button = el('button', { type: 'button', class: `cell v-${verdict}`, 'aria-label': label, title: label },
          shape(SHAPES[verdict]), el('span', {}, verdict), el('span', { class: 'num' }, String(scoreOf(run))));
        button.addEventListener('click', () => open(run, button, repeat));
        return button;
      }));
    })))));

  // Keeps a focused cell out from under the sticky header row and first column.
  const corner = byId('grid').querySelector('thead th');
  byId('grid').style.scrollPadding = `${corner.offsetHeight}px 0 0 ${corner.offsetWidth}px`;

  for (const node of document.querySelectorAll('[data-chip]')) node.replaceChildren(chip(node.getAttribute('data-chip')));
  detail.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
}

if (typeof document !== 'undefined') start(document);
