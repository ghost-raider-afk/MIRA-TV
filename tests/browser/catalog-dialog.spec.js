import { test, expect } from '@playwright/test';

async function login(page){
  await page.goto('/signin');
  await page.getByLabel('Логин').fill('admin');
  await page.getByLabel('Пароль').fill(process.env.E2E_ADMIN_PASSWORD || 'Browser-CI-Password1!');
  await Promise.all([page.waitForURL((url)=>url.pathname==='/'),page.getByRole('button',{name:/войти/i}).click()]);
}

test('Catalog is list-first and opens create/edit forms on demand', async ({page})=>{
  await page.setViewportSize({width:1366,height:768});
  await login(page);
  await page.goto('/catalog');
  await expect(page.locator('.main-content')).toHaveAttribute('data-route-state','ready');

  const productDialog=page.locator('#product-dialog');
  const packagingDialog=page.locator('#packaging-dialog');
  await expect(productDialog).not.toBeVisible();
  await expect(packagingDialog).not.toBeVisible();
  await expect(page.locator('.catalog-products-card')).toBeVisible();
  await expect(page.locator('.catalog-list-card').nth(1)).toBeVisible();
  await expect(page.locator('[data-products-list]')).toHaveCount(1);
  await expect(page.locator('[data-packaging-list]')).toHaveCount(1);

  await page.locator('#new-product').click();
  await expect(productDialog).toBeVisible();
  await expect(page.locator('#product-name')).toBeFocused();
  await page.locator('#cancel-product-edit').click();
  await expect(productDialog).not.toBeVisible();

  await page.locator('#new-packaging').click();
  await expect(packagingDialog).toBeVisible();
  await page.locator('#cancel-packaging-edit').click();
  await expect(packagingDialog).not.toBeVisible();

  await page.setViewportSize({width:390,height:844});
  await page.locator('#new-product').click();
  const box=await productDialog.boundingBox();
  expect(box?.width).toBeLessThanOrEqual(383);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1)).toBe(true);
});


test('product list aligns prices and keeps long descriptions readable at supported widths',async({page})=>{
  await login(page);
  await page.route('**/api/catalog/products',route=>route.fulfill({json:[
    {id:71,name:'Тест длинного названия продукции',producer:'Производитель',address:'Длинный адрес '.repeat(8),characteristics:'Характеристики',price_primary:'90',price_secondary:'135',active:true},
    {id:72,name:'Вторая продукция',price_primary:'1250',price_secondary:'1875',active:true}
  ]}));
  await page.goto('/catalog');
  const prices=page.locator('.catalog-product-prices');
  await expect(prices).toHaveCount(2);
  await expect(prices.first()).toContainText('90,00');
  await expect(prices.first()).toContainText('135,00');
  for(const width of [1440,1024,390,320]){
    await page.setViewportSize({width,height:900});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1)).toBe(true);
    for(const element of await prices.all()){
      const bounds=await element.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x+bounds.width).toBeLessThanOrEqual(width+1);
    }
    if(width>700){
      const first=await prices.nth(0).locator('strong').first().boundingBox();
      const second=await prices.nth(1).locator('strong').first().boundingBox();
      expect(Math.abs(first.x+first.width-second.x-second.width)).toBeLessThanOrEqual(1);
    }
  }
});
