import { test, expect } from '@playwright/test';

async function login(page){
  await page.goto('/signin');
  await page.getByLabel('Логин').fill('admin');
  await page.getByLabel('Пароль').fill(process.env.E2E_ADMIN_PASSWORD || 'Browser-CI-Password1!');
  await Promise.all([page.waitForURL((url)=>url.pathname==='/'),page.getByRole('button',{name:/войти/i}).click()]);
}

test('Settings groups site controls and stays overflow-free from desktop to phone',async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await login(page);
  await page.goto('/settings');
  await expect(page.locator('.settings-section')).toHaveCount(3);
  await expect(page.locator('#site-ui-scale')).toBeVisible();
  await expect(page.locator('#site-settings-submit')).toBeVisible();
  for(const [id,name,description] of [
    ['site-logo-file','Логотип','PNG, JPEG или WebP'],
    ['site-favicon-file','Favicon','PNG или ICO']
  ]){
    const input=page.locator('#'+id);
    await expect(input).toHaveAccessibleName(name);
    await expect(input).toHaveAccessibleDescription(new RegExp(description));
    await input.focus();
    await expect(input).toBeFocused();
  }
  await expect(page.getByRole('button',{name:'Загрузить логотип',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Загрузить favicon',exact:true})).toBeVisible();

  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1)).toBe(true);
  await expect(page.locator('#site-ui-scale')).toBeVisible();

  await page.goto('/profile');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth+1)).toBe(true);
});

test('Event journal groups entries by day while preserving severity/category filters',async({page})=>{
  await login(page);
  const marker=`grouped-${Date.now()}`;
  const response=await page.request.post('/api/notifications/events',{data:{message:marker,severity:'warning',category:'system'}});
  expect(response.ok()).toBeTruthy();
  await page.goto('/events');
  await page.locator('#event-filter-query').fill(marker);
  const entry=page.locator('.event-journal-entry').filter({hasText:marker});
  await expect(entry).toBeVisible();
  await expect(entry.locator('.event-severity')).toHaveText('Предупреждение');
  await expect(page.locator('.event-journal-day')).toHaveCount(1);
});


test('historical TV journal identifies the screen without inventing a missing location',async({page})=>{
  await login(page);
  const at=new Date().toISOString();
  await page.route('**/api/notifications/events?*',route=>route.fulfill({json:{
    items:[
      {id:3,created_at:at,message:'Разрешено подключение ТВ 1.',action:'device.authorized',entity_type:'screen',entity_id:'42',metadata:{location_name:'Точка А'},severity:'success',category:'tv'},
      {id:2,created_at:at,message:'Разрешено подключение ТВ 1.',action:'device.authorized',entity_type:'screen',entity_id:'43',metadata:{location_name:'Точка Б'},severity:'success',category:'tv'},
      {id:1,created_at:at,message:'Старая запись ТВ 1.',action:'device.authorized',entity_type:'screen',entity_id:'44',metadata:{},severity:'success',category:'tv'}
    ],stats:{total:3},retention_days:30,max_entries:5000
  }}));
  await page.goto('/events');
  const entries=page.locator('.event-journal-entry');
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(0).locator('.event-screen-context')).toContainText('Точка: Точка А · ID монитора: 42');
  await expect(entries.nth(1).locator('.event-screen-context')).toContainText('Точка: Точка Б · ID монитора: 43');
  await expect(entries.nth(2).locator('.event-screen-context')).toContainText('Точка: не определена · ID монитора: 44');
  await expect(entries.nth(0).getByRole('link',{name:'Открыть монитор ID 42'})).toHaveAttribute('href','/screens?manage=42');
});
