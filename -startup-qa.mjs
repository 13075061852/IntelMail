import { _electron } from 'playwright';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const profile=await mkdtemp(join(tmpdir(),'intelmail-startup-qa-'));
const app=await _electron.launch({executablePath:join(process.cwd(),'node_modules/electron/dist/electron.exe'),args:['.','--user-data-dir='+profile],env:{...process.env,ELECTRON_RUN_AS_NODE:undefined}});
const page=await app.firstWindow(); const errors=[]; page.on('pageerror',e=>errors.push(e.message)); page.on('console',m=>console.log('console',m.type(),m.text()));
await page.waitForTimeout(4000); console.log(JSON.stringify({url:page.url(),title:await page.title(),errors,body:(await page.locator('body').innerText()).slice(0,120)})); await app.close();
