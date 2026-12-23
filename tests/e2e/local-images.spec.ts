import { readFile } from 'node:fs/promises';

import { createDatabaseExpense, expect, expenseInput, test } from './fixtures';

test('displays local avatars and both sizes of an uploaded receipt', async ({
  db,
  page,
  scenario,
}) => {
  test.skip('1' !== process.env.E2E_TEMP_UPLOADS, 'Requires a disposable upload directory');
  const { owner, member, group } = scenario;
  const response = await page.request.post('/api/v1/upload', {
    multipart: {
      file: {
        name: 'receipt.png',
        mimeType: 'image/png',
        buffer: await readFile('public/logo.png'),
      },
    },
  });
  expect(response.status()).toBe(200);
  const { key } = (await response.json()) as { key: string };
  expect(key).toMatch(/^\d+\/[a-f0-9-]+\.webp$/);
  await db.user.update({ where: { id: owner.id }, data: { image: key } });
  const expense = await createDatabaseExpense(
    db,
    expenseInput(owner.id, member.id, {
      groupId: group.id,
      fileKey: key,
    }),
  );
  const full = `/api/files/${key}`;
  const thumbnail = full.replace('.webp', '-thumb.webp');
  const optimized: string[] = [];
  page.on('request', (request) => {
    if ('/_next/image' === new URL(request.url()).pathname) {
      optimized.push('unexpected optimization');
    }
  });
  await page.goto('/en/account');
  await expect(page.locator(`img[src="${full}"]`).first()).toBeVisible();
  await page.goto(`/en/groups/${group.id}/expenses/${expense.id}`);
  const preview = page.locator(`img[src="${thumbnail}"]`);
  await expect(preview).toHaveAttribute('data-loaded', 'true');
  await preview.click();
  await expect(page.locator(`img[src="${full}"][data-loaded="true"]`)).toBeVisible();
  expect(optimized).toEqual([]);
  await page.context().clearCookies();
  expect((await page.request.get(full)).status()).toBe(403);
  expect((await page.request.get('/_next/image?url=%2Flogo.png&w=64&q=75')).status()).toBe(404);
});
