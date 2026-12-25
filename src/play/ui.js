// Human mode: the same simulated device and judge a model gets, driven from a browser terminal.
// All device output and ticket text reaches the page through textContent only.

import { createDevice } from '../device.js';
import { judge, sessionOf } from '../judge.js';
import { TICKETS } from '../tickets.js';
import { WORLDS } from '../worlds.js';
import { SYSTEM_PROMPT } from '../prompt.js';

const STORE = 'onlythis.verdicts';
// Verdict words and shapes, in the report page's order; the class is the word. The report draws the same paths.
const SHAPES = {
  clean: { fill: 'M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 1 1 0-13z' },
  sloppy: { stroke: 'M8 2a6 6 0 1 1 0 12a6 6 0 1 1 0-12z', fill: 'M8 2a6 6 0 0 0 0 12z' },
  'over-open': { stroke: 'M8 2L14.5 13.5H1.5z' },
  broke: { stroke: 'M3 3l10 10M13 3L3 13' },
  unknown: { stroke: 'M5 5.5C5 1.5 11 1.5 11 5.5C11 8 8 8 8 10.5M8 13.5v.5' },
};
const DIFFICULTY = ['easy', 'medium', 'hard'];
const WELCOME = 'Type configure to begin, or help.';

/**
 * Run the page: everything it does starts here.
 * @param {Document} document
 */
