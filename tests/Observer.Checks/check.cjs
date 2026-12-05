const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const artifacts = process.env.OBSERVER_ARTIFACTS || path.join(root, 'outputs/observador-20261125');
const build = path.join(root, 'tmp/observador-verificacion');
const appFiles = path.join(build, 'frontend/browser');
const logs = path.join(build, 'api-e2e.log');
const apiOrigin = 'http://127.0.0.1:5299';
const connection = 'Server=.\\SQLEXPRESS;Database=GuardeObserverCheck_20261125;Integrated Security=True;TrustServerCertificate=True';
const testKey = 'guarde-observer-local-test-configuration-only';
const issuer = 'observer-local-integration-test';
const results = [];
const record = label => { results.push(label); console.log('OK', label); };

function session(userId = 2, role = 'Observador') {
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const encode = payload => Buffer.from(JSON.stringify(payload)).toString('base64url');
  const unsigned = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode({
    sub: 'user-test-' + userId, businessUserId: String(userId),
    businessUserTypeId: role === 'Observador' ? '2' : '1', businessUserTypeName: role,
    username: 'prueba', exp: expires, aud: issuer, iss: issuer
  });
  return {
    token: unsigned + '.' + createHmac('sha256', testKey).update(unsigned).digest('base64url'),
    expiresAt: new Date(expires * 1000).toISOString(), role
  };
}

