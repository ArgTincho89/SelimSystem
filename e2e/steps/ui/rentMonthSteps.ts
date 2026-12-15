import { Given, When, Then } from '@cucumber/cucumber';
import { expect } from '@playwright/test';
import { SelimSystemWorld } from '../../support/world';
import { AssetsPage } from '../../pages/AssetsPage';
import { AlertsPage } from '../../pages/AlertsPage';

const isoDate = (year: number, month: number, day: number): string => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

Given('que el inmueble {string} tiene un alquiler de locación {int} con IVA {int}, comodato {int} y mutuo {int} desde el mes pasado', async function (this: SelimSystemWorld, asset: string, locacion: number, iva: number, comodato: number, mutuo: number) {
  const now = new Date();
  const start = isoDate(now.getUTCFullYear(), now.getUTCMonth() - 1, 1);
  const end = isoDate(now.getUTCFullYear(), now.getUTCMonth() + 1, 0);
  const owner = await this.api!.post('/api/owners', { data: { name: 'Ana Inquilina', kind: 'person', roles: ['tenant'] } });
  expect(owner.status()).toBe(201);
  const account = await this.api!.post('/api/accounts', { data: { name: 'Cuenta alquileres', currency: 'ARS' } });
  expect(account.status()).toBe(201);
  const created = await this.api!.post('/api/assets', { data: { type: 'immovable', name: asset, propertyType: 'Apartment', usageStatus: 'vacant' } });
  expect(created.status()).toBe(201);
  const modality = (kind: string, amount: number, ivaPercent: number | null) => ({
    kind, startDate: start, endDate: end, amount, currencyCode: 'ARS', ivaPercent, adjustmentFrequencyMonths: null, adjustmentCriterion: null,
  });
  const declaration = await this.api!.post('/api/rentals/declarations', {
    data: { assetId: (await created.json()).id, tenantIds: [(await owner.json()).id], notes: '', modalities: [modality('locacion', locacion, iva), modality('comodato', comodato, null), modality('mutuo', mutuo, null)] },
  });
  expect(declaration.status()).toBe(201);
});

When('abro la página de avisos', async function (this: SelimSystemWorld) {
  await new AlertsPage(this.page!).navigate();
});

Then('hay {int} aviso(s) de alquiler pendientes', async function (this: SelimSystemWorld, count: number) {
  await new AlertsPage(this.page!).expectRentAlertCount(count);
});

Then('hay {int} aviso(s) de alquiler de cada modalidad {string}, {string} y {string}', async function (this: SelimSystemWorld, count: number, a: string, b: string, c: string) {
  await new AlertsPage(this.page!).expectRentAlertsByModality([a, b, c], count);
});

When('cobro el primer aviso de {string} en la cuenta {string}', async function (this: SelimSystemWorld, modality: string, account: string) {
  await new AlertsPage(this.page!).collectFirstRentAlert(modality, account);
});

When('cobro el primer aviso de {string} junto con {string} en la cuenta {string}', async function (this: SelimSystemWorld, modality: string, extra: string, account: string) {
  await new AlertsPage(this.page!).collectFirstRentAlert(modality, account, [extra]);
});

When('deshago el cobro del mes cobrado desde la pestaña Períodos del alquiler del inmueble {string}', async function (this: SelimSystemWorld, asset: string) {
  const assets = new AssetsPage(this.page!);
  await assets.navigate();
  await assets.undoCollectedMonth(asset);
});

When('finalizo el contrato de {string} del alquiler del inmueble {string}', async function (this: SelimSystemWorld, modality: string, asset: string) {
  const assets = new AssetsPage(this.page!);
  await assets.navigate();
  await assets.endModality(asset, modality);
});

Then('la modalidad {string} termina hoy en el alquiler del inmueble {string}', async function (this: SelimSystemWorld, modality: string, asset: string) {
  await new AssetsPage(this.page!).expectModalityEndsToday(asset, modality);
});