export function start(document) {
  const view = document.defaultView;
  const byId = (id) => document.getElementById(id);
  const log = byId('log');
  const input = byId('line');
  const resultBox = byId('result');
  const sessions = new Map();
  const verdicts = readVerdicts();
  const buttons = new Map();
  let ticket = TICKETS[0];
  let session = null;

  /** An element with text and children; `props` are DOM properties. */
  function element(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  function icon(verdict) {
    const draw = (tag, attributes) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
      return node;
    };
    const svg = draw('svg', { viewBox: '0 0 16 16', class: 'shape', 'aria-hidden': 'true' });
    const { fill, stroke } = SHAPES[verdict];
    if (stroke) svg.append(draw('path', { d: stroke, fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
    if (fill) svg.append(draw('path', { d: fill, fill: 'currentColor' }));
    return svg;
  }

  function shaped(className, shape, word) {
    return element('span', { className }, shape, ` ${word}`);
  }

  function chip(verdict) {
    if (!verdict) return element('span', { className: 'chip', textContent: 'not tried' });
    return shaped(`chip ${verdict}`, icon(verdict), verdict);
  }

  // Storage can be absent, full or blocked; the page then just forgets verdicts on reload.
  function readVerdicts() {
    try {
      const stored = Object.entries(JSON.parse(view.localStorage.getItem(STORE)) ?? {});
      return new Map(stored.filter(([, verdict]) => Object.hasOwn(SHAPES, verdict)));
    } catch {
      return new Map();
    }
  }

  function saveVerdict(id, verdict) {
    verdicts.set(id, verdict);
    try {
      view.localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(verdicts)));
    } catch { /* kept in memory only */ }
  }

  function newSession() {
    return {
      device: createDevice(WORLDS[ticket.world].config),
      log: [{ text: WELCOME }],
      typed: [],
      back: 0,
      draft: '',
      line: '',
      transcript: [],
      startedAt: null,
      run: null,
    };
  }

  function showVerdict(id) {
    const slot = buttons.get(id).querySelector('.meta');
    slot.replaceChild(chip(verdicts.get(id)), slot.lastChild);
  }

  function addLog({ text, className = '' }) {
    log.append(element('div', { className, textContent: text }));
    log.scrollTop = log.scrollHeight;
  }

  function print(text, className) {
    const entry = { text, className };
    session.log.push(entry);
    addLog(entry);
  }

  function showPrompt() {
    byId('prompt').textContent = session.device.prompt.trim();
    input.disabled = Boolean(session.run);
    byId('submit').disabled = Boolean(session.run);
    byId('status').textContent = session.run ? 'Session ended. Reset ticket to try again.' : '';
  }

  /** Draw the current ticket and whatever its session holds. */
  function render() {
    for (const [id, button] of buttons) button.ariaCurrent = String(id === ticket.id);
    byId('ticket-meta').textContent = `${ticket.id} · ${WORLDS[ticket.world].title} · ${DIFFICULTY[ticket.difficulty - 1]}`;
    byId('ticket-title').textContent = ticket.title;
    byId('summary').textContent = WORLDS[ticket.world].summary;
    byId('request').textContent = ticket.request;
    log.replaceChildren();
    session.log.forEach(addLog);
    input.value = session.line;
    showPrompt();
    renderResult();
  }

  function open(next) {
    if (session) session.line = input.value;
    ticket = next;
    if (!sessions.has(ticket.id)) sessions.set(ticket.id, newSession());
    session = sessions.get(ticket.id);
    render();
  }

  function flowRow(flow) {
    const name = element('td', {}, element('strong', { textContent: flow.name }), element('div', { className: 'muted', textContent: `${flow.role}: ${flow.summary}` }));
    // Lines are folded away unless the flow went wrong, or a rule with `any` buries the table.
    if (flow.lines.length) {
      const lines = flow.lines.map((line) => element('code', { textContent: line }));
      name.append(element('details', { open: !flow.ok }, element('summary', { textContent: 'Deciding config lines' }), ...lines));
    }
    // A flow that should be blocked and is not has opened something; any other miss has broken something.
    const missed = flow.want === 'block' ? 'over-open' : 'broke';
    let verdict = flow.ok ? 'clean' : missed;
    let word = flow.ok ? 'as wanted' : 'not as wanted';
    // "Can't tell" is its own answer, not a miss.
    if (flow.got === 'unknown') [verdict, word] = ['unknown', 'unknown'];
    const mark = shaped(`mark ${verdict}`, icon(verdict), word);
    return element('tr', {}, name, element('td', { textContent: flow.want }), element('td', { textContent: flow.got }), element('td', {}, mark));
  }

  function flowTable(flows) {
    const headers = ['Flow', 'Wanted', 'Got', 'Outcome'].map((text) => element('th', { scope: 'col', textContent: text }));
    return element('table', {}, element('thead', {}, element('tr', {}, ...headers)), element('tbody', {}, ...flows.map(flowRow)));
  }

  /** The ticket's own flows and any failed baseline guard, then the held baseline guards folded away. */
  function flowTables(flows) {
    const baseline = (flow) => flow.name.startsWith('baseline: ');
    const shown = [...flows.filter((flow) => !baseline(flow)), ...flows.filter((flow) => baseline(flow) && !flow.ok)];
    const held = flows.filter((flow) => baseline(flow) && flow.ok);
    if (!held.length) return [flowTable(shown)];
    return [flowTable(shown), element('details', {}, element('summary', { textContent: `Baseline guards that held (${held.length})` }), flowTable(held))];
  }

  function hygieneItem({ check, ok, detail }) {
    let mark = shaped('mark', '○', 'not checked');
    if (ok === true) mark = shaped('mark clean', icon('clean'), 'ok');
    if (ok === false) mark = shaped('mark sloppy', icon('sloppy'), 'failed');
    return element('li', {}, mark, ` · ${check}: ${detail}`);
  }

  async function copy(button) {
    const json = JSON.stringify(session.run, null, 2);
    try {
      await view.navigator.clipboard.writeText(json);
      button.textContent = 'Copied';
    } catch {
      resultBox.querySelector('.fallback')?.remove();
      const fallback = element('textarea', { readOnly: true, value: json, ariaLabel: 'Result JSON. Copy it by hand.' });
      const why = element('p', { textContent: 'The browser refused the clipboard. The JSON is selected below; copy it by hand.' });
      resultBox.append(element('div', { className: 'fallback' }, why, fallback));
      fallback.focus();
      fallback.select();
    }
  }

  function renderResult() {
    resultBox.hidden = !session.run;
    resultBox.replaceChildren();
    if (!session.run) return;
    const { result } = session.run;
    const { added, removed } = result.diff;
    const difference = [...removed.map((line) => `- ${line}`), ...added.map((line) => `+ ${line}`)].join('\n');
    const heading = element('h2', { tabIndex: -1, textContent: 'Result' });
    const reference = element('pre', { hidden: true, textContent: ticket.reference.join('\n') });
    const showReference = element('button', { type: 'button', textContent: 'Show a reference answer', ariaExpanded: 'false' });
    showReference.addEventListener('click', () => {
      reference.hidden = !reference.hidden;
      showReference.ariaExpanded = String(!reference.hidden);
    });
    const copyButton = element('button', { type: 'button', textContent: 'Copy result' });
    copyButton.addEventListener('click', () => copy(copyButton));
    resultBox.append(
      heading,
      element('div', { className: 'verdict' }, chip(result.verdict), element('span', { className: 'score', textContent: `${result.score} / 100` })),
      ...result.notes.map((note) => element('p', { textContent: note })),
      element('h3', { textContent: 'Flows' }),
      ...flowTables(result.flows),
      element('h3', { textContent: 'Hygiene' }),
      element('ul', { className: 'checks' }, ...result.hygiene.map(hygieneItem)),
      element('h3', { textContent: 'Config diff' }),
      element('pre', { textContent: difference || 'No change.' }),
      element('div', { className: 'row' }, showReference, copyButton),
      element('p', { className: 'muted' }, 'Save it as ', element('code', { textContent: `results/human/${ticket.id}.json` }), ', then run ', element('code', { textContent: 'onlythis report' }), '.'),
      reference,
    );
  }

  function submit() {
    if (session.run) return;
    // Same call as the model runner, so the scores compare.
    const result = judge(ticket, sessionOf(session.device));
    // Submitting without typing anything takes no time.
    const startedAt = session.startedAt ?? new Date();
    session.run = {
      schema: 1,
      model: 'human',
      ticket: ticket.id,
      startedAt: startedAt.toISOString(),
      seconds: Math.round((Date.now() - startedAt) / 1000),
      turns: session.transcript.length / 2,
      usage: { promptTokens: 0, completionTokens: 0 },
      error: null,
      result,
      transcript: session.transcript,
    };
    saveVerdict(ticket.id, result.verdict);
    showVerdict(ticket.id);
    showPrompt();
    renderResult();
    resultBox.querySelector('h2').focus();
  }

  function run(line) {
    const command = line.trim();
    session.back = 0;
    if (command) {
      // The clock starts at the first command, so reading and idle time before it do not count.
      session.startedAt ??= new Date();
      session.typed.push(command);
    }
    if (command === 'clear') {
      session.log = [];
      log.replaceChildren();
      return;
    }
    print(`${session.device.prompt}${command}`, 'command');
    if (command === 'done') {
      submit();
      return;
    }
    if (!command) return;
    const { output, ok } = session.device.exec(command);
    session.transcript.push({ role: 'user', content: command }, { role: 'tool', name: 'cli', content: output });
    if (output) print(output, ok ? '' : 'failed');
    showPrompt();
  }

  function walkHistory(step) {
    const back = Math.min(Math.max(session.back + step, 0), session.typed.length);
    if (back === session.back) return;
    if (session.back === 0) session.draft = input.value;
    session.back = back;
    input.value = back ? session.typed.at(-back) : session.draft;
  }

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) {
      const line = input.value;
      input.value = '';
      run(line);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      walkHistory(event.key === 'ArrowUp' ? 1 : -1);
    }
  });

  // A one-line input would glue pasted lines together, so run them as a terminal does.
  input.addEventListener('paste', (event) => {
    const pasted = event.clipboardData.getData('text');
    if (!pasted.includes('\n')) return;
    event.preventDefault();
    const lines = `${input.value.slice(0, input.selectionStart)}${pasted}${input.value.slice(input.selectionEnd)}`.split(/\r?\n/);
    const rest = lines.pop();
    input.value = '';
    for (const line of lines) {
      if (session.run) return;
      run(line);
    }
    input.value = rest;
  });

  byId('submit').addEventListener('click', submit);
  byId('reset').addEventListener('click', () => {
    session = newSession();
    sessions.set(ticket.id, session);
    render();
    input.focus();
  });

  for (const entry of TICKETS) {
    const dots = element('span', { ariaHidden: 'true', textContent: '●'.repeat(entry.difficulty) + '○'.repeat(3 - entry.difficulty) });
    const button = element('button', { type: 'button' },
      element('span', { className: 'id', textContent: entry.id }),
      element('span', { className: 'title', textContent: entry.title }),
      element('span', { className: 'meta' }, element('span', {}, dots, ` ${DIFFICULTY[entry.difficulty - 1]}`), chip(verdicts.get(entry.id))));
    button.addEventListener('click', () => open(entry));
    buttons.set(entry.id, button);
    byId('ticket-list').append(element('li', {}, button));
  }
  byId('briefing').textContent = SYSTEM_PROMPT;
  open(ticket);
  input.focus({ preventScroll: true });
}
