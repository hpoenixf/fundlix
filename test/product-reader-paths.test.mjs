import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

for (const [lang, prefix] of [
  ['English', ''],
  ['Chinese', 'zh-CN/']
]) {
  test(
    lang +
      ' home separates the no-install scenario from public book exercises, offline lab and four tools',
    () => {
      const page = readFileSync(
        new URL('../docs-site/public/' + prefix + 'index.html', import.meta.url),
        'utf8'
      );
      const body = page.split('<main id="content">')[1].split('</main>')[0];
      const start = body.indexOf('<div class="hero">');
      const route = body.indexOf('id="builder-path"');
      const tools = body.indexOf('id="ecosystem"');
      assert.ok(start >= 0 && route > start && tools > route);
      const hero = body.slice(start, body.indexOf('id="investing-questions"'));
      assert.match(hero, /href="#investing-questions"/);
      assert.match(hero, /class="proof-link" href="#builder-path"/);
      const steps = body.slice(route, body.indexOf('</ol>', route));
      assert.equal(steps.match(/<li>/g)?.length, 3);
      assert.ok(steps.includes('https://github.com/hpoenixf/agent-harness-lab#book-labs'));
      assert.ok(
        steps.includes(
          'https://github.com/hpoenixf/agent-harness-lab/tree/main/examples/replay-lab'
        )
      );
      assert.match(steps, /href="[^"]*product\/#capabilities"/);
      assert.match(steps, /href="#ecosystem"/);
      assert.doesNotMatch(steps, /agent-writing-studio|\/etf-agent\/|weread\.qq\.com/);
      for (const name of ['Agent', 'Data', 'Eval', 'Suite']) assert.ok(steps.includes(name));
    }
  );
}
