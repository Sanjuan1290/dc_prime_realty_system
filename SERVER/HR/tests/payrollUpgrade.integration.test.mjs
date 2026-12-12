import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import mysql from 'mysql2/promise';
import bcrypt from 'bcrypt';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { ruleFixtures } from './payrollUpgradeFixtures.mjs';
import { readSignedFinanceCsv } from '../services/financeTransferCsv.js';

const port = Number(process.env.HR_QA_MYSQL_PORT || 0);
const suite = port === 33376 ? test : test.skip;

async function verifyBrowser(cookie, png, { draftOnly = false } = {}) {
  const executablePath = process.env.HR_QA_CHROME;
  if (!executablePath) return;
  const { chromium } = await import('../../../tools/qa/node_modules/playwright-core/index.mjs');
  const base = 'http://127.0.0.1:33378';
  const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '33378', '--strictPort'], {
    cwd: new URL('../../../CLIENT/HR/', import.meta.url), windowsHide: true, stdio: 'ignore',
    env: { ...process.env, VITE_HR_API_URL: '/api/v1', VITE_HR_PROXY_TARGET: 'http://127.0.0.1:33377', VITE_HR_READ_ONLY: 'false' },
  });
  let browser;
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await fetch(base).catch(() => null))?.ok) break;
      if (vite.exitCode !== null || attempt === 99) assert.fail('Isolated HR frontend did not start.');
      await sleep(100);
    }
    browser = await chromium.launch({ executablePath, headless: true });
    const context = await browser.newContext({ viewport: { width: 1536, height: 1100 } });
    const [name, value] = cookie.split('=');
    await context.addCookies([{ name, value, url: base + '/api/v1' }]);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const openSecondCutoff = async () => {
      await page.goto(base + '/payroll');
      await page.getByLabel('Month', { exact: true }).fill('2025-10');
      await page.getByRole('combobox', { name: /Payroll Period/ }).selectOption('second_half');
      await page.getByRole('button', { name: 'View Salary', exact: true }).click();
    };
    if (draftOnly) {
      await openSecondCutoff();
      await page.getByText('Payroll Adjustments', { exact: true }).click();
      const amount = page.getByLabel('Amount (PHP)', { exact: true });
      await amount.pressSequentially('fdse');
      assert.equal(await amount.inputValue(), '');
      await amount.pressSequentially('150.253');
      assert.equal(await amount.inputValue(), '150.25');
      return;
    }
    const screenshots = process.env.HR_QA_PAYROLL_SETTINGS_SCREENSHOTS_DIR;
    if (screenshots) {
      await mkdir(screenshots, { recursive: true });
      await page.goto(base + '/payroll');
      await page.getByRole('button', { name: 'Payroll Settings', exact: true }).click();
      const settings = page.getByRole('dialog', { name: 'Payroll Settings' });
      const section = settings.getByRole('combobox', { name: 'Settings Section' });
      const template = settings.getByRole('combobox', { name: 'Load a reference template' });
      await template.selectOption('0');
      assert.equal(await settings.getByLabel('First Payday, Same Month').inputValue(), '22');
      assert.equal(await settings.getByLabel('Second Payday, Following Month').inputValue(), '7');
      await page.screenshot({ path: join(screenshots, '01-payroll-calendar.png') });
      await section.selectOption('benefit');
      const original = settings.getByRole('listitem').filter({ hasText: 'Rice Subsidy' });
      await original.getByRole('button', { name: 'Edit as New Version' }).click();
      await settings.getByRole('heading', { name: /New Version for Benefit #/ }).waitFor();
      await settings.getByRole('textbox', { name: 'Benefit Name', exact: true }).fill('Rice Subsidy — Proposed Revision');
      assert.equal(await settings.getByRole('spinbutton', { name: 'Tax-Exempt Limit', exact: true }).inputValue(), '2500');
      await page.screenshot({ path: join(screenshots, '02-benefit-version.png') });
      await settings.getByRole('button', { name: 'Rule Approval and History', exact: true }).click();
      await settings.getByRole('heading', { name: 'Approval and Version History', exact: true }).waitFor();
      assert.equal(await settings.getByRole('listitem').filter({ hasText: 'Updated Rice Allowance' }).count(), 1);
      await page.screenshot({ path: join(screenshots, '03-benefit-approval-history.png') });
      await settings.getByRole('button', { name: 'Employee Assignments', exact: true }).click();
      await settings.getByRole('heading', { name: 'Assignment History', exact: true }).waitFor();
      await settings.getByText('Synthetic employment policy approval', { exact: false }).waitFor();
      await page.screenshot({ path: join(screenshots, '04-employee-policy-assignments.png') });
      await settings.getByRole('button', { name: 'Policy Settings', exact: true }).click();
      await section.selectOption('sss');
      await template.selectOption('0');
      await settings.getByRole('heading', { name: 'SSS Brackets (61 rows)', exact: true }).waitFor();
      await page.screenshot({ path: join(screenshots, '05-sss-contribution-table.png') });
      await settings.getByRole('button', { name: 'Close Payroll Settings', exact: true }).click();
    }
    await page.goto(base + '/employees');
    const cards = page.getByRole('list', { name: 'Employees', exact: true });
    await cards.getByRole('button', { name: 'Fixture Synthetic', exact: true }).locator('img[src^="blob:"]').waitFor();
    await cards.getByRole('button', { name: 'Unrelated Synthetic', exact: true }).getByText('US', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Add Employee', exact: true }).click();
    const addEmployee = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Add Employee', exact: true }) });
    await addEmployee.getByLabel('First Name', { exact: false }).fill('Rowan Lee');
    assert.equal(await addEmployee.getByLabel('Date Separated', { exact: true }).count(), 0);
    await addEmployee.getByLabel('Middle Name', { exact: true }).fill('Sample');
    await addEmployee.getByLabel('Last Name', { exact: false }).fill('Santos Cruz');
    await addEmployee.getByText('RS', { exact: true }).waitFor();
    await addEmployee.getByLabel('Profile Photo', { exact: false }).setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: png });
    await addEmployee.locator('img[src^="data:image/jpeg"]').waitFor();
    await addEmployee.getByLabel('Position', { exact: false }).fill('HR QA Assistant');
    await addEmployee.getByLabel('Monthly Basic Salary', { exact: false }).fill('10000');
    await addEmployee.getByRole('checkbox', { name: 'Sunday', exact: true }).check();
    page.once('dialog', dialog => dialog.accept());
    await addEmployee.getByRole('button', { name: 'Next: Generate Employee Code' }).click();
    await page.getByText('Employee Code Preview', { exact: true }).waitFor();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Save Employee', exact: true }).click();
    await page.getByRole('heading', { name: 'Attendance Barcode Ready', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    const newCard = cards.getByRole('button', { name: 'Rowan Lee Sample Santos Cruz', exact: true });
    await newCard.locator('img[src^="blob:"]').waitFor();
    await newCard.locator('img').evaluate(image => image.decode());
    const desktop = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await cards.evaluate(list => list.scrollWidth <= list.clientWidth));
    await page.setViewportSize(desktop);
    await newCard.press('Enter');
    const profile = page.getByRole('dialog', { name: 'Employee Profile' });
    await profile.locator('img[src^="blob:"]').waitFor();
    await profile.getByRole('button', { name: 'Employment Information', exact: true }).click();
    await profile.getByText('Attendance Barcode', { exact: true }).waitFor();
    assert.equal(await profile.getByText('Date Separated', { exact: true }).count(), 0);
    await profile.getByRole('button', { name: 'Close Employee Profile' }).click();
    await newCard.locator('..').getByRole('button', { name: 'Edit', exact: true }).click();
    const editEmployee = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Edit Employee', exact: true }) });
    await editEmployee.getByLabel('Address', { exact: true }).waitFor();
    assert.equal(await editEmployee.getByLabel('Date Separated', { exact: true }).count(), 0);
    await editEmployee.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Fixture Synthetic', exact: true }).click();
    await page.getByRole('button', { name: 'Government IDs & Documents', exact: true }).click();
    await page.getByRole('heading', { name: 'SSS', exact: true }).waitFor();
    const preview = filename => page.locator('li').filter({ hasText: filename }).getByRole('button', { name: 'Preview', exact: true });
    await preview('replacement.png').click();
    await page.getByRole('img', { name: 'replacement.png' }).waitFor();
    await page.getByRole('button', { name: 'Close Preview' }).click();
    await preview('synthetic.pdf').click();
    await page.locator('iframe[title="synthetic.pdf"][src^="blob:"]').waitFor();
    await page.getByRole('button', { name: 'Close Preview' }).click();
    await page.getByRole('button', { name: 'Add Government ID', exact: true }).click();
    const add = page.getByRole('group', { name: 'Add Government ID', exact: true });
    for (const label of ['ID Number', 'Registered Name', 'Date Issued', 'Expiration Date', 'Remarks']) {
      assert.equal(await add.getByLabel(label, { exact: true }).count(), 0);
    }
    await add.getByLabel('ID Type').selectOption('drivers_license');
    await add.getByLabel('ID Document').setInputFiles({ name: 'browser-synthetic.png', mimeType: 'image/png', buffer: png });
    page.once('dialog', dialog => dialog.accept());
    await add.getByRole('button', { name: 'Upload ID', exact: true }).click();
    await preview('browser-synthetic.png').waitFor();
    assert.equal(await page.getByText('•••• 2345', { exact: true }).count(), 0);
    await page.goto(base + '/payroll');
    await page.getByRole('button', { name: 'Payroll Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Current Calculation Settings', exact: true }).click();
    const method = page.getByLabel('Absence deduction method', { exact: true });
    assert.equal(await method.inputValue(), 'percentage');
    await method.selectOption('fixed_amount');
    await page.getByLabel('Absence deduction value', { exact: true }).fill('25.50');
    assert.equal(await page.getByRole('button', { name: 'Save Changes', exact: true }).isEnabled(), true);
    await page.getByRole('button', { name: 'Close Payroll Settings', exact: true }).click();
    await openSecondCutoff();
    await page.getByRole('button', { name: 'Tax and Contributions', exact: true }).click();
    await page.getByText('SSS Monthly Salary Credit', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Acknowledgement Receipt', exact: true }).click();
    await page.getByText('NET AMOUNT RELEASED ₱11,880.05', { exact: true }).waitFor();
    const popupPromise = page.waitForEvent('popup');
    await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
    const popup = await popupPromise;
    await popup.getByRole('heading', { name: 'Payroll Statement & Acknowledgement Receipt for Fund Release', exact: true }).waitFor();
    const pdf = await PDFDocument.load(await popup.pdf({ preferCSSPageSize: true }));
    assert.ok(pdf.getPageCount() >= 2, 'The full receipt should paginate instead of shrinking to one page.');
    const { width, height } = pdf.getPages()[0].getSize();
    assert.ok(Math.abs(width - 595.28) < 2 && Math.abs(height - 841.89) < 2);
  } finally {
    await browser?.close();
    if (vite.exitCode === null) {
      vite.kill();
      await once(vite, 'exit');
    }
  }
}

suite('isolated MySQL lifecycle for private IDs, payroll approval, release, and reversal', { timeout: 90000 }, async t => {
  const admin = await mysql.createConnection({ host: '127.0.0.1', port, user: 'root', multipleStatements: true, dateStrings: true });
  let schemaCreated = false;
  t.after(async () => {
    if (schemaCreated) await admin.query('DROP DATABASE dc_prime_hr_db_staging');
    await admin.end();
  });
  const [[instance]] = await admin.query('SELECT @@port AS port,@@datadir AS directory');
  assert.equal(instance.port, 33376);
  assert.equal(basename(instance.directory.replace(/[\\/]+$/, '')), 'HRPayrollQaLocal');
  const [[existing]] = await admin.query("SELECT COUNT(*) AS count FROM information_schema.schemata WHERE schema_name='dc_prime_hr_db_staging'");
  assert.equal(existing.count, 0, 'Use an empty isolated QA server.');
  const dbName = 'dc_prime_hr_db_staging';
  const bootstrap = async path => {
    const sql = await readFile(new URL(path, import.meta.url), 'utf8');
    await admin.query(sql.replace(/\bdc_prime_hr_db\b/g, dbName));
  };
  await bootstrap('../../../DATABASES/FRESH_START/03_HR_SCHEMA_ONLY_28_TABLES.sql');
  schemaCreated = true;
  await bootstrap('../migrations/20261027_batch6/01_staging_hr_access_seed.sql');
  for (const migration of [
    '20261116_live_reports.sql', '20261118_payroll_undo.sql', '20261129_government_ids.sql',
    '20261129_payroll_calculation.sql', '20261130_employee_profile_photos.sql', '20261130_payroll_attendance_deductions.sql',
  ]) await bootstrap(`../migrations/${migration}`);
  await bootstrap('../migrations/20261209_payroll_settings_phase2.sql');
  const dbPassword = randomBytes(24).toString('hex');
  await admin.query("CREATE USER IF NOT EXISTS 'hr_qa_worker'@'127.0.0.1' IDENTIFIED BY ?", [dbPassword]);
  await admin.query("ALTER USER 'hr_qa_worker'@'127.0.0.1' IDENTIFIED BY ?", [dbPassword]);
  await admin.query("GRANT ALL ON dc_prime_hr_db_staging.* TO 'hr_qa_worker'@'127.0.0.1'");
  const local = { host: '127.0.0.1', port, user: 'hr_qa_worker', password: dbPassword, database: dbName, dateStrings: true };
  const pool = mysql.createPool(local);
  t.after(() => pool.end());
  const parentDir = await realpath(tmpdir());
  const fixtureDir = await mkdtemp(join(parentDir, 'dc-prime-hr-qa-'));
  assert.equal(dirname(await realpath(fixtureDir)), parentDir);
  t.after(() => rm(fixtureDir, { recursive: true, force: true }));
  const documentDir = join(fixtureDir, 'private');
  await mkdir(documentDir);
  const jwt = randomBytes(32).toString('hex');
  const finance = randomBytes(32).toString('hex');
  const env = {
    ...process.env, NODE_ENV: 'test', DOTENV_CONFIG_PATH: '', PORT: '33377', HR_DB_NAME: dbName, HR_DB_USER: local.user,
    HR_DB_HOST: local.host, HR_DB_PORT: String(port), HR_DB_PASSWORD: local.password, HR_DB_TLS: 'false',
    HR_READ_ONLY: 'false', HR_COOKIE_SECURE: 'false', HR_ENABLE_JOBS: 'false', HR_ENABLE_SALARY_DELIVERY: 'false',
    HR_CORS_ORIGIN: 'http://127.0.0.1:33378',
    HR_JWT_SECRET: jwt, FINANCE_TRANSFER_SIGNING_SECRET: finance, HR_ID_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    HR_ID_PRIVATE_STORAGE_DIR: documentDir,
  };
  const server = spawn(process.execPath, ['server.js'], { cwd: new URL('../', import.meta.url), env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  server.stdout.on('data', chunk => { logs += chunk; });
  server.stderr.on('data', chunk => { logs += chunk; });
  t.after(async () => {
    if (server.exitCode === null) {
      server.kill();
      await once(server, 'exit');
    }
  });
  const base = 'http://127.0.0.1:33377/api/v1';
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) assert.fail(logs);
    const ready = await fetch(base + '/health').catch(() => null);
    if (ready?.ok) break;
    if (attempt === 99) assert.fail(logs);
    await sleep(100);
  }
  const password = 'Synthetic test password 6E!';
  const hash = await bcrypt.hash(password, 4);
  const actor = async (name, role) => {
    const [row] = await pool.query("INSERT INTO hr_users(display_name_snapshot,account_status) VALUES (?,'active')", [name]);
    const email = `${name.toLowerCase()}@example.invalid`;
    await pool.query("INSERT INTO hr_login_identities(hr_user_id,login_email,password_hash,login_state) VALUES (?,?,?,'active')", [row.insertId, email, hash]);
    await pool.query('INSERT INTO hr_user_roles(hr_user_id,role_code) VALUES (?,?)', [row.insertId, role]);
    const login = await fetch(base + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) });
    assert.equal(login.status, 200);
    return { id: row.insertId, cookie: login.headers.get('set-cookie').split(';')[0] };
  };
  const hr = await actor('Admin', 'hr_admin');
  const maker = await actor('RuleMaker', 'hr_payroll_manager');
  const viewer = await actor('Viewer', 'hr_viewer');
  const api = async (path, { method = 'GET', body, cookie = hr.cookie, status = 200, mime = 'application/json', file } = {}) => {
    const headers = cookie ? { cookie } : {};
    if (body !== undefined) headers['Content-Type'] = mime;
    if (file) Object.assign(headers, file);
    const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : mime === 'application/json' ? JSON.stringify(body) : body });
    const json = response.headers.get('content-type')?.includes('application/json');
    const data = json ? await response.json() : Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, status, JSON.stringify({ method, path, response: json ? data : response.status, logs }));
    return data;
  };
  const employeePayload = name => ({
    first_name: name, last_name: 'Synthetic', department: 'Administration', position: 'Tester', employment_type: 'regular',
    employee_status: 'active', hire_date: '2025-10-01', monthly_basic_salary: '30000.00', rice_allowance: '0.00',
    transportation_allowance: '0.00', attendance_bonus: '0.00', rest_days: ['saturday', 'sunday'],
    email: `${name.toLowerCase()}@example.invalid`, address: 'Synthetic address',
  });
  const photo = await sharp({ create: { width: 900, height: 720, channels: 3, background: 'steelblue' } }).png().toBuffer();
  const photoData = `data:image/png;base64,${photo.toString('base64')}`;
  const createEmployee = (name, profilePhoto, status = 201) => api('/employees', {
    method: 'POST', status, body: { ...employeePayload(name), profile_photo: profilePhoto },
  });
  const employee = (await createEmployee('Fixture', photoData)).data;
  const other = (await createEmployee('Unrelated')).data;
  const policyPath = '/employee-payroll/policy-versions';
  const policyCatalog = (await api(policyPath, { cookie: maker.cookie })).data.catalog;
  const verify = (path, cookie = hr.cookie, status = 200) => api(`${path}/review`, {
    method: 'POST', body: { verified: true, note: 'Verified the synthetic source, dates and values.' }, cookie, status,
  });
  const approve = (path, cookie = hr.cookie, status = 200) => api(`${path}/approve`, { method: 'POST', body: {}, cookie, status });
  const submit = (category, item, effective_from, options = {}) => api(policyPath, { method: 'POST', cookie: maker.cookie, body: {
    category, effective_from, official_reference: item.reference || 'Synthetic approved company policy document',
    values: item.values, ...options,
  } });
  await api(policyPath, { cookie: viewer.cookie, status: 403 });
  assert.equal(policyCatalog.sss.templates[0].values.brackets.length, 61);
  const benefitTemplate = policyCatalog.benefit.templates[0];
  const firstBenefit = (await submit('benefit', benefitTemplate, '2025-01-01')).data;
  const firstBenefitPath = `${policyPath}/${firstBenefit.id}`;
  await verify(firstBenefitPath, maker.cookie, 403);
  await approve(firstBenefitPath, hr.cookie, 409);
  await verify(firstBenefitPath);
  await approve(firstBenefitPath);
  const editedBenefitValues = {
    ...benefitTemplate.values, name: 'Updated Rice Allowance', amount: 1750, limit: 2400,
    period: 'Annual', description: 'Edited fixture description', taxCategory: 'other_benefits', active: false,
  };
  const revisedBenefit = (await submit('benefit', { ...benefitTemplate, values: editedBenefitValues }, '2025-12-01', { benefit_id: firstBenefit.benefit_id })).data;
  assert.equal(revisedBenefit.benefit_id, firstBenefit.benefit_id);
  assert.notEqual(revisedBenefit.id, firstBenefit.id);
  await verify(`${policyPath}/${revisedBenefit.id}`);
  await approve(`${policyPath}/${revisedBenefit.id}`);
  const savedVersions = (await api(policyPath)).data.versions;
  assert.deepEqual(savedVersions.find(row => row.id === firstBenefit.id).rule_values, benefitTemplate.values);
  assert.deepEqual(savedVersions.find(row => row.id === revisedBenefit.id).rule_values, editedBenefitValues);
  assert.equal(savedVersions.find(row => row.id === revisedBenefit.id).approved_by, hr.id);

  const selfSubmitted = (await api(policyPath, { method: 'POST', body: {
    category: 'calendar', effective_from: '2025-01-01', official_reference: 'Synthetic approved company policy document',
    values: policyCatalog.calendar.templates[0].values,
  } })).data.id;
  await verify(`${policyPath}/${selfSubmitted}`, hr.cookie, 403);
  await approve(`${policyPath}/${selfSubmitted}`, hr.cookie, 403);
  const salary = (await submit('salary_policy', policyCatalog.salary_policy.templates[0], '2025-01-01')).data.id;
  const work = (await submit('work_policy', policyCatalog.work_policy.templates[0], '2025-01-01')).data.id;
  const assignPath = '/employee-payroll/policy-assignments';
  const assignment = { employee_id: employee.employee_id, salary_version_id: salary, work_version_id: work,
    effective_from: '2025-10-01', authorization_reference: 'Synthetic employment policy approval' };
  assert.deepEqual((await api(assignPath)).data.assignments, []);
  await api(assignPath, { method: 'POST', body: assignment, status: 409 });
  for (const id of [salary, work]) {
    await verify(`${policyPath}/${id}`);
    await approve(`${policyPath}/${id}`);
  }
  await api(assignPath, { method: 'POST', body: assignment, cookie: maker.cookie, status: 403 });
  await api(assignPath, { method: 'POST', body: assignment });
  const [assigned] = (await api(assignPath)).data.assignments;
  assert.equal(assigned.employee_id, employee.employee_id);
  assert.equal(assigned.salary_version_id, salary);
  assert.equal(assigned.work_version_id, work);
  await api(assignPath, { method: 'POST', body: { ...assignment, employee_id: other.employee_id, effective_from: '2024-12-31' }, status: 409 });
  for (const category of ['sss', 'philhealth', 'pagibig', 'bir', 'premium_pay', 'attendance_adjustments']) {
    await submit(category, policyCatalog[category].templates[0], '2025-01-01');
  }
  const employeePath = `/employees/${employee.employee_id}`;
  const employeeProfile = (await api(employeePath)).data;
  assert.equal(employeeProfile.address, 'Synthetic address');
  assert.equal(employeeProfile.photo_version, employee.photo_version);
  assert.match(employee.photo_version, /^[a-f0-9-]{36}$/);
  const { format: photoFormat, width: photoWidth } = await sharp(await api(`${employeePath}/photo`, { cookie: viewer.cookie })).metadata();
  assert.deepEqual([photoFormat, photoWidth], ['webp', 640]);
  await api(`${employeePath}/photo`, { cookie: null, status: 401 });
  await api(`/employees/${other.employee_id}/photo`, { status: 404 });
  await createEmployee('Invalidphoto', photoData.replace('image/png', 'image/jpeg'), 400);
  const directory = (await api('/employees')).data;
  assert.equal(directory.length, 2);
  const card = directory.find(row => row.employee_id === employee.employee_id);
  assert.equal(card.photo_version, employee.photo_version);
  assert.equal(Object.hasOwn(card, 'photo_bytes'), false);
  const editEmployee = (body, options) => api(`/employees/${other.employee_id}`, { method: 'PUT', body, ...options });
  await editEmployee({ ...employeePayload('Unrelated'), profile_photo: photoData }, { cookie: viewer.cookie, status: 403 });
  const edited = await editEmployee({ ...employeePayload('Unrelated'), profile_photo: photoData });
  assert.ok(edited.data.photo_version);
  await editEmployee(employeePayload('Unrelated'));
  assert.equal((await api(`/employees/${other.employee_id}`)).data.photo_version, edited.data.photo_version);
  await editEmployee({ ...employeePayload('Unrelated'), profile_photo: null });
  await api(`/employees/${other.employee_id}/photo`, { status: 404 });
  const earningsPath = `/employees/${employee.employee_id}/recurring-earnings`;
  const earning = await api(earningsPath, { method: 'POST', body: {
    amount: '250.00', category: 'other_allowance', description: 'Synthetic allowance reference',
    reference_number: 'QA-2025-11', authorization_reference: 'Synthetic allowance approval',
    cutoff: 'every_cutoff', effective_from: '2025-11-01',
  } });
  await api(`${earningsPath}/${earning.data.id}`, { method: 'PATCH', body: { effective_until: '2025-11-15', reason: 'Synthetic pay rule expiry' } });
  assert.equal((await api(earningsPath)).data[0].effective_until, '2025-11-15');
  const ids = `/employees/${employee.employee_id}/government-ids`;
  assert.deepEqual((await api(ids)).data, []);
  const png = await sharp({ create: { width: 3, height: 3, channels: 3, background: 'white' } }).png().toBuffer();
  const passportUpload = { method: 'POST', mime: 'image/png', body: png, file: { 'X-Document-Name': 'synthetic-passport.png' } };
  await api(ids + '/types/passport/documents', { ...passportUpload, status: 403, cookie: viewer.cookie });
  await rmdir(documentDir);
  await writeFile(documentDir, 'Synthetic fixture occupying the private directory');
  const storageFailure = await api(ids + '/types/passport/documents', { ...passportUpload, status: 503 });
  assert.equal(storageFailure.code, 'HR_ID_STORAGE_NOT_CONFIGURED');
  assert.deepEqual((await api(ids)).data, []);
  await unlink(documentDir);
  await mkdir(documentDir);
  const passport = (await api(ids + '/types/passport/documents', { ...passportUpload, status: 201 })).data;
  const passportAgain = (await api(ids + '/types/passport/documents', { ...passportUpload, status: 201 })).data;
  assert.equal(passportAgain.record_id, passport.record_id);
  const passportRecord = (await api(ids)).data.find(row => row.id === passport.record_id);
  assert.equal(passportRecord.has_number, 0);
  assert.equal(passportRecord.registered_name, null);
  assert.equal(passportRecord.documents.length, 2);
  assert.deepEqual(await api(ids + `/${passport.record_id}/documents/${passport.id}`), png);
  const number = 'QA-TEST-A12345';
  const record = await api(ids + '/types/sss', { method: 'PUT', body: { id_number: number, registered_name: 'Fixture Synthetic' } });
  const recordId = record.data.id;
  const listing = (await api(ids)).data;
  assert.equal(listing[0].review_status, 'details_added');
  assert.equal(listing[0].number_masked, '•••• 2345');
  assert.ok(!JSON.stringify(listing).includes(number));
  assert.equal((await api(ids + `/${recordId}/number`)).data.id_number, number);
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Synthetic attachment');
  const pdfBytes = Buffer.from(await pdf.save());
  const documents = ids + `/${recordId}/documents`;
  const upload = (filename, mime, body, extras = {}, status = 201) => api(documents, {
    method: 'POST', status, mime, body, file: { 'X-Document-Name': encodeURIComponent(filename), ...extras },
  });
  const front = (await upload('synthetic.png', 'image/png', png)).data.id;
  const attachment = (await upload('synthetic.pdf', 'application/pdf', pdfBytes)).data.id;
  await upload('mismatch.png', 'image/png', pdfBytes, {}, 422);
  assert.deepEqual(await api(documents + `/${front}`), png);
  assert.deepEqual(await api(documents + `/${attachment}?download=1`), pdfBytes);
  await api(documents + `/${front}`, { status: 403, cookie: viewer.cookie });
  await api(documents + `/${front}`, { status: 401, cookie: '' });
  await api(`/employees/${other.employee_id}/government-ids/${recordId}/documents/${front}`, { status: 404 });
  await upload('replacement.png', 'image/png', png, { 'X-Replaces-Document': String(front), 'X-Replacement-Reason': 'Synthetic%20test' });
  await api(ids + `/${recordId}/review`, { method: 'PATCH', body: { status: 'hr_reviewed', remarks: 'Fixture reviewed' } });
  await api(documents + `/${attachment}`, { method: 'DELETE', body: { reason: 'Synthetic removal' } });
  const history = (await api(ids)).data[0];
  assert.deepEqual(history.documents.map(row => row.document_status).sort(), ['active', 'removed', 'replaced']);
  assert.equal(history.documents.find(row => row.document_status === 'active').version, 2);
  const [audits] = await pool.query("SELECT action,details_json FROM hr_audit_logs WHERE action LIKE 'government_id.%'");
  assert.ok(audits.some(row => row.action === 'government_id.number_revealed'));
  assert.ok(audits.some(row => row.action === 'government_id.document_replaced'));
  assert.ok(!JSON.stringify(audits).includes(number));
  const [[stored]] = await pool.query('SELECT number_encrypted FROM employee_government_ids WHERE id=?', [recordId]);
  assert.ok(!stored.number_encrypted.includes(Buffer.from(number)));

  const id = employee.employee_id;
  for (let day = 1; day <= 31; day++) {
    const date = `2025-10-${String(day).padStart(2, '0')}`;
    if ([0, 6].includes(new Date(date).getUTCDay())) continue;
    await api('/attendance/manual', { method: 'POST', status: 201, body: {
      employee_id: id, attendance_date: date, actual_time_in: '09:00:00', actual_time_out: '18:00:00', reason: 'Synthetic worked shift',
    } });
  }
  const generate = async period_type => (await api('/employee-payroll/drafts/generate', {
    method: 'POST', status: 201, body: { month: '2025-10', employee_id: id, period_type },
  })).data.generated[0].employee_payroll_id;
  const first = await generate('first_half');
  const draft = payrollId => `/employee-payroll/drafts/${payrollId}`;
  const finalize = payrollId => api(draft(payrollId) + '/finalize', { method: 'POST', body: {} });
  assert.equal((await api(draft(first))).data.statutory_calculation.net, null);
  await api(draft(first) + '/finalize', { method: 'POST', body: {}, status: 409 });
  const configure = async (type, config) => {
    const saved = await api('/employee-payroll/rule-versions', { method: 'POST', cookie: maker.cookie, body: { ...config, type, approve: false } });
    const path = `/employee-payroll/rule-versions/${saved.data.id}`;
    await verify(path);
    await approve(path);
    return saved.data.id;
  };
  let approvedSSS;
  for (const [type, config] of Object.entries(ruleFixtures)) {
    const version = await configure(type, config);
    if (type === 'sss') approvedSSS = version;
  }
  await configure('sss', { ...ruleFixtures.sss, effective_from: '2025-10-03', effective_until: '2025-10-04' });
  await api('/employee-payroll/rule-versions', { method: 'POST', body: { ...ruleFixtures.sss, effective_from: '2025-10-10', type: 'sss', approve: true }, status: 400 });
  await api('/employee-payroll/rule-versions', { method: 'POST', cookie: maker.cookie,
    body: { ...ruleFixtures.sss, effective_from: '2025-10-12', type: 'sss', approve: false } });
  await api(draft(first) + '/recalculate', { method: 'POST', body: {} });
  assert.equal((await api(draft(first))).data.statutory_calculation.ruleVersions.sss.id, approvedSSS);
  const [punch] = (await api(`/attendance?employeeId=${id}&dateFrom=2025-10-01&dateTo=2025-10-01`)).data;
  const correctTimeOut = time => api(`/attendance/${punch.employee_attendance_id}/correction`, {
    method: 'PUT', body: { actual_time_in: '09:00:00', actual_time_out: time, reason: 'Synthetic correction check' },
  });
  await correctTimeOut('17:45:00');
  const changed = (await api(draft(first))).data.attendance_change;
  assert.equal(changed.changed, true);
  assert.ok(changed.differences.some(row => row.field === 'attendance:2025-10-01'));
  assert.equal((await api(draft(first) + '/final-review')).data.can_finalize, false);
  await correctTimeOut('18:00:00');
  await api(draft(first) + '/recalculate', { method: 'POST', body: {} });
  assert.equal((await api(draft(first) + '/final-review')).data.can_finalize, true);
  await finalize(first);
  const snapshotQuery = 'SELECT CAST(finalized_snapshot_json AS CHAR) AS snapshot FROM employee_payrolls WHERE employee_payroll_id=?';
  const [[beforePolicyChange]] = await pool.query(snapshotQuery, [first]);
  const revisedSalary = (await submit('salary_policy', policyCatalog.salary_policy.templates[1], '2025-10-01')).data.id;
  await verify(`${policyPath}/${revisedSalary}`);
  await approve(`${policyPath}/${revisedSalary}`);
  const [[afterPolicyChange]] = await pool.query(snapshotQuery, [first]);
  assert.ok(beforePolicyChange.snapshot);
  assert.equal(afterPolicyChange.snapshot, beforePolicyChange.snapshot);
  const release = (payrollId, date, amount, status = 200) => api(`/employee-payroll/payrolls/${payrollId}/release`, {
    method: 'POST', status, body: { release_date: date, payment_method: 'bank_transfer', actual_amount: amount, release_reference: 'SYNTHETIC-BATCH' },
  });
  await release(first, '2025-10-22', '14312.55');
  await correctTimeOut('17:50:00');
  const historical = (await api(draft(first))).data;
  assert.equal(historical.attendance_change.changed, true);
  assert.equal(historical.statutory_calculation.net, 1431255);
  await api(`/employees/${id}/installment-plans`, { method: 'POST', body: {
    deduction_type: 'salary_loan', amount: '500.00', deduction_per_payroll: '350.00', start_deduction_date: '2025-10-16',
    reference_number: 'QA-SALARY-LOAN', authorization_reference: 'Synthetic signed approval',
  } });
  const second = await generate('second_half');
  const statutory = (await api(draft(second))).data.statutory_calculation;
  assert.equal(statutory.priorPayroll.id, first);
  assert.deepEqual([statutory.gross, statutory.statutory, statutory.other, statutory.net, statutory.employerCost], [1500000, 276995, 35000, 1188005, 1898000]);
  const review = await api(draft(second) + '/final-review');
  assert.equal(review.data.can_finalize, true, JSON.stringify(review.data.statutory_issues));
  await finalize(second);
  await release(second, '2025-11-07', '11880.04', 409);
  await release(second, '2025-11-07', '11880.05');
  const receipt = (await api(draft(second) + '/receipt')).data;
  assert.equal(receipt.actual_released_amount, 11880.05);
  assert.equal(receipt.payment_method, 'bank_transfer');
  assert.equal(receipt.statutory_calculation.net, 1188005);
  assert.ok(receipt.amount_in_words);
  const plan = () => api(`/employees/${id}/installment-plans`).then(response => response.data[0]);
  assert.equal((await plan()).remaining_balance, '150.00');
  const financeUrl = '/employee-payroll/finance-export?from=2025-11-07&to=2025-11-07';
  const signed = readSignedFinanceCsv(await api(financeUrl), { secret: finance });
  assert.equal(signed.rows[0].amount, '11880.05');
  const report = await api('/employee-payroll/reports?type=reconciliation&from=2025-11-07&to=2025-11-07');
  assert.equal(report.data.rows[0].employer_cost, '18980.00');
  assert.equal(report.data.rows[0].release_amount, '11880.05');
  await verifyBrowser(hr.cookie, png);

  Object.assign(process.env, {
    NODE_ENV: 'test', HR_JWT_SECRET: jwt, HR_DB_NAME: dbName, HR_DB_USER: local.user, HR_DB_HOST: local.host,
    HR_DB_PORT: String(port), HR_DB_PASSWORD: local.password, HR_DB_TLS: 'false',
  });
  const { requestPayrollUndo, confirmPayrollUndo } = await import('../services/payrollUndo.service.js');
  const { db } = await import('../db/connect.js');
  t.after(() => db.end());
  let code;
  const challenge = await requestPayrollUndo(second, hr.id, { password, cash_date: '2025-11-08', reason: 'Synthetic regression reversal' }, {
    pool, settings: {}, mailer: async message => { code = message.code; },
  });
  const reversal = await confirmPayrollUndo(second, hr.id, { password, challenge_id: challenge.challenge_id, code }, { pool });
  const archived = await api(`/employee-payroll/payrolls/${second}/undo-history/${reversal.data.undo_id}/receipt`);
  assert.equal(archived.data.actual_released_amount, 11880.05);
  assert.equal(archived.data.official, false);
  assert.equal((await plan()).remaining_balance, '500.00');
  const reversedCsv = readSignedFinanceCsv(await api('/employee-payroll/finance-export?from=2025-11-07&to=2025-11-08'), { secret: finance });
  assert.deepEqual(reversedCsv.rows.map(row => [row.transaction_type, row.amount]), [['expense', '11880.05'], ['income', '11880.05']]);
  await api(draft(second) + '/tax-assessments', { method: 'POST', body: {
    method: 'periodic', tax_year: 2025, planned_payment_date: '2025-11-08', minimum_wage: false,
    current_employer_taxable: '15000.00', current_employer_withheld: '687.45',
    previous_employer_taxable: '0.00', previous_employer_withheld: '0.00',
    prior_capped_benefits: '0.00', de_minimis_eligible: '0.00', approval_reference: 'Synthetic payment-date correction',
  } });
  await api(draft(second) + '/recalculate', { method: 'POST', body: {} });
  assert.equal((await api(draft(second))).data.statutory_calculation.tax.date, '2025-11-08');
  assert.equal((await api(draft(second) + '/final-review')).data.can_finalize, true);
  await verifyBrowser(hr.cookie, png, { draftOnly: true });

  const settingsPath = '/employee-payroll/settings';
  const existingSettings = (await api(settingsPath)).data;
  const rules = { late: { mode: 'fixed_amount', value: 25.50 }, undertime: { mode: 'percentage', value: 50 }, absence: { mode: 'percentage', value: 100 } };
  const setRules = (attendance_deduction_rules, status = 200) => api(settingsPath, { method: 'PUT', status,
    body: { ...existingSettings, attendance_deduction_rules },
  });
  await setRules({ ...rules, late: { mode: 'percentage', value: 101 } }, 400);
  await setRules(rules);
  assert.deepEqual((await api(settingsPath)).data.attendance_deduction_rules, rules);
  assert.equal((await api(draft(second) + '/final-review')).data.can_finalize, false);
  const [secondCutoffPunch] = (await api(`/attendance?employeeId=${id}&dateFrom=2025-10-16&dateTo=2025-10-16`)).data;
  await api(`/attendance/${secondCutoffPunch.employee_attendance_id}/correction`, { method: 'PUT',
    body: { actual_time_in: '09:12:00', actual_time_out: '17:45:00', reason: 'Verify configured attendance deductions' },
  });
  await api(draft(second) + '/recalculate', { method: 'POST', body: {} });
  const recalculated = (await api(draft(second))).data;
  const attendanceLines = Object.fromEntries(recalculated.statutory_calculation.deductions.filter(line => line.attendance).map(line => [line.category, line.amount]));
  assert.deepEqual(attendanceLines, { late: 2550, undertime: 2164, absence: 0 });
  assert.equal(Number(recalculated.attendance_deduction), 47.14);
  assert.equal((await api(draft(second) + '/final-review')).data.can_finalize, true);
  assert.equal((await api(draft(first))).data.statutory_calculation.net, 1431255);
});
