#!/usr/bin/env node
import { version } from './version.mjs';
import { main } from '../../src/agent/command.mts';
import { runResearchCli } from '../../src/research-project/cli.mts';

import { research, original } from './research.mjs';
import { isObservationRunId, observe, report } from './observation.mjs';

class InvalidUsage extends Error {}

const demoGuide = `Try a synthetic example offline (no API key, database or model needed)
  fundlix demo --case career-break      # How long can this household pause work?
  fundlix demo --case retirement-pause  # What changes if it skips a year of saving?
  fundlix demo --case document-compare  # Compare two documents and save a local Run
  fundlix demo --list                   # List all example IDs as JSON

The two household examples print JSON only. For career-break, read maxMonths and
firstFailure.failed. For retirement-pause, compare steady, paused and extraGapCents.`;

const dataGuide = `Read one local observation; no model, API key or market-data request.
  fundlix data           Save the bundled synthetic observation
  fundlix data FILE      Read a local observation JSON file
  fundlix read RUN_ID    Reopen that saved result from the same directory

The synthetic example is not a live quote. Copy runId from the JSON output.
Data is optional. To run the example, install @fundlix/cli with --include=optional.`;

const [command, ...args] = process.argv.slice(2);
const jsonErrors =
  args.at(-1) === '--json' &&
  ['init', 'ask', 'runs', 'report', 'data', 'read', 'export', 'doctor'].includes(command);
