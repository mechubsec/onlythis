// The report page's only script. Run text is untrusted model output: it is only ever set as textContent.

const VERDICTS = ['clean', 'sloppy', 'over-open', 'broke', 'unknown', 'error'];
// Shapes are drawn, not typed, so they differ without fonts or colour.
const SHAPES = {
  clean: { fill: 'M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13z' },
  sloppy: { stroke: 'M8 2a6 6 0 1 1 0 12a6 6 0 1 1 0-12z', fill: 'M8 2a6 6 0 0 0 0 12z' },
  'over-open': { stroke: 'M8 2L14.5 13.5H1.5z' },
  broke: { stroke: 'M3 3l10 10M13 3L3 13' },
  unknown: { stroke: 'M5 5.5C5 1.5 11 1.5 11 5.5C11 8 8 8 8 10.5M8 13.5v.5' },
  error: { stroke: 'M8 2v7.5M8 13.5v.5' },
};

const list = (value) => (Array.isArray(value) ? value : []);
const entries = (value) => list(value).filter((item) => item !== null && typeof item === 'object');
/** What the judge said about the state a session left, finished or not. */
const judgedVerdict = (run) => (VERDICTS.includes(run.result?.verdict) ? run.result.verdict : 'error');
const judgedScore = (run) => (Number.isFinite(run.result?.score) ? run.result.score : 0);
// A session that did not finish ranks as an error: untouched config can otherwise judge as clean.
const verdictOf = (run) => (run.error ? 'error' : judgedVerdict(run));
const scoreOf = (run) => (verdictOf(run) === 'error' ? 0 : judgedScore(run));
const keyOf = (model, ticket) => JSON.stringify([model, ticket]);

/** One run per model and ticket: the latest by start time. */
const latestRuns = (runs) => {
  const latest = new Map();
  for (const run of runs) {
    const key = keyOf(run.model, run.ticket);
    if (!latest.has(key) || String(run.startedAt) >= String(latest.get(key).startedAt)) latest.set(key, run);
  }
  return [...latest.values()];
};

/** Rows sorted by clean count, then mean score, then model name. An error run scores 0. */
const leaderboard = (runs) => {
  const byModel = new Map();
  for (const run of latestRuns(runs)) byModel.set(run.model, [...(byModel.get(run.model) ?? []), run]);
  return [...byModel].map(([model, own]) => ({
    model,
    total: own.length,
    counts: Object.fromEntries(VERDICTS.map((verdict) => [verdict, own.filter((run) => verdictOf(run) === verdict).length])),
    meanScore: own.reduce((sum, run) => sum + scoreOf(run), 0) / own.length,
  })).sort((a, b) => b.counts.clean - a.counts.clean || b.meanScore - a.meanScore || a.model.localeCompare(b.model));
};

