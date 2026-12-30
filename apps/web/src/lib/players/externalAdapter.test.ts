import { expect, it } from 'vitest';
import { externalPage } from './externalAdapter';

it('embeds only third-party HTTPS pages, with a separate link for HTTP', () => {
  const origin = 'https://watch.example.com';
  expect(externalPage('https://example.org/a', origin)?.canEmbed).toBe(true);
  expect(externalPage(origin + '/r/test', origin)?.canEmbed).toBe(false);
  expect(externalPage('http://example.org/a', origin)?.canEmbed).toBe(false);
  for (const raw of ['javascript:alert(1)', 'data:text/html,test', 'https://user:pass@example.org', '//example.org']) {
    expect(externalPage(raw, origin)).toBeNull();
  }
});