if (command !== 'research' && args.at(-1) === '--json') args.pop();
try {
  switch (command) {
    case 'init':
    case 'ask':
    case 'runs':
    case 'report': {
      if (!jsonErrors) {
        process.exitCode = await research(command, args);
        break;
      }
      // The native CLI can emit Run status before returning a failure. Only
      // release its output after success, and never forward its failure text.
      const stdout = [];
      const stderr = [];
      const status = await research(command, args, {
        stdout: { write: (chunk) => stdout.push(chunk) },
        stderr: { write: (chunk) => stderr.push(chunk) }
      });
      if (status) {
        writeJsonError(status === 2);
      } else {
        for (const chunk of stdout) process.stdout.write(chunk);
        for (const chunk of stderr) process.stderr.write(chunk);
      }
      break;
    }
    case 'data':
      if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
        if (jsonErrors) throw new InvalidUsage();
        console.log(dataGuide);
        break;
      }
      if (args.length > 1) throw new InvalidUsage('Usage: fundlix data [FILE]');
      console.log(JSON.stringify(await observe(args[0])));
      break;
    case 'read':
      if (args.length !== 1) throw new InvalidUsage('Usage: fundlix read RUN_ID');
      if (jsonErrors && !isObservationRunId(args[0])) throw new InvalidUsage();
      console.log(JSON.stringify(await report(args[0])));
      break;
    case 'export':
      if (args.length !== 4 && !(args.length === 6 && args[4] === '--project' && args[5]))
        throw new InvalidUsage(
          'Usage: fundlix export RUN_ID CASE_ID CASE_VERSION RUBRIC_VERSION [--project DIR]'
        );
      const [runId, caseId, caseVersion, rubricVersion] = args;
      if (jsonErrors && args.length === 4 && !isObservationRunId(runId)) throw new InvalidUsage();
      // The fundlix-eval-answers@1 wire format has lexical requirements.
      // Eval still validates these identifiers against the selected casebook.
      if (
        !/^[a-z][a-z0-9-]{0,63}$/u.test(caseId) ||
        caseId.trim() !== caseId ||
        [caseVersion, rubricVersion].some(
          (value) => !/^[1-9][0-9]*$/u.test(value) || value.trim() !== value
        )
      )
        throw new InvalidUsage(
          'Use an Eval case ID (1–64 lowercase letters, digits or hyphens, starting with a letter) and positive integer version strings without leading zeros.'
        );
      const answer =
        args.length === 6 ? await original(args[5], runId) : (await report(runId)).answer;
      if (
        typeof answer !== 'string' ||
        !answer.trim() ||
        answer.length > 50_000 ||
        !answer.isWellFormed()
      )
        throw Error(
          'Saved answer cannot be exported to Eval as-is. Reopen the original with fundlix read or report.'
        );
      console.log(
        JSON.stringify({
          schema: 'fundlix-eval-answers@1',
          answers: [{ caseId, caseVersion, rubricVersion, status: 'completed', answer }]
        })
      );
      break;
    case 'demo': {
      if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
        console.log(demoGuide + '\n\nAdvanced agent options:');
        await main(['--help']);
        break;
      }
      // This is a product example, not a capability of the pure Agent CLI.
      const examples = new Map([
        [
          'career-break',
          async () => {
            if (args.includes('--output'))
              throw new Error(
                'career-break prints JSON only; redirect stdout to save the calculation.'
              );
            const { careerBreak } = await import('../../src/finance/planning/career-break.mts');
            const { readFile } = await import('node:fs/promises');
            const input = JSON.parse(
              await readFile(
                new URL('../../fixtures/wealth-life/career-break.json', import.meta.url),
                'utf8'
              )
            );
            const { status: limit, maxMonths, firstFailure, ...evidence } = careerBreak(input);
            return {
              status: 'completed',
              mode: 'synthetic-calculation',
              limit,
              maxMonths,
              firstFailure,
              ...evidence
            };
          }
        ],
        [
          'retirement-pause',
          async () => {
            if (args.includes('--output'))
              throw new Error(
                'retirement-pause prints JSON only; redirect stdout to save the calculation.'
              );
            const { projectRetirementGap } =
              await import('../../src/finance/planning/retirement-gap.mts');
            const { syntheticRetirementExample } =
              await import('../../src/finance/planning/retirement-example.mts');
            const { input, source } = syntheticRetirementExample(true);
            const steady = projectRetirementGap({ ...input, savingPause: undefined });
            const paused = projectRetirementGap(input);
            const summary = ({ paidSavingMonths, projectedPrincipalCents, gapCents }) => ({
              paidSavingMonths,
              projectedPrincipalCents,
              gapCents
            });
            return {
              status: 'completed',
              mode: 'synthetic-calculation',
              currency: paused.currency,
              unit: paused.unit,
              source,
              requiredPrincipalCents: paused.requiredPrincipalCents,
              steady: summary(steady),
              paused: summary(paused),
              monthlySavingCents: steady.contributionCents,
              missedMonths: paused.pausedMonths,
              extraGapCents: (BigInt(paused.gapCents) - BigInt(steady.gapCents)).toString(),
              assumptions: paused.assumptions
            };
          }
        ]
      ]);
      await main(args.length ? args : ['--case', 'document-compare'], examples);
      break;
    }
    case 'research':
      process.exitCode = await runResearchCli(args);
      break;
    case '-v':
    case '--version':
      console.log(version);
      break;
    case 'doctor':
      if (args.length) throw new InvalidUsage('Usage: fundlix doctor [--json]');
      console.log(JSON.stringify({ version, node: process.version, data: hasData() }));
      break;
    case undefined:
    case '-h':
    case '--help':
      console.log(`Fundlix CLI ${version}
  demo --list                          List example IDs as JSON
  demo [--case ID | --observe DIR]     Run or inspect an offline example
  doctor                               Check Node and Data availability
  data [FILE] | data --help           Save or learn to reopen a local observation
  read RUN_ID                          Reopen a saved local observation
  init --project DIR [--config FILE]   Create a research project
  ask --project DIR --run ID --question FILE|- --approve-provider --approve-data --approve-cost
  runs --project DIR                   List local research Run IDs
  report --project DIR --run ID [--text]  Read saved JSON or just the verified original answer
  export ID CASE_ID CASE_VERSION RUBRIC_VERSION [--project DIR]
  research --help                      Advanced commands and Eval batch handoff

${demoGuide}

Have a trusted text-layer PDF? Start locally with no key or model request.
https://github.com/hpoenixf/fundlix/blob/main/docs/research-cli-start.md#first-pdf
This prepares a Run, not an answer. The ask shortcut does not attach a PDF.

Ask can incur charges. Use ETF_OPENAI_API_KEY for the default project.
Use --key-stdin only with a question file. Research results are JSON by default.`);
      break;
    default:
      console.error('Unknown command. Run fundlix --help.');
      process.exitCode = 2;
  }
} catch (error) {
  if (jsonErrors) {
    writeJsonError(error instanceof InvalidUsage);
  } else {
    console.error(error.message);
    process.exitCode = 1;
  }
}

function writeJsonError(invalidUsage) {
  process.exitCode = invalidUsage ? 2 : 1;
  process.stderr.write(
    JSON.stringify({
      schema: 'fundlix-cli-error@1',
      kind: invalidUsage ? 'invalid_usage' : 'execution_failed',
      message: invalidUsage
        ? 'Invalid arguments. Run fundlix --help.'
        : 'Command failed. Check local inputs or the saved Run before retrying.'
    }) + '\n'
  );
}

function hasData() {
  try {
    import.meta.resolve('@fundlix/data');
    return true;
  } catch {
    return false;
  }
}
