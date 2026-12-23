import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

for (const [lang, prefix] of [
  ['English', ''],
  ['Chinese', 'zh-CN/']
]) {
  test(
    lang +
      ' home puts the no-install research path first and preserves optional developer learning',
    () => {
      const page = readFileSync(
        new URL('../docs-site/public/' + prefix + 'index.html', import.meta.url),
        'utf8'
      );
      const body = page.split('<main id="content">')[1].split('</main>')[0];
      const start = body.indexOf('<div class="hero">');
      const trial = body.indexOf('id="investing-questions"');
      const tools = body.indexOf('id="ecosystem"');
      const developers = body.indexOf('id="developer-tools"');
      const route = body.indexOf('id="builder-path"');
      assert.ok(
        start >= 0 && trial > start && tools > trial && developers > tools && route > developers
      );
      const hero = body.slice(start, trial);
      assert.match(hero, /href="#investing-questions"/);
      assert.match(hero, /class="proof-link" href="#builder-path"/);
      assert.doesNotMatch(
        body.slice(start, developers),
        /agent-harness-lab|agent-writing-studio|weread\.qq\.com/
      );

      const folds = [
        ...body.matchAll(
          /<details class="tool-disclosure"><summary>[^<]+<\/summary>([\s\S]*?)<\/details>/g
        )
      ];
      for (const id of ['builder-path', 'suite', 'devops']) {
        const matches = folds.filter(([, content]) => content.includes('id="' + id + '"'));
        assert.equal(matches.length, 1, id + ' must be inside its own closed developer disclosure');
        assert.ok(matches[0].index > developers);
      }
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
