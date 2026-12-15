import { Page, Locator, expect } from '@playwright/test';
import { BasePage } from './BasePage';

export class AlertsPage extends BasePage {
  constructor(page: Page) {
    super(page);
  }

  private get modal(): Locator {
    return this.page.locator('.modal-overlay');
  }

  private get rentAlerts(): Locator {
    return this.page.locator('[data-alert-group="rent_due"] article');
  }

  async navigate(): Promise<void> {
    await this.goto('/avisos');
    await this.page.getByRole('heading', { name: 'Avisos', exact: true }).waitFor({ state: 'visible' });
  }

  async expectRentAlertCount(count: number): Promise<void> {
    await expect(this.rentAlerts).toHaveCount(count);
  }

  async expectRentAlertsByModality(labels: string[], count: number): Promise<void> {
    for (const label of labels) {
      await expect(this.rentAlerts.filter({ has: this.page.locator('.alert-item-title', { hasText: `(${label})` }) })).toHaveCount(count);
    }
  }

  async collectFirstRentAlert(modality: string, accountName: string, additional: string[] = []): Promise<void> {
    const alert = this.rentAlerts.filter({ has: this.page.locator('.alert-item-title', { hasText: `(${modality})` }) }).first();
    await alert.getByRole('button', { name: 'Registrar cobro' }).click();
    await expect(this.modal.getByRole('checkbox', { name: `Cobrar ${modality}`, exact: true })).toBeChecked();
    await expect(this.modal.locator('[data-rent-selected]:checked')).toHaveCount(1);
    for (const label of additional) {
      await this.modal.getByRole('checkbox', { name: `Cobrar ${label}`, exact: true }).check();
    }
    for (const label of [modality, ...additional]) {
      await this.modal.locator(`select[aria-label="Cuenta (${label})"]`).selectOption({ label: `${accountName} (ARS)` });
    }
    await this.modal.getByRole('button', { name: 'Registrar cobro' }).click();
    await this.page.waitForSelector('.modal-overlay', { state: 'hidden', timeout: 10000 });
  }
}