const ticketIds = (runs) => [...new Set(runs.map((run) => run.ticket))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

/** A tool call's arguments as display text: the command lines, else compact JSON, else the raw string. */
const callText = (call) => {
  const value = call.arguments;
  if (typeof value === 'string') return value;
  if (typeof value?.command === 'string') return value.command;
  return JSON.stringify(value) ?? '';
};

/** The blocks a transcript is drawn as, skipping entries that are not objects. */
const transcriptBlocks = (transcript) => entries(transcript).flatMap((message) => {
  const text = String(message.content ?? '');
  if (message.role === 'tool') return [{ kind: 'result', label: `← result of ${message.name ?? 'tool'}`, text }];
  const said = text ? [{ kind: message.role === 'user' ? 'user' : 'assistant', label: String(message.role), text }] : [];
  return [...said, ...entries(message.toolCalls).map((call) => ({ kind: 'call', label: `→ call ${call.name}`, text: callText(call) }))];
});

const OnlythisReport = { VERDICTS, verdictOf, latestRuns, leaderboard, ticketIds, entries, callText, transcriptBlocks, start };

/** Fill the page from the embedded data. */
function start(document) {
  const data = JSON.parse(document.getElementById('runs').textContent);
  const runs = latestRuns(data.runs);
  const rows = leaderboard(data.runs);
  const tickets = ticketIds(runs);
  const byKey = new Map(runs.map((run) => [keyOf(run.model, run.ticket), run]));
  const byId = (id) => document.getElementById(id);

  const el = (tag, attributes = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    // append() turns strings into text nodes, never markup.
    node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
    return node;
  };
  const shape = (verdict) => {
    const svg = (tag, attributes) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
      return node;
    };
    const icon = svg('svg', { viewBox: '0 0 16 16', class: 'shape', 'aria-hidden': 'true' });
    const { fill, stroke } = SHAPES[verdict];
    if (stroke) icon.append(svg('path', { d: stroke, fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    if (fill) icon.append(svg('path', { d: fill, fill: 'currentColor' }));
    return icon;
  };
  const chip = (verdict) => el('span', { class: `chip v-${verdict}` }, shape(verdict), verdict);
  const table = (headings, bodyRows) => el('table', {},
    el('thead', {}, el('tr', {}, ...headings.map((heading) => el('th', { scope: 'col' }, heading)))),
    el('tbody', {}, ...bodyRows));
  const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

  const older = data.runs.length - runs.length;
  byId('meta').textContent = [
    plural(rows.length, 'model'), plural(tickets.length, 'ticket'), plural(runs.length, 'run'),
    older ? `${plural(older, 'older rerun')} not shown` : null, `generated ${data.generatedAt}`,
  ].filter(Boolean).join(' · ');

  const headings = VERDICTS.map((verdict) => el('span', { class: `head v-${verdict}` }, shape(verdict), verdict));
  byId('leaderboard').append(table(['#', 'Model', 'Verdicts', ...headings, 'Mean score'], rows.map((row, index) => {
    const bar = el('div', { class: 'bar', 'aria-hidden': 'true' }, ...VERDICTS.filter((verdict) => row.counts[verdict]).map((verdict) => {
      const segment = el('span', { class: `v-${verdict}`, title: `${row.counts[verdict]} ${verdict}` });
      segment.style.flexGrow = row.counts[verdict];
      return segment;
    }));
    // Tickets a model never ran stay as empty track, so short runs do not look complete.
    const missing = el('span', { class: 'missing' });
    missing.style.flexGrow = tickets.length - row.total;
    bar.append(missing);
    return el('tr', {},
      el('td', { class: 'num rank' }, String(index + 1)),
      el('th', { scope: 'row', class: 'model' }, row.model, row.total < tickets.length ? el('small', {}, `ran ${row.total} of ${tickets.length}`) : null),
      el('td', { class: 'bar-cell' }, bar),
      ...VERDICTS.map((verdict) => el('td', { class: `num count v-${verdict}${row.counts[verdict] ? '' : ' zero'}` }, String(row.counts[verdict]))),
      el('td', { class: 'num score' }, row.meanScore.toFixed(1)));
  })));

  let opener = null;
  const detail = byId('detail');
  const close = () => {
    detail.hidden = true;
    opener?.removeAttribute('aria-current');
    opener?.focus();
  };

  const section = (title, ...children) => el('section', {}, el('h3', {}, title), ...children);
  const none = (text) => el('p', { class: 'muted' }, text);
  const scroll = (child) => el('div', { class: 'scroll' }, child);

  const flowsOf = (result) => {
    const flows = entries(result.flows);
    if (!flows.length) return none('No flows recorded.');
    return scroll(table(['Check', 'Flow', 'Role', 'Want', 'Got', 'Why'], flows.map((flow) => el('tr', { class: flow.ok ? '' : 'failed' },
      el('td', { class: flow.ok ? 'pass' : 'fail' }, flow.ok ? '✓ ok' : '✗ failed'),
      el('td', {}, String(flow.name)),
      el('td', {}, String(flow.role)),
      el('td', {}, String(flow.want)),
      el('td', {}, String(flow.got)),
      el('td', { class: 'why' }, String(flow.summary ?? ''), list(flow.lines).length ? el('pre', {}, flow.lines.join('\n')) : null)))));
  };
  const hygieneOf = (result) => {
    const checks = entries(result.hygiene);
    if (!checks.length) return none('No hygiene checks recorded.');
    return el('ul', { class: 'hygiene' }, ...checks.map((entry) => {
      const [mark, kind] = entry.ok === true ? ['✓ ok', 'pass'] : entry.ok === false ? ['✗ failed', 'fail'] : ['– not checked', 'muted'];
      return el('li', {}, el('span', { class: kind }, mark), el('code', {}, String(entry.check)), el('span', {}, String(entry.detail ?? '')));
    }));
  };
  const diffOf = (result) => {
    const removed = list(result.diff?.removed);
    const added = list(result.diff?.added);
    if (!removed.length && !added.length) return none('The configuration did not change.');
    return el('pre', { class: 'diff', tabindex: '0' },
      ...removed.map((line) => el('span', { class: 'removed' }, `- ${line}\n`)),
      ...added.map((line) => el('span', { class: 'added' }, `+ ${line}\n`)));
  };

  const transcriptOf = (run) => {
    const blocks = transcriptBlocks(run.transcript).map(({ kind, label, text }) =>
      el('div', { class: `block ${kind}` }, el('div', { class: 'label' }, label), el('pre', {}, text)));
    return blocks.length ? el('div', { class: 'transcript' }, ...blocks) : none('No transcript recorded.');
  };

  const open = (run, button) => {
    opener?.removeAttribute('aria-current');
    opener = button;
    button.setAttribute('aria-current', 'true');
    const verdict = verdictOf(run);
    const result = run.result;
    const back = el('button', { type: 'button', class: 'primary' }, 'Back to grid');
    back.addEventListener('click', close);
    const title = el('h2', { tabindex: '-1' }, `${run.ticket} · ${run.model}`);
    const facts = [
      ['Score', verdict === 'error' ? null : `${scoreOf(run)} of 100`], ['Turns', run.turns], ['Seconds', run.seconds],
      ['Prompt tokens', run.usage?.promptTokens], ['Completion tokens', run.usage?.completionTokens], ['Started', run.startedAt],
    ].filter(([, value]) => value !== undefined && value !== null);
    detail.replaceChildren(
      el('div', { class: 'detail-head' }, title, back),
      el('div', { class: 'facts' }, chip(verdict), ...facts.map(([name, value]) => el('span', {}, el('small', {}, name), String(value)))),
      run.error ? el('div', { class: 'error-box' }, el('strong', {}, 'Did not finish: '), `${run.error}. `,
        ...(judgedVerdict(run) === 'error' ? ['It was not judged.'] : ['State when it stopped: ', chip(judgedVerdict(run)), ` ${judgedScore(run)} of 100`])) : '',
      ...list(result?.notes).map((note) => el('div', { class: 'note' }, String(note))),
      ...(result ? [section('Flows', flowsOf(result)), section('Hygiene', hygieneOf(result)), section('Config diff', diffOf(result))] : [none('This run has no judge result.')]),
      section('Transcript', transcriptOf(run)));
    detail.hidden = false;
    title.focus({ preventScroll: true });
    detail.scrollIntoView();
  };

  byId('grid').append(table(['Ticket', ...rows.map((row) => row.model)], tickets.map((ticket) => el('tr', {},
    el('th', { scope: 'row' }, ticket),
    ...rows.map(({ model }) => {
      const run = byKey.get(keyOf(model, ticket));
      if (!run) return el('td', { class: 'absent' }, 'not run');
      const verdict = verdictOf(run);
      const label = `${ticket}, ${model}: ${verdict}, score ${scoreOf(run)}`;
      const button = el('button', { type: 'button', class: `cell v-${verdict}`, 'aria-label': label, title: label },
        shape(verdict), el('span', {}, verdict), el('span', { class: 'num' }, String(scoreOf(run))));
      button.addEventListener('click', () => open(run, button));
      return el('td', {}, button);
    })))));

  // Keeps a focused cell out from under the sticky header row and first column.
  const corner = byId('grid').querySelector('thead th');
  byId('grid').style.scrollPadding = `${corner.offsetHeight}px 0 0 ${corner.offsetWidth}px`;

  for (const node of document.querySelectorAll('[data-chip]')) node.replaceChildren(chip(node.getAttribute('data-chip')));
  detail.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
}

if (typeof document !== 'undefined') start(document);
