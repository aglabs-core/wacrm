// Browser check of the Agenda booking flow and Google panel on the test CRM.
import { chromium } from '@playwright/test';

const base = 'https://wacrm-teste.jwjtxw.easypanel.host';
const token = process.env.TOKEN;
const out = process.env.OUT ?? '/tmp/gcal-shots';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const browser = await chromium.launch();
const context = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
try {
  await page.goto(`${base}/auth/callback?token_hash=${encodeURIComponent(token)}&type=magiclink&next=/agenda`);
  await page.waitForURL((u) => u.pathname === '/agenda', { timeout: 45_000 });
  await page.getByRole('button', { name: 'Novo agendamento' }).waitFor({ timeout: 30_000 });
  log('agenda loaded');
  // Clean leftovers from earlier runs (fictitious test bookings only).
  for (let i = 0; i < 10; i += 1) {
    const left = page.getByRole('button', { name: /teste fictício/ });
    if (!(await left.count())) break;
    await left.first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Excluir', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Excluir', exact: true }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached', timeout: 20_000 });
    await page.waitForTimeout(1500);
  }
  log('clean');

  // Create
  await page.getByRole('button', { name: 'Novo agendamento' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Serviço ou título').fill('Avaliação (teste fictício)');
  const date = await sheet.getByLabel('Data').inputValue();
  await sheet.getByLabel('Início').fill('14:00');
  await sheet.getByLabel('Observações').fill('Cliente fictício para validar a Agenda.');
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${out}/1-novo-agendamento.png` });
  await sheet.getByRole('button', { name: 'Agendar' }).click();
  await page.getByText('Agendamento criado.').waitFor({ timeout: 20_000 });
  const card = page.getByRole('button', { name: /14:00–14:30/ });
  await card.waitFor({ timeout: 20_000 });
  log('created on', date);
  await page.waitForTimeout(800);
  await page.screenshot({ path: `${out}/2-semana-com-agendamento.png` });

  // Overlap is refused
  await page.getByRole('button', { name: 'Novo agendamento' }).click();
  await sheet.getByLabel('Serviço ou título').fill('Sobreposto');
  await sheet.getByLabel('Data').fill(date);
  await sheet.getByLabel('Início').fill('14:15');
  await sheet.getByRole('button', { name: 'Agendar' }).click();
  await sheet.getByText('Já existe um agendamento nesse horário.').waitFor({ timeout: 15_000 });
  log('overlap refused');
  await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();

  // Reschedule
  await card.click();
  await sheet.getByLabel('Início').fill('15:30');
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${out}/3-remarcar.png` });
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await page.getByText('Agendamento atualizado.').waitFor({ timeout: 20_000 });
  await page.getByRole('button', { name: /15:30–16:00/ }).waitFor({ timeout: 20_000 });
  log('rescheduled');

  // Google panel
  await page.getByRole('button', { name: /Google Agenda/ }).first().click();
  const connect = page.locator('a[href*="/api/aglabs/agenda/google/connect"]');
  await connect.waitFor({ timeout: 20_000 });
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${out}/4-google-agenda.png` });
  const href = await connect.getAttribute('href');
  const response = await page.request.get(base + href, { maxRedirects: 0 });
  const location = new URL(response.headers()['location']);
  log('connect redirect', response.status(), location.host, location.searchParams.get('redirect_uri'),
    location.searchParams.get('scope'), location.searchParams.get('access_type'));
  await page.keyboard.press('Escape');

  // Mobile
  const mobile = await browser.newContext({ locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: await context.storageState() });
  const m = await mobile.newPage();
  await m.goto(`${base}/agenda`);
  await m.getByRole('button', { name: /15:30–16:00/ }).waitFor({ timeout: 30_000 });
  await m.getByRole('button', { name: /15:30–16:00/ }).scrollIntoViewIfNeeded();
  await m.screenshot({ path: `${out}/5-celular-semana.png` });
  await m.getByRole('button', { name: /15:30–16:00/ }).click();
  await m.getByRole('dialog').getByLabel('Início').waitFor();
  await m.waitForTimeout(900);
  await m.screenshot({ path: `${out}/6-celular-agendamento.png` });
  // Cancel from the phone
  await m.getByRole('dialog').getByRole('button', { name: 'Excluir', exact: true }).click();
  await m.getByRole('dialog').getByRole('button', { name: 'Excluir', exact: true }).click();
  await m.getByText('Agendamento cancelado.').waitFor({ timeout: 20_000 });
  log('cancelled');
  await mobile.close();
  log('page errors', errors.length, errors.slice(0, 3));
} catch (e) {
  await page.screenshot({ path: `${out}/error.png` }).catch(() => {});
  console.error('FAILED', e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