async function call(route, status, { user = session(), method = 'GET', body } = {}) {
  const response = await fetch(apiOrigin + route, {
    method, headers: {
      ...(user ? { Authorization: 'Bearer ' + user.token } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {})
    }, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const raw = await response.text();
  assert.equal(response.status, status, method + ' ' + route + ' ' + raw.slice(0, 400));
  return { response, value: raw ? JSON.parse(raw) : null };
}

function sameFields(object, names) {
  assert.deepEqual(Object.keys(object).sort(), names.split(' ').sort());
}

function query(sql) {
  return execFileSync('sqlcmd', ['-S', '.\\SQLEXPRESS', '-E', '-C', '-b', '-d', 'GuardeObserverCheck_20261125',
    '-h', '-1', '-W', '-Q', 'SET NOCOUNT ON; ' + sql], { encoding: 'utf8', windowsHide: true }).trim();
}

async function checkApi() {
  const admin = session(1, 'Administrador');
  const routes = [
    '/api/Client', '/api/Client/1', '/api/Client/projected-next-month',
    '/api/Client/1/rental-amount-history', '/api/Payment', '/api/AccountMovement',
    '/api/AccountMovement/client/1', '/api/Rental/Pending', '/api/CashFlow',
    '/api/Statistics/monthly?year=2026&month=1', '/api/Sync/snapshot', '/api/Sync/payment-state/1',
    '/api/Notification', '/api/Communications/recipients-list', '/api/SmtpConfigurations',
    '/api/ActivityLog', '/api/User', '/api/MonthlyIncrease', '/api/Chat/conversations'
  ];
  for (const route of routes) await call(route, 403);
  for (const hub of ['cash', 'payment-presence', 'chat', 'alert', 'communications']) {
    await call('/hubs/' + hub + '/negotiate?negotiateVersion=1', 403, { method: 'POST' });
    await call('/hubs/' + hub + '/negotiate?negotiateVersion=1', 401, { method: 'POST', user: null });
  }
  await call('/api/Client/table', 401, { user: null });
  await call('/api/Client/table', 403, { user: session(3) });
  // Un token con rol viejo (en cualquiera de los dos sentidos) queda limitado como Observador.
  for (const stale of [session(2, 'Administrador'), session(1, 'Observador')]) {
    const { value } = await call('/api/Client/table', 200, { user: stale });
    assert.equal(value.items[0].currentRent, undefined);
    await call('/api/SmtpConfigurations', 403, { user: stale });
  }
  await call('/hubs/communications/negotiate?negotiateVersion=1', 200, { method: 'POST', user: admin });
  const writes = [
    ['PUT', '/api/Client/1'], ['PUT', '/api/Client/1/comment'], ['PUT', '/api/Client/1/notes'],
    ['PUT', '/api/Client/1/color'], ['DELETE', '/api/Client/1'], ['DELETE', '/api/Client/1/locker-history/1'],
    ['POST', '/api/Warehouse'], ['PUT', '/api/Warehouse/1'], ['DELETE', '/api/Warehouse/1'],
    ['POST', '/api/PaymentMethod'], ['PATCH', '/api/PaymentMethod/1'], ['DELETE', '/api/PaymentMethod/1'],
    ['POST', '/api/LockerType'], ['PUT', '/api/LockerType/1'], ['DELETE', '/api/LockerType/1'],
    ['POST', '/api/BillingType'], ['POST', '/api/Communications'], ['PUT', '/api/Communications/1'],
    ['DELETE', '/api/Communications/1'], ['POST', '/api/Communications/1/send'],
    ['POST', '/api/Communications/1/retry'], ['POST', '/api/Communications/1/extend'],
    ['POST', '/api/CommunicationTemplates'], ['PUT', '/api/CommunicationTemplates/1'],
    ['DELETE', '/api/CommunicationTemplates/1']
  ];
  for (const [method, route] of writes) await call(route, 403, { method, body: {} });
  record('API: alcance de lectura/escritura, usuarios sin sesión o desactivados, roles viejos y cinco hubs');

  for (const route of ['/api/Warehouse', '/api/PaymentMethod', '/api/BillingType', '/api/LockerType',
    '/api/Statistics/client-statistics', '/api/CommunicationTemplates']) await call(route, 200);

  const rowFields = 'id fullName balance status departureStatus lockers warehouseLockers nextPaymentDay ' +
    'needsNextRentPlanning deactivationDate active color comment commentUpdatedAt ivaCondition billingTypeId ' +
    'billingType preferredPaymentMethodId preferredPaymentMethod';
  const { value: table, response } = await call('/api/Client/table?active=true&pageSize=50', 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(table.items.map(row => row.id).sort(), [1, 2]);
  sameFields(table.items[0], rowFields);
  assert.equal(table.items.find(row => row.id === 1).status, 'Moroso');
  // Ni ordenar ni filtrar por importes ocultos cambia el resultado.
  const byName = (await call('/api/Client/table?sortField=FullName', 200)).value.items.map(row => row.id);
  for (const field of ['CurrentRent', 'PreviousBalance', 'InterestAmount', 'PaymentIdentifier']) {
    assert.deepEqual((await call('/api/Client/table?sortField=' + field, 200)).value.items.map(row => row.id), byName);
  }
  for (const filter of ['advancedFilters=intereses_impagos', 'advancedFilters=saldo_anterior',
    'excludedAdvancedFilters=saldo_anterior', 'arrearsLevels=3', 'statusFilter=Moroso']) {
    assert.equal((await call('/api/Client/table?' + filter, 200)).value.totalCount, 2, filter);
  }
  assert.deepEqual((await call('/api/Client/table?active=false', 200)).value.items.map(row => row.id), [3]);
  // El identificador de pago no se puede deducir buscando (ni forzando el parámetro interno).
  for (const search of ['searchTerm=301', 'searchTerm=301&hidePaymentIdentifier=false']) {
    assert.equal((await call('/api/Client/table?' + search, 200)).value.totalCount, 0, search);
    assert.equal((await call('/api/Client/table?' + search, 200, { user: admin })).value.totalCount, 1, search);
  }
  const { value: adminTable } = await call('/api/Client/table?pageSize=50', 200, { user: admin });
  assert.notEqual(adminTable.items[0].currentRent, undefined);

  const detailFields = 'id rentalId fullName city province cuit dni registrationDate email phones address ' +
    'receiveCommunications ivaCondition preferredPaymentMethod nextPaymentDay nextIncreaseDay balance ' +
    'paymentStatus billingTypeId billingType lockersList spaceRequests contractedM3 occupiedSpaces notes ' +
    'color comment commentUpdatedAt departureStatus lastPaymentDate currentMonthPaid';
  const { value: detail } = await call('/api/Client/detail/1', 200);
  sameFields(detail, detailFields);
  assert.equal(detail.paymentStatus, 'Moroso');
  assert.equal(detail.currentMonthPaid, false);
  assert.equal(detail.lastPaymentDate.length > 9, true);
  assert.deepEqual(detail.lockersList.map(locker => locker.id).sort(), [1, 4]);
  // Saldo negativo = deuda: 100.000 arrastrados del mes anterior + 2.000.000 del mes actual.
  assert.equal(detail.balance, -2100000);

  const { value: paid } = await call('/api/Client/detail/2', 200);
  assert.equal(paid.currentMonthPaid, true);
  assert.equal(paid.balance, 777);
  const { value: inactive } = await call('/api/Client/detail/3', 200);
  assert.equal(inactive.rentalId, null);
  assert.equal(inactive.balance, 0);
  assert.equal(inactive.nextPaymentDay, null);
  assert.deepEqual(inactive.lockersList, []);
  assert((await call('/api/Client/3/locker-history', 200)).value.some(row => row.lockerIdentifier === 'B-103'));
  await call('/api/Client/detail/91', 404);
  const { value: original } = await call('/api/Client/detail/1', 200, { user: admin });
  assert.equal(original.balance, detail.balance);
  assert.equal(original.totalPaid !== undefined, true);
  record('API y SQL: tabla y ficha con el saldo como único importe, mes pagado/pendiente y cliente de baja');

  const { value: comms } = await call('/api/Communications', 200);
  assert.deepEqual(comms.map(row => row.id), [1]);
  assert.equal((await call('/api/Communications', 200, { user: admin })).value.length, 3);
  assert.equal((await call('/api/Communications/1', 200)).value.title.startsWith('Asunto'), true);
  await call('/api/Communications/2', 404);
  await call('/api/Communications/3', 404);
  assert.deepEqual((await call('/api/Communications/client/1', 200)).value.map(row => row.id), [1001]);
  assert.deepEqual((await call('/api/Communications/client/1', 200, { user: admin })).value.map(row => row.id).sort(), [1001, 1003]);
  assert.equal((await call('/api/Communications/dispatch/1001/content', 200)).value.content, 'Contenido enviado');
  await call('/api/Communications/dispatch/1003/content', 404);
  await call('/api/Communications/dispatch/1003/content', 200, { user: admin });
  record('API y SQL: Comunicaciones completas salvo estados de cuenta, también por envío y por cliente');

  const { value: lockers } = await call('/api/Locker', 200);
  assert.equal(lockers.find(locker => locker.id === 1).clients[0].paymentIdentifier, undefined);
  const { value: history } = await call('/api/Locker/1/client-history', 200);
  assert.equal(history[0].paymentIdentifier, null);
  await call('/api/Locker/4', 409, { method: 'DELETE' });
  await call('/api/Locker/1', 409, { method: 'DELETE' });
  await call('/api/Locker/1', 403, { method: 'PATCH', body: { status: 'DISPONIBLE' } });
  const edit = { warehouseId: 1, lockerTypeId: 1, identifier: 'A-023', features: 'Editada', status: 'DISPONIBLE' };
  await call('/api/Locker/1', 400, { method: 'PUT', body: edit });
  await call('/api/Locker/1', 409, { method: 'PUT', body: { ...edit, expectedStatus: 'DISPONIBLE', expectedRentalId: null } });

  const assignment = '/api/observer/clients/1/lockers';
  const update = (rentalId, expectedLockerIds, lockerIds) => ({ method: 'PUT', body: { rentalId, expectedLockerIds, lockerIds } });
  await call(assignment, 400, update(1, [1, 4], [2, 2]));
  await call(assignment, 409, update(2, [1, 4], [2, 4]));
  await call(assignment, 409, update(1, [1, 4], [2, 3, 4]));
  assert.equal(query('SELECT status FROM dbo.lockers WHERE locker_id = 2'), 'DISPONIBLE');
  assert.equal(query('SELECT CAST(contracted_m3 AS decimal(10,2)) FROM dbo.rentals WHERE rental_id = 1'), '16.50');
  assert.equal(query('SELECT COUNT(*) FROM dbo.client_locker_history WHERE client_id=1 AND locker_id=2'), '0');
  record('API y SQL: bajas de ocupadas bloqueadas, validación, rollback y control de contrato equivocado');
}

async function checkBrowser(browser, origin) {
  const screens = [320, 390, 768, 1024, 1280, 1440, 1920];
  for (const width of screens) {
    const context = await browser.newContext({ viewport: { width, height: 852 }, locale: 'es-AR', hasTouch: width < 768 });
    try {
      const auth = session();
      await context.addInitScript(auth => {
        localStorage.setItem('authToken', auth.token);
        localStorage.setItem('expiresAt', auth.expiresAt);
        localStorage.setItem('userTypeName', auth.role);
        localStorage.setItem('firstName', 'Mario');
      }, auth);
      const denied = [];
      await context.route('http://localhost:5294/**', async route => {
        const original = new URL(route.request().url());
        const response = await route.fetch({ url: apiOrigin + original.pathname + original.search });
        if (response.status() === 403) denied.push(original.pathname);
        await route.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': origin } });
      });
      const page = await context.newPage();
      const errors = [];
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => errors.push(error.message));
      const button = text => page.getByRole('button', { name: text, exact: true });
      const shot = async name => {
        if (width === 1440 || width === 390) await page.screenshot({ path: path.join(artifacts, name + '-' + width + '.png') });
      };

      await page.goto(origin + '/clients');
      const row = page.locator('#client-row-1');
      await row.waitFor();
      const headers = (await page.locator('.clients-thead th').allInnerTexts()).map(text => text.trim().toUpperCase());
      assert.deepEqual(headers, ['CLIENTE', 'BAULERA', 'PRÓX. PAGO', 'SALDO', 'ACCIONES']);
      assert.equal(await page.locator('#client-row-3').count(), 0, 'Por defecto se muestran los activos');
      for (const hidden of ['Nuevo Cliente', 'Registrar pago', 'Situación del cliente']) assert.equal(await button(hidden).count(), 0);
      assert.equal(await page.getByRole('switch').count(), 0);
      await page.getByRole('button', { name: /^Filtros/ }).click();
      const filters = page.getByRole('dialog', { name: 'Filtrar clientes' });
      await filters.getByText('Depósito', { exact: true }).waitFor();
      for (const hidden of ['Nivel 1', 'Con intereses impagos', 'Con saldo anterior']) {
        assert.equal(await filters.getByRole('button', { name: hidden, exact: true }).count(), 0);
      }
      await button('Cerrar filtros').click();
      await shot('clientes');

      await row.getByRole('button', { name: 'Ver detalles' }).click();
      const ficha = page.locator('.client-detail-shell');
      await ficha.waitFor();
      await ficha.getByText('Historial de Bauleras y Espacios').waitFor();
      const tabs = (await ficha.getByRole('navigation', { name: 'Tabs' }).getByRole('button').allInnerTexts()).map(text => text.trim());
      assert.deepEqual(tabs, ['Comunicaciones', 'Bauleras', 'Detalles']);
      const summary = await ficha.innerText();
      for (const hidden of ['Intereses:', 'Abono:\n', 'Cliente N°', 'Editar cliente']) assert(!summary.includes(hidden), hidden);
      assert.match(summary, /2\.100\.000,00/);
      await shot('ficha');

      if (width === 390) {
        await ficha.getByRole('button', { name: 'Comunicaciones' }).click();
        await ficha.getByRole('button', { name: /Ver contenido/ }).first().waitFor();
        await ficha.getByRole('button', { name: 'Cambiar bauleras' }).click();
        const dialog = page.getByRole('dialog', { name: 'Cambiar bauleras' });
        await dialog.getByRole('checkbox', { name: /A-025/ }).check();
        assert.equal(await dialog.getByRole('checkbox', { name: /B-102/ }).count(), 0);
        await dialog.getByRole('checkbox', { name: /A-023/ }).uncheck();
        await dialog.getByText('Vas a quitar:').waitFor();
        await shot('cambiar-bauleras');
        await dialog.getByRole('button', { name: 'Guardar cambios' }).click();
        await dialog.waitFor({ state: 'hidden' });
        await ficha.getByRole('button', { name: 'Bauleras', exact: true }).click();
        await ficha.getByText('A-025', { exact: true }).first().waitFor();
        assert.equal(query('SELECT COUNT(*) FROM dbo.client_locker_history WHERE client_id=1 AND locker_id=1 AND end_date IS NOT NULL'), '1');
        assert.equal(query('SELECT COUNT(*) FROM dbo.client_locker_history WHERE client_id=1 AND locker_id=2 AND end_date IS NULL'), '1');
        assert.equal(query('SELECT COUNT(*) FROM dbo.client_month_balances'), '3');
      }
      await button('Cerrar').click();

      await page.goto(origin + '/lockers');
      await page.getByRole('button', { name: 'Editar la baulera B-101', exact: true }).waitFor();
      await button('Nueva baulera').waitFor();
      await shot('bauleras');

      await page.goto(origin + '/communications');
      await page.getByRole('heading', { name: /Comunicados Anteriores/ }).waitFor();
      await page.getByText('Asunto confidencial').first().waitFor();
      assert.equal(await page.getByText('Estado de cuenta proyectado').count(), 0);
      for (const hidden of ['Agregar Comunicado', 'Editar comunicado', 'Eliminar comunicado']) {
        assert.equal(await page.getByRole('button', { name: hidden }).count(), 0);
      }
      await shot('comunicaciones');

      await page.goto(origin + '/settings');
      const sections = page.getByRole('navigation', { name: 'Secciones de configuración' }).getByRole('button');
      await sections.first().waitFor();
      assert.deepEqual((await sections.allInnerTexts()).map(text => text.trim()),
        ['Depósitos', 'Medios de Pago', 'Tipos de Bauleras']);
      await page.getByRole('cell', { name: 'Depósito Norte' }).waitFor();
      for (const hidden of ['Nuevo Depósito', 'Editar', 'Eliminar']) assert.equal(await button(hidden).count(), 0);
      await shot('configuracion');

      if (width === 390) {
        for (const restricted of ['finances', 'cash', 'statistics', 'dashboard', 'chat', 'reports']) {
          await page.goto(origin + '/' + restricted);
          await page.waitForURL(/\/(clients|login)/);
        }
      }
      assert.deepEqual(denied, []);
      assert.deepEqual(errors, []);
      record('Chrome + API/SQL: pantallas originales en modo Observador a ' + width + ' px');
    } finally {
      await context.unrouteAll({ behavior: 'wait' });
      await context.close();
    }
  }
}

async function checkStaleAssignment() {
  // The browser changed Client 1 to [2,4]. A copy of the original form must fail.
  const assignment = id => '/api/observer/clients/' + id + '/lockers';
  const change = (rentalId, expectedLockerIds, lockerIds) => ({
    method: 'PUT', body: { rentalId, expectedLockerIds, lockerIds }
  });
  await call(assignment(1), 204, change(1, [1, 4], [2, 4]));
  await call(assignment(1), 409, change(1, [1, 4], [4, 6]));

  const attempts = await Promise.all([
    fetch(apiOrigin + assignment(1), { ...change(1, [2, 4], [2, 4, 6]), body: JSON.stringify(change(1, [2, 4], [2, 4, 6]).body),
      headers: { Authorization: 'Bearer ' + session().token, 'Content-Type': 'application/json' } }),
    fetch(apiOrigin + assignment(2), { ...change(2, [3, 4], [3, 4, 6]), body: JSON.stringify(change(2, [3, 4], [3, 4, 6]).body),
      headers: { Authorization: 'Bearer ' + session().token, 'Content-Type': 'application/json' } })
  ]);
  assert.deepEqual(attempts.map(result => result.status).sort(), [204, 409]);
  assert.equal(query('SELECT COUNT(*) FROM dbo.client_locker_history WHERE locker_id=6 AND end_date IS NULL'), '1');
  assert.equal(query('SELECT COUNT(*) FROM dbo.activity_log WHERE table_name=\'clients\' AND user_id=2'), '2');
  record('SQL concurrente: reintento idempotente, edición desactualizada rechazada y una sola asignación');
}

async function main() {
  assert.equal(query('SELECT DB_NAME()'), 'GuardeObserverCheck_20261125');
  assert.equal(query('SELECT status FROM dbo.lockers WHERE locker_id = 2'), 'DISPONIBLE', 'Usá una base de prueba recién preparada');
  assert(fs.existsSync(path.join(appFiles, 'index.html')));
  const log = fs.openSync(logs, 'w');
  const api = spawn('dotnet', [path.join(build, 'api/GuardeSoftwareAPI.dll'), '--urls', apiOrigin], {
    cwd: path.join(build, 'api'), windowsHide: true, stdio: ['ignore', log, log], env: {
      ...process.env, ASPNETCORE_ENVIRONMENT: 'Development', DOTNET_ENVIRONMENT: 'Development',
      ConnectionStrings__DefaultConnection: connection, Jwt__Key: testKey, Jwt__Issuer: issuer,
      Jwt__Audience: issuer, Jwt__ExpiresInMinutes: '60',
      // Sin salida real: SMTP y WhatsApp apuntan a un puerto local cerrado y sin credenciales.
      SmtpSettings__Server: '127.0.0.1', SmtpSettings__Port: '9', SmtpSettings__Password: '',
      SmtpSettings__SenderEmail: 'observador@example.test', SmtpSettings__EnableBcc: 'false', SmtpSettings__BccEmail: '',
      WAHASettings__Enabled: 'false', WAHASettings__Endpoint: 'http://127.0.0.1:9/', WAHASettings__Url: 'http://127.0.0.1:9/',
      WAHASettings__ApiKey: ''
    }
  });
  fs.closeSync(log);
  const exited = new Promise(resolve => api.once('exit', resolve));
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    let file = path.resolve(appFiles, '.' + pathname);
    if (!file.startsWith(appFiles + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(appFiles, 'index.html');
    }
    const type = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.woff2': 'font/woff2' };
    response.writeHead(200, { 'Content-Type': type[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).pipe(response);
  });
  let browser;
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (api.exitCode !== null) throw new Error('API de prueba finalizó. Ver ' + logs);
      const ready = await fetch(apiOrigin + '/swagger/index.html').then(r => r.ok).catch(() => false);
      if (ready) break;
      if (attempt === 59) throw new Error('No inició el servidor local. Ver ' + logs);
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    await checkApi();
    let playwright = null;
    try { playwright = require(process.env.OBSERVER_PLAYWRIGHT || 'playwright'); }
    catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
    if (playwright) {
      browser = await playwright.chromium.launch({ headless: true, channel: 'chrome' });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      await checkBrowser(browser, 'http://127.0.0.1:' + server.address().port);
    } else {
      record('SIN VERIFICAR: pantallas en navegador (Playwright no está disponible)');
    }
    await checkStaleAssignment();
  } finally {
    if (browser) await browser.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    if (api.exitCode === null) api.kill();
    await exited;
    fs.writeFileSync(path.join(artifacts, 'verificaciones.json'), JSON.stringify(results, null, 2) + '\n');
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
