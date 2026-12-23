import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runResearchCli, parseResearchArguments } from '../../src/research-project/cli.mts';
import { listResearchRunIds } from '../../src/research-project/project.mts';

const template = fileURLToPath(
  new URL('../../fixtures/research-cli-live-public-model.json', import.meta.url)
);

export async function research(command, args, jsonIO) {
  const textReport = command === 'report' && args.at(-1) === '--text';
  const nativeArgs =
    command === 'runs'
      ? ['project', 'inspect', ...args]
      : command === 'init'
        ? ['project', 'init', ...args, ...(args.includes('--config') ? [] : ['--config', template])]
        : ['run', command, ...(textReport ? args.slice(0, -1) : args)];
  // A syntax refusal is decided by the existing parser, not by scraping an
  // exception or diagnostic from execution. Leave normal native errors alone.
  if (jsonIO || command === 'runs' || textReport) {
    let parsed;
    try {
      parsed = parseResearchArguments(nativeArgs);
    } catch (error) {
      if (jsonIO) return 2;
      throw error;
    }
    if (textReport) {
      if (parsed.options['eval-batch']) {
        if (jsonIO) return 2;
        throw Error('Use --text without --eval-batch.');
      }
      const text = await original(parsed.options.project, parsed.options.run).catch(() => {
        throw Error(
          'No verified original answer. Run fundlix report without --text to inspect this Run.'
        );
      });
      // JSON escapes control characters. A plain terminal view must not emit them.
      for (const character of text) {
        const code = character.codePointAt(0);
        if ((code < 32 && code !== 9 && code !== 10) || (code >= 127 && code <= 159))
          throw Error(
            'Original answer contains control characters. Run fundlix report without --text.'
          );
      }
      (jsonIO?.stdout ?? process.stdout).write(text.endsWith('\n') ? text : text + '\n');
      return 0;
    }
    if (command === 'runs') {
      const runIds = await listResearchRunIds({ projectDir: parsed.options.project });
      (jsonIO?.stdout ?? process.stdout).write(JSON.stringify({ runIds }) + '\n');
      return 0;
    }
    if (
      parsed.command === 'run ask' &&
      parsed.options['key-stdin'] &&
      parsed.options.question === '-'
    )
      return 2;
  }
  return runResearchCli(nativeArgs, jsonIO);
}

// Read through the same publication boundary and redaction as "run report".
// Reject modified text instead of scoring a redacted answer as the original.
export async function original(project, runId) {
  let json = '';
  const code = await runResearchCli(['run', 'report', '--project', project, '--run', runId], {
    stdout: {
      write(chunk) {
        json += chunk;
      }
    },
    stderr: { write() {} }
  });
  if (code) throw Error('Unable to read research Run. Check fundlix report.');
  const output = JSON.parse(json);
  const text = output.answer?.text;
  if (
    output.kind !== 'published-answer' ||
    output.status !== 'completed' ||
    output.publicationStatus !== 'published' ||
    output.runId !== runId ||
    typeof text !== 'string' ||
    !text.trim() ||
    createHash('sha256').update(text).digest('hex') !== output.answer.sha256
  )
    throw Error('No verified original answer for this Run.');
  return text;
}
