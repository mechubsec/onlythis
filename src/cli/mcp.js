// `onlythis mcp`: serve the device over stdin and stdout. Nothing listens on a network.
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { createServer } from '../mcp.js';

const parseLine = (line) => {
  try {
    return { message: JSON.parse(line) };
  } catch {
    return { error: { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } } };
  }
};

/**
 * `onlythis mcp`: one JSON-RPC message per line, until stdin ends.
 * @param {string[]} argv
 * @param {{input?: NodeJS.ReadableStream, output?: NodeJS.WritableStream}} [streams] for tests
 * @returns {Promise<number>} exit code
 */
export async function main(argv, { input = process.stdin, output = process.stdout } = {}) {
  parseArgs({ args: argv });
  const handle = createServer();
  const lines = createInterface({ input });
  // A client that closed its end is gone; there is nobody left to tell.
  output.on('error', () => {
    lines.close();
    input.destroy();
  });
  for await (const line of lines) {
    if (!line.trim()) continue;
    const { message, error } = parseLine(line);
    const response = error ?? handle(message);
    if (response) output.write(`${JSON.stringify(response)}\n`);
  }
  return 0;
}
