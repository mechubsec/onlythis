#!/usr/bin/env node

const USAGE = `usage: onlythis <command> [options]

  list                              the tickets
  show <ticket>                     the ticket and its base config
  play <ticket>                     work a ticket on the simulated device
  judge <ticket> --config FILE      judge a config file as the final state
  selftest                          check the ticket pack
  run --endpoint URL --model NAME   run tickets against a model
      [--tickets a,b] [--api-key-env VAR] [--max-turns N] [--timeout SECONDS] [--repeat N] [--out DIR]
  report [DIR] [-o FILE]            build the report page from run files
  rejudge [DIR]                     judge stored runs again with the current tickets
  mcp                               serve the device to an MCP client on stdin and stdout`;
const COMMANDS = ['list', 'show', 'play', 'judge', 'selftest', 'run', 'report', 'rejudge', 'mcp'];

/** Route to src/cli/<command>.js and return the exit code. */
async function dispatch([command, ...argv]) {
  if (command === undefined || command === 'help') {
    console.log(USAGE);
    return 0;
  }
  // The name becomes a file path, so only known names get that far.
  if (!COMMANDS.includes(command)) {
    console.error(`onlythis: unknown command '${command}'\n\n${USAGE}`);
    return 2;
  }
  const { main } = await import(new URL(`../src/cli/${command}.js`, import.meta.url));
  try {
    return await main(argv);
  } catch (error) {
    if (!error.code?.startsWith('ERR_PARSE_ARGS')) throw error;
    console.error(`onlythis: ${error.message}`);
    return 2;
  }
}

process.exitCode = await dispatch(process.argv.slice(2));
